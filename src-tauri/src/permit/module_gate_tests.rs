//! A module that is not in the licence never blocks the work of the others (owner decision
//! 2026-12-24): an order that needs a permit where permits are not sold, and the hours of the
//! technicians where training is not sold. Through the commands, so the licence and rights checks
//! run.

use sea_orm::DatabaseConnection;

use super::paper::{paper_permit_view, CODE_PAPER_PERMIT_TO_CONFIRM, PAPER_PERMIT_CONFIRMED};
use super::requirement_rules_tests::{admin, code_of, convert_request, exec, scalar, setup};
use crate::commands::wo::{list_wo_labor_people_impl, start_wo_impl};
use crate::errors::AppResult;
use crate::wo::domain::WorkOrder;
use crate::wo::execution::{resume_wo, start_wo, WoResumeInput, WoStartInput};
use crate::wo::execution_actor_tests::state_for;

/// A signed licence in force here, in `state` (`active`, `grace` or `expired`), without `off`.
pub(crate) async fn licence(db: &DatabaseConnection, state: &str, off: &[&str]) {
    let (valid_until, grace_until) = match state {
        "active" => ("2099-01-01T00:00:00Z", "2099-02-01T00:00:00Z"),
        "grace" => ("2020-01-01T00:00:00Z", "2099-02-01T00:00:00Z"),
        "expired" => ("2020-01-01T00:00:00Z", "2020-02-01T00:00:00Z"),
        other => panic!("unknown licence state {other}"),
    };
    let modules: serde_json::Map<String, serde_json::Value> =
        off.iter().map(|m| (m.to_string(), false.into())).collect();
    exec(
        db,
        &format!(
            "INSERT INTO entitlement_envelopes (envelope_id, lineage_version, issuer, key_id, signature_alg, tier, \
                 state, channel, machine_slots, feature_flags_json, capabilities_json, policy_json, issued_at, \
                 valid_from, valid_until, offline_grace_until, payload_hash, signature, verified_at, \
                 verification_result) \
             VALUES ('env-modules', 1, 'test', 'test', 'ed25519', 'professional', 'active', 'stable', 5, '{{}}', \
                 '{}', '{{}}', '2019-01-01T00:00:00Z', '2019-01-01T00:00:00Z', '{valid_until}', '{grace_until}', \
                 'hash', 'signature', '2019-01-01T00:00:00Z', 'verified')",
            serde_json::Value::Object(modules)
        ),
    )
    .await;
}

/// Signed in as `user`, who has already changed the seeded password: no command answers before that.
async fn signed_in(db: &DatabaseConnection, user: i64) -> crate::state::AppState {
    exec(
        db,
        &format!("UPDATE user_accounts SET force_password_change = 0 WHERE id = {user}"),
    )
    .await;
    state_for(db, i32::try_from(user).expect("user id")).await
}

/// A request flagged "sécurité" converted to a work order that requires a permit, ready to start.
async fn ready_order_from_a_safety_request(db: &DatabaseConnection, actor: i64) -> i64 {
    let result = convert_request(db, actor, true).await;
    assert!(
        result.permit_flag.requires_permit,
        "the safety request asks for a permit"
    );
    exec(
        db,
        &format!(
            "UPDATE work_orders SET status_id = (SELECT id FROM work_order_statuses WHERE code = 'ready') WHERE id = {}",
            result.wo_id
        ),
    )
    .await;
    result.wo_id
}

/// The start as the screen sends it, with the paper permit confirmed or not.
async fn start_input(db: &DatabaseConnection, wo_id: i64, paper_permit_confirmed: bool) -> WoStartInput {
    let row_version = scalar(db, &format!("SELECT row_version FROM work_orders WHERE id = {wo_id}")).await;
    serde_json::from_value(serde_json::json!({
        "wo_id": wo_id,
        "actor_id": 0,
        "expected_row_version": row_version,
        "paper_permit_confirmed": paper_permit_confirmed,
    }))
    .expect("start input")
}

#[tokio::test]
async fn without_the_permits_module_an_order_starts_once_the_paper_permit_is_confirmed() {
    let db = setup().await;
    let actor = admin(&db).await;
    licence(&db, "active", &["permits"]).await;
    let wo_id = ready_order_from_a_safety_request(&db, actor).await;
    let state = signed_in(&db, actor).await;
    let started = start_wo_impl(&state, start_input(&db, wo_id, true).await)
        .await
        .unwrap_or_else(|e| panic!("the order must start: {} {e:?}", code_of(&e)));
    assert_eq!(started.status_code.as_deref(), Some("in_progress"));
}

/// The engine's start, without the command's rights: what the gate alone answers in a licence state
/// where the command itself may be refused.
async fn start(db: &DatabaseConnection, wo_id: i64, actor: i64, confirmed: bool) -> AppResult<WorkOrder> {
    let mut input = start_input(db, wo_id, confirmed).await;
    input.actor_id = actor;
    start_wo(db, input).await
}

async fn confirmations(db: &DatabaseConnection, wo_id: i64) -> i64 {
    scalar(
        db,
        &format!("SELECT COUNT(*) FROM wo_change_events WHERE wo_id = {wo_id} AND action = '{PAPER_PERMIT_CONFIRMED}'"),
    )
    .await
}

#[tokio::test]
async fn the_paper_permit_is_asked_before_the_start_and_recorded_with_it() {
    let db = setup().await;
    let actor = admin(&db).await;
    licence(&db, "active", &["permits"]).await;
    let wo_id = ready_order_from_a_safety_request(&db, actor).await;
    let view = paper_permit_view(&db, wo_id).await.expect("view").expect("on paper");
    assert!(view.on_paper && view.confirmed_at.is_none() && view.confirmed_by_name.is_none());

    let err = start(&db, wo_id, actor, false).await.expect_err("asked first");
    assert_eq!(code_of(&err), CODE_PAPER_PERMIT_TO_CONFIRM, "{err:?}");
    assert_eq!(confirmations(&db, wo_id).await, 0);

    // A start refused for another reason leaves no confirmation behind.
    let mut stale = start_input(&db, wo_id, true).await;
    stale.actor_id = actor;
    stale.expected_row_version += 7;
    start_wo(&db, stale).await.expect_err("another version");
    assert_eq!(confirmations(&db, wo_id).await, 0);

    start(&db, wo_id, actor, true).await.expect("started");
    assert_eq!(confirmations(&db, wo_id).await, 1);
    assert_eq!(
        scalar(
            &db,
            &format!(
                "SELECT actor_id FROM wo_change_events WHERE wo_id = {wo_id} AND action = '{PAPER_PERMIT_CONFIRMED}'"
            )
        )
        .await,
        actor
    );
    let view = paper_permit_view(&db, wo_id).await.expect("view").expect("confirmed");
    assert!(view.on_paper && view.confirmed_at.is_some() && view.confirmed_by_name.is_some());
}

#[tokio::test]
async fn the_paper_permit_is_asked_again_when_the_work_resumes() {
    let db = setup().await;
    let actor = admin(&db).await;
    licence(&db, "active", &["permits"]).await;
    let wo_id = ready_order_from_a_safety_request(&db, actor).await;
    start(&db, wo_id, actor, true).await.expect("started");
    exec(
        &db,
        &format!(
            "UPDATE work_orders SET status_id = (SELECT id FROM work_order_statuses WHERE code = 'on_hold') WHERE id = {wo_id}"
        ),
    )
    .await;
    let resume = |confirmed: bool| {
        let db = &db;
        async move {
            let row_version = scalar(db, &format!("SELECT row_version FROM work_orders WHERE id = {wo_id}")).await;
            resume_wo(
                db,
                WoResumeInput {
                    wo_id,
                    actor_id: actor,
                    expected_row_version: row_version,
                    estimated_remaining_hours: None,
                    paper_permit_confirmed: confirmed,
                },
            )
            .await
        }
    };
    let err = resume(false).await.expect_err("asked first");
    assert_eq!(code_of(&err), CODE_PAPER_PERMIT_TO_CONFIRM, "{err:?}");
    let resumed = resume(true).await.expect("resumed");
    assert_eq!(resumed.status_code.as_deref(), Some("in_progress"));
    assert_eq!(confirmations(&db, wo_id).await, 2);
}

/// An order that needs no permit is never asked, with or without the module.
#[tokio::test]
async fn an_order_without_a_permit_requirement_starts_without_a_question() {
    for off in [&["permits"][..], &[][..]] {
        let db = setup().await;
        let actor = admin(&db).await;
        licence(&db, "active", off).await;
        let result = convert_request(&db, actor, false).await;
        assert!(!result.permit_flag.requires_permit);
        exec(
            &db,
            &format!(
                "UPDATE work_orders SET status_id = (SELECT id FROM work_order_statuses WHERE code = 'ready') WHERE id = {}",
                result.wo_id
            ),
        )
        .await;
        start(&db, result.wo_id, actor, false).await.expect("started");
        assert_eq!(confirmations(&db, result.wo_id).await, 0);
        assert!(paper_permit_view(&db, result.wo_id).await.expect("view").is_none());
    }
}

/// The gate asks what the licence is, never whether the module may be used now: a customer who has
/// permits keeps it in grace and after expiry, and without a stored licence. The paper confirmation
/// never stands in for a permit of the module.
#[tokio::test]
async fn with_the_permits_module_the_permit_is_still_required_whatever_the_state() {
    for state_name in ["active", "grace", "expired", "none"] {
        let db = setup().await;
        let actor = admin(&db).await;
        if state_name != "none" {
            licence(&db, state_name, &["training", "planning"]).await;
        }
        let wo_id = ready_order_from_a_safety_request(&db, actor).await;
        assert!(paper_permit_view(&db, wo_id).await.expect("view").is_none());
        for confirmed in [false, true] {
            let err = start(&db, wo_id, actor, confirmed)
                .await
                .expect_err("a permit is required");
            assert_eq!(code_of(&err), "PERMIT_REQUIRED_TO_START", "{state_name}: {err:?}");
        }
        assert_eq!(confirmations(&db, wo_id).await, 0, "{state_name}");
    }
}

/// A permit still open or a lock still fitted from when the module was there keeps its gate.
#[tokio::test]
async fn an_open_permit_or_a_fitted_lock_keeps_the_gate_after_the_module_left() {
    use super::tests::{
        add_isolation, advance_to_issued, apply_and_verify, assigned_wo_requiring_permit, create_from_wo,
        insert_equipment,
    };
    let db = super::tests::setup().await;
    let actor = admin(&db).await;
    let asset = insert_equipment(&db, "EQ-MG-LOCK").await;
    let (wo_id, _) = assigned_wo_requiring_permit(&db, asset).await;
    let wp = advance_to_issued(&db, create_from_wo(&db, "loto", wo_id).await.expect("permit")).await;
    let lock = apply_and_verify(&db, &add_isolation(&db, wp.id, "MCC-MG").await).await;
    licence(&db, "active", &["permits"]).await;

    let err = start(&db, wo_id, actor, true)
        .await
        .expect_err("the open permit decides");
    assert_eq!(code_of(&err), "PERMIT_NOT_ACTIVE", "{err:?}");

    // Cancelled with its lock still on the machine: never "on paper".
    exec(
        &db,
        &format!("UPDATE work_permits SET status = 'cancelled' WHERE id = {}", wp.id),
    )
    .await;
    let err = start(&db, wo_id, actor, true)
        .await
        .expect_err("a lock is still fitted");
    assert_eq!(code_of(&err), "PERMIT_REQUIRED_TO_START", "{err:?}");
    assert!(paper_permit_view(&db, wo_id).await.expect("view").is_none());

    // Its removal verified: nothing of the module holds the machine any more.
    exec(
        &db,
        &format!(
            "UPDATE permit_isolations SET removal_verified_at = strftime('%Y-%m-%dT%H:%M:%SZ','now') WHERE id = {}",
            lock.id
        ),
    )
    .await;
    let err = start(&db, wo_id, actor, false).await.expect_err("asked first");
    assert_eq!(code_of(&err), CODE_PAPER_PERMIT_TO_CONFIRM, "{err:?}");
    start(&db, wo_id, actor, true).await.expect("started");
}

#[tokio::test]
async fn without_the_training_module_the_technicians_hours_can_be_booked() {
    let db = setup().await;
    let actor = admin(&db).await;
    exec(
        &db,
        "INSERT INTO personnel (employee_code, full_name, availability_status) \
         VALUES ('MG-1', 'Technicien Un', 'available'), ('MG-2', 'Technicien Deux', 'available')",
    )
    .await;
    licence(&db, "active", &["training"]).await;
    let state = signed_in(&db, actor).await;
    let people = list_wo_labor_people_impl(&state).await.expect("people");
    let names = format!("{people:?}");
    assert!(
        names.contains("Technicien Un") && names.contains("Technicien Deux"),
        "personnel is in the licence: its people can be booked, got {names}"
    );
}

/// Neither right's module in the licence: refused for the module, as before.
#[tokio::test]
async fn without_training_and_personnel_the_people_are_not_listed() {
    let db = setup().await;
    let actor = admin(&db).await;
    exec(
        &db,
        "INSERT INTO personnel (employee_code, full_name, availability_status) VALUES ('MG-1', 'Technicien Un', 'available')",
    )
    .await;
    licence(&db, "active", &["training", "personnel"]).await;
    let state = signed_in(&db, actor).await;
    let people = list_wo_labor_people_impl(&state).await.expect("people");
    assert!(!format!("{people:?}").contains("Technicien Un"), "{people:?}");
}
