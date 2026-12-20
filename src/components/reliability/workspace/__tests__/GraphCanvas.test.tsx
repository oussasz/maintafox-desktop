import { fireEvent, render, screen } from "@testing-library/react";
import { beforeAll, describe, expect, it, vi } from "vitest";

import "@/i18n";

import {
  GraphCanvas,
  type GraphCanvasProps,
  type GraphEdgeView,
  type GraphNodeView,
} from "../GraphCanvas";
import { MK_WIDGETS, type MarkovWidgetKind, emptyMarkovLayout } from "../markov-doc";

const node = (id: string, tone: GraphNodeView["tone"]): GraphNodeView => ({
  id,
  w: 147,
  h: 63,
  shape: "rect",
  tone,
  title: `S-${id}`,
  subtitle: "50 %",
  aria: `S-${id} 50`,
});
const edges: GraphEdgeView[] = [
  { id: "a>b", from: "a", to: "b", label: "0,001 /h", tone: "danger" },
  { id: "b>a", from: "b", to: "a", label: "0,1 /h", tone: "success" },
];

function make(over: Partial<GraphCanvasProps<MarkovWidgetKind>> = {}) {
  const layout = {
    ...emptyMarkovLayout(),
    positions: { a: { x: 0, y: 0 }, b: { x: 294, y: 0 } },
    widgets: [{ id: "w1", kind: "result" as const, x: 0, y: 189, w: 231, h: 168 }],
  };
  const props: GraphCanvasProps<MarkovWidgetKind> = {
    layout,
    specs: MK_WIDGETS,
    nodes: [node("a", "up"), node("b", "down")],
    edges,
    selection: [],
    tool: "select",
    editable: true,
    stale: false,
    onSelect: vi.fn(),
    onMove: vi.fn(),
    onResize: vi.fn(),
    onRemove: vi.fn(),
    onLink: vi.fn(),
    onPlace: vi.fn(),
    onTool: vi.fn(),
    onUndo: vi.fn(),
    onRedo: vi.fn(),
    status: null,
    empty: null,
    fitSignal: 0,
    zoomSignal: { step: 1, n: 0 },
    renderWidget: (w) => ({ title: `widget ${w.kind}`, body: <p>body</p> }),
    closeLabel: "Retirer",
    canvasLabel: "Chaîne",
    canvasHelp: "aide",
    ...over,
  };
  render(<GraphCanvas {...props} />);
  return props;
}

describe("GraphCanvas", () => {
  beforeAll(() => {
    // jsdom has no pointer capture.
    HTMLElement.prototype.setPointerCapture = () => {};
  });

  it("draws the nodes, the arrow labels and the blocks, and selects a node on a press", () => {
    const p = make();
    expect(screen.getByLabelText("S-a 50")).toBeTruthy();
    expect(screen.getByLabelText("S-b 50")).toBeTruthy();
    expect(screen.getByText("0,001 /h")).toBeTruthy();
    expect(screen.getByText("0,1 /h")).toBeTruthy();
    expect(screen.getByText("widget result")).toBeTruthy();
    fireEvent.pointerDown(screen.getByLabelText("S-a 50"), { button: 0, pointerId: 1 });
    expect(p.onSelect).toHaveBeenCalledWith(["a"]);
  });

  it("places the tool in hand where the canvas is pressed", () => {
    const p = make({ tool: "up" });
    fireEvent.pointerDown(screen.getByRole("application"), { button: 0, pointerId: 1 });
    expect(p.onPlace).toHaveBeenCalledWith(
      "up",
      expect.objectContaining({ x: expect.any(Number) }),
    );
    expect(p.onTool).toHaveBeenCalledWith("select");
  });

  it("removes the selection with the keyboard, moves it with the arrows", () => {
    const p = make({ selection: ["a"] });
    fireEvent.keyDown(screen.getByRole("application"), { key: "Delete" });
    expect(p.onRemove).toHaveBeenCalledWith(["a"]);
    fireEvent.keyDown(screen.getByRole("application"), { key: "ArrowRight" });
    expect(p.onMove).toHaveBeenCalledWith(["a"], 21, 0);
  });

  it("changes nothing when read-only", () => {
    const p = make({ selection: ["a"], editable: false });
    fireEvent.keyDown(screen.getByRole("application"), { key: "Delete" });
    fireEvent.keyDown(screen.getByRole("application"), { key: "ArrowRight" });
    fireEvent.pointerDown(screen.getByLabelText("S-a 50"), { button: 0, pointerId: 1 });
    expect(p.onRemove).not.toHaveBeenCalled();
    expect(p.onMove).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Retirer" })).toBeNull();
  });

  it("removes a result block from its close button", () => {
    const p = make();
    fireEvent.pointerDown(screen.getByRole("button", { name: "Retirer" }));
    expect(p.onRemove).toHaveBeenCalledWith(["w1"]);
  });

  it("draws a bar with its name beside it and selects it from its wider zone", () => {
    const bar: GraphNodeView = {
      id: "t",
      w: 10,
      h: 42,
      shape: "bar",
      tone: "neutral",
      title: "Panne",
      aria: "Panne",
      solid: true,
      labelAt: "above",
    };
    const p = make({
      nodes: [node("a", "up"), node("b", "down"), bar],
      layout: {
        ...emptyMarkovLayout(),
        positions: { a: { x: 0, y: 0 }, b: { x: 294, y: 0 }, t: { x: 147, y: 0 } },
        widgets: [],
      },
      edges: [{ id: "a>t", from: "a", to: "t", tone: "neutral", bend: -42 }],
    });
    expect(screen.getByText("Panne")).toBeTruthy();
    fireEvent.pointerDown(screen.getByLabelText("Panne"), { button: 0, pointerId: 1 });
    expect(p.onSelect).toHaveBeenCalledWith(["t"]);
    // The fixed bend draws a curve instead of a straight line.
    const path = document.querySelector('[data-wid="a>t"] path[marker-end]');
    expect(path?.getAttribute("d")).toContain("Q");
  });
});
