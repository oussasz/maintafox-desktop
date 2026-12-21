import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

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
let deniedRights: string[] = [];
vi.mock("@/hooks/use-permissions", () => ({
  usePermissions: () => ({
    can: (p: string) => !deniedRights.includes(p),
    canAny: () => true,
    isLoading: false,
  }),
}));

import { FmecaWorkspace } from "../FmecaWorkspace";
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

const weibullProposal = {
  source: "weibull",
  events_per_year: 2.41,
  score: 5,
  failures: 6,
  equipment_years: 4,
  mean_life_hours: 3240,
  hours_per_equipment_year: 7800,
};

const bearing = {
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
  current_control: "Monthly vibration check",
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
};

const seal = {
  ...bearing,
  item_id: 32,
  component_label: "Shaft seal",
  mode_code: "ELP",
  mode_label: "External leakage",
  functional_failure: "",
  severity: 9,
  occurrence: 8,
  detectability: 6,
  rpn: 432,
  zone: "unacceptable",
  occurrence_source: "analyst",
  occurrence_proposal: null,
  severity_class: 5,
  occurrence_class: 4,
  rcm_decision_id: 55,
  rcm_tactic: "time_based",
};

const fmeca: FmecaWorksheet = {
  study_id: 7,
  analysis_id: 3,
  rows: [bearing, seal],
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
  matrix: [
    { severity_class: 4, occurrence_class: 3, count: 1, zone: "reduce" },
    { severity_class: 5, occurrence_class: 4, count: 1, zone: "unacceptable" },
  ],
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

function answer(ws: unknown) {
  mockInvoke.mockImplementation(async (cmd: string) => {
    if (cmd === "get_reliability_study_fmeca") return ws;
    if (cmd === "save_reliability_study_fmeca_item") return ws;
    if (cmd === "delete_reliability_study_fmeca_item") return { ...fmeca, rows: [seal] };
    throw new Error(`unexpected ${cmd}`);
  });
}

function Harness({
  study: studyProp = study,
  editable = true,
  onGoRcm = vi.fn(),
}: {
  study?: ReliabilityStudy;
  editable?: boolean;
  onGoRcm?: () => void;
}) {
  return (
    <FmecaWorkspace
      study={studyProp}
      editable={editable}
      onGoRcm={onGoRcm}
      scope={<p>Scope of the study</p>}
    />
  );
}

const table = () => screen.getByRole("table", { name: /FMECA: Centrifugal pump/ });
const rowOf = (name: string) => within(table()).getByText(name).closest("tr") as HTMLElement;
const card = (kind: string) => document.querySelector(`[data-wid="${kind}"]`) as HTMLElement;
const inspector = () => screen.getByRole("region", { name: "Selection" });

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

describe("FmecaWorkspace", () => {
  it("puts the four cards on the canvas and the four tabs in the panel", async () => {
    answer(fmeca);
    render(<Harness />);
    await screen.findByRole("table", { name: /FMECA: Centrifugal pump/ });
    expect(mockInvoke).toHaveBeenCalledWith("get_reliability_study_fmeca", { studyId: 7 });
    for (const kind of ["worksheet", "summary", "matrix", "pareto"]) {
      expect(card(kind)).not.toBeNull();
    }
    const tabs = within(screen.getByRole("tablist", { name: "Document tables" })).getAllByRole(
      "tab",
    );
    expect(tabs.map((x) => x.textContent)).toEqual(["Rows", "Proposals", "Scales", "Study"]);
    // Statuses of the canvas.
    expect(screen.getByText("2 critical rows")).toBeInTheDocument();
  });

  it("shows the worksheet row with its ratings, the occurrence basis and the criticality", async () => {
    answer(fmeca);
    render(<Harness />);
    await screen.findByRole("table", { name: /FMECA: Centrifugal pump/ });
    const row = rowOf("Drive-end bearing");
    expect(within(row).getByText("140")).toBeInTheDocument();
    expect(within(row).getByText("Wear · Contamination")).toBeInTheDocument();
    expect(within(row).getByText("Function lost: Low flow")).toBeInTheDocument();
    expect(within(row).getByText("Weibull").parentElement).toHaveAttribute(
      "title",
      expect.stringContaining("2.41 failure(s) per equipment-year from the life analysis"),
    );
  });

  it("shows the key figures, the matrix with its counts and the ranking by RPN", async () => {
    answer(fmeca);
    render(<Harness />);
    await screen.findByRole("table", { name: /FMECA: Centrifugal pump/ });
    const summary = within(card("summary"));
    expect(summary.getByText("Critical").nextElementSibling).toHaveTextContent("2");
    expect(summary.getByText("RPN threshold").nextElementSibling).toHaveTextContent("125");
    expect(summary.getByText("Unacceptable").nextElementSibling).toHaveTextContent("1");
    expect(summary.queryByText("Maintafox grids in place, plant grids to review")).toBeNull();

    const matrix = within(screen.getByRole("table", { name: "Criticality matrix" }));
    expect(
      matrix.getByTitle("Severity 5, occurrence 4: Unacceptable (1 mode(s))"),
    ).toHaveTextContent("1");
    expect(matrix.getByTitle("Severity 4, occurrence 3: To reduce (1 mode(s))")).toHaveTextContent(
      "1",
    );

    // The highest RPN is first.
    const bars = within(card("pareto")).getAllByRole("button", { pressed: false });
    expect(bars.map((b) => b.textContent)).toEqual([
      "Shaft seal · External leakage432",
      "Drive-end bearing · Bearing seizure140",
    ]);
  });

  it("warns on the key figures card while the plant grids are to review", async () => {
    answer({ ...fmeca, scales: { ...scales, review: "former_grids_unreadable" } });
    render(<Harness />);
    await screen.findByRole("table", { name: /FMECA: Centrifugal pump/ });
    expect(
      within(card("summary")).getByText("Maintafox grids in place, plant grids to review"),
    ).toBeInTheDocument();
  });

  it("keeps the substitute-grids warning in the Rows tab when the key figures card is taken off", async () => {
    answer({ ...fmeca, scales: { ...scales, review: "former_grids_unreadable" } });
    render(<Harness />);
    await screen.findByRole("table", { name: /FMECA: Centrifugal pump/ });
    const warning = "Maintafox grids in place, plant grids to review";
    const panel = () => within(screen.getByRole("complementary")).getByRole("tabpanel");
    expect(within(panel()).getByText(warning)).toBeInTheDocument();
    const summary = card("summary");
    fireEvent.pointerDown(summary, { button: 0, pointerId: 1 });
    fireEvent.pointerUp(summary, { button: 0, pointerId: 1 });
    fireEvent.click(within(inspector()).getByRole("button", { name: "Remove from canvas" }));
    expect(card("summary")).toBeNull();
    expect(screen.getAllByText(warning)).toHaveLength(1);
    expect(within(panel()).getByText(warning)).toBeInTheDocument();
  });

  it("explains the rows to review in the Rows tab", async () => {
    const placeholder = {
      ...bearing,
      item_id: 33,
      component_label: "Coupling",
      review_required: true,
    };
    answer({ ...fmeca, rows: [...fmeca.rows, placeholder], rows_to_review: 1 });
    render(<Harness />);
    await screen.findByRole("table", { name: /FMECA: Centrifugal pump/ });
    const panel = within(screen.getByRole("complementary")).getByRole("tabpanel");
    expect(within(panel).getByText("1 row to review not counted")).toBeInTheDocument();
    expect(
      within(panel).getByText(/Their ratings were set automatically, not chosen\./),
    ).toBeInTheDocument();
  });

  it("names each worksheet row button after its element and mode", async () => {
    answer(fmeca);
    render(<Harness />);
    await screen.findByRole("table", { name: /FMECA: Centrifugal pump/ });
    const a = within(table()).getByRole("button", { name: "Drive-end bearing · Bearing seizure" });
    const b = within(table()).getByRole("button", { name: "Shaft seal · External leakage" });
    expect(a).not.toBe(b);
  });

  it("selects a row from the table, a bar or the panel, and shows its inspector with the buttons", async () => {
    answer(fmeca);
    render(<Harness />);
    await screen.findByRole("table", { name: /FMECA: Centrifugal pump/ });
    expect(within(inspector()).getByText("Select a card or a note on the canvas.")).toBeTruthy();

    fireEvent.click(rowOf("Drive-end bearing"));
    expect(
      within(inspector()).getByText("Drive-end bearing · Bearing seizure"),
    ).toBeInTheDocument();
    expect(within(inspector()).getByText("Pump stops")).toBeInTheDocument();
    expect(within(inspector()).getByText("Monthly vibration check")).toBeInTheDocument();
    expect(within(inspector()).getByRole("button", { name: "Edit" })).toBeEnabled();
    expect(within(inspector()).getByRole("button", { name: "Delete" })).toBeEnabled();
    expect(rowOf("Drive-end bearing")).toHaveAttribute("aria-selected", "true");

    // A bar of the ranking selects the other row.
    fireEvent.click(
      within(card("pareto")).getByRole("button", { name: /Shaft seal · External leakage/ }),
    );
    expect(within(inspector()).getByText("Shaft seal · External leakage")).toBeInTheDocument();
    expect(rowOf("Shaft seal")).toHaveAttribute("aria-selected", "true");
    // A row an RCM decision relies on cannot be deleted.
    const del = within(inspector()).getByRole("button", { name: "Delete" });
    expect(del).toBeDisabled();
    expect(del).toHaveAttribute("title", "An RCM decision or a study decision relies on this row.");

    // The grid of the panel.
    const panel = within(screen.getByRole("complementary")).getByRole("tabpanel");
    fireEvent.click(within(panel).getByText("Drive-end bearing"));
    expect(
      within(inspector()).getByText("Drive-end bearing · Bearing seizure"),
    ).toBeInTheDocument();
  });

  it("gives the inspector back to a card selected on the canvas", async () => {
    answer(fmeca);
    render(<Harness />);
    await screen.findByRole("table", { name: /FMECA: Centrifugal pump/ });
    fireEvent.click(rowOf("Drive-end bearing"));
    expect(within(inspector()).getByRole("button", { name: "Edit" })).toBeInTheDocument();
    // A press on the title of the matrix card selects the card.
    const matrixCard = card("matrix");
    fireEvent.pointerDown(matrixCard, { button: 0, pointerId: 1 });
    fireEvent.pointerUp(matrixCard, { button: 0, pointerId: 1 });
    expect(within(inspector()).getByText("Criticality matrix")).toBeInTheDocument();
    expect(within(inspector()).getByRole("button", { name: "Remove from canvas" })).toBeEnabled();
    expect(within(inspector()).queryByRole("button", { name: "Edit" })).toBeNull();
    // Picking a row again takes the inspector back.
    fireEvent.click(rowOf("Shaft seal"));
    expect(within(inspector()).getByRole("button", { name: "Edit" })).toBeInTheDocument();
  });

  it("has a palette tool for each card, off while the card is on the canvas, and puts one back", async () => {
    answer(fmeca);
    render(<Harness />);
    await screen.findByRole("table", { name: /FMECA: Centrifugal pump/ });
    const palette = screen.getByRole("navigation", { name: "Diagram tools" });
    for (const name of [
      "Worksheet card",
      "Key figures card",
      "Criticality matrix card",
      "RPN ranking card",
    ]) {
      expect(within(palette).getByRole("button", { name })).toBeDisabled();
    }
    const pareto = card("pareto");
    fireEvent.pointerDown(pareto, { button: 0, pointerId: 1 });
    fireEvent.pointerUp(pareto, { button: 0, pointerId: 1 });
    fireEvent.click(within(inspector()).getByRole("button", { name: "Remove from canvas" }));
    expect(card("pareto")).toBeNull();
    expect(within(palette).getByRole("button", { name: "RPN ranking card" })).toBeEnabled();
  });

  it("edits the selected row and marks an analyst override when the proposed occurrence is changed", async () => {
    answer(fmeca);
    render(<Harness />);
    fireEvent.click(await screen.findByRole("button", { name: "Edit row Bearing seizure" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("Occurrence"), { target: { value: "3" } });
    expect(within(dialog).getByRole("button", { name: "Use the proposal" })).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "Save the row" }));
    await waitFor(() =>
      expect(mockInvoke).toHaveBeenCalledWith("save_reliability_study_fmeca_item", {
        input: expect.objectContaining({
          item_id: 31,
          expected_row_version: 1,
          occurrence: 3,
          occurrence_source: "analyst",
          occurrence_events_per_year: null,
        }),
      }),
    );
  });

  it("edits from the inspector, and deletes after asking", async () => {
    answer(fmeca);
    render(<Harness />);
    await screen.findByRole("table", { name: /FMECA: Centrifugal pump/ });
    fireEvent.click(rowOf("Drive-end bearing"));
    fireEvent.click(within(inspector()).getByRole("button", { name: "Edit" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByRole("button", { name: "Save the row" })).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());

    fireEvent.click(within(inspector()).getByRole("button", { name: "Delete" }));
    const ask = await screen.findByRole("dialog");
    expect(within(ask).getByText(/Bearing seizure/)).toBeInTheDocument();
    fireEvent.click(within(ask).getByRole("button", { name: "Delete the row" }));
    await waitFor(() =>
      expect(mockInvoke).toHaveBeenCalledWith("delete_reliability_study_fmeca_item", {
        studyId: 7,
        itemId: 31,
      }),
    );
    // The worksheet that comes back replaces the old one, and the selection with the row.
    await waitFor(() => expect(within(table()).queryByText("Drive-end bearing")).toBeNull());
    expect(within(inspector()).getByText("Select a card or a note on the canvas.")).toBeTruthy();
  });

  it("adds an observed mode from the Proposals tab with its occurrence basis", async () => {
    answer(fmeca);
    render(<Harness />);
    await screen.findByRole("table", { name: /FMECA: Centrifugal pump/ });
    fireEvent.click(screen.getByRole("tab", { name: "Proposals" }));
    expect(screen.getByText(/2 in the period · 5 on the class/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    const dialog = await screen.findByRole("dialog");
    expect(
      within(dialog).getByText("0.50 failure(s) per equipment-year: 2 over 4.0 equipment-year(s)"),
    ).toBeInTheDocument();
    const save = within(dialog).getByRole("button", { name: "Save the row" });
    expect(save).toBeDisabled();
    fireEvent.change(within(dialog).getByLabelText("Severity"), { target: { value: "6" } });
    fireEvent.change(within(dialog).getByLabelText("Detection"), { target: { value: "3" } });
    expect(within(dialog).getByText("RPN = 72")).toBeInTheDocument();
    fireEvent.change(within(dialog).getByLabelText("Functional failure"), {
      target: { value: "Delivers less than 40 m³/h" },
    });
    fireEvent.click(save);
    await waitFor(() =>
      expect(mockInvoke).toHaveBeenCalledWith("save_reliability_study_fmeca_item", {
        input: expect.objectContaining({
          study_id: 7,
          item_id: null,
          failure_mode_id: 6,
          failure_mechanism_id: 71,
          failure_cause_id: null,
          severity: 6,
          occurrence: 4,
          detectability: 3,
          occurrence_source: "history",
          occurrence_events_per_year: 0.5,
          functional_failure: "Delivers less than 40 m³/h",
        }),
      }),
    );
  });

  it("adds another mode from the Rows tab and leads to the RCM decisions", async () => {
    answer(fmeca);
    const goRcm = vi.fn();
    render(<Harness onGoRcm={goRcm} />);
    await screen.findByRole("table", { name: /FMECA: Centrifugal pump/ });
    fireEvent.click(screen.getByRole("button", { name: "Add another mode" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByRole("button", { name: "Save the row" })).toBeDisabled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: /RCM decision/ }));
    expect(goRcm).toHaveBeenCalled();
  });

  it("flags rows whose ratings nobody chose, says they are not counted, and keeps them out of the ranking", async () => {
    const placeholder = {
      ...bearing,
      item_id: 33,
      component_label: "Coupling",
      severity: 5,
      occurrence: 5,
      detectability: 5,
      rpn: 125,
      review_required: true,
    };
    answer({ ...fmeca, rows: [...fmeca.rows, placeholder], rows_to_review: 1 });
    render(<Harness />);
    await screen.findByRole("table", { name: /FMECA: Centrifugal pump/ });
    const row = rowOf("Coupling");
    expect(within(row).getByText("To review")).toBeInTheDocument();
    expect(within(row).queryByText("125")).not.toBeInTheDocument();
    // The chip of the canvas and the callout of the Rows tab carry the same title.
    expect(screen.getAllByText("1 row to review not counted").length).toBeGreaterThan(0);
    expect(within(card("pareto")).queryByText(/Coupling/)).toBeNull();
    expect(within(card("summary")).getByText("To review").nextElementSibling).toHaveTextContent(
      "1",
    );
  });

  it("keeps 'Add another mode' visible but disabled, with the right it needs, and says it is read-only (L2-24)", async () => {
    answer(fmeca);
    deniedRights = [P.RAM_ANALYZE];
    render(<Harness />);
    await screen.findByRole("table", { name: /FMECA: Centrifugal pump/ });
    const add = screen.getByRole("button", { name: "Add another mode" });
    expect(add).toBeDisabled();
    expect(add).toHaveAttribute("title", expect.stringMatching(/^Right required: /));
    expect(screen.getAllByRole("note")[0]).toHaveTextContent(/^Read-only: /);
    // No change of a row is offered, on the table or in the inspector.
    expect(screen.queryByRole("button", { name: /^Edit row/ })).toBeNull();
    fireEvent.click(rowOf("Drive-end bearing"));
    expect(within(inspector()).queryByRole("button", { name: "Edit" })).toBeNull();
    expect(within(inspector()).queryByRole("button", { name: "Delete" })).toBeNull();
  });

  it("offers no change on a frozen worksheet or an archived study", async () => {
    answer({ ...fmeca, editable: false });
    const first = render(<Harness />);
    await screen.findByRole("table", { name: /FMECA: Centrifugal pump/ });
    expect(screen.queryByRole("button", { name: "Add another mode" })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Edit row/ })).toBeNull();
    first.unmount();

    answer(fmeca);
    render(<Harness study={{ ...study, status: "archived" }} editable={false} />);
    await screen.findByRole("table", { name: /FMECA: Centrifugal pump/ });
    expect(screen.queryByRole("button", { name: "Add another mode" })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Edit row/ })).toBeNull();
    fireEvent.click(screen.getByRole("tab", { name: "Proposals" }));
    expect(screen.queryByRole("button", { name: "Add" })).toBeNull();
    // The RCM step can still be reached from the record.
    fireEvent.click(screen.getByRole("tab", { name: "Rows" }));
    expect(screen.getByRole("button", { name: /RCM decision/ })).toBeEnabled();
  });

  it("says the FMECA is empty and cannot lead to RCM yet", async () => {
    answer({ ...fmeca, rows: [], matrix: [], rows_to_review: 0 });
    render(<Harness />);
    expect(await screen.findAllByText("Empty FMECA")).not.toHaveLength(0);
    expect(screen.getByRole("button", { name: /RCM decision/ })).toBeDisabled();
    expect(within(card("pareto")).getByText(/No rated row yet/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Add another mode" })).toBeEnabled();
  });

  it("opens the rating grids read-only from the Scales tab, which also shows the study scope in the Study tab", async () => {
    answer(fmeca);
    render(<Harness />);
    await screen.findByRole("table", { name: /FMECA: Centrifugal pump/ });
    fireEvent.click(screen.getByRole("tab", { name: "Scales" }));
    expect(screen.getByText(/^Plant critical RPN threshold: 125\./)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Rating grids" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).queryByRole("button", { name: /^Save/ })).toBeNull();
    fireEvent.keyDown(dialog, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    fireEvent.click(screen.getByRole("tab", { name: "Study" }));
    expect(screen.getByText("Scope of the study")).toBeInTheDocument();
  });

  it("offers a retry when the first load fails", async () => {
    let fail = true;
    mockInvoke.mockImplementation(async (cmd: string) => {
      if (cmd !== "get_reliability_study_fmeca") throw new Error(`unexpected ${cmd}`);
      if (fail) throw new Error("engine down");
      return fmeca;
    });
    render(<Harness />);
    const retry = await screen.findByRole("button", { name: /retry|try again/i });
    fail = false;
    fireEvent.click(retry);
    expect(await screen.findByRole("table", { name: /FMECA: Centrifugal pump/ })).toBeTruthy();
  });
});
