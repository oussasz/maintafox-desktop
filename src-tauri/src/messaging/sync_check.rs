//! Messaging rows received by synchronisation are checked again before they are written
//! (`sync::apply_hooks::before_upsert_checked`).
//!
//! Per-user signing already proves who wrote a row (`sync::signing_rules`: the author field must be
//! the signer). This check adds the right, judged here: the person a row names as its author must
//! hold, on this PC,
//! - `msg.use` for a conversation (`created_by_id`), a message (`author_id`) and a participant
//!   added (`added_by_id`);
//! - `msg.manage` for a group (`created_by_id`, then `updated_by_id` for a change) and a group
//!   member (`added_by_id`, `removed_by_id` for a removal).
//!
//! The rule of `sync::grant_check::author_check`, with its own refusal code
//! [`MSG_AUTHOR_NOT_ALLOWED`]: an author not applied here yet, or whose rights are still in the
//! inbox, makes the row wait (until the next complete pull); an author who does not hold the right
//! now is accepted when this PC knows they lost it after the row was written (the row's time is
//! before the loss minus `settings::site::MAX_CLOCK_SKEW_MINUTES`), and refused otherwise (a
//! conflict for an administrator in the Sync centre: never applied silently, never dropped).
//!
//! A message and a participant added must also come from someone who took part in the
//! conversation when they wrote ([`MSG_AUTHOR_NOT_PARTICIPANT`]; the conversation's creator may add
//! its first participants).
//!
//! An append-only row already held here passes. Marks (`msg_user_marks`) are not checked: they
//! only change what their owner sees. Links follow their message.

use sea_orm::{ConnectionTrait, DbBackend, Statement};

use crate::errors::AppResult;
use crate::permit::sync_check::{conflict, field, wait, Payload};
use crate::rbac::permissions::{MSG_MANAGE, MSG_USE};
use crate::settings::site::InboundVerdict;
use crate::sync::grant_check::{self, Loss};

/// Conflict code of a messaging row whose author does not hold the right here.
pub const MSG_AUTHOR_NOT_ALLOWED: &str = "MSG_AUTHOR_NOT_ALLOWED";
/// Conflict code of a message or participant written by someone outside the conversation.
pub const MSG_AUTHOR_NOT_PARTICIPANT: &str = "MSG_AUTHOR_NOT_PARTICIPANT";

/// The messaging entity types this check judges.
pub const CHECKED_TYPES: &[&str] = &[
    "msg_threads",
    "msg_messages",
    "msg_thread_participants",
    "msg_groups",
    "msg_group_members",
];

async fn held_here(conn: &impl ConnectionTrait, table: &str, sync_id: &str) -> AppResult<bool> {
    Ok(conn
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            format!("SELECT 1 AS ok FROM \"{table}\" WHERE entity_sync_id = ?"),
            [sync_id.into()],
        ))
        .await?
        .is_some())
}

/// Which author field and time a received row is judged on, and the right it needs; `None` when
/// the row needs no check.
fn author_of<'a>(entity_type: &str, received: &'a Payload, held: bool) -> Option<(Option<&'a str>, Option<&'a str>, &'static str)> {
    match entity_type {
        "msg_threads" if !held => Some((field(received, "created_by_sync_id"), field(received, "created_at"), MSG_USE)),
        "msg_messages" if !held => Some((field(received, "author_sync_id"), field(received, "sent_at"), MSG_USE)),
        "msg_thread_participants" if !held => {
            Some((field(received, "added_by_sync_id"), field(received, "created_at"), MSG_USE))
        }
        "msg_groups" => {
            if held {
                Some((field(received, "updated_by_sync_id"), field(received, "updated_at"), MSG_MANAGE))
            } else {
                Some((field(received, "created_by_sync_id"), field(received, "created_at"), MSG_MANAGE))
            }
        }
        "msg_group_members" => {
            if field(received, "removed_at").is_some() {
                Some((field(received, "removed_by_sync_id"), field(received, "removed_at"), MSG_MANAGE))
            } else if !held {
                Some((field(received, "added_by_sync_id"), field(received, "created_at"), MSG_MANAGE))
            } else {
                None
            }
        }
        _ => None,
    }
}

/// A message, or a participant added, is written by someone who took part in the conversation at
/// that time (`messaging::access::took_part_at`); a participant added by the conversation's
/// creator passes (the creator's own participant row may arrive after the others). A conversation
/// not applied here yet waits; a non-participant waits for the next complete pull (their team or
/// group rows may still be on their way), then is refused as [`MSG_AUTHOR_NOT_PARTICIPANT`].
async fn participation(
    conn: &impl ConnectionTrait,
    entity_type: &str,
    received: &Payload,
    author_id: i64,
    author_sync: &str,
    at: Option<&str>,
) -> AppResult<Option<InboundVerdict>> {
    if !matches!(entity_type, "msg_messages" | "msg_thread_participants") {
        return Ok(None);
    }
    let what = format!("received {entity_type} row");
    let Some(thread_sync) = field(received, "thread_sync_id") else {
        return conflict(MSG_AUTHOR_NOT_PARTICIPANT, format!("{what} that names no conversation"));
    };
    let Some(thread) = conn
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT t.id, ua.entity_sync_id AS creator FROM msg_threads t \
               LEFT JOIN user_accounts ua ON ua.id = t.created_by_id WHERE t.entity_sync_id = ?",
            [thread_sync.into()],
        ))
        .await?
    else {
        return wait(format!("{what}: its conversation {thread_sync} is not applied yet"));
    };
    let thread_id: i64 = thread.try_get("", "id")?;
    let creator: Option<String> = thread.try_get("", "creator")?;
    if entity_type == "msg_thread_participants" && creator.as_deref() == Some(author_sync) {
        return Ok(None);
    }
    let Some(at) = at else {
        return conflict(MSG_AUTHOR_NOT_PARTICIPANT, format!("{what} without a time that can be read"));
    };
    if super::access::took_part_at(conn, author_id, thread_id, at).await? {
        return Ok(None);
    }
    if grant_check::caught_up() {
        return conflict(
            MSG_AUTHOR_NOT_PARTICIPANT,
            format!("{what}: its author {author_sync} did not take part in the conversation; not applied"),
        );
    }
    wait(format!("{what}: its author {author_sync} does not take part in the conversation here yet"))
}

/// The re-check of one received messaging row; `None` when it may be written.
pub(crate) async fn inbound_check(
    conn: &impl ConnectionTrait,
    entity_type: &str,
    entity_sync_id: &str,
    received: &Payload,
) -> AppResult<Option<InboundVerdict>> {
    if !CHECKED_TYPES.contains(&entity_type) {
        return Ok(None);
    }
    let held = held_here(conn, entity_type, entity_sync_id).await?;
    let Some((author, at, permission)) = author_of(entity_type, received, held) else {
        return Ok(None);
    };
    let what = format!("received {entity_type} row");
    let Some(author_sync) = author else {
        return conflict(MSG_AUTHOR_NOT_ALLOWED, format!("{what} that names nobody as its author"));
    };
    let Some(author_id) = grant_check::local_id(conn, "user_accounts", author_sync).await? else {
        if grant_check::caught_up() {
            return conflict(
                MSG_AUTHOR_NOT_ALLOWED,
                format!("{what}: its author {author_sync} never arrived here; not applied"),
            );
        }
        return wait(format!("{what}: its author {author_sync} is not applied yet"));
    };
    if grant_check::holds(conn, author_id, permission).await? {
        return participation(conn, entity_type, received, author_id, author_sync, at).await;
    }
    if !grant_check::final_pass()
        && crate::permit::sync_check::rights_may_still_arrive(conn, author_sync, permission).await?
    {
        return wait(format!("{what}: the rights of its author {author_sync} are still arriving"));
    }
    match grant_check::loss_time(conn, author_id, permission, false).await? {
        Loss::At(lost) => {
            let cutoff = lost - chrono::Duration::minutes(crate::settings::site::MAX_CLOCK_SKEW_MINUTES);
            if at
                .and_then(crate::settings::site::instant)
                .is_some_and(|written| written < cutoff)
            {
                // Written while its author still held the right, as far as this PC knows.
                return participation(conn, entity_type, received, author_id, author_sync, at).await;
            }
            conflict(
                MSG_AUTHOR_NOT_ALLOWED,
                format!(
                    "{what}: written after its author lost {permission} (here: on {lost}), or at a time that cannot \
                     be read; not applied, for an administrator to decide"
                ),
            )
        }
        Loss::Unknown => conflict(
            MSG_AUTHOR_NOT_ALLOWED,
            format!("{what}: its author no longer holds {permission} here, since a time this PC does not know; not applied"),
        ),
        Loss::Never => conflict(
            MSG_AUTHOR_NOT_ALLOWED,
            format!("{what}: written by someone who never held {permission} here; not applied, for an administrator to decide"),
        ),
    }
}
