/**
 * The Advanced tools workspace (Monte Carlo simulation of the block diagram, event tree): the
 * parameters and the event tree the analyst is typing, and where each node sits on the canvas.
 * Nothing here is stored: the workspace lives in memory while the study screen is open, and the
 * engine computes from the inputs these functions derive (`simulationInput`, `eventTreeInput`).
 * Pure functions: the canvas, the panel and the state hook call them, the tests exercise them.
 */
import type {
  EventTreeInput,
  EventTreeResult,
  RbdSpec,
  SimulationResult,
} from "@/services/reliability-model-service";

import type { GraphEdgeView, GraphNodeView } from "./GraphCanvas";
import {
  type GPoint,
  type GraphLayout,
  type WidgetSpecs,
  addText as addGraphText,
  addWidget as addGraphWidget,
  emptyGraphLayout,
  freeSpotBelow,
  removeLayoutItems,
} from "./graph-layout";
import { GRID, newId, snap } from "./rbd-doc";

export const ADV_DOC_VERSION = 1;
/** A node (the same size as a block of the RBD, 7 × 3 grid cells). */
export const ADV_NODE_W = 7 * GRID;
export const ADV_NODE_H = 3 * GRID;
/** Distance between two columns of a tree and between two rows of leaves. */
export const ADV_COL_PITCH = ADV_NODE_W + 5 * GRID;
export const ADV_ROW_PITCH = ADV_NODE_H + GRID;

/** The engine's limit: 2^n sequences. */
export const MAX_BARRIERS = 6;
export const DEFAULT_TRIALS = 10000;

export type AdvancedTool = "simulation" | "event_tree";
export type AdvancedWidgetKind = "result" | "table";
export const ADV_WIDGET_KINDS: readonly AdvancedWidgetKind[] = ["result", "table"];
export const ADV_WIDGETS: WidgetSpecs<AdvancedWidgetKind> = {
  result: { min: { w: 8 * GRID, h: 5 * GRID }, size: { w: 23 * GRID, h: 13 * GRID } },
  table: { min: { w: 8 * GRID, h: 5 * GRID }, size: { w: 23 * GRID, h: 13 * GRID } },
};

export type AdvancedLayout = GraphLayout<AdvancedWidgetKind>;

export function emptyAdvancedLayout(): AdvancedLayout {
  return emptyGraphLayout(ADV_DOC_VERSION);
}

// ── Simulation parameters ────────────────────────────────────────────────────────────────────

export interface SimParams {
  trials: number | null;
  /** Optional: the same seed gives the same result. */
  seed: number | null;
  downtimeCost: number | null;
  repairCost: number | null;
}

export function defaultSimParams(): SimParams {
  return { trials: DEFAULT_TRIALS, seed: null, downtimeCost: null, repairCost: null };
}

export function trialsOk(trials: number | null): trials is number {
  return trials != null && Number.isFinite(trials) && Math.round(trials) >= 1;
}

export interface SimulationInput {
  study_id: number;
  mission_hours: number;
  trials: number;
  seed: number | null;
  spec: RbdSpec;
  downtime_cost_per_hour: number | null;
  repair_cost: number | null;
}

/** The engine's input, `null` while the diagram, the mission or the number of trials is missing. */
export function simulationInput(
  studyId: number,
  rbd: RbdSpec | null,
  mission: number | null,
  p: SimParams,
): SimulationInput | null {
  if (!rbd || mission == null || !Number.isFinite(mission) || !(mission > 0)) return null;
  if (!trialsOk(p.trials)) return null;
  return {
    study_id: studyId,
    mission_hours: mission,
    trials: Math.round(p.trials),
    seed: p.seed != null && Number.isFinite(p.seed) ? Math.round(p.seed) : null,
    spec: rbd,
    downtime_cost_per_hour: p.downtimeCost,
    repair_cost: p.repairCost,
  };
}

// ── Event tree draft ─────────────────────────────────────────────────────────────────────────

export interface BarrierRow {
  key: string;
  label: string;
  /** Probability that the barrier fails on demand, 0 to 1. */
  p: number | null;
}

/** Everything the analyst can change on the screen about the event tree. */
export interface EventTreeDraft {
  initiator: string;
  /** Frequency of the initiating event, per year. */
  frequency: number | null;
  barriers: BarrierRow[];
  /** Consequence text of a sequence, by the barriers that fail in it (`failedPath`). */
  consequences: Record<string, string>;
  layout: AdvancedLayout;
}

export function emptyEventTree(): EventTreeDraft {
  return {
    initiator: "",
    frequency: null,
    barriers: [],
    consequences: {},
    layout: emptyAdvancedLayout(),
  };
}

export type EventTreeIssue =
  | "needInitiator"
  | "needFrequency"
  | "needBarrier"
  | "needBarrierLabel"
  | "needProbability";

/** What stops the tree from being calculated, `null` when it is complete. */
export function eventTreeIssue(d: EventTreeDraft): EventTreeIssue | null {
  if (d.initiator.trim() === "") return "needInitiator";
  if (!(d.frequency != null && d.frequency > 0 && Number.isFinite(d.frequency)))
    return "needFrequency";
  if (d.barriers.length < 1 || d.barriers.length > MAX_BARRIERS) return "needBarrier";
  if (d.barriers.some((b) => b.label.trim() === "")) return "needBarrierLabel";
  if (d.barriers.some((b) => !(b.p != null && b.p >= 0 && b.p <= 1))) return "needProbability";
  return null;
}

export function eventTreeValid(d: EventTreeDraft): boolean {
  return eventTreeIssue(d) === null;
}

/** Sequences of a tree with `n` barriers. */
export const sequenceCount = (n: number): number => 2 ** n;

/** The barriers that fail in a sequence (bit `i` of `mask` is barrier `i`), as a stable key. */
export function failedPath(barriers: readonly BarrierRow[], mask: number): string {
  return barriers
    .filter((_, i) => (mask & (1 << i)) !== 0)
    .map((b) => b.key)
    .sort()
    .join(",");
}

export function consequenceOf(d: EventTreeDraft, mask: number): string {
  return d.consequences[failedPath(d.barriers, mask)] ?? "";
}

/** The engine's input, `null` while the tree is not complete. */
export function eventTreeInput(d: EventTreeDraft): EventTreeInput | null {
  if (!eventTreeValid(d) || d.frequency == null) return null;
  return {
    initiating_event: d.initiator.trim(),
    frequency_per_year: d.frequency,
    barriers: d.barriers.map((b) => ({
      label: b.label.trim(),
      failure_probability: b.p as number,
    })),
    consequences: Array.from({ length: sequenceCount(d.barriers.length) }, (_, mask) => {
      const c = consequenceOf(d, mask).trim();
      return c === "" ? null : c;
    }),
  };
}

export function addBarrier(
  d: EventTreeDraft,
  label: string,
  withKey?: string,
): { draft: EventTreeDraft; key: string } | null {
  if (d.barriers.length >= MAX_BARRIERS) return null;
  const key =
    withKey ??
    newId(
      "b",
      d.barriers.map((b) => b.key),
    );
  return { key, draft: { ...d, barriers: [...d.barriers, { key, label, p: null }] } };
}

export function updateBarrier(
  d: EventTreeDraft,
  key: string,
  patch: Partial<Omit<BarrierRow, "key">>,
): EventTreeDraft {
  return { ...d, barriers: d.barriers.map((b) => (b.key === key ? { ...b, ...patch } : b)) };
}

/** Moves a barrier one place earlier (`-1`) or later (`1`) in the order of the tree. */
export function moveBarrier(d: EventTreeDraft, key: string, by: -1 | 1): EventTreeDraft {
  const i = d.barriers.findIndex((b) => b.key === key);
  const j = i + by;
  if (i < 0 || j < 0 || j >= d.barriers.length) return d;
  const barriers = [...d.barriers];
  const a = barriers[i] as BarrierRow;
  barriers[i] = barriers[j] as BarrierRow;
  barriers[j] = a;
  return { ...d, barriers };
}

/**
 * Takes a barrier off the tree. A sequence in which it worked keeps its consequence (it is the
 * same sequence without that barrier); the ones in which it failed are gone with it.
 */
export function removeBarrier(d: EventTreeDraft, key: string): EventTreeDraft {
  if (!d.barriers.some((b) => b.key === key)) return d;
  const consequences: Record<string, string> = {};
  for (const [path, text] of Object.entries(d.consequences)) {
    if (!path.split(",").includes(key)) consequences[path] = text;
  }
  return { ...d, barriers: d.barriers.filter((b) => b.key !== key), consequences };
}

/** Deletes barriers (with their branches), result blocks and notes; the rest of the tree is fixed. */
export function removeTreeItems(d: EventTreeDraft, keys: readonly string[]): EventTreeDraft {
  let next = d;
  for (const k of keys) next = removeBarrier(next, k);
  const layout = removeLayoutItems(next.layout, keys);
  return layout === next.layout ? next : { ...next, layout };
}

export function setConsequence(d: EventTreeDraft, mask: number, text: string): EventTreeDraft {
  const path = failedPath(d.barriers, mask);
  const consequences = { ...d.consequences };
  if (text.trim() === "") delete consequences[path];
  else consequences[path] = text;
  return { ...d, consequences };
}

/** The masks of the sequences in reading order: every barrier works first, the last one fails last. */
export function sequenceOrder(n: number): number[] {
  const out: number[] = [];
  for (let p = 0; p < sequenceCount(n); p++) {
    let mask = 0;
    for (let d = 0; d < n; d++) if ((p >> (n - 1 - d)) & 1) mask |= 1 << d;
    out.push(mask);
  }
  return out;
}

/** Number shown for a sequence (1-based, in reading order). */
export function sequenceNumber(n: number, mask: number): number {
  return sequenceOrder(n).indexOf(mask) + 1;
}

// ── The tree as nodes ────────────────────────────────────────────────────────────────────────

export const IE_ID = "ie";
export const decisionId = (depth: number, mask: number) => `d${depth}_${mask}`;
export const leafId = (mask: number) => `s${mask}`;

export interface TreeLink {
  from: string;
  to: string;
  /** The barrier fails (`true`) or works (`false` ) on this branch; `null` for the first link. */
  failed: boolean | null;
}

export interface EventTreeShape {
  /** Every node, in drawing order: the initiating event, the barriers, then the outcomes. */
  ids: string[];
  links: TreeLink[];
  children: Record<string, string[]>;
}

/** The binary tree of `n` barriers: node `d{depth}_{mask}` splits on barrier `depth`. */
export function eventTreeShape(n: number): EventTreeShape {
  const ids: string[] = [];
  const links: TreeLink[] = [];
  const children: Record<string, string[]> = {};
  if (n < 1) return { ids, links, children };
  ids.push(IE_ID);
  const add = (from: string, to: string, failed: boolean | null) => {
    links.push({ from, to, failed });
    (children[from] ??= []).push(to);
  };
  add(IE_ID, decisionId(0, 0), null);
  for (let depth = 0; depth < n; depth++) {
    for (let mask = 0; mask < 1 << depth; mask++) {
      const id = decisionId(depth, mask);
      ids.push(id);
      for (const failed of [false, true]) {
        const m = mask | (failed ? 1 << depth : 0);
        add(id, depth + 1 === n ? leafId(m) : decisionId(depth + 1, m), failed);
      }
    }
  }
  for (const mask of sequenceOrder(n)) ids.push(leafId(mask));
  return { ids, links, children };
}

/**
 * Left to right: a column per depth, the leaves stacked one under the other in the order of the
 * tree's branches, every parent centred between its first and its last child.
 */
export function layoutTree(
  root: string,
  children: Record<string, string[]>,
  colPitch = ADV_COL_PITCH,
  rowPitch = ADV_ROW_PITCH,
): Record<string, GPoint> {
  const out: Record<string, GPoint> = {};
  let nextLeaf = 0;
  const visit = (id: string, depth: number): number => {
    // A node reached twice keeps its first place.
    const placed = out[id];
    if (placed) return placed.y;
    const kids = children[id] ?? [];
    out[id] = { x: snap(depth * colPitch), y: 0 };
    let y: number;
    if (kids.length === 0) {
      y = nextLeaf * rowPitch;
      nextLeaf += 1;
    } else {
      const ys = kids.map((c) => visit(c, depth + 1));
      y = ((ys[0] as number) + (ys[ys.length - 1] as number)) / 2;
    }
    out[id] = { x: snap(depth * colPitch), y: snap(y) };
    return y;
  };
  visit(root, 0);
  return out;
}

export function eventTreePositions(n: number): Record<string, GPoint> {
  const shape = eventTreeShape(n);
  return shape.ids.length === 0 ? {} : layoutTree(IE_ID, shape.children);
}

/** Ids of the nodes drawn for a tree of `n` barriers. */
export function eventTreeNodeIds(n: number): string[] {
  return eventTreeShape(n).ids;
}

// ── Layout: positions of the nodes, result blocks and notes ──────────────────────────────────

/**
 * Gives every node a position. The stored positions stay while they cover every node (the
 * analyst moved some); when a node is missing (a barrier added or taken off, a block added to
 * the diagram) the whole drawing is laid out again. Returns the same layout when nothing changes.
 */
export function fillPositions(
  layout: AdvancedLayout,
  ids: readonly string[],
  auto: Record<string, GPoint>,
): AdvancedLayout {
  // Complete: every node has a position and no position is left over (a node taken off).
  const known = new Set(ids);
  const complete =
    ids.every((id) => layout.positions[id]) &&
    Object.keys(layout.positions).every((id) => known.has(id));
  const positions: Record<string, GPoint> = {};
  for (const id of ids) {
    const p = complete ? layout.positions[id] : auto[id];
    if (p) positions[id] = p;
  }
  const same =
    Object.keys(layout.positions).length === Object.keys(positions).length &&
    Object.entries(positions).every(([id, p]) => layout.positions[id] === p);
  return same ? layout : { ...layout, positions };
}

export function addLayoutWidget(
  layout: AdvancedLayout,
  kind: AdvancedWidgetKind,
  at: GPoint,
  withId?: string,
): { layout: AdvancedLayout; id: string } {
  return addGraphWidget(layout, ADV_WIDGETS, kind, at.x, at.y, withId);
}

export function addLayoutText(
  layout: AdvancedLayout,
  at: GPoint,
  text: string,
  withId?: string,
): { layout: AdvancedLayout; id: string } {
  return addGraphText(layout, at.x, at.y, text, withId);
}

/** Removes result blocks and notes. */
export function removeLayoutWidgets(
  layout: AdvancedLayout,
  ids: readonly string[],
): AdvancedLayout {
  return removeLayoutItems(layout, ids);
}

/** Puts the two result blocks under the drawing the first time, as the result view. */
export function withResultBlocks(layout: AdvancedLayout): AdvancedLayout {
  if (layout.widgets.length > 0) return layout;
  const at = freeSpotBelow(layout, () => ({ w: ADV_NODE_W, h: ADV_NODE_H }));
  const a = addGraphWidget(layout, ADV_WIDGETS, "result", at.x, at.y);
  return addGraphWidget(
    a.layout,
    ADV_WIDGETS,
    "table",
    at.x + ADV_WIDGETS.result.size.w + GRID,
    at.y,
  ).layout;
}

// ── Selection ────────────────────────────────────────────────────────────────────────────────

const DECISION = /^d(\d+)_\d+$/;

/** What a node of the canvas stands for in the selection: a barrier is one element in all its branches. */
export function selectionKey(d: EventTreeDraft, id: string): string {
  const m = DECISION.exec(id);
  if (!m) return id;
  return d.barriers[Number(m[1])]?.key ?? id;
}

/** The nodes of the canvas to light for the selected elements (a barrier in every branch). */
export function expandSelection(d: EventTreeDraft, keys: readonly string[]): string[] {
  const out: string[] = [];
  for (const k of keys) {
    const depth = d.barriers.findIndex((b) => b.key === k);
    if (depth < 0) {
      out.push(k);
    } else {
      for (let mask = 0; mask < 1 << depth; mask++) out.push(decisionId(depth, mask));
    }
  }
  return out;
}

/** Whether a leaf id (`s12`) is a sequence of a tree with `n` barriers; returns its mask. */
export function leafMask(id: string, n: number): number | null {
  const m = /^s(\d+)$/.exec(id);
  if (!m) return null;
  const mask = Number(m[1]);
  return mask < sequenceCount(n) ? mask : null;
}

// ── Canvas views ─────────────────────────────────────────────────────────────────────────────

export interface EventTreeLabels {
  initiator: string;
  /** Name of a barrier without a label yet. */
  barrier: (n: number) => string;
  sequence: (n: number) => string;
  works: string;
  fails: string;
  /** A probability. */
  p: (v: number) => string;
  /** "0,02 /yr" */
  perYear: (v: number) => string;
}

/** Nodes and arrows of the event tree for the canvas. */
export function eventTreeGraph(
  d: EventTreeDraft,
  result: EventTreeResult | null,
  l: EventTreeLabels,
): { nodes: GraphNodeView[]; edges: GraphEdgeView[] } {
  const n = d.barriers.length;
  const shape = eventTreeShape(n);
  if (shape.ids.length === 0) return { nodes: [], edges: [] };
  const bySeq = new Map((result?.sequences ?? []).map((s) => [s.index, s]));
  const nodes: GraphNodeView[] = shape.ids.map((id) => {
    if (id === IE_ID) {
      const title = d.initiator.trim() || l.initiator;
      const subtitle = d.frequency != null && d.frequency > 0 ? l.perYear(d.frequency) : undefined;
      return {
        id,
        w: ADV_NODE_W,
        h: ADV_NODE_H,
        shape: "rect" as const,
        tone: "neutral" as const,
        title,
        ...(subtitle ? { subtitle } : {}),
        aria: subtitle ? `${title} — ${subtitle}` : title,
      };
    }
    const mask = leafMask(id, n);
    if (mask != null) {
      const s = bySeq.get(mask);
      const title = consequenceOf(d, mask).trim() || l.sequence(sequenceNumber(n, mask));
      const subtitle = s ? l.perYear(s.frequency_per_year) : undefined;
      return {
        id,
        w: ADV_NODE_W,
        h: ADV_NODE_H,
        shape: "rect" as const,
        tone:
          mask === 0
            ? ("up" as const)
            : mask === sequenceCount(n) - 1
              ? ("down" as const)
              : ("neutral" as const),
        title,
        ...(subtitle ? { subtitle } : {}),
        aria: subtitle ? `${title} — ${subtitle}` : title,
      };
    }
    const depth = Number(DECISION.exec(id)?.[1] ?? 0);
    const b = d.barriers[depth];
    const title = b?.label.trim() || l.barrier(depth + 1);
    return {
      id,
      w: ADV_NODE_W,
      h: ADV_NODE_H,
      shape: "rect" as const,
      tone: "neutral" as const,
      title,
      aria: title,
    };
  });
  const edges: GraphEdgeView[] = shape.links.map((k) => {
    const depth = DECISION.exec(k.from)?.[1];
    const p = depth == null ? null : (d.barriers[Number(depth)]?.p ?? null);
    const valid = p != null && p >= 0 && p <= 1;
    const prob = k.failed === null ? null : !valid ? "?" : l.p(k.failed ? p : 1 - p);
    return {
      id: `${k.from}>${k.to}`,
      from: k.from,
      to: k.to,
      ...(k.failed === null ? {} : { label: `${k.failed ? l.fails : l.works} · ${prob}` }),
      tone:
        k.failed === null
          ? ("neutral" as const)
          : k.failed
            ? ("danger" as const)
            : ("success" as const),
      ...(k.failed !== null && !valid ? { dashed: true } : {}),
    };
  });
  return { nodes, edges };
}

export interface RbdGraphLabels {
  series: string;
  parallel: string;
  kOfN: (k: number, n: number) => string;
  /** Subtitle of a block once simulated. */
  failures: (v: number) => string;
}

/** The children of every node of the study diagram, and the nodes reached from its root. */
function rbdTree(spec: RbdSpec): { reach: string[]; children: Record<string, string[]> } {
  const byId = new Map(spec.nodes.map((n) => [n.id, n]));
  const children: Record<string, string[]> = {};
  const reach: string[] = [];
  const seen = new Set<string>();
  const visit = (id: string) => {
    if (seen.has(id)) return;
    const n = byId.get(id);
    if (!n) return;
    seen.add(id);
    reach.push(id);
    children[id] = n.children.filter((c) => byId.has(c));
    for (const c of children[id] ?? []) visit(c);
  };
  visit(spec.root_id);
  return { reach, children };
}

/** Ids of the nodes drawn for a study diagram. */
export function rbdNodeIds(spec: RbdSpec | null): string[] {
  return spec ? rbdTree(spec).reach : [];
}

export function rbdPositions(spec: RbdSpec | null): Record<string, GPoint> {
  if (!spec) return {};
  const { reach, children } = rbdTree(spec);
  return reach.length === 0 ? {} : layoutTree(spec.root_id, children);
}

/** The study diagram for the canvas (read-only), the blocks showing their mean failures once simulated. */
export function rbdGraph(
  spec: RbdSpec | null,
  result: SimulationResult | null,
  l: RbdGraphLabels,
): { nodes: GraphNodeView[]; edges: GraphEdgeView[] } {
  if (!spec) return { nodes: [], edges: [] };
  const { reach, children } = rbdTree(spec);
  const byId = new Map(spec.nodes.map((n) => [n.id, n]));
  const sim = new Map((result?.blocks ?? []).map((b) => [b.id, b]));
  const nodes: GraphNodeView[] = reach.flatMap((id) => {
    const n = byId.get(id);
    if (!n) return [];
    const kids = children[id] ?? [];
    const kind =
      n.node_type === "series"
        ? l.series
        : n.node_type === "parallel"
          ? n.k != null
            ? l.kOfN(n.k, kids.length)
            : l.parallel
          : null;
    const b = sim.get(id);
    const subtitle = kind ?? (b ? l.failures(b.mean_failures) : undefined);
    return [
      {
        id,
        w: ADV_NODE_W,
        h: ADV_NODE_H,
        shape: "rect" as const,
        tone: "neutral" as const,
        title: n.label,
        ...(subtitle ? { subtitle } : {}),
        aria: subtitle ? `${n.label} — ${subtitle}` : n.label,
      },
    ];
  });
  const edges: GraphEdgeView[] = reach.flatMap((id) =>
    (children[id] ?? []).map((c) => ({
      id: `${id}>${c}`,
      from: id,
      to: c,
      tone: "neutral" as const,
    })),
  );
  return { nodes, edges };
}
