// Photos taken and not saved yet, kept while the app runs so that closing a screen does not lose
// them: those of a fault request that is already saved and that could not be attached to it, and
// the one of a work order that was not added or was refused. They are in memory only. They stay
// for the same person, who may have to sign in again (session ended by the engine, or signed out
// at the lock screen); they are forgotten when someone else signs in and when the phone erases
// itself.

import { useSyncExternalStore } from "react";

import type { WoAttachmentPhase } from "@/services/wo-closeout-service";
import type { WorkOrder } from "@shared/ipc-types";

import type { Photo } from "./photo";

export interface UnsentPhotos {
  diId: number;
  code: string;
  photos: Photo[];
  /** The engine's last refusal, translated where it is shown; null when none was given. */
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

/**
 * One entry per id, in the order they were last kept. `keyOf` names the entry a later answer is
 * about: an answer for an entry that was replaced meanwhile changes nothing.
 */
function createStore<T, K>(idOf: (entry: T) => number, keyOf: (entry: T) => K) {
  let entries: T[] = [];
  let drops = 0;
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
    update: (key: K, change: Partial<T>) =>
      publish(entries.map((e) => (keyOf(e) === key ? { ...e, ...change } : e))),
    drop: (key: K) => {
      drops += 1;
      publish(entries.filter((e) => keyOf(e) !== key));
    },
    useDrops: () => useSyncExternalStore(subscribe, () => drops),
    clear: () => publish([]),
  };
}

const requests = createStore<UnsentPhotos, number>(
  (entry) => entry.diId,
  (entry) => entry.diId,
);
const workOrders = createStore<PendingWoPhoto, Photo>(
  (entry) => entry.wo.id,
  (entry) => entry.photo,
);

export const useUnsentPhotos = requests.use;
export const updateUnsentPhotos = requests.update;
export const dropUnsentPhotos = requests.drop;

export const useWoPhotos = workOrders.use;
export const updateWoPhoto = workOrders.update;
export const dropWoPhoto = workOrders.drop;
/** Changes each time a photo was added or deleted, even one a retake has already replaced. */
export const useWoPhotoDrops = workOrders.useDrops;

/** Whose photos are kept: the last person whose screens were open, also once signed out. */
let owner: number | null = null;

/** Keeps what `userId` photographed, unless someone else has signed in since. */
export function keepUnsentPhotos(userId: number | null, entry: UnsentPhotos) {
  if (userId === owner) requests.keep(entry);
}

export function keepWoPhoto(userId: number, entry: PendingWoPhoto) {
  if (userId === owner) workOrders.keep(entry);
}

export function clearUnsentPhotos() {
  owner = null;
  requests.clear();
  workOrders.clear();
}

/** Called when a person's screens open: what someone else left is never shown to them. */
export function claimUnsentPhotos(userId: number | null) {
  if (owner !== userId) clearUnsentPhotos();
  owner = userId;
}

export function resetUnsentPhotosForTests() {
  clearUnsentPhotos();
}
