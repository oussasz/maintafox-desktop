/**
 * Cycle position — where a record stands in the lifecycle of its module, for the "cycle progress"
 * mark of a workflow status (`StatusChip kind="cycle"`).
 *
 * No new order is invented here: every `main` list is the module's own status order (the Rust
 * state machine / the service's ordered list it is checked against in `cycle.test.ts`). A status
 * that is not on the main path takes one of three places:
 * - `held`: the record waits at a step of the main path (on hold for parts or a shutdown, returned
 *   for clarification, deferred …) — it keeps that step's position and turns amber;
 * - `blocked`: held at a step because it is out of order (a suspended permit) — same position, red;
 * - `ended`: the cycle stopped without completing (cancelled, failed, expired, missed …) — red, full;
 * - `retired`: the cycle finished without an outcome to celebrate (superseded, scrapped, a rejected
 *   study decision …) — grey, full.
 *
 * Fill colours: blue while in progress, green when done, amber when waiting, red when suspended or
 * stopped (red is only for out of service, failed, expired, cancelled, suspended, revalidation
 * required — every state where the work must stop), grey when retired.
 */

export const CYCLE_SEGMENTS = 5;

export type CycleState = "progress" | "done" | "held" | "blocked" | "retired";

export interface CycleFlow {
  /** Ordered statuses of the normal path, first to last. */
  main: readonly string[];
  /** Statuses of `main` that mean "done" (green). Default: the last one. */
  done?: readonly string[];
  /** Status → the `main` status it is waiting at (amber). */
  held?: Readonly<Record<string, string>>;
  /** Status → the `main` status it is suspended at (red). */
  blocked?: Readonly<Record<string, string>>;
  /** Statuses where the cycle stopped without completing. */
  ended?: readonly string[];
  /** Statuses where the cycle finished with nothing to celebrate (shown grey). */
  retired?: readonly string[];
  /** Other spellings of a `main` status (legacy codes). */
  alias?: Readonly<Record<string, string>>;
}

export interface CyclePosition {
  /** Filled segments, 1…CYCLE_SEGMENTS. */
  filled: number;
  state: CycleState;
}

export const CYCLE_FLOWS = {
  /** Work order — `wo::workflow::state_machine::WoStatus` (= `WoStatusSchema`). */
  wo: {
    main: ["draft", "planning", "ready", "in_progress", "completed", "closed"],
    done: ["completed", "closed"],
    held: {
      on_hold: "in_progress",
      paused: "in_progress",
      waiting_for_prerequisite: "planning",
    },
    ended: ["cancelled"],
    alias: {
      awaiting_approval: "planning",
      planned: "planning",
      released: "ready",
      ready_to_schedule: "ready",
      assigned: "ready",
      mechanically_complete: "completed",
      technically_verified: "completed",
    },
  },
  /** Intervention request — `di::domain::DiStatus` (7 states, `DI_OPEN_STATUSES` + closed). */
  di: {
    main: ["submitted", "in_review", "awaiting_approval", "approved", "closed"],
    held: { returned_for_clarification: "in_review", deferred: "awaiting_approval" },
  },
  /** Work permit (PTW / LOTO) — the backend transition table, `src-tauri/src/permit/queries.rs` (`WP_STATUSES`, `assert_transition_set_status`). */
  permit: {
    main: ["draft", "pending_review", "approved", "issued", "active", "closed"],
    // Both mean "the work must stop": the permit no longer covers it until it is lifted / revalidated.
    blocked: { suspended: "active", revalidation_required: "active" },
    ended: ["cancelled", "expired"],
    alias: { handed_back: "closed" },
  },
  /** Requisition / purchase order / goods receipt — procurement FSM. */
  procurement: {
    main: ["DRAFT", "SUBMITTED", "APPROVED", "PARTIALLY_RECEIVED", "RECEIVED", "CLOSED"],
    done: ["RECEIVED", "CLOSED"],
    ended: ["REJECTED", "CANCELLED"],
    alias: { RECEIVED_CLOSED: "CLOSED" },
  },
  /** Send-for-repair order. */
  repairable: {
    main: ["REQUESTED", "RELEASED", "SENT_FOR_REPAIR", "RETURNED_FROM_REPAIR", "CLOSED"],
    ended: ["CANCELLED"],
    retired: ["SCRAPPED"],
  },
  /** Stock reservation. */
  reservation: {
    main: ["active", "partial", "consumed"],
    retired: ["released"],
  },
  /** Cycle-count session. */
  count: {
    main: ["draft", "counting", "submitted", "approved", "posted"],
    held: { reversed: "posted" },
    ended: ["cancelled"],
  },
  /** PM occurrence. */
  pmOccurrence: {
    main: [
      "forecasted",
      "generated",
      "ready_for_scheduling",
      "scheduled",
      "in_progress",
      "completed",
    ],
    held: { deferred: "scheduled" },
    ended: ["cancelled", "missed"],
  },
  /** PM plan lifecycle. */
  pmPlan: {
    main: ["draft", "proposed", "approved", "active"],
    done: [],
    held: { suspended: "active" },
    retired: ["retired"],
  },
  /** PM plan version. */
  pmVersion: {
    main: ["draft", "published"],
    retired: ["superseded"],
  },
  /** Inspection round — `ROUND_STATUSES` (backend order). */
  round: {
    main: [
      "scheduled",
      "released",
      "in_progress",
      "completed",
      "completed_with_findings",
      "reviewed",
    ],
    done: ["completed", "completed_with_findings", "reviewed"],
    ended: ["missed", "cancelled"],
  },
  /** Anomaly found by an inspection. */
  anomaly: {
    main: ["open", "triaged", "resolved"],
    held: { deferred: "triaged" },
    ended: ["cancelled"],
  },
  /** Report run (Analytics → History). */
  report: {
    main: ["pending", "running", "success"],
    ended: ["failed"],
  },
  /** Reliability study decision. */
  decision: {
    main: ["proposed", "approved", "applied"],
    retired: ["rejected"],
  },
  /** Corrective action of a repeat-failure analysis. */
  correctiveAction: {
    main: ["open", "done"],
    ended: ["cancelled"],
  },
  /** Training attendance of one person in a session. */
  training: {
    main: ["registered", "attended", "passed"],
    ended: ["failed", "no_show"],
  },
  /** Referential set version. */
  referenceSet: {
    main: ["draft", "validated", "published"],
    retired: ["superseded"],
  },
  /** Budget version. */
  budgetVersion: {
    main: ["draft", "submitted", "approved", "frozen", "closed"],
    done: ["frozen", "closed"],
    retired: ["superseded"],
  },
  /** Budget variance review. */
  varianceReview: {
    main: ["open", "in_review", "actioned", "accepted", "closed"],
    done: ["accepted", "closed"],
  },
  /** Cost settlement. */
  settlement: {
    main: ["pending", "posted"],
    retired: ["reversed"],
  },
} as const satisfies Record<string, CycleFlow>;

export type CycleFlowId = keyof typeof CYCLE_FLOWS;

/** Filled segments of step `index` (0-based) of `count` steps, spread over the 5 segments. */
export function segmentsFor(index: number, count: number): number {
  if (count <= 1) return CYCLE_SEGMENTS;
  return Math.min(CYCLE_SEGMENTS, Math.max(1, Math.ceil(((index + 1) * CYCLE_SEGMENTS) / count)));
}

/**
 * Position of `code` in `flow`; `null` for an unknown status (the caller then falls back to the
 * flag treatment, never a made-up position).
 */
export function cyclePosition(
  flow: CycleFlowId,
  code: string | null | undefined,
): CyclePosition | null {
  if (!code) return null;
  const f: CycleFlow = CYCLE_FLOWS[flow];
  const main = f.main;
  const done = f.done ?? [main[main.length - 1] as string];
  const step = (c: string): number => main.indexOf(c);
  const resolved = f.alias?.[code] ?? code;

  const i = step(resolved);
  if (i >= 0) {
    const isDone = done.includes(resolved);
    const filled = segmentsFor(i, main.length);
    // Only a finished record shows a full bar: a live one (an active permit) stays one short of it.
    return {
      filled: isDone ? filled : Math.min(CYCLE_SEGMENTS - 1, filled),
      state: isDone ? "done" : "progress",
    };
  }
  // Held or suspended at a step: never full, so it cannot be mistaken for a stopped (cancelled, expired) record.
  const heldAt = f.held?.[code];
  if (heldAt) {
    return {
      filled: Math.min(CYCLE_SEGMENTS - 1, segmentsFor(step(heldAt), main.length)),
      state: "held",
    };
  }
  const blockedAt = f.blocked?.[code];
  if (blockedAt) {
    return {
      filled: Math.min(CYCLE_SEGMENTS - 1, segmentsFor(step(blockedAt), main.length)),
      state: "blocked",
    };
  }
  if (f.ended?.includes(code)) return { filled: CYCLE_SEGMENTS, state: "blocked" };
  if (f.retired?.includes(code)) return { filled: CYCLE_SEGMENTS, state: "retired" };
  return null;
}
