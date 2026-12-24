//! First steps on a real migrated + seeded database: each tick comes from the plant's records and
//! goes with them, a person sees only the steps they can do, and an existing plant is never new.

use sea_orm::{ConnectionTrait, DatabaseConnection, DbBackend, Statement};

use super::first_steps::{all_newer, build_first_steps, FirstStepState, FirstSteps, FirstStepsAccess, FirstStepsList};

const EVERYTHING: FirstStepsAccess = FirstStepsAccess {
    sets_up: true,
    site: true,
    machine: true,
    people: true,
    order: true,
    close_order: true,
};

/// A plant with its company unit only (`ROOT`), the way the activation leaves it.
async fn new_plant() -> DatabaseConnection {
    let db = crate::db::test_db::seeded().await;
    for sql in [
        "INSERT OR IGNORE INTO org_structure_models (id, entity_sync_id, version_number, status, created_at, updated_at) \
         VALUES (1, 'fs-model', 1, 'active', datetime('now'), datetime('now'))",
        "INSERT OR IGNORE INTO org_node_types (id, entity_sync_id, structure_model_id, code, label, is_active, \
         created_at, updated_at) VALUES (1, 'fs-type', 1, 'ROOT', 'Entreprise', 1, datetime('now'), datetime('now'))",
        "INSERT OR IGNORE INTO org_nodes (id, entity_sync_id, code, name, node_type_id, status, created_at, \
         updated_at, structure_model_id) VALUES (1, 'fs-root', 'ROOT-1', 'SARL Test', 1, 'active', \
         datetime('now'), datetime('now'), 1)",
    ] {
        exec(&db, sql).await;
    }
    db
}

async fn exec(db: &DatabaseConnection, sql: &str) {
    db.execute(Statement::from_string(DbBackend::Sqlite, sql.to_string()))
        .await
        .unwrap_or_else(|e| panic!("{sql}: {e}"));
}

async fn read(db: &DatabaseConnection) -> FirstSteps {
    build_first_steps(db, EVERYTHING).await.expect("first steps")
}

async fn list(db: &DatabaseConnection) -> FirstStepsList {
    read(db).await.list.expect("list")
}

fn done(name: &str) -> Option<FirstStepState> {
    Some(FirstStepState {
        done: true,
        done_with: Some(name.to_string()),
    })
}

fn to_do() -> Option<FirstStepState> {
    Some(FirstStepState {
        done: false,
        done_with: None,
    })
}

async fn person(db: &DatabaseConnection, code: &str, name: &str) {
    exec(
        db,
        &format!(
            "INSERT INTO personnel (employee_code, full_name, employment_type, employment_origin, \
             employment_status, availability_status, row_version) \
             VALUES ('{code}', '{name}', 'employee', 'internal', 'active', 'available', 1)"
        ),
    )
    .await;
}

async fn machine(db: &DatabaseConnection) {
    exec(
        db,
        "INSERT INTO equipment (entity_sync_id, asset_id_code, name, lifecycle_status, installed_at_node_id, \
         created_at, updated_at) VALUES ('fs-eq', 'PMP-01', 'Pompe de reprise', 'active_in_service', 1, \
         datetime('now'), datetime('now'))",
    )
    .await;
}

async fn order(db: &DatabaseConnection, code: &str, status: &str) {
    exec(
        db,
        &format!(
            "INSERT INTO work_orders (code, type_id, status_id, entity_id, title, primary_responsible_id, \
             row_version, created_at, updated_at) VALUES ('{code}', \
             (SELECT rv.id FROM reference_values rv JOIN reference_sets rs ON rs.id = rv.set_id \
              JOIN reference_domains d ON d.id = rs.domain_id \
              WHERE d.code = 'WORK.ORDER_TYPES' AND rs.status = 'published' AND rv.code = 'corrective'), \
             (SELECT id FROM work_order_statuses WHERE code = '{status}'), 1, '{code}', \
             (SELECT id FROM user_accounts WHERE username = 'admin'), 1, datetime('now'), datetime('now'))"
        ),
    )
    .await;
}

#[tokio::test]
async fn an_empty_plant_has_every_step_to_do_and_the_company_is_not_a_site() {
    let db = new_plant().await;
    let steps = read(&db).await;
    assert!(steps.not_started);
    assert!(!steps.machine_exists);
    assert_eq!(
        steps.list,
        Some(FirstStepsList {
            site: to_do(),
            machine: to_do(),
            team: to_do(),
            technician: to_do(),
            only_administrator_person: None,
            order: to_do(),
            close_order: to_do(),
            order_to_close_id: None,
        })
    );
}

#[tokio::test]
async fn each_step_is_ticked_by_its_record_and_loses_its_tick_with_it() {
    let db = new_plant().await;
    exec(
        &db,
        "INSERT INTO org_nodes (entity_sync_id, code, name, node_type_id, parent_id, status, created_at, \
         updated_at, structure_model_id) VALUES ('fs-site', 'SITE-1', 'Usine de Rouiba', 1, 1, 'active', \
         datetime('now'), datetime('now'), 1)",
    )
    .await;
    machine(&db).await;
    exec(
        &db,
        "INSERT INTO teams (entity_sync_id, code, name, team_type, primary_node_id, status, created_at, \
         updated_at) VALUES ('fs-team', 'EQ-1', 'Maintenance', 'maintenance', 1, 'active', datetime('now'), \
         datetime('now'))",
    )
    .await;
    person(&db, "TEC-1", "Karim Benali").await;
    order(&db, "OT-FS-1", "in_progress").await;

    let l = list(&db).await;
    assert_eq!(l.site, done("Usine de Rouiba"));
    assert_eq!(l.machine, done("PMP-01 · Pompe de reprise"));
    assert_eq!(l.team, done("Maintenance"));
    assert_eq!(l.technician, done("Karim Benali"));
    assert_eq!(l.order, done("OT-FS-1"));
    assert_eq!(l.close_order, to_do());
    assert!(l.order_to_close_id.is_some());

    order(&db, "OT-FS-2", "closed").await;
    exec(
        &db,
        "UPDATE work_orders SET status_id = (SELECT id FROM work_order_statuses WHERE code = 'cancelled') \
         WHERE code = 'OT-FS-1'",
    )
    .await;
    let l = list(&db).await;
    assert_eq!(l.close_order, done("OT-FS-2"));
    assert_eq!(l.order_to_close_id, None);

    exec(&db, "UPDATE equipment SET deleted_at = datetime('now')").await;
    exec(
        &db,
        "UPDATE org_nodes SET status = 'inactive' WHERE parent_id IS NOT NULL",
    )
    .await;
    exec(&db, "UPDATE teams SET status = 'inactive'").await;
    exec(&db, "UPDATE personnel SET employment_status = 'terminated'").await;
    let l = list(&db).await;
    assert_eq!(l.machine, to_do());
    assert_eq!(l.site, to_do());
    assert_eq!(l.team, to_do());
    assert_eq!(l.technician, to_do());
}

#[tokio::test]
async fn a_cancelled_order_is_not_a_first_order_but_the_plant_has_started() {
    let db = new_plant().await;
    order(&db, "OT-FS-1", "cancelled").await;
    let steps = read(&db).await;
    assert!(!steps.not_started);
    assert_eq!(steps.list.expect("list").order, to_do());
}

#[tokio::test]
async fn the_administrators_own_file_is_told_apart_from_a_technician() {
    let db = new_plant().await;
    person(&db, "ADM-1", "Samir Haddad").await;
    exec(
        &db,
        "UPDATE user_accounts SET is_active = 1, is_admin = 1, \
         personnel_id = (SELECT id FROM personnel WHERE employee_code = 'ADM-1') WHERE username = 'admin'",
    )
    .await;
    let l = list(&db).await;
    assert_eq!(l.technician, to_do());
    assert_eq!(l.only_administrator_person.as_deref(), Some("Samir Haddad"));

    person(&db, "TEC-1", "Karim Benali").await;
    let l = list(&db).await;
    assert_eq!(l.technician, done("Karim Benali"));
    assert_eq!(l.only_administrator_person, None);
}

#[tokio::test]
async fn only_the_steps_the_person_can_do_are_given() {
    let db = new_plant().await;
    machine(&db).await;
    let access = FirstStepsAccess {
        sets_up: true,
        machine: true,
        ..FirstStepsAccess::default()
    };
    let l = build_first_steps(&db, access).await.expect("steps").list.expect("list");
    assert_eq!(l.machine, done("PMP-01 · Pompe de reprise"));
    assert_eq!(
        (l.site, l.team, l.technician, l.order, l.close_order),
        (None, None, None, None, None)
    );

    // Somebody who does not set up the plant gets no list and no name, whatever else they may do.
    let access = FirstStepsAccess {
        sets_up: false,
        ..EVERYTHING
    };
    let steps = build_first_steps(&db, access).await.expect("steps");
    assert_eq!(steps.list, None);
    assert!(steps.machine_exists);
}

#[tokio::test]
async fn a_plant_started_with_sample_data_has_no_list() {
    let db = new_plant().await;
    crate::settings::set_setting(
        &db,
        "tenant.initial_bootstrap",
        "device",
        r#"{"version":1,"tenant_id":"t","root_org_node_id":1,"demo_seeded":true,"bootstrapped_at":"2026-12-24T08:00:00Z"}"#,
        None,
        "test",
    )
    .await
    .expect("setting");
    assert_eq!(read(&db).await.list, None);
}

#[tokio::test]
async fn a_plant_is_new_only_when_every_account_is_newer_than_the_guidance() {
    let db = new_plant().await;
    exec(
        &db,
        "UPDATE seaql_migrations SET applied_at = strftime('%s', '2026-12-24 00:01:00')",
    )
    .await;
    for (created, expected) in [
        ("2026-12-24T00:01:00Z", true),
        ("2026-12-24 00:02:00", true),
        ("2026-12-24T00:00:59Z", false),
        ("not a date", false),
    ] {
        exec(&db, &format!("UPDATE user_accounts SET created_at = '{created}'")).await;
        assert_eq!(read(&db).await.new_plant, expected, "{created}");
    }

    // One older account, even deleted, makes it an existing plant.
    exec(&db, "UPDATE user_accounts SET created_at = '2026-12-24T00:02:00Z'").await;
    exec(
        &db,
        "INSERT INTO user_accounts (entity_sync_id, username, display_name, identity_mode, is_active, is_admin, \
         force_password_change, created_at, updated_at, deleted_at) VALUES ('fs-old', 'old', 'Old', 'local', 0, 0, \
         0, '2026-01-01T08:00:00Z', '2026-01-01T08:00:00Z', '2026-02-01T08:00:00Z')",
    )
    .await;
    assert!(!read(&db).await.new_plant);

    exec(&db, "DELETE FROM user_accounts WHERE username = 'old'").await;
    assert!(read(&db).await.new_plant);

    // An account received from the server and not applied yet may be an older one.
    exec(
        &db,
        "INSERT INTO sync_inbox (server_batch_id, checkpoint_token, entity_type, entity_sync_id, operation, \
         row_version, payload_json, payload_hash, apply_status) \
         VALUES ('b-1', 'cp-1', 'user_accounts', 'fs-waiting', 'upsert', 1, '{}', 'h-1', 'pending')",
    )
    .await;
    assert!(!read(&db).await.new_plant);
    exec(&db, "DELETE FROM sync_inbox WHERE entity_sync_id = 'fs-waiting'").await;

    // An earlier migration applied "after" this one: the clock was wrong at the update.
    let move_first = |time: &str| {
        format!(
            "UPDATE seaql_migrations SET applied_at = strftime('%s', '2026-12-24 {time}') \
             WHERE version = (SELECT MIN(version) FROM seaql_migrations)"
        )
    };
    exec(&db, &move_first("00:01:30")).await;
    assert!(!read(&db).await.new_plant);
    exec(&db, &move_first("00:01:00")).await;
    assert!(read(&db).await.new_plant);

    // The date of the guidance is unknown: silent.
    exec(
        &db,
        "DELETE FROM seaql_migrations WHERE version = 'm20261224_000312_technician_model_phone_rights'",
    )
    .await;
    assert!(!read(&db).await.new_plant);
}

#[test]
fn a_wrong_clock_never_makes_an_existing_plant_new() {
    let at = |text: &str| text.parse::<chrono::DateTime<chrono::Utc>>().expect("date");
    let accounts = |dates: &[&str]| dates.iter().map(|d| Some((*d).to_string())).collect::<Vec<_>>();
    let now = at("2027-01-10T08:00:00Z");
    let since = at("2027-01-05T08:00:00Z");

    assert!(all_newer(since, now, &accounts(&["2027-01-05T08:10:00Z"])));
    // The PC believed it was 2020 when it was updated: every real account looks newer.
    assert!(!all_newer(
        at("2020-01-01T00:00:00Z"),
        now,
        &accounts(&["2026-03-01T08:00:00Z"])
    ));
    // An account from the future: one of the two clocks is wrong.
    assert!(!all_newer(since, now, &accounts(&["2027-02-01T08:00:00Z"])));
    assert!(!all_newer(since, now, &accounts(&[])));
    assert!(!all_newer(since, now, &[None]));
}

/// The four clicks of the Organisation screen's guide (`FirstSiteGuide.tsx`, `first-site.ts`), on a
/// company exactly as its activation leaves it: draft, levels and rules, site, publication. A
/// person must never be stopped on the way.
#[tokio::test]
async fn a_company_just_activated_reaches_its_first_site_in_service() {
    use crate::org::node_types::{create_node_type, CreateNodeTypePayload};
    use crate::org::nodes::{create_org_node, CreateOrgNodePayload};
    use crate::org::relationship_rules::{create_rule, CreateRelationshipRulePayload};
    use crate::org::structure_model::{fork_draft_from_published, CreateStructureModelPayload};
    use crate::org::validation::{publish_model_with_remap, validate_draft_model_for_publish};

    async fn id(db: &DatabaseConnection, sql: String) -> i64 {
        db.query_one(Statement::from_string(DbBackend::Sqlite, sql.clone()))
            .await
            .unwrap_or_else(|e| panic!("{sql}: {e}"))
            .unwrap_or_else(|| panic!("{sql}: no row"))
            .try_get_by_index::<i64>(0)
            .unwrap_or_else(|e| panic!("{sql}: {e}"))
    }

    let db = crate::db::test_db::seeded().await;
    let record = serde_json::json!({
        "schema_version": 1,
        "key_sha256": "test",
        "submitted_at": "2026-12-24T08:00:00Z",
        "status": "active",
        "pending_online_validation": false,
        "activation_claim": {
            "tenant_id": "tenant-fs",
            "license_id": "licence-fs",
            "machine_fingerprint": "pc-fs",
            "activation_token": "token-fs",
            "tenant_display_name": "Briqueterie du Centre",
        },
        "reconciliation": { "retry_attempt": 0 },
        "diagnostics": [],
        "company_display_name": "Briqueterie du Centre",
    });
    crate::settings::set_setting(
        &db,
        "product.license_onboarding",
        "device",
        &record.to_string(),
        None,
        "test activation",
    )
    .await
    .expect("licence record");
    crate::db::tenant_bootstrap::bootstrap_from_activation_claim(&db, None)
        .await
        .expect("tenant bootstrap");
    assert_eq!(list(&db).await.site, to_do());

    let admin = i32::try_from(id(&db, "SELECT id FROM user_accounts WHERE username = 'admin'".into()).await)
        .expect("administrator id");
    let draft = fork_draft_from_published(&db, &CreateStructureModelPayload { description: None }, admin)
        .await
        .expect("draft")
        .id;
    let company_level = id(
        &db,
        format!("SELECT id FROM org_node_types WHERE structure_model_id = {draft} AND is_root_type = 1"),
    )
    .await;
    let company = id(
        &db,
        format!(
            "SELECT id FROM org_nodes WHERE structure_model_id = {draft} AND parent_id IS NULL AND deleted_at IS NULL"
        ),
    )
    .await;

    let mut levels = vec![i32::try_from(company_level).expect("level id")];
    for (code, label, owns_work) in [
        ("SITE", "Site", true),
        ("WORKSHOP", "Atelier", false),
        ("LINE", "Ligne", false),
    ] {
        let level = create_node_type(
            &db,
            CreateNodeTypePayload {
                structure_model_id: draft,
                code: code.into(),
                label: label.into(),
                icon_key: None,
                color: None,
                depth_hint: None,
                can_host_assets: true,
                can_own_work: owns_work,
                can_carry_cost_center: true,
                can_aggregate_kpis: true,
                can_receive_permits: true,
                is_root_type: false,
            },
        )
        .await
        .expect(code);
        levels.push(level.id);
    }
    for (parent, child) in [(0, 1), (1, 2), (1, 3), (2, 3)] {
        create_rule(
            &db,
            CreateRelationshipRulePayload {
                structure_model_id: draft,
                parent_type_id: levels[parent],
                child_type_id: levels[child],
                min_children: None,
                max_children: None,
            },
        )
        .await
        .expect("rule");
    }
    create_org_node(
        &db,
        CreateOrgNodePayload {
            code: "SITE-1".into(),
            name: "Usine de Rouiba".into(),
            node_type_id: i64::from(levels[1]),
            parent_id: Some(company),
            description: None,
            cost_center_code: None,
            external_reference: None,
            effective_from: None,
            erp_reference: None,
            notes: None,
            structure_model_id: i64::from(draft),
        },
        admin,
    )
    .await
    .expect("site");
    // Not in service yet: the step is not ticked by the draft.
    assert_eq!(list(&db).await.site, to_do());

    let checks = validate_draft_model_for_publish(&db, i64::from(draft))
        .await
        .expect("checks");
    assert!(checks.can_publish, "{checks:?}");
    publish_model_with_remap(&db, i64::from(draft), admin)
        .await
        .expect("publication");
    assert_eq!(list(&db).await.site, done("Usine de Rouiba"));
}
