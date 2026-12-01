import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { StudyDataStep } from "@/components/reliability/study/StudyDataStep";
import { StudyLifeStep } from "@/components/reliability/study/StudyLifeStep";
import enCommon from "@/i18n/en/common.json";
import enReliability from "@/i18n/locale-data/en/reliability.json";
import { RamsBadActorsPage } from "@/pages/reliability/RamsBadActorsPage";
import { RamsHomePage } from "@/pages/reliability/RamsHomePage";
import { RamsIndicatorsPage } from "@/pages/reliability/RamsIndicatorsPage";
import { RamsModulePage } from "@/pages/reliability/RamsModulePage";
import { RamsNewStudyPage } from "@/pages/reliability/RamsNewStudyPage";
import { RamsStudiesPage } from "@/pages/reliability/RamsStudiesPage";
import type { ReliabilityStudy, StudyDataset } from "@/services/reliability-study-service";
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
const assetSvc = vi.hoisted(() => ({ getAssetById: vi.fn() }));
vi.mock("@/services/asset-service", () => assetSvc);
let deniedRights: string[] = [];
vi.mock("@/hooks/use-permissions", () => ({
  usePermissions: () => ({
    can: (p: string) => !deniedRights.includes(p),
    canAny: () => true,
    isLoading: false,
  }),
}));

const TS = "2026-10-01T10:00:00Z";

const fleetView = {
  period_start: "2024-10-01T00:00:00Z",
  period_end: TS,
  kpis: {
    period_start: "2025-10-01T00:00:00Z",
    period_end: TS,
    window_too_short: false,
    equipment_count: 3,
    failure_count: 10,
    downtime_hours: 244,
    exposure_hours: 20790,
    availability_operational: 0.964,
    mtbf_hours: 2310,
    eligible_failure_count: 10,
    mtbf_excluded_missing_date: 1,
    mtbf_excluded_outside_service: 2,
    mttr_hours: 6.8,
    restore_count: 8,
    restore_excluded_missing_failed_at: 0,
    restore_excluded_missing_restored_at: 2,
    restore_excluded_inconsistent: 0,
    mean_active_repair_hours: 3.2,
    active_repair_count: 10,
    repair_excluded_missing_hours: 0,
    data_quality: 0.82,
    records_complete: 8,
    records_missing_mode: 1,
    records_missing_cause: 1,
    records_missing_mechanism: 2,
    operating_basis_count: 2,
    calendar_basis_count: 1,
  },
  rows: [
    {
      equipment_id: 10,
      asset_code: "P-101",
      asset_name: "Transfer pump 1",
      class_id: 3,
      class_name: "Centrifugal pump",
      failures: 6,
      downtime_hours: 148,
      downtime_share: 0.6066,
      mtbf_hours: 1820,
      mttr_hours: 7.4,
      failure_cost: 125000,
      time_basis: "run_hours_meter",
      data_quality: "to_check",
      records_to_check: 2,
      last_study_id: null,
      last_study_title: null,
      last_study_updated_at: null,
    },
    {
      equipment_id: 11,
      asset_code: "P-102",
      asset_name: "Transfer pump 2",
      class_id: 3,
      class_name: "Centrifugal pump",
      failures: 4,
      downtime_hours: 96,
      downtime_share: 0.3934,
      mtbf_hours: 2410,
      mttr_hours: 8.1,
      failure_cost: null,
      time_basis: "run_hours_meter",
      data_quality: "complete",
      records_to_check: 0,
      last_study_id: null,
      last_study_title: null,
      last_study_updated_at: null,
    },
  ],
  total_rows: 2,
  org_nodes: [{ id: 1, label: "Main plant", depth: 0 }],
  equipment_classes: [{ id: 3, label: "Centrifugal pump", depth: 0 }],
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

beforeEach(() => {
  mockInvoke.mockReset();
  useLocaleStore.setState({ activeLocale: "en", activeCurrencyCode: "DZD" });
});

function mockFleet(view: unknown = fleetView, extra: Record<string, unknown> = {}) {
  mockInvoke.mockImplementation(async (cmd: string) => {
    if (cmd === "get_reliability_fleet_view") return view;
    if (cmd === "list_reliability_studies") return [];
    if (cmd in extra) return extra[cmd];
    throw new Error(`unexpected ${cmd}`);
  });
}

describe("RamsHomePage (launcher)", () => {
  it("shows one tile per sub-module and opens it", async () => {
    render(
      <MemoryRouter initialEntries={["/reliability"]}>
        <Routes>
          <Route path="/reliability" element={<RamsHomePage />} />
          <Route path="/reliability/*" element={<LocationProbe />} />
        </Routes>
      </MemoryRouter>,
    );
    for (const key of ["data", "weibull", "fmeca", "rcm", "system", "ishikawa"]) {
      expect(screen.getByTestId(`rams-tile-${key}`)).toBeInTheDocument();
    }
    fireEvent.click(screen.getByTestId("rams-tile-weibull"));
    expect(await screen.findByTestId("probe-path")).toHaveTextContent("/reliability/weibull");
  });

  it("sends an equipment handed over (asset record) to the guided new study", async () => {
    render(
      <MemoryRouter initialEntries={["/reliability?equipment=11"]}>
        <Routes>
          <Route path="/reliability" element={<RamsHomePage />} />
          <Route path="/reliability/new" element={<LocationProbe />} />
        </Routes>
      </MemoryRouter>,
    );
    expect(await screen.findByText("?equipment=11")).toBeInTheDocument();
  });
});

describe("RamsModulePage (one sub-module per method)", () => {
  const weibullStudy = { ...study, method: "weibull" };
  const fmecaStudy = { ...study, id: 8, title: "Compressors FMECA", method: "fmeca" };
  const olderStudy = { ...study, id: 9, title: "Older study", method: null };

  it("lists the studies of its method (and older ones), and offers a new study", async () => {
    mockInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === "list_reliability_studies") return [weibullStudy, fmecaStudy, olderStudy];
      throw new Error(`unexpected ${cmd}`);
    });
    render(
      <MemoryRouter initialEntries={["/reliability/weibull"]}>
        <Routes>
          <Route path="/reliability/weibull" element={<RamsModulePage method="weibull" />} />
          <Route path="/reliability/new" element={<LocationProbe />} />
        </Routes>
      </MemoryRouter>,
    );
    expect(await screen.findByText(study.title)).toBeInTheDocument();
    expect(screen.getByText("Older study")).toBeInTheDocument();
    expect(screen.queryByText("Compressors FMECA")).not.toBeInTheDocument();
    // Nothing open yet: the sub-module says what it answers and how to start.
    expect(screen.getByText("Open a study from the list, or create one.")).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole("button", { name: /New study/ })[0] as HTMLElement);
    expect(await screen.findByText("?method=weibull")).toBeInTheDocument();
  });

  it("opens a study of the list in its workspace, on the method's analysis", async () => {
    mockInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === "list_reliability_studies") return [weibullStudy];
      if (cmd === "get_reliability_study_dataset") return { ...dataset, study: weibullStudy };
      if (cmd === "get_reliability_study_life_analysis") throw { code: "X", message: "x" };
      if (cmd === "list_failure_hierarchies") return [];
      throw new Error(`unexpected ${cmd}`);
    });
    render(
      <MemoryRouter initialEntries={["/reliability/weibull"]}>
        <Routes>
          <Route
            path="/reliability/weibull"
            element={
              <>
                <RamsModulePage method="weibull" />
                <LocationProbe />
              </>
            }
          />
        </Routes>
      </MemoryRouter>,
    );
    fireEvent.click(await screen.findByRole("button", { name: new RegExp(study.title) }));
    expect(await screen.findByText("?study=7")).toBeInTheDocument();
    await waitFor(() =>
      expect(mockInvoke).toHaveBeenCalledWith("get_reliability_study_dataset", { studyId: 7 }),
    );
    // Stages of a sub-module: data, its own method, decisions — no other method on screen.
    expect(await screen.findByRole("tab", { name: /Life analysis \(Weibull\)/ })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(screen.queryByRole("tab", { name: /FMECA/ })).not.toBeInTheDocument();
  });
});

describe("RamsIndicatorsPage scope", () => {
  it("keeps period, site and class in the address and carries them to the other views", async () => {
    mockFleet({
      ...fleetView,
      org_nodes: [{ id: 4, label: "Usine", depth: 0 }],
      equipment_classes: [{ id: 7, label: "Pump", depth: 0 }],
    });
    render(
      <MemoryRouter initialEntries={["/reliability/data?months=24&site=4&class=7"]}>
        <RamsIndicatorsPage />
        <LocationProbe />
      </MemoryRouter>,
    );
    expect(await screen.findByText("Mean repair person-hours")).toBeInTheDocument();
    expect(mockInvoke).toHaveBeenCalledWith("get_reliability_fleet_view", {
      filter: expect.objectContaining({ org_node_id: 4, equipment_class_id: 7 }),
    });
    expect(screen.getByRole("combobox", { name: "Period" })).toHaveValue("24");
    expect(screen.getByRole("link", { name: "Data quality" })).toHaveAttribute(
      "href",
      "/reliability/data/quality?months=24&site=4&class=7",
    );
    fireEvent.change(screen.getByRole("combobox", { name: "Class" }), { target: { value: "" } });
    fireEvent.change(screen.getByRole("combobox", { name: "Period" }), { target: { value: "12" } });
    await waitFor(() => expect(screen.getByText("?site=4")).toBeInTheDocument());
  });
});

describe("RamsNewStudyPage", () => {
  function mountWizard(entry: string) {
    render(
      <MemoryRouter initialEntries={[entry]}>
        <Routes>
          <Route path="/reliability/new" element={<RamsNewStudyPage />} />
          <Route path="/reliability/studies/:id" element={<LocationProbe />} />
          <Route path="/reliability/:module" element={<LocationProbe />} />
        </Routes>
      </MemoryRouter>,
    );
  }

  it("guides a Weibull study: equipment, check of the failures, then opens the life step", async () => {
    mockFleet(fleetView, { create_reliability_study: study });
    mountWizard("/reliability/new?method=weibull");
    // Weibull starts on 24 months: more failures for a life law.
    expect(await screen.findByRole("combobox", { name: "Period" })).toHaveValue("24");
    const next = screen.getByRole("button", { name: /Next/ });
    expect(next).toBeDisabled();
    fireEvent.click(await screen.findByRole("checkbox", { name: "Select P-102" }));
    fireEvent.click(next);
    // 4 failures: below 6, the result is only indicative.
    expect(await screen.findByText("Indicative result (4 failures)")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Previous/ }));
    fireEvent.click(await screen.findByRole("checkbox", { name: "Select P-101" }));
    fireEvent.click(screen.getByRole("button", { name: /Next/ }));
    expect(await screen.findByText("Approximate estimate (10 failures)")).toBeInTheDocument();
    expect(screen.getByText("One failure mode")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/Study name/), {
      target: { value: "Pump bearings 2026" },
    });
    fireEvent.click(screen.getByRole("button", { name: /Create the study/ }));
    await waitFor(() =>
      expect(mockInvoke).toHaveBeenCalledWith("create_reliability_study", {
        input: expect.objectContaining({
          equipment_ids: [11, 10],
          title: "Pump bearings 2026",
          accept_mixed_classes: false,
          method: "weibull",
        }),
      }),
    );
    // The study opens in the Weibull sub-module.
    expect(await screen.findByTestId("probe-path")).toHaveTextContent("/reliability/weibull");
    expect(screen.getByText("?study=7")).toBeInTheDocument();
  });

  it("asks to confirm a selection of different classes before creating the study (L2-18)", async () => {
    const mixed = {
      ...fleetView,
      rows: [
        fleetView.rows[0],
        {
          ...fleetView.rows[1],
          equipment_id: 12,
          asset_code: "PR-1",
          class_id: 9,
          class_name: "Overhead crane",
        },
      ],
    };
    mockFleet(mixed, { create_reliability_study: study });
    mountWizard("/reliability/new?method=fmeca");
    fireEvent.click(await screen.findByRole("checkbox", { name: "Select P-101" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Select PR-1" }));
    expect(screen.getAllByText(/Centrifugal pump, Overhead crane/).length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole("button", { name: /Next/ }));
    const create = await screen.findByRole("button", { name: /Create the study/ });
    expect(create).toBeDisabled();
    fireEvent.click(
      screen.getByRole("checkbox", { name: /I confirm studying these equipment together/ }),
    );
    expect(create).toBeEnabled();
    fireEvent.click(create);
    await waitFor(() =>
      expect(mockInvoke).toHaveBeenCalledWith("create_reliability_study", {
        input: expect.objectContaining({
          equipment_ids: [10, 12],
          title: null,
          accept_mixed_classes: true,
          method: "fmeca",
        }),
      }),
    );
    expect(await screen.findByTestId("probe-path")).toHaveTextContent("/reliability/fmeca");
  });

  it("ticks the equipment handed over, or says it could not be loaded", async () => {
    mockFleet();
    assetSvc.getAssetById.mockResolvedValueOnce({
      id: 11,
      asset_code: "P-102",
      class_id: 3,
      class_name: "Centrifugal pump",
    });
    const { unmount } = render(
      <MemoryRouter initialEntries={["/reliability/new?equipment=11"]}>
        <RamsNewStudyPage />
      </MemoryRouter>,
    );
    // No method in the address: the flow starts on the question.
    fireEvent.click(await screen.findByTestId("rams-choice-weibull"));
    fireEvent.click(screen.getByRole("button", { name: /Next/ }));
    expect(await screen.findByText("1 asset ticked")).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: "Select P-102" })).toBeChecked();
    await waitFor(() =>
      expect(mockInvoke).toHaveBeenCalledWith("get_reliability_fleet_view", {
        filter: expect.objectContaining({ equipment_class_id: 3 }),
      }),
    );
    unmount();

    assetSvc.getAssetById.mockRejectedValueOnce({ code: "NOT_FOUND", message: "x" });
    render(
      <MemoryRouter initialEntries={["/reliability/new?method=rcm&equipment=99"]}>
        <RamsNewStudyPage />
      </MemoryRouter>,
    );
    expect(
      await screen.findByText("The equipment handed over could not be loaded"),
    ).toBeInTheDocument();
  });
});

describe("RamsBadActorsPage (L2-17 / L2-23)", () => {
  function mountRanking(entry = "/reliability/bad-actors") {
    mockFleet();
    render(
      <MemoryRouter initialEntries={[entry]}>
        <Routes>
          <Route path="/reliability/bad-actors" element={<RamsBadActorsPage />} />
          <Route path="/reliability/new" element={<p>new study</p>} />
        </Routes>
        <LocationProbe />
      </MemoryRouter>,
    );
  }

  it("shows the 10 with the most downtime by default, with the Pareto", async () => {
    mountRanking();
    expect(await screen.findAllByText("P-101")).not.toHaveLength(0);
    expect(mockInvoke).toHaveBeenCalledWith("get_reliability_fleet_view", {
      filter: expect.objectContaining({ sort_by: "downtime", sort_desc: true, limit: 10 }),
    });
    expect(screen.getByRole("img", { name: "Downtime hours Pareto by asset" })).toBeInTheDocument();
  });

  it("sorts by a column on the backend and reverses on a second click", async () => {
    mountRanking();
    expect(await screen.findAllByText("P-101")).not.toHaveLength(0);
    const failuresSort = () => {
      const header = screen
        .getAllByRole("columnheader")
        .find((h) => /Failures|Failur/.test(h.textContent ?? ""));
      if (!header) throw new Error("failures column header not found");
      return within(header).getByRole("button");
    };
    fireEvent.click(failuresSort());
    await waitFor(() =>
      expect(mockInvoke).toHaveBeenCalledWith("get_reliability_fleet_view", {
        filter: expect.objectContaining({ sort_by: "failures", sort_desc: true }),
      }),
    );
    expect(await screen.findByText(/sort=failures/)).toBeInTheDocument();
    fireEvent.click(failuresSort());
    await waitFor(() =>
      expect(mockInvoke).toHaveBeenCalledWith("get_reliability_fleet_view", {
        filter: expect.objectContaining({ sort_by: "failures", sort_desc: false }),
      }),
    );
  });

  it("offers the 10 most costly and the whole ranking", async () => {
    mountRanking();
    expect(await screen.findAllByText("P-101")).not.toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "10 most costly" }));
    await waitFor(() =>
      expect(mockInvoke).toHaveBeenCalledWith("get_reliability_fleet_view", {
        filter: expect.objectContaining({ sort_by: "cost", sort_desc: true, limit: 10 }),
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Whole ranking" }));
    await waitFor(() =>
      expect(mockInvoke).toHaveBeenCalledWith("get_reliability_fleet_view", {
        filter: expect.objectContaining({ limit: 50 }),
      }),
    );
  });

  it("shows the cost and share, and starts a study on a row with Analyse", async () => {
    mountRanking();
    expect(await screen.findAllByText("P-101")).not.toHaveLength(0);
    expect(screen.getByRole("columnheader", { name: /Cost/ })).toBeInTheDocument();
    expect(screen.getAllByText(/60[.,]7\s?%/).length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole("button", { name: "Analyse P-101 in a new study" }));
    expect(await screen.findByText("new study")).toBeInTheDocument();
    // The study keeps the period of the ranking the row was read on.
    expect(screen.getByText("?equipment=10&months=12")).toBeInTheDocument();
  });

  it("explains an empty period instead of showing an empty table", async () => {
    mockFleet({
      ...fleetView,
      rows: [],
      total_rows: 0,
      kpis: { ...fleetView.kpis, failure_count: 0, data_quality: null },
    });
    render(
      <MemoryRouter>
        <RamsBadActorsPage />
      </MemoryRouter>,
    );
    expect((await screen.findAllByText("No failures in the period")).length).toBeGreaterThan(0);
  });
});

describe("RamsIndicatorsPage", () => {
  it("states each definition, names the filter and gives the figures per class", async () => {
    mockFleet();
    render(
      <MemoryRouter initialEntries={["/reliability/indicators?site=1"]}>
        <RamsIndicatorsPage />
      </MemoryRouter>,
    );
    expect(await screen.findByText("Operational availability — Main plant")).toBeInTheDocument();
    expect(screen.getByText("96.4")).toBeInTheDocument();
    expect(screen.getAllByText("2,310").length).toBeGreaterThan(0);
    expect(
      screen.getByText(
        "all unplanned failures, Last 12 months, operating hours: 2 equipment / calendar: 1 · 2 excluded: outside service period · 1 excluded (all periods): failure date missing",
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        "from work start to work-order close, or from failure to back in service for imported records; Last 12 months, in clock hours · 2 excluded: back-in-service time missing",
      ),
    ).toBeInTheDocument();
    expect(screen.getByText("Mean repair person-hours")).toBeInTheDocument();
    expect(
      screen.getByText(
        "Last 12 months; complete = mode + cause + mechanism; 1 without mode, 1 without cause, 2 without mechanism",
      ),
    ).toBeInTheDocument();
    expect(screen.getByTestId("rams-calculated-at")).toHaveTextContent(/Calculated on/);
    expect(await screen.findByRole("button", { name: "Centrifugal pump" })).toBeInTheDocument();
    expect(mockInvoke).toHaveBeenCalledWith("get_reliability_fleet_view", {
      filter: expect.objectContaining({ equipment_class_id: 3, org_node_id: 1 }),
    });
  });

  it("gives counts only on a window too short for the MTBF", async () => {
    mockFleet({
      ...fleetView,
      kpis: {
        ...fleetView.kpis,
        window_too_short: true,
        mtbf_hours: null,
        mttr_hours: null,
        mean_active_repair_hours: null,
        availability_operational: null,
      },
    });
    render(
      <MemoryRouter>
        <RamsIndicatorsPage />
      </MemoryRouter>,
    );
    expect(await screen.findByText("Mean repair person-hours")).toBeInTheDocument();
    expect(screen.getAllByText("period too short for the MTBF (under 90 days)").length).toBe(4);
  });
});

describe("RamsStudiesPage", () => {
  it("searches the saved studies and renames one (L2-13)", async () => {
    const other = {
      ...study,
      id: 8,
      title: "Crane hoist",
      assets: study.assets.slice(0, 1).map((a) => ({ ...a, asset_code: "PR-1" })),
    };
    mockInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === "list_reliability_studies") return [study, other];
      if (cmd === "update_reliability_study") return { ...study, title: "Pump bearings" };
      throw new Error(`unexpected ${cmd}`);
    });
    render(
      <MemoryRouter>
        <RamsStudiesPage />
      </MemoryRouter>,
    );
    expect(await screen.findByText("Crane hoist")).toBeInTheDocument();
    const search = screen.getByLabelText("Name, equipment or mode");
    fireEvent.change(search, { target: { value: "pr-1" } });
    await waitFor(() => expect(screen.queryByText(study.title)).not.toBeInTheDocument());
    expect(screen.getByText("Crane hoist")).toBeInTheDocument();
    fireEvent.change(search, { target: { value: "nothing like it" } });
    expect(await screen.findByText('No study matches "nothing like it".')).toBeInTheDocument();
    fireEvent.change(search, { target: { value: "" } });
    await waitFor(() => expect(screen.getByText(study.title)).toBeInTheDocument());

    fireEvent.click(screen.getByRole("button", { name: `Rename the study ${study.title}` }));
    const dialog = await screen.findByRole("dialog");
    const name = within(dialog).getByLabelText("Study name");
    expect(name).toHaveValue(study.title);
    fireEvent.change(name, { target: { value: "  " } });
    expect(within(dialog).getByRole("button", { name: "Rename" })).toBeDisabled();
    fireEvent.change(name, { target: { value: "Pump bearings" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Rename" }));
    await waitFor(() =>
      expect(mockInvoke).toHaveBeenCalledWith("update_reliability_study", {
        input: { id: 7, expected_row_version: 2, title: "Pump bearings" },
      }),
    );
  });
});

function LocationProbe() {
  const location = useLocation();
  return (
    <>
      <p data-testid="probe-path">{location.pathname}</p>
      <p>{location.search}</p>
    </>
  );
}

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

describe("StudyDataStep", () => {
  it("excludes a record only with a reason and applies the request time", async () => {
    mockInvoke.mockResolvedValue(dataset);
    const changed = vi.fn();
    render(
      <MemoryRouter>
        <StudyDataStep dataset={dataset} editable onChanged={changed} onNext={vi.fn()} />
      </MemoryRouter>,
    );
    expect(screen.getByText("OT-2025-0412: failure time = repair start")).toBeInTheDocument();
    expect(screen.getByText("Request DI-2025-0388 was raised 31 h earlier.")).toBeInTheDocument();
    expect(screen.getByText("Readings cover 98 % of the period.")).toBeInTheDocument();
    expect(
      screen.getByText("To confirm: did this preventive work replace the part?"),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("checkbox", { name: "Use OT-2025-0412 in the analysis" }));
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

    fireEvent.click(screen.getByRole("button", { name: "Use the request time" }));
    await waitFor(() =>
      expect(mockInvoke).toHaveBeenCalledWith("set_reliability_study_record", {
        input: { study_id: 7, record_key: "failure:1", action: "use_di_time", reason: null },
      }),
    );
    fireEvent.click(screen.getByRole("checkbox", { name: "Use OT-2025-0310 in the analysis" }));
    await waitFor(() =>
      expect(mockInvoke).toHaveBeenCalledWith("set_reliability_study_record", {
        input: { study_id: 7, record_key: "pm:52", action: "include", reason: null },
      }),
    );
    expect(changed).toHaveBeenCalled();
  });
});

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

describe("StudyLifeStep", () => {
  it("reads the fit, compares with the PM plan and proposes the optimal interval", async () => {
    mockInvoke.mockResolvedValue(fitAnalysis);
    const decide = vi.fn();
    render(
      <StudyLifeStep
        study={study}
        editable
        datasetVersion="v1"
        onStudyChanged={vi.fn()}
        onDecide={decide}
        onGoData={vi.fn()}
      />,
    );
    expect(await screen.findByText("3.04")).toBeInTheDocument();
    expect(screen.getByText("90 %: 1.90 – 4.80")).toBeInTheDocument();
    expect(screen.getByText("Wear-out (β > 1)")).toBeInTheDocument();
    expect(
      screen.getByText(/Plan PM-PMP-014 replaces them at 6,000 h, after half of the failures./),
    ).toBeInTheDocument();
    expect(screen.getByText("Defaults of class Centrifugal pump.")).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "Weibull probability plot" })).toBeInTheDocument();
    expect(screen.getByText("Proposed: replacement at 1,900 h")).toBeInTheDocument();
    expect(mockInvoke).toHaveBeenCalledWith("get_reliability_study_life_analysis", {
      input: { study_id: 7, planned_cost: null, failure_cost: null, pm_plan_id: null },
    });
    fireEvent.click(screen.getByRole("button", { name: "Record this decision" }));
    expect(decide).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "pm_interval", pmPlanId: 14, intervalHours: 1900 }),
    );
  });

  it("keeps the cost and decision buttons visible but disabled, with the right they need (L2-24)", async () => {
    mockInvoke.mockResolvedValue(fitAnalysis);
    deniedRights = [P.RAM_ANALYZE];
    try {
      render(
        <StudyLifeStep
          study={study}
          editable={false}
          datasetVersion="v1"
          onStudyChanged={vi.fn()}
          onDecide={vi.fn()}
          onGoData={vi.fn()}
        />,
      );
      expect(await screen.findByText("3.04")).toBeInTheDocument();
      const save = screen.getByRole("button", { name: "Save the costs" });
      expect(save).toBeDisabled();
      expect(save).toHaveAttribute("title", expect.stringMatching(/^Right required: /));
      const record = screen.getByRole("button", { name: "Record this decision" });
      expect(record).toBeDisabled();
      expect(record).toHaveAttribute("title", expect.stringMatching(/^Right required: /));
      expect(screen.getByRole("note")).toHaveTextContent(/^Read-only: /);
    } finally {
      deniedRights = [];
    }
  });

  it("recommends no interval when wear-out is not shown, consistent with the reading (L2-12)", async () => {
    mockInvoke.mockResolvedValue({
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
    render(
      <StudyLifeStep
        study={study}
        editable
        datasetVersion="v1"
        onStudyChanged={vi.fn()}
        onDecide={vi.fn()}
        onGoData={vi.fn()}
      />,
    );
    expect(
      await screen.findByText(/wear-out is not shown\. No replacement interval is recommended/),
    ).toBeInTheDocument();
    expect(screen.queryByText(/^Proposed: replacement at/)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Record this decision" })).not.toBeInTheDocument();
    // The note can be printed or exported.
    expect(screen.getByRole("button", { name: "Export the note" })).toBeInTheDocument();
  });

  it("explains why no fit is shown when failures are too few", async () => {
    mockInvoke.mockResolvedValue({
      ...fitAnalysis,
      n_failures: 3,
      fit: null,
      fit_issue: "not_enough_failures",
      cost: null,
      band: [],
      curve: [],
    });
    render(
      <StudyLifeStep
        study={study}
        editable
        datasetVersion="v1"
        onStudyChanged={vi.fn()}
        onDecide={vi.fn()}
        onGoData={vi.fn()}
      />,
    );
    expect(await screen.findByText("Not enough failures")).toBeInTheDocument();
    expect(screen.getByText(/at least 5 failures in use \(currently 3\)/)).toBeInTheDocument();
  });
});
