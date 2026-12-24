/**
 * The session-lost overlay keeps the app mounted behind it: nothing behind it may be reached by
 * keyboard, screen reader or click (including portals under <body>), focus is trapped in it and
 * goes back where it was when it closes. jsdom does not implement `inert`, so the attributes are
 * asserted and the trap is exercised with key events.
 */
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AuthLockLayer } from "@/components/auth/AuthLockLayer";
import { useAuthInterceptorStore } from "@/store/auth-interceptor-store";
import { useSessionStore } from "@/store/session-store";
import { fixtures } from "@/test/mocks/tauri";
import type { SessionInfo } from "@shared/ipc-types";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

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

function renderApp() {
  return render(
    <MemoryRouter initialEntries={["/"]}>
      <button type="button">app button</button>
      <AuthLockLayer />
    </MemoryRouter>,
  );
}

function openLock() {
  act(() => {
    useAuthInterceptorStore.setState({
      isLockOpen: true,
      mode: "session",
      preInterruptSnapshot: signedIn,
      lastFailure: null,
    });
  });
}

function surface() {
  return screen.getByTestId("auth-lock-surface");
}

describe("session-lost overlay: modal focus and inert", () => {
  let preInert: HTMLDivElement;
  let preHidden: HTMLDivElement;

  beforeEach(() => {
    useSessionStore.setState({ info: noSession, isLoading: false, hasBootstrapped: true });
    useAuthInterceptorStore.getState().forgetSession();
    // Attributes someone else set before the lock opened (e.g. the update lock, a Radix dialog).
    preInert = document.createElement("div");
    preInert.setAttribute("inert", "");
    preHidden = document.createElement("div");
    preHidden.setAttribute("aria-hidden", "true");
    document.body.append(preInert, preHidden);
  });

  afterEach(() => {
    act(() => useAuthInterceptorStore.getState().forgetSession());
    preInert.remove();
    preHidden.remove();
    act(() => useSessionStore.getState().resetForTests());
  });

  it("renders nothing and makes nothing inert while closed", () => {
    const { container } = renderApp();
    expect(screen.queryByTestId("auth-lock-surface")).toBeNull();
    expect(document.querySelectorAll("[inert]")).toHaveLength(1); // only the pre-existing one
    expect(container.hasAttribute("aria-hidden")).toBe(false);
  });

  it("says in words why a sign-in without a network was refused", () => {
    renderApp();
    openLock();
    act(() =>
      useSessionStore.setState({
        error: "OFFLINE_PERIOD_ENDED: texte du moteur",
        errorCode: "OFFLINE_PERIOD_ENDED",
      }),
    );
    expect(screen.getByText("login.offline.periodEnded.title")).toBeInTheDocument();
    expect(screen.getByText("login.offline.periodEnded.message")).toBeInTheDocument();
    expect(screen.queryByText(/texte du moteur/)).not.toBeInTheDocument();
  });

  it("makes every other body child inert and hidden, including portals added later", () => {
    const { container } = renderApp();
    openLock();
    const lock = surface();
    expect(lock.parentElement).toBe(document.body);
    expect(lock.hasAttribute("inert")).toBe(false);
    expect(lock.hasAttribute("aria-hidden")).toBe(false);
    expect(container).toHaveAttribute("inert");
    expect(container).toHaveAttribute("aria-hidden", "true");
    expect(preHidden).toHaveAttribute("inert");

    const latePortal = document.createElement("div");
    document.body.append(latePortal);
    return waitFor(() => {
      expect(latePortal).toHaveAttribute("inert");
      expect(latePortal).toHaveAttribute("aria-hidden", "true");
    }).finally(() => latePortal.remove());
  });

  it("cycles Tab and Shift+Tab inside the overlay", async () => {
    renderApp();
    openLock();
    const password = document.getElementById("auth-lock-password") as HTMLInputElement;
    await waitFor(() => expect(document.activeElement).toBe(password));
    const last = screen.getByText("interceptor.actions.backToApp").closest("a") as HTMLElement;

    last.focus();
    const forward = fireEvent.keyDown(last, { key: "Tab" });
    expect(forward).toBe(false); // preventDefault was called
    expect(document.activeElement).toBe(password);

    const backward = fireEvent.keyDown(password, { key: "Tab", shiftKey: true });
    expect(backward).toBe(false);
    expect(document.activeElement).toBe(last);
  });

  it("pulls focus that lands outside back into the overlay", async () => {
    renderApp();
    openLock();
    const password = document.getElementById("auth-lock-password") as HTMLInputElement;
    await waitFor(() => expect(document.activeElement).toBe(password));
    act(() => screen.getByText("app button").focus());
    expect(surface().contains(document.activeElement)).toBe(true);
  });

  it("keeps Escape typed in the overlay from a document listener registered before it opened", async () => {
    const seen: string[] = [];
    const onDocCapture = (e: KeyboardEvent) => seen.push(e.key);
    document.addEventListener("keydown", onDocCapture, true);
    try {
      renderApp();
      openLock();
      const password = document.getElementById("auth-lock-password") as HTMLInputElement;
      await waitFor(() => expect(document.activeElement).toBe(password));
      expect(fireEvent.keyDown(password, { key: "Escape" })).toBe(true);
      expect(seen).toEqual([]);
    } finally {
      document.removeEventListener("keydown", onDocCapture, true);
    }
  });

  it("keeps Escape from the app when focus fell to <body> (field disabled) and refocuses", async () => {
    const seen: string[] = [];
    const onDocCapture = (e: KeyboardEvent) => seen.push(e.key);
    document.addEventListener("keydown", onDocCapture, true);
    try {
      renderApp();
      openLock();
      const password = document.getElementById("auth-lock-password") as HTMLInputElement;
      await waitFor(() => expect(document.activeElement).toBe(password));
      // A disabled field loses focus to <body> without any focusin.
      password.blur();
      expect(document.activeElement).toBe(document.body);
      expect(fireEvent.keyDown(document.body, { key: "Escape" })).toBe(true);
      expect(seen).toEqual([]);
      expect(document.activeElement).toBe(surface());
    } finally {
      document.removeEventListener("keydown", onDocCapture, true);
    }
  });

  it("on close removes only its own attributes and gives focus back", async () => {
    const { container } = renderApp();
    const appButton = screen.getByText("app button");
    appButton.focus();
    openLock();
    await waitFor(() =>
      expect(document.activeElement).toBe(document.getElementById("auth-lock-password")),
    );

    act(() => useAuthInterceptorStore.getState().clear());

    expect(screen.queryByTestId("auth-lock-surface")).toBeNull();
    expect(container.hasAttribute("inert")).toBe(false);
    expect(container.hasAttribute("aria-hidden")).toBe(false);
    expect(preInert).toHaveAttribute("inert");
    expect(preInert.hasAttribute("aria-hidden")).toBe(false);
    expect(preHidden).toHaveAttribute("aria-hidden", "true");
    expect(preHidden.hasAttribute("inert")).toBe(false);
    expect(document.activeElement).toBe(appButton);
  });
});
