//! Backups and their check.
//!
//! Responsibilities:
//! 1. Backup: the database (`VACUUM INTO`, WAL-safe) and the plant's files (attachments, photos,
//!    documents) written together into one encrypted archive (`archive`, `.mfxbackup`)
//! 2. Backup run logging: a row in `backup_runs` for every execution
//! 3. Backup check: an archive (or a database-only backup made before archives) read and checked
//!    in full without touching the live data
//! 4. Backup run listing for the Settings screen
//!
//! Architecture notes:
//! - All database access goes through `sea_orm::DatabaseConnection`.
//! - The database inside an archive keeps its SQLCipher encryption (`encryption_mode = "aes256"`);
//!   the archive itself is AES-256-GCM with a key derived from the same database key, so the
//!   database key (or its recovery key) opens both (see `db::encryption`, `archive`).

use crate::errors::{AppError, AppResult};
use sea_orm::{ConnectionTrait, DatabaseConnection, DbBackend, Statement};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::path::Path;

pub mod archive;
pub mod destination;
pub mod restore;
pub mod scheduler;
#[cfg(test)]
mod tests;

/// `backup_runs.trigger` values.
pub const TRIGGER_MANUAL: &str = "manual";
pub const TRIGGER_SCHEDULED: &str = "scheduled";
pub const TRIGGER_PRE_RESTORE: &str = "pre_restore";
pub const TRIGGER_PRE_FACTORY_RESET: &str = "pre_factory_reset";
/// Taken by the running version just before it installs an update (`updater`, Phase 5.5).
pub const TRIGGER_PRE_UPDATE: &str = "pre_update";

/// `RestoreTestResult.format`: the database and the plant's files (`archive`).
pub const BACKUP_FORMAT_ARCHIVE: &str = "archive";
/// `RestoreTestResult.format`: a database file alone, made before archives. Restoring it keeps the
/// files that are on this PC.
pub const BACKUP_FORMAT_DATABASE_ONLY: &str = "database_only";

// ─── Types ────────────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BackupRunRecord {
    pub id: i64,
    pub trigger: String,
    pub status: String,
    pub output_path: String,
    pub file_size_bytes: Option<i64>,
    pub sha256_checksum: Option<String>,
    pub encryption_mode: String,
    pub db_schema_version: Option<i64>,
    pub started_at: String,
    pub completed_at: Option<String>,
    pub error_message: Option<String>,
    pub initiated_by_id: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BackupRunResult {
    pub run_id: i64,
    pub output_path: String,
    pub file_size_bytes: u64,
    pub sha256_checksum: String,
    pub status: String,
    /// Files of the plant in the archive (attachments, photos, documents) and their total size.
    pub file_count: u64,
    pub files_bytes: u64,
    /// Files that were in a covered folder but could not be included, with why.
    pub skipped_files: Vec<archive::SkippedFile>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RestoreTestResult {
    pub backup_path: String,
    /// `BACKUP_FORMAT_ARCHIVE` or `BACKUP_FORMAT_DATABASE_ONLY`.
    pub format: String,
    /// Integrity of the database in the backup (`PRAGMA integrity_check` is `ok`). An archive that
    /// fails its own checks is refused with an error before this.
    pub integrity_ok: bool,
    pub stored_checksum: Option<String>,
    pub computed_checksum: String,
    pub checksum_match: bool,
    pub integrity_check_output: String,
    /// When the archive was made and by which version (`None` for a database-only backup).
    pub created_at: Option<String>,
    pub app_version: Option<String>,
    pub database_bytes: u64,
    pub file_count: u64,
    pub files_bytes: u64,
    pub skipped_files: Vec<archive::SkippedFile>,
    pub warnings: Vec<String>,
}

// ─── Checksum ─────────────────────────────────────────────────────────────────

/// Compute SHA-256 hex digest of a file's entire contents.
fn compute_file_sha256(path: &Path) -> AppResult<String> {
    use std::io::Read;
    let mut file = std::fs::File::open(path)?;
    let mut hasher = Sha256::new();
    let mut buffer = [0u8; 65536];
    loop {
        let n = file.read(&mut buffer)?;
        if n == 0 {
            break;
        }
        hasher.update(&buffer[..n]);
    }
    Ok(format!("{:x}", hasher.finalize()))
}

/// SHA-256 hex of a backup file (the updater checks a pre-update backup before restoring it).
pub fn file_sha256(path: &Path) -> AppResult<String> {
    compute_file_sha256(path)
}

// ─── Row mapper ───────────────────────────────────────────────────────────────

fn decode_err(column: &str, e: sea_orm::DbErr) -> AppError {
    AppError::Internal(anyhow::anyhow!(
        "backup_runs row decode failed for column '{column}': {e}"
    ))
}

fn map_backup_run(row: sea_orm::QueryResult) -> AppResult<BackupRunRecord> {
    Ok(BackupRunRecord {
        id: row.try_get::<i64>("", "id").map_err(|e| decode_err("id", e))?,
        trigger: row
            .try_get::<String>("", "trigger")
            .map_err(|e| decode_err("trigger", e))?,
        status: row
            .try_get::<String>("", "status")
            .map_err(|e| decode_err("status", e))?,
        output_path: row
            .try_get::<String>("", "output_path")
            .map_err(|e| decode_err("output_path", e))?,
        file_size_bytes: row
            .try_get::<Option<i64>>("", "file_size_bytes")
            .map_err(|e| decode_err("file_size_bytes", e))?,
        sha256_checksum: row
            .try_get::<Option<String>>("", "sha256_checksum")
            .map_err(|e| decode_err("sha256_checksum", e))?,
        encryption_mode: row
            .try_get::<String>("", "encryption_mode")
            .map_err(|e| decode_err("encryption_mode", e))?,
        db_schema_version: row
            .try_get::<Option<i64>>("", "db_schema_version")
            .map_err(|e| decode_err("db_schema_version", e))?,
        started_at: row
            .try_get::<String>("", "started_at")
            .map_err(|e| decode_err("started_at", e))?,
        completed_at: row
            .try_get::<Option<String>>("", "completed_at")
            .map_err(|e| decode_err("completed_at", e))?,
        error_message: row
            .try_get::<Option<String>>("", "error_message")
            .map_err(|e| decode_err("error_message", e))?,
        initiated_by_id: row
            .try_get::<Option<i64>>("", "initiated_by_id")
            .map_err(|e| decode_err("initiated_by_id", e))?,
    })
}

// ─── Backup ───────────────────────────────────────────────────────────────────

/// Folder of the application data folder where a backup prepares its database copy.
const WORK_DIR: &str = "backup-work";
/// Extension of a backup being written (renamed to its final name once complete).
const PARTIAL_EXTENSION: &str = "partial";

/// What a backup needs to know.
pub struct BackupRequest<'a> {
    /// The archive to write (created or replaced). Its folder is created if missing.
    pub target_path: &'a str,
    /// One of the `TRIGGER_*` constants.
    pub trigger: &'a str,
    pub initiated_by_id: Option<i32>,
    /// The application data folder: the database's folder, which holds the attachment folders
    /// (`archive::FILE_DIRECTORIES`).
    pub data_dir: &'a Path,
    /// This installation's database key: the archive is encrypted with a key derived from it.
    pub key: &'a crate::db::encryption::DatabaseKey,
}

/// Removes a folder when dropped (the backup's work folder, a check's temporary copy).
struct RemoveOnDrop(std::path::PathBuf);

impl Drop for RemoveOnDrop {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// Removes what an interrupted backup left in its work folder. Only at startup, when no backup
/// runs.
pub fn remove_leftover_work(data_dir: &Path) {
    let work = data_dir.join(WORK_DIR);
    if work.exists() {
        if let Err(e) = std::fs::remove_dir_all(&work) {
            tracing::warn!(path = %work.display(), error = %e, "could not remove the backup work folder");
        }
    }
    // A backup stopped mid-write (power cut, app killed) leaves `<name>.partial` behind, as large
    // as the database and the files. Only the application's own backup folder is cleaned: a folder
    // the user picked is theirs.
    let Ok(entries) = std::fs::read_dir(data_dir.join("backups")) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().is_some_and(|e| e == PARTIAL_EXTENSION) && path.is_file() {
            if let Err(e) = std::fs::remove_file(&path) {
                tracing::warn!(path = %path.display(), error = %e, "could not remove an unfinished backup");
            }
        }
    }
}

async fn applied_migration_count(db: &DatabaseConnection) -> AppResult<i64> {
    Ok(db
        .query_one(Statement::from_string(
            DbBackend::Sqlite,
            "SELECT COUNT(*) AS cnt FROM seaql_migrations".to_string(),
        ))
        .await?
        .map_or(0, |r| r.try_get::<i64>("", "cnt").unwrap_or(0)))
}

/// Backs up the database and the plant's files into one archive (`archive`), then records the run
/// in `backup_runs`.
///
/// 1. `VACUUM INTO` a private work folder: a WAL-safe, point-in-time copy of the database, which
///    stays SQLCipher-encrypted (a plaintext copy is refused and deleted).
/// 2. The files of the covered folders are listed after that copy, so every file the copied
///    database names is there (files are written before their rows and never rewritten).
/// 3. The archive is written next to the target as `<target>.partial`, flushed, then renamed: a
///    failed or interrupted backup never leaves a file under the backup's name.
///
/// A disk known to be too small is refused before anything is written.
#[allow(clippy::cast_possible_truncation, clippy::cast_possible_wrap)]
pub async fn run_backup(
    db: &DatabaseConnection,
    req: &BackupRequest<'_>,
    progress: archive::ProgressSink,
) -> AppResult<BackupRunResult> {
    use std::fs;

    let started_at = chrono::Utc::now().to_rfc3339();
    tracing::info!(
        target_path = req.target_path,
        trigger = req.trigger,
        actor = ?req.initiated_by_id,
        "backup started"
    );

    let target = Path::new(req.target_path);
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent)?;
    }

    let work = req.data_dir.join(WORK_DIR).join(uuid::Uuid::new_v4().to_string());
    fs::create_dir_all(&work)?;
    let _work_guard = RemoveOnDrop(work.clone());
    let snapshot = work.join("snapshot.db");

    let mut meter = archive::Meter::new(progress.clone(), "backup");
    meter.phase("database", 0);
    // VACUUM INTO does not support parameter binding: the path is a string literal with its
    // single quotes doubled.
    let snapshot_sql = snapshot.to_string_lossy().replace('\'', "''");
    db.execute_unprepared(&format!("VACUUM INTO '{snapshot_sql}'")).await?;

    // The live database is SQLCipher-encrypted (db::encryption); a backup must never hold a
    // plaintext copy of it. The work folder (and the copy) is removed on return.
    if crate::db::encryption::detect_file_state(&snapshot)? != crate::db::encryption::DatabaseFileState::Encrypted {
        return Err(AppError::Internal(anyhow::anyhow!(
            "backup output was not encrypted; the file was deleted and the backup aborted"
        )));
    }
    let encryption_mode = "aes256";
    let db_schema_version = applied_migration_count(db).await?;

    let data_dir = req.data_dir.to_path_buf();
    let scan = tokio::task::spawn_blocking(move || archive::scan_files(&data_dir))
        .await
        .map_err(|e| AppError::Internal(anyhow::anyhow!("file scan task: {e}")))??;
    let db_size = fs::metadata(&snapshot)?.len();
    archive::ensure_space(
        target,
        archive::estimated_archive_size(db_size.saturating_add(scan.total_bytes), scan.files.len()),
    )?;

    let partial = crate::db::encryption::sibling(target, ".partial");
    let meta = archive::ArchiveMeta {
        created_at: started_at.clone(),
        app_version: crate::commands::product_license::running_app_version().to_string(),
        trigger: req.trigger.to_string(),
        db_schema_version,
    };
    let written = {
        let partial = partial.clone();
        let key = req.key.clone();
        let snapshot = snapshot.clone();
        tokio::task::spawn_blocking(move || {
            let mut meter = archive::Meter::new(progress, "backup");
            archive::write_archive(&partial, &key, &snapshot, scan, meta, &mut meter)
        })
        .await
        .map_err(|e| AppError::Internal(anyhow::anyhow!("backup task: {e}")))?
    };
    let written = match written.and_then(|w| fs::rename(&partial, target).map(|()| w).map_err(Into::into)) {
        Ok(w) => w,
        Err(e) => {
            let _ = fs::remove_file(&partial);
            return Err(e);
        }
    };

    let completed_at = chrono::Utc::now().to_rfc3339();
    let result = db
        .execute(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            r"INSERT INTO backup_runs
               (trigger, status, output_path, file_size_bytes, sha256_checksum,
                encryption_mode, db_schema_version, started_at, completed_at,
                initiated_by_id)
               VALUES (?, 'success', ?, ?, ?, ?, ?, ?, ?, ?)",
            [
                req.trigger.into(),
                req.target_path.into(),
                (written.size as i64).into(),
                written.sha256.clone().into(),
                encryption_mode.into(),
                db_schema_version.into(),
                started_at.into(),
                completed_at.into(),
                req.initiated_by_id.map(i64::from).into(),
            ],
        ))
        .await?;
    let run_id = result.last_insert_id() as i64;

    let manifest = written.manifest;
    tracing::info!(
        run_id = run_id,
        checksum = %written.sha256,
        file_size_bytes = written.size,
        files = manifest.files.len(),
        skipped = manifest.skipped.len(),
        "backup completed successfully"
    );
    if !manifest.skipped.is_empty() {
        tracing::warn!(skipped = ?manifest.skipped, "backup: some files could not be included");
    }

    Ok(BackupRunResult {
        run_id,
        output_path: req.target_path.to_string(),
        file_size_bytes: written.size,
        sha256_checksum: written.sha256,
        status: "success".to_string(),
        file_count: manifest.files.len() as u64,
        files_bytes: manifest.files_bytes(),
        skipped_files: manifest.skipped,
    })
}

/// [`run_backup`] without progress reports (scheduled, pre-update and safety backups).
pub async fn run_manual_backup(
    db: &DatabaseConnection,
    target_path: &str,
    trigger: &str,
    initiated_by_id: Option<i32>,
    data_dir: &Path,
    key: &crate::db::encryption::DatabaseKey,
) -> AppResult<BackupRunResult> {
    let req = BackupRequest {
        target_path,
        trigger,
        initiated_by_id,
        data_dir,
        key,
    };
    run_backup(db, &req, archive::no_progress()).await
}

// ─── Backup check ─────────────────────────────────────────────────────────────

/// Copies `db_file` into a private temporary folder and runs `PRAGMA integrity_check` on the copy
/// (opened with `key` when the file is encrypted). Returns the check's output, or why the file
/// could not be opened. The file itself is never opened.
pub(crate) async fn integrity_check_copy(
    db_file: &Path,
    key: Option<&crate::db::encryption::DatabaseKey>,
) -> AppResult<String> {
    use std::fs;
    // Each check gets its own folder: two checks at the same moment never share a copy, and
    // SQLite's side files go away with the folder.
    let temp_dir = std::env::temp_dir().join(format!("maintafox_restore_check_{}", uuid::Uuid::new_v4()));
    fs::create_dir_all(&temp_dir)?;
    let _guard = RemoveOnDrop(temp_dir.clone());
    let temp_path = temp_dir.join("backup.db");
    fs::copy(db_file, &temp_path)?;
    integrity_check_in_place(&temp_path, key).await
}

/// `PRAGMA integrity_check` on a database file that is already a private copy.
async fn integrity_check_in_place(
    db_file: &Path,
    key: Option<&crate::db::encryption::DatabaseKey>,
) -> AppResult<String> {
    let open_key = match crate::db::encryption::detect_file_state(db_file)? {
        crate::db::encryption::DatabaseFileState::Encrypted => key,
        _ => None,
    };
    Ok(match crate::db::connect_sqlcipher(db_file, open_key, false).await {
        Ok(test_db) => {
            let result = test_db
                .query_one(Statement::from_string(
                    DbBackend::Sqlite,
                    "PRAGMA integrity_check".to_string(),
                ))
                .await;
            let output = match result {
                Ok(Some(row)) => row
                    .try_get::<String>("", "integrity_check")
                    .unwrap_or_else(|e| format!("integrity_check decode failed: {e}")),
                Ok(None) => "no result from integrity_check".to_string(),
                Err(e) => format!("integrity_check failed: {e}"),
            };
            test_db.close().await?;
            output
        }
        Err(e) => format!("could not open backup file: {e}"),
    })
}

/// Checks a backup without changing anything: an archive is read in full (key, every part,
/// every file against its checksum) and its database checked in a temporary copy; a
/// database-only backup (before archives) is checked in a temporary copy.
///
/// `key` is this device's database key (backups are encrypted with it); `None` only for plaintext
/// database-only files.
pub async fn validate_backup_file(
    db: &DatabaseConnection,
    backup_path: &str,
    key: Option<&crate::db::encryption::DatabaseKey>,
    progress: archive::ProgressSink,
) -> AppResult<RestoreTestResult> {
    let path = Path::new(backup_path);
    if !path.is_file() {
        return Err(AppError::NotFound {
            entity: "backup_file".to_string(),
            id: backup_path.to_string(),
        });
    }

    // The most recent backup_runs entry for this path, when this PC made it.
    let stored_checksum: Option<String> = db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT sha256_checksum FROM backup_runs WHERE output_path = ? ORDER BY id DESC LIMIT 1",
            [backup_path.into()],
        ))
        .await?
        .and_then(|r| r.try_get::<Option<String>>("", "sha256_checksum").ok())
        .flatten();

    let mut result = if archive::is_archive(path)? {
        let key = key.cloned().ok_or_else(|| {
            AppError::DatabaseKeyUnavailable("no database key is stored in the OS credential store".into())
        })?;
        let temp_dir = std::env::temp_dir().join(format!("maintafox_restore_check_{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&temp_dir)?;
        let _guard = RemoveOnDrop(temp_dir.clone());
        let db_copy = temp_dir.join("backup.db");
        let read = {
            let (path, db_copy, key) = (path.to_path_buf(), db_copy.clone(), key.clone());
            tokio::task::spawn_blocking(move || {
                let mut meter = archive::Meter::new(progress, "check");
                archive::read_archive(&path, &key, &db_copy, &archive::FileSink::Discard, &mut meter)
            })
            .await
            .map_err(|e| AppError::Internal(anyhow::anyhow!("backup check task: {e}")))??
        };
        let integrity_output = integrity_check_in_place(&db_copy, Some(&key)).await?;
        let m = read.manifest;
        RestoreTestResult {
            backup_path: backup_path.to_string(),
            format: BACKUP_FORMAT_ARCHIVE.to_string(),
            integrity_ok: integrity_output.trim() == "ok",
            stored_checksum: stored_checksum.clone(),
            checksum_match: false,
            computed_checksum: read.sha256,
            integrity_check_output: integrity_output,
            created_at: Some(m.created_at.clone()),
            app_version: Some(m.app_version.clone()),
            database_bytes: m.database.size,
            file_count: m.files.len() as u64,
            files_bytes: m.files_bytes(),
            skipped_files: m.skipped,
            warnings: vec![],
        }
    } else {
        let computed_checksum = compute_file_sha256(path)?;
        let integrity_output = integrity_check_copy(path, key).await?;
        RestoreTestResult {
            backup_path: backup_path.to_string(),
            format: BACKUP_FORMAT_DATABASE_ONLY.to_string(),
            integrity_ok: integrity_output.trim() == "ok",
            stored_checksum: stored_checksum.clone(),
            checksum_match: false,
            computed_checksum,
            integrity_check_output: integrity_output,
            created_at: None,
            app_version: None,
            database_bytes: std::fs::metadata(path)?.len(),
            file_count: 0,
            files_bytes: 0,
            skipped_files: vec![],
            warnings: vec![],
        }
    };
    result.checksum_match = stored_checksum
        .as_deref()
        .is_some_and(|s| s == result.computed_checksum);

    tracing::info!(
        backup_path = backup_path,
        format = %result.format,
        integrity_ok = result.integrity_ok,
        checksum_match = result.checksum_match,
        "restore preflight completed"
    );
    Ok(result)
}

// ─── List backup runs ─────────────────────────────────────────────────────────

pub async fn list_backup_runs(db: &DatabaseConnection, limit: i64) -> AppResult<Vec<BackupRunRecord>> {
    let safe_limit = limit.clamp(1, 500);
    let rows = db
        .query_all(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            r"SELECT id, trigger, status, output_path, file_size_bytes, sha256_checksum,
                      encryption_mode, db_schema_version,
                      COALESCE(strftime('%Y-%m-%dT%H:%M:%SZ', started_at), started_at) AS started_at,
                      CASE
                          WHEN completed_at IS NULL THEN NULL
                          ELSE COALESCE(strftime('%Y-%m-%dT%H:%M:%SZ', completed_at), completed_at)
                      END AS completed_at,
                      error_message, initiated_by_id
               FROM backup_runs
               ORDER BY started_at DESC
               LIMIT ?",
            [safe_limit.into()],
        ))
        .await?;

    rows.into_iter().map(map_backup_run).collect()
}
