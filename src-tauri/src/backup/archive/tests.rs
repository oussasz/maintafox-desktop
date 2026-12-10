//! Backup archive format: round trip, refusal of every change, path safety, folder coverage.

use super::*;

const SMALL_CHUNK: usize = MIN_CHUNK_SIZE;

fn meta() -> ArchiveMeta {
    ArchiveMeta {
        created_at: "2026-12-04T10:00:00+00:00".to_string(),
        app_version: "0.9.5".to_string(),
        trigger: "manual".to_string(),
        db_schema_version: 42,
    }
}

/// A data folder with files in several covered folders (one nested two levels, one empty
/// folder) and a database stand-in. Returns (data folder, database file).
fn plant_files(root: &Path) -> (PathBuf, PathBuf) {
    let data = root.join("data");
    let write = |rel: &str, bytes: &[u8]| {
        let p = data.join(rel);
        fs::create_dir_all(p.parent().unwrap()).unwrap();
        fs::write(p, bytes).unwrap();
    };
    write("wo_attachments/12/aaa-pump report.pdf", &vec![7u8; 3 * SMALL_CHUNK + 5]);
    write("wo_attachments/12/bbb-empty.txt", b"");
    write("di_attachments/3/ccc-photo.jpg", b"jpeg bytes");
    write("library_documents/sops/ddd-sop.pdf", &vec![1u8; SMALL_CHUNK]);
    write("reports/artifacts/monthly.pdf", b"report");
    write("tenant_branding/logo.png", b"logo");
    // Not covered: never in a backup.
    write("backups/old.mfxbackup", b"an older backup");
    write("logs/app.log", b"log");
    fs::create_dir_all(data.join("asset_photos/9")).unwrap();
    let db = root.join("snapshot.db");
    fs::write(&db, vec![42u8; 2 * SMALL_CHUNK + 17]).unwrap();
    (data, db)
}

fn write_small(out: &Path, key: &DatabaseKey, db: &Path, data: &Path) -> WrittenArchive {
    let mut meter = Meter::new(no_progress(), "backup");
    write_archive_in_chunks(out, key, db, scan_files(data).unwrap(), meta(), &mut meter, SMALL_CHUNK).unwrap()
}

fn check(path: &Path, key: &DatabaseKey) -> AppResult<ReadArchive> {
    let dir = tempfile::tempdir().unwrap();
    let mut meter = Meter::new(no_progress(), "check");
    read_archive(path, key, &dir.path().join("db"), &FileSink::Discard, &mut meter)
}

fn gate(err: &AppError) -> String {
    match err {
        AppError::ValidationFailed(v) => v.join(" "),
        other => format!("{other:?}"),
    }
}

#[test]
fn files_and_database_come_back_identical() {
    let dir = tempfile::tempdir().unwrap();
    let key = DatabaseKey::generate();
    let (data, db) = plant_files(dir.path());
    let out = dir.path().join("b.mfxbackup");
    let written = write_small(&out, &key, &db, &data);

    assert!(is_archive(&out).unwrap());
    assert!(!is_archive(&db).unwrap());
    let paths: Vec<&str> = written.manifest.files.iter().map(|f| f.path.as_str()).collect();
    assert_eq!(
        paths,
        [
            "di_attachments/3/ccc-photo.jpg",
            "library_documents/sops/ddd-sop.pdf",
            "reports/artifacts/monthly.pdf",
            "tenant_branding/logo.png",
            "wo_attachments/12/aaa-pump report.pdf",
            "wo_attachments/12/bbb-empty.txt",
        ]
    );
    assert_eq!(written.size, fs::metadata(&out).unwrap().len());
    assert_eq!(written.sha256, crate::backup::file_sha256(&out).unwrap());

    let restored = dir.path().join("restored");
    let db_out = dir.path().join("restored.db");
    let mut meter = Meter::new(no_progress(), "restore");
    let read = read_archive(&out, &key, &db_out, &FileSink::Extract(&restored), &mut meter).unwrap();
    assert_eq!(read.sha256, written.sha256);
    assert_eq!(read.manifest.files, written.manifest.files);
    assert_eq!(read.manifest.db_schema_version, 42);
    assert_eq!(fs::read(&db_out).unwrap(), fs::read(&db).unwrap());
    for f in &written.manifest.files {
        assert_eq!(
            fs::read(restored.join(&f.path)).unwrap(),
            fs::read(data.join(&f.path)).unwrap(),
            "{}",
            f.path
        );
    }
    assert!(!restored.join("backups").exists() && !restored.join("logs").exists());
}

#[test]
fn an_archive_with_no_files_ends_with_an_empty_last_chunk_and_reads_back() {
    let dir = tempfile::tempdir().unwrap();
    let key = DatabaseKey::generate();
    let data = dir.path().join("empty");
    fs::create_dir_all(&data).unwrap();
    // Database record header (9 bytes) + database: a multiple of the chunk size or not, both work.
    for db_len in [SMALL_CHUNK - 9, SMALL_CHUNK, 0] {
        let db = dir.path().join(format!("db-{db_len}"));
        fs::write(&db, vec![3u8; db_len]).unwrap();
        let out = dir.path().join(format!("b-{db_len}"));
        write_small(&out, &key, &db, &data);
        let read = check(&out, &key).unwrap();
        assert!(read.manifest.files.is_empty());
        assert_eq!(read.manifest.database.size, db_len as u64);
    }
}

#[test]
fn another_installations_key_is_named_as_such() {
    let dir = tempfile::tempdir().unwrap();
    let (data, db) = plant_files(dir.path());
    let out = dir.path().join("b.mfxbackup");
    write_small(&out, &DatabaseKey::generate(), &db, &data);
    let err = check(&out, &DatabaseKey::generate()).err().unwrap();
    assert!(gate(&err).starts_with("GATE_BACKUP_OTHER_KEY"), "{err:?}");
}

#[test]
fn every_change_to_the_file_is_refused() {
    let dir = tempfile::tempdir().unwrap();
    let key = DatabaseKey::generate();
    let (data, db) = plant_files(dir.path());
    let out = dir.path().join("b.mfxbackup");
    write_small(&out, &key, &db, &data);
    let good = fs::read(&out).unwrap();
    let block = SMALL_CHUNK + TAG_LEN;
    let chunks = (good.len() - HEADER_LEN).div_ceil(block);
    assert!(chunks >= 6, "the test archive spans several chunks");
    let refused = |bytes: &[u8], case: &str| {
        let p = dir.path().join("changed");
        fs::write(&p, bytes).unwrap();
        let err = check(&p, &key).err().unwrap_or_else(|| panic!("accepted: {case}"));
        let text = gate(&err);
        assert!(
            text.starts_with("GATE_BACKUP_DAMAGED") || text.starts_with("GATE_BACKUP_OTHER_KEY"),
            "{case}: {text}"
        );
    };

    // Truncated at every chunk boundary and inside chunks, header included.
    let mut cuts: Vec<usize> = vec![0, 10, HEADER_LEN - 1, HEADER_LEN, HEADER_LEN + 1, good.len() - 1];
    for i in 1..=chunks {
        let boundary = HEADER_LEN + i * block;
        cuts.extend([boundary - 1, boundary, boundary + 1, boundary - TAG_LEN]);
    }
    for cut in cuts.into_iter().filter(|c| *c < good.len()) {
        refused(&good[..cut], &format!("truncated at {cut}"));
    }
    // Bytes appended.
    let mut longer = good.clone();
    longer.extend_from_slice(&[0u8; 1]);
    refused(&longer, "one byte appended");
    let mut longer = good.clone();
    longer.extend_from_slice(&good[HEADER_LEN..HEADER_LEN + block]);
    refused(&longer, "a chunk appended");
    // One byte flipped in every chunk and in every header field.
    for i in 0..chunks {
        let mut flipped = good.clone();
        flipped[HEADER_LEN + i * block + 3] ^= 0x01;
        refused(&flipped, &format!("byte flipped in chunk {i}"));
    }
    for at in [16, 18, 20, 30, HEADER_LEN - 1] {
        let mut flipped = good.clone();
        flipped[at] ^= 0x01;
        refused(&flipped, &format!("header byte {at} flipped"));
    }
    // Two chunks swapped, one removed.
    let mut swapped = good.clone();
    let (a, b) = (HEADER_LEN, HEADER_LEN + block);
    swapped[a..a + block].copy_from_slice(&good[b..b + block]);
    swapped[b..b + block].copy_from_slice(&good[a..a + block]);
    refused(&swapped, "chunks swapped");
    let mut removed = good[..HEADER_LEN + block].to_vec();
    removed.extend_from_slice(&good[HEADER_LEN + 2 * block..]);
    refused(&removed, "a chunk removed");
}

#[test]
fn a_newer_format_asks_for_an_update() {
    let dir = tempfile::tempdir().unwrap();
    let key = DatabaseKey::generate();
    let (data, db) = plant_files(dir.path());
    let out = dir.path().join("b.mfxbackup");
    write_small(&out, &key, &db, &data);
    let mut bytes = fs::read(&out).unwrap();
    bytes[16..18].copy_from_slice(&(FORMAT_VERSION + 1).to_le_bytes());
    fs::write(&out, bytes).unwrap();
    let err = check(&out, &key).err().unwrap();
    assert!(gate(&err).starts_with("GATE_BACKUP_FORMAT_NEWER"), "{err:?}");
}

/// Writes an archive record by record, as someone holding the key could, to check the reader
/// does not trust what the writer would never produce.
fn crafted(path: &Path, key: &DatabaseKey, files: &[(&str, &[u8])], manifest_edit: impl FnOnce(&mut ArchiveManifest)) {
    let mut salt = [0u8; SALT_LEN];
    rand::rngs::OsRng.fill_bytes(&mut salt);
    let header = build_header(SMALL_CHUNK, &salt, &key_check(key, &salt).unwrap()).unwrap();
    let mut out = File::create(path).unwrap();
    out.write_all(&header).unwrap();
    let mut w = SealWriter::new(out, content_key(key, &salt).unwrap(), header, SMALL_CHUNK);
    let db = b"database";
    w.put(&[RECORD_DATABASE]).unwrap();
    w.put(&(db.len() as u64).to_le_bytes()).unwrap();
    w.put(db).unwrap();
    let mut entries = Vec::new();
    for (name, bytes) in files {
        w.put(&[RECORD_FILE]).unwrap();
        w.put(&(name.len() as u16).to_le_bytes()).unwrap();
        w.put(name.as_bytes()).unwrap();
        w.put(&(bytes.len() as u64).to_le_bytes()).unwrap();
        w.put(bytes).unwrap();
        entries.push(ManifestEntry {
            path: (*name).to_string(),
            size: bytes.len() as u64,
            sha256: format!("{:x}", Sha256::digest(bytes)),
        });
    }
    let mut manifest = ArchiveManifest {
        format: FORMAT_NAME.to_string(),
        format_version: FORMAT_VERSION,
        created_at: String::new(),
        app_version: String::new(),
        trigger: "manual".to_string(),
        db_schema_version: 1,
        database: ManifestEntry {
            path: DATABASE_ENTRY.to_string(),
            size: db.len() as u64,
            sha256: format!("{:x}", Sha256::digest(db)),
        },
        directories: FILE_DIRECTORIES.iter().map(|d| (*d).to_string()).collect(),
        files: entries,
        skipped: vec![],
    };
    manifest_edit(&mut manifest);
    let json = serde_json::to_vec(&manifest).unwrap();
    w.put(&[RECORD_MANIFEST]).unwrap();
    w.put(&(json.len() as u32).to_le_bytes()).unwrap();
    w.put(&json).unwrap();
    w.finish().unwrap();
}

#[test]
fn a_crafted_archive_cannot_write_outside_the_covered_folders_or_lie() {
    let dir = tempfile::tempdir().unwrap();
    let key = DatabaseKey::generate();
    let p = dir.path().join("crafted");

    crafted(&p, &key, &[("wo_attachments/1/a.pdf", b"ok")], |_| {});
    check(&p, &key).expect("a well-formed crafted archive reads");

    for name in [
        "../maintafox.db",
        "wo_attachments/../../maintafox.db",
        "/etc/passwd",
        "backups/x.mfxbackup",
        "maintafox.db",
        "wo_attachments",
        "wo_attachments/",
        "wo_attachmentsX/a",
        "reports/other.pdf",
        "wo_attachments\\1\\a.pdf",
        "C:/Windows/x",
        "wo_attachments/./a",
    ] {
        crafted(&p, &key, &[(name, b"x")], |_| {});
        let restored = dir.path().join("extract");
        let _ = fs::remove_dir_all(&restored);
        let db_out = dir.path().join("extract.db");
        let _ = fs::remove_file(&db_out);
        let mut meter = Meter::new(no_progress(), "restore");
        let err = read_archive(&p, &key, &db_out, &FileSink::Extract(&restored), &mut meter)
            .err()
            .unwrap_or_else(|| panic!("accepted {name}"));
        assert!(gate(&err).starts_with("GATE_BACKUP_DAMAGED"), "{name}: {err:?}");
        assert!(!restored.exists(), "{name}: nothing was written");
    }

    crafted(
        &p,
        &key,
        &[("wo_attachments/1/a", b"1"), ("wo_attachments/1/a", b"2")],
        |_| {},
    );
    assert!(gate(&check(&p, &key).err().unwrap()).contains("twice"));

    crafted(&p, &key, &[("wo_attachments/1/a", b"1")], |m| {
        m.files[0].sha256 = "0".repeat(64)
    });
    assert!(gate(&check(&p, &key).err().unwrap()).contains("checksums"));

    crafted(&p, &key, &[("wo_attachments/1/a", b"1")], |m| m.files.clear());
    assert!(gate(&check(&p, &key).err().unwrap()).contains("checksums"));

    crafted(&p, &key, &[], |m| m.database.sha256 = "0".repeat(64));
    assert!(gate(&check(&p, &key).err().unwrap()).contains("database"));

    crafted(&p, &key, &[("di_attachments/1/a", b"1")], |m| {
        m.directories = vec!["wo_attachments".to_string()];
    });
    assert!(gate(&check(&p, &key).err().unwrap()).contains("folders the backup lists"));

    crafted(&p, &key, &[], |m| m.directories.push("permit_files".to_string()));
    assert!(gate(&check(&p, &key).err().unwrap()).starts_with("GATE_BACKUP_FORMAT_NEWER"));
}

#[test]
fn plain_paths_only() {
    for ok in ["a", "a/b", "wo_attachments/12/x y.pdf", "é/ü.txt"] {
        assert!(plain_components(ok).is_some(), "{ok}");
    }
    for bad in [
        "", "/a", "a/", "a//b", ".", "..", "a/../b", "a/./b", "a\\b", "C:", "a:b", "a\0b",
    ] {
        assert!(plain_components(bad).is_none(), "{bad:?}");
    }
    assert!(plain_components(&"a".repeat(MAX_PATH_LEN + 1)).is_none());
    assert_eq!(
        covering_directory("reports/artifacts/r.pdf", FILE_DIRECTORIES),
        Some("reports/artifacts")
    );
    assert_eq!(covering_directory("reports/artifacts", FILE_DIRECTORIES), None);
}

#[cfg(unix)]
#[test]
fn links_are_not_followed() {
    let dir = tempfile::tempdir().unwrap();
    let data = dir.path().join("data");
    fs::create_dir_all(data.join("wo_attachments/1")).unwrap();
    fs::write(dir.path().join("secret"), b"outside").unwrap();
    std::os::unix::fs::symlink(dir.path().join("secret"), data.join("wo_attachments/1/link")).unwrap();
    std::os::unix::fs::symlink(dir.path(), data.join("wo_attachments/loop")).unwrap();
    fs::write(data.join("wo_attachments/1/real.pdf"), b"pdf").unwrap();
    let scan = scan_files(&data).unwrap();
    let files: Vec<&str> = scan.files.iter().map(|f| f.relative.as_str()).collect();
    assert_eq!(files, ["wo_attachments/1/real.pdf"]);
    let skipped: Vec<&str> = scan.skipped.iter().map(|f| f.path.as_str()).collect();
    assert_eq!(skipped, ["wo_attachments/loop", "wo_attachments/1/link"]);
}

#[test]
fn a_file_removed_during_the_backup_is_listed_as_skipped() {
    let dir = tempfile::tempdir().unwrap();
    let key = DatabaseKey::generate();
    let (data, db) = plant_files(dir.path());
    let scan = scan_files(&data).unwrap();
    fs::remove_file(data.join("tenant_branding/logo.png")).unwrap();
    let out = dir.path().join("b.mfxbackup");
    let mut meter = Meter::new(no_progress(), "backup");
    let written = write_archive_in_chunks(&out, &key, &db, scan, meta(), &mut meter, SMALL_CHUNK).unwrap();
    assert_eq!(
        written.manifest.skipped,
        [SkippedFile {
            path: "tenant_branding/logo.png".to_string(),
            reason: "removed while the backup was running".to_string(),
        }]
    );
    assert_eq!(check(&out, &key).unwrap().manifest.skipped, written.manifest.skipped);
}

#[test]
fn progress_reaches_the_total() {
    let dir = tempfile::tempdir().unwrap();
    let key = DatabaseKey::generate();
    let (data, db) = plant_files(dir.path());
    let seen = Arc::new(std::sync::Mutex::new(Vec::new()));
    let sink: ProgressSink = {
        let seen = seen.clone();
        Arc::new(move |p| seen.lock().unwrap().push(p))
    };
    let out = dir.path().join("b.mfxbackup");
    let mut meter = Meter::new(sink, "backup");
    write_archive_in_chunks(
        &out,
        &key,
        &db,
        scan_files(&data).unwrap(),
        meta(),
        &mut meter,
        SMALL_CHUNK,
    )
    .unwrap();
    let last = seen.lock().unwrap().last().cloned().unwrap();
    assert_eq!(last.phase, "files");
    assert_eq!(last.done_bytes, last.total_bytes);
    assert!(last.total_bytes > 0);
}

/// Every folder the application writes a record's file into is in `FILE_DIRECTORIES`: a new kind
/// of attachment must not silently stay out of the backups.
#[test]
fn every_stored_file_folder_is_backed_up() {
    for dir in crate::sync::media::MEDIA_STORAGE_DIRECTORIES {
        assert!(FILE_DIRECTORIES.contains(dir), "{dir}");
    }
    assert!(FILE_DIRECTORIES.contains(&crate::reports::artifacts::ARTIFACTS_SUBDIR));
    assert!(FILE_DIRECTORIES.contains(&crate::settings::branding::BRANDING_DIR));

    // `relative_path = format!("<folder>/{...` in the application's code, or the folder named by a
    // `STORAGE_DIRECTORY` constant (`format!("{STORAGE_DIRECTORY}/{...`).
    let pattern = regex::Regex::new(r#"format!\(\s*"([a-z_]+)/\{|STORAGE_DIRECTORY: &str = "([a-z_]+)";"#).unwrap();
    let src = Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
    let mut stack = vec![src];
    let mut found = Vec::new();
    while let Some(dir) = stack.pop() {
        for entry in fs::read_dir(dir).unwrap().flatten() {
            let path = entry.path();
            let name = path.file_name().unwrap().to_string_lossy().to_string();
            if path.is_dir() {
                if name != "migrations" && name != "tests" {
                    stack.push(path);
                }
            } else if name.ends_with(".rs") && !name.ends_with("tests.rs") {
                let text = fs::read_to_string(&path).unwrap();
                let code = text.split("#[cfg(test)]").next().unwrap_or("");
                for cap in pattern.captures_iter(code) {
                    let folder = cap.get(1).or_else(|| cap.get(2)).expect("a folder");
                    found.push((folder.as_str().to_string(), path.display().to_string()));
                }
            }
        }
    }
    assert!(found.len() >= 5, "the scan finds the attachment folders: {found:?}");
    for (folder, file) in found {
        assert!(
            FILE_DIRECTORIES.contains(&folder.as_str()),
            "{file} stores files in `{folder}`, which backups do not cover: add it to FILE_DIRECTORIES"
        );
    }
}
