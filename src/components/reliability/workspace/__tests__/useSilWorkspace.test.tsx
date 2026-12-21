import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type * as Svc from "@/services/reliability-model-service";
import type { SifResult, SystemModel } from "@/services/reliability-model-service";

const mocks = vi.hoisted(() => ({ get: vi.fn(), save: vi.fn(), compute: vi.fn() }));

vi.mock("@/services/reliability-model-service", async (orig) => ({
  ...(await orig<typeof Svc>()),
  getReliabilityStudySystemModel: mocks.get,
  saveStudySif: mocks.save,
  computeSif: mocks.compute,
}));

import { type SilDraft, draftFromModel, inputOf, moveLayoutItems, storedLayout } from "../sil-doc";
import { useSilWorkspace } from "../useSilWorkspace";

/** Lets the timers of the hook run, inside act. */
const settle = (ms: number) =>
  act(async () => {
    await new Promise((res) => setTimeout(res, ms));
  });

const names = { sensors: "Sensors", logic: "Logic", finals: "Finals" };

const result = (pfd: number): SifResult => ({
  demand_mode: "low",
  mission_time_hours: 87_600,
  pfd_avg: pfd,
  pfd_max: pfd * 2,
  pfh: 2e-7,
  risk_reduction_factor: 1 / pfd,
  iec_simplified: null,
  probability_sil: 2,
  architecture_sil: 1,
  systematic_capability: 2,
  achieved_sil: 1,
  target_sil: null,
  meets_target: null,
  subsystems: ["Sensors", "Logic", "Finals"].map((name) => ({
    name,
    voting_m: 1,
    channels_n: 1,
    hardware_fault_tolerance: 0,
    pfd_avg: pfd / 3,
    pfd_max: pfd / 2,
    pfh: 2e-7,
    contribution: 1 / 3,
    safe_failure_fraction: null,
    architecture_sil: null,
    iec_simplified: null,
    iec_not_applicable: null,
    notes: [],
  })),
  curve: [],
  notes: [],
});

/** A complete function: mission and failure data typed. */
const fill = (d: SilDraft, lambda = 500): SilDraft => ({
  ...d,
  form: {
    ...d.form,
    missionHours: 87_600,
    subsystems: d.form.subsystems.map((s) => ({ ...s, lambdaDFit: lambda, dcPct: 60 })),
  },
});

const model = (sif: unknown = null) =>
  ({
    study_id: 1,
    equipment: [],
    fit: null,
    fit_beta_ci: null,
    markov: null,
    petri: null,
    sif,
    editable: true,
  }) as unknown as SystemModel;

/** A stored function whose first box was dragged. */
function storedSif() {
  const d0 = fill(draftFromModel(null, names));
  const key = d0.form.subsystems[0]?.key ?? "";
  const d = moveLayoutItems(d0, [key], 105, 63);
  const input = inputOf(d);
  return {
    input,
    result: result(4.1e-3),
    saved_at: "2026-12-11T09:00:00Z",
    workspace: storedLayout(d),
    moved: d.layout.positions[key],
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.compute.mockResolvedValue(result(4.1e-3));
  mocks.save.mockImplementation(async () => model());
});

describe("useSilWorkspace", () => {
  it("does not load before the tab is opened", () => {
    renderHook(() => useSilWorkspace(1, true, true, false, names));
    expect(mocks.get).not.toHaveBeenCalled();
  });

  it("opens from a stored function with its layout and result, without saving", async () => {
    const stored = storedSif();
    mocks.get.mockResolvedValue(model(stored));
    const { result: r } = renderHook(() => useSilWorkspace(1, true, true, true, names));
    await waitFor(() => expect(r.current.result).not.toBeNull());
    const first = r.current.draft.form.subsystems[0]?.key ?? "";
    expect(r.current.layout.positions[first]).toEqual(stored.moved);
    expect(r.current.result?.pfd_avg).toBe(4.1e-3);
    expect(r.current.stale).toBe(false);
    expect(r.current.changed).toBe(false);
    expect(r.current.saved).not.toBeNull();
    await settle(400);
    expect(mocks.save).not.toHaveBeenCalled();
    expect(r.current.saveState).toBe("saved");
  });

  it("calculates as the function is typed, then saves it with its layout", async () => {
    mocks.get.mockResolvedValue(model());
    const { result: r } = renderHook(() => useSilWorkspace(1, true, true, true, names));
    await waitFor(() => expect(r.current.draft.form.subsystems).toHaveLength(3));
    await waitFor(() => expect(mocks.get).toHaveBeenCalled());
    await waitFor(() => expect(r.current.loading).toBe(false));
    expect(r.current.input).toBeNull();
    const first = r.current.draft.form.subsystems[0]?.key ?? "";
    act(() => r.current.edit((d) => moveLayoutItems(fill(d), [first], 42, 21)));
    await waitFor(() => expect(r.current.savable).toBe(true));
    expect(mocks.compute).toHaveBeenCalledTimes(1);
    expect(mocks.compute.mock.calls[0]?.[0]).toMatchObject({
      demand_mode: "low",
      mission_time_hours: 87_600,
      route: "route1h",
    });
    // The layout never goes to the live calculation.
    expect("workspace" in (mocks.compute.mock.calls[0]?.[0] as object)).toBe(false);
    await waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(1), { timeout: 4000 });
    const sent = mocks.save.mock.calls[0]?.[0] as {
      study_id: number;
      sif: { subsystems: unknown[] };
      workspace: { positions: Record<string, unknown> };
    };
    expect(sent.study_id).toBe(1);
    expect(sent.sif.subsystems).toHaveLength(3);
    expect(Object.keys(sent.workspace.positions).sort()).toEqual([
      "end",
      "s1",
      "s2",
      "s3",
      "start",
    ]);
    await waitFor(() => expect(r.current.saveState).toBe("saved"));
  });

  it("saves a change of layout alone", async () => {
    const stored = storedSif();
    mocks.get.mockResolvedValue(model(stored));
    const { result: r } = renderHook(() => useSilWorkspace(1, true, true, true, names));
    await waitFor(() => expect(r.current.result).not.toBeNull());
    const first = r.current.draft.form.subsystems[0]?.key ?? "";
    act(() => r.current.edit((d) => moveLayoutItems(d, [first], 21, 0)));
    expect(r.current.changed).toBe(false);
    await waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(1), { timeout: 4000 });
    const sent = mocks.save.mock.calls[0]?.[0] as {
      workspace: { positions: Record<string, { x: number }> };
    };
    expect(sent.workspace.positions["s1"]?.x).toBe((stored.moved?.x ?? 0) + 21);
  });

  it("never saves a default nobody touched", async () => {
    mocks.get.mockResolvedValue(model());
    const { result: r } = renderHook(() => useSilWorkspace(1, true, true, true, names));
    await waitFor(() => expect(mocks.get).toHaveBeenCalled());
    await waitFor(() => expect(r.current.loading).toBe(false));
    await settle(400);
    expect(r.current.saveState).toBe("saved");
    await act(async () => {
      await r.current.save();
    });
    expect(mocks.save).not.toHaveBeenCalled();
    expect(mocks.compute).not.toHaveBeenCalled();
  });

  it("does not save without the right, nor on a validated study", async () => {
    mocks.get.mockResolvedValue(model());
    const { result: r } = renderHook(() => useSilWorkspace(1, true, false, true, names));
    await waitFor(() => expect(r.current.loading).toBe(false));
    await waitFor(() => expect(mocks.get).toHaveBeenCalled());
    act(() => r.current.edit((d) => fill(d)));
    await waitFor(() => expect(r.current.result).not.toBeNull());
    expect(r.current.savable).toBe(false);
    await act(async () => {
      await r.current.save();
    });
    await settle(1800);
    expect(mocks.save).not.toHaveBeenCalled();

    const { result: q } = renderHook(() => useSilWorkspace(1, false, true, true, names));
    await waitFor(() => expect(q.current.model).not.toBeNull());
    expect(q.current.savable).toBe(false);
    await act(async () => {
      await q.current.save();
      await q.current.remove();
    });
    expect(mocks.save).not.toHaveBeenCalled();
  });

  it("shows the stored result of a validated study without calculating", async () => {
    mocks.get.mockResolvedValue(model(storedSif()));
    const { result: r } = renderHook(() => useSilWorkspace(1, false, false, true, names));
    await waitFor(() => expect(r.current.result).not.toBeNull());
    expect(r.current.result?.pfd_avg).toBe(4.1e-3);
    await settle(400);
    expect(mocks.compute).not.toHaveBeenCalled();
    expect(r.current.saved).not.toBeNull();
  });

  it("takes the function off the study", async () => {
    mocks.get.mockResolvedValue(model(storedSif()));
    const { result: r } = renderHook(() => useSilWorkspace(1, true, true, true, names));
    await waitFor(() => expect(r.current.saved).not.toBeNull());
    await act(async () => {
      await r.current.remove();
    });
    expect(mocks.save).toHaveBeenCalledWith({ study_id: 1, sif: null });
    await waitFor(() => expect(r.current.saved).toBeNull());
    // The draft stays on screen.
    expect(r.current.draft.form.subsystems).toHaveLength(3);
  });

  it("undoes and redoes an edit", async () => {
    mocks.get.mockResolvedValue(model(storedSif()));
    const { result: r } = renderHook(() => useSilWorkspace(1, true, true, true, names));
    await waitFor(() => expect(r.current.result).not.toBeNull());
    expect(r.current.canUndo).toBe(false);
    act(() => r.current.edit((d) => ({ ...d, form: { ...d.form, missionHours: 50_000 } })));
    expect(r.current.draft.form.missionHours).toBe(50_000);
    expect(r.current.canUndo).toBe(true);
    act(() => r.current.undo());
    expect(r.current.draft.form.missionHours).toBe(87_600);
    expect(r.current.canRedo).toBe(true);
    act(() => r.current.redo());
    expect(r.current.draft.form.missionHours).toBe(50_000);
  });

  it("ignores a slower answer for older inputs", async () => {
    mocks.get.mockResolvedValue(model());
    const answers: ((r: SifResult) => void)[] = [];
    mocks.compute.mockImplementation(
      () => new Promise<SifResult>((resolve) => answers.push(resolve)),
    );
    const { result: r } = renderHook(() => useSilWorkspace(1, true, true, true, names));
    await waitFor(() => expect(r.current.loading).toBe(false));
    await waitFor(() => expect(mocks.get).toHaveBeenCalled());
    act(() => r.current.edit((d) => fill(d, 500)));
    await waitFor(() => expect(answers).toHaveLength(1));
    act(() => r.current.edit((d) => fill(d, 800)));
    await waitFor(() => expect(answers).toHaveLength(2));
    await act(async () => {
      answers[1]?.(result(2e-3));
    });
    await act(async () => {
      answers[0]?.(result(9e-3));
    });
    expect(r.current.result?.pfd_avg).toBe(2e-3);
    expect(r.current.stale).toBe(false);
  });
});
