/**
 * The machines a breakdown order keeps stopped, by equipment id ("Arrêté (panne)"). One read for
 * every status mark on the screen: a mark asks for a fresh list when it appears, and the list is
 * read again only when the last one is older than {@link FRESH_MS}.
 */
import { useEffect } from "react";
import { create } from "zustand";

import { type BreakdownStop, listBreakdownStops } from "@/services/asset-search-service";
import { useAppStore } from "@/store/app-store";

const FRESH_MS = 2_000;

interface BreakdownStopsState {
  byAsset: ReadonlyMap<number, BreakdownStop>;
  /** When the last read started; 0 before the first. */
  readAt: number;
  refresh: (force?: boolean) => void;
}

export const useBreakdownStopsStore = create<BreakdownStopsState>((set, get) => ({
  byAsset: new Map(),
  readAt: 0,
  refresh: (force = false) => {
    const now = Date.now();
    if (!force && now - get().readAt < FRESH_MS) return;
    set({ readAt: now });
    listBreakdownStops()
      .then((stops) => {
        // A later read has started: its answer is the one to keep.
        if (get().readAt !== now) return;
        set({ byAsset: new Map(stops.map((s) => [s.asset_id, s])) });
      })
      .catch(() => {
        // The status of the record stays shown; the next mark asks again.
      });
  },
}));

/** The breakdown that keeps this machine stopped, or null. */
export function useBreakdownStop(assetId: number | null | undefined): BreakdownStop | null {
  const stop = useBreakdownStopsStore((s) =>
    assetId == null ? undefined : s.byAsset.get(assetId),
  );
  // Another PC may have declared the breakdown or confirmed the return to service.
  const lastSyncAt = useAppStore((s) => s.syncStatus.lastSyncAt);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `lastSyncAt` asks for a new read.
  useEffect(() => {
    if (assetId != null) useBreakdownStopsStore.getState().refresh();
  }, [assetId, lastSyncAt]);
  return stop ?? null;
}
