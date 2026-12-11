/**
 * ReferenceAliasPanel.tsx
 *
 * Sub-panel within ReferenceValueEditor — displays and manages aliases for
 * a selected reference value. Supports inline CRUD with preferred-per-locale
 * radio behavior and alias type enforcement.
 *
 * Phase 2 – Sub-phase 03 – File 03 – Sprint S4 (GAP REF-06).
 */

import type { ColumnDef } from "@tanstack/react-table";
import { Check, Pencil, Plus, Star, Trash2, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { DataTable } from "@/components/data/DataTable";
import {
  REF_TABLE_ACTIONS_GROUP_CLASS,
  refTableIconButtonClass,
} from "@/components/lookups/reference-table-ui";
import { Badge } from "@/components/ui/badge";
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
import { PanelHeader } from "@/components/ui/panel-header";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { usePermissions } from "@/hooks/use-permissions";
import {
  createReferenceAlias,
  deleteReferenceAlias,
  listReferenceAliases,
  updateReferenceAlias,
} from "@/services/reference-service";
import { referenceErrorText } from "@/stores/reference-error-text";
import type { ReferenceAlias, ReferenceValue } from "@shared/ipc-types";
import { P } from "@shared/rbac/permissions.generated";

// ── Types ─────────────────────────────────────────────────────────────────────

const ALIAS_TYPES = ["synonym", "legacy", "import", "abbreviation"] as const;
const LOCALES = ["fr", "en"] as const;

interface NewAliasRow {
  alias_label: string;
  locale: string;
  alias_type: string;
  is_preferred: boolean;
}

interface EditAliasRow {
  alias_label: string;
  locale: string;
  alias_type: string;
  is_preferred: boolean;
}

/** One table line: the alias, or the alias being created (`alias` null), with its edit in progress. */
interface AliasLine {
  alias: ReferenceAlias | null;
  draft: EditAliasRow | null;
}

// ── Component ─────────────────────────────────────────────────────────────────

interface ReferenceAliasPanelProps {
  value: ReferenceValue;
  /** Value mutation allowed by governance + ref.manage (from parent capabilities). */
  canMutate: boolean;
  onClose: () => void;
}

export function ReferenceAliasPanel({ value, canMutate, onClose }: ReferenceAliasPanelProps) {
  const { t } = useTranslation("reference");
  const { can } = usePermissions();
  const canMutateAliases = canMutate && can(P.REF_MANAGE);

  const [aliases, setAliases] = useState<ReferenceAlias[]>([]);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editRow, setEditRow] = useState<EditAliasRow>({
    alias_label: "",
    locale: "fr",
    alias_type: "synonym",
    is_preferred: false,
  });
  const [newRow, setNewRow] = useState<NewAliasRow | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<ReferenceAlias | null>(null);

  // ── Load aliases ─────────────────────────────────────────────────────────

  const loadAliases = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const result = await listReferenceAliases(value.id);
      setAliases(result);
    } catch (err) {
      setError(referenceErrorText(err));
    } finally {
      setLoading(false);
    }
  }, [value.id]);

  useEffect(() => {
    void loadAliases();
  }, [loadAliases]);

  // ── CRUD handlers ────────────────────────────────────────────────────────

  const startAdd = () => {
    setNewRow({ alias_label: "", locale: "fr", alias_type: "synonym", is_preferred: false });
    setEditingId(null);
  };

  const cancelAdd = () => setNewRow(null);

  const commitAdd = async () => {
    if (!newRow || !newRow.alias_label.trim()) return;
    setSaving(true);
    try {
      await createReferenceAlias({
        reference_value_id: value.id,
        alias_label: newRow.alias_label.trim(),
        locale: newRow.locale,
        alias_type: newRow.alias_type,
        is_preferred: newRow.is_preferred,
      });
      setNewRow(null);
      await loadAliases();
    } catch (err) {
      setError(referenceErrorText(err));
    } finally {
      setSaving(false);
    }
  };

  const startEdit = (a: ReferenceAlias) => {
    setEditingId(a.id);
    setEditRow({
      alias_label: a.alias_label,
      locale: a.locale,
      alias_type: a.alias_type,
      is_preferred: a.is_preferred,
    });
    setNewRow(null);
  };

  const cancelEdit = () => setEditingId(null);

  const commitEdit = async (aliasId: number) => {
    setSaving(true);
    try {
      await updateReferenceAlias(aliasId, {
        alias_label: editRow.alias_label,
        locale: editRow.locale,
        alias_type: editRow.alias_type,
        is_preferred: editRow.is_preferred,
      });
      setEditingId(null);
      await loadAliases();
    } catch (err) {
      setError(referenceErrorText(err));
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    setSaving(true);
    try {
      await deleteReferenceAlias(deleteTarget.id);
      setDeleteTarget(null);
      await loadAliases();
    } catch (err) {
      setError(referenceErrorText(err));
    } finally {
      setSaving(false);
    }
  };

  // The cells keep their identity while a field is typed in (it keeps its focus): the edit in
  // progress travels with the row, and the handlers and the saving flag are read from this ref.
  const live = useRef({
    saving,
    canMutateAliases,
    commitAdd,
    commitEdit,
    cancelAdd,
    cancelEdit,
    startEdit,
    setDeleteTarget,
  });
  live.current = {
    saving,
    canMutateAliases,
    commitAdd,
    commitEdit,
    cancelAdd,
    cancelEdit,
    startEdit,
    setDeleteTarget,
  };

  const lines = useMemo<AliasLine[]>(
    () => [
      ...(newRow ? [{ alias: null, draft: newRow }] : []),
      ...aliases.map((alias) => ({
        alias,
        draft: editingId === alias.id ? editRow : null,
      })),
    ],
    [aliases, editRow, editingId, newRow],
  );

  const columns = useMemo<ColumnDef<AliasLine>[]>(() => {
    /** Writes the row being typed in: the new alias, or the one being edited. */
    const change = (l: AliasLine, patch: Partial<EditAliasRow>) => {
      if (!l.draft) return;
      const next = { ...l.draft, ...patch };
      if (l.alias) setEditRow(next);
      else setNewRow(next);
    };
    const commit = (l: AliasLine) =>
      l.alias ? void live.current.commitEdit(l.alias.id) : void live.current.commitAdd();
    const cancel = (l: AliasLine) =>
      l.alias ? live.current.cancelEdit() : live.current.cancelAdd();
    return [
      {
        id: "alias",
        header: t("alias.colAlias"),
        enableSorting: false,
        meta: { grow: true, growMinClass: "min-w-[10rem]" },
        cell: ({ row: { original: l } }) =>
          l.draft ? (
            <Input
              value={l.draft.alias_label}
              onChange={(e) => change(l, { alias_label: e.target.value })}
              {...(l.alias ? {} : { placeholder: t("alias.labelPlaceholder") })}
              aria-label={t("alias.colAlias")}
              className="h-f21 px-f8 text-xs"
              autoFocus
              onKeyDown={(e) => {
                if (e.key === "Enter") commit(l);
                if (e.key === "Escape") cancel(l);
              }}
            />
          ) : (
            <span title={l.alias?.alias_label}>{l.alias?.alias_label}</span>
          ),
      },
      {
        id: "locale",
        header: t("alias.colLocale"),
        enableSorting: false,
        cell: ({ row: { original: l } }) =>
          l.draft ? (
            <Select value={l.draft.locale} onValueChange={(v) => change(l, { locale: v })}>
              <SelectTrigger aria-label={t("alias.colLocale")} className="h-f21 w-16 px-f8 text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {LOCALES.map((loc) => (
                  <SelectItem key={loc} value={loc}>
                    {loc.toUpperCase()}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : (
            <span className="uppercase">{l.alias?.locale}</span>
          ),
      },
      {
        id: "type",
        header: t("alias.colType"),
        enableSorting: false,
        cell: ({ row: { original: l } }) =>
          l.draft ? (
            <Select value={l.draft.alias_type} onValueChange={(v) => change(l, { alias_type: v })}>
              <SelectTrigger aria-label={t("alias.colType")} className="h-f21 w-28 px-f8 text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {ALIAS_TYPES.map((at) => (
                  <SelectItem key={at} value={at}>
                    {at}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : (
            <Badge variant="outline">{l.alias?.alias_type}</Badge>
          ),
      },
      {
        id: "preferred",
        header: t("alias.colPreferred"),
        enableSorting: false,
        cell: ({ row: { original: l } }) =>
          l.draft ? (
            <Button
              aria-label={String(t("alias.preferred"))}
              title={String(t("alias.preferred"))}
              variant="ghost"
              size="iconCompact"
              onClick={() => change(l, { is_preferred: !l.draft?.is_preferred })}
            >
              <Star
                className={
                  l.draft.is_preferred
                    ? "fill-tone-warning-fg text-tone-warning-fg"
                    : "text-text-muted"
                }
              />
            </Button>
          ) : l.alias?.is_preferred ? (
            <Star
              aria-label={t("alias.preferred")}
              className="size-f13 fill-tone-warning-fg text-tone-warning-fg"
            />
          ) : null,
      },
      {
        id: "actions",
        header: t("alias.colActions"),
        enableSorting: false,
        enableResizing: false,
        meta: { className: "text-end" },
        cell: ({ row: { original: l } }) => {
          const alias = l.alias;
          if (l.draft) {
            return (
              <div className={REF_TABLE_ACTIONS_GROUP_CLASS}>
                <Button
                  aria-label={String(t("editor.save"))}
                  title={String(t("editor.save"))}
                  variant="ghost"
                  size="iconCompact"
                  className={refTableIconButtonClass()}
                  onClick={() => commit(l)}
                  disabled={live.current.saving || (!alias && !l.draft.alias_label.trim())}
                >
                  <Check className="text-status-success" />
                </Button>
                <Button
                  aria-label={String(t("editor.cancel"))}
                  title={String(t("editor.cancel"))}
                  variant="ghost"
                  size="iconCompact"
                  className={refTableIconButtonClass()}
                  onClick={() => cancel(l)}
                >
                  <X />
                </Button>
              </div>
            );
          }
          if (!alias || !live.current.canMutateAliases) {
            return <div className={REF_TABLE_ACTIONS_GROUP_CLASS} />;
          }
          return (
            <div className={REF_TABLE_ACTIONS_GROUP_CLASS}>
              <Button
                title={String(t("editor.edit"))}
                variant="ghost"
                size="iconCompact"
                className={refTableIconButtonClass()}
                onClick={() => live.current.startEdit(alias)}
                aria-label={t("alias.edit")}
              >
                <Pencil />
              </Button>
              <Button
                title={String(t("alias.delete"))}
                variant="ghost"
                size="iconCompact"
                className={refTableIconButtonClass()}
                onClick={() => live.current.setDeleteTarget(alias)}
                disabled={live.current.saving}
                aria-label={t("alias.delete")}
              >
                <Trash2 />
              </Button>
            </div>
          );
        },
      },
    ];
  }, [t]);

  // ── Render ───────────────────────────────────────────────────────────────

  return (
    <div className="max-h-[280px] space-y-f13 overflow-auto px-f13 py-f13">
      <PanelHeader
        level={3}
        title={t("alias.title", { code: value.code, label: value.label })}
        actions={
          <>
            {canMutateAliases && (
              <Button variant="outline" size="sm" onClick={startAdd} disabled={!!newRow || saving}>
                <Plus />
                {t("alias.add")}
              </Button>
            )}
            <Button
              aria-label={String(t("editor.cancel"))}
              title={String(t("editor.cancel"))}
              variant="ghost"
              size="icon"
              onClick={onClose}
            >
              <X aria-hidden />
            </Button>
          </>
        }
      />

      {error && (
        <p role="alert" className="text-xs text-tone-danger-fg">
          {error}
        </p>
      )}

      {loading ? (
        <LoadingState className="py-f13" />
      ) : aliases.length === 0 && !newRow ? (
        <EmptyState title={t("alias.empty")} />
      ) : (
        <DataTable
          columns={columns}
          data={lines}
          density="compact"
          paginated={false}
          scrollLabel={t("alias.title", { code: value.code, label: value.label })}
          storageKey="reference-aliases"
        />
      )}

      <Dialog
        open={deleteTarget != null}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("alias.deleteTitle")}</DialogTitle>
            <DialogDescription>
              {t("alias.deleteDescription", { label: deleteTarget?.alias_label ?? "" })}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDeleteTarget(null)} disabled={saving}>
              {t("editor.cancel")}
            </Button>
            <Button variant="destructive" onClick={() => void handleDelete()} disabled={saving}>
              {t("alias.delete")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
