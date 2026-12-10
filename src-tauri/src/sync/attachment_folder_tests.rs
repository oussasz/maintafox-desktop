//! The readers of DI attachments and equipment photos open, show and remove only files inside
//! their own folder (`sync::media::path_in_storage_directory`): a row received from another device
//! that names a message file is never read, given a path or deleted.

use std::path::Path;

use crate::errors::AppError;
use crate::sync::media::path_in_storage_directory;
use crate::sync::test_support::{exec, scalar_i64, started_db, RowFactory};

const MESSAGE_FILE: &str = "msg_attachments/msg-sync-1/plan.png";

/// A file under the app data directory.
fn write(app_data: &Path, relative_path: &str) {
    let path = app_data.join(relative_path);
    std::fs::create_dir_all(path.parent().expect("parent")).expect("folder");
    std::fs::write(&path, b"\x89PNG picture").expect("file");
}

#[test]
fn a_path_is_inside_a_folder_only_with_plain_components() {
    assert!(path_in_storage_directory("asset_photos/7/a.png", "asset_photos"));
    assert!(path_in_storage_directory("di_attachments/3/x-a.png", "di_attachments"));
    assert!(!path_in_storage_directory(MESSAGE_FILE, "asset_photos"));
    assert!(!path_in_storage_directory(MESSAGE_FILE, "di_attachments"));
    assert!(!path_in_storage_directory(
        "asset_photos/../msg_attachments/m/a.png",
        "asset_photos"
    ));
    assert!(!path_in_storage_directory("/asset_photos/7/a.png", "asset_photos"));
    assert!(!path_in_storage_directory("asset_photos", "asset_photos"));
    assert!(!path_in_storage_directory("asset_photos_x/7/a.png", "asset_photos"));
}

/// A received photo row naming a message file: no preview, no file path, and deleting the photo
/// keeps the file. A photo in its folder is still read.
#[tokio::test]
async fn an_equipment_photo_naming_a_message_file_is_never_read_or_removed() {
    let db = started_db().await;
    let dir = tempfile::tempdir().expect("dir");
    // One factory: a second one would repeat the generated codes of the parent rows.
    let mut factory = RowFactory::new();
    let created = factory.create(&db, "asset_photos").await.expect("photo");
    let photo = scalar_i64(
        &db,
        "SELECT id FROM asset_photos WHERE rowid = ?",
        vec![created.rowid.into()],
    )
    .await;
    let asset = scalar_i64(
        &db,
        "SELECT asset_id FROM asset_photos WHERE id = ?",
        vec![photo.into()],
    )
    .await;
    exec(
        &db,
        "UPDATE asset_photos SET relative_path = ?, mime_type = 'image/png' WHERE id = ?",
        vec![MESSAGE_FILE.into(), photo.into()],
    )
    .await;
    write(dir.path(), MESSAGE_FILE);

    let refused = crate::assets::photos::read_asset_photo_preview(&db, dir.path(), photo).await;
    assert!(matches!(refused, Err(AppError::NotFound { .. })), "{refused:?}");
    let listed = crate::assets::photos::list_asset_photos(&db, dir.path(), asset)
        .await
        .expect("list");
    let shown = listed.iter().find(|p| p.id == photo).expect("listed");
    assert_eq!(shown.file_path, "", "no path to a file outside the photo folder");

    crate::assets::photos::delete_asset_photo(&db, dir.path(), photo)
        .await
        .expect("delete");
    assert!(dir.path().join(MESSAGE_FILE).is_file(), "the message file is kept");

    // A photo in its own folder is read as before.
    let created = factory.create(&db, "asset_photos").await.expect("photo");
    let own = scalar_i64(
        &db,
        "SELECT id FROM asset_photos WHERE rowid = ?",
        vec![created.rowid.into()],
    )
    .await;
    let own_path = format!("asset_photos/{asset}/own.png");
    exec(
        &db,
        "UPDATE asset_photos SET relative_path = ?, mime_type = 'image/png' WHERE id = ?",
        vec![own_path.as_str().into(), own.into()],
    )
    .await;
    write(dir.path(), &own_path);
    let preview = crate::assets::photos::read_asset_photo_preview(&db, dir.path(), own)
        .await
        .expect("preview");
    assert_eq!(preview.mime_type, "image/png");
}

/// A received DI attachment row naming a message file is never read; one in its folder is.
#[tokio::test]
async fn a_di_attachment_naming_a_message_file_is_never_read() {
    let db = started_db().await;
    let dir = tempfile::tempdir().expect("dir");
    let mut factory = RowFactory::new();
    let forged = factory.create(&db, "di_attachments").await.expect("attachment");
    let forged = scalar_i64(
        &db,
        "SELECT id FROM di_attachments WHERE rowid = ?",
        vec![forged.rowid.into()],
    )
    .await;
    exec(
        &db,
        "UPDATE di_attachments SET relative_path = ?, mime_type = 'image/png' WHERE id = ?",
        vec![MESSAGE_FILE.into(), forged.into()],
    )
    .await;
    write(dir.path(), MESSAGE_FILE);
    let refused = crate::di::attachments::read_di_attachment_preview(&db, dir.path(), forged).await;
    assert!(matches!(refused, Err(AppError::NotFound { .. })), "{refused:?}");

    let own = factory.create(&db, "di_attachments").await.expect("attachment");
    let own = scalar_i64(
        &db,
        "SELECT id FROM di_attachments WHERE rowid = ?",
        vec![own.rowid.into()],
    )
    .await;
    let own_path = "di_attachments/1/own.png";
    exec(
        &db,
        "UPDATE di_attachments SET relative_path = ?, mime_type = 'image/png' WHERE id = ?",
        vec![own_path.into(), own.into()],
    )
    .await;
    write(dir.path(), own_path);
    let preview = crate::di::attachments::read_di_attachment_preview(&db, dir.path(), own)
        .await
        .expect("preview");
    assert_eq!(preview.mime_type, "image/png");
}

// ── Received files stay in the folder of their parent type ─────────────────────────────────────

use crate::sync::materialize::{apply_inbound_payload, ApplyOutcome};
use crate::sync::media::{parent_folder_check, storage_directory_of, MEDIA_PATH_OUTSIDE_PARENT_FOLDER};

#[test]
fn each_parent_type_has_one_folder() {
    assert_eq!(storage_directory_of("work_orders"), Some("wo_attachments"));
    assert_eq!(storage_directory_of("intervention_requests"), Some("di_attachments"));
    assert_eq!(storage_directory_of("equipment"), Some("asset_photos"));
    assert_eq!(storage_directory_of("library_documents"), Some("library_documents"));
    assert_eq!(storage_directory_of("msg_messages"), Some("msg_attachments"));
    assert_eq!(storage_directory_of("inspection_evidence"), Some("inspection_evidence"));
    for (_, directory) in crate::sync::media::PARENT_STORAGE_DIRECTORIES {
        assert!(
            crate::sync::media::MEDIA_STORAGE_DIRECTORIES.contains(directory),
            "{directory} is a media folder"
        );
    }

    assert!(parent_folder_check("work_orders", "wo_attachments/7/a-report.pdf").is_ok());
    assert!(parent_folder_check("equipment", "wo_attachments/7/a-report.pdf").is_err());
    assert!(parent_folder_check("equipment", MESSAGE_FILE).is_err());
    assert!(parent_folder_check("intervention_requests", "asset_photos/1/p.jpg").is_err());
    assert!(parent_folder_check("a_new_type", "asset_photos/1/p.jpg").is_err());
    // A path outside every media folder is never written anyway (`media_storage_path`).
    assert!(parent_folder_check("a_new_type", "relative_path-9").is_ok());
}

/// A file row as another device sends it, for `parent` at `path`.
async fn received_file(
    db: &sea_orm::DatabaseConnection,
    factory: &mut RowFactory,
    parent: &str,
    path: &str,
) -> ApplyOutcome {
    let created = factory.create(db, "media_attachments").await.expect("file row");
    let mut row = created.payload.clone();
    exec(
        db,
        "DELETE FROM media_attachments WHERE rowid = ?",
        vec![created.rowid.into()],
    )
    .await;
    row.insert("parent_entity_type".into(), parent.into());
    row.insert("relative_path".into(), path.into());
    apply_inbound_payload(
        db,
        "media_attachments",
        &created.entity_sync_id,
        "upsert",
        2,
        &serde_json::Value::Object(row).to_string(),
    )
    .await
    .expect("apply")
}

/// A forged file row of one record that names the folder of another record is refused when it
/// arrives (its file would take that record's file's place, `download_one`); a row in its own
/// folder is applied; a parent type this version does not know waits.
#[tokio::test]
async fn a_received_file_row_names_only_the_folder_of_its_parent_type() {
    let db = started_db().await;
    let mut factory = RowFactory::new();

    match received_file(&db, &mut factory, "equipment", "wo_attachments/7/a-report.pdf").await {
        ApplyOutcome::Conflict { code, .. } => assert_eq!(code, MEDIA_PATH_OUTSIDE_PARENT_FOLDER),
        other => panic!("expected a conflict, got {other:?}"),
    }
    match received_file(&db, &mut factory, "work_orders", "di_attachments/3/a-photo.png").await {
        ApplyOutcome::Conflict { code, .. } => assert_eq!(code, MEDIA_PATH_OUTSIDE_PARENT_FOLDER),
        other => panic!("expected a conflict, got {other:?}"),
    }
    // In the message folder: refused too (by the messaging check, `messaging::sync_check`).
    assert!(matches!(
        received_file(&db, &mut factory, "equipment", MESSAGE_FILE).await,
        ApplyOutcome::Conflict { .. }
    ));
    assert!(matches!(
        received_file(&db, &mut factory, "a_new_type", "asset_photos/1/p.jpg").await,
        ApplyOutcome::Deferred { .. }
    ));
    assert!(matches!(
        received_file(&db, &mut factory, "work_orders", "wo_attachments/7/a-report.pdf").await,
        ApplyOutcome::Applied
    ));
    assert!(matches!(
        received_file(&db, &mut factory, "equipment", "asset_photos/1/p.jpg").await,
        ApplyOutcome::Applied
    ));
}

/// The download of a file reads the parent type of its row, to write the file only in that
/// type's folder.
#[tokio::test]
async fn a_queued_download_knows_the_parent_type_of_its_file() {
    let db = started_db().await;
    let mut factory = RowFactory::new();
    let ApplyOutcome::Applied = received_file(&db, &mut factory, "work_orders", "wo_attachments/7/b-report.pdf").await
    else {
        panic!("applied");
    };
    let due = crate::sync::transport::store::list_due_media_downloads(&db, 50)
        .await
        .expect("due");
    let queued = due
        .iter()
        .find(|d| d.relative_path.as_deref() == Some("wo_attachments/7/b-report.pdf"))
        .expect("queued");
    assert_eq!(queued.parent_entity_type.as_deref(), Some("work_orders"));
}

/// A row with no parent type is refused, not left waiting.
#[tokio::test]
async fn a_received_file_row_without_a_parent_type_is_refused() {
    let db = started_db().await;
    let mut factory = RowFactory::new();
    match received_file(&db, &mut factory, "", "asset_photos/1/p.jpg").await {
        ApplyOutcome::Conflict { code, .. } => assert_eq!(code, MEDIA_PATH_OUTSIDE_PARENT_FOLDER),
        other => panic!("expected a conflict, got {other:?}"),
    }
}

/// Inspection files refused at download because their folder was not a media folder yet are
/// queued again; a path still outside every media folder stays refused.
#[tokio::test]
async fn downloads_refused_before_their_folder_was_a_media_folder_are_queued_again() {
    let db = started_db().await;
    for (id, path) in [
        ("d-insp", "inspection_evidence/4/a-photo.jpg"),
        ("d-db", "maintafox.db"),
    ] {
        exec(
            &db,
            "INSERT INTO sync_media_downloads (entity_sync_id, object_key, content_sha256, byte_size, \
                 relative_path, status, attempt_count, last_error) \
             VALUES (?, 'k', 'h', 3, ?, 'failed', 1, ?)",
            vec![
                id.into(),
                path.into(),
                format!("media path '{path}' is not inside a media directory").into(),
            ],
        )
        .await;
    }
    let queued = crate::sync::media::requeue_downloads_now_in_a_media_folder(&db)
        .await
        .expect("requeue");
    assert_eq!(queued, 1);
    let status = |id: &'static str| {
        let db = db.clone();
        async move {
            crate::sync::test_support::scalar_opt_text(
                &db,
                "SELECT status FROM sync_media_downloads WHERE entity_sync_id = ?",
                vec![id.into()],
            )
            .await
        }
    };
    assert_eq!(status("d-insp").await.as_deref(), Some("pending"));
    assert_eq!(status("d-db").await.as_deref(), Some("failed"));
}
