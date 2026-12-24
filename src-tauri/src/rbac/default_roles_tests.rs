//! The technician's roles (owner decision of 2026-12-24, CMMS Advisor S6): the "Technicien" role
//! model holds what the phone asks for; on a new plant the delivered "Operator" role no longer
//! manages equipment, closes work orders nor assigns in an emergency; an administrator changes the
//! delivered role freely, and what they chose holds after a restart, on the other devices and on a
//! device that joins later.

use std::collections::BTreeSet;
use std::sync::atomic::AtomicBool;

use sea_orm::{ConnectionTrait, DatabaseConnection, DbBackend, Statement};

use crate::auth::rbac::{check_permission, PermissionScope};
use crate::auth::session_manager::AuthenticatedUser;
use crate::auth::signing_keys;
use crate::commands::admin_users::{update_role_impl, UpdateRoleInput};
use crate::commands::auth::{login_impl, LoginRequest};
use crate::commands::product_license::{
    bootstrap_initial_tenant_admin_in, record_activation_claim_for_tests, reset_local_tenant_runtime_data_impl,
    BootstrapInitialAdminInput,
};
use crate::rbac::permissions as p;
use crate::state::AppState;
use crate::sync::test_support::{exec, scalar_i64, started_device_db, TestServer};

const TENANT: &str = "tenant-technician-roles";
const PASSWORD: &str = "Chef-Usine-2026!Sur";
const OPERATOR: &str = "Operator";
const LOCKED_TECHNICIAN: &str = "Maintenance Technician";
/// What the "Operator" role of a new plant no longer holds.
const WITHDRAWN: [&str; 3] = [p::EQ_MANAGE, p::OT_CLOSE, p::OT_EMERGENCY_ASSIGN];

async fn rights(db: &impl ConnectionTrait, role: &str) -> BTreeSet<String> {
    db.query_all(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        "SELECT p.name AS name FROM role_permissions rp \
           JOIN roles r ON r.id = rp.role_id JOIN permissions p ON p.id = rp.permission_id \
          WHERE r.name = ? AND r.deleted_at IS NULL",
        [role.into()],
    ))
    .await
    .expect("rights")
    .iter()
    .map(|r| r.try_get::<String>("", "name").expect("name"))
    .collect()
}

async fn holds(db: &impl ConnectionTrait, role: &str, permission: &str) -> bool {
    rights(db, role).await.contains(permission)
}

async fn account_id(db: &DatabaseConnection, username: &str) -> i64 {
    scalar_i64(
        db,
        "SELECT id FROM user_accounts WHERE username = ?",
        vec![username.into()],
    )
    .await
}

/// `username` changes the role in the roles screen.
async fn change_role(db: &DatabaseConnection, username: &str, role: &str, add: &[&str], remove: &[&str]) {
    let list = |names: &[&str]| (!names.is_empty()).then(|| names.iter().map(|n| (*n).to_string()).collect());
    let caller = AuthenticatedUser {
        user_id: i32::try_from(account_id(db, username).await).expect("id"),
        username: username.into(),
        display_name: None,
        is_admin: false,
        force_password_change: false,
        tenant_id: TENANT.into(),
        token_tenant_id: TENANT.into(),
    };
    let role_id = scalar_i64(db, "SELECT id FROM roles WHERE name = ?", vec![role.into()]).await;
    let changed = update_role_impl(
        &AppState::new(db.clone()),
        &caller,
        UpdateRoleInput {
            role_id,
            description: None,
            add_permissions: list(add),
            remove_permissions: list(remove),
        },
    )
    .await
    .expect("role change");
    assert!(changed, "the role changed (+{add:?} -{remove:?})");
}

/// What every start of the app runs on the roles.
async fn restart(db: &DatabaseConnection) {
    crate::db::seeder::seed_system_data(db).await.expect("start");
}

/// An active account holding `role` plant-wide, granted by the account seeded on every test PC.
async fn account_with_role(db: &DatabaseConnection, username: &str, role: &str) {
    exec(
        db,
        "INSERT INTO user_accounts (entity_sync_id, username, display_name, identity_mode, is_active, is_admin, \
         force_password_change, created_at, updated_at) VALUES (?, ?, ?, 'local', 1, 0, 0, \
         '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')",
        vec![
            uuid::Uuid::new_v4().to_string().into(),
            username.into(),
            username.into(),
        ],
    )
    .await;
    exec(
        db,
        "INSERT INTO user_scope_assignments (entity_sync_id, user_id, role_id, scope_type, scope_reference, \
         assigned_by_id, created_at, updated_at, row_version) \
         SELECT ?, (SELECT id FROM user_accounts WHERE username = ?), id, 'tenant', ?, \
                (SELECT id FROM user_accounts WHERE username = 'admin'), \
                '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z', 1 \
           FROM roles WHERE name = ?",
        vec![
            uuid::Uuid::new_v4().to_string().into(),
            username.into(),
            TENANT.into(),
            role.into(),
        ],
    )
    .await;
}

/// The plant's first administrator (`is_admin`), whose changes of the roles the sync server accepts.
async fn first_administrator(db: &DatabaseConnection, username: &str) {
    account_with_role(db, username, "Administrator").await;
    exec(
        db,
        "UPDATE user_accounts SET is_admin = 1 WHERE username = ?",
        vec![username.into()],
    )
    .await;
}

/// The server holds the role: a device never sends the delivered ones.
async fn known_to_the_server(db: &DatabaseConnection, role_sync_id: &str) {
    exec(
        db,
        "INSERT INTO sync_entity_state (entity_type, entity_sync_id, synced_row_version, synced_payload_hash, source) \
         VALUES ('roles', ?, 1, 'hash', 'outbox_ack')",
        vec![role_sync_id.into()],
    )
    .await;
}

async fn records(db: &DatabaseConnection) -> i64 {
    scalar_i64(
        db,
        "SELECT COUNT(*) FROM rbac_settings WHERE key LIKE 'role_right_withdrawn:%'",
        vec![],
    )
    .await
}

async fn pending(db: &DatabaseConnection) -> i64 {
    scalar_i64(
        db,
        "SELECT COUNT(*) FROM system_config WHERE key = ?",
        vec![crate::rbac::withdrawn_rights::NEW_PLANT_PENDING_KEY.into()],
    )
    .await
}

/// The first administrator creates the plant on this PC, then signs in; the server knows their key.
async fn found_plant(db: &DatabaseConnection) {
    create_plant(db).await;
    login_impl(
        &AppState::new(db.clone()),
        LoginRequest {
            username: "chef".into(),
            password: PASSWORD.into(),
        },
        &AtomicBool::new(false),
    )
    .await
    .expect("first sign-in");
    let key = signing_keys::current_local_key(db, account_id(db, "chef").await)
        .await
        .expect("read")
        .expect("a key since the sign-in");
    signing_keys::mark_enrolled(db, &key.key_id).await.expect("enrolled");
}

async fn create_plant(db: &DatabaseConnection) {
    record_activation_claim_for_tests(db, TENANT, "fp-roles", "token-roles")
        .await
        .expect("claim");
    crate::sync::plant_join::confirm_empty_plant_for_tests(db, TENANT).await;
    bootstrap_initial_tenant_admin_in(
        db,
        BootstrapInitialAdminInput {
            username: "chef".into(),
            email: "chef@plant.example".into(),
            password: PASSWORD.into(),
            display_name: None,
        },
    )
    .await
    .expect("first administrator");
}

/// A PC or a phone joins the plant: its local data is reset, then it receives what the plant holds.
/// The sync server sends a joining device the live rows only, never a deletion (`snapshot.ts`).
async fn join(server: &mut TestServer, device: &str) -> DatabaseConnection {
    let db = started_device_db().await;
    reset_local_tenant_runtime_data_impl(&db).await.expect("reset");
    server.state.retain(|_, row| !row.deleted);
    receive(server, device, &db).await;
    db
}

/// Exchanges with the server; whether the rights in use here changed (the app then reads them again).
async fn receive(server: &mut TestServer, device: &str, db: &DatabaseConnection) -> bool {
    let report = server.exchange(device, db).await;
    assert!(
        report.conflicts == 0 && report.materialized.conflicts == 0 && report.materialized.errors.is_empty(),
        "{device}: {report:?}"
    );
    report.materialized.rights_changed
}

/// The "Technicien" role model opens what the phone asks for when a technician works with it: the
/// work order, request, equipment and part lists, the lists of Données de référence (failure codes,
/// delay reasons) and the synchronisation status.
#[tokio::test]
async fn the_technician_model_holds_what_the_phone_asks_for() {
    let db = crate::db::test_db::seeded().await;
    let stored: String = db
        .query_one(Statement::from_string(
            DbBackend::Sqlite,
            "SELECT module_set_json AS v FROM role_templates WHERE name = 'Technician Template'".to_string(),
        ))
        .await
        .expect("query")
        .expect("the model is stored")
        .try_get("", "v")
        .expect("text");
    let model: Vec<String> = serde_json::from_str(&stored).expect("list");

    // The administrator creates a role from the model (it copies the model's rights).
    exec(
        &db,
        "INSERT INTO roles (entity_sync_id, name, role_type, status, is_system, created_at, updated_at, row_version) \
         VALUES ('role-from-model', 'Technicien atelier', 'custom', 'active', 0, \
                 '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z', 1)",
        vec![],
    )
    .await;
    for right in &model {
        exec(
            &db,
            "INSERT INTO role_permissions (role_id, permission_id, granted_at) \
             SELECT (SELECT id FROM roles WHERE entity_sync_id = 'role-from-model'), id, '2026-01-01T00:00:00Z' \
               FROM permissions WHERE name = ?",
            vec![right.clone().into()],
        )
        .await;
    }
    account_with_role(&db, "tech.phone", "Technicien atelier").await;
    let technician = i32::try_from(account_id(&db, "tech.phone").await).expect("id");

    let mut refused = Vec::new();
    for asked in [
        p::OT_VIEW,
        p::OT_EDIT,
        p::DI_VIEW,
        p::DI_CREATE,
        p::EQ_VIEW,
        p::INV_VIEW,
        p::REF_VIEW,
        p::SYNC_VIEW,
    ] {
        if !check_permission(&db, technician, asked, &PermissionScope::Global)
            .await
            .expect("check")
        {
            refused.push(asked);
        }
    }
    assert!(refused.is_empty(), "the phone is refused {refused:?}");
}

/// A new plant's "Operator" role: the delivered list without the three rights; the old locked role
/// keeps the whole list.
#[tokio::test]
async fn a_new_plant_gives_its_operators_the_shorter_role() {
    let db = crate::db::test_db::seeded().await;
    let before = rights(&db, OPERATOR).await;
    let locked = rights(&db, LOCKED_TECHNICIAN).await;
    found_plant(&db).await;

    let expected: BTreeSet<String> = before
        .iter()
        .filter(|name| !WITHDRAWN.contains(&name.as_str()))
        .cloned()
        .collect();
    assert_eq!(rights(&db, OPERATOR).await, expected);
    assert!(expected.contains(p::INV_MANAGE) && expected.contains(p::PTW_ISSUE));
    assert_eq!(rights(&db, LOCKED_TECHNICIAN).await, locked);
    assert!(WITHDRAWN.iter().all(|right| locked.contains(*right)));
    crate::rbac::resolver::validate_hard_dependencies(&db, &expected.iter().cloned().collect())
        .await
        .expect("no right is left without the one it needs");

    restart(&db).await;
    assert_eq!(rights(&db, OPERATOR).await, expected, "the same after a restart");
}

/// The administrator gives each of the three back in the roles screen, then takes it away: every
/// start of the app keeps what they chose.
#[tokio::test]
async fn the_administrator_gives_each_right_back_and_a_restart_keeps_the_choice() {
    let db = crate::db::test_db::seeded().await;
    found_plant(&db).await;
    for right in WITHDRAWN {
        assert!(!holds(&db, OPERATOR, right).await, "{right}: not held on a new plant");
        change_role(&db, "chef", OPERATOR, &[right], &[]).await;
        restart(&db).await;
        assert!(holds(&db, OPERATOR, right).await, "{right}: given back, kept");
        change_role(&db, "chef", OPERATOR, &[], &[right]).await;
        restart(&db).await;
        assert!(!holds(&db, OPERATOR, right).await, "{right}: taken away again, kept");
        change_role(&db, "chef", OPERATOR, &[right], &[]).await;
        restart(&db).await;
        assert!(holds(&db, OPERATOR, right).await, "{right}: given back again, kept");
    }
}

/// A device that joins a new plant holds the same technician roles as its first PC.
#[tokio::test]
async fn a_device_joining_a_new_plant_gets_the_same_roles() {
    let mut server = TestServer::new();
    let first = started_device_db().await;
    found_plant(&first).await;
    receive(&mut server, "first", &first).await;

    let phone = join(&mut server, "phone").await;
    for role in [OPERATOR, LOCKED_TECHNICIAN] {
        assert_eq!(rights(&phone, role).await, rights(&first, role).await, "{role}");
    }
    for right in WITHDRAWN {
        assert!(!holds(&phone, OPERATOR, right).await, "{right} on the phone");
    }
    restart(&phone).await;
    assert_eq!(rights(&phone, OPERATOR).await, rights(&first, OPERATOR).await);

    // Given back: the phone and a device that joins later hold it too.
    change_role(&first, "chef", OPERATOR, &[p::OT_CLOSE], &[]).await;
    receive(&mut server, "first", &first).await;
    receive(&mut server, "phone", &phone).await;
    let late = join(&mut server, "late").await;
    for db in [&phone, &late] {
        assert!(holds(db, OPERATOR, p::OT_CLOSE).await);
        assert!(!holds(db, OPERATOR, p::EQ_MANAGE).await);
        restart(db).await;
        assert_eq!(rights(db, OPERATOR).await, rights(&first, OPERATOR).await);
    }
}

/// A plant already installed: what an administrator removes from a delivered role is removed on
/// every device, the connected one and the one that joins later, and what they give back comes back.
#[tokio::test]
async fn a_delivered_right_removed_by_the_administrator_is_removed_on_every_device() {
    let mut server = TestServer::new();
    let first = started_device_db().await;
    first_administrator(&first, "plant.admin").await;
    receive(&mut server, "first", &first).await;
    let connected = join(&mut server, "connected").await;
    assert!(holds(&connected, OPERATOR, p::EQ_MANAGE).await, "as delivered");

    change_role(&first, "plant.admin", OPERATOR, &[], &[p::EQ_MANAGE]).await;
    receive(&mut server, "first", &first).await;
    assert!(
        receive(&mut server, "connected", &connected).await,
        "the open session reads its rights again"
    );
    assert!(
        !holds(&connected, OPERATOR, p::EQ_MANAGE).await,
        "gone on arrival, without a restart"
    );
    let late = join(&mut server, "late").await;
    let mut kept = Vec::new();
    for (device, db) in [("connected", &connected), ("late", &late)] {
        restart(db).await;
        if holds(db, OPERATOR, p::EQ_MANAGE).await {
            kept.push(device);
        }
        assert!(
            holds(db, LOCKED_TECHNICIAN, p::EQ_MANAGE).await,
            "{device}: locked role"
        );
    }
    assert!(kept.is_empty(), "still held on {kept:?}");

    change_role(&first, "plant.admin", OPERATOR, &[p::EQ_MANAGE], &[]).await;
    receive(&mut server, "first", &first).await;
    receive(&mut server, "connected", &connected).await;
    receive(&mut server, "late", &late).await;
    for db in [&connected, &late] {
        restart(db).await;
        assert!(holds(db, OPERATOR, p::EQ_MANAGE).await, "given back everywhere");
    }
}

/// What the first PC tells the others is the first administrator's own change (the sync server
/// refuses it otherwise), written once, with a line in the history of administration changes.
#[tokio::test]
async fn the_new_plant_record_is_the_first_administrators_change_and_written_once() {
    let db = started_device_db().await;
    found_plant(&db).await;
    let recorded = "SELECT COUNT(*) FROM sync_capture_journal j \
                      JOIN user_accounts u ON u.entity_sync_id = j.captured_session_user_sync_id \
                     WHERE j.entity_type = 'rbac_settings' AND u.username = 'chef'";
    assert_eq!(scalar_i64(&db, recorded, vec![]).await, 3);
    assert_eq!(
        scalar_i64(
            &db,
            "SELECT COUNT(*) FROM sync_capture_journal WHERE entity_type = 'role_permissions'",
            vec![]
        )
        .await,
        0,
        "the delivered rights themselves are never sent"
    );
    let events = "SELECT COUNT(*) FROM admin_change_events e JOIN roles r ON r.id = e.target_role_id \
                   WHERE e.action = 'role_updated' AND r.name = 'Operator'";
    assert_eq!(scalar_i64(&db, events, vec![]).await, 1);

    let chef = account_id(&db, "chef").await;
    crate::rbac::withdrawn_rights::record_new_plant(&db, chef)
        .await
        .expect("next sign-in");
    assert_eq!(scalar_i64(&db, events, vec![]).await, 1, "once");
}

/// A plant installed before this version keeps its technician role as it is after the update.
#[tokio::test]
async fn an_installed_plant_is_not_changed_by_the_update() {
    use crate::migrations::m20261224_000312_technician_model_phone_rights::{ADDED, MODEL};
    use sea_orm_migration::MigratorTrait;
    let db =
        crate::sync::test_support::started_db_before_migration("m20261224_000312_technician_model_phone_rights").await;
    account_with_role(&db, "plant.admin", "Administrator").await;
    let operator = rights(&db, OPERATOR).await;
    let locked = rights(&db, LOCKED_TECHNICIAN).await;
    assert!(WITHDRAWN.iter().all(|right| operator.contains(*right)));
    // The model as the earlier version stored it, and a role made from it.
    let stored = "SELECT module_set_json AS v FROM role_templates WHERE name = ?";
    let model = |raw: Option<String>| -> Vec<String> { serde_json::from_str(&raw.expect("model")).expect("list") };
    let earlier: Vec<String> = model(crate::sync::test_support::scalar_opt_text(&db, stored, vec![MODEL.into()]).await)
        .into_iter()
        .filter(|right| !ADDED.contains(&right.as_str()))
        .collect();
    exec(
        &db,
        "UPDATE role_templates SET module_set_json = ? WHERE name = ?",
        vec![serde_json::to_string(&earlier).expect("json").into(), MODEL.into()],
    )
    .await;

    crate::migrations::Migrator::up(&db, None).await.expect("update");
    restart(&db).await;

    assert_eq!(rights(&db, OPERATOR).await, operator);
    assert_eq!(rights(&db, LOCKED_TECHNICIAN).await, locked);
    let updated = model(crate::sync::test_support::scalar_opt_text(&db, stored, vec![MODEL.into()]).await);
    assert_eq!(updated.len(), earlier.len() + ADDED.len());
    assert!(earlier.iter().all(|right| updated.contains(right)));
    assert!(ADDED.iter().all(|right| updated.iter().any(|held| held == right)));
}

/// The record of a withdrawn right takes away a delivered right only: never one an administrator
/// gave, never one of a locked role; and it is gone with the plant after a local reset.
#[tokio::test]
async fn a_withdrawal_touches_neither_a_locked_role_nor_a_right_an_administrator_gave() {
    let db = started_device_db().await;
    account_with_role(&db, "plant.admin", "Administrator").await;
    let withdraw = "INSERT INTO rbac_settings (key, value) \
                    SELECT 'role_right_withdrawn:' || entity_sync_id || ':' || ?, '1' FROM roles WHERE name = ?";
    exec(&db, withdraw, vec![p::EQ_MANAGE.into(), LOCKED_TECHNICIAN.into()]).await;
    exec(&db, withdraw, vec![p::EQ_MANAGE.into(), OPERATOR.into()]).await;
    exec(&db, withdraw, vec![p::OT_CLOSE.into(), OPERATOR.into()]).await;
    exec(
        &db,
        "UPDATE role_permissions SET granted_by_id = (SELECT id FROM user_accounts WHERE username = 'plant.admin') \
          WHERE role_id = (SELECT id FROM roles WHERE name = ?) \
            AND permission_id = (SELECT id FROM permissions WHERE name = ?)",
        vec![OPERATOR.into(), p::OT_CLOSE.into()],
    )
    .await;

    restart(&db).await;
    assert!(holds(&db, LOCKED_TECHNICIAN, p::EQ_MANAGE).await, "locked role");
    assert!(holds(&db, OPERATOR, p::OT_CLOSE).await, "given by an administrator");
    assert!(!holds(&db, OPERATOR, p::EQ_MANAGE).await, "delivered right withdrawn");

    reset_local_tenant_runtime_data_impl(&db).await.expect("reset");
    assert!(
        holds(&db, OPERATOR, p::EQ_MANAGE).await,
        "another plant starts as delivered"
    );
}

/// Someone who may edit the roles but not the plant settings: the sync server would refuse the
/// record from them, so none is written; the removal holds on their PC, as before.
#[tokio::test]
async fn an_editor_without_the_settings_right_records_nothing_the_server_would_refuse() {
    let db = started_device_db().await;
    exec(
        &db,
        "INSERT INTO roles (entity_sync_id, name, role_type, status, is_system, created_at, updated_at, row_version) \
         VALUES ('role-editor', 'Role editor', 'custom', 'active', 0, \
                 '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z', 1)",
        vec![],
    )
    .await;
    exec(
        &db,
        "INSERT INTO role_permissions (role_id, permission_id, granted_at, granted_by_id) \
         SELECT (SELECT id FROM roles WHERE entity_sync_id = 'role-editor'), id, '2026-01-01T00:00:00Z', \
                (SELECT id FROM user_accounts WHERE username = 'admin') \
           FROM permissions WHERE name = ?",
        vec![p::ADM_ROLES.into()],
    )
    .await;
    known_to_the_server(&db, "role-editor").await;
    account_with_role(&db, "role.editor", "Role editor").await;

    change_role(&db, "role.editor", OPERATOR, &[], &[p::EQ_MANAGE]).await;
    restart(&db).await;
    assert!(!holds(&db, OPERATOR, p::EQ_MANAGE).await);
    assert_eq!(records(&db).await, 0);
}

/// Another administrator (the delivered "Administrator" role, not the plant's first): the sync
/// server does not know the delivered rights and would refuse the record. None is written; the
/// removal and the giving back hold on their PC. Once a role made in the plant gives them
/// `adm.settings`, the server accepts it and the record is written.
#[tokio::test]
async fn another_administrators_removal_stays_on_their_pc_unless_the_server_knows_their_right() {
    let db = started_device_db().await;
    first_administrator(&db, "plant.admin").await;
    account_with_role(&db, "second.admin", "Administrator").await;
    let changes: [(&[&str], &[&str], bool); 3] = [
        (&[], &[p::EQ_MANAGE], false),
        (&[p::EQ_MANAGE], &[], true),
        (&[], &[p::EQ_MANAGE], false),
    ];
    for (add, remove, held) in changes {
        change_role(&db, "second.admin", OPERATOR, add, remove).await;
        restart(&db).await;
        assert_eq!(holds(&db, OPERATOR, p::EQ_MANAGE).await, held);
        assert_eq!(records(&db).await, 0);
    }

    exec(
        &db,
        "INSERT INTO roles (entity_sync_id, name, role_type, status, is_system, created_at, updated_at, row_version) \
         VALUES ('role-plant', 'Plant settings', 'custom', 'active', 0, \
                 '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z', 1)",
        vec![],
    )
    .await;
    exec(
        &db,
        "INSERT INTO role_permissions (role_id, permission_id, granted_at, granted_by_id) \
         SELECT (SELECT id FROM roles WHERE entity_sync_id = 'role-plant'), id, '2026-01-01T00:00:00Z', \
                (SELECT id FROM user_accounts WHERE username = 'plant.admin') \
           FROM permissions WHERE name = ?",
        vec![p::ADM_SETTINGS.into()],
    )
    .await;
    exec(
        &db,
        "INSERT INTO user_scope_assignments (entity_sync_id, user_id, role_id, scope_type, scope_reference, \
         assigned_by_id, created_at, updated_at, row_version) \
         SELECT 'second-settings', (SELECT id FROM user_accounts WHERE username = 'second.admin'), id, 'tenant', ?, \
                (SELECT id FROM user_accounts WHERE username = 'plant.admin'), \
                '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z', 1 \
           FROM roles WHERE entity_sync_id = 'role-plant'",
        vec![TENANT.into()],
    )
    .await;
    change_role(&db, "second.admin", OPERATOR, &[], &[p::OT_CLOSE]).await;
    assert_eq!(records(&db).await, 0, "the role has not reached the server yet");
    known_to_the_server(&db, "role-plant").await;
    change_role(&db, "second.admin", OPERATOR, &[], &[p::OT_EMERGENCY_ASSIGN]).await;
    assert_eq!(records(&db).await, 1);
}

/// `adm.settings` added by the first administrator to a delivered role: the server never received
/// that role, so it gives none of its rights there and would refuse the record.
#[tokio::test]
async fn a_right_added_to_a_delivered_role_does_not_make_its_holder_known_to_the_server() {
    let db = started_device_db().await;
    first_administrator(&db, "plant.admin").await;
    change_role(&db, "plant.admin", OPERATOR, &[p::ADM_SETTINGS, p::ADM_ROLES], &[]).await;
    account_with_role(&db, "technician", OPERATOR).await;
    change_role(&db, "technician", OPERATOR, &[], &[p::EQ_MANAGE]).await;
    assert!(!holds(&db, OPERATOR, p::EQ_MANAGE).await);
    assert_eq!(records(&db).await, 0);
}

/// The first administrator did not sign in yet on the PC that created the plant: another
/// administrator's sign-in there writes nothing the server would refuse, and the first one's still
/// records it.
#[tokio::test]
async fn the_new_plant_record_waits_for_the_first_administrator() {
    let db = started_device_db().await;
    create_plant(&db).await;
    assert!(
        !holds(&db, OPERATOR, p::EQ_MANAGE).await,
        "already the shorter role here"
    );
    account_with_role(&db, "second.admin", "Administrator").await;
    let second = account_id(&db, "second.admin").await;
    crate::rbac::withdrawn_rights::record_new_plant(&db, second)
        .await
        .expect("another administrator");
    assert_eq!((records(&db).await, pending(&db).await), (0, 1));

    let chef = account_id(&db, "chef").await;
    crate::rbac::withdrawn_rights::record_new_plant(&db, chef)
        .await
        .expect("the first administrator");
    assert_eq!((records(&db).await, pending(&db).await), (3, 0));
}

/// A PC that created a plant, then was reset before its first administrator signed in, takes no
/// right away from the plant it joins next.
#[tokio::test]
async fn a_reset_forgets_the_record_a_new_plant_was_waiting_for() {
    let db = started_device_db().await;
    create_plant(&db).await;
    assert_eq!(pending(&db).await, 1);
    reset_local_tenant_runtime_data_impl(&db).await.expect("reset");
    assert_eq!(pending(&db).await, 0);
    first_administrator(&db, "installed.admin").await;
    crate::rbac::withdrawn_rights::record_new_plant(&db, account_id(&db, "installed.admin").await)
        .await
        .expect("sign-in");
    assert_eq!(records(&db).await, 0);
    assert!(holds(&db, OPERATOR, p::EQ_MANAGE).await, "as delivered");
}

/// A right removed by the earlier version (on that PC only): given back, then removed again, it
/// leaves every device, the one that joins later included.
#[tokio::test]
async fn a_right_removed_before_the_update_is_given_back_then_removed_everywhere() {
    let mut server = TestServer::new();
    let first = started_device_db().await;
    first_administrator(&first, "plant.admin").await;
    receive(&mut server, "first", &first).await;
    let connected = join(&mut server, "connected").await;
    exec(
        &first,
        "DELETE FROM role_permissions WHERE role_id = (SELECT id FROM roles WHERE name = ?) \
            AND permission_id = (SELECT id FROM permissions WHERE name = ?)",
        vec![OPERATOR.into(), p::EQ_MANAGE.into()],
    )
    .await;

    change_role(&first, "plant.admin", OPERATOR, &[p::EQ_MANAGE], &[]).await;
    receive(&mut server, "first", &first).await;
    change_role(&first, "plant.admin", OPERATOR, &[], &[p::EQ_MANAGE]).await;
    receive(&mut server, "first", &first).await;
    receive(&mut server, "connected", &connected).await;
    let late = join(&mut server, "late").await;
    for (device, db) in [("first", &first), ("connected", &connected), ("late", &late)] {
        restart(db).await;
        assert!(!holds(db, OPERATOR, p::EQ_MANAGE).await, "{device}");
    }
}
