//! A start, resume, pause or finish made offline that the server does not accept (`wo::refused_start`): two
//! devices and the in-process server (`sync::test_support`), through the real capture, outbox,
//! exchange and apply. The sweeps are called as the worker does after each exchange (the phone's only
//! runs by itself on Android).

use sea_orm::DatabaseConnection;

use super::closeout_tests::tests::{admin_id, seed_rams_for_complete, seed_test_equipment};
use crate::auth::scope_tests::{assign, role, user};
use crate::errors::AppError;
use crate::rbac::permissions::OT_EDIT;
use crate::sync::domain::ResolveSyncConflictInput;
use crate::sync::queries::{get_sync_state_summary, resolve_sync_conflict};
use crate::sync::test_support::{exec, scalar_i64, scalar_opt_text, started_device_db, TestServer};
use crate::wo::closeout::{update_wo_rca_by, UpdateWoRcaInput};
use crate::wo::domain::{WoCancelInput, WoCreateInput};
use crate::wo::execution::{
    self, WoAssignInput, WoMechCompleteInput, WoPauseInput, WoPlanInput, WoResumeInput, WoStartInput,
};
use crate::wo::execution_actor_sync::{
    codes::{RESUME_NOT_ACCEPTED, START_NOT_ACCEPTED},
    ExecutionRight,
};
use crate::wo::labor::{add_labor_entry, AddLaborInput};
use crate::wo::queries;
use crate::wo::refused_start::{
    mark_read, notices_of, phone_sweep, review_sweep, PhoneSweepReport, RefusedAction, RefusedChange,
    ReviewSweepReport, Situation,
};
use crate::wo::workflow::actions::mark_ready::{mark_wo_ready, WoMarkReadyInput};
use crate::wo::workflow::actions::submit::{submit_wo, WoSubmitInput};

fn ago(minutes: i64) -> String {
    (chrono::Utc::now() - chrono::Duration::minutes(minutes))
        .format("%Y-%m-%dT%H:%M:%SZ")
        .to_string()
}

/// A work order ready to start, assigned to the administrator.
async fn ready_order(db: &DatabaseConnection) -> i64 {
    seed_test_equipment(db).await;
    let actor_id = admin_id(db).await;
    let wo = queries::create_work_order(
        db,
        WoCreateInput {
            type_code: "corrective".into(),
            equipment_id: Some(1),
            location_id: None,
            source_di_id: None,
            source_inspection_anomaly_id: None,
            source_ram_ishikawa_diagram_id: None,
            source_ishikawa_flow_node_id: None,
            source_rca_cause_text: None,
            entity_id: None,
            planner_id: None,
            urgency_code: Some("normal".into()),
            subtype_code: None,
            title: "Replace the belt".into(),
            description: Some("First instructions".into()),
            notes: None,
            planned_start: None,
            planned_end: None,
            shift: None,
            expected_duration_hours: Some(8.0),
            creator_id: actor_id,
            requires_permit: None,
        },
    )
    .await
    .expect("create");
    let wo_id = wo.id;
    let wo = submit_wo(
        db,
        WoSubmitInput {
            wo_id,
            actor_id,
            expected_row_version: wo.row_version,
        },
    )
    .await
    .expect("submit");
    let wo = execution::plan_wo(
        db,
        WoPlanInput {
            wo_id,
            actor_id,
            expected_row_version: wo.row_version,
            planner_id: Some(actor_id),
            planned_start: Some("2026-04-10T08:00:00Z".to_string()),
            planned_end: Some("2026-04-10T16:00:00Z".to_string()),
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
    .expect("plan");
    let wo = execution::assign_wo(
        db,
        WoAssignInput {
            wo_id,
            actor_id,
            expected_row_version: wo.row_version,
            assigned_team_id: None,
            primary_responsible_id: Some(actor_id),
            scheduled_at: None,
            override_reason: "test".to_string(),
        },
    )
    .await
    .expect("assign");
    mark_wo_ready(
        db,
        WoMarkReadyInput {
            wo_id,
            actor_id,
            expected_row_version: wo.row_version,
        },
    )
    .await
    .expect("ready");
    wo_id
}

struct Plant {
    phone: DatabaseConnection,
    pc: DatabaseConnection,
    server: TestServer,
    /// The order on the phone, and on the PC.
    wo: i64,
    wo_pc: i64,
}

/// The same ready order on a phone and a PC, assigned to `assignee` (a login made on the phone with
/// the right to carry out work orders) or to the administrator.
async fn plant(assignee: Option<&str>) -> Plant {
    let phone = started_device_db().await;
    let pc = started_device_db().await;
    let mut server = TestServer::new();
    let wo = ready_order(&phone).await;
    if let Some(name) = assignee {
        let id = user(&phone, name).await;
        let editor = role(&phone, "refused_start_editor", &[OT_EDIT]).await;
        assign(&phone, id, editor, "tenant", None).await;
        // Given by the administrator, as the application writes it: a PC refuses a right given by nobody
        // (`sync::grant_check`), and would then refuse what this person does.
        let admin = admin_id(&phone).await;
        for given in [
            "UPDATE role_permissions SET granted_by_id = ? WHERE role_id = ?",
            "UPDATE user_scope_assignments SET assigned_by_id = ? WHERE role_id = ?",
        ] {
            exec(&phone, given, vec![admin.into(), editor.into()]).await;
        }
        exec(
            &phone,
            "UPDATE work_orders SET primary_responsible_id = ?, planner_id = NULL WHERE id = ?",
            vec![i64::from(id).into(), wo.into()],
        )
        .await;
    }
    user(&phone, "samir").await;
    // Prepared long before the starts, which the tests date back.
    exec(
        &phone,
        "UPDATE work_orders SET updated_at = ? WHERE id = ?",
        vec![ago(600).into(), wo.into()],
    )
    .await;
    server.exchange("PHONE", &phone).await;
    server.exchange("PC", &pc).await;
    let sync = scalar_opt_text(
        &phone,
        "SELECT entity_sync_id FROM work_orders WHERE id = ?",
        vec![wo.into()],
    )
    .await
    .expect("sync id");
    let wo_pc = scalar_i64(
        &pc,
        "SELECT id FROM work_orders WHERE entity_sync_id = ?",
        vec![sync.into()],
    )
    .await;
    assert_eq!(status(&pc, wo_pc).await, "ready");
    Plant {
        phone,
        pc,
        server,
        wo,
        wo_pc,
    }
}

async fn status(db: &DatabaseConnection, wo_id: i64) -> String {
    scalar_opt_text(
        db,
        "SELECT s.code FROM work_orders w JOIN work_order_statuses s ON s.id = w.status_id WHERE w.id = ?",
        vec![wo_id.into()],
    )
    .await
    .expect("status")
}

async fn row_version(db: &DatabaseConnection, wo_id: i64) -> i64 {
    scalar_i64(
        db,
        "SELECT row_version FROM work_orders WHERE id = ?",
        vec![wo_id.into()],
    )
    .await
}

async fn user_id(db: &DatabaseConnection, name: &str) -> i64 {
    scalar_i64(db, "SELECT id FROM user_accounts WHERE username = ?", vec![name.into()]).await
}

/// The start as `actor_id` makes it `minutes` ago (the clock of the services cannot be set).
async fn start(db: &DatabaseConnection, wo_id: i64, actor_id: i64, minutes: i64) -> String {
    execution::start_wo(
        db,
        WoStartInput {
            wo_id,
            actor_id,
            expected_row_version: row_version(db, wo_id).await,
            paper_permit_confirmed: false,
        },
    )
    .await
    .expect("start");
    let at = ago(minutes);
    exec(
        db,
        "UPDATE wo_state_transition_log SET acted_at = ? \
          WHERE id = (SELECT MAX(id) FROM wo_state_transition_log WHERE wo_id = ? AND action = 'start')",
        vec![at.clone().into(), wo_id.into()],
    )
    .await;
    exec(
        db,
        "UPDATE work_orders SET actual_start = ?1, updated_at = ?1 WHERE id = ?2",
        vec![at.clone().into(), wo_id.into()],
    )
    .await;
    at
}

/// Dates back the last change of the order (`action`), with the order and the end of the wait written
/// with it.
async fn date_back(db: &DatabaseConnection, wo_id: i64, action: &str, minutes: i64) -> String {
    let at = ago(minutes);
    exec(
        db,
        "UPDATE work_order_delay_segments SET ended_at = ?1 \
          WHERE work_order_id = ?2 AND ended_at = (SELECT acted_at FROM wo_state_transition_log \
            WHERE id = (SELECT MAX(id) FROM wo_state_transition_log WHERE wo_id = ?2 AND action = ?3))",
        vec![at.clone().into(), wo_id.into(), action.to_string().into()],
    )
    .await;
    exec(
        db,
        "UPDATE wo_state_transition_log SET acted_at = ?1 \
          WHERE id = (SELECT MAX(id) FROM wo_state_transition_log WHERE wo_id = ?2 AND action = ?3)",
        vec![at.clone().into(), wo_id.into(), action.to_string().into()],
    )
    .await;
    exec(
        db,
        "UPDATE work_orders SET updated_at = ?1 WHERE id = ?2",
        vec![at.clone().into(), wo_id.into()],
    )
    .await;
    at
}

/// The pause as `actor_id` makes it `minutes` ago.
async fn pause(db: &DatabaseConnection, wo_id: i64, actor_id: i64, minutes: i64) {
    let reason = scalar_i64(
        db,
        "SELECT rv.id FROM reference_values rv JOIN reference_sets rs ON rs.id = rv.set_id \
         JOIN reference_domains rd ON rd.id = rs.domain_id \
         WHERE UPPER(TRIM(rd.code)) = 'WORK.DELAY_REASONS' AND rv.code = 'other' \
           AND rs.status = 'published' LIMIT 1",
        vec![],
    )
    .await;
    execution::pause_wo(
        db,
        WoPauseInput {
            wo_id,
            actor_id,
            expected_row_version: row_version(db, wo_id).await,
            delay_reason_id: reason,
            comment: None,
        },
    )
    .await
    .expect("pause");
    exec(
        db,
        "UPDATE work_order_delay_segments SET started_at = ?1 WHERE work_order_id = ?2 AND ended_at IS NULL",
        vec![ago(minutes).into(), wo_id.into()],
    )
    .await;
    date_back(db, wo_id, "hold", minutes).await;
}

/// The resume as `actor_id` makes it `minutes` ago.
async fn resume(db: &DatabaseConnection, wo_id: i64, actor_id: i64, minutes: i64) -> String {
    execution::resume_wo(
        db,
        WoResumeInput {
            wo_id,
            actor_id,
            expected_row_version: row_version(db, wo_id).await,
            estimated_remaining_hours: None,
            paper_permit_confirmed: false,
        },
    )
    .await
    .expect("resume");
    date_back(db, wo_id, "resume", minutes).await
}

/// The person's running time ended `minutes` ago, as the phone does with a pause or a finish.
async fn stop_timer(db: &DatabaseConnection, wo_id: i64, minutes: i64) {
    exec(
        db,
        "UPDATE work_order_interveners SET ended_at = ?1, \
                hours_worked = ROUND((julianday(?1) - julianday(started_at)) * 24, 2) \
          WHERE work_order_id = ?2 AND ended_at IS NULL",
        vec![ago(minutes).into(), wo_id.into()],
    )
    .await;
}

/// The time worked on the order, a running one until now.
async fn worked_minutes(db: &DatabaseConnection, wo_id: i64) -> i64 {
    scalar_i64(
        db,
        "SELECT CAST(ROUND(SUM((julianday(COALESCE(ended_at, ?1)) - julianday(started_at)) * 1440)) AS INTEGER) \
           FROM work_order_interveners WHERE work_order_id = ?2",
        vec![ago(0).into(), wo_id.into()],
    )
    .await
}

/// The finish as the phone makes it now: the running time ended, no parts, the coding.
async fn finish_with_time(db: &DatabaseConnection, wo_id: i64, actor_id: i64) {
    stop_timer(db, wo_id, 0).await;
    crate::wo::parts::confirm_no_parts_used(db, wo_id, actor_id)
        .await
        .expect("no parts");
    seed_rams_for_complete(db, wo_id).await;
    execution::complete_wo_mechanically(
        db,
        WoMechCompleteInput {
            wo_id,
            actor_id,
            expected_row_version: row_version(db, wo_id).await,
            actual_end: None,
            actual_duration_hours: None,
            conclusion: Some("Belt changed".to_string()),
        },
    )
    .await
    .expect("finish");
}

/// The change of the PC, dated `minutes` ago, while the order runs there.
async fn edit_on_pc(p: &mut Plant, minutes: i64) {
    exec(
        &p.pc,
        "UPDATE work_orders SET description = 'New instructions', updated_at = ?, \
                row_version = row_version + 1 WHERE id = ?",
        vec![ago(minutes).into(), p.wo_pc.into()],
    )
    .await;
    p.server.exchange("PC", &p.pc).await;
}

/// [`plant`], the order started on the phone 300 minutes ago, with a running time, and in progress on
/// the PC.
async fn plant_in_progress() -> (Plant, i64) {
    let mut p = plant(None).await;
    let me = admin_id(&p.phone).await;
    let at = start(&p.phone, p.wo, me, 300).await;
    start_timer(&p.phone, p.wo, me, &at).await;
    p.server.exchange("PHONE", &p.phone).await;
    p.server.exchange("PC", &p.pc).await;
    assert_eq!(status(&p.pc, p.wo_pc).await, "in_progress");
    (p, me)
}

/// [`plant`], the order started then paused on the phone by `me`, both accepted: on hold everywhere.
async fn plant_on_hold(assignee: Option<&str>) -> (Plant, i64) {
    let mut p = plant(assignee).await;
    let me = match assignee {
        Some(name) => user_id(&p.phone, name).await,
        None => admin_id(&p.phone).await,
    };
    start(&p.phone, p.wo, me, 300).await;
    p.server.exchange("PHONE", &p.phone).await;
    pause(&p.phone, p.wo, me, 240).await;
    p.server.exchange("PHONE", &p.phone).await;
    p.server.exchange("PC", &p.pc).await;
    assert_eq!(status(&p.pc, p.wo_pc).await, "on_hold");
    assert_eq!(review_sweep(&p.pc).await, ReviewSweepReport::default(), "accepted");
    (p, me)
}

/// The person's timer, as the phone starts it with the order.
async fn start_timer(db: &DatabaseConnection, wo_id: i64, intervener_id: i64, at: &str) {
    add_labor_entry(
        db,
        AddLaborInput {
            wo_id,
            intervener_id,
            skill_id: None,
            started_at: Some(at.to_string()),
            ended_at: None,
            hours_worked: None,
            hourly_rate: None,
            notes: None,
        },
    )
    .await
    .expect("timer");
}

/// The root cause as `actor_id` writes it on the screen: it names them.
async fn write_root_cause(
    db: &DatabaseConnection,
    wo_id: i64,
    actor_id: i64,
    root_cause: &str,
    corrective_action: Option<&str>,
) {
    update_wo_rca_by(
        db,
        UpdateWoRcaInput {
            wo_id,
            root_cause_summary: Some(root_cause.to_string()),
            corrective_action_summary: corrective_action.map(str::to_string),
            expected_row_version: row_version(db, wo_id).await,
        },
        Some(actor_id),
    )
    .await
    .expect("root cause");
}

/// The orders that hold a root cause or its author.
async fn root_causes(db: &DatabaseConnection) -> i64 {
    scalar_i64(
        db,
        "SELECT COUNT(*) FROM work_orders WHERE root_cause_summary IS NOT NULL OR rca_changed_by_id IS NOT NULL",
        vec![],
    )
    .await
}

/// Another person changes the order on the PC (`set`: SQL assignments), and it reaches the server.
async fn change_on_pc(p: &mut Plant, set: &str) {
    exec(
        &p.pc,
        &format!("UPDATE work_orders SET {set}, updated_at = ?, row_version = row_version + 1 WHERE id = ?"),
        vec![ago(5).into(), p.wo_pc.into()],
    )
    .await;
    p.server.exchange("PC", &p.pc).await;
}

async fn rights(db: &DatabaseConnection, user_id: i64) -> crate::auth::scope::AccessMap {
    crate::auth::scope::access_map_now(db, i32::try_from(user_id).expect("id"))
        .await
        .expect("rights")
}

async fn notices(db: &DatabaseConnection, user_id: i64) -> Vec<RefusedChange> {
    notices_of(db, &rights(db, user_id).await, user_id)
        .await
        .expect("notices")
}

async fn open_order_conflicts(db: &DatabaseConnection) -> i64 {
    scalar_i64(
        db,
        "SELECT COUNT(*) FROM sync_conflicts WHERE entity_type = 'work_orders' \
           AND status IN ('new', 'triaged', 'escalated')",
        vec![],
    )
    .await
}

async fn unsent_orders(db: &DatabaseConnection) -> i64 {
    scalar_i64(
        db,
        "SELECT COUNT(*) FROM sync_outbox WHERE entity_type = 'work_orders' \
           AND status IN ('pending', 'in_flight', 'conflict')",
        vec![],
    )
    .await
}

/// The only labour line of the order: its start, and whether it is still open.
async fn only_labour_line(db: &DatabaseConnection, wo_id: i64) -> (Option<String>, bool) {
    assert_eq!(
        scalar_i64(
            db,
            "SELECT COUNT(*) FROM work_order_interveners WHERE work_order_id = ?",
            vec![wo_id.into()],
        )
        .await,
        1,
        "one labour line"
    );
    let line = "FROM work_order_interveners WHERE work_order_id = ?";
    (
        scalar_opt_text(db, &format!("SELECT started_at {line}"), vec![wo_id.into()]).await,
        scalar_opt_text(db, &format!("SELECT ended_at {line}"), vec![wo_id.into()])
            .await
            .is_none(),
    )
}

/// The reviews `code` on a PC: how many are open, how many in all.
async fn reviews(db: &DatabaseConnection, code: &str) -> (i64, i64) {
    let count = "SELECT COUNT(*) FROM sync_conflicts WHERE conflict_type = ?";
    (
        scalar_i64(
            db,
            &format!("{count} AND status IN ('new', 'triaged', 'escalated')"),
            vec![code.into()],
        )
        .await,
        scalar_i64(db, count, vec![code.into()]).await,
    )
}

/// The order given to someone else on the PC while the technician starts it offline: the phone takes
/// the PC's version, keeps the hours and the entries, and tells the technician, once.
#[tokio::test]
async fn a_start_refused_because_the_order_was_reassigned() {
    let mut p = plant(Some("yacine")).await;
    let me = user_id(&p.phone, "yacine").await;
    change_on_pc(
        &mut p,
        "primary_responsible_id = (SELECT id FROM user_accounts WHERE username = 'samir')",
    )
    .await;

    let at = start(&p.phone, p.wo, me, 60).await;
    start_timer(&p.phone, p.wo, me, &at).await;
    write_root_cause(&p.phone, p.wo, me, "Worn pulley", None).await;
    exec(
        &p.phone,
        "UPDATE work_orders SET conclusion = 'Belt changed', parts_actuals_confirmed = 1 WHERE id = ?",
        vec![p.wo.into()],
    )
    .await;
    p.server.exchange("PHONE", &p.phone).await;
    assert_eq!(
        status(&p.phone, p.wo).await,
        "in_progress",
        "as the phone was left before"
    );

    let report = phone_sweep(&p.phone).await;
    assert_eq!(
        report,
        PhoneSweepReport {
            starts_refused: 1,
            ..PhoneSweepReport::default()
        }
    );
    assert_eq!(status(&p.phone, p.wo).await, "ready");
    assert_eq!(root_causes(&p.phone).await, 0, "kept on the notice only");
    assert_eq!(only_labour_line(&p.phone, p.wo).await, (Some(at.clone()), true));
    assert_eq!(open_order_conflicts(&p.phone).await, 0);
    assert_eq!(unsent_orders(&p.phone).await, 0);
    assert_eq!(
        get_sync_state_summary(&p.phone)
            .await
            .expect("summary")
            .unresolved_conflict_count,
        0,
        "nothing for the phone to settle"
    );

    let told = notices(&p.phone, me).await;
    assert_eq!(told.len(), 1, "{told:?}");
    let notice = &told[0];
    assert_eq!(notice.action, RefusedAction::Start);
    assert_eq!(notice.situation, Some(Situation::Reassigned));
    assert_eq!(notice.assigned_to.as_deref(), Some("samir"));
    assert_eq!(notice.acted_at, at);
    assert_eq!(notice.time_open_since, Some(at.clone()), "no invented end");
    assert_eq!(notice.conclusion.as_deref(), Some("Belt changed"));
    assert_eq!(notice.root_cause.as_deref(), Some("Worn pulley"));
    assert!(notice.no_parts_used && notice.current && !notice.read);

    // Nothing more at the next pass; read by its author only; what it keeps stays readable.
    assert_eq!(phone_sweep(&p.phone).await, PhoneSweepReport::default());
    let other = user_id(&p.phone, "samir").await;
    assert!(notices(&p.phone, other).await.is_empty());
    assert!(matches!(
        mark_read(&p.phone, &rights(&p.phone, other).await, other, notice.id).await,
        Err(AppError::NotFound { .. })
    ));
    mark_read(&p.phone, &rights(&p.phone, me).await, me, notice.id)
        .await
        .expect("read");
    let told = notices(&p.phone, me).await;
    assert!(told[0].read && told[0].current);
    assert_eq!(told[0].conclusion.as_deref(), Some("Belt changed"));

    // Nobody assigned any more: no name. The later changes of the PC arrive without a conflict.
    change_on_pc(&mut p, "primary_responsible_id = NULL").await;
    p.server.exchange("PHONE", &p.phone).await;
    assert_eq!(phone_sweep(&p.phone).await, PhoneSweepReport::default());
    assert_eq!(open_order_conflicts(&p.phone).await, 0);
    let told = notices(&p.phone, me).await;
    assert_eq!(
        (told.len(), told[0].situation, told[0].assigned_to.clone()),
        (1, Some(Situation::Reassigned), None)
    );
}

/// A root cause both sides had, cleared on the PC without a name: the server's version is refused on the
/// phone as on any device, refused start or not. The person is told all the same. What they write until
/// a version that can be taken arrives is kept too.
#[tokio::test]
async fn what_is_written_until_the_server_version_can_be_taken_stays_readable() {
    let mut p = plant(None).await;
    let me = admin_id(&p.phone).await;
    write_root_cause(&p.phone, p.wo, me, "Worn pulley", None).await;
    p.server.exchange("PHONE", &p.phone).await;
    p.server.exchange("PC", &p.pc).await;
    assert_eq!(root_causes(&p.pc).await, 1);
    change_on_pc(&mut p, "root_cause_summary = NULL, rca_changed_by_id = NULL").await;
    start(&p.phone, p.wo, me, 60).await;
    let conclude = "UPDATE work_orders SET conclusion = ? WHERE id = ?";
    exec(&p.phone, conclude, vec!["Belt changed".into(), p.wo.into()]).await;
    p.server.exchange("PHONE", &p.phone).await;

    assert_eq!(
        phone_sweep(&p.phone).await,
        PhoneSweepReport {
            failures: 1,
            ..PhoneSweepReport::default()
        }
    );
    assert_eq!(status(&p.phone, p.wo).await, "in_progress");
    assert_eq!(root_causes(&p.phone).await, 1);
    assert_eq!(notices(&p.phone, me).await.len(), 1);

    // Still open on the phone: they go on writing. An emptied text does not empty what was kept.
    write_root_cause(&p.phone, p.wo, me, "Seized bearing", Some("Bearing replaced")).await;
    exec(&p.phone, conclude, vec![None::<String>.into(), p.wo.into()]).await;
    // As when written within the second of the agreed version: the same time, other texts.
    exec(
        &p.phone,
        "UPDATE work_orders SET updated_at = (SELECT json_extract(o.payload_json, '$.updated_at') \
             FROM sync_outbox o WHERE o.entity_type = 'work_orders' AND o.status = 'acked' \
              AND o.entity_sync_id = work_orders.entity_sync_id ORDER BY o.id DESC LIMIT 1) \
          WHERE id = ?",
        vec![p.wo.into()],
    )
    .await;
    change_on_pc(
        &mut p,
        "root_cause_summary = 'Worn pulley', \
         rca_changed_by_id = (SELECT id FROM user_accounts WHERE username = 'admin')",
    )
    .await;
    p.server.exchange("PHONE", &p.phone).await;
    assert_eq!(phone_sweep(&p.phone).await, PhoneSweepReport::default());

    assert_eq!(status(&p.phone, p.wo).await, "ready");
    assert_eq!(open_order_conflicts(&p.phone).await, 0);
    let on_order = "SELECT root_cause_summary FROM work_orders WHERE id = ?";
    assert_eq!(
        scalar_opt_text(&p.phone, on_order, vec![p.wo.into()]).await.as_deref(),
        Some("Worn pulley")
    );
    let told = notices(&p.phone, me).await;
    assert_eq!(told.len(), 1, "{told:?}");
    assert_eq!(told[0].root_cause.as_deref(), Some("Seized bearing"));
    assert_eq!(told[0].corrective_action.as_deref(), Some("Bearing replaced"));
    assert_eq!(told[0].conclusion.as_deref(), Some("Belt changed"));
}

/// The order only edited on the PC: still the technician's. Started again, it has one labour line,
/// which keeps the first start time; the review on the PC stays until someone else settles it.
#[tokio::test]
async fn a_refused_start_made_again_keeps_one_labour_line_from_the_first_start() {
    let mut p = plant(None).await;
    let me = admin_id(&p.phone).await;
    change_on_pc(&mut p, "description = 'New instructions'").await;
    let first = start(&p.phone, p.wo, me, 60).await;
    start_timer(&p.phone, p.wo, me, &first).await;
    p.server.exchange("PHONE", &p.phone).await;
    phone_sweep(&p.phone).await;

    let told = notices(&p.phone, me).await;
    assert_eq!(told[0].situation, Some(Situation::StillYours));
    assert_eq!(told[0].assigned_to, None, "never the person themselves");
    assert_eq!(status(&p.phone, p.wo).await, "ready");
    assert_eq!(
        scalar_opt_text(
            &p.phone,
            "SELECT description FROM work_orders WHERE id = ?",
            vec![p.wo.into()]
        )
        .await
        .as_deref(),
        Some("New instructions")
    );

    // The PC: raised once, whatever the number of pulls; the hours wait.
    p.server.exchange("PC", &p.pc).await;
    assert_eq!(status(&p.pc, p.wo_pc).await, "ready");
    assert_eq!(
        review_sweep(&p.pc).await,
        ReviewSweepReport {
            raised: 1,
            ..ReviewSweepReport::default()
        }
    );
    p.server.exchange("PC", &p.pc).await;
    assert_eq!(review_sweep(&p.pc).await, ReviewSweepReport::default());
    assert_eq!(reviews(&p.pc, START_NOT_ACCEPTED).await, (1, 1));
    assert_eq!(
        scalar_i64(
            &p.pc,
            "SELECT COUNT(*) FROM work_order_interveners WHERE work_order_id = ?",
            vec![p.wo_pc.into()]
        )
        .await,
        0
    );
    let detail = scalar_opt_text(
        &p.pc,
        "SELECT detail_message FROM sync_conflicts WHERE conflict_type = ?",
        vec![START_NOT_ACCEPTED.into()],
    )
    .await;
    let right = ExecutionRight::of(START_NOT_ACCEPTED, detail.as_deref()).expect("who and when");
    assert_eq!(right.acted_at, first);

    // Started again on the phone (its timer still runs: the screen adds no second line).
    let again = start(&p.phone, p.wo, me, 10).await;
    assert_eq!(only_labour_line(&p.phone, p.wo).await, (Some(first.clone()), true));
    let told = notices(&p.phone, me).await;
    assert!(told.len() == 1 && !told[0].current, "{told:?}");
    p.server.exchange("PHONE", &p.phone).await;
    assert_eq!(phone_sweep(&p.phone).await, PhoneSweepReport::default());
    p.server.exchange("PC", &p.pc).await;
    assert_eq!(status(&p.pc, p.wo_pc).await, "in_progress");
    assert_eq!(only_labour_line(&p.pc, p.wo_pc).await, (Some(first), true));
    assert_eq!(
        scalar_opt_text(
            &p.pc,
            "SELECT actual_start FROM work_orders WHERE id = ?",
            vec![p.wo_pc.into()]
        )
        .await,
        Some(again),
        "the order runs from the accepted start"
    );
    assert_eq!(review_sweep(&p.pc).await, ReviewSweepReport::default());
    assert_eq!(reviews(&p.pc, START_NOT_ACCEPTED).await, (1, 1));

    // Settled by someone else than the technician, and only read: nothing to keep or take.
    let conflict_id = scalar_i64(
        &p.pc,
        "SELECT id FROM sync_conflicts WHERE conflict_type = ?",
        vec![START_NOT_ACCEPTED.into()],
    )
    .await;
    let settle = |action: &str, version: i64| ResolveSyncConflictInput {
        conflict_id,
        expected_row_version: version,
        action: action.to_string(),
        resolution_note: Some("Called him, machine is safe".to_string()),
        lock_checked_on_site: false,
        other_lock_reports: Vec::new(),
    };
    let version = scalar_i64(
        &p.pc,
        "SELECT row_version FROM sync_conflicts WHERE id = ?",
        vec![conflict_id.into()],
    )
    .await;
    let supervisor = user_id(&p.pc, "samir").await;
    let own = admin_id(&p.pc).await;
    assert!(resolve_sync_conflict(&p.pc, own, settle("dismiss", version))
        .await
        .is_err());
    for refused in ["accept_local", "accept_remote", "retry_later"] {
        assert!(
            resolve_sync_conflict(&p.pc, supervisor, settle(refused, version))
                .await
                .is_err(),
            "{refused}"
        );
    }
    resolve_sync_conflict(&p.pc, supervisor, settle("dismiss", version))
        .await
        .expect("dismissed");
    assert_eq!(review_sweep(&p.pc).await, ReviewSweepReport::default());
    assert_eq!(reviews(&p.pc, START_NOT_ACCEPTED).await, (0, 1), "not raised again");
}

/// The order cancelled on the PC. The history of a first join raises nothing; a start accepted after
/// all closes its review.
#[tokio::test]
async fn a_start_refused_because_the_order_was_cancelled() {
    let mut p = plant(None).await;
    let me = admin_id(&p.phone).await;
    queries::cancel_work_order(
        &p.pc,
        WoCancelInput {
            id: p.wo_pc,
            expected_row_version: row_version(&p.pc, p.wo_pc).await,
            actor_id: admin_id(&p.pc).await,
            cancel_reason: "No longer needed".to_string(),
        },
    )
    .await
    .expect("cancelled");
    p.server.exchange("PC", &p.pc).await;
    let at = start(&p.phone, p.wo, me, 60).await;
    p.server.exchange("PHONE", &p.phone).await;
    assert_eq!(phone_sweep(&p.phone).await.starts_refused, 1);
    assert_eq!(status(&p.phone, p.wo).await, "cancelled");
    assert_eq!(
        notices(&p.phone, me).await[0].situation,
        Some(Situation::NotReady),
        "also for the assignee"
    );

    p.server.exchange("PC", &p.pc).await;
    let batch = |name: &str| {
        format!("UPDATE sync_inbox SET server_batch_id = '{name}' WHERE entity_type = 'wo_state_transition_log'")
    };
    exec(&p.pc, &batch("snapshot-1"), vec![]).await;
    assert_eq!(review_sweep(&p.pc).await, ReviewSweepReport::default());
    exec(&p.pc, &batch("batch-1"), vec![]).await;
    assert_eq!(review_sweep(&p.pc).await.raised, 1);

    exec(
        &p.pc,
        "UPDATE work_orders SET actual_start = ? WHERE id = ?",
        vec![at.into(), p.wo_pc.into()],
    )
    .await;
    assert_eq!(
        review_sweep(&p.pc).await,
        ReviewSweepReport {
            closed: 1,
            ..ReviewSweepReport::default()
        }
    );
    assert_eq!(reviews(&p.pc, START_NOT_ACCEPTED).await, (0, 1));
}

/// Someone else started the order on the PC first: the phone's own start is refused all the same.
#[tokio::test]
async fn a_start_refused_because_someone_else_had_started() {
    let mut p = plant(Some("yacine")).await;
    let me = user_id(&p.phone, "yacine").await;
    let supervisor = admin_id(&p.pc).await;
    let theirs = start(&p.pc, p.wo_pc, supervisor, 120).await;
    p.server.exchange("PC", &p.pc).await;
    start(&p.phone, p.wo, me, 60).await;
    p.server.exchange("PHONE", &p.phone).await;

    assert_eq!(phone_sweep(&p.phone).await.starts_refused, 1);
    assert_eq!(status(&p.phone, p.wo).await, "in_progress");
    assert_eq!(
        scalar_opt_text(
            &p.phone,
            "SELECT actual_start FROM work_orders WHERE id = ?",
            vec![p.wo.into()]
        )
        .await,
        Some(theirs)
    );
    let told = notices(&p.phone, me).await;
    assert_eq!((told.len(), told[0].situation), (1, Some(Situation::NotReady)));
    assert!(told[0].current);

    p.server.exchange("PC", &p.pc).await;
    assert_eq!(review_sweep(&p.pc).await.raised, 1);
}

/// An accepted start raises nothing on the PC; a pause, then a finish, refused after it are told, and
/// the phone keeps its version.
#[tokio::test]
async fn a_pause_and_a_finish_refused_after_an_accepted_start() {
    for finish in [false, true] {
        let mut p = plant(None).await;
        let me = admin_id(&p.phone).await;
        let at = start(&p.phone, p.wo, me, 60).await;
        p.server.exchange("PHONE", &p.phone).await;
        p.server.exchange("PC", &p.pc).await;
        assert_eq!(status(&p.pc, p.wo_pc).await, "in_progress");
        assert_eq!(review_sweep(&p.pc).await, ReviewSweepReport::default(), "accepted");
        change_on_pc(&mut p, "description = 'New instructions'").await;

        if finish {
            start_timer(&p.phone, p.wo, me, &at).await;
            finish_with_time(&p.phone, p.wo, me).await;
        } else {
            pause(&p.phone, p.wo, me, 0).await;
        }
        p.server.exchange("PHONE", &p.phone).await;

        assert_eq!(
            phone_sweep(&p.phone).await,
            PhoneSweepReport {
                actions_refused: 1,
                ..PhoneSweepReport::default()
            },
            "finish: {finish}"
        );
        assert_eq!(phone_sweep(&p.phone).await, PhoneSweepReport::default());
        let (action, kept) = if finish {
            (RefusedAction::Finish, "completed")
        } else {
            (RefusedAction::Pause, "on_hold")
        };
        assert_eq!(
            status(&p.phone, p.wo).await,
            kept,
            "the phone's version is not replaced"
        );
        assert!(open_order_conflicts(&p.phone).await > 0);
        let told = notices(&p.phone, me).await;
        assert_eq!(
            (told.len(), told[0].action, told[0].situation),
            (1, action, None),
            "{told:?}"
        );
        assert_eq!(told[0].conclusion.as_deref(), finish.then_some("Belt changed"));

        // Never raised on the PC: only the phone says it.
        p.server.exchange("PC", &p.pc).await;
        assert_eq!(review_sweep(&p.pc).await, ReviewSweepReport::default());
    }
}

/// The order on hold given to someone else while the technician resumes it offline: told and replaced
/// as for a start, one item on the PC, and the open labour line on the order there at once.
#[tokio::test]
async fn a_resume_refused_because_the_order_was_reassigned() {
    let (mut p, me) = plant_on_hold(Some("yacine")).await;
    change_on_pc(
        &mut p,
        "primary_responsible_id = (SELECT id FROM user_accounts WHERE username = 'samir')",
    )
    .await;
    let at = resume(&p.phone, p.wo, me, 60).await;
    start_timer(&p.phone, p.wo, me, &at).await;
    p.server.exchange("PHONE", &p.phone).await;

    assert_eq!(
        phone_sweep(&p.phone).await,
        PhoneSweepReport {
            starts_refused: 1,
            ..PhoneSweepReport::default()
        }
    );
    assert_eq!(phone_sweep(&p.phone).await, PhoneSweepReport::default());
    assert_eq!(status(&p.phone, p.wo).await, "on_hold");
    assert_eq!(only_labour_line(&p.phone, p.wo).await, (Some(at.clone()), true));
    assert_eq!(open_order_conflicts(&p.phone).await, 0);
    assert_eq!(unsent_orders(&p.phone).await, 0);
    let told = notices(&p.phone, me).await;
    assert_eq!(told.len(), 1, "{told:?}");
    assert_eq!(
        (told[0].action, told[0].situation, told[0].assigned_to.as_deref()),
        (RefusedAction::Resume, Some(Situation::Reassigned), Some("samir"))
    );
    assert_eq!(told[0].acted_at, at);
    assert_eq!(told[0].time_open_since, Some(at.clone()), "no invented end");
    assert!(told[0].current && !told[0].read && !told[0].order_ready);

    p.server.exchange("PC", &p.pc).await;
    assert_eq!(status(&p.pc, p.wo_pc).await, "on_hold");
    assert_eq!(only_labour_line(&p.pc, p.wo_pc).await, (Some(at), true));
    assert_eq!(review_sweep(&p.pc).await.raised, 1);
    p.server.exchange("PC", &p.pc).await;
    assert_eq!(review_sweep(&p.pc).await, ReviewSweepReport::default());
    assert_eq!(reviews(&p.pc, RESUME_NOT_ACCEPTED).await, (1, 1));
    assert_eq!(reviews(&p.pc, START_NOT_ACCEPTED).await, (0, 0));
}

/// The order on hold only edited on the PC, before or after the resume: still the technician's.
/// Resumed again, it has one labour line, from the first resume; the item on the PC stays until
/// someone else settles it.
#[tokio::test]
async fn a_refused_resume_made_again_keeps_one_labour_line_from_the_first_resume() {
    for edited in [5, 120] {
        let (mut p, me) = plant_on_hold(None).await;
        exec(
            &p.pc,
            "UPDATE work_orders SET description = 'New instructions', updated_at = ?, \
                    row_version = row_version + 1 WHERE id = ?",
            vec![ago(edited).into(), p.wo_pc.into()],
        )
        .await;
        p.server.exchange("PC", &p.pc).await;
        let first = resume(&p.phone, p.wo, me, 60).await;
        start_timer(&p.phone, p.wo, me, &first).await;
        p.server.exchange("PHONE", &p.phone).await;
        assert_eq!(phone_sweep(&p.phone).await.starts_refused, 1);
        let told = notices(&p.phone, me).await;
        assert_eq!(told[0].situation, Some(Situation::StillYours));
        assert!(told[0].current && !told[0].order_ready);

        p.server.exchange("PC", &p.pc).await;
        assert_eq!(review_sweep(&p.pc).await.raised, 1, "edited {edited} minutes ago");
        let conflict = "FROM sync_conflicts WHERE conflict_type = ?";
        let detail = scalar_opt_text(
            &p.pc,
            &format!("SELECT detail_message {conflict}"),
            vec![RESUME_NOT_ACCEPTED.into()],
        )
        .await;
        let right = ExecutionRight::of(RESUME_NOT_ACCEPTED, detail.as_deref()).expect("who and when");
        assert_eq!(right.acted_at, first);

        // Resumed again on the phone (its timer still runs: the screen adds no second line).
        resume(&p.phone, p.wo, me, 1).await;
        let told = notices(&p.phone, me).await;
        assert!(told.len() == 1 && !told[0].current, "{told:?}");
        p.server.exchange("PHONE", &p.phone).await;
        assert_eq!(phone_sweep(&p.phone).await, PhoneSweepReport::default());
        p.server.exchange("PC", &p.pc).await;
        assert_eq!(status(&p.pc, p.wo_pc).await, "in_progress");
        assert_eq!(only_labour_line(&p.pc, p.wo_pc).await, (Some(first), true));
        assert_eq!(review_sweep(&p.pc).await, ReviewSweepReport::default());
        assert_eq!(reviews(&p.pc, RESUME_NOT_ACCEPTED).await, (1, 1));

        let settle = |version: i64, conflict_id: i64| ResolveSyncConflictInput {
            conflict_id,
            expected_row_version: version,
            action: "dismiss".to_string(),
            resolution_note: Some("Called him, machine is safe".to_string()),
            lock_checked_on_site: false,
            other_lock_reports: Vec::new(),
        };
        let id = scalar_i64(
            &p.pc,
            &format!("SELECT id {conflict}"),
            vec![RESUME_NOT_ACCEPTED.into()],
        )
        .await;
        let version = scalar_i64(
            &p.pc,
            &format!("SELECT row_version {conflict}"),
            vec![RESUME_NOT_ACCEPTED.into()],
        )
        .await;
        let own = admin_id(&p.pc).await;
        assert!(resolve_sync_conflict(&p.pc, own, settle(version, id)).await.is_err());
        let supervisor = user_id(&p.pc, "samir").await;
        resolve_sync_conflict(&p.pc, supervisor, settle(version, id))
            .await
            .expect("dismissed");
        assert_eq!(review_sweep(&p.pc).await, ReviewSweepReport::default());
        assert_eq!(reviews(&p.pc, RESUME_NOT_ACCEPTED).await, (0, 1), "not raised again");
    }
}

/// The order back to ready, or cancelled, on the PC while it is resumed offline.
#[tokio::test]
async fn a_resume_refused_because_the_order_is_ready_again_or_cancelled() {
    for (code, situation) in [("ready", Situation::StillYours), ("cancelled", Situation::NotReady)] {
        let (mut p, me) = plant_on_hold(None).await;
        if code == "cancelled" {
            queries::cancel_work_order(
                &p.pc,
                WoCancelInput {
                    id: p.wo_pc,
                    expected_row_version: row_version(&p.pc, p.wo_pc).await,
                    actor_id: admin_id(&p.pc).await,
                    cancel_reason: "No longer needed".to_string(),
                },
            )
            .await
            .expect("cancelled");
            p.server.exchange("PC", &p.pc).await;
        } else {
            change_on_pc(
                &mut p,
                "status_id = (SELECT id FROM work_order_statuses WHERE code = 'ready')",
            )
            .await;
        }
        resume(&p.phone, p.wo, me, 60).await;
        p.server.exchange("PHONE", &p.phone).await;
        assert_eq!(phone_sweep(&p.phone).await.starts_refused, 1, "{code}");
        assert_eq!(status(&p.phone, p.wo).await, code);
        let told = notices(&p.phone, me).await;
        assert_eq!(
            (told.len(), told[0].situation, told[0].order_ready),
            (1, Some(situation), code == "ready")
        );
        p.server.exchange("PC", &p.pc).await;
        assert_eq!(review_sweep(&p.pc).await.raised, 1, "{code}");
    }
}

/// A resume the server accepted raises nothing, also once the order was changed or paused after it.
/// One paused again before the phone was back online is told once, as a refused resume: its pause is
/// not told apart, now or at a later conflict.
#[tokio::test]
async fn an_accepted_resume_raises_nothing_and_a_refused_one_speaks_for_its_pause() {
    let (mut p, me) = plant_on_hold(None).await;
    resume(&p.phone, p.wo, me, 200).await;
    p.server.exchange("PHONE", &p.phone).await;
    assert_eq!(phone_sweep(&p.phone).await, PhoneSweepReport::default());
    p.server.exchange("PC", &p.pc).await;
    assert_eq!(status(&p.pc, p.wo_pc).await, "in_progress");
    assert_eq!(review_sweep(&p.pc).await, ReviewSweepReport::default());
    pause(&p.phone, p.wo, me, 180).await;
    p.server.exchange("PHONE", &p.phone).await;
    p.server.exchange("PC", &p.pc).await;
    assert_eq!(review_sweep(&p.pc).await, ReviewSweepReport::default());

    change_on_pc(&mut p, "description = 'New instructions'").await;
    resume(&p.phone, p.wo, me, 60).await;
    pause(&p.phone, p.wo, me, 30).await;
    p.server.exchange("PHONE", &p.phone).await;
    assert_eq!(phone_sweep(&p.phone).await.starts_refused, 1);

    // Another conflict on the same order later (both sides edit it).
    exec(
        &p.phone,
        "UPDATE work_orders SET title = 'Belt', row_version = row_version + 1 WHERE id = ?",
        vec![p.wo.into()],
    )
    .await;
    change_on_pc(&mut p, "description = 'Other instructions'").await;
    p.server.exchange("PHONE", &p.phone).await;
    assert_eq!(phone_sweep(&p.phone).await, PhoneSweepReport::default());
    let told = notices(&p.phone, me).await;
    assert_eq!((told.len(), told[0].action), (1, RefusedAction::Resume), "{told:?}");
}

/// A colleague started the order on the PC before this phone started and paused it offline: the
/// server's version, older than the refused start, is taken all the same.
#[tokio::test]
async fn a_refused_start_then_paused_gives_way_to_an_order_in_progress() {
    let mut p = plant(Some("yacine")).await;
    let me = user_id(&p.phone, "yacine").await;
    let colleague = admin_id(&p.pc).await;
    let theirs = start(&p.pc, p.wo_pc, colleague, 400).await;
    p.server.exchange("PC", &p.pc).await;
    let mine = start(&p.phone, p.wo, me, 200).await;
    start_timer(&p.phone, p.wo, me, &mine).await;
    pause(&p.phone, p.wo, me, 100).await;
    stop_timer(&p.phone, p.wo, 100).await;
    p.server.exchange("PHONE", &p.phone).await;

    assert_eq!(
        phone_sweep(&p.phone).await,
        PhoneSweepReport {
            starts_refused: 1,
            ..PhoneSweepReport::default()
        }
    );
    assert_eq!(status(&p.phone, p.wo).await, "in_progress");
    assert_eq!(
        scalar_opt_text(
            &p.phone,
            "SELECT actual_start FROM work_orders WHERE id = ?",
            vec![p.wo.into()]
        )
        .await,
        Some(theirs)
    );
    assert_eq!(open_order_conflicts(&p.phone).await, 0);
    let told = notices(&p.phone, me).await;
    assert_eq!(
        (told.len(), told[0].action, told[0].finished),
        (1, RefusedAction::Start, false)
    );
}

/// Paused, resumed (twice: every resume of the stretch is refused with the last) and finished offline
/// after an accepted start, the order edited meanwhile on the PC: still theirs and in progress, they go
/// on. The pause is no worked time.
#[tokio::test]
async fn a_resume_refused_on_an_order_still_in_progress_goes_on() {
    for finish in [false, true] {
        let (mut p, me) = plant_in_progress().await;
        edit_on_pc(&mut p, 270).await;
        pause(&p.phone, p.wo, me, 240).await;
        stop_timer(&p.phone, p.wo, 240).await;
        resume(&p.phone, p.wo, me, 210).await;
        pause(&p.phone, p.wo, me, 180).await;
        let at = resume(&p.phone, p.wo, me, 120).await;
        start_timer(&p.phone, p.wo, me, &at).await;
        if finish {
            finish_with_time(&p.phone, p.wo, me).await;
        }
        p.server.exchange("PHONE", &p.phone).await;
        assert_eq!(
            phone_sweep(&p.phone).await,
            PhoneSweepReport {
                starts_refused: 1,
                ..PhoneSweepReport::default()
            },
            "finish: {finish}"
        );
        assert_eq!(phone_sweep(&p.phone).await, PhoneSweepReport::default());
        assert_eq!(status(&p.phone, p.wo).await, "in_progress");
        assert_eq!(open_order_conflicts(&p.phone).await, 0);

        let told = notices(&p.phone, me).await;
        assert_eq!(told.len(), 1, "{told:?}");
        assert_eq!(
            (told[0].action, told[0].situation, told[0].finished),
            (RefusedAction::Resume, Some(Situation::UnderWay), finish)
        );
        assert_eq!(told[0].time_open_since, (!finish).then(|| at.clone()));
        assert!(told[0].current && !told[0].read);
        // Before the pause, and since the last resume: never the time between.
        assert!((179..=181).contains(&worked_minutes(&p.phone, p.wo).await));

        // Read, they go on: nothing more is said of it, also once they pause.
        mark_read(&p.phone, &rights(&p.phone, me).await, me, told[0].id)
            .await
            .expect("read");
        let told = notices(&p.phone, me).await;
        assert!(told[0].read && !told[0].current);
        pause(&p.phone, p.wo, me, 0).await;
        p.server.exchange("PHONE", &p.phone).await;
        assert_eq!(phone_sweep(&p.phone).await, PhoneSweepReport::default());
        assert!(!notices(&p.phone, me).await[0].current);
    }
}

/// The pause refused and told first, then the order resumed, still offline from the change: the resume
/// is told, the order goes on. The PC, which had the change before, raises its item.
#[tokio::test]
async fn a_resume_after_a_refused_pause_goes_on() {
    let (mut p, me) = plant_in_progress().await;
    edit_on_pc(&mut p, 270).await;
    pause(&p.phone, p.wo, me, 240).await;
    stop_timer(&p.phone, p.wo, 240).await;
    p.server.exchange("PHONE", &p.phone).await;
    assert_eq!(phone_sweep(&p.phone).await.actions_refused, 1);
    assert_eq!(status(&p.phone, p.wo).await, "on_hold");

    let at = resume(&p.phone, p.wo, me, 120).await;
    start_timer(&p.phone, p.wo, me, &at).await;
    p.server.exchange("PHONE", &p.phone).await;
    assert_eq!(phone_sweep(&p.phone).await.starts_refused, 1);
    assert_eq!(status(&p.phone, p.wo).await, "in_progress");
    assert_eq!(open_order_conflicts(&p.phone).await, 0);
    let told = notices(&p.phone, me).await;
    let now: Vec<_> = told.iter().filter(|n| n.current).collect();
    assert_eq!((told.len(), now.len()), (2, 1), "{told:?}");
    assert_eq!(
        (now[0].action, now[0].situation, now[0].time_open_since.clone()),
        (RefusedAction::Resume, Some(Situation::UnderWay), Some(at))
    );

    p.server.exchange("PC", &p.pc).await;
    assert_eq!(review_sweep(&p.pc).await.raised, 1);
    assert_eq!(reviews(&p.pc, RESUME_NOT_ACCEPTED).await, (1, 1));
}

/// The phone's clock set back after its last accepted version: a refused start is still told.
#[tokio::test]
async fn a_start_refused_after_the_clock_was_set_back() {
    let mut p = plant(None).await;
    let me = admin_id(&p.phone).await;
    exec(
        &p.phone,
        "UPDATE work_orders SET title = 'Belt', updated_at = ?, row_version = row_version + 1 WHERE id = ?",
        vec![ago(10).into(), p.wo.into()],
    )
    .await;
    p.server.exchange("PHONE", &p.phone).await;
    p.server.exchange("PC", &p.pc).await;
    change_on_pc(&mut p, "description = 'New instructions'").await;
    start(&p.phone, p.wo, me, 60).await;
    p.server.exchange("PHONE", &p.phone).await;
    assert_eq!(phone_sweep(&p.phone).await.starts_refused, 1);
    assert_eq!(status(&p.phone, p.wo).await, "ready");
}
