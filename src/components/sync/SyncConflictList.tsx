/**
 * The one conflict review list of the app (sync centre dialog and Settings → sync diagnostics).
 *
 * Each conflict reads as: what happened (translated kind), which record (type + number + name
 * from the payload — never the uuid), the two versions, and the choices. Every choice, "retry
 * later" and "escalate" (diagnostics only) included, opens a dialog that says what it does and
 * asks why (at least `CONFLICT_REASON_MIN` characters): the reason is stored on the conflict and
 * written to the audit trail with the choice. In diagnostics, a conflict that holds an outgoing
 * change of this device and accepts "retry later" can also be sent again (`SyncReplayButton`,
 * sync.replay; the server applies the same rules). A failed inbox load is an error with retry,
 * never "nothing to review".
 */
import { useCallback, useEffect, useId, useState } from "react";
import { useTranslation } from "react-i18next";

import { serverTextLength, serverTrim } from "@/components/permits/permit-rules";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { ErrorState, LoadingState } from "@/components/ui/data-state";
import { StatusChip } from "@/components/ui/status-chip";
import { Textarea } from "@/components/ui/textarea";
import { useFormatters } from "@/hooks/use-formatters";
import { usePermissions } from "@/hooks/use-permissions";
import { describeAppError } from "@/lib/app-error";
import { useSyncOrchestratorStore } from "@/stores/sync-orchestrator-store";
import type { ResolveSyncConflictInput, SyncConflictRecord } from "@shared/ipc-types";
import { P } from "@shared/rbac/permissions.generated";

import { SyncReplayButton } from "./SyncReplayButton";
import {
  CONFLICT_REASON_MIN,
  KNOWN_APPLY_REASONS,
  KNOWN_CONFLICT_KINDS,
  KNOWN_SYNC_ENTITY_TYPES,
  SETTLED_AT_ORIGIN_CONFLICT_KINDS,
  clashingNumber,
  clashingUsername,
  conflictActions,
  conflictFieldDifferences,
  conflictRecordIdentity,
  humaniseFieldName,
  keepsAppliedLock,
  lockReportsSettledWith,
  needsLockCheck,
} from "./sync-conflict-display";

type ConflictAction = ResolveSyncConflictInput["action"];

/** Every action the server knows (others read "review"). */
const KNOWN_ACTIONS = new Set<string>([
  "accept_local",
  "accept_remote",
  "renumber_local",
  "retry_later",
  "escalate",
  "dismiss",
]);

export interface SyncConflictListProps {
  /** Also offer "retry later", "escalate" and "send again" (Settings → sync diagnostics). */
  showTriageActions?: boolean;
  /** Load the inbox when the list mounts (default true). */
  loadOnMount?: boolean;
}

export function SyncConflictList({
  showTriageActions = false,
  loadOnMount = true,
}: SyncConflictListProps) {
  const { t } = useTranslation("shell");
  const reasonId = useId();
  const { formatDateTime } = useFormatters();
  // Choosing a version is `resolve_sync_conflict` (sync.resolve): without it the list is read-only.
  const permissions = usePermissions();
  const canResolve = permissions.can(P.SYNC_RESOLVE);
  // Sending a refused change again is `replay_sync_failures` (sync.replay).
  const canReplay = permissions.can(P.SYNC_REPLAY);
  const conflictInbox = useSyncOrchestratorStore((s) => s.conflictInbox);
  const refreshInbox = useSyncOrchestratorStore((s) => s.refreshInbox);
  const resolveConflictAction = useSyncOrchestratorStore((s) => s.resolveConflictAction);

  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [errorById, setErrorById] = useState<Record<number, string>>({});
  const [pending, setPending] = useState<{
    conflict: SyncConflictRecord;
    action: ConflictAction;
    /** The other reports of the same lock on the screen when the choice was opened. */
    lockReports: SyncConflictRecord[];
  } | null>(null);
  const [reason, setReason] = useState("");
  const reasonOk = serverTextLength(reason) >= CONFLICT_REASON_MIN;
  // "Keep mine" on a lock recorded as taken off elsewhere: the lock was checked on site.
  const [lockChecked, setLockChecked] = useState(false);
  const lockCheckAsked = pending != null && needsLockCheck(pending.conflict, pending.action);
  const canConfirm = reasonOk && (!lockCheckAsked || lockChecked);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      await refreshInbox();
    } catch (err) {
      setLoadError(err);
    } finally {
      setLoading(false);
    }
  }, [refreshInbox]);

  useEffect(() => {
    if (loadOnMount) void load();
  }, [loadOnMount, load]);

  const actionLabel = (action: string) =>
    t(`sync.panel.action.${KNOWN_ACTIONS.has(action) ? action : "review"}`);

  const run = async (
    c: SyncConflictRecord,
    action: ConflictAction,
    why: string,
    lockReports: SyncConflictRecord[],
  ) => {
    setBusyId(c.id);
    setErrorById((prev) => {
      const next = { ...prev };
      delete next[c.id];
      return next;
    });
    try {
      await resolveConflictAction({
        conflict_id: c.id,
        expected_row_version: c.row_version,
        action,
        resolution_note: serverTrim(why),
        ...(needsLockCheck(c, action)
          ? {
              lock_checked_on_site: lockChecked,
              other_lock_reports: lockReports.map((r) => r.id),
            }
          : {}),
      });
    } catch (err) {
      setErrorById((prev) => ({ ...prev, [c.id]: describeAppError(err).title }));
      throw err;
    } finally {
      setBusyId(null);
    }
  };

  const choose = (c: SyncConflictRecord, action: ConflictAction) => {
    setReason("");
    setLockChecked(false);
    setPending({
      conflict: c,
      action,
      lockReports: lockReportsSettledWith(c, action, conflictInbox),
    });
  };

  const kindOf = (c: SyncConflictRecord) =>
    t(`sync.conflictKind.${KNOWN_CONFLICT_KINDS.has(c.conflict_type) ? c.conflict_type : "other"}`);

  // A start or resume made offline that the server did not accept: whom to call, on which order.
  const notAccepted = (c: SyncConflictRecord) => {
    const story = {
      WO_START_NOT_ACCEPTED: "startNotAccepted",
      WO_RESUME_NOT_ACCEPTED: "resumeNotAccepted",
    }[c.conflict_type];
    const right = c.execution_right;
    if (!story || !right) return null;
    const id = conflictRecordIdentity(c);
    const params = {
      code: id.code ?? id.name ?? entityOf(c),
      name: right.author,
      time: formatDateTime(right.acted_at),
    };
    return {
      title: t(`sync.${story}.title`, params),
      text: t(`sync.${story}.text`, params),
    };
  };

  // A work-order action whose author lost the right: who acted, when, and what ended (role, crew or
  // account), as judged when it arrived.
  const executionRightText = (c: SyncConflictRecord) => {
    const right = c.execution_right;
    if (!right) return "";
    const refused = notAccepted(c);
    if (refused) return refused.text;
    const what = ["role", "crew", "account"].includes(right.ended) ? right.ended : null;
    const story = !right.before ? "endedSince" : what ? "endedBefore" : "never";
    return t(`sync.executionRight.${story}`, {
      name: right.author,
      actedAt: formatDateTime(right.acted_at),
      endedAt: right.ended_at
        ? formatDateTime(right.ended_at)
        : t("sync.executionRight.dateNotRecorded"),
      what: t(`sync.executionRight.what.${what ?? "role"}`),
    });
  };

  // A lock taken off elsewhere and not settled here: what to do about it (nothing once it is off here
  // or its permit has ended).
  const lockRemovalText = (c: SyncConflictRecord) => {
    const removal = c.lock_removal;
    if (!removal || removal.off_here || removal.permit_ended_here) return null;
    const { lock, permit } = removal;
    if (permit === null) return t("sync.lockRemoval.permitUnknown", { lock });
    return t(`sync.lockRemoval.${removal.unknown_here ? "unknownHere" : "toCheck"}`, {
      lock,
      permit,
    });
  };

  const entityOf = (c: SyncConflictRecord) =>
    t(`sync.entity.${KNOWN_SYNC_ENTITY_TYPES.has(c.entity_type) ? c.entity_type : "other"}`);

  const formatValue = (v: unknown): string => {
    if (v === null || v === undefined || v === "") return t("sync.compare.empty");
    if (typeof v === "boolean") return v ? t("sync.compare.yes") : t("sync.compare.no");
    if (typeof v === "string" && /^\d{4}-\d{2}-\d{2}[T ]/.test(v)) {
      const d = new Date(v.includes("T") ? v : v.replace(" ", "T"));
      if (!Number.isNaN(d.getTime())) return formatDateTime(v);
    }
    const text = typeof v === "string" ? v : typeof v === "number" ? String(v) : JSON.stringify(v);
    return text.length > 80 ? `${text.slice(0, 80)}…` : text;
  };

  const versionLabel = (v: number | null) =>
    v === null ? t("sync.versionUnknown") : t("sync.versionNumber", { version: v });

  if (loadError != null && !loading) {
    return (
      <ErrorState error={loadError} title={t("sync.inboxLoadError")} onRetry={() => void load()} />
    );
  }
  if (loading && conflictInbox.length === 0) {
    return <LoadingState label={t("sync.inboxLoading")} />;
  }
  if (conflictInbox.length === 0) {
    return <p className="py-f13 text-center text-sm text-text-muted">{t("sync.noConflicts")}</p>;
  }

  const confirmText = (() => {
    if (!pending) return "";
    const id = conflictRecordIdentity(pending.conflict);
    const record = id.code ?? id.name ?? entityOf(pending.conflict);
    if (keepsAppliedLock(pending.conflict, pending.action, pending.lockReports)) {
      return t("sync.confirm.lockKeptHere");
    }
    return t(`sync.confirm.${pending.action}`, { record });
  })();

  return (
    <>
      <ul className="space-y-f13" aria-label={t("sync.syncCenterConflicts")}>
        {conflictInbox.map((c) => {
          const id = conflictRecordIdentity(c);
          // "Keep mine" says that the lock is fitted: never recommended before it is checked on site.
          const recommended = needsLockCheck(c, c.recommended_action as ConflictAction)
            ? "review"
            : c.recommended_action;
          const record = id.code ?? id.name ?? entityOf(c);
          const actions = conflictActions(
            c.conflict_type,
            showTriageActions,
            c.entity_type,
            c.history_row_held,
            c.lock_removal,
          );
          const lockText = lockRemovalText(c);
          return (
            <li
              key={c.id}
              className="rounded-tile border border-surface-border bg-surface-1 p-f13 text-sm text-text-primary"
            >
              <div className="flex flex-wrap items-start justify-between gap-f8">
                <p className="font-medium">
                  {notAccepted(c)?.title ?? kindOf(c)}
                  <span className="ms-2 text-xs font-normal text-text-muted">
                    {t("sync.conflictNumber", { id: c.id })}
                  </span>
                </p>
                {c.status === "escalated" ? (
                  <StatusChip label={t("sync.status.escalated")} tone="attention" />
                ) : null}
              </div>
              <p className="mt-f5 text-text-secondary">
                <span>{entityOf(c)}</span>
                {id.code ? <span className="ms-1 font-mono text-xs">{id.code}</span> : null}
                {id.name ? <span className="ms-1">— {id.name}</span> : null}
                {!id.code && !id.name ? (
                  <span className="ms-1 text-text-muted">{t("sync.recordUnidentified")}</span>
                ) : null}
              </p>
              <p className="mt-f5 text-xs text-text-muted">
                {c.local_row_version !== null || c.inbound_row_version !== null ? (
                  <>
                    {t("sync.conflictVersions", {
                      local: versionLabel(c.local_row_version),
                      remote: versionLabel(c.inbound_row_version),
                    })}
                    {" · "}
                  </>
                ) : null}
                {t("sync.detectedAt", { date: formatDateTime(c.created_at) })}
              </p>
              {c.local_payload_json !== null && c.inbound_payload_json !== null
                ? (() => {
                    const diffs = conflictFieldDifferences(c);
                    const shown = diffs.slice(0, 8);
                    return (
                      <div className="mt-f8">
                        <p className="text-xs font-medium text-text-secondary">
                          {t("sync.compare.title")}
                        </p>
                        {diffs.length === 0 ? (
                          <p className="text-xs text-text-muted">{t("sync.compare.none")}</p>
                        ) : (
                          <div
                            role="table"
                            aria-label={t("sync.compare.title")}
                            className="mt-f5 grid grid-cols-3 gap-x-f13 text-xs"
                          >
                            <div
                              role="row"
                              className="col-span-3 grid grid-cols-subgrid text-text-muted"
                            >
                              <span role="columnheader">{t("sync.compare.field")}</span>
                              <span role="columnheader">{t("sync.compare.local")}</span>
                              <span role="columnheader">{t("sync.compare.remote")}</span>
                            </div>
                            {shown.map((d) => (
                              <div
                                key={d.field}
                                role="row"
                                className="col-span-3 grid grid-cols-subgrid items-start border-t border-surface-border py-f3"
                              >
                                <span role="cell" className="text-text-secondary">
                                  {humaniseFieldName(d.field)}
                                </span>
                                <span role="cell" className="break-words text-text-primary">
                                  {formatValue(d.local)}
                                </span>
                                <span role="cell" className="break-words text-text-primary">
                                  {formatValue(d.remote)}
                                </span>
                              </div>
                            ))}
                          </div>
                        )}
                        {diffs.length > shown.length ? (
                          <p className="mt-f5 text-xs text-text-muted">
                            {t("sync.compare.more", { count: diffs.length - shown.length })}
                          </p>
                        ) : null}
                      </div>
                    );
                  })()
                : null}
              {c.conflict_type === "CODE_CLASH" ? (
                <p className="mt-f5 text-xs text-text-primary">
                  {t("sync.codeClash", { number: clashingNumber(c) ?? t("sync.versionUnknown") })}
                </p>
              ) : null}
              {c.reason ? (
                <p className="mt-f5 text-xs text-text-primary">
                  {t(
                    `sync.applyReason.${KNOWN_APPLY_REASONS.has(c.reason.code) ? c.reason.code : "TECHNICAL"}`,
                    { record: entityOf(c), fields: c.reason.columns.join(", ") },
                  )}
                  {c.reason.rule ? (
                    <span className="block text-text-secondary">
                      {t("sync.applyReason.rule", { rule: c.reason.rule })}
                    </span>
                  ) : null}
                </p>
              ) : null}
              {SETTLED_AT_ORIGIN_CONFLICT_KINDS.has(c.conflict_type) ? (
                <p className="mt-f5 text-xs text-text-primary">{t("sync.countSettledAtOrigin")}</p>
              ) : null}
              {c.count_hold ? (
                <p className="mt-f5 text-xs text-text-secondary">
                  {t("sync.countHeldRecord", {
                    session: c.count_hold.session_code ?? "?",
                    counter: c.count_hold.counter ?? "?",
                    postedAt: c.count_hold.posted_at ? formatDateTime(c.count_hold.posted_at) : "?",
                  })}
                </p>
              ) : null}
              {c.execution_right ? (
                <p className="mt-f5 text-xs text-text-primary">{executionRightText(c)}</p>
              ) : null}
              {lockText ? (
                <p
                  className="mt-f5 text-xs font-medium text-tone-danger-fg"
                  data-testid="conflict-lock-removal"
                >
                  {lockText}
                </p>
              ) : null}
              {c.planning_times ? (
                // Work entering a week frozen here (CMMS Advisor decision 4): the other PC's change
                // time next to the freeze time here, on the card itself.
                <dl className="mt-f5 grid grid-cols-[auto_1fr] gap-x-f8 text-xs text-text-secondary">
                  <dt>{t("sync.planningTimes.changedAt")}</dt>
                  <dd className="text-text-primary">
                    {c.planning_times.changed_at
                      ? formatDateTime(c.planning_times.changed_at)
                      : t("sync.planningTimes.notRecorded")}
                  </dd>
                  <dt>{t("sync.planningTimes.frozenAt")}</dt>
                  <dd className="text-text-primary">
                    {c.planning_times.frozen_at
                      ? formatDateTime(c.planning_times.frozen_at)
                      : t("sync.planningTimes.notRecorded")}
                  </dd>
                </dl>
              ) : null}
              {c.conflict_type === "USERNAME_CLASH" ? (
                <p className="mt-f5 text-xs text-text-primary">
                  {t("sync.usernameClash", {
                    username: clashingUsername(c) ?? t("sync.versionUnknown"),
                  })}
                </p>
              ) : null}
              <details className="mt-f5 text-xs text-text-muted">
                <summary className="cursor-pointer select-none">
                  {t("sync.technicalDetails")}
                </summary>
                <p className="mt-f5 break-all font-code">
                  {c.entity_type} · {c.entity_sync_id} · {c.conflict_type}
                </p>
                {c.detail_message ? (
                  <p className="mt-f5 break-all font-code">
                    {t("sync.applyReason.recordedText", { message: c.detail_message })}
                  </p>
                ) : null}
              </details>
              {errorById[c.id] ? (
                <p className="mt-f8 text-xs text-tone-danger-fg" role="alert">
                  {t("sync.resolveFailed", { message: errorById[c.id] })}
                </p>
              ) : null}
              {canResolve ? (
                <div className="mt-f13 grid gap-f8 sm:grid-cols-2">
                  {actions.map((action) => {
                    const isRecommended = action === recommended;
                    const noRemote = action === "accept_remote" && c.inbound_payload_json === null;
                    const disabled = busyId === c.id || noRemote;
                    return (
                      <div key={action} className="flex flex-col gap-f5">
                        <Button
                          type="button"
                          variant={
                            isRecommended ? "default" : action === "dismiss" ? "ghost" : "outline"
                          }
                          className="justify-start"
                          disabled={disabled}
                          title={noRemote ? t("sync.actionDisabledRemote") : undefined}
                          onClick={() => choose(c, action)}
                        >
                          {actionLabel(action)}
                          {isRecommended ? (
                            <span className="sr-only"> — {t("sync.recommendedShort")}</span>
                          ) : null}
                        </Button>
                        <p className="text-xs text-text-muted">
                          {noRemote
                            ? t("sync.actionDisabledRemote")
                            : KNOWN_ACTIONS.has(action)
                              ? t(
                                  keepsAppliedLock(
                                    c,
                                    action,
                                    lockReportsSettledWith(c, action, conflictInbox),
                                  )
                                    ? "sync.confirm.lockKeptHere"
                                    : `sync.actionHelp.${action}`,
                                )
                              : null}
                        </p>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <p className="mt-f13 text-xs text-text-muted" role="note">
                  {t("sync.resolveNeedsRight")}
                </p>
              )}
              {showTriageActions &&
              canReplay &&
              c.linked_outbox_id !== null &&
              actions.includes("retry_later") ? (
                <div className="mt-f8 flex flex-wrap gap-f8">
                  <SyncReplayButton
                    target={{
                      kind: "conflict",
                      conflictId: c.id,
                      outboxId: c.linked_outbox_id,
                    }}
                    record={record}
                    disabled={busyId === c.id}
                  />
                </div>
              ) : null}
              {canResolve &&
              KNOWN_ACTIONS.has(recommended) &&
              (!c.lock_removal || actions.some((a) => a === recommended)) ? (
                <p className="mt-f5 text-xs text-text-muted">
                  {t("sync.panel.recommended", { action: actionLabel(recommended) })}
                </p>
              ) : null}
            </li>
          );
        })}
      </ul>
      <ConfirmDialog
        open={pending != null}
        onOpenChange={(o) => !o && setPending(null)}
        title={t("sync.confirm.title")}
        description={confirmText}
        confirmLabel={pending ? actionLabel(pending.action) : ""}
        destructive={pending?.action === "dismiss" || pending?.action === "accept_remote"}
        confirmDisabled={!canConfirm}
        onConfirm={async () => {
          if (pending && canConfirm) {
            await run(pending.conflict, pending.action, reason, pending.lockReports);
          }
        }}
      >
        {pending?.action === "dismiss" ? (
          <p className="mb-f8 text-sm text-tone-danger-fg" role="alert">
            {t("sync.confirm.dismissWarning")}
          </p>
        ) : null}
        {lockCheckAsked ? (
          <label className="mb-f8 flex items-start gap-f8 text-sm">
            <Checkbox checked={lockChecked} onCheckedChange={setLockChecked} />
            <span>
              {t("sync.confirm.lockChecked", { lock: pending.conflict.lock_removal?.lock })}
            </span>
          </label>
        ) : null}
        {lockCheckAsked && pending.lockReports.length > 0 ? (
          <p className="mb-f8 text-xs text-text-secondary">{t("sync.confirm.lockOtherReports")}</p>
        ) : null}
        <label className="grid gap-f5 text-sm">
          <span className="text-text-secondary">{t("sync.reason.label")}</span>
          <Textarea
            rows={3}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            aria-describedby={`${reasonId}-hint`}
          />
          <span id={`${reasonId}-hint`} className="text-xs text-text-muted">
            {t("sync.reason.hint", { min: CONFLICT_REASON_MIN })}
          </span>
        </label>
      </ConfirmDialog>
    </>
  );
}
