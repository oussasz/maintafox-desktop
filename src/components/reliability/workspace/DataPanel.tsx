/**
 * Right panel of the data canvas: the records in a compact grid (Registres, with the same filter as
 * the records card), the data checks with their correction actions (Contrôles, so taking the checks
 * card off the canvas never hides them), the history of the choices made on the records
 * (Historique) and the study's scope (Étude). The record selected on the canvas, in the grid or on
 * the timeline has its facts and its include / exclude button at the foot of the panel, in place of
 * the selected card's inspector.
 */
import { type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import { StatusChip } from "@/components/ui/status-chip";
import { useFormatters } from "@/hooks/use-formatters";
import { cn } from "@/lib/utils";
import type { StudyDataset, StudyRecord } from "@/services/reliability-study-service";

import { DocPanel } from "./DocPanel";
import { type DataWidgetKind, isToCheck, recordName } from "./data-doc";
import {
  ChecksList,
  HistoryList,
  RecordFilterChips,
  useAgeUnit,
  useRecordTexts,
  useToggleBlocker,
} from "./data-parts";
import type { DataRecordsState } from "./useDataRecords";
import type { DocLayoutState } from "./useDocLayout";
import { type Col, Grid } from "./workspace-grid";

interface Line {
  id: string;
  r: StudyRecord;
}

function Records({
  dataset,
  rec,
  onPick,
}: {
  dataset: StudyDataset;
  rec: DataRecordsState;
  onPick: (key: string) => void;
}) {
  const { t } = useTranslation("reliability");
  const { formatNumber } = useFormatters();
  const unit = useAgeUnit(dataset);
  const cols: Col<Line>[] = [
    {
      key: "record",
      header: t("rams.workspace.data.panel.colRecord"),
      cell: ({ r }) => (
        <span
          className={cn(!r.included && "text-text-muted line-through")}
          title={`${recordName(r)} · ${r.asset_code}`}
        >
          {recordName(r)}
        </span>
      ),
    },
    {
      key: "type",
      header: t("rams.data.colType"),
      width: 124,
      cell: ({ r }) => (
        <StatusChip
          tone={isToCheck(r) ? "warning" : r.kind === "failure" ? "danger" : "neutral"}
          label={t(`rams.data.kind.${r.kind}`)}
          title={isToCheck(r) ? t("rams.data.toCheck") : undefined}
        />
      ),
    },
    {
      key: "age",
      header: t("rams.data.colAge", { unit }),
      numeric: true,
      width: 64,
      cell: ({ r }) => (
        <span className="font-mono text-xs">
          {r.age_hours == null ? "—" : formatNumber(Math.round(r.age_hours))}
        </span>
      ),
    },
  ];
  const rows: Line[] = rec.filtered.map((r) => ({ id: r.key, r }));
  return (
    <div className="grid gap-f8 pb-f8">
      <div className="px-f13 pt-f8">
        <RecordFilterChips dataset={dataset} rec={rec} />
      </div>
      <Grid<Line>
        cols={cols}
        rows={rows}
        selected={new Set(rec.selectedKey == null ? [] : [rec.selectedKey])}
        onPick={onPick}
        empty={t("rams.data.emptyTitle")}
      />
    </div>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[96px_minmax(0,1fr)] items-center gap-x-f8">
      <dt className="text-text-muted">{label}</dt>
      <dd className="m-0 min-w-0 text-text-secondary">{children}</dd>
    </div>
  );
}

/** The selected record: when, how old, coded how, and the button that uses it or leaves it out. */
function RecordInspector({
  dataset,
  rec,
  r,
}: {
  dataset: StudyDataset;
  rec: DataRecordsState;
  r: StudyRecord;
}) {
  const { t } = useTranslation("reliability");
  const { formatNumber, formatDateTime } = useFormatters();
  const unit = useAgeUnit(dataset);
  const describe = useRecordTexts();
  const blocker = useToggleBlocker();
  const { timeSource, coding, typeNote } = describe(r);
  return (
    <div className="grid gap-f8">
      <div className="flex items-start justify-between gap-f8">
        <span className="min-w-0 text-sm font-semibold text-text-primary">
          {recordName(r)} · <span className="font-mono">{r.asset_code}</span>
        </span>
        <StatusChip
          tone={r.kind === "failure" ? "danger" : "neutral"}
          label={t(`rams.data.kind.${r.kind}`)}
        />
      </div>
      <dl className="m-0 grid gap-f5 text-xs">
        <Fact label={t("rams.data.colEventAt")}>
          {formatDateTime(r.event_at)} ({timeSource})
        </Fact>
        <Fact label={t("rams.data.colRestored")}>
          {r.restored_at ? formatDateTime(r.restored_at) : "—"}
        </Fact>
        <Fact label={t("rams.data.colAge", { unit })}>
          <span className="font-mono">
            {r.age_hours == null ? "—" : formatNumber(Math.round(r.age_hours))}
          </span>
        </Fact>
        <Fact label={t("rams.data.colCoding")}>{coding}</Fact>
        {typeNote ? <Fact label={t("rams.data.colType")}>{typeNote}</Fact> : null}
      </dl>
      <Button
        variant="outline"
        disabled={!rec.canToggle(r)}
        title={blocker(rec, r)}
        onClick={() => rec.toggle(r)}
      >
        {r.included
          ? t("rams.data.excludeAction")
          : t("rams.workspace.data.inspector.includeAction")}
      </Button>
    </div>
  );
}

export function DataPanel({
  dataset,
  rec,
  editable,
  scope,
  doc,
  cardTitle,
  onPick,
}: {
  dataset: StudyDataset;
  rec: DataRecordsState;
  /** The canvas layout can be changed. */
  editable: boolean;
  /** The study's scope card (period, failure mode, age basis), built by the page. */
  scope: ReactNode;
  doc: DocLayoutState<DataWidgetKind>;
  cardTitle: (kind: DataWidgetKind) => string;
  onPick: (key: string) => void;
}) {
  const { t } = useTranslation("reliability");
  return (
    <DocPanel
      doc={doc}
      editable={editable}
      cardTitle={cardTitle}
      // A card selected on the canvas keeps its own inspector (to take it off); otherwise the
      // selected record has the foot of the panel.
      inspector={
        rec.selected && doc.selection.length === 0 ? (
          <RecordInspector dataset={dataset} rec={rec} r={rec.selected} />
        ) : undefined
      }
      tabs={[
        {
          key: "records",
          label: t("rams.workspace.data.panel.records"),
          body: <Records dataset={dataset} rec={rec} onPick={onPick} />,
        },
        {
          key: "checks",
          label: t("rams.workspace.data.panel.checks"),
          body: (
            <div className="p-f13">
              <ChecksList dataset={dataset} rec={rec} />
            </div>
          ),
        },
        {
          key: "history",
          label: t("rams.workspace.data.panel.history"),
          body: (
            <div className="p-f13">
              <HistoryList dataset={dataset} />
            </div>
          ),
        },
        {
          key: "study",
          label: t("rams.workspace.data.panel.study"),
          body: <div className="p-f13">{scope}</div>,
        },
      ]}
    />
  );
}
