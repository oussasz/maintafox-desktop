/**
 * The cards of the decisions canvas and where they sit at first: the board of the decision register
 * (one column per status) is the large card at the left, the counts and the measured effects in a
 * column on its right. Sizes are in grid cells; the whole layout is 49 × 22 cells, which the canvas
 * fits to the window when the tab opens.
 *
 * Also the pure rules of the register, MOVED unchanged from the step this replaced (they are the
 * four-eyes and rights rules of the decision log, so they stay here, in one place, with their
 * tests): who may edit, approve, reject, withdraw or apply a decision, and what the screen says
 * when someone may not. They take the rights of the person (`can`), who they are (`me`) and the
 * study, and decide nothing else; the backend still enforces every one of them.
 */
import type { ReliabilityStudy, StudyDecision } from "@/services/reliability-study-service";
import { P, type PermissionName } from "@shared/rbac/permissions.generated";

import { type DocCardSpec, defaultDocLayout } from "./doc-layout";
import type { GraphLayout, WidgetSpecs } from "./graph-layout";
import { GRID } from "./rbd-doc";

export type DecisionsWidgetKind = "board" | "summary" | "effects";
export const DECISIONS_WIDGET_KINDS: readonly DecisionsWidgetKind[] = [
  "board",
  "summary",
  "effects",
];

export const DECISIONS_WIDGETS: WidgetSpecs<DecisionsWidgetKind> = {
  board: { min: { w: 24 * GRID, h: 10 * GRID }, size: { w: 31 * GRID, h: 24 * GRID } },
  summary: { min: { w: 14 * GRID, h: 8 * GRID }, size: { w: 17 * GRID, h: 15 * GRID } },
  effects: { min: { w: 14 * GRID, h: 6 * GRID }, size: { w: 17 * GRID, h: 8 * GRID } },
};

const DEFAULT_CARDS: readonly DocCardSpec<DecisionsWidgetKind>[] = [
  { kind: "board", col: 0, row: 0 },
  { kind: "summary", col: 32, row: 0 },
  { kind: "effects", col: 32, row: 16 },
];

export type DecisionsLayout = GraphLayout<DecisionsWidgetKind>;

/** The layout a decisions canvas opens with. */
export function defaultDecisionsLayout(): DecisionsLayout {
  return defaultDocLayout(DECISIONS_WIDGETS, DEFAULT_CARDS);
}

// ---------------------------------------------------------------------------------------------
// Rights and four-eyes rules (moved verbatim from StudyDecisionsStep; no change of behaviour).
// ---------------------------------------------------------------------------------------------

/** What the rules need to know: the rights of the person, who they are, and the study. */
export interface DecisionRights {
  can: (right: PermissionName) => boolean;
  /** User id of the signed-in person (null when unknown). */
  me: number | null;
  study: Pick<ReliabilityStudy, "status">;
}

/** An archived study is a record: its decisions are no longer approved, rejected or applied. */
export const canManageDecisions = (r: DecisionRights): boolean =>
  r.can(P.RAM_MANAGE) && r.study.status === "active";

/**
 * Applying also writes in another module: a new preventive interval needs pm.edit, any other
 * decision creates a work order (ot.create). Without that right the decision says so.
 */
export const canApplyDecision = (r: DecisionRights, d: StudyDecision): boolean =>
  d.action_kind === "pm_interval" ? r.can(P.PM_EDIT) : r.can(P.OT_CREATE);

/** Another person was designated: only they approve or reject. */
export const designatedElsewhere = (r: DecisionRights, d: StudyDecision): boolean =>
  d.approver_id != null && d.approver_id !== r.me;

/** Four-eyes: the proposer does not approve their own decision, unless its site opted out. */
export const ownProposal = (r: DecisionRights, d: StudyDecision): boolean =>
  !d.site_allows_self_approval && d.proposed_by_id != null && d.proposed_by_id === r.me;

/**
 * The proposer may withdraw their own proposal until it is decided, whoever was designated to
 * approve it (owner decision D10): with the right they proposed with, or the approve right.
 */
export const canWithdrawDecision = (r: DecisionRights, d: StudyDecision): boolean =>
  d.status === "proposed" &&
  d.proposed_by_id != null &&
  d.proposed_by_id === r.me &&
  (r.can(P.RAM_ANALYZE) || r.can(P.RAM_MANAGE)) &&
  r.study.status === "active";

/** The proposer edits a proposal not yet decided (a corrected one replaces it). */
export const canEditDecision = (r: DecisionRights, d: StudyDecision): boolean =>
  canWithdrawDecision(r, d) && r.can(P.RAM_ANALYZE) && d.sync_refused_at == null;

/** Reject (as the approver) or withdraw (as the proposer). */
export const canRejectDecision = (r: DecisionRights, d: StudyDecision): boolean =>
  d.status === "proposed" &&
  ((canManageDecisions(r) && !designatedElsewhere(r, d)) || canWithdrawDecision(r, d));

/** The proposer's own rejection is a withdrawal: "Retirer", shown "Retirée" once done. */
export const isMine = (r: DecisionRights, d: StudyDecision | null): boolean =>
  d != null && d.proposed_by_id != null && d.proposed_by_id === r.me;

/** The key of the status the person reads: a rejection by its own proposer is "withdrawn". */
export const statusKey = (d: StudyDecision): string =>
  d.status === "rejected" && d.proposed_by_id != null && d.decided_by_id === d.proposed_by_id
    ? "withdrawn"
    : d.status;

/** What the action area of a decision offers this person; every field is one rule above. */
export interface DecisionActions {
  /** The person can act on decisions at all (approver rights, or the proposer's withdrawal). */
  show: boolean;
  edit: boolean;
  /** "Awaiting <approver>": another person was designated. */
  awaitingApprover: boolean;
  /** The Approve button, or the note that the proposer does not approve their own decision. */
  approve: "button" | "ownProposal" | null;
  /** Reject (approver) or Withdraw (the proposer's own rejection). */
  reject: "reject" | "withdraw" | null;
  apply: boolean;
  /** An approved decision the person may not apply: which right is missing. */
  applyBlocked: "pm_edit" | "wo_create" | null;
}

export function decisionActions(r: DecisionRights, d: StudyDecision): DecisionActions {
  const manage = canManageDecisions(r);
  const approvable = manage && d.status === "proposed" && d.sync_refused_at == null;
  const applicable = manage && d.status === "approved" && d.sync_refused_at == null;
  return {
    show: manage || canWithdrawDecision(r, d),
    edit: canEditDecision(r, d),
    awaitingApprover: manage && d.status === "proposed" && designatedElsewhere(r, d),
    approve:
      approvable && !designatedElsewhere(r, d)
        ? ownProposal(r, d)
          ? "ownProposal"
          : "button"
        : null,
    reject: canRejectDecision(r, d) ? (isMine(r, d) ? "withdraw" : "reject") : null,
    apply: applicable && canApplyDecision(r, d),
    applyBlocked:
      applicable && !canApplyDecision(r, d)
        ? d.action_kind === "pm_interval"
          ? "pm_edit"
          : "wo_create"
        : null,
  };
}

// ---------------------------------------------------------------------------------------------
// Board, counts and effects (what the cards of the canvas show).
// ---------------------------------------------------------------------------------------------

/** Columns of the board: a rejected or withdrawn decision is closed. */
export type BoardColumn = "proposed" | "approved" | "applied" | "closed";
export const BOARD_COLUMNS: readonly BoardColumn[] = ["proposed", "approved", "applied", "closed"];

export function boardColumnOf(d: StudyDecision): BoardColumn {
  return d.status === "proposed" || d.status === "approved" || d.status === "applied"
    ? d.status
    : "closed";
}

export function groupByColumn(
  decisions: readonly StudyDecision[],
): Record<BoardColumn, StudyDecision[]> {
  const out: Record<BoardColumn, StudyDecision[]> = {
    proposed: [],
    approved: [],
    applied: [],
    closed: [],
  };
  for (const d of decisions) out[boardColumnOf(d)].push(d);
  return out;
}

export interface DecisionCounts {
  proposed: number;
  approved: number;
  applied: number;
  closed: number;
  /** Proposed decisions this person is offered the Approve button on. */
  awaitingMe: number;
  syncRefused: number;
  selfApproved: number;
}

export function decisionCounts(
  r: DecisionRights,
  decisions: readonly StudyDecision[],
): DecisionCounts {
  const by = groupByColumn(decisions);
  return {
    proposed: by.proposed.length,
    approved: by.approved.length,
    applied: by.applied.length,
    closed: by.closed.length,
    awaitingMe: decisions.filter((d) => decisionActions(r, d).approve === "button").length,
    syncRefused: decisions.filter((d) => d.sync_refused_at != null).length,
    selfApproved: decisions.filter((d) => d.self_approved).length,
  };
}

/** The applied decisions, whose effect on the MTBF is measured once enough time has passed. */
export const appliedDecisions = (decisions: readonly StudyDecision[]): StudyDecision[] =>
  decisions.filter((d) => d.status === "applied");

/** A measured effect: the change of the MTBF (a fraction), else null (not measured yet). */
export const measuredChange = (d: StudyDecision): number | null =>
  d.effect.state === "measured" && d.effect.change != null ? d.effect.change : null;

/** Largest absolute change among the decisions: the bars of the effects card are drawn against it. */
export function effectScale(decisions: readonly StudyDecision[]): number {
  return Math.max(0.01, ...decisions.map((d) => Math.abs(measuredChange(d) ?? 0)));
}
