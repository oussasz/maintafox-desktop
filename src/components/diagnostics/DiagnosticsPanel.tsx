import { AlertTriangle, CheckCircle2, RefreshCw, ShieldCheck } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { KpiTile } from "@/components/metrics/KpiTile";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { ErrorState, LoadingState } from "@/components/ui/data-state";
import { SettingsPanel } from "@/components/ui/settings-panel";
import { mfEntityForm, mfLayout } from "@/design-system/tokens";
import { mfTone } from "@/design-system/tone";
import { useIntegrityCheck } from "@/hooks/use-integrity-check";
import { cn } from "@/lib/utils";

/** Issue codes of the integrity check that have a translation (`shell:diagnostics.issue.*`). */
const ISSUE_CODES = new Set([
  "INSUFFICIENT_VALUES",
  "MISSING_DOMAIN",
  "MISSING_TABLE",
  "SEED_NOT_APPLIED",
]);

/**
 * Integrity diagnostics body — embeddable in Settings (no page shell).
 * A failed check is shown with its cause and a retry; the repair rewrites the reference seed
 * data and asks for confirmation first.
 */
export function DiagnosticsPanel() {
  const { t } = useTranslation("shell");
  const { report, status, error, check, repair } = useIntegrityCheck();
  const [confirmRepair, setConfirmRepair] = useState(false);

  useEffect(() => {
    void check();
  }, [check]);

  const busy = status === "checking" || status === "repairing";
  const tone = report?.is_healthy ? "success" : "warning";

  return (
    <SettingsPanel title={t("diagnostics.title")} description={t("diagnostics.subtitle")}>
      {busy ? (
        <LoadingState
          label={status === "checking" ? t("diagnostics.checking") : t("diagnostics.repairing")}
        />
      ) : null}

      {status === "error" ? (
        <ErrorState
          error={error}
          title={t("diagnostics.errorTitle")}
          onRetry={() => void check()}
          retrying={busy}
        />
      ) : null}

      {report && status === "done" ? (
        <>
          <div
            role="status"
            className={cn(
              "flex items-center gap-f8 rounded-tile border px-f13 py-f8",
              mfTone[tone].panel,
            )}
          >
            {report.is_healthy ? (
              <CheckCircle2 className={cn("size-f21", mfTone[tone].text)} aria-hidden />
            ) : (
              <AlertTriangle className={cn("size-f21", mfTone[tone].text)} aria-hidden />
            )}
            <span className={cn("text-sm font-medium", mfTone[tone].text)}>
              {report.is_healthy ? t("diagnostics.healthy") : t("diagnostics.unhealthy")}
            </span>
          </div>

          <div className={mfLayout.tileRow}>
            <KpiTile
              label={t("diagnostics.seedVersion")}
              value={report.seed_schema_version != null ? String(report.seed_schema_version) : "—"}
            />
            <KpiTile label={t("diagnostics.domainCount")} value={String(report.domain_count)} />
            <KpiTile label={t("diagnostics.valueCount")} value={String(report.value_count)} />
          </div>

          {report.issues.length > 0 ? (
            <div className="space-y-f8">
              <h4 className={mfEntityForm.sectionTitle}>
                {t("diagnostics.issuesTitle", { count: report.issues.length })}
              </h4>
              <ul className="space-y-f8">
                {report.issues.map((issue, i) => (
                  <li
                    key={`${issue.code}-${issue.subject}-${i}`}
                    className="flex items-start gap-f8 rounded-tile border border-surface-border bg-surface-2 p-f13"
                  >
                    <AlertTriangle
                      className={cn("mt-f3 size-f13 shrink-0", mfTone.warning.text)}
                      aria-hidden
                    />
                    <div className="min-w-0">
                      <p className="text-sm text-text-primary">
                        {ISSUE_CODES.has(issue.code)
                          ? t(`diagnostics.issue.${issue.code}` as never)
                          : t("diagnostics.issue.other")}
                        {issue.is_auto_repairable ? (
                          <span className={cn("ms-f8 text-xs", mfTone.success.text)}>
                            {t("diagnostics.autoRepairable")}
                          </span>
                        ) : null}
                      </p>
                      <details className="mt-f3 text-xs text-text-muted">
                        <summary className="cursor-pointer select-none">
                          {t("diagnostics.technicalDetails")}
                        </summary>
                        <p className="mt-f5 break-words">
                          {issue.subject} — {issue.description}
                        </p>
                      </details>
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          <div className="flex flex-wrap items-center gap-f8">
            <Button variant="outline" onClick={() => void check()} disabled={busy}>
              <RefreshCw aria-hidden />
              {t("diagnostics.recheck")}
            </Button>
            {report.is_recoverable && !report.is_healthy ? (
              <Button onClick={() => setConfirmRepair(true)} disabled={busy}>
                <ShieldCheck aria-hidden />
                {t("diagnostics.repairBtn")}
              </Button>
            ) : null}
          </div>
        </>
      ) : null}

      <ConfirmDialog
        open={confirmRepair}
        onOpenChange={setConfirmRepair}
        title={t("diagnostics.repairConfirmTitle")}
        description={t("diagnostics.repairConfirmBody")}
        confirmLabel={t("diagnostics.repairBtn")}
        onConfirm={() => repair()}
      />
    </SettingsPanel>
  );
}
