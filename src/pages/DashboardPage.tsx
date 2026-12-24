/**
 * Home page (start centre) — each person's starting page, by role (Maximo Start Center / SAP
 * Fiori launchpad spirit):
 * - My work (anyone with personal work: OT, DI, inspections, PM, notifications);
 * - Supervision (supervising or managing permissions);
 * - Planning (planning module);
 * - shared widgets: indicators, activity chart, open requests by status.
 * Which panels show follows the user's permissions (`DASHBOARD_WIDGET_PERMISSIONS`; the server
 * checks every section again); order and visibility are the user's layout. Each panel loads
 * with one backend call and has its own loading, error-with-retry and empty states.
 */
import { Check, Gauge, LayoutDashboard, LayoutGrid, Settings2 } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";

import { PermissionGate } from "@/components/PermissionGate";
import { DashboardCustomizeDialog } from "@/components/dashboard/DashboardCustomizeDialog";
import { DashboardDiStatusChart } from "@/components/dashboard/DashboardDiStatusChart";
import { DashboardWidgetGrid } from "@/components/dashboard/DashboardWidgetGrid";
import { DashboardWorkloadChart } from "@/components/dashboard/DashboardWorkloadChart";
import { OverviewMetricCards } from "@/components/dashboard/OverviewMetricCards";
import { HomeAttentionPanel } from "@/components/dashboard/home/HomeAttentionPanel";
import { HomeMyWorkPanel } from "@/components/dashboard/home/HomeMyWorkPanel";
import { HomePanel, usePanelLoad } from "@/components/dashboard/home/HomeParts";
import { HomePlanningPanel } from "@/components/dashboard/home/HomePlanningPanel";
import { HomeSinceYesterdayPanel } from "@/components/dashboard/home/HomeSinceYesterdayPanel";
import { HomeSupervisionPanel } from "@/components/dashboard/home/HomeSupervisionPanel";
import { HomeFirstSteps } from "@/components/guidance/HomeFirstSteps";
import { ModulePageShell } from "@/components/layout/ModulePageShell";
import { Button } from "@/components/ui/button";
import { ErrorState } from "@/components/ui/data-state";
import { usePermissions } from "@/hooks/use-permissions";
import { isLostSessionError, openSignInAgain } from "@/lib/ipc-invoke";
import { isSessionActiveForBackgroundWork } from "@/lib/session-ready";
import {
  getDashboardLayout,
  getOverviewKpiLayout,
  getOverviewKpis,
  saveDashboardLayout,
} from "@/services/dashboard-service";
import { useAppStore } from "@/store/app-store";
import { pushAppToast } from "@/store/app-toast-store";
import { useSessionStore } from "@/store/session-store";
import { useAssetStore } from "@/stores/asset-store";
import { useDiStore } from "@/stores/di-store";
import { useWoStore } from "@/stores/wo-store";
import {
  buildRoleDefaultOverviewKpis,
  parseAnalyticsDashboardLayoutJson,
  resolveOverviewKpiLayout,
} from "@shared/analytics-dashboard-layout";
import {
  DASHBOARD_WIDGET_IDS,
  DASHBOARD_WIDGET_PERMISSIONS,
  DEFAULT_DASHBOARD_LAYOUT,
  type DashboardLayoutV1,
  isDashboardWidgetId,
  mergeWithDefaultLayout,
  parseDashboardLayoutJson,
} from "@shared/dashboard-layout";
import type { OverviewKpisPayload } from "@shared/ipc-types";
import type { OverviewKpiLayoutEntry } from "@shared/overview-kpi-registry";
import { P } from "@shared/rbac/permissions.generated";

/** Figures are refreshed every 5 minutes while the session is active. */
const REFRESH_MS = 5 * 60 * 1000;

interface SavedLayouts {
  layout: DashboardLayoutV1;
  overviewKpis: OverviewKpiLayoutEntry[];
}

async function loadLayouts(): Promise<SavedLayouts> {
  const [page, overview] = await Promise.all([getDashboardLayout(), getOverviewKpiLayout()]);
  return {
    layout: parseDashboardLayoutJson(page.layout_json),
    overviewKpis: parseAnalyticsDashboardLayoutJson(overview.layout_json).overview_kpis ?? [],
  };
}

function IndicatorsPanel(props: { layout: OverviewKpiLayoutEntry[]; refreshSignal: number }) {
  const { t } = useTranslation("dashboard");
  const load = useCallback(() => getOverviewKpis(), []);
  const state = usePanelLoad<OverviewKpisPayload>(load, props.refreshSignal);
  return (
    <HomePanel
      icon={Gauge}
      title={t("home.indicators.title")}
      subtitle={t("home.indicators.subtitle", { count: state.data?.horizon_days ?? 30 })}
      state={state}
      testId="home-indicators"
      bare
    >
      {state.data ? <OverviewMetricCards overviewKpis={state.data} layout={props.layout} /> : null}
    </HomePanel>
  );
}

export function DashboardPage() {
  const { t } = useTranslation("dashboard");
  const { can, canAny, isLoading: permissionsLoading } = usePermissions();
  const displayName = useAppStore((s) => s.currentUserDisplayName);
  const navigate = useNavigate();

  const [refreshSignal, setRefreshSignal] = useState(0);
  const [customOpen, setCustomOpen] = useState(false);
  const [arranging, setArranging] = useState(false);
  // Raised at each sign-in, unlock or re-login: what failed without a usable session loads again.
  const sessionGeneration = useSessionStore((s) => s.sessionGeneration);
  const layouts = usePanelLoad<SavedLayouts>(loadLayouts, sessionGeneration);
  const panelSignal = refreshSignal + sessionGeneration;
  const [layout, setLayout] = useState<DashboardLayoutV1>(DEFAULT_DASHBOARD_LAYOUT);
  const [overviewKpiLayout, setOverviewKpiLayout] = useState<OverviewKpiLayoutEntry[]>([]);

  useEffect(() => {
    if (layouts.data) {
      setLayout(layouts.data.layout);
      setOverviewKpiLayout(layouts.data.overviewKpis);
    }
  }, [layouts.data]);

  useEffect(() => {
    const refresh = () => {
      if (isSessionActiveForBackgroundWork()) setRefreshSignal((n) => n + 1);
    };
    const interval = setInterval(refresh, REFRESH_MS);
    window.addEventListener("mf:dashboard-kpis-refresh", refresh);
    return () => {
      clearInterval(interval);
      window.removeEventListener("mf:dashboard-kpis-refresh", refresh);
    };
  }, []);

  const roleDefaultOverviewKpis = useMemo(
    () =>
      buildRoleDefaultOverviewKpis({
        canDi: can(P.DI_VIEW),
        canOt: can(P.OT_VIEW),
        canPm: can(P.PM_VIEW),
        canInv: can(P.INV_VIEW),
        canRam: can(P.RAM_VIEW),
        canRep: can(P.REP_VIEW),
        isSupervisorHeavy: can(P.DI_REVIEW) || can(P.OT_APPROVE),
      }),
    [can],
  );

  const resolvedOverviewLayout = useMemo(
    () =>
      resolveOverviewKpiLayout(
        { version: 1, widgets: [], overview_kpis: overviewKpiLayout },
        roleDefaultOverviewKpis,
      ),
    [overviewKpiLayout, roleDefaultOverviewKpis],
  );

  // Panels wait for the saved layout (or its failure, shown above them with the default layout)
  // so a hidden panel never loads.
  const ready = !permissionsLoading && (layouts.data != null || layouts.error != null);

  const visibleWidgets = useMemo(() => {
    const merged = mergeWithDefaultLayout(layout);
    return merged.widgets
      .filter(
        (w) =>
          w.visible && isDashboardWidgetId(w.id) && canAny(...DASHBOARD_WIDGET_PERMISSIONS[w.id]),
      )
      .sort((a, b) => a.order - b.order);
  }, [layout, canAny]);

  /**
   * Drag-and-drop order: the shown blocks take their new places, hidden ones keep theirs, and the
   * result is saved in the user's existing home layout (same call as the Personnaliser dialog).
   * The page updates at once and goes back to the previous order if the save fails.
   */
  const reorderVisible = (nextIds: string[]) => {
    const previous = layout;
    const all = [...mergeWithDefaultLayout(layout).widgets].sort((a, b) => a.order - b.order);
    const moved = new Set(nextIds);
    let i = 0;
    const widgets = all
      .map((w) => (moved.has(w.id) ? (all.find((x) => x.id === nextIds[i++]) ?? w) : w))
      .map((w, order) => ({ ...w, order }));
    const next: DashboardLayoutV1 = { version: 1, widgets };
    setLayout(next);
    saveDashboardLayout(JSON.stringify(next)).catch(() => {
      setLayout(previous);
      pushAppToast({ title: t("layout.saveError"), variant: "destructive" });
    });
  };

  const widgetLabel = (id: string) => {
    switch (id) {
      case DASHBOARD_WIDGET_IDS.ATTENTION:
        return t("layout.labels.attention");
      case DASHBOARD_WIDGET_IDS.MY_WORK:
        return t("layout.labels.myWork");
      case DASHBOARD_WIDGET_IDS.SUPERVISION:
        return t("layout.labels.supervision");
      case DASHBOARD_WIDGET_IDS.PLANNING:
        return t("layout.labels.planning");
      case DASHBOARD_WIDGET_IDS.KPIS:
        return t("layout.labels.kpis");
      case DASHBOARD_WIDGET_IDS.WORKLOAD:
        return t("layout.labels.workload");
      case DASHBOARD_WIDGET_IDS.DI_STATUS:
        return t("layout.labels.diStatus");
      default:
        return id;
    }
  };

  const renderWidget = (id: string) => {
    switch (id) {
      case DASHBOARD_WIDGET_IDS.ATTENTION:
        return (
          <div className="space-y-f21">
            <div data-guide="home-attention" className="rounded-card">
              <HomeAttentionPanel refreshSignal={panelSignal} />
            </div>
            <HomeSinceYesterdayPanel refreshSignal={panelSignal} />
          </div>
        );
      case DASHBOARD_WIDGET_IDS.MY_WORK:
        return <HomeMyWorkPanel refreshSignal={panelSignal} />;
      case DASHBOARD_WIDGET_IDS.SUPERVISION:
        return <HomeSupervisionPanel refreshSignal={panelSignal} />;
      case DASHBOARD_WIDGET_IDS.PLANNING:
        return <HomePlanningPanel refreshSignal={panelSignal} />;
      case DASHBOARD_WIDGET_IDS.KPIS:
        return <IndicatorsPanel layout={resolvedOverviewLayout} refreshSignal={panelSignal} />;
      case DASHBOARD_WIDGET_IDS.WORKLOAD:
        return <DashboardWorkloadChart refreshSignal={panelSignal} />;
      case DASHBOARD_WIDGET_IDS.DI_STATUS:
        return <DashboardDiStatusChart refreshSignal={panelSignal} />;
      default:
        return null;
    }
  };

  return (
    <ModulePageShell
      icon={LayoutDashboard}
      title={t("page.title")}
      actions={
        <>
          {displayName ? (
            <p className="hidden text-sm text-text-muted sm:block">
              {t("page.welcome", { name: displayName })}
            </p>
          ) : null}
          <Button
            type="button"
            variant={arranging ? "default" : "outline"}
            onClick={() => setArranging((v) => !v)}
            aria-pressed={arranging}
            // A failed reload never traps the user in Disposer: "Terminer" stays available.
            disabled={layouts.error != null && !arranging}
            className="h-f34 gap-f8 rounded-control"
            data-testid="home-arrange"
          >
            {arranging ? <Check aria-hidden /> : <LayoutGrid aria-hidden />}
            {arranging ? t("layout.arrangeDone") : t("layout.arrange")}
          </Button>
          <Button
            type="button"
            variant="outline"
            onClick={() => setCustomOpen(true)}
            className="h-f34 gap-f8 rounded-control"
          >
            <Settings2 aria-hidden />
            {t("layout.customize")}
          </Button>
        </>
      }
      bodyClassName="space-y-f13 p-f13"
    >
      <DashboardCustomizeDialog
        open={customOpen}
        onOpenChange={setCustomOpen}
        layout={layout}
        overviewKpiLayout={resolvedOverviewLayout}
        onSaved={setLayout}
        onOverviewKpiSaved={setOverviewKpiLayout}
      />

      {layouts.error != null ? (
        <ErrorState
          className="py-f13"
          error={layouts.error}
          title={t("home.layoutError")}
          onRetry={layouts.reload}
          retrying={layouts.loading}
        />
      ) : null}
      {layouts.error != null && isLostSessionError(layouts.error) ? (
        <div className="flex justify-end">
          <Button
            type="button"
            className="h-f34"
            data-testid="dashboard-sign-in-again"
            onClick={() => openSignInAgain("get_dashboard_layout", layouts.error)}
          >
            {t("auth:session.expired.action")}
          </Button>
        </div>
      ) : null}

      <HomeFirstSteps />

      <div
        className="flex flex-wrap items-center gap-f13"
        aria-label={t("quickActions.title")}
        role="group"
      >
        <PermissionGate permission={P.DI_CREATE}>
          <Button
            variant="outline"
            className="h-f34 rounded-control"
            onClick={() => {
              useDiStore.getState().openCreateForm();
              void navigate("/requests");
            }}
          >
            {t("quickActions.newDi")}
          </Button>
        </PermissionGate>
        <PermissionGate permission={P.OT_CREATE}>
          <Button
            variant="outline"
            className="h-f34 rounded-control"
            onClick={() => {
              useWoStore.getState().openCreateForm();
              void navigate("/work-orders");
            }}
          >
            {t("quickActions.newWo")}
          </Button>
        </PermissionGate>
        <PermissionGate permission={P.EQ_MANAGE}>
          <Button
            variant="outline"
            className="h-f34 rounded-control"
            onClick={() => {
              useAssetStore.getState().openCreateForm();
              void navigate("/equipment");
            }}
          >
            {t("quickActions.newAsset")}
          </Button>
        </PermissionGate>
        <PermissionGate permission={P.REP_VIEW}>
          <Button
            variant="ghost"
            className="h-f34 rounded-control"
            onClick={() => void navigate("/analytics")}
          >
            {t("quickActions.openAnalytics")}
          </Button>
        </PermissionGate>
      </div>

      {ready && visibleWidgets.length === 0 ? (
        <p className="rounded-card border border-dashed border-surface-border px-f13 py-f34 text-center text-sm text-text-muted">
          {t("home.nothingToShow")}
        </p>
      ) : null}

      {arranging ? (
        <p
          className="rounded-tile bg-primary/5 px-f13 py-f13 text-sm text-text-secondary"
          role="status"
        >
          {t("layout.arrangeHint")}
        </p>
      ) : null}

      {ready ? (
        <DashboardWidgetGrid
          ids={visibleWidgets.map((w) => w.id)}
          arranging={arranging}
          labelOf={widgetLabel}
          render={renderWidget}
          onReorder={reorderVisible}
        />
      ) : null}
    </ModulePageShell>
  );
}
