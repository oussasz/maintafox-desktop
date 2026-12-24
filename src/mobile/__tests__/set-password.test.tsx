// The technician chooses their own password on the phone (first sign-in with a temporary one, or
// after an administrator's reset), then stays connected until the server accepted it. The real app
// on an engine stubbed at the IPC boundary.

import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useAuthInterceptorStore } from "@/store/auth-interceptor-store";
import { useSessionStore } from "@/store/session-store";
import { mockInvoke } from "@/test/mocks/tauri";

import { MobileApp } from "../MobileApp";
import { CONFIRMATION_POLL_MS, CONFIRMATION_WINDOW_MS } from "../components/PasswordConfirmation";
import { resetBackStepsForTests } from "../lib/back-steps";
import { signedInAnswers } from "../preview/fake-engine";

import { type IpcHandlers, ipcAnswering, renderMobile } from "./helpers";

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async () => () => undefined),
}));

const GOOD = "Atelier-2026";
const TITLE = "Choisissez votre mot de passe";
const FINISHING = "Restez connecté, finalisation…";
const AGAIN = "Mot de passe pas encore confirmé";

/** The engine's state: what a test changes, the answers follow. */
let engine: {
  signedIn: boolean;
  locked: boolean;
  mustChange: boolean;
  expiresAt: string;
  reach: unknown;
  key: "accepted" | "waiting" | "missing";
  refusal: unknown;
};

const info = () => ({
  is_authenticated: engine.signedIn && !engine.locked,
  is_locked: engine.locked,
  user_id: engine.signedIn ? 12 : null,
  username: engine.signedIn ? "k.benali" : null,
  display_name: engine.signedIn ? "Karim Benali" : null,
  is_admin: false,
  force_password_change: engine.mustChange,
  expires_at: engine.signedIn ? engine.expiresAt : null,
  last_activity_at: null,
});

function handlers(): IpcHandlers {
  return {
    ...(signedInAnswers() as IpcHandlers),
    get_session_info: info,
    get_password_requirements: () => ({
      min_length: 10,
      require_uppercase: true,
      require_lowercase: true,
      require_digit: true,
      require_special: true,
    }),
    check_password_change_connection: () => engine.reach,
    force_change_password: () => {
      if (engine.refusal) throw engine.refusal;
      engine.mustChange = false;
      engine.key = "waiting";
      return { session_info: info() };
    },
    get_own_key_state: () => engine.key,
    logout: () => {
      engine.signedIn = false;
      return null;
    },
    login: () => {
      engine.signedIn = true;
      engine.expiresAt = new Date(Date.now() + 9 * 3_600_000).toISOString();
      return { session_info: info() };
    },
  };
}

const refusal = (code: string) => ({
  code: "VALIDATION_FAILED",
  message: code,
  details: [{ code, message: `${code}: phrase technique`, params: {} }],
});
const calls = (command: string) => mockInvoke.mock.calls.filter(([cmd]) => cmd === command);
const pass = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

async function openChange(language: "fr" | "ar" = "fr") {
  engine.mustChange = true;
  renderMobile(<MobileApp />, language);
  if (language === "fr") {
    await screen.findByRole("heading", { name: TITLE });
    await screen.findByRole("list", { name: "Règles du mot de passe" });
  }
}

function fill(password: string, repeated = password) {
  fireEvent.change(screen.getByLabelText("Nouveau mot de passe"), { target: { value: password } });
  fireEvent.change(screen.getByLabelText("Répétez le mot de passe"), {
    target: { value: repeated },
  });
  fireEvent.click(screen.getByRole("button", { name: "Enregistrer" }));
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  resetBackStepsForTests();
  useSessionStore.getState().resetForTests();
  useAuthInterceptorStore.getState().forgetSession();
  engine = {
    signedIn: true,
    locked: false,
    mustChange: false,
    expiresAt: new Date(Date.now() + 8 * 3_600_000).toISOString(),
    reach: { state: "reachable" },
    key: "accepted",
    refusal: null,
  };
  mockInvoke.mockReset();
  mockInvoke.mockImplementation(ipcAnswering(handlers()));
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  resetBackStepsForTests();
});

describe("choosing the password on the phone", () => {
  it("checks the connection, changes the password, then opens the work orders", async () => {
    await openChange();
    fill(GOOD);
    await screen.findByText(FINISHING);
    expect(screen.queryByRole("heading", { name: TITLE })).toBeNull();
    expect(calls("force_change_password")).toEqual([
      ["force_change_password", { payload: { new_password: GOOD } }],
    ]);
    const order = mockInvoke.mock.calls.map(([cmd]) => cmd);
    expect(order.indexOf("check_password_change_connection")).toBeLessThan(
      order.indexOf("force_change_password"),
    );
  });

  it.each([
    ["trop court", "Ab-1"],
    ["sans majuscule", "atelier-2026"],
    ["sans minuscule", "ATELIER-2026"],
    ["sans chiffre", "Atelier-nord"],
    ["sans caractère spécial", "Atelier20261"],
  ])("refuses a weak password (%s) without asking the engine", async (_, weak) => {
    await openChange();
    fill(weak);
    expect(await screen.findByRole("alert")).toHaveTextContent("ne respecte pas toutes les règles");
    expect(calls("check_password_change_connection")).toHaveLength(0);
    expect(calls("force_change_password")).toHaveLength(0);
  });

  it("refuses two different passwords", async () => {
    await openChange();
    fill(GOOD, `${GOOD}x`);
    expect(await screen.findByRole("alert")).toHaveTextContent("ne sont pas identiques");
    expect(calls("force_change_password")).toHaveLength(0);
  });

  it.each([
    [{ state: "offline" }, "Vérifiez la connexion du téléphone"],
    [{ state: "server_error" }, "Réessayez dans quelques minutes"],
    [{ state: "blocked", reason: "not_licensed" }, "La licence n'autorise pas"],
    [{ state: "blocked", reason: "phone_locked" }, "La synchronisation est arrêtée"],
  ])("changes nothing while the server cannot take it: %o", async (reach, text) => {
    engine.reach = reach;
    await openChange();
    fill(GOOD);
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Mot de passe non changé");
    expect(alert).toHaveTextContent(text);
    expect(calls("force_change_password")).toHaveLength(0);
    // The connection is back: the same button goes through, with what was typed.
    engine.reach = { state: "reachable" };
    fireEvent.click(screen.getByRole("button", { name: "Enregistrer" }));
    await screen.findByText(FINISHING);
  });

  it.each([
    ["GATE_AUTH_PASSWORD_UNCHANGED", "le même que votre mot de passe actuel"],
    ["GATE_PASSWORD_MIN_LENGTH", "ne respecte pas toutes les règles"],
    ["GATE_AUTH_PASSWORD_CHANGE_SIGN_IN_AGAIN", "reconnectez-vous avec votre mot de passe actuel"],
  ])("says the engine's refusal %s in plain words", async (code, text) => {
    engine.refusal = refusal(code);
    await openChange();
    fill(GOOD);
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(text);
    expect(alert).not.toHaveTextContent("GATE_");
    expect(screen.getByRole("heading", { name: TITLE })).toBeInTheDocument();
  });

  it("says that nothing was changed before it opens the app, when no change is asked any more", async () => {
    await openChange();
    engine.refusal = refusal("GATE_AUTH_PASSWORD_CHANGE_NOT_REQUIRED");
    engine.mustChange = false;
    fill(GOOD);
    await screen.findByRole("heading", { name: "Mot de passe non changé" });
    expect(screen.getByText(/Continuez avec votre mot de passe actuel/)).toBeInTheDocument();
    // The activity report brings the session back meanwhile: the sentence stays until it is read.
    act(() => useSessionStore.getState().applySessionInfo(info() as never));
    expect(screen.getByRole("heading", { name: "Mot de passe non changé" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Contrôle des courroies/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Continuer" }));
    await screen.findByRole("button", { name: /Contrôle des courroies/ });
  });

  it("can be left by signing out", async () => {
    await openChange();
    fireEvent.click(screen.getByRole("button", { name: "Se déconnecter" }));
    await screen.findByRole("button", { name: "Se connecter" });
  });

  it("comes back after an administrator's reset, on a phone already in use", async () => {
    renderMobile(<MobileApp />, "fr");
    await screen.findByRole("button", { name: /Contrôle des courroies/ });
    expect(screen.queryByText(FINISHING)).toBeNull();
    // The reset ended the session; the technician signs in with the temporary password.
    engine.mustChange = true;
    act(() => useSessionStore.getState().applySessionInfo(info() as never));
    await screen.findByRole("heading", { name: TITLE });
    await screen.findByRole("list", { name: "Règles du mot de passe" });
    fill(GOOD);
    // Confirmed before the reset is not confirmed now.
    await screen.findByText(FINISHING);
  });

  it("shows in Arabic", async () => {
    await openChange("ar");
    await screen.findByRole("heading", { name: "اختر كلمة المرور" });
  });
});

describe("until the server confirmed the password", () => {
  async function openUnconfirmed() {
    engine.key = "waiting";
    renderMobile(<MobileApp />, "fr");
    await screen.findByText(FINISHING);
  }

  it("says so, stops when it is confirmed, and asks no more", async () => {
    await openUnconfirmed();
    engine.key = "accepted";
    await pass(CONFIRMATION_POLL_MS);
    expect(screen.queryByText(FINISHING)).toBeNull();
    const asked = calls("get_own_key_state").length;
    await pass(5 * CONFIRMATION_POLL_MS);
    expect(calls("get_own_key_state")).toHaveLength(asked);
  });

  it("warns before a sign-out, in the settings", async () => {
    await openUnconfirmed();
    fireEvent.click(screen.getByRole("button", { name: "Réglages" }));
    fireEvent.click(screen.getByRole("button", { name: "Se déconnecter" }));
    const sheet = within(await screen.findByRole("dialog"));
    expect(sheet.getByText(/n'est pas encore confirmé : attendez un instant/)).toBeInTheDocument();
  });

  it("warns before a sign-out, on the lock screen", async () => {
    await openUnconfirmed();
    engine.locked = true;
    act(() => useSessionStore.getState().applySessionInfo(info() as never));
    const lock = within(await screen.findByRole("dialog", { name: /Session verrouillée/ }));
    fireEvent.click(lock.getByRole("button", { name: "Se déconnecter" }));
    await waitFor(() =>
      expect(lock.getByRole("alert")).toHaveTextContent("n'est pas encore confirmé"),
    );
  });

  it("no longer warns on the lock screen once signing in again is what is asked", async () => {
    await openUnconfirmed();
    engine.locked = true;
    act(() => useSessionStore.getState().applySessionInfo(info() as never));
    const lock = within(await screen.findByRole("dialog", { name: /Session verrouillée/ }));
    await pass(CONFIRMATION_WINDOW_MS + CONFIRMATION_POLL_MS);
    fireEvent.click(lock.getByRole("button", { name: "Se déconnecter" }));
    await pass(1_000);
    expect(lock.getByRole("alert")).toBeInTheDocument();
    expect(lock.queryByText(/n'est pas encore confirmé/)).toBeNull();
  });

  it("asks to sign in again when it does not come, and starts afresh after that", async () => {
    await openUnconfirmed();
    await pass(CONFIRMATION_WINDOW_MS + CONFIRMATION_POLL_MS);
    expect(screen.getByText(AGAIN)).toBeInTheDocument();
    // The sign-out is then what is asked: no warning against it.
    fireEvent.click(screen.getByRole("button", { name: "Réglages" }));
    fireEvent.click(screen.getByRole("button", { name: "Se déconnecter" }));
    const sheet = within(await screen.findByRole("dialog"));
    expect(sheet.queryByText(/n'est pas encore confirmé/)).toBeNull();
    fireEvent.click(sheet.getByRole("button", { name: "Se déconnecter" }));
    fireEvent.change(await screen.findByLabelText("Nom d'utilisateur"), {
      target: { value: "k.benali" },
    });
    fireEvent.change(screen.getByLabelText("Mot de passe"), { target: { value: GOOD } });
    fireEvent.click(screen.getByRole("button", { name: "Se connecter" }));
    await screen.findByText(FINISHING);
  });

  it("asks to sign in again at once when this phone holds no key", async () => {
    engine.key = "missing";
    renderMobile(<MobileApp />, "fr");
    await screen.findByText(AGAIN);
  });

  it("does not ask while the session is locked", async () => {
    await openUnconfirmed();
    engine.locked = true;
    act(() => useSessionStore.getState().applySessionInfo(info() as never));
    await screen.findByRole("dialog", { name: /Session verrouillée/ });
    const asked = calls("get_own_key_state").length;
    await pass(5 * CONFIRMATION_POLL_MS);
    expect(calls("get_own_key_state")).toHaveLength(asked);
  });
});
