/**
 * The one page every document printed from the screens is built on: paper, company header, footer,
 * type sizes, tables, signature boxes. A document only brings its title and content.
 */

import { KEEP_CLASS } from "@/export/paginate";

export type DocumentPaper = "A4" | "A4-landscape" | "A5";

/** The company header and footer, already sanitized (`loadDocumentFrame`). */
export interface DocumentFrame {
  headerHtml: string;
  footerHtml: string;
  company: string;
}

/** The fields a header or footer fills by itself; `page` and `pages` are set per page. */
export const DOCUMENT_FIELDS = ["company", "title", "number", "date", "page", "pages"] as const;
export type DocumentField = (typeof DOCUMENT_FIELDS)[number];

export interface PrintableSheet {
  lang: string;
  /** What the document is ("Bon de commande"). */
  title: string;
  /** Its number, when it has one ("BC-2026-0057"). */
  number: string;
  /** Print date, already in the language of the document. */
  date: string;
  paper?: DocumentPaper;
  /** Content, built with `esc` and the helpers below. */
  body: string;
  /** Rules of this document only. */
  css?: string;
  /**
   * Its pages must never be taken one for the other (isolation sheet): the number and "x / y"
   * print on each page even when the company's header and footer do not carry them.
   */
  identifyPages?: boolean;
}

const PAPER: Record<DocumentPaper, { size: string; width: string; height: string; pad: string }> = {
  A4: { size: "A4", width: "210mm", height: "296.8mm", pad: "12mm 15mm 10mm" },
  "A4-landscape": { size: "A4 landscape", width: "297mm", height: "209.8mm", pad: "10mm 12mm 8mm" },
  A5: { size: "A5", width: "148mm", height: "209.8mm", pad: "9mm 10mm 8mm" },
};

export function esc(v: string | number | null | undefined): string {
  if (v == null) return "";
  return String(v)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** Looks of the header and footer blocks; the settings editor applies the same rules. */
export const DOCUMENT_FRAME_CSS = `
  .doc-head, .doc-foot { overflow-wrap: anywhere; }
  .doc-head { flex: none; font-size: 12px; line-height: 1.35; padding-bottom: 8px; margin-bottom: 13px; border-bottom: 1px solid #1b2430; }
  .doc-foot { flex: none; font-size: 10px; line-height: 1.35; color: #5b6572; padding-top: 6px; margin-top: 8px; border-top: 1px solid #cfd5dc; }
  .doc-head p, .doc-foot p { margin: 0; min-height: 1.35em; }
  .doc-head h1, .doc-foot h1 { font-size: 22px; line-height: 1.2; margin: 0; }
  .doc-head h2, .doc-foot h2 { font-size: 17px; line-height: 1.25; margin: 0; }
  .doc-head h3, .doc-foot h3 { font-size: 14px; line-height: 1.3; margin: 0; }
  .doc-head ul, .doc-head ol, .doc-foot ul, .doc-foot ol { margin: 0; padding-left: 18px; }
  .doc-head img, .doc-foot img { max-height: 64px; max-width: 220px; object-fit: contain; vertical-align: middle; }
  .doc-head img[width], .doc-foot img[width] { max-height: none; max-width: 100%; height: auto; }
  .doc-head table, .doc-foot table { width: 100%; border-collapse: collapse; table-layout: fixed; margin: 0; }
  .doc-head td, .doc-head th, .doc-foot td, .doc-foot th { border: 1px solid #aeb6c0; padding: 3px 6px; text-align: left; vertical-align: middle; font-size: inherit; font-weight: inherit; color: inherit; background: none; }
  .doc-head .doc-zones td, .doc-foot .doc-zones td { border: 0; padding: 0 8px; }
  .doc-head .doc-zones td:first-child, .doc-foot .doc-zones td:first-child { padding-left: 0; }
  .doc-head .doc-zones td:last-child, .doc-foot .doc-zones td:last-child { padding-right: 0; }
`;

const SHEET_CSS = `
  * { box-sizing: border-box; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  html, body { margin: 0; padding: 0; }
  body { font-family: Arial, Helvetica, sans-serif; font-size: 11px; line-height: 1.4; color: #1b2430; background: #fff; }
  .doc-page { display: flex; flex-direction: column; overflow: hidden; break-after: page; background: #fff; }
  .doc-page:last-child { break-after: auto; }
  .doc-page-long { height: auto !important; overflow: visible; }
  .doc-body { flex: 1 1 0; min-height: 0; }
  .doc-page-long .doc-body { flex: none; }

  .doc-title { display: flex; align-items: flex-start; justify-content: space-between; gap: 21px; margin-bottom: 13px; }
  .doc-title h1 { font-size: 21px; line-height: 1.2; margin: 0; letter-spacing: -0.01em; }
  .doc-title .doc-subject { font-size: 13px; line-height: 1.35; margin: 5px 0 0; }
  .doc-title .doc-ref { flex: none; text-align: right; }
  .doc-title .doc-number { font-size: 15px; font-weight: 700; white-space: nowrap; }
  .doc-title .doc-date { color: #5b6572; }
  .doc-title .doc-code { display: flex; align-items: flex-start; gap: 13px; }
  .doc-title .doc-code svg { width: 64px; height: 64px; }

  .doc-section { margin-bottom: 13px; }
  .doc-section h2 { font-size: 12px; line-height: 1.3; margin: 0 0 5px; padding: 4px 8px; background: #edf0f3; border-radius: 3px; }
  .doc-section p { margin: 0 0 5px; }
  .doc-facts { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px 13px; padding: 2px 8px; }
  .doc-facts-2 { grid-template-columns: repeat(2, 1fr); }
  .doc-facts-3 { grid-template-columns: repeat(3, 1fr); }
  .doc-facts div { min-width: 0; overflow-wrap: anywhere; }
  .doc-facts .wide { grid-column: span 2; }
  .doc-facts span { display: block; color: #5b6572; font-size: 9px; line-height: 1.3; }
  .doc-facts strong { font-size: 11px; font-weight: 600; }
  .doc-text { white-space: pre-wrap; overflow-wrap: anywhere; padding: 0 8px; }

  table.doc-table { width: 100%; border-collapse: collapse; }
  .doc-table th { text-align: left; font-size: 9px; font-weight: 600; color: #5b6572; padding: 4px 8px; border-bottom: 1px solid #1b2430; vertical-align: bottom; }
  .doc-table td { padding: 5px 8px; border-bottom: 1px solid #dfe3e8; vertical-align: top; overflow-wrap: anywhere; }
  .doc-table .num { text-align: right; white-space: nowrap; font-variant-numeric: tabular-nums; }
  .doc-table .mid { text-align: center; }
  .doc-table .code { white-space: nowrap; font-weight: 600; }
  .doc-table .doc-total td { border-bottom: 0; border-top: 1px solid #1b2430; font-size: 13px; font-weight: 700; padding-top: 8px; }
  .doc-tight td { overflow-wrap: anywhere; }
  .doc-table.doc-tight .code { white-space: normal; }
  .doc-check { display: inline-block; width: 12px; height: 12px; border: 1px solid #1b2430; border-radius: 2px; line-height: 10px; text-align: center; font-size: 10px; font-weight: 700; }

  .doc-signatures { display: flex; gap: 13px; margin-top: 21px; }
  .doc-signatures > div { flex: 1; min-width: 0; min-height: 89px; border: 1px solid #aeb6c0; border-radius: 5px; padding: 8px 10px; }
  .doc-signatures strong { display: block; }
  .doc-signatures span { color: #5b6572; font-size: 9px; }
`;

/** Title line of a document: what it is, its subject, its number and date (and its QR code). */
export function docTitle(o: {
  title: string;
  subject?: string;
  number?: string;
  date?: string;
  codeSvg?: string;
}): string {
  return `<div class="doc-title ${KEEP_CLASS}">
    <div><h1>${esc(o.title)}</h1>${o.subject ? `<p class="doc-subject">${esc(o.subject)}</p>` : ""}</div>
    <div class="doc-code"><div class="doc-ref">
      ${o.number ? `<div class="doc-number">${esc(o.number)}</div>` : ""}
      ${o.date ? `<div class="doc-date">${esc(o.date)}</div>` : ""}
    </div>${o.codeSvg ?? ""}</div>
  </div>`;
}

/** A titled block; empty content prints nothing. */
export function docSection(title: string, html: string): string {
  if (!html.trim()) return "";
  return `<div class="doc-section">${title ? `<h2>${esc(title)}</h2>` : ""}${html}</div>`;
}

/** Label / value pairs side by side; a pair without a value is left out. */
export function docFacts(
  facts: { label: string; value: string | null | undefined; wide?: boolean }[],
  columns: 2 | 3 | 4 = 4,
): string {
  const cells = facts
    .filter((f) => f.value?.trim() && f.value !== "—")
    .map(
      (f) =>
        `<div${f.wide ? ' class="wide"' : ""}><span>${esc(f.label)}</span><strong>${esc(f.value)}</strong></div>`,
    )
    .join("");
  return cells ? `<div class="doc-facts doc-facts-${columns} ${KEEP_CLASS}">${cells}</div>` : "";
}

export interface DocColumn {
  label: string;
  /** `num`: right aligned figures; `mid`: centred; `code`: bold, on one line. */
  kind?: "num" | "mid" | "code";
  width?: string;
}

/** A table whose column titles come back on each page. Cells are HTML, already escaped. */
export function docTable(columns: DocColumn[], rows: string[][], lastRows = ""): string {
  const kind = (i: number) => (columns[i]?.kind ? ` class="${columns[i]?.kind}"` : "");
  return `<table class="doc-table"><thead><tr>${columns
    .map(
      (c, i) => `<th${kind(i)}${c.width ? ` style="width:${c.width}"` : ""}>${esc(c.label)}</th>`,
    )
    .join("")}</tr></thead><tbody>${rows
    .map((r) => `<tr>${r.map((v, i) => `<td${kind(i)}>${v}</td>`).join("")}</tr>`)
    .join("")}${lastRows}</tbody></table>`;
}

/** Signature boxes, never split: who signs, and the name when it is known. */
export function docSignatures(
  boxes: { who: string; name?: string | null }[],
  labels: { signature: string; date: string },
): string {
  return `<div class="doc-signatures ${KEEP_CLASS}">${boxes
    .map(
      (b) =>
        `<div><strong>${esc(b.who)}</strong>${b.name ? `${esc(b.name)}<br />` : ""}<span>${esc(labels.date)} · ${esc(labels.signature)}</span></div>`,
    )
    .join("")}</div>`;
}

/** Fills the fields of a header or footer; the page numbers wait for the pages. */
export function fillDocumentFields(
  html: string,
  values: Partial<Record<DocumentField, string>>,
): string {
  if (!html.includes("doc-field")) return html;
  const holder = new DOMParser().parseFromString(html, "text/html");
  for (const field of DOCUMENT_FIELDS) {
    const value = values[field];
    if (value === undefined) continue;
    for (const el of holder.querySelectorAll(`.doc-field-${field}`)) el.textContent = value;
  }
  return holder.body.innerHTML;
}

/** The line added to the footer of a sheet whose pages must be identified, when it is needed. */
function pageIdentity(sheet: PrintableSheet, frame: DocumentFrame): string {
  if (!sheet.identifyPages) return "";
  const carried = `${frame.headerHtml}${frame.footerHtml}`;
  const fields = ["number", "page", "pages"] as const;
  if (fields.every((name) => new RegExp(`doc-field-${name}(?![a-z])`).test(carried))) return "";
  const [number, page, pages] = fields.map(
    (name) => `<span class="doc-field doc-field-${name}"></span>`,
  );
  return `<p>${number} · ${page} / ${pages}</p>`;
}

/** The complete HTML of a document, before it is laid out in pages (`paginateDocument`). */
export function buildDocumentHtml(sheet: PrintableSheet, frame: DocumentFrame): string {
  const paper = PAPER[sheet.paper ?? "A4"];
  const values = {
    company: frame.company,
    title: sheet.title,
    number: sheet.number,
    date: sheet.date,
    page: "1",
    pages: "1",
  };
  return `<!DOCTYPE html>
<html lang="${esc(sheet.lang)}">
<head>
  <meta charset="utf-8" />
  <title>${esc([sheet.title, sheet.number].filter(Boolean).join(" — "))}</title>
  <style>
    @page { size: ${paper.size}; margin: 0; }
    ${SHEET_CSS}
    .doc-page { width: ${paper.width}; height: ${paper.height}; padding: ${paper.pad}; }
    ${DOCUMENT_FRAME_CSS}
    ${sheet.css ?? ""}
  </style>
</head>
<body>
  <div id="doc-head-source">${fillDocumentFields(frame.headerHtml, values)}</div>
  <div id="doc-source">${sheet.body}</div>
  <div id="doc-foot-source">${fillDocumentFields(`${frame.footerHtml}${pageIdentity(sheet, frame)}`, values)}</div>
</body>
</html>`;
}
