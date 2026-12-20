import { describe, expect, it } from "vitest";

import {
  type Box,
  anchorOn,
  circlePositions,
  emptyGraphLayout,
  freeSpotBelow,
  linkGeometry,
  moveItems,
  resizeWidget,
} from "../graph-layout";
import { MK_WIDGETS } from "../markov-doc";

const box = (x: number, y: number): Box => ({ x, y, w: 147, h: 63, shape: "rect" });

describe("graph-layout", () => {
  it("leaves a box where the line to its target crosses its outline", () => {
    expect(anchorOn(box(0, 0), { x: 400, y: 0 })).toEqual({ x: 73.5, y: 0 });
    expect(anchorOn(box(0, 0), { x: 0, y: -400 })).toEqual({ x: 0, y: -31.5 });
    const c: Box = { x: 0, y: 0, w: 40, h: 40, shape: "circle" };
    expect(anchorOn(c, { x: 100, y: 0 })).toEqual({ x: 20, y: 0 });
  });

  it("draws a straight link, and bends two opposite links to either side", () => {
    const a = box(0, 0);
    const b = box(300, 0);
    expect(linkGeometry(a, b).d.startsWith("M")).toBe(true);
    expect(linkGeometry(a, b).d.includes("Q")).toBe(false);
    const go = linkGeometry(a, b, { reverse: true });
    const back = linkGeometry(b, a, { reverse: true });
    expect(go.d.includes("Q")).toBe(true);
    // Forward above the line, backward below it (screen y grows downwards).
    expect(go.label.y).toBeLessThan(0);
    expect(back.label.y).toBeGreaterThan(0);
  });

  it("bends a link around a node that is in its way", () => {
    const g = linkGeometry(box(0, 0), box(600, 0), { others: [box(300, 0)] });
    expect(g.d.includes("Q")).toBe(true);
  });

  it("moves, resizes within the minimum, and finds a spot under the nodes", () => {
    let l = emptyGraphLayout<"result" | "states">(1);
    l = {
      ...l,
      positions: { a: { x: 0, y: 0 } },
      widgets: [{ id: "w", kind: "result", x: 0, y: 0, w: 300, h: 200 }],
    };
    const moved = moveItems(l, ["a", "w"], 22, 0);
    expect(moved.positions["a"]).toEqual({ x: 21, y: 0 });
    expect(moveItems(l, ["a"], 0, 0)).toBe(l);
    const small = resizeWidget(l, MK_WIDGETS, "w", 1, 1);
    expect(small.widgets[0]?.w).toBe(MK_WIDGETS.result.min.w);
    const spot = freeSpotBelow({ ...l, widgets: [] }, () => ({ w: 147, h: 63 }));
    expect(spot.y).toBeGreaterThan(31);
  });

  it("puts nodes on a circle that grows with their number", () => {
    const few = circlePositions(["a", "b", "c"], 147);
    const many = circlePositions(
      Array.from({ length: 12 }, (_, i) => `n${i}`),
      147,
    );
    const r = (p: { x: number; y: number }) => Math.hypot(p.x, p.y);
    expect(r(many["n0"] ?? { x: 0, y: 0 })).toBeGreaterThan(r(few["a"] ?? { x: 0, y: 0 }));
    expect(circlePositions(["only"], 147)["only"]).toEqual({ x: 0, y: 0 });
  });
});
