/**
 * Reliability (RAMS) — "Mes études": the saved studies, searched by name, equipment or failure
 * mode, with open, rename, archive and restore.
 */
import { Archive, ArchiveRestore, FolderOpen, Pencil, Plus } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";

import { SmartFilterBar } from "@/components/filters/SmartFilterBar";
import type { SmartFilterDef } from "@/components/filters/smart-filter-types";
import { ModulePageShell } from "@/components/layout/ModulePageShell";
import {
  RAMS_PATH,
  RamsPageHeader,
  isRamsMethod,
  newStudyHref,
} from "@/components/reliability/rams-nav";
import { StudyNameDialog } from "@/components/reliability/study/StudyNameDialog";
import { useRamsRight } from "@/components/reliability/study/rams-ui";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { ErrorState, LoadingState } from "@/components/ui/data-state";
import { EmptyState } from "@/components/ui/empty-state";
import { StatusChip } from "@/components/ui/status-chip";
import { mfLayout } from "@/design-system/tokens";
import { useFormatters } from "@/hooks/use-formatters";
import {
  type ReliabilityStudy,
  listReliabilityStudies,
  updateReliabilityStudy,
} from "@/services/reliability-study-service";
import { P } from "@shared/rbac/permissions.generated";

type StatusFilter = "active" | "archived";

/** A study opens in the sub-module of its method; an older study (no method) on its own page. */
function studyHref(s: ReliabilityStudy): string {
  return isRamsMethod(s.method) ? RAMS_PATH.module(s.method, s.id) : RAMS_PATH.study(s.id);
}

export function RamsStudiesPage() {
  const { t } = useTranslation("reliability");
  const { formatDate } = useFormatters();
  const navigate = useNavigate();
  const { can, reasonFor } = useRamsRight();
  const canAnalyze = can(P.RAM_ANALYZE);
  const [all, setAll] = useState<ReliabilityStudy[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);
  const [searchInput, setSearchInput] = useState("");
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState<StatusFilter | null>(null);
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
  }, [all, query, effectiveStatus]);

  const filters: SmartFilterDef[] = [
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

  const setArchived = async (s: ReliabilityStudy, archived: boolean) => {
    await updateReliabilityStudy({
      id: s.id,
      expected_row_version: s.row_version,
      status: archived ? "archived" : "active",
    });
    await load();
  };

  return (
    <ModulePageShell
      headerLeft={
        <RamsPageHeader
          title={t("rams.home.studies.title")}
          backTo={RAMS_PATH.home}
          backLabel={t("rams.module.backLabel")}
        />
      }
      actions={
        <Button
          className={mfLayout.primaryAction}
          disabled={!canAnalyze}
          title={reasonFor(P.RAM_ANALYZE)}
          onClick={() => navigate(newStudyHref())}
        >
          <Plus className="h-4 w-4" aria-hidden />
          {t("rams.home.newStudy")}
        </Button>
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
          }}
        />
      }
    >
      {error != null && all == null ? (
        <ErrorState error={error} onRetry={() => void load()} retrying={loading} />
      ) : all == null ? (
        <LoadingState />
      ) : shown.length === 0 ? (
        <EmptyState
          title={
            query.trim() !== ""
              ? t("rams.studies.noMatch", { query: query.trim() })
              : t("rams.studies.empty")
          }
          description={t("rams.studiesPage.emptyHint")}
        />
      ) : (
        <ul className="grid gap-2">
          {shown.map((s) => (
            <li
              key={s.id}
              className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-surface-border bg-surface-1 px-4 py-3"
            >
              <button
                type="button"
                className="min-w-0 flex-1 text-start focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                onClick={() => navigate(studyHref(s))}
              >
                <p className="flex items-center gap-2 truncate text-sm font-semibold text-text-primary">
                  {s.title}
                  {s.status === "archived" ? (
                    <StatusChip tone="neutral" label={t("rams.study.archived")} />
                  ) : null}
                </p>
                <p className="text-xs text-text-muted">
                  {t("rams.studies.meta", {
                    assets: s.assets.map((a) => a.asset_code).join(", "),
                    from: formatDate(s.period_start),
                    to: formatDate(s.period_end),
                    updated: formatDate(s.updated_at),
                    decisions: s.decision_count,
                  })}
                </p>
              </button>
              <div className="flex gap-2">
                <Button variant="outline" className="h-10" onClick={() => navigate(studyHref(s))}>
                  <FolderOpen className="h-4 w-4" aria-hidden />
                  {t("rams.studies.open")}
                </Button>
                {s.status === "archived" ? (
                  <Button
                    variant="ghost"
                    className="h-10"
                    disabled={!canAnalyze}
                    title={reasonFor(P.RAM_ANALYZE)}
                    onClick={() => void setArchived(s, false).catch(() => undefined)}
                  >
                    <ArchiveRestore className="h-4 w-4" aria-hidden />
                    {t("rams.studiesPage.restore")}
                  </Button>
                ) : (
                  <>
                    <Button
                      variant="ghost"
                      className="h-10"
                      disabled={!canAnalyze}
                      title={reasonFor(P.RAM_ANALYZE)}
                      onClick={() => setRenameTarget(s)}
                      aria-label={t("rams.studies.renameNamed", { title: s.title })}
                    >
                      <Pencil className="h-4 w-4" aria-hidden />
                      {t("rams.studies.rename")}
                    </Button>
                    <Button
                      variant="ghost"
                      className="h-10"
                      disabled={!canAnalyze}
                      title={reasonFor(P.RAM_ANALYZE)}
                      onClick={() => setArchiveTarget(s)}
                      aria-label={t("rams.studies.archiveNamed", { title: s.title })}
                    >
                      <Archive className="h-4 w-4" aria-hidden />
                      {t("rams.studies.archive")}
                    </Button>
                  </>
                )}
              </div>
            </li>
          ))}
        </ul>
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
