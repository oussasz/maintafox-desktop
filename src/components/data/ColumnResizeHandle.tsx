/**
 * The grab line on the end edge of a column header, the same look and behaviour as the line of
 * `ResizableSplit`: a visible hairline that turns bright on hover / drag / focus, a column-resize
 * cursor, a double click (or Enter) back to the default width, and the arrow keys on the focused
 * edge. It sits inside its header cell, which is positioned (sticky), and swallows the click so a
 * drag never sorts the column.
 */
import {
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  useEffect,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";

import { cn } from "@/lib/utils";

import { MAX_COLUMN_WIDTH, clampColumnWidth } from "./use-column-widths";

/** Arrow key step, and the larger step with Shift (Fibonacci 21 / 89 px, like the split). */
const KEY_STEP = 21;
const KEY_STEP_LARGE = 89;

export interface ColumnResizeHandleProps {
  /** Narrowest the column may be, in px. */
  minWidth: number;
  /** The width the user has set, or `null` while the column keeps its default width. */
  width: number | null;
  /** Called with the new width; `persist` is false while the pointer is still dragging. */
  onResize: (px: number, persist: boolean) => void;
  /** Called when a drag ends: the width on screen is kept. */
  onCommit: () => void;
  /** Back to the default width. */
  onReset: () => void;
}

export function ColumnResizeHandle({
  minWidth,
  width,
  onResize,
  onCommit,
  onReset,
}: ColumnResizeHandleProps) {
  const { t } = useTranslation("common");
  const [dragging, setDragging] = useState(false);
  const drag = useRef<{
    startX: number;
    startWidth: number;
    startSized: number | null;
    rtl: boolean;
  } | null>(null);
  const frame = useRef<number | null>(null);

  // A frame still pending when the header goes away must not resize a table that is gone.
  useEffect(
    () => () => {
      if (frame.current != null) cancelAnimationFrame(frame.current);
    },
    [],
  );

  const cell = (el: HTMLElement) => el.parentElement as HTMLElement;

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const th = cell(e.currentTarget);
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = {
      startX: e.clientX,
      startWidth: th.getBoundingClientRect().width,
      startSized: width,
      rtl: getComputedStyle(th).direction === "rtl",
    };
    setDragging(true);
  };
  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (d == null) return;
    const delta = (d.rtl ? -1 : 1) * (e.clientX - d.startX);
    const px = clampColumnWidth(d.startWidth + delta, minWidth);
    // One render per frame, however fast the pointer reports.
    if (frame.current != null) cancelAnimationFrame(frame.current);
    frame.current = requestAnimationFrame(() => {
      frame.current = null;
      onResize(px, false);
    });
  };
  const onPointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (d == null) return;
    drag.current = null;
    if (frame.current != null) {
      cancelAnimationFrame(frame.current);
      frame.current = null;
      const delta = (d.rtl ? -1 : 1) * (e.clientX - d.startX);
      onResize(clampColumnWidth(d.startWidth + delta, minWidth), false);
    }
    setDragging(false);
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    onCommit();
  };

  // The system took the pointer (a gesture, a lost capture): drop the drag, restore the width.
  const onPointerCancel = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (d == null) return;
    drag.current = null;
    if (frame.current != null) {
      cancelAnimationFrame(frame.current);
      frame.current = null;
    }
    setDragging(false);
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    if (d.startSized == null) onReset();
    else onResize(d.startSized, true);
  };

  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const th = cell(e.currentTarget);
    const current = width ?? th.getBoundingClientRect().width;
    const rtl = getComputedStyle(th).direction === "rtl";
    const step = e.shiftKey ? KEY_STEP_LARGE : KEY_STEP;
    const widen = rtl ? "ArrowLeft" : "ArrowRight";
    const narrow = rtl ? "ArrowRight" : "ArrowLeft";
    switch (e.key) {
      case widen:
        e.preventDefault();
        e.stopPropagation();
        onResize(clampColumnWidth(current + step, minWidth), true);
        break;
      case narrow:
        e.preventDefault();
        e.stopPropagation();
        onResize(clampColumnWidth(current - step, minWidth), true);
        break;
      case "Home":
        e.preventDefault();
        e.stopPropagation();
        onResize(minWidth, true);
        break;
      case "Enter":
      case " ":
        e.preventDefault();
        e.stopPropagation();
        onReset();
        break;
      default:
    }
  };

  // The header cell sorts on click: a click on the edge is never a sort.
  const swallow = (e: ReactMouseEvent<HTMLDivElement>) => e.stopPropagation();

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={t("table.resizeColumn")}
      title={t("table.resizeColumnHint")}
      aria-valuemin={minWidth}
      aria-valuemax={MAX_COLUMN_WIDTH}
      {...(width != null ? { "aria-valuenow": Math.round(width) } : {})}
      tabIndex={0}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerCancel}
      onClick={swallow}
      onDoubleClick={(e) => {
        e.stopPropagation();
        onReset();
      }}
      onKeyDown={onKeyDown}
      data-column-resize=""
      className={cn(
        "group/edge absolute inset-y-0 end-0 z-[1] w-2 cursor-col-resize touch-none select-none",
        "focus-visible:outline-none",
      )}
    >
      {/* The visible grab line: a short hairline at rest, a full bright line on hover / drag / focus. */}
      <span
        aria-hidden
        className="pointer-events-none absolute inset-y-2 end-0 w-px bg-surface-border"
      />
      <span
        aria-hidden
        className={cn(
          "pointer-events-none absolute inset-y-0 end-0 w-0.5 rounded-full bg-primary opacity-0",
          "motion-safe:transition-opacity motion-safe:duration-fast",
          "group-hover/edge:opacity-70 group-focus-visible/edge:opacity-100",
          dragging && "opacity-100",
        )}
      />
    </div>
  );
}
