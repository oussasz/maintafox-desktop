/**
 * Layout and geometry shared by the graph workspaces (Markov chain, and the Petri net after it):
 * where each node sits, the result blocks and notes placed on the canvas, and the drawing of a
 * link between two nodes (clipped to the node outlines, bent when it would cross another node or
 * run against a link the other way). Pure functions: the canvas and the state hooks call them.
 * The stored layout holds positions only; the model itself stays what the engine computes from.
 */
import { GRID, newId, snap } from "./rbd-doc";

export interface GPoint {
  x: number;
  y: number;
}

export interface GWidget<K extends string = string> extends GPoint {
  id: string;
  kind: K;
  w: number;
  h: number;
}

export interface GText extends GPoint {
  id: string;
  text: string;
}

export interface GraphLayout<K extends string = string> {
  version: number;
  /** Centre of each node, by id. */
  positions: Record<string, GPoint>;
  widgets: GWidget<K>[];
  texts: GText[];
}

/** Smallest size of a result block, and the size it gets when placed. */
export interface WidgetSpec {
  min: { w: number; h: number };
  size: { w: number; h: number };
}
export type WidgetSpecs<K extends string> = Record<K, WidgetSpec>;

export interface GBounds {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export function emptyGraphLayout<K extends string>(version: number): GraphLayout<K> {
  return { version, positions: {}, widgets: [], texts: [] };
}

const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/** Reads a stored layout; anything that is not a layout of this version gives `null`. */
export function parseGraphLayout<K extends string>(
  raw: unknown,
  version: number,
  specs: WidgetSpecs<K>,
): GraphLayout<K> | null {
  if (typeof raw !== "object" || raw === null) return null;
  const r = raw as { version?: unknown; positions?: unknown; widgets?: unknown; texts?: unknown };
  if (r.version !== version) return null;
  const positions: Record<string, GPoint> = {};
  if (typeof r.positions === "object" && r.positions !== null) {
    for (const [id, p] of Object.entries(r.positions as Record<string, unknown>)) {
      const q = p as Partial<GPoint> | null;
      if (q && isNum(q.x) && isNum(q.y)) positions[id] = { x: q.x, y: q.y };
    }
  }
  const kinds = Object.keys(specs);
  const widgets: GWidget<K>[] = [];
  if (Array.isArray(r.widgets)) {
    for (const w of r.widgets as unknown[]) {
      const q = w as Partial<GWidget> | null;
      if (
        q &&
        typeof q.id === "string" &&
        typeof q.kind === "string" &&
        kinds.includes(q.kind) &&
        isNum(q.x) &&
        isNum(q.y) &&
        isNum(q.w) &&
        isNum(q.h)
      ) {
        const min = specs[q.kind as K].min;
        widgets.push({
          id: q.id,
          kind: q.kind as K,
          x: q.x,
          y: q.y,
          w: Math.max(min.w, q.w),
          h: Math.max(min.h, q.h),
        });
      }
    }
  }
  const texts: GText[] = [];
  if (Array.isArray(r.texts)) {
    for (const x of r.texts as unknown[]) {
      const q = x as Partial<GText> | null;
      if (q && typeof q.id === "string" && typeof q.text === "string" && isNum(q.x) && isNum(q.y))
        texts.push({ id: q.id, text: q.text, x: q.x, y: q.y });
    }
  }
  return { version, positions, widgets, texts };
}

// ── Moving, adding, removing ─────────────────────────────────────────────────────────────────

export function moveItems<K extends string>(
  layout: GraphLayout<K>,
  ids: readonly string[],
  dx: number,
  dy: number,
): GraphLayout<K> {
  if (dx === 0 && dy === 0) return layout;
  const on = new Set(ids);
  const positions = { ...layout.positions };
  for (const id of on) {
    const p = positions[id];
    if (p) positions[id] = { x: snap(p.x + dx), y: snap(p.y + dy) };
  }
  return {
    ...layout,
    positions,
    widgets: layout.widgets.map((w) =>
      on.has(w.id) ? { ...w, x: snap(w.x + dx), y: snap(w.y + dy) } : w,
    ),
    texts: layout.texts.map((t) =>
      on.has(t.id) ? { ...t, x: snap(t.x + dx), y: snap(t.y + dy) } : t,
    ),
  };
}

export function resizeWidget<K extends string>(
  layout: GraphLayout<K>,
  specs: WidgetSpecs<K>,
  id: string,
  w: number,
  h: number,
): GraphLayout<K> {
  return {
    ...layout,
    widgets: layout.widgets.map((x) => {
      if (x.id !== id) return x;
      const min = specs[x.kind].min;
      return { ...x, w: Math.max(min.w, snap(w)), h: Math.max(min.h, snap(h)) };
    }),
  };
}

export function itemIds(layout: GraphLayout): string[] {
  return [...layout.widgets.map((w) => w.id), ...layout.texts.map((t) => t.id)];
}

export function addWidget<K extends string>(
  layout: GraphLayout<K>,
  specs: WidgetSpecs<K>,
  kind: K,
  x: number,
  y: number,
  withId?: string,
): { layout: GraphLayout<K>; id: string } {
  const id = withId ?? newId("w", itemIds(layout));
  const size = specs[kind].size;
  return {
    id,
    layout: {
      ...layout,
      widgets: [...layout.widgets, { id, kind, x: snap(x), y: snap(y), w: size.w, h: size.h }],
    },
  };
}

export function addText<K extends string>(
  layout: GraphLayout<K>,
  x: number,
  y: number,
  text: string,
  withId?: string,
): { layout: GraphLayout<K>; id: string } {
  const id = withId ?? newId("t", itemIds(layout));
  return {
    id,
    layout: { ...layout, texts: [...layout.texts, { id, text, x: snap(x), y: snap(y) }] },
  };
}

/** Changes the text of a note. */
export function setText<K extends string>(
  layout: GraphLayout<K>,
  id: string,
  text: string,
): GraphLayout<K> {
  if (!layout.texts.some((x) => x.id === id && x.text !== text)) return layout;
  return { ...layout, texts: layout.texts.map((x) => (x.id === id ? { ...x, text } : x)) };
}

/** Removes result blocks and notes (a node is removed by the model, which then drops its position). */
export function removeLayoutItems<K extends string>(
  layout: GraphLayout<K>,
  ids: readonly string[],
): GraphLayout<K> {
  const on = new Set(ids);
  if (!layout.widgets.some((w) => on.has(w.id)) && !layout.texts.some((t) => on.has(t.id)))
    return layout;
  return {
    ...layout,
    widgets: layout.widgets.filter((w) => !on.has(w.id)),
    texts: layout.texts.filter((t) => !on.has(t.id)),
  };
}

/** Positions of the ids that are still wanted (the others are dropped). */
export function keepPositions<K extends string>(
  layout: GraphLayout<K>,
  ids: ReadonlySet<string>,
): GraphLayout<K> {
  const known = Object.keys(layout.positions);
  if (known.every((id) => ids.has(id))) return layout;
  const positions: Record<string, GPoint> = {};
  for (const id of known) if (ids.has(id)) positions[id] = layout.positions[id] as GPoint;
  return { ...layout, positions };
}

export function boundsOf<K extends string>(
  layout: GraphLayout<K>,
  size: (id: string) => { w: number; h: number },
): GBounds | null {
  let b: GBounds | null = null;
  const add = (x0: number, y0: number, x1: number, y1: number) => {
    b = b
      ? {
          x0: Math.min(b.x0, x0),
          y0: Math.min(b.y0, y0),
          x1: Math.max(b.x1, x1),
          y1: Math.max(b.y1, y1),
        }
      : { x0, y0, x1, y1 };
  };
  for (const [id, p] of Object.entries(layout.positions)) {
    const s = size(id);
    add(p.x - s.w / 2 - 8, p.y - s.h / 2 - 8, p.x + s.w / 2 + 8, p.y + s.h / 2 + 8);
  }
  for (const w of layout.widgets) add(w.x, w.y, w.x + w.w, w.y + w.h);
  for (const t of layout.texts) add(t.x, t.y - 13, t.x + 8 * Math.max(4, t.text.length), t.y + 8);
  return b;
}

// ── Auto layout ──────────────────────────────────────────────────────────────────────────────

/** Nodes in a row, left to right. */
export function rowPositions(ids: readonly string[], pitch: number, y = 0): Record<string, GPoint> {
  const out: Record<string, GPoint> = {};
  ids.forEach((id, i) => {
    out[id] = { x: snap(i * pitch), y: snap(y) };
  });
  return out;
}

/** Nodes on a circle, the first at the top going clockwise; the radius grows with their number. */
export function circlePositions(
  ids: readonly string[],
  nodeW: number,
  minRadius = 6 * GRID,
): Record<string, GPoint> {
  const n = ids.length;
  const out: Record<string, GPoint> = {};
  if (n === 1 && ids[0] !== undefined) {
    out[ids[0]] = { x: 0, y: 0 };
    return out;
  }
  const radius = Math.max(minRadius, ((nodeW + 2 * GRID) * n) / (2 * Math.PI));
  ids.forEach((id, i) => {
    const a = -Math.PI / 2 + (2 * Math.PI * i) / n;
    out[id] = { x: snap(radius * Math.cos(a)), y: snap(radius * Math.sin(a)) };
  });
  return out;
}

/** Where a result block goes: under the nodes, at their left edge, `after` blocks to its right. */
export function freeSpotBelow<K extends string>(
  layout: GraphLayout<K>,
  size: (id: string) => { w: number; h: number },
): GPoint {
  const nodes = boundsOf({ ...layout, widgets: [], texts: [] }, size);
  const widgets = layout.widgets;
  if (!nodes) return { x: 0, y: 0 };
  const under = widgets.filter((w) => w.y >= nodes.y1);
  const x = under.length > 0 ? Math.max(...under.map((w) => w.x + w.w)) + GRID : nodes.x0;
  return { x: snap(x), y: snap(nodes.y1 + 2 * GRID) };
}

// ── Links ────────────────────────────────────────────────────────────────────────────────────

export type NodeShape = "rect" | "circle" | "bar";

export interface Box extends GPoint {
  w: number;
  h: number;
  shape: NodeShape;
}

/** Point where the line from the box's centre towards `to` leaves the box. */
export function anchorOn(box: Box, to: GPoint): GPoint {
  const dx = to.x - box.x;
  const dy = to.y - box.y;
  const len = Math.hypot(dx, dy);
  if (len === 0) return { x: box.x, y: box.y };
  if (box.shape === "circle") {
    const r = box.w / 2;
    return { x: box.x + (dx / len) * r, y: box.y + (dy / len) * r };
  }
  const tx = dx === 0 ? Number.POSITIVE_INFINITY : box.w / 2 / Math.abs(dx);
  const ty = dy === 0 ? Number.POSITIVE_INFINITY : box.h / 2 / Math.abs(dy);
  const t = Math.min(tx, ty);
  return { x: box.x + dx * t, y: box.y + dy * t };
}

function segmentHits(a: GPoint, b: GPoint, box: Box): boolean {
  for (let i = 1; i < 24; i++) {
    const t = i / 24;
    const x = a.x + (b.x - a.x) * t;
    const y = a.y + (b.y - a.y) * t;
    if (Math.abs(x - box.x) < box.w / 2 + 4 && Math.abs(y - box.y) < box.h / 2 + 4) return true;
  }
  return false;
}

export interface LinkGeometry {
  /** SVG path of the link, ending at the arrow. */
  d: string;
  /** Where its label goes. */
  label: GPoint;
}

/**
 * The link from one box to another. It bends to the left of its direction (so two links between
 * the same pair run on either side of each other) when `bend` says so, or, with `auto`, when a
 * link runs the other way or another node is in its path.
 */
export function linkGeometry(
  a: Box,
  b: Box,
  opts: { bend?: number; reverse?: boolean; others?: readonly Box[] } = {},
): LinkGeometry {
  const dist = Math.hypot(b.x - a.x, b.y - a.y) || 1;
  const blocked = (opts.others ?? []).some((o) => segmentHits(a, b, o));
  let bend = opts.bend ?? 0;
  if (opts.bend === undefined && (opts.reverse || blocked)) {
    bend = Math.max(2 * GRID, Math.min(5 * GRID, dist * 0.22));
  }
  const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  // To the left of the direction a → b, in screen coordinates (y down).
  const nx = (b.y - a.y) / dist;
  const ny = -(b.x - a.x) / dist;
  const c = { x: mid.x + nx * bend * 2, y: mid.y + ny * bend * 2 };
  const p0 = anchorOn(a, bend === 0 ? b : c);
  const p1 = anchorOn(b, bend === 0 ? a : c);
  if (bend === 0) {
    return {
      d: `M${p0.x} ${p0.y}L${p1.x} ${p1.y}`,
      label: { x: (p0.x + p1.x) / 2, y: (p0.y + p1.y) / 2 },
    };
  }
  return {
    d: `M${p0.x} ${p0.y}Q${c.x} ${c.y} ${p1.x} ${p1.y}`,
    label: {
      x: 0.25 * p0.x + 0.5 * c.x + 0.25 * p1.x,
      y: 0.25 * p0.y + 0.5 * c.y + 0.25 * p1.y,
    },
  };
}
