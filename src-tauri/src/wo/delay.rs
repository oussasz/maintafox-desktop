//! WO delay and downtime segment management.
//!
//! Phase 2 - Sub-phase 05 - File 02 - Sprint S1.
//!
//! Delay segments track time lost waiting (linked to a delay_reason_code) and are
//! created automatically by `pause_wo` / `set_waiting_for_prerequisite`. This module
//! exposes read-only list views and a manual downtime segment API (OEE / TEEP input).
//!
//! Downtime segment `downtime_type` enum:
//!   - `full`         — full production stop
//!   - `partial`      — reduced throughput
//!   - `standby`      — equipment idle, no production demand
//!   - `quality_loss` — running but producing rejects

use crate::errors::{AppError, AppResult};
use crate::wo::execution_log::emit_execution_event;
use crate::wo::time::now_utc_z;
use crate::wo::workflow::state_machine::status_i18n_key;
use sea_orm::{ConnectionTrait, DatabaseConnection, DbBackend, Statement, TransactionTrait};
use serde::{Deserialize, Serialize};

// ═══════════════════════════════════════════════════════════════════════════════
// Types
// ═══════════════════════════════════════════════════════════════════════════════

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WoDelaySegment {
    pub id: i64,
    pub work_order_id: i64,
    pub started_at: String,
    pub ended_at: Option<String>,
    pub delay_reason_id: Option<i64>,
    pub comment: Option<String>,
    pub entered_by_id: Option<i64>,
    /// Read with the segment (the reason may belong to an earlier version of the list).
    #[serde(default)]
    pub delay_reason_code: Option<String>,
    #[serde(default)]
    pub delay_reason_label: Option<String>,
    #[serde(default)]
    pub entered_by_name: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WoDowntimeSegment {
    pub id: i64,
    pub work_order_id: i64,
    pub started_at: String,
    pub ended_at: Option<String>,
    pub downtime_type: String,
    pub comment: Option<String>,
    pub classification_code: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct OpenDowntimeInput {
    pub wo_id: i64,
    pub downtime_type: String,
    pub comment: Option<String>,
    pub actor_id: i64,
    pub classification_code: Option<String>,
}

// ═══════════════════════════════════════════════════════════════════════════════
// Helpers
// ═══════════════════════════════════════════════════════════════════════════════

fn decode_err(field: &str, e: sea_orm::DbErr) -> AppError {
    AppError::Internal(anyhow::anyhow!("Delay/Downtime row decode error for '{field}': {e}"))
}

fn map_delay_segment(row: &sea_orm::QueryResult) -> AppResult<WoDelaySegment> {
    Ok(WoDelaySegment {
        id: row.try_get::<i64>("", "id").map_err(|e| decode_err("id", e))?,
        work_order_id: row
            .try_get::<i64>("", "work_order_id")
            .map_err(|e| decode_err("work_order_id", e))?,
        started_at: row
            .try_get::<String>("", "started_at")
            .map_err(|e| decode_err("started_at", e))?,
        ended_at: row
            .try_get::<Option<String>>("", "ended_at")
            .map_err(|e| decode_err("ended_at", e))?,
        delay_reason_id: row
            .try_get::<Option<i64>>("", "delay_reason_id")
            .map_err(|e| decode_err("delay_reason_id", e))?,
        comment: row
            .try_get::<Option<String>>("", "comment")
            .map_err(|e| decode_err("comment", e))?,
        entered_by_id: row
            .try_get::<Option<i64>>("", "entered_by_id")
            .map_err(|e| decode_err("entered_by_id", e))?,
        delay_reason_code: row
            .try_get::<Option<String>>("", "delay_reason_code")
            .map_err(|e| decode_err("delay_reason_code", e))?,
        delay_reason_label: row
            .try_get::<Option<String>>("", "delay_reason_label")
            .map_err(|e| decode_err("delay_reason_label", e))?,
        entered_by_name: row
            .try_get::<Option<String>>("", "entered_by_name")
            .map_err(|e| decode_err("entered_by_name", e))?,
    })
}

fn map_downtime_segment(row: &sea_orm::QueryResult) -> AppResult<WoDowntimeSegment> {
    Ok(WoDowntimeSegment {
        id: row.try_get::<i64>("", "id").map_err(|e| decode_err("id", e))?,
        work_order_id: row
            .try_get::<i64>("", "work_order_id")
            .map_err(|e| decode_err("work_order_id", e))?,
        started_at: row
            .try_get::<String>("", "started_at")
            .map_err(|e| decode_err("started_at", e))?,
        ended_at: row
            .try_get::<Option<String>>("", "ended_at")
            .map_err(|e| decode_err("ended_at", e))?,
        downtime_type: row
            .try_get::<String>("", "downtime_type")
            .map_err(|e| decode_err("downtime_type", e))?,
        comment: row
            .try_get::<Option<String>>("", "comment")
            .map_err(|e| decode_err("comment", e))?,
        classification_code: row
            .try_get::<Option<String>>("", "classification_code")
            .map_err(|e| decode_err("classification_code", e))?,
    })
}

/// Load the WO status code.
async fn load_wo_status_code(db: &DatabaseConnection, wo_id: i64) -> AppResult<String> {
    let row = db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT wos.code AS status_code \
             FROM work_orders wo \
             JOIN work_order_statuses wos ON wos.id = wo.status_id \
             WHERE wo.id = ?",
            [wo_id.into()],
        ))
        .await?
        .ok_or_else(|| AppError::NotFound {
            entity: "WorkOrder".into(),
            id: wo_id.to_string(),
        })?;
    row.try_get::<String>("", "status_code")
        .map_err(|e| decode_err("status_code", e))
}

const VALID_DOWNTIME_TYPES: &[&str] = &["full", "partial", "standby", "quality_loss"];

const DELAY_SELECT: &str = "\
    SELECT s.id, s.work_order_id, s.started_at, s.ended_at, s.delay_reason_id, s.comment, s.entered_by_id, \
    rv.code AS delay_reason_code, rv.label AS delay_reason_label, \
    COALESCE(p.full_name, ua.display_name, ua.username) AS entered_by_name \
 FROM work_order_delay_segments s \
 LEFT JOIN reference_values rv ON rv.id = s.delay_reason_id \
 LEFT JOIN user_accounts ua ON ua.id = s.entered_by_id \
 LEFT JOIN personnel p ON p.id = ua.personnel_id";

const DOWNTIME_COLS: &str = "id, work_order_id, started_at, ended_at, downtime_type, comment, classification_code";

const VALID_CLASSIFICATION_CODES: &[&str] = &[
    "mechanical",
    "electrical",
    "waiting_spare",
    "waiting_approval",
    "operator_unavailable",
];

// ═══════════════════════════════════════════════════════════════════════════════
// A) open_downtime_segment
// ═══════════════════════════════════════════════════════════════════════════════

/// Manually open a downtime segment (OEE input).
/// WO must be in [in_progress, on_hold].
pub async fn open_downtime_segment(db: &DatabaseConnection, input: OpenDowntimeInput) -> AppResult<WoDowntimeSegment> {
    if !VALID_DOWNTIME_TYPES.contains(&input.downtime_type.as_str()) {
        return Err(AppError::ValidationFailed(vec![format!(
            "GATE_WO_DOWNTIME_TYPE_INVALID: downtime_type invalide : '{}'. Valeurs autorisées : full, partial, standby, quality_loss.",
            input.downtime_type
        )]));
    }

    if let Some(ref code) = input.classification_code {
        if !VALID_CLASSIFICATION_CODES.contains(&code.as_str()) {
            return Err(AppError::ValidationFailed(vec![format!(
                "GATE_WO_DOWNTIME_CLASS_INVALID: classification_code invalide : '{code}'. Valeurs autorisées : mechanical, electrical, \
                 waiting_spare, waiting_approval, operator_unavailable."
            )]));
        }
    }

    let status_code = load_wo_status_code(db, input.wo_id).await?;
    if !matches!(status_code.as_str(), "in_progress" | "on_hold") {
        let status_key = status_i18n_key(&status_code);
        return Err(AppError::ValidationFailed(vec![format!(
            "GATE_WO_DOWNTIME_STATUS:status={status_key}: Un segment de temps d'arrêt ne peut être ouvert qu'aux statuts \
             in_progress ou on_hold. Statut actuel : '{status_code}'."
        )]));
    }

    let now = now_utc_z();

    let inserted = db
        .execute(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "INSERT INTO work_order_downtime_segments \
         (work_order_id, started_at, downtime_type, comment, classification_code, changed_by_id) \
         VALUES (?, ?, ?, ?, ?, ?)",
            [
                input.wo_id.into(),
                now.into(),
                input.downtime_type.into(),
                input
                    .comment
                    .map(sea_orm::Value::from)
                    .unwrap_or(sea_orm::Value::from(None::<String>)),
                input
                    .classification_code
                    .map(sea_orm::Value::from)
                    .unwrap_or(sea_orm::Value::from(None::<String>)),
                input.actor_id.into(),
            ],
        ))
        .await?;

    let segment_rowid = crate::db::inserted_id(&inserted)?;
    let row = db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            format!(
                "SELECT {DOWNTIME_COLS} FROM work_order_downtime_segments \
                 WHERE rowid = ?"
            ),
            [segment_rowid.into()],
        ))
        .await?
        .ok_or_else(|| AppError::Internal(anyhow::anyhow!("Failed to re-read downtime segment after insert")))?;
    let segment = map_downtime_segment(&row)?;
    let _ = emit_execution_event(
        db,
        segment.work_order_id,
        "downtime_opened",
        "executionLog.downtimeOpened",
        serde_json::json!({ "downtime_type": segment.downtime_type }),
        Some("downtime"),
        Some(segment.id),
        Some(input.actor_id),
    )
    .await;
    Ok(segment)
}

/// Refusal of a downtime end while a lock is fitted under the work order's permits (by hand here;
/// the integrity repair says the same, `data_integrity::repair`).
pub(crate) const DOWNTIME_HELD_BY_LOCKS: &str = "GATE_DOWNTIME_HELD_BY_LOCKS: Le temps d'arrêt d'un OT dont un cadenas est encore posé sous ses permis se termine à la vérification de la dépose du dernier cadenas. (The downtime of a work order with a lock still fitted under its permits ends when the removal of its last lock is verified.)";

// ═══════════════════════════════════════════════════════════════════════════════
// B) close_downtime_segment
// ═══════════════════════════════════════════════════════════════════════════════

/// Close an open downtime segment (set ended_at). Its end is not a column its author answers for
/// (the application also ends it at the last lock removal): the segment's author
/// (`changed_by_id`, migration 309) is kept.
pub async fn close_downtime_segment(
    db: &DatabaseConnection,
    segment_id: i64,
    ended_at: Option<String>,
) -> AppResult<WoDowntimeSegment> {
    let close_ts = ended_at.unwrap_or_else(now_utc_z);

    // A lock still fitted under the work order's permits keeps its equipment isolated, so down,
    // whatever the work order's status: its downtime ends when the removal of the last lock is
    // verified (owner decision D4, `wo::execution::end_downtime_after_lock_removal`), never by hand
    // before.
    let held = db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            format!(
                "SELECT {} AS held FROM work_order_downtime_segments s WHERE s.id = ?",
                crate::permit::wo_gate::downtime_held_by_locks_sql("s.work_order_id")
            ),
            [segment_id.into()],
        ))
        .await?
        .map(|r| r.try_get::<i64>("", "held"))
        .transpose()
        .map_err(|e| AppError::Internal(anyhow::anyhow!("downtime lock check decode: {e}")))?
        .unwrap_or(0);
    if held != 0 {
        return Err(AppError::ValidationFailed(vec![DOWNTIME_HELD_BY_LOCKS.to_string()]));
    }

    // The segment end and the restore time of the work order's failure records it moves (RAMS
    // G5) are written together.
    let txn = db.begin().await?;
    let result = txn
        .execute(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "UPDATE work_order_downtime_segments SET ended_at = ? \
             WHERE id = ? AND ended_at IS NULL",
            [close_ts.into(), segment_id.into()],
        ))
        .await?;
    if result.rows_affected() > 0 {
        crate::reliability::queries::rederive_restore_of_segment(&txn, segment_id).await?;
    }
    txn.commit().await?;

    if result.rows_affected() == 0 {
        // Either not found or already closed — load to distinguish
        let exists = db
            .query_one(Statement::from_sql_and_values(
                DbBackend::Sqlite,
                "SELECT id FROM work_order_downtime_segments WHERE id = ?",
                [segment_id.into()],
            ))
            .await?;
        if exists.is_none() {
            return Err(AppError::NotFound {
                entity: "WoDowntimeSegment".into(),
                id: segment_id.to_string(),
            });
        }
        return Err(AppError::ValidationFailed(vec![
            "GATE_WO_DOWNTIME_ALREADY_CLOSED: Le segment de temps d'arrêt est déjà fermé.".to_string(),
        ]));
    }

    let row = db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            format!("SELECT {DOWNTIME_COLS} FROM work_order_downtime_segments WHERE id = ?"),
            [segment_id.into()],
        ))
        .await?
        .ok_or_else(|| AppError::NotFound {
            entity: "WoDowntimeSegment".into(),
            id: segment_id.to_string(),
        })?;
    let segment = map_downtime_segment(&row)?;
    let _ = emit_execution_event(
        db,
        segment.work_order_id,
        "downtime_closed",
        "executionLog.downtimeClosed",
        serde_json::json!({ "downtime_type": segment.downtime_type }),
        Some("downtime"),
        Some(segment.id),
        None,
    )
    .await;
    Ok(segment)
}

// ═══════════════════════════════════════════════════════════════════════════════
// C) list_delay_segments
// ═══════════════════════════════════════════════════════════════════════════════

pub async fn list_delay_segments(db: &DatabaseConnection, wo_id: i64) -> AppResult<Vec<WoDelaySegment>> {
    let rows = db
        .query_all(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            format!("{DELAY_SELECT} WHERE s.work_order_id = ? ORDER BY s.started_at ASC"),
            [wo_id.into()],
        ))
        .await?;
    rows.iter().map(map_delay_segment).collect()
}

// ═══════════════════════════════════════════════════════════════════════════════
// D) list_downtime_segments
// ═══════════════════════════════════════════════════════════════════════════════

pub async fn list_downtime_segments(db: &DatabaseConnection, wo_id: i64) -> AppResult<Vec<WoDowntimeSegment>> {
    let rows = db
        .query_all(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            format!(
                "SELECT {DOWNTIME_COLS} FROM work_order_downtime_segments \
                 WHERE work_order_id = ? ORDER BY started_at ASC"
            ),
            [wo_id.into()],
        ))
        .await?;
    rows.iter().map(map_downtime_segment).collect()
}
