/**
 * Shared pieces of the reliability (RAMS) module screens: section card, callout, field and the
 * period presets of the fleet view.
 */
import { type ReactNode, useCallback, useState } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import { mfCard } from "@/design-system/tokens";
import { type Tone, mfTone } from "@/design-system/tone";
import { usePermissions } from "@/hooks/use-permissions";
import { usePermissionText } from "@/lib/permission-labels";
import { cn } from "@/lib/utils";
import type { PermissionName } from "@shared/rbac/permissions.generated";

/**
 * Why a RAMS action is unavailable to the current user: `reasonFor(P.x, P.y)` returns the
 * "Droit requis : <label>" text for the first right the user lacks, `undefined` when all are held.
 * Use it as the `title` of a disabled control; the backend still enforces the right.
 */
export function useRamsRight() {
  const { can } = usePermissions();
  const { t } = useTranslation("reliability");
  const text = usePermissionText();
  const reasonFor = useCallback(
    (...rights: PermissionName[]): string | undefined => {
      const missing = rights.find((r) => !can(r));
      return missing ? t("rams.rights.required", { right: text.label(missing) }) : undefined;
    },
    [can, t, text],
  );
  return { can, reasonFor };
}

/** One visible note for screens whose per-row actions are hidden when the right is missing. */
export function RamsReadOnlyNote({ right }: { right: PermissionName }) {
  const { t } = useTranslation("reliability");
  const text = usePermissionText();
  return (
    <p role="note" className="text-xs text-text-muted">
      {t("rams.rights.readOnly", { right: text.label(right) })}
    </p>
  );
}

export function RamsCard({
  title,
  subtitle,
  actions,
  children,
  className,
  headingId,
}: {
  title: ReactNode;
  subtitle?: ReactNode;
  actions?: ReactNode;
  children?: ReactNode;
  className?: string;
  headingId?: string;
}) {
  return (
    <section className={cn(mfCard.panel, "min-w-0", className)} aria-labelledby={headingId}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 id={headingId} className="text-sm font-semibold text-text-primary">
            {title}
          </h3>
          {subtitle ? <p className="mt-1 text-xs text-text-muted">{subtitle}</p> : null}
        </div>
        {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
      </div>
      {children ? <div className="mt-3">{children}</div> : null}
    </section>
  );
}

export function RamsCallout({
  tone,
  title,
  children,
  action,
}: {
  tone: Tone;
  title: ReactNode;
  children?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div
      className={cn("rounded-md border px-3 py-2.5 text-sm text-text-primary", mfTone[tone].panel)}
    >
      <p className={cn("font-semibold", mfTone[tone].text)}>{title}</p>
      {children ? <div className="mt-0.5 text-text-secondary">{children}</div> : null}
      {action ? <div className="mt-2 flex flex-wrap gap-2">{action}</div> : null}
    </div>
  );
}

export const RAMS_SELECT_CLASS =
  "h-10 min-w-[10rem] rounded-md border border-surface-border bg-surface-0 px-2.5 text-sm text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60";

export const RAMS_TABLE_FRAME =
  "overflow-hidden rounded-md border border-surface-border bg-surface-1";

export const RAMS_FILTER_LABEL = "text-[11px] font-medium uppercase tracking-wide text-text-muted";

/** Period presets of the fleet view, in months back from today. */
/** Round an interval for display and for the decision (hundreds of hours above 1 000 h). */
export function roundInterval(h: number): number {
  if (h >= 1000) return Math.round(h / 100) * 100;
  if (h >= 100) return Math.round(h / 10) * 10;
  return Math.max(1, Math.round(h));
}

export const RAMS_PERIOD_MONTHS = [6, 12, 24, 36] as const;
export type RamsPeriodMonths = (typeof RAMS_PERIOD_MONTHS)[number];
/** Default window of the RAMS screens: 12 rolling months (Advisor decision L2-10 / L2-11). */
export const RAMS_DEFAULT_MONTHS: RamsPeriodMonths = 12;

/** Data-quality worklist of the reliability module. */
export const RAMS_DATA_QUALITY_PATH = "/reliability/data-quality";

/** Query of the quality page carrying a period, site and class (read by `dataQualityParams`). */
export function dataQualitySearch(
  months: number,
  orgNodeId: number | null,
  classId: number | null,
): URLSearchParams {
  const q = new URLSearchParams({ months: String(months) });
  if (orgNodeId != null) q.set("site", String(orgNodeId));
  if (classId != null) q.set("class", String(classId));
  return q;
}

/** Address of the quality list with the same period, site and class as the other RAMS lists. */
export function dataQualityHref(
  months: number,
  orgNodeId: number | null,
  classId: number | null,
): string {
  return `${RAMS_DATA_QUALITY_PATH}?${dataQualitySearch(months, orgNodeId, classId).toString()}`;
}

/** Period, site and class handed to the quality page (see `dataQualityHref`). */
export function dataQualityParams(params: URLSearchParams): {
  months: RamsPeriodMonths;
  orgNodeId: number | null;
  classId: number | null;
} {
  const id = (raw: string | null) => {
    const n = Number(raw ?? "");
    return Number.isInteger(n) && n > 0 ? n : null;
  };
  const m = Number(params.get("months") ?? "");
  return {
    months: (RAMS_PERIOD_MONTHS as readonly number[]).includes(m)
      ? (m as RamsPeriodMonths)
      : RAMS_DEFAULT_MONTHS,
    orgNodeId: id(params.get("site")),
    classId: id(params.get("class")),
  };
}

export function periodFromMonths(
  months: number,
  now: Date = new Date(),
): { start: string; end: string } {
  const start = new Date(now);
  start.setMonth(start.getMonth() - months);
  return { start: start.toISOString(), end: now.toISOString() };
}

/** `YYYY-MM-DD` of an ISO instant (date inputs). */
export function isoDay(iso: string): string {
  return iso.slice(0, 10);
}

/** Start or end of a day typed in a date input, as an ISO instant (UTC). */
export function dayToIso(day: string, end: boolean): string {
  return `${day}T${end ? "23:59:59" : "00:00:00"}Z`;
}

/** Text alternative for a chart: a visually hidden table. */
export function ChartDataTable({
  caption,
  headers,
  rows,
}: {
  caption: string;
  headers: string[];
  rows: (string | number)[][];
}) {
  return (
    <table className="sr-only">
      <caption>{caption}</caption>
      <thead>
        <tr>
          {headers.map((h) => (
            <th key={h} scope="col">
              {h}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((r, i) => (
          <tr key={i}>
            {r.map((c, j) => (
              <td key={j}>{c}</td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** Label of a plant rating level in the interface language. */
export function useScaleLabel(): (
  level: { label_fr: string; label_en: string } | undefined,
) => string {
  const { i18n } = useTranslation("reliability");
  const fr = (i18n.resolvedLanguage ?? i18n.language ?? "fr").toLowerCase().startsWith("fr");
  return (level) => (level ? (fr ? level.label_fr : level.label_en) : "");
}

/**
 * Short lists: the first `limit` items, then "Voir tout (N)" (and "Réduire" once open), so a
 * screen never opens on a wall of rows.
 */
export function useShortList<T>(items: readonly T[], limit: number) {
  const [open, setOpen] = useState(false);
  const shown = open ? items : items.slice(0, limit);
  const toggle =
    items.length > limit ? (
      <ShowAllButton open={open} total={items.length} onToggle={() => setOpen((o) => !o)} />
    ) : null;
  return { shown, toggle };
}

function ShowAllButton({
  open,
  total,
  onToggle,
}: {
  open: boolean;
  total: number;
  onToggle: () => void;
}) {
  const { t } = useTranslation("reliability");
  return (
    <Button variant="ghost" className="mt-2 h-10" aria-expanded={open} onClick={onToggle}>
      {open ? t("rams.list.showLess") : t("rams.list.showAll", { count: total })}
    </Button>
  );
}
