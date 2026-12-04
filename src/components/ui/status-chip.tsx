import type { LucideIcon } from "lucide-react";

import { type Tone, mfTone } from "@/design-system/tone";
import { cn } from "@/lib/utils";

export interface StatusChipProps {
  /** Translated label — never a raw status code. */
  label: string;
  tone: Tone;
  icon?: LucideIcon;
  /** Leading dot instead of an icon (dense tables). */
  dot?: boolean;
  size?: "sm" | "md";
  title?: string;
  className?: string;
}

/**
 * The one status/priority chip of the app. Colour comes from the tone vocabulary
 * (`design-system/tone.ts`), so a given meaning looks the same in every module.
 */
export function StatusChip({
  label,
  tone,
  icon: Icon,
  dot = false,
  size = "sm",
  title,
  className,
}: StatusChipProps) {
  return (
    <span
      title={title}
      className={cn(
        "inline-flex max-w-full items-center gap-f5 whitespace-nowrap rounded-chip border font-medium",
        size === "sm" ? "h-f21 px-f8 text-xs" : "h-f21 px-f8 text-sm",
        mfTone[tone].chip,
        className,
      )}
    >
      {Icon ? <Icon className="h-f13 w-f13 shrink-0" aria-hidden /> : null}
      {!Icon && dot ? (
        <span className={cn("h-f5 w-f5 shrink-0 rounded-full", mfTone[tone].dot)} aria-hidden />
      ) : null}
      <span className="truncate">{label}</span>
    </span>
  );
}
