/**
 * The "AMDEC" (FMECA) tab of the study workspace: the worksheet of ISO 14224 failure modes with
 * severity / occurrence / detection on the plant grids, the key figures, the criticality matrix and
 * the RPN ranking as cards on a canvas, with the rows, the observed modes to add, the rating grids
 * and the study scope in the panel on the right. A row selected anywhere (worksheet, bars or panel)
 * shows its inspector at the foot of the panel. Same data, commands and rights as the step this
 * replaced; the row form, the delete confirmation and the rating grids are the same dialogs.
 */
import { ChartBarDecreasing, Gauge, Grid3x3, Table2 } from "lucide-react";
import { type ReactNode } from "react";

import { FmecaItemDialog } from "@/components/reliability/study/FmecaItemDialog";
import { RatingScalesDialog } from "@/components/reliability/study/RatingScalesDialog";
import { RamsCallout } from "@/components/reliability/study/rams-ui";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { ErrorState, LoadingState } from "@/components/ui/data-state";
import { StatusChip } from "@/components/ui/status-chip";
import type { ReliabilityStudy } from "@/services/reliability-study-service";

import { ControlsGuard, DocPane } from "./DocPane";
import { FmecaPanel } from "./FmecaPanel";
import { useDocWorkspace } from "./doc-context";
import {
  FMECA_WIDGETS,
  FMECA_WIDGET_KINDS,
  type FmecaWidgetKind,
  defaultFmecaLayout,
  fmecaFacts,
} from "./fmeca-doc";
import {
  FmecaMatrix,
  FmecaPareto,
  FmecaSummary,
  FmecaWorksheetTable,
  useFmecaFormat,
} from "./fmeca-parts";
import { docLayoutKey, useDocLayout } from "./useDocLayout";
import { useFmecaWorksheet } from "./useFmecaWorksheet";

const CARD_ICONS: Record<FmecaWidgetKind, ReactNode> = {
  worksheet: <Table2 aria-hidden />,
  summary: <Gauge aria-hidden />,
  matrix: <Grid3x3 aria-hidden />,
  pareto: <ChartBarDecreasing aria-hidden />,
};

export function FmecaWorkspace({
  study,
  editable,
  onGoRcm,
  scope,
}: {
  study: ReliabilityStudy;
  /** The canvas layout (palette, notes, moving cards) can be changed. */
  editable: boolean;
  /** To the RCM decisions, once the worksheet has rows. */
  onGoRcm: () => void;
  /** The study's scope card, built by the page; shown in the "Étude" tab. */
  scope: ReactNode;
}) {
  const f = useFmecaFormat();
  const { t } = f;
  const ws = useDocWorkspace();
  const fm = useFmecaWorksheet(study);
  const key = docLayoutKey(study.id, "fmeca");
  const doc = useDocLayout<FmecaWidgetKind>(key, defaultFmecaLayout);
  const w = fm.ws;

  if (fm.error != null && w == null) {
    return <ErrorState error={fm.error} onRetry={fm.retry} retrying={fm.loading} />;
  }
  if (w == null) return <LoadingState />;

  const facts = fmecaFacts(w);
  const cardTitle = (kind: FmecaWidgetKind) => t(`rams.workspace.fmeca.widget.${kind}`);
  const classes = w.class_names.join(", ") || study.assets.map((a) => a.asset_code).join(", ");
  /** A row picked on a card: it becomes the selection of the panel, in place of a card's. */
  const pick = (itemId: number) => {
    fm.select(itemId);
    doc.select([]);
  };

  const status = (
    <>
      {facts.toReview > 0 ? (
        <StatusChip
          tone="attention"
          label={t("rams.fmeca.rowsToReview", { count: facts.toReview })}
          title={t("rams.fmeca.rowsToReviewBody")}
        />
      ) : null}
      {facts.critical > 0 ? (
        <StatusChip
          tone="warning"
          label={t("rams.workspace.fmeca.status.critical", { count: facts.critical })}
        />
      ) : facts.rated > 0 ? (
        <StatusChip tone="success" label={t("rams.workspace.fmeca.status.noneCritical")} />
      ) : null}
    </>
  );

  const empty =
    w.rows.length === 0 ? (
      <div className="max-w-[377px] rounded-card bg-surface-1 shadow-card">
        <RamsCallout tone="info" title={t("rams.fmeca.emptyTitle")}>
          {t("rams.fmeca.emptyBody")}
        </RamsCallout>
      </div>
    ) : null;

  const body = (kind: FmecaWidgetKind): ReactNode => {
    if (kind === "summary") return <FmecaSummary ws={w} facts={facts} f={f} />;
    if (kind === "matrix") return <FmecaMatrix ws={w} f={f} />;
    if (kind === "pareto") {
      return <FmecaPareto ws={w} f={f} selectedId={fm.selectedId} onPick={pick} />;
    }
    return (
      <FmecaWorksheetTable
        ws={w}
        f={f}
        fm={fm}
        label={t("rams.fmeca.title", { classes })}
        onPick={pick}
      />
    );
  };

  return (
    <>
      <DocPane<FmecaWidgetKind>
        docKey={key}
        doc={doc}
        specs={FMECA_WIDGETS}
        cards={FMECA_WIDGET_KINDS.map((kind) => ({
          kind,
          icon: CARD_ICONS[kind],
          label: t(`rams.workspace.fmeca.palette.${kind}`),
        }))}
        renderWidget={(wd) => ({
          title: cardTitle(wd.kind),
          body: <ControlsGuard>{body(wd.kind)}</ControlsGuard>,
        })}
        status={status}
        empty={empty}
        panel={
          <FmecaPanel
            ws={w}
            f={f}
            fm={fm}
            editable={editable}
            scope={scope}
            doc={doc}
            cardTitle={cardTitle}
            onPick={pick}
            onGoRcm={onGoRcm}
          />
        }
        canvasLabel={t("rams.workspace.fmeca.canvas")}
        canvasHelp={t("rams.workspace.fmeca.canvasHelp")}
        editable={editable}
        fitSignal={ws.fitSignal}
        zoomSignal={ws.zoomSignal}
        hint={ws.hint}
        onHint={ws.onHint}
      />
      {fm.draft ? (
        <FmecaItemDialog
          open
          onOpenChange={(o) => !o && fm.closeDraft()}
          studyId={study.id}
          worksheet={w}
          draft={fm.draft}
          onSaved={fm.saved}
        />
      ) : null}
      <ConfirmDialog
        open={fm.deleteTarget != null}
        onOpenChange={(o) => !o && fm.cancelDelete()}
        description={t("rams.fmeca.deleteConfirm", { mode: fm.deleteTarget?.mode_label ?? "" })}
        confirmLabel={t("rams.fmeca.deleteAction")}
        destructive
        onConfirm={fm.confirmDelete}
      />
      <RatingScalesDialog
        open={fm.scalesOpen}
        onOpenChange={fm.setScalesOpen}
        scales={w.scales}
        editable={false}
        onSaved={fm.retry}
      />
    </>
  );
}
