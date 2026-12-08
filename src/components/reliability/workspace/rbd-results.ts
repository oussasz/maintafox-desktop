/**
 * Σ Calculer for an RBD study: the existing engine is asked, nothing is computed here but the
 * summary of its answers. The exact evaluation (`evaluate_reliability_study_rbd`) gives the system
 * and every block over the mission (reliability R, no repair). The Monte Carlo simulation
 * (`simulate_reliability_study_system`, repairs from the MTTR of the blocks) gives the failure law
 * and the repair time each block was run with. From those, the point unavailability of every
 * repairable block over time is solved (`rbd-availability.ts`), and the engine combines them through
 * the diagram: U(t) = 1 − A(t) of the system, with its mean, maximum and minimum. Availability is
 * 1 − mean U, the same figure everywhere. A block with no repair time is not repaired (its A is R).
 */
import {
  type RbdResult,
  type RbdSpec,
  type SimulationResult,
  evaluateReliabilityStudyRbd,
  simulateReliabilityStudySystem,
} from "@/services/reliability-model-service";

import { blockAvailability } from "./rbd-availability";

/** Points of the curve after t = 0 (the engine is asked once per point). */
export const CURVE_POINTS = 24;
/** Parallel requests to the engine while the curve is computed. */
const CONCURRENCY = 4;
export const SIMULATION_TRIALS = 1000;

export interface CurvePoint {
  t: number;
  /** System unavailability 1 − A(t) (point availability of the repairable diagram). */
  u: number;
  /** 1 − A(t) of every block, by block id. */
  blocks: Record<string, number>;
}

export interface CurveStats {
  mean: number;
  max: number;
  min: number;
}

export interface CalcResult {
  mission: number;
  /** The engine's answer at the mission time: system, blocks, importance, issues. */
  exact: RbdResult;
  curve: CurvePoint[];
  stats: CurveStats | null;
  /** Time-average of 1 − A(t) of every block, by block id. */
  blockMean: Record<string, number>;
  /** System availability over the mission, 1 − mean U (null when there is no curve). */
  availability: number | null;
  /** Blocks left without repair in the curve (no repair time known), by block id. */
  unrepaired: string[];
  simulation: SimulationResult | null;
  /** The simulation could not run (error text of the engine), shown as a note. */
  simulationError: unknown;
  /** When it was computed (ms). */
  at: number;
}

/** Mean of a piecewise-linear curve over its time span. */
export function trapezoidMean(ts: readonly number[], us: readonly number[]): number {
  if (ts.length < 2) return us[0] ?? 0;
  let area = 0;
  for (let i = 1; i < ts.length; i++) {
    area +=
      (((us[i] as number) + (us[i - 1] as number)) / 2) *
      ((ts[i] as number) - (ts[i - 1] as number));
  }
  const span = (ts[ts.length - 1] as number) - (ts[0] as number);
  return span > 0 ? area / span : (us[0] ?? 0);
}

/** Mean, largest and smallest value of the curve after t = 0. */
export function curveStats(curve: readonly CurvePoint[]): CurveStats | null {
  const after = curve.filter((p) => p.t > 0);
  if (after.length === 0) return null;
  const us = after.map((p) => p.u);
  return {
    mean: trapezoidMean(
      curve.map((p) => p.t),
      curve.map((p) => p.u),
    ),
    max: Math.max(...us),
    min: Math.min(...us),
  };
}

async function inBatches<T, R>(
  items: readonly T[],
  size: number,
  run: (item: T) => Promise<R>,
): Promise<R[]> {
  const out: R[] = [];
  for (let i = 0; i < items.length; i += size) {
    out.push(...(await Promise.all(items.slice(i, i + size).map(run))));
  }
  return out;
}

/** Calculates the study's RBD. Rejects when the engine refuses the model; a failed simulation only sets `simulationError`. */
export async function calculateRbd(
  studyId: number,
  mission: number,
  spec: RbdSpec,
): Promise<CalcResult> {
  const exact = await evaluateReliabilityStudyRbd({
    study_id: studyId,
    mission_hours: mission,
    spec,
  });
  if (exact.issues.length > 0 || exact.system_reliability == null) {
    return {
      mission,
      exact,
      curve: [],
      stats: null,
      blockMean: {},
      availability: null,
      unrepaired: [],
      simulation: null,
      simulationError: null,
      at: Date.now(),
    };
  }
  const blockIds = exact.nodes.filter((n) => n.node_type === "block").map((n) => n.id);
  let simulation: SimulationResult | null = null;
  let simulationError: unknown = null;
  try {
    simulation = await simulateReliabilityStudySystem({
      study_id: studyId,
      mission_hours: mission,
      trials: SIMULATION_TRIALS,
      seed: 1,
      spec,
    });
  } catch (e) {
    simulationError = e;
  }
  const times = Array.from({ length: CURVE_POINTS }, (_, i) => (mission * (i + 1)) / CURVE_POINTS);
  // Point availability of each block that has a failure law and a repair time.
  const repaired = new Map<string, number[]>();
  for (const b of simulation?.blocks ?? []) {
    const a = blockAvailability(b.beta, b.eta, b.mttr_hours, mission, CURVE_POINTS);
    if (a) repaired.set(b.id, a);
  }
  const unrepaired = blockIds.filter((id) => !repaired.has(id));
  // Blocks with no repair time keep their reliability R(t) from the engine.
  const base =
    unrepaired.length > 0
      ? await inBatches(times, CONCURRENCY, async (t) =>
          t === mission
            ? exact
            : evaluateReliabilityStudyRbd({ study_id: studyId, mission_hours: t, spec }),
        )
      : null;
  const availabilityAt = (i: number, id: string): number =>
    repaired.get(id)?.[i] ??
    (base?.[i] as RbdResult).nodes.find((n) => n.id === id)?.reliability ??
    1;
  // Each block's A(t) goes to the engine as its "reliability": it combines them through the diagram.
  const systemAt = (i: number): Promise<number> => {
    if (repaired.size === 0 && base) return Promise.resolve(base[i]?.system_reliability ?? 1);
    const at = spec.nodes.map((n) =>
      n.node_type === "block"
        ? { ...n, source: { kind: "reliability" as const, value: availabilityAt(i, n.id) } }
        : n,
    );
    return evaluateReliabilityStudyRbd({
      study_id: studyId,
      mission_hours: times[i] as number,
      spec: { ...spec, nodes: at },
    }).then((a) => a.system_reliability ?? 1);
  };
  const systemA = await inBatches(
    times.map((_, i) => i),
    CONCURRENCY,
    systemAt,
  );
  const curve: CurvePoint[] = [
    { t: 0, u: 0, blocks: Object.fromEntries(blockIds.map((id) => [id, 0])) },
  ];
  times.forEach((t, i) => {
    curve.push({
      t,
      u: 1 - (systemA[i] as number),
      blocks: Object.fromEntries(blockIds.map((id) => [id, 1 - availabilityAt(i, id)])),
    });
  });
  const ts = curve.map((p) => p.t);
  const blockMean = Object.fromEntries(
    blockIds.map((id) => [
      id,
      trapezoidMean(
        ts,
        curve.map((p) => p.blocks[id] ?? 0),
      ),
    ]),
  );
  const stats = curveStats(curve);
  return {
    mission,
    exact,
    curve,
    stats,
    blockMean,
    availability: stats ? 1 - stats.mean : null,
    unrepaired,
    simulation,
    simulationError,
    at: Date.now(),
  };
}
