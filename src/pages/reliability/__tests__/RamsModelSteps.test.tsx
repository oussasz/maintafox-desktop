import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { DecisionDialog } from "@/components/reliability/study/DecisionDialog";
import { RatingScalesDialog } from "@/components/reliability/study/RatingScalesDialog";
import { StudySystemStep } from "@/components/reliability/study/StudySystemStep";
import {
  buildStudyReport,
  studyReportCsvRows,
  studyReportSheet,
} from "@/components/reliability/study/study-report";
import enCommon from "@/i18n/en/common.json";
import enReliability from "@/i18n/locale-data/en/reliability.json";
import { RamsDataQualityPage } from "@/pages/reliability/RamsDataQualityPage";
import type { RatingScales, SystemModel } from "@/services/reliability-model-service";
import type { ReliabilityStudy, StudyDecision } from "@/services/reliability-study-service";
import { useLocaleStore } from "@/stores/locale-store";
import { mockInvoke } from "@/test/mocks/tauri";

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
// Signed in as user 3.
vi.mock("@/hooks/use-session", () => ({ useSession: () => ({ info: { user_id: 3 } }) }));
vi.mock("@/hooks/use-permissions", () => ({
  usePermissions: () => ({
    can: () => true,
    canAny: () => true,
    isLoading: false,
  }),
}));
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
  created_by_name: "A. Analyst",
  row_version: 1,
  created_at: TS,
  updated_at: TS,
};

const grid = (prefix: string) =>
  Array.from({ length: 10 }, (_, i) => ({
    score: i + 1,
    label_fr: `${prefix} ${i + 1}`,
    label_en: `${prefix} ${i + 1}`,
  }));

const scales: RatingScales = {
  version: 1,
  severity: grid("Severity level"),
  occurrence: grid("Occurrence level"),
  detection: grid("Detection level"),
  matrix: {
    classes: 5,
    zones: [
      { min_product: 15, zone: "unacceptable" },
      { min_product: 8, zone: "reduce" },
      { min_product: 4, zone: "monitor" },
      { min_product: 0, zone: "acceptable" },
    ],
  },
};

beforeEach(() => {
  useLocaleStore.setState({ activeLocale: "en", activeCurrencyCode: "DZD" });
  mockInvoke.mockReset();
});

const systemModel: SystemModel = {
  study_id: 7,
  mission_hours: 8760,
  time_basis: "operating",
  fit: [2.1, 3600],
  study_mttr_hours: 7.4,
  equipment: [
    {
      equipment_id: 10,
      asset_code: "P-101",
      asset_name: "Transfer pump 1",
      failures: 6,
      mtbf_failures: 6,
      hours: 15600,
      mtbf_hours: 2600,
      observed_too_short: false,
      mttr_hours: 7.4,
    },
  ],
  rbd: {
    model_id: 12,
    row_version: 1,
    title: "P-101, P-102 · Bearing seizure",
    spec: {
      root_id: "s1",
      nodes: [
        {
          id: "s1",
          label: "Transfer station",
          node_type: "parallel",
          children: ["b1", "b2"],
          k: 1,
          source: null,
          group: null,
          mttr_hours: null,
        },
        {
          id: "b1",
          label: "P-101",
          node_type: "block",
          children: [],
          k: null,
          source: { kind: "study_fit" },
          group: "Centrifugal pump",
          mttr_hours: null,
        },
        {
          id: "b2",
          label: "P-102",
          node_type: "block",
          children: [],
          k: null,
          source: { kind: "equipment_history", equipment_id: 10 },
          group: "Centrifugal pump",
          mttr_hours: null,
        },
      ],
    },
  },
  fta: null,
  editable: true,
};

describe("StudySystemStep", () => {
  it("evaluates the saved RBD with the study fit and shows readable results", async () => {
    mockInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === "get_reliability_study_system_model") return systemModel;
      if (cmd === "evaluate_reliability_study_rbd")
        return {
          mission_hours: 8760,
          system_reliability: 0.412,
          nodes: [
            {
              id: "s1",
              label: "Transfer station",
              node_type: "parallel",
              reliability: 0.412,
              birnbaum: null,
              criticality: null,
              basis: null,
            },
            {
              id: "b1",
              label: "P-101",
              node_type: "block",
              reliability: 0.05,
              birnbaum: 0.38,
              criticality: 0.87,
              basis: {
                kind: "study_fit",
                beta: 2.1,
                eta: 3600,
                mtbf_hours: null,
                failures: null,
                hours: null,
                asset_code: null,
              },
            },
          ],
          groups: [{ group: "Centrifugal pump", share: 1 }],
          issues: [],
        };
      throw new Error(`unexpected ${cmd}`);
    });
    render(<StudySystemStep study={study} editable />);

    expect(await screen.findByText("Results over 8,760 h")).toBeInTheDocument();
    await waitFor(() =>
      expect(mockInvoke).toHaveBeenCalledWith("evaluate_reliability_study_rbd", {
        input: expect.objectContaining({ study_id: 7, mission_hours: 8760 }),
      }),
    );
    expect(await screen.findByText("System reliability")).toBeInTheDocument();
    expect(screen.getAllByText("0.412").length).toBeGreaterThan(0);
    // Nothing is written while the step is only opened.
    expect(mockInvoke).not.toHaveBeenCalledWith(
      "save_reliability_study_system_model",
      expect.anything(),
    );
    // The advanced tools are a workspace tab of their own: nothing is computed from this step.
    expect(mockInvoke).not.toHaveBeenCalledWith("evaluate_reliability_markov", expect.anything());
    expect(mockInvoke).not.toHaveBeenCalledWith(
      "simulate_reliability_study_system",
      expect.anything(),
    );
  });
});

describe("RamsDataQualityPage", () => {
  it("lists coding gaps and records operating hours for an equipment", async () => {
    const view = {
      period_start: "2024-10-01T00:00:00Z",
      period_end: TS,
      coding_gaps: [
        {
          work_order_id: 41,
          work_order_code: "OT-2025-0412",
          equipment_id: 10,
          asset_code: "P-101",
          closed_at: "2025-08-03T10:00:00Z",
          gap: "cause_missing",
        },
      ],
      no_operating_hours: [
        { equipment_id: 11, asset_code: "P-102", asset_name: "Transfer pump 2", failures: 4 },
      ],
      review_issues: [],
      records: 10,
      records_complete: 9,
      records_missing_mode: 0,
      records_missing_cause: 1,
      records_missing_mechanism: 1,
      org_nodes: [{ id: 4, label: "Usine", depth: 0 }],
      equipment_classes: [{ id: 7, label: "Pump", depth: 0 }],
      coding_gaps_truncated: false,
      no_operating_hours_truncated: false,
      review_issues_truncated: false,
    };
    mockInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === "get_reliability_data_quality") return view;
      if (cmd === "upsert_runtime_exposure_log")
        return {
          id: 1,
          entity_sync_id: "x",
          equipment_id: 11,
          exposure_type: "hours",
          value: 120,
          recorded_at: "2026-09-30T23:59:59Z",
          source_type: "manual",
          row_version: 1,
        };
      throw new Error(`unexpected ${cmd}`);
    });
    // Opened from the RAMS home page with its period, site and class.
    render(
      <MemoryRouter initialEntries={["/reliability/data-quality?months=6&site=4&class=7"]}>
        <RamsDataQualityPage />
      </MemoryRouter>,
    );
    expect(await screen.findByText("OT-2025-0412")).toBeInTheDocument();
    expect(mockInvoke).toHaveBeenCalledWith("get_reliability_data_quality", {
      filter: expect.objectContaining({ org_node_id: 4, equipment_class_id: 7 }),
    });
    expect(screen.getAllByRole("combobox")[0]).toHaveTextContent("6 months");
    expect(screen.getAllByRole("combobox")[1]).toHaveTextContent("Usine");
    expect(screen.getAllByRole("combobox")[2]).toHaveTextContent("Pump");
    expect(screen.getByText("Cause missing")).toBeInTheDocument();
    expect(
      screen.getByText('9 of 10 with mode and cause (or "not determined")'),
    ).toBeInTheDocument();
    // Incomplete count from all records, by missing field; the one listed is the only one.
    expect(
      screen.getByText("0 without mode, 1 without cause; mechanism (optional): 1 not filled in"),
    ).toBeInTheDocument();
    expect(screen.queryByText(/not listed here/)).not.toBeInTheDocument();
    expect(screen.queryByText("Every failure of the period is coded.")).not.toBeInTheDocument();

    // One worklist at a time: the hours list opens from its counter.
    expect(screen.queryByRole("button", { name: "Enter operating hours" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Without operating hours/ }));
    fireEvent.click(screen.getByRole("button", { name: "Enter operating hours" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("Reading date"), {
      target: { value: "2026-09-30" },
    });
    fireEvent.change(within(dialog).getByLabelText("Operating hours"), {
      target: { value: "120" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save the reading" }));
    await waitFor(() =>
      expect(mockInvoke).toHaveBeenCalledWith("upsert_runtime_exposure_log", {
        input: expect.objectContaining({
          equipment_id: 11,
          exposure_type: "hours",
          value: 120,
          // End of the local day, as an instant.
          recorded_at: new Date("2026-09-30T23:59:59").toISOString(),
        }),
      }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("counts incomplete imported records that are not in the work-order list", async () => {
    mockInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === "get_reliability_data_quality")
        return {
          period_start: "2024-10-01T00:00:00Z",
          period_end: TS,
          coding_gaps: [],
          no_operating_hours: [],
          review_issues: [],
          records: 6,
          records_complete: 3,
          records_missing_mode: 2,
          records_missing_cause: 3,
          records_missing_mechanism: 1,
          org_nodes: [],
          equipment_classes: [],
          coding_gaps_truncated: false,
          no_operating_hours_truncated: false,
          review_issues_truncated: false,
        };
      throw new Error(`unexpected ${cmd}`);
    });
    render(
      <MemoryRouter initialEntries={["/reliability/data-quality"]}>
        <RamsDataQualityPage />
      </MemoryRouter>,
    );
    expect(
      await screen.findByText("3 incomplete records not from a work order, not listed here"),
    ).toBeInTheDocument();
    expect(
      screen.getByText("2 without mode, 3 without cause; mechanism (optional): 1 not filled in"),
    ).toBeInTheDocument();
    // Never "all coded" while imported records are incomplete.
    expect(screen.queryByText("Every failure of the period is coded.")).not.toBeInTheDocument();
  });
});

const decision = (over: Record<string, unknown>) => ({
  id: 1,
  study_id: 7,
  title: "Decision",
  action_kind: "one_off_wo",
  equipment_id: 10,
  asset_code: "P-101",
  pm_plan_id: null,
  pm_plan_code: null,
  proposed_interval_hours: null,
  proposed_trigger_interval_value: null,
  proposed_trigger_interval_unit: null,
  wo_type_code: "corrective",
  justification: "",
  fmeca_item_id: null,
  rcm_decision_id: null,
  evidence: {
    time_basis: "calendar",
    n_failures: 3,
    n_suspensions: 0,
    beta: null,
    eta: null,
    beta_lower: null,
    beta_upper: null,
    b10: null,
    mean_life: null,
    rho: null,
    pattern: null,
    optimal_interval: null,
    current_interval: null,
    proposed_cost_rate: null,
    current_cost_rate: null,
    run_to_failure_cost_rate: null,
    annual_saving_vs_current: null,
    planned_cost: null,
    failure_cost: null,
    currency_code: null,
    operating_ratio: null,
    study_period_start: TS,
    study_period_end: TS,
    fmeca_mode_label: null,
    rpn: null,
    rcm_tactic: null,
  },
  status: "proposed",
  approver_id: null,
  approver_name: null,
  proposed_by_id: 9,
  proposed_by_name: "B. Planner",
  decided_by_id: null,
  self_approved: false,
  site_allows_self_approval: false,
  proposed_at: TS,
  decided_by_name: null,
  decided_at: null,
  decision_note: null,
  applied_at: null,
  linked_pm_plan_id: null,
  linked_pm_plan_version_id: null,
  linked_pm_version_no: null,
  linked_work_order_id: null,
  linked_work_order_code: null,
  effect: {
    state: "not_applied",
    mtbf_before: null,
    mtbf_after: null,
    after_is_lower_bound: false,
    change: null,
    failures_after: 0,
    hours_after: 0,
  },
  row_version: 1,
  ...over,
});
const decisionFixture = decision({});

/** Opens a shared Select (Radix) and picks one option by its name. */
async function chooseOption(trigger: HTMLElement, name: string | RegExp) {
  fireEvent.keyDown(trigger, { key: "Enter" });
  fireEvent.click(await screen.findByRole("option", { name }));
}

describe("DecisionDialog", () => {
  const emptyAnalysis = {
    effective_time_basis: "operating",
    n_failures: 0,
    n_suspensions: 0,
    min_failures: 5,
    fit: null,
    fit_issue: "not_enough_failures",
    plot_points: [],
    band: [],
    curve: [],
    cost: null,
    cost_source: "missing",
    cost_currency_code: null,
    cost_class_id: null,
    cost_class_name: null,
    pm_plans: [],
    selected_pm_plan_id: null,
    operating_hours_per_year: null,
    asset_count: 2,
    operating_ratio: null,
  };
  const emergency = {
    id: 1,
    code: "emergency",
    label: "Dépannage d'urgence",
    label_en: "Emergency repair",
    nature: null,
    nature_label: null,
    nature_label_en: null,
    is_system: true,
    is_active: true,
  };
  const mock = () =>
    mockInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === "get_reliability_study_life_analysis") return emptyAnalysis;
      if (cmd === "list_work_order_types") return [emergency];
      if (cmd === "list_reliability_decision_approvers") return [];
      if (
        cmd === "create_reliability_study_decision" ||
        cmd === "revise_reliability_study_decision"
      )
        return decisionFixture;
      throw new Error(`unexpected ${cmd}`);
    });

  it("presets no work-order type and needs a justification (L2-16)", async () => {
    mock();
    render(
      <DecisionDialog
        open
        onOpenChange={() => undefined}
        study={study}
        prefill={null}
        onCreated={() => undefined}
      />,
    );
    const type = await screen.findByRole("combobox", { name: "Work order type" });
    // Nothing is preset: the field shows its prompt until the analyst chooses.
    expect(type).toHaveTextContent("Choose the work-order type…");
    fireEvent.change(screen.getByRole("textbox", { name: "Decision" }), {
      target: { value: "Alignment check" },
    });
    await chooseOption(screen.getByRole("combobox", { name: "Equipment" }), /P-101/);
    await chooseOption(type, "Emergency repair");
    const submit = screen.getByRole("button", { name: "Send for approval" });
    expect(submit).toBeDisabled();
    fireEvent.change(screen.getByRole("textbox", { name: "Justification (required)" }), {
      target: { value: "Misalignment found on both pumps" },
    });
    expect(submit).toBeEnabled();
    expect(
      screen.getByText(/anyone holding the right to approve reliability decisions may approve it/),
    ).toBeInTheDocument();
    fireEvent.click(submit);
    await waitFor(() =>
      expect(mockInvoke).toHaveBeenCalledWith("create_reliability_study_decision", {
        input: expect.objectContaining({
          title: "Alignment check",
          wo_type_code: "emergency",
          equipment_id: 10,
          justification: "Misalignment found on both pumps",
        }),
      }),
    );
  });

  it("edits a proposal: the corrected decision replaces it, with what changes (L2-16)", async () => {
    mock();
    const onCreated = vi.fn();
    render(
      <DecisionDialog
        open
        onOpenChange={() => undefined}
        study={study}
        prefill={null}
        revising={{
          ...(decisionFixture as StudyDecision),
          id: 41,
          row_version: 3,
          title: "Alignment check",
          equipment_id: 10,
          wo_type_code: "emergency",
          justification: "Misalignment",
        }}
        onCreated={onCreated}
      />,
    );
    expect(await screen.findByText("Edit the decision")).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Decision" })).toHaveValue("Alignment check");
    await waitFor(() =>
      expect(screen.getByRole("combobox", { name: "Work order type" })).toHaveTextContent(
        "Emergency repair",
      ),
    );
    const submit = screen.getByRole("button", { name: "Save the change" });
    expect(submit).toBeDisabled();
    fireEvent.change(screen.getByRole("textbox", { name: "What changes (required)" }), {
      target: { value: "Both pumps, not one" },
    });
    fireEvent.click(submit);
    await waitFor(() =>
      expect(mockInvoke).toHaveBeenCalledWith("revise_reliability_study_decision", {
        input: expect.objectContaining({
          decision_id: 41,
          expected_row_version: 3,
          reason: "Both pumps, not one",
          decision: expect.objectContaining({
            title: "Alignment check",
            justification: "Misalignment",
          }),
        }),
      }),
    );
    await waitFor(() => expect(onCreated).toHaveBeenCalled());
  });
});

describe("study report (L2-14)", () => {
  const f = {
    t: translate,
    number: (v: number) => v.toLocaleString("en"),
    decimal: (v: number, d: number) => v.toFixed(d),
    money: (v: number) => `DZD ${v.toLocaleString("en")}`,
    date: (v: string) => v.slice(0, 10),
  };
  it("puts the scope, the decision note and the decisions in the print and the CSV", () => {
    const analysis = {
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
        b10_lower: null,
        b10_upper: null,
        mean_life: 3967,
        median_life: 3940,
        rho: 0.9996,
        pattern: "wear_out",
      },
      fit_issue: null,
      plot_points: [],
      band: [],
      curve: [],
      cost: {
        planned_cost: 180000,
        failure_cost: 1450000,
        run_to_failure: { interval: null, cost_rate: 365.5, annual_cost: 5848000 },
        current: null,
        proposed: { interval: 1852, cost_rate: 146.1, annual_cost: 2337600 },
        rejection: null,
        saving_vs_run_to_failure: 0.6,
        annual_saving_vs_current: null,
        curve: [],
      },
      cost_source: "study",
      cost_currency_code: "DZD",
      cost_class_id: null,
      cost_class_name: null,
      pm_plans: [],
      selected_pm_plan_id: null,
      operating_hours_per_year: 16000,
      asset_count: 2,
      operating_ratio: 0.91,
    };
    const d = {
      ...(decisionFixture as StudyDecision),
      title: "Fixed-age replacement every 1,900 h",
      justification: "Wear-out shown",
    };
    const report = buildStudyReport("study", study, analysis, [d], f);
    expect(report.title).toBe(`Reliability study: ${study.title}`);
    const rows = studyReportCsvRows(report);
    expect(rows).toContainEqual([
      "Scope",
      "Equipment",
      "P-101 · Transfer pump 1, P-102 · Transfer pump 2",
    ]);
    expect(
      rows.some((r) => String(r[2]).includes("Replace the part of P-101, P-102 every 1,900")),
    ).toBe(true);
    expect(
      rows.some((r) => r[1] === d.title && String(r[2]).includes("Justification: Wear-out shown")),
    ).toBe(true);
    const html = studyReportSheet(report, "2026-11-11", "en").body;
    expect(html).toContain("<h2>Decision note for management</h2>");
    expect(html).toContain("DZD 180,000");
    // The note alone leaves the life details and the decision log out.
    const note = buildStudyReport("note", study, analysis, [], f);
    expect(note.sections.map((s) => s.title)).toEqual(["Scope", "Decision note for management"]);
  });
});

describe("RatingScalesDialog", () => {
  it("says the grids are plant-wide and keeps the last valid threshold when the text is not a number", () => {
    render(
      <RatingScalesDialog
        open
        onOpenChange={() => undefined}
        scales={scales}
        editable
        onSaved={() => undefined}
      />,
    );
    expect(screen.getByRole("note")).toHaveTextContent(/shared by every FMECA study/);
    fireEvent.mouseDown(screen.getByRole("tab", { name: "Occurrence" }));
    const threshold = screen.getByRole("textbox", {
      name: "Threshold of rating 3 (failures per year)",
    });
    fireEvent.change(threshold, { target: { value: "0,5x" } });
    // The field flags the text, keeps the last valid threshold, and gives it back on blur.
    expect(threshold).toHaveAttribute("aria-invalid", "true");
    fireEvent.blur(threshold);
    expect(threshold).not.toHaveAttribute("aria-invalid");
    expect(screen.getByRole("button", { name: "Save the grids" })).toBeEnabled();

    // A decimal with a comma is accepted.
    fireEvent.change(threshold, { target: { value: "0,5" } });
    expect(threshold).not.toHaveAttribute("aria-invalid");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save the grids" })).toBeEnabled();
  });
});
