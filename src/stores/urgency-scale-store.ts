/**
 * Shared DI / OT urgency scale (`WORK.URGENCY`) for forms, lists, filters and badges.
 * Loaded once from the backend; refreshed after the plant edits a level.
 */

import { create } from "zustand";

import { listUrgencyLevels } from "@/services/urgency-scale-service";
import { toErrorMessage } from "@/utils/errors";
import type { UrgencyLevel } from "@shared/ipc-types";

interface State {
  levels: UrgencyLevel[];
  loaded: boolean;
  loading: boolean;
  error: string | null;
  load: () => Promise<void>;
  /** Loads once; a call made while the list is being read waits for that same read. */
  ensureLoaded: () => Promise<void>;
}

/** The read in progress, so that a print waits for the names instead of showing codes. */
let reading: Promise<void> = Promise.resolve();

export const useUrgencyScaleStore = create<State>((set, get) => ({
  levels: [],
  loaded: false,
  loading: false,
  error: null,
  load: () => {
    const read = async () => {
      set({ loading: true, error: null });
      try {
        const levels = await listUrgencyLevels();
        set({ levels: [...levels].sort((a, b) => a.rank - b.rank), loaded: true, loading: false });
      } catch (err) {
        set({ loading: false, error: toErrorMessage(err) });
      }
    };
    reading = read();
    return reading;
  },
  ensureLoaded: async () => {
    const { loaded, loading, load } = get();
    if (loaded) return;
    await (loading ? reading : load());
  },
}));

export function refreshUrgencyScale(): Promise<void> {
  return useUrgencyScaleStore.getState().load();
}
