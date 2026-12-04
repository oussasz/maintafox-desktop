/**
 * Review of the 2026-12-04 auth fix: a session the user ended (sign-out) or the server ended
 * (lockout) is never resumed by the sign-in-again overlay, and the background reads that keep
 * failing while nobody is signed in never wipe what the sign-in screen or overlay shows.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { invoke } from "@/lib/ipc-invoke";
import { useAuthInterceptorStore } from "@/store/auth-interceptor-store";
import { sessionReadTicket, useSessionStore } from "@/store/session-store";
import { fixtures, mockInvoke } from "@/test/mocks/tauri";
import type { SessionInfo } from "@shared/ipc-types";

const signedIn: SessionInfo = {
  ...fixtures.authenticatedSession,
  force_password_change: false,
  password_expires_in_days: null,
  pin_configured: false,
};
/** A session past its end: the engine keeps its user until a new sign-in. */
const expired: SessionInfo = { ...signedIn, is_authenticated: false, is_locked: false };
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

  it("an expired session's background reads keep the overlay's error and its sign-in running", () => {
    useSessionStore.setState({
      info: expired,
      isLoading: true,
      error: "Identifiant ou mot de passe invalide.",
      errorCode: "AUTH_ERROR",
      hasBootstrapped: true,
    });
    useSessionStore.getState().applySessionInfo(expired);
    expect(useSessionStore.getState().error).toBe("Identifiant ou mot de passe invalide.");
    expect(useSessionStore.getState().isLoading).toBe(true);
  });

  it("a read answered before a sign-out never brings the session back", () => {
    useSessionStore.setState({ info: noSession, isLoading: false, hasBootstrapped: true });
    const ticket = sessionReadTicket();
    useAuthInterceptorStore.getState().forgetSession();
    useSessionStore.getState().applySessionInfo(signedIn, ticket);
    expect(useSessionStore.getState().info?.is_authenticated).toBe(false);
    expect(useAuthInterceptorStore.getState().preInterruptSnapshot).toBeNull();
  });

  it("a session of another organisation is forgotten: sign-in, not the overlay", async () => {
    // As the engine does it: a command is refused, and the session read that follows finds the
    // session belongs to another organisation (`get_session_info` closes it and says so).
    useAuthInterceptorStore.getState().rememberPreInterrupt(signedIn);
    mockInvoke
      .mockRejectedValueOnce({
        code: "AUTH_ERROR",
        message: "Authentication error: Session expirée ou absente. Veuillez vous reconnecter.",
      })
      .mockRejectedValueOnce({
        code: "SESSION_CLAIM_INVALID",
        message: "Session tenant claim is stale. Please sign in again.",
      });
    await expect(invoke("list_work_orders")).rejects.toBeTruthy();
    await vi.waitFor(() =>
      expect(useAuthInterceptorStore.getState().preInterruptSnapshot).toBeNull(),
    );
    expect(mockInvoke).toHaveBeenCalledWith("get_session_info", undefined);
    await new Promise((r) => setTimeout(r, 20));
    expect(useAuthInterceptorStore.getState().isLockOpen).toBe(false);
    // Signed out at once, with the reason for the sign-in screen: AuthGuard sends to sign-in.
    expect(useSessionStore.getState().info?.is_authenticated).toBe(false);
    expect(useSessionStore.getState().errorCode).toBe("SESSION_CLAIM_INVALID");
  });

  it("two commands refused at once for another organisation's session still reach sign-in", async () => {
    useSessionStore.setState({ info: signedIn, isLoading: false, hasBootstrapped: true });
    useAuthInterceptorStore.getState().rememberPreInterrupt(signedIn);
    const refused = {
      code: "AUTH_ERROR",
      message: "Authentication error: Session expirée ou absente. Veuillez vous reconnecter.",
    };
    mockInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === "get_session_info") {
        // The first read finds the other organisation's session and closes it; the next finds none.
        if (mockInvoke.mock.calls.filter(([c]) => c === "get_session_info").length === 1) {
          throw { code: "SESSION_CLAIM_INVALID", message: "Session tenant claim is stale." };
        }
        return noSession;
      }
      throw refused;
    });
    await Promise.all([
      expect(invoke("list_work_orders")).rejects.toBeTruthy(),
      expect(invoke("get_dashboard_layout")).rejects.toBeTruthy(),
    ]);
    await vi.waitFor(() => expect(useSessionStore.getState().info?.is_authenticated).toBe(false));
    await new Promise((r) => setTimeout(r, 20));
    expect(useSessionStore.getState().info?.is_authenticated).toBe(false);
    expect(useAuthInterceptorStore.getState().isLockOpen).toBe(false);
    mockInvoke.mockReset();
  });

  it("a read failing after a sign-out and a new sign-in opens no overlay over the new session", async () => {
    useAuthInterceptorStore.getState().rememberPreInterrupt(signedIn);
    let fail: (err: unknown) => void = () => undefined;
    mockInvoke
      .mockRejectedValueOnce({
        code: "AUTH_ERROR",
        message: "Authentication error: Session expirée ou absente. Veuillez vous reconnecter.",
      })
      .mockImplementationOnce(
        () =>
          new Promise((_resolve, reject) => {
            fail = reject;
          }),
      );
    await expect(invoke("list_work_orders")).rejects.toBeTruthy();
    await vi.waitFor(() => expect(mockInvoke).toHaveBeenCalledTimes(2));
    useAuthInterceptorStore.getState().forgetSession();
    useAuthInterceptorStore.getState().rememberPreInterrupt({ ...signedIn, username: "chef" });
    fail({ code: "DATABASE_ERROR", message: "busy" });
    await new Promise((r) => setTimeout(r, 20));
    expect(useAuthInterceptorStore.getState().isLockOpen).toBe(false);
    expect(useAuthInterceptorStore.getState().preInterruptSnapshot?.username).toBe("chef");
  });

  it("a read that a sign-out overtook opens no overlay over the next session", async () => {
    useAuthInterceptorStore.getState().rememberPreInterrupt(signedIn);
    let answer: (info: SessionInfo) => void = () => undefined;
    mockInvoke
      .mockRejectedValueOnce({
        code: "AUTH_ERROR",
        message: "Authentication error: Session expirée ou absente. Veuillez vous reconnecter.",
      })
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            answer = resolve as (info: SessionInfo) => void;
          }),
      );
    await expect(invoke("list_work_orders")).rejects.toBeTruthy();
    await vi.waitFor(() => expect(mockInvoke).toHaveBeenCalledTimes(2));
    // Sign-out, then another user signs in, while the read is still out.
    useAuthInterceptorStore.getState().forgetSession();
    useAuthInterceptorStore.getState().rememberPreInterrupt({ ...signedIn, username: "chef" });
    answer(noSession);
    await new Promise((r) => setTimeout(r, 20));
    expect(useAuthInterceptorStore.getState().isLockOpen).toBe(false);
  });

  it("a refresh the user asked for still settles the store", async () => {
    useSessionStore.setState({ info: noSession, isLoading: false, hasBootstrapped: true });
    mockInvoke.mockResolvedValueOnce(noSession);
    await useSessionStore.getState().refresh();
    expect(useSessionStore.getState().isLoading).toBe(false);
  });
});
