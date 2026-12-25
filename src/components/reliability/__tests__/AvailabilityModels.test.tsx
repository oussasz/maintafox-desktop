import { describe, expect, it } from "vitest";

import enReliability from "@/i18n/locale-data/en/reliability.json";
import frReliability from "@/i18n/locale-data/fr/reliability.json";
import type { EquipmentLife } from "@/services/reliability-model-service";

import {
  constantRateWarning,
  inputsKey,
  studyPeriodHours,
  templateArchitecture,
  unitTimesFrom,
} from "../study/availability-defaults";

const pump: EquipmentLife = {
  equipment_id: 10,
  asset_code: "P-101",
  asset_name: "Feed pump",
  failures: 4,
  mtbf_failures: 4,
  hours: 8760,
  mtbf_hours: 2190,
  observed_too_short: false,
  mttr_hours: 6,
  mean_down_time_hours: 30,
  calendar_basis: true,
};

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
