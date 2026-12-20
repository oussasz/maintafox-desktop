import type { ColumnDef } from "@tanstack/react-table";
import { Lock } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import {
  archiveClassHint,
  archiveClassLabel,
  archiveModuleLabel,
  purgeModeLabel,
} from "@/components/archive/archive-labels";
import { DataTable } from "@/components/data/DataTable";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { ErrorState, LoadingState } from "@/components/ui/data-state";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { PanelHeader } from "@/components/ui/panel-header";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { StickyActionBar } from "@/components/ui/sticky-action-bar";
import { Switch } from "@/components/ui/switch";
import { UnsavedChangesGuard } from "@/components/ui/unsaved-changes-guard";
import { mfCard } from "@/design-system/tokens";
import { usePermissions } from "@/hooks/use-permissions";
import { useStepUp } from "@/hooks/use-step-up";
import { cn } from "@/lib/utils";
import {
  type RetentionPolicy,
  type UpdateRetentionInput,
  listRetentionPolicies,
  updateRetentionPolicy,
} from "@/services/archive-service";
import { P } from "@shared/rbac/permissions.generated";

/** Purge modes accepted by `update_retention_policy`. */
const PURGE_MODES = ["manual_approval", "scheduled", "never"] as const;

/** What the user changed on one rule, not saved yet. */
interface Draft {
  years: string;
  purge_mode: string;
  allow_restore: boolean;
  allow_purge: boolean;
}

type Changes = Omit<UpdateRetentionInput, "policy_id">;

function draftOf(r: RetentionPolicy): Draft {
  return {
    years: String(r.retention_years),
    purge_mode: r.purge_mode,
    allow_restore: r.allow_restore,
    allow_purge: r.allow_purge,
  };
}

/** The changes of one rule, as the update command takes them; `null` when the years are invalid. */
function changesOf(r: RetentionPolicy, d: Draft): Changes | null {
  if (!/^\d+$/.test(d.years.trim())) return null;
  const years = Number.parseInt(d.years, 10);
  const changes: Changes = {};
  if (years !== r.retention_years) changes.retention_years = years;
  if (d.purge_mode !== r.purge_mode) changes.purge_mode = d.purge_mode;
  if (d.allow_restore !== r.allow_restore) changes.allow_restore = d.allow_restore;
  if (d.allow_purge !== r.allow_purge) changes.allow_purge = d.allow_purge;
  return changes;
}

export function RetentionPolicyPanel() {
  const { t } = useTranslation("archive");
  const { can, isLoading: permissionsLoading } = usePermissions();
  const canEdit = can(P.ADM_SETTINGS);
  const { withStepUp, StepUpDialogElement } = useStepUp();

  const [rows, setRows] = useState<RetentionPolicy[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [drafts, setDrafts] = useState<Record<number, Draft>>({});
  const [saving, setSaving] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);

  /** Reloads the rules; `keep` holds edits not saved yet, shown again over the stored values. */
  const load = useCallback(async (keep: Record<number, Draft> = {}) => {
    setLoading(true);
    setLoadError(null);
    try {
      const data = await listRetentionPolicies();
      setRows(data);
      setDrafts(Object.fromEntries(data.map((r) => [r.id, keep[r.id] ?? draftOf(r)])));
    } catch (err) {
      setLoadError(err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const nameOf = useCallback(
    (r: RetentionPolicy) =>
      `${archiveModuleLabel(t, r.module_code)} — ${archiveClassLabel(t, r.archive_class)}`,
    [t],
  );

  /** Rules with a change, and the rules whose years cannot be read. */
  const { pending, invalid } = useMemo(() => {
    const pending: { row: RetentionPolicy; changes: Changes }[] = [];
    const invalid: number[] = [];
    for (const row of rows) {
      const draft = drafts[row.id];
      if (!draft) continue;
      const changes = changesOf(row, draft);
      if (changes === null) invalid.push(row.id);
      else if (Object.keys(changes).length > 0) pending.push({ row, changes });
    }
    return { pending, invalid };
  }, [rows, drafts]);
  const dirty = pending.length > 0 || invalid.length > 0;

  /** Changes that lose data or the way back, listed in the confirmation (L7-20). */
  const warnings = useMemo(() => {
    const out: string[] = [];
    for (const { row, changes } of pending) {
      const name = nameOf(row);
      if (changes.retention_years !== undefined && changes.retention_years < row.retention_years) {
        out.push(
          t("retention.warn.shorter", {
            name,
            from: row.retention_years,
            to: changes.retention_years,
          }),
        );
      }
      if (changes.allow_restore === false) out.push(t("retention.warn.noRestore", { name }));
      if (changes.allow_purge === true) out.push(t("retention.warn.purge", { name }));
      if (changes.purge_mode === "scheduled") out.push(t("retention.warn.scheduled", { name }));
    }
    return out;
  }, [pending, nameOf, t]);

  const patch = useCallback(
    (id: number, change: Partial<Draft>) =>
      setDrafts((prev) => {
        const current = prev[id];
        if (!current) return prev;
        const next = { ...current, ...change };
        // "Jamais supprimé" cannot allow a deletion.
        if (next.purge_mode === "never") next.allow_purge = false;
        return { ...prev, [id]: next };
      }),
    [],
  );

  const save = async () => {
    if (!canEdit || pending.length === 0 || invalid.length > 0) return;
    setSaving(true);
    const saved = new Set<number>();
    try {
      await withStepUp(async () => {
        for (const { row, changes } of pending) {
          await updateRetentionPolicy({ policy_id: row.id, ...changes });
          saved.add(row.id);
        }
      });
    } catch {
      // The global toast reports a refusal (e.g. shorter retention for operational history).
    } finally {
      setSaving(false);
      setConfirmOpen(false);
      // The rules saved show their stored values; a rule refused or not reached keeps its edit.
      const keep: Record<number, Draft> = {};
      for (const { row } of pending) {
        const draft = drafts[row.id];
        if (!saved.has(row.id) && draft) keep[row.id] = draft;
      }
      await load(keep);
    }
  };

  const askSave = () => {
    if (warnings.length > 0) setConfirmOpen(true);
    else void save();
  };

  const busy = !canEdit || saving;

  const columns = useMemo<ColumnDef<RetentionPolicy>[]>(
    () => [
      {
        id: "module",
        enableSorting: false,
        meta: { className: "px-f8" },
        header: t("retention.col.module"),
        cell: ({ row }) => archiveModuleLabel(t, row.original.module_code),
      },
      {
        id: "class",
        enableSorting: false,
        meta: { className: "px-f8" },
        header: t("retention.col.class"),
        cell: ({ row }) => {
          const hint = archiveClassHint(t, row.original.archive_class);
          return (
            <div className="min-w-[9rem] whitespace-normal">
              <span className="font-medium">
                {archiveClassLabel(t, row.original.archive_class)}
              </span>
              {hint ? <p className="mt-f3 text-xs text-text-muted">{hint}</p> : null}
            </div>
          );
        },
      },
      {
        id: "years",
        enableSorting: false,
        meta: { className: "px-f8" },
        header: t("retention.col.years"),
        cell: ({ row }) => {
          const r = row.original;
          const draft = drafts[r.id] ?? draftOf(r);
          const yearsInvalid = invalid.includes(r.id);
          return (
            <div>
              <Input
                type="number"
                min={0}
                className="w-24"
                aria-label={t("retention.yearsAria", { name: nameOf(r) })}
                aria-invalid={yearsInvalid || undefined}
                disabled={busy}
                value={draft.years}
                onChange={(e) => patch(r.id, { years: e.target.value })}
              />
              {yearsInvalid ? (
                <p className="mt-f5 text-xs text-status-danger">{t("retention.yearsInvalid")}</p>
              ) : r.archive_class === "operational_history" ? (
                <p className="mt-f5 text-xs text-text-muted">{t("retention.noShortening")}</p>
              ) : null}
            </div>
          );
        },
      },
      {
        id: "purgeMode",
        enableSorting: false,
        meta: { className: "px-f8" },
        header: t("retention.col.purgeMode"),
        cell: ({ row }) => {
          const r = row.original;
          const draft = drafts[r.id] ?? draftOf(r);
          return (
            <Select
              value={draft.purge_mode}
              disabled={busy}
              onValueChange={(value) => patch(r.id, { purge_mode: value })}
            >
              <SelectTrigger className="w-56" aria-label={t("retention.col.purgeMode")}>
                <SelectValue>{purgeModeLabel(t, draft.purge_mode)}</SelectValue>
              </SelectTrigger>
              <SelectContent>
                {PURGE_MODES.map((m) => (
                  <SelectItem key={m} value={m}>
                    {purgeModeLabel(t, m)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          );
        },
      },
      {
        id: "allowRestore",
        enableSorting: false,
        meta: { className: "px-f8" },
        header: () => <span className="whitespace-nowrap">{t("retention.col.allowRestore")}</span>,
        cell: ({ row }) => {
          const r = row.original;
          const draft = drafts[r.id] ?? draftOf(r);
          return (
            <Switch
              checked={draft.allow_restore}
              disabled={busy}
              aria-label={t("retention.allowRestoreAria", { name: nameOf(r) })}
              onCheckedChange={(checked) => patch(r.id, { allow_restore: checked })}
            />
          );
        },
      },
      {
        id: "allowPurge",
        enableSorting: false,
        meta: { className: "px-f8" },
        header: () => <span className="whitespace-nowrap">{t("retention.col.allowPurge")}</span>,
        cell: ({ row }) => {
          const r = row.original;
          const draft = drafts[r.id] ?? draftOf(r);
          const purgeLocked = draft.purge_mode === "never";
          return (
            <div>
              <Switch
                checked={draft.allow_purge}
                disabled={busy || purgeLocked}
                aria-label={t("retention.allowPurgeAria", { name: nameOf(r) })}
                onCheckedChange={(checked) => patch(r.id, { allow_purge: checked })}
              />
              {purgeLocked ? (
                <p className="mt-f5 text-xs text-text-muted">{t("retention.purgeLocked")}</p>
              ) : null}
            </div>
          );
        },
      },
    ],
    [busy, drafts, invalid, nameOf, patch, t],
  );

  if (loading && rows.length === 0) return <LoadingState label={t("retention.loading")} />;
  if (loadError) {
    return (
      <ErrorState error={loadError} title={t("retention.loadError")} onRetry={() => void load()} />
    );
  }

  return (
    <div className={cn(mfCard.panel, "space-y-f13")}>
      {StepUpDialogElement}
      <UnsavedChangesGuard
        when={dirty}
        title={t("retention.unsaved.title")}
        description={t("retention.unsaved.description")}
        confirmLabel={t("retention.unsaved.confirm")}
      />
      <PanelHeader title={t("retention.title")} description={t("retention.subtitle")} />
      {!permissionsLoading && !canEdit ? (
        <div className="flex items-center gap-f8 text-xs text-text-muted">
          <Lock className="size-f13" aria-hidden />
          {t("retention.readOnly")}
        </div>
      ) : null}

      {rows.length === 0 ? (
        <EmptyState title={t("retention.empty")} />
      ) : (
        <DataTable
          columns={columns}
          data={rows}
          paginated={false}
          unboundedHeight
          storageKey="archive-retention-policies"
        />
      )}

      {canEdit && rows.length > 0 ? (
        <StickyActionBar
          hint={
            dirty ? t("retention.pending", { count: pending.length + invalid.length }) : undefined
          }
        >
          <div className="flex justify-end gap-f8">
            <Button
              variant="outline"
              disabled={!dirty || saving}
              onClick={() => setDrafts(Object.fromEntries(rows.map((r) => [r.id, draftOf(r)])))}
            >
              {t("retention.cancel")}
            </Button>
            <Button
              disabled={pending.length === 0 || invalid.length > 0 || saving}
              onClick={askSave}
            >
              {t("retention.save")}
            </Button>
          </div>
        </StickyActionBar>
      ) : null}

      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        title={t("retention.warn.title")}
        description={t("retention.warn.description")}
        confirmLabel={t("retention.warn.confirm")}
        destructive
        confirmDisabled={saving}
        onConfirm={save}
      >
        <ul className="list-disc space-y-f5 pl-f21 text-sm">
          {warnings.map((w) => (
            <li key={w}>{w}</li>
          ))}
        </ul>
      </ConfirmDialog>
    </div>
  );
}
