import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import enCommon from "@/i18n/en/common.json";
import enReliability from "@/i18n/locale-data/en/reliability.json";
import type * as Svc from "@/services/reliability-model-service";
import type { SifResult, SystemModel } from "@/services/reliability-model-service";
import { P } from "@shared/rbac/permissions.generated";

const mocks = vi.hoisted(() => ({ get: vi.fn(), save: vi.fn(), compute: vi.fn() }));

vi.mock("@/services/reliability-model-service", async (orig) => ({
  ...(await orig<typeof Svc>()),
  getReliabilityStudySystemModel: mocks.get,
  saveStudySif: mocks.save,
  computeSif: mocks.compute,
}));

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
function translate(key: string, opts?: Record<string, unknown>): string {
  const value = lookup(enReliability, key);
  if (value == null) {
    if (opts && "defaultValue" in opts) return String(opts["defaultValue"]);
    throw new Error(`missing reliability i18n key: ${key}`);
  }
  return value.replace(/\{\{(\w+)\}\}/g, (_, n: string) => String(opts?.[n] ?? ""));
}
function translateCommon(key: string, opts?: Record<string, unknown>): string {
  const value = lookup(enCommon, key) ?? key;
  return value.replace(/\{\{(\w+)\}\}/g, (_, n: string) => String(opts?.[n] ?? ""));
}
vi.mock("react-i18next", () => ({
  useTranslation: (ns?: string) => ({
    t: ns === "reliability" ? translate : translateCommon,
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

import { SilPane } from "../SilPane";
import { inputOf, storedLayout } from "../sil-doc";
import { draftFromModel } from "../sil-doc";
import { type SilNames, useSilWorkspace } from "../useSilWorkspace";

const names: SilNames = { sensors: "Sensors", logic: "Logic solver", finals: "Final elements" };

const answer: SifResult = {
  demand_mode: "low",
  mission_time_hours: 87_600,
  pfd_avg: 4.1e-3,
  pfd_max: 8.2e-3,
  pfh: 2e-7,
  risk_reduction_factor: 243.9,
  iec_simplified: { pfd_avg: 4.0e-3, pfh: 2e-7 },
  probability_sil: 2,
  architecture_sil: 1,
  systematic_capability: 2,
  achieved_sil: 1,
  target_sil: 2,
  meets_target: false,
  subsystems: ["Sensors", "Logic solver", "Final elements"].map((name) => ({
    name,
    voting_m: 1,
    channels_n: 1,
    hardware_fault_tolerance: 0,
    pfd_avg: 1.4e-3,
    pfd_max: 2.7e-3,
    pfh: 2e-7,
    contribution: 1 / 3,
    safe_failure_fraction: null,
    architecture_sil: null,
    iec_simplified: { pfd_avg: 1.3e-3, pfh: 2e-7 },
    iec_not_applicable: null,
    notes: ["SIL_SFF_UNKNOWN"],
  })),
  curve: [
    { t_hours: 0, pfd: 0 },
    { t_hours: 8760, pfd: 8.2e-3 },
    { t_hours: 8760, pfd: 0 },
    { t_hours: 87_600, pfd: 8.2e-3 },
  ],
  notes: ["SIL_ARCHITECTURE_NOT_CHECKED"],
};

const model = (sif: unknown = null, editable = true) =>
  ({
    study_id: 7,
    mission_hours: 8760,
    time_basis: "calendar",
    fit: null,
    fit_beta_ci: null,
    study_mttr_hours: null,
    equipment: [],
    rbd: null,
    fta: null,
    markov: null,
    petri: null,
    sif,
    editable,
  }) as unknown as SystemModel;

/** A complete saved function, with its result. */
function storedSif(over: Partial<SifResult> = {}) {
  const d = draftFromModel(null, names);
  const filled = {
    ...d,
    form: {
      ...d.form,
      missionHours: 87_600,
      subsystems: d.form.subsystems.map((s) => ({ ...s, lambdaDFit: 500, dcPct: 60 })),
    },
  };
  return {
    input: inputOf(filled),
    result: { ...answer, ...over },
    saved_at: "2026-12-11T09:00:00Z",
    workspace: storedLayout(filled),
  };
}

function Harness({ editable = true }: { editable?: boolean }) {
  const canSave = editable && !deniedRights.includes(P.RAM_ANALYZE);
  const sil = useSilWorkspace(7, editable, canSave, true, names);
  return (
    <SilPane
      sil={sil}
      editable={editable}
      fitSignal={0}
      zoomSignal={{ step: 1, n: 0 }}
      hint={null}
      onHint={vi.fn()}
    />
  );
}

/** Picks a box of the chain (a press on it, as the canvas reads it). */
function pick(name: RegExp) {
  const box = screen.getByLabelText(name);
  fireEvent.pointerDown(box, { button: 0, pointerId: 1 });
  fireEvent.pointerUp(box, { button: 0, pointerId: 1 });
}

beforeAll(() => {
  // jsdom has no pointer capture.
  HTMLElement.prototype.setPointerCapture = () => {};
});

beforeEach(() => {
  vi.clearAllMocks();
  deniedRights = [];
  mocks.compute.mockResolvedValue(answer);
  mocks.save.mockImplementation(async () => model());
});

describe("SilPane", () => {
  it("draws the chain, computes once the failure data are typed, then saves it with the study", async () => {
    mocks.get.mockResolvedValue(model());
    render(<Harness />);
    expect(await screen.findByLabelText(/^Sensors — 1oo1/)).toBeInTheDocument();
    expect(screen.getByLabelText(/^Logic solver — 1oo1/)).toBeInTheDocument();
    expect(screen.getByLabelText(/^Final elements — 1oo1/)).toBeInTheDocument();
    expect(screen.getByText("Function to complete")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "10 years" }));
    for (const name of [/^Sensors — 1oo1/, /^Logic solver — 1oo1/, /^Final elements — 1oo1/]) {
      pick(name);
      fireEvent.change(screen.getByLabelText(/^Dangerous λD per channel \(FIT\)/), {
        target: { value: "500" },
      });
      fireEvent.change(screen.getByLabelText(/^Diagnostic coverage \(%\)/), {
        target: { value: "60" },
      });
    }

    await waitFor(() =>
      expect(mocks.compute).toHaveBeenCalledWith(
        expect.objectContaining({
          demand_mode: "low",
          mission_time_hours: 87_600,
          route: "route1h",
          subsystems: expect.arrayContaining([
            expect.objectContaining({
              name: "Sensors",
              voting_m: 1,
              channels_n: 1,
              proof_test_interval_hours: 8760,
              beta: 0,
            }),
          ]),
        }),
      ),
    );
    await waitFor(() => expect(screen.getByText("Calculated")).toBeInTheDocument());
    // The result shows under each box.
    expect(screen.getByLabelText(/^Sensors — 1oo1/).textContent).toContain("1oo1");

    fireEvent.click(screen.getByRole("tab", { name: "Results" }));
    expect(await screen.findByText("SIL 1 reached, below the target SIL 2")).toBeInTheDocument();
    expect(
      screen.getByText("Architecture not checked for at least one subsystem: no SIL is claimed."),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: "PFD of the function over the mission" }),
    ).toBeInTheDocument();

    await waitFor(
      () =>
        expect(mocks.save).toHaveBeenCalledWith({
          study_id: 7,
          sif: expect.objectContaining({ route: "route1h" }),
          workspace: expect.objectContaining({ version: 1 }),
        }),
      { timeout: 4000 },
    );
  });

  it("adds a subsystem with the palette and lets the analyst reorder it", async () => {
    mocks.get.mockResolvedValue(model());
    render(<Harness />);
    await screen.findByLabelText(/^Sensors — 1oo1/);
    fireEvent.click(screen.getByRole("button", { name: /^Subsystem \(/ }));
    fireEvent.pointerDown(screen.getByRole("application"), {
      button: 0,
      pointerId: 1,
      clientX: 600,
      clientY: 200,
    });
    expect(await screen.findByLabelText(/^Subsystem 4 — 1oo1/)).toBeInTheDocument();
    const form = screen.getByRole("region", { name: /^4\. Subsystem 4/ });
    expect(within(form).getByRole("button", { name: "Move later in the chain" })).toBeDisabled();
    fireEvent.click(within(form).getByRole("button", { name: "Move earlier in the chain" }));
    expect(screen.getByRole("region", { name: /^3\. Subsystem 4/ })).toBeInTheDocument();
    fireEvent.click(within(form).getByRole("button", { name: /^Remove Subsystem 4/ }));
    await waitFor(() => expect(screen.queryByLabelText(/^Subsystem 4 — 1oo1/)).toBeNull());
  });

  it("shows the stored result of a validated study without computing again", async () => {
    mocks.get.mockResolvedValue(model(storedSif({ target_sil: null, meets_target: null }), false));
    render(<Harness editable={false} />);
    await screen.findByLabelText(/^Sensors — 1oo1/);
    fireEvent.click(screen.getByRole("tab", { name: "Results" }));
    expect(await screen.findByText("SIL reached: SIL 1")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "10 years" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Remove from the study" })).not.toBeInTheDocument();
    await act(async () => {
      await new Promise((res) => setTimeout(res, 400));
    });
    expect(mocks.compute).not.toHaveBeenCalled();
  });

  it("says when a validated study has no safety function", async () => {
    mocks.get.mockResolvedValue(model(null, false));
    render(<Harness editable={false} />);
    expect(await screen.findByText("No safety function")).toBeInTheDocument();
  });

  it("keeps the removal disabled without the analysis right", async () => {
    deniedRights = [P.RAM_ANALYZE];
    mocks.get.mockResolvedValue(model(storedSif()));
    render(<Harness />);
    expect(await screen.findByRole("button", { name: "Remove from the study" })).toBeDisabled();
    expect(screen.getByRole("note")).toBeInTheDocument();
    await act(async () => {
      await new Promise((res) => setTimeout(res, 400));
    });
    expect(mocks.save).not.toHaveBeenCalled();
  });

  it("takes the function off the study", async () => {
    mocks.get.mockResolvedValue(model(storedSif()));
    render(<Harness />);
    fireEvent.click(await screen.findByRole("button", { name: "Remove from the study" }));
    await waitFor(() => expect(mocks.save).toHaveBeenCalledWith({ study_id: 7, sif: null }));
  });
});
