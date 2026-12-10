/**
 * Données de référence host of the messaging groups (Messagerie → Groupes, live table).
 * Needs the right to manage messaging (`msg.manage`, the right of the commands themselves).
 */
import type { ColumnDef } from "@tanstack/react-table";
import { MoreHorizontal, Plus } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { DataTable } from "@/components/data/DataTable";
import { SmartFilterBar } from "@/components/filters/SmartFilterBar";
import { messagingErrorText } from "@/components/messaging/messaging-format";
import { Button } from "@/components/ui/button";
import { ErrorState, LoadingState } from "@/components/ui/data-state";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { EmptyState } from "@/components/ui/empty-state";
import { StatusChip } from "@/components/ui/status-chip";
import { usePermissions } from "@/hooks/use-permissions";
import {
  type MessagingGroup,
  listMessagingGroups,
  setMessagingGroupActive,
} from "@/services/messaging-service";
import { pushAppToast } from "@/store/app-toast-store";
import { P } from "@shared/rbac/permissions.generated";

import { MessagingGroupDialog } from "./MessagingGroupDialog";

export function MessagingGroupsHost() {
  const { t } = useTranslation("messaging");
  const { can, isLoading } = usePermissions();
  const canManage = can(P.MSG_MANAGE);
  const [groups, setGroups] = useState<MessagingGroup[] | null>(null);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [loading, setLoading] = useState(false);
  const [search, setSearch] = useState("");
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState<MessagingGroup | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      setGroups(await listMessagingGroups());
    } catch (e) {
      setLoadError(e);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (canManage) void load();
  }, [canManage, load]);

  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (groups ?? []).filter(
      (g) => !q || `${g.name} ${g.description}`.toLowerCase().includes(q),
    );
  }, [groups, search]);

  const toggle = useCallback(
    async (g: MessagingGroup) => {
      try {
        await setMessagingGroupActive(g.id, g.row_version, !g.is_active);
        pushAppToast({
          title: g.is_active ? t("groups.deactivated") : t("groups.reactivated"),
          variant: "success",
        });
        await load();
      } catch (e) {
        pushAppToast({
          title: t("groups.actionFailed"),
          description: messagingErrorText(e),
          variant: "destructive",
        });
        await load();
      }
    },
    [load, t],
  );

  const openEdit = useCallback((g: MessagingGroup) => {
    setEditing(g);
    setDialogOpen(true);
  }, []);

  // Compact list table: every column keeps its content width, the description takes the rest.
  const columns = useMemo<ColumnDef<MessagingGroup>[]>(
    () => [
      {
        accessorKey: "name",
        header: t("groups.name"),
        meta: { frozen: true },
        cell: ({ row }) => (
          <span className="whitespace-nowrap font-medium">{row.original.name}</span>
        ),
      },
      {
        accessorKey: "description",
        header: t("groups.description"),
        meta: { grow: true, growMinClass: "min-w-[8rem]" },
        cell: ({ row }) => (
          <span className="block truncate text-text-secondary" title={row.original.description}>
            {row.original.description}
          </span>
        ),
      },
      {
        accessorKey: "people_count",
        header: () => <span className="block text-end">{t("groups.people")}</span>,
        cell: ({ row }) => (
          <span className="block text-end font-mono tabular-nums">{row.original.people_count}</span>
        ),
      },
      {
        accessorKey: "is_active",
        header: t("groups.status"),
        cell: ({ row }) => (
          <StatusChip
            label={row.original.is_active ? t("groups.active") : t("groups.inactive")}
            kind="plain"
            muted={!row.original.is_active}
          />
        ),
      },
      {
        id: "actions",
        header: () => <span className="sr-only">{t("groups.actions")}</span>,
        enableSorting: false,
        cell: ({ row }) => (
          <span className="flex justify-end">
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="iconCompact"
                  aria-label={t("groups.actionsFor", { name: row.original.name })}
                  onClick={(e) => e.stopPropagation()}
                >
                  <MoreHorizontal aria-hidden />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" onClick={(e) => e.stopPropagation()}>
                <DropdownMenuItem onSelect={() => openEdit(row.original)}>
                  {t("groups.edit")}
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => void toggle(row.original)}>
                  {row.original.is_active ? t("groups.deactivate") : t("groups.reactivate")}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </span>
        ),
      },
    ],
    [t, toggle, openEdit],
  );

  if (isLoading) return <LoadingState />;
  if (!canManage) {
    return (
      <div className="p-4">
        <EmptyState title={t("groups.noRight")} />
      </div>
    );
  }

  return (
    <section className="flex h-full min-h-0 flex-col gap-f13 overflow-y-auto p-f21">
      <div className="flex flex-wrap items-center justify-between gap-f8">
        <h2 className="text-sm font-semibold text-text-primary">{t("groups.title")}</h2>
        <Button
          type="button"
          size="sm"
          onClick={() => {
            setEditing(null);
            setDialogOpen(true);
          }}
        >
          <Plus aria-hidden />
          {t("groups.new")}
        </Button>
      </div>
      <p className="max-w-3xl text-xs text-text-muted" style={{ textWrap: "pretty" }}>
        {t("groups.intro")}
      </p>
      <SmartFilterBar
        className="px-0"
        searchPlaceholder={t("groups.search")}
        searchValue={search}
        onSearchChange={setSearch}
        filters={[]}
        resultCount={groups ? shown.length : null}
        onReset={() => setSearch("")}
      />
      {loadError != null ? (
        <ErrorState error={loadError} onRetry={() => void load()} retrying={loading} />
      ) : groups == null ? (
        <LoadingState />
      ) : shown.length === 0 ? (
        <EmptyState title={search.trim() ? t("groups.emptySearch") : t("groups.empty")} />
      ) : (
        <DataTable
          columns={columns}
          data={shown}
          density="compact"
          storageKey="lookups.messaging-groups"
          onRowClick={openEdit}
          emptyMessage={t("groups.empty")}
        />
      )}
      <MessagingGroupDialog
        open={dialogOpen}
        group={editing}
        onOpenChange={setDialogOpen}
        onSaved={() => void load()}
      />
    </section>
  );
}
