/**
 * The cards of the RCM canvas and the small pieces the panel shares with them: the decision-logic
 * questions of the selected mode, the recommended task with the tactic retained, the key figures
 * and the spread of the decided modes over the tactics. Same questions, wording, suggestions and
 * rules as the step this replaced.
 */
import { ArrowRight, Save } from "lucide-react";
import { type ReactNode, useId } from "react";
import { useTranslation } from "react-i18next";

import { TASK_QUESTIONS } from "@/components/reliability/RamsLoopDialogs";
import {
  RAMS_SELECT_CLASS,
  RamsCallout,
  RamsReadOnlyNote,
  useRamsRight,
} from "@/components/reliability/study/rams-ui";
import { Button } from "@/components/ui/button";
import { DecimalField } from "@/components/ui/decimal-field";
import { HelpHint } from "@/components/ui/help-hint";
import { StatusChip } from "@/components/ui/status-chip";
import { Textarea } from "@/components/ui/textarea";
import { mfLayout } from "@/design-system/tokens";
import { RELIABILITY_TACTIC_TONE, type Tone, mfTone, toneOf } from "@/design-system/tone";
import { useFormatters } from "@/hooks/use-formatters";
import { describeAppError } from "@/lib/app-error";
import { cn } from "@/lib/utils";
import type { RcmQuestion, RcmWorksheet } from "@/services/reliability-model-service";
import { P } from "@shared/rbac/permissions.generated";

import {
  DATA_BASES,
  RCM_TACTICS,
  type RcmFacts,
  type TacticCount,
  dataOf,
  rcmModeName,
} from "./rcm-doc";
import type { RcmEditorState } from "./useRcmEditor";

/** The notices of the worksheet: substitute grids and FMECA rows still to rate. */
export function RcmNotices({ ws }: { ws: RcmWorksheet }) {
  const { t } = useTranslation("reliability");
  if (!ws.grids_review && ws.rows_to_review <= 0) return null;
  return (
    <div className="grid gap-f8">
      {ws.grids_review ? (
        // Ratings and consequences come from substitute grids until the plant's grids are reviewed.
        <RamsCallout tone="attention" title={t("rams.scales.substituteTitle")}>
          {t("rams.scales.substituteBody")}
        </RamsCallout>
      ) : null}
      {ws.rows_to_review > 0 ? (
        // FMECA rows whose ratings nobody chose are not offered here until they are rated.
        <RamsCallout
          tone="attention"
          title={t("rams.fmeca.rowsToReview", { count: ws.rows_to_review })}
        >
          {t("rams.rcm.rowsToReviewBody")}
        </RamsCallout>
      ) : null}
    </div>
  );
}

/** Chip of a mode's tactic: its short name (full name on hover), or "to decide". */
export function TacticChip({ tactic, className }: { tactic: string | null; className?: string }) {
  const { t } = useTranslation("reliability");
  return tactic ? (
    <StatusChip
      {...(className ? { className } : {})}
      tone={toneOf(RELIABILITY_TACTIC_TONE, tactic)}
      label={t(`rams.rcm.tacticShort.${tactic}`)}
      title={t(`rams.rcm.tactic.${tactic}`)}
    />
  ) : (
    <StatusChip
      {...(className ? { className } : {})}
      tone="neutral"
      label={t("rams.rcm.undecided")}
    />
  );
}

/**
 * The decision-logic questions of the selected mode, each with Yes / No and the one short line the
 * data give (or suggest while the question waits), then the P-F interval. Nothing is pre-ticked.
 */
export function RcmQuestions({ e }: { e: RcmEditorState }) {
  const { t, i18n } = useTranslation("reliability");
  const { formatNumber, formatDecimal } = useFormatters();
  const pfId = useId();
  const { row, criterion, unit } = e;
  const modeName = rcmModeName(row) || t("rams.steps.rcm");

  /**
   * A task question asks "worth doing" in the terms of the criterion; under tolerable risk the
   * risk is the failure's when it is evident, the multiple failure's when it is hidden.
   */
  const questionText = (q: RcmQuestion) =>
    criterion === "tolerable_risk" && TASK_QUESTIONS.has(q)
      ? t(`rams.rcm.q.${q}.${e.answers.failure_evident ? "textTolerable" : "textTolerableHidden"}`)
      : t(`rams.rcm.q.${q}.text`);
  /** A P-F interval keeps the decimals typed (up to 2); a β always shows 2, a rating none. */
  const basisValue = (key: string, v: number) =>
    key === "pf_interval"
      ? formatNumber(v, { maximumFractionDigits: 2 })
      : formatDecimal(v, key.startsWith("weibull") ? 2 : 0);
  const basisText = (key: string, b: { score?: number | null; value?: number | null }) =>
    t(`rams.rcm.basis.${key}`, {
      score: b.score ?? "",
      value: b.value != null ? basisValue(key, b.value) : "",
      unit,
    });
  /**
   * The one short line under a question: the data, with the answer they suggest while the
   * question waits (never under tolerable risk, where the analyst judges). The explanations are
   * behind the criterion's "?".
   */
  const hintLine = (
    data: NonNullable<ReturnType<typeof dataOf>>,
    onRisk: boolean,
    wait: boolean,
  ) => {
    const basisShort = String(basisText(data.key, data));
    if (DATA_BASES.has(data.key) && wait && !onRisk)
      return t("rams.rcm.suggested", {
        answer: data.yes ? t("rams.rcm.yes") : t("rams.rcm.no"),
        basis: basisShort,
      });
    return basisShort.charAt(0).toLocaleUpperCase(i18n.language) + basisShort.slice(1);
  };

  return (
    <div className="grid gap-f8">
      {/* The card names the step; the mode is the heading, on one line (whole on hover). */}
      <div className="flex min-w-0 items-center gap-f3">
        <h3 className="truncate text-sm font-semibold text-text-primary" title={modeName}>
          {modeName}
        </h3>
        <HelpHint label={t("rams.rcm.title", { mode: modeName })}>{t("rams.rcm.hint")}</HelpHint>
      </div>
      <div className="text-xs font-medium text-text-secondary">
        {t(`rams.rcm.criterionShort.${criterion}`)}{" "}
        <HelpHint label={t("rams.rcm.criterionLabel")}>
          <p>{t(`rams.rcm.criterion.${criterion}`)}</p>
          {criterion === "tolerable_risk" ? (
            <p>{t("rams.rcm.basis.tolerable_risk_analyst")}</p>
          ) : null}
        </HelpHint>
      </div>
      <div className="grid gap-f5">
        {e.questions.map((q) => {
          const data = dataOf(row, q, e.pf);
          const isAnswered = e.answered.has(q);
          /** Under tolerable risk the data only show a task can be done: the analyst judges. */
          const onRisk = criterion === "tolerable_risk" && TASK_QUESTIONS.has(q);
          return (
            <div
              key={q}
              className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-f13 rounded-tile border border-surface-border bg-surface-1 px-f13 py-f8"
            >
              {/* The question and one short line: the data, or what they suggest. */}
              <div className="min-w-0">
                <p className="m-0 text-sm text-text-primary">{questionText(q)}</p>
                {data ? (
                  <p className="m-0 text-xs text-text-muted">
                    {hintLine(data, onRisk, !isAnswered)}
                  </p>
                ) : null}
              </div>
              <div
                className="inline-flex h-f34 items-center rounded-control border border-surface-border p-f3"
                role="group"
                aria-label={questionText(q)}
              >
                {[true, false].map((v) => (
                  <button
                    key={String(v)}
                    type="button"
                    aria-pressed={isAnswered && e.answers[q] === v}
                    disabled={!e.editable}
                    onClick={() => e.answer(q, v)}
                    className={cn(
                      "h-full rounded-control px-f13 text-sm",
                      isAnswered && e.answers[q] === v
                        ? "bg-primary text-white"
                        : "text-text-secondary hover:bg-surface-2",
                    )}
                  >
                    {v ? t("rams.rcm.yes") : t("rams.rcm.no")}
                  </button>
                ))}
              </div>
            </div>
          );
        })}
      </div>
      <div className="grid max-w-xs gap-f3 text-xs font-medium text-text-secondary">
        <span className="flex items-center gap-f3">
          <label htmlFor={pfId}>{t("rams.rcm.pfInterval", { unit })}</label>
          <HelpHint label={t("rams.rcm.pfInterval", { unit })}>{t("rams.rcm.pfHelp")}</HelpHint>
        </span>
        <DecimalField
          id={pfId}
          min={0}
          value={e.pf}
          disabled={!e.editable}
          aria-invalid={e.pfValid ? undefined : true}
          // The P-F interval is data: it suggests "monitoring possible", the analyst answers.
          onValueChange={e.setPf}
        />
      </div>
    </div>
  );
}

/**
 * The recommended task for the answers given, the tactic retained (with its justification when it
 * differs) and the two buttons: save the decision and send it to the study's decisions.
 */
export function RcmRecommendation({ e }: { e: RcmEditorState }) {
  const { t } = useTranslation("reliability");
  const { formatNumber, formatDecimal } = useFormatters();
  const { can, reasonFor } = useRamsRight();
  const { row, rec, unit } = e;

  /** The recommended tactic in words, without an unfilled interval. */
  const tacticBody = (x: string) => {
    if (x === "condition_based" && e.inspection == null)
      return t("rams.rcm.tacticBody.condition_based_noInterval");
    if (x === "time_based" && e.replacement == null)
      return t("rams.rcm.tacticBody.time_based_noInterval");
    return t(`rams.rcm.tacticBody.${x}`, {
      inspection: e.inspection != null ? formatNumber(Math.round(e.inspection)) : "",
      replacement: e.replacement != null ? formatNumber(e.replacement) : "",
      unit,
    });
  };
  const steps = rec.path.map((p) => t(`rams.rcm.path.${p.replace(":", "_")}`));

  return (
    <div className="grid gap-f8">
      {e.previewError != null ? (
        <RamsCallout
          tone="danger"
          title={t("rams.rcm.previewError")}
          action={
            <Button variant="outline" onClick={e.retryPreview}>
              {t("rams.rcm.previewRetry")}
            </Button>
          }
        >
          {describeAppError(e.previewError).title}
        </RamsCallout>
      ) : null}
      {!e.complete ? (
        <p className="m-0 text-sm text-text-muted" role="status">
          {t("rams.rcm.answerAll", { count: e.missing })}
        </p>
      ) : (
        <>
          {/*
            One line, as a list (a screen reader hears each step). Each arrow travels with the
            step after it (one unbreakable item), so a long path drops whole steps behind the
            ellipsis and no arrow ever ends the line; the whole path is the hover title.
          */}
          <ol
            // Explicit: WebKit drops list semantics once list-style is none (preflight).
            role="list"
            className="m-0 truncate p-0 text-xs text-text-secondary"
            title={steps.join(" → ")}
            aria-label={t("rams.rcm.pathLabel")}
          >
            {steps.map((step, i) => (
              <li
                key={`${step}-${i}`}
                // Explicit too: an inline-block item is no longer a list item for WebKit.
                role="listitem"
                className="inline-block whitespace-nowrap"
              >
                {i > 0 ? (
                  <span aria-hidden className="px-1 text-text-muted">
                    →
                  </span>
                ) : null}
                {step}
              </li>
            ))}
          </ol>
          <RamsCallout
            tone={toneOf(RELIABILITY_TACTIC_TONE, rec.recommended_tactic)}
            title={t(`rams.rcm.tactic.${rec.recommended_tactic}`)}
          >
            {tacticBody(rec.recommended_tactic)}
            {rec.redesign_compulsory ? (
              <span className="block font-medium">{t("rams.rcm.redesignCompulsory")}</span>
            ) : null}
          </RamsCallout>
        </>
      )}
      {e.critical &&
      (e.refusedTactic || (e.complete && rec.recommended_tactic === "run_to_failure")) ? (
        <RamsCallout
          tone="danger"
          title={t("rams.rcm.criticalTitle", { rpn: row.rpn, threshold: e.rpnThreshold })}
        >
          {t("rams.rcm.criticalBody")}
        </RamsCallout>
      ) : null}
      {row.beta != null ? (
        // The pattern is one chip: a wrap moves it whole, never a lone dash or bracket.
        <p className="m-0 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-text-muted">
          <span>{t("rams.rcm.fitNote", { beta: formatDecimal(row.beta, 2) })}</span>
          <StatusChip
            size="sm"
            tone="neutral"
            label={t(`rams.life.pattern.${row.pattern ?? "random"}.title`)}
          />
        </p>
      ) : (
        <p className="m-0 text-xs text-text-muted">{t("rams.rcm.noFitNote")}</p>
      )}
      <label className="grid gap-f3 text-xs font-medium text-text-secondary">
        {t("rams.rcm.selectedTactic")}
        <select
          className={RAMS_SELECT_CLASS}
          value={e.tactic}
          disabled={!e.editable || !e.complete}
          onChange={(ev) => e.setTactic(ev.target.value)}
        >
          <option value="" disabled>
            {t("rams.decision.chooseEquipment")}
          </option>
          {RCM_TACTICS.map((x) => (
            <option key={x} value={x} disabled={e.critical && x === "run_to_failure"}>
              {e.critical && x === "run_to_failure"
                ? t("rams.rcm.refusedOption", { tactic: t(`rams.rcm.tactic.${x}`) })
                : t(`rams.rcm.tactic.${x}`)}
            </option>
          ))}
        </select>
      </label>
      {e.needsJustification ? (
        <label className="grid gap-f3 text-xs font-medium text-text-secondary">
          {t("rams.rcm.justification")}
          <Textarea
            rows={2}
            value={e.justification}
            onChange={(ev) => e.setJustification(ev.target.value)}
          />
        </label>
      ) : null}
      {!can(P.RAM_ANALYZE) && e.showActions ? <RamsReadOnlyNote right={P.RAM_ANALYZE} /> : null}
      {/* Stacked, the two actions share one width. */}
      {e.showActions ? (
        <div className="grid gap-f8">
          <Button
            variant="outline"
            className="w-full"
            disabled={!e.canSave || e.saving}
            title={reasonFor(P.RAM_ANALYZE)}
            onClick={() => void e.save()}
          >
            <Save aria-hidden />
            {t("rams.rcm.save")}
          </Button>
          <Button
            className={cn(mfLayout.primaryAction, "w-full")}
            disabled={
              !can(P.RAM_ANALYZE) ||
              !e.savedMatches ||
              row.saved?.selected_tactic === "run_to_failure"
            }
            title={
              reasonFor(P.RAM_ANALYZE) ??
              (!e.savedMatches
                ? t("rams.rcm.saveFirst")
                : row.saved?.selected_tactic === "run_to_failure"
                  ? t("rams.rcm.noTask")
                  : undefined)
            }
            onClick={e.sendToDecisions}
          >
            {t("rams.rcm.toDecisions")}
            <ArrowRight aria-hidden />
          </Button>
        </div>
      ) : null}
      {row.decision_status ? (
        <p className="m-0 text-xs text-text-muted">
          {t("rams.rcm.decisionRecorded", {
            status: t(`rams.decisions.status.${row.decision_status}`),
          })}
        </p>
      ) : null}
    </div>
  );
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

/** Key figures of the worksheet and, written out, the notices about its grids and its rows. */
export function RcmSummary({ ws, facts }: { ws: RcmWorksheet; facts: RcmFacts }) {
  const { t } = useTranslation("reliability");
  return (
    <div className="grid gap-f8">
      <div className="grid grid-cols-4 gap-f8">
        <Figure label={t("rams.workspace.rcm.summary.modes")} value={facts.modes} />
        <Figure
          label={t("rams.workspace.rcm.summary.decided")}
          value={facts.decided}
          {...(facts.modes > 0 && facts.decided === facts.modes
            ? { tone: "success" as const }
            : {})}
        />
        <Figure
          label={t("rams.workspace.rcm.summary.undecided")}
          value={facts.undecided}
          {...(facts.undecided > 0 ? { tone: "attention" as const } : {})}
        />
        <Figure
          label={t("rams.workspace.rcm.summary.critical")}
          value={facts.critical}
          title={t("rams.workspace.rcm.summary.criticalHint", { threshold: facts.threshold })}
          {...(facts.critical > 0 ? { tone: "warning" as const } : {})}
        />
      </div>
      <RcmNotices ws={ws} />
    </div>
  );
}

/**
 * How the decided modes spread over the tactics, as horizontal bars coloured by tactic; a press on
 * a bar selects the first mode with that tactic (a button, so the canvas keeps out of it).
 */
export function RcmTactics({
  counts,
  decided,
  selectedTactic,
  onPick,
}: {
  counts: readonly TacticCount[];
  decided: number;
  /** Tactic of the selected mode's saved decision, if any. */
  selectedTactic: string | null;
  onPick: (itemId: number) => void;
}) {
  const { t } = useTranslation("reliability");
  if (decided === 0) {
    return <p className="m-0 text-sm text-text-muted">{t("rams.workspace.rcm.tactics.empty")}</p>;
  }
  const scale = Math.max(...counts.map((c) => c.count), 1);
  return (
    <ul className="m-0 grid list-none gap-f3 p-0">
      {counts.map((c) => {
        const tone = toneOf(RELIABILITY_TACTIC_TONE, c.tactic);
        const first = c.firstItemId;
        return (
          <li key={c.tactic}>
            <button
              type="button"
              aria-pressed={c.tactic === selectedTactic}
              disabled={first == null}
              title={t(`rams.rcm.tactic.${c.tactic}`)}
              onClick={() => first != null && onPick(first)}
              className={cn(
                "grid w-full grid-cols-[minmax(96px,160px)_minmax(0,1fr)_28px] items-center gap-f8 rounded-tile px-f8 py-f3 text-start",
                first != null && "hover:bg-surface-2",
                c.tactic === selectedTactic && "bg-primary-bg hover:bg-primary-bg",
              )}
            >
              <span className="truncate text-xs text-text-primary">
                {t(`rams.rcm.tacticShort.${c.tactic}`)}
              </span>
              <span className="relative h-f13 rounded-full bg-surface-2">
                <span
                  className={cn("absolute inset-y-0 start-0 rounded-full", mfTone[tone].bar)}
                  style={{ width: `${(c.count / scale) * 100}%` }}
                />
              </span>
              <span className="text-end font-mono text-xs tabular-nums">{c.count}</span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
