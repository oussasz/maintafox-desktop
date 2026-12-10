/**
 * Column widths a user has dragged in a list table, kept per table on this computer (the same
 * pattern as `ResizableSplit`). Only the columns the user touched have an entry; every other column
 * keeps its default width, so a table with nothing stored looks exactly as it always did.
 */
import { useCallback, useEffect, useState } from "react";

const STORAGE_PREFIX = "maintafox:cols:";

/** Narrowest a column may be dragged (px): wide enough for a short code and the sort arrow. */
export const MIN_COLUMN_WIDTH = 64;
/** Widest a column may be dragged (px). */
export const MAX_COLUMN_WIDTH = 960;

export type ColumnWidths = Record<string, number>;

export function clampColumnWidth(px: number, min: number = MIN_COLUMN_WIDTH): number {
  return Math.round(Math.min(Math.max(px, min), MAX_COLUMN_WIDTH));
}

function read(key: string): ColumnWidths {
  try {
    const raw = window.localStorage.getItem(STORAGE_PREFIX + key);
    if (raw == null) return {};
    const parsed: unknown = JSON.parse(raw);
    if (parsed == null || typeof parsed !== "object") return {};
    const out: ColumnWidths = {};
    for (const [id, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value === "number" && Number.isFinite(value) && value > 0) out[id] = value;
    }
    return out;
  } catch {
    return {};
  }
}

function write(key: string, widths: ColumnWidths) {
  try {
    if (Object.keys(widths).length === 0) window.localStorage.removeItem(STORAGE_PREFIX + key);
    else window.localStorage.setItem(STORAGE_PREFIX + key, JSON.stringify(widths));
  } catch {
    // Storage unavailable (private mode, quota): the widths simply are not kept.
  }
}

export function useColumnWidths(storageKey: string, enabled: boolean) {
  const [widths, setWidths] = useState<ColumnWidths>(() => (enabled ? read(storageKey) : {}));

  // A table that reuses the component for another key reads that key's widths.
  useEffect(() => {
    setWidths(enabled ? read(storageKey) : {});
  }, [storageKey, enabled]);

  /** Sets one column's width; `persist: false` while the pointer is still dragging. */
  const setWidth = useCallback(
    (id: string, px: number, persist = true) => {
      setWidths((prev) => {
        const next = { ...prev, [id]: px };
        if (persist) write(storageKey, next);
        return next;
      });
    },
    [storageKey],
  );

  /** Writes what is on screen (the end of a drag). */
  const commit = useCallback(() => {
    setWidths((prev) => {
      write(storageKey, prev);
      return prev;
    });
  }, [storageKey]);

  /** Back to the default width of one column. */
  const reset = useCallback(
    (id: string) => {
      setWidths((prev) => {
        if (!(id in prev)) return prev;
        const rest = { ...prev };
        delete rest[id];
        write(storageKey, rest);
        return rest;
      });
    },
    [storageKey],
  );

  return { widths, setWidth, commit, reset };
}
