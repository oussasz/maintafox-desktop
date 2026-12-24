//! Four-eyes on PM plans and the people recorded on them (migration 308, `pm::four_eyes`).

use sea_orm::{ConnectionTrait, DatabaseConnection, DbBackend, Statement};

use crate::auth::scope::Anchor;
use crate::errors::AppError;
use crate::pm::domain::{
    CreatePmPlanInput, CreatePmPlanVersionInput, PmPlan, PmPlanVersion, PublishPmPlanVersionInput,
    TransitionPmPlanLifecycleInput,
};
use crate::pm::queries;
use crate::reliability::study::decisions::{SelfApprovalRule, SELF_APPROVAL_SETTING};

pub(super) async fn exec(db: &DatabaseConnection, sql: &str) {
    db.execute(Statement::from_string(DbBackend::Sqlite, sql.to_string()))
        .await
        .unwrap_or_else(|e| panic!("{sql}: {e}"));
}

pub(super) async fn scalar(db: &DatabaseConnection, sql: &str) -> Option<i64> {
    db.query_one(Statement::from_string(DbBackend::Sqlite, sql.to_string()))
        .await
        .expect("query")
        .and_then(|r| r.try_get_by_index::<Option<i64>>(0).expect("value"))
}

/// Site 1 (a planning site) with equipment P-101 installed there.
pub(super) async fn setup() -> DatabaseConnection {
    let db = crate::db::test_db::seeded().await;
    for sql in [
        "INSERT OR IGNORE INTO org_structure_models
            (id, entity_sync_id, version_number, status, description, activated_at, created_at, updated_at)
         VALUES (1, 'pm4e_model', 1, 'active', 'PM model', strftime('%Y-%m-%dT%H:%M:%SZ','now'),
                 strftime('%Y-%m-%dT%H:%M:%SZ','now'), strftime('%Y-%m-%dT%H:%M:%SZ','now'))",
        "INSERT OR IGNORE INTO org_node_types
            (id, entity_sync_id, structure_model_id, code, label, can_host_assets, can_own_work, is_root_type, is_active, created_at, updated_at)
         VALUES (1, 'pm4e_type', 1, 'SITE', 'Site', 1, 1, 1, 1,
                 strftime('%Y-%m-%dT%H:%M:%SZ','now'), strftime('%Y-%m-%dT%H:%M:%SZ','now'))",
        "UPDATE org_node_types SET can_own_work = 1 WHERE id = 1",
        "INSERT OR IGNORE INTO org_nodes
            (id, entity_sync_id, code, name, node_type_id, parent_id, ancestor_path, depth, status,
             created_at, updated_at, row_version, structure_model_id)
         VALUES (1, 'pm4e_node', 'SITE-1', 'Site', 1, NULL, '/', 0, 'active',
                 strftime('%Y-%m-%dT%H:%M:%SZ','now'), strftime('%Y-%m-%dT%H:%M:%SZ','now'), 1, 1)",
        "INSERT OR IGNORE INTO equipment (id, entity_sync_id, asset_id_code, name, lifecycle_status, installed_at_node_id, created_at, updated_at)
         VALUES (1, 'pm4e_eq', 'P-101', 'Pompe de reprise', 'active_in_service', 1,
                 strftime('%Y-%m-%dT%H:%M:%SZ','now'), strftime('%Y-%m-%dT%H:%M:%SZ','now'))",
    ] {
        exec(&db, sql).await;
    }
    db
}

/// An account (`username`), with the Administrator role plant-wide when `rights`; its id.
pub(super) async fn person(db: &DatabaseConnection, username: &str, rights: bool) -> i64 {
    exec(
        db,
        &format!(
            "INSERT INTO user_accounts (entity_sync_id, username, display_name, identity_mode, is_active, is_admin, \
             force_password_change, created_at, updated_at) VALUES ('user-sync-{username}', '{username}', \
             '{username}', 'local', 1, 0, 0, strftime('%Y-%m-%dT%H:%M:%SZ','now'), strftime('%Y-%m-%dT%H:%M:%SZ','now'))"
        ),
    )
    .await;
    let id = scalar(
        db,
        &format!("SELECT id FROM user_accounts WHERE username = '{username}'"),
    )
    .await
    .expect("account");
    if rights {
        exec(
            db,
            &format!(
                "INSERT INTO user_scope_assignments (entity_sync_id, user_id, role_id, scope_type, scope_reference, \
                 created_at, updated_at, row_version) SELECT 'pm4e-usa-{username}', {id}, id, 'tenant', NULL, \
                 strftime('%Y-%m-%dT%H:%M:%SZ','now'), strftime('%Y-%m-%dT%H:%M:%SZ','now'), 1 \
                 FROM roles WHERE name = 'Administrator'"
            ),
        )
        .await;
    }
    id
}

pub(super) fn sync_of(username: &str) -> String {
    format!("user-sync-{username}")
}

/// Opts planning site `node` out of four-eyes (the per-site rule reliability decisions use).
pub(super) async fn opt_out(db: &DatabaseConnection, node: i64) {
    exec(
        db,
        &format!(
            "INSERT INTO site_settings (entity_sync_id, site_node_id, setting_key, value_json) \
             VALUES ('pm4e-site-{node}', {node}, '{SELF_APPROVAL_SETTING}', 'true')"
        ),
    )
    .await;
}

fn code_of(err: AppError) -> String {
    match err {
        AppError::OrgValidationFailed(issues) => issues.first().map(|i| i.code.clone()).unwrap_or_default(),
        other => panic!("expected a coded refusal, got {other:?}"),
    }
}

pub(super) async fn plan_by(db: &DatabaseConnection, code: &str, author: i64) -> PmPlan {
    queries::create_pm_plan(
        db,
        CreatePmPlanInput {
            code: code.to_string(),
            title: format!("{code} title"),
            description: None,
            asset_scope_type: "equipment".to_string(),
            asset_scope_id: Some(1),
            strategy_type: "fixed".to_string(),
            criticality_value_id: None,
            assigned_team_id: None,
            requires_shutdown: false,
            requires_permit: false,
            is_active: Some(true),
        },
        author,
    )
    .await
    .expect("create plan")
}

pub(super) async fn transition(
    db: &DatabaseConnection,
    plan: &PmPlan,
    next: &str,
    actor: i64,
) -> Result<PmPlan, AppError> {
    queries::transition_pm_plan_lifecycle(
        db,
        TransitionPmPlanLifecycleInput {
            plan_id: plan.id,
            expected_row_version: plan.row_version,
            next_status: next.to_string(),
        },
        actor,
    )
    .await
}

pub(super) async fn version_by(db: &DatabaseConnection, plan_id: i64, author: i64) -> PmPlanVersion {
    queries::create_pm_plan_version(
        db,
        plan_id,
        CreatePmPlanVersionInput {
            effective_from: "2026-01-01T00:00:00Z".to_string(),
            effective_to: None,
            trigger_definition_json: r#"{"interval_unit":"day","interval_value":30}"#.to_string(),
            task_package_json: None,
            required_parts_json: None,
            required_skills_json: Some("[]".to_string()),
            required_tools_json: None,
            estimated_duration_hours: None,
            planned_crew_size: None,
            estimated_labor_cost: None,
            estimated_parts_cost: None,
            estimated_service_cost: None,
            change_reason: None,
        },
        author,
    )
    .await
    .expect("create version")
}

async fn publish(db: &DatabaseConnection, v: &PmPlanVersion, actor: i64) -> Result<PmPlanVersion, AppError> {
    queries::publish_pm_plan_version(
        db,
        PublishPmPlanVersionInput {
            version_id: v.id,
            expected_row_version: v.row_version,
        },
        actor,
    )
    .await
}

/// The approver is neither the creator nor the proposer where the site keeps four-eyes; the
/// site's opt-out allows it, flagged, and the people are shown by name.
#[tokio::test]
async fn plan_approval_is_four_eyes_unless_the_site_opted_out() {
    let db = setup().await;
    let author = person(&db, "pm4e_author", true).await;
    let reviewer = person(&db, "pm4e_reviewer", true).await;

    let plan = plan_by(&db, "PM-4E-1", author).await;
    let proposed = transition(&db, &plan, "proposed", author).await.expect("propose");
    assert_eq!(proposed.proposed_by_name.as_deref(), Some("pm4e_author"));
    let err = transition(&db, &proposed, "approved", author)
        .await
        .expect_err("self-approval");
    assert_eq!(code_of(err), "PM_APPROVER_IS_AUTHOR");
    assert!(crate::pm::four_eyes::check_plan_approval(&db, plan.id, author)
        .await
        .is_err());
    assert_eq!(
        crate::pm::four_eyes::check_plan_approval(&db, plan.id, reviewer)
            .await
            .expect("second person"),
        false
    );
    let approved = transition(&db, &proposed, "approved", reviewer).await.expect("approve");
    assert_eq!(approved.approved_by_name.as_deref(), Some("pm4e_reviewer"));
    assert_eq!(approved.created_by_name.as_deref(), Some("pm4e_author"));
    assert_eq!(approved.self_approved, Some(0));

    // The site opts out: the author approves, flagged.
    opt_out(&db, 1).await;
    let plan = plan_by(&db, "PM-4E-2", author).await;
    let proposed = transition(&db, &plan, "proposed", author).await.expect("propose");
    let approved = transition(&db, &proposed, "approved", author)
        .await
        .expect("self-approval allowed");
    assert_eq!(approved.self_approved, Some(1));

    // Back to draft clears the proposal: a fresh proposal is needed.
    let plan = plan_by(&db, "PM-4E-3", author).await;
    let proposed = transition(&db, &plan, "proposed", author).await.expect("propose");
    let draft = transition(&db, &proposed, "draft", author)
        .await
        .expect("back to draft");
    assert_eq!(draft.proposed_by_name, None);
    assert!(approved.approved_by_name.is_some());
}

/// The version's author (creator or last change) does not publish it where four-eyes applies; the
/// opt-out allows it flagged.
#[tokio::test]
async fn version_publish_is_four_eyes_unless_the_site_opted_out() {
    let db = setup().await;
    let author = person(&db, "pm4e_vauthor", true).await;
    let reviewer = person(&db, "pm4e_vreviewer", true).await;
    let plan = plan_by(&db, "PM-4E-V1", author).await;
    let proposed = transition(&db, &plan, "proposed", author).await.expect("propose");
    transition(&db, &proposed, "approved", reviewer).await.expect("approve");

    let v = version_by(&db, plan.id, author).await;
    let err = publish(&db, &v, author).await.expect_err("self-publish");
    assert_eq!(code_of(err), "PM_PUBLISHER_IS_AUTHOR");
    let published = publish(&db, &v, reviewer).await.expect("publish");
    assert_eq!(published.published_by_name.as_deref(), Some("pm4e_vreviewer"));
    assert_eq!(published.self_published, Some(0));
    // A published version is not published again: who published it stays recorded.
    let third = person(&db, "pm4e_vthird", true).await;
    match publish(&db, &published, third).await {
        Err(AppError::ValidationFailed(messages)) => assert!(
            messages
                .iter()
                .any(|m| m.starts_with("GATE_PM_VERSION_NOT_DRAFT_PUBLISH")),
            "{messages:?}"
        ),
        other => panic!("expected the draft-only refusal, got {other:?}"),
    }
    let kept = scalar(
        &db,
        &format!("SELECT published_by_id FROM pm_plan_versions WHERE id = {}", v.id),
    )
    .await;
    assert_eq!(kept, Some(reviewer));

    opt_out(&db, 1).await;
    let v2 = version_by(&db, plan.id, author).await;
    let published = publish(&db, &v2, author).await.expect("self-publish allowed");
    assert_eq!(published.self_published, Some(1));
}

/// Rows written before migration 308 name nobody: never taken as written by someone else.
#[tokio::test]
async fn old_rows_without_authors_need_a_new_proposal_or_edit() {
    let db = setup().await;
    let author = person(&db, "pm4e_oauthor", true).await;
    let reviewer = person(&db, "pm4e_oreviewer", true).await;
    let plan = plan_by(&db, "PM-4E-OLD", author).await;
    let proposed = transition(&db, &plan, "proposed", author).await.expect("propose");
    exec(
        &db,
        &format!(
            "UPDATE pm_plans SET created_by_id = NULL, proposed_by_id = NULL, changed_by_id = NULL WHERE id = {}",
            plan.id
        ),
    )
    .await;
    let err = transition(&db, &proposed, "approved", reviewer)
        .await
        .expect_err("proposer unknown");
    assert_eq!(code_of(err), "PM_APPROVAL_AUTHOR_UNKNOWN");
    // Proposed again: approvable.
    let draft = transition(&db, &proposed, "draft", author)
        .await
        .expect("back to draft");
    let proposed = transition(&db, &draft, "proposed", author)
        .await
        .expect("propose again");
    let approved = transition(&db, &proposed, "approved", reviewer).await.expect("approve");

    let v = version_by(&db, approved.id, author).await;
    exec(
        &db,
        &format!(
            "UPDATE pm_plan_versions SET created_by_id = NULL, changed_by_id = NULL WHERE id = {}",
            v.id
        ),
    )
    .await;
    let err = publish(&db, &v, reviewer).await.expect_err("writer unknown");
    assert_eq!(code_of(err), "PM_PUBLISH_AUTHOR_UNKNOWN");
}

/// A plant-wide plan (or one without a site) may be self-approved only where every planning site
/// allows it.
#[tokio::test]
async fn a_plant_wide_plan_takes_the_strictest_site_rule() {
    let db = setup().await;
    exec(
        &db,
        "INSERT OR IGNORE INTO org_nodes (id, entity_sync_id, code, name, node_type_id, parent_id, ancestor_path, \
         depth, status, created_at, updated_at, row_version, structure_model_id) VALUES (2, 'pm4e_node2', 'SITE-2', \
         'Site 2', 1, NULL, '/', 0, 'active', strftime('%Y-%m-%dT%H:%M:%SZ','now'), \
         strftime('%Y-%m-%dT%H:%M:%SZ','now'), 1, 1)",
    )
    .await;
    // Every planning site opts out, then site 2 keeps four-eyes again.
    exec(
        &db,
        &format!(
            "INSERT INTO site_settings (entity_sync_id, site_node_id, setting_key, value_json) \
             SELECT 'pm4e-every-' || n.id, n.id, '{SELF_APPROVAL_SETTING}', 'true' FROM org_nodes n \
             JOIN org_node_types t ON t.id = n.node_type_id AND t.can_own_work = 1 \
             WHERE n.deleted_at IS NULL AND n.id NOT IN (SELECT site_node_id FROM site_settings WHERE setting_key = '{SELF_APPROVAL_SETTING}')"
        ),
    )
    .await;
    assert_eq!(
        crate::pm::four_eyes::rule_at(&db, Anchor::Plant).await.expect("rule"),
        SelfApprovalRule::Allowed
    );
    assert_eq!(
        crate::pm::four_eyes::rule_at(&db, Anchor::Node(1)).await.expect("rule"),
        SelfApprovalRule::Allowed
    );
    exec(&db, &format!("UPDATE site_settings SET value_json = 'false' WHERE site_node_id = 2 AND setting_key = '{SELF_APPROVAL_SETTING}'")).await;
    assert_ne!(
        crate::pm::four_eyes::rule_at(&db, Anchor::Plant).await.expect("rule"),
        SelfApprovalRule::Allowed
    );
    assert_ne!(
        crate::pm::four_eyes::rule_at(&db, Anchor::Unknown).await.expect("rule"),
        SelfApprovalRule::Allowed
    );
    // Site 1 still allows its own plans.
    assert_eq!(
        crate::pm::four_eyes::rule_at(&db, Anchor::Node(1)).await.expect("rule"),
        SelfApprovalRule::Allowed
    );
}

/// A plan written here records its creator and the person of its last change.
#[tokio::test]
async fn a_local_write_records_the_person() {
    let db = setup().await;
    let author = person(&db, "pm4e_sauthor", true).await;
    let plan = plan_by(&db, "PM-4E-S1", author).await;
    let changed = scalar(
        &db,
        &format!("SELECT changed_by_id FROM pm_plans WHERE id = {}", plan.id),
    )
    .await;
    assert_eq!(changed, Some(author));
    let created = scalar(
        &db,
        &format!("SELECT created_by_id FROM pm_plans WHERE id = {}", plan.id),
    )
    .await;
    assert_eq!(created, Some(author));
}

/// Sets the plan rule of `node` to the stored text `value`, or removes it.
pub(super) async fn plan_rule(db: &DatabaseConnection, node: i64, value: Option<&str>) {
    let key = crate::pm::four_eyes::PLAN_SELF_APPROVAL_SETTING;
    exec(
        db,
        &format!("DELETE FROM site_settings WHERE site_node_id = {node} AND setting_key = '{key}'"),
    )
    .await;
    if let Some(value) = value {
        exec(
            db,
            &format!(
                "INSERT INTO site_settings (entity_sync_id, site_node_id, setting_key, value_json) \
                 VALUES ('pm4e-plan-rule-{node}', {node}, '{key}', '{value}')"
            ),
        )
        .await;
    }
}

/// Never set, the plan rule leaves the shared rule in charge, as before it existed. Set, it decides
/// alone; a value that cannot be read is strict, never "not set".
#[tokio::test]
async fn the_plan_rule_decides_alone_once_set_and_follows_the_shared_rule_before() {
    use SelfApprovalRule::{Allowed, FourEyes};
    let db = setup().await;
    let at_site = || async { crate::pm::four_eyes::rule_at(&db, Anchor::Node(1)).await.expect("rule") };
    assert_eq!(at_site().await, FourEyes, "nothing set");
    plan_rule(&db, 1, Some("true")).await;
    assert_eq!(at_site().await, Allowed, "the plan rule alone");
    plan_rule(&db, 1, Some("yes please")).await;
    assert_eq!(at_site().await, FourEyes, "unreadable");

    plan_rule(&db, 1, None).await;
    opt_out(&db, 1).await;
    assert_eq!(at_site().await, Allowed, "never set: the shared rule, as before");
    plan_rule(&db, 1, Some("false")).await;
    assert_eq!(at_site().await, FourEyes, "off, whatever the shared rule says");
    plan_rule(&db, 1, Some("yes please")).await;
    assert_eq!(at_site().await, FourEyes, "unreadable, whatever the shared rule says");

    // The Settings page shows what applies while the rule is not set.
    let shown = || async {
        let views = crate::settings::site::list_site_settings(&db, crate::pm::four_eyes::PLAN_SELF_APPROVAL_SETTING)
            .await
            .expect("rules");
        let v = views.iter().find(|v| v.site_node_id == 1).expect("site");
        (v.value, v.value_unreadable, v.default_value)
    };
    assert_eq!(shown().await, (None, true, false));
    plan_rule(&db, 1, None).await;
    assert_eq!(shown().await, (None, false, true), "follows the shared rule");
    exec(&db, "DELETE FROM site_settings").await;
    assert_eq!(shown().await, (None, false, false));
}

/// One manager alone: with the plan rule on, they approve their plan and publish its version, both
/// flagged and counted this month; switched off, the next one is refused again. The shared rule was
/// never touched.
#[tokio::test]
async fn under_the_plan_rule_the_author_approves_and_publishes_their_plan() {
    let db = setup().await;
    let author = person(&db, "pm4e_alone", true).await;
    let plan = plan_by(&db, "PM-ALONE-1", author).await;
    let proposed = transition(&db, &plan, "proposed", author).await.expect("propose");
    let err = transition(&db, &proposed, "approved", author)
        .await
        .expect_err("not switched on yet");
    assert_eq!(code_of(err), "PM_APPROVER_IS_AUTHOR");

    plan_rule(&db, 1, Some("true")).await;
    let approved = transition(&db, &proposed, "approved", author).await.expect("approve");
    assert_eq!(approved.self_approved, Some(1), "flagged");
    let version = version_by(&db, plan.id, author).await;
    let published = publish(&db, &version, author).await.expect("publish");
    assert_eq!(published.self_published, Some(1), "flagged");
    let views = crate::settings::site::list_site_settings(&db, crate::pm::four_eyes::PLAN_SELF_APPROVAL_SETTING)
        .await
        .expect("rules");
    let here = views.iter().find(|v| v.site_node_id == 1).expect("site");
    assert_eq!(here.self_decisions_this_month, Some(2), "an approval and a publication");

    plan_rule(&db, 1, Some("false")).await;
    let version = version_by(&db, plan.id, author).await;
    let err = publish(&db, &version, author).await.expect_err("switched off");
    assert_eq!(code_of(err), "PM_PUBLISHER_IS_AUTHOR");
}

/// A plan for the whole plant needs the rule at every planning site, each by its own rule: the plan
/// rule where it is set, the shared one elsewhere.
#[tokio::test]
async fn a_plant_wide_plan_needs_the_plan_rule_at_every_site() {
    let db = setup().await;
    let sites = crate::settings::site::planning_sites(&db).await.expect("sites");
    assert!(sites.contains(&1));
    exec(
        &db,
        "INSERT INTO org_nodes (id, entity_sync_id, code, name, node_type_id, parent_id, ancestor_path, \
         depth, status, created_at, updated_at, row_version, structure_model_id) VALUES (902, 'pm4e_node902', \
         'SITE-902', 'Site 902', 1, NULL, '/', 0, 'active', strftime('%Y-%m-%dT%H:%M:%SZ','now'), \
         strftime('%Y-%m-%dT%H:%M:%SZ','now'), 1, 1)",
    )
    .await;
    let plant = || async {
        crate::pm::four_eyes::rule_at(&db, Anchor::Plant).await.expect("rule") == SelfApprovalRule::Allowed
    };
    for site in &sites {
        plan_rule(&db, *site, Some("true")).await;
    }
    assert!(!plant().await, "one site is missing");
    opt_out(&db, 902).await;
    assert!(plant().await, "the last site follows its shared rule");
    plan_rule(&db, 902, Some("false")).await;
    assert!(!plant().await);
}
