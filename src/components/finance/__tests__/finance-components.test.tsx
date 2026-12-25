/**
 * Finance components: OT cost panel (estimated / planned / committed / actual, pending
 * settlement reason), settlement worklist (retry), period close (blockers), budget cockpit
 * (figures, drill-down, empty setup state) and the pure helpers behind them.
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import i18next from "i18next";
import { initReactI18next } from "react-i18next";
import { MemoryRouter } from "react-router-dom";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { AssetCostPanel } from "@/components/finance/AssetCostPanel";
import { BudgetCockpitView, cockpitCsv } from "@/components/finance/BudgetCockpitView";
import { BudgetPeriodsPanel, closeBlocker } from "@/components/finance/BudgetPeriodsPanel";
import { groupBudgetLines } from "@/components/finance/BudgetPlanningPanel";
import { SettlementWorklist } from "@/components/finance/SettlementWorklist";
import { variancePct } from "@/components/finance/VarianceReviewsPanel";
import { parseAmount } from "@/components/finance/WoCostEstimateDialog";
import { WoCostPanel, costVariance, isNegligibleVariance } from "@/components/finance/WoCostPanel";
import { forecastTone } from "@/components/finance/finance-tone";
import { catalogLabel, periodCalendarMonth } from "@/components/finance/use-finance-catalogs";
import { useFormatters } from "@/hooks/use-formatters";
import enCommon from "@/i18n/en/common.json";
import enBudget from "@/i18n/locale-data/en/budget.json";
import type {
  BudgetCockpit,
  BudgetPeriod,
  WoCostSettlement,
  WoCostView,
} from "@/services/finance-cost-service";
import { formatDecimalInput } from "@/utils/decimal";
import type { BudgetLine } from "@shared/ipc-types";
import { P } from "@shared/rbac/permissions.generated";

const svc = vi.hoisted(() => ({
  listFinanceCatalogs: vi.fn(),
  getWoCostView: vi.fn(),
  upsertWoCostEstimate: vi.fn(),
  listWoSettlements: vi.fn(),
  retryWoSettlement: vi.fn(),
  postLateWoCosts: vi.fn(),
  getLateWoCostSummary: vi.fn(),
  getBudgetCockpit: vi.fn(),
  getBudgetCockpitDrilldown: vi.fn(),
  listBudgetPeriods: vi.fn(),
  closeBudgetPeriod: vi.fn(),
  reopenBudgetPeriod: vi.fn(),
  listAssetCostHistory: vi.fn(),
}));
vi.mock("@/services/finance-cost-service", () => svc);

const toast = vi.hoisted(() => vi.fn());
vi.mock("@/store/app-toast-store", () => ({ pushAppToast: toast }));

const perms = vi.hoisted(() => ({ granted: new Set<string>() }));
vi.mock("@/hooks/use-permissions", () => ({
  usePermissions: () => ({
    can: (p: string) => perms.granted.has(p),
    canAny: (...p: string[]) => p.some((x) => perms.granted.has(x)),
    canAll: (...p: string[]) => p.every((x) => perms.granted.has(x)),
    permissions: [],
    isLoading: false,
    refresh: async () => undefined,
  }),
}));
vi.mock("@/hooks/use-step-up", () => ({
  useStepUp: () => ({
    withStepUp: <T,>(action: () => Promise<T>) => action(),
    StepUpDialogElement: null,
  }),
}));

function money(value: number, currency?: string): string {
  let out = "";
  function Probe() {
    out = useFormatters().formatCurrency(value, currency);
    return null;
  }
  render(<Probe />);
  return out;
}

function pct(value: number): string {
  let out = "";
  function Probe() {
    out = useFormatters().formatPercent(value);
    return null;
  }
  render(<Probe />);
  return out;
}

const settlement = (over: Partial<WoCostSettlement> = {}): WoCostSettlement => ({
  id: 5,
  entity_sync_id: "s-5",
  work_order_id: 42,
  work_order_code: "OT-0042",
  work_order_title: "Fuite garniture pompe",
  equipment_id: 1,
  equipment_code: "PMP-001",
  settlement_cycle: 0,
  status: "pending",
  pending_reason: "no_cost_center",
  cost_center_id: null,
  cost_center_code: null,
  cost_center_name: null,
  budget_version_id: null,
  budget_version_title: null,
  fiscal_year: 2026,
  period_month: null,
  currency_code: "DZD",
  labor_amount: 100,
  labor_overtime_amount: 0,
  parts_amount: 10,
  services_amount: 300,
  other_amount: 50,
  total_amount: 460,
  overtime_captured: false,
  unpriced_labor_hours: 0,
  unvalued_parts_qty: 0,
  closed_at: "2026-10-10T10:00:00Z",
  posted_at: null,
  reversed_at: null,
  reversal_reason: null,
  row_version: 1,
  duplicate_active: false,
  ...over,
});

const figures = (
  estimated: number | null,
  planned: number | null,
  committed: number,
  actual: number,
) => ({ estimated, planned, committed, actual });

const costView = (
  over: Partial<WoCostView["breakdown"]> = {},
  settlements: WoCostSettlement[] = [],
  view: Partial<Omit<WoCostView, "breakdown" | "settlements">> = {},
): WoCostView => ({
  breakdown: {
    work_order_id: 42,
    work_order_code: "OT-0042",
    status_code: "in_progress",
    equipment_id: 1,
    currency_code: "DZD",
    labor: figures(80, 100, 0, 100),
    parts: figures(20, null, 80, 10),
    services: figures(null, 300, 0, 300),
    other: figures(null, null, 0, 50),
    total: figures(100, 400, 80, 460),
    labor_overtime_amount: 0,
    overtime_captured: false,
    labor_hours: 2,
    unpriced_labor_hours: 1.5,
    unvalued_parts_qty: 0,
    planned_labor_gap: null,
    labor_lines: [
      {
        intervener_entry_id: 1,
        personnel_id: 3,
        person_name: "Karim Benali",
        skill_label: "Mécanicien",
        hours: 2,
        hourly_rate: 50,
        rate_source: "entry",
        is_overtime: false,
        amount: 100,
      },
    ],
    parts_lines: [],
    purchase_lines: [],
    estimate: null,
    cost_center: null,
    ...over,
  },
  settlements,
  late_cost_total: 0,
  labor_lines_hidden: false,
  labor_line_count: 0,
  ...view,
});

const catalogs = {
  cost_categories: [
    {
      code: "labor",
      label: "Main-d'œuvre",
      description: "Labour",
      is_active: true,
      is_system: true,
      sort_order: 1,
    },
    {
      code: "parts",
      label: "Pièces",
      description: "Parts",
      is_active: true,
      is_system: true,
      sort_order: 2,
    },
    {
      code: "services",
      label: "Sous-traitance et services",
      description: "Contractors and services",
      is_active: true,
      is_system: true,
      sort_order: 3,
    },
    {
      code: "other",
      label: "Autres coûts",
      description: "Other costs",
      is_active: true,
      is_system: true,
      sort_order: 4,
    },
  ],
  variance_reasons: [
    {
      code: "labor_overrun",
      label: "Dépassement d'heures",
      description: "Labour overrun",
      is_active: true,
      is_system: true,
      sort_order: 1,
    },
  ],
  fiscal_year_start_month: 1,
};

beforeAll(async () => {
  Element.prototype.scrollIntoView = vi.fn();
  if (!i18next.isInitialized) {
    await i18next.use(initReactI18next).init({
      lng: "en",
      fallbackLng: "en",
      ns: ["budget", "common"],
      defaultNS: "budget",
      resources: { en: { budget: enBudget, common: enCommon } },
      interpolation: { escapeValue: false },
    });
  } else {
    i18next.addResourceBundle("en", "budget", enBudget, true, true);
  }
});

beforeEach(() => {
  for (const fn of Object.values(svc)) fn.mockReset();
  svc.listFinanceCatalogs.mockResolvedValue(catalogs);
  perms.granted = new Set();
});

describe("finance helpers", () => {
  it("maps fiscal periods to calendar months from the start month", () => {
    expect(periodCalendarMonth(1, 1)).toBe(1);
    expect(periodCalendarMonth(1, 7)).toBe(7);
    expect(periodCalendarMonth(6, 7)).toBe(12);
    expect(periodCalendarMonth(7, 7)).toBe(1);
    expect(periodCalendarMonth(12, 7)).toBe(6);
  });

  it("labels catalog values in the interface language, never inventing one", () => {
    const value = catalogs.cost_categories[0] as (typeof catalogs.cost_categories)[number];
    expect(catalogLabel(value, "fr")).toBe("Main-d'œuvre");
    expect(catalogLabel(value, "en")).toBe("Labour");
    expect(catalogLabel({ ...value, description: null }, "en")).toBe("Main-d'œuvre");
  });

  it("measures the OT variance against the estimate, else the plan", () => {
    expect(costVariance(figures(80, 100, 0, 100))).toEqual({ base: "estimated", amount: 20 });
    expect(costVariance(figures(null, 300, 0, 250))).toEqual({ base: "planned", amount: -50 });
    expect(costVariance(figures(null, null, 0, 50))).toBeNull();
  });

  it("shows no gap before any cost is booked and treats a tiny gap as none", () => {
    expect(costVariance(figures(5000, null, 0, 0))).toBeNull();
    const tiny = figures(5000, null, 0, 5001.12);
    expect(costVariance(tiny)?.amount).toBeCloseTo(1.12);
    expect(isNegligibleVariance({ base: "estimated", amount: 1.12 }, tiny)).toBe(true);
    const real = figures(5000, null, 0, 6000);
    expect(isNegligibleVariance({ base: "estimated", amount: 1000 }, real)).toBe(false);
  });

  it("groups budget lines by cost centre with subtotals, whole year then months (L7-24)", () => {
    const line = (id: number, cc: number, name: string, month: number | null, amount: number) =>
      ({
        id,
        cost_center_id: cc,
        cost_center_code: `CC-${cc}`,
        cost_center_name: name,
        period_month: month,
        budget_bucket: "labor",
        planned_amount: amount,
      }) as BudgetLine;
    const groups = groupBudgetLines([
      line(1, 2, "Utilités", 3, 100),
      line(2, 1, "Atelier", 2, 50),
      line(3, 2, "Utilités", null, 400),
      line(4, 2, "Utilités", 1, 25),
    ]);
    expect(groups.map((g) => [g.name, g.lines.length, g.subtotal])).toEqual([
      ["Atelier", 1, 50],
      ["Utilités", 3, 525],
    ]);
    expect(groups[1]?.lines.map((l) => l.period_month)).toEqual([null, 1, 3]);
  });

  it("parses typed amounts with comma or dot and refuses negatives", () => {
    expect(parseAmount("1 250,50")).toBe(1250.5);
    expect(parseAmount("")).toBe(0);
    expect(parseAmount("-3")).toBeNull();
    expect(parseAmount("abc")).toBeNull();
  });

  it("colours a forecast by its budget", () => {
    expect(forecastTone(1000, 1100)).toBe("danger");
    expect(forecastTone(1000, 950)).toBe("warning");
    expect(forecastTone(1000, 500)).toBeUndefined();
    expect(forecastTone(0, 10)).toBe("attention");
  });

  it("states the variance as a signed share of budget", () => {
    expect(variancePct({ variance: -200, budget: 1000 })).toBe(-20);
    expect(variancePct({ variance: -200, budget: 0 })).toBe(0);
  });

  it("blocks closing a running month or one with pending OTs", () => {
    const p = (over: Partial<BudgetPeriod>): BudgetPeriod => ({
      fiscal_year: 2026,
      period_month: 9,
      status: "open",
      closed_at: null,
      closed_by_name: null,
      reopened_at: null,
      notes: null,
      actual_amount: 0,
      pending_settlements: 0,
      is_future: false,
      calendar_year: 2026,
      calendar_month: 9,
      row_version: null,
      ...over,
    });
    expect(closeBlocker(p({}))).toBeNull();
    expect(closeBlocker(p({ is_future: true }))).toBe("future");
    expect(closeBlocker(p({ pending_settlements: 2 }))).toBe("pending");
    expect(closeBlocker(p({ status: "closed" }))).toBe("closed");
  });
});

describe("WoCostPanel", () => {
  it("shows estimated, planned, committed and actual by category with the notices", async () => {
    perms.granted = new Set([P.OT_EDIT]);
    svc.getWoCostView.mockResolvedValue(costView());
    render(
      <MemoryRouter>
        <WoCostPanel woId={42} status="in_progress" rowVersion={3} />
      </MemoryRouter>,
    );
    expect(await screen.findByText("Costs")).toBeInTheDocument();
    expect(svc.getWoCostView).toHaveBeenCalledWith(42);
    // Closed: one line that already says what needs attention.
    expect(screen.getByText("No cost centre")).toBeInTheDocument();
    expect(screen.getByText("1 other warning")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Estimate/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Details" }));
    const text = document.body.textContent ?? "";
    expect(text).toContain(money(460, "DZD"));
    expect(text).toContain(money(80, "DZD"));
    expect(text).toContain("h recorded without an hourly rate");
    expect(text).toContain("Without a cost centre the settlement will stay pending");
    expect(text).toContain("Overtime is not yet distinguished");
    expect(screen.getByRole("button", { name: /Estimate/ })).toBeInTheDocument();
  });

  it("names a double settlement on the closed line", async () => {
    svc.getWoCostView.mockResolvedValue(
      costView({ status_code: "closed" }, [settlement({ duplicate_active: true })]),
    );
    render(
      <MemoryRouter>
        <WoCostPanel woId={42} status="closed" rowVersion={3} />
      </MemoryRouter>,
    );
    expect(await screen.findByText("Duplicate settlement: to be checked")).toBeInTheDocument();
  });

  it("reads the cost again after a plan or an assignment is saved, the status unchanged", async () => {
    svc.getWoCostView.mockClear();
    svc.getWoCostView.mockResolvedValue(costView());
    const panel = (rowVersion: number) => (
      <MemoryRouter>
        <WoCostPanel woId={42} status="planning" rowVersion={rowVersion} />
      </MemoryRouter>
    );
    const { rerender } = render(panel(3));
    await screen.findByText("Costs");
    rerender(panel(3));
    expect(svc.getWoCostView).toHaveBeenCalledTimes(1);
    rerender(panel(4));
    await waitFor(() => expect(svc.getWoCostView).toHaveBeenCalledTimes(2));
  });

  it("explains a pending settlement and hides the estimate on a closed OT", async () => {
    perms.granted = new Set([P.OT_EDIT]);
    svc.getWoCostView.mockResolvedValue(
      costView({ status_code: "closed", unpriced_labor_hours: 0 }, [settlement()]),
    );
    render(
      <MemoryRouter>
        <WoCostPanel woId={42} status="closed" rowVersion={3} />
      </MemoryRouter>,
    );
    expect(await screen.findByText("Settlement pending")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Details" }));
    expect(document.body.textContent).toContain("Set the cost centre on the asset");
    expect(screen.queryByRole("button", { name: /Estimate/ })).not.toBeInTheDocument();
  });

  it("adds late costs to a posted settlement and withholds per-person lines", async () => {
    svc.getWoCostView.mockResolvedValue(
      costView(
        { status_code: "closed", unpriced_labor_hours: 0, labor_lines: [] },
        [
          settlement({
            status: "posted",
            pending_reason: null,
            cost_center_code: "CC-1",
            period_month: 10,
            posted_at: "2026-10-10T10:00:00Z",
            duplicate_active: true,
          }),
        ],
        { late_cost_total: 75, labor_lines_hidden: true, labor_line_count: 2 },
      ),
    );
    render(
      <MemoryRouter>
        <WoCostPanel woId={42} status="closed" rowVersion={3} />
      </MemoryRouter>,
    );
    expect(await screen.findByText("Settled")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Details" }));
    const text = document.body.textContent ?? "";
    expect(text).toContain(
      `Costs that arrived after the close, settled on top: ${money(75, "DZD")}`,
    );
    expect(text).toContain("more than one active settlement");
    // The entries are counted even when the lines themselves are withheld.
    fireEvent.click(screen.getByRole("button", { name: /Details \(2 / }));
    expect(document.body.textContent).toContain("reserved for Finance");
  });
});

describe("AssetCostPanel", () => {
  it("states the cost per production line with a total row and flags an asset past its value", async () => {
    svc.listAssetCostHistory.mockResolvedValue({
      currency_code: "DZD",
      fleet_replacement_value: 1000,
      fleet_cost_12m: 300,
      fleet_cost_to_rav_pct: 30,
      assets_without_rav: 0,
      rows: [
        {
          equipment_id: 1,
          equipment_code: "PMP-001",
          equipment_name: "Pompe",
          cost_center_code: "LINE-A",
          replacement_value: 1000,
          lifetime_cost: 1200,
          lifetime_labor: 200,
          lifetime_parts: 500,
          lifetime_services: 500,
          cost_12m: 300,
          closed_work_orders: 4,
          corrective_work_orders: 2,
          corrective_cost: 800,
          preventive_cost: 300,
          avg_corrective_cost: 400,
          avg_preventive_cost: 150,
          cost_12m_to_rav_pct: 30,
          lifetime_to_rav_pct: 120,
          last_closed_at: "2026-09-01T10:00:00Z",
          by_year: [{ year: 2026, amount: 300 }],
        },
      ],
    });
    render(
      <MemoryRouter>
        <AssetCostPanel />
      </MemoryRouter>,
    );
    expect(await screen.findByText("Repair or replace?")).toBeInTheDocument();
    // The per-line table: the line, then a closing total row with the same figures.
    const line = screen.getByText("LINE-A").closest("tr");
    expect(line).not.toBeNull();
    const total = screen.getByText("Total").closest("tr");
    expect(total?.querySelectorAll("td")).toHaveLength(6);
    expect(total?.querySelectorAll("td")[1]?.textContent).toBe(money(1200, "DZD"));
    expect(line?.querySelectorAll("td")[1]?.className).toContain("text-end");
  });
});

describe("SettlementWorklist", () => {
  it("lists pending settlements with the fix and retries them", async () => {
    perms.granted = new Set([P.FIN_POST]);
    svc.listWoSettlements.mockResolvedValue([settlement()]);
    svc.retryWoSettlement.mockResolvedValue(
      settlement({
        status: "posted",
        pending_reason: null,
        cost_center_code: "CC-1",
        period_month: 10,
      }),
    );
    const onChanged = vi.fn();
    render(
      <MemoryRouter>
        <SettlementWorklist fiscalYear={2026} onChanged={onChanged} />
      </MemoryRouter>,
    );
    // The table redraws once the reference catalogs arrive: wait for the row, then re-query.
    await screen.findByText("No cost centre for this work order.");
    expect(svc.listWoSettlements).toHaveBeenCalledWith({
      fiscal_year: 2026,
      status: "pending",
      limit: 1000,
    });
    fireEvent.click(screen.getByRole("button", { name: "Settle" }));
    await waitFor(() => expect(svc.retryWoSettlement).toHaveBeenCalledWith(5));
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
  });

  it("keeps the intro to one sentence and folds the settlement rules (L7-24)", async () => {
    svc.listWoSettlements.mockResolvedValue([]);
    render(
      <MemoryRouter>
        <SettlementWorklist fiscalYear={2026} />
      </MemoryRouter>,
    );
    expect(await screen.findByText(enBudget.settlements.intro)).toBeInTheDocument();
    const how = screen.getByTestId("settlement-how");
    expect(how).not.toHaveAttribute("open");
    expect(how).toHaveTextContent(enBudget.settlements.howTitle);
    expect(how.querySelectorAll("li")).toHaveLength(4);
  });

  it("offers no retry without the posting right", async () => {
    svc.listWoSettlements.mockResolvedValue([settlement()]);
    render(
      <MemoryRouter>
        <SettlementWorklist fiscalYear={2026} />
      </MemoryRouter>,
    );
    await screen.findByText("No cost centre for this work order.");
    expect(screen.queryByRole("button", { name: "Settle" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Settle late costs" })).not.toBeInTheDocument();
  });

  it("flags a duplicate settlement and books late costs on demand", async () => {
    perms.granted = new Set([P.FIN_POST]);
    svc.listWoSettlements.mockResolvedValue([settlement({ duplicate_active: true })]);
    svc.postLateWoCosts.mockResolvedValue({
      work_orders_booked: 2,
      work_orders_refreshed: 0,
      not_booked: null,
    });
    const onChanged = vi.fn();
    render(
      <MemoryRouter>
        <SettlementWorklist fiscalYear={2026} onChanged={onChanged} />
      </MemoryRouter>,
    );
    await screen.findByText("More than one active settlement for this work order: to be checked.");
    fireEvent.click(screen.getByRole("button", { name: "Settle late costs" }));
    await waitFor(() => expect(svc.postLateWoCosts).toHaveBeenCalled());
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
  });

  it("tells the totals brought up to date apart from what was booked", async () => {
    perms.granted = new Set([P.FIN_POST]);
    svc.listWoSettlements.mockResolvedValue([settlement()]);
    svc.postLateWoCosts.mockResolvedValue({
      work_orders_booked: 0,
      work_orders_refreshed: 3,
      not_booked: null,
    });
    const onChanged = vi.fn();
    render(
      <MemoryRouter>
        <SettlementWorklist fiscalYear={2026} onChanged={onChanged} />
      </MemoryRouter>,
    );
    await screen.findByText("No cost centre for this work order.");
    fireEvent.click(screen.getByRole("button", { name: "Settle late costs" }));
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
    expect(toast).toHaveBeenLastCalledWith({
      title: "No late cost to settle.",
      description:
        "3 work orders with a pending settlement: totals updated, nothing settled. Reports show the new totals.",
      variant: "success",
    });
  });

  it.each([
    [
      "no_budget_version",
      "3 work orders are waiting: the 2027 budget is not approved.",
      'Create the 2027 budget if there is none, have it approved (Budget tab), then run "Settle late costs" again.',
    ],
    [
      "currency_mismatch",
      "3 work orders are waiting: the 2027 budget is not in the company currency.",
      'Budget tab: create the 2027 budget in the company currency with "New version", using the same scenario as the current one, have it approved, then run "Settle late costs" again.',
    ],
    [
      "period_closed",
      "3 work orders are waiting: the 2027 budget has no open month left.",
      'Reopen the current month (Period close tab), then run "Settle late costs" again.',
    ],
  ])("says why late costs still wait and what to do: %s", async (reason, title, fix) => {
    perms.granted = new Set([P.FIN_POST]);
    svc.listWoSettlements.mockResolvedValue([settlement()]);
    svc.postLateWoCosts.mockResolvedValue({
      work_orders_booked: 0,
      work_orders_refreshed: 1,
      not_booked: { work_orders: 3, reason, fiscal_year: 2027 },
    });
    render(
      <MemoryRouter>
        <SettlementWorklist fiscalYear={2026} />
      </MemoryRouter>,
    );
    await screen.findByText("No cost centre for this work order.");
    fireEvent.click(screen.getByRole("button", { name: "Settle late costs" }));
    await waitFor(() =>
      expect(toast).toHaveBeenLastCalledWith(
        expect.objectContaining({
          title,
          description: `${fix} 1 work order with a pending settlement: total updated, nothing settled. Reports show the new total.`,
          variant: "default",
          persistent: true,
        }),
      ),
    );
  });

  it("shows how many settled work orders have costs waiting for the catch-up", async () => {
    perms.granted = new Set([P.FIN_POST]);
    svc.listWoSettlements.mockResolvedValue([settlement()]);
    svc.getLateWoCostSummary.mockResolvedValue({
      work_orders_to_book: 3,
      work_orders_waiting_for_sync: 2,
      untied_waiting_documents: 0,
    });
    render(
      <MemoryRouter>
        <SettlementWorklist fiscalYear={2026} />
      </MemoryRouter>,
    );
    expect(await screen.findByTestId("settlement-late-waiting")).toHaveTextContent(
      "3 settled work orders have costs waiting to be settled.",
    );
    expect(screen.getByTestId("settlement-late-held")).toHaveTextContent(
      "2 work orders are still waiting for documents received from another PC",
    );
  });

  it("shows nothing waiting when every settled cost is booked", async () => {
    svc.listWoSettlements.mockResolvedValue([settlement()]);
    svc.getLateWoCostSummary.mockResolvedValue({
      work_orders_to_book: 0,
      work_orders_waiting_for_sync: 0,
      untied_waiting_documents: 0,
    });
    render(
      <MemoryRouter>
        <SettlementWorklist fiscalYear={2026} />
      </MemoryRouter>,
    );
    await screen.findByText("No cost centre for this work order.");
    await waitFor(() => expect(svc.getLateWoCostSummary).toHaveBeenCalled());
    expect(screen.queryByTestId("settlement-late-waiting")).not.toBeInTheDocument();
    expect(screen.queryByTestId("settlement-late-held")).not.toBeInTheDocument();
    expect(screen.queryByTestId("settlement-late-blocked")).not.toBeInTheDocument();
  });

  it("says the catch-up waits for the sync instead of a count it would refuse", async () => {
    perms.granted = new Set([P.FIN_POST]);
    svc.listWoSettlements.mockResolvedValue([settlement()]);
    svc.getLateWoCostSummary.mockResolvedValue({
      work_orders_to_book: 3,
      work_orders_waiting_for_sync: 0,
      untied_waiting_documents: 2,
    });
    render(
      <MemoryRouter>
        <SettlementWorklist fiscalYear={2026} />
      </MemoryRouter>,
    );
    expect(await screen.findByTestId("settlement-late-blocked")).toHaveTextContent(
      "2 received documents are waiting for another record that ties them to a work order",
    );
    expect(screen.queryByTestId("settlement-late-waiting")).not.toBeInTheDocument();
  });
});

describe("BudgetPeriodsPanel", () => {
  it("offers no close with the posting right alone", async () => {
    perms.granted = new Set([P.FIN_POST, P.FIN_VIEW]);
    svc.listBudgetPeriods.mockResolvedValue([
      {
        fiscal_year: 2025,
        period_month: 1,
        status: "open",
        closed_at: null,
        closed_by_name: null,
        reopened_at: null,
        notes: null,
        actual_amount: 0,
        pending_settlements: 0,
        is_future: false,
        calendar_year: 2025,
        calendar_month: 1,
        row_version: null,
      },
    ]);
    render(<BudgetPeriodsPanel fiscalYear={2025} currency="DZD" />);
    await screen.findByText("January 2025");
    expect(screen.queryByRole("button", { name: "Close the month" })).not.toBeInTheDocument();
  });

  it("lists the months in one table row each, the close note on the same line as who closed", async () => {
    perms.granted = new Set([P.FIN_VIEW]);
    svc.listBudgetPeriods.mockResolvedValue([
      {
        fiscal_year: 2025,
        period_month: 1,
        status: "closed",
        closed_at: "2025-02-03T10:00:00Z",
        closed_by_name: "Nadia B.",
        reopened_at: null,
        notes: "All OTs\nsettled",
        actual_amount: 1200,
        pending_settlements: 0,
        is_future: false,
        calendar_year: 2025,
        calendar_month: 1,
        row_version: 1,
      },
    ]);
    render(<BudgetPeriodsPanel fiscalYear={2025} currency="DZD" />);
    const month = await screen.findByText("January 2025");
    const cells = month.closest("tr")?.querySelectorAll("td") ?? [];
    expect(cells).toHaveLength(6);
    expect(cells[2]?.textContent).toBe(money(1200, "DZD"));
    expect(cells[2]?.className).toContain("text-end");
    const closedBy = cells[4]?.querySelector("[title]");
    expect(closedBy?.getAttribute("title")).toContain("Nadia B.");
    expect(closedBy?.getAttribute("title")).toContain("All OTs settled");
  });

  it("closes an ended month and keeps a month with pending OTs locked", async () => {
    perms.granted = new Set([P.FIN_APPROVE]);
    const months: BudgetPeriod[] = Array.from({ length: 12 }, (_, i) => ({
      fiscal_year: 2025,
      period_month: i + 1,
      status: "open",
      closed_at: null,
      closed_by_name: null,
      reopened_at: null,
      notes: null,
      actual_amount: 0,
      pending_settlements: i === 1 ? 1 : 0,
      is_future: false,
      calendar_year: 2025,
      calendar_month: i + 1,
      row_version: null,
    }));
    svc.listBudgetPeriods.mockResolvedValue(months);
    svc.closeBudgetPeriod.mockResolvedValue(months);
    render(<BudgetPeriodsPanel fiscalYear={2025} currency="DZD" />);
    const buttons = await screen.findAllByRole("button", { name: "Close the month" });
    expect(buttons).toHaveLength(12);
    // L7-13: the twelve ended months still open are announced above the table.
    expect(screen.getByRole("status").textContent).toContain(
      "12 months have ended and are still open",
    );
    expect(buttons[1]).toBeDisabled();
    fireEvent.click(buttons[0] as HTMLElement);
    const dialog = await screen.findByRole("dialog");
    const confirm = Array.from(dialog.querySelectorAll("button")).find(
      (b) => b.textContent === "Close the month",
    );
    fireEvent.click(confirm as HTMLElement);
    await waitFor(() =>
      expect(svc.closeBudgetPeriod).toHaveBeenCalledWith({
        fiscal_year: 2025,
        period_month: 1,
        notes: null,
      }),
    );
  });
});

const cockpit = (over: Partial<BudgetCockpit> = {}): BudgetCockpit => ({
  fiscal_year: 2026,
  version: {
    id: 7,
    title: "Budget 2026",
    status: "approved",
    scenario_type: "approved",
    version_no: 1,
    currency_code: "DZD",
  },
  currency_code: "DZD",
  as_of_month: 10,
  fiscal_start_month: 1,
  totals: { budget: 4200, committed: 80, actual: 460, forecast: 1500, variance: 2700 },
  rows: [
    {
      cost_center_id: 3,
      cost_center_code: "CC-MNT-PMP",
      cost_center_name: "Maintenance pompes",
      bucket: "services",
      budget: 200,
      committed: 0,
      actual: 300,
      forecast: 300,
      variance: -100,
      consumed_pct: 150,
      open_reviews: 0,
      latest_driver_code: null,
    },
  ],
  months: Array.from({ length: 12 }, (_, i) => ({
    period_month: i + 1,
    calendar_month: i + 1,
    budget: 350,
    actual: i === 9 ? 460 : 0,
    cumulative_budget: 350 * (i + 1),
    cumulative_actual: i >= 9 ? 460 : 0,
  })),
  pending_settlements: 1,
  pending_settlement_amount: 120,
  unassigned_commitments: 0,
  setup: { cost_centers: 1, versions_for_year: 1, budget_lines: 3 },
  ...over,
});

describe("BudgetCockpitView", () => {
  it("shows the year figures, the pending warning and drills into a line", async () => {
    perms.granted = new Set([P.FIN_BUDGET]);
    svc.getBudgetCockpit.mockResolvedValue(cockpit());
    svc.getBudgetCockpitDrilldown.mockResolvedValue({
      actuals: [
        {
          actual_id: 1,
          period_month: 10,
          bucket: "services",
          amount: 300,
          posting_status: "posted",
          source_type: "wo_settlement",
          source_id: "s:services",
          rate_card_lane: null,
          work_order_id: 42,
          work_order_code: "OT-0042",
          work_order_title: "Fuite garniture",
          equipment_code: "PMP-001",
          event_at: "2026-10-10T10:00:00Z",
          is_reversal: false,
          row_version: 1,
        },
      ],
      commitments: [],
      actuals_total: 1,
      actuals_amount: 300,
      limit: 200,
      offset: 0,
    });
    const onNavigate = vi.fn();
    const onAnalyse = vi.fn();
    render(
      <MemoryRouter>
        <BudgetCockpitView
          fiscalYear={2026}
          budgetVersionId={7}
          onNavigate={onNavigate}
          onAnalyseVariance={onAnalyse}
        />
      </MemoryRouter>,
    );
    await screen.findByText("CC-MNT-PMP");
    expect(document.body.textContent).toContain(money(4200, "DZD"));
    // L7-14: consumption against the budget of the months already started (460 / 3 500), the
    // annual share beside it, and the cumulative sentence naming both budgets.
    expect(document.body.textContent).toContain(pct((460 / 3500) * 100));
    expect(document.body.textContent).toContain(
      `Actual / budget from January to October; ${pct((460 / 4200) * 100)} of the annual budget`,
    );
    expect(document.body.textContent).toContain(`${pct((1500 / 4200) * 100)} of the annual budget`);
    expect(document.body.textContent).toContain(
      `From January to October: actual ${money(460, "DZD")} against a budget of ${money(3500, "DZD")} for these months (annual budget ${money(4200, "DZD")}).`,
    );
    expect(screen.getByText("Budget and actual by month (DZD)")).toBeInTheDocument();
    expect(screen.getByTestId("burn-axis").children).toHaveLength(3);
    expect(document.body.textContent).toContain("1 closed work order is waiting for settlement");
    fireEvent.click(screen.getByRole("button", { name: "Show pending settlements" }));
    expect(onNavigate).toHaveBeenCalledWith("settlements");
    fireEvent.click(screen.getByRole("button", { name: "Analyse variance" }));
    expect(onAnalyse).toHaveBeenCalled();
    fireEvent.click(screen.getByText("CC-MNT-PMP"));
    await waitFor(() =>
      expect(svc.getBudgetCockpitDrilldown).toHaveBeenCalledWith({
        fiscal_year: 2026,
        budget_version_id: 7,
        cost_center_id: 3,
        bucket: "services",
        limit: 200,
        offset: 0,
      }),
    );
    expect(await screen.findByText("1 actual entry")).toBeInTheDocument();
  });

  it(
    "pages the drill-down's lines from the server and states the total of every line",
    {
      timeout: 20_000,
    },
    async () => {
      perms.granted = new Set([P.FIN_BUDGET]);
      svc.getBudgetCockpit.mockResolvedValue(cockpit());
      const line = (id: number) => ({
        actual_id: id,
        period_month: 10,
        bucket: "services",
        amount: 10,
        posting_status: "posted",
        source_type: "manual",
        source_id: `m:${id}`,
        rate_card_lane: null,
        work_order_id: null,
        work_order_code: null,
        work_order_title: null,
        equipment_code: null,
        event_at: "2026-10-10T10:00:00Z",
        is_reversal: false,
        row_version: 1,
      });
      svc.getBudgetCockpitDrilldown.mockReset();
      svc.getBudgetCockpitDrilldown
        .mockResolvedValueOnce({
          actuals: Array.from({ length: 200 }, (_, i) => line(i + 1)),
          commitments: [],
          actuals_total: 250,
          actuals_amount: 2500,
          limit: 200,
          offset: 0,
        })
        .mockResolvedValueOnce({
          actuals: Array.from({ length: 50 }, (_, i) => line(i + 201)),
          commitments: [],
          actuals_total: 250,
          actuals_amount: 2500,
          limit: 200,
          offset: 200,
        });
      render(
        <MemoryRouter>
          <BudgetCockpitView
            fiscalYear={2026}
            budgetVersionId={7}
            onNavigate={vi.fn()}
            onAnalyseVariance={vi.fn()}
          />
        </MemoryRouter>,
      );
      // One click, on the row as it first appears: the row is not re-mounted when the
      // catalogues load, so the click is not lost.
      fireEvent.click(await screen.findByText("CC-MNT-PMP"));
      await waitFor(() => expect(svc.getBudgetCockpitDrilldown).toHaveBeenCalledTimes(1));
      // The category label follows the catalogue once loaded (not the raw code).
      expect(screen.getAllByText("Contractors and services").length).toBeGreaterThan(0);
      // 200 table rows take a moment to render under the full suite.
      expect(
        await screen.findByText("250 actual entries", undefined, { timeout: 8000 }),
      ).toBeInTheDocument();
      expect(screen.getByTestId("drill-actuals-total").textContent).toContain(money(2500, "DZD"));
      fireEvent.click(screen.getByRole("button", { name: enCommon.ds.state.loadMore }));
      await waitFor(() =>
        expect(svc.getBudgetCockpitDrilldown).toHaveBeenLastCalledWith(
          expect.objectContaining({ limit: 200, offset: 200 }),
        ),
      );
      await waitFor(() =>
        expect(screen.queryByRole("button", { name: enCommon.ds.state.loadMore })).toBeNull(),
      );
    },
  );

  it("sorts the category column by its name once the catalogue arrives after the rows", async () => {
    perms.granted = new Set([P.FIN_BUDGET]);
    const base = cockpit().rows[0] as BudgetCockpit["rows"][number];
    svc.getBudgetCockpit.mockResolvedValue(
      cockpit({
        rows: [
          { ...base, cost_center_id: 1, cost_center_code: "CC-A", bucket: "labor" },
          { ...base, cost_center_id: 2, cost_center_code: "CC-B", bucket: "services" },
        ],
      }),
    );
    // The catalogue answers only after the cockpit rows are on screen.
    let answerCatalogue!: (value: typeof catalogs) => void;
    svc.listFinanceCatalogs.mockReturnValue(
      new Promise<typeof catalogs>((resolve) => {
        answerCatalogue = resolve;
      }),
    );
    render(
      <MemoryRouter>
        <BudgetCockpitView
          fiscalYear={2026}
          budgetVersionId={7}
          onNavigate={vi.fn()}
          onAnalyseVariance={vi.fn()}
        />
      </MemoryRouter>,
    );
    await screen.findByText("CC-A");
    const firstColumn = () =>
      screen
        .getAllByRole("row")
        .slice(1)
        .map((r) => r.querySelector("td")?.textContent ?? "");
    // Sorted while the names are not known yet: the codes order "labor" before "services".
    fireEvent.click(screen.getByRole("columnheader", { name: /^Category/ }));
    await waitFor(() => expect(firstColumn()[0]).toContain("CC-A"));

    answerCatalogue(catalogs);
    await screen.findByText("Contractors and services");
    // Once the names are known the sort follows them: "Contractors and services" (services)
    // before "Labour" (labor).
    await waitFor(() => expect(firstColumn()[0]).toContain("CC-B"));
    expect(firstColumn()[1]).toContain("CC-A");
  });

  it("explains what to set up when there is no cost centre", async () => {
    perms.granted = new Set([P.FIN_BUDGET]);
    svc.getBudgetCockpit.mockResolvedValue(
      cockpit({ setup: { cost_centers: 0, versions_for_year: 0, budget_lines: 0 }, rows: [] }),
    );
    const onNavigate = vi.fn();
    render(
      <MemoryRouter>
        <BudgetCockpitView
          fiscalYear={2026}
          budgetVersionId={null}
          onNavigate={onNavigate}
          onAnalyseVariance={vi.fn()}
        />
      </MemoryRouter>,
    );
    expect(await screen.findByText("No cost centre")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Open the budget" }));
    expect(onNavigate).toHaveBeenCalledWith("planning");
  });

  it("exports the rows as semicolon CSV", () => {
    const csv = cockpitCsv(
      cockpit(),
      ["cc", "name", "cat", "b", "c", "a", "f", "v"],
      (b) => b.toUpperCase(),
      (n) => formatDecimalInput(n, "fr", { decimals: 2, fixed: true }),
    );
    expect(csv.split("\n")[1]).toBe(
      "CC-MNT-PMP;Maintenance pompes;SERVICES;200,00;0,00;300,00;300,00;-100,00",
    );
  });
});
