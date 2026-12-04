import { clsx, type ClassValue } from "clsx";
import { extendTailwindMerge } from "tailwind-merge";

/**
 * Teaches tailwind-merge the design scale (Fibonacci spacing, radius tokens, type sizes), so a
 * caller's `h-f21` or `rounded-tile` replaces the primitive's default instead of piling up.
 */
const twMerge = extendTailwindMerge({
  extend: {
    theme: {
      spacing: ["f3", "f5", "f8", "f13", "f21", "f34", "f55"],
      borderRadius: ["card", "frame", "tile", "control", "chip"],
    },
    classGroups: {
      "font-size": [{ text: ["2xs", "title", "figure"] }],
      shadow: [{ shadow: ["card", "panel", "focus", "soft", "floating"] }],
    },
  },
});

export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}
