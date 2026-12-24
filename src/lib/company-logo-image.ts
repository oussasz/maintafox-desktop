/**
 * Prepares the company logo chosen by the administrator before it is stored: the plain background
 * and the empty margins are cut off, the picture is made small enough to travel with the settings to
 * the other PCs, and the way the navy menu shows it is proposed: its own colours when they read
 * there, else a white version. The original colours are always kept, for the printed documents.
 */
import { whiteLogoMask } from "@/lib/company-logo-white";
import { dataUrlBytes } from "@/lib/document-header-image";
import type { CompanyLogo, LogoPicture } from "@/services/company-logo-service";

/** Largest stored picture; the engine refuses more (`settings::branding::company_logo`). */
export const COMPANY_LOGO_MAX_BYTES = 150_000;
export const COMPANY_LOGO_MAX_WIDTH = 600;
export const COMPANY_LOGO_MAX_HEIGHT = 240;
/** Largest file the administrator may choose. */
export const COMPANY_LOGO_MAX_SOURCE_BYTES = 5 * 1024 * 1024;
export const COMPANY_LOGO_TYPES = ["image/png", "image/jpeg", "image/webp", "image/svg+xml"];

/** From this width / height ratio on, a logo is read as "icon and name together". */
const LONG_RATIO = 2;
/** Working size of the analysis: enough detail, bounded time and memory. */
const ANALYSIS_MAX_PX = 1200;
/** A small picture is worked on enlarged (smoother white version), within reason. */
const MAX_ENLARGE = 4;
/** From this distance to the background on, a pixel belongs to the drawing; under the second, noise. */
const INK = 24;
const NOISE = 10;
const SCALES = [1, 0.8, 0.6, 0.45, 0.3];
/** Relative luminance of the menu's navy (`--frame-bg`, #0b1f3a). */
const NAVY_LUMINANCE = 0.0135;
/** Contrast a drawing needs to be seen (WCAG 1.4.11). */
const MIN_CONTRAST = 3;
/** Under this contrast with paper, a drawing is as good as white. */
const PAPER_CONTRAST = 1.5;
/** Share of the drawing's edges that may be hard to see on navy. */
const MAX_LOST = 0.08;
/** Depth of the edges looked at, as a share of the height: a pale fringe is thinner. */
const EDGE_DEPTH = 0.04;
/** This close to the background that was removed, an edge can be a shadow or a glow. */
const GHOST = 64;
/** A flat colour varies less than this (JPEG noise). */
const FLAT = 5;
/** Cards inside cards, at most. */
const MAX_CARDS = 3;
/** Largest picture decoded (a small file can hold a huge one). */
const MAX_SOURCE_PIXELS = 60_000_000;
/** Empty border given to the drawing while its white version is made: something is around it. */
const PAD = 4;

export interface Pixels {
  data: Uint8ClampedArray;
  width: number;
  height: number;
}

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface LogoAnalysis {
  /** Around the drawing: `none` (transparent), one plain colour, or null (a full picture). */
  background: "none" | Rgba | null;
  /** The drawing alone, without its background and margins. */
  drawing: Box;
  /** Width of the icon at the left of a long logo, in drawing pixels; null when none stands apart. */
  markWidth: number | null;
  /** The logo is only an icon: the company name goes beside it. */
  showName: boolean;
}

/** What is made of a chosen file, before it is encoded. */
export interface LogoLook extends Omit<LogoAnalysis, "drawing" | "background"> {
  /** In its own colours, for the printed documents and, when it reads there, the menu. */
  original: Pixels;
  /** `original` is the drawing alone: the icon's width applies to it. */
  alone: boolean;
  /** Shown as it is on navy, it reads and brings no pale rectangle. */
  readsOnNavy: boolean;
  /** The drawing without any plain background, when it reads on navy; for an own menu version. */
  onNavy: Pixels | null;
  /** In white, or null when no clean version can be made. */
  white: Pixels | null;
}

/** `notWhite`: an own menu version that cannot be read on navy. */
export type CompanyLogoRefusal = "type" | "tooLarge" | "unreadable" | "notWhite";

export class CompanyLogoError extends Error {
  constructor(readonly reason: CompanyLogoRefusal) {
    super(reason);
    this.name = "CompanyLogoError";
  }
}

const CHANNEL = Array.from({ length: 256 }, (_, v) => {
  const c = v / 255;
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
});

function luminance(r: number, g: number, b: number): number {
  return 0.2126 * (CHANNEL[r] ?? 0) + 0.7152 * (CHANNEL[g] ?? 0) + 0.0722 * (CHANNEL[b] ?? 0);
}

function contrast(a: number, b: number): number {
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

type Rgba = [number, number, number, number];

function pixelAt(p: Pixels, x: number, y: number): Rgba {
  const i = (y * p.width + x) * 4;
  return [p.data[i] ?? 0, p.data[i + 1] ?? 0, p.data[i + 2] ?? 0, p.data[i + 3] ?? 0];
}

function distance(a: Rgba, b: Rgba): number {
  return Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]), Math.abs(a[2] - b[2]));
}

/** `none`: transparent around the drawing; a colour: one plain background; null: a full picture. */
function background(p: Pixels): "none" | Rgba | null {
  const corners = [
    pixelAt(p, 0, 0),
    pixelAt(p, p.width - 1, 0),
    pixelAt(p, 0, p.height - 1),
    pixelAt(p, p.width - 1, p.height - 1),
  ];
  // Cut to the edge of its drawing, a transparent logo can have drawn corners.
  let clear = 0;
  for (let i = 3; i < p.data.length; i += 4) if ((p.data[i] ?? 0) < 16) clear += 1;
  if (corners.every((c) => c[3] < 16) || clear > p.width * p.height * 0.02) return "none";
  // The drawing may reach one corner: three alike are enough.
  const alike = (c: Rgba) => corners.filter((o) => o[3] > 239 && distance(c, o) < INK).length;
  return corners.find((c) => c[3] > 239 && alike(c) >= 3) ?? null;
}

/** Width of the icon that stands apart at the left: followed by a gap wider than between letters. */
function findMark(ink: boolean[], height: number): number | null {
  const gaps: { start: number; size: number }[] = [];
  let start = -1;
  ink.forEach((on, x) => {
    if (!on && start < 0) start = x;
    if (on && start >= 0) {
      gaps.push({ start, size: x - start });
      start = -1;
    }
  });
  const first = gaps.find((g) => g.start >= height * 0.6);
  if (!first || first.start > height * 1.6 || first.size < height * 0.12) return null;
  const others = gaps
    .filter((g) => g !== first && g.start > first.start)
    .map((g) => g.size)
    .sort((a, b) => a - b);
  const usual = others[Math.floor(others.length / 2)] ?? 0;
  return first.size >= usual * 1.5 ? first.start : null;
}

/** Null when the picture is empty (nothing drawn). */
export function analyseCompanyLogo(p: Pixels): LogoAnalysis | null {
  const bg = background(p);
  const isInk = (c: Rgba) => c[3] >= 16 && (bg === "none" || bg === null || distance(c, bg) >= INK);

  let left = p.width;
  let right = -1;
  let top = p.height;
  let bottom = -1;
  for (let y = 0; y < p.height; y++) {
    for (let x = 0; x < p.width; x++) {
      const c = pixelAt(p, x, y);
      if (!isInk(c)) continue;
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
    }
  }
  if (right < 0) return null;

  const drawing = { x: left, y: top, width: right - left + 1, height: bottom - top + 1 };
  const long = drawing.width / drawing.height >= LONG_RATIO;

  let markWidth: number | null = null;
  if (long && bg !== null) {
    const ink = Array.from({ length: drawing.width }, (_, x) => {
      for (let y = 0; y < drawing.height; y++) {
        if (isInk(pixelAt(p, drawing.x + x, drawing.y + y))) return true;
      }
      return false;
    });
    markWidth = findMark(ink, drawing.height);
  }

  return { background: bg, drawing, markWidth, showName: !long };
}

/** White, grey, beige...: no brand colour. */
function isNeutral(c: Rgba): boolean {
  return Math.max(c[0], c[1], c[2]) - Math.min(c[0], c[1], c[2]) < 64;
}

/** White paper: nothing of it belongs to the logo. */
function isWhite(c: Rgba): boolean {
  return isNeutral(c) && luminance(c[0], c[1], c[2]) > 0.85;
}

/** Light paper, or a scan of it. */
function isPale(c: Rgba): boolean {
  return isNeutral(c) && luminance(c[0], c[1], c[2]) > 0.4;
}

const readsOnMenu = (c: Rgba) =>
  contrast(luminance(c[0], c[1], c[2]), NAVY_LUMINANCE) >= MIN_CONTRAST;

/** How deep each pixel is in the drawing, up to `max`; 0 outside. The picture's edge is outside. */
function depths(p: Pixels, max: number): Uint8Array {
  const { width, height } = p;
  const deep = new Uint8Array(width * height);
  const limit = Math.min(255, max);
  const at = (x: number, y: number) =>
    x < 0 || y < 0 || x >= width || y >= height ? 0 : (deep[y * width + x] ?? 0);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      if ((p.data[i * 4 + 3] ?? 0) < 128) continue;
      deep[i] = Math.min(limit, 1 + Math.min(at(x - 1, y), at(x, y - 1)));
    }
  }
  for (let y = height - 1; y >= 0; y--) {
    for (let x = width - 1; x >= 0; x--) {
      const i = y * width + x;
      if (deep[i]) deep[i] = Math.min(deep[i] ?? 0, 1 + Math.min(at(x + 1, y), at(x, y + 1)));
    }
  }
  return deep;
}

const edgeDepth = (p: Pixels, reach: number) =>
  Math.max(2 * reach, Math.round(p.height * EDGE_DEPTH));

/**
 * A shadow or a glow: a little darker than the background, and changing all the way. A flat light
 * colour (silver) is a colour of the logo: on each axis, one side of it at least stays the same.
 */
function isGhost(p: Pixels, bg: Rgba, reach: number): (i: number) => boolean {
  const { width, height } = p;
  const far = edgeDepth(p, reach);
  const ground = luminance(bg[0], bg[1], bg[2]);
  return (i) => {
    const [x, y] = [i % width, Math.floor(i / width)];
    const c = pixelAt(p, x, y);
    if (distance(c, bg) >= GHOST || luminance(c[0], c[1], c[2]) > ground) return false;
    const same = (dx: number, dy: number) => {
      const [u, v] = [x + dx, y + dy];
      const inside = u >= 0 && v >= 0 && u < width && v < height;
      return inside && distance(pixelAt(p, u, v), c) <= FLAT;
    };
    return !((same(far, 0) || same(-far, 0)) && (same(0, far) || same(0, -far)));
  };
}

/**
 * Share of a drawing's edges that is lost on a ground of that luminance. The edges are measured,
 * not the surface: a small dark name beside a large orange icon counts, a dark detail inside the
 * icon does not. They are deeper than the pale fringe of a logo badly cut out of white, or the
 * shadow around it (`ghost`), which would hide that the logo itself is lost.
 */
function lostOn(
  p: Pixels,
  ground: number,
  needed: number,
  reach: number,
  ghost: (i: number) => boolean = () => false,
): number {
  const depth = edgeDepth(p, reach);
  const deep = depths(p, depth + 1);
  let edge = 0;
  let lost = 0;
  for (let i = 0; i < deep.length; i++) {
    const d = deep[i] ?? 0;
    if (d === 0 || d > depth) continue;
    edge += 1;
    const l = luminance(p.data[i * 4] ?? 0, p.data[i * 4 + 1] ?? 0, p.data[i * 4 + 2] ?? 0);
    if (contrast(l, ground) < needed || ghost(i)) lost += 1;
  }
  return edge === 0 ? 1 : lost / edge;
}

/**
 * The colour of the pale card a drawing on a transparent background stands on, if any. `rim`: how
 * many pixels at its edge are mixed with what was around.
 */
function cardOf(p: Pixels, rim: number): Rgba | null {
  const deep = depths(p, rim + 2);
  const bins = new Map<number, { colour: Rgba; count: number }>();
  const edge: Rgba[] = [];
  const box = { left: p.width, right: -1, top: p.height, bottom: -1 };
  let solid = 0;
  for (let i = 0; i < deep.length; i++) {
    if (!deep[i]) continue;
    solid += 1;
    const [x, y] = [i % p.width, Math.floor(i / p.width)];
    box.left = Math.min(box.left, x);
    box.right = Math.max(box.right, x);
    box.top = Math.min(box.top, y);
    box.bottom = y;
    if (deep[i] !== rim + 1) continue;
    const c = pixelAt(p, x, y);
    edge.push(c);
    const key = ((c[0] >> 4) << 8) | ((c[1] >> 4) << 4) | (c[2] >> 4);
    const bin = bins.get(key);
    if (bin) bin.count += 1;
    else bins.set(key, { colour: c, count: 1 });
  }
  const card = [...bins.values()].sort((a, b) => b.count - a.count)[0]?.colour;
  if (!card || !isNeutral(card) || !readsOnMenu(card)) return null;
  if (edge.filter((c) => distance(c, card) < INK).length < edge.length * 0.5) return null;
  const surface = (box.right - box.left + 1) * (box.bottom - box.top + 1);
  if (solid < surface * 0.9) return null;
  let own = 0;
  for (let i = 0; i < deep.length; i++) {
    if (deep[i] && distance(pixelAt(p, i % p.width, Math.floor(i / p.width)), card) < INK) own += 1;
  }
  return own >= surface * 0.35 ? card : null;
}

/** An opaque picture without the paper around its drawing; paper enclosed in the drawing stays. */
function withoutPaperAround(p: Pixels, paper: Rgba): Pixels {
  const { width, height } = p;
  const data = new Uint8ClampedArray(p.data);
  const stack: number[] = [];
  const visit = (i: number) => {
    if (data[i * 4 + 3] === 0) return;
    if (distance(pixelAt(p, i % width, Math.floor(i / width)), paper) >= INK) return;
    data[i * 4 + 3] = 0;
    stack.push(i);
  };
  for (let x = 0; x < width; x++) [x, (height - 1) * width + x].forEach(visit);
  for (let y = 0; y < height; y++) [y * width, y * width + width - 1].forEach(visit);
  while (stack.length > 0) {
    const i = stack.pop() as number;
    const x = i % width;
    if (x > 0) visit(i - 1);
    if (x < width - 1) visit(i + 1);
    if (i >= width) visit(i - width);
    if (i + width < width * height) visit(i + width);
  }
  return { ...p, data };
}

/**
 * The card on a ground of its own colour. `paper`: what it stood on, null when transparent; at the
 * rim, only the mix of card and paper is painted over: a border drawn around the card stays. The
 * margin of one pixel keeps that border from being taken for the background.
 */
function onCard(p: Pixels, card: Rgba, paper: Rgba | null, rim: number): Pixels {
  const deep = depths(p, rim + 1);
  const [width, height] = [p.width + 2, p.height + 2];
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) data.set([card[0], card[1], card[2], 255], i * 4);
  const isMix = (i: number, ground: Rgba) =>
    [0, 1, 2].every((k) => {
      const [v, a, b] = [p.data[i * 4 + k] ?? 0, card[k] ?? 0, ground[k] ?? 0];
      // Brighter still: enlarging a picture leaves a light ring along a sharp edge.
      return v > Math.min(a, b) - INK && v < Math.max(a, b) + 2 * INK;
    });
  for (let i = 0; i < deep.length; i++) {
    const d = deep[i] ?? 0;
    if (d <= rim && isMix(i, paper ?? card)) continue;
    const to = ((Math.floor(i / p.width) + 1) * width + (i % p.width) + 1) * 4;
    const alpha = p.data[i * 4 + 3] ?? 0;
    for (let k = 0; k < 3; k++) {
      const back = card[k] ?? 0;
      data[to + k] = back + (((p.data[i * 4 + k] ?? 0) - back) * alpha) / 255;
    }
  }
  return { data, width, height };
}

/**
 * Makes a plain background see-through, holes of the letters included. An edge pixel is a mix of
 * the background and of the colour beside it: it gets that share of transparency, so no pale line
 * stays around the drawing.
 */
export function removeBackground(p: Pixels, bg: Rgba, reach: number): Pixels {
  const { width, height } = p;
  const far = new Uint8Array(width * height);
  for (let i = 0; i < far.length; i++) {
    const c = pixelAt(p, i % width, Math.floor(i / width));
    far[i] = c[3] < 16 ? 0 : distance(c, bg);
  }
  const strongest = (from: Uint8Array, length: number, step: number, at: (i: number) => number) => {
    const out = new Uint8Array(from.length);
    for (let i = 0; i < from.length; i++) {
      const place = at(i);
      let max = 0;
      for (let d = -Math.min(reach, place); d <= reach && place + d < length; d++) {
        max = Math.max(max, from[i + d * step] ?? 0);
      }
      out[i] = max;
    }
    return out;
  };
  const rows = strongest(far, width, 1, (i) => i % width);
  const around = strongest(rows, height, width, (i) => Math.floor(i / width));
  const data = new Uint8ClampedArray(p.data.length);
  for (let i = 0; i < far.length; i++) {
    const max = around[i] ?? 0;
    if (max < INK) continue;
    const share = Math.min(1, Math.max(0, ((far[i] ?? 0) - NOISE) / (max * 0.95 - NOISE)));
    if (share === 0) continue;
    for (let k = 0; k < 3; k++) {
      const back = bg[k] ?? 0;
      data[i * 4 + k] = back + ((p.data[i * 4 + k] ?? 0) - back) / share;
    }
    data[i * 4 + 3] = share * 255;
  }
  return { data, width, height };
}

function readAsDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new CompanyLogoError("unreadable"));
    reader.readAsDataURL(file);
  });
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new window.Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new CompanyLogoError("unreadable"));
    img.src = src;
  });
}

function canvas2d(width: number, height: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new CompanyLogoError("unreadable");
  ctx.imageSmoothingQuality = "high";
  return [canvas, ctx];
}

interface Drawn {
  pixels: Pixels;
  /** How much the file was enlarged. */
  ratio: number;
}

/** The file, drawn at working size. */
async function readLogoFile(file: File): Promise<Drawn> {
  if (!COMPANY_LOGO_TYPES.includes(file.type)) throw new CompanyLogoError("type");
  if (file.size > COMPANY_LOGO_MAX_SOURCE_BYTES) throw new CompanyLogoError("tooLarge");
  const img = await loadImage(await readAsDataUrl(file));
  if (!img.naturalWidth || !img.naturalHeight) throw new CompanyLogoError("unreadable");

  const vector = file.type === "image/svg+xml";
  if (!vector && img.naturalWidth * img.naturalHeight > MAX_SOURCE_PIXELS) {
    throw new CompanyLogoError("tooLarge");
  }
  const fit = ANALYSIS_MAX_PX / Math.max(img.naturalWidth, img.naturalHeight);
  const ratio = vector ? fit : Math.min(MAX_ENLARGE, fit);
  const width = Math.max(1, Math.round(img.naturalWidth * ratio));
  const height = Math.max(1, Math.round(img.naturalHeight * ratio));
  const [, ctx] = canvas2d(width, height);
  ctx.drawImage(img, 0, 0, width, height);
  const { data } = ctx.getImageData(0, 0, width, height);
  return { pixels: { data, width, height }, ratio: vector ? 1 : Math.max(1, ratio) };
}

function cutOut(p: Pixels, box: Box): Pixels {
  const data = new Uint8ClampedArray(box.width * box.height * 4);
  for (let y = 0; y < box.height; y++) {
    const from = ((box.y + y) * p.width + box.x) * 4;
    data.set(p.data.subarray(from, from + box.width * 4), y * box.width * 4);
  }
  return { data, width: box.width, height: box.height };
}

/** The PNG that is stored, as large as the limits allow. */
function encode(p: Pixels, markWidth: number | null): LogoPicture {
  const [source, ctx] = canvas2d(p.width, p.height);
  ctx.putImageData(new ImageData(new Uint8ClampedArray(p.data), p.width, p.height), 0, 0);
  const base = Math.min(1, COMPANY_LOGO_MAX_WIDTH / p.width, COMPANY_LOGO_MAX_HEIGHT / p.height);
  for (const scale of SCALES) {
    const width = Math.max(1, Math.round(p.width * base * scale));
    const height = Math.max(1, Math.round(p.height * base * scale));
    const [out, outCtx] = canvas2d(width, height);
    outCtx.drawImage(source, 0, 0, width, height);
    const dataUrl = out.toDataURL("image/png");
    if (dataUrlBytes(dataUrl) <= COMPANY_LOGO_MAX_BYTES) {
      const mark = markWidth === null ? null : Math.round((markWidth * width) / p.width);
      return {
        dataUrl,
        width,
        height,
        markWidth: mark === null ? null : Math.min(width, Math.max(1, mark)),
      };
    }
  }
  throw new CompanyLogoError("tooLarge");
}

/** The drawing in white, or null when no clean version can be made. */
function whiteVersion(p: Pixels, bg: "none" | Rgba, box: Box): Pixels | null {
  const drawing = cutOut(p, box);
  const width = box.width + 2 * PAD;
  const height = box.height + 2 * PAD;
  const data = new Uint8ClampedArray(width * height * 4);
  if (bg !== "none") for (let i = 0; i < data.length; i += 4) data.set(bg, i);
  for (let y = 0; y < box.height; y++) {
    const row = drawing.data.subarray(y * box.width * 4, (y + 1) * box.width * 4);
    data.set(row, ((y + PAD) * width + PAD) * 4);
  }
  const mask = whiteLogoMask(
    { data, width, height },
    bg === "none" ? "none" : [bg[0], bg[1], bg[2]],
  );
  if (!mask) return null;
  const white = new Uint8ClampedArray(drawing.data.length).fill(255);
  for (let y = 0; y < box.height; y++) {
    for (let x = 0; x < box.width; x++) {
      const on = mask[(y + PAD) * width + PAD + x] ?? 0;
      white[(y * box.width + x) * 4 + 3] = on * 255;
    }
  }
  return { ...drawing, data: white };
}

const PAPER: Rgba = [255, 255, 255, 255];

/** The same on white paper: on beige, a white detail and the background are one. */
function onPaper(p: Pixels, bg: Rgba): Pixels {
  const data = new Uint8ClampedArray(p.data);
  for (let i = 0; i < data.length; i++) {
    if (i % 4 < 3) data[i] = ((p.data[i] ?? 0) * 255) / Math.max(1, bg[i % 4] ?? 0);
  }
  return { ...p, data };
}

/** `reach`: how far an edge spreads, in pixels. Null when the picture is empty. */
export function lookAtLogo(p: Pixels, reach: number, cards = 0): LogoLook | null {
  const found = analyseCompanyLogo(p);
  if (!found) return null;
  const { background: bg, drawing: box, markWidth, showName } = found;
  // A picture without a plain background is never proposed on navy: it would be a rectangle there.
  if (bg === null) {
    const look = { original: p, alone: false, readsOnNavy: false, onNavy: null, white: null };
    return { ...look, markWidth, showName };
  }
  const source = cutOut(p, box);
  const drawing = bg === "none" ? source : cutOut(removeBackground(p, bg, reach), box);

  // Looked for in the picture itself: removing the background thins what is near the letters.
  const paper = bg === "none" ? null : bg;
  const cut = paper ? withoutPaperAround(source, paper) : source;
  // Then deeper, past a border drawn around it; not deeper still: heavy white letters start there.
  const card = cards < MAX_CARDS ? (cardOf(cut, reach) ?? cardOf(cut, 3 * reach)) : null;
  // Of the paper's own colour, it is only the paper inside a frame.
  if (card && !(paper && distance(card, paper) < NOISE)) {
    const look = lookAtLogo(onCard(cut, card, paper, reach), reach, cards + 1);
    // "Paper" that is not white can be a frame at the picture's very edge: the original keeps it.
    if (look && paper && !isWhite(paper)) {
      return { ...look, original: p, alone: false, readsOnNavy: false };
    }
    // Null: nothing on it, the pale shape is the logo itself.
    if (look) return look;
  }

  const ghost = bg === "none" ? undefined : isGhost(source, bg, reach);
  const reads = lostOn(drawing, NAVY_LUMINANCE, MIN_CONTRAST, reach, ghost) < MAX_LOST;
  // A coloured background is part of the logo; a pale one only when the drawing needs it on paper.
  const alone =
    bg === "none" || isWhite(bg) || (isPale(bg) && lostOn(drawing, 1, PAPER_CONTRAST, reach) < 0.5);
  return {
    original: alone ? drawing : p,
    alone,
    readsOnNavy: alone ? reads : !isNeutral(bg) && readsOnMenu(bg),
    onNavy: reads ? drawing : null,
    white:
      alone && bg !== "none" ? whiteVersion(onPaper(p, bg), PAPER, box) : whiteVersion(p, bg, box),
    markWidth,
    showName,
  };
}

async function readLook(file: File): Promise<LogoLook> {
  const { pixels, ratio } = await readLogoFile(file);
  const look = lookAtLogo(pixels, Math.ceil(2 * ratio));
  if (!look) throw new CompanyLogoError("unreadable");
  return look;
}

/** Throws a `CompanyLogoError` that says why the file cannot be used. */
export async function prepareCompanyLogo(file: File): Promise<CompanyLogo> {
  const look = await readLook(file);
  const white = look.white && encode(look.white, look.markWidth);
  return {
    ...encode(look.original, look.alone ? look.markWidth : null),
    showName: look.showName,
    menuStyle: look.readsOnNavy ? "original" : white ? "white" : "name",
    white,
  };
}

/** The administrator's own version for the menu: any drawing that can be read on navy. */
export async function prepareMenuLogo(file: File): Promise<LogoPicture> {
  const look = await readLook(file);
  if (!look.onNavy) throw new CompanyLogoError("notWhite");
  return encode(look.onNavy, look.markWidth);
}
