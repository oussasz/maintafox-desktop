//! OT structurer, part 2: the "À structurer" queue of the equipment's Historique tab (ADR-006).
//!
//! The failure lines of one piece of equipment that have no failure coding, and an AI proposal for
//! each, line by line. Nothing is written here: the person keeps, changes or clears each proposed
//! value and saves through the existing command (`save_wo_history_coding`, `ot.edit` at the
//! record's site), which audits the save as today.
//!
//! - `ai_list_history_to_structure`: `ia.use`, and `eq.view` at the equipment's site; the work
//!   order lines only within the reader's `ot.view` sites (none without it).
//! - `ai_propose_history_coding`: for an imported record the same rights, on the record's
//!   equipment; for a work order `ia.use` and `ot.view` at the work order's site, as at close-out.
//!   Proposes the failure mode, detection method and effect; the cause and its mechanism only from
//!   a cause the person wrote (a work order's root cause; an imported record has none). Stopped with
//!   `ai_cancel_chat` (the window leaves the page, or the person stops it).
//!
//! Lines:
//! - imported history records (`wo_history_records`) marked as a failure at import and with no
//!   failure mode. Their `is_failure` is never touched (it was set at import). Saved with
//!   `save_wo_history_coding`.
//! - closed work orders that are a real failure ("vraie panne", `wo::types::effective_failure_sql`)
//!   whose failure coding has no failure mode, so MTBF and Pareto cover the old work orders too.
//!   Saved with `complete_closed_wo_coding` (`wo::post_close_coding`: `ot.edit` at the work order's
//!   site, audited, the work order stays closed).

use sea_orm::{ConnectionTrait, DbBackend, Statement};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, State};

use crate::ai::structurer::{CodingAsk, CodingCatalogue, CodingField, CodingText};
use crate::ai::{structurer_db, AiRuntime};
use crate::auth::rbac::PermissionScope;
use crate::auth::scope::{AccessMap, Anchor};
use crate::commands::ai::{AiStructureOutcome, StructureStatus};
use crate::errors::{AppError, AppResult};
use crate::rbac::permissions::{EQ_VIEW, IA_USE, OT_VIEW};
use crate::state::AppState;
use crate::wo::access::ScopeSql;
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

/// Only from a cause the person wrote (never a root cause the AI guessed), as at close-out.
pub const FROM_WRITTEN_CAUSE: [CodingField; 2] = [CodingField::Cause, CodingField::Mechanism];

/// The kind of a line of the queue.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum HistoryLineKind {
    /// An imported history record: the failure coding is proposed.
    #[default]
    HistoryRecord,
    /// A closed work order that is a real failure: its failure coding is completed after the close.
    WorkOrder,
}

/// One failure line without failure coding.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryLine {
    pub kind: HistoryLineKind,
    /// The id of the line's record (imported record or work order), for the save and the proposal
    /// only; never shown.
    pub record_id: i64,
    /// The work order number (of the former system for an imported record; business reference,
    /// shown).
    pub reference: String,
    pub row_version: i64,
    pub started_at: String,
    pub ended_at: String,
    /// The nature (work order type) label from the reference data.
    pub nature_label: Option<String>,
    pub description: Option<String>,
    pub work_done: Option<String>,
    /// The root cause the person wrote on the work order (an imported record has none): the AI
    /// proposes the cause and its mechanism only from it.
    pub written_cause: Option<String>,
    /// The close recorded "cause non déterminée": the cause and mechanism stay empty.
    pub cause_not_determined: bool,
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

/// The joins of a work order line: its status, its type (nature) and the one failure coding row
/// every reader uses (aliases `wo`, `wos`, `wot`, `fd`).
fn wo_line_joins() -> String {
    format!(
        "FROM work_orders wo \
         JOIN work_order_statuses wos ON wos.id = wo.status_id \
         LEFT JOIN reference_values wot ON wot.id = wo.type_id \
         LEFT JOIN work_order_failure_details fd ON fd.id = {}",
        crate::wo::closeout::failure_detail_of_wo_sql("wo.id")
    )
}

/// A closed work order that is a real failure and still needs its failure mode (aliases of
/// [`wo_line_joins`]).
fn uncoded_wo_sql() -> String {
    format!(
        "wos.code = 'closed' AND {} = 1 AND fd.failure_mode_id IS NULL",
        crate::wo::types::effective_failure_sql("wo", "wot.semantic_tag")
    )
}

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

/// The uncoded failure lines of one piece of equipment, most recent first: its imported records,
/// and its closed work orders within `wo_scope` (the reader's `ot.view` sites; `None`: no work
/// order lines).
pub async fn list_uncoded(
    db: &impl ConnectionTrait,
    equipment_id: i64,
    wo_scope: Option<&ScopeSql>,
) -> AppResult<HistoryQueue> {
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
            written_cause: None,
            cause_not_determined: false,
        });
    }
    let (wo_total, wo_lines) = match wo_scope {
        Some(scope) => list_uncoded_wos(db, equipment_id, scope).await?,
        None => (0, Vec::new()),
    };
    lines.extend(wo_lines);
    // Most recent first across both kinds (ISO dates and times compare as text).
    lines.sort_by(|a, b| b.ended_at.cmp(&a.ended_at).then(b.record_id.cmp(&a.record_id)));
    lines.truncate(usize::try_from(MAX_QUEUE_LINES).unwrap_or(usize::MAX));
    Ok(HistoryQueue {
        total: total + wo_total,
        lines,
    })
}

/// The closed work orders of the equipment to code, within `scope`: their count and the first
/// [`MAX_QUEUE_LINES`], most recent first.
async fn list_uncoded_wos(
    db: &impl ConnectionTrait,
    equipment_id: i64,
    scope: &ScopeSql,
) -> AppResult<(i64, Vec<HistoryLine>)> {
    let joins = wo_line_joins();
    let filter = format!("wo.equipment_id = ? AND {} AND {}", uncoded_wo_sql(), scope.predicate);
    let mut binds: Vec<sea_orm::Value> = vec![equipment_id.into()];
    binds.extend(scope.binds.iter().cloned());
    let total: i64 = db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            format!("SELECT COUNT(*) AS n {joins} WHERE {filter}"),
            binds.clone(),
        ))
        .await?
        .map(|row| row.try_get("", "n"))
        .transpose()?
        .unwrap_or(0);
    binds.push(MAX_QUEUE_LINES.into());
    let rows = db
        .query_all(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            format!(
                "SELECT wo.id, wo.code, wo.row_version, COALESCE(wo.actual_start, wo.created_at) AS started_at, \
                        COALESCE(wo.closed_at, wo.actual_end, wo.updated_at) AS ended_at, \
                        COALESCE(NULLIF(TRIM(wo.description), ''), wo.title) AS description, \
                        COALESCE(NULLIF(TRIM(fd.notes), ''), wo.corrective_action_summary) AS work_done, \
                        NULLIF(TRIM(wo.root_cause_summary), '') AS written_cause, \
                        COALESCE(fd.cause_not_determined, 0) AS cause_nd, wo.downtime_hours, \
                        fd.failure_cause_id, fd.failure_mechanism_id, fd.detection_method_id, fd.failure_effect_id, \
                        COALESCE(wot.label, wot.code) AS nature_label \
                 {joins} WHERE {filter} \
                 ORDER BY ended_at DESC, wo.id DESC LIMIT ?"
            ),
            binds,
        ))
        .await?;
    let mut lines = Vec::with_capacity(rows.len());
    for row in rows {
        lines.push(HistoryLine {
            kind: HistoryLineKind::WorkOrder,
            record_id: row.try_get("", "id")?,
            reference: row.try_get("", "code")?,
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
            written_cause: row.try_get("", "written_cause")?,
            cause_not_determined: row.try_get::<i64>("", "cause_nd")? != 0,
        });
    }
    Ok((total, lines))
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

/// What the model reads of one closed work order, and what may be proposed for it.
#[derive(Debug, Clone)]
pub struct WoText {
    /// `is_failure`: closed and a real failure, with no failure mode yet (a line of the queue).
    pub record: RecordText,
    /// The person wrote a root cause, and the close did not record "cause non déterminée".
    pub cause_allowed: bool,
}

/// The work order's own words on labelled lines, as the close-out text: its title, description
/// ("Constat"), the close-out narrative ("Compte rendu"), the root cause and the corrective action,
/// each cut at [`MAX_PART_CHARS`].
pub fn wo_coding_text(parts: [(&str, Option<&str>); 5]) -> String {
    parts
        .into_iter()
        .filter_map(|(label, value)| {
            let value: String = value.unwrap_or("").trim().chars().take(MAX_PART_CHARS).collect();
            (!value.is_empty()).then(|| format!("{label} : {value}"))
        })
        .collect::<Vec<_>>()
        .join("\n")
}

/// The catalogue asked for a work order: never the symptom (the queue does not save it), and the
/// cause and its mechanism only from a cause the person wrote.
pub fn for_work_orders(mut catalogue: CodingCatalogue, cause_allowed: bool) -> CodingCatalogue {
    catalogue.values.remove(&CodingField::Symptom);
    if !cause_allowed {
        for field in FROM_WRITTEN_CAUSE {
            catalogue.values.remove(&field);
        }
    }
    catalogue
}

/// Reads a work order for a proposal (not found when it does not exist).
pub async fn wo_text(db: &impl ConnectionTrait, wo_id: i64) -> AppResult<WoText> {
    let row = db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            format!(
                "SELECT wo.equipment_id, CASE WHEN {} THEN 1 ELSE 0 END AS to_code, \
                        wo.title, wo.description, fd.notes, wo.root_cause_summary, wo.corrective_action_summary, \
                        COALESCE(fd.cause_not_determined, 0) AS cause_nd, \
                        COALESCE(e.asset_id_code, '') AS eq_code, COALESCE(e.name, '') AS eq_name \
                 {} LEFT JOIN equipment e ON e.id = wo.equipment_id WHERE wo.id = ?",
                uncoded_wo_sql(),
                wo_line_joins()
            ),
            [wo_id.into()],
        ))
        .await?
        .ok_or_else(|| AppError::NotFound {
            entity: "WorkOrder".into(),
            id: wo_id.to_string(),
        })?;
    let get = |c: &str| row.try_get::<Option<String>>("", c);
    let (title, description, notes, cause, action) = (
        get("title")?,
        get("description")?,
        get("notes")?,
        get("root_cause_summary")?,
        get("corrective_action_summary")?,
    );
    let own = |v: &Option<String>| v.as_deref().map_or(0, |s| s.trim().chars().count());
    let code: String = row.try_get("", "eq_code")?;
    let name: String = row.try_get("", "eq_name")?;
    let cause_nd = row.try_get::<i64>("", "cause_nd")? != 0;
    Ok(WoText {
        cause_allowed: own(&cause) > 0 && !cause_nd,
        record: RecordText {
            equipment_id: row.try_get::<Option<i64>>("", "equipment_id")?.unwrap_or_default(),
            is_failure: row.try_get::<i64>("", "to_code")? == 1,
            own_chars: own(&title) + own(&description) + own(&notes) + own(&cause) + own(&action),
            text: CodingText {
                text: wo_coding_text([
                    ("Titre", title.as_deref()),
                    ("Constat", description.as_deref()),
                    ("Compte rendu", notes.as_deref()),
                    ("Cause", cause.as_deref()),
                    ("Action", action.as_deref()),
                ]),
                equipment: [code, name]
                    .into_iter()
                    .filter(|s| !s.trim().is_empty())
                    .collect::<Vec<_>>()
                    .join(" — "),
            },
        },
    })
}

/// The checks before a work order proposal, in order: `ot.view` held somewhere (so a work order's
/// existence is told only to a work order reader), the work order (not found), `ot.view` at its
/// site (`wo::access::check_on_wo`, as at close-out).
pub async fn propose_wo_preflight(db: &impl ConnectionTrait, access: &AccessMap, wo_id: i64) -> AppResult<WoText> {
    crate::wo::access::check_on_wo(db, access, OT_VIEW, wo_id).await?;
    wo_text(db, wo_id).await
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
    let access = crate::auth::scope::access_map_cached(&state.db, &state.permission_cache, user.user_id).await?;
    let wo_scope = access.scope_of(OT_VIEW);
    let wo_scope = wo_scope.is_anywhere().then(|| ScopeSql::of(&wo_scope));
    list_uncoded(&state.db, equipment_id, wo_scope.as_ref()).await
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiProposeHistoryCodingRequest {
    pub request_id: String,
    /// The line's kind (an imported record when not sent).
    #[serde(default)]
    pub kind: HistoryLineKind,
    pub record_id: i64,
}

/// Proposes the failure coding of one line from its own words: the failure mode, detection method
/// and effect, and for a work order with a written root cause the cause and its mechanism. Only
/// values of the plant's reference data come back (checked in Rust); nothing is saved.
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
    let (record, catalogue) = match request.kind {
        HistoryLineKind::HistoryRecord => {
            let record = propose_preflight(&state.db, &access, request.record_id).await?;
            require_read_at(&state, user.user_id, record.equipment_id).await?;
            (record, for_records(structurer_db::load_catalogue(&state.db).await?))
        }
        HistoryLineKind::WorkOrder => {
            let wo = propose_wo_preflight(&state.db, &access, request.record_id).await?;
            crate::wo::access::require_on_wo(
                &state.db,
                &state.permission_cache,
                user.user_id,
                OT_VIEW,
                request.record_id,
            )
            .await?;
            let catalogue = for_work_orders(structurer_db::load_catalogue(&state.db).await?, wo.cause_allowed);
            (wo.record, catalogue)
        }
    };
    if !worth_asking(&record) {
        return Ok(AiStructureOutcome {
            status: StructureStatus::NothingFound,
            proposal: None,
        });
    }
    let ask = CodingAsk {
        coding: true,
        real_failure: false,
    };
    crate::commands::ai::run_structurer(&app, &rt, &request.request_id, record.text, &catalogue, ask).await
}

#[cfg(test)]
#[path = "ai_history_tests.rs"]
mod tests;
