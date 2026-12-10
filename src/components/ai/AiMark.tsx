import { useTranslation } from "react-i18next";

import daliHead from "@/assets/ai/dalil-head-128.png";
import markoHead from "@/assets/ai/marko-head-128.png";
import { cn } from "@/lib/utils";
import type { Persona } from "@/services/ai-service";

/**
 * Maintafox's AI mark (owner decision 2026-12-05): lettermark design 2, in the brand orange.
 * "IA" in French, "AI" in English. Never a sparkle icon.
 */
export function AiMark({
  className,
  title,
}: {
  className?: string | undefined;
  title?: string | undefined;
}) {
  const { i18n } = useTranslation();
  const french = (i18n.resolvedLanguage ?? i18n.language ?? "fr").startsWith("fr");
  return (
    <svg
      viewBox="0 0 34 34"
      fill="none"
      strokeWidth={3}
      strokeLinecap="round"
      strokeLinejoin="round"
      stroke="var(--color-accent)"
      className={cn("h-f21 w-f21 shrink-0", className)}
      role={title ? "img" : undefined}
      aria-hidden={title ? undefined : true}
      aria-label={title}
    >
      {french ? (
        <>
          <path d="M4.5 7L4.5 28" />
          <path d="M12 28L18.5 7L23.5 7L30 28" />
          <path d="M15 21.5L27 21.5" />
        </>
      ) : (
        <>
          <path d="M4 28L10.5 7L15.5 7L22 28" />
          <path d="M7 21.5L19 21.5" />
          <path d="M29.5 7L29.5 28" />
        </>
      )}
    </svg>
  );
}

/** Lucide-compatible wrapper (tabs and menus that take an icon component). */
export function AiMarkIcon({ className }: { className?: string | undefined }) {
  return <AiMark className={className} />;
}

const HEADS: Record<Persona, string> = { dalil: daliHead, marko: markoHead };

/** Dalil's or Marko's head, round. */
export function PersonaHead({ persona, className }: { persona: Persona; className?: string }) {
  return (
    <img
      src={HEADS[persona]}
      alt=""
      aria-hidden
      draggable={false}
      className={cn("h-f34 w-f34 shrink-0 rounded-full", className)}
    />
  );
}
