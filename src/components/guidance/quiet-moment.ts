import { isBlockingGateActive } from "@/lib/blocking-gate";

/** Put on the guidance's own windows, so it does not take itself for an interruption. */
export const OWN_WINDOW = "data-mf-guidance";

/** What has priority over any guidance: never covered, never talked over. */
const BUSY =
  '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], [aria-modal="true"], ' +
  "[data-mf-popover-content], " +
  '[data-testid="safety-rule-notices"]';

/** Typed into a field of the page (not a search box) since the last call of `forgetTyping`. */
let typed = false;

function onInput(e: Event): void {
  const el = e.target;
  if (!(el instanceof HTMLElement) || el.closest("[data-dirty-ignore]")) return;
  if (el instanceof HTMLInputElement && el.type === "search") return;
  typed = true;
}

/** Follows what is typed anywhere in the window; returns the stop function. */
export function watchTyping(): () => void {
  document.addEventListener("input", onInput, true);
  return () => document.removeEventListener("input", onInput, true);
}

/** Another page is open: what was typed on the last one was saved, or its loss was accepted. */
export function forgetTyping(): void {
  typed = false;
}

/**
 * Whether something may open by itself now: no safety notice, no blocking screen (forced lock
 * removal, update, lost session), no open window or menu, and nothing typed on this page.
 */
export function isQuietMoment(): boolean {
  if (typed || isBlockingGateActive()) return false;
  if (document.visibilityState === "hidden") return false;
  return document.querySelector(BUSY) === null;
}

/** A safety notice is on the page: nothing covers it, not even what the person asks for. */
export function isSafetyNoticeShown(): boolean {
  return document.querySelector('[data-testid="safety-rule-notices"]') !== null;
}

/** Something with priority appeared while the guidance was open: the guidance leaves. */
export function isInterrupted(): boolean {
  if (isSafetyNoticeShown()) return true;
  const windows = document.querySelectorAll('[role="dialog"], [role="alertdialog"]');
  return [...windows].some((w) => w.closest(`[${OWN_WINDOW}]`) === null);
}
