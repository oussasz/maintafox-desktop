import { describe, expect, it } from "vitest";

import type { RbdSpec } from "@/services/reliability-model-service";

import {
  type RbdDoc,
  addCcf,
  addEdge,
  addNode,
  addPage,
  blockWidth,
  docFromSpec,
  docToSpec,
  emptyDoc,
  parseDoc,
  removeItems,
  removePage,
} from "../rbd-doc";

const LABELS = { page: "Page 1", input: "E", output: "S" };

/** Builds a diagram from node kinds and wires written as "a>b". */
function diagram(
  nodes: Record<string, "block" | "vote" | "subsystem">,
  wires: string[],
  votes: Record<string, number> = {},
): RbdDoc {
  let doc = emptyDoc("Page 1", "E", "S");
  const entry = doc.nodes[0]?.id as string;
  const exit = doc.nodes[1]?.id as string;
  const ids: Record<string, string> = { E: entry, S: exit };
  let y = 105;
  for (const [name, kind] of Object.entries(nodes)) {
    const r = addNode(doc, "p1", kind, 210, y, name);
    doc = r.doc;
    ids[name] = r.id;
    y += 84;
  }
  for (const [name, k] of Object.entries(votes)) {
    const n = doc.nodes.find((x) => x.id === ids[name]);
    if (n) n.k = k;
  }
  for (const w of wires) {
    const [a, b] = w.split(">");
    const r = addEdge(doc, ids[a as string] as string, ids[b as string] as string);
    expect(r, w).not.toBeNull();
    doc = (r as { doc: RbdDoc }).doc;
  }
  return doc;
}

function labelsOf(spec: RbdSpec, id: string): string {
  const n = spec.nodes.find((x) => x.id === id);
  if (!n) return "?";
  if (n.node_type === "block") return n.label;
  const inner = n.children.map((c) => labelsOf(spec, c)).join(",");
  return n.node_type === "series" ? `S(${inner})` : `P${n.k ?? 1}(${inner})`;
}

describe("blockWidth", () => {
  it("fits the name on one line, from the base width up to a maximum, on the grid", () => {
    expect(blockWidth("Pompe")).toBe(147);
    expect(blockWidth("Collecteur et vannes")).toBeGreaterThan(147);
    // a long name goes over two lines instead of widening the block without end
    expect(blockWidth("P-102 Pompe alimentation chaudière (secours)")).toBeLessThanOrEqual(231);
    expect(blockWidth("P-101 Pompe alimentation chaudière")).toBeGreaterThan(blockWidth("Pompe"));
    expect(blockWidth("x".repeat(200))).toBe(231);
    expect(blockWidth("Collecteur et vannes") % 21).toBe(0);
  });
});

describe("docToSpec", () => {
  it("reads the pumping diagram: 1 out of 2 pumps, then a valve and a motor in series", () => {
    const doc = diagram({ P1: "block", P2: "block", V: "vote", Vanne: "block", Moteur: "block" }, [
      "E>P1",
      "E>P2",
      "P1>V",
      "P2>V",
      "V>Vanne",
      "Vanne>Moteur",
      "Moteur>S",
    ]);
    const { spec, issues } = docToSpec(doc);
    expect(issues).toEqual([]);
    expect(labelsOf(spec, spec.root_id)).toBe("S(P1(P1,P2),Vanne,Moteur)");
  });

  it("counts k out of n from the vote node", () => {
    const doc = diagram(
      { A: "block", B: "block", C: "block", V: "vote" },
      ["E>A", "E>B", "E>C", "A>V", "B>V", "C>V", "V>S"],
      { V: 2 },
    );
    const { spec, issues } = docToSpec(doc);
    expect(issues).toEqual([]);
    expect(labelsOf(spec, spec.root_id)).toBe("P2(A,B,C)");
  });

  it("joins a fork straight into the next block (1 out of n without a vote node)", () => {
    const doc = diagram({ A: "block", B: "block", C: "block" }, [
      "E>A",
      "E>B",
      "A>C",
      "B>C",
      "C>S",
    ]);
    const { spec, issues } = docToSpec(doc);
    expect(issues).toEqual([]);
    expect(labelsOf(spec, spec.root_id)).toBe("S(P1(A,B),C)");
  });

  it("nests a branch with its own parallel group", () => {
    const doc = diagram(
      { A: "block", B: "block", C: "block", D: "block", V1: "vote", V2: "vote" },
      ["E>A", "E>D", "A>B", "A>C", "B>V1", "C>V1", "V1>V2", "D>V2", "V2>S"],
    );
    const { spec, issues } = docToSpec(doc);
    expect(issues).toEqual([]);
    expect(labelsOf(spec, spec.root_id)).toBe("P1(S(A,P1(B,C)),D)");
  });

  it("refuses a bridge: it is not a series-parallel diagram", () => {
    const doc = diagram({ A: "block", B: "block", C: "block", D: "block", X: "block" }, [
      "E>A",
      "E>B",
      "A>C",
      "A>X",
      "B>X",
      "X>D",
      "C>S",
      "D>S",
    ]);
    const { issues } = docToSpec(doc);
    expect(issues.map((i) => i.code)).toContain("not_series_parallel");
  });

  it("reports a vote whose count does not match its branches", () => {
    const doc = diagram(
      { A: "block", B: "block", V: "vote" },
      ["E>A", "E>B", "A>V", "B>V", "V>S"],
      { V: 3 },
    );
    expect(docToSpec(doc).issues.map((i) => i.code)).toContain("vote_k");
  });

  it("reports a block with nothing after it", () => {
    const doc = diagram({ A: "block" }, ["E>A"]);
    expect(docToSpec(doc).issues.map((i) => i.code)).toContain("dangling");
  });

  it("reports a block the input does not lead to instead of leaving it out", () => {
    const doc = diagram({ A: "block", B: "block" }, ["E>A", "A>S"]);
    const { issues } = docToSpec(doc);
    const loose = doc.nodes.find((n) => n.label === "B");
    expect(issues).toContainEqual(
      expect.objectContaining({ code: "dangling", node_id: loose?.id }),
    );
  });

  it("reports an empty diagram", () => {
    const doc = diagram({}, ["E>S"]);
    expect(docToSpec(doc).issues.map((i) => i.code)).toContain("empty_diagram");
  });

  it("reads a subsystem as the tree of its page, once", () => {
    let doc = emptyDoc("Page 1", "E", "S");
    const p = addPage(doc, "Refoulement", "E", "S");
    doc = p.doc;
    const sub = addNode(doc, "p1", "subsystem", 210, 105, "Refoulement");
    doc = sub.doc;
    doc = {
      ...doc,
      nodes: doc.nodes.map((n) => (n.id === sub.id ? { ...n, sub_page: p.id } : n)),
    };
    const inner = addNode(doc, p.id, "block", 210, 105, "Pompe");
    doc = inner.doc;
    const entry = (id: string, kind: "input" | "output") =>
      doc.nodes.find((n) => n.page === id && n.kind === kind)?.id as string;
    doc = (addEdge(doc, entry("p1", "input"), sub.id) as { doc: RbdDoc }).doc;
    doc = (addEdge(doc, sub.id, entry("p1", "output")) as { doc: RbdDoc }).doc;
    doc = (addEdge(doc, entry(p.id, "input"), inner.id) as { doc: RbdDoc }).doc;
    doc = (addEdge(doc, inner.id, entry(p.id, "output")) as { doc: RbdDoc }).doc;
    const { spec, issues } = docToSpec(doc);
    expect(issues).toEqual([]);
    expect(labelsOf(spec, spec.root_id)).toBe("S(Pompe)");
    // The same page used by a second subsystem is refused.
    const again = addNode(doc, "p1", "subsystem", 420, 105, "Encore");
    doc = {
      ...again.doc,
      nodes: again.doc.nodes.map((n) => (n.id === again.id ? { ...n, sub_page: p.id } : n)),
    };
    const exit = entry("p1", "output");
    doc = { ...doc, edges: doc.edges.filter((e) => !(e.from === sub.id && e.to === exit)) };
    doc = (addEdge(doc, sub.id, again.id) as { doc: RbdDoc }).doc;
    doc = (addEdge(doc, again.id, exit) as { doc: RbdDoc }).doc;
    expect(docToSpec(doc).issues.map((i) => i.code)).toContain("subsystem_reused");
  });
});

describe("docFromSpec", () => {
  const spec: RbdSpec = {
    root_id: "root",
    nodes: [
      {
        id: "root",
        label: "Station",
        node_type: "series",
        children: ["pumps", "valve"],
        k: null,
        source: null,
        group: null,
        mttr_hours: null,
      },
      {
        id: "pumps",
        label: "Pompes",
        node_type: "parallel",
        children: ["a", "b", "c"],
        k: 2,
        source: null,
        group: null,
        mttr_hours: null,
      },
      {
        id: "a",
        label: "A",
        node_type: "block",
        children: [],
        k: null,
        source: { kind: "weibull", beta: 1.6, eta: 18200 },
        group: "Pompes",
        mttr_hours: 12,
      },
      {
        id: "b",
        label: "B",
        node_type: "block",
        children: [],
        k: null,
        source: { kind: "study_fit" },
        group: "Pompes",
        mttr_hours: 12,
      },
      {
        id: "c",
        label: "C",
        node_type: "block",
        children: [],
        k: null,
        source: { kind: "exponential", mtbf_hours: 900 },
        group: null,
        mttr_hours: null,
      },
      {
        id: "valve",
        label: "Vanne",
        node_type: "block",
        children: [],
        k: null,
        source: { kind: "rate", per_hour: 0.0001 },
        group: null,
        mttr_hours: null,
      },
    ],
  };

  it("lays a stored tree out and reads back the same structure and values", () => {
    const doc = docFromSpec(spec, LABELS);
    const back = docToSpec(doc);
    expect(back.issues).toEqual([]);
    expect(labelsOf(back.spec, back.spec.root_id)).toBe("S(P2(A,B,C),Vanne)");
    const a = back.spec.nodes.find((n) => n.id === "a");
    expect(a?.source).toEqual({ kind: "weibull", beta: 1.6, eta: 18200 });
    expect(a?.mttr_hours).toBe(12);
    expect(a?.group).toBe("Pompes");
  });

  it("keeps every element on the grid and the wires between neighbours only", () => {
    const doc = docFromSpec(spec, LABELS);
    for (const n of doc.nodes) {
      expect(n.x % 21).toBe(0);
      expect(n.y % 21).toBe(0);
    }
    expect(doc.nodes.filter((n) => n.kind === "vote")).toHaveLength(1);
  });

  it("survives a stored round trip", () => {
    const doc = docFromSpec(spec, LABELS);
    expect(parseDoc(JSON.parse(JSON.stringify(doc)))).toEqual(doc);
    expect(parseDoc({ v: 2 })).toBeNull();
    expect(parseDoc(null)).toBeNull();
  });
});

describe("edits", () => {
  it("refuses a wire into an entry, out of an exit, twice, or across pages", () => {
    let doc = emptyDoc("Page 1", "E", "S");
    const [entry, exit] = doc.nodes.map((n) => n.id) as [string, string];
    const b = addNode(doc, "p1", "block", 210, 105, "B");
    doc = b.doc;
    expect(addEdge(doc, b.id, entry)).toBeNull();
    expect(addEdge(doc, exit, b.id)).toBeNull();
    doc = (addEdge(doc, entry, b.id) as { doc: RbdDoc }).doc;
    expect(addEdge(doc, entry, b.id)).toBeNull();
    const p = addPage(doc, "P2", "E", "S");
    const other = p.doc.nodes.find((n) => n.page === p.id && n.kind === "output")?.id as string;
    expect(addEdge(p.doc, b.id, other)).toBeNull();
  });

  it("removing a block removes its wires and dissolves a group left with one block", () => {
    let doc = emptyDoc("Page 1", "E", "S");
    const a = addNode(doc, "p1", "block", 210, 105, "A");
    const b = addNode(a.doc, "p1", "block", 210, 189, "B");
    doc = b.doc;
    doc = (addEdge(doc, doc.nodes[0]?.id as string, a.id) as { doc: RbdDoc }).doc;
    const g = addCcf(doc, [a.id, b.id], "Pompes");
    expect(g).not.toBeNull();
    doc = (g as { doc: RbdDoc }).doc;
    doc = removeItems(doc, [b.id]);
    expect(doc.ccf).toHaveLength(0);
    doc = removeItems(doc, [a.id]);
    expect(doc.edges).toHaveLength(0);
    // The entry and the exit of a page can be removed too (the palette puts them back).
    expect(
      removeItems(
        doc,
        doc.nodes.map((n) => n.id),
      ).nodes,
    ).toHaveLength(0);
  });

  it("a common-cause group needs two blocks of one page", () => {
    let doc = emptyDoc("Page 1", "E", "S");
    const a = addNode(doc, "p1", "block", 210, 105, "A");
    doc = a.doc;
    expect(addCcf(doc, [a.id], "x")).toBeNull();
  });

  it("removing a page blanks the subsystems that stood for it and never removes the first", () => {
    let doc = emptyDoc("Page 1", "E", "S");
    const p = addPage(doc, "P2", "E", "S");
    doc = p.doc;
    const s = addNode(doc, "p1", "subsystem", 210, 105, "Sub");
    doc = {
      ...s.doc,
      nodes: s.doc.nodes.map((n) => (n.id === s.id ? { ...n, sub_page: p.id } : n)),
    };
    doc = removePage(doc, p.id);
    expect(doc.pages).toHaveLength(1);
    expect(doc.nodes.find((n) => n.id === s.id)?.sub_page).toBeNull();
    expect(removePage(doc, "p1").pages).toHaveLength(1);
  });
});
