//! A phone's licence refresh (`SyncWorker::refresh_when_due`, `refresh_after_refusal`) with the
//! production licence access, against a stub that follows the licence server's token rules: a token
//! lives 30 days, a refresh replaces one older than 7 days (or any after an operator's request), and
//! the replaced one may only ask for a refresh, until the new one is first used.

use super::phone_licence_contact::{licensed_worker, stored};
use super::phone_removal::{acked, enrolled_phone, outbox_status, EXCHANGE, PROBE, WIPE_CONFIRMED};
use super::*;
use crate::commands::product_license::{
    edit_licence_record_for_tests, onboarding_state_of, record_phone_policy_refresh, set_licence_contact_for_tests,
    stored_activation_token, stored_licence_record_for_tests, PhoneRefreshRecord, ProductLicenseActivationStatus,
};
use crate::entitlements::domain::EntitlementEnvelopeInput;
use crate::sync::transport::removal::{self, RemovalKind};
use crate::sync::transport::worker::{
    BLOCKER_ENROLMENT_NEEDED, BLOCKER_NOT_ACTIVATED, BLOCKER_NOT_LICENSED, BLOCKER_OFFLINE_GRACE_EXPIRED,
    BLOCKER_PHONE_LOCKED, REMOVAL_PROBE_INTERVAL,
};

const REFRESH: &str = "/api/v1/activation/policy-refresh";
const DAY: i64 = 24 * 60 * 60;
const GRACE_HOURS: u32 = 72;
const EXPIRES: &str = "2098-06-30T00:00:00Z";

fn days_ago(days: i64) -> String {
    (chrono::Utc::now() - chrono::Duration::days(days)).to_rfc3339()
}

/// A device activation token of the enrolled phone, issued `age` seconds ago.
fn device_token(age: i64) -> String {
    use base64::Engine as _;
    let b64 = |v: Value| base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(v.to_string());
    let issued_at = chrono::Utc::now().timestamp() - age;
    format!(
        "{}.{}.c2lnbmF0dXJl",
        b64(json!({ "alg": "HS256", "typ": "JWT" })),
        b64(json!({
            "kind": "activation",
            "tenant_id": "tenant-1",
            "license_id": "test-licence",
            "machine_fingerprint": "fp-phone",
            "iss": "maintafox-control-api",
            "aud": "maintafox-desktop-device",
            "iat": issued_at,
            "exp": issued_at + 30 * DAY,
        }))
    )
}

fn age_of(token: &str) -> i64 {
    use base64::Engine as _;
    let payload = token.split('.').nth(1).expect("payload");
    let bytes = base64::engine::general_purpose::URL_SAFE_NO_PAD
        .decode(payload)
        .expect("base64");
    let value: Value = serde_json::from_slice(&bytes).expect("json");
    chrono::Utc::now().timestamp() - value["iat"].as_i64().expect("iat")
}

/// An envelope signed with the test key, issued `minutes_ago`, valid until `valid_until`.
fn envelope(state: &str, minutes_ago: i64, valid_until: &str) -> EntitlementEnvelopeInput {
    let issued = (chrono::Utc::now() - chrono::Duration::minutes(minutes_ago))
        .to_rfc3339_opts(chrono::SecondsFormat::Secs, true);
    crate::entitlements::test_support::sign_with_test_key(EntitlementEnvelopeInput {
        envelope_id: format!("env-{}", uuid::Uuid::new_v4()),
        previous_envelope_id: None,
        lineage_version: 1,
        issuer: String::new(),
        key_id: String::new(),
        signature_alg: String::new(),
        tier: "professional".into(),
        state: state.into(),
        channel: "stable".into(),
        machine_slots: 5,
        feature_flags_json: "{}".into(),
        capabilities_json: r#"{"sync":true}"#.into(),
        policy_json: r#"{"device_class":"mobile"}"#.into(),
        issued_at: issued.clone(),
        valid_from: issued,
        valid_until: valid_until.into(),
        offline_grace_until: valid_until.into(),
        signature: String::new(),
    })
}

/// Puts `envelope` in force on this phone.
async fn apply(db: &DatabaseConnection, envelope: EntitlementEnvelopeInput) {
    crate::license::security::ensure_default_licensing_trust_keys(db)
        .await
        .expect("trust keys");
    let applied = crate::entitlements::queries::apply_entitlement_envelope(db, envelope)
        .await
        .expect("envelope");
    assert!(applied.verified);
}

async fn valid_until(db: &DatabaseConnection) -> Option<String> {
    crate::entitlements::queries::get_entitlement_summary(db)
        .await
        .expect("entitlements")
        .valid_until
}

fn terms() -> Value {
    json!({
        "expires_at": EXPIRES,
        "device_limit": 5,
        "offline_grace_hours": GRACE_HOURS,
        "edition": "professional",
        "update_channel": "stable",
        "force_update_required": false,
    })
}

/// The licence server's answer to a policy refresh: `token`, the usual terms changed by `changes`,
/// and an envelope issued now.
fn refreshed(token: &str, changes: &Value) -> Value {
    let mut answer = terms();
    let fields = answer.as_object_mut().expect("terms");
    fields.extend(changes.as_object().cloned().unwrap_or_default());
    fields.insert("tenant_id".into(), json!("tenant-1"));
    fields.insert("license_id".into(), json!("test-licence"));
    fields.insert("machine_fingerprint".into(), json!("fp-phone"));
    fields.insert("activation_token".into(), json!(token));
    let until = fields["expires_at"].as_str().unwrap_or(EXPIRES).to_string();
    fields.insert(
        "entitlement_envelope".into(),
        serde_json::to_value(envelope("active", 0, &until)).expect("envelope"),
    );
    answer
}

/// A phone holding `token`, activated and last refreshed `days` ago, in contact an hour ago.
async fn phone_with(token: &str, days: i64) -> DatabaseConnection {
    let db = enrolled_phone(true).await;
    let contact = (chrono::Utc::now() - chrono::Duration::hours(1)).to_rfc3339();
    set_licence_contact_for_tests(&db, GRACE_HOURS, &contact)
        .await
        .expect("contact");
    let token = token.to_string();
    edit_licence_record_for_tests(&db, |record| {
        record.submitted_at = days_ago(days);
        let claim = record.activation_claim.as_mut().expect("claim");
        claim.activation_token = token;
        claim.expires_at = Some(EXPIRES.into());
        claim.device_limit = Some(5);
        claim.license_tier = Some("professional".into());
        claim.license_plan = Some("professional".into());
        claim.update_channel = Some("stable".into());
        claim.force_update_required = Some(false);
    })
    .await
    .expect("record");
    db
}

async fn token_of(db: &DatabaseConnection) -> String {
    stored_activation_token(db).await.expect("read").expect("token")
}

fn bearer(req: &Recorded) -> String {
    req.header("authorization")
        .and_then(|h| h.strip_prefix("Bearer "))
        .unwrap_or_default()
        .to_string()
}

/// What the licence server holds for this phone.
struct Licences {
    token: String,
    previous: Option<String>,
    issued: usize,
    refresh_requested: bool,
    /// Refresh answers still to lose: the server does its work, the phone hears nothing.
    lose_answers: usize,
    changes: Value,
}

type Server = Arc<Mutex<Licences>>;

fn server_with(token: &str) -> Server {
    Arc::new(Mutex::new(Licences {
        token: token.to_string(),
        previous: None,
        issued: 0,
        refresh_requested: false,
        lose_answers: 0,
        changes: json!({}),
    }))
}

fn answer(server: &Server, req: &Recorded) -> Reply {
    let mut s = server.lock().expect("server");
    let sent = bearer(req);
    if age_of(&sent) >= 30 * DAY {
        return status(401, json!({ "error": "invalid_token" }));
    }
    if sent == s.token {
        s.previous = None;
    } else if req.path != REFRESH || s.previous.as_deref() != Some(sent.as_str()) {
        return status(401, json!({ "error": "token_superseded" }));
    }
    match req.path.as_str() {
        EXCHANGE if s.refresh_requested => status(401, json!({ "error": "policy_refresh_required" })),
        EXCHANGE => acked(req),
        PROBE => ok(json!({ "tenant_id": "tenant-1", "is_initialized": true })),
        REFRESH if req.json()["device_class"] != "mobile" => status(409, json!({ "error": "device_class_mismatch" })),
        REFRESH => {
            if sent == s.token && (age_of(&sent) >= 7 * DAY || s.refresh_requested) {
                s.token = device_token(0);
                s.previous = Some(sent);
                s.issued += 1;
            }
            s.refresh_requested = false;
            if s.lose_answers > 0 {
                s.lose_answers -= 1;
                return Reply::Drop;
            }
            ok(refreshed(&s.token, &s.changes))
        }
        _ => status(404, json!({ "error": "not_found" })),
    }
}

async fn start_server(server: &Server) -> Stub {
    let server = server.clone();
    start_stub(move |req| answer(&server, req)).await
}

fn is_blocked(outcome: &CycleOutcome, wanted: &str) -> bool {
    matches!(outcome, CycleOutcome::Blocked { reason, .. } if reason == wanted)
}

/// Day 30: a phone whose token is about to end gets the next one, and uses it at once.
#[tokio::test]
async fn a_token_near_its_end_is_renewed_before_sync_and_used_at_once() {
    let old = device_token(29 * DAY);
    let db = phone_with(&old, 29).await;
    let staged = stage_team(&db, "team-day-30").await;
    let before = stored_licence_record_for_tests(&db).await.expect("record");
    let server = server_with(&old);
    let stub = start_server(&server).await;
    let (worker, _) = licensed_worker(&db, &stub.base_url, test_timing(), true);
    let (outcome, _) = worker.cycle_once().await;
    assert!(matches!(outcome, CycleOutcome::Synced { .. }), "{outcome:?}");

    let new = token_of(&db).await;
    assert_ne!(new, old);
    assert_eq!(new, server.lock().expect("server").token);
    let asked = stub.requests_to(REFRESH);
    assert_eq!(asked.len(), 1);
    assert_eq!(bearer(&asked[0]), old);
    assert_eq!(asked[0].json()["device_class"], "mobile");
    assert_eq!(asked[0].json()["app_version"], env!("CARGO_PKG_VERSION"));
    let exchanges = stub.requests_to(EXCHANGE);
    assert!(!exchanges.is_empty() && exchanges.iter().all(|r| bearer(r) == new));
    assert_eq!(outbox_status(&db, staged.id).await, "acked");
    let after = stored_licence_record_for_tests(&db).await.expect("record");
    assert_eq!(after.mobile_enrolment, before.mobile_enrolment, "still enrolled");
    assert_eq!(after.submitted_at, before.submitted_at);

    // Once a day: not again in the next cycles, nor after a restart.
    worker.cycle_once().await;
    let (restarted, _) = licensed_worker(&db, &stub.base_url, test_timing(), true);
    restarted.cycle_once().await;
    assert_eq!(stub.requests_to(REFRESH).len(), 1);
    edit_licence_record_for_tests(&db, |record| record.phone_policy_refreshed_at = Some(days_ago(1)))
        .await
        .expect("a day later");
    let (next_day, _) = licensed_worker(&db, &stub.base_url, test_timing(), true);
    next_day.cycle_once().await;
    assert_eq!(stub.requests_to(REFRESH).len(), 2);
}

/// A refresh asked by the operator, or by the return of a suspended customer.
#[tokio::test]
async fn policy_refresh_required_refreshes_once_and_syncs_in_the_same_cycle() {
    let old = device_token(3600);
    let db = phone_with(&old, 0).await;
    let staged = stage_team(&db, "team-operator").await;
    let server = server_with(&old);
    server.lock().expect("server").refresh_requested = true;
    let stub = start_server(&server).await;
    let (worker, handle) = licensed_worker(&db, &stub.base_url, test_timing(), true);
    let (outcome, _) = worker.cycle_once().await;
    assert!(matches!(outcome, CycleOutcome::Synced { .. }), "{outcome:?}");
    assert_eq!(handle.status().blocker, None);
    assert_eq!(stub.requests_to(REFRESH).len(), 1);
    assert_eq!(token_of(&db).await, server.lock().expect("server").token);
    assert_eq!(outbox_status(&db, staged.id).await, "acked", "the kept work left");

    // A later request is served too: sync accepted this phone in between.
    server.lock().expect("server").refresh_requested = true;
    let (outcome, _) = worker.cycle_once().await;
    assert!(matches!(outcome, CycleOutcome::Synced { .. }), "{outcome:?}");
    assert_eq!(stub.requests_to(REFRESH).len(), 2);
}

/// The server renewed the token, its answers were lost: the phone asks again with the old one and
/// gets the same new one.
#[tokio::test]
async fn a_lost_answer_is_asked_again_with_the_stored_token() {
    let old = device_token(10 * DAY);
    let db = phone_with(&old, 10).await;
    let staged = stage_team(&db, "team-lost-answer").await;
    let server = server_with(&old);
    server.lock().expect("server").lose_answers = 3;
    let stub = start_server(&server).await;
    let (worker, _) = licensed_worker(&db, &stub.base_url, test_timing(), true);
    let (outcome, _) = worker.cycle_once().await;
    assert!(
        matches!(outcome, CycleOutcome::Retry { .. } | CycleOutcome::Offline { .. }),
        "not blocked, tried again soon: {outcome:?}"
    );
    assert_eq!(token_of(&db).await, old, "kept while there is no answer");
    let synced = tokio::time::timeout(Duration::from_secs(10), async {
        loop {
            let (outcome, wait) = worker.cycle_once().await;
            if matches!(outcome, CycleOutcome::Synced { .. }) {
                break;
            }
            tokio::time::sleep(wait).await;
        }
    })
    .await;
    assert!(synced.is_ok(), "recovers by itself");
    assert!(stub.requests_to(REFRESH).iter().all(|r| bearer(r) == old));
    assert_eq!(
        server.lock().expect("server").issued,
        1,
        "one new token, whatever was lost"
    );
    assert_eq!(token_of(&db).await, server.lock().expect("server").token);
    assert_eq!(outbox_status(&db, staged.id).await, "acked");
}

/// The app stops between the recorded answer and the first use of the new token: the next start uses
/// it. (Stopped before the record, the old token is still stored: the lost-answer case.)
#[tokio::test]
async fn a_stop_between_the_answer_and_its_use_loses_nothing() {
    let old = device_token(10 * DAY);
    let db = phone_with(&old, 10).await;
    let server = server_with(&old);
    let new = device_token(0);
    {
        let mut s = server.lock().expect("server");
        s.token.clone_from(&new);
        s.previous = Some(old.clone());
    }
    let recorded = record_phone_policy_refresh(&db, &old, &refreshed(&new, &json!({})).to_string())
        .await
        .expect("record");
    assert_eq!(recorded, PhoneRefreshRecord::Recorded);
    assert_eq!(token_of(&db).await, new);

    let stub = start_server(&server).await;
    let (worker, _) = licensed_worker(&db, &stub.base_url, test_timing(), true);
    let (outcome, _) = worker.cycle_once().await;
    assert!(matches!(outcome, CycleOutcome::Synced { .. }), "{outcome:?}");
    assert!(stub.requests().iter().all(|r| bearer(r) == new));
}

/// An answer counts for the activation it was asked for, a refusal too.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_token_changed_meanwhile_is_not_overwritten_nor_declared_dead() {
    let old = device_token(10 * DAY);
    let db = phone_with(&old, 10).await;
    let earlier = device_token(20 * DAY);
    let before = stored(&db).await;
    let recorded = record_phone_policy_refresh(&db, &earlier, &refreshed(&device_token(0), &json!({})).to_string())
        .await
        .expect("record");
    assert_eq!(recorded, PhoneRefreshRecord::AnotherActivation);
    assert_eq!(stored(&db).await, before);

    let replaced_by = device_token(60);
    let (during, to) = (db.clone(), replaced_by.clone());
    let stub = start_stub(move |req| match req.path.as_str() {
        REFRESH => {
            let (db, to) = (during.clone(), to.clone());
            tokio::task::block_in_place(|| {
                tokio::runtime::Handle::current().block_on(edit_licence_record_for_tests(&db, |record| {
                    record.activation_claim.as_mut().expect("claim").activation_token = to;
                }))
            })
            .expect("replaced while the refresh runs");
            status(401, json!({ "error": "token_superseded" }))
        }
        EXCHANGE => acked(req),
        PROBE => ok(json!({ "tenant_id": "tenant-1", "is_initialized": true })),
        _ => status(404, json!({ "error": "not_found" })),
    })
    .await;
    let (worker, _) = licensed_worker(&db, &stub.base_url, test_timing(), true);
    let (outcome, _) = worker.cycle_once().await;
    assert!(matches!(outcome, CycleOutcome::Synced { .. }), "{outcome:?}");
    assert_eq!(token_of(&db).await, replaced_by);
    assert!(stub.requests_to(EXCHANGE).iter().all(|r| bearer(r) == replaced_by));
}

/// An answer for another activation, or with a token not bound to this one, records nothing.
#[tokio::test]
async fn an_answer_for_another_activation_is_refused_whole() {
    let old = device_token(10 * DAY);
    let new = device_token(0);
    let db = phone_with(&old, 10).await;
    let before = stored(&db).await;
    let mut unsigned = refreshed(&new, &json!({}));
    unsigned["entitlement_envelope"] = Value::Null;
    let mut elsewhere = refreshed(&new, &json!({}));
    elsewhere["tenant_id"] = json!("tenant-2");
    for (case, answer) in [
        ("another organisation", elsewhere),
        (
            "a token this phone cannot read",
            refreshed("rotated-elsewhere", &json!({})),
        ),
        ("an older token", refreshed(&device_token(20 * DAY), &json!({}))),
        ("a new token without a signed envelope", unsigned),
        (
            "not a licence",
            json!({ "tenant_id": "tenant-1", "is_initialized": true }),
        ),
    ] {
        let recorded = record_phone_policy_refresh(&db, &old, &answer.to_string())
            .await
            .expect("record");
        let PhoneRefreshRecord::NotThisActivation(why) = recorded else {
            panic!("{case}: {recorded:?}");
        };
        assert!(!why.contains(&old) && !why.contains(&new), "{case}: {why}");
        assert_eq!(stored(&db).await, before, "{case}");
    }
}

#[tokio::test]
async fn a_removed_phone_learns_it_from_the_refresh_then_uploads_and_erases_itself() {
    let old = device_token(10 * DAY);
    let db = phone_with(&old, 10).await;
    let staged = stage_team(&db, "team-last-work").await;
    let stub = start_stub(|req| match req.path.as_str() {
        REFRESH | PROBE => status(403, json!({ "error": "device_wipe_required" })),
        EXCHANGE => acked(req),
        WIPE_CONFIRMED => ok(json!({ "ok": true })),
        _ => status(404, json!({ "error": "not_found" })),
    })
    .await;
    let (worker, _) = licensed_worker(&db, &stub.base_url, test_timing(), true);
    let (outcome, wait) = worker.cycle_once().await;
    assert!(matches!(outcome, CycleOutcome::Blocked { .. }), "{outcome:?}");
    assert_eq!(wait, Duration::ZERO, "the removal starts at once");
    assert_eq!(token_of(&db).await, old, "kept for the final upload");
    assert_eq!(outbox_status(&db, staged.id).await, "pending");
    let pending = removal::pending(&db).await.expect("read").expect("removal recorded");
    assert_eq!(pending.kind, RemovalKind::Removed);

    worker.cycle_once().await;
    assert_eq!(
        outbox_of(&stub.requests_to(EXCHANGE)[0])[0]["entity_sync_id"],
        "team-last-work"
    );
    assert_eq!(stub.requests_to(WIPE_CONFIRMED).len(), 1);
    assert!(stored_licence_record_for_tests(&db).await.is_err(), "erased");
}

/// The licence was renewed in the console after it expired here: the phone, "not licensed" and with
/// nobody to accept new terms, gets the signed envelope; the unsigned claim terms are not extended.
#[tokio::test]
async fn extended_terms_do_not_stop_the_renewal_and_a_renewed_licence_reaches_the_phone() {
    let old = device_token(3600);
    let db = phone_with(&old, 0).await;
    apply(&db, envelope("active", 60, &days_ago(2))).await;
    let staged = stage_team(&db, "team-renewed").await;
    let server = server_with(&old);
    server.lock().expect("server").changes = json!({
        "expires_at": "2099-06-30T00:00:00Z",
        "device_limit": 50,
        "offline_grace_hours": 720,
        "edition": "enterprise",
    });
    let stub = start_server(&server).await;

    // As before the refresh existed: blocked for good at the old expiry.
    let (pc, _) = licensed_worker(&db, &stub.base_url, test_timing(), false);
    assert!(is_blocked(&pc.cycle_once().await.0, BLOCKER_NOT_LICENSED));
    assert!(stub.requests().is_empty(), "a PC asks nothing here");

    let started = chrono::Utc::now();
    let (worker, _) = licensed_worker(&db, &stub.base_url, test_timing(), true);
    let (outcome, _) = worker.cycle_once().await;
    assert!(matches!(outcome, CycleOutcome::Synced { .. }), "{outcome:?}");
    assert_eq!(outbox_status(&db, staged.id).await, "acked");
    assert_eq!(valid_until(&db).await.as_deref(), Some("2099-06-30T00:00:00Z"));

    let record = stored_licence_record_for_tests(&db).await.expect("record");
    let claim = record.activation_claim.expect("claim");
    assert_eq!(claim.expires_at.as_deref(), Some(EXPIRES));
    assert_eq!(claim.device_limit, Some(5));
    assert_eq!(claim.offline_grace_hours, Some(GRACE_HOURS));
    assert_eq!(claim.license_tier.as_deref(), Some("professional"));
    let contact = record.reconciliation.last_success_at.expect("contact");
    assert!(chrono::DateTime::parse_from_rfc3339(&contact).expect("date") >= started);
}

/// A phone that cannot be signed in to without a network until it gets a new signed licence asks for
/// it as soon as it has a network, not a day after its last refresh: enrolled while its clock was
/// behind (nothing signed was stored), or used while its clock was ahead.
#[tokio::test]
async fn a_phone_in_need_of_a_signed_licence_does_not_wait_for_the_daily_refresh() {
    use crate::auth::offline_sign_in::{needs_signed_licence, record_use};
    for clock_was_ahead in [false, true] {
        let token = device_token(3600);
        let db = phone_with(&token, 0).await;
        let used_at = if clock_was_ahead {
            apply(&db, envelope("active", 60, EXPIRES)).await;
            chrono::Utc::now() + chrono::Duration::days(30)
        } else {
            chrono::Utc::now()
        };
        record_use(&db, used_at).await.expect("used");
        assert!(needs_signed_licence(&db, chrono::Utc::now()).await.expect("read"));

        let server = server_with(&token);
        let stub = start_server(&server).await;
        let (worker, _) = licensed_worker(&db, &stub.base_url, test_timing(), true);
        worker.cycle_once().await;
        assert_eq!(stub.requests_to(REFRESH).len(), 1, "clock ahead: {clock_was_ahead}");
        assert!(!needs_signed_licence(&db, chrono::Utc::now()).await.expect("read"));

        // Then the daily rhythm again, while the app is used and after a restart.
        record_use(&db, chrono::Utc::now()).await.expect("used");
        let (restarted, _) = licensed_worker(&db, &stub.base_url, test_timing(), true);
        restarted.cycle_once().await;
        assert_eq!(stub.requests_to(REFRESH).len(), 1, "clock ahead: {clock_was_ahead}");
    }
}

/// Reduced terms are taken, one by one; a forced update never locks the phone.
#[tokio::test]
async fn reduced_terms_are_taken_and_a_forced_update_does_not_lock_the_phone() {
    let old = device_token(10 * DAY);
    let db = phone_with(&old, 10).await;
    let server = server_with(&old);
    server.lock().expect("server").changes = json!({
        "expires_at": "2099-06-30T00:00:00Z",
        "offline_grace_hours": 24,
        "force_update_required": true,
        "force_min_app_version": "99.0.0",
        "update_channel": "beta",
    });
    let stub = start_server(&server).await;
    let (worker, _) = licensed_worker(&db, &stub.base_url, test_timing(), true);
    let (outcome, _) = worker.cycle_once().await;
    assert!(matches!(outcome, CycleOutcome::Synced { .. }), "{outcome:?}");
    let record = stored_licence_record_for_tests(&db).await.expect("record");
    assert_eq!(record.status, ProductLicenseActivationStatus::Active);
    assert_eq!(record.deny_reason_code, None);
    let claim = record.activation_claim.expect("claim");
    assert_eq!(claim.offline_grace_hours, Some(24));
    assert_eq!(claim.expires_at.as_deref(), Some(EXPIRES));
    assert_eq!(claim.force_update_required, Some(false));
    assert_eq!(claim.force_min_app_version, None);
    assert_eq!(claim.update_channel.as_deref(), Some("stable"));
    assert_ne!(claim.activation_token, old);
}

#[tokio::test]
async fn a_recorded_denial_stays_and_only_the_token_is_renewed() {
    for denial in [
        ProductLicenseActivationStatus::DeniedRevoked,
        ProductLicenseActivationStatus::DeniedExpired,
        ProductLicenseActivationStatus::DeniedSlotLimit,
        ProductLicenseActivationStatus::DeniedInvalid,
    ] {
        let old = device_token(10 * DAY);
        let db = phone_with(&old, 10).await;
        edit_licence_record_for_tests(&db, |record| {
            record.status = denial.clone();
            record.deny_reason_code = Some("recorded".into());
        })
        .await
        .expect("denial stored");
        let mut before = stored(&db).await;
        let server = server_with(&old);
        let stub = start_server(&server).await;
        let (worker, _) = licensed_worker(&db, &stub.base_url, test_timing(), true);
        worker.cycle_once().await;
        assert!(stub.requests().is_empty(), "{denial:?}: nothing asked");

        // Recorded while a refresh was already running.
        let new = device_token(0);
        let recorded = record_phone_policy_refresh(
            &db,
            &old,
            &refreshed(&new, &json!({ "offline_grace_hours": 1 })).to_string(),
        )
        .await
        .expect("record");
        assert_eq!(recorded, PhoneRefreshRecord::Recorded);
        let mut after = stored(&db).await;
        assert_eq!(after["activation_claim"]["activation_token"], json!(new));
        for record in [&mut before, &mut after] {
            record["activation_claim"]["activation_token"].take();
            record
                .as_object_mut()
                .expect("record")
                .remove("phone_policy_refreshed_at");
        }
        assert_eq!(after, before, "{denial:?} stays");
        assert_eq!(valid_until(&db).await, None, "{denial:?}: no entitlement taken");
    }
}

/// A phone enrolled while a forced update applied, `days` ago: the denial recorded with its minimum
/// (`record_claim_locked`).
async fn phone_enrolled_under_a_forced_update(token: &str, days: i64, minimum: &str) -> DatabaseConnection {
    let db = phone_with(token, days).await;
    let minimum = minimum.to_string();
    edit_licence_record_for_tests(&db, |record| {
        record.status = ProductLicenseActivationStatus::DeniedForceUpdateRequired;
        record.deny_reason_code = Some("force_update_required".into());
        record.deny_message = Some("update".into());
        record.forced_update_lift_allowed = true;
        let claim = record.activation_claim.as_mut().expect("claim");
        claim.force_update_required = Some(true);
        claim.force_min_app_version = Some(minimum);
    })
    .await
    .expect("denial stored");
    db
}

/// Without this, the app is updated and the phone still says "update required", for good.
#[tokio::test]
async fn a_forced_update_ends_by_itself_once_the_update_is_installed() {
    // Not installed yet: the token stays alive, asked once a day, and the denial stays.
    let old = device_token(10 * DAY);
    let db = phone_enrolled_under_a_forced_update(&old, 10, "99.0.0").await;
    let before = stored(&db).await;
    let server = server_with(&old);
    server.lock().expect("server").changes =
        json!({ "force_update_required": true, "force_min_app_version": "99.0.0" });
    let stub = start_server(&server).await;
    let timing = SyncTiming {
        phone_refresh_recheck: Duration::ZERO,
        ..test_timing()
    };
    let (worker, _) = licensed_worker(&db, &stub.base_url, timing, true);
    for _ in 0..3 {
        let (outcome, _) = worker.cycle_once().await;
        assert!(is_blocked(&outcome, BLOCKER_NOT_ACTIVATED), "{outcome:?}");
    }
    assert_eq!(stub.requests().len(), 1, "one refresh, nothing else");
    let after = stored(&db).await;
    assert_ne!(token_of(&db).await, old);
    for field in ["status", "deny_reason_code", "last_reconciled_at"] {
        assert_eq!(after[field], before[field], "{field}");
    }
    assert_eq!(after["activation_claim"]["force_update_required"], json!(true));

    // Installed: the next refresh ends it, although the daily one is not due.
    let token = device_token(3600);
    let db = phone_enrolled_under_a_forced_update(&token, 0, "0.0.1").await;
    let staged = stage_team(&db, "team-updated").await;
    let server = server_with(&token);
    server.lock().expect("server").changes =
        json!({ "force_update_required": false, "force_min_app_version": "0.0.1" });
    let stub = start_server(&server).await;
    let (worker, _) = licensed_worker(&db, &stub.base_url, test_timing(), true);
    let (outcome, _) = worker.cycle_once().await;
    assert!(matches!(outcome, CycleOutcome::Synced { .. }), "{outcome:?}");
    assert_eq!(outbox_status(&db, staged.id).await, "acked");
    let record = stored_licence_record_for_tests(&db).await.expect("record");
    assert_eq!(record.status, ProductLicenseActivationStatus::Active);
    assert_eq!((record.deny_reason_code, record.deny_message), (None, None));
    assert!(!record.forced_update_lift_allowed);
    let claim = record.activation_claim.expect("claim");
    assert_eq!(claim.force_update_required, Some(false));
    assert_eq!(claim.force_min_app_version.as_deref(), Some("0.0.1"));
}

/// The rule of a signed-out PC (`forced_update_installed`), and nothing looser.
#[tokio::test]
async fn a_forced_update_is_not_lifted_by_anything_else() {
    let lifting = json!({ "force_update_required": false, "force_min_app_version": "0.0.1" });
    for (case, minimum, liftable, changes) in [
        ("still forced", "0.0.1", true, json!({ "force_update_required": true })),
        (
            "nothing said",
            "0.0.1",
            true,
            json!({ "force_update_required": null, "force_min_app_version": "0.0.1" }),
        ),
        (
            "the minimum is dropped",
            "0.0.1",
            true,
            json!({ "force_update_required": false }),
        ),
        ("this app is below the minimum", "99.0.0", true, lifting.clone()),
        ("a denial recorded without its claim", "0.0.1", false, lifting.clone()),
    ] {
        let old = device_token(10 * DAY);
        let db = phone_enrolled_under_a_forced_update(&old, 0, minimum).await;
        edit_licence_record_for_tests(&db, |record| record.forced_update_lift_allowed = liftable)
            .await
            .expect("record");
        let mut before = stored(&db).await;
        let new = device_token(0);
        let recorded = record_phone_policy_refresh(&db, &old, &refreshed(&new, &changes).to_string())
            .await
            .expect("record");
        assert_eq!(recorded, PhoneRefreshRecord::Recorded, "{case}");
        let mut after = stored(&db).await;
        assert_eq!(after["activation_claim"]["activation_token"], json!(new), "{case}");
        for record in [&mut before, &mut after] {
            record["activation_claim"]["activation_token"].take();
            record["phone_policy_refreshed_at"].take();
        }
        assert_eq!(after, before, "{case}");
    }
}

/// An envelope that suspended the entitlements is a recorded denial; an older one never comes back.
#[tokio::test]
async fn a_suspension_in_force_and_a_newer_envelope_are_kept() {
    let later = "2099-06-30T00:00:00Z";
    for in_force in [envelope("suspended", 60, EXPIRES), envelope("active", -2, EXPIRES)] {
        let old = device_token(10 * DAY);
        let db = phone_with(&old, 10).await;
        apply(&db, in_force).await;
        let new = device_token(0);
        let answer = refreshed(&new, &json!({ "expires_at": later }));
        let recorded = record_phone_policy_refresh(&db, &old, &answer.to_string())
            .await
            .expect("record");
        assert_eq!(recorded, PhoneRefreshRecord::Recorded);
        assert_eq!(token_of(&db).await, new);
        assert_eq!(valid_until(&db).await.as_deref(), Some(EXPIRES));
    }
}

/// An envelope nobody signed is never taken. With the same token the renewal still counts: the server
/// accepted the token this phone holds.
#[tokio::test]
async fn a_badly_signed_envelope_is_not_taken() {
    let token = device_token(3600);
    let db = phone_with(&token, 0).await;
    apply(&db, envelope("active", 60, EXPIRES)).await;
    let started = chrono::Utc::now();
    let forged = |token: &str| {
        let mut answer = refreshed(token, &json!({ "expires_at": "2099-06-30T00:00:00Z" }));
        answer["entitlement_envelope"]["machine_slots"] = json!(500);
        answer.to_string()
    };
    let recorded = record_phone_policy_refresh(&db, &token, &forged(&token))
        .await
        .expect("record");
    assert_eq!(recorded, PhoneRefreshRecord::Recorded);
    assert_eq!(token_of(&db).await, token);
    assert_eq!(
        valid_until(&db).await.as_deref(),
        Some(EXPIRES),
        "the one in force stays"
    );
    let record = stored_licence_record_for_tests(&db).await.expect("record");
    let contact = record.reconciliation.last_success_at.expect("contact");
    assert!(chrono::DateTime::parse_from_rfc3339(&contact).expect("date") >= started);

    // A new token needs the signed server time that comes with it.
    let before = stored(&db).await;
    let recorded = record_phone_policy_refresh(&db, &token, &forged(&device_token(0)))
        .await
        .expect("record");
    assert!(
        matches!(recorded, PhoneRefreshRecord::NotThisActivation(_)),
        "{recorded:?}"
    );
    assert_eq!(stored(&db).await, before);
}

/// The licence server is overloaded or down when sync asks for a refresh: nothing is concluded, the
/// next one waits for the backoff, and the phone recovers.
#[tokio::test]
async fn an_overloaded_licence_server_is_asked_again_later() {
    for code in [429_u16, 500, 503] {
        let token = device_token(3600);
        let db = phone_with(&token, 0).await;
        let staged = stage_team(&db, "team-overload").await;
        let stub = start_stub(move |req| match req.path.as_str() {
            REFRESH => status(code, json!({ "error": "unavailable" })),
            _ => status(401, json!({ "error": "policy_refresh_required" })),
        })
        .await;
        let timing = SyncTiming {
            retry_base: Duration::from_secs(3600),
            retry_max: Duration::from_secs(3600),
            ..test_timing()
        };
        let (worker, _) = licensed_worker(&db, &stub.base_url, timing, true);
        for _ in 0..3 {
            let (outcome, wait) = worker.cycle_once().await;
            assert!(matches!(outcome, CycleOutcome::Retry { .. }), "{code}: {outcome:?}");
            assert!(wait > Duration::from_secs(60), "{code}: {wait:?}");
        }
        assert_eq!(stub.requests_to(REFRESH).len(), 1, "{code}: not at every cycle");
        assert_eq!(stub.requests_to(EXCHANGE).len(), 1, "{code}");
        assert_eq!(token_of(&db).await, token);
        assert_eq!(outbox_status(&db, staged.id).await, "pending");

        let server = server_with(&token);
        server.lock().expect("server").refresh_requested = true;
        stub.set_handler(move |req| answer(&server, req));
        worker.end_phone_refresh_wait();
        let (outcome, _) = worker.cycle_once().await;
        assert!(matches!(outcome, CycleOutcome::Synced { .. }), "{code}: {outcome:?}");
        assert_eq!(stub.requests_to(REFRESH).len(), 2, "{code}");
        assert_eq!(outbox_status(&db, staged.id).await, "acked");
    }
}

/// The daily refresh fails (no such route, server down, no answer) while sync works: the phone syncs in
/// that same cycle and at every idle interval after it, with the token it holds.
#[tokio::test]
async fn a_failed_daily_refresh_neither_stops_nor_slows_sync() {
    let failures: [(&str, fn() -> Reply); 3] = [
        ("no such route", || status(404, json!({ "error": "not_found" }))),
        ("server down", || status(503, json!({ "error": "unavailable" }))),
        ("no answer", || Reply::Drop),
    ];
    for (case, failure) in failures {
        let token = device_token(3600);
        let db = phone_with(&token, 1).await;
        let stub = start_stub(move |req| match req.path.as_str() {
            REFRESH => failure(),
            EXCHANGE => acked(req),
            PROBE => ok(json!({ "tenant_id": "tenant-1", "is_initialized": true })),
            _ => status(404, json!({ "error": "not_found" })),
        })
        .await;
        let timing = SyncTiming {
            retry_base: Duration::from_secs(3600),
            retry_max: Duration::from_secs(3600),
            ..test_timing()
        };
        let (worker, _) = licensed_worker(&db, &stub.base_url, timing, true);
        for cycle in 1..=3_usize {
            let staged = stage_team(&db, &format!("team-{cycle}")).await;
            let (outcome, wait) = worker.cycle_once().await;
            assert_eq!(outcome, CycleOutcome::Synced { more_work: false }, "{case}");
            assert_eq!(wait, timing.idle_interval, "{case}: the usual interval");
            assert_eq!(outbox_status(&db, staged.id).await, "acked", "{case}: work sent");
        }
        assert_eq!(stub.requests_to(REFRESH).len(), 1, "{case}: not at every cycle");
        assert!(
            stub.requests_to(EXCHANGE).iter().all(|r| bearer(r) == token),
            "{case}: the stored token stays in use"
        );
        assert_eq!(token_of(&db).await, token, "{case}");
    }
}

/// Inside the grace, only the tenant-status check refuses the token: one refresh, then the check uses
/// the new token; when the refresh does not cure it, no second one.
#[tokio::test]
async fn a_token_refused_by_the_removal_check_is_refreshed_once() {
    for cured in [true, false] {
        let old = device_token(3600);
        let db = phone_with(&old, 0).await;
        let new = device_token(0);
        let (sent, given) = (old.clone(), new.clone());
        let stub = start_stub(move |req| match req.path.as_str() {
            EXCHANGE => acked(req),
            REFRESH => ok(refreshed(&given, &json!({}))),
            PROBE if cured && bearer(req) != sent => ok(json!({ "tenant_id": "tenant-1", "is_initialized": true })),
            PROBE => status(401, json!({ "error": "token_superseded" })),
            _ => status(404, json!({ "error": "not_found" })),
        })
        .await;
        let timing = SyncTiming {
            phone_refresh_recheck: Duration::ZERO,
            ..test_timing()
        };
        let (worker, _) = licensed_worker(&db, &stub.base_url, timing, true);
        for _ in 0..4 {
            let (outcome, _) = worker.cycle_once().await;
            assert!(matches!(outcome, CycleOutcome::Synced { .. }), "{outcome:?}");
            worker.age_removal_probe(REMOVAL_PROBE_INTERVAL);
        }
        let probes = stub.requests_to(PROBE);
        assert_eq!(probes.len(), 4, "cured {cured}");
        assert_eq!(bearer(&probes[0]), old);
        assert!(probes[1..].iter().all(|r| bearer(r) == new), "cured {cured}");
        assert_eq!(stub.requests_to(REFRESH).len(), 1, "cured {cured}");
        assert_eq!(removal::pending(&db).await.expect("read"), None);
    }
}

/// "Sync now" is a person asking: a refresh that did not help before is tried once more, not at every
/// cycle after it. For sync's refusal and for the tenant-status check's.
#[tokio::test]
async fn sync_now_tries_one_more_refresh() {
    for refused_by in [EXCHANGE, PROBE] {
        let old = device_token(3600);
        let db = phone_with(&old, 0).await;
        let renewed = device_token(0);
        let stub = start_stub(move |req| match req.path.as_str() {
            REFRESH => ok(refreshed(&renewed, &json!({}))),
            path if path == refused_by => status(401, json!({ "error": "policy_refresh_required" })),
            EXCHANGE => acked(req),
            _ => status(404, json!({ "error": "not_found" })),
        })
        .await;
        let (worker, handle) = licensed_worker(&db, &stub.base_url, test_timing(), true);
        let commands = handle.take_receiver().expect("receiver");
        let cancel = CancellationToken::new();
        let task = tokio::spawn(worker.run(commands, cancel.clone()));
        let reach = |path: &'static str, n: usize| {
            let stub = &stub;
            async move {
                tokio::time::timeout(Duration::from_secs(20), async {
                    while stub.requests_to(path).len() < n {
                        tokio::time::sleep(Duration::from_millis(10)).await;
                    }
                })
                .await
                .is_ok()
            }
        };
        assert!(reach(REFRESH, 1).await, "{refused_by}");
        assert!(reach(EXCHANGE, 2).await, "{refused_by}: goes on with the renewed token");
        assert_eq!(stub.requests_to(REFRESH).len(), 1, "{refused_by}");
        handle.send(SyncCommand::RunNow);
        assert!(reach(REFRESH, 2).await, "{refused_by}: asked again on Sync now");
        // Several cycles (every 50 ms in tests).
        tokio::time::sleep(Duration::from_millis(300)).await;
        assert_eq!(stub.requests_to(REFRESH).len(), 2, "{refused_by}: once");
        cancel.cancel();
        let _ = tokio::time::timeout(Duration::from_secs(5), task).await;
    }
}

/// Sync refuses whatever token it gets, the refresh always succeeds: one refresh, then the refusal
/// stands (until the daily refresh).
#[tokio::test]
async fn a_refusal_a_refresh_does_not_cure_never_loops() {
    let old = device_token(3600);
    let db = phone_with(&old, 0).await;
    let staged = stage_team(&db, "team-kept").await;
    let renewed = device_token(0);
    let stub = start_stub(move |req| match req.path.as_str() {
        REFRESH => ok(refreshed(&renewed, &json!({}))),
        _ => status(401, json!({ "error": "policy_refresh_required" })),
    })
    .await;
    // Even when nothing else spaces the refreshes.
    let timing = SyncTiming {
        phone_refresh_recheck: Duration::ZERO,
        ..test_timing()
    };
    let (worker, handle) = licensed_worker(&db, &stub.base_url, timing, true);
    for cycle in 0..6 {
        let (outcome, _) = worker.cycle_once().await;
        assert!(
            is_blocked(&outcome, BLOCKER_ACTIVATION_REFUSED),
            "cycle {cycle}: {outcome:?}"
        );
    }
    assert_eq!(stub.requests_to(REFRESH).len(), 1);
    assert_eq!(stub.requests_to(EXCHANGE).len(), 2);
    assert_eq!(handle.status().blocker.as_deref(), Some(BLOCKER_ACTIVATION_REFUSED));
    assert_eq!(outbox_status(&db, staged.id).await, "pending");
}

/// A suspended customer: data and token kept, asked again later; once back, the phone syncs again
/// although its token never changed.
#[tokio::test]
async fn a_blocked_phone_keeps_everything_and_comes_back_with_the_same_token() {
    let token = device_token(3600);
    let db = phone_with(&token, 0).await;
    let staged = stage_team(&db, "team-suspended").await;
    let stub = start_stub(|_| status(403, json!({ "error": "tenant_inactive" }))).await;
    let (worker, _) = licensed_worker(&db, &stub.base_url, test_timing(), true);
    for _ in 0..3 {
        let (outcome, _) = worker.cycle_once().await;
        assert!(is_blocked(&outcome, BLOCKER_ACTIVATION_REFUSED), "{outcome:?}");
    }
    assert_eq!(
        stub.requests_to(EXCHANGE).len(),
        1,
        "the refused token is not sent to sync"
    );
    assert_eq!(stub.requests_to(REFRESH).len(), 1, "not at every re-check");
    assert_eq!(token_of(&db).await, token);
    assert_eq!(outbox_status(&db, staged.id).await, "pending");
    assert_eq!(removal::pending(&db).await.expect("read"), None);

    let server = server_with(&token);
    stub.set_handler(move |req| answer(&server, req));
    worker.end_phone_refresh_wait();
    let (outcome, _) = worker.cycle_once().await;
    assert!(matches!(outcome, CycleOutcome::Synced { .. }), "{outcome:?}");
    assert_eq!(token_of(&db).await, token, "unchanged");
    assert_eq!(outbox_status(&db, staged.id).await, "acked");
}

/// A phone refused without the erase marker, now locked, holding `token`.
async fn locked_phone_with(token: &str, days: i64) -> DatabaseConnection {
    let db = phone_with(token, days).await;
    removal::record(&db, RemovalKind::RevokedUnconfirmed)
        .await
        .expect("locked");
    db
}

async fn is_locked(db: &DatabaseConnection) -> bool {
    removal::pending(db)
        .await
        .expect("read")
        .is_some_and(|pending| pending.kind == RemovalKind::RevokedUnconfirmed)
}

/// Locked, then accepted again after its token was replaced (the answer was lost): the check alone
/// would answer 401 for ever.
#[tokio::test]
async fn a_locked_phone_accepted_again_with_a_replaced_token_is_unlocked() {
    let old = device_token(10 * DAY);
    let db = locked_phone_with(&old, 0).await;
    let staged = stage_team(&db, "team-reinstated").await;
    let new = device_token(4 * DAY);
    let server = server_with(&new);
    server.lock().expect("server").previous = Some(old.clone());
    let stub = start_server(&server).await;
    let (worker, _) = licensed_worker(&db, &stub.base_url, test_timing(), true);
    let (outcome, _) = worker.cycle_once().await;
    assert!(matches!(outcome, CycleOutcome::Synced { .. }), "{outcome:?}");
    assert_eq!(removal::pending(&db).await.expect("read"), None, "lock lifted");
    assert_eq!(token_of(&db).await, new);
    assert_eq!(stub.requests_to(REFRESH).len(), 1);
    assert_eq!(
        bearer(&stub.requests_to(PROBE)[1]),
        new,
        "lifted by the check, asked again"
    );
    assert_eq!(outbox_status(&db, staged.id).await, "acked");
}

/// A refresh answer never lifts the lock: only the check does.
#[tokio::test]
async fn a_refresh_alone_never_unlocks_a_phone() {
    let refusals: [fn() -> Reply; 4] = [
        || status(401, json!({ "error": "policy_refresh_required" })),
        || status(503, json!({ "error": "unavailable" })),
        || status(403, json!({ "error": "activation_revoked" })),
        || ok(json!({ "tenant_id": "tenant-2", "is_initialized": true })),
    ];
    for refusal in refusals {
        let old = device_token(10 * DAY);
        let db = locked_phone_with(&old, 0).await;
        let staged = stage_team(&db, "team-locked").await;
        let new = device_token(0);
        let (sent, given) = (old.clone(), new.clone());
        let stub = start_stub(move |req| match req.path.as_str() {
            REFRESH => ok(refreshed(&given, &json!({}))),
            PROBE if bearer(req) == sent => status(401, json!({ "error": "token_superseded" })),
            PROBE => refusal(),
            _ => status(404, json!({ "error": "not_found" })),
        })
        .await;
        let timing = SyncTiming {
            phone_refresh_recheck: Duration::ZERO,
            ..test_timing()
        };
        let (worker, _) = licensed_worker(&db, &stub.base_url, timing, true);
        for _ in 0..4 {
            let (outcome, _) = worker.cycle_once().await;
            assert!(is_blocked(&outcome, BLOCKER_PHONE_LOCKED), "{outcome:?}");
            assert!(is_locked(&db).await);
        }
        assert_eq!(stub.requests_to(REFRESH).len(), 1, "no loop");
        assert!(stub.requests_to(EXCHANGE).is_empty());
        assert_eq!(token_of(&db).await, new);
        assert_eq!(outbox_status(&db, staged.id).await, "pending");
    }
}

/// Locked, and its token expired meanwhile: it says that it must be enrolled again, still locked and
/// with its work.
#[tokio::test]
async fn a_locked_phone_with_a_dead_token_asks_for_an_enrolment() {
    let dead = device_token(31 * DAY);
    let db = locked_phone_with(&dead, 31).await;
    let staged = stage_team(&db, "team-locked").await;
    let server = server_with(&dead);
    let stub = start_server(&server).await;
    let (worker, handle) = licensed_worker(&db, &stub.base_url, test_timing(), true);
    for _ in 0..3 {
        let (outcome, _) = worker.cycle_once().await;
        assert!(is_blocked(&outcome, BLOCKER_ENROLMENT_NEEDED), "{outcome:?}");
        let screen = handle.removal_status();
        assert_eq!(screen.phase, removal::RemovalPhase::Blocked);
        assert_eq!(
            screen.last_error.map(|e| e.code).as_deref(),
            Some(BLOCKER_ENROLMENT_NEEDED)
        );
        assert!(is_locked(&db).await);
    }
    assert_eq!(stub.requests_to(REFRESH).len(), 1);
    assert!(stub.requests_to(EXCHANGE).is_empty());
    assert_eq!(token_of(&db).await, dead);
    assert_eq!(outbox_status(&db, staged.id).await, "pending");
}

/// Locked, then removed by its administrator: what the refresh or the check with the renewed token
/// says of it is followed with the token the server takes now.
#[tokio::test]
async fn a_locked_phone_whose_removal_is_learned_through_a_refresh_uploads_then_erases_itself() {
    for from_refresh in [true, false] {
        let old = device_token(10 * DAY);
        let db = locked_phone_with(&old, 0).await;
        stage_team(&db, "team-last-work").await;
        let new = device_token(0);
        let (sent, given) = (old.clone(), new.clone());
        let stub = start_stub(move |req| match req.path.as_str() {
            PROBE if bearer(req) == sent => status(401, json!({ "error": "token_superseded" })),
            REFRESH if !from_refresh => ok(refreshed(&given, &json!({}))),
            PROBE | REFRESH => status(403, json!({ "error": "device_wipe_required" })),
            EXCHANGE => acked(req),
            WIPE_CONFIRMED => ok(json!({ "ok": true })),
            _ => status(404, json!({ "error": "not_found" })),
        })
        .await;
        let (worker, _) = licensed_worker(&db, &stub.base_url, test_timing(), true);
        worker.cycle_once().await;
        let valid = if from_refresh { &old } else { &new };
        let exchanges = stub.requests_to(EXCHANGE);
        assert_eq!(outbox_of(&exchanges[0])[0]["entity_sync_id"], "team-last-work");
        let confirmed = stub.requests_to(WIPE_CONFIRMED);
        assert_eq!(confirmed.len(), 1, "from the refresh {from_refresh}");
        assert!(exchanges.iter().chain(&confirmed).all(|r| bearer(r) == *valid));
        assert!(stored_licence_record_for_tests(&db).await.is_err(), "erased");
    }
}

/// Weeks without a network, until the token expired: it is dead, the phone says it must be enrolled
/// again and keeps its unsent work.
#[tokio::test]
async fn a_dead_token_asks_for_an_enrolment_and_keeps_the_work() {
    let dead = device_token(31 * DAY);
    for past_grace in [false, true] {
        let db = phone_with(&dead, 31).await;
        if past_grace {
            set_licence_contact_for_tests(&db, GRACE_HOURS, &days_ago(31))
                .await
                .expect("contact");
        }
        let staged = stage_team(&db, "team-unsent").await;
        let server = server_with(&dead);
        let stub = start_server(&server).await;
        let (worker, handle) = licensed_worker(&db, &stub.base_url, test_timing(), true);
        for _ in 0..3 {
            let (outcome, _) = worker.cycle_once().await;
            assert!(
                is_blocked(&outcome, BLOCKER_ENROLMENT_NEEDED),
                "past the grace {past_grace}: {outcome:?}"
            );
        }
        assert_eq!(handle.status().blocker.as_deref(), Some(BLOCKER_ENROLMENT_NEEDED));
        assert_eq!(stub.requests_to(REFRESH).len(), 1);
        assert!(stub.requests_to(EXCHANGE).is_empty());
        assert_eq!(token_of(&db).await, dead);
        assert_eq!(outbox_status(&db, staged.id).await, "pending");
        assert_eq!(removal::pending(&db).await.expect("read"), None, "nothing erased");

        // The screen before sign-in says so once the grace is over.
        let record = stored_licence_record_for_tests(&db).await.expect("record");
        let screen = onboarding_state_of(&db, &record).await.expect("state");
        assert_eq!(
            screen.deny_reason_code.as_deref(),
            past_grace.then_some(BLOCKER_ENROLMENT_NEEDED)
        );
    }

    // Past the grace without that verdict, connecting the phone is still what helps.
    let db = phone_with(&device_token(5 * DAY), 5).await;
    set_licence_contact_for_tests(&db, GRACE_HOURS, &days_ago(5))
        .await
        .expect("contact");
    let record = stored_licence_record_for_tests(&db).await.expect("record");
    let screen = onboarding_state_of(&db, &record).await.expect("state");
    assert_eq!(screen.deny_reason_code.as_deref(), Some(BLOCKER_OFFLINE_GRACE_EXPIRED));
}

/// Past the grace with a replaced token (a lost answer days ago): the tenant-status check answers
/// 401, the refresh renews the token and the contact, and the phone syncs.
#[tokio::test]
async fn past_the_grace_a_replaced_token_is_renewed() {
    let old = device_token(10 * DAY);
    let db = phone_with(&old, 0).await;
    set_licence_contact_for_tests(&db, GRACE_HOURS, &days_ago(5))
        .await
        .expect("contact");
    let new = device_token(4 * DAY);
    let server = server_with(&new);
    server.lock().expect("server").previous = Some(old.clone());
    let stub = start_server(&server).await;
    let (worker, _) = licensed_worker(&db, &stub.base_url, test_timing(), true);
    let (outcome, _) = worker.cycle_once().await;
    assert!(matches!(outcome, CycleOutcome::Synced { .. }), "{outcome:?}");
    assert_eq!(token_of(&db).await, new);
    assert_eq!(stub.requests_to(REFRESH).len(), 1);
}

/// A PC refreshes from its licence screen, never from this worker.
#[tokio::test]
async fn a_pc_never_refreshes_here() {
    let old = device_token(29 * DAY);
    let db = phone_with(&old, 29).await;
    let server = server_with(&old);
    let stub = start_server(&server).await;
    let (worker, _) = licensed_worker(&db, &stub.base_url, test_timing(), false);
    let (outcome, _) = worker.cycle_once().await;
    assert!(matches!(outcome, CycleOutcome::Synced { .. }), "{outcome:?}");

    server.lock().expect("server").refresh_requested = true;
    for _ in 0..2 {
        let (outcome, _) = worker.cycle_once().await;
        assert!(is_blocked(&outcome, BLOCKER_ACTIVATION_REFUSED), "{outcome:?}");
    }
    assert!(stub.requests_to(REFRESH).is_empty());
    assert_eq!(token_of(&db).await, old);
}
