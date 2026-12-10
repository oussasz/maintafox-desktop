//! OT structurer, part 2: the "À structurer" queue of the equipment's Historique tab (ADR-006).
//!
//! The failure lines of one piece of equipment that have no failure coding, and an AI proposal for
//! each, line by line. Nothing is written here: the person keeps, changes or clears each proposed
//! value and saves through the existing command (`save_wo_history_coding`, `ot.edit` at the
//! record's site), which audits the save as today.
//!
//! - `ai_list_history_to_structure`: `ia.use`, and `eq.view` at the equipment's site.
//! - `ai_propose_history_coding`: the same rights, on the record's equipment. Proposes the failure
//!   mode, detection method and effect (never a cause or mechanism: none is written). Stopped with
//!   `ai_cancel_chat` (the window leaves the page, or the person stops it).
//!
//! Lines today: imported history records (`wo_history_records`) marked as a failure at import and
//! with no failure mode. Their `is_failure` is never touched (it was set at import).

use sea_orm::{ConnectionTrait, DbBackend, Statement};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, State};

use crate::ai::structurer::{CodingAsk, CodingCatalogue, CodingField, CodingText};
use crate::ai::{structurer_db, AiRuntime};
use crate::auth::rbac::PermissionScope;
use crate::auth::scope::{AccessMap, Anchor};
use crate::commands::ai::{AiStructureOutcome, StructureStatus};
use crate::errors::{AppError, AppResult};
use crate::rbac::permissions::{EQ_VIEW, IA_USE};
use crate::state::AppState;
use crate::{require_permission, require_session};

/// At most this many lines are sent to the window (the count says how many there are in all).
pub const MAX_QUEUE_LINES: u64 = 200;

/// Shortest text worth sending to the model (the record's own characters, labels not counted),
/// as at close-out.
const MIN_TEXT_CHARS: usize = 8;

/// At most this many characters of each part (description, work done) reach the model, so a long
/// description never pushes the work done out of the shared text limit.
pub const MAX_PART_CHARS: usize = 2_000;

/// Not asked for an imported record: it has no symptom column, and no written cause.
pub const UNASKED_FOR_RECORDS: [CodingField; 3] = [CodingField::Symptom, CodingField::Cause, CodingField::Mechanism];

/// The kind of a line of the queue.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum HistoryLineKind {
    /// An imported history record: the failure coding is proposed.
    HistoryRecord,
}

/// One failure line without failure coding.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryLine {
    pub kind: HistoryLineKind,
    /// For the save and the proposal only; never shown.
    pub record_id: i64,
    /// The work order number of the former system (business reference, shown).
    pub reference: String,
    pub row_version: i64,
    pub started_at: String,
    pub ended_at: String,
    /// The nature (work order type) label from the reference data.
    pub nature_label: Option<String>,
    pub description: Option<String>,
    pub work_done: Option<String>,
    pub downtime_hours: Option<f64>,
    /// The coding the record already has (reference value ids; the mode is empty by definition).
    /// Sent back unchanged with the save unless the person changes it.
    pub failure_cause_id: Option<i64>,
    pub failure_mechanism_id: Option<i64>,
    pub detection_method_id: Option<i64>,
    pub failure_effect_id: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryQueue {
    /// All the lines to structure of the equipment.
    pub total: i64,
    /// The first [`MAX_QUEUE_LINES`], most recent first.
    pub lines: Vec<HistoryLine>,
}

/// An imported record that still needs its failure coding (alias `h`).
const UNCODED_RECORD_SQL: &str = "h.is_failure = 1 AND h.failure_mode_id IS NULL";

/// The site anchor of an equipment: the org node it is installed at (installed nowhere: plant-wide
/// readers only).
async fn equipment_anchor(db: &impl ConnectionTrait, equipment_id: i64) -> AppResult<Anchor> {
    Ok(Anchor::of(crate::wo::access::equipment_node(db, equipment_id).await?))
}

/// `eq.view` at the site the equipment is installed at: refused when held nowhere (checked first),
/// then outside the reader's sites. The commands also run [`require_read_at`] (the same scope,
/// then the entitlement and licence checks).
pub async fn check_read_at_equipment(
    db: &impl ConnectionTrait,
    access: &AccessMap,
    equipment_id: i64,
) -> AppResult<()> {
    let scope = crate::wo::access::check_anywhere(access, EQ_VIEW)?;
    crate::auth::scope::check_anchor(db, &scope, EQ_VIEW, equipment_anchor(db, equipment_id).await?).await
}

/// The command form: `eq.view` at the equipment's site, then the entitlement and licence checks of
/// the equipment right (the shared `require_at`).
async fn require_read_at(state: &AppState, user_id: i32, equipment_id: i64) -> AppResult<()> {
    let anchor = equipment_anchor(&state.db, equipment_id).await?;
    crate::auth::scope::require_at(&state.db, &state.permission_cache, user_id, EQ_VIEW, anchor).await
}

/// The uncoded failure lines of one piece of equipment, most recent first.
pub async fn list_uncoded(db: &impl ConnectionTrait, equipment_id: i64) -> AppResult<HistoryQueue> {
    let total: i64 = db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            format!("SELECT COUNT(*) AS n FROM wo_history_records h WHERE h.equipment_id = ? AND {UNCODED_RECORD_SQL}"),
            [equipment_id.into()],
        ))
        .await?
        .map(|row| row.try_get("", "n"))
        .transpose()?
        .unwrap_or(0);
    let rows = db
        .query_all(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            format!(
                "SELECT h.id, h.import_ref, h.row_version, h.started_at, h.ended_at, h.description, h.work_done, \
                        h.downtime_hours, h.failure_cause_id, h.failure_mechanism_id, h.detection_method_id, \
                        h.failure_effect_id, COALESCE(t.label, t.code) AS nature_label \
                 FROM wo_history_records h \
                 LEFT JOIN reference_values t ON t.id = h.type_id \
                 WHERE h.equipment_id = ? AND {UNCODED_RECORD_SQL} \
                 ORDER BY h.ended_at DESC, h.id DESC \
                 LIMIT ?"
            ),
            [equipment_id.into(), MAX_QUEUE_LINES.into()],
        ))
        .await?;
    let mut lines = Vec::with_capacity(rows.len());
    for row in rows {
        lines.push(HistoryLine {
            kind: HistoryLineKind::HistoryRecord,
            record_id: row.try_get("", "id")?,
            reference: row.try_get("", "import_ref")?,
            row_version: row.try_get("", "row_version")?,
            started_at: row.try_get("", "started_at")?,
            ended_at: row.try_get("", "ended_at")?,
            nature_label: row.try_get("", "nature_label")?,
            description: row.try_get("", "description")?,
            work_done: row.try_get("", "work_done")?,
            downtime_hours: row.try_get("", "downtime_hours")?,
            failure_cause_id: row.try_get("", "failure_cause_id")?,
            failure_mechanism_id: row.try_get("", "failure_mechanism_id")?,
            detection_method_id: row.try_get("", "detection_method_id")?,
            failure_effect_id: row.try_get("", "failure_effect_id")?,
        });
    }
    Ok(HistoryQueue { total, lines })
}

/// What the model reads of one imported record, and the equipment it is on.
#[derive(Debug, Clone)]
pub struct RecordText {
    pub equipment_id: i64,
    pub is_failure: bool,
    /// The record's own characters (description and work done, trimmed, without the labels).
    pub own_chars: usize,
    pub text: CodingText,
}

/// The record's own words on labelled lines, as the close-out text: its description ("Constat":
/// the import defines it as what was found) and the work done ("Action"), each cut at
/// [`MAX_PART_CHARS`].
pub fn record_coding_text(description: Option<&str>, work_done: Option<&str>) -> String {
    [("Constat", description), ("Action", work_done)]
        .into_iter()
        .filter_map(|(label, value)| {
            let value: String = value.unwrap_or("").trim().chars().take(MAX_PART_CHARS).collect();
            (!value.is_empty()).then(|| format!("{label} : {value}"))
        })
        .collect::<Vec<_>>()
        .join("\n")
}

/// The catalogue asked for an imported record: it has no symptom, and no written cause, so the AI
/// never proposes a root cause or its mechanism the person did not write (same rule as at close-out).
pub fn for_records(mut catalogue: CodingCatalogue) -> CodingCatalogue {
    for field in UNASKED_FOR_RECORDS {
        catalogue.values.remove(&field);
    }
    catalogue
}

/// Reads an imported record for a proposal (not found when it does not exist).
pub async fn record_text(db: &impl ConnectionTrait, record_id: i64) -> AppResult<RecordText> {
    let row = db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT h.equipment_id, h.is_failure, h.description, h.work_done, \
                    COALESCE(e.asset_id_code, '') AS code, COALESCE(e.name, '') AS name \
             FROM wo_history_records h LEFT JOIN equipment e ON e.id = h.equipment_id WHERE h.id = ?",
            [record_id.into()],
        ))
        .await?
        .ok_or_else(|| AppError::NotFound {
            entity: "wo_history_record".into(),
            id: record_id.to_string(),
        })?;
    let description: Option<String> = row.try_get("", "description")?;
    let work_done: Option<String> = row.try_get("", "work_done")?;
    let code: String = row.try_get("", "code")?;
    let name: String = row.try_get("", "name")?;
    let own = |v: &Option<String>| v.as_deref().map_or(0, |s| s.trim().chars().count());
    Ok(RecordText {
        equipment_id: row.try_get("", "equipment_id")?,
        is_failure: row.try_get::<i64>("", "is_failure")? == 1,
        own_chars: own(&description) + own(&work_done),
        text: CodingText {
            text: record_coding_text(description.as_deref(), work_done.as_deref()),
            equipment: [code, name]
                .into_iter()
                .filter(|s| !s.trim().is_empty())
                .collect::<Vec<_>>()
                .join(" — "),
        },
    })
}

/// The checks before a proposal, in order: `eq.view` held somewhere (so a record's existence is
/// told only to an equipment reader), the record (not found), `eq.view` at its equipment's site.
pub async fn propose_preflight(db: &impl ConnectionTrait, access: &AccessMap, record_id: i64) -> AppResult<RecordText> {
    crate::wo::access::check_anywhere(access, EQ_VIEW)?;
    let record = record_text(db, record_id).await?;
    check_read_at_equipment(db, access, record.equipment_id).await?;
    Ok(record)
}

/// Only a failure is coded, and only from at least [`MIN_TEXT_CHARS`] of the record's own words.
pub fn worth_asking(record: &RecordText) -> bool {
    record.is_failure && record.own_chars >= MIN_TEXT_CHARS
}

/// The uncoded failure lines of a piece of equipment, for the "À structurer" queue.
#[tauri::command]
pub async fn ai_list_history_to_structure(equipment_id: i64, state: State<'_, AppState>) -> AppResult<HistoryQueue> {
    let user = require_session!(state);
    require_permission!(state, &user, IA_USE, PermissionScope::Global);
    require_read_at(&state, user.user_id, equipment_id).await?;
    list_uncoded(&state.db, equipment_id).await
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiProposeHistoryCodingRequest {
    pub request_id: String,
    pub record_id: i64,
}

/// Proposes the failure mode, detection method and effect of one imported record from its own
/// words. Only values of the plant's reference data come back (checked in Rust);
/// nothing is saved.
#[tauri::command]
pub async fn ai_propose_history_coding(
    app: AppHandle,
    state: State<'_, AppState>,
    rt: State<'_, AiRuntime>,
    request: AiProposeHistoryCodingRequest,
) -> AppResult<AiStructureOutcome> {
    let user = require_session!(state);
    require_permission!(state, &user, IA_USE, PermissionScope::Global);
    let access = crate::auth::scope::access_map_cached(&state.db, &state.permission_cache, user.user_id).await?;
    let record = propose_preflight(&state.db, &access, request.record_id).await?;
    require_read_at(&state, user.user_id, record.equipment_id).await?;
    if !worth_asking(&record) {
        return Ok(AiStructureOutcome {
            status: StructureStatus::NothingFound,
            proposal: None,
        });
    }
    let catalogue = for_records(structurer_db::load_catalogue(&state.db).await?);
    let ask = CodingAsk {
        coding: true,
        real_failure: false,
    };
    crate::commands::ai::run_structurer(&app, &rt, &request.request_id, record.text, &catalogue, ask).await
}

#[cfg(test)]
#[path = "ai_history_tests.rs"]
mod tests;
