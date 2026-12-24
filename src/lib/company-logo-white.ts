/**
 * The company logo in one colour, white, for the navy menu: what brands do on a dark background.
 * The picture is cut into areas of one colour; the areas that touch the outside become white, an
 * area inside another becomes see-through, and two white areas side by side keep a thin gap between
 * them. No detail disappears in one white block; a picture this cannot be done for (photo, shading,
 * no plain background) gives null.
 */
import type { Pixels } from "@/lib/company-logo-image";

type Rgb = [number, number, number];

/** A pixel this far from the plain background belongs to the drawing. */
const DRAWN = 24;
/** Bins this close are one colour (JPEG noise, slight shades). */
const SAME_COLOUR = 60;
const MAX_COLOURS = 6;
/** A colour smaller than this share of the plain areas is noise. */
const MIN_COLOUR_SHARE = 0.01;
/** The kept colours must explain nearly the whole drawing. */
const MIN_EXPLAINED = 0.88;
/** Two areas are read as two when the colour changes within these few pixels. */
const EDGE = 3;
const MAX_SOFT_EDGES = 0.25;
const MAX_LOST_EDGES = 0.1;
const MAX_AREAS = 4000;
/** Before the specks are given back; more is a dithered picture, too heavy to follow. */
const MAX_RAW_AREAS = 60_000;
/** Gap between two white areas, as a share of the logo's height (about 1 px in the menu). */
const GAP = 0.034;

const OUTSIDE = 0;

interface Areas {
  /** Area number of each pixel, from 0. */
  of: Int32Array;
  label: number[];
  size: number[];
  /** Plain (not an edge) pixels of each area. */
  plain: number[];
  /** Length of the border shared with each neighbour. */
  borders: Map<number, number>[];
}

function square(a: Rgb, b: Rgb): number {
  return (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;
}

/** Same colour a little further in both directions: inside an area, not on its edge. */
function plainPixels(p: Pixels, drawn: Uint8Array): Uint8Array {
  const { data, width, height } = p;
  const plain = new Uint8Array(width * height);
  const step = 2;
  for (let y = step; y < height - step; y++) {
    for (let x = step; x < width - step; x++) {
      const i = y * width + x;
      if (!drawn[i]) continue;
      let same = true;
      for (const j of [i - step, i + step, i - step * width, i + step * width]) {
        for (let k = 0; k < 4 && same; k++) {
          same = Math.abs((data[i * 4 + k] ?? 0) - (data[j * 4 + k] ?? 0)) <= 18;
        }
        if (!same) break;
      }
      if (same) plain[i] = 1;
    }
  }
  return plain;
}

/** The drawing's own colours, the most present first; null when there are too many (a photo). */
function mainColours(p: Pixels, sample: Uint8Array): Rgb[] | null {
  const bins = new Map<number, [number, number, number, number]>();
  let total = 0;
  for (let i = 0; i < sample.length; i++) {
    if (!sample[i]) continue;
    const [r, g, b] = [p.data[i * 4] ?? 0, p.data[i * 4 + 1] ?? 0, p.data[i * 4 + 2] ?? 0];
    const key = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
    const bin = bins.get(key) ?? [0, 0, 0, 0];
    bin[0] += r;
    bin[1] += g;
    bin[2] += b;
    bin[3] += 1;
    bins.set(key, bin);
    total += 1;
  }
  const groups: { colour: Rgb; count: number }[] = [];
  for (const [r, g, b, n] of [...bins.values()].sort((a, b) => b[3] - a[3])) {
    const colour: Rgb = [r / n, g / n, b / n];
    const group = groups.find((o) => square(o.colour, colour) < SAME_COLOUR ** 2);
    if (group) group.count += n;
    else groups.push({ colour, count: n });
  }
  const kept = groups.filter((o) => o.count >= total * MIN_COLOUR_SHARE);
  const explained = kept.reduce((sum, o) => sum + o.count, 0);
  if (kept.length === 0 || kept.length > MAX_COLOURS || explained < total * MIN_EXPLAINED) {
    return null;
  }
  return kept.map((o) => o.colour);
}

/** Connected areas of one label; null when there are too many. */
function findAreas(
  labels: Uint8Array,
  plain: Uint8Array,
  width: number,
  height: number,
): Areas | null {
  const of = new Int32Array(labels.length).fill(-1);
  const areas: Areas = { of, label: [], size: [], plain: [], borders: [] };
  const stack: number[] = [];
  for (let start = 0; start < labels.length; start++) {
    if (of[start] !== -1) continue;
    const id = areas.label.length;
    if (id >= MAX_RAW_AREAS) return null;
    const label = labels[start] ?? OUTSIDE;
    let size = 0;
    let flat = 0;
    of[start] = id;
    stack.push(start);
    while (stack.length > 0) {
      const i = stack.pop() as number;
      size += 1;
      flat += plain[i] ?? 0;
      const x = i % width;
      const next = [
        x > 0 ? i - 1 : -1,
        x < width - 1 ? i + 1 : -1,
        i - width,
        i + width < labels.length ? i + width : -1,
      ];
      for (const j of next) {
        if (j < 0 || of[j] !== -1 || labels[j] !== label) continue;
        of[j] = id;
        stack.push(j);
      }
    }
    areas.label.push(label);
    areas.size.push(size);
    areas.plain.push(flat);
    areas.borders.push(new Map());
  }
  const share = (a: number, b: number) => {
    if (a === b) return;
    const [m, n] = [areas.borders[a], areas.borders[b]];
    m?.set(b, (m.get(b) ?? 0) + 1);
    n?.set(a, (n.get(a) ?? 0) + 1);
  };
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      if (x + 1 < width) share(of[i] ?? 0, of[i + 1] ?? 0);
      if (y + 1 < height) share(of[i] ?? 0, of[i + width] ?? 0);
    }
  }
  return areas;
}

const total = (borders: Map<number, number> | undefined) =>
  [...(borders?.values() ?? [])].reduce((sum, n) => sum + n, 0);

/**
 * The strip of in-between colours along an edge can look like a third colour. Such areas, and
 * specks, are given back to the areas they stand between, half each.
 */
function removeStrips(labels: Uint8Array, areas: Areas, width: number, speck: number): boolean {
  const strip = areas.label.map((_, id) => {
    const size = areas.size[id] ?? 0;
    if (size < speck) return true;
    if (areas.label[id] === OUTSIDE || (areas.plain[id] ?? 0) > size * 0.15) return false;
    const borders = areas.borders[id];
    const length = total(borders);
    const byLabel = new Map<number, number>();
    for (const [other, n] of borders ?? []) {
      const label = areas.label[other] ?? OUTSIDE;
      byLabel.set(label, (byLabel.get(label) ?? 0) + n);
    }
    return [...byLabel.values()].filter((n) => n >= length * 0.2).length >= 2;
  });
  if (!strip.includes(true)) return false;
  let front: number[] = [];
  const open = new Uint8Array(labels.length);
  for (let i = 0; i < labels.length; i++) {
    if (strip[areas.of[i] ?? 0]) open[i] = 1;
    else front.push(i);
  }
  if (front.length === 0) return false;
  while (front.length > 0) {
    const next: number[] = [];
    for (const i of front) {
      const x = i % width;
      for (const j of [x > 0 ? i - 1 : -1, x < width - 1 ? i + 1 : -1, i - width, i + width]) {
        if (j < 0 || j >= labels.length || !open[j]) continue;
        open[j] = 0;
        labels[j] = labels[i] ?? OUTSIDE;
        next.push(j);
      }
    }
    front = next;
  }
  return true;
}

/** Share of the edges where the colour changes slowly: shading, a shadow, a blurred picture. */
function softEdges(p: Pixels, labels: Uint8Array, colours: (Rgb | null)[]): number {
  const { data, width, height } = p;
  let edges = 0;
  let soft = 0;
  const check = (i: number, j: number, before: number, after: number) => {
    const [a, b] = [labels[i] ?? 0, labels[j] ?? 0];
    if (a === b) return;
    const [from, to] = [colours[a] ?? null, colours[b] ?? null];
    const rgb = (k: number): Rgb => [data[k * 4] ?? 0, data[k * 4 + 1] ?? 0, data[k * 4 + 2] ?? 0];
    edges += 1;
    if (from && to) {
      if (square(rgb(before), rgb(after)) < 0.16 * square(from, to)) soft += 1;
    } else if (Math.abs((data[before * 4 + 3] ?? 0) - (data[after * 4 + 3] ?? 0)) < 0.4 * 255) {
      soft += 1;
    }
  };
  for (let y = EDGE; y < height - EDGE; y++) {
    for (let x = EDGE; x < width - EDGE; x++) {
      const i = y * width + x;
      check(i, i + 1, i - EDGE + 1, i + EDGE);
      check(i, i + width, i - (EDGE - 1) * width, i + EDGE * width);
    }
  }
  return edges === 0 ? 0 : soft / edges;
}

/** White (true) or see-through for each area: outer areas white, then the opposite of what is around. */
function chooseWhite(areas: Areas): boolean[] {
  const white: (boolean | undefined)[] = areas.label.map((label, id) => {
    if (label === OUTSIDE) return false;
    const borders = areas.borders[id];
    let outer = 0;
    for (const [other, n] of borders ?? []) if (areas.label[other] === OUTSIDE) outer += n;
    return borders?.size === 0 || outer >= total(borders) * 0.05 ? true : undefined;
  });
  for (;;) {
    let best = -1;
    let around = -1;
    let length = 0;
    white.forEach((state, id) => {
      if (state !== undefined) return;
      for (const [other, n] of areas.borders[id] ?? []) {
        if (white[other] === undefined || n <= length) continue;
        [best, around, length] = [id, other, n];
      }
    });
    if (best < 0) break;
    white[best] = !white[around];
  }
  return white.map((state) => state ?? true);
}

/**
 * The white part of the logo (1 white, 0 see-through) for each pixel, or null when no clean version
 * can be made. `background`: "none" for a transparent picture, else its plain colour.
 */
export function whiteLogoMask(p: Pixels, background: "none" | Rgb): Uint8Array | null {
  const { data, width, height } = p;
  const count = width * height;
  const drawn = new Uint8Array(count);
  for (let i = 0; i < count; i++) {
    const far = (k: 0 | 1 | 2) =>
      background !== "none" && Math.abs((data[i * 4 + k] ?? 0) - background[k]) >= DRAWN;
    if ((data[i * 4 + 3] ?? 0) >= 128 && (background === "none" || far(0) || far(1) || far(2))) {
      drawn[i] = 1;
    }
  }
  const plain = plainPixels(p, drawn);
  const colours = mainColours(p, plain.includes(1) ? plain : drawn);
  if (!colours) return null;

  const known: (Rgb | null)[] = [
    background === "none" ? null : background,
    ...colours.filter((c) => background === "none" || square(c, background) >= 40 ** 2),
  ];
  const labels = new Uint8Array(count);
  for (let i = 0; i < count; i++) {
    if (!drawn[i]) continue;
    const c: Rgb = [data[i * 4] ?? 0, data[i * 4 + 1] ?? 0, data[i * 4 + 2] ?? 0];
    let nearest = Infinity;
    known.forEach((colour, label) => {
      if (!colour || square(c, colour) >= nearest) return;
      nearest = square(c, colour);
      labels[i] = label;
    });
  }

  const speck = Math.max(12, Math.round(count * 0.00004));
  let areas = findAreas(labels, plain, width, height);
  for (let pass = 0; pass < 3 && areas && removeStrips(labels, areas, width, speck); pass++) {
    areas = findAreas(labels, plain, width, height);
  }
  if (!areas) return null;
  if (areas.label.length > MAX_AREAS || !labels.some((label) => label !== OUTSIDE)) return null;
  if (softEdges(p, labels, known) > MAX_SOFT_EDGES) return null;

  const white = chooseWhite(areas);
  let edges = 0;
  let lost = 0;
  areas.borders.forEach((borders, id) => {
    for (const [other, n] of borders) {
      if (other < id) continue;
      edges += n;
      const inside = areas.label[id] !== OUTSIDE && areas.label[other] !== OUTSIDE;
      if (inside && !white[id] && !white[other]) lost += n;
    }
  });
  if (lost > edges * MAX_LOST_EDGES) return null;

  const mask = new Uint8Array(count);
  for (let i = 0; i < count; i++) if (white[areas.of[i] ?? 0]) mask[i] = 1;
  return cutGaps(mask, areas, width, Math.max(1, Math.round((height * GAP) / 2)));
}

/** Opens the thin gap between white areas side by side; null when a part would not survive it. */
function cutGaps(mask: Uint8Array, areas: Areas, width: number, radius: number): Uint8Array | null {
  const cut = new Uint8Array(mask.length);
  let front: number[] = [];
  const between = (i: number, j: number) => {
    if (!mask[i] || !mask[j] || areas.of[i] === areas.of[j]) return;
    for (const k of [i, j]) {
      if (cut[k]) continue;
      cut[k] = 1;
      front.push(k);
    }
  };
  for (let i = 0; i < mask.length; i++) {
    if ((i + 1) % width !== 0) between(i, i + 1);
    if (i + width < mask.length) between(i, i + width);
  }
  for (let step = 1; step < radius; step++) {
    const next: number[] = [];
    for (const i of front) {
      const x = i % width;
      for (const j of [x > 0 ? i - 1 : -1, x < width - 1 ? i + 1 : -1, i - width, i + width]) {
        if (j < 0 || j >= mask.length || !mask[j] || cut[j]) continue;
        cut[j] = 1;
        next.push(j);
      }
    }
    front = next;
  }
  const taken = new Map<number, number>();
  for (let i = 0; i < mask.length; i++) {
    if (!cut[i]) continue;
    mask[i] = 0;
    const id = areas.of[i] ?? 0;
    taken.set(id, (taken.get(id) ?? 0) + 1);
  }
  for (const [id, n] of taken) if (n > (areas.size[id] ?? 0) * 0.6) return null;
  return mask;
}
