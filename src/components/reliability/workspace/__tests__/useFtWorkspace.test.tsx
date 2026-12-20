import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type * as Svc from "@/services/reliability-model-service";
import type { FtNode, FtSpec, SystemModel } from "@/services/reliability-model-service";

const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  save: vi.fn(),
  evaluate: vi.fn(),
}));

vi.mock("@/services/reliability-model-service", async (orig) => ({
  ...(await orig<typeof Svc>()),
  getReliabilityStudySystemModel: mocks.get,
  saveReliabilityStudySystemModel: mocks.save,
  evaluateReliabilityStudyFaultTree: mocks.evaluate,
}));

import { removeSelection } from "../ft-doc";
import { useFtWorkspace } from "../useFtWorkspace";

const basic = (id: string): FtNode => ({
  id,
  label: id,
  node_type: "basic",
  inputs: [],
  source: { kind: "probability", value: 0.1 },
});
const SPEC: FtSpec = {
  top_id: "top",
  nodes: [
    { id: "top", label: "top", node_type: "or", inputs: ["a", "b"], source: null },
    basic("a"),
    basic("b"),
  ],
};

const model = (spec: FtSpec | null, workspace: unknown = null) =>
  ({
    study_id: 1,
    mission_hours: 1000,
    time_basis: "calendar",
    fit: null,
    equipment: [],
    rbd: null,
    fta: spec ? { model_id: 1, row_version: 1, title: "t", spec, workspace } : null,
    editable: true,
  }) as unknown as SystemModel;

const result = (issues: { node_id: string; code: string }[] = []) => ({
  mission_hours: 1000,
  top_probability: 0.19,
  cut_sets: [],
  events: [],
  issues,
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.evaluate.mockResolvedValue(result());
  mocks.save.mockImplementation(async () => model(SPEC));
});

describe("useFtWorkspace", () => {
  it("opens a tree stored without a layout laid out, never empty", async () => {
    mocks.get.mockResolvedValue(model(SPEC));
    const { result: r } = renderHook(() => useFtWorkspace(1, true, 1000, true));
    await waitFor(() => expect(r.current.hasTree).toBe(true));
    expect(Object.keys(r.current.doc.layout.positions).sort()).toEqual(["a", "b", "top"]);
  });

  it("does not load before the tab is opened", () => {
    renderHook(() => useFtWorkspace(1, true, 1000, false));
    expect(mocks.get).not.toHaveBeenCalled();
  });

  it("saves the tree with its layout once the engine finds it complete, and keeps a moved position", async () => {
    mocks.get.mockResolvedValue(model(SPEC));
    const { result: r } = renderHook(() => useFtWorkspace(1, true, 1000, true));
    await waitFor(() => expect(r.current.complete).toBe(true));
    act(() =>
      r.current.edit((d) => ({
        ...d,
        layout: { ...d.layout, positions: { ...d.layout.positions, a: { x: 7 * 21, y: 9 * 21 } } },
      })),
    );
    await act(async () => {
      await r.current.save();
    });
    expect(mocks.save).toHaveBeenCalledTimes(1);
    const sent = mocks.save.mock.calls[0]?.[0];
    expect(sent.study_id).toBe(1);
    expect(sent.fta.top_id).toBe("top");
    expect(sent.fta_workspace.positions.a).toEqual({ x: 147, y: 189 });
    // The RBD diagram is not sent: its stored one stays.
    expect(sent.rbd).toBeUndefined();
  });

  it("does not save a tree the engine finds incomplete", async () => {
    mocks.get.mockResolvedValue(model(SPEC));
    mocks.evaluate.mockResolvedValue(result([{ node_id: "a", code: "no_source" }]));
    const { result: r } = renderHook(() => useFtWorkspace(1, true, 1000, true));
    await waitFor(() => expect(r.current.result).not.toBeNull());
    expect(r.current.complete).toBe(false);
    act(() => r.current.edit((d) => removeSelection(d, ["b"])));
    await act(async () => {
      await r.current.save();
    });
    expect(mocks.save).not.toHaveBeenCalled();
  });

  it("creates the first tree of a study that has none", async () => {
    mocks.get.mockResolvedValue(model(null));
    const { result: r } = renderHook(() => useFtWorkspace(1, true, 1000, true));
    await waitFor(() => expect(r.current.loading).toBe(false));
    await waitFor(() => expect(mocks.get).toHaveBeenCalled());
    expect(r.current.hasTree).toBe(false);
    act(() => r.current.createTree("Tête"));
    expect(r.current.hasTree).toBe(true);
    expect(r.current.doc.spec.nodes[0]?.label).toBe("Tête");
    expect(Object.keys(r.current.doc.layout.positions)).toHaveLength(1);
    // Undo takes the study back to no tree.
    act(() => r.current.undo());
    expect(r.current.hasTree).toBe(false);
  });
});
