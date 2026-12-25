/**
 * Reliability (RAMS) module, study steps 3–5 and data quality
 * (`src-tauri/src/commands/reliability_study.rs`, part B): FMECA worksheet, rating scales,
 * RCM decision, system model (RBD / fault tree), advanced tools.
 */
import { z } from "zod";

import { invoke } from "@/lib/ipc-invoke";

const num = z.number();
const optNum = num.nullable();
const optStr = z.string().nullable();

// ── Rating scales ──────────────────────────────────────────────────────────────────────────

const RatingLevelSchema = z.object({
  score: num,
  label_fr: z.string(),
  label_en: z.string(),
  consequence: z.string().optional(),
  min_per_year: num.optional(),
  hidden: z.boolean().optional(),
});

const RatingScalesSchema = z.object({
  version: num,
  /** Set while the grids must be reviewed (former grids unreadable: Maintafox grids in place). */
  review: z.string().nullable().optional(),
  severity: z.array(RatingLevelSchema),
  occurrence: z.array(RatingLevelSchema),
  detection: z.array(RatingLevelSchema),
  matrix: z.object({
    classes: num,
    zones: z.array(z.object({ min_product: num, zone: z.string() })),
  }),
});

export type RatingLevel = z.infer<typeof RatingLevelSchema>;
export type RatingScales = z.infer<typeof RatingScalesSchema>;

export async function getReliabilityRatingScales(): Promise<RatingScales> {
  return RatingScalesSchema.parse(await invoke<unknown>("get_reliability_rating_scales"));
}

export async function saveReliabilityRatingScales(scales: RatingScales): Promise<RatingScales> {
  return RatingScalesSchema.parse(
    await invoke<unknown>("save_reliability_rating_scales", { scales }),
  );
}

// ── FMECA (step 3) ─────────────────────────────────────────────────────────────────────────

const RefOptionSchema = z.object({ id: num, code: z.string(), label: z.string() });

const OccurrenceProposalSchema = z.object({
  source: z.string(),
  events_per_year: num,
  score: num,
  failures: num,
  equipment_years: num,
  mean_life_hours: optNum,
  hours_per_equipment_year: optNum,
});

const ModeProposalSchema = z.object({
  failure_mode_id: num,
  code: z.string(),
  label: z.string(),
  failures_in_period: num,
  failures_on_class: num,
  occurrence: OccurrenceProposalSchema,
  mechanism: RefOptionSchema.nullable(),
  cause: RefOptionSchema.nullable(),
});

const FmecaRowSchema = z.object({
  item_id: num,
  row_version: num,
  component_label: optStr,
  failure_mode_id: optNum,
  mode_code: optStr,
  mode_label: optStr,
  functional_failure: z.string(),
  failure_effect: z.string(),
  failure_mechanism_id: optNum,
  mechanism_label: optStr,
  failure_cause_id: optNum,
  cause_label: optStr,
  severity: num,
  occurrence: num,
  detectability: num,
  rpn: num,
  current_control: z.string(),
  recommended_action: z.string(),
  occurrence_source: optStr,
  occurrence_events_per_year: optNum,
  occurrence_proposal: OccurrenceProposalSchema.nullable(),
  severity_class: num,
  occurrence_class: num,
  zone: z.string(),
  rcm_decision_id: optNum,
  rcm_tactic: optStr,
  decision_id: optNum,
  decision_status: optStr,
  /** Ratings nobody chose (former root-cause placeholder): listed, not counted until saved. */
  review_required: z.boolean(),
});

const FmecaWorksheetSchema = z.object({
  study_id: num,
  analysis_id: optNum,
  rows: z.array(FmecaRowSchema),
  proposals: z.array(ModeProposalSchema),
  scales: RatingScalesSchema,
  matrix: z.array(
    z.object({ severity_class: num, occurrence_class: num, count: num, zone: z.string() }),
  ),
  rpn_threshold: num,
  equipment_years: num,
  class_names: z.array(z.string()),
  modes: z.array(RefOptionSchema),
  mechanisms: z.array(RefOptionSchema),
  causes: z.array(RefOptionSchema),
  editable: z.boolean(),
  rows_to_review: num,
  /** What the worksheet means (`fmeca::interpret_fmeca`). */
  interpretation: z
    .object({
      rows_rated: num,
      rows_at_or_above_threshold: num,
      rows_unacceptable: num,
      priority_rows_untreated: num,
      top_mode_code: optStr,
      top_mode_label: optStr,
      top_rpn: optNum,
      /** `no_rows` | `priority_rows` | `below_threshold`. */
      verdict: z.string(),
    })
    .optional(),
});

export type RefOption = z.infer<typeof RefOptionSchema>;
export type OccurrenceProposal = z.infer<typeof OccurrenceProposalSchema>;
export type ModeProposal = z.infer<typeof ModeProposalSchema>;
export type FmecaRow = z.infer<typeof FmecaRowSchema>;
export type FmecaWorksheet = z.infer<typeof FmecaWorksheetSchema>;

export async function getReliabilityStudyFmeca(studyId: number): Promise<FmecaWorksheet> {
  return FmecaWorksheetSchema.parse(
    await invoke<unknown>("get_reliability_study_fmeca", { studyId }),
  );
}

export interface SaveFmecaItemInput {
  study_id: number;
  item_id?: number | null;
  expected_row_version?: number | null;
  failure_mode_id: number;
  component_label?: string | null;
  functional_failure?: string | null;
  failure_effect?: string | null;
  failure_mechanism_id?: number | null;
  failure_cause_id?: number | null;
  severity: number;
  occurrence: number;
  detectability: number;
  current_control?: string | null;
  recommended_action?: string | null;
  occurrence_source: "weibull" | "history" | "analyst";
  occurrence_events_per_year?: number | null;
  /** Root-cause diagram cause a new row comes from (traceability; ignored on update). */
  source_ram_ishikawa_diagram_id?: number | null;
  source_ishikawa_flow_node_id?: string | null;
}

export async function saveReliabilityStudyFmecaItem(
  input: SaveFmecaItemInput,
): Promise<FmecaWorksheet> {
  return FmecaWorksheetSchema.parse(
    await invoke<unknown>("save_reliability_study_fmeca_item", { input }),
  );
}

export async function deleteReliabilityStudyFmecaItem(
  studyId: number,
  itemId: number,
): Promise<FmecaWorksheet> {
  return FmecaWorksheetSchema.parse(
    await invoke<unknown>("delete_reliability_study_fmeca_item", { studyId, itemId }),
  );
}

// ── RCM (step 4) ───────────────────────────────────────────────────────────────────────────

const RcmAnswersSchema = z.object({
  failure_evident: z.boolean(),
  safety_or_environmental: z.boolean(),
  operational_impact: z.boolean(),
  multiple_failure_affects_safety: z.boolean(),
  on_condition_feasible: z.boolean(),
  scheduled_restoration_feasible: z.boolean(),
  scheduled_discard_feasible: z.boolean(),
  failure_finding_feasible: z.boolean(),
  combination_feasible: z.boolean(),
  weibull_beta: optNum,
});

export type StudyRcmAnswers = z.infer<typeof RcmAnswersSchema>;
export type RcmQuestion = Exclude<keyof StudyRcmAnswers, "weibull_beta">;

const RcmRowSchema = z.object({
  item_id: num,
  component_label: optStr,
  mode_code: optStr,
  mode_label: optStr,
  functional_failure: z.string(),
  severity: num,
  occurrence: num,
  detectability: num,
  rpn: num,
  answers: RcmAnswersSchema,
  prefilled: RcmAnswersSchema,
  bases: z.array(
    z.object({
      question: z.string(),
      basis: z.string(),
      score: optNum,
      value: optNum,
      /** With `tolerable_risk_analyst`: the data basis the analyst weighs (may be `pf_unknown`). */
      evidence: z.string().optional(),
    }),
  ),
  recommendation: z.object({
    consequence_category: z.string(),
    recommended_tactic: z.string(),
    redesign_compulsory: z.boolean(),
    path: z.array(z.string()),
    /** `tolerable_risk` | `cost_effective` (SAE JA1011 §5.7): what makes a task worth doing. */
    worth_doing_criterion: z.string(),
  }),
  saved: z
    .object({
      decision_id: num,
      row_version: num,
      selected_tactic: z.string(),
      recommended_tactic: optStr,
      justification: z.string(),
      path: z.array(z.string()),
    })
    .nullable(),
  pf_interval_hours: optNum,
  inspection_interval_hours: optNum,
  replacement_interval_hours: optNum,
  beta: optNum,
  pattern: optStr,
  decision_id: optNum,
  decision_status: optStr,
});

const RcmWorksheetSchema = z.object({
  study_id: num,
  rcm_study_id: optNum,
  rows: z.array(RcmRowSchema),
  editable: z.boolean(),
  time_basis: z.string(),
  /** FMECA rows still to review: not offered for an RCM decision. */
  rows_to_review: num,
  /** The plant's critical RPN: a row at or above it is never run to failure (L2-15). */
  rpn_threshold: num,
  /** Set while the plant's FMECA grids must be reviewed (Maintafox grids standing in). */
  grids_review: z.string().nullable().optional(),
});

export type RcmRow = z.infer<typeof RcmRowSchema>;
export type RcmWorksheet = z.infer<typeof RcmWorksheetSchema>;

export async function getReliabilityStudyRcm(studyId: number): Promise<RcmWorksheet> {
  return RcmWorksheetSchema.parse(await invoke<unknown>("get_reliability_study_rcm", { studyId }));
}

export async function previewStudyRcm(
  answers: StudyRcmAnswers,
): Promise<z.infer<typeof RcmRowSchema.shape.recommendation>> {
  const raw = await invoke<unknown>("preview_rcm_recommendation", { answers });
  return RcmRowSchema.shape.recommendation.parse(raw);
}

export async function saveReliabilityStudyRcmDecision(input: {
  study_id: number;
  fmeca_item_id: number;
  answers: StudyRcmAnswers;
  selected_tactic?: string | null;
  justification?: string | null;
  pf_interval_hours?: number | null;
}): Promise<RcmWorksheet> {
  return RcmWorksheetSchema.parse(
    await invoke<unknown>("save_reliability_study_rcm_decision", { input }),
  );
}

// ── System model (step 5) ──────────────────────────────────────────────────────────────────

export type LifeSource =
  | { kind: "study_fit" }
  | { kind: "equipment_history"; equipment_id: number }
  | { kind: "weibull"; beta: number; eta: number }
  | { kind: "exponential"; mtbf_hours: number }
  | { kind: "reliability"; value: number }
  | { kind: "probability"; value: number }
  | { kind: "rate"; per_hour: number };

const LifeSourceSchema: z.ZodType<LifeSource> = z.union([
  z.object({ kind: z.literal("study_fit") }),
  z.object({ kind: z.literal("equipment_history"), equipment_id: num }),
  z.object({ kind: z.literal("weibull"), beta: num, eta: num }),
  z.object({ kind: z.literal("exponential"), mtbf_hours: num }),
  z.object({ kind: z.literal("reliability"), value: num }),
  z.object({ kind: z.literal("probability"), value: num }),
  z.object({ kind: z.literal("rate"), per_hour: num }),
]);

export interface RbdNode {
  id: string;
  label: string;
  node_type: "block" | "series" | "parallel";
  children: string[];
  k: number | null;
  source: LifeSource | null;
  group: string | null;
  mttr_hours: number | null;
}

export interface RbdSpec {
  root_id: string;
  nodes: RbdNode[];
}

export const FT_GATE_TYPES = ["or", "and", "vote", "inhibit"] as const;
export type FtGateType = (typeof FT_GATE_TYPES)[number];

export interface FtNode {
  id: string;
  label: string;
  node_type: "basic" | FtGateType;
  /** Inputs of a gate; an inhibit gate has two: the input event, then the condition. */
  inputs: string[];
  source: LifeSource | null;
  /** Vote gate (k-out-of-n): number of failed inputs that fail the gate. */
  k?: number | null | undefined;
}

export const FT_CCF_MODELS = ["beta_factor", "mgl"] as const;
export type FtCcfModel = (typeof FT_CCF_MODELS)[number];

/** Basic events of identical components failed together by a common cause (β-factor or MGL). */
export interface FtCcfGroup {
  id: string;
  label: string;
  model: FtCcfModel;
  members: string[];
  beta: number | null;
  /** MGL, groups of 3 or 4 members. */
  gamma: number | null;
  /** MGL, groups of 4 members. */
  delta: number | null;
}

export interface FtSpec {
  top_id: string;
  nodes: FtNode[];
  ccf_groups?: FtCcfGroup[] | undefined;
}

const RbdNodeSchema: z.ZodType<RbdNode> = z.object({
  id: z.string(),
  label: z.string(),
  node_type: z.enum(["block", "series", "parallel"]),
  children: z.array(z.string()),
  k: optNum,
  source: LifeSourceSchema.nullable(),
  group: optStr,
  mttr_hours: optNum,
});

const FtNodeSchema: z.ZodType<FtNode> = z.object({
  id: z.string(),
  label: z.string(),
  node_type: z.enum(["basic", ...FT_GATE_TYPES]),
  inputs: z.array(z.string()),
  source: LifeSourceSchema.nullable(),
  k: optNum.optional(),
});

const FtCcfGroupSchema: z.ZodType<FtCcfGroup> = z.object({
  id: z.string(),
  label: z.string(),
  model: z.enum(FT_CCF_MODELS),
  members: z.array(z.string()),
  beta: num.nullable(),
  gamma: num.nullable(),
  delta: num.nullable(),
});

const SourceBasisSchema = z.object({
  kind: z.string(),
  beta: optNum,
  eta: optNum,
  mtbf_hours: optNum,
  failures: optNum,
  hours: optNum,
  asset_code: optStr,
});

const IssueSchema = z.object({ node_id: z.string(), code: z.string() });

const EquipmentLifeSchema = z.object({
  equipment_id: num,
  asset_code: z.string(),
  asset_name: z.string(),
  failures: num,
  /** Failures counted in the MTBF: `failures` less the one that started the clock. */
  mtbf_failures: num,
  hours: num,
  mtbf_hours: optNum,
  /** Observed under 90 days: no MTBF, MTTR or down time. */
  observed_too_short: z.boolean(),
  mttr_hours: optNum,
  /** Mean down time: failure → return to service, waiting included (IEC 61703). */
  mean_down_time_hours: optNum.optional(),
  /** Calendar hours (no operating-hours data): mean up time = MTBF − mean down time. */
  calendar_basis: z.boolean().optional(),
});

// ── Availability models (Markov, Petri) ─────────────────────────────────────────────────────

const SpreadSchema = z.object({ mean: num, p05: num, p50: num, p95: num });

const MarkovResultSchema = z.object({
  states: z.array(
    z.object({ id: z.string(), label: z.string(), up: z.boolean(), probability: num }),
  ),
  availability: num,
  failures_per_year: num,
  mean_up_time_hours: optNum,
  mean_down_time_hours: optNum,
});

const MarkovChainSchema = z.object({
  states: z.array(z.object({ id: z.string(), label: z.string(), up: z.boolean() })),
  transitions: z.array(z.object({ from: z.string(), to: z.string(), rate_per_hour: num })),
});

const ArchitectureSchema = z.object({
  mode: z.enum(["active", "standby"]),
  units: num,
  required: num,
  crews: num,
  start_failure: num,
  common_cause_beta: num,
});

export const MARKOV_TEMPLATES = [
  "single",
  "active_1oo2",
  "standby",
  "two_of_three",
  "custom",
] as const;
export type MarkovTemplate = (typeof MARKOV_TEMPLATES)[number];

const MarkovModelSpecSchema = z.object({
  template: z.enum(MARKOV_TEMPLATES),
  architecture: ArchitectureSchema.nullable().optional(),
  times: z.object({ mean_up_hours: num, mean_down_hours: num }).nullable().optional(),
  custom: MarkovChainSchema.nullable().optional(),
  source_equipment_id: optNum.optional(),
  /** Layout of the Markov workspace (opaque here; `workspace/markov-doc.ts` reads it). */
  workspace: z.unknown().nullable().optional(),
});

const MarkovModelResultSchema = z.object({
  chain: MarkovChainSchema,
  solution: MarkovResultSchema,
  unavailability_hours_per_year: num,
});

const UnitLifeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("exponential"), mean_up_hours: num }),
  z.object({ kind: z.literal("weibull"), beta: num, eta: num }),
]);

const PetriModelSpecSchema = z.object({
  architecture: ArchitectureSchema,
  life: UnitLifeSchema,
  mean_down_hours: num,
  mission_hours: num,
  trials: num,
  seed: num,
  life_from_study_fit: z.boolean().optional(),
  source_equipment_id: optNum.optional(),
  /** Layout of the workspace (positions, result blocks, notes), opaque to the simulation. */
  workspace: z.unknown().nullable().optional(),
});

const PetriResultSchema = z.object({
  trials: num,
  seed: num,
  mission_hours: num,
  availability: SpreadSchema,
  system_failures: SpreadSchema,
  downtime_hours: SpreadSchema,
  failures_per_year: num,
  mean_down_time_hours: optNum,
  mission_reliability: num,
  crew_occupancy: num,
  waiting_share: num,
  unit_failures: num,
  failed_starts: num,
  markov_reference: z.object({ availability: num, failures_per_year: num }).nullable(),
});

/** Values the inputs of a saved model came from, copied when it was saved. */
const CapturedSourceSchema = z.object({
  captured_at: z.string(),
  period_start: z.string(),
  period_end: z.string(),
  equipment_id: optNum.optional(),
  asset_code: optStr.optional(),
  asset_name: optStr.optional(),
  failures: optNum.optional(),
  hours: optNum.optional(),
  mtbf_hours: optNum.optional(),
  mean_down_time_hours: optNum.optional(),
  calendar_basis: z.boolean().nullable().optional(),
  fit: z.tuple([num, num]).nullable().optional(),
});

const savedModelFields = {
  model_id: num,
  row_version: num,
  title: z.string(),
  source: CapturedSourceSchema,
  saved_at: z.string(),
};
const SavedMarkovModelSchema = z.object({
  ...savedModelFields,
  spec: MarkovModelSpecSchema,
  result: MarkovModelResultSchema,
});
const SavedPetriModelSchema = z.object({
  ...savedModelFields,
  spec: PetriModelSpecSchema,
  result: PetriResultSchema,
});

export type Architecture = z.infer<typeof ArchitectureSchema>;
export type MarkovChain = z.infer<typeof MarkovChainSchema>;
export type MarkovModelSpec = z.infer<typeof MarkovModelSpecSchema>;
export type MarkovModelResult = z.infer<typeof MarkovModelResultSchema>;
export type UnitLife = z.infer<typeof UnitLifeSchema>;
export type PetriModelSpec = z.infer<typeof PetriModelSpecSchema>;
export type PetriResult = z.infer<typeof PetriResultSchema>;
export type CapturedSource = z.infer<typeof CapturedSourceSchema>;

// ── Safety instrumented function (SIL, `src-tauri/src/reliability/sil.rs`) ──────────────────

export const SIF_DEMAND_MODES = ["low", "high"] as const;
export const SIF_ROUTES = ["route1h", "route2h"] as const;
export const SIF_ELEMENT_TYPES = ["type_a", "type_b"] as const;

const SifSubsystemInputSchema = z.object({
  name: z.string(),
  voting_m: num,
  channels_n: num,
  lambda_d_per_hour: num,
  diagnostic_coverage: num,
  lambda_s_per_hour: optNum.optional(),
  beta: num,
  beta_d: num,
  proof_test_interval_hours: num,
  first_test_hours: z.array(num).nullable().optional(),
  proof_test_coverage: num,
  test_duration_hours: num,
  available_during_test: z.boolean(),
  mrt_hours: num,
  mttr_hours: num,
  element_type: z.enum(SIF_ELEMENT_TYPES).nullable().optional(),
  systematic_capability: optNum.optional(),
});

const SifInputSchema = z.object({
  demand_mode: z.enum(SIF_DEMAND_MODES),
  mission_time_hours: num,
  route: z.enum(SIF_ROUTES),
  route_2h_data_confirmed: z.boolean(),
  target_sil: optNum.optional(),
  subsystems: z.array(SifSubsystemInputSchema),
});

const IecSimplifiedSchema = z.object({ pfd_avg: num, pfh: num });

const SifResultSchema = z.object({
  demand_mode: z.enum(SIF_DEMAND_MODES),
  mission_time_hours: num,
  pfd_avg: num,
  pfd_max: num,
  pfh: num,
  risk_reduction_factor: optNum,
  iec_simplified: IecSimplifiedSchema.nullable(),
  probability_sil: num,
  architecture_sil: optNum,
  systematic_capability: optNum,
  achieved_sil: optNum,
  target_sil: optNum,
  meets_target: z.boolean().nullable(),
  subsystems: z.array(
    z.object({
      name: z.string(),
      voting_m: num,
      channels_n: num,
      hardware_fault_tolerance: num,
      pfd_avg: num,
      pfd_max: num,
      pfh: num,
      contribution: num,
      safe_failure_fraction: optNum,
      architecture_sil: optNum,
      iec_simplified: IecSimplifiedSchema.nullable(),
      iec_not_applicable: optStr,
      notes: z.array(z.string()),
    }),
  ),
  curve: z.array(z.object({ t_hours: num, pfd: num })),
  notes: z.array(z.string()),
});

/** The SIF saved with a study: its inputs and the result computed when it was saved. */
const SavedSifSchema = z.object({
  input: SifInputSchema,
  result: SifResultSchema,
  saved_at: z.string(),
  /** Layout of the workspace (positions, cards, notes), opaque to the calculation. */
  workspace: z.unknown().nullable().optional(),
});

export type SifDemandMode = (typeof SIF_DEMAND_MODES)[number];
export type SifRoute = (typeof SIF_ROUTES)[number];
export type SifElementType = (typeof SIF_ELEMENT_TYPES)[number];
export type SifSubsystemInput = z.infer<typeof SifSubsystemInputSchema>;
export type SifInput = z.infer<typeof SifInputSchema>;
export type SifResult = z.infer<typeof SifResultSchema>;
export type SavedSif = z.infer<typeof SavedSifSchema>;

const SystemModelSchema = z.object({
  study_id: num,
  mission_hours: optNum,
  time_basis: z.string(),
  fit: z.tuple([num, num]).nullable(),
  /** Confidence bounds of the fitted β. */
  fit_beta_ci: z.tuple([num, num]).nullable().optional(),
  study_mttr_hours: optNum,
  equipment: z.array(EquipmentLifeSchema),
  rbd: z
    .object({
      model_id: num,
      row_version: num,
      title: z.string(),
      spec: z.object({ root_id: z.string(), nodes: z.array(RbdNodeSchema) }),
      /** Diagram of the modelling workspace (opaque here; `workspace/rbd-doc.ts` reads it). */
      workspace: z.unknown().nullable().optional(),
      /** Saved incomplete: kept for its layout, not evaluable. */
      draft: z.boolean().optional(),
    })
    .nullable(),
  fta: z
    .object({
      model_id: num,
      row_version: num,
      title: z.string(),
      spec: z.object({
        top_id: z.string(),
        nodes: z.array(FtNodeSchema),
        ccf_groups: z.array(FtCcfGroupSchema).optional(),
      }),
      /** Layout of the fault-tree workspace (opaque here; `workspace/ft-doc.ts` reads it). */
      workspace: z.unknown().nullable().optional(),
    })
    .nullable(),
  /** Markov availability model saved with the study, with its stored result. */
  markov: SavedMarkovModelSchema.nullable().optional(),
  /** Redundancy simulation (Petri net) saved with the study, with its stored result. */
  petri: SavedPetriModelSchema.nullable().optional(),
  /** Safety instrumented function saved with the study (SIL tab), with its stored result. */
  sif: SavedSifSchema.nullable().optional(),
  editable: z.boolean(),
});

const RbdResultSchema = z.object({
  mission_hours: num,
  system_reliability: optNum,
  nodes: z.array(
    z.object({
      id: z.string(),
      label: z.string(),
      node_type: z.string(),
      reliability: num,
      birnbaum: optNum,
      criticality: optNum,
      /** The block's failure alone fails the system. */
      single_point: z.boolean().nullable().optional(),
      basis: SourceBasisSchema.nullable(),
    }),
  ),
  groups: z.array(z.object({ group: z.string(), share: num })),
  issues: z.array(IssueSchema),
  /** Weakest block and single points of failure (`system_model::interpret_rbd`). */
  interpretation: z
    .object({
      weakest_block_label: optStr,
      weakest_block_criticality: optNum,
      single_point_labels: z.array(z.string()),
      mission_unreliability: num,
    })
    .nullable()
    .optional(),
});

const FtResultSchema = z.object({
  mission_hours: num,
  top_probability: optNum,
  probability_method: optStr,
  cut_sets: z.array(
    z.object({ event_ids: z.array(z.string()), labels: z.array(z.string()), probability: num }),
  ),
  events: z.array(
    z.object({
      id: z.string(),
      label: z.string(),
      probability: num,
      /** Member of a common-cause group: its independent failure, which the measures are about. */
      independent_probability: optNum.optional(),
      /** Common-cause event: the group it belongs to. */
      common_cause_group: optStr.optional(),
      birnbaum: num,
      fussell_vesely: num,
      risk_achievement_worth: num,
      basis: SourceBasisSchema.nullable(),
    }),
  ),
  issues: z.array(IssueSchema),
  /** Dominant cut set and top contributor (`system_model::interpret_ft`). */
  interpretation: z
    .object({
      dominant_cut_set_labels: z.array(z.string()),
      dominant_cut_set_share: optNum,
      single_event_cut_sets: num,
      top_contributor_label: optStr,
      top_contributor_fussell_vesely: optNum,
    })
    .nullable()
    .optional(),
});

export type EquipmentLife = z.infer<typeof EquipmentLifeSchema>;
export type SystemModel = z.infer<typeof SystemModelSchema>;
export type RbdResult = z.infer<typeof RbdResultSchema>;
export type FtResult = z.infer<typeof FtResultSchema>;
export type ModelIssue = z.infer<typeof IssueSchema>;

export async function getReliabilityStudySystemModel(studyId: number): Promise<SystemModel> {
  return SystemModelSchema.parse(
    await invoke<unknown>("get_reliability_study_system_model", { studyId }),
  );
}

export async function evaluateReliabilityStudyRbd(input: {
  study_id: number;
  mission_hours: number;
  spec: RbdSpec;
}): Promise<RbdResult> {
  return RbdResultSchema.parse(await invoke<unknown>("evaluate_reliability_study_rbd", { input }));
}

export async function evaluateReliabilityStudyFaultTree(input: {
  study_id: number;
  mission_hours: number;
  spec: FtSpec;
}): Promise<FtResult> {
  return FtResultSchema.parse(
    await invoke<unknown>("evaluate_reliability_study_fault_tree", { input }),
  );
}

export async function saveReliabilityStudySystemModel(input: {
  study_id: number;
  mission_hours: number;
  rbd?: RbdSpec | null;
  fta?: FtSpec | null;
  /** Diagram of the modelling workspace, stored with the RBD. */
  workspace?: unknown;
  /** Layout of the fault-tree workspace, stored with the fault tree; kept when not sent. */
  fta_workspace?: unknown;
  /** Keep an incomplete RBD (blocks without a value yet) as a draft. */
  draft?: boolean;
}): Promise<SystemModel> {
  return SystemModelSchema.parse(
    await invoke<unknown>("save_reliability_study_system_model", { input }),
  );
}

// ── Advanced tools ─────────────────────────────────────────────────────────────────────────

export interface MarkovInput {
  states: { id: string; label: string; up: boolean }[];
  transitions: { from: string; to: string; rate_per_hour: number }[];
}

export type MarkovResult = z.infer<typeof MarkovResultSchema>;

export async function evaluateReliabilityMarkov(input: MarkovInput): Promise<MarkovResult> {
  return MarkovResultSchema.parse(await invoke<unknown>("evaluate_reliability_markov", { input }));
}

export interface EventTreeInput {
  initiating_event: string;
  frequency_per_year: number;
  barriers: { label: string; failure_probability: number }[];
  consequences: (string | null)[];
}

const EventTreeResultSchema = z.object({
  sequences: z.array(
    z.object({
      index: num,
      failed: z.array(z.boolean()),
      consequence: optStr,
      probability: num,
      frequency_per_year: num,
    }),
  ),
  total_frequency_per_year: num,
});

export type EventTreeResult = z.infer<typeof EventTreeResultSchema>;

export async function evaluateReliabilityEventTree(
  input: EventTreeInput,
): Promise<EventTreeResult> {
  return EventTreeResultSchema.parse(
    await invoke<unknown>("evaluate_reliability_event_tree", { input }),
  );
}

const SimulationResultSchema = z.object({
  trials: num,
  seed: num,
  mission_hours: num,
  availability: SpreadSchema,
  system_failures: SpreadSchema,
  downtime_hours: SpreadSchema,
  cost: SpreadSchema.nullable(),
  mission_reliability: num,
  blocks: z.array(
    z.object({
      id: z.string(),
      label: z.string(),
      beta: num,
      eta: num,
      mttr_hours: num,
      mttr_source: z.string(),
      mean_failures: num,
    }),
  ),
  issues: z.array(IssueSchema),
});

export type SimulationResult = z.infer<typeof SimulationResultSchema>;

export async function simulateReliabilityStudySystem(input: {
  study_id: number;
  mission_hours: number;
  trials: number;
  seed?: number | null;
  spec: RbdSpec;
  downtime_cost_per_hour?: number | null;
  repair_cost?: number | null;
}): Promise<SimulationResult> {
  return SimulationResultSchema.parse(
    await invoke<unknown>("simulate_reliability_study_system", { input }),
  );
}

/** Markov availability model of an architecture (or a typed chain); nothing is written. */
export async function evaluateAvailabilityMarkov(
  input: MarkovModelSpec,
): Promise<MarkovModelResult> {
  return MarkovModelResultSchema.parse(
    await invoke<unknown>("evaluate_reliability_availability_markov", { input }),
  );
}

/** Redundancy simulation (stochastic Petri net); nothing is written. */
export async function simulateRedundancy(input: PetriModelSpec): Promise<PetriResult> {
  return PetriResultSchema.parse(
    await invoke<unknown>("simulate_reliability_redundancy", { input }),
  );
}

/** Saves the Markov and / or Petri model with the study, or takes one off it. */
export async function saveStudyAvailabilityModels(input: {
  study_id: number;
  markov?: MarkovModelSpec | null;
  petri?: PetriModelSpec | null;
  clear_markov?: boolean;
  clear_petri?: boolean;
}): Promise<SystemModel> {
  return SystemModelSchema.parse(
    await invoke<unknown>("save_reliability_study_availability_models", { input }),
  );
}

/** PFDavg / PFH and SIL of a safety instrumented function; nothing is written. */
export async function computeSif(input: SifInput): Promise<SifResult> {
  return SifResultSchema.parse(await invoke<unknown>("compute_reliability_sif", { input }));
}

/** Computes the SIF and saves it with the study, or takes it off (`sif: null`). */
export async function saveStudySif(input: {
  study_id: number;
  sif: SifInput | null;
  /** Layout of the workspace; absent: the stored one is kept. */
  workspace?: unknown;
}): Promise<SystemModel> {
  return SystemModelSchema.parse(await invoke<unknown>("save_reliability_study_sif", { input }));
}

// ── Data quality ───────────────────────────────────────────────────────────────────────────

const DataQualitySchema = z.object({
  period_start: z.string(),
  period_end: z.string(),
  coding_gaps: z.array(
    z.object({
      work_order_id: num,
      work_order_code: z.string(),
      equipment_id: optNum,
      asset_code: optStr,
      closed_at: optStr,
      gap: z.string(),
    }),
  ),
  no_operating_hours: z.array(
    z.object({ equipment_id: num, asset_code: z.string(), asset_name: z.string(), failures: num }),
  ),
  review_issues: z.array(
    z.object({
      equipment_id: num,
      asset_code: z.string(),
      asset_name: z.string(),
      issue_code: z.string(),
      severity: z.string(),
    }),
  ),
  /** Same completeness predicate and filters as the RAMS home card. */
  records: num,
  records_complete: num,
  records_missing_mode: num,
  records_missing_cause: num,
  records_missing_mechanism: num,
  org_nodes: z.array(z.object({ id: num, label: z.string(), depth: num })),
  equipment_classes: z.array(z.object({ id: num, label: z.string(), depth: num })),
  /** A list stopped at its maximum: more exist than are listed. */
  coding_gaps_truncated: z.boolean(),
  no_operating_hours_truncated: z.boolean(),
  review_issues_truncated: z.boolean(),
});

export type DataQualityView = z.infer<typeof DataQualitySchema>;

/** Period and filters of the quality page — the same as the RAMS home page's. */
export interface DataQualityFilter {
  period_start: string;
  period_end: string;
  org_node_id?: number | null;
  equipment_class_id?: number | null;
}

export async function getReliabilityDataQuality(
  filter: DataQualityFilter,
): Promise<DataQualityView> {
  return DataQualitySchema.parse(await invoke<unknown>("get_reliability_data_quality", { filter }));
}
