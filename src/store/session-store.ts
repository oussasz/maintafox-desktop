import { create } from "zustand";

import { ACCOUNT_LOCKED, accountLockedText, lockoutUntil } from "@/lib/account-lockout";
import { clearPermissionCache } from "@/lib/permission-cache";
import { restartWindow } from "@/lib/restart-window";
import {
  forceChangePassword as authForceChange,
  login as authLogin,
  logout as authLogout,
  unlockSession as authUnlock,
  getSessionInfo,
} from "@/services/auth-service";
import { useAuthInterceptorStore } from "@/store/auth-interceptor-store";
import { AUTH_UPDATE_IN_PROGRESS } from "@/utils/errors";
import type { LoginRequest, SessionInfo } from "@shared/ipc-types";

/** Extract message and code from a Tauri IPC error object or standard Error. */
function extractTauriError(e: unknown, fallback: string): { message: string; code: string | null } {
  if (e instanceof Error) {
    return { message: e.message, code: null };
  }
  if (typeof e === "object" && e !== null && "message" in e && "code" in e) {
    const obj = e as { code: string; message: string };
    return { message: obj.message, code: obj.code };
  }
  return { message: fallback, code: null };
}

export { ACCOUNT_LOCKED } from "@/lib/account-lockout";

/**
 * The session failure to show: the account lockout in the app language with its local end
 * time (built at display time, so it follows a language switch), else the stored text.
 */
export function sessionErrorText(state: {
  error: string | null;
  errorCode: string | null;
  lockedUntil: string | null;
}): string | null {
  return state.errorCode === ACCOUNT_LOCKED ? accountLockedText(state.lockedUntil) : state.error;
}

export const UNAUTHENTICATED_SESSION: SessionInfo = {
  is_authenticated: false,
  is_locked: false,
  user_id: null,
  username: null,
  display_name: null,
  is_admin: null,
  force_password_change: null,
  expires_at: null,
  last_activity_at: null,
  idle_timeout_minutes: null,
  password_expires_in_days: null,
  pin_configured: null,
  tenant_id: null,
  token_tenant_id: null,
};

/** A usable session: signed in and not idle-locked. */
function isActive(info: SessionInfo | null): boolean {
  return info?.is_authenticated === true && !info.is_locked;
}

/**
 * The session generation after `next` replaces `prev`: raised when a session becomes usable
 * (sign-in, unlock, PIN unlock, re-login after a lost session), so screens that failed while
 * there was none (permissions, dashboard) load again.
 */
function generationAfter(prev: SessionInfo | null, next: SessionInfo, generation: number): number {
  return isActive(next) && !isActive(prev) ? generation + 1 : generation;
}

/**
 * Not usable and not idle-locked: no session, or one the server ended (an expired session keeps
 * its user). Both route the same way (sign-in, or the overlay holding the shell).
 */
function isSignedOut(info: SessionInfo | null): boolean {
  return info !== null && !info.is_authenticated && !info.is_locked;
}

/**
 * Taken before a silent session read; `applySessionInfo` ignores the answer when a session ended
 * since (a read the engine answered before a sign-out must not bring that session back).
 */
export function sessionReadTicket(): number {
  return useAuthInterceptorStore.getState().endedSessions;
}

/**
 * The session ended by the user (sign-out) or by the server (lockout): nothing of it is to be
 * resumed by the sign-in-again overlay.
 */
function forgetEndedSession(): void {
  useAuthInterceptorStore.getState().forgetSession();
}

function applyAuthenticatedSideEffects(info: SessionInfo): void {
  // The page is about to restart for someone else: it must not show anything of theirs before.
  if (!info.is_authenticated || restartsForSomeoneElse(info)) {
    return;
  }
  useAuthInterceptorStore.getState().rememberPreInterrupt(info);
  if (useAuthInterceptorStore.getState().isLockOpen) {
    useAuthInterceptorStore.getState().clear();
  }
}

export interface SessionStoreState {
  info: SessionInfo | null;
  isLoading: boolean;
  /**
   * The failure's text. Null for an account lockout: its text is built at display time from
   * `errorCode` and `lockedUntil` (`sessionErrorText`), so it follows the app language.
   */
  error: string | null;
  errorCode: string | null;
  /** End of the account lockout (UTC RFC 3339 from the server) when `errorCode` is ACCOUNT_LOCKED. */
  lockedUntil: string | null;
  /** True after the first bootstrap refresh has settled (success or failure). */
  hasBootstrapped: boolean;
  /**
   * Raised each time a session becomes usable (sign-in, unlock, password change, re-login) and
   * once after an authentication race (a command refused while the session was in fact valid).
   * Permissions and the dashboard reload when it changes.
   */
  sessionGeneration: number;
  /** The generation raised by the last authentication race (one reload per race, no loop). */
  raceGeneration: number | null;
}

export interface SessionStoreActions {
  refresh: () => Promise<void>;
  login: (req: LoginRequest) => Promise<void>;
  logout: () => Promise<void>;
  unlock: (password: string) => Promise<void>;
  changePassword: (newPassword: string) => Promise<void>;
  /**
   * Session info read outside the actions (silent refresh after a refused command). With the
   * `sessionReadTicket` taken before the read, an answer older than the last session end is
   * ignored.
   */
  applySessionInfo: (info: SessionInfo, ticket?: number) => void;
  /**
   * Too many wrong passwords at unlock or step-up locked the account (`ACCOUNT_LOCKED`): the
   * server ended the session. Back to sign-in, which shows the same lockout message as a
   * sign-in refusal. `lockedUntil` is the end the server sent (`lockoutUntil`), null when absent.
   */
  applyAccountLockout: (lockedUntil: string | null) => void;
  /**
   * The engine closed the session because it belongs to another organisation than the one
   * activated now (`SESSION_CLAIM_INVALID` from a silent session read): signed out at once, with
   * that reason for the sign-in screen, and nothing of it left to resume.
   */
  applySessionOfOtherOrganisation: (message: string) => void;
  /**
   * A command was refused as unauthenticated but the session is valid: raise the generation once
   * so the screens that failed load again. A second race before a new session changes nothing.
   */
  noteAuthRace: () => void;
  /** Idempotent first-load of session info (shared across all useSession callers). */
  ensureBootstrapped: () => Promise<void>;
  /** Test/helper: reset store to pre-bootstrap state. */
  resetForTests: () => void;
}

export type SessionStore = SessionStoreState & SessionStoreActions;

type SessionChange =
  | Partial<SessionStoreState>
  | ((state: SessionStoreState) => Partial<SessionStoreState>);

let bootstrapInFlight: Promise<void> | null = null;

/**
 * Whose data this page may hold: the last person whose session it showed, kept after the session
 * ends (whichever way it ended). Null until somebody signs in.
 */
let pagePerson: string | null = null;
/** Somebody else signed in: the page is about to go, and shows nothing of the new session. */
let restarting = false;

/** User ids are those of one organisation's database, so the organisation is part of who it is. */
function personOf(info: SessionInfo): string | null {
  return info.user_id === null
    ? null
    : JSON.stringify([info.tenant_id ?? null, info.user_id, info.username]);
}

/**
 * True when `info` is the session of somebody else than the person this page worked for: the page
 * then restarts instead of showing it. The same person (unlock, sign-in again) keeps everything.
 */
function restartsForSomeoneElse(info: SessionInfo): boolean {
  if (restarting) return true;
  const person = personOf(info);
  if (person === null) return false;
  if (pagePerson !== null && pagePerson !== person) {
    restarting = true;
    restartWindow();
    return true;
  }
  pagePerson = person;
  return false;
}

const createSession = (
  set: (change: SessionChange) => void,
  get: () => SessionStore,
): SessionStore => ({
  info: null,
  isLoading: true,
  error: null,
  errorCode: null,
  lockedUntil: null,
  hasBootstrapped: false,
  sessionGeneration: 0,
  raceGeneration: null,

  applySessionInfo: (info: SessionInfo, ticket?: number): void => {
    if (ticket !== undefined && ticket !== sessionReadTicket()) {
      return;
    }
    if (restartsForSomeoneElse(info)) {
      return;
    }
    // A session the engine reports open is one the interceptor may resume later in this run.
    useAuthInterceptorStore.getState().rememberPreInterrupt(info);
    // A silent read finding the same signed-out state brings nothing new: the sign-in screen or
    // the sign-in-again overlay keeps its error, its lockout end and a sign-in still running
    // (background polls keep failing while nobody is signed in).
    if (isSignedOut(info) && isSignedOut(get().info)) {
      return;
    }
    set((s) => ({
      info,
      isLoading: false,
      error: null,
      errorCode: null,
      lockedUntil: null,
      hasBootstrapped: true,
      sessionGeneration: generationAfter(s.info, info, s.sessionGeneration),
    }));
  },

  applySessionOfOtherOrganisation: (message: string): void => {
    clearPermissionCache();
    forgetEndedSession();
    set({
      info: UNAUTHENTICATED_SESSION,
      isLoading: false,
      error: message,
      errorCode: "SESSION_CLAIM_INVALID",
      lockedUntil: null,
      hasBootstrapped: true,
    });
  },

  applyAccountLockout: (lockedUntil: string | null): void => {
    clearPermissionCache();
    forgetEndedSession();
    set({
      info: UNAUTHENTICATED_SESSION,
      isLoading: false,
      error: null,
      errorCode: ACCOUNT_LOCKED,
      lockedUntil,
      hasBootstrapped: true,
    });
  },

  noteAuthRace: (): void => {
    set((s) =>
      s.raceGeneration === s.sessionGeneration
        ? {}
        : { sessionGeneration: s.sessionGeneration + 1, raceGeneration: s.sessionGeneration + 1 },
    );
  },

  ensureBootstrapped: async (): Promise<void> => {
    if (get().hasBootstrapped) {
      return;
    }
    if (bootstrapInFlight) {
      await bootstrapInFlight;
      return;
    }
    bootstrapInFlight = get()
      .refresh()
      .finally(() => {
        bootstrapInFlight = null;
      });
    await bootstrapInFlight;
  },

  refresh: async (): Promise<void> => {
    set({ isLoading: true, error: null, errorCode: null });
    try {
      const info = await getSessionInfo();
      applyAuthenticatedSideEffects(info);
      // Not `applySessionInfo`: this read was asked for, so it always settles the store.
      set((s) => ({
        info,
        isLoading: false,
        error: null,
        errorCode: null,
        lockedUntil: null,
        hasBootstrapped: true,
        sessionGeneration: generationAfter(s.info, info, s.sessionGeneration),
      }));
    } catch (e) {
      const { message, code } = extractTauriError(e, "Erreur de session.");
      // The session belongs to another organisation than the one activated now: nothing of it
      // is to be resumed.
      if (code === "SESSION_CLAIM_INVALID") forgetEndedSession();
      set({
        info: UNAUTHENTICATED_SESSION,
        isLoading: false,
        error: message,
        errorCode: code,
        lockedUntil: code === ACCOUNT_LOCKED ? lockoutUntil(e) : null,
        hasBootstrapped: true,
      });
    }
  },

  login: async (req: LoginRequest): Promise<void> => {
    set({ isLoading: true, error: null, errorCode: null });
    try {
      const response = await authLogin(req);
      applyAuthenticatedSideEffects(response.session_info);
      set((s) => ({
        info: response.session_info,
        isLoading: false,
        error: null,
        errorCode: null,
        lockedUntil: null,
        hasBootstrapped: true,
        sessionGeneration: s.sessionGeneration + 1,
      }));
    } catch (e) {
      const { message, code } = extractTauriError(e, "Identifiant ou mot de passe invalide.");
      const locked = code === ACCOUNT_LOCKED;
      set({
        isLoading: false,
        // A lockout keeps its end, not the server's English sentence (`sessionErrorText`).
        // The server's French sentence without its English "Authentication error:" prefix.
        error: locked ? null : message.replace(/^Authentication error:\s*/, ""),
        errorCode: code,
        lockedUntil: locked ? lockoutUntil(e) : null,
      });
      throw e;
    }
    // The page is going: the caller must not carry on (route, licence check) in the old one.
    if (restarting) await new Promise<never>(() => undefined);
  },

  logout: async (): Promise<void> => {
    set({ isLoading: true });
    try {
      await authLogout();
      clearPermissionCache();
      forgetEndedSession();
      set({
        info: UNAUTHENTICATED_SESSION,
        isLoading: false,
        error: null,
        errorCode: null,
        lockedUntil: null,
        hasBootstrapped: true,
      });
    } catch (e) {
      const { message } = extractTauriError(e, "Erreur lors de la déconnexion.");
      set({
        isLoading: false,
        error: message,
        errorCode: null,
        lockedUntil: null,
      });
    }
  },

  unlock: async (password: string): Promise<void> => {
    set({ isLoading: true, error: null, errorCode: null });
    try {
      const info = await authUnlock(password);
      applyAuthenticatedSideEffects(info);
      set((s) => ({
        info,
        isLoading: false,
        error: null,
        errorCode: null,
        lockedUntil: null,
        hasBootstrapped: true,
        sessionGeneration: s.sessionGeneration + 1,
      }));
    } catch (e) {
      const { message, code } = extractTauriError(e, "Échec du déverrouillage.");
      if (code === ACCOUNT_LOCKED) {
        // The server ended the session with the lockout: sign-in shows why.
        const until = lockoutUntil(e);
        get().applyAccountLockout(until);
        throw new Error(accountLockedText(until));
      }
      set({
        isLoading: false,
        error: message,
        errorCode: null,
        lockedUntil: null,
      });
      // An update is installing: the lock screen translates the refusal from its code.
      if (code === AUTH_UPDATE_IN_PROGRESS) throw e;
      throw new Error(message);
    }
  },

  changePassword: async (newPassword: string): Promise<void> => {
    set({ isLoading: true, error: null, errorCode: null });
    try {
      const info = await authForceChange(newPassword);
      applyAuthenticatedSideEffects(info);
      set((s) => ({
        info,
        isLoading: false,
        error: null,
        errorCode: null,
        lockedUntil: null,
        hasBootstrapped: true,
        sessionGeneration: s.sessionGeneration + 1,
      }));
    } catch (e) {
      const { message } = extractTauriError(e, "Échec du changement de mot de passe.");
      // The server decides whether the change is still required (it may have been made on
      // another device): take its session state, so the shell leaves the screen when it is not.
      const fresh = await getSessionInfo().catch(() => null);
      set({
        ...(fresh ? { info: fresh } : {}),
        isLoading: false,
        error: message,
        errorCode: null,
        lockedUntil: null,
      });
      throw new Error(message);
    }
  },

  resetForTests: (): void => {
    bootstrapInFlight = null;
    pagePerson = null;
    restarting = false;
    set({
      info: null,
      isLoading: true,
      error: null,
      errorCode: null,
      lockedUntil: null,
      hasBootstrapped: false,
      sessionGeneration: 0,
      raceGeneration: null,
    });
  },
});

/**
 * Single app-wide session SSOT. AuthGuard, PermissionProvider, TopBar, etc.
 * must share this — independent useState per hook was wiping nav when
 * PermissionProvider raced its own get_session_info against AuthGuard.
 *
 * Every session an action reads enters the store here, so none can show one person's page to
 * another.
 */
export const useSessionStore = create<SessionStore>((set, get) =>
  createSession((change) => {
    const next = typeof change === "function" ? change(get()) : change;
    if (next.info && restartsForSomeoneElse(next.info)) return;
    set(next);
  }, get),
);
