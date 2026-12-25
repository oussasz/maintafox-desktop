/**
 * The list's planned end; else the plan's day of an order with no start yet. A late order is marked,
 * with its due day when that is not the day shown.
 */
import { useTranslation } from "react-i18next";

import { woDueDayToSay, woLocalDay } from "@/lib/wo-late";
import { woDayToTime, woTimeToBeSet } from "@/lib/wo-plan-day";
import { formatDate, formatShortDate } from "@/utils/format-date";
import type { WorkOrder } from "@shared/ipc-types";

export function WoPlannedDateCell({ wo }: { wo: WorkOrder }) {
  const { t, i18n } = useTranslation("ot");
  const day = wo.planned_end ? null : woDayToTime(wo);
  const at = wo.planned_end ?? (day ? `${day}T12:00:00` : null);
  const due = woDueDayToSay(wo, woLocalDay(wo.planned_end) ?? day);
  return (
    <span className="whitespace-nowrap text-xs text-text-muted">
      {at ? formatDate(at, i18n.language) : "—"}
      {woTimeToBeSet(wo) && !wo.planned_end ? (
        <span className="block">{t("calendar.timeToBeSet")}</span>
      ) : null}
      {wo.overdue ? (
        <span className="block font-medium text-tone-danger-fg">{t("dashboard.overdue")}</span>
      ) : null}
      {due ? (
        <span className="block text-tone-danger-fg">
          {t("dashboard.dueOn", { date: formatShortDate(`${due}T12:00:00`, i18n.language) })}
        </span>
      ) : null}
    </span>
  );
}
