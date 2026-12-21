/**
 * The cards of the FMECA canvas and the small pieces the panel shares with them: key figures, the
 * criticality matrix, the RPN ranking and the worksheet table. Same figures, wording, zones and
 * row rules as the step this replaced.
 */
import { Pencil, Trash2 } from "lucide-react";
import { type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { RamsCallout, useScaleLabel } from "@/components/reliability/study/rams-ui";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { HelpHint } from "@/components/ui/help-hint";
import { StatusChip } from "@/components/ui/status-chip";
import {
  RELIABILITY_DECISION_STATUS_TONE,
  RELIABILITY_TACTIC_TONE,
  RELIABILITY_ZONE_TONE,
  type Tone,
  mfTone,
  toneOf,
} from "@/design-system/tone";
import { useFormatters } from "@/hooks/use-formatters";
import { cn } from "@/lib/utils";
import type {
  FmecaRow,
  FmecaWorksheet,
  OccurrenceProposal,
} from "@/services/reliability-model-service";

import {
  FMECA_ZONES,
  type FmecaFacts,
  draftFromRow,
  rankByRpn,
  rowIsLinked,
  rowTitle,
} from "./fmeca-doc";
import type { FmecaState } from "./useFmecaWorksheet";

/** Translation, number format, rating-level names and the basis of an occurrence. */
export function useFmecaFormat() {
  const { t } = useTranslation("reliability");
  const { formatDecimal } = useFormatters();
  const scaleLabel = useScaleLabel();
  return {
    t,
    formatDecimal,
    scaleLabel,
    /** Where a proposed occurrence comes from (life analysis or the history of the class). */
    basisText: (p: OccurrenceProposal): string =>
      p.source === "weibull"
        ? t("rams.fmeca.basisWeibull", {
            rate: formatDecimal(p.events_per_year, 2),
            mttf: formatDecimal(p.mean_life_hours ?? 0, 0),
            hours: formatDecimal(p.hours_per_equipment_year ?? 0, 0),
          })
        : t("rams.fmeca.basisHistory", {
            rate: formatDecimal(p.events_per_year, 2),
            failures: p.failures,
            years: formatDecimal(p.equipment_years, 1),
          }),
  };
}
export type FmecaFormat = ReturnType<typeof useFmecaFormat>;

/** Definition of a rating level of the plant grid ("" when the score is not on the grid). */
export function levelLabel(
  ws: FmecaWorksheet,
  f: FmecaFormat,
  kind: "severity" | "occurrence" | "detection",
  score: number,
): string {
  return f.scaleLabel(ws.scales[kind].find((l) => l.score === score));
}

/** Title of the occurrence rating: its level and, when it was proposed, where the figure comes from. */
export function occurrenceTitle(ws: FmecaWorksheet, f: FmecaFormat, r: FmecaRow): string {
  const basis =
    r.occurrence_source && r.occurrence_source !== "analyst" && r.occurrence_proposal
      ? ` — ${f.basisText(r.occurrence_proposal)}`
      : "";
  return `${levelLabel(ws, f, "occurrence", r.occurrence)}${basis}`;
}

/** RPN of a row, coloured by its zone; a row nobody rated says so instead. */
export function RpnChip({ r, f }: { r: FmecaRow; f: FmecaFormat }) {
  const { t } = f;
  return r.review_required ? (
    <StatusChip
      tone="attention"
      label={t("rams.fmeca.toReview")}
      title={t("rams.fmeca.toReviewHint")}
    />
  ) : (
    <StatusChip
      tone={toneOf(RELIABILITY_ZONE_TONE, r.zone)}
      label={String(r.rpn)}
      title={t(`rams.fmeca.zone.${r.zone}`)}
    />
  );
}

/** What is decided or recommended for a row: its decision, its RCM tactic, or the action text. */
export function ActionChip({ r, f }: { r: FmecaRow; f: FmecaFormat }) {
  const { t } = f;
  if (r.decision_status) {
    return (
      <StatusChip
        tone={toneOf(RELIABILITY_DECISION_STATUS_TONE, r.decision_status)}
        flow="decision"
        code={r.decision_status}
        label={t(`rams.decisions.status.${r.decision_status}`)}
      />
    );
  }
  if (r.rcm_tactic) {
    return (
      <StatusChip
        tone={toneOf(RELIABILITY_TACTIC_TONE, r.rcm_tactic)}
        label={t(`rams.rcm.tactic.${r.rcm_tactic}`)}
      />
    );
  }
  if (r.recommended_action) {
    return (
      <span
        className="line-clamp-2 max-w-56 text-xs text-text-secondary"
        title={r.recommended_action}
      >
        {r.recommended_action}
      </span>
    );
  }
  return <StatusChip tone="neutral" label={t("rams.fmeca.noAction")} />;
}

/** One key figure of the summary card. */
function Figure({
  label,
  value,
  tone,
  title,
}: {
  label: string;
  value: ReactNode;
  tone?: Tone;
  title?: string;
}) {
  return (
    <div
      className="grid min-w-0 content-between gap-f3 rounded-tile border border-surface-border px-f8 py-f5"
      title={title}
    >
      <span className="truncate text-xs text-text-muted">{label}</span>
      <span
        className={cn(
          "text-lg font-semibold tabular-nums",
          tone ? mfTone[tone].text : "text-text-primary",
        )}
      >
        {value}
      </span>
    </div>
  );
}

/** Key figures of the worksheet and, while the plant grids are not reviewed, the notice about them. */
export function FmecaSummary({
  ws,
  facts,
  f,
}: {
  ws: FmecaWorksheet;
  facts: FmecaFacts;
  f: FmecaFormat;
}) {
  const { t } = f;
  return (
    <div className="grid gap-f8">
      <div className="grid grid-cols-3 gap-f8">
        <Figure label={t("rams.workspace.fmeca.summary.rows")} value={facts.rows} />
        <Figure
          label={t("rams.workspace.fmeca.summary.critical")}
          value={facts.critical}
          title={t("rams.workspace.fmeca.summary.criticalHint")}
          {...(facts.critical > 0 ? { tone: "warning" as const } : {})}
        />
        <Figure
          label={t("rams.fmeca.zone.unacceptable")}
          value={facts.unacceptable}
          {...(facts.unacceptable > 0 ? { tone: "danger" as const } : {})}
        />
        <Figure
          label={t("rams.fmeca.zone.reduce")}
          value={facts.reduce}
          {...(facts.reduce > 0 ? { tone: "attention" as const } : {})}
        />
        <Figure
          label={t("rams.fmeca.toReview")}
          value={facts.toReview}
          title={t("rams.fmeca.rowsToReviewBody")}
          {...(facts.toReview > 0 ? { tone: "attention" as const } : {})}
        />
        <Figure
          label={t("rams.workspace.fmeca.summary.threshold")}
          value={facts.threshold}
          title={t("rams.fmeca.rpnThreshold", { threshold: facts.threshold })}
        />
      </div>
      {ws.scales.review ? (
        // RPN, zones and criticality come from substitute grids until they are reviewed.
        <RamsCallout tone="attention" title={t("rams.scales.substituteTitle")}>
          {t("rams.scales.substituteBody")}
        </RamsCallout>
      ) : null}
    </div>
  );
}

/** The criticality matrix: severity class by occurrence class, coloured by zone, with the count of rows. */
export function FmecaMatrix({ ws, f }: { ws: FmecaWorksheet; f: FmecaFormat }) {
  const { t } = f;
  const classes = ws.scales.matrix.classes;
  return (
    <div className="grid gap-f8">
      <div
        className="grid gap-1 text-[11px]"
        style={{ gridTemplateColumns: `2rem repeat(${classes}, minmax(0, 1fr))` }}
        role="table"
        aria-label={t("rams.fmeca.matrixTitle")}
      >
        <div role="row" className="contents">
          <span role="columnheader" />
          {Array.from({ length: classes }, (_, i) => (
            <span key={i} role="columnheader" className="text-center text-text-muted">
              {t("rams.fmeca.occurrenceClass", { n: i + 1 })}
            </span>
          ))}
        </div>
        {Array.from({ length: classes }, (_, si) => classes - si).map((sc) => (
          <div key={sc} role="row" className="contents">
            <span role="rowheader" className="flex items-center text-text-muted">
              {t("rams.fmeca.severityClass", { n: sc })}
            </span>
            {Array.from({ length: classes }, (_, oi) => oi + 1).map((oc) => {
              const cell = ws.matrix.find(
                (m) => m.severity_class === sc && m.occurrence_class === oc,
              );
              const tone = toneOf(RELIABILITY_ZONE_TONE, cell?.zone);
              return (
                <span
                  key={oc}
                  role="cell"
                  title={t("rams.fmeca.cellTitle", {
                    s: sc,
                    o: oc,
                    zone: t(`rams.fmeca.zone.${cell?.zone ?? "acceptable"}`),
                    count: cell?.count ?? 0,
                  })}
                  className={cn(
                    "flex h-f34 items-center justify-center rounded-tile border font-mono text-sm font-semibold",
                    mfTone[tone].chip,
                  )}
                >
                  {cell && cell.count > 0 ? cell.count : ""}
                </span>
              );
            })}
          </div>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-f8 text-xs">
        {FMECA_ZONES.map((z) => (
          <StatusChip
            key={z}
            tone={toneOf(RELIABILITY_ZONE_TONE, z)}
            label={t(`rams.fmeca.zone.${z}`)}
          />
        ))}
        <HelpHint label={t("rams.fmeca.matrixTitle")}>
          {t("rams.fmeca.matrixHint", { classes })}
        </HelpHint>
      </div>
    </div>
  );
}

/**
 * The rated rows ranked by RPN as horizontal bars coloured by zone, with the plant threshold
 * marked; a press on a bar selects the row (a button, so the canvas keeps out of it).
 */
export function FmecaPareto({
  ws,
  f,
  selectedId,
  onPick,
}: {
  ws: FmecaWorksheet;
  f: FmecaFormat;
  selectedId: number | null;
  onPick: (itemId: number) => void;
}) {
  const { t } = f;
  const ranked = rankByRpn(ws.rows);
  if (ranked.length === 0) {
    return <p className="m-0 text-sm text-text-muted">{t("rams.workspace.fmeca.pareto.empty")}</p>;
  }
  const scale = Math.max(ws.rpn_threshold, ...ranked.map((r) => r.rpn), 1);
  const at = (v: number) => `${Math.min(100, (v / scale) * 100)}%`;
  return (
    <div className="grid gap-f5">
      <p className="m-0 text-xs text-text-muted">
        {t("rams.workspace.fmeca.pareto.threshold", { threshold: ws.rpn_threshold })}
      </p>
      <ul className="m-0 grid list-none gap-f3 p-0">
        {ranked.map((r) => {
          const on = r.item_id === selectedId;
          const tone = toneOf(RELIABILITY_ZONE_TONE, r.zone);
          return (
            <li key={r.item_id}>
              <button
                type="button"
                aria-pressed={on}
                title={t(`rams.fmeca.zone.${r.zone}`)}
                onClick={() => onPick(r.item_id)}
                className={cn(
                  "grid w-full grid-cols-[minmax(96px,220px)_minmax(0,1fr)_40px] items-center gap-f8 rounded-tile px-f8 py-f3 text-start hover:bg-surface-2",
                  on && "bg-primary-bg hover:bg-primary-bg",
                )}
              >
                <span className="truncate text-xs text-text-primary">{rowTitle(r)}</span>
                <span className="relative h-f13 rounded-full bg-surface-2">
                  <span
                    className={cn("absolute inset-y-0 start-0 rounded-full", mfTone[tone].bar)}
                    style={{ width: at(r.rpn) }}
                  />
                  <span
                    aria-hidden
                    className="absolute -inset-y-1 border-s border-dashed border-text-muted"
                    style={{ insetInlineStart: at(ws.rpn_threshold) }}
                  />
                </span>
                <span className="text-end font-mono text-xs tabular-nums">{r.rpn}</span>
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/**
 * The worksheet table: one selectable row per mode with its ratings, RPN and action, and the edit
 * and delete buttons when the user may change rows. A press on a row stays on the table (it selects
 * the row and does not drag the card; the card moves by its title bar).
 */
export function FmecaWorksheetTable({
  ws,
  f,
  fm,
  label,
  onPick,
}: {
  ws: FmecaWorksheet;
  f: FmecaFormat;
  fm: FmecaState;
  /** Accessible name of the table ("FMECA: classes"). */
  label: string;
  onPick: (itemId: number) => void;
}) {
  const { t } = f;
  if (ws.rows.length === 0) {
    return (
      <EmptyState title={t("rams.fmeca.emptyTitle")} description={t("rams.fmeca.emptyBody")} />
    );
  }
  const th = "sticky top-0 z-10 bg-surface-2 px-f8 py-f5 font-normal";
  return (
    <table className="w-full min-w-[760px] text-sm" aria-label={label}>
      <thead>
        <tr className="text-[11px] uppercase tracking-wide text-text-secondary">
          <th className={cn(th, "text-start")}>{t("rams.fmeca.colElement")}</th>
          <th className={cn(th, "text-start")}>{t("rams.fmeca.colMode")}</th>
          <th className={cn(th, "text-start")}>{t("rams.fmeca.colEffect")}</th>
          <th className={cn(th, "text-start")}>{t("rams.fmeca.colMechanism")}</th>
          <th className={cn(th, "text-end")} title={t("rams.fmeca.severity")}>
            {t("rams.fmeca.colS")}
          </th>
          <th className={cn(th, "text-end")} title={t("rams.fmeca.occurrence")}>
            {t("rams.fmeca.colO")}
          </th>
          <th className={cn(th, "text-end")} title={t("rams.fmeca.detection")}>
            {t("rams.fmeca.colD")}
          </th>
          <th className={cn(th, "text-end")}>{t("rams.fmeca.colRpn")}</th>
          <th className={cn(th, "text-start")}>{t("rams.fmeca.colAction")}</th>
          <th className={th}>
            <span className="sr-only">{t("rams.fmeca.colEdit")}</span>
          </th>
        </tr>
      </thead>
      <tbody>
        {ws.rows.map((r) => {
          const on = r.item_id === fm.selectedId;
          return (
            <tr
              key={r.item_id}
              aria-selected={on}
              // The canvas would take the press to drag the card: a row is for selecting.
              onPointerDown={(e) => e.stopPropagation()}
              onClick={() => onPick(r.item_id)}
              className={cn(
                "cursor-pointer border-t border-surface-border align-top hover:bg-surface-2",
                on && "bg-primary-bg hover:bg-primary-bg",
              )}
            >
              <td className="px-f8 py-f5">
                <button
                  type="button"
                  className="block text-start"
                  aria-pressed={on}
                  aria-label={rowTitle(r)}
                >
                  {r.component_label || "—"}
                </button>
                {r.functional_failure ? (
                  <div className="text-xs text-text-muted">
                    {t("rams.fmeca.functionalFailureShort", { text: r.functional_failure })}
                  </div>
                ) : null}
              </td>
              <td className="px-f8 py-f5">
                <span className="font-mono text-xs">{r.mode_code}</span> {r.mode_label}
              </td>
              <td className="px-f8 py-f5 text-text-secondary">{r.failure_effect || "—"}</td>
              <td className="px-f8 py-f5 text-text-secondary">
                {[r.mechanism_label, r.cause_label].filter(Boolean).join(" · ") || "—"}
              </td>
              <td
                className="px-f8 py-f5 text-end font-mono"
                title={levelLabel(ws, f, "severity", r.severity)}
              >
                {r.severity}
              </td>
              <td className="px-f8 py-f5 text-end font-mono" title={occurrenceTitle(ws, f, r)}>
                {r.occurrence}
                {r.occurrence_source === "weibull" ? (
                  <span className="ms-1 text-[10px] text-text-muted">
                    {t("rams.fmeca.weibullTag")}
                  </span>
                ) : null}
              </td>
              <td
                className="px-f8 py-f5 text-end font-mono"
                title={levelLabel(ws, f, "detection", r.detectability)}
              >
                {r.detectability}
              </td>
              <td className="px-f8 py-f5 text-end">
                <RpnChip r={r} f={f} />
              </td>
              <td className="px-f8 py-f5">
                <ActionChip r={r} f={f} />
              </td>
              <td className="px-f8 py-f5">
                {fm.canAnalyze ? (
                  <div className="flex justify-end gap-1">
                    <Button
                      size="icon"
                      variant="ghost"
                      aria-label={t("rams.fmeca.editRow", { mode: r.mode_label ?? "" })}
                      onClick={() => fm.openDraft(draftFromRow(r))}
                    >
                      <Pencil aria-hidden />
                    </Button>
                    <Button
                      size="icon"
                      variant="ghost"
                      aria-label={t("rams.fmeca.deleteRow", { mode: r.mode_label ?? "" })}
                      disabled={rowIsLinked(r)}
                      title={rowIsLinked(r) ? t("rams.fmeca.deleteBlocked") : undefined}
                      onClick={() => fm.askDelete(r)}
                    >
                      <Trash2 aria-hidden />
                    </Button>
                  </div>
                ) : null}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
