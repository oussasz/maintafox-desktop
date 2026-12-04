// ADR-003 compliant: all IPC calls for backup/restore go through this file only.
// Components and hooks MUST NOT import from @tauri-apps/api/core directly
// for backup operations.

import { listen } from "@tauri-apps/api/event";
import { z } from "zod";

import { invoke } from "@/lib/ipc-invoke";
import type {
  BackupOverview,
  BackupProgress,
  BackupRunRecord,
  BackupRunResult,
  RestoreTestResult,
} from "@shared/ipc-types";

/** Extension of backups (database and files, one encrypted archive; `backup::archive`). */
export const BACKUP_ARCHIVE_EXTENSION = "mfxbackup";

/** File chooser filter for a backup to check or restore: archives and older database-only files. */
export const BACKUP_OPEN_FILTERS = [
  { name: "Maintafox", extensions: [BACKUP_ARCHIVE_EXTENSION, "db", "sqlite"] },
];

/** Window event of `commands::backup::BACKUP_PROGRESS_EVENT`. */
const BACKUP_PROGRESS_EVENT = "backup://progress";

// â”€â”€ Zod schemas for runtime shape validation â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

const BackupRunRecordSchema = z.object({
  id: z.number().int(),
  trigger: z.string(),
  status: z.string(),
  output_path: z.string(),
  file_size_bytes: z.number().nullable(),
  sha256_checksum: z.string().nullable(),
  encryption_mode: z.string(),
  db_schema_version: z.number().nullable(),
  started_at: z.string(),
  completed_at: z.string().nullable(),
  error_message: z.string().nullable(),
  initiated_by_id: z.number().nullable(),
});

const SkippedFileSchema = z.object({ path: z.string(), reason: z.string() });

const BackupRunResultSchema = z.object({
  run_id: z.number().int(),
  output_path: z.string(),
  file_size_bytes: z.number(),
  sha256_checksum: z.string(),
  status: z.string(),
  file_count: z.number().int(),
  files_bytes: z.number(),
  skipped_files: z.array(SkippedFileSchema),
});

const BackupOverviewSchema = z.object({
  external_dir: z.string().nullable(),
  external_reachable: z.boolean(),
  app_backup_dir: z.string(),
  last_success_at: z.string().nullable(),
  last_outside_at: z.string().nullable(),
  last_outside_path: z.string().nullable(),
  outside_copy_missing_or_old: z.boolean(),
  outside_copy_max_age_days: z.number(),
});

const RestoreTestResultSchema = z.object({
  backup_path: z.string(),
  format: z.enum(["archive", "database_only"]),
  integrity_ok: z.boolean(),
  stored_checksum: z.string().nullable(),
  computed_checksum: z.string(),
  checksum_match: z.boolean(),
  integrity_check_output: z.string(),
  created_at: z.string().nullable(),
  app_version: z.string().nullable(),
  database_bytes: z.number(),
  file_count: z.number().int(),
  files_bytes: z.number(),
  skipped_files: z.array(SkippedFileSchema),
  warnings: z.array(z.string()),
});

const BackupProgressSchema = z.object({
  operation: z.enum(["backup", "check", "restore"]),
  phase: z.enum(["database", "files", "reading"]),
  done_bytes: z.number(),
  total_bytes: z.number(),
});

// â”€â”€ Service functions â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

/**
 * Run a manual backup (database and the plant's files, one archive) to the target path.
 * Requires: active session + adm.settings + recent step-up.
 */
export async function runManualBackup(targetPath: string): Promise<BackupRunResult> {
  const raw = await invoke<unknown>(
    "run_manual_backup",
    { payload: { target_path: targetPath } },
    { notifyOnError: false },
  );
  return BackupRunResultSchema.parse(raw) as BackupRunResult;
}

/**
 * List recent backup runs for the audit/history UI.
 * Requires: active session + adm.settings.
 */
export async function listBackupRuns(limit?: number): Promise<BackupRunRecord[]> {
  const raw = await invoke<unknown>("list_backup_runs", { limit }, { notifyOnError: false });
  return z.array(BackupRunRecordSchema).parse(raw) as BackupRunRecord[];
}

/**
 * Check a backup file in full without restoring it. `recoveryKey`: the recovery key of the PC
 * that made the backup, when it is not this one.
 * Requires: active session + adm.settings.
 */
export async function validateBackupFile(
  backupPath: string,
  recoveryKey?: string,
): Promise<RestoreTestResult> {
  const raw = await invoke<unknown>(
    "validate_backup_file",
    { backupPath, recoveryKey: recoveryKey ?? null },
    { notifyOnError: false },
  );
  return RestoreTestResultSchema.parse(raw) as RestoreTestResult;
}

/**
 * Restore the database and the plant's files from a backup, then restart the application.
 * The backup must pass its checks and must not come from a newer app version; the current
 * database and files are saved as a `pre_restore` backup first. A backup made before archives
 * restores the database only and keeps this PC's files. `recoveryKey`: as for the check.
 * Requires: active session + adm.settings + step-up.
 */
export async function restoreFromBackup(backupPath: string, recoveryKey?: string): Promise<void> {
  await invoke<void>(
    "restore_from_backup",
    { backupPath, recoveryKey: recoveryKey ?? null },
    { notifyOnError: false },
  );
}

/** Follows the progress of backups, checks and restores; returns the function that stops. */
export async function onBackupProgress(
  handler: (progress: BackupProgress) => void,
): Promise<() => void> {
  return listen<unknown>(BACKUP_PROGRESS_EVENT, (event) => {
    const parsed = BackupProgressSchema.safeParse(event.payload);
    if (parsed.success) handler(parsed.data as BackupProgress);
  });
}

/**
 * Erase all data on this device and restart into first-time setup. A `pre_factory_reset`
 * backup is written first; nothing is erased if it fails.
 * Requires: active session + adm.settings + step-up + typed confirmation phrase.
 */
export async function factoryReset(confirmationPhrase: string): Promise<void> {
  await invoke<void>(
    "factory_reset",
    { payload: { confirmation_phrase: confirmationPhrase } },
    { notifyOnError: false },
  );
}

/** Where scheduled backups go and when the last copy outside this PC was made. */
export async function getBackupOverview(): Promise<BackupOverview> {
  const raw = await invoke<unknown>("get_backup_overview");
  return BackupOverviewSchema.parse(raw) as BackupOverview;
}

/**
 * Sets (or clears, with null) this PC's folder for scheduled backups outside its disk.
 * Requires: active session + adm.settings + recent step-up.
 */
export async function setBackupExternalDir(path: string | null): Promise<string | null> {
  const raw = await invoke<unknown>(
    "set_backup_external_dir",
    { payload: { path } },
    { notifyOnError: false },
  );
  return z.string().nullable().parse(raw);
}
