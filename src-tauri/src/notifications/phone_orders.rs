//! The phone's own notification of a new work order given to the signed-in person.
//!
//! The engine raises it after a synchronisation: in the background the web page's timers stop, the
//! engine does not. The page draws the "New" marks and the number on the tab; it raises none.
//!
//! - only the signed-in person, only the orders of "my work orders" (same list, same site scope);
//! - nothing before this phone's first complete download; the first look records what is there;
//! - one notification per order, remembered on this phone only (`system_config`);
//! - nothing while the app is on screen, signed out or locked, or when the phone refuses
//!   notifications; those orders are not announced later;
//! - the title and the order codes only, in the words the page handed over (its language).

use std::collections::HashSet;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use sea_orm::{ConnectionTrait, DbBackend, Statement};
use serde::Deserialize;
use tauri::Manager;
use tokio::sync::watch;

use crate::errors::AppResult;
use crate::rbac::permissions::OT_VIEW;
use crate::require_session;
use crate::state::AppState;
use crate::sync::transport::SyncWorkerStatus;
use crate::wo::queries::{self, WoListFilter};

/// Orders remembered per person: far more than one technician's list, and bounded.
const KEPT: usize = 2000;
/// A phone that does not answer must not hold the next look.
const PHONE_DEADLINE: Duration = Duration::from_secs(10);
const TOLD_KEY_PREFIX: &str = "phone_order_notices:";

/// The words of the phone's language (FR, EN, AR), handed over by the page.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NoticeTexts {
    pub title_one: String,
    pub title_many: String,
    /// Between two codes; with three or more, between the first ones and before the last one.
    pub pair: String,
    pub middle: String,
    pub end: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Notice {
    pub title: String,
    pub body: String,
}

/// The phone's notification centre.
pub trait PhoneNotifier: Send + Sync + 'static {
    /// Whether the person allowed notifications.
    fn permitted(&self) -> bool;
    fn show(&self, notice: &Notice);
}

/// What the engine knows for the notices. Nothing of it is stored.
pub struct PhoneOrderNotices {
    on_screen: AtomicBool,
    texts: Mutex<Option<NoticeTexts>>,
    /// One look at a time, so an order is never announced twice.
    turn: tokio::sync::Mutex<()>,
}

impl Default for PhoneOrderNotices {
    fn default() -> Self {
        Self {
            on_screen: AtomicBool::new(true),
            texts: Mutex::new(None),
            turn: tokio::sync::Mutex::new(()),
        }
    }
}

impl PhoneOrderNotices {
    /// The app came to the screen or left it (the activity's resume and pause).
    #[cfg_attr(not(any(mobile, test)), allow(dead_code))]
    pub fn set_on_screen(&self, on_screen: bool) {
        self.on_screen.store(on_screen, Ordering::SeqCst);
    }

    pub fn set_texts(&self, texts: NoticeTexts) {
        *self.texts.lock().unwrap_or_else(PoisonError::into_inner) = Some(texts);
    }

    fn texts(&self) -> Option<NoticeTexts> {
        self.texts.lock().unwrap_or_else(PoisonError::into_inner).clone()
    }
}

struct SystemNotifications(tauri::AppHandle);

impl PhoneNotifier for SystemNotifications {
    fn permitted(&self) -> bool {
        use tauri_plugin_notification::NotificationExt;
        matches!(
            self.0.notification().permission_state(),
            Ok(tauri::plugin::PermissionState::Granted)
        )
    }

    fn show(&self, notice: &Notice) {
        use tauri_plugin_notification::NotificationExt;
        // `large_body` keeps the text when the person expands the notification.
        if let Err(e) = self
            .0
            .notification()
            .builder()
            .title(&notice.title)
            .body(&notice.body)
            .large_body(&notice.body)
            .show()
        {
            tracing::warn!(error = %e, "phone order notice not shown");
        }
    }
}

/// Looks after every synchronisation step, for as long as the app runs.
pub fn start(app: tauri::AppHandle, mut status: watch::Receiver<SyncWorkerStatus>) {
    tauri::async_runtime::spawn(async move {
        while status.changed().await.is_ok() {
            status.borrow_and_update();
            run(&app).await;
        }
    });
}

/// One look, with the phone's own notification centre.
pub async fn run(app: &tauri::AppHandle) {
    let (Some(state), Some(notices)) = (app.try_state::<AppState>(), app.try_state::<PhoneOrderNotices>()) else {
        return;
    };
    let phone = Arc::new(SystemNotifications(app.clone()));
    if let Err(e) = check(&state, &notices, phone).await {
        // Signed out, locked, no right to read work orders: nothing to announce.
        tracing::debug!(error = %e, "phone order notice: nothing raised");
    }
}

/// Raises the notification of the orders that arrived for the signed-in person, if any.
pub(crate) async fn check(
    state: &AppState,
    notices: &PhoneOrderNotices,
    phone: Arc<dyn PhoneNotifier>,
) -> AppResult<()> {
    let _turn = notices.turn.lock().await;
    let Some(texts) = notices.texts() else {
        return Ok(());
    };
    let user = require_session!(state);
    if !crate::sync::plant_join::complete_pull_done(&state.db).await? {
        return Ok(());
    }
    // The list "my work orders" shows, with the same right and site scope.
    let scope = crate::wo::access::require_anywhere(&state.db, &state.permission_cache, user.user_id, OT_VIEW).await?;
    let mine = WoListFilter {
        primary_responsible_id: Some(i64::from(user.user_id)),
        not_closed_only: Some(true),
        limit: 200,
        ..WoListFilter::default()
    };
    let page = queries::list_work_orders_in_scope(&state.db, mine, &scope).await?;
    let codes = page.items.into_iter().map(|wo| wo.code).collect();
    let arrived = record_told(&state.db, &user.username, codes).await?;
    if arrived.is_empty() || notices.on_screen.load(Ordering::SeqCst) {
        return Ok(());
    }
    let notice = compose(&texts, &arrived);
    let shown = tokio::task::spawn_blocking(move || {
        if phone.permitted() {
            phone.show(&notice);
        }
    });
    match tokio::time::timeout(PHONE_DEADLINE, shown).await {
        Ok(Ok(())) => {}
        Ok(Err(e)) => tracing::warn!(error = %e, "phone order notice failed"),
        Err(_) => tracing::warn!("phone order notice: the phone did not answer"),
    }
    Ok(())
}

/// Records the orders of this person as told; returns those that were not yet. The first look of a
/// person on this phone records what is there and returns none.
async fn record_told(db: &impl ConnectionTrait, username: &str, codes: Vec<String>) -> AppResult<Vec<String>> {
    let key = format!("{TOLD_KEY_PREFIX}{username}");
    let stored = db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT value FROM system_config WHERE key = ?",
            [key.clone().into()],
        ))
        .await?
        .map(|r| r.try_get::<String>("", "value"))
        .transpose()?
        .and_then(|json| serde_json::from_str::<Vec<String>>(&json).ok());
    let (mut told, arrived) = match stored {
        None => (codes, Vec::new()),
        Some(mut told) => {
            let known: HashSet<&str> = told.iter().map(String::as_str).collect();
            let arrived: Vec<String> = codes.into_iter().filter(|c| !known.contains(c.as_str())).collect();
            if arrived.is_empty() {
                return Ok(arrived);
            }
            told.extend(arrived.iter().cloned());
            (told, arrived)
        }
    };
    if told.len() > KEPT {
        told.drain(..told.len() - KEPT);
    }
    let value = serde_json::Value::from(told).to_string();
    db.execute(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        "INSERT INTO system_config (key, value, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
        [key.into(), value.into(), crate::clock::now().to_rfc3339().into()],
    ))
    .await?;
    Ok(arrived)
}

/// The title and the order codes, nothing else. Each code keeps its own reading direction.
fn compose(texts: &NoticeTexts, codes: &[String]) -> Notice {
    let title = if codes.len() == 1 {
        &texts.title_one
    } else {
        &texts.title_many
    };
    let body: Vec<String> = codes.iter().map(|c| format!("\u{2068}{c}\u{2069}")).collect();
    let body = match body.split_last() {
        Some((last, [first])) => format!("{first}{}{last}", texts.pair),
        Some((last, firsts)) if !firsts.is_empty() => format!("{}{}{last}", firsts.join(&texts.middle), texts.end),
        _ => body.concat(),
    };
    Notice {
        title: title.clone(),
        body,
    }
}

#[cfg(test)]
#[path = "phone_orders_tests.rs"]
mod tests;
