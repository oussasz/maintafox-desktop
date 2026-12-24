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
/** Share of the drawing's outline that may be hard to see on navy. */
const MAX_LOST = 0.08;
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

function luminance(r: number, g: number, b: number): number {
  const channel = (v: number) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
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

/** White paper: nothing of it belongs to the logo. */
function isWhite(c: Rgba): boolean {
  return luminance(c[0], c[1], c[2]) > 0.85;
}

/** White, light grey, beige...: a rectangle of it on navy is a plate, not a brand colour. */
function isPale(c: Rgba): boolean {
  const range = Math.max(c[0], c[1], c[2]) - Math.min(c[0], c[1], c[2]);
  return range < 64 && luminance(c[0], c[1], c[2]) > 0.4;
}

/** Pixels of the drawing that touch the outside (see-through, or the edge of the picture). */
function* outline(p: Pixels): Generator<Rgba> {
  const solid = (x: number, y: number) =>
    x >= 0 && y >= 0 && x < p.width && y < p.height && pixelAt(p, x, y)[3] >= 128;
  for (let y = 0; y < p.height; y++) {
    for (let x = 0; x < p.width; x++) {
      if (!solid(x, y)) continue;
      if (solid(x - 1, y) && solid(x + 1, y) && solid(x, y - 1) && solid(x, y + 1)) continue;
      yield pixelAt(p, x, y);
    }
  }
}

/**
 * Share of a drawing that is lost on a ground of that luminance. Its outline is measured, not its
 * surface: a small dark name beside a large orange icon counts, a dark detail inside the icon does
 * not.
 */
function lostOn(p: Pixels, ground: number, needed: number): number {
  let length = 0;
  let weak = 0;
  for (const c of outline(p)) {
    length += 1;
    if (contrast(luminance(c[0], c[1], c[2]), ground) < needed) weak += 1;
  }
  return length === 0 ? 1 : weak / length;
}

/** A transparent picture whose logo stands on a pale card: the same on a plain background. */
function withoutCard(p: Pixels): Pixels {
  if (background(p) !== "none") return p;
  const bins = new Map<number, { colour: Rgba; count: number }>();
  let length = 0;
  for (const c of outline(p)) {
    length += 1;
    const key = ((c[0] >> 4) << 8) | ((c[1] >> 4) << 4) | (c[2] >> 4);
    const bin = bins.get(key);
    if (bin) bin.count += 1;
    else bins.set(key, { colour: c, count: 1 });
  }
  const [most] = [...bins.values()].sort((a, b) => b.count - a.count);
  if (!most || most.count < length * 0.5 || !isPale(most.colour)) return p;
  const card = most.colour;
  const box = analyseCompanyLogo(p)?.drawing;
  let solid = 0;
  let own = 0;
  const data = new Uint8ClampedArray(p.data.length);
  for (let i = 0; i < p.data.length; i += 4) {
    const c: Rgba = [p.data[i] ?? 0, p.data[i + 1] ?? 0, p.data[i + 2] ?? 0, p.data[i + 3] ?? 0];
    if (c[3] >= 128) {
      solid += 1;
      if (distance(c, card) < INK) own += 1;
    }
    for (let k = 0; k < 3; k++) {
      data[i + k] = (card[k] ?? 0) + (((c[k] ?? 0) - (card[k] ?? 0)) * c[3]) / 255;
    }
    data[i + 3] = 255;
  }
  const surface = (box?.width ?? 0) * (box?.height ?? 0);
  if (solid < surface * 0.9 || own < surface * 0.35) return p;
  const plain = { ...p, data };
  // Nothing on it: the pale shape is the logo itself.
  return analyseCompanyLogo(plain) ? plain : p;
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
export function lookAtLogo(source: Pixels, reach: number): LogoLook | null {
  const p = withoutCard(source);
  const found = analyseCompanyLogo(p);
  if (!found) return null;
  const { background: bg, drawing: box, markWidth, showName } = found;
  // A picture without a plain background is never proposed on navy: it would be a rectangle there.
  if (bg === null) {
    const look = { original: p, alone: false, readsOnNavy: false, onNavy: null, white: null };
    return { ...look, markWidth, showName };
  }
  const drawing = cutOut(bg === "none" ? p : removeBackground(p, bg, reach), box);
  const reads = lostOn(drawing, NAVY_LUMINANCE, MIN_CONTRAST) < MAX_LOST;
  // A coloured background is part of the logo; a pale one only when the drawing needs it on paper.
  const alone =
    bg === "none" || isWhite(bg) || (isPale(bg) && lostOn(drawing, 1, PAPER_CONTRAST) < 0.5);
  const tileReads =
    bg !== "none" &&
    !isPale(bg) &&
    contrast(luminance(bg[0], bg[1], bg[2]), NAVY_LUMINANCE) >= MIN_CONTRAST;
  return {
    original: alone ? drawing : p,
    alone,
    readsOnNavy: alone ? reads : tileReads,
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
