// Photos taken and not saved yet, kept while the app runs so that closing a screen does not lose
// them: those of a fault request that is already saved and that could not be attached to it, and
// the one of a work order that was not added or was refused. They are in memory only, and are
// forgotten when the person signs out, when someone else signs in and when the phone erases itself.

import { useSyncExternalStore } from "react";

import type { WoAttachmentPhase } from "@/services/wo-closeout-service";
import type { WorkOrder } from "@shared/ipc-types";

import type { Photo } from "./photo";

export interface UnsentPhotos {
  diId: number;
  code: string;
  photos: Photo[];
  /** The engine's last refusal, translated where it is shown. */
  error: unknown;
  trying: boolean;
}

export interface PendingWoPhoto {
  /** As last read: it can be opened again after it has left the list of my work orders. */
  wo: WorkOrder;
  photo: Photo;
  phase: WoAttachmentPhase;
  /** The engine's refusal, translated where it is shown; null when it was not refused. */
  error: unknown;
  sending: boolean;
}

/** One entry per id, in the order they were last kept. */
function createStore<T>(idOf: (entry: T) => number) {
  let entries: T[] = [];
  const listeners = new Set<() => void>();
  const publish = (next: T[]) => {
    entries = next;
    listeners.forEach((listener) => listener());
  };
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };
  return {
    use: () => useSyncExternalStore(subscribe, () => entries),
    keep: (entry: T) => publish([...entries.filter((e) => idOf(e) !== idOf(entry)), entry]),
    update: (id: number, change: Partial<T>) =>
      publish(entries.map((e) => (idOf(e) === id ? { ...e, ...change } : e))),
    drop: (id: number) => publish(entries.filter((e) => idOf(e) !== id)),
    clear: () => publish([]),
  };
}

const requests = createStore<UnsentPhotos>((entry) => entry.diId);
const workOrders = createStore<PendingWoPhoto>((entry) => entry.wo.id);

export const useUnsentPhotos = requests.use;
export const keepUnsentPhotos = requests.keep;
export const updateUnsentPhotos = requests.update;
export const dropUnsentPhotos = requests.drop;

export const useWoPhotos = workOrders.use;
export const keepWoPhoto = workOrders.keep;
export const updateWoPhoto = workOrders.update;
export const dropWoPhoto = workOrders.drop;

/** Whose photos are kept. */
let owner: number | null = null;

export function clearUnsentPhotos() {
  requests.clear();
  workOrders.clear();
}

/** Called when a person's screens open: what someone else left is never shown to them. */
export function claimUnsentPhotos(userId: number | null) {
  if (owner !== null && owner !== userId) clearUnsentPhotos();
  owner = userId;
}

export function resetUnsentPhotosForTests() {
  clearUnsentPhotos();
  owner = null;
}
