import type { ColumnDef } from "@tanstack/react-table";
import { Download, History } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { SavedReportNotice, useReportFileSave } from "@/components/analytics/report-file-save";
import {
  reportFormatLabel,
  reportTemplateTitle,
} from "@/components/analytics/report-template-label";
import { DataTable } from "@/components/data/DataTable";
import { Button } from "@/components/ui/button";
import { ErrorState, LoadingState } from "@/components/ui/data-state";
import { EmptyState } from "@/components/ui/empty-state";
import { HelpHint } from "@/components/ui/help-hint";
import { PanelHeader } from "@/components/ui/panel-header";
import { StatusChip } from "@/components/ui/status-chip";
import { mfCard } from "@/design-system/tokens";
import { REPORT_RUN_STATUS_TONE, toneOf } from "@/design-system/tone";
import { useFormatters } from "@/hooks/use-formatters";
import { usePermissions } from "@/hooks/use-permissions";
import { cn } from "@/lib/utils";
import {
  downloadReportRunArtifact,
  listMyReportRuns,
  listReportTemplates,
} from "@/services/reports-service";
import type { ReportRun, ReportTemplate } from "@shared/ipc-types";
import { P } from "@shared/rbac/permissions.generated";

/** Most recent runs shown; the backend returns them newest first. */
const RUN_LIMIT = 50;

export function AnalyticsHistoryPage() {
  const { t } = useTranslation("reports");
  const { formatDateTime } = useFormatters();
  const { can } = usePermissions();
  const canExport = can(P.REP_EXPORT);
  const { save, savedPath, clearSaved } = useReportFileSave();

  const [templates, setTemplates] = useState<ReportTemplate[]>([]);
  const [runs, setRuns] = useState<ReportRun[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [downloadingRunId, setDownloadingRunId] = useState<number | null>(null);

  const templateById = useMemo(() => new Map(templates.map((x) => [x.id, x])), [templates]);

  const load = useCallback(() => {
    setLoading(true);
    setLoadError(null);
    Promise.all([listReportTemplates(), listMyReportRuns(RUN_LIMIT)])
      .then(([tpl, r]) => {
        setTemplates(tpl);
        setRuns(r);
      })
      .catch((e: unknown) => setLoadError(e))
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const onDownload = async (run: ReportRun) => {
    if (!canExport || !run.has_downloadable_artifact) return;
    setDownloadingRunId(run.id);
    clearSaved();
    try {
      await save(() => downloadReportRunArtifact(run.id));
    } finally {
      setDownloadingRunId(null);
    }
  };

  const templateName = (id: number) => {
    const tpl = templateById.get(id);
    return tpl ? reportTemplateTitle(t, tpl) : t("runs.unknownTemplate");
  };

  // The cells read the latest handler and the download in progress from this ref, so the column
  // definitions only change with the language and the right to export.
  const live = useRef({ onDownload, downloadingRunId, templateName });
  live.current = { onDownload, downloadingRunId, templateName };

  const columns = useMemo<ColumnDef<ReportRun>[]>(
    () => [
      {
        id: "report",
        header: t("runs.report"),
        enableSorting: false,
        meta: { grow: true, growMinClass: "min-w-[10rem]" },
        cell: ({ row: { original: r } }) => {
          const name = live.current.templateName(r.template_id);
          return (
            <span
              className="line-clamp-2 whitespace-normal break-words text-text-primary"
              title={name}
            >
              {name}
            </span>
          );
        },
      },
      {
        id: "origin",
        header: t("runs.origin"),
        enableSorting: false,
        cell: ({ row: { original: r } }) => (
          <span className="text-text-muted">
            {r.schedule_id != null ? t("runs.originScheduled") : t("runs.originManual")}
          </span>
        ),
      },
      {
        id: "status",
        header: t("runs.status"),
        enableSorting: false,
        cell: ({ row: { original: r } }) => {
          const saved = r.status === "success" && r.has_downloadable_artifact;
          // "Kept in the local archive" in the chip's tooltip; a failure's technical details
          // behind the "?" beside it.
          return (
            <span className="inline-flex items-center gap-f5">
              <StatusChip
                label={t(`runs.statusValues.${r.status}`, {
                  defaultValue: t("runs.statusValues.unknown"),
                })}
                tone={toneOf(REPORT_RUN_STATUS_TONE, r.status)}
                flow="report"
                code={r.status}
                {...(saved ? { title: t("runs.saved") } : {})}
              />
              {saved ? <span className="sr-only">{t("runs.saved")}</span> : null}
              {r.error_message ? (
                <HelpHint label={t("runs.technicalDetails")}>
                  <p className="whitespace-pre-wrap break-words">{r.error_message}</p>
                </HelpHint>
              ) : null}
            </span>
          );
        },
      },
      {
        id: "format",
        header: t("runs.format"),
        enableSorting: false,
        cell: ({ row: { original: r } }) => reportFormatLabel(t, r.export_format),
      },
      {
        id: "started",
        header: t("runs.started"),
        enableSorting: false,
        cell: ({ row: { original: r } }) => (
          <span className="tabular-nums">{formatDateTime(r.started_at)}</span>
        ),
      },
      {
        id: "download",
        header: () => <span className="sr-only">{t("runs.download")}</span>,
        enableSorting: false,
        enableResizing: false,
        meta: { className: "text-end" },
        cell: ({ row: { original: r } }) => {
          const downloadable = canExport && r.has_downloadable_artifact && r.status === "success";
          const { downloadingRunId: busy, onDownload: download } = live.current;
          return downloadable ? (
            <Button
              type="button"
              variant="outline"
              size="compact"
              disabled={busy !== null}
              onClick={() => void download(r)}
            >
              <Download aria-hidden />
              {busy === r.id ? t("runs.downloading") : t("runs.download")}
            </Button>
          ) : (
            // No file for this run: a dash keeps the column aligned.
            <span className="text-text-muted">
              <span aria-hidden>—</span>
              <span className="sr-only">{t("runs.noDownload")}</span>
            </span>
          );
        },
      },
    ],
    [t, formatDateTime, canExport],
  );

  return (
    <section className={cn(mfCard.panel, "space-y-f13")} aria-labelledby="analytics-runs-title">
      {/* Which runs are listed (the most recent ones) behind the title's "?". */}
      <PanelHeader
        level={3}
        titleId="analytics-runs-title"
        title={t("runs.title")}
        actions={
          <HelpHint label={t("runs.title")} align="end">
            <p>{t("runs.subtitle", { count: RUN_LIMIT })}</p>
          </HelpHint>
        }
      />
      {savedPath ? <SavedReportNotice path={savedPath} onDismiss={clearSaved} /> : null}

      {loading && runs.length === 0 ? (
        <LoadingState label={t("runs.loading")} />
      ) : loadError ? (
        <ErrorState error={loadError} title={t("runs.loadError")} onRetry={load} />
      ) : runs.length === 0 ? (
        <EmptyState
          icon={<History className="size-f34" aria-hidden />}
          title={t("runs.empty")}
          description={t("runs.emptyHint")}
        />
      ) : (
        <DataTable
          columns={columns}
          data={runs}
          density="compact"
          paginated={false}
          scrollLabel={t("runs.title")}
          storageKey="analytics-report-runs"
        />
      )}
    </section>
  );
}
