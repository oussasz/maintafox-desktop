import { useEffect, useMemo, useReducer } from "react";

import { ACCOUNT_LOCKED } from "@/lib/account-lockout";
import { useAuthInterceptorStore } from "@/store/auth-interceptor-store";
import { useSessionStore } from "@/store/session-store";
import type { SessionInfo } from "@shared/ipc-types";

import { type UserError, toUserError } from "../lib/user-error";

/** The longest delay a browser timer accepts. */
const TIMER_MAX_MS = 2 ** 31 - 1;

function isOpen(info: SessionInfo): boolean {
  return info.is_authenticated && !info.is_locked;
}

/** The session is locked or ended: the lock screen covers the app, and the engine refuses it. */
export function useSessionLocked(): boolean {
  return useSessionStore((s) => s.info !== null && !isOpen(s.info));
}

/**
 * The engine still reports a session that passed its hard expiry as locked, but no longer unlocks
 * it. True from that moment on, also when it passed while the phone slept (timers sleep too).
 */
function useLockedPastExpiry(info: SessionInfo | null): boolean {
  const [, look] = useReducer((n: number) => n + 1, 0);
  const expiresAt = info?.is_locked && info.expires_at ? Date.parse(info.expires_at) : Number.NaN;
  useEffect(() => {
    if (Number.isNaN(expiresAt)) return undefined;
    const delay = Math.min(TIMER_MAX_MS, Math.max(0, expiresAt - Date.now()));
    const timer = window.setTimeout(look, delay);
    window.addEventListener("focus", look);
    document.addEventListener("visibilitychange", look);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("focus", look);
      document.removeEventListener("visibilitychange", look);
    };
  }, [expiresAt]);
  return Date.now() >= expiresAt;
}

export type SessionPhase =
  | { kind: "signed_out"; error: UserError | null }
  | { kind: "open" | "locked"; info: SessionInfo }
  /** The engine ended it while it was in use: the same person can sign in again in place. */
  | { kind: "ended"; info: SessionInfo };

/** Which screen the shared session store calls for: the app, the lock screen or sign-in. */
export function useSessionPhase(): SessionPhase {
  const info = useSessionStore((s) => s.info);
  const error = useSessionStore((s) => s.error);
  const errorCode = useSessionStore((s) => s.errorCode);
  const lockedUntil = useSessionStore((s) => s.lockedUntil);
  // Forgotten at a sign-out and an account lockout: a session ended with it can be resumed.
  const resumable = useAuthInterceptorStore((s) => s.preInterruptSnapshot);
  const pastExpiry = useLockedPastExpiry(info);

  const locked = info?.is_locked === true && info.user_id !== null && !pastExpiry;
  const open = info !== null && isOpen(info);

  /** Why the person is back at sign-in. */
  const reason = useMemo<UserError | null>(() => {
    if (open || locked) return null;
    if (errorCode === ACCOUNT_LOCKED) {
      return { kind: "accountLocked", ...(lockedUntil ? { until: lockedUntil } : {}) };
    }
    if (error !== null) return toUserError({ code: errorCode, message: error }, "session");
    return null;
  }, [open, locked, error, errorCode, lockedUntil]);

  if (info !== null && (open || locked)) return { kind: open ? "open" : "locked", info };
  if (reason === null && resumable !== null) return { kind: "ended", info: resumable };
  return { kind: "signed_out", error: reason };
}

/** `userId` is the person signed in now (a locked session is still theirs). */
export function isSignedIn(userId: number | null): boolean {
  const { info } = useSessionStore.getState();
  if (userId === null || info === null) return false;
  if (info.user_id !== userId) return false;
  // Locked and past its hard expiry, it has ended although the engine still reports the lock.
  const ended = info.expires_at !== null && Date.now() >= Date.parse(info.expires_at);
  return info.is_authenticated || (info.is_locked && !ended);
}

/** Signs out through the shared store, which then calls for the sign-in screen. */
export async function signOut(): Promise<void> {
  await useSessionStore.getState().logout();
  const { error } = useSessionStore.getState();
  if (error !== null) throw new Error(error);
}
