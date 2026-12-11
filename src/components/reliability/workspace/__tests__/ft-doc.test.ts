import { describe, expect, it } from "vitest";

import type { FtNode, FtSpec } from "@/services/reliability-model-service";

import {
  FT_NODE_H,
  FT_NODE_W,
  FT_WIDGET_MIN,
  addWidget,
  addNodeAt,
  autoLayout,
  canLink,
  emptyLayout,
  ensureLayout,
  linkNodes,
  moveItems,
  parseFtLayout,
  reachableIds,
  removeNodes,
  removeSelection,
  resizeWidget,
  treeEdges,
  unlinkEdge,
  addText,
  setText,
} from "../ft-doc";

const node = (
  id: string,
  type: FtNode["node_type"],
  inputs: string[] = [],
  k?: number,
): FtNode => ({
  id,
  label: id,
  node_type: type,
  inputs,
  source: null,
  ...(k != null ? { k } : {}),
});

/** top = OR(g1, g2); g1 = AND(a, b); g2 = vote 2/3 (b, c, d). `b` is shared. */
function tree(): FtSpec {
  return {
    top_id: "top",
    nodes: [
      node("top", "or", ["g1", "g2"]),
      node("g1", "and", ["a", "b"]),
      node("g2", "vote", ["b", "c", "d"], 2),
      node("a", "basic"),
      node("b", "basic"),
      node("c", "basic"),
      node("d", "basic"),
    ],
  };
}

const overlap = (p: Record<string, { x: number; y: number }>, a: string, b: string): boolean => {
  const pa = p[a];
  const pb = p[b];
  if (!pa || !pb) return false;
  return Math.abs(pa.x - pb.x) < FT_NODE_W && Math.abs(pa.y - pb.y) < FT_NODE_H;
};

describe("ft-doc layout", () => {
  it("lays the tree out top-down with no overlap and the gate over its inputs", () => {
    const spec = tree();
    const p = autoLayout(spec);
    expect(Object.keys(p).sort()).toEqual(spec.nodes.map((n) => n.id).sort());
    const ids = Object.keys(p);
    for (const a of ids) for (const b of ids) if (a < b) expect(overlap(p, a, b)).toBe(false);
    // Inputs sit below their gate, the top event on the first row.
    expect(p["top"]?.y).toBeLessThan(p["g1"]?.y ?? 0);
    expect(p["g1"]?.y).toBeLessThan(p["a"]?.y ?? 0);
    expect(p["g1"]?.x).toBe(Math.round(((p["a"]?.x ?? 0) + (p["b"]?.x ?? 0)) / 2 / 21) * 21);
  });

  it("puts elements that lead nowhere in a row under the tree", () => {
    const spec = tree();
    spec.nodes.push(node("lost", "basic"));
    const p = autoLayout(spec);
    const lowest = Math.max(...["top", "g1", "g2", "a", "b", "c", "d"].map((i) => p[i]?.y ?? 0));
    expect(p["lost"]?.y).toBeGreaterThan(lowest);
  });

  it("opens a tree without a stored layout laid out, never empty", () => {
    const spec = tree();
    const l = ensureLayout(spec, emptyLayout());
    expect(Object.keys(l.positions)).toHaveLength(spec.nodes.length);
  });

  it("keeps stored positions, drops removed elements and is stable", () => {
    const spec = tree();
    const l = ensureLayout(spec, emptyLayout());
    expect(ensureLayout(spec, l)).toBe(l);
    const moved = moveItems(l, ["a"], 105, 42);
    expect(moved.positions["a"]?.x).toBe((l.positions["a"]?.x ?? 0) + 105);
    const smaller = removeNodes(spec, ["c"]);
    const next = ensureLayout(smaller, moved);
    expect(next.positions["c"]).toBeUndefined();
    expect(next.positions["a"]).toEqual(moved.positions["a"]);
  });

  it("places a new input under its gate without covering another element", () => {
    const spec = tree();
    const l = ensureLayout(spec, emptyLayout());
    const grown: FtSpec = {
      ...spec,
      nodes: [
        ...spec.nodes.map((n) => (n.id === "g1" ? { ...n, inputs: [...n.inputs, "e"] } : n)),
        node("e", "basic"),
      ],
    };
    const next = ensureLayout(grown, l);
    const p = next.positions;
    expect(p["e"]?.y).toBeGreaterThan(p["g1"]?.y ?? 0);
    for (const id of Object.keys(p)) if (id !== "e") expect(overlap(p, "e", id)).toBe(false);
  });
});

describe("ft-doc tree edits", () => {
  it("lists one link per input, the condition of an inhibit gate flagged", () => {
    const spec: FtSpec = {
      top_id: "t",
      nodes: [node("t", "inhibit", ["x", "c"]), node("x", "basic"), node("c", "basic")],
    };
    expect(treeEdges(spec).map((e) => [e.id, e.condition])).toEqual([
      ["t>x", false],
      ["t>c", true],
    ]);
  });

  it("refuses a link that closes a loop, repeats an input, or leaves a basic event", () => {
    const spec = tree();
    expect(canLink(spec, "g1", "top")).toBe(false);
    expect(canLink(spec, "g1", "g1")).toBe(false);
    expect(canLink(spec, "g1", "a")).toBe(false);
    expect(canLink(spec, "a", "c")).toBe(false);
    expect(canLink(spec, "g1", "c")).toBe(true);
    // g2 -> g1 would be fine, g1 -> g2 -> g1 is not.
    const linked = linkNodes(spec, "g1", "g2");
    expect(canLink(linked, "g2", "g1")).toBe(false);
  });

  it("unlinks an input and releases the k of a vote gate that no longer fits", () => {
    const spec = tree();
    const two = unlinkEdge(unlinkEdge(spec, "g2>c"), "g2>d");
    const g2 = two.nodes.find((n) => n.id === "g2");
    expect(g2?.inputs).toEqual(["b"]);
    expect(g2?.k).toBeNull();
  });

  it("removes an element without taking its inputs, and leaves its common-cause group", () => {
    const spec: FtSpec = {
      ...tree(),
      ccf_groups: [
        {
          id: "grp",
          label: "G",
          model: "beta_factor",
          members: ["c", "d"],
          beta: 0.1,
          gamma: null,
          delta: null,
        },
      ],
    };
    const next = removeNodes(spec, ["g2", "c", "top"]);
    expect(next.nodes.map((n) => n.id)).toEqual(["top", "g1", "a", "b", "d"]);
    expect(next.nodes.find((n) => n.id === "top")?.inputs).toEqual(["g1"]);
    expect(next.ccf_groups?.[0]?.members).toEqual(["d"]);
    // d is no longer reachable from the top event but stays on the canvas.
    expect(reachableIds(next).has("d")).toBe(false);
  });

  it("deletes links, elements and blocks of a selection together", () => {
    const spec = tree();
    const l = ensureLayout(spec, emptyLayout());
    const { layout, id } = addWidget(l, "result", 400, 0);
    const out = removeSelection({ spec, layout }, ["g1>a", "d", id]);
    expect(out.spec.nodes.find((n) => n.id === "g1")?.inputs).toEqual(["b"]);
    expect(out.spec.nodes.some((n) => n.id === "d")).toBe(false);
    expect(out.layout.widgets).toHaveLength(0);
    expect(out.layout.positions["d"]).toBeUndefined();
  });
});

describe("ft-doc blocks and storage", () => {
  it("resizes a result block, never under its minimum", () => {
    const { layout, id } = addWidget(emptyLayout(), "cutsets", 0, 0);
    const bigger = resizeWidget(layout, id, 500, 400);
    expect(bigger.widgets[0]).toMatchObject({ w: 504, h: 399 });
    const tiny = resizeWidget(layout, id, 10, 10);
    expect(tiny.widgets[0]).toMatchObject(FT_WIDGET_MIN.cutsets);
  });

  it("moves blocks and notes with the selection", () => {
    const a = addWidget(emptyLayout(), "importance", 21, 21);
    const moved = moveItems(a.layout, [a.id], 42, -21);
    expect(moved.widgets[0]).toMatchObject({ x: 63, y: 0 });
  });

  it("reads back what it stores, and refuses what is not a layout", () => {
    const spec = tree();
    const l = addWidget(ensureLayout(spec, emptyLayout()), "result", 0, 0).layout;
    expect(parseFtLayout(JSON.parse(JSON.stringify(l)))).toEqual(l);
    expect(parseFtLayout(null)).toBeNull();
    expect(parseFtLayout({ version: 9, positions: {} })).toBeNull();
    const dirty = parseFtLayout({
      version: 1,
      positions: { a: { x: 1, y: 2 }, b: { x: "x", y: 1 } },
      widgets: [{ id: "w", kind: "nope", x: 0, y: 0, w: 1, h: 1 }],
      texts: [{ id: "t", text: "hi", x: 0, y: 0 }],
    });
    expect(Object.keys(dirty?.positions ?? {})).toEqual(["a"]);
    expect(dirty?.widgets).toHaveLength(0);
    expect(dirty?.texts).toHaveLength(1);
  });
});

describe("ft-doc placing", () => {
  it("adds an element where asked and links it to the gate that was selected", () => {
    const spec = tree();
    const layout = ensureLayout(spec, emptyLayout());
    const next = addNodeAt({ spec, layout }, node("e", "basic"), { x: 500, y: 300 }, "g1");
    expect(next.spec.nodes.find((n) => n.id === "g1")?.inputs).toEqual(["a", "b", "e"]);
    expect(next.layout.positions["e"]).toEqual({ x: 504, y: 294 });
    // A basic event cannot take inputs: the element is placed, not linked.
    const lone = addNodeAt({ spec, layout }, node("f", "basic"), { x: 0, y: 0 }, "a");
    expect(lone.spec.nodes.find((n) => n.id === "a")?.inputs).toEqual([]);
    expect(lone.spec.nodes.some((n) => n.id === "f")).toBe(true);
  });
});

describe("ft-doc notes", () => {
  it("changes the text of a note and keeps the layout when nothing changes", () => {
    const placed = addText(emptyLayout(), 21, 21, "Note");
    const id = placed.id;
    const edited = setText(placed.layout, id, "Hypothèse A");
    expect(edited.texts[0]?.text).toBe("Hypothèse A");
    expect(setText(edited, id, "Hypothèse A")).toBe(edited);
    expect(setText(edited, "missing", "x")).toBe(edited);
  });
});
