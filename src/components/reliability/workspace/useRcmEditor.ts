/**
 * State of the RCM decision of the selected mode, shared by the cards of the canvas (the questions
 * and the recommended task): the answers, which of them a person gave, the P-F interval, the
 * recommendation the engine computes once every question is answered, the tactic retained and its
 * justification. It starts again from the saved decision whenever another mode is selected, and
 * keeps its values when the same mode is saved (the worksheet that comes back updates the row).
 *
 * Same rules as the step this replaced: no answer is ticked in advance, a task question is asked
 * again when the criterion it answers changes, a critical mode is never run to failure, a failed
 * recompute leaves the shown recommendation stale and saving waits.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { visibleQuestions, worthDoingCriterion } from "@/components/reliability/RamsLoopDialogs";
import type { DecisionPrefill } from "@/components/reliability/study/DecisionDialog";
import { roundInterval, useRamsRight } from "@/components/reliability/study/rams-ui";
import { useFormatters } from "@/hooks/use-formatters";
import {
  type RcmQuestion,
  type RcmRow,
  type RcmWorksheet,
  type StudyRcmAnswers,
  previewStudyRcm,
  saveReliabilityStudyRcmDecision,
} from "@/services/reliability-model-service";
import type { ReliabilityStudy } from "@/services/reliability-study-service";
import type { RcmAnswers } from "@shared/ipc-types";
import { P } from "@shared/rbac/permissions.generated";

import { CRITERION_BOUND, isCritical, rcmRowLabel } from "./rcm-doc";

/** What the person has typed and answered for one mode. */
interface Form {
  itemId: number;
  answers: StudyRcmAnswers;
  /**
   * Questions the person answered. Nothing is answered in advance (L2-15): a saved decision's
   * answers were chosen by a person; otherwise every question waits for Yes or No.
   */
  answered: ReadonlySet<RcmQuestion>;
  pf: number | null;
  rec: RcmRow["recommendation"];
  tactic: string;
  justification: string;
}

function initialForm(row: RcmRow): Form {
  return {
    itemId: row.item_id,
    answers: row.answers,
    answered: new Set(
      row.saved
        ? (Object.keys(row.answers).filter((k) => k !== "weibull_beta") as RcmQuestion[])
        : [],
    ),
    pf: row.pf_interval_hours ?? null,
    rec: row.recommendation,
    tactic: row.saved?.selected_tactic ?? "",
    justification: row.saved?.justification ?? "",
  };
}

export interface RcmEditorState {
  row: RcmRow;
  /** Unit of the interval fields (operating or calendar hours). */
  unit: string;
  timeBasis: string;
  rpnThreshold: number;
  /** The decision can be edited (open study, unfrozen worksheet). */
  editable: boolean;
  answers: StudyRcmAnswers;
  answered: ReadonlySet<RcmQuestion>;
  /** Questions to show for the current answers. */
  questions: RcmQuestion[];
  /** What makes a task worth doing for the current answers (SAE JA1011 §5.7). */
  criterion: "tolerable_risk" | "cost_effective";
  missing: number;
  complete: boolean;
  answer: (q: RcmQuestion, v: boolean) => void;
  pf: number | null;
  setPf: (v: number | null) => void;
  pfValid: boolean;
  rec: RcmRow["recommendation"];
  /** The recommendation could not be recomputed: the shown one is stale, saving waits. */
  previewError: unknown;
  retryPreview: () => void;
  tactic: string;
  setTactic: (v: string) => void;
  justification: string;
  setJustification: (v: string) => void;
  /** At or above the plant's critical RPN: never run to failure (the backend refuses it too). */
  critical: boolean;
  refusedTactic: boolean;
  needsJustification: boolean;
  /** Shown to anyone on an open study; a missing right disables them with the reason. */
  showActions: boolean;
  canSave: boolean;
  saving: boolean;
  save: () => Promise<void>;
  /** The saved decision is the one on screen (same tactic and answers). */
  savedMatches: boolean;
  /** Answers, tactic, P-F interval or justification that are not saved yet. */
  unsaved: boolean;
  /** Half the P-F interval, the monitoring interval (null while none is given). */
  inspection: number | null;
  /** Economic replacement interval of the life analysis, rounded (null when none). */
  replacement: number | null;
  sendToDecisions: () => void;
}

export function useRcmEditor({
  study,
  row,
  timeBasis,
  rpnThreshold,
  editable,
  onSaved,
  onDecide,
}: {
  study: ReliabilityStudy;
  /** The selected mode (none while the worksheet is empty or loading). */
  row: RcmRow | null;
  timeBasis: string;
  rpnThreshold: number;
  editable: boolean;
  onSaved: (w: RcmWorksheet) => void;
  onDecide: (p: DecisionPrefill) => void;
}): RcmEditorState | null {
  const { t } = useTranslation("reliability");
  const { formatNumber } = useFormatters();
  const { can } = useRamsRight();
  const [stored, setStored] = useState<Form | null>(() => (row ? initialForm(row) : null));
  const [saving, setSaving] = useState(false);
  const [previewError, setPreviewError] = useState<unknown>(null);
  const [previewRun, setPreviewRun] = useState(0);

  // Another mode: start again from its saved decision (state adjusted while rendering).
  const form = row == null ? null : stored?.itemId === row.item_id ? stored : initialForm(row);
  if (row != null && form !== stored) {
    setStored(form);
    setPreviewError(null);
  }

  const answers = form?.answers;
  const critical = row != null && isCritical(row, rpnThreshold);
  const questions = useMemo(
    () => (answers ? (visibleQuestions(answers as unknown as RcmAnswers) as RcmQuestion[]) : []),
    [answers],
  );
  const complete = form != null && questions.every((q) => form.answered.has(q));
  const itemId = form?.itemId;
  const saved = row?.saved ?? null;

  useEffect(() => {
    if (!complete || answers == null || itemId == null) return;
    // A result that comes back after the answers, the mode or the retry changed is dropped.
    let live = true;
    const h = setTimeout(() => {
      void previewStudyRcm(answers)
        .then((r) => {
          if (!live) return;
          setStored((cur) =>
            cur == null || cur.itemId !== itemId
              ? cur
              : {
                  ...cur,
                  rec: r,
                  // The recommendation becomes the tactic, unless it is refused for this mode.
                  tactic: saved
                    ? cur.tactic
                    : critical && r.recommended_tactic === "run_to_failure"
                      ? ""
                      : r.recommended_tactic,
                },
          );
          setPreviewError(null);
        })
        .catch((e: unknown) => {
          if (live) setPreviewError(e);
        });
    }, 150);
    return () => {
      live = false;
      clearTimeout(h);
    };
  }, [answers, complete, critical, saved, itemId, previewRun]);

  const patch = useCallback(
    (p: Partial<Omit<Form, "itemId">>) =>
      setStored((cur) => (cur == null ? cur : { ...cur, ...p })),
    [],
  );

  if (row == null || form == null) return null;

  const criterion = worthDoingCriterion(form.answers as unknown as RcmAnswers);
  const missing = questions.filter((q) => !form.answered.has(q)).length;
  const pfValid = form.pf == null || form.pf > 0;
  const unit = timeBasis === "operating" ? t("rams.units.opHours") : t("rams.units.calHours");

  const answer = (q: RcmQuestion, v: boolean) => {
    const next = { ...form.answers, [q]: v };
    const nextCriterion = worthDoingCriterion(next as unknown as RcmAnswers);
    // When the question a task answers changes, an answer given to the other one no longer
    // answers it, so the task questions wait again: the criterion changes (SAE JA1011 §5.7), or
    // under tolerable risk the risk is now the multiple failure's instead of the failure's (or
    // back) because the failure became hidden or evident.
    const changed =
      nextCriterion !== criterion ||
      (nextCriterion === "tolerable_risk" && next.failure_evident !== form.answers.failure_evident);
    const n = new Set(form.answered);
    if (changed) for (const k of CRITERION_BOUND) n.delete(k);
    n.add(q);
    patch({ answers: next, answered: n });
  };

  const needsJustification = form.tactic !== "" && form.tactic !== form.rec.recommended_tactic;
  const refusedTactic = critical && form.tactic === "run_to_failure";
  const showActions = editable || (!can(P.RAM_ANALYZE) && study.status !== "archived");
  const canSave =
    editable &&
    can(P.RAM_ANALYZE) &&
    complete &&
    form.tactic !== "" &&
    !refusedTactic &&
    pfValid &&
    previewError == null &&
    (!needsJustification || form.justification.trim().length > 0) &&
    !(form.rec.redesign_compulsory && form.tactic !== "redesign");

  const save = async () => {
    setSaving(true);
    try {
      onSaved(
        await saveReliabilityStudyRcmDecision({
          study_id: study.id,
          fmeca_item_id: row.item_id,
          answers: form.answers,
          selected_tactic: form.tactic,
          justification: form.justification.trim() || null,
          pf_interval_hours: form.pf,
        }),
      );
    } catch {
      // global IPC toast
    } finally {
      setSaving(false);
    }
  };

  const inspection = form.pf != null && pfValid ? form.pf / 2 : null;
  const replacement =
    row.replacement_interval_hours != null ? roundInterval(row.replacement_interval_hours) : null;
  const element = rcmRowLabel(row);
  const sendToDecisions = () => {
    if (!row.saved) return;
    const kind = row.saved.selected_tactic;
    const base = {
      pmPlanId: null,
      plannedCost: null,
      failureCost: null,
      fmecaItemId: row.item_id,
      rcmDecisionId: row.saved.decision_id,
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

  const savedMatches =
    row.saved != null &&
    row.saved.selected_tactic === form.tactic &&
    JSON.stringify(row.answers) === JSON.stringify(form.answers);

  // Against a saved decision, anything on screen that differs counts: tactic, answers, P-F
  // interval, justification. Without one, an answer given is enough.
  const unsaved =
    row.saved != null
      ? !savedMatches ||
        (row.pf_interval_hours ?? null) !== form.pf ||
        (row.saved.justification ?? "").trim() !== form.justification.trim()
      : form.answered.size > 0;

  return {
    row,
    unit,
    timeBasis,
    rpnThreshold,
    editable,
    answers: form.answers,
    answered: form.answered,
    questions,
    criterion,
    missing,
    complete,
    answer,
    pf: form.pf,
    setPf: (v) => patch({ pf: v }),
    pfValid,
    rec: form.rec,
    previewError,
    retryPreview: () => setPreviewRun((n) => n + 1),
    tactic: form.tactic,
    setTactic: (v) => patch({ tactic: v }),
    justification: form.justification,
    setJustification: (v) => patch({ justification: v }),
    critical,
    refusedTactic,
    needsJustification,
    showActions,
    canSave,
    saving,
    save,
    savedMatches,
    unsaved,
    inspection,
    replacement,
    sendToDecisions,
  };
}
