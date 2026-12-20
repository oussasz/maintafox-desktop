/**
 * The canvas of the fault-tree workspace: events and gates on a dotted grid, linked top-down;
 * result blocks (probability, cut sets, importance) and notes sit on it and are moved and resized
 * like the elements. Everything is edited through `onEdit` (one undo step per gesture); the canvas
 * holds only the view and the gesture in progress. The zoom, fit and zoom bar are the RBD
 * canvas's own (`canvas-view`).
 */
import { X } from "lucide-react";
import {
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  useCallback,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";

import { cn } from "@/lib/utils";
import type { FtNode, FtResult } from "@/services/reliability-model-service";

import { CLICK_SLOP, ZoomBar, stop, useCanvasView } from "./canvas-view";
import {
  FT_NODE_H,
  FT_NODE_W,
  type FtDoc,
  type FtPoint,
  type FtWidget,
  edgePath,
  ftBounds,
  isGate,
  linkNodes,
  moveItems,
  removeSelection,
  resizeWidget,
  treeEdges,
} from "./ft-doc";
import { GRID } from "./rbd-doc";

export type FtTool =
  | "select"
  | "link"
  | "basic"
  | "or"
  | "and"
  | "vote"
  | "inhibit"
  | "text"
  | "result"
  | "cutsets"
  | "importance";

type Drag =
  | { k: "move"; ids: string[]; sx: number; sy: number; dx: number; dy: number }
  | {
      k: "resize";
      id: string;
      sx: number;
      sy: number;
      w: number;
      h: number;
      dw: number;
      dh: number;
    }
  | { k: "pan"; sx: number; sy: number; px: number; py: number }
  | { k: "marquee"; a: FtPoint; b: FtPoint; add: boolean }
  | { k: "wire"; from: string; to: FtPoint };

export interface FtCanvasProps {
  doc: FtDoc;
  selection: string[];
  tool: FtTool;
  editable: boolean;
  result: FtResult | null;
  /** The tree changed since the result on screen. */
  stale: boolean;
  /** Elements the engine reports on. */
  problemIds: ReadonlySet<string>;
  /** Text of a gate: "AND", "OR", "2 out of 3", "inhibit". */
  gateText: (n: FtNode) => string;
  topLabel: string;
  /** Spoken name of an element: label and probability. */
  nodeAria: (label: string, p: string) => string;
  formatP: (v: number) => string;
  onSelect: (ids: string[]) => void;
  onEdit: (change: (d: FtDoc) => FtDoc) => void;
  onTool: (t: FtTool) => void;
  onPlace: (tool: FtTool, at: FtPoint) => void;
  onUndo: () => void;
  onRedo: () => void;
  status: ReactNode;
  /** Shown over a study that has no tree yet. */
  empty: ReactNode;
  hint?: string | null;
  fitSignal: number;
  zoomSignal: { step: number; n: number };
  /** Content and title of a result block. */
  renderWidget: (w: FtWidget) => { title: string; body: ReactNode };
  closeLabel: string;
  canvasLabel: string;
}

function hit(target: EventTarget | null): { id: string; kind: string } | null {
  const el = (target as Element | null)?.closest?.("[data-wid]");
  if (!el) return null;
  return { id: el.getAttribute("data-wid") ?? "", kind: el.getAttribute("data-kind") ?? "" };
}

export function FtCanvas(props: FtCanvasProps) {
  const {
    doc,
    selection,
    tool,
    editable,
    result,
    stale,
    problemIds,
    gateText,
    topLabel,
    nodeAria,
    formatP,
    onSelect,
    onEdit,
    onTool,
    onPlace,
    onUndo,
    onRedo,
    status,
    empty,
    hint,
    fitSignal,
    zoomSignal,
    renderWidget,
    closeLabel,
    canvasLabel,
  } = props;
  const { t } = useTranslation("reliability");
  const getBounds = useCallback(() => ftBounds(doc.layout), [doc.layout]);
  const cv = useCanvasView({ getBounds, resetKey: "ft", fitSignal, zoomSignal });
  const { wrap, view, setView, toWorld, onWheel } = cv;
  const [drag, setDrag] = useState<Drag | null>(null);
  const space = useRef(false);

  // ── What is drawn: the layout with the gesture in progress applied ────────────────────────
  const layout = useMemo(() => {
    if (drag?.k === "move" && (drag.dx !== 0 || drag.dy !== 0))
      return moveItems(doc.layout, drag.ids, drag.dx, drag.dy);
    if (drag?.k === "resize")
      return resizeWidget(doc.layout, drag.id, drag.w + drag.dw, drag.h + drag.dh);
    return doc.layout;
  }, [doc.layout, drag]);
  const edges = useMemo(() => treeEdges(doc.spec), [doc.spec]);
  const sel = useMemo(() => new Set(selection), [selection]);
  const movable = (id: string) =>
    doc.spec.nodes.some((n) => n.id === id) ||
    doc.layout.widgets.some((w) => w.id === id) ||
    doc.layout.texts.some((x) => x.id === id);

  const pOf = (id: string): number | undefined =>
    id === doc.spec.top_id
      ? (result?.top_probability ?? undefined)
      : result?.events.find((e) => e.id === id)?.probability;

  // ── Gestures ──────────────────────────────────────────────────────────────────────────────
  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button === 2) return;
    wrap.current?.focus();
    const h = hit(e.target);
    const w = toWorld(e.clientX, e.clientY);
    const capture = () => (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    if (e.button === 1 || space.current) {
      capture();
      setDrag({ k: "pan", sx: e.clientX, sy: e.clientY, px: view.px, py: view.py });
      return;
    }
    if (tool === "select") {
      capture();
      if (h?.kind === "resize") {
        const wd = doc.layout.widgets.find((x) => x.id === h.id);
        if (wd && editable) {
          onSelect([wd.id]);
          setDrag({
            k: "resize",
            id: wd.id,
            sx: e.clientX,
            sy: e.clientY,
            w: wd.w,
            h: wd.h,
            dw: 0,
            dh: 0,
          });
        }
        return;
      }
      if (h) {
        let ids = selection;
        if (e.shiftKey)
          ids = sel.has(h.id) ? selection.filter((i) => i !== h.id) : [...selection, h.id];
        else if (!sel.has(h.id)) ids = [h.id];
        onSelect(ids);
        if (editable && ids.includes(h.id) && movable(h.id)) {
          setDrag({
            k: "move",
            ids: ids.filter(movable),
            sx: e.clientX,
            sy: e.clientY,
            dx: 0,
            dy: 0,
          });
        }
      } else {
        setDrag({ k: "marquee", a: w, b: w, add: e.shiftKey });
      }
      return;
    }
    if (!editable) return;
    if (tool === "link") {
      const n = h?.kind === "node" ? doc.spec.nodes.find((x) => x.id === h.id) : undefined;
      if (n && isGate(n)) {
        capture();
        setDrag({ k: "wire", from: n.id, to: w });
      }
      return;
    }
    onPlace(tool, w);
    onTool("select");
  };

  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!drag) return;
    if (drag.k === "pan") {
      setView((v) => ({
        ...v,
        px: drag.px + e.clientX - drag.sx,
        py: drag.py + e.clientY - drag.sy,
      }));
    } else if (drag.k === "move") {
      setDrag({ ...drag, dx: (e.clientX - drag.sx) / view.z, dy: (e.clientY - drag.sy) / view.z });
    } else if (drag.k === "resize") {
      setDrag({ ...drag, dw: (e.clientX - drag.sx) / view.z, dh: (e.clientY - drag.sy) / view.z });
    } else {
      const w = toWorld(e.clientX, e.clientY);
      if (drag.k === "marquee") setDrag({ ...drag, b: w });
      else setDrag({ ...drag, to: w });
    }
  };

  const onPointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag;
    setDrag(null);
    if (!d) return;
    if (d.k === "move") {
      const moved = Math.hypot(e.clientX - d.sx, e.clientY - d.sy) > CLICK_SLOP;
      if (moved && (d.dx !== 0 || d.dy !== 0))
        onEdit((doc0) => ({ ...doc0, layout: moveItems(doc0.layout, d.ids, d.dx, d.dy) }));
    } else if (d.k === "resize") {
      if (d.dw !== 0 || d.dh !== 0)
        onEdit((doc0) => ({
          ...doc0,
          layout: resizeWidget(doc0.layout, d.id, d.w + d.dw, d.h + d.dh),
        }));
    } else if (d.k === "marquee") {
      const x0 = Math.min(d.a.x, d.b.x);
      const x1 = Math.max(d.a.x, d.b.x);
      const y0 = Math.min(d.a.y, d.b.y);
      const y1 = Math.max(d.a.y, d.b.y);
      if (Math.hypot(x1 - x0, y1 - y0) * view.z < CLICK_SLOP) {
        if (!d.add) onSelect([]);
        return;
      }
      const inside = [
        ...Object.entries(doc.layout.positions)
          .filter(([, p]) => p.x >= x0 && p.x <= x1 && p.y >= y0 && p.y <= y1)
          .map(([id]) => id),
        ...doc.layout.widgets
          .filter((x) => x.x >= x0 && x.x <= x1 && x.y >= y0 && x.y <= y1)
          .map((x) => x.id),
        ...doc.layout.texts
          .filter((x) => x.x >= x0 && x.x <= x1 && x.y >= y0 && x.y <= y1)
          .map((x) => x.id),
      ];
      onSelect(d.add ? Array.from(new Set([...selection, ...inside])) : inside);
    } else if (d.k === "wire") {
      const target = hit(document.elementFromPoint(e.clientX, e.clientY));
      if (target?.kind === "node" && target.id !== d.from)
        onEdit((doc0) => {
          const spec = linkNodes(doc0.spec, d.from, target.id);
          return spec === doc0.spec ? doc0 : { ...doc0, spec };
        });
    }
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const mod = e.ctrlKey || e.metaKey;
    if (e.key === " ") {
      space.current = true;
      e.preventDefault();
    } else if (mod && e.key.toLowerCase() === "z") {
      e.preventDefault();
      if (!editable) return;
      if (e.shiftKey) onRedo();
      else onUndo();
    } else if (mod && e.key.toLowerCase() === "y") {
      e.preventDefault();
      if (editable) onRedo();
    } else if (mod && e.key.toLowerCase() === "a") {
      e.preventDefault();
      onSelect([
        ...doc.spec.nodes.map((n) => n.id),
        ...doc.layout.widgets.map((x) => x.id),
        ...doc.layout.texts.map((x) => x.id),
      ]);
    } else if ((e.key === "Delete" || e.key === "Backspace") && editable && selection.length > 0) {
      e.preventDefault();
      onEdit((d) => removeSelection(d, selection));
    } else if (e.key === "Escape") {
      onTool("select");
      onSelect([]);
    } else if (e.key.startsWith("Arrow") && editable) {
      const ids = selection.filter(movable);
      if (ids.length === 0) return;
      e.preventDefault();
      const dx = e.key === "ArrowLeft" ? -GRID : e.key === "ArrowRight" ? GRID : 0;
      const dy = e.key === "ArrowUp" ? -GRID : e.key === "ArrowDown" ? GRID : 0;
      onEdit((d) => ({ ...d, layout: moveItems(d.layout, ids, dx, dy) }));
    }
  };

  const gridPx = GRID * view.z;
  const rubber = drag?.k === "wire" ? layout.positions[drag.from] : undefined;

  return (
    // biome-ignore lint/a11y/noNoninteractiveTabindex: the canvas takes the keyboard (delete, arrows, undo)
    <div
      ref={wrap}
      role="application"
      aria-label={canvasLabel}
      tabIndex={0}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={() => setDrag(null)}
      onWheel={onWheel}
      onKeyDown={onKeyDown}
      onKeyUp={(e) => {
        if (e.key === " ") space.current = false;
      }}
      className={cn(
        "relative size-full min-h-0 min-w-0 select-none overflow-hidden bg-surface-0 outline-none",
        drag?.k === "pan" || space.current
          ? "cursor-grabbing"
          : tool === "select"
            ? "cursor-default"
            : "cursor-crosshair",
      )}
      style={{
        backgroundImage: "radial-gradient(var(--surface-border) 1px, transparent 1.2px)",
        backgroundSize: `${gridPx}px ${gridPx}px`,
        backgroundPosition: `${view.px}px ${view.py}px`,
        touchAction: "none",
      }}
    >
      <div
        className="absolute left-0 top-0 origin-top-left"
        style={{ transform: `translate(${view.px}px, ${view.py}px) scale(${view.z})` }}
      >
        <svg width={1} height={1} className="absolute left-0 top-0 overflow-visible">
          {/* Links, gate to input; the condition of an inhibit gate is dashed. */}
          {edges.map((ed) => {
            const a = layout.positions[ed.from];
            const b = layout.positions[ed.to];
            if (!a || !b) return null;
            const on = sel.has(ed.id);
            const d = edgePath(a, b);
            return (
              <g key={ed.id} data-wid={ed.id} data-kind="edge">
                <path
                  d={d}
                  fill="none"
                  stroke="transparent"
                  strokeWidth={13}
                  pointerEvents="stroke"
                />
                <path
                  d={d}
                  fill="none"
                  strokeWidth={on ? 2.5 : 1.5}
                  strokeDasharray={ed.condition ? "4 3" : undefined}
                  className={on ? "stroke-primary" : "stroke-text-secondary"}
                />
              </g>
            );
          })}
          {rubber && drag?.k === "wire" ? (
            <path
              d={`M${rubber.x} ${rubber.y + FT_NODE_H / 2}L${drag.to.x} ${drag.to.y}`}
              fill="none"
              strokeWidth={1.5}
              strokeDasharray="4 3"
              className="stroke-primary"
            />
          ) : null}

          {doc.spec.nodes.map((n) => {
            const p = layout.positions[n.id];
            if (!p) return null;
            const on = sel.has(n.id);
            const gate = isGate(n);
            const top = n.id === doc.spec.top_id;
            const prob = pOf(n.id);
            const x = p.x - FT_NODE_W / 2;
            const y = p.y - FT_NODE_H / 2;
            return (
              <g
                key={n.id}
                data-wid={n.id}
                data-kind="node"
                role="button"
                aria-pressed={on}
                aria-label={nodeAria(n.label, prob != null ? formatP(prob) : "—")}
                className={tool === "link" && editable ? "cursor-pointer" : undefined}
              >
                <rect
                  x={x}
                  y={y}
                  width={FT_NODE_W}
                  height={FT_NODE_H}
                  rx={gate ? 8 : FT_NODE_H / 2}
                  strokeWidth={on || top ? 2.2 : 1.2}
                  className={cn(
                    "fill-surface-1",
                    on
                      ? "stroke-primary"
                      : problemIds.has(n.id)
                        ? "stroke-tone-danger-fg"
                        : top
                          ? "stroke-text-primary"
                          : "stroke-text-muted",
                  )}
                />
                <foreignObject
                  x={x + 12}
                  y={y + 6}
                  width={FT_NODE_W - 24}
                  height={FT_NODE_H - 12}
                  pointerEvents="none"
                >
                  <div
                    className={cn(
                      "flex h-full flex-col justify-center",
                      !gate && "items-center text-center",
                    )}
                  >
                    <span
                      className="line-clamp-2 break-words text-sm font-semibold leading-[17px] text-text-primary"
                      title={n.label}
                    >
                      {n.label}
                    </span>
                    <span
                      className={cn(
                        "truncate text-xs leading-[1.3]",
                        problemIds.has(n.id) ? "text-tone-danger-fg" : "text-text-muted",
                        stale && prob != null && "opacity-50",
                      )}
                    >
                      {gate ? gateText(n) : ""}
                      {gate && prob != null ? " · " : ""}
                      {prob != null ? (gate ? formatP(prob) : `p = ${formatP(prob)}`) : ""}
                    </span>
                  </div>
                </foreignObject>
                {top ? (
                  <text
                    x={p.x}
                    y={y - 6}
                    textAnchor="middle"
                    fontSize={10}
                    fontWeight={600}
                    className="fill-primary uppercase"
                  >
                    {topLabel}
                  </text>
                ) : null}
              </g>
            );
          })}

          {layout.texts.map((x) => (
            <g key={x.id} data-wid={x.id} data-kind="text">
              <rect
                x={x.x - 4}
                y={x.y - 15}
                width={Math.max(34, 7.4 * x.text.length + 8)}
                height={21}
                rx={5}
                fill="transparent"
                strokeDasharray={sel.has(x.id) ? "3 2" : undefined}
                className={sel.has(x.id) ? "stroke-primary" : "stroke-transparent"}
              />
              <text x={x.x} y={x.y} fontSize={13} className="fill-text-primary">
                {x.text}
              </text>
            </g>
          ))}

          {drag?.k === "marquee" ? (
            <rect
              x={Math.min(drag.a.x, drag.b.x)}
              y={Math.min(drag.a.y, drag.b.y)}
              width={Math.abs(drag.a.x - drag.b.x)}
              height={Math.abs(drag.a.y - drag.b.y)}
              rx={3}
              fill="none"
              strokeWidth={1.3}
              strokeDasharray="5 4"
              className="stroke-primary"
            />
          ) : null}
        </svg>

        {layout.widgets.map((w) => {
          const { title, body } = renderWidget(w);
          return (
            <div
              key={w.id}
              data-wid={w.id}
              data-kind="widget"
              className={cn(
                "absolute flex flex-col overflow-hidden rounded-card border border-surface-border bg-surface-1 shadow-card",
                sel.has(w.id) && "ring-2 ring-primary",
              )}
              style={{ left: w.x, top: w.y, width: w.w, height: w.h }}
            >
              <div className="flex h-f34 shrink-0 cursor-default items-center justify-between gap-f8 border-b border-surface-3 px-f13">
                <span className="truncate text-sm font-semibold text-text-primary">{title}</span>
                {editable ? (
                  <button
                    type="button"
                    aria-label={closeLabel}
                    title={closeLabel}
                    onPointerDown={(ev) => {
                      ev.stopPropagation();
                      onEdit((d) => removeSelection(d, [w.id]));
                    }}
                    className="inline-flex size-f21 items-center justify-center rounded-full text-text-secondary hover:bg-surface-2"
                  >
                    <X className="size-f13" aria-hidden />
                  </button>
                ) : null}
              </div>
              <div
                className={cn("min-h-0 flex-1 overflow-auto p-f8", stale && result && "opacity-60")}
                onWheel={(ev) => ev.stopPropagation()}
              >
                {body}
              </div>
              {editable ? (
                <span
                  data-wid={w.id}
                  data-kind="resize"
                  aria-hidden
                  className="absolute bottom-0 right-0 size-f13 cursor-nwse-resize rounded-tl-sm border-l border-t border-surface-border bg-surface-2"
                />
              ) : null}
            </div>
          );
        })}
      </div>

      <ZoomBar cv={cv} />
      <div
        className="absolute bottom-f13 left-f21 z-10 flex h-f34 items-center gap-f8 text-sm text-text-muted"
        onPointerDown={stop}
      >
        {status}
      </div>
      {hint ? (
        <div
          role="status"
          className="absolute bottom-f55 left-f21 z-10 text-sm text-tone-attention-fg"
        >
          {hint}
        </div>
      ) : null}
      {empty ? (
        <div className="pointer-events-none absolute inset-0 z-10 grid place-items-center">
          <div className="pointer-events-auto" onPointerDown={stop}>
            {empty}
          </div>
        </div>
      ) : null}
      <span className="sr-only">{t("rams.workspace.ft.canvasHelp")}</span>
    </div>
  );
}
