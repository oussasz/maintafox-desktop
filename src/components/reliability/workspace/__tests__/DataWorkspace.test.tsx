import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import enCommon from "@/i18n/en/common.json";
import enReliability from "@/i18n/locale-data/en/reliability.json";
import type {
  DataCheck,
  ReliabilityStudy,
  StudyDataset,
  StudyRecord,
} from "@/services/reliability-study-service";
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

vi.mock("@/hooks/use-permissions", () => ({
  usePermissions: () => ({ can: () => true, canAny: () => true, isLoading: false }),
}));

import { DataWorkspace } from "../DataWorkspace";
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

const dataset: StudyDataset = {
  study,
  effective_time_basis: "operating",
  clocks: [],
  records: [
    {
      key: "failure:1",
      kind: "failure",
      equipment_id: 10,
      asset_code: "P-101",
      failure_event_id: 1,
      work_order_id: 41,
      work_order_code: "OT-2025-0412",
      di_id: 9,
      di_code: "DI-2025-0388",
      event_at: "2025-08-02T10:00:00Z",
      event_time_source: "repair_start",
      restored_at: "2025-08-03T10:00:00Z",
      age_hours: 3620,
      included: true,
      state_reason: null,
      analyst_note: null,
      failure_mode_code: "BRD",
      failure_mode_label: "Bearing seizure",
      failure_cause_label: "Contamination",
      failure_mechanism_label: "Wear",
      cause_not_determined: false,
      downtime_hours: 24,
      flags: ["di_earlier"],
      di_at: "2025-08-01T03:00:00Z",
      di_lead_hours: 31,
    },
    {
      key: "pm:52",
      kind: "pm_suspension",
      equipment_id: 11,
      asset_code: "P-102",
      failure_event_id: null,
      work_order_id: 52,
      work_order_code: "OT-2025-0310",
      di_id: null,
      di_code: null,
      event_at: "2025-06-11T10:00:00Z",
      event_time_source: "pm_completion",
      restored_at: null,
      age_hours: 2200,
      included: false,
      state_reason: "pm_not_confirmed",
      analyst_note: null,
      failure_mode_code: null,
      failure_mode_label: null,
      failure_cause_label: null,
      failure_mechanism_label: null,
      cause_not_determined: false,
      downtime_hours: null,
      flags: [],
      di_at: null,
      di_lead_hours: null,
    },
  ],
  checks: [
    {
      kind: "di_earlier",
      severity: "warning",
      record_key: "failure:1",
      equipment_id: 10,
      asset_code: "P-101",
      work_order_id: 41,
      work_order_code: "OT-2025-0412",
      di_code: "DI-2025-0388",
      hours: 31,
      count: null,
      coverage: null,
    },
    {
      kind: "operating_hours",
      severity: "success",
      record_key: null,
      equipment_id: 10,
      asset_code: "P-101",
      work_order_id: null,
      work_order_code: null,
      di_code: null,
      hours: null,
      count: null,
      coverage: 0.98,
    },
  ],
  failures_used: 1,
  suspensions_used: 0,
  excluded: 1,
  history: [],
};

function Harness({
  ds = dataset,
  editable = true,
  onChanged = vi.fn(),
  onNext = vi.fn(),
}: {
  ds?: StudyDataset;
  editable?: boolean;
  onChanged?: (d: StudyDataset) => void;
  onNext?: () => void;
}) {
  return (
    <MemoryRouter>
      <DataWorkspace
        dataset={ds}
        editable={editable}
        onChanged={onChanged}
        onNext={onNext}
        nextLabel="Go to Life data"
        scope={<p>Scope of the study</p>}
      />
    </MemoryRouter>
  );
}

const card = (kind: string) => document.querySelector(`[data-wid="${kind}"]`) as HTMLElement;
const panel = () => within(screen.getByRole("complementary")).getByRole("tabpanel");
const inspector = () => screen.getByRole("region", { name: "Selection" });
const openTab = (name: string) =>
  fireEvent.click(within(screen.getByRole("complementary")).getByRole("tab", { name }));
const recordsTable = () => within(card("records")).getByRole("table");
const useBox = (wo: string) =>
  within(card("records")).getByRole("checkbox", { name: `Use ${wo} in the analysis` });
const selectCard = (kind: string) => {
  fireEvent.pointerDown(card(kind), { button: 0, pointerId: 1 });
  fireEvent.pointerUp(card(kind), { button: 0, pointerId: 1 });
};

beforeAll(() => {
  // jsdom has no pointer capture.
  HTMLElement.prototype.setPointerCapture = () => {};
});

beforeEach(() => {
  mockInvoke.mockReset();
  mockInvoke.mockResolvedValue(dataset);
  clearDocLayouts();
  useLocaleStore.setState({ activeLocale: "en", activeCurrencyCode: "DZD" });
});

describe("DataWorkspace cards and panel", () => {
  it("shows the four cards and the four tabs of the panel", () => {
    render(<Harness />);
    for (const kind of ["records", "retained", "checks", "timeline"]) {
      expect(card(kind)).not.toBeNull();
    }
    // The checks card says how many checks ask for a correction.
    expect(within(card("checks")).getByText("Data checks · 1 to correct")).toBeInTheDocument();
    const tabs = within(screen.getByRole("complementary"))
      .getAllByRole("tab")
      .map((x) => x.textContent);
    expect(tabs).toEqual(["Records", "Checks", "History", "Study"]);
  });

  it("lists every record of the study with its coding, time source and notes", () => {
    render(<Harness />);
    const table = recordsTable();
    expect(within(table).getAllByRole("row")).toHaveLength(3); // header + 2 records
    expect(within(table).getByText("BRD Bearing seizure · Contamination")).toBeInTheDocument();
    expect(within(table).getByText("Preventive replacement")).toBeInTheDocument();
    expect(
      within(table).getByText("To confirm: did this preventive work replace the part?"),
    ).toBeInTheDocument();
    expect(within(table).getByText("Request raised before the failure date")).toBeInTheDocument();
    // The compact grid of the panel lists the same records.
    expect(within(panel()).getAllByRole("row")).toHaveLength(3);
  });

  it("shows the retained figures and goes to the next analysis", () => {
    const onNext = vi.fn();
    render(<Harness onNext={onNext} />);
    const retained = card("retained");
    expect(retained).toHaveTextContent(/Failures1Suspensions0Excluded1/);
    expect(within(retained).getByText("History (0 choices)")).toBeInTheDocument();
    fireEvent.click(within(retained).getByRole("button", { name: "Go to Life data" }));
    expect(onNext).toHaveBeenCalledTimes(1);
  });

  it("filters the records in the card and in the panel, with counts", () => {
    render(<Harness />);
    fireEvent.click(within(card("records")).getByRole("button", { name: "Failures (1)" }));
    expect(within(recordsTable()).getAllByRole("row")).toHaveLength(2);
    expect(
      within(recordsTable()).queryByRole("checkbox", { name: /OT-2025-0310/ }),
    ).not.toBeInTheDocument();
    // The panel's grid follows the same filter.
    expect(within(panel()).getAllByRole("row")).toHaveLength(2);
    expect(within(panel()).getByText("OT-2025-0412")).toBeInTheDocument();

    fireEvent.click(within(panel()).getByRole("button", { name: "Excluded (1)" }));
    expect(useBox("OT-2025-0310")).toBeInTheDocument();
    expect(
      within(recordsTable()).queryByRole("checkbox", { name: /OT-2025-0412/ }),
    ).not.toBeInTheDocument();
    fireEvent.click(within(card("records")).getByRole("button", { name: "To check (1)" }));
    expect(useBox("OT-2025-0412")).toBeInTheDocument();
  });

  it("does not ask for the mechanism of a failure closed with its cause not determined", () => {
    const [failure, pm] = dataset.records as [StudyRecord, StudyRecord];
    const undetermined: StudyRecord = {
      ...failure,
      failure_cause_label: null,
      failure_mechanism_label: null,
      cause_not_determined: true,
      flags: [],
    };
    render(<Harness ds={{ ...dataset, records: [undetermined, pm], checks: [] }} />);
    expect(
      within(recordsTable()).getByText("BRD Bearing seizure · cause not determined"),
    ).toBeInTheDocument();
    expect(within(card("records")).getByRole("button", { name: "To check (0)" })).toBeVisible();
    expect(within(recordsTable()).queryByText("To check")).not.toBeInTheDocument();
    expect(within(card("checks")).getByText("Nothing to report.")).toBeInTheDocument();
  });

  it("asks only for the cause when it is the coding that is missing", () => {
    const [check] = dataset.checks as [DataCheck];
    render(<Harness ds={{ ...dataset, checks: [{ ...check, kind: "cause_missing" }] }} />);
    const checks = within(card("checks"));
    expect(checks.getByText("OT-2025-0412: cause not coded")).toBeInTheDocument();
    expect(checks.getByText("The mode is coded without the ISO 14224 cause.")).toBeInTheDocument();
    expect(checks.getByRole("button", { name: "Open the WO close-out" })).toBeInTheDocument();
  });

  it("draws one mark per record on the timeline and selects a record from a mark", () => {
    render(<Harness />);
    // Marks are the pressable buttons; the card's own controls are not.
    const marks = within(card("timeline"))
      .getAllByRole("button")
      .filter((b) => b.hasAttribute("aria-pressed"));
    expect(marks).toHaveLength(2);
    fireEvent.click(within(card("timeline")).getByRole("button", { name: /OT-2025-0310 · / }));
    // The selected record has its facts and its button at the foot of the panel.
    expect(within(inspector()).getByText(/OT-2025-0310/)).toBeInTheDocument();
    expect(within(inspector()).getByRole("button", { name: "Use the record" })).toBeInTheDocument();
    // …and is the selected row of the records card.
    expect(useBox("OT-2025-0310").closest("tr")).toHaveAttribute("aria-selected", "true");
    expect(useBox("OT-2025-0412").closest("tr")).toHaveAttribute("aria-selected", "false");
  });

  it("selects a record from the keyboard on a focused table row", () => {
    render(<Harness />);
    const row = useBox("OT-2025-0412").closest("tr") as HTMLElement;
    expect(row).toHaveAttribute("tabindex", "0");
    // A key typed in the checkbox of the row does not select the row.
    fireEvent.keyDown(useBox("OT-2025-0412"), { key: "Enter" });
    expect(row).toHaveAttribute("aria-selected", "false");
    fireEvent.keyDown(row, { key: " " });
    expect(row).toHaveAttribute("aria-selected", "true");
    expect(within(inspector()).getByText(/OT-2025-0412/)).toBeInTheDocument();
  });

  it("selects the record of a row in the table and in the panel grid", () => {
    render(<Harness />);
    fireEvent.click(useBox("OT-2025-0412").closest("tr") as HTMLElement);
    expect(within(inspector()).getByRole("button", { name: "Exclude the record" })).toBeEnabled();
    expect(within(panel()).getByText("OT-2025-0412").closest("tr")).toHaveAttribute(
      "aria-selected",
      "true",
    );
    fireEvent.click(within(panel()).getByText("OT-2025-0310"));
    expect(within(inspector()).getByRole("button", { name: "Use the record" })).toBeInTheDocument();
  });
});

describe("DataWorkspace corrections", () => {
  it("excludes a record only with a reason, then applies the request time and includes a record", async () => {
    const changed = vi.fn();
    render(<Harness onChanged={changed} />);
    expect(screen.getAllByText("Request DI-2025-0388 was raised 31 h earlier.")).not.toHaveLength(
      0,
    );
    expect(screen.getAllByText("Readings cover 98 % of the period.")).not.toHaveLength(0);

    fireEvent.click(useBox("OT-2025-0412"));
    const dialog = await screen.findByRole("dialog");
    const confirm = within(dialog).getByRole("button", { name: "Exclude the record" });
    expect(confirm).toBeDisabled();
    fireEvent.change(within(dialog).getByRole("textbox"), { target: { value: "Assembly defect" } });
    fireEvent.click(confirm);
    await waitFor(() =>
      expect(mockInvoke).toHaveBeenCalledWith("set_reliability_study_record", {
        input: {
          study_id: 7,
          record_key: "failure:1",
          action: "exclude",
          reason: "Assembly defect",
        },
      }),
    );
    await waitFor(() => expect(changed).toHaveBeenCalled());
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());

    fireEvent.click(within(card("checks")).getByRole("button", { name: "Use the request time" }));
    await waitFor(() =>
      expect(mockInvoke).toHaveBeenCalledWith("set_reliability_study_record", {
        input: { study_id: 7, record_key: "failure:1", action: "use_di_time", reason: null },
      }),
    );
    await waitFor(() => expect(useBox("OT-2025-0310")).toBeEnabled());
    fireEvent.click(useBox("OT-2025-0310"));
    await waitFor(() =>
      expect(mockInvoke).toHaveBeenCalledWith("set_reliability_study_record", {
        input: { study_id: 7, record_key: "pm:52", action: "include", reason: null },
      }),
    );
  });

  it("excludes the selected record from the panel with the same reason dialog", async () => {
    render(<Harness />);
    fireEvent.click(useBox("OT-2025-0412").closest("tr") as HTMLElement);
    fireEvent.click(within(inspector()).getByRole("button", { name: "Exclude the record" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByRole("textbox"), { target: { value: "Test run" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Exclude the record" }));
    await waitFor(() =>
      expect(mockInvoke).toHaveBeenCalledWith("set_reliability_study_record", {
        input: { study_id: 7, record_key: "failure:1", action: "exclude", reason: "Test run" },
      }),
    );
  });

  it("keeps the checks, with their action, in the Checks tab when the checks card is taken off", async () => {
    render(<Harness />);
    selectCard("checks");
    fireEvent.click(within(inspector()).getByRole("button", { name: "Remove from canvas" }));
    expect(card("checks")).toBeNull();
    openTab("Checks");
    expect(
      within(panel()).getByText("Request DI-2025-0388 was raised 31 h earlier."),
    ).toBeInTheDocument();
    fireEvent.click(within(panel()).getByRole("button", { name: "Use the request time" }));
    await waitFor(() =>
      expect(mockInvoke).toHaveBeenCalledWith("set_reliability_study_record", {
        input: { study_id: 7, record_key: "failure:1", action: "use_di_time", reason: null },
      }),
    );
  });

  it("lists the choices made in the History tab", () => {
    const ds: StudyDataset = {
      ...dataset,
      history: [
        {
          record_key: "failure:1",
          work_order_code: "OT-2025-0412",
          asset_code: "P-101",
          action: "exclude",
          reason: "Assembly defect",
          actor_name: "A. Analyst",
          created_at: "2026-09-01T09:00:00Z",
        },
      ],
    };
    render(<Harness ds={ds} />);
    openTab("History");
    expect(within(panel()).getByText(/Assembly defect/)).toBeInTheDocument();
    expect(within(card("retained")).getByText("History (1 choice)")).toBeInTheDocument();
  });

  it("shows the study scope in the Study tab", () => {
    render(<Harness />);
    openTab("Study");
    expect(within(panel()).getByText("Scope of the study")).toBeInTheDocument();
  });
});

describe("DataWorkspace read only and empty", () => {
  it("cannot use or leave out a record, nor use the request time, when read only", () => {
    render(<Harness editable={false} />);
    expect(useBox("OT-2025-0412")).toBeDisabled();
    expect(useBox("OT-2025-0310")).toBeDisabled();
    expect(
      within(card("checks")).queryByRole("button", { name: "Use the request time" }),
    ).not.toBeInTheDocument();
    fireEvent.click(useBox("OT-2025-0412").closest("tr") as HTMLElement);
    expect(within(inspector()).getByRole("button", { name: "Exclude the record" })).toBeDisabled();
    expect(mockInvoke).not.toHaveBeenCalled();
  });

  it("says so when the study has no record", () => {
    render(<Harness ds={{ ...dataset, records: [], checks: [], excluded: 0, failures_used: 0 }} />);
    expect(within(card("records")).getByText("No records")).toBeInTheDocument();
    expect(within(card("checks")).getByText("Nothing to report.")).toBeInTheDocument();
    expect(within(card("timeline")).getByText("No records")).toBeInTheDocument();
  });
});
