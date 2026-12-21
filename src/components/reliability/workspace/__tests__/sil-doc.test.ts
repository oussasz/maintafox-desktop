import { describe, expect, it } from "vitest";

import {
  SIL_MAX_SUBSYSTEMS,
  newSifForm,
  newSubsystem,
} from "@/components/reliability/study/sil-defaults";
import { buildSifInput } from "@/components/reliability/study/sil-defaults";
import type { SavedSif } from "@/services/reliability-model-service";

import {
  SIL_END,
  SIL_PITCH,
  SIL_START,
  type SilDraft,
  addLayoutWidget,
  addSubsystem,
  chainEdges,
  chainPositions,
  draftFromModel,
  emptySilLayout,
  fillPositions,
  inputOf,
  moveLayoutItems,
  moveSubsystem,
  parseSilLayout,
  relayoutChain,
  removeItems,
  storedLayout,
  updateSubsystem,
} from "../sil-doc";

const names = { sensors: "Sensors", logic: "Logic", finals: "Finals" };

function filled(): SilDraft {
  const d = draftFromModel(null, names);
  return {
    ...d,
    form: {
      ...d.form,
      missionHours: 87_600,
      subsystems: d.form.subsystems.map((s) => ({ ...s, lambdaDFit: 500, dcPct: 60 })),
    },
  };
}

function savedOf(d: SilDraft, workspace: unknown): SavedSif {
  const input = buildSifInput(d.form);
  if (!input) throw new Error("incomplete draft");
  return {
    input,
    result: {} as SavedSif["result"],
    saved_at: "2026-12-11T09:00:00Z",
    workspace,
  };
}

describe("sil-doc", () => {
  it("lays the chain out left to right on the grid", () => {
    const p = chainPositions(["a", "b", "c"]);
    expect(p[SIL_START]).toEqual({ x: 0, y: 0 });
    expect((p["b"]?.x ?? 0) - (p["a"]?.x ?? 0)).toBe(SIL_PITCH);
    expect(p[SIL_END]?.x).toBeGreaterThan(p["c"]?.x ?? 0);
    for (const q of Object.values(p)) {
      expect(q.x % 21).toBe(0);
      expect(q.y % 21).toBe(0);
    }
    expect(chainEdges(["a", "b"]).map((e) => e.id)).toEqual(["start>a", "a>b", "b>end"]);
  });

  it("gives every node a position and keeps the ones already placed", () => {
    const keys = ["a", "b"];
    const whole = fillPositions(emptySilLayout(), keys);
    expect(Object.keys(whole.positions).sort()).toEqual(["a", "b", "end", "start"]);
    expect(fillPositions(whole, keys)).toBe(whole);
    // A new box goes after the last one placed; a moved one stays where it is.
    const moved = { ...whole, positions: { ...whole.positions, a: { x: 420, y: 63 } } };
    const grown = fillPositions(moved, ["a", "b", "c"]);
    expect(grown.positions["a"]).toEqual({ x: 420, y: 63 });
    expect(grown.positions["c"]?.x).toBeGreaterThan(grown.positions["b"]?.x ?? 0);
    // A box that is gone loses its position.
    expect(fillPositions(grown, ["a"]).positions["b"]).toBeUndefined();
  });

  it("adds a subsystem at the end of the chain, up to the cap, and removes one keeping one", () => {
    const d = draftFromModel(null, names);
    const sub = newSubsystem("Extra");
    const r = addSubsystem(d, sub, { x: 500, y: 100 });
    expect(r?.draft.form.subsystems.map((s) => s.name)).toEqual([
      "Sensors",
      "Logic",
      "Finals",
      "Extra",
    ]);
    expect(r?.draft.layout.positions[sub.key]).toEqual({ x: 504, y: 105 });
    const full = {
      ...d,
      form: {
        ...d.form,
        subsystems: Array.from({ length: SIL_MAX_SUBSYSTEMS }, (_, i) => newSubsystem(`S${i}`)),
      },
    };
    expect(addSubsystem(full, newSubsystem("More"))).toBeNull();

    const first = d.form.subsystems[0]?.key ?? "";
    const without = removeItems(d, [first]);
    expect(without.form.subsystems).toHaveLength(2);
    expect(without.layout.positions[first]).toBeUndefined();
    // The last one standing is kept.
    const keys = without.form.subsystems.map((s) => s.key);
    const one = removeItems(without, keys);
    expect(one.form.subsystems).toHaveLength(1);
    expect(removeItems(one, [one.form.subsystems[0]?.key ?? ""])).toBe(one);
  });

  it("reorders the chain and swaps the two boxes on the canvas", () => {
    const d = draftFromModel(null, names);
    const [a, b] = d.form.subsystems.map((s) => s.key) as [string, string];
    const pa = d.layout.positions[a];
    const pb = d.layout.positions[b];
    const moved = moveSubsystem(d, a, 1);
    expect(moved.form.subsystems.map((s) => s.name)).toEqual(["Logic", "Sensors", "Finals"]);
    expect(moved.layout.positions[a]).toEqual(pb);
    expect(moved.layout.positions[b]).toEqual(pa);
    // Nothing before the first, nothing after the last.
    expect(moveSubsystem(d, a, -1)).toBe(d);
    const last = d.form.subsystems[2]?.key ?? "";
    expect(moveSubsystem(d, last, 1)).toBe(d);
  });

  it("moves boxes and adds cards without touching the engine input", () => {
    const d = filled();
    const before = inputOf(d);
    expect(before).not.toBeNull();
    const key = d.form.subsystems[0]?.key ?? "";
    const moved = moveLayoutItems(d, [key], 42, -21);
    expect(moved.layout.positions[key]?.x).toBe((d.layout.positions[key]?.x ?? 0) + 42);
    const withCard = addLayoutWidget(moved, "result", { x: 0, y: 200 }).draft;
    expect(withCard.layout.widgets).toHaveLength(1);
    expect(JSON.stringify(inputOf(withCard))).toBe(JSON.stringify(before));
    expect(moveLayoutItems(d, [key], 0, 0)).toBe(d);
    expect(inputOf(updateSubsystem(d, key, { lambdaDFit: null }))).toBeNull();
  });

  it("stores the boxes by their place in the chain and reads them back", () => {
    const d = filled();
    const keys = d.form.subsystems.map((s) => s.key);
    const dragged = moveLayoutItems(d, [keys[1] ?? ""], 63, 42);
    const stored = storedLayout(dragged);
    expect(Object.keys(stored.positions).sort()).toEqual(["end", "s1", "s2", "s3", "start"]);
    const back = draftFromModel(savedOf(d, stored), names);
    const backKeys = back.form.subsystems.map((s) => s.key);
    // The form gets new keys; the layout follows them.
    expect(backKeys).not.toEqual(keys);
    expect(back.layout.positions[backKeys[1] ?? ""]).toEqual(
      dragged.layout.positions[keys[1] ?? ""],
    );
    expect(back.layout.positions[SIL_START]).toEqual(dragged.layout.positions[SIL_START]);
  });

  it("opens with the default chain when nothing, or something invalid, is stored", () => {
    const d = filled();
    const keysOf = (x: SilDraft) => x.form.subsystems.map((s) => s.key);
    for (const raw of [undefined, null, "nope", { version: 99, positions: {} }, 12]) {
      const back = draftFromModel(savedOf(d, raw), names);
      const ks = keysOf(back);
      expect(back.layout.positions).toEqual(chainPositions(ks));
      expect(back.layout.widgets).toEqual([]);
    }
    const fresh = draftFromModel(null, names);
    expect(fresh.form.subsystems.map((s) => s.name)).toEqual(["Sensors", "Logic", "Finals"]);
    expect(Object.keys(fresh.layout.positions)).toHaveLength(5);
  });

  it("keeps stored cards and notes, and drops what is not a layout of this version", () => {
    const raw = {
      version: 1,
      positions: { s1: { x: 21, y: 42 }, bad: { x: "a" } },
      widgets: [
        { id: "w1", kind: "result", x: 0, y: 210, w: 1, h: 1 },
        { id: "w2", kind: "nope", x: 0, y: 0, w: 100, h: 100 },
      ],
      texts: [{ id: "t1", text: "n", x: 1, y: 2 }],
    };
    const l = parseSilLayout(raw);
    expect(l?.widgets).toHaveLength(1);
    expect(l?.widgets[0]?.w).toBeGreaterThan(1);
    expect(l?.texts).toHaveLength(1);
    expect(parseSilLayout({ ...raw, version: 2 })).toBeNull();
    expect(parseSilLayout(null)).toBeNull();
    const back = draftFromModel(savedOf(filled(), raw), names);
    expect(back.layout.widgets).toHaveLength(1);
    expect(back.layout.positions[back.form.subsystems[0]?.key ?? ""]).toEqual({ x: 21, y: 42 });
  });

  it("lays the chain out again, keeping cards", () => {
    const d = addLayoutWidget(filled(), "details", { x: 0, y: 300 }).draft;
    const key = d.form.subsystems[0]?.key ?? "";
    const dragged = moveLayoutItems(d, [key], 210, 210);
    const again = relayoutChain(dragged);
    expect(again.layout.positions).toEqual(chainPositions(d.form.subsystems.map((s) => s.key)));
    expect(again.layout.widgets).toHaveLength(1);
    expect(newSifForm(names).subsystems).toHaveLength(3);
  });
});
