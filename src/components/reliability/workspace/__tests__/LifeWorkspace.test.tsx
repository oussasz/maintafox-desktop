import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import enCommon from "@/i18n/en/common.json";
import enReliability from "@/i18n/locale-data/en/reliability.json";
import type { ReliabilityStudy } from "@/services/reliability-study-service";
import { useLocaleStore } from "@/stores/locale-store";
import { mockInvoke } from "@/test/mocks/tauri";
import { P } from "@shared/rbac/permissions.generated";

// Keys resolve against the real English catalogue: a missing key fails the test.
function lookup(catalog: unknown, key: string): string | undefined {
  const value = key
    .split(".")
    .reduce<unknown>(
      (node, part) => (node as Record<string, unknown> | undefined)?.[part],
      catalog,
    );
  return typeof value === "string" ? value : undefined;
}
const interpolate = (v: string, o?: Record<string, unknown>) =>
  v.replace(/\{\{(\w+)\}\}/g, (_, n: string) => String(o?.[n] ?? ""));
function translate(key: string, opts?: Record<string, unknown>): string {
  const count = opts?.["count"];
  const plural = typeof count === "number" ? `${key}_${count === 1 ? "one" : "other"}` : null;
  const value = (plural ? lookup(enReliability, plural) : undefined) ?? lookup(enReliability, key);
  if (value != null) return interpolate(value, opts);
  if (typeof opts?.["defaultValue"] === "string") return opts["defaultValue"];
  throw new Error(`missing reliability i18n key: ${key}`);
}
function translateCommon(key: string, opts?: Record<string, unknown>): string {
  const value = lookup(enCommon, key);
  return value != null ? interpolate(value, opts) : key;
}
vi.mock("react-i18next", () => ({
  useTranslation: (ns?: string) => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      ns === "reliability" ? translate(key, opts) : translateCommon(key, opts),
    i18n: { language: "en", resolvedLanguage: "en" },
  }),
}));
let deniedRights: string[] = [];
vi.mock("@/hooks/use-permissions", () => ({
  usePermissions: () => ({
    can: (p: string) => !deniedRights.includes(p),
    canAny: () => true,
    isLoading: false,
  }),
}));

import { LifeWorkspace } from "../LifeWorkspace";
import { clearDocLayouts } from "../useDocLayout";

const TS = "2026-10-01T10:00:00Z";
const study: ReliabilityStudy = {
  id: 7,
  title: "P-101, P-102 · Bearing seizure",
  period_start: "2024-10-01T00:00:00Z",
  period_end: TS,
  failure_mode_id: 5,
  failure_mode_code: "BRD",
  failure_mode_label: "Bearing seizure",
  time_basis: "auto",
  planned_cost: null,
  failure_cost: null,
  cost_currency_code: null,
  pm_plan_id: null,
  competing_modes: "ignore",
  mission_hours: null,
  status: "active",
  assets: [
    {
      equipment_id: 10,
      asset_code: "P-101",
      asset_name: "Transfer pump 1",
      class_id: 3,
      class_name: "Centrifugal pump",
    },
    {
      equipment_id: 11,
      asset_code: "P-102",
      asset_name: "Transfer pump 2",
      class_id: 3,
      class_name: "Centrifugal pump",
    },
  ],
  decision_count: 0,
  created_by_name: "Admin",
  row_version: 2,
  created_at: TS,
  updated_at: TS,
};

const fitAnalysis = {
  effective_time_basis: "operating",
  n_failures: 8,
  n_suspensions: 2,
  min_failures: 5,
  fit: {
    beta: 3.04,
    eta: 4440,
    confidence: 0.9,
    beta_lower: 1.9,
    beta_upper: 4.8,
    eta_lower: 3700,
    eta_upper: 5300,
    b10: 2118,
    b10_lower: 1400,
    b10_upper: 3000,
    mean_life: 3967,
    median_life: 3940,
    rho: 0.9996,
    pattern: "wear_out",
  },
  fit_issue: null,
  plot_points: [
    { time: 1850, median_rank: 0.067 },
    { time: 2610, median_rank: 0.163 },
  ],
  band: [
    { time: 1000, unreliability: 0.02, lower: 0.005, upper: 0.06 },
    { time: 5000, unreliability: 0.7, lower: 0.5, upper: 0.85 },
  ],
  curve: [
    { time: 1000, reliability: 0.99, hazard: 0.00002 },
    { time: 8000, reliability: 0.01, hazard: 0.002 },
  ],
  cost: {
    planned_cost: 180000,
    failure_cost: 1450000,
    run_to_failure: { interval: null, cost_rate: 365.5, annual_cost: 5848000 },
    current: { interval: 6000, cost_rate: 343.8, annual_cost: 5500800 },
    proposed: { interval: 1852, cost_rate: 146.1, annual_cost: 2337600 },
    rejection: null,
    saving_vs_run_to_failure: 0.6,
    annual_saving_vs_current: 3163200,
    curve: [
      { interval: 500, cost_rate: 400 },
      { interval: 1852, cost_rate: 146.1 },
      { interval: 6000, cost_rate: 343.8 },
    ],
  },
  cost_source: "class_default",
  cost_currency_code: "DZD",
  cost_class_id: 3,
  cost_class_name: "Centrifugal pump",
  pm_plans: [
    {
      pm_plan_id: 14,
      code: "PM-PMP-014",
      title: "Pump bearing",
      equipment_id: 10,
      asset_code: "P-101",
      strategy_type: "meter",
      interval_value: 6000,
      interval_unit: "operating_hours",
      interval_hours: 6000,
      interval_note: null,
    },
  ],
  selected_pm_plan_id: 14,
  operating_hours_per_year: 16000,
  asset_count: 2,
  operating_ratio: 0.91,
};

const noFit = {
  ...fitAnalysis,
  n_failures: 3,
  fit: null,
  fit_issue: "not_enough_failures",
  cost: null,
  band: [],
  curve: [],
};

function answer(analysis: unknown) {
  mockInvoke.mockImplementation(async (cmd: string) => {
    if (cmd === "get_reliability_study_life_analysis") return analysis;
    if (cmd === "save_reliability_study_costs") return { ...study, planned_cost: 200000 };
    throw new Error(`unexpected ${cmd}`);
  });
}

function Harness({
  study: studyProp = study,
  editable = true,
  onDecide = vi.fn(),
  onGoData = vi.fn(),
  onStudyChanged = vi.fn(),
}: {
  study?: ReliabilityStudy;
  editable?: boolean;
  onDecide?: () => void;
  onGoData?: () => void;
  onStudyChanged?: () => void;
}) {
  return (
    <LifeWorkspace
      study={studyProp}
      editable={editable}
      datasetVersion="v1"
      onStudyChanged={onStudyChanged}
      onDecide={onDecide}
      onGoData={onGoData}
      scope={<p>Scope of the study</p>}
    />
  );
}

beforeAll(() => {
  // jsdom has no pointer capture.
  HTMLElement.prototype.setPointerCapture = () => {};
});

beforeEach(() => {
  mockInvoke.mockReset();
  deniedRights = [];
  clearDocLayouts();
  useLocaleStore.setState({ activeLocale: "en", activeCurrencyCode: "DZD" });
});

describe("LifeWorkspace", () => {
  it("puts the six cards on the canvas and the five tabs in the panel", async () => {
    answer(fitAnalysis);
    render(<Harness />);
    expect(await screen.findByText("3.04")).toBeInTheDocument();
    expect(screen.getByText("90 %: 1.90 – 4.80")).toBeInTheDocument();
    expect(screen.getByText("Wear-out (β > 1)")).toBeInTheDocument();
    expect(
      screen.getByText(/Plan PM-PMP-014 replaces them at 6,000 h, after half of the failures./),
    ).toBeInTheDocument();
    expect(screen.getByTestId("rams-weibull-card")).toBeInTheDocument();
    expect(screen.getByTestId("rams-survival-card")).toBeInTheDocument();
    expect(screen.getByTestId("rams-cost-card")).toBeInTheDocument();
    expect(screen.getByText("Proposed: replacement at 1,900 h")).toBeInTheDocument();
    expect(mockInvoke).toHaveBeenCalledWith("get_reliability_study_life_analysis", {
      input: { study_id: 7, planned_cost: null, failure_cost: null, pm_plan_id: null },
    });
    const tabs = within(screen.getByRole("tablist", { name: "Document tables" })).getAllByRole(
      "tab",
    );
    expect(tabs.map((x) => x.textContent)).toEqual([
      "Parameters",
      "Results",
      "Checks",
      "Spares",
      "Study",
    ]);
    // The statuses of the canvas.
    expect(screen.getByText("Calculated")).toBeInTheDocument();
  });

  it("has a palette tool for each card, off while the card is on the canvas, and puts one back", async () => {
    answer(fitAnalysis);
    render(<Harness />);
    await screen.findByText("3.04");
    const palette = screen.getByRole("navigation", { name: "Diagram tools" });
    for (const name of [
      "Key figures card",
      "Weibull plot card",
      "Reliability and failure-rate card",
      "Reading card",
      "Cost-rate card",
      "Decision note card",
    ]) {
      expect(within(palette).getByRole("button", { name })).toBeDisabled();
    }
    expect(within(palette).getByRole("button", { name: "Select" })).toBeEnabled();
    expect(within(palette).getByRole("button", { name: "Note" })).toBeEnabled();

    // Select the cost card on the canvas, take it off from the panel's inspector, then it can
    // be put back with its tool.
    const card = screen.getByTestId("rams-cost-card").closest("[data-wid]");
    expect(card).not.toBeNull();
    fireEvent.pointerDown(card as Element, { button: 0, pointerId: 1 });
    fireEvent.pointerUp(card as Element, { button: 0, pointerId: 1 });
    const inspector = screen.getByRole("region", { name: "Selection" });
    expect(within(inspector).getByText("Cost per hour")).toBeInTheDocument();
    fireEvent.click(within(inspector).getByRole("button", { name: "Remove from canvas" }));
    expect(screen.queryByTestId("rams-cost-card")).not.toBeInTheDocument();
    expect(within(palette).getByRole("button", { name: "Cost-rate card" })).toBeEnabled();
  });

  it("compares with the PM plan and records the proposed interval as a decision", async () => {
    answer(fitAnalysis);
    const decide = vi.fn();
    render(<Harness onDecide={decide} />);
    await screen.findByText("3.04");
    expect(screen.getByText("Defaults of class Centrifugal pump.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Record this decision" }));
    expect(decide).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "pm_interval", pmPlanId: 14, intervalHours: 1900 }),
    );
  });

  it("shows the fit with its bounds in the Results tab and the scope in the Study tab", async () => {
    answer(fitAnalysis);
    render(<Harness />);
    await screen.findByText("3.04");
    fireEvent.click(screen.getByRole("tab", { name: "Results" }));
    const panel = within(screen.getByRole("complementary")).getByRole("tabpanel");
    const row = (name: string) => within(panel).getByText(name).closest("tr") as HTMLElement;
    expect(
      within(row("Shape parameter β"))
        .getAllByRole("cell")
        .map((c) => c.textContent),
    ).toEqual(["Shape parameter β", "3.04", "1.90", "4.80"]);
    expect(
      within(row("Characteristic life η"))
        .getAllByRole("cell")
        .map((c) => c.textContent),
    ).toEqual(["Characteristic life η", "4,440", "3,700", "5,300"]);
    expect(within(panel).getByText("Median life")).toBeInTheDocument();
    expect(within(panel).getByText("Suspensions")).toBeInTheDocument();
    expect(within(panel).getByText("Lower 90 %")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("tab", { name: "Study" }));
    expect(screen.getByText("Scope of the study")).toBeInTheDocument();
  });

  it("asks again after costs are typed, flags them as unsaved, and saves them on request", async () => {
    answer(fitAnalysis);
    const changed = vi.fn();
    render(<Harness onStudyChanged={changed} />);
    await screen.findByText("3.04");
    expect(screen.queryByText("Costs not saved")).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/^Planned replacement/), {
      target: { value: "200000" },
    });
    await waitFor(
      () =>
        expect(mockInvoke).toHaveBeenCalledWith("get_reliability_study_life_analysis", {
          input: { study_id: 7, planned_cost: 200000, failure_cost: 1450000, pm_plan_id: 14 },
        }),
      { timeout: 2000 },
    );
    expect(await screen.findByText("Costs not saved")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Save the costs" }));
    await waitFor(() =>
      expect(mockInvoke).toHaveBeenCalledWith("save_reliability_study_costs", {
        input: {
          study_id: 7,
          expected_row_version: 2,
          planned_cost: 200000,
          failure_cost: 1450000,
          currency_code: "DZD",
          save_as_class_default_for: null,
        },
      }),
    );
    await waitFor(() => expect(changed).toHaveBeenCalled());
    await waitFor(() => expect(screen.queryByText("Costs not saved")).not.toBeInTheDocument());
  });

  it("keeps the cost and decision buttons visible but disabled, with the right they need (L2-24)", async () => {
    answer(fitAnalysis);
    deniedRights = [P.RAM_ANALYZE];
    render(<Harness editable={false} />);
    expect(await screen.findByText("3.04")).toBeInTheDocument();
    const save = screen.getByRole("button", { name: "Save the costs" });
    expect(save).toBeDisabled();
    expect(save).toHaveAttribute("title", expect.stringMatching(/^Right required: /));
    const record = screen.getByRole("button", { name: "Record this decision" });
    expect(record).toBeDisabled();
    expect(record).toHaveAttribute("title", expect.stringMatching(/^Right required: /));
    expect(screen.getByRole("note")).toHaveTextContent(/^Read-only: /);
    // Nothing can be added or moved on a read-only canvas.
    expect(screen.getByRole("button", { name: "Note" })).toBeDisabled();
  });

  it("recommends no interval when wear-out is not shown, consistent with the reading (L2-12)", async () => {
    answer({
      ...fitAnalysis,
      fit: { ...fitAnalysis.fit, beta: 1.08, beta_lower: 0.7, beta_upper: 1.6, pattern: "random" },
      cost: {
        ...fitAnalysis.cost,
        proposed: null,
        rejection: "wear_out_not_proven",
        saving_vs_run_to_failure: null,
        annual_saving_vs_current: null,
      },
    });
    render(<Harness />);
    expect(
      await screen.findByText(/wear-out is not shown\. No replacement interval is recommended/),
    ).toBeInTheDocument();
    expect(screen.queryByText(/^Proposed: replacement at/)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Record this decision" })).not.toBeInTheDocument();
    // The note can be printed or exported.
    expect(screen.getByRole("button", { name: "Export the note" })).toBeInTheDocument();
  });

  it("explains why no fit is shown when failures are too few, and leads back to the data", async () => {
    answer(noFit);
    const goData = vi.fn();
    render(<Harness onGoData={goData} />);
    // The reason is on the canvas (callout) and in its status.
    expect(await screen.findAllByText("Not enough failures")).toHaveLength(2);
    expect(screen.getByText(/at least 5 failures in use \(currently 3\)/)).toBeInTheDocument();
    // The cards say there is nothing to read yet.
    expect(
      screen.getAllByText("No fit yet: see the message on the canvas.").length,
    ).toBeGreaterThan(0);
    expect(screen.queryByTestId("rams-weibull-card")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Go to step 1 (data)" }));
    expect(goData).toHaveBeenCalled();
  });

  it("has nothing to check while no failure is in use", async () => {
    answer({ ...noFit, n_failures: 0 });
    render(<Harness />);
    await screen.findAllByText("Not enough failures");
    fireEvent.click(screen.getByRole("tab", { name: "Checks" }));
    expect(screen.getByText("No failure in use: nothing to check yet.")).toBeInTheDocument();
  });

  it("offers a retry when the first load fails, and when a recompute fails keeps the last figures", async () => {
    let fail = true;
    mockInvoke.mockImplementation(async (cmd: string) => {
      if (cmd !== "get_reliability_study_life_analysis") throw new Error(`unexpected ${cmd}`);
      if (fail) throw new Error("engine down");
      return fitAnalysis;
    });
    render(<Harness />);
    const retry = await screen.findByRole("button", { name: /retry|try again/i });
    fail = false;
    fireEvent.click(retry);
    expect(await screen.findByText("3.04")).toBeInTheDocument();

    fail = true;
    fireEvent.change(screen.getByLabelText(/^Planned replacement/), {
      target: { value: "250000" },
    });
    expect(
      await screen.findByText("Recalculation failed", {}, { timeout: 2000 }),
    ).toBeInTheDocument();
    expect(screen.getByText("3.04")).toBeInTheDocument();
    fail = false;
    fireEvent.click(screen.getByRole("button", { name: "Recompute" }));
    await waitFor(() => expect(screen.queryByText("Recalculation failed")).not.toBeInTheDocument());
  });

  it("offers the class default only with the manage right and a cost class, and saves it for that class", async () => {
    answer(fitAnalysis);
    render(<Harness />);
    await screen.findByText("3.04");
    fireEvent.click(screen.getByLabelText("Also as defaults of class Centrifugal pump"));
    fireEvent.click(screen.getByRole("button", { name: "Save the costs" }));
    await waitFor(() =>
      expect(mockInvoke).toHaveBeenCalledWith("save_reliability_study_costs", {
        input: {
          study_id: 7,
          expected_row_version: 2,
          planned_cost: 180000,
          failure_cost: 1450000,
          currency_code: "DZD",
          save_as_class_default_for: 3,
        },
      }),
    );
  });

  it("hides the class default without the manage right, and without a cost class", async () => {
    answer(fitAnalysis);
    deniedRights = [P.RAM_MANAGE];
    const first = render(<Harness />);
    await screen.findByText("3.04");
    expect(screen.queryByLabelText(/^Also as defaults of class/)).not.toBeInTheDocument();
    first.unmount();

    deniedRights = [];
    answer({ ...fitAnalysis, cost_class_id: null, cost_class_name: null });
    render(<Harness />);
    await screen.findByText("3.04");
    expect(screen.getByRole("button", { name: "Save the costs" })).toBeInTheDocument();
    expect(screen.queryByLabelText(/^Also as defaults of class/)).not.toBeInTheDocument();
  });

  it("asks again with the picked PM plan and the costs in use", async () => {
    const second = {
      ...fitAnalysis.pm_plans[0],
      pm_plan_id: 15,
      code: "PM-PMP-015",
      interval_hours: 3000,
    };
    answer({ ...fitAnalysis, pm_plans: [...fitAnalysis.pm_plans, second] });
    render(<Harness />);
    await screen.findByText("3.04");
    const select = screen.getByLabelText(/^PM plan/);
    expect(select).toHaveValue("14");
    fireEvent.change(select, { target: { value: "15" } });
    await waitFor(() =>
      expect(mockInvoke).toHaveBeenCalledWith("get_reliability_study_life_analysis", {
        input: { study_id: 7, planned_cost: 180000, failure_cost: 1450000, pm_plan_id: 15 },
      }),
    );
  });

  it("shows no save action on an archived study", async () => {
    answer(fitAnalysis);
    render(<Harness study={{ ...study, status: "archived" }} editable={false} />);
    expect(await screen.findByText("3.04")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Save the costs" })).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/^Also as defaults of class/)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Record this decision" })).not.toBeInTheDocument();
  });

  it("keeps what was typed in the Spares tab and the checks already loaded when tabs change", async () => {
    let diagnosticsCalls = 0;
    mockInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === "get_reliability_study_life_analysis") return fitAnalysis;
      if (cmd === "get_reliability_study_life_diagnostics") {
        diagnosticsCalls += 1;
        return {
          goodness_of_fit: null,
          trend: null,
          competing_sensitivity: null,
          renewal_doubtful: false,
        };
      }
      throw new Error(`unexpected ${cmd}`);
    });
    render(<Harness />);
    await screen.findByText("3.04");

    fireEvent.click(screen.getByRole("tab", { name: "Checks" }));
    expect(await screen.findByText("Not enough failures to test the fit.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("tab", { name: "Spares" }));
    fireEvent.change(screen.getByLabelText(/^Replenishment lead time/), {
      target: { value: "720" },
    });
    fireEvent.click(screen.getByRole("tab", { name: "Results" }));
    fireEvent.click(screen.getByRole("tab", { name: "Checks" }));
    fireEvent.click(screen.getByRole("tab", { name: "Spares" }));

    expect(screen.getByLabelText(/^Replenishment lead time/)).toHaveValue("720");
    expect(diagnosticsCalls).toBe(1);
    // One panel per tab; only the one in front is visible, and it is named by its tab.
    const aside = screen.getByRole("complementary");
    const visible = within(aside).getByRole("tabpanel");
    expect(visible).toHaveAccessibleName("Spares");
    expect(within(aside).getAllByRole("tabpanel", { hidden: true })).toHaveLength(5);
  });
});
