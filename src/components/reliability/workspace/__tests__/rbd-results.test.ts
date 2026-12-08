import { beforeEach, describe, expect, it, vi } from "vitest";

import type { RbdResult, RbdSpec } from "@/services/reliability-model-service";

import {
  CURVE_POINTS,
  SIMULATION_TRIALS,
  calculateRbd,
  curveStats,
  trapezoidMean,
} from "../rbd-results";

const evaluate = vi.fn();
const simulate = vi.fn();

vi.mock("@/services/reliability-model-service", () => ({
  evaluateReliabilityStudyRbd: (input: unknown) => evaluate(input),
  simulateReliabilityStudySystem: (input: unknown) => simulate(input),
}));

/** One exponential block (λ = 1e-3 per hour) with a repair time of 10 h. */
const spec = {
  root_id: "b1",
  nodes: [
    {
      id: "b1",
      label: "B1",
      node_type: "block",
      children: [],
      k: null,
      source: { kind: "exponential", mtbf_hours: 1000 },
      group: null,
      mttr_hours: 10,
    },
  ],
} as unknown as RbdSpec;

/**
 * An engine for the one-block diagram: the block's reliability is the value it is given (a
 * "reliability" source), else exp(−t / 1000).
 */
function answer(input: { mission_hours: number; spec: RbdSpec }): RbdResult {
  const src = input.spec.nodes[0]?.source as { kind: string; value?: number } | null | undefined;
  const r =
    src?.kind === "reliability" ? (src.value as number) : Math.exp(-input.mission_hours / 1000);
  return {
    system_reliability: r,
    nodes: [{ id: "b1", node_type: "block", reliability: r }],
    issues: [],
  } as unknown as RbdResult;
}

const simBlocks = [{ id: "b1", label: "B1", beta: 1, eta: 1000, mttr_hours: 10 }];

describe("trapezoidMean / curveStats", () => {
  it("averages a piecewise-linear curve over its span", () => {
    expect(trapezoidMean([0, 10], [0, 1])).toBeCloseTo(0.5);
    expect(trapezoidMean([0, 5, 10], [0, 1, 1])).toBeCloseTo(0.75);
  });

  it("handles a single point and a zero span", () => {
    expect(trapezoidMean([4], [0.2])).toBe(0.2);
    expect(trapezoidMean([3, 3], [0.2, 0.4])).toBe(0.2);
  });

  it("summarises mean, max and min after t = 0", () => {
    const stats = curveStats([
      { t: 0, u: 0, blocks: {} },
      { t: 10, u: 0.2, blocks: {} },
      { t: 20, u: 0.6, blocks: {} },
    ]);
    expect(stats?.max).toBe(0.6);
    expect(stats?.min).toBe(0.2);
    expect(stats?.mean).toBeCloseTo(0.25);
  });

  it("has no stats without a point after 0", () => {
    expect(curveStats([{ t: 0, u: 0, blocks: {} }])).toBeNull();
  });
});

describe("calculateRbd", () => {
  beforeEach(() => {
    evaluate.mockReset();
    simulate.mockReset();
    evaluate.mockImplementation(async (input) => answer(input));
    simulate.mockResolvedValue({ availability: { mean: 0.99 }, blocks: simBlocks, issues: [] });
  });

  it("U(t) of a repairable exponential block settles near λ·MTTR / (1 + λ·MTTR) = 9,9·10⁻³", async () => {
    const res = await calculateRbd(7, 8760, spec);
    expect(res.curve).toHaveLength(CURVE_POINTS + 1);
    expect(res.curve[0]).toMatchObject({ t: 0, u: 0 });
    const last = res.curve[res.curve.length - 1];
    expect(last?.t).toBe(8760);
    expect(last?.u).toBeGreaterThan(0.0096);
    expect(last?.u).toBeLessThan(0.0102);
    expect(last?.blocks["b1"]).toBeCloseTo(last?.u as number, 12);
    expect(res.unrepaired).toEqual([]);
  });

  it("availability is 1 − mean U, the same figure as the stats", async () => {
    const res = await calculateRbd(7, 8760, spec);
    expect(res.stats).not.toBeNull();
    expect(res.availability).toBeCloseTo(1 - (res.stats?.mean as number), 12);
    expect(res.availability as number).toBeGreaterThan(0.99);
    expect(res.blockMean["b1"]).toBeCloseTo(res.stats?.mean as number, 6);
  });

  it("gives each block's availability to the engine as its reliability (no engine call without repair data)", async () => {
    await calculateRbd(7, 8760, spec);
    // the mission evaluation, then one combination per grid point
    expect(evaluate).toHaveBeenCalledTimes(1 + CURVE_POINTS);
    const combined = evaluate.mock.calls.slice(1).map((c) => c[0].spec.nodes[0].source);
    for (const src of combined) expect(src.kind).toBe("reliability");
  });

  it("runs the simulation with the fixed trials and seed", async () => {
    const res = await calculateRbd(7, 2000, spec);
    expect(simulate).toHaveBeenCalledWith(
      expect.objectContaining({ study_id: 7, trials: SIMULATION_TRIALS, seed: 1, spec }),
    );
    expect(res.simulation?.availability.mean).toBe(0.99);
    expect(res.simulationError).toBeNull();
  });

  it("a block with no repair time is not repaired: U is 1 − R and the block is listed", async () => {
    simulate.mockResolvedValue({
      availability: { mean: 0 },
      blocks: [],
      issues: [{ node_id: "b1", code: "needs_mttr" }],
    });
    const res = await calculateRbd(7, 2000, spec);
    expect(res.unrepaired).toEqual(["b1"]);
    const last = res.curve[res.curve.length - 1];
    expect(last?.u).toBeCloseTo(1 - Math.exp(-2), 9);
  });

  it("keeps the curve (without repair) when only the simulation fails", async () => {
    simulate.mockRejectedValue(new Error("boom"));
    const res = await calculateRbd(7, 2000, spec);
    expect(res.simulation).toBeNull();
    expect(res.simulationError).toBeInstanceOf(Error);
    expect(res.unrepaired).toEqual(["b1"]);
    expect(res.curve.length).toBeGreaterThan(1);
  });

  it("stops at the exact answer when the model has issues", async () => {
    evaluate.mockResolvedValue({
      system_reliability: null,
      nodes: [],
      issues: [{ code: "x" }],
    });
    const res = await calculateRbd(7, 2000, spec);
    expect(res.curve).toEqual([]);
    expect(res.stats).toBeNull();
    expect(res.availability).toBeNull();
    expect(evaluate).toHaveBeenCalledTimes(1);
    expect(simulate).not.toHaveBeenCalled();
  });

  it("rejects when the engine refuses the model", async () => {
    evaluate.mockRejectedValue(new Error("refused"));
    await expect(calculateRbd(7, 2000, spec)).rejects.toThrow("refused");
  });
});
