//! Local AI assistants Dalil and Marko (ADR-006): an optional feature. With no model installed,
//! nothing in the app changes.
//!
//! - [`catalog`]: the models the app can install, pinned by SHA-256.
//! - [`store`]: files and device-local settings under `<app data>/ai`.
//! - [`download`]: verified download (resumable) and import from a file.
//! - [`engine`]: the bundled llama.cpp server as a child process.
//! - [`chat`]: prompts, topic check, streamed answers.
//! - [`context`]: the fact sheet, read with the person's own rights.

pub mod assist;
pub mod catalog;
pub mod chat;
pub mod context;
pub mod download;
pub mod engine;
pub mod store;
pub mod structurer;
pub mod structurer_db;

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;

use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::{Mutex, RwLock};
use tokio_util::sync::CancellationToken;

use engine::{Engine, EngineState};

/// Event emitted to the window when the engine changes state (rail light).
pub const STATUS_EVENT: &str = "ai://engine-state";

/// Managed by Tauri next to `AppState` (`app.manage`).
pub struct AiRuntime {
    pub engine: Arc<Engine>,
    /// The download or import in progress, if any (one at a time).
    pub transfer: Mutex<Option<CancellationToken>>,
    /// Answers being generated, by request id (to stop one).
    pub chats: Mutex<HashMap<String, CancellationToken>>,
    /// Read while a chat or a warm-up uses the engine; written while the model is removed,
    /// replaced or switched off, so no chat restarts the engine between the stop and the change.
    pub model_use: RwLock<()>,
    /// The transfer slot is held by a removal, not a download (the window shows no download).
    pub removing: std::sync::atomic::AtomicBool,
}

impl AiRuntime {
    pub fn new(app: &AppHandle) -> Self {
        let engine = Arc::new(Engine::new());
        let handle = app.clone();
        engine.set_listener(move |state: EngineState| {
            let _ = handle.emit(STATUS_EVENT, state);
        });
        Self {
            engine,
            transfer: Mutex::new(None),
            chats: Mutex::new(HashMap::new()),
            model_use: RwLock::new(()),
            removing: std::sync::atomic::AtomicBool::new(false),
        }
    }
}

/// `<app data>/ai`.
pub fn paths(app: &AppHandle) -> std::io::Result<store::AiPaths> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| std::io::Error::other(e.to_string()))?;
    Ok(store::AiPaths::new(&dir))
}

/// The bundled server (`<resources>/ai-engine/maintafox-ai-engine[.exe]`: the llama.cpp server,
/// renamed by `pnpm fetch:llama` so Task Manager and the install folder show our own name).
pub fn server_path(app: &AppHandle) -> Option<PathBuf> {
    let name = if cfg!(windows) {
        "maintafox-ai-engine.exe"
    } else {
        "maintafox-ai-engine"
    };
    let dir = app.path().resource_dir().ok()?;
    let p = dir.join("ai-engine").join(name);
    p.is_file().then_some(p)
}
