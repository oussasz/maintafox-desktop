/**
 * The canvas of the RBD workspace: the diagram of one page on a dotted grid, with the pages bar
 * (top left), the zoom bar (bottom right) and the state of the calculation (bottom left). Blocks
 * and notes are dragged, wires are drawn from one element to another with the wire tool, groups
 * are drawn around blocks, charts sit on the page. Everything is edited through `onEdit`
 * (one undo step per gesture); the canvas holds only the view (zoom, position) and the gesture
 * in progress.
 */
import { Maximize2, Minus, Plus } from "lucide-react";
import {
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";

import { useFormatters } from "@/hooks/use-formatters";
import { cn } from "@/lib/utils";

import { UChart } from "./UChart";
import type { Tool } from "./WorkspacePalette";
import {
  BLOCK_H,
  CHART_H,
  CHART_W,
  GRID,
  NODE_R,
  type RbdDoc,
  type WsEdge,
  type WsNode,
  addCcf,
  addChart,
  addEdge,
  addNode,
  addText,
  ccfBox,
  degrees,
  edgeShape,
  moveItems,
  nodeSize,
  pageBounds,
  removeItems,
  voteSize,
} from "./rbd-doc";
import type { CalcResult } from "./rbd-results";

const MIN_ZOOM = 0.25;
/** The fit never goes below this zoom. */
const FIT_FLOOR = 0.5;
const MAX_ZOOM = 2;
/** A press that moves less than this (screen pixels) is a click. */
const CLICK_SLOP = 4;

interface View {
  z: number;
  px: number;
  py: number;
}

type Drag =
  | { k: "move"; ids: string[]; sx: number; sy: number; dx: number; dy: number }
  | { k: "pan"; sx: number; sy: number; px: number; py: number }
  | { k: "marquee"; a: { x: number; y: number }; b: { x: number; y: number }; add: boolean }
  | { k: "wire"; from: string; to: { x: number; y: number } }
  | { k: "ccf"; a: { x: number; y: number }; b: { x: number; y: number } };

export interface RbdCanvasProps {
  doc: RbdDoc;
  page: string;
  selection: string[];
  tool: Tool;
  editable: boolean;
  calc: CalcResult | null;
  stale: boolean;
  /** Elements the diagram check or the engine reports on. */
  problemIds: ReadonlySet<string>;
  /** Second line of a block: its law, or what is missing. */
  lawLabel: (n: WsNode) => string;
  onSelect: (ids: string[]) => void;
  onEdit: (change: (d: RbdDoc) => RbdDoc) => void;
  onTool: (t: Tool) => void;
  onPage: (id: string) => void;
  onAddPage: () => void;
  onUndo: () => void;
  onRedo: () => void;
  /** Bottom-left state of the calculation. */
  status: ReactNode;
  /** Shown over an empty diagram. */
  empty: ReactNode;
  /** Label the new elements get. */
  labels: {
    block: string;
    subsystem: string;
    text: string;
    inLabel: string;
    outLabel: string;
    vote: string;
  };
  /** Text under the entry on a page that has none (set by the shell). */
  hint?: string | null;
  onHint?: (text: string) => void;
  /** Bumped to fit the view to the page (menu, first display). */
  fitSignal: number;
  zoomSignal: { step: number; n: number };
  onRenamePage: (id: string) => void;
}

export function RbdCanvas(props: RbdCanvasProps) {
  const {
    doc,
    page,
    selection,
    tool,
    editable,
    calc,
    stale,
    problemIds,
    lawLabel,
    onSelect,
    onEdit,
    onTool,
    onPage,
    onAddPage,
    onUndo,
    onRedo,
    status,
    empty,
    labels,
    hint,
    onHint,
    fitSignal,
    zoomSignal,
    onRenamePage,
  } = props;
  const { t } = useTranslation("reliability");
  const { formatDecimal } = useFormatters();
  const wrap = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<View>({ z: 1, px: 40, py: 40 });
  const [drag, setDrag] = useState<Drag | null>(null);
  const space = useRef(false);

  const pageNodes = useMemo(() => doc.nodes.filter((n) => n.page === page), [doc.nodes, page]);

  // ── View ──────────────────────────────────────────────────────────────────────────────────

  const fit = useCallback(() => {
    const el = wrap.current;
    if (!el) return;
    const b = pageBounds(doc, page);
    const w = el.clientWidth;
    const h = el.clientHeight;
    if (!b || w === 0 || h === 0) return;
    const padX = 34;
    const padTop = 63;
    const padBottom = 63;
    const cw = b.x1 - b.x0;
    const ch = b.y1 - b.y0;
    // Fit everything; never smaller than FIT_FLOOR, so the text stays readable (the rest of a
    // large page is reached by panning), never larger than 100 %.
    const z = Math.min(
      1,
      Math.max(FIT_FLOOR, Math.min((w - 2 * padX) / cw, (h - padTop - padBottom) / ch)),
    );
    setView({
      z,
      px: Math.round(Math.max(padX, (w - cw * z) / 2) - b.x0 * z),
      py: Math.round(Math.max(padTop, (h - ch * z) / 2) - b.y0 * z),
    });
  }, [doc, page]);

  // Fit when the page changes, when asked, and once the size is known.
  useLayoutEffect(() => {
    fit();
    // Refit on these signals only, not on every edit.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page, fitSignal]);

  const zoomTo = useCallback((next: number, cx?: number, cy?: number) => {
    const el = wrap.current;
    setView((v) => {
      const z = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, next));
      const ox = cx ?? (el ? el.clientWidth / 2 : 0);
      const oy = cy ?? (el ? el.clientHeight / 2 : 0);
      const k = z / v.z;
      return { z, px: ox - (ox - v.px) * k, py: oy - (oy - v.py) * k };
    });
  }, []);

  useEffect(() => {
    if (zoomSignal.n > 0) zoomTo(view.z * zoomSignal.step);
    // One step per signal.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [zoomSignal.n]);

  const toWorld = useCallback(
    (clientX: number, clientY: number) => {
      const r = wrap.current?.getBoundingClientRect();
      return {
        x: (clientX - (r?.left ?? 0) - view.px) / view.z,
        y: (clientY - (r?.top ?? 0) - view.py) / view.z,
      };
    },
    [view],
  );

  // ── What is drawn (the diagram with the gesture in progress applied) ──────────────────────

  const shown = useMemo(
    () =>
      drag?.k === "move" && (drag.dx !== 0 || drag.dy !== 0)
        ? moveItems(doc, drag.ids, drag.dx, drag.dy)
        : doc,
    [doc, drag],
  );
  const deg = useMemo(() => degrees(shown, page), [shown, page]);
  const edges = useMemo(
    () =>
      shown.edges
        .filter((e) => e.page === page)
        .map((e) => ({ e, shape: edgeShape(shown, e, deg.out, deg.inn) }))
        .filter(
          (x): x is { e: WsEdge; shape: NonNullable<ReturnType<typeof edgeShape>> } =>
            x.shape != null,
        ),
    [shown, page, deg],
  );
  const sel = useMemo(() => new Set(selection), [selection]);
  const nodesShown = shown.nodes.filter((n) => n.page === page);

  // ── Gestures ──────────────────────────────────────────────────────────────────────────────

  const hit = (target: EventTarget | null): { id: string; kind: string } | null => {
    const el = (target as Element | null)?.closest?.("[data-wid]");
    if (!el) return null;
    return { id: el.getAttribute("data-wid") ?? "", kind: el.getAttribute("data-kind") ?? "" };
  };

  const place = (kind: Tool, at: { x: number; y: number }) => {
    if (kind === "block" || kind === "vote" || kind === "subsystem") {
      let id = "";
      onEdit((d) => {
        const r = addNode(
          d,
          page,
          kind,
          at.x,
          at.y,
          kind === "vote" ? labels.vote : kind === "subsystem" ? labels.subsystem : labels.block,
        );
        id = r.id;
        return r.doc;
      });
      queueMicrotask(() => id && onSelect([id]));
    } else if (kind === "input" || kind === "output") {
      const existing = doc.nodes.find((n) => n.page === page && n.kind === kind);
      if (existing) {
        onSelect([existing.id]);
      } else {
        let id = "";
        onEdit((d) => {
          const r = addNode(
            d,
            page,
            kind,
            at.x,
            at.y,
            kind === "input" ? labels.inLabel : labels.outLabel,
          );
          id = r.id;
          return r.doc;
        });
        queueMicrotask(() => id && onSelect([id]));
      }
    } else if (kind === "text") {
      let id = "";
      onEdit((d) => {
        const r = addText(d, page, at.x, at.y, labels.text);
        id = r.id;
        return r.doc;
      });
      queueMicrotask(() => id && onSelect([id]));
    } else if (kind === "chart") {
      let id = "";
      onEdit((d) => {
        const r = addChart(d, page, at.x, at.y);
        id = r.id;
        return r.doc;
      });
      queueMicrotask(() => id && onSelect([id]));
    }
    onTool("select");
  };

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button === 2) return;
    wrap.current?.focus();
    const h = hit(e.target);
    const w = toWorld(e.clientX, e.clientY);
    const panning = e.button === 1 || space.current;
    if (panning) {
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
      setDrag({ k: "pan", sx: e.clientX, sy: e.clientY, px: view.px, py: view.py });
      return;
    }
    if (tool === "select") {
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
      if (h) {
        const isNode = h.kind === "node" || h.kind === "text" || h.kind === "chart";
        let ids = selection;
        if (e.shiftKey)
          ids = sel.has(h.id) ? selection.filter((i) => i !== h.id) : [...selection, h.id];
        else if (!sel.has(h.id)) ids = [h.id];
        onSelect(ids);
        if (isNode && editable && ids.includes(h.id)) {
          setDrag({
            k: "move",
            ids: ids.filter((i) => nodeLike(doc, i)),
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
    if (tool === "connector") {
      if (h?.kind === "node") {
        (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
        setDrag({ k: "wire", from: h.id, to: w });
      }
      return;
    }
    if (tool === "ccf") {
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
      setDrag({ k: "ccf", a: w, b: w });
      return;
    }
    place(tool, w);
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
    } else {
      const w = toWorld(e.clientX, e.clientY);
      if (drag.k === "marquee" || drag.k === "ccf") setDrag({ ...drag, b: w });
      else setDrag({ ...drag, to: w });
    }
  };

  const onPointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag;
    setDrag(null);
    if (!d) return;
    if (d.k === "move") {
      const moved = Math.hypot(e.clientX - d.sx, e.clientY - d.sy) > CLICK_SLOP;
      if (moved && (d.dx !== 0 || d.dy !== 0)) onEdit((doc0) => moveItems(doc0, d.ids, d.dx, d.dy));
    } else if (d.k === "marquee") {
      const x0 = Math.min(d.a.x, d.b.x);
      const x1 = Math.max(d.a.x, d.b.x);
      const y0 = Math.min(d.a.y, d.b.y);
      const y1 = Math.max(d.a.y, d.b.y);
      if (Math.hypot(x1 - x0, y1 - y0) * view.z < CLICK_SLOP) {
        if (!d.add) onSelect([]);
        return;
      }
      const inside = pageNodes
        .filter((n) => n.x >= x0 && n.x <= x1 && n.y >= y0 && n.y <= y1)
        .map((n) => n.id);
      onSelect(d.add ? Array.from(new Set([...selection, ...inside])) : inside);
    } else if (d.k === "wire") {
      const target = hit(document.elementFromPoint(e.clientX, e.clientY));
      if (target?.kind === "node" && target.id !== d.from) {
        let id: string | null = null;
        onEdit((doc0) => {
          const r = addEdge(doc0, d.from, target.id);
          if (!r) return doc0;
          id = r.id;
          return r.doc;
        });
        queueMicrotask(() => id && onSelect([id]));
      }
    } else if (d.k === "ccf") {
      const x0 = Math.min(d.a.x, d.b.x);
      const x1 = Math.max(d.a.x, d.b.x);
      const y0 = Math.min(d.a.y, d.b.y);
      const y1 = Math.max(d.a.y, d.b.y);
      const members = pageNodes
        .filter((n) => n.kind === "block" && n.x >= x0 && n.x <= x1 && n.y >= y0 && n.y <= y1)
        .map((n) => n.id);
      if (members.length < 2) {
        onHint?.(t("rams.workspace.canvas.ccfNeedsTwo"));
      } else {
        let id: string | null = null;
        onEdit((doc0) => {
          const r = addCcf(
            doc0,
            members,
            t("rams.workspace.ccf.defaultName", { n: doc0.ccf.length + 1 }),
          );
          if (!r) return doc0;
          id = r.id;
          return r.doc;
        });
        queueMicrotask(() => id && onSelect([id]));
      }
      onTool("select");
    }
  };

  const onWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    const r = wrap.current?.getBoundingClientRect();
    if (e.ctrlKey || e.metaKey) {
      zoomTo(
        view.z * (e.deltaY < 0 ? 1.1 : 1 / 1.1),
        e.clientX - (r?.left ?? 0),
        e.clientY - (r?.top ?? 0),
      );
    } else {
      setView((v) => ({ ...v, px: v.px - e.deltaX, py: v.py - e.deltaY }));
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
      onSelect([...pageNodes.map((n) => n.id)]);
    } else if ((e.key === "Delete" || e.key === "Backspace") && editable && selection.length > 0) {
      e.preventDefault();
      onEdit((d) => removeItems(d, selection));
    } else if (e.key === "Escape") {
      onTool("select");
      onSelect([]);
    } else if (e.key.startsWith("Arrow") && editable) {
      const ids = selection.filter((i) => nodeLike(doc, i));
      if (ids.length === 0) return;
      e.preventDefault();
      const dx = e.key === "ArrowLeft" ? -GRID : e.key === "ArrowRight" ? GRID : 0;
      const dy = e.key === "ArrowUp" ? -GRID : e.key === "ArrowDown" ? GRID : 0;
      onEdit((d) => moveItems(d, ids, dx, dy));
    }
  };

  // ── Drawing ───────────────────────────────────────────────────────────────────────────────

  const outTag = useMemo(() => {
    if (!calc || calc.exact.system_reliability == null) return null;
    // Availability needs repair times: with none known, only the reliability is shown.
    const blocks = calc.exact.nodes.filter((n) => n.node_type === "block").length;
    return calc.availability != null && calc.unrepaired.length < blocks
      ? { label: t("rams.workspace.canvas.availability"), value: calc.availability }
      : { label: t("rams.workspace.canvas.reliability"), value: calc.exact.system_reliability };
  }, [calc, t]);
  const mainOutput = nodesShown.find((n) => n.kind === "output" && page === doc.pages[0]?.id);

  const rubber = drag?.k === "wire" ? shown.nodes.find((n) => n.id === drag.from) : undefined;
  const gridPx = GRID * view.z;

  return (
    // biome-ignore lint/a11y/noNoninteractiveTabindex: the canvas takes the keyboard (delete, arrows, undo)
    <div
      ref={wrap}
      role="application"
      aria-label={t("rams.workspace.canvas.label")}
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
          {/* Common-cause groups, behind everything. */}
          {shown.ccf
            .filter((g) => g.page === page)
            .map((g) => {
              const box = ccfBox(shown, g);
              if (!box) return null;
              const on = sel.has(g.id);
              const text = `${g.name} · β ${g.beta == null ? "?" : `${formatDecimal(g.beta * 100, 0)} %`}`;
              const lw = Math.max(84, 7.2 * text.length + 16);
              const cx = (box.x0 + box.x1) / 2;
              return (
                <g key={g.id} data-wid={g.id} data-kind="ccf">
                  <rect
                    x={box.x0}
                    y={box.y0}
                    width={box.x1 - box.x0}
                    height={box.y1 - box.y0}
                    rx={21}
                    fill="none"
                    strokeWidth={on ? 2 : 1.3}
                    strokeDasharray="5 4"
                    pointerEvents="stroke"
                    className="stroke-accent"
                  />
                  <rect
                    x={cx - lw / 2}
                    y={box.y0 - 10.5}
                    width={lw}
                    height={21}
                    rx={10.5}
                    className="fill-surface-0"
                  />
                  <text
                    x={cx}
                    y={box.y0 + 4.5}
                    textAnchor="middle"
                    fontSize={11}
                    fontWeight={600}
                    className="fill-tone-attention-fg"
                  >
                    {text}
                  </text>
                </g>
              );
            })}

          {/* Wires. */}
          {edges.map(({ e, shape }) => {
            const on = sel.has(e.id);
            return (
              <g key={e.id} data-wid={e.id} data-kind="edge">
                <path
                  d={shape.d}
                  fill="none"
                  stroke="transparent"
                  strokeWidth={13}
                  pointerEvents="stroke"
                />
                <path
                  d={shape.d}
                  fill="none"
                  strokeWidth={on ? 2.5 : 1.5}
                  className={on ? "stroke-primary" : "stroke-text-secondary"}
                />
                {shape.dots.map(([x, y]) => (
                  <circle key={`${x}-${y}`} cx={x} cy={y} r={3.5} className="fill-text-secondary" />
                ))}
              </g>
            );
          })}
          {rubber && drag?.k === "wire" ? (
            <path
              d={`M${rubber.x + nodeSize(rubber).w / 2} ${rubber.y}L${drag.to.x} ${drag.to.y}`}
              fill="none"
              strokeWidth={1.5}
              strokeDasharray="4 3"
              className="stroke-primary"
            />
          ) : null}

          {/* Elements. */}
          {nodesShown.map((n) => (
            <NodeShape
              key={n.id}
              n={n}
              on={sel.has(n.id)}
              problem={problemIds.has(n.id)}
              sub={n.kind === "block" ? lawLabel(n) : n.kind === "subsystem" ? lawLabel(n) : ""}
              voteText={n.kind === "vote" ? `${n.k ?? 1}/${voteSize(shown, n.id) || "?"}` : ""}
              wireTarget={tool === "connector" && editable}
            />
          ))}
          {shown.texts
            .filter((x) => x.page === page)
            .map((x) => (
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

          {outTag && mainOutput ? (
            <foreignObject
              x={mainOutput.x + NODE_R - 124}
              y={mainOutput.y + 34}
              width={124}
              height={44}
              className={cn("overflow-visible", stale && "opacity-50")}
            >
              <div className="flex h-full flex-col justify-center rounded-tile border border-surface-border bg-surface-1 px-f8 text-xs leading-[1.3]">
                <span className="truncate text-text-muted">{outTag.label}</span>
                <b className="truncate text-sm font-semibold tabular-nums">
                  {formatDecimal(outTag.value * 100, 3)} %
                </b>
              </div>
            </foreignObject>
          ) : null}

          {/* Gestures in progress. */}
          {drag?.k === "marquee" || drag?.k === "ccf" ? (
            <rect
              x={Math.min(drag.a.x, drag.b.x)}
              y={Math.min(drag.a.y, drag.b.y)}
              width={Math.abs(drag.a.x - drag.b.x)}
              height={Math.abs(drag.a.y - drag.b.y)}
              rx={drag.k === "ccf" ? 21 : 3}
              fill="none"
              strokeWidth={1.3}
              strokeDasharray="5 4"
              className={drag.k === "ccf" ? "stroke-accent" : "stroke-primary"}
            />
          ) : null}
        </svg>

        {shown.charts
          .filter((c) => c.page === page)
          .map((c) => (
            <div
              key={c.id}
              data-wid={c.id}
              data-kind="chart"
              className={cn("absolute rounded-card", sel.has(c.id) && "ring-2 ring-primary")}
              style={{ left: c.x, top: c.y, width: CHART_W, height: CHART_H }}
            >
              <div className={cn("size-full", stale && calc && "opacity-60")}>
                <UChart calc={calc} />
              </div>
            </div>
          ))}
      </div>

      {/* Pages. */}
      <div className="absolute left-f21 top-f13 z-10" onPointerDown={stop}>
        <div className="inline-flex h-f34 items-center gap-f3 rounded-full border border-surface-border bg-surface-1 p-f3 shadow-card">
          {doc.pages.map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => onPage(p.id)}
              onDoubleClick={() => editable && onRenamePage(p.id)}
              title={editable ? t("rams.workspace.canvas.renamePage") : undefined}
              className={cn(
                "inline-flex h-[26px] max-w-[13rem] items-center rounded-full px-f13 text-sm",
                p.id === page
                  ? "bg-primary-bg font-semibold text-tone-info-fg"
                  : "text-text-secondary hover:bg-surface-2",
              )}
            >
              <span className="truncate">{p.name}</span>
            </button>
          ))}
          <button
            type="button"
            disabled={!editable}
            onClick={onAddPage}
            title={t("rams.workspace.canvas.addPage")}
            aria-label={t("rams.workspace.canvas.addPage")}
            className="inline-flex size-[26px] items-center justify-center rounded-full text-text-secondary hover:bg-surface-2 disabled:opacity-40"
          >
            <Plus className="size-f13" aria-hidden />
          </button>
        </div>
      </div>

      {/* Zoom. */}
      <div className="absolute bottom-f13 right-f21 z-10" onPointerDown={stop}>
        <div className="inline-flex h-f34 items-center gap-f3 rounded-full border border-surface-border bg-surface-1 p-f3 shadow-card">
          <button
            type="button"
            onClick={() => zoomTo(view.z / 1.25)}
            title={t("rams.workspace.canvas.zoomOut")}
            aria-label={t("rams.workspace.canvas.zoomOut")}
            className="inline-flex size-[26px] items-center justify-center rounded-full text-text-secondary hover:bg-surface-2"
          >
            <Minus className="size-f13" aria-hidden />
          </button>
          <b className="min-w-[47px] text-center text-sm font-semibold tabular-nums">
            {Math.round(view.z * 100)} %
          </b>
          <button
            type="button"
            onClick={() => zoomTo(view.z * 1.25)}
            title={t("rams.workspace.canvas.zoomIn")}
            aria-label={t("rams.workspace.canvas.zoomIn")}
            className="inline-flex size-[26px] items-center justify-center rounded-full text-text-secondary hover:bg-surface-2"
          >
            <Plus className="size-f13" aria-hidden />
          </button>
          <button
            type="button"
            onClick={fit}
            title={t("rams.workspace.canvas.fit")}
            aria-label={t("rams.workspace.canvas.fit")}
            className="inline-flex size-[26px] items-center justify-center rounded-full text-text-secondary hover:bg-surface-2"
          >
            <Maximize2 className="size-f13" aria-hidden />
          </button>
        </div>
      </div>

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
    </div>
  );
}

function stop(e: ReactPointerEvent<HTMLElement>) {
  e.stopPropagation();
}

function nodeLike(doc: RbdDoc, id: string): boolean {
  return (
    doc.nodes.some((n) => n.id === id) ||
    doc.texts.some((x) => x.id === id) ||
    doc.charts.some((c) => c.id === id)
  );
}

function NodeShape({
  n,
  on,
  problem,
  sub,
  voteText,
  wireTarget,
}: {
  n: WsNode;
  on: boolean;
  problem: boolean;
  sub: string;
  voteText: string;
  wireTarget: boolean;
}) {
  if (n.kind === "input" || n.kind === "output" || n.kind === "vote") {
    const r = n.kind === "vote" ? 15 : NODE_R;
    return (
      <g data-wid={n.id} data-kind="node" className={wireTarget ? "cursor-pointer" : undefined}>
        <circle
          cx={n.x}
          cy={n.y}
          r={r}
          strokeWidth={on ? 2.2 : 1.5}
          className={cn(
            "fill-surface-1",
            on ? "stroke-primary" : problem ? "stroke-tone-danger-fg" : "stroke-text-secondary",
          )}
        />
        <text
          x={n.x}
          y={n.y + 4}
          textAnchor="middle"
          fontSize={n.kind === "vote" ? 12 : 11}
          fontWeight={600}
          className="fill-text-primary"
        >
          {n.kind === "vote" ? voteText : n.label.slice(0, 1).toUpperCase()}
        </text>
        {n.kind === "vote" ? null : <title>{n.label}</title>}
      </g>
    );
  }
  const bw = nodeSize(n).w;
  const x = n.x - bw / 2;
  const y = n.y - BLOCK_H / 2;
  return (
    <g data-wid={n.id} data-kind="node" className={wireTarget ? "cursor-pointer" : undefined}>
      <rect
        x={x}
        y={y}
        width={bw}
        height={BLOCK_H}
        rx={13}
        strokeWidth={on ? 2.2 : 1.2}
        className={cn(
          "fill-surface-1",
          on ? "stroke-primary" : problem ? "stroke-tone-danger-fg" : "stroke-text-muted",
        )}
      />
      {n.kind === "subsystem" ? (
        <rect
          x={x + 4}
          y={y + 4}
          width={bw - 8}
          height={BLOCK_H - 8}
          rx={10}
          fill="none"
          strokeWidth={1}
          className="stroke-surface-border"
        />
      ) : null}
      <foreignObject
        x={x + 10}
        y={y + 6}
        width={bw - 20}
        height={BLOCK_H - 12}
        pointerEvents="none"
      >
        <div className="flex h-full flex-col justify-center">
          <span
            className="line-clamp-2 break-words text-sm font-semibold leading-[17px] text-text-primary"
            title={n.label}
          >
            {n.label}
          </span>
          <span
            className={cn(
              "truncate text-xs leading-[1.3]",
              problem ? "text-tone-danger-fg" : "text-text-muted",
            )}
          >
            {sub}
          </span>
        </div>
      </foreignObject>
      {on ? (
        <>
          {[
            [x - 3, y - 3],
            [x + bw - 3, y - 3],
            [x - 3, y + BLOCK_H - 3],
            [x + bw - 3, y + BLOCK_H - 3],
          ].map(([cx, cy]) => (
            <rect
              key={`${cx}-${cy}`}
              x={cx}
              y={cy}
              width={6}
              height={6}
              rx={1}
              className="fill-primary"
            />
          ))}
        </>
      ) : null}
    </g>
  );
}
