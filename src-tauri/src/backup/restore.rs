//! Restore from backup (Phase 1.3; files since the backup archives).
//!
//! The live connection is shared by the background loops, so the database file cannot be swapped
//! while the app runs. Restore is therefore two-phase:
//! 1. `stage_restore` (app running): check the backup in full, refuse a newer schema, take a
//!    safety backup of the current database and files, then stage, in the application data folder:
//!    - `maintafox.db.restore-pending`: the database to restore (written last: its presence is
//!      what says a restore is staged);
//!    - `restore-pending-files/` (archives only): the plant's files of the backup and the list of
//!      folders they replace (`covered.json`);
//!    - `maintafox.db.restore-pending.source-sha256`: the checksum of the backup file it came
//!      from (the updater recognises its own staged restore by it).
//!
//!    The caller restarts the app.
//! 2. `apply_pending_restore` (next startup, before the database is opened): each covered folder
//!    is moved aside and replaced by the backup's, then the database is swapped in. A failure puts
//!    everything back. Each step can be run again after a power cut. Migrations then upgrade an
//!    older schema.
//!
//! A database-only backup (made before archives) restores the database alone: the files on this
//! PC stay as they are.

use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};

use sea_orm::{ConnectionTrait, DatabaseConnection, DbBackend, Statement};
use serde::Serialize;

use super::archive::{self, ProgressSink};
use crate::db::encryption::{sibling, DatabaseKey};
use crate::errors::{AppError, AppResult};

const PENDING_SUFFIX: &str = ".restore-pending";
const STAGING_SUFFIX: &str = ".restore-staging";
const PREVIOUS_SUFFIX: &str = ".pre-restore.bak";
const SOURCE_SUFFIX: &str = ".restore-pending.source-sha256";
const STAGING_FILES_DIR: &str = "restore-staging-files";
const PENDING_FILES_DIR: &str = "restore-pending-files";
const PREVIOUS_FILES_DIR: &str = "restore-previous-files";
const COVERED_FILE: &str = "covered.json";
const FILES_SUBDIR: &str = "files";

#[derive(Debug, Clone, Serialize)]
pub struct RestoreStaged {
    pub backup_path: String,
    pub safety_backup_path: String,
}

pub fn pending_restore_path(db_path: &Path) -> PathBuf {
    sibling(db_path, PENDING_SUFFIX)
}

fn data_dir_of(live_db_path: &Path) -> AppResult<&Path> {
    live_db_path
        .parent()
        .ok_or_else(|| AppError::Internal(anyhow::anyhow!("the database path has no folder")))
}

/// True when the backup file a staged restore came from has checksum `expected_sha256`. The
/// updater recognises the restore it staged by it (`updater::reconcile_staged_restore`): the staged
/// database of an archive is not a copy of the backup file, so its own checksum would not match.
/// A restore staged before archives has no record: the staged file is the backup file's copy.
pub fn staged_restore_source_matches(live_db_path: &Path, expected_sha256: &str) -> AppResult<bool> {
    let actual = match fs::read_to_string(sibling(live_db_path, SOURCE_SUFFIX)) {
        Ok(recorded) => recorded.trim().to_string(),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => super::file_sha256(&pending_restore_path(live_db_path))?,
        Err(e) => return Err(e.into()),
    };
    Ok(actual.eq_ignore_ascii_case(expected_sha256.trim()))
}

/// Migration names known to this build.
fn known_migrations() -> HashSet<String> {
    use sea_orm_migration::MigratorTrait;
    crate::migrations::Migrator::migrations()
        .iter()
        .map(|m| m.name().to_string())
        .collect()
}

/// Fails if `backup_db` contains migrations this build does not know: it was written by a newer
/// app version, and opening it here could silently break data.
async fn ensure_schema_not_newer(backup_db: &DatabaseConnection) -> AppResult<()> {
    let rows = backup_db
        .query_all(Statement::from_string(
            DbBackend::Sqlite,
            "SELECT version FROM seaql_migrations".to_string(),
        ))
        .await
        .map_err(|e| {
            AppError::ValidationFailed(vec![format!(
                "GATE_BACKUP_NOT_A_BACKUP: the file is not a Maintafox backup (no migration history): {e}"
            )])
        })?;
    let known = known_migrations();
    let unknown: Vec<String> = rows
        .iter()
        .filter_map(|r| r.try_get::<String>("", "version").ok())
        .filter(|v| !known.contains(v))
        .collect();
    match unknown.first() {
        None => Ok(()),
        Some(first) => Err(AppError::ValidationFailed(vec![format!(
            "GATE_BACKUP_NEWER_VERSION:unknown={0}: this backup was made by a newer Maintafox version ({0} unknown migration(s), e.g. {first}); \
             update the application before restoring it",
            unknown.len()
        )])),
    }
}

/// Checks a database file can be restored: integrity OK (in a temporary copy), opens with this
/// device's key, schema not newer.
async fn check_restorable_database(db_file: &Path, key: &DatabaseKey) -> AppResult<()> {
    let output = super::integrity_check_copy(db_file, Some(key)).await?;
    if output.trim() != "ok" {
        return Err(AppError::ValidationFailed(vec![format!(
            "GATE_BACKUP_INTEGRITY_FAILED: backup failed the integrity check (it may be damaged or encrypted with another \
             installation's key): {output}"
        )]));
    }
    let backup_db = crate::db::connect_sqlcipher(db_file, Some(key), false).await?;
    let result = ensure_schema_not_newer(&backup_db).await;
    backup_db.close().await.ok();
    result
}

fn remove_dir_if_present(dir: &Path) -> AppResult<()> {
    match fs::remove_dir_all(dir) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e.into()),
    }
}

fn remove_file_if_present(file: &Path) -> AppResult<()> {
    match fs::remove_file(file) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e.into()),
    }
}

/// What `stage_restore` has written so far, removed if it stops before the end.
struct Staging {
    db: PathBuf,
    files: PathBuf,
    armed: bool,
}

impl Drop for Staging {
    fn drop(&mut self) {
        if self.armed {
            let _ = fs::remove_file(&self.db);
            let _ = fs::remove_dir_all(&self.files);
        }
    }
}

/// Checks `backup_path` in full, writes a safety backup of the live database and files into
/// `safety_dir`, and stages the backup for the next startup. Nothing live changes. A restore
/// already staged is cancelled first (a new restore replaces it, all parts together).
///
/// `key` is this installation's database key. `backup_key` is the key of the installation that
/// made the backup when it is another one (a new PC after a failure: its recovery key); the staged
/// database is then re-encrypted with `key`, so this PC opens it with its own key.
pub async fn stage_restore(
    db: &DatabaseConnection,
    live_db_path: &Path,
    backup_path: &Path,
    key: &DatabaseKey,
    backup_key: Option<&DatabaseKey>,
    safety_dir: &Path,
    actor: Option<i32>,
    progress: ProgressSink,
) -> AppResult<RestoreStaged> {
    let source_key = backup_key.unwrap_or(key);
    if !backup_path.is_file() {
        return Err(AppError::NotFound {
            entity: "backup_file".to_string(),
            id: backup_path.to_string_lossy().to_string(),
        });
    }
    if same_file(backup_path, live_db_path) {
        return Err(AppError::ValidationFailed(vec![
            "GATE_BACKUP_IS_LIVE_DATABASE: the selected file is the live database, not a backup".to_string(),
        ]));
    }
    let data_dir = data_dir_of(live_db_path)?.to_path_buf();

    // Whatever an earlier, interrupted restore left is removed before anything is written.
    cancel_pending_restore(live_db_path)?;
    remove_dir_if_present(&data_dir.join(PREVIOUS_FILES_DIR))?;
    // A database or journal left aside by an earlier restore must be gone before this one is
    // staged: any one found while applying or cancelling then belongs to this restore, and an
    // old journal can never be put back next to the live database.
    remove_file_if_present(&sibling(live_db_path, PREVIOUS_SUFFIX))?;
    for (_, aside) in journal_pairs(live_db_path) {
        remove_file_if_present(&aside)?;
    }
    let mut staging = Staging {
        db: sibling(live_db_path, STAGING_SUFFIX),
        files: data_dir.join(STAGING_FILES_DIR),
        armed: true,
    };
    remove_file_if_present(&staging.db)?;
    remove_dir_if_present(&staging.files)?;

    let is_archive = archive::is_archive(backup_path)?;
    let source_sha256 = if is_archive {
        // The extracted archive takes about as much room as the archive itself.
        archive::ensure_space(&data_dir, fs::metadata(backup_path)?.len())?;
        let files_root = staging.files.join(FILES_SUBDIR);
        fs::create_dir_all(&files_root)?;
        let read = {
            let (backup, db_out, root, key, progress) = (
                backup_path.to_path_buf(),
                staging.db.clone(),
                files_root.clone(),
                source_key.clone(),
                progress.clone(),
            );
            tokio::task::spawn_blocking(move || {
                let mut meter = archive::Meter::new(progress, "restore");
                archive::read_archive(&backup, &key, &db_out, &archive::FileSink::Extract(&root), &mut meter)
            })
            .await
            .map_err(|e| AppError::Internal(anyhow::anyhow!("restore task: {e}")))??
        };
        check_restorable_database(&staging.db, source_key).await?;
        fs::write(
            staging.files.join(COVERED_FILE),
            serde_json::to_vec(&read.manifest.directories)?,
        )?;
        read.sha256
    } else {
        check_restorable_database(backup_path, source_key).await?;
        // Copied under the staging name, renamed below: a crash never leaves a half-written
        // pending file.
        fs::copy(backup_path, &staging.db)?;
        super::file_sha256(backup_path)?
    };
    if source_key != key {
        crate::db::encryption::reencrypt_copy_in_place(&staging.db, source_key, key).await?;
        check_restorable_database(&staging.db, key).await?;
    }

    let stamp = chrono::Utc::now().format("%Y%m%d-%H%M%S");
    let safety_path = safety_dir.join(format!("maintafox-pre-restore-{stamp}.{}", archive::ARCHIVE_EXTENSION));
    let safety_path_str = safety_path.to_string_lossy().to_string();
    let safety = super::BackupRequest {
        target_path: &safety_path_str,
        trigger: super::TRIGGER_PRE_RESTORE,
        initiated_by_id: actor,
        data_dir: &data_dir,
        key,
    };
    super::run_backup(db, &safety, progress).await?;

    // Files first, the source checksum, then the database: the pending database is what says a
    // restore is staged, so it only appears once every other part is in place.
    if is_archive {
        fs::rename(&staging.files, data_dir.join(PENDING_FILES_DIR))?;
    }
    fs::write(sibling(live_db_path, SOURCE_SUFFIX), &source_sha256)?;
    fs::rename(&staging.db, pending_restore_path(live_db_path))?;
    staging.armed = false;

    tracing::warn!(
        event = "restore_staged",
        backup = %backup_path.display(),
        with_files = is_archive,
        safety_backup = %safety_path.display(),
        actor = ?actor,
        "restore staged; it is applied at the next startup"
    );
    Ok(RestoreStaged {
        backup_path: backup_path.to_string_lossy().to_string(),
        safety_backup_path: safety_path_str,
    })
}

fn same_file(a: &Path, b: &Path) -> bool {
    match (fs::canonicalize(a), fs::canonicalize(b)) {
        (Ok(a), Ok(b)) => a == b,
        _ => false,
    }
}

/// Removes a staged restore that must not be applied any more (the update it was staged for did
/// not install, or another restore replaces it), with its files. Returns whether one was staged.
pub fn cancel_pending_restore(live_db_path: &Path) -> AppResult<bool> {
    let pending = pending_restore_path(live_db_path);
    let staged = pending.exists();
    let data_dir = data_dir_of(live_db_path)?;
    if staged
        && data_dir.join(PREVIOUS_FILES_DIR).is_dir()
        && data_dir.join(PENDING_FILES_DIR).join(COVERED_FILE).is_file()
    {
        // A swap that stopped half-way: the current folders go back before the restored ones
        // (and the copies put aside) are deleted below. If one cannot go back (a file held open),
        // nothing is deleted: the staged restore stays, and the next start finishes it.
        if !swap_back_all(&folder_swaps(data_dir)?) {
            return Err(AppError::Internal(anyhow::anyhow!(
                "a folder of the staged restore could not be put back; the staged restore is kept"
            )));
        }
    }
    if staged {
        put_back_replaced_database(live_db_path)?;
    }
    if staged {
        // First: without it, nothing is applied whatever else stays behind.
        fs::remove_file(&pending)?;
    }
    remove_file_if_present(&sibling(live_db_path, SOURCE_SUFFIX))?;
    remove_dir_if_present(&data_dir.join(PENDING_FILES_DIR))?;
    remove_dir_if_present(&data_dir.join(PREVIOUS_FILES_DIR))?;
    if staged {
        tracing::warn!(event = "restore_cancelled", "staged restore removed");
    }
    Ok(staged)
}

fn create_parent(path: &Path) -> AppResult<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    Ok(())
}

/// The three places of one covered folder during a restore.
struct FolderSwap {
    live: PathBuf,
    restored: PathBuf,
    aside: PathBuf,
}

fn folder_swaps(data_dir: &Path) -> AppResult<Vec<FolderSwap>> {
    let pending = data_dir.join(PENDING_FILES_DIR);
    let covered: Vec<String> = serde_json::from_slice(&fs::read(pending.join(COVERED_FILE))?)?;
    covered
        .iter()
        .map(|dir| {
            if !archive::FILE_DIRECTORIES.contains(&dir.as_str()) {
                return Err(AppError::Internal(anyhow::anyhow!(
                    "the staged restore names a folder this version does not restore: {dir}"
                )));
            }
            Ok(FolderSwap {
                live: archive::join_relative(data_dir, dir)?,
                restored: archive::join_relative(&pending.join(FILES_SUBDIR), dir)?,
                aside: archive::join_relative(&data_dir.join(PREVIOUS_FILES_DIR), dir)?,
            })
        })
        .collect()
}

/// Moves one folder aside and the restored one in. `aside` existing means the first move was
/// done (it is created empty when there was no live folder), so this can run again after a power
/// cut at any point.
fn swap_in(s: &FolderSwap) -> AppResult<()> {
    if !s.aside.exists() {
        create_parent(&s.aside)?;
        if s.live.exists() {
            fs::rename(&s.live, &s.aside)?;
        } else {
            fs::create_dir_all(&s.aside)?;
        }
    }
    if s.restored.exists() {
        if s.live.exists() {
            return Err(AppError::Internal(anyhow::anyhow!(
                "restore: {} exists although it was moved aside",
                s.live.display()
            )));
        }
        create_parent(&s.live)?;
        fs::rename(&s.restored, &s.live)?;
    }
    Ok(())
}

/// Puts one folder back as it was before [`swap_in`]. Without `aside` the first move never
/// happened: `live` is still the user's own folder and stays where it is.
fn swap_back(s: &FolderSwap) -> AppResult<()> {
    if !s.aside.exists() {
        return Ok(());
    }
    if s.live.exists() {
        create_parent(&s.restored)?;
        fs::rename(&s.live, &s.restored)?;
    }
    fs::rename(&s.aside, &s.live)?;
    Ok(())
}

/// Puts every folder back; returns whether all of them went back.
fn swap_back_all(swaps: &[FolderSwap]) -> bool {
    let mut all_back = true;
    for s in swaps.iter().rev() {
        if let Err(e) = swap_back(s) {
            tracing::error!(folder = %s.live.display(), error = %e, "restore: a folder could not be put back");
            all_back = false;
        }
    }
    all_back
}

/// The replaced database's WAL/SHM, and where they wait while a restore is applied.
fn journal_pairs(live_db_path: &Path) -> Vec<(PathBuf, PathBuf)> {
    let previous = sibling(live_db_path, PREVIOUS_SUFFIX);
    ["-wal", "-shm"]
        .iter()
        .map(|suffix| (sibling(live_db_path, suffix), sibling(&previous, suffix)))
        .collect()
}

/// Puts back a database (and its journal) moved aside by a swap that stopped before the
/// restored database took its place.
fn put_back_replaced_database(live_db_path: &Path) -> AppResult<()> {
    let previous = sibling(live_db_path, PREVIOUS_SUFFIX);
    if !live_db_path.exists() && previous.exists() {
        fs::rename(&previous, live_db_path)?;
    }
    if live_db_path.exists() {
        for (live, aside) in journal_pairs(live_db_path) {
            if aside.exists() && !live.exists() {
                fs::rename(&aside, &live)?;
            }
        }
    }
    Ok(())
}

/// Swaps a staged restore into place. Must run before the database is opened.
///
/// Returns `true` when a restore was applied. On failure the original database and folders are
/// put back and the staged restore is kept so the error can be investigated. Without a staged
/// restore, what a finished or abandoned one left behind is removed.
pub fn apply_pending_restore(live_db_path: &Path) -> AppResult<bool> {
    let data_dir = data_dir_of(live_db_path)?;
    let pending = pending_restore_path(live_db_path);
    if !pending.exists() {
        // Leftovers of a restore applied before a power cut, or of a staging that never finished.
        for dir in [PENDING_FILES_DIR, PREVIOUS_FILES_DIR, STAGING_FILES_DIR] {
            if let Err(e) = remove_dir_if_present(&data_dir.join(dir)) {
                tracing::warn!(folder = dir, error = %e, "restore: a leftover folder could not be removed");
            }
        }
        for leftover in [
            sibling(live_db_path, SOURCE_SUFFIX),
            sibling(live_db_path, STAGING_SUFFIX),
            sibling(&sibling(live_db_path, STAGING_SUFFIX), ".rekeying"),
            sibling(&sibling(live_db_path, PREVIOUS_SUFFIX), "-wal"),
            sibling(&sibling(live_db_path, PREVIOUS_SUFFIX), "-shm"),
        ] {
            remove_file_if_present(&leftover).ok();
        }
        return Ok(false);
    }

    let swaps = if data_dir.join(PENDING_FILES_DIR).is_dir() {
        folder_swaps(data_dir)?
    } else {
        Vec::new()
    };
    for (done, s) in swaps.iter().enumerate() {
        if let Err(e) = swap_in(s) {
            swap_back_all(&swaps[..=done]);
            return Err(AppError::Internal(anyhow::anyhow!(
                "could not restore the files of {} (original files kept): {e}",
                s.live.display()
            )));
        }
    }

    let previous = sibling(live_db_path, PREVIOUS_SUFFIX);
    // The WAL/SHM belong to the replaced database: they move aside with it, before the restored
    // one arrives, so SQLite never replays them into the restored file.
    let journal = journal_pairs(live_db_path);
    // Resuming after a cut between moving the journal and moving the database: the journal
    // aside is still the live database's, so it goes back before stale copies are removed.
    if let Err(e) = put_back_replaced_database(live_db_path) {
        swap_back_all(&swaps);
        return Err(e);
    }
    let journal_back = || {
        for (live, aside) in &journal {
            if aside.exists() {
                fs::rename(aside, live).ok();
            }
        }
    };
    for path in std::iter::once(&previous).chain(journal.iter().map(|(_, aside)| aside)) {
        if path.exists() {
            fs::remove_file(path)?;
        }
    }
    let had_live = live_db_path.exists();
    if had_live {
        for (live, aside) in &journal {
            if live.exists() {
                if let Err(e) = fs::rename(live, aside) {
                    journal_back();
                    swap_back_all(&swaps);
                    return Err(e.into());
                }
            }
        }
        if let Err(e) = fs::rename(live_db_path, &previous) {
            journal_back();
            swap_back_all(&swaps);
            return Err(e.into());
        }
    }
    if let Err(e) = fs::rename(&pending, live_db_path) {
        if had_live {
            fs::rename(&previous, live_db_path).ok();
            journal_back();
        }
        swap_back_all(&swaps);
        return Err(AppError::Internal(anyhow::anyhow!(
            "could not apply the staged restore (original database and files kept): {e}"
        )));
    }
    // Without a live database there was nothing to move aside; a stray journal still must go.
    for stale in [sibling(live_db_path, "-wal"), sibling(live_db_path, "-shm")] {
        if stale.exists() {
            fs::remove_file(stale)?;
        }
    }
    // `stage_restore` wrote a safety backup (database and files): what was replaced is not needed.
    if had_live {
        fs::remove_file(&previous).ok();
        for (_, aside) in &journal {
            fs::remove_file(aside).ok();
        }
    }
    for dir in [PREVIOUS_FILES_DIR, PENDING_FILES_DIR] {
        if let Err(e) = remove_dir_if_present(&data_dir.join(dir)) {
            tracing::warn!(folder = dir, error = %e, "restore: the replaced files could not be removed");
        }
    }
    remove_file_if_present(&sibling(live_db_path, SOURCE_SUFFIX)).ok();
    tracing::warn!(
        event = "restore_applied",
        folders = swaps.len(),
        "database restored from backup"
    );
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    use sea_orm_migration::MigratorTrait;

    async fn migrated_encrypted_db(path: &Path, key: &DatabaseKey) -> DatabaseConnection {
        let db = crate::db::connect_sqlcipher(path, Some(key), true).await.unwrap();
        db.execute_unprepared("PRAGMA journal_mode=WAL;").await.unwrap();
        crate::migrations::Migrator::up(&db, None).await.unwrap();
        db
    }

    async fn marker(db: &DatabaseConnection) -> Option<String> {
        db.query_one(Statement::from_string(
            DbBackend::Sqlite,
            "SELECT note FROM restore_marker".to_string(),
        ))
        .await
        .ok()
        .flatten()
        .and_then(|r| r.try_get::<String>("", "note").ok())
    }

    #[tokio::test]
    async fn staged_restore_is_applied_at_next_open_and_safety_backup_is_kept() {
        let dir = tempfile::tempdir().unwrap();
        let live = dir.path().join("maintafox.db");
        let backup = dir.path().join("backup.db");
        let safety_dir = dir.path().join("backups");
        let key = DatabaseKey::generate();

        let db = migrated_encrypted_db(&live, &key).await;
        db.execute_unprepared("CREATE TABLE restore_marker (note TEXT); INSERT INTO restore_marker VALUES ('old');")
            .await
            .unwrap();
        crate::backup::run_manual_backup(
            &db,
            &backup.to_string_lossy(),
            crate::backup::TRIGGER_MANUAL,
            None,
            dir.path(),
            &key,
        )
        .await
        .unwrap();
        db.execute_unprepared("UPDATE restore_marker SET note = 'new';")
            .await
            .unwrap();

        let staged = stage_restore(
            &db,
            &live,
            &backup,
            &key,
            None,
            &safety_dir,
            Some(1),
            archive::no_progress(),
        )
        .await
        .unwrap();
        assert!(Path::new(&staged.safety_backup_path).is_file());
        assert!(pending_restore_path(&live).is_file());
        assert_eq!(
            marker(&db).await.as_deref(),
            Some("new"),
            "live DB untouched until restart"
        );
        db.close().await.unwrap();

        assert!(apply_pending_restore(&live).unwrap());
        assert!(!pending_restore_path(&live).exists());
        let reopened = crate::db::connect_sqlcipher(&live, Some(&key), false).await.unwrap();
        assert_eq!(marker(&reopened).await.as_deref(), Some("old"));
        reopened.close().await.unwrap();

        // The safety backup is an archive: its database is read out to be opened.
        let safety_db = dir.path().join("safety-check.db");
        archive::database_of(Path::new(&staged.safety_backup_path), &key, &safety_db);
        let safety = crate::db::connect_sqlcipher(&safety_db, Some(&key), false)
            .await
            .unwrap();
        assert_eq!(
            marker(&safety).await.as_deref(),
            Some("new"),
            "safety backup holds pre-restore data"
        );
        safety.close().await.unwrap();
    }

    #[tokio::test]
    async fn backup_with_unknown_migration_is_refused() {
        let dir = tempfile::tempdir().unwrap();
        let live = dir.path().join("maintafox.db");
        let backup = dir.path().join("backup.db");
        let key = DatabaseKey::generate();

        let db = migrated_encrypted_db(&live, &key).await;
        db.execute_unprepared(
            "INSERT INTO seaql_migrations (version, applied_at) VALUES ('m29990101_000001_from_the_future', 0);",
        )
        .await
        .unwrap();
        crate::backup::run_manual_backup(
            &db,
            &backup.to_string_lossy(),
            crate::backup::TRIGGER_MANUAL,
            None,
            dir.path(),
            &key,
        )
        .await
        .unwrap();
        db.execute_unprepared("DELETE FROM seaql_migrations WHERE version LIKE 'm2999%';")
            .await
            .unwrap();

        let err = stage_restore(
            &db,
            &live,
            &backup,
            &key,
            None,
            &dir.path().join("backups"),
            None,
            archive::no_progress(),
        )
        .await
        .unwrap_err();
        assert!(format!("{err:?}").contains("newer Maintafox version"), "{err:?}");
        assert!(!pending_restore_path(&live).exists());
        db.close().await.unwrap();
    }

    #[tokio::test]
    async fn backup_encrypted_with_another_key_is_refused() {
        let dir = tempfile::tempdir().unwrap();
        let live = dir.path().join("maintafox.db");
        let foreign = dir.path().join("foreign.db");
        let key = DatabaseKey::generate();

        let other = migrated_encrypted_db(&foreign, &DatabaseKey::generate()).await;
        other.close().await.unwrap();
        let db = migrated_encrypted_db(&live, &key).await;

        let err = stage_restore(
            &db,
            &live,
            &foreign,
            &key,
            None,
            &dir.path().join("backups"),
            None,
            archive::no_progress(),
        )
        .await
        .unwrap_err();
        assert!(format!("{err:?}").contains("integrity check"), "{err:?}");
        assert!(!pending_restore_path(&live).exists());
        db.close().await.unwrap();
    }

    /// Two checks started together (same second) used to share one temp copy named after the
    /// timestamp: one overwrote or deleted the other's file (CI on Linux).
    #[tokio::test]
    async fn concurrent_backup_checks_do_not_share_their_temp_copy() {
        let dir = tempfile::tempdir().unwrap();
        let key = DatabaseKey::generate();
        let db = migrated_encrypted_db(&dir.path().join("maintafox.db"), &key).await;
        let a = dir.path().join("a.db");
        let b = dir.path().join("b.db");
        for p in [&a, &b] {
            crate::backup::run_manual_backup(
                &db,
                &p.to_string_lossy(),
                crate::backup::TRIGGER_MANUAL,
                None,
                dir.path(),
                &key,
            )
            .await
            .unwrap();
        }
        let (a, b) = (a.to_string_lossy().to_string(), b.to_string_lossy().to_string());
        for _ in 0..3 {
            let (ra, rb) = tokio::join!(
                crate::backup::validate_backup_file(&db, &a, Some(&key), archive::no_progress()),
                crate::backup::validate_backup_file(&db, &b, Some(&key), archive::no_progress()),
            );
            let (ra, rb) = (ra.unwrap(), rb.unwrap());
            assert!(ra.integrity_ok, "{}", ra.integrity_check_output);
            assert!(rb.integrity_ok, "{}", rb.integrity_check_output);
        }
        db.close().await.unwrap();
    }

    fn put(data: &Path, rel: &str, bytes: &[u8]) {
        let p = data.join(rel);
        fs::create_dir_all(p.parent().unwrap()).unwrap();
        fs::write(p, bytes).unwrap();
    }

    /// Relative path -> content of every file under the covered folders.
    fn plant_files(data: &Path) -> std::collections::BTreeMap<String, Vec<u8>> {
        archive::scan_files(data)
            .unwrap()
            .files
            .into_iter()
            .map(|f| (f.relative, fs::read(f.absolute).unwrap()))
            .collect()
    }

    fn leftovers(data: &Path, live: &Path) -> Vec<String> {
        let mut found: Vec<String> = [STAGING_FILES_DIR, PENDING_FILES_DIR, PREVIOUS_FILES_DIR]
            .iter()
            .filter(|d| data.join(d).exists())
            .map(|d| (*d).to_string())
            .collect();
        for suffix in [STAGING_SUFFIX, PENDING_SUFFIX, SOURCE_SUFFIX, PREVIOUS_SUFFIX] {
            if sibling(live, suffix).exists() {
                found.push(suffix.to_string());
            }
        }
        found
    }

    /// An archive brings back the database and the files as they were at the backup, together:
    /// files added since are gone, files deleted since are back, folders that were empty in the
    /// backup are emptied. The safety backup holds the state before the restore, files included.
    #[tokio::test]
    async fn an_archive_restores_the_files_together_with_the_database() {
        let dir = tempfile::tempdir().unwrap();
        let data = dir.path();
        let live = data.join("maintafox.db");
        let backup = data.join("backups").join("backup.mfxbackup");
        let safety_dir = data.join("backups");
        let key = DatabaseKey::generate();

        let db = migrated_encrypted_db(&live, &key).await;
        db.execute_unprepared("CREATE TABLE restore_marker (note TEXT); INSERT INTO restore_marker VALUES ('old');")
            .await
            .unwrap();
        put(data, "wo_attachments/1/a-report.pdf", b"report at backup time");
        put(data, "reports/artifacts/monthly.pdf", b"monthly");
        put(data, "logs/app.log", b"log");
        crate::backup::run_manual_backup(
            &db,
            &backup.to_string_lossy(),
            crate::backup::TRIGGER_MANUAL,
            None,
            data,
            &key,
        )
        .await
        .unwrap();
        let at_backup = plant_files(data);

        db.execute_unprepared("UPDATE restore_marker SET note = 'new';")
            .await
            .unwrap();
        fs::remove_file(data.join("wo_attachments/1/a-report.pdf")).unwrap();
        put(data, "wo_attachments/2/b-added.pdf", b"added later");
        put(data, "asset_photos/7/p.jpg", b"photo added later");
        let before_restore = plant_files(data);

        let staged = stage_restore(
            &db,
            &live,
            &backup,
            &key,
            None,
            &safety_dir,
            Some(1),
            archive::no_progress(),
        )
        .await
        .unwrap();
        assert!(pending_restore_path(&live).is_file());
        assert!(data.join(PENDING_FILES_DIR).is_dir());
        assert!(staged_restore_source_matches(&live, &crate::backup::file_sha256(&backup).unwrap()).unwrap());
        assert!(
            !staged_restore_source_matches(
                &live,
                &crate::backup::file_sha256(&pending_restore_path(&live)).unwrap()
            )
            .unwrap(),
            "the updater compares with the backup file, not with the staged database"
        );
        assert_eq!(
            plant_files(data),
            before_restore,
            "nothing live changes before the restart"
        );
        assert_eq!(marker(&db).await.as_deref(), Some("new"));

        // The safety backup holds the database and the files as they were before the restore.
        // Checked against the database it was recorded in: the restore replaces that record.
        let check =
            crate::backup::validate_backup_file(&db, &staged.safety_backup_path, Some(&key), archive::no_progress())
                .await
                .unwrap();
        assert_eq!(check.format, crate::backup::BACKUP_FORMAT_ARCHIVE);
        assert!(check.integrity_ok && check.checksum_match);
        assert_eq!(check.file_count as usize, before_restore.len());
        db.close().await.unwrap();

        assert!(apply_pending_restore(&live).unwrap());
        assert_eq!(plant_files(data), at_backup);
        assert!(!data.join("asset_photos/7").exists());
        assert_eq!(
            fs::read(data.join("logs/app.log")).unwrap(),
            b"log",
            "not a covered folder"
        );
        assert_eq!(leftovers(data, &live), Vec::<String>::new());
        let reopened = crate::db::connect_sqlcipher(&live, Some(&key), false).await.unwrap();
        assert_eq!(marker(&reopened).await.as_deref(), Some("old"));
        reopened.close().await.unwrap();
    }

    /// A backup made before archives (the database file alone) still restores: the database
    /// comes back, the files on this PC stay as they are.
    #[tokio::test]
    async fn a_database_only_backup_restores_the_database_and_keeps_the_files() {
        let dir = tempfile::tempdir().unwrap();
        let data = dir.path();
        let live = data.join("maintafox.db");
        let old_backup = data.join("maintafox-2026-11-01.db");
        let key = DatabaseKey::generate();

        let db = migrated_encrypted_db(&live, &key).await;
        db.execute_unprepared("CREATE TABLE restore_marker (note TEXT); INSERT INTO restore_marker VALUES ('old');")
            .await
            .unwrap();
        // What earlier versions wrote: a VACUUM INTO copy, encrypted with the same key.
        db.execute_unprepared(&format!(
            "VACUUM INTO '{}'",
            old_backup.to_string_lossy().replace('\'', "''")
        ))
        .await
        .unwrap();
        db.execute_unprepared("UPDATE restore_marker SET note = 'new';")
            .await
            .unwrap();
        put(data, "wo_attachments/1/a.pdf", b"kept");

        let check =
            crate::backup::validate_backup_file(&db, &old_backup.to_string_lossy(), Some(&key), archive::no_progress())
                .await
                .unwrap();
        assert_eq!(check.format, crate::backup::BACKUP_FORMAT_DATABASE_ONLY);
        assert!(check.integrity_ok);
        assert_eq!(check.file_count, 0);

        stage_restore(
            &db,
            &live,
            &old_backup,
            &key,
            None,
            &data.join("backups"),
            None,
            archive::no_progress(),
        )
        .await
        .unwrap();
        assert!(!data.join(PENDING_FILES_DIR).exists());
        db.close().await.unwrap();
        assert!(apply_pending_restore(&live).unwrap());
        assert_eq!(fs::read(data.join("wo_attachments/1/a.pdf")).unwrap(), b"kept");
        let reopened = crate::db::connect_sqlcipher(&live, Some(&key), false).await.unwrap();
        assert_eq!(marker(&reopened).await.as_deref(), Some("old"));
        reopened.close().await.unwrap();
        assert_eq!(leftovers(data, &live), Vec::<String>::new());
    }

    /// A damaged archive is refused before anything is staged or saved, and leaves nothing behind.
    #[tokio::test]
    async fn a_damaged_archive_is_refused_and_nothing_is_staged() {
        let dir = tempfile::tempdir().unwrap();
        let data = dir.path();
        let live = data.join("maintafox.db");
        let backup = data.join("b.mfxbackup");
        let key = DatabaseKey::generate();
        let db = migrated_encrypted_db(&live, &key).await;
        put(data, "di_attachments/4/x.jpg", &vec![9u8; 50_000]);
        crate::backup::run_manual_backup(&db, &backup.to_string_lossy(), "manual", None, data, &key)
            .await
            .unwrap();
        let mut bytes = fs::read(&backup).unwrap();
        let middle = bytes.len() / 2;
        bytes[middle] ^= 0xff;
        fs::write(&backup, bytes).unwrap();

        let err = stage_restore(
            &db,
            &live,
            &backup,
            &key,
            None,
            &data.join("backups"),
            None,
            archive::no_progress(),
        )
        .await
        .unwrap_err();
        assert!(format!("{err:?}").contains("GATE_BACKUP_DAMAGED"), "{err:?}");
        assert_eq!(leftovers(data, &live), Vec::<String>::new());
        assert!(!data.join("backups").exists(), "no safety backup for a refused restore");
        assert!(crate::backup::validate_backup_file(
            &db,
            &backup.to_string_lossy(),
            Some(&key),
            archive::no_progress()
        )
        .await
        .is_err());
        let other = DatabaseKey::generate();
        let err = stage_restore(
            &db,
            &live,
            &backup,
            &other,
            None,
            &data.join("backups"),
            None,
            archive::no_progress(),
        )
        .await
        .unwrap_err();
        assert!(format!("{err:?}").contains("GATE_BACKUP_OTHER_KEY"), "{err:?}");
        db.close().await.unwrap();
    }

    async fn staged_archive(dir: &Path) -> (PathBuf, DatabaseKey) {
        let live = dir.join("maintafox.db");
        let backup = dir.join("b.mfxbackup");
        let key = DatabaseKey::generate();
        let db = migrated_encrypted_db(&live, &key).await;
        put(dir, "wo_attachments/1/at-backup.pdf", b"backup");
        put(dir, "reports/artifacts/at-backup.pdf", b"backup");
        crate::backup::run_manual_backup(&db, &backup.to_string_lossy(), "manual", None, dir, &key)
            .await
            .unwrap();
        fs::remove_dir_all(dir.join("wo_attachments")).unwrap();
        put(dir, "wo_attachments/1/later.pdf", b"later");
        put(dir, "di_attachments/1/later.pdf", b"later");
        stage_restore(
            &db,
            &live,
            &backup,
            &key,
            None,
            &dir.join("backups"),
            None,
            archive::no_progress(),
        )
        .await
        .unwrap();
        db.close().await.unwrap();
        (live, key)
    }

    /// After a power cut part-way through the swap, the next start finishes it.
    #[tokio::test]
    async fn an_interrupted_swap_finishes_at_the_next_start() {
        let dir = tempfile::tempdir().unwrap();
        let data = dir.path();
        let (live, key) = staged_archive(data).await;
        let swaps = folder_swaps(data).unwrap();
        // The cut: first folder done, second moved aside only.
        swap_in(&swaps[0]).unwrap();
        create_parent(&swaps[1].aside).unwrap();
        fs::rename(&swaps[1].live, &swaps[1].aside).unwrap();

        assert!(apply_pending_restore(&live).unwrap());
        let files: Vec<String> = plant_files(data).into_keys().collect();
        assert_eq!(
            files,
            ["reports/artifacts/at-backup.pdf", "wo_attachments/1/at-backup.pdf"]
        );
        assert_eq!(leftovers(data, &live), Vec::<String>::new());
        crate::db::connect_sqlcipher(&live, Some(&key), false)
            .await
            .unwrap()
            .close()
            .await
            .unwrap();
    }

    /// A staged restore cancelled after its swap stopped half-way puts the current folders back
    /// before anything is deleted.
    #[tokio::test]
    async fn cancelling_a_half_done_swap_keeps_the_current_files() {
        let dir = tempfile::tempdir().unwrap();
        let data = dir.path();
        let (live, _key) = staged_archive(data).await;
        let before = plant_files(data);
        let swaps = folder_swaps(data).unwrap();
        swap_in(&swaps[0]).unwrap();

        assert!(cancel_pending_restore(&live).unwrap());
        assert_eq!(plant_files(data), before);
        assert_eq!(leftovers(data, &live), Vec::<String>::new());
    }

    /// A cut after the database was moved aside, then a cancel: the database goes back in place.
    #[tokio::test]
    async fn cancelling_after_the_database_was_moved_aside_puts_it_back() {
        let dir = tempfile::tempdir().unwrap();
        let data = dir.path();
        let (live, key) = staged_archive(data).await;
        let live_db_before = fs::read(&live).unwrap();
        fs::rename(&live, sibling(&live, PREVIOUS_SUFFIX)).unwrap();

        assert!(cancel_pending_restore(&live).unwrap());
        assert_eq!(fs::read(&live).unwrap(), live_db_before);
        crate::db::connect_sqlcipher(&live, Some(&key), false)
            .await
            .unwrap()
            .close()
            .await
            .unwrap();
    }

    /// The replaced database's WAL never meets the restored database.
    #[tokio::test]
    async fn the_old_journal_is_not_replayed_into_the_restored_database() {
        let dir = tempfile::tempdir().unwrap();
        let data = dir.path();
        let (live, key) = staged_archive(data).await;
        fs::write(sibling(&live, "-wal"), b"not a journal of the restored database").unwrap();
        fs::write(sibling(&live, "-shm"), b"shm").unwrap();

        assert!(apply_pending_restore(&live).unwrap());
        for suffix in ["-wal", "-shm"] {
            assert!(!sibling(&live, suffix).exists(), "{suffix}");
            assert!(!sibling(&sibling(&live, PREVIOUS_SUFFIX), suffix).exists(), "{suffix}");
        }
        crate::db::connect_sqlcipher(&live, Some(&key), false)
            .await
            .unwrap()
            .close()
            .await
            .unwrap();
    }

    /// A folder that cannot be swapped puts every folder back and keeps the staged restore.
    #[tokio::test]
    async fn a_failed_swap_puts_everything_back() {
        let dir = tempfile::tempdir().unwrap();
        let data = dir.path();
        let (live, _key) = staged_archive(data).await;
        let before = plant_files(data);
        let live_db_before = fs::read(&live).unwrap();
        // `reports` is a file: the restored `reports/artifacts` cannot be put in place.
        fs::remove_dir_all(data.join("reports")).unwrap();
        fs::write(data.join("reports"), b"in the way").unwrap();
        let before: std::collections::BTreeMap<_, _> =
            before.into_iter().filter(|(k, _)| !k.starts_with("reports/")).collect();

        let err = apply_pending_restore(&live).unwrap_err();
        assert!(format!("{err:?}").contains("original files kept"), "{err:?}");
        assert_eq!(plant_files(data), before);
        assert_eq!(fs::read(&live).unwrap(), live_db_before);
        assert!(pending_restore_path(&live).is_file(), "kept for investigation");
        assert!(!data.join(PREVIOUS_FILES_DIR).join("wo_attachments").exists());
    }

    /// A new PC after a failure: the backup was made with the old PC's key. With the old PC's
    /// recovery key the restore works, and the restored database opens with this PC's key.
    #[tokio::test]
    async fn a_backup_from_another_pc_restores_with_its_recovery_key() {
        let old_pc = tempfile::tempdir().unwrap();
        let new_pc = tempfile::tempdir().unwrap();
        let old_key = DatabaseKey::generate();
        let new_key = DatabaseKey::generate();
        let old_db = migrated_encrypted_db(&old_pc.path().join("maintafox.db"), &old_key).await;
        old_db
            .execute_unprepared(
                "CREATE TABLE restore_marker (note TEXT); INSERT INTO restore_marker VALUES ('old pc');",
            )
            .await
            .unwrap();
        put(old_pc.path(), "library_documents/sops/x-sop.pdf", b"procedure");
        let backup = old_pc.path().join("b.mfxbackup");
        crate::backup::run_manual_backup(
            &old_db,
            &backup.to_string_lossy(),
            "manual",
            None,
            old_pc.path(),
            &old_key,
        )
        .await
        .unwrap();
        old_db.close().await.unwrap();

        let live = new_pc.path().join("maintafox.db");
        let db = migrated_encrypted_db(&live, &new_key).await;
        let err = stage_restore(
            &db,
            &live,
            &backup,
            &new_key,
            None,
            &new_pc.path().join("backups"),
            None,
            archive::no_progress(),
        )
        .await
        .unwrap_err();
        assert!(format!("{err:?}").contains("GATE_BACKUP_OTHER_KEY"), "{err:?}");
        stage_restore(
            &db,
            &live,
            &backup,
            &new_key,
            Some(&old_key),
            &new_pc.path().join("backups"),
            None,
            archive::no_progress(),
        )
        .await
        .unwrap();
        db.close().await.unwrap();

        assert!(apply_pending_restore(&live).unwrap());
        assert_eq!(
            fs::read(new_pc.path().join("library_documents/sops/x-sop.pdf")).unwrap(),
            b"procedure"
        );
        let reopened = crate::db::connect_sqlcipher(&live, Some(&new_key), false)
            .await
            .unwrap();
        assert_eq!(marker(&reopened).await.as_deref(), Some("old pc"));
        reopened.close().await.unwrap();
        assert!(crate::db::encryption::verify_key_opens(&live, &old_key).await.is_err());
    }

    /// Cancelling removes every part of a staged restore.
    #[tokio::test]
    async fn cancelling_removes_the_staged_files_too() {
        let dir = tempfile::tempdir().unwrap();
        let (live, _key) = staged_archive(dir.path()).await;
        assert!(cancel_pending_restore(&live).unwrap());
        assert_eq!(leftovers(dir.path(), &live), Vec::<String>::new());
        assert!(!cancel_pending_restore(&live).unwrap());
    }

    #[test]
    fn no_pending_file_is_a_no_op() {
        let dir = tempfile::tempdir().unwrap();
        let live = dir.path().join("maintafox.db");
        fs::write(&live, b"current").unwrap();
        assert!(!apply_pending_restore(&live).unwrap());
        assert_eq!(fs::read(&live).unwrap(), b"current");
    }

    #[test]
    fn pending_file_replaces_live_and_stale_wal_is_removed() {
        let dir = tempfile::tempdir().unwrap();
        let live = dir.path().join("maintafox.db");
        fs::write(&live, b"current").unwrap();
        fs::write(sibling(&live, "-wal"), b"old wal").unwrap();
        fs::write(pending_restore_path(&live), b"restored").unwrap();

        assert!(apply_pending_restore(&live).unwrap());
        assert_eq!(fs::read(&live).unwrap(), b"restored");
        assert!(!sibling(&live, "-wal").exists());
        assert!(!sibling(&live, PREVIOUS_SUFFIX).exists());
    }
}
