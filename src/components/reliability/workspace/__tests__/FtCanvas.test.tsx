import { fireEvent, render, screen } from "@testing-library/react";
import { beforeAll, describe, expect, it, vi } from "vitest";

import "@/i18n";

import type { FtNode, FtSpec } from "@/services/reliability-model-service";

import { FtCanvas, type FtCanvasProps } from "../FtCanvas";
import { type FtDoc, addWidget, emptyLayout, ensureLayout } from "../ft-doc";

const n = (id: string, type: FtNode["node_type"], inputs: string[] = []): FtNode => ({
  id,
  label: `L-${id}`,
  node_type: type,
  inputs,
  source: null,
});

const spec: FtSpec = {
  top_id: "top",
  nodes: [n("top", "or", ["a", "b"]), n("a", "basic"), n("b", "basic")],
};

function make(over: Partial<FtCanvasProps> = {}) {
  const layout = ensureLayout(spec, emptyLayout());
  const doc: FtDoc = { spec, layout };
  const props: FtCanvasProps = {
    doc,
    selection: [],
    tool: "select",
    editable: true,
    result: null,
    stale: false,
    problemIds: new Set(),
    gateText: () => "OU",
    topLabel: "Tête",
    nodeAria: (l, p) => `${l} ${p}`,
    formatP: (v) => String(v),
    onSelect: vi.fn(),
    onEdit: vi.fn(),
    onTool: vi.fn(),
    onPlace: vi.fn(),
    onUndo: vi.fn(),
    onRedo: vi.fn(),
    status: null,
    empty: null,
    fitSignal: 0,
    zoomSignal: { step: 1, n: 0 },
    renderWidget: (w) => ({ title: `widget ${w.kind}`, body: <p>body</p> }),
    closeLabel: "Retirer",
    canvasLabel: "Arbre",
    ...over,
  };
  render(<FtCanvas {...props} />);
  return props;
}

describe("FtCanvas", () => {
  beforeAll(() => {
    // jsdom has no pointer capture.
    HTMLElement.prototype.setPointerCapture = () => {};
  });

  it("draws every event and gate and selects one on a press", () => {
    const p = make();
    for (const id of ["top", "a", "b"]) expect(screen.getByLabelText(`L-${id} —`)).toBeTruthy();
    fireEvent.pointerDown(screen.getByLabelText("L-a —"), { button: 0, pointerId: 1 });
    expect(p.onSelect).toHaveBeenCalledWith(["a"]);
  });

  it("places the tool in hand where the canvas is pressed", () => {
    const p = make({ tool: "or" });
    fireEvent.pointerDown(screen.getByRole("application"), { button: 0, pointerId: 1 });
    expect(p.onPlace).toHaveBeenCalledWith(
      "or",
      expect.objectContaining({ x: expect.any(Number) }),
    );
    expect(p.onTool).toHaveBeenCalledWith("select");
  });

  it("deletes the selection with the keyboard, leaving the inputs of a removed gate", () => {
    const p = make({ selection: ["a"] });
    fireEvent.keyDown(screen.getByRole("application"), { key: "Delete" });
    const change = (p.onEdit as ReturnType<typeof vi.fn>).mock.calls[0]?.[0] as (d: FtDoc) => FtDoc;
    const next = change({ spec, layout: ensureLayout(spec, emptyLayout()) });
    expect(next.spec.nodes.map((x) => x.id)).toEqual(["top", "b"]);
    expect(next.spec.nodes[0]?.inputs).toEqual(["b"]);
  });

  it("does not edit a read-only tree", () => {
    const p = make({ selection: ["a"], editable: false });
    fireEvent.keyDown(screen.getByRole("application"), { key: "Delete" });
    fireEvent.pointerDown(screen.getByLabelText("L-a —"), { button: 0, pointerId: 1 });
    expect(p.onEdit).not.toHaveBeenCalled();
  });

  it("shows result blocks, which can be removed from the page", () => {
    const layout = addWidget(ensureLayout(spec, emptyLayout()), "cutsets", 400, 0).layout;
    const p = make({ doc: { spec, layout } });
    expect(screen.getByText("widget cutsets")).toBeTruthy();
    fireEvent.pointerDown(screen.getByRole("button", { name: "Retirer" }));
    const change = (p.onEdit as ReturnType<typeof vi.fn>).mock.calls[0]?.[0] as (d: FtDoc) => FtDoc;
    expect(change({ spec, layout }).layout.widgets).toHaveLength(0);
  });
});
