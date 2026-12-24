import {
  AlertCircle,
  AlertTriangle,
  Check,
  Circle,
  Info,
  Loader,
  type LucideIcon,
  XCircle,
} from "lucide-react";
import type { ReactNode } from "react";

import { CYCLE_SEGMENTS, type CycleFlowId, cyclePosition } from "@/design-system/cycle";
import { type Tone, mfTone } from "@/design-system/tone";
import { cn } from "@/lib/utils";

/**
 * The five ways a state reads on screen — each fits what the state MEANS, so no single mark is
 * repeated down a whole screen:
 *
 * - `equipment` — the voyant (machine light): operational state of a piece of equipment only.
 * - `cycle`     — cycle progress: 5 segments filled up to the record's place in its lifecycle
 *                 (work order, request, permit, purchase order, inspection round …). Pass `flow` + `code`.
 * - `level`     — rising level bars: priority, criticality, severity. Pass `level` (1–3).
 * - `flag`      — an icon that matches the meaning + the label: markers (installed, recommended,
 *                 expired, to review, internal …). The default.
 * - `plain`     — the label alone; muted when the state is "off" (inactive).
 *
 * In every kind the label stays (regular weight, normal text colour, no background): colour is
 * never the only signal.
 */
export type StatusKind = "equipment" | "cycle" | "level" | "flag" | "plain";

export interface StatusChipProps {
  /** Translated label — never a raw status code. */
  label: ReactNode;
  /** Colour meaning (voyant, flag icon). Cycle and level marks colour themselves. */
  tone?: Tone | undefined;
  kind?: StatusKind | undefined;
  /** Flag: the icon of the meaning (check, star, clock, alert …). Default: the tone's own icon. */
  icon?: LucideIcon | undefined;
  /** Cycle: which module's lifecycle, and the record's status code in it. */
  flow?: CycleFlowId | undefined;
  code?: string | null | undefined;
  /** Level: 1 (low) … 3 (top). */
  level?: 1 | 2 | 3 | undefined;
  /** Plain: show the label muted (inactive, off). */
  muted?: boolean | undefined;
  size?: "sm" | "md";
  title?: string | undefined;
  className?: string | undefined;
}

/** Icon of a flag when the call site does not pick a more specific one. */
export const TONE_ICON: Record<Tone, LucideIcon> = {
  neutral: Circle,
  info: Info,
  progress: Loader,
  attention: AlertCircle,
  warning: AlertTriangle,
  success: Check,
  danger: XCircle,
};

/** The voyant itself: housing + one bar in the tone colour. Decorative — the label carries the meaning. */
export function Voyant({ tone, className }: { tone: Tone; className?: string }) {
  return <span className={cn("mf-voyant", mfTone[tone].lamp, className)} aria-hidden />;
}

const CYCLE_MARK = {
  progress: "[--mark:var(--lamp-info)]",
  done: "[--mark:var(--lamp-success)]",
  held: "[--mark:var(--lamp-warning)]",
  blocked: "[--mark:var(--lamp-danger)]",
  retired: "[--mark:var(--lamp-neutral)]",
} as const;

/** Cycle progress mark: `filled` of 5 segments. Decorative — the label carries the meaning. */
export function CycleMark({
  filled,
  state,
  className,
}: {
  filled: number;
  state: keyof typeof CYCLE_MARK;
  className?: string;
}) {
  return (
    <span className={cn("mf-cycle", CYCLE_MARK[state], className)} aria-hidden>
      {Array.from({ length: CYCLE_SEGMENTS }, (_, i) => (
        <i key={i} {...(i < filled ? { "data-on": "" } : {})} />
      ))}
    </span>
  );
}

const LEVEL_MARK = {
  1: "[--mark:var(--lamp-neutral)]",
  2: "[--mark:var(--lamp-warning)]",
  3: "[--mark:var(--lamp-danger)]",
} as const;

/** Level bars: three rising bars, `level` of them filled (red top, amber middle, grey low). */
export function LevelMark({ level, className }: { level: 1 | 2 | 3; className?: string }) {
  return (
    <span className={cn("mf-level", LEVEL_MARK[level], className)} aria-hidden>
      {[1, 2, 3].map((n) => (
        <i key={n} {...(n <= level ? { "data-on": "" } : {})} />
      ))}
    </span>
  );
}

/**
 * The one status/priority indicator of the app. It picks the mark that fits the state's meaning
 * (see `StatusKind`), followed by the label in regular weight and the normal text colour. Colour
 * comes from the tone vocabulary (`design-system/tone.ts`) so a given meaning looks the same in
 * every module.
 */
export function StatusChip({
  label,
  tone = "neutral",
  kind,
  icon,
  flow,
  code,
  level,
  muted,
  size = "sm",
  title,
  className,
}: StatusChipProps) {
  const position = flow ? cyclePosition(flow, code) : null;

  let mark: ReactNode;
  if (kind === "equipment") {
    mark = <Voyant tone={tone} />;
  } else if (level != null) {
    mark = <LevelMark level={level} />;
  } else if (position) {
    mark = <CycleMark filled={position.filled} state={position.state} />;
  } else if (kind === "plain" || (tone === "neutral" && !icon && !flow)) {
    // A neutral state says nothing by itself: the word alone (an empty circle reads as a radio
    // button left unticked).
    mark = null;
  } else {
    const Icon = icon ?? TONE_ICON[tone];
    mark = <Icon className={cn("h-f13 w-f13 shrink-0", mfTone[tone].text)} aria-hidden />;
  }

  return (
    <span
      title={title}
      className={cn(
        "inline-flex h-f21 max-w-full items-center gap-f8 whitespace-nowrap font-normal",
        muted ? "text-text-muted" : "text-foreground",
        size === "sm" ? "text-xs" : "text-sm",
        className,
      )}
    >
      {mark}
      <span className="min-w-0 truncate">{label}</span>
    </span>
  );
}
