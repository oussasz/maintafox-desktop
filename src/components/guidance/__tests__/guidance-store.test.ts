import { beforeEach, describe, expect, it, vi } from "vitest";

import { useGuidanceStore } from "@/stores/guidance-store";
import type { FirstSteps } from "@shared/ipc-types";

import { resetGuidanceMemoryForTests } from "../guidance-memory";

const getFirstSteps = vi.hoisted(() => vi.fn<() => Promise<FirstSteps>>());
vi.mock("@/services/home-service", () => ({ getFirstSteps }));

const STATUS: FirstSteps = {
  new_plant: true,
  not_started: true,
  machine_exists: false,
  list: null,
};
const store = () => useGuidanceStore.getState();

beforeEach(() => {
  resetGuidanceMemoryForTests();
  getFirstSteps.mockReset();
  store().forget();
  store().identify("plant-1", 1);
});

/** The same person at the next start of the application. */
function nextStart(userId = 1) {
  store().forget();
  store().identify("plant-1", userId);
}

describe("guidance store", () => {
  it("remembers the welcome as soon as it is shown, for that person only", () => {
    store().openWelcome();
    nextStart();
    expect(store()).toMatchObject({
      welcomeOpen: false,
      person: { welcomed: true, steps: "shown" },
    });
    nextStart(2);
    expect(store().person.welcomed).toBe(false);
  });

  it("goes on from the stop where the person left, and starts again once finished", () => {
    store().startTour("equipment");
    expect(store().running).toEqual({ id: "equipment", from: null });
    store().reachStop("criticality");
    store().leave();
    nextStart();
    store().startTour("equipment");
    expect(store().running).toEqual({ id: "equipment", from: "criticality" });
    store().finishTour();
    expect(store().person.tours["equipment"]).toEqual({ status: "done", stop: null });
    store().startTour("equipment");
    expect(store().running).toEqual({ id: "equipment", from: null });
  });

  it("offers a tour once, whatever the answer", () => {
    store().offerTour("pm");
    expect(store().offered).toBe("pm");
    store().closeOffer();
    nextStart();
    expect(store().offered).toBeNull();
    expect(store().person.tours["pm"]?.status).toBe("skipped");
  });

  it("keeps the last answer when the engine fails, and shows nothing when there is none", async () => {
    getFirstSteps.mockRejectedValueOnce(new Error("no session"));
    await store().refreshStatus();
    expect(store().status).toBeNull();
    getFirstSteps.mockResolvedValueOnce(STATUS);
    await store().refreshStatus();
    getFirstSteps.mockRejectedValueOnce(new Error("busy"));
    await store().refreshStatus();
    expect(store().status).toEqual(STATUS);
  });

  it("drops an answer that arrives for somebody else", async () => {
    let answer: (s: FirstSteps) => void = () => undefined;
    getFirstSteps.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    const asked = store().refreshStatus();
    nextStart(2);
    answer(STATUS);
    await asked;
    expect(store().status).toBeNull();
  });

  it("keeps the newest answer when two arrive in the wrong order", async () => {
    const answers: ((s: FirstSteps) => void)[] = [];
    getFirstSteps.mockImplementation(() => new Promise((resolve) => void answers.push(resolve)));
    const both = [store().refreshStatus(), store().refreshStatus()];
    answers[1]?.({ ...STATUS, machine_exists: true });
    answers[0]?.(STATUS);
    await Promise.all(both);
    expect(store().status?.machine_exists).toBe(true);
  });

  it("asks and remembers nothing while nobody is signed in", async () => {
    store().forget();
    await store().refreshStatus();
    store().openWelcome();
    expect(getFirstSteps).not.toHaveBeenCalled();
    expect(store().welcomeOpen).toBe(false);
    expect(window.localStorage.getItem("maintafox.guidance")).toBeNull();
  });
});
