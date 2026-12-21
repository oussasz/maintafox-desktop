/**
 * The "Qualité des données" tab of the study workspace: the failure and suspension records of the
 * study (with include / exclude and the reason kept in the history), the retained figures with the
 * way on to the next analysis, the data checks and the strip of the records over the study period
 * are cards on a canvas; the records, the checks, the history and the study scope are in the panel
 * on the right. A record selected anywhere (table, timeline or panel) shows its facts at the foot
 * of the panel. The dataset belongs to the page, which passes it with `onChanged`; same command,
 * rights and rules as the step this replaced.
 */
import { CalendarRange, Gauge, ListChecks, Table2 } from "lucide-react";
import { type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { StatusChip } from "@/components/ui/status-chip";
import type { StudyDataset } from "@/services/reliability-study-service";

import { DataPanel } from "./DataPanel";
import { ControlsGuard, DocPane } from "./DocPane";
import {
  DATA_WIDGETS,
  DATA_WIDGET_KINDS,
  type DataWidgetKind,
  checksToCorrect,
  defaultDataLayout,
} from "./data-doc";
import {
  ChecksList,
  ExcludeDialog,
  RecordsCard,
  RetainedFigures,
  TimelineStrip,
} from "./data-parts";
import { useDocWorkspace } from "./doc-context";
import { useDataRecords } from "./useDataRecords";
import { docLayoutKey, useDocLayout } from "./useDocLayout";

const CARD_ICONS: Record<DataWidgetKind, ReactNode> = {
  records: <Table2 aria-hidden />,
  retained: <Gauge aria-hidden />,
  checks: <ListChecks aria-hidden />,
  timeline: <CalendarRange aria-hidden />,
};

export function DataWorkspace({
  dataset,
  editable,
  onChanged,
  onNext,
  nextLabel,
  scope,
}: {
  dataset: StudyDataset;
  /** Records can be used or left out and the canvas layout changed. */
  editable: boolean;
  onChanged: (d: StudyDataset) => void;
  onNext: () => void;
  /** Names the analysis the data hands over to (the study's method); default: life analysis. */
  nextLabel?: string;
  /** The study's scope card, built by the page; shown in the "Étude" tab. */
  scope: ReactNode;
}) {
  const { t } = useTranslation("reliability");
  const ws = useDocWorkspace();
  const rec = useDataRecords({ dataset, editable, onChanged });
  const key = docLayoutKey(dataset.study.id, "data");
  const doc = useDocLayout<DataWidgetKind>(key, defaultDataLayout);

  const toCorrect = checksToCorrect(dataset.checks);
  const cardTitle = (kind: DataWidgetKind) => t(`rams.workspace.data.widget.${kind}`);
  /** A record picked on a card: it becomes the selection of the panel, in place of a card's. */
  const pick = (recordKey: string) => {
    rec.select(recordKey);
    doc.select([]);
  };

  const status =
    toCorrect > 0 ? (
      <StatusChip
        tone="warning"
        label={t("rams.workspace.data.status.toCorrect", { count: toCorrect })}
      />
    ) : null;

  const body = (kind: DataWidgetKind): ReactNode => {
    if (kind === "retained") {
      return <RetainedFigures dataset={dataset} onNext={onNext} nextLabel={nextLabel} />;
    }
    if (kind === "checks") return <ChecksList dataset={dataset} rec={rec} />;
    if (kind === "timeline") {
      return <TimelineStrip dataset={dataset} selectedKey={rec.selectedKey} onPick={pick} />;
    }
    return <RecordsCard dataset={dataset} rec={rec} onPick={pick} />;
  };

  return (
    <>
      <DocPane<DataWidgetKind>
        docKey={key}
        doc={doc}
        specs={DATA_WIDGETS}
        cards={DATA_WIDGET_KINDS.map((kind) => ({
          kind,
          icon: CARD_ICONS[kind],
          label: t(`rams.workspace.data.palette.${kind}`),
        }))}
        renderWidget={(wd) => ({
          // The checks card says how many checks ask for a correction.
          title:
            wd.kind === "checks" && toCorrect > 0
              ? t("rams.workspace.data.checksTitle", { count: toCorrect })
              : cardTitle(wd.kind),
          body: <ControlsGuard>{body(wd.kind)}</ControlsGuard>,
        })}
        status={status}
        panel={
          <DataPanel
            dataset={dataset}
            rec={rec}
            editable={editable}
            scope={scope}
            doc={doc}
            cardTitle={cardTitle}
            onPick={pick}
          />
        }
        canvasLabel={t("rams.workspace.data.canvas")}
        canvasHelp={t("rams.workspace.data.canvasHelp")}
        editable={editable}
        fitSignal={ws.fitSignal}
        zoomSignal={ws.zoomSignal}
        hint={ws.hint}
        onHint={ws.onHint}
      />
      <ExcludeDialog rec={rec} />
    </>
  );
}
