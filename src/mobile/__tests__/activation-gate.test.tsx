import { act, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { mockInvoke } from "@/test/mocks/tauri";

import { resetBackStepsForTests } from "../lib/back-steps";
import { SLOW_HINT_MS, UI_DEADLINE_MS } from "../lib/ui-deadline";
import { ActivationGate, LICENCE_RECHECK_MS } from "../screens/ActivationGate";

import { type IpcHandlers, ipcAnswering, renderMobile, sentence } from "./helpers";

// The camera plugin is the only thing replaced besides the IPC boundary.
const scanner = vi.hoisted(() => ({
  checkPermissions: vi.fn(),
  requestPermissions: vi.fn(),
  scan: vi.fn(),
  cancel: vi.fn(),
}));
vi.mock("@tauri-apps/plugin-barcode-scanner", () => ({
  Format: { QRCode: "QR_CODE" },
  ...scanner,
}));

const NOT_ACTIVATED = {
  complete: false,
  status: "uninitialized",
  pending_online_validation: false,
};

const ACTIVATED = {
  complete: true,
  status: "active",
  pending_online_validation: false,
  tenant_id: "tnt-1",
};

const REDEEMED = {
  tenant_id: "tnt-1",
  company_display_name: "Usine Blida",
  person_sync_id: "person-1",
  person_label: "Karim Benali",
  site_sync_id: "site-1",
  site_label: "Atelier Nord",
  enrolled_at: "2026-10-29T10:00:00Z",
};

/** The QR text exactly as scanned: the screen must pass it on untouched. */
const SCANNED = "  maintafox-enrol:1?s=https%3A%2F%2Fmfx.example&t=AbC-123_xyz \n";

/** An engine call that never answers (a panic in the engine, a lost IPC answer). */
const never = () => new Promise<never>(() => undefined);

/** An engine refusal as the app serialises it: the stable rule code is in `details`. */
function refusal(code: string, params: Record<string, string> = {}) {
  return {
    code: "VALIDATION_FAILED",
    message: `${code}: technical text`,
    details: [{ code, message: "technical text", params }],
  };
}

function renderGate(handlers: IpcHandlers) {
  mockInvoke.mockImplementation(
    ipcAnswering({ get_product_license_onboarding_state: () => NOT_ACTIVATED, ...handlers }),
  );
  return renderMobile(
    <ActivationGate>
      <p>FLOW</p>
    </ActivationGate>,
  );
}

async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

async function openCodeEntry() {
  await advance(0);
  fireEvent.click(screen.getByRole("button", { name: "Saisir le code" }));
}

async function typeCode(value: string) {
  fireEvent.change(screen.getByLabelText("Code d'activation"), { target: { value } });
  await advance(0);
}

async function submitCode(value = "K7M2-93QA") {
  await typeCode(value);
  fireEvent.click(screen.getByRole("button", { name: "Activer le téléphone" }));
  await advance(0);
}

function redeemCalls() {
  return mockInvoke.mock.calls.filter(([cmd]) => cmd === "redeem_mobile_enrolment");
}

describe("phone enrolment screen", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mockInvoke.mockReset();
    scanner.checkPermissions.mockReset();
    scanner.requestPermissions.mockReset();
    scanner.scan.mockReset();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("offers the QR code first and the typed code second, and no licence key", async () => {
    renderGate({});
    await advance(0);
    expect(screen.getByRole("button", { name: "Scanner le QR code" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Saisir le code" })).toBeEnabled();
    expect(screen.queryByLabelText("Clé de licence")).toBeNull();
    expect(screen.queryByText(/clé de licence/i)).toBeNull();
  });

  it("a scanned QR code is sent untouched, then shows who the phone is for and where", async () => {
    let activated = false;
    renderGate({
      get_product_license_onboarding_state: () => (activated ? ACTIVATED : NOT_ACTIVATED),
      get_activation_bootstrap_state: () => ({
        tenant_id: "tnt-1",
        has_tenant_admin: true,
        plant_join: "sign_in",
      }),
      redeem_mobile_enrolment: () => {
        activated = true;
        return REDEEMED;
      },
    });
    scanner.checkPermissions.mockResolvedValue("granted");
    scanner.scan.mockResolvedValue({ content: SCANNED, format: "QR_CODE" });

    await advance(0);
    fireEvent.click(screen.getByRole("button", { name: "Scanner le QR code" }));
    await advance(0);

    expect(scanner.scan).toHaveBeenCalledWith({ formats: ["QR_CODE"], windowed: true });
    expect(redeemCalls()).toEqual([
      ["redeem_mobile_enrolment", { input: { qr_payload: SCANNED } }],
    ]);
    expect(
      screen.getByText(sentence("Téléphone attribué à Karim Benali — Atelier Nord")),
    ).toBeInTheDocument();
    expect(screen.queryByText("FLOW")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Continuer" }));
    await advance(0);
    expect(screen.getByText("FLOW")).toBeInTheDocument();
  });

  it("a cancelled scan returns to the choice with no error and no enrolment", async () => {
    renderGate({});
    scanner.checkPermissions.mockResolvedValue("granted");
    scanner.scan.mockRejectedValue(new Error("cancelled"));

    await advance(0);
    fireEvent.click(screen.getByRole("button", { name: "Scanner le QR code" }));
    await advance(0);

    expect(screen.getByRole("button", { name: "Scanner le QR code" })).toBeEnabled();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByText(/n'a pas abouti/)).toBeNull();
    expect(redeemCalls()).toEqual([]);
  });

  it("a scan that fails says so and offers the code", async () => {
    renderGate({});
    scanner.checkPermissions.mockResolvedValue("granted");
    scanner.scan.mockRejectedValue(new Error("camera unavailable"));

    await advance(0);
    fireEvent.click(screen.getByRole("button", { name: "Scanner le QR code" }));
    await advance(0);

    expect(
      screen.getByText("Le scan n'a pas abouti. Réessayez ou saisissez le code."),
    ).toBeVisible();
    expect(screen.getByRole("button", { name: "Saisir le code" })).toBeEnabled();
  });

  it("explains the camera in French before asking, and a refusal falls back to the code", async () => {
    renderGate({});
    scanner.checkPermissions.mockResolvedValue("prompt");
    scanner.requestPermissions.mockResolvedValue("denied");

    await advance(0);
    fireEvent.click(screen.getByRole("button", { name: "Scanner le QR code" }));
    await advance(0);
    expect(
      screen.getByText(/utilise l'appareil photo uniquement pour lire le QR code/),
    ).toBeInTheDocument();
    expect(scanner.requestPermissions).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Autoriser l'appareil photo" }));
    await advance(0);

    expect(scanner.scan).not.toHaveBeenCalled();
    expect(screen.getByText(/L'appareil photo n'est pas autorisé/)).toBeInTheDocument();
    expect(screen.getByLabelText("Code d'activation")).toBeInTheDocument();
  });

  it("first run: after the camera is allowed, a server refusal shows its banner", async () => {
    renderGate({
      redeem_mobile_enrolment: () => {
        throw refusal("ENROLMENT_RATE_LIMITED");
      },
    });
    scanner.checkPermissions.mockResolvedValue("prompt");
    scanner.requestPermissions.mockResolvedValue("granted");
    scanner.scan.mockResolvedValue({ content: SCANNED, format: "QR_CODE" });

    await advance(0);
    fireEvent.click(screen.getByRole("button", { name: "Scanner le QR code" }));
    await advance(0);
    fireEvent.click(screen.getByRole("button", { name: "Autoriser l'appareil photo" }));
    await advance(0);

    expect(redeemCalls()).toEqual([
      ["redeem_mobile_enrolment", { input: { qr_payload: SCANNED } }],
    ]);
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Trop de tentatives. Patientez quelques minutes, puis réessayez.",
    );
    expect(screen.getByRole("button", { name: "Scanner le QR code" })).toBeEnabled();
  });

  it("a second tap on 'Autoriser' while the permission is asked does not ask twice", async () => {
    renderGate({});
    scanner.checkPermissions.mockResolvedValue("prompt");
    scanner.requestPermissions.mockImplementation(never);

    await advance(0);
    fireEvent.click(screen.getByRole("button", { name: "Scanner le QR code" }));
    await advance(0);
    const allow = screen.getByRole("button", { name: "Autoriser l'appareil photo" });
    fireEvent.click(allow);
    await advance(0);

    expect(allow).toBeDisabled();
    fireEvent.click(allow);
    await advance(0);
    expect(scanner.requestPermissions).toHaveBeenCalledTimes(1);
  });

  it("a camera already refused goes straight to the code", async () => {
    renderGate({});
    scanner.checkPermissions.mockResolvedValue("denied");

    await advance(0);
    fireEvent.click(screen.getByRole("button", { name: "Scanner le QR code" }));
    await advance(0);

    expect(scanner.requestPermissions).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Code d'activation")).toBeInTheDocument();
  });

  it("the typed code is upper-cased, grouped XXXX-XXXX and tolerant of spaces and dashes", async () => {
    renderGate({ redeem_mobile_enrolment: () => REDEEMED });
    await openCodeEntry();
    const field = screen.getByLabelText("Code d'activation") as HTMLInputElement;
    const submit = screen.getByRole("button", { name: "Activer le téléphone" });

    await typeCode("k7m2");
    expect(field.value).toBe("K7M2");
    expect(submit).toBeDisabled();

    await typeCode("k7m2 93q");
    expect(field.value).toBe("K7M2-93Q");
    expect(submit).toBeDisabled();

    await typeCode(" k7m2-93qa-zzzz ");
    expect(field.value).toBe("K7M2-93QA");
    expect(submit).toBeEnabled();

    fireEvent.click(submit);
    await advance(0);
    expect(redeemCalls()).toEqual([["redeem_mobile_enrolment", { input: { code: "K7M2-93QA" } }]]);
    expect(
      screen.getByText(sentence("Téléphone attribué à Karim Benali — Atelier Nord")),
    ).toBeInTheDocument();
  });

  it.each([
    [
      "ENROLMENT_CODE_INVALID",
      "Code invalide ou expiré. Demandez un nouveau QR code à votre administrateur.",
    ],
    [
      "ENROLMENT_INVALID",
      "Code invalide ou expiré. Demandez un nouveau QR code à votre administrateur.",
    ],
    ["ENROLMENT_QR_OTHER_SERVER", "Ce QR code ne vient pas de votre serveur Maintafox."],
    [
      "ENROLMENT_WIPE_PENDING",
      "Ce téléphone doit d'abord terminer son effacement (envoi des travaux en attente, puis effacement). Gardez la connexion, puis réessayez.",
    ],
    ["ENROLMENT_RATE_LIMITED", "Trop de tentatives. Patientez quelques minutes, puis réessayez."],
    ["ENROLMENT_NO_FREE_SLOT", /Tous les téléphones autorisés par la licence/],
    ["ENROLMENT_OFFLINE", /Vérifiez la connexion du téléphone/],
  ])("a refused enrolment (%s) is explained in French", async (code, text) => {
    renderGate({
      redeem_mobile_enrolment: () => {
        throw refusal(code);
      },
    });
    await openCodeEntry();
    await submitCode();
    expect(screen.getByRole("alert")).toHaveTextContent(text);
    expect(screen.queryByText("FLOW")).toBeNull();
  });

  it("a phone whose earlier answer was lost moves on when the server says it is activated", async () => {
    let calls = 0;
    renderGate({
      get_product_license_onboarding_state: () => (calls > 0 ? ACTIVATED : NOT_ACTIVATED),
      get_activation_bootstrap_state: () => ({
        tenant_id: "tnt-1",
        has_tenant_admin: true,
        plant_join: "sign_in",
      }),
      redeem_mobile_enrolment: () => {
        calls += 1;
        throw refusal("ENROLMENT_ALREADY_ACTIVATED");
      },
    });
    await openCodeEntry();
    await submitCode();
    expect(screen.getByText("FLOW")).toBeInTheDocument();
  });
});

describe("the open camera on the join screen", () => {
  const seeThrough = () => document.documentElement.classList.contains("mf-camera-open");
  const closeButton = () => screen.queryByRole("button", { name: "Fermer et saisir le code" });

  beforeEach(() => {
    vi.useFakeTimers();
    resetBackStepsForTests();
    scanner.checkPermissions.mockReset().mockResolvedValue("granted");
    scanner.requestPermissions.mockReset();
    // As the plugin does: the scan stays pending until it is cancelled, which rejects it.
    let stop: (reason: Error) => void = () => undefined;
    scanner.scan
      .mockReset()
      .mockImplementation(
        () => new Promise((_, reject: (reason: Error) => void) => (stop = reject)),
      );
    scanner.cancel.mockReset().mockImplementation(async () => stop(new Error("cancelled")));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  async function openCamera() {
    renderGate({});
    await advance(0);
    fireEvent.click(screen.getByRole("button", { name: "Scanner le QR code" }));
    await advance(0);
    expect(seeThrough()).toBe(true);
  }

  it("has a button that closes it and goes to the typed code, with no error", async () => {
    await openCamera();
    fireEvent.click(screen.getByRole("button", { name: "Fermer et saisir le code" }));
    await advance(0);

    expect(scanner.cancel).toHaveBeenCalledTimes(1);
    expect(screen.getByLabelText("Code d'activation")).toBeTruthy();
    expect(seeThrough()).toBe(false);
    expect(
      screen.queryByText("Le scan n'a pas abouti. Réessayez ou saisissez le code."),
    ).toBeNull();
  });

  it("is closed by Android Back, which returns to the choice", async () => {
    await openCamera();
    await act(async () => {
      window.dispatchEvent(new PopStateEvent("popstate"));
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(scanner.cancel).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Saisir le code" })).toBeTruthy();
    expect(closeButton()).toBeNull();
    expect(seeThrough()).toBe(false);
  });

  it("is closed when the app is left, so coming back never finds it open", async () => {
    await openCamera();
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    fireEvent(document, new Event("visibilitychange"));
    await advance(0);

    expect(scanner.cancel).toHaveBeenCalledTimes(1);
    expect(closeButton()).toBeNull();
    expect(seeThrough()).toBe(false);
  });

  it("stays open while the app is in front", async () => {
    await openCamera();
    fireEvent(document, new Event("visibilitychange"));
    await advance(0);

    expect(scanner.cancel).not.toHaveBeenCalled();
    expect(closeButton()).not.toBeNull();
  });
});

describe("activation gate never waits forever", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mockInvoke.mockReset();
    scanner.checkPermissions.mockReset();
    scanner.requestPermissions.mockReset();
    scanner.scan.mockReset();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("an enrolment with no answer ends on 'Serveur injoignable' with a retry of the same code", async () => {
    renderGate({ redeem_mobile_enrolment: never });
    await openCodeEntry();
    await submitCode();
    expect(screen.getByRole("button", { name: "Activation du téléphone…" })).toBeDisabled();

    await advance(SLOW_HINT_MS);
    expect(screen.getByText("Le serveur met du temps à répondre…")).toBeInTheDocument();

    await advance(UI_DEADLINE_MS - SLOW_HINT_MS);
    expect(screen.getByText("Serveur injoignable")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Activation du téléphone…" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Réessayer" }));
    await advance(0);
    expect(redeemCalls()).toEqual([
      ["redeem_mobile_enrolment", { input: { code: "K7M2-93QA" } }],
      ["redeem_mobile_enrolment", { input: { code: "K7M2-93QA" } }],
    ]);
  });

  it("first run: after the camera is allowed, an enrolment with no answer ends on 'Serveur injoignable'", async () => {
    renderGate({ redeem_mobile_enrolment: never });
    scanner.checkPermissions.mockResolvedValue("prompt");
    scanner.requestPermissions.mockResolvedValue("granted");
    scanner.scan.mockResolvedValue({ content: SCANNED, format: "QR_CODE" });

    await advance(0);
    fireEvent.click(screen.getByRole("button", { name: "Scanner le QR code" }));
    await advance(0);
    fireEvent.click(screen.getByRole("button", { name: "Autoriser l'appareil photo" }));
    await advance(0);
    expect(screen.getByText("Activation du téléphone…")).toBeInTheDocument();

    await advance(SLOW_HINT_MS);
    expect(screen.getByText("Le serveur met du temps à répondre…")).toBeInTheDocument();

    await advance(UI_DEADLINE_MS - SLOW_HINT_MS);
    expect(screen.getByText("Serveur injoignable")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Réessayer" })).toBeInTheDocument();
  });

  it("a first state check with no answer ends on an error with a retry", async () => {
    renderGate({ get_product_license_onboarding_state: never });
    await advance(0);
    expect(screen.getByText("Vérification de l'activation…")).toBeInTheDocument();

    await advance(UI_DEADLINE_MS);
    expect(screen.getByText("Serveur injoignable")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Réessayer" })).toBeInTheDocument();
    expect(screen.queryByText("FLOW")).toBeNull();
  });

  it("an engine refusal still shows at once", async () => {
    renderGate({
      redeem_mobile_enrolment: () => {
        throw refusal("ENROLMENT_OFFLINE");
      },
    });
    await openCodeEntry();
    await submitCode();
    expect(screen.getByText("Serveur injoignable")).toBeInTheDocument();
  });
});

describe("a licence not checked for longer than the offline grace", () => {
  /** What the engine answers past the grace (`onboarding_state_from_record`). */
  const GRACE_EXPIRED = {
    complete: true,
    status: "denied_offline_grace_expired",
    pending_online_validation: true,
    deny_reason_code: "offline_grace_expired",
    deny_message: "No contact with the licence server since 2026-12-18T08:00:00Z.",
    tenant_id: "tnt-1",
  };
  const SIGN_IN = { tenant_id: "tnt-1", has_tenant_admin: true, plant_join: "sign_in" };
  const wakeCalls = () => mockInvoke.mock.calls.filter(([cmd]) => cmd === "report_network_online");

  function expectLicenceCheckScreen() {
    expect(
      screen.getByRole("heading", { name: "Vérification de la licence nécessaire" }),
    ).toBeInTheDocument();
    expect(screen.getByText(/Connectez le téléphone à Internet/)).toBeInTheDocument();
    expect(screen.getByText(/Rien de ce qui est enregistré .* n'est perdu/)).toBeInTheDocument();
    // Never the enrolment: a new code would not help, and the phone is still enrolled.
    expect(screen.queryByRole("button", { name: "Scanner le QR code" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Saisir le code" })).toBeNull();
    expect(screen.queryByText("FLOW")).toBeNull();
  }

  beforeEach(() => {
    vi.useFakeTimers();
    mockInvoke.mockReset();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("asks for the internet, never for an enrolment, and opens by itself once checked", async () => {
    let checked = false;
    renderGate({
      get_product_license_onboarding_state: () => (checked ? ACTIVATED : GRACE_EXPIRED),
      get_activation_bootstrap_state: () => SIGN_IN,
    });
    await advance(0);
    expectLicenceCheckScreen();
    await advance(60_000);
    expectLicenceCheckScreen();

    checked = true;
    await advance(3000);
    expect(screen.getByText("FLOW")).toBeInTheDocument();
  });

  it("a phone enrolled under a forced update opens by itself once the update is installed", async () => {
    let lifted = false;
    renderGate({
      get_product_license_onboarding_state: () =>
        lifted
          ? ACTIVATED
          : {
              ...GRACE_EXPIRED,
              status: "denied_force_update_required",
              deny_reason_code: "force_update_required",
            },
      get_activation_bootstrap_state: () => SIGN_IN,
    });
    await advance(0);
    expect(screen.getByText("Mise à jour nécessaire")).toBeInTheDocument();
    await advance(6000);
    expect(screen.getByText("Mise à jour nécessaire")).toBeInTheDocument();

    lifted = true;
    await advance(3000);
    expect(screen.getByText("FLOW")).toBeInTheDocument();
  });

  it("a phone the licence server no longer knows is told what to do, unsent work first", async () => {
    let status: unknown = GRACE_EXPIRED;
    renderGate({
      get_product_license_onboarding_state: () => status,
      get_activation_bootstrap_state: () => SIGN_IN,
    });
    await advance(0);
    expectLicenceCheckScreen();

    // The engine's check found the activation dead for good.
    status = { ...GRACE_EXPIRED, deny_reason_code: "enrolment_needed" };
    await advance(3000);
    expect(
      screen.getByRole("heading", { name: "Ce téléphone doit être enrôlé à nouveau" }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/S'il reste des travaux à envoyer.*ne désinstallez pas l'application/),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Si tout est déjà envoyé.*révoque.*réinstallez.*nouveau code/),
    ).toBeInTheDocument();
    // Neither the internet nor a new code alone would help, and nothing here pretends otherwise.
    expect(screen.queryByText(/Connectez le téléphone à Internet/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Réessayer" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Scanner le QR code" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Saisir le code" })).toBeNull();

    status = ACTIVATED;
    await advance(3000);
    expect(screen.getByText("FLOW")).toBeInTheDocument();
  });

  it("'Réessayer' and the return of the network ask the engine to check now", async () => {
    renderGate({
      get_product_license_onboarding_state: () => GRACE_EXPIRED,
      report_network_online: () => null,
    });
    await advance(0);
    expect(wakeCalls()).toHaveLength(0);

    fireEvent.click(screen.getByRole("button", { name: "Réessayer" }));
    await advance(0);
    expect(wakeCalls()).toHaveLength(1);
    expect(screen.getByText("Vérification de la licence…")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Réessayer" })).toBeDisabled();

    await advance(LICENCE_RECHECK_MS);
    expectLicenceCheckScreen();
    expect(screen.queryByText("Vérification de la licence…")).toBeNull();
    expect(screen.getByRole("button", { name: "Réessayer" })).toBeEnabled();

    fireEvent(window, new Event("online"));
    await advance(0);
    expect(wakeCalls()).toHaveLength(2);
  });

  /** An engine answer the test gives when it wants. */
  function heldAnswer() {
    let give: (value: unknown) => void = () => undefined;
    const answer = new Promise<unknown>((resolve) => {
      give = resolve;
    });
    return { answer, give: (value: unknown) => give(value) };
  }
  const stateCalls = () =>
    mockInvoke.mock.calls.filter(([cmd]) => cmd === "get_product_license_onboarding_state");

  it("a slow state check is waited for, never doubled by the next poll", async () => {
    const slowAnswer = heldAnswer();
    let calls = 0;
    renderGate({
      get_product_license_onboarding_state: () => {
        calls += 1;
        if (calls === 1) return GRACE_EXPIRED;
        return calls === 2 ? slowAnswer.answer : ACTIVATED;
      },
      get_activation_bootstrap_state: () => SIGN_IN,
    });
    await advance(0);
    await advance(9000);
    expect(stateCalls()).toHaveLength(2);
    expectLicenceCheckScreen();

    slowAnswer.give(GRACE_EXPIRED);
    await advance(0);
    expectLicenceCheckScreen();
    await advance(3000);
    expect(screen.getByText("FLOW")).toBeInTheDocument();
  });

  it("a connection-needed screen moves on by itself once the download is complete", async () => {
    let calls = 0;
    renderGate({
      get_product_license_onboarding_state: () => ACTIVATED,
      get_activation_bootstrap_state: () => {
        calls += 1;
        return calls < 3 ? { ...SIGN_IN, plant_join: "connection_needed" } : SIGN_IN;
      },
      request_plant_join: () => null,
    });
    await advance(0);
    expect(screen.queryByText("FLOW")).toBeNull();
    await advance(3000);
    expect(screen.getByText("FLOW")).toBeInTheDocument();
  });

  it("a late answer to an earlier check never replaces the open app", async () => {
    const late = heldAnswer();
    let calls = 0;
    renderGate({
      get_product_license_onboarding_state: () => {
        calls += 1;
        return calls === 2 ? late.answer : ACTIVATED;
      },
      // The first check finds the plant not received yet; the screen then joins it by itself.
      get_activation_bootstrap_state: () =>
        calls === 1 ? { ...SIGN_IN, plant_join: "connection_needed" } : SIGN_IN,
      request_plant_join: () => null,
    });
    await advance(0);
    expect(stateCalls()).toHaveLength(2);
    fireEvent.click(screen.getByRole("button", { name: "Réessayer" }));
    await advance(0);
    expect(screen.getByText("FLOW")).toBeInTheDocument();

    late.give(GRACE_EXPIRED);
    await advance(0);
    expect(screen.getByText("FLOW")).toBeInTheDocument();
    expect(screen.queryByText("Vérification de la licence nécessaire")).toBeNull();
  });

  it("once open, neither the poll nor the return of the network asks anything more", async () => {
    let checked = false;
    renderGate({
      get_product_license_onboarding_state: () => (checked ? ACTIVATED : GRACE_EXPIRED),
      get_activation_bootstrap_state: () => SIGN_IN,
      report_network_online: () => null,
    });
    await advance(0);
    fireEvent(window, new Event("online"));
    await advance(0);
    expect(wakeCalls()).toHaveLength(1);
    checked = true;
    await advance(3000);
    expect(screen.getByText("FLOW")).toBeInTheDocument();

    const calls = mockInvoke.mock.calls.length;
    fireEvent(window, new Event("online"));
    await advance(60_000);
    expect(mockInvoke.mock.calls).toHaveLength(calls);
  });

  it("a failed recheck keeps the screen", async () => {
    let failing = false;
    renderGate({
      get_product_license_onboarding_state: () => {
        if (failing) throw { code: "DATABASE_ERROR", message: "locked" };
        return GRACE_EXPIRED;
      },
      report_network_online: () => {
        throw { code: "INTERNAL_ERROR", message: "no worker" };
      },
    });
    await advance(0);
    failing = true;
    fireEvent.click(screen.getByRole("button", { name: "Réessayer" }));
    await advance(2 * LICENCE_RECHECK_MS);
    expectLicenceCheckScreen();
    expect(screen.getByRole("button", { name: "Réessayer" })).toBeEnabled();
  });

  it.each([
    ["denied_revoked", "activation_revoked"],
    ["denied_expired", "license_expired"],
    ["denied_invalid", "license_denied"],
  ])(
    "another denial (%s) still shows the refusal on the enrolment screen",
    async (status, code) => {
      renderGate({
        get_product_license_onboarding_state: () => ({
          ...GRACE_EXPIRED,
          status,
          deny_reason_code: code,
        }),
      });
      await advance(0);
      expect(screen.getByRole("alert")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Scanner le QR code" })).toBeEnabled();
      expect(screen.queryByText("Vérification de la licence nécessaire")).toBeNull();
    },
  );
});
