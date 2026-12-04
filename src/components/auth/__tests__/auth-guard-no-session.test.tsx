/**
 * Phone walk 2026-12-04: after a restart of an activated PC with no administrator yet, the shell
 * stayed on screen with "Session expirée ou absente" and "Se reconnecter" did nothing; only
 * signing out reached the sign-in / first-administrator screen. With no valid session the app must
 * route to sign-in. The sign-in-again overlay keeps the shell only for a session of this run.
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/contexts/PermissionContext", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    PermissionProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
  };
});

import { AuthGuard } from "@/components/auth/AuthGuard";
import { AuthLockLayer } from "@/components/auth/AuthLockLayer";
import { invoke, openSignInAgain } from "@/lib/ipc-invoke";
import { useAuthInterceptorStore } from "@/store/auth-interceptor-store";
import { useSessionStore } from "@/store/session-store";
import { fixtures, mockInvoke } from "@/test/mocks/tauri";
import type { SessionInfo } from "@shared/ipc-types";

const AUTH_ERROR = {
  code: "AUTH_ERROR",
  message: "Authentication error: Session expirée ou absente. Veuillez vous reconnecter.",
};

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

function renderGuarded() {
  return render(
    <MemoryRouter initialEntries={["/"]}>
      <Routes>
        <Route element={<AuthGuard />}>
          <Route
            path="/"
            element={
              <button
                type="button"
                onClick={() => openSignInAgain("get_dashboard_layout", AUTH_ERROR)}
              >
                overview
              </button>
            }
          />
        </Route>
        <Route path="/login" element={<p>login screen</p>} />
      </Routes>
    </MemoryRouter>,
  );
}

describe("no valid session routes to sign-in", () => {
  beforeEach(() => {
    mockInvoke.mockReset();
    useSessionStore.getState().resetForTests();
    useAuthInterceptorStore.getState().forgetSession();
  });

  it("never opens the sign-in-again lock when nobody signed in during this run", () => {
    useAuthInterceptorStore.getState().openFromAuthFailure({
      mode: "session",
      failure: { atMs: 1, command: "get_dashboard_layout", code: "AUTH_ERROR", message: "x" },
    });
    expect(useAuthInterceptorStore.getState().isLockOpen).toBe(false);
  });

  it("sends to sign-in, not the shell, when a lock is open with nobody to resume", () => {
    useSessionStore.setState({ info: noSession, isLoading: false, hasBootstrapped: true });
    useAuthInterceptorStore.setState({ isLockOpen: true, mode: "session" });
    renderGuarded();
    expect(screen.getByText("login screen")).toBeInTheDocument();
    expect(screen.queryByText("overview")).toBeNull();
  });

  it("keeps the shell under the overlay for a session lost during this run", () => {
    useAuthInterceptorStore.getState().rememberPreInterrupt(signedIn);
    useSessionStore.setState({ info: noSession, isLoading: false, hasBootstrapped: true });
    useAuthInterceptorStore.getState().openFromAuthFailure({
      mode: "session",
      failure: { atMs: 1, command: "get_dashboard_layout", code: "AUTH_ERROR", message: "x" },
    });
    renderGuarded();
    expect(screen.getByText("overview")).toBeInTheDocument();
  });

  it("a command refused for a missing session sends to sign-in when nobody signed in this run", async () => {
    // The screen still believes a session is open; the engine has none (after a restart).
    useSessionStore.setState({ info: signedIn, isLoading: false, hasBootstrapped: true });
    renderGuarded();
    expect(screen.getByText("overview")).toBeInTheDocument();

    mockInvoke.mockRejectedValueOnce(AUTH_ERROR).mockResolvedValueOnce(fixtures.noSession);
    await expect(invoke("get_dashboard_layout")).rejects.toBeTruthy();

    expect(await screen.findByText("login screen")).toBeInTheDocument();
    expect(useAuthInterceptorStore.getState().isLockOpen).toBe(false);
  });

  it("'Se reconnecter' with nobody to resume reads the session again and reaches sign-in", async () => {
    // The shell's own belief is stale (signed in), the engine has no session and no snapshot.
    useSessionStore.setState({ info: signedIn, isLoading: false, hasBootstrapped: true });
    useAuthInterceptorStore.setState({ preInterruptSnapshot: null });
    renderGuarded();
    mockInvoke.mockResolvedValueOnce(fixtures.noSession);

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "overview" }));
    });
    expect(await screen.findByText("login screen")).toBeInTheDocument();
    expect(mockInvoke).toHaveBeenCalledWith("get_session_info", undefined);
    expect(useAuthInterceptorStore.getState().isLockOpen).toBe(false);
  });

  it("'Se reconnecter' fails closed when the session cannot be read", async () => {
    useSessionStore.setState({ info: signedIn, isLoading: false, hasBootstrapped: true });
    renderGuarded();
    mockInvoke.mockRejectedValueOnce(new Error("engine unavailable"));

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "overview" }));
    });
    expect(await screen.findByText("login screen")).toBeInTheDocument();
  });

  it("the overlay never covers the first-administrator screen", async () => {
    useAuthInterceptorStore.getState().rememberPreInterrupt(signedIn);
    useAuthInterceptorStore.getState().openFromAuthFailure({
      mode: "session",
      failure: { atMs: 1, command: "get_dashboard_layout", code: "AUTH_ERROR", message: "x" },
    });
    render(
      <MemoryRouter initialEntries={["/admin-setup"]}>
        <Routes>
          <Route path="/admin-setup" element={<p>first administrator screen</p>} />
        </Routes>
        <AuthLockLayer />
      </MemoryRouter>,
    );
    expect(screen.getByText("first administrator screen")).toBeInTheDocument();
    await act(async () => undefined);
    expect(useAuthInterceptorStore.getState().isLockOpen).toBe(false);
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
