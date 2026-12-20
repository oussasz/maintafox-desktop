/**
 * Result figures of the Advanced tools workspace, shared by the result blocks on the canvas and
 * the tabs of the right panel: the simulation's figures and per-block table, the event tree's
 * sequences.
 */
import { useTranslation } from "react-i18next";

import { KpiTile } from "@/components/metrics/KpiTile";
import { RamsCallout } from "@/components/reliability/study/rams-ui";
import { useFormatters } from "@/hooks/use-formatters";
import type {
  EventTreeResult,
  RbdSpec,
  SimulationResult,
} from "@/services/reliability-model-service";

import { type EventTreeDraft, MAX_BARRIERS, sequenceNumber, sequenceOrder } from "./advanced-doc";
import { Row } from "./markov-parts";

/** A small probability or frequency: scientific notation below 0,001. */
export function useAdvancedFormat() {
  const { formatDecimal } = useFormatters();
  return (v: number) => (v > 0 && v < 0.001 ? v.toExponential(2) : formatDecimal(v, 4));
}

/** The engine could not run the diagram: what to complete, by block. */
export function SimulationIssues({
  result,
  rbd,
}: {
  result: SimulationResult;
  rbd: RbdSpec | null;
}) {
  const { t } = useTranslation("reliability");
  return (
    <RamsCallout tone="warning" title={t("rams.system.incomplete")}>
      <ul className="list-disc ps-4">
        {result.issues.map((i) => (
          <li key={`${i.code}-${i.node_id}`}>
            {t(`rams.system.issue.${i.code}`, {
              node: rbd?.nodes.find((n) => n.id === i.node_id)?.label ?? "",
            })}
          </li>
        ))}
      </ul>
    </RamsCallout>
  );
}

/** Availability, mission reliability, system stops, unavailability and cost of the simulation. */
export function SimulationFigures({
  result,
  rbd,
}: {
  result: SimulationResult;
  rbd: RbdSpec | null;
}) {
  const { t } = useTranslation("reliability");
  const { formatDecimal, formatNumber, formatCurrency } = useFormatters();
  if (result.issues.length > 0) return <SimulationIssues result={result} rbd={rbd} />;
  const spread = (
    s: { mean: number; p05: number; p50: number; p95: number },
    f: (v: number) => string,
  ) =>
    t("rams.advanced.simulation.spread", {
      mean: f(s.mean),
      p05: f(s.p05),
      p50: f(s.p50),
      p95: f(s.p95),
    });
  return (
    <div className="grid gap-f13">
      <div className="grid grid-cols-[repeat(auto-fit,minmax(180px,1fr))] gap-f8">
        <KpiTile
          label={t("rams.advanced.simulation.availability")}
          value={formatDecimal(result.availability.mean * 100, 2)}
          unit="%"
          hint={spread(result.availability, (v) => `${formatDecimal(v * 100, 2)} %`)}
        />
        <KpiTile
          label={t("rams.advanced.simulation.reliability")}
          value={formatDecimal(result.mission_reliability * 100, 1)}
          unit="%"
          hint={t("rams.advanced.simulation.reliabilityHint")}
        />
        <KpiTile
          label={t("rams.advanced.simulation.failures")}
          value={formatDecimal(result.system_failures.mean, 2)}
          hint={spread(result.system_failures, (v) => formatDecimal(v, 0))}
        />
        <KpiTile
          label={t("rams.advanced.simulation.downtime")}
          value={formatDecimal(result.downtime_hours.mean, 1)}
          unit="h"
          hint={spread(result.downtime_hours, (v) => formatDecimal(v, 0))}
        />
        {result.cost ? (
          <KpiTile
            label={t("rams.advanced.simulation.cost")}
            value={formatCurrency(result.cost.mean)}
            hint={spread(result.cost, (v) => formatCurrency(v))}
          />
        ) : null}
      </div>
      <p className="m-0 text-xs text-text-muted">
        {t("rams.advanced.simulation.footer", {
          trials: formatNumber(result.trials),
          seed: result.seed,
        })}
      </p>
    </div>
  );
}

/** Law, repair time and mean failures of each block of the simulation. */
export function SimulationBlocks({ result }: { result: SimulationResult }) {
  const { t } = useTranslation("reliability");
  const { formatDecimal, formatNumber } = useFormatters();
  if (result.issues.length > 0) return null;
  return (
    <table className="w-full border-collapse text-sm">
      <thead>
        <tr className="text-text-muted">
          <th scope="col" className="py-f3 text-start font-normal">
            {t("rams.system.colBlock")}
          </th>
          <th scope="col" className="py-f3 text-end font-normal">
            β
          </th>
          <th scope="col" className="py-f3 text-end font-normal">
            η (h)
          </th>
          <th scope="col" className="py-f3 text-end font-normal">
            {t("rams.system.mttr")}
          </th>
          <th scope="col" className="py-f3 text-end font-normal">
            {t("rams.advanced.simulation.meanFailures")}
          </th>
        </tr>
      </thead>
      <tbody>
        {result.blocks.map((b) => (
          <tr key={b.id} className="border-t border-surface-3">
            <td className="py-f5">{b.label}</td>
            <td className="py-f5 text-end tabular-nums">{formatDecimal(b.beta, 2)}</td>
            <td className="py-f5 text-end tabular-nums">{formatNumber(Math.round(b.eta))}</td>
            <td
              className="py-f5 text-end tabular-nums"
              title={t(`rams.advanced.simulation.mttrSource.${b.mttr_source}`)}
            >
              {formatDecimal(b.mttr_hours, 1)}
            </td>
            <td className="py-f5 text-end tabular-nums">{formatDecimal(b.mean_failures, 2)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** What the sequence is: each barrier works or fails, in the order of the tree. */
export function useSequenceText(d: EventTreeDraft) {
  const { t } = useTranslation("reliability");
  return (failed: readonly boolean[]) =>
    failed
      .map((f, i) =>
        t(f ? "rams.advanced.event_tree.fails" : "rams.advanced.event_tree.works", {
          barrier: d.barriers[i]?.label.trim() || t("rams.workspace.adv.barrierN", { n: i + 1 }),
        }),
      )
      .join(" · ");
}

/** Frequency of the initiating event and of the sequences at the two ends of the tree. */
export function EventTreeFigures({ result, d }: { result: EventTreeResult; d: EventTreeDraft }) {
  const { t } = useTranslation("reliability");
  const fmt = useAdvancedFormat();
  const n = d.barriers.length;
  const perYear = t("rams.advanced.perYear");
  const all = result.sequences.find((s) => s.index === 2 ** n - 1);
  const none = result.sequences.find((s) => s.index === 0);
  return (
    <div className="grid text-sm">
      <Row
        strong
        label={t("rams.workspace.adv.tree.initiating")}
        value={`${fmt(result.total_frequency_per_year)} ${perYear}`}
      />
      {none ? (
        <Row
          label={t("rams.workspace.adv.tree.allWork")}
          value={`${fmt(none.probability)} · ${fmt(none.frequency_per_year)} ${perYear}`}
        />
      ) : null}
      {all && n > 0 ? (
        <Row
          label={t("rams.workspace.adv.tree.allFail")}
          value={`${fmt(all.probability)} · ${fmt(all.frequency_per_year)} ${perYear}`}
        />
      ) : null}
      <p className="m-0 pt-f5 text-xs text-text-muted">
        {t("rams.workspace.adv.tree.count", { n: result.sequences.length, max: MAX_BARRIERS })}
      </p>
    </div>
  );
}

/** The sequences of the tree in reading order, with their probability and frequency. */
export function EventTreeSequences({ result, d }: { result: EventTreeResult; d: EventTreeDraft }) {
  const { t } = useTranslation("reliability");
  const fmt = useAdvancedFormat();
  const text = useSequenceText(d);
  const n = d.barriers.length;
  const order = sequenceOrder(n);
  const rows = [...result.sequences].sort(
    (a, b) => order.indexOf(a.index) - order.indexOf(b.index),
  );
  return (
    <table className="w-full border-collapse text-sm">
      <thead>
        <tr className="text-text-muted">
          <th scope="col" className="py-f3 text-start font-normal">
            {t("rams.advanced.event_tree.sequence")}
          </th>
          <th scope="col" className="py-f3 text-end font-normal">
            {t("rams.advanced.event_tree.probability")}
          </th>
          <th scope="col" className="py-f3 text-end font-normal">
            {t("rams.advanced.event_tree.perYear")}
          </th>
        </tr>
      </thead>
      <tbody>
        {rows.map((s) => (
          <tr key={s.index} className="border-t border-surface-3 align-top">
            <td className="py-f5">
              <b className="font-semibold">
                {s.consequence ??
                  t("rams.workspace.adv.sequenceN", { n: sequenceNumber(n, s.index) })}
              </b>
              <span className="block text-xs text-text-muted">{text(s.failed)}</span>
            </td>
            <td className="py-f5 text-end tabular-nums">{fmt(s.probability)}</td>
            <td className="py-f5 text-end tabular-nums">{fmt(s.frequency_per_year)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
