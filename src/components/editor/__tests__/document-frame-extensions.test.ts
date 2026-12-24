import { Editor } from "@tiptap/react";
import { afterEach, describe, expect, it } from "vitest";

import { DOCUMENT_FIELDS, type DocumentField } from "@/export/templates/document-page";
import { PAGE_TEXT_WIDTH } from "@/lib/document-frame-layout";
import { sanitizeDocumentHeaderHtml } from "@/lib/document-header-sanitize";

import {
  clampPictureWidth,
  documentFrameExtensions,
  fitColumns,
} from "../document-frame-extensions";

const texts = Object.fromEntries(DOCUMENT_FIELDS.map((f) => [f, `<${f}>`])) as Record<
  DocumentField,
  string
>;
const parse = (html: string) => new DOMParser().parseFromString(html, "text/html");
let editor: Editor | undefined;
const open = (content: string) => {
  editor = new Editor({
    extensions: documentFrameExtensions({ labels: texts, samples: texts, placeholder: "" }),
    content,
  });
  return editor;
};
afterEach(() => editor?.destroy());

describe("what the header and footer editor stores", () => {
  it("gives back sizes, colours, pictures, zones and fields as they were saved", () => {
    const html =
      '<table class="doc-zones"><tbody><tr>' +
      '<td style="width: 20%"><p><img src="data:image/png;base64,AA" alt="Logo" width="120"></p></td>' +
      '<td style="width: 80%"><p style="text-align: right"><span style="font-size: 14pt; color: rgb(29, 78, 216)">ACME</span> ' +
      '<span class="doc-field doc-field-company">x</span></p></td></tr></tbody></table>';
    const out = open(html).getHTML();
    const doc = parse(out);
    expect(doc.querySelector("table")?.className).toBe("doc-zones");
    expect(doc.querySelector("img")?.getAttribute("width")).toBe("120");
    expect(doc.querySelector("span")?.style.fontSize).toBe("14pt");
    expect(doc.querySelector("span")?.style.color).toBe("rgb(29, 78, 216)");
    expect(doc.querySelector(".doc-field-company")?.textContent).toBe("<company>");
    expect(Number.parseFloat(doc.querySelector("td")?.style.width ?? "")).toBe(20);
    // Nothing written by the editor is lost when it is saved.
    const saved = parse(sanitizeDocumentHeaderHtml(out));
    expect(saved.body.querySelectorAll("*")).toHaveLength(doc.body.querySelectorAll("*").length);
  });

  it("keeps a header saved by the earlier editor", () => {
    const old =
      '<h2 style="text-align: center">ACME</h2><p><strong>Zone</strong> <em>14</em> <u>x</u></p>' +
      "<ul><li><p>ISO 9001</p></li></ul>";
    const doc = parse(open(old).getHTML());
    expect(doc.body.textContent).toBe(parse(old).body.textContent);
    expect(doc.querySelector("h2")?.style.textAlign).toBe("center");
    expect(doc.querySelectorAll("strong, em, u, li")).toHaveLength(4);
  });

  it("keeps a picture inside the page", () => {
    expect(clampPictureWidth(5000)).toBe(PAGE_TEXT_WIDTH);
    expect(clampPictureWidth(2)).toBe(16);
  });
});

describe("column widths", () => {
  it("moves the border between two columns", () => {
    expect(fitColumns([196, 340, 204], [136, 340, 204])).toEqual([196, 280, 204]);
  });

  it("shares the page again when the next column has no room, or a column was added", () => {
    const widths = fitColumns([600, 100, 100], [480, 100, 100]);
    expect(widths?.reduce((a, b) => a + b, 0)).toBeCloseTo(PAGE_TEXT_WIDTH, -1);
    expect(widths?.every((w) => w >= 24)).toBe(true);
    expect(fitColumns([340, 340, null], [340, 340])).toHaveLength(3);
  });

  it("changes nothing when the table fills the page or no width was chosen", () => {
    expect(fitColumns([136, 544], [136, 544])).toBeNull();
    expect(fitColumns([null, null], null)).toBeNull();
  });

  it("fits the table while the document changes", () => {
    const ed = open(
      '<table><tbody><tr><td style="width: 20%"><p>a</p></td><td style="width: 80%"><p>b</p></td></tr></tbody></table>',
    );
    ed.view.dispatch(
      ed.state.tr.setNodeMarkup(2, null, { colspan: 1, rowspan: 1, colwidth: [340] }),
    );
    const cells = parse(ed.getHTML()).querySelectorAll<HTMLElement>("td");
    expect(Array.from(cells, (td) => Number.parseFloat(td.style.width))).toEqual([50, 50]);
  });
});
