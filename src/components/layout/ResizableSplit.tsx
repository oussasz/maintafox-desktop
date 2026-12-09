/**
 * The one list | detail split of the app. The line between the two sides can be dragged like in a
 * desktop program: a visible grab line with a column-resize cursor, a minimum width on each side
 * (neither can be squeezed out or cut), the width kept per screen on this computer, a double click
 * (or Enter) back to the default, and the arrow keys on the focused separator.
 *
 * The width is kept as a share of the split, so a smaller window keeps the same proportion. The two
 * sides are the caller's elements, so a drag only re-renders this component, not the table or the
 * form inside them. Motion: nothing animates the width (layout properties are not animated in this
 * app), the highlight of the line is an opacity change that `prefers-reduced-motion` switches off.
 */
import {
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";

import { cn } from "@/lib/utils";
import { useLocaleStore } from "@/stores/locale-store";

const STORAGE_PREFIX = "maintafox:split:";
/** Arrow key step, and the larger step with Shift (Fibonacci 21 / 89 px). */
const KEY_STEP = 21;
const KEY_STEP_LARGE = 89;

export interface ResizableSplitProps {
  /** Names the screen: the width is kept under this key (e.g. "personnel.directory"). */
  storageKey: string;
  /** The first side (the list), at the start edge. */
  start: ReactNode;
  /** The second side (the detail). `null` / `undefined`: the first side takes the full width. */
  end: ReactNode;
  /** Width of the first side by default, as a share of the split (0–1). Default 0.55. */
  defaultShare?: number;
  /** Narrowest the first side may be, in px. Default 320. */
  minStart?: number;
  /** Narrowest the second side may be, in px. Default 300. */
  minEnd?: number;
  /** Class names of the split itself (default: fills the room, never grows past it). */
  className?: string;
  /** Class names of the first / second side. */
  startClassName?: string;
  endClassName?: string;
}

function readShare(key: string): number | null {
  try {
    const raw = window.localStorage.getItem(STORAGE_PREFIX + key);
    if (raw == null) return null;
    const value = Number(raw);
    return Number.isFinite(value) && value > 0 && value < 1 ? value : null;
  } catch {
    return null;
  }
}

function writeShare(key: string, share: number | null) {
  try {
    if (share == null) window.localStorage.removeItem(STORAGE_PREFIX + key);
    else window.localStorage.setItem(STORAGE_PREFIX + key, String(share));
  } catch {
    // Storage unavailable (private mode, quota): the width simply is not kept.
  }
}

export function ResizableSplit({
  storageKey,
  start,
  end,
  defaultShare = 0.55,
  minStart = 320,
  minEnd = 300,
  className,
  startClassName,
  endClassName,
}: ResizableSplitProps) {
  const { t } = useTranslation("common");
  // The desktop app keeps the reading direction in the locale store, not on the document: the split
  // sets it on its own root so the list sits at the right edge in right-to-left languages.
  const rtlLocale = useLocaleStore((s) => s.direction === "rtl");
  const rootRef = useRef<HTMLDivElement>(null);
  const [share, setShare] = useState<number>(() => readShare(storageKey) ?? defaultShare);
  const [width, setWidth] = useState(0);
  const [dragging, setDragging] = useState(false);

  // A screen that reuses the split for another key reads that key's width.
  useEffect(() => {
    setShare(readShare(storageKey) ?? defaultShare);
  }, [storageKey, defaultShare]);

  useEffect(() => {
    const el = rootRef.current;
    if (el == null) return;
    const measure = () => setWidth(el.clientWidth);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // The first side in px, kept inside both minimums (when the split is too narrow for both, the
  // first side wins its minimum and the second is clipped by the split, never the other way).
  const clamp = useCallback(
    (px: number) => {
      if (width <= 0) return px;
      const max = Math.max(minStart, width - minEnd);
      return Math.min(Math.max(px, minStart), max);
    },
    [width, minStart, minEnd],
  );
  const startPx = clamp(share * (width || 0));
  const minShare = width > 0 ? minStart / width : 0;
  const maxShare = width > 0 ? Math.max(minShare, (width - minEnd) / width) : 1;

  const commit = useCallback(
    (px: number) => {
      if (width <= 0) return;
      const next = clamp(px) / width;
      setShare(next);
      writeShare(storageKey, next);
    },
    [clamp, storageKey, width],
  );

  const reset = useCallback(() => {
    setShare(defaultShare);
    writeShare(storageKey, null);
  }, [defaultShare, storageKey]);

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const root = rootRef.current;
    if (root == null) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragging(true);
  };
  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!dragging) return;
    const root = rootRef.current;
    if (root == null) return;
    const rect = root.getBoundingClientRect();
    const rtl = getComputedStyle(root).direction === "rtl";
    const px = rtl ? rect.right - e.clientX : e.clientX - rect.left;
    if (width > 0) setShare(clamp(px) / width);
  };
  const onPointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!dragging) return;
    setDragging(false);
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    if (width > 0) writeShare(storageKey, clamp(share * width) / width);
  };

  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? KEY_STEP_LARGE : KEY_STEP;
    const rtl = rootRef.current != null && getComputedStyle(rootRef.current).direction === "rtl";
    const toward = (dir: 1 | -1) => (rtl ? -dir : dir) * step;
    switch (e.key) {
      case "ArrowLeft":
        e.preventDefault();
        commit(startPx + toward(-1));
        break;
      case "ArrowRight":
        e.preventDefault();
        commit(startPx + toward(1));
        break;
      case "Home":
        e.preventDefault();
        commit(minStart);
        break;
      case "End":
        e.preventDefault();
        commit(width - minEnd);
        break;
      case "Enter":
        e.preventDefault();
        reset();
        break;
      default:
    }
  };

  const hasEnd = end != null && end !== false;
  const label = t("split.resize");

  return (
    <div
      ref={rootRef}
      dir={rtlLocale ? "rtl" : undefined}
      className={cn("flex min-h-0 min-w-0 flex-1 overflow-hidden", className)}
      data-dragging={dragging || undefined}
    >
      <div
        className={cn(
          "flex min-h-0 min-w-0 flex-col",
          hasEnd ? "shrink-0" : "flex-1",
          startClassName,
        )}
        style={hasEnd && width > 0 ? { width: startPx } : hasEnd ? { width: "55%" } : undefined}
      >
        {start}
      </div>
      {hasEnd ? (
        <>
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label={label}
            title={t("split.hint")}
            aria-valuemin={Math.round(minShare * 100)}
            aria-valuemax={Math.round(maxShare * 100)}
            aria-valuenow={Math.round((width > 0 ? startPx / width : share) * 100)}
            tabIndex={0}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={onPointerUp}
            onDoubleClick={reset}
            onKeyDown={onKeyDown}
            className={cn(
              "group relative z-[1] w-3 shrink-0 cursor-col-resize touch-none select-none",
              "focus-visible:outline-none",
            )}
          >
            {/* The visible grab line: a hairline, brighter on hover / drag / focus. */}
            <span
              aria-hidden
              className="pointer-events-none absolute inset-y-0 left-1/2 w-px -translate-x-1/2 bg-surface-border"
            />
            <span
              aria-hidden
              className={cn(
                "pointer-events-none absolute inset-y-0 left-1/2 w-0.5 -translate-x-1/2 rounded-full bg-primary opacity-0",
                "motion-safe:transition-opacity motion-safe:duration-fast",
                "group-hover:opacity-70 group-focus-visible:opacity-100",
                dragging && "opacity-100",
              )}
            />
            {/* A small grip so the line reads as draggable at rest. */}
            <span
              aria-hidden
              className="pointer-events-none absolute left-1/2 top-1/2 h-8 w-1 -translate-x-1/2 -translate-y-1/2 rounded-full bg-surface-border group-hover:bg-text-muted"
            />
          </div>
          <div className={cn("flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden", endClassName)}>
            {end}
          </div>
        </>
      ) : null}
    </div>
  );
}
