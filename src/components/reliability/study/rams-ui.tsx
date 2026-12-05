/**
 * Shared pieces of the reliability (RAMS) module screens: section card, callout, field and the
 * period presets of the fleet view.
 */
import {
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import { HelpHint } from "@/components/ui/help-hint";
import { mfCard, mfInput } from "@/design-system/tokens";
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

/**
 * A section of a RAMS screen: title, optional "?" help after it (the explanation of the section,
 * kept off the screen — owner rule "moins de texte"), actions on the right, then the content.
 * The "?" follows the last word of the title, also when the title wraps; `truncateTitle` keeps a
 * long title (data such as a component and its mode) on one line, whole on hover.
 */
export function RamsCard({
  title,
  help,
  helpLabel,
  actions,
  children,
  className,
  headingId,
  truncateTitle = false,
}: {
  title: ReactNode;
  /** What the section shows and how to read it: behind the "?" after the title. */
  help?: ReactNode;
  /** Names the help when `title` is not plain text. */
  helpLabel?: string;
  actions?: ReactNode;
  children?: ReactNode;
  className?: string;
  headingId?: string;
  /** One line with an ellipsis (the whole title on hover) instead of wrapping. */
  truncateTitle?: boolean;
}) {
  const label = helpLabel ?? (typeof title === "string" ? title : "");
  return (
    <section className={cn(mfCard.panel, "min-w-0", className)} aria-labelledby={headingId}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        {truncateTitle ? (
          <div className="flex min-w-0 items-center gap-f3">
            <h3
              id={headingId}
              className="truncate text-sm font-semibold text-text-primary"
              title={typeof title === "string" ? title : undefined}
            >
              {title}
            </h3>
            {help ? <HelpHint label={label}>{help}</HelpHint> : null}
          </div>
        ) : (
          <div className="min-w-0">
            <h3 id={headingId} className="inline text-sm font-semibold text-text-primary">
              {title}
            </h3>
            {help ? (
              <>
                {" "}
                <HelpHint label={label}>{help}</HelpHint>
              </>
            ) : null}
          </div>
        )}
        {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
      </div>
      {children ? <div className="mt-3">{children}</div> : null}
    </section>
  );
}

/**
 * A verdict or a notice. `children` is shown under the title (errors, what to do next); `help` is
 * an explanation kept behind a "?" after the title, for one-line verdicts.
 */
export function RamsCallout({
  tone,
  title,
  children,
  help,
  action,
}: {
  tone: Tone;
  title: ReactNode;
  children?: ReactNode;
  help?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div
      className={cn(
        "rounded-tile border px-3 py-2.5 text-sm text-text-primary",
        mfTone[tone].panel,
      )}
    >
      <div className="flex items-center gap-f3">
        <p className={cn("font-semibold", mfTone[tone].text)}>{title}</p>
        {help ? (
          <HelpHint label={typeof title === "string" ? title : ""} className="-my-f3">
            {help}
          </HelpHint>
        ) : null}
      </div>
      {children ? <div className="mt-0.5 text-text-secondary">{children}</div> : null}
      {action ? <div className="mt-2 flex flex-wrap gap-2">{action}</div> : null}
    </div>
  );
}

/** Native select of the RAMS screens: the design-system select field, sized to its content. */
export const RAMS_SELECT_CLASS = cn(mfInput.nativeSelect, "w-auto min-w-[10rem]");

export const RAMS_TABLE_FRAME =
  "overflow-clip rounded-tile border border-surface-border bg-surface-1";

/** Width of the fade at a scrolled edge (Fibonacci 55 px). */
const SCROLL_FADE = 55;

/**
 * Horizontal scroll area of a wide table. Where more columns are hidden, the content fades out
 * over the full height (never a hard cut through a header), and a slim track under the table
 * always shows the position; its thumb can be dragged. The area takes keyboard focus so the
 * arrow keys scroll it.
 */
export function RamsScrollFrame({
  children,
  labelledBy,
  label,
}: {
  children: ReactNode;
  /** Id of the element naming the table, for the focusable scroll region. */
  labelledBy?: string;
  /** Name of the scroll region when no element names it. */
  label?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [view, setView] = useState({ start: false, end: false, size: 1, pos: 0 });
  const measure = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    const left = Math.abs(el.scrollLeft);
    const hidden = el.scrollWidth - el.clientWidth;
    const next = {
      start: left > 1,
      end: hidden - left > 1,
      size: el.scrollWidth > 0 ? el.clientWidth / el.scrollWidth : 1,
      pos: el.scrollWidth > 0 ? left / el.scrollWidth : 0,
    };
    setView((v) =>
      v.start === next.start &&
      v.end === next.end &&
      Math.abs(v.size - next.size) < 0.001 &&
      Math.abs(v.pos - next.pos) < 0.001
        ? v
        : next,
    );
  }, []);
  useEffect(() => {
    const el = ref.current;
    measure();
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    if (el.firstElementChild) ro.observe(el.firstElementChild);
    return () => ro.disconnect();
  }, [measure]);

  const overflow = view.size < 0.999;
  const mask = overflow
    ? `linear-gradient(to right, ${view.start ? "transparent" : "#000"} 0, #000 ${
        view.start ? SCROLL_FADE : 0
      }px, #000 calc(100% - ${view.end ? SCROLL_FADE : 0}px), ${view.end ? "transparent" : "#000"} 100%)`
    : undefined;

  /** Drag the thumb: the content moves by the same share of its width. */
  const onThumbDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    const el = ref.current;
    const track = e.currentTarget.parentElement;
    if (!el || !track) return;
    e.preventDefault();
    const startX = e.clientX;
    const startLeft = el.scrollLeft;
    const scale = el.scrollWidth / track.clientWidth;
    const move = (ev: PointerEvent) => {
      el.scrollLeft = startLeft + (ev.clientX - startX) * scale;
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };
  /** Click on the track: centre the view on that point. */
  const onTrackDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    const el = ref.current;
    if (!el || e.target !== e.currentTarget) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const share = (e.clientX - rect.left) / rect.width;
    el.scrollLeft = share * el.scrollWidth - el.clientWidth / 2;
  };

  return (
    <div>
      <div
        ref={ref}
        onScroll={measure}
        role={overflow ? "region" : undefined}
        aria-labelledby={overflow ? labelledBy : undefined}
        aria-label={overflow && !labelledBy ? label : undefined}
        tabIndex={overflow ? 0 : undefined}
        className="overflow-x-auto [scrollbar-width:none] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary [&::-webkit-scrollbar]:hidden"
        style={mask ? { maskImage: mask, WebkitMaskImage: mask } : undefined}
      >
        {children}
      </div>
      {overflow ? (
        <div
          className="sticky bottom-0 z-[1] border-t border-surface-border bg-surface-1 px-f8 py-f5"
          aria-hidden
        >
          <div
            className="relative h-f5 cursor-pointer rounded-full bg-surface-3"
            onPointerDown={onTrackDown}
          >
            <div
              className="absolute inset-y-0 cursor-grab rounded-full bg-text-muted active:cursor-grabbing"
              style={{ left: `${view.pos * 100}%`, width: `${view.size * 100}%` }}
              onPointerDown={onThumbDown}
            />
          </div>
        </div>
      ) : null}
    </div>
  );
}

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
    <Button variant="ghost" className="mt-2" aria-expanded={open} onClick={onToggle}>
      {open ? t("rams.list.showLess") : t("rams.list.showAll", { count: total })}
    </Button>
  );
}
