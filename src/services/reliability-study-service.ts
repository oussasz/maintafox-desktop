/**
 * Reliability (RAMS) module — fleet view, studies, life analysis and decision log
 * (`src-tauri/src/commands/reliability_study.rs`).
 */
import { z } from "zod";

import { invoke } from "@/lib/ipc-invoke";

const num = z.number();
const optNum = num.nullable();
const optStr = z.string().nullable();

// ── Fleet view ─────────────────────────────────────────────────────────────────────────────

const FilterOptionSchema = z.object({ id: num, label: z.string(), depth: num });

/**
 * Fleet figures of one scope (period, class, site) — the one live calculation shared by RAMS and
 * Analytique (`src-tauri/src/reliability/study/fleet_kpis.rs`, definitions there).
 */
export const FleetKpisSchema = z.object({
  period_start: z.string(),
  period_end: z.string(),
  /** Window under 90 days: MTBF, MTTR, active repair and Aₒ are not given. */
  window_too_short: z.boolean(),
  /** No equipment observed for 90 days yet: the same figures are not given. */
  observation_too_short: z.boolean(),
  /** With `observation_too_short`: when they will be; null when never (all out of service). */
  rates_available_from: optStr,
  /** Equipment whose hours start at their first trace in Maintafox, after the period start. */
  partly_observed_count: num,
  equipment_count: num,
  failure_count: num,
  downtime_hours: num,
  exposure_hours: num,
  /** Aₒ = MTBF / (MTBF + MTTR restore): IEC 61703 operational availability, corrective downtime. */
  availability_operational: optNum,
  /** Aᵢ = MTBF / (MTBF + MRT): inherent availability, logged waiting left out (RAMS G4). */
  availability_inherent: optNum.optional(),
  /** MRT: mean of (time to restore − logged waiting). */
  mean_repair_time_hours: optNum.optional(),
  /** Failures in the MTTR restored at the work-order close (no return to service recorded). */
  restore_close_fallback_count: num.optional(),
  /** Σ observed hours / `eligible_failure_count`. */
  mtbf_hours: optNum,
  /** Every unplanned failure of the scope less `mtbf_excluded_opening`. */
  eligible_failure_count: num,
  /** Failures that started the clock of their equipment: in `failure_count`, not in the MTBF. */
  mtbf_excluded_opening: num,
  /** Unplanned records of the class / site left out of the MTBF: failure date unreadable. */
  mtbf_excluded_missing_date: num,
  /** Records of the window dated outside their equipment's service period: out of every figure. */
  mtbf_excluded_outside_service: num,
  /** Mean time to restore: failure → back in service (the WO close only as a last resort, counted). */
  mttr_hours: optNum,
  restore_count: num,
  restore_excluded_missing_failed_at: num,
  restore_excluded_missing_restored_at: num,
  restore_excluded_inconsistent: num,
  /** Mean repair person-hours (Σ of the interveners' hours worked). */
  mean_active_repair_hours: optNum,
  active_repair_count: num,
  repair_excluded_missing_hours: num,
  /** Complete records (mode + cause or not determined + mechanism) / records. */
  data_quality: optNum,
  records_complete: num,
  records_missing_mode: num,
  records_missing_cause: num,
  records_missing_mechanism: num,
  operating_basis_count: num,
  calendar_basis_count: num,
});

/** The observed part of a period behind the figures of one equipment. */
const ObservedFiguresSchema = z.object({
  /** Start of its hours when later than the period start. */
  since: optStr,
  hours: num,
  /** Failures counted in its MTBF: its failures less the one that started the clock. */
  mtbf_failures: num,
  /** Observed under 90 days: MTBF and MTTR are not given. */
  too_short: z.boolean(),
  /** With `too_short`: when they will be; null once out of service. */
  rates_available_from: optStr,
  commissioning_missing: z.boolean(),
});

export type ObservedFigures = z.infer<typeof ObservedFiguresSchema>;

const FleetAssetRowSchema = z.object({
  equipment_id: num,
  asset_code: z.string(),
  asset_name: z.string(),
  class_id: optNum,
  class_name: optStr,
  failures: num,
  observed: ObservedFiguresSchema,
  downtime_hours: num,
  downtime_share: num,
  mtbf_hours: optNum,
  mttr_hours: optNum,
  /** Cost of the work behind the period's failures; null when none is recorded. */
  failure_cost: optNum,
  time_basis: z.string(),
  data_quality: z.string(),
  records_to_check: num,
  last_study_id: optNum,
  last_study_title: optStr,
  last_study_updated_at: optStr,
});

const FleetViewSchema = z.object({
  period_start: z.string(),
  period_end: z.string(),
  kpis: FleetKpisSchema,
  rows: z.array(FleetAssetRowSchema),
  total_rows: num,
  org_nodes: z.array(FilterOptionSchema),
  equipment_classes: z.array(FilterOptionSchema),
});

export type FleetView = z.infer<typeof FleetViewSchema>;
export type FleetKpis = z.infer<typeof FleetKpisSchema>;
export type FleetAssetRow = z.infer<typeof FleetAssetRowSchema>;
export type FilterOption = z.infer<typeof FilterOptionSchema>;

export type FleetSortKey = "failures" | "downtime" | "mtbf" | "cost";

export interface FleetViewFilter {
  period_start: string;
  period_end: string;
  org_node_id?: number | null;
  equipment_class_id?: number | null;
  limit?: number | null;
  /** Rows skipped (next page of the ranking). */
  offset?: number | null;
  /** Ranking column; null keeps the default (downtime). */
  sort_by?: FleetSortKey | null;
  /** Descending order; null = the column's default (MTBF ascending, the others descending). */
  sort_desc?: boolean | null;
}

const AssetFiguresSchema = z.object({
  equipment_id: num,
  period_start: z.string(),
  period_end: z.string(),
  /** Window under the minimum for rates: MTBF and MTTR are not given. */
  window_too_short: z.boolean(),
  failures: num,
  /** Null when the equipment was not observed at any time of the period. */
  observed: ObservedFiguresSchema.nullable(),
  downtime_hours: num,
  mtbf_hours: optNum,
  mttr_hours: optNum,
  availability_operational: optNum,
  availability_inherent: optNum,
});

export type AssetReliabilityFigures = z.infer<typeof AssetFiguresSchema>;

/** Failure figures of one equipment over a period: the RAMS calculation (same as the fleet row). */
export async function getReliabilityAssetFigures(
  equipmentId: number,
  periodStart: string,
  periodEnd: string,
): Promise<AssetReliabilityFigures> {
  const raw = await invoke<unknown>("get_reliability_asset_figures", {
    equipmentId,
    periodStart,
    periodEnd,
  });
  return AssetFiguresSchema.parse(raw);
}

export async function getReliabilityFleetView(filter: FleetViewFilter): Promise<FleetView> {
  const raw = await invoke<unknown>("get_reliability_fleet_view", { filter });
  return FleetViewSchema.parse(raw);
}

// ── Studies ────────────────────────────────────────────────────────────────────────────────

const StudyAssetSchema = z.object({
  equipment_id: num,
  asset_code: z.string(),
  asset_name: z.string(),
  class_id: optNum,
  class_name: optStr,
});

const StudySchema = z.object({
  id: num,
  title: z.string(),
  period_start: z.string(),
  period_end: z.string(),
  failure_mode_id: optNum,
  failure_mode_code: optStr,
  failure_mode_label: optStr,
  time_basis: z.string(),
  competing_modes: z.string(),
  mission_hours: optNum,
  planned_cost: optNum,
  failure_cost: optNum,
  cost_currency_code: optStr,
  pm_plan_id: optNum,
  status: z.string(),
  /** Method (sub-module) the study was created for; null for studies made before sub-modules. */
  method: optStr.optional(),
  /** Revision of the study (RAMS G1). */
  revision_no: num.optional(),
  /** `draft` | `validated`: a validated study is frozen until the next revision is opened. */
  revision_state: z.string().optional(),
  /** Settings, records, FMECA, RCM and system model can be changed (active and draft). */
  editable: z.boolean().optional(),
  assets: z.array(StudyAssetSchema),
  decision_count: num,
  created_by_name: optStr,
  row_version: num,
  created_at: z.string(),
  updated_at: z.string(),
});

export type ReliabilityStudy = z.infer<typeof StudySchema>;

export async function listReliabilityStudies(includeArchived = false): Promise<ReliabilityStudy[]> {
  const raw = await invoke<unknown>("list_reliability_studies", { includeArchived });
  return z.array(StudySchema).parse(raw);
}

export interface CreateStudyInput {
  title?: string | null;
  equipment_ids: number[];
  period_start: string;
  period_end: string;
  failure_mode_id?: number | null;
  /** The person confirmed studying equipment of different classes together (L2-18). */
  accept_mixed_classes?: boolean;
  /** Sub-module (method) the study is created in: weibull, fmeca, rcm, system or ishikawa. */
  method?: string | null;
}

export async function createReliabilityStudy(input: CreateStudyInput): Promise<ReliabilityStudy> {
  const raw = await invoke<unknown>("create_reliability_study", { input });
  return StudySchema.parse(raw);
}

export interface UpdateStudyInput {
  id: number;
  expected_row_version: number;
  title?: string | null;
  period_start?: string | null;
  period_end?: string | null;
  failure_mode_id?: number | null;
  clear_failure_mode?: boolean;
  time_basis?: "auto" | "calendar" | null;
  competing_modes?: "ignore" | "suspend" | null;
  pm_plan_id?: number | null;
  clear_pm_plan?: boolean;
  equipment_ids?: number[] | null;
  /** Read with `equipment_ids`: the mixed classes were confirmed (L2-18). */
  accept_mixed_classes?: boolean;
  status?: "active" | "archived" | null;
}

export async function updateReliabilityStudy(input: UpdateStudyInput): Promise<ReliabilityStudy> {
  const raw = await invoke<unknown>("update_reliability_study", { input });
  return StudySchema.parse(raw);
}

/** Opens the next revision of a validated study as a draft (RAMS G1; `ram.manage`). */
export async function openReliabilityStudyRevision(
  studyId: number,
  expectedRowVersion: number,
): Promise<ReliabilityStudy> {
  const raw = await invoke<unknown>("open_reliability_study_revision", {
    studyId,
    expectedRowVersion,
  });
  return StudySchema.parse(raw);
}

const StudyRevisionSchema = z.object({
  id: z.number(),
  study_id: z.number(),
  revision_no: z.number(),
  report_schema_version: z.number(),
  report_sha256: z.string(),
  /** Null in lists (the reports are not loaded there). */
  digest_ok: z.boolean().nullable(),
  validated_by_id: z.number().nullable(),
  validated_by_name: z.string().nullable(),
  validated_at: z.string(),
  validation_note: z.string(),
});
export type StudyRevision = z.infer<typeof StudyRevisionSchema>;

const StudyRevisionReportSchema = z.object({
  revision: StudyRevisionSchema,
  report_json: z.string(),
});
export type StudyRevisionReport = z.infer<typeof StudyRevisionReportSchema>;

/** Validates the draft revision of a study and freezes its report (RAMS G1; `ram.manage`). */
export async function validateReliabilityStudy(
  studyId: number,
  expectedRowVersion: number,
  note: string | null,
): Promise<StudyRevision> {
  const raw = await invoke<unknown>("validate_reliability_study", {
    studyId,
    expectedRowVersion,
    note,
  });
  return StudyRevisionSchema.parse(raw);
}

/** Validated revisions of a study, latest first (`ram.view`). */
export async function listReliabilityStudyRevisions(studyId: number): Promise<StudyRevision[]> {
  const raw = await invoke<unknown>("list_reliability_study_revisions", { studyId });
  return z.array(StudyRevisionSchema).parse(raw);
}

/** One validated revision with its frozen report and digest check (`ram.view`). */
export async function getReliabilityStudyRevision(
  revisionId: number,
): Promise<StudyRevisionReport> {
  const raw = await invoke<unknown>("get_reliability_study_revision", { revisionId });
  return StudyRevisionReportSchema.parse(raw);
}

/**
 * Whether the study still holds what a validated revision froze (its own settings, records, FMECA,
 * RCM and diagrams; decisions and plant data are not counted); null when it cannot be told: the
 * study has moved to another revision, or the stored report fails its digest (`ram.view`).
 */
export async function checkReliabilityStudyRevision(revisionId: number): Promise<boolean | null> {
  const raw = await invoke<unknown>("check_reliability_study_revision", { revisionId });
  return z.boolean().nullable().parse(raw);
}

export interface SaveStudyCostsInput {
  study_id: number;
  expected_row_version: number;
  planned_cost: number;
  failure_cost: number;
  currency_code: string;
  save_as_class_default_for?: number | null;
}

export async function saveReliabilityStudyCosts(
  input: SaveStudyCostsInput,
): Promise<ReliabilityStudy> {
  const raw = await invoke<unknown>("save_reliability_study_costs", { input });
  return StudySchema.parse(raw);
}

// ── Step 1: records ────────────────────────────────────────────────────────────────────────

const StudyRecordSchema = z.object({
  key: z.string(),
  kind: z.string(),
  equipment_id: num,
  asset_code: z.string(),
  failure_event_id: optNum,
  work_order_id: optNum,
  work_order_code: optStr,
  di_id: optNum,
  di_code: optStr,
  event_at: z.string(),
  event_time_source: z.string(),
  restored_at: optStr,
  age_hours: optNum,
  included: z.boolean(),
  state_reason: optStr,
  analyst_note: optStr,
  failure_mode_code: optStr,
  failure_mode_label: optStr,
  failure_cause_label: optStr,
  failure_mechanism_label: optStr,
  cause_not_determined: z.boolean(),
  downtime_hours: optNum,
  flags: z.array(z.string()),
  di_at: optStr,
  di_lead_hours: optNum,
});

const DataCheckSchema = z.object({
  kind: z.string(),
  severity: z.string(),
  record_key: optStr,
  equipment_id: optNum,
  asset_code: optStr,
  work_order_id: optNum,
  work_order_code: optStr,
  di_code: optStr,
  hours: optNum,
  count: optNum,
  coverage: optNum,
});

const ClockInfoSchema = z.object({
  equipment_id: num,
  asset_code: z.string(),
  source: z.string(),
  coverage: num,
  period_hours: num,
  calendar_hours: num,
});

const HistorySchema = z.object({
  record_key: z.string(),
  work_order_code: optStr,
  asset_code: optStr,
  action: z.string(),
  reason: z.string(),
  actor_name: optStr,
  created_at: z.string(),
});

const StudyDatasetSchema = z.object({
  study: StudySchema,
  effective_time_basis: z.string(),
  clocks: z.array(ClockInfoSchema),
  records: z.array(StudyRecordSchema),
  checks: z.array(DataCheckSchema),
  failures_used: num,
  suspensions_used: num,
  excluded: num,
  history: z.array(HistorySchema),
});

export type StudyRecord = z.infer<typeof StudyRecordSchema>;
export type DataCheck = z.infer<typeof DataCheckSchema>;
export type StudyDataset = z.infer<typeof StudyDatasetSchema>;

export async function getReliabilityStudyDataset(studyId: number): Promise<StudyDataset> {
  const raw = await invoke<unknown>("get_reliability_study_dataset", { studyId });
  return StudyDatasetSchema.parse(raw);
}

export type StudyRecordAction = "exclude" | "include" | "use_di_time" | "use_repair_time";

export async function setReliabilityStudyRecord(input: {
  study_id: number;
  record_key: string;
  action: StudyRecordAction;
  reason?: string | null;
}): Promise<StudyDataset> {
  const raw = await invoke<unknown>("set_reliability_study_record", { input });
  return StudyDatasetSchema.parse(raw);
}

// ── Step 2: life analysis ──────────────────────────────────────────────────────────────────

const LifeFitSchema = z.object({
  beta: num,
  eta: num,
  confidence: num,
  beta_lower: num,
  beta_upper: num,
  eta_lower: num,
  eta_upper: num,
  b10: num,
  b10_lower: optNum,
  b10_upper: optNum,
  mean_life: num,
  median_life: num,
  rho: optNum,
  pattern: z.string(),
});

const StrategyCostSchema = z.object({
  interval: optNum,
  cost_rate: num,
  annual_cost: optNum,
});

const CostAnalysisSchema = z.object({
  planned_cost: num,
  failure_cost: num,
  run_to_failure: StrategyCostSchema,
  current: StrategyCostSchema.nullable(),
  proposed: StrategyCostSchema.nullable(),
  rejection: optStr,
  saving_vs_run_to_failure: optNum,
  annual_saving_vs_current: optNum,
  curve: z.array(z.object({ interval: num, cost_rate: num })),
});

const PmPlanCandidateSchema = z.object({
  pm_plan_id: num,
  code: z.string(),
  title: z.string(),
  equipment_id: num,
  asset_code: z.string(),
  strategy_type: z.string(),
  interval_value: optNum,
  interval_unit: optStr,
  interval_hours: optNum,
  interval_note: optStr,
});

/** Anderson–Darling and Weibull-vs-exponential tests (`src-tauri/src/reliability/weibull_gof.rs`). */
const GoodnessOfFitSchema = z.object({
  anderson_darling: z.object({
    statistic: num,
    /** A²(1 + 0.2/√n), complete samples only. */
    modified: optNum,
    critical_5pct: optNum,
    p_value: optNum,
    replicates: num,
    /** `adequate` | `rejected`. */
    verdict: optStr,
  }),
  exponential: z.object({
    statistic: num,
    p_value: num,
    beta_differs_from_one: z.boolean(),
    log_likelihood_weibull: num,
    log_likelihood_exponential: num,
    aic_weibull: num,
    aic_exponential: num,
    exponential_rate: num,
    exponential_mean: num,
  }),
});

const TrendTestSchema = z.object({
  statistic: num,
  p_value: num,
  degrees_of_freedom: optNum,
});

/** Trend tests and Crow-AMSAA (`src-tauri/src/reliability/trend.rs`). */
const TrendAnalysisSchema = z.object({
  systems: num,
  failures: num,
  total_time: num,
  common_end: z.boolean(),
  laplace: TrendTestSchema.nullable(),
  mil_hdbk_189: TrendTestSchema.nullable(),
  /** `deteriorating` | `improving` | `no_trend` | `insufficient_data`. */
  verdict: z.string(),
  crow_amsaa: z
    .object({
      beta_mle: num,
      beta_unbiased: optNum,
      lambda: num,
      confidence: num,
      beta_lower: num,
      beta_upper: num,
      /** `chi_square` | `fisher`. */
      bounds_method: z.string(),
      current_mtbf: num,
      current_mtbf_lower: optNum,
      current_mtbf_upper: optNum,
      reference_time: num,
    })
    .nullable(),
});

const CompetingSensitivitySchema = z.object({
  /** `ignore` | `suspend`: the choice the study does not use. */
  alternative: z.string(),
  n_failures: num,
  n_suspensions: num,
  beta: optNum,
  eta: optNum,
});

const LifeAnalysisSchema = z.object({
  effective_time_basis: z.string(),
  n_failures: num,
  n_suspensions: num,
  min_failures: num,
  fit: LifeFitSchema.nullable(),
  fit_issue: optStr,
  plot_points: z.array(z.object({ time: num, median_rank: num })),
  band: z.array(z.object({ time: num, unreliability: num, lower: num, upper: num })),
  curve: z.array(z.object({ time: num, reliability: num, hazard: num })),
  cost: CostAnalysisSchema.nullable(),
  cost_source: z.string(),
  cost_currency_code: optStr,
  cost_class_id: optNum,
  cost_class_name: optStr,
  pm_plans: z.array(PmPlanCandidateSchema),
  selected_pm_plan_id: optNum,
  operating_hours_per_year: optNum,
  asset_count: num,
  operating_ratio: optNum,
});

/** Checks of the life analysis (`analysis::life_diagnostics`): asked for once, not per cost change. */
const LifeDiagnosticsSchema = z.object({
  goodness_of_fit: GoodnessOfFitSchema.nullable(),
  trend: TrendAnalysisSchema.nullable(),
  /** A significant trend: the Weibull of times between failures assumes renewal. */
  renewal_doubtful: z.boolean(),
  competing_sensitivity: CompetingSensitivitySchema.nullable(),
});

export type LifeFit = z.infer<typeof LifeFitSchema>;
export type LifeAnalysis = z.infer<typeof LifeAnalysisSchema>;
export type CostAnalysis = z.infer<typeof CostAnalysisSchema>;
export type PmPlanCandidate = z.infer<typeof PmPlanCandidateSchema>;
export type GoodnessOfFit = z.infer<typeof GoodnessOfFitSchema>;
export type TrendAnalysis = z.infer<typeof TrendAnalysisSchema>;
export type CompetingSensitivity = z.infer<typeof CompetingSensitivitySchema>;
export type LifeDiagnostics = z.infer<typeof LifeDiagnosticsSchema>;

export async function getReliabilityStudyLifeAnalysis(input: {
  study_id: number;
  planned_cost?: number | null;
  failure_cost?: number | null;
  pm_plan_id?: number | null;
}): Promise<LifeAnalysis> {
  const raw = await invoke<unknown>("get_reliability_study_life_analysis", { input });
  return LifeAnalysisSchema.parse(raw);
}

export async function getReliabilityStudyLifeDiagnostics(
  studyId: number,
): Promise<LifeDiagnostics> {
  const raw = await invoke<unknown>("get_reliability_study_life_diagnostics", { studyId });
  return LifeDiagnosticsSchema.parse(raw);
}

// ── Spare parts (Poisson) ──────────────────────────────────────────────────────────────────

const SparesResultSchema = z.object({
  mean_demand: num,
  recommended_stock: num,
  recommended_service_level: num,
  current_service_level: optNum,
  levels: z.array(z.object({ stock: num, service_level: num })),
});

export type SparesResult = z.infer<typeof SparesResultSchema>;

/** Stock level for a service level (`src-tauri/src/reliability/spares.rs`). */
export async function computeReliabilitySpares(input: {
  installed_quantity: number;
  failure_rate_per_hour: number;
  lead_time_hours: number;
  target_service_level: number;
  current_stock?: number | null;
}): Promise<SparesResult> {
  const raw = await invoke<unknown>("compute_reliability_spares", { input });
  return SparesResultSchema.parse(raw);
}

// ── Step 6: decisions ──────────────────────────────────────────────────────────────────────

const EvidenceSchema = z.object({
  time_basis: z.string(),
  n_failures: num,
  n_suspensions: num,
  beta: optNum,
  eta: optNum,
  beta_lower: optNum,
  beta_upper: optNum,
  b10: optNum,
  mean_life: optNum,
  rho: optNum,
  pattern: optStr,
  optimal_interval: optNum,
  current_interval: optNum,
  proposed_cost_rate: optNum,
  current_cost_rate: optNum,
  run_to_failure_cost_rate: optNum,
  annual_saving_vs_current: optNum,
  planned_cost: optNum,
  failure_cost: optNum,
  currency_code: optStr,
  operating_ratio: optNum,
  study_period_start: z.string(),
  study_period_end: z.string(),
  fmeca_mode_label: optStr,
  rpn: optNum,
  rcm_tactic: optStr,
});

const EffectSchema = z.object({
  state: z.string(),
  mtbf_before: optNum,
  mtbf_after: optNum,
  after_is_lower_bound: z.boolean(),
  change: optNum,
  failures_after: num,
  hours_after: num,
});

const DecisionSchema = z.object({
  id: num,
  study_id: num,
  title: z.string(),
  action_kind: z.string(),
  equipment_id: optNum,
  asset_code: optStr,
  pm_plan_id: optNum,
  pm_plan_code: optStr,
  proposed_interval_hours: optNum,
  proposed_trigger_interval_value: optNum,
  proposed_trigger_interval_unit: optStr,
  wo_type_code: optStr,
  justification: z.string(),
  fmeca_item_id: optNum,
  rcm_decision_id: optNum,
  evidence: EvidenceSchema,
  status: z.string(),
  approver_id: optNum,
  approver_name: optStr,
  proposed_by_id: optNum,
  proposed_by_name: optStr,
  decided_by_id: optNum,
  /** Approved by its own proposer (its site's opt-out, or an older record). */
  self_approved: z.boolean(),
  /** The decision's site opted out of four-eyes: its proposer may approve it. */
  site_allows_self_approval: z.boolean(),
  proposed_at: z.string(),
  decided_by_name: optStr,
  decided_at: optStr,
  decision_note: optStr,
  applied_at: optStr,
  linked_pm_plan_id: optNum,
  linked_pm_plan_version_id: optNum,
  linked_pm_version_no: optNum,
  linked_work_order_id: optNum,
  linked_work_order_code: optStr,
  effect: EffectSchema,
  /** Refused at synchronisation (AU-76b): never approved or applied again, on any PC. */
  sync_refused_at: optStr.optional(),
  sync_refused_reason: optStr.optional(),
  row_version: num,
});

export type StudyDecision = z.infer<typeof DecisionSchema>;

export async function listReliabilityStudyDecisions(studyId: number): Promise<StudyDecision[]> {
  const raw = await invoke<unknown>("list_reliability_study_decisions", { studyId });
  return z.array(DecisionSchema).parse(raw);
}

export async function listReliabilityDecisionApprovers(): Promise<
  { user_id: number; display_name: string }[]
> {
  const raw = await invoke<unknown>("list_reliability_decision_approvers");
  return z.array(z.object({ user_id: num, display_name: z.string() })).parse(raw);
}

export type DecisionKind = "pm_interval" | "one_off_wo" | "modification_wo";

export interface CreateDecisionInput {
  study_id: number;
  title: string;
  action_kind: DecisionKind;
  equipment_id?: number | null;
  pm_plan_id?: number | null;
  proposed_interval_hours?: number | null;
  wo_type_code?: string | null;
  approver_id?: number | null;
  justification?: string | null;
  fmeca_item_id?: number | null;
  rcm_decision_id?: number | null;
  planned_cost?: number | null;
  failure_cost?: number | null;
}

export async function createReliabilityStudyDecision(
  input: CreateDecisionInput,
): Promise<StudyDecision> {
  const raw = await invoke<unknown>("create_reliability_study_decision", { input });
  return DecisionSchema.parse(raw);
}

/**
 * Edit of a proposed decision by its proposer: the corrected decision is recorded and the one it
 * replaces is withdrawn with `reason` (a decision never changes once proposed).
 */
export async function reviseReliabilityStudyDecision(input: {
  decision_id: number;
  expected_row_version: number;
  reason: string;
  decision: CreateDecisionInput;
}): Promise<StudyDecision> {
  const raw = await invoke<unknown>("revise_reliability_study_decision", { input });
  return DecisionSchema.parse(raw);
}

export interface DecideInput {
  decision_id: number;
  expected_row_version: number;
  note?: string | null;
}

async function decide(cmd: string, input: DecideInput): Promise<StudyDecision> {
  const raw = await invoke<unknown>(cmd, { input });
  return DecisionSchema.parse(raw);
}

export const approveReliabilityStudyDecision = (input: DecideInput): Promise<StudyDecision> =>
  decide("approve_reliability_study_decision", input);
export const rejectReliabilityStudyDecision = (input: DecideInput): Promise<StudyDecision> =>
  decide("reject_reliability_study_decision", input);
export const applyReliabilityStudyDecision = (input: DecideInput): Promise<StudyDecision> =>
  decide("apply_reliability_study_decision", input);
