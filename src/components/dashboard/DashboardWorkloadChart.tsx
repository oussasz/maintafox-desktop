/**
 * Activity chart (`get_dashboard_workload_chart`, one query): requests submitted, work orders
 * closed and PM occurrences due per day. A series the user may not see is not drawn (the backend
 * sends `null`, never 0). Loading, error with retry and empty states are the panel's own.
 */
import { BarChart3, LineChart } from "lucide-react";
import { useCallback, useState } from "react";
import { useTranslation } from "react-i18next";

import { ChartCard, DV, TrendChart } from "@/components/dataviz";
import { useFormatters } from "@/hooks/use-formatters";
import { getDashboardWorkloadChart } from "@/services/dashboard-service";
import type { HomePeriod } from "@/services/home-service";
import type { DashboardWorkloadChart as Chart } from "@shared/ipc-types";

import { HomeNote, HomePanel, HomeSection, usePanelLoad } from "./home/HomeParts";

const SERIES = [
  { key: "di_created" as const, color: DV.series[0], labelKey: "chart.diCreated" as const },
  { key: "wo_completed" as const, color: DV.series[1], labelKey: "chart.woCompleted" as const },
  { key: "pm_due" as const, color: DV.series[2], labelKey: "chart.pmDue" as const },
];

const HEIGHT = 233;

export function DashboardWorkloadChart({ refreshSignal = 0 }: { refreshSignal?: number }) {
  const { t } = useTranslation("dashboard");
  const [period, setPeriod] = useState<HomePeriod>(7);
  const load = useCallback(() => getDashboardWorkloadChart(period), [period]);
  const state = usePanelLoad<Chart>(load, refreshSignal);
  return (
    <HomePanel
      icon={BarChart3}
      title={t("chart.title", { days: period })}
      period={period}
      onPeriodChange={setPeriod}
      state={state}
      testId="home-workload"
    >
      {state.data ? <WorkloadBody chart={state.data} /> : null}
    </HomePanel>
  );
}

/**
 * Three different measures (requests, closed work orders, preventive occurrences): one line each,
 * never stacked into a total that means nothing. The table view and CSV carry every figure.
 */
function WorkloadBody({ chart }: { chart: Chart }) {
  const { t } = useTranslation("dashboard");
  const { t: td } = useTranslation("common");
  const { formatDate, formatNumber } = useFormatters();
  const { days } = chart;
  const series = SERIES.filter((s) => days.some((d) => d[s.key] !== null));
  const hasData = days.some((d) => series.some((s) => (d[s.key] ?? 0) > 0));
  const tickEvery = Math.max(1, Math.ceil(days.length / 5));

  return (
    <HomeSection
      title={t("chart.sectionTitle")}
      definitions={[
        { label: t("chart.diCreated"), text: t("home.def.chartDi") },
        { label: t("chart.woCompleted"), text: t("home.def.chartWo") },
        { label: t("chart.pmDue"), text: t("home.def.chartPm") },
      ]}
    >
      {series.length === 0 ? (
        <HomeNote>{t("chart.noSeries")}</HomeNote>
      ) : !hasData ? (
        <HomeNote>{t("chart.emptyPeriod", { count: chart.period_days })}</HomeNote>
      ) : (
        <ChartCard
          testId="home-workload-card"
          className="border-0 bg-transparent p-0 shadow-none"
          title=""
          height={HEIGHT}
          exportName="activite-par-jour"
          legend={series.map((s) => ({ label: t(s.labelKey), color: s.color, kind: "line" }))}
          views={[
            {
              id: "trend",
              label: td("dataviz.views.trend"),
              icon: LineChart,
              render: () => (
                <TrendChart
                  height={HEIGHT}
                  dots={days.length <= 14}
                  yDomain={[
                    0,
                    Math.max(1, ...days.flatMap((d) => series.map((s) => d[s.key] ?? 0))),
                  ]}
                  yFormat={(v) => formatNumber(Math.round(v))}
                  xTicks={days
                    .map((d, i) => ({ v: i, label: formatDate(d.date) }))
                    .filter((_, i) => i % tickEvery === 0)}
                  xLabel={(x) => formatDate(days[x]?.date ?? "")}
                  series={series.map((s) => ({
                    id: s.key,
                    label: t(s.labelKey),
                    color: s.color,
                    points: days.map((d, i) => ({ x: i, y: d[s.key] ?? 0 })),
                  }))}
                />
              ),
            },
          ]}
          table={{
            columns: [
              { key: "date", label: td("dataviz.period") },
              ...series.map((s) => ({ key: s.key, label: t(s.labelKey), align: "end" as const })),
            ],
            rows: days.map((d) => ({
              date: formatDate(d.date),
              ...Object.fromEntries(series.map((s) => [s.key, d[s.key] ?? 0])),
            })),
          }}
        />
      )}
    </HomeSection>
  );
}
