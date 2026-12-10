// Dev-only watcher for missing translations. The app draws `[ns.key]` for a key it cannot resolve
// (`parseMissingKeyHandler` in `src/i18n/config.ts`); this reports every such key that actually
// reaches the screen: one console warning per key, and a small overlay counter listing them.
// Started from `main.tsx` behind `import.meta.env.DEV` — never part of a production build.
import { useSyncExternalStore } from "react";
import ReactDOM from "react-dom/client";

import { findKeysInText } from "@/i18n/visible-keys";

/** Marks the overlay's own DOM, so the keys it lists are not scanned again. */
export const OVERLAY_ATTR = "data-missing-key-overlay";

const seen = new Set<string>();
let snapshot: readonly string[] = [];
const listeners = new Set<() => void>();

function report(key: string): void {
  if (seen.has(key)) return;
  seen.add(key);
  snapshot = [...seen];
  console.warn(`[i18n] missing translation rendered: ${key}`);
  for (const l of listeners) l();
}

/** Scan the text nodes under `root` (outside the overlay) and report every new `[ns.key]`. */
export function scanForMissingKeys(root: Node = document.body): void {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: (n) =>
      n.parentElement?.closest(`${"script,style"},[${OVERLAY_ATTR}]`)
        ? NodeFilter.FILTER_REJECT
        : NodeFilter.FILTER_ACCEPT,
  });
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    for (const key of findKeysInText(n.nodeValue ?? "")) report(key);
  }
}

/** Keys reported so far (a stable array between reports). */
export function reportedMissingKeys(): readonly string[] {
  return snapshot;
}

/** Forget what was reported (tests, or "clear" in the overlay). */
export function resetMissingKeys(): void {
  seen.clear();
  snapshot = [];
  for (const l of listeners) l();
}

/** Watch `root` for rendered missing keys; returns a function that stops watching. */
export function startMissingKeyWatcher(root: HTMLElement = document.body): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const schedule = () => {
    if (timer !== undefined) return;
    timer = setTimeout(() => {
      timer = undefined;
      scanForMissingKeys(root);
    }, 150);
  };
  const observer = new MutationObserver(schedule);
  observer.observe(root, { childList: true, characterData: true, subtree: true });
  scanForMissingKeys(root);
  return () => {
    observer.disconnect();
    if (timer !== undefined) clearTimeout(timer);
  };
}

function subscribe(l: () => void): () => void {
  listeners.add(l);
  return () => listeners.delete(l);
}

/** Counter pinned to the screen corner while at least one missing key was rendered. */
export function MissingKeyOverlay() {
  const keys = useSyncExternalStore(subscribe, reportedMissingKeys, reportedMissingKeys);
  if (keys.length === 0) return null;
  return (
    <details
      {...{ [OVERLAY_ATTR]: "" }}
      data-testid="missing-key-overlay"
      className="fixed bottom-2 left-2 z-[300] max-w-[360px] rounded-tile border border-tone-danger-border bg-tone-danger-bg px-2 py-1 text-xs text-tone-danger-fg shadow-lg"
    >
      <summary className="cursor-pointer font-medium">
        {keys.length} missing translation{keys.length > 1 ? "s" : ""}
      </summary>
      <ul className="mt-1 max-h-48 overflow-auto font-mono">
        {keys.map((k) => (
          <li key={k}>{k}</li>
        ))}
      </ul>
      <button type="button" className="mt-1 underline" onClick={resetMissingKeys}>
        clear
      </button>
    </details>
  );
}

/** Dev builds only: start watching and mount the overlay in its own React root. */
export function mountMissingKeyWatcher(): (() => void) | undefined {
  if (!import.meta.env.DEV) return undefined;
  const host = document.createElement("div");
  host.setAttribute(OVERLAY_ATTR, "");
  document.body.appendChild(host);
  const root = ReactDOM.createRoot(host);
  root.render(<MissingKeyOverlay />);
  const stop = startMissingKeyWatcher();
  return () => {
    stop();
    root.unmount();
    host.remove();
  };
}
