import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import enCommon from "@/i18n/en/common.json";
import enReliability from "@/i18n/locale-data/en/reliability.json";
import frReliability from "@/i18n/locale-data/fr/reliability.json";
import type { SifInput, SifResult, SystemModel } from "@/services/reliability-model-service";
import type { ReliabilityStudy } from "@/services/reliability-study-service";
import { mockInvoke } from "@/test/mocks/tauri";
import { P } from "@shared/rbac/permissions.generated";

import { SilTool } from "../study/SilTool";
import { inputsKey } from "../study/availability-defaults";
import {
  type SifForm,
  buildSifInput,
  formFromInput,
  newSifForm,
  newSubsystem,
  subsystemProblems,
} from "../study/sil-defaults";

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
  if (value == null) throw new Error(`missing reliability i18n key: ${key}`);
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

const study = {
  id: 7,
  title: "ESD",
  period_start: null,
  period_end: null,
} as unknown as ReliabilityStudy;

function model(over: Partial<SystemModel> = {}): SystemModel {
  return {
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
    sif: null,
    editable: true,
    ...over,
  } as SystemModel;
}

const names = { sensors: "Sensors", logic: "Logic solver", finals: "Final elements" };

/** A complete function typed in the form. */
function filledForm(): SifForm {
  const f = newSifForm(names);
  f.missionHours = 87_600;
  f.subsystems = f.subsystems.map((s) => ({ ...s, lambdaDFit: 500, dcPct: 60 }));
  return f;
}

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

beforeEach(() => {
  mockInvoke.mockReset();
  deniedRights = [];
});

describe("sil-defaults", () => {
  it("leaves failure data empty and builds nothing until they are typed", () => {
    const f = newSifForm(names);
    expect(f.subsystems.map((s) => s.name)).toEqual(["Sensors", "Logic solver", "Final elements"]);
    expect(f.subsystems.every((s) => s.lambdaDFit == null && s.dcPct == null)).toBe(true);
    expect(buildSifInput(f)).toBeNull();
    expect(buildSifInput(filledForm())).not.toBeNull();
  });

  it("converts FIT and percentages, and sends β only with redundancy", () => {
    const f = filledForm();
    f.subsystems[0] = { ...f.subsystems[0]!, n: 2, m: 1, betaPct: 10, betaDPct: 5 };
    f.subsystems[1] = { ...f.subsystems[1]!, betaPct: 10 };
    const input = buildSifInput(f);
    expect(input).not.toBeNull();
    const [sensors, logic] = input!.subsystems;
    expect(sensors!.lambda_d_per_hour).toBeCloseTo(5e-7, 15);
    expect(sensors!.diagnostic_coverage).toBeCloseTo(0.6, 12);
    expect(sensors!.beta).toBeCloseTo(0.1, 12);
    expect(sensors!.beta_d).toBeCloseTo(0.05, 12);
    expect(logic!.beta).toBe(0);
    expect(logic!.beta_d).toBe(0);
  });

  it("asks β for redundant subsystems and refuses intervals under 1 h", () => {
    const s = { ...newSubsystem("S"), lambdaDFit: 100, dcPct: 0, n: 2 };
    expect(subsystemProblems(s, 87_600)).toContain("beta");
    expect(subsystemProblems({ ...s, n: 1, testIntervalHours: 0.5 }, 87_600)).toContain(
      "testInterval",
    );
    expect(subsystemProblems({ ...s, n: 1, testIntervalHours: 100_000 }, 87_600)).toContain(
      "missionShorter",
    );
    expect(subsystemProblems({ ...s, n: 1, mrtHours: 9000 }, 87_600)).toContain("times");
  });

  it("gives back the same input from a saved function", () => {
    const f = filledForm();
    f.route = "route1h";
    f.subsystems[2] = {
      ...f.subsystems[2]!,
      n: 2,
      betaPct: 7.5,
      betaDPct: 3,
      lambdaSFit: 120.5,
      staggered: true,
      firstTests: [4380, 8760],
      elementType: "type_b",
      systematicCapability: 3,
    };
    const input = buildSifInput(f) as SifInput;
    expect(inputsKey(buildSifInput(formFromInput(input)))).toBe(inputsKey(input));
  });

  it("has FR and EN texts for every calculation note the engine can return", () => {
    const rust = readFileSync(
      resolve(__dirname, "../../../../src-tauri/src/reliability/sil.rs"),
      "utf8",
    );
    const codes = new Set(
      [...rust.matchAll(/"(SIL_[A-Z0-9_]+)"/g)]
        .map((m) => m[1]!)
        .filter((c) => !c.startsWith("SIL_MAX")),
    );
    expect(codes.size).toBeGreaterThan(10);
    for (const code of codes) {
      expect(lookup(enReliability, `rams.sil.notes.${code}`), code).toBeTruthy();
      expect(lookup(frReliability, `rams.sil.notes.${code}`), code).toBeTruthy();
    }
  });
});

describe("SilTool", () => {
  it("computes once the failure data are typed, then saves with the study", async () => {
    const onSaved = vi.fn();
    mockInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === "compute_reliability_sif") return answer;
      if (cmd === "save_reliability_study_sif") return model();
      throw new Error(`unexpected ${cmd}`);
    });
    render(<SilTool study={study} model={model()} editable onSaved={onSaved} />);
    expect(screen.getByText("Complete the marked fields to get the result.")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "10 years" }));
    for (const input of screen.getAllByLabelText(/^Dangerous λD per channel \(FIT\)/)) {
      fireEvent.change(input, { target: { value: "500" } });
    }
    for (const input of screen.getAllByLabelText(/^Diagnostic coverage \(%\)/)) {
      fireEvent.change(input, { target: { value: "60" } });
    }

    await waitFor(() =>
      expect(mockInvoke).toHaveBeenCalledWith("compute_reliability_sif", {
        input: expect.objectContaining({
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
      }),
    );
    expect(await screen.findByText("SIL 1 reached, below the target SIL 2")).toBeInTheDocument();
    expect(
      screen.getByText("Architecture not checked for at least one subsystem: no SIL is claimed."),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: "PFD of the function over the mission" }),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Save with the study" }));
    await waitFor(() =>
      expect(mockInvoke).toHaveBeenCalledWith("save_reliability_study_sif", {
        input: expect.objectContaining({
          study_id: 7,
          sif: expect.objectContaining({ route: "route1h" }),
        }),
      }),
    );
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
  });

  it("shows the stored result of a validated study without computing again", () => {
    const input = buildSifInput(filledForm()) as SifInput;
    render(
      <SilTool
        study={study}
        model={model({
          editable: false,
          // No target: the verdict is the SIL reached.
          sif: {
            input,
            result: { ...answer, target_sil: null, meets_target: null },
            saved_at: "2026-12-11T09:00:00Z",
          },
        })}
        editable={false}
        onSaved={vi.fn()}
      />,
    );
    expect(screen.getByText("SIL reached: SIL 1")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Save with the study" })).not.toBeInTheDocument();
    expect(mockInvoke).not.toHaveBeenCalled();
  });

  it("says when a validated study has no safety function", () => {
    render(
      <SilTool
        study={study}
        model={model({ editable: false })}
        editable={false}
        onSaved={vi.fn()}
      />,
    );
    expect(screen.getByText("No safety function")).toBeInTheDocument();
  });

  it("keeps the save button disabled without the analysis right", async () => {
    deniedRights = [P.RAM_ANALYZE];
    const input = buildSifInput(filledForm()) as SifInput;
    mockInvoke.mockResolvedValue(answer);
    render(
      <SilTool
        study={study}
        model={model({ sif: { input, result: answer, saved_at: "2026-12-11T09:00:00Z" } })}
        editable
        onSaved={vi.fn()}
      />,
    );
    expect(screen.getByRole("button", { name: "Save with the study" })).toBeDisabled();
    expect(screen.getByRole("note")).toBeInTheDocument();
  });
});
