/**
 * A work order made from a plan date has a day but no hour until someone plans its start. Until
 * then the order screens and the "today" lists show it on that day, and say "time to be set" while
 * the work has not begun.
 */
import { pmDueDay } from "@/components/pm/pm-model";
import { WO_WORK_TO_DO_STATUSES } from "@/lib/wo-open-rule";

export function woDayToTime(wo: {
  planned_start?: string | null | undefined;
  pm_due_at?: string | null | undefined;
  status_code?: string | null | undefined;
}): string | null {
  if (wo.planned_start || !WO_WORK_TO_DO_STATUSES.has(wo.status_code ?? "")) return null;
  return pmDueDay(wo.pm_due_at);
}

const NOT_STARTED = new Set(["draft", "planning", "ready"]);

export function woTimeToBeSet(wo: Parameters<typeof woDayToTime>[0]): boolean {
  return NOT_STARTED.has(wo.status_code ?? "") && woDayToTime(wo) !== null;
}
