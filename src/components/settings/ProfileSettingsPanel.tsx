import type { ColumnDef } from "@tanstack/react-table";
import { Bell, KeyRound, Lock, Shield, Smartphone, Trash2 } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { DataTable } from "@/components/data/DataTable";
import { ReferenceCombobox } from "@/components/reference/ReferenceCombobox";
import { Timeline } from "@/components/timeline";
import { Button } from "@/components/ui/button";
import { LoadingState } from "@/components/ui/data-state";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { SettingsPanel } from "@/components/ui/settings-panel";
import { StatusChip } from "@/components/ui/status-chip";
import { mfAlert, mfEntityForm } from "@/design-system/tokens";
import { i18n } from "@/i18n";
import { appErrorReason } from "@/lib/app-error";
import { roleLabel } from "@/lib/role-labels";
import { cn } from "@/lib/utils";
import { useWoOpenRuleText } from "@/lib/wo-open-rule";
import { clearPin, setPin } from "@/services/auth-service";
import {
  declareOwnSkill,
  getPersonnelWorkloadSummary,
  listPersonnelWorkHistory,
  listSkillsMatrix,
} from "@/services/personnel-service";
import {
  changePassword,
  getMyProfile,
  getSessionHistory,
  listTrustedDevices,
  revokeMyDevice,
  updateMyProfile,
} from "@/services/user-service";
import { pushAppToast } from "@/store/app-toast-store";
import {
  formatDate as formatLocalDate,
  formatDateTime as formatLocalDateTime,
} from "@/utils/formatters";
import type {
  PersonnelWorkHistoryEntry,
  PersonnelWorkloadSummary,
  SkillMatrixRow,
  SessionHistoryEntry,
  TrustedDeviceEntry,
  UpdateProfileInput,
  UserProfile,
} from "@shared/ipc-types";

// ── helpers ───────────────────────────────────────────────────────────────

function formatDate(iso: string | null): string {
  if (!iso) return "—";
  return formatLocalDate(iso, i18n.language);
}

function formatDuration(seconds: number | null): string {
  if (seconds == null) return "—";
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}

// ── component ─────────────────────────────────────────────────────────────

/**
 * Profile body — embeddable in Settings (no page shell).
 */
export function ProfileSettingsPanel() {
  const { t } = useTranslation("admin");
  const { t: tPersonnel } = useTranslation("personnel");
  const woOpenRuleText = useWoOpenRuleText();

  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [sessions, setSessions] = useState<SessionHistoryEntry[]>([]);
  const [mySkills, setMySkills] = useState<SkillMatrixRow[]>([]);
  const [workHistory, setWorkHistory] = useState<PersonnelWorkHistoryEntry[]>([]);
  const [workload, setWorkload] = useState<PersonnelWorkloadSummary | null>(null);
  const [selectedSkillRef, setSelectedSkillRef] = useState<number | null>(null);
  const [selectedSkillLevel, setSelectedSkillLevel] = useState(3);
  const [declaringSkill, setDeclaringSkill] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  // edit mode
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<UpdateProfileInput>({
    display_name: null,
    email: null,
    phone: null,
    language: null,
  });
  const [saving, setSaving] = useState(false);

  // dialogs
  const [pwDialogOpen, setPwDialogOpen] = useState(false);
  const [pinDialogOpen, setPinDialogOpen] = useState(false);
  const [pinRemoveOpen, setPinRemoveOpen] = useState(false);
  const [devicesDialogOpen, setDevicesDialogOpen] = useState(false);

  /** Confirmations and refusals go to the app-wide toast host, like every other screen's. */
  const setToast = useCallback((msg: { type: "success" | "error"; message: string }) => {
    pushAppToast({
      title: msg.message,
      variant: msg.type === "success" ? "success" : "destructive",
    });
  }, []);

  // ── load data ─────────────────────────────────────────────────────────

  const loadData = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const [p, s] = await Promise.all([getMyProfile(), getSessionHistory(10)]);
      setProfile(p);
      setSessions(s);
      setDraft({
        display_name: p.display_name,
        email: p.email,
        phone: p.phone,
        language: p.language,
      });

      if (p.personnel_id != null) {
        const [skills, history, summary] = await Promise.all([
          listSkillsMatrix({ personnel_id: p.personnel_id, include_inactive: true }),
          listPersonnelWorkHistory(p.personnel_id, 20),
          getPersonnelWorkloadSummary(p.personnel_id),
        ]);
        setMySkills(skills);
        setWorkHistory(history);
        setWorkload(summary);
      } else {
        setMySkills([]);
        setWorkHistory([]);
        setWorkload(null);
        setSelectedSkillRef(null);
      }
    } catch (err) {
      const msg = appErrorReason(err);
      setLoadError(msg);
      setProfile(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  // ── save personal info ────────────────────────────────────────────────

  const handleSave = async () => {
    setSaving(true);
    try {
      const updated = await updateMyProfile(draft);
      setProfile(updated);
      setEditing(false);
      setToast({ type: "success", message: t("profile.saveSuccess", "Changes saved.") });
    } catch (err) {
      const msg = appErrorReason(err);
      setToast({ type: "error", message: msg });
    } finally {
      setSaving(false);
    }
  };

  const handleDeclareSkill = async () => {
    if (!profile?.personnel_id || !selectedSkillRef) return;
    setDeclaringSkill(true);
    try {
      await declareOwnSkill({
        reference_value_id: selectedSkillRef,
        proficiency_level: selectedSkillLevel,
        is_primary: false,
      });
      setToast({ type: "success", message: t("profile.skillDeclared", "Skill declared.") });
      const refreshed = await listSkillsMatrix({
        personnel_id: profile.personnel_id,
        include_inactive: true,
      });
      setMySkills(refreshed);
    } catch (err) {
      const msg = appErrorReason(err);
      setToast({ type: "error", message: msg });
    } finally {
      setDeclaringSkill(false);
    }
  };

  // ── loading state ─────────────────────────────────────────────────────

  const sessionColumns = useMemo<ColumnDef<SessionHistoryEntry>[]>(
    () => [
      {
        id: "started_at",
        header: t("profile.date", "Date"),
        cell: ({ row }) => formatDate(row.original.started_at),
      },
      {
        id: "device",
        header: t("profile.device", "Device"),
        cell: ({ row }) => (
          <span className="text-text-secondary">{row.original.device_label ?? "—"}</span>
        ),
      },
      {
        id: "duration",
        header: t("profile.duration", "Duration"),
        cell: ({ row }) => (
          <span className="text-text-secondary">
            {formatDuration(row.original.duration_seconds)}
          </span>
        ),
      },
      {
        id: "status",
        header: t("profile.status", "Status"),
        cell: ({ row }) => {
          const status = row.original.status;
          const label = t(`profile.sessionStatus.${status}` as never, { defaultValue: status });
          return status === "active" ? (
            <StatusChip label={label} tone="success" />
          ) : status === "revoked" ? (
            <StatusChip label={label} tone="danger" />
          ) : (
            <StatusChip label={label} kind="plain" muted />
          );
        },
      },
    ],
    [t],
  );

  if (loading) {
    return <LoadingState className="py-f34" />;
  }

  if (loadError || !profile) {
    return (
      <div role="alert" className={cn(mfAlert.danger, "flex flex-wrap items-center gap-f13")}>
        <p className="min-w-0 flex-1">{loadError ?? t("profile.loadError")}</p>
        <Button type="button" variant="outline" onClick={() => void loadData()}>
          {t("profile.retry")}
        </Button>
      </div>
    );
  }

  const initials = (profile.display_name ?? profile.username)
    .split(" ")
    .map((w) => w[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();

  return (
    <div className="space-y-f13">
      {/* ── Avatar header ──────────────────────────────────────────────── */}
      <section className="flex items-center gap-f13 rounded-card border border-surface-border bg-surface-1 p-f13 shadow-panel">
        <div className="flex size-f55 shrink-0 items-center justify-center rounded-full bg-primary/10 text-title font-semibold text-primary">
          {initials}
        </div>
        <div className="min-w-0 space-y-f3">
          <h3 className={cn(mfEntityForm.title, "truncate")}>
            {profile.display_name ?? profile.username}
          </h3>
          <p className="text-sm text-text-secondary">
            {profile.role_name ? roleLabel(t, profile.role_name) : "—"} · {profile.email ?? "—"}
          </p>
          <p className="text-xs text-text-muted">
            {t("profile.memberSince", "Member since")} {formatDate(profile.created_at)}
          </p>
        </div>
      </section>

      {/* ── Personal Information ───────────────────────────────────────── */}
      <SettingsPanel
        title={t("profile.personalInfo", "Personal Information")}
        actions={
          !editing ? (
            <Button type="button" variant="outline" onClick={() => setEditing(true)}>
              {t("profile.edit", "Edit")}
            </Button>
          ) : (
            <>
              <Button
                type="button"
                variant="ghost"
                onClick={() => {
                  setEditing(false);
                  setDraft({
                    display_name: profile.display_name,
                    email: profile.email,
                    phone: profile.phone,
                    language: profile.language,
                  });
                }}
              >
                {t("profile.cancel", "Cancel")}
              </Button>
              <Button type="button" onClick={handleSave} loading={saving}>
                {t("profile.save", "Save")}
              </Button>
            </>
          )
        }
      >
        <div className="divide-y divide-surface-border rounded-tile border border-surface-border">
          <InfoRow
            label={t("profile.displayName", "Display name")}
            value={draft.display_name ?? ""}
            editing={editing}
            onChange={(v) => setDraft((d) => ({ ...d, display_name: v }))}
          />
          <InfoRow
            label={t("profile.email", "Email")}
            value={draft.email ?? ""}
            editing={editing}
            onChange={(v) => setDraft((d) => ({ ...d, email: v }))}
          />
          <InfoRow
            label={t("profile.phone", "Phone")}
            value={draft.phone ?? ""}
            editing={editing}
            onChange={(v) => setDraft((d) => ({ ...d, phone: v }))}
          />
          <InfoRow
            label={t("profile.language", "Language")}
            value={draft.language ?? ""}
            editing={editing}
            onChange={(v) => setDraft((d) => ({ ...d, language: v }))}
          />
        </div>
      </SettingsPanel>

      {profile.personnel_id != null && (
        <SettingsPanel title={t("profile.personnelSelfService", "Personnel Self-Service")}>
          <div className="grid gap-f8 sm:grid-cols-[1fr_auto_auto]">
            <ReferenceCombobox
              referenceType="personnel.skills"
              valueMode="id"
              value={selectedSkillRef != null ? String(selectedSkillRef) : null}
              onChange={(idStr) => setSelectedSkillRef(idStr ? Number(idStr) : null)}
              allowClear={false}
              placeholder={t("profile.selectSkill")}
            />
            <Select
              value={String(selectedSkillLevel)}
              onValueChange={(v) => setSelectedSkillLevel(Number(v))}
            >
              <SelectTrigger aria-label={t("profile.level", "Level")} className="w-auto min-w-32">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {[1, 2, 3, 4, 5].map((lvl) => (
                  <SelectItem key={lvl} value={String(lvl)}>
                    {t("profile.level", "Level")} {lvl}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Button
              type="button"
              onClick={() => void handleDeclareSkill()}
              loading={declaringSkill}
              disabled={selectedSkillRef == null}
            >
              {t("profile.declareOwnSkill", "Declare own skill")}
            </Button>
          </div>

          <div className="space-y-f5">
            <div className="text-xs font-medium text-text-secondary">
              {t("profile.mySkills", "My declared skills")}
            </div>
            {mySkills.length === 0 ? (
              <div className="text-xs text-text-muted">
                {t("profile.noSkills", "No skills declared.")}
              </div>
            ) : (
              mySkills.map((s) => (
                <div
                  key={`${s.skill_code}-${s.proficiency_level}`}
                  className="text-sm text-text-primary"
                >
                  {s.skill_label ?? s.skill_code ?? "—"} · {t("profile.level", "Level")}{" "}
                  {s.proficiency_level ?? "—"}
                </div>
              ))
            )}
          </div>

          <div className="grid gap-f8 md:grid-cols-2">
            <div className="space-y-f5 rounded-tile border border-surface-border p-f13">
              <div className="text-xs font-medium text-text-secondary">
                {t("profile.workloadSummary", "Workload summary")}
              </div>
              <div className="text-sm text-text-primary">
                {woOpenRuleText(workload?.open_work_orders_rule)?.figure ??
                  t("profile.openWo", "Open WO")}
                : {workload?.open_work_orders ?? 0}
              </div>
              <div className="text-sm text-text-primary">
                {woOpenRuleText(workload?.in_progress_work_orders_rule)?.figure ??
                  t("profile.inProgressWo", "In progress WO")}
                : {workload?.in_progress_work_orders ?? 0}
              </div>
              <div className="text-sm text-text-primary">
                {t("profile.pendingDi", "Pending DI")}: {workload?.pending_interventions ?? 0}
              </div>
            </div>
            <div className="space-y-f5 rounded-tile border border-surface-border p-f13">
              <div className="text-xs font-medium text-text-secondary">
                {t("profile.recentWorkHistory", "Recent work history")}
              </div>
              <Timeline
                items={workHistory.slice(0, 4)}
                density="compact"
                aria-label={t("profile.recentWorkHistory", "Recent work history")}
                empty={t("profile.noHistory", "No history found.")}
                getEntry={(h) => ({
                  id: `${h.source_module}-${h.record_id}`,
                  title: `${tPersonnel(`detail.workHistory.module.${h.source_module}`, {
                    defaultValue: h.source_module.toUpperCase(),
                  })} ${h.record_code ?? h.record_id}`,
                  subtitle: tPersonnel(`detail.workHistory.role.${h.role_code}`, {
                    defaultValue: h.role_code,
                  }),
                })}
              />
            </div>
          </div>
        </SettingsPanel>
      )}

      {/* ── Security ───────────────────────────────────────────────────── */}
      <SettingsPanel title={t("profile.security", "Security")}>
        <div className="divide-y divide-surface-border rounded-tile border border-surface-border">
          {/* Password */}
          <div className="flex items-center justify-between gap-f13 px-f13 py-f8">
            <div className="flex items-center gap-f13">
              <Lock className="size-f13 text-text-muted" />
              <div>
                <p className="text-sm text-text-primary">{t("profile.password", "Password")}</p>
                <p className="text-xs text-text-muted">
                  {t("profile.lastChanged", "Last changed:")}{" "}
                  {formatDate(profile.password_changed_at)}
                </p>
              </div>
            </div>
            <Button type="button" variant="outline" onClick={() => setPwDialogOpen(true)}>
              {t("profile.changePassword", "Change")}
            </Button>
          </div>

          {/* PIN */}
          <div className="flex items-center justify-between gap-f13 px-f13 py-f8">
            <div className="flex items-center gap-f13">
              <KeyRound className="size-f13 text-text-muted" />
              <div>
                <p className="text-sm text-text-primary">
                  {t("profile.pinUnlock", "Quick Unlock PIN")}
                </p>
                <p className="text-xs text-text-muted">
                  {profile.pin_configured
                    ? t("profile.pinConfigured", "Configured")
                    : t("profile.pinNotSet", "Not configured")}
                </p>
              </div>
            </div>
            <div className="flex gap-f8">
              <Button type="button" variant="outline" onClick={() => setPinDialogOpen(true)}>
                {profile.pin_configured
                  ? t("profile.changePin", "Change")
                  : t("profile.setPin", "Set up")}
              </Button>
              {profile.pin_configured && (
                <Button
                  type="button"
                  variant="ghost"
                  className="text-text-danger hover:text-text-danger"
                  onClick={() => setPinRemoveOpen(true)}
                >
                  {t("profile.removePin", "Remove")}
                </Button>
              )}
            </div>
          </div>

          {/* Trusted devices */}
          <div className="flex items-center justify-between gap-f13 px-f13 py-f8">
            <div className="flex items-center gap-f13">
              <Smartphone className="size-f13 text-text-muted" />
              <p className="text-sm text-text-primary">
                {t("profile.trustedDevices", "Trusted Devices")}
              </p>
            </div>
            <Button type="button" variant="outline" onClick={() => setDevicesDialogOpen(true)}>
              {t("profile.viewDevices", "View / Revoke")}
            </Button>
          </div>
        </div>
      </SettingsPanel>

      {/* ── Notification Preferences (placeholder) ─────────────────── */}
      <SettingsPanel title={t("profile.notificationPreferences", "Notification Preferences")}>
        <EmptyState
          icon={<Bell className="size-f21" />}
          title={t(
            "profile.notificationsPlaceholder",
            "Available after notification module is enabled.",
          )}
        />
      </SettingsPanel>

      {/* ── Session History ────────────────────────────────────────────── */}
      <SettingsPanel title={t("profile.sessionHistory", "Session History")}>
        {sessions.length === 0 ? (
          <EmptyState title={t("profile.noSessions", "No session history.")} />
        ) : (
          <DataTable
            columns={sessionColumns}
            data={sessions}
            pageSize={10}
            resizableColumns={false}
            storageKey="settings-profile-sessions"
          />
        )}
      </SettingsPanel>

      {/* ── Change Password Dialog ─────────────────────────────────────── */}
      {pwDialogOpen && (
        <ChangePasswordDialog
          onClose={() => setPwDialogOpen(false)}
          onSuccess={() => {
            setPwDialogOpen(false);
            void loadData();
          }}
        />
      )}

      {/* ── PIN Setup Dialog ───────────────────────────────────────────── */}
      {pinDialogOpen && (
        <PinSetupDialog
          onClose={() => setPinDialogOpen(false)}
          onSuccess={() => {
            setPinDialogOpen(false);
            void loadData();
          }}
        />
      )}

      {/* ── PIN removal (password check in a masked field) ─────────────── */}
      {pinRemoveOpen && (
        <PinRemoveDialog
          onClose={() => setPinRemoveOpen(false)}
          onRemoved={() => {
            setPinRemoveOpen(false);
            setToast({ type: "success", message: t("profile.pinRemoved") });
            void loadData();
          }}
        />
      )}

      {/* ── Trusted Devices Dialog ─────────────────────────────────────── */}
      {devicesDialogOpen && (
        <TrustedDevicesDialog
          onClose={() => setDevicesDialogOpen(false)}
          onRevoked={() => {
            setToast({
              type: "success",
              message: t("profile.deviceRevoked", "Device trust revoked."),
            });
          }}
        />
      )}
    </div>
  );
}

// ── InfoRow sub-component ─────────────────────────────────────────────────

function InfoRow({
  label,
  value,
  editing,
  onChange,
}: {
  label: string;
  value: string;
  editing: boolean;
  onChange: (v: string) => void;
}) {
  return (
    <div className="flex items-center justify-between gap-f13 px-f13 py-f8">
      <span className="w-32 shrink-0 text-sm text-text-muted">{label}</span>
      {editing ? (
        <Input
          type="text"
          aria-label={label}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className="flex-1"
        />
      ) : (
        <span className="text-sm text-text-primary">{value || "—"}</span>
      )}
    </div>
  );
}

// ── ChangePasswordDialog ──────────────────────────────────────────────────

function ChangePasswordDialog({
  onClose,
  onSuccess,
}: {
  onClose: () => void;
  onSuccess: () => void;
}) {
  const { t } = useTranslation("admin");
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (next !== confirm) {
      setError(t("profile.passwordMismatch", "Passwords do not match."));
      return;
    }
    setSubmitting(true);
    try {
      await changePassword({ current_password: current, new_password: next });
      onSuccess();
    } catch (err) {
      setError(appErrorReason(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-left">
            <Shield className="size-f13 shrink-0 text-text-muted" />
            {t("profile.changePasswordTitle", "Change Password")}
          </DialogTitle>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="space-y-f13">
          <Input
            type="password"
            autoComplete="current-password"
            value={current}
            onChange={(e) => setCurrent(e.target.value)}
            placeholder={t("profile.currentPassword", "Current password")}
            required
          />
          <Input
            type="password"
            autoComplete="new-password"
            value={next}
            onChange={(e) => setNext(e.target.value)}
            placeholder={t("profile.newPassword", "New password")}
            required
          />
          <Input
            type="password"
            autoComplete="new-password"
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
            placeholder={t("profile.confirmPassword", "Confirm password")}
            required
          />
          {error && <p className="text-xs text-text-danger">{error}</p>}
          <DialogFooter className="gap-f8 sm:justify-end">
            <Button type="button" variant="ghost" onClick={onClose}>
              {t("profile.cancel", "Cancel")}
            </Button>
            <Button type="submit" variant="default" loading={submitting}>
              {t("profile.save", "Save")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// ── PinSetupDialog ────────────────────────────────────────────────────────

function PinSetupDialog({ onClose, onSuccess }: { onClose: () => void; onSuccess: () => void }) {
  const { t } = useTranslation("admin");
  const [pin, setPinValue] = useState("");
  const [confirmPin, setConfirmPin] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (!/^\d{4,6}$/.test(pin)) {
      setError(t("profile.pinFormat", "PIN must be 4 to 6 digits."));
      return;
    }
    if (pin !== confirmPin) {
      setError(t("profile.pinMismatch", "PINs do not match."));
      return;
    }
    setSubmitting(true);
    try {
      await setPin({ new_pin: pin, current_password: password });
      onSuccess();
    } catch (err) {
      setError(appErrorReason(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-left">
            <KeyRound className="size-f13 shrink-0 text-text-muted" />
            {t("profile.setPinTitle", "Set Up PIN")}
          </DialogTitle>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="space-y-f13">
          <Input
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder={t("profile.currentPassword", "Current password")}
            required
          />
          <Input
            type="text"
            inputMode="numeric"
            pattern="\d{4,6}"
            maxLength={6}
            value={pin}
            onChange={(e) => setPinValue(e.target.value.replace(/\D/g, ""))}
            placeholder={t("profile.newPin", "New PIN (4-6 digits)")}
            required
          />
          <Input
            type="text"
            inputMode="numeric"
            pattern="\d{4,6}"
            maxLength={6}
            value={confirmPin}
            onChange={(e) => setConfirmPin(e.target.value.replace(/\D/g, ""))}
            placeholder={t("profile.confirmPin", "Confirm PIN")}
            required
          />
          {error && <p className="text-xs text-text-danger">{error}</p>}
          <DialogFooter className="gap-f8 sm:justify-end">
            <Button type="button" variant="ghost" onClick={onClose}>
              {t("profile.cancel", "Cancel")}
            </Button>
            <Button type="submit" variant="default" loading={submitting}>
              {t("profile.save", "Save")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// ── PinRemoveDialog ───────────────────────────────────────────────────────

/**
 * Removing the unlock PIN needs the account password (checked by the backend). The password is
 * typed in a masked, labelled field — never a native prompt — and a refusal is shown on the field.
 */
export function PinRemoveDialog({
  onClose,
  onRemoved,
}: {
  onClose: () => void;
  onRemoved: () => void;
}) {
  const { t } = useTranslation("admin");
  const [password, setPassword] = useState("");
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (password.length === 0) {
      setFieldError(t("profile.passwordRequired"));
      return;
    }
    setFieldError(null);
    setSubmitting(true);
    try {
      await clearPin({ current_password: password });
      onRemoved();
    } catch (err) {
      // The backend refuses a wrong password: it belongs to this field.
      setFieldError(appErrorReason(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && !submitting && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-left">
            <KeyRound className="size-f13 shrink-0 text-text-muted" aria-hidden />
            {t("profile.removePinTitle")}
          </DialogTitle>
          <DialogDescription className="text-sm text-text-secondary">
            {t("profile.removePinDescription")}
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="space-y-f8" noValidate>
          <Label htmlFor="pin-remove-password">{t("profile.currentPassword")}</Label>
          <Input
            id="pin-remove-password"
            type="password"
            autoComplete="current-password"
            autoFocus
            value={password}
            onChange={(e) => {
              setPassword(e.target.value);
              if (fieldError) setFieldError(null);
            }}
            aria-invalid={fieldError ? true : undefined}
            aria-describedby={fieldError ? "pin-remove-password-error" : undefined}
            disabled={submitting}
          />
          {fieldError ? (
            <p id="pin-remove-password-error" role="alert" className="text-xs text-text-danger">
              {fieldError}
            </p>
          ) : null}
          <DialogFooter className="gap-f8 pt-f8 sm:justify-end">
            <Button type="button" variant="outline" onClick={onClose} disabled={submitting}>
              {t("profile.cancel")}
            </Button>
            <Button type="submit" variant="destructive" loading={submitting}>
              {t("profile.removePinConfirm")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// ── TrustedDevicesDialog ──────────────────────────────────────────────────

function TrustedDevicesDialog({
  onClose,
  onRevoked,
}: {
  onClose: () => void;
  onRevoked: () => void;
}) {
  const { t } = useTranslation("admin");
  const [devices, setDevices] = useState<TrustedDeviceEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [revoking, setRevoking] = useState<string | null>(null);

  useEffect(() => {
    void (async () => {
      try {
        const result = await listTrustedDevices();
        setDevices(result);
      } catch {
        /* list will stay empty */
      } finally {
        setLoading(false);
      }
    })();
  }, []);

  const handleRevoke = async (deviceId: string) => {
    setRevoking(deviceId);
    try {
      await revokeMyDevice(deviceId);
      setDevices((prev) => prev.map((d) => (d.id === deviceId ? { ...d, is_revoked: true } : d)));
      onRevoked();
    } catch {
      /* ignore */
    } finally {
      setRevoking(null);
    }
  };

  const formatDeviceDate = (iso: string) => formatLocalDateTime(iso, i18n.language);

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-left">
            <Smartphone className="size-f13 shrink-0 text-text-muted" />
            {t("profile.trustedDevicesTitle", "Trusted Devices")}
          </DialogTitle>
        </DialogHeader>

        {loading ? (
          <LoadingState className="py-f21" />
        ) : devices.length === 0 ? (
          <p className="py-4 text-center text-sm text-text-muted">
            {t("profile.noDevices", "No trusted devices found.")}
          </p>
        ) : (
          <div className="max-h-80 space-y-f8 overflow-y-auto">
            {devices.map((d) => (
              <div
                key={d.id}
                className={cn(
                  "flex items-center justify-between gap-f8 rounded-tile border px-f13 py-f8",
                  d.is_revoked
                    ? "border-status-danger/35 bg-status-danger/10"
                    : "border-surface-border",
                )}
              >
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium text-text-primary">
                    {d.device_label ?? t("profile.unknownDevice", "Unknown device")}
                  </p>
                  <p className="text-xs text-text-muted">
                    {t("profile.trustedSince", "Trusted since")} {formatDeviceDate(d.trusted_at)}
                  </p>
                  {d.last_seen_at && (
                    <p className="text-xs text-text-muted">
                      {t("profile.lastSeen", "Last seen:")} {formatDeviceDate(d.last_seen_at)}
                    </p>
                  )}
                </div>
                {d.is_revoked ? (
                  <span className="shrink-0 text-xs font-medium text-text-danger">
                    {t("profile.revoked", "Revoked")}
                  </span>
                ) : (
                  <Button
                    type="button"
                    variant="ghost"
                    className="shrink-0 text-text-danger hover:text-text-danger"
                    onClick={() => handleRevoke(d.id)}
                    loading={revoking === d.id}
                  >
                    <Trash2 />
                    {t("profile.revoke", "Revoke")}
                  </Button>
                )}
              </div>
            ))}
          </div>
        )}

        <DialogFooter>
          <Button type="button" variant="ghost" onClick={onClose}>
            {t("profile.close", "Close")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
