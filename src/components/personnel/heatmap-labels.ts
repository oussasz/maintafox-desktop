/** Labels and size of a people × qualifications heatmap (shared `Heatmap` form). */

/**
 * Characters left for a row name in a card `width` px wide: 30 when it fits, never under 20
 * (below that the card scrolls). 6.3 px a character and the margins follow the `Heatmap` form.
 */
export function heatmapNameRoom(width: number, columns: number): number {
  if (width <= 0) return 30;
  return Math.max(20, Math.min(30, Math.floor((width - columns * 30 - 38) / 6.3)));
}

/** A row name within `max` characters; the employee code must stay readable. */
export function heatmapRowLabel(name: string, code: string, max = 30): string {
  const room = Math.max(8, max - code.length - 3);
  const short = name.length > room ? `${name.slice(0, room - 1)}…` : name;
  return code ? `${short} · ${code}` : short;
}

/** Column names must differ from one another: a repeated one gets its position. */
export function uniqueLabels(labels: string[]): string[] {
  const seen = new Map<string, number>();
  return labels.map((label) => {
    const n = (seen.get(label) ?? 0) + 1;
    seen.set(label, n);
    return n === 1 ? label : `${label} (${n})`;
  });
}

/**
 * Height of the drawing and the narrowest width where its cells stay usable: below it the card
 * scrolls instead of squeezing the columns. The left margin follows the `Heatmap` form.
 */
export function heatmapLayout(rowLabels: string[], columns: number, rowHeight: number) {
  const chars = Math.min(30, Math.max(0, ...rowLabels.map((r) => r.length)));
  const left = Math.max(128, Math.round(chars * 6.3) + 24);
  return {
    height: rowLabels.length * rowHeight + 112,
    minWidth: left + columns * 30 + 14,
  };
}
