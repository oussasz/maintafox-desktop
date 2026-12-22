// Android Back inside the field app.
//
// Tauri's own Back handler (its `AppPlugin`) goes back in the web view's history when it can, and
// only otherwise hands Back to the activity, which then moves the app to the background instead
// of closing it (`MainActivity`). Closing would end the signed-in session, which lives in the
// engine's memory (phone walk 2026-12-04: Back on a work order closed the app and the next start
// asked for sign-in again).
//
// So each in-app step that Back should undo (an opened work order, a tab other than "my work
// orders") adds one history entry; Back removes it and runs the step's undo. A step closed from
// the screen itself (its own back button, a tab tap) removes its entry too, so the history always
// holds exactly one entry per open step.

import { useEffect, useRef } from "react";

type Step = { undo: () => void };

const open: Step[] = [];
/** History entries removed by the app itself: their `popstate` is not a Back press. */
let ignoredPops = 0;
/** Entries to remove at the end of this task, in one `history.go(-n)` (calls are not queued). */
let pendingRemovals = 0;
let listening = false;
/** Lock screens shown: Back then undoes nothing. */
let blocked = 0;

function onPopState(): void {
  if (ignoredPops > 0) {
    ignoredPops -= 1;
    return;
  }
  if (blocked > 0) {
    // The step behind the lock screen stays open, and keeps its entry.
    if (open.length > 0) window.history.pushState({ mfBackStep: open.length }, "");
    return;
  }
  open.pop()?.undo();
}

function removeEntriesSoon(): void {
  pendingRemovals += 1;
  if (pendingRemovals > 1) return;
  queueMicrotask(() => {
    const count = pendingRemovals;
    pendingRemovals = 0;
    ignoredPops += 1;
    window.history.go(-count);
  });
}

/**
 * Opens a step that Back undoes. Returns its release: call it when the step closes another way;
 * it does nothing once Back has undone the step.
 */
export function pushBackStep(undo: () => void): () => void {
  if (!listening) {
    window.addEventListener("popstate", onPopState);
    listening = true;
  }
  const step: Step = { undo };
  open.push(step);
  window.history.pushState({ mfBackStep: open.length }, "");
  return () => {
    const index = open.indexOf(step);
    if (index === -1) return;
    open.splice(index, 1);
    removeEntriesSoon();
  };
}

/** While `active`, Android Back runs `onBack` (the latest one given) instead of leaving. */
export function useBackStep(active: boolean, onBack: () => void): void {
  const latest = useRef(onBack);
  useEffect(() => {
    latest.current = onBack;
  });
  useEffect(() => {
    if (!active) return undefined;
    return pushBackStep(() => latest.current());
  }, [active]);
}

/** While mounted, Android Back undoes none of the open steps (they are behind the lock screen). */
export function useBackBlocked(): void {
  useEffect(() => {
    blocked += 1;
    return () => {
      blocked -= 1;
    };
  }, []);
}

/** Tests only: forgets every open step and pending removal. */
export function resetBackStepsForTests(): void {
  open.length = 0;
  ignoredPops = 0;
  pendingRemovals = 0;
  blocked = 0;
}
