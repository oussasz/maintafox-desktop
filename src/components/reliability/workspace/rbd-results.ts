/**
 * Σ Calculer for an RBD study: the existing engine is asked, nothing is computed here but the
 * summary of its answers. The exact evaluation (`evaluate_reliability_study_rbd`) gives the system
 * and every block over the mission; asked again over a grid of times it gives the curve
 * U(t) = 1 − R(t) (no repair) with its mean, maximum and minimum; the Monte Carlo simulation
 * (`simulate_reliability_study_system`, repairs from the MTTR of the blocks) gives the availability.
 */
import {
  type RbdResult,
  type RbdSpec,
  type SimulationResult,
  evaluateReliabilityStudyRbd,
  simulateReliabilityStudySystem,
} from "@/services/reliability-model-service";

/** Points of the curve after t = 0 (the engine is asked once per point). */
export const CURVE_POINTS = 24;
/** Parallel requests to the engine while the curve is computed. */
const CONCURRENCY = 4;
export const SIMULATION_TRIALS = 1000;

export interface CurvePoint {
  t: number;
  /** System unavailability 1 − R(t). */
  u: number;
  /** 1 − R(t) of every block, by block id. */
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
  /** Time-average of 1 − R(t) of every block, by block id. */
  blockMean: Record<string, number>;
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
      simulation: null,
      simulationError: null,
      at: Date.now(),
    };
  }
  const blockIds = exact.nodes.filter((n) => n.node_type === "block").map((n) => n.id);
  const times = Array.from({ length: CURVE_POINTS }, (_, i) => (mission * (i + 1)) / CURVE_POINTS);
  const answers = await inBatches(times, CONCURRENCY, async (t) => {
    // The last point is the exact evaluation already in hand.
    if (t === mission) return exact;
    return evaluateReliabilityStudyRbd({ study_id: studyId, mission_hours: t, spec });
  });
  const curve: CurvePoint[] = [
    { t: 0, u: 0, blocks: Object.fromEntries(blockIds.map((id) => [id, 0])) },
  ];
  times.forEach((t, i) => {
    const a = answers[i] as RbdResult;
    curve.push({
      t,
      u: 1 - (a.system_reliability ?? 1),
      blocks: Object.fromEntries(
        blockIds.map((id) => [id, 1 - (a.nodes.find((n) => n.id === id)?.reliability ?? 1)]),
      ),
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
  return {
    mission,
    exact,
    curve,
    stats: curveStats(curve),
    blockMean,
    simulation,
    simulationError,
    at: Date.now(),
  };
}
