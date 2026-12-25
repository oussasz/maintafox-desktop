/** Ready layouts of the header and footer: they rearrange what is there and remove nothing. */

/** Picture left and text beside it; left, centre and right zones; everything centred. */
export const FRAME_LAYOUTS = ["side", "zones", "centre"] as const;
export type FrameLayout = (typeof FRAME_LAYOUTS)[number];

/** The number, date or page of the document: these lines go to the right-hand zone. */
const INFO_FIELDS = ["title", "number", "date", "page", "pages"]
  .map((f) => `.doc-field-${f}`)
  .join(",");

interface FrameParts {
  pictures: string[];
  texts: HTMLElement[];
  infos: HTMLElement[];
  /** Bordered tables stay as they are, under the layout. */
  tables: string[];
}

function readParts(html: string): FrameParts {
  const parts: FrameParts = { pictures: [], texts: [], infos: [], tables: [] };
  const visit = (block: HTMLElement) => {
    if (block.matches("table.doc-zones")) {
      for (const cell of block.querySelectorAll("td, th")) visitAll(cell);
      return;
    }
    if (block.matches("table")) {
      parts.tables.push(block.outerHTML);
      return;
    }
    for (const img of block.querySelectorAll("img")) {
      parts.pictures.push(img.outerHTML);
      img.remove();
    }
    if (!block.textContent?.trim() && !block.querySelector(".doc-field")) return;
    (block.querySelector(INFO_FIELDS) ? parts.infos : parts.texts).push(block);
  };
  const visitAll = (parent: Element) =>
    (Array.from(parent.children) as HTMLElement[]).forEach(visit);
  visitAll(new DOMParser().parseFromString(html, "text/html").body);
  return parts;
}

function aligned(blocks: HTMLElement[], align: "left" | "center" | "right"): string {
  return blocks
    .map((block) => {
      if (!block.matches("ul, ol")) block.style.textAlign = align;
      return block.outerHTML;
    })
    .join("");
}

/** Borderless columns, each with its share of the page width. */
export function documentColumnsHtml(columns: { html: string; share: number }[]): string {
  const cells = columns
    .map(({ html, share }) => `<td style="width: ${share}%">${html || "<p></p>"}</td>`)
    .join("");
  return `<table class="doc-zones"><tbody><tr>${cells}</tr></tbody></table>`;
}

/** Width of the text on a portrait A4 page, in CSS pixels (210 mm less the margins). */
export const PAGE_TEXT_WIDTH = 680;
const PICTURE_GAP = 18;

/** Share of the page for a column of pictures: as wide as they print, 40 % at most. */
export function pictureColumnShare(picturesHtml: string): number {
  const holder = new DOMParser().parseFromString(picturesHtml, "text/html");
  const width = Array.from(holder.querySelectorAll("img")).reduce(
    (sum, img) => sum + (Number.parseInt(img.getAttribute("width") ?? "", 10) || 0),
    0,
  );
  if (width === 0) return 20;
  return Math.min(40, Math.ceil(((width + PICTURE_GAP) / PAGE_TEXT_WIDTH) * 100));
}

/** True when a layout adds the company logo: no picture yet, one inside a bordered table aside. */
export function layoutTakesLogo(html: string): boolean {
  return readParts(html).pictures.length === 0;
}

/** The same content in another layout. `logoHtml` is used when `layoutTakesLogo`. */
export function applyFrameLayout(
  html: string,
  layout: FrameLayout,
  logoHtml: string | null,
): string {
  const parts = readParts(html);
  if (parts.pictures.length === 0 && logoHtml) parts.pictures.push(logoHtml);
  const pictures = (align: string) =>
    parts.pictures.length > 0
      ? `<p style="text-align: ${align}">${parts.pictures.join(" ")}</p>`
      : "";
  const lines = [...parts.texts, ...parts.infos];
  const tables = parts.tables.join("");
  switch (layout) {
    case "centre":
      return `${pictures("center")}${aligned(lines, "center")}${tables}`;
    case "side": {
      if (parts.pictures.length === 0) return `${aligned(lines, "left")}${tables}`;
      const share = pictureColumnShare(pictures("left"));
      return `${documentColumnsHtml([
        { html: pictures("left"), share },
        { html: aligned(lines, "left"), share: 100 - share },
      ])}${tables}`;
    }
    case "zones":
      return `${documentColumnsHtml([
        { html: pictures("left"), share: 25 },
        { html: aligned(parts.texts, "center"), share: 50 },
        { html: aligned(parts.infos, "right"), share: 25 },
      ])}${tables}`;
  }
}
