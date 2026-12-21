import { describe, expect, it } from "vitest";

import type { RbdSpec, SimulationResult } from "@/services/reliability-model-service";

import {
  ADV_NODE_H,
  ADV_NODE_W,
  type EventTreeDraft,
  type EventTreeLabels,
  type RbdGraphLabels,
  MAX_BARRIERS,
  addBarrier,
  consequenceOf,
  defaultSimParams,
  emptyEventTree,
  eventTreeGraph,
  eventTreeInput,
  eventTreeIssue,
  eventTreePositions,
  eventTreeShape,
  eventTreeValid,
  expandSelection,
  fillPositions,
  layoutTree,
  leafMask,
  moveBarrier,
  rbdGraph,
  rbdPositions,
  removeBarrier,
  removeTreeItems,
  selectionKey,
  sequenceNumber,
  sequenceOrder,
  setConsequence,
  simulationInput,
  updateBarrier,
  withResultBlocks,
} from "../advanced-doc";

function tree(n: number, over: Partial<EventTreeDraft> = {}): EventTreeDraft {
  let d: EventTreeDraft = { ...emptyEventTree(), initiator: "Fuite", frequency: 0.5, ...over };
  for (let i = 0; i < n; i++) {
    const r = addBarrier(d, `Barrière ${i + 1}`, `k${i}`);
    if (!r) throw new Error("full");
    d = updateBarrier(r.draft, `k${i}`, { p: 0.1 });
  }
  return d;
}

const labels: EventTreeLabels = {
  initiator: "Initiating event",
  barrier: (n) => `Barrier ${n}`,
  sequence: (n) => `Sequence ${n}`,
  works: "works",
  fails: "fails",
  p: (v) => `${Math.round(v * 100)} %`,
  perYear: (v) => `${v} /yr`,
};

describe("event tree validity", () => {
  it("names what is missing, in order", () => {
    expect(eventTreeIssue(emptyEventTree())).toBe("needInitiator");
    expect(eventTreeIssue({ ...emptyEventTree(), initiator: "x" })).toBe("needFrequency");
    expect(eventTreeIssue({ ...emptyEventTree(), initiator: "x", frequency: 0 })).toBe(
      "needFrequency",
    );
    expect(eventTreeIssue(tree(0))).toBe("needBarrier");
    expect(eventTreeIssue(updateBarrier(tree(2), "k1", { label: "  " }))).toBe("needBarrierLabel");
    expect(eventTreeIssue(updateBarrier(tree(2), "k1", { p: null }))).toBe("needProbability");
    expect(eventTreeIssue(updateBarrier(tree(2), "k1", { p: 1.2 }))).toBe("needProbability");
    expect(eventTreeValid(tree(2))).toBe(true);
    expect(eventTreeValid(updateBarrier(tree(1), "k0", { p: 0 }))).toBe(true);
    expect(eventTreeValid(updateBarrier(tree(1), "k0", { p: 1 }))).toBe(true);
  });

  it("builds the engine input with one consequence slot per sequence", () => {
    let d = tree(2);
    d = setConsequence(d, 3, " Rejet ");
    d = { ...d, initiator: " Fuite " };
    const input = eventTreeInput(d);
    expect(input).toEqual({
      initiating_event: "Fuite",
      frequency_per_year: 0.5,
      barriers: [
        { label: "Barrière 1", failure_probability: 0.1 },
        { label: "Barrière 2", failure_probability: 0.1 },
      ],
      consequences: [null, null, null, " Rejet ".trim()],
    });
    expect(eventTreeInput(tree(0))).toBeNull();
    expect(eventTreeInput(emptyEventTree())).toBeNull();
  });
});

describe("barriers", () => {
  it("stops at the engine's limit", () => {
    const d = tree(MAX_BARRIERS);
    expect(d.barriers).toHaveLength(6);
    expect(addBarrier(d, "7")).toBeNull();
  });

  it("generates a key that is not taken", () => {
    const a = addBarrier(emptyEventTree(), "A");
    expect(a?.key).toMatch(/^b/);
    const b = a && addBarrier(a.draft, "B");
    expect(b?.key).not.toBe(a?.key);
  });

  it("reorders without losing a consequence", () => {
    let d = setConsequence(tree(2), 2, "Seule la 2e défaille");
    d = moveBarrier(d, "k1", -1);
    expect(d.barriers.map((b) => b.key)).toEqual(["k1", "k0"]);
    // The sequence in which only k1 fails is now mask 1.
    expect(consequenceOf(d, 1)).toBe("Seule la 2e défaille");
    expect(moveBarrier(d, "k1", -1)).toBe(d);
  });

  it("removes a barrier, keeping the sequences in which it worked", () => {
    let d = tree(2);
    d = setConsequence(d, 0, "Arrêt sûr");
    d = setConsequence(d, 1, "k0 défaille");
    d = setConsequence(d, 2, "k1 défaille");
    d = setConsequence(d, 3, "Rejet");
    const r = removeBarrier(d, "k1");
    expect(r.barriers.map((b) => b.key)).toEqual(["k0"]);
    expect(consequenceOf(r, 0)).toBe("Arrêt sûr");
    expect(consequenceOf(r, 1)).toBe("k0 défaille");
    expect(Object.keys(r.consequences)).toHaveLength(2);
    expect(removeBarrier(d, "nope")).toBe(d);
  });

  it("deletes barriers and result blocks together", () => {
    let d = tree(2);
    d = { ...d, layout: withResultBlocks(d.layout) };
    const ids = d.layout.widgets.map((w) => w.id);
    const out = removeTreeItems(d, ["k0", ids[0] as string]);
    expect(out.barriers.map((b) => b.key)).toEqual(["k1"]);
    expect(out.layout.widgets).toHaveLength(1);
  });

  it("clears a consequence when its text is emptied", () => {
    const d = setConsequence(setConsequence(tree(1), 1, "Rejet"), 1, "  ");
    expect(d.consequences).toEqual({});
  });
});

describe("sequence order", () => {
  it("reads every barrier working first, the last barrier failing first", () => {
    expect(sequenceOrder(1)).toEqual([0, 1]);
    // Two barriers: works/works, works/fails, fails/works, fails/fails.
    expect(sequenceOrder(2)).toEqual([0, 2, 1, 3]);
    expect(sequenceNumber(2, 1)).toBe(3);
    expect(new Set(sequenceOrder(5)).size).toBe(32);
  });
});

describe("tree layout", () => {
  it.each([1, 2, 3, 4, 5, 6])(
    "%i barrier(s): 2^n leaves, one column per barrier, no overlap",
    (n) => {
      const shape = eventTreeShape(n);
      const pos = eventTreePositions(n);
      const leaves = shape.ids.filter((id) => leafMask(id, n) != null);
      expect(leaves).toHaveLength(2 ** n);
      expect(shape.ids).toHaveLength(1 + (2 ** n - 1) + 2 ** n);
      expect(Object.keys(pos).sort()).toEqual([...shape.ids].sort());
      // The initiating event, one column per barrier, the outcomes.
      expect(new Set(Object.values(pos).map((p) => p.x)).size).toBe(n + 2);
      // No two nodes share a spot: same column, rows at least a node height apart.
      const byCol = new Map<number, number[]>();
      for (const p of Object.values(pos)) byCol.set(p.x, [...(byCol.get(p.x) ?? []), p.y]);
      for (const ys of byCol.values()) {
        const sorted = [...ys].sort((a, b) => a - b);
        for (let i = 1; i < sorted.length; i++)
          expect((sorted[i] as number) - (sorted[i - 1] as number)).toBeGreaterThanOrEqual(
            ADV_NODE_H,
          );
      }
      // The leaves are stacked in reading order, top to bottom.
      const ys = sequenceOrder(n).map((m) => pos[`s${m}`]?.y as number);
      expect([...ys].sort((a, b) => a - b)).toEqual(ys);
      // A parent sits between its children.
      for (const [parent, kids] of Object.entries(shape.children)) {
        const py = pos[parent]?.y as number;
        const k = kids.map((c) => pos[c]?.y as number);
        expect(py).toBeGreaterThanOrEqual(Math.min(...k));
        expect(py).toBeLessThanOrEqual(Math.max(...k));
      }
    },
  );

  it("is empty without a barrier", () => {
    expect(eventTreePositions(0)).toEqual({});
    expect(eventTreeShape(0).ids).toEqual([]);
  });

  it("lays out a tree with a shared child once", () => {
    const pos = layoutTree("a", { a: ["b", "c"], b: ["c"], c: [] });
    expect(Object.keys(pos).sort()).toEqual(["a", "b", "c"]);
  });
});

describe("positions", () => {
  it("keeps the moved nodes while every node has one, lays out again when one is missing", () => {
    const auto = eventTreePositions(2);
    const ids = eventTreeShape(2).ids;
    const full = fillPositions(emptyEventTree().layout, ids, auto);
    expect(Object.keys(full.positions)).toHaveLength(ids.length);
    const moved = { ...full, positions: { ...full.positions, ie: { x: 999, y: 999 } } };
    expect(fillPositions(moved, ids, auto)).toBe(moved);
    const grown = eventTreeShape(3).ids;
    const again = fillPositions(moved, grown, eventTreePositions(3));
    expect(again.positions["ie"]).toEqual(eventTreePositions(3)["ie"]);
    expect(Object.keys(again.positions)).toHaveLength(grown.length);
  });

  it("lays out again when a node was taken off", () => {
    const full = fillPositions(
      emptyEventTree().layout,
      eventTreeShape(3).ids,
      eventTreePositions(3),
    );
    const smaller = eventTreeShape(2).ids;
    const again = fillPositions(full, smaller, eventTreePositions(2));
    expect(Object.keys(again.positions).sort()).toEqual([...smaller].sort());
    expect(again.positions["s3"]).toEqual(eventTreePositions(2)["s3"]);
  });
});

describe("selection", () => {
  it("a barrier is one element in all its branches", () => {
    const d = tree(3);
    expect(selectionKey(d, "d1_0")).toBe("k1");
    expect(selectionKey(d, "d1_1")).toBe("k1");
    expect(selectionKey(d, "d2_3")).toBe("k2");
    expect(selectionKey(d, "s5")).toBe("s5");
    expect(selectionKey(d, "w1")).toBe("w1");
    expect(expandSelection(d, ["k0"])).toEqual(["d0_0"]);
    expect(expandSelection(d, ["k2", "s1"])).toEqual(["d2_0", "d2_1", "d2_2", "d2_3", "s1"]);
  });

  it("knows the leaves of the tree", () => {
    expect(leafMask("s3", 2)).toBe(3);
    expect(leafMask("s4", 2)).toBeNull();
    expect(leafMask("ie", 2)).toBeNull();
  });
});

describe("event tree graph", () => {
  it("draws the initiating event, a node per branch and a labelled arrow each way", () => {
    const g = eventTreeGraph(tree(2), null, labels);
    expect(g.nodes).toHaveLength(1 + 3 + 4);
    expect(g.edges).toHaveLength(1 + 2 + 4);
    const first = g.edges.find((e) => e.id === "ie>d0_0");
    expect(first?.label).toBeUndefined();
    expect(g.edges.find((e) => e.id === "d0_0>d1_0")?.label).toBe("works · 90 %");
    expect(g.edges.find((e) => e.id === "d0_0>d1_1")?.label).toBe("fails · 10 %");
    expect(g.nodes.find((x) => x.id === "ie")?.subtitle).toBe("0.5 /yr");
    expect(g.nodes.find((x) => x.id === "d1_1")?.title).toBe("Barrière 2");
    expect(g.nodes.every((x) => x.w === ADV_NODE_W && x.h === ADV_NODE_H)).toBe(true);
    expect(g.edges.filter((e) => e.tone === "danger")).toHaveLength(3);
  });

  it("shows the frequency of each outcome once calculated, and the consequence as its title", () => {
    const d = setConsequence(tree(1), 1, "Rejet");
    const g = eventTreeGraph(
      d,
      {
        sequences: [
          {
            index: 0,
            failed: [false],
            consequence: null,
            probability: 0.9,
            frequency_per_year: 0.45,
          },
          {
            index: 1,
            failed: [true],
            consequence: "Rejet",
            probability: 0.1,
            frequency_per_year: 0.05,
          },
        ],
        total_frequency_per_year: 0.5,
      },
      labels,
    );
    expect(g.nodes.find((x) => x.id === "s1")).toMatchObject({
      title: "Rejet",
      subtitle: "0.05 /yr",
    });
    expect(g.nodes.find((x) => x.id === "s0")).toMatchObject({
      title: "Sequence 1",
      subtitle: "0.45 /yr",
    });
  });

  it("marks a branch whose probability is not typed yet, and names a nameless barrier", () => {
    const g = eventTreeGraph(
      updateBarrier(tree(1, {}), "k0", { p: null, label: "" }),
      null,
      labels,
    );
    expect(g.edges.find((e) => e.id === "d0_0>s1")).toMatchObject({
      label: "fails · ?",
      dashed: true,
    });
    expect(g.nodes.find((x) => x.id === "d0_0")?.title).toBe("Barrier 1");
  });

  it("draws nothing without a barrier", () => {
    expect(eventTreeGraph(tree(0), null, labels)).toEqual({ nodes: [], edges: [] });
  });
});

const spec: RbdSpec = {
  root_id: "root",
  nodes: [
    {
      id: "root",
      label: "Ligne",
      node_type: "series",
      children: ["a", "par"],
      k: null,
      source: null,
      group: null,
      mttr_hours: null,
    },
    {
      id: "a",
      label: "Pompe A",
      node_type: "block",
      children: [],
      k: null,
      source: null,
      group: null,
      mttr_hours: null,
    },
    {
      id: "par",
      label: "Secours",
      node_type: "parallel",
      children: ["b", "c"],
      k: 1,
      source: null,
      group: null,
      mttr_hours: null,
    },
    {
      id: "b",
      label: "Pompe B",
      node_type: "block",
      children: [],
      k: null,
      source: null,
      group: null,
      mttr_hours: null,
    },
    {
      id: "c",
      label: "Pompe C",
      node_type: "block",
      children: [],
      k: null,
      source: null,
      group: null,
      mttr_hours: null,
    },
    {
      id: "orphan",
      label: "Hors diagramme",
      node_type: "block",
      children: [],
      k: null,
      source: null,
      group: null,
      mttr_hours: null,
    },
  ],
};
const rbdLabels: RbdGraphLabels = {
  series: "Series",
  parallel: "Parallel",
  kOfN: (k, n) => `${k} of ${n}`,
  failures: (v) => `${v} failures`,
};

describe("RBD graph", () => {
  it("draws the tree from the root, left to right, without what the root does not reach", () => {
    const g = rbdGraph(spec, null, rbdLabels);
    expect(g.nodes.map((x) => x.id).sort()).toEqual(["a", "b", "c", "par", "root"]);
    expect(g.edges.map((e) => e.id).sort()).toEqual(["par>b", "par>c", "root>a", "root>par"]);
    expect(g.nodes.find((x) => x.id === "root")?.subtitle).toBe("Series");
    expect(g.nodes.find((x) => x.id === "par")?.subtitle).toBe("1 of 2");
    const pos = rbdPositions(spec);
    expect(pos["root"]?.x).toBeLessThan(pos["par"]?.x as number);
    expect(pos["par"]?.x).toBeLessThan(pos["b"]?.x as number);
    expect(pos["b"]?.y).not.toBe(pos["c"]?.y);
    expect(pos["orphan"]).toBeUndefined();
  });

  it("shows the mean failures of a block once simulated", () => {
    const result = {
      blocks: [
        {
          id: "a",
          label: "Pompe A",
          beta: 2,
          eta: 3000,
          mttr_hours: 8,
          mttr_source: "node",
          mean_failures: 1.5,
        },
      ],
    } as unknown as SimulationResult;
    const g = rbdGraph(spec, result, rbdLabels);
    expect(g.nodes.find((x) => x.id === "a")?.subtitle).toBe("1.5 failures");
    expect(g.nodes.find((x) => x.id === "b")?.subtitle).toBeUndefined();
  });

  it("draws nothing without a diagram", () => {
    expect(rbdGraph(null, null, rbdLabels)).toEqual({ nodes: [], edges: [] });
    expect(rbdPositions(null)).toEqual({});
  });
});

describe("simulation input", () => {
  const p = defaultSimParams();
  it("needs the diagram, the mission and the number of trials", () => {
    expect(simulationInput(3, null, 8760, p)).toBeNull();
    expect(simulationInput(3, spec, null, p)).toBeNull();
    expect(simulationInput(3, spec, 0, p)).toBeNull();
    expect(simulationInput(3, spec, 8760, { ...p, trials: null })).toBeNull();
    expect(simulationInput(3, spec, 8760, { ...p, trials: 0 })).toBeNull();
  });

  it("passes the costs and the seed as typed, nothing hidden", () => {
    expect(p.trials).toBe(10000);
    expect(simulationInput(3, spec, 8760, p)).toEqual({
      study_id: 3,
      mission_hours: 8760,
      trials: 10000,
      seed: null,
      spec,
      downtime_cost_per_hour: null,
      repair_cost: null,
    });
    expect(
      simulationInput(3, spec, 100, { trials: 500.4, seed: 7, downtimeCost: 120, repairCost: 900 }),
    ).toMatchObject({ trials: 500, seed: 7, downtime_cost_per_hour: 120, repair_cost: 900 });
  });
});

describe("result blocks", () => {
  it("are put under the drawing once, then left alone", () => {
    const l = withResultBlocks(emptyEventTree().layout);
    expect(l.widgets.map((w) => w.kind)).toEqual(["result", "table"]);
    expect(withResultBlocks(l)).toBe(l);
    const [a, b] = l.widgets;
    expect((b?.x as number) >= (a?.x as number) + (a?.w as number)).toBe(true);
  });
});
