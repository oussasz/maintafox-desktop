/**
 * The "RCM" tab of the study workspace: the SAE JA1011 decision logic of the FMECA mode selected
 * in the panel on the right. The questions of that mode, the recommended task with the tactic
 * retained, the key figures and the spread of the decided modes over the tactics are cards on a
 * canvas; the modes and the study scope are in the panel. A mode selected anywhere (panel or bars)
 * shows its facts at the foot of the panel. Same commands, rights and rules as the step this
 * replaced: the recommendation is recomputed by the backend once every question is answered, a
 * critical mode is never run to failure, and the decision is recorded and sent to the decision log.
 */
import { ChartBarDecreasing, CircleHelp, Gauge, ListChecks } from "lucide-react";
import { type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import type { DecisionPrefill } from "@/components/reliability/study/DecisionDialog";
import { RamsCallout } from "@/components/reliability/study/rams-ui";
import { Button } from "@/components/ui/button";
import { ErrorState, LoadingState } from "@/components/ui/data-state";
import { StatusChip } from "@/components/ui/status-chip";
import type { ReliabilityStudy } from "@/services/reliability-study-service";

import { ControlsGuard, DocPane } from "./DocPane";
import { RcmPanel } from "./RcmPanel";
import { useDocWorkspace } from "./doc-context";
import {
  RCM_WIDGETS,
  RCM_WIDGET_KINDS,
  type RcmWidgetKind,
  defaultRcmLayout,
  rcmFacts,
  tacticCounts,
} from "./rcm-doc";
import { RcmNotices, RcmQuestions, RcmRecommendation, RcmSummary, RcmTactics } from "./rcm-parts";
import { docLayoutKey, useDocLayout } from "./useDocLayout";
import { useRcmEditor } from "./useRcmEditor";
import { useRcmWorksheet } from "./useRcmWorksheet";

const CARD_ICONS: Record<RcmWidgetKind, ReactNode> = {
  questions: <CircleHelp aria-hidden />,
  recommendation: <ListChecks aria-hidden />,
  summary: <Gauge aria-hidden />,
  tactics: <ChartBarDecreasing aria-hidden />,
};

export function RcmWorkspace({
  study,
  editable,
  onDecide,
  onGoFmeca,
  scope,
}: {
  study: ReliabilityStudy;
  /** The decision can be edited and the canvas layout changed. */
  editable: boolean;
  onDecide: (p: DecisionPrefill) => void;
  /** To the FMECA, when the worksheet has no row. */
  onGoFmeca: () => void;
  /** The study's scope card, built by the page; shown in the "Étude" tab. */
  scope: ReactNode;
}) {
  const { t } = useTranslation("reliability");
  const ws = useDocWorkspace();
  const rcm = useRcmWorksheet(study, editable);
  const key = docLayoutKey(study.id, "rcm");
  const doc = useDocLayout<RcmWidgetKind>(key, defaultRcmLayout);
  const w = rcm.ws;
  const e = useRcmEditor({
    study,
    row: rcm.row,
    timeBasis: w?.time_basis ?? "",
    rpnThreshold: w?.rpn_threshold ?? 0,
    editable: rcm.canEdit,
    onSaved: rcm.saved,
    onDecide,
  });

  if (rcm.error != null && w == null) {
    return <ErrorState error={rcm.error} onRetry={rcm.retry} retrying={rcm.loading} />;
  }
  if (w == null) return <LoadingState />;

  const facts = rcmFacts(w);
  const cardTitle = (kind: RcmWidgetKind) => t(`rams.workspace.rcm.widget.${kind}`);
  /** A mode picked on a card: it becomes the selection of the panel, in place of a card's. */
  const pick = (itemId: number) => {
    rcm.select(itemId);
    doc.select([]);
  };

  const status = (
    <>
      {e?.unsaved ? (
        <StatusChip tone="neutral" label={t("rams.workspace.rcm.status.unsaved")} />
      ) : null}
      {e?.previewError != null ? (
        <StatusChip
          tone="danger"
          label={t("rams.workspace.rcm.status.previewError")}
          title={t("rams.rcm.previewError")}
        />
      ) : null}
      {e?.critical ? (
        <StatusChip
          tone="warning"
          label={t("rams.workspace.rcm.status.critical", {
            rpn: e.row.rpn,
            threshold: e.rpnThreshold,
          })}
        />
      ) : null}
    </>
  );

  const empty =
    w.rows.length === 0 ? (
      <div className="grid max-w-[377px] gap-f8 rounded-card bg-surface-1 shadow-card">
        <RcmNotices ws={w} />
        <RamsCallout
          tone="info"
          title={t("rams.rcm.emptyTitle")}
          action={
            <Button variant="outline" onClick={onGoFmeca}>
              {t("rams.rcm.toFmeca")}
            </Button>
          }
        >
          {t("rams.rcm.emptyBody")}
        </RamsCallout>
      </div>
    ) : null;

  const body = (kind: RcmWidgetKind): ReactNode => {
    if (kind === "summary") return <RcmSummary ws={w} facts={facts} />;
    if (kind === "tactics") {
      return (
        <RcmTactics
          counts={tacticCounts(w.rows)}
          decided={facts.decided}
          selectedTactic={rcm.row?.saved?.selected_tactic ?? null}
          onPick={pick}
        />
      );
    }
    if (!e) {
      return <p className="m-0 text-sm text-text-muted">{t("rams.workspace.rcm.noMode")}</p>;
    }
    return kind === "questions" ? <RcmQuestions e={e} /> : <RcmRecommendation e={e} />;
  };

  return (
    <DocPane<RcmWidgetKind>
      docKey={key}
      doc={doc}
      specs={RCM_WIDGETS}
      cards={RCM_WIDGET_KINDS.map((kind) => ({
        kind,
        icon: CARD_ICONS[kind],
        label: t(`rams.workspace.rcm.palette.${kind}`),
      }))}
      renderWidget={(wd) => ({
        title: cardTitle(wd.kind),
        body: <ControlsGuard>{body(wd.kind)}</ControlsGuard>,
      })}
      status={status}
      empty={empty}
      panel={
        <RcmPanel
          ws={w}
          row={rcm.row}
          editable={editable}
          scope={scope}
          doc={doc}
          cardTitle={cardTitle}
          onPick={pick}
        />
      }
      canvasLabel={t("rams.workspace.rcm.canvas")}
      canvasHelp={t("rams.workspace.rcm.canvasHelp")}
      editable={editable}
      fitSignal={ws.fitSignal}
      zoomSignal={ws.zoomSignal}
      hint={ws.hint}
      onHint={ws.onHint}
    />
  );
}
