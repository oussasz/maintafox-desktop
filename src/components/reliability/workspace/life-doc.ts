/**
 * The cards of the life-data canvas and where they sit at first: the six figures across the top,
 * the Weibull plot, the survival curves and the reading in a row under them, then the cost-rate
 * curve and the strategy memo. Sizes are in grid cells; the whole layout is 53 × 44 cells, which
 * the canvas fits to the window when the tab opens.
 */
import { type DocCardSpec, defaultDocLayout } from "./doc-layout";
import type { GraphLayout, WidgetSpecs } from "./graph-layout";
import { GRID } from "./rbd-doc";

export type LifeWidgetKind = "kpis" | "weibull" | "reading" | "survival" | "costcurve" | "memo";
export const LIFE_WIDGET_KINDS: readonly LifeWidgetKind[] = [
  "kpis",
  "weibull",
  "survival",
  "reading",
  "costcurve",
  "memo",
];

export const LIFE_WIDGETS: WidgetSpecs<LifeWidgetKind> = {
  kpis: { min: { w: 20 * GRID, h: 6 * GRID }, size: { w: 53 * GRID, h: 7 * GRID } },
  weibull: { min: { w: 14 * GRID, h: 14 * GRID }, size: { w: 17 * GRID, h: 24 * GRID } },
  survival: { min: { w: 14 * GRID, h: 12 * GRID }, size: { w: 17 * GRID, h: 24 * GRID } },
  reading: { min: { w: 14 * GRID, h: 8 * GRID }, size: { w: 17 * GRID, h: 15 * GRID } },
  costcurve: { min: { w: 14 * GRID, h: 10 * GRID }, size: { w: 17 * GRID, h: 18 * GRID } },
  memo: { min: { w: 16 * GRID, h: 8 * GRID }, size: { w: 35 * GRID, h: 16 * GRID } },
};

const COLUMN = 18;

const DEFAULT_CARDS: readonly DocCardSpec<LifeWidgetKind>[] = [
  { kind: "kpis", col: 0, row: 0 },
  { kind: "weibull", col: 0, row: 8 },
  { kind: "survival", col: COLUMN, row: 8 },
  { kind: "reading", col: 2 * COLUMN, row: 8 },
  { kind: "costcurve", col: 2 * COLUMN, row: 24 },
  { kind: "memo", col: 0, row: 33 },
];

export type LifeLayout = GraphLayout<LifeWidgetKind>;

/** The layout a life-data canvas opens with. */
export function defaultLifeLayout(): LifeLayout {
  return defaultDocLayout(LIFE_WIDGETS, DEFAULT_CARDS);
}
