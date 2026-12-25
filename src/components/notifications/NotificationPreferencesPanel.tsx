import type { ColumnDef } from "@tanstack/react-table";
import { Lock } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { DataTable } from "@/components/data/DataTable";
import { categoryLabel } from "@/components/notifications/notification-text";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ErrorState, LoadingState } from "@/components/ui/data-state";
import { DateTimeField } from "@/components/ui/date-time-field";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { SettingsPanel } from "@/components/ui/settings-panel";
import { Switch } from "@/components/ui/switch";
import { mfEntityForm } from "@/design-system/tokens";
import { usePermitWording } from "@/hooks/use-permit-wording";
import {
  getNotificationChannelStatus,
  getNotificationPreferences,
  type NotificationChannelStatus,
  updateNotificationPreference,
  type UserPreferenceRow,
} from "@/services/notification-service";

const EMAIL_REASONS = ["server_endpoint_not_enabled", "licence_blocked", "device_not_activated"];

/** Pause after the last keystroke in a "mute until" field before it is saved. */
const MUTE_SAVE_DELAY_MS = 700;

/**
 * One width per column, the same in every module group: the groups are separate tables, and this
 * keeps their switches, selects and date fields on the same vertical lines.
 */
const COL_CATEGORY =
  "w-[8.75rem] min-w-[8.75rem] max-w-[8.75rem] px-f5 min-[1400px]:w-[11rem] min-[1400px]:min-w-[11rem] min-[1400px]:max-w-[11rem]";
const COL_IN_APP = "w-[4.25rem] min-w-[4.25rem] max-w-[4.25rem] whitespace-nowrap px-f5";
const COL_OS = "w-[6rem] min-w-[6rem] max-w-[6rem] whitespace-nowrap px-f5";
const COL_EMAIL = "w-[3.75rem] min-w-[3.75rem] max-w-[3.75rem] whitespace-nowrap px-f5";
const COL_DIGEST = "w-[9.75rem] min-w-[9.75rem] max-w-[9.75rem] whitespace-nowrap px-f5";
/** Narrow windows stack the time under the date; wide ones keep them on one line. */
const COL_MUTE =
  "w-[8.75rem] min-w-[8.75rem] max-w-[8.75rem] whitespace-nowrap px-f5 min-[1400px]:w-[14.75rem] min-[1400px]:min-w-[14.75rem] min-[1400px]:max-w-[14.75rem]";

/** Category of the daily digest notification itself: always delivered instantly. */
const DIGEST_CATEGORY = "daily_digest";
/**
 * Permit and padlock notices filed outside the permits group. Their choices are locked (safety), so
 * hiding a row changes nothing that is delivered.
 */
const PERMIT_CATEGORIES = [
  "loto_forced_removal",
  "permit_suspended_work_held",
  "permit_ended_under_work",
  "wo_permit_rule_missing",
  "wo_depannage_permit_needed",
];

export function NotificationPreferencesPanel() {
  const { t } = useTranslation("notifications");
  const { permits } = usePermitWording();
  const [rows, setRows] = useState<UserPreferenceRow[]>([]);
  const [channels, setChannels] = useState<NotificationChannelStatus | null>(null);
  const [loading, setLoading] = useState(true);
  /** Failure of the list load: shown in place of the table, with a retry. */
  const [loadError, setLoadError] = useState<unknown>(null);
  /** "Mute until" being typed, per category, saved after a short pause (not on every key). */
  const [muteDrafts, setMuteDrafts] = useState<Record<string, string>>({});
  const muteTimers = useRef<Record<string, ReturnType<typeof setTimeout>>>({});

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const [prefs, status] = await Promise.all([
        getNotificationPreferences(),
        getNotificationChannelStatus(),
      ]);
      setRows(prefs);
      setChannels(status);
    } catch (err) {
      setLoadError(err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const patchRow = useCallback(
    async (row: UserPreferenceRow, changes: Partial<UserPreferenceRow>) => {
      if (!row.is_user_configurable) return;
      const next = { ...row, ...changes };
      setRows((prev) =>
        prev.map((item) => (item.category_code === row.category_code ? next : item)),
      );
      try {
        const payload: {
          category_code: string;
          in_app_enabled?: boolean;
          os_enabled?: boolean;
          email_enabled?: boolean;
          digest_mode?: string;
          muted_until?: string | null;
        } = { category_code: row.category_code };
        if (changes.in_app_enabled !== undefined) payload.in_app_enabled = changes.in_app_enabled;
        if (changes.os_enabled !== undefined) payload.os_enabled = changes.os_enabled;
        if (changes.email_enabled !== undefined) payload.email_enabled = changes.email_enabled;
        if (changes.digest_mode !== undefined) payload.digest_mode = changes.digest_mode;
        if (changes.muted_until !== undefined) payload.muted_until = changes.muted_until;

        await updateNotificationPreference(payload);
      } catch {
        // The global IPC toast reports the refusal; reload to show the stored values again.
        await load();
      }
    },
    [load],
  );

  useEffect(() => {
    const timers = muteTimers.current;
    return () => {
      for (const handle of Object.values(timers)) clearTimeout(handle);
    };
  }, []);

  const typeMuteUntil = useCallback(
    (row: UserPreferenceRow, value: string) => {
      setMuteDrafts((prev) => ({ ...prev, [row.category_code]: value }));
      const timers = muteTimers.current;
      if (timers[row.category_code]) clearTimeout(timers[row.category_code]);
      timers[row.category_code] = setTimeout(() => {
        delete timers[row.category_code];
        // A time that cannot be read in this row must not lift the pause that is stored. Nothing is
        // taken from the person typing: the field says why once they leave it.
        const unread = `[data-mute-row="${row.category_code}"] input[data-bad-time]:not(:disabled)`;
        if (document.querySelector(unread)) return;
        setMuteDrafts((prev) => {
          const next = { ...prev };
          delete next[row.category_code];
          return next;
        });
        void patchRow(row, { muted_until: value ? new Date(value).toISOString() : "" });
      }, MUTE_SAVE_DELAY_MS);
    },
    [patchRow],
  );

  const emailAvailable = channels?.email.available === true;
  const emailReason = channels?.email.reason ?? null;
  const emailUnavailableText =
    channels == null || emailAvailable
      ? null
      : emailReason != null && EMAIL_REASONS.includes(emailReason)
        ? t(`preferences.emailUnavailable.${emailReason}`)
        : t("preferences.emailUnavailable.unknown", { message: emailReason ?? "" });

  const columns = useMemo<ColumnDef<UserPreferenceRow>[]>(
    () => [
      {
        id: "category",
        header: t("preferences.col.category"),
        enableSorting: false,
        meta: { className: COL_CATEGORY },
        cell: ({ row }) => {
          const r = row.original;
          const label = categoryLabel(r.category_code, t);
          return (
            <div className="flex min-w-0 items-center gap-f8">
              <span className="truncate" title={label}>
                {label}
              </span>
              {!r.is_user_configurable && (
                <span className="shrink-0" title={t("preferences.systemManaged")}>
                  <Lock className="size-f13" aria-hidden />
                  <span className="sr-only">{t("preferences.systemManaged")}</span>
                </span>
              )}
            </div>
          );
        },
      },
      {
        id: "in_app",
        header: t("preferences.col.inApp"),
        enableSorting: false,
        meta: { className: COL_IN_APP },
        cell: ({ row }) => {
          const r = row.original;
          return (
            <Switch
              checked={r.in_app_enabled}
              disabled={!r.is_user_configurable}
              aria-label={`${t("preferences.col.inApp")} ${categoryLabel(r.category_code, t)}`}
              onCheckedChange={(v) => void patchRow(r, { in_app_enabled: v })}
            />
          );
        },
      },
      {
        id: "os",
        header: t("preferences.col.os"),
        enableSorting: false,
        meta: { className: COL_OS },
        cell: ({ row }) => {
          const r = row.original;
          return (
            <Switch
              checked={r.os_enabled}
              disabled={!r.is_user_configurable || !r.in_app_enabled}
              aria-label={`${t("preferences.col.os")} ${categoryLabel(r.category_code, t)}`}
              onCheckedChange={(v) => void patchRow(r, { os_enabled: v })}
            />
          );
        },
      },
      {
        id: "email",
        header: t("preferences.col.email"),
        enableSorting: false,
        meta: { className: COL_EMAIL },
        cell: ({ row }) => {
          const r = row.original;
          return (
            <Switch
              checked={r.email_enabled}
              disabled={!r.is_user_configurable || !emailAvailable || !r.in_app_enabled}
              aria-label={`${t("preferences.col.email")} ${categoryLabel(r.category_code, t)}`}
              title={emailUnavailableText ?? undefined}
              onCheckedChange={(v) => void patchRow(r, { email_enabled: v })}
            />
          );
        },
      },
      {
        id: "digest",
        header: t("preferences.col.digest"),
        enableSorting: false,
        meta: { className: COL_DIGEST },
        cell: ({ row }) => {
          const r = row.original;
          return (
            <Select
              value={r.digest_mode}
              disabled={
                !r.is_user_configurable || !r.in_app_enabled || r.category_code === DIGEST_CATEGORY
              }
              onValueChange={(v) => void patchRow(r, { digest_mode: v })}
            >
              <SelectTrigger
                className="w-36 px-f8"
                aria-label={`${t("preferences.col.digest")} ${categoryLabel(r.category_code, t)}`}
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="instant">{t("preferences.digest.instant")}</SelectItem>
                <SelectItem value="daily_digest">{t("preferences.digest.daily_digest")}</SelectItem>
                <SelectItem value="off">{t("preferences.digest.off")}</SelectItem>
              </SelectContent>
            </Select>
          );
        },
      },
      {
        id: "mute_until",
        header: t("preferences.col.muteUntil"),
        enableSorting: false,
        meta: { className: COL_MUTE },
        cell: ({ row }) => {
          const r = row.original;
          return (
            <div data-mute-row={r.category_code}>
              <DateTimeField
                className="w-[7.75rem] max-[1399px]:flex-col min-[1400px]:w-[13.75rem]"
                disabled={!r.is_user_configurable}
                aria-label={`${t("preferences.col.muteUntil")} ${categoryLabel(r.category_code, t)}`}
                value={muteDrafts[r.category_code] ?? toDatetimeLocalValue(r.muted_until)}
                onChange={(v) => typeMuteUntil(r, v)}
              />
            </div>
          );
        },
      },
    ],
    [t, emailAvailable, emailUnavailableText, muteDrafts, patchRow, typeMuteUntil],
  );

  const shown = permits
    ? rows
    : rows.filter((r) => r.module_code !== "ptw" && !PERMIT_CATEGORIES.includes(r.category_code));

  if (loading && rows.length === 0) {
    return <LoadingState label={t("preferences.loading")} />;
  }

  if (loadError != null) {
    return (
      <ErrorState
        error={loadError}
        title={t("preferences.loadError")}
        onRetry={() => void load()}
      />
    );
  }

  return (
    <SettingsPanel
      title={t("preferences.title")}
      actions={
        <Badge variant="outline">{t("preferences.categories", { count: shown.length })}</Badge>
      }
    >
      {emailUnavailableText && (
        <div role="status" className="text-xs text-text-muted">
          {emailUnavailableText}
        </div>
      )}
      <div className="text-xs text-text-muted">{t("preferences.receiveHelp")}</div>
      {/* The long explanation stays one click away: the table comes first (L5-28). */}
      <details className="text-xs text-text-muted">
        <summary className="cursor-pointer select-none">
          {t("preferences.digestHelpToggle")}
        </summary>
        <p className="mt-f5">{t("preferences.digestHelp")}</p>
      </details>

      {groupByModule(shown).map(([moduleCode, groupRows], groupIndex) => {
        const configurable = groupRows.filter((r) => r.is_user_configurable);
        const allOn = configurable.every((r) => r.in_app_enabled);
        return (
          <div key={moduleCode} className="space-y-f8">
            <div className="flex items-center justify-between gap-f8">
              <h4 className={mfEntityForm.sectionTitle}>
                {t(`module.${moduleCode}`)}{" "}
                <span className="font-normal text-text-muted">({groupRows.length})</span>
              </h4>
              {configurable.length > 0 ? (
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => {
                    for (const r of configurable) {
                      if (r.in_app_enabled === allOn) {
                        void patchRow(r, { in_app_enabled: !allOn });
                      }
                    }
                  }}
                >
                  {allOn ? t("preferences.groupAllOff") : t("preferences.groupAllOn")}
                </Button>
              ) : null}
            </div>
            <DataTable
              columns={columns}
              // Only the first group shows the column titles; the others keep them for screen readers.
              {...(groupIndex > 0 ? { className: "[&_thead]:sr-only" } : {})}
              data={groupRows}
              pageSize={Math.max(groupRows.length, 10)}
              resizableColumns={false}
              storageKey={`notification-preferences-${moduleCode}`}
            />
          </div>
        );
      })}
    </SettingsPanel>
  );
}

/** The module order of the menu; a module not listed comes last, in its code order. */
const MODULE_ORDER = [
  "di",
  "ot",
  "pm",
  "ins",
  "plan",
  "inv",
  "ptw",
  "per",
  "fin",
  "sync",
  "system",
];

function groupByModule<T extends { module_code: string }>(rows: T[]): [string, T[]][] {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const list = groups.get(row.module_code) ?? [];
    list.push(row);
    groups.set(row.module_code, list);
  }
  const rank = (code: string) => {
    const i = MODULE_ORDER.indexOf(code);
    return i === -1 ? MODULE_ORDER.length : i;
  };
  return [...groups.entries()].sort(([a], [b]) => rank(a) - rank(b) || a.localeCompare(b));
}

function toDatetimeLocalValue(value: string | null): string {
  if (!value) return "";
  const dt = new Date(value);
  if (Number.isNaN(dt.getTime())) return "";
  const yyyy = dt.getFullYear();
  const mm = String(dt.getMonth() + 1).padStart(2, "0");
  const dd = String(dt.getDate()).padStart(2, "0");
  const hh = String(dt.getHours()).padStart(2, "0");
  const mi = String(dt.getMinutes()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}T${hh}:${mi}`;
}
