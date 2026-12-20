import { describe, expect, it } from "vitest";

import { inputsKey } from "@/components/reliability/study/availability-defaults";
import type { Architecture, SystemModel } from "@/services/reliability-model-service";

import {
  type PetriDraft,
  addLayoutText,
  addLayoutWidget,
  archOf,
  defaultPositions,
  draftFromModel,
  emptyPetriLayout,
  fillPositions,
  netNodeIds,
  parsePetriLayout,
  petriNet,
  relayoutNet,
  removeItems,
  specOf,
  stripLayout,
} from "../petri-doc";
import { GRID } from "../rbd-doc";

const arch = (over: Partial<Architecture> = {}): Architecture => ({
  mode: "active",
  units: 2,
  required: 1,
  crews: 1,
  start_failure: 0,
  common_cause_beta: 0,
  ...over,
});

const base = (over: Partial<PetriDraft> = {}): PetriDraft => ({
  mode: "active",
  units: 2,
  required: 1,
  crews: 1,
  startPct: 0,
  ccfPct: 0,
  source: "typed",
  equipmentId: null,
  mut: 1000,
  mdt: 10,
  mission: 8760,
  trials: 2000,
  seed: 7,
  layout: emptyPetriLayout(),
  ...over,
});

const ids = (xs: { id: string }[]) => xs.map((x) => x.id).sort();

describe("petri-doc: the net follows the architecture", () => {
  it("draws an active redundancy with its tokens and the return arc over the net", () => {
    const net = petriNet(arch({ units: 3, required: 2, crews: 2 }));
    expect(ids(net.places)).toEqual(["crews", "rep", "run", "wait"]);
    expect(net.places.find((p) => p.id === "run")?.tokens).toBe(3);
    expect(net.places.find((p) => p.id === "crews")?.tokens).toBe(2);
    expect(ids(net.transitions)).toEqual(["endRepair", "failure", "startRepair"]);
    const arcs = net.arcs.map((a) => a.id);
    expect(arcs).toContain("endRepair>run");
    expect(arcs).not.toContain("endRepair>sb");
    expect(net.arcs.find((a) => a.id === "endRepair>run")?.bend).toBeLessThan(0);
    expect(net.transitions.find((x) => x.id === "failure")?.timed).toBe(true);
    expect(net.transitions.find((x) => x.id === "startRepair")?.timed).toBe(false);
  });

  it("adds the common cause only when β is above zero", () => {
    expect(ids(petriNet(arch()).transitions)).not.toContain("ccf");
    const net = petriNet(arch({ common_cause_beta: 0.05 }));
    expect(ids(net.transitions)).toContain("ccf");
    expect(net.arcs.map((a) => a.id)).toEqual(expect.arrayContaining(["run>ccf", "ccf>wait"]));
  });

  it("adds the standby place and the start transitions for a cold standby", () => {
    const net = petriNet(arch({ mode: "standby", units: 3, required: 1, start_failure: 0 }));
    expect(net.places.find((p) => p.id === "run")?.tokens).toBe(1);
    expect(net.places.find((p) => p.id === "sb")?.tokens).toBe(2);
    expect(ids(net.transitions)).toContain("start");
    expect(ids(net.transitions)).not.toContain("failedStart");
    const arcs = net.arcs.map((a) => a.id);
    expect(arcs).toEqual(expect.arrayContaining(["endRepair>sb", "sb>start", "start>run"]));
    expect(arcs).not.toContain("endRepair>run");
  });

  it("adds the failed start only when a start can fail", () => {
    const net = petriNet(arch({ mode: "standby", start_failure: 0.05 }));
    expect(ids(net.transitions)).toContain("failedStart");
    expect(net.arcs.map((a) => a.id)).toEqual(
      expect.arrayContaining(["sb>failedStart", "failedStart>wait"]),
    );
  });

  it("keeps units needed and crews within the units", () => {
    const a = archOf(base({ units: 2, required: 3, crews: 4 }));
    expect(a.required).toBe(1);
    expect(a.crews).toBe(2);
    expect(archOf(base({ mode: "active", startPct: 5, ccfPct: 10 })).start_failure).toBe(0);
    expect(archOf(base({ mode: "standby", startPct: 5, ccfPct: 10 })).common_cause_beta).toBe(0);
  });
});

describe("petri-doc: positions and layout", () => {
  it("places every node of the net on the grid, running left of waiting left of repair", () => {
    const net = petriNet(arch({ mode: "standby", start_failure: 0.1 }));
    const nodes = netNodeIds(net);
    const pos = defaultPositions(nodes);
    expect(Object.keys(pos).sort()).toEqual([...nodes].sort());
    for (const p of Object.values(pos)) {
      expect(p.x % GRID).toBe(0);
      expect(p.y % GRID).toBe(0);
    }
    expect(pos["run"]?.x).toBeLessThan(pos["wait"]?.x ?? 0);
    expect(pos["wait"]?.x).toBeLessThan(pos["rep"]?.x ?? 0);
  });

  it("reads a stored layout and refuses anything else", () => {
    expect(parsePetriLayout(null)).toBeNull();
    expect(parsePetriLayout({ version: 99, positions: {} })).toBeNull();
    const l = parsePetriLayout({
      version: 1,
      positions: { run: { x: 21, y: 42 }, bad: { x: "a" } },
      widgets: [
        { id: "w1", kind: "result", x: 0, y: 0, w: 1, h: 1 },
        { id: "w2", kind: "states", x: 0, y: 0, w: 100, h: 100 },
      ],
      texts: [{ id: "t1", text: "n", x: 1, y: 2 }],
    });
    expect(Object.keys(l?.positions ?? {})).toEqual(["run"]);
    // An unknown kind of card is dropped; a card smaller than its minimum is brought back to it.
    expect(l?.widgets).toHaveLength(1);
    expect(l?.widgets[0]?.w).toBeGreaterThan(1);
    expect(l?.texts).toHaveLength(1);
  });

  it("never loses a node: a missing position gets its default, a stored one is kept", () => {
    const nodes = netNodeIds(petriNet(arch()));
    const stored = {
      ...emptyPetriLayout(),
      positions: { run: { x: 63, y: 84 }, gone: { x: 0, y: 0 } },
    };
    const filled = fillPositions(stored, nodes);
    expect(Object.keys(filled.positions).sort()).toEqual([...nodes].sort());
    expect(filled.positions["run"]).toEqual({ x: 63, y: 84 });
    expect(filled.positions["gone"]).toBeUndefined();
    // Nothing to change: the same layout comes back.
    expect(fillPositions(filled, nodes)).toBe(filled);
  });

  it("lays the net out again but keeps the cards and notes", () => {
    const nodes = netNodeIds(petriNet(arch()));
    let d = base({ layout: { ...emptyPetriLayout(), positions: { run: { x: 1050, y: 1050 } } } });
    d = addLayoutWidget(d, "result", { x: 0, y: 400 }, "w1").draft;
    d = addLayoutText(d, { x: 10, y: 10 }, "note", "n1").draft;
    const again = relayoutNet(d, nodes);
    expect(again.layout.positions["run"]).toEqual(defaultPositions(nodes)["run"]);
    expect(again.layout.widgets).toHaveLength(1);
    expect(again.layout.texts).toHaveLength(1);
  });

  it("deletes cards and notes only, never a place or a transition", () => {
    let d = addLayoutWidget(base(), "details", { x: 0, y: 0 }, "w1").draft;
    d = addLayoutText(d, { x: 0, y: 0 }, "note", "n1").draft;
    expect(removeItems(d, ["run", "failure"])).toBe(d);
    const out = removeItems(d, ["w1", "n1"]);
    expect(out.layout.widgets).toHaveLength(0);
    expect(out.layout.texts).toHaveLength(0);
  });
});

describe("petri-doc: the simulation's input", () => {
  it("builds the spec from the draft and carries the layout only when saved", () => {
    const d = base({ layout: { ...emptyPetriLayout(), positions: { run: { x: 21, y: 21 } } } });
    const live = specOf(d, null, false);
    expect(live).not.toBeNull();
    expect("workspace" in (live ?? {})).toBe(false);
    expect(live?.life).toEqual({ kind: "exponential", mean_up_hours: 1000 });
    expect(live?.life_from_study_fit).toBe(false);
    const stored = specOf(d, null, true);
    expect(stored?.workspace).toBe(d.layout);
    // The layout never changes what the simulation computes from.
    expect(inputsKey(live)).toBe(inputsKey(stripLayout(stored as NonNullable<typeof stored>)));
    const moved = specOf({ ...d, layout: emptyPetriLayout() }, null, false);
    expect(inputsKey(moved)).toBe(inputsKey(live));
  });

  it("is not valid while a time, the trials or the life is missing or out of range", () => {
    expect(specOf(base({ mdt: null }), null, false)).toBeNull();
    expect(specOf(base({ mut: 0 }), null, false)).toBeNull();
    expect(specOf(base({ mission: 0 }), null, false)).toBeNull();
    expect(specOf(base({ trials: 10 }), null, false)).toBeNull();
    expect(specOf(base({ seed: null }), null, false)).toBeNull();
    // The study fit as life needs a usable fit.
    expect(specOf(base({ source: "fit" }), null, false)).toBeNull();
    expect(specOf(base({ source: "fit" }), [2.2, 2400], false)?.life).toEqual({
      kind: "weibull",
      beta: 2.2,
      eta: 2400,
    });
  });

  it("keeps the equipment only when the life comes from it", () => {
    expect(specOf(base({ source: "equipment", equipmentId: 4 }), null, false)).toMatchObject({
      source_equipment_id: 4,
      life_from_study_fit: false,
    });
    expect(specOf(base({ source: "typed", equipmentId: 4 }), null, false)).toMatchObject({
      source_equipment_id: null,
    });
  });
});

describe("petri-doc: the draft a study opens with", () => {
  const model = (over: Partial<SystemModel> = {}) =>
    ({
      equipment: [
        { equipment_id: 4, mtbf_hours: 1000, mean_down_time_hours: 10, calendar_basis: false },
      ],
      fit: null,
      petri: null,
      ...over,
    }) as unknown as SystemModel;

  it("starts on the study fit when usable, else the first equipment, else typed values", () => {
    expect(draftFromModel(model({ fit: [2.2, 2400] }), null, 744).source).toBe("fit");
    const eq = draftFromModel(model(), null, 744);
    expect(eq).toMatchObject({
      source: "equipment",
      equipmentId: 4,
      mut: 1000,
      mdt: 10,
      mission: 744,
    });
    // A fit outside the usable shape range is not offered.
    expect(draftFromModel(model({ fit: [50, 2400] }), null, 744).source).toBe("equipment");
    expect(draftFromModel(model({ equipment: [] }), null, 744).source).toBe("typed");
  });

  it("restores the saved model: architecture, life, seed and layout", () => {
    const saved = {
      spec: {
        architecture: arch({
          mode: "standby",
          units: 3,
          required: 2,
          crews: 2,
          start_failure: 0.05,
        }),
        life: { kind: "exponential", mean_up_hours: 500 },
        mean_down_hours: 20,
        mission_hours: 1000,
        trials: 1000,
        seed: 42,
        life_from_study_fit: false,
        source_equipment_id: null,
        workspace: { version: 1, positions: { run: { x: 21, y: 42 } }, widgets: [], texts: [] },
      },
    } as unknown as NonNullable<SystemModel["petri"]>;
    const d = draftFromModel(model(), saved, 744);
    expect(d).toMatchObject({
      mode: "standby",
      units: 3,
      required: 2,
      crews: 2,
      mut: 500,
      mdt: 20,
      mission: 1000,
      trials: 1000,
      seed: 42,
      source: "typed",
    });
    expect(d.startPct).toBeCloseTo(5);
    expect(d.layout.positions["run"]).toEqual({ x: 21, y: 42 });
    // The saved model round-trips to the same inputs.
    expect(inputsKey(specOf(d, null, false))).toBe(inputsKey(stripLayout(saved.spec)));
  });
});
