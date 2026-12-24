/**
 * The order of the first steps and what each one waits for. The ticks come from the engine
 * (`get_first_steps`), read again at each visit: none is stored, none comes from a click.
 */
import type { FirstStepState as EngineStep, FirstSteps } from "@shared/ipc-types";

export const FIRST_STEPS = [
  "site",
  "machine",
  "team",
  "technician",
  "order",
  "close_order",
] as const;
export type FirstStepId = (typeof FIRST_STEPS)[number];

/**
 * What must exist first (a person needs a team, an order needs a machine, …). A machine waits for
 * nothing: the site is advised first, not required (CMMS Advisor 2026-12-24, D3).
 */
const NEEDS: Partial<Record<FirstStepId, FirstStepId>> = {
  technician: "team",
  order: "machine",
  close_order: "order",
};

export interface FirstStepView {
  id: FirstStepId;
  /** `current`: the next one to do. `locked`: waits for `waitsFor`. */
  state: "done" | "current" | "open" | "locked";
  doneWith: string | null;
  waitsFor: FirstStepId | null;
  /** Only an administrator's own file exists: "Je travaille seul" is offered. */
  askAlone: boolean;
  /** Done only because the person said they work alone: they can take it back. */
  saidAlone: boolean;
}

export interface FirstStepsView {
  steps: FirstStepView[];
  doneCount: number;
  complete: boolean;
}

/** Null: this person has no list (they do not set up the plant, or can do none of the steps). */
export function firstStepsView(status: FirstSteps | null, alone: boolean): FirstStepsView | null {
  const list = status?.list;
  if (!status || !list) return null;

  const own = list.only_administrator_person;
  const read = (id: FirstStepId): EngineStep | null => {
    const step = list[id];
    if (step && id === "technician" && !step.done && alone && own !== null) {
      return { done: true, done_with: own };
    }
    return step;
  };
  /** A step the person cannot do is not in the list, but what it gives may still be missing. */
  const met = (id: FirstStepId): boolean => {
    const step = read(id);
    if (step) return step.done;
    if (id === "machine") return status.machine_exists;
    if (id === "order") return list.order_to_close_id !== null;
    return true;
  };

  let currentFound = false;
  const steps: FirstStepView[] = [];
  for (const id of FIRST_STEPS) {
    const step = read(id);
    if (!step) continue;
    const need = NEEDS[id];
    const waitsFor = !step.done && need && !met(need) ? need : null;
    let state: FirstStepView["state"] = "open";
    if (step.done) state = "done";
    else if (waitsFor) state = "locked";
    else if (!currentFound) {
      state = "current";
      currentFound = true;
    }
    steps.push({
      id,
      state,
      doneWith: step.done_with,
      waitsFor,
      askAlone: id === "technician" && !step.done && own !== null,
      saidAlone: id === "technician" && step.done && list[id]?.done === false,
    });
  }
  if (steps.length === 0) return null;
  const doneCount = steps.filter((s) => s.state === "done").length;
  return { steps, doneCount, complete: doneCount === steps.length };
}

/** Where a click on a step leads: the step itself, or the first missing one before it. */
export function stepToOpen(view: FirstStepsView, id: FirstStepId): FirstStepId {
  const step = view.steps.find((s) => s.id === id);
  if (!step?.waitsFor || !view.steps.some((s) => s.id === step.waitsFor)) return id;
  return stepToOpen(view, step.waitsFor);
}
