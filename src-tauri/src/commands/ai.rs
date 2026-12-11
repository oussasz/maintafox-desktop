//! IPC commands of the local AI assistants (ADR-006).
//!
//! - `ia.use`: ask Dalil or Marko (`ai_chat`, `ai_cancel_chat`, `ai_warm_up`), and the "IA" assist
//!   in long text fields (`ai_assist`).
//! - `ia.manage` + step-up: install, import, remove, switch on or off (audited).
//! - `ai_status`: any signed-in person (the rail decides whether to show the assistant).
//!
//! The assistants write nothing: they read with the person's rights (`ai::context`) and answer.

use std::collections::HashMap;

use serde::{Deserialize, Serialize};
use tauri::ipc::Channel;
use tauri::{AppHandle, State};
use tokio_util::sync::CancellationToken;

use crate::ai::assist::{self, AssistMode, MarkerLanguage};
use crate::ai::catalog::{self, ModelSpec};
use crate::ai::chat::{self, ChatMessage, Gate, Persona};
use crate::ai::context::{self, ContextRef, Source};
use crate::ai::download::{self, TransferError, TransferEvent};
use crate::ai::engine::{self, EngineError, EngineState, LaunchSpec};
use crate::ai::store::AiConfig;
use crate::ai::structurer::{self, CodingAsk, CodingCatalogue, CodingProposal, CodingText};
use crate::ai::structurer_db;
use crate::ai::{self as ai, AiRuntime};
use crate::audit::writer::{write_audit_event, AuditEventInput};
use crate::auth::rbac::PermissionScope;
use crate::errors::{issue_params, org_validation_failed, AppError, AppResult};
use crate::state::AppState;
use crate::{require_permission, require_session, require_step_up};

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiModelInfo {
    #[serde(flatten)]
    pub spec: ModelSpec,
    pub installed: bool,
    /// Bytes already downloaded and kept for a resume.
    pub partial_bytes: u64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiStatus {
    /// The PC has enough memory for at least the light model.
    pub supported: bool,
    pub total_ram_gb: f64,
    pub available_ram_gb: f64,
    /// The llama.cpp server is part of this installation.
    pub engine_bundled: bool,
    pub recommended_model_id: Option<String>,
    pub installed_model_id: Option<String>,
    pub enabled: bool,
    /// Installed, switched on and bundled: the assistants can answer.
    pub ready: bool,
    pub engine: EngineState,
    pub transfer_running: bool,
    pub models: Vec<AiModelInfo>,
}

fn io(e: std::io::Error) -> AppError {
    AppError::Io(e)
}

fn coded(code: &str, message: impl Into<String>) -> AppError {
    org_validation_failed(code, message, HashMap::new())
}

fn engine_error(e: EngineError) -> AppError {
    match &e {
        EngineError::LowMemory(free, need) => org_validation_failed(
            e.code(),
            format!("Not enough free memory for the AI: {free:.1} GB free, {need:.1} GB needed"),
            issue_params(&[("free", format!("{free:.1}")), ("need", format!("{need:.1}"))]),
        ),
        EngineError::Missing => coded(e.code(), "The AI engine is not part of this installation"),
        EngineError::Stopped => coded(e.code(), "The AI engine was stopped while starting"),
        EngineError::Failed(detail) => {
            tracing::warn!("ai: engine failed: {}", chat::log_safe(detail));
            coded(e.code(), "The AI engine did not start")
        }
    }
}

/// The window gets only the code and a plain message, and the log a cleaned detail (no address,
/// no upstream name), so no upstream name reaches the customer (white label, ADR-006 §7).
fn transfer_error(e: TransferError) -> AppError {
    tracing::warn!(
        "ai: model transfer failed ({}): {}",
        e.code(),
        chat::log_safe(&e.detail())
    );
    let message = match &e {
        TransferError::Network(_) => "The download was interrupted",
        TransferError::Mismatch(_) => "The file is not the expected model",
        TransferError::Cancelled => "The download was paused",
        TransferError::Disk(_) => "The model file could not be written",
    };
    coded(e.code(), message)
}

fn status_of(app: &AppHandle, rt: &AiRuntime, transfer_running: bool) -> AppResult<AiStatus> {
    let paths = ai::paths(app).map_err(io)?;
    let config = paths.read_config();
    let installed = paths.installed_model();
    let total = engine::total_ram_gb();
    let engine_bundled = ai::server_path(app).is_some();
    let models = catalog::MODELS
        .iter()
        .map(|m| AiModelInfo {
            spec: *m,
            installed: installed.is_some_and(|i| i.id == m.id),
            partial_bytes: std::fs::metadata(paths.partial_file(m)).map(|md| md.len()).unwrap_or(0),
        })
        .collect();
    Ok(AiStatus {
        supported: total >= catalog::MIN_SUPPORTED_RAM_GB,
        total_ram_gb: (total * 10.0).round() / 10.0,
        available_ram_gb: (engine::available_ram_gb() * 10.0).round() / 10.0,
        engine_bundled,
        recommended_model_id: catalog::recommended(total).map(|m| m.id.to_string()),
        installed_model_id: installed.map(|m| m.id.to_string()),
        enabled: config.enabled,
        ready: installed.is_some() && config.enabled && engine_bundled,
        engine: rt.engine.state_now(),
        transfer_running,
        models,
    })
}

async fn audit(state: &AppState, user_id: i64, action: &str, details: serde_json::Value) -> AppResult<()> {
    write_audit_event(
        &state.db,
        AuditEventInput {
            action_code: action.to_string(),
            target_type: Some("ai_model".to_string()),
            target_id: details["modelId"].as_str().map(str::to_string),
            actor_id: Some(user_id),
            auth_context: "step_up".to_string(),
            result: "success".to_string(),
            before_hash: None,
            after_hash: None,
            retention_class: "security".to_string(),
            details_json: Some(details),
        },
    )
    .await
    .map(|_| ())
}

#[tauri::command]
pub async fn ai_status(app: AppHandle, state: State<'_, AppState>, rt: State<'_, AiRuntime>) -> AppResult<AiStatus> {
    let _user = require_session!(state);
    let running = transfer_running(&rt).await;
    status_of(&app, &rt, running)
}

fn model(model_id: &str) -> AppResult<&'static ModelSpec> {
    catalog::find(model_id).ok_or_else(|| AppError::NotFound {
        entity: "AiModel".into(),
        id: model_id.into(),
    })
}

/// A download or import holds the transfer slot (a removal holding it is not shown as one).
async fn transfer_running(rt: &AiRuntime) -> bool {
    rt.transfer.lock().await.is_some() && !rt.removing.load(std::sync::atomic::Ordering::SeqCst)
}

/// Takes the single transfer slot, or refuses when a download, import or removal holds it.
async fn begin_transfer(rt: &AiRuntime) -> AppResult<CancellationToken> {
    let mut slot = rt.transfer.lock().await;
    if slot.is_some() {
        if rt.removing.load(std::sync::atomic::Ordering::SeqCst) {
            return Err(coded("AI_MODEL_REMOVING", "The AI model is being removed"));
        }
        return Err(coded("AI_TRANSFER_RUNNING", "A model download is already running"));
    }
    let token = CancellationToken::new();
    *slot = Some(token.clone());
    Ok(token)
}

/// Stops the engine before the model is removed, replaced or switched off. Running answers are
/// stopped, and no chat can start the engine again until the returned guard is dropped.
async fn exclusive_stop(rt: &AiRuntime) -> tokio::sync::RwLockWriteGuard<'_, ()> {
    // One queued request for the write lock (fair: no new chat takes the read lock after it).
    let write = rt.model_use.write();
    tokio::pin!(write);
    let mut tick = tokio::time::interval(std::time::Duration::from_millis(50));
    let guard = loop {
        // Again on each tick: a chat that registered meanwhile is stopped too, and a start in
        // progress (which holds no answer yet) gives up instead of loading the model.
        for token in rt.chats.lock().await.values() {
            token.cancel();
        }
        rt.engine.abort_start();
        tokio::select! {
            guard = &mut write => break guard,
            _ = tick.tick() => {}
        }
    };
    rt.engine.stop().await;
    guard
}

/// After a verified transfer: records the model as installed and stops an engine still running
/// the previous model.
async fn adopt(app: &AppHandle, rt: &AiRuntime, spec: &ModelSpec) -> AppResult<()> {
    let paths = ai::paths(app).map_err(io)?;
    let _exclusive = exclusive_stop(rt).await;
    // Read under the lock: a switch-off that ran meanwhile is kept.
    let previous = paths.read_config();
    paths
        .write_config(&AiConfig {
            installed_model_id: Some(spec.id.to_string()),
            enabled: previous.enabled,
        })
        .map_err(io)?;
    // Only one model on disk: remove the other one.
    if let Some(old) = previous.installed_model_id.as_deref().and_then(catalog::find) {
        if old.id != spec.id {
            let _ = std::fs::remove_file(paths.model_file(old));
        }
    }
    Ok(())
}

fn send_progress(channel: &Channel<TransferEvent>, event: TransferEvent) {
    if let Err(e) = channel.send(event) {
        tracing::warn!("ai: progress could not reach the window: {e}");
    }
}

#[tauri::command]
pub async fn ai_download_model(
    app: AppHandle,
    state: State<'_, AppState>,
    rt: State<'_, AiRuntime>,
    model_id: String,
    on_progress: Channel<TransferEvent>,
) -> AppResult<AiStatus> {
    let user = require_session!(state);
    require_permission!(
        state,
        &user,
        crate::rbac::permissions::IA_MANAGE,
        PermissionScope::Global
    );
    require_step_up!(state);
    let spec = model(&model_id)?;
    let paths = ai::paths(&app).map_err(io)?;
    let token = begin_transfer(&rt).await?;
    let result = async {
        let client = download::http_client().map_err(|e| coded("AI_DOWNLOAD_NETWORK", e))?;
        download::download_verified(
            &client,
            spec.url,
            spec.size_bytes,
            spec.sha256,
            &paths.partial_file(spec),
            &paths.model_file(spec),
            &token,
            |e| send_progress(&on_progress, e),
        )
        .await
        .map_err(transfer_error)?;
        // Still holding the slot: no removal can delete the file between the check and this.
        adopt(&app, &rt, spec).await
    }
    .await;
    *rt.transfer.lock().await = None;
    result?;
    audit(
        &state,
        user.user_id.into(),
        "ai.model_installed",
        serde_json::json!({"modelId": spec.id, "source": "download", "verified": true}),
    )
    .await?;
    status_of(&app, &rt, false)
}

#[tauri::command]
pub async fn ai_import_model(
    app: AppHandle,
    state: State<'_, AppState>,
    rt: State<'_, AiRuntime>,
    model_id: String,
    file_path: String,
    on_progress: Channel<TransferEvent>,
) -> AppResult<AiStatus> {
    let user = require_session!(state);
    require_permission!(
        state,
        &user,
        crate::rbac::permissions::IA_MANAGE,
        PermissionScope::Global
    );
    require_step_up!(state);
    let spec = model(&model_id)?;
    let paths = ai::paths(&app).map_err(io)?;
    let token = begin_transfer(&rt).await?;
    let result = async {
        download::import_verified(
            std::path::Path::new(&file_path),
            spec.size_bytes,
            spec.sha256,
            &paths.partial_file(spec),
            &paths.model_file(spec),
            &token,
            |e| send_progress(&on_progress, e),
        )
        .await
        .map_err(transfer_error)?;
        // Still holding the slot: no removal can delete the file between the check and this.
        adopt(&app, &rt, spec).await
    }
    .await;
    *rt.transfer.lock().await = None;
    result?;
    audit(
        &state,
        user.user_id.into(),
        "ai.model_installed",
        serde_json::json!({"modelId": spec.id, "source": "file", "verified": true}),
    )
    .await?;
    status_of(&app, &rt, false)
}

/// Stops the running download or import (a download keeps its part for a resume).
#[tauri::command]
pub async fn ai_cancel_transfer(state: State<'_, AppState>, rt: State<'_, AiRuntime>) -> AppResult<()> {
    let user = require_session!(state);
    require_permission!(
        state,
        &user,
        crate::rbac::permissions::IA_MANAGE,
        PermissionScope::Global
    );
    if let Some(token) = rt.transfer.lock().await.as_ref() {
        token.cancel();
    }
    Ok(())
}

/// Removes the model (and any partial download) from this PC and stops the engine.
#[tauri::command]
pub async fn ai_remove_model(
    app: AppHandle,
    state: State<'_, AppState>,
    rt: State<'_, AiRuntime>,
) -> AppResult<AiStatus> {
    let user = require_session!(state);
    require_permission!(
        state,
        &user,
        crate::rbac::permissions::IA_MANAGE,
        PermissionScope::Global
    );
    require_step_up!(state);
    // Holds the transfer slot for the whole removal: no download can start and write a
    // partial file while the files are deleted.
    begin_transfer(&rt).await?;
    rt.removing.store(true, std::sync::atomic::Ordering::SeqCst);
    let removed = remove_model_files(&app, &rt).await;
    {
        let mut slot = rt.transfer.lock().await;
        rt.removing.store(false, std::sync::atomic::Ordering::SeqCst);
        *slot = None;
    }
    let config = removed?;
    audit(
        &state,
        user.user_id.into(),
        "ai.model_removed",
        serde_json::json!({"modelId": config.installed_model_id}),
    )
    .await?;
    status_of(&app, &rt, false)
}

/// Stops the engine, deletes every model file and records that none is installed.
/// Returns the settings as they were before.
async fn remove_model_files(app: &AppHandle, rt: &AiRuntime) -> AppResult<AiConfig> {
    let _exclusive = exclusive_stop(rt).await;
    let paths = ai::paths(app).map_err(io)?;
    let config = paths.read_config();
    for m in catalog::MODELS {
        for f in [paths.model_file(m), paths.partial_file(m)] {
            match std::fs::remove_file(&f) {
                Ok(()) => {}
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
                Err(e) => return Err(io(e)),
            }
        }
    }
    paths
        .write_config(&AiConfig {
            installed_model_id: None,
            enabled: config.enabled,
        })
        .map_err(io)?;
    Ok(config)
}

/// Switches the assistants on or off on this PC without removing the model.
#[tauri::command]
pub async fn ai_set_enabled(
    app: AppHandle,
    state: State<'_, AppState>,
    rt: State<'_, AiRuntime>,
    enabled: bool,
) -> AppResult<AiStatus> {
    let user = require_session!(state);
    require_permission!(
        state,
        &user,
        crate::rbac::permissions::IA_MANAGE,
        PermissionScope::Global
    );
    require_step_up!(state);
    let _exclusive = if enabled { None } else { Some(exclusive_stop(&rt).await) };
    let paths = ai::paths(&app).map_err(io)?;
    let config = paths.read_config();
    paths
        .write_config(&AiConfig {
            installed_model_id: config.installed_model_id.clone(),
            enabled,
        })
        .map_err(io)?;
    audit(
        &state,
        user.user_id.into(),
        if enabled { "ai.enabled" } else { "ai.disabled" },
        serde_json::json!({"modelId": config.installed_model_id}),
    )
    .await?;
    status_of(&app, &rt, transfer_running(&rt).await)
}

/// The installed, switched-on model and how to start it; refuses otherwise.
fn launch_spec(app: &AppHandle) -> AppResult<LaunchSpec> {
    let paths = ai::paths(app).map_err(io)?;
    let config = paths.read_config();
    if !config.enabled {
        return Err(coded("AI_DISABLED", "The AI assistants are switched off on this PC"));
    }
    let spec = paths
        .installed_model()
        .ok_or_else(|| coded("AI_NOT_INSTALLED", "No AI model is installed on this PC"))?;
    let server = ai::server_path(app).ok_or_else(|| engine_error(EngineError::Missing))?;
    Ok(LaunchSpec::new(
        server,
        paths.model_file(spec),
        spec,
        paths.log_file(),
        paths.pid_file(),
    ))
}

/// Starts the engine ahead of the first question (the assistant page opened).
#[tauri::command]
pub async fn ai_warm_up(app: AppHandle, state: State<'_, AppState>, rt: State<'_, AiRuntime>) -> AppResult<()> {
    let user = require_session!(state);
    require_permission!(state, &user, crate::rbac::permissions::IA_USE, PermissionScope::Global);
    let _model = rt.model_use.read().await;
    let launch = launch_spec(&app)?;
    rt.engine.ensure(&launch).await.map(|_| ()).map_err(engine_error)
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiChatRequest {
    /// Chosen by the window, to stop this answer with `ai_cancel_chat`.
    pub request_id: String,
    pub persona: Persona,
    /// The conversation so far, ending with the new question.
    pub messages: Vec<ChatMessage>,
    pub context: Option<ContextRef>,
}

/// Streamed to the window while the answer is written.
#[derive(Debug, Clone, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum AiChatEvent {
    /// The engine is being started (first question after a pause).
    Starting,
    /// The plant's own records for this question, shown as cards before the model answers.
    Cards { cards: Vec<Source> },
    /// A finished line of the answer (summary, finding, step, check, safety).
    Item { item: chat::Item },
    /// The line being written.
    Partial { text: String },
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiChatOutcome {
    /// `maintenance`, or why the question was refused (the window shows a fixed text).
    pub gate: Gate,
    /// The raw typed lines, sent back as the assistant's turn with the next question.
    pub answer: String,
    pub items: Vec<chat::Item>,
    /// Empty when the question was refused.
    pub cards: Vec<Source>,
    pub cancelled: bool,
}

fn send_chat(channel: &Channel<AiChatEvent>, event: AiChatEvent) {
    if let Err(e) = channel.send(event) {
        tracing::debug!("ai: chat event could not reach the window: {e}");
    }
}

#[tauri::command]
pub async fn ai_chat(
    app: AppHandle,
    state: State<'_, AppState>,
    rt: State<'_, AiRuntime>,
    request: AiChatRequest,
    on_event: Channel<AiChatEvent>,
) -> AppResult<AiChatOutcome> {
    let user = require_session!(state);
    require_permission!(state, &user, crate::rbac::permissions::IA_USE, PermissionScope::Global);
    let history = chat::trim_history(&request.messages);
    let question = match history.last() {
        Some(m) if m.role == "user" => m.content.clone(),
        _ => {
            return Err(AppError::ValidationFailed(vec![
                "GATE_AI_NO_QUESTION: The conversation must end with a question".into(),
            ]))
        }
    };
    // Refuse at once when the model is missing or switched off (checked again before starting).
    launch_spec(&app)?;

    let refused = |gate: Gate, cancelled: bool| AiChatOutcome {
        gate,
        answer: String::new(),
        items: vec![],
        cards: vec![],
        cancelled,
    };

    let cancel = CancellationToken::new();
    rt.chats.lock().await.insert(request.request_id.clone(), cancel.clone());
    let result = async {
        // Plant data, read with this person's rights, before the model sees anything: the
        // attached record, then the records whose code is typed in the question. Shown at once.
        let mut refs: Vec<ContextRef> = request.context.clone().into_iter().collect();
        for r in context::detect(&state, &question).await {
            if !refs.contains(&r) {
                refs.push(r);
            }
        }
        let sheet = context::build(&state, &refs).await?;
        if !sheet.sources.is_empty() {
            send_chat(
                &on_event,
                AiChatEvent::Cards {
                    cards: sheet.sources.clone(),
                },
            );
        }
        if cancel.is_cancelled() {
            return Ok(refused(Gate::Maintenance, true));
        }
        if rt.engine.state_now() == EngineState::Off {
            send_chat(&on_event, AiChatEvent::Starting);
        }
        // Held until the answer ends: a removal waits for it (and stops it) before deleting.
        let _model = rt.model_use.read().await;
        if cancel.is_cancelled() {
            return Ok(refused(Gate::Maintenance, true));
        }
        // Read again under the guard: the model may have been removed or switched off meanwhile.
        let launch = launch_spec(&app)?;
        let endpoint = match rt.engine.ensure(&launch).await {
            Ok(endpoint) => endpoint,
            // Stopped by the person, or by a removal that called off the start.
            Err(_) if cancel.is_cancelled() => return Ok(refused(Gate::Maintenance, true)),
            Err(e) => return Err(engine_error(e)),
        };
        let _busy = rt.engine.busy_guard();
        let client = rt.engine.client();
        let engine_failed = |e: chat::ChatError| match e {
            chat::ChatError::Cancelled => None,
            chat::ChatError::Engine(d) => {
                tracing::warn!("ai: chat failed: {}", chat::log_safe(&d));
                Some(coded("AI_ENGINE_FAILED", "The AI engine did not answer"))
            }
        };
        let gate = match chat::gate(client, &endpoint, &chat::gate_input(&history), &cancel).await {
            Ok(g) => g,
            Err(e) => {
                return match engine_failed(e) {
                    Some(err) => Err(err),
                    None => Ok(refused(Gate::Maintenance, true)),
                }
            }
        };
        if gate != Gate::Maintenance {
            return Ok(refused(gate, false));
        }
        let facts = (!sheet.text.is_empty()).then_some(sheet.text.as_str());
        let system = chat::system_prompt(request.persona, facts);
        let mut written = chat::Answer::default();
        let streamed = chat::stream_answer(
            client,
            &endpoint,
            request.persona,
            &system,
            &history,
            &cancel,
            |e| match e {
                chat::Streamed::Item(item) => {
                    written.text.push_str(&format!("{}\n", item.line()));
                    written.items.push(item.clone());
                    send_chat(&on_event, AiChatEvent::Item { item });
                }
                chat::Streamed::Partial(text) => send_chat(&on_event, AiChatEvent::Partial { text }),
            },
        )
        .await;
        let (answer, cancelled) = match streamed {
            Ok(a) => (a, false),
            Err(e) => match engine_failed(e) {
                Some(err) => return Err(err),
                None => (written, true),
            },
        };
        Ok(AiChatOutcome {
            gate,
            answer: answer.text,
            items: answer.items,
            cards: sheet.sources.clone(),
            cancelled,
        })
    }
    .await;
    rt.chats.lock().await.remove(&request.request_id);
    result
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiAssistRequest {
    /// Chosen by the window, to stop this proposal with `ai_cancel_chat`.
    pub request_id: String,
    pub mode: AssistMode,
    /// What the person wrote in the field.
    pub text: String,
    /// Language of the "[à préciser : …]" markers (the window's language).
    pub language: MarkerLanguage,
}

/// Why there is, or is not, a proposal.
#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum AssistStatus {
    Proposed,
    /// Compléter found nothing missing.
    NothingMissing,
    /// The model's text added a fact or drifted from the person's text: not shown.
    Rejected,
    OffTopic,
    ForbiddenData,
    Cancelled,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiAssistOutcome {
    pub status: AssistStatus,
    /// The text to show under the field, with Accepter / Refuser. Never written by the AI.
    pub proposal: Option<String>,
}

/// "IA" in a long text field: Corriger or Compléter what the person wrote. Only a
/// proposal comes back; the person accepts it into the field and saves as usual.
#[tauri::command]
pub async fn ai_assist(
    app: AppHandle,
    state: State<'_, AppState>,
    rt: State<'_, AiRuntime>,
    request: AiAssistRequest,
) -> AppResult<AiAssistOutcome> {
    let user = require_session!(state);
    require_permission!(state, &user, crate::rbac::permissions::IA_USE, PermissionScope::Global);
    match assist::check_input(&request.text) {
        Ok(()) => {}
        Err(assist::InputError::Empty) => {
            return Err(AppError::ValidationFailed(vec![
                "GATE_AI_ASSIST_EMPTY: Write the text first; the assistant only works on what you wrote".into(),
            ]))
        }
        Err(assist::InputError::TooLong) => {
            return Err(AppError::ValidationFailed(vec![format!(
                "GATE_AI_ASSIST_TOO_LONG:max={max}: The text is longer than {max} characters",
                max = assist::MAX_ASSIST_CHARS
            )]))
        }
    }
    launch_spec(&app)?;
    let outcome = |status: AssistStatus, proposal: Option<String>| AiAssistOutcome { status, proposal };

    let cancel = CancellationToken::new();
    rt.chats.lock().await.insert(request.request_id.clone(), cancel.clone());
    let result = async {
        // Held until the proposal is ready: a removal waits for it (and stops it) first.
        let _model = rt.model_use.read().await;
        if cancel.is_cancelled() {
            return Ok(outcome(AssistStatus::Cancelled, None));
        }
        let launch = launch_spec(&app)?;
        let endpoint = match rt.engine.ensure(&launch).await {
            Ok(endpoint) => endpoint,
            Err(_) if cancel.is_cancelled() => return Ok(outcome(AssistStatus::Cancelled, None)),
            Err(e) => return Err(engine_error(e)),
        };
        let _busy = rt.engine.busy_guard();
        let client = rt.engine.client();
        let failed = |e: chat::ChatError| match e {
            chat::ChatError::Cancelled => Ok(outcome(AssistStatus::Cancelled, None)),
            chat::ChatError::Engine(d) => {
                tracing::warn!("ai: assist failed: {}", chat::log_safe(&d));
                Err(coded("AI_ENGINE_FAILED", "The AI engine did not answer"))
            }
        };
        // Same topic check as Dalil and Marko (closed when in doubt).
        let turn = [ChatMessage {
            role: "user".into(),
            content: request.text.clone(),
        }];
        match chat::gate(client, &endpoint, &chat::gate_input(&turn), &cancel).await {
            Ok(Gate::Maintenance) => {}
            Ok(Gate::OffTopic) => return Ok(outcome(AssistStatus::OffTopic, None)),
            Ok(Gate::ForbiddenData) => return Ok(outcome(AssistStatus::ForbiddenData, None)),
            Err(e) => return failed(e),
        }
        let answer = match assist::ask(client, &endpoint, request.mode, &request.text, &cancel).await {
            Ok(a) => a,
            Err(e) => return failed(e),
        };
        Ok(match request.mode {
            AssistMode::Complete => {
                let missing = assist::missing_points(&answer);
                match assist::with_markers(&request.text, &missing, request.language) {
                    Some(text) => outcome(AssistStatus::Proposed, Some(text)),
                    None => outcome(AssistStatus::NothingMissing, None),
                }
            }
            AssistMode::Correct => match assist::check_rewrite(&request.text, &answer) {
                Some(text) if text.trim() == request.text.trim() => outcome(AssistStatus::NothingMissing, None),
                Some(text) => outcome(AssistStatus::Proposed, Some(text)),
                None => outcome(AssistStatus::Rejected, None),
            },
        })
    }
    .await;
    rt.chats.lock().await.remove(&request.request_id);
    result
}

/// The OT structurer at close-out: what the person wrote about the work order.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiStructureWoRequest {
    pub request_id: String,
    pub wo_id: i64,
    /// The title, description, narrative, cause and action as they are in the window (saved or not).
    pub text: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum StructureStatus {
    Proposed,
    /// The text says nothing the reference values can code.
    NothingFound,
    /// The plant has no published failure-coding values.
    NoCatalogue,
    Cancelled,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiStructureOutcome {
    pub status: StructureStatus,
    pub proposal: Option<CodingProposal>,
}

/// Shortest text worth coding (characters).
const MIN_STRUCTURE_CHARS: usize = 8;

/// The equipment of a work order as the model reads it: "code — name".
async fn wo_equipment_label(db: &sea_orm::DatabaseConnection, wo_id: i64) -> AppResult<String> {
    use sea_orm::{ConnectionTrait, DbBackend, Statement};
    let row = db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT COALESCE(e.asset_id_code, '') AS code, COALESCE(e.name, '') AS name
             FROM work_orders wo LEFT JOIN equipment e ON e.id = wo.equipment_id WHERE wo.id = ?",
            [wo_id.into()],
        ))
        .await?;
    let Some(row) = row else { return Ok(String::new()) };
    let code: String = row.try_get("", "code").unwrap_or_default();
    let name: String = row.try_get("", "name").unwrap_or_default();
    Ok([code, name]
        .into_iter()
        .filter(|s| !s.trim().is_empty())
        .collect::<Vec<_>>()
        .join(" — "))
}

/// Proposes the failure coding of a work order from what the person wrote. Only values of the
/// plant's reference data come back (checked here); nothing is saved: the window shows each value
/// as "Suggestion IA" in an empty field and the person saves through the existing close-out.
#[tauri::command]
pub async fn ai_structure_wo(
    app: AppHandle,
    state: State<'_, AppState>,
    rt: State<'_, AiRuntime>,
    request: AiStructureWoRequest,
) -> AppResult<AiStructureOutcome> {
    let user = require_session!(state);
    require_permission!(state, &user, crate::rbac::permissions::IA_USE, PermissionScope::Global);
    crate::wo::access::require_on_wo(
        &state.db,
        &state.permission_cache,
        user.user_id,
        crate::rbac::permissions::OT_VIEW,
        request.wo_id,
    )
    .await?;
    if request.text.trim().chars().count() < MIN_STRUCTURE_CHARS {
        return Err(AppError::ValidationFailed(vec![
            "GATE_AI_STRUCTURE_EMPTY: Describe the work first; the assistant codes only what is written".into(),
        ]));
    }
    let catalogue = structurer_db::load_catalogue(&state.db).await?;
    let text = CodingText {
        text: request.text.clone(),
        equipment: wo_equipment_label(&state.db, request.wo_id).await?,
    };
    let ask = CodingAsk {
        coding: true,
        real_failure: false,
    };
    run_structurer(&app, &rt, &request.request_id, text, &catalogue, ask).await
}

/// The structurer run shared by every caller (close-out, history queue), after its own rights
/// check: no catalogue → NoCatalogue; one answer at a time with the engine; stoppable by
/// `ai_cancel_chat` with the same request id; only catalogue codes come back.
pub(crate) async fn run_structurer(
    app: &AppHandle,
    rt: &AiRuntime,
    request_id: &str,
    text: CodingText,
    catalogue: &CodingCatalogue,
    ask: CodingAsk,
) -> AppResult<AiStructureOutcome> {
    let outcome = |status: StructureStatus, proposal: Option<CodingProposal>| AiStructureOutcome { status, proposal };
    if catalogue.values.values().all(|v| v.is_empty()) {
        return Ok(outcome(StructureStatus::NoCatalogue, None));
    }
    launch_spec(app)?;

    let cancel = CancellationToken::new();
    rt.chats.lock().await.insert(request_id.to_string(), cancel.clone());
    let result = async {
        // Held until the proposal is ready: a removal waits for it (and stops it) first.
        let _model = rt.model_use.read().await;
        if cancel.is_cancelled() {
            return Ok(outcome(StructureStatus::Cancelled, None));
        }
        let launch = launch_spec(app)?;
        let endpoint = match rt.engine.ensure(&launch).await {
            Ok(endpoint) => endpoint,
            Err(_) if cancel.is_cancelled() => return Ok(outcome(StructureStatus::Cancelled, None)),
            Err(e) => return Err(engine_error(e)),
        };
        let _busy = rt.engine.busy_guard();
        match structurer::propose(rt.engine.client(), &endpoint, &text, catalogue, ask, &cancel).await {
            Ok(p) if p.is_empty() => Ok(outcome(StructureStatus::NothingFound, None)),
            Ok(p) => Ok(outcome(StructureStatus::Proposed, Some(p))),
            Err(chat::ChatError::Cancelled) => Ok(outcome(StructureStatus::Cancelled, None)),
            Err(chat::ChatError::Engine(d)) => {
                tracing::warn!("ai: structurer failed: {}", chat::log_safe(&d));
                Err(coded("AI_ENGINE_FAILED", "The AI engine did not answer"))
            }
        }
    }
    .await;
    rt.chats.lock().await.remove(request_id);
    result
}

/// The coding fields an audit may name as suggested by the AI and kept by the person.
const CODING_FIELDS: [&str; 7] = [
    "symptom",
    "mode",
    "cause",
    "mechanism",
    "detection",
    "effect",
    "isFailure",
];

/// Records, after the person saved the close-out, which saved values were AI suggestions they kept
/// ("suggéré par IA, validé par <personne>"). The values themselves are in the save's own audit.
#[tauri::command]
pub async fn ai_note_accepted_coding(wo_id: i64, fields: Vec<String>, state: State<'_, AppState>) -> AppResult<()> {
    let user = require_session!(state);
    require_permission!(state, &user, crate::rbac::permissions::IA_USE, PermissionScope::Global);
    crate::wo::access::require_on_wo(
        &state.db,
        &state.permission_cache,
        user.user_id,
        crate::rbac::permissions::OT_EDIT,
        wo_id,
    )
    .await?;
    // Only a work order at close-out, and only fields that hold a saved value: the event never
    // says "AI, confirmed" for a field that is empty.
    use sea_orm::{ConnectionTrait, DbBackend, Statement};
    let row = state
        .db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            format!(
                "SELECT wos.code AS status_code, fd.symptom_id, fd.failure_mode_id, fd.failure_cause_id, \
                        fd.failure_mechanism_id, fd.detection_method_id, fd.failure_effect_id \
                 FROM work_orders wo \
                 JOIN work_order_statuses wos ON wos.id = wo.status_id \
                 LEFT JOIN work_order_failure_details fd ON fd.id = {} \
                 WHERE wo.id = ?",
                crate::wo::closeout::failure_detail_of_wo_sql("wo.id")
            ),
            [wo_id.into()],
        ))
        .await?;
    let Some(row) = row else { return Ok(()) };
    let status: String = row.try_get("", "status_code").unwrap_or_default();
    if !matches!(status.as_str(), "in_progress" | "on_hold" | "completed") {
        return Ok(());
    }
    let saved = |f: &str| {
        let column = match f {
            "symptom" => "symptom_id",
            "mode" => "failure_mode_id",
            "cause" => "failure_cause_id",
            "mechanism" => "failure_mechanism_id",
            "detection" => "detection_method_id",
            "effect" => "failure_effect_id",
            _ => return false,
        };
        row.try_get::<Option<i64>>("", column).ok().flatten().is_some()
    };
    let kept: Vec<&str> = CODING_FIELDS
        .into_iter()
        .filter(|f| fields.iter().any(|g| g == f) && saved(f))
        .collect();
    if kept.is_empty() {
        return Ok(());
    }
    write_audit_event(
        &state.db,
        AuditEventInput {
            action_code: "ai.coding_accepted".to_string(),
            target_type: Some("work_order".to_string()),
            target_id: Some(wo_id.to_string()),
            actor_id: Some(i64::from(user.user_id)),
            auth_context: "session".to_string(),
            result: "success".to_string(),
            before_hash: None,
            after_hash: None,
            retention_class: "standard".to_string(),
            // One flag per kept field ("aiMode": true…), each with its own label in the activity log.
            details_json: Some(serde_json::Value::Object(
                kept.iter()
                    .map(|f| {
                        (
                            format!("ai{}{}", f[..1].to_uppercase(), &f[1..]),
                            serde_json::Value::Bool(true),
                        )
                    })
                    .collect(),
            )),
        },
    )
    .await
    .map(|_| ())
}

/// Stops an answer being written.
#[tauri::command]
pub async fn ai_cancel_chat(request_id: String, state: State<'_, AppState>, rt: State<'_, AiRuntime>) -> AppResult<()> {
    let user = require_session!(state);
    require_permission!(state, &user, crate::rbac::permissions::IA_USE, PermissionScope::Global);
    if let Some(token) = rt.chats.lock().await.get(&request_id) {
        token.cancel();
    }
    Ok(())
}
