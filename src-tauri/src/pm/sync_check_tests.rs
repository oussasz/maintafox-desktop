//! The arrival re-check of received PM plans and versions (`pm::sync_check`): rights held here
//! now, four-eyes on a received approval or publish, a missing author applied and audited, a
//! delete past draft refused.

use sea_orm::DatabaseConnection;
use serde_json::{json, Value};

use super::four_eyes_tests::{exec, opt_out, person, plan_by, scalar, setup, sync_of, transition, version_by};
use crate::settings::site::InboundVerdict;

async fn wire(db: &DatabaseConnection, entity_type: &str, sync_id: &str) -> serde_json::Map<String, Value> {
    crate::permit::sync_check::local_wire(db, entity_type, sync_id)
        .await
        .expect("wire")
        .expect("row held")
}

async fn plan_sync(db: &DatabaseConnection, id: i64) -> String {
    crate::sync::identity::optional_entity_sync_id(db, "pm_plans", id)
        .await
        .expect("sync id")
        .expect("has a sync id")
}

/// A proposed plan as held here, received approved by `approver` (flagged self-approved or not).
fn approved_payload(
    held: &serde_json::Map<String, Value>,
    approver: &str,
    flagged: bool,
) -> serde_json::Map<String, Value> {
    let mut p = held.clone();
    p.insert("lifecycle_status".into(), json!("approved"));
    p.insert("approved_by_sync_id".into(), json!(approver));
    p.insert("approved_at".into(), json!("2026-12-11T08:00:00Z"));
    p.insert("self_approved".into(), json!(i64::from(flagged)));
    p.insert("changed_by_sync_id".into(), json!(approver));
    p
}

fn conflict_code(v: Option<InboundVerdict>) -> Option<&'static str> {
    match v {
        Some(InboundVerdict::Conflict { code, .. }) => Some(code),
        Some(InboundVerdict::Defer(why)) => panic!("unexpected wait: {why}"),
        None => None,
    }
}

#[tokio::test]
async fn a_received_approval_is_judged_with_the_rights_and_four_eyes_here() {
    let db = setup().await;
    let author = person(&db, "pm4e_rauthor", true).await;
    person(&db, "pm4e_rreviewer", true).await;
    person(&db, "pm4e_nobody", false).await;
    let plan = plan_by(&db, "PM-4E-R1", author).await;
    transition(&db, &plan, "proposed", author).await.expect("propose");
    let sync = plan_sync(&db, plan.id).await;
    let held = wire(&db, "pm_plans", &sync).await;
    let check = |p: serde_json::Map<String, Value>| {
        let db = &db;
        let sync = sync.clone();
        async move {
            crate::pm::sync_check::inbound_check(db, "pm_plans", &sync, &p)
                .await
                .expect("check")
        }
    };

    // Approved by someone without `pm.approve` here.
    let v = check(approved_payload(&held, &sync_of("pm4e_nobody"), false)).await;
    assert_eq!(conflict_code(v), Some("PM_CHANGE_UNAUTHORISED"));
    // Approved by its author on a four-eyes site (flagged or not).
    for flagged in [false, true] {
        let v = check(approved_payload(&held, &sync_of("pm4e_rauthor"), flagged)).await;
        assert_eq!(conflict_code(v), Some("PM_CHANGE_UNAUTHORISED"));
    }
    // Approved by a second person holding the right: applied.
    let v = check(approved_payload(&held, &sync_of("pm4e_rreviewer"), false)).await;
    assert_eq!(conflict_code(v), None);
    // An approval naming nobody.
    let mut nobody = approved_payload(&held, &sync_of("pm4e_rreviewer"), false);
    nobody.insert("approved_by_sync_id".into(), Value::Null);
    assert_eq!(conflict_code(check(nobody).await), Some("PM_CHANGE_AUTHOR_UNKNOWN"));
    // The site opted out here: a flagged self-approval is applied, an unflagged one is not.
    opt_out(&db, 1).await;
    let v = check(approved_payload(&held, &sync_of("pm4e_rauthor"), true)).await;
    assert_eq!(conflict_code(v), None);
    let v = check(approved_payload(&held, &sync_of("pm4e_rauthor"), false)).await;
    assert_eq!(conflict_code(v), Some("PM_CHANGE_UNAUTHORISED"));

    // A change without its author (a PC from before migration 308): applied and audited.
    let mut old = held.clone();
    old.insert("title".into(), json!("Renamed elsewhere"));
    old.remove("changed_by_sync_id");
    assert_eq!(conflict_code(check(old).await), None);
    assert_eq!(
        scalar(
            &db,
            &format!(
                "SELECT COUNT(*) FROM audit_events WHERE action_code = 'PM_CHANGE_AUTHOR_NOT_RECEIVED' AND target_id = '{sync}'"
            ),
        )
        .await,
        Some(1)
    );
    // A content change by someone without `pm.edit` here.
    let mut edit = held.clone();
    edit.insert("title".into(), json!("Renamed elsewhere"));
    edit.insert("changed_by_sync_id".into(), json!(sync_of("pm4e_nobody")));
    assert_eq!(conflict_code(check(edit).await), Some("PM_CHANGE_UNAUTHORISED"));
}

#[tokio::test]
async fn a_received_publish_is_four_eyes_here() {
    let db = setup().await;
    let author = person(&db, "pm4e_pauthor", true).await;
    let reviewer = person(&db, "pm4e_previewer", true).await;
    let plan = plan_by(&db, "PM-4E-P1", author).await;
    let proposed = transition(&db, &plan, "proposed", author).await.expect("propose");
    transition(&db, &proposed, "approved", reviewer).await.expect("approve");
    let v = version_by(&db, plan.id, author).await;
    let sync = crate::sync::identity::optional_entity_sync_id(&db, "pm_plan_versions", v.id)
        .await
        .expect("sync id")
        .expect("has one");
    let held = wire(&db, "pm_plan_versions", &sync).await;
    let published = |by: &str| {
        let mut p = held.clone();
        p.insert("status".into(), json!("published"));
        p.insert("published_by_sync_id".into(), json!(by));
        p.insert("published_at".into(), json!("2026-12-11T08:00:00Z"));
        p.insert("self_published".into(), json!(0));
        p
    };
    let by_author = published(&sync_of("pm4e_pauthor"));
    let v1 = crate::pm::sync_check::inbound_check(&db, "pm_plan_versions", &sync, &by_author)
        .await
        .expect("check");
    assert_eq!(conflict_code(v1), Some("PM_CHANGE_UNAUTHORISED"));
    let by_reviewer = published(&sync_of("pm4e_previewer"));
    let v2 = crate::pm::sync_check::inbound_check(&db, "pm_plan_versions", &sync, &by_reviewer)
        .await
        .expect("check");
    assert_eq!(conflict_code(v2), None);
}

#[tokio::test]
async fn a_received_delete_of_a_plan_past_draft_is_refused() {
    let db = setup().await;
    let author = person(&db, "pm4e_dauthor", true).await;
    let plan = plan_by(&db, "PM-4E-D1", author).await;
    let sync = plan_sync(&db, plan.id).await;
    // A draft, its deleter not recorded: applied, audited.
    let v = crate::pm::sync_check::inbound_delete_check(&db, "pm_plans", &sync)
        .await
        .expect("check");
    assert_eq!(conflict_code(v), None);
    transition(&db, &plan, "proposed", author).await.expect("propose");
    let v = crate::pm::sync_check::inbound_delete_check(&db, "pm_plans", &sync)
        .await
        .expect("check");
    assert_eq!(conflict_code(v), Some("PM_CHANGE_UNAUTHORISED"));
}

/// An author or a deleter not applied here yet: the row waits (never judged as nobody).
#[tokio::test]
async fn a_change_by_someone_not_here_yet_waits() {
    let db = setup().await;
    let author = person(&db, "pm4e_wauthor", true).await;
    let plan = plan_by(&db, "PM-4E-W1", author).await;
    transition(&db, &plan, "proposed", author).await.expect("propose");
    let sync = plan_sync(&db, plan.id).await;
    let held = wire(&db, "pm_plans", &sync).await;
    let v = crate::pm::sync_check::inbound_check(
        &db,
        "pm_plans",
        &sync,
        &approved_payload(&held, "user-sync-not-received-yet", false),
    )
    .await
    .expect("check");
    assert!(matches!(v, Some(InboundVerdict::Defer(_))), "{v:?}");
    let mut edit = held.clone();
    edit.insert("title".into(), json!("Renamed elsewhere"));
    edit.insert("changed_by_sync_id".into(), json!("user-sync-not-received-yet"));
    let v = crate::pm::sync_check::inbound_check(&db, "pm_plans", &sync, &edit)
        .await
        .expect("check");
    assert!(matches!(v, Some(InboundVerdict::Defer(_))), "{v:?}");
}

/// A received delete of a draft is judged with the `pm.delete` of its deleter, stamped on the row
/// before the delete (`pm::queries::stamp_pm_delete`).
#[tokio::test]
async fn a_received_delete_is_judged_with_its_deleter() {
    let db = setup().await;
    let author = person(&db, "pm4e_ddauthor", true).await;
    let nobody = person(&db, "pm4e_ddnobody", false).await;
    let plan = plan_by(&db, "PM-4E-D2", author).await;
    let sync = plan_sync(&db, plan.id).await;
    let stamp = |deleter: i64| {
        let db = &db;
        let id = plan.id;
        async move {
            exec(
                db,
                &format!(
                    "UPDATE pm_plans SET delete_requested_by_id = {deleter}, changed_by_id = {deleter} WHERE id = {id}"
                ),
            )
            .await;
        }
    };
    stamp(nobody).await;
    let v = crate::pm::sync_check::inbound_delete_check(&db, "pm_plans", &sync)
        .await
        .expect("check");
    assert_eq!(conflict_code(v), Some("PM_CHANGE_UNAUTHORISED"));
    stamp(author).await;
    let v = crate::pm::sync_check::inbound_delete_check(&db, "pm_plans", &sync)
        .await
        .expect("check");
    assert_eq!(conflict_code(v), None);
}

/// A local delete stamps its deleter and stages that change before the delete itself, so another
/// PC knows who deleted when the delete arrives.
#[tokio::test]
async fn a_local_delete_sends_its_deleter_before_the_delete() {
    use sea_orm::{ConnectionTrait, DbBackend, Statement, TransactionTrait};
    let db = crate::sync::test_support::started_db().await;
    let plan = crate::sync::test_support::RowFactory::new()
        .create(&db, "pm_plans")
        .await
        .expect("plan");
    // Nothing else of the factory's points at it (a draft about to be deleted).
    exec(
        &db,
        &format!(
            "UPDATE pm_plans SET current_version_id = NULL, covered_by_plan_id = NULL WHERE id = {}",
            plan.rowid
        ),
    )
    .await;
    crate::sync::capture::drain_capture_journal(&db).await.expect("staged");
    let rv = scalar(
        &db,
        &format!("SELECT row_version FROM pm_plans WHERE id = {}", plan.rowid),
    )
    .await
    .expect("row version");
    let deleter = crate::pm::four_eyes::second_person(&db).await;
    let deleter_sync = crate::sync::identity::optional_entity_sync_id(&db, "user_accounts", deleter)
        .await
        .expect("sync id")
        .expect("has one");

    let tx = db.begin().await.expect("tx");
    // A row changed meanwhile is not stamped.
    let err = crate::pm::queries::stamp_pm_delete(&tx, "pm_plans", plan.rowid, rv + 7, deleter).await;
    assert!(err.is_err(), "stale row version refused");
    crate::pm::queries::stamp_pm_delete(&tx, "pm_plans", plan.rowid, rv, deleter)
        .await
        .expect("stamp");
    tx.execute(Statement::from_string(
        DbBackend::Sqlite,
        format!("DELETE FROM pm_plans WHERE id = {}", plan.rowid),
    ))
    .await
    .expect("delete");
    tx.commit().await.expect("commit");
    crate::sync::capture::drain_capture_journal(&db).await.expect("staged");

    let staged: Vec<(String, Option<String>)> = db
        .query_all(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT operation, json_extract(payload_json, '$.delete_requested_by_sync_id') AS deleter \
               FROM sync_outbox WHERE entity_type = 'pm_plans' AND entity_sync_id = ? ORDER BY id",
            [plan.entity_sync_id.clone().into()],
        ))
        .await
        .expect("outbox")
        .iter()
        .map(|r| {
            (
                r.try_get::<String>("", "operation").expect("operation"),
                r.try_get::<Option<String>>("", "deleter").expect("deleter"),
            )
        })
        .collect();
    let n = staged.len();
    assert!(n >= 2, "{staged:?}");
    assert_eq!(staged[n - 2], ("upsert".to_string(), Some(deleter_sync)), "{staged:?}");
    assert_eq!(staged[n - 1].0, "delete", "{staged:?}");
}
