use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PmPlan {
    pub id: i64,
    pub code: String,
    pub title: String,
    pub description: Option<String>,
    pub asset_scope_type: String,
    pub asset_scope_id: Option<i64>,
    pub strategy_type: String,
    pub criticality_value_id: Option<i64>,
    pub criticality_code: Option<String>,
    pub criticality_label: Option<String>,
    pub assigned_team_id: Option<i64>,
    pub assigned_team_code: Option<String>,
    pub assigned_team_name: Option<String>,
    pub assigned_team_label: Option<String>,
    pub requires_shutdown: i64,
    pub requires_permit: i64,
    pub is_active: i64,
    pub lifecycle_status: String,
    pub current_version_id: Option<i64>,
    pub row_version: i64,
    pub created_at: String,
    pub updated_at: String,
    /// Equipment code (`equipment.asset_id_code`) when the plan targets one asset; read-only join.
    #[serde(default)]
    pub asset_code: Option<String>,
    /// Equipment name when the plan targets one asset; read-only join.
    #[serde(default)]
    pub asset_name: Option<String>,
    /// Name of the family / location / criticality group a fanned-out plan targets.
    #[serde(default)]
    pub asset_scope_label: Option<String>,
    /// The plan's current (published) version comes from a reliability study decision that is not
    /// accepted here: refused at synchronisation, or not applied here yet (waiting, or not received).
    /// Derived on read: "issue d'une décision refusée / en attente — à revoir" until the decision is
    /// accepted here or a planner publishes another version (AU-76b, CMMS Advisor S4 option A).
    #[serde(default)]
    pub source_decision_to_review: bool,
    /// The org node the plan's rights are checked at (`pm::access`): the equipment's installed
    /// node, or the location's node. `None`: a family / criticality-group plan, or equipment
    /// installed nowhere — plant-wide roles only. Derived on read.
    #[serde(default)]
    pub access_node_id: Option<i64>,
    /// Who created, proposed and approved the plan, by name (migration 308; `None`: not recorded,
    /// a plan written before that version). `self_approved` = 1: approved without a second person,
    /// on a site that opted out of four-eyes (`pm::four_eyes`).
    #[serde(default)]
    pub created_by_name: Option<String>,
    #[serde(default)]
    pub proposed_by_name: Option<String>,
    #[serde(default)]
    pub proposed_at: Option<String>,
    #[serde(default)]
    pub approved_by_name: Option<String>,
    #[serde(default)]
    pub approved_at: Option<String>,
    #[serde(default)]
    pub self_approved: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PmPlanVersion {
    pub id: i64,
    pub pm_plan_id: i64,
    /// The number shown (`pm_plan_version_numbers`, migration 254): the stored number, unless two
    /// PCs numbered two versions alike, then distinct and the same on every PC.
    pub version_no: i64,
    pub status: String,
    pub effective_from: String,
    pub effective_to: Option<String>,
    pub trigger_definition_json: String,
    pub task_package_json: Option<String>,
    pub required_parts_json: Option<String>,
    pub required_skills_json: Option<String>,
    pub required_tools_json: Option<String>,
    pub estimated_duration_hours: Option<f64>,
    /// People the job takes; copied onto the OT the PM generates.
    #[serde(default)]
    pub planned_crew_size: Option<i64>,
    pub estimated_labor_cost: Option<f64>,
    pub estimated_parts_cost: Option<f64>,
    pub estimated_service_cost: Option<f64>,
    pub change_reason: Option<String>,
    pub row_version: i64,
    pub created_at: String,
    pub updated_at: String,
    /// Who created and who published the version, by name (migration 308; `None`: not recorded).
    /// `self_published` = 1: published by its author on a site that opted out of four-eyes.
    #[serde(default)]
    pub created_by_name: Option<String>,
    #[serde(default)]
    pub published_by_name: Option<String>,
    #[serde(default)]
    pub published_at: Option<String>,
    #[serde(default)]
    pub self_published: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PmPlanFilter {
    pub search: Option<String>,
    pub strategy_type: Option<String>,
    pub lifecycle_status: Option<String>,
    pub is_active: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CreatePmPlanInput {
    pub code: String,
    pub title: String,
    pub description: Option<String>,
    pub asset_scope_type: String,
    pub asset_scope_id: Option<i64>,
    pub strategy_type: String,
    pub criticality_value_id: Option<i64>,
    pub assigned_team_id: Option<i64>,
    pub requires_shutdown: bool,
    pub requires_permit: bool,
    pub is_active: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpdatePmPlanInput {
    pub title: Option<String>,
    pub description: Option<String>,
    pub asset_scope_type: Option<String>,
    pub asset_scope_id: Option<i64>,
    pub strategy_type: Option<String>,
    pub criticality_value_id: Option<i64>,
    pub assigned_team_id: Option<i64>,
    pub requires_shutdown: Option<bool>,
    pub requires_permit: Option<bool>,
    pub is_active: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TransitionPmPlanLifecycleInput {
    pub plan_id: i64,
    pub expected_row_version: i64,
    pub next_status: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CreatePmPlanVersionInput {
    pub effective_from: String,
    pub effective_to: Option<String>,
    pub trigger_definition_json: String,
    pub task_package_json: Option<String>,
    pub required_parts_json: Option<String>,
    pub required_skills_json: Option<String>,
    pub required_tools_json: Option<String>,
    pub estimated_duration_hours: Option<f64>,
    /// People the job takes; copied onto the OT the PM generates.
    #[serde(default)]
    pub planned_crew_size: Option<i64>,
    pub estimated_labor_cost: Option<f64>,
    pub estimated_parts_cost: Option<f64>,
    pub estimated_service_cost: Option<f64>,
    pub change_reason: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpdatePmPlanVersionInput {
    pub effective_from: Option<String>,
    pub effective_to: Option<String>,
    pub trigger_definition_json: Option<String>,
    pub task_package_json: Option<String>,
    pub required_parts_json: Option<String>,
    pub required_skills_json: Option<String>,
    pub required_tools_json: Option<String>,
    pub estimated_duration_hours: Option<f64>,
    /// People the job takes; copied onto the OT the PM generates.
    #[serde(default)]
    pub planned_crew_size: Option<i64>,
    /// Removes the crew size (`planned_crew_size` omitted keeps it).
    #[serde(default)]
    pub clear_planned_crew_size: bool,
    pub estimated_labor_cost: Option<f64>,
    pub estimated_parts_cost: Option<f64>,
    pub estimated_service_cost: Option<f64>,
    pub change_reason: Option<String>,
}

/// "Dupliquer ce plan" (L6-11): a new plan copied from the source plan's current published version
/// (else its latest draft), onto a target asset or scope.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DuplicatePmPlanInput {
    pub source_plan_id: i64,
    /// Code of the new plan (same rule as a new plan: trimmed, upper case, unique).
    pub code: String,
    pub title: String,
    /// Target scope: the source plan's scope when omitted.
    #[serde(default)]
    pub target_scope_type: Option<String>,
    #[serde(default)]
    pub target_scope_id: Option<i64>,
    /// Meter of the target asset for a trigger on a chosen meter (same unit as the source meter);
    /// omitted: the meter is left to choose and publishing is refused until it is.
    #[serde(default)]
    pub target_meter_id: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DuplicatePmPlanResult {
    pub plan: PmPlan,
    /// Version 1 of the new plan, a draft.
    pub version: PmPlanVersion,
    /// The trigger counts on a meter still to choose before publishing.
    pub meter_to_choose: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PublishPmPlanVersionInput {
    pub version_id: i64,
    pub expected_row_version: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PmOccurrence {
    pub id: i64,
    pub pm_plan_id: i64,
    pub plan_version_id: i64,
    pub due_basis: String,
    pub due_at: Option<String>,
    pub due_meter_value: Option<f64>,
    pub generated_at: String,
    pub status: String,
    pub linked_work_order_id: Option<i64>,
    pub linked_work_order_code: Option<String>,
    pub deferral_reason: Option<String>,
    pub missed_reason: Option<String>,
    pub row_version: i64,
    pub created_at: String,
    pub updated_at: String,
    pub plan_code: Option<String>,
    pub plan_title: Option<String>,
    pub strategy_type: Option<String>,
    /// Equipment code of the plan's target asset (read-only join, never stored on the occurrence).
    #[serde(default)]
    pub asset_code: Option<String>,
    /// Equipment name of the plan's target asset (read-only join).
    #[serde(default)]
    pub asset_name: Option<String>,
    /// Asset the occurrence is for (one per asset for family / location / criticality plans).
    #[serde(default)]
    pub equipment_id: Option<i64>,
    /// Tolerance window (`pm::schedule`): work done inside it is on time.
    #[serde(default)]
    pub window_start_at: Option<String>,
    #[serde(default)]
    pub window_end_at: Option<String>,
    #[serde(default)]
    pub window_start_meter: Option<f64>,
    #[serde(default)]
    pub window_end_meter: Option<f64>,
    /// `on_time` | `early` | `late` of the last execution, when recorded; for finished work not
    /// yet closed, the judgement the closing will store.
    #[serde(default)]
    pub timing_status: Option<String>,
    /// The work of the linked order is done and the order not yet closed (`pm::due_day`).
    #[serde(default)]
    pub work_finished: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PmOccurrenceFilter {
    pub pm_plan_id: Option<i64>,
    pub status: Option<String>,
    pub due_from: Option<String>,
    pub due_to: Option<String>,
    pub include_completed: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GeneratePmOccurrencesInput {
    pub as_of: Option<String>,
    pub horizon_days: Option<i64>,
    pub pm_plan_id: Option<i64>,
    /// When set, only equipment-scoped plans for this equipment id are evaluated.
    #[serde(default)]
    pub equipment_id: Option<i64>,
    pub event_codes: Option<Vec<String>>,
    pub condition_codes: Option<Vec<String>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GeneratePmOccurrencesResult {
    pub generated_count: i64,
    pub skipped_count: i64,
    pub trigger_events_recorded: i64,
    pub occurrence_ids: Vec<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PmGenerationControl {
    pub id: i64,
    pub enabled: bool,
    pub cron_expr: String,
    pub horizon_days: i64,
    pub last_run_at: Option<String>,
    pub next_run_at: Option<String>,
    pub last_status: Option<String>,
    pub last_generated_count: Option<i64>,
    pub last_skipped_count: Option<i64>,
    pub last_error: Option<String>,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PmGenerationStatus {
    pub control: PmGenerationControl,
    pub latest_run: Option<PmGenerationRun>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PmGenerationRun {
    pub id: i64,
    pub started_at: String,
    pub finished_at: Option<String>,
    pub trigger_source: String,
    pub status: String,
    pub generated_count: i64,
    pub skipped_count: i64,
    pub trigger_events_recorded: i64,
    pub error_message: Option<String>,
    pub scope_json: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpdatePmGenerationSettingsInput {
    pub enabled: Option<bool>,
    pub cron_expr: Option<String>,
    pub horizon_days: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TransitionPmOccurrenceInput {
    pub occurrence_id: i64,
    pub expected_row_version: i64,
    pub next_status: String,
    pub reason_code: Option<String>,
    pub note: Option<String>,
    pub generate_work_order: Option<bool>,
    pub work_order_type_id: Option<i64>,
    pub actor_id: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PmDueMetrics {
    pub as_of: String,
    pub overdue_count: i64,
    pub due_today_count: i64,
    pub due_next_7d_count: i64,
    pub ready_for_scheduling_count: i64,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PmPlanningReadinessInput {
    pub pm_plan_id: Option<i64>,
    pub due_from: Option<String>,
    pub due_to: Option<String>,
    pub include_linked_work_orders: Option<bool>,
    pub limit: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PmPlanningReadinessBlocker {
    pub code: String,
    pub message: String,
    pub source: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PmPlanningCandidate {
    pub occurrence: PmOccurrence,
    pub ready_for_scheduling: bool,
    pub blockers: Vec<PmPlanningReadinessBlocker>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PmPlanningReadinessProjection {
    pub as_of: String,
    pub candidate_count: i64,
    pub ready_count: i64,
    pub blocked_count: i64,
    pub derivation_rules: Vec<String>,
    pub candidates: Vec<PmPlanningCandidate>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PmExecution {
    pub id: i64,
    pub pm_occurrence_id: i64,
    pub work_order_id: Option<i64>,
    pub work_order_code: Option<String>,
    pub execution_result: String,
    pub executed_at: String,
    pub notes: Option<String>,
    pub actor_id: Option<i64>,
    pub actual_duration_hours: Option<f64>,
    pub actual_labor_hours: Option<f64>,
    pub created_at: Option<String>,
    /// Lifetime reading of the plan's meter on the asset when the work was recorded.
    #[serde(default)]
    pub meter_reading: Option<f64>,
    /// `on_time` | `early` | `late` against the occurrence window.
    #[serde(default)]
    pub timing_status: Option<String>,
    /// The linked order's actual end as it is now, shown instead of `executed_at` (when the
    /// execution was recorded). The stored result is not judged again if it changes.
    #[serde(default)]
    pub work_ended_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PmFinding {
    pub id: i64,
    pub pm_execution_id: i64,
    pub finding_type: String,
    pub severity: Option<String>,
    pub description: String,
    pub follow_up_di_id: Option<i64>,
    pub follow_up_work_order_id: Option<i64>,
    pub follow_up_di_code: Option<String>,
    pub follow_up_work_order_code: Option<String>,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PmExecutionFindingInput {
    pub finding_type: String,
    pub severity: Option<String>,
    pub description: String,
    pub create_follow_up_di: Option<bool>,
    pub create_follow_up_work_order: Option<bool>,
    pub follow_up_work_order_type_id: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ExecutePmOccurrenceInput {
    pub occurrence_id: i64,
    pub expected_occurrence_row_version: i64,
    pub execution_result: String,
    pub note: Option<String>,
    pub actor_id: Option<i64>,
    pub work_order_id: Option<i64>,
    pub defer_reason_code: Option<String>,
    pub miss_reason_code: Option<String>,
    pub findings: Option<Vec<PmExecutionFindingInput>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ExecutePmOccurrenceResult {
    pub occurrence: PmOccurrence,
    pub execution: PmExecution,
    pub findings: Vec<PmFinding>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PmExecutionFilter {
    pub occurrence_id: Option<i64>,
    pub pm_plan_id: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PmRecurringFindingsInput {
    pub days_window: Option<i64>,
    pub min_occurrences: Option<i64>,
    pub pm_plan_id: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PmRecurringFinding {
    pub pm_plan_id: i64,
    pub plan_code: Option<String>,
    pub finding_type: String,
    pub occurrence_count: i64,
    pub first_seen_at: String,
    pub last_seen_at: String,
    pub latest_severity: Option<String>,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PmGovernanceKpiInput {
    pub from: Option<String>,
    pub to: Option<String>,
    pub pm_plan_id: Option<i64>,
    pub criticality_code: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PmRateKpi {
    pub numerator: i64,
    pub denominator: i64,
    pub value_pct: Option<f64>,
    pub derivation: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PmEffortVarianceKpi {
    pub sample_size: i64,
    pub estimated_hours: f64,
    pub actual_hours: f64,
    pub variance_hours: f64,
    pub variance_pct: Option<f64>,
    pub derivation: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PmGovernanceKpiReport {
    pub as_of: String,
    pub from: String,
    pub to: String,
    pub pm_plan_id: Option<i64>,
    pub criticality_code: Option<String>,
    pub compliance: PmRateKpi,
    pub overdue_risk: PmRateKpi,
    pub first_pass_completion: PmRateKpi,
    pub follow_up_ratio: PmRateKpi,
    /// Failures found by PM: corrective follow-up OTs raised from the findings of the period.
    pub failures_found_by_pm: i64,
    pub effort_variance: PmEffortVarianceKpi,
    pub derivation_rules: Vec<String>,
}

/// Period of the PM compliance KPI (`from` inclusive, `to` exclusive, RFC3339).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PmComplianceInput {
    pub from: String,
    pub to: String,
    #[serde(default)]
    pub pm_plan_id: Option<i64>,
}

/// PM compliance (SMRP 5.4.1 style, see `pm::compliance`): occurrences due in the period whose
/// outcome is known (`due_count`) and how their work went against the tolerance window.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PmComplianceReport {
    pub from: String,
    pub to: String,
    pub pm_plan_id: Option<i64>,
    pub due_count: i64,
    pub on_time_count: i64,
    pub early_count: i64,
    pub late_count: i64,
    /// Due in the period, window closed, no completion (missed or still open late).
    pub not_done_count: i64,
    /// Due in the period, still inside its window, not done yet: not judged (not in `due_count`).
    #[serde(default)]
    pub pending_count: i64,
    /// `on_time_count / due_count × 100`; `None` when nothing was due.
    pub compliance_pct: Option<f64>,
}

/// A value a plan can be scoped to (equipment family, location, criticality group).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PmScopeOption {
    pub id: i64,
    pub code: String,
    pub label: String,
}

/// An asset a plan scope covers (fan-out preview).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PmScopeAsset {
    pub equipment_id: i64,
    pub asset_code: String,
    pub asset_name: String,
}

/// A meter of an asset, with its lifetime value (what usage-based PM counts on).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PmAssetMeter {
    pub id: i64,
    pub name: String,
    pub meter_type: String,
    /// Unit of the meter (`MEASURE.UNITS`) and its symbol, read from the reference data.
    pub unit_value_id: Option<i64>,
    pub unit: Option<String>,
    pub current_reading: f64,
    pub lifetime_reading: f64,
    pub rollover_value: Option<f64>,
    pub last_read_at: Option<String>,
    pub is_primary: bool,
}

/// A meter reading recorded from the PM workspace (`kind`: normal | rollover | replacement).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RecordPmMeterReadingInput {
    pub meter_id: i64,
    pub reading_value: f64,
    pub reading_at: Option<String>,
    pub kind: Option<String>,
    /// Set once the person has confirmed a value far above the meter's usual use.
    #[serde(default)]
    pub confirm_jump: Option<bool>,
}
