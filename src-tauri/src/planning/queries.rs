use std::collections::{BTreeSet, HashMap};

use sea_orm::{ConnectionTrait, DatabaseConnection, DbBackend, QueryResult, Statement, TransactionTrait};
use serde_json::{json, Value};

use crate::errors::{AppError, AppResult};

use super::domain::{
    CandidateConflictSummary, ConflictReason, RefreshScheduleCandidatesInput, RefreshScheduleCandidatesResult,
    ScheduleBacklogSnapshot, ScheduleCandidate, ScheduleCandidateFilter, SchedulingConflict,
};

const CANDIDATE_COLS: &str = "sc.id,sc.source_type,sc.source_id,sc.source_di_id,sc.readiness_status,sc.readiness_score,sc.priority_id,sc.required_skill_set_json,sc.required_parts_ready,sc.permit_status,sc.shutdown_requirement,sc.prerequisite_status,sc.estimated_duration_hours,sc.planned_crew_size,sc.assigned_personnel_id,sc.assigned_team_id,sc.window_start,sc.window_end,sc.suggested_assignees_json,sc.availability_conflict_count,sc.skill_match_score,sc.estimated_labor_cost_range_json,sc.blocking_flags_json,sc.open_work_count,sc.next_available_window,sc.estimated_assignment_risk,sc.risk_reason_codes_json,sc.row_version,sc.created_at,sc.updated_at";
const CANDIDATE_JOIN_COLS: &str = "\
    CASE sc.source_type \
        WHEN 'work_order' THEN wo.code \
        WHEN 'pm_occurrence' THEN COALESCE(pp.code, 'PM-' || CAST(sc.source_id AS TEXT)) \
        WHEN 'inspection_follow_up' THEN ir.code \
        ELSE NULL \
    END AS source_code, \
    CASE sc.source_type \
        WHEN 'work_order' THEN wo.title \
        WHEN 'pm_occurrence' THEN COALESCE(pp.title, po.status) \
        WHEN 'inspection_follow_up' THEN ir.title \
        ELSE NULL \
    END AS source_title, \
    CASE WHEN t.id IS NOT NULL THEN t.name || ' (' || t.code || ')' ELSE NULL END AS assigned_team_label, \
    p.full_name AS assigned_personnel_name, \
    ul.label AS priority_label, ul.code AS priority_code, ul.sort_order AS priority_rank";
const CANDIDATE_JOINS: &str = "\
    LEFT JOIN work_orders wo ON sc.source_type = 'work_order' AND wo.id = sc.source_id \
    LEFT JOIN pm_occurrences po ON sc.source_type = 'pm_occurrence' AND po.id = sc.source_id \
    LEFT JOIN pm_plans pp ON pp.id = po.pm_plan_id \
    LEFT JOIN intervention_requests ir ON sc.source_type = 'inspection_follow_up' AND ir.id = sc.source_id \
    LEFT JOIN teams t ON t.id = sc.assigned_team_id \
    LEFT JOIN personnel p ON p.id = sc.assigned_personnel_id \
    LEFT JOIN reference_values ul ON ul.id = sc.priority_id";
const CONFLICT_COLS: &str =
    "id,candidate_id,conflict_type,reference_type,reference_id,reason_code,severity,details_json,resolved_at,created_at";

/// WO statuses that feed the planning backlog (Option B + legacy aliases).
/// Option B: `planning` (Kanban Planification), `ready` (Kanban Prêt).
/// Legacy: remapped by m20260814 but still referenced by older DBs / overlap checks.
pub(crate) const WO_SCHEDULE_CANDIDATE_STATUS_SQL: &str =
    "'planning','ready','planned','ready_to_schedule','assigned','waiting_for_prerequisite','awaiting_approval'";

// ── "Still to be scheduled": one rule ─────────────────────────────────────────
// Used when candidates are made (refresh), whenever the backlog is READ (the planning page, every
// home count), for the "to commit" bars and when a commitment is asked for. It is judged on the
// source as it is now: a candidate left in the table by an earlier refresh is neither shown nor
// counted once its source has moved on, and comes back if the source returns (reopened order).
//
// A preventive occurrence and the work order it carries are one job, shown on one line: the work
// order's while that order is to be scheduled (or holds the job's slot), otherwise the
// occurrence's (order still a draft, or cancelled). The other line is refused a commitment.

/// Work order still to be scheduled (aliases `wo` = `work_orders`, `wos` = its status): in a
/// planning status, and its job holds no slot through the occurrence it carries.
pub(crate) fn wo_to_schedule_sql() -> String {
    let slot_held = super::load::active_commitment_sql_as("jm");
    format!(
        "wos.code IN ({WO_SCHEDULE_CANDIDATE_STATUS_SQL}) AND wo.cancelled_at IS NULL \
         AND NOT EXISTS (SELECT 1 FROM schedule_commitments jm \
             JOIN pm_occurrences jo ON jo.id = jm.source_id \
             WHERE jm.source_type = 'pm_occurrence' AND jo.linked_work_order_id = wo.id AND {slot_held})"
    )
}

/// Occurrence statuses the refresh makes candidates of.
const PM_TO_SCHEDULE_STATUS_SQL: &str = "'generated','ready_for_scheduling','deferred'";
/// Occurrence statuses that end the wait for a slot.
const PM_SLOT_NO_LONGER_AWAITED_SQL: &str = "'scheduled','in_progress','completed','cancelled','missed'";
/// Work order statuses under which the occurrence it carries is started or done. A cancelled
/// order is not one: the preventive work is still due.
const WO_STARTED_OR_DONE_SQL: &str = "'in_progress','on_hold','completed','closed'";
/// Approved request not turned into a work order yet (alias `ir`).
const DI_TO_SCHEDULE_SQL: &str = "ir.status = 'approved' AND ir.converted_to_wo_id IS NULL";

/// The rule over a candidate (alias `sc`).
fn still_to_schedule_sql() -> String {
    let work_order = wo_to_schedule_sql();
    let order_holds_slot = super::load::active_commitment_sql_as("wm");
    format!(
        "CASE sc.source_type \
             WHEN 'work_order' THEN EXISTS (SELECT 1 FROM work_orders wo \
                 JOIN work_order_statuses wos ON wos.id = wo.status_id \
                 WHERE wo.id = sc.source_id AND {work_order}) \
             WHEN 'pm_occurrence' THEN NOT EXISTS (SELECT 1 FROM pm_occurrences po \
                 LEFT JOIN work_orders wo ON wo.id = po.linked_work_order_id \
                 LEFT JOIN work_order_statuses wos ON wos.id = wo.status_id \
                 WHERE po.id = sc.source_id AND (po.status IN ({PM_SLOT_NO_LONGER_AWAITED_SQL}) \
                     OR wos.code IN ({WO_STARTED_OR_DONE_SQL}) \
                     OR ({work_order} AND EXISTS (SELECT 1 FROM schedule_candidates ws \
                         WHERE ws.source_type = 'work_order' AND ws.source_id = wo.id)) \
                     OR EXISTS (SELECT 1 FROM schedule_commitments wm WHERE wm.source_type = 'work_order' \
                         AND wm.source_id = wo.id AND {order_holds_slot}))) \
             WHEN 'inspection_follow_up' THEN NOT EXISTS (SELECT 1 FROM intervention_requests ir \
                 WHERE ir.id = sc.source_id AND NOT ({DI_TO_SCHEDULE_SQL})) \
             ELSE 1 \
         END"
    )
}

/// Refuses a commitment at its start when the work behind the candidate is no longer to be
/// scheduled, before anything else is judged. An unknown candidate is left to the gates.
pub(crate) async fn enforce_still_to_schedule(db: &impl ConnectionTrait, candidate_id: i64) -> AppResult<()> {
    let row = db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            format!(
                "SELECT ({}) AS still_open FROM schedule_candidates sc WHERE sc.id = ?",
                still_to_schedule_sql()
            ),
            [candidate_id.into()],
        ))
        .await?;
    let Some(row) = row else {
        return Ok(());
    };
    let open: i64 = row.try_get("", "still_open").map_err(|e| decode_err("still_open", e))?;
    if open == 1 {
        return Ok(());
    }
    Err(crate::errors::org_validation_failed(
        "PLANNING_NOT_TO_SCHEDULE",
        "This work is not to be scheduled: it was committed, started, closed or cancelled, is carried by its work order, or is not ready for planning.",
        HashMap::new(),
    ))
}

/// OTs counted as concurrent assignee load during readiness evaluation: the shared "Open (work to
/// do)" rule (`wo::backlog::OPEN_STATUS_SQL`), the same as the person's workload and availability.
const WO_OPEN_ASSIGNMENT_STATUS_SQL: &str = crate::wo::backlog::OPEN_STATUS_SQL;

#[derive(Debug, Clone)]
struct EvaluatedConflict {
    conflict_type: String,
    reference_type: Option<String>,
    reference_id: Option<i64>,
    reason_code: String,
    severity: String,
    details_json: Option<String>,
    dimension: &'static str,
}

/// A conflict that refuses the commitment (the work cannot be done as planned).
pub(crate) const SEVERITY_BLOCKING: &str = "blocking";
/// A conflict the planner sees but that does not refuse the commitment: enforced later (OT
/// start for permits and LOTO, the commit itself for the named technician) or a reminder.
pub(crate) const SEVERITY_WARNING: &str = "warning";

/// Every severity but `warning` refuses the commitment (rows from before the split said `high` /
/// `medium`; an unknown severity fails closed).
pub(crate) fn is_blocking_severity(severity: &str) -> bool {
    severity != SEVERITY_WARNING
}

fn decode_err(column: &str, e: sea_orm::DbErr) -> AppError {
    AppError::Internal(anyhow::anyhow!("planning row decode failed for column '{column}': {e}"))
}

fn map_candidate(row: &QueryResult) -> AppResult<ScheduleCandidate> {
    Ok(ScheduleCandidate {
        id: row.try_get("", "id").map_err(|e| decode_err("id", e))?,
        source_type: row
            .try_get("", "source_type")
            .map_err(|e| decode_err("source_type", e))?,
        source_id: row.try_get("", "source_id").map_err(|e| decode_err("source_id", e))?,
        source_di_id: row
            .try_get("", "source_di_id")
            .map_err(|e| decode_err("source_di_id", e))?,
        readiness_status: row
            .try_get("", "readiness_status")
            .map_err(|e| decode_err("readiness_status", e))?,
        readiness_score: row
            .try_get("", "readiness_score")
            .map_err(|e| decode_err("readiness_score", e))?,
        priority_id: row
            .try_get("", "priority_id")
            .map_err(|e| decode_err("priority_id", e))?,
        required_skill_set_json: row
            .try_get("", "required_skill_set_json")
            .map_err(|e| decode_err("required_skill_set_json", e))?,
        required_parts_ready: row
            .try_get("", "required_parts_ready")
            .map_err(|e| decode_err("required_parts_ready", e))?,
        permit_status: row
            .try_get("", "permit_status")
            .map_err(|e| decode_err("permit_status", e))?,
        shutdown_requirement: row
            .try_get("", "shutdown_requirement")
            .map_err(|e| decode_err("shutdown_requirement", e))?,
        prerequisite_status: row
            .try_get("", "prerequisite_status")
            .map_err(|e| decode_err("prerequisite_status", e))?,
        estimated_duration_hours: row
            .try_get("", "estimated_duration_hours")
            .map_err(|e| decode_err("estimated_duration_hours", e))?,
        planned_crew_size: row
            .try_get("", "planned_crew_size")
            .map_err(|e| decode_err("planned_crew_size", e))?,
        assigned_personnel_id: row
            .try_get("", "assigned_personnel_id")
            .map_err(|e| decode_err("assigned_personnel_id", e))?,
        assigned_team_id: row
            .try_get("", "assigned_team_id")
            .map_err(|e| decode_err("assigned_team_id", e))?,
        window_start: row
            .try_get("", "window_start")
            .map_err(|e| decode_err("window_start", e))?,
        window_end: row.try_get("", "window_end").map_err(|e| decode_err("window_end", e))?,
        suggested_assignees_json: row
            .try_get("", "suggested_assignees_json")
            .map_err(|e| decode_err("suggested_assignees_json", e))?,
        availability_conflict_count: row
            .try_get("", "availability_conflict_count")
            .map_err(|e| decode_err("availability_conflict_count", e))?,
        skill_match_score: row
            .try_get("", "skill_match_score")
            .map_err(|e| decode_err("skill_match_score", e))?,
        estimated_labor_cost_range_json: row
            .try_get("", "estimated_labor_cost_range_json")
            .map_err(|e| decode_err("estimated_labor_cost_range_json", e))?,
        blocking_flags_json: row
            .try_get("", "blocking_flags_json")
            .map_err(|e| decode_err("blocking_flags_json", e))?,
        open_work_count: row
            .try_get("", "open_work_count")
            .map_err(|e| decode_err("open_work_count", e))?,
        next_available_window: row
            .try_get("", "next_available_window")
            .map_err(|e| decode_err("next_available_window", e))?,
        estimated_assignment_risk: row
            .try_get("", "estimated_assignment_risk")
            .map_err(|e| decode_err("estimated_assignment_risk", e))?,
        risk_reason_codes_json: row
            .try_get("", "risk_reason_codes_json")
            .map_err(|e| decode_err("risk_reason_codes_json", e))?,
        row_version: row
            .try_get("", "row_version")
            .map_err(|e| decode_err("row_version", e))?,
        created_at: row.try_get("", "created_at").map_err(|e| decode_err("created_at", e))?,
        updated_at: row.try_get("", "updated_at").map_err(|e| decode_err("updated_at", e))?,
        source_code: row.try_get::<Option<String>>("", "source_code").unwrap_or(None),
        source_title: row.try_get::<Option<String>>("", "source_title").unwrap_or(None),
        assigned_team_label: row.try_get::<Option<String>>("", "assigned_team_label").unwrap_or(None),
        assigned_personnel_name: row
            .try_get::<Option<String>>("", "assigned_personnel_name")
            .unwrap_or(None),
        priority_label: row.try_get::<Option<String>>("", "priority_label").unwrap_or(None),
        priority_code: row.try_get::<Option<String>>("", "priority_code").unwrap_or(None),
        priority_rank: row.try_get::<Option<i64>>("", "priority_rank").unwrap_or(None),
    })
}

fn map_conflict(row: &QueryResult) -> AppResult<SchedulingConflict> {
    Ok(SchedulingConflict {
        id: row.try_get("", "id").map_err(|e| decode_err("id", e))?,
        candidate_id: row
            .try_get("", "candidate_id")
            .map_err(|e| decode_err("candidate_id", e))?,
        conflict_type: row
            .try_get("", "conflict_type")
            .map_err(|e| decode_err("conflict_type", e))?,
        reference_type: row
            .try_get("", "reference_type")
            .map_err(|e| decode_err("reference_type", e))?,
        reference_id: row
            .try_get("", "reference_id")
            .map_err(|e| decode_err("reference_id", e))?,
        reason_code: row
            .try_get("", "reason_code")
            .map_err(|e| decode_err("reason_code", e))?,
        severity: row.try_get("", "severity").map_err(|e| decode_err("severity", e))?,
        details_json: row
            .try_get("", "details_json")
            .map_err(|e| decode_err("details_json", e))?,
        resolved_at: row
            .try_get("", "resolved_at")
            .map_err(|e| decode_err("resolved_at", e))?,
        created_at: row.try_get("", "created_at").map_err(|e| decode_err("created_at", e))?,
    })
}

fn parse_string_array(input: Option<&str>) -> Vec<String> {
    let Some(raw) = input else {
        return Vec::new();
    };
    let Ok(parsed) = serde_json::from_str::<Value>(raw) else {
        return Vec::new();
    };
    let Some(arr) = parsed.as_array() else {
        return Vec::new();
    };
    arr.iter()
        .filter_map(|value| {
            if let Some(v) = value.as_str() {
                return Some(v.trim().to_string());
            }
            if let Some(obj) = value.as_object() {
                for key in ["code", "skill_code", "part", "part_code", "article_code", "name"] {
                    if let Some(v) = obj.get(key).and_then(Value::as_str) {
                        return Some(v.trim().to_string());
                    }
                }
            }
            None
        })
        .filter(|value| !value.is_empty())
        .collect::<BTreeSet<_>>()
        .into_iter()
        .collect()
}

async fn get_candidate(db: &impl ConnectionTrait, candidate_id: i64) -> AppResult<ScheduleCandidate> {
    let row = db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            format!(
                "SELECT {CANDIDATE_COLS}, {CANDIDATE_JOIN_COLS}
                 FROM schedule_candidates sc
                 {CANDIDATE_JOINS}
                 WHERE sc.id = ?"
            ),
            [candidate_id.into()],
        ))
        .await?
        .ok_or_else(|| AppError::NotFound {
            entity: "ScheduleCandidate".to_string(),
            id: candidate_id.to_string(),
        })?;
    map_candidate(&row)
}

pub async fn list_schedule_candidates(
    db: &DatabaseConnection,
    filter: ScheduleCandidateFilter,
) -> AppResult<Vec<ScheduleCandidate>> {
    let mut where_sql = vec!["1 = 1".to_string()];
    let mut values: Vec<sea_orm::Value> = Vec::new();

    if let Some(source_type) = filter.source_type {
        where_sql.push("sc.source_type = ?".to_string());
        values.push(source_type.into());
    }
    if let Some(readiness_status) = filter.readiness_status {
        where_sql.push("sc.readiness_status = ?".to_string());
        values.push(readiness_status.into());
    }
    if let Some(assigned_personnel_id) = filter.assigned_personnel_id {
        where_sql.push("sc.assigned_personnel_id = ?".to_string());
        values.push(assigned_personnel_id.into());
    }

    let limit = filter.limit.unwrap_or(400).clamp(1, 2_000);
    where_sql.push(still_to_schedule_sql());
    // Blocked work (a blocking conflict; warnings do not hide a job) is listed only when the caller
    // asks (the planning board does, explicitly).
    // A job holding a slot is on the schedule, not in the backlog (released or cancelled ones
    // come back).
    where_sql.push(
        "NOT EXISTS (SELECT 1 FROM schedule_commitments scm WHERE scm.schedule_candidate_id = sc.id AND scm.status = 'committed')"
            .to_string(),
    );
    let include_resolved = filter.include_resolved_conflicts.unwrap_or(false);
    if !include_resolved {
        where_sql.push(
            "NOT EXISTS (SELECT 1 FROM scheduling_conflicts scx WHERE scx.candidate_id = sc.id AND scx.resolved_at IS NULL AND scx.severity <> 'warning')"
                .to_string(),
        );
    }

    values.push(limit.into());
    let sql = format!(
        "SELECT {CANDIDATE_COLS}, {CANDIDATE_JOIN_COLS}
         FROM schedule_candidates sc
         {CANDIDATE_JOINS}
         WHERE {}
         ORDER BY sc.readiness_status DESC, COALESCE(ul.sort_order, 99) ASC, sc.readiness_score DESC, sc.updated_at DESC
         LIMIT ?",
        where_sql.join(" AND ")
    );
    let rows = db
        .query_all(Statement::from_sql_and_values(DbBackend::Sqlite, sql, values))
        .await?;
    rows.iter().map(map_candidate).collect()
}

pub async fn list_scheduling_conflicts(
    db: &DatabaseConnection,
    candidate_id: Option<i64>,
    include_resolved: Option<bool>,
) -> AppResult<Vec<SchedulingConflict>> {
    let mut where_sql = vec!["1 = 1".to_string()];
    let mut values: Vec<sea_orm::Value> = Vec::new();
    if let Some(candidate_id) = candidate_id {
        where_sql.push("candidate_id = ?".to_string());
        values.push(candidate_id.into());
    }
    if !include_resolved.unwrap_or(false) {
        where_sql.push("resolved_at IS NULL".to_string());
    }

    let sql = format!(
        "SELECT {CONFLICT_COLS}
         FROM scheduling_conflicts
         WHERE {}
         ORDER BY created_at DESC, id DESC",
        where_sql.join(" AND ")
    );
    let rows = db
        .query_all(Statement::from_sql_and_values(DbBackend::Sqlite, sql, values))
        .await?;
    rows.iter().map(map_conflict).collect()
}

async fn refresh_from_work_orders(db: &impl ConnectionTrait, limit: i64) -> AppResult<(i64, i64)> {
    let rows = db
        .query_all(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            format!(
                "SELECT
                    wo.id AS source_id,
                    (
                      SELECT ir.id
                      FROM intervention_requests ir
                      WHERE ir.id = wo.source_di_id
                    ) AS source_di_id,
                    (
                      SELECT ua.personnel_id
                      FROM user_accounts ua
                      WHERE ua.id = wo.primary_responsible_id
                        AND ua.deleted_at IS NULL
                        AND ua.personnel_id IS NOT NULL
                    ) AS assigned_personnel_id,
                    (
                      SELECT t.id
                      FROM teams t
                      WHERE t.id = wo.assigned_team_id
                        AND t.deleted_at IS NULL
                    ) AS assigned_team_id,
                    wo.planned_start AS window_start,
                    wo.planned_end AS window_end,
                    wo.expected_duration_hours,
                    wo.planned_crew_size,
                    wo.urgency_id,
                    wo.requires_shutdown,
                    wos.code AS status_code
                 FROM work_orders wo
                 JOIN work_order_statuses wos ON wos.id = wo.status_id
                 WHERE {to_schedule}
                 ORDER BY wo.updated_at DESC
                 LIMIT ?",
                to_schedule = wo_to_schedule_sql()
            ),
            [limit.into()],
        ))
        .await?;

    let mut inserted = 0_i64;
    let mut updated = 0_i64;
    for row in rows {
        let source_id: i64 = row.try_get("", "source_id").map_err(|e| decode_err("source_id", e))?;
        let assigned_personnel_id: Option<i64> = row
            .try_get("", "assigned_personnel_id")
            .map_err(|e| decode_err("assigned_personnel_id", e))?;
        let assigned_team_id: Option<i64> = row
            .try_get("", "assigned_team_id")
            .map_err(|e| decode_err("assigned_team_id", e))?;
        let source_di_id: Option<i64> = row
            .try_get("", "source_di_id")
            .map_err(|e| decode_err("source_di_id", e))?;
        let window_start: Option<String> = row
            .try_get("", "window_start")
            .map_err(|e| decode_err("window_start", e))?;
        let window_end: Option<String> = row.try_get("", "window_end").map_err(|e| decode_err("window_end", e))?;
        let estimated_duration_hours: Option<f64> = row
            .try_get("", "expected_duration_hours")
            .map_err(|e| decode_err("expected_duration_hours", e))?;
        let planned_crew_size: Option<i64> = row
            .try_get("", "planned_crew_size")
            .map_err(|e| decode_err("planned_crew_size", e))?;
        let status_code: String = row
            .try_get("", "status_code")
            .map_err(|e| decode_err("status_code", e))?;
        let urgency_id: Option<i64> = row.try_get("", "urgency_id").map_err(|e| decode_err("urgency_id", e))?;
        // "Needs shutdown" on the work order: the same requirement as a PM plan's.
        let requires_shutdown: i64 = row
            .try_get("", "requires_shutdown")
            .map_err(|e| decode_err("requires_shutdown", e))?;
        let shutdown_requirement = (requires_shutdown == 1).then(|| "required".to_string());

        let prerequisite_status = if status_code == "waiting_for_prerequisite" {
            "blocked"
        } else {
            "ready"
        };

        let effect = db
            .execute(Statement::from_sql_and_values(
                DbBackend::Sqlite,
                "INSERT INTO schedule_candidates
                    (entity_sync_id, source_type, source_id, source_di_id, assigned_personnel_id, assigned_team_id, window_start, window_end, estimated_duration_hours, prerequisite_status, permit_status, shutdown_requirement, priority_id, planned_crew_size)
                 VALUES
                    (?, 'work_order', ?, ?, ?, ?, ?, ?, ?, ?, 'unknown', ?, ?, ?)
                 ON CONFLICT(source_type, source_id) DO UPDATE SET
                    source_di_id = excluded.source_di_id,
                    shutdown_requirement = excluded.shutdown_requirement,
                    priority_id = excluded.priority_id,
                    assigned_personnel_id = excluded.assigned_personnel_id,
                    assigned_team_id = excluded.assigned_team_id,
                    window_start = excluded.window_start,
                    window_end = excluded.window_end,
                    estimated_duration_hours = excluded.estimated_duration_hours,
                    planned_crew_size = excluded.planned_crew_size,
                    prerequisite_status = excluded.prerequisite_status,
                    row_version = schedule_candidates.row_version + 1,
                    updated_at = strftime('%Y-%m-%dT%H:%M:%SZ','now')",
                [
                    candidate_sync_id(db, "work_order", "work_orders", source_id).await?.into(),
                    source_id.into(),
                    source_di_id.into(),
                    assigned_personnel_id.into(),
                    assigned_team_id.into(),
                    window_start.into(),
                    window_end.into(),
                    estimated_duration_hours.into(),
                    prerequisite_status.to_string().into(),
                    shutdown_requirement.into(),
                    urgency_id.into(),
                    planned_crew_size.into(),
                ],
            ))
            .await?;

        if effect.rows_affected() == 1 {
            inserted += 1;
        } else {
            updated += 1;
        }
    }
    Ok((inserted, updated))
}

async fn refresh_from_pm_occurrences(db: &impl ConnectionTrait, limit: i64) -> AppResult<(i64, i64)> {
    let rows = db
        .query_all(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            format!(
                "SELECT
                po.id AS source_id,
                po.due_at AS window_start,
                -- No default duration: a PM version without an estimate is not estimated.
                datetime(po.due_at, '+' || CAST(pv.estimated_duration_hours AS TEXT) || ' hours') AS window_end,
                pv.estimated_duration_hours AS estimated_duration_hours,
                pv.planned_crew_size AS planned_crew_size,
                po.status AS occurrence_status,
                pp.requires_permit,
                pp.requires_shutdown,
                (
                  SELECT ir.id
                  FROM intervention_requests ir
                  WHERE ir.id = wo.source_di_id
                ) AS source_di_id,
                (
                  SELECT ua.personnel_id
                  FROM user_accounts ua
                  WHERE ua.id = wo.primary_responsible_id
                    AND ua.deleted_at IS NULL
                    AND ua.personnel_id IS NOT NULL
                ) AS assigned_personnel_id,
                (
                  SELECT t.id
                  FROM teams t
                  WHERE t.id = wo.assigned_team_id
                    AND t.deleted_at IS NULL
                ) AS assigned_team_id,
                pv.required_skills_json
             FROM pm_occurrences po
             JOIN pm_plan_versions pv ON pv.id = po.plan_version_id
             JOIN pm_plans pp ON pp.id = po.pm_plan_id
             LEFT JOIN work_orders wo ON wo.id = po.linked_work_order_id
             WHERE po.status IN ({PM_TO_SCHEDULE_STATUS_SQL})
             ORDER BY po.updated_at DESC
             LIMIT ?"
            ),
            [limit.into()],
        ))
        .await?;

    let mut inserted = 0_i64;
    let mut updated = 0_i64;
    for row in rows {
        let source_id: i64 = row.try_get("", "source_id").map_err(|e| decode_err("source_id", e))?;
        let source_di_id: Option<i64> = row
            .try_get("", "source_di_id")
            .map_err(|e| decode_err("source_di_id", e))?;
        let assigned_personnel_id: Option<i64> = row
            .try_get("", "assigned_personnel_id")
            .map_err(|e| decode_err("assigned_personnel_id", e))?;
        let assigned_team_id: Option<i64> = row
            .try_get("", "assigned_team_id")
            .map_err(|e| decode_err("assigned_team_id", e))?;
        let window_start: Option<String> = row
            .try_get("", "window_start")
            .map_err(|e| decode_err("window_start", e))?;
        let window_end: Option<String> = row.try_get("", "window_end").map_err(|e| decode_err("window_end", e))?;
        let estimated_duration_hours: Option<f64> = row
            .try_get("", "estimated_duration_hours")
            .map_err(|e| decode_err("estimated_duration_hours", e))?;
        let planned_crew_size: Option<i64> = row
            .try_get("", "planned_crew_size")
            .map_err(|e| decode_err("planned_crew_size", e))?;
        let occurrence_status: String = row
            .try_get("", "occurrence_status")
            .map_err(|e| decode_err("occurrence_status", e))?;
        let requires_permit: i64 = row
            .try_get("", "requires_permit")
            .map_err(|e| decode_err("requires_permit", e))?;
        let requires_shutdown: i64 = row
            .try_get("", "requires_shutdown")
            .map_err(|e| decode_err("requires_shutdown", e))?;
        let required_skills_json: Option<String> = row
            .try_get("", "required_skills_json")
            .map_err(|e| decode_err("required_skills_json", e))?;

        let prerequisite_status = if occurrence_status == "deferred" {
            "blocked"
        } else {
            "ready"
        };
        let permit_status = if requires_permit == 1 {
            "required_missing"
        } else {
            "not_required"
        };
        let shutdown_requirement = if requires_shutdown == 1 {
            Some("required".to_string())
        } else {
            None
        };

        let effect = db
            .execute(Statement::from_sql_and_values(
                DbBackend::Sqlite,
                "INSERT INTO schedule_candidates
                    (entity_sync_id, source_type, source_id, source_di_id, assigned_personnel_id, assigned_team_id, window_start, window_end, estimated_duration_hours, prerequisite_status, permit_status, shutdown_requirement, required_skill_set_json, planned_crew_size)
                 VALUES
                    (?, 'pm_occurrence', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                 ON CONFLICT(source_type, source_id) DO UPDATE SET
                    source_di_id = excluded.source_di_id,
                    assigned_personnel_id = excluded.assigned_personnel_id,
                    assigned_team_id = excluded.assigned_team_id,
                    window_start = excluded.window_start,
                    window_end = excluded.window_end,
                    estimated_duration_hours = excluded.estimated_duration_hours,
                    planned_crew_size = excluded.planned_crew_size,
                    prerequisite_status = excluded.prerequisite_status,
                    permit_status = excluded.permit_status,
                    shutdown_requirement = excluded.shutdown_requirement,
                    required_skill_set_json = excluded.required_skill_set_json,
                    row_version = schedule_candidates.row_version + 1,
                    updated_at = strftime('%Y-%m-%dT%H:%M:%SZ','now')",
                [
                    candidate_sync_id(db, "pm_occurrence", "pm_occurrences", source_id).await?.into(),
                    source_id.into(),
                    source_di_id.into(),
                    assigned_personnel_id.into(),
                    assigned_team_id.into(),
                    window_start.into(),
                    window_end.into(),
                    estimated_duration_hours.into(),
                    prerequisite_status.to_string().into(),
                    permit_status.to_string().into(),
                    shutdown_requirement.into(),
                    required_skills_json.into(),
                    planned_crew_size.into(),
                ],
            ))
            .await?;
        if effect.rows_affected() == 1 {
            inserted += 1;
        } else {
            updated += 1;
        }
    }

    Ok((inserted, updated))
}

async fn refresh_from_approved_di(db: &impl ConnectionTrait, limit: i64) -> AppResult<(i64, i64)> {
    let rows = db
        .query_all(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            format!(
                "SELECT
                ir.id AS source_id,
                ir.submitted_at AS window_start,
                COALESCE(ir.validated_urgency, ir.reported_urgency) AS urgency_code,
                -- A request carries no duration estimate: not estimated until it becomes a work order.
                NULL AS estimated_duration_hours,
                ir.deferred_until
             FROM intervention_requests ir
             -- Approved and not converted yet (`approved_for_planning` became `approved`, migration 139).
             WHERE {DI_TO_SCHEDULE_SQL}
             ORDER BY ir.updated_at DESC
             LIMIT ?"
            ),
            [limit.into()],
        ))
        .await?;
    let mut inserted = 0_i64;
    let mut updated = 0_i64;
    for row in rows {
        let source_id: i64 = row.try_get("", "source_id").map_err(|e| decode_err("source_id", e))?;
        let window_start: Option<String> = row
            .try_get("", "window_start")
            .map_err(|e| decode_err("window_start", e))?;
        let urgency_code: String = row
            .try_get("", "urgency_code")
            .map_err(|e| decode_err("urgency_code", e))?;
        // The request's level on the shared urgency scale: its id ranks the backlog and its
        // completion target closes the planning window.
        let level = crate::reference::urgency_scale::get_urgency_level(db, &urgency_code).await?;
        let priority_id = level.as_ref().map(|l| l.id);
        let window_end: Option<String> = match (
            window_start.as_deref(),
            level.as_ref().and_then(|l| l.completion_target_hours),
        ) {
            (Some(start), Some(hours)) => chrono::DateTime::parse_from_rfc3339(start).ok().map(|t| {
                (t + chrono::Duration::hours(hours))
                    .format("%Y-%m-%dT%H:%M:%SZ")
                    .to_string()
            }),
            _ => None,
        };
        let estimated_duration_hours: Option<f64> = row
            .try_get("", "estimated_duration_hours")
            .map_err(|e| decode_err("estimated_duration_hours", e))?;
        let deferred_until: Option<String> = row
            .try_get("", "deferred_until")
            .map_err(|e| decode_err("deferred_until", e))?;
        let prerequisite_status = if deferred_until.is_some() { "blocked" } else { "ready" };

        let effect = db
            .execute(Statement::from_sql_and_values(
                DbBackend::Sqlite,
                "INSERT INTO schedule_candidates
                    (entity_sync_id, source_type, source_id, source_di_id, window_start, window_end, estimated_duration_hours, prerequisite_status, permit_status, priority_id)
                 VALUES
                    (?, 'inspection_follow_up', ?, ?, ?, ?, ?, ?, 'unknown', ?)
                 ON CONFLICT(source_type, source_id) DO UPDATE SET
                    source_di_id = excluded.source_di_id,
                    priority_id = excluded.priority_id,
                    window_start = excluded.window_start,
                    window_end = excluded.window_end,
                    estimated_duration_hours = excluded.estimated_duration_hours,
                    prerequisite_status = excluded.prerequisite_status,
                    row_version = schedule_candidates.row_version + 1,
                    updated_at = strftime('%Y-%m-%dT%H:%M:%SZ','now')",
                [
                    candidate_sync_id(db, "inspection_follow_up", "intervention_requests", source_id).await?.into(),
                    source_id.into(),
                    Some(source_id).into(),
                    window_start.into(),
                    window_end.into(),
                    estimated_duration_hours.into(),
                    prerequisite_status.to_string().into(),
                    priority_id.into(),
                ],
            ))
            .await?;
        if effect.rows_affected() == 1 {
            inserted += 1;
        } else {
            updated += 1;
        }
    }
    Ok((inserted, updated))
}

/// Re-derives the candidate's conflicts and readiness from the sources (also run by the commit
/// gate, so a commitment is judged on the current state).
pub(crate) async fn evaluate_candidate(db: &impl ConnectionTrait, candidate_id: i64) -> AppResult<(String, f64, i64)> {
    let candidate = get_candidate(db, candidate_id).await?;
    let mut conflicts: Vec<EvaluatedConflict> = Vec::new();

    let mut required_skills = parse_string_array(candidate.required_skill_set_json.as_deref());
    let mut shutdown_required = candidate
        .shutdown_requirement
        .as_deref()
        .map(|value| value.eq_ignore_ascii_case("required"))
        .unwrap_or(false);
    let mut prerequisite_blocked = candidate.prerequisite_status == "blocked";

    // Not estimated (duration or crew size missing): the work cannot be committed — no default
    // duration or crew is ever assumed.
    let mut missing: Vec<&str> = Vec::new();
    if candidate.estimated_duration_hours.is_none_or(|h| h <= 0.0) {
        missing.push("duration");
    }
    if candidate.planned_crew_size.is_none_or(|n| n < 1) {
        missing.push("crew_size");
    }
    if !missing.is_empty() {
        conflicts.push(EvaluatedConflict {
            conflict_type: "not_estimated".to_string(),
            reference_type: Some(candidate.source_type.clone()),
            reference_id: Some(candidate.source_id),
            reason_code: "NOT_ESTIMATED".to_string(),
            severity: SEVERITY_BLOCKING.to_string(),
            details_json: Some(json!({ "missing": missing }).to_string()),
            dimension: "estimate",
        });
    }

    if candidate.source_type == "work_order" {
        let row = db
            .query_one(Statement::from_sql_and_values(
                DbBackend::Sqlite,
                "SELECT wos.code AS status_code, wo.requires_shutdown
                 FROM work_orders wo
                 JOIN work_order_statuses wos ON wos.id = wo.status_id
                 WHERE wo.id = ?",
                [candidate.source_id.into()],
            ))
            .await?;
        if let Some(row) = row {
            let status_code: String = row
                .try_get("", "status_code")
                .map_err(|e| decode_err("status_code", e))?;
            if status_code == "waiting_for_prerequisite" {
                prerequisite_blocked = true;
            }
            // Read live from the work order, and kept on the candidate for the commit gate
            // (`scheduling::enforce_shutdown_window`).
            let requires_shutdown: i64 = row
                .try_get("", "requires_shutdown")
                .map_err(|e| decode_err("requires_shutdown", e))?;
            shutdown_required = requires_shutdown == 1;
            db.execute(Statement::from_sql_and_values(
                DbBackend::Sqlite,
                "UPDATE schedule_candidates SET shutdown_requirement = ? WHERE id = ?",
                [
                    shutdown_required.then(|| "required".to_string()).into(),
                    candidate_id.into(),
                ],
            ))
            .await?;
        }
    } else if candidate.source_type == "pm_occurrence" {
        let row = db
            .query_one(Statement::from_sql_and_values(
                DbBackend::Sqlite,
                "SELECT
                    pp.requires_shutdown,
                    pv.required_skills_json,
                    po.status
                 FROM pm_occurrences po
                 JOIN pm_plans pp ON pp.id = po.pm_plan_id
                 JOIN pm_plan_versions pv ON pv.id = po.plan_version_id
                 WHERE po.id = ?",
                [candidate.source_id.into()],
            ))
            .await?;
        if let Some(row) = row {
            let requires_shutdown: i64 = row
                .try_get("", "requires_shutdown")
                .map_err(|e| decode_err("requires_shutdown", e))?;
            let required_skills_json: Option<String> = row
                .try_get("", "required_skills_json")
                .map_err(|e| decode_err("required_skills_json", e))?;
            let pm_status: String = row.try_get("", "status").map_err(|e| decode_err("status", e))?;
            if pm_status == "deferred" {
                prerequisite_blocked = true;
            }
            if required_skills.is_empty() {
                required_skills = parse_string_array(required_skills_json.as_deref());
            }
            shutdown_required = requires_shutdown == 1;
        }
    }

    // Parts against stock and reservations (stock units), and the permit / LOTO state of the
    // work order (`planning::readiness`). A short part blocks the commitment; every other
    // finding warns. Permits and LOTO are hard-enforced when the OT starts or resumes
    // (`permit::wo_gate`), so planning warns about them — except a permit whose type is missing,
    // which can never start: it blocks.
    let mut required_parts_missing = false;
    for finding in super::readiness::parts_findings(db, &candidate.source_type, candidate.source_id).await? {
        let blocking = finding.reason_code == "PARTS_SHORT";
        required_parts_missing |= blocking;
        conflicts.push(EvaluatedConflict {
            conflict_type: finding.conflict_type.to_string(),
            reference_type: Some(candidate.source_type.clone()),
            reference_id: Some(candidate.source_id),
            reason_code: finding.reason_code.to_string(),
            severity: if blocking { SEVERITY_BLOCKING } else { SEVERITY_WARNING }.to_string(),
            details_json: Some(finding.details.to_string()),
            dimension: "parts",
        });
    }
    let work_end = candidate.window_end.as_deref();
    for finding in super::readiness::permit_findings(db, &candidate.source_type, candidate.source_id, work_end).await? {
        conflicts.push(EvaluatedConflict {
            conflict_type: finding.conflict_type.to_string(),
            reference_type: Some(candidate.source_type.clone()),
            reference_id: Some(candidate.source_id),
            reason_code: finding.reason_code.to_string(),
            severity: if finding.reason_code == "PERMIT_TYPE_MISSING" {
                SEVERITY_BLOCKING
            } else {
                SEVERITY_WARNING
            }
            .to_string(),
            details_json: Some(finding.details.to_string()),
            dimension: "permits",
        });
    }

    let mut skill_match_score: Option<f64> = None;
    if let Some(personnel_id) = candidate.assigned_personnel_id {
        // The named technician against what the job asks (work order, PM or request), valid on
        // the first day of its due window (today when it has none).
        let work_day = candidate
            .window_start
            .as_deref()
            .and_then(crate::wo::shifts::planned_instant)
            .map_or_else(
                || crate::clock::now_local().date_naive(),
                |t| t.with_timezone(&chrono::Local).date_naive(),
            );
        let check = super::qualifications::check_assignee(
            db,
            &candidate.source_type,
            candidate.source_id,
            personnel_id,
            work_day,
        )
        .await?;
        if let Some(check) = check.filter(|c| !c.qualified) {
            conflicts.push(EvaluatedConflict {
                conflict_type: "no_qualified_technician".to_string(),
                reference_type: Some("personnel".to_string()),
                reference_id: Some(personnel_id),
                reason_code: "SKILL_GAP".to_string(),
                // The commit gate refuses the named technician (`planning::qualifications`).
                severity: SEVERITY_WARNING.to_string(),
                details_json: Some(
                    json!({
                        "person": check.full_name,
                        "gaps": check.gaps.iter().map(|g| g.label.clone()).collect::<Vec<_>>(),
                    })
                    .to_string(),
                ),
                dimension: "skills",
            });
        }
        if !required_skills.is_empty() {
            let rows = db
                .query_all(Statement::from_sql_and_values(
                    DbBackend::Sqlite,
                    "SELECT rv.code
                     FROM personnel_skills ps
                     JOIN reference_values rv ON rv.id = ps.reference_value_id
                     WHERE ps.personnel_id = ?
                       AND (ps.valid_to IS NULL OR ps.valid_to >= strftime('%Y-%m-%dT%H:%M:%SZ','now'))",
                    [personnel_id.into()],
                ))
                .await?;
            let owned: BTreeSet<String> = rows
                .iter()
                .map(|row| row.try_get::<String>("", "code").map_err(|e| decode_err("code", e)))
                .collect::<AppResult<_>>()?;
            let matched = required_skills.iter().filter(|code| owned.contains(*code)).count();
            skill_match_score = Some((matched as f64) / (required_skills.len() as f64));
        }
    } else if !required_skills.is_empty() {
        conflicts.push(EvaluatedConflict {
            conflict_type: "no_qualified_technician".to_string(),
            reference_type: Some("personnel".to_string()),
            reference_id: None,
            reason_code: "ASSIGNMENT_REQUIRED".to_string(),
            severity: SEVERITY_WARNING.to_string(),
            details_json: Some(
                json!({
                    "required_skills": required_skills
                })
                .to_string(),
            ),
            dimension: "skills",
        });
    }

    if prerequisite_blocked {
        conflicts.push(EvaluatedConflict {
            conflict_type: "prerequisite_incomplete".to_string(),
            reference_type: Some(candidate.source_type.clone()),
            reference_id: Some(candidate.source_id),
            reason_code: "PREREQUISITE_BLOCKED".to_string(),
            severity: SEVERITY_BLOCKING.to_string(),
            details_json: None,
            dimension: "prerequisites",
        });
    }

    if shutdown_required {
        // An open maintenance / shutdown window of the job's site or equipment over its due window.
        let location = super::windows::job_location(db, &candidate.source_type, candidate.source_id).await?;
        let has_window = super::windows::shutdown_window_overlaps(
            db,
            candidate.window_start.as_deref(),
            candidate.window_end.as_deref(),
            location,
        )
        .await?;
        if !has_window {
            conflicts.push(EvaluatedConflict {
                conflict_type: "locked_window".to_string(),
                reference_type: Some("planning_window".to_string()),
                reference_id: None,
                reason_code: "NO_FEASIBLE_WINDOW".to_string(),
                severity: SEVERITY_BLOCKING.to_string(),
                details_json: Some(
                    json!({
                        "window_start": candidate.window_start,
                        "window_end": candidate.window_end
                    })
                    .to_string(),
                ),
                dimension: "windows",
            });
        }
    }

    // A job whose site is unknown (no equipment location, no node; a PM scoped to a family or a
    // criticality group) cannot be checked against its site's windows: said, never ignored.
    if matches!(
        candidate.source_type.as_str(),
        "work_order" | "pm_occurrence" | "inspection_follow_up"
    ) && super::windows::job_location(db, &candidate.source_type, candidate.source_id)
        .await?
        .node_id
        .is_none()
    {
        conflicts.push(EvaluatedConflict {
            conflict_type: "location_unknown".to_string(),
            reference_type: Some(candidate.source_type.clone()),
            reference_id: Some(candidate.source_id),
            reason_code: "LOCATION_UNKNOWN".to_string(),
            severity: SEVERITY_WARNING.to_string(),
            details_json: None,
            dimension: "windows",
        });
    }

    let mut availability_conflict_count = 0_i64;
    let mut next_available_window: Option<String> = None;
    let mut open_work_count: Option<i64> = None;
    let suggested_assignees_json: Option<String> = None;
    let mut labor_cost_range: Option<String> = None;
    let mut risk_reasons: Vec<String> = Vec::new();
    if let Some(personnel_id) = candidate.assigned_personnel_id {
        let conflict_row = db
            .query_one(Statement::from_sql_and_values(
                DbBackend::Sqlite,
                "SELECT
                    COUNT(*) AS c,
                    MIN(ab.end_at) AS next_window
                 FROM personnel_availability_blocks ab
                 WHERE ab.personnel_id = ?
                   AND (? IS NOT NULL AND ? IS NOT NULL)
                   AND ab.start_at < ?
                   AND ab.end_at > ?",
                [
                    personnel_id.into(),
                    candidate.window_start.clone().into(),
                    candidate.window_end.clone().into(),
                    candidate.window_end.clone().into(),
                    candidate.window_start.clone().into(),
                ],
            ))
            .await?;
        if let Some(conflict_row) = conflict_row {
            availability_conflict_count = conflict_row.try_get("", "c").unwrap_or_default();
            next_available_window = conflict_row.try_get("", "next_window").unwrap_or(None);
        }

        let overlap_row = db
            .query_one(Statement::from_sql_and_values(
                DbBackend::Sqlite,
                format!(
                    "SELECT COUNT(*) AS c
                     FROM work_orders wo
                     JOIN work_order_statuses wos ON wos.id = wo.status_id
                     JOIN user_accounts ua ON ua.id = wo.primary_responsible_id
                      AND ua.deleted_at IS NULL
                      AND ua.personnel_id = ?
                     WHERE wos.code IN {WO_OPEN_ASSIGNMENT_STATUS_SQL}
                       AND wo.id != (
                         CASE WHEN ? = 'work_order' THEN ? ELSE -1 END
                       )
                       AND (? IS NOT NULL AND ? IS NOT NULL)
                       AND wo.planned_start IS NOT NULL
                       AND wo.planned_end IS NOT NULL
                       AND wo.planned_start < ?
                       AND wo.planned_end > ?"
                ),
                [
                    personnel_id.into(),
                    candidate.source_type.clone().into(),
                    candidate.source_id.into(),
                    candidate.window_start.clone().into(),
                    candidate.window_end.clone().into(),
                    candidate.window_end.clone().into(),
                    candidate.window_start.clone().into(),
                ],
            ))
            .await?;
        let overlap_count: i64 = overlap_row
            .and_then(|row| row.try_get("", "c").ok())
            .unwrap_or_default();
        availability_conflict_count += overlap_count;

        if availability_conflict_count > 0 {
            conflicts.push(EvaluatedConflict {
                conflict_type: "double_booking".to_string(),
                reference_type: Some("personnel".to_string()),
                reference_id: Some(personnel_id),
                reason_code: "ASSIGNEE_UNAVAILABLE".to_string(),
                // The commit gate refuses the named technician unless overridden with a reason.
                severity: SEVERITY_WARNING.to_string(),
                details_json: Some(
                    json!({
                        "availability_conflict_count": availability_conflict_count,
                        "nearest_feasible_window": next_available_window
                    })
                    .to_string(),
                ),
                dimension: "windows",
            });
        }

        open_work_count = db
            .query_one(Statement::from_sql_and_values(
                DbBackend::Sqlite,
                format!(
                    "SELECT COUNT(*) AS c
                     FROM work_orders wo
                     JOIN work_order_statuses wos ON wos.id = wo.status_id
                     JOIN user_accounts ua ON ua.id = wo.primary_responsible_id
                      AND ua.deleted_at IS NULL
                      AND ua.personnel_id = ?
                     WHERE wos.code IN {WO_OPEN_ASSIGNMENT_STATUS_SQL}"
                ),
                [personnel_id.into()],
            ))
            .await?
            .and_then(|row| row.try_get("", "c").ok());

        let rate_pair = crate::personnel::queries::resolve_active_rate_pair(db, personnel_id).await?;
        if let (Some(duration), Some(crew), Some((labor_rate, overtime_rate))) = (
            candidate.estimated_duration_hours,
            candidate.planned_crew_size,
            rate_pair,
        ) {
            // Labour hours of the job (duration × crew) at the normal and overtime rates.
            let labour = duration * crew as f64;
            labor_cost_range = Some(
                json!({
                    "min": labour * labor_rate,
                    "max": labour * overtime_rate
                })
                .to_string(),
            );
        }
    }

    // Suggested assignees used to rank all personnel by skill count, whatever the required skills,
    // team or availability: removed — nothing rather than a misleading suggestion.

    // Ready unless a blocking conflict remains; warnings lower the score but never block.
    let mut blocking_dimensions: BTreeSet<&'static str> = BTreeSet::new();
    let mut warning_dimensions: BTreeSet<&'static str> = BTreeSet::new();
    for conflict in &conflicts {
        if is_blocking_severity(&conflict.severity) {
            blocking_dimensions.insert(conflict.dimension);
        } else {
            warning_dimensions.insert(conflict.dimension);
        }
    }
    let warning_only = warning_dimensions.difference(&blocking_dimensions).count();
    let readiness_score = (100.0 - (blocking_dimensions.len() as f64 * 20.0) - (warning_only as f64 * 10.0)).max(0.0);
    let readiness_status = if blocking_dimensions.is_empty() {
        "ready"
    } else {
        "blocked"
    };
    let blocker_codes: Vec<String> = conflicts.iter().map(|c| c.conflict_type.clone()).collect();

    if availability_conflict_count > 0 {
        risk_reasons.push("ASSIGNEE_UNAVAILABLE".to_string());
    }
    if blocker_codes.iter().any(|code| code == "missing_critical_part") {
        risk_reasons.push("PARTS_BLOCKED".to_string());
    }
    if blocker_codes.iter().any(|code| code == "no_qualified_technician") {
        risk_reasons.push("SKILL_GAP".to_string());
    }

    db.execute(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        "DELETE FROM scheduling_conflicts WHERE candidate_id = ?",
        [candidate_id.into()],
    ))
    .await?;
    for conflict in &conflicts {
        db.execute(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "INSERT INTO scheduling_conflicts
                (candidate_id, conflict_type, reference_type, reference_id, reason_code, severity, details_json)
             VALUES (?, ?, ?, ?, ?, ?, ?)",
            [
                candidate_id.into(),
                conflict.conflict_type.clone().into(),
                conflict.reference_type.clone().into(),
                conflict.reference_id.into(),
                conflict.reason_code.clone().into(),
                conflict.severity.clone().into(),
                conflict.details_json.clone().into(),
            ],
        ))
        .await?;
    }

    db.execute(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        "UPDATE schedule_candidates
         SET readiness_status = ?,
             readiness_score = ?,
             required_parts_ready = ?,
             availability_conflict_count = ?,
             skill_match_score = ?,
             suggested_assignees_json = ?,
             estimated_labor_cost_range_json = ?,
             blocking_flags_json = ?,
             open_work_count = ?,
             next_available_window = ?,
             estimated_assignment_risk = ?,
             risk_reason_codes_json = ?,
             row_version = row_version + 1,
             updated_at = strftime('%Y-%m-%dT%H:%M:%SZ','now')
         WHERE id = ?",
        [
            readiness_status.into(),
            readiness_score.into(),
            i64::from(!required_parts_missing).into(),
            availability_conflict_count.into(),
            skill_match_score.into(),
            suggested_assignees_json.into(),
            labor_cost_range.into(),
            json!(blocker_codes).to_string().into(),
            open_work_count.into(),
            next_available_window.into(),
            // No computed assignment risk exists: nothing rather than a made-up number.
            None::<f64>.into(),
            json!(risk_reasons).to_string().into(),
            candidate_id.into(),
        ],
    ))
    .await?;

    Ok((readiness_status.to_string(), readiness_score, conflicts.len() as i64))
}

/// Identity of the scheduling candidate of a work item: every device that derives the candidate of
/// the same source gives it the same `entity_sync_id`.
///
/// A source without sync identity (database without sync capture) gives no identity: the capture
/// insert trigger, when installed, assigns one.
async fn candidate_sync_id(
    db: &impl ConnectionTrait,
    source_type: &str,
    source_table: &str,
    source_id: i64,
) -> AppResult<Option<String>> {
    Ok(
        crate::sync::identity::optional_entity_sync_id(db, source_table, source_id)
            .await?
            .map(|source| {
                crate::sync::identity::seeded_entity_sync_id("schedule_candidates", &format!("{source_type}:{source}"))
            }),
    )
}

/// Rebuild the scheduling candidates from the open work. Candidates are derived on every device
/// from synchronised work orders, PM occurrences and requests, so the refresh is not captured; a
/// candidate travels when a person commits it to the schedule (`create_schedule_commitment`).
pub async fn refresh_schedule_candidates(
    db: &DatabaseConnection,
    input: RefreshScheduleCandidatesInput,
) -> AppResult<RefreshScheduleCandidatesResult> {
    let tx = db.begin().await?;
    crate::sync::capture::begin_suppression(&tx).await?;
    let result = refresh_schedule_candidates_in(&tx, input).await;
    crate::sync::capture::end_suppression(&tx).await?;
    let result = result?;
    tx.commit().await?;
    Ok(result)
}

async fn refresh_schedule_candidates_in(
    db: &impl ConnectionTrait,
    input: RefreshScheduleCandidatesInput,
) -> AppResult<RefreshScheduleCandidatesResult> {
    let limit = input.limit_per_source.unwrap_or(300).clamp(1, 1_000);
    let mut inserted = 0_i64;
    let mut updated = 0_i64;

    if input.include_work_orders.unwrap_or(true) {
        let (ins, upd) = refresh_from_work_orders(db, limit).await?;
        inserted += ins;
        updated += upd;
    }
    if input.include_pm_occurrences.unwrap_or(true) {
        let (ins, upd) = refresh_from_pm_occurrences(db, limit).await?;
        inserted += ins;
        updated += upd;
    }
    if input.include_approved_di.unwrap_or(true) {
        let (ins, upd) = refresh_from_approved_di(db, limit).await?;
        inserted += ins;
        updated += upd;
    }

    let rows = db
        .query_all(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT id FROM schedule_candidates ORDER BY updated_at DESC LIMIT ?",
            [((limit * 3).max(200)).into()],
        ))
        .await?;

    let mut ready_count = 0_i64;
    let mut blocked_count = 0_i64;
    let mut evaluated_count = 0_i64;
    for row in rows {
        let candidate_id: i64 = row.try_get("", "id").map_err(|e| decode_err("id", e))?;
        let (readiness_status, _, _) = evaluate_candidate(db, candidate_id).await?;
        evaluated_count += 1;
        if readiness_status == "ready" {
            ready_count += 1;
        } else {
            blocked_count += 1;
        }
    }

    Ok(RefreshScheduleCandidatesResult {
        inserted_count: inserted,
        updated_count: updated,
        evaluated_count,
        ready_count,
        blocked_count,
    })
}

pub async fn get_schedule_backlog_snapshot(
    db: &DatabaseConnection,
    filter: ScheduleCandidateFilter,
) -> AppResult<ScheduleBacklogSnapshot> {
    let candidates = list_schedule_candidates(db, filter).await?;
    let mut conflict_rows = list_scheduling_conflicts(db, None, Some(false)).await?;

    let mut conflict_by_candidate: HashMap<i64, Vec<SchedulingConflict>> = HashMap::new();
    for conflict in conflict_rows.drain(..) {
        conflict_by_candidate
            .entry(conflict.candidate_id)
            .or_default()
            .push(conflict);
    }

    let mut ready_count = 0_i64;
    let mut blocked_count = 0_i64;
    let mut conflict_summary: Vec<CandidateConflictSummary> = Vec::new();
    for candidate in &candidates {
        if candidate.readiness_status == "ready" {
            ready_count += 1;
        } else {
            blocked_count += 1;
        }
        let conflicts = conflict_by_candidate.remove(&candidate.id).unwrap_or_default();
        let blocker_codes: Vec<String> = conflicts.iter().map(|c| c.conflict_type.clone()).collect();
        let blocker_dimensions: Vec<String> = blocker_codes
            .iter()
            .map(|code| match code.as_str() {
                "missing_critical_part" => "parts",
                "no_qualified_technician" => "skills",
                "permit_not_ready" => "permits",
                "locked_window" | "double_booking" | "location_unknown" => "windows",
                _ => "prerequisites",
            })
            .collect::<BTreeSet<_>>()
            .into_iter()
            .map(str::to_string)
            .collect();
        let reasons = conflicts
            .iter()
            .map(|c| ConflictReason {
                conflict_type: c.conflict_type.clone(),
                reason_code: c.reason_code.clone(),
                severity: c.severity.clone(),
                details_json: c.details_json.clone(),
            })
            .collect();
        conflict_summary.push(CandidateConflictSummary {
            candidate_id: candidate.id,
            blocker_codes,
            blocker_dimensions,
            readiness_status: candidate.readiness_status.clone(),
            readiness_score: candidate.readiness_score,
            reasons,
        });
    }

    Ok(ScheduleBacklogSnapshot {
        as_of: crate::clock::now().to_rfc3339(),
        candidate_count: candidates.len() as i64,
        ready_count,
        blocked_count,
        candidates,
        conflict_summary,
        derivation_rules: vec![
            "Readiness score starts at 100, minus 20 per dimension with a blocking conflict and 10 per dimension with warnings only (estimate, parts, skills, permits, windows, prerequisites); only blocking conflicts refuse a commitment.".to_string(),
            "Personnel availability is validated against explicit availability blocks and overlapping active work orders.".to_string(),
            "Conflicts are persisted in scheduling_conflicts so guardrails are enforced by backend workflows, not only the UI.".to_string(),
            "DI-to-WO causality is preserved through source_di_id on schedule_candidates and conflict details payloads.".to_string(),
        ],
    })
}
