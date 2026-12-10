//! Backup archive, format v1: the database and the plant's files (work-order and work-request
//! attachments, equipment and personnel photos, inspection evidence, library documents, the
//! document logo, generated report files) in one encrypted file. A backup and its restore always
//! cover the database and these files together.
//!
//! Layout:
//! - Header, `HEADER_LEN` bytes, not encrypted: `MAGIC` (16) | format version u16 LE | flags u16
//!   (0) | chunk size u32 LE | salt (32, random for each archive) | key check (16).
//! - Body: one AES-256-GCM stream (`ring`) cut into chunks of `chunk size` plaintext bytes, each
//!   sealed with its 16-byte tag. Nonce = chunk counter (u64 BE) | 0 0 0 | last-chunk flag; the
//!   header is the associated data of every chunk. Every chunk is full except the last one, which is
//!   shorter (possibly empty) and flagged: a changed, removed, reordered, truncated or appended
//!   chunk is refused, and so is a changed header.
//! - Keys: HKDF-SHA256 of this installation's database key with the archive's salt (one key for the
//!   content, one for the key check). The database inside is the `VACUUM INTO` copy, itself
//!   SQLCipher-encrypted with the database key. The same database key, or its recovery key on
//!   another PC, opens both, exactly as for the database-only backups of earlier versions.
//! - Plaintext stream: one `DATABASE` record (size u64 + bytes), then one `FILE` record per file
//!   (path length u16, UTF-8 path with `/`, size u64, bytes), then one `MANIFEST` record (length
//!   u32, then JSON) listing the database and every file with its size and SHA-256, the folders the
//!   archive covers and the files that could not be read. Nothing may follow the manifest.
//!
//! Reading checks everything before anything is used: the key, every chunk, every record against
//! the manifest, and that every path is a plain relative path inside one of the covered folders.

use std::collections::HashSet;
use std::fs::{self, File};
use std::io::{self, BufReader, BufWriter, Read, Write};
use std::path::{Component, Path, PathBuf};
use std::sync::Arc;

use rand::RngCore;
use ring::aead::{Aad, LessSafeKey, Nonce, UnboundKey, AES_256_GCM};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::db::encryption::DatabaseKey;
use crate::errors::{AppError, AppResult};

/// File extension of backup archives.
pub const ARCHIVE_EXTENSION: &str = "mfxbackup";
/// First bytes of every archive. A database-only backup (SQLCipher) starts with a random salt.
pub const MAGIC: &[u8; 16] = b"MAINTAFOX-BACKUP";
pub const FORMAT_VERSION: u16 = 1;
const FORMAT_NAME: &str = "maintafox-backup";
/// Name of the database inside the archive (its manifest entry).
const DATABASE_ENTRY: &str = "maintafox.db";

const CHUNK_SIZE: usize = 1 << 20;
const MIN_CHUNK_SIZE: usize = 4 << 10;
const MAX_CHUNK_SIZE: usize = 16 << 20;
const TAG_LEN: usize = 16;
const SALT_LEN: usize = 32;
const CHECK_LEN: usize = 16;
pub const HEADER_LEN: usize = 16 + 2 + 2 + 4 + SALT_LEN + CHECK_LEN;
const MAX_PATH_LEN: usize = 1024;
const MAX_MANIFEST_LEN: usize = 256 << 20;
const COPY_BUFFER: usize = 256 << 10;

const CONTENT_KEY_INFO: &[u8] = b"maintafox backup archive v1: content key";
const KEY_CHECK_INFO: &[u8] = b"maintafox backup archive v1: key check";

const RECORD_DATABASE: u8 = 1;
const RECORD_FILE: u8 = 2;
const RECORD_MANIFEST: u8 = 3;

/// Folders of the application data folder whose files belong to the plant's records, relative,
/// with `/`. Every file the application stores for a record lives in one of them (guarded by
/// `tests::every_stored_file_folder_is_backed_up`); the database, logs, backups and window
/// settings are not here.
pub const FILE_DIRECTORIES: &[&str] = &[
    "wo_attachments",
    "di_attachments",
    "asset_photos",
    "library_documents",
    "msg_attachments",
    "personnel_photos",
    "inspection_evidence",
    "tenant_branding",
    "reports/artifacts",
];

// ─── Errors ───────────────────────────────────────────────────────────────────

fn damaged(why: &str) -> AppError {
    AppError::ValidationFailed(vec![format!(
        "GATE_BACKUP_DAMAGED: the backup file is damaged or incomplete ({why}); it cannot be used"
    )])
}

fn other_key() -> AppError {
    AppError::ValidationFailed(vec![
        "GATE_BACKUP_OTHER_KEY: this backup was made by another Maintafox installation (another database key); \
         restore its recovery key on this PC first"
            .to_string(),
    ])
}

fn format_newer(detail: &str) -> AppError {
    AppError::ValidationFailed(vec![format!(
        "GATE_BACKUP_FORMAT_NEWER: this backup was made by a newer Maintafox version ({detail}); update the \
         application before using it"
    )])
}

fn internal(what: &str) -> AppError {
    AppError::Internal(anyhow::anyhow!("backup archive: {what}"))
}

// ─── Progress ─────────────────────────────────────────────────────────────────

/// Progress of a backup, a check or a restore, for the window (`backup://progress`).
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct BackupProgress {
    /// `backup`, `check` or `restore`.
    pub operation: &'static str,
    /// `database` (copy of the database), `files` (writing the archive), `reading` (reading and
    /// checking an archive). The safety backup before a restore reports as a `backup`.
    pub phase: &'static str,
    pub done_bytes: u64,
    pub total_bytes: u64,
}

pub type ProgressSink = Arc<dyn Fn(BackupProgress) + Send + Sync>;

pub fn no_progress() -> ProgressSink {
    Arc::new(|_| {})
}

/// Reports progress at most every `STEP` bytes, plus the start and the end of a phase.
pub struct Meter {
    sink: ProgressSink,
    operation: &'static str,
    phase: &'static str,
    done: u64,
    total: u64,
    reported: u64,
}

impl Meter {
    const STEP: u64 = 8 << 20;

    pub fn new(sink: ProgressSink, operation: &'static str) -> Self {
        Self {
            sink,
            operation,
            phase: "database",
            done: 0,
            total: 0,
            reported: 0,
        }
    }

    pub fn phase(&mut self, phase: &'static str, total: u64) {
        self.phase = phase;
        self.done = 0;
        self.total = total;
        self.reported = 0;
        self.emit();
    }

    fn advance(&mut self, bytes: u64) {
        self.done = self.done.saturating_add(bytes);
        if self.done - self.reported >= Self::STEP {
            self.reported = self.done;
            self.emit();
        }
    }

    pub fn finish_phase(&mut self) {
        self.done = self.done.max(self.total);
        self.emit();
    }

    fn emit(&self) {
        (self.sink)(BackupProgress {
            operation: self.operation,
            phase: self.phase,
            done_bytes: self.done,
            total_bytes: self.total,
        });
    }
}

// ─── Manifest ─────────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ManifestEntry {
    pub path: String,
    pub size: u64,
    pub sha256: String,
}

/// A file that was in a covered folder but is not in the archive, and why.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct SkippedFile {
    pub path: String,
    pub reason: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ArchiveManifest {
    pub format: String,
    pub format_version: u16,
    pub created_at: String,
    pub app_version: String,
    pub trigger: String,
    pub db_schema_version: i64,
    pub database: ManifestEntry,
    /// Folders the archive covers: a restore replaces exactly these folders.
    pub directories: Vec<String>,
    pub files: Vec<ManifestEntry>,
    pub skipped: Vec<SkippedFile>,
}

impl ArchiveManifest {
    pub fn files_bytes(&self) -> u64 {
        self.files.iter().map(|f| f.size).sum()
    }
}

/// What the writer is told about the backup (the manifest's descriptive fields).
pub struct ArchiveMeta {
    pub created_at: String,
    pub app_version: String,
    pub trigger: String,
    pub db_schema_version: i64,
}

// ─── Paths ────────────────────────────────────────────────────────────────────

/// `relative` (with `/`) as plain path components: no root, drive, `.`, `..`, empty part,
/// backslash, colon or NUL, at most `MAX_PATH_LEN` bytes. `None` otherwise.
fn plain_components(relative: &str) -> Option<Vec<&str>> {
    if relative.is_empty() || relative.len() > MAX_PATH_LEN || relative.contains(['\\', ':', '\0']) {
        return None;
    }
    let parts: Vec<&str> = relative.split('/').collect();
    let plain = parts.iter().all(|p| {
        !p.is_empty() && *p != "." && *p != ".." && Path::new(p).components().all(|c| matches!(c, Component::Normal(_)))
    });
    plain.then_some(parts)
}

/// The covered folder `relative` lies in (it must name a file below the folder), if any.
fn covering_directory<'a>(relative: &str, directories: &[&'a str]) -> Option<&'a str> {
    plain_components(relative)?;
    directories.iter().copied().find(|dir| {
        relative
            .strip_prefix(dir)
            .and_then(|rest| rest.strip_prefix('/'))
            .is_some_and(|rest| !rest.is_empty())
    })
}

/// `data_dir` joined with a checked relative path.
pub fn join_relative(root: &Path, relative: &str) -> AppResult<PathBuf> {
    let parts = plain_components(relative).ok_or_else(|| damaged("a file name is not a plain relative path"))?;
    let mut out = root.to_path_buf();
    for part in parts {
        out.push(part);
    }
    Ok(out)
}

// ─── Files to back up ─────────────────────────────────────────────────────────

pub struct FileToArchive {
    pub relative: String,
    pub absolute: PathBuf,
    pub size: u64,
}

pub struct FileScan {
    pub files: Vec<FileToArchive>,
    pub skipped: Vec<SkippedFile>,
    pub total_bytes: u64,
}

/// Lists the files of every covered folder under `data_dir`, sorted. Links and other special
/// entries are not followed and are listed as skipped, with names that are not portable.
pub fn scan_files(data_dir: &Path) -> AppResult<FileScan> {
    let mut scan = FileScan {
        files: Vec::new(),
        skipped: Vec::new(),
        total_bytes: 0,
    };
    for dir in FILE_DIRECTORIES {
        let root = join_relative(data_dir, dir)?;
        match fs::symlink_metadata(&root) {
            Ok(meta) if meta.is_dir() => {}
            Ok(_) => {
                scan.skipped.push(SkippedFile {
                    path: (*dir).to_string(),
                    reason: "not a folder".to_string(),
                });
                continue;
            }
            // Missing, or a file stands where a parent folder should be.
            Err(_) if !root.exists() => continue,
            Err(e) => return Err(e.into()),
        }
        let mut stack = vec![(root, (*dir).to_string())];
        while let Some((folder, relative_folder)) = stack.pop() {
            let mut entries: Vec<fs::DirEntry> = fs::read_dir(&folder)?.collect::<Result<_, _>>()?;
            entries.sort_by_key(fs::DirEntry::file_name);
            for entry in entries {
                let name = entry.file_name();
                let Some(name) = name.to_str() else {
                    scan.skipped.push(SkippedFile {
                        path: format!("{relative_folder}/{}", name.to_string_lossy()),
                        reason: "the file name is not valid Unicode".to_string(),
                    });
                    continue;
                };
                let relative = format!("{relative_folder}/{name}");
                if plain_components(&relative).is_none() {
                    scan.skipped.push(SkippedFile {
                        path: relative,
                        reason: "the file name cannot be stored on every system".to_string(),
                    });
                    continue;
                }
                let meta = match entry.metadata() {
                    Ok(meta) => meta,
                    Err(e) if e.kind() == io::ErrorKind::NotFound => {
                        scan.skipped.push(SkippedFile {
                            path: relative,
                            reason: "removed while the backup was running".to_string(),
                        });
                        continue;
                    }
                    Err(e) => return Err(e.into()),
                };
                if meta.is_dir() {
                    stack.push((entry.path(), relative));
                } else if meta.is_file() {
                    scan.total_bytes = scan.total_bytes.saturating_add(meta.len());
                    scan.files.push(FileToArchive {
                        relative,
                        absolute: entry.path(),
                        size: meta.len(),
                    });
                } else {
                    scan.skipped.push(SkippedFile {
                        path: relative,
                        reason: "a link or special file, not a plain file".to_string(),
                    });
                }
            }
        }
    }
    scan.files.sort_by(|a, b| a.relative.cmp(&b.relative));
    Ok(scan)
}

// ─── Keys and chunks ──────────────────────────────────────────────────────────

fn content_key(key: &DatabaseKey, salt: &[u8]) -> AppResult<LessSafeKey> {
    let bytes = key.derive_subkey(salt, CONTENT_KEY_INFO)?;
    let unbound = UnboundKey::new(&AES_256_GCM, &bytes).map_err(|_| internal("AES-256-GCM key"))?;
    Ok(LessSafeKey::new(unbound))
}

fn key_check(key: &DatabaseKey, salt: &[u8]) -> AppResult<[u8; CHECK_LEN]> {
    let bytes = key.derive_subkey(salt, KEY_CHECK_INFO)?;
    let mut out = [0u8; CHECK_LEN];
    out.copy_from_slice(&bytes[..CHECK_LEN]);
    Ok(out)
}

fn chunk_nonce(counter: u64, last: bool) -> Nonce {
    let mut n = [0u8; 12];
    n[..8].copy_from_slice(&counter.to_be_bytes());
    n[11] = u8::from(last);
    Nonce::assume_unique_for_key(n)
}

fn build_header(chunk_size: usize, salt: &[u8; SALT_LEN], check: &[u8; CHECK_LEN]) -> AppResult<[u8; HEADER_LEN]> {
    let mut h = [0u8; HEADER_LEN];
    h[..16].copy_from_slice(MAGIC);
    h[16..18].copy_from_slice(&FORMAT_VERSION.to_le_bytes());
    // 18..20: flags, 0.
    let chunk = u32::try_from(chunk_size).map_err(|_| internal("chunk size"))?;
    h[20..24].copy_from_slice(&chunk.to_le_bytes());
    h[24..24 + SALT_LEN].copy_from_slice(salt);
    h[24 + SALT_LEN..].copy_from_slice(check);
    Ok(h)
}

/// Reads until `buf` is full or the input ends; returns the bytes read.
fn read_full(input: &mut impl Read, buf: &mut [u8]) -> io::Result<usize> {
    let mut filled = 0;
    while filled < buf.len() {
        match input.read(&mut buf[filled..]) {
            Ok(0) => break,
            Ok(n) => filled += n,
            Err(e) if e.kind() == io::ErrorKind::Interrupted => {}
            Err(e) => return Err(e),
        }
    }
    Ok(filled)
}

/// SHA-256 and size of everything written through it.
struct HashingWriter<W: Write> {
    inner: W,
    hasher: Sha256,
    written: u64,
}

impl<W: Write> Write for HashingWriter<W> {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        let n = self.inner.write(buf)?;
        self.hasher.update(&buf[..n]);
        self.written += n as u64;
        Ok(n)
    }
    fn flush(&mut self) -> io::Result<()> {
        self.inner.flush()
    }
}

/// SHA-256 and size of everything read through it, with progress.
struct HashingReader<'m, R: Read> {
    inner: R,
    hasher: Sha256,
    read: u64,
    meter: &'m mut Meter,
}

impl<R: Read> Read for HashingReader<'_, R> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        let n = self.inner.read(buf)?;
        self.hasher.update(&buf[..n]);
        self.read += n as u64;
        self.meter.advance(n as u64);
        Ok(n)
    }
}

/// Encrypts a byte stream into chunks.
struct SealWriter<W: Write> {
    out: W,
    key: LessSafeKey,
    aad: [u8; HEADER_LEN],
    chunk_size: usize,
    counter: u64,
    buf: Vec<u8>,
}

impl<W: Write> SealWriter<W> {
    fn new(out: W, key: LessSafeKey, aad: [u8; HEADER_LEN], chunk_size: usize) -> Self {
        Self {
            out,
            key,
            aad,
            chunk_size,
            counter: 0,
            buf: Vec::with_capacity(chunk_size + TAG_LEN),
        }
    }

    fn put(&mut self, mut data: &[u8]) -> AppResult<()> {
        while !data.is_empty() {
            let n = (self.chunk_size - self.buf.len()).min(data.len());
            self.buf.extend_from_slice(&data[..n]);
            data = &data[n..];
            if self.buf.len() == self.chunk_size {
                self.seal(false)?;
            }
        }
        Ok(())
    }

    fn seal(&mut self, last: bool) -> AppResult<()> {
        self.key
            .seal_in_place_append_tag(chunk_nonce(self.counter, last), Aad::from(&self.aad[..]), &mut self.buf)
            .map_err(|_| internal("encryption failed"))?;
        self.out.write_all(&self.buf)?;
        self.buf.clear();
        self.counter += 1;
        Ok(())
    }

    /// Seals the last chunk: it always holds less than a full chunk (possibly nothing), since a
    /// full buffer is sealed as soon as it fills.
    fn finish(mut self) -> AppResult<W> {
        self.seal(true)?;
        Ok(self.out)
    }
}

/// Decrypts a chunked stream; refuses anything that does not authenticate.
struct OpenReader<R: Read> {
    input: R,
    key: LessSafeKey,
    aad: [u8; HEADER_LEN],
    chunk_size: usize,
    counter: u64,
    buf: Vec<u8>,
    pos: usize,
    done: bool,
}

impl<R: Read> OpenReader<R> {
    fn read_chunk(&mut self) -> AppResult<()> {
        self.buf.clear();
        self.buf.resize(self.chunk_size + TAG_LEN, 0);
        let n = read_full(&mut self.input, &mut self.buf)?;
        if n < TAG_LEN {
            return Err(damaged("the file ends too early"));
        }
        self.buf.truncate(n);
        let last = n < self.chunk_size + TAG_LEN;
        let plain_len = self
            .key
            .open_in_place(chunk_nonce(self.counter, last), Aad::from(&self.aad[..]), &mut self.buf)
            .map_err(|_| damaged("a part of the file fails its check"))?
            .len();
        self.buf.truncate(plain_len);
        self.pos = 0;
        self.counter += 1;
        if last {
            self.done = true;
            let mut extra = [0u8; 1];
            if read_full(&mut self.input, &mut extra)? != 0 {
                return Err(damaged("data after the end of the backup"));
            }
        }
        Ok(())
    }

    fn take(&mut self, out: &mut [u8]) -> AppResult<()> {
        let mut filled = 0;
        while filled < out.len() {
            if self.pos == self.buf.len() {
                if self.done {
                    return Err(damaged("the file ends too early"));
                }
                self.read_chunk()?;
                continue;
            }
            let n = (self.buf.len() - self.pos).min(out.len() - filled);
            out[filled..filled + n].copy_from_slice(&self.buf[self.pos..self.pos + n]);
            self.pos += n;
            filled += n;
        }
        Ok(())
    }

    fn at_end(&mut self) -> AppResult<bool> {
        while self.pos == self.buf.len() {
            if self.done {
                return Ok(true);
            }
            self.read_chunk()?;
        }
        Ok(false)
    }

    fn u8(&mut self) -> AppResult<u8> {
        let mut b = [0u8; 1];
        self.take(&mut b)?;
        Ok(b[0])
    }

    fn u16(&mut self) -> AppResult<u16> {
        let mut b = [0u8; 2];
        self.take(&mut b)?;
        Ok(u16::from_le_bytes(b))
    }

    fn u32(&mut self) -> AppResult<u32> {
        let mut b = [0u8; 4];
        self.take(&mut b)?;
        Ok(u32::from_le_bytes(b))
    }

    fn u64(&mut self) -> AppResult<u64> {
        let mut b = [0u8; 8];
        self.take(&mut b)?;
        Ok(u64::from_le_bytes(b))
    }

    /// Copies `size` bytes to `out` (if any) and returns their SHA-256.
    fn copy_out(&mut self, size: u64, mut out: Option<&mut dyn Write>) -> AppResult<String> {
        let mut hasher = Sha256::new();
        let mut remaining = size;
        let mut buf = vec![0u8; COPY_BUFFER];
        while remaining > 0 {
            let n = usize::try_from(remaining.min(COPY_BUFFER as u64)).unwrap_or(COPY_BUFFER);
            self.take(&mut buf[..n])?;
            hasher.update(&buf[..n]);
            if let Some(w) = out.as_mut() {
                w.write_all(&buf[..n])?;
            }
            remaining -= n as u64;
        }
        Ok(format!("{:x}", hasher.finalize()))
    }
}

// ─── Writing ──────────────────────────────────────────────────────────────────

pub struct WrittenArchive {
    pub sha256: String,
    pub size: u64,
    pub manifest: ArchiveManifest,
}

/// Compares without stopping at the first difference (the key check is not secret, being a
/// one-way HKDF output, but nothing is lost by not leaking where it differs).
fn same_bytes(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

/// Copies `size` bytes of `input` into the archive and returns their SHA-256.
fn copy_in<W: Write>(
    writer: &mut SealWriter<W>,
    input: &mut impl Read,
    size: u64,
    meter: &mut Meter,
) -> AppResult<String> {
    let mut hasher = Sha256::new();
    let mut remaining = size;
    let mut buf = vec![0u8; COPY_BUFFER];
    while remaining > 0 {
        let want = usize::try_from(remaining.min(COPY_BUFFER as u64)).unwrap_or(COPY_BUFFER);
        let n = read_full(input, &mut buf[..want])?;
        if n == 0 {
            return Err(AppError::Internal(anyhow::anyhow!(
                "a file became shorter while it was being backed up"
            )));
        }
        hasher.update(&buf[..n]);
        writer.put(&buf[..n])?;
        meter.advance(n as u64);
        remaining -= n as u64;
    }
    // A file that grew since it was opened would be stored cut short: refused like one that shrank.
    if read_full(input, &mut buf[..1])? != 0 {
        return Err(AppError::Internal(anyhow::anyhow!(
            "a file became longer while it was being backed up"
        )));
    }
    Ok(format!("{:x}", hasher.finalize()))
}

/// Writes the archive to `out_path` (created or replaced): the database snapshot `db_snapshot`
/// and the files of `scan`. A file removed since the scan is listed as skipped; a file that
/// changed size while it was read fails the backup. `out_path` is flushed to disk.
pub fn write_archive(
    out_path: &Path,
    key: &DatabaseKey,
    db_snapshot: &Path,
    scan: FileScan,
    meta: ArchiveMeta,
    meter: &mut Meter,
) -> AppResult<WrittenArchive> {
    write_archive_in_chunks(out_path, key, db_snapshot, scan, meta, meter, CHUNK_SIZE)
}

fn write_archive_in_chunks(
    out_path: &Path,
    key: &DatabaseKey,
    db_snapshot: &Path,
    scan: FileScan,
    meta: ArchiveMeta,
    meter: &mut Meter,
    chunk_size: usize,
) -> AppResult<WrittenArchive> {
    let mut salt = [0u8; SALT_LEN];
    rand::rngs::OsRng.fill_bytes(&mut salt);
    let header = build_header(chunk_size, &salt, &key_check(key, &salt)?)?;

    let file = File::create(out_path)?;
    let mut out = HashingWriter {
        inner: BufWriter::with_capacity(COPY_BUFFER, file),
        hasher: Sha256::new(),
        written: 0,
    };
    out.write_all(&header)?;
    let mut writer = SealWriter::new(out, content_key(key, &salt)?, header, chunk_size);

    let db_size = fs::metadata(db_snapshot)?.len();
    meter.phase("files", db_size.saturating_add(scan.total_bytes));
    writer.put(&[RECORD_DATABASE])?;
    writer.put(&db_size.to_le_bytes())?;
    let db_sha = copy_in(&mut writer, &mut File::open(db_snapshot)?, db_size, meter)?;

    let mut entries = Vec::with_capacity(scan.files.len());
    let mut skipped = scan.skipped;
    for file in scan.files {
        let mut input = match File::open(&file.absolute) {
            Ok(f) => f,
            Err(e) if e.kind() == io::ErrorKind::NotFound => {
                skipped.push(SkippedFile {
                    path: file.relative,
                    reason: "removed while the backup was running".to_string(),
                });
                continue;
            }
            Err(e) => return Err(e.into()),
        };
        let size = input.metadata()?.len();
        let path_len = u16::try_from(file.relative.len()).map_err(|_| internal("path length"))?;
        writer.put(&[RECORD_FILE])?;
        writer.put(&path_len.to_le_bytes())?;
        writer.put(file.relative.as_bytes())?;
        writer.put(&size.to_le_bytes())?;
        let sha256 = copy_in(&mut writer, &mut input, size, meter)?;
        entries.push(ManifestEntry {
            path: file.relative,
            size,
            sha256,
        });
    }

    let manifest = ArchiveManifest {
        format: FORMAT_NAME.to_string(),
        format_version: FORMAT_VERSION,
        created_at: meta.created_at,
        app_version: meta.app_version,
        trigger: meta.trigger,
        db_schema_version: meta.db_schema_version,
        database: ManifestEntry {
            path: DATABASE_ENTRY.to_string(),
            size: db_size,
            sha256: db_sha,
        },
        directories: FILE_DIRECTORIES.iter().map(|d| (*d).to_string()).collect(),
        files: entries,
        skipped,
    };
    let json = serde_json::to_vec(&manifest)?;
    let json_len = u32::try_from(json.len()).map_err(|_| internal("manifest too large"))?;
    writer.put(&[RECORD_MANIFEST])?;
    writer.put(&json_len.to_le_bytes())?;
    writer.put(&json)?;

    let mut out = writer.finish()?;
    out.flush()?;
    let HashingWriter { inner, hasher, written } = out;
    let file = inner.into_inner().map_err(|e| AppError::Io(e.into_error()))?;
    file.sync_all()?;
    meter.finish_phase();
    Ok(WrittenArchive {
        sha256: format!("{:x}", hasher.finalize()),
        size: written,
        manifest,
    })
}

// ─── Reading ──────────────────────────────────────────────────────────────────

/// True when `path` starts with the archive magic (otherwise it is a database-only backup, or
/// not a backup at all).
pub fn is_archive(path: &Path) -> AppResult<bool> {
    let mut head = [0u8; 16];
    let n = read_full(&mut File::open(path)?, &mut head)?;
    Ok(n == head.len() && &head == MAGIC)
}

/// Where the files of an archive go while it is read.
pub enum FileSink<'a> {
    /// Checked, not written (a check of the backup).
    Discard,
    /// Written below this folder, which must not exist yet (a restore).
    Extract(&'a Path),
}

pub struct ReadArchive {
    pub manifest: ArchiveManifest,
    /// SHA-256 of the whole archive file.
    pub sha256: String,
}

/// Reads and checks the whole archive: the database goes to `db_out` (created; it must not
/// exist), the files to `files`. On error the caller removes `db_out` and the extract folder.
pub fn read_archive(
    path: &Path,
    key: &DatabaseKey,
    db_out: &Path,
    files: &FileSink<'_>,
    meter: &mut Meter,
) -> AppResult<ReadArchive> {
    let file = File::open(path)?;
    meter.phase("reading", file.metadata()?.len());
    let mut input = HashingReader {
        inner: BufReader::with_capacity(COPY_BUFFER, file),
        hasher: Sha256::new(),
        read: 0,
        meter,
    };

    let mut header = [0u8; HEADER_LEN];
    if read_full(&mut input, &mut header)? != HEADER_LEN || &header[..16] != MAGIC {
        return Err(damaged("not a Maintafox backup archive"));
    }
    let version = u16::from_le_bytes([header[16], header[17]]);
    if version > FORMAT_VERSION {
        return Err(format_newer(&format!("archive format {version}")));
    }
    if version == 0 || header[18..20] != [0, 0] {
        return Err(damaged("unknown archive header"));
    }
    let chunk_size = u32::from_le_bytes([header[20], header[21], header[22], header[23]]) as usize;
    if !(MIN_CHUNK_SIZE..=MAX_CHUNK_SIZE).contains(&chunk_size) {
        return Err(damaged("unknown archive header"));
    }
    let salt = &header[24..24 + SALT_LEN];
    let expected_check = key_check(key, salt)?;
    if !same_bytes(&expected_check, &header[24 + SALT_LEN..]) {
        return Err(other_key());
    }

    let mut reader = OpenReader {
        input,
        key: content_key(key, salt)?,
        aad: header,
        chunk_size,
        counter: 0,
        buf: Vec::new(),
        pos: 0,
        done: false,
    };

    if reader.u8()? != RECORD_DATABASE {
        return Err(damaged("the database is missing"));
    }
    let db_size = reader.u64()?;
    let db_sha = {
        let mut out = BufWriter::new(File::options().write(true).create_new(true).open(db_out)?);
        let sha = reader.copy_out(db_size, Some(&mut out))?;
        out.into_inner().map_err(|e| AppError::Io(e.into_error()))?.sync_all()?;
        sha
    };

    let mut seen = HashSet::new();
    let mut entries = Vec::new();
    let manifest: ArchiveManifest = loop {
        match reader.u8()? {
            RECORD_FILE => {
                let len = usize::from(reader.u16()?);
                if len == 0 || len > MAX_PATH_LEN {
                    return Err(damaged("a file name has an invalid length"));
                }
                let mut name = vec![0u8; len];
                reader.take(&mut name)?;
                let relative = String::from_utf8(name).map_err(|_| damaged("a file name is not valid text"))?;
                if covering_directory(&relative, FILE_DIRECTORIES).is_none() {
                    return Err(damaged("a file is outside the folders a backup may restore"));
                }
                if !seen.insert(relative.clone()) {
                    return Err(damaged("a file appears twice"));
                }
                let size = reader.u64()?;
                let sha256 = match files {
                    FileSink::Discard => reader.copy_out(size, None)?,
                    FileSink::Extract(root) => {
                        let target = join_relative(root, &relative)?;
                        if let Some(parent) = target.parent() {
                            fs::create_dir_all(parent)?;
                        }
                        let mut out = BufWriter::new(File::options().write(true).create_new(true).open(&target)?);
                        let sha = reader.copy_out(size, Some(&mut out))?;
                        out.flush()?;
                        // On disk before the restore can replace (and delete) the current files.
                        out.get_ref().sync_all()?;
                        sha
                    }
                };
                entries.push(ManifestEntry {
                    path: relative,
                    size,
                    sha256,
                });
            }
            RECORD_MANIFEST => {
                let len = reader.u32()? as usize;
                if len > MAX_MANIFEST_LEN {
                    return Err(damaged("the contents list is too large"));
                }
                let mut json = vec![0u8; len];
                reader.take(&mut json)?;
                if !reader.at_end()? {
                    return Err(damaged("data after the contents list"));
                }
                break serde_json::from_slice(&json).map_err(|_| damaged("the contents list cannot be read"))?;
            }
            _ => return Err(damaged("unknown record")),
        }
    };

    if manifest.format != FORMAT_NAME || manifest.format_version != version {
        return Err(damaged("the contents list does not match the header"));
    }
    if manifest.database.size != db_size || manifest.database.sha256 != db_sha {
        return Err(damaged("the database does not match its checksum"));
    }
    if let Some(unknown) = manifest
        .directories
        .iter()
        .find(|d| !FILE_DIRECTORIES.contains(&d.as_str()))
    {
        return Err(format_newer(&format!("folder {unknown}")));
    }
    let covered: Vec<&str> = manifest.directories.iter().map(String::as_str).collect();
    if entries.iter().any(|e| covering_directory(&e.path, &covered).is_none()) {
        return Err(damaged("a file is outside the folders the backup lists"));
    }
    if manifest.files != entries {
        return Err(damaged("the files do not match their checksums"));
    }

    let OpenReader { input, .. } = reader;
    let sha256 = format!("{:x}", input.hasher.finalize());
    input.meter.finish_phase();
    Ok(ReadArchive { manifest, sha256 })
}

/// Tests: checks `archive` in full and writes the database it holds to `db_out`.
#[cfg(test)]
pub(crate) fn database_of(archive: &Path, key: &DatabaseKey, db_out: &Path) {
    let mut meter = Meter::new(no_progress(), "check");
    read_archive(archive, key, db_out, &FileSink::Discard, &mut meter).unwrap();
}

// ─── Disk space ───────────────────────────────────────────────────────────────

/// Free bytes on the disk holding `path` (or its nearest existing parent). `None` when the disk is
/// not known (a network share, for example): the copy itself then reports a full disk.
pub fn available_space(path: &Path) -> Option<u64> {
    let mut probe = path.to_path_buf();
    while !probe.exists() {
        probe = probe.parent()?.to_path_buf();
    }
    let probe = fs::canonicalize(&probe).ok()?;
    let disks = sysinfo::Disks::new_with_refreshed_list();
    disks
        .list()
        .iter()
        .filter(|d| probe.starts_with(d.mount_point()))
        .max_by_key(|d| d.mount_point().as_os_str().len())
        .map(sysinfo::Disk::available_space)
}

/// Refuses before writing when the disk holding `path` is known to lack `needed` bytes.
pub fn ensure_space(path: &Path, needed: u64) -> AppResult<()> {
    match available_space(path) {
        Some(available) if available < needed => Err(AppError::ValidationFailed(vec![format!(
            "GATE_BACKUP_NOT_ENOUGH_SPACE:needed_mb={}:available_mb={}: not enough free space on the disk of {} \
             ({} MB needed, {} MB free)",
            needed.div_ceil(1 << 20),
            available / (1 << 20),
            path.display(),
            needed.div_ceil(1 << 20),
            available / (1 << 20),
        )])),
        _ => Ok(()),
    }
}

/// Bytes an archive of `plain_bytes` takes on disk (header, record headers and tags included).
pub fn estimated_archive_size(plain_bytes: u64, file_count: usize) -> u64 {
    let chunks = plain_bytes / CHUNK_SIZE as u64 + 2;
    let records = (file_count as u64 + 2) * (1 + 2 + 8 + 300);
    HEADER_LEN as u64 + plain_bytes + chunks * TAG_LEN as u64 + records + (file_count as u64 + 1) * 400
}

#[cfg(test)]
mod tests;
