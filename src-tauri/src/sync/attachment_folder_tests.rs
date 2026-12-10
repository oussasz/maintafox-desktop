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
