//! The arrival re-check of received PM plans and versions (`pm::sync_check`): rights held here
//! now, four-eyes on a received approval or publish, a missing author applied and audited, a
//! delete past draft refused.

use sea_orm::DatabaseConnection;
use serde_json::{json, Value};

use super::four_eyes_tests::{
    exec, opt_out, person, plan_by, plan_rule, scalar, setup, sync_of, transition, version_by,
};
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

/// The arrival check of a received plan `p` held here as `sync`.
async fn check(db: &DatabaseConnection, sync: &str, p: serde_json::Map<String, Value>) -> Option<InboundVerdict> {
    crate::pm::sync_check::inbound_check(db, "pm_plans", sync, &p)
        .await
        .expect("check")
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

    // Approved by someone without `pm.approve` here.
    let v = check(&db, &sync, approved_payload(&held, &sync_of("pm4e_nobody"), false)).await;
    assert_eq!(conflict_code(v), Some("PM_CHANGE_UNAUTHORISED"));
    // Approved by its author on a four-eyes site (flagged or not).
    for flagged in [false, true] {
        let v = check(&db, &sync, approved_payload(&held, &sync_of("pm4e_rauthor"), flagged)).await;
        assert_eq!(conflict_code(v), Some("PM_CHANGE_UNAUTHORISED"));
    }
    // Approved by a second person holding the right: applied.
    let v = check(&db, &sync, approved_payload(&held, &sync_of("pm4e_rreviewer"), false)).await;
    assert_eq!(conflict_code(v), None);
    // An approval naming nobody.
    let mut nobody = approved_payload(&held, &sync_of("pm4e_rreviewer"), false);
    nobody.insert("approved_by_sync_id".into(), Value::Null);
    assert_eq!(
        conflict_code(check(&db, &sync, nobody).await),
        Some("PM_CHANGE_AUTHOR_UNKNOWN")
    );
    // The site opted out here: a flagged self-approval is applied, an unflagged one is not.
    opt_out(&db, 1).await;
    let v = check(&db, &sync, approved_payload(&held, &sync_of("pm4e_rauthor"), true)).await;
    assert_eq!(conflict_code(v), None);
    let v = check(&db, &sync, approved_payload(&held, &sync_of("pm4e_rauthor"), false)).await;
    assert_eq!(conflict_code(v), Some("PM_CHANGE_UNAUTHORISED"));

    // A change without its author (a PC from before migration 308): applied and audited.
    let mut old = held.clone();
    old.insert("title".into(), json!("Renamed elsewhere"));
    old.remove("changed_by_sync_id");
    assert_eq!(conflict_code(check(&db, &sync, old).await), None);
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
    assert_eq!(
        conflict_code(check(&db, &sync, edit).await),
        Some("PM_CHANGE_UNAUTHORISED")
    );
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

/// A change whose author column is sent but names nobody is refused; one from a PC that does not
/// send the column (before migration 308) is applied and recorded, and its approval still judged.
#[tokio::test]
async fn a_missing_author_never_skips_the_approval() {
    let db = setup().await;
    let author = person(&db, "pm4e_mauthor", true).await;
    person(&db, "pm4e_mnobody", false).await;
    person(&db, "pm4e_mreviewer", true).await;
    let plan = plan_by(&db, "PM-4E-M1", author).await;
    transition(&db, &plan, "proposed", author).await.expect("propose");
    let sync = plan_sync(&db, plan.id).await;
    let held = wire(&db, "pm_plans", &sync).await;

    // Present but naming nobody, on an edit: refused.
    let mut edit = held.clone();
    edit.insert("title".into(), json!("Renamed elsewhere"));
    edit.insert("changed_by_sync_id".into(), Value::Null);
    assert_eq!(
        conflict_code(check(&db, &sync, edit).await),
        Some("PM_CHANGE_AUTHOR_UNKNOWN")
    );

    // Absent (an older PC), approved by someone without `pm.approve`: still refused.
    let mut old = approved_payload(&held, &sync_of("pm4e_mnobody"), false);
    old.remove("changed_by_sync_id");
    assert_eq!(
        conflict_code(check(&db, &sync, old).await),
        Some("PM_CHANGE_UNAUTHORISED")
    );

    // An approval that clears who proposed the plan held here: refused.
    let mut cleared = approved_payload(&held, &sync_of("pm4e_mreviewer"), false);
    cleared.insert("proposed_by_sync_id".into(), Value::Null);
    assert_eq!(
        conflict_code(check(&db, &sync, cleared).await),
        Some("PM_CHANGE_UNAUTHORISED")
    );
}

/// A status that skips the approval (a proposal received active) goes through it; a step back or
/// an unknown status is refused.
#[tokio::test]
async fn a_status_jump_goes_through_the_approval() {
    let db = setup().await;
    let author = person(&db, "pm4e_jauthor", true).await;
    person(&db, "pm4e_jreviewer", true).await;
    let plan = plan_by(&db, "PM-4E-J1", author).await;
    let proposed = transition(&db, &plan, "proposed", author).await.expect("propose");
    let sync = plan_sync(&db, plan.id).await;
    let held = wire(&db, "pm_plans", &sync).await;

    // Proposed here, received active with no approver: refused as naming nobody.
    let mut active = held.clone();
    active.insert("lifecycle_status".into(), json!("active"));
    active.insert("changed_by_sync_id".into(), json!(sync_of("pm4e_jauthor")));
    assert_eq!(
        conflict_code(check(&db, &sync, active).await),
        Some("PM_CHANGE_AUTHOR_UNKNOWN")
    );
    // Received active, approved by its author on a four-eyes site: refused.
    let mut self_approved = approved_payload(&held, &sync_of("pm4e_jauthor"), false);
    self_approved.insert("lifecycle_status".into(), json!("active"));
    assert_eq!(
        conflict_code(check(&db, &sync, self_approved).await),
        Some("PM_CHANGE_UNAUTHORISED")
    );
    // Received active, approved by a second person: applied.
    let mut approved = approved_payload(&held, &sync_of("pm4e_jreviewer"), false);
    approved.insert("lifecycle_status".into(), json!("active"));
    approved.insert("changed_by_sync_id".into(), json!(sync_of("pm4e_jreviewer")));
    assert_eq!(conflict_code(check(&db, &sync, approved).await), None);
    // An unknown status: refused.
    let mut unknown = held.clone();
    unknown.insert("lifecycle_status".into(), json!("validated"));
    assert_eq!(
        conflict_code(check(&db, &sync, unknown).await),
        Some("PM_CHANGE_UNAUTHORISED")
    );

    // Approved here, received back as a proposal: a step back, refused.
    let reviewer = scalar(&db, "SELECT id FROM user_accounts WHERE username = 'pm4e_jreviewer'")
        .await
        .expect("reviewer");
    transition(&db, &proposed, "approved", reviewer).await.expect("approve");
    let held = wire(&db, "pm_plans", &sync).await;
    let mut back = held.clone();
    back.insert("lifecycle_status".into(), json!("proposed"));
    back.insert("changed_by_sync_id".into(), json!(sync_of("pm4e_jauthor")));
    assert_eq!(
        conflict_code(check(&db, &sync, back).await),
        Some("PM_CHANGE_UNAUTHORISED")
    );
}

/// A version received published on a plan that is not approved here, or moved to another plan, is
/// refused.
#[tokio::test]
async fn a_version_is_published_only_on_an_approved_plan_and_never_moves() {
    let db = setup().await;
    let author = person(&db, "pm4e_vpauthor", true).await;
    person(&db, "pm4e_vpreviewer", true).await;
    let plan = plan_by(&db, "PM-4E-VP1", author).await;
    let other = plan_by(&db, "PM-4E-VP2", author).await;
    let v = version_by(&db, plan.id, author).await;
    let sync = crate::sync::identity::optional_entity_sync_id(&db, "pm_plan_versions", v.id)
        .await
        .expect("sync id")
        .expect("has one");
    let held = wire(&db, "pm_plan_versions", &sync).await;
    let mut published = held.clone();
    published.insert("status".into(), json!("published"));
    published.insert("published_by_sync_id".into(), json!(sync_of("pm4e_vpreviewer")));
    published.insert("self_published".into(), json!(0));
    let v1 = crate::pm::sync_check::inbound_check(&db, "pm_plan_versions", &sync, &published)
        .await
        .expect("check");
    assert_eq!(conflict_code(v1), Some("PM_CHANGE_UNAUTHORISED"));

    let mut moved = held.clone();
    moved.insert("pm_plan_sync_id".into(), json!(plan_sync(&db, other.id).await));
    let v2 = crate::pm::sync_check::inbound_check(&db, "pm_plan_versions", &sync, &moved)
        .await
        .expect("check");
    assert_eq!(conflict_code(v2), Some("PM_CHANGE_UNAUTHORISED"));
}

/// A received delete waits while the change stamping who deletes it is received but not applied.
#[tokio::test]
async fn a_delete_waits_for_its_stamp() {
    let db = setup().await;
    let author = person(&db, "pm4e_swauthor", true).await;
    let plan = plan_by(&db, "PM-4E-SW1", author).await;
    let sync = plan_sync(&db, plan.id).await;
    exec(
        &db,
        &format!(
            "INSERT INTO sync_inbox (server_batch_id, checkpoint_token, entity_type, entity_sync_id, operation, \
             row_version, payload_json, payload_hash, apply_status) \
             VALUES ('pm4e-batch', 'pm4e-cp', 'pm_plans', '{sync}', 'upsert', 9, '{{}}', 'pm4e-hash', 'deferred')"
        ),
    )
    .await;
    let v = crate::pm::sync_check::inbound_delete_check(&db, "pm_plans", &sync)
        .await
        .expect("check");
    assert!(matches!(v, Some(InboundVerdict::Defer(_))), "{v:?}");
}

/// A version held here as a draft, received superseded: the person of that change published the
/// next version (`pm::queries`), so the publisher is not compared with them. The same planner
/// published v1 and v2; this PC missed v1's publish.
#[tokio::test]
async fn a_version_received_superseded_is_not_refused_for_the_next_publisher() {
    let db = setup().await;
    let author = person(&db, "pm4e_sauthor", true).await;
    let planner = person(&db, "pm4e_splanner", true).await;
    let plan = plan_by(&db, "PM-4E-S1", author).await;
    let proposed = transition(&db, &plan, "proposed", author).await.expect("propose");
    transition(&db, &proposed, "approved", planner).await.expect("approve");
    let v1 = version_by(&db, plan.id, author).await;
    let sync = crate::sync::identity::optional_entity_sync_id(&db, "pm_plan_versions", v1.id)
        .await
        .expect("sync id")
        .expect("has one");
    let held = wire(&db, "pm_plan_versions", &sync).await;
    let mut superseded = held.clone();
    superseded.insert("status".into(), json!("superseded"));
    superseded.insert("published_by_sync_id".into(), json!(sync_of("pm4e_splanner")));
    superseded.insert("published_at".into(), json!("2026-12-11T08:00:00Z"));
    superseded.insert("self_published".into(), json!(0));
    superseded.insert("changed_by_sync_id".into(), json!(sync_of("pm4e_splanner")));
    let v = crate::pm::sync_check::inbound_check(&db, "pm_plan_versions", &sync, &superseded)
        .await
        .expect("check");
    assert_eq!(conflict_code(v), None);
    // Published by its author: still refused.
    superseded.insert("published_by_sync_id".into(), json!(sync_of("pm4e_sauthor")));
    let v = crate::pm::sync_check::inbound_check(&db, "pm_plan_versions", &sync, &superseded)
        .await
        .expect("check");
    assert_eq!(conflict_code(v), Some("PM_CHANGE_UNAUTHORISED"));
}

/// A person holding only `pm.delete`, plant-wide.
async fn delete_only(db: &DatabaseConnection, username: &str) {
    let id = person(db, username, false).await;
    exec(
        db,
        &format!(
            "INSERT INTO roles (entity_sync_id, name, role_type, status, is_system, created_at, updated_at, row_version) \
             VALUES ('pm4e-role-{username}', 'pm4e-role-{username}', 'custom', 'active', 0, \
             strftime('%Y-%m-%dT%H:%M:%SZ','now'), strftime('%Y-%m-%dT%H:%M:%SZ','now'), 1)"
        ),
    )
    .await;
    exec(
        db,
        &format!(
            "INSERT INTO role_permissions (role_id, permission_id, granted_at) \
             SELECT r.id, p.id, strftime('%Y-%m-%dT%H:%M:%SZ','now') FROM roles r, permissions p \
             WHERE r.name = 'pm4e-role-{username}' AND p.name = '{}'",
            crate::rbac::permissions::PM_DELETE
        ),
    )
    .await;
    exec(
        db,
        &format!(
            "INSERT INTO user_scope_assignments (entity_sync_id, user_id, role_id, scope_type, scope_reference, \
             created_at, updated_at, row_version) SELECT 'pm4e-usa-{username}', {id}, id, 'tenant', NULL, \
             strftime('%Y-%m-%dT%H:%M:%SZ','now'), strftime('%Y-%m-%dT%H:%M:%SZ','now'), 1 \
             FROM roles WHERE name = 'pm4e-role-{username}'"
        ),
    )
    .await;
}

/// The plan's change a delete makes (its current version cleared, a coverage link cleared) is
/// accepted from a person holding only `pm.delete`; another edit by them is not.
#[tokio::test]
async fn a_delete_only_person_clears_the_current_version_and_the_coverage() {
    let db = setup().await;
    let author = person(&db, "pm4e_dauthor", true).await;
    delete_only(&db, "pm4e_deleter").await;
    let plan = plan_by(&db, "PM-4E-D1", author).await;
    let cover = plan_by(&db, "PM-4E-D2", author).await;
    let v = version_by(&db, plan.id, author).await;
    exec(
        &db,
        &format!(
            "UPDATE pm_plans SET current_version_id = {}, covered_by_plan_id = {} WHERE id = {}",
            v.id, cover.id, plan.id
        ),
    )
    .await;
    let sync = plan_sync(&db, plan.id).await;
    let held = wire(&db, "pm_plans", &sync).await;
    assert!(held.get("current_version_sync_id").is_some_and(|x| !x.is_null()));
    assert!(held.get("covered_by_plan_sync_id").is_some_and(|x| !x.is_null()));
    let by_deleter = |key: &str| {
        let mut p = held.clone();
        p.insert(key.into(), Value::Null);
        p.insert("changed_by_sync_id".into(), json!(sync_of("pm4e_deleter")));
        p
    };
    let cleared = by_deleter("current_version_sync_id");
    assert_eq!(conflict_code(check(&db, &sync, cleared).await), None);
    let uncovered = by_deleter("covered_by_plan_sync_id");
    assert_eq!(conflict_code(check(&db, &sync, uncovered).await), None);
    let mut renamed = by_deleter("covered_by_plan_sync_id");
    renamed.insert("title".into(), json!("Renamed elsewhere"));
    assert_eq!(
        conflict_code(check(&db, &sync, renamed).await),
        Some("PM_CHANGE_UNAUTHORISED")
    );
}

/// Who published a version held here never changes: a received row naming another publisher is
/// refused; the same publisher's version superseded is applied.
#[tokio::test]
async fn a_held_publisher_is_never_replaced() {
    let db = setup().await;
    let author = person(&db, "pm4e_iauthor", true).await;
    let planner = person(&db, "pm4e_iplanner", true).await;
    person(&db, "pm4e_iother", true).await;
    let plan = plan_by(&db, "PM-4E-I1", author).await;
    let proposed = transition(&db, &plan, "proposed", author).await.expect("propose");
    transition(&db, &proposed, "approved", planner).await.expect("approve");
    let v = version_by(&db, plan.id, author).await;
    exec(
        &db,
        &format!(
            "UPDATE pm_plan_versions SET status = 'published', published_by_id = {planner}, \
             published_at = '2026-12-11T08:00:00Z' WHERE id = {}",
            v.id
        ),
    )
    .await;
    let sync = crate::sync::identity::optional_entity_sync_id(&db, "pm_plan_versions", v.id)
        .await
        .expect("sync id")
        .expect("has one");
    let held = wire(&db, "pm_plan_versions", &sync).await;
    let mut superseded = held.clone();
    superseded.insert("status".into(), json!("superseded"));
    superseded.insert("changed_by_sync_id".into(), json!(sync_of("pm4e_iplanner")));
    let same = crate::pm::sync_check::inbound_check(&db, "pm_plan_versions", &sync, &superseded)
        .await
        .expect("check");
    assert_eq!(conflict_code(same), None);
    superseded.insert("published_by_sync_id".into(), json!(sync_of("pm4e_iother")));
    let other = crate::pm::sync_check::inbound_check(&db, "pm_plan_versions", &sync, &superseded)
        .await
        .expect("check");
    assert_eq!(conflict_code(other), Some("PM_CHANGE_UNAUTHORISED"));
}

/// The plan rule judges a received self-approval as it judges one made here, and one still on its way
/// is waited for, as the shared rule is.
#[tokio::test]
async fn a_received_self_approval_follows_the_plan_rule_and_waits_for_it() {
    let db = setup().await;
    let author = person(&db, "pm4e_planrule", true).await;
    let plan = plan_by(&db, "PM-4E-PR1", author).await;
    transition(&db, &plan, "proposed", author).await.expect("propose");
    let sync = plan_sync(&db, plan.id).await;
    let held = wire(&db, "pm_plans", &sync).await;
    let own = || approved_payload(&held, &sync_of("pm4e_planrule"), true);
    let key = crate::pm::four_eyes::PLAN_SELF_APPROVAL_SETTING;
    let arriving = |value: &'static str| {
        let db = &db;
        async move {
            exec(db, "DELETE FROM sync_inbox WHERE entity_type = 'site_settings'").await;
            exec(
                db,
                &format!(
                    "INSERT INTO sync_inbox (server_batch_id, checkpoint_token, entity_type, entity_sync_id, \
                     operation, row_version, payload_json, payload_hash, apply_status) \
                     SELECT 'pm4e-rule', 'pm4e-cp', 'site_settings', 'pm4e-rule-coming', 'upsert', 1, \
                            json_object('site_node_sync_id', entity_sync_id, 'setting_key', '{key}', \
                                        'value_json', '{value}'), 'pm4e-hash', 'deferred' \
                       FROM org_nodes WHERE id = 1"
                ),
            )
            .await;
        }
    };

    assert_eq!(
        conflict_code(check(&db, &sync, own()).await),
        Some("PM_CHANGE_UNAUTHORISED")
    );
    arriving("false").await;
    assert_eq!(
        conflict_code(check(&db, &sync, own()).await),
        Some("PM_CHANGE_UNAUTHORISED"),
        "a rule arriving off lifts nothing"
    );
    arriving("true").await;
    let waits = check(&db, &sync, own()).await;
    assert!(matches!(waits, Some(InboundVerdict::Defer(_))), "{waits:?}");

    exec(&db, "DELETE FROM sync_inbox WHERE entity_type = 'site_settings'").await;
    exec(
        &db,
        &format!(
            "INSERT INTO site_settings (entity_sync_id, site_node_id, setting_key, value_json) \
             VALUES ('pm4e-rule-coming', 1, '{key}', 'true')"
        ),
    )
    .await;
    assert_eq!(conflict_code(check(&db, &sync, own()).await), None, "applied");

    // Off here: refused even where the shared rule is on.
    exec(
        &db,
        &format!("UPDATE site_settings SET value_json = 'false' WHERE setting_key = '{key}'"),
    )
    .await;
    opt_out(&db, 1).await;
    assert_eq!(
        conflict_code(check(&db, &sync, own()).await),
        Some("PM_CHANGE_UNAUTHORISED")
    );
}

/// A plan for the whole plant needs the rule at every site: it waits only when each site allows it
/// here or has a change on its way that would, and never for a change that could not help.
#[tokio::test]
async fn a_received_plant_wide_self_approval_waits_only_when_every_site_may_still_allow_it() {
    let db = setup().await;
    let author = person(&db, "pm4e_plant", true).await;
    let plan = plan_by(&db, "PM-4E-PW1", author).await;
    transition(&db, &plan, "proposed", author).await.expect("propose");
    exec(
        &db,
        "INSERT INTO org_nodes (id, entity_sync_id, code, name, node_type_id, parent_id, ancestor_path, \
         depth, status, created_at, updated_at, row_version, structure_model_id) VALUES (903, 'pm4e_node903', \
         'SITE-903', 'Site 903', 1, NULL, '/', 0, 'active', strftime('%Y-%m-%dT%H:%M:%SZ','now'), \
         strftime('%Y-%m-%dT%H:%M:%SZ','now'), 1, 1)",
    )
    .await;
    // A plan of an equipment family has no site of its own: every site counts.
    let sync = plan_sync(&db, plan.id).await;
    exec(
        &db,
        &format!(
            "UPDATE pm_plans SET asset_scope_type = 'family', asset_scope_id = NULL WHERE id = {}",
            plan.id
        ),
    )
    .await;
    let held = wire(&db, "pm_plans", &sync).await;
    let own = || approved_payload(&held, &sync_of("pm4e_plant"), true);
    let sites = crate::settings::site::planning_sites(&db).await.expect("sites");
    assert!(sites.contains(&1) && sites.contains(&903));
    let plan_key = crate::pm::four_eyes::PLAN_SELF_APPROVAL_SETTING;
    let shared_key = crate::reliability::study::decisions::SELF_APPROVAL_SETTING;
    let arriving = |key: &'static str| {
        let db = &db;
        async move {
            exec(db, "DELETE FROM sync_inbox WHERE entity_type = 'site_settings'").await;
            exec(
                db,
                &format!(
                    "INSERT INTO sync_inbox (server_batch_id, checkpoint_token, entity_type, entity_sync_id, \
                     operation, row_version, payload_json, payload_hash, apply_status) \
                     SELECT 'pm4e-plant', 'pm4e-cp', 'site_settings', 'pm4e-plant-coming', 'upsert', 1, \
                            json_object('site_node_sync_id', entity_sync_id, 'setting_key', '{key}', \
                                        'value_json', 'true'), 'pm4e-hash', 'deferred' \
                       FROM org_nodes WHERE id = 903"
                ),
            )
            .await;
        }
    };
    let refused = Some("PM_CHANGE_UNAUTHORISED");

    assert_eq!(conflict_code(check(&db, &sync, own()).await), refused, "nothing coming");
    arriving(plan_key).await;
    assert_eq!(
        conflict_code(check(&db, &sync, own()).await),
        refused,
        "the other sites stay strict with nothing coming"
    );
    for site in sites.iter().filter(|s| **s != 903) {
        plan_rule(&db, *site, Some("true")).await;
    }
    for key in [plan_key, shared_key] {
        arriving(key).await;
        let waits = check(&db, &sync, own()).await;
        assert!(matches!(waits, Some(InboundVerdict::Defer(_))), "{key}: {waits:?}");
    }
    // Its plan rule is off: the shared rule arriving on would change nothing for its plans.
    plan_rule(&db, 903, Some("false")).await;
    assert_eq!(conflict_code(check(&db, &sync, own()).await), refused, "off there");
    plan_rule(&db, 903, Some("true")).await;
    assert_eq!(conflict_code(check(&db, &sync, own()).await), None, "on at every site");
}
