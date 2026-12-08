import { describe, expect, it } from "vitest";

import { blockAvailability } from "../rbd-availability";

describe("blockAvailability", () => {
  it("settles near 1 / (1 + λ·MTTR) for an exponential block (λ = 1e-3 per hour, MTTR 10 h)", () => {
    const a = blockAvailability(1, 1000, 10, 8760, 24);
    expect(a).not.toBeNull();
    const last = (a as number[])[23] as number;
    // U = λ·MTTR / (1 + λ·MTTR) = 9,9·10⁻³
    expect(1 - last).toBeGreaterThan(0.0096);
    expect(1 - last).toBeLessThan(0.0102);
  });

  it("starts close to 1 and never exceeds it", () => {
    const a = blockAvailability(1, 1000, 10, 8760, 24) as number[];
    expect(a[0]).toBeLessThanOrEqual(1);
    expect(Math.min(...a)).toBeGreaterThan(0.98);
  });

  it("is much higher than the survival without repair over a long mission", () => {
    const a = blockAvailability(2, 3000, 12, 8760, 24) as number[];
    // without repair R(8760) = exp(−(8760/3000)²) ≈ 2·10⁻⁴
    expect(a[23] as number).toBeGreaterThan(0.95);
  });

  it("refuses values outside the model", () => {
    expect(blockAvailability(0, 1000, 10, 8760, 24)).toBeNull();
    expect(blockAvailability(1, 1000, -1, 8760, 24)).toBeNull();
    expect(blockAvailability(1, 1000, 10, 0, 24)).toBeNull();
  });
});
