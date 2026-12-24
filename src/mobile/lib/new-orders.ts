// Which work orders of "my work orders" this person has not opened yet on this phone. Kept on the
// phone only (nothing is written to the database), under the person's user name and by work order
// code: both stay the same when the phone joins the plant again, row ids do not.

import { useSyncExternalStore } from "react";

import { useSessionStore } from "@/store/session-store";

const KEY = "maintafox-mobile:new-orders:";
/** Codes remembered per person: far more than one technician's list, and bounded. */
const KEPT = 2000;

interface Stored {
  seen: string[];
  /** Already announced: never notified twice. */
  told: string[];
}

const NONE: ReadonlySet<string> = new Set();
const fresh = new Map<number, ReadonlySet<string>>();
const listed = new Map<number, string[]>();
const listeners = new Set<() => void>();

/** Where this person's marks are saved: their user name, taken from the session. */
function keyOf(userId: number): string {
  const info = useSessionStore.getState().info;
  return KEY + (info?.user_id === userId && info.username ? info.username : `#${userId}`);
}

function read(userId: number): Stored | null {
  try {
    const raw = localStorage.getItem(keyOf(userId));
    if (raw === null) return null;
    const value = JSON.parse(raw) as Partial<Stored>;
    return Array.isArray(value.seen) && Array.isArray(value.told)
      ? { seen: value.seen, told: value.told }
      : null;
  } catch {
    return null;
  }
}

function write(userId: number, stored: Stored): void {
  try {
    localStorage.setItem(
      keyOf(userId),
      JSON.stringify({ seen: stored.seen.slice(-KEPT), told: stored.told.slice(-KEPT) }),
    );
  } catch {
    // Storage unavailable: no mark survives this run.
  }
}

function publish(userId: number, seen: readonly string[]): void {
  const known = new Set(seen);
  const next = (listed.get(userId) ?? []).filter((code) => !known.has(code));
  const before = fresh.get(userId) ?? NONE;
  if (next.length === before.size && next.every((code) => before.has(code))) return;
  fresh.set(userId, new Set(next));
  for (const listener of listeners) listener();
}

/**
 * The list was read. The first read on this phone marks nothing: those orders were already there.
 * Returns the new orders not announced yet, and records them as announced.
 */
export function recordList(userId: number, codes: string[]): string[] {
  listed.set(userId, codes);
  const stored = read(userId);
  if (stored === null) {
    write(userId, { seen: codes, told: codes });
    publish(userId, codes);
    return [];
  }
  const known = new Set([...stored.seen, ...stored.told]);
  const unannounced = codes.filter((code) => !known.has(code));
  if (unannounced.length > 0) {
    write(userId, { seen: stored.seen, told: [...stored.told, ...unannounced] });
  }
  publish(userId, stored.seen);
  return unannounced;
}

/** The person opened the order: it is no longer new. */
export function markSeen(userId: number, code: string): void {
  const stored = read(userId);
  if (stored === null || stored.seen.includes(code)) return;
  const seen = [...stored.seen, code];
  write(userId, { seen, told: stored.told });
  publish(userId, seen);
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The codes of the listed orders this person has not opened. */
export function useNewOrders(userId: number | null | undefined): ReadonlySet<string> {
  return useSyncExternalStore(subscribe, () =>
    userId == null ? NONE : (fresh.get(userId) ?? NONE),
  );
}

/** For tests: forget what is held in memory (storage is cleared by the test itself). */
export function resetNewOrders(): void {
  fresh.clear();
  listed.clear();
}
