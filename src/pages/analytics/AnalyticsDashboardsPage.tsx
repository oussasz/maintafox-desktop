import { Settings2 } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";

import {
  ANALYTICS_WIDGET_LABEL_KEYS,
  AnalyticsCustomizeDialog,
} from "@/components/analytics/AnalyticsCustomizeDialog";
import { AnalyticsDiStatusChart } from "@/components/analytics/AnalyticsDiStatusChart";
import { AnalyticsWorkloadChart } from "@/components/analytics/AnalyticsWorkloadChart";
import { SmrpIndicatorsSection } from "@/components/analytics/SmrpIndicatorsSection";
import {
  type KpiTrend,
  kpiTrendTone,
  periodTrend,
} from "@/components/analytics/analytics-kpi-trend";
import { SmartFilterBar } from "@/components/filters/SmartFilterBar";
import { RefreshButton } from "@/components/layout/ModuleHeaderControls";
import { KpiTile } from "@/components/metrics/KpiTile";
import { MIN_RATE_WINDOW_DAYS, useFleetKpiText } from "@/components/reliability/use-fleet-kpi-text";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ErrorState, LoadingState } from "@/components/ui/data-state";
import { DateField } from "@/components/ui/date-field";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { HelpHint } from "@/components/ui/help-hint";
import { mfLayout } from "@/design-system/tokens";
import { useFormatters } from "@/hooks/use-formatters";
import { usePermissions } from "@/hooks/use-permissions";
import { useCanReadList } from "@/lib/list-access";
import { listLinks } from "@/lib/list-links";
import { isSessionActiveForBackgroundWork } from "@/lib/session-ready";
import { useWoOpenRuleText } from "@/lib/wo-open-rule";
import {
  type AnalyticsExecutiveDashboardWithSmrp,
  getAnalyticsDashboardLayout,
  getAnalyticsExecutiveDashboard,
} from "@/services/analytics-dashboard-service";
import { listOrgTree } from "@/services/org-node-service";
import { useSessionStore } from "@/store/session-store";
import {
  ANALYTICS_DASHBOARD_WIDGET_IDS,
  ANALYTICS_DASHBOARD_WIDGET_PERMISSION,
  type AnalyticsDashboardLayoutV1,
  buildRoleDefaultAnalyticsLayout,
  mergeWithDefaultAnalyticsLayout,
  parseAnalyticsDashboardLayoutJson,
} from "@shared/analytics-dashboard-layout";
import type { AnalyticsKpiValue, OrgTreeRow } from "@shared/ipc-types";
import {
  ANALYTICS_RAMS_BASE_PATH,
  DASHBOARD_KPI_DRILL_PATH,
  DASHBOARD_KPI_KEYS,
  RELIABILITY_RAM_EVIDENCE_HASH,
} from "@shared/kpi-definitions";
import {
  type AnalyticsHubKpiKey,
  ANALYTICS_HUB_KPI_KEYS as HUB,
  hubStableBelow,
  hubTrendSense,
} from "@shared/overview-kpi-registry";
import { P } from "@shared/rbac/permissions.generated";

type Horizon = number;

function localIsoDate(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** Number of days (1 to 366) covered by the chosen period, today included. */
function periodToDays(period: string, fromDate: string): Horizon {
  const today = new Date();
  const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const dayMs = 86_400_000;
  const since = (d: Date) => Math.round((startOfDay(today) - startOfDay(d)) / dayMs) + 1;
  // 365 means "12 calendar months" for the backend: a calendar window of exactly 365 days uses 366.
  const clamp = (n: number) => (n === 365 ? 366 : Math.max(1, Math.min(366, n)));
  if (period === "month") return clamp(since(new Date(today.getFullYear(), today.getMonth(), 1)));
  if (period === "year") return clamp(since(new Date(today.getFullYear(), 0, 1)));
  if (period === "custom") {
    const d = new Date(`${fromDate}T00:00:00`);
    if (fromDate && !Number.isNaN(d.getTime())) return clamp(since(d));
    return DEFAULT_HORIZON;
  }
  const n = Number(period);
  return Number.isFinite(n) && n >= 1 ? n : DEFAULT_HORIZON;
}
/**
 * 12 rolling months when no other period is chosen: the RAMS home default, and long enough for
 * the MTBF (Advisor Q2; 7 and 30 days give counts only).
 */
const DEFAULT_HORIZON: Horizon = 365;

const REFRESH_MS = 5 * 60 * 1000;
/** Select value for "no organization filter" (Radix Select does not accept ""). */

interface KpiProps {
  title: string;
  /** Period or scope of the figure, e.g. "Now" or "Last 30 days", worded in full. */
  context: string;
  /**
   * One short line for the sub-line when `context` is long (e.g. "12 derniers mois"): the full
   * `context` then goes behind the tile's "?".
   */
  shortContext?: string;
  /** What the figure counts, behind the tile's "?" (for tiles without a trend or short context). */
  definition?: string;
  value: string;
  available: boolean;
  unit?: string;
  /**
   * Change vs the same measure at the start of the horizon (counts are rebuilt at that instant
   * from lifecycle dates by the backend, `analytics::as_of`).
   */
  trend?: KpiTrend | null;
  onOpen?: () => void;
  /** What the tile opens (tooltip and accessible name). */
  openLabel?: string;
}

export function AnalyticsDashboardsPage() {
  const { t } = useTranslation("reports");
  const { t: td } = useTranslation("dashboard");
  const { t: tr } = useTranslation("reliability");
  const fleetText = useFleetKpiText();
  const { can, canAny } = usePermissions();
  const { formatCurrency, formatNumber, formatDecimal, formatPercent } = useFormatters();
  const navigate = useNavigate();
  const woOpenRuleText = useWoOpenRuleText();
  const sessionAuthenticated = useSessionStore((s) => s.info?.is_authenticated === true);
  const sessionLocked = useSessionStore((s) => s.info?.is_locked === true);
  const isAdmin = useSessionStore((s) => s.info?.is_admin === true);

  // Period choice: rolling presets (7/30/90 days, 12 months), the calendar month or year to date,
  // or a free start date (until today). The backend takes the resulting number of days.
  const [period, setPeriod] = useState<string>(String(DEFAULT_HORIZON));
  const [fromDate, setFromDate] = useState("");
  const horizon = useMemo(() => periodToDays(period, fromDate), [period, fromDate]);
  const [orgNodeId, setOrgNodeId] = useState<number | null>(null);
  const [orgRows, setOrgRows] = useState<OrgTreeRow[]>([]);
  // The organisation scope filter needs the organisation view right: without it the tree is not
  // requested and the filter is hidden (the dashboard stays plant-wide).
  const canReadOrg = useCanReadList("orgNodes");
  const [data, setData] = useState<AnalyticsExecutiveDashboardWithSmrp | null>(null);
  const [layout, setLayout] = useState<AnalyticsDashboardLayoutV1 | null>(null);
  const [layoutSaved, setLayoutSaved] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);
  const [customOpen, setCustomOpen] = useState(false);
  const [overdueChooserOpen, setOverdueChooserOpen] = useState(false);

  const isPlannerHeavy = canAny(P.PLAN_VIEW, P.PM_VIEW, P.PM_EDIT);
  const isSupervisorHeavy = canAny(P.DI_REVIEW, P.OT_CLOSE, P.DI_APPROVE) && !isPlannerHeavy;

  const roleDefault = useMemo(
    () =>
      buildRoleDefaultAnalyticsLayout({
        canDi: can(P.DI_VIEW),
        canOt: can(P.OT_VIEW),
        canPm: can(P.PM_VIEW),
        canRep: can(P.REP_VIEW),
        isPlannerHeavy,
        isSupervisorHeavy: isSupervisorHeavy || Boolean(isAdmin),
      }),
    [can, isAdmin, isPlannerHeavy, isSupervisorHeavy],
  );

  const effectiveLayout = useMemo(() => {
    if (layoutSaved && layout) {
      return mergeWithDefaultAnalyticsLayout(layout);
    }
    return roleDefault;
  }, [layout, layoutSaved, roleDefault]);

  const loadPayload = useCallback(() => {
    if (!isSessionActiveForBackgroundWork()) {
      return;
    }
    setLoading(true);
    setError(null);
    getAnalyticsExecutiveDashboard({
      horizon_days: horizon,
      org_node_id: orgNodeId,
    })
      .then(setData)
      .catch((e: unknown) => {
        setData(null);
        setError(e);
      })
      .finally(() => setLoading(false));
  }, [horizon, orgNodeId]);

  useEffect(() => {
    if (!sessionAuthenticated || sessionLocked) {
      return;
    }
    if (canReadOrg) {
      void listOrgTree()
        .then(setOrgRows)
        .catch(() => setOrgRows([]));
    }
    void getAnalyticsDashboardLayout()
      .then((p) => {
        const parsed = parseAnalyticsDashboardLayoutJson(p.layout_json);
        // The server returns the default layout JSON until the user saves one; both are merged
        // with the role default so new widgets appear.
        setLayout(parsed);
        setLayoutSaved(true);
      })
      .catch(() => {
        setLayout(null);
        setLayoutSaved(false);
      });
  }, [sessionAuthenticated, sessionLocked, canReadOrg]);

  useEffect(() => {
    if (!sessionAuthenticated || sessionLocked) {
      return;
    }
    loadPayload();
    const id = setInterval(loadPayload, REFRESH_MS);
    return () => clearInterval(id);
  }, [loadPayload, sessionAuthenticated, sessionLocked]);

  const canShowWidget = useCallback(
    (id: string) => {
      if (id === ANALYTICS_DASHBOARD_WIDGET_IDS.OPS_KPIS) {
        return canAny(P.DI_VIEW, P.OT_VIEW, P.EQ_VIEW, P.PM_VIEW);
      }
      if (id === ANALYTICS_DASHBOARD_WIDGET_IDS.WORKLOAD) {
        return canAny(P.DI_VIEW, P.OT_VIEW, P.PM_VIEW);
      }
      const p = ANALYTICS_DASHBOARD_WIDGET_PERMISSION[id];
      return !p || can(p);
    },
    [can, canAny],
  );

  const visibleWidgets = useMemo(
    () =>
      effectiveLayout.widgets
        .filter((w) => w.visible && canShowWidget(w.id))
        .sort((a, b) => a.order - b.order),
    [effectiveLayout, canShowWidget],
  );

  // The organisation as a tree (parents before their children, indented by depth), not a flat
  // alphabetical list: a site and its workshops read together.
  const orgOptions = useMemo(() => {
    return [...orgRows]
      .sort((a, b) => a.node.ancestor_path.localeCompare(b.node.ancestor_path))
      .map((r) => ({
        id: r.node.id,
        label: `${"  ".repeat(Math.max(0, r.node.depth))}${r.node.name || r.node.code}`,
      }));
  }, [orgRows]);

  /**
   * The trend of a hub tile: its sense and its "stable" band both come from the KPI registry
   * (D14), never from this screen. `percentage` is for a figure that is itself a percentage,
   * `count` for a number of items (a small count changes in units, not in percent).
   */
  const hubTrend = (
    key: AnalyticsHubKpiKey,
    kpi: AnalyticsKpiValue | null | undefined,
    kind: "percentage" | "count" | "measure" = "measure",
  ) =>
    kind === "percentage"
      ? periodTrend(kpi, hubTrendSense(key), { stablePoints: hubStableBelow(key) })
      : periodTrend(kpi, hubTrendSense(key), undefined, hubStableBelow(key), kind === "count");

  const trendLabel = (trend: KpiTrend) => {
    if (trend.points !== undefined) {
      if (trend.points === 0) return t("hub.dashboards.trend.stable");
      const shown = Math.round(trend.points * 10) / 10;
      return t("hub.dashboards.trend.points", {
        change: `${shown > 0 ? "+" : ""}${formatDecimal(shown, 1)}`,
      });
    }
    if (trend.delta !== undefined) {
      return t("hub.dashboards.trend.vsPrevious", {
        change: `${trend.delta > 0 ? "+" : ""}${formatDecimal(trend.delta, 0)}`,
      });
    }
    if (trend.percent === 0) return t("hub.dashboards.trend.stable");
    const rounded =
      Math.abs(trend.percent) >= 10
        ? Math.round(trend.percent)
        : Math.round(trend.percent * 10) / 10;
    return t("hub.dashboards.trend.vsPrevious", {
      change: `${rounded > 0 ? "+" : ""}${formatPercent(rounded)}`,
    });
  };

  // One tile shape for the whole page (the SMRP and RAMS tiles): the figure, its unit and one
  // sub-line, the trend when there is one, else the period; the rest behind the tile's "?".
  const renderKpi = ({
    title,
    context,
    shortContext,
    definition,
    value,
    available,
    unit,
    trend,
    onOpen,
    openLabel,
  }: KpiProps) => {
    const subLine = trend ? undefined : (shortContext ?? context);
    // Every tile has its "?": what it counts, then the full context when the sub-line is shorter.
    const helpLines = [definition, subLine === context ? undefined : context].filter(
      (line): line is string => Boolean(line),
    );
    const help: ReactNode =
      helpLines.length > 0 ? helpLines.map((line) => <p key={line}>{line}</p>) : undefined;
    return (
      <KpiTile
        key={title}
        label={title}
        value={available ? value : "—"}
        {...(unit && available ? { unit } : {})}
        {...(subLine ? { hint: subLine } : {})}
        trend={trend ? { label: trendLabel(trend), tone: kpiTrendTone(trend) } : null}
        {...(help ? { help } : {})}
        {...(onOpen && available ? { onOpen, ...(openLabel ? { openLabel } : {}) } : {})}
      />
    );
  };

  // Every block of tiles is a titled panel like the SMRP and RAMS ones, its name as in
  // Personnaliser; the tiles fill each row (no hole when a row is short).
  const tilePanel = (id: string, tiles: ReactNode) => (
    <Card>
      <CardHeader className="pb-2">
        <div className="flex min-h-f21 items-center gap-f5">
          <CardTitle className="text-base font-medium">
            {t(ANALYTICS_WIDGET_LABEL_KEYS[id] ?? "")}
          </CardTitle>
        </div>
      </CardHeader>
      <CardContent>
        <div className={mfLayout.tileRow}>{tiles}</div>
      </CardContent>
    </Card>
  );

  const count = (v: number | undefined) => formatNumber(Math.round(v ?? 0));
  const hours = (v: number | undefined) => (v != null ? formatDecimal(v, 1) : "—");
  /** Projection ratios are 0..1; shown as a percentage like the Overview. */
  const ratio = (v: number | undefined) => (v != null ? formatPercent(v * 100) : "—");
  const now = t("hub.dashboards.context.now");
  // "Open OT" here counts one named rule: the tile says which, and its link applies the same.
  const openWosRule = woOpenRuleText(data?.open_wos_rule);
  // "12 derniers mois" in the RAMS home's words (the backend takes 12 calendar months).
  const horizonText =
    period === "month"
      ? t("hub.dashboards.context.thisMonth")
      : period === "year"
        ? t("hub.dashboards.context.thisYear")
        : horizon === 365
          ? fleetText.months(12)
          : t("hub.dashboards.context.horizon", { days: horizon });
  // Live fleet figures of the horizon (the RAMS home calculation): window, hours basis, exclusions.
  const rel = data?.reliability ?? null;
  const snapshotContext = t("hub.dashboards.context.snapshots", { period: horizonText });
  const openRamsDashboard = () => navigate(`${ANALYTICS_RAMS_BASE_PATH}/dashboard`);
  const openRamsEvidence = () =>
    navigate(`${ANALYTICS_RAMS_BASE_PATH}/foundation${RELIABILITY_RAM_EVIDENCE_HASH}`);
  // The reliability tiles open /reliability, which needs ram.view (the widget itself shows with
  // rep.view): without it the tile is a figure, not a link.
  const ramOpen = (open: () => void) => (can(P.RAM_VIEW) ? { onOpen: open } : {});
  // MTBF, MTTR and Aₒ: the period on the sub-line, or the short reason they are not computed.
  const rateShort = rel?.window_too_short
    ? t("hub.dashboards.context.tooShort", { days: MIN_RATE_WINDOW_DAYS })
    : horizonText;

  const renderWidget = (id: string) => {
    switch (id) {
      case ANALYTICS_DASHBOARD_WIDGET_IDS.OPS_KPIS:
        return tilePanel(
          id,
          <>
            {can(P.DI_VIEW) &&
              renderKpi({
                title: td("kpi.openDis"),
                context: now,
                value: count(data?.open_dis.value),
                available: data?.open_dis.available ?? false,
                trend: hubTrend(HUB.OPEN_DIS, data?.open_dis, "count"),
                onOpen: () => navigate(listLinks.requests({ scope: "open" })),
              })}
            {can(P.OT_VIEW) &&
              renderKpi({
                title: td("kpi.openWos"),
                context: openWosRule ? `${now} · ${openWosRule.label}` : now,
                ...(openWosRule ? { shortContext: openWosRule.label } : {}),
                value: count(data?.open_wos.value),
                available: data?.open_wos.available ?? false,
                trend: hubTrend(HUB.OPEN_WOS, data?.open_wos, "count"),
                ...(openWosRule
                  ? {
                      onOpen: () => navigate(listLinks.workOrders({ scope: openWosRule.scope })),
                      openLabel: t("hub.dashboards.openWos", { rule: openWosRule.label }),
                    }
                  : {}),
              })}
            {can(P.EQ_VIEW) &&
              renderKpi({
                title: td("kpi.totalAssets"),
                context: t("hub.dashboards.context.inService"),
                value: count(data?.total_assets.value),
                available: data?.total_assets.available ?? false,
                trend: hubTrend(HUB.TOTAL_ASSETS, data?.total_assets, "count"),
                onOpen: () => navigate(DASHBOARD_KPI_DRILL_PATH[DASHBOARD_KPI_KEYS.TOTAL_ASSETS]),
              })}
            {canAny(P.DI_VIEW, P.PM_VIEW, P.OT_VIEW) &&
              renderKpi({
                title: td("kpi.overdueItems"),
                context: t("hub.dashboards.context.overdue"),
                shortContext: t("hub.dashboards.context.overdueShort"),
                value: count(data?.overdue_items.value),
                available: data?.overdue_items.available ?? false,
                trend: hubTrend(HUB.OVERDUE_ITEMS, data?.overdue_items, "count"),
                // Three lists stand behind this figure: the user picks which one to open.
                onOpen: () => setOverdueChooserOpen(true),
              })}
          </>,
        );
      case ANALYTICS_DASHBOARD_WIDGET_IDS.PM_DUE:
        return tilePanel(
          id,
          <>
            {renderKpi({
              title: t("hub.dashboards.kpi.pmOverdue"),
              context: now,
              definition: t("hub.dashboards.definition.pmOverdue"),
              value: count(data?.pm_overdue.value),
              available: data?.pm_overdue.available ?? false,
              trend: hubTrend(HUB.PM_OVERDUE, data?.pm_overdue, "count"),
              onOpen: () => navigate(listLinks.pmDue("overdue")),
            })}
            {renderKpi({
              title: t("hub.dashboards.kpi.pmDueToday"),
              context: t("hub.dashboards.context.today"),
              definition: t("hub.dashboards.definition.pmDueToday"),
              value: count(data?.pm_due_today.value),
              available: data?.pm_due_today.available ?? false,
              onOpen: () => navigate(listLinks.pmDue("today")),
            })}
            {renderKpi({
              title: t("hub.dashboards.kpi.pmDueNext7d"),
              context: t("hub.dashboards.context.next7"),
              definition: t("hub.dashboards.definition.pmDueNext7d"),
              value: count(data?.pm_due_next_7d.value),
              available: data?.pm_due_next_7d.available ?? false,
              onOpen: () => navigate(listLinks.pmDue("next7")),
            })}
          </>,
        );
      case ANALYTICS_DASHBOARD_WIDGET_IDS.RELIABILITY_RAMS:
        return (
          <Card>
            <CardHeader className="pb-2">
              {/* Title, its "?" (how the figures are computed) and the evidence link on one row. */}
              <div className="flex min-h-f21 items-center gap-f5">
                <CardTitle className="text-base font-medium">
                  {t("hub.dashboards.widgets.reliability")}
                </CardTitle>
                <HelpHint label={t("hub.dashboards.widgets.reliability")}>
                  {t("hub.dashboards.reliabilityHint", { period: horizonText })}
                </HelpHint>
                {can(P.RAM_VIEW) ? (
                  <Button
                    type="button"
                    variant="link"
                    className="ms-auto h-auto px-0 text-xs"
                    onClick={openRamsEvidence}
                  >
                    {td("kpi.openEvidence")}
                  </Button>
                ) : null}
              </div>
            </CardHeader>
            <CardContent>
              <div className={mfLayout.tileRow}>
                {/* Same labels and definitions as the RAMS home (`rams.kpi.*`). */}
                {renderKpi({
                  title: tr("rams.kpi.mtbf"),
                  context: fleetText.rateContext("mtbf", rel, horizonText),
                  shortContext: rateShort,
                  value: hours(data?.avg_mtbf_hours.value),
                  unit: "h",
                  available: data?.avg_mtbf_hours.available ?? false,
                  trend: hubTrend(HUB.AVG_MTBF_HOURS, data?.avg_mtbf_hours),
                  ...ramOpen(openRamsDashboard),
                })}
                {renderKpi({
                  title: tr("rams.kpi.mttr"),
                  context: fleetText.rateContext("mttr", rel, horizonText),
                  shortContext: rateShort,
                  value: hours(data?.avg_mttr_hours.value),
                  unit: "h",
                  available: data?.avg_mttr_hours.available ?? false,
                  trend: hubTrend(HUB.AVG_MTTR_HOURS, data?.avg_mttr_hours),
                  ...ramOpen(openRamsDashboard),
                })}
                {renderKpi({
                  // Short label so it fits a quarter-width tile; the full name opens the help.
                  title: tr("rams.kpi.availabilityShort"),
                  definition: tr("rams.kpi.availability"),
                  context: fleetText.rateContext("availability", rel, horizonText),
                  shortContext: rateShort,
                  value: ratio(data?.avg_availability.value),
                  available: data?.avg_availability.available ?? false,
                  trend: hubTrend(HUB.AVG_AVAILABILITY, data?.avg_availability, "percentage"),
                  ...ramOpen(openRamsDashboard),
                })}
                {renderKpi({
                  title: tr("rams.kpi.failures"),
                  context: tr("rams.kpi.failuresHint", {
                    period: horizonText,
                    hours: formatNumber(Math.round(rel?.downtime_hours ?? 0)),
                  }),
                  shortContext: horizonText,
                  value: count(data?.reliability_total_events),
                  available: rel != null,
                  ...ramOpen(() => navigate(`${ANALYTICS_RAMS_BASE_PATH}/foundation`)),
                })}
                {renderKpi({
                  title: tr("rams.kpi.dataQuality"),
                  context: tr("rams.kpi.dataQualityHint", {
                    period: horizonText,
                    mode: rel?.records_missing_mode ?? 0,
                    cause: rel?.records_missing_cause ?? 0,
                    mechanism: rel?.records_missing_mechanism ?? 0,
                  }),
                  shortContext: horizonText,
                  value: ratio(data?.avg_data_quality.value),
                  available: data?.avg_data_quality.available ?? false,
                  trend: hubTrend(HUB.AVG_DATA_QUALITY, data?.avg_data_quality, "percentage"),
                  ...ramOpen(openRamsEvidence),
                })}
                {/* From the stored snapshots (said on the card): a sample size, never quality. */}
                {renderKpi({
                  title: t("hub.dashboards.kpi.sampleSize"),
                  context: snapshotContext,
                  shortContext: horizonText,
                  value: ratio(data?.sample_size_score.value),
                  available: data?.sample_size_score.available ?? false,
                })}
                {renderKpi({
                  title: t("hub.dashboards.kpi.snapshots"),
                  context: snapshotContext,
                  shortContext: horizonText,
                  value: count(data?.reliability_snapshot_count),
                  available: rel != null || Boolean(data?.reliability_snapshot_count),
                })}
              </div>
            </CardContent>
          </Card>
        );
      case ANALYTICS_DASHBOARD_WIDGET_IDS.MAINTENANCE_COST:
        return tilePanel(
          id,
          renderKpi({
            title: t("hub.dashboards.kpi.maintenanceCost"),
            context:
              (data?.maintenance_cost_pending ?? 0) > 0
                ? t("hub.dashboards.context.costPending", {
                    days: horizon,
                    count: data?.maintenance_cost_pending ?? 0,
                  })
                : t("hub.dashboards.context.costSettled", { days: horizon }),
            value: data?.maintenance_cost.available
              ? formatCurrency(data.maintenance_cost.value)
              : "—",
            available: data?.maintenance_cost.available ?? false,
            shortContext: t("hub.dashboards.context.horizon", { days: horizon }),
            trend: hubTrend(HUB.MAINTENANCE_COST, data?.maintenance_cost),
            ...(can(P.FIN_VIEW) ? { onOpen: () => navigate("/budget") } : {}),
          }),
        );
      case ANALYTICS_DASHBOARD_WIDGET_IDS.WORKLOAD:
        return (
          <AnalyticsWorkloadChart
            days={data?.workload_days ?? []}
            horizonDays={horizon}
            qualityBadge={data?.workload_quality_badge ?? null}
          />
        );
      case ANALYTICS_DASHBOARD_WIDGET_IDS.DI_STATUS:
        return <AnalyticsDiStatusChart segments={data?.di_status_segments ?? []} />;
      default:
        return null;
    }
  };

  return (
    <div className="space-y-4">
      {/* One filter row, the same component as the OT/DI lists, with the page actions at its end
          (the tab already names the page). */}
      <SmartFilterBar
        actions={
          <>
            <Button type="button" variant="outline" onClick={() => setCustomOpen(true)}>
              <Settings2 aria-hidden />
              {t("hub.dashboards.customize")}
            </Button>
            <RefreshButton onRefresh={loadPayload} loading={loading} />
          </>
        }
        showSearch={false}
        searchPlaceholder=""
        searchValue=""
        onSearchChange={() => undefined}
        filters={[
          {
            id: "horizon",
            kind: "select",
            label: t("hub.dashboards.filters.horizon"),
            options: [
              { value: "7", label: t("hub.dashboards.filters.days7") },
              { value: "30", label: t("hub.dashboards.filters.days30") },
              { value: "90", label: t("hub.dashboards.filters.days90") },
              { value: "month", label: t("hub.dashboards.filters.thisMonth") },
              { value: "year", label: t("hub.dashboards.filters.thisYear") },
              { value: "custom", label: t("hub.dashboards.filters.custom") },
            ],
            // 12 months is the dashboard's period when no other is chosen (shown as "all").
            value: period === String(DEFAULT_HORIZON) ? null : period,
            allLabel: t("hub.dashboards.filters.months12"),
            onChange: (v) => setPeriod(v ?? String(DEFAULT_HORIZON)),
          },
          ...(canReadOrg
            ? [
                {
                  id: "org",
                  kind: "select" as const,
                  label: t("hub.dashboards.filters.orgScope"),
                  options: orgOptions.map((o) => ({ value: String(o.id), label: o.label })),
                  value: orgNodeId === null ? null : String(orgNodeId),
                  allLabel: t("hub.dashboards.filters.allOrgs"),
                  onChange: (v: string | null) => setOrgNodeId(v ? Number(v) : null),
                },
              ]
            : []),
        ]}
        onReset={() => {
          setPeriod(String(DEFAULT_HORIZON));
          setFromDate("");
          setOrgNodeId(null);
        }}
      />
      {period === "custom" ? (
        <div className="flex flex-wrap items-center gap-2 text-sm text-text-secondary">
          <span>{t("hub.dashboards.filters.customFrom")}</span>
          <DateField
            aria-label={t("hub.dashboards.filters.customFrom")}
            className="w-44"
            value={fromDate}
            max={localIsoDate(new Date())}
            onChange={setFromDate}
          />
          <span className="text-xs text-text-muted">{t("hub.dashboards.filters.customHint")}</span>
        </div>
      ) : null}

      {error ? (
        <ErrorState
          error={error}
          title={t("hub.dashboards.loadError")}
          onRetry={loadPayload}
          retrying={loading}
        />
      ) : loading && !data ? (
        <LoadingState label={t("hub.dashboards.loading")} />
      ) : (
        <div className="space-y-4">
          <SmrpIndicatorsSection smrp={data?.smrp ?? null} can={can} />
          {visibleWidgets.map((w) => (
            <div key={w.id}>{renderWidget(w.id)}</div>
          ))}
        </div>
      )}

      <Dialog open={overdueChooserOpen} onOpenChange={setOverdueChooserOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{td("overdueChooser.title")}</DialogTitle>
            <DialogDescription>{td("overdueChooser.description")}</DialogDescription>
          </DialogHeader>
          <ul className="space-y-2">
            {canAny(P.PM_VIEW) ? (
              <li>
                <Button
                  variant="outline"
                  className="h-auto w-full flex-col items-start gap-0.5 py-2 text-start"
                  onClick={() => navigate(listLinks.pmDue("overdue"))}
                >
                  <span>{td("overdueChooser.pm")}</span>
                  <span className="text-xs font-normal text-text-muted">
                    {td("overdueChooser.pmHint")}
                  </span>
                </Button>
              </li>
            ) : null}
            {canAny(P.OT_VIEW) ? (
              <li>
                <Button
                  variant="outline"
                  className="h-auto w-full flex-col items-start gap-0.5 py-2 text-start"
                  onClick={() => navigate(listLinks.workOrders({ scope: "overdue" }))}
                >
                  <span>{td("overdueChooser.wo")}</span>
                  <span className="text-xs font-normal text-text-muted">
                    {td("overdueChooser.woHint")}
                  </span>
                </Button>
              </li>
            ) : null}
            {canAny(P.DI_VIEW) ? (
              <li>
                <Button
                  variant="outline"
                  className="h-auto w-full flex-col items-start gap-0.5 py-2 text-start"
                  onClick={() => navigate(listLinks.requests({ waitingDays: 7 }))}
                >
                  <span>{td("overdueChooser.di")}</span>
                  <span className="text-xs font-normal text-text-muted">
                    {td("overdueChooser.diHint")}
                  </span>
                </Button>
              </li>
            ) : null}
          </ul>
        </DialogContent>
      </Dialog>

      <AnalyticsCustomizeDialog
        open={customOpen}
        onOpenChange={setCustomOpen}
        layout={effectiveLayout}
        onSaved={(next) => {
          setLayout(next);
          setLayoutSaved(true);
        }}
      />
    </div>
  );
}
