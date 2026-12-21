/**
 * The cards of the data canvas and where they sit at first: the failure and suspension records are
 * the large card at the top left, the retained figures (with the way on to the next analysis) in a
 * column on its right, the data checks and the strip of the records over the study period under
 * them. Sizes are in grid cells; the whole layout is 49 × 35 cells, which the canvas fits to the
 * window when the tab opens.
 *
 * Also the pure helpers of the step: the record filters, the figures of the checks and the marks of
 * the timeline.
 */
import type { DataCheck, StudyRecord } from "@/services/reliability-study-service";

import { type DocCardSpec, defaultDocLayout } from "./doc-layout";
import type { GraphLayout, WidgetSpecs } from "./graph-layout";
import { GRID } from "./rbd-doc";

export type DataWidgetKind = "records" | "retained" | "checks" | "timeline";
export const DATA_WIDGET_KINDS: readonly DataWidgetKind[] = [
  "records",
  "retained",
  "checks",
  "timeline",
];

export const DATA_WIDGETS: WidgetSpecs<DataWidgetKind> = {
  records: { min: { w: 20 * GRID, h: 10 * GRID }, size: { w: 32 * GRID, h: 21 * GRID } },
  retained: { min: { w: 12 * GRID, h: 14 * GRID }, size: { w: 16 * GRID, h: 21 * GRID } },
  checks: { min: { w: 14 * GRID, h: 6 * GRID }, size: { w: 24 * GRID, h: 13 * GRID } },
  timeline: { min: { w: 16 * GRID, h: 8 * GRID }, size: { w: 24 * GRID, h: 13 * GRID } },
};

const DEFAULT_CARDS: readonly DocCardSpec<DataWidgetKind>[] = [
  { kind: "records", col: 0, row: 0 },
  { kind: "retained", col: 33, row: 0 },
  { kind: "checks", col: 0, row: 22 },
  { kind: "timeline", col: 25, row: 22 },
];

export type DataLayout = GraphLayout<DataWidgetKind>;

/** The layout a data canvas opens with. */
export function defaultDataLayout(): DataLayout {
  return defaultDocLayout(DATA_WIDGETS, DEFAULT_CARDS);
}

export const RECORD_FILTERS = ["all", "failure", "suspension", "excluded", "toCheck"] as const;
export type RecordFilter = (typeof RECORD_FILTERS)[number];

/** A flag other than "no known start" (which the age column already says) is a point to check. */
export const isToCheck = (r: StudyRecord): boolean => r.flags.some((f) => f !== "no_known_start");

/** The record belongs to the filter. */
export function matchesFilter(r: StudyRecord, f: RecordFilter): boolean {
  switch (f) {
    case "failure":
      return r.kind === "failure";
    case "suspension":
      return r.kind !== "failure";
    case "excluded":
      return !r.included;
    case "toCheck":
      return isToCheck(r);
    default:
      return true;
  }
}

export function filterRecords(records: readonly StudyRecord[], f: RecordFilter): StudyRecord[] {
  return records.filter((r) => matchesFilter(r, f));
}

/** The record the analyst reads it by: its work order, else its equipment. */
export const recordName = (r: StudyRecord): string => r.work_order_code ?? r.asset_code;

/** Checks that ask for something (the ones the page counts in the study header). */
export function checksToCorrect(checks: readonly DataCheck[]): number {
  return checks.filter((c) => c.severity === "warning").length;
}

/** How a record is drawn on the timeline: failures, suspensions, or left out of the analysis. */
export type MarkTone = "failure" | "suspension" | "excluded";

export const MARK_TONES: readonly MarkTone[] = ["failure", "suspension", "excluded"];

export function markToneOf(r: StudyRecord): MarkTone {
  if (!r.included) return "excluded";
  return r.kind === "failure" ? "failure" : "suspension";
}

export interface TimelineMark {
  key: string;
  /** Place on the study period, from 0 (start) to 1 (end). */
  x: number;
  tone: MarkTone;
  at: string;
  record: StudyRecord;
}

export interface TimelineLane {
  asset: string;
  marks: TimelineMark[];
}

/**
 * One lane per equipment, one mark per record at its date on the study period (a record outside
 * the period sits at the nearest end). Lanes by equipment code, marks by date.
 */
export function timelineLanes(
  records: readonly StudyRecord[],
  periodStart: string,
  periodEnd: string,
): TimelineLane[] {
  const t0 = Date.parse(periodStart);
  const t1 = Date.parse(periodEnd);
  const span = t1 - t0;
  const place = (iso: string): number => {
    const v = Date.parse(iso);
    if (!Number.isFinite(v) || !Number.isFinite(span) || span <= 0) return 0.5;
    return Math.min(1, Math.max(0, (v - t0) / span));
  };
  const lanes = new Map<string, TimelineMark[]>();
  for (const r of records) {
    const marks = lanes.get(r.asset_code) ?? [];
    marks.push({
      key: r.key,
      x: place(r.event_at),
      tone: markToneOf(r),
      at: r.event_at,
      record: r,
    });
    lanes.set(r.asset_code, marks);
  }
  return [...lanes.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([asset, marks]) => ({ asset, marks: marks.sort((a, b) => a.x - b.x) }));
}
