//! Session commands on a real in-memory database (`db::test_db::seeded`): the idle lock and the
//! activity report (AU-34); the account lockout of the unlock and step-up passwords (AU-37).

use chrono::{TimeDelta, Utc};
use sea_orm::{ConnectionTrait, DatabaseConnection, DbBackend, Statement};

use super::*;
use crate::auth::session_manager::{AuthenticatedUser, SessionTimeouts};

const PASSWORD: &str = "Correct-Pass-2026!";

async fn scalar_i64(db: &DatabaseConnection, sql: &str, values: Vec<sea_orm::Value>) -> i64 {
    db.query_one(Statement::from_sql_and_values(DbBackend::Sqlite, sql, values))
        .await
        .expect("query")
        .expect("row")
        .try_get::<i64>("", "v")
        .expect("decode")
}

/// An active, non-administrator account with a known password; returns its id.
async fn technician(db: &DatabaseConnection, username: &str) -> i32 {
    let now = Utc::now().to_rfc3339();
    let hash = password::hash_password(PASSWORD).expect("hash");
    db.execute(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        "INSERT INTO user_accounts \
         (entity_sync_id, username, identity_mode, password_hash, is_active, is_admin, \
          force_password_change, password_changed_at, failed_login_attempts, created_at, updated_at, row_version) \
         VALUES (?, ?, 'local', ?, 1, 0, 0, ?, 0, ?, ?, 1)",
        [
            format!("{username}-sync").into(),
            username.into(),
            hash.into(),
            now.clone().into(),
            now.clone().into(),
            now.into(),
        ],
    ))
    .await
    .expect("insert user");
    let id = scalar_i64(
        db,
        "SELECT id AS v FROM user_accounts WHERE username = ?",
        vec![username.into()],
    )
    .await;
    i32::try_from(id).expect("fits")
}

/// Signs `username` in on `state` (in memory and its `app_sessions` row), 10-minute idle policy.
async fn sign_in(state: &AppState, user_id: i32, username: &str) -> String {
    let user = AuthenticatedUser {
        user_id,
        username: username.into(),
        display_name: None,
        is_admin: false,
        force_password_change: false,
        tenant_id: "tenant-test".into(),
        token_tenant_id: "tenant-test".into(),
    };
    let mut guard = state.session.write().await;
    guard.create_session_with_timeouts(user, SessionTimeouts::from_policy(10, 600, 15));
    let current = guard.current.as_ref().expect("session");
    let (id, expires) = (current.session_db_id.clone(), current.expires_at.to_rfc3339());
    // Only the session row: sign-in's own reset of the failure count is not part of these tests
    // (sign-in refuses a locked-out account before it).
    session_manager::create_session_record(&state.db, &id, user_id, &expires)
        .await
        .expect("stored session");
    id
}

async fn set_last_activity(state: &AppState, minutes_ago: i64) {
    let mut guard = state.session.write().await;
    guard.current.as_mut().expect("session").last_activity_at = Utc::now() - TimeDelta::minutes(minutes_ago);
}

/// What every protected command (and so every background poll) runs first.
async fn protected_command(state: &AppState) -> AppResult<AuthenticatedUser> {
    Ok(crate::require_session!(state))
}

async fn is_locked(state: &AppState) -> bool {
    state.session.read().await.session_info().is_locked
}

#[tokio::test]
async fn touch_before_the_idle_deadline_extends_the_session() {
    let db = crate::db::test_db::seeded().await;
    let state = AppState::new(db.clone());
    let id = technician(&db, "touch_tech").await;
    sign_in(&state, id, "touch_tech").await;
    set_last_activity(&state, 9).await;

    let info = touch_session_impl(&state).await.expect("within the idle timeout");
    assert!(info.is_authenticated && !info.is_locked);
    assert_eq!(info.idle_timeout_minutes, Some(10));
    let last = chrono::DateTime::parse_from_rfc3339(info.last_activity_at.as_deref().expect("activity"))
        .expect("date")
        .with_timezone(&Utc);
    assert!(Utc::now() - last < TimeDelta::seconds(5), "activity moved to now");
}

#[tokio::test]
async fn touch_after_the_idle_deadline_is_refused_and_the_session_stays_locked() {
    let db = crate::db::test_db::seeded().await;
    let state = AppState::new(db.clone());
    let id = technician(&db, "sleep_tech").await;
    sign_in(&state, id, "sleep_tech").await;
    // The PC slept for 45 minutes; the first mouse move after waking sends a touch.
    set_last_activity(&state, 45).await;

    let refused = touch_session_impl(&state).await.unwrap_err();
    assert!(matches!(refused, AppError::SessionLocked(_)), "{refused:?}");
    assert!(is_locked(&state).await);
    // Further input does not reopen it either.
    assert!(matches!(
        touch_session_impl(&state).await.unwrap_err(),
        AppError::SessionLocked(_)
    ));
    assert!(is_locked(&state).await);
}

#[tokio::test]
async fn polls_do_not_keep_the_session_open() {
    let db = crate::db::test_db::seeded().await;
    let state = AppState::new(db.clone());
    let id = technician(&db, "poll_tech").await;
    sign_in(&state, id, "poll_tech").await;
    set_last_activity(&state, 9).await;
    let before = state.session.read().await.current.as_ref().unwrap().last_activity_at;

    // A protected command, as the notification / presence / statistics polls call them.
    for _ in 0..3 {
        protected_command(&state).await.expect("still open");
    }
    assert_eq!(
        state.session.read().await.current.as_ref().unwrap().last_activity_at,
        before,
        "polls do not move the activity time"
    );

    set_last_activity(&state, 11).await;
    let refused = protected_command(&state).await.unwrap_err();
    assert!(matches!(refused, AppError::SessionLocked(_)), "{refused:?}");
    assert!(is_locked(&state).await);
}

#[tokio::test]
async fn password_unlock_reopens_a_session_locked_after_its_deadline() {
    let db = crate::db::test_db::seeded().await;
    let state = AppState::new(db.clone());
    let id = technician(&db, "unlock_tech").await;
    sign_in(&state, id, "unlock_tech").await;
    set_last_activity(&state, 45).await;
    assert!(touch_session_impl(&state).await.is_err());

    let info = unlock_session_impl(
        &state,
        UnlockSessionRequest {
            password: PASSWORD.into(),
        },
    )
    .await
    .expect("right password");
    assert!(info.is_authenticated && !info.is_locked);
    touch_session_impl(&state)
        .await
        .expect("open again: input counts again");
}

// ── AU-37: the unlock and step-up passwords under the sign-in lockout ────────────

async fn failed_attempts(db: &DatabaseConnection, user_id: i32) -> i64 {
    scalar_i64(
        db,
        "SELECT failed_login_attempts AS v FROM user_accounts WHERE id = ?",
        vec![user_id.into()],
    )
    .await
}

async fn locked_out(db: &DatabaseConnection, user_id: i32) -> bool {
    scalar_i64(
        db,
        "SELECT COUNT(*) AS v FROM user_accounts WHERE id = ? AND locked_until IS NOT NULL",
        vec![user_id.into()],
    )
    .await
        == 1
}

async fn session_revoked(db: &DatabaseConnection, session_id: &str) -> bool {
    scalar_i64(
        db,
        "SELECT is_revoked AS v FROM app_sessions WHERE id = ?",
        vec![session_id.into()],
    )
    .await
        == 1
}

/// The lockout ends: the stored lock end is moved into the past.
async fn lockout_ends(db: &DatabaseConnection, user_id: i32) {
    db.execute(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        "UPDATE user_accounts SET locked_until = '2000-01-01T00:00:00Z' WHERE id = ?",
        [user_id.into()],
    ))
    .await
    .expect("unlock account");
}

async fn unlock(state: &AppState, password: &str) -> AppResult<session_manager::SessionInfo> {
    unlock_session_impl(
        state,
        UnlockSessionRequest {
            password: password.into(),
        },
    )
    .await
}

async fn step_up(state: &AppState, password: &str) -> AppResult<crate::commands::rbac::StepUpResponse> {
    crate::commands::rbac::verify_step_up_impl(
        state,
        crate::commands::rbac::StepUpRequest {
            password: password.into(),
        },
    )
    .await
}

async fn max_attempts(db: &DatabaseConnection) -> i32 {
    let max = crate::auth::lockout::LockoutPolicy::load(db).await.max_attempts;
    assert!(max >= 2, "the policy allows a few attempts ({max})");
    max
}

#[tokio::test]
async fn wrong_unlock_passwords_lock_the_account_and_end_the_session() {
    let db = crate::db::test_db::seeded().await;
    let state = AppState::new(db.clone());
    let id = technician(&db, "unlock_lockout").await;
    let session_id = sign_in(&state, id, "unlock_lockout").await;
    set_last_activity(&state, 45).await;
    let max = max_attempts(&db).await;

    for attempt in 1..max {
        let refused = unlock(&state, "wrong-password").await.unwrap_err();
        assert!(matches!(refused, AppError::Auth(_)), "attempt {attempt}: {refused:?}");
        assert!(state.session.read().await.current.is_some(), "still locked, not ended");
    }
    let refused = unlock(&state, "wrong-password").await.unwrap_err();
    assert!(matches!(refused, AppError::AccountLocked { .. }), "{refused:?}");
    assert!(locked_out(&db, id).await);
    assert!(state.session.read().await.current.is_none(), "the session ended");
    assert!(session_revoked(&db, &session_id).await, "its stored row is closed");

    // The right password is refused too while the lockout lasts (a session still open on the
    // account, e.g. one opened before the lockout).
    sign_in(&state, id, "unlock_lockout").await;
    set_last_activity(&state, 45).await;
    let refused = unlock(&state, PASSWORD).await.unwrap_err();
    assert!(matches!(refused, AppError::AccountLocked { .. }), "{refused:?}");
    assert!(state.session.read().await.current.is_none());

    // Once it ends, the right password unlocks and the count starts afresh.
    lockout_ends(&db, id).await;
    sign_in(&state, id, "unlock_lockout").await;
    set_last_activity(&state, 45).await;
    let info = unlock(&state, PASSWORD).await.expect("lockout over");
    assert!(info.is_authenticated && !info.is_locked);
    assert_eq!(failed_attempts(&db, id).await, 0);
    assert!(!locked_out(&db, id).await);
}

#[tokio::test]
async fn wrong_step_up_passwords_lock_the_account_and_end_the_session() {
    let db = crate::db::test_db::seeded().await;
    let state = AppState::new(db.clone());
    let id = technician(&db, "stepup_lockout").await;
    let session_id = sign_in(&state, id, "stepup_lockout").await;
    let max = max_attempts(&db).await;

    for attempt in 1..max {
        let refused = step_up(&state, "wrong-password").await.unwrap_err();
        assert!(matches!(refused, AppError::Auth(_)), "attempt {attempt}: {refused:?}");
    }
    let refused = step_up(&state, "wrong-password").await.unwrap_err();
    assert!(matches!(refused, AppError::AccountLocked { .. }), "{refused:?}");
    assert!(state.session.read().await.current.is_none(), "the session ended");
    assert!(session_revoked(&db, &session_id).await);

    sign_in(&state, id, "stepup_lockout").await;
    let refused = step_up(&state, PASSWORD).await.unwrap_err();
    assert!(matches!(refused, AppError::AccountLocked { .. }), "{refused:?}");
    assert!(state.session.read().await.current.is_none());

    lockout_ends(&db, id).await;
    sign_in(&state, id, "stepup_lockout").await;
    step_up(&state, PASSWORD).await.expect("lockout over");
    assert!(state.session.read().await.is_step_up_valid());
    assert_eq!(failed_attempts(&db, id).await, 0);
}

#[tokio::test]
async fn a_right_password_resets_the_failure_count() {
    let db = crate::db::test_db::seeded().await;
    let state = AppState::new(db.clone());
    let id = technician(&db, "reset_count").await;
    sign_in(&state, id, "reset_count").await;
    let max = max_attempts(&db).await;

    for _ in 1..max {
        assert!(step_up(&state, "wrong-password").await.is_err());
    }
    assert_eq!(failed_attempts(&db, id).await, i64::from(max - 1));
    step_up(&state, PASSWORD).await.expect("right password");
    assert_eq!(failed_attempts(&db, id).await, 0);

    // Unlock and step-up share the count, as sign-in does: max - 1 more failures still pass.
    set_last_activity(&state, 45).await;
    for _ in 1..max {
        assert!(matches!(unlock(&state, "wrong-password").await, Err(AppError::Auth(_))));
    }
    assert!(!locked_out(&db, id).await);
    unlock(&state, PASSWORD).await.expect("right password");
    assert_eq!(failed_attempts(&db, id).await, 0);
}

// ── Review follow-up: recording the idle lock gives no new PIN tries ──────────

async fn set_user_pin(db: &DatabaseConnection, user_id: i32, pin_value: &str) {
    let hash = pin::hash_pin(pin_value).expect("pin hash");
    db.execute(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        "UPDATE user_accounts SET pin_hash = ? WHERE id = ?",
        [hash.into(), user_id.into()],
    ))
    .await
    .expect("set pin");
}

async fn pin_unlock(state: &AppState, pin_value: &str) -> AppResult<session_manager::SessionInfo> {
    unlock_session_with_pin_impl(state, PinUnlockInput { pin: pin_value.into() }).await
}

#[tokio::test]
async fn a_protected_call_after_three_wrong_pins_does_not_give_more_pin_tries() {
    let db = crate::db::test_db::seeded().await;
    let state = AppState::new(db.clone());
    let id = technician(&db, "pin_tech").await;
    sign_in(&state, id, "pin_tech").await;
    set_user_pin(&db, id, "4321").await;
    // Locked by time only: nothing has recorded the lock yet.
    set_last_activity(&state, 45).await;
    assert!(!state.session.read().await.current.as_ref().unwrap().is_locked);

    assert!(matches!(pin_unlock(&state, "1111").await, Err(AppError::Auth(_))));
    assert!(matches!(pin_unlock(&state, "2222").await, Err(AppError::Auth(_))));
    assert!(matches!(pin_unlock(&state, "3333").await, Err(AppError::PinDisabled)));

    // A background poll records the lock.
    assert!(matches!(
        protected_command(&state).await.unwrap_err(),
        AppError::SessionLocked(_)
    ));
    assert!(state.session.read().await.current.as_ref().unwrap().is_locked);

    // PIN unlock stays disabled, even with the right PIN: the password is required.
    assert!(matches!(pin_unlock(&state, "4321").await, Err(AppError::PinDisabled)));
    unlock(&state, PASSWORD).await.expect("password unlock");
}

// ── Every password check inside a session counts toward the lockout ───────────

async fn set_pin_with(state: &AppState, password: &str) -> AppResult<()> {
    set_pin_impl(
        state,
        SetPinInput {
            current_password: password.into(),
            new_pin: "2468".into(),
        },
    )
    .await
}

#[tokio::test]
async fn wrong_passwords_when_setting_the_pin_lock_the_account_and_end_the_session() {
    let db = crate::db::test_db::seeded().await;
    let state = AppState::new(db.clone());
    let id = technician(&db, "pin_setup").await;
    let session_id = sign_in(&state, id, "pin_setup").await;
    let max = max_attempts(&db).await;

    // A right password resets the count.
    for _ in 1..max {
        assert!(matches!(
            set_pin_with(&state, "wrong-password").await,
            Err(AppError::Auth(_))
        ));
    }
    set_pin_with(&state, PASSWORD).await.expect("right password");
    assert_eq!(failed_attempts(&db, id).await, 0);

    for attempt in 1..max {
        let refused = set_pin_with(&state, "wrong-password").await.unwrap_err();
        assert!(matches!(refused, AppError::Auth(_)), "attempt {attempt}: {refused:?}");
    }
    let refused = set_pin_with(&state, "wrong-password").await.unwrap_err();
    assert!(matches!(refused, AppError::AccountLocked { .. }), "{refused:?}");
    assert!(state.session.read().await.current.is_none(), "the session ended");
    assert!(session_revoked(&db, &session_id).await);

    // Removing the PIN from a session still open meanwhile is refused too.
    sign_in(&state, id, "pin_setup").await;
    let refused = clear_pin_impl(
        &state,
        ClearPinInput {
            current_password: PASSWORD.into(),
        },
    )
    .await
    .unwrap_err();
    assert!(matches!(refused, AppError::AccountLocked { .. }), "{refused:?}");
    assert!(state.session.read().await.current.is_none());
}

#[tokio::test]
async fn wrong_current_passwords_at_password_change_lock_the_account() {
    let db = crate::db::test_db::seeded().await;
    let state = AppState::new(db.clone());
    let id = technician(&db, "pw_change").await;
    sign_in(&state, id, "pw_change").await;
    let max = max_attempts(&db).await;
    let change = |current: &'static str| crate::commands::profile::ChangePasswordPayload {
        current_password: current.into(),
        new_password: "Nouveau-Mot-2026!".into(),
    };

    for attempt in 1..max {
        let refused = crate::commands::profile::change_password_impl(&state, change("wrong-password"))
            .await
            .unwrap_err();
        assert!(matches!(refused, AppError::Auth(_)), "attempt {attempt}: {refused:?}");
    }
    let refused = crate::commands::profile::change_password_impl(&state, change("wrong-password"))
        .await
        .unwrap_err();
    assert!(matches!(refused, AppError::AccountLocked { .. }), "{refused:?}");
    assert!(state.session.read().await.current.is_none(), "the session ended");
}

// ── AU-109: no sign-in or unlock while an update is being installed ──────────────

/// What a refused attempt must leave untouched: audit rows, stored sessions, the failure count.
async fn written(db: &DatabaseConnection, user_id: i32) -> (i64, i64, i64) {
    (
        scalar_i64(db, "SELECT COUNT(*) AS v FROM audit_events", vec![]).await,
        scalar_i64(db, "SELECT COUNT(*) AS v FROM app_sessions", vec![]).await,
        failed_attempts(db, user_id).await,
    )
}

fn login_request(username: &str, password: &str) -> LoginRequest {
    LoginRequest {
        username: username.into(),
        password: password.into(),
    }
}

fn is_update_refusal(err: &AppError) -> bool {
    matches!(err, AppError::UpdateInProgress(m) if m.starts_with("AUTH_UPDATE_IN_PROGRESS"))
}

#[tokio::test]
async fn sign_in_is_refused_while_an_update_installs_and_nothing_is_written() {
    use std::sync::atomic::AtomicBool;
    static BARRIER: AtomicBool = AtomicBool::new(true);
    let db = crate::db::test_db::seeded().await;
    let state = AppState::new(db.clone());
    let id = technician(&db, "update_sign_in").await;
    let before = written(&db, id).await;

    for password in ["wrong-password", PASSWORD] {
        let refused = login_impl(&state, login_request("update_sign_in", password), &BARRIER)
            .await
            .unwrap_err();
        assert!(is_update_refusal(&refused), "{password}: {refused:?}");
        assert_eq!(
            serde_json::to_value(&refused).unwrap()["code"],
            "AUTH_UPDATE_IN_PROGRESS"
        );
    }
    assert!(state.session.read().await.current.is_none(), "no session opened");
    assert_eq!(
        written(&db, id).await,
        before,
        "no audit row, stored session or failed attempt"
    );
}

#[tokio::test]
async fn sign_in_is_checked_as_before_when_no_update_installs() {
    use std::sync::atomic::AtomicBool;
    static BARRIER: AtomicBool = AtomicBool::new(false);
    let db = crate::db::test_db::seeded().await;
    let state = AppState::new(db.clone());
    let id = technician(&db, "no_update_sign_in").await;

    let refused = login_impl(&state, login_request("no_update_sign_in", "wrong-password"), &BARRIER)
        .await
        .unwrap_err();
    assert!(matches!(refused, AppError::Auth(_)), "{refused:?}");
    assert_eq!(
        failed_attempts(&db, id).await,
        1,
        "the wrong password is counted as before"
    );
    if let Err(err) = login_impl(&state, login_request("no_update_sign_in", PASSWORD), &BARRIER).await {
        assert!(!is_update_refusal(&err), "{err:?}");
    }
}

#[tokio::test]
async fn unlock_is_refused_while_an_update_installs_and_nothing_is_written() {
    use std::sync::atomic::{AtomicBool, Ordering};
    static BARRIER: AtomicBool = AtomicBool::new(true);
    let db = crate::db::test_db::seeded().await;
    let state = AppState::new(db.clone());
    let id = technician(&db, "update_unlock").await;
    let session_id = sign_in(&state, id, "update_unlock").await;
    set_user_pin(&db, id, "4321").await;
    set_last_activity(&state, 45).await;
    assert!(touch_session_impl(&state).await.is_err(), "locked by the idle deadline");
    let before = written(&db, id).await;

    for password in ["wrong-password", PASSWORD] {
        let refused = unlock_session_under(
            &state,
            UnlockSessionRequest {
                password: password.into(),
            },
            &BARRIER,
        )
        .await
        .unwrap_err();
        assert!(is_update_refusal(&refused), "password {password}: {refused:?}");
    }
    for pin_value in ["1111", "4321"] {
        let refused = unlock_session_with_pin_under(&state, PinUnlockInput { pin: pin_value.into() }, &BARRIER)
            .await
            .unwrap_err();
        assert!(is_update_refusal(&refused), "PIN {pin_value}: {refused:?}");
    }
    {
        let guard = state.session.read().await;
        let session = guard.current.as_ref().expect("the session is kept");
        assert!(guard.session_info().is_locked, "still locked");
        assert_eq!(session.pin_failed_attempts, 0, "no PIN attempt used up");
    }
    assert_eq!(
        written(&db, id).await,
        before,
        "no audit row, stored session or failed attempt"
    );
    assert!(!session_revoked(&db, &session_id).await);

    // The restart did not come (the install stopped): unlocking works again.
    BARRIER.store(false, Ordering::SeqCst);
    let info = unlock_session_under(
        &state,
        UnlockSessionRequest {
            password: PASSWORD.into(),
        },
        &BARRIER,
    )
    .await
    .expect("unlock once the barrier is down");
    assert!(info.is_authenticated && !info.is_locked);
}

/// Signing out is never blocked by an update: it does not read the barrier, so it ends the session
/// (one audit row) while sign-in and unlock are refused.
#[tokio::test]
async fn sign_out_still_works_while_an_update_installs() {
    use std::sync::atomic::AtomicBool;
    static BARRIER: AtomicBool = AtomicBool::new(true);
    let db = crate::db::test_db::seeded().await;
    let state = AppState::new(db.clone());
    let id = technician(&db, "update_sign_out").await;
    sign_in(&state, id, "update_sign_out").await;
    set_last_activity(&state, 45).await;
    assert!(unlock_session_under(
        &state,
        UnlockSessionRequest {
            password: PASSWORD.into(),
        },
        &BARRIER,
    )
    .await
    .is_err_and(|e| is_update_refusal(&e)));
    let audits = scalar_i64(&db, "SELECT COUNT(*) AS v FROM audit_events", vec![]).await;

    logout_impl(&state).await.expect("sign-out");
    assert!(state.session.read().await.current.is_none(), "the session ended");
    assert_eq!(
        scalar_i64(&db, "SELECT COUNT(*) AS v FROM audit_events", vec![]).await,
        audits + 1,
        "its one audit row"
    );
    assert!(login_impl(&state, login_request("update_sign_out", PASSWORD), &BARRIER)
        .await
        .is_err_and(|e| is_update_refusal(&e)));
}

/// The audits that name the person at the start and end of their session are written while their
/// session captures their changes, so they travel as that person's signed changes: the device
/// trusted at a first sign-in (written once the signing session has started) and the sign-out
/// (written before it ends). Written outside it, they named someone who did not sign them and the
/// sync server refused them (`author_not_signer` on `actor_sync_id`, a PC joining the plant).
#[tokio::test]
async fn device_trust_and_sign_out_audits_are_the_signed_in_persons_changes() {
    let db = crate::sync::test_support::started_db().await;
    let state = AppState::new(db.clone());
    let id = technician(&db, "signed_audit_tech").await;
    let session_id = sign_in(&state, id, "signed_audit_tech").await;
    crate::sync::capture::set_capture_actor(
        &db,
        Some(&crate::sync::capture::CaptureActor {
            user_sync_id: "signed_audit_tech-sync",
            user_id: i64::from(id),
            session_id: &session_id,
            expires_at: Utc::now() + TimeDelta::hours(1),
        }),
    )
    .await
    .expect("the session captures this person's changes");

    audit_device_trusted(&db, id, "fingerprint-signed-audit").await;
    logout_impl(&state).await.expect("sign-out");

    for action in ["device.trust_registered", "logout"] {
        let makers: Vec<Option<String>> = db
            .query_all(Statement::from_sql_and_values(
                DbBackend::Sqlite,
                "SELECT maker_user_sync_id AS v FROM sync_outbox
                  WHERE entity_type = 'audit_events' AND json_extract(payload_json, '$.action_code') = ?",
                [action.into()],
            ))
            .await
            .expect("outbox")
            .iter()
            .map(|r| r.try_get::<Option<String>>("", "v").expect("maker"))
            .collect();
        assert_eq!(
            makers,
            vec![Some("signed_audit_tech-sync".to_string())],
            "{action}: sent once, as the signed-in person's change"
        );
    }
}

// ── Per-user signing across the user's own password change (sync-signing-design.md §6) ──────

const NEW_PASSWORD: &str = "Nouveau-Mot-2026!";

/// `username` signed in with a held signing key, their changes captured as theirs. Returns the
/// account's id, its sync id and the key's id.
async fn sign_in_with_key(state: &AppState, username: &str, forced: bool, enrolled: bool) -> (i32, String, String) {
    use crate::auth::signing_keys;
    let db = &state.db;
    let id = technician(db, username).await;
    db.execute(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        "UPDATE user_accounts SET force_password_change = ? WHERE id = ?",
        [i64::from(forced).into(), id.into()],
    ))
    .await
    .expect("forced change");
    let sync_id = format!("{username}-sync");
    let key = signing_keys::unlock_or_create(db, i64::from(id), &sync_id, PASSWORD, &stored_hash(db, id).await)
        .await
        .expect("key");
    let key_id = key.key_id().to_string();
    if enrolled {
        signing_keys::mark_enrolled(db, &key_id).await.expect("enrolled");
    }
    let session_id = sign_in(state, id, username).await;
    let expires_at = Utc::now() + TimeDelta::hours(1);
    signing_keys::hold_session_key(key, expires_at);
    crate::sync::capture::set_capture_actor(
        db,
        Some(&crate::sync::capture::CaptureActor {
            user_sync_id: &sync_id,
            user_id: i64::from(id),
            session_id: &session_id,
            expires_at,
        }),
    )
    .await
    .expect("capture");
    (id, sync_id, key_id)
}

async fn stored_hash(db: &DatabaseConnection, user_id: i32) -> String {
    db.query_one(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        "SELECT password_hash AS v FROM user_accounts WHERE id = ?",
        [user_id.into()],
    ))
    .await
    .expect("query")
    .expect("row")
    .try_get::<String>("", "v")
    .expect("hash")
}

/// The user's audits and account changes in sending order, each with the key that signed it.
async fn signed_changes(db: &DatabaseConnection, sync_id: &str) -> Vec<(String, Option<String>)> {
    crate::sync::capture::drain_capture_journal(db).await.expect("drain");
    crate::sync::signing::sign_pending_items(db, "tenant-test")
        .await
        .expect("sign");
    db.query_all(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        "SELECT entity_type, json_extract(signatures_json, '$[0].key_id') AS key_id FROM sync_outbox
          WHERE maker_user_sync_id = ? AND entity_type IN ('audit_events', 'user_accounts') ORDER BY id",
        [sync_id.into()],
    ))
    .await
    .expect("outbox")
    .iter()
    .map(|r| {
        (
            r.try_get::<String>("", "entity_type").expect("type"),
            r.try_get::<Option<String>>("", "key_id").expect("key"),
        )
    })
    .collect()
}

/// The user changes their password in the session, from the forced screen or their profile.
async fn change_own_password(state: &AppState, forced: bool) {
    try_change_own_password(state, forced).await.expect("own change");
}

async fn try_change_own_password(state: &AppState, forced: bool) -> AppResult<()> {
    if forced {
        let payload = ForceChangePasswordRequest {
            new_password: NEW_PASSWORD.into(),
        };
        force_change_password_impl(state, payload).await.map(|_| ())
    } else {
        let payload = crate::commands::profile::ChangePasswordPayload {
            current_password: PASSWORD.into(),
            new_password: NEW_PASSWORD.into(),
        };
        crate::commands::profile::change_password_impl(state, payload).await
    }
}

fn asks_to_sign_in_again(result: &AppResult<()>) -> bool {
    matches!(result, Err(AppError::ValidationFailed(errors))
        if errors.iter().any(|e| e.starts_with("GATE_AUTH_PASSWORD_CHANGE_SIGN_IN_AGAIN:")))
}

/// The server revokes the user's keys from their password change on. What they did before, and the
/// change itself, are signed with the key they had; what the same session does next (here the audit
/// of the change) is never signed with it and waits for the new key, already bound to the new
/// password. Before, that key kept signing and the server refused everything until a new sign-in.
#[tokio::test]
async fn a_password_change_hands_the_session_over_to_a_new_signing_key() {
    use crate::auth::signing_keys;
    for forced in [true, false] {
        let db = crate::sync::test_support::started_db().await;
        crate::commands::product_license::record_activation_claim_for_tests(&db, "tenant-test", "fp-1", "token-1")
            .await
            .expect("activation claim");
        let state = AppState::new(db.clone());
        let (id, sync_id, old) = sign_in_with_key(&state, "handover_tech", forced, true).await;
        // Still in the capture journal when the password changes.
        audit_device_trusted(&db, id, "fingerprint-handover").await;

        change_own_password(&state, forced).await;

        let new = signing_keys::held_key(&sync_id).expect("held").key_id().to_string();
        assert_ne!(new, old, "forced: {forced}");
        let audit = || "audit_events".to_string();
        let account = || "user_accounts".to_string();
        assert_eq!(
            signed_changes(&db, &sync_id).await,
            vec![
                (audit(), Some(old.clone())),
                (account(), Some(old.clone())),
                (audit(), None)
            ],
            "forced: {forced}"
        );
        // The server accepts the change, then the new key.
        db.execute_unprepared("UPDATE sync_outbox SET status = 'acked' WHERE entity_type = 'user_accounts'")
            .await
            .expect("accepted");
        signing_keys::mark_enrolled(&db, &new).await.expect("enrolled");
        assert_eq!(
            signed_changes(&db, &sync_id).await.last(),
            Some(&(audit(), Some(new.clone()))),
            "forced: {forced}"
        );

        // The next sign-in unlocks that same key with the new password.
        let hash = stored_hash(&db, id).await;
        let again = signing_keys::unlock_or_create(&db, i64::from(id), &sync_id, NEW_PASSWORD, &hash)
            .await
            .expect("unlock");
        assert_eq!(again.key_id(), new);
        signing_keys::release_session_keys();
    }
}

/// The key was not enrolled yet when the password changed: the change is signed with it all the
/// same (the server can still learn it: it holds the old password until the change arrives).
#[tokio::test]
async fn a_password_change_is_signed_with_a_key_not_enrolled_yet() {
    for forced in [true, false] {
        let db = crate::sync::test_support::started_db().await;
        let state = AppState::new(db.clone());
        let (_, sync_id, old) = sign_in_with_key(&state, "early_tech", forced, false).await;
        change_own_password(&state, forced).await;
        assert_eq!(
            signed_changes(&db, &sync_id).await,
            vec![
                ("user_accounts".to_string(), Some(old)),
                ("audit_events".to_string(), None)
            ],
            "forced: {forced}"
        );
        crate::auth::signing_keys::release_session_keys();
    }
}

/// The same password typed as the new one is refused on both screens, and nothing changes: neither
/// the stored password, nor the duty to change it, nor the signing key. On the profile screen it is
/// refused only once the current password is proved.
#[tokio::test]
async fn a_password_change_to_the_same_password_is_refused() {
    use crate::auth::signing_keys;
    let unchanged = |result: AppResult<()>| match result {
        Err(AppError::ValidationFailed(errors)) => {
            errors.iter().any(|e| e.starts_with("GATE_AUTH_PASSWORD_UNCHANGED:"))
        }
        _ => false,
    };
    for forced in [true, false] {
        let db = crate::sync::test_support::started_db().await;
        let state = AppState::new(db.clone());
        let (id, sync_id, key) = sign_in_with_key(&state, "same_tech", forced, true).await;
        let hash = stored_hash(&db, id).await;
        let result = if forced {
            let payload = ForceChangePasswordRequest {
                new_password: PASSWORD.into(),
            };
            force_change_password_impl(&state, payload).await.map(|_| ())
        } else {
            let payload = |current: &str| crate::commands::profile::ChangePasswordPayload {
                current_password: current.into(),
                new_password: PASSWORD.into(),
            };
            let guess = crate::commands::profile::change_password_impl(&state, payload("wrong-password")).await;
            assert!(matches!(guess, Err(AppError::Auth(_))), "{guess:?}");
            crate::commands::profile::change_password_impl(&state, payload(PASSWORD)).await
        };
        assert!(unchanged(result), "forced: {forced}");
        assert_eq!(stored_hash(&db, id).await, hash, "forced: {forced}");
        assert_eq!(
            scalar_i64(
                &db,
                "SELECT force_password_change AS v FROM user_accounts WHERE id = ?",
                vec![id.into()],
            )
            .await,
            i64::from(forced)
        );
        assert_eq!(signing_keys::held_key(&sync_id).expect("held").key_id(), key);
        signing_keys::release_session_keys();
    }
}

/// The server revoked the key of the open session (account disabled then enabled again on another
/// PC): a password change signed with it would be refused, and block the user's later work here. Both
/// screens refuse it and nothing changes; after a new sign-in, whose key is a new one, it goes through.
#[tokio::test]
async fn a_password_change_with_a_revoked_signing_key_asks_to_sign_in_again() {
    use crate::auth::signing_keys;
    for forced in [true, false] {
        let db = crate::sync::test_support::started_db().await;
        let state = AppState::new(db.clone());
        let (id, sync_id, key) = sign_in_with_key(&state, "spent_tech", forced, true).await;
        db.execute(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "INSERT INTO sync_inbox (server_batch_id, checkpoint_token, entity_type, entity_sync_id, operation,
                 row_version, payload_json, payload_hash, apply_status)
             VALUES ('batch-1', 'v2.test.1', 'user_signing_keys', ?, 'upsert', 2,
                 '{\"revoked_at\":\"2026-02-01T00:00:00.000Z\"}', 'hash', 'deferred')",
            [key.clone().into()],
        ))
        .await
        .expect("revoked");
        let hash = stored_hash(&db, id).await;
        let changes = signed_changes(&db, &sync_id).await;

        let refused = try_change_own_password(&state, forced).await;
        assert!(asks_to_sign_in_again(&refused), "forced: {forced}: {refused:?}");
        assert_eq!(stored_hash(&db, id).await, hash, "forced: {forced}");
        assert_eq!(signed_changes(&db, &sync_id).await, changes, "forced: {forced}");
        assert_eq!(signing_keys::held_key(&sync_id).expect("held").key_id(), key);

        let again = signing_keys::unlock_or_create(&db, i64::from(id), &sync_id, PASSWORD, &hash)
            .await
            .expect("sign in again");
        assert_ne!(again.key_id(), key);
        signing_keys::hold_session_key(again, Utc::now() + TimeDelta::hours(1));
        change_own_password(&state, forced).await;
        assert_ne!(stored_hash(&db, id).await, hash, "forced: {forced}");
        signing_keys::release_session_keys();
    }
}

/// A password changed while the server does not know the key it replaces (first day, or no server
/// yet), then a sign-out: the next sign-in, with the new password, still has the former one to enrol
/// that key with. On the forced screen, which does not ask it, it is the one typed at sign-in. Both
/// passwords are in memory only while the session lasts.
#[tokio::test]
async fn the_password_replaced_on_the_first_day_is_kept_for_the_next_sign_in() {
    use crate::auth::signing_keys;
    let session_end = || Utc::now() + TimeDelta::hours(1);
    for forced in [true, false] {
        // Not activated: the enrolments reach no server.
        let db = crate::sync::test_support::started_db().await;
        let state = AppState::new(db.clone());
        let id = technician(&db, "first_day").await;
        let sync_id = "first_day-sync";
        db.execute(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "UPDATE user_accounts SET force_password_change = ? WHERE id = ?",
            [i64::from(forced).into(), id.into()],
        ))
        .await
        .expect("forced change");
        let session_id = sign_in(&state, id, "first_day").await;
        let hash = stored_hash(&db, id).await;
        start_signing_session(&db, id, PASSWORD, &hash, &session_id, session_end(), forced)
            .await
            .expect("first sign-in");
        assert_eq!(signing_keys::held_typed_password(sync_id).is_some(), forced);
        let first = signing_keys::held_key(sync_id).expect("held").key_id().to_string();

        change_own_password(&state, forced).await;
        assert!(signing_keys::held_typed_password(sync_id).is_none(), "forced: {forced}");
        let last_work = {
            let session = state.session.read().await;
            LastWork::take_from(&session)
        };
        crate::sync::signing::end_signing_session(&db, last_work)
            .await
            .expect("sign out");

        let session_id = sign_in(&state, id, "first_day").await;
        let hash = stored_hash(&db, id).await;
        start_signing_session(&db, id, NEW_PASSWORD, &hash, &session_id, session_end(), false)
            .await
            .expect("second sign-in");
        // By the sign-in itself, in the background.
        let taken_up = || signing_keys::held_keys(sync_id).iter().any(|key| key.key_id() == first);
        for _ in 0..600 {
            if taken_up() {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        }
        assert!(
            taken_up(),
            "forced: {forced}: the sign-in takes the replaced key up again"
        );
        let restored = crate::sync::signing::restore_replaced_keys(&db, i64::from(id), sync_id, NEW_PASSWORD)
            .await
            .expect("restore");
        assert_eq!(restored.len(), 1, "forced: {forced}");
        assert_eq!(
            (restored[0].0.key_id(), restored[0].1.as_str()),
            (first.as_str(), PASSWORD),
            "forced: {forced}"
        );
        signing_keys::release_session_keys();
    }
}

/// The typed password is held for the forced change only while the server does not know the key.
#[tokio::test]
async fn the_typed_password_is_not_held_for_a_key_the_server_knows() {
    use crate::auth::signing_keys;
    let db = crate::sync::test_support::started_db().await;
    let state = AppState::new(db.clone());
    let (id, sync_id, key) = sign_in_with_key(&state, "known_key", true, true).await;
    let session_id = sign_in(&state, id, "known_key").await;
    let hash = stored_hash(&db, id).await;
    let session_end = Utc::now() + TimeDelta::hours(1);
    start_signing_session(&db, id, PASSWORD, &hash, &session_id, session_end, true)
        .await
        .expect("sign-in");
    assert_eq!(signing_keys::held_key(&sync_id).expect("held").key_id(), key);
    assert!(signing_keys::held_typed_password(&sync_id).is_none());
    signing_keys::release_session_keys();
}

/// `username` signed in on an activated PC, where their key could not be unlocked: they have one, the
/// session does not hold it. As [`sign_in_with_key`].
async fn sign_in_without_the_key(state: &AppState, username: &str, forced: bool) -> (i32, String, String) {
    crate::commands::product_license::record_activation_claim_for_tests(&state.db, "tenant-test", "fp-1", "token-1")
        .await
        .expect("activation claim");
    let signed_in = sign_in_with_key(state, username, forced, false).await;
    crate::auth::signing_keys::release_session_keys();
    signed_in
}

/// A password change of a session without its key is refused, with nothing written, when a new sign-in
/// gives the key. Also when the stored key never opens again: that sign-in replaces it, and the change
/// goes through.
#[tokio::test]
async fn a_password_change_without_the_session_key_asks_to_sign_in_again() {
    use crate::auth::signing_keys;
    for forced in [true, false] {
        let db = crate::sync::test_support::started_db().await;
        let state = AppState::new(db.clone());
        let (id, sync_id, key) = sign_in_without_the_key(&state, "missed_key", forced).await;
        db.execute_unprepared("UPDATE user_signing_keys_local SET wrapped_private_key = x'00'")
            .await
            .expect("never opens again");
        let hash = stored_hash(&db, id).await;
        let changes = signed_changes(&db, &sync_id).await;

        let refused = try_change_own_password(&state, forced).await;
        assert!(asks_to_sign_in_again(&refused), "forced: {forced}: {refused:?}");
        assert_eq!(stored_hash(&db, id).await, hash, "forced: {forced}");
        assert_eq!(signed_changes(&db, &sync_id).await, changes, "forced: {forced}");
        let stored = signing_keys::current_local_key(&db, i64::from(id))
            .await
            .expect("read")
            .expect("key");
        assert_eq!(stored.key_id, key, "forced: {forced}");
        assert_eq!(
            scalar_i64(&db, "SELECT COUNT(*) AS v FROM user_signing_keys_local", vec![]).await,
            1,
            "forced: {forced}"
        );

        let again = signing_keys::unlock_or_create(&db, i64::from(id), &sync_id, PASSWORD, &hash)
            .await
            .expect("sign in again");
        assert_ne!(again.key_id(), key);
        signing_keys::hold_session_key(again, Utc::now() + TimeDelta::hours(1));
        change_own_password(&state, forced).await;
        assert_ne!(stored_hash(&db, id).await, hash, "forced: {forced}");
        signing_keys::release_session_keys();
    }
}

/// The same when the sign-in could not store any key: a new one would create it.
#[tokio::test]
async fn a_password_change_without_any_stored_key_asks_to_sign_in_again() {
    let db = crate::sync::test_support::started_db().await;
    let state = AppState::new(db.clone());
    let (id, _, _) = sign_in_without_the_key(&state, "never_stored", true).await;
    db.execute_unprepared("DELETE FROM user_signing_keys_local")
        .await
        .expect("no key");
    let hash = stored_hash(&db, id).await;
    let refused = try_change_own_password(&state, true).await;
    assert!(asks_to_sign_in_again(&refused), "{refused:?}");
    assert_eq!(stored_hash(&db, id).await, hash);
    assert_eq!(
        scalar_i64(&db, "SELECT COUNT(*) AS v FROM user_signing_keys_local", vec![]).await,
        0
    );
}

/// Where a new sign-in would not give the key either, nobody is refused for good: the change is made.
#[tokio::test]
async fn a_password_change_is_made_when_signing_in_again_would_not_give_the_key() {
    for (cause, forced) in [
        // No key can be stored.
        (
            "CREATE TRIGGER no_new_key BEFORE INSERT ON user_signing_keys_local
             BEGIN SELECT RAISE(ABORT, 'not stored'); END",
            true,
        ),
        // The stored one cannot be read.
        ("UPDATE user_signing_keys_local SET key_id = x'ff'", false),
        // Nobody can sign in: not activated.
        (
            "DELETE FROM app_settings WHERE setting_key = 'product.license_onboarding'",
            false,
        ),
    ] {
        let db = crate::sync::test_support::started_db().await;
        let state = AppState::new(db.clone());
        let (id, _, _) = sign_in_without_the_key(&state, "no_key", forced).await;
        let hash = stored_hash(&db, id).await;
        let affected = db.execute_unprepared(cause).await.expect(cause).rows_affected();
        assert!(cause.starts_with("CREATE") || affected == 1, "{cause}");
        change_own_password(&state, forced).await;
        assert_ne!(stored_hash(&db, id).await, hash, "{cause}");
        crate::auth::signing_keys::release_session_keys();
    }
}

// ── What was done just before the session ended is signed ──────────────────────────────────

/// `username` signed in with an enrolled key on a PC activated for `plant`, one change of theirs (the
/// audit of this device) not staged nor signed yet. Returns the state, their sync id and the key's id.
async fn at_work(username: &str, plant: &str) -> (AppState, i32, String, String) {
    let db = crate::sync::test_support::started_db().await;
    crate::commands::product_license::record_activation_claim_for_tests(&db, plant, "fp-1", "token-1")
        .await
        .expect("activation claim");
    let state = AppState::new(db.clone());
    let (id, sync_id, key) = sign_in_with_key(&state, username, false, true).await;
    audit_device_trusted(&db, id, "fingerprint-at-work").await;
    (state, id, sync_id, key)
}

async fn nobody_captured(state: &AppState) -> bool {
    crate::sync::capture::current_capture_actor(&state.db)
        .await
        .expect("actor")
        .is_none()
}

/// The sign-out signs what the person did last, its own audit included, before their key is released.
#[tokio::test]
async fn a_sign_out_signs_the_last_changes_and_its_own_audit() {
    let (state, _, sync_id, key) = at_work("last_work", "tenant-test").await;
    logout_impl(&state).await.expect("sign-out");
    assert!(crate::auth::signing_keys::held_keys(&sync_id).is_empty());
    assert!(nobody_captured(&state).await);
    let audit = ("audit_events".to_string(), Some(key));
    assert_eq!(
        signed_changes(&state.db, &sync_id).await,
        vec![audit.clone(), audit],
        "the change, then the sign-out"
    );
}

/// A PC activated for another plant since: nothing is signed for it.
#[tokio::test]
async fn a_sign_out_signs_nothing_for_another_plant() {
    let (state, _, sync_id, _) = at_work("other_plant", "tenant-other").await;
    logout_impl(&state).await.expect("sign-out");
    let changes = signed_changes(&state.db, &sync_id).await;
    assert_eq!(changes.len(), 2, "{changes:?}");
    assert!(changes.iter().all(|(_, key)| key.is_none()), "{changes:?}");
}

/// The signatures cannot be written: the person is signed out all the same, their key released, and
/// what they did stays theirs, for their next sign-in here.
#[tokio::test]
async fn a_signing_error_does_not_stop_the_sign_out() {
    let (state, _, sync_id, _) = at_work("sign_error", "tenant-test").await;
    state
        .db
        .execute_unprepared(
            "CREATE TRIGGER refuse_signatures BEFORE UPDATE OF signatures_json ON sync_outbox
             BEGIN SELECT RAISE(ABORT, 'no signature stored'); END",
        )
        .await
        .expect("trigger");

    logout_impl(&state).await.expect("signed out all the same");

    assert!(state.session.read().await.current.is_none());
    assert!(crate::auth::signing_keys::held_keys(&sync_id).is_empty());
    assert!(nobody_captured(&state).await);
    state
        .db
        .execute_unprepared("DROP TRIGGER refuse_signatures")
        .await
        .expect("drop");
    let changes = signed_changes(&state.db, &sync_id).await;
    assert_eq!(changes.len(), 2, "staged as theirs: {changes:?}");
    assert!(changes.iter().all(|(_, key)| key.is_none()), "{changes:?}");
}

/// The other ends of a session sign the work done before them too: the lockout, and a stored session
/// closed by someone else.
#[tokio::test]
async fn every_other_end_of_a_session_signs_the_work_done_before() {
    for end in ["lockout", "closed elsewhere"] {
        let (state, _, sync_id, key) = at_work("other_ends", "tenant-test").await;
        if end == "lockout" {
            for _ in 0..max_attempts(&state.db).await {
                step_up(&state, "wrong-password").await.unwrap_err();
            }
        } else {
            state
                .db
                .execute_unprepared("UPDATE app_sessions SET is_revoked = 1")
                .await
                .expect("closed");
            assert!(protected_command(&state).await.is_err(), "{end}");
        }
        assert!(state.session.read().await.current.is_none(), "{end}");
        assert!(crate::auth::signing_keys::held_keys(&sync_id).is_empty(), "{end}");
        assert!(nobody_captured(&state).await, "{end}");
        assert_eq!(
            signed_changes(&state.db, &sync_id).await.first(),
            Some(&("audit_events".to_string(), Some(key))),
            "{end}"
        );
    }
}

/// `username` can sign in on this PC, online or not: a role on this plant, this device trusted, the
/// licence in force, their key known to the server. Returns the account's id and the key's id.
async fn ready_to_sign_in(db: &DatabaseConnection, username: &str) -> (i32, String) {
    use crate::auth::signing_keys;
    let id = technician(db, username).await;
    let assigned = db
        .execute(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "INSERT INTO user_scope_assignments (entity_sync_id, user_id, role_id, scope_type, created_at, updated_at)
             SELECT ?, ?, id, 'tenant', strftime('%Y-%m-%dT%H:%M:%SZ','now'), strftime('%Y-%m-%dT%H:%M:%SZ','now')
               FROM roles WHERE name <> 'Administrator' ORDER BY id LIMIT 1",
            [format!("{username}-role").into(), id.into()],
        ))
        .await
        .expect("role");
    assert_eq!(assigned.rows_affected(), 1);
    let fingerprint = crate::auth::device::derive_device_fingerprint().unwrap_or_else(|_| "unknown-fingerprint".into());
    crate::auth::device::register_device_trust(db, id, &fingerprint, None)
        .await
        .expect("trusted device");
    // Read by an offline sign-in: the result does not depend on this PC's network.
    if crate::commands::product_license::stored_licence_record_for_tests(db)
        .await
        .is_err()
    {
        crate::commands::product_license::record_activation_claim_for_tests(db, "tenant-test", "fp-1", "token-1")
            .await
            .expect("activation claim");
    }
    crate::auth::offline_sign_in::licence_in_force_for_tests(db, 72, Utc::now(), None).await;
    let hash = stored_hash(db, id).await;
    let key = signing_keys::unlock_or_create(db, i64::from(id), &format!("{username}-sync"), PASSWORD, &hash)
        .await
        .expect("key");
    signing_keys::mark_enrolled(db, key.key_id()).await.expect("enrolled");
    (id, key.key_id().to_string())
}

/// Another person signs in over an open session, without a sign-out: what the first one did last is
/// signed with their own key, and the session that follows is the second one's alone.
#[tokio::test]
async fn a_sign_in_over_an_open_session_signs_the_last_work_of_the_first_person() {
    static NO_UPDATE: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
    let (state, _, first, first_key) = at_work("first_person", "tenant-test").await;
    let (next_id, next_key) = ready_to_sign_in(&state.db, "next_person").await;

    login_impl(&state, login_request("next_person", PASSWORD), &NO_UPDATE)
        .await
        .expect("sign-in over the open session");

    assert_eq!(
        state.session.read().await.current.as_ref().map(|s| s.user.user_id),
        Some(next_id)
    );
    assert!(crate::auth::signing_keys::held_keys(&first).is_empty());
    assert_eq!(
        crate::auth::signing_keys::held_key("next_person-sync")
            .expect("held")
            .key_id(),
        next_key
    );
    assert_eq!(
        crate::sync::capture::current_capture_actor(&state.db)
            .await
            .expect("actor")
            .as_deref(),
        Some("next_person-sync")
    );
    let changes = signed_changes(&state.db, &first).await;
    assert!(
        changes.contains(&("audit_events".to_string(), Some(first_key.clone()))),
        "{changes:?}"
    );
    assert!(
        changes.iter().all(|(_, key)| key.as_ref() == Some(&first_key)),
        "{changes:?}"
    );
    crate::auth::signing_keys::release_session_keys();
}

/// While the last work of a session waits for the database, that session is already closed: none of its
/// commands can still save something that would have no maker.
#[tokio::test]
async fn a_session_is_closed_before_its_last_work_is_signed() {
    use sea_orm::TransactionTrait;
    let (state, _, sync_id, key) = at_work("closed_first", "tenant-test").await;
    // The only connection is taken.
    let busy = state.db.begin().await.expect("begin");
    let mut ending = Box::pin(end_replaced_session(&state));
    assert!(
        tokio::time::timeout(std::time::Duration::from_millis(100), ending.as_mut())
            .await
            .is_err(),
        "waits for the database"
    );
    assert!(state.session.read().await.current.is_none(), "already closed");
    busy.rollback().await.expect("rollback");
    ending.await;
    assert_eq!(
        signed_changes(&state.db, &sync_id).await,
        vec![("audit_events".to_string(), Some(key))]
    );
}

// ── The stored session ends with the session ──────────────────────────────────────────────

/// The sessions the administration screen lists as active, after checking that its count agrees.
async fn listed_sessions(state: &AppState) -> Vec<String> {
    let current = state
        .session
        .read()
        .await
        .current
        .as_ref()
        .map(|s| s.session_db_id.clone())
        .unwrap_or_default();
    let listed = crate::commands::admin_governance::active_sessions(&state.db, None, &current)
        .await
        .expect("list");
    let stats = crate::commands::admin_stats::load_admin_stats(&state.db)
        .await
        .expect("count");
    assert_eq!(usize::try_from(stats.active_sessions), Ok(listed.len()));
    for session in &listed {
        assert_eq!(session.is_current_session, session.session_id == current);
    }
    listed.into_iter().map(|s| s.session_id).collect()
}

/// The statuses a person reads in the session history of their profile, newest first.
async fn history_statuses(state: &AppState, user_id: i32) -> Vec<String> {
    crate::commands::profile::session_history(&state.db, user_id, 50)
        .await
        .expect("history")
        .into_iter()
        .map(|s| s.status)
        .collect()
}

/// The stored id of the session open in memory.
async fn open_session_id(state: &AppState) -> String {
    current_session_db_id(state).await.expect("open session")
}

/// A sign-out ends the stored session: neither listed nor counted any more, and not shown as closed by
/// an administrator. The sign-out and the work before it are still signed as the person's.
#[tokio::test]
async fn a_sign_out_ends_the_stored_session() {
    let (state, id, sync_id, key) = at_work("listed_out", "tenant-test").await;
    let session_id = open_session_id(&state).await;
    assert_eq!(listed_sessions(&state).await, vec![session_id.clone()], "the open one");
    assert_eq!(history_statuses(&state, id).await, vec!["active"]);

    logout_impl(&state).await.expect("sign-out");

    assert!(listed_sessions(&state).await.is_empty());
    assert!(!session_revoked(&state.db, &session_id).await, "nobody revoked it");
    assert_eq!(history_statuses(&state, id).await, vec!["expired"]);
    let audit = ("audit_events".to_string(), Some(key));
    assert_eq!(
        signed_changes(&state.db, &sync_id).await,
        vec![audit.clone(), audit],
        "the change, then the sign-out"
    );
}

/// People taking turns on one PC: only the session of the one signed in now is listed.
#[tokio::test]
async fn only_the_current_session_is_listed_after_several_people() {
    let db = crate::db::test_db::seeded().await;
    let state = AppState::new(db.clone());
    for username in ["turn_one", "turn_two", "turn_three"] {
        let id = technician(&db, username).await;
        for _ in 0..2 {
            sign_in(&state, id, username).await;
            logout_impl(&state).await.expect("sign-out");
        }
    }
    let last = technician(&db, "turn_last").await;
    let current = sign_in(&state, last, "turn_last").await;
    assert_eq!(listed_sessions(&state).await, vec![current]);
}

/// Another person signs in over an open session, without a sign-out: the session they replace ends.
#[tokio::test]
async fn a_sign_in_over_an_open_session_ends_the_stored_session_it_replaces() {
    static NO_UPDATE: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
    let (state, first_id, _, _) = at_work("replaced_person", "tenant-test").await;
    let replaced = open_session_id(&state).await;
    ready_to_sign_in(&state.db, "replacing_person").await;

    login_impl(&state, login_request("replacing_person", PASSWORD), &NO_UPDATE)
        .await
        .expect("sign-in over the open session");

    assert_eq!(listed_sessions(&state).await, vec![open_session_id(&state).await]);
    assert!(!session_revoked(&state.db, &replaced).await);
    assert_eq!(history_statuses(&state, first_id).await, vec!["expired"]);
    crate::auth::signing_keys::release_session_keys();
}

/// A password change replaces the stored session: the new one is listed, then ends with the sign-out.
/// A session the person had left before is not turned into a revoked one.
#[tokio::test]
async fn a_sign_out_after_a_password_change_ends_the_new_stored_session() {
    let db = crate::sync::test_support::started_db().await;
    let state = AppState::new(db.clone());
    let (id, _, _) = sign_in_with_key(&state, "changed_out", false, true).await;
    let in_one_hour = (Utc::now() + TimeDelta::hours(1)).to_rfc3339();
    session_manager::create_session_record(&db, "left-before", id, &in_one_hour)
        .await
        .expect("earlier session");
    session_manager::end_stored_session(&db, "left-before")
        .await
        .expect("left");

    change_own_password(&state, false).await;
    assert_eq!(listed_sessions(&state).await, vec![open_session_id(&state).await]);
    assert!(!session_revoked(&db, "left-before").await);

    logout_impl(&state).await.expect("sign-out");
    assert!(listed_sessions(&state).await.is_empty());
}

/// The account was disabled on another PC: the session ends here and its stored row with it.
#[tokio::test]
async fn a_session_ended_by_a_disabled_account_is_no_longer_listed() {
    let db = crate::db::test_db::seeded().await;
    let state = AppState::new(db.clone());
    let id = technician(&db, "disabled_away").await;
    let session_id = sign_in(&state, id, "disabled_away").await;
    db.execute(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        "UPDATE user_accounts SET is_active = 0 WHERE id = ?",
        [id.into()],
    ))
    .await
    .expect("disabled");

    assert!(protected_command(&state).await.is_err());
    assert!(state.session.read().await.current.is_none());
    assert!(session_revoked(&db, &session_id).await);
    assert!(listed_sessions(&state).await.is_empty());
}

/// The planned or real end stored for a session.
async fn stored_end(db: &DatabaseConnection, session_id: &str) -> String {
    db.query_one(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        "SELECT expires_at AS v FROM app_sessions WHERE id = ?",
        [session_id.into()],
    ))
    .await
    .expect("query")
    .expect("row")
    .try_get::<String>("", "v")
    .expect("end")
}

/// The app stopped with a session open: the next start ends it and captures nobody. Those already ended
/// keep their end, and the person who signs in next is listed.
#[tokio::test]
async fn the_next_start_ends_the_sessions_left_open() {
    let db = crate::sync::test_support::started_db().await;
    let before = AppState::new(db.clone());
    let id = technician(&db, "power_cut").await;
    let left = sign_in(&before, id, "power_cut").await;
    logout_impl(&before).await.expect("sign-out");
    let revoked = sign_in(&before, id, "power_cut").await;
    session_manager::revoke_stored_session(&db, &revoked)
        .await
        .expect("revoked");
    let open = sign_in(&before, id, "power_cut").await;
    crate::sync::capture::set_capture_actor(
        &db,
        Some(&crate::sync::capture::CaptureActor {
            user_sync_id: "power_cut-sync",
            user_id: i64::from(id),
            session_id: &open,
            expires_at: Utc::now() + TimeDelta::hours(1),
        }),
    )
    .await
    .expect("captured");
    assert!(!nobody_captured(&before).await);
    assert_eq!(listed_sessions(&before).await, vec![open.clone()]);
    let left_at = stored_end(&db, &left).await;
    drop(before);

    let started = AppState::new(db.clone());
    crate::startup::end_sessions_of_the_last_run(&db)
        .await
        .expect("start-up");
    assert!(nobody_captured(&started).await);
    assert!(listed_sessions(&started).await.is_empty());
    assert_eq!(stored_end(&db, &left).await, left_at, "keeps its own end");
    assert!(!session_revoked(&db, &left).await);
    assert!(!session_revoked(&db, &open).await, "nobody revoked it");
    assert!(session_revoked(&db, &revoked).await, "stays revoked");

    let next = sign_in(&started, id, "power_cut").await;
    assert_eq!(listed_sessions(&started).await, vec![next]);
}

/// The end of the stored session cannot be written: the person is signed out all the same, their work
/// signed and nobody captured. The next start ends the row.
#[tokio::test]
async fn an_error_on_the_stored_session_does_not_stop_the_sign_out() {
    let (state, _, sync_id, key) = at_work("row_error", "tenant-test").await;
    state
        .db
        .execute_unprepared(
            "CREATE TRIGGER refuse_session_end BEFORE UPDATE OF expires_at ON app_sessions
             BEGIN SELECT RAISE(ABORT, 'no end stored'); END",
        )
        .await
        .expect("trigger");

    logout_impl(&state).await.expect("signed out all the same");

    assert!(state.session.read().await.current.is_none());
    assert!(crate::auth::signing_keys::held_keys(&sync_id).is_empty());
    assert!(nobody_captured(&state).await);
    let audit = ("audit_events".to_string(), Some(key));
    assert_eq!(signed_changes(&state.db, &sync_id).await, vec![audit.clone(), audit]);
    assert_eq!(listed_sessions(&state).await.len(), 1, "left open by the error");
    state
        .db
        .execute_unprepared("DROP TRIGGER refuse_session_end")
        .await
        .expect("drop");
    crate::startup::end_sessions_of_the_last_run(&state.db)
        .await
        .expect("next start");
    assert!(listed_sessions(&state).await.is_empty());
}

/// The capture actor cannot be cleared: the stored session is revoked, which leaves nobody as the maker
/// of later changes (an end alone would not).
#[tokio::test]
async fn a_sign_out_that_cannot_clear_the_capture_actor_revokes_the_stored_session() {
    let (state, _, _, _) = at_work("actor_error", "tenant-test").await;
    let session_id = open_session_id(&state).await;
    state
        .db
        .execute_unprepared(
            "CREATE TRIGGER refuse_actor BEFORE UPDATE ON sync_capture_actor
             BEGIN SELECT RAISE(ABORT, 'actor kept'); END",
        )
        .await
        .expect("trigger");

    logout_impl(&state).await.expect("signed out all the same");

    assert!(state.session.read().await.current.is_none());
    assert!(session_revoked(&state.db, &session_id).await);
    assert!(nobody_captured(&state).await);
    assert!(listed_sessions(&state).await.is_empty());
}

/// How many audits by `sync_id` are staged, and how many of them `key` signed.
async fn staged_and_signed(state: &AppState, sync_id: &str, key: &str) -> (i64, i64) {
    let staged = scalar_i64(
        &state.db,
        "SELECT COUNT(*) AS v FROM sync_outbox WHERE entity_type = 'audit_events' AND maker_user_sync_id = ?",
        vec![sync_id.into()],
    )
    .await;
    let signed = scalar_i64(
        &state.db,
        "SELECT COUNT(*) AS v FROM sync_outbox
          WHERE entity_type = 'audit_events' AND maker_user_sync_id = ? AND signatures_json LIKE ?",
        vec![sync_id.into(), format!("%{key}%").into()],
    )
    .await;
    (staged, signed)
}

/// When the app closes, and before an update installs, the work is signed and the key and the capture
/// actor stay: what is still saved afterwards is that person's, not nobody's. Once an update took its
/// backup, closing the app writes nothing more.
#[tokio::test]
async fn the_app_closing_or_updating_signs_the_work_and_keeps_its_maker() {
    use std::sync::atomic::AtomicBool;
    static NO_UPDATE: AtomicBool = AtomicBool::new(false);
    static INSTALLING: AtomicBool = AtomicBool::new(true);
    for end in ["app closed", "update"] {
        let (state, id, sync_id, key) = at_work("closing_work", "tenant-test").await;
        if end == "update" {
            sign_work_before_install(&state).await;
        } else {
            sign_work_before_exit(&state, &NO_UPDATE).await;
        }
        assert_eq!(staged_and_signed(&state, &sync_id, &key).await, (1, 1), "{end}");
        assert_eq!(
            crate::auth::signing_keys::held_key(&sync_id).expect("held").key_id(),
            key,
            "{end}"
        );
        assert!(!nobody_captured(&state).await, "{end}");

        // A save that ends after it.
        audit_device_trusted(&state.db, id, "fingerprint-later").await;
        sign_work_before_exit(&state, &INSTALLING).await;
        assert_eq!(
            staged_and_signed(&state, &sync_id, &key).await,
            (1, 1),
            "{end}: untouched"
        );
        crate::sync::capture::drain_capture_journal(&state.db)
            .await
            .expect("drain");
        assert_eq!(
            staged_and_signed(&state, &sync_id, &key).await,
            (2, 1),
            "{end}: still theirs"
        );
        crate::auth::signing_keys::release_session_keys();
    }
}

// ── The password set on the phone: the connection asked first, then the key's acceptance ────

/// A server on this machine giving every request the same answer; returns its address.
async fn server_answering(status: u16, body: &'static str) -> String {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.expect("bind");
    let base_url = format!("http://{}", listener.local_addr().expect("address"));
    tokio::spawn(async move {
        while let Ok((mut socket, _)) = listener.accept().await {
            let mut request = Vec::new();
            let mut chunk = [0_u8; 4096];
            while !request.windows(4).any(|w| w == b"\r\n\r\n") {
                match socket.read(&mut chunk).await {
                    Ok(0) | Err(_) => break,
                    Ok(n) => request.extend_from_slice(&chunk[..n]),
                }
            }
            let answer = format!(
                "HTTP/1.1 {status} STUB\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            );
            let _ = socket.write_all(answer.as_bytes()).await;
            let _ = socket.shutdown().await;
        }
    });
    base_url
}

struct Access(crate::sync::transport::worker::SyncAccess);

impl SyncAccessProvider for Access {
    fn access<'a>(
        &'a self,
        _db: &'a DatabaseConnection,
    ) -> std::pin::Pin<
        Box<dyn std::future::Future<Output = AppResult<crate::sync::transport::worker::SyncAccess>> + Send + 'a>,
    > {
        let access = self.0.clone();
        Box::pin(async move { Ok(access) })
    }
}

fn granted() -> Access {
    Access(crate::sync::transport::worker::SyncAccess::Granted {
        token: "token-1".into(),
    })
}

const OWN_ORGANISATION: &str = r#"{"tenant_id":"tenant-test","is_initialized":true}"#;

/// Someone who must change their password, on a device activated for `tenant-test`.
async fn must_change(username: &str) -> (AppState, i32, String) {
    let db = crate::sync::test_support::started_db().await;
    crate::commands::product_license::record_activation_claim_for_tests(&db, "tenant-test", "fp-1", "token-1")
        .await
        .expect("activation claim");
    let state = AppState::new(db);
    let (id, sync_id, _) = sign_in_with_key(&state, username, true, true).await;
    (state, id, sync_id)
}

#[tokio::test]
async fn the_connection_is_checked_before_a_forced_password_change() {
    let (state, _, _) = must_change("reach_tech").await;
    let mut commands = state.sync_worker.take_receiver().expect("receiver");
    // An address nobody listens on.
    let closed = {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.expect("bind");
        format!("http://{}", listener.local_addr().expect("address"))
    };
    let own = server_answering(200, OWN_ORGANISATION).await;
    let cases = [
        (own, ServerReach::Reachable),
        (closed, ServerReach::Offline),
        (
            server_answering(200, "<html>Wi-Fi</html>").await,
            ServerReach::ServerError,
        ),
        (
            server_answering(200, r#"{"tenant_id":"another","is_initialized":true}"#).await,
            ServerReach::ServerError,
        ),
        (server_answering(503, "{}").await, ServerReach::ServerError),
        (server_answering(401, "{}").await, ServerReach::ServerError),
    ];
    for (base_url, expected) in cases {
        let reach = check_password_change_connection_impl(&state, &granted(), &base_url)
            .await
            .expect("answer");
        assert_eq!(reach, expected, "{base_url}");
        // Not reached: the worker tries again at once. Reached: it is left alone.
        assert_eq!(
            commands.try_recv().ok(),
            (expected != ServerReach::Reachable).then_some(SyncCommand::RunNow)
        );
    }
    crate::auth::signing_keys::release_session_keys();
}

#[tokio::test]
async fn a_device_that_may_not_send_is_told_so_before_the_change() {
    use crate::sync::transport::worker::{SyncAccess, BLOCKER_NOT_CONFIGURED, BLOCKER_NOT_LICENSED};
    let (state, _, _) = must_change("blocked_tech").await;
    let own = server_answering(200, OWN_ORGANISATION).await;
    let blocked = |reason: &str| ServerReach::Blocked { reason: reason.into() };
    let refused = check_password_change_connection_impl(&state, &Access(SyncAccess::NotLicensed), &own)
        .await
        .expect("answer");
    assert_eq!(refused, blocked(BLOCKER_NOT_LICENSED));
    // The server answers, but the worker that would send the change is stopped.
    state.sync_worker.publish_not_configured("test");
    let stopped = check_password_change_connection_impl(&state, &granted(), &own)
        .await
        .expect("answer");
    assert_eq!(stopped, blocked(BLOCKER_NOT_CONFIGURED));
    crate::auth::signing_keys::release_session_keys();
}

/// Only for someone who must change their password: it asks the server without the sync right.
#[tokio::test]
async fn the_connection_check_is_refused_without_a_change_to_make() {
    let (state, id, _) = must_change("done_tech").await;
    let own = server_answering(200, OWN_ORGANISATION).await;
    state
        .db
        .execute(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "UPDATE user_accounts SET force_password_change = 0 WHERE id = ?",
            [id.into()],
        ))
        .await
        .expect("changed elsewhere");
    let refused = check_password_change_connection_impl(&state, &granted(), &own).await;
    assert!(
        matches!(&refused, Err(AppError::ValidationFailed(errors))
            if errors.iter().any(|e| e.starts_with("GATE_AUTH_PASSWORD_CHANGE_NOT_REQUIRED:"))),
        "{refused:?}"
    );
    logout_impl(&state).await.expect("sign-out");
    let signed_out = check_password_change_connection_impl(&state, &granted(), &own).await;
    assert!(matches!(signed_out, Err(AppError::Auth(_))), "{signed_out:?}");
    let signed_out = get_own_key_state_impl(&state).await;
    assert!(matches!(signed_out, Err(AppError::Auth(_))), "{signed_out:?}");
}

/// First sign-in with a temporary password: the change is sent at once, and the new key is said to be
/// waiting until the server accepted it, also after a sign-out and a new sign-in in between.
#[tokio::test]
async fn the_new_key_waits_until_the_server_accepts_it_even_across_a_sign_out() {
    use crate::auth::signing_keys::{self, OwnKeyState};
    let (state, id, sync_id) = must_change("first_tech").await;
    assert_eq!(
        get_own_key_state_impl(&state).await.expect("temporary key"),
        OwnKeyState::Accepted
    );
    let mut commands = state.sync_worker.take_receiver().expect("receiver");
    change_own_password(&state, true).await;
    assert_eq!(commands.try_recv().ok(), Some(SyncCommand::RunNow));
    assert_eq!(
        get_own_key_state_impl(&state).await.expect("new key"),
        OwnKeyState::Waiting
    );

    logout_impl(&state).await.expect("sign-out");
    let hash = stored_hash(&state.db, id).await;
    let key = signing_keys::unlock_or_create(&state.db, i64::from(id), &sync_id, NEW_PASSWORD, &hash)
        .await
        .expect("sign-in with the new password");
    sign_in(&state, id, "first_tech").await;
    assert_eq!(
        get_own_key_state_impl(&state).await.expect("still waiting"),
        OwnKeyState::Waiting
    );
    signing_keys::mark_enrolled(&state.db, key.key_id())
        .await
        .expect("accepted");
    assert_eq!(
        get_own_key_state_impl(&state).await.expect("accepted"),
        OwnKeyState::Accepted
    );
    signing_keys::release_session_keys();
}

/// The answer is about the signed-in person only: another person's accepted key says nothing.
#[tokio::test]
async fn a_person_without_a_key_here_is_told_so() {
    use crate::auth::signing_keys::{self, OwnKeyState};
    let db = crate::sync::test_support::started_db().await;
    let state = AppState::new(db.clone());
    sign_in_with_key(&state, "keyed_tech", false, true).await;
    signing_keys::release_session_keys();
    let other = technician(&db, "keyless_tech").await;
    sign_in(&state, other, "keyless_tech").await;
    assert_eq!(
        get_own_key_state_impl(&state).await.expect("answer"),
        OwnKeyState::Missing
    );
}

/// An expired password is asked again at sign-in and the account itself is not marked: the change must
/// be made all the same. Before, the first command lowered the requirement and the change was
/// refused as "no longer required", so the old password stayed in force.
#[tokio::test]
async fn an_expired_password_is_really_changed() {
    static NO_UPDATE: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
    let state = AppState::new(crate::sync::test_support::started_db().await);
    crate::commands::product_license::record_activation_claim_for_tests(&state.db, "tenant-test", "fp-1", "token-1")
        .await
        .expect("activation claim");
    let (id, _) = ready_to_sign_in(&state.db, "expired_tech").await;
    state
        .db
        .execute(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "UPDATE user_accounts SET password_changed_at = '2020-01-01T00:00:00Z' WHERE id = ?",
            [id.into()],
        ))
        .await
        .expect("old password");
    login_impl(&state, login_request("expired_tech", PASSWORD), &NO_UPDATE)
        .await
        .expect("sign-in");
    let held = |state: &AppState| {
        let session = state.session.clone();
        async move { session.read().await.session_info().force_password_change }
    };
    assert_eq!(held(&state).await, Some(true));

    // Nothing else is done with it, and a refused command does not lower the requirement.
    for _ in 0..2 {
        let refused = protected_command(&state).await;
        assert!(
            matches!(refused, Err(AppError::PasswordChangeRequired(_))),
            "{refused:?}"
        );
    }
    assert_eq!(held(&state).await, Some(true));
    let own = server_answering(200, OWN_ORGANISATION).await;
    assert_eq!(
        check_password_change_connection_impl(&state, &granted(), &own)
            .await
            .expect("answer"),
        ServerReach::Reachable
    );

    change_own_password(&state, true).await;
    let hash = stored_hash(&state.db, id).await;
    assert!(password::verify_password(NEW_PASSWORD, &hash).expect("verify"));
    assert_eq!(held(&state).await, Some(false));
    protected_command(&state).await.expect("at work again");
    crate::auth::signing_keys::release_session_keys();
}

// ── Sign-in without a network (`auth::offline_sign_in`) ──────────────────────

static NO_INSTALL: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// Signs `username` in with the right password, on a device without (or with) a network.
async fn sign_in_on(state: &AppState, username: &str, network: fn() -> bool) -> Result<(), &'static str> {
    match login_on_network(state, login_request(username, PASSWORD), &NO_INSTALL, network).await {
        Ok(_) => Ok(()),
        Err(AppError::OfflineSignInRefused(refusal)) => Err(refusal.code()),
        Err(other) => panic!("another refusal: {other}"),
    }
}

/// An activated PC with a real licence and no activation contract, and one person who already signed
/// in on it with a network: what every customer has.
async fn plant_pc(username: &str) -> AppState {
    let db = crate::sync::test_support::started_db().await;
    ready_to_sign_in(&db, username).await;
    let contracts = scalar_i64(&db, "SELECT COUNT(*) AS v FROM machine_activation_contracts", vec![]).await;
    assert_eq!(contracts, 0, "nothing writes a contract on a customer's PC");
    AppState::new(db)
}

/// The defect of 0.9.5: with a licence in force, a known person was refused as soon as the network
/// was gone. They sign in, and the sign-in is audited as made offline.
#[tokio::test]
async fn a_known_person_signs_in_without_a_network() {
    let state = plant_pc("offline_known").await;
    assert_eq!(sign_in_on(&state, "offline_known", || false).await, Ok(()));
    assert!(state.session.read().await.current.is_some());
    let audited = scalar_i64(
        &state.db,
        "SELECT COUNT(*) AS v FROM audit_events WHERE summary = 'Successful login' AND detail_json = ?",
        vec![r#"{"offline":true}"#.into()],
    )
    .await;
    assert_eq!(audited, 1);
    crate::auth::signing_keys::release_session_keys();
}

/// The first sign-in of another person on this PC needs a network once; after it, none.
#[tokio::test]
async fn a_second_person_needs_the_network_for_their_first_sign_in_only() {
    let state = plant_pc("offline_first").await;
    let (second, _) = ready_to_sign_in(&state.db, "offline_second").await;
    state
        .db
        .execute(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "DELETE FROM trusted_devices WHERE user_id = ?",
            [second.into()],
        ))
        .await
        .expect("never signed in here");

    assert_eq!(
        sign_in_on(&state, "offline_second", || false).await,
        Err("OFFLINE_FIRST_SIGN_IN")
    );
    assert!(state.session.read().await.current.is_none(), "no session");
    assert_eq!(sign_in_on(&state, "offline_second", || true).await, Ok(()));
    assert_eq!(sign_in_on(&state, "offline_second", || false).await, Ok(()));
    crate::auth::signing_keys::release_session_keys();
}

/// Past the licence's period the right password is refused, audited with the reason, and no session is
/// opened; setting the clock back afterwards does not help, a new contact does.
#[tokio::test]
async fn past_the_licence_period_the_sign_in_is_refused_until_the_next_contact() {
    use crate::commands::product_license::set_licence_contact_for_tests;
    let state = plant_pc("offline_late").await;
    let contact = |hours_ago: i64| (Utc::now() - TimeDelta::hours(hours_ago)).to_rfc3339();
    set_licence_contact_for_tests(&state.db, 72, &contact(73))
        .await
        .expect("contact");

    assert_eq!(
        sign_in_on(&state, "offline_late", || false).await,
        Err("OFFLINE_PERIOD_ENDED")
    );
    assert!(state.session.read().await.current.is_none(), "no session");
    let audited = scalar_i64(
        &state.db,
        "SELECT COUNT(*) AS v FROM audit_events WHERE event_type = ? AND detail_json LIKE '%OFFLINE_PERIOD_ENDED%'",
        vec![crate::audit::event_type::LOGIN_FAILURE.into()],
    )
    .await;
    assert_eq!(audited, 1);

    // The refused attempt was recorded: seen from an earlier clock, the period is still over.
    let device = crate::auth::device::derive_device_fingerprint().unwrap_or_else(|_| "unknown-fingerprint".into());
    let id = scalar_i64(
        &state.db,
        "SELECT id AS v FROM user_accounts WHERE username = 'offline_late'",
        vec![],
    )
    .await;
    let earlier = Utc::now() - TimeDelta::hours(70);
    let set_back = crate::auth::offline_sign_in::check(&state.db, i32::try_from(id).expect("fits"), &device, earlier)
        .await
        .expect("check");
    assert_eq!(
        set_back.map_err(|refusal| refusal.code()).err(),
        Some("OFFLINE_PERIOD_ENDED")
    );

    set_licence_contact_for_tests(&state.db, 72, &contact(0))
        .await
        .expect("contact");
    assert_eq!(sign_in_on(&state, "offline_late", || false).await, Ok(()));
    crate::auth::signing_keys::release_session_keys();
}

/// A wrong password offline is a wrong password: the refusal says nothing of the licence.
#[tokio::test]
async fn a_wrong_password_offline_never_reaches_the_offline_rule() {
    use crate::commands::product_license::set_licence_contact_for_tests;
    let state = plant_pc("offline_wrong").await;
    let long_ago = (Utc::now() - TimeDelta::days(30)).to_rfc3339();
    set_licence_contact_for_tests(&state.db, 72, &long_ago)
        .await
        .expect("contact");
    let refused = login_on_network(&state, login_request("offline_wrong", "not-it"), &NO_INSTALL, || false).await;
    assert!(matches!(refused, Err(AppError::Auth(_))));
}

/// Work in an open session counts as use of the app: the clock cannot be set back before it.
#[tokio::test]
async fn activity_in_a_session_moves_the_last_use_forward() {
    let state = plant_pc("offline_active").await;
    let before = Utc::now();
    assert_eq!(sign_in_on(&state, "offline_active", || false).await, Ok(()));
    state
        .db
        .execute_unprepared("DELETE FROM system_config WHERE key = 'offline_sign_in.last_use'")
        .await
        .expect("only the activity counts");
    touch_session_impl(&state).await.expect("activity");
    let recorded = state
        .db
        .query_one(Statement::from_string(
            DbBackend::Sqlite,
            "SELECT value FROM system_config WHERE key = 'offline_sign_in.last_use'",
        ))
        .await
        .expect("query")
        .expect("recorded")
        .try_get::<String>("", "value")
        .expect("value");
    let recorded: serde_json::Value = serde_json::from_str(&recorded).expect("json");
    let used_at =
        chrono::DateTime::parse_from_rfc3339(recorded["used_at"].as_str().expect("used_at")).expect("instant");
    assert!(used_at >= before, "{used_at} < {before}");
    crate::auth::signing_keys::release_session_keys();
}

/// Unlocking after the idle lock and confirming a sensitive action ask the password of the open
/// session only: neither the network nor the licence's offline period is in the way of the work begun.
#[tokio::test]
async fn unlock_and_confirmation_need_no_network() {
    use crate::commands::product_license::set_licence_contact_for_tests;
    let state = plant_pc("offline_unlock").await;
    assert_eq!(sign_in_on(&state, "offline_unlock", || false).await, Ok(()));
    let long_ago = (Utc::now() - TimeDelta::days(30)).to_rfc3339();
    set_licence_contact_for_tests(&state.db, 72, &long_ago)
        .await
        .expect("contact");

    unlock_session_under(
        &state,
        UnlockSessionRequest {
            password: PASSWORD.into(),
        },
        &NO_INSTALL,
    )
    .await
    .expect("unlock");
    step_up(&state, PASSWORD).await.expect("confirmation");
    crate::auth::signing_keys::release_session_keys();
}
