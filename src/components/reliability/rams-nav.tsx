/**
 * Navigation of the reliability (RAMS) module: one screen per feature, each with a breadcrumb
 * ("Fiabilité › …") and a "Retour" to its parent screen, plus the period / site / class scope the
 * overview screens share through the address (so going back and forth keeps it).
 */
import { ArrowLeft, ChevronRight } from "lucide-react";
import { type ReactNode, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { Link, Navigate, useLocation, useNavigate, useSearchParams } from "react-router-dom";

import {
  RAMS_DEFAULT_MONTHS,
  RAMS_FILTER_LABEL,
  RAMS_PERIOD_MONTHS,
  RAMS_SELECT_CLASS,
  type RamsPeriodMonths,
  dataQualityParams,
  dataQualitySearch,
  periodFromMonths,
} from "@/components/reliability/study/rams-ui";
import { Button } from "@/components/ui/button";
import { mfLayout } from "@/design-system/tokens";
import { cn } from "@/lib/utils";
import type { FilterOption } from "@/services/reliability-study-service";

/** Addresses of the RAMS screens. */
export const RAMS_PATH = {
  home: "/reliability",
  /** Sub-module "Données & indicateurs": indicators, worst equipment, data quality. */
  indicators: "/reliability/data",
  badActors: "/reliability/data/bad-actors",
  dataQuality: "/reliability/data/quality",
  studies: "/reliability/studies",
  newStudy: "/reliability/new",
  study: (id: number) => `/reliability/studies/${id}`,
  /** Sub-module of one analysis method, optionally with a study open in it. */
  module: (method: RamsMethod, studyId?: number) =>
    `/reliability/${method}${studyId != null ? `?study=${studyId}` : ""}`,
} as const;

/** The analysis methods a study is started for, each with the study step it opens on. */
export const RAMS_METHODS = [
  { key: "weibull", step: "life" },
  { key: "fmeca", step: "fmeca" },
  { key: "rcm", step: "rcm" },
  { key: "system", step: "system" },
  { key: "ishikawa", step: "fmeca" },
] as const;
export type RamsMethod = (typeof RAMS_METHODS)[number]["key"];

export function isRamsMethod(v: string | null | undefined): v is RamsMethod {
  return RAMS_METHODS.some((m) => m.key === v);
}

/** Address of the guided new-study flow, optionally for one method and equipment. */
export function newStudyHref(
  opts: { method?: RamsMethod; equipmentId?: number; months?: number } = {},
): string {
  const q = new URLSearchParams();
  if (opts.method) q.set("method", opts.method);
  if (opts.equipmentId != null) q.set("equipment", String(opts.equipmentId));
  if (opts.months != null) q.set("months", String(opts.months));
  const s = q.toString();
  return s ? `${RAMS_PATH.newStudy}?${s}` : RAMS_PATH.newStudy;
}

export interface RamsScope {
  months: RamsPeriodMonths;
  orgNodeId: number | null;
  classId: number | null;
  period: { start: string; end: string };
  filtersActive: boolean;
  setMonths: (m: RamsPeriodMonths) => void;
  setOrgNodeId: (id: number | null) => void;
  setClassId: (id: number | null) => void;
  reset: () => void;
  /** `path` with this scope in its query (the screens of the module keep the same scope). */
  href: (path: string) => string;
}

/** Period, site and class of the overview screens, read from and written to the address. */
export function useRamsScope(): RamsScope {
  const [params, setParams] = useSearchParams();
  const { months, orgNodeId, classId } = dataQualityParams(params);
  const set = (key: string, value: string | null) =>
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (value == null) next.delete(key);
        else next.set(key, value);
        return next;
      },
      { replace: true },
    );
  // Computed once per window: a new period each render would reload the screens in a loop.
  const period = useMemo(() => periodFromMonths(months), [months]);
  return {
    months,
    orgNodeId,
    classId,
    period,
    filtersActive: months !== RAMS_DEFAULT_MONTHS || orgNodeId != null || classId != null,
    setMonths: (m) => set("months", m === RAMS_DEFAULT_MONTHS ? null : String(m)),
    setOrgNodeId: (id) => set("site", id == null ? null : String(id)),
    setClassId: (id) => set("class", id == null ? null : String(id)),
    reset: () =>
      setParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          next.delete("months");
          next.delete("site");
          next.delete("class");
          return next;
        },
        { replace: true },
      ),
    href: (path) => {
      const q = dataQualitySearch(months, orgNodeId, classId);
      if (months === RAMS_DEFAULT_MONTHS) q.delete("months");
      const s = q.toString();
      return s ? `${path}?${s}` : path;
    },
  };
}

/** `?months=…&site=…&class=…` of a scope ("" for the default scope). */
export function scopeSearch(scope: RamsScope): string {
  const path = scope.href("");
  return path.startsWith("?") ? path : "";
}

/** The period / site / class selects of an overview screen. */
export function RamsScopeBar({
  scope,
  orgNodes,
  classes,
  children,
}: {
  scope: RamsScope;
  orgNodes: readonly FilterOption[];
  classes: readonly FilterOption[];
  children?: ReactNode;
}) {
  const { t } = useTranslation("reliability");
  return (
    <div className={mfLayout.moduleFilterBar}>
      <label className="flex items-center gap-2">
        <span className={RAMS_FILTER_LABEL}>{t("rams.fleet.period")}</span>
        <select
          className={RAMS_SELECT_CLASS}
          value={scope.months}
          onChange={(e) => scope.setMonths(Number(e.target.value) as RamsPeriodMonths)}
        >
          {RAMS_PERIOD_MONTHS.map((m) => (
            <option key={m} value={m}>
              {t("rams.fleet.periodMonths", { count: m })}
            </option>
          ))}
        </select>
      </label>
      <label className="flex items-center gap-2">
        <span className={RAMS_FILTER_LABEL}>{t("rams.fleet.site")}</span>
        <select
          className={RAMS_SELECT_CLASS}
          value={scope.orgNodeId ?? ""}
          onChange={(e) => scope.setOrgNodeId(e.target.value ? Number(e.target.value) : null)}
        >
          <option value="">{t("rams.fleet.allSites")}</option>
          {orgNodes.map((n) => (
            <option key={n.id} value={n.id}>
              {`${"  ".repeat(Math.max(0, n.depth))}${n.label}`}
            </option>
          ))}
        </select>
      </label>
      <label className="flex items-center gap-2">
        <span className={RAMS_FILTER_LABEL}>{t("rams.fleet.class")}</span>
        <select
          className={RAMS_SELECT_CLASS}
          value={scope.classId ?? ""}
          onChange={(e) => scope.setClassId(e.target.value ? Number(e.target.value) : null)}
        >
          <option value="">{t("rams.fleet.allClasses")}</option>
          {classes.map((c) => (
            <option key={c.id} value={c.id}>
              {c.label}
            </option>
          ))}
        </select>
      </label>
      {scope.filtersActive ? (
        <Button variant="ghost" className="h-10" onClick={scope.reset}>
          {t("rams.fleet.resetFilters")}
        </Button>
      ) : null}
      {children}
    </div>
  );
}

export interface RamsCrumb {
  label: string;
  to?: string;
}

/**
 * Header of a RAMS screen below the home: "← Retour" to the parent screen, the breadcrumb from
 * "Fiabilité (RAMS)" and the screen title.
 */
export function RamsPageHeader({
  title,
  crumbs = [],
  backTo,
  backLabel,
  trailing,
}: {
  title: ReactNode;
  /** Screens between the RAMS home and this one (the home is always first). */
  crumbs?: RamsCrumb[];
  /** Parent screen "Retour" opens. */
  backTo: string;
  /** Name of the parent screen, read after the arrow ("Fiabilité", "Mes études"…). */
  backLabel: string;
  trailing?: ReactNode;
}) {
  const { t } = useTranslation("reliability");
  const navigate = useNavigate();
  const all: RamsCrumb[] = [{ label: t("rams.title"), to: RAMS_PATH.home }, ...crumbs];
  return (
    <div className="flex min-w-0 items-center gap-3">
      <Button
        variant="outline"
        className="h-11 shrink-0"
        onClick={() => navigate(backTo)}
        aria-label={t("rams.nav.backTo", { screen: backLabel })}
      >
        <ArrowLeft className="h-4 w-4" aria-hidden />
        {backLabel}
      </Button>
      <div className="min-w-0">
        <nav aria-label={t("rams.nav.breadcrumb")}>
          <ol className="flex flex-wrap items-center gap-1 text-xs text-text-muted">
            {all.map((c, i) => (
              <li key={`${c.label}-${i}`} className="flex items-center gap-1">
                {i > 0 ? <ChevronRight className="h-3 w-3" aria-hidden /> : null}
                {c.to ? (
                  <Link className="hover:text-text-primary hover:underline" to={c.to}>
                    {c.label}
                  </Link>
                ) : (
                  <span>{c.label}</span>
                )}
              </li>
            ))}
          </ol>
        </nav>
        <div className="flex min-w-0 items-center gap-2">
          <h1 className={cn(mfLayout.moduleTitle, "truncate")}>{title}</h1>
          {trailing}
        </div>
      </div>
    </div>
  );
}

const DATA_VIEWS = [
  { key: "indicators", path: RAMS_PATH.indicators },
  { key: "badActors", path: RAMS_PATH.badActors },
  { key: "quality", path: RAMS_PATH.dataQuality },
] as const;

/**
 * Toolbar of the "Données & indicateurs" sub-module: its three views, keeping the period, site
 * and class of the address.
 */
export function RamsDataTabs({
  current,
  search,
}: {
  current: (typeof DATA_VIEWS)[number]["key"];
  /** Query of the scope (`?months=…&site=…`) carried to the other views. */
  search: string;
}) {
  const { t } = useTranslation("reliability");
  return (
    <nav
      aria-label={t("rams.modules.data.title")}
      className="flex shrink-0 flex-wrap items-center gap-1 border-b border-surface-border bg-surface-1 px-6 py-2"
    >
      {DATA_VIEWS.map((v) => {
        const on = v.key === current;
        return (
          <Link
            key={v.key}
            to={`${v.path}${search}`}
            aria-current={on ? "page" : undefined}
            className={cn(
              "inline-flex min-h-[40px] items-center rounded-md border px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              on
                ? "border-primary bg-primary-bg font-semibold text-primary"
                : "border-surface-border text-text-secondary hover:text-text-primary",
            )}
          >
            {t(`rams.modules.data.view.${v.key}`)}
          </Link>
        );
      })}
    </nav>
  );
}

/** Redirect of a former RAMS address that keeps its query (period, site, class…). */
export function KeepQueryRedirect({ to }: { to: string }) {
  const { search } = useLocation();
  return <Navigate to={`${to}${search}`} replace />;
}
