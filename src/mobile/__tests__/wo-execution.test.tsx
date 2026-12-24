// Executing a work order on the phone: late and today's first, start / pause / resume with the
// person's own time, task results, "Terminé" (mechanical completion only), the engine's refusals
// in plain words, and what is still waiting to be sent.

import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { mockInvoke } from "@/test/mocks/tauri";
import type { WoExecTask, WoIntervener, WorkOrder } from "@shared/ipc-types";

import { createMobileI18n } from "../i18n";
import { resetBackStepsForTests } from "../lib/back-steps";
import { parseClock } from "../lib/execution";
import { GATE_CODES, reasonText } from "../lib/refusal";
import { groupOf, plannedSlot, shiftText } from "../lib/schedule";
import arLocale from "../locales/ar.json";
import enLocale from "../locales/en.json";
import frLocale from "../locales/fr.json";
import { SAMPLE_WORK_ORDERS } from "../preview/sample-data";
import { WorkOrdersScreen } from "../screens/WorkOrdersScreen";

import { type IpcHandlers, ipcAnswering, renderMobile } from "./helpers";

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async () => () => undefined),
}));

const ME = 12;

function order(overrides: Partial<WorkOrder> = {}): WorkOrder {
  return {
    ...(SAMPLE_WORK_ORDERS[1] as unknown as WorkOrder),
    primary_responsible_id: ME,
    ...overrides,
  };
}

const task = (overrides: Partial<WoExecTask> = {}): WoExecTask => ({
  id: 500,
  work_order_id: 2,
  task_description: "Graisser les paliers",
  sequence_order: 1,
  estimated_minutes: null,
  is_mandatory: true,
  is_completed: false,
  completed_by_id: null,
  completed_at: null,
  result_code: null,
  notes: null,
  ...overrides,
});

const labour = (overrides: Partial<WoIntervener> = {}): WoIntervener => ({
  id: 9,
  work_order_id: 2,
  intervener_id: ME,
  skill_id: null,
  started_at: new Date(Date.now() - 30 * 60_000).toISOString(),
  ended_at: null,
  hours_worked: null,
  hourly_rate: null,
  notes: null,
  ...overrides,
});

const SYNC = {
  state: "idle",
  blocker: null,
  paused_until: null,
  last_success_at: "2026-12-22T08:00:00Z",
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
};

/** The plant's published waiting reasons, as `[code, stored name]`; ids start at 101. */
function delayReasons(values: Array<[string, string]>): IpcHandlers {
  return {
    list_reference_domains: () => [
      {
        id: 1,
        code: "WORK.DELAY_REASONS",
        name: "Motifs d'attente",
        structure_type: "flat",
        governance_level: "plant",
        governance_category: "B",
        audience: "company",
        is_extendable: true,
        validation_rules_json: null,
        created_at: "2026-01-01T00:00:00Z",
        updated_at: "2026-01-01T00:00:00Z",
      },
    ],
    list_reference_sets: () => [
      {
        id: 10,
        domain_id: 1,
        version_no: 1,
        status: "published",
        effective_from: null,
        created_by_id: null,
        created_at: "2026-01-01T00:00:00Z",
        published_at: "2026-01-01T00:00:00Z",
      },
    ],
    list_reference_values: () =>
      values.map(([code, label], i) => ({
        id: 101 + i,
        set_id: 10,
        parent_id: null,
        code,
        label,
        description: null,
        sort_order: i,
        color_hex: null,
        icon_name: null,
        semantic_tag: null,
        external_code: null,
        is_active: true,
        metadata_json: null,
      })),
  };
}

function engine(wo: WorkOrder, extra: IpcHandlers = {}): IpcHandlers {
  return {
    get_sync_worker_status: () => SYNC,
    list_refused_wo_changes: () => [],
    list_wo: (args) => {
      const late = (args?.["filter"] as { overdue_only?: boolean }).overdue_only;
      return { items: late ? [] : [wo], total: 1, hidden_outside_scope: 0, hidden_without_site: 0 };
    },
    get_wo: () => ({ wo, transitions: [] }),
    get_wo_execution_standing: () => ({ actor: "assignee", refusal: null, own_draft: false }),
    list_tasks: () => [],
    list_labor: () => [],
    list_delay_segments: () => [],
    list_wo_parts: () => [],
    ...extra,
  };
}

/** Opens the only work order of the list. */
async function open(handlers: IpcHandlers, language: "fr" | "ar" = "fr") {
  mockInvoke.mockImplementation(ipcAnswering(handlers));
  renderMobile(<WorkOrdersScreen userId={ME} name={null} />, language);
  fireEvent.click(await screen.findByRole("button", { name: /Contrôle des courroies/ }));
}

const calls = (command: string) => mockInvoke.mock.calls.filter(([cmd]) => cmd === command);
const argsOf = (command: string) => calls(command)[0]?.[1] as Record<string, unknown>;

beforeEach(() => {
  mockInvoke.mockReset();
  resetBackStepsForTests();
});

afterEach(() => {
  resetBackStepsForTests();
});

describe("when the work is planned", () => {
  const i18n = createMobileI18n("fr");
  const t = i18n.t.bind(i18n) as never;
  const now = new Date(2026, 11, 22, 10, 0).getTime();
  const at = (day: number, hour: number) => new Date(2026, 11, day, hour, 0).toISOString();

  it("says today's day and hours, and the shift window", () => {
    const wo = order({ planned_start: at(22, 8), planned_end: at(22, 12) });
    expect(plannedSlot(wo, "fr", t, now)).toBe("Aujourd'hui · 08:00–12:00");
    expect(shiftText(wo, t)).toContain("06:00–14:00");
    expect(shiftText(order({ shift_start: null, shift: "night" }), t)).toBe("Nuit");
  });

  it("puts late, today's and started work before what is coming", () => {
    const late = new Set([1]);
    expect(groupOf(order({ id: 1 }), late, now)).toBe("late");
    expect(groupOf(order({ planned_start: at(22, 14) }), late, now)).toBe("today");
    expect(groupOf(order({ planned_start: at(24, 8) }), late, now)).toBe("upcoming");
    expect(groupOf(order({ status_code: "on_hold", planned_start: null }), late, now)).toBe(
      "today",
    );
    expect(groupOf(order({ status_code: "completed" }), late, now)).toBe("done");
    expect(groupOf(order({ planned_start: null }), late, now)).toBe("unplanned");
  });
});

describe("the engine's refusals", () => {
  it("has a sentence for every code it translates, in the three languages", () => {
    for (const locale of [frLocale, enLocale, arLocale]) {
      const gate = locale.gate as Record<string, string>;
      for (const code of GATE_CODES) expect(gate[code], code).toBeTruthy();
    }
  });

  it("names the lock that may be off and its permit, in each language", () => {
    const params = { permit: "PTW-2026-000041", lock: "MCC-1 (L-12)" };
    for (const language of ["fr", "en", "ar"] as const) {
      const i18n = createMobileI18n(language);
      const text = reasonText(
        { code: "PERMIT_LOCK_REMOVAL_UNSETTLED", params },
        i18n.t.bind(i18n) as never,
        language,
      );
      expect(text).toContain("PTW-2026-000041");
      expect(text).toContain("MCC-1 (L-12)");
      expect(text).not.toContain("{{");
    }
  });

  it("falls back to the permit sentence, and to nothing for an unknown code", () => {
    const i18n = createMobileI18n("fr");
    const t = i18n.t.bind(i18n) as never;
    expect(reasonText({ code: "PERMIT_GAS_TEST_STALE", params: {} }, t, "fr")).toContain(
      "n'est pas en règle",
    );
    expect(reasonText({ code: "GATE_SOMETHING_ELSE", params: {} }, t, "fr")).toBeNull();
  });

  it("names a qualification with its expiry day, in the three languages", () => {
    const params = {
      person: "Nadia",
      qualification: "Habilitation BR",
      expiresAt: "2026-12-01",
      requiredLevel: "3",
      heldLevel: "1",
    };
    const codes = GATE_CODES.filter(
      (c) => /^(QUALIFICATION|SKILL)_/.test(c) && !/_(GATE_BLOCKED|UNKNOWN|UNREADABLE)$/.test(c),
    );
    expect(codes).toHaveLength(9);
    for (const language of ["fr", "en", "ar"] as const) {
      const i18n = createMobileI18n(language);
      const t = i18n.t.bind(i18n) as never;
      for (const code of codes) {
        const text = reasonText({ code, params }, t, language);
        expect(text, code).toContain("Habilitation BR");
        expect(text, code).not.toContain("{{");
        // The day alone, in the reader's language: no hour, never the stored form.
        expect(text, code).not.toMatch(/2026-12-01|\d{2}:\d{2}/);
        if (/EXPIRE/.test(code)) expect(text, code).toContain("2026");
      }
    }
  });
});

describe("executing a work order", () => {
  it("starts the work, then the person's own time", async () => {
    await open(
      engine(order({ status_code: "ready" }), {
        start_wo: () => order({ status_code: "in_progress" }),
        add_labor: () => labour(),
      }),
    );
    fireEvent.click(await screen.findByRole("button", { name: /Démarrer l'intervention/ }));
    await waitFor(() => expect(calls("add_labor")).toHaveLength(1));
    expect(argsOf("start_wo")["input"]).toMatchObject({
      wo_id: 2,
      actor_id: ME,
      expected_row_version: 1,
    });
    expect(argsOf("add_labor")["input"]).toMatchObject({ wo_id: 2, intervener_id: ME });
  });

  it("shows the permit reason when the engine refuses to start, and books no time", async () => {
    await open(
      engine(order({ status_code: "ready" }), {
        start_wo: () => {
          throw {
            code: "VALIDATION_FAILED",
            message: "PERMIT_REQUIRED_TO_START",
            details: [{ code: "PERMIT_REQUIRED_TO_START", params: {}, message: "x" }],
          };
        },
      }),
    );
    fireEvent.click(await screen.findByRole("button", { name: /Démarrer l'intervention/ }));
    expect(await screen.findByText(/aucun permis actif/)).toBeTruthy();
    expect(calls("add_labor")).toHaveLength(0);
  });

  describe("with the permit handled on paper", () => {
    const paper = { on_paper: true, confirmed_at: null, confirmed_by_name: null };
    /** The engine's question, until the call says the paper permit is in place. */
    const asks = (status: string) => (args?: Record<string, unknown>) => {
      if ((args?.["input"] as { paper_permit_confirmed: boolean }).paper_permit_confirmed) {
        return order({ status_code: status });
      }
      throw {
        code: "VALIDATION_FAILED",
        message: "x",
        details: [{ code: "PAPER_PERMIT_TO_CONFIRM", params: {}, message: "x" }],
      };
    };
    const ready = (overrides: Partial<WorkOrder> = {}) =>
      order({ requires_permit: true, paper_permit: paper, ...overrides });

    it("asks before the start, then starts and books the time", async () => {
      await open(
        engine(ready({ status_code: "ready" }), {
          start_wo: asks("in_progress"),
          add_labor: () => labour(),
        }),
      );
      expect(await screen.findByText(/Permis papier requis/)).toBeTruthy();
      expect(screen.getByText("Pas encore confirmé")).toBeTruthy();
      fireEvent.click(await screen.findByRole("button", { name: /Démarrer l'intervention/ }));
      const yes = await screen.findByRole("button", { name: "Oui, permis en place" });
      expect(screen.queryByText("Action refusée")).toBeNull();
      expect(calls("add_labor")).toHaveLength(0);
      fireEvent.click(yes);
      await waitFor(() => expect(calls("add_labor")).toHaveLength(1));
      expect(calls("start_wo")).toHaveLength(2);
    });

    it("says why a confirmed start is refused, and books no time", async () => {
      const question = asks("in_progress");
      await open(
        engine(ready({ status_code: "ready" }), {
          start_wo: (args?: Record<string, unknown>) => {
            if (!(args?.["input"] as { paper_permit_confirmed: boolean }).paper_permit_confirmed) {
              return question(args);
            }
            throw {
              code: "VALIDATION_FAILED",
              message: "x",
              details: [{ message: "Samir Benali ne détient pas l'habilitation B1V." }],
            };
          },
        }),
      );
      fireEvent.click(await screen.findByRole("button", { name: /Démarrer l'intervention/ }));
      expect(await screen.findByText(`Permis papier · ${order({}).code}`)).toBeTruthy();
      fireEvent.click(await screen.findByRole("button", { name: "Oui, permis en place" }));
      expect(await screen.findByText("Action refusée")).toBeTruthy();
      expect(calls("start_wo")).toHaveLength(2);
      expect(calls("add_labor")).toHaveLength(0);
    });

    it("starts nothing on 'not yet'", async () => {
      await open(engine(ready({ status_code: "ready" }), { start_wo: asks("in_progress") }));
      fireEvent.click(await screen.findByRole("button", { name: /Démarrer l'intervention/ }));
      fireEvent.click(await screen.findByRole("button", { name: "Pas encore" }));
      await waitFor(() =>
        expect(screen.queryByRole("button", { name: "Oui, permis en place" })).toBeNull(),
      );
      expect(calls("start_wo")).toHaveLength(1);
      expect(calls("add_labor")).toHaveLength(0);
    });

    it("asks again on a resume, straight from the button, in Arabic too", async () => {
      await open(
        engine(ready({ status_code: "on_hold" }), {
          resume_wo: asks("in_progress"),
          add_labor: () => labour(),
        }),
        "ar",
      );
      fireEvent.click(await screen.findByRole("button", { name: /استئناف التدخل/ }));
      fireEvent.click(await screen.findByRole("button", { name: "نعم، التصريح جاهز" }));
      await waitFor(() => expect(calls("resume_wo")).toHaveLength(2));
    });
  });

  /** The engine's refusal of an expired certificate: the gap, then what to do. */
  const expired = () => {
    const person = { person: "Nadia Technicienne" };
    throw {
      code: "VALIDATION_FAILED",
      message: "Validation failed",
      details: [
        {
          code: "QUALIFICATION_EXPIRED",
          params: { ...person, qualification: "Habilitation BR", expiresAt: "2026-12-01" },
          message: "Nadia Technicienne: Habilitation BR expired on 2026-12-01.",
        },
        { code: "QUALIFICATION_GATE_BLOCKED", params: person, message: "cannot be assigned" },
      ],
    };
  };

  it("says which qualification expired, since when and what to do, and books no time", async () => {
    await open(engine(order({ status_code: "ready" }), { start_wo: expired }));
    fireEvent.click(await screen.findByRole("button", { name: /Démarrer l'intervention/ }));
    const line = await screen.findByText(/Habilitation expirée depuis le/);
    expect(line.textContent).toMatch(/1 déc\. 2026.*Nadia Technicienne.*Habilitation BR/);
    expect(screen.getByText(/Voyez votre responsable\..*synchronisez/)).toBeTruthy();
    expect(calls("add_labor")).toHaveLength(0);
  });

  it("says it on a resume too", async () => {
    await open(
      engine(order({ status_code: "on_hold", requires_permit: false }), { resume_wo: expired }),
    );
    fireEvent.click(await screen.findByRole("button", { name: /Reprendre l'intervention/ }));
    expect(await screen.findByText(/Habilitation expirée depuis le/)).toBeTruthy();
    expect(calls("add_labor")).toHaveLength(0);
  });

  it("says in Arabic that the account is linked to no personnel record", async () => {
    await open(
      engine(order({ status_code: "ready" }), {
        start_wo: () => {
          throw {
            code: "VALIDATION_FAILED",
            message: "Validation failed",
            details: [
              { code: "QUALIFICATION_PERSON_UNKNOWN", params: { name: "Nadia" }, message: "x" },
            ],
          };
        },
      }),
      "ar",
    );
    fireEvent.click(await screen.findByRole("button", { name: /بدء التدخل/ }));
    expect(await screen.findByText(/وحساب .*Nadia.* غير مرتبط بأي بطاقة موظف/)).toBeTruthy();
  });

  it("names the permit that is not active, never the engine's status word", async () => {
    await open(
      engine(order({ status_code: "ready" }), {
        start_wo: () => {
          const params = { permit: "PTW-0004", status: "draft" };
          throw {
            code: "VALIDATION_FAILED",
            message: "Permit PTW-0004 is 'draft'",
            details: [{ code: "PERMIT_NOT_ACTIVE", params, message: "Permit PTW-0004 is 'draft'" }],
          };
        },
      }),
    );
    fireEvent.click(await screen.findByRole("button", { name: /Démarrer l'intervention/ }));
    expect(await screen.findByText(/PTW-0004.*n'est pas actif/)).toBeTruthy();
    expect(screen.queryByText(/draft/)).toBeNull();
  });

  it("pauses with a reason from the reference data and stops the running time", async () => {
    const wo = order({ status_code: "in_progress" });
    await open(
      engine(wo, {
        list_labor: () => [labour()],
        ...delayReasons([["no_parts", "Attente de pièces"]]),
        pause_wo: () => ({ ...wo, status_code: "on_hold" }),
        close_labor: () => labour({ ended_at: new Date().toISOString() }),
      }),
    );
    fireEvent.click(await screen.findByRole("button", { name: /Mettre en pause/ }));
    const sheet = await screen.findByRole("dialog");
    const confirm = await within(sheet).findByRole("button", { name: /Confirmer la pause/ });
    expect((confirm as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(within(sheet).getByRole("button", { name: /Motif/ }));
    fireEvent.click(await screen.findByRole("radio", { name: /Attente de pièces/ }));
    fireEvent.change(within(sheet).getByRole("textbox"), { target: { value: "Capot démonté" } });
    fireEvent.click(confirm);
    await waitFor(() => expect(calls("close_labor")).toHaveLength(1));
    expect(argsOf("pause_wo")["input"]).toMatchObject({
      delay_reason_id: 101,
      comment: "Capot démonté",
    });
    expect(argsOf("close_labor")["intervenerId"]).toBe(9);
  });

  it("names a shipped reason in French and keeps the plant's own names", async () => {
    await open(
      engine(order({ status_code: "in_progress" }), {
        ...delayReasons([
          ["no_parts", "Awaiting Spare Parts"],
          ["NO_PERMIT", "Attente du bon HSE"],
          ["crane", "Waiting for the crane"],
        ]),
      }),
    );
    fireEvent.click(await screen.findByRole("button", { name: /Mettre en pause/ }));
    const sheet = await screen.findByRole("dialog");
    fireEvent.click(await within(sheet).findByRole("button", { name: /Motif/ }));
    expect(await screen.findByRole("radio", { name: "En attente de pièces" })).toBeTruthy();
    expect(screen.getByRole("radio", { name: "Attente du bon HSE" })).toBeTruthy();
    expect(screen.getByRole("radio", { name: "Waiting for the crane" })).toBeTruthy();
    expect(screen.queryByText("Awaiting Spare Parts")).toBeNull();
  });

  it("records a task result in one tap, and asks what was found for a failure", async () => {
    await open(
      engine(order({ status_code: "in_progress" }), {
        list_tasks: () => [task()],
        complete_task: () => task({ is_completed: true, result_code: "ok" }),
      }),
    );
    fireEvent.click(await screen.findByRole("button", { name: "Conforme" }));
    await waitFor(() => expect(calls("complete_task")).toHaveLength(1));
    expect(argsOf("complete_task")).toMatchObject({ taskId: 500, resultCode: "ok" });

    fireEvent.click(screen.getByRole("button", { name: "Non conforme" }));
    const sheet = await screen.findByRole("dialog");
    const save = within(sheet).getByRole("button", { name: /Enregistrer le résultat/ });
    expect((save as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(within(sheet).getByRole("textbox", { name: /constaté/ }), {
      target: { value: "Palier chaud" },
    });
    fireEvent.click(save);
    await waitFor(() => expect(calls("complete_task")).toHaveLength(2));
    expect(calls("complete_task")[1]?.[1]).toMatchObject({
      resultCode: "nok",
      findingNote: "Palier chaud",
    });
  });

  it("corrects one's own time", async () => {
    await open(
      engine(order({ status_code: "in_progress" }), {
        list_labor: () => [
          labour({
            started_at: "2026-12-22T07:00:00.000Z",
            ended_at: "2026-12-22T08:00:00.000Z",
            hours_worked: 1,
          }),
        ],
        correct_labor: () => labour(),
      }),
    );
    fireEvent.click(await screen.findByRole("button", { name: /Corriger mon temps/ }));
    const sheet = await screen.findByRole("dialog");
    fireEvent.click(within(sheet).getByRole("button", { name: /Enregistrer/ }));
    await waitFor(() => expect(calls("correct_labor")).toHaveLength(1));
    expect(argsOf("correct_labor")).toEqual({
      intervenerId: 9,
      startedAt: "2026-12-22T07:00:00.000Z",
      endedAt: "2026-12-22T08:00:00.000Z",
    });
  });

  /** A day of the open picker: 0 is today, 1 yesterday. */
  const pickDay = async (field: RegExp, back: number) => {
    fireEvent.click(screen.getByRole("button", { name: field }));
    const list = await screen.findByRole("region", { name: field });
    fireEvent.click(within(list).getAllByRole("radio")[back] as HTMLElement);
  };
  const local = (back: number, hours: number, minutes: number) => {
    const d = new Date();
    d.setDate(d.getDate() - back);
    d.setHours(hours, minutes, 0, 0);
    return d.toISOString();
  };
  const type = (label: string, value: string) =>
    fireEvent.change(screen.getByLabelText(label), { target: { value } });

  it("moves the end day with the start day, so yesterday's work is not 26 hours", async () => {
    await open(engine(order({ status_code: "in_progress" }), { add_labor: () => labour() }));
    fireEvent.click(await screen.findByRole("button", { name: /Ajouter du temps/ }));
    await screen.findByRole("dialog");
    await pickDay(/Jour de début/, 1);
    type("Heure de début", "0800");
    type("Heure de fin", "1000");
    expect(screen.getByText(/Durée : 2 h/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Enregistrer" }));
    await waitFor(() => expect(calls("add_labor")).toHaveLength(1));
    expect(argsOf("add_labor")["input"]).toMatchObject({
      started_at: local(1, 8, 0),
      ended_at: local(1, 10, 0),
    });
  });

  it("takes a shift over midnight once the end day is picked", async () => {
    await open(engine(order({ status_code: "in_progress" }), { add_labor: () => labour() }));
    fireEvent.click(await screen.findByRole("button", { name: /Ajouter du temps/ }));
    await screen.findByRole("dialog");
    await pickDay(/Jour de début/, 1);
    type("Heure de début", "2300");
    type("Heure de fin", "0030");
    expect(screen.getByText("La fin doit être après le début.")).toBeTruthy();
    await pickDay(/Jour de fin/, 0);
    expect(screen.getByText(/Durée : 1 h/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Enregistrer" }));
    await waitFor(() => expect(calls("add_labor")).toHaveLength(1));
    expect(argsOf("add_labor")["input"]).toMatchObject({
      started_at: local(1, 23, 0),
      ended_at: local(0, 0, 30),
    });
  });

  it("keeps an old entry's own day pickable after another day was chosen", async () => {
    await open(
      engine(order({ status_code: "in_progress" }), {
        list_labor: () => [
          labour({
            started_at: local(60, 8, 0),
            ended_at: local(58, 9, 0),
            hours_worked: 2,
          }),
        ],
      }),
    );
    fireEvent.click(await screen.findByRole("button", { name: /Corriger mon temps/ }));
    await screen.findByRole("dialog");
    await pickDay(/Jour de fin/, 0);
    fireEvent.click(screen.getByRole("button", { name: /Jour de fin/ }));
    const list = await screen.findByRole("region", { name: /Jour de fin/ });
    // Still the 31 recent days plus the entry's two own days, its former end day included.
    expect(within(list).getAllByRole("radio")).toHaveLength(33);
  });

  it("takes a time typed on the number pad, and nothing that is not a time", async () => {
    expect(["0830", "830", "8:30", "08h30", "٠٨:٣٠"].map(parseClock)).toEqual(
      Array(5).fill("08:30"),
    );
    expect(["", "8", "24:00", "12:60", "midi"].map(parseClock)).toEqual(Array(5).fill(null));
    await open(engine(order({ status_code: "in_progress" }), { add_labor: () => labour() }));
    fireEvent.click(await screen.findByRole("button", { name: /Ajouter du temps/ }));
    const sheet = await screen.findByRole("dialog");
    const save = within(sheet).getByRole("button", { name: /Enregistrer/ }) as HTMLButtonElement;
    fireEvent.change(within(sheet).getByLabelText("Heure de début"), { target: { value: "0005" } });
    fireEvent.change(within(sheet).getByLabelText("Heure de fin"), { target: { value: "25" } });
    expect(save.disabled).toBe(true);
    fireEvent.change(within(sheet).getByLabelText("Heure de fin"), { target: { value: "0035" } });
    fireEvent.click(save);
    await waitFor(() => expect(calls("add_labor")).toHaveLength(1));
    const today = new Date();
    const at = (hours: number, minutes: number) =>
      new Date(
        today.getFullYear(),
        today.getMonth(),
        today.getDate(),
        hours,
        minutes,
      ).toISOString();
    expect(argsOf("add_labor")["input"]).toMatchObject({
      started_at: at(0, 5),
      ended_at: at(0, 35),
    });
  });

  it("finishes mechanically: own time stopped, no parts said, nothing closed or verified", async () => {
    const wo = order({ status_code: "in_progress" });
    await open(
      engine(wo, {
        list_labor: () => [labour()],
        evaluate_wo_completion_gates: () => [
          { code: "OPEN_LABOR", passed: false, required: true, detail: null },
          { code: "PARTS", passed: false, required: true, detail: null },
        ],
        list_wo_parts: () => [],
        close_labor: () => labour({ ended_at: new Date().toISOString() }),
        confirm_no_parts: () => null,
        complete_wo_mechanically: () => ({ ...wo, status_code: "completed" }),
      }),
    );
    fireEvent.click(await screen.findByRole("button", { name: "Terminé" }));
    const sheet = await screen.findByRole("dialog");
    const confirm = await within(sheet).findByRole("button", { name: /travaux terminés/ });
    expect((confirm as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(within(sheet).getByRole("switch"));
    fireEvent.click(confirm);
    await waitFor(() => expect(calls("complete_wo_mechanically")).toHaveLength(1));
    const commands = mockInvoke.mock.calls.map(([cmd]) => cmd);
    expect(commands.indexOf("close_labor")).toBeLessThan(
      commands.indexOf("complete_wo_mechanically"),
    );
    expect(calls("confirm_no_parts")).toHaveLength(1);
    expect(argsOf("complete_wo_mechanically")["input"]).toHaveProperty("actual_end");
    expect(calls("close_wo")).toHaveLength(0);
  });

  it("does not finish while a mandatory task has no result", async () => {
    await open(
      engine(order({ status_code: "in_progress" }), {
        list_tasks: () => [task()],
        evaluate_wo_completion_gates: () => [
          { code: "TASKS", passed: false, required: true, detail: "Graisser" },
        ],
      }),
    );
    fireEvent.click(await screen.findByRole("button", { name: "Terminé" }));
    const sheet = await screen.findByRole("dialog");
    expect(await within(sheet).findByText(/tâches obligatoires/)).toBeTruthy();
    const confirm = within(sheet).getByRole("button", { name: /travaux terminés/ });
    expect((confirm as HTMLButtonElement).disabled).toBe(true);
  });

  it("is read only for someone who does not carry it out, in Arabic too", async () => {
    await open(
      engine(order({ status_code: "ready" }), {
        get_wo_execution_standing: () => ({
          actor: null,
          refusal: { code: "GATE_WO_EXECUTION_ASSIGNED_PERSON", params: { assignee: "Ali" } },
          own_draft: false,
        }),
      }),
      "ar",
    );
    expect(await screen.findByText(/يمكنك تسجيل ساعاتك فقط/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /بدء التدخل/ })).toBeNull();
  });

  it("never starts a second timer on resume", async () => {
    const wo = order({ status_code: "on_hold", requires_permit: false });
    await open(
      engine(wo, {
        list_labor: () => [labour()],
        resume_wo: () => ({ ...wo, status_code: "in_progress" }),
      }),
    );
    fireEvent.click(await screen.findByRole("button", { name: /Reprendre l'intervention/ }));
    await waitFor(() => expect(calls("resume_wo")).toHaveLength(1));
    await waitFor(() => expect(calls("list_labor").length).toBeGreaterThan(2));
    expect(calls("add_labor")).toHaveLength(0);
  });

  it("sends the time left as typed, and nothing that cannot be read", async () => {
    const wo = order({ status_code: "on_hold", requires_permit: true });
    await open(
      engine(wo, {
        resume_wo: () => ({ ...wo, status_code: "in_progress" }),
        add_labor: () => labour(),
      }),
    );
    fireEvent.click(await screen.findByRole("button", { name: /Reprendre l'intervention/ }));
    const sheet = await screen.findByRole("dialog");
    const confirm = within(sheet).getByRole("button", { name: /Reprendre/ });
    const field = within(sheet).getByRole("textbox");
    fireEvent.change(field, { target: { value: "deux" } });
    expect((confirm as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(field, { target: { value: "0" } });
    fireEvent.click(confirm);
    await waitFor(() => expect(calls("resume_wo")).toHaveLength(1));
    expect(argsOf("resume_wo")["input"]).toMatchObject({ estimated_remaining_hours: 0 });
  });

  it('takes back "no part used" when the completion is refused', async () => {
    await open(
      engine(order({ status_code: "in_progress" }), {
        evaluate_wo_completion_gates: () => [
          { code: "PARTS", passed: false, required: true, detail: null },
        ],
        list_wo_parts: () => [],
        confirm_no_parts: () => null,
        unconfirm_no_parts: () => null,
        complete_wo_mechanically: () => {
          throw {
            code: "VALIDATION_FAILED",
            message: "GATE_COMPLETE_OPEN_LABOR",
            details: [{ code: "GATE_COMPLETE_OPEN_LABOR", params: {}, message: "x" }],
          };
        },
      }),
    );
    fireEvent.click(await screen.findByRole("button", { name: "Terminé" }));
    const sheet = await screen.findByRole("dialog");
    fireEvent.click(await within(sheet).findByRole("switch"));
    fireEvent.click(within(sheet).getByRole("button", { name: /travaux terminés/ }));
    await waitFor(() => expect(calls("unconfirm_no_parts")).toHaveLength(1));
    expect(await within(sheet).findByText(/encore en cours/)).toBeTruthy();
  });

  it("says the time was stopped, and leaves alone what was declared elsewhere", async () => {
    const wo = order({ status_code: "in_progress" });
    let reads = 0;
    await open(
      engine(wo, {
        // Completed on a PC while the sheet was open: the later read says so.
        get_wo: () => {
          reads += 1;
          const finished = reads > 1;
          return {
            wo: finished ? { ...wo, status_code: "completed" } : wo,
            transitions: [],
          };
        },
        list_labor: () => [labour()],
        evaluate_wo_completion_gates: () => [
          { code: "PARTS", passed: false, required: true, detail: null },
        ],
        list_wo_parts: () => [],
        close_labor: () => labour({ ended_at: new Date().toISOString() }),
        complete_wo_mechanically: () => {
          throw {
            code: "VALIDATION_FAILED",
            message: "GATE_RECORD_CHANGED_ELSEWHERE",
            details: [{ code: "GATE_RECORD_CHANGED_ELSEWHERE", params: {}, message: "x" }],
          };
        },
      }),
    );
    fireEvent.click(await screen.findByRole("button", { name: "Terminé" }));
    const sheet = await screen.findByRole("dialog");
    fireEvent.click(await within(sheet).findByRole("switch"));
    fireEvent.click(within(sheet).getByRole("button", { name: /travaux terminés/ }));
    expect(await within(sheet).findByText(/Votre temps a été arrêté/)).toBeTruthy();
    expect(calls("confirm_no_parts")).toHaveLength(0);
    expect(calls("unconfirm_no_parts")).toHaveLength(0);
  });

  const refusedCompletion = () => {
    throw {
      code: "VALIDATION_FAILED",
      message: "GATE_RECORD_CHANGED_ELSEWHERE",
      details: [{ code: "GATE_RECORD_CHANGED_ELSEWHERE", params: {}, message: "x" }],
    };
  };

  it("leaves parts already declared alone, and keeps saying the time was stopped", async () => {
    const wo = order({ status_code: "in_progress" });
    let running = true;
    await open(
      engine(wo, {
        get_wo: () => ({ wo: { ...wo, parts_actuals_confirmed: true }, transitions: [] }),
        list_labor: () => [running ? labour() : labour({ ended_at: new Date().toISOString() })],
        evaluate_wo_completion_gates: () => [
          { code: "PARTS", passed: false, required: true, detail: null },
        ],
        list_wo_parts: () => [],
        close_labor: () => {
          running = false;
          return labour({ ended_at: new Date().toISOString() });
        },
        complete_wo_mechanically: refusedCompletion,
      }),
    );
    fireEvent.click(await screen.findByRole("button", { name: "Terminé" }));
    const sheet = await screen.findByRole("dialog");
    fireEvent.click(await within(sheet).findByRole("switch"));
    const confirm = () =>
      within(sheet).getByRole("button", { name: /travaux terminés/ }) as HTMLButtonElement;
    fireEvent.click(confirm());
    expect(await within(sheet).findByText(/Votre temps a été arrêté/)).toBeTruthy();
    expect(calls("complete_wo_mechanically")).toHaveLength(1);
    await waitFor(() => expect(confirm().disabled).toBe(false));
    fireEvent.click(confirm());
    await waitFor(() => expect(calls("complete_wo_mechanically")).toHaveLength(2));
    expect(await within(sheet).findByText(/Votre temps a été arrêté/)).toBeTruthy();
    expect(calls("close_labor")).toHaveLength(1);
    expect(calls("confirm_no_parts")).toHaveLength(0);
    expect(calls("unconfirm_no_parts")).toHaveLength(0);
  });

  it("does not say the time was stopped while a second own timer still runs", async () => {
    let closes = 0;
    await open(
      engine(order({ status_code: "in_progress" }), {
        list_labor: () => [labour(), labour({ id: 10 })],
        evaluate_wo_completion_gates: () => [],
        close_labor: () => {
          closes += 1;
          if (closes > 1) refusedCompletion();
          return labour({ ended_at: new Date().toISOString() });
        },
      }),
    );
    fireEvent.click(await screen.findByRole("button", { name: "Terminé" }));
    const sheet = await screen.findByRole("dialog");
    fireEvent.click(await within(sheet).findByRole("button", { name: /travaux terminés/ }));
    expect(await within(sheet).findByRole("alert")).toBeTruthy();
    expect(within(sheet).queryByText(/Votre temps a été arrêté/)).toBeNull();
    expect(calls("complete_wo_mechanically")).toHaveLength(0);
  });

  it("says what is still waiting to be sent", async () => {
    await open(
      engine(order({ status_code: "in_progress" }), {
        get_sync_worker_status: () => ({ ...SYNC, state: "offline", pending_outbox_count: 3 }),
      }),
    );
    expect(await screen.findByText(/En attente d'envoi sur ce téléphone : 3/)).toBeTruthy();
  });
});
