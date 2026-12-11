import { type FormEvent, useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { ErrorState, LoadingState } from "@/components/ui/data-state";
import { Input } from "@/components/ui/input";
import { PanelHeader } from "@/components/ui/panel-header";
import { mfCard } from "@/design-system/tokens";
import { useStepUp, isStepUpCancelled } from "@/hooks/use-step-up";
import { appErrorReason } from "@/lib/app-error";
import { cn } from "@/lib/utils";
import {
  getLockoutPolicy,
  getPasswordPolicy,
  setLockoutPolicy,
  setPasswordPolicy,
} from "@/services/rbac-service";
import type { LockoutPolicySettings, PasswordPolicySettings } from "@shared/ipc-types";

/**
 * Admin panel for configuring password policy settings.
 * Reads/writes from rbac_settings table. Requires adm.settings permission.
 */
export function PasswordPolicyPanel() {
  const { t } = useTranslation("admin");
  const { withStepUp, StepUpDialogElement } = useStepUp();
  const [policy, setPolicy] = useState<PasswordPolicySettings | null>(null);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);

  const load = useCallback(async () => {
    setLoadError(null);
    try {
      setPolicy(await getPasswordPolicy());
    } catch (err) {
      setLoadError(err);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const save = async () => {
    if (!policy) return;

    setSaving(true);
    setError(null);
    setSuccess(false);

    try {
      // Saved as one validated change (step-up), recorded in the settings history.
      await withStepUp(() => setPasswordPolicy(policy));
      setSuccess(true);
      setTimeout(() => setSuccess(false), 3000);
      // Reload: the server says whether the stored policy is readable again.
      await load();
    } catch (err) {
      if (isStepUpCancelled(err)) return;
      setError(appErrorReason(err));
    } finally {
      setSaving(false);
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    await save();
  };

  if (loadError != null) {
    return (
      <ErrorState
        error={loadError}
        title={t("passwordPolicy.loadError")}
        onRetry={() => void load()}
      />
    );
  }
  if (!policy) return <LoadingState />;

  const update = <K extends keyof PasswordPolicySettings>(key: K, val: PasswordPolicySettings[K]) =>
    setPolicy((p) => (p ? { ...p, [key]: val } : p));

  return (
    <div className={cn(mfCard.panel, "space-y-f13 p-f21")}>
      <PanelHeader title={t("passwordPolicy.title")} />

      {policy.unreadable_keys.length > 0 ? (
        <div
          role="alert"
          className="max-w-xl space-y-f8 rounded-tile border border-tone-danger-border bg-tone-danger-bg p-f13 text-sm text-tone-danger-fg"
        >
          <p className="font-semibold">{t("passwordPolicy.unreadableTitle")}</p>
          <p>{t("passwordPolicy.unreadableBody", { keys: policy.unreadable_keys.join(", ") })}</p>
          <Button type="button" disabled={saving} onClick={() => void save()}>
            {t("passwordPolicy.unreadableFix")}
          </Button>
        </div>
      ) : null}

      <form onSubmit={handleSubmit} className="max-w-md space-y-f13">
        <NumberField
          label={t("passwordPolicy.maxAgeDays")}
          hint={t("passwordPolicy.maxAgeDaysHint")}
          value={policy.max_age_days}
          onChange={(v) => update("max_age_days", v)}
          min={0}
          max={3650}
        />
        <NumberField
          label={t("passwordPolicy.warnDays")}
          value={policy.warn_days_before_expiry}
          onChange={(v) => update("warn_days_before_expiry", v)}
          min={0}
          max={3650}
        />
        <NumberField
          label={t("passwordPolicy.minLength")}
          hint={t("passwordPolicy.minLengthHint")}
          value={policy.min_length}
          onChange={(v) => update("min_length", v)}
          min={8}
          max={128}
        />

        <div className="space-y-f8">
          <p className="text-sm font-medium text-text-primary">{t("passwordPolicy.complexity")}</p>
          <Toggle
            label={t("passwordPolicy.requireUppercase")}
            checked={policy.require_uppercase}
            onChange={(v) => update("require_uppercase", v)}
          />
          <Toggle
            label={t("passwordPolicy.requireLowercase")}
            checked={policy.require_lowercase}
            onChange={(v) => update("require_lowercase", v)}
          />
          <Toggle
            label={t("passwordPolicy.requireDigit")}
            checked={policy.require_digit}
            onChange={(v) => update("require_digit", v)}
          />
          <Toggle
            label={t("passwordPolicy.requireSpecial")}
            checked={policy.require_special}
            onChange={(v) => update("require_special", v)}
          />
        </div>

        <div className="rounded-tile bg-surface-2 p-f13">
          <p className="mb-f3 text-xs font-medium text-text-muted">{t("passwordPolicy.preview")}</p>
          <p className="text-sm text-text-secondary">
            {t("passwordPolicy.previewText", { len: policy.min_length })}
            {policy.require_uppercase ? ` + ${t("passwordPolicy.upper")}` : ""}
            {policy.require_lowercase ? ` + ${t("passwordPolicy.lower")}` : ""}
            {policy.require_digit ? ` + ${t("passwordPolicy.digit")}` : ""}
            {policy.require_special ? ` + ${t("passwordPolicy.special")}` : ""}
            {policy.max_age_days > 0
              ? `. ${t("passwordPolicy.expiresEvery", { days: policy.max_age_days })}`
              : `. ${t("passwordPolicy.noExpiry")}`}
          </p>
        </div>

        {error && <p className="text-sm text-tone-danger-fg">{error}</p>}
        {success && <p className="text-sm text-tone-success-fg">{t("passwordPolicy.saved")}</p>}

        <Button type="submit" disabled={saving}>
          {saving ? t("passwordPolicy.saving") : t("passwordPolicy.save")}
        </Button>
      </form>
      {StepUpDialogElement}
    </div>
  );
}

/**
 * Sign-in lockout: failed attempts before the account locks, lock duration, progressive locks.
 * These are the values the sign-in applies (`rbac_settings` lockout_*). Requires adm.settings.
 */
export function LockoutPolicyPanel() {
  const { t } = useTranslation("admin");
  const { withStepUp, StepUpDialogElement } = useStepUp();
  const [policy, setPolicy] = useState<LockoutPolicySettings | null>(null);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);

  const load = useCallback(async () => {
    setLoadError(null);
    try {
      setPolicy(await getLockoutPolicy());
    } catch (err) {
      setLoadError(err);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  if (loadError != null) {
    return (
      <ErrorState
        error={loadError}
        title={t("lockoutPolicy.loadError")}
        onRetry={() => void load()}
      />
    );
  }
  if (!policy) return <LoadingState />;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    setSuccess(false);
    try {
      await withStepUp(() => setLockoutPolicy(policy));
      setSuccess(true);
      setTimeout(() => setSuccess(false), 3000);
    } catch (err) {
      if (isStepUpCancelled(err)) return;
      setError(appErrorReason(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className={cn(mfCard.panel, "space-y-f13 p-f21")}>
      <PanelHeader title={t("lockoutPolicy.title")} description={t("lockoutPolicy.hint")} />
      <form onSubmit={handleSubmit} className="max-w-md space-y-f13">
        <NumberField
          label={t("lockoutPolicy.maxAttempts")}
          value={policy.max_attempts}
          onChange={(v) => setPolicy({ ...policy, max_attempts: v })}
          min={3}
          max={20}
        />
        <NumberField
          label={t("lockoutPolicy.lockoutMinutes")}
          value={policy.lockout_minutes}
          onChange={(v) => setPolicy({ ...policy, lockout_minutes: v })}
          min={1}
          max={1440}
        />
        <Toggle
          label={t("lockoutPolicy.progressive")}
          checked={policy.progressive}
          onChange={(v) => setPolicy({ ...policy, progressive: v })}
        />
        {error && <p className="text-sm text-tone-danger-fg">{error}</p>}
        {success && <p className="text-sm text-tone-success-fg">{t("lockoutPolicy.saved")}</p>}
        <Button type="submit" disabled={saving}>
          {saving ? t("passwordPolicy.saving") : t("lockoutPolicy.save")}
        </Button>
      </form>
      {StepUpDialogElement}
    </div>
  );
}

function NumberField({
  label,
  hint,
  value,
  onChange,
  min,
  max,
}: {
  label: string;
  hint?: string;
  value: number;
  onChange: (v: number) => void;
  min: number;
  max: number;
}) {
  return (
    <div>
      <label className="flex items-center justify-between gap-f13">
        <span className="text-sm text-text-primary">{label}</span>
        <Input
          type="number"
          value={value}
          onChange={(e) => onChange(Number(e.target.value))}
          min={min}
          max={max}
          className="w-f55 px-f8 text-right"
        />
      </label>
      {hint && <p className="mt-f3 text-xs text-text-muted">{hint}</p>}
    </div>
  );
}

function Toggle({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <label className="flex cursor-pointer items-center gap-f8">
      <Checkbox checked={checked} onCheckedChange={onChange} />
      <span className="text-sm text-text-secondary">{label}</span>
    </label>
  );
}
