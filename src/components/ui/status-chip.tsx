import type { LucideIcon } from "lucide-react";

import { type Tone, mfTone } from "@/design-system/tone";
import { cn } from "@/lib/utils";

export interface StatusChipProps {
  /** Translated label — never a raw status code. */
  label: string;
  tone: Tone;
  /** Replaces the lamp: shown in the tone colour, no background. */
  icon?: LucideIcon;
  /** @deprecated The voyant is always shown; kept so existing callers still compile. */
  dot?: boolean;
  size?: "sm" | "md";
  title?: string;
  className?: string;
}

/** The voyant itself: housing + one bar in the tone colour. Decorative — the label carries the meaning. */
export function Voyant({ tone, className }: { tone: Tone; className?: string }) {
  return <span className={cn("mf-voyant", mfTone[tone].lamp, className)} aria-hidden />;
}

/**
 * The one status/priority indicator of the app: a "voyant" (machine light) — a small housing with
 * one bar in the tone colour — followed by the label in regular weight and the normal text colour.
 * Colour comes from the tone vocabulary (`design-system/tone.ts`), so a given meaning looks the
 * same in every module; the label always stays, colour is never the only signal.
 */
export function StatusChip({
  label,
  tone,
  icon: Icon,
  size = "sm",
  title,
  className,
}: StatusChipProps) {
  return (
    <span
      title={title}
      className={cn(
        "inline-flex h-f21 max-w-full items-center gap-f8 whitespace-nowrap font-normal text-foreground",
        size === "sm" ? "text-xs" : "text-sm",
        className,
      )}
    >
      {Icon ? (
        <Icon className={cn("h-f13 w-f13 shrink-0", mfTone[tone].text)} aria-hidden />
      ) : (
        <Voyant tone={tone} />
      )}
      <span className="truncate">{label}</span>
    </span>
  );
}
