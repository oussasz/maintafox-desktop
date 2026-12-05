/**
 * Trend badge for an Executive Dashboard KPI — shown only when the projection computed a real
 * previous-window value (never "no change" for a figure that has no baseline).
 */
import type { VisualMetricTrendSense } from "@/components/metrics/VisualMetricCard";
import type { Tone } from "@/design-system/tone";
import type { AnalyticsKpiValue } from "@shared/ipc-types";
import type { QualityBadgeCode } from "@shared/kpi-definitions";
import { DEFAULT_KPI_STABLE_BELOW } from "@shared/overview-kpi-registry";

export interface KpiTrend {
  /** Signed change in percent of the previous window, or 0 when stable. */
  percent: number;
  /** Set for a figure that is itself a percentage: the signed change in points, 0 when stable. */
  points?: number;
  /** Set for a small count: the signed change in units ("+3"), coloured by the KPI's sense. */
  delta?: number;
  sense: VisualMetricTrendSense;
}

/**
 * Counts below this on both sides are compared in units ("+3"), not in percent: going from 1 to
 * 4 requests is "+3", not an alarming "+300 %" (L7-08). The colour still follows the KPI's
 * sense, so a rising overdue count stays red.
 */
export const SMALL_COUNT_BELOW = 10;

/** The change in units when both figures are small counts, else `null`. */
export function smallCountChange(value: number, previous: number): number | null {
  if (!Number.isFinite(value) || !Number.isFinite(previous)) return null;
  return Math.max(Math.abs(value), Math.abs(previous)) < SMALL_COUNT_BELOW
    ? Math.round(value - previous)
    : null;
}

/**
 * `QUALITY_BADGE_CODES.INSUFFICIENT_BASELINE`, typed against the shared code list. Imported as a
 * type only: `kpi-definitions` and `overview-kpi-registry` import each other at runtime.
 */
const INSUFFICIENT_BASELINE: QualityBadgeCode = "insufficient_baseline";

/** Below this relative change the figure is reported as stable (the registry's default band). */
const STABLE_PERCENT = DEFAULT_KPI_STABLE_BELOW;

/** Options for a figure kept as a 0..1 ratio and shown as a percentage. */
export interface RatioTrendOptions {
  /** Change in percentage points below which the figure reads "stable". */
  stablePoints: number;
}

/**
 * @param direction whether a rise is good (`up-good`, e.g. MTBF), bad (`up-bad`, e.g. cost) or
 * neither (`neutral`, e.g. PM due today: the change is shown, never coloured).
 * @returns `null` when there is nothing honest to compare with.
 */
export function periodTrend(
  kpi: AnalyticsKpiValue | null | undefined,
  direction: "up-good" | "up-bad" | "neutral",
  ratio?: RatioTrendOptions,
  /** Relative change (percent) below which a figure that is not a percentage reads "stable". */
  stablePercent: number = STABLE_PERCENT,
  /** The figure is a count (requests, OT, items): small counts change in units. */
  count = false,
): KpiTrend | null {
  if (!kpi || !kpi.available) return null;
  if (kpi.quality_badge === INSUFFICIENT_BASELINE) return null;
  const { value, previous_value: previous } = kpi;
  if (!Number.isFinite(value) || !Number.isFinite(previous)) return null;
  if (ratio) {
    // A percentage moves in points ("+8 pts"), not as a relative percent of itself.
    const points = (value - previous) * 100;
    if (Math.abs(points) < ratio.stablePoints) return { percent: 0, points: 0, sense: "neutral" };
    const good = direction === "up-good" ? points > 0 : points < 0;
    if (direction === "neutral") return { percent: 0, points, sense: "neutral" };
    return { percent: 0, points, sense: good ? "up-good" : "up-bad" };
  }
  if (count) {
    const delta = smallCountChange(value, previous);
    if (delta === 0) return { percent: 0, sense: "neutral" };
    if (delta !== null) {
      if (direction === "neutral") return { percent: 0, delta, sense: "neutral" };
      const good = direction === "up-good" ? delta > 0 : delta < 0;
      return { percent: 0, delta, sense: good ? "up-good" : "up-bad" };
    }
  }
  if (previous === 0) return value === 0 ? { percent: 0, sense: "neutral" } : null;
  const percent = ((value - previous) / Math.abs(previous)) * 100;
  if (Math.abs(percent) < stablePercent) return { percent: 0, sense: "neutral" };
  const up = percent > 0;
  const good = direction === "up-good" ? up : !up;
  if (direction === "neutral") return { percent, sense: "neutral" };
  return { percent, sense: good ? "up-good" : "up-bad" };
}

/** The colour of a trend: its sense is already the verdict (a good or a bad move). */
export function kpiTrendTone(trend: KpiTrend): Tone | null {
  if (trend.sense === "up-good") return "success";
  if (trend.sense === "up-bad") return "danger";
  return null;
}
