import { type ColumnDef } from "@tanstack/react-table";
import { RefreshCw, ShieldX } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { DataTable } from "@/components/data/DataTable";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { StatusChip } from "@/components/ui/status-chip";
import { usePermissions } from "@/hooks/use-permissions";
import { useStepUp } from "@/hooks/use-step-up";
import { i18n } from "@/i18n";
import { roleLabel } from "@/lib/role-labels";
import { listActiveSessions, revokeSession } from "@/services/rbac-service";
import { pushAppToast } from "@/store/app-toast-store";
import { formatDateTime as formatLocalDateTime } from "@/utils/formatters";
import type { SessionSummary } from "@shared/ipc-types";
import { P } from "@shared/rbac/permissions.generated";

const AUTO_REFRESH_MS = 30_000;

function TrustBadge({ status, t }: { status: string; t: (k: string, d: string) => string }) {
  if (status === "trusted") {
    return (
      <StatusChip
        className="font-normal"
        tone="success"
        label={t("sessions.badges.trusted", "Trusted")}
      />
    );
  }
  if (status === "revoked") {
    return (
      <StatusChip
        className="font-normal"
        tone="danger"
        label={t("sessions.badges.revoked", "Revoked")}
      />
    );
  }
  return (
    <StatusChip
      className="font-normal"
      tone="neutral"
      label={t("sessions.badges.unknown", "Unknown")}
    />
  );
}

export function SessionVisibilityPanel() {
  const { t } = useTranslation("admin");
  const { can } = usePermissions();
  // The global toast host shows them (a local useToast list was never rendered here).
  const toast = pushAppToast;
  const { withStepUp, StepUpDialogElement } = useStepUp();

  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [revokeTarget, setRevokeTarget] = useState<SessionSummary | null>(null);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const fetchSessions = useCallback(async () => {
    try {
      const data = await listActiveSessions();
      setSessions(data);
    } catch {
      toast({
        title: t("sessions.errors.loadFailed", "Failed to load sessions"),
        variant: "destructive",
      });
    } finally {
      setLoading(false);
    }
  }, [t, toast]);

  // Initial load + auto-refresh
  useEffect(() => {
    void fetchSessions();
    timerRef.current = setInterval(() => void fetchSessions(), AUTO_REFRESH_MS);
    return () => {
      if (timerRef.current) clearInterval(timerRef.current);
    };
  }, [fetchSessions]);

  const handleRevoke = useCallback(
    async (session: SessionSummary) => {
      try {
        await withStepUp(() => revokeSession(session.session_id));
        toast({
          title: t("sessions.revoked", "Session revoked"),
          variant: "success",
        });
        setRevokeTarget(null);
        void fetchSessions();
      } catch {
        toast({
          title: t("sessions.errors.revokeFailed", "Failed to revoke session"),
          variant: "destructive",
        });
      }
    },
    [fetchSessions, t, toast, withStepUp],
  );

  const columns: ColumnDef<SessionSummary>[] = useMemo(
    () => [
      {
        accessorKey: "username",
        header: t("sessions.columns.username", "User"),
        cell: ({ row }) => (
          <div className="flex items-center gap-2">
            <span className="font-medium">{row.original.username}</span>
            {row.original.is_current_session && (
              <StatusChip
                className="font-normal"
                tone="info"
                label={t("sessions.badges.currentSession", "Current session")}
              />
            )}
          </div>
        ),
      },
      {
        accessorKey: "device_name",
        header: t("sessions.columns.deviceName", "Device"),
        cell: ({ row }) => row.original.device_name ?? "—",
      },
      {
        id: "trust",
        header: t("sessions.columns.trustStatus", "Trust"),
        cell: ({ row }) => <TrustBadge status={row.original.device_trust_status} t={t} />,
      },
      {
        accessorKey: "session_started_at",
        header: t("sessions.columns.sessionStart", "Started"),
        cell: ({ row }) => {
          return formatLocalDateTime(row.original.session_started_at, i18n.language);
        },
      },
      {
        accessorKey: "last_activity_at",
        header: t("sessions.columns.lastActivity", "Last Activity"),
        cell: ({ row }) => {
          const v = row.original.last_activity_at;
          if (!v) return "—";
          return formatLocalDateTime(v, i18n.language);
        },
      },
      {
        id: "roles",
        header: t("sessions.columns.roles", "Roles"),
        cell: ({ row }) => (
          <div className="flex gap-1">
            {row.original.current_role_names.map((r) => (
              <StatusChip
                key={r}
                className="font-normal"
                tone="neutral"
                label={roleLabel(t, r)}
                title={roleLabel(t, r)}
              />
            ))}
          </div>
        ),
      },
      {
        id: "actions",
        header: "",
        cell: ({ row }) => {
          if (row.original.is_current_session || !can(P.ADM_USERS))
            return <span className="block h-f34" />;
          return (
            <Button
              variant="ghost"
              size="icon"
              className="text-destructive hover:text-destructive"
              aria-label={t("sessions.revoke", "Revoke")}
              title={t("sessions.revoke", "Revoke")}
              onClick={(e) => {
                e.stopPropagation();
                setRevokeTarget(row.original);
              }}
            >
              <ShieldX aria-hidden />
            </Button>
          );
        },
      },
    ],
    [t, can],
  );

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-lg font-semibold text-text-primary">
            {t("sessions.title", "Active Sessions")}
          </h2>
          <p className="text-xs text-text-muted">
            {t("sessions.autoRefresh", "Auto-refresh every 30s")}
          </p>
        </div>
        <Button variant="outline" size="sm" onClick={() => void fetchSessions()}>
          <RefreshCw className="mr-1.5" />
          {t("sessions.refresh")}
        </Button>
      </div>

      {/* Table */}
      <DataTable<SessionSummary, unknown>
        columns={columns}
        data={sessions}
        density="compact"
        isLoading={loading}
        skeletonRows={5}
        pageSize={20}
      />

      {/* Revoke confirmation dialog */}
      <Dialog open={!!revokeTarget} onOpenChange={(v) => !v && setRevokeTarget(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("sessions.revokeConfirm", "Revoke this session?")}</DialogTitle>
            <DialogDescription>
              {t("sessions.revokeConfirmDesc", "The user will be disconnected immediately.")}
            </DialogDescription>
          </DialogHeader>
          <p className="text-sm text-text-secondary">
            {revokeTarget?.username} — {revokeTarget?.device_name ?? "—"}
          </p>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRevokeTarget(null)}>
              {t("common.cancel", "Cancel")}
            </Button>
            <Button
              variant="destructive"
              onClick={() => revokeTarget && void handleRevoke(revokeTarget)}
            >
              {t("sessions.revoke", "Revoke")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {StepUpDialogElement}
    </div>
  );
}
