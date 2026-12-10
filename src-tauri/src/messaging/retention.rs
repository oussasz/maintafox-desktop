//! How long conversations are kept (`msg_settings`, one row, synchronised).
//!
//! 3 years unless a holder of `msg.manage` sets 1 to 10 (Paramètres → Messagerie, step-up, an
//! audit line with the old and new period). The row names who set it (`updated_by_id`, the signer)
//! and every PC checks again that this person holds `msg.manage` before writing it
//! (`messaging::sync_check`): the period drives the removal below on every PC. Once a day each PC removes, on its own copy, the whole
//! conversations whose last message is older than the period: their marks, links, files,
//! participants, messages and the conversation itself, with capture suppressed (every PC applies
//! the same rule to the same data, nothing is sent). One audit line per run that removed something.
//!
//! A conversation is judged on its last message (or its creation when it has none), so a
//! conversation still in use is never cut. A message that would arrive for a conversation already
//! removed here would have to be more than a year late (the shortest period), longer than a PC can
//! stay without synchronising.

use std::path::{Path, PathBuf};

use chrono::{DateTime, Months, Utc};
use sea_orm::{ConnectionTrait, DbBackend, Statement, TransactionTrait};
use serde::{Deserialize, Serialize};

use super::{refuse, DEFAULT_RETENTION_YEARS, ERR_RETENTION_OUT_OF_RANGE, MAX_RETENTION_YEARS, MIN_RETENTION_YEARS};
use crate::errors::AppResult;

/// `system_config` key (this PC only) of the last purge run.
pub const LAST_PURGE_KEY: &str = "msg.retention.last_purge_at";
/// A purge runs at most once in this many hours.
const PURGE_EVERY_HOURS: i64 = 24;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct RetentionSetting {
    pub retention_years: i64,
    pub min_years: i64,
    pub max_years: i64,
    pub default_years: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct RetentionPreview {
    pub retention_years: i64,
    /// Conversations (on this PC) whose last message is older than the period: removed at the next
    /// daily run if the period is set.
    pub conversations_removed: i64,
    pub messages_removed: i64,
    /// The last activity before which a conversation is removed (RFC 3339).
    pub cutoff: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct PurgeReport {
    pub conversations_removed: i64,
    pub messages_removed: i64,
    pub files_removed: i64,
}

/// Natural key of the one `msg_settings` row (`sync::seeded_identity`).
pub const SETTINGS_KEY: &str = "default";

/// Seeds the `msg_settings` row with the identity every PC gives it (migration 303; again when it
/// is missing). An existing row is kept.
pub async fn ensure_settings_row(conn: &impl ConnectionTrait) -> AppResult<()> {
    let now = stamp(crate::clock::now());
    conn.execute(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        "INSERT OR IGNORE INTO msg_settings (id, entity_sync_id, retention_years, updated_by_id, created_at, updated_at, row_version) \
         VALUES (1, ?, ?, NULL, ?, ?, 1)",
        [
            crate::sync::identity::seeded_entity_sync_id("msg_settings", SETTINGS_KEY).into(),
            DEFAULT_RETENTION_YEARS.into(),
            now.clone().into(),
            now.into(),
        ],
    ))
    .await?;
    Ok(())
}

/// The period set for conversations (the default when the row is missing).
pub async fn retention_years(conn: &impl ConnectionTrait) -> AppResult<i64> {
    let years = conn
        .query_one(Statement::from_string(
            DbBackend::Sqlite,
            "SELECT retention_years FROM msg_settings WHERE id = 1".to_string(),
        ))
        .await?
        .map(|r| r.try_get::<i64>("", "retention_years"))
        .transpose()?
        .unwrap_or(DEFAULT_RETENTION_YEARS);
    // A value outside the range (received from a later version) is read within it.
    Ok(years.clamp(MIN_RETENTION_YEARS, MAX_RETENTION_YEARS))
}

pub async fn get_setting(conn: &impl ConnectionTrait) -> AppResult<RetentionSetting> {
    Ok(RetentionSetting {
        retention_years: retention_years(conn).await?,
        min_years: MIN_RETENTION_YEARS,
        max_years: MAX_RETENTION_YEARS,
        default_years: DEFAULT_RETENTION_YEARS,
    })
}

fn checked_years(years: i64) -> AppResult<i64> {
    if (MIN_RETENTION_YEARS..=MAX_RETENTION_YEARS).contains(&years) {
        Ok(years)
    } else {
        Err(refuse(
            ERR_RETENTION_OUT_OF_RANGE,
            format!("between {MIN_RETENTION_YEARS} and {MAX_RETENTION_YEARS} years"),
        ))
    }
}

/// The last activity before which a conversation is removed with this period.
pub fn cutoff(now: DateTime<Utc>, years: i64) -> DateTime<Utc> {
    let months = u32::try_from(years.max(0) * 12).unwrap_or(u32::MAX);
    now.checked_sub_months(Months::new(months))
        .unwrap_or(DateTime::<Utc>::MIN_UTC)
}

fn stamp(t: DateTime<Utc>) -> String {
    t.format("%Y-%m-%dT%H:%M:%SZ").to_string()
}

/// Threads whose last activity (last message, else creation) is before the bound `?`.
const EXPIRED_THREADS_SQL: &str = "SELECT t.id FROM msg_threads t \
     WHERE COALESCE((SELECT MAX(m.sent_at) FROM msg_messages m WHERE m.thread_id = t.id), t.created_at) < ?";

/// What a period would remove now on this PC.
pub async fn preview(conn: &impl ConnectionTrait, years: i64, now: DateTime<Utc>) -> AppResult<RetentionPreview> {
    let years = checked_years(years)?;
    let bound = stamp(cutoff(now, years));
    let row = conn
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            format!(
                "SELECT (SELECT COUNT(*) FROM ({EXPIRED_THREADS_SQL})) AS threads, \
                        (SELECT COUNT(*) FROM msg_messages WHERE thread_id IN ({EXPIRED_THREADS_SQL})) AS messages"
            ),
            [bound.clone().into(), bound.clone().into()],
        ))
        .await?;
    let (threads, messages) = match row {
        Some(r) => (r.try_get::<i64>("", "threads")?, r.try_get::<i64>("", "messages")?),
        None => (0, 0),
    };
    Ok(RetentionPreview {
        retention_years: years,
        conversations_removed: threads,
        messages_removed: messages,
        cutoff: bound,
    })
}

/// Sets the period (the command checked `msg.manage` and the step-up); one audit line.
pub async fn set_years<C: ConnectionTrait + TransactionTrait>(
    db: &C,
    actor_id: i64,
    years: i64,
) -> AppResult<RetentionSetting> {
    let years = checked_years(years)?;
    let before = retention_years(db).await?;
    let txn = db.begin().await?;
    // The row every PC seeds (migration 303) is seeded again here if it is missing.
    ensure_settings_row(&txn).await?;
    txn.execute(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        "UPDATE msg_settings SET retention_years = ?, updated_by_id = ?, updated_at = ?, row_version = row_version + 1 \
          WHERE id = 1",
        [years.into(), actor_id.into(), stamp(crate::clock::now()).into()],
    ))
    .await?;
    crate::audit::writer::write_audit_event_in(
        &txn,
        crate::audit::writer::AuditEventInput {
            action_code: "msg.retention.changed".to_string(),
            target_type: Some("msg_settings".to_string()),
            target_id: Some(SETTINGS_KEY.to_string()),
            actor_id: Some(actor_id),
            auth_context: "step_up".to_string(),
            result: "success".to_string(),
            before_hash: None,
            after_hash: None,
            retention_class: "standard".to_string(),
            details_json: Some(serde_json::json!({ "before_years": before, "after_years": years })),
        },
    )
    .await?;
    txn.commit().await?;
    get_setting(db).await
}

/// Removes the expired conversations on this connection (capture must be suppressed by the
/// caller). Returns what was removed and the relative paths of the files to delete from disk.
pub async fn purge_in(conn: &impl ConnectionTrait, now: DateTime<Utc>) -> AppResult<(PurgeReport, Vec<String>)> {
    let years = retention_years(conn).await?;
    let bound = stamp(cutoff(now, years));
    let threads: Vec<i64> = conn
        .query_all(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            EXPIRED_THREADS_SQL,
            [bound.into()],
        ))
        .await?
        .iter()
        .map(|r| r.try_get::<i64>("", "id"))
        .collect::<Result<_, _>>()?;
    let mut report = PurgeReport::default();
    let mut files = Vec::new();
    for chunk in threads.chunks(200) {
        let marks = vec!["?"; chunk.len()].join(",");
        let ids: Vec<sea_orm::Value> = chunk.iter().map(|i| sea_orm::Value::from(*i)).collect();
        let messages_of = format!("SELECT entity_sync_id FROM msg_messages WHERE thread_id IN ({marks})");
        let media = conn
            .query_all(Statement::from_sql_and_values(
                DbBackend::Sqlite,
                format!(
                    "SELECT entity_sync_id, relative_path FROM media_attachments \
                      WHERE parent_entity_type = '{}' AND parent_entity_sync_id IN ({messages_of})",
                    super::attachments::PARENT_TYPE
                ),
                ids.clone(),
            ))
            .await?;
        for m in &media {
            let sync_id: String = m.try_get("", "entity_sync_id")?;
            if let Some(path) = m.try_get::<Option<String>>("", "relative_path")? {
                files.push(path);
            }
            conn.execute(Statement::from_sql_and_values(
                DbBackend::Sqlite,
                "DELETE FROM sync_media_downloads WHERE entity_sync_id = ?",
                [sync_id.into()],
            ))
            .await?;
        }
        conn.execute(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            format!(
                "DELETE FROM media_attachments WHERE parent_entity_type = '{}' AND parent_entity_sync_id IN ({messages_of})",
                super::attachments::PARENT_TYPE
            ),
            ids.clone(),
        ))
        .await?;
        report.files_removed += i64::try_from(media.len()).unwrap_or(0);
        for sql in [
            format!("DELETE FROM msg_user_marks WHERE thread_id IN ({marks})"),
            format!(
                "DELETE FROM msg_message_links WHERE message_id IN (SELECT id FROM msg_messages WHERE thread_id IN ({marks}))"
            ),
            format!("DELETE FROM msg_thread_participants WHERE thread_id IN ({marks})"),
        ] {
            conn.execute(Statement::from_sql_and_values(DbBackend::Sqlite, sql, ids.clone()))
                .await?;
        }
        // References to the removed messages are cut first, wherever they are (an answer or a read
        // mark is checked to stay in its conversation on arrival, but a row held from before is
        // not trusted to): otherwise one stray reference would fail every daily run.
        let removed_messages = format!("SELECT id FROM msg_messages WHERE thread_id IN ({marks})");
        for sql in [
            format!("UPDATE msg_messages SET reply_to_message_id = NULL WHERE reply_to_message_id IN ({removed_messages})"),
            format!(
                "UPDATE msg_user_marks SET read_up_to_message_id = NULL WHERE read_up_to_message_id IN ({removed_messages})"
            ),
        ] {
            conn.execute(Statement::from_sql_and_values(DbBackend::Sqlite, sql, ids.clone()))
                .await?;
        }
        let removed = conn
            .execute(Statement::from_sql_and_values(
                DbBackend::Sqlite,
                format!("DELETE FROM msg_messages WHERE thread_id IN ({marks})"),
                ids.clone(),
            ))
            .await?
            .rows_affected();
        report.messages_removed += i64::try_from(removed).unwrap_or(0);
        let removed = conn
            .execute(Statement::from_sql_and_values(
                DbBackend::Sqlite,
                format!("DELETE FROM msg_threads WHERE id IN ({marks})"),
                ids,
            ))
            .await?
            .rows_affected();
        report.conversations_removed += i64::try_from(removed).unwrap_or(0);
    }
    if report.conversations_removed > 0 {
        crate::audit::writer::write_audit_event_in(
            conn,
            crate::audit::writer::AuditEventInput {
                action_code: "msg.retention.purged".to_string(),
                target_type: Some("msg_settings".to_string()),
                target_id: Some(SETTINGS_KEY.to_string()),
                actor_id: None,
                auth_context: "system".to_string(),
                result: "success".to_string(),
                before_hash: None,
                after_hash: None,
                retention_class: "standard".to_string(),
                details_json: Some(serde_json::json!({
                    "retention_years": years,
                    "conversations_removed": report.conversations_removed,
                    "messages_removed": report.messages_removed,
                    "files_removed": report.files_removed,
                })),
            },
        )
        .await?;
    }
    Ok((report, files))
}

async fn last_purge(conn: &impl ConnectionTrait) -> AppResult<Option<DateTime<Utc>>> {
    Ok(conn
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT value FROM system_config WHERE key = ?",
            [LAST_PURGE_KEY.into()],
        ))
        .await?
        .map(|r| r.try_get::<String>("", "value"))
        .transpose()?
        .and_then(|v| DateTime::parse_from_rfc3339(&v).ok())
        .map(|t| t.with_timezone(&Utc)))
}

/// Runs the purge when the last run on this PC is a day old (or never ran): one transaction with
/// capture suppressed, then the files are deleted from disk. Returns `None` when it was not due.
pub async fn purge_if_due<C: ConnectionTrait + TransactionTrait>(
    db: &C,
    media_root: Option<&Path>,
    now: DateTime<Utc>,
) -> AppResult<Option<PurgeReport>> {
    if last_purge(db)
        .await?
        .is_some_and(|t| now - t < chrono::Duration::hours(PURGE_EVERY_HOURS))
    {
        return Ok(None);
    }
    let txn = db.begin().await?;
    crate::sync::capture::begin_suppression(&txn).await?;
    let (report, files) = purge_in(&txn, now).await?;
    txn.execute(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        "INSERT INTO system_config (key, value, updated_at) VALUES (?, ?, ?) \
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
        [LAST_PURGE_KEY.into(), now.to_rfc3339().into(), now.to_rfc3339().into()],
    ))
    .await?;
    crate::sync::capture::end_suppression(&txn).await?;
    txn.commit().await?;
    if let Some(root) = media_root {
        for path in files {
            let Some(relative) = crate::sync::media::media_storage_path(&path) else {
                continue;
            };
            if !path.starts_with(&format!("{}/", super::attachments::STORAGE_DIRECTORY)) {
                continue;
            }
            let absolute: PathBuf = root.join(relative);
            // A file already gone is fine; another failure is logged, the rows are already removed.
            if let Err(e) = std::fs::remove_file(&absolute) {
                if e.kind() != std::io::ErrorKind::NotFound {
                    tracing::warn!(error = %e, "messaging::retention could not delete an attachment file");
                }
            }
        }
    }
    Ok(Some(report))
}

/// Background loop: checks every hour whether the daily purge is due (non-fatal).
pub async fn start_purge_scheduler(db: sea_orm::DatabaseConnection, media_root: Option<PathBuf>) {
    let mut ticker = tokio::time::interval(tokio::time::Duration::from_secs(3600));
    loop {
        ticker.tick().await;
        match purge_if_due(&db, media_root.as_deref(), crate::clock::now()).await {
            Ok(Some(report)) if report.conversations_removed > 0 => tracing::info!(
                conversations = report.conversations_removed,
                messages = report.messages_removed,
                files = report.files_removed,
                "messaging::retention purge"
            ),
            Ok(_) => {}
            Err(err) => tracing::error!(error = %err, "messaging::retention purge failed"),
        }
    }
}
