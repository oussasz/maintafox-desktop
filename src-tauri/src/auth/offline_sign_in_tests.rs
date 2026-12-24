//! The offline sign-in rule, case by case: every condition on its own, allowed and refused.

use super::*;
use crate::activation::domain::{ActivationPolicySnapshot, ApplyMachineActivationInput};
use crate::commands::product_license::{edit_licence_record_for_tests, record_activation_claim_for_tests};

const DEVICE: &str = "fp-offline";
const HOURS: u32 = 72;

/// An activated device trusted for one person, its licence giving 72 hours, last contact at `contact`.
async fn licensed(contact: DateTime<Utc>, ends_at: Option<DateTime<Utc>>) -> (DatabaseConnection, i32) {
    let db = crate::db::test_db::seeded().await;
    let user_id = person(&db, "offline-person").await;
    crate::auth::device::register_device_trust(&db, user_id, DEVICE, None)
        .await
        .expect("trusted");
    record_activation_claim_for_tests(&db, "tenant-test", DEVICE, "token-1")
        .await
        .expect("claim");
    licence_in_force_for_tests(&db, HOURS, contact, ends_at).await;
    (db, user_id)
}

async fn person(db: &DatabaseConnection, username: &str) -> i32 {
    let now = Utc::now().to_rfc3339();
    db.execute(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        "INSERT INTO user_accounts
         (entity_sync_id, username, identity_mode, password_hash, is_active, is_admin, force_password_change,
          failed_login_attempts, created_at, updated_at, row_version)
         VALUES (?, ?, 'local', 'x', 1, 0, 0, 0, ?, ?, 1)",
        [
            format!("{username}-sync").into(),
            username.into(),
            now.clone().into(),
            now.into(),
        ],
    ))
    .await
    .expect("account");
    db.query_one(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        "SELECT id FROM user_accounts WHERE username = ?",
        [username.into()],
    ))
    .await
    .expect("query")
    .expect("row")
    .try_get("", "id")
    .expect("id")
}

async fn at(db: &DatabaseConnection, user_id: i32, now: DateTime<Utc>) -> Result<OfflineAccess, OfflineRefusal> {
    check(db, user_id, DEVICE, now).await.expect("check")
}

async fn run(db: &DatabaseConnection, sql: &str) {
    let done = db.execute_unprepared(sql).await.expect("sql");
    assert!(done.rows_affected() > 0, "changed nothing: {sql}");
}

#[tokio::test]
async fn inside_the_licence_period_it_is_allowed_and_past_it_refused() {
    let contact = Utc::now();
    let (db, user) = licensed(contact, None).await;
    let access = at(&db, user, contact + Duration::hours(1)).await.expect("allowed");
    assert!(access.until <= contact + Duration::hours(72), "{access:?}");
    assert!(access.until > contact + Duration::hours(71), "{access:?}");
    assert!(at(&db, user, contact + Duration::hours(71)).await.is_ok());
    assert_eq!(
        at(&db, user, contact + Duration::hours(73)).await,
        Err(OfflineRefusal::PeriodEnded)
    );
}

/// The licence check that fails for want of a network leaves the licence "degraded": this is the state
/// of every PC started offline.
#[tokio::test]
async fn a_licence_check_that_got_no_answer_does_not_refuse() {
    let contact = Utc::now();
    let (db, user) = licensed(contact, None).await;
    edit_licence_record_for_tests(&db, |record| {
        record.status = ProductLicenseActivationStatus::DegradedApiUnavailable;
    })
    .await
    .expect("edit");
    assert!(at(&db, user, contact + Duration::hours(2)).await.is_ok());
}

#[tokio::test]
async fn an_unknown_person_or_device_is_a_first_sign_in() {
    let contact = Utc::now();
    let (db, user) = licensed(contact, None).await;
    let other = person(&db, "never-here").await;
    assert_eq!(at(&db, other, contact).await, Err(OfflineRefusal::FirstSignIn));
    assert_eq!(
        check(&db, user, "another-device", contact).await.expect("check"),
        Err(OfflineRefusal::FirstSignIn)
    );
}

#[tokio::test]
async fn a_revoked_device_is_refused() {
    let contact = Utc::now();
    let (db, user) = licensed(contact, None).await;
    run(&db, "UPDATE trusted_devices SET is_revoked = 1").await;
    assert_eq!(at(&db, user, contact).await, Err(OfflineRefusal::DeviceRefused));
}

#[tokio::test]
async fn a_licence_the_server_refused_is_refused_with_its_reason() {
    use ProductLicenseActivationStatus as Status;
    let contact = Utc::now();
    let (db, user) = licensed(contact, None).await;
    for (status, refusal) in [
        (Status::DeniedRevoked, OfflineRefusal::LicenceRevoked),
        (Status::DeniedExpired, OfflineRefusal::LicenceExpired),
        (Status::DeniedSlotLimit, OfflineRefusal::LicenceRefused),
        (Status::DeniedForceUpdateRequired, OfflineRefusal::LicenceRefused),
        (Status::DeniedInvalid, OfflineRefusal::LicenceRefused),
        (Status::DeniedOfflineGraceExpired, OfflineRefusal::PeriodEnded),
        (Status::PendingOnlineValidation, OfflineRefusal::LicenceUnconfirmed),
        (Status::Uninitialized, OfflineRefusal::LicenceUnconfirmed),
    ] {
        edit_licence_record_for_tests(&db, |record| record.status = status.clone())
            .await
            .expect("edit");
        assert_eq!(at(&db, user, contact).await, Err(refusal), "{status:?}");
    }
}

/// The signed licence is refused by its own state, even with a usable record beside it.
#[tokio::test]
async fn a_signed_licence_that_is_not_active_is_refused() {
    let contact = Utc::now();
    let (db, user) = licensed(contact, None).await;
    for (state, refusal) in [
        ("suspended", OfflineRefusal::LicenceRevoked),
        ("revoked", OfflineRefusal::LicenceRevoked),
        ("expired", OfflineRefusal::LicenceExpired),
        ("grace", OfflineRefusal::LicenceExpired),
    ] {
        signed_licence_for_tests(&db, state, HOURS, contact, None).await;
        assert_eq!(at(&db, user, contact).await, Err(refusal), "{state}");
    }
    signed_licence_for_tests(&db, "active", HOURS, contact, None).await;
    assert!(at(&db, user, contact).await.is_ok());
}

/// The licence ends at its end date, even when the offline period would run longer.
#[tokio::test]
async fn a_licence_past_its_end_date_is_refused() {
    let contact = Utc::now();
    let (db, user) = licensed(contact, Some(contact + Duration::hours(10))).await;
    let access = at(&db, user, contact + Duration::hours(9)).await.expect("allowed");
    assert_eq!(access.until.timestamp(), (contact + Duration::hours(10)).timestamp());
    assert_eq!(
        at(&db, user, contact + Duration::hours(11)).await,
        Err(OfflineRefusal::LicenceExpired)
    );
}

/// A renewed licence reaches a phone in its signed envelope only: the end date of the enrolment stays
/// beside it (`phone_terms_kept_or_reduced`) and must not refuse the phone.
#[tokio::test]
async fn a_renewed_licence_is_followed_whatever_the_date_kept_beside_it() {
    let contact = Utc::now();
    let (db, user) = licensed(contact, Some(contact + Duration::days(365))).await;
    edit_licence_record_for_tests(&db, |record| {
        if let Some(claim) = record.activation_claim.as_mut() {
            claim.expires_at = Some((contact - Duration::days(1)).to_rfc3339());
        }
    })
    .await
    .expect("edit");
    assert!(at(&db, user, contact + Duration::hours(1)).await.is_ok());
}

/// The period is the signed one: a longer one written in the claim changes nothing, a shorter one is
/// followed.
#[tokio::test]
async fn the_shorter_of_the_signed_period_and_the_claim_counts() {
    let contact = Utc::now();
    for ends_at in [None, Some(contact + Duration::days(365))] {
        let (db, user) = licensed(contact, ends_at).await;
        for (claimed, allowed_at, refused_at) in [(Some(10_000), 71, 73), (Some(24), 23, 25), (None, 71, 73)] {
            edit_licence_record_for_tests(&db, |record| {
                if let Some(claim) = record.activation_claim.as_mut() {
                    claim.offline_grace_hours = claimed;
                }
            })
            .await
            .expect("edit");
            assert!(
                at(&db, user, contact + Duration::hours(allowed_at)).await.is_ok(),
                "{claimed:?}"
            );
            assert_eq!(
                at(&db, user, contact + Duration::hours(refused_at)).await,
                Err(OfflineRefusal::PeriodEnded),
                "{claimed:?}"
            );
        }
    }
}

/// A licence may give up to 720 hours; a sign-in without a network stops at 7 days.
#[tokio::test]
async fn never_more_than_seven_days_whatever_the_licence_says() {
    let contact = Utc::now();
    let (db, user) = licensed(contact, None).await;
    licence_in_force_for_tests(&db, 720, contact, None).await;
    assert!(at(&db, user, contact + Duration::hours(167)).await.is_ok());
    assert_eq!(
        at(&db, user, contact + Duration::hours(169)).await,
        Err(OfflineRefusal::PeriodEnded)
    );
}

/// Without a signed period that verifies over the terms stored here, nothing is allowed.
#[tokio::test]
async fn terms_that_are_not_the_signed_ones_are_refused() {
    let contact = Utc::now();
    for tampering in [
        "UPDATE entitlement_envelopes SET offline_grace_until = '2098-01-01T00:00:00Z'",
        "UPDATE entitlement_envelopes SET valid_until = '2098-01-01T00:00:00Z'",
        "UPDATE entitlement_envelopes SET signature = '00'",
        "UPDATE entitlement_envelopes SET key_id = 'unknown'",
    ] {
        let (db, user) = licensed(contact, None).await;
        run(&db, tampering).await;
        assert_eq!(
            at(&db, user, contact).await,
            Err(OfflineRefusal::LicenceUnconfirmed),
            "{tampering}"
        );
    }
}

#[tokio::test]
async fn without_a_licence_or_a_contact_it_is_refused() {
    let contact = Utc::now();
    let (db, user) = licensed(contact, None).await;
    edit_licence_record_for_tests(&db, |record| {
        record.last_reconciled_at = None;
        record.reconciliation.last_success_at = None;
    })
    .await
    .expect("edit");
    assert_eq!(at(&db, user, contact).await, Err(OfflineRefusal::LicenceUnconfirmed));

    let (db, user) = licensed(contact, None).await;
    edit_licence_record_for_tests(&db, |record| record.activation_claim = None)
        .await
        .expect("edit");
    assert_eq!(at(&db, user, contact).await, Err(OfflineRefusal::LicenceUnconfirmed));

    // Activated, but its signed licence never arrived.
    let db = crate::db::test_db::seeded().await;
    let user = person(&db, "no-envelope").await;
    crate::auth::device::register_device_trust(&db, user, DEVICE, None)
        .await
        .expect("trusted");
    record_activation_claim_for_tests(&db, "tenant-test", DEVICE, "token-1")
        .await
        .expect("claim");
    crate::commands::product_license::set_licence_contact_for_tests(&db, HOURS, &contact.to_rfc3339())
        .await
        .expect("contact");
    assert_eq!(at(&db, user, contact).await, Err(OfflineRefusal::LicenceUnconfirmed));
}

#[tokio::test]
async fn a_clock_set_back_before_the_last_contact_or_the_last_use_is_refused() {
    let contact = Utc::now();
    let (db, user) = licensed(contact, None).await;
    assert_eq!(
        at(&db, user, contact - Duration::hours(1)).await,
        Err(OfflineRefusal::ClockBack)
    );
    // A clock set right by a few minutes is not a clock set back.
    assert!(at(&db, user, contact - Duration::minutes(2)).await.is_ok());

    record_use(&db, contact + Duration::hours(40)).await.expect("used");
    assert_eq!(
        at(&db, user, contact + Duration::hours(10)).await,
        Err(OfflineRefusal::ClockBack)
    );
    assert!(at(&db, user, contact + Duration::hours(41)).await.is_ok());

    // An earlier use never moves it back.
    record_use(&db, contact + Duration::hours(10)).await.expect("used");
    assert_eq!(
        at(&db, user, contact + Duration::hours(20)).await,
        Err(OfflineRefusal::ClockBack)
    );
}

/// Once the period was seen to end, setting the clock back inside it gives nothing.
#[tokio::test]
async fn a_period_seen_to_end_is_not_reopened_by_the_clock() {
    let contact = Utc::now();
    let (db, user) = licensed(contact, None).await;
    record_use(&db, contact + Duration::hours(100)).await.expect("used");
    assert_eq!(
        at(&db, user, contact + Duration::hours(100)).await,
        Err(OfflineRefusal::PeriodEnded)
    );
    assert_eq!(
        at(&db, user, contact + Duration::hours(1)).await,
        Err(OfflineRefusal::ClockBack)
    );
}

/// A clock once a year ahead, then set right: told to connect (never to renew a valid licence), and in
/// order again with the next signed licence.
#[tokio::test]
async fn a_clock_once_ahead_is_put_right_by_the_next_signed_licence() {
    let contact = Utc::now();
    let ends_at = Some(contact + Duration::days(30));
    let (db, user) = licensed(contact, ends_at).await;
    record_use(&db, contact + Duration::days(365)).await.expect("used");
    assert_eq!(
        at(&db, user, contact + Duration::hours(1)).await,
        Err(OfflineRefusal::ClockBack)
    );
    licence_in_force_for_tests(&db, HOURS, contact, ends_at).await;
    assert!(at(&db, user, contact + Duration::hours(1)).await.is_ok());
}

/// A contact made while the clock is set back is dated by that clock: it does not hide the last use.
#[tokio::test]
async fn a_contact_under_a_clock_set_back_gives_no_time() {
    let contact = Utc::now();
    let (db, user) = licensed(contact, None).await;
    record_use(&db, contact + Duration::hours(80)).await.expect("used");
    let set_back = contact + Duration::hours(30);
    crate::commands::product_license::set_licence_contact_for_tests(&db, HOURS, &set_back.to_rfc3339())
        .await
        .expect("contact");
    assert_eq!(
        at(&db, user, set_back + Duration::hours(1)).await,
        Err(OfflineRefusal::ClockBack)
    );
}

/// The licence server's answer is refused when this device's clock is behind it, but the time it was
/// signed at counts: nobody used the app since, and the clock is still known to be behind.
#[tokio::test]
async fn the_time_signed_by_the_server_shows_a_clock_set_back() {
    let contact = Utc::now();
    let (db, user) = licensed(contact, None).await;
    let real_time = contact + Duration::days(10);
    let answer = signed_envelope_for_tests("active", HOURS, real_time, None);
    crate::commands::product_license::apply_claim_entitlement_envelope(&db, Some(answer))
        .await
        .expect("answer");
    assert_eq!(
        at(&db, user, contact + Duration::hours(1)).await,
        Err(OfflineRefusal::ClockBack)
    );

    // Not signed by the server: it says nothing.
    let (db, user) = licensed(contact, None).await;
    let mut forged = signed_envelope_for_tests("active", HOURS, contact, None);
    forged.issued_at = real_time.to_rfc3339();
    crate::commands::product_license::apply_claim_entitlement_envelope(&db, Some(forged))
        .await
        .expect("answer");
    assert!(at(&db, user, contact + Duration::hours(1)).await.is_ok());
}

async fn give_contract(db: &DatabaseConnection, user_id: i32, state: &str, until: &str) {
    let policy = ActivationPolicySnapshot {
        fingerprint_max_drift: 1,
        grace_hours: 72,
        offline_allowed_states: vec!["active".to_string()],
        reconnect_revocation_blocking: true,
    };
    let anchors = crate::activation::queries::current_anchor_hashes().expect("anchors");
    let contract = ApplyMachineActivationInput {
        contract_id: format!("contract-{state}-{until}"),
        machine_id: "machine".to_string(),
        slot_assignment_id: "slot".to_string(),
        slot_number: 1,
        slot_limit: 3,
        trust_score: 99,
        vps_version: 1,
        response_nonce: format!("nonce-{state}-{until}"),
        issued_at: Utc::now().to_rfc3339(),
        expires_at: "2099-01-01T00:00:00Z".to_string(),
        offline_grace_until: until.to_string(),
        revocation_state: state.to_string(),
        revocation_reason: None,
        anchor_hashes_json: serde_json::to_string(&anchors).expect("anchors"),
        policy_snapshot_json: serde_json::to_string(&policy).expect("policy"),
    };
    crate::activation::queries::apply_machine_activation(db, contract, Some(i64::from(user_id)))
        .await
        .expect("contract");
}

/// A machine activation contract is not needed, but one that refuses still refuses.
#[tokio::test]
async fn an_activation_contract_can_only_add_a_refusal() {
    let contact = Utc::now();
    let in_two_hours = (contact + Duration::hours(2)).to_rfc3339();
    let (db, user) = licensed(contact, None).await;
    give_contract(&db, user, "active", &in_two_hours).await;
    assert!(at(&db, user, contact + Duration::hours(1)).await.is_ok());
    assert_eq!(
        at(&db, user, contact + Duration::hours(3)).await,
        Err(OfflineRefusal::DeviceRefused)
    );

    for state in ["pending_revocation", "revoked"] {
        run(
            &db,
            &format!("UPDATE machine_activation_contracts SET revocation_state = '{state}'"),
        )
        .await;
        assert_eq!(
            at(&db, user, contact).await,
            Err(OfflineRefusal::DeviceRefused),
            "{state}"
        );
    }

    let (db, user) = licensed(contact, None).await;
    give_contract(&db, user, "active", "2099-01-03T00:00:00Z").await;
    crate::activation::queries::request_machine_rebind(
        &db,
        crate::activation::domain::RebindMachineActivationInput {
            reason: "hardware replaced".to_string(),
        },
        Some(i64::from(user)),
    )
    .await
    .expect("rebind");
    assert_eq!(at(&db, user, contact).await, Err(OfflineRefusal::DeviceRefused));
}
