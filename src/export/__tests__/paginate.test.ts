import { describe, expect, it } from "vitest";

import { type Fits, paginateDocument } from "../paginate";

/** jsdom has no layout: a page holds `lines` units (a title, a row, a word or a block is one). */
const holds =
  (lines: number): Fits =>
  (body) => {
    let used = 0;
    for (const el of body.querySelectorAll("h2, tr, p, .tall")) {
      if (el.closest("thead")) continue;
      used += el.classList.contains("tall") ? lines + 5 : 1;
      if (el.classList.contains("doc-text")) used += (el.textContent ?? "").split(/\s+/).length - 1;
    }
    return used <= lines;
  };

async function pagesOf(body: string, lines: number, head = "<p>ACME</p>") {
  const doc = document.implementation.createHTMLDocument("x");
  doc.body.innerHTML = `<div id="doc-head-source">${head}</div>
    <div id="doc-source">${body}</div>
    <div id="doc-foot-source"><p><span class="doc-field doc-field-page">1</span>/<span class="doc-field doc-field-pages">1</span></p></div>`;
  await paginateDocument(doc, holds(lines));
  return Array.from(doc.querySelectorAll<HTMLElement>(".doc-page"));
}

const table = (rows: string[], last = "") =>
  `<div><h2>Lignes</h2><table><colgroup><col></colgroup><thead><tr><th>Article</th></tr></thead><tbody>${rows
    .map((r) => `<tr><td>${r}</td></tr>`)
    .join("")}${last}</tbody></table></div>`;
const cells = (page: HTMLElement | undefined) =>
  Array.from(page?.querySelectorAll("td") ?? [], (td) => td.textContent);

describe("paginateDocument", () => {
  it("repeats the header, the footer and the column titles, and numbers the pages", async () => {
    const pages = await pagesOf(table(["1", "2", "3", "4", "5", "6", "7"]), 4);
    expect(pages).toHaveLength(2);
    expect(pages.map((p) => p.querySelector(".doc-head")?.textContent)).toEqual(["ACME", "ACME"]);
    expect(pages.map((p) => p.querySelector(".doc-foot")?.textContent)).toEqual(["1/2", "2/2"]);
    expect(pages.map((p) => p.querySelector("thead")?.textContent)).toEqual(["Article", "Article"]);
    expect(cells(pages[0])).toEqual(["1", "2", "3"]);
    expect(cells(pages[1])).toEqual(["4", "5", "6", "7"]);
  });

  it("loses and repeats no row, whatever the page holds", async () => {
    const rows = Array.from({ length: 23 }, (_, i) => String(i + 1));
    for (let lines = 1; lines <= 25; lines++) {
      const pages = await pagesOf(`${table(rows)}<p>fin</p>`, lines);
      expect(pages.flatMap(cells)).toEqual(rows);
      expect(pages.at(-1)?.textContent).toContain("fin");
    }
  });

  it("never prints a total alone on a page", async () => {
    const total = '<tr class="doc-with-previous"><td>Total</td></tr>';
    const pages = await pagesOf(table(["1", "2", "3"], total), 4);
    expect(cells(pages[1])).toEqual(["3", "Total"]);
  });

  it("never leaves a title alone at the bottom of a page", async () => {
    const pages = await pagesOf(`<p>a</p><p>b</p>${table(["1", "2"])}`, 3);
    expect(pages[0]?.querySelector("h2")).toBeNull();
    expect(pages[1]?.querySelector("h2")?.textContent).toBe("Lignes");
  });

  it("moves a signature row whole to the next page", async () => {
    const pages = await pagesOf('<p>a</p><div class="doc-keep"><p>x</p><p>y</p></div>', 2);
    expect(pages[0]?.textContent).not.toContain("x");
    expect(pages[1]?.querySelector(".doc-keep")?.textContent).toBe("xy");
  });

  it("continues a long text on the next page without losing a word", async () => {
    const words = Array.from({ length: 30 }, (_, i) => `mot${i}`).join(" ");
    const pages = await pagesOf(`<p class="doc-text">${words}</p>`, 12);
    expect(pages).toHaveLength(3);
    expect(pages.map((p) => p.querySelector(".doc-text")?.textContent).join(" ")).toBe(words);
  });

  it("gives a block taller than a page its own growing page", async () => {
    const pages = await pagesOf('<p>a</p><div class="tall">x</div><p>b</p>', 5);
    expect(pages).toHaveLength(3);
    expect(pages.map((p) => p.classList.contains("doc-page-long"))).toEqual([false, true, false]);
  });

  it("prints one page for an empty document and no band for an empty header", async () => {
    const pages = await pagesOf("", 5, "");
    expect(pages).toHaveLength(1);
    expect(pages[0]?.querySelector(".doc-head")).toBeNull();
  });
});
