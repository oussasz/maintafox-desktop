//! Authentication IPC commands.
//!
//! Security rules:
//!   - `login()` never returns a useful error on bad credentials — always generic.
//!   - `login()` never reveals whether a username exists or not.
//!   - All auth errors are logged at WARN level with the username (not password).
//!   - The session token is not returned in any IPC response.

use sea_orm::ConnectionTrait;
use serde::{Deserialize, Serialize};
use tauri::State;
use tracing::warn;

use crate::auth::{lockout, password, password_policy, pin, session_manager, signing_keys};
use crate::errors::{AppError, AppResult};
use crate::require_session;
use crate::state::AppState;
use crate::sync::signing::LastWork;
use crate::sync::transport::reach::{ask_server, ServerReach, REACH_TIMEOUTS};
use crate::sync::transport::worker::SyncAccessProvider;
use crate::sync::transport::{self, SyncCommand};

fn tenant_mismatch_recovery_message(activated_tenant: &str) -> String {
    format!(
        "Ce compte n'est pas autorisé pour le tenant activé ({activated_tenant}). \
        Connectez-vous avec un compte autorisé pour ce tenant ou réactivez l'appareil avec la clé correcte."
    )
}

/// Input for the login command. Received from the React login form.
#[derive(Debug, Deserialize)]
pub struct LoginRequest {
    pub username: String,
    pub password: String,
}

/// Response returned on successful login.
#[derive(Debug, Serialize)]
pub struct LoginResponse {
    pub session_info: session_manager::SessionInfo,
}

/// Attempt to authenticate with a local username and password.
///
/// Returns an opaque error on any failure — does not reveal whether the
/// username exists, whether the password was wrong, or whether the account
/// is locked. Details are logged at WARN level on the Rust side only.
///
/// Refused while an update is being installed (`AUTH_UPDATE_IN_PROGRESS`, AU-109).
#[tauri::command]
pub async fn login(payload: LoginRequest, state: State<'_, AppState>) -> AppResult<LoginResponse> {
    login_impl(state.inner(), payload, crate::updater::update_write_barrier()).await
}

/// [`login`], checking the update barrier `barrier` (the process-wide one in the app).
pub(crate) async fn login_impl(
    state: &AppState,
    payload: LoginRequest,
    barrier: &std::sync::atomic::AtomicBool,
) -> AppResult<LoginResponse> {
    login_on_network(state, payload, barrier, crate::auth::device::is_network_available).await
}

/// [`login_impl`], asking `network_available` whether this device has a network.
async fn login_on_network(
    state: &AppState,
    payload: LoginRequest,
    barrier: &std::sync::atomic::AtomicBool,
    network_available: fn() -> bool,
) -> AppResult<LoginResponse> {
    // From the pre-update backup until the restart nobody signs in (AU-109): a session opened now
    // would write after the backup. Checked first: no lockout count, audit row or session.
    crate::updater::refuse_sign_in_while_installing_on(barrier)?;
    let username = payload.username.trim().to_string();

    if username.is_empty() || payload.password.is_empty() {
        return Err(lockout::LockoutPolicy::load(&state.db)
            .await
            .invalid_credentials_error());
    }

    // Look up user (a built-in "admin" superseded by another administrator is retired first)
    let user_record = crate::auth::builtin_admin::find_sign_in_account(&state.db, &username).await?;
    let (user_id, db_username, display_name, is_admin, force_pw_change, pw_hash) = match user_record {
        None => {
            // User not found — run a dummy hash to consume constant time
            let _ = password::hash_password("timing_sink_unused");
            warn!(username = %username, "login::user_not_found");
            crate::audit::emit(
                &state.db,
                crate::audit::AuditEvent {
                    event_type: crate::audit::event_type::LOGIN_FAILURE,
                    summary: "Failed login attempt — user not found",
                    detail_json: Some(r#"{"username_provided":true}"#.to_string()),
                    ..Default::default()
                },
            )
            .await;
            return Err(lockout::LockoutPolicy::load(&state.db)
                .await
                .invalid_credentials_error());
        }
        Some(r) => r,
    };

    // ── Account lockout check (OWASP brute-force protection) ─────────────
    lockout::check_lockout(&state.db, user_id).await?;

    // Load lockout policy for recording failed attempts later
    let lockout_policy = lockout::LockoutPolicy::load(&state.db).await;

    // Verify password
    let stored_hash = match pw_hash {
        None => {
            warn!(username = %username, "login::no_password_hash_sso_only");
            crate::audit::emit(
                &state.db,
                crate::audit::AuditEvent {
                    event_type: crate::audit::event_type::LOGIN_FAILURE,
                    actor_id: Some(user_id),
                    summary: "Failed login attempt — no local password configured",
                    ..Default::default()
                },
            )
            .await;
            // Its password change was refused on arrival (`sync::credential_check`): say so, the
            // account cannot sign in here until an administrator sets a password.
            if crate::sync::credential_check::password_withheld_on_arrival(&state.db, i64::from(user_id)).await? {
                return Err(AppError::PasswordNotReceived(
                    "PASSWORD_NOT_RECEIVED: le mot de passe de ce compte n'a pas été reçu sur ce poste ; \
                     demandez à un administrateur de le définir."
                        .into(),
                ));
            }
            return Err(lockout_policy.invalid_credentials_error());
        }
        Some(h) => h,
    };

    let password_ok = password::verify_password(&payload.password, &stored_hash)?;
    if !password_ok {
        lockout::record_failed_attempt(&state.db, user_id, &lockout_policy).await?;
        warn!(username = %username, "login::wrong_password");
        crate::audit::emit(
            &state.db,
            crate::audit::AuditEvent {
                event_type: crate::audit::event_type::LOGIN_FAILURE,
                actor_id: Some(user_id),
                summary: "Failed login attempt — wrong password",
                detail_json: Some(r#"{"username_provided":true}"#.to_string()),
                ..Default::default()
            },
        )
        .await;
        return Err(lockout_policy.invalid_credentials_error());
    }

    // ── Phone bound to its enrolled person (Android only) ────────────────
    // Checked once the password is right, so the bound person's name is never shown to someone who
    // does not hold an account's password.
    if let Err(refusal) = crate::auth::phone_binding::enforce_phone_sign_in(&state.db, user_id).await {
        crate::audit::emit(
            &state.db,
            crate::audit::AuditEvent {
                event_type: crate::audit::event_type::LOGIN_FAILURE,
                actor_id: Some(user_id),
                summary: "Failed login attempt — this phone is not this person's",
                ..Default::default()
            },
        )
        .await;
        // An unbound phone has just recorded its removal: the sync worker starts it now.
        state.sync_worker.send(crate::sync::transport::SyncCommand::Reevaluate);
        return Err(refusal);
    }

    // ── Device trust enforcement ─────────────────────────────────────────
    let fingerprint =
        crate::auth::device::derive_device_fingerprint().unwrap_or_else(|_| "unknown-fingerprint".to_string());

    let is_online = network_available();

    // Get existing trust record for this user+device
    let trust = crate::auth::device::get_device_trust(&state.db, user_id, &fingerprint).await?;
    // A first sign-in on this device registers its trust (with its audit, once the session starts).
    let mut device_trusted_now = false;

    match (&trust, is_online) {
        // No network: a known device within the licence's offline period, and nothing else.
        (_, false) => {
            allow_offline_sign_in(state, user_id, &fingerprint).await?;
            tracing::info!(username = %username, "login::offline_access_granted");
        }
        // First login (online): the device is trusted once the signing session has started
        // (below), together with its audit, so a sign-in refused before never leaves a trust
        // without its audit.
        (None, true) => {
            device_trusted_now = true;
        }
        // Known device but revoked: online login only, and the trust is not registered again.
        (Some(t), true) if t.is_revoked => {}
        // Known device, online: apply reconnect revocation and refresh trust heartbeat.
        (Some(_), true) => {
            if let Some(reason) = crate::activation::queries::process_reconnect_revocation(&state.db).await? {
                return Err(AppError::Auth(format!(
                    "Connexion refus\u{00e9}e: r\u{00e9}vocation d'activation appliqu\u{00e9}e \u{00e0} la reconnexion ({reason})."
                )));
            }
            crate::auth::device::register_device_trust(&state.db, user_id, &fingerprint, None).await?;
        }
    }

    let activated_tenant_id = crate::commands::product_license::get_activation_claim_tenant_id(&state.db)
        .await?
        .ok_or_else(|| {
            AppError::SessionClaimInvalid(
                "Activation tenant claim is missing on this device. Re-enter the activation key to continue.".into(),
            )
        })?;

    let tenant_scope = session_manager::resolve_tenant_scope_for_user(&state.db, user_id, &activated_tenant_id)
        .await?
        .ok_or_else(|| AppError::TenantScopeViolation(tenant_mismatch_recovery_message(&activated_tenant_id)))?;

    // ── Password expiry enforcement ────────────────────────────────────
    let policy = password_policy::PasswordPolicy::load(&state.db).await;
    let mut effective_force_pw_change = force_pw_change;
    let mut password_expires_in_days: Option<i64> = None;
    // The forced change is held by this session only, not stored on the account: the expiry is
    // read again at every sign-in, and the account change would be an authority act the sync
    // server refuses unless signed by a user administrator (review F5, review of 5feb40ade).
    let mut force_change_reason: Option<(&'static str, &'static str)> = None;
    let pin_configured = session_manager::get_pin_hash_for_user(&state.db, user_id)
        .await?
        .is_some();

    match password_policy::check_password_expiry(&state.db, user_id, &policy).await? {
        password_policy::PasswordExpiryStatus::Valid => {}
        password_policy::PasswordExpiryStatus::ExpiringSoon { days_remaining } => {
            password_expires_in_days = Some(days_remaining.max(0));
        }
        password_policy::PasswordExpiryStatus::Expired => {
            effective_force_pw_change = true;
            force_change_reason = Some(("expired", "Force password change set due to password expiry"));
        }
        password_policy::PasswordExpiryStatus::NeverSet => {
            effective_force_pw_change = true;
            force_change_reason = Some((
                "never_set",
                "Force password change set due to missing password_changed_at",
            ));
        }
    }

    // ── Create session ────────────────────────────────────────────────────
    // Password correct — create session
    let auth_user = session_manager::AuthenticatedUser {
        user_id,
        username: db_username,
        display_name,
        is_admin,
        force_password_change: effective_force_pw_change,
        tenant_id: tenant_scope.tenant_id,
        token_tenant_id: tenant_scope.token_tenant_id,
    };

    // Idle lock and session length follow the active session policy (Settings → Security).
    let policy = crate::settings::load_session_policy(&state.db).await;
    end_replaced_session(state).await;
    let mut session_guard = state.session.write().await;
    session_guard.create_session_with_timeouts(
        auth_user,
        session_manager::SessionTimeouts::from_policy(
            i64::from(policy.idle_timeout_minutes),
            i64::from(policy.absolute_session_minutes),
            i64::from(policy.step_up_window_minutes),
        ),
    );

    if let Some(current) = &mut session_guard.current {
        current.password_expires_in_days = password_expires_in_days;
        current.password_expired = force_change_reason.is_some();
        current.pin_configured = pin_configured;
    }

    // Capture data before further mutation
    let (session_id, expires_rfc3339, session_expires_at) = match session_guard.current.as_ref() {
        Some(s) => (s.session_db_id.clone(), s.expires_at.to_rfc3339(), s.expires_at),
        None => {
            return Err(AppError::Auth("Impossible de créer la session utilisateur.".into()));
        }
    };

    // A successful password login is equivalent to a step-up verification.
    session_guard.record_step_up();

    // The stored rows are written while the lock is held, before the session is usable; on
    // failure the in-memory session is cleared (no row-less session).
    session_manager::store_session_or_clear(&state.db, &mut session_guard, user_id, &session_id, &expires_rfc3339)
        .await?;
    drop(session_guard);

    // Per-user signing (sync-signing-design.md v9 §3, §9): unlock (or create) this user's key with
    // the password just verified, and capture this session's changes as theirs. A missing key
    // never blocks the sign-in (their changes wait in the sync outbox until it can sign them); a
    // capture actor that cannot be switched does: the sign-in fails closed (review F1).
    if let Err(e) = start_signing_session(
        &state.db,
        user_id,
        &payload.password,
        &stored_hash,
        &session_id,
        session_expires_at,
        effective_force_pw_change,
    )
    .await
    {
        tracing::error!(error = %e, "auth::signing session not started; sign-in refused");
        state.session.write().await.clear_session();
        if let Err(e) = state
            .db
            .execute(sea_orm::Statement::from_sql_and_values(
                sea_orm::DbBackend::Sqlite,
                "UPDATE app_sessions SET is_revoked = 1 WHERE id = ?",
                [session_id.clone().into()],
            ))
            .await
        {
            tracing::error!(error = %e, "auth::signing stored session not closed");
        }
        return Err(AppError::Auth(
            "Impossible de d\u{00e9}marrer la session : r\u{00e9}essayez de vous connecter.".into(),
        ));
    }

    // Registered and audited in the person's session (capture actor set above): the audit is sent
    // as their signed change (the sync server refuses an audit naming someone who did not sign it,
    // `author_not_signer`). The session itself does not depend on the trust row. A registration
    // that fails is logged and written at the next sign-in (the device is still untrusted then).
    if device_trusted_now {
        match crate::auth::device::register_device_trust(&state.db, user_id, &fingerprint, None).await {
            Ok(_) => {
                tracing::info!(username = %username, "login::device_trust_registered");
                audit_device_trusted(&state.db, user_id, &fingerprint).await;
            }
            Err(e) => tracing::error!(error = %e, "login::device_trust_not_registered"),
        }
    }

    if let Some((reason, summary)) = force_change_reason {
        crate::audit::emit(
            &state.db,
            crate::audit::AuditEvent {
                event_type: crate::audit::event_type::FORCE_CHANGE_SET,
                actor_id: Some(user_id),
                summary,
                detail_json: Some(serde_json::json!({ "reason": reason }).to_string()),
                ..Default::default()
            },
        )
        .await;
    }

    // ── Audit: successful login ───────────────────────────────────────
    crate::audit::emit(
        &state.db,
        crate::audit::AuditEvent {
            event_type: crate::audit::event_type::LOGIN_SUCCESS,
            actor_id: Some(user_id),
            actor_name: Some(&username),
            summary: "Successful login",
            detail_json: Some(format!(r#"{{"offline":{}}}"#, !is_online)),
            device_id: Some(&fingerprint),
            ..Default::default()
        },
    )
    .await;

    let info = state.session.read().await.session_info();
    Ok(LoginResponse { session_info: info })
}

/// Refuses a sign-in without a network that the rule of `auth::offline_sign_in` does not accept. The
/// attempt is recorded as a use of the app at this instant either way, so that a clock set back after
/// a refusal is seen; if it cannot be recorded, the sign-in is refused.
async fn allow_offline_sign_in(state: &AppState, user_id: i32, fingerprint: &str) -> AppResult<()> {
    use crate::auth::offline_sign_in;
    let now = chrono::Utc::now();
    let decision = offline_sign_in::check(&state.db, user_id, fingerprint, now).await?;
    offline_sign_in::record_use(&state.db, now).await?;
    let Err(refusal) = decision else {
        return Ok(());
    };
    warn!(user_id, reason = refusal.code(), "login::offline_access_refused");
    crate::audit::emit(
        &state.db,
        crate::audit::AuditEvent {
            event_type: crate::audit::event_type::LOGIN_FAILURE,
            actor_id: Some(user_id),
            summary: "Failed login attempt — refused without a network",
            detail_json: Some(serde_json::json!({ "offline": true, "reason": refusal.code() }).to_string()),
            ..Default::default()
        },
    )
    .await;
    Err(AppError::OfflineSignInRefused(refusal))
}

/// A sign-in without a sign-out before it: the session still open here ends first, with its last work
/// signed by its own user, whose keys the new session releases.
async fn end_replaced_session(state: &AppState) {
    let (last_work, ended) = close_open_session(state).await;
    if ended.is_some() {
        finish_closed_session(&state.db, last_work, ended, "replaced_by_sign_in").await;
    }
}

/// What remains of a session already closed in memory: its last work is signed and its capture actor
/// cleared, then its stored row ends (`session_manager::end_stored_session`), in that order: until the
/// actor is cleared, the open row is what makes a save committing now this person's. If the actor could
/// not be cleared, the row is revoked instead, which makes the recorded actor inert (review F1).
/// Errors are logged: they never keep a session open (AU-109).
async fn finish_closed_session(
    db: &sea_orm::DatabaseConnection,
    last_work: Option<LastWork>,
    ended: Option<String>,
    context: &'static str,
) {
    let actor_cleared = crate::sync::signing::end_signing_session(db, last_work).await;
    if let Err(e) = &actor_cleared {
        tracing::error!(error = %e, context, "session end: capture actor not cleared; revoking the stored session");
    }
    let Some(session_id) = ended else {
        return;
    };
    let row_closed = if actor_cleared.is_ok() {
        session_manager::end_stored_session(db, &session_id).await
    } else {
        session_manager::revoke_stored_session(db, &session_id).await
    };
    if let Err(e) = row_closed {
        tracing::error!(error = %e, context, "session end: stored session not closed");
    }
}

/// Closes the session in memory and gives what it may still sign, with its stored id. In one step: from
/// then on no command passes `require_session!`, so nothing more is done in that session while its last
/// work is signed and its capture actor cleared.
async fn close_open_session(state: &AppState) -> (Option<LastWork>, Option<String>) {
    let mut guard = state.session.write().await;
    let last_work = LastWork::take_from(&guard);
    (last_work, guard.clear_session())
}

/// Audit of this device trusted for `user_id` at their first sign-in on it. Written once their
/// signing session has started, so it travels as their signed change.
pub(crate) async fn audit_device_trusted(db: &sea_orm::DatabaseConnection, user_id: i32, fingerprint: &str) {
    crate::audit::emit(
        db,
        crate::audit::AuditEvent {
            event_type: crate::audit::event_type::DEVICE_TRUST_REGISTERED,
            actor_id: Some(user_id),
            entity_type: Some("trusted_device"),
            entity_id: Some(fingerprint),
            summary: "Device trust registered on first online login",
            ..Default::default()
        },
    )
    .await;
}

/// Per-user signing at sign-in: the user's key is unlocked (or made) with the password they just
/// proved and held until the session ends or expires, and the changes captured from now on are
/// theirs. The keys they replaced and that the sync server does not know yet are taken up again in the
/// background. A key that cannot be unlocked is logged (the user's changes wait in the outbox,
/// unsigned). Every other failure clears the capture actor and is returned: the caller refuses the
/// sign-in, so a previous user is never left as the maker of this session's changes (review F1).
async fn start_signing_session(
    db: &sea_orm::DatabaseConnection,
    user_id: i32,
    password: &str,
    password_hash: &str,
    session_id: &str,
    session_expires_at: chrono::DateTime<chrono::Utc>,
    must_change_password: bool,
) -> AppResult<()> {
    let user_sync_id =
        match crate::sync::identity::optional_entity_sync_id(db, "user_accounts", i64::from(user_id)).await {
            Ok(Some(id)) => id,
            Ok(None) => {
                tracing::warn!(
                    user_id,
                    "auth::signing account has no sync identity; changes stay unsigned"
                );
                return crate::sync::capture::set_capture_actor(db, None).await;
            }
            Err(e) => {
                tracing::warn!(error = %e, "auth::signing sync identity unreadable");
                crate::sync::capture::set_capture_actor(db, None).await?;
                return Err(e);
            }
        };
    match crate::auth::signing_keys::unlock_or_create(db, i64::from(user_id), &user_sync_id, password, password_hash)
        .await
    {
        Ok(key) => {
            let key = crate::auth::signing_keys::hold_session_key(key, session_expires_at);
            if must_change_password {
                // Only a key the server does not know yet needs it at that change.
                let stored = crate::auth::signing_keys::current_local_key(db, i64::from(user_id)).await;
                if !matches!(stored, Ok(Some(row)) if row.enrolled_at.is_some()) {
                    crate::auth::signing_keys::hold_typed_password(&user_sync_id, password);
                }
            }
            crate::sync::signing::spawn_enrolment_if_needed(db.clone(), key, password.to_string());
            crate::sync::signing::spawn_replaced_key_enrolments(
                db.clone(),
                i64::from(user_id),
                user_sync_id.clone(),
                password,
            );
        }
        Err(e) => tracing::warn!(error = %e, "auth::signing key not unlocked; changes stay unsigned"),
    }
    let actor = crate::sync::capture::CaptureActor {
        user_sync_id: &user_sync_id,
        user_id: i64::from(user_id),
        session_id,
        expires_at: session_expires_at,
    };
    if let Err(e) = crate::sync::capture::set_capture_actor(db, Some(&actor)).await {
        crate::sync::signing::end_signing_session_logged(db, None, "sign_in_actor_switch_failed").await;
        return Err(e);
    }
    // The first sign-in on a new plant tells the other devices which delivered rights it started
    // without. A failure never blocks the sign-in: done again at the next one.
    if let Err(e) = crate::rbac::withdrawn_rights::record_new_plant(db, i64::from(user_id)).await {
        tracing::warn!(error = %e, "auth::new plant role rights not recorded for the other devices");
    }
    Ok(())
}

/// Log the current user out and clear the active session.
///
/// Allowed while an update is being installed (AU-109): ending a session on a shared PC is never
/// blocked. It then writes only its one audit row and the end of its session.
#[tauri::command]
pub async fn logout(state: State<'_, AppState>) -> AppResult<()> {
    logout_impl(state.inner()).await
}

pub(crate) async fn logout_impl(state: &AppState) -> AppResult<()> {
    // Capture actor before clearing the session
    let actor_id = state.session.read().await.current.as_ref().map(|s| s.user.user_id);

    // Written while the person's session still captures their changes: the sign-out travels as
    // their signed change (after the session ends it would name someone who did not sign it, which
    // the sync server refuses, `author_not_signer`).
    crate::audit::emit(
        &state.db,
        crate::audit::AuditEvent {
            event_type: crate::audit::event_type::LOGOUT,
            actor_id,
            summary: "User logged out",
            ..Default::default()
        },
    )
    .await;

    // The session is closed first, then the user's captured changes, the sign-out included, are staged
    // and signed as theirs: they leave with the next exchange, whoever is signed in then. A signature
    // that fails is logged there and stops nothing. The stored session ends last.
    let (last_work, ended) = close_open_session(state).await;
    if let Some(session_id) = &ended {
        tracing::info!(session_id = %session_id, "auth::logout");
    }
    finish_closed_session(&state.db, last_work, ended, "logout").await;

    Ok(())
}

/// How long the closing app waits for [`sign_work_before_exit`], the database connection included.
const EXIT_SIGNING_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(4);

/// The app closes with a session open (window closed, tray "Quitter", restart, Windows shutting down):
/// what the user did last is signed. Their capture actor stays, for a save that commits after it: that one
/// is still theirs and waits for their next sign-in here (the next start clears the actor). Not once an
/// update took its backup (`barrier`, `updater::writes_barred`): [`sign_work_before_install`] did it before.
pub(crate) async fn sign_work_before_exit(state: &AppState, barrier: &std::sync::atomic::AtomicBool) {
    if barrier.load(std::sync::atomic::Ordering::SeqCst) {
        return;
    }
    if tokio::time::timeout(EXIT_SIGNING_TIMEOUT, sign_open_work(state, "app_exit"))
        .await
        .is_err()
    {
        warn!("sync signing: the database was busy while the app closed; the last work waits for the next sign-in");
    }
}

/// An update is about to take its backup, then (on Windows) stops the app without another word: what the
/// open session did is signed now, and goes with the backup. The session goes on if the update stops.
/// Never fails the update.
pub(crate) async fn sign_work_before_install(state: &AppState) {
    sign_open_work(state, "before_install").await;
}

/// Signs what the open session did so far; it keeps its key and its capture actor.
async fn sign_open_work(state: &AppState, context: &'static str) {
    let tenant_id = state
        .session
        .read()
        .await
        .current
        .as_ref()
        .map(|s| s.user.tenant_id.clone());
    if let Some(tenant_id) = tenant_id {
        if let Err(e) = crate::sync::signing::sign_open_session(&state.db, &tenant_id).await {
            tracing::error!(error = %e, context, "sync signing: work of the open session not signed");
        }
    }
}

/// Returns the current session state without requiring authentication.
/// Called by the React shell to decide which screen to show on startup.
#[tauri::command]
pub async fn get_session_info(state: State<'_, AppState>) -> AppResult<session_manager::SessionInfo> {
    let maybe_session = state.session.read().await.current.clone();
    let Some(current_session) = maybe_session else {
        return Ok(state.session.read().await.session_info());
    };
    if current_session.is_expired() {
        return Ok(state.session.read().await.session_info());
    }

    let activated_tenant_id = crate::commands::product_license::get_activation_claim_tenant_id(&state.db)
        .await?
        .ok_or_else(|| {
            AppError::SessionClaimInvalid(
                "Activation tenant claim is missing on this device. Re-enter the activation key to continue.".into(),
            )
        })?;
    if current_session.user.tenant_id != activated_tenant_id {
        let ended = state.session.write().await.clear_session();
        finish_closed_session(&state.db, None, ended, "stale_tenant_claim").await;
        return Err(AppError::SessionClaimInvalid(
            "Session tenant claim is stale. Please sign in again for the currently activated tenant.".into(),
        ));
    }

    Ok(state.session.read().await.session_info())
}

/// The user worked in the app: the shell sends this on real keyboard/mouse/touch input (at most
/// about once a minute), never on a timer. It is the only call that keeps the session from
/// idle-locking (in memory, and `app_sessions.last_activity_at` for presence). A session already
/// past its idle deadline is refused with `SESSION_LOCKED` and stays locked until unlocked.
/// Returns the session info, so the shell knows the new idle deadline.
#[tauri::command]
pub async fn touch_session(state: State<'_, AppState>) -> AppResult<session_manager::SessionInfo> {
    touch_session_impl(state.inner()).await
}

pub(crate) async fn touch_session_impl(state: &AppState) -> AppResult<session_manager::SessionInfo> {
    let (session_db_id, info) = {
        let mut guard = state.session.write().await;
        guard
            .record_activity()
            .map_err(session_manager::RequireSessionFailure::into_app_error)?;
        let Some(current) = guard.current.as_ref() else {
            return Err(session_manager::RequireSessionFailure::MissingOrExpired.into_app_error());
        };
        (current.session_db_id.clone(), guard.session_info())
    };

    let now = chrono::Utc::now();
    if let Err(e) = crate::auth::offline_sign_in::record_use(&state.db, now).await {
        warn!(error = %e, "touch_session::last_use_not_written");
    }
    if let Err(e) = state
        .db
        .execute(sea_orm::Statement::from_sql_and_values(
            sea_orm::DbBackend::Sqlite,
            "UPDATE app_sessions SET last_activity_at = ? WHERE id = ?",
            [now.to_rfc3339().into(), session_db_id.into()],
        ))
        .await
    {
        // Presence only: the in-memory activity (the idle lock) is already recorded.
        warn!(error = %e, "touch_session::stored_activity_not_written");
    }

    Ok(info)
}

// ── Device trust IPC commands ─────────────────────────────────────────────────

use crate::auth::device;

/// Get the trust status of the current device for the currently logged-in user.
/// Requires an active session.
#[tauri::command]
pub async fn get_device_trust_status(state: State<'_, AppState>) -> AppResult<device::DeviceTrustStatus> {
    let user = require_session!(state);

    let fingerprint = device::derive_device_fingerprint().unwrap_or_else(|_| "unknown".to_string());

    let trust = device::get_device_trust(&state.db, user.user_id, &fingerprint).await?;
    let decision =
        crate::activation::queries::evaluate_offline_activation_policy(&state.db, user.user_id, &fingerprint).await?;

    Ok(device::DeviceTrustStatus {
        device_fingerprint: fingerprint,
        is_trusted: trust.is_some() && !trust.as_ref().is_some_and(|t| t.is_revoked),
        is_revoked: trust.as_ref().is_some_and(|t| t.is_revoked),
        trust_state: device::trust_state_label(trust.as_ref()).to_string(),
        offline_allowed: decision.allowed,
        offline_hours_remaining: decision.grace_hours_remaining,
        device_label: trust.as_ref().and_then(|t| t.device_label.clone()),
        trusted_at: trust.as_ref().map(|t| t.trusted_at.clone()),
        offline_denial_code: decision.denial_code,
        offline_denial_message: decision.denial_message,
    })
}

/// Revoke trust for a specific trusted device by row id.
/// Use this to remove offline access for a lost or stolen device.
/// Requires admin permissions (enforced in SP04-F03).
#[tauri::command]
pub async fn revoke_device_trust(device_id: String, state: State<'_, AppState>) -> AppResult<()> {
    let user = require_session!(state);
    device::revoke_device_trust(&state.db, &device_id, user.user_id).await?;

    crate::audit::emit(
        &state.db,
        crate::audit::AuditEvent {
            event_type: crate::audit::event_type::DEVICE_TRUST_REVOKED,
            actor_id: Some(user.user_id),
            entity_type: Some("trusted_device"),
            entity_id: Some(&device_id),
            summary: "Device trust revoked",
            ..Default::default()
        },
    )
    .await;

    Ok(())
}

// ── Unlock Session ────────────────────────────────────────────────────────────

/// Input for the `unlock_session` command.
#[derive(Debug, Deserialize)]
pub struct UnlockSessionRequest {
    pub password: String,
}

/// Unlock an idle-locked session by verifying the user's password.
///
/// The session must exist and not be expired. If the session has expired,
/// the user is told to log in again. If the password is wrong, an opaque
/// auth error is returned.
#[tauri::command]
pub async fn unlock_session(
    payload: UnlockSessionRequest,
    state: State<'_, AppState>,
) -> AppResult<session_manager::SessionInfo> {
    logged_unlock("password", unlock_session_impl(state.inner(), payload)).await
}

/// Logs the start and the end of an unlock, never who or with what: a window left on
/// "verifying" can then be told from an unlock the engine never received or never finished.
async fn logged_unlock<T>(
    method: &'static str,
    unlock: impl std::future::Future<Output = AppResult<T>>,
) -> AppResult<T> {
    tracing::info!(method, "auth::unlock started");
    let started = std::time::Instant::now();
    let result = unlock.await;
    let elapsed_ms = started.elapsed().as_millis();
    tracing::info!(method, unlocked = result.is_ok(), %elapsed_ms, "auth::unlock finished");
    result
}

pub(crate) async fn unlock_session_impl(
    state: &AppState,
    payload: UnlockSessionRequest,
) -> AppResult<session_manager::SessionInfo> {
    unlock_session_under(state, payload, crate::updater::update_write_barrier()).await
}

/// [`unlock_session`], checking the update barrier `barrier` (the process-wide one in the app).
pub(crate) async fn unlock_session_under(
    state: &AppState,
    payload: UnlockSessionRequest,
    barrier: &std::sync::atomic::AtomicBool,
) -> AppResult<session_manager::SessionInfo> {
    // No unlock while an update is being installed (AU-109), before the password is checked: no
    // failed-attempt count, audit row or reopened session.
    crate::updater::refuse_sign_in_while_installing_on(barrier)?;
    // Read session to get the user — even locked sessions have a user
    let (user, session_db_id) = {
        let sm = state.session.read().await;
        match &sm.current {
            Some(s) if !s.is_expired() => (s.user.clone(), s.session_db_id.clone()),
            _ => {
                return Err(AppError::Auth(
                    "Session expir\u{00e9}e. Veuillez vous reconnecter.".into(),
                ));
            }
        }
    };

    // The password, under the sign-in lockout (too many wrong ones end the session).
    verify_password_in_session(
        state,
        &user,
        &session_db_id,
        &payload.password,
        "Unlock failed: wrong password",
    )
    .await?;

    // Unlock the session (the same one that was checked)
    let mut sm = state.session.write().await;
    let same_session = sm.current.as_ref().map(|s| s.session_db_id.as_str()) == Some(session_db_id.as_str());
    if !same_session || !sm.unlock_session() {
        return Err(AppError::Auth(
            "Session expir\u{00e9}e. Veuillez vous reconnecter.".into(),
        ));
    }

    crate::audit::emit(
        &state.db,
        crate::audit::AuditEvent {
            event_type: crate::audit::event_type::LOGIN_SUCCESS,
            actor_id: Some(user.user_id),
            summary: "Session unlocked after idle lock",
            ..Default::default()
        },
    )
    .await;

    let info = sm.session_info();
    Ok(info)
}

/// A password check made inside an open session (unlock after the idle lock, step-up before a
/// sensitive action), under the same account lockout as sign-in (`lockout`, same policy
/// settings): refused while the account is locked out; a wrong password counts as a failed
/// attempt; a right one resets the count. When the account is (or becomes) locked out, the
/// session ends here (stored row closed, in-memory session cleared, audited) and the refusal is
/// `ACCOUNT_LOCKED`, as at sign-in, so the screen goes back to sign-in with that message.
pub(crate) async fn verify_password_in_session(
    state: &AppState,
    user: &session_manager::AuthenticatedUser,
    session_db_id: &str,
    password_input: &str,
    failure_summary: &'static str,
) -> AppResult<()> {
    let pw_hash = session_manager::find_active_user(&state.db, &user.username)
        .await?
        .and_then(|r| r.5)
        .ok_or_else(|| AppError::Auth("Mot de passe incorrect.".into()))?;

    let audit = WrongPasswordAudit {
        event_type: crate::audit::event_type::STEP_UP_FAILURE,
        summary: failure_summary,
    };
    if check_session_password(state, user, session_db_id, password_input, &pw_hash, audit).await? {
        Ok(())
    } else {
        Err(AppError::Auth("Mot de passe incorrect.".into()))
    }
}

/// The audit entry written for a wrong password by [`check_session_password`].
pub(crate) struct WrongPasswordAudit {
    pub event_type: &'static str,
    pub summary: &'static str,
}

/// The signed-in user's password, checked against `stored_hash` under the sign-in account lockout
/// (every password check made inside a session uses it: unlock, step-up, PIN set/clear, password
/// change):
/// - account locked out → the session ends (see [`end_session_after_lockout`]), `ACCOUNT_LOCKED`;
/// - wrong password → counted (`lockout::record_failed_attempt`), logged and audited; if that
///   locks the account, the session ends and `ACCOUNT_LOCKED`, otherwise `Ok(false)`, and the
///   caller refuses with its own message;
/// - right password → the count is reset, `Ok(true)`.
pub(crate) async fn check_session_password(
    state: &AppState,
    user: &session_manager::AuthenticatedUser,
    session_db_id: &str,
    password_input: &str,
    stored_hash: &str,
    audit: WrongPasswordAudit,
) -> AppResult<bool> {
    if let Err(locked @ AppError::AccountLocked { .. }) = lockout::check_lockout(&state.db, user.user_id).await {
        end_session_after_lockout(state, user, session_db_id).await;
        return Err(locked);
    }
    let lockout_policy = lockout::LockoutPolicy::load(&state.db).await;

    if !password::verify_password(password_input, stored_hash)? {
        lockout::record_failed_attempt(&state.db, user.user_id, &lockout_policy).await?;
        warn!(username = %user.username, summary = audit.summary, "session_password_check::wrong_password");
        crate::audit::emit(
            &state.db,
            crate::audit::AuditEvent {
                event_type: audit.event_type,
                actor_id: Some(user.user_id),
                summary: audit.summary,
                ..Default::default()
            },
        )
        .await;
        if let Err(locked @ AppError::AccountLocked { .. }) = lockout::check_lockout(&state.db, user.user_id).await {
            end_session_after_lockout(state, user, session_db_id).await;
            return Err(locked);
        }
        return Ok(false);
    }

    lockout::clear_failed_attempts(&state.db, user.user_id).await?;
    Ok(true)
}

/// The signed-in user's own account is locked out (a password of theirs was counted elsewhere,
/// e.g. as the close-out override signer): the session ends, as in [`check_session_password`],
/// and the refusal is `ACCOUNT_LOCKED` (sign-in shows why).
pub(crate) async fn end_session_if_locked_out(
    state: &AppState,
    user: &session_manager::AuthenticatedUser,
    session_db_id: &str,
) -> AppResult<()> {
    match lockout::check_lockout(&state.db, user.user_id).await {
        Err(locked @ AppError::AccountLocked { .. }) => {
            end_session_after_lockout(state, user, session_db_id).await;
            Err(locked)
        }
        other => other,
    }
}

/// The stored session id of the current session (after `require_session!`).
pub(crate) async fn current_session_db_id(state: &AppState) -> AppResult<String> {
    state
        .session
        .read()
        .await
        .current
        .as_ref()
        .map(|s| s.session_db_id.clone())
        .ok_or_else(|| session_manager::RequireSessionFailure::MissingOrExpired.into_app_error())
}

/// The account is locked out after password failures made inside the session: the session ends
/// (stored row closed, in-memory session cleared) and the end is audited.
async fn end_session_after_lockout(state: &AppState, user: &session_manager::AuthenticatedUser, session_db_id: &str) {
    // A lockout is of this PC only, the server revokes nothing: what the person did before is signed.
    let (was_current, last_work) = {
        let mut guard = state.session.write().await;
        let current = guard.current.as_ref().map(|s| s.session_db_id.as_str()) == Some(session_db_id);
        let mut last_work = None;
        if current {
            last_work = LastWork::take_from(&guard);
            guard.clear_session();
        }
        (current, last_work)
    };
    if was_current {
        crate::sync::signing::end_signing_session_logged(&state.db, last_work, "lockout").await;
    }
    // The in-memory session is already gone (fail closed); the stored row is closed too.
    if let Err(e) = state
        .db
        .execute(sea_orm::Statement::from_sql_and_values(
            sea_orm::DbBackend::Sqlite,
            "UPDATE app_sessions SET is_revoked = 1 WHERE id = ?",
            [session_db_id.into()],
        ))
        .await
    {
        warn!(error = %e, "lockout::stored_session_not_closed");
    }
    warn!(
        user_id = user.user_id,
        session_id = session_db_id,
        reason = "account_locked",
        "session ended: account locked out after wrong passwords"
    );
    if was_current {
        crate::audit::emit(
            &state.db,
            crate::audit::AuditEvent {
                event_type: crate::audit::event_type::SESSION_CLOSED,
                actor_id: Some(user.user_id),
                actor_name: Some(&user.username),
                entity_type: Some("app_session"),
                entity_id: Some(session_db_id),
                summary: "Session closed: account locked out after wrong passwords",
                detail_json: Some(serde_json::json!({ "reason": "account_locked" }).to_string()),
                ..Default::default()
            },
        )
        .await;
    }
}

// ── PIN Commands ─────────────────────────────────────────────────────────────

/// Input for the `set_pin` command.
#[derive(Debug, Deserialize)]
pub struct SetPinInput {
    pub current_password: String,
    pub new_pin: String,
}

/// Input for the `clear_pin` command.
#[derive(Debug, Deserialize)]
pub struct ClearPinInput {
    pub current_password: String,
}

/// Input for the `unlock_session_with_pin` command.
#[derive(Debug, Deserialize)]
pub struct PinUnlockInput {
    pub pin: String,
}

/// Configure or update quick-unlock PIN.
/// Requires current password verification.
#[tauri::command]
pub async fn set_pin(payload: SetPinInput, state: State<'_, AppState>) -> AppResult<()> {
    set_pin_impl(state.inner(), payload).await
}

pub(crate) async fn set_pin_impl(state: &AppState, payload: SetPinInput) -> AppResult<()> {
    let user = require_session!(state);
    let session_db_id = current_session_db_id(state).await?;

    let user_record = session_manager::find_active_user(&state.db, &user.username).await?;
    let pw_hash = match user_record.and_then(|r| r.5) {
        Some(h) => h,
        None => {
            return Err(AppError::Auth(
                "Aucun mot de passe local configuré pour cet utilisateur.".into(),
            ));
        }
    };

    // The password under the sign-in lockout (too many wrong ones end the session).
    let audit = WrongPasswordAudit {
        event_type: crate::audit::event_type::STEP_UP_FAILURE,
        summary: "PIN setup refused: wrong password",
    };
    if !check_session_password(state, &user, &session_db_id, &payload.current_password, &pw_hash, audit).await? {
        return Err(AppError::Auth("Mot de passe incorrect.".into()));
    }

    pin::validate_pin_format(payload.new_pin.trim())?;
    let pin_hash = pin::hash_pin(payload.new_pin.trim())?;

    // The PIN unlocks this PC only (device-local in `sync::row_spec`): the account's `updated_at`
    // is left as it is, so setting it is not a change of the account to send.
    state
        .db
        .execute(sea_orm::Statement::from_sql_and_values(
            sea_orm::DbBackend::Sqlite,
            r"UPDATE user_accounts
               SET pin_hash = ?
               WHERE id = ?",
            [pin_hash.into(), user.user_id.into()],
        ))
        .await?;

    let mut sm = state.session.write().await;
    if let Some(current) = &mut sm.current {
        current.pin_configured = true;
        current.pin_failed_attempts = 0;
        current.pin_unlock_disabled = false;
    }
    drop(sm);

    crate::audit::emit(
        &state.db,
        crate::audit::AuditEvent {
            event_type: crate::audit::event_type::PIN_SET,
            actor_id: Some(user.user_id),
            summary: "Quick unlock PIN configured",
            ..Default::default()
        },
    )
    .await;

    Ok(())
}

/// Clear quick-unlock PIN.
/// Requires current password verification.
#[tauri::command]
pub async fn clear_pin(payload: ClearPinInput, state: State<'_, AppState>) -> AppResult<()> {
    clear_pin_impl(state.inner(), payload).await
}

pub(crate) async fn clear_pin_impl(state: &AppState, payload: ClearPinInput) -> AppResult<()> {
    let user = require_session!(state);
    let session_db_id = current_session_db_id(state).await?;

    let user_record = session_manager::find_active_user(&state.db, &user.username).await?;
    let pw_hash = match user_record.and_then(|r| r.5) {
        Some(h) => h,
        None => {
            return Err(AppError::Auth(
                "Aucun mot de passe local configuré pour cet utilisateur.".into(),
            ));
        }
    };

    // The password under the sign-in lockout (too many wrong ones end the session).
    let audit = WrongPasswordAudit {
        event_type: crate::audit::event_type::STEP_UP_FAILURE,
        summary: "PIN removal refused: wrong password",
    };
    if !check_session_password(state, &user, &session_db_id, &payload.current_password, &pw_hash, audit).await? {
        return Err(AppError::Auth("Mot de passe incorrect.".into()));
    }

    // Device-local, like setting it (above).
    state
        .db
        .execute(sea_orm::Statement::from_sql_and_values(
            sea_orm::DbBackend::Sqlite,
            r"UPDATE user_accounts
               SET pin_hash = NULL
               WHERE id = ?",
            [user.user_id.into()],
        ))
        .await?;

    let mut sm = state.session.write().await;
    if let Some(current) = &mut sm.current {
        current.pin_configured = false;
        current.pin_failed_attempts = 0;
        current.pin_unlock_disabled = false;
    }
    drop(sm);

    crate::audit::emit(
        &state.db,
        crate::audit::AuditEvent {
            event_type: crate::audit::event_type::PIN_CLEARED,
            actor_id: Some(user.user_id),
            summary: "Quick unlock PIN removed",
            ..Default::default()
        },
    )
    .await;

    Ok(())
}

/// Internal unlock routine shared by test code.
#[cfg(test)]
pub(crate) async fn unlock_session_with_pin_internal(
    db: &sea_orm::DatabaseConnection,
    sm: &mut session_manager::SessionManager,
    pin_input: &str,
) -> AppResult<session_manager::SessionInfo> {
    let pin_value = pin_input.trim();
    pin::validate_pin_format(pin_value)?;

    let user_id = match &sm.current {
        Some(s) if !s.is_expired() && s.is_idle_locked() => {
            if s.pin_unlock_disabled {
                return Err(AppError::PinDisabled);
            }
            s.user.user_id
        }
        Some(_) => {
            return Err(AppError::Auth(
                "La session n'est pas verrouillée. Utilisez le flux normal.".into(),
            ));
        }
        None => {
            return Err(AppError::Auth("Session expirée. Veuillez vous reconnecter.".into()));
        }
    };

    let pin_hash = session_manager::get_pin_hash_for_user(db, user_id)
        .await?
        .ok_or_else(|| AppError::Auth("Aucun PIN configuré pour cet utilisateur.".into()))?;

    let valid = pin::verify_pin(pin_value, &pin_hash)?;
    if !valid {
        if let Some(s) = &mut sm.current {
            s.pin_failed_attempts = s.pin_failed_attempts.saturating_add(1);
            if s.pin_failed_attempts >= 3 {
                s.pin_unlock_disabled = true;
                return Err(AppError::PinDisabled);
            }
        }

        return Err(AppError::Auth("PIN incorrect.".into()));
    }

    if let Some(s) = &mut sm.current {
        s.pin_failed_attempts = 0;
        s.pin_unlock_disabled = false;
    }

    if !sm.unlock_session() {
        return Err(AppError::Auth("Session expirée. Veuillez vous reconnecter.".into()));
    }

    crate::audit::emit(
        db,
        crate::audit::AuditEvent {
            event_type: crate::audit::event_type::SESSION_UNLOCKED_WITH_PIN,
            actor_id: Some(user_id),
            summary: "Session unlocked with PIN",
            ..Default::default()
        },
    )
    .await;

    Ok(sm.session_info())
}

/// Unlock an idle-locked session using a 4-6 digit PIN.
#[tauri::command]
pub async fn unlock_session_with_pin(
    payload: PinUnlockInput,
    state: State<'_, AppState>,
) -> AppResult<session_manager::SessionInfo> {
    logged_unlock("pin", unlock_session_with_pin_impl(state.inner(), payload)).await
}

pub(crate) async fn unlock_session_with_pin_impl(
    state: &AppState,
    payload: PinUnlockInput,
) -> AppResult<session_manager::SessionInfo> {
    unlock_session_with_pin_under(state, payload, crate::updater::update_write_barrier()).await
}

/// [`unlock_session_with_pin`], checking the update barrier `barrier` (the process-wide one in the
/// app).
pub(crate) async fn unlock_session_with_pin_under(
    state: &AppState,
    payload: PinUnlockInput,
    barrier: &std::sync::atomic::AtomicBool,
) -> AppResult<session_manager::SessionInfo> {
    // No unlock while an update is being installed (AU-109), before the PIN is checked: no PIN
    // attempt used up, no audit row, no reopened session.
    crate::updater::refuse_sign_in_while_installing_on(barrier)?;
    let pin_value = payload.pin.trim().to_string();
    pin::validate_pin_format(&pin_value)?;

    let user_id = {
        let sm = state.session.read().await;
        match &sm.current {
            Some(s) if !s.is_expired() && s.is_idle_locked() => {
                if s.pin_unlock_disabled {
                    return Err(AppError::PinDisabled);
                }
                s.user.user_id
            }
            Some(_) => {
                return Err(AppError::Auth(
                    "La session n'est pas verrouillée. Utilisez le flux normal.".into(),
                ));
            }
            None => {
                return Err(AppError::Auth("Session expirée. Veuillez vous reconnecter.".into()));
            }
        }
    };

    let pin_hash = session_manager::get_pin_hash_for_user(&state.db, user_id)
        .await?
        .ok_or_else(|| AppError::Auth("Aucun PIN configuré pour cet utilisateur.".into()))?;

    let valid = pin::verify_pin(&pin_value, &pin_hash)?;

    let info = {
        let mut sm = state.session.write().await;
        match &sm.current {
            Some(s) if !s.is_expired() && s.is_idle_locked() => {
                if s.pin_unlock_disabled {
                    return Err(AppError::PinDisabled);
                }
            }
            Some(_) => {
                return Err(AppError::Auth(
                    "La session n'est pas verrouillée. Utilisez le flux normal.".into(),
                ));
            }
            None => {
                return Err(AppError::Auth("Session expirée. Veuillez vous reconnecter.".into()));
            }
        }

        if !valid {
            if let Some(s) = &mut sm.current {
                s.pin_failed_attempts = s.pin_failed_attempts.saturating_add(1);
                if s.pin_failed_attempts >= 3 {
                    s.pin_unlock_disabled = true;
                    return Err(AppError::PinDisabled);
                }
            }

            return Err(AppError::Auth("PIN incorrect.".into()));
        }

        if let Some(s) = &mut sm.current {
            s.pin_failed_attempts = 0;
            s.pin_unlock_disabled = false;
        }

        if !sm.unlock_session() {
            return Err(AppError::Auth("Session expirée. Veuillez vous reconnecter.".into()));
        }

        sm.session_info()
    };

    crate::audit::emit(
        &state.db,
        crate::audit::AuditEvent {
            event_type: crate::audit::event_type::SESSION_UNLOCKED_WITH_PIN,
            actor_id: Some(user_id),
            summary: "Session unlocked with PIN",
            ..Default::default()
        },
    )
    .await;

    Ok(info)
}

// ── Force Change Password ─────────────────────────────────────────────────────

/// Input for the `force_change_password` command.
#[derive(Debug, Deserialize)]
pub struct ForceChangePasswordRequest {
    pub new_password: String,
}

/// Response returned after a successful force password change.
#[derive(Debug, Serialize)]
pub struct ForceChangePasswordResponse {
    pub session_info: session_manager::SessionInfo,
}

/// Change the password of an account that must change it (`force_password_change`).
///
/// It does not go through `require_session!` (which refuses everything while a change is
/// required) but runs the same stored checks: an ended session (revoked, disabled account,
/// password changed elsewhere) is refused. The stored flag and the expiry found at the sign-in
/// decide: when neither requires the change any longer (made on another device), the in-memory flag
/// is lowered and the command is refused so the shell leaves the change screen. On success the password follows the plant
/// policy, the user's other sessions are closed and this one gets a new stored row.
#[tauri::command]
pub async fn force_change_password(
    payload: ForceChangePasswordRequest,
    state: State<'_, AppState>,
) -> AppResult<ForceChangePasswordResponse> {
    force_change_password_impl(state.inner(), payload).await
}

/// A password change must change it: the forced change replaces a temporary password someone else
/// knows, and typing the same one again would leave it in use.
pub(crate) fn refuse_unchanged_password(new_password: &str, stored_hash: &str) -> AppResult<()> {
    if password::verify_password(new_password, stored_hash)? {
        return Err(AppError::ValidationFailed(vec![
            "GATE_AUTH_PASSWORD_UNCHANGED: Changement refusé : le nouveau mot de passe est identique au mot de passe actuel. Choisissez-en un autre.".into(),
        ]));
    }
    Ok(())
}

/// Nothing asks for a password change any longer (stored flag, expiry of this session): the in-memory
/// flag is lowered, and the refusal tells the shell to leave the change screen.
async fn password_change_no_longer_required(state: &AppState, session_db_id: &str) -> AppError {
    let mut sm = state.session.write().await;
    if let Some(session) = sm.current.as_mut().filter(|s| s.session_db_id == session_db_id) {
        session.user.force_password_change = false;
    }
    AppError::ValidationFailed(vec![
        "GATE_AUTH_PASSWORD_CHANGE_NOT_REQUIRED: Le changement de mot de passe n'est plus requis : continuez avec votre mot de passe actuel.".into(),
    ])
}

/// The signed-in person, also while they must change their password (`require_session!` refuses that
/// state), with what the stored rows say. A revoked session or a disabled account is refused.
async fn signed_in_whatever_the_password(
    state: &AppState,
) -> AppResult<(
    session_manager::AuthenticatedUser,
    String,
    session_manager::StoredSessionState,
)> {
    let (user, session_db_id) = {
        let sm = state.session.read().await;
        match &sm.current {
            Some(s) if !s.is_expired() => (s.user.clone(), s.session_db_id.clone()),
            _ => return Err(AppError::Auth("Non authentifi\u{00e9}.".into())),
        }
    };
    let stored = session_manager::enforce_session_alive(&state.db, &state.session, &user, Some(&session_db_id)).await?;
    Ok((user, session_db_id, stored))
}

pub(crate) async fn force_change_password_impl(
    state: &AppState,
    payload: ForceChangePasswordRequest,
) -> AppResult<ForceChangePasswordResponse> {
    // From the pre-update backup until the restart, nothing can be changed (updater SF1), as for
    // every command behind `require_session!`.
    crate::updater::refuse_while_installing()?;
    // A session past its idle deadline is locked (and stays locked) as for any protected command:
    // the password is changed only after the lock screen, never by whoever finds the PC (AU-109).
    let (user, session_db_id) = {
        let mut sm = state.session.write().await;
        let held = match sm.require_active_user() {
            Ok(_) => sm.current.as_ref(),
            Err(failure @ session_manager::RequireSessionFailure::IdleLocked) => return Err(failure.into_app_error()),
            Err(session_manager::RequireSessionFailure::MissingOrExpired) => None,
        };
        let Some(s) = held else {
            return Err(AppError::Auth("Non authentifi\u{00e9}.".into()));
        };
        (s.user.clone(), s.session_db_id.clone())
    };
    let stored = session_manager::enforce_session_alive(&state.db, &state.session, &user, Some(&session_db_id)).await?;
    if !stored.must_change_password {
        return Err(password_change_no_longer_required(state, &session_db_id).await);
    }

    // Validate password strength (minimum 8 characters)
    let new_password = payload.new_password.trim();
    let policy = password_policy::PasswordPolicy::load(&state.db).await;
    password_policy::validate_password_strength(new_password, &policy).map_err(AppError::ValidationFailed)?;
    let account = session_manager::find_active_user(&state.db, &user.username).await?;
    if let Some(stored_hash) = account.and_then(|record| record.5) {
        refuse_unchanged_password(new_password, &stored_hash)?;
    }

    // Hash the new password with argon2id
    let new_hash = password::hash_password(new_password)?;

    // The new password, the cleared flag and the session rotation, in one transaction.
    let change = session_manager::OwnPasswordChange {
        new_password,
        new_hash: &new_hash,
        current_password: None,
        clear_forced_change: true,
    };
    session_manager::change_password_and_rotate(&state.db, &state.session, user.user_id, change).await?;
    let sm = state.session.read().await;

    crate::audit::emit(
        &state.db,
        crate::audit::AuditEvent {
            event_type: crate::audit::event_type::FORCE_CHANGE_SET,
            actor_id: Some(user.user_id),
            summary: "Password changed via force-change flow",
            ..Default::default()
        },
    )
    .await;

    tracing::info!(user_id = user.user_id, "force_change_password completed");
    // The server takes the new signing key only once it has the change: send it now.
    state.sync_worker.send(SyncCommand::RunNow);

    let info = sm.session_info();
    Ok(ForceChangePasswordResponse { session_info: info })
}

/// What a new password must satisfy: the plant's password policy, as the change screen shows it.
#[derive(Debug, Serialize)]
pub struct PasswordRequirements {
    pub min_length: usize,
    pub require_uppercase: bool,
    pub require_lowercase: bool,
    pub require_digit: bool,
    pub require_special: bool,
}

/// The plant's password requirements, for the "change your password" screen.
///
/// Any signed-in user may read them, including one who must change the password before anything
/// else (so `require_session!`, which refuses that state, is not used). They are the rules the user
/// is about to be held to, not a secret; the ageing and lock-out settings stay behind
/// `get_password_policy` (`adm.settings`).
#[tauri::command]
pub async fn get_password_requirements(state: State<'_, AppState>) -> AppResult<PasswordRequirements> {
    signed_in_whatever_the_password(state.inner()).await?;
    let policy = crate::commands::rbac::password_policy_settings(&state.db).await;
    Ok(PasswordRequirements {
        min_length: policy.min_length,
        require_uppercase: policy.require_uppercase,
        require_lowercase: policy.require_lowercase,
        require_digit: policy.require_digit,
        require_special: policy.require_special,
    })
}

/// Whether the change of a temporary password can reach the server now. The phone asks before it
/// changes the password: until the server took the change, nothing the person does leaves the phone.
///
/// For someone who must change their password only (the sync status and "sync now" are refused to
/// them). It changes nothing here; when the answer is not "reachable" the sync worker is asked to try
/// again at once, so that the next question finds a renewed activation or a restored connection.
#[tauri::command]
pub async fn check_password_change_connection(state: State<'_, AppState>) -> AppResult<ServerReach> {
    check_password_change_connection_impl(
        state.inner(),
        &transport::LicenseSyncAccess,
        env!("MAINTAFOX_CONTROL_PLANE_API_BASE_URL"),
    )
    .await
}

pub(crate) async fn check_password_change_connection_impl(
    state: &AppState,
    access: &dyn SyncAccessProvider,
    base_url: &str,
) -> AppResult<ServerReach> {
    // Like the change it prepares; and the worker is not woken while an update is installing.
    crate::updater::refuse_while_installing()?;
    let (_, session_db_id, stored) = signed_in_whatever_the_password(state).await?;
    if !stored.must_change_password {
        return Err(password_change_no_longer_required(state, &session_db_id).await);
    }
    let mut reach = ask_server(&state.db, access, base_url, REACH_TIMEOUTS).await?;
    if reach == ServerReach::Reachable {
        // The server answers, but the worker that would send the change is stopped.
        if let Some(reason) = state.sync_worker.status().blocker {
            reach = ServerReach::Blocked { reason };
        }
    }
    if reach != ServerReach::Reachable {
        state.sync_worker.send(SyncCommand::RunNow);
    }
    Ok(reach)
}

/// Whether the server accepted the signed-in person's own signing key on this device. Until it did
/// (a password just changed, a first sign-in), what they do waits here. Their own state only, and
/// never the key or its id.
#[tauri::command]
pub async fn get_own_key_state(state: State<'_, AppState>) -> AppResult<signing_keys::OwnKeyState> {
    get_own_key_state_impl(state.inner()).await
}

pub(crate) async fn get_own_key_state_impl(state: &AppState) -> AppResult<signing_keys::OwnKeyState> {
    let (user, _, _) = signed_in_whatever_the_password(state).await?;
    signing_keys::own_key_state(&state.db, i64::from(user.user_id)).await
}

// ═══════════════════════════════════════════════════════════════════════════════
// Password recovery contacts (pre-login, unauthenticated)
// ═══════════════════════════════════════════════════════════════════════════════

/// Public contact row for admin-assisted password recovery. No internal user ids.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct PasswordRecoveryContact {
    pub display_name: String,
    pub email: Option<String>,
    pub phone: Option<String>,
}

/// List active elevated administrators for the Forgot Password dialog.
///
/// Elevation matches `user_has_elevated_admin_access`: `is_admin = 1` or an active
/// Administrator / Superadmin role assignment. Callable without a session.
#[tauri::command]
pub async fn get_password_recovery_contacts(state: State<'_, AppState>) -> AppResult<Vec<PasswordRecoveryContact>> {
    query_password_recovery_contacts(&state.db).await
}

/// Query elevated admin contacts for password recovery (shared with unit tests).
pub(crate) async fn query_password_recovery_contacts(
    db: &sea_orm::DatabaseConnection,
) -> AppResult<Vec<PasswordRecoveryContact>> {
    // The same rule as elevated admin access (`auth::rbac`): administrators in force only.
    let now = crate::rbac::resolver::assignment_clock();
    let rows = db
        .query_all(sea_orm::Statement::from_sql_and_values(
            sea_orm::DbBackend::Sqlite,
            format!(
                "SELECT DISTINCT ua.username, ua.display_name, ua.email, ua.phone
                   FROM user_accounts ua
                  WHERE {}
                  ORDER BY COALESCE(ua.display_name, ua.username) COLLATE NOCASE",
                crate::auth::rbac::elevated_admin_sql()
            ),
            crate::rbac::resolver::permanent_binds(&now),
        ))
        .await?;

    let mut contacts = Vec::with_capacity(rows.len());
    for row in rows {
        let username: String = row.try_get("", "username").unwrap_or_default();
        let display_name: Option<String> = row.try_get("", "display_name").ok().flatten();
        let email: Option<String> = row
            .try_get::<Option<String>>("", "email")
            .ok()
            .flatten()
            .map(|e| e.trim().to_string())
            .filter(|e| !e.is_empty());
        let phone: Option<String> = row
            .try_get::<Option<String>>("", "phone")
            .ok()
            .flatten()
            .map(|p| p.trim().to_string())
            .filter(|p| !p.is_empty());

        let name = display_name
            .map(|d| d.trim().to_string())
            .filter(|d| !d.is_empty())
            .unwrap_or(username);

        if name.is_empty() {
            continue;
        }

        contacts.push(PasswordRecoveryContact {
            display_name: name,
            email,
            phone,
        });
    }

    Ok(contacts)
}

#[cfg(test)]
#[path = "auth_session_tests.rs"]
mod auth_session_tests;

#[cfg(test)]
mod password_recovery_contacts_tests {
    use sea_orm::{ConnectionTrait, Database, DbBackend, Statement};

    use super::{query_password_recovery_contacts, PasswordRecoveryContact};

    async fn setup_db() -> sea_orm::DatabaseConnection {
        let db = Database::connect("sqlite::memory:").await.expect("in-memory SQLite");
        db.execute(Statement::from_string(
            DbBackend::Sqlite,
            r"CREATE TABLE user_accounts (
                id INTEGER PRIMARY KEY,
                entity_sync_id TEXT,
                username TEXT NOT NULL,
                display_name TEXT,
                email TEXT,
                phone TEXT,
                is_admin INTEGER NOT NULL DEFAULT 0,
                is_active INTEGER NOT NULL DEFAULT 1,
                deleted_at TEXT
              );
              CREATE TABLE roles (
                id INTEGER PRIMARY KEY,
                entity_sync_id TEXT,
                name TEXT NOT NULL,
                deleted_at TEXT
              );
              CREATE TABLE user_scope_assignments (
                id INTEGER PRIMARY KEY,
                user_id INTEGER NOT NULL,
                role_id INTEGER NOT NULL,
                scope_type TEXT NOT NULL DEFAULT 'tenant',
                valid_from TEXT,
                valid_to TEXT,
                is_emergency INTEGER NOT NULL DEFAULT 0,
                emergency_expires_at TEXT,
                deleted_at TEXT
              );",
        ))
        .await
        .expect("schema");
        db
    }

    #[tokio::test]
    async fn includes_is_admin_flag_and_excludes_inactive() {
        let db = setup_db().await;
        db.execute(Statement::from_string(
            DbBackend::Sqlite,
            r"INSERT INTO user_accounts (id, entity_sync_id, username, display_name, email, phone, is_admin, is_active)
              VALUES
                (1, 'test-user-alice', 'alice', 'Alice Admin', 'alice@example.com', NULL, 1, 1),
                (2, 'test-user-bob', 'bob', 'Bob Inactive', 'bob@example.com', NULL, 1, 0),
                (3, 'test-user-carol', 'carol', 'Carol User', NULL, NULL, 0, 1);",
        ))
        .await
        .unwrap();

        let contacts = query_password_recovery_contacts(&db).await.unwrap();
        assert_eq!(contacts.len(), 1);
        assert_eq!(
            contacts[0],
            PasswordRecoveryContact {
                display_name: "Alice Admin".into(),
                email: Some("alice@example.com".into()),
                phone: None,
            }
        );
    }

    #[tokio::test]
    async fn includes_administrator_role_without_is_admin_flag() {
        let db = setup_db().await;
        db.execute(Statement::from_string(
            DbBackend::Sqlite,
            r"INSERT INTO user_accounts (id, entity_sync_id, username, display_name, email, phone, is_admin, is_active)
              VALUES (10, 'test-user-dave', 'dave', 'Dave RoleAdmin', NULL, '+33123456789', 0, 1);
              INSERT INTO roles (id, entity_sync_id, name) VALUES (1, 'test-role-administrator', 'Administrator');
              INSERT INTO user_scope_assignments (id, user_id, role_id) VALUES (1, 10, 1);
              INSERT INTO user_accounts (id, entity_sync_id, username, display_name, email, phone, is_admin, is_active)
              VALUES (11, 'test-user-erin', 'erin', 'Erin Emergency', NULL, NULL, 0, 1);
              INSERT INTO user_scope_assignments (id, user_id, role_id, is_emergency, emergency_expires_at)
              VALUES (2, 11, 1, 1, '2999-01-01T00:00:00Z');",
        ))
        .await
        .unwrap();

        // An emergency administrator is not a recovery contact (no lasting administration).
        let contacts = query_password_recovery_contacts(&db).await.unwrap();
        assert_eq!(contacts.len(), 1);
        assert_eq!(contacts[0].display_name, "Dave RoleAdmin");
        assert_eq!(contacts[0].phone.as_deref(), Some("+33123456789"));
        assert!(contacts[0].email.is_none());
    }

    #[tokio::test]
    async fn excludes_deleted_accounts_and_falls_back_to_username() {
        let db = setup_db().await;
        db.execute(Statement::from_string(
            DbBackend::Sqlite,
            r"INSERT INTO user_accounts (id, entity_sync_id, username, display_name, email, phone, is_admin, is_active, deleted_at)
              VALUES
                (1, 'test-user-gone', 'gone', 'Gone Admin', 'gone@example.com', NULL, 1, 1, '2026-01-01T00:00:00Z'),
                (2, 'test-user-nameless', 'nameless_admin', NULL, NULL, NULL, 1, 1, NULL);",
        ))
        .await
        .unwrap();

        let contacts = query_password_recovery_contacts(&db).await.unwrap();
        assert_eq!(contacts.len(), 1);
        assert_eq!(contacts[0].display_name, "nameless_admin");
        assert!(contacts[0].email.is_none());
        assert!(contacts[0].phone.is_none());
    }
}
