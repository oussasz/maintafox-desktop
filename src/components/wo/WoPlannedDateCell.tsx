/**
 * The list's planned end; else the plan's day of an order with no start yet. A late order is marked;
 * one made from a plan date says that date on hover: it, not the planned end, decides the lateness.
 */
import { useTranslation } from "react-i18next";

import { pmDueDay } from "@/components/pm/pm-model";
import { woDayToTime, woTimeToBeSet } from "@/lib/wo-plan-day";
import { formatDate } from "@/utils/format-date";
import type { WorkOrder } from "@shared/ipc-types";

export function WoPlannedDateCell({ wo }: { wo: WorkOrder }) {
  const { t, i18n } = useTranslation("ot");
  const day = wo.planned_end ? null : woDayToTime(wo);
  const at = wo.planned_end ?? (day ? `${day}T12:00:00` : null);
  return (
    <span className="whitespace-nowrap text-xs text-text-muted">
      {at ? formatDate(at, i18n.language) : "—"}
      {woTimeToBeSet(wo) && !wo.planned_end ? (
        <span className="block">{t("calendar.timeToBeSet")}</span>
      ) : null}
      {wo.overdue ? (
        <span
          className="block font-medium text-tone-danger-fg"
          {...(wo.pm_due_at
            ? {
                title: t("planning.pmDueHint", {
                  date: formatDate(`${pmDueDay(wo.pm_due_at)}T12:00:00`, i18n.language),
                }),
              }
            : {})}
        >
          {t("dashboard.overdue")}
        </span>
      ) : null}
    </span>
  );
}
