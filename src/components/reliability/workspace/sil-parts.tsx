/**
 * Result figures of the SIL workspace, shared by the result cards on the canvas and the Results
 * tab of the right panel: the verdict, the figures, the subsystem table, the PFD(t) curve and the
 * calculation notes. The formulas and texts are those of the engine's result, formatted only.
 */
import { LineChart } from "lucide-react";
import { useTranslation } from "react-i18next";

import { ChartCard, DV, PfdCurve } from "@/components/dataviz";
import { KpiTile } from "@/components/metrics/KpiTile";
import { RAMS_TABLE_FRAME, RamsCallout } from "@/components/reliability/study/rams-ui";
import { HOURS_PER_YEAR, silBands } from "@/components/reliability/study/sil-defaults";
import { useFormatters } from "@/hooks/use-formatters";
import type { SifResult } from "@/services/reliability-model-service";

import { formatSci } from "./rbd-format";

/** Texts and number formats the result pieces share. */
export function useSilText() {
  const { t } = useTranslation("reliability");
  const { formatDecimal, formatNumber } = useFormatters();
  const sci = (v: number) => formatSci(v, (m) => formatDecimal(m, 2));
  const silText = (s: number | null | undefined) =>
    s == null ? "—" : s === 0 ? t("rams.sil.noSil") : t("rams.sil.silN", { n: s });
  const note = (code: string) =>
    t(`rams.sil.notes.${code}`, { defaultValue: t("rams.sil.notes.other") });
  return { t, sci, silText, note, formatDecimal, formatNumber };
}

/** Achieved SIL against the target, and what limits it. */
export function SilVerdict({ result }: { result: SifResult }) {
  const { t, silText } = useSilText();
  const verdict =
    result.achieved_sil == null
      ? { tone: "warning" as const, title: t("rams.sil.verdict.none") }
      : result.meets_target === false
        ? {
            tone: "danger" as const,
            title: t("rams.sil.verdict.belowTarget", {
              sil: silText(result.achieved_sil),
              target: silText(result.target_sil),
            }),
          }
        : {
            tone: "success" as const,
            title: t("rams.sil.verdict.achieved", { sil: silText(result.achieved_sil) }),
          };
  return (
    <RamsCallout tone={verdict.tone} title={verdict.title}>
      {t("rams.sil.breakdown", {
        probability: silText(result.probability_sil),
        architecture: silText(result.architecture_sil),
        sc:
          result.systematic_capability == null
            ? "—"
            : t("rams.sil.scN", { n: result.systematic_capability }),
      })}
    </RamsCallout>
  );
}

/** PFDavg or PFH, risk reduction factor, achieved SIL, and the check against the Annex B formulas. */
export function SilFigures({ result }: { result: SifResult }) {
  const { t, sci, silText, formatNumber } = useSilText();
  const low = result.demand_mode === "low";
  return (
    <>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(150px,1fr))] gap-3">
        {low ? (
          <>
            <KpiTile label={t("rams.sil.pfdAvg")} value={sci(result.pfd_avg)} />
            <KpiTile
              label={t("rams.sil.rrf")}
              value={
                result.risk_reduction_factor == null
                  ? "—"
                  : formatNumber(Math.round(result.risk_reduction_factor))
              }
            />
            <KpiTile label={t("rams.sil.pfdMax")} value={sci(result.pfd_max)} />
          </>
        ) : (
          <KpiTile label={t("rams.sil.pfh")} value={sci(result.pfh)} unit={t("rams.sil.perHour")} />
        )}
        <KpiTile label={t("rams.sil.achieved")} value={silText(result.achieved_sil)} />
      </div>
      {result.iec_simplified ? (
        <p className="m-0 text-xs text-text-secondary">
          {t("rams.sil.iecCheck", {
            value: sci(low ? result.iec_simplified.pfd_avg : result.iec_simplified.pfh),
          })}
        </p>
      ) : null}
    </>
  );
}

/** The result card: verdict and figures. */
export function SilSummary({ result }: { result: SifResult }) {
  return (
    <div className="grid gap-f13">
      <SilVerdict result={result} />
      <SilFigures result={result} />
    </div>
  );
}

/** One row per subsystem: voting, PFD or PFH, share of the total, SFF, architecture SIL, Annex B. */
export function SilSubsystemsTable({ result }: { result: SifResult }) {
  const { t, sci, silText, note, formatDecimal } = useSilText();
  const low = result.demand_mode === "low";
  return (
    <div className={RAMS_TABLE_FRAME}>
      <table className="w-full text-sm">
        <thead>
          <tr className="bg-surface-2 text-[11px] uppercase text-text-secondary">
            <th className="px-3 py-2 text-start">{t("rams.sil.name")}</th>
            <th className="px-3 py-2 text-start">{t("rams.sil.architecture")}</th>
            <th className="px-3 py-2 text-end">{low ? t("rams.sil.pfdAvg") : t("rams.sil.pfh")}</th>
            <th className="px-3 py-2 text-end">{t("rams.sil.share")}</th>
            <th className="px-3 py-2 text-end">{t("rams.sil.sff")}</th>
            <th className="px-3 py-2 text-end">{t("rams.sil.archSil")}</th>
            <th className="px-3 py-2 text-end">{t("rams.sil.iec")}</th>
          </tr>
        </thead>
        <tbody>
          {result.subsystems.map((s, i) => (
            <tr key={`${i}-${s.name}`} className="h-9 border-t border-surface-border">
              <td className="px-3">{s.name}</td>
              <td className="px-3">
                {t("rams.sil.voting", { m: s.voting_m, n: s.channels_n })} ·{" "}
                {t("rams.sil.hft", { n: s.hardware_fault_tolerance })}
              </td>
              <td className="px-3 text-end tabular-nums">{sci(low ? s.pfd_avg : s.pfh)}</td>
              <td className="px-3 text-end tabular-nums">
                {formatDecimal(s.contribution * 100, 1)} %
              </td>
              <td className="px-3 text-end tabular-nums">
                {s.safe_failure_fraction == null
                  ? "—"
                  : `${formatDecimal(s.safe_failure_fraction * 100, 1)} %`}
              </td>
              <td className="px-3 text-end">{silText(s.architecture_sil)}</td>
              <td
                className="px-3 text-end tabular-nums"
                title={s.iec_not_applicable ? note(s.iec_not_applicable) : undefined}
              >
                {s.iec_simplified
                  ? sci(low ? s.iec_simplified.pfd_avg : s.iec_simplified.pfh)
                  : "—"}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** The PFD(t) curve exists in low demand mode only (the PFH has no curve). */
export function hasSilCurve(result: SifResult): boolean {
  return result.demand_mode === "low" && result.curve.length > 1;
}

export function SilCurve({ result }: { result: SifResult }) {
  const { t, sci, formatDecimal } = useSilText();
  if (!hasSilCurve(result)) return null;
  return (
    <ChartCard
      testId="rams-pfd-card"
      title={t("rams.sil.chart.title")}
      unit={t("rams.sil.chart.yAxis")}
      state="ready"
      height={300}
      exportName="pfd"
      legend={[
        { label: t("rams.sil.chart.pfd"), color: "var(--dv-1)", kind: "line" },
        { label: t("rams.sil.chart.average"), color: DV.hi, kind: "line" },
      ]}
      views={[
        {
          id: "pfd",
          label: t("rams.sil.chart.title"),
          icon: LineChart,
          render: () => (
            <PfdCurve
              curve={result.curve}
              average={result.pfd_avg}
              bands={silBands("low")}
              formatTime={(h) => formatDecimal(h / HOURS_PER_YEAR, 1)}
              formatSci={sci}
              bandLabel={(n) => t("rams.sil.silN", { n })}
              xTitle={t("rams.sil.chart.xAxis")}
              pfdLabel={t("rams.sil.chart.pfd")}
              averageLabel={t("rams.sil.chart.average")}
              height={300}
            />
          ),
        },
      ]}
      table={{
        columns: [
          { key: "t", label: t("rams.sil.chart.xAxis"), align: "end" },
          { key: "pfd", label: t("rams.sil.chart.yAxis"), align: "end" },
        ],
        rows: result.curve
          .filter((_, i) => i % Math.max(1, Math.floor(result.curve.length / 40)) === 0)
          .map((c) => ({ t: formatDecimal(c.t_hours / HOURS_PER_YEAR, 1), pfd: sci(c.pfd) })),
      }}
    />
  );
}

/** Assumptions and remarks of the calculation, the function's and each subsystem's. */
export function SilNotes({ result }: { result: SifResult }) {
  const { t, note } = useSilText();
  // Keyed by position: two subsystems may carry the same name.
  const subNotes = result.subsystems.flatMap((s, i) =>
    s.notes.map((n) => ({ key: `${i}-${n}`, text: `${s.name} — ${note(n)}` })),
  );
  if (result.notes.length === 0 && subNotes.length === 0) return null;
  return (
    <div>
      <h4 className="m-0 text-xs font-semibold uppercase tracking-wide text-text-secondary">
        {t("rams.sil.notesTitle")}
      </h4>
      <ul className="mt-1 list-disc ps-5 text-sm text-text-secondary">
        {result.notes.map((n) => (
          <li key={n}>{note(n)}</li>
        ))}
        {subNotes.map((n) => (
          <li key={n.key}>{n.text}</li>
        ))}
      </ul>
    </div>
  );
}

/** The whole result (Results tab of the panel): verdict, figures, subsystems, curve and notes. */
export function SilResults({ result }: { result: SifResult }) {
  return (
    <div className="grid gap-4">
      <SilSummary result={result} />
      <SilSubsystemsTable result={result} />
      <SilCurve result={result} />
      <SilNotes result={result} />
    </div>
  );
}
