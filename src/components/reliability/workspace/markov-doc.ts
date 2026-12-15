/**
 * The Markov workspace: the model the analyst is drawing (architecture and unit times, or a typed
 * chain of states and transitions) and where each state sits on the canvas. The engine computes
 * from the `MarkovModelSpec` this derives (`specOf`); the layout is stored beside it as an opaque
 * `workspace` and holds positions, result blocks and notes only, so it never changes a result.
 * Pure functions: the canvas, the panel and the state hook call them, the tests exercise them.
 */
import {
  MAX_STATE_LABEL_CHARS,
  templateArchitecture,
  timeOk,
  unitTimesFrom,
} from "@/components/reliability/study/availability-defaults";
import type {
  EquipmentLife,
  MarkovChain,
  MarkovModelSpec,
  MarkovTemplate,
  SystemModel,
} from "@/services/reliability-model-service";

import {
  type GPoint,
  type GraphLayout,
  type WidgetSpecs,
  addText as addGraphText,
  addWidget as addGraphWidget,
  circlePositions,
  emptyGraphLayout,
  keepPositions,
  moveItems,
  parseGraphLayout,
  removeLayoutItems,
  resizeWidget,
  rowPositions,
} from "./graph-layout";
import { GRID, newId, snap } from "./rbd-doc";

export const MK_DOC_VERSION = 1;
/** A state (the same size as a block of the RBD, 7 × 3 grid cells). */
export const MK_NODE_W = 7 * GRID;
export const MK_NODE_H = 3 * GRID;
/** Distance between the centres of two neighbouring states of a generated chain. */
export const MK_PITCH = MK_NODE_W + 3 * GRID;

export type MarkovWidgetKind = "result" | "states";
export const MK_WIDGET_KINDS: readonly MarkovWidgetKind[] = ["result", "states"];
export const MK_WIDGETS: WidgetSpecs<MarkovWidgetKind> = {
  result: { min: { w: 6 * GRID, h: 5 * GRID }, size: { w: 13 * GRID, h: 8 * GRID } },
  states: { min: { w: 8 * GRID, h: 5 * GRID }, size: { w: 15 * GRID, h: 8 * GRID } },
};

export type MarkovLayout = GraphLayout<MarkovWidgetKind>;

export function emptyMarkovLayout(): MarkovLayout {
  return emptyGraphLayout(MK_DOC_VERSION);
}

export function parseMarkovLayout(raw: unknown): MarkovLayout | null {
  return parseGraphLayout(raw, MK_DOC_VERSION, MK_WIDGETS);
}

export interface StateRow {
  id: string;
  label: string;
  up: boolean;
}

export interface TransitionRow {
  key: string;
  from: string;
  to: string;
  /** Mean time before the transition, hours (the rate is 1 / hours). */
  hours: number | null;
}

/** Everything the analyst can change on the screen; the spec and the canvas derive from it. */
export interface MarkovDraft {
  template: MarkovTemplate;
  equipmentId: number | null;
  mut: number | null;
  mdt: number | null;
  crews: number;
  startPct: number | null;
  ccfPct: number | null;
  states: StateRow[];
  transitions: TransitionRow[];
  layout: MarkovLayout;
}

type Saved = NonNullable<SystemModel["markov"]>;

/** The first study equipment with recorded figures. */
export function firstWithFigures(equipment: EquipmentLife[]): EquipmentLife | null {
  return equipment.find((e) => e.mtbf_hours != null) ?? null;
}

export function chainRows(chain: MarkovChain | null | undefined): {
  states: StateRow[];
  transitions: TransitionRow[];
} {
  if (!chain) return { states: [], transitions: [] };
  return {
    states: chain.states.map((s) => ({ ...s })),
    transitions: chain.transitions.map((x) => ({
      key: newId("t"),
      from: x.from,
      to: x.to,
      hours: x.rate_per_hour > 0 ? 1 / x.rate_per_hour : null,
    })),
  };
}

/** The draft a study opens with: its saved model, else the first equipment with figures. */
export function draftFromModel(model: SystemModel | null, saved: Saved | null): MarkovDraft {
  const spec = saved?.spec ?? null;
  const equipment = model?.equipment ?? [];
  const eq =
    equipment.find((e) => e.equipment_id === spec?.source_equipment_id) ??
    firstWithFigures(equipment);
  const times = eq ? unitTimesFrom(eq) : { up: null, down: null };
  const rows = chainRows(spec?.custom);
  return {
    template: spec?.template ?? "single",
    equipmentId: spec ? (spec.source_equipment_id ?? null) : (eq?.equipment_id ?? null),
    mut: spec?.times?.mean_up_hours ?? (spec ? null : times.up),
    mdt: spec?.times?.mean_down_hours ?? (spec ? null : times.down),
    crews: Math.min(spec?.architecture?.crews ?? 1, 2),
    startPct: (spec?.architecture?.start_failure ?? 0) * 100,
    ccfPct: (spec?.architecture?.common_cause_beta ?? 0) * 100,
    states: rows.states,
    transitions: rows.transitions,
    layout: parseMarkovLayout(spec?.workspace) ?? emptyMarkovLayout(),
  };
}

/**
 * The engine's input from the draft, `null` while it is not valid (a time missing or out of
 * range, a typed chain without two states or with an arrow to itself). The layout rides along
 * (`withLayout`) only for what is saved: the live calculation never sees it.
 */
export function specOf(d: MarkovDraft, withLayout: boolean): MarkovModelSpec | null {
  const layout = withLayout ? { workspace: d.layout } : {};
  if (d.template === "custom") {
    const chain: MarkovChain = {
      states: d.states.map((s) => ({ id: s.id, label: s.label, up: s.up })),
      transitions: d.transitions.map((x) => ({
        from: x.from,
        to: x.to,
        rate_per_hour: timeOk(x.hours) ? 1 / x.hours : Number.NaN,
      })),
    };
    const ids = new Set(chain.states.map((s) => s.id));
    const valid =
      chain.states.length >= 2 &&
      chain.states.every((s) => s.label.trim().length > 0) &&
      chain.transitions.length > 0 &&
      chain.transitions.every(
        (x) =>
          Number.isFinite(x.rate_per_hour) && x.from !== x.to && ids.has(x.from) && ids.has(x.to),
      );
    return valid
      ? { template: d.template, custom: chain, source_equipment_id: null, ...layout }
      : null;
  }
  const arch = templateArchitecture(
    d.template,
    d.crews,
    (d.startPct ?? 0) / 100,
    (d.ccfPct ?? 0) / 100,
  );
  if (!arch || !timeOk(d.mut) || !timeOk(d.mdt)) return null;
  return {
    template: d.template,
    architecture: arch,
    times: { mean_up_hours: d.mut, mean_down_hours: d.mdt },
    source_equipment_id: d.equipmentId,
    ...layout,
  };
}

// ── Positions ────────────────────────────────────────────────────────────────────────────────

/** The states of the chain on screen: generated states in a row by number of failed units. */
export function autoPositions(ids: readonly string[], generated: boolean): Record<string, GPoint> {
  return generated ? rowPositions(ids, MK_PITCH) : circlePositions(ids, MK_NODE_W);
}

/**
 * Gives every state a position and drops the ones of states that are gone. Without any stored
 * position the chain is laid out whole; a state added later goes to `fallback` spots (below the
 * others). Returns the same layout when nothing changes.
 */
export function fillPositions(
  layout: MarkovLayout,
  ids: readonly string[],
  generated: boolean,
): MarkovLayout {
  const want = new Set(ids);
  let next = keepPositions(layout, want);
  const missing = ids.filter((id) => !next.positions[id]);
  if (missing.length === 0) return next;
  const known = Object.keys(next.positions);
  let add: Record<string, GPoint>;
  if (known.length === 0) {
    add = autoPositions(ids, generated);
  } else {
    // New states line up under the existing ones, next to each other.
    const maxY = Math.max(...Object.values(next.positions).map((p) => p.y));
    const minX = Math.min(...Object.values(next.positions).map((p) => p.x));
    add = {};
    missing.forEach((id, i) => {
      add[id] = { x: snap(minX + i * MK_PITCH), y: snap(maxY + MK_NODE_H + 3 * GRID) };
    });
  }
  const positions = { ...next.positions };
  for (const id of missing) positions[id] = add[id] as GPoint;
  next = { ...next, positions };
  return next;
}

// ── Editing the typed chain ──────────────────────────────────────────────────────────────────

/** The chain on screen as typed rows: what "Custom" starts from. */
export function toCustom(
  d: MarkovDraft,
  chain: MarkovChain | null,
  labelOf: (s: StateRow) => string,
): MarkovDraft {
  if (d.template === "custom") return d;
  const rows = chainRows(chain);
  return {
    ...d,
    template: "custom",
    equipmentId: null,
    states: rows.states.map((s) => ({ ...s, label: labelOf(s).slice(0, MAX_STATE_LABEL_CHARS) })),
    transitions: rows.transitions,
  };
}

export function addState(
  d: MarkovDraft,
  at: GPoint,
  label: string,
  up: boolean,
  withId?: string,
): { draft: MarkovDraft; id: string } {
  const id =
    withId ??
    newId(
      "m",
      d.states.map((s) => s.id),
    );
  return {
    id,
    draft: {
      ...d,
      states: [...d.states, { id, label: label.slice(0, MAX_STATE_LABEL_CHARS), up }],
      layout: {
        ...d.layout,
        positions: { ...d.layout.positions, [id]: { x: snap(at.x), y: snap(at.y) } },
      },
    },
  };
}

export function updateState(d: MarkovDraft, id: string, patch: Partial<StateRow>): MarkovDraft {
  return { ...d, states: d.states.map((s) => (s.id === id ? { ...s, ...patch } : s)) };
}

export function updateTransition(
  d: MarkovDraft,
  key: string,
  patch: Partial<Omit<TransitionRow, "key">>,
): MarkovDraft {
  return {
    ...d,
    transitions: d.transitions.map((x) => (x.key === key ? { ...x, ...patch } : x)),
  };
}

/** A transition from one state to another; one already there is not doubled, nor one to itself. */
export function addTransition(
  d: MarkovDraft,
  from: string,
  to: string,
  withKey?: string,
): { draft: MarkovDraft; key: string } | null {
  if (from === to || d.transitions.some((x) => x.from === from && x.to === to)) return null;
  const key =
    withKey ??
    newId(
      "t",
      d.transitions.map((x) => x.key),
    );
  return {
    key,
    draft: { ...d, transitions: [...d.transitions, { key, from, to, hours: null }] },
  };
}

/** Deletes states (and their transitions), transitions, result blocks and notes. */
export function removeItems(d: MarkovDraft, ids: readonly string[]): MarkovDraft {
  const on = new Set(ids);
  const custom = d.template === "custom";
  const states = custom ? d.states.filter((s) => !on.has(s.id)) : d.states;
  const gone = new Set(d.states.filter((s) => on.has(s.id) && custom).map((s) => s.id));
  const transitions = custom
    ? d.transitions.filter((x) => !on.has(x.key) && !gone.has(x.from) && !gone.has(x.to))
    : d.transitions;
  const layout = removeLayoutItems(d.layout, ids);
  const positions = { ...layout.positions };
  for (const id of gone) delete positions[id];
  const layoutOut = gone.size > 0 ? { ...layout, positions } : layout;
  return states === d.states && transitions === d.transitions && layoutOut === d.layout
    ? d
    : { ...d, states, transitions, layout: layoutOut };
}

// ── Layout edits ─────────────────────────────────────────────────────────────────────────────

export function moveLayoutItems(
  d: MarkovDraft,
  layout: MarkovLayout,
  ids: readonly string[],
  dx: number,
  dy: number,
): MarkovDraft {
  return { ...d, layout: moveItems(layout, ids, dx, dy) };
}

export function resizeLayoutWidget(
  d: MarkovDraft,
  layout: MarkovLayout,
  id: string,
  w: number,
  h: number,
): MarkovDraft {
  return { ...d, layout: resizeWidget(layout, MK_WIDGETS, id, w, h) };
}

export function addLayoutWidget(
  d: MarkovDraft,
  kind: MarkovWidgetKind,
  at: GPoint,
  withId?: string,
): { draft: MarkovDraft; id: string } {
  const r = addGraphWidget(d.layout, MK_WIDGETS, kind, at.x, at.y, withId);
  return { id: r.id, draft: { ...d, layout: r.layout } };
}

export function addLayoutText(
  d: MarkovDraft,
  at: GPoint,
  text: string,
  withId?: string,
): { draft: MarkovDraft; id: string } {
  const r = addGraphText(d.layout, at.x, at.y, text, withId);
  return { id: r.id, draft: { ...d, layout: r.layout } };
}

/** The same chain laid out again (blocks and notes stay). */
export function relayoutStates(
  d: MarkovDraft,
  ids: readonly string[],
  generated: boolean,
): MarkovDraft {
  return { ...d, layout: { ...d.layout, positions: autoPositions(ids, generated) } };
}
