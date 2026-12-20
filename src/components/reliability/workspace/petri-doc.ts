/**
 * The Petri workspace: the redundancy model the analyst parameterises (units, units needed, mode,
 * crews, life, repair, simulated time) and where each place and transition of the generated net
 * sits on the canvas. The net itself is not drawn by hand: its places, transitions and arcs follow
 * from the architecture (`petriNet`). The simulation computes from the `PetriModelSpec` this
 * derives (`specOf`); the layout is stored beside it as an opaque `workspace` and holds positions,
 * result cards and notes only, so it never changes a result.
 * Pure functions: the canvas, the panel and the state hook call them, the tests exercise them.
 */
import {
  PETRI_DEFAULT_SEED,
  PETRI_DEFAULT_TRIALS,
  PETRI_MAX_TRIALS,
  PETRI_MIN_TRIALS,
  timeOk,
  unitTimesFrom,
  usableFit,
} from "@/components/reliability/study/availability-defaults";
import type {
  Architecture,
  PetriModelSpec,
  SystemModel,
  UnitLife,
} from "@/services/reliability-model-service";

import {
  type GPoint,
  type GraphLayout,
  type WidgetSpecs,
  addText as addGraphText,
  addWidget as addGraphWidget,
  emptyGraphLayout,
  keepPositions,
  parseGraphLayout,
  removeLayoutItems,
} from "./graph-layout";
import { firstWithFigures } from "./markov-doc";
import { GRID, snap } from "./rbd-doc";

export const PT_DOC_VERSION = 1;
/** A place (a circle, 5 grid cells across). */
export const PT_PLACE_D = 5 * GRID;
/** A transition (a bar): height, and width of a timed and of an immediate one. */
export const PT_BAR_H = 2 * GRID;
export const PT_TIMED_W = 10;
export const PT_IMMEDIATE_W = 6;

export type PetriWidgetKind = "result" | "details";
export const PT_WIDGET_KINDS: readonly PetriWidgetKind[] = ["result", "details"];
export const PT_WIDGETS: WidgetSpecs<PetriWidgetKind> = {
  result: { min: { w: 8 * GRID, h: 6 * GRID }, size: { w: 14 * GRID, h: 10 * GRID } },
  details: { min: { w: 8 * GRID, h: 5 * GRID }, size: { w: 16 * GRID, h: 8 * GRID } },
};

export type PetriLayout = GraphLayout<PetriWidgetKind>;

export function emptyPetriLayout(): PetriLayout {
  return emptyGraphLayout(PT_DOC_VERSION);
}

/** Reads a stored layout; anything that is not a layout of this version gives `null`. */
export function parsePetriLayout(raw: unknown): PetriLayout | null {
  return parseGraphLayout(raw, PT_DOC_VERSION, PT_WIDGETS);
}

// ── The net ──────────────────────────────────────────────────────────────────────────────────

export type PlaceId = "run" | "wait" | "rep" | "crews" | "sb";
export type TransitionId =
  | "failure"
  | "ccf"
  | "startRepair"
  | "endRepair"
  | "start"
  | "failedStart";

export interface PetriPlace {
  id: PlaceId;
  /** Suffix of the name's text (`rams.availability.petri.net.*`). */
  nameKey: string;
  /** Tokens of the initial marking. */
  tokens: number;
}

export interface PetriTransition {
  id: TransitionId;
  nameKey: string;
  /** Takes time (a filled bar); an immediate one fires as soon as it is enabled. */
  timed: boolean;
  /** Where the name is written, so that it does not run over an arc. */
  labelAt: "above" | "below" | "right";
}

export interface PetriArc {
  id: string;
  from: string;
  to: string;
  /** Fixed bend of the arc (negative: above its direction), for a long return arc. */
  bend?: number;
}

export interface PetriNet {
  places: PetriPlace[];
  transitions: PetriTransition[];
  arcs: PetriArc[];
}

export const arcId = (from: string, to: string) => `${from}>${to}`;

/**
 * The net of an architecture. Places: running, waiting for a crew, in repair, free crews, and
 * standby (cold standby only). Transitions: failure, common cause (β > 0), start of repair, end of
 * repair, and start / failed start (cold standby; failed start when a start can fail). The arcs
 * join them as the simulation moves its tokens.
 */
export function petriNet(arch: Architecture): PetriNet {
  const standby = arch.mode === "standby";
  const ccf = arch.common_cause_beta > 0;
  const failedStart = standby && arch.start_failure > 0;
  const places: PetriPlace[] = [
    { id: "run", nameKey: "running", tokens: standby ? arch.required : arch.units },
    { id: "wait", nameKey: "waiting", tokens: 0 },
    { id: "rep", nameKey: "inRepair", tokens: 0 },
    { id: "crews", nameKey: "crews", tokens: arch.crews },
  ];
  if (standby) places.push({ id: "sb", nameKey: "standby", tokens: arch.units - arch.required });
  const transitions: PetriTransition[] = [
    { id: "failure", nameKey: "failure", timed: true, labelAt: "above" },
  ];
  if (ccf) transitions.push({ id: "ccf", nameKey: "commonCause", timed: true, labelAt: "above" });
  transitions.push(
    { id: "startRepair", nameKey: "startRepair", timed: false, labelAt: "above" },
    { id: "endRepair", nameKey: "endRepair", timed: true, labelAt: "right" },
  );
  if (standby) {
    transitions.push({ id: "start", nameKey: "start", timed: false, labelAt: "below" });
    if (failedStart)
      transitions.push({
        id: "failedStart",
        nameKey: "failedStart",
        timed: false,
        labelAt: "above",
      });
  }
  const pairs: [string, string][] = [
    ["run", "failure"],
    ["failure", "wait"],
  ];
  if (ccf) pairs.push(["run", "ccf"], ["ccf", "wait"]);
  pairs.push(
    ["wait", "startRepair"],
    ["crews", "startRepair"],
    ["startRepair", "rep"],
    ["rep", "endRepair"],
    ["endRepair", "crews"],
  );
  if (standby) {
    pairs.push(["endRepair", "sb"], ["sb", "start"], ["start", "run"]);
    if (failedStart) pairs.push(["sb", "failedStart"], ["failedStart", "wait"]);
  } else {
    pairs.push(["endRepair", "run"]);
  }
  const arcs: PetriArc[] = pairs.map(([from, to]) => ({
    id: arcId(from, to),
    from,
    to,
    // The repaired unit goes back over the whole net: the arc bends above it.
    ...(from === "endRepair" && to === "run" ? { bend: -4 * GRID } : {}),
  }));
  return { places, transitions, arcs };
}

/** Ids of the movable nodes of a net: its places and its transitions. */
export function netNodeIds(net: PetriNet): string[] {
  return [...net.places.map((p) => p.id), ...net.transitions.map((x) => x.id)];
}

// ── Positions ────────────────────────────────────────────────────────────────────────────────

/** Where each node sat in the former drawing of the net (a 680 × 300 view), before scaling. */
const DIAGRAM: Record<string, readonly [number, number]> = {
  run: [70, 110],
  wait: [300, 110],
  rep: [500, 110],
  crews: [400, 225],
  sb: [300, 225],
  failure: [185, 110],
  ccf: [185, 40],
  startRepair: [400, 110],
  endRepair: [570, 110],
  start: [150, 225],
  failedStart: [215, 175],
};
/** The drawing scaled up to the size of the nodes of the canvas. */
const SCALE = 1.8;

/** Default centre of each given node (an id the net does not know gets none). */
export function defaultPositions(ids: readonly string[]): Record<string, GPoint> {
  const out: Record<string, GPoint> = {};
  for (const id of ids) {
    const p = DIAGRAM[id];
    if (p) out[id] = { x: snap(p[0] * SCALE), y: snap(p[1] * SCALE) };
  }
  return out;
}

/**
 * Gives every node a position (the stored one, else its default) and drops the positions of nodes
 * the net no longer has. Returns the same layout when nothing changes.
 */
export function fillPositions(layout: PetriLayout, ids: readonly string[]): PetriLayout {
  const kept = keepPositions(layout, new Set(ids));
  const missing = ids.filter((id) => !kept.positions[id]);
  if (missing.length === 0) return kept;
  return { ...kept, positions: { ...kept.positions, ...defaultPositions(missing) } };
}

// ── The draft ────────────────────────────────────────────────────────────────────────────────

export type LifeSource = "fit" | "equipment" | "typed";

/** Everything the analyst can change on the screen; the spec and the canvas derive from it. */
export interface PetriDraft {
  mode: Architecture["mode"];
  units: number;
  required: number;
  crews: number;
  startPct: number | null;
  ccfPct: number | null;
  source: LifeSource;
  equipmentId: number | null;
  /** Mean up time of a unit, hours (typed, or from the equipment). */
  mut: number | null;
  mdt: number | null;
  /** Simulated time, hours. */
  mission: number | null;
  trials: number | null;
  seed: number | null;
  layout: PetriLayout;
}

type Saved = NonNullable<SystemModel["petri"]>;

/** The architecture of the draft: units needed and crews are kept within the units. */
export function archOf(d: PetriDraft): Architecture {
  return {
    mode: d.mode,
    units: d.units,
    required: Math.min(d.required, d.units - 1),
    crews: Math.min(d.crews, d.units),
    start_failure: d.mode === "standby" ? (d.startPct ?? 0) / 100 : 0,
    common_cause_beta: d.mode === "active" ? (d.ccfPct ?? 0) / 100 : 0,
  };
}

export function trialsOk(trials: number | null): trials is number {
  return trials != null && trials >= PETRI_MIN_TRIALS && trials <= PETRI_MAX_TRIALS;
}

/** The unit life of the draft, `null` while it is not usable. `fit` is the study's usable fit. */
export function lifeOf(d: PetriDraft, fit: [number, number] | null): UnitLife | null {
  if (d.source === "fit") return fit ? { kind: "weibull", beta: fit[0], eta: fit[1] } : null;
  return timeOk(d.mut) ? { kind: "exponential", mean_up_hours: d.mut } : null;
}

/**
 * The simulation's input from the draft, `null` while it is not valid (a time missing or out of
 * range, trials out of range). The layout rides along (`withLayout`) only for what is saved: the
 * calculation and its comparison key never see it.
 */
export function specOf(
  d: PetriDraft,
  fit: [number, number] | null,
  withLayout: boolean,
): PetriModelSpec | null {
  const life = lifeOf(d, fit);
  if (!life || !timeOk(d.mdt) || d.mission == null || !(d.mission > 0)) return null;
  if (!trialsOk(d.trials) || d.seed == null) return null;
  return {
    architecture: archOf(d),
    life,
    mean_down_hours: d.mdt,
    mission_hours: d.mission,
    trials: d.trials,
    seed: Math.max(0, Math.round(d.seed)),
    life_from_study_fit: d.source === "fit",
    source_equipment_id: d.source === "equipment" ? d.equipmentId : null,
    ...(withLayout ? { workspace: d.layout } : {}),
  };
}

/** A spec without its layout, to compare what the simulation computes from. */
export function stripLayout(spec: PetriModelSpec): PetriModelSpec {
  const rest = { ...spec };
  delete rest.workspace;
  return rest;
}

/** The draft a study opens with: its saved model, else the first equipment with figures. */
export function draftFromModel(
  model: SystemModel | null,
  saved: Saved | null,
  defaultMission: number,
): PetriDraft {
  const ss = saved?.spec ?? null;
  const equipment = model?.equipment ?? [];
  // A fit the simulation cannot use as a life (shape outside 0.1–20) is not offered.
  const fit = usableFit(model?.fit);
  const eq =
    equipment.find((e) => e.equipment_id === ss?.source_equipment_id) ??
    firstWithFigures(equipment);
  const times = eq ? unitTimesFrom(eq) : { up: null, down: null };
  const source: LifeSource = ss
    ? ss.life_from_study_fit
      ? fit
        ? "fit"
        : "typed"
      : ss.source_equipment_id != null
        ? "equipment"
        : "typed"
    : fit
      ? "fit"
      : eq
        ? "equipment"
        : "typed";
  return {
    mode: ss?.architecture.mode ?? "active",
    units: ss?.architecture.units ?? 2,
    required: ss?.architecture.required ?? 1,
    crews: ss?.architecture.crews ?? 1,
    startPct: (ss?.architecture.start_failure ?? 0) * 100,
    ccfPct: (ss?.architecture.common_cause_beta ?? 0) * 100,
    source,
    equipmentId: ss ? (ss.source_equipment_id ?? null) : (eq?.equipment_id ?? null),
    mut: ss?.life.kind === "exponential" ? ss.life.mean_up_hours : times.up,
    mdt: ss?.mean_down_hours ?? times.down,
    mission: ss?.mission_hours ?? defaultMission,
    trials: ss?.trials ?? PETRI_DEFAULT_TRIALS,
    seed: ss?.seed ?? PETRI_DEFAULT_SEED,
    layout: parsePetriLayout(ss?.workspace) ?? emptyPetriLayout(),
  };
}

// ── Layout edits ─────────────────────────────────────────────────────────────────────────────

export function addLayoutWidget(
  d: PetriDraft,
  kind: PetriWidgetKind,
  at: GPoint,
  withId?: string,
): { draft: PetriDraft; id: string } {
  const r = addGraphWidget(d.layout, PT_WIDGETS, kind, at.x, at.y, withId);
  return { id: r.id, draft: { ...d, layout: r.layout } };
}

export function addLayoutText(
  d: PetriDraft,
  at: GPoint,
  text: string,
  withId?: string,
): { draft: PetriDraft; id: string } {
  const r = addGraphText(d.layout, at.x, at.y, text, withId);
  return { id: r.id, draft: { ...d, layout: r.layout } };
}

/** Deletes result cards and notes; the places and transitions of the net stay. */
export function removeItems(d: PetriDraft, ids: readonly string[]): PetriDraft {
  const layout = removeLayoutItems(d.layout, ids);
  return layout === d.layout ? d : { ...d, layout };
}

/** The net laid out again (cards and notes stay). */
export function relayoutNet(d: PetriDraft, ids: readonly string[]): PetriDraft {
  return { ...d, layout: { ...d.layout, positions: defaultPositions(ids) } };
}
