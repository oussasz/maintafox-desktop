/**
 * Trend of a role-dashboard tile: the change against the previous period, with the sense and the
 * "stable" band taken from the KPI registry by the caller (never written here). Reuses
 * `periodTrend`, so a small count moves in units and a percentage in points.
 */
import { type KpiTrend, periodTrend } from "@/components/analytics/analytics-kpi-trend";
import type { OverviewKpiTrendSense } from "@shared/ipc-types";

export type RoleTrendKind = "count" | "percent" | "measure";

/**
 * @param current the figure now; `null` (not available) gives no trend
 * @param previous the figure one period earlier; `null` gives no trend
 * @param kind `percent`: both figures are percentages (0..100), compared in points
 */
export function pairTrend(
  current: number | null | undefined,
  previous: number | null | undefined,
  sense: OverviewKpiTrendSense,
  stableBelow: number,
  kind: RoleTrendKind,
): KpiTrend | null {
  if (current == null || previous == null) return null;
  const scale = kind === "percent" ? 0.01 : 1;
  return periodTrend(
    {
      key: "role",
      value: current * scale,
      previous_value: previous * scale,
      available: true,
      quality_badge: null,
      catalog_id: null,
    },
    sense,
    kind === "percent" ? { stablePoints: stableBelow } : undefined,
    stableBelow,
    kind === "count",
  );
}

/** "▲" or "▼" for a move up or down; "" when the figure is stable. */
export function trendArrow(trend: KpiTrend): string {
  const change = trend.points ?? trend.delta ?? trend.percent;
  if (change === 0) return "";
  return change > 0 ? "▲" : "▼";
}
