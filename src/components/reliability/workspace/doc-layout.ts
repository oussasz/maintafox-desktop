/**
 * Layout of a document study (life data, FMECA, RCM…) on its canvas: result cards and notes, no
 * nodes. Each card kind appears at most once, and its id is its kind, so the palette can put a
 * removed card back and the panel can say which card is selected. Pure functions on the shared
 * graph layout (`graph-layout`): the hook (`useDocLayout`) and the canvas call them.
 */
import {
  type GPoint,
  type GraphLayout,
  type WidgetSpecs,
  addText as addGraphText,
  addWidget as addGraphWidget,
  boundsOf,
  emptyGraphLayout,
  removeLayoutItems,
} from "./graph-layout";
import { GRID, snap } from "./rbd-doc";

export const DOC_LAYOUT_VERSION = 1;

/** One card of the default layout; position and size are in grid cells (the spec's size when absent). */
export interface DocCardSpec<K extends string> {
  kind: K;
  col: number;
  row: number;
  cols?: number;
  rows?: number;
}

/** The default layout: each card where its spec says, at its size (never below its minimum). */
export function defaultDocLayout<K extends string>(
  specs: WidgetSpecs<K>,
  cards: readonly DocCardSpec<K>[],
): GraphLayout<K> {
  const layout = emptyGraphLayout<K>(DOC_LAYOUT_VERSION);
  const seen = new Set<K>();
  for (const c of cards) {
    if (seen.has(c.kind)) continue;
    seen.add(c.kind);
    const spec = specs[c.kind];
    layout.widgets.push({
      id: c.kind,
      kind: c.kind,
      x: c.col * GRID,
      y: c.row * GRID,
      w: Math.max(spec.min.w, c.cols != null ? c.cols * GRID : spec.size.w),
      h: Math.max(spec.min.h, c.rows != null ? c.rows * GRID : spec.size.h),
    });
  }
  return layout;
}

/** The card of this kind is on the canvas. */
export function hasCard<K extends string>(layout: GraphLayout<K>, kind: K): boolean {
  return layout.widgets.some((w) => w.kind === kind);
}

/** Kinds of the cards on the canvas. */
export function cardKinds<K extends string>(layout: GraphLayout<K>): K[] {
  return layout.widgets.map((w) => w.kind);
}

/** Under everything on the canvas, at its left edge (the origin when the canvas is empty). */
export function freeSpotUnder<K extends string>(layout: GraphLayout<K>): GPoint {
  const b = boundsOf(layout, () => ({ w: 0, h: 0 }));
  return b ? { x: snap(b.x0), y: snap(b.y1 + GRID) } : { x: 0, y: 0 };
}

/**
 * Puts a card on the canvas, where the user clicked or under the others. A card already there is
 * not added a second time (the same layout comes back).
 */
export function addCard<K extends string>(
  layout: GraphLayout<K>,
  specs: WidgetSpecs<K>,
  kind: K,
  at?: GPoint,
): { layout: GraphLayout<K>; id: string } {
  if (hasCard(layout, kind)) return { layout, id: kind };
  const p = at ?? freeSpotUnder(layout);
  return addGraphWidget(layout, specs, kind, p.x, p.y, kind);
}

/** Takes the card of this kind off the canvas. */
export function removeCard<K extends string>(layout: GraphLayout<K>, kind: K): GraphLayout<K> {
  return removeLayoutItems(
    layout,
    layout.widgets.filter((w) => w.kind === kind).map((w) => w.id),
  );
}

/** A note on the canvas, where the user clicked. */
export function addNote<K extends string>(
  layout: GraphLayout<K>,
  at: GPoint,
  text: string,
  withId?: string,
): { layout: GraphLayout<K>; id: string } {
  return addGraphText(layout, at.x, at.y, text, withId);
}
