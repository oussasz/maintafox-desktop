// A start, resume, pause or finish made offline that the server did not accept (CMMS Advisor decision of
// 2026-12-23): what the technician is told in each case and language, no timer running for it, and
// the entries only this phone holds, still readable once "Understood".

import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { mockInvoke } from "@/test/mocks/tauri";
import type { RefusedWoChange, WoIntervener, WorkOrder } from "@shared/ipc-types";

import type { MobileLanguage } from "../i18n";
import { resetBackStepsForTests } from "../lib/back-steps";
import { formatDateTime } from "../lib/format";
import ar from "../locales/ar.json";
import en from "../locales/en.json";
import fr from "../locales/fr.json";
import { SAMPLE_WORK_ORDERS } from "../preview/sample-data";
import { WorkOrdersScreen } from "../screens/WorkOrdersScreen";

import { type IpcHandlers, ipcAnswering, isolates, renderMobile, sentence } from "./helpers";

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async () => () => undefined),
}));

const ME = 12;
const STARTED = "2026-12-23T08:10:00Z";
const LOCALES = { fr, en, ar };
const LANGUAGES: MobileLanguage[] = ["fr", "en", "ar"];

const change = (overrides: Partial<RefusedWoChange> = {}): RefusedWoChange => ({
  id: 71,
  wo_id: 2,
  wo_code: "OT-2026-0144",
  wo_title: "Contrôle des courroies",
  action: "start",
  acted_at: STARTED,
  read: false,
  current: true,
  situation: "still_yours",
  order_ready: true,
  finished: false,
  assigned_to: null,
  time_open_since: null,
  conclusion: null,
  root_cause: null,
  corrective_action: null,
  no_parts_used: false,
  ...overrides,
});

const labour = (overrides: Partial<WoIntervener> = {}): WoIntervener => ({
  id: 9,
  work_order_id: 2,
  intervener_id: ME,
  skill_id: null,
  started_at: STARTED,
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
  last_success_at: "2026-12-23T09:00:00Z",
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

/** The engine holding `changes`; "Understood" is kept there, as in the database. */
function engine(
  changes: RefusedWoChange[],
  wo: Partial<WorkOrder> | null = { status_code: "ready" },
  extra: IpcHandlers = {},
): IpcHandlers {
  const held = wo && {
    ...(SAMPLE_WORK_ORDERS[1] as unknown as WorkOrder),
    primary_responsible_id: ME,
    requires_permit: false,
    ...wo,
  };
  return {
    get_sync_worker_status: () => SYNC,
    list_wo: (args) => {
      const late = (args?.["filter"] as { overdue_only?: boolean }).overdue_only;
      const items = held && !late ? [held] : [];
      return { items, total: items.length, hidden_outside_scope: 0, hidden_without_site: 0 };
    },
    list_refused_wo_changes: () => changes.map((c) => ({ ...c })),
    mark_refused_wo_change_read: (args) => {
      for (const c of changes) if (c.id === args?.["id"]) c.read = true;
      return null;
    },
    get_wo: () => ({ wo: held, transitions: [] }),
    get_wo_execution_standing: () => ({ actor: "assignee", refusal: null, own_draft: false }),
    list_tasks: () => [],
    list_labor: () => [],
    list_delay_segments: () => [],
    list_wo_parts: () => [],
    ...extra,
  };
}

function show(handlers: IpcHandlers, language: MobileLanguage = "fr") {
  mockInvoke.mockImplementation(ipcAnswering(handlers));
  return renderMobile(<WorkOrdersScreen userId={ME} name={null} />, language);
}

async function open(handlers: IpcHandlers) {
  show(handlers);
  fireEvent.click(await screen.findByRole("button", { name: /Contrôle des courroies/ }));
}

const button = (name: string) => screen.queryByRole("button", { name });

beforeEach(() => {
  mockInvoke.mockReset();
  resetBackStepsForTests();
});

afterEach(() => {
  resetBackStepsForTests();
});

describe("what the technician is told", () => {
  const cases: Array<[keyof typeof fr.refusedChange, Partial<RefusedWoChange>]> = [
    ["reassigned", { situation: "reassigned", assigned_to: "Samir" }],
    ["reassignedNobody", { situation: "reassigned" }],
    ["stillYours", { situation: "still_yours" }],
    ["notReady", { situation: "not_ready", assigned_to: "Samir" }],
    ["resumeReassigned", { action: "resume", situation: "reassigned", assigned_to: "Samir" }],
    ["resumeReassignedNobody", { action: "resume", situation: "reassigned" }],
    ["resumeStillYours", { action: "resume", order_ready: false }],
    ["resumeReadyAgain", { action: "resume" }],
    ["resumeUnderWay", { action: "resume", situation: "under_way", time_open_since: STARTED }],
    ["resumeUnderWayNoTime", { action: "resume", situation: "under_way" }],
    ["resumeNotReady", { action: "resume", situation: "not_ready" }],
    ["pause", { action: "pause", situation: null }],
    ["finish", { action: "finish", situation: null }],
  ];

  it.each(cases)("says %s in the three languages, the names set apart", async (key, overrides) => {
    for (const language of LANGUAGES) {
      const time = formatDateTime(STARTED, language) ?? "";
      show(engine([change(overrides)]), language);
      const text = LOCALES[language].refusedChange[key]
        .replace("{{code}}", "OT-2026-0144")
        .replace("{{time}}", time)
        .replace("{{name}}", "Samir");
      const line = await screen.findByText(sentence(text));
      expect(line.closest("[role=alert]")).not.toBeNull();
      expect(isolates(line)).toContain("OT-2026-0144");
      expect(line.textContent).not.toContain("{{");
      cleanup();
    }
  });

  it("names the button to press as the screen does", () => {
    for (const language of LANGUAGES) {
      const { refusedChange, exec } = LOCALES[language];
      expect(refusedChange.stillYours).toContain(exec.start);
      expect(refusedChange.resumeReadyAgain).toContain(exec.start);
      expect(refusedChange.resumeStillYours).toContain(exec.resume);
    }
  });

  it("says since when the time is open, for a start only", async () => {
    show(
      engine([
        change({ time_open_since: STARTED }),
        change({ id: 72, action: "pause", situation: null, time_open_since: STARTED }),
      ]),
    );
    const time = formatDateTime(STARTED, "fr") ?? "";
    expect(
      await screen.findAllByText(sentence(`Début le ${time}, fin non enregistrée`)),
    ).toHaveLength(1);
  });

  it("keeps the machine out of service when the replaced work was finished", async () => {
    for (const language of LANGUAGES) {
      for (const situation of ["reassigned", "under_way", "still_yours", "not_ready"] as const) {
        show(engine([change({ action: "resume", situation, finished: true })]), language);
        const said = await screen.findByText(LOCALES[language].refusedChange.notInService);
        expect(said.closest("[role=alert]")).not.toBeNull();
        cleanup();
      }
    }
  });

  it("says nothing of a start made again since", async () => {
    show(engine([change({ current: false })]));
    await screen.findByRole("button", { name: /Contrôle des courroies/ });
    await waitFor(() =>
      expect(mockInvoke.mock.calls.some(([cmd]) => cmd === "list_refused_wo_changes")).toBe(true),
    );
    expect(button("Compris")).toBeNull();
  });

  it("keeps the list when the refused changes cannot be read", async () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
    show(
      engine([], undefined, {
        list_refused_wo_changes: () => {
          throw new Error("locked");
        },
      }),
    );
    expect(await screen.findByRole("button", { name: /Contrôle des courroies/ })).toBeTruthy();
    quiet.mockRestore();
  });
});

describe("Understood", () => {
  it("only hides the message: the entries stay readable, also after a restart", async () => {
    const changes = [
      change({
        situation: "reassigned",
        assigned_to: "Samir",
        conclusion: "Courroie remplacée",
        root_cause: "Poulie usée",
        no_parts_used: true,
      }),
    ];
    // The order is no longer theirs: it is not in the list.
    show(engine(changes, null));
    fireEvent.click(await screen.findByRole("button", { name: "Compris" }));
    await waitFor(() => expect(button("Compris")).toBeNull());

    cleanup();
    resetBackStepsForTests();
    show(engine(changes, null));
    fireEvent.click(await screen.findByRole("button", { name: /OT-2026-0144/ }));
    expect(await screen.findByText("Courroie remplacée")).toBeTruthy();
    expect(screen.getByText("Poulie usée")).toBeTruthy();
    expect(screen.getByText("Aucune pièce utilisée")).toBeTruthy();
    expect(button("Compris")).toBeNull();
  });

  it("keeps the message when it was not saved", async () => {
    show(
      engine([change()], undefined, {
        mark_refused_wo_change_read: () => {
          throw { code: "DATABASE_ERROR", message: "locked" };
        },
      }),
    );
    fireEvent.click(await screen.findByRole("button", { name: "Compris" }));
    await waitFor(() => expect(screen.getAllByRole("alert").length).toBeGreaterThan(1));
    expect(button("Compris")).toBeTruthy();
  });
});

describe("on the work order", () => {
  const open_ = { list_labor: () => [labour()] };

  it("shows no running timer, and starting again adds no second entry", async () => {
    const changes = [change({ read: true, time_open_since: STARTED })];
    let status = "ready";
    const wo = () => ({
      ...(SAMPLE_WORK_ORDERS[1] as unknown as WorkOrder),
      requires_permit: false,
      status_code: status,
    });
    await open(
      engine(
        changes,
        {},
        {
          ...open_,
          get_wo: () => ({ wo: wo(), transitions: [] }),
          start_wo: () => {
            status = "in_progress";
            for (const c of changes) c.current = false;
            return wo();
          },
        },
      ),
    );
    const start = await screen.findByRole("button", { name: "Démarrer l'intervention" });
    const time = formatDateTime(STARTED, "fr") ?? "";
    // On the message and on the entry itself.
    expect(screen.getAllByText(sentence(`Début le ${time}, fin non enregistrée`))).toHaveLength(2);
    expect(screen.queryByText("En cours")).toBeNull();

    fireEvent.click(start);
    expect(await screen.findByText("Mon temps (en cours)")).toBeTruthy();
    expect(mockInvoke.mock.calls.some(([cmd]) => cmd === "add_labor")).toBe(false);
    expect(screen.queryByText(sentence(`Début le ${time}, fin non enregistrée`))).toBeNull();
  });

  it("offers to resume an order still theirs and on hold, with no second entry", async () => {
    const refused = change({
      action: "resume",
      order_ready: false,
      read: true,
      time_open_since: STARTED,
    });
    let status = "on_hold";
    const wo = () => ({
      ...(SAMPLE_WORK_ORDERS[1] as unknown as WorkOrder),
      requires_permit: false,
      status_code: status,
    });
    await open(
      engine(
        [refused],
        {},
        {
          ...open_,
          get_wo: () => ({ wo: wo(), transitions: [] }),
          resume_wo: () => {
            status = "in_progress";
            refused.current = false;
            return wo();
          },
        },
      ),
    );
    const resume = await screen.findByRole("button", { name: "Reprendre l'intervention" });
    const time = formatDateTime(STARTED, "fr") ?? "";
    expect(screen.getAllByText(sentence(`Reprise le ${time}, fin non enregistrée`))).toHaveLength(
      2,
    );
    expect(screen.queryByText("Mon temps (en cours)")).toBeNull();

    fireEvent.click(resume);
    expect(await screen.findByText("Mon temps (en cours)")).toBeTruthy();
    expect(mockInvoke.mock.calls.some(([cmd]) => cmd === "add_labor")).toBe(false);
  });

  it("goes on with an order still theirs and in progress, once read", async () => {
    const refused = change({
      action: "resume",
      situation: "under_way",
      order_ready: false,
      time_open_since: STARTED,
    });
    const before = labour({
      id: 8,
      started_at: "2026-12-23T06:00:00Z",
      ended_at: "2026-12-23T07:00:00Z",
    });
    await open(
      engine(
        [refused],
        { status_code: "in_progress" },
        {
          list_labor: () => [before, labour()],
          mark_refused_wo_change_read: () => {
            refused.read = true;
            refused.current = false;
            return null;
          },
        },
      ),
    );
    const understood = await screen.findByRole("button", { name: "Compris" });
    expect(await screen.findByText("Mon temps (en cours)")).toBeTruthy();
    expect(screen.queryByText(/fin non enregistrée/)).toBeNull();
    expect(button("Mettre en pause")).toBeNull();
    fireEvent.click(understood);
    expect(await screen.findByRole("button", { name: "Mettre en pause" })).toBeTruthy();
    expect(button("Terminé")).toBeTruthy();
    expect(button("Compris")).toBeNull();
  });

  it("offers to start their time when none is open", async () => {
    const refused = change({
      action: "resume",
      situation: "under_way",
      read: true,
      current: false,
    });
    await open(engine([refused], { status_code: "in_progress" }));
    expect(await screen.findByRole("button", { name: "Démarrer mon temps" })).toBeTruthy();
  });

  it("offers no resume on an order on hold that is no longer theirs", async () => {
    const refused = change({
      action: "resume",
      situation: "reassigned",
      assigned_to: "Samir",
      order_ready: false,
      time_open_since: STARTED,
    });
    await open(engine([refused], { status_code: "on_hold" }, open_));
    await screen.findByText("Mon temps");
    expect(button("Reprendre l'intervention")).toBeNull();
  });

  it("offers nothing on an order someone else started, until the entry has its end", async () => {
    const refused = change({ situation: "not_ready", read: true, time_open_since: STARTED });
    await open(engine([refused], { status_code: "in_progress" }, open_));
    await screen.findByText("Mon temps");
    await waitFor(() => expect(button("Terminé")).toBeNull());
    for (const name of [
      "Mettre en pause",
      "Démarrer mon temps",
      "Arrêter seulement mon temps",
      "Ajouter du temps",
    ]) {
      expect(button(name), name).toBeNull();
    }
    expect(screen.queryByText("Mon temps (en cours)")).toBeNull();

    cleanup();
    resetBackStepsForTests();
    const ended = labour({ ended_at: "2026-12-23T09:00:00Z", hours_worked: 0.8 });
    await open(
      engine(
        [{ ...refused, time_open_since: null }],
        { status_code: "in_progress" },
        { list_labor: () => [ended] },
      ),
    );
    expect(await screen.findByRole("button", { name: "Terminé" })).toBeTruthy();
    expect(button("Démarrer mon temps")).toBeTruthy();
  });

  it("keeps the phone's version after a refused pause: the work can be resumed", async () => {
    await open(engine([change({ action: "pause", situation: null })], { status_code: "on_hold" }));
    expect(await screen.findByRole("button", { name: "Reprendre l'intervention" })).toBeTruthy();
    expect(button("Compris")).toBeTruthy();
  });
});
