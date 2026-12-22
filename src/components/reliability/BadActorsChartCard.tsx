/**
 * "Équipements pénalisants" chart card: the downtime Pareto (sorted bars, cumulative share, the vital few
 * in solid) and the MTBF × MTTR quadrant (bubble = downtime), plus the numbers as a table with CSV.
 * Replaces the old hand-drawn ParetoChart (dual axis) with the shared chart system.
 */
import { BarChart3, ScatterChart } from "lucide-react";
import { useTranslation } from "react-i18next";

import { ChartCard, ParetoPlus, Quadrant } from "@/components/dataviz";
import { useFormatters } from "@/hooks/use-formatters";
import type { FleetAssetRow } from "@/services/reliability-study-service";

const HEIGHT = 377;

export function BadActorsChartCard({
  rows,
  totalDowntimeHours,
}: {
  /** Rows to draw, already sorted by downtime (largest first). */
  rows: readonly FleetAssetRow[];
  /** Downtime of the whole scope (not only the rows drawn): the cumulative share is taken against it. */
  totalDowntimeHours: number;
}) {
  const { t } = useTranslation("reliability");
  const { t: td } = useTranslation("common");
  const { formatNumber, formatPercent } = useFormatters();
  const withDowntime = rows.filter((r) => r.downtime_hours > 0);
  const total = totalDowntimeHours > 0 ? totalDowntimeHours : undefined;
  const points = withDowntime.flatMap((r) =>
    r.mtbf_hours != null && r.mttr_hours != null
      ? [{ label: r.asset_code, x: r.mtbf_hours, y: r.mttr_hours, r: r.downtime_hours }]
      : [],
  );
  const top = withDowntime[0];
  const verdict = top
    ? t("rams.badActors.paretoVerdict", {
        code: top.asset_code,
        hours: formatNumber(Math.round(top.downtime_hours)),
        share: formatPercent(top.downtime_share * 100),
      })
    : undefined;
  return (
    <ChartCard
      testId="rams-pareto-card"
      title={t("rams.badActors.paretoTitle")}
      unit={t("rams.badActors.paretoUnit")}
      help={t("rams.badActors.paretoHint")}
      verdict={verdict}
      state={withDowntime.length === 0 ? "empty" : "ready"}
      height={HEIGHT}
      exportName="equipements-penalisants"
      views={[
        {
          id: "pareto",
          label: td("dataviz.views.pareto"),
          icon: BarChart3,
          render: () => (
            <ParetoPlus
              items={withDowntime.map((r) => ({ label: r.asset_code, value: r.downtime_hours }))}
              unit={t("rams.badActors.paretoUnit")}
              height={HEIGHT}
              noun={t("rams.badActors.paretoNoun")}
              valueLabel={t("rams.badActors.legendHours")}
              {...(total != null ? { total } : {})}
            />
          ),
        },
        ...(points.length >= 3
          ? [
              {
                id: "quadrant",
                label: t("rams.badActors.quadrantView"),
                icon: ScatterChart,
                render: () => (
                  <Quadrant
                    points={points}
                    xTitle={t("rams.badActors.quadrantX")}
                    yTitle={t("rams.badActors.quadrantY")}
                    rTitle={t("rams.badActors.legendHours")}
                    height={HEIGHT}
                  />
                ),
              },
            ]
          : []),
      ]}
      table={{
        columns: [
          { key: "asset", label: t("rams.fleet.colAsset") },
          { key: "hours", label: t("rams.fleet.colDowntime"), align: "end" },
          { key: "share", label: t("rams.badActors.colShare"), align: "end" },
          { key: "mtbf", label: t("rams.badActors.quadrantX"), align: "end" },
          { key: "mttr", label: t("rams.badActors.quadrantY"), align: "end" },
        ],
        rows: withDowntime.map((r) => ({
          asset: r.asset_code,
          hours: Math.round(r.downtime_hours),
          share: Math.round(r.downtime_share * 1000) / 10,
          mtbf: r.mtbf_hours != null ? Math.round(r.mtbf_hours) : "",
          mttr: r.mttr_hours != null ? Math.round(r.mttr_hours * 10) / 10 : "",
        })),
      }}
    />
  );
}
