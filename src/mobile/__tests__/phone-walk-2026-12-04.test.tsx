// Defects found in the phone walk of 2026-12-04 (Arabic, French): Android Back, untranslated
// work-order status, raw permit code, and a sync header that said "up to date" with work waiting.

import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { mockInvoke } from "@/test/mocks/tauri";
import type { RequiredPermitView, SyncWorkerStatus, WorkOrder } from "@shared/ipc-types";

import { resetBackStepsForTests } from "../lib/back-steps";
import { SyncScreen } from "../screens/SyncScreen";
import { WorkOrdersScreen } from "../screens/WorkOrdersScreen";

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
    list_wo: () => ({ items: [wo], total: 1, hidden_outside_scope: 0, hidden_without_site: 0 }),
    get_wo: () => ({ wo: { ...wo, required_permits: permits }, transitions: [] }),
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

describe("sync header", () => {
  it("does not say everything is up to date while items wait to be sent", async () => {
    mockInvoke.mockImplementation(
      ipcAnswering({ get_sync_worker_status: () => status({ pending_outbox_count: 2 }) }),
    );
    renderMobile(<SyncScreen />, "fr");
    expect(await screen.findByRole("heading", { name: "Envois en attente" })).toBeTruthy();
    expect(screen.queryByText("Tout est à jour")).toBeNull();
  });

  it.each([
    { dead_letter_outbox_count: 1 },
    { unresolved_conflict_count: 1 },
    { media_failed_count: 1 },
  ])("asks for attention, not up to date, with %o", async (overrides) => {
    mockInvoke.mockImplementation(
      ipcAnswering({ get_sync_worker_status: () => status(overrides) }),
    );
    renderMobile(<SyncScreen />, "fr");
    expect(
      await screen.findByRole("heading", { name: "Des éléments demandent votre attention" }),
    ).toBeTruthy();
    expect(screen.queryByText("Tout est à jour")).toBeNull();
  });

  it("counts photos still to send as waiting", async () => {
    mockInvoke.mockImplementation(
      ipcAnswering({ get_sync_worker_status: () => status({ media_pending_count: 1 }) }),
    );
    renderMobile(<SyncScreen />, "fr");
    expect(await screen.findByRole("heading", { name: "Envois en attente" })).toBeTruthy();
  });

  it("says everything is up to date when nothing waits", async () => {
    mockInvoke.mockImplementation(ipcAnswering({ get_sync_worker_status: () => status() }));
    renderMobile(<SyncScreen />, "fr");
    expect(await screen.findByRole("heading", { name: "Tout est à jour" })).toBeTruthy();
  });
});
