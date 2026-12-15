import { describe, expect, it } from "vitest";

import type { MarkovChain, SystemModel } from "@/services/reliability-model-service";

import {
  type MarkovDraft,
  addLayoutWidget,
  addState,
  addTransition,
  draftFromModel,
  emptyMarkovLayout,
  fillPositions,
  parseMarkovLayout,
  removeItems,
  specOf,
  toCustom,
} from "../markov-doc";

const base = (over: Partial<MarkovDraft> = {}): MarkovDraft => ({
  template: "single",
  equipmentId: null,
  mut: 1000,
  mdt: 10,
  crews: 1,
  startPct: 0,
  ccfPct: 0,
  states: [],
  transitions: [],
  layout: emptyMarkovLayout(),
  ...over,
});

const chain: MarkovChain = {
  states: [
    { id: "f0", label: "0", up: true },
    { id: "f1", label: "1", up: false },
  ],
  transitions: [
    { from: "f0", to: "f1", rate_per_hour: 0.001 },
    { from: "f1", to: "f0", rate_per_hour: 0.1 },
  ],
};

describe("markov-doc", () => {
  it("reads a stored layout and refuses anything else", () => {
    const raw = {
      version: 1,
      positions: { f0: { x: 21, y: 42 }, bad: { x: "a" } },
      widgets: [
        { id: "w1", kind: "result", x: 0, y: 0, w: 1, h: 1 },
        { id: "w2", kind: "nope", x: 0, y: 0, w: 100, h: 100 },
      ],
      texts: [{ id: "t1", text: "n", x: 1, y: 2 }],
    };
    const l = parseMarkovLayout(raw);
    expect(Object.keys(l?.positions ?? {})).toEqual(["f0"]);
    // A block smaller than its minimum is brought back to it; an unknown kind is dropped.
    expect(l?.widgets).toHaveLength(1);
    expect(l?.widgets[0]?.w).toBeGreaterThan(1);
    expect(l?.texts).toHaveLength(1);
    expect(parseMarkovLayout({ ...raw, version: 2 })).toBeNull();
    expect(parseMarkovLayout(null)).toBeNull();
    expect(parseMarkovLayout("x")).toBeNull();
  });

  it("derives the engine input, without the layout for the live calculation", () => {
    const d = base({ layout: { ...emptyMarkovLayout(), positions: { f0: { x: 0, y: 0 } } } });
    expect(specOf(d, false)?.workspace).toBeUndefined();
    expect(specOf(d, true)?.workspace).toEqual(d.layout);
    expect(specOf(base({ mut: null }), true)).toBeNull();
    expect(specOf(base({ mdt: 0.001 }), true)).toBeNull();
    expect(
      specOf(base({ template: "standby", startPct: 5 }), false)?.architecture?.start_failure,
    ).toBeCloseTo(0.05);
  });

  it("is valid as a typed chain only with two states and a time on every transition", () => {
    const s = [
      { id: "a", label: "A", up: true },
      { id: "b", label: "B", up: false },
    ];
    const t = (hours: number | null, to = "b") => [{ key: "t1", from: "a", to, hours }];
    expect(
      specOf(base({ template: "custom", states: s, transitions: t(50) }), false),
    ).not.toBeNull();
    expect(specOf(base({ template: "custom", states: s, transitions: t(null) }), false)).toBeNull();
    expect(
      specOf(base({ template: "custom", states: s, transitions: t(50, "a") }), false),
    ).toBeNull();
    expect(
      specOf(base({ template: "custom", states: s, transitions: t(50, "zz") }), false),
    ).toBeNull();
    expect(
      specOf(base({ template: "custom", states: s.slice(0, 1), transitions: [] }), false),
    ).toBeNull();
    expect(
      specOf(
        base({ template: "custom", states: [{ ...s[0]!, label: " " }, s[1]!], transitions: t(50) }),
        false,
      ),
    ).toBeNull();
  });

  it("opens with the stored model and its layout, else the first equipment's figures", () => {
    const model = {
      equipment: [
        { equipment_id: 4, mtbf_hours: 900, mean_down_time_hours: 12, calendar_basis: false },
      ],
    } as unknown as SystemModel;
    const fresh = draftFromModel(model, null);
    expect(fresh.equipmentId).toBe(4);
    expect(fresh.mut).toBe(900);
    expect(fresh.mdt).toBe(12);
    const saved = {
      spec: {
        template: "custom",
        custom: chain,
        workspace: { version: 1, positions: { f0: { x: 21, y: 21 } }, widgets: [], texts: [] },
      },
    } as unknown as NonNullable<SystemModel["markov"]>;
    const d = draftFromModel(model, saved);
    expect(d.template).toBe("custom");
    expect(d.states.map((s) => s.id)).toEqual(["f0", "f1"]);
    expect(d.transitions.map((x) => x.hours)).toEqual([1000, 10]);
    expect(d.layout.positions["f0"]).toEqual({ x: 21, y: 21 });
  });

  it("starts a typed chain from the generated one, keeping the state ids (and so the places)", () => {
    const d = base({
      layout: { ...emptyMarkovLayout(), positions: { f0: { x: 0, y: 0 }, f1: { x: 210, y: 0 } } },
    });
    const c = toCustom(d, chain, (s) => `état ${s.label}`);
    expect(c.template).toBe("custom");
    expect(c.equipmentId).toBeNull();
    expect(c.states.map((s) => s.id)).toEqual(["f0", "f1"]);
    expect(c.states[0]?.label).toBe("état 0");
    expect(c.layout.positions["f1"]).toEqual({ x: 210, y: 0 });
    expect(toCustom(c, chain, (s) => s.label)).toBe(c);
  });

  it("places every state: a row for a generated chain, new states under the others", () => {
    const l = fillPositions(emptyMarkovLayout(), ["f0", "f1", "f2"], true);
    const xs = ["f0", "f1", "f2"].map((id) => l.positions[id]?.x ?? Number.NaN);
    expect(xs[0]).toBeLessThan(xs[1] as number);
    expect(xs[1]).toBeLessThan(xs[2] as number);
    expect(new Set(["f0", "f1", "f2"].map((id) => l.positions[id]?.y)).size).toBe(1);
    const again = fillPositions(l, ["f0", "f1", "f2", "f3"], true);
    expect((again.positions["f3"]?.y ?? 0) > (l.positions["f0"]?.y ?? 0)).toBe(true);
    // Nothing to change: the same layout comes back; a state that is gone loses its place.
    expect(fillPositions(l, ["f0", "f1", "f2"], true)).toBe(l);
    expect(Object.keys(fillPositions(l, ["f0"], true).positions)).toEqual(["f0"]);
  });

  it("adds states and transitions to a typed chain, never a doubled or self transition", () => {
    const d = base({ template: "custom" });
    const a = addState(d, { x: 30, y: 30 }, "A", true, "a");
    const b = addState(a.draft, { x: 300, y: 10 }, "B", false, "b");
    expect(b.draft.states.map((s) => s.id)).toEqual(["a", "b"]);
    expect(b.draft.layout.positions["a"]).toEqual({ x: 21, y: 21 });
    const t = addTransition(b.draft, "a", "b", "t1");
    expect(t?.draft.transitions).toEqual([{ key: "t1", from: "a", to: "b", hours: null }]);
    expect(addTransition(t!.draft, "a", "b")).toBeNull();
    expect(addTransition(t!.draft, "a", "a")).toBeNull();
  });

  it("removing a state takes its transitions and place; a generated chain keeps its states", () => {
    let d = base({ template: "custom" });
    d = addState(d, { x: 0, y: 0 }, "A", true, "a").draft;
    d = addState(d, { x: 210, y: 0 }, "B", false, "b").draft;
    d = addTransition(d, "a", "b", "t1")!.draft;
    d = addTransition(d, "b", "a", "t2")!.draft;
    const t1 = removeItems(d, ["t1"]);
    expect(t1.transitions.map((x) => x.key)).toEqual(["t2"]);
    const gone = removeItems(d, ["a"]);
    expect(gone.states.map((s) => s.id)).toEqual(["b"]);
    expect(gone.transitions).toHaveLength(0);
    expect(gone.layout.positions["a"]).toBeUndefined();
    const gen = base({ states: d.states, layout: d.layout });
    expect(removeItems(gen, ["a"])).toBe(gen);
  });

  it("removes result blocks", () => {
    const w = addLayoutWidget(base(), "result", { x: 0, y: 0 }, "w1");
    expect(w.draft.layout.widgets).toHaveLength(1);
    expect(removeItems(w.draft, ["w1"]).layout.widgets).toHaveLength(0);
  });
});
