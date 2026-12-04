import { statusToI18nKey } from "@/utils/wo-status";
import type { WorkOrder } from "@shared/ipc-types";

import type { MobileT } from "../i18n";

/**
 * A work order's status in the app language. The statuses are the fixed workflow of the engine
 * (not reference data), translated by code exactly as on the desktop (`statusToI18nKey`); the
 * engine's own label (stored in English) is shown only for a code this version does not know.
 */
export function woStatusText(
  wo: Pick<WorkOrder, "status_code" | "status_label">,
  t: MobileT,
): string | null {
  const code = wo.status_code ?? null;
  const key = code ? statusToI18nKey(code) : "unknown";
  if (key !== "unknown") return t(`wo.status.${key}`);
  return wo.status_label ?? code;
}
