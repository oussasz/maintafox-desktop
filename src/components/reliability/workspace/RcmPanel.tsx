/**
 * Right panel of the RCM canvas: the FMECA modes in a compact grid (Modes), with the notices about
 * the plant grids and the rows still to rate at the top, and the study's scope (Étude). The mode
 * selected on the canvas, in the bars or in the grid has its short facts at the foot of the panel,
 * in place of the selected card's inspector.
 */
import { type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { StatusChip } from "@/components/ui/status-chip";
import type { RcmRow, RcmWorksheet } from "@/services/reliability-model-service";

import { DocPanel } from "./DocPanel";
import { type RcmWidgetKind, isCritical, rcmModeName, rcmRowLabel } from "./rcm-doc";
import { RcmNotices, TacticChip } from "./rcm-parts";
import type { DocLayoutState } from "./useDocLayout";
import { type Col, Grid } from "./workspace-grid";

interface Line {
  id: string;
  r: RcmRow;
}

function Modes({
  ws,
  selectedId,
  onPick,
}: {
  ws: RcmWorksheet;
  selectedId: number | null;
  onPick: (itemId: number) => void;
}) {
  const { t } = useTranslation("reliability");
  const cols: Col<Line>[] = [
    {
      key: "element",
      header: t("rams.fmeca.colElement"),
      cell: ({ r }) => <span title={rcmModeName(r)}>{rcmRowLabel(r) || "—"}</span>,
    },
    {
      key: "mode",
      header: t("rams.workspace.fmeca.panel.colMode"),
      width: 56,
      cell: ({ r }) => (
        <span className="font-mono text-xs" title={r.mode_label ?? ""}>
          {r.mode_code}
        </span>
      ),
    },
    {
      key: "rpn",
      header: t("rams.fmeca.colRpn"),
      numeric: true,
      width: 48,
      cell: ({ r }) => (
        <span
          className={isCritical(r, ws.rpn_threshold) ? "font-semibold text-tone-warning-fg" : ""}
          title={t("rams.workspace.rcm.inspector.rpnValue", {
            rpn: r.rpn,
            threshold: ws.rpn_threshold,
          })}
        >
          {r.rpn}
        </span>
      ),
    },
    {
      key: "tactic",
      header: t("rams.workspace.rcm.panel.colTactic"),
      width: 112,
      cell: ({ r }) => <TacticChip tactic={r.saved?.selected_tactic ?? null} />,
    },
  ];
  const rows: Line[] = ws.rows.map((r) => ({ id: String(r.item_id), r }));
  return (
    <div className="grid gap-f8 pb-f8">
      {ws.grids_review || ws.rows_to_review > 0 ? (
        // Always in view here, whether or not the key figures card is on the canvas.
        <div className="px-f13 pt-f8">
          <RcmNotices ws={ws} />
        </div>
      ) : null}
      <Grid<Line>
        cols={cols}
        rows={rows}
        selected={new Set(selectedId == null ? [] : [String(selectedId)])}
        onPick={(id) => onPick(Number(id))}
        empty={t("rams.rcm.emptyTitle")}
        label={t("rams.workspace.rcm.panel.modes")}
      />
    </div>
  );
}

/** The selected mode: its element, its mode, its RPN against the plant threshold, its tactic. */
function ModeInspector({ ws, r }: { ws: RcmWorksheet; r: RcmRow }) {
  const { t } = useTranslation("reliability");
  const critical = isCritical(r, ws.rpn_threshold);
  return (
    <div className="grid gap-f8">
      <div className="flex items-start justify-between gap-f8">
        <span className="min-w-0 text-sm font-semibold text-text-primary">
          {rcmModeName(r) || "—"}
        </span>
        <StatusChip
          tone={critical ? "warning" : "neutral"}
          label={t("rams.rcm.rpn", { rpn: r.rpn })}
          title={t("rams.workspace.rcm.inspector.rpnValue", {
            rpn: r.rpn,
            threshold: ws.rpn_threshold,
          })}
        />
      </div>
      <dl className="m-0 grid gap-f5 text-xs">
        <Fact label={t("rams.fmeca.colElement")}>{r.component_label || "—"}</Fact>
        <Fact label={t("rams.fmeca.colMode")}>
          <span className="font-mono">{r.mode_code}</span> {r.mode_label}
        </Fact>
        <Fact label={t("rams.workspace.rcm.inspector.rpn")}>
          {t("rams.workspace.rcm.inspector.rpnValue", {
            rpn: r.rpn,
            threshold: ws.rpn_threshold,
          })}
        </Fact>
        <Fact label={t("rams.workspace.rcm.panel.colTactic")}>
          <TacticChip tactic={r.saved?.selected_tactic ?? null} />
        </Fact>
        {r.decision_status ? (
          <Fact label={t("rams.workspace.rcm.inspector.decision")}>
            {t(`rams.decisions.status.${r.decision_status}`)}
          </Fact>
        ) : null}
      </dl>
    </div>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[96px_minmax(0,1fr)] items-center gap-x-f8">
      <dt className="text-text-muted">{label}</dt>
      <dd className="m-0 text-text-secondary">{children}</dd>
    </div>
  );
}

export function RcmPanel({
  ws,
  row,
  editable,
  scope,
  doc,
  cardTitle,
  onPick,
}: {
  ws: RcmWorksheet;
  /** The selected mode (none while the worksheet is empty). */
  row: RcmRow | null;
  /** The canvas layout can be changed. */
  editable: boolean;
  /** The study's scope card (period, failure mode, age basis), built by the page. */
  scope: ReactNode;
  doc: DocLayoutState<RcmWidgetKind>;
  cardTitle: (kind: RcmWidgetKind) => string;
  onPick: (itemId: number) => void;
}) {
  const { t } = useTranslation("reliability");
  return (
    <DocPanel
      doc={doc}
      editable={editable}
      cardTitle={cardTitle}
      // A card selected on the canvas keeps its own inspector (to take it off); otherwise the
      // selected mode has the foot of the panel.
      inspector={row && doc.selection.length === 0 ? <ModeInspector ws={ws} r={row} /> : undefined}
      tabs={[
        {
          key: "modes",
          label: t("rams.workspace.rcm.panel.modes"),
          body: <Modes ws={ws} selectedId={row?.item_id ?? null} onPick={onPick} />,
        },
        {
          key: "study",
          label: t("rams.workspace.rcm.panel.study"),
          body: <div className="p-f13">{scope}</div>,
        },
      ]}
    />
  );
}
