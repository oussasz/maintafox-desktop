import { describe, expect, it } from "vitest";

import {
  addCard,
  addNote,
  cardKinds,
  defaultDocLayout,
  freeSpotUnder,
  hasCard,
  removeCard,
} from "../doc-layout";
import type { WidgetSpecs } from "../graph-layout";
import { GRID } from "../rbd-doc";

type K = "a" | "b" | "c";
const SPECS: WidgetSpecs<K> = {
  a: { min: { w: 4 * GRID, h: 3 * GRID }, size: { w: 10 * GRID, h: 6 * GRID } },
  b: { min: { w: 4 * GRID, h: 3 * GRID }, size: { w: 8 * GRID, h: 5 * GRID } },
  c: { min: { w: 6 * GRID, h: 4 * GRID }, size: { w: 12 * GRID, h: 4 * GRID } },
};

describe("defaultDocLayout", () => {
  it("places each card where its spec says, at its own size when none is given", () => {
    const l = defaultDocLayout(SPECS, [
      { kind: "a", col: 0, row: 0 },
      { kind: "b", col: 11, row: 2, cols: 9, rows: 7 },
    ]);
    expect(l.positions).toEqual({});
    expect(l.texts).toEqual([]);
    expect(l.widgets).toEqual([
      { id: "a", kind: "a", x: 0, y: 0, w: 10 * GRID, h: 6 * GRID },
      { id: "b", kind: "b", x: 11 * GRID, y: 2 * GRID, w: 9 * GRID, h: 7 * GRID },
    ]);
  });

  it("never goes below the minimum size and keeps one card per kind", () => {
    const l = defaultDocLayout(SPECS, [
      { kind: "c", col: 0, row: 0, cols: 2, rows: 1 },
      { kind: "c", col: 5, row: 5 },
    ]);
    expect(l.widgets).toHaveLength(1);
    expect(l.widgets[0]).toMatchObject({ w: 6 * GRID, h: 4 * GRID });
  });
});

describe("cards", () => {
  const base = () => defaultDocLayout(SPECS, [{ kind: "a", col: 0, row: 0 }]);

  it("puts a card under the others at their left edge, once", () => {
    const l = base();
    expect(freeSpotUnder(l)).toEqual({ x: 0, y: 7 * GRID });
    const added = addCard(l, SPECS, "b");
    expect(added.id).toBe("b");
    expect(added.layout.widgets.find((w) => w.kind === "b")).toMatchObject({
      x: 0,
      y: 7 * GRID,
      w: 8 * GRID,
      h: 5 * GRID,
    });
    expect(cardKinds(added.layout)).toEqual(["a", "b"]);
    // A card already there is not added again.
    expect(addCard(added.layout, SPECS, "b").layout).toBe(added.layout);
  });

  it("puts a card where the user clicked (snapped to the grid)", () => {
    const l = addCard(base(), SPECS, "c", { x: 30, y: 50 }).layout;
    const c = l.widgets.find((w) => w.kind === "c");
    expect(c?.x).toBe(Math.round(30 / GRID) * GRID);
    expect(c?.y).toBe(Math.round(50 / GRID) * GRID);
  });

  it("starts at the origin on an empty canvas", () => {
    expect(freeSpotUnder(defaultDocLayout(SPECS, []))).toEqual({ x: 0, y: 0 });
  });

  it("takes a card off and lets it come back", () => {
    const l = base();
    const gone = removeCard(l, "a");
    expect(hasCard(gone, "a")).toBe(false);
    expect(removeCard(gone, "a")).toBe(gone);
    expect(hasCard(addCard(gone, SPECS, "a").layout, "a")).toBe(true);
  });
});

describe("addNote", () => {
  it("adds a note with the given id and text", () => {
    const r = addNote(defaultDocLayout(SPECS, []), { x: 42, y: 63 }, "Check this", "t1");
    expect(r.id).toBe("t1");
    expect(r.layout.texts).toEqual([{ id: "t1", text: "Check this", x: 42, y: 63 }]);
  });
});
