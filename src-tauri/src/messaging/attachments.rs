//! Files attached to messages: the media pipeline of the library and attachments.
//!
//! The file is written under `msg_attachments/<message sync id>/<uuid>-<name>` in the app data
//! folder and its `media_attachments` row (parent `msg_messages`) makes the sync worker upload it
//! and the other PCs download it to the same place. Only the author of a message attaches files to
//! it; only the people taking part in the conversation read them.

use std::collections::BTreeMap;
use std::path::Path;

use sea_orm::{ConnectionTrait, DatabaseConnection, DbBackend, Statement, TransactionTrait};
use uuid::Uuid;

use super::queries::AttachmentView;
use super::{
    access, refuse, ERR_ATTACHMENT_EMPTY, ERR_ATTACHMENT_NAME_INVALID, ERR_ATTACHMENT_NOT_AUTHOR,
    ERR_ATTACHMENT_NOT_DOWNLOADED, ERR_ATTACHMENT_NOT_FOUND, ERR_ATTACHMENT_TOO_LARGE,
};
use crate::errors::AppResult;

/// `media_attachments.parent_entity_type` of a message's files.
pub const PARENT_TYPE: &str = "msg_messages";
/// Folder of the files (`sync::media::MEDIA_STORAGE_DIRECTORIES`).
pub const STORAGE_DIRECTORY: &str = "msg_attachments";
/// Largest file attached (the library's limit).
pub const MAX_ATTACHMENT_BYTES: usize = 25 * 1024 * 1024;

fn view(r: &sea_orm::QueryResult) -> AppResult<AttachmentView> {
    Ok(AttachmentView {
        attachment_id: r.try_get("", "id")?,
        file_name: r.try_get("", "file_name")?,
        mime_type: r.try_get("", "mime_type")?,
        byte_size: r.try_get("", "byte_size")?,
        relative_path: r.try_get("", "relative_path")?,
    })
}

/// The files of these messages, by message.
pub async fn of_messages(
    conn: &impl ConnectionTrait,
    message_ids: &[i64],
) -> AppResult<BTreeMap<i64, Vec<AttachmentView>>> {
    let mut out: BTreeMap<i64, Vec<AttachmentView>> = BTreeMap::new();
    if message_ids.is_empty() {
        return Ok(out);
    }
    let marks = vec!["?"; message_ids.len()].join(",");
    let rows = conn
        .query_all(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            format!(
                "SELECT m.id AS message_id, a.id, a.file_name, a.mime_type, a.byte_size, a.relative_path \
                   FROM media_attachments a \
                   JOIN msg_messages m ON a.parent_entity_type = '{PARENT_TYPE}' \
                    AND a.parent_entity_sync_id = m.entity_sync_id \
                  WHERE m.id IN ({marks}) ORDER BY a.id"
            ),
            message_ids.iter().map(|i| sea_orm::Value::from(*i)).collect::<Vec<_>>(),
        ))
        .await?;
    for r in &rows {
        out.entry(r.try_get("", "message_id")?).or_default().push(view(r)?);
    }
    Ok(out)
}

/// The file of a message is kept under that message's own folder,
/// `msg_attachments/<message sync id>/<file>` (one level, no `..`): a row received for one message
/// cannot point at the file of another (`messaging::sync_check`, [`read_attachment`]).
pub fn path_belongs_to(relative_path: &str, message_sync_id: &str) -> bool {
    let Some(rest) = relative_path.strip_prefix(&format!("{STORAGE_DIRECTORY}/{message_sync_id}/")) else {
        return false;
    };
    !message_sync_id.is_empty()
        && !rest.is_empty()
        && !rest.contains('/')
        && !rest.contains('\\')
        && !rest.contains("..")
        && crate::sync::media::media_storage_path(relative_path).is_some()
}

/// A file name kept as is, without folders; refused when empty or unusable.
fn sanitized_name(raw: &str) -> AppResult<String> {
    let name = Path::new(raw.trim())
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("")
        .trim()
        .to_string();
    if name.is_empty() || name.contains("..") || name.chars().any(char::is_control) {
        return Err(refuse(ERR_ATTACHMENT_NAME_INVALID, "invalid file name"));
    }
    Ok(name.chars().take(180).collect())
}

/// Attaches a file to a message of the author's (the screens send the message, then its files).
pub async fn add_attachment(
    db: &DatabaseConnection,
    app_data_dir: &Path,
    author_id: i64,
    message_id: i64,
    file_name: &str,
    mime_type: &str,
    bytes: &[u8],
) -> AppResult<AttachmentView> {
    if bytes.is_empty() {
        return Err(refuse(ERR_ATTACHMENT_EMPTY, "the file is empty"));
    }
    if bytes.len() > MAX_ATTACHMENT_BYTES {
        return Err(refuse(ERR_ATTACHMENT_TOO_LARGE, "larger than 25 MB"));
    }
    let name = sanitized_name(file_name)?;
    let row = db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT entity_sync_id, author_id FROM msg_messages WHERE id = ?",
            [message_id.into()],
        ))
        .await?
        .ok_or_else(|| refuse(ERR_ATTACHMENT_NOT_AUTHOR, "message not found"))?;
    let author: i64 = row.try_get("", "author_id")?;
    if author != author_id {
        return Err(refuse(
            ERR_ATTACHMENT_NOT_AUTHOR,
            "only the author of a message attaches files to it",
        ));
    }
    let message_sync_id: String = row.try_get("", "entity_sync_id")?;
    let mime = if mime_type.trim().is_empty() {
        "application/octet-stream".to_string()
    } else {
        mime_type.trim().chars().take(120).collect()
    };
    let relative_path = format!("{STORAGE_DIRECTORY}/{message_sync_id}/{}-{name}", Uuid::new_v4());
    let absolute = app_data_dir.join(&relative_path);
    let env = crate::sync::media::resolve_media_deployment_env();
    let tenant_id = crate::sync::media::resolve_media_tenant_id(db).await;
    let media = crate::sync::media::build_media_attachment(
        env,
        &tenant_id,
        PARENT_TYPE,
        &message_sync_id,
        &name,
        &mime,
        bytes,
        Some(relative_path.clone()),
        None,
    )?;
    if let Some(parent) = absolute.parent() {
        std::fs::create_dir_all(parent)?;
    }
    std::fs::write(&absolute, bytes)?;
    // The file is removed again when its row cannot be written (no orphan file).
    let stored = async {
        let txn = db.begin().await?;
        crate::sync::media::upsert_media_attachment_row(&txn, &media).await?;
        let stored = txn
            .query_one(Statement::from_sql_and_values(
                DbBackend::Sqlite,
                "SELECT id, file_name, mime_type, byte_size, relative_path FROM media_attachments WHERE entity_sync_id = ?",
                [media.entity_sync_id.clone().into()],
            ))
            .await?
            .ok_or_else(|| refuse(ERR_ATTACHMENT_NOT_FOUND, "attachment not stored"))?;
        txn.commit().await?;
        AppResult::Ok(stored)
    }
    .await;
    match stored {
        Ok(stored) => view(&stored),
        Err(err) => {
            let _ = std::fs::remove_file(&absolute);
            Err(err)
        }
    }
}

/// The bytes of an attached file, for a reader who takes part in its conversation.
pub async fn read_attachment(
    conn: &impl ConnectionTrait,
    app_data_dir: &Path,
    reader_id: i64,
    attachment_id: i64,
) -> AppResult<(String, String, Vec<u8>)> {
    let row = conn
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            format!(
                "SELECT m.thread_id, m.entity_sync_id AS message_sync_id, a.file_name, a.mime_type, a.relative_path FROM media_attachments a \
                   JOIN msg_messages m ON a.parent_entity_type = '{PARENT_TYPE}' \
                    AND a.parent_entity_sync_id = m.entity_sync_id \
                  WHERE a.id = ?"
            ),
            [attachment_id.into()],
        ))
        .await?
        .ok_or_else(|| refuse(ERR_ATTACHMENT_NOT_FOUND, "attachment not found"))?;
    let thread_id: i64 = row.try_get("", "thread_id")?;
    if !access::takes_part(conn, reader_id, thread_id).await? {
        return Err(refuse(ERR_ATTACHMENT_NOT_FOUND, "attachment not found"));
    }
    let relative: Option<String> = row.try_get("", "relative_path")?;
    let message_sync_id: String = row.try_get("", "message_sync_id")?;
    let path = relative
        .as_deref()
        .filter(|p| path_belongs_to(p, &message_sync_id))
        .and_then(crate::sync::media::media_storage_path)
        .ok_or_else(|| refuse(ERR_ATTACHMENT_NOT_FOUND, "attachment has no usable path"))?;
    let bytes = std::fs::read(app_data_dir.join(path))
        .map_err(|_| refuse(ERR_ATTACHMENT_NOT_DOWNLOADED, "the file is not on this PC yet"))?;
    Ok((row.try_get("", "file_name")?, row.try_get("", "mime_type")?, bytes))
}
