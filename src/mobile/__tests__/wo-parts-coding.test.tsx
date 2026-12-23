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
    list_refused_wo_changes: () => [],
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

const refused = (code: string) => (): never => {
  throw { code: "VALIDATION_FAILED", message: code, details: [{ code, params: {}, message: "x" }] };
};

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

  it("shows the article name with its code on a part line", async () => {
    const line = {
      ...pending,
      article_ref: null,
      article_label: "ROU-6308",
      article_name: "Roulement 6308",
    };
    await open(engine(order(), { list_wo_parts: () => [line] }));
    expect(await screen.findByText("Roulement 6308")).toBeTruthy();
    expect(screen.getByText("ROU-6308")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Utilisée : Roulement 6308" })).toBeTruthy();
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

describe("parts declared meanwhile", () => {
  const pending = { ...SAMPLE_PARTS[0], id: 1, work_order_id: 2 };

  it("never declares over a line declared elsewhere while the sheet was open", async () => {
    let declared = false;
    await open(
      engine(order(), {
        list_wo_parts: () => [
          declared ? { ...pending, consumption_status: "used", quantity_used: 5 } : pending,
        ],
      }),
    );
    fireEvent.click(await screen.findByRole("button", { name: /^Utilisée : Tresse/ }));
    const sheet = await screen.findByRole("dialog");
    declared = true;
    const save = within(sheet).getByRole("button", { name: "Enregistrer" }) as HTMLButtonElement;
    fireEvent.click(save);
    expect(await within(sheet).findByText(/déclarée ailleurs/)).toBeTruthy();
    // The line as it is now.
    expect(within(sheet).getByText(/Utilisé/, { selector: ".mf-banner__line" })).toBeTruthy();
    expect(save.disabled).toBe(true);
    expect(calls("record_part_usage")).toHaveLength(0);
  });

  it("does not take more than the location holds", async () => {
    await open(
      engine(order(), {
        list_inventory_articles: () => [sampleArticle(11, "ROU-6308", "Roulement 6308", "pce")],
        list_inventory_stock_balances: () => sampleBalances(11),
      }),
    );
    fireEvent.click(await screen.findByRole("button", { name: /Ajouter une pièce du stock/ }));
    const sheet = await screen.findByRole("dialog");
    fireEvent.click(await within(sheet).findByRole("button", { name: /Roulement 6308/ }));
    await within(sheet).findByRole("button", { name: /Emplacement: Magasin central/ });
    fireEvent.click(within(sheet).getByRole("button", { name: "Nécessaire" }));
    fireEvent.change(within(sheet).getByLabelText(/Quantité utilisée/), {
      target: { value: "5000" },
    });
    const reason = within(sheet).getByRole("alert");
    expect(reason.textContent).toMatch(/supérieure au stock.*Disponible à cet emplacement.*8.pce/);
    const save = within(sheet).getByRole("button", { name: "Enregistrer" }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    // Beside the button it greys, not above the sheet's other questions.
    expect(reason.nextElementSibling?.contains(save)).toBe(true);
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

  /** The engine's conditions, with the site's policy on a cause not yet known. */
  const policy = (allowed: boolean): IpcHandlers => ({
    evaluate_wo_completion_gates: () => [
      {
        code: "ROOT_CAUSE",
        passed: false,
        required: true,
        detail: null,
        undetermined_cause: { allowed, notes_min: 10 },
      },
    ],
  });

  async function openCoding(extra: IpcHandlers) {
    const wo = order();
    await open(
      engine(wo, { get_wo: () => ({ wo, transitions: [], failure_detail: stored }), ...extra }),
    );
    fireEvent.click(await screen.findByRole("button", { name: /Codification de la panne/ }));
    const sheet = await screen.findByRole("dialog");
    await within(sheet).findByRole("button", { name: /Symptôme/ });
    return sheet;
  }

  it("asks the description instead of the root cause once the cause is not determined", async () => {
    const sheet = await openCoding({
      ...policy(true),
      save_failure_detail: () => ({ ...stored, wo_row_version: 41 }),
    });
    within(sheet).getByLabelText("Cause de la panne, en clair (obligatoire)");
    expect(within(sheet).queryByLabelText("Description détaillée")).toBeNull();

    fireEvent.click(within(sheet).getByRole("switch", { name: "Cause non déterminée" }));
    within(sheet).getByLabelText(/^Cause de la panne, en clair(?! \(obligatoire\))/);
    expect(within(sheet).getByText(/au moins 10 caractères/)).toBeTruthy();
    // What was written on a PC is shown, completed here and sent.
    const description = within(sheet).getByLabelText("Description détaillée");
    expect((description as HTMLTextAreaElement).value).toBe("Constat du PC");
    fireEvent.change(description, { target: { value: "Fuite au palier, à démonter" } });
    fireEvent.click(within(sheet).getByRole("button", { name: "Enregistrer la codification" }));
    await waitFor(() => expect(calls("save_failure_detail")).toHaveLength(1));
    expect(argsOf("save_failure_detail")["input"]).toMatchObject({
      cause_not_determined: true,
      notes: "Fuite au palier, à démonter",
    });
    expect(calls("update_wo_rca")).toHaveLength(0);
  });

  it("keeps a typed description on screen when the box is unticked, never an untouched one", async () => {
    const sheet = await openCoding(policy(true));
    const box = within(sheet).getByRole("switch", { name: "Cause non déterminée" });
    fireEvent.click(box);
    fireEvent.click(box);
    expect(within(sheet).queryByLabelText("Description détaillée")).toBeNull();

    fireEvent.click(box);
    fireEvent.change(within(sheet).getByLabelText("Description détaillée"), {
      target: { value: "Fuite au palier" },
    });
    fireEvent.click(box);
    // What a save would write over the PC's text is seen, and can be corrected.
    const description = within(sheet).getByLabelText("Description détaillée");
    expect((description as HTMLTextAreaElement).value).toBe("Fuite au palier");
    expect(within(sheet).queryByText(/au moins 10 caractères/)).toBeNull();
  });

  it("marks the failure mode as required only while the cause is said to be known", async () => {
    const sheet = await openCoding({});
    within(sheet).getByRole("button", { name: /Mode de défaillance \(obligatoire\)/ });
    fireEvent.click(within(sheet).getByRole("switch", { name: "Cause non déterminée" }));
    expect(within(sheet).queryByRole("button", { name: /Mode de défaillance \(obl/ })).toBeNull();
    within(sheet).getByRole("button", { name: /Mode de défaillance/ });
    within(sheet).getByRole("button", { name: /Symptôme \(obligatoire\)/ });
  });

  it("does not offer an undetermined cause where the site refuses it", async () => {
    const sheet = await openCoding(policy(false));
    expect(within(sheet).queryByRole("switch", { name: "Cause non déterminée" })).toBeNull();
    expect(within(sheet).getByText(/n'est pas acceptée sur ce site/)).toBeTruthy();
    within(sheet).getByLabelText("Cause de la panne, en clair (obligatoire)");
  });

  it("never saves over a coding changed elsewhere, then saves on what was read again", async () => {
    let changed = false;
    let saves = 0;
    const wo = order();
    const { sheet } = await code({
      get_wo: () => ({
        // Coded on a PC while the sheet was open.
        wo: changed ? { ...wo, row_version: 50 } : wo,
        transitions: [],
        failure_detail: changed ? { ...stored, symptom_id: 201, failure_mode_id: 301 } : stored,
      }),
      save_failure_detail: () => {
        saves += 1;
        if (saves === 1) {
          changed = true;
          refused("GATE_RECORD_CHANGED_ELSEWHERE")();
        }
        return { ...stored, wo_row_version: 51 };
      },
      update_wo_rca: () => 52,
    });
    expect(await within(sheet).findByText(/Action refusée/)).toBeTruthy();
    expect(calls("save_failure_detail")).toHaveLength(1);
    expect(calls("update_wo_rca")).toHaveLength(0);
    // The person checks what is now there, types again and saves: on the version read again.
    fireEvent.change(within(sheet).getByLabelText(/Cause de la panne, en clair/), {
      target: { value: "Tresse usée" },
    });
    const button = within(sheet).getByRole("button", { name: "Enregistrer la codification" });
    await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(button);
    await waitFor(() => expect(calls("update_wo_rca")).toHaveLength(1));
    expect(argsOf("update_wo_rca")["input"]).toMatchObject({ expected_row_version: 50 });
  });

  it("says what was saved when only the written cause is refused", async () => {
    const { sheet } = await code({
      save_failure_detail: () => ({ ...stored, wo_row_version: 41 }),
      update_wo_rca: refused("GATE_CLOSEOUT_RCA_LOCKED"),
    });
    expect(await within(sheet).findByText(/La cause en clair ne l'est pas/)).toBeTruthy();
  });

  it("sends the failure switch again when only something else moved", async () => {
    let flags = 0;
    let version = 1;
    const wo = order();
    await open(
      engine(wo, {
        get_wo: () => ({
          wo: { ...wo, row_version: version },
          transitions: [],
          failure_detail: stored,
        }),
        set_work_order_failure_flag: () => {
          flags += 1;
          if (flags === 1) {
            version = 9;
            refused("GATE_RECORD_CHANGED_ELSEWHERE")();
          }
          return { ...wo, is_failure: false, row_version: 10 };
        },
      }),
    );
    fireEvent.click(await screen.findByRole("button", { name: /Codification de la panne/ }));
    const sheet = await screen.findByRole("dialog");
    fireEvent.click(await within(sheet).findByRole("switch", { name: /Vraie panne/ }));
    await waitFor(() => expect(calls("set_work_order_failure_flag")).toHaveLength(2));
    expect(calls("set_work_order_failure_flag")[1]?.[1]).toMatchObject({
      input: { is_failure: false, expected_row_version: 9 },
    });
    expect(within(sheet).queryByText(/Action refusée/)).toBeNull();
  });
});
