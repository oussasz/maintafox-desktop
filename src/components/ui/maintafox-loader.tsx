/**
 * The Maintafox loader: the owner's animated logo (the gear turns, the fox tail flicks around it).
 *
 * One component for every wait that is more than a moment:
 *  - `LoadingScreen`  the app starting, a lazy route, the session check (full height, 89 px logo)
 *  - `PageLoader`     the content area of a page while its code or data loads (55 px)
 *  - `BusyPanel`      a long action running in place of its result (calculation, import, export; 34 px)
 * Small inline spinners inside a 34 px control stay `Loader2` icons: a logo does not belong in a button.
 *
 * Theme aware (navy and orange on light, white on dark). Honours prefers-reduced-motion: the
 * engine then draws its first frame and stops, which is the static logo.
 */
import { useEffect, useRef, useState } from "react";

import { mount, type MaintafoxLoaderVariant } from "@/lib/maintafox-loader/engine";
import { cn } from "@/lib/utils";

/** True while the `<html>` element carries the dark class (set by ThemeProvider / theme-init.js). */
function useIsDark(): boolean {
  const [dark, setDark] = useState(() => document.documentElement.classList.contains("dark"));
  useEffect(() => {
    const root = document.documentElement;
    const sync = () => setDark(root.classList.contains("dark"));
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(root, { attributes: true, attributeFilter: ["class"] });
    return () => observer.disconnect();
  }, []);
  return dark;
}

/** Canvas 2D is missing in some test environments: the logo is then simply not drawn. */
let canvasSupported: boolean | null = null;
function hasCanvas(): boolean {
  if (canvasSupported === null) {
    try {
      canvasSupported = document.createElement("canvas").getContext("2d") !== null;
    } catch {
      canvasSupported = false;
    }
  }
  return canvasSupported;
}

export interface MaintafoxLoaderProps {
  /** Logo size in px; use the Fibonacci scale (34 · 55 · 89). */
  size?: number;
  /** Accessible name of the logo; the visible wait message is a separate text. */
  label?: string;
  /** Force a palette; by default the one that reads on the current theme. */
  variant?: MaintafoxLoaderVariant;
  className?: string;
}

export function MaintafoxLoader({
  size = 55,
  label = "Maintafox",
  variant,
  className,
}: MaintafoxLoaderProps) {
  const dark = useIsDark();
  const host = useRef<HTMLDivElement | null>(null);
  const palette: MaintafoxLoaderVariant = variant ?? (dark ? "white" : "color");

  useEffect(() => {
    const el = host.current;
    if (!el || !hasCanvas()) return;
    const handle = mount(el, { variant: palette, label, size });
    return () => handle.destroy();
  }, [palette, label, size]);

  return (
    <div
      ref={host}
      className={cn("shrink-0", className)}
      style={{ width: size, height: size }}
      data-testid="maintafox-loader"
    />
  );
}

interface LoadingScreenProps {
  /** The wait message under the logo. */
  message?: string;
  className?: string;
}

/** A whole window waiting: app start, session check, lazy public page. */
export function LoadingScreen({ message, className }: LoadingScreenProps) {
  return (
    <div
      className={cn(
        "flex h-screen flex-col items-center justify-center gap-f21 bg-surface-0",
        className,
      )}
      role="status"
      aria-live="polite"
      aria-busy="true"
    >
      <MaintafoxLoader size={89} />
      {message ? <p className="text-sm text-text-secondary">{message}</p> : null}
    </div>
  );
}

/** The content area of a page while it loads; appears after 150 ms so a fast load shows nothing. */
export function PageLoader({ message, className }: LoadingScreenProps) {
  return (
    <div
      className={cn(
        "mf-delayed-in flex h-full min-h-[8rem] flex-col items-center justify-center gap-f13",
        className,
      )}
      role="status"
      aria-live="polite"
      aria-busy="true"
    >
      <MaintafoxLoader size={55} />
      {message ? <p className="text-sm text-text-secondary">{message}</p> : null}
    </div>
  );
}

/**
 * A long action running (a calculation, an import, an export): shown in the place where its result
 * will appear, never over the controls, so nothing is hidden or blocked that was not already.
 */
export function BusyPanel({ message, className }: LoadingScreenProps) {
  return (
    <div
      className={cn(
        "mf-delayed-in flex min-h-f55 items-center justify-center gap-f13 rounded-tile border border-surface-border bg-surface-2 px-f21 py-f13",
        className,
      )}
      role="status"
      aria-live="polite"
      aria-busy="true"
    >
      <MaintafoxLoader size={34} />
      {message ? <p className="text-sm text-text-secondary">{message}</p> : null}
    </div>
  );
}
