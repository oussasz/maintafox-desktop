// Defects found in the phone walk of 2026-12-04 (Arabic, French): Android Back, untranslated
// work-order status, raw permit code, and a sync status that said "up to date" with work waiting.
// Owner decision of the same day: no sync tab; a header icon, a plain-words sheet, Settings ›
// Diagnostic for IT support, and a banner only for what the technician must act on.

import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { mockInvoke } from "@/test/mocks/tauri";
import type { RequiredPermitView, SyncWorkerStatus, WorkOrder } from "@shared/ipc-types";

import { SyncStatusProvider, syncHealth } from "../components/SyncStatus";
import { resetBackStepsForTests } from "../lib/back-steps";
import { DiagnosticScreen } from "../screens/DiagnosticScreen";
import { FieldApp } from "../screens/FieldApp";
import { WorkOrdersScreen } from "../screens/WorkOrdersScreen";
import { Screen } from "../ui/kit";

import { ipcAnswering, renderMobile } from "./helpers";

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async () => () => undefined),
}));

const TS = "2026-12-04T08:00:00Z";

function status(overrides: Partial<SyncWorkerStatus> = {}): SyncWorkerStatus {
  return {
    state: "idle",
    blocker: null,
    paused_until: null,
    last_success_at: TS,
    last_attempt_at: null,
    next_attempt_at: null,
    pending_outbox_count: 0,
    dead_letter_outbox_count: 0,
    unresolved_conflict_count: 0,
    media_pending_count: 0,
    media_failed_count: 0,
    media_download_pending_count: 0,
    media_download_failed_count: 0,
    consecutive_failures: 0,
    last_error: null,
    ...overrides,
  };
}

function makeWo(overrides: Partial<WorkOrder> = {}): WorkOrder {
  return {
    id: 7,
    code: "OT-W2XG-0001",
    type_id: 1,
    status_id: 4,
    equipment_id: 10,
    component_id: null,
    location_id: null,
    requester_id: null,
    source_di_id: null,
    entity_id: null,
    planner_id: null,
    approver_id: null,
    assigned_team_id: null,
    primary_responsible_id: 4,
    urgency_id: null,
    title: "Fuite sur la pompe",
    description: null,
    planned_start: null,
    planned_end: null,
    shift: null,
    shift_class_version_id: null,
    shift_class_label: null,
    shift_start: null,
    shift_end: null,
    scheduled_at: null,
    actual_start: null,
    actual_end: null,
    mechanically_completed_at: null,
    technically_verified_at: null,
    closed_at: null,
    cancelled_at: null,
    expected_duration_hours: null,
    planned_crew_size: null,
    actual_duration_hours: null,
    active_labor_hours: null,
    total_waiting_hours: null,
    downtime_hours: null,
    planned_downtime_hours: null,
    requires_shutdown: false,
    labor_cost: null,
    parts_cost: null,
    service_cost: null,
    total_cost: null,
    recurrence_risk_level: null,
    production_impact_id: null,
    root_cause_summary: null,
    corrective_action_summary: null,
    verification_method: null,
    notes: null,
    cancel_reason: null,
    parts_actuals_confirmed: false,
    service_cost_input: null,
    reopen_count: 0,
    last_closed_at: null,
    requires_permit: true,
    permit_rule_code: "R-LOTO",
    permit_rule_permit_type: "loto",
    permit_rule_cleared_by_id: null,
    permit_rule_cleared_at: null,
    permit_rule_clear_reason: null,
    row_version: 1,
    created_at: TS,
    updated_at: TS,
    // The engine's workflow label is stored in English.
    status_code: "ready",
    status_label: "Ready",
    ...overrides,
  };
}

function permit(overrides: Partial<RequiredPermitView>): RequiredPermitView {
  return {
    permit_type_code: "loto",
    permit_type_name: "Consignation électrique",
    rule_code: "R-LOTO",
    primary: true,
    cleared_at: null,
    cleared_by_name: null,
    clear_reason: null,
    live_permit_code: null,
    live_permit_status: null,
    state: "missing",
    ...overrides,
  };
}

function workOrderHandlers(wo: WorkOrder, permits: RequiredPermitView[]) {
  return ipcAnswering({
    get_sync_worker_status: () => status(),
    list_refused_wo_changes: () => [],
    list_wo: () => ({ items: [wo], total: 1, hidden_outside_scope: 0, hidden_without_site: 0 }),
    get_wo: () => ({ wo: { ...wo, required_permits: permits }, transitions: [] }),
    get_wo_execution_standing: () => ({ actor: "assignee", refusal: null, own_draft: false }),
    list_tasks: () => [],
    list_labor: () => [],
    list_delay_segments: () => [],
    list_wo_parts: () => [],
  });
}

beforeEach(() => {
  mockInvoke.mockReset();
  resetBackStepsForTests();
});

afterEach(() => {
  resetBackStepsForTests();
});

describe("work-order status in the phone's language", () => {
  it("shows the status by its code in Arabic, never the engine's English label", async () => {
    mockInvoke.mockImplementation(workOrderHandlers(makeWo(), []));
    renderMobile(<WorkOrdersScreen userId={4} name={null} />, "ar");
    expect(await screen.findByText("جاهز")).toBeTruthy();
    expect(screen.queryByText("Ready")).toBeNull();
  });

  it("keeps the engine's label for a status code this version does not know", async () => {
    mockInvoke.mockImplementation(
      workOrderHandlers(makeWo({ status_code: "quarantined", status_label: "Quarantined" }), []),
    );
    renderMobile(<WorkOrdersScreen userId={4} name={null} />, "fr");
    expect(await screen.findByText("Quarantined")).toBeTruthy();
  });
});

describe("plant list labels in the phone's language (follow-up of the walk)", () => {
  const labelled = {
    urgency_label: "Urgent",
    urgency_label_ar: "عاجل",
    type_label: "Dépannage d'urgence",
    type_label_ar: "إصلاح طارئ",
  };

  it("shows the urgency and type in Arabic on an Arabic phone", async () => {
    mockInvoke.mockImplementation(workOrderHandlers(makeWo(labelled), []));
    renderMobile(<WorkOrdersScreen userId={4} name={null} />, "ar");
    expect(await screen.findByText("عاجل")).toBeTruthy();
    expect(screen.queryByText("Urgent")).toBeNull();
    fireEvent.click(await screen.findByRole("button", { name: /OT-W2XG-0001/ }));
    expect(await screen.findByText("إصلاح طارئ")).toBeTruthy();
    expect(screen.queryByText("Dépannage d'urgence")).toBeNull();
  });

  it("shows the French label on a French phone, and on an Arabic one when there is no Arabic label", async () => {
    mockInvoke.mockImplementation(workOrderHandlers(makeWo(labelled), []));
    const { unmount } = renderMobile(<WorkOrdersScreen userId={4} name={null} />, "fr");
    expect(await screen.findByText("Urgent")).toBeTruthy();
    unmount();
    mockInvoke.mockImplementation(
      workOrderHandlers(makeWo({ ...labelled, urgency_label_ar: null }), []),
    );
    renderMobile(<WorkOrdersScreen userId={4} name={null} />, "ar");
    expect(await screen.findByText("Urgent")).toBeTruthy();
  });

  it("names required permits in Arabic, and a shipped type by its translated name", async () => {
    mockInvoke.mockImplementation(
      workOrderHandlers(makeWo(), [
        permit({ permit_type_name_ar: "عزل كهربائي" }),
        permit({ permit_type_code: "hot_work", permit_type_name: "Hot work", primary: false }),
      ]),
    );
    renderMobile(<WorkOrdersScreen userId={4} name={null} />, "ar");
    fireEvent.click(await screen.findByRole("button", { name: /OT-W2XG-0001/ }));
    expect(
      await screen.findByText((_c, el) =>
        Boolean(el?.textContent?.startsWith("تصريح العمل مطلوب:") && el.children.length === 0),
      ),
    ).toBeTruthy();
    const line = screen.getByText((_c, el) =>
      Boolean(el?.textContent?.startsWith("تصريح العمل مطلوب:") && el.children.length === 0),
    );
    expect(line.textContent).toContain("عزل كهربائي");
    expect(line.textContent).toContain("أعمال ساخنة");
    expect(line.textContent).not.toContain("Hot work");
  });
});

describe("required permits by their reference-data name", () => {
  it("names the permit types still required, never their code", async () => {
    mockInvoke.mockImplementation(
      workOrderHandlers(makeWo(), [
        permit({}),
        permit({ permit_type_code: "hot", permit_type_name: "Travail à chaud", primary: false }),
        permit({ permit_type_code: "conf", permit_type_name: "Espace confiné", state: "cleared" }),
      ]),
    );
    renderMobile(<WorkOrdersScreen userId={4} name={null} />, "fr");
    fireEvent.click(await screen.findByRole("button", { name: /OT-W2XG-0001/ }));
    expect(
      await screen.findByText(
        "Permis de travail requis : Consignation électrique et Travail à chaud",
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/loto/)).toBeNull();
    expect(screen.queryByText(/Espace confiné/)).toBeNull();
  });

  it("says a permit is required without naming a code when the read fails", async () => {
    mockInvoke.mockImplementation(
      ipcAnswering({
        get_sync_worker_status: () => status(),
        list_refused_wo_changes: () => [],
        list_wo: () => ({
          items: [makeWo()],
          total: 1,
          hidden_outside_scope: 0,
          hidden_without_site: 0,
        }),
        get_wo: () => {
          throw new Error("engine unavailable");
        },
      }),
    );
    renderMobile(<WorkOrdersScreen userId={4} name={null} />, "ar");
    fireEvent.click(await screen.findByRole("button", { name: /OT-W2XG-0001/ }));
    expect(await screen.findByText("تصريح العمل مطلوب")).toBeTruthy();
    expect(screen.queryByText(/loto/)).toBeNull();
  });
});

describe("Android Back on an opened work order", () => {
  async function openDetail() {
    mockInvoke.mockImplementation(workOrderHandlers(makeWo({ requires_permit: false }), []));
    renderMobile(<WorkOrdersScreen userId={4} name={null} />, "fr");
    fireEvent.click(await screen.findByRole("button", { name: /OT-W2XG-0001/ }));
    expect(await screen.findByRole("button", { name: "Mes OT" })).toBeTruthy();
  }

  it("returns to the list (a history step Tauri's Back handler goes back through)", async () => {
    const before = window.history.length;
    await openDetail();
    expect(window.history.length).toBe(before + 1);

    await act(async () => {
      window.history.back();
    });
    await waitFor(() => expect(screen.queryByRole("button", { name: "Mes OT" })).toBeNull());
    expect(screen.getByRole("button", { name: /OT-W2XG-0001/ })).toBeTruthy();
  });

  it("removes its history step when the screen's own back button closes the work order", async () => {
    await openDetail();
    const go = vi.spyOn(window.history, "go");
    fireEvent.click(screen.getByRole("button", { name: "Mes OT" }));
    expect(await screen.findByRole("button", { name: /OT-W2XG-0001/ })).toBeTruthy();
    await waitFor(() => expect(go).toHaveBeenCalledWith(-1));
    go.mockRestore();
  });
});

const SESSION = {
  is_authenticated: true,
  is_locked: false,
  user_id: 4,
  username: "karim",
  display_name: "Karim B.",
  is_admin: false,
  force_password_change: false,
  expires_at: null,
  last_activity_at: null,
  password_expires_in_days: null,
  pin_configured: false,
};

function fieldHandlers(overrides: Partial<SyncWorkerStatus> = {}) {
  return ipcAnswering({
    get_sync_worker_status: () => status(overrides),
    list_refused_wo_changes: () => [],
    list_wo: () => ({ items: [], total: 0, hidden_outside_scope: 0, hidden_without_site: 0 }),
    get_app_info: () => ({
      version: "0.4.0",
      build_mode: "release",
      os: "android",
      arch: "aarch64",
      app_name: "Maintafox",
      default_locale: "fr",
    }),
    get_phone_removal_status: () => ({
      phase: "none",
      kind: null,
      uploaded_count: 0,
      uploaded_by_kind: {},
      dropped_count: 0,
      dropped_by_kind: {},
      last_error: null,
      wipe_confirmed: null,
    }),
    run_sync_now: () => null,
  });
}

describe("sync status: one rule for the header icon", () => {
  it("is synced only when nothing waits and nothing went wrong", () => {
    expect(syncHealth(status())).toBe("synced");
    expect(syncHealth(status({ pending_outbox_count: 2 }))).toBe("waiting");
    expect(syncHealth(status({ media_pending_count: 1 }))).toBe("waiting");
    expect(syncHealth(status({ state: "retrying" }))).toBe("waiting");
    expect(syncHealth(status({ state: "offline", pending_outbox_count: 3 }))).toBe("offline");
    expect(syncHealth(status({ dead_letter_outbox_count: 1 }))).toBe("problem");
    expect(syncHealth(status({ unresolved_conflict_count: 1 }))).toBe("problem");
    expect(syncHealth(status({ media_failed_count: 1 }))).toBe("problem");
    expect(syncHealth(status({ state: "blocked", blocker: "not_licensed" }))).toBe("problem");
  });
});

describe("the field app has no sync tab", () => {
  it("shows the four tabs and a sync icon in the header", async () => {
    mockInvoke.mockImplementation(fieldHandlers());
    renderMobile(<FieldApp session={SESSION} />, "fr");
    const tabs = within(screen.getByRole("navigation", { name: "Navigation" }));
    expect(tabs.getAllByRole("button").map((b) => b.textContent)).toEqual([
      "Mes OT",
      "Signaler",
      "Scanner",
      "Réglages",
    ]);
    expect(
      await screen.findAllByRole("button", {
        name: "État de la synchronisation : Tout est envoyé",
      }),
    ).not.toHaveLength(0);
  });

  it("the header icon says items wait, never 'everything is sent', and its sheet says how many", async () => {
    mockInvoke.mockImplementation(fieldHandlers({ pending_outbox_count: 3 }));
    renderMobile(<FieldApp session={SESSION} />, "fr");
    const [icon] = await screen.findAllByRole("button", {
      name: "État de la synchronisation : Envoi en attente",
    });
    fireEvent.click(icon as HTMLElement);
    expect(await screen.findByText("3 en attente d'envoi")).toBeTruthy();
    expect(screen.getByText("L'envoi est automatique : vous n'avez rien à faire.")).toBeTruthy();
    expect(screen.queryByText("Vos travaux sont envoyés.")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Synchroniser maintenant" }));
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledWith("run_sync_now", undefined));
  });

  it("offline: the sheet says it will be sent when the network is back (Arabic, right to left)", async () => {
    mockInvoke.mockImplementation(fieldHandlers({ state: "offline", pending_outbox_count: 2 }));
    renderMobile(<FieldApp session={SESSION} />, "ar");
    expect(document.documentElement.dir).toBe("rtl");
    const [icon] = await screen.findAllByRole("button", { name: "حالة المزامنة: غير متصل" });
    fireEvent.click(icon as HTMLElement);
    expect(await screen.findByText("غير متصل — سيتم الإرسال عند عودة الشبكة.")).toBeTruthy();
    expect(screen.getByText("بانتظار الإرسال: 2")).toBeTruthy();
  });

  it("rejected work is a plain banner on my work orders; what only waits is not", async () => {
    mockInvoke.mockImplementation(fieldHandlers({ dead_letter_outbox_count: 2 }));
    renderMobile(
      <SyncStatusProvider>
        <WorkOrdersScreen userId={4} name={null} />
      </SyncStatusProvider>,
      "fr",
    );
    expect(await screen.findByText("Travail refusé")).toBeTruthy();
    expect(
      screen.getByText("Travaux refusés par le serveur : 2. Prévenez votre responsable."),
    ).toBeTruthy();
  });

  it("no banner while items only wait to be sent", async () => {
    mockInvoke.mockImplementation(fieldHandlers({ pending_outbox_count: 4 }));
    renderMobile(
      <SyncStatusProvider>
        <WorkOrdersScreen userId={4} name={null} />
      </SyncStatusProvider>,
      "fr",
    );
    await screen.findAllByRole("button", { name: "État de la synchronisation : Envoi en attente" });
    expect(screen.queryByText("Travail refusé")).toBeNull();
  });

  it("the counters are in Settings › Diagnostic, for IT support", async () => {
    mockInvoke.mockImplementation(
      fieldHandlers({ pending_outbox_count: 2, unresolved_conflict_count: 1 }),
    );
    renderMobile(<FieldApp session={SESSION} />, "fr");
    fireEvent.click(screen.getByRole("button", { name: "Réglages" }));
    fireEvent.click(await screen.findByRole("button", { name: /Diagnostic/ }));
    expect(await screen.findByText("Conflits à résoudre")).toBeTruthy();
    expect(screen.getByText("Contrôle de retrait du téléphone")).toBeTruthy();
    expect(await screen.findByText("Aucun retrait demandé")).toBeTruthy();
    expect(screen.getByText("Dernier échange avec le serveur")).toBeTruthy();
  });

  it("the diagnostic screen renders in Arabic", async () => {
    mockInvoke.mockImplementation(fieldHandlers());
    renderMobile(<DiagnosticScreen onBack={() => undefined} />, "ar");
    expect(await screen.findByText("بانتظار الإرسال")).toBeTruthy();
    expect(screen.getByText("لفريق الدعم التقني.")).toBeTruthy();
  });

  it("Android Back on the diagnostic returns to the settings", async () => {
    mockInvoke.mockImplementation(fieldHandlers());
    renderMobile(<FieldApp session={SESSION} />, "fr");
    fireEvent.click(screen.getByRole("button", { name: "Réglages" }));
    fireEvent.click(await screen.findByRole("button", { name: /Diagnostic/ }));
    expect(await screen.findByText("Contrôle de retrait du téléphone")).toBeTruthy();
    await act(async () => {
      window.history.back();
    });
    await waitFor(() => expect(screen.queryByText("Contrôle de retrait du téléphone")).toBeNull());
    expect(screen.getByRole("button", { name: /Diagnostic/ })).toBeTruthy();
  });

  it("leaving the settings tab closes the diagnostic, so Back never lands on a hidden screen", async () => {
    mockInvoke.mockImplementation(fieldHandlers());
    renderMobile(<FieldApp session={SESSION} />, "fr");
    fireEvent.click(screen.getByRole("button", { name: "Réglages" }));
    fireEvent.click(await screen.findByRole("button", { name: /Diagnostic/ }));
    await screen.findByText("Contrôle de retrait du téléphone");
    const go = vi.spyOn(window.history, "go");
    fireEvent.click(screen.getByRole("button", { name: "Mes OT" }));
    // Both the tab step and the diagnostic step are removed from the history.
    await waitFor(() => expect(go).toHaveBeenCalledWith(-2));
    go.mockRestore();
    fireEvent.click(screen.getByRole("button", { name: "Réglages" }));
    expect(await screen.findByRole("button", { name: /Diagnostic/ })).toBeTruthy();
  });

  it("Android Back closes the sync sheet", async () => {
    mockInvoke.mockImplementation(fieldHandlers({ pending_outbox_count: 1 }));
    renderMobile(<FieldApp session={SESSION} />, "fr");
    const [icon] = await screen.findAllByRole("button", {
      name: "État de la synchronisation : Envoi en attente",
    });
    fireEvent.click(icon as HTMLElement);
    expect(await screen.findByText("1 en attente d'envoi")).toBeTruthy();
    await act(async () => {
      window.history.back();
    });
    await waitFor(() => expect(screen.queryByText("1 en attente d'envoi")).toBeNull());
  });

  it("a blocked sync is a plain banner; a removed phone has its own screen, no banner", async () => {
    mockInvoke.mockImplementation(fieldHandlers({ state: "blocked", blocker: "not_licensed" }));
    const { unmount } = renderMobile(
      <SyncStatusProvider>
        <WorkOrdersScreen userId={4} name={null} />
      </SyncStatusProvider>,
      "fr",
    );
    expect(await screen.findByText("Synchronisation impossible")).toBeTruthy();
    unmount();

    mockInvoke.mockImplementation(fieldHandlers({ state: "blocked", blocker: "phone_removed" }));
    renderMobile(
      <SyncStatusProvider>
        <WorkOrdersScreen userId={4} name={null} />
      </SyncStatusProvider>,
      "fr",
    );
    await screen.findAllByRole("button", {
      name: "État de la synchronisation : Problème de synchronisation",
    });
    expect(screen.queryByText("Synchronisation impossible")).toBeNull();
  });

  it.each([
    [
      { state: "offline" as const },
      "Hors ligne",
      "La synchronisation reprendra au retour du réseau.",
    ],
    [
      { state: "starting" as const, pending_outbox_count: 1 },
      "Envoi en attente",
      "Démarrage de la synchronisation…",
    ],
  ])("the sheet explains %o in plain words", async (overrides, state, line) => {
    mockInvoke.mockImplementation(fieldHandlers(overrides));
    renderMobile(<FieldApp session={SESSION} />, "fr");
    const [icon] = await screen.findAllByRole("button", {
      name: `État de la synchronisation : ${state}`,
    });
    fireEvent.click(icon as HTMLElement);
    expect(await screen.findByText(line)).toBeTruthy();
  });

  it.each([
    ["work waiting", { pending_outbox_count: 1 }, false],
    ["a photo given up", { media_failed_count: 1 }, false],
    ["nothing counted", {}, true],
  ])(
    "a phone to enrol again is told to reinstall only without unsent work: %s",
    async (_, counts, reinstall) => {
      mockInvoke.mockImplementation(
        fieldHandlers({ state: "blocked", blocker: "enrolment_needed", ...counts }),
      );
      renderMobile(
        <SyncStatusProvider>
          <WorkOrdersScreen userId={4} name={null} />
        </SyncStatusProvider>,
        "fr",
      );
      const text = await screen.findByText(/doit être enrôlé à nouveau/);
      expect(text).toHaveTextContent(/ne désinstallez pas l'application.*support Maintafox/i);
      expect(/réinstallez/.test(text.textContent ?? "")).toBe(reinstall);
    },
  );

  it("screens outside the signed-in app (onboarding) show no sync icon", () => {
    renderMobile(
      <Screen title="Connexion">
        <p>form</p>
      </Screen>,
      "fr",
    );
    expect(screen.queryByRole("button", { name: /État de la synchronisation/ })).toBeNull();
  });
});
