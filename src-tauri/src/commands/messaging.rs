//! IPC commands of internal messaging (`messaging`, migration 303).
//!
//! Every command needs a session and `msg.use`; groups and the retention period need `msg.manage`
//! (the period also a step-up). What a command reads is limited to the conversations the caller
//! takes part in (`messaging::access`).

use serde::{Deserialize, Serialize};
use tauri::{Manager, State};

use crate::auth::rbac::PermissionScope;
use crate::errors::{AppError, AppResult};
use crate::messaging::groups::{self, MessagingGroup, SaveGroupInput};
use crate::messaging::links::{self, RecordCard};
use crate::messaging::queries::{
    self, AttachmentView, Folder, NewMessageInput, NewThreadInput, RecipientInput, RecipientOption, Sent, ThreadDetail,
    ThreadSummary,
};
use crate::messaging::retention::{self, RetentionPreview, RetentionSetting};
use crate::messaging::{attachments, refuse};
use crate::rbac::permissions::{MSG_MANAGE, MSG_USE};
use crate::state::AppState;
use crate::{require_permission, require_session, require_step_up};

fn app_data_dir(app: &tauri::AppHandle) -> AppResult<std::path::PathBuf> {
    app.path()
        .app_data_dir()
        .map_err(|e| AppError::Internal(anyhow::anyhow!("app_data_dir: {e}")))
}

async fn access_map(state: &State<'_, AppState>, user_id: i32) -> AppResult<crate::auth::scope::AccessMap> {
    crate::auth::scope::access_map_cached(&state.db, &state.permission_cache, user_id).await
}

#[tauri::command]
pub async fn msg_list_threads(
    folder: Folder,
    search: Option<String>,
    limit: Option<u64>,
    state: State<'_, AppState>,
) -> AppResult<Vec<ThreadSummary>> {
    let user = require_session!(state);
    require_permission!(state, &user, MSG_USE, PermissionScope::Global);
    queries::list_threads(
        &state.db,
        i64::from(user.user_id),
        folder,
        search.as_deref(),
        limit.unwrap_or(50),
    )
    .await
}

#[tauri::command]
pub async fn msg_get_thread(thread_id: i64, state: State<'_, AppState>) -> AppResult<ThreadDetail> {
    let user = require_session!(state);
    require_permission!(state, &user, MSG_USE, PermissionScope::Global);
    let map = access_map(&state, user.user_id).await?;
    queries::get_thread(&state.db, &map, i64::from(user.user_id), thread_id).await
}

#[tauri::command]
pub async fn msg_create_thread(input: NewThreadInput, state: State<'_, AppState>) -> AppResult<Sent> {
    let user = require_session!(state);
    require_permission!(state, &user, MSG_USE, PermissionScope::Global);
    let map = access_map(&state, user.user_id).await?;
    queries::create_thread(&state.db, &map, i64::from(user.user_id), &input).await
}

#[tauri::command]
pub async fn msg_send_message(input: NewMessageInput, state: State<'_, AppState>) -> AppResult<Sent> {
    let user = require_session!(state);
    require_permission!(state, &user, MSG_USE, PermissionScope::Global);
    let map = access_map(&state, user.user_id).await?;
    queries::send_message(&state.db, &map, i64::from(user.user_id), &input).await
}

#[tauri::command]
pub async fn msg_add_participants(
    thread_id: i64,
    recipients: Vec<RecipientInput>,
    state: State<'_, AppState>,
) -> AppResult<usize> {
    let user = require_session!(state);
    require_permission!(state, &user, MSG_USE, PermissionScope::Global);
    queries::add_participants(&state.db, i64::from(user.user_id), thread_id, &recipients).await
}

#[tauri::command]
pub async fn msg_mark_thread(thread_id: i64, mark: String, state: State<'_, AppState>) -> AppResult<()> {
    let user = require_session!(state);
    require_permission!(state, &user, MSG_USE, PermissionScope::Global);
    queries::mark_thread(&state.db, i64::from(user.user_id), thread_id, &mark).await
}

#[tauri::command]
pub async fn msg_unread_count(state: State<'_, AppState>) -> AppResult<i64> {
    let user = require_session!(state);
    require_permission!(state, &user, MSG_USE, PermissionScope::Global);
    queries::unread_count(&state.db, i64::from(user.user_id)).await
}

/// New messages to toast on this PC since `since_id` (none: the watermark of the session start).
#[tauri::command]
pub async fn msg_pending_toasts(
    since_id: Option<i64>,
    state: State<'_, AppState>,
) -> AppResult<crate::messaging::toast::ToastBatch> {
    let user = require_session!(state);
    require_permission!(state, &user, MSG_USE, PermissionScope::Global);
    crate::messaging::toast::pending_toasts(&state.db, i64::from(user.user_id), since_id).await
}

/// Shows one OS toast worded by the window (author and subject, never the text of a message).
#[tauri::command]
pub async fn msg_show_toast(
    title: String,
    body: String,
    app: tauri::AppHandle,
    state: State<'_, AppState>,
) -> AppResult<bool> {
    use tauri_plugin_notification::NotificationExt;

    let user = require_session!(state);
    require_permission!(state, &user, MSG_USE, PermissionScope::Global);
    if title.trim().is_empty() {
        return Err(AppError::ValidationFailed(vec![
            "GATE_CMD_MSG_TOAST_TITLE_REQUIRED: title is required.".into(),
        ]));
    }
    // A device without a notification service is not an error: the badge still shows the message.
    Ok(app
        .notification()
        .builder()
        .title(title.trim())
        .body(body.trim())
        .show()
        .is_ok())
}

#[tauri::command]
pub async fn msg_search_recipients(query: String, state: State<'_, AppState>) -> AppResult<Vec<RecipientOption>> {
    let user = require_session!(state);
    require_permission!(state, &user, MSG_USE, PermissionScope::Global);
    queries::search_recipients(&state.db, i64::from(user.user_id), &query, 8).await
}

#[tauri::command]
pub async fn msg_search_link_targets(
    query: String,
    kinds: Option<Vec<String>>,
    state: State<'_, AppState>,
) -> AppResult<Vec<RecordCard>> {
    let user = require_session!(state);
    require_permission!(state, &user, MSG_USE, PermissionScope::Global);
    let map = access_map(&state, user.user_id).await?;
    links::search_targets(&state.db, &map, &query, kinds.as_deref(), 6).await
}

/// The categories of the plant's list, for the composer (readable with `msg.use` alone: the
/// reference screens need `ref.view`).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct MessageCategoryOption {
    pub code: String,
    pub label: String,
    pub label_en: Option<String>,
}

#[tauri::command]
pub async fn msg_list_categories(state: State<'_, AppState>) -> AppResult<Vec<MessageCategoryOption>> {
    use sea_orm::{ConnectionTrait, DbBackend, Statement};
    let user = require_session!(state);
    require_permission!(state, &user, MSG_USE, PermissionScope::Global);
    let rows = state
        .db
        .query_all(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT rv.code, rv.label, json_extract(rv.metadata_json, '$.label_en') AS label_en \
               FROM reference_values rv \
              WHERE rv.is_active = 1 AND rv.set_id = ( \
                    SELECT rs.id FROM reference_sets rs JOIN reference_domains d ON d.id = rs.domain_id \
                     WHERE UPPER(TRIM(d.code)) = ? AND rs.status = 'published' \
                     ORDER BY rs.version_no DESC LIMIT 1) \
              ORDER BY rv.sort_order, rv.label",
            [crate::messaging::CATEGORY_DOMAIN.into()],
        ))
        .await?;
    rows.iter()
        .map(|r| {
            Ok(MessageCategoryOption {
                code: r.try_get("", "code")?,
                label: r.try_get("", "label")?,
                label_en: r.try_get("", "label_en")?,
            })
        })
        .collect::<Result<Vec<_>, sea_orm::DbErr>>()
        .map_err(AppError::from)
}

#[tauri::command]
pub async fn msg_add_attachment(
    app: tauri::AppHandle,
    message_id: i64,
    file_name: String,
    mime_type: String,
    file_bytes: Vec<u8>,
    state: State<'_, AppState>,
) -> AppResult<AttachmentView> {
    let user = require_session!(state);
    require_permission!(state, &user, MSG_USE, PermissionScope::Global);
    let dir = app_data_dir(&app)?;
    attachments::add_attachment(
        &state.db,
        &dir,
        i64::from(user.user_id),
        message_id,
        &file_name,
        &mime_type,
        &file_bytes,
    )
    .await
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct AttachmentFile {
    pub file_name: String,
    pub mime_type: String,
    pub bytes: Vec<u8>,
}

#[tauri::command]
pub async fn msg_read_attachment(
    app: tauri::AppHandle,
    attachment_id: i64,
    state: State<'_, AppState>,
) -> AppResult<AttachmentFile> {
    let user = require_session!(state);
    require_permission!(state, &user, MSG_USE, PermissionScope::Global);
    let dir = app_data_dir(&app)?;
    let (file_name, mime_type, bytes) =
        attachments::read_attachment(&state.db, &dir, i64::from(user.user_id), attachment_id).await?;
    Ok(AttachmentFile {
        file_name,
        mime_type,
        bytes,
    })
}

// ── Groups (msg.manage) ─────────────────────────────────────────────────────────────────────────

#[tauri::command]
pub async fn msg_list_groups(state: State<'_, AppState>) -> AppResult<Vec<MessagingGroup>> {
    let user = require_session!(state);
    require_permission!(state, &user, MSG_MANAGE, PermissionScope::Global);
    groups::list_groups(&state.db).await
}

#[tauri::command]
pub async fn msg_save_group(input: SaveGroupInput, state: State<'_, AppState>) -> AppResult<i64> {
    let user = require_session!(state);
    require_permission!(state, &user, MSG_MANAGE, PermissionScope::Global);
    groups::save_group(&state.db, i64::from(user.user_id), &input).await
}

#[tauri::command]
pub async fn msg_set_group_active(
    group_id: i64,
    expected_row_version: i64,
    active: bool,
    state: State<'_, AppState>,
) -> AppResult<()> {
    let user = require_session!(state);
    require_permission!(state, &user, MSG_MANAGE, PermissionScope::Global);
    groups::set_group_active(
        &state.db,
        i64::from(user.user_id),
        group_id,
        expected_row_version,
        active,
    )
    .await
}

// ── Retention (msg.manage, step-up to change) ───────────────────────────────────────────────────

#[tauri::command]
pub async fn msg_get_retention(state: State<'_, AppState>) -> AppResult<RetentionSetting> {
    let user = require_session!(state);
    require_permission!(state, &user, MSG_MANAGE, PermissionScope::Global);
    retention::get_setting(&state.db).await
}

#[tauri::command]
pub async fn msg_preview_retention(years: i64, state: State<'_, AppState>) -> AppResult<RetentionPreview> {
    let user = require_session!(state);
    require_permission!(state, &user, MSG_MANAGE, PermissionScope::Global);
    retention::preview(&state.db, years, crate::clock::now()).await
}

#[tauri::command]
pub async fn msg_set_retention(years: i64, state: State<'_, AppState>) -> AppResult<RetentionSetting> {
    let user = require_session!(state);
    require_permission!(state, &user, MSG_MANAGE, PermissionScope::Global);
    require_step_up!(state);
    if !(crate::messaging::MIN_RETENTION_YEARS..=crate::messaging::MAX_RETENTION_YEARS).contains(&years) {
        return Err(refuse(
            crate::messaging::ERR_RETENTION_OUT_OF_RANGE,
            "between 1 and 10 years",
        ));
    }
    retention::set_years(&state.db, i64::from(user.user_id), years).await
}
