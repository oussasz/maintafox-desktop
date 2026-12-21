/**
 * The "Données de vie" tab of the study workspace: the life analysis (MLE Weibull fit with
 * suspensions and 90 % bounds, B10, mean life, fit quality ρ, reading of β, probability plot,
 * R(t)/h(t), cost-based replacement interval and the strategy memo) as cards on a canvas, with the
 * costs, the fit table, the data checks, the spares and the study scope in the panel on the right.
 */
import {
  ChartLine,
  ClipboardList,
  Coins,
  FileText,
  Gauge,
  ScatterChart as ScatterIcon,
} from "lucide-react";
import { type ReactNode } from "react";

import type { DecisionPrefill } from "@/components/reliability/study/DecisionDialog";
import {
  CostRateLifeCard,
  SurvivalLifeCard,
  WeibullLifeCard,
} from "@/components/reliability/study/LifeCharts";
import { RamsCallout } from "@/components/reliability/study/rams-ui";
import { Button } from "@/components/ui/button";
import { ErrorState, LoadingState } from "@/components/ui/data-state";
import { StatusChip } from "@/components/ui/status-chip";
import { describeAppError } from "@/lib/app-error";
import type { ReliabilityStudy } from "@/services/reliability-study-service";

import { ControlsGuard, DocPane } from "./DocPane";
import { LifePanel } from "./LifePanel";
import { useDocWorkspace } from "./doc-context";
import {
  LIFE_WIDGETS,
  LIFE_WIDGET_KINDS,
  type LifeWidgetKind,
  defaultLifeLayout,
} from "./life-doc";
import {
  LifeKpis,
  LifeMemo,
  LifeNoData,
  LifeReading,
  lifeFacts,
  useLifeFormat,
} from "./life-parts";
import { docLayoutKey, useDocLayout } from "./useDocLayout";
import { useLifeAnalysis } from "./useLifeAnalysis";

/** Same bare look for a chart card that sits in a canvas card (the card is the frame). */
const BARE = "border-0 bg-transparent p-0 shadow-none";

const CARD_ICONS: Record<LifeWidgetKind, ReactNode> = {
  kpis: <Gauge aria-hidden />,
  weibull: <ScatterIcon aria-hidden />,
  survival: <ChartLine aria-hidden />,
  reading: <FileText aria-hidden />,
  costcurve: <Coins aria-hidden />,
  memo: <ClipboardList aria-hidden />,
};

export function LifeWorkspace({
  study,
  editable,
  datasetVersion,
  onStudyChanged,
  onDecide,
  onGoData,
  scope,
}: {
  study: ReliabilityStudy;
  editable: boolean;
  datasetVersion: string;
  onStudyChanged: () => void;
  onDecide: (p: DecisionPrefill) => void;
  /** Back to the failure data when the fit cannot be made (UX L2-31). */
  onGoData: () => void;
  /** The study's scope card, built by the page; shown in the "Étude" tab. */
  scope: ReactNode;
}) {
  const f = useLifeFormat();
  const { t } = f;
  const ws = useDocWorkspace();
  const life = useLifeAnalysis(study, editable, datasetVersion, onStudyChanged);
  const key = docLayoutKey(study.id, "life");
  const doc = useDocLayout<LifeWidgetKind>(key, defaultLifeLayout);
  /** An archived study is a record (no reason to show actions); a missing right disables them. */
  const stateOpen = study.status !== "archived";
  const a = life.analysis;

  if (life.error != null && a == null) {
    return <ErrorState error={life.error} onRetry={life.retry} retrying={life.loading} />;
  }
  if (a == null) return <LoadingState />;

  const k = lifeFacts(a, f);
  const { fit, cost } = k;
  const cardTitle = (kind: LifeWidgetKind) => t(`rams.workspace.life.widget.${kind}`);
  const issue = a.fit_issue ?? "not_enough_failures";

  const status = (
    <>
      {life.loading ? (
        <StatusChip tone="info" label={t("rams.workspace.status.calculating")} />
      ) : life.error != null ? (
        // A recompute (costs typed, plan changed) failed: the figures are the last ones.
        <>
          <StatusChip
            tone="danger"
            title={`${t("rams.life.recomputeError")}: ${describeAppError(life.error).title}`}
            label={t("rams.workspace.life.status.recomputeError")}
          />
          <Button
            variant="outline"
            className="h-f21 rounded-full px-f8 text-xs"
            onClick={life.retry}
          >
            {t("rams.life.recomputeRetry")}
          </Button>
        </>
      ) : !fit ? (
        <StatusChip tone="warning" label={t(`rams.life.issue.${issue}.title`)} />
      ) : (
        <StatusChip tone="success" label={t("rams.workspace.status.done")} />
      )}
      {life.costsUnsaved ? (
        <StatusChip tone="neutral" label={t("rams.workspace.life.status.costsUnsaved")} />
      ) : null}
    </>
  );

  const empty = !fit ? (
    <div className="max-w-[377px] rounded-card bg-surface-1 shadow-card">
      <RamsCallout
        tone="attention"
        title={t(`rams.life.issue.${issue}.title`)}
        action={
          <Button variant="outline" onClick={onGoData}>
            {t("rams.life.goToData")}
          </Button>
        }
      >
        {t(`rams.life.issue.${issue}.body`, { min: a.min_failures, count: a.n_failures })}
      </RamsCallout>
    </div>
  ) : null;

  const body = (kind: LifeWidgetKind): ReactNode => {
    if (kind === "kpis") return <LifeKpis a={a} f={f} />;
    if (kind === "reading") return <LifeReading a={a} f={f} k={k} />;
    if (kind === "memo") {
      return (
        <LifeMemo
          a={a}
          f={f}
          k={k}
          study={study}
          editable={editable}
          stateOpen={stateOpen}
          onDecide={onDecide}
        />
      );
    }
    if (!fit) return <LifeNoData text={t("rams.workspace.life.noFit")} />;
    if (kind === "weibull") {
      return (
        <WeibullLifeCard
          className={BARE}
          fit={fit}
          points={a.plot_points}
          band={a.band}
          unit={k.unit}
          fmt={f.fmt}
        />
      );
    }
    if (kind === "survival") {
      return (
        <SurvivalLifeCard
          className={BARE}
          curve={a.curve}
          proposedInterval={k.proposed}
          currentInterval={k.currentInterval}
          unit={k.unit}
          fmt={f.fmt}
        />
      );
    }
    return cost ? (
      <CostRateLifeCard
        curve={cost.curve}
        runToFailureRate={cost.run_to_failure.cost_rate}
        currentInterval={k.currentInterval}
        proposed={
          cost.proposed?.interval != null
            ? { interval: cost.proposed.interval, cost_rate: cost.proposed.cost_rate }
            : null
        }
        unit={k.unit}
        currency={k.currency}
        fmt={f.fmt}
      />
    ) : (
      <LifeNoData text={t("rams.cost.enterCosts")} />
    );
  };

  return (
    <DocPane<LifeWidgetKind>
      docKey={key}
      doc={doc}
      specs={LIFE_WIDGETS}
      cards={LIFE_WIDGET_KINDS.map((kind) => ({
        kind,
        icon: CARD_ICONS[kind],
        label: t(`rams.workspace.life.palette.${kind}`),
      }))}
      renderWidget={(w) => ({
        title: cardTitle(w.kind),
        body: <ControlsGuard>{body(w.kind)}</ControlsGuard>,
      })}
      status={status}
      empty={empty}
      panel={
        <LifePanel
          life={life}
          a={a}
          f={f}
          k={k}
          study={study}
          editable={editable}
          datasetVersion={datasetVersion}
          scope={scope}
          doc={doc}
          cardTitle={cardTitle}
        />
      }
      canvasLabel={t("rams.workspace.life.canvas")}
      canvasHelp={t("rams.workspace.life.canvasHelp")}
      editable={editable}
      fitSignal={ws.fitSignal}
      zoomSignal={ws.zoomSignal}
      hint={ws.hint}
      onHint={ws.onHint}
    />
  );
}
