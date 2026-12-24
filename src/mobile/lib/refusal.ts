// Why the engine refused an action of the execution screens, in plain words in the phone's
// language (`gate.<CODE>` in the phone's locales). The rules stay in the engine; this only
// translates its codes. A code without a sentence of its own falls back to the permit or
// qualification sentence, then to the general error sentence (`user-error.ts`).

import type { RequiredPermitView } from "@shared/ipc-types";

import type { MobileLanguage, MobileT } from "../i18n";

import { isolate } from "./bidi";
import { formatDateTime, formatDay } from "./format";
import { permitTypeText } from "./list-labels";
import { toUserError } from "./user-error";
import { woStatusText } from "./wo-status";

/** Codes with a sentence of their own (`gate.<CODE>`); the locales test checks each one. */
export const GATE_CODES = [
  "GATE_WO_EXECUTION_ASSIGNED_PERSON",
  "GATE_WO_EXECUTION_ASSIGNED_TEAM",
  "GATE_WO_EXECUTION_ASSIGNED_PERSON_TEAM",
  "GATE_WO_EXECUTION_UNASSIGNED",
  "GATE_RECORD_CHANGED_ELSEWHERE",
  "GATE_WO_ACTION_NOT_ALLOWED",
  "GATE_WO_TRANSITION_ILLEGAL",
  "GATE_WO_DELAY_REASON_UNKNOWN",
  "GATE_TASK_WRONG_STATUS",
  "GATE_TASK_ALREADY_COMPLETED",
  "GATE_TASK_MANDATORY_RESULT_REFUSED",
  "GATE_TASK_NOK_NEEDS_EVIDENCE",
  "GATE_TASK_NOT_COMPLETED",
  "GATE_TASK_REOPEN_COMMENT_REQUIRED",
  "GATE_LABOR_WRONG_STATUS",
  "GATE_WO_LABOR_FUTURE",
  "GATE_WO_LABOR_START_IN_FUTURE",
  "GATE_WO_LABOR_END_BEFORE_START",
  "GATE_WO_LABOR_END_REQUIRED",
  "GATE_WO_LABOR_ALREADY_CLOSED",
  "GATE_WO_LABOR_NOT_OWN",
  "GATE_WO_LABOR_BREAK_TOO_LONG",
  "GATE_WO_PART_PLANNED_PENDING",
  "GATE_WO_PART_WO_LOCKED",
  "GATE_WO_PART_USAGE_STATUS",
  "GATE_WO_PART_NOT_USED_STATUS",
  "GATE_WO_PART_NOT_USED_PLANNED_ONLY",
  "GATE_WO_PART_REASON_UNKNOWN",
  "GATE_WO_PART_REASON_COMMENT",
  "GATE_WO_PART_RETURN_REQUIRED",
  "GATE_WO_PART_LOCATION_REQUIRED",
  "GATE_INV_INSUFFICIENT_STOCK",
  "GATE_INV_ISSUE_OVER_RESERVED",
  "GATE_CLOSEOUT_FAILURE_DETAILS_LOCKED",
  "GATE_CLOSEOUT_RCA_LOCKED",
  "GATE_CLOSEOUT_MECHANISM_UNKNOWN",
  "GATE_CLOSEOUT_DETECTION_UNKNOWN",
  "GATE_WO_FAILURE_ALREADY_RECORDED",
  "WO_PLANNED_END_PASSED",
  "WO_PLANNED_END_UNREADABLE",
  "WO_EXPECTED_DURATION_UNREADABLE",
  "WO_REMAINING_TIME_INVALID",
  "GATE_WO_JOIN_ALREADY_ON_IT",
  "GATE_COMPLETE_OPEN_LABOR",
  "GATE_COMPLETE_TASKS_INCOMPLETE",
  "GATE_COMPLETE_PARTS_UNDISPOSED",
  "GATE_COMPLETE_PARTS_UNCONFIRMED",
  "GATE_COMPLETE_OPEN_DOWNTIME",
  "GATE_COMPLETE_SYMPTOM_REQUIRED",
  "GATE_COMPLETE_FAILURE_MODE_REQUIRED",
  "GATE_COMPLETE_ROOT_CAUSE_REQUIRED",
  "GATE_PERMIT_EXPIRY_UNREADABLE",
  "PAPER_PERMIT_TO_CONFIRM",
  "PERMIT_REQUIRED_TO_START",
  "PERMIT_TYPE_REQUIRED_TO_START",
  "PERMIT_SUSPENDED",
  "PERMIT_NOT_ACTIVE",
  "PERMIT_EXPIRED",
  "PERMIT_LOCK_REMOVAL_UNSETTLED",
  "PERMIT_EXPIRES_BEFORE_PLANNED_END",
  "PERMIT_EXPIRES_BEFORE_ESTIMATED_END",
  "QUALIFICATION_GATE_BLOCKED",
  "QUALIFICATION_MISSING",
  "QUALIFICATION_EXPIRED",
  "QUALIFICATION_EXPIRES_BEFORE_WORK",
  "QUALIFICATION_PENDING_VERIFICATION",
  "QUALIFICATION_REJECTED",
  "QUALIFICATION_PERSON_UNKNOWN",
  "QUALIFICATION_PROFILE_UNREADABLE",
  "SKILL_MISSING",
  "SKILL_EXPIRED",
  "SKILL_LEVEL_TOO_LOW",
  "SKILL_UNVALIDATED",
  "GATE_DI_EQUIPMENT_RETIRED",
  "GATE_WO_ATTACH_WO_LOCKED",
  "GATE_DI_ATTACHMENT_ARCHIVED",
] as const;

const KNOWN: ReadonlySet<string> = new Set(GATE_CODES);

export interface EngineReason {
  code: string;
  params: Record<string, string>;
}

/** The rule codes the engine sent with a refusal, in order. */
export function engineReasons(err: unknown): EngineReason[] {
  if (typeof err !== "object" || err === null || !("details" in err)) return [];
  const details = (err as { details: unknown }).details;
  if (!Array.isArray(details)) return [];
  return details.flatMap((d: unknown) => {
    if (typeof d !== "object" || d === null || !("code" in d)) return [];
    const { code, params } = d as { code: unknown; params?: unknown };
    if (typeof code !== "string" || !code) return [];
    const clean: Record<string, string> = {};
    if (typeof params === "object" && params !== null) {
      for (const [k, v] of Object.entries(params)) if (typeof v === "string") clean[k] = v;
    }
    return [{ code, params: clean }];
  });
}

/** What naming a required permit type takes. */
type PermitName = Pick<
  RequiredPermitView,
  "permit_type_code" | "permit_type_name" | "permit_type_name_ar"
>;

/**
 * The engine's missing permit types, each named as the required-permit line of the work order names
 * it (`required`, with its Arabic name). A type that list does not hold is named from the engine's
 * own name for it; null when neither can name every type.
 */
function missingPermitNames(
  params: Record<string, string>,
  t: MobileT,
  language: MobileLanguage,
  required: readonly PermitName[],
): string | null {
  const codes = params["missing_types"]?.split(", ");
  if (!codes) return null;
  // The engine's names pair with its codes unless the plant typed one with a comma in it.
  const sent = params["missing_type_names"]?.split(", ");
  const names = sent?.length === codes.length ? sent : null;
  const shown: string[] = [];
  for (const [i, code] of codes.entries()) {
    const type =
      required.find((p) => p.permit_type_code === code) ??
      (names
        ? { permit_type_code: code, permit_type_name: names[i] ?? "", permit_type_name_ar: null }
        : null);
    if (!type) return null;
    shown.push(isolate(permitTypeText(type, language, t)));
  }
  return shown.join(language === "ar" ? "، " : ", ");
}

/** Values placed in a sentence: dates and statuses in the app language, names isolated for RTL. */
function sentenceParams(
  params: Record<string, string>,
  t: MobileT,
  language: MobileLanguage,
  required: readonly PermitName[],
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(params)) {
    if (key === "status") {
      out[key] = woStatusText({ status_code: value, status_label: null }, t) ?? value;
    } else if (key === "expiresAt") {
      // The end of a certificate or a skill (`qualification::gate`): a calendar day, no hour.
      out[key] = isolate(formatDay(value, language) ?? value);
    } else if (key === "expires_at" || key === "planned_end") {
      out[key] = isolate(formatDateTime(value, language) ?? value);
    } else if (key === "missing_type_names") {
      out[key] = missingPermitNames(params, t, language, required) ?? isolate(value);
    } else {
      out[key] = isolate(value);
    }
  }
  return out;
}

/**
 * The sentence of one reason, or null when the code has none of its own or of its family.
 * `required`: the permit types the work order requires, when the screen has them.
 */
export function reasonText(
  reason: EngineReason,
  t: MobileT,
  language: MobileLanguage,
  required: readonly PermitName[] = [],
): string | null {
  const { code } = reason;
  if (KNOWN.has(code)) {
    return t(`gate.${code}`, sentenceParams(reason.params, t, language, required));
  }
  if (/^(GATE_)?PERMIT_/.test(code)) return t("gate.permitOther");
  if (/^(QUALIFICATION|SKILL)_/.test(code)) return t("gate.qualificationOther");
  return null;
}

/** The refusal of an action as sentences to show: the engine's reasons, else the general error. */
export function refusalLines(
  err: unknown,
  where: string,
  t: MobileT,
  language: MobileLanguage,
  required: readonly PermitName[] = [],
): string[] {
  const classified = toUserError(err, where);
  if (err instanceof Error && err.name === "VersionConflictError") {
    return [t("gate.GATE_RECORD_CHANGED_ELSEWHERE")];
  }
  const lines = engineReasons(err)
    .map((r) => reasonText(r, t, language, required))
    .filter((line): line is string => line !== null);
  return lines.length > 0 ? [...new Set(lines)] : [t(`errors.${classified.kind}.text`)];
}
