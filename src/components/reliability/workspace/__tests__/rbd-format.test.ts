import { describe, expect, it } from "vitest";

import { exponentOf, formatSci, niceTicks, superscript, tickLabel } from "../rbd-format";

const plain = (m: number) => m.toFixed(2).replace(".", ",");

describe("rbd-format", () => {
  it("writes a power of ten with superscript digits", () => {
    expect(superscript(-3)).toBe("⁻³");
    expect(superscript(12)).toBe("¹²");
  });

  it("finds the power of ten of a value", () => {
    expect(exponentOf(0.00243)).toBe(-3);
    expect(exponentOf(4500)).toBe(3);
    expect(exponentOf(0)).toBe(0);
    expect(exponentOf(Number.NaN)).toBe(0);
  });

  it("formats small values as mantissa and power", () => {
    expect(formatSci(0.00243, plain)).toBe("2,43·10⁻³");
    expect(formatSci(0.428, plain)).toBe("4,28·10⁻¹");
  });

  it("writes 0, values of 1 or more and non-finite values plainly", () => {
    expect(formatSci(0, plain)).toBe("0");
    expect(formatSci(3.5, plain)).toBe("3,50");
    expect(formatSci(Number.POSITIVE_INFINITY, plain)).toBe("—");
  });

  it("carries a mantissa that rounds to 10 into the next power", () => {
    expect(formatSci(0.0099996, plain)).toBe("1,00·10⁻²");
  });

  it("builds round ticks from 0 to just above the maximum", () => {
    const t = niceTicks(0.74);
    expect(t.values[0]).toBe(0);
    expect(t.max).toBeGreaterThanOrEqual(0.74);
    expect(t.values.length).toBeGreaterThanOrEqual(3);
    for (let i = 1; i < t.values.length; i++) {
      expect(t.values[i] as number).toBeGreaterThan(t.values[i - 1] as number);
    }
  });

  it("falls back to 0–1 when there is nothing to scale", () => {
    expect(niceTicks(0)).toEqual({ values: [0, 1], exponent: 0, max: 1 });
    expect(niceTicks(Number.NaN).max).toBe(1);
  });
});

describe("tickLabel", () => {
  const fmt = (m: number, d: number) => m.toFixed(d).replace(".", ",");

  it("writes round ticks of a small unavailability one by one", () => {
    expect(tickLabel(0, fmt)).toBe("0");
    expect(tickLabel(0.005, fmt)).toBe("5·10⁻³");
    expect(tickLabel(0.01, fmt)).toBe("1·10⁻²");
    expect(tickLabel(0.0025, fmt)).toBe("2,5·10⁻³");
  });

  it("writes values from 0,1 up plainly", () => {
    expect(tickLabel(0.5, fmt)).toBe("0,5");
    expect(tickLabel(1, fmt)).toBe("1");
  });

  it("every tick of a typical axis is a short, exact label", () => {
    const labels = niceTicks(0.0108).values.map((v) => tickLabel(v, fmt));
    expect(labels[0]).toBe("0");
    for (const l of labels) expect(l).not.toMatch(/10,0|0,0·/);
  });
});
