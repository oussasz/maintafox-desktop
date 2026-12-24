//! A module that is not in the licence never blocks the work of the others (owner decision
//! 2026-12-24): an order that needs a permit where permits are not sold, and the hours of the
//! technicians where training is not sold. Through the commands, so the licence and rights checks
//! run.

use sea_orm::DatabaseConnection;

use super::requirement_rules_tests::{admin, code_of, convert_request, exec, scalar, setup};
use crate::commands::wo::{list_wo_labor_people_impl, start_wo_impl};
use crate::wo::execution::WoStartInput;
use crate::wo::execution_actor_tests::state_for;

/// A signed licence in force here, in `state` (`active`, `grace` or `expired`), without `off`.
async fn licence(db: &DatabaseConnection, state: &str, off: &[&str]) {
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
    let state = state_for(&db, i32::try_from(actor).expect("user id")).await;
    let started = start_wo_impl(&state, start_input(&db, wo_id, true).await)
        .await
        .unwrap_or_else(|e| panic!("the order must start: {} {e:?}", code_of(&e)));
    assert_eq!(started.status_code.as_deref(), Some("in_progress"));
}

#[tokio::test]
async fn with_the_permits_module_the_permit_is_still_required() {
    for state_name in ["active"] {
        let db = setup().await;
        let actor = admin(&db).await;
        licence(&db, state_name, &[]).await;
        let wo_id = ready_order_from_a_safety_request(&db, actor).await;
        let state = state_for(&db, i32::try_from(actor).expect("user id")).await;
        // The paper confirmation never stands in for a permit of the module.
        let err = start_wo_impl(&state, start_input(&db, wo_id, true).await)
            .await
            .expect_err("a permit is required");
        assert_eq!(code_of(&err), "PERMIT_REQUIRED_TO_START", "{state_name}: {err:?}");
    }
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
    let state = state_for(&db, i32::try_from(actor).expect("user id")).await;
    let people = list_wo_labor_people_impl(&state).await.expect("people");
    let names = format!("{people:?}");
    assert!(
        names.contains("Technicien Un") && names.contains("Technicien Deux"),
        "personnel is in the licence: its people can be booked, got {names}"
    );
}
