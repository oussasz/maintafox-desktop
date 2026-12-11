import { describe, expect, it } from "vitest";

import { riskLevelBars } from "../supplier-sourcing";

describe("riskLevelBars", () => {
  it("maps risk levels to 3 / 2 / 1 bars, case-insensitively", () => {
    expect(riskLevelBars("HIGH")).toBe(3);
    expect(riskLevelBars("MEDIUM")).toBe(2);
    expect(riskLevelBars("LOW")).toBe(1);
    expect(riskLevelBars("high")).toBe(3);
  });

  it("shows one bar for a missing or unknown level", () => {
    expect(riskLevelBars(null)).toBe(1);
    expect(riskLevelBars(undefined)).toBe(1);
    expect(riskLevelBars("SEVERE")).toBe(1);
  });
});
