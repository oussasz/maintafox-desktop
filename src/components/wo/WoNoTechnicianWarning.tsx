import { useTranslation } from "react-i18next";

import type { WorkOrder } from "@shared/ipc-types";

/** The statuses of "Open (work to do)" (`wo::backlog::OPEN_STATUS_SQL`). */
const WORK_TO_DO = new Set(["draft", "planning", "ready", "in_progress", "on_hold"]);

/**
 * When the sheet lets the technician be named: not in a frozen week (the assignment fields are
 * locked), and no more once the order is started.
 */
function namingHint(status: string, frozen: boolean): "chooseNow" | "chooseLater" | null {
  if (status === "planning" || status === "ready") return frozen ? null : "chooseNow";
  return status === "draft" ? "chooseLater" : null;
}

/**
 * The phone's "My work orders" lists a work order only to its primary responsible
 * (`WorkOrdersScreen`): an open order without one, a crew-only order included, is on no
 * technician's list (scanning the equipment still shows it). Says so on the order's sheet.
 */
export function WoNoTechnicianWarning({ wo, canEdit }: { wo: WorkOrder; canEdit: boolean }) {
  const { t } = useTranslation("ot");
  const status = wo.status_code ?? "";
  if (wo.primary_responsible_id != null || !WORK_TO_DO.has(status)) return null;
  const hint = canEdit ? namingHint(status, Boolean(wo.schedule_frozen)) : null;
  return (
    <div
      role="status"
      className="rounded-tile border border-tone-warning-border bg-tone-warning-bg px-3 py-2 text-sm text-tone-warning-fg"
    >
      <p className="font-medium">{t("detail.noTechnician.message")}</p>
      {wo.assigned_team_id != null ? (
        <p className="mt-1 text-xs">{t("detail.noTechnician.teamOnly")}</p>
      ) : null}
      {hint ? <p className="mt-1 text-xs">{t(`detail.noTechnician.${hint}`)}</p> : null}
    </div>
  );
}
