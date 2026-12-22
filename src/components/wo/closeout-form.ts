/**
 * Close-out form of a work order (failure coding, root cause, corrective action, service cost):
 * what the screen shows, what a save stores, and whether a close-out field was changed elsewhere
 * since the form was loaded (AU-18).
 *
 * A save is checked against the work-order version the form was loaded at. That version also
 * moves for changes that are not the close-out (a header transition, an execution entry), so a
 * refused save compares the stored close-out with the one the form started from: equal, the
 * screen is saved again on the new version; different, the change made elsewhere is shown.
 */
import type { RefusalReason } from "@/lib/app-error";
import type { WoFailureDetail } from "@/services/wo-closeout-service";
import type { UndeterminedCauseRule, WoCompletionGate, WorkOrder } from "@shared/ipc-types";

export type RepairType = "temporary" | "permanent" | "na";

/** The close-out fields as the screen holds them. */
export interface CloseOutForm {
  symptomId: number | null;
  failureModeId: number | null;
  failureCauseId: number | null;
  failureEffectId: number | null;
  failureMechanismId: number | null;
  detectionMethodId: number | null;
  causeNotDetermined: boolean;
  repairType: RepairType;
  narrative: string;
  rootCauseSummary: string;
  correctiveAction: string;
  serviceCost: string;
  /**
   * "Vraie panne" of a corrective work order: true it failed, false it did not, null not decided
   * yet (read as a failure). Saved by its own command (`set_work_order_failure_flag`), not by a
   * save of the form, and sent with the close.
   */
  isFailure: boolean | null;
}

/** Corrective natures (EN 13306): the only work orders that can be a real failure. */
const CORRECTIVE_NATURES: ReadonlySet<string> = new Set([
  "corrective_immediate",
  "corrective_deferred",
]);

/** Whether the work order is corrective, so its "vraie panne" is asked. */
export function isCorrectiveWo(wo: Pick<WorkOrder, "nature_code">): boolean {
  return wo.nature_code != null && CORRECTIVE_NATURES.has(wo.nature_code);
}

/** "Vraie panne" as the switch shows it: an undecided corrective work order is a failure. */
export function realFailureShown(isFailure: boolean | null): boolean {
  return isFailure ?? true;
}

/** The failure coding as it is stored (one row per work order). */
export interface StoredCoding {
  symptom_id: number | null;
  failure_mode_id: number | null;
  failure_cause_id: number | null;
  failure_effect_id: number | null;
  failure_mechanism_id: number | null;
  detection_method_id: number | null;
  is_temporary_repair: boolean;
  is_permanent_repair: boolean;
  cause_not_determined: boolean;
  notes: string | null;
}

/** The close-out as stored, or as a save stores it (`null`: nothing to store for that field). */
export interface StoredCloseOut {
  coding: StoredCoding;
  rootCause: string | null;
  correctiveAction: string | null;
  serviceCost: number | null;
}

const text = (value: string | null | undefined): string | null => value?.trim() || null;

/** The service cost typed on screen, when it is a number a save stores (zero or more). */
export function parsedServiceCost(value: string): number | null {
  const n = Number.parseFloat(value);
  return Number.isNaN(n) || n < 0 ? null : n;
}

/** The form shown for a work order and its stored failure coding. */
export function formFromStored(wo: WorkOrder, fd: WoFailureDetail | null): CloseOutForm {
  const cost = wo.service_cost_input ?? wo.service_cost;
  return {
    symptomId: fd?.symptom_id ?? null,
    failureModeId: fd?.failure_mode_id ?? null,
    failureCauseId: fd?.failure_cause_id ?? null,
    failureEffectId: fd?.failure_effect_id ?? null,
    failureMechanismId: fd?.failure_mechanism_id ?? null,
    detectionMethodId: fd?.detection_method_id ?? null,
    causeNotDetermined: fd?.cause_not_determined ?? false,
    repairType: fd?.is_temporary_repair
      ? "temporary"
      : fd?.is_permanent_repair
        ? "permanent"
        : "na",
    narrative: fd?.notes ?? "",
    rootCauseSummary: wo.root_cause_summary ?? "",
    correctiveAction: wo.corrective_action_summary ?? "",
    serviceCost: cost != null && cost > 0 ? String(cost) : "",
    isFailure: wo.is_failure ?? null,
  };
}

/** The close-out stored for a work order. */
export function storedOf(wo: WorkOrder, fd: WoFailureDetail | null): StoredCloseOut {
  return {
    coding: {
      symptom_id: fd?.symptom_id ?? null,
      failure_mode_id: fd?.failure_mode_id ?? null,
      failure_cause_id: fd?.failure_cause_id ?? null,
      failure_effect_id: fd?.failure_effect_id ?? null,
      failure_mechanism_id: fd?.failure_mechanism_id ?? null,
      detection_method_id: fd?.detection_method_id ?? null,
      is_temporary_repair: fd?.is_temporary_repair ?? false,
      is_permanent_repair: fd?.is_permanent_repair ?? false,
      cause_not_determined: fd?.cause_not_determined ?? false,
      notes: text(fd?.notes),
    },
    rootCause: text(wo.root_cause_summary),
    correctiveAction: text(wo.corrective_action_summary),
    serviceCost: wo.service_cost_input ?? null,
  };
}

/**
 * What a save of the form sends. An undetermined cause carries no cause nor mechanism; the mode
 * and the effect are what was observed and are kept (ISO 14224), so the failure still counts in
 * the analyses by failure mode.
 */
export function toSave(form: CloseOutForm): StoredCloseOut {
  const undetermined = form.causeNotDetermined;
  return {
    coding: {
      symptom_id: form.symptomId,
      failure_mode_id: form.failureModeId,
      failure_cause_id: undetermined ? null : form.failureCauseId,
      failure_effect_id: form.failureEffectId,
      failure_mechanism_id: undetermined ? null : form.failureMechanismId,
      detection_method_id: form.detectionMethodId,
      is_temporary_repair: form.repairType === "temporary",
      is_permanent_repair: form.repairType === "permanent",
      cause_not_determined: undetermined,
      notes: text(form.narrative),
    },
    rootCause: text(form.rootCauseSummary),
    correctiveAction: text(form.correctiveAction),
    serviceCost: parsedServiceCost(form.serviceCost),
  };
}

/**
 * What the close-out policy says of a cause not yet known, on a work order that needs a root cause
 * (null: none is asked, or the gates are not read yet).
 */
export function undeterminedCauseRule(gates: WoCompletionGate[]): UndeterminedCauseRule | null {
  return gates.find((g) => g.code === "ROOT_CAUSE" && g.required)?.undetermined_cause ?? null;
}

/** With the cause not yet known: whether the description is still too short for the close. */
export function descriptionTooShort(narrative: string, rule: UndeterminedCauseRule): boolean {
  return narrative.trim().length < rule.notes_min;
}

/**
 * The reasons of a refused close still true of the close-out as it is now stored: one that names a
 * field of the form goes once that field answers it. The others (parts, tasks, verification…) are
 * not the form's and stay until what they name changes, or the next close judges them again. What
 * the screen cannot judge (rule not read, policy accepting the mode alone) stays too.
 */
export function reasonsLeftBySave(
  reasons: RefusalReason[],
  stored: StoredCloseOut,
  rule: UndeterminedCauseRule | null,
): RefusalReason[] {
  const { coding, rootCause } = stored;
  const unknown = coding.cause_not_determined;
  const described =
    rule !== null && coding.notes !== null && !descriptionTooShort(coding.notes, rule);
  const answered: Record<string, boolean> = {
    GATE_CLOSEOUT_CND_NOT_ALLOWED: !unknown,
    GATE_CLOSEOUT_CND_NOTES_REQUIRED: !unknown || described,
    // Once a coding exists the server asks for its content: the same content is asked here.
    GATE_CLOSEOUT_FAILURE_CODING_REQUIRED: unknown
      ? described && rule?.allowed === true
      : coding.failure_mode_id !== null && coding.failure_cause_id !== null,
    GATE_CLOSEOUT_FAILURE_MODE_REQUIRED: unknown || coding.failure_mode_id !== null,
    GATE_CLOSEOUT_FAILURE_CAUSE_REQUIRED: unknown || coding.failure_cause_id !== null,
    GATE_CLOSEOUT_ROOT_CAUSE_REQUIRED: rootCause !== null || (unknown && rule?.allowed === true),
  };
  return reasons.filter((r) => r.code === null || answered[r.code] !== true);
}

/** Asked of a real failure only: a work order declared not to be one is no longer blocked by them. */
const FAILURE_REASONS: ReadonlySet<string> = new Set([
  "GATE_CLOSEOUT_CND_NOT_ALLOWED",
  "GATE_CLOSEOUT_CND_NOTES_REQUIRED",
  "GATE_CLOSEOUT_FAILURE_CODING_REQUIRED",
  "GATE_CLOSEOUT_FAILURE_MODE_REQUIRED",
  "GATE_CLOSEOUT_FAILURE_CAUSE_REQUIRED",
  "GATE_CLOSEOUT_FAILURE_MODE_NOT_GOVERNED",
  "GATE_CLOSEOUT_REFERENCE_MODES_NOT_PUBLISHED",
  "GATE_CLOSEOUT_ROOT_CAUSE_REQUIRED",
]);

/** The parts suggested for a critical failure mode, and the signature that waives them. */
const FMECA_PARTS_REASON = "GATE_CLOSEOUT_FMECA_PARTS_";

/** The reasons of a refused close still true once "Vraie panne" is answered. */
export function reasonsLeftByFailureFlag(
  reasons: RefusalReason[],
  isFailure: boolean,
): RefusalReason[] {
  return isFailure
    ? reasons
    : reasons.filter(
        (r) =>
          r.code === null ||
          !(FAILURE_REASONS.has(r.code) || r.code.startsWith(FMECA_PARTS_REASON)),
      );
}

/** The reasons of a refused close still true once this technical verification is recorded. */
export function reasonsLeftByVerification(
  reasons: RefusalReason[],
  result: "pass" | "fail" | "monitor",
  returnToService: boolean,
): RefusalReason[] {
  // The recorder passed the independence rule, or the verification would have been refused.
  const complete = result === "pass" && returnToService;
  const answered: Record<string, boolean> = {
    GATE_CLOSEOUT_VERIFICATION_REQUIRED: result !== "fail",
    GATE_CLOSEOUT_RTS_VERIFICATION_REQUIRED: complete,
    GATE_CLOSEOUT_VERIFIER_NOT_INDEPENDENT: complete,
  };
  return reasons.filter((r) => r.code === null || answered[r.code] !== true);
}

/** Whether two stored close-outs hold the same values. */
export function sameStored(a: StoredCloseOut, b: StoredCloseOut): boolean {
  const codingKeys = Object.keys(a.coding) as (keyof StoredCoding)[];
  return (
    codingKeys.every((k) => a.coding[k] === b.coding[k]) &&
    a.rootCause === b.rootCause &&
    a.correctiveAction === b.correctiveAction &&
    a.serviceCost === b.serviceCost
  );
}
