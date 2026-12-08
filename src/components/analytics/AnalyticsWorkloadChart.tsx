import * as d3 from "d3";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";

import {
  CHART_COLORS,
  DEFAULT_MARGIN,
  getInnerDimensions,
  useContainerSize,
} from "@/components/charts/chart-utils";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { useFormatters } from "@/hooks/use-formatters";
import type { AnalyticsWorkloadDay } from "@shared/ipc-types";

/** Each series opens its list (the lists have no per-day filter: the bar opens the whole list). */
const SERIES = [
  {
    key: "di_created" as const,
    color: CHART_COLORS.primary,
    labelKey: "chart.diCreated" as const,
    to: "/requests",
  },
  {
    key: "wo_completed" as const,
    color: CHART_COLORS.success,
    labelKey: "chart.woCompleted" as const,
    to: "/work-orders",
  },
  {
    key: "pm_due" as const,
    color: CHART_COLORS.warning,
    labelKey: "chart.pmDue" as const,
    to: "/pm",
  },
];

const MARGIN = { ...DEFAULT_MARGIN, bottom: 40 };

export function AnalyticsWorkloadChart(props: {
  days: AnalyticsWorkloadDay[];
  horizonDays: number;
  qualityBadge?: string | null;
}) {
  const { t } = useTranslation("dashboard");
  const { formatDate, formatNumber } = useFormatters();
  const navigate = useNavigate();
  const { days, horizonDays, qualityBadge } = props;
  const [containerRef, containerSize] = useContainerSize<HTMLDivElement>();

  const width = containerSize.width;
  const height = 250;
  const { innerWidth, innerHeight } = getInnerDimensions(width, height, MARGIN);

  const xScale = d3
    .scaleBand()
    .domain(days.map((d) => d.date))
    .range([0, innerWidth])
    .padding(days.length > 40 ? 0.08 : 0.25);

  const maxY = d3.max(days, (d) => d.di_created + d.wo_completed + d.pm_due) ?? 1;
  const yScale = d3.scaleLinear().domain([0, maxY]).nice().range([innerHeight, 0]);

  // One label every few days so they never overlap, dated in the app language (dd/mm/yyyy).
  const tickEvery = Math.max(1, Math.ceil(days.length / 10));

  const xTicks = days.filter((_, i) => i % tickEvery === 0);
  // Counts: whole-number ticks only (no "0,5 work orders").
  const yTicks = yScale.ticks(6).filter(Number.isInteger);

  const hasData = days.some((d) => d.di_created + d.wo_completed + d.pm_due > 0);

  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-base font-medium">
          {t("chart.title", { days: horizonDays })}
        </CardTitle>
        {qualityBadge ? (
          <p className="text-xs text-tone-warning-fg">{t(`kpi.qualityBadge.${qualityBadge}`)}</p>
        ) : null}
      </CardHeader>
      <CardContent className="pb-4">
        {!hasData ? (
          <div className="flex h-[250px] items-center justify-center text-sm text-text-muted">
            {t("chart.empty")}
          </div>
        ) : (
          <>
            <div ref={containerRef} className="h-[250px] w-full">
              {width > 0 ? (
                <svg
                  width={width}
                  height={height}
                  role="img"
                  aria-label={t("chart.title", { days: horizonDays })}
                >
                  <g transform={`translate(${MARGIN.left},${MARGIN.top})`}>
                    {/* Axes drawn by React with the bars (not by d3 after the render), in the
                        muted text colour, so they show in light and dark and use the app font. */}
                    <g className="text-text-muted" aria-hidden>
                      <line y2={innerHeight} className="stroke-current" />
                      {yTicks.map((v) => (
                        <g key={v} transform={`translate(0,${yScale(v)})`}>
                          <line x2={-6} className="stroke-current" />
                          <text
                            x={-9}
                            dy="0.32em"
                            textAnchor="end"
                            className="fill-current text-[10px]"
                          >
                            {formatNumber(v)}
                          </text>
                        </g>
                      ))}
                      <g transform={`translate(0,${innerHeight})`}>
                        <line x2={innerWidth} className="stroke-current" />
                        {xTicks.map((d) => (
                          <g
                            key={d.date}
                            transform={`translate(${(xScale(d.date) ?? 0) + xScale.bandwidth() / 2},0)`}
                          >
                            <line y2={6} className="stroke-current" />
                            <text
                              y={9}
                              dy="0.71em"
                              textAnchor="middle"
                              className="fill-current text-[10px]"
                            >
                              {formatDate(d.date)}
                            </text>
                          </g>
                        ))}
                      </g>
                    </g>
                    {days.map((day) => {
                      const x0 = xScale(day.date) ?? 0;
                      let y0 = innerHeight;
                      return SERIES.map((s) => {
                        const v = day[s.key];
                        const h = innerHeight - yScale(v);
                        y0 -= h;
                        return (
                          <rect
                            key={`${day.date}-${s.key}`}
                            x={x0}
                            y={y0}
                            width={xScale.bandwidth()}
                            height={Math.max(0, h)}
                            fill={s.color}
                            className="cursor-pointer"
                            onClick={() => navigate(s.to)}
                          >
                            <title>{`${formatDate(day.date)} · ${t(s.labelKey)} : ${formatNumber(v)}`}</title>
                          </rect>
                        );
                      });
                    })}
                  </g>
                </svg>
              ) : null}
            </div>
            <div className="mt-2 flex flex-wrap gap-3 text-xs text-text-muted">
              {SERIES.map((s) => (
                <button
                  key={s.key}
                  type="button"
                  className="inline-flex items-center gap-1.5 hover:underline"
                  onClick={() => navigate(s.to)}
                >
                  <span
                    className="inline-block h-2.5 w-2.5 rounded-full"
                    style={{ background: s.color }}
                  />
                  {t(s.labelKey)}
                </button>
              ))}
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}
