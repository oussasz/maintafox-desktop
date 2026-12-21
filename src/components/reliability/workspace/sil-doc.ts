/**
 * The SIL workspace: the safety function the analyst is describing (the form of
 * `study/sil-defaults.ts`) and where each subsystem sits on the canvas. The engine computes from
 * the `SifInput` this derives (`inputOf`); the layout is stored beside it as an opaque
 * `workspace` and holds positions, result cards and notes only, so it never changes a result.
 * The function is a series chain (start, one box per subsystem in the order of the form, end):
 * moving a box changes the layout only, the order of the chain is the order of the form.
 * Pure functions: the canvas, the panel and the state hook call them, the tests exercise them.
 */
import {
  SIL_MAX_SUBSYSTEMS,
  type SifForm,
  type SubsystemForm,
  buildSifInput,
  formFromInput,
  newSifForm,
} from "@/components/reliability/study/sil-defaults";
import type { SavedSif, SifInput } from "@/services/reliability-model-service";

import {
  type GPoint,
  type GraphLayout,
  type WidgetSpecs,
  addText as addGraphText,
  addWidget as addGraphWidget,
  emptyGraphLayout,
  keepPositions,
  moveItems,
  parseGraphLayout,
  removeLayoutItems,
  resizeWidget,
} from "./graph-layout";
import { GRID, snap } from "./rbd-doc";

export const SIL_DOC_VERSION = 1;
/** A subsystem box (9 × 4 grid cells). */
export const SIL_NODE_W = 9 * GRID;
export const SIL_NODE_H = 4 * GRID;
/** The start and end terminals: a thin bar as high as a box. */
export const SIL_TERMINAL_W = GRID;
export const SIL_TERMINAL_H = SIL_NODE_H;
/** Distance between the centres of two neighbouring boxes of the chain. */
export const SIL_PITCH = SIL_NODE_W + 3 * GRID;
/** Distance between a terminal's centre and its neighbouring box's centre. */
export const SIL_TERMINAL_PITCH = 8 * GRID;

export const SIL_START = "start";
export const SIL_END = "end";

export type SilWidgetKind = "result" | "curve" | "details";
export const SIL_WIDGET_KINDS: readonly SilWidgetKind[] = ["result", "curve", "details"];
export const SIL_WIDGETS: WidgetSpecs<SilWidgetKind> = {
  result: { min: { w: 12 * GRID, h: 7 * GRID }, size: { w: 22 * GRID, h: 16 * GRID } },
  curve: { min: { w: 12 * GRID, h: 10 * GRID }, size: { w: 19 * GRID, h: 14 * GRID } },
  details: { min: { w: 14 * GRID, h: 6 * GRID }, size: { w: 34 * GRID, h: 12 * GRID } },
};

export type SilLayout = GraphLayout<SilWidgetKind>;

export function emptySilLayout(): SilLayout {
  return emptyGraphLayout(SIL_DOC_VERSION);
}

export function parseSilLayout(raw: unknown): SilLayout | null {
  return parseGraphLayout(raw, SIL_DOC_VERSION, SIL_WIDGETS);
}

/** Everything the analyst can change on the screen; the engine input and the canvas derive from it. */
export interface SilDraft {
  form: SifForm;
  layout: SilLayout;
}

/** The engine's input from the draft, `null` while it is not valid. The layout never enters it. */
export function inputOf(d: SilDraft): SifInput | null {
  return buildSifInput(d.form);
}

/** Ids of the subsystems, in chain order. */
export function chainKeys(d: SilDraft): string[] {
  return d.form.subsystems.map((s) => s.key);
}

/** Edges of the chain: start → first box → … → last box → end. */
export function chainEdges(keys: readonly string[]): { id: string; from: string; to: string }[] {
  const nodes = [SIL_START, ...keys, SIL_END];
  return nodes.slice(1).map((to, i) => {
    const from = nodes[i] as string;
    return { id: `${from}>${to}`, from, to };
  });
}

// ── Positions ────────────────────────────────────────────────────────────────────────────────

/** The chain laid out left to right on the grid. */
export function chainPositions(keys: readonly string[]): Record<string, GPoint> {
  const out: Record<string, GPoint> = { [SIL_START]: { x: 0, y: 0 } };
  keys.forEach((k, i) => {
    out[k] = { x: snap(SIL_TERMINAL_PITCH + i * SIL_PITCH), y: 0 };
  });
  out[SIL_END] = {
    x: snap(SIL_TERMINAL_PITCH + Math.max(0, keys.length - 1) * SIL_PITCH + SIL_TERMINAL_PITCH),
    y: 0,
  };
  return out;
}

/**
 * Gives every node of the chain a position and drops the ones of nodes that are gone. Without any
 * stored position the chain is laid out whole; a subsystem added later goes after the last one
 * placed, the terminals at either end. Returns the same layout when nothing changes.
 */
export function fillPositions(layout: SilLayout, keys: readonly string[]): SilLayout {
  const want = new Set<string>([SIL_START, SIL_END, ...keys]);
  const kept = keepPositions(layout, want);
  const missing = [...want].filter((id) => !kept.positions[id]);
  if (missing.length === 0) return kept;
  if (keys.every((k) => !kept.positions[k])) {
    return { ...kept, positions: { ...kept.positions, ...chainPositions(keys) } };
  }
  const positions = { ...kept.positions };
  const placed = keys.filter((k) => positions[k]).map((k) => positions[k] as GPoint);
  const last = placed.reduce((a, p) => (p.x >= a.x ? p : a), placed[0] as GPoint);
  keys
    .filter((k) => !positions[k])
    .forEach((k, j) => {
      positions[k] = { x: snap(last.x + (j + 1) * SIL_PITCH), y: snap(last.y) };
    });
  const subs = keys.map((k) => positions[k] as GPoint);
  if (!positions[SIL_START]) {
    const first = subs.reduce((a, p) => (p.x <= a.x ? p : a), subs[0] as GPoint);
    positions[SIL_START] = { x: snap(first.x - SIL_TERMINAL_PITCH), y: snap(first.y) };
  }
  if (!positions[SIL_END]) {
    const end = subs.reduce((a, p) => (p.x >= a.x ? p : a), subs[0] as GPoint);
    positions[SIL_END] = { x: snap(end.x + SIL_TERMINAL_PITCH), y: snap(end.y) };
  }
  return { ...kept, positions };
}

// ── Storage ──────────────────────────────────────────────────────────────────────────────────

/** Id of the i-th subsystem in the stored layout (the form's own keys are not stored). */
export const storedId = (i: number) => `s${i + 1}`;

/** The layout as it is stored: the boxes are named by their place in the chain. */
export function storedLayout(d: SilDraft): SilLayout {
  const positions: Record<string, GPoint> = {};
  for (const id of [SIL_START, SIL_END]) {
    const p = d.layout.positions[id];
    if (p) positions[id] = p;
  }
  d.form.subsystems.forEach((s, i) => {
    const p = d.layout.positions[s.key];
    if (p) positions[storedId(i)] = p;
  });
  return { ...d.layout, positions };
}

/** The draft a study opens with: its saved function and layout, else the defaults. */
export function draftFromModel(
  saved: SavedSif | null,
  names: { sensors: string; logic: string; finals: string },
): SilDraft {
  const form = saved ? formFromInput(saved.input) : newSifForm(names);
  const stored = parseSilLayout(saved?.workspace) ?? emptySilLayout();
  const positions: Record<string, GPoint> = {};
  for (const id of [SIL_START, SIL_END]) {
    const p = stored.positions[id];
    if (p) positions[id] = p;
  }
  form.subsystems.forEach((s, i) => {
    const p = stored.positions[storedId(i)];
    if (p) positions[s.key] = p;
  });
  return {
    form,
    layout: fillPositions(
      { ...stored, positions },
      form.subsystems.map((s) => s.key),
    ),
  };
}

// ── Editing the function ─────────────────────────────────────────────────────────────────────

export function updateForm(d: SilDraft, patch: Partial<Omit<SifForm, "subsystems">>): SilDraft {
  return { ...d, form: { ...d.form, ...patch } };
}

export function updateSubsystem(
  d: SilDraft,
  key: string,
  patch: Partial<Omit<SubsystemForm, "key">>,
): SilDraft {
  if (!d.form.subsystems.some((s) => s.key === key)) return d;
  return {
    ...d,
    form: {
      ...d.form,
      subsystems: d.form.subsystems.map((s) => (s.key === key ? { ...s, ...patch } : s)),
    },
  };
}

/** Adds a subsystem at the end of the chain, `at` its place on the canvas; none past the cap. */
export function addSubsystem(
  d: SilDraft,
  sub: SubsystemForm,
  at?: GPoint,
): { draft: SilDraft; key: string } | null {
  if (d.form.subsystems.length >= SIL_MAX_SUBSYSTEMS) return null;
  const subsystems = [...d.form.subsystems, sub];
  const grown: SilDraft = { ...d, form: { ...d.form, subsystems } };
  const layout =
    at && Number.isFinite(at.x) && Number.isFinite(at.y)
      ? {
          ...d.layout,
          positions: { ...d.layout.positions, [sub.key]: { x: snap(at.x), y: snap(at.y) } },
        }
      : d.layout;
  return {
    key: sub.key,
    draft: {
      ...grown,
      layout: fillPositions(
        layout,
        subsystems.map((s) => s.key),
      ),
    },
  };
}

/** Moves a subsystem one place along the chain; the two boxes swap places on the canvas. */
export function moveSubsystem(d: SilDraft, key: string, delta: -1 | 1): SilDraft {
  const list = d.form.subsystems;
  const i = list.findIndex((s) => s.key === key);
  const j = i + delta;
  const a = list[i];
  const b = list[j];
  if (i < 0 || !a || !b) return d;
  const subsystems = [...list];
  subsystems[i] = b;
  subsystems[j] = a;
  const pa = d.layout.positions[a.key];
  const pb = d.layout.positions[b.key];
  const positions = { ...d.layout.positions };
  if (pa && pb) {
    positions[a.key] = pb;
    positions[b.key] = pa;
  }
  return { form: { ...d.form, subsystems }, layout: { ...d.layout, positions } };
}

/**
 * Deletes subsystems (at least one stays), result cards and notes. Terminals and arrows are not
 * deleted.
 */
export function removeItems(d: SilDraft, ids: readonly string[]): SilDraft {
  const on = new Set(ids);
  const subsystems = [...d.form.subsystems];
  for (const s of d.form.subsystems) {
    if (on.has(s.key) && subsystems.length > 1) subsystems.splice(subsystems.indexOf(s), 1);
  }
  const layout = removeLayoutItems(d.layout, ids);
  if (subsystems.length === d.form.subsystems.length) {
    return layout === d.layout ? d : { ...d, layout };
  }
  const gone = d.form.subsystems.filter((s) => !subsystems.includes(s));
  const positions = { ...layout.positions };
  for (const s of gone) delete positions[s.key];
  return { form: { ...d.form, subsystems }, layout: { ...layout, positions } };
}

// ── Layout edits ─────────────────────────────────────────────────────────────────────────────

export function moveLayoutItems(
  d: SilDraft,
  ids: readonly string[],
  dx: number,
  dy: number,
): SilDraft {
  const layout = moveItems(d.layout, ids, dx, dy);
  return layout === d.layout ? d : { ...d, layout };
}

export function resizeLayoutWidget(d: SilDraft, id: string, w: number, h: number): SilDraft {
  return { ...d, layout: resizeWidget(d.layout, SIL_WIDGETS, id, w, h) };
}

export function addLayoutWidget(
  d: SilDraft,
  kind: SilWidgetKind,
  at: GPoint,
  withId?: string,
): { draft: SilDraft; id: string } {
  const r = addGraphWidget(d.layout, SIL_WIDGETS, kind, at.x, at.y, withId);
  return { id: r.id, draft: { ...d, layout: r.layout } };
}

export function addLayoutText(
  d: SilDraft,
  at: GPoint,
  text: string,
  withId?: string,
): { draft: SilDraft; id: string } {
  const r = addGraphText(d.layout, at.x, at.y, text, withId);
  return { id: r.id, draft: { ...d, layout: r.layout } };
}

/** The chain laid out again (cards and notes stay). */
export function relayoutChain(d: SilDraft): SilDraft {
  return {
    ...d,
    layout: { ...d.layout, positions: chainPositions(chainKeys(d)) },
  };
}
