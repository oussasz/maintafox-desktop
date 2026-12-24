/**
 * The machines a breakdown order keeps stopped, by equipment id ("Arrêté (panne)"). One read for
 * every status mark on the screen: a mark asks for a fresh list when it appears, and the list is
 * read again only when the last one is older than {@link FRESH_MS}. The list belongs to the person
 * who read it: the engine names the order only to whoever may view work orders.
 */
import { useEffect } from "react";
import { create } from "zustand";

import { type BreakdownStop, listBreakdownStops } from "@/services/asset-search-service";
import { useAppStore } from "@/store/app-store";
import { useSessionStore } from "@/store/session-store";

const FRESH_MS = 2_000;

interface BreakdownStopsState {
  byAsset: ReadonlyMap<number, BreakdownStop>;
  /** Whose list it is; nobody else is shown it. */
  userId: number | null;
  /** When the last read started; 0 before the first. */
  readAt: number;
  refresh: (userId: number | null) => void;
}

/** Numbers the reads, so that only the latest answer is kept. */
let latest = 0;

export const useBreakdownStopsStore = create<BreakdownStopsState>((set, get) => ({
  byAsset: new Map(),
  userId: null,
  readAt: 0,
  refresh: (userId) => {
    const now = Date.now();
    const samePerson = get().userId === userId;
    if (samePerson && now - get().readAt < FRESH_MS) return;
    const read = ++latest;
    set(samePerson ? { readAt: now } : { readAt: now, userId, byAsset: new Map() });
    listBreakdownStops()
      .then((stops) => {
        if (read === latest) set({ byAsset: new Map(stops.map((s) => [s.asset_id, s])) });
      })
      .catch(() => {
        // The status of the record stays shown; the next mark asks again.
      });
  },
}));

/** The breakdown that keeps this machine stopped, or null. */
export function useBreakdownStop(assetId: number | null | undefined): BreakdownStop | null {
  const userId = useSessionStore((s) => s.info?.user_id ?? null);
  const stop = useBreakdownStopsStore((s) =>
    assetId == null || s.userId !== userId ? undefined : s.byAsset.get(assetId),
  );
  // Another PC may have declared the breakdown or confirmed the return to service.
  const lastSyncAt = useAppStore((s) => s.syncStatus.lastSyncAt);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `lastSyncAt` asks for a new read.
  useEffect(() => {
    if (assetId != null) useBreakdownStopsStore.getState().refresh(userId);
  }, [assetId, userId, lastSyncAt]);
  return stop ?? null;
}
