/**
 * The guidance of the signed-in person: what they have seen, what is offered now, which tour runs.
 * What is remembered goes through `guidance-memory` (this computer only); what the plant already
 * holds is read from the engine each time, never kept.
 */
import { create } from "zustand";

import {
  EMPTY_PERSON,
  guidancePersonKey,
  type PersonGuidance,
  readPerson,
  type StepsPlace,
  type TourMemory,
  writePerson,
} from "@/components/guidance/guidance-memory";
import { getFirstSteps } from "@/services/home-service";
import type { FirstSteps } from "@shared/ipc-types";

export interface RunningTour {
  id: string;
  from: string | null;
}

interface GuidanceState {
  /** Null while nobody is signed in: nothing opens. */
  personKey: string | null;
  person: PersonGuidance;
  /** Null until the engine answered (or while it cannot): nothing opens by itself. */
  status: FirstSteps | null;
  running: RunningTour | null;
  /** The tour offered under the "?" at the first visit of its screen. */
  offered: string | null;
  welcomeOpen: boolean;

  identify: (tenantId: string | null, userId: number) => void;
  forget: () => void;
  refreshStatus: () => Promise<void>;
  openWelcome: () => void;
  closeWelcome: () => void;
  offerTour: (id: string) => void;
  closeOffer: () => void;
  /** Starts a tour, or goes on where it was left. */
  startTour: (id: string) => void;
  /** The stop on screen, kept at once: a lock or a crash loses nothing. */
  reachStop: (stop: string) => void;
  finishTour: () => void;
  /** Leaves the guidance that is open; a tour goes on from its last stop next time. */
  leave: () => void;
  setSteps: (place: StepsPlace) => void;
  setAlone: (alone: boolean) => void;
}

const NOBODY = {
  personKey: null,
  person: EMPTY_PERSON,
  status: null,
  running: null,
  offered: null,
  welcomeOpen: false,
};

export const useGuidanceStore = create<GuidanceState>()((set, get) => {
  /** The last question asked: an older answer that arrives late is dropped. */
  let asked = 0;
  const remember = (change: (p: PersonGuidance) => PersonGuidance) => {
    const key = get().personKey;
    if (key) set({ person: writePerson(key, change) });
  };
  const rememberTour = (id: string, memory: TourMemory) =>
    remember((p) => ({ ...p, tours: { ...p.tours, [id]: memory } }));

  return {
    ...NOBODY,

    identify: (tenantId, userId) => {
      const personKey = guidancePersonKey(tenantId, userId);
      if (get().personKey === personKey) return;
      set({ ...NOBODY, personKey, person: readPerson(personKey) });
    },
    forget: () => set({ ...NOBODY }),

    refreshStatus: async () => {
      const key = get().personKey;
      if (!key) return;
      const question = ++asked;
      try {
        const status = await getFirstSteps();
        // Somebody else signed in meanwhile: this answer is not theirs.
        if (get().personKey === key && question === asked) set({ status });
      } catch {
        // The last answer stays; with none, nothing opens by itself and no list is shown.
      }
    },

    // Remembered when it is shown, not when it is answered: closing the window, a lock or a crash
    // never makes it come back.
    openWelcome: () => {
      if (!get().personKey) return;
      set({ welcomeOpen: true, offered: null });
      remember((p) => ({
        ...p,
        welcomed: true,
        steps: p.steps === "auto" ? "shown" : p.steps,
      }));
    },
    closeWelcome: () => set({ welcomeOpen: false }),

    offerTour: (id) => {
      set({ offered: id });
      rememberTour(id, { status: "skipped", stop: null });
    },
    closeOffer: () => set({ offered: null }),

    startTour: (id) => {
      const known = get().person.tours[id];
      set({
        offered: null,
        welcomeOpen: false,
        running: { id, from: known?.status === "paused" ? known.stop : null },
      });
    },
    reachStop: (stop) => {
      const running = get().running;
      if (running) rememberTour(running.id, { status: "paused", stop });
    },
    finishTour: () => {
      const running = get().running;
      set({ running: null });
      if (running) rememberTour(running.id, { status: "done", stop: null });
    },
    leave: () => set({ running: null, offered: null, welcomeOpen: false }),

    setSteps: (place) => remember((p) => ({ ...p, steps: place })),
    setAlone: (alone) => remember((p) => ({ ...p, alone })),
  };
});
