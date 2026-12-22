/**
 * The view of a workspace canvas, shared by the RBD diagram and the fault tree: zoom, position,
 * fit to the content, wheel and pan, and the zoom bar. The canvas holds the gesture in progress;
 * this holds only where the world is looked at from.
 */
import { Maximize2, Minus, Plus } from "lucide-react";
import {
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";

export const MIN_ZOOM = 0.25;
/** The fit never goes below this zoom. */
export const FIT_FLOOR = 0.5;
export const MAX_ZOOM = 2;
/** A press that moves less than this (screen pixels) is a click. */
export const CLICK_SLOP = 4;

export interface View {
  z: number;
  px: number;
  py: number;
}

export interface ViewBounds {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export interface CanvasView {
  wrap: RefObject<HTMLDivElement>;
  view: View;
  setView: (next: View | ((v: View) => View)) => void;
  fit: () => void;
  zoomTo: (next: number, cx?: number, cy?: number) => void;
  toWorld: (clientX: number, clientY: number) => { x: number; y: number };
  onWheel: (e: React.WheelEvent<HTMLDivElement>) => void;
}

/**
 * `getBounds` is the content to fit; the view fits again when `resetKey` (page) or `fitSignal`
 * changes, and zooms one step per `zoomSignal.n`.
 */
export function useCanvasView(opts: {
  getBounds: () => ViewBounds | null;
  resetKey: string;
  fitSignal: number;
  zoomSignal: { step: number; n: number };
}): CanvasView {
  const { getBounds, resetKey, fitSignal, zoomSignal } = opts;
  const wrap = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<View>({ z: 1, px: 40, py: 40 });

  const fit = useCallback(() => {
    const el = wrap.current;
    if (!el) return;
    const b = getBounds();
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
  }, [getBounds]);

  // Fit when the page changes, when asked, and once the size is known.
  useLayoutEffect(() => {
    fit();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resetKey, fitSignal]);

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

  // A zoom request made before this canvas existed is not replayed when it opens.
  const handledZoom = useRef(zoomSignal.n);
  useEffect(() => {
    if (zoomSignal.n === handledZoom.current) return;
    handledZoom.current = zoomSignal.n;
    zoomTo(view.z * zoomSignal.step);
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

  return { wrap, view, setView, fit, zoomTo, toWorld, onWheel };
}

/** Stops a press on an overlay (bars, buttons) from starting a gesture on the canvas. */
export function stop(e: ReactPointerEvent<HTMLElement>) {
  e.stopPropagation();
}

/**
 * Bottom left of a canvas: the status, with the tool hint above it. Both are solid, so the cards
 * under them never show through, and they stop short of the zoom bar on a narrow canvas.
 */
export function CanvasStatus({ status, hint }: { status: ReactNode; hint?: ReactNode }) {
  const pill =
    "rounded-[17px] border border-surface-border bg-surface-1 px-f13 text-sm shadow-card";
  return (
    <div className="pointer-events-none absolute bottom-f13 left-f21 z-10 flex max-w-[calc(100%-13rem)] flex-col items-start gap-f8">
      {hint ? (
        <div role="status" className={`${pill} pointer-events-auto py-f5 text-tone-attention-fg`}>
          {hint}
        </div>
      ) : null}
      <div
        className={`${pill} pointer-events-auto flex min-h-f34 max-w-full flex-wrap items-center gap-x-f8 text-text-muted empty:hidden`}
        onPointerDown={stop}
      >
        {status}
      </div>
    </div>
  );
}

/** The zoom bar at the bottom right of a canvas. */
export function ZoomBar({ cv }: { cv: Pick<CanvasView, "view" | "zoomTo" | "fit"> }) {
  const { t } = useTranslation("reliability");
  const { view, zoomTo, fit } = cv;
  const btn =
    "inline-flex size-[26px] items-center justify-center rounded-full text-text-secondary hover:bg-surface-2";
  return (
    <div className="absolute bottom-f13 right-f21 z-10" onPointerDown={stop}>
      <div className="inline-flex h-f34 items-center gap-f3 rounded-full border border-surface-border bg-surface-1 p-f3 shadow-card">
        <button
          type="button"
          onClick={() => zoomTo(view.z / 1.25)}
          title={t("rams.workspace.canvas.zoomOut")}
          aria-label={t("rams.workspace.canvas.zoomOut")}
          className={btn}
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
          className={btn}
        >
          <Plus className="size-f13" aria-hidden />
        </button>
        <button
          type="button"
          onClick={fit}
          title={t("rams.workspace.canvas.fit")}
          aria-label={t("rams.workspace.canvas.fit")}
          className={btn}
        >
          <Maximize2 className="size-f13" aria-hidden />
        </button>
      </div>
    </div>
  );
}
