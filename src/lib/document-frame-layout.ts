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

/** The same content in another layout. `logoHtml` is used when it has no picture yet. */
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
    case "side":
      return `${documentColumnsHtml([
        { html: pictures("left"), share: 20 },
        { html: aligned(lines, "left"), share: 80 },
      ])}${tables}`;
    case "zones":
      return `${documentColumnsHtml([
        { html: pictures("left"), share: 25 },
        { html: aligned(parts.texts, "center"), share: 50 },
        { html: aligned(parts.infos, "right"), share: 25 },
      ])}${tables}`;
  }
}
