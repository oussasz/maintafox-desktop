//! L5-08c: work-order execution changes received by synchronisation, re-checked against their
//! author with the rights held here now, else when they acted (`wo::execution_actor_sync`), through
//! the real apply path (`sync::row_codec::apply_row`), on the fixtures of the close-out re-checks
//! (`wo::closeout_sync_tests`).

use sea_orm::{ConnectionTrait, DatabaseConnection, DbBackend, Statement, TransactionTrait};
use serde_json::{json, Map, Value};

use super::closeout_gates_tests::{add_task, set_wo_status};
use super::closeout_sync_tests::{conflict_codes, inbox, materialize, received_completed, wo_ready_to_complete};
use super::closeout_tests::tests::{admin_id, create_wo_in_progress, setup};
use crate::auth::scope_tests::{assign, role, user};
use crate::rbac::permissions::OT_EDIT;
use crate::sync::materialize::ApplyOutcome;
use crate::wo::closeout_sync::codes::COMPLETION_GATE;
use crate::wo::execution_actor_sync::{
    codes, ExecutionRight, AUTHOR_NOT_RECEIVED, AUTHOR_RECEIVED_LATE, HISTORY_AHEAD, HISTORY_REFUSED,
};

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

/// `hours` before now, as a sender writes it. Read once for a change and its history row: the
/// commands write one time on both, and two reads can fall on two different seconds.
fn ago(hours: i64) -> String {
    (chrono::Utc::now() - chrono::Duration::hours(hours))
        .format("%Y-%m-%dT%H:%M:%SZ")
        .to_string()
}

/// [`changed`], made at `at`: the work order carries the time of its change, as the commands write
/// it.
async fn changed_at(db: &DatabaseConnection, wo_id: i64, sync: &str, change: Change, at: &str) -> Payload {
    let mut row = with(changed(db, wo_id, sync, change).await, &[("updated_at", json!(at))]);
    match change.1 {
        "completed" => {
            row.insert("mechanically_completed_at".into(), json!(at));
        }
        "cancelled" => {
            row.insert("cancelled_at".into(), json!(at));
            row.insert("cancel_reason".into(), json!("Travaux reportés"));
        }
        _ => {}
    }
    row
}

/// The history rows kept as those of a refused change.
async fn refused(db: &DatabaseConnection) -> i64 {
    count(
        db,
        "SELECT COUNT(*) FROM sync_inbox WHERE apply_status = 'applied' AND rejection_code = ?",
        vec![HISTORY_REFUSED.into()],
    )
    .await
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

    let at = now();
    let start = history_at(&db, wo_id, START, admin, &at).await;
    let row = changed_at(&db, wo_id, &sync, START, &at).await;
    inbox(&db, "b-start", "work_orders", &sync, 50, &row).await;
    receive_history(&db, "b-start", &start).await;
    materialize(&db).await;
    assert_eq!(conflict_codes(&db).await, Vec::<String>::new());
    assert_eq!(wo_status(&db, wo_id).await, "in_progress");
    assert_eq!(audits(&db, wo_id, AUTHOR_NOT_RECEIVED).await, 0, "the start is judged");
    assert_eq!(ahead(&db).await, 0, "its history is taken into account");

    let mut rows = Vec::new();
    let at = now();
    for change in [HOLD, RESUME, HOLD, RESUME, COMPLETE] {
        rows.push(history_at(&db, wo_id, change, admin, &at).await);
    }
    let row = changed_at(&db, wo_id, &sync, COMPLETE, &at).await;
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
        let at = now();
        let forged = history_at(&db, wo_id, change, colleague, &at).await;
        receive_history(&db, "b-forged", &forged).await;
        for _ in 0..2 {
            version += 1;
            let row = changed_at(&db, wo_id, &sync, change, &at).await;
            inbox(&db, "b-forged", "work_orders", &sync, version, &row).await;
            materialize(&db).await;
            assert_eq!(refused(&db).await, 1, "its history stays the one of a refused change");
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
        let row = changed_at(&db, wo_id, &sync, change, &at).await;
        inbox(&db, "b-forged", "work_orders", &sync, version, &row).await;
        materialize(&db).await;
        assert_eq!(wo_status(&db, wo_id).await, after);
        assert_eq!(conflict_codes(&db).await.len(), refusals, "no new refusal");
        assert_eq!(audits(&db, wo_id, AUTHOR_NOT_RECEIVED).await, 0);
        assert_eq!((ahead(&db).await, refused(&db).await), (0, 0));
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
        let in_progress = work_in_progress(&db).await;
        let held = now();
        let hold = history_at(&db, wo_id, HOLD, actor, &held).await;
        receive_history(&db, "b-page-1", &hold).await;
        materialize(&db).await;
        assert_eq!(ahead(&db).await, 1, "its work order is not here yet");
        assert_eq!(wo_status(&db, wo_id).await, "in_progress");

        let row = changed_at(&db, wo_id, &sync, HOLD, &held).await;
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
            assert_eq!(
                work_in_progress(&db).await,
                in_progress,
                "a refused hold is not counted in the figures"
            );
        }
    }
}

async fn work_in_progress(db: &DatabaseConnection) -> i64 {
    crate::analytics::as_of::wo_in_progress_at(db, chrono::Utc::now(), None)
        .await
        .expect("work in progress")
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
    let cancelled_at = now();
    let cancel = history_at(&db, wo_id, CANCEL, admin, &cancelled_at).await;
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

    let row = changed_at(&db, wo_id, &sync, CANCEL, &cancelled_at).await;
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
        let held = now();
        let hold = history_at(&db, wo_id, HOLD, actor, &held).await;
        let row = changed_at(&db, wo_id, &sync, HOLD, &held).await;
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
    let held = ago(2);
    let hold = history_at(&db, wo_id, HOLD, admin, &held).await;
    let row = changed_at(&db, wo_id, &sync, HOLD, &held).await;
    inbox(&db, "b-1", "work_orders", &sync, 50, &row).await;
    receive_history(&db, "b-1", &hold).await;
    materialize(&db).await;
    assert_eq!(wo_status(&db, wo_id).await, "on_hold");
    assert_eq!(audits(&db, wo_id, AUTHOR_NOT_RECEIVED).await, 0);

    set_wo_status(&db, wo_id, "in_progress").await;
    receive_history(&db, "b-2", &hold).await;
    materialize(&db).await;
    assert_eq!(ahead(&db).await, 0, "received again: already taken into account");
    let row = changed_at(&db, wo_id, &sync, HOLD, &ago(1)).await;
    inbox(&db, "b-3", "work_orders", &sync, 51, &row).await;
    materialize(&db).await;
    assert_eq!(wo_status(&db, wo_id).await, "on_hold");
    assert_eq!(
        audits(&db, wo_id, AUTHOR_NOT_RECEIVED).await,
        1,
        "recorded, never silently"
    );
}

/// Two versions of the work order waiting, the history of both applied with the first one: each
/// version is still judged with its own change (the later one is not applied as a change without its
/// history).
#[tokio::test]
async fn the_history_of_a_later_version_applied_with_an_earlier_one_is_kept_for_it() {
    let db = setup().await;
    let (wo_id, _) = create_wo_in_progress(&db).await;
    let sync = wo_sync(&db, wo_id).await;
    let (held, cancelled) = (ago(3), ago(2));
    let hold = history_at(&db, wo_id, HOLD, admin_id(&db).await, &held).await;
    let cancel = history_at(&db, wo_id, CANCEL, colleague(&db).await, &cancelled).await;
    receive_history(&db, "b-1", &hold).await;
    receive_history(&db, "b-1", &cancel).await;

    let first = changed_at(&db, wo_id, &sync, HOLD, &held).await;
    let outcome = apply(&db, "work_orders", &sync, &first).await;
    assert!(matches!(outcome, ApplyOutcome::Applied), "{outcome:?}");
    assert_eq!(ahead(&db).await, 1, "the cancellation waits for its version");

    let second = changed_at(&db, wo_id, &sync, CANCEL, &cancelled).await;
    let outcome = apply(&db, "work_orders", &sync, &second).await;
    assert_eq!(code(&outcome), Some(codes::UNAUTHORISED), "{outcome:?}");
    assert_eq!(wo_status(&db, wo_id).await, "on_hold");
    assert_eq!(audits(&db, wo_id, AUTHOR_NOT_RECEIVED).await, 0);
}

/// Refused, then another change accepted, then "take theirs" on the old conflict: still refused.
#[tokio::test]
async fn a_refused_change_is_refused_again_when_taken_after_another_one_was_accepted() {
    let db = setup().await;
    let (wo_id, sync) = wo_ready_to_complete(&db).await;
    let admin = admin_id(&db).await;
    let (finished, held) = (ago(3), ago(2));
    let forged = history_at(&db, wo_id, COMPLETE, colleague(&db).await, &finished).await;
    receive_history(&db, "b-1", &forged).await;
    let row = changed_at(&db, wo_id, &sync, COMPLETE, &finished).await;
    inbox(&db, "b-1", "work_orders", &sync, 50, &row).await;
    materialize(&db).await;
    assert_eq!(conflict_codes(&db).await, vec![codes::UNAUTHORISED.to_string()]);

    let hold = history_at(&db, wo_id, HOLD, admin, &held).await;
    receive_history(&db, "b-2", &hold).await;
    let row = changed_at(&db, wo_id, &sync, HOLD, &held).await;
    inbox(&db, "b-2", "work_orders", &sync, 51, &row).await;
    materialize(&db).await;
    assert_eq!(wo_status(&db, wo_id).await, "on_hold", "accepted");
    assert_eq!((ahead(&db).await, refused(&db).await), (0, 1));

    set_wo_status(&db, wo_id, "in_progress").await;
    let err = resolve(&db, codes::UNAUTHORISED, admin, "accept_remote")
        .await
        .expect_err("still refused")
        .to_string();
    assert!(err.contains(&forged.0), "refused for its own author: {err}");
    assert_eq!(wo_status(&db, wo_id).await, "in_progress", "nothing written");
    assert_eq!(audits(&db, wo_id, AUTHOR_NOT_RECEIVED).await, 0);
}

/// A work order whose finish by `actor`, made at `at`, was refused here by the completion gate (a
/// mandatory task still open), its history received; the task is then done: (work order, its sync id,
/// the history row of that finish).
async fn finish_refused_by_the_gate(db: &DatabaseConnection, actor: i64, at: &str) -> (i64, String, String) {
    let (wo_id, sync) = wo_ready_to_complete(db).await;
    let task = add_task(db, wo_id, "Remettre le carter", true).await;
    let finish = history_at(db, wo_id, COMPLETE, actor, at).await;
    receive_history(db, "b-gate", &finish).await;
    let row = changed_at(db, wo_id, &sync, COMPLETE, at).await;
    inbox(db, "b-gate", "work_orders", &sync, 50, &row).await;
    materialize(db).await;
    assert_eq!(conflict_codes(db).await, vec![COMPLETION_GATE.to_string()]);
    assert_eq!(
        (ahead(db).await, refused(db).await),
        (1, 0),
        "not refused for its author"
    );
    crate::wo::tasks::complete_task(db, task.id, admin_id(db).await, "ok".into(), None)
        .await
        .expect("task done");
    (wo_id, sync, finish.0)
}

/// A finish refused by the completion gate, then another change accepted, then "take theirs" once the
/// gate passes: still judged against its own author.
#[tokio::test]
async fn a_change_refused_by_a_gate_is_judged_when_taken_after_another_one_was_accepted() {
    let db = setup().await;
    let colleague = colleague(&db).await;
    let (wo_id, sync, forged) = finish_refused_by_the_gate(&db, colleague, &ago(3)).await;
    let admin = admin_id(&db).await;

    let held = ago(2);
    let hold = history_at(&db, wo_id, HOLD, admin, &held).await;
    receive_history(&db, "b-2", &hold).await;
    let row = changed_at(&db, wo_id, &sync, HOLD, &held).await;
    inbox(&db, "b-2", "work_orders", &sync, 51, &row).await;
    materialize(&db).await;
    assert_eq!(wo_status(&db, wo_id).await, "on_hold", "accepted");
    assert_eq!(ahead(&db).await, 0, "the hold came after the refused finish");

    set_wo_status(&db, wo_id, "in_progress").await;
    let err = resolve(&db, COMPLETION_GATE, admin, "accept_remote")
        .await
        .expect_err("refused for its author")
        .to_string();
    assert!(err.contains(&forged), "judged with its own history: {err}");
    assert_eq!(wo_status(&db, wo_id).await, "in_progress", "nothing written");
    assert_eq!(audits(&db, wo_id, AUTHOR_NOT_RECEIVED).await, 0);
}

/// A finish refused by the completion gate never speaks for the finish someone else made, received
/// before its own history: that one is recorded, then judged against its own author.
#[tokio::test]
async fn a_finish_refused_by_a_gate_never_speaks_for_the_one_of_someone_else() {
    for genuine in [true, false] {
        let db = setup().await;
        let (admin, colleague) = (admin_id(&db).await, colleague(&db).await);
        let (first, second) = if genuine {
            (colleague, admin)
        } else {
            (admin, colleague)
        };
        let (wo_id, sync, _) = finish_refused_by_the_gate(&db, first, &ago(3)).await;
        let finished = ago(2);
        let finish = history_at(&db, wo_id, COMPLETE, second, &finished).await;
        let row = changed_at(&db, wo_id, &sync, COMPLETE, &finished).await;
        inbox(&db, "b-2", "work_orders", &sync, 51, &row).await;
        materialize(&db).await;
        assert_eq!(wo_status(&db, wo_id).await, "completed", "genuine: {genuine}");
        assert_eq!(conflict_codes(&db).await.len(), 1, "genuine: {genuine}, no new refusal");
        assert_eq!(audits(&db, wo_id, AUTHOR_NOT_RECEIVED).await, 1, "genuine: {genuine}");

        receive_history(&db, "b-3", &finish).await;
        materialize(&db).await;
        let mut expected = vec![COMPLETION_GATE.to_string()];
        if !genuine {
            expected.push(codes::UNAUTHORISED_APPLIED.to_string());
        }
        assert_eq!(conflict_codes(&db).await, expected, "genuine: {genuine}");
        assert_eq!(
            audits(&db, wo_id, AUTHOR_RECEIVED_LATE).await,
            i64::from(genuine),
            "genuine: {genuine}"
        );
    }
}

/// A finish already taken into account, its work order reopened since, never speaks for a later finish
/// that reuses its time.
#[tokio::test]
async fn a_finish_settled_before_a_reopening_never_speaks_for_a_later_one() {
    let db = setup().await;
    let admin = admin_id(&db).await;
    let (wo_id, sync) = wo_ready_to_complete(&db).await;
    let finished = ago(3);
    let finish = history_at(&db, wo_id, COMPLETE, admin, &finished).await;
    receive_history(&db, "b-1", &finish).await;
    let row = changed_at(&db, wo_id, &sync, COMPLETE, &finished).await;
    inbox(&db, "b-1", "work_orders", &sync, 50, &row).await;
    materialize(&db).await;
    assert_eq!(wo_status(&db, wo_id).await, "completed");
    assert_eq!(audits(&db, wo_id, AUTHOR_NOT_RECEIVED).await, 0);

    exec(
        &db,
        "INSERT INTO wo_state_transition_log (wo_id, from_status, to_status, action, actor_id, acted_at) \
         VALUES (?, 'completed', 'in_progress', 'reopen', ?, ?)",
        vec![wo_id.into(), admin.into(), ago(2).into()],
    )
    .await;
    set_wo_status(&db, wo_id, "in_progress").await;
    let row = with(
        changed_at(&db, wo_id, &sync, COMPLETE, &finished).await,
        &[("updated_at", json!(ago(1)))],
    );
    inbox(&db, "b-2", "work_orders", &sync, 51, &row).await;
    materialize(&db).await;
    assert_eq!(wo_status(&db, wo_id).await, "completed");
    assert_eq!(
        audits(&db, wo_id, AUTHOR_NOT_RECEIVED).await,
        1,
        "recorded, never silently"
    );
}

/// A hold has no time of its own on the work order: its history, no longer waiting (another change was
/// accepted since), still speaks for the version dated at its moment, and for no other.
#[tokio::test]
async fn a_hold_taken_again_is_judged_with_the_history_of_its_moment() {
    for own_version in [true, false] {
        let db = setup().await;
        let (wo_id, _) = create_wo_in_progress(&db).await;
        let sync = wo_sync(&db, wo_id).await;
        let held = ago(3);
        let hold = history_at(&db, wo_id, HOLD, colleague(&db).await, &held).await;
        receive_history(&db, "b-1", &hold).await;
        materialize(&db).await;
        exec(
            &db,
            "UPDATE sync_inbox SET rejection_code = NULL WHERE rejection_code = ?",
            vec![HISTORY_AHEAD.into()],
        )
        .await;
        let at = if own_version { held } else { ago(2) };
        let row = changed_at(&db, wo_id, &sync, HOLD, &at).await;
        let outcome = apply(&db, "work_orders", &sync, &row).await;
        assert_eq!(
            code(&outcome),
            own_version.then_some(codes::UNAUTHORISED),
            "own version: {own_version}, {outcome:?}"
        );
        assert_eq!(
            audits(&db, wo_id, AUTHOR_NOT_RECEIVED).await,
            i64::from(!own_version),
            "own version: {own_version}"
        );
    }
}

async fn resolve(
    db: &DatabaseConnection,
    conflict_type: &str,
    user_id: i64,
    action: &str,
) -> crate::errors::AppResult<crate::sync::domain::SyncConflictRecord> {
    let of = |column: &str| format!("SELECT {column} FROM sync_conflicts WHERE conflict_type = ? ORDER BY id LIMIT 1");
    crate::sync::queries::resolve_sync_conflict(
        db,
        user_id,
        crate::sync::domain::ResolveSyncConflictInput {
            conflict_id: count(db, &of("id"), vec![conflict_type.into()]).await,
            expected_row_version: count(db, &of("row_version"), vec![conflict_type.into()]).await,
            action: action.into(),
            resolution_note: Some("Vérifié sur place avec le chef d'équipe".into()),
            lock_checked_on_site: false,
            other_lock_reports: Vec::new(),
        },
    )
    .await
}

/// A refused finish and a genuine one, both histories here: each version is judged with the finish
/// it carries (its own completion time), whichever is the latest. The genuine one received without
/// its history is not refused in the name of the other: applied and recorded.
#[tokio::test]
async fn a_finish_is_judged_with_the_history_of_its_own_time() {
    for with_history in [true, false] {
        let db = setup().await;
        let (forged_at, genuine_at) = (ago(3), ago(2));
        let (wo_id, sync) = wo_ready_to_complete(&db).await;
        let forged = history_at(&db, wo_id, COMPLETE, colleague(&db).await, &forged_at).await;
        receive_history(&db, "b-1", &forged).await;
        if with_history {
            let genuine = history_at(&db, wo_id, COMPLETE, admin_id(&db).await, &genuine_at).await;
            receive_history(&db, "b-1", &genuine).await;
        }
        let row = changed_at(&db, wo_id, &sync, COMPLETE, &forged_at).await;
        inbox(&db, "b-2", "work_orders", &sync, 50, &row).await;
        materialize(&db).await;
        assert_eq!(conflict_codes(&db).await, vec![codes::UNAUTHORISED.to_string()]);
        assert_eq!(wo_status(&db, wo_id).await, "in_progress");

        let row = changed_at(&db, wo_id, &sync, COMPLETE, &genuine_at).await;
        inbox(&db, "b-3", "work_orders", &sync, 51, &row).await;
        materialize(&db).await;
        assert_eq!(conflict_codes(&db).await.len(), 1, "no new refusal");
        assert_eq!(wo_status(&db, wo_id).await, "completed");
        assert_eq!(
            audits(&db, wo_id, AUTHOR_NOT_RECEIVED).await,
            i64::from(!with_history),
            "with its history: {with_history}"
        );
        assert_eq!(refused(&db).await, 1, "the refused one keeps its mark");
    }
}

/// The status decides what is asked, not the word of the row: a word that never leads to it is
/// refused, one this version does not know is judged by the status.
#[tokio::test]
async fn the_word_of_a_history_row_never_replaces_its_status() {
    for (action, genuine, applied) in [
        ("reopen", true, false),
        ("finish_remote", true, true),
        ("finish_remote", false, false),
    ] {
        let db = setup().await;
        let (wo_id, sync) = wo_ready_to_complete(&db).await;
        let actor = if genuine {
            admin_id(&db).await
        } else {
            colleague(&db).await
        };
        let change = ("in_progress", "completed", action);
        let at = ago(1);
        let row = history_at(&db, wo_id, change, actor, &at).await;
        receive_history(&db, "b-1", &row).await;
        let row = changed_at(&db, wo_id, &sync, change, &at).await;
        inbox(&db, "b-1", "work_orders", &sync, 50, &row).await;
        materialize(&db).await;
        let (status, conflicts) = if applied {
            ("completed", Vec::new())
        } else {
            ("in_progress", vec![codes::UNAUTHORISED.to_string()])
        };
        assert_eq!(conflict_codes(&db).await, conflicts, "{action}, genuine: {genuine}");
        assert_eq!(wo_status(&db, wo_id).await, status, "{action}, genuine: {genuine}");
        assert_eq!(audits(&db, wo_id, AUTHOR_NOT_RECEIVED).await, 0);
    }
}

/// A late history row judged when it arrives does not wait for another change, even when the work
/// order moved on since; one that asks nothing of its author (a hold made for a permit) says nothing.
#[tokio::test]
async fn a_late_history_is_judged_once_and_only_when_it_has_a_rule() {
    let db = setup().await;
    let (wo_id, _) = create_wo_in_progress(&db).await;
    let sync = wo_sync(&db, wo_id).await;
    let row = changed_at(&db, wo_id, &sync, HOLD, &ago(3)).await;
    inbox(&db, "b-1", "work_orders", &sync, 50, &row).await;
    let cancelled = ago(2);
    let cancel = history_at(&db, wo_id, CANCEL, admin_id(&db).await, &cancelled).await;
    receive_history(&db, "b-2", &cancel).await;
    materialize(&db).await;
    let row = changed_at(&db, wo_id, &sync, CANCEL, &cancelled).await;
    inbox(&db, "b-2", "work_orders", &sync, 51, &row).await;
    materialize(&db).await;
    assert_eq!(wo_status(&db, wo_id).await, "cancelled");
    assert_eq!(audits(&db, wo_id, AUTHOR_NOT_RECEIVED).await, 1, "the hold");

    let by_permit = history_at(&db, wo_id, HOLD, colleague(&db).await, &ago(4)).await;
    let by_permit = (
        by_permit.0,
        with(
            by_permit.1,
            &[("reason_code", json!(crate::wo::execution::PERMIT_ENDED_DELAY_REASON))],
        ),
    );
    receive_history(&db, "b-3", &by_permit).await;
    materialize(&db).await;
    assert_eq!(audits(&db, wo_id, AUTHOR_RECEIVED_LATE).await, 0, "no author to check");
    assert_eq!(conflict_codes(&db).await, Vec::<String>::new());
    assert_eq!(ahead(&db).await, 0);

    let outsider = i64::from(user(&db, "outsider").await);
    let late = history_at(&db, wo_id, HOLD, outsider, &ago(4)).await;
    receive_history(&db, "b-4", &late).await;
    materialize(&db).await;
    assert_eq!(conflict_codes(&db).await, vec![codes::UNAUTHORISED_APPLIED.to_string()]);
    assert_eq!(ahead(&db).await, 0, "judged: it waits for nothing");
}

/// A change applied without its history is still reviewed when that history is dated after it (the
/// sender's clock), or is followed by a row leaving the status; a genuine one raises nothing.
#[tokio::test]
async fn an_unauthored_change_is_reviewed_whatever_its_history_says_of_the_time() {
    for (left_since, genuine) in [(false, false), (false, true), (true, false), (true, true)] {
        let db = setup().await;
        let (wo_id, _) = create_wo_in_progress(&db).await;
        let sync = wo_sync(&db, wo_id).await;
        let admin = admin_id(&db).await;
        let actor = if genuine { admin } else { colleague(&db).await };
        let row = changed_at(&db, wo_id, &sync, HOLD, &ago(2)).await;
        if left_since {
            let hold = history_at(&db, wo_id, HOLD, actor, &ago(4)).await;
            let resume = history_at(&db, wo_id, RESUME, admin, &ago(3)).await;
            receive_history(&db, "b-1", &hold).await;
            receive_history(&db, "b-1", &resume).await;
            materialize(&db).await;
            inbox(&db, "b-2", "work_orders", &sync, 50, &row).await;
        } else {
            inbox(&db, "b-1", "work_orders", &sync, 50, &row).await;
            materialize(&db).await;
            let hold = history_at(&db, wo_id, HOLD, actor, &ago(1)).await;
            receive_history(&db, "b-2", &hold).await;
        }
        materialize(&db).await;
        let case = format!("left since: {left_since}, genuine: {genuine}");
        assert_eq!(wo_status(&db, wo_id).await, "on_hold", "{case}");
        assert_eq!(audits(&db, wo_id, AUTHOR_NOT_RECEIVED).await, 1, "{case}");
        assert_eq!(audits(&db, wo_id, AUTHOR_RECEIVED_LATE).await, 0, "not certain: {case}");
        let raised = if genuine {
            Vec::new()
        } else {
            vec![codes::UNAUTHORISED_APPLIED.to_string()]
        };
        assert_eq!(conflict_codes(&db).await, raised, "{case}");
    }
}

// ── Rights that ended since (CMMS Advisor decision of 2026-12-22) ──

/// The assignee of the work order, holding `ot.edit` plant-wide by one role: (user, role).
async fn technician(db: &DatabaseConnection, wo_id: i64) -> (i64, i64) {
    let id = user(db, "technician").await;
    let editor = role(db, "l5_08c_technician", &[OT_EDIT]).await;
    assign(db, id, editor, "tenant", None).await;
    assign_to(db, wo_id, i64::from(id)).await;
    (i64::from(id), editor)
}

async fn withdraw(db: &DatabaseConnection, user_id: i64, at: &str) {
    exec(
        db,
        "UPDATE user_scope_assignments SET deleted_at = ? WHERE user_id = ?",
        vec![at.into(), user_id.into()],
    )
    .await;
}

async fn disable(db: &DatabaseConnection, user_id: i64, at: &str) {
    exec(
        db,
        "UPDATE user_accounts SET is_active = 0, updated_at = ? WHERE id = ?",
        vec![at.into(), user_id.into()],
    )
    .await;
    exec(
        db,
        "INSERT INTO admin_change_events (action, target_user_id, acted_at, apply_result) \
         VALUES ('user_deactivated', ?, ?, 'applied')",
        vec![user_id.into(), at.into()],
    )
    .await;
}

/// `ot.edit` taken off the role itself.
async fn take_off_role(db: &DatabaseConnection, role_id: i64, at: &str) {
    exec(
        db,
        "DELETE FROM role_permissions WHERE role_id = ?",
        vec![role_id.into()],
    )
    .await;
    exec(
        db,
        "INSERT INTO admin_change_events (action, target_role_id, acted_at, diff_json, apply_result) \
         VALUES ('role_updated', ?, ?, ?, 'applied')",
        vec![
            role_id.into(),
            at.into(),
            json!({ "permissions_added": [], "permissions_removed": [OT_EDIT] })
                .to_string()
                .into(),
        ],
    )
    .await;
}

/// The person carries the work order out by their crew only, left at `at`.
async fn move_crew(db: &DatabaseConnection, wo_id: i64, user_id: i64, at: &str) {
    for sql in [
        "INSERT INTO teams (entity_sync_id, code, name, team_type, status, created_at, updated_at) \
         VALUES ('l5-08c-team', 'L508C', 'Équipe Nord', 'maintenance', 'active', datetime('now'), datetime('now'))",
        "INSERT INTO personnel (entity_sync_id, employee_code, full_name, availability_status) \
         VALUES ('l5-08c-card', 'L508C', 'Technicien', 'available')",
        "UPDATE work_orders SET primary_responsible_id = NULL, planner_id = NULL, \
         assigned_team_id = (SELECT id FROM teams WHERE entity_sync_id = 'l5-08c-team')",
    ] {
        exec(db, sql, vec![]).await;
    }
    exec(
        db,
        "UPDATE user_accounts SET personnel_id = (SELECT id FROM personnel WHERE entity_sync_id = 'l5-08c-card') \
         WHERE id = ?",
        vec![user_id.into()],
    )
    .await;
    exec(
        db,
        "INSERT INTO personnel_team_assignments (personnel_id, team_id, role_code, allocation_percent, is_lead, \
         valid_from, valid_to) SELECT u.personnel_id, w.assigned_team_id, 'member', 100.0, 0, '2020-01-01T00:00:00Z', ? \
           FROM user_accounts u, work_orders w WHERE u.id = ? AND w.id = ?",
        vec![at.into(), user_id.into(), wo_id.into()],
    )
    .await;
}

/// What the only conflict says of its author's right.
async fn right_of_conflict(db: &DatabaseConnection, conflict_type: &str) -> Option<ExecutionRight> {
    let detail = text(
        db,
        "SELECT detail_message FROM sync_conflicts WHERE conflict_type = ?",
        vec![conflict_type.into()],
    )
    .await;
    ExecutionRight::of(conflict_type, detail.as_deref())
}

/// The table of the decision: a hold made two hours ago by someone whose right ended one hour ago is
/// applied, recorded and raised once for review; ended three hours ago, or never held, it is
/// refused, the reason saying which.
#[tokio::test]
async fn a_change_made_while_its_author_had_the_right_is_applied_and_reviewed() {
    for what in ["withdrawn", "role", "crew", "account", "never"] {
        for ended_since in [true, false] {
            if what == "never" && ended_since {
                continue;
            }
            let case = format!("{what}, ended since: {ended_since}");
            let db = setup().await;
            let (wo_id, _) = create_wo_in_progress(&db).await;
            let sync = wo_sync(&db, wo_id).await;
            let (tech, editor) = technician(&db, wo_id).await;
            let end = ago(if ended_since { 1 } else { 3 });
            let expected = match what {
                "withdrawn" => {
                    withdraw(&db, tech, &end).await;
                    "role"
                }
                "role" => {
                    take_off_role(&db, editor, &end).await;
                    "role"
                }
                "crew" => {
                    move_crew(&db, wo_id, tech, &end).await;
                    "crew"
                }
                "account" => {
                    disable(&db, tech, &end).await;
                    "account"
                }
                _ => {
                    exec(
                        &db,
                        "DELETE FROM user_scope_assignments WHERE user_id = ?",
                        vec![tech.into()],
                    )
                    .await;
                    "never"
                }
            };
            let at = ago(2);
            let hold = history_at(&db, wo_id, HOLD, tech, &at).await;
            receive_history(&db, "b-1", &hold).await;
            let row = changed_at(&db, wo_id, &sync, HOLD, &at).await;
            inbox(&db, "b-1", "work_orders", &sync, 50, &row).await;
            materialize(&db).await;

            let (status, conflict) = if ended_since {
                ("on_hold", codes::RIGHT_ENDED_SINCE)
            } else {
                ("in_progress", codes::UNAUTHORISED)
            };
            assert_eq!(conflict_codes(&db).await, vec![conflict.to_string()], "{case}");
            assert_eq!(wo_status(&db, wo_id).await, status, "{case}");
            assert_eq!(
                audits(&db, wo_id, codes::RIGHT_ENDED_SINCE).await,
                i64::from(ended_since),
                "{case}"
            );
            let right = right_of_conflict(&db, conflict).await.expect("what ended");
            assert_eq!(right.author, "technician", "{case}");
            assert_eq!(right.acted_at, at, "{case}");
            assert_eq!(right.ended, expected, "{case}");
            assert_eq!(right.ended_at, (what != "never").then_some(end), "{case}");
            assert_eq!(right.before, !ended_since, "{case}");
        }
    }
}

/// A hold dated in the future is judged now, never later: a right that ended an hour ago does not
/// cover it. A time that cannot be read is refused with the rights held now.
#[tokio::test]
async fn a_change_dated_in_the_future_or_without_a_time_is_not_covered_by_an_ended_right() {
    let tomorrow = ago(-24);
    for at in [tomorrow.as_str(), "hier"] {
        let db = setup().await;
        let (wo_id, _) = create_wo_in_progress(&db).await;
        let sync = wo_sync(&db, wo_id).await;
        let (tech, _) = technician(&db, wo_id).await;
        withdraw(&db, tech, &ago(1)).await;
        let hold = history_at(&db, wo_id, HOLD, tech, at).await;
        receive_history(&db, "b-1", &hold).await;
        let row = changed(&db, wo_id, &sync, HOLD).await;
        inbox(&db, "b-1", "work_orders", &sync, 50, &row).await;
        materialize(&db).await;
        assert_eq!(conflict_codes(&db).await, vec![codes::UNAUTHORISED.to_string()], "{at}");
        assert_eq!(wo_status(&db, wo_id).await, "in_progress", "{at}");
    }
}

/// While a right of the author is still waiting in the inbox, the change waits: it is not judged at
/// its own time yet.
#[tokio::test]
async fn a_change_waits_for_the_rights_still_arriving() {
    let db = setup().await;
    let (wo_id, _) = create_wo_in_progress(&db).await;
    let sync = wo_sync(&db, wo_id).await;
    let (tech, _) = technician(&db, wo_id).await;
    let assignment = text(
        &db,
        "SELECT entity_sync_id FROM user_scope_assignments WHERE user_id = ?",
        vec![tech.into()],
    )
    .await
    .expect("assignment");
    let row = wire(&db, "user_scope_assignments", &assignment).await;
    exec(
        &db,
        "DELETE FROM user_scope_assignments WHERE user_id = ?",
        vec![tech.into()],
    )
    .await;
    inbox(&db, "b-1", "user_scope_assignments", &assignment, 1, &row).await;
    let held = ago(1);
    let hold = history_at(&db, wo_id, HOLD, tech, &held).await;
    receive_history(&db, "b-1", &hold).await;
    let row = changed_at(&db, wo_id, &sync, HOLD, &held).await;
    let outcome = apply(&db, "work_orders", &sync, &row).await;
    assert!(matches!(outcome, ApplyOutcome::Deferred { .. }), "{outcome:?}");
    assert_eq!(conflict_codes(&db).await, Vec::<String>::new());
}

/// The same table for a history received after its change: ended since, one review and its audit;
/// ended before, the review of a change already applied. Nothing is undone.
#[tokio::test]
async fn a_late_history_is_judged_at_the_time_of_its_change() {
    for ended_since in [true, false] {
        let db = setup().await;
        let (wo_id, _) = create_wo_in_progress(&db).await;
        let sync = wo_sync(&db, wo_id).await;
        let (tech, _) = technician(&db, wo_id).await;
        withdraw(&db, tech, &ago(if ended_since { 1 } else { 3 })).await;
        let held = ago(2);
        let hold = history_at(&db, wo_id, HOLD, tech, &held).await;
        let row = changed_at(&db, wo_id, &sync, HOLD, &held).await;
        inbox(&db, "b-1", "work_orders", &sync, 50, &row).await;
        materialize(&db).await;
        receive_history(&db, "b-2", &hold).await;
        materialize(&db).await;
        assert_eq!(wo_status(&db, wo_id).await, "on_hold");
        let conflict = if ended_since {
            codes::RIGHT_ENDED_SINCE
        } else {
            codes::UNAUTHORISED_APPLIED
        };
        assert_eq!(conflict_codes(&db).await, vec![conflict.to_string()]);
        assert_eq!(
            audits(&db, wo_id, codes::RIGHT_ENDED_SINCE).await,
            i64::from(ended_since)
        );
        assert_eq!(audits(&db, wo_id, AUTHOR_RECEIVED_LATE).await, 0);
        assert_eq!(ahead(&db).await, 0);
    }
}

/// The review of a change applied because its right ended since is settled by someone else than its
/// author, and only dismissed or escalated.
#[tokio::test]
async fn the_author_does_not_settle_the_review_of_their_own_change() {
    let db = setup().await;
    let (wo_id, _) = create_wo_in_progress(&db).await;
    let sync = wo_sync(&db, wo_id).await;
    let (tech, _) = technician(&db, wo_id).await;
    withdraw(&db, tech, &ago(1)).await;
    let held = ago(2);
    let hold = history_at(&db, wo_id, HOLD, tech, &held).await;
    receive_history(&db, "b-1", &hold).await;
    let row = changed_at(&db, wo_id, &sync, HOLD, &held).await;
    inbox(&db, "b-1", "work_orders", &sync, 50, &row).await;
    materialize(&db).await;
    let admin = admin_id(&db).await;
    for (who, action, gate) in [
        (tech, "dismiss", "GATE_SYNC_CONFLICT_OWN_ACTION"),
        (tech, "escalate", "GATE_SYNC_CONFLICT_OWN_ACTION"),
        (admin, "accept_remote", "GATE_SYNC_CONFLICT_REVIEW_ONLY"),
    ] {
        let err = resolve(&db, codes::RIGHT_ENDED_SINCE, who, action)
            .await
            .expect_err(action)
            .to_string();
        assert!(err.contains(gate), "{action}: {err}");
    }
    let settled = resolve(&db, codes::RIGHT_ENDED_SINCE, admin, "dismiss")
        .await
        .expect("dismissed by someone else");
    assert_eq!(settled.status, "dismissed");
    assert_eq!(settled.execution_right.map(|r| r.ended), Some("role".to_string()));
}

/// The same for a change already applied whose author did not have the right.
#[tokio::test]
async fn the_author_without_the_right_does_not_settle_the_review_of_their_applied_change() {
    let db = setup().await;
    let (wo_id, _) = create_wo_in_progress(&db).await;
    let sync = wo_sync(&db, wo_id).await;
    let colleague = colleague(&db).await;
    let held = ago(2);
    let hold = history_at(&db, wo_id, HOLD, colleague, &held).await;
    let row = changed_at(&db, wo_id, &sync, HOLD, &held).await;
    inbox(&db, "b-1", "work_orders", &sync, 50, &row).await;
    materialize(&db).await;
    receive_history(&db, "b-2", &hold).await;
    materialize(&db).await;
    assert_eq!(conflict_codes(&db).await, vec![codes::UNAUTHORISED_APPLIED.to_string()]);
    for action in ["dismiss", "escalate"] {
        let err = resolve(&db, codes::UNAUTHORISED_APPLIED, colleague, action)
            .await
            .expect_err(action)
            .to_string();
        assert!(err.contains("GATE_SYNC_CONFLICT_OWN_ACTION"), "{action}: {err}");
    }
    let admin = admin_id(&db).await;
    let settled = resolve(&db, codes::UNAUTHORISED_APPLIED, admin, "dismiss")
        .await
        .expect("dismissed by someone else");
    assert_eq!(settled.status, "dismissed");
}

/// A task result made before its author lost the right is applied with its audit, no review.
#[tokio::test]
async fn a_task_result_made_while_its_author_had_the_right_is_applied_and_recorded() {
    for ended_since in [true, false] {
        let db = setup().await;
        let (wo_id, _) = create_wo_in_progress(&db).await;
        let (tech, _) = technician(&db, wo_id).await;
        withdraw(&db, tech, &ago(if ended_since { 1 } else { 3 })).await;
        let task = add_task(&db, wo_id, "Check the guard", true).await;
        let of = |table: &str| format!("SELECT entity_sync_id FROM {table} WHERE id = ?");
        let tsync = text(&db, &of("work_order_tasks"), vec![task.id.into()])
            .await
            .expect("task sync id");
        let by = text(&db, &of("user_accounts"), vec![tech.into()])
            .await
            .expect("author sync id");
        let result = with(
            wire(&db, "work_order_tasks", &tsync).await,
            &[
                ("is_completed", json!(1)),
                ("result_code", json!("ok")),
                ("completed_at", json!(ago(2))),
                ("completed_by_sync_id", json!(by)),
            ],
        );
        let outcome = apply(&db, "work_order_tasks", &tsync, &result).await;
        let refused = (!ended_since).then_some(codes::UNAUTHORISED);
        assert_eq!(code(&outcome), refused, "{outcome:?}");
        assert_eq!(
            audits(&db, wo_id, codes::RIGHT_ENDED_SINCE).await,
            i64::from(ended_since)
        );
        assert_eq!(conflict_codes(&db).await, Vec::<String>::new(), "no review item");
    }
}
