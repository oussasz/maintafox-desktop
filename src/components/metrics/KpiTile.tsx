/**
 * KpiTile — one headline figure with its label, unit and optional drill-down.
 *
 * Grey-scale by default (ISA-101 spirit): colour only signals an exception, through `tone`.
 * When `onOpen` is given the whole tile is a button that opens the filtered list behind the
 * figure, so every number on a dashboard leads somewhere.
 */
import type { LucideIcon } from "lucide-react";
import { ChevronRight, Info } from "lucide-react";
import { useTranslation } from "react-i18next";

import { KeepGreekCase } from "@/components/metrics/KeepGreekCase";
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
  onOpen?: () => void;
  /** How the figure is calculated, shown on an "i" mark next to the label (hover or reader). */
  formula?: string;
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
  onOpen,
  formula,
  className,
}: KpiTileProps) {
  const { t } = useTranslation("common");
  const name = fullLabel ?? label;
  const body = (
    <>
      <div className="flex items-center justify-between gap-2">
        {/* One line in every tile of a row, so the figures and their sub-lines line up; the full
            label stays in the tooltip and for screen readers. Greek symbols keep their case. */}
        <span className="flex min-w-0 items-center gap-1 text-xs font-medium uppercase tracking-wide text-text-muted">
          <span
            className="min-w-0 truncate"
            title={name}
            {...(fullLabel ? { "aria-hidden": true } : {})}
          >
            <KeepGreekCase text={label} />
          </span>
          {fullLabel ? <span className="sr-only">{fullLabel}</span> : null}
          {formula ? (
            <span title={formula} className="inline-flex shrink-0 normal-case">
              <Info className="h-3.5 w-3.5" aria-hidden />
              <span className="sr-only">{formula}</span>
            </span>
          ) : null}
        </span>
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
      {hint || onOpen ? (
        <div className="mt-1.5 flex items-center justify-between gap-2 text-xs text-text-muted">
          <span className="line-clamp-2 min-w-0" title={hint}>
            {hint}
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
    return (
      <button
        type="button"
        onClick={onOpen}
        title={t("ds.kpi.open")}
        aria-label={`${name}: ${value}${unit ? ` ${unit}` : ""}. ${t("ds.kpi.open")}`}
        className={cn(
          frame,
          "min-h-f34 w-full transition-colors hover:border-primary/40 hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        )}
      >
        {body}
      </button>
    );
  }
  return <div className={frame}>{body}</div>;
}
