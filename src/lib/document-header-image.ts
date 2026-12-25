/**
 * Pictures placed in the document header (pasted, dropped or the logo) are stored inline in the
 * header text as `data:` URLs, and the engine refuses a header over `DOCUMENT_HEADER_MAX_BYTES`.
 * A picture is therefore re-encoded smaller before it is inserted, and refused with the reason
 * when that is not possible.
 */
import { DOCUMENT_HEADER_MAX_BYTES } from "@/lib/document-header-sanitize";

/** One picture may use at most this share of the header limit, so text and a table still fit. */
export const HEADER_IMAGE_MAX_BYTES = Math.floor(DOCUMENT_HEADER_MAX_BYTES / 3);

/** Printed letterhead pictures never need more width than this (pixels). */
const MAX_WIDTH_PX = 600;
const SCALES = [1, 0.75, 0.5, 0.35, 0.25];
const QUALITIES = [0.85, 0.7, 0.5];

/** Size in bytes of the file a `data:` URL holds. */
export function dataUrlBytes(dataUrl: string): number {
  const comma = dataUrl.indexOf(",");
  if (comma < 0) return dataUrl.length;
  const base64 = dataUrl.slice(comma + 1);
  const padding = base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0;
  return Math.floor((base64.length * 3) / 4) - padding;
}

/** The (width, height) the picture is drawn at for a scale step, never wider than the print width. */
export function scaledSize(width: number, height: number, scale: number): [number, number] {
  const ratio = Math.min(1, MAX_WIDTH_PX / width) * scale;
  return [Math.max(1, Math.round(width * ratio)), Math.max(1, Math.round(height * ratio))];
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new window.Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("image unreadable"));
    img.src = src;
  });
}

function readAsDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error("file unreadable"));
    reader.readAsDataURL(blob);
  });
}

/** Why a picture cannot be placed: its file, its weight once reduced, or this PC's conversion. */
export type HeaderPictureProblem = "unreadable" | "tooHeavy" | "conversion";

/**
 * The drawn picture in the types this window can make, best first. The Linux window cannot make
 * WebP (a canvas then answers with a PNG): PNG is used there, then JPEG on the white of the paper.
 */
function* encodings(canvas: HTMLCanvasElement, ctx: CanvasRenderingContext2D): Generator<string> {
  if (canvas.toDataURL("image/webp").startsWith("data:image/webp")) {
    for (const quality of QUALITIES) yield canvas.toDataURL("image/webp", quality);
    return;
  }
  yield canvas.toDataURL("image/png");
  ctx.globalCompositeOperation = "destination-over";
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  for (const quality of QUALITIES) yield canvas.toDataURL("image/jpeg", quality);
}

/**
 * Re-encode a picture smaller step by step (width, then quality), until it fits
 * `HEADER_IMAGE_MAX_BYTES`.
 */
function shrink(img: HTMLImageElement): { src: string } | { problem: HeaderPictureProblem } {
  let converted = false;
  try {
    for (const scale of SCALES) {
      const [w, h] = scaledSize(img.naturalWidth, img.naturalHeight, scale);
      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext("2d");
      if (!ctx) break;
      ctx.drawImage(img, 0, 0, w, h);
      for (const src of encodings(canvas, ctx)) {
        // A canvas that cannot be written answers "data:,".
        if (!src.startsWith("data:image/")) continue;
        converted = true;
        if (dataUrlBytes(src) <= HEADER_IMAGE_MAX_BYTES) return { src };
      }
    }
  } catch (err) {
    console.error("[document-header] picture conversion failed:", err);
    return { problem: "conversion" };
  }
  return { problem: converted ? "tooHeavy" : "conversion" };
}

/** Height a new picture prints at until it is resized, and its largest width (pixels). */
const NEW_PICTURE_HEIGHT = 64;
const NEW_PICTURE_MAX_WIDTH = 220;

export interface HeaderPicture {
  src: string;
  width: number;
}

/**
 * A picture (file or `data:` URL) shrunk for storage, with the width it first prints at, or the
 * reason why it cannot be placed.
 */
export async function headerPicture(
  source: Blob | string,
): Promise<HeaderPicture | { problem: HeaderPictureProblem }> {
  let img: HTMLImageElement;
  try {
    img = await loadImage(typeof source === "string" ? source : await readAsDataUrl(source));
  } catch {
    return { problem: "unreadable" };
  }
  if (!img.naturalWidth || !img.naturalHeight) return { problem: "unreadable" };
  const shrunk = shrink(img);
  if ("problem" in shrunk) return shrunk;
  const [w, h] = scaledSize(img.naturalWidth, img.naturalHeight, 1);
  const width = Math.min(NEW_PICTURE_MAX_WIDTH, w, (NEW_PICTURE_HEIGHT * w) / h);
  return { src: shrunk.src, width: Math.max(1, Math.round(width)) };
}

export function headerPictureHtml(picture: HeaderPicture, alt: string): string {
  const img = document.createElement("img");
  img.setAttribute("src", picture.src);
  img.setAttribute("alt", alt);
  img.setAttribute("width", String(picture.width));
  return img.outerHTML;
}
