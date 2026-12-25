import { Printer } from "lucide-react";
import { type FormEvent, useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { LinkedEntityBadge } from "@/components/common/LinkedEntityBadge";
import {
  Badge,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  FormField,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Textarea,
} from "@/components/ui";
import { Checkbox } from "@/components/ui/checkbox";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { ErrorState } from "@/components/ui/data-state";
import { DateTimeField } from "@/components/ui/date-time-field";
import { StatusChip } from "@/components/ui/status-chip";
import { holdForBadTime } from "@/components/ui/time-input";
import { ISOLATION_STATE_TONE, PERMIT_STATUS_TONE, toneOf } from "@/design-system/tone";
import { useSession } from "@/hooks/use-session";
import { appErrorReason } from "@/lib/app-error";
import {
  type PermitSafetyContent,
  type ProposedIsolationPoint,
  getPermitSafetyContent,
  listPermitProposedIsolationPoints,
} from "@/services/permit-safety-service";
import {
  type IsolationOption,
  type IsolationOptions,
  type LotoCardViewRecord,
  type PermitHandoverLogRecord,
  type PermitIsolationRecord,
  type PermitSuspensionRecord,
  type WorkPermitRecord,
  applyPermitIsolation,
  cancelPermitIsolation,
  getLotoCardView,
  listPermitContactMethods,
  listPermitHandoverLogs,
  listPermitIsolationOptions,
  listPermitIsolations,
  listPermitSuspensions,
  recordLotoCardPrint,
  recordPermitIsolationRemoved,
  setWorkPermitStatus,
  checkWorkPermitApproval,
  getWorkPermit,
  suspendWorkPermit,
  updateWorkPermit,
  upsertPermitIsolation,
  verifyPermitIsolation,
  verifyPermitIsolationRemoval,
} from "@/services/permit-service";
import { formatDateTime } from "@/utils/format-date";
import type { PermitHandoverRoleOption, WorkPermitStatus } from "@shared/ipc-types";
import { P } from "@shared/rbac/permissions.generated";

import { ForcedRemovalDialog } from "./ForcedRemovalDialog";
import { PermitHandoverForm } from "./PermitHandoverForm";
import { PermitSafetyContentPanel } from "./PermitSafetyContentPanel";
import { PermitNoSiteBadge, usePermitAccess } from "./PermitSiteScope";
import { PermitWorkersPanel } from "./PermitWorkersPanel";
import { WorkerInformedDialog } from "./WorkerInformedDialog";
import { noticeClockBehind } from "./clock-behind";
import { printLotoCard, printPermitLotoSheet } from "./loto-card-print";
import {
  APPROVED_ON_STATUSES,
  ISOLATION_REMOVAL_STATUSES,
  ISOLATION_SETUP_STATUSES,
  PERMIT_EDITABLE_STATUSES,
  activationBlocker,
  canCancel,
  canCancelIsolation,
  closeBlocker,
  formatAssetLabel,
  isPermitOverdue,
  isolationState,
  localInputToIso,
  nextTransitions,
  optionLabel,
  toLocalInputValue,
} from "./permit-rules";
import { usePermitTypeName } from "./permit-type-name";

interface PermitDetailPanelProps {
  permit: WorkPermitRecord;
  /** Called with the updated permit after any write so the page can refresh lists. */
  onChanged: (permit: WorkPermitRecord) => void;
}

/** Longest zero-energy test comment kept (`permit::domain::MAX_ZERO_ENERGY_NOTE_CHARS`). */
const MAX_ZERO_ENERGY_NOTE_CHARS = 500;

/** Energy type and method are ids of the governed lists (`permit::energy_reference`). */
const EMPTY_ISOLATION = { point: "", energy: "", method: "", lock: "" };

/** Steps whose meaning is spelled out under the buttons (`transition.next.*`). */
const NEXT_STEP_HINTS: ReadonlySet<string> = new Set([
  "pending_review",
  "approved",
  "issued",
  "active",
]);

export function PermitDetailPanel({ permit, onChanged }: PermitDetailPanelProps) {
  const { t, i18n } = useTranslation("permits");
  const typeName = usePermitTypeName();
  const { info: session } = useSession();
  // Every action is checked at the permit's site, as the backend does; no button while the rights
  // at that site load (an explicit gate, as the work-order gate card and the create dialog have).
  const access = usePermitAccess(permit);
  const canIssue = !access.loading && access.can(P.PTW_ISSUE);
  const canClose = !access.loading && access.can(P.PTW_CLOSE);
  const canHseApprove = !access.loading && access.can(P.PTW_HSE_APPROVE);
  const canLockOwn = !access.loading && access.can(P.PTW_LOCK_OWN);
  const me = session?.user_id ?? null;

  const [isolations, setIsolations] = useState<PermitIsolationRecord[]>([]);
  const [suspensions, setSuspensions] = useState<PermitSuspensionRecord[]>([]);
  const [handovers, setHandovers] = useState<PermitHandoverLogRecord[]>([]);
  const [cardView, setCardView] = useState<LotoCardViewRecord | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Isolations / suspensions / hand-overs could not be read: never shown as "none". */
  const [childrenError, setChildrenError] = useState<unknown>(null);
  const [childrenLoading, setChildrenLoading] = useState(true);
  const [options, setOptions] = useState<IsolationOptions | null>(null);
  const [contactMethods, setContactMethods] = useState<PermitHandoverRoleOption[]>([]);
  const [optionsError, setOptionsError] = useState<unknown>(null);
  const [optionsReload, setOptionsReload] = useState(0);
  /** L4-03 / L4-04: content, HSE approval, gas tests and the server's issue blockers. */
  const [safety, setSafety] = useState<PermitSafetyContent | null>(null);
  const [safetyError, setSafetyError] = useState<unknown>(null);
  /** L4-12: the isolation points of the permit's equipment, proposed on the isolation form. */
  const [proposed, setProposed] = useState<ProposedIsolationPoint[]>([]);
  const [proposedError, setProposedError] = useState<unknown>(null);

  const [isoDraft, setIsoDraft] = useState(EMPTY_ISOLATION);
  const [isoSubmitted, setIsoSubmitted] = useState(false);
  const [suspendOpen, setSuspendOpen] = useState(false);
  const [suspendDraft, setSuspendDraft] = useState({ reason: "", conditions: "" });
  const [cancelOpen, setCancelOpen] = useState(false);
  /** L4-15: the reason a permit is cancelled (required). */
  const [cancelReason, setCancelReason] = useState("");
  /** The planned isolation line whose cancellation is being confirmed. */
  const [cancelLine, setCancelLine] = useState<PermitIsolationRecord | null>(null);
  /** The isolation whose lock removal waits for the confirmation dialog. */
  const [removalConfirm, setRemovalConfirm] = useState<PermitIsolationRecord | null>(null);
  /** The applier's own lock whose taking off waits for the confirmation dialog. */
  const [takeOffConfirm, setTakeOffConfirm] = useState<PermitIsolationRecord | null>(null);
  /** The isolation whose forced removal (applier absent) is being recorded. */
  const [forcedFor, setForcedFor] = useState<PermitIsolationRecord | null>(null);
  /** The forced removal whose worker is being recorded as told. */
  const [informFor, setInformFor] = useState<PermitIsolationRecord | null>(null);
  /** L4-13: the isolation being verified, with its zero-energy test (confirmed + comment). */
  const [verifyFor, setVerifyFor] = useState<PermitIsolationRecord | null>(null);
  const [zeroEnergyDone, setZeroEnergyDone] = useState(false);
  const [zeroEnergyNote, setZeroEnergyNote] = useState("");
  const [editingExpiry, setEditingExpiry] = useState<string | null>(null);

  /**
   * Four-eyes for the session user, asked of the server without approving (L4-14): the approve
   * step is greyed with the server's own reason instead of failing after the click. `undefined`
   * while it is asked; the approval itself is checked again when made.
   */
  const [approvalRefusal, setApprovalRefusal] = useState<string | null | undefined>(null);
  useEffect(() => {
    if (permit.status !== "pending_review" || !canIssue) {
      setApprovalRefusal(null);
      return;
    }
    let cancelled = false;
    setApprovalRefusal(undefined);
    checkWorkPermitApproval(permit.id)
      .then(() => {
        if (!cancelled) setApprovalRefusal(null);
      })
      .catch((e: unknown) => {
        if (!cancelled) setApprovalRefusal(appErrorReason(e));
      });
    return () => {
      cancelled = true;
    };
  }, [permit.id, permit.status, permit.row_version, canIssue]);

  const fmt = (v: string | null) => (v ? formatDateTime(v, i18n.language) : t("detail.none"));
  /** Who did a step and when (four-eyes record); a person no longer readable is named as such. */
  const byAt = (name: string | null, at: string | null) =>
    t("detail.byAt", { name: name ?? t("detail.unknownPerson"), date: fmt(at) });

  const loadChildren = useCallback(async () => {
    setChildrenLoading(true);
    try {
      const [iso, susp, hand] = await Promise.all([
        listPermitIsolations(permit.id),
        listPermitSuspensions(permit.id),
        listPermitHandoverLogs(permit.id),
      ]);
      setIsolations(iso);
      setSuspensions(susp);
      setHandovers(hand);
      setChildrenError(null);
    } catch (e) {
      setChildrenError(e);
    } finally {
      setChildrenLoading(false);
    }
  }, [permit.id]);

  // Choices of the isolation form (energy types, the plant's methods), read with the permit right.
  useEffect(() => {
    let cancelled = false;
    setOptionsError(null);
    listPermitIsolationOptions()
      .then((o) => {
        if (!cancelled) setOptions(o);
      })
      .catch((e: unknown) => {
        if (!cancelled) setOptionsError(e);
      });
    return () => {
      cancelled = true;
    };
  }, [optionsReload]);

  // The records keep the code of the plant's contact method: its label is read when one is shown.
  const showsContactMethod = isolations.some(
    (iso) => iso.forced_contact_attempts.length > 0 || iso.informed_method != null,
  );
  useEffect(() => {
    if (!showsContactMethod) return;
    let cancelled = false;
    listPermitContactMethods()
      .then((m) => {
        if (!cancelled) setContactMethods(m);
      })
      // The code stays readable without its label.
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [showsContactMethod]);
  const contactMethodLabel = (code: string) =>
    contactMethods.find((m) => m.code === code)?.label ?? code;

  const optionById = useMemo(() => {
    const map = new Map<number, IsolationOption>();
    for (const o of [...(options?.energy_types ?? []), ...(options?.isolation_methods ?? [])]) {
      map.set(o.id, o);
    }
    return map;
  }, [options]);

  const lang = i18n.resolvedLanguage || i18n.language;
  const energyLabel = (iso: PermitIsolationRecord) =>
    iso.energy_type_id != null
      ? optionLabel(optionById.get(iso.energy_type_id), lang) ||
        (iso.energy_type_label ?? t("isolation.notSet"))
      : t("isolation.notSet");
  const methodLabel = (iso: PermitIsolationRecord) =>
    iso.isolation_method_id != null
      ? optionLabel(optionById.get(iso.isolation_method_id), lang) ||
        (iso.isolation_method_label ?? t("isolation.notSet"))
      : t("isolation.notSet");

  const loadSafety = useCallback(async () => {
    try {
      setSafety(await getPermitSafetyContent(permit.id));
      setSafetyError(null);
    } catch (e) {
      setSafetyError(e);
    }
    try {
      setProposed(await listPermitProposedIsolationPoints(permit.id));
      setProposedError(null);
    } catch (e) {
      setProposedError(e);
    }
  }, [permit.id]);

  useEffect(() => {
    setError(null);
    setChildrenError(null);
    setCardView(null);
    setEditingExpiry(null);
    void loadChildren();
    void loadSafety();
  }, [loadChildren, loadSafety, permit.row_version]);

  /** Runs a write, then reloads children; surfaces backend errors inline. */
  const run = async (fn: () => Promise<WorkPermitRecord | void>): Promise<boolean> => {
    setBusy(true);
    setError(null);
    try {
      const updated = await fn();
      if (updated) onChanged(updated);
      await loadChildren();
      await loadSafety();
      return true;
    } catch (e) {
      setError(appErrorReason(e));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const transition = (to: WorkPermitStatus, reason?: string) =>
    run(() =>
      setWorkPermitStatus({
        id: permit.id,
        status: to,
        expected_row_version: permit.row_version,
        ...(reason != null ? { reason } : {}),
      }),
    );

  const handleCancel = async (e: FormEvent) => {
    e.preventDefault();
    if (!cancelReason.trim()) return;
    // A refusal is shown on the permit; the dialog stays open so the reason is not lost.
    if (await transition("cancelled", cancelReason.trim())) {
      setCancelOpen(false);
      setCancelReason("");
    }
  };

  const blockerFor = (to: WorkPermitStatus): string | null => {
    // Without the isolations the safety gates cannot be explained: no lifecycle step offered.
    if (childrenError != null || childrenLoading) return "gate.isolationsUnavailable";
    // The issue gate is the server's (`permit::safety_content`): its verdict is shown, never guessed.
    if (to === "issued") {
      if (safetyError != null) return "safety.loadError";
      if (safety == null) return "safety.loading";
      if (safety.issue_blockers.length > 0) return "safety.issueBlocked";
    }
    if (to === "active") return activationBlocker(permit, isolations);
    if (to === "closed") return closeBlocker(isolations);
    if (to === "handed_back" && handovers.length === 0) return "gate.handoverRequired";
    return null;
  };

  const isolationAction = (iso: PermitIsolationRecord, fn: typeof applyPermitIsolation) =>
    run(async () => {
      await fn({ isolation_id: iso.id, expected_row_version: iso.row_version, lock_number: null });
    });

  const openVerify = (iso: PermitIsolationRecord) => {
    setError(null);
    setZeroEnergyDone(false);
    setZeroEnergyNote("");
    setVerifyFor(iso);
  };

  const zeroEnergyReady =
    zeroEnergyDone &&
    zeroEnergyNote.trim().length > 0 &&
    zeroEnergyNote.trim().length <= MAX_ZERO_ENERGY_NOTE_CHARS;

  const handleVerify = async (e: FormEvent) => {
    e.preventDefault();
    const iso = verifyFor;
    if (!iso || !zeroEnergyReady) return;
    // A refusal is shown in the dialog; it stays open so the comment is not lost.
    const ok = await run(async () => {
      await verifyPermitIsolation({
        isolation_id: iso.id,
        expected_row_version: iso.row_version,
        lock_number: null,
        zero_energy_confirmed: true,
        zero_energy_note: zeroEnergyNote.trim(),
      });
    });
    if (ok) setVerifyFor(null);
  };

  const handleAddIsolation = async (e: FormEvent) => {
    e.preventDefault();
    setIsoSubmitted(true);
    if (!isoDraft.point.trim() || !isoDraft.energy || !isoDraft.method) return;
    const ok = await run(async () => {
      await upsertPermitIsolation({
        id: null,
        permit_id: permit.id,
        isolation_point: isoDraft.point,
        energy_type_id: Number(isoDraft.energy),
        isolation_method_id: Number(isoDraft.method),
        lock_number: isoDraft.lock || null,
      });
    });
    if (ok) {
      setIsoDraft(EMPTY_ISOLATION);
      setIsoSubmitted(false);
    }
  };

  const handleSuspend = async (e: FormEvent) => {
    e.preventDefault();
    if (!suspendDraft.reason.trim()) return;
    const ok = await run(async () => {
      const res = await suspendWorkPermit({
        permit_id: permit.id,
        expected_row_version: permit.row_version,
        reason: suspendDraft.reason,
        reactivation_conditions: suspendDraft.conditions || null,
      });
      return res.permit;
    });
    if (ok) {
      setSuspendOpen(false);
      setSuspendDraft({ reason: "", conditions: "" });
    }
  };

  const handleSaveExpiry = async () => {
    if (holdForBadTime()) return;
    if (editingExpiry == null) return;
    const ok = await run(() =>
      updateWorkPermit({
        id: permit.id,
        linked_work_order_id: null,
        asset_id: null,
        entity_id: null,
        expires_at: localInputToIso(editingExpiry),
        expected_row_version: permit.row_version,
      }),
    );
    if (ok) setEditingExpiry(null);
  };

  // L4-17: the points on the permit's LOTO sheet: verified, or taken off / removed since.
  const sheetPoints = isolations.filter((iso) => {
    const state = isolationState(iso);
    return state === "verified" || state === "takenOff" || state === "removed";
  });

  const showCard = async (iso: PermitIsolationRecord) => {
    try {
      setCardView(await getLotoCardView(permit.id, iso.id));
    } catch (e) {
      setError(appErrorReason(e));
    }
  };

  const setupOpen = ISOLATION_SETUP_STATUSES.has(permit.status);
  const removalOpen = ISOLATION_REMOVAL_STATUSES.has(permit.status);
  const transitions = nextTransitions(permit.status);
  const blockers = [
    ...new Set(transitions.map((tr) => blockerFor(tr.to)).filter((b): b is string => b != null)),
  ];

  return (
    <section
      aria-label={t("detail.title", { code: permit.code })}
      className="space-y-5 rounded-card border border-surface-border bg-surface-1 p-4"
    >
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-base font-semibold text-text-primary">
              {t("detail.title", { code: permit.code })}
            </h2>
            <PermitNoSiteBadge permit={permit} />
          </div>
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-sm">
            <dt className="text-text-muted">{t("detail.type")}</dt>
            <dd>
              {permit.permit_type_name == null
                ? t("detail.none")
                : typeName(permit.permit_type_code, permit.permit_type_name)}
            </dd>
            <dt className="text-text-muted">{t("detail.asset")}</dt>
            <dd>{formatAssetLabel(permit) ?? t("detail.none")}</dd>
            <dt className="text-text-muted">{t("detail.workOrder")}</dt>
            <dd>
              {permit.linked_work_order_code ? (
                <LinkedEntityBadge
                  entity="work_order"
                  code={permit.linked_work_order_code}
                  entityId={permit.linked_work_order_id}
                />
              ) : (
                t("detail.none")
              )}
            </dd>
            <dt className="text-text-muted">{t("detail.requestedAt")}</dt>
            <dd>{fmt(permit.requested_at)}</dd>
            <dt className="text-text-muted">{t("detail.activatedAt")}</dt>
            <dd>{fmt(permit.activated_at)}</dd>
            <dt className="text-text-muted">{t("detail.expiresAt")}</dt>
            <dd className="flex items-center gap-2">
              {editingExpiry != null ? (
                <>
                  <DateTimeField
                    aria-label={t("detail.expiresAt")}
                    className="w-auto"
                    value={editingExpiry}
                    onChange={(v) => setEditingExpiry(v)}
                  />
                  <Button size="sm" disabled={busy} onClick={() => void handleSaveExpiry()}>
                    {t("actions.save")}
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => setEditingExpiry(null)}>
                    {t("actions.cancel")}
                  </Button>
                </>
              ) : (
                <>
                  {fmt(permit.expires_at)}
                  {canIssue && PERMIT_EDITABLE_STATUSES.has(permit.status) ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() =>
                        setEditingExpiry(
                          toLocalInputValue(
                            permit.expires_at ? new Date(permit.expires_at) : new Date(),
                          ),
                        )
                      }
                    >
                      {t("actions.edit")}
                    </Button>
                  ) : null}
                </>
              )}
            </dd>
            {permit.closed_at ? (
              <>
                <dt className="text-text-muted">{t("detail.closedAt")}</dt>
                <dd>{fmt(permit.closed_at)}</dd>
              </>
            ) : null}
            {permit.handed_back_at ? (
              <>
                <dt className="text-text-muted">{t("detail.handedBackAt")}</dt>
                <dd>{fmt(permit.handed_back_at)}</dd>
              </>
            ) : null}
            {permit.created_by_id != null ? (
              <>
                <dt className="text-text-muted">{t("detail.createdBy")}</dt>
                {/* The permit is written when it is requested (`requested_at`, set at creation). */}
                <dd>{byAt(permit.created_by_name, permit.requested_at)}</dd>
              </>
            ) : null}
            {permit.submitted_at != null ? (
              <>
                <dt className="text-text-muted">{t("detail.submittedBy")}</dt>
                <dd>{byAt(permit.submitted_by_name, permit.submitted_at)}</dd>
              </>
            ) : null}
            {permit.approved_at != null ? (
              <>
                <dt className="text-text-muted">{t("detail.approvedBy")}</dt>
                <dd className="flex flex-wrap items-center gap-2" data-testid="permit-approver">
                  {byAt(permit.approved_by_name, permit.approved_at)}
                  {permit.self_approved ? (
                    <>
                      <StatusChip label={t("detail.selfApproved")} tone="warning" />
                      <span className="basis-full text-xs text-text-muted">
                        {t("detail.selfApprovedHint")}
                      </span>
                    </>
                  ) : null}
                </dd>
              </>
            ) : APPROVED_ON_STATUSES.has(permit.status) ? (
              <>
                <dt className="text-text-muted">{t("detail.approvedBy")}</dt>
                <dd className="text-text-muted" data-testid="permit-approver">
                  {t("detail.approverNotRecorded")}
                  <span className="block text-xs">{t("detail.approverNotRecordedHint")}</span>
                </dd>
              </>
            ) : null}
            {permit.status === "cancelled" ? (
              <>
                <dt className="text-text-muted">{t("detail.cancelledBy")}</dt>
                <dd data-testid="permit-cancelled">
                  {permit.cancelled_at != null
                    ? byAt(permit.cancelled_by_name, permit.cancelled_at)
                    : t("detail.cancelNotRecorded")}
                  <span className="block text-xs text-text-muted">
                    {permit.cancel_reason
                      ? t("detail.cancelReason", { reason: permit.cancel_reason })
                      : t("detail.cancelReasonNotRecorded")}
                  </span>
                </dd>
              </>
            ) : null}
          </dl>
        </div>
        <span data-testid="permit-status">
          <StatusChip
            size="md"
            label={t(`status.${permit.status}`, { defaultValue: t("status.unknown") })}
            tone={toneOf(PERMIT_STATUS_TONE, permit.status)}
            flow="permit"
            code={permit.status}
          />
        </span>
      </header>

      {/* L4-08: past its expiry the permit no longer covers the work, but its isolations stay until
          they are removed, the permit closed and handed back. Lock removal and closing stay open. */}
      {isPermitOverdue(permit) ? (
        <div
          role="alert"
          data-testid="permit-overdue"
          className="rounded-tile border border-tone-danger-border bg-tone-danger-bg px-3 py-2 text-sm text-tone-danger-fg"
        >
          <p className="font-medium">{t("overdue.title")}</p>
          <p>{t("overdue.body", { date: fmt(permit.expires_at) })}</p>
        </div>
      ) : null}

      <div className="space-y-2">
        <div className="flex flex-wrap gap-2">
          {transitions.map((tr) => {
            const allowed = tr.permission === P.PTW_CLOSE ? canClose : canIssue;
            if (!allowed) return null;
            const blocker = blockerFor(tr.to);
            const approvalBlocked = tr.to === "approved" && approvalRefusal !== null;
            return (
              <Button
                key={tr.to}
                size="sm"
                disabled={busy || blocker != null || approvalBlocked}
                title={
                  blocker
                    ? t(blocker)
                    : tr.to === "approved" && approvalRefusal !== null
                      ? (approvalRefusal ?? t("transition.next.approvalChecking"))
                      : undefined
                }
                onClick={() => void transition(tr.to)}
              >
                {t(tr.labelKey)}
              </Button>
            );
          })}
          {permit.status === "active" && canIssue ? (
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => setSuspendOpen(true)}
            >
              {t("transition.suspend")}
            </Button>
          ) : null}
          {canCancel(permit.status) && canClose ? (
            <Button
              size="sm"
              variant="destructive"
              disabled={busy}
              onClick={() => setCancelOpen(true)}
            >
              {t("transition.cancel")}
            </Button>
          ) : null}
        </div>
        {blockers.map((b) => (
          <p key={b} className="text-xs text-tone-warning-fg">
            {t(b)}
          </p>
        ))}
        {transitions.some((tr) => tr.to === "approved") && canIssue && approvalRefusal ? (
          <p className="text-xs text-tone-warning-fg" data-testid="permit-approval-refusal">
            {approvalRefusal}
          </p>
        ) : null}
        {/* What the next step means: the steps' names alone read alike (L4-14). */}
        {transitions
          .filter((tr) => (tr.permission === P.PTW_CLOSE ? canClose : canIssue))
          .map((tr) =>
            NEXT_STEP_HINTS.has(tr.to) ? (
              <p key={`next-${tr.to}`} className="text-xs text-text-muted">
                {t(`transition.next.${tr.to}` as never)}
              </p>
            ) : null,
          )}
      </div>

      {error ? (
        <p
          role="alert"
          className="rounded-tile border border-tone-danger-border bg-tone-danger-bg px-3 py-2 text-sm text-tone-danger-fg"
        >
          {error}
        </p>
      ) : null}

      <PermitSafetyContentPanel
        permit={permit}
        content={safety}
        loadError={safetyError}
        onRetry={() => void loadSafety()}
        canIssue={canIssue}
        canHseApprove={canHseApprove}
        onSaved={(content) => {
          setSafety(content);
          // The content lives on the permit: its version changed (and its status, back to draft).
          void getWorkPermit(permit.id)
            .then(onChanged)
            .catch((e: unknown) => setError(appErrorReason(e)));
        }}
      />

      <PermitWorkersPanel
        permit={permit}
        canIssue={canIssue}
        canClose={canClose}
        canLockOwn={canLockOwn}
        onChanged={() => void loadSafety()}
      />

      <section className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-medium text-text-primary">{t("isolation.title")}</h3>
          {/* L4-17: one printable LOTO sheet for the permit, every verified point on it. */}
          {canIssue && sheetPoints.length > 0 ? (
            <Button
              size="sm"
              variant="outline"
              className="gap-1.5"
              disabled={busy}
              data-testid="permit-loto-sheet-print"
              onClick={() =>
                void run(async () => {
                  const cards = await Promise.all(
                    sheetPoints.map((iso) => getLotoCardView(permit.id, iso.id)),
                  );
                  // Print first; the audit records a print that actually happened (each point).
                  await printPermitLotoSheet(
                    cards,
                    (key) => t(key),
                    i18n.resolvedLanguage || i18n.language,
                  );
                  for (const iso of sheetPoints) {
                    await recordLotoCardPrint({ permit_id: permit.id, isolation_id: iso.id });
                  }
                })
              }
            >
              <Printer aria-hidden />
              {t("card.printSheet")}
            </Button>
          ) : null}
        </div>
        <p className="text-xs text-text-muted">{t("isolation.twoPersonHint")}</p>
        {childrenError != null ? (
          <ErrorState
            error={childrenError}
            title={t("isolation.loadError")}
            onRetry={() => void loadChildren()}
            retrying={childrenLoading}
          />
        ) : childrenLoading && isolations.length === 0 ? (
          <p className="text-sm text-text-muted" aria-busy="true">
            {t("isolation.loading")}
          </p>
        ) : isolations.length === 0 ? (
          <p className="text-sm text-text-muted">{t("isolation.empty")}</p>
        ) : (
          <ul className="space-y-2">
            {isolations.map((iso) => {
              const state = isolationState(iso);
              const appliedByMe = me != null && iso.applied_by_id === me;
              // Three-person chain of the permit's type: the isolation's verifier may not confirm
              // its removal either (the server refuses it too: PERMIT_THREE_PERSON_REMOVAL).
              const chainApplies =
                permit.permit_type_requires_three_person_removal &&
                (state === "verified" || state === "takenOff") &&
                removalOpen;
              const verifiedByMe = me != null && iso.verified_by_id === me;
              // The person who took the lock off does not verify its removal (the server refuses
              // it too: PERMIT_REMOVAL_VERIFIER_IS_REMOVER).
              const removedByMe = me != null && iso.removed_by_id === me;
              const removalBlockedForMe =
                appliedByMe || removedByMe || (chainApplies && verifiedByMe);
              const removalBlockedReason = appliedByMe
                ? t("isolation.selfBlocked")
                : removedByMe
                  ? t("isolation.removerBlocked")
                  : chainApplies && verifiedByMe
                    ? t("isolation.threePersonSelf")
                    : undefined;
              // A fitted lock not taken off yet: its applier says "J'ai retiré mon cadenas"; when
              // they are absent, a close-right holder records a forced removal.
              const lockOn = removalOpen && (state === "applied" || state === "verified");
              const informOpen = iso.forced_removal && iso.informed_at == null;
              return (
                <li
                  key={iso.id}
                  data-testid="permit-isolation"
                  data-cancelled={state === "cancelled" ? "true" : undefined}
                  className={`space-y-1 rounded-tile border border-surface-border p-2 text-sm${
                    state === "cancelled" ? " bg-surface-0 opacity-60" : ""
                  }`}
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className={
                        state === "cancelled"
                          ? "font-medium text-text-muted line-through"
                          : "font-medium text-text-primary"
                      }
                    >
                      {iso.isolation_point}
                    </span>
                    <span className="text-text-muted">
                      {energyLabel(iso)} · {methodLabel(iso)}
                    </span>
                    {iso.mapping_review_required && state !== "cancelled" ? (
                      <StatusChip
                        label={t("isolation.toReview")}
                        tone="attention"
                        title={t("isolation.toReviewHint")}
                      />
                    ) : null}
                    {iso.lock_number ? (
                      <span className="font-mono text-xs text-text-muted">
                        {t("card.lock")} {iso.lock_number}
                      </span>
                    ) : null}
                    {/* Recorded as taken off by another device: never shown as simply fitted. */}
                    <StatusChip
                      label={
                        iso.removal_unsettled
                          ? t("isolation.removalReported")
                          : t(`isolation.state.${state}`)
                      }
                      tone={iso.removal_unsettled ? "danger" : toneOf(ISOLATION_STATE_TONE, state)}
                      className="ml-auto"
                    />
                  </div>
                  {iso.energy_type.trim() || iso.isolation_method.trim() ? (
                    <p className="text-xs text-text-muted" data-testid="isolation-original-entry">
                      {t("isolation.originalEntry", {
                        text: [iso.energy_type.trim(), iso.isolation_method.trim()]
                          .filter(Boolean)
                          .join(" · "),
                      })}
                    </p>
                  ) : null}
                  <div className="flex flex-wrap gap-x-4 text-xs text-text-muted">
                    {iso.applied_by_name ? (
                      <span>
                        {t("isolation.appliedBy", {
                          name: iso.applied_by_name,
                          date: fmt(iso.applied_at),
                        })}
                      </span>
                    ) : null}
                    {iso.verified_by_name ? (
                      <span>
                        {t("isolation.verifiedBy", {
                          name: iso.verified_by_name,
                          date: fmt(iso.verified_at),
                        })}
                      </span>
                    ) : null}
                    {iso.verified_at ? (
                      <span data-testid="isolation-zero-energy">
                        {iso.zero_energy_note
                          ? t("isolation.zeroEnergyShown", { note: iso.zero_energy_note })
                          : t("isolation.zeroEnergyNotRecorded")}
                      </span>
                    ) : null}
                    {iso.removal_verified_by_name ? (
                      <span>
                        {t("isolation.removalVerifiedBy", {
                          name: iso.removal_verified_by_name,
                          date: fmt(iso.removal_verified_at),
                        })}
                      </span>
                    ) : null}
                    {iso.removed_at ? (
                      <span data-testid="isolation-removed-by">
                        {t("isolation.removedBy", {
                          name: iso.removed_by_name ?? t("isolation.personUnknown"),
                          date: fmt(iso.removed_at),
                        })}
                      </span>
                    ) : null}
                    {iso.cancelled_at ? (
                      <span data-testid="isolation-cancelled-by">
                        {iso.cancelled_by_name
                          ? t("isolation.cancelledBy", {
                              name: iso.cancelled_by_name,
                              date: fmt(iso.cancelled_at),
                            })
                          : t("isolation.cancelledAt", { date: fmt(iso.cancelled_at) })}
                      </span>
                    ) : null}
                  </div>
                  {iso.forced_removal ? (
                    <div
                      className="space-y-1 rounded-tile border border-tone-warning-border bg-tone-warning-bg p-2 text-xs"
                      data-testid="isolation-forced-removal"
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <StatusChip label={t("forced.chip")} tone="warning" />
                        <span>
                          {t("forced.summary", {
                            authoriser:
                              iso.forced_authorized_by_name ?? t("isolation.personUnknown"),
                            date: fmt(iso.removed_at),
                          })}
                        </span>
                      </div>
                      <p>{t("forced.reasonShown", { reason: iso.forced_reason ?? "" })}</p>
                      {iso.forced_contact_attempts.length > 0 ? (
                        <ul className="list-disc pl-4" aria-label={t("forced.attempts")}>
                          {iso.forced_contact_attempts.map((a, i) => (
                            <li key={i}>
                              {t("forced.attemptShown", {
                                date: fmt(a.at),
                                method: contactMethodLabel(a.method),
                                result: a.result,
                              })}
                            </li>
                          ))}
                        </ul>
                      ) : null}
                      <p data-testid="isolation-worker-informed">
                        {iso.informed_at == null
                          ? t("informed.pending")
                          : iso.informed_in_app
                            ? t("informed.doneInApp", { date: fmt(iso.informed_at) })
                            : t("informed.done", {
                                name: iso.informed_by_name ?? t("isolation.personUnknown"),
                                date: fmt(iso.informed_at),
                                method: iso.informed_method
                                  ? contactMethodLabel(iso.informed_method)
                                  : "",
                              })}
                      </p>
                    </div>
                  ) : null}
                  <div className="flex flex-wrap items-center gap-2">
                    {state === "pending" && setupOpen && canIssue ? (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={busy}
                        onClick={() => void isolationAction(iso, applyPermitIsolation)}
                      >
                        {t("isolation.apply")}
                      </Button>
                    ) : null}
                    {state === "applied" && setupOpen && canIssue ? (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={busy || appliedByMe}
                        title={appliedByMe ? t("isolation.selfBlocked") : undefined}
                        onClick={() => openVerify(iso)}
                      >
                        {t("isolation.verify")}
                      </Button>
                    ) : null}
                    {lockOn && appliedByMe && canIssue ? (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={busy}
                        onClick={() => setTakeOffConfirm(iso)}
                      >
                        {t("isolation.takeOff")}
                      </Button>
                    ) : null}
                    {lockOn && !appliedByMe && canClose ? (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={busy}
                        onClick={() => setForcedFor(iso)}
                      >
                        {t("forced.action")}
                      </Button>
                    ) : null}
                    {state === "takenOff" && iso.verified_at != null && removalOpen && canClose ? (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={busy || removalBlockedForMe}
                        title={removalBlockedReason}
                        onClick={() => setRemovalConfirm(iso)}
                      >
                        {t("isolation.verifyRemoval")}
                      </Button>
                    ) : null}
                    {informOpen && canClose && !appliedByMe ? (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={busy}
                        onClick={() => setInformFor(iso)}
                      >
                        {t("informed.action")}
                      </Button>
                    ) : null}
                    {state === "verified" || state === "takenOff" || state === "removed" ? (
                      <Button size="sm" variant="ghost" onClick={() => void showCard(iso)}>
                        {t("card.show")}
                      </Button>
                    ) : null}
                    {canIssue && canCancelIsolation(permit.status, iso) ? (
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={busy}
                        title={t("isolation.cancelHint")}
                        onClick={() => setCancelLine(iso)}
                      >
                        {t("isolation.cancel")}
                      </Button>
                    ) : null}
                    {appliedByMe && (state === "applied" || state === "verified") ? (
                      <span className="text-xs text-text-muted">{t("isolation.selfBlocked")}</span>
                    ) : null}
                    {lockOn && state === "verified" && !appliedByMe ? (
                      <span
                        className="text-xs text-text-muted"
                        data-testid="isolation-awaiting-take-off"
                      >
                        {t("isolation.awaitingTakeOff", {
                          name: iso.applied_by_name ?? t("isolation.personUnknown"),
                        })}
                      </span>
                    ) : null}
                  </div>
                  {chainApplies ? (
                    <p
                      className="text-xs text-tone-warning-fg"
                      data-testid="isolation-three-person"
                    >
                      {verifiedByMe
                        ? t("isolation.threePersonSelf")
                        : iso.verified_by_name
                          ? t("isolation.threePersonNotice", { name: iso.verified_by_name })
                          : t("isolation.threePersonNoticeUnknown")}
                    </p>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}

        {cardView ? (
          <div className="rounded-tile border border-surface-border bg-surface-0 p-3 text-xs leading-relaxed text-text-primary">
            <div className="mb-1 font-sans text-sm font-medium">{t("card.title")}</div>
            <div>
              {t("card.permit")}: {cardView.permit_code}
            </div>
            <div>
              {t("card.equipment")}: {cardView.equipment_label}
            </div>
            <div>
              {t("card.energy")}: {cardView.energy_type}
            </div>
            <div>
              {t("card.point")}: {cardView.isolation_point}
            </div>
            {cardView.lock_number ? (
              <div>
                {t("card.lock")}: {cardView.lock_number}
              </div>
            ) : null}
            <div>
              {t("card.verifier")}: {cardView.verifier_signature ?? t("detail.none")}
            </div>
            <div>
              {t("card.zeroEnergy")}:{" "}
              {cardView.zero_energy_note ??
                (cardView.verifier_signature
                  ? t("isolation.zeroEnergyNotRecorded")
                  : t("detail.none"))}
            </div>
            <div>
              {t("card.expiry")}: {fmt(cardView.expires_at)}
            </div>
            {cardView.removal_unsettled ? (
              <div
                className="font-sans font-semibold text-tone-danger-fg"
                data-testid="card-removal-reported"
              >
                {t("isolation.removalReported")}
              </div>
            ) : null}
            {cardView.forced_removal ? (
              <div
                className="font-sans font-semibold text-tone-warning-fg"
                data-testid="card-forced"
              >
                {t("card.forcedLine", {
                  authoriser: cardView.forced_authorized_by ?? t("isolation.personUnknown"),
                  date: fmt(cardView.forced_removed_at),
                  reason: cardView.forced_reason ?? "",
                })}
              </div>
            ) : null}
            {canIssue ? (
              <Button
                size="sm"
                variant="outline"
                className="mt-2 gap-1.5 font-sans"
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    // Print first; the audit entry records a print that actually happened.
                    await printLotoCard(
                      cardView,
                      (key) => t(key),
                      i18n.resolvedLanguage || i18n.language,
                    );
                    await recordLotoCardPrint({
                      permit_id: permit.id,
                      isolation_id: cardView.isolation_id,
                    });
                  })
                }
              >
                <Printer aria-hidden />
                {t("card.print")}
              </Button>
            ) : null}
          </div>
        ) : null}

        {canIssue && setupOpen && proposedError != null ? (
          <p role="alert" className="text-xs text-tone-danger-fg">
            {t("safety.proposed.loadError")} {appErrorReason(proposedError)}
          </p>
        ) : null}
        {canIssue && setupOpen && proposed.length > 0 ? (
          <div
            className="space-y-1 rounded-tile border border-surface-border p-2"
            data-testid="permit-proposed-points"
          >
            <p className="text-xs font-medium text-text-primary">{t("safety.proposed.title")}</p>
            <p className="text-xs text-text-muted">{t("safety.proposed.hint")}</p>
            <ul className="space-y-1">
              {proposed.map((p) => (
                <li key={p.point.id} className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="font-medium">{p.isolation_point_text}</span>
                  <span className="text-text-muted">
                    {(optionLabel(optionById.get(p.point.energy_type_id), lang) ||
                      p.point.energy_type_label) ??
                      ""}
                    {" · "}
                    {(optionLabel(optionById.get(p.point.isolation_method_id), lang) ||
                      p.point.isolation_method_label) ??
                      ""}
                  </span>
                  {p.point.normal_state ? (
                    <span className="text-text-muted">
                      {t("safety.proposed.normalState", { state: p.point.normal_state })}
                    </span>
                  ) : null}
                  {p.already_on_permit ? (
                    <Badge tone="info">{t("safety.proposed.alreadyOnPermit")}</Badge>
                  ) : (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() =>
                        setIsoDraft({
                          point: p.isolation_point_text,
                          energy: String(p.point.energy_type_id),
                          method: String(p.point.isolation_method_id),
                          lock: "",
                        })
                      }
                    >
                      {t("safety.proposed.use")}
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        {canIssue && setupOpen ? (
          <form
            className="field-row grid gap-2 rounded-tile border border-dashed border-surface-border p-2 sm:grid-cols-4"
            onSubmit={(e) => void handleAddIsolation(e)}
          >
            <FormField
              name="iso-point"
              label={t("isolation.point")}
              required
              error={isoSubmitted && !isoDraft.point.trim() ? t("errors.required") : undefined}
            >
              <Input
                id="iso-point"
                value={isoDraft.point}
                onChange={(e) => setIsoDraft((d) => ({ ...d, point: e.target.value }))}
              />
            </FormField>
            <FormField
              name="iso-energy"
              label={t("isolation.energy")}
              required
              error={isoSubmitted && !isoDraft.energy ? t("errors.required") : undefined}
            >
              <Select
                value={isoDraft.energy}
                onValueChange={(v) => setIsoDraft((d) => ({ ...d, energy: v }))}
                disabled={options == null}
              >
                <SelectTrigger id="iso-energy" aria-label={t("isolation.energy")}>
                  <SelectValue placeholder={t("isolation.energyPlaceholder")} />
                </SelectTrigger>
                <SelectContent>
                  {(options?.energy_types ?? []).map((o) => (
                    <SelectItem key={o.id} value={String(o.id)}>
                      {optionLabel(o, lang)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </FormField>
            <FormField
              name="iso-method"
              label={t("isolation.method")}
              required
              error={isoSubmitted && !isoDraft.method ? t("errors.required") : undefined}
            >
              <Select
                value={isoDraft.method}
                onValueChange={(v) => setIsoDraft((d) => ({ ...d, method: v }))}
                disabled={options == null}
              >
                <SelectTrigger id="iso-method" aria-label={t("isolation.method")}>
                  <SelectValue placeholder={t("isolation.methodPlaceholder")} />
                </SelectTrigger>
                <SelectContent>
                  {(options?.isolation_methods ?? []).map((o) => (
                    <SelectItem key={o.id} value={String(o.id)}>
                      {optionLabel(o, lang)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </FormField>
            <FormField name="iso-lock" label={t("isolation.lock")}>
              <Input
                id="iso-lock"
                value={isoDraft.lock}
                onChange={(e) => setIsoDraft((d) => ({ ...d, lock: e.target.value }))}
              />
            </FormField>
            <div className="space-y-2 sm:col-span-4">
              {optionsError != null ? (
                <div
                  role="alert"
                  className="flex flex-wrap items-center gap-2 text-xs text-tone-danger-fg"
                >
                  <span>
                    {t("isolation.optionsError")} {appErrorReason(optionsError)}
                  </span>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => setOptionsReload((n) => n + 1)}
                  >
                    {t("actions.retry")}
                  </Button>
                </div>
              ) : null}
              <p className="text-xs text-text-muted">{t("isolation.listsHint")}</p>
              <Button type="submit" size="sm" disabled={busy || options == null}>
                {t("isolation.add")}
              </Button>
            </div>
          </form>
        ) : permit.status === "active" && canIssue ? (
          <p className="text-xs text-text-muted">{t("isolation.editLocked")}</p>
        ) : null}
      </section>

      <div className="grid gap-4 md:grid-cols-2">
        <section className="space-y-2">
          <h3 className="text-sm font-medium text-text-primary">{t("suspension.title")}</h3>
          {suspensions.length === 0 ? (
            <p className="text-sm text-text-muted">{t("suspension.empty")}</p>
          ) : (
            <ul className="space-y-2 text-sm">
              {suspensions.map((s) => (
                <li key={s.id} className="rounded-tile border border-surface-border/60 p-2">
                  <div className="text-text-primary">
                    {fmt(s.suspended_at)} — {s.reason}
                  </div>
                  <div className="text-xs text-text-muted">
                    {t("suspension.suspendedBy", {
                      name: s.suspended_by_name ?? t("detail.none"),
                    })}
                  </div>
                  {s.reactivation_conditions ? (
                    <div className="text-xs text-text-muted">{s.reactivation_conditions}</div>
                  ) : null}
                  {s.reinstated_at ? (
                    <div className="text-xs text-text-muted">
                      {t("suspension.reinstated", {
                        at: fmt(s.reinstated_at),
                        name: s.reinstated_by_name ?? t("detail.none"),
                      })}
                    </div>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="space-y-2">
          <h3 className="text-sm font-medium text-text-primary">{t("handover.title")}</h3>
          {handovers.length === 0 ? (
            <p className="text-sm text-text-muted">{t("handover.empty")}</p>
          ) : (
            <ol className="space-y-2 text-sm">
              {handovers.map((h) => (
                <li
                  key={h.id}
                  className="rounded-tile border border-surface-border bg-surface-1 p-2"
                >
                  <div className="flex flex-wrap items-center gap-1.5 text-text-primary">
                    <span className="font-medium">{h.handed_from_label ?? h.handed_from_role}</span>
                    <span aria-hidden className="text-text-muted">
                      →
                    </span>
                    <span className="sr-only">{t("handover.handedTo")}</span>
                    <span className="font-medium">{h.handed_to_label ?? h.handed_to_role}</span>
                    <time className="ms-auto text-xs text-text-muted" dateTime={h.signed_at}>
                      {fmt(h.signed_at)}
                    </time>
                  </div>
                  {h.confirmation_note ? (
                    <p className="mt-1 text-xs text-text-secondary">{h.confirmation_note}</p>
                  ) : null}
                  <p className="mt-1 text-xs text-text-muted">
                    {h.signed_by_name
                      ? t("handover.signedBy", { name: h.signed_by_name })
                      : t("handover.signerNotRecorded")}
                    {h.received_by_name
                      ? ` · ${t("handover.receivedBy", { name: h.received_by_name })}`
                      : ""}
                  </p>
                </li>
              ))}
            </ol>
          )}
          {permit.status === "closed" && canClose ? (
            <PermitHandoverForm permitId={permit.id} onRecorded={() => void loadChildren()} />
          ) : canClose ? (
            <p className="text-xs text-text-muted">{t("handover.onlyWhenClosed")}</p>
          ) : null}
        </section>
      </div>

      <Dialog open={suspendOpen} onOpenChange={setSuspendOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("suspension.dialogTitle")}</DialogTitle>
            <DialogDescription>{permit.code}</DialogDescription>
          </DialogHeader>
          <form className="space-y-3" onSubmit={(e) => void handleSuspend(e)}>
            <FormField name="suspend-reason" label={t("suspension.reason")} required>
              <Textarea
                id="suspend-reason"
                rows={2}
                value={suspendDraft.reason}
                onChange={(e) => setSuspendDraft((d) => ({ ...d, reason: e.target.value }))}
              />
            </FormField>
            <FormField name="suspend-conditions" label={t("suspension.conditions")}>
              <Textarea
                id="suspend-conditions"
                rows={2}
                value={suspendDraft.conditions}
                onChange={(e) => setSuspendDraft((d) => ({ ...d, conditions: e.target.value }))}
              />
            </FormField>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setSuspendOpen(false)}>
                {t("actions.cancel")}
              </Button>
              <Button type="submit" disabled={busy || !suspendDraft.reason.trim()}>
                {t("suspension.submit")}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={takeOffConfirm != null}
        onOpenChange={(open) => {
          if (!open) setTakeOffConfirm(null);
        }}
        title={t("isolation.takeOffConfirmTitle")}
        description={t("isolation.takeOffConfirmDescription", {
          point: takeOffConfirm?.isolation_point ?? "",
        })}
        confirmLabel={t("isolation.takeOff")}
        onConfirm={async () => {
          const iso = takeOffConfirm;
          if (!iso) return;
          // A refusal is shown on the permit (translated); the dialog closes so it is visible.
          await isolationAction(iso, recordPermitIsolationRemoved);
        }}
      />

      <ConfirmDialog
        open={removalConfirm != null}
        onOpenChange={(open) => {
          if (!open) setRemovalConfirm(null);
        }}
        title={t("isolation.removalConfirmTitle")}
        description={t("isolation.removalConfirmDescription", {
          point: removalConfirm?.isolation_point ?? "",
          applier: removalConfirm?.applied_by_name ?? t("isolation.personUnknown"),
          verifier: removalConfirm?.verified_by_name ?? t("isolation.personUnknown"),
        })}
        confirmLabel={t("isolation.verifyRemoval")}
        onConfirm={async () => {
          const iso = removalConfirm;
          if (!iso) return;
          // A refusal is shown on the permit (translated); the dialog closes so it is visible.
          await run(async () => {
            const saved = await verifyPermitIsolationRemoval({
              isolation_id: iso.id,
              expected_row_version: iso.row_version,
              lock_number: null,
            });
            noticeClockBehind(saved.removal_verified_at, saved.removed_at, "removal");
          });
        }}
      />

      <ForcedRemovalDialog
        isolation={forcedFor}
        onOpenChange={(open) => {
          if (!open) setForcedFor(null);
        }}
        onRecorded={() => void loadChildren()}
      />
      <WorkerInformedDialog
        isolation={informFor}
        onOpenChange={(open) => {
          if (!open) setInformFor(null);
        }}
        onRecorded={() => void loadChildren()}
      />

      <Dialog
        open={verifyFor != null}
        onOpenChange={(open) => {
          if (!open) setVerifyFor(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("isolation.verifyTitle")}</DialogTitle>
            <DialogDescription>
              {t("isolation.verifyDescription", { point: verifyFor?.isolation_point ?? "" })}
            </DialogDescription>
          </DialogHeader>
          <form className="space-y-3" onSubmit={(e) => void handleVerify(e)}>
            <label className="flex items-start gap-2 text-sm">
              <Checkbox checked={zeroEnergyDone} onCheckedChange={setZeroEnergyDone} />
              <span>{t("isolation.zeroEnergyConfirm")}</span>
            </label>
            <FormField name="zero-energy-note" label={t("isolation.zeroEnergyNote")} required>
              <Textarea
                id="zero-energy-note"
                rows={3}
                maxLength={MAX_ZERO_ENERGY_NOTE_CHARS}
                placeholder={t("isolation.zeroEnergyNotePlaceholder")}
                value={zeroEnergyNote}
                onChange={(e) => setZeroEnergyNote(e.target.value)}
              />
            </FormField>
            {error ? (
              <p role="alert" className="text-xs text-tone-danger-fg">
                {error}
              </p>
            ) : null}
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setVerifyFor(null)}>
                {t("isolation.verifyCancel")}
              </Button>
              <Button type="submit" disabled={busy || !zeroEnergyReady}>
                {t("isolation.verify")}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={cancelOpen} onOpenChange={setCancelOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("transition.cancel")}</DialogTitle>
            <DialogDescription>
              {permit.code} · {t("transition.confirmCancel")}
            </DialogDescription>
          </DialogHeader>
          <form className="space-y-3" onSubmit={(e) => void handleCancel(e)}>
            <FormField name="cancel-reason" label={t("transition.cancelReason")} required>
              <Textarea
                id="cancel-reason"
                rows={2}
                value={cancelReason}
                onChange={(e) => setCancelReason(e.target.value)}
              />
            </FormField>
            {error ? <p className="text-xs text-tone-danger-fg">{error}</p> : null}
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setCancelOpen(false)}>
                {t("transition.keep")}
              </Button>
              <Button type="submit" variant="destructive" disabled={busy || !cancelReason.trim()}>
                {t("transition.cancel")}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
      <ConfirmDialog
        open={cancelLine != null}
        onOpenChange={(open) => {
          if (!open) setCancelLine(null);
        }}
        title={t("isolation.cancelTitle")}
        description={
          cancelLine
            ? t("isolation.cancelConfirm", {
                point: cancelLine.isolation_point,
                energy: energyLabel(cancelLine),
                method: methodLabel(cancelLine),
              })
            : ""
        }
        confirmLabel={t("isolation.cancel")}
        dismissLabel={t("isolation.cancelKeep")}
        destructive
        onConfirm={async () => {
          const line = cancelLine;
          if (!line) return;
          const ok = await run(async () => {
            const res = await cancelPermitIsolation({
              isolation_id: line.id,
              expected_row_version: line.row_version,
            });
            return res.permit;
          });
          // Keep the dialog open on failure (the message is shown on the permit).
          if (!ok) throw new Error("isolation cancel refused");
        }}
      >
        {permit.status === "pending_review" ? (
          <p className="text-sm text-tone-warning-fg" data-testid="isolation-cancel-reset-notice">
            {t("isolation.cancelResetNotice")}
          </p>
        ) : null}
      </ConfirmDialog>
    </section>
  );
}
