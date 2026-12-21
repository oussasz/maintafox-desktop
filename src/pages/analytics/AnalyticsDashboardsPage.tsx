/**
 * "Tableaux de bord > Indicateurs": one dashboard per role (Technicien, Planificateur,
 * Responsable, Fiabiliste, Magasinier, HSE), over a period (30 j, 90 j, 12 mois) and one of the
 * reader's sites or all of them. Every figure is computed in Rust (`get_role_dashboard_kpis`, the
 * executive dashboard, the SMRP set); this screen only lays them out. A figure the reader may not
 * see arrives as null and is not drawn at all.
 */
import { AreaChart, BarChart3, LineChart, ListOrdered, PieChart } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate, useSearchParams } from "react-router-dom";

import { SegmentedChoice } from "@/components/analytics/SegmentedChoice";
import {
  type KpiTrend,
  kpiTrendTone,
  periodTrend,
} from "@/components/analytics/analytics-kpi-trend";
import {
  type RoleTrendKind,
  pairTrend,
  trendArrow,
} from "@/components/analytics/role-dashboard-trend";
import {
  ChartCard,
  DV,
  Donut,
  Histogram,
  Lollipop,
  ParetoPlus,
  StackedArea,
  TrendChart,
} from "@/components/dataviz";
import { useDvT } from "@/components/dataviz/use-dv-t";
import { KpiTile } from "@/components/metrics/KpiTile";
import { MIN_RATE_WINDOW_DAYS, useFleetKpiText } from "@/components/reliability/use-fleet-kpi-text";
import { ExportCsvButton } from "@/components/ui/ExportCsvButton";
import { ErrorState, LoadingState } from "@/components/ui/data-state";
import { HelpHint } from "@/components/ui/help-hint";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { CsvCell } from "@/export/csv";
import { useFormatters } from "@/hooks/use-formatters";
import { usePermissions } from "@/hooks/use-permissions";
import { useCanReadList } from "@/lib/list-access";
import { listLinks } from "@/lib/list-links";
import { isSessionActiveForBackgroundWork } from "@/lib/session-ready";
import { useWoOpenRuleText } from "@/lib/wo-open-rule";
import {
  type AnalyticsExecutiveDashboardWithSmrp,
  getAnalyticsExecutiveDashboard,
} from "@/services/analytics-dashboard-service";
import { getOverviewKpis } from "@/services/dashboard-service";
import { getHomeMyWork } from "@/services/home-service";
import { listInventoryDormantStock } from "@/services/inventory-service";
import { listOrgTree } from "@/services/org-node-service";
import { getFailureModePareto } from "@/services/reliability-service";
import { getReliabilityFleetView } from "@/services/reliability-study-service";
import { getRoleDashboardKpis } from "@/services/role-dashboard-service";
import { useSessionStore } from "@/store/session-store";
import type {
  AnalyticsKpiValue,
  OrgTreeRow,
  OverviewKpiCell,
  RoleDashboardBadActor,
} from "@shared/ipc-types";
import {
  type AnalyticsHubKpiKey,
  ANALYTICS_HUB_KPI_KEYS as HUB,
  OVERVIEW_KPI_REGISTRY_BY_KEY,
  OVERVIEW_KPI_SEMANTIC_KEYS,
  ROLE_DASHBOARD_KPI_KEYS as RK,
  SMRP_KPI_KEYS,
  type OverviewKpiTrendSense,
  hubStableBelow,
  hubTrendSense,
  roleDashboardStableBelow,
  roleDashboardTrendSense,
  smrpStableBelow,
  smrpTrendSense,
} from "@shared/overview-kpi-registry";
import { P } from "@shared/rbac/permissions.generated";

type Role = "technician" | "planner" | "manager" | "reliability" | "storekeeper" | "hse";
type PeriodDays = 30 | 90 | 365;

/** Order of the segments in the header. */
const ROLE_SEGMENTS: Role[] = [
  "technician",
  "planner",
  "manager",
  "reliability",
  "storekeeper",
  "hse",
];
/** The tab opened first: the first one the user's rights allow, in this order. */
const ROLE_DEFAULT_ORDER: Role[] = [
  "manager",
  "planner",
  "reliability",
  "hse",
  "storekeeper",
  "technician",
];
const PERIODS: { value: `${PeriodDays}`; key: string; days: PeriodDays; textKey: string }[] = [
  { value: "30", key: "d30", days: 30, textKey: "d30" },
  { value: "90", key: "d90", days: 90, textKey: "d90" },
  { value: "365", key: "m12", days: 365, textKey: "m12" },
];
const DEFAULT_PERIOD: PeriodDays = 90;
const ALL_SITES = "all";
const REFRESH_MS = 5 * 60 * 1000;
/** Same default as the dormant-stock panel of the Magasin. */
const DORMANT_MONTHS = 12;
const TOP_N = 10;

interface Loaded<T> {
  data: T | null;
  error: unknown;
  loading: boolean;
  reload: () => void;
}

/** Runs `load` (when not null) and again when `deps` change or every five minutes. */
function useLoaded<T>(load: (() => Promise<T>) | null, deps: readonly unknown[]): Loaded<T> {
  const [state, setState] = useState<{ data: T | null; error: unknown; loading: boolean }>({
    data: null,
    error: null,
    loading: load != null,
  });
  const [version, setVersion] = useState(0);
  const loadRef = useRef(load);
  loadRef.current = load;
  const active = load != null;
  useEffect(() => {
    const run = loadRef.current;
    if (!run) {
      setState({ data: null, error: null, loading: false });
      return;
    }
    let cancelled = false;
    const fetchOnce = (first: boolean) => {
      if (first) setState((s) => ({ ...s, error: null, loading: true }));
      run()
        .then((data) => {
          if (!cancelled) setState({ data, error: null, loading: false });
        })
        .catch((error: unknown) => {
          if (!cancelled) setState({ data: null, error, loading: false });
        });
    };
    fetchOnce(true);
    const id = setInterval(() => fetchOnce(false), REFRESH_MS);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, version, ...deps]);
  return { ...state, reload: () => setVersion((v) => v + 1) };
}

/** A tile before it is drawn: `null` value means "not shown". */
interface TileSpec {
  id: string;
  label: string;
  fullLabel?: string;
  value: string;
  unit?: string;
  trend?: KpiTrend | null;
  /** The sub-line: the "90 j" window capsule, or what the figure counts. */
  hint?: string;
  help?: ReactNode;
  onOpen?: () => void;
  openLabel?: string;
  /** For the export file. */
  previous: string;
}

interface TileInput {
  id: string;
  label: string;
  fullLabel?: string;
  value: number | null | undefined;
  previous?: number | null;
  digits?: number;
  unit?: string;
  kind: RoleTrendKind;
  sense?: OverviewKpiTrendSense;
  stableBelow?: number;
  /** A trend computed elsewhere (a hub figure with its own gate on the baseline). */
  trend?: KpiTrend | null;
  hint?: string;
  help?: ReactNode;
  onOpen?: () => void;
  openLabel?: string;
}

export function AnalyticsDashboardsPage() {
  const { t } = useTranslation("reports");
  const { t: tr } = useTranslation("reliability");
  const fleetText = useFleetKpiText();
  const { can, canAny } = usePermissions();
  const { formatNumber, formatDecimal, formatYearMonth, currencyCode } = useFormatters();
  const navigate = useNavigate();
  const woOpenRuleText = useWoOpenRuleText();
  const [params, setParams] = useSearchParams();
  const sessionAuthenticated = useSessionStore((s) => s.info?.is_authenticated === true);
  const sessionLocked = useSessionStore((s) => s.info?.is_locked === true);
  const canReadOrg = useCanReadList("orgNodes");
  const ready = sessionAuthenticated && !sessionLocked && isSessionActiveForBackgroundWork();

  // ── Role, site, period ──────────────────────────────────────────────────────────────────────
  const roleAllowed = useCallback(
    (role: Role): boolean => {
      switch (role) {
        case "manager":
          return canAny(P.DI_APPROVE, P.OT_CLOSE, P.DI_REVIEW);
        case "planner":
          return canAny(P.PLAN_VIEW, P.PM_EDIT);
        case "reliability":
          return can(P.RAM_VIEW);
        case "hse":
          return can(P.PTW_VIEW);
        case "storekeeper":
          return can(P.INV_VIEW);
        case "technician":
          return can(P.OT_VIEW);
      }
    },
    [can, canAny],
  );
  const allowedRoles = useMemo(() => ROLE_SEGMENTS.filter(roleAllowed), [roleAllowed]);
  const requested = params.get("role") as Role | null;
  const role: Role | null =
    requested && allowedRoles.includes(requested)
      ? requested
      : (ROLE_DEFAULT_ORDER.find((r) => allowedRoles.includes(r)) ?? null);
  const setRole = (next: Role) => {
    const p = new URLSearchParams(params);
    p.set("role", next);
    setParams(p, { replace: true });
  };

  const [periodDays, setPeriodDays] = useState<PeriodDays>(DEFAULT_PERIOD);
  const periodText = t(
    `hub.roleDash.periodText.${PERIODS.find((p) => p.days === periodDays)?.textKey ?? "d90"}`,
  );
  const [orgNodeId, setOrgNodeId] = useState<number | null>(null);
  const [orgRows, setOrgRows] = useState<OrgTreeRow[]>([]);
  useEffect(() => {
    if (!ready || !canReadOrg) return;
    void listOrgTree()
      .then(setOrgRows)
      .catch(() => setOrgRows([]));
  }, [ready, canReadOrg]);
  // The reader's own sites only (the nodes a KPI may be aggregated on), as a tree.
  const siteOptions = useMemo(
    () =>
      [...orgRows]
        .filter((r) => r.can_aggregate_kpis)
        .sort((a, b) => a.node.ancestor_path.localeCompare(b.node.ancestor_path))
        .map((r) => ({
          id: r.node.id,
          label: `${"  ".repeat(Math.max(0, r.node.depth))}${r.node.name || r.node.code}`,
        })),
    [orgRows],
  );

  // ── Data ────────────────────────────────────────────────────────────────────────────────────
  const needsKpis = role != null && role !== "technician";
  const needsExec = role === "manager" || role === "planner" || role === "reliability";
  const kpis = useLoaded(
    ready && needsKpis
      ? () => getRoleDashboardKpis({ period_days: periodDays, org_node_id: orgNodeId })
      : null,
    [ready, needsKpis, periodDays, orgNodeId],
  );
  const exec = useLoaded<AnalyticsExecutiveDashboardWithSmrp>(
    ready && needsExec
      ? () => getAnalyticsExecutiveDashboard({ horizon_days: periodDays, org_node_id: orgNodeId })
      : null,
    [ready, needsExec, periodDays, orgNodeId],
  );
  const mine = useLoaded(ready && role === "technician" ? () => getHomeMyWork() : null, [
    ready,
    role,
  ]);
  const overview = useLoaded(ready && role === "storekeeper" ? () => getOverviewKpis() : null, [
    ready,
    role,
  ]);
  const dormant = useLoaded(
    ready && role === "storekeeper" ? () => listInventoryDormantStock(DORMANT_MONTHS) : null,
    [ready, role],
  );
  const execData = exec.data;
  const kpiData = kpis.data;
  const fleetWindow = execData?.reliability ?? null;
  const fleet = useLoaded(
    ready && role === "reliability" && fleetWindow
      ? () =>
          getReliabilityFleetView({
            period_start: fleetWindow.period_start,
            period_end: fleetWindow.period_end,
            org_node_id: orgNodeId,
            sort_by: "downtime",
            limit: 5,
          })
      : null,
    [ready, role, fleetWindow?.period_start, fleetWindow?.period_end, orgNodeId],
  );
  const pareto = useLoaded(
    ready && role === "reliability" && kpiData
      ? () =>
          getFailureModePareto({
            metric: "count",
            period_start: kpiData.period_start,
            period_end: kpiData.period_end,
          })
      : null,
    [ready, role, kpiData?.period_start, kpiData?.period_end],
  );

  const primary: Loaded<unknown>[] = [
    ...(needsKpis ? [kpis] : []),
    ...(needsExec ? [exec] : []),
    ...(role === "technician" ? [mine] : []),
    ...(role === "storekeeper" ? [overview] : []),
  ];
  const firstError = primary.find((l) => l.error)?.error;
  const loading = primary.some((l) => l.loading && l.data == null);
  const reloadAll = () => {
    for (const l of primary) l.reload();
  };

  // ── Tiles ───────────────────────────────────────────────────────────────────────────────────
  const trendLabel = (trend: KpiTrend): string => {
    if (trend.points !== undefined) {
      if (trend.points === 0) return t("hub.dashboards.trend.stable");
      const shown = Math.round(trend.points * 10) / 10;
      return t("hub.dashboards.trend.points", {
        change: `${shown > 0 ? "+" : ""}${formatDecimal(shown, 1)}`,
      });
    }
    if (trend.delta !== undefined) {
      if (trend.delta === 0) return t("hub.dashboards.trend.stable");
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
      change: `${rounded > 0 ? "+" : ""}${formatDecimal(rounded, Number.isInteger(rounded) ? 0 : 1)} %`,
    });
  };

  /** A tile with a value, or null (the figure is not available: nothing is drawn). */
  const tile = (o: TileInput): TileSpec | null => {
    if (o.value == null || !Number.isFinite(o.value)) return null;
    const trend =
      o.trend !== undefined
        ? o.trend
        : pairTrend(o.value, o.previous, o.sense ?? "neutral", o.stableBelow ?? 0.5, o.kind);
    return {
      id: o.id,
      label: o.label,
      ...(o.fullLabel ? { fullLabel: o.fullLabel } : {}),
      value: formatDecimal(o.value, o.digits ?? 0),
      ...(o.unit ? { unit: o.unit } : {}),
      trend,
      ...(o.hint ? { hint: o.hint } : {}),
      ...(o.help ? { help: o.help } : {}),
      ...(o.onOpen ? { onOpen: o.onOpen } : {}),
      ...(o.openLabel ? { openLabel: o.openLabel } : {}),
      previous: o.previous == null ? "" : formatDecimal(o.previous, o.digits ?? 0),
    };
  };

  /** Trend of an executive-dashboard figure, its sense and band from the KPI registry. */
  const hubTile = (
    key: AnalyticsHubKpiKey,
    k: AnalyticsKpiValue | null | undefined,
    base: Omit<TileInput, "value" | "previous" | "trend" | "kind">,
    kind: RoleTrendKind,
    scale = 1,
  ): TileSpec | null => {
    if (!k?.available) return null;
    const trend =
      kind === "percent"
        ? periodTrend(k, hubTrendSense(key), { stablePoints: hubStableBelow(key) })
        : periodTrend(k, hubTrendSense(key), undefined, hubStableBelow(key), kind === "count");
    return tile({
      ...base,
      value: k.value * scale,
      previous: k.previous_value * scale,
      kind,
      trend,
    });
  };

  const rel = execData?.reliability ?? null;
  // The capsule follows the window of the figures it labels (executive dashboard).
  const windowDays =
    execData?.reliability_window_days ?? kpiData?.reliability_window_days ?? periodDays;
  const widened = windowDays > periodDays;
  /** MTBF, MTTR and Aₒ: the "90 j" capsule and its help when the window exceeds the period. */
  const rateHelp = (figure: "mtbf" | "mttr" | "availability", full?: string): ReactNode => (
    <>
      {full ? <p>{full}</p> : null}
      <p>
        {fleetText.rateContext(
          figure,
          rel,
          widened ? t("hub.roleDash.periodText.d90") : periodText,
        )}
      </p>
      {widened ? <p>{t("hub.roleDash.windowHelp", { days: MIN_RATE_WINDOW_DAYS })}</p> : null}
    </>
  );
  const windowCapsule = widened ? t("hub.roleDash.window", { days: windowDays }) : undefined;

  const reliabilityTiles = (): (TileSpec | null)[] => [
    hubTile(
      HUB.AVG_AVAILABILITY,
      execData?.avg_availability,
      {
        id: "availability",
        label: tr("rams.kpi.availabilityShort"),
        digits: 1,
        unit: "%",
        ...(windowCapsule ? { hint: windowCapsule } : {}),
        help: rateHelp("availability", tr("rams.kpi.availability")),
      },
      "percent",
      100,
    ),
    hubTile(
      HUB.AVG_MTBF_HOURS,
      execData?.avg_mtbf_hours,
      {
        id: "mtbf",
        label: tr("rams.kpi.mtbf"),
        digits: 0,
        unit: "h",
        ...(windowCapsule ? { hint: windowCapsule } : {}),
        help: rateHelp("mtbf"),
      },
      "measure",
    ),
    hubTile(
      HUB.AVG_MTTR_HOURS,
      execData?.avg_mttr_hours,
      {
        id: "mttr",
        label: tr("rams.kpi.mttr"),
        digits: 1,
        unit: "h",
        ...(windowCapsule ? { hint: windowCapsule } : {}),
        help: rateHelp("mttr"),
      },
      "measure",
    ),
  ];

  const smrp = execData?.smrp ?? null;
  const scheduleTile = (): TileSpec | null => {
    const m = smrp?.schedule_compliance;
    if (!m) return null;
    return tile({
      id: "schedule",
      label: t("hub.roleDash.tiles.schedule.label"),
      fullLabel: t("hub.roleDash.tiles.schedule.full"),
      value: m.current.value_pct,
      previous: m.previous.value_pct,
      digits: 0,
      unit: "%",
      kind: "percent",
      sense: smrpTrendSense(SMRP_KPI_KEYS.SCHEDULE_COMPLIANCE),
      stableBelow: smrpStableBelow(SMRP_KPI_KEYS.SCHEDULE_COMPLIANCE),
      help: (
        <>
          <p>{t("hub.roleDash.tiles.schedule.full")}</p>
          <p>{t("smrp.schedule.formula")}</p>
        </>
      ),
    });
  };

  const overviewSense = (key: string): { sense: OverviewKpiTrendSense; stableBelow: number } => {
    const entry = OVERVIEW_KPI_REGISTRY_BY_KEY.get(key as never);
    return { sense: entry?.trendSense ?? "neutral", stableBelow: entry?.stableBelow ?? 0.5 };
  };

  const backlogTile = (): TileSpec | null => {
    const b = smrp?.backlog;
    if (!b) return null;
    const band = overviewSense(OVERVIEW_KPI_SEMANTIC_KEYS.MAINT_BACKLOG);
    return tile({
      id: "backlog",
      label: t("hub.roleDash.tiles.backlog.label"),
      value: b.weeks,
      previous: b.previous_weeks,
      digits: 1,
      unit: t("hub.roleDash.tiles.backlog.unit"),
      kind: "measure",
      ...band,
      help: <p>{t("hub.roleDash.tiles.backlog.help")}</p>,
    });
  };

  const openWosTile = (): TileSpec | null => {
    const rule = woOpenRuleText(execData?.open_wos_rule);
    return hubTile(
      HUB.OPEN_WOS,
      execData?.open_wos,
      {
        id: "openWos",
        label: t("hub.roleDash.tiles.openWos.label"),
        ...(rule ? { help: <p>{rule.label}</p> } : {}),
        ...(rule && can(P.OT_VIEW)
          ? {
              onOpen: () => navigate(listLinks.workOrders({ scope: rule.scope })),
              openLabel: t("hub.dashboards.openWos", { rule: rule.label }),
            }
          : {}),
      },
      "count",
    );
  };

  const safetyTiles = (): (TileSpec | null)[] => {
    const hse = kpiData?.hse;
    if (!hse) return [];
    const p = hse.permits;
    const count = (
      key: (typeof RK)[keyof typeof RK],
      id: string,
      pair: { current: number; previous: number } | undefined,
      helpText: string,
    ) =>
      pair
        ? tile({
            id,
            label: t(`hub.roleDash.tiles.${id}.label`),
            value: pair.current,
            previous: pair.previous,
            kind: "count",
            sense: roleDashboardTrendSense(key),
            stableBelow: roleDashboardStableBelow(key),
            help: <p>{helpText}</p>,
          })
        : null;
    const pm = hse.safety_pm_overdue;
    return [
      count(
        RK.PERMITS_ISSUED,
        "permitsIssued",
        p?.issued,
        t("hub.roleDash.tiles.permitsIssued.help"),
      ),
      count(
        RK.PERMIT_SUSPENSIONS,
        "suspensions",
        p?.suspensions,
        t("hub.roleDash.tiles.suspensions.help"),
      ),
      count(
        RK.PERMITS_OVERDUE_HANDBACK,
        "permitsOverdue",
        p?.overdue_handback,
        t("hub.roleDash.tiles.permitsOverdue.help"),
      ),
      count(
        RK.FORCED_LOCK_REMOVALS,
        "forcedRemovals",
        p?.forced_removals,
        t("hub.roleDash.tiles.forcedRemovals.help"),
      ),
      count(
        RK.PERMIT_SELF_APPROVALS,
        "selfApprovals",
        p?.self_approvals,
        t("hub.roleDash.tiles.selfApprovals.help"),
      ),
      pm
        ? tile({
            id: "safetyPm",
            label: t("hub.roleDash.tiles.safetyPm.label"),
            value: pm.current,
            previous: pm.previous,
            kind: "count",
            sense: roleDashboardTrendSense(RK.SAFETY_PM_OVERDUE),
            stableBelow: roleDashboardStableBelow(RK.SAFETY_PM_OVERDUE),
            help: (
              <p>
                {t("hub.roleDash.tiles.safetyPm.help", {
                  score: pm.safety_critical_min_score,
                  missing: formatNumber(pm.equipment_without_assessment),
                })}
              </p>
            ),
          })
        : null,
    ];
  };

  // Tiles of the chosen role, in reading order.
  const mainTiles: (TileSpec | null)[] = (() => {
    switch (role) {
      case "manager":
        return [
          ...reliabilityTiles(),
          scheduleTile(),
          backlogTile(),
          smrp?.cost_to_rav
            ? tile({
                id: "costRav",
                label: t("hub.roleDash.tiles.costRav.label"),
                fullLabel: t("hub.roleDash.tiles.costRav.full"),
                value: smrp.cost_to_rav.value_pct,
                previous: smrp.cost_to_rav.previous_value_pct,
                digits: 1,
                unit: "%",
                kind: "percent",
                sense: smrpTrendSense(SMRP_KPI_KEYS.COST_TO_RAV),
                stableBelow: smrpStableBelow(SMRP_KPI_KEYS.COST_TO_RAV),
                help: (
                  <>
                    <p>{t("hub.roleDash.tiles.costRav.full")}</p>
                    <p>{t("smrp.rav.formula")}</p>
                  </>
                ),
              })
            : null,
        ];
      case "planner": {
        const pmEntry = overviewSense(OVERVIEW_KPI_SEMANTIC_KEYS.PM_COMPLIANCE);
        const pmC = smrp?.pm_compliance;
        return [
          scheduleTile(),
          backlogTile(),
          smrp?.backlog
            ? tile({
                id: "readyBacklog",
                label: t("hub.roleDash.tiles.readyBacklog.label"),
                value: smrp.backlog.ready_weeks,
                digits: 1,
                unit: t("hub.roleDash.tiles.readyBacklog.unit"),
                kind: "measure",
                help: <p>{t("hub.roleDash.tiles.readyBacklog.help")}</p>,
              })
            : null,
          pmC
            ? tile({
                id: "pmCompliance",
                label: t("hub.roleDash.tiles.pmCompliance.label"),
                fullLabel: t("hub.roleDash.tiles.pmCompliance.full"),
                value: pmC.current.value_pct,
                previous: pmC.previous.value_pct,
                digits: 0,
                unit: "%",
                kind: "percent",
                ...pmEntry,
                help: <p>{t("smrp.pm.formula")}</p>,
              })
            : null,
          hubTile(
            HUB.PM_OVERDUE,
            execData?.pm_overdue,
            {
              id: "pmOverdue",
              label: t("hub.roleDash.tiles.pmOverdue.label"),
              help: <p>{t("hub.dashboards.definition.pmOverdue")}</p>,
              ...(can(P.PM_VIEW) ? { onOpen: () => navigate(listLinks.pmDue("overdue")) } : {}),
            },
            "count",
          ),
          openWosTile(),
        ];
      }
      case "reliability": {
        const rf = kpiData?.repeat_failures;
        const top5 = fleet.data
          ? fleet.data.rows.slice(0, 5).reduce((sum, r) => sum + r.downtime_share, 0)
          : null;
        return [
          ...reliabilityTiles(),
          rf
            ? tile({
                id: "repeat",
                label: t("hub.roleDash.tiles.repeat.label"),
                value: rf.share.current.value_pct,
                previous: rf.share.previous.value_pct,
                digits: 0,
                unit: "%",
                kind: "percent",
                sense: roleDashboardTrendSense(RK.REPEAT_FAILURE_SHARE),
                stableBelow: roleDashboardStableBelow(RK.REPEAT_FAILURE_SHARE),
                hint: t("hub.roleDash.tiles.repeat.flagged", { count: rf.flagged.current }),
                help: (
                  <p>
                    {t("hub.roleDash.tiles.repeat.help", {
                      min: rf.min_failures,
                      days: rf.window_days,
                    })}
                  </p>
                ),
              })
            : null,
          top5 != null && fleet.data && fleet.data.rows.length > 0
            ? tile({
                id: "concentration",
                label: t("hub.roleDash.tiles.concentration.label"),
                fullLabel: t("hub.roleDash.tiles.concentration.full"),
                value: top5 * 100,
                digits: 0,
                unit: "%",
                kind: "percent",
                help: <p>{t("hub.roleDash.tiles.concentration.help")}</p>,
              })
            : null,
          rel
            ? tile({
                id: "failures",
                label: t("hub.roleDash.tiles.failures.label"),
                value: rel.failure_count,
                kind: "count",
                ...(windowCapsule ? { hint: windowCapsule } : {}),
                help: (
                  <p>
                    {tr("rams.kpi.failuresHint", {
                      period: widened ? t("hub.roleDash.periodText.d90") : periodText,
                      hours: formatNumber(Math.round(rel.downtime_hours)),
                    })}
                  </p>
                ),
              })
            : null,
        ];
      }
      case "storekeeper": {
        const cell = (key: string): OverviewKpiCell | undefined =>
          overview.data?.cells.find((c) => c.semantic_key === key);
        const fromCell = (key: string, id: string, open?: () => void): TileSpec | null => {
          const c = cell(key);
          if (!c?.available) return null;
          return tile({
            id,
            label: t(`hub.roleDash.tiles.${id}.label`),
            fullLabel: t(`hub.roleDash.tiles.${id}.full`),
            value: c.value,
            previous: c.baseline_available === false ? null : c.previous_value,
            kind: "count",
            sense: c.trend_sense,
            stableBelow: overviewSense(key).stableBelow,
            help: <p>{t("hub.roleDash.snapshot")}</p>,
            ...(open ? { onOpen: open } : {}),
          });
        };
        const inv = kpiData?.inventory;
        const dormantValue = dormant.data
          ? dormant.data.reduce((sum, r) => sum + (r.stock_value ?? 0), 0)
          : null;
        return [
          fromCell(OVERVIEW_KPI_SEMANTIC_KEYS.REORDER_ALERT, "reorder", () =>
            navigate(listLinks.inventory({ belowReorder: true })),
          ),
          fromCell(OVERVIEW_KPI_SEMANTIC_KEYS.STOCK_OUT, "stockOut"),
          dormantValue != null
            ? tile({
                id: "dormant",
                label: t("hub.roleDash.tiles.dormant.label"),
                value: dormantValue / 1000,
                digits: dormantValue / 1000 >= 100 ? 0 : 1,
                unit: t("hub.roleDash.charts.cost.unit", { currency: currencyCode }),
                kind: "measure",
                help: <p>{t("hub.roleDash.tiles.dormant.help", { months: DORMANT_MONTHS })}</p>,
              })
            : null,
          inv
            ? tile({
                id: "countAccuracy",
                label: t("hub.roleDash.tiles.countAccuracy.label"),
                fullLabel: t("hub.roleDash.tiles.countAccuracy.full"),
                value: inv.accuracy.current.value_pct,
                previous: inv.accuracy.previous.value_pct,
                digits: 0,
                unit: "%",
                kind: "percent",
                sense: roleDashboardTrendSense(RK.COUNT_ACCURACY),
                stableBelow: roleDashboardStableBelow(RK.COUNT_ACCURACY),
                help: <p>{t("hub.roleDash.tiles.countAccuracy.help")}</p>,
              })
            : null,
          inv
            ? tile({
                id: "countSelf",
                label: t("hub.roleDash.tiles.countSelf.label"),
                fullLabel: t("hub.roleDash.tiles.countSelf.full"),
                value: inv.self_approved.current,
                previous: inv.self_approved.previous,
                kind: "count",
                sense: roleDashboardTrendSense(RK.COUNT_SELF_APPROVALS),
                stableBelow: roleDashboardStableBelow(RK.COUNT_SELF_APPROVALS),
                help: <p>{t("hub.roleDash.tiles.countSelf.help")}</p>,
              })
            : null,
        ];
      }
      case "hse":
        return safetyTiles();
      case "technician": {
        const w = mine.data;
        const own = <p>{t("hub.roleDash.tiles.my")}</p>;
        return [
          w?.work_orders
            ? tile({
                id: "myWos",
                label: t("hub.roleDash.tiles.myWos.label"),
                value: w.work_orders.open,
                kind: "count",
                help: own,
              })
            : null,
          w?.work_orders
            ? tile({
                id: "myWosOverdue",
                label: t("hub.roleDash.tiles.myWosOverdue.label"),
                value: w.work_orders.overdue,
                kind: "count",
                help: own,
              })
            : null,
          w?.pm
            ? tile({
                id: "myPm",
                label: t("hub.roleDash.tiles.myPm.label"),
                fullLabel: t("hub.roleDash.tiles.myPm.full"),
                value: w.pm.due_next_7_days,
                kind: "count",
                help: own,
              })
            : null,
          w?.requests
            ? tile({
                id: "myDis",
                label: t("hub.roleDash.tiles.myDis.label"),
                value: w.requests.open,
                kind: "count",
                help: <p>{t("hub.roleDash.tiles.myDis.help")}</p>,
              })
            : null,
        ];
      }
      default:
        return [];
    }
  })();

  const shownMain = mainTiles.filter((x): x is TileSpec => x != null);
  const shownSafety =
    role === "manager" ? safetyTiles().filter((x): x is TileSpec => x != null) : [];

  const renderTile = (s: TileSpec) => (
    <KpiTile
      key={s.id}
      label={s.label}
      {...(s.fullLabel ? { fullLabel: s.fullLabel } : {})}
      value={s.value}
      {...(s.unit ? { unit: s.unit } : {})}
      {...(s.hint ? { hint: s.hint } : {})}
      trend={
        s.trend
          ? {
              label: `${trendArrow(s.trend)} ${trendLabel(s.trend)}`.trim(),
              tone: kpiTrendTone(s.trend),
            }
          : null
      }
      {...(s.help ? { help: s.help } : {})}
      {...(s.onOpen
        ? { onOpen: s.onOpen, ...(s.openLabel ? { openLabel: s.openLabel } : {}) }
        : {})}
    />
  );
  const tileGrid = (specs: TileSpec[]) =>
    specs.length === 0 ? null : (
      <div className="grid grid-cols-2 gap-f13 md:grid-cols-3 xl:grid-cols-6">
        {specs.map(renderTile)}
      </div>
    );

  // ── Charts ──────────────────────────────────────────────────────────────────────────────────
  const fmtK = (n: number) => formatDecimal(n, Number.isInteger(n) ? 0 : 1);
  const fmtInt = (n: number) => formatNumber(Math.round(n));
  const costUnit = t("hub.roleDash.charts.cost.unit", { currency: currencyCode });

  const [metric, setMetric] = useState<"downtime" | "cost" | "count">("downtime");

  const td = useDvT();
  /** Fibonacci card heights: 144 for a handful of rows, 233 up to eight, 377 beyond. */
  const rankHeight = (n: number) => (n <= 5 ? 144 : n <= 8 ? 233 : 377);
  /** A card with ONE drawing: the "Tableau" view and the CSV export come from `table`. */
  const cardProps = (id: string, title: string, unit: string, help: string) => ({
    testId: id,
    title,
    unit,
    help,
    exportName: id,
  });

  const actorValue = (a: RoleDashboardBadActor): number =>
    metric === "downtime"
      ? a.downtime_hours.current
      : metric === "cost"
        ? (a.cost?.current ?? 0)
        : a.failure_count.current;
  /** The rows the bad-actors ranking draws for the chosen measure. */
  const rankedActors = (actors: RoleDashboardBadActor[] = []) =>
    [...actors]
      .filter((a) => actorValue(a) > 0)
      .sort((a, b) => actorValue(b) - actorValue(a))
      .slice(0, TOP_N);

  const workMixCard = () => {
    const wm = kpiData?.work_mix_monthly;
    if (!wm) return null;
    const keys = [
      "preventive",
      "condition_based",
      "improvement",
      "corrective",
      "emergency",
      "unclassified",
    ] as const;
    const months = wm.months.map((m) => formatYearMonth(m.month));
    const split = wm.months.map((m) => (wm.basis === "hours" ? m.hours : m.work_orders));
    const hasUnclassified = split.some((s) => (s.unclassified ?? 0) > 0);
    const used = keys.slice(0, hasUnclassified ? 6 : 5);
    const empty = split.every((s) => used.every((k) => (s[k] ?? 0) === 0));
    const unit = t(
      wm.basis === "hours"
        ? "hub.roleDash.charts.workMix.unitHours"
        : "hub.roleDash.charts.workMix.unitCount",
    );
    const fmtV = wm.basis === "hours" ? (n: number) => formatDecimal(n, 1) : fmtInt;
    // Sits beside the bad-actors ranking: as tall as it, less this card's legend row.
    const height = Math.max(233, rankHeight(rankedActors(kpiData?.bad_actors ?? []).length) - 34);
    const series = used.map((k, i) => ({
      label: t(`hub.roleDash.charts.workMix.${k}`),
      // "Non classé" is the neutral grey; the five real classes keep their palette slot.
      color: k === "unclassified" ? "var(--text-muted)" : (DV.series[i] ?? "var(--dv-5)"),
      values: split.map((s) => s[k] ?? 0),
    }));
    return (
      <ChartCard
        key="workMix"
        {...cardProps(
          "chart-work-mix",
          t("hub.roleDash.charts.workMix.title"),
          unit,
          t("hub.roleDash.charts.workMix.help"),
        )}
        state={empty ? "empty" : "ready"}
        height={height}
        legend={series.map((s) => ({ label: s.label, color: s.color, kind: "bar" as const }))}
        views={[
          {
            id: "mix",
            label: td("dataviz.views.mix"),
            icon: AreaChart,
            render: () => <StackedArea months={months} series={series} height={height} />,
          },
        ]}
        table={{
          columns: [
            { key: "month", label: td("dataviz.period") },
            ...series.map((s, i) => ({ key: `s${i}`, label: s.label, align: "end" as const })),
          ],
          rows: months.map((month, r) => ({
            month,
            ...Object.fromEntries(series.map((s, i) => [`s${i}`, fmtV(s.values[r] ?? 0)])),
          })),
        }}
      />
    );
  };

  const badActorsCard = () => {
    const actors = kpiData?.bad_actors;
    if (!actors) return null;
    const hasCost = actors.some((a) => a.cost != null);
    const text = (v: number): string => {
      if (metric === "downtime")
        return `${formatDecimal(v, 1)} ${t("hub.roleDash.charts.badActors.unitHours")}`;
      if (metric === "cost") return `${fmtK(Math.round(v / 100) / 10)} ${costUnit}`;
      return `${formatNumber(v)} ${t(v > 1 ? "hub.roleDash.charts.badActors.unitFailures" : "hub.roleDash.charts.badActors.unitFailure")}`;
    };
    const items = rankedActors(actors).map((a) => ({
      label: `${a.asset_code} ${a.asset_label}`.trim(),
      value: actorValue(a),
    }));
    const options = [
      { value: "downtime" as const, label: t("hub.roleDash.charts.badActors.downtime") },
      ...(hasCost
        ? [{ value: "cost" as const, label: t("hub.roleDash.charts.badActors.cost") }]
        : []),
      { value: "count" as const, label: t("hub.roleDash.charts.badActors.count") },
    ];
    const active = options.some((o) => o.value === metric) ? metric : "downtime";
    return (
      <ChartCard
        key="badActors"
        {...cardProps(
          "chart-bad-actors",
          t("hub.roleDash.charts.badActors.title"),
          t("hub.roleDash.charts.badActors.unit"),
          t("hub.roleDash.charts.badActors.help"),
        )}
        state={items.length === 0 ? "empty" : "ready"}
        height={rankHeight(items.length)}
        actions={
          <SegmentedChoice
            value={active}
            options={options}
            onChange={setMetric}
            ariaLabel={t("hub.roleDash.charts.badActors.title")}
          />
        }
        views={[
          {
            id: "ranking",
            label: td("dataviz.views.ranking"),
            icon: ListOrdered,
            render: () => (
              <Lollipop
                items={items}
                unit=""
                format={text}
                highlight={1}
                height={rankHeight(items.length)}
              />
            ),
          },
        ]}
        table={{
          columns: [
            { key: "asset", label: t("hub.roleDash.charts.badActors.unit") },
            { key: "v", label: td("dataviz.value"), align: "end" },
          ],
          rows: items.map((i) => ({ asset: i.label, v: text(i.value) })),
        }}
      />
    );
  };

  const costCard = (only: "all" | "parts") => {
    const cs = kpiData?.cost_split_monthly;
    if (!cs) return null;
    const hasOther = cs.months.some((m) => m.cost.other > 0);
    const months = cs.months.map((m) => formatYearMonth(m.month));
    const natures =
      only === "parts"
        ? [
            {
              label: t("hub.roleDash.charts.cost.parts"),
              pick: (c: (typeof cs.months)[number]["cost"]) => c.parts,
            },
          ]
        : [
            {
              label: t("hub.roleDash.charts.cost.labor"),
              pick: (c: (typeof cs.months)[number]["cost"]) => c.labor,
            },
            {
              label: t("hub.roleDash.charts.cost.parts"),
              pick: (c: (typeof cs.months)[number]["cost"]) => c.parts,
            },
            {
              label: t("hub.roleDash.charts.cost.services"),
              pick: (c: (typeof cs.months)[number]["cost"]) => c.services,
            },
            ...(hasOther
              ? [
                  {
                    label: t("hub.roleDash.charts.cost.other"),
                    pick: (c: (typeof cs.months)[number]["cost"]) => c.other,
                  },
                ]
              : []),
          ];
    const series = natures.map((n, i) => ({
      id: `n${i}`,
      label: n.label,
      color: DV.series[only === "parts" ? 1 : i] ?? "var(--dv-5)",
      points: cs.months.map((m, x) => ({ x, y: n.pick(m.cost) / 1000 })),
    }));
    const empty = series.every((s) => s.points.every((p) => p.y === 0));
    const title = t(
      only === "parts" ? "hub.roleDash.charts.parts.title" : "hub.roleDash.charts.cost.title",
    );
    const totals = series.map((s) => ({
      label: s.label,
      value: s.points.reduce((a, p) => a + p.y, 0),
    }));
    const grand = totals.reduce((a, p) => a + p.value, 0);
    return (
      <ChartCard
        key={`cost-${only}`}
        {...cardProps(
          `chart-cost-${only}`,
          title,
          costUnit,
          t(only === "parts" ? "hub.roleDash.charts.parts.help" : "hub.roleDash.charts.cost.help"),
        )}
        state={empty ? "empty" : "ready"}
        views={[
          {
            id: "trend",
            label: td("dataviz.views.trend"),
            icon: LineChart,
            render: () => (
              <TrendChart
                series={series}
                height={233}
                xTicks={months.map((label, v) => ({ v, label }))}
                yFormat={fmtK}
                unit={costUnit}
                endLabels={series.length > 1}
                dots
              />
            ),
          },
          ...(only === "all" && series.length > 1
            ? [
                {
                  id: "share",
                  label: td("dataviz.views.share"),
                  icon: PieChart,
                  render: () => (
                    <Donut
                      parts={totals.filter((p) => p.value > 0)}
                      centre={fmtK(Math.round(grand * 10) / 10)}
                      unit={costUnit}
                      height={233}
                    />
                  ),
                },
              ]
            : []),
        ]}
        table={{
          columns: [
            { key: "month", label: td("dataviz.period") },
            ...series.map((s) => ({ key: s.id, label: s.label, align: "end" as const })),
          ],
          rows: months.map((month, r) => ({
            month,
            ...Object.fromEntries(series.map((s) => [s.id, fmtK(s.points[r]?.y ?? 0)])),
          })),
        }}
      />
    );
  };

  const ageingCard = () => {
    const ag = kpiData?.wo_ageing;
    if (!ag) return null;
    const unit = t("hub.roleDash.charts.ageing.unit");
    const labels = ag.buckets.map((b) =>
      b.max_days == null
        ? t("hub.roleDash.charts.ageing.bucketOpen", { min: b.min_days - 1 })
        : t("hub.roleDash.charts.ageing.bucket", { min: b.min_days, max: b.max_days }),
    );
    // Category bins: one slot per age class; the open-ended class (the oldest) is the attention bar.
    const bins = ag.buckets.map((b, i) => ({
      from: i,
      to: i + 1,
      count: b.work_orders,
      hot: b.max_days == null && b.work_orders > 0,
    }));
    return (
      <ChartCard
        key="ageing"
        {...cardProps(
          "chart-ageing",
          t("hub.roleDash.charts.ageing.title"),
          unit,
          t("hub.roleDash.charts.ageing.help"),
        )}
        views={[
          {
            id: "distribution",
            label: td("dataviz.views.distribution"),
            icon: BarChart3,
            render: () => (
              <Histogram bins={bins} labels={labels} unit={unit} countLabel={unit} height={233} />
            ),
          },
        ]}
        table={{
          columns: [
            { key: "bucket", label: t("hub.roleDash.charts.ageing.title") },
            { key: "n", label: unit, align: "end" },
          ],
          rows: bins.map((b, i) => ({ bucket: labels[i] ?? "", n: fmtInt(b.count) })),
        }}
      />
    );
  };

  const backlogTeamsCard = () => {
    const teams = smrp?.backlog?.by_team;
    if (!teams) return null;
    const unit = t("hub.roleDash.charts.backlogTeams.unit");
    const items = [...teams]
      .filter((x) => x.backlog_hours > 0)
      .sort((a, b) => b.backlog_hours - a.backlog_hours)
      .map((x) => ({ label: x.team_name ?? t("smrp.backlog.noTeam"), value: x.backlog_hours }));
    const text = (v: number) => `${formatDecimal(v, 1)} ${unit}`;
    return (
      <ChartCard
        key="backlogTeams"
        {...cardProps(
          "chart-backlog-teams",
          t("hub.roleDash.charts.backlogTeams.title"),
          unit,
          t("hub.roleDash.charts.backlogTeams.help"),
        )}
        state={items.length === 0 ? "empty" : "ready"}
        height={rankHeight(items.length)}
        views={[
          {
            id: "ranking",
            label: td("dataviz.views.ranking"),
            icon: ListOrdered,
            render: () => (
              <Lollipop
                items={items}
                unit={unit}
                format={text}
                highlight={0}
                height={rankHeight(items.length)}
              />
            ),
          },
        ]}
        table={{
          columns: [
            { key: "team", label: t("hub.roleDash.charts.backlogTeams.title") },
            { key: "v", label: unit, align: "end" },
          ],
          rows: items.map((i) => ({ team: i.label, v: text(i.value) })),
        }}
      />
    );
  };

  const paretoCard = () => {
    const p = pareto.data;
    if (!p) return null;
    const unit = t("hub.roleDash.charts.pareto.unit");
    const items = p.rows.slice(0, TOP_N).map((r) => ({
      label: r.mode_label ?? t("hub.roleDash.charts.pareto.noMode"),
      value: r.failure_count,
    }));
    return (
      <ChartCard
        key="pareto"
        {...cardProps(
          "chart-pareto",
          t("hub.roleDash.charts.pareto.title"),
          unit,
          t("hub.roleDash.charts.pareto.help"),
        )}
        state={items.length === 0 ? "empty" : "ready"}
        views={[
          {
            id: "pareto",
            label: td("dataviz.views.pareto"),
            icon: BarChart3,
            render: () => (
              <ParetoPlus
                items={items}
                unit={unit}
                valueLabel={unit}
                total={p.total}
                height={233}
              />
            ),
          },
        ]}
        table={{
          columns: [
            { key: "mode", label: t("hub.roleDash.charts.pareto.title") },
            { key: "n", label: unit, align: "end" },
          ],
          rows: items.map((i) => ({ mode: i.label, n: formatNumber(i.value) })),
        }}
      />
    );
  };

  const charts: ReactNode[] = (() => {
    switch (role) {
      case "manager":
        return [workMixCard(), badActorsCard(), costCard("all"), ageingCard()];
      case "planner":
        return [ageingCard(), backlogTeamsCard()];
      case "reliability":
        return [badActorsCard(), paretoCard()];
      case "storekeeper":
        return [costCard("parts")];
      default:
        return [];
    }
  })().filter(Boolean) as ReactNode[];

  // ── Export (the tiles as shown) ─────────────────────────────────────────────────────────────
  const exportRows = useRef<CsvCell[][]>([]);
  exportRows.current = [...shownMain, ...shownSafety].map((s) => [
    s.fullLabel ?? s.label,
    s.value,
    s.unit ?? "",
    s.previous,
  ]);
  const exportHeader = [
    t("hub.roleDash.export.tile"),
    t("hub.roleDash.export.value"),
    t("hub.roleDash.export.unit"),
    t("hub.roleDash.export.previous"),
  ];

  const periodOptions = PERIODS.map((p) => ({
    value: p.value,
    label: t(`hub.roleDash.periods.${p.key}`),
  }));
  const nothingToShow = shownMain.length === 0 && shownSafety.length === 0 && charts.length === 0;

  return (
    <div className="space-y-f13" data-testid="role-dashboards">
      <div className="flex flex-wrap items-center gap-f13">
        <SegmentedChoice
          value={(role ?? "manager") as Role}
          options={allowedRoles.map((r) => ({ value: r, label: t(`hub.roleDash.roles.${r}`) }))}
          onChange={setRole}
          ariaLabel={t("hub.roleDash.rolesAria")}
        />
        <span className="ms-auto flex flex-wrap items-center gap-f13">
          {/* Technicien and Magasinier figures are not per site: no picker that would change nothing. */}
          {canReadOrg &&
          siteOptions.length > 0 &&
          role !== "technician" &&
          role !== "storekeeper" ? (
            <Select
              value={orgNodeId == null ? ALL_SITES : String(orgNodeId)}
              onValueChange={(v) => setOrgNodeId(v === ALL_SITES ? null : Number(v))}
            >
              <SelectTrigger className="w-[13rem]" aria-label={t("hub.roleDash.siteAria")}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL_SITES}>{t("hub.roleDash.allSites")}</SelectItem>
                {siteOptions.map((o) => (
                  <SelectItem key={o.id} value={String(o.id)}>
                    {o.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : null}
          <SegmentedChoice
            value={String(periodDays) as `${PeriodDays}`}
            options={periodOptions}
            onChange={(v) => setPeriodDays(Number(v) as PeriodDays)}
            ariaLabel={t("hub.roleDash.periodAria")}
          />
          <ExportCsvButton
            fileName={`${t("hub.roleDash.export.file")}-${role ?? "all"}.csv`}
            header={exportHeader}
            getRows={() => exportRows.current}
            permission={P.REP_EXPORT}
          />
        </span>
      </div>

      {role == null ? (
        <p className="text-sm text-text-muted">{t("hub.roleDash.noTab")}</p>
      ) : firstError ? (
        <ErrorState
          error={firstError}
          title={t("hub.dashboards.loadError")}
          onRetry={reloadAll}
          retrying={loading}
        />
      ) : loading ? (
        <LoadingState label={t("hub.dashboards.loading")} />
      ) : (
        <div className="space-y-f13">
          {tileGrid(shownMain)}
          {charts.length > 0 ? <div className="grid gap-f13 xl:grid-cols-2">{charts}</div> : null}
          {shownSafety.length > 0 ? (
            <section className="space-y-f8" data-testid="safety-row">
              <div className="flex items-center gap-f8">
                <h2 className="text-base font-semibold text-text-primary">
                  {t("hub.roleDash.section.safety")}
                </h2>
                <HelpHint label={t("hub.roleDash.section.safety")}>
                  {t("hub.roleDash.section.safetyHelp")}
                </HelpHint>
              </div>
              {tileGrid(shownSafety)}
            </section>
          ) : null}
          {nothingToShow ? (
            <p className="text-sm text-text-muted">{t("hub.roleDash.charts.empty")}</p>
          ) : null}
        </div>
      )}
    </div>
  );
}
