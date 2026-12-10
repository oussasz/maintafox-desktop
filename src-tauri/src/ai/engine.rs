//! The llama.cpp server as a child process (ADR-006).
//!
//! - Started on first use, with the installed model; stopped after [`IDLE_STOP`] without use, when
//!   the app closes and when the model is removed.
//! - Listens on 127.0.0.1 only, on a free port, with an API key drawn at random each start.
//! - Runs on 4 cores at most; on Windows below normal priority and without a console window.
//! - Refuses to start when free memory is below the model's need.
//! - Its pid is written to `ai/engine.pid`, so a server left behind by a crash is stopped at the
//!   next start.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use serde::Serialize;
use tokio::process::{Child, Command};
use tokio::sync::Mutex;
use tokio_util::sync::CancellationToken;

use super::catalog::ModelSpec;

pub const IDLE_STOP: Duration = Duration::from_secs(10 * 60);
const START_TIMEOUT: Duration = Duration::from_secs(180);
const MAX_THREADS: usize = 4;
/// How long a stop waits for the engine to exit (Windows keeps the model file open until then).
const STOP_WAIT: Duration = Duration::from_secs(5);
/// Linux shortens process names to 15 characters ("maintafox-ai-en"); Windows shows the file name.
const ENGINE_NAME_PREFIX: &str = "maintafox-ai-en";

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum EngineState {
    Off,
    Starting,
    Ready,
    Busy,
}

/// Where and how to reach a running server.
#[derive(Debug, Clone)]
pub struct Endpoint {
    pub base_url: String,
    pub api_key: String,
}

#[derive(Debug, PartialEq)]
pub enum EngineError {
    /// `llama-server` is not in this installation (build without `pnpm fetch:llama`).
    Missing,
    /// Not enough free memory: (available GB, needed GB).
    LowMemory(f64, f64),
    /// The process exited or never answered; the detail is the end of its log.
    Failed(String),
    /// The start was called off: the model is being removed, replaced or switched off.
    Stopped,
}

impl EngineError {
    pub fn code(&self) -> &'static str {
        match self {
            EngineError::Missing => "AI_ENGINE_MISSING",
            EngineError::LowMemory(..) => "AI_LOW_MEMORY",
            EngineError::Failed(_) => "AI_ENGINE_FAILED",
            EngineError::Stopped => "AI_ENGINE_STOPPED",
        }
    }
}

/// What the engine needs to start.
#[derive(Debug, Clone)]
pub struct LaunchSpec {
    pub server: PathBuf,
    pub model: PathBuf,
    pub model_id: &'static str,
    pub context_tokens: u32,
    pub need_free_ram_gb: f64,
    pub log_file: PathBuf,
    pub pid_file: PathBuf,
}

impl LaunchSpec {
    pub fn new(server: PathBuf, model: PathBuf, spec: &ModelSpec, log_file: PathBuf, pid_file: PathBuf) -> Self {
        Self {
            server,
            model,
            model_id: spec.id,
            context_tokens: spec.context_tokens,
            need_free_ram_gb: spec.need_free_ram_gb,
            log_file,
            pid_file,
        }
    }
}

struct Running {
    child: Child,
    endpoint: Endpoint,
    model_id: &'static str,
    pid_file: PathBuf,
}

type StateListener = Arc<dyn Fn(EngineState) + Send + Sync>;

/// One engine per app. Cheap to share: clone the `Arc`.
pub struct Engine {
    running: Mutex<Option<Running>>,
    busy: AtomicUsize,
    starting: AtomicBool,
    last_used: std::sync::Mutex<Instant>,
    watcher_started: AtomicBool,
    listener: std::sync::Mutex<Option<StateListener>>,
    client: reqwest::Client,
    /// Cancelled by [`Engine::abort_start`]: a start in progress gives up at once.
    abort: std::sync::Mutex<CancellationToken>,
}

impl Default for Engine {
    fn default() -> Self {
        Self::new()
    }
}

impl Engine {
    pub fn new() -> Self {
        Self {
            running: Mutex::new(None),
            busy: AtomicUsize::new(0),
            starting: AtomicBool::new(false),
            last_used: std::sync::Mutex::new(Instant::now()),
            watcher_started: AtomicBool::new(false),
            listener: std::sync::Mutex::new(None),
            client: local_client(),
            abort: std::sync::Mutex::new(CancellationToken::new()),
        }
    }

    /// Calls off a start in progress (and any start already waiting for it), so that a removal
    /// does not wait for the model to finish loading. Later starts are not affected.
    pub fn abort_start(&self) {
        if let Ok(mut token) = self.abort.lock() {
            token.cancel();
            *token = CancellationToken::new();
        }
    }

    fn abort_token(&self) -> CancellationToken {
        self.abort.lock().map(|t| t.clone()).unwrap_or_default()
    }

    /// Called on every state change (the app emits it to the window for the rail light).
    pub fn set_listener(&self, f: impl Fn(EngineState) + Send + Sync + 'static) {
        if let Ok(mut l) = self.listener.lock() {
            *l = Some(Arc::new(f));
        }
    }

    fn notify(&self) {
        let state = self.state_now();
        let listener = self.listener.lock().ok().and_then(|l| l.clone());
        if let Some(f) = listener {
            f(state);
        }
    }

    /// State without waiting on the process lock (for status polls).
    pub fn state_now(&self) -> EngineState {
        if self.starting.load(Ordering::SeqCst) {
            EngineState::Starting
        } else if self.busy.load(Ordering::SeqCst) > 0 {
            EngineState::Busy
        } else {
            match self.running.try_lock() {
                Ok(run) if run.is_some() => EngineState::Ready,
                Ok(_) => EngineState::Off,
                // Held for a moment by a check or a stop: the server is there.
                Err(_) => EngineState::Ready,
            }
        }
    }

    /// The HTTP client for the local server (no proxy: the server is on 127.0.0.1).
    pub fn client(&self) -> &reqwest::Client {
        &self.client
    }

    /// Marks the engine busy until the guard is dropped; the idle clock restarts when it is.
    pub fn busy_guard(self: &Arc<Self>) -> BusyGuard {
        self.busy.fetch_add(1, Ordering::SeqCst);
        self.touch();
        self.notify();
        BusyGuard { engine: self.clone() }
    }

    fn touch(&self) {
        if let Ok(mut t) = self.last_used.lock() {
            *t = Instant::now();
        }
    }

    /// Returns a running server for `launch.model_id`, starting it (or restarting it on another
    /// model) when needed.
    pub async fn ensure(self: &Arc<Self>, launch: &LaunchSpec) -> Result<Endpoint, EngineError> {
        // Taken before waiting for the lock: an abort meanwhile also stops this start.
        let abort = self.abort_token();
        let mut guard = self.running.lock().await;
        if let Some(run) = guard.as_mut() {
            let alive = matches!(run.child.try_wait(), Ok(None));
            if alive && run.model_id == launch.model_id {
                self.touch();
                return Ok(run.endpoint.clone());
            }
            stop_running(guard.take()).await;
        }
        self.starting.store(true, Ordering::SeqCst);
        self.notify();
        let started = start(launch, &self.client, &abort).await;
        self.starting.store(false, Ordering::SeqCst);
        let result = match started {
            Ok(run) => {
                let endpoint = run.endpoint.clone();
                *guard = Some(run);
                self.touch();
                self.spawn_idle_watcher();
                Ok(endpoint)
            }
            Err(e) => Err(e),
        };
        drop(guard);
        self.notify();
        result
    }

    /// Stops the server if it runs (model removed, AI switched off, app closing).
    /// Stops the engine and waits until it has exited, so its model file can be removed.
    pub async fn stop(&self) {
        let mut guard = self.running.lock().await;
        stop_running(guard.take()).await;
        drop(guard);
        self.notify();
    }

    /// Synchronous stop for the window-destroyed hook.
    pub fn stop_blocking(&self) {
        if let Ok(mut guard) = self.running.try_lock() {
            if let Some(mut run) = guard.take() {
                let _ = run.child.start_kill();
                let deadline = Instant::now() + Duration::from_secs(2);
                while Instant::now() < deadline && matches!(run.child.try_wait(), Ok(None)) {
                    std::thread::sleep(Duration::from_millis(50));
                }
                let _ = std::fs::remove_file(&run.pid_file);
            }
        }
    }

    fn spawn_idle_watcher(self: &Arc<Self>) {
        if self.watcher_started.swap(true, Ordering::SeqCst) {
            return;
        }
        let engine = Arc::downgrade(self);
        tokio::spawn(async move {
            loop {
                tokio::time::sleep(Duration::from_secs(30)).await;
                let Some(engine) = engine.upgrade() else { return };
                let idle = engine
                    .last_used
                    .lock()
                    .map(|t| t.elapsed() >= IDLE_STOP)
                    .unwrap_or(false);
                if idle && engine.busy.load(Ordering::SeqCst) == 0 {
                    let mut guard = engine.running.lock().await;
                    if guard.is_some() && engine.busy.load(Ordering::SeqCst) == 0 {
                        tracing::info!("ai: engine idle for {} min, stopping it", IDLE_STOP.as_secs() / 60);
                        stop_running(guard.take()).await;
                        drop(guard);
                        engine.notify();
                    }
                }
            }
        });
    }
}

pub struct BusyGuard {
    engine: Arc<Engine>,
}

impl Drop for BusyGuard {
    fn drop(&mut self) {
        self.engine.busy.fetch_sub(1, Ordering::SeqCst);
        self.engine.touch();
        self.engine.notify();
    }
}

fn local_client() -> reqwest::Client {
    super::download::install_tls_provider();
    reqwest::Client::builder()
        .no_proxy()
        .connect_timeout(Duration::from_secs(5))
        .build()
        .unwrap_or_default()
}

async fn stop_running(run: Option<Running>) {
    if let Some(mut run) = run {
        if let Err(e) = run.child.start_kill() {
            tracing::warn!("ai: could not stop the engine: {e}");
        }
        if tokio::time::timeout(STOP_WAIT, run.child.wait()).await.is_err() {
            tracing::warn!("ai: the engine did not exit within {} s", STOP_WAIT.as_secs());
        }
        let _ = std::fs::remove_file(&run.pid_file);
    }
}

/// Free memory in GB.
pub fn available_ram_gb() -> f64 {
    let mut sys = sysinfo::System::new();
    sys.refresh_memory();
    sys.available_memory() as f64 / 1_073_741_824.0
}

/// Total memory in GB.
pub fn total_ram_gb() -> f64 {
    let mut sys = sysinfo::System::new();
    sys.refresh_memory();
    sys.total_memory() as f64 / 1_073_741_824.0
}

/// Cores given to the engine: at most 4, and one core always left to the app.
pub fn thread_count() -> usize {
    let cores = sysinfo::System::new().physical_core_count().unwrap_or(2).max(1);
    cores.saturating_sub(1).clamp(1, MAX_THREADS)
}

/// Stops a server recorded by a previous run that did not exit cleanly (only if that pid is still
/// our engine process).
fn stop_stale(pid_file: &Path) {
    let Ok(text) = std::fs::read_to_string(pid_file) else {
        return;
    };
    let _ = std::fs::remove_file(pid_file);
    let Ok(pid) = text.trim().parse::<u32>() else { return };
    let mut sys = sysinfo::System::new();
    sys.refresh_processes();
    if let Some(p) = sys.process(sysinfo::Pid::from_u32(pid)) {
        if p.name().to_ascii_lowercase().starts_with(ENGINE_NAME_PREFIX) {
            tracing::info!("ai: stopping an engine left by a previous run (pid {pid})");
            p.kill();
        }
    }
}

fn free_port() -> std::io::Result<u16> {
    let socket = std::net::TcpListener::bind("127.0.0.1:0")?;
    Ok(socket.local_addr()?.port())
}

fn random_key() -> String {
    use rand::RngCore;
    let mut bytes = [0u8; 32];
    rand::rngs::OsRng.fill_bytes(&mut bytes);
    hex::encode(bytes)
}

fn log_tail(path: &Path) -> String {
    let text = std::fs::read_to_string(path).unwrap_or_default();
    let lines: Vec<&str> = text.lines().rev().take(8).collect();
    lines.into_iter().rev().collect::<Vec<_>>().join("\n")
}

/// The command line of the server (kept separate so a test can check it).
/// The engine's command line. The API key is not on it (any local account can read a command
/// line): it goes through the `LLAMA_API_KEY` environment variable of the child only.
pub fn server_args(launch: &LaunchSpec, port: u16, threads: usize) -> Vec<String> {
    vec![
        "-m".into(),
        launch.model.to_string_lossy().into_owned(),
        "--host".into(),
        "127.0.0.1".into(),
        "--port".into(),
        port.to_string(),
        "-t".into(),
        threads.to_string(),
        "-c".into(),
        launch.context_tokens.to_string(),
        "-np".into(),
        "1".into(),
        "--no-webui".into(),
        "--no-slots".into(),
        "--reasoning-budget".into(),
        "0".into(),
        "--chat-template-kwargs".into(),
        r#"{"enable_thinking": false}"#.into(),
        "--cache-reuse".into(),
        "256".into(),
    ]
}

async fn start(
    launch: &LaunchSpec,
    client: &reqwest::Client,
    abort: &CancellationToken,
) -> Result<Running, EngineError> {
    if abort.is_cancelled() {
        return Err(EngineError::Stopped);
    }
    if !launch.server.is_file() {
        return Err(EngineError::Missing);
    }
    stop_stale(&launch.pid_file);
    let free = available_ram_gb();
    if free < launch.need_free_ram_gb {
        return Err(EngineError::LowMemory(free, launch.need_free_ram_gb));
    }
    let port = free_port().map_err(|e| EngineError::Failed(e.to_string()))?;
    let api_key = random_key();
    if let Some(dir) = launch.log_file.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    let log = std::fs::File::create(&launch.log_file).map_err(|e| EngineError::Failed(e.to_string()))?;
    let log_err = log.try_clone().map_err(|e| EngineError::Failed(e.to_string()))?;

    let mut cmd = Command::new(&launch.server);
    cmd.args(server_args(launch, port, thread_count()))
        .env("LLAMA_API_KEY", &api_key)
        .current_dir(launch.server.parent().unwrap_or(Path::new(".")))
        .stdin(std::process::Stdio::null())
        .stdout(log)
        .stderr(log_err)
        .kill_on_drop(true);
    #[cfg(windows)]
    {
        // CREATE_NO_WINDOW | BELOW_NORMAL_PRIORITY_CLASS
        cmd.creation_flags(0x0800_0000 | 0x0000_4000);
    }
    let mut child = cmd.spawn().map_err(|e| EngineError::Failed(e.to_string()))?;
    if let Some(pid) = child.id() {
        let _ = std::fs::write(&launch.pid_file, pid.to_string());
    }

    let base_url = format!("http://127.0.0.1:{port}");
    let deadline = Instant::now() + START_TIMEOUT;
    loop {
        if let Ok(Some(status)) = child.try_wait() {
            let _ = std::fs::remove_file(&launch.pid_file);
            return Err(EngineError::Failed(format!(
                "exited ({status}): {}",
                log_tail(&launch.log_file)
            )));
        }
        let request = client
            .get(format!("{base_url}/health"))
            .bearer_auth(&api_key)
            .timeout(Duration::from_secs(2))
            .send();
        let health = tokio::select! {
            r = request => r,
            _ = abort.cancelled() => return Err(called_off(child, &launch.pid_file).await),
        };
        if let Ok(resp) = health {
            if resp.status().is_success() {
                tracing::info!("ai: engine ready on {base_url} with {}", launch.model_id);
                return Ok(Running {
                    child,
                    endpoint: Endpoint { base_url, api_key },
                    model_id: launch.model_id,
                    pid_file: launch.pid_file.clone(),
                });
            }
        }
        if Instant::now() > deadline {
            let _ = child.start_kill();
            let _ = std::fs::remove_file(&launch.pid_file);
            return Err(EngineError::Failed(format!(
                "no answer after {} s",
                START_TIMEOUT.as_secs()
            )));
        }
        tokio::select! {
            _ = tokio::time::sleep(Duration::from_millis(500)) => {}
            _ = abort.cancelled() => return Err(called_off(child, &launch.pid_file).await),
        }
    }
}

/// A start called off: the process is killed and waited for, so the model file is free to be
/// removed.
async fn called_off(mut child: Child, pid_file: &Path) -> EngineError {
    let _ = child.kill().await;
    let _ = std::fs::remove_file(pid_file);
    EngineError::Stopped
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ai::catalog::LIGHT;

    fn launch(server: &str) -> LaunchSpec {
        LaunchSpec::new(
            PathBuf::from(server),
            PathBuf::from("/models/m.gguf"),
            &LIGHT,
            PathBuf::from("/tmp/e.log"),
            PathBuf::from("/tmp/e.pid"),
        )
    }

    #[test]
    fn server_listens_on_loopback_and_hides_the_key() {
        let args = server_args(&launch("/x/maintafox-ai-engine"), 40123, 3);
        let joined = args.join(" ");
        assert!(joined.contains("--host 127.0.0.1"));
        assert!(joined.contains("--port 40123"));
        assert!(!joined.contains("--api-key"), "the key never goes on the command line");
        assert!(joined.contains("--no-slots"));
        assert!(joined.contains("-t 3"));
        assert!(joined.contains("--no-webui"));
        assert!(!joined.contains("0.0.0.0"));
    }

    #[test]
    fn threads_leave_a_core_and_cap_at_four() {
        let t = thread_count();
        assert!((1..=MAX_THREADS).contains(&t));
    }

    #[test]
    fn keys_are_random_and_long() {
        let (a, b) = (random_key(), random_key());
        assert_eq!(a.len(), 64);
        assert_ne!(a, b);
    }

    #[tokio::test]
    async fn missing_server_is_reported() {
        let engine = Arc::new(Engine::new());
        let err = engine
            .ensure(&launch("/nowhere/maintafox-ai-engine"))
            .await
            .unwrap_err();
        assert_eq!(err, EngineError::Missing);
        assert_eq!(engine.state_now(), EngineState::Off);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_start_in_progress_can_be_called_off() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        // A server that never answers /health: the start would wait for its full timeout.
        let server = dir.path().join("maintafox-ai-engine");
        std::fs::write(&server, "#!/bin/sh\nexec sleep 60\n").unwrap();
        std::fs::set_permissions(&server, std::fs::Permissions::from_mode(0o755)).unwrap();
        let mut spec = launch(server.to_str().unwrap());
        spec.need_free_ram_gb = 0.0;
        spec.log_file = dir.path().join("e.log");
        spec.pid_file = dir.path().join("e.pid");

        let engine = Arc::new(Engine::new());
        let starting = {
            let (engine, spec) = (engine.clone(), spec.clone());
            tokio::spawn(async move { engine.ensure(&spec).await })
        };
        tokio::time::sleep(Duration::from_millis(300)).await;
        engine.abort_start();
        let result = tokio::time::timeout(Duration::from_secs(5), starting)
            .await
            .expect("the start gives up at once")
            .unwrap();
        assert_eq!(result.unwrap_err(), EngineError::Stopped);
        assert_eq!(engine.state_now(), EngineState::Off);
        assert!(!spec.pid_file.exists());
        // Later starts are not called off.
        let err = engine
            .ensure(&launch("/nowhere/maintafox-ai-engine"))
            .await
            .unwrap_err();
        assert_eq!(err, EngineError::Missing);
    }

    #[test]
    fn stale_pid_file_of_another_program_is_left_alone() {
        let dir = tempfile::tempdir().unwrap();
        let pid_file = dir.path().join("engine.pid");
        std::fs::write(&pid_file, std::process::id().to_string()).unwrap();
        stop_stale(&pid_file); // our own test process: not the engine, must survive
        assert!(!pid_file.exists());
    }
}
