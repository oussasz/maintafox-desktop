//! After a reopening, only a technical verification made after the latest reopening counts: for the
//! close, for the state shown, and for a machine held by a breakdown order. The earlier ones stay as
//! history. The same rule on a received close: `closeout_sync_tests`.

use sea_orm::{ConnectionTrait, DatabaseConnection, DbBackend, Statement};

use super::closeout_gates_tests::set_wo_status;
use super::closeout_tests::tests::{
    admin_id, advance_to_completed_verified, create_second_user, create_wo_in_progress, seed_rams_for_complete, setup,
};
use crate::errors::{AppError, AppResult};
use crate::wo::closeout::{self, SaveVerificationInput, WoCloseInput, WoReopenInput};
use crate::wo::domain::WorkOrder;
use crate::wo::execution::{self, WoMechCompleteInput};
use crate::wo::labor::{self, AddLaborInput};

const RTS_REQUIRED: &str = "GATE_CLOSEOUT_RTS_VERIFICATION_REQUIRED";

async fn exec(db: &DatabaseConnection, sql: &str, values: Vec<sea_orm::Value>) {
    db.execute(Statement::from_sql_and_values(DbBackend::Sqlite, sql, values))
        .await
        .unwrap_or_else(|e| panic!("{sql}: {e}"));
}

async fn count(db: &DatabaseConnection, sql: &str, id: i64) -> i64 {
    db.query_one(Statement::from_sql_and_values(DbBackend::Sqlite, sql, [id.into()]))
        .await
        .expect("query")
        .expect("row")
        .try_get_by_index::<i64>(0)
        .expect("count")
}

async fn wo(db: &DatabaseConnection, wo_id: i64) -> WorkOrder {
    crate::wo::queries::get_work_order(db, wo_id)
        .await
        .expect("read")
        .expect("work order")
}

async fn complete(db: &DatabaseConnection, wo_id: i64, actual_end: Option<&str>) -> WorkOrder {
    execution::complete_wo_mechanically(
        db,
        WoMechCompleteInput {
            wo_id,
            actor_id: admin_id(db).await,
            expected_row_version: wo(db, wo_id).await.row_version,
            actual_end: actual_end.map(str::to_string),
            actual_duration_hours: None,
            conclusion: None,
        },
    )
    .await
    .expect("complete")
}

async fn try_verify(db: &DatabaseConnection, wo_id: i64) -> AppResult<WorkOrder> {
    closeout::save_verification(
        db,
        SaveVerificationInput {
            wo_id,
            verified_by_id: create_second_user(db).await,
            result: "pass".into(),
            return_to_service_confirmed: true,
            recurrence_risk_level: None,
            notes: None,
            expected_row_version: wo(db, wo_id).await.row_version,
        },
    )
    .await
    .map(|(_, wo)| wo)
}

async fn verify(db: &DatabaseConnection, wo_id: i64) -> WorkOrder {
    try_verify(db, wo_id).await.expect("verify")
}

async fn try_reopen(db: &DatabaseConnection, wo_id: i64, target: &str) -> AppResult<WorkOrder> {
    closeout::reopen_wo(
        db,
        WoReopenInput {
            wo_id,
            actor_id: admin_id(db).await,
            expected_row_version: wo(db, wo_id).await.row_version,
            reason: "Leak came back".into(),
            target_status: Some(target.into()),
            estimated_remaining_hours: None,
            paper_permit_confirmed: false,
        },
    )
    .await
}

async fn reopen(db: &DatabaseConnection, wo_id: i64, target: &str) -> WorkOrder {
    try_reopen(db, wo_id, target).await.expect("reopen")
}

async fn close(db: &DatabaseConnection, wo_id: i64) -> AppResult<WorkOrder> {
    closeout::close_wo(
        db,
        WoCloseInput {
            wo_id,
            actor_id: admin_id(db).await,
            expected_row_version: wo(db, wo_id).await.row_version,
            ..Default::default()
        },
    )
    .await
}

fn reasons(refused: AppResult<WorkOrder>) -> Vec<String> {
    match refused {
        Err(AppError::ValidationFailed(reasons)) => reasons,
        other => panic!("expected a refusal, got {other:?}"),
    }
}

/// The close is refused for want of a verification, and for nothing else.
async fn assert_needs_a_new_verification(db: &DatabaseConnection, wo_id: i64, why: &str) {
    let shown = wo(db, wo_id).await;
    assert_eq!(
        shown.lifecycle_state.as_deref(),
        Some("mechanically_complete"),
        "{why}: not shown as verified"
    );
    assert_eq!(shown.technically_verified_at, None, "{why}: no verification date shown");
    let refused = reasons(close(db, wo_id).await);
    assert_eq!(refused.len(), 1, "{why}: {refused:?}");
    assert!(refused[0].starts_with(RTS_REQUIRED), "{why}: {refused:?}");
}

async fn assert_closes_once_verified(db: &DatabaseConnection, wo_id: i64, why: &str) {
    let shown = verify(db, wo_id).await;
    assert_eq!(
        shown.lifecycle_state.as_deref(),
        Some("technically_verified"),
        "{why}: shown as verified again"
    );
    assert!(shown.technically_verified_at.is_some(), "{why}");
    let closed = close(db, wo_id).await.expect("close after the new verification");
    assert_eq!(closed.status_code.as_deref(), Some("closed"), "{why}");
}

/// The path seen on screen: completed and verified, the close refused for the labour hours, reopened
/// to add them, completed again.
#[tokio::test]
async fn a_verified_order_reopened_and_completed_again_is_not_closed_without_a_new_verification() {
    let db = setup().await;
    let actor = admin_id(&db).await;
    let (wo_id, _) = create_wo_in_progress(&db).await;
    crate::wo::parts::confirm_no_parts_used(&db, wo_id, actor)
        .await
        .expect("no parts");
    seed_rams_for_complete(&db, wo_id).await;
    complete(&db, wo_id, None).await;
    let verified = verify(&db, wo_id).await;
    assert_eq!(verified.lifecycle_state.as_deref(), Some("technically_verified"));
    let refused = reasons(close(&db, wo_id).await);
    assert_eq!(refused.len(), 1, "{refused:?}");
    assert!(refused[0].starts_with("GATE_CLOSEOUT_LABOR_REQUIRED"), "{refused:?}");

    reopen(&db, wo_id, "in_progress").await;
    labor::add_labor_entry(
        &db,
        AddLaborInput {
            wo_id,
            intervener_id: actor,
            skill_id: None,
            started_at: Some("2026-04-10T08:00:00Z".into()),
            ended_at: Some("2026-04-10T10:00:00Z".into()),
            hours_worked: None,
            hourly_rate: None,
            notes: None,
        },
    )
    .await
    .expect("labour");
    complete(&db, wo_id, None).await;

    assert_needs_a_new_verification(&db, wo_id, "completed again").await;
    assert_closes_once_verified(&db, wo_id, "completed again").await;
    // The first verification stays as history.
    let kept = closeout::get_verifications(&db, wo_id).await.expect("verifications");
    assert_eq!(kept.len(), 2);
    // Newest first: only the one made after the reopening still counts.
    assert_eq!(kept.iter().map(|v| v.counts).collect::<Vec<_>>(), [true, false]);
}

/// Reopened from closed, to execution or to planning.
#[tokio::test]
async fn a_closed_order_reopened_is_closed_again_only_with_a_new_verification() {
    for target in ["in_progress", "planning"] {
        let db = setup().await;
        let (wo_id, rv) = create_wo_in_progress(&db).await;
        advance_to_completed_verified(&db, wo_id, rv).await;
        close(&db, wo_id).await.expect("first close");
        reopen(&db, wo_id, target).await;
        set_wo_status(&db, wo_id, "in_progress").await;
        complete(&db, wo_id, None).await;
        assert_needs_a_new_verification(&db, wo_id, target).await;
        assert_closes_once_verified(&db, wo_id, target).await;
    }
}

/// The verification made after the first reopening does not count after the second.
#[tokio::test]
async fn an_order_reopened_twice_needs_a_verification_after_the_second_reopening() {
    let db = setup().await;
    let (wo_id, rv) = create_wo_in_progress(&db).await;
    advance_to_completed_verified(&db, wo_id, rv).await;
    reopen(&db, wo_id, "in_progress").await;
    complete(&db, wo_id, None).await;
    verify(&db, wo_id).await;
    reopen(&db, wo_id, "in_progress").await;
    complete(&db, wo_id, None).await;
    assert_needs_a_new_verification(&db, wo_id, "second reopening").await;
    assert_closes_once_verified(&db, wo_id, "second reopening").await;
}

/// A machine stopped by a breakdown is held again by the reopened order until the new return to
/// service, whatever end of work is entered (here one before the first verification).
#[tokio::test]
async fn a_reopened_breakdown_order_holds_its_machine_until_the_new_return_to_service() {
    let db = setup().await;
    let (wo_id, rv) = create_wo_in_progress(&db).await;
    exec(
        &db,
        "UPDATE work_orders SET is_depannage = 1, machine_stopped = 1, breakdown_at = '2026-04-10T07:00:00Z', \
         actual_end = '2026-04-10T10:00:00Z' WHERE id = ?",
        vec![wo_id.into()],
    )
    .await;
    advance_to_completed_verified(&db, wo_id, rv).await;
    let holding = format!(
        "SELECT COUNT(*) FROM equipment e WHERE EXISTS (SELECT 1 {} AND bw.id = ?)",
        crate::assets::taxonomy_reference::BREAKDOWN_STOP_ORDERS_SQL
    );
    assert_eq!(count(&db, &holding, wo_id).await, 0, "returned to service");

    reopen(&db, wo_id, "in_progress").await;
    assert_eq!(count(&db, &holding, wo_id).await, 1, "reopened");
    complete(&db, wo_id, Some("2026-04-10T11:00:00Z")).await;
    assert_eq!(count(&db, &holding, wo_id).await, 1, "completed again, not verified");
    verify(&db, wo_id).await;
    assert_eq!(count(&db, &holding, wo_id).await, 0, "returned to service again");
}

/// A stored time `seconds` from now.
fn from_now(seconds: i64) -> String {
    (crate::clock::now() + chrono::Duration::seconds(seconds))
        .format("%Y-%m-%dT%H:%M:%SZ")
        .to_string()
}

async fn date_verifications(db: &DatabaseConnection, wo_id: i64, at: &str) {
    exec(
        db,
        "UPDATE work_order_verifications SET verified_at = ? WHERE work_order_id = ?",
        vec![at.into(), wo_id.into()],
    )
    .await;
    exec(
        db,
        "UPDATE work_orders SET technically_verified_at = ? WHERE id = ?",
        vec![at.into(), wo_id.into()],
    )
    .await;
}

async fn last_reopening(db: &DatabaseConnection, wo_id: i64) -> String {
    db.query_one(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        "SELECT MAX(acted_at) AS at FROM wo_state_transition_log WHERE wo_id = ? AND action = 'reopen'",
        [wo_id.into()],
    ))
    .await
    .expect("query")
    .expect("row")
    .try_get("", "at")
    .expect("a reopening")
}

/// Stamped in the same second as the reopening, a verification does not count: which came first is
/// not known. One made here after it is dated one second later at least, and counts.
#[tokio::test]
async fn a_verification_of_the_same_second_as_the_reopening_does_not_count() {
    let db = setup().await;
    let (wo_id, rv) = create_wo_in_progress(&db).await;
    advance_to_completed_verified(&db, wo_id, rv).await;
    reopen(&db, wo_id, "in_progress").await;
    complete(&db, wo_id, None).await;
    let reopened_at = last_reopening(&db, wo_id).await;
    exec(
        &db,
        "UPDATE work_orders SET mechanically_completed_at = ? WHERE id = ?",
        vec![reopened_at.clone().into(), wo_id.into()],
    )
    .await;
    date_verifications(&db, wo_id, &reopened_at).await;
    assert_needs_a_new_verification(&db, wo_id, "same second").await;
    assert_closes_once_verified(&db, wo_id, "same second").await;
}

/// Dated after the reopening but before the completion of the reopened work (made on a PC that did
/// not know of the reopening yet): it is of the earlier work.
#[tokio::test]
async fn a_verification_made_before_the_reopened_work_was_completed_does_not_count() {
    let db = setup().await;
    let (wo_id, rv) = create_wo_in_progress(&db).await;
    advance_to_completed_verified(&db, wo_id, rv).await;
    reopen(&db, wo_id, "in_progress").await;
    complete(&db, wo_id, None).await;
    exec(
        &db,
        "UPDATE work_orders SET mechanically_completed_at = ? WHERE id = ?",
        vec![from_now(120).into(), wo_id.into()],
    )
    .await;
    date_verifications(&db, wo_id, &from_now(60)).await;
    assert_needs_a_new_verification(&db, wo_id, "before the completion").await;
    assert_closes_once_verified(&db, wo_id, "before the completion").await;
}

/// The verification came from a PC whose clock is five minutes ahead: the reopening made here is not
/// dated before it, and the new verification is dated after the reopening.
#[tokio::test]
async fn a_clock_behind_the_verification_never_lets_it_count_after_the_reopening() {
    let db = setup().await;
    let (wo_id, rv) = create_wo_in_progress(&db).await;
    advance_to_completed_verified(&db, wo_id, rv).await;
    let ahead = from_now(300);
    date_verifications(&db, wo_id, &ahead).await;
    reopen(&db, wo_id, "in_progress").await;
    assert_eq!(last_reopening(&db, wo_id).await, ahead);
    complete(&db, wo_id, None).await;
    assert_needs_a_new_verification(&db, wo_id, "clock behind").await;
    let verified = verify(&db, wo_id).await;
    assert!(verified.technically_verified_at.is_some_and(|at| at > ahead));
    close(&db, wo_id).await.expect("close after the new verification");
}

/// Beyond the tolerated difference between two clocks, the act is refused.
#[tokio::test]
async fn a_clock_too_far_behind_refuses_the_reopening_and_the_verification() {
    fn code(refused: AppResult<WorkOrder>) -> String {
        match refused {
            Err(AppError::OrgValidationFailed(issues)) => issues[0].code.clone(),
            other => panic!("expected a refusal, got {other:?}"),
        }
    }
    let db = setup().await;
    let (wo_id, rv) = create_wo_in_progress(&db).await;
    advance_to_completed_verified(&db, wo_id, rv).await;
    date_verifications(&db, wo_id, &from_now(1_800)).await;
    assert_eq!(code(try_reopen(&db, wo_id, "in_progress").await), "WO_CLOCK_BEHIND");
    date_verifications(&db, wo_id, &from_now(-60)).await;
    reopen(&db, wo_id, "in_progress").await;
    complete(&db, wo_id, None).await;
    exec(
        &db,
        "UPDATE work_orders SET mechanically_completed_at = ? WHERE id = ?",
        vec![from_now(1_800).into(), wo_id.into()],
    )
    .await;
    assert_eq!(code(try_verify(&db, wo_id).await), "WO_CLOCK_BEHIND");
}
