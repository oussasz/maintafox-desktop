//! WO domain types and code generation.
//!
//! Lifecycle SSOT lives in `wo::workflow` (Option B):
//!   Draft → Planning → Ready → In Progress ↔ On Hold → Completed → Closed
//!   (+ Cancelled from any non-closed).

use crate::errors::{AppError, AppResult};
use sea_orm::{ConnectionTrait, QueryResult};
use serde::{Deserialize, Serialize};

pub use crate::wo::workflow::{assert_action_allowed, guard_wo_transition, WoAction, WoStatus};

/// Fixed shift codes of work orders planned before migration 202 (`WoShift` in the UI). They stay
/// readable on those work orders; a plan now takes a shift of the team's Classe horaire
/// (`wo::shifts`).
pub const LEGACY_WO_SHIFTS: [&str; 4] = ["morning", "afternoon", "night", "full_day"];

/// Refuses any text shift on a new plan (empty = no shift): the old fixed codes matched no
/// timetable, and free text broke every list containing the work order. The shift is chosen among
/// the team's Classe horaire windows instead (`shift_class_version_id`).
pub fn validate_wo_shift(shift: Option<&str>) -> AppResult<()> {
    match shift.map(str::trim) {
        None | Some("") => Ok(()),
        Some(s) => Err(AppError::ValidationFailed(vec![format!(
            "GATE_WO_SHIFT_INVALID: shift '{s}' is no longer accepted; choose a shift of the team's Classe horaire"
        )])),
    }
}

// ═══════════════════════════════════════════════════════════════════════════════
// WoMacroState — dashboard / filter grouping
// ═══════════════════════════════════════════════════════════════════════════════

/// High-level grouping for WO statuses used in dashboards and filters.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum WoMacroState {
    Open,
    Executing,
    Completed,
    Closed,
    Cancelled,
}

impl WoMacroState {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Open => "open",
            Self::Executing => "executing",
            Self::Completed => "completed",
            Self::Closed => "closed",
            Self::Cancelled => "cancelled",
        }
    }

    pub fn try_from_str(s: &str) -> Result<Self, String> {
        match s {
            "open" => Ok(Self::Open),
            "executing" => Ok(Self::Executing),
            "completed" => Ok(Self::Completed),
            "closed" => Ok(Self::Closed),
            "cancelled" => Ok(Self::Cancelled),
            other => Err(format!("Unknown WO macro state: '{other}'")),
        }
    }
}

impl std::fmt::Display for WoMacroState {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.as_str())
    }
}

// ═══════════════════════════════════════════════════════════════════════════════
// WorkOrder — full row struct matching DDL (migration 022)
// ═══════════════════════════════════════════════════════════════════════════════

/// One permit type the plant's rules require of a work order, as the work order screen shows it
/// (`permit::wo_gate::required_permit_views`): the rule that gave it, whether it is the primary rule
/// (the legacy `permit_rule_code`), and its state — `live` (a permit of that type is linked and not
/// ended), `missing` (none: the start and the resume are refused) or `cleared` (lifted, who, when,
/// why).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct RequiredPermitView {
    pub permit_type_code: String,
    pub permit_type_name: String,
    /// Arabic name of the type, for the phone (`permit_types.name_ar`); `None` when it has none.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub permit_type_name_ar: Option<String>,
    pub rule_code: String,
    pub primary: bool,
    pub cleared_at: Option<String>,
    pub cleared_by_name: Option<String>,
    pub clear_reason: Option<String>,
    pub live_permit_code: Option<String>,
    pub live_permit_status: Option<String>,
    pub state: String,
}

/// The permit of a work order handled on paper, where the permits module is not in the licence
/// (`permit::paper::paper_permit_view`).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct PaperPermitView {
    /// Its permit is handled on paper now: the start and the resume ask for the confirmation.
    pub on_paper: bool,
    /// The last confirmation: when, and by whom.
    pub confirmed_at: Option<String>,
    pub confirmed_by_name: Option<String>,
}

/// Complete work order record for reads.
/// Matches all columns in `work_orders` (migration 022).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WorkOrder {
    pub id: i64,
    pub code: String,
    // Classification
    pub type_id: i64,
    pub status_id: i64,
    // Asset context
    pub equipment_id: Option<i64>,
    pub component_id: Option<i64>,
    pub location_id: Option<i64>,
    // People
    pub requester_id: Option<i64>,
    pub source_di_id: Option<i64>,
    pub source_inspection_anomaly_id: Option<i64>,
    /// Traceability: Ishikawa (fishbone) RCA diagram that originated this WO.
    pub source_ram_ishikawa_diagram_id: Option<i64>,
    pub source_ishikawa_flow_node_id: Option<String>,
    pub source_rca_cause_text: Option<String>,
    pub entity_id: Option<i64>,
    pub planner_id: Option<i64>,
    pub approver_id: Option<i64>,
    pub assigned_team_id: Option<i64>,
    pub primary_responsible_id: Option<i64>,
    // Urgency
    pub urgency_id: Option<i64>,
    // Core description
    pub title: String,
    pub description: Option<String>,
    // Timing
    pub planned_start: Option<String>,
    pub planned_end: Option<String>,
    /// Old fixed shift code (`morning` … `full_day`), kept readable on work orders planned before
    /// migration 202; new plans use the team's Classe horaire below.
    pub shift: Option<String>,
    /// Classe horaire version the work order is planned on, and the shift window it was planned
    /// with (`HH:MM`, kept even if the timetable changes later).
    pub shift_class_version_id: Option<i64>,
    pub shift_class_label: Option<String>,
    pub shift_start: Option<String>,
    pub shift_end: Option<String>,
    pub scheduled_at: Option<String>,
    pub actual_start: Option<String>,
    pub actual_end: Option<String>,
    pub mechanically_completed_at: Option<String>,
    pub technically_verified_at: Option<String>,
    pub closed_at: Option<String>,
    pub cancelled_at: Option<String>,
    /// The report written at mechanical completion.
    pub conclusion: Option<String>,
    // Duration accumulators
    pub expected_duration_hours: Option<f64>,
    /// People the job takes (planned on the OT); planning books duration × crew size.
    pub planned_crew_size: Option<i64>,
    pub actual_duration_hours: Option<f64>,
    pub active_labor_hours: Option<f64>,
    pub total_waiting_hours: Option<f64>,
    pub downtime_hours: Option<f64>,
    pub planned_downtime_hours: Option<f64>,
    /// The job needs the equipment stopped: planning checks it against shutdown windows (same rule
    /// as a PM plan's `requires_shutdown`).
    #[serde(default)]
    pub requires_shutdown: bool,
    // Cost accumulators
    pub labor_cost: Option<f64>,
    pub parts_cost: Option<f64>,
    pub service_cost: Option<f64>,
    pub total_cost: Option<f64>,
    // Close-out evidence
    pub recurrence_risk_level: Option<String>,
    pub production_impact_id: Option<i64>,
    pub root_cause_summary: Option<String>,
    pub corrective_action_summary: Option<String>,
    pub verification_method: Option<String>,
    // Metadata
    pub notes: Option<String>,
    pub cancel_reason: Option<String>,
    pub parts_actuals_confirmed: bool,
    // Close-out lifecycle (migration 025)
    pub service_cost_input: Option<f64>,
    pub reopen_count: i64,
    pub last_closed_at: Option<String>,
    pub requires_permit: bool,
    /// The plant rule (`PERMIT.REQUIREMENT_RULES`) that flagged this work order "permit required"
    /// when it was converted from a request, and the permit type it calls for (migration 233).
    #[serde(default)]
    pub permit_rule_code: Option<String>,
    #[serde(default)]
    pub permit_rule_permit_type: Option<String>,
    /// Who cleared that flag (permit-issue right, reason, audited), when and why.
    #[serde(default)]
    pub permit_rule_cleared_by_id: Option<i64>,
    #[serde(default)]
    pub permit_rule_cleared_at: Option<String>,
    #[serde(default)]
    pub permit_rule_clear_reason: Option<String>,
    /// The permit requirement came from the request it was converted from, flagged "sécurité"
    /// (migration 255): cleared like a rule flag, never by the general edit.
    #[serde(default)]
    pub permit_from_safety_di: bool,
    /// Created and started by the dépannage path (`wo::depannage`, migration 277): unscheduled,
    /// planning validated after the fact.
    #[serde(default)]
    pub is_depannage: bool,
    /// "Panne constatée à" (UTC): when the breakdown was found; set on a dépannage.
    #[serde(default)]
    pub breakdown_at: Option<String>,
    /// "Machine arrêtée": set on a dépannage (no default).
    #[serde(default)]
    pub machine_stopped: Option<bool>,
    /// After-the-fact validation of a dépannage: who validated it and when, or that it was
    /// approved automatically. Empty until validated.
    #[serde(default)]
    pub validated_by_id: Option<i64>,
    #[serde(default)]
    pub validated_at: Option<String>,
    #[serde(default)]
    pub validation_auto_approved: Option<bool>,
    pub entity_sync_id: Option<String>,
    pub closeout_validation_profile_id: Option<i64>,
    pub closeout_validation_passed: bool,
    pub no_downtime_attestation: bool,
    pub no_downtime_attestation_reason: Option<String>,
    /// "Vraie panne" (migration 304): the equipment really failed (`Some(true)`, always once the
    /// failure record exists: `wo::types::stored_failure_sql`), did not (`Some(false)`), or not
    /// decided / not corrective (`None`). Read through `wo::types::effective_is_failure`, never alone.
    #[serde(default)]
    pub is_failure: Option<bool>,
    pub row_version: i64,
    pub created_at: String,
    pub updated_at: String,
    // Join fields (populated by queries, not stored in DB)
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status_code: Option<String>,
    /// PRD §6.5 lifecycle state derived from the WO's facts (`wo::lifecycle`); not stored.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub lifecycle_state: Option<String>,
    /// "Déconsignation à faire": mechanically complete with a lock still fitted under one of its
    /// permits (`permit::wo_gate::deisolation_pending_sql`); derived on read, not stored.
    pub deisolation_pending: bool,
    /// Every permit type the plant's rules require of this work order (`permit::required_set`, CMMS
    /// Advisor 2026-11-04), each with its state: filled by the detail read and by the clearing of a
    /// type (`permit::wo_gate::required_permit_views`); empty elsewhere.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub required_permits: Vec<RequiredPermitView>,
    /// Its permit handled on paper (`permit::paper::paper_permit_view`): filled by the detail read
    /// and by the clearing of a type; `None` elsewhere, and when no permit was ever on paper.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub paper_permit: Option<PaperPermitView>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status_label: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status_color: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub type_code: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub type_label: Option<String>,
    /// Arabic label of the OT type, for the phone (`reference::label_ar`); `None` when it has none.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub type_label_ar: Option<String>,
    /// The plant's sub-type (`WORK.ORDER_SUBTYPES`), under the nature of the OT type.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub subtype_id: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub subtype_code: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub subtype_label: Option<String>,
    /// EN 13306 maintenance nature of the OT type (`wo::types::MaintenanceNature` code).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub nature_code: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub nature_label: Option<String>,
    /// Level of the shared DI / OT urgency scale (`emergency` … `low`).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub urgency_code: Option<String>,
    /// 1 = most urgent … 5 = least urgent.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub urgency_rank: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub urgency_label: Option<String>,
    /// Arabic label of the urgency level, for the phone; `None` when it has none.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub urgency_label_ar: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub urgency_color: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub asset_code: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub asset_label: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub planner_username: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub responsible_username: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub planner_display_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub responsible_display_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source_di_code: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source_di_title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source_di_status: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub assigned_team_code: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub assigned_team_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub assigned_team_label: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub schedule_commitment_id: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub schedule_frozen: Option<bool>,
    /// Inspection round of the finding the OT comes from (directly, or through its request).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source_inspection_round_id: Option<i64>,
    /// Code and name of the round's inspection template (a round has no code of its own).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source_inspection_round_code: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source_inspection_round_title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source_inspection_round_scheduled_at: Option<String>,
    /// PM plan / occurrence whose finding raised this OT (`pm_findings.follow_up_work_order_id`):
    /// a failure found by preventive maintenance.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source_pm_plan_id: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source_pm_plan_code: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source_pm_plan_title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source_pm_occurrence_id: Option<i64>,
    /// Due date of the plan date this OT was made from.
    #[serde(default)]
    pub pm_due_at: Option<String>,
    /// Late today (`wo::backlog::wo_late_sql`); read by the list and detail queries only.
    #[serde(default)]
    pub overdue: bool,
    /// The day the order is due (`wo::backlog::wo_due_day_sql`), read with `overdue`.
    #[serde(default)]
    pub due_day: Option<String>,
    /// Equipment class of the machine (`EQUIPMENT.CLASS`): the failure lists start with its own.
    #[serde(default)]
    pub asset_class_code: Option<String>,
}

// ═══════════════════════════════════════════════════════════════════════════════
// WoTransitionRow — state transition log entry
// ═══════════════════════════════════════════════════════════════════════════════

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WoTransitionRow {
    pub id: i64,
    pub wo_id: i64,
    pub from_status: String,
    pub to_status: String,
    pub action: String,
    pub actor_id: Option<i64>,
    pub reason_code: Option<String>,
    pub notes: Option<String>,
    pub acted_at: String,
    /// Lifecycle state right after the transition (NULL for transitions logged before 6.4).
    pub lifecycle_state: Option<String>,
}

// ═══════════════════════════════════════════════════════════════════════════════
// Command input structs
// ═══════════════════════════════════════════════════════════════════════════════

/// Input for creating a new work order (always starts as draft).
#[derive(Debug, Clone, Deserialize)]
pub struct WoCreateInput {
    pub type_code: String,
    pub equipment_id: Option<i64>,
    pub location_id: Option<i64>,
    pub source_di_id: Option<i64>,
    #[serde(default)]
    pub source_inspection_anomaly_id: Option<i64>,
    #[serde(default)]
    pub source_ram_ishikawa_diagram_id: Option<i64>,
    #[serde(default)]
    pub source_ishikawa_flow_node_id: Option<String>,
    #[serde(default)]
    pub source_rca_cause_text: Option<String>,
    pub entity_id: Option<i64>,
    pub planner_id: Option<i64>,
    /// Level of the shared urgency scale (`emergency`, `urgent`, `high`, `normal`, `low`).
    #[serde(default)]
    pub urgency_code: Option<String>,
    /// The plant's sub-type (`WORK.ORDER_SUBTYPES` code); must belong to the type's nature.
    #[serde(default)]
    pub subtype_code: Option<String>,
    pub title: String,
    pub description: Option<String>,
    pub notes: Option<String>,
    pub planned_start: Option<String>,
    pub planned_end: Option<String>,
    pub shift: Option<String>,
    pub expected_duration_hours: Option<f64>,
    pub creator_id: i64,
    #[serde(default)]
    pub requires_permit: Option<bool>,
}

/// Input for updating a WO that is still in draft status.
#[derive(Debug, Clone, Deserialize)]
pub struct WoDraftUpdateInput {
    pub id: i64,
    pub expected_row_version: i64,
    pub title: Option<String>,
    pub type_code: Option<String>,
    pub equipment_id: Option<i64>,
    pub location_id: Option<i64>,
    pub description: Option<String>,
    pub planned_start: Option<String>,
    pub planned_end: Option<String>,
    pub shift: Option<String>,
    pub expected_duration_hours: Option<f64>,
    pub notes: Option<String>,
    /// Level of the shared urgency scale.
    #[serde(default)]
    pub urgency_code: Option<String>,
    /// The plant's sub-type; an empty string removes it. When the type changes without a
    /// sub-type, the sub-type is removed (it belonged to the former type's nature).
    #[serde(default)]
    pub subtype_code: Option<String>,
    pub requires_permit: Option<bool>,
}

/// Input for cancelling a work order.
#[derive(Debug, Clone, Deserialize)]
pub struct WoCancelInput {
    pub id: i64,
    pub expected_row_version: i64,
    pub actor_id: i64,
    pub cancel_reason: String,
}

// ═══════════════════════════════════════════════════════════════════════════════
// Row mapping helpers
// ═══════════════════════════════════════════════════════════════════════════════

fn decode_err(column: &str, e: sea_orm::DbErr) -> AppError {
    AppError::Internal(anyhow::anyhow!(
        "work_orders row decode failed for column '{column}': {e}"
    ))
}

/// Map a sea-orm `QueryResult` row to a `WorkOrder`.
/// Join columns (status_code, type_label, etc.) are optional — they are only
/// present when the query includes the relevant JOINs.
pub fn map_work_order(row: &QueryResult) -> AppResult<WorkOrder> {
    Ok(WorkOrder {
        id: row.try_get::<i64>("", "id").map_err(|e| decode_err("id", e))?,
        code: row.try_get::<String>("", "code").map_err(|e| decode_err("code", e))?,
        type_id: row
            .try_get::<i64>("", "type_id")
            .map_err(|e| decode_err("type_id", e))?,
        status_id: row
            .try_get::<i64>("", "status_id")
            .map_err(|e| decode_err("status_id", e))?,
        equipment_id: row
            .try_get::<Option<i64>>("", "equipment_id")
            .map_err(|e| decode_err("equipment_id", e))?,
        component_id: row
            .try_get::<Option<i64>>("", "component_id")
            .map_err(|e| decode_err("component_id", e))?,
        location_id: row
            .try_get::<Option<i64>>("", "location_id")
            .map_err(|e| decode_err("location_id", e))?,
        requester_id: row
            .try_get::<Option<i64>>("", "requester_id")
            .map_err(|e| decode_err("requester_id", e))?,
        source_di_id: row
            .try_get::<Option<i64>>("", "source_di_id")
            .map_err(|e| decode_err("source_di_id", e))?,
        source_inspection_anomaly_id: row
            .try_get::<Option<i64>>("", "source_inspection_anomaly_id")
            .map_err(|e| decode_err("source_inspection_anomaly_id", e))?,
        source_ram_ishikawa_diagram_id: row
            .try_get::<Option<i64>>("", "source_ram_ishikawa_diagram_id")
            .map_err(|e| decode_err("source_ram_ishikawa_diagram_id", e))?,
        source_ishikawa_flow_node_id: row
            .try_get::<Option<String>>("", "source_ishikawa_flow_node_id")
            .map_err(|e| decode_err("source_ishikawa_flow_node_id", e))?,
        source_rca_cause_text: row
            .try_get::<Option<String>>("", "source_rca_cause_text")
            .map_err(|e| decode_err("source_rca_cause_text", e))?,
        entity_id: row
            .try_get::<Option<i64>>("", "entity_id")
            .map_err(|e| decode_err("entity_id", e))?,
        planner_id: row
            .try_get::<Option<i64>>("", "planner_id")
            .map_err(|e| decode_err("planner_id", e))?,
        approver_id: row
            .try_get::<Option<i64>>("", "approver_id")
            .map_err(|e| decode_err("approver_id", e))?,
        assigned_team_id: row
            .try_get::<Option<i64>>("", "assigned_team_id")
            .map_err(|e| decode_err("assigned_team_id", e))?,
        primary_responsible_id: row
            .try_get::<Option<i64>>("", "primary_responsible_id")
            .map_err(|e| decode_err("primary_responsible_id", e))?,
        urgency_id: row
            .try_get::<Option<i64>>("", "urgency_id")
            .map_err(|e| decode_err("urgency_id", e))?,
        title: row.try_get::<String>("", "title").map_err(|e| decode_err("title", e))?,
        description: row
            .try_get::<Option<String>>("", "description")
            .map_err(|e| decode_err("description", e))?,
        planned_start: row
            .try_get::<Option<String>>("", "planned_start")
            .map_err(|e| decode_err("planned_start", e))?,
        planned_end: row
            .try_get::<Option<String>>("", "planned_end")
            .map_err(|e| decode_err("planned_end", e))?,
        shift: row
            .try_get::<Option<String>>("", "shift")
            .map_err(|e| decode_err("shift", e))?,
        shift_class_version_id: row
            .try_get::<Option<i64>>("", "shift_class_version_id")
            .map_err(|e| decode_err("shift_class_version_id", e))?,
        shift_class_label: row
            .try_get::<Option<String>>("", "shift_class_label")
            .map_err(|e| decode_err("shift_class_label", e))?,
        shift_start: row
            .try_get::<Option<String>>("", "shift_start")
            .map_err(|e| decode_err("shift_start", e))?,
        shift_end: row
            .try_get::<Option<String>>("", "shift_end")
            .map_err(|e| decode_err("shift_end", e))?,
        scheduled_at: row
            .try_get::<Option<String>>("", "scheduled_at")
            .map_err(|e| decode_err("scheduled_at", e))?,
        actual_start: row
            .try_get::<Option<String>>("", "actual_start")
            .map_err(|e| decode_err("actual_start", e))?,
        actual_end: row
            .try_get::<Option<String>>("", "actual_end")
            .map_err(|e| decode_err("actual_end", e))?,
        mechanically_completed_at: row
            .try_get::<Option<String>>("", "mechanically_completed_at")
            .map_err(|e| decode_err("mechanically_completed_at", e))?,
        technically_verified_at: row
            .try_get::<Option<String>>("", "technically_verified_at")
            .map_err(|e| decode_err("technically_verified_at", e))?,
        closed_at: row
            .try_get::<Option<String>>("", "closed_at")
            .map_err(|e| decode_err("closed_at", e))?,
        cancelled_at: row
            .try_get::<Option<String>>("", "cancelled_at")
            .map_err(|e| decode_err("cancelled_at", e))?,
        conclusion: row
            .try_get::<Option<String>>("", "conclusion")
            .map_err(|e| decode_err("conclusion", e))?,
        expected_duration_hours: row
            .try_get::<Option<f64>>("", "expected_duration_hours")
            .map_err(|e| decode_err("expected_duration_hours", e))?,
        planned_crew_size: row
            .try_get::<Option<i64>>("", "planned_crew_size")
            .map_err(|e| decode_err("planned_crew_size", e))?,
        actual_duration_hours: row
            .try_get::<Option<f64>>("", "actual_duration_hours")
            .map_err(|e| decode_err("actual_duration_hours", e))?,
        active_labor_hours: row
            .try_get::<Option<f64>>("", "active_labor_hours")
            .map_err(|e| decode_err("active_labor_hours", e))?,
        total_waiting_hours: row
            .try_get::<Option<f64>>("", "total_waiting_hours")
            .map_err(|e| decode_err("total_waiting_hours", e))?,
        downtime_hours: row
            .try_get::<Option<f64>>("", "downtime_hours")
            .map_err(|e| decode_err("downtime_hours", e))?,
        planned_downtime_hours: row.try_get::<Option<f64>>("", "planned_downtime_hours").unwrap_or(None),
        requires_shutdown: row
            .try_get::<i64>("", "requires_shutdown")
            .map_err(|e| decode_err("requires_shutdown", e))?
            == 1,
        labor_cost: row
            .try_get::<Option<f64>>("", "labor_cost")
            .map_err(|e| decode_err("labor_cost", e))?,
        parts_cost: row
            .try_get::<Option<f64>>("", "parts_cost")
            .map_err(|e| decode_err("parts_cost", e))?,
        service_cost: row
            .try_get::<Option<f64>>("", "service_cost")
            .map_err(|e| decode_err("service_cost", e))?,
        total_cost: row
            .try_get::<Option<f64>>("", "total_cost")
            .map_err(|e| decode_err("total_cost", e))?,
        recurrence_risk_level: row
            .try_get::<Option<String>>("", "recurrence_risk_level")
            .map_err(|e| decode_err("recurrence_risk_level", e))?,
        production_impact_id: row
            .try_get::<Option<i64>>("", "production_impact_id")
            .map_err(|e| decode_err("production_impact_id", e))?,
        root_cause_summary: row
            .try_get::<Option<String>>("", "root_cause_summary")
            .map_err(|e| decode_err("root_cause_summary", e))?,
        corrective_action_summary: row
            .try_get::<Option<String>>("", "corrective_action_summary")
            .map_err(|e| decode_err("corrective_action_summary", e))?,
        verification_method: row
            .try_get::<Option<String>>("", "verification_method")
            .map_err(|e| decode_err("verification_method", e))?,
        notes: row
            .try_get::<Option<String>>("", "notes")
            .map_err(|e| decode_err("notes", e))?,
        cancel_reason: row
            .try_get::<Option<String>>("", "cancel_reason")
            .map_err(|e| decode_err("cancel_reason", e))?,
        parts_actuals_confirmed: row
            .try_get::<i64>("", "parts_actuals_confirmed")
            .map_err(|e| decode_err("parts_actuals_confirmed", e))?
            != 0,
        service_cost_input: row
            .try_get::<Option<f64>>("", "service_cost_input")
            .map_err(|e| decode_err("service_cost_input", e))?,
        reopen_count: row
            .try_get::<i64>("", "reopen_count")
            .map_err(|e| decode_err("reopen_count", e))?,
        last_closed_at: row
            .try_get::<Option<String>>("", "last_closed_at")
            .map_err(|e| decode_err("last_closed_at", e))?,
        requires_permit: row
            .try_get::<i64>("", "requires_permit")
            .map_err(|e| decode_err("requires_permit", e))?
            != 0,
        permit_rule_code: row
            .try_get::<Option<String>>("", "permit_rule_code")
            .map_err(|e| decode_err("permit_rule_code", e))?,
        permit_rule_permit_type: row
            .try_get::<Option<String>>("", "permit_rule_permit_type")
            .map_err(|e| decode_err("permit_rule_permit_type", e))?,
        permit_rule_cleared_by_id: row
            .try_get::<Option<i64>>("", "permit_rule_cleared_by_id")
            .map_err(|e| decode_err("permit_rule_cleared_by_id", e))?,
        permit_rule_cleared_at: row
            .try_get::<Option<String>>("", "permit_rule_cleared_at")
            .map_err(|e| decode_err("permit_rule_cleared_at", e))?,
        permit_rule_clear_reason: row
            .try_get::<Option<String>>("", "permit_rule_clear_reason")
            .map_err(|e| decode_err("permit_rule_clear_reason", e))?,
        permit_from_safety_di: row
            .try_get::<i64>("", "permit_from_safety_di")
            .map_err(|e| decode_err("permit_from_safety_di", e))?
            != 0,
        is_depannage: row
            .try_get::<i64>("", "is_depannage")
            .map_err(|e| decode_err("is_depannage", e))?
            != 0,
        breakdown_at: row
            .try_get::<Option<String>>("", "breakdown_at")
            .map_err(|e| decode_err("breakdown_at", e))?,
        machine_stopped: row
            .try_get::<Option<i64>>("", "machine_stopped")
            .map_err(|e| decode_err("machine_stopped", e))?
            .map(|v| v != 0),
        validated_by_id: row
            .try_get::<Option<i64>>("", "validated_by_id")
            .map_err(|e| decode_err("validated_by_id", e))?,
        validated_at: row
            .try_get::<Option<String>>("", "validated_at")
            .map_err(|e| decode_err("validated_at", e))?,
        validation_auto_approved: row
            .try_get::<Option<i64>>("", "validation_auto_approved")
            .map_err(|e| decode_err("validation_auto_approved", e))?
            .map(|v| v != 0),
        entity_sync_id: row
            .try_get::<Option<String>>("", "entity_sync_id")
            .map_err(|e| decode_err("entity_sync_id", e))?,
        closeout_validation_profile_id: row
            .try_get::<Option<i64>>("", "closeout_validation_profile_id")
            .map_err(|e| decode_err("closeout_validation_profile_id", e))?,
        closeout_validation_passed: row
            .try_get::<i64>("", "closeout_validation_passed")
            .map_err(|e| decode_err("closeout_validation_passed", e))?
            != 0,
        no_downtime_attestation: row
            .try_get::<i64>("", "no_downtime_attestation")
            .map_err(|e| decode_err("no_downtime_attestation", e))?
            != 0,
        no_downtime_attestation_reason: row
            .try_get::<Option<String>>("", "no_downtime_attestation_reason")
            .map_err(|e| decode_err("no_downtime_attestation_reason", e))?,
        is_failure: row
            .try_get::<Option<i64>>("", "is_failure")
            .map_err(|e| decode_err("is_failure", e))?
            .map(|v| v != 0),
        row_version: row
            .try_get::<i64>("", "row_version")
            .map_err(|e| decode_err("row_version", e))?,
        created_at: row
            .try_get::<String>("", "created_at")
            .map_err(|e| decode_err("created_at", e))?,
        updated_at: row
            .try_get::<String>("", "updated_at")
            .map_err(|e| decode_err("updated_at", e))?,
        // Join fields — optional, depend on query shape
        status_code: row.try_get::<Option<String>>("", "status_code").unwrap_or(None),
        lifecycle_state: row
            .try_get::<Option<String>>("", "lifecycle_state")
            .map_err(|e| decode_err("lifecycle_state", e))?,
        deisolation_pending: row
            .try_get::<i64>("", "deisolation_pending")
            .map_err(|e| decode_err("deisolation_pending", e))?
            != 0,
        required_permits: Vec::new(),
        paper_permit: None,
        status_label: row.try_get::<Option<String>>("", "status_label").unwrap_or(None),
        status_color: row.try_get::<Option<String>>("", "status_color").unwrap_or(None),
        type_code: row.try_get::<Option<String>>("", "type_code").unwrap_or(None),
        type_label: row.try_get::<Option<String>>("", "type_label").unwrap_or(None),
        type_label_ar: row.try_get::<Option<String>>("", "type_label_ar").unwrap_or(None),
        subtype_id: row.try_get::<Option<i64>>("", "subtype_id").unwrap_or(None),
        subtype_code: row.try_get::<Option<String>>("", "subtype_code").unwrap_or(None),
        subtype_label: row.try_get::<Option<String>>("", "subtype_label").unwrap_or(None),
        nature_code: row.try_get::<Option<String>>("", "nature_code").unwrap_or(None),
        nature_label: row.try_get::<Option<String>>("", "nature_label").unwrap_or(None),
        urgency_code: row.try_get::<Option<String>>("", "urgency_code").unwrap_or(None),
        urgency_rank: row.try_get::<Option<i64>>("", "urgency_rank").unwrap_or(None),
        urgency_label: row.try_get::<Option<String>>("", "urgency_label").unwrap_or(None),
        urgency_label_ar: row.try_get::<Option<String>>("", "urgency_label_ar").unwrap_or(None),
        urgency_color: row.try_get::<Option<String>>("", "urgency_color").unwrap_or(None),
        asset_code: row.try_get::<Option<String>>("", "asset_code").unwrap_or(None),
        asset_label: row.try_get::<Option<String>>("", "asset_label").unwrap_or(None),
        planner_username: row.try_get::<Option<String>>("", "planner_username").unwrap_or(None),
        responsible_username: row
            .try_get::<Option<String>>("", "responsible_username")
            .unwrap_or(None),
        planner_display_name: row
            .try_get::<Option<String>>("", "planner_display_name")
            .unwrap_or(None),
        responsible_display_name: row
            .try_get::<Option<String>>("", "responsible_display_name")
            .unwrap_or(None),
        source_di_code: row.try_get::<Option<String>>("", "source_di_code").unwrap_or(None),
        source_di_title: row.try_get::<Option<String>>("", "source_di_title").unwrap_or(None),
        source_di_status: row.try_get::<Option<String>>("", "source_di_status").unwrap_or(None),
        assigned_team_code: row.try_get::<Option<String>>("", "assigned_team_code").unwrap_or(None),
        assigned_team_name: row.try_get::<Option<String>>("", "assigned_team_name").unwrap_or(None),
        assigned_team_label: row.try_get::<Option<String>>("", "assigned_team_label").unwrap_or(None),
        schedule_commitment_id: row.try_get::<Option<i64>>("", "schedule_commitment_id").unwrap_or(None),
        schedule_frozen: row
            .try_get::<Option<i64>>("", "schedule_frozen")
            .ok()
            .flatten()
            .map(|v| v != 0)
            .or_else(|| row.try_get::<i64>("", "schedule_frozen").ok().map(|v| v != 0)),
        source_inspection_round_id: row
            .try_get::<Option<i64>>("", "source_inspection_round_id")
            .unwrap_or(None),
        source_inspection_round_code: row
            .try_get::<Option<String>>("", "source_inspection_round_code")
            .unwrap_or(None),
        source_inspection_round_title: row
            .try_get::<Option<String>>("", "source_inspection_round_title")
            .unwrap_or(None),
        source_inspection_round_scheduled_at: row
            .try_get::<Option<String>>("", "source_inspection_round_scheduled_at")
            .unwrap_or(None),
        source_pm_plan_id: row.try_get::<Option<i64>>("", "source_pm_plan_id").unwrap_or(None),
        source_pm_plan_code: row.try_get::<Option<String>>("", "source_pm_plan_code").unwrap_or(None),
        source_pm_plan_title: row
            .try_get::<Option<String>>("", "source_pm_plan_title")
            .unwrap_or(None),
        source_pm_occurrence_id: row
            .try_get::<Option<i64>>("", "source_pm_occurrence_id")
            .unwrap_or(None),
        pm_due_at: row.try_get::<Option<String>>("", "pm_due_at").unwrap_or(None),
        overdue: row.try_get::<i64>("", "overdue").unwrap_or(0) == 1,
        due_day: row.try_get::<Option<String>>("", "due_day").ok().flatten(),
        asset_class_code: row.try_get::<Option<String>>("", "asset_class_code").unwrap_or(None),
    })
}

/// Map a sea-orm `QueryResult` row to a `WoTransitionRow`.
pub fn map_wo_transition_row(row: &QueryResult) -> AppResult<WoTransitionRow> {
    Ok(WoTransitionRow {
        id: row.try_get::<i64>("", "id").map_err(|e| decode_err("id", e))?,
        wo_id: row.try_get::<i64>("", "wo_id").map_err(|e| decode_err("wo_id", e))?,
        from_status: row
            .try_get::<String>("", "from_status")
            .map_err(|e| decode_err("from_status", e))?,
        to_status: row
            .try_get::<String>("", "to_status")
            .map_err(|e| decode_err("to_status", e))?,
        action: row
            .try_get::<String>("", "action")
            .map_err(|e| decode_err("action", e))?,
        actor_id: row
            .try_get::<Option<i64>>("", "actor_id")
            .map_err(|e| decode_err("actor_id", e))?,
        reason_code: row
            .try_get::<Option<String>>("", "reason_code")
            .map_err(|e| decode_err("reason_code", e))?,
        notes: row
            .try_get::<Option<String>>("", "notes")
            .map_err(|e| decode_err("notes", e))?,
        acted_at: row
            .try_get::<String>("", "acted_at")
            .map_err(|e| decode_err("acted_at", e))?,
        lifecycle_state: row
            .try_get::<Option<String>>("", "lifecycle_state")
            .map_err(|e| decode_err("lifecycle_state", e))?,
    })
}

// ═══════════════════════════════════════════════════════════════════════════════
// WO code generator
// ═══════════════════════════════════════════════════════════════════════════════

/// Generate the next unique WO code in the format `OT-<device>-NNNN` (`sync::device_code`):
/// the sequence counts only this device's numbers, so two devices never hand out the same one.
/// Codes made before device codes existed (`OT-NNNN`) are kept as they are.
/// The code is never recycled after deletion or cancellation.
///
/// Pass a transaction connection when allocating + inserting in one txn.
pub async fn generate_wo_code(db: &impl ConnectionTrait) -> AppResult<String> {
    crate::sync::code_clash::WORK_ORDERS.next_number(db).await
}

// ═══════════════════════════════════════════════════════════════════════════════
// Unit tests
// ═══════════════════════════════════════════════════════════════════════════════

#[cfg(test)]
mod tests {
    #[test]
    fn text_shifts_are_refused_on_new_plans() {
        use super::{validate_wo_shift, LEGACY_WO_SHIFTS};
        for ok in [None, Some(""), Some("  ")] {
            assert!(validate_wo_shift(ok).is_ok(), "{ok:?} means no shift");
        }
        for legacy in LEGACY_WO_SHIFTS.iter().copied().chain(["jour"]) {
            let err = validate_wo_shift(Some(legacy)).expect_err("old codes and free text are refused");
            assert!(format!("{err:?}").contains("GATE_WO_SHIFT_INVALID"), "{legacy}");
        }
    }

    use super::*;

    // ── Status string round-trip ──────────────────────────────────────────

    #[test]
    fn test_all_status_round_trip() {
        let all = [
            WoStatus::Draft,
            WoStatus::Planning,
            WoStatus::Ready,
            WoStatus::InProgress,
            WoStatus::OnHold,
            WoStatus::Completed,
            WoStatus::Closed,
            WoStatus::Cancelled,
        ];
        assert_eq!(all.len(), 8, "Option B requires exactly 8 statuses");

        for status in &all {
            let s = status.as_str();
            let parsed = WoStatus::try_from_str(s).unwrap();
            assert_eq!(*status, parsed, "Round-trip failed for '{s}'");
        }
    }

    #[test]
    fn test_invalid_status_rejected() {
        assert!(WoStatus::try_from_str("invalid").is_err());
        assert!(WoStatus::try_from_str("").is_err());
        assert!(WoStatus::try_from_str("DRAFT").is_err()); // case-sensitive
    }

    // ── Transition table coverage ─────────────────────────────────────────

    #[test]
    fn test_all_valid_forward_transitions() {
        let cases = [
            (WoStatus::Draft, WoStatus::Planning),
            (WoStatus::Draft, WoStatus::Cancelled),
            (WoStatus::Planning, WoStatus::Ready),
            (WoStatus::Planning, WoStatus::Cancelled),
            (WoStatus::Ready, WoStatus::InProgress),
            (WoStatus::Ready, WoStatus::Planning),
            (WoStatus::Ready, WoStatus::Cancelled),
            (WoStatus::InProgress, WoStatus::OnHold),
            (WoStatus::InProgress, WoStatus::Completed),
            (WoStatus::InProgress, WoStatus::Cancelled),
            (WoStatus::OnHold, WoStatus::InProgress),
            (WoStatus::OnHold, WoStatus::Cancelled),
            (WoStatus::Completed, WoStatus::Closed),
            (WoStatus::Completed, WoStatus::InProgress),
            (WoStatus::Completed, WoStatus::Planning),
            (WoStatus::Completed, WoStatus::Cancelled),
        ];

        for (from, to) in &cases {
            assert!(
                guard_wo_transition(from, to).is_ok(),
                "Expected valid transition: {} -> {}",
                from.as_str(),
                to.as_str()
            );
        }
    }

    #[test]
    fn test_invalid_transitions_rejected() {
        let invalid_cases = [
            (WoStatus::Draft, WoStatus::InProgress),
            (WoStatus::Draft, WoStatus::Ready),
            (WoStatus::Draft, WoStatus::Closed),
            (WoStatus::Planning, WoStatus::InProgress),
            (WoStatus::Closed, WoStatus::Draft),
            (WoStatus::Cancelled, WoStatus::Draft),
            (WoStatus::InProgress, WoStatus::Draft),
            (WoStatus::Ready, WoStatus::Completed),
        ];

        for (from, to) in &invalid_cases {
            assert!(
                guard_wo_transition(from, to).is_err(),
                "Expected invalid transition: {} -> {}",
                from.as_str(),
                to.as_str()
            );
        }
    }

    #[test]
    fn test_terminal_states_have_no_outbound_transitions() {
        assert!(WoStatus::Closed.allowed_transitions().is_empty());
        assert!(WoStatus::Cancelled.allowed_transitions().is_empty());
    }

    // ── Cancelled reachability ────────────────────────────────────────────

    #[test]
    fn test_cancelled_reachable_from_all_pre_terminal_states() {
        let pre_terminal = [
            WoStatus::Draft,
            WoStatus::Planning,
            WoStatus::Ready,
            WoStatus::InProgress,
            WoStatus::OnHold,
            WoStatus::Completed,
        ];

        for status in &pre_terminal {
            assert!(
                status.allowed_transitions().contains(&WoStatus::Cancelled),
                "Cancelled should be reachable from {}",
                status.as_str()
            );
        }
    }

    // ── Terminal / executing / step-up flags ──────────────────────────────

    #[test]
    fn test_is_terminal() {
        assert!(WoStatus::Closed.is_terminal());
        assert!(WoStatus::Cancelled.is_terminal());
        assert!(!WoStatus::Draft.is_terminal());
        assert!(!WoStatus::InProgress.is_terminal());
    }

    #[test]
    fn test_is_executing() {
        assert!(WoStatus::InProgress.is_executing());
        assert!(WoStatus::OnHold.is_executing());
        assert!(!WoStatus::Draft.is_executing());
        assert!(!WoStatus::Ready.is_executing());
        assert!(!WoStatus::Completed.is_executing());
    }

    #[test]
    fn test_requires_step_up_for_close() {
        assert!(WoStatus::Completed.requires_step_up_for_close());
        assert!(!WoStatus::Draft.requires_step_up_for_close());
        assert!(!WoStatus::InProgress.requires_step_up_for_close());
        assert!(!WoStatus::Ready.requires_step_up_for_close());
    }

    // ── Macro state round-trip ────────────────────────────────────────────

    #[test]
    fn test_macro_state_round_trip() {
        let all = [
            WoMacroState::Open,
            WoMacroState::Executing,
            WoMacroState::Completed,
            WoMacroState::Closed,
            WoMacroState::Cancelled,
        ];
        assert_eq!(all.len(), 5);

        for ms in &all {
            let s = ms.as_str();
            let parsed = WoMacroState::try_from_str(s).unwrap();
            assert_eq!(*ms, parsed, "Round-trip failed for '{s}'");
        }
    }

    #[test]
    fn test_invalid_macro_state_rejected() {
        assert!(WoMacroState::try_from_str("invalid").is_err());
        assert!(WoMacroState::try_from_str("").is_err());
    }
}
