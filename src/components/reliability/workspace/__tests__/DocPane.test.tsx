import { fireEvent, render, screen } from "@testing-library/react";
import { beforeAll, describe, expect, it, vi } from "vitest";

import "@/i18n";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

import { ControlsGuard } from "../DocPane";
import { GraphCanvas, type GraphCanvasProps } from "../GraphCanvas";
import { MK_WIDGETS, type MarkovWidgetKind, emptyMarkovLayout } from "../markov-doc";

function make() {
  const layout = {
    ...emptyMarkovLayout(),
    widgets: [{ id: "w1", kind: "result" as const, x: 0, y: 0, w: 231, h: 168 }],
  };
  const props: GraphCanvasProps<MarkovWidgetKind> = {
    layout,
    specs: MK_WIDGETS,
    nodes: [],
    edges: [],
    selection: ["w1"],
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
    renderWidget: () => ({
      title: "card",
      body: (
        <ControlsGuard>
          <p>plain text</p>
          <button type="button">Do it</button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button type="button">Export</button>
            </DropdownMenuTrigger>
            <DropdownMenuContent>
              <DropdownMenuItem>As PNG</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </ControlsGuard>
      ),
    }),
    closeLabel: "Retirer",
    canvasLabel: "Canvas",
    canvasHelp: "help",
  };
  render(<GraphCanvas {...props} />);
  return props;
}

describe("ControlsGuard", () => {
  beforeAll(() => {
    // jsdom has no pointer capture.
    HTMLElement.prototype.setPointerCapture = () => {};
  });

  it("keeps the keys of a control inside a card away from the canvas shortcuts", () => {
    const p = make();
    const button = screen.getByRole("button", { name: "Do it" });
    fireEvent.keyDown(button, { key: "Delete" });
    fireEvent.keyDown(button, { key: "Backspace" });
    fireEvent.keyDown(button, { key: "ArrowRight" });
    expect(p.onRemove).not.toHaveBeenCalled();
    expect(p.onMove).not.toHaveBeenCalled();
  });

  it("keeps the arrows of a menu opened from a card from moving the card", () => {
    const p = make();
    fireEvent.keyDown(screen.getByRole("button", { name: "Export" }), { key: "Enter" });
    const item = screen.getByRole("menuitem", { name: "As PNG" });
    fireEvent.keyDown(item, { key: "ArrowDown" });
    fireEvent.keyDown(item, { key: "Delete" });
    expect(p.onMove).not.toHaveBeenCalled();
    expect(p.onRemove).not.toHaveBeenCalled();
  });

  it("lets Ctrl/Cmd+K reach the command palette from a control, and still keeps other keys", () => {
    make();
    const seen: string[] = [];
    const listener = (e: KeyboardEvent) =>
      seen.push(`${e.ctrlKey || e.metaKey ? "mod+" : ""}${e.key}`);
    document.addEventListener("keydown", listener);
    try {
      const button = screen.getByRole("button", { name: "Do it" });
      fireEvent.keyDown(button, { key: "k", ctrlKey: true });
      fireEvent.keyDown(button, { key: "K", metaKey: true });
      fireEvent.keyDown(button, { key: "Delete" });
      expect(seen).toEqual(["mod+k", "mod+K"]);
    } finally {
      document.removeEventListener("keydown", listener);
    }
  });

  it("still lets the keys of the card itself act on the canvas", () => {
    const p = make();
    fireEvent.keyDown(screen.getByText("plain text"), { key: "ArrowRight" });
    expect(p.onMove).toHaveBeenCalledWith(["w1"], 21, 0);
    fireEvent.keyDown(screen.getByText("plain text"), { key: "Delete" });
    expect(p.onRemove).toHaveBeenCalledWith(["w1"]);
  });
});
