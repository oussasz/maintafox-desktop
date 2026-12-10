/**
 * The line under a saved availability model: when it was saved and the figures it came from
 * (equipment, failures, hours, MTBF, downtime), copied at save time. A validated study keeps
 * exactly these figures.
 */
import { useTranslation } from "react-i18next";

import { useFormatters } from "@/hooks/use-formatters";
import type { CapturedSource } from "@/services/reliability-model-service";

export function SavedSourceLine({
  saved,
  changed,
}: {
  saved: { saved_at: string; source: CapturedSource };
  changed: boolean;
}) {
  const { t } = useTranslation("reliability");
  const { formatDateTime, formatDecimal, formatNumber } = useFormatters();
  const s = saved.source;
  const parts: string[] = [
    t("rams.availability.savedAt", { date: formatDateTime(saved.saved_at) }),
  ];
  if (s.asset_code) {
    parts.push(
      t("rams.availability.savedFrom", {
        equipment: s.asset_name ? `${s.asset_code} — ${s.asset_name}` : s.asset_code,
      }),
    );
  }
  if (s.failures != null && s.hours != null) {
    parts.push(
      t("rams.availability.savedFigures", {
        failures: formatNumber(s.failures),
        hours: formatNumber(Math.round(s.hours)),
      }),
    );
  }
  if (s.mtbf_hours != null) {
    parts.push(t("rams.availability.savedMtbf", { value: formatDecimal(s.mtbf_hours, 1) }));
  }
  if (s.mean_down_time_hours != null) {
    parts.push(
      t("rams.availability.savedMdt", { value: formatDecimal(s.mean_down_time_hours, 1) }),
    );
  }
  if (s.fit) {
    parts.push(
      t("rams.availability.savedFit", {
        beta: formatDecimal(s.fit[0], 2),
        eta: formatDecimal(s.fit[1], 0),
      }),
    );
  }
  return (
    <p className="text-xs text-text-muted">
      {parts.join(" · ")}
      {changed ? (
        <span className="ms-2 font-medium text-tone-warning-fg">
          {t("rams.availability.unsaved")}
        </span>
      ) : null}
    </p>
  );
}
