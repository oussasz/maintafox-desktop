/**
 * Menu bar of the study workspace (File, Edit, Document, Diagram, Data and calculations,
 * Simulation, Group), the undo and redo buttons and the Σ Calculate button. Every item runs an
 * action that exists; an action that does not apply to the selection or the study is disabled.
 */
import { Redo2, Undo2 } from "lucide-react";
import { type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";

import type { DocKey } from "./StudyWorkspace";

export interface MenuActions {
  editable: boolean;
  save: () => void;
  saveDisabled: boolean;
  back: () => void;
  undo: () => void;
  redo: () => void;
  canUndo: boolean;
  canRedo: boolean;
  selectAll: () => void;
  deleteSelection: () => void;
  hasSelection: boolean;
  openDocument: (d: DocKey) => void;
  addPage: () => void;
  renamePage: () => void;
  removePage: () => void;
  canRemovePage: boolean;
  fit: () => void;
  zoom: (step: number) => void;
  addVote: () => void;
  addSubsystem: () => void;
  groupSelection: () => void;
  canGroup: boolean;
  ungroup: () => void;
  canUngroup: boolean;
  fromEquipment: () => void;
  canFromEquipment: boolean;
  calculate: () => void;
  calculateDisabled: boolean;
  calculating: boolean;
  /** Document tabs the menu opens, in the order shown. */
  documents: readonly DocKey[];
  /** Counts shown next to a document (points to check, decisions recorded). */
  badges: Partial<Record<DocKey, number>>;
  /**
   * Set on the graph workspaces (fault tree, Markov): no pages, groups or simulation; the drawing
   * can be laid out again (`label` names the item when it is not the fault tree's).
   */
  fta?: { relayout: () => void; label?: string };
  /**
   * A document canvas is in front (life data…): the items that act on the block diagram (pages,
   * from equipment, groups, votes, subsystems, calculate, simulate) are off; undo, redo, select,
   * delete, zoom and fit act on the document's cards.
   */
  docMode?: boolean;
  /** The document's canvas has its own zoom (the fishbone editor): fit and zoom do nothing here. */
  viewOff?: boolean;
}

function Menu({
  label,
  children,
  disabled,
}: {
  label: string;
  children: ReactNode;
  disabled?: boolean;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          disabled={disabled}
          className={cn(
            "inline-flex h-f34 items-center whitespace-nowrap rounded-full px-f13 text-sm text-text-secondary",
            "hover:bg-surface-2 hover:text-text-primary data-[state=open]:bg-surface-2 data-[state=open]:text-text-primary",
            "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
          )}
        >
          {label}
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="min-w-[13rem]">
        {children}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function Item({
  label,
  onSelect,
  disabled,
  hint,
}: {
  label: string;
  onSelect: () => void;
  disabled?: boolean;
  hint?: string;
}) {
  return (
    <DropdownMenuItem
      disabled={disabled ?? false}
      onSelect={onSelect}
      className="justify-between gap-f21"
    >
      <span className="whitespace-nowrap">{label}</span>
      {hint ? <span className="text-xs text-text-muted">{hint}</span> : null}
    </DropdownMenuItem>
  );
}

export function WorkspaceMenuBar({ a }: { a: MenuActions }) {
  const { t } = useTranslation("reliability");
  const m = (k: string) => t(`rams.workspace.menu.${k}`);
  /** On a document tab the block diagram is out of sight: its actions must not run. */
  const rbdOff = a.docMode ?? false;
  const calcOff = a.calculateDisabled || rbdOff;
  return (
    <div className="flex min-h-f55 shrink-0 flex-wrap items-center gap-f3 py-f5 border-b border-surface-border bg-surface-1 px-f13">
      <Menu label={m("file")}>
        <Item label={m("save")} onSelect={a.save} disabled={!a.editable || a.saveDisabled} />
        <DropdownMenuSeparator />
        <Item label={m("back")} onSelect={a.back} />
      </Menu>
      <Menu label={m("edit")}>
        <Item
          label={m("undo")}
          hint="Ctrl Z"
          onSelect={a.undo}
          disabled={!a.canUndo || !a.editable}
        />
        <Item
          label={m("redo")}
          hint="Ctrl Y"
          onSelect={a.redo}
          disabled={!a.canRedo || !a.editable}
        />
        <DropdownMenuSeparator />
        <Item label={m("selectAll")} hint="Ctrl A" onSelect={a.selectAll} />
        <Item
          label={m("delete")}
          hint="Del"
          onSelect={a.deleteSelection}
          disabled={!a.hasSelection || !a.editable}
        />
      </Menu>
      <Menu label={m("document")}>
        {a.documents.map((d) => (
          <Item
            key={d}
            label={t(`rams.workspace.doc.${d}`)}
            {...(a.badges[d] ? { hint: String(a.badges[d]) } : {})}
            onSelect={() => a.openDocument(d)}
          />
        ))}
      </Menu>
      <Menu label={m("diagram")}>
        {a.fta ? null : (
          <>
            <Item label={m("addPage")} onSelect={a.addPage} disabled={!a.editable || rbdOff} />
            <Item
              label={m("renamePage")}
              onSelect={a.renamePage}
              disabled={!a.editable || rbdOff}
            />
            <Item
              label={m("removePage")}
              onSelect={a.removePage}
              disabled={!a.editable || rbdOff || !a.canRemovePage}
            />
            <DropdownMenuSeparator />
          </>
        )}
        <Item label={m("fit")} onSelect={a.fit} disabled={a.viewOff ?? false} />
        <Item label={m("zoomIn")} onSelect={() => a.zoom(1.25)} disabled={a.viewOff ?? false} />
        <Item label={m("zoomOut")} onSelect={() => a.zoom(0.8)} disabled={a.viewOff ?? false} />
        <DropdownMenuSeparator />
        {a.fta ? (
          <Item
            label={a.fta.label ?? m("relayout")}
            onSelect={a.fta.relayout}
            disabled={!a.editable}
          />
        ) : (
          <Item
            label={m("fromEquipment")}
            onSelect={a.fromEquipment}
            disabled={!a.editable || rbdOff || !a.canFromEquipment}
          />
        )}
      </Menu>
      <Menu label={m("data")}>
        <Item label={t("rams.workspace.doc.life")} onSelect={() => a.openDocument("life")} />
        <Item label={t("rams.workspace.doc.data")} onSelect={() => a.openDocument("data")} />
        <DropdownMenuSeparator />
        <Item label={m("calculate")} onSelect={a.calculate} disabled={calcOff} />
      </Menu>
      {a.fta ? null : (
        <>
          <Menu label={m("simulation")}>
            <Item label={m("simulate")} onSelect={a.calculate} disabled={calcOff} />
          </Menu>
          <Menu label={m("group")}>
            <Item
              label={m("groupSelection")}
              onSelect={a.groupSelection}
              disabled={!a.editable || rbdOff || !a.canGroup}
            />
            <Item
              label={m("ungroup")}
              onSelect={a.ungroup}
              disabled={!a.editable || rbdOff || !a.canUngroup}
            />
            <DropdownMenuSeparator />
            <Item label={m("addVote")} onSelect={a.addVote} disabled={!a.editable || rbdOff} />
            <Item
              label={m("addSubsystem")}
              onSelect={a.addSubsystem}
              disabled={!a.editable || rbdOff}
            />
          </Menu>
        </>
      )}
      <span className="flex-1" />
      <Button
        variant="ghost"
        className="size-f34 rounded-full p-0 [&_svg]:size-f21"
        disabled={!a.canUndo || !a.editable}
        title={m("undo")}
        aria-label={m("undo")}
        onClick={a.undo}
      >
        <Undo2 aria-hidden />
      </Button>
      <Button
        variant="ghost"
        className="size-f34 rounded-full p-0 [&_svg]:size-f21"
        disabled={!a.canRedo || !a.editable}
        title={m("redo")}
        aria-label={m("redo")}
        onClick={a.redo}
      >
        <Redo2 aria-hidden />
      </Button>
      <span aria-hidden className="mx-f8 h-f21 w-px bg-surface-border" />
      <Button className="h-f34 gap-f8 rounded-full px-f21" disabled={calcOff} onClick={a.calculate}>
        <span aria-hidden className="text-base leading-none">
          Σ
        </span>
        {a.calculating ? m("calculating") : m("calculateButton")}
      </Button>
    </div>
  );
}
