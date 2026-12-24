/**
 * A faint photo behind a navy area. Decoration only: silent for screen readers, no pointer events,
 * gone in forced-colours mode. Without the photo (still loading, or missing) the area is plain navy.
 *
 * The area itself is `PHOTO_AREA` + its navy background. The photo is the same faint grey over the
 * whole area (owner 2026-12-24), so a text is readable wherever it stands.
 */
import { useState } from "react";

import hall from "@/assets/photos/hall.webp";
import { cn } from "@/lib/utils";

const PHOTOS = { hall } as const;
export type AreaPhoto = keyof typeof PHOTOS;

/** Already shown in this window: no second fade when a screen comes back (after a lock, …). */
const shown = new Set<AreaPhoto>();

/** On the area: the photo stays under its content and is cut at its edges. */
export const PHOTO_AREA = "relative isolate overflow-hidden bg-brand-navy text-white";

export interface PhotoBackgroundProps {
  photo: AreaPhoto;
  /** Size and framing, e.g. `object-[50%_62%]`. */
  className?: string;
}

export function PhotoBackground({ photo, className }: PhotoBackgroundProps) {
  // Shown once it is there, in one fade: never a half-drawn photo, never a broken-image mark.
  const [ready, setReady] = useState(() => shown.has(photo));
  return (
    <img
      src={PHOTOS[photo]}
      alt=""
      aria-hidden
      draggable={false}
      decoding="async"
      onLoad={() => {
        shown.add(photo);
        setReady(true);
      }}
      data-testid={`photo-${photo}`}
      className={cn(
        "pointer-events-none absolute inset-0 -z-[1] h-full w-full max-w-none select-none object-cover saturate-[.35]",
        "transition-opacity duration-300 motion-reduce:transition-none forced-colors:hidden",
        ready ? "opacity-[0.18]" : "opacity-0",
        className,
      )}
    />
  );
}
