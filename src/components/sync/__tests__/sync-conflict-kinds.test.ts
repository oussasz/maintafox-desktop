/**
 * Every conflict kind the sync centre explains has its text in French and in English (a missing
 * one would show the raw code).
 */
import { describe, expect, it } from "vitest";

import en from "@/i18n/en/shell.json";
import fr from "@/i18n/fr/shell.json";
import type { SyncConflictRecord } from "@shared/ipc-types";

import {
  COUNT_HISTORY_ENTITY_TYPES,
  KNOWN_APPLY_REASONS,
  KNOWN_CONFLICT_KINDS,
  KNOWN_WAIT_REASONS,
  PLANNING_CONFLICT_KINDS,
  RELIABILITY_DECISION_CONFLICT_KINDS,
  REVIEW_ONLY_CONFLICT_KINDS,
  SETTLED_AT_ORIGIN_CONFLICT_KINDS,
  clashingNumber,
  conflictActions,
  needsLockCheck,
} from "../sync-conflict-display";

describe("sync conflict kinds", () => {
  for (const [lang, shell] of [
    ["en", en],
    ["fr", fr],
  ] as const) {
    it(`are all explained in ${lang}`, () => {
      const kinds = (shell as { sync: { conflictKind: Record<string, string> } }).sync.conflictKind;
      const missing = [...KNOWN_CONFLICT_KINDS].filter((k) => !kinds[k]?.trim());
      expect(missing).toEqual([]);
    });

    it(`explain every refused-row reason and every wait in ${lang}`, () => {
      const sync = (
        shell as {
          sync: {
            applyReason: Record<string, string>;
            waiting: { own: Record<string, string>; state: Record<string, string> };
          };
        }
      ).sync;
      expect([...KNOWN_APPLY_REASONS].filter((k) => !sync.applyReason[k]?.trim())).toEqual([]);
      expect([...KNOWN_WAIT_REASONS, "other"].filter((k) => !sync.waiting.own[k]?.trim())).toEqual(
        [],
      );
      expect(
        ["conflict", "refused", "not_received", "ready", "chain_unresolved"].filter(
          (k) => !sync.waiting.state[k]?.trim(),
        ),
      ).toEqual([]);
    });
  }

  it("include the safety rules re-checked on a received row", () => {
    for (const code of [
      "LOTO_NOT_VERIFIED",
      "PERMIT_TWO_PERSON_VERIFY",
      "PERMIT_REQUIRED_TO_START",
      "QUALIFICATION_OVERRIDE_UNAUTHORISED",
      "SYNC_STATE_TIME_MISSING",
      "WO_PART_LINE_HAS_USE",
      "RCM_RUN_TO_FAILURE_CRITICAL",
      "WO_PERMIT_SAFETY_ORIGIN_CHANGED",
      "WO_DEPANNAGE_FACTS_INVALID",
      "WO_DEPANNAGE_VALIDATION_INVALID",
      "GRANT_BY_UNAUTHORISED_ADMIN",
      "INSP_ANOMALY_PERMIT_REVIEW_CLEARED",
      "INSP_ANOMALY_LINK_CHANGED",
      "INSP_ANOMALY_DECISION_INVALID",
      "WO_COMPLETION_GATE",
      "WO_CLOSE_GATE",
      "WO_TASK_AFTER_COMPLETION",
      "WO_FAILURE_DETAIL_AFTER_CLOSE",
      "WO_LABOUR_AFTER_CLOSE",
      "WO_TOOL_AFTER_CLOSE",
      "WO_VERIFICATION_WRONG_STATUS",
      "WO_SELF_VERIFICATION",
      "WO_VERIFIER_RECORDED_LABOUR",
      "WO_MANDATORY_TASK_REMOVED",
      "WO_CANCEL_PERMIT_GATE",
      "WO_EXECUTION_UNAUTHORISED",
      "WO_EXECUTION_AUTHOR_UNKNOWN",
      "WO_EXECUTION_UNAUTHORISED_APPLIED",
      "WO_EXECUTION_RIGHT_ENDED_SINCE",
      "WO_START_NOT_ACCEPTED",
      "WO_RESUME_NOT_ACCEPTED",
      "PM_CHANGE_UNAUTHORISED",
      "PM_CHANGE_AUTHOR_UNKNOWN",
      "PERMIT_ENDED_BEFORE_START",
      "PERMIT_ENDED_DURING_WORK",
    ]) {
      expect(KNOWN_CONFLICT_KINDS.has(code)).toBe(true);
    }
  });

  it("offer only keep this PC's plan and escalate on the planning four-eyes refusals", () => {
    const planning = [
      "PLANNING_WEEK_FROZEN",
      "PLANNING_BREAK_IN_APPROVAL_REQUIRED",
      "PLANNING_BREAK_IN_SELF_APPROVAL",
      "PLANNING_BREAK_IN_APPROVER_UNAUTHORISED",
      "PLANNING_BREAK_IN_UNSIGNED",
      "WEEK_UNFREEZE_UNDECIDED",
      "WEEK_UNFREEZE_SAME_PERSON",
      "WEEK_UNFREEZE_UNAUTHORISED",
    ];
    expect([...PLANNING_CONFLICT_KINDS].sort()).toEqual([...planning].sort());
    for (const kind of planning) {
      expect(KNOWN_CONFLICT_KINDS.has(kind)).toBe(true);
      expect(REVIEW_ONLY_CONFLICT_KINDS.has(kind)).toBe(false);
      for (const triage of [false, true]) {
        expect(conflictActions(kind, triage, "work_orders", null)).toEqual([
          "accept_local",
          "escalate",
        ]);
      }
    }
  });

  it("offer only keep this PC's decision and escalate on refused reliability decisions", () => {
    const kinds = [
      "DECISION_STATUS_REGRESSION",
      "DECISION_CONTENT_CHANGED",
      "DECISION_APPROVAL_UNSEALED",
      "DECISION_NOT_DESIGNATED_APPROVER",
      "DECISION_APPROVER_UNAUTHORISED",
      "DECISION_APPLIER_UNAUTHORISED",
    ];
    expect([...RELIABILITY_DECISION_CONFLICT_KINDS].sort()).toEqual([...kinds].sort());
    expect(KNOWN_WAIT_REASONS.has("SENDER_OUTDATED")).toBe(true);
    for (const kind of kinds) {
      expect(KNOWN_CONFLICT_KINDS.has(kind)).toBe(true);
      for (const triage of [false, true]) {
        expect(conflictActions(kind, triage, "reliability_study_decisions", null)).toEqual([
          "accept_local",
          "escalate",
        ]);
      }
    }
  });

  it("offer only escalate and dismiss on a review-only conflict (the server refuses the others)", () => {
    for (const kind of [
      "PERMIT_ENDED_BEFORE_START",
      "PERMIT_ENDED_DURING_WORK",
      "WO_EXECUTION_UNAUTHORISED_APPLIED",
      "WO_EXECUTION_RIGHT_ENDED_SINCE",
      "WO_START_NOT_ACCEPTED",
      "WO_RESUME_NOT_ACCEPTED",
    ]) {
      expect(REVIEW_ONLY_CONFLICT_KINDS.has(kind)).toBe(true);
      for (const triage of [false, true]) {
        expect(conflictActions(kind, triage, "work_orders", null)).toEqual(["escalate", "dismiss"]);
      }
    }
    // A count held for a second approval is settled where it is applied: no keep / take / dismiss.
    expect(SETTLED_AT_ORIGIN_CONFLICT_KINDS.has("COUNT_SELF_APPROVAL")).toBe(true);
    expect(conflictActions("COUNT_SELF_APPROVAL", false, "work_orders", null)).toEqual([
      "escalate",
    ]);
    expect(conflictActions("COUNT_SELF_APPROVAL", true, "work_orders", null)).toEqual([
      "retry_later",
      "escalate",
    ]);
    expect(conflictActions("CONCURRENT_EDIT", false, "work_orders", null)).toEqual([
      "accept_local",
      "accept_remote",
      "dismiss",
    ]);
    expect(conflictActions("CODE_CLASH", true, "work_orders", null)).toEqual([
      "renumber_local",
      "retry_later",
      "escalate",
      "dismiss",
    ]);
    expect(conflictActions("USERNAME_CLASH", false, "work_orders", null)).toEqual([
      "accept_remote",
      "dismiss",
    ]);
  });

  it("offer on a refused count movement or audit link what the server accepts (piece F)", () => {
    // Not held here, or not known: only escalate and dismiss (`refused_history_row_absent` in
    // src-tauri/src/sync/queries.rs refuses every other choice, retry later included).
    expect([...COUNT_HISTORY_ENTITY_TYPES].sort()).toEqual([
      "inventory_mutation_audit_links",
      "inventory_transactions",
    ]);
    for (const entity of COUNT_HISTORY_ENTITY_TYPES) {
      for (const triage of [false, true]) {
        for (const held of [false, null, undefined]) {
          expect(conflictActions("COUNT_APPROVAL_RECORD_INVALID", triage, entity, held)).toEqual([
            "escalate",
            "dismiss",
          ]);
        }
      }
      // Held here (a forged later version of a movement applied here): "keep mine" is the repair;
      // "take theirs" is always judged again and refused, so it is never offered.
      expect(conflictActions("COUNT_APPROVAL_RECORD_INVALID", false, entity, true)).toEqual([
        "accept_local",
        "escalate",
        "dismiss",
      ]);
      expect(conflictActions("COUNT_APPROVAL_RECORD_INVALID", true, entity, true)).toEqual([
        "accept_local",
        "retry_later",
        "escalate",
        "dismiss",
      ]);
    }
    // On the count line itself "take theirs" is the release path: the usual choices stay.
    expect(
      conflictActions("COUNT_APPROVAL_RECORD_INVALID", false, "inventory_count_lines", null),
    ).toEqual(["accept_local", "accept_remote", "dismiss"]);
    expect(
      conflictActions("COUNT_APPROVAL_RECORD_INVALID", true, "inventory_count_lines", null),
    ).toEqual(["accept_local", "accept_remote", "retry_later", "escalate", "dismiss"]);
    // Other kinds on the same history records are unchanged.
    for (const entity of COUNT_HISTORY_ENTITY_TYPES) {
      expect(conflictActions("CONCURRENT_EDIT", true, entity, null)).toEqual([
        "accept_local",
        "accept_remote",
        "retry_later",
        "escalate",
        "dismiss",
      ]);
      expect(conflictActions("COUNT_SELF_APPROVAL", false, entity, null)).toEqual(["escalate"]);
      expect(conflictActions("COUNT_APPROVAL_RECORD_CHANGED", false, entity, null)).toEqual([
        "accept_local",
        "accept_remote",
        "dismiss",
      ]);
    }
  });
});

describe("number clash", () => {
  const clash = (payload: Record<string, unknown>) =>
    ({
      conflict_type: "CODE_CLASH",
      inbound_payload_json: JSON.stringify(payload),
    }) as SyncConflictRecord;

  it("names the number of every numbered record type (L3-12: purchase documents)", () => {
    expect(clashingNumber(clash({ code: "OT-8AR2-0576" }))).toBe("OT-8AR2-0576");
    expect(clashingNumber(clash({ employee_code: "PER-8AR2-0003" }))).toBe("PER-8AR2-0003");
    expect(clashingNumber(clash({ req_number: "DA-8AR2-0001" }))).toBe("DA-8AR2-0001");
    expect(clashingNumber(clash({ po_number: "BC-8AR2-0002" }))).toBe("BC-8AR2-0002");
    expect(clashingNumber(clash({ gr_number: "BR-8AR2-0003" }))).toBe("BR-8AR2-0003");
    expect(clashingNumber(clash({ order_code: "REP-8AR2-0004" }))).toBe("REP-8AR2-0004");
    expect(clashingNumber(clash({ title: "no number" }))).toBeNull();
  });
});

describe("a lock recorded as taken off elsewhere (the server's rules, sync::queries)", () => {
  const removal = {
    lock: "MCC-1 breaker (L-12)",
    permit: "PTW-2026-000041",
    off_here: false,
    unknown_here: false,
    permit_ended_here: false,
    outdated: false,
    other_reports: [] as number[],
  };
  const choices = (triage: boolean, state: Partial<typeof removal>) =>
    conflictActions("PERMIT_REMOVAL_LOCK_NOT_REMOVED", triage, "permit_isolations", null, {
      ...removal,
      ...state,
    });

  it("is not dismissed while its permit is live and the lock not off here", () => {
    expect(choices(false, {})).toEqual(["accept_local", "accept_remote", "escalate"]);
    expect(choices(true, {})).toEqual(["accept_local", "accept_remote", "retry_later", "escalate"]);
  });

  it("has nothing to keep when the lock is unknown here", () => {
    expect(choices(false, { unknown_here: true })).toEqual(["accept_remote", "escalate"]);
    expect(choices(false, { unknown_here: true, permit_ended_here: true })).toEqual([
      "accept_remote",
      "escalate",
      "dismiss",
    ]);
  });

  it("is not replaced by a version older than the one applied here", () => {
    expect(choices(false, { outdated: true })).toEqual(["accept_local", "escalate"]);
    expect(choices(true, { outdated: true })).toEqual(["accept_local", "retry_later", "escalate"]);
    expect(choices(false, { outdated: true, permit_ended_here: true })).not.toContain(
      "accept_remote",
    );
  });

  it("offers the usual choices once the lock is off here or the permit has ended here", () => {
    const usual = conflictActions("CONCURRENT_EDIT", false, "permit_isolations", null);
    expect(choices(false, { off_here: true })).toEqual(usual);
    expect(choices(false, { permit_ended_here: true })).toEqual(usual);
  });

  it("asks for the check on site to keep it, unless the lock is off here too", () => {
    const card = (state: Partial<typeof removal>) =>
      ({ lock_removal: { ...removal, ...state } }) as SyncConflictRecord;
    expect(needsLockCheck(card({}), "accept_local")).toBe(true);
    expect(needsLockCheck(card({ permit_ended_here: true }), "accept_local")).toBe(true);
    expect(needsLockCheck(card({ off_here: true }), "accept_local")).toBe(false);
    expect(needsLockCheck(card({}), "escalate")).toBe(false);
    expect(needsLockCheck({ lock_removal: null } as SyncConflictRecord, "accept_local")).toBe(
      false,
    );
  });
});
