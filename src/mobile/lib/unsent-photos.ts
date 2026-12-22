// Photos of a fault request that is already saved and that could not be attached to it. Kept
// while the app runs, whichever screen sent the request (the "Signaler" tab or a machine's card),
// until they are attached or given up: closing that screen does not lose them.

import { useSyncExternalStore } from "react";

import type { Photo } from "./photo";

export interface UnsentPhotos {
  diId: number;
  code: string;
  photos: Photo[];
  /** The engine's last refusal, translated where it is shown. */
  error: unknown;
  trying: boolean;
}

let entries: UnsentPhotos[] = [];
const listeners = new Set<() => void>();

function publish(next: UnsentPhotos[]) {
  entries = next;
  listeners.forEach((listener) => listener());
}

export function useUnsentPhotos(): UnsentPhotos[] {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => entries,
  );
}

export function keepUnsentPhotos(entry: UnsentPhotos) {
  publish([...entries.filter((e) => e.diId !== entry.diId), entry]);
}

export function updateUnsentPhotos(diId: number, change: Partial<UnsentPhotos>) {
  publish(entries.map((e) => (e.diId === diId ? { ...e, ...change } : e)));
}

export function dropUnsentPhotos(diId: number) {
  publish(entries.filter((e) => e.diId !== diId));
}

export function resetUnsentPhotosForTests() {
  publish([]);
}
