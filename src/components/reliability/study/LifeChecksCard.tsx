/**
 * Checks of the life analysis (`get_reliability_study_life_diagnostics`), asked for once per set
 * of records: is the Weibull fit adequate (Anderson–Darling), is it really different from a
 * constant rate (likelihood ratio and AIC against the exponential), are failures getting more or
 * less frequent (MIL-HDBK-189 and Laplace trend tests, Crow-AMSAA), and how much the competing
 * failure modes choice moves β and η. Read only: nothing is written.
 */
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { KpiTile } from "@/components/metrics/KpiTile";
import { useFormatters } from "@/hooks/use-formatters";
import { describeAppError } from "@/lib/app-error";
import {
  type LifeDiagnostics,
  getReliabilityStudyLifeDiagnostics,
} from "@/services/reliability-study-service";

import { RAMS_TABLE_FRAME, RamsCallout, RamsCard } from "./rams-ui";

/** Significance used by the engine for its verdicts (two-sided, 5 %). */
const ALPHA = 0.05;

export function LifeChecksCard({
  studyId,
  datasetVersion,
}: {
  studyId: number;
  /** Changes when the study records change: the checks are asked for again. */
  datasetVersion: string;
}) {
  const { t } = useTranslation("reliability");
  const { formatDecimal, formatNumber } = useFormatters();
  const [data, setData] = useState<LifeDiagnostics | null>(null);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    let live = true;
    // The checks of other records must not stay beside new ones while the bootstrap runs.
    setData(null);
    setError(null);
    getReliabilityStudyLifeDiagnostics(studyId)
      .then((d) => {
        if (live) setData(d);
      })
      .catch((e: unknown) => {
        if (live) setError(e);
      });
    return () => {
      live = false;
    };
  }, [studyId, datasetVersion]);

  const p = (v: number | null | undefined) =>
    v == null ? "—" : v < 0.001 ? "< 0.001" : formatDecimal(v, 3);
  const x = (v: number | null | undefined, d = 2) => (v == null ? "—" : formatDecimal(v, d));

  if (error != null) {
    return (
      <RamsCard title={t("rams.life.checks.title")}>
        <RamsCallout tone="danger" title={t("rams.life.checks.error")}>
          {describeAppError(error).title}
        </RamsCallout>
      </RamsCard>
    );
  }
  if (data == null) {
    return (
      <RamsCard title={t("rams.life.checks.title")}>
        <p className="text-sm text-text-muted">{t("rams.life.checks.loading")}</p>
      </RamsCard>
    );
  }
  const gof = data.goodness_of_fit;
  const trend = data.trend;
  const cs = data.competing_sensitivity;
  const ad = gof?.anderson_darling;
  const ex = gof?.exponential;
  const crow = trend?.crow_amsaa;

  return (
    <RamsCard title={t("rams.life.checks.title")} help={t("rams.life.checks.hint")}>
      <div className="grid gap-4 xl:grid-cols-2">
        <section className="grid content-start gap-3" aria-label={t("rams.life.checks.fitTitle")}>
          <h4 className="text-xs font-semibold uppercase tracking-wide text-text-secondary">
            {t("rams.life.checks.fitTitle")}
          </h4>
          {gof == null || ad == null || ex == null ? (
            <p className="text-sm text-text-muted">{t("rams.life.checks.noFit")}</p>
          ) : (
            <>
              <RamsCallout
                tone={
                  ad.verdict === "rejected"
                    ? "danger"
                    : ad.verdict === "adequate"
                      ? "success"
                      : "info"
                }
                title={t(`rams.life.checks.ad.${ad.verdict ?? "unknown"}`)}
              >
                {ad.p_value != null
                  ? t("rams.life.checks.ad.pLine", {
                      a2: x(ad.statistic, 3),
                      p: p(ad.p_value),
                      n: formatNumber(ad.replicates),
                    })
                  : ad.critical_5pct != null
                    ? t("rams.life.checks.ad.criticalLine", {
                        a2: x(ad.modified ?? ad.statistic, 3),
                        c: x(ad.critical_5pct, 3),
                      })
                    : t("rams.life.checks.ad.statLine", { a2: x(ad.statistic, 3) })}
              </RamsCallout>
              <RamsCallout
                tone={ex.beta_differs_from_one ? "success" : "warning"}
                title={t(
                  ex.beta_differs_from_one
                    ? "rams.life.checks.exp.differs"
                    : "rams.life.checks.exp.same",
                )}
              >
                {t("rams.life.checks.exp.line", {
                  p: p(ex.p_value),
                  mean: formatNumber(Math.round(ex.exponential_mean)),
                })}
              </RamsCallout>
              <div className={RAMS_TABLE_FRAME}>
                <table className="w-full text-sm">
                  <caption className="sr-only">{t("rams.life.checks.aicCaption")}</caption>
                  <thead>
                    <tr className="bg-surface-2 text-[11px] uppercase tracking-wide text-text-secondary">
                      <th className="px-3 py-2 text-start">{t("rams.life.checks.model")}</th>
                      <th className="px-3 py-2 text-end">{t("rams.life.checks.logLik")}</th>
                      <th className="px-3 py-2 text-end">AIC</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(
                      [
                        ["weibull", ex.log_likelihood_weibull, ex.aic_weibull],
                        ["exponential", ex.log_likelihood_exponential, ex.aic_exponential],
                      ] as const
                    ).map(([k, ll, aic]) => (
                      <tr key={k} className="h-9 border-t border-surface-border">
                        <td className="px-3">
                          {t(`rams.life.checks.models.${k}`)}
                          {aic <= Math.min(ex.aic_weibull, ex.aic_exponential) ? (
                            <span className="ms-2 text-xs text-text-secondary">
                              {t("rams.life.checks.preferred")}
                            </span>
                          ) : null}
                        </td>
                        <td className="px-3 text-end font-mono">{x(ll, 1)}</td>
                        <td className="px-3 text-end font-mono">{x(aic, 1)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
          {cs ? (
            <p className="text-xs text-text-secondary">
              {cs.beta != null && cs.eta != null
                ? t("rams.life.checks.competing", {
                    alternative: t(`rams.life.checks.competingMode.${cs.alternative}`),
                    beta: x(cs.beta),
                    eta: formatNumber(Math.round(cs.eta)),
                    failures: formatNumber(cs.n_failures),
                  })
                : t("rams.life.checks.competingNoFit", {
                    alternative: t(`rams.life.checks.competingMode.${cs.alternative}`),
                  })}
            </p>
          ) : null}
        </section>

        <section className="grid content-start gap-3" aria-label={t("rams.life.checks.trendTitle")}>
          <h4 className="text-xs font-semibold uppercase tracking-wide text-text-secondary">
            {t("rams.life.checks.trendTitle")}
          </h4>
          {trend == null ? (
            <p className="text-sm text-text-muted">{t("rams.life.checks.noTrend")}</p>
          ) : (
            <>
              <RamsCallout
                tone={
                  trend.verdict === "deteriorating"
                    ? "danger"
                    : trend.verdict === "improving"
                      ? "success"
                      : "info"
                }
                title={t(`rams.life.checks.trend.${trend.verdict}`)}
              >
                {t("rams.life.checks.trendBasis", {
                  failures: formatNumber(trend.failures),
                  systems: formatNumber(trend.systems),
                  hours: formatNumber(Math.round(trend.total_time)),
                })}
              </RamsCallout>
              {data.renewal_doubtful ? (
                <RamsCallout tone="warning" title={t("rams.life.checks.renewalTitle")}>
                  {t("rams.life.checks.renewalBody")}
                </RamsCallout>
              ) : null}
              <div className={RAMS_TABLE_FRAME}>
                <table className="w-full text-sm">
                  <caption className="sr-only">{t("rams.life.checks.trendCaption")}</caption>
                  <thead>
                    <tr className="bg-surface-2 text-[11px] uppercase tracking-wide text-text-secondary">
                      <th className="px-3 py-2 text-start">{t("rams.life.checks.test")}</th>
                      <th className="px-3 py-2 text-end">{t("rams.life.checks.statistic")}</th>
                      <th className="px-3 py-2 text-end">p</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(
                      [
                        ["mil", trend.mil_hdbk_189],
                        ["laplace", trend.laplace],
                      ] as const
                    ).map(([k, test]) => (
                      <tr key={k} className="h-9 border-t border-surface-border">
                        <td className="px-3">{t(`rams.life.checks.tests.${k}`)}</td>
                        <td className="px-3 text-end font-mono">{x(test?.statistic)}</td>
                        <td
                          className={
                            test != null && test.p_value < ALPHA
                              ? "px-3 text-end font-mono font-semibold"
                              : "px-3 text-end font-mono"
                          }
                        >
                          {p(test?.p_value)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {crow ? (
                <div className="grid gap-3 sm:grid-cols-2">
                  <KpiTile
                    label={t("rams.life.checks.crowBeta")}
                    value={x(crow.beta_unbiased ?? crow.beta_mle)}
                    hint={t("rams.life.checks.crowBetaHint", {
                      lo: x(crow.beta_lower),
                      hi: x(crow.beta_upper),
                      confidence: formatNumber(Math.round(crow.confidence * 100)),
                    })}
                  />
                  <KpiTile
                    label={t("rams.life.checks.crowMtbf")}
                    value={formatNumber(Math.round(crow.current_mtbf))}
                    unit="h"
                    {...(crow.current_mtbf_lower != null && crow.current_mtbf_upper != null
                      ? {
                          hint: t("rams.life.checks.crowMtbfHint", {
                            lo: formatNumber(Math.round(crow.current_mtbf_lower)),
                            hi: formatNumber(Math.round(crow.current_mtbf_upper)),
                          }),
                        }
                      : {})}
                  />
                </div>
              ) : null}
            </>
          )}
        </section>
      </div>
    </RamsCard>
  );
}
