/**
 * Result figures of the Petri workspace, shared by the cards on the canvas and the Results tab of
 * the right panel: the availability figures of the simulation, and the details behind them.
 */
import { useTranslation } from "react-i18next";

import { useFormatters } from "@/hooks/use-formatters";
import type { PetriResult } from "@/services/reliability-model-service";

import { Row } from "./markov-parts";

/** Availability with its range, outages, outage duration, mission reliability, crew occupancy. */
export function PetriFigures({ result }: { result: PetriResult }) {
  const { t } = useTranslation("reliability");
  const { formatDecimal } = useFormatters();
  return (
    <div className="grid text-sm">
      <Row
        strong
        label={t("rams.availability.inherent")}
        value={`${formatDecimal(result.availability.mean * 100, 3)} %`}
      />
      <Row
        label={t("rams.availability.petri.range")}
        value={`${formatDecimal(result.availability.p05 * 100, 2)} – ${formatDecimal(
          result.availability.p95 * 100,
          2,
        )} %`}
      />
      <Row
        label={t("rams.availability.systemFailures")}
        value={`${formatDecimal(result.failures_per_year, 2)} ${t("rams.advanced.perYear")}`}
      />
      <Row
        label={t("rams.availability.systemMdt")}
        value={
          result.mean_down_time_hours == null
            ? "—"
            : `${formatDecimal(result.mean_down_time_hours, 1)} h`
        }
      />
      <Row
        label={t("rams.availability.petri.missionReliability")}
        value={`${formatDecimal(result.mission_reliability * 100, 1)} %`}
      />
      <Row
        label={t("rams.availability.petri.crewOccupancy")}
        value={`${formatDecimal(result.crew_occupancy * 100, 1)} %`}
      />
    </div>
  );
}

/** Down time, waiting for a crew, unit failures, failed starts (cold standby), Markov reference. */
export function PetriDetails({ result, standby }: { result: PetriResult; standby: boolean }) {
  const { t } = useTranslation("reliability");
  const { formatDecimal } = useFormatters();
  const ref = result.markov_reference;
  return (
    <div className="grid text-sm">
      <Row
        label={t("rams.availability.petri.downtime")}
        value={`${formatDecimal(result.downtime_hours.mean, 1)} h (${formatDecimal(
          result.downtime_hours.p05,
          1,
        )} – ${formatDecimal(result.downtime_hours.p95, 1)})`}
      />
      <Row
        label={t("rams.availability.petri.waitingShare")}
        value={`${formatDecimal(result.waiting_share * 100, 1)} %`}
      />
      <Row
        label={t("rams.availability.petri.unitFailures")}
        value={formatDecimal(result.unit_failures, 1)}
      />
      {standby ? (
        <Row
          label={t("rams.availability.petri.failedStarts")}
          value={formatDecimal(result.failed_starts, 2)}
        />
      ) : null}
      {ref ? (
        <p className="m-0 pt-f8 text-xs text-text-muted">
          {t("rams.availability.petri.markovReference", {
            availability: `${formatDecimal(ref.availability * 100, 3)} %`,
            failures: formatDecimal(ref.failures_per_year, 2),
          })}
        </p>
      ) : null}
    </div>
  );
}
