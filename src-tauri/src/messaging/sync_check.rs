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
//! its first participants). A link is written by the author of its message
//! ([`MSG_LINK_NOT_AUTHOR`]); the message an answer points to is in the same conversation
//! ([`MSG_REPLY_OUTSIDE`]). The retention period (`msg_settings`) is set by a holder of
//! `msg.manage` (`updated_by_id`).
//!
//! A row whose time is later than now plus the clock tolerance is refused ([`MSG_TIME_IN_FUTURE`]:
//! a message dated in the future would sort last and never expire). For append-only content
//! (conversations, messages, participants, links), an author who no longer holds the right since a
//! time this PC does not know is accepted and listed in the administrators' review notice, as
//! `sync::grant_check::author_check` does; a group or the retention period is refused instead.
//!
//! The rows of a message's files (`media_attachments`, parent `msg_messages`) stay under that
//! message's folder ([`inbound_media_check`]). Messaging rows are never deleted by sync
//! ([`inbound_delete_check`]): conversations are removed only by the retention run of each PC.
//!
//! An append-only row already held here passes. Marks (`msg_user_marks`) are not checked: they
//! only change what their owner sees.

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
/// Conflict code of a link written by someone other than its message's author.
pub const MSG_LINK_NOT_AUTHOR: &str = "MSG_LINK_NOT_AUTHOR";
/// Conflict code of an answer to a message of another conversation.
pub const MSG_REPLY_OUTSIDE: &str = "MSG_REPLY_OUTSIDE";
/// Conflict code of a messaging row dated later than now (plus the clock tolerance).
pub const MSG_TIME_IN_FUTURE: &str = "MSG_TIME_IN_FUTURE";
/// Conflict code of a received change this PC never accepts (a delete, a member re-added by
/// clearing its removal, a file outside its message's folder).
pub const MSG_CHANGE_REFUSED: &str = "MSG_CHANGE_REFUSED";

/// The messaging entity types this check judges.
pub const CHECKED_TYPES: &[&str] = &[
    "msg_threads",
    "msg_messages",
    "msg_thread_participants",
    "msg_message_links",
    "msg_groups",
    "msg_group_members",
    "msg_settings",
];

/// Every synchronised messaging type (none is deleted by sync).
pub const MESSAGING_TYPES: &[&str] = &[
    "msg_threads",
    "msg_messages",
    "msg_thread_participants",
    "msg_message_links",
    "msg_groups",
    "msg_group_members",
    "msg_settings",
    "msg_user_marks",
];

/// Append-only content: an author whose loss of the right is not known here is accepted for review.
const CONTENT_TYPES: &[&str] = &[
    "msg_threads",
    "msg_messages",
    "msg_thread_participants",
    "msg_message_links",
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
fn author_of<'a>(
    entity_type: &str,
    received: &'a Payload,
    held: bool,
) -> Option<(Option<&'a str>, Option<&'a str>, &'static str)> {
    match entity_type {
        "msg_threads" if !held => Some((
            field(received, "created_by_sync_id"),
            field(received, "created_at"),
            MSG_USE,
        )),
        "msg_messages" if !held => Some((field(received, "author_sync_id"), field(received, "sent_at"), MSG_USE)),
        "msg_thread_participants" if !held => Some((
            field(received, "added_by_sync_id"),
            field(received, "created_at"),
            MSG_USE,
        )),
        "msg_message_links" if !held => Some((
            field(received, "author_sync_id"),
            field(received, "created_at"),
            MSG_USE,
        )),
        "msg_settings" => Some((
            field(received, "updated_by_sync_id"),
            field(received, "updated_at"),
            MSG_MANAGE,
        )),
        "msg_groups" => {
            if held {
                Some((
                    field(received, "updated_by_sync_id"),
                    field(received, "updated_at"),
                    MSG_MANAGE,
                ))
            } else {
                Some((
                    field(received, "created_by_sync_id"),
                    field(received, "created_at"),
                    MSG_MANAGE,
                ))
            }
        }
        "msg_group_members" => {
            if field(received, "removed_at").is_some() {
                Some((
                    field(received, "removed_by_sync_id"),
                    field(received, "removed_at"),
                    MSG_MANAGE,
                ))
            } else if !held {
                Some((
                    field(received, "added_by_sync_id"),
                    field(received, "created_at"),
                    MSG_MANAGE,
                ))
            } else {
                None
            }
        }
        _ => None,
    }
}

/// A message, or a participant added, is written by someone who took part in the conversation at
/// that time (`messaging::access::took_part_at`); the conversation's creator passes (they take part
/// from the start, and their own participant row may arrive after their messages). A conversation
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
    if entity_type == "msg_message_links" {
        return link_author(conn, received, author_sync).await;
    }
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
        if grant_check::messaging_final_pass() {
            return conflict(
                MSG_AUTHOR_NOT_PARTICIPANT,
                format!("{what}: its conversation {thread_sync} never arrived here; not applied"),
            );
        }
        return wait(format!("{what}: its conversation {thread_sync} is not applied yet"));
    };
    let thread_id: i64 = thread.try_get("", "id")?;
    let creator: Option<String> = thread.try_get("", "creator")?;
    if entity_type == "msg_messages" {
        if let Some(verdict) = reply_in_thread(conn, received, thread_id).await? {
            return Ok(Some(verdict));
        }
    }
    // The creator takes part from the start (their own participant row may arrive after their
    // messages: participants apply after messages).
    if creator.as_deref() == Some(author_sync) {
        return Ok(None);
    }
    let Some(at) = at else {
        return conflict(
            MSG_AUTHOR_NOT_PARTICIPANT,
            format!("{what} without a time that can be read"),
        );
    };
    if super::access::took_part_at(conn, author_id, thread_id, at).await? {
        return Ok(None);
    }
    // Participant and member rows may still apply in the earlier passes after a complete pull
    // (their author's rights still arriving, and they apply after messages): only the last
    // messaging pass settles that someone did not take part.
    if grant_check::messaging_final_pass() {
        return conflict(
            MSG_AUTHOR_NOT_PARTICIPANT,
            format!("{what}: its author {author_sync} did not take part in the conversation; not applied"),
        );
    }
    wait(format!(
        "{what}: its author {author_sync} does not take part in the conversation here yet"
    ))
}

/// A link is written by the author of its message (applied before it: a message not here yet
/// waits).
async fn link_author(
    conn: &impl ConnectionTrait,
    received: &Payload,
    author_sync: &str,
) -> AppResult<Option<InboundVerdict>> {
    let what = "received msg_message_links row";
    let Some(message_sync) = field(received, "message_sync_id") else {
        return conflict(MSG_LINK_NOT_AUTHOR, format!("{what} that names no message"));
    };
    let author: Option<Option<String>> = conn
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT ua.entity_sync_id AS author FROM msg_messages m \
               LEFT JOIN user_accounts ua ON ua.id = m.author_id WHERE m.entity_sync_id = ?",
            [message_sync.into()],
        ))
        .await?
        .map(|r| r.try_get::<Option<String>>("", "author"))
        .transpose()?;
    match author {
        // The message may still apply until the last messaging pass after a complete pull.
        None if grant_check::messaging_final_pass() => conflict(
            MSG_LINK_NOT_AUTHOR,
            format!("{what}: its message {message_sync} never arrived here; not applied"),
        ),
        None => wait(format!("{what}: its message {message_sync} is not applied yet")),
        Some(Some(a)) if a == author_sync => Ok(None),
        Some(_) => conflict(
            MSG_LINK_NOT_AUTHOR,
            format!("{what}: written by {author_sync}, who did not write message {message_sync}; not applied"),
        ),
    }
}

/// The message an answer points to is in the same conversation (applied before it: one not here
/// yet waits).
async fn reply_in_thread(
    conn: &impl ConnectionTrait,
    received: &Payload,
    thread_id: i64,
) -> AppResult<Option<InboundVerdict>> {
    let Some(reply_sync) = field(received, "reply_to_message_sync_id") else {
        return Ok(None);
    };
    let what = "received msg_messages row";
    let target: Option<i64> = conn
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT thread_id FROM msg_messages WHERE entity_sync_id = ?",
            [reply_sync.into()],
        ))
        .await?
        .map(|r| r.try_get::<i64>("", "thread_id"))
        .transpose()?;
    match target {
        Some(t) if t == thread_id => Ok(None),
        Some(_) => conflict(
            MSG_REPLY_OUTSIDE,
            format!("{what}: answers message {reply_sync} of another conversation; not applied"),
        ),
        // The message answered may still apply until the last messaging pass after a complete pull.
        None if grant_check::messaging_final_pass() => conflict(
            MSG_REPLY_OUTSIDE,
            format!("{what}: answers message {reply_sync}, which never arrived here; not applied"),
        ),
        None => wait(format!(
            "{what}: the message it answers ({reply_sync}) is not applied yet"
        )),
    }
}

/// A group member is re-added by a new row, never by clearing the removal of a held one.
async fn member_not_restored(
    conn: &impl ConnectionTrait,
    entity_sync_id: &str,
    received: &Payload,
) -> AppResult<Option<InboundVerdict>> {
    if field(received, "removed_at").is_some() {
        return Ok(None);
    }
    let removed: Option<Option<String>> = conn
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT removed_at FROM msg_group_members WHERE entity_sync_id = ?",
            [entity_sync_id.into()],
        ))
        .await?
        .map(|r| r.try_get::<Option<String>>("", "removed_at"))
        .transpose()?;
    if matches!(removed, Some(Some(_))) {
        return conflict(
            MSG_CHANGE_REFUSED,
            "received msg_group_members row that clears the removal of a member; not applied (a member is added again \
             with a new row)"
                .to_string(),
        );
    }
    Ok(None)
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
    if entity_type == "msg_group_members" && held {
        if let Some(verdict) = member_not_restored(conn, entity_sync_id, received).await? {
            return Ok(Some(verdict));
        }
    }
    let Some((author, at, permission)) = author_of(entity_type, received, held) else {
        return Ok(None);
    };
    let what = format!("received {entity_type} row");
    if at
        .and_then(crate::settings::site::instant)
        .is_some_and(|written| written > crate::permit::sync_check::future_bound())
    {
        return conflict(
            MSG_TIME_IN_FUTURE,
            format!(
                "{what}: dated {}, later than now on this PC; not applied",
                at.unwrap_or("?")
            ),
        );
    }
    let Some(author_sync) = author else {
        return conflict(
            MSG_AUTHOR_NOT_ALLOWED,
            format!("{what} that names nobody as its author"),
        );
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
        return wait(format!(
            "{what}: the rights of its author {author_sync} are still arriving"
        ));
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
        Loss::Unknown => {
            if let Some(kind) = CONTENT_TYPES.iter().copied().find(|t| *t == entity_type) {
                // Content: accepted, never silently (the administrators' review notice).
                if let Some(verdict) = participation(conn, entity_type, received, author_id, author_sync, at).await? {
                    return Ok(Some(verdict));
                }
                let item = grant_check::ReviewItem {
                    entity_type: kind,
                    source: entity_sync_id.to_string(),
                    line: format!(
                        "{what} of {}: its author no longer holds {permission} here, since a time this PC does not know",
                        grant_check::day(at)
                    ),
                };
                return Ok(match grant_check::accept_for_review(conn, item).await? {
                    None => None,
                    Some(crate::sync::materialize::ApplyOutcome::Conflict { message, .. }) => {
                        Some(InboundVerdict::Conflict { code: MSG_AUTHOR_NOT_ALLOWED, message })
                    }
                    Some(crate::sync::materialize::ApplyOutcome::Deferred { message, .. }) => Some(InboundVerdict::Defer(message)),
                    Some(_) => Some(InboundVerdict::Defer(format!("{what}: tried again later"))),
                });
            }
            conflict(
                MSG_AUTHOR_NOT_ALLOWED,
                format!("{what}: its author no longer holds {permission} here, since a time this PC does not know; not applied"),
            )
        }
        Loss::Never => conflict(
            MSG_AUTHOR_NOT_ALLOWED,
            format!("{what}: written by someone who never held {permission} here; not applied, for an administrator to decide"),
        ),
    }
}

/// A received file row of a message (`media_attachments`, parent `msg_messages`): its path is under
/// that message's folder ([`super::attachments::path_belongs_to`]), so it cannot point at the file
/// of another conversation; a held one is never changed by sync. `None` for other rows.
pub(crate) async fn inbound_media_check(
    conn: &impl ConnectionTrait,
    entity_sync_id: &str,
    received: &Payload,
) -> AppResult<Option<InboundVerdict>> {
    if field(received, "parent_entity_type") != Some(super::attachments::PARENT_TYPE) {
        // A held message file moved to another parent type is refused too.
        let held_parent: Option<String> = conn
            .query_one(Statement::from_sql_and_values(
                DbBackend::Sqlite,
                "SELECT parent_entity_type FROM media_attachments WHERE entity_sync_id = ?",
                [entity_sync_id.into()],
            ))
            .await?
            .map(|r| r.try_get::<String>("", "parent_entity_type"))
            .transpose()?;
        if held_parent.as_deref() == Some(super::attachments::PARENT_TYPE) {
            return conflict(
                MSG_CHANGE_REFUSED,
                "received change of a message's file; not applied".to_string(),
            );
        }
        // Only a message's own file lives in the message folder: another record's file named there
        // could take the place of a message file not downloaded yet.
        let path = field(received, "relative_path").unwrap_or("");
        if std::path::Path::new(path).components().next()
            == Some(std::path::Component::Normal(std::ffi::OsStr::new(
                super::attachments::STORAGE_DIRECTORY,
            )))
        {
            return conflict(
                MSG_CHANGE_REFUSED,
                "received file of another record placed in the message folder; not applied".to_string(),
            );
        }
        return Ok(None);
    }
    let what = "received file of a message";
    let message = field(received, "parent_entity_sync_id").unwrap_or("");
    let path = field(received, "relative_path").unwrap_or("");
    if !super::attachments::path_belongs_to(path, message) {
        return conflict(
            MSG_CHANGE_REFUSED,
            format!("{what}: its path is not under the folder of message {message}; not applied"),
        );
    }
    if held_here(conn, "media_attachments", entity_sync_id).await? {
        let same = conn
            .query_one(Statement::from_sql_and_values(
                DbBackend::Sqlite,
                "SELECT 1 AS ok FROM media_attachments WHERE entity_sync_id = ? AND parent_entity_type = ? \
                   AND parent_entity_sync_id = ? AND relative_path IS ? AND content_sha256 = ?",
                [
                    entity_sync_id.into(),
                    super::attachments::PARENT_TYPE.into(),
                    message.into(),
                    path.into(),
                    field(received, "content_sha256").unwrap_or("").into(),
                ],
            ))
            .await?
            .is_some();
        if !same {
            return conflict(
                MSG_CHANGE_REFUSED,
                format!("{what}: a file already held is never changed; not applied"),
            );
        }
    }
    Ok(None)
}

/// A received delete of a messaging row, or of a message's file: never applied (a conflict).
pub(crate) async fn inbound_delete_check(
    conn: &impl ConnectionTrait,
    entity_type: &str,
    entity_sync_id: &str,
) -> AppResult<Option<InboundVerdict>> {
    if entity_type == "media_attachments" {
        let parent: Option<String> = conn
            .query_one(Statement::from_sql_and_values(
                DbBackend::Sqlite,
                "SELECT parent_entity_type FROM media_attachments WHERE entity_sync_id = ?",
                [entity_sync_id.into()],
            ))
            .await?
            .map(|r| r.try_get::<String>("", "parent_entity_type"))
            .transpose()?;
        if parent.as_deref() != Some(super::attachments::PARENT_TYPE) {
            return Ok(None);
        }
    } else if !MESSAGING_TYPES.contains(&entity_type) {
        return Ok(None);
    }
    conflict(
        MSG_CHANGE_REFUSED,
        format!(
            "received delete of {entity_type} {entity_sync_id}: messaging rows are never deleted by sync; not applied"
        ),
    )
}
