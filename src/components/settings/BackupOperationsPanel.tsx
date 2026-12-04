import {
  ArchiveRestore,
  HardDriveDownload,
  History,
  Loader2,
  RotateCcw,
  Search,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { BackupDestinationCard } from "@/components/settings/BackupDestinationCard";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useFormatters } from "@/hooks/use-formatters";
import { useStepUp, isStepUpCancelled } from "@/hooks/use-step-up";
import { appErrorReason } from "@/lib/app-error";
import {
  BACKUP_ARCHIVE_EXTENSION,
  BACKUP_OPEN_FILTERS,
  factoryReset,
  listBackupRuns,
  onBackupProgress,
  restoreFromBackup,
  runManualBackup,
  validateBackupFile,
} from "@/services/backup-service";
import { toErrorMessage } from "@/utils/errors";
import type { BackupProgress, BackupRunRecord, RestoreTestResult } from "@shared/ipc-types";

interface BackupOperationsPanelProps {
  onToast: (msg: {
    title: string;
    description?: string;
    variant?: "default" | "destructive" | "success";
  }) => void;
}

/** The confirmation phrases the backend accepts (`commands::backup`), shown to the user. */
const FACTORY_RESET_PHRASES = ["EFFACER TOUTES LES DONNÉES", "ERASE ALL DATA"];

/**
 * The backup does not open with this PC's key: it may come from another PC, whose recovery key
 * opens it (`GATE_BACKUP_INTEGRITY_FAILED` is how an older database-only backup says so).
 */
function needsRecoveryKey(err: unknown): boolean {
  const message = toErrorMessage(err);
  return (
    message.includes("GATE_BACKUP_OTHER_KEY") || message.includes("GATE_BACKUP_INTEGRITY_FAILED")
  );
}

/**
 * The backup dialog: `check` only checks a backup, `restore` checks it then offers to restore it.
 * Both ask for the other PC's recovery key when the backup does not open with this PC's key.
 */
interface RestoreState {
  mode: "check" | "restore";
  path: string;
  checking: boolean;
  result: RestoreTestResult | null;
  needsKey: boolean;
  recoveryKey: string;
  error: string | null;
  restoring: boolean;
}

/** Progress of a backup, a check or a restore (from `backup://progress`). */
export function BackupProgressBar({
  progress,
  restoring = false,
}: {
  progress: BackupProgress | null;
  /** During a restore, a backup is the safety copy of the current data. */
  restoring?: boolean;
}) {
  const { t } = useTranslation("settings");
  const { formatBytes } = useFormatters();
  if (!progress) return null;
  const percent =
    progress.total_bytes > 0
      ? Math.min(100, Math.round((progress.done_bytes / progress.total_bytes) * 100))
      : null;
  const label =
    restoring && progress.operation === "backup"
      ? t("backupOps.progress.safety")
      : progress.phase === "database"
        ? t("backupOps.progress.database")
        : t(`backupOps.progress.${progress.operation}`);
  return (
    <div className="space-y-1" data-testid="backup-progress">
      <div className="flex justify-between text-xs text-text-muted">
        <span>{label}</span>
        {percent !== null ? (
          <span>
            {formatBytes(progress.done_bytes)} / {formatBytes(progress.total_bytes)} ({percent} %)
          </span>
        ) : null}
      </div>
      <div
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent ?? undefined}
        className="h-2 w-full overflow-hidden rounded bg-muted"
      >
        <div className="h-full bg-primary transition-all" style={{ width: `${percent ?? 5}%` }} />
      </div>
    </div>
  );
}

/** What a checked backup holds, in plain words. */
export function BackupSummary({ result }: { result: RestoreTestResult }) {
  const { t } = useTranslation("settings");
  const { formatBytes, formatDateTime } = useFormatters();
  const isArchive = result.format === "archive";
  return (
    <div className="space-y-1 rounded-md border border-border bg-muted/40 p-3 text-sm">
      <p className="font-medium">
        {isArchive ? t("backupOps.summary.archive") : t("backupOps.summary.databaseOnly")}
      </p>
      {result.created_at ? (
        <p>
          {t("backupOps.summary.madeOn", {
            date: formatDateTime(result.created_at),
            version: result.app_version ?? "",
          })}
        </p>
      ) : null}
      <p>{t("backupOps.summary.database", { size: formatBytes(result.database_bytes) })}</p>
      {isArchive ? (
        <p>
          {t("backupOps.summary.files", {
            count: result.file_count,
            size: formatBytes(result.files_bytes),
          })}
        </p>
      ) : (
        <p className="text-tone-warning-fg">{t("backupOps.summary.databaseOnlyNote")}</p>
      )}
      <p>
        {result.integrity_ok
          ? t("backupOps.summary.integrityOk")
          : t("backupOps.summary.integrityFailed")}
      </p>
      <p className="text-text-muted">
        {result.checksum_match
          ? t("backupOps.summary.recordedMatch")
          : result.stored_checksum
            ? t("backupOps.summary.recordedMismatch")
            : t("backupOps.summary.notRecorded")}
      </p>
      {result.warnings.length > 0 ? (
        <ul className="list-disc pl-5 text-tone-warning-fg">
          {result.warnings.map((w) => (
            <li key={w}>{w}</li>
          ))}
        </ul>
      ) : null}
      {result.skipped_files.length > 0 ? (
        <details className="text-tone-warning-fg">
          <summary className="cursor-pointer">
            {t("backupOps.summary.skipped", { count: result.skipped_files.length })}
          </summary>
          <ul className="mt-1 list-disc pl-5 text-xs">
            {result.skipped_files.map((f) => (
              <li key={f.path} className="break-all">
                {f.path}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  );
}

export function BackupOperationsPanel({ onToast }: BackupOperationsPanelProps) {
  const { t } = useTranslation("settings");
  const { formatDateTime, formatBytes } = useFormatters();
  const { withStepUp, StepUpDialogElement } = useStepUp();

  const formatRunStatus = useCallback(
    (status: string) => {
      const key = `backupOps.status.${status}` as "backupOps.status.success";
      const translated = t(key);
      return translated === key ? status : translated;
    },
    [t],
  );

  const formatTrigger = useCallback(
    (trigger: string) => {
      const key = `backupOps.trigger.${trigger}` as "backupOps.trigger.manual";
      const translated = t(key);
      return translated === key ? trigger : translated;
    },
    [t],
  );

  const [runs, setRuns] = useState<BackupRunRecord[]>([]);
  const [loadingRuns, setLoadingRuns] = useState(true);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<BackupProgress | null>(null);
  const [resetPhrase, setResetPhrase] = useState("");
  const [restore, setRestore] = useState<RestoreState | null>(null);
  /** Bumped by every check and every close: a check answering late is ignored. */
  const checkSeq = useRef(0);
  /** Bumped after a backup: the outside-copy status is read again. */
  const [backupsMade, setBackupsMade] = useState(0);

  useEffect(() => {
    let stop: (() => void) | undefined;
    let cancelled = false;
    void onBackupProgress(setProgress)
      .then((unlisten) => {
        if (cancelled) unlisten();
        else stop = unlisten;
      })
      .catch(() => {
        // Without progress events the operations still run; only the bar stays hidden.
      });
    return () => {
      cancelled = true;
      stop?.();
    };
  }, []);

  const reloadRuns = useCallback(async () => {
    setLoadingRuns(true);
    try {
      setRuns(await listBackupRuns(20));
    } catch (err) {
      onToast({
        title: t("backupOps.loadError"),
        description: appErrorReason(err),
        variant: "destructive",
      });
    } finally {
      setLoadingRuns(false);
    }
  }, [onToast, t]);

  useEffect(() => {
    void reloadRuns();
  }, [reloadRuns]);

  const handleRunBackup = useCallback(async () => {
    setBusy(true);
    setProgress(null);
    try {
      const { save } = await import("@tauri-apps/plugin-dialog");
      const target = await save({
        title: t("backupOps.chooseTarget"),
        defaultPath: `maintafox-backup-${new Date().toISOString().slice(0, 10)}.${BACKUP_ARCHIVE_EXTENSION}`,
        filters: [{ name: t("backupOps.fileType"), extensions: [BACKUP_ARCHIVE_EXTENSION] }],
      });
      if (!target || typeof target !== "string") return;
      const withExtension = target.toLowerCase().endsWith(`.${BACKUP_ARCHIVE_EXTENSION}`)
        ? target
        : `${target}.${BACKUP_ARCHIVE_EXTENSION}`;

      const result = await withStepUp(() => runManualBackup(withExtension));
      const contents = t("backupOps.runSuccessDetail", {
        count: result.file_count,
        size: formatBytes(result.file_size_bytes),
      });
      const skipped =
        result.skipped_files.length > 0
          ? ` ${t("backupOps.summary.skipped", { count: result.skipped_files.length })}`
          : "";
      onToast({
        title: t("backupOps.runSuccess"),
        description: `${contents}${skipped} ${result.output_path}`,
        variant: result.skipped_files.length > 0 ? "default" : "success",
      });
      setBackupsMade((n) => n + 1);
      void reloadRuns();
    } catch (err) {
      if (isStepUpCancelled(err)) return;
      onToast({
        title: t("backupOps.runError"),
        description: appErrorReason(err),
        variant: "destructive",
      });
    } finally {
      setBusy(false);
      setProgress(null);
    }
  }, [formatBytes, onToast, reloadRuns, t, withStepUp]);

  /** Checks the chosen backup (with the other PC's recovery key when one is typed). */
  const checkForRestore = useCallback(
    async (path: string, recoveryKey: string) => {
      const seq = ++checkSeq.current;
      const key = recoveryKey.trim();
      /** Only the latest check of this same file may fill the dialog. */
      const update = (change: (r: RestoreState) => RestoreState) =>
        setRestore((r) => (r && r.path === path && checkSeq.current === seq ? change(r) : r));
      setProgress(null);
      update((r) => ({ ...r, checking: true, error: null, result: null }));
      try {
        const result = await validateBackupFile(path, key || undefined);
        // A database-only file that does not open with this PC's key may come from another PC.
        const foreignDatabaseOnly = !result.integrity_ok && result.format === "database_only";
        update((r) => ({
          ...r,
          checking: false,
          result: result.integrity_ok ? result : null,
          needsKey: r.needsKey || foreignDatabaseOnly,
          error:
            result.integrity_ok || (foreignDatabaseOnly && !key)
              ? null
              : t("backupOps.restoreCheckFailed"),
        }));
      } catch (err) {
        const otherPc = needsRecoveryKey(err);
        update((r) => ({
          ...r,
          checking: false,
          needsKey: r.needsKey || otherPc,
          error: otherPc && !key ? null : appErrorReason(err),
        }));
      } finally {
        if (checkSeq.current === seq) setProgress(null);
      }
    },
    [t],
  );

  const closeDialog = useCallback(() => {
    checkSeq.current += 1;
    setRestore(null);
  }, []);

  /** Picks a backup file, then checks it in the dialog (`restore` also offers to restore it). */
  const handleChooseBackup = useCallback(
    async (mode: RestoreState["mode"]) => {
      try {
        const { open } = await import("@tauri-apps/plugin-dialog");
        const selected = await open({
          title: mode === "restore" ? t("backupOps.chooseRestore") : t("backupOps.chooseBackup"),
          multiple: false,
          filters: BACKUP_OPEN_FILTERS,
        });
        const path = Array.isArray(selected) ? selected[0] : selected;
        if (!path || typeof path !== "string") return;
        setRestore({
          mode,
          path,
          checking: true,
          result: null,
          needsKey: false,
          recoveryKey: "",
          error: null,
          restoring: false,
        });
        await checkForRestore(path, "");
      } catch (err) {
        onToast({
          title: mode === "restore" ? t("backupOps.restoreError") : t("backupOps.validateError"),
          description: appErrorReason(err),
          variant: "destructive",
        });
      }
    },
    [checkForRestore, onToast, t],
  );

  const handleConfirmRestore = useCallback(async () => {
    if (restore?.mode !== "restore" || !restore.result) return;
    const { path, recoveryKey } = restore;
    setRestore({ ...restore, restoring: true, error: null });
    setBusy(true);
    setProgress(null);
    try {
      // On success the application restarts; this call does not return.
      await withStepUp(() => restoreFromBackup(path, recoveryKey.trim() || undefined));
    } catch (err) {
      // The dialog stays open with the reason: the file and the key need not be chosen again.
      const reason = isStepUpCancelled(err) ? null : appErrorReason(err);
      setRestore((r) => r && { ...r, restoring: false, error: reason });
    } finally {
      setBusy(false);
      setProgress(null);
    }
  }, [restore, withStepUp]);

  const handleFactoryReset = useCallback(async () => {
    setBusy(true);
    setProgress(null);
    try {
      // On success the application restarts; this call does not return.
      await withStepUp(() => factoryReset(resetPhrase.trim()));
    } catch (err) {
      if (isStepUpCancelled(err)) return;
      onToast({
        title: t("backupOps.resetError"),
        description: appErrorReason(err),
        variant: "destructive",
      });
    } finally {
      setBusy(false);
      setProgress(null);
    }
  }, [onToast, resetPhrase, t, withStepUp]);

  const restoreBusy = restore !== null && (restore.checking || restore.restoring);

  return (
    <div className="space-y-4 rounded-lg border border-border p-4">
      <div>
        <h3 className="text-base font-semibold">{t("backupOps.title")}</h3>
        <p className="text-sm text-text-muted">{t("backupOps.description")}</p>
      </div>

      <div className="flex flex-wrap gap-2">
        <Button type="button" onClick={() => void handleRunBackup()} disabled={busy}>
          {busy ? (
            <Loader2 className="mr-2 h-4 w-4 animate-spin" />
          ) : (
            <HardDriveDownload className="mr-2 h-4 w-4" />
          )}
          {t("backupOps.run")}
        </Button>
        <Button
          type="button"
          variant="outline"
          onClick={() => void handleChooseBackup("check")}
          disabled={busy}
        >
          <Search className="mr-2 h-4 w-4" />
          {t("backupOps.validate")}
        </Button>
        <Button
          type="button"
          variant="outline"
          onClick={() => void handleChooseBackup("restore")}
          disabled={busy}
        >
          <ArchiveRestore className="mr-2 h-4 w-4" />
          {t("backupOps.restore")}
        </Button>
      </div>

      {busy && restore === null ? <BackupProgressBar progress={progress} /> : null}

      <BackupDestinationCard onToast={onToast} withStepUp={withStepUp} refreshKey={backupsMade} />

      <div>
        <h4 className="mb-2 flex items-center gap-2 text-sm font-medium">
          <History className="h-4 w-4" />
          {t("backupOps.history")}
        </h4>
        {loadingRuns ? (
          <p className="text-sm text-text-muted">{t("page.loading")}</p>
        ) : runs.length === 0 ? (
          <p className="text-sm text-text-muted">{t("backupOps.historyEmpty")}</p>
        ) : (
          <div className="max-h-48 overflow-auto rounded-md border border-border">
            <table className="w-full text-sm">
              <thead className="bg-muted/50 text-left text-text-muted">
                <tr>
                  <th className="px-3 py-2">{t("backupOps.colStarted")}</th>
                  <th className="px-3 py-2">{t("backupOps.colTrigger")}</th>
                  <th className="px-3 py-2">{t("backupOps.colStatus")}</th>
                  <th className="px-3 py-2">{t("backupOps.colSize")}</th>
                  <th className="px-3 py-2">{t("backupOps.colPath")}</th>
                </tr>
              </thead>
              <tbody>
                {runs.map((run) => (
                  <tr key={run.id} className="border-t border-border">
                    <td className="whitespace-nowrap px-3 py-2">
                      {formatDateTime(run.started_at)}
                    </td>
                    <td className="px-3 py-2">{formatTrigger(run.trigger)}</td>
                    <td className="px-3 py-2" title={run.error_message ?? undefined}>
                      {formatRunStatus(run.status)}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2">
                      {run.file_size_bytes !== null ? formatBytes(run.file_size_bytes) : ""}
                    </td>
                    <td className="max-w-[14rem] truncate px-3 py-2" title={run.output_path}>
                      {run.output_path}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Kept apart and folded: erasing everything is never next to the everyday actions. */}
      <details className="mt-6 space-y-2 rounded-md border border-destructive/30 bg-destructive/5 p-3">
        <summary className="flex cursor-pointer items-center gap-2 text-sm font-medium text-destructive">
          <RotateCcw className="h-4 w-4" />
          {t("backupOps.resetTitle")}
        </summary>
        <p className="text-xs text-text-muted">{t("backupOps.resetDescription")}</p>
        <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
          <div className="flex-1 space-y-1">
            <Label htmlFor="factory-reset-phrase">{t("backupOps.resetPhraseLabel")}</Label>
            <Input
              id="factory-reset-phrase"
              value={resetPhrase}
              onChange={(e) => setResetPhrase(e.target.value)}
              placeholder={t("backupOps.resetPhrasePlaceholder")}
            />
          </div>
          <Button
            type="button"
            variant="destructive"
            disabled={busy || !FACTORY_RESET_PHRASES.includes(resetPhrase.trim())}
            onClick={() => void handleFactoryReset()}
          >
            {t("backupOps.resetAction")}
          </Button>
        </div>
      </details>

      <Dialog open={restore !== null} onOpenChange={(o) => !o && !restoreBusy && closeDialog()}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>
              {restore?.mode === "check"
                ? t("backupOps.checkTitle")
                : t("backupOps.restoreConfirmTitle")}
            </DialogTitle>
            <DialogDescription className="break-all">{restore?.path}</DialogDescription>
          </DialogHeader>

          {restore && restoreBusy ? (
            <BackupProgressBar progress={progress} restoring={restore.restoring} />
          ) : null}
          {restore?.checking && !progress ? (
            <p className="flex items-center gap-2 text-sm text-text-muted">
              <Loader2 className="h-4 w-4 animate-spin" />
              {t("backupOps.restoreChecking")}
            </p>
          ) : null}

          {restore?.needsKey && !restore.result ? (
            <div className="space-y-2">
              <p className="text-sm">{t("backupOps.otherPcBody")}</p>
              <Label htmlFor="restore-recovery-key">{t("backupOps.recoveryKeyLabel")}</Label>
              <Input
                id="restore-recovery-key"
                value={restore.recoveryKey}
                autoComplete="off"
                spellCheck={false}
                placeholder="XXXX-XXXX-…"
                onChange={(e) => setRestore((r) => r && { ...r, recoveryKey: e.target.value })}
              />
              <Button
                type="button"
                variant="outline"
                disabled={restore.checking || !restore.recoveryKey.trim()}
                onClick={() => void checkForRestore(restore.path, restore.recoveryKey)}
              >
                {t("backupOps.checkWithKey")}
              </Button>
            </div>
          ) : null}

          {restore?.error ? (
            <p role="alert" className="text-sm text-destructive">
              {restore.error}
            </p>
          ) : null}

          {restore?.result ? (
            <>
              <BackupSummary result={restore.result} />
              <p className="text-sm">
                {restore.mode === "check"
                  ? t("backupOps.validateOk")
                  : restore.result.format === "archive"
                    ? t("backupOps.restoreConfirmBody")
                    : t("backupOps.restoreConfirmBodyDatabaseOnly")}
              </p>
            </>
          ) : null}

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={restore?.restoring}
              onClick={closeDialog}
            >
              {restore?.mode === "check" ? t("backupOps.close") : t("backupOps.cancel")}
            </Button>
            {restore?.mode === "restore" ? (
              <Button
                type="button"
                variant="destructive"
                disabled={!restore.result || restoreBusy}
                onClick={() => void handleConfirmRestore()}
              >
                {restore.restoring ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
                {t("backupOps.restoreConfirmAction")}
              </Button>
            ) : null}
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {StepUpDialogElement}
    </div>
  );
}
