/**
 * Result figures of the Markov workspace, shared by the result blocks on the canvas and the
 * Results tab of the right panel: the availability figures and the steady-state probabilities.
 */
import { useTranslation } from "react-i18next";

import { useFormatters } from "@/hooks/use-formatters";
import { cn } from "@/lib/utils";
import type { MarkovModelResult } from "@/services/reliability-model-service";

export function Row({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className="flex items-baseline justify-between gap-f13 border-b border-surface-3 py-f5 last:border-b-0">
      <span className="text-text-secondary">{label}</span>
      <b className={cn("tabular-nums", strong ? "text-base" : "text-sm")}>{value}</b>
    </div>
  );
}

/** Inherent availability, unavailability, outages per year and mean outage duration. */
export function MarkovFigures({ result }: { result: MarkovModelResult }) {
  const { t } = useTranslation("reliability");
  const { formatDecimal } = useFormatters();
  const sol = result.solution;
  return (
    <div className="grid text-sm">
      <Row
        strong
        label={t("rams.availability.inherent")}
        value={`${formatDecimal(sol.availability * 100, 3)} %`}
      />
      <Row
        label={t("rams.availability.unavailability")}
        value={`${formatDecimal(result.unavailability_hours_per_year, 1)} ${t("rams.availability.hoursPerYear")}`}
      />
      <Row
        label={t("rams.availability.systemFailures")}
        value={`${formatDecimal(sol.failures_per_year, 2)} ${t("rams.advanced.perYear")}`}
      />
      <Row
        label={t("rams.availability.systemMdt")}
        value={
          sol.mean_down_time_hours == null ? "—" : `${formatDecimal(sol.mean_down_time_hours, 1)} h`
        }
      />
    </div>
  );
}

/** Share of the time spent in each state. */
export function MarkovProbabilities({
  result,
  stateLabel,
}: {
  result: MarkovModelResult;
  stateLabel: (id: string, label: string) => string;
}) {
  const { t } = useTranslation("reliability");
  const { formatDecimal } = useFormatters();
  return (
    <table className="w-full border-collapse text-sm">
      <thead>
        <tr className="text-text-muted">
          <th scope="col" className="py-f3 text-start font-normal">
            {t("rams.advanced.markov.state")}
          </th>
          <th scope="col" className="py-f3 text-end font-normal">
            {t("rams.advanced.markov.probability")}
          </th>
        </tr>
      </thead>
      <tbody>
        {result.solution.states.map((s) => (
          <tr key={s.id} className="border-t border-surface-3">
            <td className="py-f5">
              <span
                aria-hidden
                className={cn(
                  "me-f8 inline-block size-f8 rounded-full",
                  s.up ? "bg-tone-success-fg" : "bg-tone-danger-fg",
                )}
              />
              {stateLabel(s.id, s.label)}
            </td>
            <td className="py-f5 text-end tabular-nums">
              {formatDecimal(s.probability * 100, 4)} %
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
