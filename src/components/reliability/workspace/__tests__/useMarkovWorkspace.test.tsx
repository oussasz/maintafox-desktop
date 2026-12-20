import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type * as Svc from "@/services/reliability-model-service";
import type { SystemModel } from "@/services/reliability-model-service";

const mocks = vi.hoisted(() => ({ get: vi.fn(), save: vi.fn(), evaluate: vi.fn() }));

vi.mock("@/services/reliability-model-service", async (orig) => ({
  ...(await orig<typeof Svc>()),
  getReliabilityStudySystemModel: mocks.get,
  saveStudyAvailabilityModels: mocks.save,
  evaluateAvailabilityMarkov: mocks.evaluate,
}));

import { useMarkovWorkspace } from "../useMarkovWorkspace";

const CHAIN = {
  states: [
    { id: "f0", label: "0", up: true },
    { id: "f1", label: "1", up: false },
  ],
  transitions: [
    { from: "f0", to: "f1", rate_per_hour: 0.001 },
    { from: "f1", to: "f0", rate_per_hour: 0.1 },
  ],
};
const RESULT = {
  chain: CHAIN,
  solution: {
    states: [
      { id: "f0", label: "0", up: true, probability: 0.99 },
      { id: "f1", label: "1", up: false, probability: 0.01 },
    ],
    availability: 0.99,
    failures_per_year: 8,
    mean_down_time_hours: 10,
  },
  unavailability_hours_per_year: 87.6,
};

const model = (markov: unknown = null) =>
  ({
    study_id: 1,
    equipment: [
      { equipment_id: 4, mtbf_hours: 1000, mean_down_time_hours: 10, calendar_basis: false },
    ],
    fit: null,
    fit_beta_ci: null,
    markov,
    editable: true,
  }) as unknown as SystemModel;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.evaluate.mockResolvedValue(RESULT);
  mocks.save.mockImplementation(async () => model());
});

describe("useMarkovWorkspace", () => {
  it("does not load before the tab is opened", () => {
    renderHook(() => useMarkovWorkspace(1, true, true, false));
    expect(mocks.get).not.toHaveBeenCalled();
  });

  it("opens on the first equipment's figures, calculates, and saves nothing until something changes", async () => {
    mocks.get.mockResolvedValue(model());
    const { result: r } = renderHook(() => useMarkovWorkspace(1, true, true, true));
    await waitFor(() => expect(r.current.result).not.toBeNull());
    expect(r.current.draft.mut).toBe(1000);
    expect(r.current.chain?.states).toHaveLength(2);
    expect(Object.keys(r.current.layout.positions).sort()).toEqual(["f0", "f1"]);
    await new Promise((res) => setTimeout(res, 50));
    expect(mocks.save).not.toHaveBeenCalled();
  });

  it("saves the model with its layout once calculated, keeping a moved state", async () => {
    mocks.get.mockResolvedValue(model());
    const { result: r } = renderHook(() => useMarkovWorkspace(1, true, true, true));
    await waitFor(() => expect(r.current.savable).toBe(true));
    act(() =>
      r.current.edit((d, l) => ({
        ...d,
        layout: { ...l, positions: { ...l.positions, f1: { x: 210, y: 84 } } },
      })),
    );
    await act(async () => {
      await r.current.save();
    });
    expect(mocks.save).toHaveBeenCalledTimes(1);
    const sent = mocks.save.mock.calls[0]?.[0] as {
      study_id: number;
      markov: { template: string; workspace: { positions: Record<string, unknown> } };
    };
    expect(sent.study_id).toBe(1);
    expect(sent.markov.template).toBe("single");
    expect(sent.markov.workspace.positions["f1"]).toEqual({ x: 210, y: 84 });
    // The live calculation never carries the layout.
    const evalInput = mocks.evaluate.mock.calls.at(-1)?.[0] as Record<string, unknown>;
    expect("workspace" in evalInput).toBe(false);
  });

  it("does not save without the right, or while the model is incomplete", async () => {
    mocks.get.mockResolvedValue(model());
    const { result: r } = renderHook(() => useMarkovWorkspace(1, true, false, true));
    await waitFor(() => expect(r.current.result).not.toBeNull());
    expect(r.current.savable).toBe(false);
    await act(async () => {
      await r.current.save();
    });
    expect(mocks.save).not.toHaveBeenCalled();
    const { result: q } = renderHook(() => useMarkovWorkspace(1, true, true, true));
    await waitFor(() => expect(q.current.savable).toBe(true));
    act(() => q.current.edit((d) => ({ ...d, mut: null })));
    expect(q.current.spec).toBeNull();
    expect(q.current.savable).toBe(false);
  });

  it("shows the stored result of a validated study without calculating", async () => {
    const saved = {
      spec: {
        template: "single",
        architecture: {
          mode: "active",
          units: 1,
          required: 1,
          crews: 1,
          start_failure: 0,
          common_cause_beta: 0,
        },
        times: { mean_up_hours: 1000, mean_down_hours: 10 },
        source_equipment_id: 4,
      },
      result: RESULT,
    };
    mocks.get.mockResolvedValue(model(saved));
    const { result: r } = renderHook(() => useMarkovWorkspace(1, false, false, true));
    await waitFor(() => expect(r.current.result).not.toBeNull());
    expect(r.current.chain?.states).toHaveLength(2);
    expect(mocks.evaluate).not.toHaveBeenCalled();
    expect(r.current.saved).toBe(true);
  });

  it("undoes and redoes an edit", async () => {
    mocks.get.mockResolvedValue(model());
    const { result: r } = renderHook(() => useMarkovWorkspace(1, true, true, true));
    await waitFor(() => expect(r.current.result).not.toBeNull());
    act(() => r.current.edit((d) => ({ ...d, mut: 500 })));
    expect(r.current.draft.mut).toBe(500);
    act(() => r.current.undo());
    expect(r.current.draft.mut).toBe(1000);
    act(() => r.current.redo());
    expect(r.current.draft.mut).toBe(500);
  });
});
