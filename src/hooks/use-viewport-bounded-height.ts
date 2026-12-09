/**
 * Height a table may take so that its own scroll bar stays inside the visible area: the room left
 * between the table's top and the bottom of the scrolling area it sits in, less `reserve` for what
 * follows it (pager, page padding). The measure is taken in content coordinates, so it does not
 * depend on how far the page is scrolled, and it is redone when the window, the scrolling area or
 * the element itself changes size.
 */
import { type RefObject, useCallback, useLayoutEffect, useRef, useState } from "react";

function scrollParent(el: HTMLElement): HTMLElement | null {
  let node: HTMLElement | null = el.parentElement;
  while (node != null) {
    const { overflowY } = getComputedStyle(node);
    if (overflowY === "auto" || overflowY === "scroll") return node;
    node = node.parentElement;
  }
  return null;
}

export function useViewportBoundedHeight<T extends HTMLElement>(
  reserve = 88,
  min = 240,
  enabled = true,
): { ref: RefObject<T>; maxHeight: number | undefined } {
  const ref = useRef<T>(null);
  const [maxHeight, setMaxHeight] = useState<number | undefined>(undefined);

  const measure = useCallback(() => {
    const el = ref.current;
    if (!enabled || el == null) return;
    const rect = el.getBoundingClientRect();
    const parent = scrollParent(el);
    let room: number;
    if (parent != null) {
      const parentRect = parent.getBoundingClientRect();
      room = parent.clientHeight - (rect.top - parentRect.top + parent.scrollTop);
    } else {
      room = window.innerHeight - (rect.top + window.scrollY);
    }
    const next = Math.max(min, Math.floor(room - reserve));
    setMaxHeight((prev) => (prev === next ? prev : next));
  }, [enabled, min, reserve]);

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
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    const parent = scrollParent(el);
    if (parent != null) ro.observe(parent);
    return () => {
      window.removeEventListener("resize", measure);
      ro.disconnect();
    };
  }, [enabled, measure]);

  return { ref, maxHeight: enabled ? maxHeight : undefined };
}
