/**
 * Right panel of the FMECA canvas: the rows in a compact grid (Lignes), the observed modes to add
 * (Propositions), the rating grids and the plant threshold (Échelles) and the study's scope
 * (Étude). The row selected on the canvas, in the bars or in the grid has its inspector at the
 * foot of the panel, in place of the selected card's.
 */
import { ArrowRight, Pencil, Plus, SlidersHorizontal, Trash2 } from "lucide-react";
import { type ReactNode } from "react";

import {
  RamsCallout,
  RamsReadOnlyNote,
  useRamsRight,
} from "@/components/reliability/study/rams-ui";
import { Button } from "@/components/ui/button";
import { mfLayout } from "@/design-system/tokens";
import type { FmecaRow, FmecaWorksheet } from "@/services/reliability-model-service";
import { P } from "@shared/rbac/permissions.generated";

import { DocPanel } from "./DocPanel";
import {
  type FmecaWidgetKind,
  blankDraft,
  draftFromProposal,
  draftFromRow,
  rowIsLinked,
  rowTitle,
} from "./fmeca-doc";
import { ActionChip, type FmecaFormat, RpnChip, levelLabel, occurrenceTitle } from "./fmeca-parts";
import type { DocLayoutState } from "./useDocLayout";
import type { FmecaState } from "./useFmecaWorksheet";
import { type Col, Grid } from "./workspace-grid";

interface Line {
  id: string;
  r: FmecaRow;
}

function Lines({
  ws,
  f,
  fm,
  onPick,
  onGoRcm,
}: {
  ws: FmecaWorksheet;
  f: FmecaFormat;
  fm: FmecaState;
  onPick: (itemId: number) => void;
  onGoRcm: () => void;
}) {
  const { t } = f;
  const { can, reasonFor } = useRamsRight();
  const cols: Col<Line>[] = [
    {
      key: "element",
      header: t("rams.fmeca.colElement"),
      cell: ({ r }) => <span title={rowTitle(r)}>{r.component_label || "—"}</span>,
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
      key: "s",
      header: t("rams.fmeca.colS"),
      numeric: true,
      width: 30,
      cell: ({ r }) => r.severity,
    },
    {
      key: "o",
      header: t("rams.fmeca.colO"),
      numeric: true,
      width: 30,
      cell: ({ r }) => r.occurrence,
    },
    {
      key: "d",
      header: t("rams.fmeca.colD"),
      numeric: true,
      width: 30,
      cell: ({ r }) => r.detectability,
    },
    {
      key: "rpn",
      header: t("rams.fmeca.colRpn"),
      numeric: true,
      width: 92,
      cell: ({ r }) => <RpnChip r={r} f={f} />,
    },
  ];
  const rows: Line[] = ws.rows.map((r) => ({ id: String(r.item_id), r }));
  return (
    <div className="grid gap-f8 pb-f8">
      {ws.scales.review ? (
        // RPN and zones come from substitute grids until they are reviewed: always in view here,
        // whether or not the key figures card is on the canvas.
        <div className="px-f13 pt-f8">
          <RamsCallout tone="attention" title={t("rams.scales.substituteTitle")}>
            {t("rams.scales.substituteBody")}
          </RamsCallout>
        </div>
      ) : null}
      {fm.canEdit && !can(P.RAM_ANALYZE) ? (
        <div className="px-f13 pt-f8">
          <RamsReadOnlyNote right={P.RAM_ANALYZE} />
        </div>
      ) : null}
      <Grid<Line>
        cols={cols}
        rows={rows}
        selected={new Set(fm.selectedId == null ? [] : [String(fm.selectedId)])}
        onPick={(id) => onPick(Number(id))}
        empty={t("rams.fmeca.emptyTitle")}
      />
      {ws.rows_to_review > 0 ? (
        <div className="px-f13">
          <RamsCallout
            tone="attention"
            title={t("rams.fmeca.rowsToReview", { count: ws.rows_to_review })}
          >
            {t("rams.fmeca.rowsToReviewBody")}
          </RamsCallout>
        </div>
      ) : null}
      <div className="flex flex-wrap justify-between gap-f8 px-f13">
        {fm.canEdit ? (
          <Button
            variant="outline"
            disabled={!can(P.RAM_ANALYZE)}
            title={reasonFor(P.RAM_ANALYZE)}
            onClick={() => fm.openDraft(blankDraft())}
          >
            <Plus aria-hidden />
            {t("rams.fmeca.addOther")}
          </Button>
        ) : (
          <span />
        )}
        <Button
          className={mfLayout.primaryAction}
          onClick={onGoRcm}
          disabled={ws.rows.length === 0}
        >
          {t("rams.fmeca.toRcm")}
          <ArrowRight aria-hidden />
        </Button>
      </div>
    </div>
  );
}

function Proposals({ ws, f, fm }: { ws: FmecaWorksheet; f: FmecaFormat; fm: FmecaState }) {
  const { t, basisText } = f;
  const { can, reasonFor } = useRamsRight();
  return (
    <div className="grid gap-f8 p-f13">
      <p className="m-0 text-xs text-text-muted">{t("rams.fmeca.proposalsHint")}</p>
      {ws.proposals.length === 0 ? (
        <p className="m-0 text-sm text-text-muted">{t("rams.fmeca.noProposals")}</p>
      ) : (
        <ul className="m-0 grid list-none gap-f8 p-0">
          {ws.proposals.map((p) => (
            <li
              key={p.failure_mode_id}
              className="flex flex-wrap items-center justify-between gap-f8 rounded-tile border border-surface-border px-f8 py-f5"
            >
              <div className="min-w-0">
                <p className="m-0 text-sm font-medium text-text-primary">
                  <span className="font-mono text-xs">{p.code}</span> {p.label}
                </p>
                <p className="m-0 text-xs text-text-muted">
                  {t("rams.fmeca.proposalCounts", {
                    period: p.failures_in_period,
                    classCount: p.failures_on_class,
                  })}{" "}
                  · {t("rams.fmeca.proposedO", { score: p.occurrence.score })} —{" "}
                  {basisText(p.occurrence)}
                </p>
              </div>
              {fm.canEdit ? (
                <Button
                  variant="outline"
                  disabled={!can(P.RAM_ANALYZE)}
                  title={reasonFor(P.RAM_ANALYZE)}
                  onClick={() => fm.openDraft(draftFromProposal(p))}
                >
                  <Plus aria-hidden />
                  {t("rams.fmeca.add")}
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Scales({ ws, f, fm }: { ws: FmecaWorksheet; f: FmecaFormat; fm: FmecaState }) {
  const { t } = f;
  return (
    <div className="grid gap-f13 p-f13">
      <p className="m-0 text-sm text-text-secondary">{t("rams.fmeca.hint")}</p>
      <div>
        <Button variant="outline" onClick={() => fm.setScalesOpen(true)}>
          <SlidersHorizontal aria-hidden />
          {t("rams.fmeca.scales")}
        </Button>
      </div>
      <p className="m-0 text-sm text-text-secondary">
        {t("rams.fmeca.rpnThreshold", { threshold: ws.rpn_threshold })}
      </p>
    </div>
  );
}

/** The selected row: its ratings, what follows from it, and the buttons to change it. */
function RowInspector({
  ws,
  f,
  fm,
  r,
}: {
  ws: FmecaWorksheet;
  f: FmecaFormat;
  fm: FmecaState;
  r: FmecaRow;
}) {
  const { t } = f;
  const facts: { label: string; value: ReactNode }[] = [
    { label: t("rams.fmeca.functionalFailure"), value: r.functional_failure },
    { label: t("rams.fmeca.colEffect"), value: r.failure_effect },
    {
      label: t("rams.fmeca.colMechanism"),
      value: [r.mechanism_label, r.cause_label].filter(Boolean).join(" · "),
    },
    { label: t("rams.fmeca.currentControl"), value: r.current_control },
    {
      label: t("rams.fmeca.occurrence"),
      value:
        r.occurrence_source && r.occurrence_source !== "analyst" && r.occurrence_proposal
          ? f.basisText(r.occurrence_proposal)
          : "",
    },
  ].filter((x) => x.value !== "");
  const linked = rowIsLinked(r);
  return (
    <div className="grid max-h-[40vh] gap-f8 overflow-y-auto">
      <div className="flex items-start justify-between gap-f8">
        <span className="min-w-0 text-sm font-semibold text-text-primary">{rowTitle(r)}</span>
        <RpnChip r={r} f={f} />
      </div>
      <p className="m-0 flex gap-f13 font-mono text-xs text-text-secondary">
        <span title={`${t("rams.fmeca.severity")}: ${levelLabel(ws, f, "severity", r.severity)}`}>
          {t("rams.fmeca.colS")} {r.severity}
        </span>
        <span title={`${t("rams.fmeca.occurrence")}: ${occurrenceTitle(ws, f, r)}`}>
          {t("rams.fmeca.colO")} {r.occurrence}
        </span>
        <span
          title={`${t("rams.fmeca.detection")}: ${levelLabel(ws, f, "detection", r.detectability)}`}
        >
          {t("rams.fmeca.colD")} {r.detectability}
        </span>
      </p>
      <dl className="m-0 grid gap-f5 text-xs">
        {facts.map((x) => (
          <div key={x.label} className="grid grid-cols-[96px_minmax(0,1fr)] gap-x-f8">
            <dt className="text-text-muted">{x.label}</dt>
            <dd className="m-0 text-text-secondary">{x.value}</dd>
          </div>
        ))}
        <div className="grid grid-cols-[96px_minmax(0,1fr)] items-center gap-x-f8">
          <dt className="text-text-muted">{t("rams.fmeca.colAction")}</dt>
          <dd className="m-0">
            <ActionChip r={r} f={f} />
          </dd>
        </div>
      </dl>
      {fm.canAnalyze ? (
        <div className="flex flex-wrap gap-f8">
          <Button
            variant="outline"
            className="h-f34 gap-f8 rounded-full"
            onClick={() => fm.openDraft(draftFromRow(r))}
          >
            <Pencil className="size-f13" aria-hidden />
            {t("rams.workspace.fmeca.inspector.edit")}
          </Button>
          <Button
            variant="outline"
            className="h-f34 gap-f8 rounded-full"
            disabled={linked}
            title={linked ? t("rams.fmeca.deleteBlocked") : undefined}
            onClick={() => fm.askDelete(r)}
          >
            <Trash2 className="size-f13" aria-hidden />
            {t("rams.workspace.fmeca.inspector.delete")}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

export function FmecaPanel({
  ws,
  f,
  fm,
  editable,
  scope,
  doc,
  cardTitle,
  onPick,
  onGoRcm,
}: {
  ws: FmecaWorksheet;
  f: FmecaFormat;
  fm: FmecaState;
  /** The canvas layout can be changed. */
  editable: boolean;
  /** The study's scope card (period, failure mode, age basis), built by the page. */
  scope: ReactNode;
  doc: DocLayoutState<FmecaWidgetKind>;
  cardTitle: (kind: FmecaWidgetKind) => string;
  onPick: (itemId: number) => void;
  onGoRcm: () => void;
}) {
  const { t } = f;
  return (
    <DocPanel
      doc={doc}
      editable={editable}
      cardTitle={cardTitle}
      // A card selected on the canvas keeps its own inspector (to take it off); otherwise the
      // selected row has the foot of the panel.
      inspector={
        fm.selected && doc.selection.length === 0 ? (
          <RowInspector ws={ws} f={f} fm={fm} r={fm.selected} />
        ) : undefined
      }
      tabs={[
        {
          key: "rows",
          label: t("rams.workspace.fmeca.panel.rows"),
          body: <Lines ws={ws} f={f} fm={fm} onPick={onPick} onGoRcm={onGoRcm} />,
        },
        {
          key: "proposals",
          label: t("rams.workspace.fmeca.panel.proposals"),
          body: <Proposals ws={ws} f={f} fm={fm} />,
        },
        {
          key: "scales",
          label: t("rams.workspace.fmeca.panel.scales"),
          body: <Scales ws={ws} f={f} fm={fm} />,
        },
        {
          key: "study",
          label: t("rams.workspace.fmeca.panel.study"),
          body: <div className="p-f13">{scope}</div>,
        },
      ]}
    />
  );
}
