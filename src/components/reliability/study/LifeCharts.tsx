/**
 * The three charts of the "Données de vie" step on the shared chart system: the Weibull probability
 * plot (with the study's own ranks and confidence band), the survival R(t) and failure-rate h(t)
 * curves as two views (never a dual axis), and the cost-rate curve with its optimum flagged.
 */
import * as d3 from "d3";
import { LineChart, ScatterChart, TrendingDown } from "lucide-react";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";

import { ChartCard, DV, TrendChart, WeibullPlot } from "@/components/dataviz";
import { cn } from "@/lib/utils";

type Fmt = (v: number, digits?: number) => string;

/** Value of a curve at an age: the nearest computed point (curves are dense). */
function nearest<T extends { x: number }>(pts: readonly T[], at: number): T | undefined {
  let best: T | undefined;
  for (const p of pts)
    if (best === undefined || Math.abs(p.x - at) < Math.abs(best.x - at)) best = p;
  return best;
}

const ticksOf = (max: number, fmt: Fmt) => d3.ticks(0, max, 5).map((v) => ({ v, label: fmt(v) }));

export function WeibullLifeCard({
  fit,
  points,
  band,
  unit,
  fmt,
  className,
}: {
  fit: {
    beta: number;
    eta: number;
    beta_lower: number;
    beta_upper: number;
    eta_lower: number;
    eta_upper: number;
    b10: number;
  };
  points: { time: number; median_rank: number }[];
  band: { time: number; unreliability: number; lower: number; upper: number }[];
  /** Name of the time basis, e.g. "heures de marche". */
  unit: string;
  fmt: Fmt;
  className?: string;
}) {
  const { t } = useTranslation("reliability");
  return (
    <ChartCard
      testId="rams-weibull-card"
      {...(className ? { className } : {})}
      title={t("rams.life.plotTitle")}
      help={t("rams.life.plotHint")}
      state={points.length === 0 ? "empty" : "ready"}
      height={340}
      exportName="weibull"
      views={[
        {
          id: "weibull",
          label: t("rams.life.plotView"),
          icon: ScatterChart,
          render: () => (
            <WeibullPlot
              beta={fit.beta}
              eta={fit.eta}
              b10={fit.b10}
              points={points.map((p) => ({ time: p.time, rank: p.median_rank }))}
              band={band}
              xTitle={t("rams.life.plotX", { unit })}
              height={340}
            />
          ),
        },
      ]}
      table={{
        columns: [
          { key: "age", label: t("rams.life.plotX", { unit }), align: "end" },
          { key: "rank", label: t("rams.life.plotY"), align: "end" },
        ],
        rows: points.map((p) => ({ age: fmt(p.time), rank: `${fmt(p.median_rank * 100, 1)} %` })),
      }}
    />
  );
}

export function SurvivalLifeCard({
  curve,
  proposedInterval,
  currentInterval,
  unit,
  fmt,
  className,
}: {
  curve: { time: number; reliability: number; hazard: number }[];
  proposedInterval: number | null;
  currentInterval: number | null;
  unit: string;
  fmt: Fmt;
  className?: string;
}) {
  const { t } = useTranslation("reliability");
  const finite = useMemo(() => curve.filter((c) => Number.isFinite(c.hazard)), [curve]);
  const tMax = curve.at(-1)?.time ?? 1;
  const markers = (pts: { x: number; y: number }[]) => [
    ...(currentInterval != null && currentInterval <= tMax
      ? [
          {
            x: currentInterval,
            y: nearest(pts, currentInterval)?.y ?? 0,
            label: t("rams.life.currentLegend"),
            below: true,
          },
        ]
      : []),
    ...(proposedInterval != null && proposedInterval <= tMax
      ? [
          {
            x: proposedInterval,
            y: nearest(pts, proposedInterval)?.y ?? 0,
            label: t("rams.life.proposedLegend"),
            dot: true,
          },
        ]
      : []),
  ];
  const surv = curve.map((c) => ({ x: c.time, y: c.reliability * 100 }));
  const haz = finite.map((c) => ({ x: c.time, y: c.hazard * 1000 }));
  const xTicks = ticksOf(tMax, fmt);
  return (
    <ChartCard
      testId="rams-survival-card"
      className={cn("self-start", className)}
      title={t("rams.life.curveTitle")}
      help={t("rams.life.curveHint")}
      state={curve.length === 0 ? "empty" : "ready"}
      height={270}
      exportName="fiabilite-taux-defaillance"
      views={[
        {
          id: "reliability",
          label: t("rams.life.reliabilityLegend"),
          icon: LineChart,
          render: () => (
            <TrendChart
              height={270}
              series={[{ id: "r", label: t("rams.life.reliabilityLegend"), points: surv }]}
              xTicks={xTicks}
              yDomain={[0, 100]}
              yFormat={(v) => `${fmt(v)} %`}
              xTitle={t("rams.life.ageAxis", { unit })}
              notes={markers(surv)}
            />
          ),
        },
        {
          id: "hazard",
          label: t("rams.life.hazardLegend"),
          icon: TrendingDown,
          render: () => (
            <TrendChart
              height={270}
              series={[
                {
                  id: "h",
                  label: `${t("rams.life.hazardLegend")} (${t("rams.life.hazardUnit")})`,
                  color: "var(--dv-2)",
                  points: haz,
                },
              ]}
              xTicks={xTicks}
              yFormat={(v) => fmt(v, 3)}
              unit={t("rams.life.hazardUnit")}
              xTitle={t("rams.life.ageAxis", { unit })}
              notes={markers(haz)}
            />
          ),
        },
      ]}
      table={{
        columns: [
          { key: "age", label: t("rams.life.ageAxis", { unit }), align: "end" },
          { key: "r", label: `${t("rams.life.reliabilityLegend")} (%)`, align: "end" },
          {
            key: "h",
            label: `${t("rams.life.hazardLegend")} (${t("rams.life.hazardUnit")})`,
            align: "end",
          },
        ],
        rows: curve.map((c) => ({
          age: fmt(c.time),
          r: fmt(c.reliability * 100, 1),
          h: Number.isFinite(c.hazard) ? fmt(c.hazard * 1000, 3) : "",
        })),
      }}
    />
  );
}

export function CostRateLifeCard({
  curve,
  runToFailureRate,
  currentInterval,
  proposed,
  unit,
  currency,
  fmt,
}: {
  curve: { interval: number; cost_rate: number }[];
  runToFailureRate: number;
  currentInterval: number | null;
  proposed: { interval: number; cost_rate: number } | null;
  unit: string;
  currency: string;
  fmt: Fmt;
}) {
  const { t } = useTranslation("reliability");
  const data = useMemo(() => curve.filter((c) => Number.isFinite(c.cost_rate)), [curve]);
  const tMax = data.at(-1)?.interval ?? 1;
  const values = data.map((c) => c.cost_rate);
  // Very short intervals cost far more than anything useful: the drawing stops at twice the
  // run-to-failure rate (the table keeps every value).
  const top = Math.min(Math.max(...values, runToFailureRate), runToFailureRate * 2.2);
  const lowRaw = Math.min(...values, runToFailureRate) * 0.9;
  // A flat or empty curve (run-to-failure rate 0) would give an empty scale: widen it.
  const low = lowRaw < top ? lowRaw : 0;
  const yMax = top > low ? top : low + 1;
  const pts = data.map((c) => ({ x: c.interval, y: Math.min(c.cost_rate, top) }));
  const yTitle = t("rams.cost.chartY", { currency });
  return (
    <ChartCard
      testId="rams-cost-card"
      className="border-0 bg-transparent p-0 shadow-none"
      title={t("rams.cost.chartTitle")}
      help={t("rams.cost.hint")}
      unit={yTitle}
      state={data.length === 0 ? "empty" : "ready"}
      height={220}
      exportName="cout-par-heure"
      legend={[
        { label: t("rams.cost.costRateLegend"), color: "var(--dv-1)", kind: "line" },
        { label: t("rams.cost.rtfLegend"), color: DV.muted, kind: "line" },
      ]}
      views={[
        {
          id: "cost",
          label: t("rams.cost.costRateLegend"),
          icon: LineChart,
          render: () => (
            <TrendChart
              height={220}
              series={[{ id: "c", label: t("rams.cost.costRateLegend"), points: pts }]}
              xTicks={ticksOf(tMax, fmt)}
              yDomain={[low, yMax]}
              yFormat={(v) => fmt(v, 2)}
              unit={currency}
              xTitle={t("rams.cost.chartX", { unit })}
              thresholds={[{ y: runToFailureRate, label: t("rams.cost.rtfLegend"), tone: "muted" }]}
              notes={[
                ...(currentInterval != null && currentInterval <= tMax
                  ? [
                      {
                        x: currentInterval,
                        y: nearest(pts, currentInterval)?.y ?? top,
                        label: t("rams.cost.currentLegend", { hours: fmt(currentInterval) }),
                        below: true,
                      },
                    ]
                  : []),
                ...(proposed
                  ? [
                      {
                        x: proposed.interval,
                        y: Math.min(proposed.cost_rate, top),
                        label: t("rams.cost.proposedLegend"),
                        dot: true,
                      },
                    ]
                  : []),
              ]}
            />
          ),
        },
      ]}
      table={{
        columns: [
          { key: "i", label: t("rams.cost.chartX", { unit }), align: "end" },
          { key: "c", label: yTitle, align: "end" },
        ],
        rows: data.map((c) => ({ i: fmt(c.interval), c: fmt(c.cost_rate, 2) })),
      }}
    />
  );
}
