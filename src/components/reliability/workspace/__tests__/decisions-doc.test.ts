import { describe, expect, it } from "vitest";

import type { StudyDecision } from "@/services/reliability-study-service";
import { P, type PermissionName } from "@shared/rbac/permissions.generated";

import {
  BOARD_COLUMNS,
  DECISIONS_WIDGETS,
  type DecisionActions,
  type DecisionRights,
  appliedDecisions,
  boardColumnOf,
  canApplyDecision,
  canEditDecision,
  canManageDecisions,
  canRejectDecision,
  canWithdrawDecision,
  decisionActions,
  decisionCounts,
  defaultDecisionsLayout,
  designatedElsewhere,
  effectScale,
  groupByColumn,
  isMine,
  measuredChange,
  ownProposal,
  statusKey,
} from "../decisions-doc";
import { GRID } from "../rbd-doc";

import { ME, makeDecision, makeStudy } from "./decisions-fixture";

const ALL: PermissionName[] = [P.RAM_ANALYZE, P.RAM_MANAGE, P.PM_EDIT, P.OT_CREATE];

/** The rights of the person: only the listed rights are held; signed in as user 3 by default. */
function rights(
  grant: readonly PermissionName[] = ALL,
  over: { me?: number | null; status?: string } = {},
): DecisionRights {
  const held = new Set<string>(grant);
  return {
    can: (r) => held.has(r),
    me: over.me === undefined ? ME : over.me,
    study: makeStudy({ status: over.status ?? "active" }),
  };
}

const NOTHING: DecisionActions = {
  show: false,
  edit: false,
  awaitingApprover: false,
  approve: null,
  reject: null,
  apply: false,
  applyBlocked: null,
};

describe("four-eyes and rights rules (moved verbatim from the decision log step)", () => {
  interface Case {
    name: string;
    grant?: PermissionName[];
    me?: number | null;
    status?: string;
    d: Partial<StudyDecision>;
    expected: Partial<DecisionActions>;
  }
  const cases: Case[] = [
    {
      name: "an approver is offered Approve and Reject on someone else's open proposal",
      d: { proposed_by_id: 9 },
      expected: { show: true, approve: "button", reject: "reject" },
    },
    {
      name: "the proposer does not approve their own decision: a note, Withdraw and Edit instead",
      d: { proposed_by_id: ME },
      expected: { show: true, edit: true, approve: "ownProposal", reject: "withdraw" },
    },
    {
      name: "the proposer approves when the decision's site opted out of four-eyes",
      d: { proposed_by_id: ME, site_allows_self_approval: true },
      expected: { show: true, edit: true, approve: "button", reject: "withdraw" },
    },
    {
      name: "another person was designated: the approver only waits (no Approve, no Reject)",
      d: { proposed_by_id: 9, approver_id: 8, approver_name: "J. Lead" },
      expected: { show: true, awaitingApprover: true },
    },
    {
      name: "designated elsewhere, the proposer still withdraws their own proposal",
      d: { proposed_by_id: ME, approver_id: 8 },
      expected: { show: true, edit: true, awaitingApprover: true, reject: "withdraw" },
    },
    {
      name: "the designated approver is offered Approve",
      d: { proposed_by_id: 9, approver_id: ME },
      expected: { show: true, approve: "button", reject: "reject" },
    },
    {
      name: "a decision refused at synchronisation cannot be approved nor edited, only rejected",
      d: { proposed_by_id: 9, sync_refused_at: "2026-10-26T10:00:00Z" },
      expected: { show: true, reject: "reject" },
    },
    {
      name: "the proposer cannot edit a refused proposal but still withdraws it",
      d: { proposed_by_id: ME, sync_refused_at: "2026-10-26T10:00:00Z" },
      expected: { show: true, reject: "withdraw" },
    },
    {
      name: "a proposer with only the right they proposed with withdraws and edits, never approves",
      grant: [P.RAM_ANALYZE],
      d: { proposed_by_id: ME },
      expected: { show: true, edit: true, reject: "withdraw" },
    },
    {
      name: "a proposer with only the approve right withdraws but cannot edit",
      grant: [P.RAM_MANAGE],
      d: { proposed_by_id: ME },
      expected: { show: true, approve: "ownProposal", reject: "withdraw" },
    },
    {
      name: "without the approve right someone else's proposal offers nothing",
      grant: [P.RAM_ANALYZE],
      d: { proposed_by_id: 9 },
      expected: NOTHING,
    },
    {
      name: "without any ram right the proposer has nothing either",
      grant: [P.PM_EDIT, P.OT_CREATE],
      d: { proposed_by_id: ME },
      expected: NOTHING,
    },
    {
      name: "an archived study offers no action, not even withdrawing",
      status: "archived",
      d: { proposed_by_id: ME },
      expected: NOTHING,
    },
    {
      name: "an archived study offers no action on an approved decision",
      status: "archived",
      d: { status: "approved" },
      expected: NOTHING,
    },
    {
      name: "nobody is signed in: nothing is mine, a designated approver is someone else",
      me: null,
      d: { proposed_by_id: 9, approver_id: 8 },
      expected: { show: true, awaitingApprover: true },
    },
    {
      name: "nobody is signed in and the proposer is unknown: Approve is offered, no withdrawal",
      me: null,
      d: { proposed_by_id: null },
      expected: { show: true, approve: "button", reject: "reject" },
    },
    {
      name: "an approved one-off decision is applied with the right to create work orders",
      d: { status: "approved", action_kind: "one_off_wo" },
      expected: { show: true, apply: true },
    },
    {
      name: "without ot.create the work-order decision says which right is missing",
      grant: [P.RAM_MANAGE, P.RAM_ANALYZE, P.PM_EDIT],
      d: { status: "approved", action_kind: "one_off_wo" },
      expected: { show: true, applyBlocked: "wo_create" },
    },
    {
      name: "an approved PM interval is applied with the right to edit preventive plans",
      d: { status: "approved", action_kind: "pm_interval" },
      expected: { show: true, apply: true },
    },
    {
      name: "without pm.edit the PM-interval decision says which right is missing",
      grant: [P.RAM_MANAGE, P.RAM_ANALYZE, P.OT_CREATE],
      d: { status: "approved", action_kind: "pm_interval" },
      expected: { show: true, applyBlocked: "pm_edit" },
    },
    {
      name: "an approved decision refused at synchronisation is neither applied nor explained",
      d: { status: "approved", sync_refused_at: "2026-10-26T10:00:00Z" },
      expected: { show: true },
    },
    {
      name: "a decided decision offers no approve, reject or edit",
      d: { status: "applied", proposed_by_id: ME },
      expected: { show: true },
    },
    {
      name: "a rejected decision offers nothing",
      d: { status: "rejected", proposed_by_id: ME },
      expected: { show: true },
    },
  ];

  it.each(cases)("$name", ({ grant, me, status, d, expected }) => {
    const over: { me?: number | null; status?: string } = {};
    if (me !== undefined) over.me = me;
    if (status !== undefined) over.status = status;
    const r = rights(grant, over);
    expect(decisionActions(r, makeDecision(d))).toEqual({ ...NOTHING, ...expected });
  });

  it("canManage needs the approve right and an active study", () => {
    expect(canManageDecisions(rights([P.RAM_MANAGE]))).toBe(true);
    expect(canManageDecisions(rights([P.RAM_ANALYZE]))).toBe(false);
    expect(canManageDecisions(rights([P.RAM_MANAGE], { status: "archived" }))).toBe(false);
  });

  it("designatedElsewhere only when an approver other than me was designated", () => {
    const r = rights();
    expect(designatedElsewhere(r, makeDecision({ approver_id: null }))).toBe(false);
    expect(designatedElsewhere(r, makeDecision({ approver_id: ME }))).toBe(false);
    expect(designatedElsewhere(r, makeDecision({ approver_id: 8 }))).toBe(true);
    expect(designatedElsewhere(rights(ALL, { me: null }), makeDecision({ approver_id: 8 }))).toBe(
      true,
    );
  });

  it("ownProposal is four-eyes: mine, unless the site opted out", () => {
    const r = rights();
    expect(ownProposal(r, makeDecision({ proposed_by_id: ME }))).toBe(true);
    expect(
      ownProposal(r, makeDecision({ proposed_by_id: ME, site_allows_self_approval: true })),
    ).toBe(false);
    expect(ownProposal(r, makeDecision({ proposed_by_id: 9 }))).toBe(false);
    expect(ownProposal(r, makeDecision({ proposed_by_id: null }))).toBe(false);
    expect(ownProposal(rights(ALL, { me: null }), makeDecision({ proposed_by_id: null }))).toBe(
      false,
    );
  });

  it("canWithdraw: my own undecided proposal, with a ram right, on an active study", () => {
    const mine = makeDecision({ proposed_by_id: ME });
    expect(canWithdrawDecision(rights(), mine)).toBe(true);
    expect(canWithdrawDecision(rights([P.RAM_ANALYZE]), mine)).toBe(true);
    expect(canWithdrawDecision(rights([P.RAM_MANAGE]), mine)).toBe(true);
    expect(canWithdrawDecision(rights([P.PM_EDIT]), mine)).toBe(false);
    expect(canWithdrawDecision(rights(ALL, { status: "archived" }), mine)).toBe(false);
    expect(canWithdrawDecision(rights(), makeDecision({ proposed_by_id: 9 }))).toBe(false);
    expect(
      canWithdrawDecision(rights(), makeDecision({ proposed_by_id: ME, status: "approved" })),
    ).toBe(false);
  });

  it("canEdit: withdrawable, with the analyse right, not refused at synchronisation", () => {
    const mine = makeDecision({ proposed_by_id: ME });
    expect(canEditDecision(rights(), mine)).toBe(true);
    expect(canEditDecision(rights([P.RAM_MANAGE]), mine)).toBe(false);
    expect(
      canEditDecision(rights(), makeDecision({ proposed_by_id: ME, sync_refused_at: "x" })),
    ).toBe(false);
  });

  it("canReject: the approver unless designated elsewhere, or the proposer withdrawing", () => {
    expect(canRejectDecision(rights(), makeDecision())).toBe(true);
    expect(canRejectDecision(rights(), makeDecision({ approver_id: 8 }))).toBe(false);
    expect(canRejectDecision(rights(), makeDecision({ approver_id: 8, proposed_by_id: ME }))).toBe(
      true,
    );
    expect(canRejectDecision(rights(), makeDecision({ status: "approved" }))).toBe(false);
    expect(canRejectDecision(rights([P.RAM_ANALYZE]), makeDecision())).toBe(false);
  });

  it("canApply follows the module the decision writes in", () => {
    const pm = makeDecision({ action_kind: "pm_interval" });
    const wo = makeDecision({ action_kind: "one_off_wo" });
    expect(canApplyDecision(rights([P.PM_EDIT]), pm)).toBe(true);
    expect(canApplyDecision(rights([P.OT_CREATE]), pm)).toBe(false);
    expect(canApplyDecision(rights([P.OT_CREATE]), wo)).toBe(true);
    expect(canApplyDecision(rights([P.PM_EDIT]), wo)).toBe(false);
  });

  it("isMine and statusKey: a rejection by the proposer reads as a withdrawal", () => {
    expect(isMine(rights(), null)).toBe(false);
    expect(isMine(rights(), makeDecision({ proposed_by_id: ME }))).toBe(true);
    expect(isMine(rights(), makeDecision({ proposed_by_id: 9 }))).toBe(false);
    expect(isMine(rights(), makeDecision({ proposed_by_id: null }))).toBe(false);
    expect(
      statusKey(makeDecision({ status: "rejected", proposed_by_id: 9, decided_by_id: 9 })),
    ).toBe("withdrawn");
    expect(
      statusKey(makeDecision({ status: "rejected", proposed_by_id: 9, decided_by_id: 8 })),
    ).toBe("rejected");
    expect(statusKey(makeDecision({ status: "rejected", proposed_by_id: null }))).toBe("rejected");
    expect(
      statusKey(makeDecision({ status: "approved", proposed_by_id: 9, decided_by_id: 9 })),
    ).toBe("approved");
  });
});

describe("board, counts and effects", () => {
  const decisions = [
    makeDecision({ id: 1, status: "proposed" }),
    makeDecision({ id: 2, status: "proposed", proposed_by_id: ME }),
    makeDecision({ id: 3, status: "proposed", approver_id: 8 }),
    makeDecision({ id: 4, status: "proposed", sync_refused_at: "x" }),
    makeDecision({ id: 5, status: "approved", self_approved: true }),
    makeDecision({
      id: 6,
      status: "applied",
      effect: {
        state: "measured",
        mtbf_before: 1000,
        mtbf_after: 1200,
        after_is_lower_bound: false,
        change: 0.2,
        failures_after: 1,
        hours_after: 5000,
      },
    }),
    makeDecision({ id: 7, status: "applied" }),
    makeDecision({ id: 8, status: "rejected" }),
  ];

  it("puts rejected and withdrawn decisions in the closed column", () => {
    expect(BOARD_COLUMNS).toEqual(["proposed", "approved", "applied", "closed"]);
    expect(boardColumnOf(makeDecision({ status: "rejected" }))).toBe("closed");
    expect(boardColumnOf(makeDecision({ status: "something_new" }))).toBe("closed");
    const by = groupByColumn(decisions);
    expect(by.proposed.map((d) => d.id)).toEqual([1, 2, 3, 4]);
    expect(by.approved.map((d) => d.id)).toEqual([5]);
    expect(by.applied.map((d) => d.id)).toEqual([6, 7]);
    expect(by.closed.map((d) => d.id)).toEqual([8]);
  });

  it("counts what waits for my approval with the same rule as the Approve button", () => {
    expect(decisionCounts(rights(), decisions)).toEqual({
      proposed: 4,
      approved: 1,
      applied: 2,
      closed: 1,
      // Not my own (2), not designated elsewhere (3), not refused (4).
      awaitingMe: 1,
      syncRefused: 1,
      selfApproved: 1,
    });
    expect(decisionCounts(rights([P.RAM_ANALYZE]), decisions).awaitingMe).toBe(0);
    expect(decisionCounts(rights(ALL, { status: "archived" }), decisions).awaitingMe).toBe(0);
  });

  it("measures the effect of applied decisions only", () => {
    expect(appliedDecisions(decisions).map((d) => d.id)).toEqual([6, 7]);
    expect(measuredChange(decisions[5] as StudyDecision)).toBe(0.2);
    expect(measuredChange(decisions[6] as StudyDecision)).toBeNull();
    expect(effectScale(appliedDecisions(decisions))).toBe(0.2);
    // A floor keeps the bars finite when nothing is measured.
    expect(effectScale([])).toBe(0.01);
  });
});

describe("default layout", () => {
  it("fits 49 cells wide with each card at least at its minimum", () => {
    const layout = defaultDecisionsLayout();
    expect(layout.widgets.map((w) => w.kind)).toEqual(["board", "summary", "effects"]);
    const right = Math.max(...layout.widgets.map((w) => w.x + w.w)) / GRID;
    expect(right).toBeLessThanOrEqual(49);
    for (const w of layout.widgets) {
      expect(w.w).toBeGreaterThanOrEqual(DECISIONS_WIDGETS[w.kind].min.w);
      expect(w.h).toBeGreaterThanOrEqual(DECISIONS_WIDGETS[w.kind].min.h);
    }
  });
});
