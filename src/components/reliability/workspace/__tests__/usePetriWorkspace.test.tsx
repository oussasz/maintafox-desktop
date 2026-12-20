import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type * as Svc from "@/services/reliability-model-service";
import type { SystemModel } from "@/services/reliability-model-service";

const mocks = vi.hoisted(() => ({ get: vi.fn(), save: vi.fn(), simulate: vi.fn() }));

vi.mock("@/services/reliability-model-service", async (orig) => ({
  ...(await orig<typeof Svc>()),
  getReliabilityStudySystemModel: mocks.get,
  saveStudyAvailabilityModels: mocks.save,
  simulateRedundancy: mocks.simulate,
}));

import { usePetriWorkspace } from "../usePetriWorkspace";

const SPREAD = { mean: 0.5, p05: 0.4, p50: 0.5, p95: 0.6 };
const RESULT = {
  trials: 2000,
  seed: 20261210,
  mission_hours: 744,
  availability: { mean: 0.9991, p05: 0.995, p50: 1, p95: 1 },
  system_failures: SPREAD,
  downtime_hours: SPREAD,
  failures_per_year: 0.21,
  mean_down_time_hours: 28,
  mission_reliability: 0.98,
  crew_occupancy: 0.03,
  waiting_share: 0.001,
  unit_failures: 0.6,
  failed_starts: 0,
  markov_reference: null,
};
const SAVED_SPEC = {
  architecture: {
    mode: "active",
    units: 2,
    required: 1,
    crews: 1,
    start_failure: 0,
    common_cause_beta: 0,
  },
  life: { kind: "exponential", mean_up_hours: 1000 },
  mean_down_hours: 10,
  mission_hours: 744,
  trials: 2000,
  seed: 20261210,
  life_from_study_fit: false,
  source_equipment_id: 4,
};

const model = (petri: unknown = null) =>
  ({
    study_id: 1,
    equipment: [
      { equipment_id: 4, mtbf_hours: 1000, mean_down_time_hours: 10, calendar_basis: false },
    ],
    fit: null,
    fit_beta_ci: null,
    markov: null,
    petri,
    editable: true,
  }) as unknown as SystemModel;
const saved = (workspace?: unknown) =>
  model({
    spec: workspace === undefined ? SAVED_SPEC : { ...SAVED_SPEC, workspace },
    result: RESULT,
  });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.simulate.mockResolvedValue(RESULT);
  mocks.save.mockImplementation(async () => saved());
});

const open = (editable = true, canSave = true) =>
  renderHook(() => usePetriWorkspace(1, editable, canSave, true, 744));

describe("usePetriWorkspace", () => {
  it("does not load before the tab is opened", () => {
    renderHook(() => usePetriWorkspace(1, true, true, false, 744));
    expect(mocks.get).not.toHaveBeenCalled();
  });

  it("opens on the first equipment's figures without simulating or saving", async () => {
    mocks.get.mockResolvedValue(model());
    const { result: r } = open();
    await waitFor(() => expect(r.current.model).not.toBeNull());
    expect(r.current.draft).toMatchObject({
      source: "equipment",
      mut: 1000,
      mdt: 10,
      mission: 744,
    });
    expect(r.current.result).toBeNull();
    expect(Object.keys(r.current.layout.positions).sort()).toEqual(
      ["crews", "endRepair", "failure", "rep", "run", "startRepair", "wait"].sort(),
    );
    await new Promise((res) => setTimeout(res, 50));
    expect(mocks.simulate).not.toHaveBeenCalled();
    expect(mocks.save).not.toHaveBeenCalled();
  });

  it("simulates on request with the fixed seed, then saves the layout with the model", async () => {
    mocks.get.mockResolvedValue(model());
    const { result: r } = open();
    await waitFor(() => expect(r.current.model).not.toBeNull());
    expect(r.current.savable).toBe(false);
    await act(async () => {
      await r.current.calculate();
    });
    const input = mocks.simulate.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(input).toMatchObject({
      life: { kind: "exponential", mean_up_hours: 1000 },
      mean_down_hours: 10,
      mission_hours: 744,
      trials: 2000,
      seed: 20261210,
      life_from_study_fit: false,
      source_equipment_id: 4,
    });
    expect("workspace" in input).toBe(false);
    expect(r.current.result).not.toBeNull();
    expect(r.current.stale).toBe(false);
    expect(r.current.savable).toBe(true);
    // The first result of a model that is not stored yet is saved on its own.
    await waitFor(() => expect(r.current.saveState).toBe("dirty"));
    act(() =>
      r.current.edit((d, l) => ({
        ...d,
        layout: { ...l, positions: { ...l.positions, failure: { x: 210, y: 84 } } },
      })),
    );
    await act(async () => {
      await r.current.save();
    });
    expect(mocks.save).toHaveBeenCalledTimes(1);
    const sent = mocks.save.mock.calls[0]?.[0] as {
      study_id: number;
      petri: { workspace: { positions: Record<string, unknown> } };
    };
    expect(sent.study_id).toBe(1);
    expect(sent.petri.workspace.positions["failure"]).toEqual({ x: 210, y: 84 });
    expect(Object.keys(sent.petri.workspace.positions)).toContain("run");
    await waitFor(() => expect(r.current.saved).toBe(true));
    expect(r.current.saveState).toBe("saved");
  });

  it("autosaves a moment after an edit once the result is current", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      mocks.get.mockResolvedValue(saved());
      const { result: r } = open();
      await waitFor(() => expect(r.current.saved).toBe(true));
      expect(r.current.savable).toBe(true);
      act(() =>
        r.current.edit((d) => ({
          ...d,
          layout: { ...d.layout, texts: [{ id: "n1", text: "x", x: 0, y: 0 }] },
        })),
      );
      expect(mocks.save).not.toHaveBeenCalled();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1600);
      });
      expect(mocks.save).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows the result as out of date after a parameter change and saves nothing until recalculated", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      mocks.get.mockResolvedValue(saved());
      const { result: r } = open();
      await waitFor(() => expect(r.current.result).not.toBeNull());
      expect(r.current.stale).toBe(false);
      act(() => r.current.edit((d) => ({ ...d, mdt: 20 })));
      expect(r.current.stale).toBe(true);
      expect(r.current.savable).toBe(false);
      expect(r.current.result).not.toBeNull();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2000);
      });
      expect(mocks.save).not.toHaveBeenCalled();
      // Back to the inputs the result was computed for: it is current again.
      act(() => r.current.undo());
      expect(r.current.stale).toBe(false);
      expect(r.current.savable).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not save without the right, nor calculate on a read-only study", async () => {
    mocks.get.mockResolvedValue(saved());
    const { result: r } = open(true, false);
    await waitFor(() => expect(r.current.result).not.toBeNull());
    expect(r.current.savable).toBe(false);
    await act(async () => {
      await r.current.save();
    });
    expect(mocks.save).not.toHaveBeenCalled();

    const { result: ro } = open(false, false);
    await waitFor(() => expect(ro.current.result).not.toBeNull());
    await act(async () => {
      await ro.current.calculate();
    });
    expect(mocks.simulate).not.toHaveBeenCalled();
    expect(ro.current.stale).toBe(false);
    expect(ro.current.savable).toBe(false);
  });

  it("restores the stored layout and drops it from the calculation key", async () => {
    const workspace = {
      version: 1,
      positions: { run: { x: 21, y: 42 } },
      widgets: [{ id: "w1", kind: "result", x: 0, y: 420, w: 294, h: 210 }],
      texts: [],
    };
    mocks.get.mockResolvedValue(saved(workspace));
    const { result: r } = open();
    await waitFor(() => expect(r.current.result).not.toBeNull());
    expect(r.current.layout.positions["run"]).toEqual({ x: 21, y: 42 });
    expect(r.current.layout.widgets).toHaveLength(1);
    // The stored workspace does not make the stored result look out of date.
    expect(r.current.stale).toBe(false);
  });

  it("shows the stored result as out of date when the study fit changed since the save", async () => {
    // Saved with the study fit as the life; the fit has been refitted since.
    const stored = {
      spec: {
        ...SAVED_SPEC,
        life: { kind: "weibull", beta: 1.5, eta: 900 },
        life_from_study_fit: true,
        source_equipment_id: null,
      },
      result: RESULT,
    };
    mocks.get.mockResolvedValue({ ...model(stored), fit: [2.1, 1000] });
    const { result: r } = open();
    await waitFor(() => expect(r.current.result).not.toBeNull());
    expect(r.current.stale).toBe(true);
    expect(r.current.savable).toBe(false);
  });

  it("takes the model off the study with clear_petri", async () => {
    mocks.get.mockResolvedValue(saved());
    mocks.save.mockImplementation(async () => model());
    const { result: r } = open();
    await waitFor(() => expect(r.current.saved).toBe(true));
    await act(async () => {
      await r.current.remove();
    });
    expect(mocks.save).toHaveBeenCalledWith({ study_id: 1, clear_petri: true });
    await waitFor(() => expect(r.current.saved).toBe(false));
  });

  it("undoes and redoes an edit and drops a selection that no longer exists", async () => {
    mocks.get.mockResolvedValue(model());
    const { result: r } = open();
    await waitFor(() => expect(r.current.model).not.toBeNull());
    act(() => r.current.edit((d) => ({ ...d, mut: 500 })));
    expect(r.current.draft.mut).toBe(500);
    act(() => r.current.undo());
    expect(r.current.draft.mut).toBe(1000);
    act(() => r.current.redo());
    expect(r.current.draft.mut).toBe(500);
    // The standby place exists only in standby mode.
    act(() => r.current.edit((d) => ({ ...d, mode: "standby" })));
    act(() => r.current.select(["sb", "run"]));
    expect(r.current.selection).toEqual(["sb", "run"]);
    act(() => r.current.edit((d) => ({ ...d, mode: "active" })));
    expect(r.current.selection).toEqual(["run"]);
  });
});
