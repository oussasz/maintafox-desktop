/**
 * The cards of the RCM canvas and where they sit at first: the decision-logic questions of the
 * selected mode are the largest card (top left), the recommended task in a column on its right,
 * the key figures under it and how the decided modes spread over the tactics under the questions.
 * Sizes are in grid cells; the whole layout is 49 × 42 cells, which the canvas fits to the window
 * when the tab opens.
 *
 * Also the pure helpers of the step: the figures of the summary card, the tactic counts, the data
 * that suggest an answer to a question, and the constants of the decision logic.
 */
import { TASK_QUESTIONS } from "@/components/reliability/RamsLoopDialogs";
import type { RcmQuestion, RcmRow, RcmWorksheet } from "@/services/reliability-model-service";

import { type DocCardSpec, defaultDocLayout } from "./doc-layout";
import type { GraphLayout, WidgetSpecs } from "./graph-layout";
import { GRID } from "./rbd-doc";

export type RcmWidgetKind = "questions" | "recommendation" | "summary" | "tactics";
export const RCM_WIDGET_KINDS: readonly RcmWidgetKind[] = [
  "questions",
  "recommendation",
  "summary",
  "tactics",
];

export const RCM_WIDGETS: WidgetSpecs<RcmWidgetKind> = {
  questions: { min: { w: 20 * GRID, h: 14 * GRID }, size: { w: 27 * GRID, h: 32 * GRID } },
  recommendation: { min: { w: 16 * GRID, h: 14 * GRID }, size: { w: 21 * GRID, h: 25 * GRID } },
  summary: { min: { w: 14 * GRID, h: 8 * GRID }, size: { w: 21 * GRID, h: 15 * GRID } },
  tactics: { min: { w: 16 * GRID, h: 8 * GRID }, size: { w: 27 * GRID, h: 9 * GRID } },
};

const DEFAULT_CARDS: readonly DocCardSpec<RcmWidgetKind>[] = [
  { kind: "questions", col: 0, row: 0 },
  { kind: "recommendation", col: 28, row: 0 },
  { kind: "summary", col: 28, row: 26 },
  { kind: "tactics", col: 0, row: 33 },
];

export type RcmLayout = GraphLayout<RcmWidgetKind>;

/** The layout an RCM canvas opens with. */
export function defaultRcmLayout(): RcmLayout {
  return defaultDocLayout(RCM_WIDGETS, DEFAULT_CARDS);
}

/** The tactics a mode can be given, in the order they are offered and counted. */
export const RCM_TACTICS = [
  "condition_based",
  "time_based",
  "failure_finding",
  "run_to_failure",
  "redesign",
] as const;
export type RcmTactic = (typeof RCM_TACTICS)[number];

/** Questions whose "worth doing" follows the criterion: answered again when it changes. */
export const CRITERION_BOUND: ReadonlySet<RcmQuestion> = new Set<RcmQuestion>([
  ...(TASK_QUESTIONS as ReadonlySet<RcmQuestion>),
  "combination_feasible",
]);

/** Data bases that suggest Yes for a task (a known P-F interval, a clear wear-out). */
export const DATA_YES: ReadonlySet<string> = new Set(["pf_interval", "weibull_wear_out"]);

/** Answer suggested by the data (FMECA grids, life analysis, P-F interval); never pre-ticked. */
export const DATA_BASES: ReadonlySet<string> = new Set([
  "detection",
  "severity",
  "weibull_wear_out",
  "weibull_no_wear_out",
  "pf_interval",
]);

/** What the data say on one question: the basis, its figures and the answer they suggest. */
export interface QuestionData {
  key: string;
  score: number | null;
  value: number | null;
  yes: boolean;
}

/**
 * What the data say on a question, for the P-F interval as typed and the current criterion: the
 * data basis, its value, and the answer it suggests. A row judged on tolerable risk when it was
 * prepared keeps its data in `evidence`; the criterion may since have become cost-effectiveness.
 */
export function dataOf(row: RcmRow, q: RcmQuestion, pf: number | null): QuestionData | null {
  const b = row.bases.find((x) => x.question === q);
  if (q === "on_condition_feasible") {
    const known = pf != null && pf > 0;
    return { key: known ? "pf_interval" : "pf_unknown", score: null, value: pf, yes: known };
  }
  if (!b) return null;
  if (b.basis === "tolerable_risk_analyst" && b.evidence) {
    return {
      key: b.evidence,
      score: b.score ?? null,
      value: b.value ?? null,
      yes: DATA_YES.has(b.evidence),
    };
  }
  return {
    key: b.basis,
    score: b.score ?? null,
    value: b.value ?? null,
    yes: Boolean(row.prefilled[q]),
  };
}

/** The element of a mode, or its mode when the row names no element (list and bars). */
export function rcmRowLabel(r: RcmRow): string {
  return r.component_label || r.mode_label || "";
}

/** The element and the mode of a row on one line; empty when it has neither. */
export function rcmModeName(r: RcmRow): string {
  return [r.component_label, r.mode_label].filter((x) => x && x.trim()).join(" · ");
}

/** At or above the plant's critical RPN: never run to failure. */
export function isCritical(r: RcmRow, threshold: number): boolean {
  return r.rpn >= threshold;
}

/** What the summary card shows, worked out from the worksheet. */
export interface RcmFacts {
  modes: number;
  decided: number;
  undecided: number;
  critical: number;
  toReview: number;
  threshold: number;
}

export function rcmFacts(ws: RcmWorksheet): RcmFacts {
  const decided = ws.rows.filter((r) => r.saved != null).length;
  return {
    modes: ws.rows.length,
    decided,
    undecided: ws.rows.length - decided,
    critical: ws.rows.filter((r) => isCritical(r, ws.rpn_threshold)).length,
    toReview: ws.rows_to_review,
    threshold: ws.rpn_threshold,
  };
}

/** How many decided modes have each tactic, and the first of them (what a press on a bar selects). */
export interface TacticCount {
  tactic: string;
  count: number;
  firstItemId: number | null;
}

export function tacticCounts(rows: readonly RcmRow[]): TacticCount[] {
  return RCM_TACTICS.map((tactic) => {
    const of = rows.filter((r) => r.saved?.selected_tactic === tactic);
    return { tactic, count: of.length, firstItemId: of[0]?.item_id ?? null };
  });
}
