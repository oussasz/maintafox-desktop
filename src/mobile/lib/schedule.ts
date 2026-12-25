// When a work order is planned (day, hours, shift) and where it goes in "my work orders": late and
// today's first. "Late" is the engine's own rule (`list_wo`, `overdue_only`), never decided here.

import { woDayToTime, woTimeToBeSet } from "@/lib/wo-plan-day";
import type { WorkOrder } from "@shared/ipc-types";

import type { MobileLanguage, MobileT } from "../i18n";

import { isolate } from "./bidi";
import { intlLocale } from "./format";

function instant(value: string | null | undefined): Date | null {
  if (!value) return null;
  const at = new Date(value);
  return Number.isNaN(at.getTime()) ? null : at;
}

/** The phone's local calendar day, as "2026-12-22". */
function localDay(at: Date): string {
  const two = (n: number) => String(n).padStart(2, "0");
  return `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}`;
}

export function formatClock(value: string | null | undefined, language: MobileLanguage) {
  const at = instant(value);
  if (!at) return null;
  return new Intl.DateTimeFormat(intlLocale(language), {
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(at);
}

export function formatDay(at: Date, language: MobileLanguage, t: MobileT, now: number): string {
  if (localDay(at) === localDay(new Date(now))) return t("wo.today");
  return new Intl.DateTimeFormat(intlLocale(language), {
    weekday: "short",
    day: "numeric",
    month: "short",
  }).format(at);
}

/** The plan's day of an order still waiting for its hour, at local midnight. */
function dayToTime(wo: Pick<WorkOrder, "planned_start" | "pm_due_at" | "status_code">) {
  const day = woDayToTime(wo);
  return day ? new Date(`${day}T00:00:00`) : null;
}

/**
 * "Aujourd'hui · 08:00–12:00", or from one day and hour to another; a plan's day, with "time to be
 * set" until the work begins; null when not planned.
 */
export function plannedSlot(
  wo: Pick<WorkOrder, "planned_start" | "planned_end" | "pm_due_at" | "status_code">,
  language: MobileLanguage,
  t: MobileT,
  now: number,
): string | null {
  const start = instant(wo.planned_start);
  if (!start) {
    const day = dayToTime(wo);
    if (!day) return null;
    const date = formatDay(day, language, t, now);
    return woTimeToBeSet(wo) ? `${date} · ${t("wo.timeToBeSet")}` : date;
  }
  const end = instant(wo.planned_end);
  const from = formatClock(wo.planned_start, language) as string;
  const day = formatDay(start, language, t, now);
  if (!end) return `${day} · ${from}`;
  const to = formatClock(wo.planned_end, language) as string;
  if (localDay(end) === localDay(start)) return `${day} · ${t("wo.slotHours", { from, to })}`;
  return t("wo.slotSpan", {
    from: isolate(`${day} ${from}`),
    to: isolate(`${formatDay(end, language, t, now)} ${to}`),
  });
}

/** The shift the work is planned on: its window, else the old fixed shift, else null. */
export function shiftText(
  wo: Pick<WorkOrder, "shift" | "shift_class_label" | "shift_start" | "shift_end">,
  t: MobileT,
): string | null {
  if (wo.shift_start && wo.shift_end) {
    const window = t("wo.slotHours", { from: wo.shift_start, to: wo.shift_end });
    return wo.shift_class_label ? `${isolate(wo.shift_class_label)} ${window}` : window;
  }
  if (wo.shift) return t(`wo.shifts.${wo.shift}`);
  return wo.shift_class_label ?? null;
}

export const WO_GROUPS = ["late", "today", "upcoming", "unplanned", "done"] as const;
export type WoGroup = (typeof WO_GROUPS)[number];

/** Started work is today's work even when nothing planned it for today. */
const STARTED = new Set(["in_progress", "on_hold"]);

export function groupOf(wo: WorkOrder, lateIds: ReadonlySet<number>, now: number): WoGroup {
  if (wo.status_code === "completed") return "done";
  if (lateIds.has(wo.id)) return "late";
  if (wo.status_code && STARTED.has(wo.status_code)) return "today";
  const start = instant(wo.planned_start) ?? dayToTime(wo);
  if (!start) return "unplanned";
  return localDay(start) <= localDay(new Date(now)) ? "today" : "upcoming";
}

/** The work orders of each group that has some, in the order of the groups; earliest first. */
export function groupWorkOrders(
  items: WorkOrder[],
  lateIds: ReadonlySet<number>,
  now: number,
): Array<{ group: WoGroup; items: WorkOrder[] }> {
  const at = (wo: WorkOrder) =>
    (instant(wo.planned_start) ?? dayToTime(wo))?.getTime() ?? Number.MAX_SAFE_INTEGER;
  const rank = (wo: WorkOrder) => wo.urgency_rank ?? Number.MAX_SAFE_INTEGER;
  return WO_GROUPS.flatMap((group) => {
    const own = items
      .filter((wo) => groupOf(wo, lateIds, now) === group)
      .sort((a, b) => at(a) - at(b) || rank(a) - rank(b));
    return own.length > 0 ? [{ group, items: own }] : [];
  });
}
