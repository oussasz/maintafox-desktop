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

const spec = { root: { type: "block", id: "b1" } } as unknown as RbdSpec;

/** An engine whose block follows R(t) = exp(−t / 1000). */
function answer(input: { mission_hours: number }): RbdResult {
  const r = Math.exp(-input.mission_hours / 1000);
  return {
    system_reliability: r,
    nodes: [{ id: "b1", node_type: "block", reliability: r }],
    issues: [],
  } as unknown as RbdResult;
}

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
    simulate.mockResolvedValue({ availability: 0.97 });
  });

  it("builds U(t) = 1 − R(t) on a grid ending at the mission", async () => {
    const res = await calculateRbd(7, 2000, spec);
    expect(res.curve).toHaveLength(CURVE_POINTS + 1);
    expect(res.curve[0]).toMatchObject({ t: 0, u: 0 });
    const last = res.curve[res.curve.length - 1];
    expect(last?.t).toBe(2000);
    expect(last?.u).toBeCloseTo(1 - Math.exp(-2));
    expect(last?.blocks["b1"]).toBeCloseTo(1 - Math.exp(-2));
    expect(res.blockMean["b1"]).toBeGreaterThan(0);
    expect(res.stats?.max).toBeCloseTo(last?.u as number);
  });

  it("asks the exact engine once more per grid point but reuses the mission answer", async () => {
    await calculateRbd(7, 2000, spec);
    expect(evaluate).toHaveBeenCalledTimes(CURVE_POINTS);
  });

  it("runs the simulation with the fixed trials and seed", async () => {
    const res = await calculateRbd(7, 2000, spec);
    expect(simulate).toHaveBeenCalledWith(
      expect.objectContaining({ study_id: 7, trials: SIMULATION_TRIALS, seed: 1, spec }),
    );
    expect(res.simulation).toEqual({ availability: 0.97 });
    expect(res.simulationError).toBeNull();
  });

  it("keeps the exact result when only the simulation fails", async () => {
    simulate.mockRejectedValue(new Error("boom"));
    const res = await calculateRbd(7, 2000, spec);
    expect(res.simulation).toBeNull();
    expect(res.simulationError).toBeInstanceOf(Error);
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
    expect(evaluate).toHaveBeenCalledTimes(1);
    expect(simulate).not.toHaveBeenCalled();
  });

  it("rejects when the engine refuses the model", async () => {
    evaluate.mockRejectedValue(new Error("refused"));
    await expect(calculateRbd(7, 2000, spec)).rejects.toThrow("refused");
  });
});
