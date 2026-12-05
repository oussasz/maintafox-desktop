/**
 * Study step 4 — RCM decision (SAE JA1011 logic), one FMECA row at a time. No answer is ticked
 * in advance: each question shows what the FMECA row and the life analysis suggest, and waits for
 * Yes or No. The recommendation is recomputed by the backend logic once every question is
 * answered; a critical row (RPN at or above the plant threshold) is never run to failure. The
 * decision is recorded and sent to the decision log (step 6).
 */
import { ArrowRight, Save } from "lucide-react";
import { useCallback, useEffect, useId, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import {
  TASK_QUESTIONS,
  visibleQuestions,
  worthDoingCriterion,
} from "@/components/reliability/RamsLoopDialogs";
import { Button } from "@/components/ui/button";
import { ErrorState, LoadingState } from "@/components/ui/data-state";
import { DecimalField } from "@/components/ui/decimal-field";
import { EmptyState } from "@/components/ui/empty-state";
import { HelpHint } from "@/components/ui/help-hint";
import { StatusChip } from "@/components/ui/status-chip";
import { Textarea } from "@/components/ui/textarea";
import { mfLayout } from "@/design-system/tokens";
import { RELIABILITY_TACTIC_TONE, toneOf } from "@/design-system/tone";
import { useFormatters } from "@/hooks/use-formatters";
import { describeAppError } from "@/lib/app-error";
import { cn } from "@/lib/utils";
import {
  type RcmQuestion,
  type RcmRow,
  type RcmWorksheet,
  type StudyRcmAnswers,
  getReliabilityStudyRcm,
  previewStudyRcm,
  saveReliabilityStudyRcmDecision,
} from "@/services/reliability-model-service";
import type { ReliabilityStudy } from "@/services/reliability-study-service";
import type { RcmAnswers } from "@shared/ipc-types";
import { P } from "@shared/rbac/permissions.generated";

import type { DecisionPrefill } from "./DecisionDialog";
import {
  RAMS_SELECT_CLASS,
  RamsCallout,
  RamsCard,
  RamsReadOnlyNote,
  roundInterval,
  useRamsRight,
} from "./rams-ui";

const TACTICS = [
  "condition_based",
  "time_based",
  "failure_finding",
  "run_to_failure",
  "redesign",
] as const;

export function StudyRcmStep({
  study,
  editable,
  onDecide,
  onGoFmeca,
}: {
  study: ReliabilityStudy;
  editable: boolean;
  onDecide: (p: DecisionPrefill) => void;
  onGoFmeca: () => void;
}) {
  const { t } = useTranslation("reliability");
  const [ws, setWs] = useState<RcmWorksheet | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState<number | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const w = await getReliabilityStudyRcm(study.id);
      setWs(w);
      setSelected((cur) => cur ?? w.rows[0]?.item_id ?? null);
    } catch (e) {
      setError(e);
    } finally {
      setLoading(false);
    }
  }, [study.id]);

  useEffect(() => {
    void load();
  }, [load]);

  if (error != null && ws == null)
    return <ErrorState error={error} onRetry={() => void load()} retrying={loading} />;
  if (ws == null) return <LoadingState />;
  // FMECA rows whose ratings nobody chose are not offered here until they are rated.
  const toReview =
    ws.rows_to_review > 0 ? (
      <RamsCallout
        tone="attention"
        title={t("rams.fmeca.rowsToReview", { count: ws.rows_to_review })}
      >
        {t("rams.rcm.rowsToReviewBody")}
      </RamsCallout>
    ) : null;
  // Ratings and consequences come from substitute grids until the plant's grids are reviewed.
  const gridsReview = ws.grids_review ? (
    <RamsCallout tone="attention" title={t("rams.scales.substituteTitle")}>
      {t("rams.scales.substituteBody")}
    </RamsCallout>
  ) : null;
  if (ws.rows.length === 0)
    return (
      <div className="grid gap-4">
        {gridsReview}
        {toReview}
        <EmptyState
          title={t("rams.rcm.emptyTitle")}
          description={t("rams.rcm.emptyBody")}
          actionLabel={t("rams.rcm.toFmeca")}
          onAction={onGoFmeca}
        />
      </div>
    );
  const row = ws.rows.find((r) => r.item_id === selected) ?? ws.rows[0];
  if (!row) return null;
  return (
    <div className="grid gap-4">
      {gridsReview}
      {toReview}
      <div className="grid gap-4 xl:grid-cols-[minmax(0,16rem)_minmax(0,1.4fr)_minmax(0,1fr)]">
        <RamsCard title={t("rams.rcm.modesTitle")}>
          {/* One column held to the card's width. The chip shows the tactic's short name (the
              full name is its hover title and the editor's heading), so no word is cut. */}
          <ul
            className="grid grid-cols-[minmax(0,1fr)] gap-1.5"
            role="listbox"
            aria-label={t("rams.rcm.modesTitle")}
          >
            {ws.rows.map((r) => (
              <li key={r.item_id}>
                <button
                  type="button"
                  role="option"
                  aria-selected={r.item_id === row.item_id}
                  onClick={() => setSelected(r.item_id)}
                  className={cn(
                    "w-full min-h-f34 rounded-tile border px-3 py-2 text-start text-sm",
                    r.item_id === row.item_id
                      ? "border-primary bg-primary/10"
                      : "border-surface-border hover:bg-surface-2",
                  )}
                >
                  <span className="block font-medium">{r.component_label || r.mode_label}</span>
                  <span className="block text-xs text-text-muted">
                    {r.mode_code} · {t("rams.rcm.rpn", { rpn: r.rpn })}
                  </span>
                  {r.saved ? (
                    <StatusChip
                      className="mt-1"
                      tone={toneOf(RELIABILITY_TACTIC_TONE, r.saved.selected_tactic)}
                      label={t(`rams.rcm.tacticShort.${r.saved.selected_tactic}`)}
                      title={t(`rams.rcm.tactic.${r.saved.selected_tactic}`)}
                    />
                  ) : (
                    <StatusChip className="mt-1" tone="neutral" label={t("rams.rcm.undecided")} />
                  )}
                </button>
              </li>
            ))}
          </ul>
        </RamsCard>
        <RcmEditor
          key={row.item_id}
          study={study}
          row={row}
          timeBasis={ws.time_basis}
          rpnThreshold={ws.rpn_threshold}
          editable={editable && ws.editable}
          onSaved={setWs}
          onDecide={onDecide}
        />
      </div>
    </div>
  );
}

/** Questions whose "worth doing" follows the criterion: answered again when it changes. */
const CRITERION_BOUND: ReadonlySet<RcmQuestion> = new Set<RcmQuestion>([
  ...(TASK_QUESTIONS as ReadonlySet<RcmQuestion>),
  "combination_feasible",
]);

/** Data bases that suggest Yes for a task (a known P-F interval, a clear wear-out). */
const DATA_YES = new Set(["pf_interval", "weibull_wear_out"]);

/** Answer suggested by the data (FMECA grids, life analysis, P-F interval); never pre-ticked. */
const DATA_BASES = new Set([
  "detection",
  "severity",
  "weibull_wear_out",
  "weibull_no_wear_out",
  "pf_interval",
]);

function RcmEditor({
  study,
  row,
  timeBasis,
  rpnThreshold,
  editable,
  onSaved,
  onDecide,
}: {
  study: ReliabilityStudy;
  row: RcmRow;
  timeBasis: string;
  rpnThreshold: number;
  editable: boolean;
  onSaved: (w: RcmWorksheet) => void;
  onDecide: (p: DecisionPrefill) => void;
}) {
  const { t, i18n } = useTranslation("reliability");
  const { formatNumber, formatDecimal } = useFormatters();
  const pfId = useId();
  const { can, reasonFor } = useRamsRight();
  const [answers, setAnswers] = useState<StudyRcmAnswers>(row.answers);
  /**
   * Questions the person answered. Nothing is answered in advance (L2-15): a saved decision's
   * answers were chosen by a person; otherwise every question waits for Yes or No.
   */
  const [answered, setAnswered] = useState<ReadonlySet<RcmQuestion>>(
    () =>
      new Set(
        row.saved
          ? (Object.keys(row.answers).filter((k) => k !== "weibull_beta") as RcmQuestion[])
          : [],
      ),
  );
  const [pf, setPf] = useState<number | null>(row.pf_interval_hours ?? null);
  const [rec, setRec] = useState(row.recommendation);
  const [tactic, setTactic] = useState<string>(row.saved?.selected_tactic ?? "");
  const [justification, setJustification] = useState(row.saved?.justification ?? "");
  const [saving, setSaving] = useState(false);
  /** The recommendation could not be recomputed: the shown one is stale, saving waits. */
  const [previewError, setPreviewError] = useState<unknown>(null);
  const [previewRun, setPreviewRun] = useState(0);
  const pfValid = pf == null || pf > 0;
  /** At or above the plant's critical RPN: never run to failure (backend refuses it too). */
  const critical = row.rpn >= rpnThreshold;

  const questions = useMemo(
    () => visibleQuestions(answers as unknown as RcmAnswers) as RcmQuestion[],
    [answers],
  );
  /** What makes a task worth doing for the current answers (SAE JA1011 §5.7). */
  const criterion = worthDoingCriterion(answers as unknown as RcmAnswers);
  const missing = questions.filter((q) => !answered.has(q)).length;
  const complete = missing === 0;

  useEffect(() => {
    if (!complete) return;
    const h = setTimeout(() => {
      void previewStudyRcm(answers)
        .then((r) => {
          setRec(r);
          setPreviewError(null);
          // The recommendation becomes the tactic, unless it is refused for this mode.
          if (!row.saved)
            setTactic(
              critical && r.recommended_tactic === "run_to_failure" ? "" : r.recommended_tactic,
            );
        })
        .catch((e: unknown) => setPreviewError(e));
    }, 150);
    return () => clearTimeout(h);
  }, [answers, complete, critical, row.saved, previewRun]);

  const answer = (q: RcmQuestion, v: boolean) => {
    const next = { ...answers, [q]: v };
    const nextCriterion = worthDoingCriterion(next as unknown as RcmAnswers);
    // When the question a task answers changes, an answer given to the other one no longer
    // answers it, so the task questions wait again: the criterion changes (SAE JA1011 §5.7), or
    // under tolerable risk the risk is now the multiple failure's instead of the failure's (or
    // back) because the failure became hidden or evident.
    const changed =
      nextCriterion !== criterion ||
      (nextCriterion === "tolerable_risk" && next.failure_evident !== answers.failure_evident);
    setAnswers(next);
    setAnswered((s) => {
      const n = new Set(s);
      if (changed) for (const k of CRITERION_BOUND) n.delete(k);
      n.add(q);
      return n;
    });
  };
  const basis = (q: string) => row.bases.find((b) => b.question === q);
  /**
   * What the data say on a question, for the P-F interval as typed and the current criterion: the
   * data basis, its value, and the answer it suggests. A row judged on tolerable risk when it was
   * prepared keeps its data in `evidence`; the criterion may since have become cost-effectiveness.
   */
  const dataOf = (q: RcmQuestion) => {
    const b = basis(q);
    if (q === "on_condition_feasible") {
      const known = pf != null && pf > 0;
      return { key: known ? "pf_interval" : "pf_unknown", score: null, value: pf, yes: known };
    }
    if (!b) return null;
    if (b.basis === "tolerable_risk_analyst" && b.evidence) {
      return {
        key: b.evidence,
        score: b.score ?? null,
        value: b.value ?? null,
        yes: DATA_YES.has(b.evidence),
      };
    }
    return {
      key: b.basis,
      score: b.score ?? null,
      value: b.value ?? null,
      yes: Boolean(row.prefilled[q]),
    };
  };
  /**
   * A task question asks "worth doing" in the terms of the criterion; under tolerable risk the
   * risk is the failure's when it is evident, the multiple failure's when it is hidden.
   */
  const questionText = (q: RcmQuestion) =>
    criterion === "tolerable_risk" && TASK_QUESTIONS.has(q)
      ? t(`rams.rcm.q.${q}.${answers.failure_evident ? "textTolerable" : "textTolerableHidden"}`)
      : t(`rams.rcm.q.${q}.text`);
  const unit = timeBasis === "operating" ? t("rams.units.opHours") : t("rams.units.calHours");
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
  const needsJustification = tactic !== "" && tactic !== rec.recommended_tactic;
  const refusedTactic = critical && tactic === "run_to_failure";
  /** Shown to anyone on an open study; a missing right disables them with the reason. */
  const showActions = editable || (!can(P.RAM_ANALYZE) && study.status !== "archived");
  const canSave =
    editable &&
    can(P.RAM_ANALYZE) &&
    complete &&
    tactic !== "" &&
    !refusedTactic &&
    pfValid &&
    previewError == null &&
    (!needsJustification || justification.trim().length > 0) &&
    !(rec.redesign_compulsory && tactic !== "redesign");

  const save = async () => {
    setSaving(true);
    try {
      onSaved(
        await saveReliabilityStudyRcmDecision({
          study_id: study.id,
          fmeca_item_id: row.item_id,
          answers,
          selected_tactic: tactic,
          justification: justification.trim() || null,
          pf_interval_hours: pf,
        }),
      );
    } catch {
      // global IPC toast
    } finally {
      setSaving(false);
    }
  };

  const inspection = pf != null && pfValid ? pf / 2 : null;
  const replacement =
    row.replacement_interval_hours != null ? roundInterval(row.replacement_interval_hours) : null;
  const element = row.component_label || row.mode_label || "";
  const sendToDecisions = () => {
    const saved = row.saved;
    if (!saved) return;
    const kind = saved.selected_tactic;
    const base = {
      pmPlanId: null,
      plannedCost: null,
      failureCost: null,
      fmecaItemId: row.item_id,
      rcmDecisionId: saved.decision_id,
    };
    if (kind === "time_based") {
      onDecide({
        ...base,
        kind: "pm_interval",
        intervalHours: replacement,
        // No interval in the title when none is established (never a "…" left in the text).
        title:
          replacement != null
            ? t("rams.rcm.decisionTimeBased", {
                element,
                interval: formatNumber(replacement),
                unit,
              })
            : t("rams.rcm.decisionTimeBasedNoInterval", { element }),
      });
    } else if (kind === "redesign") {
      onDecide({
        ...base,
        kind: "modification_wo",
        intervalHours: null,
        title: t("rams.rcm.decisionRedesign", { element }),
      });
    } else {
      onDecide({
        ...base,
        kind: "one_off_wo",
        intervalHours: null,
        title:
          kind === "condition_based"
            ? inspection != null
              ? t("rams.rcm.decisionCondition", {
                  element,
                  interval: formatNumber(Math.round(inspection)),
                  unit,
                })
              : t("rams.rcm.decisionConditionNoInterval", { element })
            : t("rams.rcm.decisionFailureFinding", { element }),
      });
    }
  };
  /** The recommended tactic in words, without an unfilled interval. */
  const tacticBody = (x: string) => {
    if (x === "condition_based" && inspection == null)
      return t("rams.rcm.tacticBody.condition_based_noInterval");
    if (x === "time_based" && replacement == null)
      return t("rams.rcm.tacticBody.time_based_noInterval");
    return t(`rams.rcm.tacticBody.${x}`, {
      inspection: inspection != null ? formatNumber(Math.round(inspection)) : "",
      replacement: replacement != null ? formatNumber(replacement) : "",
      unit,
    });
  };

  const savedMatches =
    row.saved != null &&
    row.saved.selected_tactic === tactic &&
    JSON.stringify(row.answers) === JSON.stringify(answers);

  /** The mode as the card's title; the step's name when the row has neither label. */
  const modeName =
    [row.component_label, row.mode_label].filter((x) => x && x.trim()).join(" · ") ||
    t("rams.steps.rcm");
  return (
    <>
      {/* The step is named by its tab: the card names the mode, on one line (whole on hover). */}
      <RamsCard
        title={modeName}
        truncateTitle
        help={t("rams.rcm.hint")}
        helpLabel={t("rams.rcm.title", { mode: modeName })}
      >
        <div className="mb-2 text-xs font-medium text-text-secondary">
          {t(`rams.rcm.criterionShort.${criterion}`)}{" "}
          <HelpHint label={t("rams.rcm.criterionLabel")}>
            <p>{t(`rams.rcm.criterion.${criterion}`)}</p>
            {criterion === "tolerable_risk" ? (
              <p>{t("rams.rcm.basis.tolerable_risk_analyst")}</p>
            ) : null}
          </HelpHint>
        </div>
        <div className="grid gap-1.5">
          {questions.map((q) => {
            const data = dataOf(q);
            const isAnswered = answered.has(q);
            /** Under tolerable risk the data only show a task can be done: the analyst judges. */
            const onRisk = criterion === "tolerable_risk" && TASK_QUESTIONS.has(q);
            return (
              <div
                key={q}
                className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 rounded-tile border border-surface-border bg-surface-1 px-3 py-2"
              >
                {/* The question and one short line: the data, or what they suggest. */}
                <div className="min-w-0">
                  <p className="text-sm text-text-primary">{questionText(q)}</p>
                  {data ? (
                    <p className="text-xs text-text-muted">{hintLine(data, onRisk, !isAnswered)}</p>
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
                      aria-pressed={isAnswered && answers[q] === v}
                      disabled={!editable}
                      onClick={() => answer(q, v)}
                      className={cn(
                        "h-full rounded-control px-3 text-sm",
                        isAnswered && answers[q] === v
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
        <div className="mt-3 grid max-w-xs gap-1 text-xs font-medium text-text-secondary">
          <span className="flex items-center gap-f3">
            <label htmlFor={pfId}>{t("rams.rcm.pfInterval", { unit })}</label>
            <HelpHint label={t("rams.rcm.pfInterval", { unit })}>{t("rams.rcm.pfHelp")}</HelpHint>
          </span>
          <DecimalField
            id={pfId}
            min={0}
            value={pf}
            disabled={!editable}
            aria-invalid={pfValid ? undefined : true}
            // The P-F interval is data: it suggests "monitoring possible", the analyst answers.
            onValueChange={setPf}
          />
        </div>
      </RamsCard>
      <RamsCard title={t("rams.rcm.recommendedTitle")}>
        {previewError != null ? (
          <div className="mb-3">
            <RamsCallout
              tone="danger"
              title={t("rams.rcm.previewError")}
              action={
                <Button variant="outline" onClick={() => setPreviewRun((n) => n + 1)}>
                  {t("rams.rcm.previewRetry")}
                </Button>
              }
            >
              {describeAppError(previewError).title}
            </RamsCallout>
          </div>
        ) : null}
        {!complete ? (
          <p className="text-sm text-text-muted" role="status">
            {t("rams.rcm.answerAll", { count: missing })}
          </p>
        ) : (
          <>
            {/*
              One line, as a list (a screen reader hears each step). Each arrow travels with the
              step after it (one unbreakable item), so a long path drops whole steps behind the
              ellipsis and no arrow ever ends the line; the whole path is the hover title.
            */}
            {(() => {
              const steps = rec.path.map((p) => t(`rams.rcm.path.${p.replace(":", "_")}`));
              return (
                <ol
                  // Explicit: WebKit drops list semantics once list-style is none (preflight).
                  role="list"
                  className="truncate text-xs text-text-secondary"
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
              );
            })()}
            <div className="mt-3">
              <RamsCallout
                tone={toneOf(RELIABILITY_TACTIC_TONE, rec.recommended_tactic)}
                title={t(`rams.rcm.tactic.${rec.recommended_tactic}`)}
              >
                {tacticBody(rec.recommended_tactic)}
                {rec.redesign_compulsory ? (
                  <span className="block font-medium">{t("rams.rcm.redesignCompulsory")}</span>
                ) : null}
              </RamsCallout>
            </div>
          </>
        )}
        {critical &&
        (refusedTactic || (complete && rec.recommended_tactic === "run_to_failure")) ? (
          <div className="mt-3">
            <RamsCallout
              tone="danger"
              title={t("rams.rcm.criticalTitle", { rpn: row.rpn, threshold: rpnThreshold })}
            >
              {t("rams.rcm.criticalBody")}
            </RamsCallout>
          </div>
        ) : null}
        {row.beta != null ? (
          // The pattern is one chip: a wrap moves it whole, never a lone dash or bracket.
          <p className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-text-muted">
            <span>{t("rams.rcm.fitNote", { beta: formatDecimal(row.beta, 2) })}</span>
            <StatusChip
              size="sm"
              tone="neutral"
              label={t(`rams.life.pattern.${row.pattern ?? "random"}.title`)}
            />
          </p>
        ) : (
          <p className="mt-2 text-xs text-text-muted">{t("rams.rcm.noFitNote")}</p>
        )}
        <label className="mt-3 grid gap-1 text-xs font-medium text-text-secondary">
          {t("rams.rcm.selectedTactic")}
          <select
            className={RAMS_SELECT_CLASS}
            value={tactic}
            disabled={!editable || !complete}
            onChange={(e) => setTactic(e.target.value)}
          >
            <option value="" disabled>
              {t("rams.decision.chooseEquipment")}
            </option>
            {TACTICS.map((x) => (
              <option key={x} value={x} disabled={critical && x === "run_to_failure"}>
                {critical && x === "run_to_failure"
                  ? t("rams.rcm.refusedOption", { tactic: t(`rams.rcm.tactic.${x}`) })
                  : t(`rams.rcm.tactic.${x}`)}
              </option>
            ))}
          </select>
        </label>
        {needsJustification ? (
          <label className="mt-2 grid gap-1 text-xs font-medium text-text-secondary">
            {t("rams.rcm.justification")}
            <Textarea
              rows={2}
              value={justification}
              onChange={(e) => setJustification(e.target.value)}
            />
          </label>
        ) : null}
        {!can(P.RAM_ANALYZE) && showActions ? (
          <div className="mt-2">
            <RamsReadOnlyNote right={P.RAM_ANALYZE} />
          </div>
        ) : null}
        {/* Stacked, the two actions share one width. */}
        <div className="mt-3 grid gap-2">
          {showActions ? (
            <Button
              variant="outline"
              className="w-full"
              disabled={!canSave || saving}
              title={reasonFor(P.RAM_ANALYZE)}
              onClick={() => void save()}
            >
              <Save aria-hidden />
              {t("rams.rcm.save")}
            </Button>
          ) : null}
          {showActions ? (
            <Button
              className={cn(mfLayout.primaryAction, "w-full")}
              disabled={
                !can(P.RAM_ANALYZE) ||
                !savedMatches ||
                row.saved?.selected_tactic === "run_to_failure"
              }
              title={
                reasonFor(P.RAM_ANALYZE) ??
                (!savedMatches
                  ? t("rams.rcm.saveFirst")
                  : row.saved?.selected_tactic === "run_to_failure"
                    ? t("rams.rcm.noTask")
                    : undefined)
              }
              onClick={sendToDecisions}
            >
              {t("rams.rcm.toDecisions")}
              <ArrowRight aria-hidden />
            </Button>
          ) : null}
        </div>
        {row.decision_status ? (
          <p className="mt-2 text-xs text-text-muted">
            {t("rams.rcm.decisionRecorded", {
              status: t(`rams.decisions.status.${row.decision_status}`),
            })}
          </p>
        ) : null}
      </RamsCard>
    </>
  );
}
