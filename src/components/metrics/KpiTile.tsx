/**
 * KpiTile — one headline figure with its label, unit and optional drill-down.
 *
 * Grey-scale by default (ISA-101 spirit): colour only signals an exception, through `tone`.
 * When `onOpen` is given the whole tile is a button that opens the filtered list behind the
 * figure, so every number on a dashboard leads somewhere.
 */
import type { LucideIcon } from "lucide-react";
import { ChevronRight } from "lucide-react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { KeepGreekCase } from "@/components/metrics/KeepGreekCase";
import { HelpHint } from "@/components/ui/help-hint";
import { type Tone, mfTone } from "@/design-system/tone";
import { cn } from "@/lib/utils";

export interface KpiTileProps {
  label: string;
  /**
   * The figure's full name when `label` is a short form (e.g. "Forme β" for "Paramètre de forme
   * β"): shown in the tooltip and read by screen readers in place of the short label.
   */
  fullLabel?: string;
  /** Pre-formatted value (use `useFormatters`); "—" when unknown. */
  value: string;
  unit?: string;
  /** One line explaining the figure or its period, e.g. "Last 30 days". */
  hint?: string;
  icon?: LucideIcon;
  /** Exception colour; omit for a normal value. */
  tone?: Tone;
  /**
   * Short verdict on the sub-line, e.g. "+6,8 pts vs période précédente", coloured by its tone
   * (good / bad move). Shares the one sub-line with `hint`, after a "·".
   */
  trend?: { label: string; tone?: Tone | null } | null;
  onOpen?: () => void;
  /** What the tile opens, e.g. "Ouvrir le planning hebdomadaire"; default "Ouvrir". */
  openLabel?: string;
  /**
   * How the figure is calculated: behind a "?" help at the end of the label row (hover, focus or
   * click). Longer definitions go here rather than in `hint`, which stays one short line.
   */
  formula?: string;
  /** More of the figure's definition (scope, exclusions), behind the same "?" after `formula`. */
  help?: ReactNode;
  className?: string;
}

export function KpiTile({
  label,
  fullLabel,
  value,
  unit,
  hint,
  icon: Icon,
  tone,
  trend,
  onOpen,
  openLabel,
  formula,
  help,
  className,
}: KpiTileProps) {
  const { t } = useTranslation("common");
  const name = fullLabel ?? label;
  const open = openLabel ?? t("ds.kpi.open");
  const explained = formula != null || help != null;
  const explanation = (
    <>
      {formula ? <p>{formula}</p> : null}
      {help}
    </>
  );
  const body = (
    <>
      <div className="flex items-center justify-between gap-2">
        {/* A narrow tile wraps the heading on a second line rather than cutting it; past two lines the
            full label stays in the tooltip and for screen readers. Greek symbols keep their case. */}
        <span className="flex min-w-0 items-center gap-1 text-xs font-medium uppercase tracking-wide text-text-muted">
          <span
            className="line-clamp-2 min-w-0 break-words"
            title={name}
            {...(fullLabel ? { "aria-hidden": true } : {})}
          >
            <KeepGreekCase text={label} />
          </span>
          {fullLabel ? <span className="sr-only">{fullLabel}</span> : null}
        </span>
        {/* The help cannot sit inside the tile's button: there it keeps an empty slot and the
            real "?" is laid over it (see below). */}
        {explained ? (
          onOpen ? (
            <span className="ms-auto h-4 w-f21 shrink-0" aria-hidden />
          ) : (
            <HelpHint label={name} className="-my-f3 ms-auto">
              {explanation}
            </HelpHint>
          )
        ) : null}
        {Icon ? (
          <Icon
            className={cn("h-4 w-4 shrink-0", tone ? mfTone[tone].text : "text-text-muted")}
            aria-hidden
          />
        ) : null}
      </div>
      <div className="mt-1.5 flex items-baseline gap-1.5">
        <span
          className={cn(
            "font-mono text-2xl font-semibold tabular-nums leading-none",
            tone ? mfTone[tone].text : "text-text-primary",
          )}
        >
          {value}
        </span>
        {unit ? <span className="text-sm leading-none text-text-muted">{unit}</span> : null}
      </div>
      {hint || trend || onOpen ? (
        <div className="mt-1.5 flex items-center justify-between gap-2 text-xs text-text-muted">
          <span
            className="line-clamp-2 min-w-0"
            title={[hint, trend?.label].filter(Boolean).join(" · ") || undefined}
          >
            {hint}
            {hint && trend ? " · " : null}
            {trend ? (
              <span className={cn("font-medium", trend.tone ? mfTone[trend.tone].text : null)}>
                {trend.label}
              </span>
            ) : null}
          </span>
          {onOpen ? <ChevronRight className="h-3.5 w-3.5 shrink-0" aria-hidden /> : null}
        </div>
      ) : null}
    </>
  );

  const frame = cn(
    "flex h-full flex-col rounded-tile border bg-surface-1 p-3 text-start shadow-sm",
    tone && tone !== "neutral" ? mfTone[tone].panel : "border-surface-border",
    className,
  );

  if (onOpen) {
    const tile = (
      <button
        type="button"
        onClick={onOpen}
        title={open}
        aria-label={[`${name}: ${value}${unit ? ` ${unit}` : ""}`, hint, trend?.label, open]
          .filter(Boolean)
          .join(". ")}
        className={cn(
          frame,
          "min-h-f34 w-full transition-colors hover:border-primary/40 hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        )}
      >
        {body}
      </button>
    );
    if (!explained) return tile;
    return (
      <div className="relative h-full">
        {tile}
        {/* Over the empty slot of the label row: the tile's padding (12) less half of what the
            21 px button overhangs the 16 px label line; then the icon (16) and its gap (8). */}
        <HelpHint label={name} className={cn("absolute top-[10px]", Icon ? "end-[36px]" : "end-3")}>
          {explanation}
        </HelpHint>
      </div>
    );
  }
  return <div className={frame}>{body}</div>;
}
