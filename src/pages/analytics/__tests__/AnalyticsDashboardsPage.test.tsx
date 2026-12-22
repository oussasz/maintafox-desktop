import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { AnalyticsDashboardsPage } from "@/pages/analytics/AnalyticsDashboardsPage";
import type { AnalyticsExecutiveDashboardWithSmrp } from "@/services/analytics-dashboard-service";
import type { FleetKpis } from "@/services/reliability-study-service";
import { useSessionStore } from "@/store/session-store";
import type { AnalyticsKpiValue, RoleDashboardKpis } from "@shared/ipc-types";
import { P } from "@shared/rbac/permissions.generated";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      opts && "change" in opts ? `${key}:${String(opts["change"])}` : key,
    i18n: { language: "en" },
  }),
}));

// jsdom has no layout: give the charts a width so their SVG is drawn.
vi.mock("@/components/charts/chart-utils", async () => ({
  ...(await vi.importActual<Record<string, unknown>>("@/components/charts/chart-utils")),
  useContainerSize: () => [{ current: null }, { width: 640, height: 240 }],
}));

// The chart system measures its parent with a ResizeObserver: report a 640 px wide parent.
beforeEach(() => {
  globalThis.ResizeObserver = class {
    cb: ResizeObserverCallback;
    constructor(cb: ResizeObserverCallback) {
      this.cb = cb;
    }
    observe(el: Element) {
      this.cb(
        [{ contentRect: { width: 640 }, target: el } as unknown as ResizeObserverEntry],
        this,
      );
    }
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
});

const rights = vi.hoisted(() => ({ can: (_p: string): boolean => true }));
vi.mock("@/hooks/use-permissions", () => ({
  usePermissions: () => ({
    can: (p: string) => rights.can(p),
    canAny: (...ps: string[]) => ps.some((p) => rights.can(p)),
    isLoading: false,
  }),
}));

vi.mock("@/lib/session-ready", () => ({ isSessionActiveForBackgroundWork: () => true }));

const svc = vi.hoisted(() => ({
  exec: vi.fn(),
  kpis: vi.fn(),
  myWork: vi.fn(),
  overview: vi.fn(),
  dormant: vi.fn(),
  pareto: vi.fn(),
  fleet: vi.fn(),
}));
vi.mock("@/services/analytics-dashboard-service", () => ({
  getAnalyticsExecutiveDashboard: svc.exec,
}));
vi.mock("@/services/role-dashboard-service", () => ({ getRoleDashboardKpis: svc.kpis }));
vi.mock("@/services/home-service", () => ({ getHomeMyWork: svc.myWork }));
vi.mock("@/services/dashboard-service", () => ({ getOverviewKpis: svc.overview }));
vi.mock("@/services/inventory-service", () => ({ listInventoryDormantStock: svc.dormant }));
vi.mock("@/services/reliability-service", () => ({ getFailureModePareto: svc.pareto }));
vi.mock("@/services/reliability-study-service", () => ({ getReliabilityFleetView: svc.fleet }));
const orgSvc = vi.hoisted(() => ({ listOrgTree: vi.fn(() => Promise.resolve([])) }));
vi.mock("@/services/org-node-service", () => orgSvc);

function kpi(key: string, value: number, previous: number, available = true): AnalyticsKpiValue {
  return { key, value, previous_value: previous, available, quality_badge: null, catalog_id: null };
}

const ratio = (numerator: number, denominator: number) => ({
  numerator,
  denominator,
  value_pct: denominator > 0 ? (numerator / denominator) * 100 : null,
});
const pair = (current: number, previous: number) => ({ current, previous });

/** Live fleet figures of the horizon (`study::fleet_kpis`), mixed hours basis. */
const RELIABILITY: FleetKpis = {
  period_start: "2025-11-06T00:00:00Z",
  period_end: "2026-11-06T00:00:00Z",
  window_too_short: false,
  equipment_count: 5,
  failure_count: 9,
  downtime_hours: 40,
  exposure_hours: 3690,
  availability_operational: 0.962,
  mtbf_hours: 410,
  eligible_failure_count: 9,
  mtbf_excluded_missing_date: 0,
  mtbf_excluded_outside_service: 2,
  mttr_hours: 3.5,
  restore_count: 8,
  restore_excluded_missing_failed_at: 0,
  restore_excluded_missing_restored_at: 1,
  restore_excluded_inconsistent: 0,
  mean_active_repair_hours: 2,
  active_repair_count: 9,
  repair_excluded_missing_hours: 0,
  data_quality: 0.875,
  records_complete: 7,
  records_missing_mode: 1,
  records_missing_cause: 1,
  records_missing_mechanism: 2,
  operating_basis_count: 3,
  calendar_basis_count: 2,
};

const SMRP = {
  from: "2026-09-09",
  to: "2026-12-09",
  days: 90,
  schedule_compliance: { current: ratio(78, 100), previous: ratio(82, 100) },
  work_mix: null,
  pm_compliance: { current: ratio(90, 100), previous: ratio(88, 100) },
  pm_breakdown: null,
  backlog: {
    backlog_hours: 400,
    previous_backlog_hours: 380,
    ready_backlog_hours: 200,
    open_work_orders: 30,
    open_work_orders_rule: "open_work_to_do",
    work_orders_without_estimate: 0,
    without_estimate_list: [],
    by_team: [{ team_name: "Mécanique", backlog_hours: 240, work_orders: 18, without_estimate: 0 }],
    weekly_capacity_hours: 120,
    people_counted: 3,
    people_without_schedule: 0,
    weeks: 3.4,
    previous_weeks: 3.4,
    ready_weeks: 1.7,
  },
  cost_to_rav: {
    period_cost: 100,
    annualized_cost: 400,
    replacement_value_total: 13_800,
    assets_with_value: 10,
    assets_total: 12,
    value_pct: 2.9,
    previous_value_pct: 2.6,
  },
};

const EXEC = {
  horizon_days: 90,
  org_node_id: null,
  open_dis: kpi("open_dis", 12, 4),
  open_wos: kpi("open_wos", 63, 71),
  open_wos_rule: "not_yet_closed",
  total_assets: kpi("total_assets", 140, 140),
  overdue_items: kpi("overdue_items", 3, 1),
  pm_overdue: kpi("pm_overdue", 4, 7),
  pm_due_today: kpi("pm_due_today", 1, 1),
  pm_due_next_7d: kpi("pm_due_next_7d", 5, 5),
  avg_mtbf_hours: kpi("avg_mtbf_hours", 412, 381),
  avg_mttr_hours: kpi("avg_mttr_hours", 5.2, 5.6),
  avg_availability: kpi("avg_availability", 0.968, 0.962),
  avg_data_quality: kpi("avg_data_quality", 0.875, 0.8),
  reliability_window_days: 90,
  sample_size_score: kpi("sample_size_score", 0.6, 0.6),
  reliability: RELIABILITY,
  maintenance_cost: kpi("maintenance_cost", 12000, 10000),
  maintenance_cost_pending: 0,
  reliability_snapshot_count: 30,
  reliability_total_events: 9,
  workload_days: [],
  workload_quality_badge: null,
  di_status_segments: [],
  reliability_series: [],
  bad_actor_assets: [],
  smrp: SMRP,
} as unknown as AnalyticsExecutiveDashboardWithSmrp;

const split = (v: number) => ({
  preventive: v,
  condition_based: v,
  improvement: v,
  corrective: v,
  emergency: v,
  unclassified: 0,
});
const mixAmounts = { hours: split(10), work_orders: split(2) };

const KPIS: RoleDashboardKpis = {
  period_days: 90,
  org_node_id: null,
  period_start: "2026-09-09T00:00:00Z",
  period_end: "2026-12-09T00:00:00Z",
  previous_start: "2026-06-11T00:00:00Z",
  reliability_window_days: 90,
  work_mix_monthly: {
    basis: "hours",
    months: [
      { month: "2026-11", from: "2026-11-01T00:00:00Z", to: "2026-12-01T00:00:00Z", ...mixAmounts },
    ],
    current: mixAmounts,
    previous: mixAmounts,
  },
  bad_actors: [
    {
      equipment_id: 1,
      asset_code: "P-101",
      asset_label: "Pompe",
      downtime_hours: pair(38, 30),
      failure_count: pair(9, 7),
      cost: pair(412_000, 300_000),
    },
    {
      equipment_id: 2,
      asset_code: "CP-03",
      asset_label: "Compresseur",
      downtime_hours: pair(31, 25),
      failure_count: pair(3, 3),
      cost: pair(655_000, 600_000),
    },
  ],
  cost_split_monthly: {
    months: [
      {
        month: "2026-11",
        from: "2026-11-01T00:00:00Z",
        to: "2026-12-01T00:00:00Z",
        cost: { labor: 290_000, parts: 230_000, services: 90_000, other: 0, total: 610_000 },
      },
    ],
    current: { labor: 290_000, parts: 230_000, services: 90_000, other: 0, total: 610_000 },
    previous: { labor: 280_000, parts: 200_000, services: 80_000, other: 0, total: 560_000 },
  },
  wo_ageing: {
    at: "2026-12-09T00:00:00Z",
    buckets: [
      { min_days: 0, max_days: 7, work_orders: 18 },
      { min_days: 8, max_days: 30, work_orders: 23 },
      { min_days: 31, max_days: 90, work_orders: 11 },
      { min_days: 91, max_days: null, work_orders: 4 },
    ],
  },
  hse: {
    permits: {
      issued: pair(42, 38),
      suspensions: pair(3, 5),
      overdue_handback: pair(1, 0),
      forced_removals: pair(1, 0),
      self_approvals: pair(0, 0),
    },
    safety_pm_overdue: {
      current: 2,
      previous: 1,
      safety_critical_min_score: 4,
      equipment_without_assessment: 6,
    },
  },
  repeat_failures: {
    share: { current: ratio(3, 12), previous: ratio(2, 13) },
    flagged: pair(3, 2),
    min_failures: 3,
    window_days: 90,
  },
  inventory: {
    accuracy: { current: ratio(188, 200), previous: ratio(171, 190) },
    self_approved: pair(0, 2),
  },
};

beforeEach(() => {
  vi.clearAllMocks();
  rights.can = () => true;
  useSessionStore.setState({
    info: { is_authenticated: true, is_locked: false, is_admin: true } as never,
  });
  svc.exec.mockResolvedValue(EXEC);
  svc.kpis.mockResolvedValue(KPIS);
  svc.myWork.mockResolvedValue({
    as_of: "2026-12-09T00:00:00Z",
    work_orders: { open: 6, overdue: 2 },
    requests: { open: 3 },
    pm: { due_next_7_days: 4 },
  });
  svc.overview.mockResolvedValue({ horizon_days: 90, cells: [] });
  svc.dormant.mockResolvedValue([]);
  svc.pareto.mockResolvedValue({ metric: "count", total: 0, rows: [] });
  svc.fleet.mockResolvedValue({ rows: [] });
});

function Where() {
  const location = useLocation();
  return <p data-testid="where">{`${location.pathname}${location.search}`}</p>;
}

function renderPage(url = "/analytics/dashboards") {
  return render(
    <MemoryRouter initialEntries={[url]}>
      <AnalyticsDashboardsPage />
      <Where />
    </MemoryRouter>,
  );
}

/** Opens the "?" of a tile: the text behind it renders in a popover. */
function openTileHelp(title: string) {
  const label = screen.getByText(title);
  const host = label.closest("button")?.parentElement ?? label.closest("[class*='rounded-tile']");
  fireEvent.click(within(host as HTMLElement).getByRole("button", { name: "ds.help.open" }));
}

const role = (name: string) => screen.getByRole("radio", { name });

describe("AnalyticsDashboardsPage", () => {
  it("opens on the Responsable tab, 90 days, with the six tiles, four charts and the safety row", async () => {
    renderPage();
    expect(await screen.findByText("rams.kpi.mtbf")).toBeInTheDocument();
    expect(role("hub.roleDash.roles.manager")).toHaveAttribute("aria-checked", "true");
    expect(role("hub.roleDash.periods.d90")).toHaveAttribute("aria-checked", "true");
    expect(svc.kpis).toHaveBeenCalledWith({ period_days: 90, org_node_id: null });
    expect(svc.exec).toHaveBeenCalledWith({ horizon_days: 90, org_node_id: null });
    for (const key of [
      "rams.kpi.availabilityShort",
      "rams.kpi.mttr",
      "hub.roleDash.tiles.schedule.label",
      "hub.roleDash.tiles.backlog.label",
      "hub.roleDash.tiles.costRav.label",
    ]) {
      expect(screen.getByText(key)).toBeInTheDocument();
    }
    for (const id of ["work-mix", "bad-actors", "cost-all", "ageing"]) {
      expect(screen.getByTestId(`chart-${id}`)).toBeInTheDocument();
    }
    const safety = within(screen.getByTestId("safety-row"));
    expect(safety.getByText("hub.roleDash.tiles.permitsOverdue.label")).toBeInTheDocument();
    expect(safety.getByText("hub.roleDash.tiles.safetyPm.label")).toBeInTheDocument();
  });

  it("labels the schedule tile 'Respect planning' with the full name behind its '?'", async () => {
    renderPage();
    const label = await screen.findByText("hub.roleDash.tiles.schedule.label");
    // The label wraps (two lines at most) before it touches the "?" and keeps its full name in the tooltip.
    expect(label).toHaveAttribute("title", "hub.roleDash.tiles.schedule.full");
    expect(label.className).toMatch(/line-clamp-2/);
    openTileHelp("hub.roleDash.tiles.schedule.label");
    expect(screen.getAllByText("hub.roleDash.tiles.schedule.full").length).toBeGreaterThan(0);
  });

  it("words the tab, the module and the permit tile as the owner asked (fr)", () => {
    const read = (path: string) => JSON.parse(readFileSync(resolve(process.cwd(), path), "utf8"));
    const fr = read("src/i18n/locale-data/fr/reports.json").hub;
    expect(fr.title).toBe("Tableaux de bord");
    expect(fr.tabs.dashboards).toBe("Indicateurs");
    expect(fr.roleDash.tiles.schedule.label).toBe("Respect planning");
    expect(fr.roleDash.tiles.schedule.full).toBe("Respect du planning (SMRP)");
    expect(fr.roleDash.tiles.permitsOverdue.label).toBe("Permis hors délai");
    expect(JSON.stringify(fr)).not.toContain("Conflits de permis");
    expect(read("src/i18n/fr/shell.json").nav.analytics).toBe("Tableaux de bord");
    const en = read("src/i18n/locale-data/en/reports.json").hub;
    expect(en.title).toBe("Dashboards");
    expect(en.tabs.dashboards).toBe("Indicators");
    expect(read("src/i18n/en/shell.json").nav.analytics).toBe("Dashboards");
  });

  it("shows no tile for a figure the user may not see (null), never an empty tile", async () => {
    svc.kpis.mockResolvedValue({
      ...KPIS,
      hse: { permits: null, safety_pm_overdue: KPIS.hse.safety_pm_overdue },
    });
    svc.exec.mockResolvedValue({
      ...EXEC,
      smrp: { ...SMRP, schedule_compliance: null, cost_to_rav: null },
    });
    renderPage();
    expect(await screen.findByText("rams.kpi.mtbf")).toBeInTheDocument();
    expect(screen.queryByText("hub.roleDash.tiles.schedule.label")).not.toBeInTheDocument();
    expect(screen.queryByText("hub.roleDash.tiles.costRav.label")).not.toBeInTheDocument();
    expect(screen.queryByText("hub.roleDash.tiles.permitsIssued.label")).not.toBeInTheDocument();
    expect(screen.queryByText("hub.roleDash.tiles.permitsOverdue.label")).not.toBeInTheDocument();
    expect(screen.getByText("hub.roleDash.tiles.safetyPm.label")).toBeInTheDocument();
    expect(screen.queryByText("—")).not.toBeInTheDocument();
  });

  it("still draws the work mix when the user may not see bad actors (null)", async () => {
    svc.kpis.mockResolvedValue({ ...KPIS, bad_actors: null });
    renderPage();
    expect(await screen.findByTestId("chart-work-mix")).toBeInTheDocument();
    expect(screen.queryByTestId("chart-bad-actors")).not.toBeInTheDocument();
  });

  it("shows the 90-day values with a '90 j' capsule when the period is 30 days", async () => {
    renderPage();
    expect(await screen.findByText("rams.kpi.mtbf")).toBeInTheDocument();
    expect(screen.queryByText(/hub\.roleDash\.window/)).not.toBeInTheDocument();
    svc.kpis.mockResolvedValue({ ...KPIS, period_days: 30, reliability_window_days: 90 });
    fireEvent.click(role("hub.roleDash.periods.d30"));
    await waitFor(() =>
      expect(svc.kpis).toHaveBeenLastCalledWith({ period_days: 30, org_node_id: null }),
    );
    // MTBF, MTTR and Aₒ: the capsule, and the 90-day figure (not a dash).
    await waitFor(() => expect(screen.getAllByText(/hub\.roleDash\.window/)).toHaveLength(3));
    expect(screen.getByText("412")).toBeInTheDocument();
    openTileHelp("rams.kpi.mtbf");
    expect(screen.getByText("hub.roleDash.windowHelp")).toBeInTheDocument();
  });

  it("switches tab, keeps the choice in the URL and shows the permit tile 'Permis hors délai'", async () => {
    renderPage();
    expect(await screen.findByText("rams.kpi.mtbf")).toBeInTheDocument();
    fireEvent.click(role("hub.roleDash.roles.hse"));
    expect(await screen.findByText("hub.roleDash.tiles.permitsOverdue.label")).toBeInTheDocument();
    expect(screen.getByTestId("where")).toHaveTextContent("role=hse");
    expect(screen.queryByText("rams.kpi.mtbf")).not.toBeInTheDocument();
    expect(screen.queryByText("hub.roleDash.tiles.conflicts.label")).not.toBeInTheDocument();
    fireEvent.click(role("hub.roleDash.roles.technician"));
    expect(await screen.findByText("hub.roleDash.tiles.myWos.label")).toBeInTheDocument();
    expect(svc.myWork).toHaveBeenCalled();
  });

  it("opens the tab of the URL, and by default the first tab the rights allow", async () => {
    renderPage("/analytics/dashboards?role=reliability");
    expect(await screen.findByText("hub.roleDash.tiles.repeat.label")).toBeInTheDocument();
    expect(role("hub.roleDash.roles.reliability")).toHaveAttribute("aria-checked", "true");
  });

  it("offers only the tabs the rights allow and opens the storekeeper one first", async () => {
    rights.can = (p) => p === P.INV_VIEW || p === P.REP_VIEW;
    renderPage();
    await waitFor(() => expect(svc.overview).toHaveBeenCalled());
    expect(role("hub.roleDash.roles.storekeeper")).toHaveAttribute("aria-checked", "true");
    expect(screen.queryByRole("radio", { name: "hub.roleDash.roles.manager" })).toBeNull();
    expect(screen.queryByRole("radio", { name: "hub.roleDash.roles.hse" })).toBeNull();
  });

  it("toggles the bad actors between downtime, cost and failures", async () => {
    renderPage();
    const chart = within(await screen.findByTestId("chart-bad-actors"));
    expect(
      chart.getByText(/^38[.,]0 hub\.roleDash\.charts\.badActors\.unitHours$/),
    ).toBeInTheDocument();
    fireEvent.click(chart.getByRole("radio", { name: "hub.roleDash.charts.badActors.count" }));
    expect(
      chart.getByText(/^9 hub\.roleDash\.charts\.badActors\.unitFailures$/),
    ).toBeInTheDocument();
    fireEvent.click(chart.getByRole("radio", { name: "hub.roleDash.charts.badActors.cost" }));
    // Cost in thousands of the tenant currency; the largest cost ranks first.
    const rows = chart.getAllByText(/hub\.roleDash\.charts\.cost\.unit$/);
    expect(rows[0]).toHaveTextContent(/655/);
  });

  it("shows an error state with retry instead of raw error text", async () => {
    svc.kpis.mockRejectedValueOnce({ code: "DATABASE_ERROR", message: "SQLITE_BUSY" });
    renderPage();
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(screen.getByText("hub.dashboards.loadError")).toBeInTheDocument();
  });

  it("takes every trend sense from the KPI registry: no sense literal in the page source", () => {
    const source = readFileSync(
      resolve(process.cwd(), "src/pages/analytics/AnalyticsDashboardsPage.tsx"),
      "utf8",
    );
    expect(source).not.toMatch(/periodTrend\([^)]*"(up-good|up-bad|neutral)"/s);
    expect(source).not.toMatch(/"up-(good|bad)"/);
  });
});
