/**
 * The cards of the life-data canvas and the figures of its "Résultats" tab: what the engine's life
 * analysis shows (six headline figures, the reading of β, the strategy memo and the fit table).
 * Same figures, wording and rules as the step this replaced; the charts are `study/LifeCharts`.
 */
import { ClipboardCheck } from "lucide-react";
import { useTranslation } from "react-i18next";

import { KpiTile } from "@/components/metrics/KpiTile";
import type { DecisionPrefill } from "@/components/reliability/study/DecisionDialog";
import { StudyExportMenu } from "@/components/reliability/study/StudyExportMenu";
import {
  RAMS_TABLE_FRAME,
  RamsCallout,
  roundInterval,
  useRamsRight,
} from "@/components/reliability/study/rams-ui";
import { Button } from "@/components/ui/button";
import { HelpHint } from "@/components/ui/help-hint";
import { mfLayout } from "@/design-system/tokens";
import { RELIABILITY_PATTERN_TONE, toneOf } from "@/design-system/tone";
import { useFormatters } from "@/hooks/use-formatters";
import type { LifeAnalysis, ReliabilityStudy } from "@/services/reliability-study-service";
import { P } from "@shared/rbac/permissions.generated";

import { type Col, Grid, type GridRow } from "./workspace-grid";

/** Translation and number formats of the life screens. */
export function useLifeFormat() {
  const { t } = useTranslation("reliability");
  const { formatDecimal, formatNumber, formatCurrency, currencyCode } = useFormatters();
  return {
    t,
    formatNumber,
    formatCurrency,
    currencyCode,
    fmt: (v: number, d = 0) => formatDecimal(v, d),
    hours: (v: number | null | undefined) => (v == null ? "—" : formatNumber(Math.round(v))),
  };
}
export type LifeFormat = ReturnType<typeof useLifeFormat>;

/** What the cards read from the analysis, worked out once. */
export function lifeFacts(a: LifeAnalysis, f: LifeFormat) {
  const plan = a.pm_plans.find((p) => p.pm_plan_id === a.selected_pm_plan_id) ?? null;
  const currency = a.cost_currency_code ?? f.currencyCode;
  return {
    fit: a.fit,
    cost: a.cost,
    plan,
    currentInterval: plan?.interval_hours ?? null,
    unit:
      a.effective_time_basis === "operating"
        ? f.t("rams.units.opHours")
        : f.t("rams.units.calHours"),
    proposed: a.cost?.proposed?.interval != null ? roundInterval(a.cost.proposed.interval) : null,
    currency,
    money: (v: number | null | undefined) => (v == null ? "—" : f.formatCurrency(v, currency)),
  };
}
export type LifeFacts = ReturnType<typeof lifeFacts>;

/** Text of a card that has nothing to show yet. */
export function LifeNoData({ text }: { text: string }) {
  return <p className="m-0 text-sm text-text-muted">{text}</p>;
}

/** The six headline figures. */
export function LifeKpis({ a, f }: { a: LifeAnalysis; f: LifeFormat }) {
  const { t, fmt, hours, formatNumber } = f;
  const fit = a.fit;
  if (!fit) return <LifeNoData text={t("rams.workspace.life.noFit")} />;
  return (
    <div className="grid grid-cols-[repeat(auto-fit,minmax(140px,1fr))] gap-f8">
      <KpiTile
        label={t("rams.life.short.beta")}
        fullLabel={t("rams.life.beta")}
        value={fmt(fit.beta, 2)}
        hint={t("rams.life.bounds", { lo: fmt(fit.beta_lower, 2), hi: fmt(fit.beta_upper, 2) })}
      />
      <KpiTile
        label={t("rams.life.short.eta")}
        fullLabel={t("rams.life.eta")}
        value={hours(fit.eta)}
        unit="h"
        hint={t("rams.life.bounds", { lo: hours(fit.eta_lower), hi: hours(fit.eta_upper) })}
      />
      <KpiTile
        label={t("rams.life.short.b10")}
        fullLabel={t("rams.life.b10")}
        value={hours(fit.b10)}
        unit="h"
        hint={
          fit.b10_lower != null && fit.b10_upper != null
            ? t("rams.life.bounds", { lo: hours(fit.b10_lower), hi: hours(fit.b10_upper) })
            : t("rams.life.b10Hint")
        }
      />
      <KpiTile
        label={t("rams.life.short.mttf")}
        fullLabel={t("rams.life.mttf")}
        value={hours(fit.mean_life)}
        unit="h"
        hint={t("rams.life.mttfHint")}
      />
      <KpiTile
        label={t("rams.life.short.data")}
        value={formatNumber(a.n_failures)}
        unit={t("rams.life.failuresUnit")}
        hint={t("rams.life.suspensions", { count: a.n_suspensions })}
      />
      <KpiTile
        label={t("rams.life.short.rho")}
        fullLabel={t("rams.life.rho")}
        value={fit.rho == null ? "—" : fmt(fit.rho, 3)}
        {...(fit.rho != null && fit.rho < 0.9 ? { tone: "warning" as const } : {})}
        hint={fit.rho != null && fit.rho >= 0.95 ? t("rams.life.rhoGood") : t("rams.life.rhoCheck")}
      />
    </div>
  );
}

/** The reading: the verdict on the wear pattern, what it means for the PM plan, and the method. */
export function LifeReading({ a, f, k }: { a: LifeAnalysis; f: LifeFormat; k: LifeFacts }) {
  const { t, hours } = f;
  const { fit, plan, currentInterval, unit } = k;
  if (!fit) return <LifeNoData text={t("rams.workspace.life.noFit")} />;
  return (
    <div className="grid gap-f8">
      {/* The verdict and what it means for the maintenance strategy stay on screen: it is the
          advice the engineer acts on. */}
      <RamsCallout
        tone={toneOf(RELIABILITY_PATTERN_TONE, fit.pattern)}
        title={t(`rams.life.pattern.${fit.pattern}.title`)}
      >
        {t(`rams.life.pattern.${fit.pattern}.body`)}
      </RamsCallout>
      <p className="m-0 text-sm text-text-secondary">
        {t("rams.life.median", { median: hours(fit.median_life), unit })}{" "}
        {plan && currentInterval != null
          ? t(
              currentInterval > fit.median_life
                ? "rams.life.pmAfterMedian"
                : "rams.life.pmBeforeMedian",
              { plan: plan.code, interval: hours(currentInterval) },
            )
          : t("rams.life.noPm")}
      </p>
      {/* The method on one line; every assumption stays behind the "?" (and in the report). A
          small sample is a warning, so it stays on screen. */}
      <div className="flex items-start gap-f3">
        <p className="m-0 text-sm text-text-secondary">
          <span className="font-semibold text-text-primary">{t("rams.life.methodTitle")}</span>{" "}
          {t("rams.life.methodLine")}
        </p>
        <HelpHint label={t("rams.life.methodTitle")}>
          <ul className="grid list-disc gap-1 ps-4">
            <li>{t("rams.life.method.mle")}</li>
            <li>
              {t(
                a.effective_time_basis === "operating"
                  ? "rams.life.method.operating"
                  : "rams.life.method.calendar",
              )}
            </li>
            <li>{t("rams.life.method.renewal")}</li>
            {a.asset_count > 1 ? (
              <li>{t("rams.life.method.pooled", { count: a.asset_count })}</li>
            ) : null}
            <li>{t("rams.life.method.bounds")}</li>
            {a.n_failures < 10 ? <li>{t("rams.life.method.small")}</li> : null}
          </ul>
        </HelpHint>
      </div>
      {a.n_failures < 10 ? (
        <p className="m-0 text-sm text-tone-attention-fg">{t("rams.life.method.small")}</p>
      ) : null}
    </div>
  );
}

/** The strategy memo: proposal, table of strategies, record decision and export. */
export function LifeMemo({
  a,
  f,
  k,
  study,
  editable,
  stateOpen,
  onDecide,
}: {
  a: LifeAnalysis;
  f: LifeFormat;
  k: LifeFacts;
  study: ReliabilityStudy;
  editable: boolean;
  /** An archived study is a record: no action shown. */
  stateOpen: boolean;
  onDecide: (p: DecisionPrefill) => void;
}) {
  const { t, hours, formatNumber } = f;
  const { fit, cost, plan, currentInterval, unit, proposed, money } = k;
  const { reasonFor } = useRamsRight();
  if (!fit) return <LifeNoData text={t("rams.workspace.life.noFit")} />;
  if (!cost) return <LifeNoData text={t("rams.cost.enterCosts")} />;
  const rows = [
    { key: "rtf", label: t("rams.memo.rtf"), s: cost.run_to_failure },
    cost.current
      ? {
          key: "current",
          label: t("rams.memo.current", { interval: hours(cost.current.interval) }),
          s: cost.current,
        }
      : null,
    cost.proposed && proposed != null
      ? {
          key: "proposed",
          label: t("rams.memo.proposed", { interval: formatNumber(proposed) }),
          s: cost.proposed,
        }
      : null,
  ].filter((r): r is NonNullable<typeof r> => r != null);
  return (
    <div className="grid gap-f8">
      <div className="flex flex-wrap items-start justify-between gap-f8">
        {cost.proposed?.interval != null && proposed != null ? (
          <p className="m-0 min-w-0 flex-1 text-sm text-text-secondary">
            {t(currentInterval != null ? "rams.memo.proposeVsCurrent" : "rams.memo.propose", {
              assets: study.assets.map((x) => x.asset_code).join(", "),
              interval: formatNumber(proposed),
              current: hours(currentInterval),
              unit,
            })}{" "}
            {t("rams.memo.assumptions", {
              planned: money(cost.planned_cost),
              failure: money(cost.failure_cost),
              hpy: hours(a.operating_hours_per_year),
              unit,
              count: a.asset_count,
            })}
          </p>
        ) : (
          <p className="m-0 min-w-0 flex-1 text-sm text-text-secondary">
            {t(`rams.memo.noInterval.${cost.rejection ?? "no_benefit"}`)}
          </p>
        )}
        <StudyExportMenu study={study} scope="note" analysis={a} />
      </div>
      <div className={RAMS_TABLE_FRAME}>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="bg-surface-2 text-[11px] uppercase tracking-wide text-text-secondary">
                <th className="px-3 py-2 text-start">{t("rams.memo.colStrategy")}</th>
                <th className="px-3 py-2 text-end">{t("rams.memo.colRate", { unit })}</th>
                <th className="px-3 py-2 text-end">
                  {t("rams.memo.colAnnual", { count: a.asset_count })}
                </th>
                <th className="px-3 py-2 text-end">{t("rams.memo.colDelta")}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const delta =
                  cost.current?.annual_cost != null &&
                  r.s.annual_cost != null &&
                  r.key !== "current"
                    ? r.s.annual_cost - cost.current.annual_cost
                    : null;
                return (
                  <tr key={r.key} className="h-9 border-t border-surface-border">
                    <td className={`px-3 ${r.key === "proposed" ? "font-semibold" : ""}`}>
                      {r.label}
                    </td>
                    <td className="px-3 text-end font-mono tabular-nums">{money(r.s.cost_rate)}</td>
                    <td className="px-3 text-end font-mono tabular-nums">
                      {money(r.s.annual_cost)}
                    </td>
                    <td className="px-3 text-end font-mono tabular-nums">
                      {delta == null ? "—" : `${delta > 0 ? "+" : ""}${money(delta)}`}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
      {stateOpen && proposed != null ? (
        <div className="flex justify-end">
          <Button
            className={mfLayout.primaryAction}
            disabled={!editable}
            title={reasonFor(P.RAM_ANALYZE)}
            onClick={() =>
              onDecide({
                kind: plan ? "pm_interval" : "one_off_wo",
                pmPlanId: plan?.pm_plan_id ?? null,
                intervalHours: proposed,
                plannedCost: cost.planned_cost,
                failureCost: cost.failure_cost,
                title: t("rams.memo.decisionTitle", { interval: formatNumber(proposed), unit }),
              })
            }
          >
            <ClipboardCheck aria-hidden />
            {t("rams.memo.record")}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

interface FitRow extends GridRow {
  label: string;
  value: string;
  lower: string;
  upper: string;
}

/** The fit values with their 90 % bounds: the "Résultats" tab. */
export function LifeResultsGrid({ a, f, k }: { a: LifeAnalysis; f: LifeFormat; k: LifeFacts }) {
  const { t, fmt, hours, formatNumber } = f;
  const { fit } = k;
  if (!fit) return <LifeNoData text={t("rams.workspace.life.noFit")} />;
  const none = "—";
  const pct = formatNumber(Math.round(fit.confidence * 100));
  const rows: FitRow[] = [
    {
      id: "beta",
      label: t("rams.life.beta"),
      value: fmt(fit.beta, 2),
      lower: fmt(fit.beta_lower, 2),
      upper: fmt(fit.beta_upper, 2),
    },
    {
      id: "eta",
      label: t("rams.life.eta"),
      value: hours(fit.eta),
      lower: hours(fit.eta_lower),
      upper: hours(fit.eta_upper),
    },
    {
      id: "b10",
      label: t("rams.life.b10"),
      value: hours(fit.b10),
      lower: fit.b10_lower != null ? hours(fit.b10_lower) : none,
      upper: fit.b10_upper != null ? hours(fit.b10_upper) : none,
    },
    {
      id: "mttf",
      label: t("rams.life.mttf"),
      value: hours(fit.mean_life),
      lower: none,
      upper: none,
    },
    {
      id: "median",
      label: t("rams.workspace.life.results.median"),
      value: hours(fit.median_life),
      lower: none,
      upper: none,
    },
    {
      id: "rho",
      label: t("rams.life.rho"),
      value: fit.rho == null ? none : fmt(fit.rho, 3),
      lower: none,
      upper: none,
    },
    {
      id: "failures",
      label: t("rams.workspace.life.results.failures"),
      value: formatNumber(a.n_failures),
      lower: none,
      upper: none,
    },
    {
      id: "suspensions",
      label: t("rams.workspace.life.results.suspensions"),
      value: formatNumber(a.n_suspensions),
      lower: none,
      upper: none,
    },
  ];
  const cols: Col<FitRow>[] = [
    { key: "label", header: t("rams.workspace.life.results.parameter"), cell: (r) => r.label },
    {
      key: "value",
      header: t("rams.workspace.life.results.value"),
      numeric: true,
      width: 58,
      cell: (r) => r.value,
    },
    {
      key: "lower",
      header: t("rams.workspace.life.results.lower", { pct }),
      numeric: true,
      width: 70,
      cell: (r) => r.lower,
    },
    {
      key: "upper",
      header: t("rams.workspace.life.results.upper", { pct }),
      numeric: true,
      width: 70,
      cell: (r) => r.upper,
    },
  ];
  return (
    <div className="grid gap-f8">
      <Grid cols={cols} rows={rows} selected={new Set()} onPick={() => undefined} empty="" />
      <p className="m-0 px-f13 text-xs text-text-muted">
        {t("rams.workspace.life.results.unit", { unit: k.unit })}
      </p>
    </div>
  );
}
