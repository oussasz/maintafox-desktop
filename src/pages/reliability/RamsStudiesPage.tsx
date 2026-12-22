/**
 * Reliability (RAMS) — "Études": the reliability studies, one row each, like every list of the
 * app (header with count and "Nouvelle étude", search and filters, table). A row opens the study
 * record, on the tab of its method.
 */
import type { ColumnDef } from "@tanstack/react-table";
import { Archive, ArchiveRestore, FolderOpen, Pencil, Plus } from "lucide-react";
import { type MouseEvent, useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate, useSearchParams } from "react-router-dom";

import { DataTable } from "@/components/data/DataTable";
import { SmartFilterBar } from "@/components/filters/SmartFilterBar";
import type { SmartFilterDef } from "@/components/filters/smart-filter-types";
import { RefreshButton } from "@/components/layout/ModuleHeaderControls";
import { ModulePageShell } from "@/components/layout/ModulePageShell";
import {
  RAMS_METHODS,
  RAMS_PATH,
  isRamsMethod,
  newStudyHref,
} from "@/components/reliability/rams-nav";
import { StudyNameDialog } from "@/components/reliability/study/StudyNameDialog";
import { useRamsRight } from "@/components/reliability/study/rams-ui";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { ErrorState } from "@/components/ui/data-state";
import { StatusChip } from "@/components/ui/status-chip";
import { mfLayout } from "@/design-system/tokens";
import { useFormatters } from "@/hooks/use-formatters";
import { methodStep } from "@/pages/reliability/RamsStudyPage";
import {
  type ReliabilityStudy,
  listReliabilityStudies,
  updateReliabilityStudy,
} from "@/services/reliability-study-service";
import { P } from "@shared/rbac/permissions.generated";

type StatusFilter = "active" | "archived";

/** A study opens on the tab of its method; an older study (no method) on its data. */
export function studyHref(s: ReliabilityStudy): string {
  return RAMS_PATH.study(s.id, methodStep(s.method) ?? undefined);
}

export function RamsStudiesPage() {
  const { t } = useTranslation("reliability");
  const { formatDate } = useFormatters();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const { can, reasonFor } = useRamsRight();
  const canAnalyze = can(P.RAM_ANALYZE);
  const [all, setAll] = useState<ReliabilityStudy[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);
  const [searchInput, setSearchInput] = useState("");
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState<StatusFilter | null>(null);
  // A method handed over in the address (former method screens, other modules) preselects it.
  const [method, setMethod] = useState<string | null>(() => {
    const m = params.get("method");
    return isRamsMethod(m) ? m : null;
  });
  const [renameTarget, setRenameTarget] = useState<ReliabilityStudy | null>(null);
  const [archiveTarget, setArchiveTarget] = useState<ReliabilityStudy | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setAll(await listReliabilityStudies(true));
    } catch (e) {
      setError(e);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const effectiveStatus: StatusFilter = status ?? "active";
  const shown = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase();
    return (all ?? [])
      .filter((s) => (effectiveStatus === "archived") === (s.status === "archived"))
      .filter((s) => method == null || s.method === method)
      .filter(
        (s) =>
          needle === "" ||
          [
            s.title,
            s.failure_mode_label ?? "",
            s.failure_mode_code ?? "",
            ...s.assets.map((a) => a.asset_code),
          ].some((v) => v.toLocaleLowerCase().includes(needle)),
      )
      .sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  }, [all, query, effectiveStatus, method]);

  const setArchived = useCallback(
    async (s: ReliabilityStudy, archived: boolean) => {
      await updateReliabilityStudy({
        id: s.id,
        expected_row_version: s.row_version,
        status: archived ? "archived" : "active",
      });
      await load();
    },
    [load],
  );

  const filters: SmartFilterDef[] = [
    {
      id: "method",
      kind: "select",
      label: t("rams.studiesPage.method"),
      options: RAMS_METHODS.map((m) => ({ value: m.key, label: t(`rams.methodShort.${m.key}`) })),
      value: method,
      onChange: (v) => setMethod(isRamsMethod(v) ? v : null),
    },
    {
      id: "status",
      kind: "select",
      label: t("rams.studiesPage.status"),
      options: [
        { value: "active", label: t("rams.studiesPage.statusActive") },
        { value: "archived", label: t("rams.studiesPage.statusArchived") },
      ],
      value: status,
      onChange: (v) => setStatus(v === "active" || v === "archived" ? v : null),
    },
  ];

  const columns: ColumnDef<ReliabilityStudy>[] = useMemo(
    () => [
      {
        accessorKey: "title",
        header: t("rams.studiesPage.colTitle"),
        meta: { grow: true, growMinClass: "min-w-[12rem]" },
        cell: ({ row }) => (
          <span className="flex items-center gap-2">
            <span
              className="line-clamp-2 min-w-0 whitespace-normal break-words font-medium"
              title={row.original.title}
            >
              {row.original.title}
            </span>
            {row.original.status === "archived" ? (
              <StatusChip kind="plain" muted label={t("rams.study.archived")} />
            ) : null}
          </span>
        ),
      },
      {
        id: "method",
        accessorFn: (s) => s.method ?? "",
        header: t("rams.studiesPage.method"),
        cell: ({ row }) =>
          isRamsMethod(row.original.method) ? (
            <StatusChip tone="info" label={t(`rams.methodShort.${row.original.method}`)} />
          ) : (
            <span className="text-xs text-text-muted">{t("rams.studiesPage.noMethod")}</span>
          ),
      },
      {
        id: "assets",
        accessorFn: (s) => s.assets.map((a) => a.asset_code).join(", "),
        header: t("rams.studiesPage.colAssets"),
        cell: ({ row }) => (
          <span
            className="block max-w-[9rem] truncate font-mono text-xs"
            title={row.original.assets.map((a) => a.asset_code).join(", ")}
          >
            {row.original.assets.map((a) => a.asset_code).join(", ")}
          </span>
        ),
      },
      {
        id: "class",
        accessorFn: (s) => [...new Set(s.assets.map((a) => a.class_name ?? ""))].join(", "),
        header: t("rams.fleet.colClass"),
        cell: ({ getValue }) => (
          <span
            className="line-clamp-2 min-w-[6rem] max-w-[12rem] whitespace-normal break-words text-text-secondary"
            title={String(getValue() || "")}
          >
            {String(getValue() || "—")}
          </span>
        ),
      },
      {
        id: "period",
        accessorFn: (s) => s.period_start,
        header: t("rams.studiesPage.colPeriod"),
        cell: ({ row }) =>
          `${formatDate(row.original.period_start)} – ${formatDate(row.original.period_end)}`,
      },
      {
        accessorKey: "decision_count",
        header: t("rams.studiesPage.colDecisions"),
        cell: ({ row }) => <span className="font-mono">{row.original.decision_count}</span>,
      },
      {
        accessorKey: "updated_at",
        header: t("rams.studiesPage.colUpdated"),
        cell: ({ row }) => formatDate(row.original.updated_at),
      },
      {
        id: "actions",
        header: () => <span className="sr-only">{t("rams.badActors.colAction")}</span>,
        enableSorting: false,
        cell: ({ row }) => {
          const s = row.original;
          // The row opens the study; these buttons must not.
          const stop = (e: MouseEvent) => e.stopPropagation();
          return (
            <div className="flex justify-end gap-1">
              {s.status === "archived" ? (
                <Button
                  variant="ghost"
                  disabled={!canAnalyze}
                  title={reasonFor(P.RAM_ANALYZE)}
                  onClick={(e) => {
                    stop(e);
                    void setArchived(s, false).catch(() => undefined);
                  }}
                >
                  <ArchiveRestore aria-hidden />
                  {t("rams.studiesPage.restore")}
                </Button>
              ) : (
                <>
                  <Button
                    size="icon"
                    variant="ghost"
                    disabled={!canAnalyze}
                    title={reasonFor(P.RAM_ANALYZE) ?? t("rams.studies.rename")}
                    aria-label={t("rams.studies.renameNamed", { title: s.title })}
                    onClick={(e) => {
                      stop(e);
                      setRenameTarget(s);
                    }}
                  >
                    <Pencil aria-hidden />
                  </Button>
                  <Button
                    size="icon"
                    variant="ghost"
                    disabled={!canAnalyze}
                    title={reasonFor(P.RAM_ANALYZE) ?? t("rams.studies.archive")}
                    aria-label={t("rams.studies.archiveNamed", { title: s.title })}
                    onClick={(e) => {
                      stop(e);
                      setArchiveTarget(s);
                    }}
                  >
                    <Archive aria-hidden />
                  </Button>
                </>
              )}
            </div>
          );
        },
      },
    ],
    [t, formatDate, canAnalyze, reasonFor, setArchived],
  );

  return (
    <ModulePageShell
      icon={FolderOpen}
      title={t("rams.nav.studies")}
      count={all == null ? null : shown.length}
      actions={
        <>
          <Button
            className={mfLayout.primaryAction}
            disabled={!canAnalyze}
            title={reasonFor(P.RAM_ANALYZE)}
            onClick={() => navigate(newStudyHref(isRamsMethod(method) ? { method } : {}))}
          >
            <Plus aria-hidden />
            {t("rams.home.newStudy")}
          </Button>
          <RefreshButton onRefresh={() => void load()} loading={loading} />
        </>
      }
      filterBar={
        <SmartFilterBar
          searchPlaceholder={t("rams.studies.searchPlaceholder")}
          searchValue={searchInput}
          onSearchInputChange={setSearchInput}
          onSearchChange={setQuery}
          filters={filters}
          resultCount={all == null ? null : shown.length}
          onReset={() => {
            setSearchInput("");
            setQuery("");
            setStatus(null);
            setMethod(null);
          }}
        />
      }
    >
      {error != null && all == null ? (
        <ErrorState error={error} onRetry={() => void load()} retrying={loading} />
      ) : (
        <DataTable
          columns={columns}
          data={shown}
          isLoading={all == null}
          pageSize={20}
          density="compact"
          onRowClick={(s) => navigate(studyHref(s))}
          emptyMessage={
            query.trim() !== ""
              ? t("rams.studies.noMatch", { query: query.trim() })
              : t("rams.studies.empty")
          }
        />
      )}
      <StudyNameDialog
        open={renameTarget != null}
        onOpenChange={(o) => {
          if (!o) setRenameTarget(null);
        }}
        mode="rename"
        initialName={renameTarget?.title ?? ""}
        onSubmit={async (name) => {
          if (!renameTarget) return;
          await updateReliabilityStudy({
            id: renameTarget.id,
            expected_row_version: renameTarget.row_version,
            title: name,
          });
          await load();
        }}
      />
      <ConfirmDialog
        open={archiveTarget != null}
        onOpenChange={(o) => {
          if (!o) setArchiveTarget(null);
        }}
        description={t("rams.studies.archiveConfirm", { title: archiveTarget?.title ?? "" })}
        confirmLabel={t("rams.studies.archiveAction")}
        onConfirm={async () => {
          if (archiveTarget) await setArchived(archiveTarget, true);
        }}
      />
    </ModulePageShell>
  );
}
