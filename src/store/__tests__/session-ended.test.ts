/**
 * Review of the 2026-12-04 auth fix: a session the user ended (sign-out) or the server ended
 * (lockout) is never resumed by the sign-in-again overlay, and the background reads that keep
 * failing while nobody is signed in never wipe what the sign-in screen or overlay shows.
 */
import { beforeEach, describe, expect, it } from "vitest";

import { useAuthInterceptorStore } from "@/store/auth-interceptor-store";
import { useSessionStore } from "@/store/session-store";
import { fixtures, mockInvoke } from "@/test/mocks/tauri";
import type { SessionInfo } from "@shared/ipc-types";

const signedIn: SessionInfo = {
  ...fixtures.authenticatedSession,
  force_password_change: false,
  password_expires_in_days: null,
  pin_configured: false,
};
const noSession: SessionInfo = {
  ...fixtures.noSession,
  password_expires_in_days: null,
  pin_configured: null,
};

describe("a session that ended", () => {
  beforeEach(() => {
    mockInvoke.mockReset();
    useSessionStore.getState().resetForTests();
    useAuthInterceptorStore.getState().forgetSession();
  });

  it("is forgotten at sign-out: a later lost-session failure opens no overlay", async () => {
    mockInvoke.mockResolvedValueOnce({ session_info: signedIn });
    await useSessionStore.getState().login({ username: "admin", password: "x" });
    expect(useAuthInterceptorStore.getState().preInterruptSnapshot).not.toBeNull();

    mockInvoke.mockResolvedValueOnce(null);
    await useSessionStore.getState().logout();
    expect(useAuthInterceptorStore.getState().preInterruptSnapshot).toBeNull();

    useAuthInterceptorStore.getState().openFromAuthFailure({
      mode: "session",
      failure: { atMs: 1, command: "list_work_orders", code: "AUTH_ERROR", message: "x" },
    });
    expect(useAuthInterceptorStore.getState().isLockOpen).toBe(false);
  });

  it("is forgotten at an account lockout", () => {
    useAuthInterceptorStore.getState().rememberPreInterrupt(signedIn);
    useSessionStore.getState().applyAccountLockout("2026-12-04T10:00:00Z");
    expect(useAuthInterceptorStore.getState().preInterruptSnapshot).toBeNull();
    expect(useSessionStore.getState().lockedUntil).toBe("2026-12-04T10:00:00Z");
  });

  it("a background read finding nobody signed in keeps the sign-in error and a sign-in running", () => {
    useSessionStore.setState({
      info: noSession,
      isLoading: true,
      error: "Identifiant ou mot de passe invalide.",
      errorCode: "AUTH_ERROR",
      hasBootstrapped: true,
    });
    useSessionStore.getState().applySessionInfo(noSession);
    const state = useSessionStore.getState();
    expect(state.error).toBe("Identifiant ou mot de passe invalide.");
    expect(state.isLoading).toBe(true);
  });

  it("a refresh the user asked for still settles the store", async () => {
    useSessionStore.setState({ info: noSession, isLoading: false, hasBootstrapped: true });
    mockInvoke.mockResolvedValueOnce(noSession);
    await useSessionStore.getState().refresh();
    expect(useSessionStore.getState().isLoading).toBe(false);
  });
});
