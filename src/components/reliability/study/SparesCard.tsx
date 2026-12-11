/**
 * Spare parts for the study's items (`compute_reliability_spares`, Poisson demand over the
 * replenishment lead time): the smallest stock that meets a target service level, the level the
 * current stock gives, and the level of every stock up to the recommendation. The demand rate is
 * the installed quantity divided by the mean time between failures: the study's fitted mean life
 * (long-run renewal rate, whatever β) or a value typed by the analyst. Computed live; nothing is
 * written.
 */
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { KpiTile } from "@/components/metrics/KpiTile";
import { DecimalField } from "@/components/ui/decimal-field";
import { useFormatters } from "@/hooks/use-formatters";
import { describeAppError } from "@/lib/app-error";
import { type SparesResult, computeReliabilitySpares } from "@/services/reliability-study-service";

import { Choice, Field } from "./AvailabilityMarkovTool";
import { RAMS_TABLE_FRAME, RamsCallout, RamsCard } from "./rams-ui";

type MtbfSource = "study" | "typed";

/** Inputs the engine refuses outside (spares.rs): a positive whole quantity, rates and times > 0. */
export function sparesInput(form: {
  quantity: number | null;
  mtbfHours: number | null;
  leadTimeHours: number | null;
  servicePct: number | null;
  currentStock: number | null;
}) {
  const { quantity, mtbfHours, leadTimeHours, servicePct, currentStock } = form;
  if (
    quantity == null ||
    !Number.isInteger(quantity) ||
    quantity < 1 ||
    mtbfHours == null ||
    !(mtbfHours > 0) ||
    leadTimeHours == null ||
    !(leadTimeHours > 0) ||
    servicePct == null ||
    !(servicePct > 0 && servicePct < 100)
  )
    return null;
  return {
    installed_quantity: quantity,
    failure_rate_per_hour: 1 / mtbfHours,
    lead_time_hours: leadTimeHours,
    target_service_level: servicePct / 100,
    current_stock:
      currentStock != null && Number.isInteger(currentStock) && currentStock >= 0
        ? currentStock
        : null,
  };
}

export function SparesCard({
  assetCount,
  studyMeanLife,
}: {
  /** Items of the study: the starting installed quantity, shown and editable. */
  assetCount: number;
  /** Mean life of the study's Weibull fit (hours); null without a fit. */
  studyMeanLife: number | null;
}) {
  const { t } = useTranslation("reliability");
  const { formatDecimal, formatNumber } = useFormatters();
  const [quantity, setQuantity] = useState<number | null>(assetCount > 0 ? assetCount : null);
  const [source, setSource] = useState<MtbfSource>(studyMeanLife != null ? "study" : "typed");
  const [typedMtbf, setTypedMtbf] = useState<number | null>(null);
  const [leadTime, setLeadTime] = useState<number | null>(null);
  const [servicePct, setServicePct] = useState<number | null>(null);
  const [stock, setStock] = useState<number | null>(null);
  /** The last answer with the input it answers: shown only while that input is on screen. */
  const [answer, setAnswer] = useState<{ key: string; result: SparesResult } | null>(null);
  const [error, setError] = useState<unknown>(null);

  // The study's mean life can disappear (records changed, no fit any more): typed then applies.
  const effectiveSource: MtbfSource =
    source === "study" && studyMeanLife != null ? "study" : "typed";
  const mtbf = effectiveSource === "study" ? studyMeanLife : typedMtbf;
  const input = sparesInput({
    quantity,
    mtbfHours: mtbf,
    leadTimeHours: leadTime,
    servicePct,
    currentStock: stock,
  });
  const key = input ? JSON.stringify(input) : null;

  useEffect(() => {
    if (input == null) {
      setError(null);
      return;
    }
    let live = true;
    const h = setTimeout(() => {
      computeReliabilitySpares(input)
        .then((r) => {
          if (live) {
            setAnswer({ key: JSON.stringify(input), result: r });
            setError(null);
          }
        })
        .catch((e: unknown) => {
          if (live) {
            setAnswer(null);
            setError(e);
          }
        });
    }, 300);
    return () => {
      live = false;
      clearTimeout(h);
    };
    // `key` stands for `input` (a new object each render).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  const result = answer != null && answer.key === key ? answer.result : null;
  const pct = (v: number) => `${formatDecimal(v * 100, 2)} %`;

  return (
    <RamsCard title={t("rams.spares.title")} help={t("rams.spares.hint")}>
      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <div className="grid content-start gap-3">
          <Field label={t("rams.spares.quantity")} hint={t("rams.spares.quantityHint")}>
            <DecimalField
              decimals={0}
              min={1}
              max={1_000_000}
              value={quantity}
              onValueChange={setQuantity}
            />
          </Field>
          <Choice
            label={t("rams.spares.mtbfSource")}
            value={effectiveSource}
            options={[
              ...(studyMeanLife != null
                ? [{ value: "study" as const, label: t("rams.spares.sources.study") }]
                : []),
              { value: "typed" as const, label: t("rams.spares.sources.typed") },
            ]}
            onChange={setSource}
          />
          {effectiveSource === "study" && studyMeanLife != null ? (
            <p className="text-sm text-text-secondary">
              {t("rams.spares.studyMtbf", { hours: formatNumber(Math.round(studyMeanLife)) })}
            </p>
          ) : (
            <Field label={t("rams.spares.mtbf")}>
              <DecimalField decimals={0} min={0} value={typedMtbf} onValueChange={setTypedMtbf} />
            </Field>
          )}
          <Field label={t("rams.spares.leadTime")} hint={t("rams.spares.leadTimeHint")}>
            <DecimalField decimals={0} min={0} value={leadTime} onValueChange={setLeadTime} />
          </Field>
          <Field label={t("rams.spares.service")} hint={t("rams.spares.serviceHint")}>
            <DecimalField
              decimals={2}
              min={0}
              max={100}
              value={servicePct}
              onValueChange={setServicePct}
            />
          </Field>
          <Field label={t("rams.spares.stock")} hint={t("rams.spares.stockHint")}>
            <DecimalField decimals={0} min={0} value={stock} onValueChange={setStock} />
          </Field>
        </div>
        <div className="grid content-start gap-3">
          {error != null ? (
            <RamsCallout tone="danger" title={t("rams.spares.error")}>
              {describeAppError(error).title}
            </RamsCallout>
          ) : input == null ? (
            <p className="text-sm text-text-muted">{t("rams.spares.needInputs")}</p>
          ) : result == null ? (
            <p className="text-sm text-text-muted">{t("rams.system.computing")}</p>
          ) : (
            <>
              <div className="grid gap-3 sm:grid-cols-2">
                <KpiTile
                  label={t("rams.spares.recommended")}
                  value={formatNumber(result.recommended_stock)}
                  hint={t("rams.spares.recommendedHint", {
                    level: pct(result.recommended_service_level),
                  })}
                />
                <KpiTile
                  label={t("rams.spares.demand")}
                  value={formatDecimal(result.mean_demand, 2)}
                  hint={t("rams.spares.demandHint")}
                />
              </div>
              {result.current_service_level != null && stock != null ? (
                <RamsCallout
                  tone={
                    result.current_service_level >= (servicePct ?? 0) / 100 ? "success" : "warning"
                  }
                  title={t("rams.spares.current", {
                    stock: formatNumber(stock),
                    level: pct(result.current_service_level),
                  })}
                >
                  {result.current_service_level >= (servicePct ?? 0) / 100
                    ? t("rams.spares.currentOk")
                    : t("rams.spares.currentShort", {
                        missing: formatNumber(Math.max(0, result.recommended_stock - stock)),
                      })}
                </RamsCallout>
              ) : null}
              <div className={RAMS_TABLE_FRAME}>
                <table className="w-full text-sm">
                  <caption className="sr-only">{t("rams.spares.levelsCaption")}</caption>
                  <thead>
                    <tr className="bg-surface-2 text-[11px] uppercase tracking-wide text-text-secondary">
                      <th className="px-3 py-2 text-start">{t("rams.spares.colStock")}</th>
                      <th className="px-3 py-2 text-end">{t("rams.spares.colService")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {result.levels.map((l) => (
                      <tr
                        key={l.stock}
                        className={
                          l.stock === result.recommended_stock
                            ? "h-9 border-t border-surface-border font-semibold"
                            : "h-9 border-t border-surface-border"
                        }
                      >
                        <td className="px-3">{formatNumber(l.stock)}</td>
                        <td className="px-3 text-end font-mono">{pct(l.service_level)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>
      </div>
    </RamsCard>
  );
}
