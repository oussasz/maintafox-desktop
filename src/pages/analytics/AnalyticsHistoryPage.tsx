import { Download, History } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { SavedReportNotice, useReportFileSave } from "@/components/analytics/report-file-save";
import {
  reportFormatLabel,
  reportTemplateTitle,
} from "@/components/analytics/report-template-label";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ErrorState, LoadingState } from "@/components/ui/data-state";
import { EmptyState } from "@/components/ui/empty-state";
import { HelpHint } from "@/components/ui/help-hint";
import { StatusChip } from "@/components/ui/status-chip";
import { mfTable } from "@/design-system/tokens";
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

  return (
    <Card>
      <CardHeader className="pb-2">
        {/* Which runs are listed (the most recent ones) behind the title's "?". */}
        <div className="flex min-h-f21 items-center gap-f5">
          <CardTitle className="text-base">{t("runs.title")}</CardTitle>
          <HelpHint label={t("runs.title")}>
            <p>{t("runs.subtitle", { count: RUN_LIMIT })}</p>
          </HelpHint>
        </div>
      </CardHeader>
      <CardContent className="space-y-3">
        {savedPath ? <SavedReportNotice path={savedPath} onDismiss={clearSaved} /> : null}

        {loading && runs.length === 0 ? (
          <LoadingState label={t("runs.loading")} />
        ) : loadError ? (
          <ErrorState error={loadError} title={t("runs.loadError")} onRetry={load} />
        ) : runs.length === 0 ? (
          <EmptyState
            icon={<History className="h-6 w-6" aria-hidden />}
            title={t("runs.empty")}
            description={t("runs.emptyHint")}
          />
        ) : (
          <div className="overflow-x-auto rounded-tile border border-surface-border">
            {/* One line per run, every row 34 px high: the report name takes the free width and
                is cut with its full name in the tooltip; the other columns fit their content. */}
            <table className="w-full border-collapse text-left text-sm">
              <thead>
                <tr className={cn("border-b border-surface-border", mfTable.header)}>
                  <th className="w-full px-f8 py-2">{t("runs.report")}</th>
                  <th className="w-px whitespace-nowrap px-f8 py-2">{t("runs.origin")}</th>
                  <th className="w-px whitespace-nowrap px-f8 py-2">{t("runs.status")}</th>
                  <th className="w-px whitespace-nowrap px-f8 py-2">{t("runs.format")}</th>
                  <th className="w-px whitespace-nowrap px-f8 py-2">{t("runs.started")}</th>
                  <th className="w-px px-f8 py-2">
                    <span className="sr-only">{t("runs.download")}</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {runs.map((r) => {
                  const downloadable =
                    canExport && r.has_downloadable_artifact && r.status === "success";
                  const name = templateName(r.template_id);
                  const saved = r.status === "success" && r.has_downloadable_artifact;
                  return (
                    <tr
                      key={r.id}
                      className={cn(
                        "border-b border-surface-border/60 align-middle",
                        mfTable.rowHover,
                      )}
                    >
                      <td className="max-w-0 px-f8 py-f8 text-text-primary">
                        <span className="block truncate" title={name}>
                          {name}
                        </span>
                      </td>
                      <td className="whitespace-nowrap px-f8 py-f8 text-text-muted">
                        {r.schedule_id != null ? t("runs.originScheduled") : t("runs.originManual")}
                      </td>
                      <td className="whitespace-nowrap px-f8 py-f8">
                        {/* "Kept in the local archive" in the chip's tooltip; a failure's
                            technical details behind the "?" beside it. */}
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
                      </td>
                      <td className="whitespace-nowrap px-f8 py-f8">
                        {reportFormatLabel(t, r.export_format)}
                      </td>
                      <td className="whitespace-nowrap px-f8 py-f8 tabular-nums">
                        {formatDateTime(r.started_at)}
                      </td>
                      <td className="px-f8 py-f8">
                        <div className="flex h-f34 items-center justify-end">
                          {downloadable ? (
                            <Button
                              type="button"
                              variant="outline"
                              disabled={downloadingRunId !== null}
                              onClick={() => void onDownload(r)}
                            >
                              <Download className="mr-1.5" aria-hidden />
                              {downloadingRunId === r.id
                                ? t("runs.downloading")
                                : t("runs.download")}
                            </Button>
                          ) : (
                            // No file for this run: a dash keeps the column aligned.
                            <span className="text-text-muted">
                              <span aria-hidden>—</span>
                              <span className="sr-only">{t("runs.noDownload")}</span>
                            </span>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
