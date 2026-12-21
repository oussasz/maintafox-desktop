import { LineChart } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { ChartCard, DV, TrendChart } from "@/components/dataviz";
import { useFormatters } from "@/hooks/use-formatters";
import {
  type InspectionPointReading,
  listInspectionPointTrend,
} from "@/services/inspection-service";

interface PointTrendChartProps {
  templateId: number;
  checkpointCode: string;
  /** Months shown (the readings of every round of the checklist, all versions). */
  months?: number;
}

const HEIGHT = 200;

/**
 * L1-19: the curve of one measurement point over the months, with its normal and warning limits,
 * so a drift shows before an alert. Readings come from every round of the checklist.
 * Control chart of the shared chart system: the normal range is the shaded zone, the warning
 * limits are lines, and a reading keeps the colour of the result recorded for it.
 */
export function PointTrendChart({ templateId, checkpointCode, months = 12 }: PointTrendChartProps) {
  const { t } = useTranslation("inspections");
  const { formatNumber, formatDate } = useFormatters();
  const [readings, setReadings] = useState<InspectionPointReading[] | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setReadings(null);
    setFailed(false);
    listInspectionPointTrend(templateId, checkpointCode, months * 31)
      .then((r) => {
        if (!cancelled) setReadings(r);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [templateId, checkpointCode, months]);

  const model = useMemo(() => {
    const last = readings?.[readings.length - 1];
    if (!readings || !last) return null;
    let previous = -Infinity;
    const points = readings.map((reading) => {
      // Two readings of the same instant stay two points of the curve.
      const x = Math.max(new Date(reading.recorded_at).getTime(), previous + 1);
      previous = x;
      return { x, y: reading.numeric_value, reading };
    });
    const limits = [last.normal_min, last.normal_max, last.warning_min, last.warning_max].filter(
      (v): v is number => v != null,
    );
    const values = [...points.map((p) => p.y), ...limits];
    const lo = Math.min(...values);
    const hi = Math.max(...values);
    // The axis follows the readings and their limits, not zero: a drift stays visible.
    const pad = (hi - lo || Math.abs(hi) || 1) * 0.1;
    return {
      points,
      last,
      domain: [lo - pad, hi + pad] as [number, number],
      at: new Map(points.map((p) => [p.x, p.reading])),
    };
  }, [readings]);

  if (failed) return <p className="text-xs text-tone-danger-fg">{t("trend.failed")}</p>;
  if (readings == null) return <p className="text-xs text-text-muted">{t("trend.loading")}</p>;
  if (!model) return <p className="text-xs text-text-muted">{t("trend.none", { months })}</p>;

  const { points, last, domain, at } = model;
  // Readings and limits are shown as recorded: no compact form, no rounding to two decimals.
  const exact = (v: number) => formatNumber(v, { maximumFractionDigits: 6 });
  const unit = last.measurement_unit ?? "";
  const { normal_min: nMin, normal_max: nMax, warning_min: wMin, warning_max: wMax } = last;
  // Equal limits would shade nothing: they are drawn as lines, like a one-sided range.
  const zone = nMin != null && nMax != null && nMin < nMax ? { y0: nMin, y1: nMax } : null;
  const limit = (
    y: number | null,
    key: "warnMin" | "warnMax" | "normalMin" | "normalMax",
    tone: "hi" | "muted",
    labelSide: "start" | "end",
  ) =>
    y == null
      ? []
      : [
          {
            y,
            label: t(`trend.${key}`, { value: exact(y) }),
            tone,
            labelSide,
          },
        ];
  // A normal limit and the warning limit next to it are often close: their labels sit at
  // opposite ends of the chart.
  const thresholds = [
    ...limit(wMax, "warnMax", "hi", "start"),
    ...limit(wMin, "warnMin", "hi", "end"),
    // A normal range with one side only cannot be shaded: it is drawn as a line.
    ...(zone
      ? []
      : [
          ...limit(nMax, "normalMax", "muted", "end"),
          ...limit(nMin, "normalMin", "muted", "start"),
        ]),
  ];
  // The axis dates the first and last readings.
  const xTicks = points
    .filter((_, i) => i === 0 || i === points.length - 1)
    .map((p) => ({ v: p.x, label: formatDate(p.reading.recorded_at) }));
  const plain = (v: number) => formatNumber(v, { useGrouping: false, maximumFractionDigits: 6 });

  return (
    <figure
      data-testid="point-trend"
      // Keys the chart has used (arrows between its views) stay here: the round runner reads
      // the same arrows to change checkpoint, which would drop an unsaved reading.
      onKeyDown={(e) => {
        if (e.defaultPrevented) e.stopPropagation();
      }}
      aria-label={t("trend.aria", { code: checkpointCode, count: readings.length, months })}
      className="max-w-3xl"
    >
      <ChartCard
        title={t("trend.title")}
        unit={unit}
        verdict={t("trend.count", { count: readings.length, months })}
        height={HEIGHT}
        exportName={`point-${checkpointCode}`}
        legend={[
          { label: t("trend.series"), color: "var(--dv-1)", kind: "line" },
          ...(zone
            ? [
                {
                  label: t("trend.normalZone", {
                    min: exact(zone.y0),
                    max: exact(zone.y1),
                  }),
                  color: "color-mix(in srgb, var(--dv-1) 25%, transparent)",
                  kind: "bar" as const,
                },
              ]
            : []),
          { label: t("result.warning"), color: DV.hi },
          { label: t("result.fail"), color: DV.bad },
        ]}
        views={[
          {
            id: "line",
            label: t("trend.line"),
            icon: LineChart,
            render: () => (
              <TrendChart
                height={HEIGHT}
                series={[{ id: "readings", label: t("trend.series"), points }]}
                xTicks={xTicks}
                xLabel={(x) => formatDate(at.get(x)?.recorded_at ?? x)}
                yDomain={domain}
                yFormat={exact}
                {...(unit ? { unit } : {})}
                {...(zone ? { zone } : {})}
                thresholds={thresholds}
                flag={(_, x) => {
                  const status = at.get(x)?.result_status;
                  return status === "pass" ? false : status === "warning" ? true : "bad";
                }}
                dots
              />
            ),
          },
        ]}
        table={{
          columns: [
            { key: "date", label: t("trend.date") },
            {
              key: "value",
              label: unit ? `${t("trend.value")} (${unit})` : t("trend.value"),
              align: "end",
            },
            { key: "result", label: t("trend.result") },
          ],
          rows: readings.map((r) => ({
            date: formatDate(r.recorded_at),
            value: plain(r.numeric_value),
            result: t(`result.${r.result_status}`),
          })),
        }}
      />
    </figure>
  );
}

/** The curve of a point, hidden until asked for (the field screen stays light). */
export function PointTrendToggle({
  templateId,
  checkpointCode,
  months = 12,
}: PointTrendChartProps) {
  const { t } = useTranslation("inspections");
  const [open, setOpen] = useState(false);
  return (
    <div className="space-y-2">
      <button
        type="button"
        className="text-sm text-primary underline underline-offset-2"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        {open ? t("trend.hide") : t("trend.show")}
      </button>
      {open ? (
        <PointTrendChart templateId={templateId} checkpointCode={checkpointCode} months={months} />
      ) : null}
    </div>
  );
}
