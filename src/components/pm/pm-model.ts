import type { Tone } from "@/design-system/tone";
import { localDateIso } from "@/lib/date-input";
import type { PmOccurrenceRow as PmOccurrence, PmPlanRow as PmPlan } from "@/services/pm-service";
import { toDate } from "@/utils/formatters";

import {
  PM_ACTIVE_OCCURRENCE_STATUSES,
  allowedOccurrenceTargets as allowedOccurrenceTargetsFor,
} from "./pm-labels";

export type PmDueWindow = "overdue" | "today" | "next7" | "all";

const DAY_MS = 86_400_000;

const utcDayOf = (at: Date) => at.toISOString().slice(0, 10);
const dayNumber = (day: string) => Date.parse(`${day}T00:00:00Z`) / DAY_MS;
const plusDays = (day: string, days: number) =>
  utcDayOf(new Date((dayNumber(day) + days) * DAY_MS));

/**
 * The calendar day an occurrence is due, `YYYY-MM-DD`, the backend's rule (`pm::due_day`): a due
 * date at 00:00:00 UTC is that day as written; one with a real time (floating plan, meter reading,
 * condition) is this PC's day at that moment.
 */
export function pmDueDay(dueAt: string | null | undefined): string | null {
  if (!dueAt) return null;
  const due = toDate(dueAt);
  if (Number.isNaN(due.getTime())) return null;
  const calendarDay =
    due.getUTCHours() === 0 && due.getUTCMinutes() === 0 && due.getUTCSeconds() === 0;
  return calendarDay ? utcDayOf(due) : localDateIso(due);
}

/**
 * The last day the occurrence can be done on time: its due day plus the late tolerance its window
 * holds. The window ends on a UTC day counted from the UTC day of `due_at`: it moves with the due
 * day.
 */
export function pmLastOnTimeDay(
  occ: Pick<PmOccurrence, "due_at" | "window_end_at">,
): string | null {
  const dueDay = pmDueDay(occ.due_at);
  if (!dueDay || !occ.due_at) return null;
  const end = occ.window_end_at ? toDate(occ.window_end_at) : null;
  if (!end || Number.isNaN(end.getTime())) return dueDay;
  const shift = dayNumber(dueDay) - dayNumber(utcDayOf(toDate(occ.due_at)));
  return plusDays(utcDayOf(end), shift);
}

/**
 * Due windows, the same rule as the backend due KPIs (`get_pm_due_metrics`), so a KPI tile and the
 * list it opens show the same occurrences: overdue = past its last day on time; today = due today;
 * next 7 days = due from tomorrow to today + 7. An occurrence is at most one of the three.
 * Work finished on its order and waiting for the closing is not overdue.
 */
export function matchesDueWindow(
  occ: PmOccurrence,
  window: PmDueWindow,
  now = new Date(),
): boolean {
  if (window === "all") return true;
  const dueDay = pmDueDay(occ.due_at);
  if (!dueDay) return false;
  const today = localDateIso(now);
  if (window === "overdue") {
    return !occ.work_finished && (pmLastOnTimeDay(occ) ?? dueDay) < today;
  }
  if (window === "today") return dueDay === today;
  return dueDay > today && dueDay <= plusDays(today, 7);
}

export function filterPlans(
  plans: PmPlan[],
  opts: { search: string; lifecycle: string | null; strategy: string | null },
): PmPlan[] {
  const q = opts.search.trim().toLowerCase();
  return plans.filter((p) => {
    if (opts.lifecycle && p.lifecycle_status !== opts.lifecycle) return false;
    if (opts.strategy && p.strategy_type !== opts.strategy) return false;
    if (!q) return true;
    return (
      p.code.toLowerCase().includes(q) ||
      p.title.toLowerCase().includes(q) ||
      (p.description ?? "").toLowerCase().includes(q) ||
      (p.asset_code ?? "").toLowerCase().includes(q) ||
      (p.asset_name ?? "").toLowerCase().includes(q)
    );
  });
}

/**
 * Work done on its order, the order not yet closed: the line says "to close", not the stored state,
 * and no status filter ("ready to plan"…) counts it.
 */
export function isToClose(occ: Pick<PmOccurrence, "status" | "work_finished">): boolean {
  return (
    Boolean(occ.work_finished) &&
    (PM_ACTIVE_OCCURRENCE_STATUSES as readonly string[]).includes(occ.status)
  );
}

export function filterDueOccurrences(
  occurrences: PmOccurrence[],
  opts: {
    search: string;
    status: string | null;
    strategy: string | null;
    dueWindow: PmDueWindow;
  },
): PmOccurrence[] {
  const q = opts.search.trim().toLowerCase();
  const active = new Set<string>(PM_ACTIVE_OCCURRENCE_STATUSES);
  return occurrences.filter((o) => {
    if (!active.has(o.status)) return false;
    if (opts.status && (isToClose(o) || o.status !== opts.status)) return false;
    if (opts.strategy && (o.strategy_type ?? "") !== opts.strategy) return false;
    if (!matchesDueWindow(o, opts.dueWindow)) return false;
    if (!q) return true;
    return (
      (o.plan_code ?? "").toLowerCase().includes(q) ||
      (o.plan_title ?? "").toLowerCase().includes(q) ||
      (o.asset_code ?? "").toLowerCase().includes(q) ||
      (o.asset_name ?? "").toLowerCase().includes(q) ||
      (o.linked_work_order_code ?? "").toLowerCase().includes(q)
    );
  });
}

/** Calendar: require due_at; do not force active-only (completed/missed/cancelled may show). */
export function filterCalendarOccurrences(
  occurrences: PmOccurrence[],
  opts: {
    search: string;
    status: string | null;
    strategy: string | null;
  },
): PmOccurrence[] {
  const q = opts.search.trim().toLowerCase();
  return occurrences.filter((o) => {
    if (!o.due_at) return false;
    if (opts.status && (isToClose(o) || o.status !== opts.status)) return false;
    if (opts.strategy && (o.strategy_type ?? "") !== opts.strategy) return false;
    if (!q) return true;
    return (
      (o.plan_code ?? "").toLowerCase().includes(q) ||
      (o.plan_title ?? "").toLowerCase().includes(q) ||
      (o.asset_code ?? "").toLowerCase().includes(q) ||
      (o.asset_name ?? "").toLowerCase().includes(q) ||
      (o.linked_work_order_code ?? "").toLowerCase().includes(q)
    );
  });
}

export type PmCalendarTone = "overdue" | "today" | "pipeline" | "completed" | "muted";

const ACTIVE_SET = new Set<string>(PM_ACTIVE_OCCURRENCE_STATUSES);

export function calendarOccurrenceTone(occ: PmOccurrence, now = new Date()): PmCalendarTone {
  if (occ.status === "completed") return "completed";
  if (occ.status === "missed" || occ.status === "cancelled") return "muted";
  const dueDay = pmDueDay(occ.due_at);
  // Work finished and waiting for the closing is done: neither due nor still to come.
  if (occ.work_finished) return "completed";
  if (!dueDay || !ACTIVE_SET.has(occ.status)) return "pipeline";
  // Overdue = past its last day on time: the same rule as the PM page KPI and the backend.
  if (matchesDueWindow(occ, "overdue", now)) return "overdue";
  // Due today, or past its due day but still inside its tolerance window: due, not yet late.
  if (dueDay <= localDateIso(now)) return "today";
  return "pipeline";
}

/** Calendar chip meaning → status tone (one colour vocabulary, see design-system/tone.ts). */
export const PM_CALENDAR_TONE: Record<PmCalendarTone, Tone> = {
  overdue: "danger",
  today: "warning",
  pipeline: "info",
  completed: "success",
  muted: "neutral",
};

/** Left accent of a calendar chip (literal classes so Tailwind keeps them). */
export const PM_CALENDAR_TONE_BORDER: Record<PmCalendarTone, string> = {
  overdue: "border-l-tone-danger-fg",
  today: "border-l-tone-warning-fg",
  pipeline: "border-l-tone-info-fg",
  completed: "border-l-tone-success-fg",
  muted: "border-l-tone-neutral-fg",
};

/** An active occurrence past its last day on time. */
export function isOccurrenceOverdue(occ: PmOccurrence, now = new Date()): boolean {
  return ACTIVE_SET.has(occ.status) && matchesDueWindow(occ, "overdue", now);
}

/**
 * Execution results the backend accepts from an occurrence status (result → target status).
 * "cancelled" is not offered here: cancelling needs a reason the execution input cannot carry,
 * so it is done with "Change status".
 */
const EXECUTION_RESULT_TARGET: Record<string, string> = {
  completed_no_findings: "completed",
  completed_with_findings: "completed",
  deferred: "deferred",
  missed: "missed",
};

/**
 * "Log execution" records how the work went; the backend completes an occurrence only from
 * `in_progress`, so the action is offered there only (other moves use "Change status").
 */
export function canLogExecution(occ: Pick<PmOccurrence, "status">): boolean {
  return occ.status === "in_progress";
}

/**
 * "Créer l'ordre de travail" stands on a due date that can become "prête à planifier" (the step
 * that creates its order) and has no order yet. Not on a deferred one: that step erases the reason
 * someone gave for deferring it, which stays a choice made in "Changer l'état".
 */
export function canCreateWorkOrder(
  occ: Pick<PmOccurrence, "status" | "linked_work_order_id">,
): boolean {
  return (
    occ.linked_work_order_id == null &&
    occ.status !== "deferred" &&
    allowedOccurrenceTargetsFor(occ.status).includes("ready_for_scheduling")
  );
}

export function allowedExecutionResults(status: string, allResults: readonly string[]): string[] {
  const targets = new Set(allowedOccurrenceTargetsFor(status));
  return allResults.filter((r) => {
    const target = EXECUTION_RESULT_TARGET[r];
    return target != null && targets.has(target);
  });
}

/** Early/late tolerance of a version (days, or % of the interval). */
export interface PmTolerance {
  unit: "days" | "percent";
  early: number | null;
  late: number | null;
}

/** Usage counter of a version: a chosen asset meter, or a meter type found on each asset. */
export interface PmMeterSpec {
  assetMeterId: number | null;
  meterType: string | null;
  /** Null while the field is empty; the version is not saved like that. */
  interval: number | null;
  /** Lifetime reading at the last service; empty = the reading when the version takes effect. */
  startReading: number | null;
}

export interface PmTriggerFields {
  intervalUnit: string;
  /** Null while the field is empty; the version is not saved like that. */
  intervalValue: number | null;
  /** Legacy meter mode kept for versions written before meter types were offered. */
  meterSource: string;
  /** Meter strategy: the counter and its interval. */
  meter: PmMeterSpec;
  /** Calendar strategies: "or every N units, whichever comes first" (null = calendar only). */
  orMeter: PmMeterSpec | null;
  tolerance: PmTolerance | null;
  eventCode: string;
  conditionCode: string;
}

function meterSpecJson(spec: PmMeterSpec, legacySource?: string): Record<string, unknown> {
  const out: Record<string, unknown> = { interval_value: spec.interval };
  if (spec.assetMeterId != null) out["asset_meter_id"] = spec.assetMeterId;
  else if (spec.meterType) out["meter_type"] = spec.meterType;
  else if (legacySource) out["meter_source"] = legacySource;
  if (spec.startReading != null) out["start_reading"] = spec.startReading;
  return out;
}

export function buildTriggerJson(args: PmTriggerFields & { strategy: string }): string {
  let body: Record<string, unknown>;
  switch (args.strategy) {
    case "fixed":
    case "floating":
      body = { interval_unit: args.intervalUnit, interval_value: args.intervalValue };
      if (args.orMeter) body["meter"] = meterSpecJson(args.orMeter);
      break;
    case "meter":
      body = meterSpecJson(args.meter, args.meterSource);
      break;
    case "event":
      body = { event_code: args.eventCode.trim().toUpperCase() };
      break;
    case "condition":
      body = { condition_code: args.conditionCode.trim().toUpperCase() };
      break;
    default:
      return "{}";
  }
  if (args.tolerance && ((args.tolerance.early ?? 0) > 0 || (args.tolerance.late ?? 0) > 0)) {
    body["tolerance"] = args.tolerance;
  }
  return JSON.stringify(body);
}

/** The starting period and meter interval of a new version. */
const START_PERIOD = 30;
const START_METER_INTERVAL = 250;

/** Starting values of the version form for a new version (shown and editable in the form). */
export const PM_TRIGGER_FORM_START: PmTriggerFields = {
  intervalUnit: "day",
  intervalValue: START_PERIOD,
  meterSource: "operating_hours",
  meter: {
    assetMeterId: null,
    meterType: null,
    interval: START_METER_INTERVAL,
    startReading: null,
  },
  orMeter: null,
  tolerance: null,
  eventCode: "",
  conditionCode: "",
};

/** The number a new calendar trigger starts from in each unit: a round, usual period. */
const START_INTERVAL: Readonly<Record<string, number>> = { day: 30, week: 1, month: 1, year: 1 };

/**
 * The trigger after its unit changes: a number the person typed stays; a starting number takes the
 * usual one of the new unit ("semaine" gives 1, never 30 weeks).
 */
export function withIntervalUnit(
  trigger: PmTriggerFields,
  unit: string,
  numberTyped: boolean,
): PmTriggerFields {
  return {
    ...trigger,
    intervalUnit: unit,
    intervalValue: numberTyped
      ? trigger.intervalValue
      : (START_INTERVAL[unit] ?? trigger.intervalValue),
  };
}

function numberOr(value: unknown, fallback: number): number {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function finiteOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

const LEGACY_SOURCE_TYPE: Record<string, string> = {
  operating_hours: "HOURS",
  odometer: "DISTANCE",
};

function parseMeterSpec(obj: Record<string, unknown>, fallbackInterval: number): PmMeterSpec {
  const legacy =
    typeof obj["meter_source"] === "string" ? LEGACY_SOURCE_TYPE[obj["meter_source"]] : undefined;
  return {
    assetMeterId: typeof obj["asset_meter_id"] === "number" ? obj["asset_meter_id"] : null,
    meterType: typeof obj["meter_type"] === "string" ? obj["meter_type"] : (legacy ?? null),
    interval: numberOr(obj["interval_value"] ?? obj["threshold_value"], fallbackInterval),
    startReading: finiteOrNull(obj["start_reading"]),
  };
}

function parseTolerance(raw: unknown): PmTolerance | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  const unit = obj["unit"] === "percent" ? "percent" : obj["unit"] === "days" ? "days" : null;
  if (!unit) return null;
  return {
    unit,
    early: finiteOrNull(obj["early"]) ?? 0,
    late: finiteOrNull(obj["late"]) ?? 0,
  };
}

export function parseTriggerJson(strategy: string, json: string): PmTriggerFields {
  const start = PM_TRIGGER_FORM_START;
  let obj: Record<string, unknown>;
  try {
    const parsed = JSON.parse(json) as unknown;
    if (!parsed || typeof parsed !== "object") return start;
    obj = parsed as Record<string, unknown>;
  } catch {
    return start;
  }
  const tolerance = parseTolerance(obj["tolerance"]);
  if (strategy === "fixed" || strategy === "floating") {
    const meterBlock = obj["meter"];
    return {
      ...start,
      tolerance,
      intervalUnit: typeof obj["interval_unit"] === "string" ? obj["interval_unit"] : "day",
      intervalValue: numberOr(obj["interval_value"], START_PERIOD),
      orMeter:
        meterBlock && typeof meterBlock === "object"
          ? parseMeterSpec(meterBlock as Record<string, unknown>, START_METER_INTERVAL)
          : null,
    };
  }
  if (strategy === "meter") {
    return {
      ...start,
      tolerance,
      meterSource:
        typeof obj["meter_source"] === "string" ? obj["meter_source"] : start.meterSource,
      meter: parseMeterSpec(obj, START_METER_INTERVAL),
    };
  }
  if (strategy === "event") {
    return {
      ...start,
      tolerance,
      eventCode: typeof obj["event_code"] === "string" ? obj["event_code"] : "",
    };
  }
  if (strategy === "condition") {
    return {
      ...start,
      tolerance,
      conditionCode: typeof obj["condition_code"] === "string" ? obj["condition_code"] : "",
    };
  }
  return start;
}

/** One structured part of a version (`required_parts_json` entry). */
export interface PmRequiredPart {
  articleCode: string;
  quantity: number | null;
  /**
   * Required for the job (short: blocks the plan) or optional (short: only warns); null while
   * not answered — a line is never saved without an answer.
   */
  required: boolean | null;
}

/** Plain codes (older versions) and `{article_code, quantity, required}` entries. */
export function parseRequiredParts(raw: string | null | undefined): PmRequiredPart[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.flatMap((item: unknown): PmRequiredPart[] => {
      if (typeof item === "string" && item.trim())
        return [{ articleCode: item.trim(), quantity: null, required: null }];
      if (item && typeof item === "object") {
        const o = item as Record<string, unknown>;
        const code = o["article_code"] ?? o["code"];
        if (typeof code === "string" && code.trim()) {
          const required = o["required"];
          return [
            {
              articleCode: code.trim(),
              quantity: finiteOrNull(o["quantity"] ?? o["qty"]),
              required: typeof required === "boolean" ? required : null,
            },
          ];
        }
      }
      return [];
    });
  } catch {
    return [];
  }
}

/** Codes of the lines that do not yet say whether they are required. */
export function partsWithoutNecessity(parts: PmRequiredPart[]): string[] {
  return parts.filter((p) => p.articleCode.trim() && p.required === null).map((p) => p.articleCode);
}

/**
 * `required_parts_json` of a version: one object per line with its code, its quantity when
 * known and whether it is required. A line without an answer is written without `required`, which
 * the backend refuses; the form refuses it first (`partsWithoutNecessity`).
 */
export function requiredPartsJson(parts: PmRequiredPart[]): string | null {
  const rows = parts
    .filter((p) => p.articleCode.trim())
    .map((p) => ({
      article_code: p.articleCode.trim(),
      ...(p.quantity != null && p.quantity > 0 ? { quantity: p.quantity } : {}),
      ...(p.required !== null ? { required: p.required } : {}),
    }));
  return rows.length > 0 ? JSON.stringify(rows) : null;
}

/** Skill codes of `required_skills_json`. */
export function parseCodeList(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed)
      ? parsed.filter((c): c is string => typeof c === "string" && c.trim() !== "")
      : [];
  } catch {
    return [];
  }
}
