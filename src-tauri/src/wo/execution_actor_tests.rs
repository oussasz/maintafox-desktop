//! Who may carry out a work order (L5-08, `wo::execution_actor`): on site A of the
//! `auth::scope_tests` tree, a work order assigned to a person and a team. Its assignee, a member
//! of its team, its planner and an `ot.approve` holder at its site carry it out; a colleague
//! holding `ot.edit` there sees it read-only except their own labour; the rule never lets anyone
//! act without the action's own right (`ot.close` to close).

use std::collections::HashMap;

use sea_orm::DatabaseConnection;

use crate::auth::scope::{self, AccessMap};
use crate::auth::scope_tests::{assign, code_of, exec, role, scalar, tree, user, Tree};
use crate::errors::AppError;
use crate::rbac::permissions::{OT_APPROVE, OT_CLOSE, OT_EDIT, OT_VIEW};
use crate::wo::access::WoChild;
use crate::wo::domain::WoCreateInput;
use crate::wo::execution_actor::{self as actor, codes, ActorRole};
use crate::wo::queries;

struct Fixture {
    db: DatabaseConnection,
    t: Tree,
    /// The work order of site A: assigned to `assignee` and team "Équipe Nord", planned by `planner`.
    wo: i64,
    assignee: i32,
    member: i32,
    planner: i32,
    /// `ot.approve` (with view and edit) on site A.
    approver: i32,
    /// `ot.approve` on site B only.
    approver_b: i32,
    /// `ot.edit` on site A, not on the work order.
    colleague: i32,
    /// `ot.edit` and `ot.close` on site A, not on the work order.
    colleague_closer: i32,
    /// Left the team (assignment ended).
    former_member: i32,
    /// The register cards of the colleague and of the assignee.
    colleague_card: i64,
    assignee_card: i64,
    team: i64,
}

async fn personnel_for(db: &DatabaseConnection, user_id: i32, code: &str) -> i64 {
    exec(
        db,
        &format!(
            "INSERT INTO personnel (employee_code, full_name, availability_status) \
             VALUES ('EXA-{code}', 'Card {code}', 'available')"
        ),
    )
    .await;
    let id = scalar(
        db,
        &format!("SELECT id FROM personnel WHERE employee_code = 'EXA-{code}'"),
    )
    .await;
    exec(
        db,
        &format!("UPDATE user_accounts SET personnel_id = {id} WHERE id = {user_id}"),
    )
    .await;
    id
}

async fn crew(db: &DatabaseConnection, personnel: i64, team: i64, valid_to: Option<&str>) {
    let valid_to = valid_to.map_or_else(|| "NULL".to_string(), |v| format!("'{v}'"));
    exec(
        db,
        &format!(
            "INSERT INTO personnel_team_assignments (personnel_id, team_id, role_code, allocation_percent, is_lead, \
                valid_from, valid_to) VALUES ({personnel}, {team}, 'member', 100.0, 0, '2020-01-01T00:00:00Z', {valid_to})"
        ),
    )
    .await;
}

async fn new_wo(db: &DatabaseConnection, t: &Tree, creator: i32, title: &str) -> i64 {
    exec(
        db,
        &format!(
            "INSERT INTO equipment (entity_sync_id, asset_id_code, name, lifecycle_status, installed_at_node_id,
                created_at, updated_at)
             VALUES ('exa-eq-{title}', 'EXA-{title}', 'Equipment {title}', 'active_in_service', {},
                     datetime('now'), datetime('now'))",
            t.site_a
        ),
    )
    .await;
    let equipment_id = scalar(
        db,
        &format!("SELECT id FROM equipment WHERE entity_sync_id = 'exa-eq-{title}'"),
    )
    .await;
    queries::create_work_order(
        db,
        WoCreateInput {
            type_code: "corrective".into(),
            equipment_id: Some(equipment_id),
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
            title: title.to_string(),
            description: Some(format!("{title} (execution actor test)")),
            notes: None,
            planned_start: None,
            planned_end: None,
            shift: None,
            expected_duration_hours: Some(2.0),
            creator_id: i64::from(creator),
            requires_permit: None,
        },
    )
    .await
    .expect("create WO")
    .id
}

async fn fixture() -> Fixture {
    let db = crate::db::test_db::seeded().await;
    let t = tree(&db).await;
    let assignee = user(&db, "exa_assignee").await;
    let member = user(&db, "exa_member").await;
    let planner = user(&db, "exa_planner").await;
    let approver = user(&db, "exa_approver").await;
    let approver_b = user(&db, "exa_approver_b").await;
    let colleague = user(&db, "exa_colleague").await;
    let colleague_closer = user(&db, "exa_colleague_closer").await;
    let former_member = user(&db, "exa_former").await;

    // The technicians: view and edit on site A, without the close right.
    let tech = role(&db, "EXA technician A", &[OT_VIEW, OT_EDIT]).await;
    for u in [assignee, member, planner, colleague, former_member] {
        assign(&db, u, tech, "org_node", Some(t.site_a)).await;
    }
    let closer = role(&db, "EXA closer A", &[OT_VIEW, OT_EDIT, OT_CLOSE]).await;
    assign(&db, colleague_closer, closer, "org_node", Some(t.site_a)).await;
    let approve = role(&db, "EXA approver", &[OT_VIEW, OT_EDIT, OT_APPROVE, OT_CLOSE]).await;
    assign(&db, approver, approve, "org_node", Some(t.site_a)).await;
    assign(&db, approver_b, approve, "org_node", Some(t.site_b)).await;
    // The site-B approver also edits on site A (as a technician): the approve right is not there.
    assign(&db, approver_b, tech, "org_node", Some(t.site_a)).await;

    exec(
        &db,
        &format!(
            "INSERT INTO teams (entity_sync_id, code, name, team_type, primary_node_id, status, created_at, updated_at) \
             VALUES ('exa-team', 'EXA-NORD', 'Équipe Nord', 'maintenance', {}, 'active', datetime('now'), datetime('now'))",
            t.site_a
        ),
    )
    .await;
    let team = scalar(&db, "SELECT id FROM teams WHERE entity_sync_id = 'exa-team'").await;
    let member_card = personnel_for(&db, member, "MEMBER").await;
    crew(&db, member_card, team, None).await;
    let former_card = personnel_for(&db, former_member, "FORMER").await;
    crew(&db, former_card, team, Some("2021-01-01T00:00:00Z")).await;
    let colleague_card = personnel_for(&db, colleague, "COLLEAGUE").await;
    let assignee_card = personnel_for(&db, assignee, "ASSIGNEE").await;
    exec(
        &db,
        &format!("UPDATE user_accounts SET display_name = 'Karim Benali' WHERE id = {assignee}"),
    )
    .await;

    let wo = new_wo(&db, &t, assignee, "Leak").await;
    exec(
        &db,
        &format!(
            "UPDATE work_orders SET primary_responsible_id = {assignee}, assigned_team_id = {team}, \
             planner_id = {planner} WHERE id = {wo}"
        ),
    )
    .await;
    Fixture {
        db,
        t,
        wo,
        assignee,
        member,
        planner,
        approver,
        approver_b,
        colleague,
        colleague_closer,
        former_member,
        colleague_card,
        assignee_card,
        team,
    }
}

/// The user's rights now (a fresh cache).
async fn map_of(db: &DatabaseConnection, user_id: i32) -> AccessMap {
    let cache = tokio::sync::RwLock::new(crate::rbac::cache::PermissionCache::default());
    scope::access_map_cached(db, &cache, user_id).await.expect("access map")
}

async fn execute(f: &Fixture, u: i32, permission: &str, wo: i64) -> Result<(), AppError> {
    actor::check_execution_on_wo(&f.db, &map_of(&f.db, u).await, i64::from(u), permission, wo).await
}

fn params_of(err: &AppError) -> HashMap<String, String> {
    match err {
        AppError::OrgValidationFailed(issues) => issues.first().map(|i| i.params.clone()).unwrap_or_default(),
        _ => HashMap::new(),
    }
}

async fn task_of(db: &DatabaseConnection, wo: i64) -> i64 {
    exec(
        db,
        &format!(
            "INSERT INTO work_order_tasks (work_order_id, task_description, sequence_order, is_mandatory, is_completed, \
             origin, entity_sync_id) VALUES ({wo}, 'Check the seal', 1, 1, 0, 'planned', 'exa-task-{wo}')"
        ),
    )
    .await;
    scalar(
        db,
        &format!("SELECT id FROM work_order_tasks WHERE entity_sync_id = 'exa-task-{wo}'"),
    )
    .await
}

async fn labour_entry(db: &DatabaseConnection, wo: i64, user_id: i32, personnel: Option<i64>, tag: &str) -> i64 {
    let personnel = personnel.map_or_else(|| "NULL".to_string(), |p| p.to_string());
    exec(
        db,
        &format!(
            "INSERT INTO work_order_interveners (work_order_id, intervener_id, personnel_id, is_overtime, started_at, \
             entity_sync_id) VALUES ({wo}, {user_id}, {personnel}, 0, '2026-11-05T08:00:00Z', 'exa-labour-{tag}')"
        ),
    )
    .await;
    scalar(
        db,
        &format!("SELECT id FROM work_order_interveners WHERE entity_sync_id = 'exa-labour-{tag}'"),
    )
    .await
}

#[tokio::test]
async fn the_assignee_a_team_member_the_planner_and_a_site_approver_carry_it_out() {
    let f = fixture().await;
    for (u, expected) in [
        (f.assignee, ActorRole::Assignee),
        (f.member, ActorRole::TeamMember),
        (f.planner, ActorRole::Planner),
        (f.approver, ActorRole::Approver),
    ] {
        let standing = actor::standing(&f.db, &map_of(&f.db, u).await, i64::from(u), f.wo)
            .await
            .expect("standing");
        assert_eq!(standing.actor, Some(expected), "user {u}");
        assert!(standing.refusal.is_none());
        execute(&f, u, OT_EDIT, f.wo).await.expect("execution allowed");
    }
}

#[tokio::test]
async fn a_colleague_with_the_edit_right_is_refused_with_the_assignee_and_team_named() {
    let f = fixture().await;
    let err = execute(&f, f.colleague, OT_EDIT, f.wo).await.expect_err("refused");
    assert_eq!(code_of(&err), codes::ASSIGNED_PERSON_TEAM);
    let params = params_of(&err);
    assert_eq!(params.get("assignee").map(String::as_str), Some("Karim Benali"));
    assert_eq!(params.get("team").map(String::as_str), Some("Équipe Nord"));
    assert!(err
        .to_string()
        .contains("OT assigné à Karim Benali (équipe Équipe Nord)"));
    let standing = actor::standing(&f.db, &map_of(&f.db, f.colleague).await, i64::from(f.colleague), f.wo)
        .await
        .expect("standing");
    assert!(!standing.allowed());
    assert_eq!(standing.refusal.expect("reason").code, codes::ASSIGNED_PERSON_TEAM);
}

#[tokio::test]
async fn a_former_team_member_and_an_approver_of_another_site_are_refused() {
    let f = fixture().await;
    for u in [f.former_member, f.approver_b] {
        let err = execute(&f, u, OT_EDIT, f.wo).await.expect_err("refused");
        assert_eq!(code_of(&err), codes::ASSIGNED_PERSON_TEAM, "user {u}");
    }
}

#[tokio::test]
async fn the_rule_never_stands_in_for_the_close_right() {
    let f = fixture().await;
    // The assignee without ot.close: refused for the right, as before.
    let err = execute(&f, f.assignee, OT_CLOSE, f.wo)
        .await
        .expect_err("no close right");
    assert_eq!(code_of(&err), "PERMISSION_DENIED");
    // A colleague with ot.close: refused by the rule.
    let err = execute(&f, f.colleague_closer, OT_CLOSE, f.wo)
        .await
        .expect_err("not an actor");
    assert_eq!(code_of(&err), codes::ASSIGNED_PERSON_TEAM);
    // The site approver with ot.close closes.
    execute(&f, f.approver, OT_CLOSE, f.wo).await.expect("approver closes");
    // Someone named on the work order without the edit right at all: refused for the right.
    let outsider = user(&f.db, "exa_outsider").await;
    exec(
        &f.db,
        &format!("UPDATE work_orders SET planner_id = {outsider} WHERE id = {}", f.wo),
    )
    .await;
    let err = execute(&f, outsider, OT_EDIT, f.wo).await.expect_err("no right");
    assert_eq!(code_of(&err), "PERMISSION_DENIED");
}

#[tokio::test]
async fn task_results_follow_the_rule() {
    let f = fixture().await;
    let task = task_of(&f.db, f.wo).await;
    let on_task = |u: i32| {
        let db = &f.db;
        async move {
            actor::check_execution_on_child(db, &map_of(db, u).await, i64::from(u), OT_EDIT, WoChild::Task, task).await
        }
    };
    on_task(f.member).await.expect("team member records the result");
    let err = on_task(f.colleague).await.expect_err("colleague refused");
    assert_eq!(code_of(&err), codes::ASSIGNED_PERSON_TEAM);
    let err = actor::check_execution_on_child(
        &f.db,
        &map_of(&f.db, f.colleague).await,
        i64::from(f.colleague),
        OT_EDIT,
        WoChild::Task,
        999_999,
    )
    .await
    .expect_err("no such task");
    assert!(matches!(err, AppError::NotFound { .. }));
}

#[tokio::test]
async fn a_colleague_records_their_own_labour_only() {
    let f = fixture().await;
    let map = map_of(&f.db, f.colleague).await;
    let me = i64::from(f.colleague);
    // Own login, or own register card.
    actor::check_labor_for(&f.db, &map, me, f.wo, Some(me), None)
        .await
        .expect("own login");
    actor::check_labor_for(&f.db, &map, me, f.wo, None, Some(f.colleague_card))
        .await
        .expect("own card");
    // Somebody else's.
    let err = actor::check_labor_for(&f.db, &map, me, f.wo, Some(i64::from(f.assignee)), None)
        .await
        .expect_err("another login");
    assert_eq!(code_of(&err), codes::ASSIGNED_PERSON_TEAM);
    let err = actor::check_labor_for(&f.db, &map, me, f.wo, None, Some(f.assignee_card))
        .await
        .expect_err("another card");
    assert_eq!(code_of(&err), codes::ASSIGNED_PERSON_TEAM);
    // Closing an entry: their own, never the assignee's.
    let own = labour_entry(&f.db, f.wo, f.colleague, Some(f.colleague_card), "own").await;
    let theirs = labour_entry(&f.db, f.wo, f.assignee, Some(f.assignee_card), "theirs").await;
    actor::check_labor_entry(&f.db, &map, me, own).await.expect("own entry");
    let err = actor::check_labor_entry(&f.db, &map, me, theirs)
        .await
        .expect_err("assignee's entry");
    assert_eq!(code_of(&err), codes::ASSIGNED_PERSON_TEAM);
    // An execution actor keeps the command's own rules for booking other people.
    let assignee_map = map_of(&f.db, f.assignee).await;
    actor::check_labor_for(
        &f.db,
        &assignee_map,
        i64::from(f.assignee),
        f.wo,
        None,
        Some(f.colleague_card),
    )
    .await
    .expect("assignee books a colleague");
}

#[tokio::test]
async fn the_reason_names_who_it_is_assigned_to() {
    let f = fixture().await;
    let colleague = |wo: i64| execute(&f, f.colleague, OT_EDIT, wo);

    // A person only.
    exec(
        &f.db,
        &format!("UPDATE work_orders SET assigned_team_id = NULL WHERE id = {}", f.wo),
    )
    .await;
    let err = colleague(f.wo).await.expect_err("person only");
    assert_eq!(code_of(&err), codes::ASSIGNED_PERSON);
    assert_eq!(
        params_of(&err).get("assignee").map(String::as_str),
        Some("Karim Benali")
    );

    // A team only: its members carry it out.
    exec(
        &f.db,
        &format!(
            "UPDATE work_orders SET primary_responsible_id = NULL, assigned_team_id = {} WHERE id = {}",
            f.team, f.wo
        ),
    )
    .await;
    let err = colleague(f.wo).await.expect_err("team only");
    assert_eq!(code_of(&err), codes::ASSIGNED_TEAM);
    assert_eq!(params_of(&err).get("team").map(String::as_str), Some("Équipe Nord"));
    execute(&f, f.member, OT_EDIT, f.wo).await.expect("member");
    let err = execute(&f, f.assignee, OT_EDIT, f.wo)
        .await
        .expect_err("no longer assigned");
    assert_eq!(code_of(&err), codes::ASSIGNED_TEAM);
}

#[tokio::test]
async fn a_work_order_assigned_to_nobody_is_carried_out_by_its_planner_or_an_approver() {
    let f = fixture().await;
    let wo = new_wo(&f.db, &f.t, f.colleague, "Unassigned").await;
    // Its creator, with the edit right, is not its actor.
    let err = execute(&f, f.colleague, OT_EDIT, wo)
        .await
        .expect_err("creator refused");
    assert_eq!(code_of(&err), codes::UNASSIGNED);
    assert!(params_of(&err).is_empty());
    execute(&f, f.approver, OT_EDIT, wo).await.expect("approver");
    exec(
        &f.db,
        &format!("UPDATE work_orders SET planner_id = {} WHERE id = {wo}", f.planner),
    )
    .await;
    execute(&f, f.planner, OT_EDIT, wo).await.expect("planner");
    let err = execute(&f, f.member, OT_EDIT, wo)
        .await
        .expect_err("member of another team");
    assert_eq!(code_of(&err), codes::UNASSIGNED);
}

#[tokio::test]
async fn rights_are_judged_as_held_now() {
    let f = fixture().await;
    execute(&f, f.approver, OT_EDIT, f.wo).await.expect("approver now");
    // The approve right withdrawn: the approver is now a colleague.
    exec(
        &f.db,
        &format!(
            "UPDATE user_scope_assignments SET deleted_at = datetime('now') WHERE user_id = {}",
            f.approver
        ),
    )
    .await;
    let tech = scalar(&f.db, "SELECT id FROM roles WHERE name = 'EXA technician A'").await;
    assign(&f.db, f.approver, tech, "org_node", Some(f.t.site_a)).await;
    let err = execute(&f, f.approver, OT_EDIT, f.wo)
        .await
        .expect_err("approve right gone");
    assert_eq!(code_of(&err), codes::ASSIGNED_PERSON_TEAM);
}

#[tokio::test]
async fn downtime_entries_follow_the_rule() {
    let f = fixture().await;
    exec(
        &f.db,
        &format!(
            "INSERT INTO work_order_downtime_segments (work_order_id, started_at, ended_at, downtime_type) \
             VALUES ({}, '2026-11-05T08:00:00Z', NULL, 'full')",
            f.wo
        ),
    )
    .await;
    let segment = scalar(
        &f.db,
        &format!(
            "SELECT MAX(id) FROM work_order_downtime_segments WHERE work_order_id = {}",
            f.wo
        ),
    )
    .await;
    let on_segment = |u: i32| {
        let db = &f.db;
        async move {
            actor::check_execution_on_child(
                db,
                &map_of(db, u).await,
                i64::from(u),
                OT_EDIT,
                WoChild::Downtime,
                segment,
            )
            .await
        }
    };
    on_segment(f.assignee).await.expect("assignee closes the downtime");
    let err = on_segment(f.colleague).await.expect_err("colleague refused");
    assert_eq!(code_of(&err), codes::ASSIGNED_PERSON_TEAM);
}

#[tokio::test]
async fn the_creator_cancels_their_own_draft_but_not_once_it_is_released() {
    let f = fixture().await;
    let cancel = |u: i32, wo: i64| {
        let db = &f.db;
        async move { actor::check_cancel(db, &map_of(db, u).await, i64::from(u), OT_EDIT, wo).await }
    };
    // A draft assigned to nobody, created by the colleague.
    let wo = new_wo(&f.db, &f.t, f.colleague, "Own draft").await;
    let status: String = {
        let row = sea_orm::ConnectionTrait::query_one(
            &f.db,
            sea_orm::Statement::from_string(
                sea_orm::DbBackend::Sqlite,
                format!("SELECT s.code FROM work_orders w JOIN work_order_statuses s ON s.id = w.status_id WHERE w.id = {wo}"),
            ),
        )
        .await
        .expect("query")
        .expect("row");
        row.try_get("", "code").expect("code")
    };
    assert_eq!(status, "draft");
    cancel(f.colleague, wo).await.expect("creator cancels their draft");
    let standing = actor::standing(&f.db, &map_of(&f.db, f.colleague).await, i64::from(f.colleague), wo)
        .await
        .expect("standing");
    assert!(standing.own_draft);
    assert!(!standing.allowed(), "the other execution actions stay closed");
    // Another ot.edit holder cannot cancel it.
    let err = cancel(f.member, wo).await.expect_err("not their draft");
    assert_eq!(code_of(&err), codes::UNASSIGNED);
    // Released (submitted to planning): planner or approver only.
    exec(
        &f.db,
        &format!(
            "UPDATE work_orders SET status_id = (SELECT id FROM work_order_statuses WHERE code = 'planning') \
             WHERE id = {wo}"
        ),
    )
    .await;
    let err = cancel(f.colleague, wo).await.expect_err("released");
    assert_eq!(code_of(&err), codes::UNASSIGNED);
    cancel(f.approver, wo).await.expect("approver cancels");
    // The creator without the edit right: refused for the right, whatever the draft.
    let err = actor::check_cancel(
        &f.db,
        &map_of(&f.db, f.colleague).await,
        i64::from(f.colleague),
        OT_CLOSE,
        wo,
    )
    .await
    .expect_err("no such right");
    assert_eq!(code_of(&err), "PERMISSION_DENIED");
}

// ═══════════════════════════════════════════════════════════════════════════════
// Through the commands (review of 8a77d5784): each wiring style refuses a colleague who does
// not carry out the work order and lets an actor through.
// ═══════════════════════════════════════════════════════════════════════════════

/// An application state signed in as `user_id` (a session row stored, as at sign-in).
pub(crate) async fn state_for(db: &DatabaseConnection, user_id: i32) -> crate::state::AppState {
    let state = crate::state::AppState::new(db.clone());
    let (session_id, expires) = {
        let mut guard = state.session.write().await;
        guard.create_session(crate::auth::session_manager::AuthenticatedUser {
            user_id,
            username: format!("user-{user_id}"),
            display_name: None,
            is_admin: false,
            force_password_change: false,
            tenant_id: "tenant-test".into(),
            token_tenant_id: "tenant-test".into(),
        });
        let current = guard.current.as_ref().expect("session");
        (current.session_db_id.clone(), current.expires_at.to_rfc3339())
    };
    crate::auth::session_manager::create_session_record(db, &session_id, user_id, &expires)
        .await
        .expect("stored session");
    state
}

/// Refused by the execution-actor rule (not by a right, a status or anything else).
fn is_actor_refusal(err: &AppError) -> bool {
    [
        codes::ASSIGNED_PERSON,
        codes::ASSIGNED_TEAM,
        codes::ASSIGNED_PERSON_TEAM,
        codes::UNASSIGNED,
    ]
    .contains(&code_of(err).as_str())
}

async fn set_status(db: &DatabaseConnection, wo: i64, code: &str) {
    exec(
        db,
        &format!(
            "UPDATE work_orders SET status_id = (SELECT id FROM work_order_statuses WHERE code = '{code}') \
             WHERE id = {wo}"
        ),
    )
    .await;
}

async fn row_version(db: &DatabaseConnection, wo: i64) -> i64 {
    scalar(db, &format!("SELECT row_version FROM work_orders WHERE id = {wo}")).await
}

#[tokio::test]
async fn start_wo_refuses_a_colleague_and_lets_the_assignee_through() {
    let f = fixture().await;
    set_status(&f.db, f.wo, "ready").await;
    // No permit on this test work order: the start depends on who acts only.
    exec(
        &f.db,
        &format!(
            "UPDATE work_orders SET requires_permit = 0, permit_required_types_json = NULL WHERE id = {}",
            f.wo
        ),
    )
    .await;
    let input = |who: i32, rv: i64| crate::wo::execution::WoStartInput {
        wo_id: f.wo,
        actor_id: i64::from(who),
        expected_row_version: rv,
        paper_permit_confirmed: false,
    };
    let rv = row_version(&f.db, f.wo).await;
    let err = crate::commands::wo::start_wo_impl(&state_for(&f.db, f.colleague).await, input(f.colleague, rv))
        .await
        .expect_err("colleague refused");
    assert!(is_actor_refusal(&err), "{err:?}");
    assert_eq!(row_version(&f.db, f.wo).await, rv, "nothing written");
    let started = crate::commands::wo::start_wo_impl(&state_for(&f.db, f.assignee).await, input(f.assignee, rv))
        .await
        .expect("the assignee starts it");
    assert_eq!(started.status_code.as_deref(), Some("in_progress"));
}

#[tokio::test]
async fn close_wo_refuses_a_colleague_with_the_close_right_and_lets_the_approver_through() {
    let f = fixture().await;
    set_status(&f.db, f.wo, "completed").await;
    let rv = row_version(&f.db, f.wo).await;
    let close = |who: i32| crate::wo::closeout::WoCloseInput {
        wo_id: f.wo,
        actor_id: i64::from(who),
        expected_row_version: rv,
        ..Default::default()
    };
    let err =
        crate::commands::wo::close_wo_impl(&state_for(&f.db, f.colleague_closer).await, close(f.colleague_closer))
            .await
            .expect_err("colleague refused");
    assert!(is_actor_refusal(&err), "{err:?}");
    // The assignee without ot.close: refused for the right.
    let err = crate::commands::wo::close_wo_impl(&state_for(&f.db, f.assignee).await, close(f.assignee))
        .await
        .expect_err("no close right");
    assert!(matches!(err, AppError::PermissionDenied(_)), "{err:?}");
    // The approver reaches the close itself. This work order was set "completed" without its
    // close-out records (verification, coding), so the close-out gates refuse it: a validation of
    // the work order, never a right or the actor rule. A full close is covered by `closeout_tests`.
    let closed = crate::commands::wo::close_wo_impl(&state_for(&f.db, f.approver).await, close(f.approver)).await;
    match closed {
        Err(AppError::ValidationFailed(reasons)) => assert!(!reasons.is_empty()),
        other => panic!("the approver reaches the close-out gates: {other:?}"),
    }
}

#[tokio::test]
async fn labour_commands_book_and_close_only_a_colleague_own_hours() {
    let f = fixture().await;
    set_status(&f.db, f.wo, "in_progress").await;
    let state = state_for(&f.db, f.colleague).await;
    let book = |who: i32| crate::wo::labor::AddLaborInput {
        wo_id: f.wo,
        intervener_id: i64::from(who),
        skill_id: None,
        started_at: Some("2026-11-05T08:00:00Z".into()),
        ended_at: None,
        hours_worked: None,
        hourly_rate: None,
        notes: None,
    };
    let err = crate::commands::wo::add_labor_impl(&state, book(f.assignee))
        .await
        .expect_err("hours of the assignee");
    assert!(is_actor_refusal(&err), "{err:?}");
    let own = crate::commands::wo::add_labor_impl(&state, book(f.colleague))
        .await
        .expect("own hours");

    let theirs = labour_entry(&f.db, f.wo, f.assignee, Some(f.assignee_card), "cmd-theirs").await;
    let err = crate::commands::wo::close_labor_impl(&state, theirs, "2026-11-05T10:00:00Z".into(), 0)
        .await
        .expect_err("the assignee's entry");
    assert!(is_actor_refusal(&err), "{err:?}");
    crate::commands::wo::close_labor_impl(&state, own.id, "2026-11-05T10:00:00Z".into(), 0)
        .await
        .expect("own entry closed");
    // The assignee books a colleague's hours (the command's own rules for others apply).
    let booked = crate::commands::wo::add_labor_impl(&state_for(&f.db, f.assignee).await, book(f.colleague))
        .await
        .expect("the assignee books a colleague's hours");
    assert_eq!(booked.intervener_id, Some(i64::from(f.colleague)));
}

#[tokio::test]
async fn a_labour_time_correction_is_for_ones_own_entry_while_the_work_is_recorded() {
    let f = fixture().await;
    set_status(&f.db, f.wo, "in_progress").await;
    let assignee = state_for(&f.db, f.assignee).await;
    let theirs = labour_entry(&f.db, f.wo, f.colleague, Some(f.colleague_card), "cmd-other").await;
    let own = labour_entry(&f.db, f.wo, f.assignee, Some(f.assignee_card), "cmd-own").await;
    exec(
        &f.db,
        &format!(
            "UPDATE work_order_interveners SET started_at = '2026-11-05T08:00:00Z', ended_at = '2026-11-05T09:00:00Z', \
             hours_worked = 1.0 WHERE id IN ({own}, {theirs})"
        ),
    )
    .await;
    let fix = |id: i64, start: &str, end: Option<&str>| {
        crate::commands::wo::correct_labor_impl(&assignee, id, start.into(), end.map(Into::into))
    };

    // Someone else's hours, even for the person who carries out the work order.
    let err = fix(theirs, "2026-11-05T07:00:00Z", Some("2026-11-05T09:00:00Z"))
        .await
        .expect_err("not their entry");
    assert!(format!("{err:?}").contains("GATE_WO_LABOR_NOT_OWN"), "{err:?}");
    // A finished entry keeps an end, after its start and not in the future.
    for (start, end, code) in [
        ("2026-11-05T08:00:00Z", None, "GATE_WO_LABOR_END_REQUIRED"),
        (
            "2026-11-05T10:00:00Z",
            Some("2026-11-05T09:00:00Z"),
            "GATE_WO_LABOR_END_BEFORE_START",
        ),
        (
            "2026-11-05T08:00:00Z",
            Some("2099-01-01T00:00:00Z"),
            "GATE_WO_LABOR_FUTURE",
        ),
    ] {
        let err = fix(own, start, end).await.expect_err(code);
        assert!(format!("{err:?}").contains(code), "{err:?}");
    }

    let fixed = fix(own, "2026-11-05T07:30:00Z", Some("2026-11-05T09:00:00Z"))
        .await
        .expect("own entry corrected");
    assert_eq!(fixed.hours_worked, Some(1.5));

    // A break deducted when the time was booked stays deducted, and cannot exceed the new span.
    exec(
        &f.db,
        &format!("UPDATE work_order_interveners SET hours_worked = 1.0 WHERE id = {own}"),
    )
    .await;
    let kept = fix(own, "2026-11-05T07:00:00Z", Some("2026-11-05T09:00:00Z"))
        .await
        .expect("corrected with its break");
    assert_eq!(kept.hours_worked, Some(1.5));
    let err = fix(own, "2026-11-05T08:45:00Z", Some("2026-11-05T09:00:00Z"))
        .await
        .expect_err("shorter than the break");
    assert!(format!("{err:?}").contains("GATE_WO_LABOR_BREAK_TOO_LONG"), "{err:?}");

    // Hours booked without an end are kept when the start is corrected.
    exec(
        &f.db,
        &format!("UPDATE work_order_interveners SET ended_at = NULL, hours_worked = 2.0 WHERE id = {own}"),
    )
    .await;
    let started_only = fix(own, "2026-11-05T06:00:00Z", None).await.expect("start corrected");
    assert_eq!(started_only.hours_worked, Some(2.0));
    assert_eq!(
        scalar(
            &f.db,
            &format!(
                "SELECT COUNT(*) FROM wo_change_events WHERE wo_id = {} AND action = 'labor_corrected'",
                f.wo
            )
        )
        .await,
        3
    );

    // Once the work order is completed, its hours are no longer corrected.
    set_status(&f.db, f.wo, "completed").await;
    let err = fix(own, "2026-11-05T08:00:00Z", Some("2026-11-05T09:00:00Z"))
        .await
        .expect_err("completed");
    assert!(format!("{err:?}").contains("GATE_LABOR_WRONG_STATUS"), "{err:?}");
}

#[tokio::test]
async fn complete_task_refuses_a_colleague_and_lets_a_team_member_record_the_result() {
    let f = fixture().await;
    set_status(&f.db, f.wo, "in_progress").await;
    let task = task_of(&f.db, f.wo).await;
    let result = |state: crate::state::AppState| async move {
        crate::commands::wo::complete_task_impl(&state, task, 0, "ok".into(), None, None, None).await
    };
    let err = result(state_for(&f.db, f.colleague).await)
        .await
        .expect_err("colleague refused");
    assert!(is_actor_refusal(&err), "{err:?}");
    let done = result(state_for(&f.db, f.member).await)
        .await
        .expect("a team member records the result");
    assert!(done.completed_at.is_some());
}

#[tokio::test]
async fn cancel_wo_lets_the_creator_cancel_a_draft_and_refuses_a_colleague() {
    let f = fixture().await;
    let wo = new_wo(&f.db, &f.t, f.colleague, "Draft by colleague").await;
    let cancel = |who: i32, rv: i64| crate::wo::domain::WoCancelInput {
        id: wo,
        expected_row_version: rv,
        actor_id: i64::from(who),
        cancel_reason: "Saisi en double".into(),
    };
    let rv = row_version(&f.db, wo).await;
    let err = crate::commands::wo::cancel_wo_impl(&state_for(&f.db, f.member).await, cancel(f.member, rv))
        .await
        .expect_err("not their draft");
    assert!(is_actor_refusal(&err), "{err:?}");
    let cancelled = crate::commands::wo::cancel_wo_impl(&state_for(&f.db, f.colleague).await, cancel(f.colleague, rv))
        .await
        .expect("creator cancels the draft");
    assert_eq!(cancelled.status_code.as_deref(), Some("cancelled"));
}

#[tokio::test]
async fn a_crew_assignment_ending_today_as_a_date_still_counts_today() {
    let f = fixture().await;
    let ending_today = user(&f.db, "exa_ending_today").await;
    let tech = scalar(&f.db, "SELECT id FROM roles WHERE name = 'EXA technician A'").await;
    assign(&f.db, ending_today, tech, "org_node", Some(f.t.site_a)).await;
    let card = personnel_for(&f.db, ending_today, "ENDING").await;
    exec(
        &f.db,
        &format!(
            "INSERT INTO personnel_team_assignments (personnel_id, team_id, role_code, allocation_percent, is_lead, \
                valid_from, valid_to) VALUES ({card}, {}, 'member', 100.0, 0, '2020-01-01', date('now'))",
            f.team
        ),
    )
    .await;
    execute(&f, ending_today, OT_EDIT, f.wo)
        .await
        .expect("in force to the end of its last day");
    // Ended yesterday (a date), or a moment ago (a timestamp): no longer a member.
    exec(
        &f.db,
        &format!("UPDATE personnel_team_assignments SET valid_to = date('now', '-1 day') WHERE personnel_id = {card}"),
    )
    .await;
    assert!(execute(&f, ending_today, OT_EDIT, f.wo).await.is_err());
    exec(
        &f.db,
        &format!(
            "UPDATE personnel_team_assignments SET valid_to = strftime('%Y-%m-%dT%H:%M:%SZ', 'now', '-1 minute') \
             WHERE personnel_id = {card}"
        ),
    )
    .await;
    assert!(execute(&f, ending_today, OT_EDIT, f.wo).await.is_err());
    // Starting tomorrow (a date): not yet.
    exec(
        &f.db,
        &format!(
            "UPDATE personnel_team_assignments SET valid_from = date('now', '+1 day'), valid_to = NULL \
             WHERE personnel_id = {card}"
        ),
    )
    .await;
    assert!(execute(&f, ending_today, OT_EDIT, f.wo).await.is_err());
}

// ═══════════════════════════════════════════════════════════════════════════════
// Naming the planner (CMMS Advisor 2026-11-06): ot.approve or plan.confirm at the site
// ═══════════════════════════════════════════════════════════════════════════════

fn plan_input(wo: i64, rv: i64, planner: i32) -> crate::wo::execution::WoPlanInput {
    crate::wo::execution::WoPlanInput {
        wo_id: wo,
        actor_id: 0,
        expected_row_version: rv,
        planner_id: Some(i64::from(planner)),
        planned_start: None,
        planned_end: None,
        shift: None,
        shift_class_version_id: None,
        clear_shift: false,
        expected_duration_hours: Some(2.0),
        planned_crew_size: None,
        clear_crew_size: false,
        urgency_code: None,
        planned_downtime_hours: None,
    }
}

fn is_people_refusal(err: &AppError) -> bool {
    matches!(err, AppError::ValidationFailed(msgs) if msgs.iter().any(|m| m.starts_with(codes::PEOPLE_RIGHT_REQUIRED)))
}

#[tokio::test]
async fn a_colleague_cannot_name_themselves_planner_and_an_unchanged_planner_passes() {
    let f = fixture().await;
    set_status(&f.db, f.wo, "planning").await;
    let rv = row_version(&f.db, f.wo).await;
    let err =
        crate::commands::wo::plan_wo_impl(&state_for(&f.db, f.colleague).await, plan_input(f.wo, rv, f.colleague))
            .await
            .expect_err("self-promotion refused");
    assert!(is_people_refusal(&err), "{err:?}");
    assert_eq!(row_version(&f.db, f.wo).await, rv, "nothing written");
    // The planner already recorded: the colleague plans the dates as before.
    let kept = crate::commands::wo::plan_wo_impl(&state_for(&f.db, f.colleague).await, plan_input(f.wo, rv, f.planner))
        .await
        .expect("unchanged planner passes");
    assert_eq!(kept.planner_id, Some(i64::from(f.planner)));
}

/// CMMS Advisor 2026-11-06, option (b): without the right, the dates, duration and priority are
/// saved and the planner stays empty ("planificateur à désigner"); a `0` is no planner.
#[tokio::test]
async fn without_the_right_planning_is_saved_with_the_planner_left_to_be_named() {
    let f = fixture().await;
    set_status(&f.db, f.wo, "planning").await;
    exec(
        &f.db,
        &format!("UPDATE work_orders SET planner_id = NULL WHERE id = {}", f.wo),
    )
    .await;
    let colleague = state_for(&f.db, f.colleague).await;
    let mut none = plan_input(f.wo, row_version(&f.db, f.wo).await, f.colleague);
    none.planner_id = None;
    none.expected_duration_hours = Some(3.0);
    let saved = crate::commands::wo::plan_wo_impl(&colleague, none)
        .await
        .expect("planned without a planner");
    assert_eq!(saved.planner_id, None, "planner to be named");
    assert_eq!(saved.expected_duration_hours, Some(3.0));
    let mut zero = plan_input(f.wo, saved.row_version, f.colleague);
    zero.planner_id = Some(0);
    let saved = crate::commands::wo::plan_wo_impl(&colleague, zero)
        .await
        .expect("a 0 is no planner");
    assert_eq!(saved.planner_id, None, "0 is never written");
}

#[tokio::test]
async fn an_approver_or_a_plan_confirm_holder_names_the_planner() {
    let f = fixture().await;
    set_status(&f.db, f.wo, "planning").await;
    let confirmer = user(&f.db, "exa_confirmer").await;
    let confirm_role = role(
        &f.db,
        "EXA plan confirm A",
        &[
            OT_VIEW,
            OT_EDIT,
            crate::rbac::permissions::PLAN_EDIT,
            crate::rbac::permissions::PLAN_CONFIRM,
        ],
    )
    .await;
    assign(&f.db, confirmer, confirm_role, "org_node", Some(f.t.site_a)).await;
    // Each names a different planner, so each is a real change (not an unchanged value).
    for (who, target) in [(f.approver, f.colleague), (confirmer, f.member)] {
        let rv = row_version(&f.db, f.wo).await;
        let planned = crate::commands::wo::plan_wo_impl(&state_for(&f.db, who).await, plan_input(f.wo, rv, target))
            .await
            .unwrap_or_else(|e| panic!("user {who} names the planner: {e:?}"));
        assert_eq!(planned.planner_id, Some(i64::from(target)));
    }
    // plan.confirm on another site does not count.
    let other = user(&f.db, "exa_confirmer_b").await;
    assign(&f.db, other, confirm_role, "org_node", Some(f.t.site_b)).await;
    let tech = scalar(&f.db, "SELECT id FROM roles WHERE name = 'EXA technician A'").await;
    assign(&f.db, other, tech, "org_node", Some(f.t.site_a)).await;
    let err = actor::check_planner_change(&f.db, &map_of(&f.db, other).await, f.wo, Some(i64::from(other)))
        .await
        .expect_err("right on another site");
    assert!(is_people_refusal(&err), "{err:?}");
}

#[tokio::test]
async fn a_planner_given_at_creation_needs_the_right_at_the_new_site() {
    let f = fixture().await;
    let colleague = map_of(&f.db, f.colleague).await;
    let approver = map_of(&f.db, f.approver).await;
    let site = Some(f.t.site_a);
    actor::check_people_on_create(&f.db, &colleague, site, None, None)
        .await
        .expect("no planner given: nothing to check");
    let err = actor::check_people_on_create(&f.db, &colleague, site, None, Some(i64::from(f.colleague)))
        .await
        .expect_err("colleague names a planner");
    assert!(is_people_refusal(&err), "{err:?}");
    actor::check_people_on_create(&f.db, &approver, site, None, Some(i64::from(f.colleague)))
        .await
        .expect("approver names a planner");
    let err = actor::check_people_on_create(&f.db, &approver, Some(f.t.site_b), None, Some(i64::from(f.colleague)))
        .await
        .expect_err("approver of site A on site B");
    assert!(is_people_refusal(&err), "{err:?}");
}

/// Through `create_wo`: a planner given at creation by a colleague is refused (nothing created);
/// the approver creates it with the planner; without a planner the colleague creates it.
#[tokio::test]
async fn create_wo_refuses_a_colleague_naming_a_planner() {
    let f = fixture().await;
    let equipment = scalar(&f.db, "SELECT id FROM equipment WHERE entity_sync_id = 'exa-eq-Leak'").await;
    let input = |planner: Option<i32>| crate::wo::domain::WoCreateInput {
        type_code: "corrective".into(),
        equipment_id: Some(equipment),
        location_id: None,
        source_di_id: None,
        source_inspection_anomaly_id: None,
        source_ram_ishikawa_diagram_id: None,
        source_ishikawa_flow_node_id: None,
        source_rca_cause_text: None,
        entity_id: None,
        planner_id: planner.map(i64::from),
        urgency_code: Some("normal".into()),
        subtype_code: None,
        title: "Fuite vanne".into(),
        description: None,
        notes: None,
        planned_start: None,
        planned_end: None,
        shift: None,
        expected_duration_hours: Some(1.0),
        creator_id: 0,
        requires_permit: None,
    };
    // The colleague also needs the create right (their role has none).
    let create = role(&f.db, "EXA creator A", &[OT_VIEW, crate::rbac::permissions::OT_CREATE]).await;
    assign(&f.db, f.colleague, create, "org_node", Some(f.t.site_a)).await;
    assign(&f.db, f.approver, create, "org_node", Some(f.t.site_a)).await;
    let before = scalar(&f.db, "SELECT COUNT(*) FROM work_orders").await;
    let err = crate::commands::wo::create_wo_impl(&state_for(&f.db, f.colleague).await, input(Some(f.colleague)))
        .await
        .expect_err("a colleague names a planner");
    assert!(is_people_refusal(&err), "{err:?}");
    assert_eq!(
        scalar(&f.db, "SELECT COUNT(*) FROM work_orders").await,
        before,
        "nothing created"
    );
    let created = crate::commands::wo::create_wo_impl(&state_for(&f.db, f.approver).await, input(Some(f.colleague)))
        .await
        .expect("the approver names the planner");
    assert_eq!(created.planner_id, Some(i64::from(f.colleague)));
    let plain = crate::commands::wo::create_wo_impl(&state_for(&f.db, f.colleague).await, input(None))
        .await
        .expect("created without a planner");
    assert_eq!(plain.planner_id, None);
}

/// The list filter "Planificateur à désigner" (CMMS Advisor 2026-11-06, option b): the work orders
/// without a planner only (none, or an old `0`).
#[tokio::test]
async fn the_list_filter_shows_the_work_orders_without_a_planner() {
    let f = fixture().await;
    let unplanned = new_wo(&f.db, &f.t, f.colleague, "Sans planificateur").await;
    let zero = new_wo(&f.db, &f.t, f.colleague, "Planificateur zero").await;
    exec(
        &f.db,
        &format!("UPDATE work_orders SET planner_id = 0 WHERE id = {zero}"),
    )
    .await;
    let page = queries::list_work_orders(
        &f.db,
        queries::WoListFilter {
            planner_unassigned: Some(true),
            limit: 500,
            offset: 0,
            ..queries::WoListFilter::default()
        },
    )
    .await
    .expect("list");
    let ids: Vec<i64> = page.items.iter().map(|w| w.id).collect();
    assert!(ids.contains(&unplanned) && ids.contains(&zero), "{ids:?}");
    assert!(!ids.contains(&f.wo), "the fixture's work order has a planner");
    assert!(page.items.iter().all(|w| w.planner_id.unwrap_or(0) <= 0));
}
