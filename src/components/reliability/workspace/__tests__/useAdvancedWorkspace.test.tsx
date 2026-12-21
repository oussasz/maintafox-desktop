import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type * as Svc from "@/services/reliability-model-service";
import type { RbdSpec } from "@/services/reliability-model-service";

const mocks = vi.hoisted(() => ({ simulate: vi.fn(), tree: vi.fn() }));

vi.mock("@/services/reliability-model-service", async (orig) => ({
  ...(await orig<typeof Svc>()),
  simulateReliabilityStudySystem: mocks.simulate,
  evaluateReliabilityEventTree: mocks.tree,
}));

import { useAdvancedWorkspace } from "../useAdvancedWorkspace";

const rbd: RbdSpec = {
  root_id: "s1",
  nodes: [
    {
      id: "s1",
      label: "Ligne",
      node_type: "series",
      children: ["a"],
      k: null,
      source: null,
      group: null,
      mttr_hours: null,
    },
    {
      id: "a",
      label: "Pompe",
      node_type: "block",
      children: [],
      k: null,
      source: null,
      group: null,
      mttr_hours: null,
    },
  ],
};

const SIM = {
  trials: 10000,
  seed: 1,
  mission_hours: 8760,
  availability: { mean: 0.98, p05: 0.97, p50: 0.98, p95: 0.99 },
  system_failures: { mean: 2, p05: 0, p50: 2, p95: 4 },
  downtime_hours: { mean: 150, p05: 90, p50: 150, p95: 220 },
  cost: null,
  mission_reliability: 0.3,
  blocks: [],
  issues: [],
};
const TREE = {
  sequences: [
    { index: 0, failed: [false], consequence: null, probability: 0.9, frequency_per_year: 0.45 },
    { index: 1, failed: [true], consequence: null, probability: 0.1, frequency_per_year: 0.05 },
  ],
  total_frequency_per_year: 0.5,
};

type Props = { rbd: RbdSpec | null; mission: number | null };
const setup = (props: Props = { rbd, mission: 8760 }) =>
  renderHook(
    (p: Props) => useAdvancedWorkspace({ studyId: 1, editable: true, equipment: [], ...p }),
    {
      initialProps: props,
    },
  );

beforeEach(() => {
  vi.clearAllMocks();
  mocks.simulate.mockResolvedValue(SIM);
  mocks.tree.mockResolvedValue(TREE);
});

describe("useAdvancedWorkspace", () => {
  it("opens on the simulation with the default number of trials and calculates nothing by itself", async () => {
    const { result: r } = setup();
    expect(r.current.tool).toBe("simulation");
    expect(r.current.params.trials).toBe(10000);
    expect(r.current.canCalculate).toBe(true);
    expect(Object.keys(r.current.layout.positions).sort()).toEqual(["a", "s1"]);
    await new Promise((res) => setTimeout(res, 30));
    expect(mocks.simulate).not.toHaveBeenCalled();
  });

  it("cannot calculate without a diagram or a mission", () => {
    expect(setup({ rbd: null, mission: 8760 }).result.current.canCalculate).toBe(false);
    expect(setup({ rbd, mission: null }).result.current.canCalculate).toBe(false);
  });

  it("runs the simulation on the live diagram, puts the result blocks on the canvas, and marks the result out of date when an input changes", async () => {
    const { result: r } = setup();
    let ok = false;
    await act(async () => {
      ok = await r.current.calculate();
    });
    expect(ok).toBe(true);
    expect(mocks.simulate).toHaveBeenCalledWith(
      expect.objectContaining({
        study_id: 1,
        mission_hours: 8760,
        trials: 10000,
        seed: null,
        spec: rbd,
      }),
    );
    expect(r.current.simResult).toEqual(SIM);
    expect(r.current.stale).toBe(false);
    expect(r.current.layout.widgets.map((w) => w.kind)).toEqual(["result", "table"]);
    act(() => r.current.setParams({ trials: 500 }));
    expect(r.current.stale).toBe(true);
    expect(r.current.simResult).toEqual(SIM);
  });

  it("keeps the parameters, the tree and the result when the tool is switched and back", async () => {
    const { result: r } = setup();
    act(() => r.current.setParams({ seed: 42 }));
    await act(async () => {
      await r.current.calculate();
    });
    act(() => r.current.setTool("event_tree"));
    act(() => {
      r.current.editTree((d) => ({ ...d, initiator: "Fuite" }));
    });
    act(() => r.current.setTool("simulation"));
    expect(r.current.params.seed).toBe(42);
    expect(r.current.simResult).toEqual(SIM);
    act(() => r.current.setTool("event_tree"));
    expect(r.current.tree.initiator).toBe("Fuite");
  });

  it("clears the error of a failed run and says so, without a result", async () => {
    mocks.simulate.mockRejectedValue(new Error("boom"));
    const { result: r } = setup();
    await act(async () => {
      expect(await r.current.calculate()).toBe(false);
    });
    expect(r.current.calcStatus).toBe("error");
    expect(r.current.evalError).toBeInstanceOf(Error);
    expect(r.current.simResult).toBeNull();
  });

  describe("event tree", () => {
    const build = (r: ReturnType<typeof setup>["result"]) => {
      act(() => r.current.setTool("event_tree"));
      act(() => {
        r.current.editTree((d) => ({ ...d, initiator: "Fuite", frequency: 0.5 }));
      });
      act(() => {
        r.current.addBarrierItem("Détection");
      });
    };

    const setP = (r: ReturnType<typeof setup>["result"], p: number) =>
      act(() =>
        r.current.editTree((d) => ({ ...d, barriers: d.barriers.map((b) => ({ ...b, p })) })),
      );

    it("shows no tree result once the tree changed", async () => {
      const { result: r } = setup();
      build(r);
      setP(r, 0.1);
      await act(async () => {
        await r.current.calculate();
      });
      expect(r.current.treeResult).toEqual(TREE);
      expect(r.current.stale).toBe(false);
      setP(r, 0.2);
      expect(r.current.treeResult).toBeNull();
      expect(r.current.stale).toBe(false);
    });

    it("a valid calculation puts the result blocks on the canvas without an undo step, and keeps redo", async () => {
      const { result: r } = setup();
      build(r);
      setP(r, 0.1);
      setP(r, 0.2);
      // Back to the valid p = 0.1, so a redo step exists; calculating must not drop it.
      act(() => r.current.undo());
      expect(r.current.canRedo).toBe(true);
      expect(r.current.layout.widgets).toHaveLength(0);
      await act(async () => {
        await r.current.calculate();
      });
      expect(r.current.layout.widgets.length).toBeGreaterThan(0);
      expect(r.current.canRedo).toBe(true);
      // The first undo goes back over the typed values, not over the result blocks.
      act(() => r.current.undo());
      expect(r.current.tree.barriers[0]?.p).toBeNull();
    });

    it("calculating an incomplete tree changes nothing and keeps redo", async () => {
      const { result: r } = setup();
      build(r);
      setP(r, 0.1);
      act(() => r.current.undo());
      expect(r.current.canRedo).toBe(true);
      await act(async () => {
        expect(await r.current.calculate()).toBe(false);
      });
      expect(r.current.canRedo).toBe(true);
      expect(r.current.layout.widgets).toHaveLength(0);
    });

    it("is incomplete until the barrier has a probability, then calculates with the engine input", async () => {
      const { result: r } = setup();
      build(r);
      expect(r.current.treeIssue).toBe("needProbability");
      expect(r.current.canCalculate).toBe(false);
      const key = r.current.tree.barriers[0]?.key as string;
      expect(r.current.selection).toEqual([key]);
      act(() =>
        r.current.editTree((d) => ({
          ...d,
          barriers: d.barriers.map((b) => ({ ...b, p: 0.1 })),
        })),
      );
      expect(r.current.canCalculate).toBe(true);
      await act(async () => {
        await r.current.calculate();
      });
      expect(mocks.tree).toHaveBeenCalledWith({
        initiating_event: "Fuite",
        frequency_per_year: 0.5,
        barriers: [{ label: "Détection", failure_probability: 0.1 }],
        consequences: [null, null],
      });
      expect(r.current.treeResult).toEqual(TREE);
      expect(r.current.stale).toBe(false);
    });

    it("undoes and redoes the edits, and removes a barrier with the selection", async () => {
      const { result: r } = setup();
      build(r);
      expect(r.current.canUndo).toBe(true);
      act(() => r.current.undo());
      expect(r.current.tree.barriers).toHaveLength(0);
      act(() => r.current.redo());
      expect(r.current.tree.barriers).toHaveLength(1);
      // The selection went with the undone barrier: pick it again.
      act(() => r.current.select([r.current.tree.barriers[0]?.key as string]));
      act(() => r.current.removeItems());
      expect(r.current.tree.barriers).toHaveLength(0);
      expect(r.current.selection).toEqual([]);
    });

    it("refuses a seventh barrier", () => {
      const { result: r } = setup();
      act(() => r.current.setTool("event_tree"));
      for (let i = 0; i < 6; i++) act(() => void r.current.addBarrierItem(`B${i}`));
      let added = true;
      act(() => {
        added = r.current.addBarrierItem("B7");
      });
      expect(added).toBe(false);
      expect(r.current.tree.barriers).toHaveLength(6);
    });

    it("lights a barrier in all its branches and maps a pick on the canvas back to it", () => {
      const { result: r } = setup();
      act(() => r.current.setTool("event_tree"));
      for (let i = 0; i < 3; i++) act(() => void r.current.addBarrierItem(`B${i}`));
      const key = r.current.tree.barriers[2]?.key as string;
      act(() => r.current.selectCanvas(["d2_1"]));
      expect(r.current.selection).toEqual([key]);
      expect(r.current.canvasSelection).toEqual(["d2_0", "d2_1", "d2_2", "d2_3"]);
      expect(r.current.layout.positions["d2_3"]).toBeDefined();
    });

    it("has no history for the simulation", async () => {
      const { result: r } = setup();
      build(r);
      act(() => r.current.setTool("simulation"));
      expect(r.current.canUndo).toBe(false);
      act(() => r.current.undo());
      act(() => r.current.setTool("event_tree"));
      await waitFor(() => expect(r.current.tree.barriers).toHaveLength(1));
    });
  });
});
