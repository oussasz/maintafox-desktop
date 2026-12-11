import { type RefObject, useEffect } from "react";

import { isBlockingGateActive, setBlockingGateActive } from "@/lib/blocking-gate";

/**
 * Makes a full-screen overlay truly modal while `active` is true: everything else on the page is
 * unreachable by mouse, keyboard and screen readers, focus stays in the overlay, and it goes back
 * to where it was when the overlay closes.
 *
 * The overlay (`rootRef`) MUST be a direct child of `document.body` (render it with
 * `createPortal(..., document.body)`). Every other child of `<body>` then gets `inert` and
 * `aria-hidden="true"`: the app root, and also the portals Radix dialogs, popovers, toasts and
 * drawers place directly under `<body>`. Marking the siblings of the overlay's ancestor chain
 * instead would leave the ancestors themselves (and anything React later inserts next to the
 * overlay) reachable, so the portal is the robust choice. A `MutationObserver` on `<body>` does the
 * same to children added while the overlay is open (a toast host or dialog portal mounting later),
 * except a child that is itself a modal screen (`aria-modal="true"` on the `<body>` child, like the
 * update lock): that one opens on top and takes over.
 *
 * Only the attributes this hook set are removed afterwards: an `inert` or `aria-hidden` another
 * screen put there (the update lock, a Radix dialog) stays. Several holders share a node through
 * a reference count. When the overlay closes while another full-screen modal screen is still on
 * top of the page (a direct `<body>` child with `aria-modal="true"`, e.g. the update lock, which
 * leaves nodes that were already inert to their holder), the release waits until that screen is
 * gone, so closing this overlay never makes the app reachable under the other one.
 *
 * Focus: on open the previously focused element is remembered and focus moves into the overlay
 * (onto the overlay itself, which needs `tabIndex={-1}`, unless something inside already has it).
 * Tab / Shift+Tab cycle among the visible, enabled focusable elements inside the overlay
 * (recomputed on every key press; nothing reaches the app or the window chrome), and focus that
 * lands outside is pulled back in. On close focus returns to the remembered element if it is
 * still in the document. Document-level shortcuts are held off meanwhile (`blocking-gate`).
 */
export function useModalLock(rootRef: RefObject<HTMLElement | null>, active: boolean): void {
  useEffect(() => {
    const root = rootRef.current;
    if (!active || !root) return;

    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const claimed = new Set<HTMLElement>();
    const claimChild = (node: Node) => {
      if (!(node instanceof HTMLElement) || node === root || claimed.has(node)) return;
      if (SKIPPED_TAGS.has(node.tagName)) return;
      claimed.add(node);
      claimNode(node);
    };
    for (const child of Array.from(document.body.children)) claimChild(child);
    const observer = new MutationObserver((records) => {
      for (const record of records) {
        for (const node of Array.from(record.addedNodes)) {
          // A full-screen modal screen opening later (the update lock) goes on top and takes
          // over; anything else (dialog, popover, toast portals) is made inert.
          if (node instanceof HTMLElement && node.getAttribute("aria-modal") === "true") continue;
          claimChild(node);
        }
      }
    });
    observer.observe(document.body, { childList: true });

    const gateWasActive = isBlockingGateActive();
    setBlockingGateActive(true);

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Tab" || !isTop(root)) return;
      e.preventDefault();
      const items = focusableIn(root);
      if (items.length === 0) {
        root.focus();
        return;
      }
      const current = document.activeElement;
      const index = current instanceof HTMLElement ? items.indexOf(current) : -1;
      let next: number;
      if (index === -1) next = e.shiftKey ? items.length - 1 : 0;
      else next = (index + (e.shiftKey ? -1 : 1) + items.length) % items.length;
      items[next]?.focus();
    };
    const onFocusIn = (e: FocusEvent) => {
      if (!isTop(root) || (e.target instanceof Node && root.contains(e.target))) return;
      (focusableIn(root)[0] ?? root).focus();
    };
    openRoots.push(root);
    document.addEventListener("keydown", onKeyDown, true);
    document.addEventListener("focusin", onFocusIn, true);

    if (!root.contains(document.activeElement)) root.focus();

    return () => {
      document.removeEventListener("keydown", onKeyDown, true);
      document.removeEventListener("focusin", onFocusIn, true);
      openRoots.splice(openRoots.indexOf(root), 1);
      observer.disconnect();
      setBlockingGateActive(gateWasActive);
      releaseWhenUncovered(Array.from(claimed), root);
      if (previous?.isConnected && !previous.closest("[inert]")) previous.focus();
    };
  }, [active, rootRef]);
}

/** Open overlays, last opened on top: only the top one traps focus (no tug of war). */
const openRoots: HTMLElement[] = [];

function isTop(root: HTMLElement): boolean {
  return openRoots[openRoots.length - 1] === root;
}

const SKIPPED_TAGS = new Set(["SCRIPT", "STYLE", "TEMPLATE", "LINK", "NOSCRIPT"]);

interface Claim {
  count: number;
  setInert: boolean;
  setHidden: boolean;
}

/** Nodes this hook marked, shared by every holder (reference count). */
const claims = new Map<HTMLElement, Claim>();

function claimNode(el: HTMLElement): void {
  const existing = claims.get(el);
  if (existing) {
    existing.count += 1;
    return;
  }
  const setInert = !el.hasAttribute("inert");
  const setHidden = el.getAttribute("aria-hidden") !== "true";
  if (setInert) el.setAttribute("inert", "");
  if (setHidden) el.setAttribute("aria-hidden", "true");
  claims.set(el, { count: 1, setInert, setHidden });
}

function releaseNode(el: HTMLElement): void {
  const claim = claims.get(el);
  if (!claim) return;
  claim.count -= 1;
  if (claim.count > 0) return;
  claims.delete(el);
  if (claim.setInert) el.removeAttribute("inert");
  if (claim.setHidden) el.removeAttribute("aria-hidden");
}

/** Another full-screen modal screen still covering the page (not this overlay, not inert). */
function otherModalOnTop(root: HTMLElement): boolean {
  return Array.from(document.body.children).some(
    (el) =>
      el !== root &&
      el.getAttribute("aria-modal") === "true" &&
      !el.hasAttribute("inert") &&
      !claims.has(el as HTMLElement),
  );
}

function releaseWhenUncovered(nodes: HTMLElement[], root: HTMLElement): void {
  const release = () => {
    for (const el of nodes) releaseNode(el);
  };
  if (!otherModalOnTop(root)) {
    release();
    return;
  }
  const waiter = new MutationObserver(() => {
    if (otherModalOnTop(root)) return;
    waiter.disconnect();
    release();
  });
  waiter.observe(document.body, { childList: true });
}

const FOCUSABLE = [
  "a[href]",
  "area[href]",
  "button",
  "input:not([type='hidden'])",
  "select",
  "textarea",
  "summary",
  "iframe",
  "[contenteditable='']",
  "[contenteditable='true']",
  "[tabindex]",
].join(",");

/** Visible, enabled elements inside `root` that Tab can reach, in document order. */
function focusableIn(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((el) => {
    if (el.tabIndex < 0) return false;
    if ((el as HTMLButtonElement).disabled) return false;
    if (el.closest("[hidden],[inert],fieldset:disabled")) return false;
    const closedDetails = el.parentElement?.closest("details:not([open])");
    if (closedDetails && !(el.tagName === "SUMMARY" && el.parentElement === closedDetails)) {
      return false;
    }
    for (let node: HTMLElement | null = el; node && node !== root; node = node.parentElement) {
      const style = window.getComputedStyle(node);
      if (style.display === "none" || style.visibility === "hidden") return false;
    }
    return true;
  });
}
