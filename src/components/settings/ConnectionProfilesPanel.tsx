import type { ColumnDef } from "@tanstack/react-table";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { DataTable } from "@/components/data/DataTable";
import { ErrorState, LoadingState } from "@/components/ui/data-state";
import { EmptyState } from "@/components/ui/empty-state";
import { SettingsPanel } from "@/components/ui/settings-panel";
import { useFormatters } from "@/hooks/use-formatters";
import {
  listConnectionProfiles,
  type ConnectionProfile,
} from "@/services/connection-profiles-service";

interface ConnectionProfilesPanelProps {
  onToast: (msg: {
    title: string;
    description?: string;
    variant?: "default" | "destructive" | "success";
  }) => void;
}

/**
 * Connection profiles of this site. A failed load is an error with retry in place of the list —
 * it used to read "no profiles" under a toast. `onToast` is kept for the page's API.
 */
export function ConnectionProfilesPanel(_props: ConnectionProfilesPanelProps) {
  const { t } = useTranslation("settings");
  const { formatDateTime } = useFormatters();
  const [profiles, setProfiles] = useState<ConnectionProfile[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);

  const columns = useMemo<ColumnDef<ConnectionProfile>[]>(() => {
    const formatProfileStatus = (status: string) => {
      const key = `integrations.status.${status}` as "integrations.status.active";
      const translated = t(key);
      return translated === key ? status : translated;
    };
    return [
      {
        accessorKey: "profile_name",
        header: t("integrations.colName"),
        cell: ({ row }) => <span className="font-medium">{row.original.profile_name}</span>,
      },
      { accessorKey: "integration_type", header: t("integrations.colType") },
      {
        id: "status",
        header: t("integrations.colStatus"),
        cell: ({ row }) => formatProfileStatus(row.original.status),
      },
      {
        id: "last_tested_at",
        header: t("integrations.colLastTest"),
        cell: ({ row }) => (
          <span className="text-text-muted">
            {row.original.last_tested_at ? formatDateTime(row.original.last_tested_at) : "—"}
          </span>
        ),
      },
    ];
  }, [t, formatDateTime]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setLoadError(null);
    listConnectionProfiles()
      .then((rows) => {
        if (!cancelled) setProfiles(rows);
      })
      .catch((err: unknown) => {
        if (!cancelled) setLoadError(err);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [attempt]);

  return (
    <SettingsPanel
      title={t("integrations.profilesTitle")}
      description={t("integrations.profilesDescription")}
    >
      {loading ? (
        <LoadingState label={t("page.loading")} className="py-f13" />
      ) : loadError != null ? (
        <ErrorState error={loadError} title={t("integrations.profilesLoadError")} onRetry={retry} />
      ) : profiles.length === 0 ? (
        <EmptyState title={t("integrations.profilesEmpty")} />
      ) : (
        <DataTable
          columns={columns}
          data={profiles}
          pageSize={10}
          storageKey="settings-connection-profiles"
        />
      )}
    </SettingsPanel>
  );
}
