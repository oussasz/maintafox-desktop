/**
 * Prepares the company logo chosen by the administrator before it is stored: empty margins are cut
 * off, the picture is made small enough to travel with the settings to the other PCs, and the way
 * it is shown in the navy menu is proposed (name beside it, white plate behind it).
 */
import { dataUrlBytes } from "@/lib/document-header-image";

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

export interface LogoAnalysis {
  /** The part that holds the drawing, without its empty margins. */
  crop: { x: number; y: number; width: number; height: number };
  /** Width of the icon at the left of a long logo, in crop pixels; null when none stands apart. */
  markWidth: number | null;
  /** The logo is only an icon: the company name goes beside it. */
  showName: boolean;
  /** Its colours do not read on navy: it stands on a white plate. */
  whitePlate: boolean;
}

export interface PreparedCompanyLogo {
  dataUrl: string;
  width: number;
  height: number;
  markWidth: number | null;
  showName: boolean;
  whitePlate: boolean;
}

export type CompanyLogoRefusal = "type" | "tooLarge" | "unreadable";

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
  if (corners.every((c) => c[3] < 16)) return "none";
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
  const isInk = (c: Rgba) => c[3] >= 16 && (bg === "none" || bg === null || distance(c, bg) >= 24);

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

  const whiteBackground = Array.isArray(bg) && luminance(bg[0], bg[1], bg[2]) > 0.85;
  // A coloured or full picture brings its own background: it is kept whole and needs no plate.
  const keepsBackground = bg !== "none" && !whiteBackground;
  const crop = keepsBackground
    ? { x: 0, y: 0, width: p.width, height: p.height }
    : { x: left, y: top, width: right - left + 1, height: bottom - top + 1 };
  const long = crop.width / crop.height >= LONG_RATIO;

  let markWidth: number | null = null;
  if (long && !keepsBackground) {
    const ink = Array.from({ length: crop.width }, (_, x) => {
      for (let y = 0; y < crop.height; y++) {
        if (isInk(pixelAt(p, crop.x + x, crop.y + y))) return true;
      }
      return false;
    });
    markWidth = findMark(ink, crop.height);
  }

  return {
    crop,
    markWidth,
    showName: !long,
    whitePlate:
      whiteBackground ||
      (!keepsBackground && weakOnNavy / seen >= 0.12 && weakOnNavy > weakOnWhite),
  };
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

/** Throws a `CompanyLogoError` that says why the file cannot be used. */
export async function prepareCompanyLogo(file: File): Promise<PreparedCompanyLogo> {
  if (!COMPANY_LOGO_TYPES.includes(file.type)) throw new CompanyLogoError("type");
  if (file.size > COMPANY_LOGO_MAX_SOURCE_BYTES) throw new CompanyLogoError("tooLarge");
  const img = await loadImage(await readAsDataUrl(file));
  if (!img.naturalWidth || !img.naturalHeight) throw new CompanyLogoError("unreadable");

  // A small drawing (SVG) is enlarged, so it stays sharp once stored.
  const vector = file.type === "image/svg+xml";
  const fit = ANALYSIS_MAX_PX / Math.max(img.naturalWidth, img.naturalHeight);
  const ratio = vector ? fit : Math.min(1, fit);
  const width = Math.max(1, Math.round(img.naturalWidth * ratio));
  const height = Math.max(1, Math.round(img.naturalHeight * ratio));
  const [source, ctx] = canvas2d(width, height);
  ctx.drawImage(img, 0, 0, width, height);
  const { data } = ctx.getImageData(0, 0, width, height);
  const found = analyseCompanyLogo({ data, width, height });
  if (!found) throw new CompanyLogoError("unreadable");

  const { crop } = found;
  const base = Math.min(
    1,
    COMPANY_LOGO_MAX_WIDTH / crop.width,
    COMPANY_LOGO_MAX_HEIGHT / crop.height,
  );
  for (const scale of SCALES) {
    const w = Math.max(1, Math.round(crop.width * base * scale));
    const h = Math.max(1, Math.round(crop.height * base * scale));
    const [out, outCtx] = canvas2d(w, h);
    outCtx.drawImage(source, crop.x, crop.y, crop.width, crop.height, 0, 0, w, h);
    const dataUrl = out.toDataURL("image/png");
    if (dataUrlBytes(dataUrl) <= COMPANY_LOGO_MAX_BYTES) {
      return {
        dataUrl,
        width: w,
        height: h,
        markWidth:
          found.markWidth === null
            ? null
            : Math.min(w, Math.max(1, Math.round((found.markWidth * w) / crop.width))),
        showName: found.showName,
        whitePlate: found.whitePlate,
      };
    }
  }
  throw new CompanyLogoError("tooLarge");
}
