import { create } from "zustand";

import type { SessionInfo } from "@shared/ipc-types";

/** `session`: the session is lost (sign in again); `unknown`: no lock open (idle value). */
export type AuthSessionLockMode = "session" | "unknown";

export interface LastAuthFailure {
  atMs: number;
  command: string;
  code: string | null;
  message: string;
}

export interface AuthInterceptorState {
  isLockOpen: boolean;
  mode: AuthSessionLockMode;
  lastFailure: LastAuthFailure | null;
  /** Best-effort snapshot of the last known good session, used to personalize recovery UI. */
  preInterruptSnapshot: SessionInfo | null;
  /**
   * Sessions ended by the user or the server so far (`forgetSession`). A session read started
   * before the last end is stale: it never brings the ended session back.
   */
  endedSessions: number;
  openFromAuthFailure: (args: { mode: AuthSessionLockMode; failure: LastAuthFailure }) => void;
  rememberPreInterrupt: (info: SessionInfo) => void;
  clear: () => void;
  /**
   * Sign-out, lockout or a change of organisation: the lock closes and nobody of this run is left
   * to resume.
   */
  forgetSession: () => void;
}

/**
 * Global "session lost" interceptor: a single lock screen the user resolves by signing in again.
 * Permission refusals do not come here (one toast with the reason, see `ipc-invoke`).
 *
 * It only resumes a session that existed during this run of the app (`preInterruptSnapshot`):
 * with nobody signed in since the app started there is no context to keep, so it never opens and
 * `AuthGuard` sends to sign-in (or the first-administrator screen) instead. Otherwise the shell
 * stayed on screen with no session after a restart (phone walk 2026-12-04).
 */
export const useAuthInterceptorStore = create<AuthInterceptorState>((set, get) => ({
  isLockOpen: false,
  mode: "unknown",
  lastFailure: null,
  preInterruptSnapshot: null,
  endedSessions: 0,

  rememberPreInterrupt: (info: SessionInfo): void => {
    if (!info.is_authenticated) {
      return;
    }
    set({ preInterruptSnapshot: info });
  },

  openFromAuthFailure: ({
    mode,
    failure,
  }: {
    mode: AuthSessionLockMode;
    failure: LastAuthFailure;
  }): void => {
    const s = get();
    // Nobody signed in during this run: nothing to resume.
    if (s.preInterruptSnapshot === null) {
      return;
    }
    // Already open: keep the mode unless a session loss replaces an unknown one.
    if (s.isLockOpen) {
      const shouldUpgrade = mode === "session" && s.mode === "unknown";
      if (!shouldUpgrade) {
        set({ lastFailure: failure });
        return;
      }
    }
    set({
      isLockOpen: true,
      mode,
      lastFailure: failure,
    });
  },

  forgetSession: (): void => {
    set((s) => ({
      isLockOpen: false,
      mode: "unknown",
      lastFailure: null,
      preInterruptSnapshot: null,
      endedSessions: s.endedSessions + 1,
    }));
  },

  clear: (): void => {
    set({
      isLockOpen: false,
      mode: "unknown",
      lastFailure: null,
      // Keep snapshot: it's still useful if another interruption happens in the same day.
    });
  },
}));
