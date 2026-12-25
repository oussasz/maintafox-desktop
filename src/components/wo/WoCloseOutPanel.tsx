/**
 * WoCloseOutPanel.tsx
 *
 * Close-out panel for a Work Order (Option B):
 *   S1 — Symptom & Narrative
 *   S2 — Failure Analysis (mode / cause / effect)
 *   S3 — Action Performed (corrective action, root cause, repair type, service cost)
 *   S4 — Supervisor verification → closure (and reopen from completed)
 */

import {
  AlertCircle,
  CheckCircle2,
  Loader2,
  Lock,
  RotateCcw,
  Save,
  ShieldCheck,
  WrenchIcon,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { AiSuggestionChip } from "@/components/ai/AiSuggestionChip";
import {
  CONFIRM_FIELDS,
  LOCKED_BY_CAUSE_ND,
  type SaveCodingState,
  acceptedFields,
  codingText,
  proposableFields,
  suggestionsFor,
  toConfirm,
} from "@/components/ai/coding-suggestions";
import { LinkedEntityBadge } from "@/components/common/LinkedEntityBadge";
import { ReferenceCombobox } from "@/components/reference/ReferenceCombobox";
import { WorkingRulesLink } from "@/components/settings/WorkingRulesLink";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { DecimalField } from "@/components/ui/decimal-field";
import { HelpHint } from "@/components/ui/help-hint";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { StatusChip } from "@/components/ui/status-chip";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { OtherVerifierHelp } from "@/components/wo/OtherVerifierHelp";
import { WoCodingAssist } from "@/components/wo/WoCodingAssist";
import {
  WoCompletionGatesChecklist,
  completionGatesProgress,
} from "@/components/wo/WoCompletionGatesChecklist";
import { WoRemainingHoursField, parseRemainingHours } from "@/components/wo/WoRemainingHoursField";
import { useWoAccess } from "@/components/wo/WoSiteScope";
import { WoStartQualificationCard } from "@/components/wo/WoStartQualificationCard";
import { useWoExecutionStanding } from "@/components/wo/use-wo-execution-standing";
import { hasWoAnalytics } from "@/components/wo/wo-recording-status";
import { PERMIT_STATUS_TONE, toneOf } from "@/design-system/tone";
import { useFormatters } from "@/hooks/use-formatters";
import { useSession } from "@/hooks/use-session";
import { useStepUp } from "@/hooks/use-step-up";
import {
  type RefusalReason,
  appErrorReason,
  appErrorReasons,
  describeAppError,
} from "@/lib/app-error";
import { formatPersonLabel } from "@/lib/display";
import { failureModeFitsClass } from "@/lib/failure-families";
import { permitOnPaper } from "@/lib/paper-permit";
import { usePermissionText } from "@/lib/permission-labels";
import { cn } from "@/lib/utils";
import { type CodingField, type CodingProposal, noteAcceptedCoding } from "@/services/ai-service";
import { getSetting } from "@/services/settings-service";
import {
  CloseoutBlockingError,
  type WoAnalyticsSnapshot,
  type WoVerification,
  closeWo,
  getWoAnalyticsSnapshot,
  getWoForCloseOut,
  isRecordChangedElsewhere,
  reopenWo,
  saveFailureDetail,
  saveVerification,
  updateServiceCost,
  updateWoRca,
} from "@/services/wo-closeout-service";
import { evaluateWoCompletionGates, setWorkOrderFailureFlag } from "@/services/wo-service";
import { useWoStore } from "@/stores/wo-store";
import type { WoCompletionGate, WorkOrder } from "@shared/ipc-types";
import { P } from "@shared/rbac/permissions.generated";

import { usePaperPermitQuestion } from "./PaperPermitQuestion";
import {
  type CloseOutForm,
  type RepairType,
  type StoredCloseOut,
  descriptionTooShort,
  formFromStored,
  isCorrectiveWo,
  realFailureShown,
  reasonsLeftByFailureFlag,
  reasonsLeftBySave,
  reasonsLeftByVerification,
  sameStored,
  storedOf,
  toSave,
  undeterminedCauseRule,
} from "./closeout-form";
import { mergeWoPersonOptions, useWoPeopleOptions } from "./use-wo-people";

// ── Props ─────────────────────────────────────────────────────────────────────

interface WoCloseOutPanelProps {
  wo: WorkOrder;
  canEdit: boolean;
  onClosed: () => void;
  /** The footer asked for a new verification: its form opens beside the recorded one. */
  openVerification?: boolean;
  onVerificationOpened?: () => void;
}

// ── Helpers ───────────────────────────────────────────────────────────────────

/** Option B: verification and closure available from completed */
const VERIFIABLE_STATUSES = new Set(["completed"]);
const CLOSEABLE_STATUSES = new Set(["completed"]);
/** Tenant setting holding the reopen window after closure (days), PRD §6.5. */
const REOPEN_WINDOW_SETTING = "wo.reopen_window_days";
/** Start of the codes of a close refused over the FMECA critical suggested parts. */
const FMECA_PARTS_REFUSAL = "GATE_CLOSEOUT_FMECA_PARTS";
/** Where the dialog's footer button leads. */
export const WO_VERIFICATION_ANCHOR = "wo-verification";
export const WO_CLOSURE_ANCHOR = "wo-closure";
const RECORDED_TONE: Record<string, string> = {
  pass: "border-tone-success-border bg-tone-success-bg text-tone-success-fg",
  fail: "border-destructive/50 bg-destructive/10 text-destructive",
  monitor: "border-tone-warning-border bg-tone-warning-bg text-tone-warning-fg",
};

function SectionHeader({
  icon,
  title,
  action,
}: {
  icon: React.ReactNode;
  title: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="flex items-center gap-2 border-b border-surface-border pb-2">
      <span className="text-primary">{icon}</span>
      <h3 className="text-sm font-semibold text-text-primary">{title}</h3>
      {action == null ? null : <div className="ml-auto flex min-w-0 justify-end">{action}</div>}
    </div>
  );
}

/**
 * A close-out field label, with "Suggestion IA" while the AI's value is untouched, or
 * "IA · à confirmer" while it waits for the person's click.
 */
function CodingLabel({
  htmlFor,
  text,
  ai,
  onConfirm,
}: {
  htmlFor: string;
  text: string;
  ai: boolean;
  onConfirm?: (() => void) | undefined;
}) {
  return (
    // The chip goes under the label when the column is narrow: the label is never cut.
    <div className="flex min-w-0 flex-wrap items-center gap-x-f5">
      <Label htmlFor={htmlFor}>{text}</Label>
      {ai ? <AiSuggestionChip onConfirm={onConfirm} field={text} /> : null}
    </div>
  );
}

/** Refusals that a rule of Settings › Working rules lifts (never one for a permit or safety order). */
const LIFTED_BY_A_RULE = new Set([
  "GATE_CLOSEOUT_SELF_VERIFICATION",
  "GATE_CLOSEOUT_VERIFIER_RECORDED_LABOUR",
  "GATE_WO_DEPANNAGE_NOT_VALIDATED",
]);
const liftedByARule = (reasons: readonly RefusalReason[]) =>
  reasons.some((r) => r.code != null && LIFTED_BY_A_RULE.has(r.code));

/** A permit or safety order: always verified by another person (`wo::self_verification`). */
const ALWAYS_ANOTHER_PERSON = "GATE_CLOSEOUT_VERIFIER_ALWAYS_OTHER";
const needsAnotherPerson = (reasons: readonly RefusalReason[]) =>
  reasons.some((r) => r.code === ALWAYS_ANOTHER_PERSON);

function ErrorBanner({ message }: { message: string }) {
  return (
    <div
      role="alert"
      className="flex items-start gap-2 rounded-tile border border-destructive/50 bg-destructive/10 p-3 text-sm text-destructive"
    >
      <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
      <span>{message}</span>
    </div>
  );
}

function SuccessBanner({ message }: { message: string }) {
  return (
    <div className="flex items-center gap-2 rounded-tile border border-tone-success-border bg-tone-success-bg p-3 text-sm text-tone-success-fg">
      <CheckCircle2 className="h-4 w-4 shrink-0" />
      <span>{message}</span>
    </div>
  );
}

// ── Component ─────────────────────────────────────────────────────────────────

export function WoCloseOutPanel({
  wo,
  canEdit,
  onClosed,
  openVerification = false,
  onVerificationOpened,
}: WoCloseOutPanelProps) {
  const { t } = useTranslation("ot");
  const { t: tAi } = useTranslation("assistant");
  const { currencyLabel, formatDateTime } = useFormatters();
  const { t: tPermits } = useTranslation("permits");
  const { info } = useSession();
  // Reopen is offered from the user's rights at this work order's site.
  const access = useWoAccess(wo);
  const { can } = access;
  // Closing needs `ot.close` only, as `close_wo` does (not the edit right as well).
  const canClose = can(P.OT_CLOSE);
  // A missing right is said only once the rights are read: while they load, or when they cannot
  // be read, `can` answers false for everything and the backend stays the gate.
  const rightsKnown = !access.loading && !access.failed;
  const permissionText = usePermissionText();
  /** "Droit requis : …" naming the right as the administration screens do. */
  const rightRequired = (permission: string) =>
    t("closeout.blocked.rightRequired", { right: permissionText.label(permission) });
  // The close-out details and the close are execution actions (L5-08): someone who does not carry
  // out this work order sees them greyed, with who it is assigned to (null until it is known).
  const execution = useWoExecutionStanding(wo);
  // Reopen still asks for the password; verification and close are confirmed in a dialog.
  const { withStepUp, StepUpDialogElement } = useStepUp();
  const [confirmAction, setConfirmAction] = useState<"verify" | "close" | null>(null);
  // The list and the board behind the window follow the refreshed order.
  const refreshActiveWo = useWoStore((s) => s.refreshActiveWo);
  const canReopen = can(P.OT_REOPEN);

  // Track current WO state (gets updated after transitions)
  const [currentWo, setCurrentWo] = useState<WorkOrder>(wo);
  const statusCode = currentWo.status_code ?? "draft";

  // ── S1 + S2 + S3 form state ────────────────────────────────────────────
  const [symptomId, setSymptomId] = useState<number | null>(null);
  const [narrative, setNarrative] = useState("");
  const [causeNotDetermined, setCauseNotDetermined] = useState(false);
  const [failureModeId, setFailureModeId] = useState<number | null>(null);
  const [failureCauseId, setFailureCauseId] = useState<number | null>(null);
  const [failureEffectId, setFailureEffectId] = useState<number | null>(null);
  const [failureMechanismId, setFailureMechanismId] = useState<number | null>(null);
  const [detectionMethodId, setDetectionMethodId] = useState<number | null>(null);
  const [repairType, setRepairType] = useState<RepairType>("na");
  const [correctiveAction, setCorrectiveAction] = useState("");
  const [rootCauseSummary, setRootCauseSummary] = useState("");
  const [serviceCost, setServiceCost] = useState("");
  // Values the AI filled and the person has not changed since ("Suggestion IA").
  const [aiFields, setAiFields] = useState<ReadonlySet<CodingField>>(new Set());
  // AI values of the cause and mechanism the person has not confirmed yet.
  const [unconfirmed, setUnconfirmed] = useState<ReadonlySet<CodingField>>(new Set());
  const without = (field: CodingField) => (s: ReadonlySet<CodingField>) => {
    if (!s.has(field)) return s;
    const next = new Set(s);
    next.delete(field);
    return next;
  };
  const keepOwn = useCallback((field: CodingField) => {
    setAiFields(without(field));
    setUnconfirmed(without(field));
  }, []);
  const confirmAi = useCallback((field: CodingField) => setUnconfirmed(without(field)), []);
  // "Vraie panne" (corrective work orders): saved at once by its own command, so the completion
  // and close gates read it; sent again with the close.
  const [isFailure, setIsFailure] = useState<boolean | null>(null);
  const [savingFailureFlag, setSavingFailureFlag] = useState(false);
  const [failureFlagError, setFailureFlagError] = useState<string | null>(null);

  // Version of the work order the S1-S3 form was loaded at: sent with each save so a change
  // made meanwhile (another person, another PC) is refused instead of silently overwritten.
  const [loadedVersion, setLoadedVersion] = useState<number | null>(null);
  // The close-out as stored when the form was loaded (moved along by this form's own saves): a
  // refused save compares it with the database to tell a close-out change made elsewhere from
  // another change of the work order (a header transition, an execution entry).
  const loadedCloseOut = useRef<StoredCloseOut | null>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const [savingDetails, setSavingDetails] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [detailSuccess, setDetailSuccess] = useState(false);

  // ── S4 — Verification form ────────────────────────────────────────────
  const [verificationResult, setVerificationResult] = useState<"pass" | "fail" | "monitor" | "">(
    "",
  );
  const [returnToServiceConfirmed, setReturnToServiceConfirmed] = useState(false);
  const [verificationNotes, setVerificationNotes] = useState("");
  /** The verifications on record: what was decided, by whom and when. */
  const [verifications, setVerifications] = useState<WoVerification[]>([]);
  // The form stays put away while a verification is on record, until the person asks for another.
  const [verifyAgain, setVerifyAgain] = useState(false);
  useEffect(() => {
    if (!openVerification) return;
    setVerifyAgain(true);
    onVerificationOpened?.();
  }, [openVerification, onVerificationOpened]);
  /** A verification was made by the person who did the work, as the site allows. */
  const [selfVerified, setSelfVerified] = useState(false);
  const [savingVerification, setSavingVerification] = useState(false);
  const [verificationError, setVerificationError] = useState<{
    title: string;
    lifted: boolean;
    anotherPerson: boolean;
  } | null>(null);

  // ── S4 — Close ────────────────────────────────────────────────────────
  const [closing, setClosing] = useState(false);
  const [blockingReasons, setBlockingReasons] = useState<RefusalReason[]>([]);
  const [closeError, setCloseError] = useState<string | null>(null);
  const [noDowntimeAttestation, setNoDowntimeAttestation] = useState(false);
  const [noDowntimeReason, setNoDowntimeReason] = useState("");
  const [fmecaOverrideReason, setFmecaOverrideReason] = useState("");
  const [fmecaOverrideSignerId, setFmecaOverrideSignerId] = useState("");
  const [fmecaOverrideSignerPassword, setFmecaOverrideSignerPassword] = useState("");
  // The override is asked only when a close is refused for the FMECA critical parts: until then
  // neither a reason nor a supervisor is needed, and none is shown.
  const [fmecaAsked, setFmecaAsked] = useState(false);

  // ── Reopen (completed, or closed within the tenant reopen window) ──────
  const [reopenWindowDays, setReopenWindowDays] = useState<number | null>(null);
  const [reopenWindowError, setReopenWindowError] = useState<string | null>(null);
  const [reopening, setReopening] = useState(false);
  const [reopenReason, setReopenReason] = useState("");
  const [reopenTarget, setReopenTarget] = useState<"in_progress" | "planning">("in_progress");
  // Reopening to in progress: optional estimated remaining time for the permit gate.
  const [reopenRemaining, setReopenRemaining] = useState("");
  const [reopenError, setReopenError] = useState<string | null>(null);
  const [completionGates, setCompletionGates] = useState<WoCompletionGate[]>([]);
  const [links, setLinks] = useState<Pick<
    WoAnalyticsSnapshot,
    "pm_plan_code" | "pm_plan_title" | "pm_due_at" | "permits"
  > | null>(null);

  // FMECA override signer: personnel register (active staff with a login) + the current user.
  const people = useWoPeopleOptions();
  const signerOptions = useMemo(
    () =>
      mergeWoPersonOptions(
        people.options,
        info?.user_id != null
          ? [
              {
                value: String(info.user_id),
                label: formatPersonLabel(info.display_name, info.username),
              },
            ]
          : [],
      ),
    [people.options, info?.user_id, info?.display_name, info?.username],
  );

  const applyForm = useCallback((form: CloseOutForm) => {
    setAiFields(new Set());
    setSymptomId(form.symptomId);
    setFailureModeId(form.failureModeId);
    setFailureCauseId(form.failureCauseId);
    setFailureEffectId(form.failureEffectId);
    setFailureMechanismId(form.failureMechanismId);
    setDetectionMethodId(form.detectionMethodId);
    setCauseNotDetermined(form.causeNotDetermined);
    setRepairType(form.repairType);
    setNarrative(form.narrative);
    setRootCauseSummary(form.rootCauseSummary);
    setCorrectiveAction(form.correctiveAction);
    setServiceCost(form.serviceCost);
    setIsFailure(form.isFailure);
  }, []);

  // ── Pre-populate from the stored close-out (GA-049) ─────────────────
  // The work order and its failure coding are read together, whatever the status: the form is
  // loaded at that version, and anything saved after the read makes the next save refuse.
  useEffect(() => {
    let cancelled = false;
    setLoadedVersion(null);
    void getWoForCloseOut(wo.id)
      .then(({ wo: fresh, failure_detail }) => {
        if (cancelled) return;
        applyForm(formFromStored(fresh, failure_detail));
        loadedCloseOut.current = storedOf(fresh, failure_detail);
        setLoadedVersion(fresh.row_version);
      })
      .catch((err: unknown) => {
        if (!cancelled) setDetailError(describeAppError(err).title);
      });
    return () => {
      cancelled = true;
    };
  }, [wo.id, applyForm]);

  // Links (PM plan, permits) come from the analytics snapshot: asked only once there is one, as
  // the refusal would otherwise show as an error notice.
  const hasAnalytics = hasWoAnalytics(currentWo);
  useEffect(() => {
    if (!hasAnalytics) return;
    let cancelled = false;
    void getWoAnalyticsSnapshot(wo.id)
      .then((snap) => {
        if (cancelled) return;
        setLinks({
          pm_plan_code: snap.pm_plan_code,
          pm_plan_title: snap.pm_plan_title,
          pm_due_at: snap.pm_due_at,
          permits: snap.permits,
        });
        setVerifications(snap.verifications);
        // A verification a reopening made void says nothing about the work as it stands.
        setSelfVerified(
          snap.verifications.some((v) => v.self_verified === true && v.counts !== false),
        );
      })
      .catch(() => {
        /* no links to show */
      });
    return () => {
      cancelled = true;
    };
  }, [wo.id, hasAnalytics]);

  useEffect(() => {
    let cancelled = false;
    void evaluateWoCompletionGates(wo.id)
      .then((rows) => {
        if (!cancelled) setCompletionGates(rows);
      })
      .catch(() => {
        if (!cancelled) setCompletionGates([]);
      });
    return () => {
      cancelled = true;
    };
  }, [
    wo.id,
    currentWo.row_version,
    rootCauseSummary,
    failureModeId,
    symptomId,
    causeNotDetermined,
  ]);

  // Keep currentWo in sync with prop changes (e.g., parent refreshes)
  useEffect(() => {
    setCurrentWo(wo);
  }, [wo]);

  // A write of this panel (verification, reopen) made at the version the form was loaded at
  // moves the form's version along; one made at another version leaves it, so the next save of
  // the form is still refused and reloads.
  const followOwnWrite = useCallback((sentVersion: number, newVersion: number) => {
    setLoadedVersion((v) => (v === sentVersion ? newVersion : v));
  }, []);

  // ── Save S1-S3 details ─────────────────────────────────────────────────

  const handleSaveDetails = useCallback(async () => {
    const base = loadedCloseOut.current;
    if (!canEdit || loadedVersion == null || base == null) return;
    const aiAtSave: SaveCodingState = {
      ai: aiFields,
      unconfirmed,
      causeNotDetermined,
      saved: {
        symptom: symptomId,
        mode: failureModeId,
        cause: failureCauseId,
        mechanism: failureMechanismId,
        detection: detectionMethodId,
        effect: failureEffectId,
      },
    };
    if (toConfirm(aiAtSave).length > 0) {
      setDetailError(tAi("coding.confirmFirst"));
      // Straight to the first value waiting for the person's click.
      panelRef.current
        ?.querySelector<HTMLButtonElement>('[data-testid="ai-suggestion-confirm"]')
        ?.focus();
      return;
    }
    setSavingDetails(true);
    setDetailError(null);
    setDetailSuccess(false);
    const mine = toSave({
      symptomId,
      failureModeId,
      failureCauseId,
      failureEffectId,
      failureMechanismId,
      detectionMethodId,
      causeNotDetermined,
      repairType,
      narrative,
      rootCauseSummary,
      correctiveAction,
      serviceCost,
      isFailure,
    });
    // The version and the stored close-out move with each step that succeeds (three calls): a
    // later step that fails never makes the next save look changed by someone else.
    let version = loadedVersion;
    let stored = base;
    let gates = completionGates;
    const persist = async () => {
      const saved = await saveFailureDetail({
        wo_id: currentWo.id,
        expected_row_version: version,
        ...mine.coding,
      });
      version = saved.wo_row_version;
      stored = { ...stored, coding: mine.coding };
      version = await updateWoRca({
        wo_id: currentWo.id,
        root_cause_summary: mine.rootCause,
        corrective_action_summary: mine.correctiveAction,
        expected_row_version: version,
      });
      // An empty field keeps the stored text (the backend keeps it).
      stored = {
        ...stored,
        rootCause: mine.rootCause ?? stored.rootCause,
        correctiveAction: mine.correctiveAction ?? stored.correctiveAction,
      };
      if (mine.serviceCost != null) {
        version = await updateServiceCost(currentWo.id, mine.serviceCost, version);
        stored = { ...stored, serviceCost: mine.serviceCost };
      }
    };
    try {
      try {
        await persist();
      } catch (err) {
        if (!isRecordChangedElsewhere(err)) throw err;
        const fresh = await getWoForCloseOut(currentWo.id);
        const theirs = storedOf(fresh.wo, fresh.failure_detail);
        version = fresh.wo.row_version;
        if (!sameStored(theirs, stored)) {
          // A close-out field was changed elsewhere: its values replace the screen, with the
          // conflict message; nothing typed here is saved over them.
          stored = theirs;
          applyForm(formFromStored(fresh.wo, fresh.failure_detail));
          throw err;
        }
        // Only other fields of the work order moved (a header action, an execution entry):
        // the close-out typed here is saved on the new version.
        await persist();
      }
      setDetailSuccess(true);
      // "Suggéré par IA, conservé par <personne>": the values are in the save's own audit.
      const accepted = acceptedFields(aiAtSave);
      if (accepted.length > 0) {
        void noteAcceptedCoding(currentWo.id, accepted).catch(() => undefined);
      }
      // Marks a proposal added during the save stay: those values are not saved yet.
      const done = (s: ReadonlySet<CodingField>) =>
        new Set([...s].filter((f) => !aiAtSave.ai.has(f)));
      setAiFields(done);
      setUnconfirmed(done);
      await refreshActiveWo();
      try {
        gates = await evaluateWoCompletionGates(currentWo.id);
        setCompletionGates(gates);
      } catch {
        /* keep previous gates */
      }
    } catch (err) {
      setDetailError(describeAppError(err).title);
      if (isRecordChangedElsewhere(err)) await refreshActiveWo();
    } finally {
      loadedCloseOut.current = stored;
      setLoadedVersion(version);
      // The reasons of a refused close that this save answered leave the screen.
      const nowStored = stored;
      const rule = undeterminedCauseRule(gates);
      setBlockingReasons((r) => reasonsLeftBySave(r, nowStored, rule));
      setSavingDetails(false);
    }
  }, [
    canEdit,
    loadedVersion,
    currentWo,
    symptomId,
    causeNotDetermined,
    failureModeId,
    failureCauseId,
    failureEffectId,
    failureMechanismId,
    detectionMethodId,
    repairType,
    narrative,
    rootCauseSummary,
    correctiveAction,
    serviceCost,
    isFailure,
    refreshActiveWo,
    applyForm,
    aiFields,
    unconfirmed,
    completionGates,
    tAi,
  ]);

  // ── AI coding proposal (OT structurer) ─────────────────────────────────

  // Read when the answer comes (it may take a minute): the values on screen then, not at the click.
  const codingNow = useRef({
    symptom: symptomId,
    mode: failureModeId,
    cause: failureCauseId,
    mechanism: failureMechanismId,
    detection: detectionMethodId,
    effect: failureEffectId,
    causeNotDetermined,
    causeWritten: rootCauseSummary.trim() !== "",
  });
  codingNow.current = {
    symptom: symptomId,
    mode: failureModeId,
    cause: failureCauseId,
    mechanism: failureMechanismId,
    detection: detectionMethodId,
    effect: failureEffectId,
    causeNotDetermined,
    causeWritten: rootCauseSummary.trim() !== "",
  };

  const applyCodingProposal = useCallback((proposal: CodingProposal): number => {
    const { causeNotDetermined, causeWritten, ...current } = codingNow.current;
    const { values, filled } = suggestionsFor(current, proposal);
    // "Cause non déterminée" locks the cause and mechanism, which also need a written cause.
    const kept = proposableFields(filled, { causeNotDetermined, causeWritten });
    // Each setter keeps a value chosen in the same instant.
    if (kept.includes("symptom")) setSymptomId((v) => v ?? values.symptom ?? null);
    if (kept.includes("mode")) setFailureModeId((v) => v ?? values.mode ?? null);
    if (kept.includes("cause")) setFailureCauseId((v) => v ?? values.cause ?? null);
    if (kept.includes("mechanism")) setFailureMechanismId((v) => v ?? values.mechanism ?? null);
    if (kept.includes("detection")) setDetectionMethodId((v) => v ?? values.detection ?? null);
    if (kept.includes("effect")) setFailureEffectId((v) => v ?? values.effect ?? null);
    setAiFields((s) => new Set([...s, ...kept]));
    setUnconfirmed((s) => new Set([...s, ...kept.filter((f) => CONFIRM_FIELDS.includes(f))]));
    return kept.length;
  }, []);

  // Locked fields keep their AI mark hidden; un-ticking the box shows it again.
  const aiShown = (field: CodingField) =>
    aiFields.has(field) && !(causeNotDetermined && LOCKED_BY_CAUSE_ND.includes(field));
  // ── "Vraie panne" ──────────────────────────────────────────────────────

  const handleFailureFlag = useCallback(
    (next: boolean) => {
      if (!canEdit) return;
      setSavingFailureFlag(true);
      setFailureFlagError(null);
      return setWorkOrderFailureFlag({
        wo_id: currentWo.id,
        is_failure: next,
        expected_row_version: currentWo.row_version,
      })
        .then(async (updated) => {
          setCurrentWo(updated);
          setIsFailure(updated.is_failure ?? null);
          followOwnWrite(currentWo.row_version, updated.row_version);
          setBlockingReasons((r) => reasonsLeftByFailureFlag(r, next));
          await refreshActiveWo();
        })
        .catch((err: unknown) => setFailureFlagError(describeAppError(err).title))
        .finally(() => setSavingFailureFlag(false));
    },
    [canEdit, currentWo.id, currentWo.row_version, followOwnWrite, refreshActiveWo],
  );

  // ── Submit verification ────────────────────────────────────────────────

  const handleSaveVerification = useCallback(() => {
    const actorId = info?.user_id;
    if (!canEdit || !actorId || !verificationResult) return;
    setSavingVerification(true);
    setVerificationError(null);
    return saveVerification({
      wo_id: currentWo.id,
      verified_by_id: actorId,
      result: verificationResult,
      return_to_service_confirmed: returnToServiceConfirmed,
      recurrence_risk_level: null,
      notes: verificationNotes.trim() || null,
      expected_row_version: currentWo.row_version,
    })
      .then(async ([verification, updatedWo]) => {
        setSelfVerified((was) => was || verification.self_verified === true);
        setVerifications((list) => [...list.filter((v) => v.id !== verification.id), verification]);
        setVerifyAgain(false);
        setCurrentWo(updatedWo);
        followOwnWrite(currentWo.row_version, updatedWo.row_version);
        setBlockingReasons((r) =>
          reasonsLeftByVerification(r, verificationResult, returnToServiceConfirmed),
        );
        setVerificationResult("");
        setReturnToServiceConfirmed(false);
        setVerificationNotes("");
        await refreshActiveWo();
      })
      .catch((err: unknown) => {
        const reasons = appErrorReasons(err);
        setVerificationError({
          title: reasons.map((r) => r.text).join(" ") || describeAppError(err).title,
          lifted: liftedByARule(reasons),
          anotherPerson: needsAnotherPerson(reasons),
        });
      })
      .finally(() => setSavingVerification(false));
  }, [
    canEdit,
    currentWo,
    info,
    verificationResult,
    returnToServiceConfirmed,
    verificationNotes,
    refreshActiveWo,
    followOwnWrite,
  ]);

  // ── Close WO ───────────────────────────────────────────────────────────

  const handleClose = useCallback(() => {
    const actorId = info?.user_id;
    if (!canClose || !actorId) return;
    setClosing(true);
    setBlockingReasons([]);
    setCloseError(null);
    return closeWo({
      wo_id: currentWo.id,
      actor_id: actorId,
      expected_row_version: currentWo.row_version,
      ...(currentWo.production_impact_id != null
        ? {
            no_downtime_attestation: noDowntimeAttestation,
            no_downtime_attestation_reason: noDowntimeReason.trim() || null,
          }
        : {}),
      fmeca_parts_override_reason: fmecaOverrideReason.trim() || null,
      fmeca_parts_override_signed_by_id:
        fmecaOverrideSignerId.trim() !== "" ? Number(fmecaOverrideSignerId) : null,
      fmeca_parts_override_signer_password: fmecaOverrideSignerPassword || null,
      ...(isCorrectiveWo(currentWo) ? { is_failure: realFailureShown(isFailure) } : {}),
    })
      .then(() => {
        void refreshActiveWo();
        onClosed();
      })
      .catch((err: unknown) => {
        if (err instanceof CloseoutBlockingError) {
          setBlockingReasons(err.reasons);
          if (err.reasons.some((r) => r.code?.startsWith(FMECA_PARTS_REFUSAL))) {
            setFmecaAsked(true);
          }
        } else {
          setCloseError(describeAppError(err).title);
        }
      })
      .finally(() => setClosing(false));
  }, [
    canClose,
    currentWo,
    info,
    onClosed,
    refreshActiveWo,
    noDowntimeAttestation,
    noDowntimeReason,
    fmecaOverrideReason,
    fmecaOverrideSignerId,
    fmecaOverrideSignerPassword,
    isFailure,
  ]);

  const { withPaperPermit, dialog: paperPermitDialog } = usePaperPermitQuestion(currentWo);
  const handleReopen = useCallback(() => {
    const actorId = info?.user_id;
    if (!canEdit || !canReopen || !actorId) return;
    const reason = reopenReason.trim();
    if (!reason) {
      setReopenError(t("closeout.reopenReasonRequired"));
      return;
    }
    const remaining = reopenTarget === "in_progress" ? parseRemainingHours(reopenRemaining) : null;
    if (remaining === "invalid") {
      setReopenError(t("remainingTime.invalid"));
      return;
    }
    setReopening(true);
    setReopenError(null);
    withPaperPermit((confirmed) =>
      withStepUp(() =>
        reopenWo({
          wo_id: currentWo.id,
          actor_id: actorId,
          expected_row_version: currentWo.row_version,
          reason,
          target_status: reopenTarget,
          estimated_remaining_hours: remaining,
          paper_permit_confirmed: confirmed,
        }),
      ),
    )
      .then(async (updated) => {
        // The paper permit is not in place yet: the work order stays as it was.
        if (!updated) return;
        setCurrentWo(updated);
        setSelfVerified(false);
        setVerifications([]);
        followOwnWrite(currentWo.row_version, updated.row_version);
        setReopenReason("");
        setReopenRemaining("");
        await refreshActiveWo();
      })
      .catch(async (err: unknown) => {
        setReopenError(appErrorReason(err));
        // As for the start: the next try is made on the order as it is now.
        if (isRecordChangedElsewhere(err)) await refreshActiveWo();
      })
      .finally(() => setReopening(false));
  }, [
    canEdit,
    canReopen,
    info?.user_id,
    reopenReason,
    reopenTarget,
    reopenRemaining,
    currentWo.id,
    currentWo.row_version,
    refreshActiveWo,
    followOwnWrite,
    withStepUp,
    withPaperPermit,
    t,
  ]);

  // ── Render ──────────────────────────────────────────────────────────────

  // Same rules as the backend (`save_failure_detail`, `update_wo_rca`, `update_service_cost`):
  // the edit right at the work order's site, on a work order neither closed nor cancelled.
  const stateBlocker =
    statusCode === "closed"
      ? t("closeout.blocked.closed")
      : statusCode === "cancelled"
        ? t("closeout.blocked.cancelled")
        : null;
  // The reasons read the rights from this panel's own read, the one `rightsKnown` describes: the
  // `canEdit` prop comes from the dialog's separate read, which may still be loading or have failed.
  const hasEditRight = can(P.OT_EDIT);
  /** "Droit requis" for the edit right, once the rights are known to lack it. */
  const editRightReason = rightsKnown && !hasEditRight ? rightRequired(P.OT_EDIT) : null;
  const isDetailEditable = stateBlocker === null && canEdit && execution.blocker === null;
  /** Why saving the details is greyed (null while the rights load or cannot be read). */
  const detailBlocker = stateBlocker ?? editRightReason ?? execution.blocker;
  /** Why "Soumettre vérification" is greyed: the right, else what is still to fill in. */
  const verifyBlocker =
    editRightReason ??
    (!canEdit
      ? null
      : !verificationResult
        ? t("closeout.verifyNeedsResult")
        : verificationResult === "pass" && !returnToServiceConfirmed
          ? t("closeout.verifyNeedsReturnToService", { box: t("closeout.returnToService") })
          : null);
  // Closing needs `ot.close` (`close_wo`): someone who works on the order without it sees the
  // step greyed with the right it needs; with the right, someone who does not carry it out sees
  // it greyed with who it is assigned to (the rule never stands in for the right).
  const closeBlocker =
    rightsKnown && hasEditRight && !canClose
      ? rightRequired(P.OT_CLOSE)
      : canClose
        ? execution.blocker
        : null;

  useEffect(() => {
    if (statusCode !== "closed") return;
    let cancelled = false;
    getSetting(REOPEN_WINDOW_SETTING, "tenant")
      .then((setting) => {
        if (cancelled) return;
        const days = setting ? Number(JSON.parse(setting.setting_value_json)) : Number.NaN;
        if (Number.isFinite(days) && days >= 0) {
          setReopenWindowDays(days);
          setReopenWindowError(null);
        } else {
          setReopenWindowDays(null);
          setReopenWindowError(t("closeout.reopenWindowMissing"));
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) setReopenWindowError(describeAppError(err).title);
      });
    return () => {
      cancelled = true;
    };
  }, [statusCode, t]);

  const closedDaysAgo =
    currentWo.closed_at != null
      ? (Date.now() - new Date(currentWo.closed_at).getTime()) / 86_400_000
      : null;
  const closedWithinWindow =
    statusCode === "closed" &&
    reopenWindowDays != null &&
    closedDaysAgo != null &&
    closedDaysAgo <= reopenWindowDays;
  const canOfferReopen = statusCode === "completed" || closedWithinWindow;
  const closeoutProgress = completionGatesProgress(completionGates);
  // The newest verification that still counts for the work as it stands.
  const recorded = [...verifications]
    .sort((a, b) => String(b.verified_at).localeCompare(String(a.verified_at)) || b.id - a.id)
    .find((v) => v.counts !== false);
  const recordedBy = recorded
    ? (signerOptions.find((o) => o.value === String(recorded.verified_by_id))?.label ??
      t("closeout.recorded.unknownPerson"))
    : "";
  // "Cause non encore connue": refused by the policy, or what the close will then ask for.
  const causeUnknownRule = undeterminedCauseRule(completionGates);
  const causeUnknownRefused = causeUnknownRule?.allowed === false;
  let causeUnknownHint: string | null = null;
  if (causeUnknownRefused && isDetailEditable) {
    causeUnknownHint = t("closeout.causeNotDeterminedRefused");
  } else if (
    causeUnknownRule?.allowed &&
    isDetailEditable &&
    causeNotDetermined &&
    descriptionTooShort(narrative, causeUnknownRule)
  ) {
    causeUnknownHint = t("closeout.causeNotDeterminedDescribe", {
      min: causeUnknownRule.notes_min,
    });
  }

  return (
    <div className="space-y-6" ref={panelRef}>
      {StepUpDialogElement}
      {paperPermitDialog}
      <ConfirmDialog
        open={confirmAction !== null}
        onOpenChange={(next) => {
          if (!next) setConfirmAction(null);
        }}
        title={
          confirmAction === "close"
            ? t("closeout.confirmCloseTitle")
            : t("closeout.confirmVerifyTitle")
        }
        description={
          confirmAction === "close"
            ? t("closeout.confirmCloseDescription", { code: currentWo.code })
            : t("closeout.confirmVerifyDescription", {
                code: currentWo.code,
                result:
                  verificationResult === "pass"
                    ? t("closeout.resultPass")
                    : verificationResult === "fail"
                      ? t("closeout.resultFail")
                      : t("closeout.resultMonitor"),
                rts:
                  verificationResult === "pass" && returnToServiceConfirmed
                    ? t("closeout.confirmVerifyReturnToService")
                    : "",
              })
        }
        confirmLabel={
          confirmAction === "close"
            ? t("closeout.confirmCloseAction")
            : t("closeout.confirmVerifyAction")
        }
        destructive={confirmAction === "close"}
        onConfirm={async () => {
          // Errors stay inline in the panel (verification / close-out banners).
          await (confirmAction === "close" ? handleClose() : handleSaveVerification());
        }}
      />

      {completionGates.length > 0 && (
        <section className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-semibold">{t("closeout.progressTitle")}</h3>
            <span className="text-xs text-muted-foreground">
              {t("closeout.progressBadge", {
                done: closeoutProgress.done,
                total: closeoutProgress.total,
              })}
            </span>
          </div>
          <WoCompletionGatesChecklist gates={completionGates} showBlockingCount={false} />
        </section>
      )}

      {/* ══ Section 1 — Symptom & Narrative ══════════════════════════════ */}
      <section className="space-y-4">
        <SectionHeader
          icon={<AlertCircle className="h-4 w-4" />}
          title={t("closeout.sectionSymptom")}
        />

        <div className="space-y-2">
          <CodingLabel
            htmlFor="wo-symptom"
            text={t("closeout.observedSymptom")}
            ai={aiShown("symptom")}
          />
          <ReferenceCombobox
            id="wo-symptom"
            referenceType="work.symptom"
            valueMode="id"
            value={symptomId != null ? String(symptomId) : null}
            onChange={(idStr) => {
              setSymptomId(idStr ? Number(idStr) : null);
              keepOwn("symptom");
            }}
            allowClear
            allowCreate={false}
            placeholder={t("closeout.selectSymptom")}
            disabled={!isDetailEditable}
          />
        </div>

        <div className="space-y-2">
          <Label htmlFor="wo-narrative">{t("closeout.narrative")}</Label>
          <Textarea
            aiAssist
            id="wo-narrative"
            placeholder={t("closeout.narrativePlaceholder")}
            value={narrative}
            onChange={(e) => setNarrative(e.target.value)}
            disabled={!isDetailEditable}
            rows={3}
          />
        </div>
      </section>

      {/* ══ Section 2 — Failure Analysis ═════════════════════════════════ */}
      <section className="space-y-4">
        <SectionHeader
          icon={<WrenchIcon className="h-4 w-4" />}
          title={t("closeout.sectionFailure")}
          action={
            <WoCodingAssist
              woId={currentWo.id}
              disabled={!isDetailEditable || savingDetails}
              text={() =>
                // Line labels for the model (its instruction is in French), never shown.
                codingText([
                  ["Demande", currentWo.title],
                  ["Description", currentWo.description],
                  ["Constat", narrative],
                  ["Cause notée", rootCauseSummary],
                  ["Action", correctiveAction],
                ])
              }
              onProposal={applyCodingProposal}
            />
          }
        />
        {isCorrectiveWo(currentWo) && (
          <div className="space-y-2">
            <div className="flex items-center gap-2">
              <Switch
                id="wo-real-failure"
                checked={realFailureShown(isFailure)}
                onCheckedChange={(v) => void handleFailureFlag(v)}
                disabled={!isDetailEditable || savingFailureFlag}
                aria-labelledby="wo-real-failure-label"
              />
              <Label id="wo-real-failure-label" htmlFor="wo-real-failure">
                {t("closeout.realFailure")}
              </Label>
              <HelpHint label={t("closeout.realFailure")}>{t("closeout.realFailureHelp")}</HelpHint>
            </div>
            {failureFlagError && <ErrorBanner message={failureFlagError} />}
          </div>
        )}
        <p className="text-xs text-muted-foreground">{t("closeout.isoFailureTaxonomyHint")}</p>

        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <Checkbox
              id="wo-cause-nd"
              checked={causeNotDetermined}
              onCheckedChange={(v) => setCauseNotDetermined(Boolean(v))}
              disabled={!isDetailEditable || (causeUnknownRefused && !causeNotDetermined)}
              aria-describedby={causeUnknownHint ? "wo-cause-nd-hint" : undefined}
            />
            <Label htmlFor="wo-cause-nd" className="cursor-pointer">
              {t("closeout.causeNotDetermined")}
            </Label>
          </div>
          {causeUnknownHint && (
            <p id="wo-cause-nd-hint" className="text-xs text-muted-foreground">
              {causeUnknownHint}
            </p>
          )}
        </div>

        {/* Mode, cause and action first (what the next shift reads); the other ISO 14224 codes under them. Fields bottom-aligned: a chip under a long label never shifts its field. */}
        <div className="grid items-end gap-4 sm:grid-cols-2">
          <div className="space-y-2">
            <CodingLabel
              htmlFor="wo-failure-mode"
              text={t("closeout.failureMode")}
              ai={aiShown("mode")}
            />
            <ReferenceCombobox
              id="wo-failure-mode"
              referenceType="work.failure_mode"
              valueMode="id"
              narrow={{
                keep: (code) => failureModeFitsClass(code, wo.asset_class_code),
                showAllLabel: t("closeout.allFailureModes"),
              }}
              value={failureModeId != null ? String(failureModeId) : null}
              onChange={(idStr) => {
                setFailureModeId(idStr ? Number(idStr) : null);
                keepOwn("mode");
              }}
              allowClear
              allowCreate={false}
              placeholder={t("closeout.failureModePlaceholder")}
              disabled={!isDetailEditable}
            />
          </div>

          <div className="space-y-2">
            <CodingLabel
              htmlFor="wo-failure-cause"
              text={t("closeout.failureCause")}
              ai={aiShown("cause")}
              onConfirm={unconfirmed.has("cause") ? () => confirmAi("cause") : undefined}
            />
            <ReferenceCombobox
              id="wo-failure-cause"
              referenceType="work.failure_cause"
              valueMode="id"
              value={failureCauseId != null ? String(failureCauseId) : null}
              onChange={(idStr) => {
                setFailureCauseId(idStr ? Number(idStr) : null);
                keepOwn("cause");
              }}
              allowClear
              allowCreate={false}
              placeholder={t("closeout.failureCausePlaceholder")}
              disabled={!isDetailEditable || causeNotDetermined}
            />
          </div>
        </div>

        <div className="space-y-2">
          <Label htmlFor="wo-corrective-action">{t("closeout.correctiveAction")}</Label>
          <Textarea
            aiAssist
            id="wo-corrective-action"
            placeholder={t("closeout.correctiveActionPlaceholder")}
            value={correctiveAction}
            onChange={(e) => setCorrectiveAction(e.target.value)}
            disabled={!isDetailEditable}
            rows={3}
          />
        </div>

        <p className="text-xs font-medium text-muted-foreground">
          {t("closeout.otherCodingTitle")}
        </p>
        <div className="grid items-end gap-4 sm:grid-cols-3">
          <div className="space-y-2">
            <CodingLabel
              htmlFor="wo-failure-effect"
              text={t("closeout.failureEffect")}
              ai={aiShown("effect")}
            />
            <ReferenceCombobox
              id="wo-failure-effect"
              referenceType="work.failure_effect"
              valueMode="id"
              value={failureEffectId != null ? String(failureEffectId) : null}
              onChange={(idStr) => {
                setFailureEffectId(idStr ? Number(idStr) : null);
                keepOwn("effect");
              }}
              allowClear
              allowCreate={false}
              placeholder={t("closeout.failureEffectPlaceholder")}
              disabled={!isDetailEditable}
            />
          </div>

          <div className="space-y-2">
            <CodingLabel
              htmlFor="wo-failure-mechanism"
              text={t("closeout.iso.mechanism")}
              ai={aiShown("mechanism")}
              onConfirm={unconfirmed.has("mechanism") ? () => confirmAi("mechanism") : undefined}
            />
            <ReferenceCombobox
              id="wo-failure-mechanism"
              referenceType="work.failure_mechanism"
              valueMode="id"
              value={failureMechanismId != null ? String(failureMechanismId) : null}
              onChange={(idStr) => {
                setFailureMechanismId(idStr ? Number(idStr) : null);
                keepOwn("mechanism");
              }}
              allowClear
              allowCreate={false}
              placeholder={t("closeout.iso.mechanismPlaceholder")}
              disabled={!isDetailEditable || causeNotDetermined}
            />
          </div>

          <div className="space-y-2">
            <CodingLabel
              htmlFor="wo-detection-method"
              text={t("closeout.iso.detection")}
              ai={aiShown("detection")}
            />
            <ReferenceCombobox
              id="wo-detection-method"
              referenceType="work.detection_method"
              valueMode="id"
              value={detectionMethodId != null ? String(detectionMethodId) : null}
              onChange={(idStr) => {
                setDetectionMethodId(idStr ? Number(idStr) : null);
                keepOwn("detection");
              }}
              allowClear
              allowCreate={false}
              placeholder={t("closeout.iso.detectionPlaceholder")}
              disabled={!isDetailEditable}
            />
          </div>
        </div>
      </section>

      {/* ══ Section 3 — Action Performed ═════════════════════════════════ */}
      <section className="space-y-4">
        <SectionHeader icon={<Save className="h-4 w-4" />} title={t("closeout.sectionAction")} />

        <div className="space-y-2">
          <Label htmlFor="wo-root-cause">{t("closeout.rootCause")}</Label>
          <Textarea
            aiAssist
            id="wo-root-cause"
            placeholder={t("closeout.rootCausePlaceholder")}
            value={rootCauseSummary}
            onChange={(e) => setRootCauseSummary(e.target.value)}
            disabled={!isDetailEditable}
            rows={3}
          />
        </div>

        <div className="space-y-2">
          <Label>{t("closeout.repairType")}</Label>
          <div className="flex gap-4">
            {(["temporary", "permanent", "na"] as const).map((val) => (
              <label key={val} className="flex cursor-pointer items-center gap-1.5">
                <input
                  type="radio"
                  name="repair-type"
                  value={val}
                  checked={repairType === val}
                  onChange={() => setRepairType(val)}
                  disabled={!isDetailEditable}
                  className="accent-primary"
                />
                <span className="text-sm">
                  {val === "temporary"
                    ? t("closeout.temporary")
                    : val === "permanent"
                      ? t("closeout.permanent")
                      : t("closeout.notApplicable")}
                </span>
              </label>
            ))}
          </div>
        </div>

        <div className="space-y-2">
          <Label htmlFor="wo-service-cost">
            {t("closeout.serviceCost", { currency: currencyLabel })}
          </Label>
          <DecimalField
            id="wo-service-cost"
            decimals={2}
            min={0}
            placeholder="0.00"
            value={serviceCost.trim() === "" ? null : Number(serviceCost)}
            onValueChange={(v) => setServiceCost(v == null ? "" : String(v))}
            disabled={!isDetailEditable}
            className="w-40"
          />
        </div>

        {/* Save S1-S3 */}
        <div className="space-y-2">
          {detailError && <ErrorBanner message={detailError} />}
          {detailSuccess && <SuccessBanner message={t("closeout.detailsSaved")} />}
          {/* Greyed with its reason rather than hidden or refused after the click (L5-08). */}
          <Button
            onClick={() => void handleSaveDetails()}
            disabled={!isDetailEditable || savingDetails || loadedVersion == null}
            title={detailBlocker ?? undefined}
            aria-describedby={detailBlocker ? "wo-closeout-details-blocker" : undefined}
          >
            {savingDetails ? <Loader2 className="mr-2 animate-spin" /> : <Save className="mr-2" />}
            {t("closeout.saveDetails")}
          </Button>
          {detailBlocker ? (
            <p id="wo-closeout-details-blocker" className="text-xs text-text-muted">
              {detailBlocker}
            </p>
          ) : null}
        </div>
      </section>
      <section className="space-y-4">
        <SectionHeader
          icon={<ShieldCheck className="h-4 w-4" />}
          title={t("closeout.sectionReturn")}
        />

        {selfVerified ? (
          <StatusChip label={t("audit.selfVerified")} tone="warning" size="md" />
        ) : null}

        {/* 4b — Technical verification form */}
        {VERIFIABLE_STATUSES.has(statusCode) && (
          <div
            id={WO_VERIFICATION_ANCHOR}
            className="space-y-4 rounded-card border border-surface-border p-4"
          >
            <h4 className="text-sm font-medium text-text-primary">
              {t("closeout.technicalVerification")}
            </h4>

            {recorded ? (
              <div
                className={cn(
                  "space-y-1 rounded-tile border p-3 text-sm",
                  RECORDED_TONE[recorded.result] ?? RECORDED_TONE["monitor"],
                )}
                data-testid="wo-verification-recorded"
              >
                <p className="font-medium">
                  {t("closeout.recorded.result", {
                    result:
                      recorded.result === "pass"
                        ? t("closeout.resultPass")
                        : recorded.result === "fail"
                          ? t("closeout.resultFail")
                          : t("closeout.resultMonitor"),
                  })}
                  {recorded.return_to_service_confirmed
                    ? t("closeout.confirmVerifyReturnToService")
                    : ""}
                </p>
                <p>
                  {t("closeout.recorded.by", {
                    who: recordedBy,
                    date: formatDateTime(recorded.verified_at),
                  })}
                </p>
                {recorded.notes ? (
                  <p className="whitespace-pre-wrap break-words">{recorded.notes}</p>
                ) : null}
              </div>
            ) : null}
            {recorded && !verifyAgain ? (
              canEdit ? (
                <Button type="button" variant="outline" onClick={() => setVerifyAgain(true)}>
                  {t("closeout.recorded.again")}
                </Button>
              ) : null
            ) : (
              <>
                <div className="space-y-2">
                  <Label>{t("closeout.verificationResult")}</Label>
                  <div className="flex gap-4">
                    {(
                      [
                        {
                          value: "pass",
                          label: t("closeout.resultPass"),
                          cls: "text-tone-success-fg",
                        },
                        { value: "fail", label: t("closeout.resultFail"), cls: "text-destructive" },
                        {
                          value: "monitor",
                          label: t("closeout.resultMonitor"),
                          cls: "text-tone-warning-fg",
                        },
                      ] as const
                    ).map(({ value, label, cls }) => (
                      <label key={value} className="flex cursor-pointer items-center gap-1.5">
                        <input
                          type="radio"
                          name="verification-result"
                          value={value}
                          checked={verificationResult === value}
                          onChange={() => setVerificationResult(value)}
                          disabled={!canEdit || savingVerification}
                          className="accent-primary"
                        />
                        <span className={`text-sm ${cls}`}>{label}</span>
                      </label>
                    ))}
                  </div>
                </div>

                {verificationResult === "pass" && (
                  <div className="flex items-center gap-2">
                    <Checkbox
                      id="wo-rts-confirmed"
                      checked={returnToServiceConfirmed}
                      onCheckedChange={(v) => setReturnToServiceConfirmed(Boolean(v))}
                      disabled={!canEdit || savingVerification}
                    />
                    <Label htmlFor="wo-rts-confirmed" className="cursor-pointer">
                      {t("closeout.returnToService")}
                    </Label>
                  </div>
                )}

                <div className="space-y-2">
                  <Label htmlFor="wo-ver-notes">{t("closeout.verificationNotes")}</Label>
                  <Textarea
                    id="wo-ver-notes"
                    placeholder={t("closeout.verificationNotesPlaceholder")}
                    value={verificationNotes}
                    onChange={(e) => setVerificationNotes(e.target.value)}
                    disabled={!canEdit || savingVerification}
                    rows={2}
                  />
                </div>

                {verificationError && <ErrorBanner message={verificationError.title} />}
                {verificationError?.lifted ? (
                  <div>
                    <WorkingRulesLink />
                  </div>
                ) : null}
                {verificationError?.anotherPerson ? <OtherVerifierHelp /> : null}

                <Button
                  onClick={() => setConfirmAction("verify")}
                  disabled={
                    !canEdit ||
                    savingVerification ||
                    !verificationResult ||
                    (verificationResult === "pass" && !returnToServiceConfirmed)
                  }
                  title={verifyBlocker ?? undefined}
                  aria-describedby={verifyBlocker ? "wo-verify-blocker" : undefined}
                >
                  {savingVerification ? (
                    <Loader2 className="mr-2 animate-spin" />
                  ) : (
                    <ShieldCheck className="mr-2" />
                  )}
                  {t("closeout.submitVerification")}
                </Button>
                {verifyBlocker ? (
                  <p id="wo-verify-blocker" className="text-xs text-text-muted">
                    {verifyBlocker}
                  </p>
                ) : null}
              </>
            )}
          </div>
        )}

        {/* 4c — Closure */}
        {CLOSEABLE_STATUSES.has(statusCode) && canClose && execution.blocker === null && (
          <div
            id={WO_CLOSURE_ANCHOR}
            className="space-y-4 rounded-card border border-surface-border p-4"
          >
            <h4 className="text-sm font-medium text-text-primary">{t("closeout.closureTitle")}</h4>
            <p className="text-sm text-muted-foreground">{t("closeout.closureWarning")}</p>

            {currentWo.production_impact_id != null && (
              <div className="space-y-3 rounded-tile border border-surface-border bg-muted/30 p-3">
                <p className="text-sm text-muted-foreground">
                  {t("closeout.noDowntimeProductionHint")}
                </p>
                <div className="flex items-center gap-2">
                  <Checkbox
                    id="wo-no-dt-attest"
                    checked={noDowntimeAttestation}
                    onCheckedChange={(v) => setNoDowntimeAttestation(Boolean(v))}
                    disabled={closing}
                  />
                  <Label htmlFor="wo-no-dt-attest" className="cursor-pointer text-sm">
                    {t("closeout.noDowntimeAttestation")}
                  </Label>
                </div>
                {noDowntimeAttestation && (
                  <div className="space-y-1">
                    <Label htmlFor="wo-no-dt-reason">{t("closeout.noDowntimeReason")}</Label>
                    <Textarea
                      id="wo-no-dt-reason"
                      value={noDowntimeReason}
                      onChange={(e) => setNoDowntimeReason(e.target.value)}
                      disabled={closing}
                      rows={2}
                    />
                  </div>
                )}
              </div>
            )}
            {fmecaAsked ? (
              <div className="space-y-1 rounded-tile border border-surface-border bg-muted/20 p-3">
                <Label htmlFor="wo-fmeca-override-reason">
                  {t("closeout.fmecaOverrideReason")}
                </Label>
                <Textarea
                  id="wo-fmeca-override-reason"
                  value={fmecaOverrideReason}
                  onChange={(e) => setFmecaOverrideReason(e.target.value)}
                  disabled={closing}
                  rows={2}
                  placeholder={t("closeout.fmecaOverrideReasonPlaceholder")}
                />
                <Label htmlFor="wo-fmeca-override-signer-id">
                  {t("closeout.fmecaOverrideSignerId")}
                </Label>
                <Select
                  value={fmecaOverrideSignerId || "__none"}
                  onValueChange={(v) => setFmecaOverrideSignerId(v === "__none" ? "" : v)}
                  disabled={closing}
                >
                  <SelectTrigger id="wo-fmeca-override-signer-id">
                    <SelectValue placeholder={t("closeout.fmecaOverrideSignerIdPlaceholder")} />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__none">—</SelectItem>
                    {signerOptions.map((opt) => (
                      <SelectItem key={opt.value} value={opt.value}>
                        {opt.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Label htmlFor="wo-fmeca-override-signer-password">
                  {t("closeout.fmecaOverrideSignerPassword")}
                </Label>
                <Input
                  id="wo-fmeca-override-signer-password"
                  type="password"
                  autoComplete="off"
                  value={fmecaOverrideSignerPassword}
                  onChange={(e) => setFmecaOverrideSignerPassword(e.target.value)}
                  disabled={closing}
                  placeholder={t("closeout.fmecaOverrideSignerPasswordPlaceholder")}
                />
                <p className="text-xs text-muted-foreground">{t("closeout.fmecaOverrideHint")}</p>
              </div>
            ) : null}

            {/* Step-up authentication handled by withStepUp hook */}

            {/* Blocking errors from preflight */}
            {blockingReasons.length > 0 && (
              <div className="rounded-tile border border-destructive/50 bg-destructive/10 p-3">
                <p className="mb-2 text-sm font-medium text-destructive">
                  {t("closeout.blockingConditions")}
                </p>
                <ul className="space-y-1">
                  {blockingReasons.map((reason, i) => (
                    <li key={i} className="flex items-start gap-2 text-sm text-destructive">
                      <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                      <span>{reason.text}</span>
                    </li>
                  ))}
                </ul>
                {liftedByARule(blockingReasons) ? (
                  <div className="mt-2">
                    <WorkingRulesLink />
                  </div>
                ) : null}
              </div>
            )}

            {closeError && <ErrorBanner message={closeError} />}

            <Button
              variant="destructive"
              onClick={() => setConfirmAction("close")}
              disabled={closing}
            >
              {closing ? <Loader2 className="mr-2 animate-spin" /> : <Lock className="mr-2" />}
              {t("closeout.closeWo")}
            </Button>
          </div>
        )}

        {CLOSEABLE_STATUSES.has(statusCode) && closeBlocker && (
          <div
            id={WO_CLOSURE_ANCHOR}
            className="space-y-2 rounded-card border border-surface-border p-4"
            data-testid="wo-close-blocked"
          >
            <h4 className="text-sm font-medium text-text-primary">{t("closeout.closureTitle")}</h4>
            <Button
              variant="destructive"
              disabled
              title={closeBlocker}
              aria-describedby="wo-close-blocker"
            >
              <Lock className="mr-2" />
              {t("closeout.closeWo")}
            </Button>
            <p id="wo-close-blocker" className="text-xs text-text-muted">
              {closeBlocker}
            </p>
          </div>
        )}

        {links && (links.pm_plan_code || links.permits.length > 0) ? (
          <div
            className="rounded-tile border border-surface-border p-3 text-sm"
            data-testid="wo-links"
          >
            {links.pm_plan_code ? (
              <p>
                {t("closeout.linkedPm", {
                  code: links.pm_plan_code,
                  title: links.pm_plan_title ?? "",
                })}
              </p>
            ) : null}
            {links.permits.length > 0 ? (
              <div className="mt-1 flex flex-wrap items-center gap-2">
                <span>{t("closeout.linkedPermitsLabel")}</span>
                {links.permits.map((p) => (
                  <span key={p.id} className="inline-flex items-center gap-1.5">
                    <LinkedEntityBadge entity="permit" code={p.code} entityId={p.id} />
                    <StatusChip
                      label={tPermits(`status.${p.status}`, {
                        defaultValue: tPermits("status.unknown"),
                      })}
                      tone={toneOf(PERMIT_STATUS_TONE, p.status)}
                      flow="permit"
                      code={p.status}
                    />
                  </span>
                ))}
              </div>
            ) : null}
          </div>
        ) : null}

        {statusCode === "closed" && canReopen && !closedWithinWindow ? (
          <p className="text-sm text-muted-foreground">
            {reopenWindowError ??
              (reopenWindowDays != null
                ? t("closeout.reopenWindowPassed", { days: reopenWindowDays })
                : null)}
          </p>
        ) : null}

        {canOfferReopen && canEdit && canReopen && (
          <div className="space-y-3 rounded-card border border-surface-border p-4">
            <h4 className="flex items-center gap-2 text-sm font-medium text-text-primary">
              <RotateCcw className="h-4 w-4" />
              {t("closeout.reopenTitle")}
            </h4>
            <p className="text-sm text-muted-foreground">
              {statusCode === "closed"
                ? t("closeout.reopenClosedHint", { days: reopenWindowDays ?? 0 })
                : t("closeout.reopenHint")}
            </p>
            <div className="field-row grid gap-3 md:grid-cols-2">
              <div className="space-y-1">
                <Label>{t("closeout.reopenTarget")}</Label>
                <Select
                  value={reopenTarget}
                  onValueChange={(v) => setReopenTarget(v as "in_progress" | "planning")}
                  disabled={reopening}
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="in_progress">
                      {t("closeout.reopenTargetInProgress")}
                    </SelectItem>
                    <SelectItem value="planning">{t("closeout.reopenTargetPlanning")}</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1">
                <Label htmlFor="wo-reopen-reason">{t("closeout.reopenReason")}</Label>
                <Textarea
                  id="wo-reopen-reason"
                  value={reopenReason}
                  onChange={(e) => setReopenReason(e.target.value)}
                  disabled={reopening}
                  rows={2}
                  placeholder={t("closeout.reopenReasonPlaceholder")}
                />
              </div>
              {/* The remaining time is read against a permit's validity: none on paper. */}
              {reopenTarget === "in_progress" && !permitOnPaper(currentWo) && (
                <WoRemainingHoursField
                  id="wo-reopen-remaining-hours"
                  value={reopenRemaining}
                  onChange={setReopenRemaining}
                  disabled={reopening}
                />
              )}
            </div>
            {reopenTarget === "in_progress" ? (
              <WoStartQualificationCard
                workOrderId={currentWo.id}
                refreshKey={currentWo.row_version}
              />
            ) : null}
            {reopenError && <ErrorBanner message={reopenError} />}
            <Button
              variant="outline"
              onClick={handleReopen}
              disabled={
                reopening ||
                !reopenReason.trim() ||
                (reopenTarget === "in_progress" &&
                  parseRemainingHours(reopenRemaining) === "invalid")
              }
            >
              {reopening ? (
                <Loader2 className="mr-2 animate-spin" />
              ) : (
                <RotateCcw className="mr-2" />
              )}
              {t("closeout.reopenSubmit")}
            </Button>
          </div>
        )}
      </section>
    </div>
  );
}
