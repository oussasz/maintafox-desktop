// Parts and failure coding on the phone: planned parts declared used or not used, a part taken
// from the stock list, and the coding of a corrective work order saved without losing what was
// completed on a PC.

import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { mockInvoke } from "@/test/mocks/tauri";
import type { WorkOrder } from "@shared/ipc-types";

import { resetBackStepsForTests } from "../lib/back-steps";
import {
  SAMPLE_PARTS,
  SAMPLE_WORK_ORDERS,
  sampleArticle,
  sampleBalances,
} from "../preview/sample-data";
import { WorkOrdersScreen } from "../screens/WorkOrdersScreen";

import { type IpcHandlers, ipcAnswering, renderMobile } from "./helpers";

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async () => () => undefined),
}));

const ME = 12;
const AT = "2026-01-01T00:00:00Z";

const order = (overrides: Partial<WorkOrder> = {}): WorkOrder => ({
  ...(SAMPLE_WORK_ORDERS[1] as unknown as WorkOrder),
  primary_responsible_id: ME,
  status_code: "in_progress",
  nature_code: "corrective_deferred",
  is_failure: null,
  root_cause_summary: null,
  ...overrides,
});

const DOMAINS: Array<[string, Array<[number, string, string]>]> = [
  ["WORK.PART_UNUSED_REASON", [[101, "not_needed", "Pas nécessaire"]]],
  ["WORK.SYMPTOMS", [[201, "LEAK", "Fuite"]]],
  ["WORK.FAILURE_MODES", [[301, "ELP", "Fuite externe"]]],
  ["WORK.FAILURE_CAUSES", [[401, "WEAR", "Usure normale"]]],
];

const reference: IpcHandlers = {
  list_reference_domains: () =>
    DOMAINS.map(([code], i) => ({
      id: i + 1,
      code,
      name: code,
      structure_type: "flat",
      governance_level: "plant",
      governance_category: "B",
      audience: "company",
      is_extendable: true,
      validation_rules_json: null,
      created_at: AT,
      updated_at: AT,
    })),
  list_reference_sets: (args) => [
    {
      id: Number(args?.["domainId"]) * 10,
      domain_id: args?.["domainId"],
      version_no: 1,
      status: "published",
      effective_from: null,
      created_by_id: null,
      created_at: AT,
      published_at: AT,
    },
  ],
  list_reference_values: (args) =>
    (DOMAINS[Number(args?.["setId"]) / 10 - 1]?.[1] ?? []).map(([id, code, label]) => ({
      id,
      set_id: args?.["setId"],
      parent_id: null,
      code,
      label,
      description: null,
      sort_order: 0,
      color_hex: null,
      icon_name: null,
      semantic_tag: null,
      external_code: null,
      is_active: true,
      metadata_json: null,
    })),
};

function engine(wo: WorkOrder, extra: IpcHandlers = {}): IpcHandlers {
  return {
    get_sync_worker_status: () => null,
    list_wo: (args) => {
      const late = (args?.["filter"] as { overdue_only?: boolean }).overdue_only;
      return { items: late ? [] : [wo], total: 1, hidden_outside_scope: 0, hidden_without_site: 0 };
    },
    get_wo: () => ({ wo, transitions: [], failure_detail: null }),
    get_wo_execution_standing: () => ({ actor: "assignee", refusal: null, own_draft: false }),
    list_tasks: () => [],
    list_labor: () => [],
    list_delay_segments: () => [],
    list_wo_parts: () => [],
    evaluate_wo_completion_gates: () =>
      ["SYMPTOM", "FAILURE_MODE", "ROOT_CAUSE"].map((code) => ({
        code,
        passed: false,
        required: true,
        detail: null,
      })),
    ...reference,
    ...extra,
  };
}

async function open(handlers: IpcHandlers) {
  mockInvoke.mockImplementation(ipcAnswering(handlers));
  renderMobile(<WorkOrdersScreen userId={ME} name={null} />, "fr");
  fireEvent.click(await screen.findByRole("button", { name: /Contrôle des courroies/ }));
}

const calls = (command: string) => mockInvoke.mock.calls.filter(([cmd]) => cmd === command);
const argsOf = (command: string) => calls(command)[0]?.[1] as Record<string, unknown>;

/** Opens a picker row of the sheet and takes one of its values. */
async function pick(sheet: HTMLElement, row: RegExp, value: string) {
  fireEvent.click(within(sheet).getByRole("button", { name: row }));
  fireEvent.click(await screen.findByRole("radio", { name: value }));
}

beforeEach(() => {
  mockInvoke.mockReset();
  resetBackStepsForTests();
});

afterEach(() => {
  resetBackStepsForTests();
});

describe("parts on the phone", () => {
  const pending = { ...SAMPLE_PARTS[0], id: 1, work_order_id: 2 };

  it("declares a planned part used with the quantity typed", async () => {
    await open(
      engine(order(), { list_wo_parts: () => [pending], record_part_usage: () => pending }),
    );
    fireEvent.click(await screen.findByRole("button", { name: /^Utilisée : Tresse/ }));
    const sheet = await screen.findByRole("dialog");
    fireEvent.change(within(sheet).getByLabelText("Quantité utilisée"), {
      target: { value: "1,5" },
    });
    fireEvent.click(within(sheet).getByRole("button", { name: "Enregistrer" }));
    await waitFor(() => expect(calls("record_part_usage")).toHaveLength(1));
    expect(argsOf("record_part_usage")).toMatchObject({ woPartId: 1, quantityUsed: 1.5 });
  });

  it("declares a planned part not used with a reason from the reference data", async () => {
    await open(
      engine(order(), { list_wo_parts: () => [pending], mark_part_not_used: () => pending }),
    );
    fireEvent.click(await screen.findByRole("button", { name: /^Non utilisée : Tresse/ }));
    const sheet = await screen.findByRole("dialog");
    await within(sheet).findByRole("button", { name: /Motif/ });
    await pick(sheet, /Motif/, "Pas nécessaire");
    fireEvent.click(within(sheet).getByRole("button", { name: "Enregistrer" }));
    await waitFor(() => expect(calls("mark_part_not_used")).toHaveLength(1));
    expect(argsOf("mark_part_not_used")["input"]).toMatchObject({
      wo_part_id: 1,
      not_used_reason_id: 101,
      actor_id: ME,
    });
  });

  it("takes an unplanned part from stock only once its necessity is chosen", async () => {
    await open(
      engine(order(), {
        list_inventory_articles: () => [sampleArticle(11, "ROU-6308", "Roulement 6308", "pce")],
        list_inventory_stock_balances: () => sampleBalances(11),
        add_part: () => pending,
      }),
    );
    fireEvent.click(await screen.findByRole("button", { name: /Ajouter une pièce du stock/ }));
    const sheet = await screen.findByRole("dialog");
    fireEvent.click(await within(sheet).findByRole("button", { name: /Roulement 6308/ }));
    await within(sheet).findByRole("button", { name: /Emplacement: Magasin central/ });
    const save = within(sheet).getByRole("button", { name: "Enregistrer" });
    expect((save as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(within(sheet).getByRole("button", { name: "Nécessaire" }));
    fireEvent.click(save);
    await waitFor(() => expect(calls("add_part")).toHaveLength(1));
    expect(argsOf("add_part")["input"]).toEqual({
      wo_id: 2,
      article_id: 11,
      stock_location_id: 7,
      quantity_planned: 1,
      auto_reserve: true,
      is_required: true,
    });
  });
});

describe("failure coding on the phone", () => {
  /** Completed on a PC: the phone does not show these and must not erase them. */
  const stored = {
    id: 1,
    work_order_id: 2,
    symptom_id: null,
    failure_mode_id: null,
    failure_cause_id: null,
    failure_effect_id: 77,
    failure_mechanism_id: 88,
    detection_method_id: 99,
    is_temporary_repair: true,
    is_permanent_repair: false,
    cause_not_determined: false,
    notes: "Constat du PC",
  };

  async function code(extra: IpcHandlers) {
    const wo = order();
    await open(
      engine(wo, {
        get_wo: () => ({ wo, transitions: [], failure_detail: stored }),
        ...extra,
      }),
    );
    fireEvent.click(await screen.findByRole("button", { name: /Codification de la panne/ }));
    const sheet = await screen.findByRole("dialog");
    await within(sheet).findByRole("button", { name: /Symptôme \(obligatoire\)/ });
    await pick(sheet, /Symptôme/, "Fuite");
    await pick(sheet, /Mode de défaillance/, "Fuite externe");
    fireEvent.change(within(sheet).getByLabelText(/Cause de la panne, en clair/), {
      target: { value: "Tresse usée" },
    });
    fireEvent.click(within(sheet).getByRole("button", { name: "Enregistrer la codification" }));
    return { wo, sheet };
  }

  it("saves the coding, keeps what the PC completed, then the written cause", async () => {
    const { wo } = await code({
      save_failure_detail: () => ({ ...stored, wo_row_version: 41 }),
      update_wo_rca: () => 42,
    });
    await waitFor(() => expect(calls("update_wo_rca")).toHaveLength(1));
    expect(argsOf("save_failure_detail")["input"]).toEqual({
      wo_id: 2,
      expected_row_version: wo.row_version,
      symptom_id: 201,
      failure_mode_id: 301,
      failure_cause_id: null,
      failure_effect_id: 77,
      failure_mechanism_id: 88,
      detection_method_id: 99,
      is_temporary_repair: true,
      is_permanent_repair: false,
      cause_not_determined: false,
      notes: "Constat du PC",
    });
    expect(argsOf("update_wo_rca")["input"]).toEqual({
      wo_id: 2,
      root_cause_summary: "Tresse usée",
      corrective_action_summary: null,
      expected_row_version: 41,
    });
  });

  it("never saves over a coding changed elsewhere", async () => {
    let reads = 0;
    const wo = order();
    const { sheet } = await code({
      get_wo: () => {
        reads += 1;
        // The screen's read and the sheet's: as stored. Later: another PC coded it meanwhile.
        const detail = reads > 2 ? { ...stored, symptom_id: 201, failure_mode_id: 302 } : stored;
        return { wo, transitions: [], failure_detail: detail };
      },
      save_failure_detail: () => {
        throw {
          code: "VALIDATION_FAILED",
          message: "GATE_RECORD_CHANGED_ELSEWHERE",
          details: [{ code: "GATE_RECORD_CHANGED_ELSEWHERE", params: {}, message: "x" }],
        };
      },
    });
    expect(await within(sheet).findByText(/Action refusée/)).toBeTruthy();
    expect(calls("save_failure_detail")).toHaveLength(1);
    expect(calls("update_wo_rca")).toHaveLength(0);
  });
});
