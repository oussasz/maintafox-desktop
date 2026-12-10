/**
 * Keeps a scrolling element (a table frame) inside the visible part of the screen: its maximum
 * height is the room left between its top and the bottom of the area that scrolls the page, less
 * what the layout puts under it (the pager, the padding, the sideways track). The rows then scroll
 * inside it and the header stays put, so the sideways scroll bar is always in view.
 *
 * With `fill` (and a real bounded scroll area above it) the element takes that whole height instead
 * of only its natural height up to it.
 *
 * Two safeguards against a second scroll bar:
 * - A scrolling ancestor whose own height follows its content (a wrapper that is not itself bounded)
 *   is skipped: it would only measure the table against itself. The first ancestor that keeps its
 *   height when the element is shrunk is the real limit.
 * - When less than `min` px is left (the table sits below the fold of a page that scrolls anyway)
 *   it keeps its natural height and the page scrolls to it.
 *
 * The limit is written straight onto the element (`style.maxHeight`) in a layout effect, so there is
 * no extra render and no flash of the unbounded table. It is redone after every render, when the
 * window resizes, and when the element, its ancestors or the blocks above it change size.
 */
import { type RefObject, useCallback, useLayoutEffect } from "react";

/** Floor of a bounded frame: the header and about six compact rows. */
export const MIN_FRAME_HEIGHT = 280;

export function isScroller(el: HTMLElement): boolean {
  const { overflowY } = getComputedStyle(el);
  return overflowY === "auto" || overflowY === "scroll";
}

/** The nearest ancestor that scrolls vertically, or null when the page itself does. */
export function findScrollParent(el: HTMLElement): HTMLElement | null {
  for (let node = el.parentElement; node != null; node = node.parentElement) {
    if (isScroller(node)) return node;
  }
  return null;
}

/** A computed length as a number; `auto`, `normal` and empty values count as 0. */
function px(value: string): number {
  const n = parseFloat(value);
  return Number.isFinite(n) ? n : 0;
}

/**
 * What the layout puts under `el` before the end of `stop`: the siblings that follow it (and their
 * margins) at every level, plus the bottom padding and border of its ancestors.
 */
function spaceBelow(el: HTMLElement, stop: HTMLElement | null): number {
  let below = 0;
  let node: HTMLElement | null = el;
  while (node != null && node !== stop) {
    for (let s = node.nextElementSibling; s != null; s = s.nextElementSibling) {
      const cs = getComputedStyle(s);
      if (cs.position === "absolute" || cs.position === "fixed" || cs.display === "none") continue;
      below += s.getBoundingClientRect().height + px(cs.marginTop) + px(cs.marginBottom);
    }
    below += px(getComputedStyle(node).marginBottom);
    node = node.parentElement;
    if (node != null) {
      const cs = getComputedStyle(node);
      below += px(cs.paddingBottom) + px(cs.borderBottomWidth);
    }
  }
  return below;
}

type ScrollSnapshot = { node: HTMLElement; top: number; left: number }[];

/** Scroll positions of `el` and of every ancestor that has been scrolled. */
function scrollPositions(el: HTMLElement): ScrollSnapshot {
  const out: ScrollSnapshot = [];
  for (let node: HTMLElement | null = el; node != null; node = node.parentElement) {
    if (node.scrollTop !== 0 || node.scrollLeft !== 0) {
      out.push({ node, top: node.scrollTop, left: node.scrollLeft });
    }
  }
  return out;
}

function restoreScroll(saved: ScrollSnapshot): void {
  for (const { node, top, left } of saved) {
    if (node.scrollTop !== top) node.scrollTop = top;
    if (node.scrollLeft !== left) node.scrollLeft = left;
  }
}

/** The area whose height really limits `el`: not one that merely grows with the content. */
function limitingScroller(el: HTMLElement): HTMLElement | null {
  let node: HTMLElement | null = el.parentElement;
  while (node != null) {
    if (isScroller(node)) {
      const before = node.clientHeight;
      const saved = el.style.maxHeight;
      el.style.maxHeight = "1px";
      const after = node.clientHeight;
      el.style.maxHeight = saved;
      if (after >= before - 1) return node; // keeps its height: it is the limit
    }
    node = node.parentElement;
  }
  return null;
}

export function useViewportBoundedHeight<T extends HTMLElement>(
  ref: RefObject<T>,
  enabled = true,
  min = MIN_FRAME_HEIGHT,
  fill = false,
): void {
  const measure = useCallback(() => {
    const el = ref.current;
    if (el == null) return;
    if (!enabled) {
      el.style.maxHeight = "";
      el.style.height = "";
      return;
    }
    // Probing shrinks content for a moment: the browser may clamp scroll positions then, so the
    // positions of the element and of every scrolled ancestor are put back afterwards.
    const saved = scrollPositions(el);
    const limit = limitingScroller(el);
    const rect = el.getBoundingClientRect();
    let room: number;
    if (limit != null) {
      room = limit.clientHeight - (rect.top - limit.getBoundingClientRect().top + limit.scrollTop);
    } else {
      room = window.innerHeight - (rect.top + window.scrollY);
    }
    const free = Math.floor(room - spaceBelow(el, limit));
    // Less than `min` is left (tiles and filters fill the screen): the frame keeps a floor of about
    // six rows, and the page scrolls to it. Never a frame with no rows.
    const next = `${Math.max(free, min)}px`;
    if (fill && limit != null) {
      // A real bounded area: the frame fills it, so the sideways bar under the rows sits at the
      // bottom of the visible area even when the list is short (like a data grid).
      if (el.style.height !== next) el.style.height = next;
      if (el.style.maxHeight !== "") el.style.maxHeight = "";
    } else {
      if (el.style.maxHeight !== next) el.style.maxHeight = next;
      if (el.style.height !== "") el.style.height = "";
    }
    restoreScroll(saved);
  }, [ref, enabled, min, fill]);

  // After every render: what sits above the table can change height (tiles, filters, banners).
  useLayoutEffect(() => {
    measure();
  });

  useLayoutEffect(() => {
    const el = ref.current;
    if (!enabled || el == null) return;
    window.addEventListener("resize", measure);
    if (typeof ResizeObserver === "undefined") {
      return () => window.removeEventListener("resize", measure);
    }
    // Measured on the next frame: changing the element's size inside the observer callback would
    // report "ResizeObserver loop" and could re-trigger itself.
    let frame = 0;
    const ro = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    });
    // The element, its ancestors, and the blocks before each of them: whatever sits above the table
    // (tiles, filters, a banner that loads late) moves it.
    for (
      let node: HTMLElement | null = el;
      node != null && node !== document.body;
      node = node.parentElement
    ) {
      ro.observe(node);
      for (let s = node.previousElementSibling; s != null; s = s.previousElementSibling)
        ro.observe(s);
    }
    return () => {
      window.removeEventListener("resize", measure);
      cancelAnimationFrame(frame);
      ro.disconnect();
    };
  }, [ref, enabled, measure]);
}
