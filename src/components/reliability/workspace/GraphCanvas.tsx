/**
 * The canvas of the graph workspaces (Markov chain, Petri net): nodes on a dotted grid
 * joined by labelled arrows, with result blocks and notes that are moved and resized like the
 * nodes. The model decides what the nodes and arrows are; this draws them and reports each
 * gesture (move, resize, link, place, remove) through callbacks, one undo step per gesture. The
 * zoom, fit and zoom bar are the RBD canvas's own (`canvas-view`).
 */
import { X } from "lucide-react";
import {
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  useCallback,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";

import { cn } from "@/lib/utils";

import { CLICK_SLOP, ZoomBar, stop, useCanvasView } from "./canvas-view";
import {
  type Box,
  type GPoint,
  type GWidget,
  type GraphLayout,
  type NodeShape,
  type WidgetSpecs,
  boundsOf,
  linkGeometry,
  moveItems,
  resizeWidget,
} from "./graph-layout";
import { GRID } from "./rbd-doc";

export type NodeTone = "up" | "down" | "neutral";
export type EdgeTone = "danger" | "success" | "neutral";

export interface GraphNodeView {
  id: string;
  w: number;
  h: number;
  shape: NodeShape;
  tone: NodeTone;
  title: string;
  subtitle?: string;
  /** Spoken name of the node. */
  aria: string;
  /** The engine reports a problem on this node. */
  problem?: boolean;
  /** A bar drawn filled (a timed transition of a Petri net) instead of hollow. */
  solid?: boolean;
  /** Where the title of a bar is written (a bar has no room inside). */
  labelAt?: "above" | "below" | "right";
}

export interface GraphEdgeView {
  id: string;
  from: string;
  to: string;
  label?: string;
  tone: EdgeTone;
  /** The arrow is drawn dashed (not computed yet). */
  dashed?: boolean;
  /** Fixed bend of the arrow (negative: above its direction) instead of the automatic one. */
  bend?: number;
}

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
  | { k: "marquee"; a: GPoint; b: GPoint; add: boolean }
  | { k: "wire"; from: string; to: GPoint };

export interface GraphCanvasProps<K extends string> {
  layout: GraphLayout<K>;
  specs: WidgetSpecs<K>;
  nodes: GraphNodeView[];
  edges: GraphEdgeView[];
  selection: string[];
  /** The tool in hand: "select", "link", or any tool the model places something with. */
  tool: string;
  editable: boolean;
  /** The result on screen is older than the model. */
  stale: boolean;
  onSelect: (ids: string[]) => void;
  /** A node, block or note was dragged (or moved with the arrow keys). */
  onMove: (ids: string[], dx: number, dy: number) => void;
  onResize: (id: string, w: number, h: number) => void;
  /** Delete key, or the close button of a block. */
  onRemove: (ids: string[]) => void;
  /** The link tool dragged from one node to another. */
  onLink: (from: string, to: string) => void;
  onPlace: (tool: string, at: GPoint) => void;
  onTool: (t: string) => void;
  onUndo: () => void;
  onRedo: () => void;
  status: ReactNode;
  /** Shown over a canvas with nothing to draw. */
  empty: ReactNode;
  hint?: string | null;
  fitSignal: number;
  zoomSignal: { step: number; n: number };
  /** Content and title of a result block. */
  renderWidget: (w: GWidget<K>) => { title: string; body: ReactNode };
  closeLabel: string;
  canvasLabel: string;
  canvasHelp: string;
  /** Key that makes the view fit again when it changes (a new model). */
  resetKey?: string;
}

function hit(target: EventTarget | null): { id: string; kind: string } | null {
  const el = (target as Element | null)?.closest?.("[data-wid]");
  if (!el) return null;
  return { id: el.getAttribute("data-wid") ?? "", kind: el.getAttribute("data-kind") ?? "" };
}

const ARROW: Record<EdgeTone | "selected", string> = {
  danger: "fill-tone-danger-fg",
  success: "fill-tone-success-fg",
  neutral: "fill-text-muted",
  selected: "fill-primary",
};
const STROKE: Record<EdgeTone, string> = {
  danger: "stroke-tone-danger-fg",
  success: "stroke-tone-success-fg",
  neutral: "stroke-text-secondary",
};
const NODE_FILL: Record<NodeTone, string> = {
  up: "fill-tone-success-bg",
  down: "fill-tone-danger-bg",
  neutral: "fill-surface-1",
};
const NODE_STROKE: Record<NodeTone, string> = {
  up: "stroke-tone-success-border",
  down: "stroke-tone-danger-border",
  neutral: "stroke-text-muted",
};

export function GraphCanvas<K extends string>(props: GraphCanvasProps<K>) {
  const {
    layout: stored,
    specs,
    nodes,
    edges,
    selection,
    tool,
    editable,
    stale,
    onSelect,
    onMove,
    onResize,
    onRemove,
    onLink,
    onPlace,
    onTool,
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
    canvasHelp,
    resetKey = "graph",
  } = props;
  const marker = useId().replace(/:/g, "");
  const byId = useMemo(() => new Map(nodes.map((n) => [n.id, n])), [nodes]);
  const sizeOf = useCallback(
    (id: string) => {
      const n = byId.get(id);
      return n ? { w: n.w, h: n.h } : { w: 7 * GRID, h: 3 * GRID };
    },
    [byId],
  );
  // A bar's name is written beside it: the fitted view takes the name in (symmetric, as the bounds are).
  const boundsSizeOf = useCallback(
    (id: string) => {
      const n = byId.get(id);
      const s = sizeOf(id);
      if (!n || n.shape !== "bar") return s;
      if (n.labelAt === "right") return { w: s.w + 2 * (12 + 7 * n.title.length), h: s.h };
      return { w: s.w, h: s.h + 2 * 20 };
    },
    [byId, sizeOf],
  );
  const getBounds = useCallback(() => boundsOf(stored, boundsSizeOf), [stored, boundsSizeOf]);
  const cv = useCanvasView({ getBounds, resetKey, fitSignal, zoomSignal });
  const { wrap, view, setView, toWorld, onWheel } = cv;
  const [drag, setDrag] = useState<Drag | null>(null);
  const space = useRef(false);

  // What is drawn: the layout with the gesture in progress applied.
  const layout = useMemo(() => {
    if (drag?.k === "move" && (drag.dx !== 0 || drag.dy !== 0))
      return moveItems(stored, drag.ids, drag.dx, drag.dy);
    if (drag?.k === "resize")
      return resizeWidget(stored, specs, drag.id, drag.w + drag.dw, drag.h + drag.dh);
    return stored;
  }, [stored, specs, drag]);
  const sel = useMemo(() => new Set(selection), [selection]);
  const movableIds = useMemo(
    () =>
      new Set([
        ...nodes.map((n) => n.id),
        ...stored.widgets.map((w) => w.id),
        ...stored.texts.map((x) => x.id),
      ]),
    [nodes, stored],
  );
  const movable = (id: string) => movableIds.has(id);

  const box = useCallback(
    (id: string): Box | null => {
      const n = byId.get(id);
      const p = layout.positions[id];
      return n && p ? { x: p.x, y: p.y, w: n.w, h: n.h, shape: n.shape } : null;
    },
    [byId, layout.positions],
  );
  const links = useMemo(() => {
    const all = nodes.map((n) => box(n.id)).filter((b): b is Box => b != null);
    const pairs = new Set(edges.map((e) => `${e.from}>${e.to}`));
    return edges.flatMap((e) => {
      const a = box(e.from);
      const b = box(e.to);
      if (!a || !b) return [];
      const others = all.filter(
        (o) => !(o.x === a.x && o.y === a.y) && !(o.x === b.x && o.y === b.y),
      );
      return [
        {
          e,
          g: linkGeometry(a, b, {
            reverse: pairs.has(`${e.to}>${e.from}`),
            others,
            ...(e.bend !== undefined ? { bend: e.bend } : {}),
          }),
        },
      ];
    });
  }, [edges, nodes, box]);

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
        const wd = stored.widgets.find((x) => x.id === h.id);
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
      if (h?.kind === "node" && byId.has(h.id)) {
        capture();
        setDrag({ k: "wire", from: h.id, to: w });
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
      if (moved && (d.dx !== 0 || d.dy !== 0)) onMove(d.ids, d.dx, d.dy);
    } else if (d.k === "resize") {
      if (d.dw !== 0 || d.dh !== 0) onResize(d.id, d.w + d.dw, d.h + d.dh);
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
        ...Object.entries(stored.positions)
          .filter(([id, p]) => byId.has(id) && p.x >= x0 && p.x <= x1 && p.y >= y0 && p.y <= y1)
          .map(([id]) => id),
        ...stored.widgets
          .filter((x) => x.x >= x0 && x.x <= x1 && x.y >= y0 && x.y <= y1)
          .map((x) => x.id),
        ...stored.texts
          .filter((x) => x.x >= x0 && x.x <= x1 && x.y >= y0 && x.y <= y1)
          .map((x) => x.id),
      ];
      onSelect(d.add ? Array.from(new Set([...selection, ...inside])) : inside);
    } else if (d.k === "wire") {
      const target = hit(document.elementFromPoint(e.clientX, e.clientY));
      if (target?.kind === "node" && target.id !== d.from && byId.has(target.id))
        onLink(d.from, target.id);
    }
  };

  const allIds = () => [
    ...nodes.map((n) => n.id),
    ...stored.widgets.map((x) => x.id),
    ...stored.texts.map((x) => x.id),
  ];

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
      onSelect(allIds());
    } else if ((e.key === "Delete" || e.key === "Backspace") && editable && selection.length > 0) {
      e.preventDefault();
      onRemove(selection);
    } else if (e.key === "Escape") {
      onTool("select");
      onSelect([]);
    } else if (e.key.startsWith("Arrow") && editable) {
      const ids = selection.filter(movable);
      if (ids.length === 0) return;
      e.preventDefault();
      const dx = e.key === "ArrowLeft" ? -GRID : e.key === "ArrowRight" ? GRID : 0;
      const dy = e.key === "ArrowUp" ? -GRID : e.key === "ArrowDown" ? GRID : 0;
      onMove(ids, dx, dy);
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
          <defs>
            {(Object.keys(ARROW) as (keyof typeof ARROW)[]).map((k) => (
              <marker
                key={k}
                id={`${marker}-${k}`}
                viewBox="0 0 10 10"
                refX="9"
                refY="5"
                markerWidth="8"
                markerHeight="8"
                orient="auto"
              >
                <path d="M0,0 L10,5 L0,10 z" className={ARROW[k]} />
              </marker>
            ))}
          </defs>
          {links.map(({ e, g }) => {
            const on = sel.has(e.id);
            return (
              <g key={e.id} data-wid={e.id} data-kind="edge">
                <path
                  d={g.d}
                  fill="none"
                  stroke="transparent"
                  strokeWidth={13}
                  pointerEvents="stroke"
                />
                <path
                  d={g.d}
                  fill="none"
                  strokeWidth={on ? 2.5 : 1.5}
                  strokeDasharray={e.dashed ? "4 3" : undefined}
                  markerEnd={`url(#${marker}-${on ? "selected" : e.tone})`}
                  className={on ? "stroke-primary" : STROKE[e.tone]}
                />
                {e.label ? (
                  <text
                    x={g.label.x}
                    y={g.label.y - 5}
                    textAnchor="middle"
                    fontSize={12}
                    className="fill-text-secondary"
                    pointerEvents="none"
                    paintOrder="stroke"
                    stroke="var(--surface-0)"
                    strokeWidth={4}
                  >
                    {e.label}
                  </text>
                ) : null}
              </g>
            );
          })}
          {rubber && drag?.k === "wire" ? (
            <path
              d={`M${rubber.x} ${rubber.y}L${drag.to.x} ${drag.to.y}`}
              fill="none"
              strokeWidth={1.5}
              strokeDasharray="4 3"
              className="stroke-primary"
            />
          ) : null}

          {nodes.map((n) => {
            const p = layout.positions[n.id];
            if (!p) return null;
            const on = sel.has(n.id);
            const x = p.x - n.w / 2;
            const y = p.y - n.h / 2;
            const stroke = on
              ? "stroke-primary"
              : n.problem
                ? "stroke-tone-danger-fg"
                : NODE_STROKE[n.tone];
            return (
              <g
                key={n.id}
                data-wid={n.id}
                data-kind="node"
                role="button"
                aria-pressed={on}
                aria-label={n.aria}
                className={tool === "link" && editable ? "cursor-pointer" : undefined}
              >
                {n.shape === "circle" ? (
                  <circle
                    cx={p.x}
                    cy={p.y}
                    r={n.w / 2}
                    strokeWidth={on ? 2.4 : 1.4}
                    className={cn(NODE_FILL[n.tone], stroke)}
                  />
                ) : (
                  <>
                    {n.shape === "bar" ? (
                      // A thin bar is hard to hit: an invisible wider zone takes the pointer.
                      <rect
                        x={x - 8}
                        y={y - 4}
                        width={n.w + 16}
                        height={n.h + 8}
                        fill="transparent"
                      />
                    ) : null}
                    <rect
                      x={x}
                      y={y}
                      width={n.w}
                      height={n.h}
                      rx={n.shape === "bar" ? 2 : n.h / 2.4}
                      strokeWidth={on ? 2.4 : 1.4}
                      className={
                        n.solid
                          ? cn("fill-text-primary", on ? "stroke-primary" : "stroke-text-primary")
                          : cn(NODE_FILL[n.tone], stroke)
                      }
                    />
                  </>
                )}
                {n.shape === "bar" ? (
                  <text
                    x={n.labelAt === "right" ? p.x + n.w / 2 + 8 : p.x}
                    y={
                      n.labelAt === "right"
                        ? p.y + 4
                        : n.labelAt === "below"
                          ? p.y + n.h / 2 + 16
                          : p.y - n.h / 2 - 8
                    }
                    textAnchor={n.labelAt === "right" ? "start" : "middle"}
                    fontSize={12}
                    className="fill-text-secondary"
                    pointerEvents="none"
                    paintOrder="stroke"
                    stroke="var(--surface-0)"
                    strokeWidth={4}
                  >
                    {n.title}
                  </text>
                ) : null}
                {n.shape !== "bar" ? (
                  <foreignObject
                    x={x + 10}
                    y={y + 6}
                    width={n.w - 20}
                    height={n.h - 12}
                    pointerEvents="none"
                  >
                    <div className="flex h-full flex-col items-center justify-center text-center">
                      <span
                        className="line-clamp-2 break-words text-sm font-semibold leading-[17px] text-text-primary"
                        title={n.title}
                      >
                        {n.title}
                      </span>
                      {n.subtitle ? (
                        <span
                          className={cn(
                            "truncate text-xs leading-[1.3] text-text-muted",
                            stale && "opacity-50",
                          )}
                        >
                          {n.subtitle}
                        </span>
                      ) : null}
                    </div>
                  </foreignObject>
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
                      onRemove([w.id]);
                    }}
                    className="inline-flex size-f21 items-center justify-center rounded-full text-text-secondary hover:bg-surface-2"
                  >
                    <X className="size-f13" aria-hidden />
                  </button>
                ) : null}
              </div>
              <div
                className={cn("min-h-0 flex-1 overflow-auto p-f8", stale && "opacity-60")}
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
      <span className="sr-only">{canvasHelp}</span>
    </div>
  );
}
