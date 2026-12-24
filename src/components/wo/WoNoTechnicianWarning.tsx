import { useTranslation } from "react-i18next";

import type { WorkOrder } from "@shared/ipc-types";

/** The statuses of "Open (work to do)" (`wo::backlog::OPEN_STATUS_SQL`). */
const WORK_TO_DO = new Set(["draft", "planning", "ready", "in_progress", "on_hold"]);

/**
 * The phone lists a work order only to its primary responsible (`WorkOrdersScreen`): an open order
 * without one, a crew-only order included, shows on no phone. Says so on the order's sheet.
 */
export function WoNoTechnicianWarning({ wo }: { wo: WorkOrder }) {
  const { t } = useTranslation("ot");
  if (wo.primary_responsible_id != null || !WORK_TO_DO.has(wo.status_code ?? "")) return null;
  return (
    <div
      role="status"
      className="rounded-tile border border-tone-warning-border bg-tone-warning-bg px-3 py-2 text-sm text-tone-warning-fg"
    >
      <p className="font-medium">{t("detail.noTechnician.message")}</p>
      {wo.assigned_team_id != null ? (
        <p className="mt-1 text-xs">{t("detail.noTechnician.teamOnly")}</p>
      ) : null}
    </div>
  );
}
