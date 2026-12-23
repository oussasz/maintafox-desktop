/**
 * Sync conflict review list — record named by its number (not uuid), a dialog with a required
 * reason before every choice, error with retry when the inbox cannot be loaded.
 */
import { readFileSync } from "node:fs";

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      opts && "record" in opts ? `${key}::${String(opts["record"])}` : key,
    i18n: { language: "fr", changeLanguage: vi.fn() },
  }),
}));

let canResolve = true;
vi.mock("@/hooks/use-permissions", () => ({
  usePermissions: () => ({
    can: () => canResolve,
    canAny: () => canResolve,
    isLoading: false,
  }),
}));

const mockRefresh = vi.fn();
const mockResolve = vi.fn();
let inbox: unknown[] = [];

vi.mock("@/stores/sync-orchestrator-store", () => ({
  useSyncOrchestratorStore: (sel: (s: unknown) => unknown) =>
    sel({
      conflictInbox: inbox,
      refreshInbox: mockRefresh,
      resolveConflictAction: mockResolve,
    }),
}));

import { SyncConflictList } from "../SyncConflictList";
import { CONFLICT_REASON_MIN } from "../sync-conflict-display";

const conflict = {
  id: 3,
  conflict_key: "k",
  source_scope: "tenant",
  source_batch_id: null,
  linked_outbox_id: null,
  linked_inbox_id: null,
  entity_type: "work_orders",
  entity_sync_id: "6f1c2a8e-uuid",
  operation: "update",
  conflict_type: "CONCURRENT_EDIT",
  local_payload_json: JSON.stringify({ code: "OT-2026-0144", title: "Pump repair" }),
  inbound_payload_json: JSON.stringify({ code: "OT-2026-0144", title: "Pump repair (B)" }),
  authority_side: "server",
  checkpoint_token: null,
  auto_resolution_policy: "manual",
  requires_operator_review: true,
  recommended_action: "accept_remote",
  status: "new",
  resolution_action: null,
  resolution_note: null,
  resolved_by_id: null,
  resolved_at: null,
  row_version: 2,
  local_row_version: 5,
  inbound_row_version: 6,
  created_at: "2026-10-16T08:00:00Z",
  updated_at: "2026-10-16T08:00:00Z",
};

beforeEach(() => {
  vi.clearAllMocks();
  inbox = [];
  canResolve = true;
});

describe("SyncConflictList", () => {
  it("names the record by its number and asks before taking the server's version", async () => {
    inbox = [conflict];
    mockRefresh.mockResolvedValue(undefined);
    mockResolve.mockResolvedValue(undefined);

    render(<SyncConflictList />);

    expect(await screen.findByText("OT-2026-0144")).toBeInTheDocument();
    expect(screen.getByText("sync.entity.work_orders")).toBeInTheDocument();
    // The uuid is only in the collapsed technical details, never in the record line.
    expect(screen.getByText(/6f1c2a8e-uuid/).closest("details")).not.toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /sync\.panel\.action\.accept_remote/ }));
    expect(await screen.findByText("sync.confirm.accept_remote::OT-2026-0144")).toBeInTheDocument();
    expect(mockResolve).not.toHaveBeenCalled();

    const confirmButtons = screen.getAllByRole("button", {
      name: "sync.panel.action.accept_remote",
    });
    const confirm = confirmButtons[confirmButtons.length - 1] as HTMLElement;
    // No reason yet: the choice cannot be confirmed.
    expect(confirm).toBeDisabled();
    fireEvent.change(screen.getByRole("textbox", { name: /sync.reason.label/ }), {
      target: { value: "  Server version checked with the planner \n" },
    });
    expect(confirm).toBeEnabled();
    fireEvent.click(confirm);
    await waitFor(() =>
      expect(mockResolve).toHaveBeenCalledWith({
        conflict_id: 3,
        expected_row_version: 2,
        action: "accept_remote",
        resolution_note: "Server version checked with the planner",
      }),
    );
  });

  it("says in plain words why a received row was refused, keeping the recorded error in the details", async () => {
    inbox = [
      {
        ...conflict,
        id: 12,
        entity_type: "pm_plan_versions",
        conflict_type: "MATERIALIZE_ERROR",
        local_payload_json: null,
        recommended_action: "escalate",
        detail_message: "NOT NULL constraint failed: pm_plan_versions.effective_from",
        reason: {
          code: "REQUIRED_MISSING",
          table: "pm_plan_versions",
          columns: ["effective_from"],
          rule: null,
        },
      },
    ];
    mockRefresh.mockResolvedValue(undefined);

    render(<SyncConflictList />);

    expect(
      await screen.findByText("sync.applyReason.REQUIRED_MISSING::sync.entity.pm_plan_versions"),
    ).toBeInTheDocument();
    expect(screen.getByText("sync.conflictNumber")).toBeInTheDocument();
    expect(screen.getByText("sync.applyReason.recordedText").closest("details")).not.toBeNull();
  });

  it("keeps the choice disabled while the reason is shorter than the minimum once trimmed", async () => {
    inbox = [conflict];
    mockRefresh.mockResolvedValue(undefined);

    render(<SyncConflictList />);

    fireEvent.click(await screen.findByRole("button", { name: "sync.panel.action.dismiss" }));
    const confirmButtons = screen.getAllByRole("button", { name: "sync.panel.action.dismiss" });
    const confirm = confirmButtons[confirmButtons.length - 1] as HTMLElement;
    const short = "x".repeat(CONFLICT_REASON_MIN - 1);
    fireEvent.change(screen.getByRole("textbox", { name: /sync.reason.label/ }), {
      target: { value: `   ${short}   ` },
    });
    expect(confirm).toBeDisabled();
    fireEvent.click(confirm);
    expect(mockResolve).not.toHaveBeenCalled();
    fireEvent.change(screen.getByRole("textbox", { name: /sync.reason.label/ }), {
      target: { value: `${short}y` },
    });
    expect(confirm).toBeEnabled();
  });

  it("shows an inbox load failure with retry instead of 'nothing to review'", async () => {
    mockRefresh.mockRejectedValueOnce({ code: "DB", message: "down" });

    render(<SyncConflictList />);

    expect(await screen.findByText("sync.inboxLoadError")).toBeInTheDocument();
    expect(screen.queryByText("sync.noConflicts")).not.toBeInTheDocument();

    mockRefresh.mockResolvedValueOnce(undefined);
    fireEvent.click(screen.getByRole("button", { name: "ds.state.retry" }));
    expect(await screen.findByText("sync.noConflicts")).toBeInTheDocument();
  });

  it("asks the reason for triage actions too", async () => {
    inbox = [conflict];
    mockRefresh.mockResolvedValue(undefined);
    mockResolve.mockResolvedValue(undefined);

    render(<SyncConflictList showTriageActions />);

    fireEvent.click(await screen.findByRole("button", { name: "sync.panel.action.retry_later" }));
    expect(await screen.findByText("sync.confirm.retry_later::OT-2026-0144")).toBeInTheDocument();
    expect(mockResolve).not.toHaveBeenCalled();
    fireEvent.change(screen.getByRole("textbox", { name: /sync.reason.label/ }), {
      target: { value: "Waiting for the other site's answer" },
    });
    const confirmButtons = screen.getAllByRole("button", {
      name: "sync.panel.action.retry_later",
    });
    fireEvent.click(confirmButtons[confirmButtons.length - 1] as HTMLElement);
    await waitFor(() =>
      expect(mockResolve).toHaveBeenCalledWith(
        expect.objectContaining({
          action: "retry_later",
          resolution_note: "Waiting for the other site's answer",
        }),
      ),
    );
  });

  it("explains a username created on two PCs and offers only to take the received account", async () => {
    inbox = [
      {
        ...conflict,
        entity_type: "user_accounts",
        conflict_type: "USERNAME_CLASH",
        recommended_action: "review",
        local_payload_json: null,
        inbound_payload_json: JSON.stringify({ username: "chef", display_name: "Chef" }),
      },
    ];
    mockRefresh.mockResolvedValue(undefined);

    render(<SyncConflictList />);

    expect(await screen.findByText("sync.conflictKind.USERNAME_CLASH")).toBeInTheDocument();
    expect(screen.getByText("sync.usernameClash")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /sync\.panel\.action\.accept_local/ }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /sync\.panel\.action\.accept_remote/ }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "sync.panel.action.dismiss" })).toBeInTheDocument();
  });

  it("names the count held back: its reference, its counter and when it was posted (Q12)", async () => {
    inbox = [
      {
        ...conflict,
        id: 21,
        entity_type: "inventory_count_lines",
        conflict_type: "COUNT_SELF_APPROVAL",
        recommended_action: "escalate",
        local_payload_json: null,
        count_hold: {
          session_code: "CC-2026-0007",
          counter: "Karim",
          posted_at: "2026-10-24T09:30:00Z",
        },
      },
      { ...conflict, id: 22 },
    ];
    mockRefresh.mockResolvedValue(undefined);

    render(<SyncConflictList />);

    expect(await screen.findByText("sync.countSettledAtOrigin")).toBeInTheDocument();
    // Once, for the held count only.
    expect(screen.getAllByText("sync.countHeldRecord")).toHaveLength(1);
    for (const lang of ["fr", "en"]) {
      const shell = JSON.parse(readFileSync(`src/i18n/${lang}/shell.json`, "utf8")) as {
        sync: { countHeldRecord: string };
      };
      for (const param of ["{{session}}", "{{counter}}", "{{postedAt}}"]) {
        expect(shell.sync.countHeldRecord).toContain(param);
      }
    }
  });

  it("shows the other PC's change time next to the freeze time here on a frozen-week card (CMMS Advisor 4)", async () => {
    inbox = [
      {
        ...conflict,
        id: 31,
        entity_type: "schedule_commitments",
        conflict_type: "PLANNING_WEEK_FROZEN",
        recommended_action: "escalate",
        planning_times: { changed_at: "2026-05-02T09:00:00Z", frozen_at: null },
      },
      { ...conflict, id: 32 },
    ];
    mockRefresh.mockResolvedValue(undefined);

    render(<SyncConflictList />);

    const changed = await screen.findByText("sync.planningTimes.changedAt");
    // Once, for the frozen-week card only, outside the collapsed technical details.
    expect(screen.getAllByText("sync.planningTimes.changedAt")).toHaveLength(1);
    expect(changed.closest("details")).toBeNull();
    const changedAt = changed.nextElementSibling;
    expect(changedAt?.textContent).not.toBe("");
    expect(changedAt?.textContent).not.toBe("sync.planningTimes.notRecorded");
    expect(changedAt?.textContent).toMatch(/2026|02\/05|05\/02/);
    const frozen = screen.getByText("sync.planningTimes.frozenAt");
    expect(frozen.nextElementSibling).toHaveTextContent("sync.planningTimes.notRecorded");
    for (const lang of ["fr", "en"]) {
      const shell = JSON.parse(readFileSync(`src/i18n/${lang}/shell.json`, "utf8")) as {
        sync: { planningTimes: Record<string, string> };
      };
      for (const key of ["changedAt", "frozenAt", "notRecorded"]) {
        expect(shell.sync.planningTimes[key], `${lang} ${key}`).toBeTruthy();
      }
    }
  });

  it("says who acted without the right, and whether it ended since, before, or was never held", async () => {
    const right = {
      author: "Amel",
      acted_at: "2026-05-02T09:00:00Z",
      ended: "crew",
      ended_at: "2026-05-03T09:00:00Z",
      before: false,
    };
    const card = {
      ...conflict,
      entity_type: "wo_state_transition_log",
      inbound_payload_json: null,
    };
    inbox = [
      {
        ...card,
        id: 41,
        conflict_type: "WO_EXECUTION_RIGHT_ENDED_SINCE",
        recommended_action: "dismiss",
        execution_right: right,
      },
      {
        ...card,
        id: 42,
        conflict_type: "WO_EXECUTION_UNAUTHORISED",
        execution_right: { ...right, before: true },
      },
      {
        ...card,
        id: 43,
        conflict_type: "WO_EXECUTION_UNAUTHORISED",
        execution_right: { ...right, before: true, ended: "never", ended_at: null },
      },
      { ...conflict, id: 44 },
    ];
    mockRefresh.mockResolvedValue(undefined);

    render(<SyncConflictList />);

    for (const story of ["endedSince", "endedBefore", "never"]) {
      const line = await screen.findByText(`sync.executionRight.${story}`);
      expect(line.closest("details")).toBeNull();
      expect(screen.getAllByText(`sync.executionRight.${story}`)).toHaveLength(1);
    }
    for (const lang of ["fr", "en"]) {
      const shell = JSON.parse(readFileSync(`src/i18n/${lang}/shell.json`, "utf8")) as {
        sync: { executionRight: Record<string, string | Record<string, string>> };
      };
      const texts = shell.sync.executionRight;
      for (const [story, params] of [
        ["endedSince", ["{{name}}", "{{actedAt}}", "{{endedAt}}", "{{what}}"]],
        ["endedBefore", ["{{name}}", "{{actedAt}}", "{{endedAt}}", "{{what}}"]],
        ["never", ["{{name}}", "{{actedAt}}"]],
      ] as const) {
        for (const param of params) expect(texts[story], `${lang} ${story}`).toContain(param);
      }
      expect(Object.keys(texts["what"] ?? {}).sort()).toEqual(["account", "crew", "role"]);
      expect(texts["dateNotRecorded"], lang).toBeTruthy();
    }
  });
});

describe.each([
  ["WO_START_NOT_ACCEPTED", "startNotAccepted"],
  ["WO_RESUME_NOT_ACCEPTED", "resumeNotAccepted"],
] as const)("%s", (kind, story) => {
  it("says whom to call, on which order, and only offers to dismiss", async () => {
    inbox = [
      {
        ...conflict,
        entity_type: "wo_state_transition_log",
        inbound_payload_json: null,
        conflict_type: kind,
        recommended_action: "dismiss",
        execution_right: {
          author: "Yacine",
          acted_at: "2026-12-23T08:10:00Z",
          ended: "not_accepted",
          ended_at: null,
          before: false,
        },
      },
    ];
    mockRefresh.mockResolvedValue(undefined);
    render(<SyncConflictList />);

    expect(await screen.findByText(`sync.${story}.title`)).toBeInTheDocument();
    const text = screen.getByText(`sync.${story}.text`);
    expect(text.closest("details")).toBeNull();
    expect(screen.queryByText(/sync\.executionRight/)).toBeNull();
    expect(screen.getByRole("button", { name: /dismiss/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /accept_/ })).toBeNull();
    for (const lang of ["fr", "en"]) {
      const shell = JSON.parse(readFileSync(`src/i18n/${lang}/shell.json`, "utf8")) as {
        sync: Record<typeof story, { title: string; text: string }>;
      };
      const { title, text: body } = shell.sync[story];
      expect(title.match(/\{\{\w+\}\}/g)).toEqual(["{{code}}", "{{name}}"]);
      expect(body.match(/\{\{\w+\}\}/g)).toEqual(["{{name}}", "{{code}}", "{{time}}"]);
    }
  });
});

describe("send again on the conflict itself (AU-44)", () => {
  it("is offered only in diagnostics, on a conflict holding an outgoing change, with sync.replay", async () => {
    inbox = [{ ...conflict, linked_outbox_id: 501 }];
    mockRefresh.mockResolvedValue(undefined);

    const { unmount } = render(<SyncConflictList showTriageActions />);
    expect(await screen.findByText("OT-2026-0144")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /sync\.replay\.action/ })).toBeInTheDocument();
    unmount();

    // Sync centre (no triage actions): no replay.
    const second = render(<SyncConflictList />);
    expect(await screen.findByText("OT-2026-0144")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /sync\.replay\.action/ })).toBeNull();
    second.unmount();

    // Nothing of this device to send again: no replay.
    inbox = [conflict];
    const third = render(<SyncConflictList showTriageActions />);
    expect(await screen.findByText("OT-2026-0144")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /sync\.replay\.action/ })).toBeNull();
    third.unmount();

    // Without sync.replay: no replay.
    inbox = [{ ...conflict, linked_outbox_id: 501 }];
    canResolve = false;
    render(<SyncConflictList showTriageActions />);
    expect(await screen.findByText("OT-2026-0144")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /sync\.replay\.action/ })).toBeNull();
  });
});

describe("send again follows the conflict rules (review of 0a3421b5)", () => {
  it.each([
    ["PERMIT_ENDED_BEFORE_START", "permits", undefined],
    ["PERMIT_ENDED_DURING_WORK", "permits", undefined],
    ["PLANNING_WEEK_FROZEN", "work_orders", undefined],
    ["COUNT_APPROVAL_RECORD_INVALID", "inventory_transactions", false],
  ])("is not offered on a %s conflict, which refuses retry later", async (kind, entity, held) => {
    inbox = [
      {
        ...conflict,
        conflict_type: kind,
        entity_type: entity,
        linked_outbox_id: 501,
        history_row_held: held,
      },
    ];
    mockRefresh.mockResolvedValue(undefined);
    render(<SyncConflictList showTriageActions />);
    expect(await screen.findByText("OT-2026-0144")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /sync\.replay\.action/ })).toBeNull();
  });

  it("is offered where retry later is (a count settled at its origin)", async () => {
    inbox = [{ ...conflict, conflict_type: "COUNT_SELF_APPROVAL", linked_outbox_id: 501 }];
    mockRefresh.mockResolvedValue(undefined);
    render(<SyncConflictList showTriageActions />);
    expect(await screen.findByText("OT-2026-0144")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /sync\.replay\.action/ })).toBeInTheDocument();
  });
});

describe("conflict reason minimum follows the server", () => {
  it("is MIN_REASON_CHARS, which resolve_sync_conflict checks", () => {
    const catalog = readFileSync("src-tauri/src/settings/catalog.rs", "utf8");
    const min = /pub const MIN_REASON_CHARS: usize = ([0-9]+);/.exec(catalog)?.[1];
    expect(CONFLICT_REASON_MIN).toBe(Number(min));
    const queries = readFileSync("src-tauri/src/sync/queries.rs", "utf8");
    const resolve = /pub async fn resolve_sync_conflict[\s\S]*?\r?\n\}\r?\n/.exec(queries)?.[0];
    expect(resolve).toContain("let min_reason = crate::settings::catalog::MIN_REASON_CHARS;");
  });

  it("without the right to resolve, shows the conflict read-only with no choice to make (AU-45)", async () => {
    inbox = [conflict];
    canResolve = false;
    mockRefresh.mockResolvedValue(undefined);

    render(<SyncConflictList showTriageActions />);

    expect(await screen.findByText("OT-2026-0144")).toBeInTheDocument();
    expect(screen.getByRole("note")).toHaveTextContent("sync.resolveNeedsRight");
    expect(screen.queryByRole("button", { name: /sync\.panel\.action\./ })).not.toBeInTheDocument();
  });
});

describe("a lock recorded as taken off elsewhere", () => {
  const card = {
    ...conflict,
    entity_type: "permit_isolations",
    conflict_type: "PERMIT_REMOVAL_LOCK_NOT_REMOVED",
    recommended_action: "review",
    lock_removal: {
      lock: "MCC-1 breaker (L-12)",
      permit: "PTW-2026-000041",
      off_here: false,
      unknown_here: false,
      permit_ended_here: false,
      outdated: false,
      other_reports: [],
    },
  };

  it("is kept only once the box is ticked, and the confirmation is sent", async () => {
    inbox = [card];
    mockRefresh.mockResolvedValue(undefined);
    mockResolve.mockResolvedValue(undefined);
    render(<SyncConflictList />);

    expect(await screen.findByTestId("conflict-lock-removal")).toHaveTextContent(
      "sync.lockRemoval.toCheck",
    );
    expect(screen.queryByRole("button", { name: "sync.panel.action.dismiss" })).toBeNull();

    const open = () =>
      fireEvent.click(
        screen.getAllByRole("button", { name: "sync.panel.action.accept_local" })[0] as HTMLElement,
      );
    open();
    const box = await screen.findByRole("checkbox", { name: "sync.confirm.lockChecked" });
    expect(box).not.toBeChecked();
    fireEvent.change(screen.getByRole("textbox", { name: /sync.reason.label/ }), {
      target: { value: "Cadenas vu sur place, bien posé" },
    });
    const confirm = screen
      .getAllByRole("button", { name: "sync.panel.action.accept_local" })
      .at(-1) as HTMLElement;
    expect(confirm).toBeDisabled();
    fireEvent.click(box);
    expect(confirm).toBeEnabled();
    fireEvent.click(confirm);
    await waitFor(() =>
      expect(mockResolve).toHaveBeenCalledWith({
        conflict_id: 3,
        expected_row_version: 2,
        action: "accept_local",
        resolution_note: "Cadenas vu sur place, bien posé",
        lock_checked_on_site: true,
        other_lock_reports: [],
      }),
    );

    // Opened again: the box is unticked.
    await waitFor(() => expect(screen.queryByRole("checkbox")).toBeNull());
    open();
    expect(await screen.findByRole("checkbox")).not.toBeChecked();
  });

  it("asks nothing more for the other choices", async () => {
    inbox = [card];
    mockRefresh.mockResolvedValue(undefined);
    render(<SyncConflictList />);
    fireEvent.click(await screen.findByRole("button", { name: "sync.panel.action.escalate" }));
    expect(await screen.findByRole("textbox")).toBeInTheDocument();
    expect(screen.queryByRole("checkbox")).toBeNull();
  });

  it("says what to do about a lock this PC does not know", async () => {
    inbox = [
      {
        ...card,
        recommended_action: "accept_local",
        lock_removal: { ...card.lock_removal, unknown_here: true },
      },
    ];
    mockRefresh.mockResolvedValue(undefined);
    render(<SyncConflictList />);
    expect(await screen.findByTestId("conflict-lock-removal")).toHaveTextContent(
      "sync.lockRemoval.unknownHere",
    );
    expect(screen.queryByRole("button", { name: /accept_local/ })).toBeNull();
    // A choice that is not offered is not recommended either.
    expect(screen.queryByText("sync.panel.recommended")).toBeNull();
  });

  it("is never recommended to be kept while it may be off", async () => {
    inbox = [{ ...card, conflict_type: "STALE_INBOUND", recommended_action: "accept_local" }];
    mockRefresh.mockResolvedValue(undefined);
    render(<SyncConflictList />);
    await screen.findByTestId("conflict-lock-removal");
    // Offered, without the mark of a recommended choice.
    expect(screen.getByRole("button", { name: "sync.panel.action.accept_local" })).toBeEnabled();
    expect(screen.queryByText("sync.panel.recommended")).toBeNull();
  });

  it("is settled with the other reports on the screen only, and says so", async () => {
    // Report 9 is open, but not in the list.
    inbox = [
      { ...card, lock_removal: { ...card.lock_removal, other_reports: [8, 9] } },
      { ...card, id: 8, lock_removal: { ...card.lock_removal, other_reports: [3, 9] } },
    ];
    mockRefresh.mockResolvedValue(undefined);
    mockResolve.mockResolvedValue(undefined);
    render(<SyncConflictList />);
    const keep = () => screen.getAllByRole("button", { name: "sync.panel.action.accept_local" });
    expect(await screen.findAllByTestId("conflict-lock-removal")).toHaveLength(2);
    fireEvent.click(keep()[0] as HTMLElement);
    fireEvent.click(await screen.findByRole("checkbox", { name: "sync.confirm.lockChecked" }));
    expect(screen.getByText("sync.confirm.lockOtherReports")).toBeInTheDocument();
    fireEvent.change(screen.getByRole("textbox", { name: /sync.reason.label/ }), {
      target: { value: "Cadenas vu sur place, bien posé" },
    });
    fireEvent.click(keep().at(-1) as HTMLElement);
    await waitFor(() =>
      expect(mockResolve).toHaveBeenCalledWith(
        expect.objectContaining({ lock_checked_on_site: true, other_lock_reports: [8] }),
      ),
    );
  });

  it("mentions no other report when none is on the screen", async () => {
    inbox = [{ ...card, lock_removal: { ...card.lock_removal, other_reports: [9] } }];
    mockRefresh.mockResolvedValue(undefined);
    render(<SyncConflictList />);
    fireEvent.click(await screen.findByRole("button", { name: "sync.panel.action.accept_local" }));
    expect(await screen.findByRole("checkbox")).toBeInTheDocument();
    expect(screen.queryByText("sync.confirm.lockOtherReports")).toBeNull();
  });

  it("does not say that nothing is sent when a newer report is settled with it", async () => {
    inbox = [
      { ...card, lock_removal: { ...card.lock_removal, outdated: true, other_reports: [8] } },
      { ...card, id: 8, lock_removal: { ...card.lock_removal, other_reports: [3] } },
    ];
    mockRefresh.mockResolvedValue(undefined);
    render(<SyncConflictList />);
    expect(await screen.findAllByText("sync.actionHelp.accept_local")).toHaveLength(2);
    fireEvent.click(
      screen.getAllByRole("button", {
        name: "sync.panel.action.accept_local",
      })[0] as HTMLElement,
    );
    expect(await screen.findByText(/^sync\.confirm\.accept_local::/)).toBeInTheDocument();
    expect(screen.queryByText("sync.confirm.lockKeptHere")).toBeNull();
  });

  it("says that nothing is sent when a newer version is applied here", async () => {
    inbox = [{ ...card, lock_removal: { ...card.lock_removal, outdated: true } }];
    mockRefresh.mockResolvedValue(undefined);
    render(<SyncConflictList />);
    expect(await screen.findByText("sync.confirm.lockKeptHere")).toBeInTheDocument();
    expect(screen.queryByText("sync.actionHelp.accept_local")).toBeNull();
    expect(screen.queryByRole("button", { name: /accept_remote/ })).toBeNull();
  });
});
