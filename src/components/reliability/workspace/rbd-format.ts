/** Number formats of the RBD workspace: unavailabilities as a mantissa and a power of ten. */

const SUP: Record<string, string> = {
  "0": "⁰",
  "1": "¹",
  "2": "²",
  "3": "³",
  "4": "⁴",
  "5": "⁵",
  "6": "⁶",
  "7": "⁷",
  "8": "⁸",
  "9": "⁹",
  "-": "⁻",
};

/** `-3` as `⁻³`. */
export function superscript(n: number): string {
  return String(n)
    .split("")
    .map((c) => SUP[c] ?? c)
    .join("");
}

/** Power of ten of a value (0 for 0). */
export function exponentOf(v: number): number {
  return v === 0 || !Number.isFinite(v) ? 0 : Math.floor(Math.log10(Math.abs(v)));
}

/**
 * `0.00243` as `2,43·10⁻³`; `mantissa` formats the number in front (the locale's decimal sign).
 * A value of 1 or more, and 0, are written plainly.
 */
export function formatSci(v: number, mantissa: (m: number) => string): string {
  if (!Number.isFinite(v)) return "—";
  if (v === 0) return "0";
  if (Math.abs(v) >= 1) return mantissa(v);
  const e = exponentOf(v);
  const m = v / 10 ** e;
  // 9.996 rounds to 10,00: carry it to the next power.
  const rounded = Number(m.toFixed(2));
  if (rounded >= 10) return `${mantissa(1)}·10${superscript(e + 1)}`;
  return `${mantissa(m)}·10${superscript(e)}`;
}

export interface Ticks {
  values: number[];
  /** Power of ten the tick labels share. */
  exponent: number;
  max: number;
}

/** Four-ish round ticks from 0 to just above `max`, with the power of ten their labels share. */
export function niceTicks(max: number, count = 3): Ticks {
  if (!(max > 0) || !Number.isFinite(max)) return { values: [0, 1], exponent: 0, max: 1 };
  const raw = max / count;
  const e = exponentOf(raw);
  const base = 10 ** e;
  const step = ([1, 2, 2.5, 5, 10].map((m) => m * base).find((s) => s >= raw) ??
    10 * base) as number;
  const values: number[] = [];
  for (let v = 0; v < max + step * 0.999; v += step) values.push(Number(v.toPrecision(12)));
  const top = values[values.length - 1] as number;
  return { values, exponent: exponentOf(step), max: top };
}
