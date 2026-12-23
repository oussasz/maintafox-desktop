/**
 * Shows whether a person may be assigned to a job (work order or LOTO role): what they lack and
 * why, expiry warnings, an override already granted — and, for authorised supervisors, the
 * audited override (reason + step-up). Drop-in for the OT labour / assignment dialogs and the
 * permit isolation steps.
 */
import type { TFunction } from "i18next";
import { ShieldAlert, ShieldCheck } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { StatusChip } from "@/components/ui/status-chip";
import { Textarea } from "@/components/ui/textarea";
import { mfTone } from "@/design-system/tone";
import { useFormatters } from "@/hooks/use-formatters";
import { usePermissions } from "@/hooks/use-permissions";
import { useStepUp } from "@/hooks/use-step-up";
import { cn } from "@/lib/utils";
import {
  type PersonQualificationCheck,
  type QualificationGap,
  type QualificationOverrideContext,
  recordAccountQualificationOverride,
  recordQualificationOverride,
} from "@/services/qualification-gate-service";
import { P } from "@shared/rbac/permissions.generated";

import { GAP_STATUS_TONE } from "./qualification-tones";

/** Shortest override reason the backend accepts. */
export const MIN_OVERRIDE_REASON_CHARS = 10;

/**
 * One translated sentence for a gap ("expired on 2026-09-30", "level 2 held, 3 required"…). The skill
 * level asked is always named: an override accepts the gap up to that level.
 */
export function describeGap(
  t: TFunction<"training">,
  gap: QualificationGap,
  formatDate: (value: string) => string,
): string {
  const level = gap.status === "level_too_low" ? null : gap.required_level;
  return t(`gap.${gap.status}`, {
    qualification:
      level == null ? gap.label : t("gap.withLevel", { qualification: gap.label, level }),
    expiresAt: gap.expires_at ? formatDate(gap.expires_at) : "",
    held: gap.held_level ?? "",
    required: gap.required_level ?? "",
  });
}

/** Asks the reason of an override, then records it (`onRecord`, which closes it on success). */
function OverrideReasonDialog({
  open,
  onOpenChange,
  person,
  onRecord,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  person: string;
  onRecord: (reason: string) => Promise<void>;
}) {
  const { t } = useTranslation("training");
  const [reason, setReason] = useState("");
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={(o) => {
        onOpenChange(o);
        if (!o) setReason("");
      }}
      title={t("check.overrideTitle", { person })}
      description={t("check.overrideDescription")}
      confirmLabel={t("check.overrideConfirm")}
      confirmDisabled={reason.trim().length < MIN_OVERRIDE_REASON_CHARS}
      onConfirm={async () => {
        await onRecord(reason.trim());
        setReason("");
      }}
    >
      <label className="block space-y-1 text-sm">
        <span className="font-medium">{t("check.overrideReason")}</span>
        <Textarea
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          rows={3}
          aria-describedby="override-reason-hint"
        />
        <span id="override-reason-hint" className="text-xs text-text-muted">
          {t("check.overrideReasonHint", { min: MIN_OVERRIDE_REASON_CHARS })}
        </span>
      </label>
    </ConfirmDialog>
  );
}

export interface QualificationCheckNoticeProps {
  check: PersonQualificationCheck;
  /** Where an override would apply; omit to hide the override action. */
  overrideContext?: QualificationOverrideContext;
  /** Called with the person's check after an override was recorded. */
  onOverridden?: (check: PersonQualificationCheck) => void;
  className?: string;
}

export function QualificationCheckNotice({
  check,
  overrideContext,
  onOverridden,
  className,
}: QualificationCheckNoticeProps) {
  const { t } = useTranslation("training");
  const { formatDate } = useFormatters();
  const { can } = usePermissions();
  const { withStepUp, StepUpDialogElement } = useStepUp();
  const [askReason, setAskReason] = useState(false);

  const blocked = !check.qualified;
  const overridden = check.qualified && check.override_info != null;
  const tone = blocked ? "danger" : overridden ? "attention" : "success";
  const canOverride = blocked && overrideContext != null && can(P.TRN_CERTIFY);

  const submitOverride = async (reason: string) => {
    if (!overrideContext) return;
    const after = await withStepUp(() =>
      recordQualificationOverride(check.personnel_id, overrideContext, reason),
    );
    setAskReason(false);
    onOverridden?.(after);
  };

  return (
    <div
      role={blocked ? "alert" : "status"}
      className={cn("rounded-tile border p-3 text-sm", mfTone[tone].panel, className)}
    >
      {StepUpDialogElement}
      <div className="flex items-start gap-2">
        {blocked ? (
          <ShieldAlert className={cn("mt-0.5 h-4 w-4 shrink-0", mfTone.danger.text)} aria-hidden />
        ) : (
          <ShieldCheck className={cn("mt-0.5 h-4 w-4 shrink-0", mfTone[tone].text)} aria-hidden />
        )}
        <div className="min-w-0 flex-1 space-y-1.5">
          <p className="font-medium text-text-primary">
            {blocked
              ? t("check.blocked", { person: check.full_name })
              : overridden
                ? t("check.overridden", { person: check.full_name })
                : t("check.qualified", { person: check.full_name })}
          </p>
          {check.gaps.length > 0 ? (
            <ul className="space-y-1">
              {check.gaps.map((g) => (
                <li key={g.requirement_key} className="flex flex-wrap items-center gap-2">
                  <StatusChip label={t(`gapStatus.${g.status}`)} tone={GAP_STATUS_TONE[g.status]} />
                  <span>{describeGap(t, g, formatDate)}</span>
                </li>
              ))}
            </ul>
          ) : null}
          {check.warnings.length > 0 ? (
            <ul className="space-y-1">
              {check.warnings.map((w) => (
                <li key={w.requirement_key} className={mfTone.attention.text}>
                  {t("check.expiresSoon", {
                    qualification: w.label,
                    expiresAt: formatDate(w.expires_at),
                  })}
                </li>
              ))}
            </ul>
          ) : null}
          {overridden && check.override_info ? (
            <p className="text-text-muted">
              {t("check.overrideBy", {
                name: check.override_info.approved_by_name ?? "—",
                date: formatDate(check.override_info.approved_at),
                reason: check.override_info.reason,
              })}
            </p>
          ) : null}
          {blocked ? (
            <p className="text-text-muted">
              {canOverride ? t("check.howToProceedSupervisor") : t("check.howToProceed")}
            </p>
          ) : null}
        </div>
        {canOverride ? (
          <Button size="sm" variant="outline" onClick={() => setAskReason(true)}>
            {t("check.override")}
          </Button>
        ) : null}
      </div>

      <OverrideReasonDialog
        open={askReason}
        onOpenChange={setAskReason}
        person={check.full_name}
        onRecord={submitOverride}
      />
    </div>
  );
}

/**
 * A login without a personnel record on a work order with requirements: nothing can be checked, so
 * it is blocked until it is linked to a record or an authorised supervisor records an override.
 */
export function AccountQualificationNotice({
  userId,
  name,
  workOrderId,
  onOverridden,
}: {
  userId: number;
  name: string;
  workOrderId: number;
  onOverridden?: () => void;
}) {
  const { t } = useTranslation("training");
  const { can } = usePermissions();
  const { withStepUp, StepUpDialogElement } = useStepUp();
  const [askReason, setAskReason] = useState(false);

  return (
    <div role="alert" className={cn("rounded-tile border p-3 text-sm", mfTone.danger.panel)}>
      {StepUpDialogElement}
      <div className="flex items-start gap-2">
        <ShieldAlert className={cn("mt-0.5 h-4 w-4 shrink-0", mfTone.danger.text)} aria-hidden />
        <div className="min-w-0 flex-1 space-y-1.5">
          <p className="font-medium text-text-primary">{t("check.accountBlocked", { name })}</p>
          <p className="text-text-muted">{t("check.accountHowTo")}</p>
        </div>
        {can(P.TRN_CERTIFY) ? (
          <Button size="sm" variant="outline" onClick={() => setAskReason(true)}>
            {t("check.override")}
          </Button>
        ) : null}
      </div>
      <OverrideReasonDialog
        open={askReason}
        onOpenChange={setAskReason}
        person={name}
        onRecord={async (reason) => {
          await withStepUp(() => recordAccountQualificationOverride(userId, workOrderId, reason));
          setAskReason(false);
          onOverridden?.();
        }}
      />
    </div>
  );
}
