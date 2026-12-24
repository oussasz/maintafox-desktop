/**
 * What the header and footer editor can hold: text with size and colour, pictures that keep a
 * width, simple tables (bordered, or borderless "zones"), and fields a document fills by itself.
 * Everything is stored with the tags and attributes of `document-header-sanitize.ts`.
 */
import Image from "@tiptap/extension-image";
import Placeholder from "@tiptap/extension-placeholder";
import TextAlign from "@tiptap/extension-text-align";
import type { Node as DocNode } from "@tiptap/pm/model";
import { Plugin, type Transaction } from "@tiptap/pm/state";
import { TableMap, TableView, columnResizing, goToNextCell, tableEditing } from "@tiptap/pm/tables";
import { type Extensions, Mark, Node, mergeAttributes } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";

import { DOCUMENT_FIELDS, type DocumentField } from "@/export/templates/document-page";

/** Width of the text on a portrait A4 page, in CSS pixels (210 mm less the margins). */
export const PAGE_TEXT_WIDTH = 680;
const PICTURE_MIN_WIDTH = 16;
const COLUMN_MIN_WIDTH = 24;

export function clampPictureWidth(width: number): number {
  return Math.round(Math.min(PAGE_TEXT_WIDTH, Math.max(PICTURE_MIN_WIDTH, width)));
}

/** Size and colour of a run of text. */
export const TextStyle = Mark.create({
  name: "textStyle",
  addAttributes() {
    return {
      fontSize: {
        default: null,
        parseHTML: (el) => el.style.fontSize || null,
        renderHTML: ({ fontSize }) => (fontSize ? { style: `font-size: ${fontSize}` } : {}),
      },
      color: {
        default: null,
        parseHTML: (el) => el.style.color || null,
        renderHTML: ({ color }) => (color ? { style: `color: ${color}` } : {}),
      },
    };
  },
  parseHTML() {
    return [
      {
        tag: "span[style]",
        getAttrs: (el) => (el.style.fontSize || el.style.color ? null : false),
      },
    ];
  },
  renderHTML({ HTMLAttributes }) {
    return ["span", HTMLAttributes, 0];
  },
});

/** A picture on the line of text, resized by its corner; the proportions are kept. */
const Picture = Image.extend({
  addAttributes() {
    return {
      src: { default: null },
      alt: { default: null },
      width: {
        default: null,
        parseHTML: (el) => {
          const width = Number.parseInt(el.getAttribute("width") ?? "", 10);
          return width > 0 ? width : null;
        },
      },
    };
  },
  addNodeView() {
    return ({ node, editor, getPos }) => {
      let current = node;
      const dom = document.createElement("span");
      dom.className = "doc-picture";
      const img = document.createElement("img");
      img.draggable = false;
      const handle = document.createElement("span");
      handle.className = "doc-picture-handle";
      dom.append(img, handle);
      const show = () => {
        const { src, alt, width } = current.attrs;
        img.src = src;
        img.alt = alt ?? "";
        if (width) img.setAttribute("width", String(width));
        else img.removeAttribute("width");
      };
      show();
      handle.addEventListener("pointerdown", (down) => {
        if (!editor.isEditable) return;
        down.preventDefault();
        down.stopPropagation();
        const start = img.offsetWidth;
        // The page may be drawn smaller than its real size.
        const scale = start > 0 ? img.getBoundingClientRect().width / start : 1;
        let width = start;
        handle.setPointerCapture(down.pointerId);
        const move = (e: PointerEvent) => {
          width = clampPictureWidth(start + (e.clientX - down.clientX) / scale);
          img.setAttribute("width", String(width));
        };
        const stop = () => {
          handle.removeEventListener("pointermove", move);
          handle.removeEventListener("pointerup", stop);
          handle.removeEventListener("pointercancel", stop);
          const pos = getPos();
          if (pos === undefined || width === start) return;
          editor.chain().setNodeSelection(pos).updateAttributes("image", { width }).run();
        };
        handle.addEventListener("pointermove", move);
        handle.addEventListener("pointerup", stop);
        handle.addEventListener("pointercancel", stop);
      });
      return {
        dom,
        update: (next) => {
          if (next.type !== current.type) return false;
          current = next;
          show();
          return true;
        },
        ignoreMutation: () => true,
        stopEvent: (event) => event.target === handle,
      };
    };
  },
});

/** The table of the editor, with the borderless look of "zones". */
class FrameTableView extends TableView {
  constructor(...args: ConstructorParameters<typeof TableView>) {
    super(...args);
    this.table.classList.toggle("doc-zones", Boolean(args[0].attrs["zones"]));
  }
  override update(node: Parameters<TableView["update"]>[0]): boolean {
    this.table.classList.toggle("doc-zones", Boolean(node.attrs["zones"]));
    return super.update(node);
  }
}

/**
 * Column widths that fill the page exactly. A border moved between two columns takes from the
 * next one what it gives to the other; columns without a width share the room left. Null when
 * nothing has to change.
 */
export function fitColumns(
  widths: readonly (number | null)[],
  before: readonly (number | null)[] | null,
): number[] | null {
  const known = widths.filter((w): w is number => w !== null);
  if (known.length === 0) return null;
  const sum = known.reduce((a, b) => a + b, 0);
  const open = widths.length - known.length;
  // Shares are stored rounded: a few pixels are not a change.
  if (open === 0 && Math.abs(sum - PAGE_TEXT_WIDTH) <= widths.length) return null;
  const share = Math.max(COLUMN_MIN_WIDTH, open > 0 ? (PAGE_TEXT_WIDTH - sum) / open : 0);
  const next = widths.map((w) => w ?? share);
  if (open === 0 && before?.length === widths.length) {
    const neighbour = widths.findIndex((w, i) => w !== before[i]) + 1;
    const room = (next[neighbour] ?? 0) + PAGE_TEXT_WIDTH - sum;
    if (neighbour > 0 && neighbour < next.length && room >= COLUMN_MIN_WIDTH) {
      next[neighbour] = room;
      return next.map(Math.round);
    }
  }
  const total = next.reduce((a, b) => a + b, 0);
  return next.map((w) => Math.round((w * PAGE_TEXT_WIDTH) / total));
}

/** The width of each column of a table, from the first cell that gives one. */
function columnWidths(table: DocNode, map: TableMap): (number | null)[] {
  return Array.from({ length: map.width }, (_, col) => {
    for (let row = 0; row < map.height; row++) {
      const pos = map.map[row * map.width + col];
      const cell = pos === undefined ? null : table.nodeAt(pos);
      if (cell?.attrs["colspan"] === 1 && cell.attrs["colwidth"]) return cell.attrs["colwidth"][0];
    }
    return null;
  });
}

/** Keeps every table as wide as the page when a column is resized, added or deleted. */
const fitTables = () =>
  new Plugin({
    appendTransaction(transactions, before, state) {
      if (!transactions.some((tr) => tr.docChanged)) return null;
      let tr: Transaction | null = null;
      state.doc.descendants((table, pos) => {
        if (table.type.name !== "table") return !table.isTextblock;
        const map = TableMap.get(table);
        const old = pos < before.doc.content.size ? before.doc.nodeAt(pos) : null;
        const widths = fitColumns(
          columnWidths(table, map),
          old?.type.name === "table" ? columnWidths(old, TableMap.get(old)) : null,
        );
        for (const cellPos of widths ? new Set(map.map) : []) {
          const cell = table.nodeAt(cellPos);
          if (!cell || !widths) continue;
          const { left, right } = map.findCell(cellPos);
          tr = (tr ?? state.tr).setNodeMarkup(pos + 1 + cellPos, null, {
            ...cell.attrs,
            colwidth: widths.slice(left, right),
          });
        }
        return false;
      });
      return tr;
    },
  });

const TABLE_ROLES: Record<string, string> = {
  table: "table",
  tableRow: "row",
  tableCell: "cell",
  tableHeader: "header_cell",
};

const Table = Node.create({
  name: "table",
  group: "block",
  content: "tableRow+",
  isolating: true,
  extendNodeSchema(extension) {
    const tableRole = TABLE_ROLES[extension.name];
    return tableRole ? { tableRole } : {};
  },
  addAttributes() {
    return {
      zones: {
        default: false,
        parseHTML: (el) => el.classList.contains("doc-zones"),
        renderHTML: ({ zones }) => (zones ? { class: "doc-zones" } : {}),
      },
    };
  },
  parseHTML() {
    return [{ tag: "table" }];
  },
  renderHTML({ HTMLAttributes }) {
    return ["table", HTMLAttributes, ["tbody", 0]];
  },
  addKeyboardShortcuts() {
    return {
      Tab: ({ editor }) => goToNextCell(1)(editor.state, editor.view.dispatch),
      "Shift-Tab": ({ editor }) => goToNextCell(-1)(editor.state, editor.view.dispatch),
    };
  },
  addProseMirrorPlugins() {
    return [
      columnResizing({
        cellMinWidth: COLUMN_MIN_WIDTH,
        lastColumnResizable: false,
        View: FrameTableView,
      }),
      tableEditing(),
      fitTables(),
    ];
  },
});

const TableRow = Node.create({
  name: "tableRow",
  content: "(tableCell | tableHeader)*",
  parseHTML() {
    return [{ tag: "tr" }];
  },
  renderHTML({ HTMLAttributes }) {
    return ["tr", HTMLAttributes, 0];
  },
});

function span(el: HTMLElement, name: string): number {
  const value = Number.parseInt(el.getAttribute(name) ?? "1", 10);
  return value > 0 ? Math.min(value, 50) : 1;
}

function cellNode(name: "tableCell" | "tableHeader", tag: "td" | "th") {
  return Node.create({
    name,
    content: "(paragraph | heading | bulletList | orderedList)+",
    isolating: true,
    addAttributes() {
      return {
        colspan: { default: 1, parseHTML: (el) => span(el, "colspan") },
        rowspan: { default: 1, parseHTML: (el) => span(el, "rowspan") },
        // A share of the page width, so a column keeps its proportion on smaller paper.
        colwidth: {
          default: null,
          parseHTML: (el) => {
            const width = /^([\d.]+)(%|px)$/.exec(el.style.width);
            if (!width || span(el, "colspan") > 1) return null;
            const share = width[2] === "%" ? PAGE_TEXT_WIDTH / 100 : 1;
            return [Math.round(Number(width[1]) * share)];
          },
          renderHTML: ({ colwidth, colspan }) =>
            colwidth?.[0] && colspan === 1
              ? { style: `width: ${((colwidth[0] / PAGE_TEXT_WIDTH) * 100).toFixed(1)}%` }
              : {},
        },
      };
    },
    parseHTML() {
      return [{ tag }];
    },
    renderHTML({ HTMLAttributes }) {
      const { colspan, rowspan, ...rest } = HTMLAttributes;
      return [
        tag,
        mergeAttributes(rest, colspan > 1 ? { colspan } : {}, rowspan > 1 ? { rowspan } : {}),
        0,
      ];
    },
  });
}

/**
 * A text the document fills. A sample value is shown while editing; the field name is stored,
 * except for the company, whose real name is stored for readers that do not fill fields.
 */
const Field = Node.create<{
  labels: Record<DocumentField, string>;
  samples: Record<DocumentField, string>;
}>({
  name: "documentField",
  group: "inline",
  inline: true,
  atom: true,
  addOptions() {
    const none = Object.fromEntries(DOCUMENT_FIELDS.map((f) => [f, ""])) as Record<
      DocumentField,
      string
    >;
    return { labels: none, samples: none };
  },
  addAttributes() {
    return { name: { default: "company", rendered: false } };
  },
  parseHTML() {
    return [
      {
        tag: "span.doc-field",
        priority: 60,
        getAttrs: (el) => {
          const name = DOCUMENT_FIELDS.find((f) => el.classList.contains(`doc-field-${f}`));
          return name ? { name } : false;
        },
      },
    ];
  },
  renderHTML({ node }) {
    const name = node.attrs["name"] as DocumentField;
    const { labels, samples } = this.options;
    const text = name === "company" ? samples.company : labels[name];
    return ["span", { class: `doc-field doc-field-${name}` }, text];
  },
  renderText({ node }) {
    return this.options.samples[node.attrs["name"] as DocumentField];
  },
  addNodeView() {
    return ({ node }) => {
      const name = node.attrs["name"] as DocumentField;
      const dom = document.createElement("span");
      dom.className = "doc-field";
      dom.title = this.options.labels[name];
      dom.textContent = this.options.samples[name] || this.options.labels[name];
      return { dom };
    };
  },
});

export function documentFrameExtensions({
  labels,
  samples,
  placeholder,
}: {
  labels: Record<DocumentField, string>;
  samples: Record<DocumentField, string>;
  placeholder: string;
}): Extensions {
  return [
    // Only what a header may store: the rest would vanish when saving.
    StarterKit.configure({
      heading: { levels: [1, 2, 3] },
      blockquote: false,
      code: false,
      codeBlock: false,
      horizontalRule: false,
      link: false,
      // An empty line after a table would print; the gap cursor writes there when wanted.
      trailingNode: false,
    }),
    Placeholder.configure({ placeholder }),
    TextAlign.configure({ types: ["heading", "paragraph"] }),
    TextStyle,
    Picture.configure({ inline: true, allowBase64: true }),
    Table,
    TableRow,
    cellNode("tableCell", "td"),
    cellNode("tableHeader", "th"),
    Field.configure({ labels, samples }),
  ];
}
