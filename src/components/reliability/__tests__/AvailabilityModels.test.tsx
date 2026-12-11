import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import enCommon from "@/i18n/en/common.json";
import enReliability from "@/i18n/locale-data/en/reliability.json";
import frReliability from "@/i18n/locale-data/fr/reliability.json";
import type { EquipmentLife, SystemModel } from "@/services/reliability-model-service";
import type { ReliabilityStudy } from "@/services/reliability-study-service";
import { mockInvoke } from "@/test/mocks/tauri";
import { P } from "@shared/rbac/permissions.generated";

import { AvailabilityMarkovTool } from "../study/AvailabilityMarkovTool";
import { RedundancyPetriTool } from "../study/RedundancyPetriTool";
import {
  constantRateWarning,
  inputsKey,
  studyPeriodHours,
  templateArchitecture,
  unitTimesFrom,
} from "../study/availability-defaults";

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
  title: "P-101, P-102",
  period_start: "2026-01-01T00:00:00Z",
  period_end: "2026-02-01T00:00:00Z",
} as ReliabilityStudy;

const pump: EquipmentLife = {
  equipment_id: 10,
  asset_code: "P-101",
  asset_name: "Feed pump",
  failures: 4,
  hours: 8760,
  mtbf_hours: 2190,
  mttr_hours: 6,
  mean_down_time_hours: 30,
  calendar_basis: true,
};

function model(over: Partial<SystemModel> = {}): SystemModel {
  return {
    study_id: 7,
    mission_hours: 8760,
    time_basis: "calendar",
    fit: [2.2, 2400],
    fit_beta_ci: [1.5, 3.1],
    study_mttr_hours: 6,
    equipment: [pump],
    rbd: null,
    fta: null,
    markov: null,
    petri: null,
    editable: true,
    ...over,
  } as SystemModel;
}

const markovAnswer = {
  chain: {
    states: [
      { id: "f0", label: "0", up: true },
      { id: "f1", label: "1", up: true },
      { id: "f2", label: "2", up: false },
    ],
    transitions: [
      { from: "f0", to: "f1", rate_per_hour: 0.00092 },
      { from: "f1", to: "f2", rate_per_hour: 0.00046 },
      { from: "f1", to: "f0", rate_per_hour: 0.0333 },
      { from: "f2", to: "f1", rate_per_hour: 0.0333 },
    ],
  },
  solution: {
    states: [
      { id: "f0", label: "0", up: true, probability: 0.9718 },
      { id: "f1", label: "1", up: true, probability: 0.0268 },
      { id: "f2", label: "2", up: false, probability: 0.0004 },
    ],
    availability: 0.9996,
    failures_per_year: 0.108,
    mean_up_time_hours: 81000,
    mean_down_time_hours: 30,
  },
  unavailability_hours_per_year: 3.5,
};

beforeEach(() => {
  deniedRights = [];
  mockInvoke.mockReset();
});

describe("availability helpers", () => {
  it("takes the down time off a calendar MTBF, keeps an operating MTBF", () => {
    expect(unitTimesFrom(pump)).toEqual({ up: 2160, down: 30 });
    expect(unitTimesFrom({ ...pump, calendar_basis: false })).toEqual({ up: 2190, down: 30 });
    expect(unitTimesFrom({ ...pump, mtbf_hours: null })).toEqual({ up: null, down: 30 });
  });

  it("builds each template's architecture and keeps β and start failure to their mode", () => {
    expect(templateArchitecture("standby", 2, 0.05, 0.1)).toEqual({
      mode: "standby",
      units: 2,
      required: 1,
      crews: 2,
      start_failure: 0.05,
      common_cause_beta: 0,
    });
    expect(templateArchitecture("two_of_three", 1, 0.05, 0.1)).toMatchObject({
      units: 3,
      required: 2,
      start_failure: 0,
      common_cause_beta: 0.1,
    });
    expect(templateArchitecture("custom", 1, 0, 0)).toBeNull();
  });

  it("warns on constant rates only for a redundancy whose β bounds exclude 1", () => {
    expect(constantRateWarning("active_1oo2", [1.5, 3.1])).toBe(true);
    expect(constantRateWarning("active_1oo2", [0.8, 1.6])).toBe(false);
    expect(constantRateWarning("single", [1.5, 3.1])).toBe(false);
    expect(constantRateWarning("standby", null)).toBe(false);
  });

  it("defaults the mission to the study period, or one year", () => {
    expect(studyPeriodHours("2026-01-01T00:00:00Z", "2026-02-01T00:00:00Z")).toBe(744);
    expect(studyPeriodHours(null, null)).toBe(8760);
  });

  it("compares inputs without float noise", () => {
    expect(inputsKey({ p: (0.05 * 100) / 100 })).toBe(inputsKey({ p: 0.05 }));
    expect(inputsKey({ a: undefined })).toBe(inputsKey({ a: null }));
  });

  it("has the same availability texts in French and English", () => {
    const keys = (o: unknown, p = ""): string[] =>
      typeof o === "object" && o != null
        ? Object.entries(o).flatMap(([k, v]) => keys(v, `${p}${k}.`))
        : [p];
    expect(keys(frReliability.rams.availability)).toEqual(keys(enReliability.rams.availability));
  });
});

describe("AvailabilityMarkovTool", () => {
  it("fills the unit times from the study equipment, computes, then saves with the study", async () => {
    const onSaved = vi.fn();
    mockInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === "evaluate_reliability_availability_markov") return markovAnswer;
      if (cmd === "save_reliability_study_availability_models") return model();
      throw new Error(`unexpected ${cmd}`);
    });
    render(<AvailabilityMarkovTool study={study} model={model()} editable onSaved={onSaved} />);
    fireEvent.click(screen.getByRole("button", { name: "2 in parallel (1 is enough)" }));

    await waitFor(() =>
      expect(mockInvoke).toHaveBeenCalledWith("evaluate_reliability_availability_markov", {
        input: {
          template: "active_1oo2",
          architecture: {
            mode: "active",
            units: 2,
            required: 1,
            crews: 1,
            start_failure: 0,
            common_cause_beta: 0,
          },
          times: { mean_up_hours: 2160, mean_down_hours: 30 },
          source_equipment_id: 10,
        },
      }),
    );
    expect(await screen.findByText("Inherent availability")).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "State diagram" })).toBeInTheDocument();
    // β bounds of the study fit exclude 1: the constant-rate warning shows.
    expect(screen.getByText(/failures are not at a constant rate/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Save with the study" }));
    await waitFor(() =>
      expect(mockInvoke).toHaveBeenCalledWith("save_reliability_study_availability_models", {
        input: expect.objectContaining({
          study_id: 7,
          markov: expect.objectContaining({ template: "active_1oo2" }),
        }),
      }),
    );
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
  });

  it("shows the stored result of a validated study without computing again", async () => {
    const saved = {
      model_id: 3,
      row_version: 1,
      title: "Markov",
      spec: {
        template: "active_1oo2" as const,
        architecture: {
          mode: "active" as const,
          units: 2,
          required: 1,
          crews: 1,
          start_failure: 0,
          common_cause_beta: 0,
        },
        times: { mean_up_hours: 2160, mean_down_hours: 30 },
        custom: null,
        source_equipment_id: 10,
      },
      result: markovAnswer,
      source: {
        captured_at: "2026-12-01T10:00:00Z",
        period_start: "2026-01-01",
        period_end: "2026-02-01",
        equipment_id: 10,
        asset_code: "P-101",
        asset_name: "Feed pump",
        failures: 4,
        hours: 8760,
        mtbf_hours: 2190,
        mean_down_time_hours: 30,
        calendar_basis: true,
        fit: null,
      },
      saved_at: "2026-12-01T10:00:00Z",
    };
    render(
      <AvailabilityMarkovTool
        study={study}
        model={model({ markov: saved, editable: false })}
        editable={false}
        onSaved={vi.fn()}
      />,
    );
    expect(await screen.findByText("Inherent availability")).toBeInTheDocument();
    expect(screen.getByText(/values from P-101 — Feed pump/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Save with the study" })).toBeNull();
    expect(mockInvoke).not.toHaveBeenCalled();
  });

  it("says so when a validated study has no Markov model", () => {
    render(
      <AvailabilityMarkovTool
        study={study}
        model={model({ editable: false })}
        editable={false}
        onSaved={vi.fn()}
      />,
    );
    expect(screen.getByText("No Markov model")).toBeInTheDocument();
  });

  it("keeps saving off without the analysis right", async () => {
    deniedRights = [P.RAM_ANALYZE];
    mockInvoke.mockResolvedValue(markovAnswer);
    render(<AvailabilityMarkovTool study={study} model={model()} editable onSaved={vi.fn()} />);
    expect(await screen.findByText("Inherent availability")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save with the study" })).toBeDisabled();
  });
});

describe("RedundancyPetriTool", () => {
  it("simulates the study fit with the fixed seed and shows the Markov reference", async () => {
    mockInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === "simulate_reliability_redundancy")
        return {
          trials: 2000,
          seed: 20261210,
          mission_hours: 744,
          availability: { mean: 0.9991, p05: 0.995, p50: 1, p95: 1 },
          system_failures: { mean: 0.02, p05: 0, p50: 0, p95: 0 },
          downtime_hours: { mean: 0.6, p05: 0, p50: 0, p95: 0 },
          failures_per_year: 0.21,
          mean_down_time_hours: 28,
          mission_reliability: 0.98,
          crew_occupancy: 0.03,
          waiting_share: 0.001,
          unit_failures: 0.6,
          failed_starts: 0,
          markov_reference: { availability: 0.9992, failures_per_year: 0.2 },
        };
      throw new Error(`unexpected ${cmd}`);
    });
    render(<RedundancyPetriTool study={study} model={model()} editable onSaved={vi.fn()} />);
    expect(screen.getByRole("img", { name: "Petri net" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Simulate" }));
    await waitFor(() =>
      expect(mockInvoke).toHaveBeenCalledWith("simulate_reliability_redundancy", {
        input: {
          architecture: {
            mode: "active",
            units: 2,
            required: 1,
            crews: 1,
            start_failure: 0,
            common_cause_beta: 0,
          },
          life: { kind: "weibull", beta: 2.2, eta: 2400 },
          mean_down_hours: 30,
          mission_hours: 744,
          trials: 2000,
          seed: 20261210,
          life_from_study_fit: true,
          source_equipment_id: null,
        },
      }),
    );
    expect(await screen.findByText(/Markov reference/)).toBeInTheDocument();
  });
});
