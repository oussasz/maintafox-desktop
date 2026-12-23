// The report written at "Terminé" is read back on the order (it was stored and never shown).

import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { mockInvoke } from "@/test/mocks/tauri";
import type { WorkOrder } from "@shared/ipc-types";

import { resetBackStepsForTests } from "../lib/back-steps";
import { SAMPLE_WORK_ORDERS } from "../preview/sample-data";
import { WorkOrdersScreen } from "../screens/WorkOrdersScreen";

import { ipcAnswering, renderMobile } from "./helpers";

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async () => () => undefined),
}));

const ME = 12;
const REPORT = "Roulement remplacé, vibration à surveiller.";

async function open(conclusion: string | null) {
  const order = {
    ...(SAMPLE_WORK_ORDERS[1] as unknown as WorkOrder),
    primary_responsible_id: ME,
    status_code: "completed",
    conclusion,
  };
  mockInvoke.mockImplementation(
    ipcAnswering({
      get_sync_worker_status: () => null,
      list_refused_wo_changes: () => [],
      list_wo: (args) => {
        const late = (args?.["filter"] as { overdue_only?: boolean }).overdue_only;
        return {
          items: late ? [] : [order],
          total: 1,
          hidden_outside_scope: 0,
          hidden_without_site: 0,
        };
      },
      get_wo: () => ({ wo: order, transitions: [], failure_detail: null }),
      get_wo_execution_standing: () => ({ actor: "assignee", refusal: null, own_draft: false }),
      list_tasks: () => [],
      list_labor: () => [],
      list_delay_segments: () => [],
      list_wo_parts: () => [],
      evaluate_wo_completion_gates: () => [],
      list_wo_attachments: () => [],
    }),
  );
  renderMobile(<WorkOrdersScreen userId={ME} name={null} />, "fr");
  fireEvent.click(await screen.findByRole("button", { name: /Contrôle des courroies/ }));
}

beforeEach(() => {
  mockInvoke.mockReset();
  resetBackStepsForTests();
});

afterEach(() => {
  cleanup();
  resetBackStepsForTests();
});

describe("the report of a finished order on the phone", () => {
  it("is shown under its own heading", async () => {
    await open(REPORT);
    expect(await screen.findByText(REPORT)).toBeInTheDocument();
    expect(screen.getByText("Compte rendu")).toBeInTheDocument();
  });

  it("leaves no empty heading when nothing was written", async () => {
    await open(null);
    await screen.findByText("La vérification et la clôture se font sur un PC Maintafox.", {
      exact: false,
    });
    expect(screen.queryByText("Compte rendu")).not.toBeInTheDocument();
  });
});
