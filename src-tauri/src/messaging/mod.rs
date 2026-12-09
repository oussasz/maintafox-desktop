//! Internal messaging (Messagerie, migration 303).
//!
//! Conversations between the people of one plant about its work: a subject, messages, the people,
//! teams and groups taking part, links to records (work orders, requests, equipment, permits, PM
//! plans) and attached files. Everything is append-only except the plant's own groups: a message is
//! never edited nor deleted; what a person does with a conversation (read, archived, starred,
//! muted) is a mark of their own, the latest of each kind winning.
//!
//! **Privacy.** A trusted PC holds the whole plant's replica (`docs/engineering/SYNC_STRATEGY.md`),
//! so a conversation is hidden at query time: every read goes through [`access`], which returns
//! only the conversations where the reader takes part — named, through a team they are assigned to
//! today, or through a group they belong to today. Nobody, administrators included, reads the
//! conversations of others through the program.
//!
//! **Rights.** `msg.use` to read and write; `msg.manage` for the plant's groups and the retention
//! period (step-up, audited). A record is linked only by someone who may view it, and shown as a
//! card only to a reader who may view it.
//!
//! **Retention.** Conversations whose last message is older than the period
//! (`retention_policies` `msg` / `conversation`, 3 years by default, 1 to 10) are removed whole on
//! every PC by [`retention::purge_expired`].

pub mod access;
pub mod attachments;
pub mod groups;
pub mod links;
pub mod queries;
pub mod retention;
pub mod sync_check;

#[cfg(test)]
mod tests;

use sea_orm::{ConnectionTrait, DbBackend, Statement};

use crate::errors::{AppError, AppResult};

/// The plant's list of conversation categories (COMPANY, operational dictionary).
pub const CATEGORY_DOMAIN: &str = "MSG.CATEGORY";

/// `retention_policies.module_code` of conversations.
pub const RETENTION_MODULE: &str = "msg";
/// `retention_policies.archive_class` of conversations.
pub const RETENTION_CLASS: &str = "conversation";
/// Retention period when nothing else is set (owner decision, 2026-12-09).
pub const DEFAULT_RETENTION_YEARS: i64 = 3;
/// Shortest and longest retention period a holder of `msg.manage` may set.
pub const MIN_RETENTION_YEARS: i64 = 1;
pub const MAX_RETENTION_YEARS: i64 = 10;

/// Longest subject and message kept (characters).
pub const MAX_SUBJECT_CHARS: usize = 200;
pub const MAX_BODY_CHARS: usize = 10_000;
/// Most recipients added at once, and most records linked to one message.
pub const MAX_RECIPIENTS: usize = 100;
pub const MAX_LINKS_PER_MESSAGE: usize = 10;

/// `msg_thread_participants.participant_kind`.
pub const PARTICIPANT_USER: &str = "user";
pub const PARTICIPANT_TEAM: &str = "team";
pub const PARTICIPANT_GROUP: &str = "msg_group";

/// `msg_group_members.member_kind`.
pub const MEMBER_USER: &str = "user";
pub const MEMBER_TEAM: &str = "team";
pub const MEMBER_ORG_NODE: &str = "org_node";

/// `msg_user_marks.mark_kind`: each pair is one family, the latest mark of a family wins.
pub const MARK_READ: &str = "read";
pub const MARK_ARCHIVE: &str = "archive";
pub const MARK_UNARCHIVE: &str = "unarchive";
pub const MARK_STAR: &str = "star";
pub const MARK_UNSTAR: &str = "unstar";
pub const MARK_MUTE: &str = "mute";
pub const MARK_UNMUTE: &str = "unmute";
pub const MARK_KINDS: &[&str] = &[
    MARK_READ,
    MARK_ARCHIVE,
    MARK_UNARCHIVE,
    MARK_STAR,
    MARK_UNSTAR,
    MARK_MUTE,
    MARK_UNMUTE,
];

// ── Refusal codes (translated in the `messaging` namespace, `errors.*`) ─────────────────────────

pub const ERR_SUBJECT_REQUIRED: &str = "MSG_SUBJECT_REQUIRED";
pub const ERR_SUBJECT_TOO_LONG: &str = "MSG_SUBJECT_TOO_LONG";
pub const ERR_BODY_REQUIRED: &str = "MSG_BODY_REQUIRED";
pub const ERR_BODY_TOO_LONG: &str = "MSG_BODY_TOO_LONG";
pub const ERR_NO_RECIPIENT: &str = "MSG_NO_RECIPIENT";
pub const ERR_TOO_MANY_RECIPIENTS: &str = "MSG_TOO_MANY_RECIPIENTS";
pub const ERR_RECIPIENT_UNKNOWN: &str = "MSG_RECIPIENT_UNKNOWN";
pub const ERR_RECIPIENT_NOT_ALLOWED: &str = "MSG_RECIPIENT_NOT_ALLOWED";
pub const ERR_CATEGORY_NOT_IN_LIST: &str = "MSG_CATEGORY_NOT_IN_LIST";
pub const ERR_THREAD_NOT_FOUND: &str = "MSG_THREAD_NOT_FOUND";
pub const ERR_REPLY_NOT_IN_THREAD: &str = "MSG_REPLY_NOT_IN_THREAD";
pub const ERR_LINK_KIND_UNKNOWN: &str = "MSG_LINK_KIND_UNKNOWN";
pub const ERR_LINK_NOT_ALLOWED: &str = "MSG_LINK_NOT_ALLOWED";
pub const ERR_LINK_NOT_FOUND: &str = "MSG_LINK_NOT_FOUND";
pub const ERR_TOO_MANY_LINKS: &str = "MSG_TOO_MANY_LINKS";
pub const ERR_MARK_UNKNOWN: &str = "MSG_MARK_UNKNOWN";
pub const ERR_GROUP_NAME_REQUIRED: &str = "MSG_GROUP_NAME_REQUIRED";
pub const ERR_GROUP_NAME_TAKEN: &str = "MSG_GROUP_NAME_TAKEN";
pub const ERR_GROUP_NOT_FOUND: &str = "MSG_GROUP_NOT_FOUND";
pub const ERR_GROUP_MEMBER_UNKNOWN: &str = "MSG_GROUP_MEMBER_UNKNOWN";
pub const ERR_GROUP_STALE: &str = "MSG_GROUP_STALE";
pub const ERR_RETENTION_OUT_OF_RANGE: &str = "MSG_RETENTION_OUT_OF_RANGE";
pub const ERR_ATTACHMENT_TOO_LARGE: &str = "MSG_ATTACHMENT_TOO_LARGE";
pub const ERR_ATTACHMENT_EMPTY: &str = "MSG_ATTACHMENT_EMPTY";
pub const ERR_ATTACHMENT_NAME_INVALID: &str = "MSG_ATTACHMENT_NAME_INVALID";
pub const ERR_ATTACHMENT_NOT_AUTHOR: &str = "MSG_ATTACHMENT_NOT_AUTHOR";
pub const ERR_ATTACHMENT_NOT_FOUND: &str = "MSG_ATTACHMENT_NOT_FOUND";
pub const ERR_ATTACHMENT_NOT_DOWNLOADED: &str = "MSG_ATTACHMENT_NOT_DOWNLOADED";

/// A refusal the screens translate: `CODE: English message`.
pub(crate) fn refuse(code: &str, message: impl std::fmt::Display) -> AppError {
    AppError::ValidationFailed(vec![format!("{code}: {message}")])
}

/// Seeded categories: (code, label FR, label EN). The plant edits the list in Données de référence.
pub const STARTER_CATEGORIES: &[(&str, &str, &str)] = &[
    ("information", "Information", "Information"),
    ("action_request", "Demande d'action", "Action request"),
    ("shift_handover", "Passation de poste", "Shift handover"),
    ("safety", "Sécurité", "Safety"),
];

/// The category list with its starter values. Idempotent (migration 303 and the integrity pass).
pub async fn ensure_message_categories(db: &impl ConnectionTrait) -> AppResult<()> {
    use crate::reference::system_catalog_integrity::{ensure_domain, ensure_published_set};
    ensure_domain(
        db,
        CATEGORY_DOMAIN,
        "Catégories de messages",
        "flat",
        "tenant_managed",
        1,
        crate::reference::audience::DomainAudience::Company,
    )
    .await?;
    ensure_published_set(db, CATEGORY_DOMAIN).await?;
    for (i, (code, label_fr, label_en)) in STARTER_CATEGORIES.iter().enumerate() {
        let sync_id =
            crate::sync::identity::seeded_entity_sync_id("reference_values", &format!("{CATEGORY_DOMAIN}:{code}"));
        let meta = serde_json::json!({ "origin": "system", "label_en": label_en });
        db.execute(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "INSERT OR IGNORE INTO reference_values (entity_sync_id, set_id, parent_id, code, label, \
                description, sort_order, color_hex, icon_name, semantic_tag, external_code, is_active, \
                metadata_json) \
             SELECT ?, rs.id, NULL, ?, ?, NULL, ?, NULL, NULL, NULL, NULL, 1, ? \
               FROM reference_domains d \
               JOIN reference_sets rs ON rs.domain_id = d.id AND rs.status = 'published' \
              WHERE UPPER(TRIM(d.code)) = ? \
                AND NOT EXISTS (SELECT 1 FROM reference_values rv WHERE rv.entity_sync_id = ?) \
              ORDER BY rs.version_no DESC LIMIT 1",
            [
                sync_id.clone().into(),
                (*code).into(),
                (*label_fr).into(),
                (i64::try_from(i).unwrap_or(0) + 1).into(),
                meta.to_string().into(),
                CATEGORY_DOMAIN.into(),
                sync_id.into(),
            ],
        ))
        .await?;
    }
    Ok(())
}

/// The active value of the category list with this code (exact, then ignoring case); refused
/// otherwise. `None` / blank: no category.
pub async fn checked_category(db: &impl ConnectionTrait, code: Option<&str>) -> AppResult<Option<String>> {
    let Some(wanted) = code.map(str::trim).filter(|c| !c.is_empty()) else {
        return Ok(None);
    };
    let rows = db
        .query_all(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT rv.code FROM reference_values rv \
              WHERE rv.is_active = 1 AND rv.set_id = ( \
                    SELECT rs.id FROM reference_sets rs \
                      JOIN reference_domains d ON d.id = rs.domain_id \
                     WHERE UPPER(TRIM(d.code)) = ? AND rs.status = 'published' \
                     ORDER BY rs.version_no DESC LIMIT 1)",
            [CATEGORY_DOMAIN.into()],
        ))
        .await?;
    let codes: Vec<String> = rows
        .iter()
        .map(|r| r.try_get::<String>("", "code"))
        .collect::<Result<_, _>>()?;
    codes
        .iter()
        .find(|c| c.as_str() == wanted)
        .or_else(|| codes.iter().find(|c| c.eq_ignore_ascii_case(wanted)))
        .cloned()
        .map(Some)
        .ok_or_else(|| refuse(ERR_CATEGORY_NOT_IN_LIST, format!("'{wanted}' is not an active value of {CATEGORY_DOMAIN}")))
}

/// SQL expression: the label of category code `code_expr` in the list (any published set, active
/// or retired, so an old conversation keeps its label); NULL when the code is not in the list.
pub(crate) fn category_label_sql(code_expr: &str) -> String {
    category_value_sql("rv.label", code_expr)
}

/// SQL expression: the English label of category code `code_expr` (`metadata_json.label_en`), as
/// [`category_label_sql`]; NULL when the plant gave none.
pub(crate) fn category_label_en_sql(code_expr: &str) -> String {
    category_value_sql("json_extract(rv.metadata_json, '$.label_en')", code_expr)
}

fn category_value_sql(value: &str, code_expr: &str) -> String {
    format!(
        "(SELECT {value} FROM reference_values rv \
            JOIN reference_sets rs ON rs.id = rv.set_id \
            JOIN reference_domains d ON d.id = rs.domain_id \
           WHERE UPPER(TRIM(d.code)) = '{CATEGORY_DOMAIN}' AND rv.code = {code_expr} \
           ORDER BY rs.version_no DESC LIMIT 1)"
    )
}

/// Now, as stored by messaging (RFC 3339 UTC, seconds).
pub(crate) fn now_utc() -> String {
    chrono::Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string()
}

/// A trimmed text of 1 to `max` characters, or the refusal.
pub(crate) fn checked_text(raw: &str, max: usize, empty: &str, too_long: &str) -> AppResult<String> {
    let text = raw.trim();
    if text.is_empty() {
        return Err(refuse(empty, "required"));
    }
    if text.chars().count() > max {
        return Err(refuse(too_long, format!("longer than {max} characters")));
    }
    Ok(text.to_string())
}
