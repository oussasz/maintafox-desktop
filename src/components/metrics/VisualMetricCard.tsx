import { HelpHint } from "@/components/ui/help-hint";
import { mfVisualMetric } from "@/design-system/tokens";
import { cn } from "@/lib/utils";
import type { OverviewKpiAccent, OverviewKpiVizKind } from "@shared/overview-kpi-registry";
import { OVERVIEW_KPI_ACCENTS } from "@shared/overview-kpi-registry";

import { VisualMetricViz, seriesUsableForViz } from "./visual-metric-viz";

export type VisualMetricTrendSense = "up-good" | "up-bad" | "neutral";

export interface VisualMetricCardProps {
  title: string;
  value: string;
  unit?: string | undefined;
  available?: boolean | undefined;
  unavailableLabel?: string | undefined;
  context?: string | undefined;
  /** Compact layout: the definition, held behind a "?" next to the title. */
  help?: string | undefined;
  trendLabel?: string | undefined;
  /** Hover / accessible description of the trend badge (e.g. the "stable" band). */
  trendTitle?: string | undefined;
  trendSense?: VisualMetricTrendSense | undefined;
  /** Typed right-column micro-viz. */
  vizKind?: OverviewKpiVizKind | undefined;
  /** Daily (or equally spaced) series for areaWave / waterfall / histogram. */
  series?: number[] | undefined;
  /** 0–100 for gauge. */
  gaugeValue?: number | undefined;
  /** "ring": full ring instead of the half gauge (home page). */
  gaugeStyle?: "semi" | "ring" | undefined;
  /** Count for alert micro-viz. */
  alertCount?: number | undefined;
  alertNormalLabel?: string | undefined;
  alertAttentionLabel?: string | undefined;
  /** Optional user accent for title + micro-viz stroke/fill. */
  accent?: OverviewKpiAccent | undefined;
  /**
   * "compact": a narrow strip card (title, value with its figure beside it, context under).
   * Default "row" keeps the wide card of the home page.
   */
  layout?: "row" | "compact" | undefined;
  /** With layout "compact" and no micro-viz: a slimmer strip card (about half the height). */
  dense?: boolean | undefined;
  /**
   * With layout "compact": the figure stands at the bottom of the card, so the figures of a row line
   * up when a title wraps. Only for a row where no card has a `context` line.
   */
  valueAtBottom?: boolean | undefined;
  onClick?: (() => void) | undefined;
  className?: string | undefined;
}

export function VisualMetricCard(props: VisualMetricCardProps) {
  const {
    title,
    value,
    unit,
    available = true,
    unavailableLabel = "—",
    context,
    help,
    trendLabel,
    trendTitle,
    trendSense = "neutral",
    vizKind,
    series,
    gaugeValue,
    gaugeStyle,
    alertCount,
    alertNormalLabel,
    alertAttentionLabel,
    accent = OVERVIEW_KPI_ACCENTS.DEFAULT,
    layout = "row",
    dense = false,
    valueAtBottom = false,
    onClick,
    className,
  } = props;

  const accentTone = mfVisualMetric.accentTone[accent] ?? mfVisualMetric.accentTone.default;

  const badgeTone =
    trendSense === "neutral"
      ? undefined
      : trendSense === "up-good"
        ? mfVisualMetric.badgeUp
        : mfVisualMetric.badgeDown;

  const usableSeries =
    vizKind === "areaWave" || vizKind === "waterfall" || vizKind === "histogram"
      ? seriesUsableForViz(series)
      : undefined;

  const showViz =
    available &&
    vizKind != null &&
    (vizKind === "gauge" || vizKind === "alert" || Boolean(usableSeries));

  const vizNode =
    showViz && vizKind ? (
      <VisualMetricViz
        kind={vizKind}
        {...(usableSeries ? { series: usableSeries } : {})}
        {...(gaugeValue != null ? { gaugeValue } : {})}
        {...(gaugeStyle ? { gaugeStyle } : {})}
        {...(alertCount != null ? { alertCount } : {})}
        {...(alertNormalLabel ? { alertNormalLabel } : {})}
        {...(alertAttentionLabel ? { alertAttentionLabel } : {})}
      />
    ) : null;

  const valueNode = (
    <div className={mfVisualMetric.valueRow}>
      <p className={cn(mfVisualMetric.value, layout === "compact" && "whitespace-nowrap")}>
        {available ? value : unavailableLabel}
        {available && unit ? <span className={mfVisualMetric.unit}> {unit}</span> : null}
      </p>
      {available && trendLabel ? (
        <span
          className={cn(mfVisualMetric.badge, badgeTone ?? accentTone)}
          {...(trendTitle ? { title: trendTitle } : {})}
        >
          {trendLabel}
        </span>
      ) : null}
    </div>
  );

  if (layout === "compact") {
    // The card is a div with a stretched button beneath its content, so the "?" is never a button
    // nested in a button. The content ignores the pointer except the "?".
    const valueText = available ? `${value}${unit ? ` ${unit}` : ""}` : unavailableLabel;
    return (
      <div
        className={cn(
          onClick ? mfVisualMetric.card : mfVisualMetric.cardStatic,
          "flex flex-col",
          className,
        )}
      >
        {onClick ? (
          <button
            type="button"
            onClick={onClick}
            aria-label={`${title}: ${valueText}${context ? `, ${context}` : ""}`}
            className="absolute inset-0 rounded-card focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          />
        ) : null}
        <div
          className={cn(
            mfVisualMetric.bodyCompact,
            dense && "gap-0 py-f5",
            valueAtBottom && "flex-1",
            onClick && "pointer-events-none relative",
          )}
        >
          <div className="flex min-w-0 items-center gap-x-f3">
            <p className={mfVisualMetric.titleCompact}>{title}</p>
            {help ? (
              <span className="pointer-events-auto relative z-10 shrink-0">
                <HelpHint label={title} align="start">
                  {help}
                </HelpHint>
              </span>
            ) : null}
          </div>
          <div
            className={cn(
              mfVisualMetric.valueLineCompact,
              dense && "min-h-0 [&>div]:mt-f3",
              valueAtBottom && "mt-auto",
            )}
          >
            {valueNode}
            {vizNode ? (
              <div className={cn(mfVisualMetric.vizWrapCompact, accentTone)}>{vizNode}</div>
            ) : null}
          </div>
          {context ? (
            <p className="line-clamp-2 text-xs leading-snug text-text-secondary">{context}</p>
          ) : null}
        </div>
      </div>
    );
  }

  const inner = (
    <div
      className={cn(
        mfVisualMetric.body,
        // An alert badge ("Attention") sits under the figure: beside it, it squeezes the title and the text into a narrow column.
        showViz && vizKind === "alert" && "flex-col items-stretch",
      )}
    >
      <div className={showViz ? mfVisualMetric.dataWithViz : mfVisualMetric.data}>
        <p className={cn(mfVisualMetric.title, accentTone)}>{title}</p>
        {context ? <p className={mfVisualMetric.context}>{context}</p> : null}
        {valueNode}
      </div>
      {vizNode ? (
        <div
          className={cn(
            mfVisualMetric.vizWrap,
            gaugeStyle === "ring" && vizKind === "gauge" && "min-w-0 flex-none basis-auto",
            vizKind === "alert" &&
              "h-auto min-h-0 min-w-0 flex-none basis-auto justify-start self-start",
            accentTone,
          )}
        >
          {vizNode}
        </div>
      ) : null}
    </div>
  );

  // Cards of a row stretch to the tallest one; a button would centre its content in that height,
  // so the titles would not share a line.
  if (onClick) {
    return (
      <button
        type="button"
        onClick={onClick}
        className={cn(mfVisualMetric.card, "flex flex-col", className)}
      >
        {inner}
      </button>
    );
  }

  return <div className={cn(mfVisualMetric.cardStatic, className)}>{inner}</div>;
}
