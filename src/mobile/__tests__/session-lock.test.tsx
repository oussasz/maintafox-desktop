// The idle lock on the phone: the engine's rule (no input for the policy's idle timeout), the
// PC's activity reports, and a lock screen that keeps what the technician was doing. Only the IPC
// boundary is stubbed, with an engine that locks and ends its session as the real one does.

import { listen } from "@tauri-apps/api/event";
import { cancel, checkPermissions, scan } from "@tauri-apps/plugin-barcode-scanner";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useAuthInterceptorStore } from "@/store/auth-interceptor-store";
import { useSessionStore } from "@/store/session-store";
import { mockInvoke } from "@/test/mocks/tauri";

import { MobileApp } from "../MobileApp";
import { isSignedIn } from "../hooks/use-session-phase";
import { resetBackStepsForTests } from "../lib/back-steps";
import { resetUnsentPhotosForTests } from "../lib/unsent-photos";
import { signedInAnswers } from "../preview/fake-engine";
import { PHONE_REMOVAL_STATUS_EVENT } from "../services/enrolment";

import { type IpcHandlers, ipcAnswering, renderMobile } from "./helpers";

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async () => () => undefined),
}));
vi.mock("@tauri-apps/plugin-barcode-scanner", () => ({
  Format: { QRCode: "QR_CODE" },
  cancel: vi.fn(async () => undefined),
  checkPermissions: vi.fn(async () => "granted"),
  requestPermissions: vi.fn(async () => "granted"),
  scan: vi.fn(() => new Promise(() => undefined)),
}));
vi.mock("../lib/photo", () => ({
  preparePhoto: vi.fn(async () => ({
    fileName: "photo-1.jpg",
    mimeType: "image/jpeg",
    blob: new Blob(["x"]),
    bytes: [255, 216, 255],
  })),
}));
// jsdom only dispatches untrusted events: those of these tests stand for the technician's.
vi.mock("@/lib/trusted-input", () => ({ isTrustedInput: () => true }));

const MINUTE = 60_000;
const IDLE_MINUTES = 30;
const HARD_EXPIRY_MS = 8 * 60 * MINUTE;
const PASSWORD = "bon-mot-de-passe";
const LOCK_TITLE = "Session verrouillée";

/** Read by the app without a session, or answered whatever its state. */
const WITHOUT_SESSION = new Set([
  "get_mobile_device_security",
  "get_last_startup_event",
  "health_check",
  "get_app_info",
  "get_product_license_onboarding_state",
  "get_activation_bootstrap_state",
  "get_phone_removal_status",
]);

let session: { lastActivity: number; expiresAt: number; locked: boolean } | null;
let wrongTriesLeft: number;

function openSession() {
  session = { lastActivity: Date.now(), expiresAt: Date.now() + HARD_EXPIRY_MS, locked: false };
}

/** As `SessionManager::session_info`: a locked session is not authenticated, and names its user. */
function info() {
  if (session) {
    session.locked ||= Date.now() > session.lastActivity + IDLE_MINUTES * MINUTE;
  }
  const expired = session !== null && Date.now() > session.expiresAt;
  return {
    is_authenticated: session !== null && !expired && !session.locked,
    is_locked: session?.locked ?? false,
    user_id: session ? 12 : null,
    username: session ? "k.benali" : null,
    display_name: session ? "Karim Benali" : null,
    is_admin: false,
    force_password_change: false,
    expires_at: session ? new Date(session.expiresAt).toISOString() : null,
    last_activity_at: session ? new Date(session.lastActivity).toISOString() : null,
    idle_timeout_minutes: session ? IDLE_MINUTES : null,
  };
}

/** The engine's refusal of a command that needs an open session. */
function requireSession() {
  const now = info();
  if (now.is_authenticated) return;
  const locked = now.is_locked && Date.now() <= (session?.expiresAt ?? 0);
  throw { code: locked ? "SESSION_LOCKED" : "AUTH_ERROR", message: "refused" };
}

function engine(): IpcHandlers {
  const answers = signedInAnswers() as IpcHandlers;
  const guarded = Object.fromEntries(
    Object.entries(answers).map(([command, answer]) => [
      command,
      (args?: Record<string, unknown>) => {
        if (!WITHOUT_SESSION.has(command)) requireSession();
        return answer(args);
      },
    ]),
  );
  return {
    ...guarded,
    get_session_info: info,
    login: (args) => {
      if ((args?.["payload"] as { password: string }).password !== PASSWORD) {
        throw { code: "AUTH_ERROR", message: "Identifiant ou mot de passe invalide." };
      }
      openSession();
      return { session_info: info() };
    },
    logout: () => {
      session = null;
      return null;
    },
    touch_session: () => {
      requireSession();
      if (session) session.lastActivity = Date.now();
      return info();
    },
    unlock_session: (args) => {
      if (session === null || Date.now() > session.expiresAt) {
        throw { code: "AUTH_ERROR", message: "Session expirée. Veuillez vous reconnecter." };
      }
      if ((args?.["payload"] as { password: string }).password !== PASSWORD) {
        wrongTriesLeft -= 1;
        if (wrongTriesLeft > 0) throw { code: "AUTH_ERROR", message: "Mot de passe incorrect." };
        session = null;
        throw { code: "ACCOUNT_LOCKED", message: "Account locked" };
      }
      session.locked = false;
      session.lastActivity = Date.now();
      return info();
    },
  };
}

const calls = (command: string) => mockInvoke.mock.calls.filter(([cmd]) => cmd === command);
const touch = () => fireEvent.pointerDown(document.body);
const pass = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

async function openApp() {
  const view = renderMobile(<MobileApp />, "fr");
  await screen.findByRole("button", { name: /Contrôle des courroies/ });
  return view;
}

const lockScreen = () => screen.findByRole("dialog", { name: new RegExp(LOCK_TITLE) });

async function idleUntilLocked() {
  await pass(IDLE_MINUTES * MINUTE + 2_000);
  return within(await lockScreen());
}

async function unlock(password = PASSWORD) {
  const lock = within(await lockScreen());
  fireEvent.change(lock.getByLabelText("Mot de passe"), { target: { value: password } });
  fireEvent.click(lock.getByRole("button", { name: "Déverrouiller" }));
}

const unlocked = () => waitFor(() => expect(screen.queryByText(LOCK_TITLE)).toBeNull());

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  resetBackStepsForTests();
  resetUnsentPhotosForTests();
  useSessionStore.getState().resetForTests();
  useAuthInterceptorStore.getState().forgetSession();
  openSession();
  wrongTriesLeft = 3;
  mockInvoke.mockReset();
  mockInvoke.mockImplementation(ipcAnswering(engine()));
  URL.createObjectURL = vi.fn(() => "blob:photo");
  URL.revokeObjectURL = vi.fn();
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  resetBackStepsForTests();
});

describe("a phone in use stays open", () => {
  it("reports real input at most once a minute, and passes the first deadline", async () => {
    await openApp();
    touch();
    touch();
    touch();
    await pass(0);
    expect(calls("touch_session")).toHaveLength(1);
    for (let minute = 0; minute < IDLE_MINUTES + 10; minute += 10) {
      await pass(10 * MINUTE);
      touch();
    }
    await pass(0);
    expect(calls("touch_session").length).toBeLessThanOrEqual(6);
    expect(screen.queryByText(LOCK_TITLE)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Actualiser" }));
    expect(await screen.findByRole("button", { name: /Contrôle des courroies/ })).toBeTruthy();
  });
});

describe("the lock screen", () => {
  it("covers the app after the idle timeout, and names the person", async () => {
    const { container } = await openApp();
    const lock = await idleUntilLocked();
    expect(lock.getByText("Karim Benali")).toBeTruthy();
    expect(container.hasAttribute("inert")).toBe(true);
    expect(container.getAttribute("aria-hidden")).toBe("true");
    // Nothing is polled behind it, and input there is not activity.
    touch();
    await pass(MINUTE);
    expect(calls("touch_session")).toHaveLength(0);
  });

  it("shows when the phone wakes up past the deadline", async () => {
    await openApp();
    // Asleep: the clock moves, the page's timers do not.
    vi.setSystemTime(Date.now() + 2 * IDLE_MINUTES * MINUTE);
    expect(screen.queryByText(LOCK_TITLE)).toBeNull();
    fireEvent(document, new Event("visibilitychange"));
    expect(await lockScreen()).toBeTruthy();
  });

  it("shows when an action is refused because the session is locked, and the action works after", async () => {
    await openApp();
    if (session) session.locked = true;
    fireEvent.click(screen.getByRole("button", { name: "Actualiser" }));
    await unlock();
    await unlocked();
    // The list that was refused is read again by itself.
    expect(await screen.findByRole("button", { name: /Contrôle des courroies/ })).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("keeps the open work order, the half-filled request and its photo", async () => {
    const { container } = await openApp();
    fireEvent.click(screen.getByRole("button", { name: /Contrôle des courroies/ }));
    await screen.findByText("Aucune photo");
    fireEvent.click(screen.getByRole("button", { name: "Signaler" }));
    fireEvent.change(await screen.findByLabelText("Objet"), { target: { value: "Fuite" } });
    const form = container.querySelector("form") as HTMLFormElement;
    fireEvent.change(within(form).getByTestId("photo-input"), {
      target: { files: [new File(["x"], "IMG.jpg", { type: "image/jpeg" })] },
    });
    await screen.findByRole("button", { name: "Retirer la photo 1" });

    await idleUntilLocked();
    await unlock();
    await unlocked();
    expect(container.hasAttribute("inert")).toBe(false);
    expect((screen.getByLabelText("Objet") as HTMLInputElement).value).toBe("Fuite");
    expect(screen.getByRole("button", { name: "Retirer la photo 1" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Mes OT" }));
    expect(screen.getByText("Aucune photo")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("says a wrong password, and stays", async () => {
    await openApp();
    await idleUntilLocked();
    await unlock("faux");
    const lock = within(await lockScreen());
    expect(await lock.findByText("Mot de passe incorrect")).toBeTruthy();
    expect((lock.getByLabelText("Mot de passe") as HTMLInputElement).value).toBe("");
    await unlock();
    await unlocked();
  });

  it("goes to sign-in with the reason when the account gets locked", async () => {
    wrongTriesLeft = 1;
    await openApp();
    await idleUntilLocked();
    await unlock("faux");
    expect(await screen.findByLabelText("Nom d'utilisateur")).toBeTruthy();
    expect(screen.getByText("Compte verrouillé")).toBeTruthy();
    expect(screen.queryByText(LOCK_TITLE)).toBeNull();
  });

  it("signs out, after saying what is lost", async () => {
    await openApp();
    const lock = await idleUntilLocked();
    // Enter in the password field is not a try with an empty field, nor while leaving.
    fireEvent.submit(lock.getByLabelText("Mot de passe"));
    fireEvent.change(lock.getByLabelText("Mot de passe"), { target: { value: PASSWORD } });
    fireEvent.click(lock.getByRole("button", { name: "Se déconnecter" }));
    fireEvent.submit(lock.getByLabelText("Mot de passe"));
    expect(calls("unlock_session")).toHaveLength(0);
    expect(lock.getByText("Une demande non encore envoyée sera perdue.")).toBeTruthy();
    fireEvent.click(lock.getByRole("button", { name: "Annuler" }));
    expect(lock.getByRole("button", { name: "Déverrouiller" })).toBeTruthy();
    expect(calls("logout")).toHaveLength(0);
    fireEvent.click(lock.getByRole("button", { name: "Se déconnecter" }));
    fireEvent.click(lock.getByRole("button", { name: "Se déconnecter" }));
    expect(await screen.findByLabelText("Nom d'utilisateur")).toBeTruthy();
    expect(calls("logout")).toHaveLength(1);
    expect(screen.queryByText(LOCK_TITLE)).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("is not passed with Android Back, and Back works again after the unlock", async () => {
    await openApp();
    fireEvent.click(screen.getByRole("button", { name: /Contrôle des courroies/ }));
    await screen.findByText("Aucune photo");
    await idleUntilLocked();
    for (let press = 0; press < 3; press += 1) {
      const popped = new Promise((resolve) =>
        window.addEventListener("popstate", resolve, { once: true }),
      );
      window.history.back();
      await act(async () => void (await popped));
    }
    expect(await lockScreen()).toBeTruthy();
    expect(screen.getByText("Aucune photo")).toBeTruthy();
    await unlock();
    await unlocked();
    window.history.back();
    await waitFor(() => expect(screen.queryByText("Aucune photo")).toBeNull());
  });

  it("closes the scanner's camera, which would hide it", async () => {
    await openApp();
    fireEvent.click(screen.getByRole("button", { name: "Scanner" }));
    const [button] = screen
      .getAllByRole("button", { name: /Scanner/ })
      .filter((b) => b.classList.contains("mf-btn"));
    fireEvent.click(button as HTMLElement);
    await waitFor(() => expect(scan).toHaveBeenCalled());
    expect(checkPermissions).toHaveBeenCalled();
    expect(cancel).not.toHaveBeenCalled();
    await idleUntilLocked();
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it("opens the app of a session found locked at the start", async () => {
    if (session) session.locked = true;
    renderMobile(<MobileApp />, "fr");
    await lockScreen();
    expect(calls("list_wo")).toHaveLength(0);
    await unlock();
    expect(await screen.findByRole("button", { name: /Contrôle des courroies/ })).toBeTruthy();
  });
});

describe("a session that ended", () => {
  const endedScreen = () => screen.findByRole("dialog", { name: /Session expirée/ });
  const back = () => waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

  async function signInAgain(password = PASSWORD) {
    const again = within(await endedScreen());
    fireEvent.change(again.getByLabelText("Mot de passe"), { target: { value: password } });
    fireEvent.click(again.getByRole("button", { name: "Se connecter" }));
    return again;
  }

  async function halfFilledRequest() {
    fireEvent.click(screen.getByRole("button", { name: "Signaler" }));
    fireEvent.change(await screen.findByLabelText("Objet"), { target: { value: "Fuite" } });
  }

  it("asks the same person to sign in again, and keeps their half-filled request", async () => {
    const { container } = await openApp();
    await halfFilledRequest();
    session = null;
    touch();
    const again = await signInAgain("faux");
    expect(container.hasAttribute("inert")).toBe(true);
    expect(again.getByText("Karim Benali")).toBeTruthy();
    expect(await again.findByText("Nom d'utilisateur ou mot de passe incorrect.")).toBeTruthy();
    expect(calls("login")[0]?.[1]).toEqual({ payload: { username: "k.benali", password: "faux" } });
    await signInAgain();
    await back();
    expect(calls("unlock_session")).toHaveLength(0);
    expect(container.hasAttribute("inert")).toBe(false);
    expect((screen.getByLabelText("Objet") as HTMLInputElement).value).toBe("Fuite");
  });

  it("does the same from the lock screen once it can no longer be unlocked", async () => {
    await openApp();
    await halfFilledRequest();
    await idleUntilLocked();
    vi.setSystemTime(Date.now() + HARD_EXPIRY_MS);
    fireEvent(document, new Event("visibilitychange"));
    await signInAgain();
    await back();
    expect((screen.getByLabelText("Objet") as HTMLInputElement).value).toBe("Fuite");
  });

  it("reads again what was refused when it ended", async () => {
    await openApp();
    session = null;
    fireEvent.click(screen.getByRole("button", { name: "Actualiser" }));
    await signInAgain();
    await back();
    expect(await screen.findByRole("button", { name: /Contrôle des courroies/ })).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("keeps nothing for the next person after a sign-out", async () => {
    await openApp();
    await halfFilledRequest();
    session = null;
    touch();
    const again = within(await endedScreen());
    fireEvent.click(again.getByRole("button", { name: "Se déconnecter" }));
    fireEvent.click(again.getByRole("button", { name: "Se déconnecter" }));
    fireEvent.change(await screen.findByLabelText("Nom d'utilisateur"), {
      target: { value: "k.benali" },
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.change(screen.getByLabelText("Mot de passe"), { target: { value: PASSWORD } });
    fireEvent.click(screen.getByRole("button", { name: "Se connecter" }));
    await screen.findByRole("button", { name: /Contrôle des courroies/ });
    fireEvent.click(screen.getByRole("button", { name: "Signaler" }));
    expect((screen.getByLabelText("Objet") as HTMLInputElement).value).toBe("");
  });

  it("closes everything when too many wrong passwords lock the account at the unlock", async () => {
    wrongTriesLeft = 1;
    await openApp();
    await halfFilledRequest();
    await idleUntilLocked();
    await unlock("faux");
    expect(await screen.findByLabelText("Nom d'utilisateur")).toBeTruthy();
    expect(screen.queryByLabelText("Objet")).toBeNull();
  });

  it("is no one's once the phone was erased, each time: the next person gets the plain sign-in", async () => {
    await openApp();
    const emit = async (phase: string) => {
      const next = {
        phase,
        kind: "removed",
        uploaded_count: 0,
        uploaded_by_kind: {},
        dropped_count: 0,
        dropped_by_kind: {},
        last_error: null,
        wipe_confirmed: null,
      };
      await act(async () => {
        for (const [event, handler] of vi.mocked(listen).mock.calls) {
          if (event === PHONE_REMOVAL_STATUS_EVENT) handler({ event, id: 1, payload: next });
        }
      });
    };
    for (let erase = 0; erase < 2; erase += 1) {
      session = null;
      await emit("erasing");
      await emit("done");
      const username = await screen.findByLabelText("Nom d'utilisateur");
      expect(screen.queryByText("Karim Benali")).toBeNull();
      expect(screen.queryByRole("dialog")).toBeNull();
      // Used again in the same run, then erased again.
      fireEvent.change(username, { target: { value: "k.benali" } });
      fireEvent.change(screen.getByLabelText("Mot de passe"), { target: { value: PASSWORD } });
      fireEvent.click(screen.getByRole("button", { name: "Se connecter" }));
      await screen.findByRole("button", { name: /Contrôle des courroies/ });
    }
  });

  it("is no longer theirs to save photos in, although the engine still reports the lock", async () => {
    await openApp();
    await idleUntilLocked();
    expect(isSignedIn(12)).toBe(true);
    vi.setSystemTime(Date.now() + HARD_EXPIRY_MS);
    expect(isSignedIn(12)).toBe(false);
  });
});
