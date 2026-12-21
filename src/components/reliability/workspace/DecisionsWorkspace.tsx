/**
 * The "Décisions" tab of the study workspace: the decision register of the study. The board of the
 * decisions by status, the counts and the measured effects are cards on a canvas; the register
 * grid, the button that records a decision and the study scope are in the panel on the right. A
 * decision selected anywhere (a tile of the board, a bar of the effects, a row of the grid) shows
 * its facts and its action buttons at the foot of the panel. The approve / apply confirmations and
 * the reject / withdraw reason are asked here. Same commands, rights and four-eyes rules as the
 * step this replaced (`decisions-doc.ts`); recording and editing a decision stay with the page
 * (`onRecord`, `onRevise`), which reloads the register through `version`.
 */
import { ChartBarDecreasing, Gauge, SquareKanban } from "lucide-react";
import { type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { ErrorState, LoadingState } from "@/components/ui/data-state";
import { EmptyState } from "@/components/ui/empty-state";
import { StatusChip } from "@/components/ui/status-chip";
import type { ReliabilityStudy, StudyDecision } from "@/services/reliability-study-service";

import { DecisionsPanel } from "./DecisionsPanel";
import { ControlsGuard, DocPane } from "./DocPane";
import {
  DECISIONS_WIDGETS,
  DECISIONS_WIDGET_KINDS,
  type DecisionsWidgetKind,
  decisionCounts,
  defaultDecisionsLayout,
} from "./decisions-doc";
import {
  DecisionDialogs,
  DecisionsBoard,
  DecisionsEffects,
  DecisionsSummary,
} from "./decisions-parts";
import { useDocWorkspace } from "./doc-context";
import { useDecisionsRegister } from "./useDecisionsRegister";
import { docLayoutKey, useDocLayout } from "./useDocLayout";

const CARD_ICONS: Record<DecisionsWidgetKind, ReactNode> = {
  board: <SquareKanban aria-hidden />,
  summary: <Gauge aria-hidden />,
  effects: <ChartBarDecreasing aria-hidden />,
};

export function DecisionsWorkspace({
  study,
  version,
  editable,
  onRecord,
  onRevise,
  scope,
}: {
  study: ReliabilityStudy;
  /** Reloads the register when it changes. */
  version: number;
  /** The canvas layout can be changed. */
  editable: boolean;
  onRecord: () => void;
  /** Edit a proposed decision (its proposer): opens the decision dialog on it. */
  onRevise: (d: StudyDecision) => void;
  /** The study's scope card, built by the page; shown in the "Étude" tab. */
  scope: ReactNode;
}) {
  const { t } = useTranslation("reliability");
  const ws = useDocWorkspace();
  const reg = useDecisionsRegister({ study, version });
  const key = docLayoutKey(study.id, "decisions");
  const doc = useDocLayout<DecisionsWidgetKind>(key, defaultDecisionsLayout);

  if (reg.error != null && reg.rows == null) {
    return <ErrorState error={reg.error} onRetry={() => void reg.load()} retrying={reg.loading} />;
  }
  if (reg.rows == null) return <LoadingState />;

  const cardTitle = (kind: DecisionsWidgetKind) => t(`rams.workspace.decisions.widget.${kind}`);
  /** A decision picked on a card: it becomes the selection of the panel, in place of a card's. */
  const pick = (id: number) => {
    reg.select(id);
    doc.select([]);
  };

  const n = decisionCounts(reg.rights, reg.rows);
  const status = (
    <>
      {n.awaitingMe > 0 ? (
        <StatusChip
          tone="attention"
          label={t("rams.workspace.decisions.status.awaitingMe", { count: n.awaitingMe })}
        />
      ) : null}
      {n.syncRefused > 0 ? (
        <StatusChip
          tone="danger"
          label={t("rams.workspace.decisions.status.syncRefused", { count: n.syncRefused })}
          title={t("rams.decisions.syncRefusedHint")}
        />
      ) : null}
    </>
  );

  const empty =
    reg.rows.length === 0 ? (
      <div className="max-w-[377px] rounded-card bg-surface-1 shadow-card">
        <EmptyState
          title={t("rams.decisions.emptyTitle")}
          description={t("rams.decisions.emptyBody")}
        />
      </div>
    ) : null;

  const body = (kind: DecisionsWidgetKind): ReactNode => {
    if (kind === "summary") return <DecisionsSummary reg={reg} />;
    if (kind === "effects") return <DecisionsEffects reg={reg} onPick={pick} />;
    return <DecisionsBoard reg={reg} onPick={pick} />;
  };

  return (
    <>
      <DocPane<DecisionsWidgetKind>
        docKey={key}
        doc={doc}
        specs={DECISIONS_WIDGETS}
        cards={DECISIONS_WIDGET_KINDS.map((kind) => ({
          kind,
          icon: CARD_ICONS[kind],
          label: t(`rams.workspace.decisions.palette.${kind}`),
        }))}
        renderWidget={(wd) => ({
          title: cardTitle(wd.kind),
          body: <ControlsGuard>{body(wd.kind)}</ControlsGuard>,
        })}
        status={status}
        empty={empty}
        panel={
          <DecisionsPanel
            reg={reg}
            editable={editable}
            scope={scope}
            doc={doc}
            cardTitle={cardTitle}
            onPick={pick}
            onRecord={onRecord}
            onRevise={onRevise}
          />
        }
        canvasLabel={t("rams.workspace.decisions.canvas")}
        canvasHelp={t("rams.workspace.decisions.canvasHelp")}
        editable={editable}
        fitSignal={ws.fitSignal}
        zoomSignal={ws.zoomSignal}
        hint={ws.hint}
        onHint={ws.onHint}
      />
      <DecisionDialogs reg={reg} />
    </>
  );
}
