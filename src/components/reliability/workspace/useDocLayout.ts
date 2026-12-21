/**
 * State of a document's canvas (cards and notes): the layout, the selection and the undo and redo
 * history, kept in memory per study and document in a store of this module. It survives switching
 * tabs and leaving and coming back to the study screen during the session; nothing is written to
 * disk or to the study. The menu bar acts on the document in front through `useDocHistory`, which
 * reads the same store.
 */
import { useCallback, useEffect, useSyncExternalStore } from "react";

import { type GraphLayout, itemIds, removeLayoutItems } from "./graph-layout";

const HISTORY = 100;

interface Entry {
  layout: GraphLayout;
  past: GraphLayout[];
  future: GraphLayout[];
  selection: string[];
  /** Tag of the last edit: an edit with the same tag joins its undo step (typing in a note). */
  tag: string | null;
}

const store = new Map<string, Entry>();
/** Layouts created while rendering, not yet announced to the other readers of the store. */
const unannounced = new Set<string>();
const listeners = new Set<() => void>();

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
};
const emit = () => {
  for (const l of [...listeners]) l();
};
function put(key: string, e: Entry) {
  store.set(key, e);
  emit();
}

/** Key of a document's layout in the store. */
export function docLayoutKey(studyId: number, doc: string): string {
  return `${studyId}:${doc}`;
}

/** Forgets every layout (tests; a session never needs it). */
export function clearDocLayouts() {
  store.clear();
  unannounced.clear();
  emit();
}

const sameIds = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((x, i) => x === b[i]);

function stillThere(selection: readonly string[], layout: GraphLayout): string[] {
  const ids = new Set(itemIds(layout));
  return selection.filter((i) => ids.has(i));
}

function undoKey(key: string) {
  const e = store.get(key);
  const prev = e?.past.at(-1);
  if (!e || !prev) return;
  put(key, {
    layout: prev,
    past: e.past.slice(0, -1),
    future: [e.layout, ...e.future],
    selection: stillThere(e.selection, prev),
    tag: null,
  });
}

function redoKey(key: string) {
  const e = store.get(key);
  const next = e?.future[0];
  if (!e || !next) return;
  put(key, {
    layout: next,
    past: [...e.past, e.layout].slice(-HISTORY),
    future: e.future.slice(1),
    selection: stillThere(e.selection, next),
    tag: null,
  });
}

function removeFrom(key: string, ids: readonly string[]) {
  const e = store.get(key);
  if (!e) return;
  const layout = removeLayoutItems(e.layout, ids);
  if (layout === e.layout) return;
  put(key, {
    layout,
    past: [...e.past, e.layout].slice(-HISTORY),
    future: [],
    selection: stillThere(e.selection, layout),
    tag: null,
  });
}

function selectIn(key: string, ids: readonly string[]) {
  const e = store.get(key);
  if (!e || sameIds(e.selection, ids)) return;
  put(key, { ...e, selection: [...ids], tag: null });
}

export interface DocLayoutState<K extends string> {
  layout: GraphLayout<K>;
  selection: string[];
  select: (ids: string[]) => void;
  /** One undo step per call; calls with the same `tag` in a row share one step. */
  edit: (change: (l: GraphLayout<K>) => GraphLayout<K>, tag?: string) => void;
  removeItems: (ids: string[]) => void;
  undo: () => void;
  redo: () => void;
  canUndo: boolean;
  canRedo: boolean;
  /** Puts the default layout back (one undo step). */
  reset: () => void;
}

/**
 * The layout of a document. `make` gives the default layout; it is called once per key and
 * session, and again by `reset`.
 */
export function useDocLayout<K extends string>(
  key: string,
  make: () => GraphLayout<K>,
): DocLayoutState<K> {
  const entry = useSyncExternalStore(subscribe, () => {
    let e = store.get(key);
    if (!e) {
      // Created while rendering: idempotent, so safe to repeat; announced once mounted.
      e = { layout: make(), past: [], future: [], selection: [], tag: null };
      store.set(key, e);
      unannounced.add(key);
    }
    return e;
  });

  useEffect(() => {
    if (unannounced.delete(key)) emit();
  }, [key]);

  const edit = useCallback(
    (change: (l: GraphLayout<K>) => GraphLayout<K>, tag?: string) => {
      const e = store.get(key);
      if (!e) return;
      const layout = change(e.layout as GraphLayout<K>);
      if (layout === e.layout) return;
      const join = tag != null && tag === e.tag;
      put(key, {
        layout,
        past: join ? e.past : [...e.past, e.layout].slice(-HISTORY),
        future: [],
        selection: stillThere(e.selection, layout),
        tag: tag ?? null,
      });
    },
    [key],
  );
  const select = useCallback((ids: string[]) => selectIn(key, ids), [key]);
  const removeItems = useCallback((ids: string[]) => removeFrom(key, ids), [key]);
  const undo = useCallback(() => undoKey(key), [key]);
  const redo = useCallback(() => redoKey(key), [key]);
  // `make` may be a new function every render: reset reads the latest one through the closure.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const reset = useCallback(() => edit(() => make()), [edit]);

  return {
    layout: entry.layout as GraphLayout<K>,
    selection: entry.selection,
    select,
    edit,
    removeItems,
    undo,
    redo,
    canUndo: entry.past.length > 0,
    canRedo: entry.future.length > 0,
    reset,
  };
}

export interface DocHistory {
  undo: () => void;
  redo: () => void;
  canUndo: boolean;
  canRedo: boolean;
  selectAll: () => void;
  deleteSelection: () => void;
  hasSelection: boolean;
}

/**
 * Undo, redo, select all and delete for the menu bar, on the document whose layout has this key
 * (`null`: no document canvas in front). Does nothing while that canvas has not opened yet.
 */
export function useDocHistory(key: string | null): DocHistory {
  const entry = useSyncExternalStore(subscribe, () => (key == null ? undefined : store.get(key)));
  return {
    undo: () => {
      if (key != null) undoKey(key);
    },
    redo: () => {
      if (key != null) redoKey(key);
    },
    canUndo: (entry?.past.length ?? 0) > 0,
    canRedo: (entry?.future.length ?? 0) > 0,
    selectAll: () => {
      const e = key != null ? store.get(key) : undefined;
      if (key != null && e) selectIn(key, itemIds(e.layout));
    },
    deleteSelection: () => {
      const e = key != null ? store.get(key) : undefined;
      if (key != null && e) removeFrom(key, e.selection);
    },
    hasSelection: (entry?.selection.length ?? 0) > 0,
  };
}
