/**
 * A work order made from a plan date has a day but no hour until someone plans its start. Until
 * then the order calendar and the "today" lists show it on that day, marked "time to be set".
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
