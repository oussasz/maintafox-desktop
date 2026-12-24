//! Work-order completion and close re-checked on received rows (`wo::closeout_sync`), through the
//! real apply path (`sync::row_codec::apply_row`, and the inbox pass for rows that arrive together).
//! Two seeded databases copied from one template share every reference row (statuses, users,
//! types, the test equipment), so one plays the PC that sends and the other the PC that receives.

use sea_orm::{ConnectionTrait, DatabaseConnection, DbBackend, Statement, TransactionTrait};
use serde_json::{json, Map, Value};

use super::closeout_gates_tests::{add_task, set_wo_status};
use super::closeout_tests::tests::{
    admin_id, advance_to_completed_verified, create_wo_in_progress, seed_rams_for_complete, seed_test_equipment, setup,
};
use crate::sync::materialize::ApplyOutcome;
use crate::wo::closeout_sync::codes;

type Payload = Map<String, Value>;

async fn exec(db: &DatabaseConnection, sql: &str, values: Vec<sea_orm::Value>) {
    db.execute(Statement::from_sql_and_values(DbBackend::Sqlite, sql, values))
        .await
        .unwrap_or_else(|e| panic!("{sql}: {e}"));
}

async fn text(db: &DatabaseConnection, sql: &str, values: Vec<sea_orm::Value>) -> Option<String> {
    db.query_one(Statement::from_sql_and_values(DbBackend::Sqlite, sql, values))
        .await
        .expect(sql)
        .and_then(|r| r.try_get_by_index::<Option<String>>(0).ok().flatten())
}

async fn wire(db: &DatabaseConnection, entity_type: &str, sync_id: &str) -> Payload {
    crate::permit::sync_check::local_wire(db, entity_type, sync_id)
        .await
        .expect("payload")
        .expect("row")
}

fn with(mut p: Payload, changes: &[(&str, Value)]) -> Payload {
    for (k, v) in changes {
        p.insert((*k).to_string(), v.clone());
    }
    p
}

/// Applies a received row as the inbox pass does: kept only when applied.
async fn apply(db: &DatabaseConnection, entity_type: &str, sync_id: &str, payload: &Payload) -> ApplyOutcome {
    apply_op(db, entity_type, sync_id, "upsert", payload).await
}

async fn apply_op(
    db: &DatabaseConnection,
    entity_type: &str,
    sync_id: &str,
    operation: &str,
    payload: &Payload,
) -> ApplyOutcome {
    let tx = db.begin().await.expect("begin");
    // The inbox pass's own apply: capture suppressed around the row's write and its hooks.
    let outcome = crate::sync::materialize::apply_inbound_payload(
        &tx,
        entity_type,
        sync_id,
        operation,
        0,
        &serde_json::to_string(payload).expect("json"),
    )
    .await
    .expect("apply");
    if matches!(outcome, ApplyOutcome::Applied | ApplyOutcome::Unchanged) {
        tx.commit().await.expect("commit");
    } else {
        tx.rollback().await.expect("rollback");
    }
    crate::sync::row_codec::clear_ref_cache();
    outcome
}

async fn delete(db: &DatabaseConnection, entity_type: &str, sync_id: &str) -> ApplyOutcome {
    let layout = crate::sync::row_layout::layout(db, entity_type).await.expect("layout");
    let payload = crate::sync::row_codec::delete_payload(&layout, None);
    apply_op(db, entity_type, sync_id, "delete", &payload).await
}

fn code(outcome: &ApplyOutcome) -> Option<&str> {
    match outcome {
        ApplyOutcome::Conflict { code, .. } => Some(code.as_str()),
        _ => None,
    }
}

/// A received row waiting in the inbox (`batch`: the server batch, `snapshot-…` for a snapshot).
pub(super) async fn inbox(
    db: &DatabaseConnection,
    batch: &str,
    entity_type: &str,
    sync_id: &str,
    version: i64,
    payload: &Payload,
) {
    exec(
        db,
        "INSERT INTO sync_inbox (server_batch_id, checkpoint_token, entity_type, entity_sync_id, operation, \
         row_version, payload_json, payload_hash, apply_status) VALUES (?, 'c1', ?, ?, 'upsert', ?, ?, ?, 'pending')",
        vec![
            batch.into(),
            entity_type.into(),
            sync_id.into(),
            version.into(),
            serde_json::to_string(payload).expect("json").into(),
            format!("h-{sync_id}-{version}").into(),
        ],
    )
    .await;
}

pub(super) async fn materialize(db: &DatabaseConnection) -> crate::sync::materialize::MaterializeInboxResult {
    let result = crate::sync::materialize::materialize_inbox(db, 200, true)
        .await
        .expect("materialize");
    crate::sync::row_codec::clear_ref_cache();
    result
}

async fn inbox_status(db: &DatabaseConnection, entity_type: &str, sync_id: &str) -> Option<String> {
    text(
        db,
        "SELECT apply_status FROM sync_inbox WHERE entity_type = ? AND entity_sync_id = ? ORDER BY id DESC LIMIT 1",
        vec![entity_type.into(), sync_id.into()],
    )
    .await
}

pub(super) async fn conflict_codes(db: &DatabaseConnection) -> Vec<String> {
    db.query_all(Statement::from_string(
        DbBackend::Sqlite,
        "SELECT conflict_type FROM sync_conflicts ORDER BY id".to_string(),
    ))
    .await
    .expect("conflicts")
    .iter()
    .filter_map(|r| r.try_get_by_index::<String>(0).ok())
    .collect()
}

async fn status_sync(db: &DatabaseConnection, status: &str) -> String {
    text(
        db,
        "SELECT entity_sync_id FROM work_order_statuses WHERE code = ?",
        vec![status.into()],
    )
    .await
    .expect("status sync id")
}

async fn wo_sync(db: &DatabaseConnection, wo_id: i64) -> String {
    text(
        db,
        "SELECT entity_sync_id FROM work_orders WHERE id = ?",
        vec![wo_id.into()],
    )
    .await
    .expect("wo sync id")
}

async fn wo_status(db: &DatabaseConnection, wo_id: i64) -> String {
    text(
        db,
        "SELECT s.code FROM work_orders w JOIN work_order_statuses s ON s.id = w.status_id WHERE w.id = ?",
        vec![wo_id.into()],
    )
    .await
    .expect("status")
}

async fn task_sync(db: &DatabaseConnection, task_id: i64) -> String {
    text(
        db,
        "SELECT entity_sync_id FROM work_order_tasks WHERE id = ?",
        vec![task_id.into()],
    )
    .await
    .expect("task sync id")
}

async fn admin_sync(db: &DatabaseConnection) -> String {
    let id = admin_id(db).await;
    text(
        db,
        "SELECT entity_sync_id FROM user_accounts WHERE id = ?",
        vec![id.into()],
    )
    .await
    .expect("admin sync id")
}

fn now() -> String {
    chrono::Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string()
}

/// A WO in progress with every completion gate met but its tasks: labour closed, no parts, RAMS.
pub(super) async fn wo_ready_to_complete(db: &DatabaseConnection) -> (i64, String) {
    let actor = admin_id(db).await;
    let (wo_id, _) = create_wo_in_progress(db).await;
    crate::wo::labor::add_labor_entry(
        db,
        crate::wo::labor::AddLaborInput {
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
    crate::wo::parts::confirm_no_parts_used(db, wo_id, actor)
        .await
        .expect("no parts");
    seed_rams_for_complete(db, wo_id).await;
    let sync = wo_sync(db, wo_id).await;
    (wo_id, sync)
}

/// The WO as another PC sends it once completed there.
pub(super) async fn received_completed(db: &DatabaseConnection, sync: &str) -> Payload {
    let completed = status_sync(db, "completed").await;
    let at = now();
    with(
        wire(db, "work_orders", sync).await,
        &[
            ("status_sync_id", json!(completed)),
            ("mechanically_completed_at", json!(at)),
            ("updated_at", json!(at)),
        ],
    )
}

/// A task as another PC sends it once recorded there.
async fn received_task_result(db: &DatabaseConnection, sync: &str, result: &str) -> Payload {
    with(
        wire(db, "work_order_tasks", sync).await,
        &[
            ("is_completed", json!(1)),
            ("result_code", json!(result)),
            ("completed_at", json!(now())),
            ("completed_by_sync_id", json!(admin_sync(db).await)),
        ],
    )
}

#[tokio::test]
async fn a_completion_received_with_an_open_mandatory_task_is_a_conflict() {
    let db = setup().await;
    let (wo_id, sync) = wo_ready_to_complete(&db).await;
    let task = add_task(&db, wo_id, "Lock out and try", true).await;
    let payload = received_completed(&db, &sync).await;
    let outcome = apply(&db, "work_orders", &sync, &payload).await;
    assert_eq!(code(&outcome), Some(codes::COMPLETION_GATE), "{outcome:?}");
    assert_eq!(wo_status(&db, wo_id).await, "in_progress", "nothing written");

    // Same arrival once the task is closed OK here: applied.
    tasks_ok(&db, task.id).await;
    let outcome = apply(&db, "work_orders", &sync, &payload).await;
    assert!(matches!(outcome, ApplyOutcome::Applied), "{outcome:?}");
    assert_eq!(wo_status(&db, wo_id).await, "completed");
}

async fn tasks_ok(db: &DatabaseConnection, task_id: i64) {
    let actor = admin_id(db).await;
    crate::wo::tasks::complete_task(db, task_id, actor, "ok".into(), None)
        .await
        .expect("task ok");
}

#[tokio::test]
async fn a_completion_received_with_its_waiting_task_completions_is_applied_together() {
    let db = setup().await;
    let (wo_id, sync) = wo_ready_to_complete(&db).await;
    let task = add_task(&db, wo_id, "Check the guard", true).await;
    let tsync = task_sync(&db, task.id).await;
    let task_row = received_task_result(&db, &tsync, "ok").await;
    let wo_row = received_completed(&db, &sync).await;
    // The task arrives first in the inbox; the work order is applied first (parents first).
    inbox(&db, "b-1", "work_order_tasks", &tsync, 50, &task_row).await;
    inbox(&db, "b-1", "work_orders", &sync, 50, &wo_row).await;
    let result = materialize(&db).await;
    assert_eq!(result.conflicts, 0, "{:?}", conflict_codes(&db).await);
    assert_eq!(wo_status(&db, wo_id).await, "completed");
    assert_eq!(
        inbox_status(&db, "work_order_tasks", &tsync).await.as_deref(),
        Some("applied")
    );
}

#[tokio::test]
async fn a_close_whose_waiting_verification_is_refused_applies_nothing() {
    let db = setup().await;
    let (wo_id, sync) = wo_ready_to_complete(&db).await;
    let actor = admin_id(&db).await;
    // Completed here; the close arrives with a verification by the WO's own responsible (admin).
    let wo = crate::wo::execution::complete_wo_mechanically(
        &db,
        crate::wo::execution::WoMechCompleteInput {
            wo_id,
            actor_id: actor,
            expected_row_version: crate::wo::queries::get_work_order(&db, wo_id)
                .await
                .expect("wo")
                .expect("wo")
                .row_version,
            actual_end: None,
            actual_duration_hours: None,
            conclusion: None,
        },
    )
    .await
    .expect("complete");
    assert_eq!(wo.status_code.as_deref(), Some("completed"));
    let closed = status_sync(&db, "closed").await;
    let wo_row = with(
        wire(&db, "work_orders", &sync).await,
        &[("status_sync_id", json!(closed)), ("closed_at", json!(now()))],
    );
    let verification = json!({
        "_sync_format": "row.v1",
        "work_order_sync_id": sync,
        "verified_by_sync_id": admin_sync(&db).await,
        "verified_at": now(),
        "result": "pass",
        "return_to_service_confirmed": 1,
    });
    let Value::Object(verification) = verification else {
        unreachable!()
    };
    inbox(&db, "b-2", "work_order_verifications", "ver-self", 1, &verification).await;
    inbox(&db, "b-2", "work_orders", &sync, 60, &wo_row).await;
    materialize(&db).await;
    assert_eq!(wo_status(&db, wo_id).await, "completed", "nothing of the group written");
    let codes_found = conflict_codes(&db).await;
    assert!(codes_found.iter().any(|c| c == "SYNC_GROUP_REFUSED"), "{codes_found:?}");
    assert!(
        codes_found.iter().any(|c| c == codes::SELF_VERIFICATION),
        "{codes_found:?}"
    );
}

#[tokio::test]
async fn a_completion_waits_for_a_blocked_child() {
    let db = setup().await;
    let (wo_id, sync) = wo_ready_to_complete(&db).await;
    let task = add_task(&db, wo_id, "Bleed the line", true).await;
    let tsync = task_sync(&db, task.id).await;
    let task_row = with(
        received_task_result(&db, &tsync, "ok").await,
        &[("completed_by_sync_id", json!("user-not-here-yet"))],
    );
    inbox(&db, "b-3", "work_order_tasks", &tsync, 50, &task_row).await;
    inbox(
        &db,
        "b-3",
        "work_orders",
        &sync,
        50,
        &received_completed(&db, &sync).await,
    )
    .await;
    let result = materialize(&db).await;
    assert_eq!(result.conflicts, 0, "{:?}", conflict_codes(&db).await);
    assert_eq!(
        inbox_status(&db, "work_orders", &sync).await.as_deref(),
        Some("deferred")
    );
    assert_eq!(wo_status(&db, wo_id).await, "in_progress");
}

#[tokio::test]
async fn a_received_cancelled_mandatory_task_keeps_the_completion_refused() {
    let db = setup().await;
    let (wo_id, sync) = wo_ready_to_complete(&db).await;
    let task = add_task(&db, wo_id, "Replace the filter", true).await;
    let tsync = task_sync(&db, task.id).await;
    // From a PC that has not upgraded, while the WO is open here: the row is the technician's record.
    let outcome = apply(
        &db,
        "work_order_tasks",
        &tsync,
        &received_task_result(&db, &tsync, "cancelled").await,
    )
    .await;
    assert!(matches!(outcome, ApplyOutcome::Applied), "{outcome:?}");
    let outcome = apply(&db, "work_orders", &sync, &received_completed(&db, &sync).await).await;
    assert_eq!(code(&outcome), Some(codes::COMPLETION_GATE), "{outcome:?}");
    match outcome {
        ApplyOutcome::Conflict { message, .. } => assert!(message.contains("Replace the filter"), "{message}"),
        _ => unreachable!(),
    }
}

#[tokio::test]
async fn a_task_changed_after_completion_here_is_a_conflict() {
    let db = setup().await;
    let (wo_id, rv) = create_wo_in_progress(&db).await;
    let task = add_task(&db, wo_id, "Grease the bearing", true).await;
    tasks_ok(&db, task.id).await;
    advance_to_completed_verified(&db, wo_id, rv).await;
    let tsync = task_sync(&db, task.id).await;
    // Re-resulted on another PC.
    let changed = with(
        wire(&db, "work_order_tasks", &tsync).await,
        &[("result_code", json!("nok"))],
    );
    let outcome = apply(&db, "work_order_tasks", &tsync, &changed).await;
    assert_eq!(code(&outcome), Some(codes::TASK_AFTER_COMPLETION), "{outcome:?}");
    // Reopened on another PC.
    let reopened = with(
        wire(&db, "work_order_tasks", &tsync).await,
        &[
            ("is_completed", json!(0)),
            ("result_code", Value::Null),
            ("completed_at", Value::Null),
            ("completed_by_sync_id", Value::Null),
        ],
    );
    let outcome = apply(&db, "work_order_tasks", &tsync, &reopened).await;
    assert_eq!(code(&outcome), Some(codes::TASK_AFTER_COMPLETION), "{outcome:?}");
    // A mandatory task added on another PC.
    let added = with(
        wire(&db, "work_order_tasks", &tsync).await,
        &[
            ("task_description", json!("Added elsewhere")),
            ("is_completed", json!(0)),
            ("result_code", Value::Null),
        ],
    );
    let outcome = apply(&db, "work_order_tasks", "task-added-elsewhere", &added).await;
    assert_eq!(code(&outcome), Some(codes::TASK_AFTER_COMPLETION), "{outcome:?}");
    // Deleted on another PC.
    let outcome = delete(&db, "work_order_tasks", &tsync).await;
    assert_eq!(code(&outcome), Some(codes::TASK_AFTER_COMPLETION), "{outcome:?}");
    assert_eq!(
        text(
            &db,
            "SELECT result_code FROM work_order_tasks WHERE id = ?",
            vec![task.id.into()]
        )
        .await
        .as_deref(),
        Some("ok")
    );
    // The same state sent again: passes.
    let same = wire(&db, "work_order_tasks", &tsync).await;
    let outcome = apply(&db, "work_order_tasks", &tsync, &same).await;
    assert!(
        matches!(outcome, ApplyOutcome::Applied | ApplyOutcome::Unchanged),
        "{outcome:?}"
    );
}

#[tokio::test]
async fn a_close_received_without_failure_mode_here_is_a_conflict() {
    let db = setup().await;
    let (wo_id, rv) = create_wo_in_progress(&db).await;
    advance_to_completed_verified(&db, wo_id, rv).await;
    let sync = wo_sync(&db, wo_id).await;
    // Cleared here while the other PC closed it.
    exec(
        &db,
        "DELETE FROM work_order_failure_details WHERE work_order_id = ?",
        vec![wo_id.into()],
    )
    .await;
    let closed = status_sync(&db, "closed").await;
    let wo_row = with(
        wire(&db, "work_orders", &sync).await,
        &[("status_sync_id", json!(closed)), ("closed_at", json!(now()))],
    );
    let outcome = apply(&db, "work_orders", &sync, &wo_row).await;
    assert_eq!(code(&outcome), Some(codes::CLOSE_GATE), "{outcome:?}");
    assert_eq!(wo_status(&db, wo_id).await, "completed");
}

/// "Cause non encore connue" on the PC or phone that sends: its completion, then its close, arrive
/// without a written root cause and are applied here; without the box they are refused.
#[tokio::test]
async fn a_completion_and_a_close_with_an_unknown_cause_are_applied() {
    for unknown in [true, false] {
        let db = setup().await;
        let (wo_id, sync) = wo_ready_to_complete(&db).await;
        exec(
            &db,
            "UPDATE work_orders SET root_cause_summary = NULL WHERE id = ?",
            vec![wo_id.into()],
        )
        .await;
        exec(
            &db,
            "UPDATE work_order_failure_details SET cause_not_determined = ? WHERE work_order_id = ?",
            vec![i64::from(unknown).into(), wo_id.into()],
        )
        .await;
        if !unknown {
            // A coded failure mode, so only the missing root cause can refuse the completion.
            let (mode_id, _) = crate::wo::gap06_regression_tests::tests::ensure_failure_mode_and_cause_ids(&db).await;
            exec(
                &db,
                "UPDATE work_order_failure_details SET failure_mode_id = ? WHERE work_order_id = ?",
                vec![mode_id.into(), wo_id.into()],
            )
            .await;
        }
        let outcome = apply(&db, "work_orders", &sync, &received_completed(&db, &sync).await).await;
        if !unknown {
            match &outcome {
                ApplyOutcome::Conflict { code, message } => {
                    assert_eq!(code, codes::COMPLETION_GATE);
                    assert!(message.contains("ROOT_CAUSE"), "{message}");
                    assert!(!message.contains("FAILURE_MODE"), "{message}");
                }
                other => panic!("expected a conflict, got {other:?}"),
            }
            assert_eq!(wo_status(&db, wo_id).await, "in_progress");
            continue;
        }
        assert!(matches!(outcome, ApplyOutcome::Applied), "{outcome:?}");
        assert_eq!(wo_status(&db, wo_id).await, "completed");
    }

    let db = setup().await;
    let (wo_id, rv) = create_wo_in_progress(&db).await;
    advance_to_completed_verified(&db, wo_id, rv).await;
    let sync = wo_sync(&db, wo_id).await;
    exec(
        &db,
        "UPDATE work_orders SET root_cause_summary = NULL WHERE id = ?",
        vec![wo_id.into()],
    )
    .await;
    let closed = status_sync(&db, "closed").await;
    let wo_row = with(
        wire(&db, "work_orders", &sync).await,
        &[("status_sync_id", json!(closed)), ("closed_at", json!(now()))],
    );
    let outcome = apply(&db, "work_orders", &sync, &wo_row).await;
    assert!(matches!(outcome, ApplyOutcome::Applied), "{outcome:?}");
    assert_eq!(wo_status(&db, wo_id).await, "closed");
}

/// AU-02 (owner decision D4): a close received while a permit of the work order is still open
/// here is refused by the close gate (`close_preflight`), nothing written; applied once the permit
/// no longer holds the plant here.
#[tokio::test]
async fn a_close_received_while_a_permit_is_open_here_is_a_conflict() {
    let db = setup().await;
    let (wo_id, rv) = create_wo_in_progress(&db).await;
    advance_to_completed_verified(&db, wo_id, rv).await;
    let hot_work: i64 = db
        .query_one(Statement::from_string(
            DbBackend::Sqlite,
            "SELECT id FROM permit_types WHERE code = 'hot_work'".to_string(),
        ))
        .await
        .expect("query")
        .expect("type")
        .try_get_by_index(0)
        .expect("id");
    let permit = crate::permit::queries::create_work_permit(
        &db,
        crate::permit::domain::WorkPermitCreateInput {
            permit_type_id: hot_work,
            asset_id: None,
            entity_id: None,
            linked_work_order_id: Some(wo_id),
            expires_at: Some((chrono::Utc::now() + chrono::Duration::hours(8)).to_rfc3339()),
        },
        admin_id(&db).await,
    )
    .await
    .expect("permit");
    let sync = wo_sync(&db, wo_id).await;
    let closed = status_sync(&db, "closed").await;
    let wo_row = with(
        wire(&db, "work_orders", &sync).await,
        &[("status_sync_id", json!(closed)), ("closed_at", json!(now()))],
    );
    let outcome = apply(&db, "work_orders", &sync, &wo_row).await;
    match &outcome {
        ApplyOutcome::Conflict { code, message } => {
            assert_eq!(code, codes::CLOSE_GATE);
            assert!(message.contains("GATE_CLOSEOUT_PERMIT_OPEN"), "{message}");
        }
        other => panic!("expected a conflict, got {other:?}"),
    }
    assert_eq!(wo_status(&db, wo_id).await, "completed", "nothing written");

    // The permit cancelled here (the work order is not running): the same close applies.
    crate::permit::queries::set_work_permit_status(
        &db,
        crate::permit::domain::WorkPermitStatusInput {
            id: permit.id,
            status: "cancelled".into(),
            expected_row_version: permit.row_version,
            reason: Some("Essai : permis annulé".into()),
        },
        admin_id(&db).await,
    )
    .await
    .expect("permit cancelled");
    let outcome = apply(&db, "work_orders", &sync, &wo_row).await;
    assert!(matches!(outcome, ApplyOutcome::Applied), "{outcome:?}");
    assert_eq!(wo_status(&db, wo_id).await, "closed");
}

#[tokio::test]
async fn a_change_after_close_here_is_a_conflict() {
    use crate::wo::closeout::{self, WoCloseInput};
    let db = setup().await;
    let actor = admin_id(&db).await;
    let (wo_id, rv) = create_wo_in_progress(&db).await;
    let tool = crate::wo::tools::add_tool(
        &db,
        crate::wo::tools::AddToolInput {
            wo_id,
            tool_label: "Puller".into(),
            tool_code: None,
            origin: None,
            notes: None,
        },
        Some(actor),
    )
    .await
    .expect("tool");
    let rv = advance_to_completed_verified(&db, wo_id, rv).await;
    closeout::close_wo(
        &db,
        WoCloseInput {
            wo_id,
            actor_id: actor,
            expected_row_version: rv,
            ..Default::default()
        },
    )
    .await
    .expect("closed");
    // Rows written by these commands get their sync identity from capture, not installed in this
    // test database.
    for table in [
        "work_order_failure_details",
        "work_order_interveners",
        "work_order_tools",
    ] {
        exec(
            &db,
            &format!("UPDATE {table} SET entity_sync_id = '{table}-' || id WHERE entity_sync_id IS NULL"),
            vec![],
        )
        .await;
    }
    let fd_sync = text(
        &db,
        "SELECT entity_sync_id FROM work_order_failure_details WHERE work_order_id = ?",
        vec![wo_id.into()],
    )
    .await
    .expect("failure detail");
    let fd = with(
        wire(&db, "work_order_failure_details", &fd_sync).await,
        &[
            ("failure_mode_sync_id", Value::Null),
            ("notes", json!("changed elsewhere")),
        ],
    );
    let outcome = apply(&db, "work_order_failure_details", &fd_sync, &fd).await;
    assert_eq!(code(&outcome), Some(codes::FAILURE_DETAIL_AFTER_CLOSE), "{outcome:?}");
    let outcome = delete(&db, "work_order_failure_details", &fd_sync).await;
    assert_eq!(code(&outcome), Some(codes::FAILURE_DETAIL_AFTER_CLOSE), "{outcome:?}");

    let labour_sync = text(
        &db,
        "SELECT entity_sync_id FROM work_order_interveners WHERE work_order_id = ?",
        vec![wo_id.into()],
    )
    .await
    .expect("labour");
    let labour = with(
        wire(&db, "work_order_interveners", &labour_sync).await,
        &[("hours_worked", json!(9.5))],
    );
    let outcome = apply(&db, "work_order_interveners", "labour-added-elsewhere", &labour).await;
    assert_eq!(code(&outcome), Some(codes::LABOUR_AFTER_CLOSE), "{outcome:?}");

    let tool_sync = text(
        &db,
        "SELECT entity_sync_id FROM work_order_tools WHERE id = ?",
        vec![tool.id.into()],
    )
    .await
    .expect("tool sync id");
    let changed = with(
        wire(&db, "work_order_tools", &tool_sync).await,
        &[("usage_status", json!("not_used"))],
    );
    let outcome = apply(&db, "work_order_tools", &tool_sync, &changed).await;
    assert_eq!(code(&outcome), Some(codes::TOOL_AFTER_CLOSE), "{outcome:?}");
}

#[tokio::test]
async fn a_received_verification_by_the_labour_person_is_a_conflict() {
    let db = setup().await;
    let (wo_id, sync) = wo_ready_to_complete(&db).await;
    let verification = |wo: &str, by: &str| {
        let Value::Object(p) = json!({
            "_sync_format": "row.v1",
            "work_order_sync_id": wo,
            "verified_by_sync_id": by,
            "verified_at": now(),
            "result": "pass",
            "return_to_service_confirmed": 1,
        }) else {
            unreachable!()
        };
        p
    };
    let admin = admin_sync(&db).await;
    // Not completed here yet: waits for the completion (review B3); closed or cancelled here: refused.
    let outcome = apply(
        &db,
        "work_order_verifications",
        "ver-early",
        &verification(&sync, &admin),
    )
    .await;
    assert!(matches!(outcome, ApplyOutcome::Deferred { .. }), "{outcome:?}");
    for status in ["closed", "cancelled"] {
        set_wo_status(&db, wo_id, status).await;
        let outcome = apply(
            &db,
            "work_order_verifications",
            "ver-late",
            &verification(&sync, &admin),
        )
        .await;
        assert_eq!(
            code(&outcome),
            Some(codes::VERIFICATION_WRONG_STATUS),
            "{status}: {outcome:?}"
        );
    }
    set_wo_status(&db, wo_id, "completed").await;
    // By the responsible (admin).
    let outcome = apply(
        &db,
        "work_order_verifications",
        "ver-resp",
        &verification(&sync, &admin),
    )
    .await;
    assert_eq!(code(&outcome), Some(codes::SELF_VERIFICATION), "{outcome:?}");
    // No responsible: by the person who recorded the labour (D7).
    exec(
        &db,
        "UPDATE work_orders SET primary_responsible_id = NULL WHERE id = ?",
        vec![wo_id.into()],
    )
    .await;
    let outcome = apply(
        &db,
        "work_order_verifications",
        "ver-labour",
        &verification(&sync, &admin),
    )
    .await;
    assert_eq!(code(&outcome), Some(codes::VERIFIER_RECORDED_LABOUR), "{outcome:?}");
    // By someone else: applied.
    let other = super::closeout_tests::tests::create_second_user(&db).await;
    let other_sync = text(
        &db,
        "SELECT entity_sync_id FROM user_accounts WHERE id = ?",
        vec![other.into()],
    )
    .await
    .expect("sync");
    let outcome = apply(
        &db,
        "work_order_verifications",
        "ver-ok",
        &verification(&sync, &other_sync),
    )
    .await;
    assert!(matches!(outcome, ApplyOutcome::Applied), "{outcome:?}");
}

#[tokio::test]
async fn take_theirs_reruns_the_closeout_gate() {
    let db = setup().await;
    let (wo_id, sync) = wo_ready_to_complete(&db).await;
    let task = add_task(&db, wo_id, "Re-torque", true).await;
    inbox(
        &db,
        "b-4",
        "work_orders",
        &sync,
        70,
        &received_completed(&db, &sync).await,
    )
    .await;
    materialize(&db).await;
    let conflicts = crate::sync::queries::list_sync_conflicts(&db, Default::default())
        .await
        .expect("list");
    let conflict = conflicts
        .iter()
        .find(|c| c.entity_type == "work_orders" && c.entity_sync_id == sync)
        .expect("completion conflict");
    let take = |db: &DatabaseConnection| {
        let conflict = conflict.clone();
        let db = db.clone();
        async move {
            let tx = db.begin().await.expect("begin");
            let r = crate::sync::conflicts::take_remote_version(&tx, &conflict).await;
            if r.is_ok() {
                tx.commit().await.expect("commit");
            } else {
                tx.rollback().await.expect("rollback");
            }
            r
        }
    };
    assert!(take(&db).await.is_err(), "the same rule refuses the server version");
    assert_eq!(wo_status(&db, wo_id).await, "in_progress");
    tasks_ok(&db, task.id).await;
    take(&db).await.expect("passes once the task is closed here");
    assert_eq!(wo_status(&db, wo_id).await, "completed");
}

/// A PC joining the plant receives by snapshot a work order closed long ago, with a mandatory task
/// closed cancelled before the rule: applied with its children (pages are stored before any is
/// applied, the children in any order), never refused. The same rows received as changes (not a
/// snapshot) are judged.
#[tokio::test]
async fn a_snapshot_arrival_applies_history_without_false_conflicts() {
    use crate::wo::closeout::{self, WoCloseInput};
    let source = setup().await;
    let actor = admin_id(&source).await;
    let (wo_id, rv) = create_wo_in_progress(&source).await;
    let rv = advance_to_completed_verified(&source, wo_id, rv).await;
    closeout::close_wo(
        &source,
        WoCloseInput {
            wo_id,
            actor_id: actor,
            expected_row_version: rv,
            ..Default::default()
        },
    )
    .await
    .expect("closed");
    exec(
        &source,
        "INSERT INTO work_order_tasks (work_order_id, task_description, sequence_order, is_mandatory, is_completed, \
         result_code, origin, entity_sync_id) VALUES (?, 'Legacy step', 1, 1, 1, 'cancelled', 'planned', 'task-legacy')",
        vec![wo_id.into()],
    )
    .await;
    // Sync identities as capture would give them (not installed in this test database).
    for table in [
        "wo_state_transition_log",
        "work_order_failure_details",
        "work_order_interveners",
        "work_order_tasks",
        "work_order_verifications",
    ] {
        exec(
            &source,
            &format!("UPDATE {table} SET entity_sync_id = '{table}-' || id WHERE entity_sync_id IS NULL"),
            vec![],
        )
        .await;
    }
    let sync = wo_sync(&source, wo_id).await;
    let mut rows: Vec<(String, String, Payload)> = Vec::new();
    for (table, col) in [
        ("wo_state_transition_log", "wo_id"),
        ("work_order_failure_details", "work_order_id"),
        ("work_order_interveners", "work_order_id"),
        ("work_order_tasks", "work_order_id"),
        ("work_order_verifications", "work_order_id"),
    ] {
        let sids = source
            .query_all(Statement::from_sql_and_values(
                DbBackend::Sqlite,
                format!("SELECT entity_sync_id FROM {table} WHERE {col} = ? AND entity_sync_id IS NOT NULL"),
                [wo_id.into()],
            ))
            .await
            .expect("children");
        for r in sids {
            let sid: String = r.try_get_by_index(0).expect("sid");
            let p = wire(&source, table, &sid).await;
            rows.push((table.to_string(), sid, p));
        }
    }
    let wo_row = wire(&source, "work_orders", &sync).await;

    for (batch, children_first) in [("snapshot-all-1", true), ("snapshot-all-2", false), ("b-delta", true)] {
        let target = setup().await;
        seed_test_equipment(&target).await;
        super::closeout_tests::tests::create_second_user(&target).await;
        activate(&target, "tenant-plant-a").await;
        if !children_first {
            inbox(&target, batch, "work_orders", &sync, 5, &wo_row).await;
        }
        for (table, sid, p) in &rows {
            inbox(&target, batch, table, sid, 5, p).await;
        }
        if children_first {
            inbox(&target, batch, "work_orders", &sync, 5, &wo_row).await;
        }
        let result = materialize(&target).await;
        let found = conflict_codes(&target).await;
        let applied = text(
            &target,
            "SELECT s.code FROM work_orders w JOIN work_order_statuses s ON s.id = w.status_id WHERE w.entity_sync_id = ?",
            vec![sync.clone().into()],
        )
        .await;
        if batch.starts_with("snapshot-") {
            assert_eq!(result.conflicts, 0, "{batch}: {found:?}");
            let waiting: Vec<String> = target
                .query_all(Statement::from_string(
                    DbBackend::Sqlite,
                    "SELECT entity_type || ' ' || apply_status || ' ' || COALESCE(rejection_message, '') \
                     FROM sync_inbox WHERE apply_status <> 'applied'"
                        .to_string(),
                ))
                .await
                .expect("inbox")
                .iter()
                .filter_map(|r| r.try_get_by_index::<String>(0).ok())
                .collect();
            assert_eq!(applied.as_deref(), Some("closed"), "{batch}: {waiting:?}");
            assert_eq!(
                text(
                    &target,
                    "SELECT result_code FROM work_order_tasks WHERE entity_sync_id = 'task-legacy'",
                    vec![]
                )
                .await
                .as_deref(),
                Some("cancelled"),
                "{batch}"
            );
        } else {
            assert!(
                found
                    .iter()
                    .any(|c| c == codes::COMPLETION_GATE || c == codes::CLOSE_GATE),
                "{batch}: {found:?}"
            );
            assert_eq!(applied, None, "{batch}: not written");
        }
    }

    // Received as changes, without the legacy task, but verified by the WO's own responsible: the
    // verifier rule holds inside the group of a work order new here too.
    let admin = admin_sync(&source).await;
    let target = setup().await;
    seed_test_equipment(&target).await;
    super::closeout_tests::tests::create_second_user(&target).await;
    for (table, sid, p) in rows.iter().filter(|(_, sid, _)| sid != "task-legacy") {
        let p = if table == "work_order_verifications" {
            with(p.clone(), &[("verified_by_sync_id", json!(admin))])
        } else {
            p.clone()
        };
        inbox(&target, "b-self", table, sid, 5, &p).await;
    }
    inbox(&target, "b-self", "work_orders", &sync, 5, &wo_row).await;
    materialize(&target).await;
    let found = conflict_codes(&target).await;
    assert!(found.iter().any(|c| c == "SYNC_GROUP_REFUSED"), "{found:?}");
    assert_eq!(
        text(
            &target,
            "SELECT entity_sync_id FROM work_orders WHERE entity_sync_id = ?",
            vec![sync.clone().into()]
        )
        .await,
        None,
        "not written"
    );
}

// ── Review fixes (B1, B2, N2, S1-S3, S7, N5) ────────────────────────────────────────────────────

/// Gives every child row of these tables a sync identity (capture is not installed in these test
/// databases) and returns the rows, as another PC would send them.
async fn rows_of(source: &DatabaseConnection, wo_id: i64, tables: &[(&str, &str)]) -> Vec<(String, String, Payload)> {
    let mut rows = Vec::new();
    for (table, col) in tables {
        exec(
            source,
            &format!("UPDATE {table} SET entity_sync_id = '{table}-' || id WHERE entity_sync_id IS NULL"),
            vec![],
        )
        .await;
        let sids = source
            .query_all(Statement::from_sql_and_values(
                DbBackend::Sqlite,
                format!("SELECT entity_sync_id FROM {table} WHERE {col} = ? ORDER BY id"),
                [wo_id.into()],
            ))
            .await
            .expect("children");
        for r in sids {
            let sid: String = r.try_get_by_index(0).expect("sid");
            let p = wire(source, table, &sid).await;
            rows.push((table.to_string(), sid, p));
        }
    }
    rows
}

const CHILD_TABLES: &[(&str, &str)] = &[
    ("wo_state_transition_log", "wo_id"),
    ("work_order_failure_details", "work_order_id"),
    ("work_order_interveners", "work_order_id"),
    ("work_order_tasks", "work_order_id"),
    ("work_order_tools", "work_order_id"),
    ("work_order_verifications", "work_order_id"),
];

/// Activates `db` into organisation `tenant` (a PC syncs only once activated).
async fn activate(db: &DatabaseConnection, tenant: &str) {
    crate::commands::product_license::record_activation_claim_for_tests(db, tenant, "fp-target", "token-target")
        .await
        .expect("activation");
}

/// A PC holding the same reference rows as `setup()` (equipment, second user).
async fn target_pc() -> DatabaseConnection {
    let target = setup().await;
    seed_test_equipment(&target).await;
    super::closeout_tests::tests::create_second_user(&target).await;
    target
}

/// Puts a work order's children then the work order in `target`'s inbox under `batch`, then
/// applies the inbox.
async fn receive(
    target: &DatabaseConnection,
    batch: &str,
    wo: (&str, &Payload),
    rows: &[(String, String, Payload)],
    version: i64,
) -> crate::sync::materialize::MaterializeInboxResult {
    for (table, sid, p) in rows {
        inbox(target, batch, table, sid, version, p).await;
    }
    inbox(target, batch, "work_orders", wo.0, version, wo.1).await;
    materialize(target).await
}

async fn add_tool_to(db: &DatabaseConnection, wo_id: i64) {
    crate::wo::tools::add_tool(
        db,
        crate::wo::tools::AddToolInput {
            wo_id,
            tool_label: "Torque wrench".into(),
            tool_code: None,
            origin: None,
            notes: None,
        },
        None,
    )
    .await
    .expect("tool");
}

async fn status_by_sync(db: &DatabaseConnection, sync: &str) -> Option<String> {
    text(
        db,
        "SELECT s.code FROM work_orders w JOIN work_order_statuses s ON s.id = w.status_id WHERE w.entity_sync_id = ?",
        vec![sync.into()],
    )
    .await
}

async fn user_sync_of(db: &DatabaseConnection, id: i64) -> String {
    text(
        db,
        "SELECT entity_sync_id FROM user_accounts WHERE id = ?",
        vec![id.into()],
    )
    .await
    .expect("user sync id")
}

/// B1: a work order received cancelled (new here, by a snapshot or as changes from a PC that
/// created and cancelled it offline) brings its task, labour and tool with it, never refused
/// against the status it has just been given.
#[tokio::test]
async fn a_cancelled_work_order_arrives_with_its_children() {
    let source = setup().await;
    let (wo_id, sync) = wo_ready_to_complete(&source).await;
    add_task(&source, wo_id, "Inspect the seal", true).await;
    add_tool_to(&source, wo_id).await;
    set_wo_status(&source, wo_id, "cancelled").await;
    let rows = rows_of(&source, wo_id, CHILD_TABLES).await;
    let wo_row = wire(&source, "work_orders", &sync).await;
    for batch in ["snapshot-all-join", "b-offline-cancel"] {
        let target = target_pc().await;
        let result = receive(&target, batch, (&sync, &wo_row), &rows, 5).await;
        assert_eq!(result.conflicts, 0, "{batch}: {:?}", conflict_codes(&target).await);
        assert_eq!(
            status_by_sync(&target, &sync).await.as_deref(),
            Some("cancelled"),
            "{batch}"
        );
        for (table, sid, _) in &rows {
            assert_eq!(
                inbox_status(&target, table, sid).await.as_deref(),
                Some("applied"),
                "{batch} {table}"
            );
        }
    }
}

/// B1: verified on another PC, then reopened there: this PC (holding it completed) receives the
/// reopening with the verification, both applied.
#[tokio::test]
async fn a_verification_received_with_the_reopening_is_applied() {
    let db = setup().await;
    let (wo_id, sync) = wo_ready_to_complete(&db).await;
    let actor = admin_id(&db).await;
    let rv = crate::wo::queries::get_work_order(&db, wo_id)
        .await
        .expect("wo")
        .expect("wo")
        .row_version;
    crate::wo::execution::complete_wo_mechanically(
        &db,
        crate::wo::execution::WoMechCompleteInput {
            wo_id,
            actor_id: actor,
            expected_row_version: rv,
            actual_end: None,
            actual_duration_hours: None,
            conclusion: None,
        },
    )
    .await
    .expect("completed here");
    let other = super::closeout_tests::tests::create_second_user(&db).await;
    let Value::Object(verification) = json!({
        "_sync_format": "row.v1",
        "work_order_sync_id": sync,
        "verified_by_sync_id": user_sync_of(&db, other).await,
        "verified_at": now(),
        "result": "fail",
        "return_to_service_confirmed": 0,
    }) else {
        unreachable!()
    };
    let in_progress = status_sync(&db, "in_progress").await;
    let reopened = with(
        wire(&db, "work_orders", &sync).await,
        &[("status_sync_id", json!(in_progress)), ("updated_at", json!(now()))],
    );
    inbox(
        &db,
        "b-reopen",
        "work_order_verifications",
        "ver-before-reopen",
        1,
        &verification,
    )
    .await;
    inbox(&db, "b-reopen", "work_orders", &sync, 80, &reopened).await;
    let result = materialize(&db).await;
    assert_eq!(result.conflicts, 0, "{:?}", conflict_codes(&db).await);
    assert_eq!(wo_status(&db, wo_id).await, "in_progress");
    assert_eq!(
        inbox_status(&db, "work_order_verifications", "ver-before-reopen")
            .await
            .as_deref(),
        Some("applied")
    );
}

/// B2 / N2: a completed work order whose verifier recorded the labour (no responsible), from before
/// D7: applied by a snapshot this PC asked for; the same rows as changes are refused, also when the
/// server names the exchange batch like a snapshot.
#[tokio::test]
async fn snapshot_history_skips_the_verifier_rules_but_changes_do_not() {
    let source = setup().await;
    let (wo_id, rv) = create_wo_in_progress(&source).await;
    advance_to_completed_verified(&source, wo_id, rv).await;
    let actor = admin_id(&source).await;
    exec(
        &source,
        "UPDATE work_orders SET primary_responsible_id = NULL WHERE id = ?",
        vec![wo_id.into()],
    )
    .await;
    exec(
        &source,
        "UPDATE work_order_verifications SET verified_by_id = ? WHERE work_order_id = ?",
        vec![actor.into(), wo_id.into()],
    )
    .await;
    let sync = wo_sync(&source, wo_id).await;
    let rows = rows_of(&source, wo_id, CHILD_TABLES).await;
    let wo_row = wire(&source, "work_orders", &sync).await;

    let target = target_pc().await;
    activate(&target, "tenant-plant-a").await;
    let result = receive(&target, "snapshot-all-history", (&sync, &wo_row), &rows, 5).await;
    assert_eq!(result.conflicts, 0, "{:?}", conflict_codes(&target).await);
    assert_eq!(status_by_sync(&target, &sync).await.as_deref(), Some("completed"));

    let disguised = crate::sync::materialize::exchange_batch_id("snapshot-all-evil");
    assert!(!disguised.starts_with(crate::sync::materialize::SNAPSHOT_BATCH_PREFIX));
    for batch in ["b-delta-history", disguised.as_str()] {
        let target = target_pc().await;
        receive(&target, batch, (&sync, &wo_row), &rows, 5).await;
        let found = conflict_codes(&target).await;
        assert!(found.iter().any(|c| c == "SYNC_GROUP_REFUSED"), "{batch}: {found:?}");
        assert_eq!(status_by_sync(&target, &sync).await, None, "{batch}: not written");
    }
}

/// The snapshot skip holds only on a PC's first join (no complete pull recorded for the
/// organisation it is activated for) and while nothing of the work order is held here. The D7
/// history above (a verifier who recorded the labour, no responsible): its verification follows its
/// work order's decision (applied unjudged, or refused with it).
#[tokio::test]
async fn snapshot_history_is_skipped_only_on_a_first_join() {
    let source = setup().await;
    let (wo_id, rv) = create_wo_in_progress(&source).await;
    advance_to_completed_verified(&source, wo_id, rv).await;
    let actor = admin_id(&source).await;
    exec(
        &source,
        "UPDATE work_orders SET primary_responsible_id = NULL WHERE id = ?",
        vec![wo_id.into()],
    )
    .await;
    exec(
        &source,
        "UPDATE work_order_verifications SET verified_by_id = ? WHERE work_order_id = ?",
        vec![actor.into(), wo_id.into()],
    )
    .await;
    let sync = wo_sync(&source, wo_id).await;
    let rows = rows_of(&source, wo_id, CHILD_TABLES).await;
    let wo_row = wire(&source, "work_orders", &sync).await;
    // (a) First join: applied as the plant's history, its verification too.
    let target = target_pc().await;
    activate(&target, "tenant-plant-a").await;
    let result = receive(&target, "snapshot-all-join", (&sync, &wo_row), &rows, 5).await;
    assert_eq!(result.conflicts, 0, "{:?}", conflict_codes(&target).await);
    assert_eq!(status_by_sync(&target, &sync).await.as_deref(), Some("completed"));
    for (table, sid, _) in &rows {
        assert_eq!(
            inbox_status(&target, table, sid).await.as_deref(),
            Some("applied"),
            "first join: {table} follows its work order"
        );
    }

    // (b) A snapshot asked for again once this PC completed a full pull of its organisation (the
    // server refused its checkpoint): the work order new here is judged as a received change.
    let target = target_pc().await;
    activate(&target, "tenant-plant-a").await;
    crate::sync::plant_join::record_complete_pull(&target, "tenant-plant-a")
        .await
        .expect("complete pull");
    receive(&target, "snapshot-all-rebootstrap", (&sync, &wo_row), &rows, 5).await;
    refused(&target, &sync, "re-bootstrap after a complete pull").await;

    // (d) Re-activated into another organisation (no local data reset): that organisation's first
    // snapshot here is its first join.
    let target = target_pc().await;
    activate(&target, "tenant-plant-a").await;
    crate::sync::plant_join::record_complete_pull(&target, "tenant-plant-a")
        .await
        .expect("complete pull");
    activate(&target, "tenant-plant-b").await;
    let result = receive(&target, "snapshot-all-join-b", (&sync, &wo_row), &rows, 5).await;
    assert_eq!(result.conflicts, 0, "{:?}", conflict_codes(&target).await);
    assert_eq!(status_by_sync(&target, &sync).await.as_deref(), Some("completed"));

    // Fail safe: a PC with no activation judges.
    let target = target_pc().await;
    receive(&target, "snapshot-all-unactivated", (&sync, &wo_row), &rows, 5).await;
    refused(&target, &sync, "no activation").await;

    // (c) Held here: refused from an exchange (open conflict), then received by the snapshot of the
    // first join: judged again, never applied unjudged.
    let target = target_pc().await;
    activate(&target, "tenant-plant-a").await;
    receive(&target, "b-delta-held", (&sync, &wo_row), &rows, 5).await;
    refused(&target, &sync, "from an exchange").await;
    receive(&target, "snapshot-all-held", (&sync, &wo_row), &rows, 6).await;
    refused(&target, &sync, "first join, but held here in conflict").await;
}

/// A first-join snapshot row of a work order already held here is judged (R3): its completion with
/// a mandatory task open here is refused.
#[tokio::test]
async fn a_snapshot_row_of_a_work_order_held_here_is_judged() {
    let db = setup().await;
    activate(&db, "tenant-plant-a").await;
    let (wo_id, sync) = wo_ready_to_complete(&db).await;
    add_task(&db, wo_id, "Lock out and try", true).await;
    let payload = received_completed(&db, &sync).await;
    inbox(&db, "snapshot-all-join", "work_orders", &sync, 80, &payload).await;
    materialize(&db).await;
    let found = conflict_codes(&db).await;
    assert!(found.iter().any(|c| c == codes::COMPLETION_GATE), "{found:?}");
    assert_eq!(wo_status(&db, wo_id).await, "in_progress", "nothing written");
}

/// Review N1: a version of the work order waiting from an exchange makes it held here (judged); one
/// waiting from an earlier page of a snapshot does not (still the plant's history of the first join).
#[tokio::test]
async fn a_waiting_exchange_version_makes_a_snapshot_work_order_held_but_a_snapshot_page_does_not() {
    let source = setup().await;
    let (wo_id, rv) = create_wo_in_progress(&source).await;
    advance_to_completed_verified(&source, wo_id, rv).await;
    let sync = wo_sync(&source, wo_id).await;
    let wo_row = wire(&source, "work_orders", &sync).await;
    let target = target_pc().await;
    activate(&target, "tenant-plant-a").await;
    let judged = || async {
        crate::sync::materialize::judged_as_row_of_batch(
            "snapshot-all-join",
            crate::wo::closeout_sync::closeout_entry(&target, &sync, &wo_row),
        )
        .await
        .expect("entry")
        .expect("status here")
        .expect("new here: an entry")
        .judged
    };
    assert!(!judged().await, "nothing held: first-join history");

    for (batch, held) in [("snapshot-all-page-1", false), ("b-delta-waiting", true)] {
        inbox(&target, batch, "work_orders", &sync, 4, &wo_row).await;
        exec(
            &target,
            "UPDATE sync_inbox SET apply_status = 'deferred' WHERE server_batch_id = ?",
            vec![batch.into()],
        )
        .await;
        assert_eq!(judged().await, held, "{batch}");
        exec(
            &target,
            "DELETE FROM sync_inbox WHERE server_batch_id = ?",
            vec![batch.into()],
        )
        .await;
    }
}

/// The work order `sync` was refused here (its group, `SYNC_GROUP_REFUSED`), not written, and its
/// verification not applied: the child follows its work order's decision.
async fn refused(target: &DatabaseConnection, sync: &str, why: &str) {
    let found = conflict_codes(target).await;
    assert!(found.iter().any(|c| c == "SYNC_GROUP_REFUSED"), "{why}: {found:?}");
    assert_eq!(status_by_sync(target, sync).await, None, "{why}: not written");
    let verifications: Vec<String> = target
        .query_all(Statement::from_string(
            DbBackend::Sqlite,
            "SELECT apply_status FROM sync_inbox WHERE entity_type = 'work_order_verifications'".to_string(),
        ))
        .await
        .expect("inbox")
        .iter()
        .filter_map(|r| r.try_get_by_index::<String>(0).ok())
        .collect();
    assert!(!verifications.is_empty(), "{why}: a verification received");
    assert!(
        verifications.iter().all(|s| s != "applied"),
        "{why}: the verification follows its work order: {verifications:?}"
    );
}

/// S7 / N5: a mandatory task deleted or made optional past planning, and a task result received
/// alone while its work order is not executed here, are refused.
#[tokio::test]
async fn mandatory_tasks_are_not_removed_and_results_wait_for_execution() {
    let db = setup().await;
    let (wo_id, _) = create_wo_in_progress(&db).await;
    let task = add_task(&db, wo_id, "Isolate the drive", true).await;
    let tsync = task_sync(&db, task.id).await;
    let optional = with(
        wire(&db, "work_order_tasks", &tsync).await,
        &[("is_mandatory", json!(0))],
    );
    let outcome = apply(&db, "work_order_tasks", &tsync, &optional).await;
    assert_eq!(code(&outcome), Some(codes::MANDATORY_TASK_REMOVED), "{outcome:?}");
    let outcome = delete(&db, "work_order_tasks", &tsync).await;
    assert_eq!(code(&outcome), Some(codes::MANDATORY_TASK_REMOVED), "{outcome:?}");

    // While planning here: allowed.
    set_wo_status(&db, wo_id, "planning").await;
    let outcome = apply(&db, "work_order_tasks", &tsync, &optional).await;
    assert!(matches!(outcome, ApplyOutcome::Applied), "{outcome:?}");
    // A result received alone while the work order is ready here: waits for its start (review B3);
    // on hold: applied.
    set_wo_status(&db, wo_id, "ready").await;
    let result = received_task_result(&db, &tsync, "ok").await;
    let outcome = apply(&db, "work_order_tasks", &tsync, &result).await;
    assert!(matches!(outcome, ApplyOutcome::Deferred { .. }), "{outcome:?}");
    set_wo_status(&db, wo_id, "on_hold").await;
    let outcome = apply(&db, "work_order_tasks", &tsync, &result).await;
    assert!(matches!(outcome, ApplyOutcome::Applied), "{outcome:?}");
}

/// S1: the closer of a received close is the person of the transition of this close.
#[tokio::test]
async fn the_closer_is_read_from_the_close_being_judged() {
    let db = setup().await;
    let (wo_id, _) = create_wo_in_progress(&db).await;
    let actor = admin_id(&db).await;
    let other = super::closeout_tests::tests::create_second_user(&db).await;
    for (by, at) in [(actor, "2026-05-01T10:00:00Z"), (other, "2026-06-01T10:00:00Z")] {
        exec(
            &db,
            "INSERT INTO wo_state_transition_log (wo_id, from_status, to_status, action, actor_id, acted_at) \
             VALUES (?, 'completed', 'closed', 'close', ?, ?)",
            vec![wo_id.into(), by.into(), at.into()],
        )
        .await;
    }
    exec(
        &db,
        "UPDATE work_orders SET closed_at = '2026-05-01T10:00:00Z' WHERE id = ?",
        vec![wo_id.into()],
    )
    .await;
    assert_eq!(
        crate::wo::closeout_sync::closer_of(&db, wo_id).await.expect("closer"),
        Some(actor)
    );
    exec(
        &db,
        "UPDATE work_orders SET closed_at = '2026-07-01T10:00:00Z' WHERE id = ?",
        vec![wo_id.into()],
    )
    .await;
    assert_eq!(
        crate::wo::closeout_sync::closer_of(&db, wo_id).await.expect("closer"),
        None
    );
}

/// S2: at close, a verification counts only while its verifier is still independent (not the
/// responsible; without one, nobody who recorded labour): local close and received close.
#[tokio::test]
async fn close_counts_only_an_independent_verification() {
    use crate::wo::closeout::{self, WoCloseInput};
    let db = setup().await;
    let actor = admin_id(&db).await;
    let (wo_id, rv) = create_wo_in_progress(&db).await;
    let rv = advance_to_completed_verified(&db, wo_id, rv).await;
    let verifier = super::closeout_tests::tests::create_second_user(&db).await;
    // The verifier became the responsible after verifying.
    exec(
        &db,
        "UPDATE work_orders SET primary_responsible_id = ? WHERE id = ?",
        vec![verifier.into(), wo_id.into()],
    )
    .await;
    let r = closeout::close_wo(
        &db,
        WoCloseInput {
            wo_id,
            actor_id: actor,
            expected_row_version: rv,
            ..Default::default()
        },
    )
    .await;
    match r {
        Err(crate::errors::AppError::ValidationFailed(e)) => assert!(
            e.iter()
                .any(|m| m.starts_with("GATE_CLOSEOUT_VERIFIER_NOT_INDEPENDENT")),
            "{e:?}"
        ),
        other => panic!("refused expected, got {other:?}"),
    }
    let sync = wo_sync(&db, wo_id).await;
    let closed = status_sync(&db, "closed").await;
    let wo_row = with(
        wire(&db, "work_orders", &sync).await,
        &[("status_sync_id", json!(closed)), ("closed_at", json!(now()))],
    );
    let outcome = apply(&db, "work_orders", &sync, &wo_row).await;
    assert_eq!(code(&outcome), Some(codes::CLOSE_GATE), "{outcome:?}");
}

/// S3: a received close using the FMECA parts override (critical suggested parts not consumed):
/// the signer must be active, hold the role and differ from the closer of this close; the
/// password is not checked again here.
#[tokio::test]
async fn a_received_close_checks_the_stored_fmeca_override_signer() {
    let db = setup().await;
    let admin = admin_id(&db).await;
    let (wo_id, rv) = create_wo_in_progress(&db).await;
    advance_to_completed_verified(&db, wo_id, rv).await;
    let verifier = super::closeout_tests::tests::create_second_user(&db).await;
    // A critical FMECA line with a suggested part for the WO's equipment and failure mode (a
    // published mode: the close checks it).
    let (mode, _) = crate::wo::gap06_regression_tests::tests::ensure_failure_mode_and_cause_ids(&db).await;
    exec(&db, "PRAGMA foreign_keys = OFF", vec![]).await;
    exec(
        &db,
        "INSERT INTO fmeca_analyses (entity_sync_id, equipment_id, title, created_at, updated_at) \
         VALUES ('fmeca-s3', 1, 'S3', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')",
        vec![],
    )
    .await;
    exec(
        &db,
        "INSERT INTO fmeca_items (entity_sync_id, analysis_id, failure_mode_id, severity, occurrence, detectability, \
         rpn, review_required, updated_at) \
         VALUES ('fmeca-item-s3', (SELECT id FROM fmeca_analyses WHERE entity_sync_id = 'fmeca-s3'), ?, 10, 10, 10, \
         1000, 0, '2026-01-01T00:00:00Z')",
        vec![mode.into()],
    )
    .await;
    exec(
        &db,
        "INSERT INTO fmeca_item_parts (fmeca_item_id, article_id) \
         VALUES ((SELECT id FROM fmeca_items WHERE entity_sync_id = 'fmeca-item-s3'), 8888)",
        vec![],
    )
    .await;
    exec(
        &db,
        "UPDATE work_order_failure_details SET failure_mode_id = ? WHERE work_order_id = ?",
        vec![mode.into(), wo_id.into()],
    )
    .await;
    exec(&db, "PRAGMA foreign_keys = ON", vec![]).await;
    exec(
        &db,
        "UPDATE closeout_validation_policies SET require_fmeca_parts_for_critical = 1, \
         fmeca_parts_override_require_distinct_signer = 1",
        vec![],
    )
    .await;
    let closed_at = "2026-06-02T10:00:00Z";
    let sync = wo_sync(&db, wo_id).await;
    let closed = status_sync(&db, "closed").await;
    let admin_sync = user_sync_of(&db, admin).await;
    let verifier_sync = user_sync_of(&db, verifier).await;
    // The close transition of this close (received earlier), by the verifier user.
    exec(
        &db,
        "INSERT INTO wo_state_transition_log (wo_id, from_status, to_status, action, actor_id, acted_at) \
         VALUES (?, 'completed', 'closed', 'close', ?, ?)",
        vec![wo_id.into(), verifier.into(), closed_at.into()],
    )
    .await;
    let base = wire(&db, "work_orders", &sync).await;
    let close = |signer: &str| {
        with(
            base.clone(),
            &[
                ("status_sync_id", json!(closed)),
                ("closed_at", json!(closed_at)),
                (
                    "fmeca_parts_override_reason",
                    json!("Critical bearing not in stock; temporary repair approved by supervisor."),
                ),
                ("fmeca_parts_override_signed_by_sync_id", json!(signer)),
            ],
        )
    };
    let set_closer = |by: i64| {
        exec(
            &db,
            "UPDATE wo_state_transition_log SET actor_id = ? WHERE wo_id = ? AND to_status = 'closed'",
            vec![by.into(), wo_id.into()],
        )
    };
    // The administrator signs the override of the close they made themselves: refused.
    set_closer(admin).await;
    let outcome = apply(&db, "work_orders", &sync, &close(&admin_sync)).await;
    assert_eq!(
        code(&outcome),
        Some(codes::CLOSE_GATE),
        "signer is the closer: {outcome:?}"
    );
    // Signer without the role (the verifier user holds none), another closer: refused.
    set_closer(admin).await;
    let outcome = apply(&db, "work_orders", &sync, &close(&verifier_sync)).await;
    assert_eq!(
        code(&outcome),
        Some(codes::CLOSE_GATE),
        "signer without the role: {outcome:?}"
    );
    // An administrator signs, the verifier user closed — but the signer is inactive: refused.
    set_closer(verifier).await;
    exec(
        &db,
        "UPDATE user_accounts SET is_active = 0 WHERE id = ?",
        vec![admin.into()],
    )
    .await;
    let outcome = apply(&db, "work_orders", &sync, &close(&admin_sync)).await;
    assert_eq!(code(&outcome), Some(codes::CLOSE_GATE), "inactive signer: {outcome:?}");
    exec(
        &db,
        "UPDATE user_accounts SET is_active = 1 WHERE id = ?",
        vec![admin.into()],
    )
    .await;
    // No transition of this close here: the signer cannot be shown distinct from the closer.
    exec(
        &db,
        "UPDATE wo_state_transition_log SET acted_at = '2026-06-01T00:00:00Z' WHERE wo_id = ? AND to_status = 'closed'",
        vec![wo_id.into()],
    )
    .await;
    let outcome = apply(&db, "work_orders", &sync, &close(&admin_sync)).await;
    assert_eq!(
        code(&outcome),
        Some(codes::CLOSE_GATE),
        "no close transition: {outcome:?}"
    );
    exec(
        &db,
        "UPDATE wo_state_transition_log SET acted_at = ? WHERE wo_id = ? AND to_status = 'closed'",
        vec![closed_at.into(), wo_id.into()],
    )
    .await;
    // Valid: applied (the signer's password was checked where the close was made).
    let outcome = apply(&db, "work_orders", &sync, &close(&admin_sync)).await;
    assert!(matches!(outcome, ApplyOutcome::Applied), "{outcome:?}");
    assert_eq!(wo_status(&db, wo_id).await, "closed");
}

/// S8 (design test 26): PC1 adds a mandatory task while PC2 completes the WO; both refuse the
/// other's change; PC1 keeps its version, PC2 receives it, then takes PC1's task: both PCs end with
/// the WO in progress and the task open, no conflict left open.
#[tokio::test]
async fn keep_mine_on_one_side_converges() {
    use crate::sync::domain::ResolveSyncConflictInput;
    let pc1 = setup().await;
    let (wo_id, sync) = wo_ready_to_complete(&pc1).await;
    let pc2 = target_pc().await;
    let rows = rows_of(&pc1, wo_id, CHILD_TABLES).await;
    let wo_row = wire(&pc1, "work_orders", &sync).await;
    let first = receive(&pc2, "b-1", (&sync, &wo_row), &rows, 10).await;
    assert_eq!(first.conflicts, 0, "{:?}", conflict_codes(&pc2).await);
    let wo2 = scalar(&pc2, &sync).await;

    // PC2 completes; PC1 adds a mandatory task meanwhile.
    let admin2 = admin_id(&pc2).await;
    let rv2 = crate::wo::queries::get_work_order(&pc2, wo2)
        .await
        .expect("wo")
        .expect("wo")
        .row_version;
    crate::wo::execution::complete_wo_mechanically(
        &pc2,
        crate::wo::execution::WoMechCompleteInput {
            wo_id: wo2,
            actor_id: admin2,
            expected_row_version: rv2,
            actual_end: None,
            actual_duration_hours: None,
            conclusion: None,
        },
    )
    .await
    .expect("PC2 completes");
    let task = add_task(&pc1, wo_id, "Re-check the alignment", true).await;
    let tsync = task_sync(&pc1, task.id).await;

    // The exchange: each PC receives the other's change and refuses it.
    inbox(
        &pc1,
        "b-2",
        "work_orders",
        &sync,
        20,
        &wire(&pc2, "work_orders", &sync).await,
    )
    .await;
    materialize(&pc1).await;
    assert_eq!(conflict_codes(&pc1).await, vec![codes::COMPLETION_GATE.to_string()]);
    inbox(
        &pc2,
        "b-2",
        "work_order_tasks",
        &tsync,
        20,
        &wire(&pc1, "work_order_tasks", &tsync).await,
    )
    .await;
    materialize(&pc2).await;
    assert_eq!(
        conflict_codes(&pc2).await,
        vec![codes::TASK_AFTER_COMPLETION.to_string()]
    );
    assert_eq!(wo_status(&pc1, wo_id).await, "in_progress");
    assert_eq!(wo_status(&pc2, wo2).await, "completed");

    let resolve = |db: DatabaseConnection, action: &'static str| async move {
        let conflict = crate::sync::queries::list_sync_conflicts(&db, Default::default())
            .await
            .expect("conflicts")
            .into_iter()
            .find(|c| c.status == "new")
            .expect("open conflict");
        let user = admin_id(&db).await;
        crate::sync::queries::resolve_sync_conflict(
            &db,
            user,
            ResolveSyncConflictInput {
                conflict_id: conflict.id,
                expected_row_version: conflict.row_version,
                action: action.into(),
                resolution_note: Some("Task added on site must be done first".into()),
                lock_checked_on_site: false,
                other_lock_reports: Vec::new(),
            },
        )
        .await
        .unwrap_or_else(|e| panic!("{action}: {e:?}"));
    };
    // PC1 keeps its version (the WO in progress) and sends it again.
    resolve(pc1.clone(), "accept_local").await;
    inbox(
        &pc2,
        "b-3",
        "work_orders",
        &sync,
        30,
        &wire(&pc1, "work_orders", &sync).await,
    )
    .await;
    let third = materialize(&pc2).await;
    assert_eq!(third.conflicts, 0, "{:?}", conflict_codes(&pc2).await);
    assert_eq!(wo_status(&pc2, wo2).await, "in_progress");
    // PC2 takes PC1's task: it now passes.
    resolve(pc2.clone(), "accept_remote").await;

    for (db, wo) in [(&pc1, wo_id), (&pc2, wo2)] {
        assert_eq!(wo_status(db, wo).await, "in_progress");
        assert_eq!(
            text(
                db,
                "SELECT task_description FROM work_order_tasks WHERE entity_sync_id = ? AND is_completed = 0",
                vec![tsync.clone().into()],
            )
            .await
            .as_deref(),
            Some("Re-check the alignment")
        );
        let open = crate::sync::queries::list_sync_conflicts(db, Default::default())
            .await
            .expect("conflicts")
            .into_iter()
            .filter(|c| c.status == "new")
            .count();
        assert_eq!(open, 0, "no conflict left open");
    }
}

async fn scalar(db: &DatabaseConnection, wo_sync: &str) -> i64 {
    db.query_one(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        "SELECT id FROM work_orders WHERE entity_sync_id = ?",
        [wo_sync.into()],
    ))
    .await
    .expect("query")
    .expect("wo here")
    .try_get_by_index::<i64>(0)
    .expect("id")
}

// ── Review round 2 (B3, S1, S2, N1) ─────────────────────────────────────────────────────────────

fn verification_row(wo_sync: &str, by: &str) -> Payload {
    let Value::Object(p) = json!({
        "_sync_format": "row.v1",
        "work_order_sync_id": wo_sync,
        "verified_by_sync_id": by,
        "verified_at": now(),
        "result": "pass",
        "return_to_service_confirmed": 1,
    }) else {
        unreachable!()
    };
    p
}

/// B3: the task result arrives in one pass while the work order is still ready here; the
/// completion made on the same PC arrives in the next pass: the task waits, then comes with it.
#[tokio::test]
async fn a_task_result_received_before_its_completion_waits_for_it() {
    let db = setup().await;
    let (wo_id, sync) = wo_ready_to_complete(&db).await;
    let task = add_task(&db, wo_id, "Lock out and try", true).await;
    let tsync = task_sync(&db, task.id).await;
    let task_row = received_task_result(&db, &tsync, "ok").await;
    let wo_row = received_completed(&db, &sync).await;
    set_wo_status(&db, wo_id, "ready").await;

    inbox(&db, "b-page-1", "work_order_tasks", &tsync, 50, &task_row).await;
    let first = materialize(&db).await;
    assert_eq!(first.conflicts, 0, "{:?}", conflict_codes(&db).await);
    assert_eq!(
        inbox_status(&db, "work_order_tasks", &tsync).await.as_deref(),
        Some("deferred")
    );
    inbox(&db, "b-page-2", "work_orders", &sync, 50, &wo_row).await;
    let second = materialize(&db).await;
    assert_eq!(second.conflicts, 0, "{:?}", conflict_codes(&db).await);
    assert_eq!(wo_status(&db, wo_id).await, "completed");
    assert_eq!(
        inbox_status(&db, "work_order_tasks", &tsync).await.as_deref(),
        Some("applied")
    );
    assert!(crate::wo::tasks::open_mandatory_tasks(&db, wo_id)
        .await
        .expect("open")
        .is_empty());
}

/// B3: the verification arrives in one pass while the work order is in progress here; the close
/// (completed, verified and closed on another PC) in the next: the verification waits, then the
/// close is judged with it and applied.
#[tokio::test]
async fn a_verification_received_before_its_close_waits_for_it() {
    let db = setup().await;
    let (wo_id, sync) = wo_ready_to_complete(&db).await;
    let other = super::closeout_tests::tests::create_second_user(&db).await;
    let verification = verification_row(&sync, &user_sync_of(&db, other).await);
    let closed = status_sync(&db, "closed").await;
    let at = now();
    let wo_row = with(
        wire(&db, "work_orders", &sync).await,
        &[
            ("status_sync_id", json!(closed)),
            ("mechanically_completed_at", json!(at)),
            ("closed_at", json!(at)),
            ("updated_at", json!(at)),
        ],
    );
    inbox(
        &db,
        "b-page-1",
        "work_order_verifications",
        "ver-before-close",
        1,
        &verification,
    )
    .await;
    let first = materialize(&db).await;
    assert_eq!(first.conflicts, 0, "{:?}", conflict_codes(&db).await);
    assert_eq!(
        inbox_status(&db, "work_order_verifications", "ver-before-close")
            .await
            .as_deref(),
        Some("deferred")
    );
    inbox(&db, "b-page-2", "work_orders", &sync, 60, &wo_row).await;
    let second = materialize(&db).await;
    assert_eq!(second.conflicts, 0, "{:?}", conflict_codes(&db).await);
    assert_eq!(wo_status(&db, wo_id).await, "closed");
    assert_eq!(
        inbox_status(&db, "work_order_verifications", "ver-before-close")
            .await
            .as_deref(),
        Some("applied")
    );
}

/// S1: labour and tool use received while the work order is not executed here wait for its next
/// status change; closed here, labour is refused (R7).
#[tokio::test]
async fn labour_and_tool_use_received_outside_execution_wait() {
    let db = setup().await;
    let (wo_id, sync) = wo_ready_to_complete(&db).await;
    add_tool_to(&db, wo_id).await;
    exec(
        &db,
        "UPDATE work_order_interveners SET entity_sync_id = 'labour-s1-' || id WHERE entity_sync_id IS NULL",
        vec![],
    )
    .await;
    exec(
        &db,
        "UPDATE work_order_tools SET entity_sync_id = 'tool-s1-' || id, usage_status = 'planned' \
         WHERE entity_sync_id IS NULL",
        vec![],
    )
    .await;
    let labour_sync = text(
        &db,
        "SELECT entity_sync_id FROM work_order_interveners WHERE work_order_id = ?",
        vec![wo_id.into()],
    )
    .await
    .expect("labour");
    let tool_sync = text(
        &db,
        "SELECT entity_sync_id FROM work_order_tools WHERE work_order_id = ?",
        vec![wo_id.into()],
    )
    .await
    .expect("tool");
    // The changes made on the other PC name who made them (migration 309).
    let author = user_sync_of(&db, admin_id(&db).await).await;
    let labour = with(
        wire(&db, "work_order_interveners", &labour_sync).await,
        &[("hours_worked", json!(3.5)), ("changed_by_sync_id", json!(author))],
    );
    let tool = with(
        wire(&db, "work_order_tools", &tool_sync).await,
        &[("usage_status", json!("used")), ("changed_by_sync_id", json!(author))],
    );
    for status in ["ready", "completed"] {
        set_wo_status(&db, wo_id, status).await;
        let outcome = apply(&db, "work_order_interveners", &labour_sync, &labour).await;
        assert!(
            matches!(outcome, ApplyOutcome::Deferred { .. }),
            "{status} labour: {outcome:?}"
        );
        let outcome = apply(&db, "work_order_tools", &tool_sync, &tool).await;
        assert!(
            matches!(outcome, ApplyOutcome::Deferred { .. }),
            "{status} tool: {outcome:?}"
        );
    }
    set_wo_status(&db, wo_id, "closed").await;
    let outcome = apply(&db, "work_order_interveners", &labour_sync, &labour).await;
    assert_eq!(code(&outcome), Some(codes::LABOUR_AFTER_CLOSE), "{outcome:?}");

    // Ready here, the labour waits; the start received next brings it.
    set_wo_status(&db, wo_id, "ready").await;
    inbox(&db, "b-s1-1", "work_order_interveners", &labour_sync, 50, &labour).await;
    let first = materialize(&db).await;
    assert_eq!(first.conflicts, 0, "{:?}", conflict_codes(&db).await);
    assert_eq!(
        inbox_status(&db, "work_order_interveners", &labour_sync)
            .await
            .as_deref(),
        Some("deferred")
    );
    let in_progress = status_sync(&db, "in_progress").await;
    let started = with(
        wire(&db, "work_orders", &sync).await,
        &[("status_sync_id", json!(in_progress)), ("updated_at", json!(now()))],
    );
    inbox(&db, "b-s1-2", "work_orders", &sync, 50, &started).await;
    let second = materialize(&db).await;
    assert_eq!(second.conflicts, 0, "{:?}", conflict_codes(&db).await);
    assert_eq!(
        inbox_status(&db, "work_order_interveners", &labour_sync)
            .await
            .as_deref(),
        Some("applied")
    );
}

/// S2: completed here; reopened elsewhere, the task reopened and recorded again, completed again:
/// received with the same status, it is judged as coming back from execution — applied with its
/// re-recorded task, or refused by the completion checks when that task is left open.
#[tokio::test]
async fn a_completion_made_again_elsewhere_is_judged_with_its_re_recorded_children() {
    for (result, refused) in [("ok", false), ("cancelled", true)] {
        let db = setup().await;
        let (wo_id, sync) = wo_ready_to_complete(&db).await;
        let actor = admin_id(&db).await;
        let task = add_task(&db, wo_id, "Measure the vibration", true).await;
        tasks_ok(&db, task.id).await;
        let rv = crate::wo::queries::get_work_order(&db, wo_id)
            .await
            .expect("wo")
            .expect("wo")
            .row_version;
        crate::wo::execution::complete_wo_mechanically(
            &db,
            crate::wo::execution::WoMechCompleteInput {
                wo_id,
                actor_id: actor,
                expected_row_version: rv,
                actual_end: None,
                actual_duration_hours: None,
                conclusion: None,
            },
        )
        .await
        .expect("completed here");
        let tsync = task_sync(&db, task.id).await;
        let task_row = with(
            wire(&db, "work_order_tasks", &tsync).await,
            &[
                ("result_code", json!(result)),
                ("completed_at", json!("2099-01-01T00:00:00Z")),
            ],
        );
        let again = with(
            wire(&db, "work_orders", &sync).await,
            &[
                ("mechanically_completed_at", json!("2026-01-02T03:04:05Z")),
                ("updated_at", json!(now())),
            ],
        );
        let task_row = with(task_row, &[("completed_at", json!(now()))]);
        inbox(&db, "b-again", "work_order_tasks", &tsync, 70, &task_row).await;
        inbox(&db, "b-again", "work_orders", &sync, 70, &again).await;
        materialize(&db).await;
        let found = conflict_codes(&db).await;
        if refused {
            assert!(found.iter().any(|c| c == codes::COMPLETION_GATE), "{result}: {found:?}");
        } else {
            assert!(found.is_empty(), "{result}: {found:?}");
            assert_eq!(
                inbox_status(&db, "work_order_tasks", &tsync).await.as_deref(),
                Some("applied")
            );
        }
        assert_eq!(wo_status(&db, wo_id).await, "completed");
    }
}

/// N1: in the group of a snapshot work order new here, a verification received as a change (not
/// with the snapshot) is judged: by the labour person of a WO without responsible, refused.
#[tokio::test]
async fn a_change_applied_with_snapshot_history_is_judged() {
    let source = setup().await;
    let (wo_id, rv) = create_wo_in_progress(&source).await;
    advance_to_completed_verified(&source, wo_id, rv).await;
    let actor = admin_id(&source).await;
    exec(
        &source,
        "UPDATE work_orders SET primary_responsible_id = NULL WHERE id = ?",
        vec![wo_id.into()],
    )
    .await;
    let sync = wo_sync(&source, wo_id).await;
    let rows: Vec<(String, String, Payload)> = rows_of(&source, wo_id, CHILD_TABLES)
        .await
        .into_iter()
        .filter(|(table, _, _)| table != "work_order_verifications")
        .collect();
    let wo_row = wire(&source, "work_orders", &sync).await;
    let target = target_pc().await;
    for (table, sid, p) in &rows {
        inbox(&target, "snapshot-all-n1", table, sid, 5, p).await;
    }
    let by_labour_person = verification_row(&sync, &user_sync_of(&source, actor).await);
    inbox(
        &target,
        "b-delta-n1",
        "work_order_verifications",
        "ver-n1",
        1,
        &by_labour_person,
    )
    .await;
    inbox(&target, "snapshot-all-n1", "work_orders", &sync, 5, &wo_row).await;
    materialize(&target).await;
    let found = conflict_codes(&target).await;
    assert!(found.iter().any(|c| c == "SYNC_GROUP_REFUSED"), "{found:?}");
}

// ── Review round 3 (SF1, SF2) ───────────────────────────────────────────────────────────────────

fn hours_from_now(h: i64) -> String {
    (chrono::Utc::now() + chrono::Duration::hours(h))
        .format("%Y-%m-%dT%H:%M:%SZ")
        .to_string()
}

async fn rejection_message(db: &DatabaseConnection, entity_type: &str, sync_id: &str) -> Option<String> {
    text(
        db,
        "SELECT rejection_message FROM sync_inbox WHERE entity_type = ? AND entity_sync_id = ? ORDER BY id DESC LIMIT 1",
        vec![entity_type.into(), sync_id.into()],
    )
    .await
}

/// A WO completed here with one mandatory task recorded OK.
async fn completed_here_with_task(db: &DatabaseConnection) -> (i64, String, String) {
    let (wo_id, sync) = wo_ready_to_complete(db).await;
    let actor = admin_id(db).await;
    let task = add_task(db, wo_id, "Measure the vibration", true).await;
    tasks_ok(db, task.id).await;
    let rv = crate::wo::queries::get_work_order(db, wo_id)
        .await
        .expect("wo")
        .expect("wo")
        .row_version;
    crate::wo::execution::complete_wo_mechanically(
        db,
        crate::wo::execution::WoMechCompleteInput {
            wo_id,
            actor_id: actor,
            expected_row_version: rv,
            actual_end: None,
            actual_duration_hours: None,
            conclusion: None,
        },
    )
    .await
    .expect("completed here");
    let tsync = task_sync(db, task.id).await;
    (wo_id, sync, tsync)
}

/// SF1: reopened elsewhere, the task recorded again, completed again; the task arrives in one pass,
/// the work order in the next. The task waits (recorded after this PC's completion), then comes
/// with the return from execution and is judged with it (R3 refuses a task left open).
#[tokio::test]
async fn a_reopening_split_across_passes_is_judged_with_its_return() {
    for (result, refused) in [("ok", false), ("cancelled", true)] {
        let db = setup().await;
        let (wo_id, sync, tsync) = completed_here_with_task(&db).await;
        let task_row = with(
            wire(&db, "work_order_tasks", &tsync).await,
            &[
                ("result_code", json!(result)),
                ("completed_at", json!(hours_from_now(1))),
            ],
        );
        // The reopening's transition arrives first (captured before the re-made records).
        receive_reopen(&db, wo_id, "completed", "b-reopen-1").await;
        inbox(&db, "b-reopen-1", "work_order_tasks", &tsync, 70, &task_row).await;
        let first = materialize(&db).await;
        assert_eq!(first.conflicts, 0, "{result}: {:?}", conflict_codes(&db).await);
        assert_eq!(
            inbox_status(&db, "work_order_tasks", &tsync).await.as_deref(),
            Some("deferred")
        );
        assert!(
            rejection_message(&db, "work_order_tasks", &tsync)
                .await
                .is_some_and(|m| m.contains("recorded after this PC's completion or close")),
            "the reason is shown"
        );

        let again = with(
            wire(&db, "work_orders", &sync).await,
            &[
                ("mechanically_completed_at", json!(hours_from_now(2))),
                ("updated_at", json!(now())),
            ],
        );
        inbox(&db, "b-reopen-2", "work_orders", &sync, 70, &again).await;
        materialize(&db).await;
        let found = conflict_codes(&db).await;
        if refused {
            assert!(found.iter().any(|c| c == codes::COMPLETION_GATE), "{result}: {found:?}");
        } else {
            assert!(found.is_empty(), "{result}: {found:?}");
            assert_eq!(
                inbox_status(&db, "work_order_tasks", &tsync).await.as_deref(),
                Some("applied")
            );
        }
        assert_eq!(wo_status(&db, wo_id).await, "completed");
    }
}

/// SF1: the reopen counter alone (same stamps) marks the return from execution.
#[tokio::test]
async fn a_higher_reopen_count_marks_a_return_from_execution() {
    let db = setup().await;
    let (wo_id, sync, tsync) = completed_here_with_task(&db).await;
    receive_reopen(&db, wo_id, "completed", "b-count-0").await;
    let task_row = with(
        wire(&db, "work_order_tasks", &tsync).await,
        &[("completed_at", json!(hours_from_now(1)))],
    );
    let reopen_count = wire(&db, "work_orders", &sync)
        .await
        .get("reopen_count")
        .and_then(Value::as_i64)
        .unwrap_or(0);
    let again = with(
        wire(&db, "work_orders", &sync).await,
        &[("reopen_count", json!(reopen_count + 1)), ("updated_at", json!(now()))],
    );
    inbox(&db, "b-count-1", "work_order_tasks", &tsync, 70, &task_row).await;
    materialize(&db).await;
    assert_eq!(
        inbox_status(&db, "work_order_tasks", &tsync).await.as_deref(),
        Some("deferred")
    );
    inbox(&db, "b-count-2", "work_orders", &sync, 70, &again).await;
    let second = materialize(&db).await;
    assert_eq!(second.conflicts, 0, "{:?}", conflict_codes(&db).await);
    assert_eq!(
        inbox_status(&db, "work_order_tasks", &tsync).await.as_deref(),
        Some("applied")
    );
}

/// SF1: a WO closed here, reopened and closed again elsewhere; its new verification arrives in one
/// pass, the close in the next: the verification waits, then the close is judged with it.
#[tokio::test]
async fn a_reclose_split_across_passes_is_judged_with_its_return() {
    use crate::wo::closeout::{self, WoCloseInput};
    let db = setup().await;
    let actor = admin_id(&db).await;
    let (wo_id, rv) = create_wo_in_progress(&db).await;
    let rv = advance_to_completed_verified(&db, wo_id, rv).await;
    closeout::close_wo(
        &db,
        WoCloseInput {
            wo_id,
            actor_id: actor,
            expected_row_version: rv,
            ..Default::default()
        },
    )
    .await
    .expect("closed here");
    let sync = wo_sync(&db, wo_id).await;
    let verifier = super::closeout_tests::tests::create_second_user(&db).await;
    let verification = with(
        verification_row(&sync, &user_sync_of(&db, verifier).await),
        &[("verified_at", json!(hours_from_now(1)))],
    );
    receive_reopen(&db, wo_id, "closed", "b-reclose-0").await;
    inbox(
        &db,
        "b-reclose-1",
        "work_order_verifications",
        "ver-reclose",
        1,
        &verification,
    )
    .await;
    let first = materialize(&db).await;
    assert_eq!(first.conflicts, 0, "{:?}", conflict_codes(&db).await);
    assert_eq!(
        inbox_status(&db, "work_order_verifications", "ver-reclose")
            .await
            .as_deref(),
        Some("deferred")
    );
    let again = with(
        wire(&db, "work_orders", &sync).await,
        &[("closed_at", json!(hours_from_now(2))), ("updated_at", json!(now()))],
    );
    inbox(&db, "b-reclose-2", "work_orders", &sync, 80, &again).await;
    let second = materialize(&db).await;
    assert_eq!(second.conflicts, 0, "{:?}", conflict_codes(&db).await);
    assert_eq!(wo_status(&db, wo_id).await, "closed");
    assert_eq!(
        inbox_status(&db, "work_order_verifications", "ver-reclose")
            .await
            .as_deref(),
        Some("applied")
    );
}

/// A reopening of the WO made on another PC, received here (its `reopen` transition, applied in a
/// pass of its own, dated after this PC's completion or close).
async fn receive_reopen(db: &DatabaseConnection, wo_id: i64, from: &str, batch: &str) {
    receive_reopen_at(db, wo_id, from, batch, &hours_from_now(0)).await;
}

async fn receive_reopen_at(db: &DatabaseConnection, wo_id: i64, from: &str, batch: &str, acted_at: &str) {
    exec(
        db,
        "UPDATE wo_state_transition_log SET entity_sync_id = 'transition-' || id WHERE entity_sync_id IS NULL",
        vec![],
    )
    .await;
    let any = text(
        db,
        "SELECT entity_sync_id FROM wo_state_transition_log WHERE wo_id = ? ORDER BY id LIMIT 1",
        vec![wo_id.into()],
    )
    .await
    .expect("a transition of the WO");
    let sid = format!("reopen-{batch}");
    let reopen = with(
        wire(db, "wo_state_transition_log", &any).await,
        &[
            ("action", json!("reopen")),
            ("from_status", json!(from)),
            ("to_status", json!("in_progress")),
            ("acted_at", json!(acted_at)),
        ],
    );
    inbox(db, batch, "wo_state_transition_log", &sid, 1, &reopen).await;
    let result = materialize(db).await;
    assert_eq!(result.conflicts, 0, "{:?}", conflict_codes(db).await);
    assert_eq!(
        inbox_status(db, "wo_state_transition_log", &sid).await.as_deref(),
        Some("applied")
    );
}

/// Final B2: a later time alone is no evidence of a reopening. With none received, a task changed
/// after this PC's completion is refused as before (R5); once a reopening made elsewhere has been
/// received, the same row waits for the work order's return, its reason naming both.
#[tokio::test]
async fn a_change_after_completion_waits_only_for_a_received_reopening() {
    let db = setup().await;
    let (wo_id, _, tsync) = completed_here_with_task(&db).await;
    let task_row = with(
        wire(&db, "work_order_tasks", &tsync).await,
        &[("result_code", json!("na")), ("completed_at", json!(hours_from_now(1)))],
    );
    let outcome = apply(&db, "work_order_tasks", &tsync, &task_row).await;
    assert_eq!(
        code(&outcome),
        Some(codes::TASK_AFTER_COMPLETION),
        "no reopening: {outcome:?}"
    );

    receive_reopen(&db, wo_id, "completed", "b-b2-1").await;
    let outcome = apply(&db, "work_order_tasks", &tsync, &task_row).await;
    match outcome {
        ApplyOutcome::Deferred { message, .. } => {
            assert!(message.contains("during a reopening"), "{message}");
            assert!(message.contains("work order"), "{message}");
        }
        other => panic!("waits for the return: {other:?}"),
    }
    // Recorded before this PC's completion: refused even after a reopening.
    let earlier = with(task_row, &[("completed_at", json!("2020-01-01T00:00:00Z"))]);
    let outcome = apply(&db, "work_order_tasks", &tsync, &earlier).await;
    assert_eq!(code(&outcome), Some(codes::TASK_AFTER_COMPLETION), "{outcome:?}");
}

/// Final B1: a verification and failure coding recorded on another PC an hour after this PC's
/// completion are applied as before (the completed status accepts them), and the close that follows
/// is judged with them: 0 conflicts.
#[tokio::test]
async fn a_verification_and_failure_coding_after_completion_are_applied_then_closed() {
    let db = setup().await;
    let (wo_id, sync, _) = completed_here_with_task(&db).await;
    let verifier = super::closeout_tests::tests::create_second_user(&db).await;
    let verification = with(
        verification_row(&sync, &user_sync_of(&db, verifier).await),
        &[("verified_at", json!(hours_from_now(1)))],
    );
    exec(
        &db,
        "UPDATE work_order_failure_details SET entity_sync_id = 'fd-b1-' || id WHERE entity_sync_id IS NULL",
        vec![],
    )
    .await;
    let fd_sync = text(
        &db,
        "SELECT entity_sync_id FROM work_order_failure_details WHERE work_order_id = ?",
        vec![wo_id.into()],
    )
    .await
    .expect("failure detail");
    // The coding changed on the other PC names who changed it (migration 309).
    let coder = user_sync_of(&db, admin_id(&db).await).await;
    let fd = with(
        wire(&db, "work_order_failure_details", &fd_sync).await,
        &[
            (
                "notes",
                json!("Bearing cage broken; cause not determined on site, lab analysis pending"),
            ),
            ("changed_by_sync_id", json!(coder)),
        ],
    );
    inbox(&db, "b-b1-1", "work_order_verifications", "ver-b1", 1, &verification).await;
    inbox(&db, "b-b1-1", "work_order_failure_details", &fd_sync, 70, &fd).await;
    let first = materialize(&db).await;
    assert_eq!(first.conflicts, 0, "{:?}", conflict_codes(&db).await);
    assert_eq!(
        inbox_status(&db, "work_order_verifications", "ver-b1").await.as_deref(),
        Some("applied")
    );
    assert_eq!(
        inbox_status(&db, "work_order_failure_details", &fd_sync)
            .await
            .as_deref(),
        Some("applied")
    );

    let closed = status_sync(&db, "closed").await;
    let close = with(
        wire(&db, "work_orders", &sync).await,
        &[
            ("status_sync_id", json!(closed)),
            ("closed_at", json!(hours_from_now(2))),
            ("updated_at", json!(now())),
        ],
    );
    inbox(&db, "b-b1-2", "work_orders", &sync, 70, &close).await;
    let second = materialize(&db).await;
    assert_eq!(second.conflicts, 0, "{:?}", conflict_codes(&db).await);
    assert_eq!(wo_status(&db, wo_id).await, "closed");
}

/// SF2: a WO cancelled on another PC with labour still open: the labour closure is written before
/// the cancel, so it arrives first; in two passes, nothing is refused and the labour is closed here.
#[tokio::test]
async fn labour_closed_by_a_cancel_arrives_before_it() {
    let source = setup().await;
    let actor = admin_id(&source).await;
    let (wo_id, rv) = create_wo_in_progress(&source).await;
    crate::wo::labor::add_labor_entry(
        &source,
        crate::wo::labor::AddLaborInput {
            wo_id,
            intervener_id: actor,
            skill_id: None,
            started_at: Some("2026-04-10T08:00:00Z".into()),
            ended_at: None,
            hours_worked: None,
            hourly_rate: None,
            notes: None,
        },
    )
    .await
    .expect("open labour");
    let sync = wo_sync(&source, wo_id).await;
    let target = target_pc().await;
    let rows = rows_of(&source, wo_id, CHILD_TABLES).await;
    let first = receive(
        &target,
        "b-cancel-0",
        (&sync, &wire(&source, "work_orders", &sync).await),
        &rows,
        5,
    )
    .await;
    assert_eq!(first.conflicts, 0, "{:?}", conflict_codes(&target).await);

    // The source PC captures its changes as the app does: the labour closure is captured before
    // the work order's cancel, so the delta delivers it first.
    crate::sync::capture::install_capture(&source).await.expect("capture");
    exec(&source, "DELETE FROM sync_capture_journal", vec![]).await;
    crate::wo::queries::cancel_work_order(
        &source,
        crate::wo::domain::WoCancelInput {
            id: wo_id,
            expected_row_version: rv,
            actor_id: actor,
            cancel_reason: "Equipment replaced instead".into(),
        },
    )
    .await
    .expect("cancelled on the other PC");
    let captured: Vec<String> = source
        .query_all(Statement::from_string(
            DbBackend::Sqlite,
            "SELECT entity_type FROM sync_capture_journal ORDER BY id".to_string(),
        ))
        .await
        .expect("journal")
        .iter()
        .filter_map(|r| r.try_get_by_index::<String>(0).ok())
        .collect();
    let at = |t: &str| captured.iter().position(|e| e == t);
    assert!(
        matches!((at("work_order_interveners"), at("work_orders")), (Some(l), Some(w)) if l < w),
        "labour captured before the cancel: {captured:?}"
    );
    let labour_sync = text(
        &source,
        "SELECT entity_sync_id FROM work_order_interveners WHERE work_order_id = ?",
        vec![wo_id.into()],
    )
    .await
    .expect("labour sync id");
    // Pass 1: the labour closure (written first); pass 2: the cancel.
    inbox(
        &target,
        "b-cancel-1",
        "work_order_interveners",
        &labour_sync,
        10,
        &wire(&source, "work_order_interveners", &labour_sync).await,
    )
    .await;
    let pass1 = materialize(&target).await;
    assert_eq!(pass1.conflicts, 0, "{:?}", conflict_codes(&target).await);
    inbox(
        &target,
        "b-cancel-2",
        "work_orders",
        &sync,
        10,
        &wire(&source, "work_orders", &sync).await,
    )
    .await;
    let pass2 = materialize(&target).await;
    assert_eq!(pass2.conflicts, 0, "{:?}", conflict_codes(&target).await);
    assert_eq!(status_by_sync(&target, &sync).await.as_deref(), Some("cancelled"));
    assert!(
        text(
            &target,
            "SELECT ended_at FROM work_order_interveners WHERE entity_sync_id = ?",
            vec![labour_sync.into()],
        )
        .await
        .is_some(),
        "labour closed here too"
    );
}

/// Final-2 SF1: only a reopening of this PC's current completion counts. Two reopenings received
/// (this PC's count stays 1 behind), then this PC completes the work order again itself: those
/// reopenings are of the earlier completion, so a task recorded later is refused (R5), not kept
/// waiting for a return that will never come.
#[tokio::test]
async fn a_local_re_completion_resets_the_reopening_signal() {
    let db = setup().await;
    let (wo_id, _, tsync) = completed_here_with_task(&db).await;
    let actor = admin_id(&db).await;
    exec(
        &db,
        "UPDATE work_orders SET mechanically_completed_at = '2026-01-01T00:00:00Z' WHERE id = ?",
        vec![wo_id.into()],
    )
    .await;
    receive_reopen_at(&db, wo_id, "completed", "b-f2-1", "2026-02-01T00:00:00Z").await;
    receive_reopen_at(&db, wo_id, "completed", "b-f2-2", "2026-02-02T00:00:00Z").await;
    exec(
        &db,
        "UPDATE work_orders SET reopen_count = 1 WHERE id = ?",
        vec![wo_id.into()],
    )
    .await;
    let task_row = with(
        wire(&db, "work_order_tasks", &tsync).await,
        &[("result_code", json!("na")), ("completed_at", json!(hours_from_now(1)))],
    );
    let outcome = apply(&db, "work_order_tasks", &tsync, &task_row).await;
    assert!(
        matches!(outcome, ApplyOutcome::Deferred { .. }),
        "signal on: {outcome:?}"
    );
    // This PC takes the work order back into execution and completes it again.
    set_wo_status(&db, wo_id, "in_progress").await;
    let rv = crate::wo::queries::get_work_order(&db, wo_id)
        .await
        .expect("wo")
        .expect("wo")
        .row_version;
    crate::wo::execution::complete_wo_mechanically(
        &db,
        crate::wo::execution::WoMechCompleteInput {
            wo_id,
            actor_id: actor,
            expected_row_version: rv,
            actual_end: None,
            actual_duration_hours: None,
            conclusion: None,
        },
    )
    .await
    .expect("completed again here");
    let task_row = with(
        wire(&db, "work_order_tasks", &tsync).await,
        &[("result_code", json!("na")), ("completed_at", json!(hours_from_now(1)))],
    );
    let outcome = apply(&db, "work_order_tasks", &tsync, &task_row).await;
    assert_eq!(code(&outcome), Some(codes::TASK_AFTER_COMPLETION), "{outcome:?}");
}

/// Final-2 note: failure coding has no time of its own, so even after a received reopening it is
/// refused on a work order closed here (R7).
#[tokio::test]
async fn failure_coding_is_refused_after_a_received_reopening() {
    use crate::wo::closeout::{self, WoCloseInput};
    let db = setup().await;
    let actor = admin_id(&db).await;
    let (wo_id, rv) = create_wo_in_progress(&db).await;
    let rv = advance_to_completed_verified(&db, wo_id, rv).await;
    closeout::close_wo(
        &db,
        WoCloseInput {
            wo_id,
            actor_id: actor,
            expected_row_version: rv,
            ..Default::default()
        },
    )
    .await
    .expect("closed here");
    receive_reopen(&db, wo_id, "closed", "b-f2-fd").await;
    exec(
        &db,
        "UPDATE work_order_failure_details SET entity_sync_id = 'fd-f2-' || id WHERE entity_sync_id IS NULL",
        vec![],
    )
    .await;
    let fd_sync = text(
        &db,
        "SELECT entity_sync_id FROM work_order_failure_details WHERE work_order_id = ?",
        vec![wo_id.into()],
    )
    .await
    .expect("failure detail");
    let fd = with(
        wire(&db, "work_order_failure_details", &fd_sync).await,
        &[("notes", json!("Recoded during the reopening on another PC"))],
    );
    let outcome = apply(&db, "work_order_failure_details", &fd_sync, &fd).await;
    assert_eq!(code(&outcome), Some(codes::FAILURE_DETAIL_AFTER_CLOSE), "{outcome:?}");
}

// ── Duplicate failure coding (migration 307, `wo::failure_coding_duplicates`) ──────────────────

/// Records this PC's own failure coding of work order `wo_id` through the close-out save, then
/// gives the row the sync identity `sync_id` (capture, which would give it one, is not installed in
/// these test databases).
async fn code_here(db: &DatabaseConnection, wo_id: i64, sync_id: &str, notes: &str) {
    let rv = crate::wo::closeout::wo_row_version(db, wo_id).await.expect("rv");
    crate::wo::closeout::save_failure_detail(
        db,
        crate::wo::closeout::SaveFailureDetailInput {
            wo_id,
            expected_row_version: rv,
            symptom_id: None,
            failure_mode_id: None,
            failure_cause_id: None,
            failure_effect_id: None,
            is_temporary_repair: false,
            is_permanent_repair: true,
            cause_not_determined: false,
            notes: Some(notes.into()),
        },
    )
    .await
    .expect("coding saved here");
    exec(
        db,
        "UPDATE work_order_failure_details SET entity_sync_id = ? WHERE work_order_id = ? AND entity_sync_id IS NULL",
        vec![sync_id.into(), wo_id.into()],
    )
    .await;
}

/// The work order's coding rows as (sync id, duplicate mark), in sync-id order.
async fn coding_marks(db: &DatabaseConnection, wo_id: i64) -> Vec<(String, i64)> {
    db.query_all(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        "SELECT entity_sync_id, is_duplicate FROM work_order_failure_details WHERE work_order_id = ? \
         ORDER BY entity_sync_id",
        [wo_id.into()],
    ))
    .await
    .expect("rows")
    .iter()
    .map(|r| {
        (
            r.try_get_by_index(0).expect("sync"),
            r.try_get_by_index(1).expect("mark"),
        )
    })
    .collect()
}

/// The duplicate-coding review items: (sync id, record, status, domain, severity).
async fn duplicate_findings(db: &DatabaseConnection) -> Vec<(String, i64, String, String, String)> {
    db.query_all(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        "SELECT entity_sync_id, record_id, status, domain, severity FROM data_integrity_findings \
         WHERE finding_code = ? AND record_class = 'work_orders' ORDER BY id",
        [crate::wo::failure_coding_duplicates::FINDING_CODE.into()],
    ))
    .await
    .expect("findings")
    .iter()
    .map(|r| {
        (
            r.try_get_by_index(0).expect("sync"),
            r.try_get_by_index(1).expect("record"),
            r.try_get_by_index(2).expect("status"),
            r.try_get_by_index(3).expect("domain"),
            r.try_get_by_index(4).expect("severity"),
        )
    })
    .collect()
}

/// A work order coded on two PCs before they synced: each PC receives the other's coding row. Both
/// PCs keep both rows, mark the same one duplicate (the larger sync id: on one PC the received row,
/// on the other its own row), raise the same single review item and read the same active row; the
/// rows themselves are not rewritten. A received delete of the active row makes the other active.
#[tokio::test]
async fn failure_coding_made_on_two_pcs_marks_the_same_duplicate_on_both() {
    let pc1 = setup().await;
    let (wo1, _) = create_wo_in_progress(&pc1).await;
    let sync = wo_sync(&pc1, wo1).await;
    let pc2 = target_pc().await;
    let rows = rows_of(&pc1, wo1, CHILD_TABLES).await;
    assert!(
        rows.iter().all(|(table, _, _)| table != "work_order_failure_details"),
        "not coded yet"
    );
    let wo_row = wire(&pc1, "work_orders", &sync).await;
    let first = receive(&pc2, "b-1", (&sync, &wo_row), &rows, 10).await;
    assert_eq!(first.conflicts, 0, "{:?}", conflict_codes(&pc2).await);
    let wo2 = scalar(&pc2, &sync).await;

    // Each PC codes the work order before they sync again.
    code_here(&pc1, wo1, "fd-dup-b", "Coded on PC1").await;
    code_here(&pc2, wo2, "fd-dup-a", "Coded on PC2").await;
    let sent_by_1 = wire(&pc1, "work_order_failure_details", "fd-dup-b").await;
    let sent_by_2 = wire(&pc2, "work_order_failure_details", "fd-dup-a").await;

    // Both PCs capture their changes from now on, as the app does: what follows must send nothing
    // (the marks and the review item are derived on each PC).
    for db in [&pc1, &pc2] {
        crate::sync::capture::install_capture(db).await.expect("capture");
        exec(db, "DELETE FROM sync_capture_journal", vec![]).await;
    }

    // The exchange: no conflict, no index violation.
    let on_2 = apply(&pc2, "work_order_failure_details", "fd-dup-b", &sent_by_1).await;
    assert!(matches!(on_2, ApplyOutcome::Applied), "{on_2:?}");
    let on_1 = apply(&pc1, "work_order_failure_details", "fd-dup-a", &sent_by_2).await;
    assert!(matches!(on_1, ApplyOutcome::Applied), "{on_1:?}");

    let expected = vec![("fd-dup-a".to_string(), 0), ("fd-dup-b".to_string(), 1)];
    assert_eq!(
        coding_marks(&pc1, wo1).await,
        expected,
        "PC1: its own row is the duplicate"
    );
    assert_eq!(
        coding_marks(&pc2, wo2).await,
        expected,
        "PC2: the received row is the duplicate"
    );

    // Same rows on both PCs: nothing rewritten, nothing merged.
    for sid in ["fd-dup-a", "fd-dup-b"] {
        assert_eq!(
            wire(&pc1, "work_order_failure_details", sid).await,
            wire(&pc2, "work_order_failure_details", sid).await,
            "{sid}"
        );
    }
    // Every reader uses the active row on both PCs.
    for (db, wo) in [(&pc1, wo1), (&pc2, wo2)] {
        let details = crate::wo::closeout::get_failure_details(db, wo).await.expect("details");
        assert_eq!(details.len(), 1, "only the active row is read (both are kept, above)");
        assert_eq!(details[0].notes.as_deref(), Some("Coded on PC2"));
    }

    // One review item per work order, the same identity on both PCs, raised here (not sent).
    let f1 = duplicate_findings(&pc1).await;
    let f2 = duplicate_findings(&pc2).await;
    assert_eq!(f1.len(), 1, "{f1:?}");
    assert_eq!(f2.len(), 1, "{f2:?}");
    assert_eq!(f1[0].0, f2[0].0, "same finding identity on both PCs");
    assert_eq!(f1[0].1, wo1);
    assert_eq!(f2[0].1, wo2);
    assert_eq!(
        (f1[0].2.as_str(), f1[0].3.as_str(), f1[0].4.as_str()),
        ("open", "failure_coding", "warning")
    );
    let expected_id = crate::data_integrity::detectors::finding_sync_id(
        &pc1,
        crate::wo::failure_coding_duplicates::FINDING_CODE,
        "work_orders",
        wo1,
        None,
    )
    .await
    .expect("finding id");
    assert_eq!(f1[0].0, expected_id);
    let details = text(
        &pc1,
        "SELECT details_json FROM data_integrity_findings WHERE entity_sync_id = ?",
        vec![expected_id.clone().into()],
    )
    .await
    .expect("details");
    let details: Value = serde_json::from_str(&details).expect("json");
    assert_eq!(details["active_sync_id"], json!("fd-dup-a"));
    assert_eq!(details["duplicate_sync_ids"], json!(["fd-dup-b"]));
    assert!(details["wo_code"].is_string(), "{details}");

    // The same row received again changes nothing and raises nothing more.
    let replay = apply(&pc2, "work_order_failure_details", "fd-dup-b", &sent_by_1).await;
    assert!(
        matches!(replay, ApplyOutcome::Applied | ApplyOutcome::Unchanged),
        "{replay:?}"
    );
    assert_eq!(coding_marks(&pc2, wo2).await, expected);
    assert_eq!(duplicate_findings(&pc2).await.len(), 1);

    // The detector run raises the same item again, still one.
    crate::data_integrity::detectors::run_data_integrity_detectors(&pc1)
        .await
        .expect("detectors");
    let after_run = duplicate_findings(&pc1).await;
    assert_eq!(after_run.len(), 1, "{after_run:?}");
    assert_eq!(after_run[0].0, expected_id);

    // Nothing of the above is sent from either PC: not the marks, not the review item.
    for db in [&pc1, &pc2] {
        let journaled = crate::sync::test_support::scalar_i64(
            db,
            "SELECT COUNT(*) FROM sync_capture_journal \
             WHERE entity_type IN ('work_order_failure_details', 'data_integrity_findings')",
            vec![],
        )
        .await;
        assert_eq!(journaled, 0, "derived marks and findings are not captured");
    }

    // A local save edits the active row only: no second active row.
    code_here(&pc1, wo1, "unused", "Edited on PC1").await;
    assert_eq!(coding_marks(&pc1, wo1).await, expected);
    assert_eq!(
        text(
            &pc1,
            "SELECT notes FROM work_order_failure_details WHERE entity_sync_id = 'fd-dup-b'",
            vec![]
        )
        .await
        .as_deref(),
        Some("Coded on PC1"),
        "the duplicate is not rewritten"
    );

    // The active row deleted by sync: the other row becomes active.
    let deleted = delete(&pc2, "work_order_failure_details", "fd-dup-a").await;
    assert!(matches!(deleted, ApplyOutcome::Applied), "{deleted:?}");
    assert_eq!(coding_marks(&pc2, wo2).await, vec![("fd-dup-b".to_string(), 0)]);
}

// ── After a reopening, only a verification made after it counts ─────────────────────────────────

async fn row_version_of(db: &DatabaseConnection, wo_id: i64) -> i64 {
    crate::wo::queries::get_work_order(db, wo_id)
        .await
        .expect("read")
        .expect("wo")
        .row_version
}

async fn reopen_and_complete_again(db: &DatabaseConnection, wo_id: i64) {
    let actor = admin_id(db).await;
    crate::wo::closeout::reopen_wo(
        db,
        crate::wo::closeout::WoReopenInput {
            wo_id,
            actor_id: actor,
            expected_row_version: row_version_of(db, wo_id).await,
            reason: "Leak came back".into(),
            target_status: None,
            estimated_remaining_hours: None,
            paper_permit_confirmed: false,
        },
    )
    .await
    .expect("reopen");
    crate::wo::execution::complete_wo_mechanically(
        db,
        crate::wo::execution::WoMechCompleteInput {
            wo_id,
            actor_id: actor,
            expected_row_version: row_version_of(db, wo_id).await,
            actual_end: None,
            actual_duration_hours: None,
            conclusion: None,
        },
    )
    .await
    .expect("completed again");
}

async fn verify_here(db: &DatabaseConnection, wo_id: i64) {
    let verifier = super::closeout_tests::tests::create_second_user(db).await;
    crate::wo::closeout::save_verification(
        db,
        crate::wo::closeout::SaveVerificationInput {
            wo_id,
            verified_by_id: verifier,
            result: "pass".into(),
            return_to_service_confirmed: true,
            recurrence_risk_level: None,
            notes: None,
            expected_row_version: row_version_of(db, wo_id).await,
        },
    )
    .await
    .expect("verified");
}

async fn close_here(
    db: &DatabaseConnection,
    wo_id: i64,
) -> Result<crate::wo::domain::WorkOrder, crate::errors::AppError> {
    crate::wo::closeout::close_wo(
        db,
        crate::wo::closeout::WoCloseInput {
            wo_id,
            actor_id: admin_id(db).await,
            expected_row_version: row_version_of(db, wo_id).await,
            ..Default::default()
        },
    )
    .await
}

/// Sent: a close made elsewhere (a PC still on an older version) on the verification of before the
/// reopening is refused here.
#[tokio::test]
async fn a_received_close_on_a_verification_made_before_the_reopening_is_refused() {
    let source = setup().await;
    let (wo_id, rv) = create_wo_in_progress(&source).await;
    advance_to_completed_verified(&source, wo_id, rv).await;
    reopen_and_complete_again(&source, wo_id).await;
    // What an older version writes: it closes without asking for a new verification.
    set_wo_status(&source, wo_id, "closed").await;
    exec(
        &source,
        "UPDATE work_orders SET closed_at = ?, updated_at = ? WHERE id = ?",
        vec![now().into(), now().into(), wo_id.into()],
    )
    .await;
    let sync = wo_sync(&source, wo_id).await;
    let rows = rows_of(&source, wo_id, CHILD_TABLES).await;
    let wo_row = wire(&source, "work_orders", &sync).await;
    let target = target_pc().await;
    receive(&target, "b-old-close", (&sync, &wo_row), &rows, 5).await;
    let found = conflict_codes(&target).await;
    assert!(found.iter().any(|c| c == codes::CLOSE_GATE), "{found:?}");
    assert_eq!(status_by_sync(&target, &sync).await, None, "not written");
}

/// Sent: a close made elsewhere on a verification made after the reopening is applied here.
#[tokio::test]
async fn a_received_close_on_a_verification_made_after_the_reopening_is_applied() {
    let source = setup().await;
    let (wo_id, rv) = create_wo_in_progress(&source).await;
    advance_to_completed_verified(&source, wo_id, rv).await;
    reopen_and_complete_again(&source, wo_id).await;
    verify_here(&source, wo_id).await;
    close_here(&source, wo_id).await.expect("closed there");
    let sync = wo_sync(&source, wo_id).await;
    let rows = rows_of(&source, wo_id, CHILD_TABLES).await;
    let wo_row = wire(&source, "work_orders", &sync).await;
    let target = target_pc().await;
    let result = receive(&target, "b-new-close", (&sync, &wo_row), &rows, 5).await;
    assert_eq!(result.conflicts, 0, "{:?}", conflict_codes(&target).await);
    assert_eq!(status_by_sync(&target, &sync).await.as_deref(), Some("closed"));
}

/// Received: completed and verified here, reopened and completed again elsewhere. The close made
/// here asks for a new verification, and the screen no longer says it is verified.
#[tokio::test]
async fn a_close_here_after_a_received_reopening_needs_a_new_verification() {
    let db = setup().await;
    let (wo_id, rv) = create_wo_in_progress(&db).await;
    advance_to_completed_verified(&db, wo_id, rv).await;
    let sync = wo_sync(&db, wo_id).await;
    receive_reopen(&db, wo_id, "completed", "b-reverify-1").await;
    let again = with(
        wire(&db, "work_orders", &sync).await,
        &[
            ("reopen_count", json!(1)),
            ("mechanically_completed_at", json!(now())),
            ("updated_at", json!(now())),
        ],
    );
    inbox(&db, "b-reverify-2", "work_orders", &sync, 80, &again).await;
    let result = materialize(&db).await;
    assert_eq!(result.conflicts, 0, "{:?}", conflict_codes(&db).await);
    let shown = crate::wo::queries::get_work_order(&db, wo_id)
        .await
        .expect("read")
        .expect("wo");
    assert_eq!(shown.lifecycle_state.as_deref(), Some("mechanically_complete"));
    let refused = close_here(&db, wo_id).await;
    assert!(
        format!("{refused:?}").contains("GATE_CLOSEOUT_RTS_VERIFICATION_REQUIRED"),
        "{refused:?}"
    );
    verify_here(&db, wo_id).await;
    close_here(&db, wo_id).await.expect("closed with the new verification");
}

// ── Verification by the person who did the work (owner decision 2026-12-24) ────────────────────

use crate::settings::site_rule_tests::{set_rule, set_rule_at};
use crate::wo::self_verification::{judge_verifier, SiteRule, VerifiedAt, VerifierVerdict, SELF_VERIFICATION_SETTING};

const SITE: i64 = 1;

/// A completed work order of the site whose responsible is the administrator.
async fn completed_by_the_admin(db: &DatabaseConnection) -> (i64, String, i64) {
    let (wo_id, sync) = wo_ready_to_complete(db).await;
    exec(
        db,
        "UPDATE work_orders SET entity_id = ? WHERE id = ?",
        vec![SITE.into(), wo_id.into()],
    )
    .await;
    set_wo_status(db, wo_id, "completed").await;
    (wo_id, sync, admin_id(db).await)
}

fn verified_at(wo_sync: &str, by: &str, at: chrono::DateTime<chrono::Utc>) -> Payload {
    with(
        verification_row(wo_sync, by),
        &[("verified_at", json!(at.format("%Y-%m-%dT%H:%M:%SZ").to_string()))],
    )
}

async fn verify_now(db: &DatabaseConnection, wo_id: i64, by: i64) -> Result<i64, String> {
    use crate::wo::closeout::{save_verification, wo_row_version, SaveVerificationInput};
    let expected_row_version = wo_row_version(db, wo_id).await.expect("version");
    save_verification(
        db,
        SaveVerificationInput {
            wo_id,
            verified_by_id: by,
            result: "pass".into(),
            return_to_service_confirmed: true,
            recurrence_risk_level: Some("low".into()),
            notes: None,
            expected_row_version,
        },
    )
    .await
    .map(|(_, wo)| wo.row_version)
    .map_err(|e| format!("{e:?}"))
}

/// Off (the default): refused as before. On: recorded, counted, and the work order closes, also once
/// the rule is off again. Neither rule nor site: strict.
#[tokio::test]
async fn the_site_may_let_the_responsible_verify_their_own_work() {
    use crate::wo::closeout::{self, WoCloseInput};
    let db = setup().await;
    let (wo_id, _, admin) = completed_by_the_admin(&db).await;
    let refused = verify_now(&db, wo_id, admin).await.expect_err("two people by default");
    assert!(refused.contains("GATE_CLOSEOUT_SELF_VERIFICATION"), "{refused}");

    set_rule(&db, SITE, SELF_VERIFICATION_SETTING, true).await;
    exec(
        &db,
        "UPDATE work_orders SET entity_id = NULL WHERE id = ?",
        vec![wo_id.into()],
    )
    .await;
    let refused = verify_now(&db, wo_id, admin).await.expect_err("no site, no rule");
    assert!(refused.contains("GATE_CLOSEOUT_SELF_VERIFICATION"), "{refused}");
    exec(
        &db,
        "UPDATE work_orders SET entity_id = ? WHERE id = ?",
        vec![SITE.into(), wo_id.into()],
    )
    .await;
    let rv = verify_now(&db, wo_id, admin).await.expect("the site allows it");
    let counted = crate::settings::site::list_site_settings(&db, SELF_VERIFICATION_SETTING)
        .await
        .expect("rules");
    assert_eq!(counted[0].self_decisions_this_month, Some(1));

    set_rule(&db, SITE, SELF_VERIFICATION_SETTING, false).await;
    assert!(verify_now(&db, wo_id, admin).await.is_err(), "off again");
    let closed = closeout::close_wo(
        &db,
        WoCloseInput {
            wo_id,
            actor_id: admin,
            expected_row_version: rv,
            no_downtime_attestation: Some(true),
            no_downtime_attestation_reason: Some("Machine déjà à l'arrêt".into()),
            ..Default::default()
        },
    )
    .await
    .expect("the verification made under the rule still counts");
    assert_eq!(closed.status_code.as_deref(), Some("closed"));
}

/// Without a responsible, the same rule covers the person who recorded the labour.
#[tokio::test]
async fn the_rule_covers_the_labour_person_of_an_order_without_a_responsible() {
    let db = setup().await;
    let (wo_id, _, admin) = completed_by_the_admin(&db).await;
    exec(
        &db,
        "UPDATE work_orders SET primary_responsible_id = NULL WHERE id = ?",
        vec![wo_id.into()],
    )
    .await;
    let refused = verify_now(&db, wo_id, admin).await.expect_err("two people");
    assert!(refused.contains("GATE_CLOSEOUT_VERIFIER_RECORDED_LABOUR"), "{refused}");
    set_rule(&db, SITE, SELF_VERIFICATION_SETTING, true).await;
    verify_now(&db, wo_id, admin).await.expect("allowed");
}

/// Never on a work order that requires a permit, required one (its rule lifted since) or has a safety
/// origin.
#[tokio::test]
async fn a_safety_order_is_never_verified_by_who_did_the_work() {
    let db = setup().await;
    let (wo_id, sync, admin) = completed_by_the_admin(&db).await;
    let admin_ref = admin_sync(&db).await;
    set_rule(&db, SITE, SELF_VERIFICATION_SETTING, true).await;
    for (flag, back) in [
        ("requires_permit = 1", "requires_permit = 0"),
        ("permit_from_safety_di = 1", "permit_from_safety_di = 0"),
        ("permit_rule_code = 'R1'", "permit_rule_code = NULL"),
        (
            "permit_rule_cleared_at = '2026-01-01T00:00:00Z'",
            "permit_rule_cleared_at = NULL",
        ),
    ] {
        exec(
            &db,
            &format!("UPDATE work_orders SET {flag} WHERE id = ?"),
            vec![wo_id.into()],
        )
        .await;
        let refused = verify_now(&db, wo_id, admin).await.expect_err(flag);
        assert!(
            refused.contains("GATE_CLOSEOUT_VERIFIER_ALWAYS_OTHER"),
            "{flag}: {refused}"
        );
        let outcome = apply(
            &db,
            "work_order_verifications",
            "ver-safety",
            &verification_row(&sync, &admin_ref),
        )
        .await;
        assert_eq!(code(&outcome), Some(codes::SELF_VERIFICATION), "{flag}: {outcome:?}");
        exec(
            &db,
            &format!("UPDATE work_orders SET {back} WHERE id = ?"),
            vec![wo_id.into()],
        )
        .await;
    }
    verify_now(&db, wo_id, admin).await.expect("an ordinary order again");
}

/// A permit linked to the order, or a request flagged "sécurité" behind it, counts like a requirement.
#[tokio::test]
async fn a_linked_permit_or_a_safety_request_needs_another_verifier() {
    for link in ["permit", "paper permit", "request"] {
        let db = setup().await;
        let (wo_id, _, admin) = completed_by_the_admin(&db).await;
        set_rule(&db, SITE, SELF_VERIFICATION_SETTING, true).await;
        if link == "paper permit" {
            exec(
                &db,
                "INSERT INTO wo_change_events (wo_id, action, actor_id, acted_at, requires_step_up, apply_result) \
                 VALUES (?, 'paper_permit_confirmed', ?, datetime('now'), 0, 'applied')",
                vec![wo_id.into(), admin.into()],
            )
            .await;
        } else if link == "permit" {
            exec(
                &db,
                "INSERT INTO work_permits (entity_sync_id, code, linked_work_order_id, permit_type_id, asset_id, \
                 entity_id, status, row_version) \
                 SELECT 'self-ver-permit', 'PTW-SELF', ?, id, 1, 1, 'closed', 1 FROM permit_types ORDER BY id LIMIT 1",
                vec![wo_id.into()],
            )
            .await;
        } else {
            exec(
                &db,
                "INSERT INTO intervention_requests (code, equipment_id, org_node_id, status, title, description, \
                 origin_type, impact_level, reported_urgency, safety_flag, submitted_at, submitter_id, created_at, \
                 updated_at) VALUES ('DI-SELF', 1, 1, 'submitted', 'Fuite', 'Fuite', 'operator', 'unknown', 'medium', \
                 1, datetime('now'), ?, datetime('now'), datetime('now'))",
                vec![admin.into()],
            )
            .await;
            exec(
                &db,
                "UPDATE work_orders SET source_di_id = (SELECT id FROM intervention_requests WHERE code = 'DI-SELF') \
                  WHERE id = ?",
                vec![wo_id.into()],
            )
            .await;
        }
        let refused = verify_now(&db, wo_id, admin).await.expect_err(link);
        assert!(
            refused.contains("GATE_CLOSEOUT_VERIFIER_ALWAYS_OTHER"),
            "{link}: {refused}"
        );
    }
}

/// A requirement ticked, then removed by hand (in the draft, or later before the start), still asks
/// for another verifier.
#[tokio::test]
async fn a_permit_requirement_removed_by_hand_still_needs_another_verifier() {
    use crate::wo::workflow::actions::permit_requirement::{set_permit_requirement, WoPermitRequirementInput};
    for status in ["draft", "planning"] {
        let db = setup().await;
        let (wo_id, _, admin) = completed_by_the_admin(&db).await;
        set_rule(&db, SITE, SELF_VERIFICATION_SETTING, true).await;
        // As created with the requirement ticked: no history row says so.
        exec(
            &db,
            "UPDATE work_orders SET requires_permit = 1 WHERE id = ?",
            vec![wo_id.into()],
        )
        .await;
        set_wo_status(&db, wo_id, status).await;
        let expected_row_version = row_version_of(&db, wo_id).await;
        let unticked = if status == "draft" {
            let edit = json!({
                "id": wo_id,
                "expected_row_version": expected_row_version,
                "requires_permit": false,
            });
            crate::wo::queries::update_wo_draft_fields(&db, serde_json::from_value(edit).expect("edit"), Some(admin))
                .await
        } else {
            set_permit_requirement(
                &db,
                WoPermitRequirementInput {
                    wo_id,
                    expected_row_version,
                    requires_permit: false,
                },
                admin,
            )
            .await
        }
        .expect(status);
        assert!(!unticked.requires_permit, "{status}");
        set_wo_status(&db, wo_id, "completed").await;
        let refused = verify_now(&db, wo_id, admin).await.expect_err(status);
        assert!(
            refused.contains("GATE_CLOSEOUT_VERIFIER_ALWAYS_OTHER"),
            "{status}: {refused}"
        );
    }
}

/// Allowed when it was made; the order then needs a permit: it no longer closes on it.
#[tokio::test]
async fn a_requirement_that_comes_after_the_verification_refuses_the_close() {
    let db = setup().await;
    let (wo_id, _, admin) = completed_by_the_admin(&db).await;
    set_rule(&db, SITE, SELF_VERIFICATION_SETTING, true).await;
    verify_now(&db, wo_id, admin).await.expect("the site allows it");
    exec(
        &db,
        "UPDATE work_orders SET requires_permit = 1 WHERE id = ?",
        vec![wo_id.into()],
    )
    .await;
    let refused = format!("{:?}", close_here(&db, wo_id).await);
    assert!(refused.contains("GATE_CLOSEOUT_VERIFIER_NOT_INDEPENDENT"), "{refused}");
}

/// An order placed at a site that allows it, on the equipment of a site that does not: refused.
#[tokio::test]
async fn an_order_on_the_equipment_of_a_strict_site_follows_that_site_too() {
    let db = setup().await;
    let (wo_id, sync, admin) = completed_by_the_admin(&db).await;
    let other: i64 = 9002;
    exec(
        &db,
        "INSERT INTO org_nodes (id, entity_sync_id, code, name, node_type_id, status, created_at, updated_at, \
         structure_model_id) SELECT ?, 'test-org-9002', 'SITE-9002', 'Other site', node_type_id, status, created_at, \
         updated_at, structure_model_id FROM org_nodes WHERE id = ?",
        vec![other.into(), SITE.into()],
    )
    .await;
    exec(
        &db,
        "UPDATE work_orders SET entity_id = ? WHERE id = ?",
        vec![other.into(), wo_id.into()],
    )
    .await;
    set_rule(&db, other, SELF_VERIFICATION_SETTING, true).await;
    let refused = verify_now(&db, wo_id, admin)
        .await
        .expect_err("the equipment's site is strict");
    assert!(refused.contains("GATE_CLOSEOUT_SELF_VERIFICATION"), "{refused}");
    set_rule(&db, SITE, SELF_VERIFICATION_SETTING, true).await;

    // Received while the equipment's site is being switched back: it waits for that change.
    let site_sync = text(
        &db,
        "SELECT entity_sync_id FROM org_nodes WHERE id = ?",
        vec![SITE.into()],
    )
    .await
    .expect("site");
    let Value::Object(off) = json!({
        "_sync_format": "row.v1",
        "site_node_sync_id": site_sync,
        "setting_key": SELF_VERIFICATION_SETTING,
        "new_value_json": "false",
        "changed_at": now(),
    }) else {
        unreachable!()
    };
    inbox(&db, "b-rule-off", "site_setting_events", "rule-off", 1, &off).await;
    let received = verification_row(&sync, &admin_sync(&db).await);
    let outcome = apply(&db, "work_order_verifications", "ver-two-sites", &received).await;
    assert!(matches!(outcome, ApplyOutcome::Deferred { .. }), "{outcome:?}");
    exec(&db, "DELETE FROM sync_inbox", vec![]).await;
    verify_now(&db, wo_id, admin).await.expect("both sites allow it");
}

/// The removal of a permit requirement, received but not applied yet, already counts.
#[tokio::test]
async fn a_removed_requirement_still_in_the_inbox_needs_another_verifier() {
    let db = setup().await;
    let (wo_id, sync, admin) = completed_by_the_admin(&db).await;
    set_rule(&db, SITE, SELF_VERIFICATION_SETTING, true).await;
    let Value::Object(removed) = json!({
        "_sync_format": "row.v1",
        "wo_sync_id": sync,
        "action_code": "permit_requirement_changed",
        "acted_at": now(),
    }) else {
        unreachable!()
    };
    inbox(&db, "b-untick", "wo_action_events", "untick", 1, &removed).await;
    let outcome = apply(
        &db,
        "work_order_verifications",
        "ver-untick",
        &verification_row(&sync, &admin_sync(&db).await),
    )
    .await;
    assert_eq!(code(&outcome), Some(codes::SELF_VERIFICATION), "{outcome:?}");
    exec(&db, "DELETE FROM sync_inbox", vec![]).await;
    verify_now(&db, wo_id, admin).await.expect("no such change");
}

/// The history of the rule relaxes nothing when it was not written by a holder of the settings right:
/// refused on arrival, and the verification made under it too.
#[tokio::test]
async fn a_rule_switched_on_by_someone_without_the_right_allows_nothing() {
    use chrono::Duration;
    let db = setup().await;
    let (_, sync, _) = completed_by_the_admin(&db).await;
    let by = admin_sync(&db).await;
    super::closeout_tests::tests::create_second_user(&db).await;
    let hours = |h: i64| chrono::Utc::now() - Duration::hours(h);
    set_rule_at(&db, SITE, SELF_VERIFICATION_SETTING, false, hours(10)).await;
    let site_sync = text(
        &db,
        "SELECT entity_sync_id FROM org_nodes WHERE id = ?",
        vec![SITE.into()],
    )
    .await
    .expect("site");
    let switched_on = |author: Value| {
        let Value::Object(event) = json!({
            "_sync_format": "row.v1",
            "site_node_sync_id": site_sync,
            "setting_key": SELF_VERIFICATION_SETTING,
            "old_value_json": "false",
            "new_value_json": "true",
            "reason": "Un seul responsable sur ce site",
            "changed_by_sync_id": author,
            "required_step_up": 1,
            "changed_at": hours(5).format("%Y-%m-%dT%H:%M:%SZ").to_string(),
        }) else {
            unreachable!()
        };
        event
    };
    for author in [Value::Null, json!("test-verifier-sync")] {
        let outcome = apply(&db, "site_setting_events", "rule-forged", &switched_on(author.clone())).await;
        assert_eq!(code(&outcome), Some("SITE_SETTING_UNAUDITED"), "{author}: {outcome:?}");
    }
    let outcome = apply(
        &db,
        "site_setting_events",
        "rule-ahead",
        &switched_on(json!("not-here-yet")),
    )
    .await;
    assert!(matches!(outcome, ApplyOutcome::Deferred { .. }), "{outcome:?}");
    let verified = verified_at(&sync, &by, hours(2));
    let outcome = apply(&db, "work_order_verifications", "ver-forged", &verified).await;
    assert_eq!(code(&outcome), Some(codes::SELF_VERIFICATION), "{outcome:?}");

    let outcome = apply(&db, "site_setting_events", "rule-real", &switched_on(json!(by))).await;
    assert!(matches!(outcome, ApplyOutcome::Applied), "{outcome:?}");
    let outcome = apply(&db, "work_order_verifications", "ver-real", &verified).await;
    assert!(matches!(outcome, ApplyOutcome::Applied), "{outcome:?}");
}

/// The rule, the order, its verification and its close received together: applied. Without the rule:
/// a conflict, the order is not closed here.
#[tokio::test]
async fn an_order_verified_by_who_did_it_arrives_with_the_rule_that_allows_it() {
    let source = setup().await;
    let (wo_id, rv) = create_wo_in_progress(&source).await;
    advance_to_completed_verified(&source, wo_id, rv).await;
    let admin = admin_id(&source).await;
    exec(
        &source,
        "UPDATE work_orders SET primary_responsible_id = ? WHERE id = ?",
        vec![admin.into(), wo_id.into()],
    )
    .await;
    reopen_and_complete_again(&source, wo_id).await;
    let owns_work = "UPDATE org_node_types SET can_own_work = 1 WHERE id = \
                     (SELECT node_type_id FROM org_nodes WHERE id = ?)";
    exec(&source, owns_work, vec![SITE.into()]).await;
    crate::settings::site::set_site_setting(
        &source,
        &crate::settings::site::SetSiteSettingInput {
            site_node_id: SITE,
            key: SELF_VERIFICATION_SETTING.into(),
            value: true,
            reason: "Un seul responsable sur ce site".into(),
            expected_row_version: None,
        },
        i32::try_from(admin).expect("id"),
        true,
    )
    .await
    .expect("switched on");
    verify_now(&source, wo_id, admin).await.expect("the site allows it");
    close_here(&source, wo_id).await.expect("closed there");

    let sync = wo_sync(&source, wo_id).await;
    let rows = rows_of(&source, wo_id, CHILD_TABLES).await;
    let wo_row = wire(&source, "work_orders", &sync).await;
    let mut with_rule = Vec::new();
    for table in ["site_settings", "site_setting_events"] {
        let id = text(
            &source,
            &format!("SELECT entity_sync_id FROM {table} WHERE setting_key = ?"),
            vec![SELF_VERIFICATION_SETTING.into()],
        )
        .await
        .expect("rule");
        let row = wire(&source, table, &id).await;
        with_rule.push((table.to_string(), id, row));
    }
    with_rule.extend(rows.iter().cloned());

    let target = target_pc().await;
    exec(&target, owns_work, vec![SITE.into()]).await;
    let result = receive(&target, "b-with-rule", (&sync, &wo_row), &with_rule, 5).await;
    assert_eq!(result.conflicts, 0, "{:?}", conflict_codes(&target).await);
    assert_eq!(status_by_sync(&target, &sync).await.as_deref(), Some("closed"));

    let strict = target_pc().await;
    exec(&strict, owns_work, vec![SITE.into()]).await;
    let result = receive(&strict, "b-without-rule", (&sync, &wo_row), &rows, 5).await;
    assert!(result.conflicts > 0);
    assert_ne!(status_by_sync(&strict, &sync).await.as_deref(), Some("closed"));
}

/// Received from another device: judged by the rule in force when it was made, whatever it is now;
/// it waits while a change of that rule is still on its way.
#[tokio::test]
async fn a_received_self_verification_is_judged_when_it_was_made() {
    use chrono::Duration;
    let db = setup().await;
    let (wo_id, sync, admin) = completed_by_the_admin(&db).await;
    let by = admin_sync(&db).await;
    let now = chrono::Utc::now();
    let hours = |h: i64| now - Duration::hours(h);

    // The rule was on from 10 to 4 hours ago.
    set_rule_at(&db, SITE, SELF_VERIFICATION_SETTING, true, hours(10)).await;
    set_rule_at(&db, SITE, SELF_VERIFICATION_SETTING, false, hours(4)).await;
    for (id, at, accepted) in [("ver-12", 12, false), ("ver-6", 6, true), ("ver-2", 2, false)] {
        let outcome = apply(&db, "work_order_verifications", id, &verified_at(&sync, &by, hours(at))).await;
        if accepted {
            assert!(matches!(outcome, ApplyOutcome::Applied), "{id}: {outcome:?}");
        } else {
            assert_eq!(code(&outcome), Some(codes::SELF_VERIFICATION), "{id}: {outcome:?}");
        }
    }
    let unreadable = with(verification_row(&sync, &by), &[("verified_at", json!("hier"))]);
    let outcome = apply(&db, "work_order_verifications", "ver-unreadable", &unreadable).await;
    assert_eq!(code(&outcome), Some(codes::SELF_VERIFICATION), "{outcome:?}");

    // A change of the rule is waiting in the inbox: the order's verification waits for it too.
    let site_sync = text(
        &db,
        "SELECT entity_sync_id FROM org_nodes WHERE id = ?",
        vec![SITE.into()],
    )
    .await
    .expect("site");
    let Value::Object(change) = json!({
        "_sync_format": "row.v1",
        "site_node_sync_id": site_sync,
        "setting_key": SELF_VERIFICATION_SETTING,
        "new_value_json": "true",
        "changed_at": hours(3).format("%Y-%m-%dT%H:%M:%SZ").to_string(),
    }) else {
        unreachable!()
    };
    inbox(&db, "b-rule", "site_setting_events", "rule-on-its-way", 1, &change).await;
    let outcome = apply(
        &db,
        "work_order_verifications",
        "ver-early",
        &verified_at(&sync, &by, hours(2)),
    )
    .await;
    assert!(matches!(outcome, ApplyOutcome::Deferred { .. }), "{outcome:?}");
    // An order no rule can cover does not wait: refused at once.
    exec(
        &db,
        "UPDATE work_orders SET requires_permit = 1 WHERE id = ?",
        vec![wo_id.into()],
    )
    .await;
    let outcome = apply(
        &db,
        "work_order_verifications",
        "ver-permit",
        &verified_at(&sync, &by, hours(2)),
    )
    .await;
    assert_eq!(code(&outcome), Some(codes::SELF_VERIFICATION), "{outcome:?}");
    assert!(matches!(
        judge_verifier(&db, wo_id, admin, VerifiedAt::Now).await.expect("judge"),
        VerifierVerdict::Refused {
            rule: SiteRule::NeverLifted,
            ..
        }
    ));
}

/// A reopened work order is verified again in every case: the rule lets the responsible do it, it
/// does not make the verification of before the reopening count.
#[tokio::test]
async fn a_reopened_order_is_verified_again_under_the_rule_too() {
    let db = setup().await;
    let (wo_id, _, admin) = completed_by_the_admin(&db).await;
    set_rule(&db, SITE, SELF_VERIFICATION_SETTING, true).await;
    verify_now(&db, wo_id, admin).await.expect("the site allows it");
    reopen_and_complete_again(&db, wo_id).await;
    let refused = close_here(&db, wo_id).await;
    assert!(
        format!("{refused:?}").contains("GATE_CLOSEOUT_RTS_VERIFICATION_REQUIRED"),
        "{refused:?}"
    );
    verify_now(&db, wo_id, admin).await.expect("verified again");
    let close = crate::wo::closeout::WoCloseInput {
        wo_id,
        actor_id: admin,
        expected_row_version: row_version_of(&db, wo_id).await,
        no_downtime_attestation: Some(true),
        no_downtime_attestation_reason: Some("Machine déjà à l'arrêt".into()),
        ..Default::default()
    };
    let closed = crate::wo::closeout::close_wo(&db, close).await.expect("closed");
    assert_eq!(closed.status_code.as_deref(), Some("closed"));
}

/// Who did the work, over every cycle of the order (CMMS Advisor 2026-12-24).
#[path = "verifier_rule_tests.rs"]
mod verifier_rule;
