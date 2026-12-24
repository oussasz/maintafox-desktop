/**
 * Central IPC entry: all `invoke` calls go through here so failures can be surfaced consistently.
 */
import { invoke as tauriInvoke } from "@tauri-apps/api/core";

import { i18n } from "@/i18n/config";
import { ACCOUNT_LOCKED, lockoutUntil } from "@/lib/account-lockout";
import { describeAppError } from "@/lib/app-error";
import { paperPermitQuestion } from "@/lib/paper-permit";
import {
  hasStepUpRequester,
  isLocalStepUpActive,
  requestGlobalStepUp,
  STEP_UP_CANCELLED_MESSAGE,
} from "@/lib/step-up-bridge";
import { pushAppToast } from "@/store/app-toast-store";
import { useAuthInterceptorStore } from "@/store/auth-interceptor-store";
import type * as SessionStoreModuleType from "@/store/session-store";
import { AUTH_UPDATE_IN_PROGRESS, toErrorMessage } from "@/utils/errors";

/** The session store module, imported on demand (a static import would make a cycle). */
type SessionStoreModule = typeof SessionStoreModuleType;

/** Commands invoked during bootstrap where a toast would be noisy or misleading. */
const SILENT_IPC_COMMANDS = new Set([
  "health_check",
  "get_app_info",
  "get_last_startup_event",
  "get_task_status",
  "set_window_mode",
]);

/**
 * The session ended with the account lockout (`ACCOUNT_LOCKED`; outside sign-in it only comes
 * from a password check inside the session): sign-in shows the lockout with its end.
 */
async function applyAccountLockout(err: unknown): Promise<void> {
  const { useSessionStore } = await import("@/store/session-store");
  useSessionStore.getState().applyAccountLockout(lockoutUntil(err));
}

/** Server code (`AppError::PasswordChangeRequired`): the password must be changed first. */
export const PASSWORD_CHANGE_REQUIRED = "PASSWORD_CHANGE_REQUIRED";

function extractIpcErrorMeta(err: unknown): { code: string; rawMsg: string } {
  const code =
    typeof err === "object" && err !== null && "code" in err
      ? String((err as { code: unknown }).code)
      : "";
  const rawMsg = toErrorMessage(err);
  return { code, rawMsg };
}

/**
 * Codes that mean the session is lost (sign in again), aligned with `AppError` serialization in
 * `src-tauri/src/errors.rs`. `STEP_UP_REQUIRED` is not one (the user stays signed in and confirms
 * the password in `StepUpDialog`); `SESSION_LOCKED` is the idle lock (AuthGuard's LockScreen).
 * `PERMISSION_DENIED` is not one either: a refused right never opens the lock, it is one toast
 * with the reason and the app stays usable (AU-35).
 */
function isLostSessionCode(code: string): boolean {
  return (
    code === "AUTH_ERROR" ||
    code === "SESSION_CLAIM_INVALID" ||
    code === "TENANT_SCOPE_VIOLATION" ||
    code === "ACCOUNT_LOCKED"
  );
}

function isSessionConfirmCode(code: string): boolean {
  return code === "SESSION_LOCKED" || isLostSessionCode(code);
}

/**
 * Refresh session via silent IPC and push into the shared session store.
 * Dynamic import avoids a static cycle: session-store → auth-service → ipc-invoke.
 * `"stale"`: a session ended while the read ran (sign-out, lockout, other organisation); its
 * answer says nothing about the session now, and callers do nothing with it.
 */
async function refreshSessionStoreSilent(): Promise<
  | {
      is_authenticated: boolean;
      is_locked: boolean;
    }
  | "stale"
  | null
> {
  let store: SessionStoreModule | null = null;
  let ticket = 0;
  try {
    store = await import("@/store/session-store");
    ticket = store.sessionReadTicket();
    const { getSessionInfo } = await import("@/services/auth-service");
    const info = await getSessionInfo();
    if (ticket !== store.sessionReadTicket()) return "stale";
    store.useSessionStore.getState().applySessionInfo(info, ticket);
    return { is_authenticated: info.is_authenticated, is_locked: info.is_locked };
  } catch (err) {
    if (store === null) return null;
    // A session ended while the read ran: its failure says nothing about the session now.
    if (ticket !== store.sessionReadTicket()) return "stale";
    const { code, rawMsg } = extractIpcErrorMeta(err);
    if (code === "SESSION_CLAIM_INVALID") {
      // The engine closed a session of another organisation than the one activated now
      // (`get_session_info`): signed out at once, so sign-in shows the reason; no overlay, since
      // nothing of it is to be resumed. Later reads of this run are stale and change nothing.
      store.useSessionStore.getState().applySessionOfOtherOrganisation(rawMsg);
      return "stale";
    }
    return null;
  }
}

/** The error says the session is lost (sign in again), not a permission or data problem. */
export function isLostSessionError(err: unknown): boolean {
  return isLostSessionCode(extractIpcErrorMeta(err).code);
}

/**
 * "Se reconnecter" for a command refused because the session is lost: the sign-in-again dialog
 * when someone was signed in during this run. Otherwise there is nothing to resume: the session is
 * read again (no answer counts as signed out) and `AuthGuard` sends to sign-in, or to the
 * first-administrator screen offered there.
 */
export function openSignInAgain(cmd: string, err: unknown): void {
  const { code, rawMsg } = extractIpcErrorMeta(err);
  if (useAuthInterceptorStore.getState().preInterruptSnapshot === null) {
    void rereadSessionForSignIn();
    return;
  }
  useAuthInterceptorStore.getState().openFromAuthFailure({
    mode: "session",
    failure: { atMs: Date.now(), command: cmd, code: code || null, message: rawMsg },
  });
}

/** Reads the session again; a session still open was a race, and the screens reload once. */
async function rereadSessionForSignIn(): Promise<void> {
  const { useSessionStore } = await import("@/store/session-store");
  await useSessionStore.getState().refresh();
  const info = useSessionStore.getState().info;
  if (info?.is_authenticated && !info.is_locked) {
    useSessionStore.getState().noteAuthRace();
  }
}

/** A command was refused as unauthenticated while the session is valid: screens reload once. */
async function noteAuthRace(): Promise<void> {
  const { useSessionStore } = await import("@/store/session-store");
  useSessionStore.getState().noteAuthRace();
}

/**
 * For calls made with `invokeSilent` (no lock, no toast) whose failure leaves a screen empty, such
 * as the permission list: on a session error, re-read the session; when it is in fact valid (an
 * authentication race), raise the session generation once so the screens load again. A session
 * really lost shows as such through the refreshed session.
 */
export async function confirmSessionAfterSilentFailure(err: unknown): Promise<void> {
  const { code } = extractIpcErrorMeta(err);
  if (!isSessionConfirmCode(code)) {
    return;
  }
  const snapshot = await refreshSessionStoreSilent();
  if (snapshot !== "stale" && snapshot?.is_authenticated && !snapshot.is_locked) {
    await noteAuthRace();
  }
}

/**
 * Confirm session state before opening AuthLock. Idle-lock routes to LockScreen
 * via AuthGuard after refresh — never AuthLock. True session loss opens AuthLock.
 * Anything else (a refused right included) is left to the caller and the toast.
 */
function handleSessionFailures(cmd: string, err: unknown): void {
  const { code, rawMsg } = extractIpcErrorMeta(err);

  if (SILENT_IPC_COMMANDS.has(cmd) || cmd === "login") {
    return;
  }

  if (code === ACCOUNT_LOCKED) {
    // A password check inside the session (unlock, step-up, PIN set/clear, password change)
    // locked the account and the server ended the session: back to sign-in with the lockout
    // message (a refresh would wipe that message, the sign-in-again dialog would hide it).
    void applyAccountLockout(err);
    return;
  }

  if (code === PASSWORD_CHANGE_REQUIRED) {
    // The server refuses every command until the password is changed and flags the session:
    // the refreshed session routes AuthGuard to the change-password screen (no lock, no toast).
    void refreshSessionStoreSilent();
    return;
  }

  if (isSessionConfirmCode(code)) {
    void (async () => {
      const snapshot = await refreshSessionStoreSilent();
      if (snapshot === "stale") {
        return;
      }
      if (!snapshot) {
        // Could not refresh — only open AuthLock for true AUTH-style codes, not idle-lock.
        if (code === "SESSION_LOCKED") {
          return;
        }
        useAuthInterceptorStore.getState().openFromAuthFailure({
          mode: "session",
          failure: {
            atMs: Date.now(),
            command: cmd,
            code: code || null,
            message: rawMsg,
          },
        });
        return;
      }

      if (snapshot.is_locked) {
        // AuthGuard LockScreen owns idle-lock recovery.
        return;
      }

      if (snapshot.is_authenticated) {
        // Transient race: the session is still valid. Screens that failed load again (once).
        await noteAuthRace();
        return;
      }

      if (code === "SESSION_LOCKED") {
        // Refresh showed unlocked+unauthenticated — treat as session loss.
        useAuthInterceptorStore.getState().openFromAuthFailure({
          mode: "session",
          failure: {
            atMs: Date.now(),
            command: cmd,
            code: code || null,
            message: rawMsg,
          },
        });
        return;
      }

      useAuthInterceptorStore.getState().openFromAuthFailure({
        mode: "session",
        failure: {
          atMs: Date.now(),
          command: cmd,
          code: code || null,
          message: rawMsg,
        },
      });
    })();
  }
}

function notifyInvokeFailure(cmd: string, err: unknown): void {
  if (SILENT_IPC_COMMANDS.has(cmd)) {
    return;
  }
  const { code, rawMsg } = extractIpcErrorMeta(err);

  if (isSessionConfirmCode(code)) {
    // AuthLock / LockScreen replace toast spam for a lost or locked session.
    return;
  }

  if (code === "STEP_UP_REQUIRED") {
    // `useStepUp` shows `StepUpDialog` with a password field; no global lock/toast.
    return;
  }

  if (code === PASSWORD_CHANGE_REQUIRED) {
    // AuthGuard shows the change-password screen instead.
    return;
  }

  if (code === AUTH_UPDATE_IN_PROGRESS) {
    // The sign-in or lock screen shows the translated reason instead.
    return;
  }

  if (paperPermitQuestion(err)) {
    // A question, not a failure: the screen that starts the work asks it.
    return;
  }

  const isMissingCommand = /Command\s+.+\s+not found/i.test(rawMsg);
  if (isMissingCommand) {
    // The raw text names an internal command: console only, never in the toast.
    console.warn("[invoke] command not available", cmd, rawMsg);
    pushAppToast({
      title: i18n.t("errors:unexpectedError"),
      variant: "destructive",
    });
    return;
  }

  const { title, description: desc } = describeAppError(err);

  pushAppToast({
    title,
    ...(desc ? { description: desc } : {}),
    variant: "destructive",
  });
}

/**
 * Raw invoke without global toast side effects. Prefer for bootstrap/session polling.
 */
export async function invokeSilent<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  return await tauriInvoke<T>(cmd, args);
}

export interface InvokeOptions {
  /**
   * Show the global error toast on failure (default true). Set false when the caller shows
   * the failure itself (inline, in plain language) or for calls the user did not ask for: a
   * refused right then only reaches the caller. Session-loss handling (the lock) still runs.
   */
  notifyOnError?: boolean;
  /**
   * Set false for a call that runs by itself: `STEP_UP_REQUIRED` goes back to the caller, which
   * offers the identity check, instead of opening the password dialog nobody asked for.
   */
  promptStepUp?: boolean;
}

export async function invoke<T>(
  cmd: string,
  args?: Record<string, unknown>,
  options?: InvokeOptions,
  afterStepUp = false,
): Promise<T> {
  try {
    return await tauriInvoke<T>(cmd, args);
  } catch (e) {
    // A caller without its own `withStepUp` still gets the password prompt, then a retry.
    if (
      extractIpcErrorMeta(e).code === "STEP_UP_REQUIRED" &&
      !afterStepUp &&
      options?.promptStepUp !== false &&
      !isLocalStepUpActive() &&
      hasStepUpRequester()
    ) {
      if (!(await requestGlobalStepUp())) {
        throw new Error(STEP_UP_CANCELLED_MESSAGE);
      }
      // One retry only: a second refusal after a verified password is shown as a refusal.
      return await invoke<T>(cmd, args, options, true);
    }
    handleSessionFailures(cmd, e);
    if (options?.notifyOnError !== false) {
      notifyInvokeFailure(cmd, e);
    }
    throw e;
  }
}
