import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { PermissionGate } from "@/components/PermissionGate";
import {
  AssigneeCapacityDetails,
  assigneeOptionSuffix,
} from "@/components/planning/AssigneeCapacityDetails";
import {
  BreakInSignerFields,
  breakInDisabledReasonKey,
} from "@/components/planning/BreakInSignerFields";
import {
  breakInReasonLabel,
  isUrgentBreakInReason,
  useBreakInReasons,
} from "@/components/planning/break-in-reasons";
import { fromDateTimeLocal, toDateTimeLocal } from "@/components/planning/planning-model";
import { useAssigneeCapacity } from "@/components/planning/use-assignee-capacity";
import { ActionReason } from "@/components/ui/action-reason";
import { Button } from "@/components/ui/button";
import { DateTimeField } from "@/components/ui/date-time-field";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { holdForBadTime } from "@/components/ui/time-input";
import { useFormatters } from "@/hooks/use-formatters";
import { formatOrDash, formatPersonLabel } from "@/lib/display";
import { listTeamMembers } from "@/services/personnel-service";
import { extractIpcValidationDetails } from "@/utils/errors";
import type {
  CreateScheduleBreakInInput,
  ScheduleBreakIn,
  ScheduleCommitment,
} from "@shared/ipc-types";
import { P } from "@shared/rbac/permissions.generated";

type PersonnelOption = { id: number; label: string };

type BreakInDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  commitments: ScheduleCommitment[];
  breakIns: ScheduleBreakIn[];
  teamId: number | null;
  /** Commitment to move when the dialog opens (from the commitment inspector). */
  initialCommitmentId?: number | null;
  personnel: PersonnelOption[];
  saving: boolean;
  onSubmit: (input: CreateScheduleBreakInInput) => Promise<void>;
};

export function BreakInDialog({
  open,
  onOpenChange,
  commitments,
  breakIns,
  teamId,
  initialCommitmentId = null,
  personnel,
  saving,
  onSubmit,
}: BreakInDialogProps) {
  const { t, i18n } = useTranslation("planning");
  const { formatDateTime, formatCurrency, formatDecimal } = useFormatters();
  const reasons = useBreakInReasons(open);
  const [commitmentId, setCommitmentId] = useState<number | null>(null);
  const [reason, setReason] = useState<string>("");
  // The plant's list decides the reasons: the first one until the planner picks.
  useEffect(() => {
    if (reason === "" && reasons.length > 0) setReason(reasons[0]?.code ?? "");
  }, [reason, reasons]);
  const urgent = isUrgentBreakInReason(reasons.find((r) => r.code === reason));
  const [approverUserId, setApproverUserId] = useState<number | null>(null);
  const [approverPassword, setApproverPassword] = useState("");
  const [newStart, setNewStart] = useState("");
  const [newEnd, setNewEnd] = useState("");
  const [newPersonnelId, setNewPersonnelId] = useState<number | null>(null);
  const [overrideReason, setOverrideReason] = useState("");
  const [dangerousOverrideReason, setDangerousOverrideReason] = useState("");
  const [slotError, setSlotError] = useState<string | null>(null);
  const [crew, setCrew] = useState<PersonnelOption[] | null>(null);
  /** Assignee refusals returned for this break-in, and whether the planner overrides them. */
  const [refusals, setRefusals] = useState<string[]>([]);
  const [acknowledged, setAcknowledged] = useState(false);

  // Opened on a commitment (inspector): that one is selected.
  useEffect(() => {
    if (open && initialCommitmentId != null) setCommitmentId(initialCommitmentId);
  }, [open, initialCommitmentId]);
  // Closed: the approver's password is never kept.
  useEffect(() => {
    if (!open) setApproverPassword("");
  }, [open]);

  const selected = commitments.find((c) => c.id === commitmentId) ?? null;
  // The crew it moves to: the crew in scope, else the commitment's own crew.
  const targetTeamId = teamId ?? selected?.assigned_team_id ?? null;

  // Technicians offered: the target crew's members (all personnel only if it cannot be read).
  useEffect(() => {
    if (!open || targetTeamId == null) {
      setCrew(null);
      return;
    }
    let cancelled = false;
    listTeamMembers(targetTeamId)
      .then((members) => {
        if (cancelled) return;
        setCrew(
          members.map((m) => ({
            id: m.personnel_id,
            label: m.employee_code
              ? `${formatPersonLabel(m.full_name)} (${m.employee_code})`
              : formatPersonLabel(m.full_name),
          })),
        );
      })
      .catch(() => {
        if (!cancelled) setCrew(null);
      });
    return () => {
      cancelled = true;
    };
  }, [open, targetTeamId]);
  const capacity = useAssigneeCapacity({
    enabled: open && selected != null,
    teamId: targetTeamId,
    startIso: newStart.trim() ? fromDateTimeLocal(newStart) : "",
    endIso: newEnd.trim() ? fromDateTimeLocal(newEnd) : "",
    commitmentId: selected?.id ?? null,
  });
  const assigneeOptions = useMemo(
    () =>
      (crew ?? personnel).map((person) => {
        const cap = capacity.get(person.id);
        return cap
          ? { ...person, label: `${person.label} — ${assigneeOptionSuffix(cap, t, formatDecimal)}` }
          : person;
      }),
    [crew, personnel, capacity, t, formatDecimal],
  );
  // A new slot or technician: earlier refusals no longer apply.
  useEffect(() => {
    setRefusals([]);
    setAcknowledged(false);
  }, [newStart, newEnd, newPersonnelId, commitmentId]);

  useEffect(() => {
    if (!selected || !open) return;
    setNewStart(toDateTimeLocal(selected.committed_start));
    setNewEnd(toDateTimeLocal(selected.committed_end));
    setNewPersonnelId(selected.assigned_personnel_id);
  }, [selected, open]);

  const disabledReasonKey = breakInDisabledReasonKey({
    hasTarget: selected != null,
    targetKey: "breakIns.disabled.noCommitment",
    saving,
    required: urgent,
    approverUserId,
    password: approverPassword,
  });

  async function handleSubmit() {
    if (holdForBadTime()) return;
    if (!selected) return;
    const startIso = fromDateTimeLocal(newStart);
    const endIso = fromDateTimeLocal(newEnd);
    if (!startIso || !endIso || new Date(endIso).getTime() <= new Date(startIso).getTime()) {
      setSlotError(t("commitment.errors.endAfterStart"));
      return;
    }
    setSlotError(null);
    try {
      await onSubmit({
        schedule_commitment_id: selected.id,
        expected_commitment_row_version: selected.row_version,
        break_in_reason: reason,
        approved_by_user_id: approverUserId,
        approver_password: approverUserId != null ? approverPassword : null,
        new_slot_start: startIso,
        new_slot_end: endIso,
        new_assigned_team_id: targetTeamId,
        new_assigned_personnel_id: newPersonnelId,
        // "Unassigned" chosen on a commitment that has a technician removes them.
        clear_assignee: newPersonnelId == null && selected.assigned_personnel_id != null,
        bypass_availability: false,
        override_reason: overrideReason.trim() || null,
        dangerous_override_reason: dangerousOverrideReason.trim() || null,
        // Only refusals the planner saw and ticked are overridden, with the reason above.
        acknowledged_assignee_issues: acknowledged ? refusals : [],
      });
    } catch (err) {
      // Refused: the approver types their password again.
      setApproverPassword("");
      const codes = extractIpcValidationDetails(err)
        .map((d) => d.code)
        .filter((c) => c.startsWith("PLANNING_ASSIGNEE_"));
      if (codes.length > 0) {
        setRefusals(codes);
        setAcknowledged(false);
      }
      return;
    }
    setOverrideReason("");
    setDangerousOverrideReason("");
    setApproverPassword("");
    onOpenChange(false);
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>{t("breakIns.title")}</DialogTitle>
        </DialogHeader>

        <div className="grid gap-3 py-2">
          <div className="field-row grid gap-3 sm:grid-cols-2">
            <div>
              <Label>{t("breakIns.commitment")}</Label>
              <Select
                value={commitmentId != null ? String(commitmentId) : "__none__"}
                onValueChange={(v) => setCommitmentId(v === "__none__" ? null : Number(v))}
              >
                <SelectTrigger className="text-sm">
                  <SelectValue placeholder={t("breakIns.selectCommitment")} />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="__none__">{t("breakIns.selectCommitment")}</SelectItem>
                  {commitments.map((commitment) => (
                    <SelectItem key={commitment.id} value={String(commitment.id)}>
                      {formatOrDash(commitment.source_code) || commitment.source_type}
                      {commitment.source_title ? ` — ${commitment.source_title}` : ""}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label>{t("breakIns.reason")}</Label>
              <Select value={reason} onValueChange={setReason}>
                <SelectTrigger className="text-sm" aria-label={t("breakIns.reason")}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {reasons.map((value) => (
                    <SelectItem key={value.code} value={value.code}>
                      {breakInReasonLabel(value.code, reasons, i18n.language)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {urgent ? (
                <p className="mt-1 text-xs text-text-warning">{t("breakIns.urgentHint")}</p>
              ) : null}
            </div>
          </div>

          <div className="field-row grid gap-3 sm:grid-cols-2">
            <div>
              <Label>{t("breakIns.start")}</Label>
              <DateTimeField
                className="text-sm"
                value={newStart}
                onChange={(v) => setNewStart(v)}
              />
            </div>
            <div>
              <Label>{t("breakIns.end")}</Label>
              <DateTimeField className="text-sm" value={newEnd} onChange={(v) => setNewEnd(v)} />
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <BreakInSignerFields
              open={open}
              teamId={targetTeamId}
              fromTeamId={selected?.assigned_team_id ?? null}
              approverUserId={approverUserId}
              onApproverChange={setApproverUserId}
              password={approverPassword}
              onPasswordChange={setApproverPassword}
              required={urgent}
              idPrefix="break-in"
            />
            <div>
              <Label>{t("breakIns.newAssignee")}</Label>
              <Select
                value={newPersonnelId != null ? String(newPersonnelId) : "__unassigned__"}
                onValueChange={(v) => setNewPersonnelId(v === "__unassigned__" ? null : Number(v))}
              >
                <SelectTrigger className="text-sm">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="__unassigned__">{t("commitment.unassigned")}</SelectItem>
                  {assigneeOptions.map((person) => (
                    <SelectItem key={person.id} value={String(person.id)}>
                      {person.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {newPersonnelId != null ? (
                <AssigneeCapacityDetails capacity={capacity.get(newPersonnelId)} assigned />
              ) : null}
            </div>
          </div>

          {slotError ? (
            <p className="text-xs text-tone-danger-fg" role="alert">
              {slotError}
            </p>
          ) : null}
          <div>
            <Label>{t("breakIns.overrideReason")}</Label>
            <Textarea
              className="min-h-[64px] text-sm"
              value={overrideReason}
              onChange={(e) => setOverrideReason(e.target.value)}
            />
            {refusals.length > 0 ? (
              <div className="mt-2 space-y-1 rounded-tile border border-surface-border bg-surface-1 px-2 py-1.5">
                <p className="text-xs text-text-primary">{t("override.assigneeDescription")}</p>
                <ul
                  className="list-disc space-y-0.5 pl-5 text-xs text-tone-attention-fg"
                  role="status"
                >
                  {refusals.map((code) => (
                    <li key={code}>{t(`assignee.issues.${code}`)}</li>
                  ))}
                </ul>
                <label className="flex items-center gap-2 text-xs text-text-primary">
                  <input
                    type="checkbox"
                    checked={acknowledged}
                    onChange={(e) => setAcknowledged(e.target.checked)}
                  />
                  {t("breakIns.acknowledgeRefusals")}
                </label>
              </div>
            ) : null}
          </div>
          <div>
            <Label htmlFor="break-in-dangerous-reason">
              {t("breakIns.dangerousOverrideReason")}
            </Label>
            <Textarea
              id="break-in-dangerous-reason"
              className="min-h-[64px] text-sm"
              value={dangerousOverrideReason}
              onChange={(e) => setDangerousOverrideReason(e.target.value)}
            />
          </div>

          <div className="max-h-36 space-y-1 overflow-y-auto text-xs">
            {breakIns.map((entry) => (
              <div
                key={entry.id}
                className="rounded-tile border border-surface-border p-2 text-text-secondary"
              >
                <span className="font-medium text-text-primary">
                  {formatOrDash(entry.commitment_source_code)}
                </span>{" "}
                {breakInReasonLabel(entry.break_in_reason, reasons, i18n.language)}
                {" · "}
                {entry.old_slot_start
                  ? `${formatDateTime(entry.old_slot_start)} → `
                  : `${t("breakIns.inserted")} `}
                {formatDateTime(entry.new_slot_start)}
                {entry.old_assignee_name || entry.new_assignee_name
                  ? ` · ${formatPersonLabel(entry.old_assignee_name)} → ${formatPersonLabel(entry.new_assignee_name)}`
                  : null}
                {entry.cost_impact_delta != null
                  ? ` · Δ ${formatCurrency(entry.cost_impact_delta)}`
                  : null}
                {entry.sync_refused_at ? (
                  <span
                    className="ms-1 font-medium text-tone-danger-fg"
                    title={entry.sync_refused_reason ?? undefined}
                  >
                    · {t("breakIns.syncRefused")}
                  </span>
                ) : null}
              </div>
            ))}
            {breakIns.length === 0 && <p className="text-text-muted">{t("breakIns.empty")}</p>}
          </div>
        </div>

        <PermissionGate permission={P.PLAN_CONFIRM}>
          <ActionReason className="text-right" data-testid="break-in-disabled-reason">
            {disabledReasonKey ? t(disabledReasonKey) : null}
          </ActionReason>
        </PermissionGate>
        <DialogFooter>
          <Button type="button" variant="outline" size="sm" onClick={() => onOpenChange(false)}>
            {t("dialogs.cancel")}
          </Button>
          <PermissionGate permission={P.PLAN_CONFIRM}>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={disabledReasonKey != null}
              onClick={() => void handleSubmit()}
            >
              {t("breakIns.create")}
            </Button>
          </PermissionGate>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
