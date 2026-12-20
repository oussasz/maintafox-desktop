import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import enReliability from "@/i18n/locale-data/en/reliability.json";
import frReliability from "@/i18n/locale-data/fr/reliability.json";
import type { SifInput } from "@/services/reliability-model-service";

import { inputsKey } from "../study/availability-defaults";
import {
  type SifForm,
  buildSifInput,
  formFromInput,
  newSifForm,
  newSubsystem,
  subsystemProblems,
} from "../study/sil-defaults";

function lookup(catalog: unknown, key: string): string | undefined {
  const value = key
    .split(".")
    .reduce<unknown>(
      (node, part) => (node as Record<string, unknown> | undefined)?.[part],
      catalog,
    );
  return typeof value === "string" ? value : undefined;
}

const names = { sensors: "Sensors", logic: "Logic solver", finals: "Final elements" };

/** A complete function typed in the form. */
function filledForm(): SifForm {
  const f = newSifForm(names);
  f.missionHours = 87_600;
  f.subsystems = f.subsystems.map((s) => ({ ...s, lambdaDFit: 500, dcPct: 60 }));
  return f;
}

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
