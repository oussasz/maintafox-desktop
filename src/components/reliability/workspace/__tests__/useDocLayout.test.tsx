import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";

import { addCard, addNote, defaultDocLayout, hasCard } from "../doc-layout";
import { type WidgetSpecs, moveItems, setText } from "../graph-layout";
import { GRID } from "../rbd-doc";
import { clearDocLayouts, docLayoutKey, useDocHistory, useDocLayout } from "../useDocLayout";

type K = "a" | "b";
const SPECS: WidgetSpecs<K> = {
  a: { min: { w: 4 * GRID, h: 3 * GRID }, size: { w: 10 * GRID, h: 6 * GRID } },
  b: { min: { w: 4 * GRID, h: 3 * GRID }, size: { w: 8 * GRID, h: 5 * GRID } },
};
const make = () =>
  defaultDocLayout(SPECS, [
    { kind: "a", col: 0, row: 0 },
    { kind: "b", col: 11, row: 0 },
  ]);

beforeEach(() => clearDocLayouts());

describe("useDocLayout", () => {
  it("starts on the default layout with nothing to undo", () => {
    const { result: r } = renderHook(() => useDocLayout<K>("7:life", make));
    expect(r.current.layout.widgets.map((w) => w.id)).toEqual(["a", "b"]);
    expect(r.current.canUndo).toBe(false);
    expect(r.current.canRedo).toBe(false);
    expect(r.current.selection).toEqual([]);
  });

  it("undoes and redoes an edit, one step per edit", () => {
    const { result: r } = renderHook(() => useDocLayout<K>("7:life", make));
    act(() => r.current.edit((l) => moveItems(l, ["a"], 2 * GRID, 0)));
    act(() => r.current.edit((l) => moveItems(l, ["a"], 0, 3 * GRID)));
    const at = () => r.current.layout.widgets.find((w) => w.id === "a");
    expect(at()).toMatchObject({ x: 2 * GRID, y: 3 * GRID });
    act(() => r.current.undo());
    expect(at()).toMatchObject({ x: 2 * GRID, y: 0 });
    expect(r.current.canRedo).toBe(true);
    act(() => r.current.undo());
    expect(at()).toMatchObject({ x: 0, y: 0 });
    expect(r.current.canUndo).toBe(false);
    act(() => r.current.redo());
    expect(at()).toMatchObject({ x: 2 * GRID, y: 0 });
    // A new edit drops what was undone.
    act(() => r.current.edit((l) => moveItems(l, ["a"], GRID, 0)));
    expect(r.current.canRedo).toBe(false);
  });

  it("does not record an edit that changes nothing", () => {
    const { result: r } = renderHook(() => useDocLayout<K>("7:life", make));
    act(() => r.current.edit((l) => l));
    expect(r.current.canUndo).toBe(false);
  });

  it("joins edits with the same tag in one step (typing in a note)", () => {
    const { result: r } = renderHook(() => useDocLayout<K>("7:life", make));
    act(() => r.current.edit((l) => addNote(l, { x: 0, y: 0 }, "N", "t1").layout));
    for (const text of ["No", "Not", "Note"])
      act(() => r.current.edit((l) => setText(l, "t1", text), "note:t1"));
    expect(r.current.layout.texts[0]?.text).toBe("Note");
    act(() => r.current.undo());
    // One undo goes back to the note as it was added.
    expect(r.current.layout.texts[0]?.text).toBe("N");
    act(() => r.current.undo());
    expect(r.current.layout.texts).toHaveLength(0);
  });

  it("removes the selected items and clears them from the selection", () => {
    const { result: r } = renderHook(() => useDocLayout<K>("7:life", make));
    act(() => r.current.select(["a", "b"]));
    act(() => r.current.removeItems(["a"]));
    expect(hasCard(r.current.layout, "a")).toBe(false);
    expect(r.current.selection).toEqual(["b"]);
    act(() => r.current.undo());
    expect(hasCard(r.current.layout, "a")).toBe(true);
  });

  it("puts a removed card back and resets to the default layout as one undo step", () => {
    const { result: r } = renderHook(() => useDocLayout<K>("7:life", make));
    act(() => r.current.removeItems(["b"]));
    act(() => r.current.edit((l) => addCard(l, SPECS, "b").layout));
    act(() => r.current.edit((l) => moveItems(l, ["b"], 5 * GRID, 5 * GRID)));
    act(() => r.current.reset());
    expect(r.current.layout.widgets.find((w) => w.id === "b")).toMatchObject({
      x: 11 * GRID,
      y: 0,
    });
    act(() => r.current.undo());
    expect(r.current.layout.widgets.find((w) => w.id === "b")).toMatchObject({
      x: 5 * GRID,
      y: 12 * GRID,
    });
  });

  it("keeps the layout and its history when the screen is left and opened again", () => {
    const first = renderHook(() => useDocLayout<K>("7:life", make));
    act(() => first.result.current.edit((l) => moveItems(l, ["a"], 4 * GRID, 0)));
    act(() => first.result.current.select(["a"]));
    first.unmount();
    const again = renderHook(() => useDocLayout<K>("7:life", make));
    expect(again.result.current.layout.widgets.find((w) => w.id === "a")?.x).toBe(4 * GRID);
    expect(again.result.current.selection).toEqual(["a"]);
    expect(again.result.current.canUndo).toBe(true);
    act(() => again.result.current.undo());
    expect(again.result.current.layout.widgets.find((w) => w.id === "a")?.x).toBe(0);
  });

  it("keeps each study and document apart", () => {
    const one = renderHook(() => useDocLayout<K>(docLayoutKey(7, "life"), make));
    const other = renderHook(() => useDocLayout<K>(docLayoutKey(8, "life"), make));
    const doc = renderHook(() => useDocLayout<K>(docLayoutKey(7, "fmeca"), make));
    act(() => one.result.current.removeItems(["a"]));
    expect(hasCard(one.result.current.layout, "a")).toBe(false);
    expect(hasCard(other.result.current.layout, "a")).toBe(true);
    expect(hasCard(doc.result.current.layout, "a")).toBe(true);
    expect(other.result.current.canUndo).toBe(false);
  });
});

describe("useDocHistory (menu bar)", () => {
  it("acts on the layout of the document in front", () => {
    const key = docLayoutKey(7, "life");
    const canvas = renderHook(() => useDocLayout<K>(key, make));
    const bar = renderHook(() => useDocHistory(key));
    expect(bar.result.current.canUndo).toBe(false);

    act(() => canvas.result.current.edit((l) => moveItems(l, ["a"], GRID, 0)));
    expect(bar.result.current.canUndo).toBe(true);
    act(() => bar.result.current.undo());
    expect(canvas.result.current.layout.widgets.find((w) => w.id === "a")?.x).toBe(0);
    expect(bar.result.current.canRedo).toBe(true);
    act(() => bar.result.current.redo());
    expect(canvas.result.current.layout.widgets.find((w) => w.id === "a")?.x).toBe(GRID);

    act(() => bar.result.current.selectAll());
    expect(canvas.result.current.selection).toEqual(["a", "b"]);
    expect(bar.result.current.hasSelection).toBe(true);
    act(() => bar.result.current.deleteSelection());
    expect(canvas.result.current.layout.widgets).toEqual([]);
    expect(bar.result.current.hasSelection).toBe(false);
  });

  it("does nothing without a document canvas in front", () => {
    const bar = renderHook(() => useDocHistory(null));
    expect(bar.result.current.canUndo).toBe(false);
    expect(() => act(() => bar.result.current.undo())).not.toThrow();
    expect(bar.result.current.hasSelection).toBe(false);
  });

  it("sees the canvas that opens after it", () => {
    const key = docLayoutKey(9, "life");
    const bar = renderHook(() => useDocHistory(key));
    const canvas = renderHook(() => useDocLayout<K>(key, make));
    act(() => canvas.result.current.edit((l) => moveItems(l, ["a"], GRID, 0)));
    expect(bar.result.current.canUndo).toBe(true);
  });
});
