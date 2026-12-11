/**
 * The fault-tree workspace: where each event and gate sits on the canvas, and the result blocks
 * and notes the analyst placed. The tree itself stays the study's `FtSpec` (the engine computes
 * from it); this layout is stored beside it as an opaque `workspace` and holds positions only, so
 * a tree opens laid out even when it was made before the canvas existed. Pure functions: the
 * canvas and the state hook call them, the tests exercise them.
 */
import type { FtNode, FtSpec } from "@/services/reliability-model-service";

import { GRID, newId, snap } from "./rbd-doc";

export const FT_DOC_VERSION = 1;
/** An event or a gate (the same size as a block of the RBD, 7 × 3 grid cells). */
export const FT_NODE_W = 7 * GRID;
export const FT_NODE_H = 3 * GRID;
const H_GAP = GRID;
const V_GAP = 3 * GRID;

export type FtWidgetKind = "result" | "cutsets" | "importance";

export const FT_WIDGET_KINDS: readonly FtWidgetKind[] = ["result", "cutsets", "importance"];

/** Smallest size of a result block, and the size it gets when placed. */
export const FT_WIDGET_MIN: Record<FtWidgetKind, { w: number; h: number }> = {
  result: { w: 4 * GRID, h: 3 * GRID },
  cutsets: { w: 8 * GRID, h: 5 * GRID },
  importance: { w: 10 * GRID, h: 5 * GRID },
};
export const FT_WIDGET_SIZE: Record<FtWidgetKind, { w: number; h: number }> = {
  result: { w: 8 * GRID, h: 5 * GRID },
  cutsets: { w: 16 * GRID, h: 12 * GRID },
  importance: { w: 21 * GRID, h: 12 * GRID },
};

export interface FtPoint {
  x: number;
  y: number;
}

export interface FtWidget extends FtPoint {
  id: string;
  kind: FtWidgetKind;
  w: number;
  h: number;
}

export interface FtText extends FtPoint {
  id: string;
  text: string;
}

export interface FtLayout {
  version: number;
  /** Centre of each event and gate, by id. */
  positions: Record<string, FtPoint>;
  widgets: FtWidget[];
  texts: FtText[];
}

export interface FtDoc {
  spec: FtSpec;
  layout: FtLayout;
}

export interface FtEdge {
  id: string;
  /** The gate. */
  from: string;
  /** The input. */
  to: string;
  /** The condition of an inhibit gate (its second input), drawn dashed. */
  condition: boolean;
}

export interface FtBounds {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export function emptyLayout(): FtLayout {
  return { version: FT_DOC_VERSION, positions: {}, widgets: [], texts: [] };
}

const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/** Reads a stored layout; anything that is not a layout of this version gives `null`. */
export function parseFtLayout(raw: unknown): FtLayout | null {
  if (typeof raw !== "object" || raw === null) return null;
  const r = raw as { version?: unknown; positions?: unknown; widgets?: unknown; texts?: unknown };
  if (r.version !== FT_DOC_VERSION) return null;
  const positions: Record<string, FtPoint> = {};
  if (typeof r.positions === "object" && r.positions !== null) {
    for (const [id, p] of Object.entries(r.positions as Record<string, unknown>)) {
      const q = p as Partial<FtPoint> | null;
      if (q && isNum(q.x) && isNum(q.y)) positions[id] = { x: q.x, y: q.y };
    }
  }
  const widgets: FtWidget[] = [];
  if (Array.isArray(r.widgets)) {
    for (const w of r.widgets as unknown[]) {
      const q = w as Partial<FtWidget> | null;
      if (
        q &&
        typeof q.id === "string" &&
        (FT_WIDGET_KINDS as readonly unknown[]).includes(q.kind) &&
        isNum(q.x) &&
        isNum(q.y) &&
        isNum(q.w) &&
        isNum(q.h)
      ) {
        const min = FT_WIDGET_MIN[q.kind as FtWidgetKind];
        widgets.push({
          id: q.id,
          kind: q.kind as FtWidgetKind,
          x: q.x,
          y: q.y,
          w: Math.max(min.w, q.w),
          h: Math.max(min.h, q.h),
        });
      }
    }
  }
  const texts: FtText[] = [];
  if (Array.isArray(r.texts)) {
    for (const x of r.texts as unknown[]) {
      const q = x as Partial<FtText> | null;
      if (q && typeof q.id === "string" && typeof q.text === "string" && isNum(q.x) && isNum(q.y))
        texts.push({ id: q.id, text: q.text, x: q.x, y: q.y });
    }
  }
  return { version: FT_DOC_VERSION, positions, widgets, texts };
}

// ── The tree ─────────────────────────────────────────────────────────────────────────────────

export function ftNode(spec: FtSpec, id: string): FtNode | undefined {
  return spec.nodes.find((n) => n.id === id);
}

export function isGate(n: FtNode): boolean {
  return n.node_type !== "basic";
}

export function edgeId(from: string, to: string): string {
  return `${from}>${to}`;
}

/** The links of the tree, one per input of a gate. */
export function treeEdges(spec: FtSpec): FtEdge[] {
  const ids = new Set(spec.nodes.map((n) => n.id));
  const out: FtEdge[] = [];
  for (const n of spec.nodes) {
    n.inputs.forEach((c, i) => {
      if (ids.has(c))
        out.push({
          id: edgeId(n.id, c),
          from: n.id,
          to: c,
          condition: n.node_type === "inhibit" && i === 1,
        });
    });
  }
  return out;
}

/** Elements reachable from the top event. */
export function reachableIds(spec: FtSpec): Set<string> {
  const seen = new Set<string>();
  const walk = (id: string) => {
    if (seen.has(id)) return;
    seen.add(id);
    ftNode(spec, id)?.inputs.forEach(walk);
  };
  walk(spec.top_id);
  return seen;
}

function descendsFrom(spec: FtSpec, root: string, target: string): boolean {
  const seen = new Set<string>();
  const walk = (id: string): boolean => {
    if (id === target) return true;
    if (seen.has(id)) return false;
    seen.add(id);
    return (ftNode(spec, id)?.inputs ?? []).some(walk);
  };
  return walk(root);
}

/** A gate takes an input once, and never one that leads back to it. */
export function canLink(spec: FtSpec, parentId: string, childId: string): boolean {
  const p = ftNode(spec, parentId);
  const c = ftNode(spec, childId);
  if (!p || !c || !isGate(p) || parentId === childId || p.inputs.includes(childId)) return false;
  // The top event is nobody's input.
  if (childId === spec.top_id) return false;
  return !descendsFrom(spec, childId, parentId);
}

export function linkNodes(spec: FtSpec, parentId: string, childId: string): FtSpec {
  if (!canLink(spec, parentId, childId)) return spec;
  return {
    ...spec,
    nodes: spec.nodes.map((n) =>
      n.id === parentId
        ? { ...n, inputs: [...n.inputs, childId], ...voteK(n, n.inputs.length + 1) }
        : n,
    ),
  };
}

/** A vote gate keeps its k only while it is still within the number of inputs. */
function voteK(n: FtNode, inputs: number): Partial<FtNode> {
  return n.node_type === "vote" && n.k != null && n.k > inputs ? { k: null } : {};
}

export function unlinkEdge(spec: FtSpec, edge: string): FtSpec {
  const [from, to] = edge.split(">");
  return {
    ...spec,
    nodes: spec.nodes.map((n) => {
      if (n.id !== from || !n.inputs.includes(to ?? "")) return n;
      const inputs = n.inputs.filter((c) => c !== to);
      return { ...n, inputs, ...voteK(n, inputs.length) };
    }),
  };
}

/**
 * Removes elements. Their inputs stay on the canvas (unlinked), so deleting a gate never takes
 * its sub-tree with it; the top event cannot be removed. An event that goes leaves its
 * common-cause group.
 */
export function removeNodes(spec: FtSpec, ids: readonly string[]): FtSpec {
  const drop = new Set(ids.filter((id) => id !== spec.top_id));
  if (drop.size === 0) return spec;
  return {
    ...spec,
    nodes: spec.nodes
      .filter((n) => !drop.has(n.id))
      .map((n) => {
        const inputs = n.inputs.filter((c) => !drop.has(c));
        return inputs.length === n.inputs.length ? n : { ...n, inputs, ...voteK(n, inputs.length) };
      }),
    ccf_groups: (spec.ccf_groups ?? []).map((g) => ({
      ...g,
      members: g.members.filter((m) => !drop.has(m)),
    })),
  };
}

// ── Layout ───────────────────────────────────────────────────────────────────────────────────

/** The tree laid out top-down, each gate centred over its inputs; unlinked elements below it. */
export function autoLayout(spec: FtSpec): Record<string, FtPoint> {
  const by = new Map(spec.nodes.map((n) => [n.id, n]));
  const out: Record<string, FtPoint> = {};
  const placed = new Set<string>();
  const pitch = FT_NODE_H + V_GAP;
  let maxDepth = 0;
  /** Returns the right edge of the sub-tree laid out from `left`. */
  const place = (id: string, left: number, depth: number, top: number): number => {
    placed.add(id);
    maxDepth = Math.max(maxDepth, depth);
    const n = by.get(id);
    const kids = (n?.inputs ?? []).filter((c) => by.has(c) && !placed.has(c));
    const y = top + depth * pitch;
    if (kids.length === 0) {
      out[id] = { x: snap(left + FT_NODE_W / 2), y };
      return left + FT_NODE_W;
    }
    let cursor = left;
    const centres: number[] = [];
    for (const c of kids) {
      if (placed.has(c)) continue; // placed by an earlier sibling's sub-tree
      cursor = place(c, cursor, depth + 1, top) + H_GAP;
      centres.push(out[c]?.x ?? cursor);
    }
    if (centres.length === 0) {
      out[id] = { x: snap(left + FT_NODE_W / 2), y };
      return left + FT_NODE_W;
    }
    const x = snap(((centres[0] ?? left) + (centres[centres.length - 1] ?? left)) / 2);
    out[id] = { x, y };
    return Math.max(cursor - H_GAP, x + FT_NODE_W / 2);
  };
  if (by.has(spec.top_id)) place(spec.top_id, 0, 0, 0);
  // Elements that lead nowhere: one row under the tree.
  const base = by.has(spec.top_id) ? maxDepth + 1 : 0;
  let x = 0;
  for (const n of spec.nodes) {
    if (placed.has(n.id)) continue;
    x = place(n.id, x, 0, base * pitch) + H_GAP;
  }
  return out;
}

function overlaps(a: FtPoint, b: FtPoint): boolean {
  return Math.abs(a.x - b.x) < FT_NODE_W + H_GAP / 2 && Math.abs(a.y - b.y) < FT_NODE_H + H_GAP / 2;
}

/**
 * Gives every element of the tree a position and drops the ones of elements that are gone. A tree
 * without positions is laid out whole; an element added later goes under its gate (next to the
 * inputs already there), and moves aside when the spot is taken. Returns the same layout when
 * nothing changes.
 */
export function ensureLayout(spec: FtSpec, layout: FtLayout): FtLayout {
  const ids = new Set(spec.nodes.map((n) => n.id));
  const known = Object.keys(layout.positions).filter((id) => ids.has(id));
  let positions: Record<string, FtPoint>;
  if (known.length === 0) {
    positions = autoLayout(spec);
  } else {
    positions = {};
    for (const id of known) positions[id] = layout.positions[id] as FtPoint;
    let todo = spec.nodes.filter((n) => !positions[n.id]);
    for (let guard = 0; todo.length > 0 && guard <= spec.nodes.length; guard++) {
      const next: FtNode[] = [];
      for (const n of todo) {
        const parent = spec.nodes.find((p) => p.inputs.includes(n.id) && positions[p.id]);
        if (!parent && spec.nodes.some((p) => p.inputs.includes(n.id) && !positions[p.id])) {
          next.push(n); // its gate is placed first
          continue;
        }
        const taken = Object.values(positions);
        let at: FtPoint;
        if (parent) {
          const pp = positions[parent.id] as FtPoint;
          const siblings = parent.inputs.filter((c) => positions[c]);
          const xs = siblings.map((c) => (positions[c] as FtPoint).x);
          at = {
            x: snap(xs.length > 0 ? Math.max(...xs) + FT_NODE_W + H_GAP : pp.x),
            y: snap(pp.y + FT_NODE_H + V_GAP),
          };
        } else {
          const ys = taken.map((p) => p.y);
          at = { x: 0, y: snap((ys.length > 0 ? Math.max(...ys) : 0) + FT_NODE_H + V_GAP) };
        }
        let guardX = 0;
        while (taken.some((p) => overlaps(p, at)) && guardX++ < 200) at = { ...at, x: at.x + GRID };
        positions[n.id] = at;
      }
      if (next.length === todo.length) {
        for (const n of next) positions[n.id] = { x: 0, y: 0 };
        break;
      }
      todo = next;
    }
  }
  const same =
    Object.keys(positions).length === Object.keys(layout.positions).length &&
    Object.entries(positions).every(([id, p]) => {
      const q = layout.positions[id];
      return q != null && q.x === p.x && q.y === p.y;
    });
  return same ? layout : { ...layout, positions };
}

/** The same tree with the layout of the whole tree redone (widgets and notes stay). */
export function relayout(doc: FtDoc): FtDoc {
  return { ...doc, layout: { ...doc.layout, positions: autoLayout(doc.spec) } };
}

/** Keeps a document complete: every element of the tree has a position. */
export function normalize(doc: FtDoc): FtDoc {
  const layout = ensureLayout(doc.spec, doc.layout);
  return layout === doc.layout ? doc : { ...doc, layout };
}

// ── Moving, adding, removing ─────────────────────────────────────────────────────────────────

export function moveItems(
  layout: FtLayout,
  ids: readonly string[],
  dx: number,
  dy: number,
): FtLayout {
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

export function resizeWidget(layout: FtLayout, id: string, w: number, h: number): FtLayout {
  return {
    ...layout,
    widgets: layout.widgets.map((x) => {
      if (x.id !== id) return x;
      const min = FT_WIDGET_MIN[x.kind];
      return { ...x, w: Math.max(min.w, snap(w)), h: Math.max(min.h, snap(h)) };
    }),
  };
}

export function addWidget(
  layout: FtLayout,
  kind: FtWidgetKind,
  x: number,
  y: number,
): { layout: FtLayout; id: string } {
  const id = newId("w", [...layout.widgets.map((w) => w.id), ...layout.texts.map((t) => t.id)]);
  const size = FT_WIDGET_SIZE[kind];
  return {
    id,
    layout: {
      ...layout,
      widgets: [...layout.widgets, { id, kind, x: snap(x), y: snap(y), w: size.w, h: size.h }],
    },
  };
}

export function addText(
  layout: FtLayout,
  x: number,
  y: number,
  text: string,
): { layout: FtLayout; id: string } {
  const id = newId("t", [...layout.widgets.map((w) => w.id), ...layout.texts.map((t) => t.id)]);
  return {
    id,
    layout: { ...layout, texts: [...layout.texts, { id, text, x: snap(x), y: snap(y) }] },
  };
}

/** Changes the text of a note. */
export function setText(layout: FtLayout, id: string, text: string): FtLayout {
  if (!layout.texts.some((x) => x.id === id && x.text !== text)) return layout;
  return { ...layout, texts: layout.texts.map((x) => (x.id === id ? { ...x, text } : x)) };
}

export function removeLayoutItems(layout: FtLayout, ids: readonly string[]): FtLayout {
  const on = new Set(ids);
  if (!layout.widgets.some((w) => on.has(w.id)) && !layout.texts.some((t) => on.has(t.id)))
    return layout;
  return {
    ...layout,
    widgets: layout.widgets.filter((w) => !on.has(w.id)),
    texts: layout.texts.filter((t) => !on.has(t.id)),
  };
}

/** Deletes the selection: events and gates, links, result blocks and notes. */
export function removeSelection(doc: FtDoc, ids: readonly string[]): FtDoc {
  let spec = doc.spec;
  const edgeIds = ids.filter((i) => i.includes(">"));
  for (const e of edgeIds) spec = unlinkEdge(spec, e);
  spec = removeNodes(
    spec,
    ids.filter((i) => !i.includes(">")),
  );
  const layout = removeLayoutItems(doc.layout, ids);
  return spec === doc.spec && layout === doc.layout ? doc : normalize({ spec, layout });
}

export function newFtId(prefix: string, spec: FtSpec): string {
  return newId(
    prefix,
    spec.nodes.map((n) => n.id),
  );
}

/** Where a result block goes: to the right of the tree. */
export function freeSpotRight(layout: FtLayout): FtPoint {
  const b = ftBounds(layout);
  return b ? { x: snap(b.x1 + 2 * GRID), y: snap(b.y0) } : { x: 0, y: 0 };
}

export function ftBounds(layout: FtLayout): FtBounds | null {
  let b: FtBounds | null = null;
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
  for (const p of Object.values(layout.positions))
    add(p.x - FT_NODE_W / 2, p.y - FT_NODE_H / 2 - 14, p.x + FT_NODE_W / 2, p.y + FT_NODE_H / 2);
  for (const w of layout.widgets) add(w.x, w.y, w.x + w.w, w.y + w.h);
  for (const t of layout.texts) add(t.x, t.y - 13, t.x + 8 * Math.max(4, t.text.length), t.y + 8);
  return b;
}

/** Route of a link: from the bottom of the gate to the top of its input. */
export function edgePath(from: FtPoint, to: FtPoint): string {
  const y0 = from.y + FT_NODE_H / 2;
  const y1 = to.y - FT_NODE_H / 2;
  const mid = y1 > y0 ? (y0 + y1) / 2 : y0 + GRID;
  return `M${from.x} ${y0}V${mid}H${to.x}V${y1}`;
}

/** Adds an element at a point; given a gate that can take it, it becomes that gate's input. */
export function addNodeAt(doc: FtDoc, node: FtNode, at: FtPoint, parentId?: string): FtDoc {
  const spec: FtSpec = { ...doc.spec, nodes: [...doc.spec.nodes, node] };
  const linked = parentId ? linkNodes(spec, parentId, node.id) : spec;
  return normalize({
    spec: linked,
    layout: {
      ...doc.layout,
      positions: { ...doc.layout.positions, [node.id]: { x: snap(at.x), y: snap(at.y) } },
    },
  });
}
