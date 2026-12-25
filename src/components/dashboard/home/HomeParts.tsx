/**
 * Building blocks of the home role panels (OT/DI design system: white cards on the icy ground,
 * grey figures, colour only for an exception, orange only for what the reader must act on).
 *
 * - `HomePanel`: a role panel — title, period selector, refresh; its own loading, error (with
 *   retry) and content states, so one failing panel never blanks the page.
 * - `HomeSection`: one module inside a panel, with the definitions of its figures behind an
 *   info button and a link to the module.
 * - `HomeFigure`: one figure; opens the list behind it when that list exists.
 * - `HomeRecordList`: the first records behind a figure, each opening the record itself.
 */
import { ChevronRight, Info, type LucideIcon, RefreshCw } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";

import { Button } from "@/components/ui/button";
import { ErrorState, LoadingState } from "@/components/ui/data-state";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { StatusChip } from "@/components/ui/status-chip";
import { type Tone, mfTone } from "@/design-system/tone";
import { cn } from "@/lib/utils";
import { HOME_PERIODS, type HomePeriod } from "@/services/home-service";

export interface PanelLoad<T> {
  data: T | null;
  loading: boolean;
  error: unknown;
  reload: () => void;
}

/**
 * Loads a panel's one backend call; keeps the last figures while reloading. A change of
 * `refreshSignal` (the page's periodic or event refresh) reloads it.
 */
export function usePanelLoad<T>(load: () => Promise<T>, refreshSignal = 0): PanelLoad<T> {
  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const seq = useRef(0);

  const reload = useCallback(() => {
    const mine = ++seq.current;
    setLoading(true);
    setError(null);
    load()
      .then((d) => {
        if (mine === seq.current) setData(d);
      })
      .catch((e: unknown) => {
        if (mine === seq.current) setError(e);
      })
      .finally(() => {
        if (mine === seq.current) setLoading(false);
      });
  }, [load]);

  useEffect(() => {
    reload();
  }, [reload, refreshSignal]);

  return { data, loading, error, reload };
}

export function HomePanel(props: {
  icon: LucideIcon;
  title: string;
  subtitle?: string;
  period?: HomePeriod;
  onPeriodChange?: (p: HomePeriod) => void;
  state: PanelLoad<unknown>;
  children: ReactNode;
  testId?: string;
  /** No card around it: for blocks made of their own cards (the indicators). */
  bare?: boolean;
}) {
  const { t } = useTranslation("dashboard");
  const { icon: Icon, title, subtitle, period, onPeriodChange, state } = props;
  return (
    <section
      className={props.bare ? undefined : "rounded-card bg-surface-1 shadow-soft"}
      aria-labelledby={`${props.testId ?? title}-title`}
      data-testid={props.testId}
    >
      <header
        className={cn(
          "flex flex-wrap items-center gap-f13",
          props.bare ? "px-f5 pb-f13" : "px-f21 pb-f13 pt-f21",
        )}
      >
        <span className="flex h-f34 w-f34 shrink-0 items-center justify-center rounded-control bg-primary/10 text-primary dark:bg-primary/15 dark:text-primary-light">
          <Icon className="size-f21" aria-hidden />
        </span>
        <div className="min-w-0 flex-1">
          <h2
            id={`${props.testId ?? title}-title`}
            className="text-title font-semibold tracking-tight text-text-primary"
          >
            {title}
          </h2>
          {subtitle ? <p className="text-sm text-text-muted">{subtitle}</p> : null}
        </div>
        {period !== undefined && onPeriodChange ? (
          <div role="radiogroup" aria-label={t("home.period.label")} className="flex gap-f5">
            {HOME_PERIODS.map((p) => (
              <Button
                key={p}
                type="button"
                size="sm"
                role="radio"
                aria-checked={period === p}
                variant={period === p ? "default" : "outline"}
                className="h-f34 min-w-f34 rounded-control"
                onClick={() => onPeriodChange(p)}
              >
                {t("home.period.days", { count: p })}
              </Button>
            ))}
          </div>
        ) : null}
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="h-f34 w-f34 text-text-muted"
          onClick={state.reload}
          disabled={state.loading}
          aria-label={t("home.refresh", { title })}
          title={t("home.refresh", { title })}
        >
          <RefreshCw className={cn("h-f13 w-f13", state.loading && "animate-spin")} aria-hidden />
        </Button>
      </header>
      <div className={props.bare ? undefined : "px-f21 pb-f21 pt-f8"}>
        {state.error != null && state.data == null ? (
          <ErrorState error={state.error} onRetry={state.reload} retrying={state.loading} />
        ) : state.data == null ? (
          <LoadingState />
        ) : (
          <>
            {state.error != null ? (
              <ErrorState
                className="mb-f13 py-f13"
                error={state.error}
                title={t("home.staleTitle")}
                onRetry={state.reload}
                retrying={state.loading}
              />
            ) : null}
            {props.children}
          </>
        )}
      </div>
    </section>
  );
}

export interface FigureDefinition {
  label: string;
  text: string;
}

/**
 * Widgets live in half-width cards, so their inner grids follow the CARD's width, never the
 * window's: as many columns as fit, each at least this wide, one column when the card is narrow.
 */
export const HOME_SECTIONS_GRID =
  "grid items-start gap-f21 grid-cols-[repeat(auto-fit,minmax(min(100%,19rem),1fr))]";
export const HOME_FIGURES_GRID =
  "grid gap-f8 grid-cols-[repeat(auto-fit,minmax(min(100%,8rem),1fr))]";

export function HomeSection(props: {
  title: string;
  definitions: FigureDefinition[];
  openLabel?: string;
  openTo?: string;
  children: ReactNode;
  className?: string;
}) {
  const { t } = useTranslation("dashboard");
  const navigate = useNavigate();
  return (
    <div className={cn("min-w-0 space-y-f13", props.className)}>
      <div className="flex flex-wrap items-center gap-x-f8">
        <h3 className="min-w-0 flex-1 basis-40 text-sm font-semibold text-text-primary">
          {props.title}
        </h3>
        <Popover>
          <PopoverTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="h-f34 w-f34 text-text-muted"
              aria-label={t("home.definitionsAria", { title: props.title })}
            >
              <Info className="h-f13 w-f13" aria-hidden />
            </Button>
          </PopoverTrigger>
          <PopoverContent align="end" className="w-80 text-sm">
            <p className="font-medium text-text-primary">{props.title}</p>
            <dl className="mt-f8 space-y-f8 text-xs">
              {props.definitions.map((d) => (
                <div key={d.label}>
                  <dt className="font-medium text-text-secondary">{d.label}</dt>
                  <dd className="text-text-muted">{d.text}</dd>
                </div>
              ))}
            </dl>
          </PopoverContent>
        </Popover>
        {props.openTo && props.openLabel ? (
          <Button
            type="button"
            variant="link"
            className="h-f34 px-f5 text-xs"
            onClick={() => void navigate(props.openTo as string)}
          >
            {props.openLabel}
            <ChevronRight className="ml-f3 h-f13 w-f13" aria-hidden />
          </Button>
        ) : null}
      </div>
      {props.children}
    </div>
  );
}

/** One figure. `tone` only for an exception (overdue > 0 …); `to` opens the list behind it. */
export function HomeFigure(props: {
  label: string;
  value: string;
  hint?: string;
  tone?: Tone | undefined;
  to?: string | undefined;
}) {
  const { t } = useTranslation("common");
  const navigate = useNavigate();
  const { tone } = props;
  const body = (
    <>
      <span className="text-xs font-medium uppercase tracking-wide text-text-muted">
        {props.label}
      </span>
      <span
        className={cn(
          "mt-f5 block font-mono text-figure font-semibold tabular-nums leading-none",
          tone ? mfTone[tone].text : "text-text-primary",
        )}
      >
        {props.value}
      </span>
      {props.hint || props.to ? (
        <span className="mt-f5 flex items-center justify-between gap-f8 text-xs text-text-muted">
          <span className="min-w-0 break-words">{props.hint}</span>
          {props.to ? <ChevronRight className="h-f13 w-f13 shrink-0" aria-hidden /> : null}
        </span>
      ) : null}
    </>
  );
  const frame = cn(
    "flex min-w-0 flex-col rounded-tile border bg-surface-1 p-f13 text-start",
    tone && tone !== "neutral" ? mfTone[tone].panel : "border-surface-border",
  );
  if (props.to) {
    const to = props.to;
    return (
      <button
        type="button"
        onClick={() => void navigate(to)}
        aria-label={`${props.label}: ${props.value}. ${t("ds.kpi.open")}`}
        className={cn(
          frame,
          "w-full transition-colors hover:border-primary/40 hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        )}
      >
        {body}
      </button>
    );
  }
  return <div className={frame}>{body}</div>;
}

export interface RecordRow {
  key: string | number;
  /** Optional 0–1 gauge drawn under the row (e.g. stock on hand against its threshold). */
  progress?: { value: number; tone?: Tone | undefined; label: string } | undefined;
  /**
   * Record number shown before `primary`: always whole and on one line, however narrow the card
   * (the badge and the date then go below it).
   */
  code?: string | undefined;
  primary: string;
  secondary?: string | undefined;
  meta?: string | undefined;
  tone?: Tone | undefined;
  badge?: string | undefined;
  to: string;
  /** A second record the row leads to (e.g. the breakdown order), with its own link. */
  related?: { label: string; ariaLabel: string; to: string } | undefined;
}

/**
 * The first records behind a figure; each row opens the record. With `total`, says how many more
 * there are (never a silent cap).
 */
export function HomeRecordList(props: {
  rows: RecordRow[];
  emptyText: string;
  ariaLabel: string;
  total?: number;
  /** The full list behind the "+N autres" line (a link, not plain text). */
  moreTo?: string;
}) {
  const { t } = useTranslation("dashboard");
  const navigate = useNavigate();
  const more = props.total != null ? props.total - props.rows.length : 0;
  if (props.rows.length === 0) {
    return (
      <p className="rounded-tile border border-dashed border-surface-border px-f13 py-f13 text-center text-xs text-text-muted">
        {props.emptyText}
      </p>
    );
  }
  return (
    <div className="space-y-f5">
      <ul
        className="divide-y divide-surface-border overflow-hidden rounded-tile border border-surface-border"
        aria-label={props.ariaLabel}
      >
        {props.rows.map((r) => (
          <li key={r.key} className="flex items-stretch">
            <button
              type="button"
              onClick={() => void navigate(r.to)}
              className="flex min-h-f34 min-w-0 flex-1 flex-wrap items-center gap-x-f13 gap-y-f5 px-f13 py-f8 text-start text-sm hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            >
              {/* Never narrower than the number (the text around it may break anywhere): what
                  stands beside it goes to a second line when the row is too short for both. */}
              <span className="min-w-min flex-1 basis-32 [overflow-wrap:anywhere]">
                <span className="line-clamp-2 font-medium text-text-primary">
                  {r.code ? (
                    <>
                      <span className="whitespace-nowrap">{r.code}</span>
                      {" — "}
                    </>
                  ) : null}
                  {r.primary}
                </span>
                {r.secondary ? (
                  <span className="line-clamp-2 text-xs text-text-muted">{r.secondary}</span>
                ) : null}
              </span>
              <span className="ms-auto flex flex-wrap items-center justify-end gap-x-f13">
                {r.progress ? <RowGauge {...r.progress} /> : null}
                {r.badge ? (
                  <StatusChip tone={r.tone ?? "neutral"} label={r.badge} className="shrink-0" />
                ) : null}
                {r.meta ? (
                  <span className="shrink-0 whitespace-pre-line text-right text-xs text-text-muted">
                    {r.meta}
                  </span>
                ) : null}
                <ChevronRight className="h-f13 w-f13 shrink-0 text-text-muted" aria-hidden />
              </span>
            </button>
            {r.related ? <RelatedLink {...r.related} /> : null}
          </li>
        ))}
      </ul>
      {more > 0 ? (
        props.moreTo ? (
          <HomeMoreLink count={more} to={props.moreTo} />
        ) : (
          <p className="px-f5 text-xs text-text-muted">{t("home.more", { count: more })}</p>
        )
      ) : null}
    </div>
  );
}

function RelatedLink(props: { label: string; ariaLabel: string; to: string }) {
  const navigate = useNavigate();
  return (
    <button
      type="button"
      onClick={() => void navigate(props.to)}
      aria-label={props.ariaLabel}
      title={props.ariaLabel}
      className="shrink-0 px-f13 text-xs text-text-secondary underline underline-offset-2 hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
    >
      {props.label}
    </button>
  );
}

/** A small horizontal gauge; the label carries the figures for screen readers and on hover. */
function RowGauge(props: { value: number; tone?: Tone | undefined; label: string }) {
  const pct = Math.round(Math.max(0, Math.min(1, props.value)) * 100);
  const tone = props.tone ?? "neutral";
  return (
    <span
      className="hidden h-f5 w-f55 shrink-0 overflow-hidden rounded-full bg-surface-3 sm:block"
      role="img"
      aria-label={props.label}
      title={props.label}
    >
      <span
        className={cn(
          "block h-full rounded-chip",
          tone === "neutral" ? "bg-primary" : mfTone[tone].dot,
        )}
        style={{ width: `${pct}%` }}
      />
    </span>
  );
}

/** "+N autres — voir la liste complète", opening the full list. */
export function HomeMoreLink(props: { count: number; to: string }) {
  const { t } = useTranslation("dashboard");
  const navigate = useNavigate();
  return (
    <button
      type="button"
      className="inline-flex items-center px-f5 text-xs font-medium text-text-secondary underline underline-offset-2"
      onClick={() => void navigate(props.to)}
    >
      {t("home.more", { count: props.count })}
      <ChevronRight className="h-f13 w-f13" aria-hidden />
    </button>
  );
}

/** A plain-language note in place of a figure that cannot be given (never a fake 0). */
export function HomeNote(props: {
  children: ReactNode;
  tone?: Tone;
  /** Where the note's action is done, with the link's wording. */
  link?: { to: string; label: string };
}) {
  const navigate = useNavigate();
  const { link } = props;
  return (
    <p
      className={cn(
        "rounded-tile border px-f13 py-f8 text-xs",
        props.tone ? mfTone[props.tone].chip : "border-surface-border text-text-muted",
      )}
    >
      {props.children}
      {link ? (
        <>
          {" "}
          <button
            type="button"
            className="inline-flex items-center font-medium underline underline-offset-2"
            onClick={() => void navigate(link.to)}
          >
            {link.label}
            <ChevronRight className="h-f13 w-f13" aria-hidden />
          </button>
        </>
      ) : null}
    </p>
  );
}
