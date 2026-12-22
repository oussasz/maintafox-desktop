/**
 * Data shown to the wrong person (0.9.5 walk): a supervisor signed out with a work order window
 * open, and the technician who signed in next on the same PC found it open. Whichever way a
 * session ends, the page restarts when somebody else signs in, so no store, cache or window has to
 * be remembered; the same person coming back keeps their open work.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const restartWindow = vi.hoisted(() => vi.fn());
vi.mock("@/lib/restart-window", () => ({ restartWindow, setHomeAddress: vi.fn() }));

import { useAuthInterceptorStore } from "@/store/auth-interceptor-store";
import { useSessionStore } from "@/store/session-store";
import { useWoStore } from "@/stores/wo-store";
import { fixtures, mockInvoke } from "@/test/mocks/tauri";
import type { SessionInfo } from "@shared/ipc-types";

const supervisor: SessionInfo = {
  ...fixtures.authenticatedSession,
  user_id: 4,
  username: "chef",
  tenant_id: "plant-a",
  force_password_change: false,
  password_expires_in_days: null,
  pin_configured: false,
};
const technician: SessionInfo = { ...supervisor, user_id: 9, username: "tech" };
const noSession: SessionInfo = {
  ...fixtures.noSession,
  password_expires_in_days: null,
  pin_configured: null,
};

const store = () => useSessionStore.getState();
const settle = () => new Promise((r) => setTimeout(r, 0));

async function signIn(info: SessionInfo) {
  mockInvoke.mockResolvedValueOnce({ session_info: info });
  await store().login({ username: info.username ?? "", password: "x" });
}

/** The sign-in of somebody else: the page restarts, so the call never comes back to its screen. */
async function signInElse(info: SessionInfo) {
  mockInvoke.mockResolvedValueOnce({ session_info: info });
  const cameBack = vi.fn();
  void store()
    .login({ username: info.username ?? "", password: "x" })
    .then(cameBack);
  await settle();
  expect(cameBack).not.toHaveBeenCalled();
}

const openWindow = { wo: { id: 1 }, transitions: [] } as never;

/** Every way a session ends in the interface. */
const ENDS: Record<string, () => void | Promise<void>> = {
  "a sign-out": async () => {
    mockInvoke.mockResolvedValueOnce(null);
    await store().logout();
  },
  "an account lockout": () => store().applyAccountLockout("2026-12-22T10:00:00Z"),
  "an expired session, left for the sign-in screen": () =>
    store().applySessionInfo({ ...supervisor, is_authenticated: false }),
  "a session the engine no longer has": () => store().applySessionInfo(noSession),
  "a sign-out from the lock screen": async () => {
    store().applySessionInfo({ ...supervisor, is_authenticated: false, is_locked: true });
    useAuthInterceptorStore.getState().forgetSession();
    mockInvoke.mockResolvedValueOnce(noSession);
    await store().refresh();
  },
  "a session of another organisation": () => store().applySessionOfOtherOrganisation("stale"),
  "a licence reset": async () => {
    mockInvoke.mockRejectedValueOnce({ code: "SESSION_CLAIM_INVALID", message: "stale" });
    await store().refresh();
  },
};

describe("the next person on the same PC", () => {
  beforeEach(async () => {
    mockInvoke.mockReset();
    restartWindow.mockReset();
    store().resetForTests();
    useAuthInterceptorStore.getState().forgetSession();
    await signIn(supervisor);
    useWoStore.setState({ activeWo: openWindow });
  });
  afterEach(() => {
    store().resetForTests();
    useWoStore.setState({ activeWo: null });
  });

  it.each(Object.entries(ENDS))("starts on a new page after %s", async (_name, end) => {
    await end();
    expect(restartWindow).not.toHaveBeenCalled();

    await signInElse(technician);
    expect(restartWindow).toHaveBeenCalledTimes(1);
    // Nothing of the old page is shown to them while it goes.
    expect(store().info?.is_authenticated).toBe(false);
  });

  it.each(Object.entries(ENDS))("keeps the same person's open work after %s", async (_n, end) => {
    await end();
    await signIn(supervisor);
    expect(restartWindow).not.toHaveBeenCalled();
    expect(store().info?.user_id).toBe(4);
    expect(useWoStore.getState().activeWo).toBe(openWindow);
  });

  it("keeps the open work of the person who unlocks the lock screen", async () => {
    store().applySessionInfo({ ...supervisor, is_authenticated: false, is_locked: true });
    mockInvoke.mockResolvedValueOnce(supervisor);
    await store().unlock("x");
    expect(restartWindow).not.toHaveBeenCalled();
    expect(store().info?.is_authenticated).toBe(true);
    expect(useWoStore.getState().activeWo).toBe(openWindow);
  });

  it("restarts for a session read on its own (the phone's sign-in), once", () => {
    store().applySessionInfo(noSession);
    store().applySessionInfo(technician);
    store().applySessionInfo(technician);
    expect(restartWindow).toHaveBeenCalledTimes(1);
    expect(store().info?.is_authenticated).toBe(false);
    // Nor kept as a session to resume: the sign-in-again screen would show before the restart.
    expect(useAuthInterceptorStore.getState().preInterruptSnapshot?.user_id).toBe(4);
  });

  it("restarts for the same user number and name in another organisation", async () => {
    store().applySessionOfOtherOrganisation("stale");
    await signInElse({ ...supervisor, tenant_id: "plant-b" });
    expect(restartWindow).toHaveBeenCalledTimes(1);
  });

  it("does not restart for the first person after a start", async () => {
    store().resetForTests();
    store().applySessionInfo(noSession);
    await signIn(technician);
    expect(restartWindow).not.toHaveBeenCalled();
    expect(store().info?.user_id).toBe(9);
  });
});
