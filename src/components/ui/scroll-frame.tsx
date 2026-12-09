/**
 * Horizontal scroll area of a wide table, shared by every screen whose table can be wider than
 * the window (first written for the RAMS studies).
 */
import {
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";

import { findScrollParent, useViewportBoundedHeight } from "@/hooks/use-viewport-bounded-height";
import { cn } from "@/lib/utils";

/** How much of the table must be in view before the pinned sideways track shows (px). */
const TRACK_REVEAL = 120;

/** Width of the fade at a scrolled edge (Fibonacci 55 px). */
const SCROLL_FADE = 55;

/**
 * Horizontal scroll area of a wide table. Where more columns are hidden, the content fades out
 * over the full height (never a hard cut through a header), and a slim track under the table
 * always shows the position; its thumb can be dragged. The area takes keyboard focus so the
 * arrow keys scroll it.
 */
export function ScrollFrame({
  children,
  labelledBy,
  label,
  boundHeight = false,
  fillHeight = false,
  fadeStart = true,
}: {
  children: ReactNode;
  /** Id of the element naming the table, for the focusable scroll region. */
  labelledBy?: string | undefined;
  /** Name of the scroll region when no element names it. */
  label?: string | undefined;
  /**
   * Keep the frame inside the visible area: the rows scroll up and down inside it (the header stays
   * put with `sticky top-0`), so the sideways track under it is always in view.
   */
  boundHeight?: boolean;
  /**
   * With `boundHeight` and a bounded area above the table: the frame takes all of the room instead
   * of its natural height, so the sideways track stays at the bottom of the visible area even for a
   * short list (the way data grids do), never right under the last row.
   */
  fillHeight?: boolean;
  /**
   * Fade the start edge once scrolled. Off when columns are frozen on that edge (a mask would fade
   * them too); the end edge keeps its fade as the cue that more columns are hidden.
   */
  fadeStart?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useViewportBoundedHeight(ref, boundHeight, undefined, fillHeight);
  const [view, setView] = useState({ start: false, end: false, size: 1, pos: 0 });
  const measure = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    const left = Math.abs(el.scrollLeft);
    const hidden = el.scrollWidth - el.clientWidth;
    const next = {
      start: left > 1,
      end: hidden - left > 1,
      size: el.scrollWidth > 0 ? el.clientWidth / el.scrollWidth : 1,
      pos: el.scrollWidth > 0 ? left / el.scrollWidth : 0,
    };
    setView((v) =>
      v.start === next.start &&
      v.end === next.end &&
      Math.abs(v.size - next.size) < 0.001 &&
      Math.abs(v.pos - next.pos) < 0.001
        ? v
        : next,
    );
  }, []);
  useEffect(() => {
    const el = ref.current;
    measure();
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    if (el.firstElementChild) ro.observe(el.firstElementChild);
    return () => ro.disconnect();
  }, [measure]);

  /**
   * The sideways track is pinned to the bottom of the visible area; it only shows once at least
   * `TRACK_REVEAL` px of the table are in view, so it never floats alone under tiles and filters.
   */
  const [inView, setInView] = useState(true);
  useEffect(() => {
    const el = ref.current;
    if (!boundHeight || !el || typeof IntersectionObserver === "undefined") {
      setInView(true);
      return;
    }
    const io = new IntersectionObserver(
      (entries) => setInView(entries.at(-1)?.isIntersecting ?? true),
      {
        root: findScrollParent(el),
        rootMargin: `0px 0px -${TRACK_REVEAL}px 0px`,
      },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [boundHeight]);

  const overflow = view.size < 0.999;
  const mask = overflow
    ? `linear-gradient(to right, ${fadeStart && view.start ? "transparent" : "#000"} 0, #000 ${
        fadeStart && view.start ? SCROLL_FADE : 0
      }px, #000 calc(100% - ${view.end ? SCROLL_FADE : 0}px), ${view.end ? "transparent" : "#000"} 100%)`
    : undefined;

  /** Drag the thumb: the content moves by the same share of its width. */
  const onThumbDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    const el = ref.current;
    const track = e.currentTarget.parentElement;
    if (!el || !track) return;
    e.preventDefault();
    const startX = e.clientX;
    const startLeft = el.scrollLeft;
    const scale = el.scrollWidth / track.clientWidth;
    const move = (ev: PointerEvent) => {
      el.scrollLeft = startLeft + (ev.clientX - startX) * scale;
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };
  /** Click on the track: centre the view on that point. */
  const onTrackDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    const el = ref.current;
    if (!el || e.target !== e.currentTarget) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const share = (e.clientX - rect.left) / rect.width;
    el.scrollLeft = share * el.scrollWidth - el.clientWidth / 2;
  };

  return (
    <div>
      <div
        ref={ref}
        data-scroll-frame=""
        onScroll={measure}
        role={overflow ? "region" : undefined}
        aria-labelledby={overflow ? labelledBy : undefined}
        aria-label={overflow && !labelledBy ? label : undefined}
        tabIndex={overflow ? 0 : undefined}
        className={cn(
          "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary",
          boundHeight
            ? // Rows scroll up and down here (native bar); only the sideways bar is replaced by the track.
              "overflow-auto [&::-webkit-scrollbar:horizontal]:hidden"
            : "overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden",
        )}
        style={mask ? { maskImage: mask, WebkitMaskImage: mask } : undefined}
      >
        {children}
      </div>
      {overflow ? (
        <div
          className={cn(
            "sticky bottom-0 z-[1] border-t border-surface-border bg-surface-1 px-f8 py-f5",
            !inView && "invisible",
          )}
          aria-hidden
        >
          <div
            className="relative h-f5 cursor-pointer rounded-full bg-surface-3"
            onPointerDown={onTrackDown}
          >
            <div
              className="absolute inset-y-0 cursor-grab rounded-full bg-text-muted active:cursor-grabbing"
              style={{ left: `${view.pos * 100}%`, width: `${view.size * 100}%` }}
              onPointerDown={onThumbDown}
            />
          </div>
        </div>
      ) : null}
    </div>
  );
}
