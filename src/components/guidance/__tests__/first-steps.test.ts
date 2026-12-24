import { describe, expect, it } from "vitest";

import type { FirstSteps, FirstStepsList } from "@shared/ipc-types";

import { type FirstStepsView, firstStepsView, stepToOpen } from "../first-steps";
import { EMPTY_PERSON } from "../guidance-memory";
import { automaticGuidance, firstStepsOnHome } from "../guidance-rules";

const todo = { done: false, done_with: null };
const done = (name: string) => ({ done: true, done_with: name });

const NOTHING: FirstStepsList = {
  site: todo,
  machine: todo,
  team: todo,
  technician: todo,
  only_administrator_person: null,
  order: todo,
  close_order: todo,
  order_to_close_id: null,
};

function status(list: Partial<FirstStepsList> | null, more: Partial<FirstSteps> = {}): FirstSteps {
  return {
    new_plant: true,
    not_started: true,
    machine_exists: false,
    list: list && { ...NOTHING, ...list },
    ...more,
  };
}

function view(s: FirstSteps, alone = false): FirstStepsView {
  const v = firstStepsView(s, alone);
  if (!v) throw new Error("no list");
  return v;
}

const states = (v: FirstStepsView) => v.steps.map((s) => `${s.id}:${s.state}`);

describe("the order of the first steps", () => {
  it("starts with the site; a step waits for what it is made on", () => {
    const v = view(status({}));
    expect(states(v)).toEqual([
      "site:current",
      "machine:open",
      "team:open",
      "technician:locked",
      "order:locked",
      "close_order:locked",
    ]);
    expect(v.steps.map((s) => s.waitsFor)).toEqual([null, null, null, "team", "machine", "order"]);
    expect(v.doneCount).toBe(0);
  });

  it("leads from a waiting step to the first one missing before it", () => {
    expect(stepToOpen(view(status({})), "close_order")).toBe("machine");
    expect(stepToOpen(view(status({ machine: done("PMP-01") })), "close_order")).toBe("order");
    expect(stepToOpen(view(status({})), "machine")).toBe("machine");
    expect(stepToOpen(view(status({})), "technician")).toBe("team");
    expect(stepToOpen(view(status({})), "team")).toBe("team");
  });

  it("ticks from the records, in any order, and the next one to do is the first left", () => {
    const v = view(status({ machine: done("PMP-01"), order: done("OT-1") }));
    expect(states(v)).toEqual([
      "site:current",
      "machine:done",
      "team:open",
      "technician:locked",
      "order:done",
      "close_order:open",
    ]);
    expect(v.steps[1]?.doneWith).toBe("PMP-01");
  });

  it("counts an administrator's own file only for somebody who works alone", () => {
    const s = status({ team: done("Maintenance"), only_administrator_person: "Samir" });
    const asked = view(s).steps.find((x) => x.id === "technician");
    expect(asked).toMatchObject({ state: "open", askAlone: true });
    const alone = view(s, true).steps.find((x) => x.id === "technician");
    expect(alone).toMatchObject({ state: "done", doneWith: "Samir", askAlone: false });
  });

  it("leaves out what the person cannot do, and still knows what is missing", () => {
    const only = { site: null, machine: null, team: null, technician: null, close_order: null };
    expect(states(view(status(only)))).toEqual(["order:locked"]);
    expect(states(view(status(only, { machine_exists: true })))).toEqual(["order:current"]);
    // The missing step is somebody else's: the click stays on this one.
    expect(stepToOpen(view(status(only)), "order")).toBe("order");
    expect(firstStepsView(status({ ...only, order: null }), false)).toBeNull();
    expect(firstStepsView(status(null), false)).toBeNull();
    expect(firstStepsView(null, false)).toBeNull();
  });

  it("is complete when every step of the person is done", () => {
    const all = done("x");
    const v = view(
      status({ site: all, machine: all, team: all, technician: all, order: all, close_order: all }),
    );
    expect(v).toMatchObject({ complete: true, doneCount: 6 });
  });
});

describe("what opens by itself", () => {
  const welcomed = { ...EMPTY_PERSON, welcomed: true };

  it("welcomes once, in a new plant where nothing has started", () => {
    expect(automaticGuidance(status({}), EMPTY_PERSON, "equipment")).toEqual({ kind: "welcome" });
    expect(automaticGuidance(status({}), welcomed, null)).toBeNull();
    const started = status({}, { not_started: false });
    expect(automaticGuidance(started, EMPTY_PERSON, null)).toBeNull();
  });

  it("offers a tour once per screen", () => {
    expect(automaticGuidance(status({}), welcomed, "equipment")).toEqual({
      kind: "tour",
      id: "equipment",
    });
    for (const s of ["skipped", "paused", "done"] as const) {
      const seen = { ...welcomed, tours: { equipment: { status: s, stop: null } } };
      expect(automaticGuidance(status({}), seen, "equipment")).toBeNull();
    }
  });

  it("opens nothing in a plant that already existed, nor before the engine answered", () => {
    const existing = status({}, { new_plant: false });
    expect(automaticGuidance(existing, EMPTY_PERSON, "equipment")).toBeNull();
    expect(automaticGuidance(null, EMPTY_PERSON, "equipment")).toBeNull();
    expect(firstStepsOnHome(existing, EMPTY_PERSON)).toBe(false);
  });

  it("shows the first steps on home until they are put away, and again when asked for", () => {
    expect(firstStepsOnHome(status({}), EMPTY_PERSON)).toBe(true);
    const shown = { ...EMPTY_PERSON, steps: "shown" as const };
    expect(firstStepsOnHome(status({}, { not_started: false }), shown)).toBe(true);
    expect(firstStepsOnHome(status({}, { new_plant: false }), shown)).toBe(true);
    expect(firstStepsOnHome(status({}), { ...EMPTY_PERSON, steps: "hidden" })).toBe(false);
    expect(firstStepsOnHome(status(null), shown)).toBe(false);
  });
});
