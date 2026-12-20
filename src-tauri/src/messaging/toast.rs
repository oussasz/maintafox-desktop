//! Desktop toasts for new messages.
//!
//! The signed-in person's window asks for the messages that reached this PC since it opened
//! (`since_id`: the highest local message id when the session started, so signing in does not replay
//! the history; local ids only grow, whichever PC wrote the message). A message is offered when it
//! was written by someone else in a conversation the reader takes part in (`messaging::access`), the
//! reader has not muted that conversation nor already read it here, and it is recent (a PC that
//! synchronises a long history for the first time does not toast it).
//!
//! The toast names the author and the subject, never the text of the message.

use sea_orm::{ConnectionTrait, DbBackend, Statement};
use serde::Serialize;

use super::access::READER_CTE;
use super::queries::{latest_mark_sql, READ_UP_TO_SQL};
use super::{MARK_MUTE, MARK_UNMUTE};
use crate::errors::AppResult;

/// Messages offered per call (the window words one toast, or a summary for several).
pub const MAX_TOASTS_PER_CALL: usize = 20;

/// Older messages are not toasted (days since they were written).
pub const TOAST_MAX_AGE_DAYS: i64 = 7;

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct MessageToast {
    /// Opens the conversation (never shown).
    pub thread_id: i64,
    pub subject: String,
    pub author_name: String,
    pub is_important: bool,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct ToastBatch {
    /// Pass back as `since_id` on the next call of this session.
    pub watermark: i64,
    pub items: Vec<MessageToast>,
}

async fn max_message_id(conn: &impl ConnectionTrait) -> AppResult<i64> {
    Ok(conn
        .query_one(Statement::from_string(
            DbBackend::Sqlite,
            "SELECT COALESCE(MAX(id), 0) AS m FROM msg_messages".to_string(),
        ))
        .await?
        .map(|r| r.try_get::<i64>("", "m"))
        .transpose()?
        .unwrap_or(0))
}

/// Without `since_id` (start of a session): the current watermark and nothing to show.
pub async fn pending_toasts(
    conn: &impl ConnectionTrait,
    reader_id: i64,
    since_id: Option<i64>,
) -> AppResult<ToastBatch> {
    let upper = max_message_id(conn).await?;
    let Some(since_id) = since_id else {
        return Ok(ToastBatch {
            watermark: upper,
            items: Vec::new(),
        });
    };
    let limit = i64::try_from(MAX_TOASTS_PER_CALL + 1).unwrap_or(i64::MAX);
    let sql = format!(
        "{READER_CTE} SELECT m.id, m.thread_id, t.subject, t.is_important, \
                COALESCE(u.display_name, u.username) AS author_name, {mute} \
           FROM msg_messages m \
           JOIN msg_threads t ON t.id = m.thread_id \
           LEFT JOIN user_accounts u ON u.id = m.author_id \
          WHERE m.id > ? AND m.id <= ? \
            AND m.author_id <> (SELECT user_id FROM me) \
            AND m.thread_id IN (SELECT thread_id FROM my_threads) \
            AND m.id > {read} \
            AND m.sent_at >= strftime('%Y-%m-%dT%H:%M:%SZ', 'now', ?) \
          ORDER BY m.id LIMIT ?",
        mute = latest_mark_sql((MARK_MUTE, MARK_UNMUTE), "mute_mark"),
        read = READ_UP_TO_SQL,
    );
    let rows = conn
        .query_all(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            sql,
            [
                reader_id.into(),
                since_id.into(),
                upper.into(),
                format!("-{TOAST_MAX_AGE_DAYS} days").into(),
                limit.into(),
            ],
        ))
        .await?;
    // More than one call shows: keep the first ones, the rest is offered by the next call.
    let truncated = rows.len() > MAX_TOASTS_PER_CALL;
    let shown = &rows[..rows.len().min(MAX_TOASTS_PER_CALL)];
    let watermark = match (truncated, shown.last()) {
        (true, Some(last)) => last.try_get("", "id")?,
        _ => upper,
    };
    let mut items = Vec::new();
    for r in shown {
        if r.try_get::<Option<String>>("", "mute_mark")?.as_deref() == Some(MARK_MUTE) {
            continue;
        }
        items.push(MessageToast {
            thread_id: r.try_get("", "thread_id")?,
            subject: r.try_get("", "subject")?,
            author_name: r.try_get::<Option<String>>("", "author_name")?.unwrap_or_default(),
            is_important: r.try_get::<i64>("", "is_important")? != 0,
        });
    }
    Ok(ToastBatch { watermark, items })
}
