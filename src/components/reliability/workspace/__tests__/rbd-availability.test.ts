import { describe, expect, it } from "vitest";

import { blockAvailability } from "../rbd-availability";

describe("blockAvailability", () => {
  it("settles near 1 / (1 + λ·MTTR) for an exponential block (λ = 1e-3 per hour, MTTR 10 h)", () => {
    const a = blockAvailability(1, 1000, 10, 8760, 24);
    expect(a).not.toBeNull();
    const last = (a as number[])[23] as number;
    // U = λ·MTTR / (1 + λ·MTTR) = 9,9·10⁻³
    expect(1 - last).toBeGreaterThan(0.0098);
    expect(1 - last).toBeLessThan(0.01);
  });

  it("starts close to 1 and never exceeds it", () => {
    const a = blockAvailability(1, 1000, 10, 8760, 24) as number[];
    expect(a[0]).toBeLessThanOrEqual(1);
    expect(Math.min(...a)).toBeGreaterThan(0.98);
  });

  it("stays exact when the step is coarse next to the repair time (MTTR 1 h and 0,5 h over a year)", () => {
    const u1 = 1 - ((blockAvailability(1, 1000, 1, 8760, 24) as number[])[23] as number);
    expect(u1 / (1e-3 / (1 + 1e-3))).toBeGreaterThan(0.98);
    expect(u1 / (1e-3 / (1 + 1e-3))).toBeLessThan(1.02);
    const u2 = 1 - ((blockAvailability(1, 1000, 0.5, 8760, 24) as number[])[23] as number);
    expect(u2 / (0.5e-3 / (1 + 0.5e-3))).toBeGreaterThan(0.98);
    expect(u2 / (0.5e-3 / (1 + 0.5e-3))).toBeLessThan(1.02);
  });

  it("a wear-out block (β = 2, η = 3000 h, MTTR 12 h) settles near MTTR / (MTTF + MTTR)", () => {
    const u = 1 - ((blockAvailability(2, 3000, 12, 8760, 24) as number[])[23] as number);
    // MTTF = η·Γ(1,5) = 2658,6 h → U = 12 / 2670,6 = 4,49·10⁻³
    expect(u).toBeGreaterThan(0.0043);
    expect(u).toBeLessThan(0.0047);
  });

  it("refuses values outside the model", () => {
    expect(blockAvailability(0, 1000, 10, 8760, 24)).toBeNull();
    expect(blockAvailability(1, 1000, -1, 8760, 24)).toBeNull();
    expect(blockAvailability(1, 1000, 10, 0, 24)).toBeNull();
  });
});
