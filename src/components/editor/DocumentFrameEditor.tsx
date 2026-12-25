import {
  addColumnAfter,
  addRowAfter,
  deleteColumn,
  deleteRow,
  deleteTable,
  isInTable,
  selectedRect,
} from "@tiptap/pm/tables";
import { type Editor, EditorContent, useEditor } from "@tiptap/react";
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  Bold,
  ChevronDown,
  ImageIcon,
  Italic,
  LayoutTemplate,
  List,
  ListOrdered,
  Palette,
  Redo2,
  Table2,
  Tags,
  Underline as UnderlineIcon,
  Undo2,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import {
  clampPictureWidth,
  documentFrameExtensions,
} from "@/components/editor/document-frame-extensions";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  DOCUMENT_FIELDS,
  DOCUMENT_FRAME_CSS,
  type DocumentField,
} from "@/export/templates/document-page";
import { FRAME_LAYOUTS, applyFrameLayout } from "@/lib/document-frame-layout";
import {
  type HeaderPictureProblem,
  headerPicture,
  headerPictureHtml,
} from "@/lib/document-header-image";

export type FramePart = "header" | "footer";

export interface DocumentFrameEditorProps {
  headerHtml: string;
  footerHtml: string;
  onChange: (part: FramePart, html: string) => void;
  /** Values shown in the fields while editing. */
  samples: Record<DocumentField, string>;
  /** The company logo (`data:` URL), offered in the picture menu and the layouts. */
  logo: string | null;
  disabled?: boolean;
  /** A picture could not be shrunk enough to fit: it was not added. */
  onImageRejected: (problem: HeaderPictureProblem) => void;
}

const FONT_SIZES = [7, 8, 9, 10, 11, 12, 14, 16, 18, 20, 24, 28, 36];
const COLOURS = [
  ["black", "#1b2430"],
  ["grey", "#5b6572"],
  ["lightGrey", "#9aa3ad"],
  ["blue", "#1d4ed8"],
  ["teal", "#0e7490"],
  ["green", "#15803d"],
  ["ochre", "#b45309"],
  ["orange", "#c2410c"],
  ["red", "#b91c1c"],
  ["purple", "#7e22ce"],
] as const;
const PICTURE_STEP = 1.15;
/** An A4 page in CSS pixels, and the smallest it is drawn. */
const SHEET_WIDTH = 794;
const SHEET_MIN_ZOOM = 0.6;

/** The page look: the print rules, plus what only an editor needs. */
const EDITOR_CSS = `${DOCUMENT_FRAME_CSS}
  .doc-sheet { width: ${SHEET_WIDTH}px; padding: 45px 57px 38px; background: #fff; color: #1b2430; font-family: Arial, Helvetica, sans-serif; }
  .doc-sheet .tiptap { outline: none; min-height: 1.35em; white-space: pre-wrap; }
  .doc-sheet .doc-zone-edit { cursor: text; border-radius: 3px; box-shadow: 0 0 0 5px transparent; transition: box-shadow 120ms; }
  .doc-sheet .doc-zone-edit:hover { box-shadow: 0 0 0 5px rgba(27, 36, 48, 0.05); }
  .doc-sheet .doc-zone-edit:focus-within { box-shadow: 0 0 0 5px rgba(29, 78, 216, 0.14); }
  .doc-sheet p.is-editor-empty:first-child::before { content: attr(data-placeholder); float: left; height: 0; color: #9aa3ad; pointer-events: none; }
  .doc-sheet h1, .doc-sheet h2, .doc-sheet h3 { font-weight: bold; }
  .doc-sheet ul { list-style: disc; }
  .doc-sheet ol { list-style: decimal; }
  .doc-sheet table { width: 100% !important; min-width: 0 !important; }
  .doc-sheet td, .doc-sheet th { position: relative; }
  .doc-sheet .doc-zones td { outline: 1px dashed #cfd5dc; outline-offset: -1px; }
  .doc-sheet .selectedCell { background: rgba(29, 78, 216, 0.1) !important; }
  .doc-sheet .column-resize-handle { position: absolute; top: 0; bottom: 0; right: -2px; width: 4px; background: #1d4ed8; pointer-events: none; }
  .doc-sheet .resize-cursor { cursor: col-resize; }
  .doc-sheet .doc-field { background: rgba(29, 78, 216, 0.09); border-radius: 3px; padding: 0 2px; margin: 0 -2px; cursor: default; }
  .doc-sheet .doc-field.ProseMirror-selectednode { box-shadow: 0 0 0 1px #1d4ed8; }
  .doc-sheet .doc-picture { position: relative; display: inline-block; max-width: 100%; vertical-align: middle; }
  .doc-sheet .doc-picture img { display: block; }
  .doc-sheet .doc-picture-handle { display: none; position: absolute; right: -5px; bottom: -5px; width: 10px; height: 10px; border: 1px solid #fff; border-radius: 2px; background: #1d4ed8; cursor: nwse-resize; touch-action: none; }
  .doc-sheet .doc-picture.ProseMirror-selectednode { box-shadow: 0 0 0 1px #1d4ed8; }
  .doc-sheet .doc-picture.ProseMirror-selectednode .doc-picture-handle { display: block; }
`;

function ToolbarButton({
  label,
  active,
  disabled,
  onClick,
  children,
}: {
  label: string;
  active?: boolean;
  disabled?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <Button
      type="button"
      variant={active ? "secondary" : "ghost"}
      size="iconCompact"
      disabled={disabled}
      aria-label={label}
      aria-pressed={active}
      title={label}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
    >
      {children}
    </Button>
  );
}

function ToolbarMenu({
  label,
  icon,
  text,
  disabled,
  className,
  children,
}: {
  label: string;
  icon?: ReactNode;
  text?: string;
  disabled?: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="compact"
          disabled={disabled}
          aria-label={label}
          title={label}
          className="gap-f5 px-f8"
        >
          {icon}
          {text ? <span>{text}</span> : null}
          <ChevronDown className="size-3 opacity-60" aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      {/* The focus goes back to the page, not to the button. */}
      <DropdownMenuContent className={className} onCloseAutoFocus={(e) => e.preventDefault()}>
        {children}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const Divider = () => <span className="mx-f3 h-f21 w-px bg-surface-border" aria-hidden />;

/** Font size at the cursor in points; null when the text keeps the size of the page. */
function currentFontSize(editor: Editor): number | null {
  const size = String(editor.getAttributes("textStyle")["fontSize"] ?? "");
  const value = Number.parseFloat(size);
  if (!Number.isFinite(value)) return null;
  return Math.round((size.endsWith("px") ? value * 0.75 : value) * 10) / 10;
}

function tableHtml(kind: "grid" | "zones"): string {
  const row = (cells: number) => `<tr>${"<td><p></p></td>".repeat(cells)}</tr>`;
  return kind === "zones"
    ? `<table class="doc-zones"><tbody>${row(3)}</tbody></table>`
    : `<table><tbody>${row(3)}${row(3)}</tbody></table>`;
}

/**
 * The header and footer of printed documents, written directly on a page: both parts at their
 * printed size, one toolbar for the part being edited.
 */
export function DocumentFrameEditor({
  headerHtml,
  footerHtml,
  onChange,
  samples,
  logo,
  disabled = false,
  onImageRejected,
}: DocumentFrameEditorProps) {
  const { t } = useTranslation("settings");
  const [part, setPart] = useState<FramePart>("header");
  const fileInput = useRef<HTMLInputElement>(null);
  const handlers = useRef({ onChange, onImageRejected });
  handlers.current = { onChange, onImageRejected };

  const labels = useMemo(
    () =>
      Object.fromEntries(
        DOCUMENT_FIELDS.map((f) => [f, t(`documentHeader.fields.${f}`)]),
      ) as Record<DocumentField, string>,
    [t],
  );

  /** Inserts a picture re-encoded to fit; one message with the reason when it cannot. */
  async function insertPicture(editor: Editor, source: Blob | string, alt: string) {
    const picture = await headerPicture(source);
    if ("problem" in picture) {
      handlers.current.onImageRejected(picture.problem);
      return;
    }
    editor
      .chain()
      .focus()
      .insertContent({ type: "image", attrs: { ...picture, alt } })
      .run();
  }

  const useFrameEditor = (name: FramePart, content: string) => {
    const self = useRef<Editor | null>(null);
    const start = useRef(content);
    const untouched = useRef<string | null>(null);
    /** True (event handled) when the clipboard or drop holds picture files. */
    const takeFiles = (files: FileList | null | undefined): boolean => {
      const images = Array.from(files ?? []).filter((f) => f.type.startsWith("image/"));
      if (images.length === 0 || !self.current) return false;
      for (const file of images) void insertPicture(self.current, file, file.name);
      return true;
    };
    const editor = useEditor({
      extensions: documentFrameExtensions({
        labels,
        samples,
        placeholder: t(`documentHeader.${name}Placeholder`),
      }),
      content,
      editable: !disabled,
      shouldRerenderOnTransaction: true,
      editorProps: {
        attributes: { role: "textbox", "aria-label": t(`documentHeader.${name}`) },
        // A picture never reaches the text as the raw file: the engine refuses a large header.
        handlePaste: (_view, event) => takeFiles(event.clipboardData?.files),
        handleDrop: (_view, event) => takeFiles(event.dataTransfer?.files),
      },
      onFocus: () => setPart(name),
      onCreate: ({ editor: ed }) => {
        untouched.current = ed.getHTML();
      },
      // The editor writes the same page a little differently (13.0% for 13%): once a change is
      // undone, the text given at the start is handed back, so nothing counts as changed.
      onUpdate: ({ editor: ed }) => {
        const html = ed.getHTML();
        handlers.current.onChange(name, html === untouched.current ? start.current : html);
      },
    });
    self.current = editor;
    return editor;
  };
  const header = useFrameEditor("header", headerHtml);
  const footer = useFrameEditor("footer", footerHtml);
  const editor = part === "header" ? header : footer;

  // The page is drawn smaller when the panel is narrower than it.
  const [zoom, setZoom] = useState(1);
  const observer = useRef<ResizeObserver | null>(null);
  const desk = useCallback((el: HTMLDivElement | null) => {
    observer.current?.disconnect();
    if (!el || typeof ResizeObserver === "undefined") return;
    observer.current = new ResizeObserver(([entry]) => {
      const room = entry?.contentRect.width ?? SHEET_WIDTH;
      setZoom(Math.max(SHEET_MIN_ZOOM, Math.min(1, room / SHEET_WIDTH)));
    });
    observer.current.observe(el);
  }, []);

  useEffect(() => {
    header?.setEditable(!disabled, false);
    footer?.setEditable(!disabled, false);
  }, [disabled, footer, header]);

  if (!editor || !header || !footer) return null;

  const can = !disabled;
  const chain = () => editor.chain().focus();
  const tableCommand = (command: typeof addRowAfter) => {
    command(editor.state, editor.view.dispatch);
    editor.commands.focus();
  };
  const inTable = isInTable(editor.state);
  // The last row or column goes with the whole table, not alone.
  const rect = inTable ? selectedRect(editor.state) : null;
  const allRows = !!rect && rect.bottom - rect.top === rect.map.height;
  const allColumns = !!rect && rect.right - rect.left === rect.map.width;
  const zonesTable = Boolean(editor.getAttributes("table")["zones"]);
  const picture = editor.isActive("image");
  const size = currentFontSize(editor);
  const colour = editor.getAttributes("textStyle")["color"] as string | null | undefined;

  const setStyle = (attrs: { fontSize?: string | null; color?: string | null }) =>
    chain()
      .setMark("textStyle", { ...editor.getAttributes("textStyle"), ...attrs })
      .run();

  const resizePicture = (factor: number) => {
    const { from } = editor.state.selection;
    const shown = editor.view.nodeDOM(from);
    const width = shown instanceof HTMLElement ? shown.offsetWidth : 0;
    if (!width) return;
    editor
      .chain()
      .updateAttributes("image", { width: clampPictureWidth(width * factor) })
      .setNodeSelection(from)
      .run();
  };

  const applyLayout = async (layout: (typeof FRAME_LAYOUTS)[number]) => {
    // The logo is added only to a header that has no picture yet (`applyFrameLayout`).
    const wantsLogo = part === "header" && logo && !editor.getHTML().includes("<img");
    const own = wantsLogo ? await headerPicture(logo) : null;
    if (own && "problem" in own) handlers.current.onImageRejected(own.problem);
    const logoHtml =
      own && "src" in own ? headerPictureHtml(own, t("documentHeader.logoLabel")) : null;
    chain()
      .setContent(applyFrameLayout(editor.getHTML(), layout, logoHtml), {
        emitUpdate: true,
      })
      .run();
  };

  return (
    <div className="overflow-hidden rounded-tile border border-surface-border">
      <style>{EDITOR_CSS}</style>
      <div
        role="toolbar"
        aria-label={t(`documentHeader.${part}`)}
        className="flex flex-wrap items-center gap-f3 border-b border-surface-border bg-surface-1 px-f8 py-f5"
      >
        <ToolbarMenu
          label={t("documentHeader.toolbar.layout")}
          text={t("documentHeader.toolbar.layout")}
          icon={<LayoutTemplate className="size-4" aria-hidden />}
          disabled={!can}
        >
          {FRAME_LAYOUTS.map((layout) => (
            <DropdownMenuItem key={layout} onSelect={() => void applyLayout(layout)}>
              {t(`documentHeader.layouts.${layout}`)}
            </DropdownMenuItem>
          ))}
        </ToolbarMenu>
        <Divider />
        <ToolbarButton
          label={t("documentHeader.toolbar.undo")}
          disabled={!can || !editor.can().undo()}
          onClick={() => chain().undo().run()}
        >
          <Undo2 className="size-4" />
        </ToolbarButton>
        <ToolbarButton
          label={t("documentHeader.toolbar.redo")}
          disabled={!can || !editor.can().redo()}
          onClick={() => chain().redo().run()}
        >
          <Redo2 className="size-4" />
        </ToolbarButton>
        <Divider />
        {picture ? (
          <>
            <ToolbarButton
              label={t("documentHeader.toolbar.pictureSmaller")}
              disabled={!can}
              onClick={() => resizePicture(1 / PICTURE_STEP)}
            >
              <ZoomOut className="size-4" />
            </ToolbarButton>
            <ToolbarButton
              label={t("documentHeader.toolbar.pictureLarger")}
              disabled={!can}
              onClick={() => resizePicture(PICTURE_STEP)}
            >
              <ZoomIn className="size-4" />
            </ToolbarButton>
          </>
        ) : (
          <>
            <ToolbarMenu
              label={t("documentHeader.toolbar.fontSize")}
              text={size ? String(size) : t("documentHeader.toolbar.fontSizeAuto")}
              disabled={!can}
              className="max-h-[18rem] min-w-0 overflow-y-auto"
            >
              <DropdownMenuItem onSelect={() => setStyle({ fontSize: null })}>
                {t("documentHeader.toolbar.fontSizeAuto")}
              </DropdownMenuItem>
              {FONT_SIZES.map((pt) => (
                <DropdownMenuItem key={pt} onSelect={() => setStyle({ fontSize: `${pt}pt` })}>
                  {pt}
                </DropdownMenuItem>
              ))}
            </ToolbarMenu>
            <ToolbarMenu
              label={t("documentHeader.toolbar.colour")}
              icon={
                <span className="flex flex-col items-center gap-px">
                  <Palette className="size-4" aria-hidden />
                  <span
                    className="h-[3px] w-4 rounded-full"
                    style={{ background: colour || COLOURS[0][1] }}
                  />
                </span>
              }
              disabled={!can}
              className="grid min-w-0 grid-cols-5 gap-f3"
            >
              {COLOURS.map(([name, c]) => (
                <DropdownMenuItem
                  key={c}
                  aria-label={t(`documentHeader.colours.${name}`)}
                  title={t(`documentHeader.colours.${name}`)}
                  className="p-f5"
                  onSelect={() => setStyle({ color: c })}
                >
                  <span className="size-f21 rounded-full" style={{ background: c }} />
                </DropdownMenuItem>
              ))}
              <DropdownMenuItem
                className="col-span-5 justify-center"
                onSelect={() => setStyle({ color: null })}
              >
                {t("documentHeader.toolbar.fontSizeAuto")}
              </DropdownMenuItem>
            </ToolbarMenu>
            <ToolbarButton
              label={t("documentHeader.toolbar.bold")}
              active={editor.isActive("bold")}
              disabled={!can}
              onClick={() => chain().toggleBold().run()}
            >
              <Bold className="size-4" />
            </ToolbarButton>
            <ToolbarButton
              label={t("documentHeader.toolbar.italic")}
              active={editor.isActive("italic")}
              disabled={!can}
              onClick={() => chain().toggleItalic().run()}
            >
              <Italic className="size-4" />
            </ToolbarButton>
            <ToolbarButton
              label={t("documentHeader.toolbar.underline")}
              active={editor.isActive("underline")}
              disabled={!can}
              onClick={() => chain().toggleUnderline().run()}
            >
              <UnderlineIcon className="size-4" />
            </ToolbarButton>
          </>
        )}
        <Divider />
        {(
          [
            ["left", "alignLeft", AlignLeft],
            ["center", "alignCenter", AlignCenter],
            ["right", "alignRight", AlignRight],
          ] as const
        ).map(([align, key, Icon]) => (
          <ToolbarButton
            key={align}
            label={t(`documentHeader.toolbar.${key}`)}
            active={editor.isActive({ textAlign: align })}
            disabled={!can}
            onClick={() => chain().setTextAlign(align).run()}
          >
            <Icon className="size-4" />
          </ToolbarButton>
        ))}
        <ToolbarButton
          label={t("documentHeader.toolbar.bulletList")}
          active={editor.isActive("bulletList")}
          disabled={!can}
          onClick={() => chain().toggleBulletList().run()}
        >
          <List className="size-4" />
        </ToolbarButton>
        <ToolbarButton
          label={t("documentHeader.toolbar.orderedList")}
          active={editor.isActive("orderedList")}
          disabled={!can}
          onClick={() => chain().toggleOrderedList().run()}
        >
          <ListOrdered className="size-4" />
        </ToolbarButton>
        <Divider />
        <ToolbarMenu
          label={t("documentHeader.toolbar.picture")}
          text={t("documentHeader.toolbar.picture")}
          icon={<ImageIcon className="size-4" aria-hidden />}
          disabled={!can}
        >
          {logo ? (
            <DropdownMenuItem
              onSelect={() => void insertPicture(editor, logo, t("documentHeader.logoLabel"))}
            >
              {t("documentHeader.logoLabel")}
            </DropdownMenuItem>
          ) : null}
          <DropdownMenuItem onSelect={() => fileInput.current?.click()}>
            {t("documentHeader.toolbar.pictureFile")}
          </DropdownMenuItem>
        </ToolbarMenu>
        <ToolbarMenu
          label={t("documentHeader.toolbar.table")}
          text={t("documentHeader.toolbar.table")}
          icon={<Table2 className="size-4" aria-hidden />}
          disabled={!can}
        >
          {inTable ? (
            <>
              <DropdownMenuItem onSelect={() => tableCommand(addRowAfter)}>
                {t("documentHeader.table.addRow")}
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => tableCommand(addColumnAfter)}>
                {t("documentHeader.table.addColumn")}
              </DropdownMenuItem>
              <DropdownMenuItem
                onSelect={() => chain().updateAttributes("table", { zones: !zonesTable }).run()}
              >
                {t(`documentHeader.table.${zonesTable ? "showBorders" : "hideBorders"}`)}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem disabled={allRows} onSelect={() => tableCommand(deleteRow)}>
                {t("documentHeader.table.deleteRow")}
              </DropdownMenuItem>
              <DropdownMenuItem disabled={allColumns} onSelect={() => tableCommand(deleteColumn)}>
                {t("documentHeader.table.deleteColumn")}
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => tableCommand(deleteTable)}>
                {t("documentHeader.table.deleteTable")}
              </DropdownMenuItem>
            </>
          ) : (
            <>
              <DropdownMenuItem onSelect={() => chain().insertContent(tableHtml("grid")).run()}>
                {t("documentHeader.table.insert")}
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => chain().insertContent(tableHtml("zones")).run()}>
                {t("documentHeader.table.insertZones")}
              </DropdownMenuItem>
            </>
          )}
        </ToolbarMenu>
        <ToolbarMenu
          label={t("documentHeader.toolbar.field")}
          text={t("documentHeader.toolbar.field")}
          icon={<Tags className="size-4" aria-hidden />}
          disabled={!can}
        >
          {DOCUMENT_FIELDS.map((name) => (
            <DropdownMenuItem
              key={name}
              onSelect={() =>
                chain().insertContent({ type: "documentField", attrs: { name } }).run()
              }
            >
              <span className="min-w-[7rem]">{labels[name]}</span>
              <span className="text-text-muted">{samples[name]}</span>
            </DropdownMenuItem>
          ))}
        </ToolbarMenu>
        <input
          ref={fileInput}
          type="file"
          accept="image/png,image/jpeg,image/webp,image/gif"
          className="hidden"
          aria-hidden
          tabIndex={-1}
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (file) void insertPicture(editor, file, file.name);
          }}
        />
      </div>
      <div ref={desk} className="overflow-x-auto bg-surface-2 px-f8 py-f21">
        <div className="doc-sheet mx-auto rounded-[3px] shadow-floating" style={{ zoom }}>
          <FramePartBox className="doc-head" editor={header} />
          <DocumentGhost />
          <FramePartBox className="doc-foot" editor={footer} />
        </div>
      </div>
    </div>
  );
}

/** One editable part; a click anywhere in it starts writing. */
function FramePartBox({ className, editor }: { className: string; editor: Editor }) {
  return (
    <div className={className}>
      <EditorContent editor={editor} className="doc-zone-edit" />
    </div>
  );
}

/** Where the document itself comes: grey lines, nothing to edit. */
function DocumentGhost() {
  return (
    <div className="space-y-f13 py-f13 opacity-70" aria-hidden>
      <div className="h-f21 w-2/5 rounded-[3px] bg-slate-200" />
      <div className="h-f13 w-3/4 rounded-[3px] bg-slate-100" />
      <div className="h-[89px] rounded-[3px] bg-slate-100" />
      <div className="h-f13 w-1/2 rounded-[3px] bg-slate-100" />
    </div>
  );
}
