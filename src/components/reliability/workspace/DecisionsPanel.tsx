/**
 * Right panel of the decisions canvas: the register in a compact grid (Décisions, with the button
 * that records a new decision and the read-only note) and the study's scope (Étude). The decision
 * selected on the canvas or in the grid has its facts and its action buttons at the foot of the
 * panel, in place of the selected card's inspector.
 */
import { ClipboardCheck } from "lucide-react";
import { type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { RamsReadOnlyNote } from "@/components/reliability/study/rams-ui";
import { Button } from "@/components/ui/button";
import { StatusChip } from "@/components/ui/status-chip";
import { mfLayout } from "@/design-system/tokens";
import { RELIABILITY_DECISION_STATUS_TONE, toneOf } from "@/design-system/tone";
import { cn } from "@/lib/utils";
import type { StudyDecision } from "@/services/reliability-study-service";
import { P } from "@shared/rbac/permissions.generated";

import { DocPanel } from "./DocPanel";
import { type DecisionsWidgetKind, statusKey } from "./decisions-doc";
import { DecisionActionsRow, DecisionFacts } from "./decisions-parts";
import type { DecisionsRegisterState } from "./useDecisionsRegister";
import type { DocLayoutState } from "./useDocLayout";
import { type Col, Grid } from "./workspace-grid";

interface Line {
  id: string;
  d: StudyDecision;
}

function Decisions({
  reg,
  onPick,
  onRecord,
}: {
  reg: DecisionsRegisterState;
  onPick: (id: number) => void;
  onRecord: () => void;
}) {
  const { t } = useTranslation("reliability");
  const { reasonFor } = reg;
  const { can, study } = reg.rights;
  const cols: Col<Line>[] = [
    {
      key: "decision",
      header: t("rams.decisions.colDecision"),
      cell: ({ d }) => (
        <span title={d.title} className={cn(d.id === reg.selectedId && "font-medium")}>
          {d.title}
        </span>
      ),
    },
    {
      key: "status",
      header: t("rams.decisions.colStatus"),
      width: 136,
      cell: ({ d }) => (
        <StatusChip
          tone={toneOf(RELIABILITY_DECISION_STATUS_TONE, d.status)}
          flow="decision"
          code={d.status}
          label={t(`rams.decisions.status.${statusKey(d)}`)}
        />
      ),
    },
    {
      key: "asset",
      header: t("rams.data.colAsset"),
      width: 72,
      cell: ({ d }) => <span className="font-mono text-xs">{d.asset_code ?? "—"}</span>,
    },
  ];
  const rows: Line[] = (reg.rows ?? []).map((d) => ({ id: String(d.id), d }));
  return (
    <div className="grid gap-f8 pb-f8">
      <div className="grid gap-f8 px-f13 pt-f8">
        {study.status === "active" ? (
          <div>
            <Button
              className={mfLayout.primaryAction}
              disabled={!can(P.RAM_ANALYZE)}
              title={reasonFor(P.RAM_ANALYZE)}
              onClick={onRecord}
            >
              <ClipboardCheck aria-hidden />
              {t("rams.study.recordDecision")}
            </Button>
          </div>
        ) : null}
        {!can(P.RAM_MANAGE) && study.status === "active" ? (
          <RamsReadOnlyNote right={P.RAM_MANAGE} />
        ) : null}
      </div>
      <Grid<Line>
        cols={cols}
        rows={rows}
        selected={new Set(reg.selectedId == null ? [] : [String(reg.selectedId)])}
        onPick={(id) => onPick(Number(id))}
        empty={t("rams.decisions.emptyTitle")}
        label={t("rams.decisions.title")}
      />
    </div>
  );
}

/** The selected decision: its facts, then the buttons the person is offered on it. */
function DecisionInspector({
  reg,
  d,
  onRevise,
}: {
  reg: DecisionsRegisterState;
  d: StudyDecision;
  onRevise: (d: StudyDecision) => void;
}) {
  return (
    <div className="grid gap-f8">
      <div className="max-h-[38vh] overflow-auto">
        <DecisionFacts d={d} />
      </div>
      <DecisionActionsRow reg={reg} d={d} onRevise={onRevise} />
    </div>
  );
}

export function DecisionsPanel({
  reg,
  editable,
  scope,
  doc,
  cardTitle,
  onPick,
  onRecord,
  onRevise,
}: {
  reg: DecisionsRegisterState;
  /** The canvas layout can be changed. */
  editable: boolean;
  /** The study's scope card (period, failure mode, age basis), built by the page. */
  scope: ReactNode;
  doc: DocLayoutState<DecisionsWidgetKind>;
  cardTitle: (kind: DecisionsWidgetKind) => string;
  onPick: (id: number) => void;
  onRecord: () => void;
  onRevise: (d: StudyDecision) => void;
}) {
  const { t } = useTranslation("reliability");
  return (
    <DocPanel
      doc={doc}
      editable={editable}
      cardTitle={cardTitle}
      // A card selected on the canvas keeps its own inspector (to take it off); otherwise the
      // selected decision has the foot of the panel.
      inspector={
        reg.selected && doc.selection.length === 0 ? (
          <DecisionInspector reg={reg} d={reg.selected} onRevise={onRevise} />
        ) : undefined
      }
      tabs={[
        {
          key: "decisions",
          label: t("rams.workspace.decisions.panel.decisions"),
          body: <Decisions reg={reg} onPick={onPick} onRecord={onRecord} />,
        },
        {
          key: "study",
          label: t("rams.workspace.decisions.panel.study"),
          body: <div className="p-f13">{scope}</div>,
        },
      ]}
    />
  );
}
