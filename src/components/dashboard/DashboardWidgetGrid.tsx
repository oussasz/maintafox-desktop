/**
 * Home blocks on a two-column card grid (home redesign, 2026-12). In "Disposer" mode each block
 * can be dragged to a new place, or moved with its Monter / Descendre buttons (keyboard and touch);
 * the page saves the new order in the user's existing home layout (`save_dashboard_layout`).
 * Which blocks show is decided by the page (layout + permissions), never here.
 */
import { ArrowDown, ArrowUp, GripVertical } from "lucide-react";
import { type DragEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { DASHBOARD_WIDGET_IDS } from "@shared/dashboard-layout";

/** Blocks that read best across the whole width. */
const WIDE = new Set<string>([
  DASHBOARD_WIDGET_IDS.ATTENTION,
  DASHBOARD_WIDGET_IDS.KPIS,
  DASHBOARD_WIDGET_IDS.SUPERVISION,
]);

/** A half-width block with no half-width neighbour to pair with takes the whole row. */
function columnSpans(ids: string[]): Map<string, boolean> {
  const wide = new Map<string, boolean>();
  let pending: string | null = null;
  for (const id of ids) {
    if (WIDE.has(id)) {
      if (pending) wide.set(pending, true);
      pending = null;
      wide.set(id, true);
    } else if (pending) {
      wide.set(pending, false);
      wide.set(id, false);
      pending = null;
    } else {
      pending = id;
    }
  }
  if (pending) wide.set(pending, true);
  return wide;
}

export function DashboardWidgetGrid(props: {
  ids: string[];
  arranging: boolean;
  labelOf: (id: string) => string;
  render: (id: string) => ReactNode;
  onReorder: (ids: string[]) => void;
}) {
  const { t } = useTranslation("dashboard");
  const { ids, arranging } = props;
  const [dragId, setDragId] = useState<string | null>(null);
  const [overId, setOverId] = useState<string | null>(null);
  const wide = columnSpans(ids);
  const gridRef = useRef<HTMLDivElement>(null);
  // After a keyboard move: give focus back to the moved block's button (the browser drops it when
  // the node moves) and say where the block went.
  const [lastMove, setLastMove] = useState<{ id: string; dir: "up" | "down" } | null>(null);
  const [announce, setAnnounce] = useState("");

  useEffect(() => {
    if (!lastMove || !gridRef.current) return;
    const pick = (dir: string) =>
      gridRef.current?.querySelector<HTMLButtonElement>(
        `[data-move="${lastMove.id}"][data-dir="${dir}"]:not(:disabled)`,
      );
    (pick(lastMove.dir) ?? pick(lastMove.dir === "up" ? "down" : "up"))?.focus();
    // Once only: a later order change (a failed save put back) must not move focus again.
    setLastMove(null);
  }, [ids, lastMove]);

  const move = (id: string, to: number, dir?: "up" | "down") => {
    const from = ids.indexOf(id);
    if (from < 0 || to < 0 || to >= ids.length || from === to) return;
    const next = [...ids];
    next.splice(from, 1);
    next.splice(to, 0, id);
    props.onReorder(next);
    setLastMove(dir ? { id, dir } : null);
    setAnnounce(
      t("layout.moved", { name: props.labelOf(id), position: to + 1, total: ids.length }),
    );
  };

  return (
    <div
      ref={gridRef}
      className="grid grid-cols-1 gap-f13 xl:grid-cols-2"
      data-testid="home-widget-grid"
    >
      <p className="sr-only" aria-live="polite" role="status">
        {announce}
      </p>
      {ids.map((id, index) => {
        const label = props.labelOf(id);
        // One tree in both modes, so switching "Disposer" on or off never reloads a block.
        return (
          <div
            key={id}
            className={cn(
              "relative min-w-0 rounded-card transition-[outline-color,opacity,transform] duration-200 ease-spring",
              wide.get(id) && "xl:col-span-2",
              arranging && "outline-dashed outline-2 outline-offset-4 outline-primary/30",
              arranging && dragId === id && "scale-[0.99] opacity-50",
              arranging && overId === id && dragId !== id && "outline-primary",
            )}
            data-testid={`home-widget-${id}`}
            draggable={arranging}
            {...(arranging
              ? {
                  onDragStart: (e: DragEvent<HTMLDivElement>) => {
                    setDragId(id);
                    e.dataTransfer.effectAllowed = "move";
                    e.dataTransfer.setData("text/plain", id);
                  },
                  onDragEnd: () => {
                    setDragId(null);
                    setOverId(null);
                  },
                  onDragOver: (e: DragEvent<HTMLDivElement>) => {
                    if (!dragId) return;
                    e.preventDefault();
                    e.dataTransfer.dropEffect = "move";
                    if (overId !== id) setOverId(id);
                  },
                  onDragLeave: () => setOverId((cur) => (cur === id ? null : cur)),
                  onDrop: (e: DragEvent<HTMLDivElement>) => {
                    e.preventDefault();
                    if (dragId) move(dragId, index);
                    setDragId(null);
                    setOverId(null);
                  },
                }
              : {})}
          >
            {arranging ? (
              <div className="absolute right-f13 top-f13 z-20 flex items-center gap-f5 rounded-card bg-surface-1 p-f5 shadow-panel">
                <span
                  className="flex h-f34 w-f34 cursor-grab items-center justify-center text-text-muted active:cursor-grabbing"
                  aria-hidden
                  title={t("layout.dragHandle", { name: label })}
                >
                  <GripVertical className="size-f21" />
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="h-f34 w-f34 rounded-control"
                  data-move={id}
                  data-dir="up"
                  disabled={index === 0}
                  onClick={() => move(id, index - 1, "up")}
                  aria-label={`${t("layout.moveUp")} — ${label}`}
                >
                  <ArrowUp className="h-f13 w-f13" aria-hidden />
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="h-f34 w-f34 rounded-control"
                  data-move={id}
                  data-dir="down"
                  disabled={index === ids.length - 1}
                  onClick={() => move(id, index + 1, "down")}
                  aria-label={`${t("layout.moveDown")} — ${label}`}
                >
                  <ArrowDown className="h-f13 w-f13" aria-hidden />
                </Button>
              </div>
            ) : null}
            {/* While arranging, the block stays visible but its own controls wait. `inert` is
                passed as a string: React 18 has no boolean support for it. */}
            <div
              className={cn(arranging && "pointer-events-none select-none")}
              {...(arranging ? { inert: "" } : {})}
            >
              {props.render(id)}
            </div>
          </div>
        );
      })}
    </div>
  );
}
