/**
 * Right panel of a document canvas: a strip of tabs, the body of the tab in front, and at the foot
 * the inspector of what is selected on the canvas (a card: its name and a button to take it off;
 * a note: its text). Shared by the document tabs; each one gives its tabs.
 */
import { RotateCcw, Trash2 } from "lucide-react";
import { type ReactNode, useId, useState } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

import { setText } from "./graph-layout";
import type { DocLayoutState } from "./useDocLayout";

export interface DocPanelTab {
  key: string;
  label: string;
  body: ReactNode;
}

export function DocPanel<K extends string>({
  tabs,
  doc,
  editable,
  cardTitle,
  inspector,
}: {
  tabs: readonly DocPanelTab[];
  /** The canvas layout; absent on a document with no cards (Ishikawa): no card inspector, no reset. */
  doc?: DocLayoutState<K>;
  editable: boolean;
  /** Name of a card, from its kind. */
  cardTitle?: (kind: K) => string;
  /**
   * What the study itself has selected (a row of its worksheet…): shown in place of the card or
   * note inspector while given; the layout reset stays. Absent, the card or note inspector shows.
   */
  inspector?: ReactNode;
}) {
  const { t } = useTranslation("reliability");
  const [tab, setTab] = useState(tabs[0]?.key ?? "");
  /** Tabs opened so far stay mounted (hidden) so typed values and loaded data survive a switch. */
  const [seen, setSeen] = useState<readonly string[]>(tabs[0] ? [tabs[0].key] : []);
  const uid = useId();
  const current = tabs.find((x) => x.key === tab) ?? tabs[0];
  const first = doc && doc.selection.length === 1 ? doc.selection[0] : undefined;
  const card = first && doc ? (doc.layout.widgets.find((w) => w.id === first) ?? null) : null;
  const note = first && doc ? (doc.layout.texts.find((x) => x.id === first) ?? null) : null;
  const hasInspector = inspector != null && inspector !== false;

  return (
    <aside className="flex min-h-0 min-w-0 flex-col border-l border-surface-border bg-surface-1">
      <div
        role="tablist"
        aria-label={t("rams.workspace.doc.panel.label")}
        className="mx-f13 mb-f8 mt-f13 flex shrink-0 gap-f3 overflow-x-auto rounded-card bg-surface-2 p-f3"
      >
        {tabs.map((x) => {
          const on = x.key === current?.key;
          return (
            <button
              key={x.key}
              type="button"
              role="tab"
              id={`${uid}-tab-${x.key}`}
              aria-controls={`${uid}-panel-${x.key}`}
              aria-selected={on}
              onClick={() => {
                setTab(x.key);
                setSeen((s) => (s.includes(x.key) ? s : [...s, x.key]));
              }}
              className={cn(
                "inline-flex h-f34 flex-1 items-center justify-center gap-f5 whitespace-nowrap rounded-full px-f8 text-sm",
                on
                  ? "bg-surface-1 font-semibold text-tone-info-fg shadow-card"
                  : "text-text-secondary hover:text-text-primary",
              )}
            >
              {x.label}
            </button>
          );
        })}
      </div>
      {tabs.map((x) => {
        const on = x.key === current?.key;
        return (
          <div
            key={x.key}
            role="tabpanel"
            id={`${uid}-panel-${x.key}`}
            aria-labelledby={`${uid}-tab-${x.key}`}
            hidden={!on}
            className="min-h-0 flex-1 overflow-auto"
          >
            {on || seen.includes(x.key) ? x.body : null}
          </div>
        );
      })}
      {doc || hasInspector ? (
        <section
          aria-label={t("rams.workspace.doc.inspector.title")}
          className="grid shrink-0 gap-f8 border-t border-surface-border p-f13"
        >
          <h3 className="m-0 text-xs font-medium text-text-muted">
            {t("rams.workspace.doc.inspector.title")}
          </h3>
          {/* `false` (a condition that does not hold) is no override either. */}
          {hasInspector ? (
            inspector
          ) : card && doc ? (
            <div className="flex items-center justify-between gap-f8">
              <span className="min-w-0 truncate text-sm font-semibold text-text-primary">
                {cardTitle?.(card.kind) ?? card.kind}
              </span>
              {editable ? (
                <Button
                  variant="outline"
                  className="h-f34 shrink-0 gap-f8 rounded-full"
                  onClick={() => doc.removeItems([card.id])}
                >
                  <Trash2 className="size-f13" aria-hidden />
                  {t("rams.workspace.doc.inspector.remove")}
                </Button>
              ) : null}
            </div>
          ) : note && doc ? (
            <>
              <label className="grid gap-f5 text-xs font-medium text-text-muted">
                {t("rams.workspace.doc.inspector.note")}
                <Input
                  value={note.text}
                  disabled={!editable}
                  onChange={(e) =>
                    doc.edit((l) => setText(l, note.id, e.target.value), `note:${note.id}`)
                  }
                />
              </label>
              {editable ? (
                <div>
                  <Button
                    variant="outline"
                    className="h-f34 gap-f8 rounded-full"
                    onClick={() => doc.removeItems([note.id])}
                  >
                    <Trash2 className="size-f13" aria-hidden />
                    {t("rams.workspace.doc.inspector.removeNote")}
                  </Button>
                </div>
              ) : null}
            </>
          ) : (
            <p className="m-0 text-sm text-text-muted">
              {doc && doc.selection.length > 1
                ? t("rams.workspace.doc.inspector.many")
                : t("rams.workspace.doc.inspector.none")}
            </p>
          )}
          {editable && doc ? (
            <div>
              <Button variant="ghost" className="h-f34 gap-f8 rounded-full" onClick={doc.reset}>
                <RotateCcw className="size-f13" aria-hidden />
                {t("rams.workspace.doc.resetLayout")}
              </Button>
            </div>
          ) : null}
        </section>
      ) : null}
    </aside>
  );
}
