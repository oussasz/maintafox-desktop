/**
 * The canvas of a document study: palette on the left (select, a note, one tool per result card),
 * the cards on a canvas with no nodes, and a panel slot on the right. Shared by the document
 * tabs (life data now; FMECA, RCM, data, Ishikawa and decisions after it): each one gives its
 * cards, their content, its status chips and its panel.
 */
import { MousePointer2, Type } from "lucide-react";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";

import { GraphCanvas } from "./GraphCanvas";
import { type PaletteEntry, ToolPalette } from "./WorkspacePalette";
import { addCard, addNote, hasCard } from "./doc-layout";
import {
  type GPoint,
  type GWidget,
  type WidgetSpecs,
  itemIds,
  moveItems,
  resizeWidget,
} from "./graph-layout";
import { newId } from "./rbd-doc";
import type { DocLayoutState } from "./useDocLayout";

/** What a press on must reach (buttons, menus…) and not start a gesture of the canvas. */
const CONTROLS =
  "button, a[href], input, select, textarea, label, [role=tab], [role=menu], [role=menuitem], [role=option], [role=checkbox], [role=switch], [role=dialog]";

/**
 * Wraps the content of a card that has controls (a chart's views and export, a button): a press or
 * a key on a control works as usual (arrows in a menu, Delete or Space on a button) and never
 * reaches the canvas shortcuts; a press anywhere else still selects and moves the card.
 */
export function ControlsGuard({ children }: { children: ReactNode }) {
  return (
    // The canvas captures the pointer on a press to drag; a control inside a card must not lose
    // its click to that capture.
    <div
      className="min-h-full"
      onPointerDown={(e) => {
        if ((e.target as Element).closest(CONTROLS)) e.stopPropagation();
      }}
      // Keys of a control (also of a menu opened from it, which bubbles through the React tree)
      // must not move, delete or pan the card.
      onKeyDown={(e) => {
        // Ctrl/Cmd+K opens the command palette from anywhere, a control of a card included.
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") return;
        if ((e.target as Element).closest(CONTROLS)) e.stopPropagation();
      }}
    >
      {children}
    </div>
  );
}

/** A card kind the palette can put on the canvas. */
export interface DocCardTool<K extends string> {
  kind: K;
  icon: ReactNode;
  /** Name of the tool (tooltip and accessible name). */
  label: string;
}

export function DocPane<K extends string>({
  docKey,
  doc,
  specs,
  cards,
  renderWidget,
  status,
  empty = null,
  panel,
  canvasLabel,
  canvasHelp,
  editable,
  fitSignal,
  zoomSignal,
  hint,
  onHint,
}: {
  /** Makes the view fit again when it changes (another study or document). */
  docKey: string;
  doc: DocLayoutState<K>;
  specs: WidgetSpecs<K>;
  cards: readonly DocCardTool<K>[];
  renderWidget: (w: GWidget<K>) => { title: string; body: ReactNode };
  /** Chips at the bottom left of the canvas. */
  status?: ReactNode;
  /** Shown over the canvas when there is nothing to read. */
  empty?: ReactNode;
  /** The right panel (a `DocPanel`). */
  panel: ReactNode;
  canvasLabel: string;
  canvasHelp: string;
  editable: boolean;
  fitSignal: number;
  zoomSignal: { step: number; n: number };
  hint: string | null;
  onHint: (text: string) => void;
}) {
  const { t } = useTranslation("reliability");
  const [tool, setTool] = useState<string>("select");
  const { layout, selection } = doc;

  const groups: readonly (readonly PaletteEntry<string>[])[] = [
    [{ tool: "select", icon: <MousePointer2 aria-hidden /> }],
    [
      { tool: "text", icon: <Type aria-hidden /> },
      ...cards.map((c) => ({ tool: c.kind as string, icon: c.icon })),
    ],
  ];
  const isCard = (k: string): k is K => cards.some((c) => c.kind === k);
  const labelOf = (k: string) =>
    k === "select"
      ? t("rams.workspace.doc.palette.select")
      : k === "text"
        ? t("rams.workspace.doc.palette.text")
        : (cards.find((c) => c.kind === k)?.label ?? k);

  const onPlace = (k: string, at: GPoint) => {
    if (k === "text") {
      const id = newId("t", itemIds(layout));
      doc.edit((l) => addNote(l, at, t("rams.workspace.doc.defaultNote"), id).layout);
      doc.select([id]);
    } else if (isCard(k)) {
      if (hasCard(layout, k)) return onHint(t("rams.workspace.doc.cardOnCanvas"));
      doc.edit((l) => addCard(l, specs, k, at).layout);
      doc.select([k]);
    }
  };

  return (
    <div className="grid min-h-0 flex-1 grid-cols-[55px_minmax(0,1fr)_minmax(377px,30%)]">
      <ToolPalette
        groups={groups}
        tool={tool}
        onTool={setTool}
        editable={editable}
        labelOf={labelOf}
        hint="select"
        disabledOf={(k) => isCard(k) && hasCard(layout, k)}
      />
      <GraphCanvas<K>
        layout={layout}
        specs={specs}
        nodes={[]}
        edges={[]}
        selection={selection}
        tool={tool}
        editable={editable}
        stale={false}
        onSelect={doc.select}
        onMove={(ids, dx, dy) => doc.edit((l) => moveItems(l, ids, dx, dy))}
        onResize={(id, w, h) => doc.edit((l) => resizeWidget(l, specs, id, w, h))}
        onRemove={doc.removeItems}
        onLink={() => undefined}
        onPlace={onPlace}
        onTool={setTool}
        onUndo={doc.undo}
        onRedo={doc.redo}
        status={status}
        empty={empty}
        hint={hint}
        fitSignal={fitSignal}
        zoomSignal={zoomSignal}
        renderWidget={renderWidget}
        closeLabel={t("rams.workspace.doc.close")}
        canvasLabel={canvasLabel}
        canvasHelp={canvasHelp}
        resetKey={docKey}
      />
      {panel}
    </div>
  );
}
