//! L5-08c: work-order execution changes received by synchronisation, re-checked against their
//! author with the rights held here now (`wo::execution_actor_sync`), through the real apply path
//! (`sync::row_codec::apply_row`), on the fixtures of the close-out re-checks
//! (`wo::closeout_sync_tests`).

use sea_orm::{ConnectionTrait, DatabaseConnection, DbBackend, Statement, TransactionTrait};
use serde_json::{json, Map, Value};

use super::closeout_gates_tests::{add_task, set_wo_status};
use super::closeout_sync_tests::{conflict_codes, inbox, materialize, received_completed, wo_ready_to_complete};
use super::closeout_tests::tests::{admin_id, create_wo_in_progress, setup};
use crate::auth::scope_tests::{assign, role, user};
use crate::rbac::permissions::OT_EDIT;
use crate::sync::materialize::ApplyOutcome;
use crate::wo::execution_actor_sync::{codes, AUTHOR_NOT_RECEIVED, AUTHOR_RECEIVED_LATE, HISTORY_AHEAD};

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

async fn count(db: &DatabaseConnection, sql: &str, values: Vec<sea_orm::Value>) -> i64 {
    db.query_one(Statement::from_sql_and_values(DbBackend::Sqlite, sql, values))
        .await
        .expect(sql)
        .and_then(|r| r.try_get_by_index::<i64>(0).ok())
        .unwrap_or(0)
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

fn now() -> String {
    chrono::Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string()
}

/// Applies a received row as the inbox pass does: kept only when applied.
async fn apply(db: &DatabaseConnection, entity_type: &str, sync_id: &str, payload: &Payload) -> ApplyOutcome {
    let layout = crate::sync::row_layout::layout(db, entity_type).await.expect("layout");
    let tx = db.begin().await.expect("begin");
    let outcome = crate::sync::row_codec::apply_row(
        &tx,
        &layout,
        sync_id,
        "upsert",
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

fn code(outcome: &ApplyOutcome) -> Option<&str> {
    match outcome {
        ApplyOutcome::Conflict { code, .. } => Some(code.as_str()),
        _ => None,
    }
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

async fn wo_sync(db: &DatabaseConnection, wo_id: i64) -> String {
    text(
        db,
        "SELECT entity_sync_id FROM work_orders WHERE id = ?",
        vec![wo_id.into()],
    )
    .await
    .expect("wo sync id")
}

/// A colleague holding `ot.edit` plant-wide, who is not named on the work order.
async fn colleague(db: &DatabaseConnection) -> i64 {
    let id = user(db, "colleague").await;
    let editor = role(db, "l5_08c_editor", &[OT_EDIT]).await;
    assign(db, id, editor, "tenant", None).await;
    i64::from(id)
}

/// The work order as another PC sends it once put on hold there by `actor` (`None`: the history row
/// names nobody), with the reason `reason`; its status-history row waits in the inbox with it.
async fn received_hold(db: &DatabaseConnection, wo_id: i64, n: u32, actor: Option<i64>, reason: &str) -> Payload {
    received_hold_at(db, wo_id, n, actor, reason, &now()).await
}

/// [`received_hold`], its history row dated `acted_at` (the sender's clock).
async fn received_hold_at(
    db: &DatabaseConnection,
    wo_id: i64,
    n: u32,
    actor: Option<i64>,
    reason: &str,
    acted_at: &str,
) -> Payload {
    let tid = format!("l5-08c-hold-{wo_id}-{n}");
    exec(
        db,
        "INSERT INTO wo_state_transition_log (entity_sync_id, wo_id, from_status, to_status, action, actor_id, \
         reason_code, acted_at) VALUES (?, ?, 'in_progress', 'on_hold', 'hold', ?, ?, ?)",
        vec![
            tid.clone().into(),
            wo_id.into(),
            actor.into(),
            reason.into(),
            acted_at.into(),
        ],
    )
    .await;
    let transition = wire(db, "wo_state_transition_log", &tid).await;
    exec(
        db,
        "DELETE FROM wo_state_transition_log WHERE entity_sync_id = ?",
        vec![tid.clone().into()],
    )
    .await;
    exec(
        db,
        "INSERT INTO sync_inbox (server_batch_id, checkpoint_token, entity_type, entity_sync_id, operation, \
         row_version, payload_json, payload_hash, apply_status) \
         VALUES ('b-l5-08c', 'c1', 'wo_state_transition_log', ?, 'upsert', 1, ?, ?, 'pending')",
        vec![
            tid.clone().into(),
            serde_json::to_string(&transition).expect("json").into(),
            format!("h-{tid}").into(),
        ],
    )
    .await;
    received_status(db, wo_id, "on_hold").await
}

/// The work order as another PC sends it in `status`, its other columns as held here.
async fn received_status(db: &DatabaseConnection, wo_id: i64, status: &str) -> Payload {
    let sync = wo_sync(db, wo_id).await;
    let status_sync = text(
        db,
        "SELECT entity_sync_id FROM work_order_statuses WHERE code = ?",
        vec![status.into()],
    )
    .await
    .expect("status sync id");
    with(
        wire(db, "work_orders", &sync).await,
        &[("status_sync_id", json!(status_sync)), ("updated_at", json!(now()))],
    )
}

/// Only the people who carry the work order out (L5-08): a colleague holding `ot.edit` at the site
/// but neither its assignee, a member of its team, its planner nor an approver is refused; named
/// its assignee, the same hold is applied.
#[tokio::test]
async fn a_hold_received_from_someone_who_does_not_carry_out_the_work_order_is_refused() {
    let db = setup().await;
    let (wo_id, _) = create_wo_in_progress(&db).await;
    let sync = wo_sync(&db, wo_id).await;
    let colleague = colleague(&db).await;

    let payload = received_hold(&db, wo_id, 1, Some(colleague), "waiting_parts").await;
    let outcome = apply(&db, "work_orders", &sync, &payload).await;
    assert_eq!(code(&outcome), Some(codes::UNAUTHORISED), "{outcome:?}");
    assert_eq!(wo_status(&db, wo_id).await, "in_progress", "nothing written");

    exec(
        &db,
        "UPDATE work_orders SET primary_responsible_id = ? WHERE id = ?",
        vec![colleague.into(), wo_id.into()],
    )
    .await;
    let payload = received_hold(&db, wo_id, 2, Some(colleague), "waiting_parts").await;
    let outcome = apply(&db, "work_orders", &sync, &payload).await;
    assert!(matches!(outcome, ApplyOutcome::Applied), "{outcome:?}");
    assert_eq!(wo_status(&db, wo_id).await, "on_hold");
}

/// A received change dated before the status history held here (the sender's clock behind, or a
/// change made offline long ago) is still the change of this apply: judged against its author, not
/// taken as a change without its history row. (A hold rather than a resume: a received resume is
/// first judged by the permit start gate on its time.)
#[tokio::test]
async fn a_backdated_change_is_judged_against_its_author() {
    let db = setup().await;
    let (wo_id, _) = create_wo_in_progress(&db).await;
    let sync = wo_sync(&db, wo_id).await;
    let colleague = colleague(&db).await;
    let payload = received_hold_at(&db, wo_id, 1, Some(colleague), "waiting_parts", "2026-01-01T08:00:00Z").await;
    let outcome = apply(&db, "work_orders", &sync, &payload).await;
    assert_eq!(code(&outcome), Some(codes::UNAUTHORISED), "{outcome:?}");
    assert_eq!(wo_status(&db, wo_id).await, "in_progress", "nothing written");
    assert_eq!(
        count(
            &db,
            "SELECT COUNT(*) FROM audit_events WHERE action_code = ?",
            vec![AUTHOR_NOT_RECEIVED.into()],
        )
        .await,
        0,
        "judged, not taken as a change without its author"
    );
}

/// The rights judged are the ones held here now: the assignee without `ot.edit` is refused, and so
/// is one whose account is disabled here since.
#[tokio::test]
async fn the_rights_are_judged_as_held_now() {
    let db = setup().await;
    let (wo_id, _) = create_wo_in_progress(&db).await;
    let sync = wo_sync(&db, wo_id).await;
    let assignee = i64::from(user(&db, "assignee_no_right").await);
    exec(
        &db,
        "UPDATE work_orders SET primary_responsible_id = ? WHERE id = ?",
        vec![assignee.into(), wo_id.into()],
    )
    .await;
    let payload = received_hold(&db, wo_id, 1, Some(assignee), "waiting_parts").await;
    let outcome = apply(&db, "work_orders", &sync, &payload).await;
    assert_eq!(
        code(&outcome),
        Some(codes::UNAUTHORISED),
        "right withdrawn: {outcome:?}"
    );

    let editor = role(&db, "l5_08c_assignee_editor", &[OT_EDIT]).await;
    assign(&db, i32::try_from(assignee).expect("id"), editor, "tenant", None).await;
    exec(
        &db,
        "UPDATE user_accounts SET is_active = 0 WHERE id = ?",
        vec![assignee.into()],
    )
    .await;
    let payload = received_hold(&db, wo_id, 2, Some(assignee), "waiting_parts").await;
    let outcome = apply(&db, "work_orders", &sync, &payload).await;
    assert_eq!(
        code(&outcome),
        Some(codes::UNAUTHORISED),
        "account disabled: {outcome:?}"
    );
    assert_eq!(wo_status(&db, wo_id).await, "in_progress");

    exec(
        &db,
        "UPDATE user_accounts SET is_active = 1 WHERE id = ?",
        vec![assignee.into()],
    )
    .await;
    let payload = received_hold(&db, wo_id, 3, Some(assignee), "waiting_parts").await;
    let outcome = apply(&db, "work_orders", &sync, &payload).await;
    assert!(matches!(outcome, ApplyOutcome::Applied), "{outcome:?}");
}

/// A history row naming nobody for a hold a person makes is refused (fail closed); the hold the
/// application makes for an ended permit names nobody and is applied.
#[tokio::test]
async fn a_change_whose_history_names_nobody_is_refused_unless_the_permit_made_it() {
    let db = setup().await;
    let (wo_id, _) = create_wo_in_progress(&db).await;
    let sync = wo_sync(&db, wo_id).await;
    let payload = received_hold(&db, wo_id, 1, None, "waiting_parts").await;
    let outcome = apply(&db, "work_orders", &sync, &payload).await;
    assert_eq!(code(&outcome), Some(codes::AUTHOR_UNKNOWN), "{outcome:?}");

    exec(
        &db,
        "DELETE FROM sync_inbox WHERE entity_type = 'wo_state_transition_log'",
        vec![],
    )
    .await;
    let payload = received_hold(&db, wo_id, 2, None, crate::wo::execution::PERMIT_ENDED_DELAY_REASON).await;
    let outcome = apply(&db, "work_orders", &sync, &payload).await;
    assert!(matches!(outcome, ApplyOutcome::Applied), "{outcome:?}");
}

/// A status change received without its history row (who made it is not here) is applied and
/// recorded in the audit trail, never silently.
#[tokio::test]
async fn a_change_without_its_history_row_is_applied_and_recorded() {
    let db = setup().await;
    let (wo_id, _) = create_wo_in_progress(&db).await;
    let sync = wo_sync(&db, wo_id).await;
    let payload = received_status(&db, wo_id, "on_hold").await;
    let outcome = apply(&db, "work_orders", &sync, &payload).await;
    assert!(matches!(outcome, ApplyOutcome::Applied), "{outcome:?}");
    assert_eq!(
        count(
            &db,
            "SELECT COUNT(*) FROM audit_events WHERE action_code = ? AND target_id = ?",
            vec![AUTHOR_NOT_RECEIVED.into(), wo_id.to_string().into()],
        )
        .await,
        1
    );
}

/// A task result received from a colleague who does not carry out the work order is refused; the
/// same result by the assignee is applied.
#[tokio::test]
async fn a_task_result_is_judged_against_its_author() {
    let db = setup().await;
    let (wo_id, _) = create_wo_in_progress(&db).await;
    let colleague = colleague(&db).await;
    let task = add_task(&db, wo_id, "Check the guard", true).await;
    let tsync = text(
        &db,
        "SELECT entity_sync_id FROM work_order_tasks WHERE id = ?",
        vec![task.id.into()],
    )
    .await
    .expect("task sync id");
    let result_by = |by: String, base: Payload| {
        with(
            base,
            &[
                ("is_completed", json!(1)),
                ("result_code", json!("ok")),
                ("completed_at", json!(now())),
                ("completed_by_sync_id", json!(by)),
            ],
        )
    };
    let colleague_sync = text(
        &db,
        "SELECT entity_sync_id FROM user_accounts WHERE id = ?",
        vec![colleague.into()],
    )
    .await
    .expect("colleague sync id");
    let base = wire(&db, "work_order_tasks", &tsync).await;
    let outcome = apply(
        &db,
        "work_order_tasks",
        &tsync,
        &result_by(colleague_sync, base.clone()),
    )
    .await;
    assert_eq!(code(&outcome), Some(codes::UNAUTHORISED), "{outcome:?}");

    let admin = admin_id(&db).await;
    let admin_sync = text(
        &db,
        "SELECT entity_sync_id FROM user_accounts WHERE id = ?",
        vec![admin.into()],
    )
    .await
    .expect("admin sync id");
    let outcome = apply(&db, "work_order_tasks", &tsync, &result_by(admin_sync, base)).await;
    assert!(matches!(outcome, ApplyOutcome::Applied), "{outcome:?}");
}

// ── Order of arrival, through the inbox pass (the history of a change is applied before it) ──

/// (from, to, action) of a status change.
type Change = (&'static str, &'static str, &'static str);

const START: Change = ("ready", "in_progress", "start");
const HOLD: Change = ("in_progress", "on_hold", "hold");
const RESUME: Change = ("on_hold", "in_progress", "resume");
const COMPLETE: Change = ("in_progress", "completed", "complete");
const CANCEL: Change = ("on_hold", "cancelled", "cancel");

/// The status-history row of a change made on another PC at `acted_at`, as it is sent: (sync id,
/// row).
async fn history_at(
    db: &DatabaseConnection,
    wo_id: i64,
    change: Change,
    actor: i64,
    acted_at: &str,
) -> (String, Payload) {
    let (from, to, action) = change;
    let sync_id = crate::sync::identity::new_entity_sync_id();
    exec(
        db,
        "INSERT INTO wo_state_transition_log (entity_sync_id, wo_id, from_status, to_status, action, actor_id, \
         acted_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
        vec![
            sync_id.clone().into(),
            wo_id.into(),
            from.into(),
            to.into(),
            action.into(),
            actor.into(),
            acted_at.into(),
        ],
    )
    .await;
    let row = wire(db, "wo_state_transition_log", &sync_id).await;
    exec(
        db,
        "DELETE FROM wo_state_transition_log WHERE entity_sync_id = ?",
        vec![sync_id.clone().into()],
    )
    .await;
    (sync_id, row)
}

async fn history(db: &DatabaseConnection, wo_id: i64, change: Change, actor: i64) -> (String, Payload) {
    history_at(db, wo_id, change, actor, &now()).await
}

async fn receive_history(db: &DatabaseConnection, batch: &str, row: &(String, Payload)) {
    inbox(db, batch, "wo_state_transition_log", &row.0, 1, &row.1).await;
}

/// How many audits of `action_code` the work order has.
async fn audits(db: &DatabaseConnection, wo_id: i64, action_code: &str) -> i64 {
    count(
        db,
        "SELECT COUNT(*) FROM audit_events WHERE action_code = ? AND target_type = 'work_order' AND target_id = ?",
        vec![action_code.into(), wo_id.to_string().into()],
    )
    .await
}

/// The history rows applied here still waiting for the change they belong to.
async fn ahead(db: &DatabaseConnection) -> i64 {
    count(
        db,
        "SELECT COUNT(*) FROM sync_inbox WHERE apply_status = 'applied' AND rejection_code = ?",
        vec![HISTORY_AHEAD.into()],
    )
    .await
}

async fn assign_to(db: &DatabaseConnection, wo_id: i64, user_id: i64) {
    exec(
        db,
        "UPDATE work_orders SET primary_responsible_id = ? WHERE id = ?",
        vec![user_id.into(), wo_id.into()],
    )
    .await;
}

/// The work order as another PC sends it after `change`.
async fn changed(db: &DatabaseConnection, wo_id: i64, sync: &str, change: Change) -> Payload {
    if change.1 == "completed" {
        received_completed(db, sync).await
    } else {
        received_status(db, wo_id, change.1).await
    }
}

/// The defect seen on a real phone (offline: start, pause, resume, finish): the start, then the
/// rest of the work compacted into the finish, each batch in the phone's order (the work order
/// once, before its history). The history is applied first; the changes are still judged against
/// their author, with no audit of a missing one.
#[tokio::test]
async fn a_start_and_a_finish_sent_with_their_history_are_not_recorded_as_unauthored() {
    let db = setup().await;
    let admin = admin_id(&db).await;
    let (wo_id, sync) = wo_ready_to_complete(&db).await;
    set_wo_status(&db, wo_id, "ready").await;

    let start = history(&db, wo_id, START, admin).await;
    let row = changed(&db, wo_id, &sync, START).await;
    inbox(&db, "b-start", "work_orders", &sync, 50, &row).await;
    receive_history(&db, "b-start", &start).await;
    materialize(&db).await;
    assert_eq!(conflict_codes(&db).await, Vec::<String>::new());
    assert_eq!(wo_status(&db, wo_id).await, "in_progress");
    assert_eq!(audits(&db, wo_id, AUTHOR_NOT_RECEIVED).await, 0, "the start is judged");
    assert_eq!(ahead(&db).await, 0, "its history is taken into account");

    let mut rows = Vec::new();
    for change in [HOLD, RESUME, HOLD, RESUME, COMPLETE] {
        rows.push(history(&db, wo_id, change, admin).await);
    }
    let row = changed(&db, wo_id, &sync, COMPLETE).await;
    inbox(&db, "b-finish", "work_orders", &sync, 51, &row).await;
    for row in &rows {
        receive_history(&db, "b-finish", row).await;
    }
    materialize(&db).await;
    assert_eq!(conflict_codes(&db).await, Vec::<String>::new());
    assert_eq!(wo_status(&db, wo_id).await, "completed");
    assert_eq!(audits(&db, wo_id, AUTHOR_NOT_RECEIVED).await, 0, "the finish is judged");
    assert_eq!(ahead(&db).await, 0);
}

/// The same start and finish made by someone who does not carry the work order out: refused, the
/// work order unchanged, and refused again when it is sent again (its history, applied since, still
/// names its author). Once they carry it out here, it is applied.
#[tokio::test]
async fn a_start_and_a_finish_of_someone_without_the_right_are_refused_with_their_history() {
    let db = setup().await;
    let (wo_id, sync) = wo_ready_to_complete(&db).await;
    let admin = admin_id(&db).await;
    let colleague = colleague(&db).await;
    let mut version = 50;
    for change in [START, COMPLETE] {
        let (before, after, _) = change;
        assign_to(&db, wo_id, admin).await;
        set_wo_status(&db, wo_id, before).await;
        let forged = history(&db, wo_id, change, colleague).await;
        receive_history(&db, "b-forged", &forged).await;
        for _ in 0..2 {
            version += 1;
            let row = changed(&db, wo_id, &sync, change).await;
            inbox(&db, "b-forged", "work_orders", &sync, version, &row).await;
            materialize(&db).await;
            assert_eq!(wo_status(&db, wo_id).await, before, "nothing written (v{version})");
            assert_eq!(
                conflict_codes(&db).await.last().map(String::as_str),
                Some(codes::UNAUTHORISED),
                "{after} (v{version})"
            );
        }
        let refusals = conflict_codes(&db).await.len();
        assign_to(&db, wo_id, colleague).await;
        version += 1;
        let row = changed(&db, wo_id, &sync, change).await;
        inbox(&db, "b-forged", "work_orders", &sync, version, &row).await;
        materialize(&db).await;
        assert_eq!(wo_status(&db, wo_id).await, after);
        assert_eq!(conflict_codes(&db).await.len(), refusals, "no new refusal");
        assert_eq!(audits(&db, wo_id, AUTHOR_NOT_RECEIVED).await, 0);
        assert_eq!(ahead(&db).await, 0);
    }
}

/// The history of a change in one batch, its work order in the next: judged when the work order
/// arrives, for the assignee as for someone who does not carry it out.
#[tokio::test]
async fn a_history_received_a_batch_before_its_work_order_is_judged_with_it() {
    for genuine in [true, false] {
        let db = setup().await;
        let (wo_id, _) = create_wo_in_progress(&db).await;
        let sync = wo_sync(&db, wo_id).await;
        let actor = if genuine {
            admin_id(&db).await
        } else {
            colleague(&db).await
        };
        let hold = history(&db, wo_id, HOLD, actor).await;
        receive_history(&db, "b-page-1", &hold).await;
        materialize(&db).await;
        assert_eq!(ahead(&db).await, 1, "its work order is not here yet");
        assert_eq!(wo_status(&db, wo_id).await, "in_progress");

        let row = changed(&db, wo_id, &sync, HOLD).await;
        inbox(&db, "b-page-2", "work_orders", &sync, 50, &row).await;
        materialize(&db).await;
        assert_eq!(audits(&db, wo_id, AUTHOR_NOT_RECEIVED).await, 0);
        if genuine {
            assert_eq!(conflict_codes(&db).await, Vec::<String>::new());
            assert_eq!(wo_status(&db, wo_id).await, "on_hold");
            assert_eq!(ahead(&db).await, 0);
        } else {
            assert_eq!(conflict_codes(&db).await, vec![codes::UNAUTHORISED.to_string()]);
            assert_eq!(wo_status(&db, wo_id).await, "in_progress", "nothing written");
        }
    }
}

/// The history of a later change that comes with an earlier version of the work order: each version
/// is judged with its own change, none recorded as unauthored.
#[tokio::test]
async fn the_history_of_a_later_change_waits_for_its_own_version() {
    let db = setup().await;
    let (wo_id, _) = create_wo_in_progress(&db).await;
    let sync = wo_sync(&db, wo_id).await;
    let admin = admin_id(&db).await;
    let held_at = (chrono::Utc::now() - chrono::Duration::hours(1))
        .format("%Y-%m-%dT%H:%M:%SZ")
        .to_string();
    let hold = history_at(&db, wo_id, HOLD, admin, &held_at).await;
    let cancel = history(&db, wo_id, CANCEL, admin).await;
    let row = with(
        changed(&db, wo_id, &sync, HOLD).await,
        &[("updated_at", json!(held_at))],
    );
    inbox(&db, "b-1", "work_orders", &sync, 50, &row).await;
    receive_history(&db, "b-1", &hold).await;
    receive_history(&db, "b-1", &cancel).await;
    materialize(&db).await;
    assert_eq!(wo_status(&db, wo_id).await, "on_hold");
    assert_eq!(audits(&db, wo_id, AUTHOR_NOT_RECEIVED).await, 0);
    assert_eq!(ahead(&db).await, 1, "the cancellation waits for its version");

    let row = with(
        changed(&db, wo_id, &sync, CANCEL).await,
        &[
            ("cancelled_at", json!(now())),
            ("cancel_reason", json!("Travaux reportés")),
        ],
    );
    inbox(&db, "b-2", "work_orders", &sync, 51, &row).await;
    materialize(&db).await;
    assert_eq!(conflict_codes(&db).await, Vec::<String>::new());
    assert_eq!(wo_status(&db, wo_id).await, "cancelled");
    assert_eq!(audits(&db, wo_id, AUTHOR_NOT_RECEIVED).await, 0);
    assert_eq!(ahead(&db).await, 0);
}

/// The work order in one batch, its history in the next: the work is not held back (applied and
/// recorded), and its author is judged when the history arrives: a second audit says it passed, or
/// a review conflict is raised over the applied change.
#[tokio::test]
async fn a_history_received_after_its_work_order_is_judged_when_it_arrives() {
    for genuine in [true, false] {
        let db = setup().await;
        let (wo_id, _) = create_wo_in_progress(&db).await;
        let sync = wo_sync(&db, wo_id).await;
        let actor = if genuine {
            admin_id(&db).await
        } else {
            colleague(&db).await
        };
        let hold = history(&db, wo_id, HOLD, actor).await;
        let row = changed(&db, wo_id, &sync, HOLD).await;
        inbox(&db, "b-page-1", "work_orders", &sync, 50, &row).await;
        materialize(&db).await;
        assert_eq!(wo_status(&db, wo_id).await, "on_hold", "never held back");
        assert_eq!(audits(&db, wo_id, AUTHOR_NOT_RECEIVED).await, 1);

        receive_history(&db, "b-page-2", &hold).await;
        materialize(&db).await;
        assert_eq!(wo_status(&db, wo_id).await, "on_hold");
        assert_eq!(ahead(&db).await, 0, "taken into account");
        assert_eq!(
            count(
                &db,
                "SELECT COUNT(*) FROM wo_state_transition_log WHERE entity_sync_id = ?",
                vec![hold.0.clone().into()],
            )
            .await,
            1,
            "the history is kept"
        );
        let (late, raised) = if genuine {
            (1, Vec::new())
        } else {
            (0, vec![codes::UNAUTHORISED_APPLIED.to_string()])
        };
        assert_eq!(audits(&db, wo_id, AUTHOR_RECEIVED_LATE).await, late);
        assert_eq!(conflict_codes(&db).await, raised);
    }
}

/// A history row speaks once: a later change into the same status that arrives without its own
/// history is recorded, not passed on the earlier author, also after that earlier row was
/// received again (a new snapshot of this PC).
#[tokio::test]
async fn an_earlier_history_never_speaks_for_a_later_change() {
    let db = setup().await;
    let (wo_id, _) = create_wo_in_progress(&db).await;
    let sync = wo_sync(&db, wo_id).await;
    let admin = admin_id(&db).await;
    let hold = history(&db, wo_id, HOLD, admin).await;
    let row = changed(&db, wo_id, &sync, HOLD).await;
    inbox(&db, "b-1", "work_orders", &sync, 50, &row).await;
    receive_history(&db, "b-1", &hold).await;
    materialize(&db).await;
    assert_eq!(wo_status(&db, wo_id).await, "on_hold");
    assert_eq!(audits(&db, wo_id, AUTHOR_NOT_RECEIVED).await, 0);

    set_wo_status(&db, wo_id, "in_progress").await;
    receive_history(&db, "b-2", &hold).await;
    materialize(&db).await;
    assert_eq!(ahead(&db).await, 0, "received again: already taken into account");
    let row = changed(&db, wo_id, &sync, HOLD).await;
    inbox(&db, "b-3", "work_orders", &sync, 51, &row).await;
    materialize(&db).await;
    assert_eq!(wo_status(&db, wo_id).await, "on_hold");
    assert_eq!(
        audits(&db, wo_id, AUTHOR_NOT_RECEIVED).await,
        1,
        "recorded, never silently"
    );
}
