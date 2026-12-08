import { fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";

import { SmrpIndicatorsSection, pointsTrend } from "@/components/analytics/SmrpIndicatorsSection";
import type { SmrpKpis } from "@/services/analytics-dashboard-service";
import { SMRP_KPI_KEYS, SMRP_KPI_REGISTRY_BY_KEY } from "@shared/overview-kpi-registry";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) => {
      if (!opts) return key;
      const vals = Object.entries(opts)
        .filter(([k]) => k !== "defaultValue")
        .map(([k, v]) => `${k}=${String(v)}`);
      return vals.length ? `${key}[${vals.join(",")}]` : key;
    },
    i18n: { language: "en" },
  }),
}));

const ratio = (n: number, d: number, pct: number | null) => ({
  numerator: n,
  denominator: d,
  value_pct: pct,
});

const SMRP: SmrpKpis = {
  from: "2026-09-14T12:00:00Z",
  to: "2026-10-14T12:00:00Z",
  days: 30,
  schedule_compliance: { current: ratio(4, 9, 44.4), previous: ratio(6, 10, 60) },
  work_mix: {
    basis: "hours",
    planned: { current: ratio(5, 12, 41.7), previous: ratio(3, 3, 100) },
    reactive: { current: ratio(7, 12, 58.3), previous: ratio(0, 3, 0) },
    emergency: { current: ratio(2, 12, 16.7), previous: ratio(0, 3, 0) },
    work_orders: 4,
  },
  pm_compliance: { current: ratio(1, 3, 33.3), previous: ratio(0, 0, null) },
  pm_breakdown: {
    by_site: [
      { id: 2, label: "Sétif", due_count: 2, on_time_count: 1, compliance_pct: 50 },
      { id: null, label: null, due_count: 1, on_time_count: 0, compliance_pct: 0 },
    ],
    by_team: [{ id: 7, label: "Mécanique", due_count: 3, on_time_count: 1, compliance_pct: 33.3 }],
  },
  backlog: {
    backlog_hours: 20,
    previous_backlog_hours: 0,
    ready_backlog_hours: 6,
    open_work_orders: 4,
    open_work_orders_rule: "open_work_to_do",
    work_orders_without_estimate: 1,
    without_estimate_list: [{ id: 7, code: "OT-0007", title: "Fuite vanne" }],
    by_team: [
      { team_name: "Équipe mécanique", backlog_hours: 14, work_orders: 3, without_estimate: 0 },
      { team_name: null, backlog_hours: 6, work_orders: 1, without_estimate: 1 },
    ],
    weekly_capacity_hours: 64,
    people_counted: 2,
    people_without_schedule: 1,
    weeks: 0.3125,
    previous_weeks: 0,
    ready_weeks: 0.09375,
  },
  cost_to_rav: {
    period_cost: 0,
    annualized_cost: 0,
    replacement_value_total: 0,
    assets_with_value: 0,
    assets_total: 12,
    value_pct: null,
    previous_value_pct: null,
  },
};

/** Opens the "?" help of a tile or of the section (its content renders in a popover). */
function openHelp(label: string) {
  fireEvent.click(screen.getByRole("button", { name: `ds.help.open[label=${label}]` }));
}

function renderSection(smrp: SmrpKpis | null = SMRP) {
  return render(
    <MemoryRouter>
      <SmrpIndicatorsSection smrp={smrp} />
    </MemoryRouter>,
  );
}

describe("pointsTrend thresholds", () => {
  it("reads a small move stable under the band it is given but shows it when the indicator has a finer threshold", () => {
    expect(pointsTrend(1.23, 1.2, "up-bad", 0.5)).toEqual({ points: 0, tone: null });
    expect(pointsTrend(1.23, 1.2, "up-bad", 0.01)).toMatchObject({ tone: "danger" });
  });
});

describe("the stable band comes from the KPI registry", () => {
  const ravWith = (previous: number, current: number): SmrpKpis => ({
    ...SMRP,
    cost_to_rav: {
      ...(SMRP.cost_to_rav as NonNullable<SmrpKpis["cost_to_rav"]>),
      value_pct: current,
      previous_value_pct: previous,
    },
  });
  const ravTile = () => within(screen.getByTestId("smrp-rav"));

  it("reads the cost-to-RAV band (0.05 pt) from the registry entry", () => {
    expect(SMRP_KPI_REGISTRY_BY_KEY.get(SMRP_KPI_KEYS.COST_TO_RAV)?.stableBelow).toBe(0.05);
    renderSection(ravWith(1, 1.03));
    expect(ravTile().getByText("smrp.trendStable")).toBeInTheDocument();
  });

  it("follows the registry value, not a copy in the screen", () => {
    const entry = SMRP_KPI_REGISTRY_BY_KEY.get(SMRP_KPI_KEYS.COST_TO_RAV);
    if (!entry) throw new Error("cost-to-RAV entry missing from the registry");
    const original = entry.stableBelow;
    try {
      entry.stableBelow = 0.01;
      const first = renderSection(ravWith(1, 1.03));
      expect(ravTile().queryByText("smrp.trendStable")).not.toBeInTheDocument();
      expect(ravTile().getByText(/smrp\.trendPoints/)).toBeInTheDocument();
      first.unmount();
      entry.stableBelow = 5;
      renderSection(ravWith(1, 3));
      expect(ravTile().getByText("smrp.trendStable")).toBeInTheDocument();
    } finally {
      entry.stableBelow = original;
    }
  });
});

describe("pointsTrend", () => {
  it("compares percentages in points and colours by direction", () => {
    expect(pointsTrend(44.4, 60, "up-good", 0.5)).toMatchObject({ tone: "danger" });
    expect(pointsTrend(58.3, 0, "up-bad", 0.5)).toMatchObject({ tone: "danger" });
    expect(pointsTrend(41.7, 100, "up-bad", 0.5)).toMatchObject({ tone: "success" });
    expect(pointsTrend(50.2, 50, "up-good", 0.5)).toEqual({ points: 0, tone: null });
    expect(pointsTrend(33.3, null, "up-good", 0.5)).toBeNull();
  });
});

describe("SmrpIndicatorsSection", () => {
  it("shows each indicator with its figures and no trend without a previous value", () => {
    renderSection();
    expect(screen.getByText("smrp.title")).toBeInTheDocument();
    const pm = screen.getByTestId("smrp-pm");
    expect(within(pm).getByText(/smrp\.pm\.detail/)).toBeInTheDocument();
    expect(within(pm).queryByText(/smrp\.trend/)).not.toBeInTheDocument();
    const schedule = screen.getByTestId("smrp-schedule");
    expect(within(schedule).getByText(/smrp\.trendPoints/)).toBeInTheDocument();
    // The backlog's help states the capacity it used and the people left out.
    expect(
      within(screen.getByTestId("smrp-backlog")).getByText(/smrp\.backlog\.weeksUnit/),
    ).toBeInTheDocument();
    openHelp("smrp.backlog.title");
    expect(screen.getByText(/smrp\.backlog\.capacity/)).toBeInTheDocument();
    expect(screen.getByText(/smrp\.backlog\.withoutSchedule/)).toBeInTheDocument();
    // L1-21: the OT without estimate are named and the backlog is split by team.
    expect(screen.getByTestId("smrp-backlog-unestimated")).toHaveTextContent("OT-0007 Fuite vanne");
    expect(screen.getByTestId("smrp-backlog-by-team")).toHaveTextContent("smrp.backlog.byTeam");
  });

  it("says a replacement value is needed instead of inventing a ratio", () => {
    renderSection();
    const rav = screen.getByTestId("smrp-rav");
    expect(within(rav).getByText("smrp.rav.valuedShort[valued=0,total=12]")).toBeInTheDocument();
    expect(within(rav).getByRole("button", { name: /smrp\.rav\.openAssets/ })).toBeInTheDocument();
    // The full reason and the full name are in the help.
    openHelp("smrp.rav.title");
    expect(screen.getByText("smrp.rav.needsValue[valued=0,total=12]")).toBeInTheDocument();
  });

  it("lists wrench time as not measured, in the section's help", () => {
    renderSection();
    openHelp("smrp.title");
    expect(screen.getByText("smrp.wrenchTime")).toBeInTheDocument();
  });

  it("opens the definition (formula, period, unit) of an indicator", () => {
    renderSection();
    openHelp("smrp.schedule.title");
    expect(screen.getByText("smrp.schedule.formula")).toBeInTheDocument();
    expect(screen.getByText("smrp.unitPercent")).toBeInTheDocument();
    // The "stable" band, from the registry, is part of the definition.
    expect(screen.getByTestId("smrp-schedule-stable-band")).toHaveTextContent(
      /smrp\.stableBand\[points=0[.,]5\]/,
    );
  });

  it("names the backlog's open-OT rule and opens the list on that rule", () => {
    function ListLocation() {
      const location = useLocation();
      return <p data-testid="list-location">{`${location.pathname}${location.search}`}</p>;
    }
    render(
      <MemoryRouter initialEntries={["/analytics"]}>
        <Routes>
          <Route path="/analytics" element={<SmrpIndicatorsSection smrp={SMRP} />} />
          <Route path="/work-orders" element={<ListLocation />} />
        </Routes>
      </MemoryRouter>,
    );
    openHelp("smrp.backlog.title");
    expect(
      screen.getByText(/woOpenRule\.figure\[rule=woOpenRule\.open_work_to_do\]/),
    ).toBeInTheDocument();
    fireEvent.click(
      within(screen.getByTestId("smrp-backlog")).getByRole("button", {
        name: /smrp\.backlog\.openList\[rule=woOpenRule\.open_work_to_do\]/,
      }),
    );
    expect(screen.getByTestId("list-location")).toHaveTextContent("/work-orders?scope=open");
  });

  it("splits PM compliance by site and by trade, in the PM help (L7-26)", () => {
    renderSection();
    openHelp("smrp.pm.title");
    const bySite = screen.getByTestId("smrp-pm-by-site");
    expect(within(bySite).getByText("Sétif")).toBeInTheDocument();
    expect(within(bySite).getByText("smrp.pmBy.no_site")).toBeInTheDocument();
    expect(
      within(screen.getByTestId("smrp-pm-by-team")).getByText("Mécanique"),
    ).toBeInTheDocument();
  });

  it("shows a dash and one line when nothing is measurable, never 0 h of 0 h (L7-25)", () => {
    renderSection({
      ...SMRP,
      schedule_compliance: { current: ratio(0, 0, null), previous: ratio(0, 0, null) },
    });
    const tile = screen.getByTestId("smrp-schedule");
    expect(within(tile).getByText("—")).toBeInTheDocument();
    expect(within(tile).getByText("smrp.schedule.noneShort")).toBeInTheDocument();
    expect(within(tile).queryByText(/smrp.schedule.detail/)).not.toBeInTheDocument();
    expect(
      within(screen.getByTestId("smrp-planned")).getByText("smrp.mix.basisHoursShort"),
    ).toBeInTheDocument();
  });

  it("renders nothing without data", () => {
    const { container } = renderSection(null);
    expect(container).toBeEmptyDOMElement();
  });
});
