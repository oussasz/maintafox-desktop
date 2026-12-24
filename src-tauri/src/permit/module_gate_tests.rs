//! A module that is not in the licence never blocks the work of the others (owner decision
//! 2026-12-24): an order that needs a permit where permits are not sold, and the hours of the
//! technicians where training is not sold. Through the commands, so the licence and rights checks
//! run.

use sea_orm::DatabaseConnection;

use super::paper::{paper_permit_view, CODE_PAPER_PERMIT_TO_CONFIRM, PAPER_PERMIT_CONFIRMED};
use super::requirement_rules_tests::{add_rule, admin, code_of, convert_request, exec, scalar, setup};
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

/// The answer counts for the permits the person was asked about, on the order they saw: an order
/// changed elsewhere is not asked about, and a type the plant's rules add while the question is
/// open is asked again.
#[tokio::test]
async fn a_confirmation_covers_only_the_permits_it_was_asked_for() {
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
    let version = || async { scalar(&db, &format!("SELECT row_version FROM work_orders WHERE id = {wo_id}")).await };
    let resume = |expected_row_version: i64, paper_permit_confirmed: bool| {
        resume_wo(
            &db,
            WoResumeInput {
                wo_id,
                actor_id: actor,
                expected_row_version,
                estimated_remaining_hours: None,
                paper_permit_confirmed,
            },
        )
    };
    let shown = version().await;
    for confirmed in [false, true] {
        let err = resume(shown - 1, confirmed).await.expect_err("a stale screen");
        assert!(code_of(&err).contains("GATE_RECORD_CHANGED_ELSEWHERE"), "{err:?}");
    }

    let err = resume(shown, false).await.expect_err("asked");
    assert_eq!(code_of(&err), CODE_PAPER_PERMIT_TO_CONFIRM, "{err:?}");
    assert_eq!(version().await, shown, "nothing to add yet");
    // Published while the question is open.
    add_rule(
        &db,
        "PUMPS_COLD",
        serde_json::json!({ "equipment_class_code": "PUMP", "permit_type_code": "cold_work" }),
    )
    .await;
    let err = resume(shown, true).await.expect_err("asked again for the new type");
    assert_eq!(code_of(&err), CODE_PAPER_PERMIT_TO_CONFIRM, "{err:?}");
    assert!(format!("{err:?}").contains("cold_work"), "{err:?}");
    assert_eq!(confirmations(&db, wo_id).await, 1, "the start only");

    let resumed = resume(version().await, true).await.expect("resumed");
    assert_eq!(resumed.status_code.as_deref(), Some("in_progress"));
    assert_eq!(confirmations(&db, wo_id).await, 2);
}

#[tokio::test]
async fn the_paper_permit_is_asked_again_when_the_work_is_reopened() {
    let db = setup().await;
    let actor = admin(&db).await;
    licence(&db, "active", &["permits"]).await;
    let wo_id = ready_order_from_a_safety_request(&db, actor).await;
    start(&db, wo_id, actor, true).await.expect("started");
    exec(
        &db,
        &format!(
            "UPDATE work_orders SET status_id = (SELECT id FROM work_order_statuses WHERE code = 'completed') WHERE id = {wo_id}"
        ),
    )
    .await;
    let reopen = |target: &'static str, confirmed: bool| {
        let db = &db;
        async move {
            let row_version = scalar(db, &format!("SELECT row_version FROM work_orders WHERE id = {wo_id}")).await;
            crate::wo::closeout::reopen_wo(
                db,
                crate::wo::closeout::WoReopenInput {
                    wo_id,
                    actor_id: actor,
                    expected_row_version: row_version,
                    reason: "La fuite est revenue".into(),
                    target_status: Some(target.into()),
                    estimated_remaining_hours: None,
                    paper_permit_confirmed: confirmed,
                },
            )
            .await
        }
    };
    let err = reopen("in_progress", false).await.expect_err("asked first");
    assert_eq!(code_of(&err), CODE_PAPER_PERMIT_TO_CONFIRM, "{err:?}");
    reopen("in_progress", true).await.expect("reopened");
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

/// An order from a safety request, from the request to the close, with the modules `off` left out of
/// the licence. What the modules in the licence ask for is given; nothing asks for the others.
/// `safety`: the request is flagged "sécurité", so its order requires a permit.
async fn whole_cycle_without(off: &[&str], safety: bool) {
    use crate::rbac::permissions::{DI_APPROVE, DI_VIEW, EQ_VIEW, OT_CLOSE, OT_EDIT, OT_VIEW};
    use crate::wo::closeout_tests::tests::advance_to_completed_verified;
    use crate::wo::execution::{assign_wo, pause_wo, plan_wo, WoAssignInput, WoPauseInput, WoPlanInput};
    use crate::wo::workflow::actions::mark_ready::{mark_wo_ready, WoMarkReadyInput};
    use crate::wo::workflow::actions::submit::{submit_wo, WoSubmitInput};

    let db = setup().await;
    let actor = admin(&db).await;
    licence(&db, "active", off).await;
    // The rights of the base work answer whatever is left out.
    for right in [DI_VIEW, DI_APPROVE, OT_VIEW, OT_EDIT, OT_CLOSE, EQ_VIEW] {
        crate::entitlements::queries::enforce_capability_for_permission(&db, right)
            .await
            .unwrap_or_else(|e| panic!("{off:?}: {right} {e:?}"));
    }
    let converted = convert_request(&db, actor, safety).await;
    let wo_id = converted.wo_id;
    let mut wo = crate::wo::queries::get_work_order(&db, wo_id)
        .await
        .expect("read")
        .expect("order");
    assert_eq!(
        wo.requires_permit, safety,
        "{off:?}: the danger is stored without the module"
    );
    if wo.status_code.as_deref() == Some("draft") {
        wo = submit_wo(
            &db,
            WoSubmitInput {
                wo_id,
                actor_id: actor,
                expected_row_version: wo.row_version,
            },
        )
        .await
        .unwrap_or_else(|e| panic!("{off:?}: submit {e:?}"));
    }
    wo = plan_wo(
        &db,
        WoPlanInput {
            wo_id,
            actor_id: actor,
            expected_row_version: wo.row_version,
            planner_id: Some(actor),
            planned_start: Some("2026-04-10T08:00:00Z".into()),
            planned_end: Some("2026-04-10T16:00:00Z".into()),
            shift: None,
            shift_class_version_id: None,
            clear_shift: false,
            expected_duration_hours: Some(8.0),
            planned_crew_size: None,
            clear_crew_size: false,
            planned_downtime_hours: None,
            urgency_code: None,
        },
    )
    .await
    .unwrap_or_else(|e| panic!("{off:?}: plan {e:?}"));
    wo = assign_wo(
        &db,
        WoAssignInput {
            wo_id,
            actor_id: actor,
            expected_row_version: wo.row_version,
            assigned_team_id: None,
            primary_responsible_id: Some(actor),
            scheduled_at: None,
            override_reason: "seule personne présente".into(),
        },
    )
    .await
    .unwrap_or_else(|e| panic!("{off:?}: assign {e:?}"));
    mark_wo_ready(
        &db,
        WoMarkReadyInput {
            wo_id,
            actor_id: actor,
            expected_row_version: wo.row_version,
        },
    )
    .await
    .unwrap_or_else(|e| panic!("{off:?}: ready {e:?}"));

    let state = signed_in(&db, actor).await;
    let on_paper = off.contains(&"permits");
    let started = start_wo_impl(&state, start_input(&db, wo_id, true).await).await;
    if safety && !on_paper {
        // The opposite: with permits in the licence, the same order still waits for its permit.
        let err = started.expect_err("a permit is required");
        assert_eq!(code_of(&err), "PERMIT_REQUIRED_TO_START", "{off:?}: {err:?}");
        return;
    }
    let started = started.unwrap_or_else(|e| panic!("{off:?}: start {e:?}"));
    list_wo_labor_people_impl(&state)
        .await
        .unwrap_or_else(|e| panic!("{off:?}: people {e:?}"));

    let reason = scalar(
        &db,
        "SELECT rv.id FROM reference_values rv JOIN reference_sets rs ON rs.id = rv.set_id AND rs.status = 'published' \
         JOIN reference_domains d ON d.id = rs.domain_id \
         WHERE UPPER(d.code) = 'WORK.DELAY_REASONS' AND UPPER(rv.code) = 'NO_PARTS' AND rv.is_active = 1 LIMIT 1",
    )
    .await;
    let paused = pause_wo(
        &db,
        WoPauseInput {
            wo_id,
            actor_id: actor,
            expected_row_version: started.row_version,
            delay_reason_id: reason,
            comment: None,
        },
    )
    .await
    .unwrap_or_else(|e| panic!("{off:?}: pause {e:?}"));
    let resumed = resume_wo(
        &db,
        WoResumeInput {
            wo_id,
            actor_id: actor,
            expected_row_version: paused.row_version,
            estimated_remaining_hours: None,
            paper_permit_confirmed: true,
        },
    )
    .await
    .unwrap_or_else(|e| panic!("{off:?}: resume {e:?}"));

    // Hours, no parts used, failure coding, completion and verification by someone else.
    let row_version = advance_to_completed_verified(&db, wo_id, resumed.row_version).await;
    let closed = crate::wo::closeout::close_wo(
        &db,
        crate::wo::closeout::WoCloseInput {
            wo_id,
            actor_id: actor,
            expected_row_version: row_version,
            no_downtime_attestation: Some(true),
            no_downtime_attestation_reason: Some("Machine à l'arrêt planifié".into()),
            ..Default::default()
        },
    )
    .await
    .unwrap_or_else(|e| panic!("{off:?}: close {e:?}"));
    assert_eq!(closed.status_code.as_deref(), Some("closed"), "{off:?}");
    let asked = if safety { 2 } else { 0 };
    assert_eq!(
        confirmations(&db, wo_id).await,
        asked,
        "{off:?}: the start and the resume"
    );
}

/// Every module sold separately, by its key in the licence.
const OPTIONAL: [&str; 12] = [
    "permits",
    "training",
    "personnel",
    "inventory",
    "planning",
    "pm",
    "inspections",
    "reports",
    "rams",
    "finance",
    "sync",
    "erp",
];

/// Each module left out alone, up to the close: an order without a danger never meets it.
#[tokio::test]
async fn no_single_missing_module_stops_an_ordinary_order() {
    for module in OPTIONAL {
        whole_cycle_without(&[module], false).await;
    }
}

/// Each module left out alone: only without the permits module does a safety order start on paper
/// (then up to the close); without any other one it still waits for its permit.
#[tokio::test]
async fn only_the_permits_module_changes_what_a_safety_order_asks() {
    for module in OPTIONAL {
        whole_cycle_without(&[module], true).await;
    }
}

/// The mixes a small company buys: the base alone, the base with the preventive module, everything
/// without the reliability module and permits.
#[tokio::test]
async fn a_safety_order_goes_from_the_request_to_the_close_in_every_mix_without_permits() {
    whole_cycle_without(&OPTIONAL, true).await;
    let with_preventive: Vec<&str> = OPTIONAL.into_iter().filter(|m| *m != "pm").collect();
    whole_cycle_without(&with_preventive, true).await;
    whole_cycle_without(&["permits", "rams"], true).await;
}
