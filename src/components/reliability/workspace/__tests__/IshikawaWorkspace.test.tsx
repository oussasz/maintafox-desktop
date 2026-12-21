import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import enCommon from "@/i18n/en/common.json";
import enReliability from "@/i18n/locale-data/en/reliability.json";
import type { FmecaWorksheet, RatingScales } from "@/services/reliability-model-service";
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
// Signed in as user 3.
vi.mock("@/hooks/use-session", () => ({ useSession: () => ({ info: { user_id: 3 } }) }));
let deniedRights: string[] = [];
vi.mock("@/hooks/use-permissions", () => ({
  usePermissions: () => ({
    can: (p: string) => !deniedRights.includes(p),
    canAny: () => true,
    isLoading: false,
  }),
}));
// The diagram editor has its own tests; here only its placement and what it hands over matter.
vi.mock("@/components/reliability/IshikawaDiagramCanvas", () => ({
  IshikawaDiagramCanvas: ({
    equipmentId,
    fill,
    onPromoteToFmeca,
    onDirtyChange,
  }: {
    equipmentId: number;
    fill?: boolean;
    onPromoteToFmeca?: (p: { cause: string; diagramId: number; nodeId: string }) => void;
    onDirtyChange?: (dirty: boolean) => void;
  }) => (
    <div data-testid="ishikawa" data-fill={String(fill ?? false)}>
      {equipmentId}
      <button type="button" onClick={() => onDirtyChange?.(true)}>
        move a cause
      </button>
      {onPromoteToFmeca ? (
        <button
          type="button"
          onClick={() => onPromoteToFmeca({ cause: "Loose bolt", diagramId: 9, nodeId: "cause_x" })}
        >
          promote cause
        </button>
      ) : null}
    </div>
  ),
}));

import { IshikawaWorkspace } from "../IshikawaWorkspace";

const TS = "2026-10-01T10:00:00Z";
const pump1 = {
  equipment_id: 10,
  asset_code: "P-101",
  asset_name: "Transfer pump 1",
  class_id: 3,
  class_name: "Centrifugal pump",
};
const pump2 = {
  equipment_id: 11,
  asset_code: "P-102",
  asset_name: "Transfer pump 2",
  class_id: 3,
  class_name: "Centrifugal pump",
};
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
  assets: [pump1, pump2],
  decision_count: 0,
  created_by_name: "A. Analyst",
  row_version: 1,
  created_at: TS,
  updated_at: TS,
};
const singleStudy: ReliabilityStudy = { ...study, assets: [pump1] };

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

const weibullProposal = {
  source: "weibull",
  events_per_year: 2.41,
  score: 5,
  failures: 6,
  equipment_years: 4,
  mean_life_hours: 3240,
  hours_per_equipment_year: 7800,
};

const fmeca: FmecaWorksheet = {
  study_id: 7,
  analysis_id: 3,
  rows: [
    {
      item_id: 31,
      row_version: 1,
      component_label: "Drive-end bearing",
      failure_mode_id: 5,
      mode_code: "BRD",
      mode_label: "Bearing seizure",
      functional_failure: "Low flow",
      failure_effect: "Pump stops",
      failure_mechanism_id: 70,
      mechanism_label: "Wear",
      failure_cause_id: 80,
      cause_label: "Contamination",
      severity: 7,
      occurrence: 5,
      detectability: 4,
      rpn: 140,
      current_control: "",
      recommended_action: "",
      occurrence_source: "weibull",
      occurrence_events_per_year: 2.41,
      occurrence_proposal: weibullProposal,
      severity_class: 4,
      occurrence_class: 3,
      zone: "reduce",
      rcm_decision_id: null,
      rcm_tactic: null,
      decision_id: null,
      decision_status: null,
      review_required: false,
    },
  ],
  proposals: [
    {
      failure_mode_id: 6,
      code: "ELP",
      label: "External leakage",
      failures_in_period: 2,
      failures_on_class: 5,
      occurrence: {
        source: "history",
        events_per_year: 0.5,
        score: 4,
        failures: 2,
        equipment_years: 4,
        mean_life_hours: null,
        hours_per_equipment_year: null,
      },
      mechanism: { id: 71, code: "2.5", label: "Erosion" },
      cause: null,
    },
  ],
  scales,
  matrix: [{ severity_class: 4, occurrence_class: 3, count: 1, zone: "reduce" }],
  rpn_threshold: 125,
  equipment_years: 4,
  class_names: ["Centrifugal pump"],
  modes: [
    { id: 5, code: "BRD", label: "Bearing seizure" },
    { id: 6, code: "ELP", label: "External leakage" },
  ],
  mechanisms: [
    { id: 70, code: "1.1", label: "Wear" },
    { id: 71, code: "2.5", label: "Erosion" },
  ],
  causes: [{ id: 80, code: "C1", label: "Contamination" }],
  editable: true,
  rows_to_review: 0,
};

function answerWithWorksheet() {
  mockInvoke.mockImplementation(async (cmd: string) => {
    if (cmd === "get_reliability_study_fmeca") return fmeca;
    if (cmd === "save_reliability_study_fmeca_item") return fmeca;
    throw new Error(`unexpected ${cmd}`);
  });
}

const renderWorkspace = (s: ReliabilityStudy = study) =>
  render(<IshikawaWorkspace study={s} scope={<p>Scope of the study</p>} />);
const rail = () => screen.getByRole("navigation", { name: "Equipment" });
const railButton = (name: string) => within(rail()).getByRole("button", { name });
const diagram = () => screen.getByTestId("ishikawa");

beforeEach(() => {
  mockInvoke.mockReset();
  deniedRights = [];
  useLocaleStore.setState({ activeLocale: "en", activeCurrencyCode: "DZD" });
});

describe("IshikawaWorkspace rail", () => {
  it("fills the middle of the frame with the diagram of the first equipment", async () => {
    answerWithWorksheet();
    renderWorkspace();
    await screen.findByTestId("ishikawa");
    expect(diagram()).toHaveTextContent("10");
    expect(diagram()).toHaveAttribute("data-fill", "true");
    expect(railButton("P-101 · Transfer pump 1")).toHaveAttribute("aria-pressed", "true");
    expect(railButton("P-102 · Transfer pump 2")).toHaveAttribute("aria-pressed", "false");
  });

  it("switches the diagram at once when nothing is unsaved", async () => {
    answerWithWorksheet();
    renderWorkspace();
    await screen.findByTestId("ishikawa");
    fireEvent.click(railButton("P-102 · Transfer pump 2"));
    expect(diagram()).toHaveTextContent("11");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(railButton("P-102 · Transfer pump 2")).toHaveAttribute("aria-pressed", "true");
    expect(railButton("P-101 · Transfer pump 1")).toHaveAttribute("aria-pressed", "false");
  });

  it("asks before another equipment's diagram replaces unsaved diagram changes", async () => {
    answerWithWorksheet();
    renderWorkspace();
    await screen.findByTestId("ishikawa");
    fireEvent.click(railButton("P-102 · Transfer pump 2"));
    expect(diagram()).toHaveTextContent("11");

    fireEvent.click(screen.getByRole("button", { name: "move a cause" }));
    fireEvent.click(railButton("P-101 · Transfer pump 1"));
    const ask = await screen.findByRole("dialog", { name: "Discard the diagram changes?" });
    fireEvent.click(within(ask).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(diagram()).toHaveTextContent("11");

    fireEvent.click(railButton("P-101 · Transfer pump 1"));
    const again = await screen.findByRole("dialog", { name: "Discard the diagram changes?" });
    fireEvent.click(within(again).getByRole("button", { name: "Discard changes" }));
    await waitFor(() => expect(diagram()).toHaveTextContent("10"));
    // The new diagram starts clean: the next switch is not asked about.
    fireEvent.click(railButton("P-102 · Transfer pump 2"));
    expect(diagram()).toHaveTextContent("11");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("does not ask again for the equipment already open", async () => {
    answerWithWorksheet();
    renderWorkspace();
    await screen.findByTestId("ishikawa");
    fireEvent.click(screen.getByRole("button", { name: "move a cause" }));
    fireEvent.click(railButton("P-101 · Transfer pump 1"));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("holds no equipment button when the study has a single equipment", async () => {
    answerWithWorksheet();
    renderWorkspace(singleStudy);
    await screen.findByTestId("ishikawa");
    expect(diagram()).toHaveTextContent("10");
    expect(within(rail()).queryByRole("button")).not.toBeInTheDocument();
    expect(within(rail()).getByRole("img", { name: "Select" })).toBeInTheDocument();
  });
});

describe("IshikawaWorkspace promote to FMECA", () => {
  it("turns a diagram cause into a row the analyst rates, linked to the diagram", async () => {
    answerWithWorksheet();
    renderWorkspace();
    fireEvent.click(await screen.findByRole("button", { name: "promote cause" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(/Cause: Loose bolt/)).toBeInTheDocument();
    // Nothing is preset: no mode and no rating, so the row cannot be saved yet.
    const save = within(dialog).getByRole("button", { name: "Save the row" });
    expect(save).toBeDisabled();
    fireEvent.change(within(dialog).getByLabelText("Failure mode"), { target: { value: "5" } });
    fireEvent.change(within(dialog).getByLabelText("Severity"), { target: { value: "6" } });
    fireEvent.change(within(dialog).getByLabelText("Occurrence"), { target: { value: "3" } });
    fireEvent.change(within(dialog).getByLabelText("Detection"), { target: { value: "4" } });
    fireEvent.click(save);
    await waitFor(() =>
      expect(mockInvoke).toHaveBeenCalledWith("save_reliability_study_fmeca_item", {
        input: expect.objectContaining({
          item_id: null,
          failure_mode_id: 5,
          severity: 6,
          occurrence: 3,
          detectability: 4,
          source_ram_ishikawa_diagram_id: 9,
          source_ishikawa_flow_node_id: "cause_x",
        }),
      }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("offers no FMECA row without the right to analyse", async () => {
    deniedRights = [P.RAM_ANALYZE];
    answerWithWorksheet();
    renderWorkspace();
    await screen.findByTestId("ishikawa");
    expect(screen.queryByRole("button", { name: "promote cause" })).not.toBeInTheDocument();
    // The panel says a cause can only become a work order then.
    expect(screen.getByText(/FMECA rows need the right to analyse/)).toBeInTheDocument();
  });
});

describe("IshikawaWorkspace panel", () => {
  it("shows the open equipment in the Equipment tab and follows the rail", async () => {
    answerWithWorksheet();
    renderWorkspace();
    await screen.findByTestId("ishikawa");
    const panel = within(screen.getByRole("complementary"));
    expect(panel.getByRole("tab", { name: "Equipment", selected: true })).toBeInTheDocument();
    const open = panel.getByRole("region", { name: "Open diagram" });
    expect(within(open).getByText("P-101")).toBeInTheDocument();
    expect(within(open).getByText("Transfer pump 1")).toBeInTheDocument();
    expect(within(open).getByText("Centrifugal pump")).toBeInTheDocument();

    fireEvent.click(railButton("P-102 · Transfer pump 2"));
    expect(within(open).getByText("P-102")).toBeInTheDocument();
    expect(panel.getByText(/Right-click a cause to turn it into an FMECA row/)).toBeInTheDocument();
  });

  it("marks the diagram changed, not saved", async () => {
    answerWithWorksheet();
    renderWorkspace();
    await screen.findByTestId("ishikawa");
    const open = () => screen.getByRole("region", { name: "Open diagram" });
    expect(within(open()).queryByText("Unsaved changes")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "move a cause" }));
    expect(within(open()).getByText("Unsaved changes")).toBeInTheDocument();
  });

  it("keeps the study scope in the Study tab, with no card inspector or layout reset", async () => {
    answerWithWorksheet();
    renderWorkspace();
    await screen.findByTestId("ishikawa");
    const panel = within(screen.getByRole("complementary"));
    fireEvent.click(panel.getByRole("tab", { name: "Study" }));
    expect(panel.getByText("Scope of the study")).toBeVisible();
    expect(panel.queryByRole("button", { name: /Reset/ })).not.toBeInTheDocument();
    expect(panel.queryByRole("region", { name: "Selection" })).not.toBeInTheDocument();
  });
});

describe("IshikawaWorkspace loading", () => {
  it("says so when the worksheet cannot be read and shows no diagram", async () => {
    mockInvoke.mockRejectedValue(new Error("boom"));
    renderWorkspace();
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(screen.queryByTestId("ishikawa")).not.toBeInTheDocument();
  });
});
