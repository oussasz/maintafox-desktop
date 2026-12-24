/**
 * Lays a printable document out as real pages: every page carries the company header, the footer
 * and its number, tables continue with their column titles, and nothing is cut in the middle.
 *
 * Done here, not left to the print engine, because none of the webviews can repeat a header made
 * of pictures and tables and number the pages. The settings preview uses the same pages, so what
 * the user sees is what the printer gets.
 */

/** Blocks that never leave their title alone at the bottom of a page. */
const HEADINGS = new Set(["H1", "H2", "H3", "H4"]);
const CONTAINERS = new Set(["DIV", "SECTION", "TABLE", "UL", "OL"]);

/** Never split over two pages (a signature row, an isolation tag). */
export const KEEP_CLASS = "doc-keep";
/** Free text that may continue on the next page. */
export const TEXT_CLASS = "doc-text";
/** A table row that stays with the row before it (a total). */
export const KEEP_WITH_PREVIOUS_CLASS = "doc-with-previous";

/** The header and footer may take at most this share of a page; a taller one is drawn smaller. */
const MAX_FRAME_SHARE = 0.45;
/** Pictures that never finish decoding do not block the print. */
const IMAGE_TIMEOUT_MS = 3000;

/** True while the content of a page body is inside the page. */
export type Fits = (body: HTMLElement) => boolean;

const fitsOnPage: Fits = (body) => {
  const last = body.lastElementChild;
  if (!last) return true;
  return last.getBoundingClientRect().bottom <= body.getBoundingClientRect().bottom + 0.5;
};

/** Where the pieces of a split element go: the rows of a table, else the element itself. */
function contentOf(el: Element): Element {
  return el.tagName === "TABLE" ? (el.querySelector(":scope > tbody") ?? el) : el;
}

function canSplit(el: Element): boolean {
  if (el.classList.contains(KEEP_CLASS)) return false;
  return CONTAINERS.has(el.tagName) && contentOf(el).childElementCount > 0;
}

/** An empty copy of a container; a table keeps its column widths and titles. */
function shellOf(el: Element): Element {
  const shell = el.cloneNode(false) as Element;
  if (el.tagName === "TABLE") {
    for (const child of Array.from(el.children)) {
      if (child.tagName === "COLGROUP" || child.tagName === "THEAD") {
        shell.append(child.cloneNode(true));
      } else if (child.tagName === "TBODY") {
        shell.append(child.cloneNode(false));
        break;
      }
    }
  }
  return shell;
}

/** Moves as many whole words as fit from `el` to the end of `target`; false when none fits. */
function splitText(target: Element, el: Element, fits: () => boolean): boolean {
  const words = (el.textContent ?? "").trimStart().match(/\s*\S+/g) ?? [];
  const part = el.cloneNode(false) as Element;
  target.append(part);
  let low = 0;
  let high = words.length;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    part.textContent = words.slice(0, middle).join("");
    if (fits()) low = middle;
    else high = middle - 1;
  }
  if (low === 0) {
    part.remove();
    return false;
  }
  part.textContent = words.slice(0, low).join("");
  el.textContent = words.slice(low).join("").trimStart();
  return true;
}

/** Marks the page of a block taller than a whole page: it grows, the print engine continues it. */
const LONG_PAGE_CLASS = "doc-page-long";
/** A table wider than its place (a code without spaces): its words may break anywhere. */
const TIGHT_CLASS = "doc-tight";

const onlyHeadings = (el: Element) =>
  Array.from(el.children).every((child) => HEADINGS.has(child.tagName));

/**
 * Places `el` at the end of `target` as far as the page allows. Returns null when all of it is
 * placed, else what remains for the next page (`el` itself, untouched, when nothing fitted).
 * `first`: nothing is on the page yet, so something must go on it, even a block that is too tall.
 */
function place(target: Element, el: Element, fits: () => boolean, first: boolean): Element | null {
  target.append(el);
  if (fits()) return null;
  el.remove();
  if (el.classList.contains(TEXT_CLASS) && el.childElementCount === 0) {
    if (splitText(target, el, fits) || !first) return el;
  }
  if (!canSplit(el)) {
    if (!first) return el;
    target.append(el);
    el.closest(".doc-page")?.classList.add(LONG_PAGE_CLASS);
    return null;
  }

  const part = shellOf(el);
  target.append(part);
  const from = contentOf(el);
  const into = contentOf(part);
  while (from.firstElementChild) {
    const child = from.firstElementChild;
    const rest = place(into, child, fits, first && onlyHeadings(into));
    if (rest) {
      from.prepend(rest);
      break;
    }
  }
  if (!from.firstElementChild) return null;
  // A title never stays alone at the bottom, and a total never starts a page alone.
  while (into.lastElementChild && HEADINGS.has(into.lastElementChild.tagName)) {
    from.prepend(into.lastElementChild);
  }
  while (
    into.childElementCount > 1 &&
    into.lastElementChild &&
    from.firstElementChild?.classList.contains(KEEP_WITH_PREVIOUS_CLASS)
  ) {
    from.prepend(into.lastElementChild);
  }
  if (into.childElementCount === 0) part.remove();
  return el;
}

async function picturesReady(doc: Document): Promise<void> {
  const decoded = Array.from(doc.images).map((img) =>
    typeof img.decode === "function" ? img.decode().catch(() => undefined) : undefined,
  );
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    Promise.all(decoded),
    new Promise((resolve) => {
      timer = setTimeout(resolve, IMAGE_TIMEOUT_MS);
    }),
  ]);
  clearTimeout(timer);
}

/** A table never leaves the page on the right, where its last column would be cut. */
function tightenTables(root: Element): void {
  for (const table of root.querySelectorAll("table")) {
    const parent = table.parentElement;
    if (!parent) continue;
    const { paddingLeft, paddingRight } = getComputedStyle(parent);
    const room =
      parent.clientWidth - Number.parseFloat(paddingLeft) - Number.parseFloat(paddingRight);
    if (table.getBoundingClientRect().width > room + 0.5) table.classList.add(TIGHT_CLASS);
  }
}

/** Draws a header or footer that would leave too little room for the document smaller. */
function limitFrame(page: HTMLElement): void {
  const parts = Array.from(
    page.querySelectorAll<HTMLElement>(":scope > .doc-head, :scope > .doc-foot"),
  );
  const used = parts.reduce((sum, part) => sum + part.getBoundingClientRect().height, 0);
  const allowed = page.getBoundingClientRect().height * MAX_FRAME_SHARE;
  if (used <= allowed || used === 0) return;
  for (const part of parts) part.style.setProperty("zoom", String(allowed / used));
}

/**
 * Turns the document written by `buildDocumentHtml` (header, content and footer one after the
 * other) into its pages.
 */
export async function paginateDocument(doc: Document, fits: Fits = fitsOnPage): Promise<void> {
  const source = doc.getElementById("doc-source");
  if (!source) return;
  const head = doc.getElementById("doc-head-source");
  const foot = doc.getElementById("doc-foot-source");
  await picturesReady(doc);
  // The preview wrote another document meanwhile: that one has its own run.
  if (!source.isConnected) return;
  for (const el of [source, head, foot]) el?.remove();

  const pages: HTMLElement[] = [];
  const addPage = (): HTMLElement => {
    const page = doc.createElement("section");
    page.className = "doc-page";
    const body = doc.createElement("div");
    body.className = "doc-body";
    const framed = (from: HTMLElement | null, tag: "header" | "footer", className: string) => {
      if (!from?.childNodes.length) return;
      const part = doc.createElement(tag);
      part.className = className;
      part.append(...Array.from(from.childNodes, (n) => n.cloneNode(true)));
      page.append(part);
    };
    framed(head, "header", "doc-head");
    page.append(body);
    framed(foot, "footer", "doc-foot");
    doc.body.append(page);
    limitFrame(page);
    pages.push(page);
    return body;
  };

  let body = addPage();
  // Measured at the width of the page, before anything is split.
  body.append(source);
  tightenTables(source);
  source.remove();
  while (source.firstElementChild) {
    const el = source.firstElementChild;
    const page = body;
    // After a block taller than the page nothing more goes on that page.
    const room = () => !page.parentElement?.classList.contains(LONG_PAGE_CLASS) && fits(page);
    const rest = place(body, el, room, body.childElementCount === 0);
    if (!rest) continue;
    if (body.childElementCount === 0) {
      // Nothing could go on an empty page: print it whole rather than try the same page for ever.
      body.append(rest);
      page.parentElement?.classList.add(LONG_PAGE_CLASS);
      continue;
    }
    if (rest.parentElement !== source) source.prepend(rest);
    body = addPage();
  }

  pages.forEach((page, index) => {
    for (const el of page.querySelectorAll(".doc-field-page")) el.textContent = String(index + 1);
    for (const el of page.querySelectorAll(".doc-field-pages")) {
      el.textContent = String(pages.length);
    }
  });

  // A picture of the header that took its size late pushes the content down: such a page grows,
  // so that no row is ever hidden under the footer.
  await picturesReady(doc);
  for (const page of pages) {
    const content = page.querySelector<HTMLElement>(":scope > .doc-body");
    if (content && !fits(content)) page.classList.add(LONG_PAGE_CLASS);
  }
}
