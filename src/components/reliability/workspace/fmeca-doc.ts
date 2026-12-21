/**
 * The cards of the FMECA canvas and where they sit at first: the worksheet is the large card at the
 * top left, the key figures and the criticality matrix in a column on its right, and the RPN
 * ranking across the whole width under them. Sizes are in grid cells; the whole layout is
 * 49 × 44 cells, which the canvas fits to the window when the tab opens.
 *
 * Also the pure helpers of the worksheet: the figures of the summary card, the ranking and the
 * form drafts (shared with the Ishikawa tab, which turns a diagram cause into a row).
 */
import type { FmecaDraft } from "@/components/reliability/study/FmecaItemDialog";
import type { FmecaRow, FmecaWorksheet, ModeProposal } from "@/services/reliability-model-service";

import { type DocCardSpec, defaultDocLayout } from "./doc-layout";
import type { GraphLayout, WidgetSpecs } from "./graph-layout";
import { GRID } from "./rbd-doc";

export type FmecaWidgetKind = "summary" | "matrix" | "pareto" | "worksheet";
export const FMECA_WIDGET_KINDS: readonly FmecaWidgetKind[] = [
  "worksheet",
  "summary",
  "matrix",
  "pareto",
];

export const FMECA_WIDGETS: WidgetSpecs<FmecaWidgetKind> = {
  summary: { min: { w: 12 * GRID, h: 8 * GRID }, size: { w: 15 * GRID, h: 15 * GRID } },
  matrix: { min: { w: 14 * GRID, h: 10 * GRID }, size: { w: 15 * GRID, h: 18 * GRID } },
  pareto: { min: { w: 16 * GRID, h: 6 * GRID }, size: { w: 49 * GRID, h: 13 * GRID } },
  worksheet: { min: { w: 20 * GRID, h: 10 * GRID }, size: { w: 33 * GRID, h: 34 * GRID } },
};

const DEFAULT_CARDS: readonly DocCardSpec<FmecaWidgetKind>[] = [
  { kind: "worksheet", col: 0, row: 0 },
  { kind: "summary", col: 34, row: 0 },
  { kind: "matrix", col: 34, row: 16 },
  { kind: "pareto", col: 0, row: 35 },
];

export type FmecaLayout = GraphLayout<FmecaWidgetKind>;

/** The layout an FMECA canvas opens with. */
export function defaultFmecaLayout(): FmecaLayout {
  return defaultDocLayout(FMECA_WIDGETS, DEFAULT_CARDS);
}

/** Zones of the criticality matrix, worst first. */
export const FMECA_ZONES = ["unacceptable", "reduce", "monitor", "acceptable"] as const;

/** What the summary card shows, worked out from the worksheet. */
export interface FmecaFacts {
  /** Rows of the worksheet, those still to review included. */
  rows: number;
  /** Rated rows (the ones the matrix and the ranking count). */
  rated: number;
  /** Rated rows at or above the plant RPN threshold. */
  critical: number;
  unacceptable: number;
  reduce: number;
  toReview: number;
  threshold: number;
}

export function fmecaFacts(ws: FmecaWorksheet): FmecaFacts {
  const rated = ws.rows.filter((r) => !r.review_required);
  return {
    rows: ws.rows.length,
    rated: rated.length,
    critical: rated.filter((r) => r.rpn >= ws.rpn_threshold).length,
    unacceptable: rated.filter((r) => r.zone === "unacceptable").length,
    reduce: rated.filter((r) => r.zone === "reduce").length,
    toReview: ws.rows_to_review,
    threshold: ws.rpn_threshold,
  };
}

/** The rated rows by decreasing RPN (ties keep the worksheet order). Rows to review are left out. */
export function rankByRpn(rows: readonly FmecaRow[]): FmecaRow[] {
  return rows
    .map((r, i) => ({ r, i }))
    .filter((x) => !x.r.review_required)
    .sort((a, b) => b.r.rpn - a.r.rpn || a.i - b.i)
    .map((x) => x.r);
}

/** An RCM or study decision relies on the row: it cannot be deleted. */
export function rowIsLinked(r: FmecaRow): boolean {
  return r.decision_id != null || r.rcm_decision_id != null;
}

/** The element and mode of a row on one line (ranking bars, inspector title). */
export function rowTitle(r: FmecaRow): string {
  return [r.component_label, r.mode_label].filter(Boolean).join(" · ") || "—";
}

/** Form of a mode observed on the equipment (occurrence proposed from the life data or history). */
export function draftFromProposal(p: ModeProposal): FmecaDraft {
  return {
    itemId: null,
    rowVersion: null,
    failureModeId: p.failure_mode_id,
    componentLabel: "",
    functionalFailure: "",
    effect: "",
    mechanismId: p.mechanism?.id ?? null,
    causeId: p.cause?.id ?? null,
    severity: null,
    occurrence: p.occurrence.score,
    detectability: null,
    currentControl: "",
    recommendedAction: "",
    occurrenceSource: p.occurrence.source as FmecaDraft["occurrenceSource"],
    occurrenceEventsPerYear: p.occurrence.events_per_year,
    proposal: p.occurrence,
    rootCause: null,
  };
}

/** Form to edit a row of the worksheet. */
export function draftFromRow(r: FmecaRow): FmecaDraft {
  return {
    itemId: r.item_id,
    rowVersion: r.row_version,
    failureModeId: r.failure_mode_id,
    componentLabel: r.component_label ?? "",
    functionalFailure: r.functional_failure,
    effect: r.failure_effect,
    mechanismId: r.failure_mechanism_id,
    causeId: r.failure_cause_id,
    severity: r.severity,
    occurrence: r.occurrence,
    detectability: r.detectability,
    currentControl: r.current_control,
    recommendedAction: r.recommended_action,
    occurrenceSource: (r.occurrence_source ?? "analyst") as FmecaDraft["occurrenceSource"],
    occurrenceEventsPerYear: r.occurrence_events_per_year,
    proposal: r.occurrence_proposal,
    rootCause: null,
  };
}

/** Empty row: nothing is rated until the analyst chooses (no default rating). */
export function blankDraft(rootCause: FmecaDraft["rootCause"] = null): FmecaDraft {
  return {
    itemId: null,
    rowVersion: null,
    failureModeId: null,
    componentLabel: "",
    functionalFailure: "",
    effect: "",
    mechanismId: null,
    causeId: null,
    severity: null,
    occurrence: null,
    detectability: null,
    currentControl: "",
    recommendedAction: "",
    occurrenceSource: "analyst",
    occurrenceEventsPerYear: null,
    proposal: null,
    rootCause,
  };
}
