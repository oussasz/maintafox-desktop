import { useEffect, useMemo, useReducer } from "react";

import { ACCOUNT_LOCKED } from "@/lib/account-lockout";
import { useAuthInterceptorStore } from "@/store/auth-interceptor-store";
import { useSessionStore } from "@/store/session-store";
import type { SessionInfo } from "@shared/ipc-types";

import { type UserError, toUserError } from "../lib/user-error";

/** The longest delay a browser timer accepts. */
const TIMER_MAX_MS = 2 ** 31 - 1;

/** The session is locked (no input for the idle timeout): the lock screen covers the app. */
export function useSessionLocked(): boolean {
  return useSessionStore((s) => s.info?.is_locked === true);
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
  | { kind: "open" | "locked"; info: SessionInfo };

/** Which screen the shared session store calls for: the app, the lock screen or sign-in. */
export function useSessionPhase(): SessionPhase {
  const info = useSessionStore((s) => s.info);
  const error = useSessionStore((s) => s.error);
  const errorCode = useSessionStore((s) => s.errorCode);
  const lockedUntil = useSessionStore((s) => s.lockedUntil);
  // Kept until the person signs out: a session ended with it was ended by the engine.
  const endedByEngine = useAuthInterceptorStore((s) => s.preInterruptSnapshot !== null);
  const pastExpiry = useLockedPastExpiry(info);

  const locked = info?.is_locked === true && info.user_id !== null && !pastExpiry;
  const open = info?.is_authenticated === true && !info.is_locked;

  /** Why the person is back at sign-in. */
  const reason = useMemo<UserError | null>(() => {
    if (open || locked) return null;
    if (errorCode === ACCOUNT_LOCKED) {
      return { kind: "accountLocked", ...(lockedUntil ? { until: lockedUntil } : {}) };
    }
    if (error !== null) return toUserError({ code: errorCode, message: error }, "session");
    return endedByEngine ? { kind: "sessionExpired" } : null;
  }, [open, locked, error, errorCode, lockedUntil, endedByEngine]);

  if (info !== null && (open || locked)) return { kind: open ? "open" : "locked", info };
  return { kind: "signed_out", error: reason };
}

/** `userId` is the person signed in now (a locked session is still theirs). */
export function isSignedIn(userId: number | null): boolean {
  const { info } = useSessionStore.getState();
  if (userId === null || info === null) return false;
  return info.user_id === userId && (info.is_authenticated || info.is_locked);
}

/** Signs out through the shared store, which then calls for the sign-in screen. */
export async function signOut(): Promise<void> {
  await useSessionStore.getState().logout();
  const { error } = useSessionStore.getState();
  if (error !== null) throw new Error(error);
}
