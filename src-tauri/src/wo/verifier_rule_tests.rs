//! Who may verify a work order (CMMS Advisor 2026-12-24): nobody who did the work or was its
//! responsible at a finish, over every cycle; on a permit or safety order whatever the site chose.

use super::*;
use crate::wo::closeout::{get_verifications, reopen_wo, WoReopenInput};

const ALWAYS_OTHER: &str = "GATE_CLOSEOUT_VERIFIER_ALWAYS_OTHER";
const RESPONSIBLE: &str = "GATE_CLOSEOUT_SELF_VERIFICATION";
const LABOUR: &str = "GATE_CLOSEOUT_VERIFIER_RECORDED_LABOUR";
const SAFETY_MARKS: [&str; 4] = ["a safety request", "a permit", "a lifted permit", "a paper permit"];

/// An account with the same sync identity on every PC.
async fn person(db: &DatabaseConnection, name: &str) -> i64 {
    exec(
        db,
        "INSERT INTO user_accounts (entity_sync_id, username, display_name, identity_mode, password_hash, is_active, \
         is_admin, force_password_change, failed_login_attempts, created_at, updated_at, row_version) \
         VALUES ('user-' || ?1, ?1, ?1, 'local', 'no-login-needed', 1, 0, 0, 0, datetime('now'), datetime('now'), 1)",
        vec![name.into()],
    )
    .await;
    text(
        db,
        "SELECT CAST(id AS TEXT) FROM user_accounts WHERE username = ?",
        vec![name.into()],
    )
    .await
    .and_then(|id| id.parse().ok())
    .expect("account")
}

async fn name_responsible(db: &DatabaseConnection, wo_id: i64, who: i64) {
    exec(
        db,
        "UPDATE work_orders SET primary_responsible_id = ? WHERE id = ?",
        vec![who.into(), wo_id.into()],
    )
    .await;
}

/// Hours of `who`, typed by the administrator.
async fn hours_of(db: &DatabaseConnection, wo_id: i64, who: i64) -> i64 {
    crate::wo::labor::add_labor_entry_by(
        db,
        crate::wo::labor::AddLaborInput {
            wo_id,
            intervener_id: who,
            skill_id: None,
            started_at: Some("2026-04-10T08:00:00Z".into()),
            ended_at: Some("2026-04-10T10:00:00Z".into()),
            hours_worked: None,
            hourly_rate: None,
            notes: None,
        },
        Some(admin_id(db).await),
    )
    .await
    .expect("hours")
    .id
}

/// Gives the rows of an order the sync identity that the capture gives them on an activated PC.
async fn identified(db: &DatabaseConnection, wo_id: i64) {
    for (table, col) in [
        ("work_order_verifications", "work_order_id"),
        ("wo_state_transition_log", "wo_id"),
    ] {
        exec(
            db,
            &format!("UPDATE {table} SET entity_sync_id = '{table}-' || id WHERE entity_sync_id IS NULL AND {col} = ?"),
            vec![wo_id.into()],
        )
        .await;
    }
}

/// The administrator presses "finish".
async fn finish(db: &DatabaseConnection, wo_id: i64) {
    crate::wo::execution::complete_wo_mechanically(
        db,
        crate::wo::execution::WoMechCompleteInput {
            wo_id,
            actor_id: admin_id(db).await,
            expected_row_version: row_version_of(db, wo_id).await,
            actual_end: None,
            actual_duration_hours: None,
            conclusion: None,
        },
    )
    .await
    .expect("finished");
}

/// An order of the site created, planned, started and finished by the administrator, who also typed
/// the hours: `responsible` was named, `worker` has the hours.
async fn finished(db: &DatabaseConnection, responsible: i64, worker: i64) -> (i64, String) {
    // Names the administrator first: replaced below, before any finish.
    let (wo_id, _) = create_wo_in_progress(db).await;
    exec(
        db,
        "UPDATE work_orders SET entity_id = ? WHERE id = ?",
        vec![SITE.into(), wo_id.into()],
    )
    .await;
    name_responsible(db, wo_id, responsible).await;
    hours_of(db, wo_id, worker).await;
    crate::wo::parts::confirm_no_parts_used(db, wo_id, admin_id(db).await)
        .await
        .expect("no parts");
    seed_rams_for_complete(db, wo_id).await;
    finish(db, wo_id).await;
    (wo_id, wo_sync(db, wo_id).await)
}

/// Back to planning, as the "reopen" button does it.
async fn back_to_planning(db: &DatabaseConnection, wo_id: i64) {
    reopen_wo(
        db,
        WoReopenInput {
            wo_id,
            actor_id: admin_id(db).await,
            expected_row_version: row_version_of(db, wo_id).await,
            reason: "La fuite est revenue".into(),
            target_status: Some("planning".into()),
            estimated_remaining_hours: None,
            paper_permit_confirmed: false,
        },
    )
    .await
    .expect("reopened to planning");
}

/// The walk's route: reopened to planning, someone else named, finished again.
async fn renamed_and_finished_again(db: &DatabaseConnection, wo_id: i64, new_responsible: i64) {
    back_to_planning(db, wo_id).await;
    name_responsible(db, wo_id, new_responsible).await;
    set_wo_status(db, wo_id, "in_progress").await;
    finish(db, wo_id).await;
}

async fn mark_safety(db: &DatabaseConnection, wo_id: i64, mark: &str) {
    let sql = match mark {
        "a safety request" => {
            "INSERT INTO intervention_requests (code, equipment_id, org_node_id, status, title, description, \
             origin_type, impact_level, reported_urgency, safety_flag, submitted_at, submitter_id, created_at, \
             updated_at) SELECT 'DI-RULE-' || ?1, 1, 1, 'submitted', 'Fuite', 'Fuite', 'operator', 'unknown', \
             'medium', 1, datetime('now'), id, datetime('now'), datetime('now') \
             FROM user_accounts WHERE username = 'admin'"
        }
        "a permit" => {
            "INSERT INTO work_permits (entity_sync_id, code, linked_work_order_id, permit_type_id, asset_id, entity_id, \
             status, row_version) SELECT 'rule-permit-' || ?1, 'PTW-RULE-' || ?1, ?1, id, 1, 1, 'closed', 1 \
             FROM permit_types ORDER BY id LIMIT 1"
        }
        "a lifted permit" => "UPDATE work_orders SET permit_rule_cleared_at = '2026-01-01T00:00:00Z' WHERE id = ?1",
        "a paper permit" => {
            "INSERT INTO wo_change_events (wo_id, action, actor_id, acted_at, requires_step_up, apply_result) \
             SELECT ?1, 'paper_permit_confirmed', id, datetime('now'), 0, 'applied' \
             FROM user_accounts WHERE username = 'admin'"
        }
        other => panic!("{other}"),
    };
    exec(db, sql, vec![wo_id.into()]).await;
    if mark == "a safety request" {
        exec(
            db,
            "UPDATE work_orders SET source_di_id = (SELECT id FROM intervention_requests WHERE code = 'DI-RULE-' || ?1) \
              WHERE id = ?1",
            vec![wo_id.into()],
        )
        .await;
    }
}

async fn refusal(db: &DatabaseConnection, wo_id: i64, by: i64, why: &str) -> String {
    verify_now(db, wo_id, by).await.expect_err(why)
}

/// Finished, reopened to planning, someone else named, finished: the first responsible still does not
/// verify it, though the hours are under another name and the site allows own verification.
#[tokio::test]
async fn naming_someone_else_after_the_work_does_not_make_a_verifier() {
    for mark in SAFETY_MARKS {
        let db = setup().await;
        let (admin, karim, nadia) = (
            admin_id(&db).await,
            person(&db, "karim").await,
            person(&db, "nadia").await,
        );
        set_rule(&db, SITE, SELF_VERIFICATION_SETTING, true).await;
        let (wo_id, _) = finished(&db, admin, karim).await;
        renamed_and_finished_again(&db, wo_id, nadia).await;
        mark_safety(&db, wo_id, mark).await;
        for (who, name) in [(admin, "first"), (nadia, "present"), (karim, "worker")] {
            let refused = refusal(&db, wo_id, who, name).await;
            assert!(refused.contains(ALWAYS_OTHER), "{mark}, {name}: {refused}");
        }
        let other = person(&db, "samia").await;
        verify_now(&db, wo_id, other).await.expect(mark);
    }
}

/// Hours in the verifier's name count while someone else is the responsible: through their login, or
/// through the personnel record of their account.
#[tokio::test]
async fn hours_exclude_the_verifier_whoever_is_responsible() {
    let db = setup().await;
    let (nadia, karim, samia) = (
        person(&db, "nadia").await,
        person(&db, "karim").await,
        person(&db, "samia").await,
    );
    let (wo_id, sync) = finished(&db, nadia, karim).await;
    let refused = refusal(&db, wo_id, karim, "by login").await;
    assert!(refused.contains(LABOUR), "{refused}");
    exec(
        &db,
        "INSERT INTO personnel (employee_code, full_name, availability_status) VALUES ('T-RULE', 'Samia Haddad', 'available')",
        vec![],
    )
    .await;
    exec(
        &db,
        "INSERT INTO work_order_interveners (work_order_id, personnel_id, started_at, ended_at, hours_worked) \
         VALUES (?, (SELECT id FROM personnel WHERE employee_code = 'T-RULE'), '2026-04-10T08:00:00Z', \
                 '2026-04-10T09:00:00Z', 1.0)",
        vec![wo_id.into()],
    )
    .await;
    exec(
        &db,
        "UPDATE user_accounts SET personnel_id = (SELECT id FROM personnel WHERE employee_code = 'T-RULE') WHERE id = ?",
        vec![samia.into()],
    )
    .await;
    let refused = refusal(&db, wo_id, samia, "by personnel record").await;
    assert!(refused.contains(LABOUR), "{refused}");
    mark_safety(&db, wo_id, "a lifted permit").await;
    for who in [karim, samia] {
        let refused = refusal(&db, wo_id, who, "safety order").await;
        assert!(refused.contains(ALWAYS_OTHER), "{refused}");
    }
    let by = user_sync_of(&db, karim).await;
    let outcome = apply(
        &db,
        "work_order_verifications",
        "ver-labour",
        &verification_row(&sync, &by),
    )
    .await;
    assert_eq!(code(&outcome), Some(codes::VERIFIER_RECORDED_LABOUR), "{outcome:?}");
}

/// A labour line may be deleted once the order is back in planning: the finish before it still names
/// the person.
#[tokio::test]
async fn deleting_the_hours_after_a_reopening_does_not_make_a_verifier() {
    let db = setup().await;
    let (nadia, karim) = (person(&db, "nadia").await, person(&db, "karim").await);
    let (wo_id, _) = finished(&db, nadia, nadia).await;
    crate::wo::closeout::reopen_wo(
        &db,
        WoReopenInput {
            wo_id,
            actor_id: nadia,
            expected_row_version: row_version_of(&db, wo_id).await,
            reason: "La fuite est revenue".into(),
            target_status: None,
            estimated_remaining_hours: None,
            paper_permit_confirmed: false,
        },
    )
    .await
    .expect("reopened");
    let line = hours_of(&db, wo_id, karim).await;
    finish(&db, wo_id).await;
    back_to_planning(&db, wo_id).await;
    crate::wo::labor::remove_labor_entry(&db, line, karim)
        .await
        .expect("deleted in planning");
    set_wo_status(&db, wo_id, "in_progress").await;
    finish(&db, wo_id).await;
    mark_safety(&db, wo_id, "a permit").await;
    let refused = refusal(&db, wo_id, karim, "worked in the second cycle").await;
    assert!(refused.contains(ALWAYS_OTHER), "{refused}");
}

/// The manager who created, planned, started and finished the order, typed the technician's hours,
/// confirmed the paper permit, and was named before being replaced: accepted.
#[tokio::test]
async fn managing_the_order_excludes_nobody() {
    for mark in SAFETY_MARKS {
        let db = setup().await;
        let (admin, nadia) = (admin_id(&db).await, person(&db, "nadia").await);
        let (wo_id, _) = finished(&db, nadia, nadia).await;
        mark_safety(&db, wo_id, mark).await;
        verify_now(&db, wo_id, admin).await.expect(mark);
        let shown = get_verifications(&db, wo_id).await.expect("read");
        assert!(!shown[0].self_verified, "{mark}");
    }
}

/// An ordinary order: refused with the site's rule off; with it on, accepted, marked and counted, and
/// still marked after a reopening that names someone else.
#[tokio::test]
async fn an_ordinary_order_follows_the_site_rule_for_everyone_who_did_the_work() {
    let db = setup().await;
    let (admin, nadia, karim) = (
        admin_id(&db).await,
        person(&db, "nadia").await,
        person(&db, "karim").await,
    );
    let (wo_id, _) = finished(&db, admin, karim).await;
    renamed_and_finished_again(&db, wo_id, nadia).await;
    let refused = refusal(&db, wo_id, admin, "off by default").await;
    assert!(refused.contains(RESPONSIBLE), "{refused}");
    let refused = refusal(&db, wo_id, karim, "off by default").await;
    assert!(refused.contains(LABOUR), "{refused}");

    set_rule(&db, SITE, SELF_VERIFICATION_SETTING, true).await;
    verify_now(&db, wo_id, admin).await.expect("the site allows it");
    let counted = crate::settings::site::list_site_settings(&db, SELF_VERIFICATION_SETTING)
        .await
        .expect("rules");
    assert_eq!(counted[0].self_decisions_this_month, Some(1));
    renamed_and_finished_again(&db, wo_id, nadia).await;
    let shown = get_verifications(&db, wo_id).await.expect("read");
    assert!(shown.iter().all(|v| v.self_verified), "{shown:?}");
}

/// A verification of an ordinary order recorded under the rule before this version (by someone with
/// hours, while another person is the responsible) is still received and still closes.
#[tokio::test]
async fn an_ordinary_verification_already_recorded_still_closes() {
    let db = setup().await;
    let (nadia, karim) = (person(&db, "nadia").await, person(&db, "karim").await);
    let (wo_id, sync) = finished(&db, nadia, karim).await;
    let by = user_sync_of(&db, karim).await;
    assert!(verify_now(&db, wo_id, karim).await.is_err(), "not a new one");
    let outcome = apply(
        &db,
        "work_order_verifications",
        "ver-095",
        &verification_row(&sync, &by),
    )
    .await;
    assert!(matches!(outcome, ApplyOutcome::Applied), "{outcome:?}");
    let closed = close_here(&db, wo_id).await.expect("closed");
    assert_eq!(closed.status_code.as_deref(), Some("closed"));
}

/// The same on a safety order: it no longer closes; another person verifies it, without reopening.
#[tokio::test]
async fn a_safety_order_verified_earlier_by_who_did_it_is_verified_again() {
    let db = setup().await;
    let (nadia, karim) = (person(&db, "nadia").await, person(&db, "karim").await);
    let (wo_id, sync) = finished(&db, nadia, karim).await;
    let by = user_sync_of(&db, karim).await;
    let outcome = apply(
        &db,
        "work_order_verifications",
        "ver-094",
        &verification_row(&sync, &by),
    )
    .await;
    assert!(matches!(outcome, ApplyOutcome::Applied), "{outcome:?}");
    mark_safety(&db, wo_id, "a lifted permit").await;
    let refused = format!("{:?}", close_here(&db, wo_id).await.expect_err("not independent"));
    assert!(refused.contains("GATE_CLOSEOUT_VERIFIER_NOT_INDEPENDENT"), "{refused}");
    verify_here(&db, wo_id).await;
    let closed = close_here(&db, wo_id).await.expect("verified by someone else");
    assert_eq!(closed.status_code.as_deref(), Some("closed"));
}

/// On another PC, where the accounts have other local numbers, the earlier responsible is recognised:
/// while the finish is still in the inbox, then once applied.
#[tokio::test]
async fn the_earlier_responsible_is_recognised_on_another_pc() {
    let source = setup().await;
    let (nadia, karim) = (person(&source, "nadia").await, person(&source, "karim").await);
    let (wo_id, sync) = finished(&source, nadia, karim).await;
    renamed_and_finished_again(&source, wo_id, karim).await;
    let rows = rows_of(&source, wo_id, CHILD_TABLES).await;
    let finishes: Vec<_> = rows_of(&source, wo_id, &[("wo_action_events", "wo_id")])
        .await
        .into_iter()
        .filter(|(_, _, row)| row.get("action_code") == Some(&json!("completed")))
        .collect();
    assert_eq!(finishes.len(), 2);
    let wo_row = wire(&source, "work_orders", &sync).await;

    let target = setup().await;
    seed_test_equipment(&target).await;
    person(&target, "someone-only-here").await;
    let (karim_here, nadia_here) = (person(&target, "karim").await, person(&target, "nadia").await);
    assert_ne!(nadia_here, nadia);
    let result = receive(&target, "b-order", (&sync, &wo_row), &rows, 5).await;
    assert_eq!(result.conflicts, 0, "{:?}", conflict_codes(&target).await);
    let here: i64 = text(
        &target,
        "SELECT CAST(id AS TEXT) FROM work_orders WHERE entity_sync_id = ?",
        vec![sync.clone().into()],
    )
    .await
    .and_then(|id| id.parse().ok())
    .expect("order");
    mark_safety(&target, here, "a lifted permit").await;

    for (table, id, row) in &finishes {
        inbox(&target, "b-finishes", table, id, 1, row).await;
    }
    let refused = refusal(&target, here, nadia_here, "finish in the inbox").await;
    assert!(refused.contains(ALWAYS_OTHER), "{refused}");
    let result = materialize(&target).await;
    assert_eq!(result.conflicts, 0, "{:?}", conflict_codes(&target).await);
    for (table, id, _) in &finishes {
        assert_eq!(inbox_status(&target, table, id).await.as_deref(), Some("applied"));
    }
    for who in [nadia_here, karim_here] {
        let refused = refusal(&target, here, who, "finish applied").await;
        assert!(refused.contains(ALWAYS_OTHER), "{refused}");
    }
    let outcome = apply(
        &target,
        "work_order_verifications",
        "ver-first",
        &verified_at(&sync, "user-nadia", chrono::Utc::now() + chrono::Duration::minutes(2)),
    )
    .await;
    assert_eq!(code(&outcome), Some(codes::SELF_VERIFICATION), "{outcome:?}");
}

/// A finish that names nobody (made before this version), or unreadable: no error, the present
/// responsible and the hours decide.
#[tokio::test]
async fn a_finish_that_names_nobody_leaves_the_present_rule() {
    let db = setup().await;
    let (admin, nadia, karim) = (
        admin_id(&db).await,
        person(&db, "nadia").await,
        person(&db, "karim").await,
    );
    let (wo_id, _) = finished(&db, admin, karim).await;
    renamed_and_finished_again(&db, wo_id, nadia).await;
    mark_safety(&db, wo_id, "a permit").await;
    for payload in [None, Some("{}"), Some("pas du json"), Some("[1]")] {
        exec(
            &db,
            "UPDATE wo_action_events SET payload_json = ? WHERE wo_id = ? AND action_code = 'completed'",
            vec![payload.map(str::to_string).into(), wo_id.into()],
        )
        .await;
        for who in [nadia, karim] {
            let refused = refusal(&db, wo_id, who, "present rule").await;
            assert!(refused.contains(ALWAYS_OTHER), "{payload:?}: {refused}");
        }
        verify_now(&db, wo_id, admin).await.expect("nobody knows");
    }
}

/// A closed order whose history arrives late stays closed, its verification as it was; only the mark,
/// calculated when shown, may change.
#[tokio::test]
async fn late_history_changes_nothing_stored_on_a_closed_order() {
    let db = setup().await;
    let (nadia, karim) = (person(&db, "nadia").await, person(&db, "karim").await);
    let (wo_id, sync) = finished(&db, nadia, karim).await;
    verify_here(&db, wo_id).await;
    close_here(&db, wo_id).await.expect("closed");
    identified(&db, wo_id).await;
    let verification = text(
        &db,
        "SELECT entity_sync_id FROM work_order_verifications WHERE work_order_id = ?",
        vec![wo_id.into()],
    )
    .await
    .expect("verification");
    let before = (
        wire(&db, "work_orders", &sync).await,
        wire(&db, "work_order_verifications", &verification).await,
    );
    let Value::Object(late) = json!({
        "_sync_format": "row.v1",
        "wo_sync_id": sync,
        "action_code": "completed",
        "acted_at": now(),
        "payload_json": json!({ "did_the_work": ["test-verifier-sync"] }).to_string(),
    }) else {
        unreachable!()
    };
    inbox(&db, "b-late", "wo_action_events", "late-finish", 1, &late).await;
    let result = materialize(&db).await;
    assert_eq!(result.conflicts, 0, "{:?}", conflict_codes(&db).await);
    let after = (
        wire(&db, "work_orders", &sync).await,
        wire(&db, "work_order_verifications", &verification).await,
    );
    assert_eq!(before, after);
    assert_eq!(wo_status(&db, wo_id).await, "closed");
    let shown = get_verifications(&db, wo_id).await.expect("read");
    assert!(shown[0].self_verified);
}

/// Two hours of `who`, as their phone sends them.
fn hours_from_a_phone(wo_sync: &str, who: &str) -> Payload {
    let Value::Object(hours) = json!({
        "_sync_format": "row.v1",
        "work_order_sync_id": wo_sync,
        "intervener_sync_id": who,
        "started_at": "2026-04-10T08:00:00Z",
        "ended_at": "2026-04-10T10:00:00Z",
        "hours_worked": 2.0,
        "changed_by_sync_id": who,
    }) else {
        unreachable!()
    };
    hours
}

/// Hours entered on a phone that was offline arrive once the order is finished: they wait in the
/// inbox, and count there already, for the verification and for the close.
#[tokio::test]
async fn hours_still_waiting_exclude_the_verifier() {
    let db = setup().await;
    let (nadia, karim) = (person(&db, "nadia").await, person(&db, "karim").await);
    let (wo_id, sync) = finished(&db, nadia, nadia).await;
    let hours = hours_from_a_phone(&sync, &user_sync_of(&db, karim).await);
    let verified = verification_row(&sync, &user_sync_of(&db, karim).await);
    let outcome = apply(&db, "work_order_verifications", "ver-before-hours", &verified).await;
    assert!(matches!(outcome, ApplyOutcome::Applied), "{outcome:?}");

    inbox(&db, "b-hours", "work_order_interveners", "late-hours", 1, &hours).await;
    materialize(&db).await;
    assert_eq!(
        inbox_status(&db, "work_order_interveners", "late-hours")
            .await
            .as_deref(),
        Some("deferred")
    );
    let refused = refusal(&db, wo_id, karim, "ordinary order").await;
    assert!(refused.contains(LABOUR), "{refused}");
    mark_safety(&db, wo_id, "a lifted permit").await;
    let refused = refusal(&db, wo_id, karim, "safety order").await;
    assert!(refused.contains(ALWAYS_OTHER), "{refused}");
    let refused = format!(
        "{:?}",
        close_here(&db, wo_id).await.expect_err("verified by the worker")
    );
    assert!(refused.contains("GATE_CLOSEOUT_VERIFIER_NOT_INDEPENDENT"), "{refused}");
    verify_here(&db, wo_id).await;
    close_here(&db, wo_id).await.expect("verified by someone else");
}

/// Nadia verified the first cycle and worked in the second: her verification is history on another PC
/// too, the order comes in with the valid one.
#[tokio::test]
async fn the_verifier_of_an_earlier_cycle_may_work_in_the_next() {
    let db = setup().await;
    let (nadia, karim) = (person(&db, "nadia").await, person(&db, "karim").await);
    let (wo_id, sync) = finished(&db, karim, karim).await;
    mark_safety(&db, wo_id, "a lifted permit").await;
    verify_now(&db, wo_id, nadia).await.expect("independent then");
    let first = text(
        &db,
        "SELECT verified_at FROM work_order_verifications WHERE work_order_id = ?",
        vec![wo_id.into()],
    )
    .await
    .expect("time");
    renamed_and_finished_again(&db, wo_id, nadia).await;
    let by = user_sync_of(&db, nadia).await;
    let history = with(verification_row(&sync, &by), &[("verified_at", json!(first))]);
    identified(&db, wo_id).await;
    let reopening = text(
        &db,
        "SELECT entity_sync_id FROM wo_state_transition_log WHERE wo_id = ? AND action = 'reopen'",
        vec![wo_id.into()],
    )
    .await
    .expect("reopening");
    let reopening_row = wire(&db, "wo_state_transition_log", &reopening).await;
    let outcome = apply(&db, "work_order_verifications", "ver-history", &history).await;
    assert!(matches!(outcome, ApplyOutcome::Applied), "{outcome:?}");
    // The reopening may still be in the inbox when the verification is judged.
    exec(
        &db,
        "DELETE FROM wo_state_transition_log WHERE wo_id = ? AND action = 'reopen'",
        vec![wo_id.into()],
    )
    .await;
    let outcome = apply(&db, "work_order_verifications", "ver-alone", &history).await;
    assert_eq!(code(&outcome), Some(codes::SELF_VERIFICATION), "{outcome:?}");
    inbox(
        &db,
        "b-reopening",
        "wo_state_transition_log",
        &reopening,
        1,
        &reopening_row,
    )
    .await;
    let outcome = apply(&db, "work_order_verifications", "ver-with", &history).await;
    assert!(matches!(outcome, ApplyOutcome::Applied), "{outcome:?}");
    // Made after it: judged as ever; and the history closes nothing.
    materialize(&db).await;
    let after = verified_at(&sync, &by, chrono::Utc::now() + chrono::Duration::minutes(2));
    let outcome = apply(&db, "work_order_verifications", "ver-after", &after).await;
    assert_eq!(code(&outcome), Some(codes::SELF_VERIFICATION), "{outcome:?}");
    assert!(close_here(&db, wo_id).await.is_err(), "nobody verified this cycle");
}

/// Hours that arrive once the order is closed are a conflict; the order is then reopened and finished
/// without them: they still count.
#[tokio::test]
async fn hours_refused_after_the_close_exclude_the_verifier_of_the_next_cycle() {
    let db = setup().await;
    let (nadia, karim) = (person(&db, "nadia").await, person(&db, "karim").await);
    let (wo_id, sync) = finished(&db, nadia, nadia).await;
    mark_safety(&db, wo_id, "a lifted permit").await;
    verify_here(&db, wo_id).await;
    close_here(&db, wo_id).await.expect("closed");
    let hours = hours_from_a_phone(&sync, &user_sync_of(&db, karim).await);
    inbox(&db, "b-too-late", "work_order_interveners", "too-late", 1, &hours).await;
    materialize(&db).await;
    assert_eq!(conflict_codes(&db).await, [codes::LABOUR_AFTER_CLOSE]);
    renamed_and_finished_again(&db, wo_id, nadia).await;
    let refused = refusal(&db, wo_id, karim, "worked in the first cycle").await;
    assert!(refused.contains(ALWAYS_OTHER), "{refused}");
    verify_here(&db, wo_id).await;
}
