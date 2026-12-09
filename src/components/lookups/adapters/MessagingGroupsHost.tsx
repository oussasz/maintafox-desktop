/**
 * Données de référence host of the messaging groups (Messagerie → Groupes, live table).
 * Needs the right to manage messaging (`msg.manage`, the right of the commands themselves).
 */
import { Plus } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { SmartFilterBar } from "@/components/filters/SmartFilterBar";
import { messagingErrorText } from "@/components/messaging/messaging-format";
import { Button } from "@/components/ui/button";
import { ErrorState, LoadingState } from "@/components/ui/data-state";
import { EmptyState } from "@/components/ui/empty-state";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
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

  async function toggle(g: MessagingGroup) {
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
  }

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
        <Table className="table-fixed">
          <TableHeader>
            <TableRow>
              <TableHead className="w-[24%]">{t("groups.name")}</TableHead>
              <TableHead>{t("groups.description")}</TableHead>
              <TableHead className="w-24 text-right">{t("groups.people")}</TableHead>
              <TableHead className="w-32">{t("groups.status")}</TableHead>
              <TableHead className="w-[210px]" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {shown.map((g) => (
              <TableRow key={g.id} data-testid="group-row">
                <TableCell className="truncate font-medium" title={g.name}>
                  {g.name}
                </TableCell>
                <TableCell className="truncate text-text-secondary" title={g.description}>
                  {g.description}
                </TableCell>
                <TableCell className="text-right font-mono">{g.people_count}</TableCell>
                <TableCell>
                  <span className={g.is_active ? "text-sm" : "text-sm text-text-muted"}>
                    {g.is_active ? t("groups.active") : t("groups.inactive")}
                  </span>
                </TableCell>
                <TableCell className="whitespace-nowrap text-right">
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      setEditing(g);
                      setDialogOpen(true);
                    }}
                  >
                    {t("groups.edit")}
                  </Button>
                  <Button type="button" size="sm" variant="ghost" onClick={() => void toggle(g)}>
                    {g.is_active ? t("groups.deactivate") : t("groups.reactivate")}
                  </Button>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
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
