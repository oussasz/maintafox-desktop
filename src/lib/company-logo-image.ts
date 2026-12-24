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
  /** What is kept in the original colours: the drawing, or all of it when the background is coloured. */
  crop: Box;
  /** Width of the icon at the left of a long logo, in drawing pixels; null when none stands apart. */
  markWidth: number | null;
  /** The logo is only an icon: the company name goes beside it. */
  showName: boolean;
  /** Its own colours can be read on the menu's navy. */
  readsOnNavy: boolean;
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
  const first = corners[0] as Rgba;
  return corners.every((c) => c[3] > 239 && distance(c, first) < 24) ? first : null;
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
  let seen = 0;
  let weakOnNavy = 0;
  let weakOnWhite = 0;
  for (let y = 0; y < p.height; y++) {
    for (let x = 0; x < p.width; x++) {
      const c = pixelAt(p, x, y);
      if (!isInk(c)) continue;
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
      if (c[3] < 128) continue;
      const l = luminance(c[0], c[1], c[2]);
      seen += 1;
      if (contrast(l, NAVY_LUMINANCE) < MIN_CONTRAST) weakOnNavy += 1;
      if (contrast(l, 1) < MIN_CONTRAST) weakOnWhite += 1;
    }
  }
  if (right < 0 || seen === 0) return null;

  const drawing = { x: left, y: top, width: right - left + 1, height: bottom - top + 1 };
  // A coloured or full picture brings its own background, part of the logo on paper: kept whole.
  const ownBackground = bg === null || (bg !== "none" && !isWhite(bg));
  const crop = ownBackground ? { x: 0, y: 0, width: p.width, height: p.height } : drawing;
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

  return {
    background: bg,
    drawing,
    crop,
    markWidth,
    showName: !long,
    readsOnNavy:
      bg !== null && bg !== "none" && ownBackground
        ? contrast(luminance(bg[0], bg[1], bg[2]), NAVY_LUMINANCE) >= MIN_CONTRAST
        : weakOnNavy / seen < 0.12 || weakOnNavy <= weakOnWhite,
  };
}

function isWhite(c: Rgba): boolean {
  return luminance(c[0], c[1], c[2]) > 0.85;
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
    far[i] = distance(pixelAt(p, i % width, Math.floor(i / width)), bg);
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
  found: LogoAnalysis;
}

/** The file, drawn at working size and analysed. */
async function readLogoFile(file: File): Promise<Drawn> {
  if (!COMPANY_LOGO_TYPES.includes(file.type)) throw new CompanyLogoError("type");
  if (file.size > COMPANY_LOGO_MAX_SOURCE_BYTES) throw new CompanyLogoError("tooLarge");
  const img = await loadImage(await readAsDataUrl(file));
  if (!img.naturalWidth || !img.naturalHeight) throw new CompanyLogoError("unreadable");

  const vector = file.type === "image/svg+xml";
  const fit = ANALYSIS_MAX_PX / Math.max(img.naturalWidth, img.naturalHeight);
  const ratio = vector ? fit : Math.min(MAX_ENLARGE, fit);
  const width = Math.max(1, Math.round(img.naturalWidth * ratio));
  const height = Math.max(1, Math.round(img.naturalHeight * ratio));
  const [, ctx] = canvas2d(width, height);
  ctx.drawImage(img, 0, 0, width, height);
  const { data } = ctx.getImageData(0, 0, width, height);
  const pixels = { data, width, height };
  const found = analyseCompanyLogo(pixels);
  if (!found) throw new CompanyLogoError("unreadable");
  return { pixels, ratio: vector ? 1 : Math.max(1, ratio), found };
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

/** How far an edge spreads once the file is enlarged. */
const edgeReach = (ratio: number) => Math.ceil(2 * ratio);

/** The logo in white, or null when no clean version can be made. */
function whiteVersion({ pixels, found }: Drawn): LogoPicture | null {
  if (found.background === null) return null;
  const drawing = cutOut(pixels, found.drawing);
  const [r, g, b] = found.background === "none" ? [0, 0, 0] : found.background;
  const mask = whiteLogoMask(drawing, found.background === "none" ? "none" : [r, g, b]);
  if (!mask) return null;
  const data = new Uint8ClampedArray(mask.length * 4).fill(255);
  mask.forEach((white, i) => {
    data[i * 4 + 3] = white * 255;
  });
  return encode({ ...drawing, data }, found.markWidth);
}

/** Throws a `CompanyLogoError` that says why the file cannot be used. */
export async function prepareCompanyLogo(file: File): Promise<CompanyLogo> {
  const drawn = await readLogoFile(file);
  const { pixels, ratio, found } = drawn;
  const { background: bg, crop } = found;
  const paper = bg !== null && bg !== "none" && isWhite(bg);
  const kept = paper ? removeBackground(pixels, bg, edgeReach(ratio)) : pixels;
  const white = whiteVersion(drawn);
  return {
    ...encode(cutOut(kept, crop), crop === found.drawing ? found.markWidth : null),
    showName: found.showName,
    menuStyle: found.readsOnNavy ? "original" : white ? "white" : "name",
    white,
  };
}

/** The administrator's own version for the menu: any picture that can be read on navy. */
export async function prepareMenuLogo(file: File): Promise<LogoPicture> {
  const { pixels, ratio, found } = await readLogoFile(file);
  const { background: bg, drawing } = found;
  const clear =
    bg === null || bg === "none" ? pixels : removeBackground(pixels, bg, edgeReach(ratio));
  const alone = cutOut(clear, drawing);
  if (bg === null || !analyseCompanyLogo(alone)?.readsOnNavy) {
    throw new CompanyLogoError("notWhite");
  }
  return encode(alone, found.markWidth);
}
