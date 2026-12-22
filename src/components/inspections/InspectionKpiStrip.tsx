/**
 * Module figures (PRD §6.25): rounds due / done / overdue / missed, compliance and open
 * anomalies. Each tile opens the list that reproduces its figure (`kpiDrillDown`).
 */
import { useTranslation } from "react-i18next";

import { KpiTile } from "@/components/metrics/KpiTile";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui";
import { ErrorState } from "@/components/ui/data-state";
import { useFormatters } from "@/hooks/use-formatters";
import type { InspectionKpis } from "@shared/ipc-types";

import type { InspectionKpiKey } from "./inspection-rules";

/** Periods offered for the figures (days). */
export const KPI_PERIOD_CHOICES = [7, 30, 90] as const;

interface InspectionKpiStripProps {
  kpis: InspectionKpis | null;
  error: unknown;
  loading: boolean;
  periodDays: number;
  onPeriodChange: (days: number) => void;
  onOpen: (key: InspectionKpiKey) => void;
  onRetry: () => void;
}

export function InspectionKpiStrip({
  kpis,
  error,
  loading,
  periodDays,
  onPeriodChange,
  onOpen,
  onRetry,
}: InspectionKpiStripProps) {
  const { t } = useTranslation("inspections");
  const { formatNumber } = useFormatters();

  if (error != null && kpis == null) {
    return (
      <ErrorState error={error} title={t("kpi.loadError")} onRetry={onRetry} retrying={loading} />
    );
  }
  const value = (n: number | undefined) => (n == null ? "—" : formatNumber(n));
  const periodHint = t("kpi.periodHint", { count: periodDays });

  const tiles: {
    key: InspectionKpiKey;
    label: string;
    value: string;
    unit?: string;
    hint: string;
    count: number;
    tone?: "danger" | "attention";
  }[] = [
    {
      key: "due",
      label: t("kpi.due"),
      value: value(kpis?.due_count),
      hint: periodHint,
      count: 0,
    },
    {
      key: "done",
      label: t("kpi.done"),
      value: value(kpis?.done_count),
      hint: periodHint,
      count: 0,
    },
    {
      key: "overdue",
      label: t("kpi.overdue"),
      value: value(kpis?.overdue_count),
      hint: t("kpi.nowHint"),
      count: kpis?.overdue_count ?? 0,
      tone: "danger",
    },
    {
      key: "missed",
      label: t("kpi.missed"),
      value: value(kpis?.missed_count),
      hint: periodHint,
      count: kpis?.missed_count ?? 0,
      tone: "danger",
    },
    {
      key: "compliance",
      label: t("kpi.compliance"),
      value:
        kpis?.compliance_pct == null
          ? "—"
          : formatNumber(kpis.compliance_pct, { maximumFractionDigits: 0 }),
      ...(kpis?.compliance_pct == null ? {} : { unit: "%" }),
      hint:
        kpis && kpis.due_count > 0
          ? t("kpi.complianceHint", { done: kpis.done_on_time_count, due: kpis.due_count })
          : t("kpi.complianceNone"),
      count: 0,
    },
    {
      key: "anomalies",
      label: t("kpi.openAnomalies"),
      value: value(kpis?.open_anomaly_count),
      hint: t("kpi.nowHint"),
      count: kpis?.open_anomaly_count ?? 0,
      tone: "attention",
    },
  ];

  return (
    <section
      aria-label={t("kpi.title")}
      className="space-y-2 [container-type:inline-size]"
      data-testid="inspection-kpis"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold text-text-primary">{t("kpi.title")}</h2>
        <div className="flex items-center gap-2">
          <label htmlFor="inspection-kpi-period" className="text-xs text-text-muted">
            {t("kpi.period")}
          </label>
          <Select value={String(periodDays)} onValueChange={(v) => onPeriodChange(Number(v))}>
            <SelectTrigger id="inspection-kpi-period" className="w-40">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {KPI_PERIOD_CHOICES.map((d) => (
                <SelectItem key={d} value={String(d)}>
                  {t("kpi.periodOption", { count: d })}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>
      {/* The columns follow the width of the strip itself, never the window's. */}
      <div className="grid grid-cols-2 gap-f8 [@container(min-width:520px)_and_(max-width:1079.98px)]:grid-cols-3 [@container(min-width:1080px)]:grid-cols-6">
        {tiles.map((tile) => (
          <KpiTile
            key={tile.key}
            label={tile.label}
            value={tile.value}
            {...(tile.unit ? { unit: tile.unit } : {})}
            hint={tile.hint}
            onOpen={() => onOpen(tile.key)}
            // A tint only when the figure is above 0.
            {...(tile.tone && tile.count > 0 ? { tone: tile.tone } : {})}
          />
        ))}
      </div>
    </section>
  );
}
