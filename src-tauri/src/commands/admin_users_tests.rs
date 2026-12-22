//! Admin user / role lifecycle: filters, reasons, scope validation and the admin change ledger.

use sea_orm::{ConnectionTrait, DatabaseConnection, DbBackend, Statement};

use super::*;
use crate::state::AppState;

async fn scalar_i64(db: &DatabaseConnection, sql: &str, values: Vec<sea_orm::Value>) -> i64 {
    db.query_one(Statement::from_sql_and_values(DbBackend::Sqlite, sql, values))
        .await
        .expect("query")
        .expect("row")
        .try_get::<i64>("", "v")
        .expect("decode")
}

async fn admin_caller(db: &DatabaseConnection) -> AuthenticatedUser {
    let id = scalar_i64(db, "SELECT id AS v FROM user_accounts WHERE username = 'admin'", vec![]).await;
    AuthenticatedUser {
        user_id: i32::try_from(id).expect("fits"),
        username: "admin".into(),
        display_name: None,
        is_admin: true,
        force_password_change: false,
        tenant_id: "tenant-test".into(),
        token_tenant_id: "tenant-test".into(),
    }
}

async fn insert_user(db: &DatabaseConnection, username: &str) -> i64 {
    let now = chrono::Utc::now().to_rfc3339();
    db.execute(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        "INSERT INTO user_accounts \
         (entity_sync_id, username, identity_mode, password_hash, is_active, is_admin, \
          force_password_change, failed_login_attempts, created_at, updated_at, row_version) \
         VALUES (?, ?, 'local', 'x', 1, 0, 0, 0, ?, ?, 1)",
        [
            format!("{username}-sync").into(),
            username.into(),
            now.clone().into(),
            now.into(),
        ],
    ))
    .await
    .expect("insert user");
    scalar_i64(
        db,
        "SELECT id AS v FROM user_accounts WHERE username = ?",
        vec![username.into()],
    )
    .await
}

async fn role_id(db: &DatabaseConnection, name: &str) -> i64 {
    scalar_i64(db, "SELECT id AS v FROM roles WHERE name = ?", vec![name.into()]).await
}

/// Site 1 with an area 2 below it (active structure model).
async fn seed_org(db: &DatabaseConnection) {
    for sql in [
        "INSERT OR IGNORE INTO org_structure_models (id, entity_sync_id, version_number, status, created_at, updated_at) \
         VALUES (901, 'adm-model', 1, 'active', datetime('now'), datetime('now'))",
        "INSERT OR IGNORE INTO org_node_types (id, entity_sync_id, structure_model_id, code, label, is_active, created_at, updated_at) \
         VALUES (901, 'adm-nt', 901, 'SITE', 'Site', 1, datetime('now'), datetime('now'))",
        "INSERT OR IGNORE INTO org_nodes (id, entity_sync_id, structure_model_id, code, name, node_type_id, status, created_at, updated_at) \
         VALUES (901, 'adm-site', 901, 'SITE-A', 'Site A', 901, 'active', datetime('now'), datetime('now'))",
        "INSERT OR IGNORE INTO org_nodes (id, entity_sync_id, structure_model_id, code, name, node_type_id, parent_id, status, created_at, updated_at) \
         VALUES (902, 'adm-area', 901, 'AREA-A1', 'Area A1', 901, 901, 'active', datetime('now'), datetime('now'))",
    ] {
        db.execute(Statement::from_string(DbBackend::Sqlite, sql.to_string()))
            .await
            .expect("seed org");
    }
}

async fn ledger_count(db: &DatabaseConnection, action: &str, result: &str) -> i64 {
    scalar_i64(
        db,
        "SELECT COUNT(*) AS v FROM admin_change_events WHERE action = ? AND apply_result = ?",
        vec![action.into(), result.into()],
    )
    .await
}

fn assign(user_id: i64, role_id: i64, scope_type: &str, reference: Option<&str>) -> AssignRoleScopeInput {
    AssignRoleScopeInput {
        user_id,
        role_id,
        scope_type: scope_type.into(),
        scope_reference: reference.map(str::to_string),
        valid_from: None,
        valid_to: None,
        end_plant_wide_assignment_ids: Vec::new(),
    }
}

/// A plant-wide assignment names no tenant or this plant's licence tenant, never another text: it
/// travels to the other PCs unchanged.
#[tokio::test]
async fn plant_wide_assignment_names_no_tenant_or_the_licence_tenant() {
    let db = crate::db::test_db::seeded().await;
    let state = AppState::new(db.clone());
    let caller = admin_caller(&db).await;
    let user = insert_user(&db, "tenant_scope_user").await;
    let readonly = role_id(&db, "Readonly").await;

    for reference in ["tenant-other", "plant-01"] {
        let refused = assign_role_scope_impl(
            &state,
            &caller,
            assign(user, readonly, "tenant", Some(reference)),
            false,
            None,
        )
        .await;
        assert!(
            matches!(refused, Err(AppError::ValidationFailed(_))),
            "{reference} without an activated licence"
        );
    }
    crate::commands::product_license::record_activation_claim_for_tests(&db, "plant-01", "fp-scope", "token-scope")
        .await
        .expect("activation");
    let refused = assign_role_scope_impl(
        &state,
        &caller,
        assign(user, readonly, "tenant", Some("tenant-other")),
        false,
        None,
    )
    .await;
    assert!(matches!(refused, Err(AppError::ValidationFailed(_))), "another tenant");
    assign_role_scope_impl(
        &state,
        &caller,
        assign(user, readonly, "tenant", Some("plant-01")),
        false,
        None,
    )
    .await
    .expect("the licence tenant");
    validate_tenant_reference(&db, "tenant", None).await.expect("no tenant");
    validate_tenant_reference(&db, "tenant", Some(" "))
        .await
        .expect("blank");
    validate_tenant_reference(&db, "site", Some("anything"))
        .await
        .expect("not a plant-wide scope");
}

/// Every plant-wide row is one scope: a role given plant-wide from the screens (no tenant named)
/// replaces a plant-wide role recorded with the licence tenant (first administrator, user
/// creation), and a blank reference is stored as none.
#[tokio::test]
async fn a_plant_wide_role_replaces_the_plant_wide_role_naming_the_tenant() {
    let db = crate::db::test_db::seeded().await;
    let state = AppState::new(db.clone());
    let caller = admin_caller(&db).await;
    let user = insert_user(&db, "plant_wide_replace").await;
    let readonly = role_id(&db, "Readonly").await;
    let supervisor = role_id(&db, "Supervisor").await;
    crate::commands::product_license::record_activation_claim_for_tests(&db, "plant-01", "fp-replace", "token-replace")
        .await
        .expect("activation");
    assign_role_scope_impl(
        &state,
        &caller,
        assign(user, readonly, "tenant", Some("plant-01")),
        false,
        None,
    )
    .await
    .expect("plant-wide role naming the tenant");
    assign_role_scope_impl(
        &state,
        &caller,
        assign(user, supervisor, "tenant", Some(" ")),
        false,
        None,
    )
    .await
    .expect("plant-wide role from the screens");

    let live = |sql: &'static str| {
        let db = db.clone();
        async move { scalar_i64(&db, sql, vec![user.into()]).await }
    };
    assert_eq!(
        live("SELECT COUNT(*) AS v FROM user_scope_assignments WHERE user_id = ? AND scope_type = 'tenant' AND deleted_at IS NULL").await,
        1,
        "one plant-wide role"
    );
    assert_eq!(
        live("SELECT role_id AS v FROM user_scope_assignments WHERE user_id = ? AND scope_type = 'tenant' AND deleted_at IS NULL").await,
        supervisor
    );
    assert_eq!(
        live("SELECT COUNT(*) AS v FROM user_scope_assignments WHERE user_id = ? AND scope_type = 'tenant' AND deleted_at IS NULL AND scope_reference IS NULL").await,
        1,
        "a blank reference is stored as none"
    );
}

#[tokio::test]
async fn scoped_assignment_needs_an_existing_node_and_a_valid_window() {
    let db = crate::db::test_db::seeded().await;
    seed_org(&db).await;
    let state = AppState::new(db.clone());
    let caller = admin_caller(&db).await;
    let user = insert_user(&db, "scope_user").await;
    let readonly = role_id(&db, "Readonly").await;

    let missing_ref =
        assign_role_scope_impl(&state, &caller, assign(user, readonly, "org_node", None), false, None).await;
    assert!(matches!(missing_ref, Err(AppError::ValidationFailed(_))));
    let unknown_node = assign_role_scope_impl(
        &state,
        &caller,
        assign(user, readonly, "site", Some("424242")),
        false,
        None,
    )
    .await;
    assert!(matches!(unknown_node, Err(AppError::ValidationFailed(_))));
    let bad_type = assign_role_scope_impl(&state, &caller, assign(user, readonly, "global", None), false, None).await;
    assert!(matches!(bad_type, Err(AppError::ValidationFailed(_))));

    let mut reversed = assign(user, readonly, "org_node", Some("901"));
    reversed.valid_from = Some("2026-12-31".into());
    reversed.valid_to = Some("2026-01-01".into());
    assert!(assign_role_scope_impl(&state, &caller, reversed, false, None)
        .await
        .is_err());

    let mut ok = assign(user, readonly, "org_node", Some("901"));
    ok.valid_from = Some("2026-01-01".into());
    ok.valid_to = Some("2099-12-31".into());
    assign_role_scope_impl(&state, &caller, ok, false, None)
        .await
        .expect("assignment on an existing node");
    let stored_to: String = db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT valid_to FROM user_scope_assignments WHERE user_id = ? AND deleted_at IS NULL",
            [user.into()],
        ))
        .await
        .unwrap()
        .unwrap()
        .try_get("", "valid_to")
        .unwrap();
    assert_eq!(stored_to, "2099-12-31T23:59:59Z", "an end date covers the whole day");

    let roles = load_role_assignments(&db, user).await.unwrap();
    assert_eq!(roles[0].scope_label.as_deref(), Some("Site A"));

    let nodes = list_assignable_scope_nodes_impl(&db).await.unwrap();
    let ids: Vec<i64> = nodes.iter().map(|n| n.id).collect();
    assert!(
        ids.contains(&901) && ids.contains(&902),
        "nodes of the active structure are offered"
    );
}

#[tokio::test]
async fn user_list_filters_by_status_role_and_site_subtree() {
    let db = crate::db::test_db::seeded().await;
    seed_org(&db).await;
    let state = AppState::new(db.clone());
    let caller = admin_caller(&db).await;
    let readonly = role_id(&db, "Readonly").await;
    let on_area = insert_user(&db, "filter_area").await;
    let locked = insert_user(&db, "filter_locked").await;
    let stale_lock = insert_user(&db, "filter_stale_lock").await;

    assign_role_scope_impl(
        &state,
        &caller,
        assign(on_area, readonly, "org_node", Some("902")),
        false,
        None,
    )
    .await
    .unwrap();
    let future = (chrono::Utc::now() + chrono::Duration::minutes(30)).to_rfc3339();
    let past = (chrono::Utc::now() - chrono::Duration::minutes(30)).to_rfc3339();
    for (id, until) in [(locked, future), (stale_lock, past)] {
        db.execute(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "UPDATE user_accounts SET locked_until = ? WHERE id = ?",
            [until.into(), id.into()],
        ))
        .await
        .unwrap();
    }

    let site_users = list_users_impl(
        &db,
        &UserListFilter {
            is_active: None,
            status: None,
            identity_mode: None,
            search: None,
            role_id: None,
            org_node_id: Some(901),
        },
    )
    .await
    .unwrap();
    assert_eq!(
        site_users.iter().map(|u| u.id).collect::<Vec<_>>(),
        vec![on_area],
        "a user assigned on an area appears under its site"
    );

    let by_role = list_users_impl(
        &db,
        &UserListFilter {
            is_active: None,
            status: None,
            identity_mode: None,
            search: Some("filter_".into()),
            role_id: Some(readonly),
            org_node_id: None,
        },
    )
    .await
    .unwrap();
    assert_eq!(by_role.iter().map(|u| u.id).collect::<Vec<_>>(), vec![on_area]);

    let locked_users = list_users_impl(
        &db,
        &UserListFilter {
            is_active: None,
            status: Some("locked".into()),
            identity_mode: None,
            search: None,
            role_id: None,
            org_node_id: None,
        },
    )
    .await
    .unwrap();
    let ids: Vec<i64> = locked_users.iter().map(|u| u.id).collect();
    assert!(ids.contains(&locked));
    assert!(!ids.contains(&stale_lock), "an expired lockout is not a lock");
    assert!(locked_users.iter().all(|u| u.is_locked));
}

#[tokio::test]
async fn disabling_and_enabling_need_a_reason_and_are_ledgered() {
    let db = crate::db::test_db::seeded().await;
    let state = AppState::new(db.clone());
    let caller = admin_caller(&db).await;
    let user = insert_user(&db, "lifecycle_user").await;

    let no_reason = set_user_active_impl(
        &state,
        &caller,
        SetUserActiveInput {
            user_id: user,
            reason: "   ".into(),
        },
        false,
    )
    .await;
    assert!(matches!(no_reason, Err(AppError::ValidationFailed(_))));

    let self_disable = set_user_active_impl(
        &state,
        &caller,
        SetUserActiveInput {
            user_id: i64::from(caller.user_id),
            reason: "test".into(),
        },
        false,
    )
    .await;
    assert!(self_disable.is_err(), "an admin cannot disable their own account");

    set_user_active_impl(
        &state,
        &caller,
        SetUserActiveInput {
            user_id: user,
            reason: "Left the company".into(),
        },
        false,
    )
    .await
    .expect("disable");
    assert_eq!(
        scalar_i64(
            &db,
            "SELECT is_active AS v FROM user_accounts WHERE id = ?",
            vec![user.into()]
        )
        .await,
        0
    );
    let summary: String = db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT summary FROM admin_change_events WHERE action = 'user_deactivated' AND target_user_id = ?",
            [user.into()],
        ))
        .await
        .unwrap()
        .unwrap()
        .try_get("", "summary")
        .unwrap();
    assert_eq!(summary, "Left the company");

    let again = set_user_active_impl(
        &state,
        &caller,
        SetUserActiveInput {
            user_id: user,
            reason: "twice".into(),
        },
        false,
    )
    .await;
    assert!(again.is_err(), "disabling a disabled account is refused");

    set_user_active_impl(
        &state,
        &caller,
        SetUserActiveInput {
            user_id: user,
            reason: "Back from leave".into(),
        },
        true,
    )
    .await
    .expect("enable");
    assert_eq!(ledger_count(&db, "user_reactivated", "applied").await, 1);
}

#[tokio::test]
async fn refused_admin_actions_are_ledgered_as_blocked() {
    let db = crate::db::test_db::seeded().await;
    let actor = i64::from(admin_caller(&db).await.user_id);
    let target = insert_user(&db, "blocked_target").await;
    let result: AppResult<()> = Err(AppError::ValidationFailed(vec!["nope".into()]));
    crate::commands::admin_governance::record_blocked_admin_action(
        &db,
        actor,
        "user_deactivated",
        Some(target),
        None,
        &result,
    )
    .await;
    let step_up: AppResult<()> = Err(AppError::StepUpRequired);
    crate::commands::admin_governance::record_blocked_admin_action(
        &db,
        actor,
        "user_deactivated",
        Some(target),
        None,
        &step_up,
    )
    .await;
    assert_eq!(
        ledger_count(&db, "user_deactivated", "blocked").await,
        1,
        "a missing step-up is a prompt, not a refusal"
    );
    // The ledger keeps a code for the kind of refusal, never the backend's own sentence.
    let summary: String = db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT summary FROM admin_change_events WHERE action = 'user_deactivated' AND apply_result = 'blocked'",
            [],
        ))
        .await
        .unwrap()
        .unwrap()
        .try_get("", "summary")
        .unwrap();
    assert_eq!(summary, "validation_failed");
    // An administrator's refusal is also written to the security journal, with the text.
    let journal: String = db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT details_json AS v FROM audit_events WHERE action_code = 'permission.denied' AND actor_id = ?",
            [actor.into()],
        ))
        .await
        .unwrap()
        .expect("a security journal row for the administrator's refusal")
        .try_get("", "v")
        .unwrap();
    let journal: serde_json::Value = serde_json::from_str(&journal).unwrap();
    let journal = &journal["detail"];
    assert_eq!(journal["refusal"], "validation_failed");
    assert!(journal["error"].as_str().is_some_and(|e| e.contains("nope")));
}

#[tokio::test]
async fn emergency_grants_are_validated_ledgered_and_revocable() {
    let db = crate::db::test_db::seeded().await;
    let state = AppState::new(db.clone());
    let caller = admin_caller(&db).await;
    let user = insert_user(&db, "emergency_user").await;
    let readonly = role_id(&db, "Readonly").await;
    let grant = |scope: &str, expires: String, reason: &str| GrantEmergencyElevationInput {
        user_id: user,
        role_id: readonly,
        scope_type: scope.into(),
        scope_reference: None,
        reason: reason.into(),
        expires_at: expires,
    };
    let in_one_hour = (chrono::Utc::now() + chrono::Duration::hours(1)).to_rfc3339();
    let an_hour_ago = (chrono::Utc::now() - chrono::Duration::hours(1)).to_rfc3339();

    assert!(
        grant_emergency_elevation_impl(&state, &caller, grant("global", in_one_hour.clone(), "Line stop"))
            .await
            .is_err(),
        "'global' matches no permission check; only tenant or a real scope is accepted"
    );
    assert!(
        grant_emergency_elevation_impl(&state, &caller, grant("tenant", an_hour_ago, "Line stop"))
            .await
            .is_err()
    );
    assert!(
        grant_emergency_elevation_impl(&state, &caller, grant("tenant", in_one_hour.clone(), " "))
            .await
            .is_err()
    );

    let id = grant_emergency_elevation_impl(&state, &caller, grant("tenant", in_one_hour, "Line stop on press 3"))
        .await
        .expect("grant")
        .id;
    assert_eq!(ledger_count(&db, "emergency_grant_created", "applied").await, 1);
    let perms = resolver::effective_permissions(&db, user, "tenant", None)
        .await
        .unwrap();
    assert!(!perms.is_empty(), "the grant is effective at plant level");

    revoke_assignment_impl(&state, &caller, id, Some("Line restarted"), true)
        .await
        .expect("revoke");
    assert_eq!(ledger_count(&db, "emergency_grant_revoked", "applied").await, 1);
}

#[tokio::test]
async fn roles_are_cloned_updated_and_retired_with_a_diff() {
    let db = crate::db::test_db::seeded().await;
    let state = AppState::new(db.clone());
    let caller = admin_caller(&db).await;
    let readonly = role_id(&db, "Readonly").await;
    let source_perms = load_role_permission_names(&db, readonly).await.unwrap();

    let copy = clone_role_impl(
        &state,
        &caller,
        CloneRoleInput {
            source_role_id: readonly,
            name: "Readonly (site B)".into(),
            description: Some("Copy for site B".into()),
        },
    )
    .await
    .expect("clone")
    .id;
    assert_eq!(load_role_permission_names(&db, copy).await.unwrap(), source_perms);
    let duplicate = clone_role_impl(
        &state,
        &caller,
        CloneRoleInput {
            source_role_id: readonly,
            name: "readonly (SITE B)".into(),
            description: None,
        },
    )
    .await;
    assert!(duplicate.is_err(), "role names are unique regardless of case");

    let removed = source_perms.first().cloned().expect("readonly has permissions");
    let changed = update_role_impl(
        &state,
        &caller,
        UpdateRoleInput {
            role_id: copy,
            description: Some("Site B viewers".into()),
            add_permissions: None,
            remove_permissions: Some(vec![removed.clone()]),
        },
    )
    .await;
    // Removing a permission another one depends on is refused by the hard-dependency rule;
    // either way nothing half-applied stays behind.
    if let Ok(perms_changed) = changed {
        assert!(perms_changed);
        let diff: String = db
            .query_one(Statement::from_sql_and_values(
                DbBackend::Sqlite,
                "SELECT diff_json FROM admin_change_events WHERE action = 'role_updated' AND target_role_id = ?",
                [copy.into()],
            ))
            .await
            .unwrap()
            .unwrap()
            .try_get("", "diff_json")
            .unwrap();
        assert!(diff.contains(&removed));
    } else {
        assert_eq!(load_role_permission_names(&db, copy).await.unwrap(), source_perms);
    }

    retire_role_impl(&state, &caller, copy)
        .await
        .expect("retire unused copy");
    assert_eq!(ledger_count(&db, "role_retired", "applied").await, 1);
    assert!(
        retire_role_impl(&state, &caller, readonly).await.is_err(),
        "system roles cannot be retired"
    );
}

/// The role editor never shows the permissions unused in this version, and its save sends only
/// what changed: a role holding one keeps it after an update, and nothing new is granted.
#[tokio::test]
async fn a_role_keeps_a_hidden_permission_it_holds_after_an_update() {
    let db = crate::db::test_db::seeded().await;
    let state = AppState::new(db.clone());
    let caller = admin_caller(&db).await;
    let readonly = role_id(&db, "Readonly").await;
    let copy = clone_role_impl(
        &state,
        &caller,
        CloneRoleInput {
            source_role_id: readonly,
            name: "Readonly (hidden kept)".into(),
            description: None,
        },
    )
    .await
    .expect("clone")
    .id;

    // The role holds a permission that is hidden from the plant role screens (the read-only
    // defaults may already include it).
    let hidden = crate::rbac::permissions::HIDDEN_FROM_PLANT_SCREENS[0];
    db.execute(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        "INSERT OR IGNORE INTO role_permissions (role_id, permission_id, granted_at) \
         SELECT ?, id, datetime('now') FROM permissions WHERE name = ?",
        [copy.into(), hidden.into()],
    ))
    .await
    .expect("grant hidden permission");
    // ...and a legacy alias row still in the catalogue table (also left off the role screens).
    let alias: String = db
        .query_one(Statement::from_string(
            DbBackend::Sqlite,
            format!(
                "SELECT name AS v FROM permissions WHERE name IN ({}) ORDER BY name LIMIT 1",
                crate::rbac::permissions::ALIAS_MAP
                    .iter()
                    .map(|(a, _)| format!("'{a}'"))
                    .collect::<Vec<_>>()
                    .join(",")
            ),
        ))
        .await
        .expect("query alias row")
        .expect("a legacy alias row exists")
        .try_get("", "v")
        .expect("decode");
    db.execute(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        "INSERT OR IGNORE INTO role_permissions (role_id, permission_id, granted_at) \
         SELECT ?, id, datetime('now') FROM permissions WHERE name = ?",
        [copy.into(), alias.clone().into()],
    ))
    .await
    .expect("grant alias row");
    let before = load_role_permission_names(&db, copy).await.unwrap();
    assert!(before.iter().any(|p| p == hidden));
    assert!(before.contains(&alias));

    let added = crate::rbac::permissions::REP_EXPORT.to_string();
    assert!(!before.contains(&added));
    let changed = update_role_impl(
        &state,
        &caller,
        UpdateRoleInput {
            role_id: copy,
            description: Some("Viewers who export reports".into()),
            add_permissions: Some(vec![added.clone()]),
            remove_permissions: Some(vec![]),
        },
    )
    .await
    .expect("update");
    assert!(changed);

    let after = load_role_permission_names(&db, copy).await.unwrap();
    assert!(after.iter().any(|p| p == hidden), "the hidden permission is kept");
    assert!(after.contains(&alias), "the legacy alias row is kept");
    let mut expected = before.clone();
    expected.push(added);
    expected.sort();
    let mut sorted_after = after.clone();
    sorted_after.sort();
    assert_eq!(sorted_after, expected, "only the requested permission was added");
}

async fn admin_assignment(db: &DatabaseConnection) -> i64 {
    scalar_i64(
        db,
        "SELECT usa.id AS v FROM user_scope_assignments usa \
         JOIN user_accounts ua ON ua.id = usa.user_id JOIN roles r ON r.id = usa.role_id \
         WHERE ua.username = 'admin' AND r.name = 'Administrator' AND usa.deleted_at IS NULL",
        vec![],
    )
    .await
}

#[tokio::test]
async fn the_last_administrator_cannot_be_removed_by_any_path() {
    let db = crate::db::test_db::seeded().await;
    let state = AppState::new(db.clone());
    let caller = admin_caller(&db).await;
    let admin_role = role_id(&db, "Administrator").await;
    let readonly = role_id(&db, "Readonly").await;
    let only = admin_assignment(&db).await;
    // The seeded `admin` is also the bootstrap account (`is_admin`), which administers the plant
    // by itself; here its Administrator assignment is the only way anyone administers. Its password
    // is chosen: a built-in account whose password was never changed is not counted as an
    // administrator at all (`auth::last_admin`).
    db.execute(Statement::from_string(
        DbBackend::Sqlite,
        "UPDATE user_accounts SET is_admin = 0, force_password_change = 0, password_changed_at = '2026-10-19T08:00:00Z' WHERE username = 'admin'"
            .to_string(),
    ))
    .await
    .unwrap();

    // Withdrawing the only administrator assignment is refused and rolled back.
    let revoked = revoke_assignment_impl(&state, &caller, only, None, false).await;
    assert!(
        matches!(&revoked, Err(AppError::OrgValidationFailed(issues))
            if issues.iter().any(|i| i.code == crate::auth::last_admin::LAST_ADMINISTRATOR_REQUIRED)),
        "{revoked:?}"
    );
    assert_eq!(admin_assignment(&db).await, only, "nothing was withdrawn");

    // Replacing it at the same scope is refused too (and an own account is never re-assigned).
    let replaced = assign_role_scope_impl(
        &state,
        &caller,
        assign(i64::from(caller.user_id), readonly, "tenant", None),
        false,
        None,
    )
    .await;
    assert!(replaced.is_err(), "{replaced:?}");
    assert_eq!(admin_assignment(&db).await, only);

    // An emergency administrator does not count as a remaining administrator.
    let helper = insert_user(&db, "emergency_admin").await;
    grant_emergency_elevation_impl(
        &state,
        &caller,
        GrantEmergencyElevationInput {
            user_id: helper,
            role_id: admin_role,
            scope_type: "tenant".into(),
            scope_reference: None,
            reason: "Night shift cover".into(),
            expires_at: (chrono::Utc::now() + chrono::Duration::hours(2)).to_rfc3339(),
        },
    )
    .await
    .expect("grant");
    assert!(revoke_assignment_impl(&state, &caller, only, None, false)
        .await
        .is_err());

    // With a second regular administrator the first one can be withdrawn.
    assign_role_scope_impl(&state, &caller, assign(helper, admin_role, "tenant", None), false, None)
        .await
        .expect("second administrator");
    revoke_assignment_impl(&state, &caller, only, Some("Handover"), false)
        .await
        .expect("no longer the last one");
}

#[tokio::test]
async fn replacing_a_role_at_the_same_scope_ledgers_the_replaced_one() {
    let db = crate::db::test_db::seeded().await;
    let state = AppState::new(db.clone());
    let caller = admin_caller(&db).await;
    let user = insert_user(&db, "replace_user").await;
    let readonly = role_id(&db, "Readonly").await;
    let other = scalar_i64(
        &db,
        "SELECT id AS v FROM roles WHERE name NOT IN ('Readonly', 'Administrator') \
         AND deleted_at IS NULL AND status != 'retired' ORDER BY id LIMIT 1",
        vec![],
    )
    .await;
    assign_role_scope_impl(&state, &caller, assign(user, readonly, "tenant", None), false, None)
        .await
        .unwrap();
    assign_role_scope_impl(&state, &caller, assign(user, other, "tenant", None), false, None)
        .await
        .unwrap();
    assert_eq!(
        scalar_i64(
            &db,
            "SELECT COUNT(*) AS v FROM admin_change_events \
             WHERE action = 'role_revoked' AND target_user_id = ? AND target_role_id = ?",
            vec![user.into(), readonly.into()],
        )
        .await,
        1
    );
    assert_eq!(
        scalar_i64(
            &db,
            "SELECT COUNT(*) AS v FROM user_scope_assignments WHERE user_id = ? AND deleted_at IS NULL",
            vec![user.into()],
        )
        .await,
        1
    );
}

#[test]
fn usernames_are_trimmed_and_restricted() {
    assert_eq!(normalize_username("  j.doe ").unwrap(), "j.doe");
    assert_eq!(normalize_username("élodie-m").unwrap(), "élodie-m");
    assert!(normalize_username("ab").is_err());
    assert!(normalize_username("john doe").is_err());
    assert!(normalize_username("x<script>").is_err());
    assert!(normalize_username(&"a".repeat(65)).is_err());
}

#[tokio::test]
async fn usernames_are_unique_regardless_of_case_and_spaces() {
    let db = crate::db::test_db::seeded().await;
    let state = AppState::new(db.clone());
    let caller = admin_caller(&db).await;
    let readonly = role_id(&db, "Readonly").await;
    let input = |name: &str| CreateUserInput {
        username: name.into(),
        identity_mode: "local".into(),
        role_id: readonly,
        scope_node_id: None,
        personnel_id: None,
        initial_password: Some("ValidPass1".into()),
        force_password_change: None,
        display_name: None,
    };
    create_user_impl(&state, &caller, input(" New.User "))
        .await
        .expect("created trimmed");
    assert!(create_user_impl(&state, &caller, input("NEW.USER")).await.is_err());
    assert!(create_user_impl(&state, &caller, input("ADMIN")).await.is_err());
    assert_eq!(
        scalar_i64(
            &db,
            "SELECT COUNT(*) AS v FROM user_accounts WHERE username = 'New.User'",
            vec![],
        )
        .await,
        1
    );
}

#[tokio::test]
async fn refusals_of_non_administrators_go_to_the_security_journal() {
    let db = crate::db::test_db::seeded().await;
    let outsider = insert_user(&db, "no_admin_rights").await;
    let result: AppResult<()> = Err(AppError::PermissionDenied(crate::rbac::permissions::ADM_USERS.into()));
    crate::commands::admin_governance::record_blocked_admin_action(
        &db,
        outsider,
        "user_deactivated",
        None,
        None,
        &result,
    )
    .await;
    assert_eq!(
        scalar_i64(
            &db,
            "SELECT COUNT(*) AS v FROM admin_change_events WHERE actor_id = ?",
            vec![outsider.into()],
        )
        .await,
        0,
        "no ledger row for someone without administration rights"
    );
    // The refusal and the backend's own text stay recoverable from the security journal.
    let detail: String = db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT details_json AS v FROM audit_events WHERE action_code = 'permission.denied' AND actor_id = ?",
            [outsider.into()],
        ))
        .await
        .unwrap()
        .expect("a security journal row")
        .try_get("", "v")
        .unwrap();
    let detail: serde_json::Value = serde_json::from_str(&detail).unwrap();
    let detail = &detail["detail"];
    assert_eq!(detail["action"], "user_deactivated");
    assert_eq!(detail["refusal"], "permission_denied");
    assert!(detail["error"]
        .as_str()
        .is_some_and(|e| e.contains(crate::rbac::permissions::ADM_USERS)));
}

// ── Anti-escalation, session revocation, forced password change ────────────────────────────

/// A custom role holding exactly `permissions`, and an account holding it plant-wide.
async fn account_with_permissions(db: &DatabaseConnection, username: &str, permissions: &[&str]) -> (i64, i64) {
    let now = chrono::Utc::now().to_rfc3339();
    let role_name = format!("{username}-role");
    db.execute(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        "INSERT INTO roles (entity_sync_id, name, role_type, status, is_system, created_at, updated_at, row_version) \
         VALUES (?, ?, 'custom', 'active', 0, ?, ?, 1)",
        [
            format!("{role_name}-sync").into(),
            role_name.clone().into(),
            now.clone().into(),
            now.clone().into(),
        ],
    ))
    .await
    .unwrap();
    let role = role_id(db, &role_name).await;
    for p in permissions {
        db.execute(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "INSERT INTO role_permissions (role_id, permission_id, granted_at) SELECT ?, id, ? FROM permissions WHERE name = ?",
            [role.into(), now.clone().into(), (*p).into()],
        ))
        .await
        .unwrap();
    }
    let user = insert_user(db, username).await;
    db.execute(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        "INSERT INTO user_scope_assignments (entity_sync_id, user_id, role_id, scope_type, created_at, updated_at, row_version) \
         VALUES (?, ?, ?, 'tenant', ?, ?, 1)",
        [
            format!("{username}-usa").into(),
            user.into(),
            role.into(),
            now.clone().into(),
            now.into(),
        ],
    ))
    .await
    .unwrap();
    (user, role)
}

fn caller_for(user_id: i64, username: &str) -> AuthenticatedUser {
    AuthenticatedUser {
        user_id: i32::try_from(user_id).expect("fits"),
        username: username.into(),
        display_name: None,
        is_admin: false,
        force_password_change: false,
        tenant_id: "tenant-test".into(),
        token_tenant_id: "tenant-test".into(),
    }
}

/// The user's own password change (`change_password_and_rotate`), given its stored hash.
fn own_change(new_hash: &str, forced: bool) -> crate::auth::session_manager::OwnPasswordChange<'_> {
    crate::auth::session_manager::OwnPasswordChange {
        new_password: "Own-Password-2026!",
        new_hash,
        current_password: None,
        clear_forced_change: forced,
    }
}

async fn open_session(state: &AppState, db: &DatabaseConnection, user: i64, name: &str) -> String {
    let session_id = {
        let mut sm = state.session.write().await;
        sm.create_session(caller_for(user, name)).session_db_id.clone()
    };
    crate::auth::session_manager::create_session_record(
        db,
        &session_id,
        i32::try_from(user).unwrap(),
        &(chrono::Utc::now() + chrono::Duration::hours(8)).to_rfc3339(),
    )
    .await
    .unwrap();
    session_id
}

#[tokio::test]
async fn a_user_administrator_cannot_escalate() {
    let db = crate::db::test_db::seeded().await;
    let state = AppState::new(db.clone());
    let (ops_id, ops_role) = account_with_permissions(&db, "ops_admin", &[crate::rbac::permissions::ADM_USERS]).await;
    let ops = caller_for(ops_id, "ops_admin");
    let admin = admin_caller(&db).await;
    let admin_role = role_id(&db, "Administrator").await;
    let readonly = role_id(&db, "Readonly").await;
    let other = insert_user(&db, "escalation_target").await;
    let denied = |r: &AppResult<IdPayload>| matches!(r, Err(AppError::PermissionDenied(_)));

    // Administrator roles: plant administrators only.
    let r = assign_role_scope_impl(&state, &ops, assign(other, admin_role, "tenant", None), false, None).await;
    assert!(denied(&r), "{r:?}");
    // No role for oneself, not even one already held.
    let r = assign_role_scope_impl(&state, &ops, assign(ops_id, ops_role, "tenant", None), false, None).await;
    assert!(denied(&r), "{r:?}");
    // A role with permissions the caller lacks.
    let r = assign_role_scope_impl(&state, &ops, assign(other, readonly, "tenant", None), false, None).await;
    assert!(denied(&r), "{r:?}");
    // A role within the caller's own permissions is fine.
    assign_role_scope_impl(&state, &ops, assign(other, ops_role, "tenant", None), false, None)
        .await
        .expect("grant within own permissions");
    // No self emergency grant.
    let r = grant_emergency_elevation_impl(
        &state,
        &ops,
        GrantEmergencyElevationInput {
            user_id: ops_id,
            role_id: admin_role,
            scope_type: "tenant".into(),
            scope_reference: None,
            reason: "please".into(),
            expires_at: (chrono::Utc::now() + chrono::Duration::hours(1)).to_rfc3339(),
        },
    )
    .await;
    assert!(denied(&r), "{r:?}");

    // Administrator accounts are managed by administrators only.
    let admin_id = i64::from(admin.user_id);
    let reset = admin_set_user_password_impl(
        &state,
        &ops,
        AdminSetUserPasswordInput {
            user_id: admin_id,
            temporary_password: None,
        },
    )
    .await;
    assert!(matches!(reset, Err(AppError::PermissionDenied(_))), "{reset:?}");
    assert!(matches!(
        unlock_user_account_impl(&state, &ops, admin_id).await,
        Err(AppError::PermissionDenied(_))
    ));
    let disable = set_user_active_impl(
        &state,
        &ops,
        SetUserActiveInput {
            user_id: admin_id,
            reason: "takeover".into(),
        },
        false,
    )
    .await;
    assert!(matches!(disable, Err(AppError::PermissionDenied(_))), "{disable:?}");

    // A role editor cannot add a permission they do not hold.
    let (editor_id, _) = account_with_permissions(&db, "role_editor", &[crate::rbac::permissions::ADM_ROLES]).await;
    let editor = caller_for(editor_id, "role_editor");
    let add = update_role_impl(
        &state,
        &editor,
        UpdateRoleInput {
            role_id: ops_role,
            description: None,
            add_permissions: Some(vec![crate::rbac::permissions::ADM_SETTINGS.to_string()]),
            remove_permissions: None,
        },
    )
    .await;
    assert!(matches!(add, Err(AppError::PermissionDenied(_))), "{add:?}");

    // The plant administrator may grant an administrator role, never to themselves.
    assign_role_scope_impl(&state, &admin, assign(other, admin_role, "tenant", None), false, None)
        .await
        .expect("administrator grants an administrator role");
    let own = assign_role_scope_impl(&state, &admin, assign(admin_id, readonly, "tenant", None), false, None).await;
    assert!(denied(&own), "{own:?}");
}

#[tokio::test]
async fn closed_sessions_and_disabled_accounts_stop_at_the_next_command() {
    let db = crate::db::test_db::seeded().await;
    let state = AppState::new(db.clone());
    let admin = admin_caller(&db).await;
    let worker = insert_user(&db, "session_worker").await;
    let session_id = open_session(&state, &db, worker, "session_worker").await;
    let user = caller_for(worker, "session_worker");
    crate::auth::session_manager::enforce_stored_session(&db, &state.session, &user, Some(&session_id))
        .await
        .expect("open session passes");

    // Disabling the account closes the stored session and ends the in-memory one.
    set_user_active_impl(
        &state,
        &admin,
        SetUserActiveInput {
            user_id: worker,
            reason: "Contract ended".into(),
        },
        false,
    )
    .await
    .unwrap();
    assert_eq!(
        scalar_i64(
            &db,
            "SELECT is_revoked AS v FROM app_sessions WHERE id = ?",
            vec![session_id.clone().into()],
        )
        .await,
        1
    );
    let refused =
        crate::auth::session_manager::enforce_stored_session(&db, &state.session, &user, Some(&session_id)).await;
    assert!(matches!(refused, Err(AppError::Auth(_))), "{refused:?}");
    assert!(
        state.session.read().await.current.is_none(),
        "the in-memory session ended"
    );
}

/// A person this PC is not trusted for signed out, then their account is disabled or their password
/// reset: this PC no longer asks the server for their personal rows, although their session had already
/// ended.
#[tokio::test]
async fn a_disabled_or_reset_account_leaves_the_people_this_pc_receives_rows_for() {
    for act in ["disable", "reset"] {
        let db = crate::db::test_db::seeded().await;
        let state = AppState::new(db.clone());
        let admin = admin_caller(&db).await;
        let worker = insert_user(&db, "untrusted_worker").await;
        let listed = || async {
            crate::sync::queries::current_user_sync_ids(&db)
                .await
                .expect("people of this PC")
                .contains(&"untrusted_worker-sync".to_string())
        };
        open_session(&state, &db, worker, "untrusted_worker").await;
        crate::commands::auth::logout_impl(&state).await.expect("sign-out");
        assert!(listed().await, "{act}: a sign-out changes nothing");

        if act == "disable" {
            let input = SetUserActiveInput {
                user_id: worker,
                reason: "Contract ended".into(),
            };
            set_user_active_impl(&state, &admin, input, false)
                .await
                .expect("disabled");
        } else {
            let input = AdminSetUserPasswordInput {
                user_id: worker,
                temporary_password: None,
            };
            admin_set_user_password_impl(&state, &admin, input)
                .await
                .expect("reset");
        }
        assert!(!listed().await, "{act}");
    }
}

#[tokio::test]
async fn a_revoked_session_row_ends_the_live_session() {
    let db = crate::db::test_db::seeded().await;
    let state = AppState::new(db.clone());
    let worker = insert_user(&db, "revoked_worker").await;
    let session_id = open_session(&state, &db, worker, "revoked_worker").await;
    db.execute(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        "UPDATE app_sessions SET is_revoked = 1 WHERE id = ?",
        [session_id.clone().into()],
    ))
    .await
    .unwrap();
    let refused = crate::auth::session_manager::enforce_stored_session(
        &db,
        &state.session,
        &caller_for(worker, "revoked_worker"),
        Some(&session_id),
    )
    .await;
    assert!(matches!(refused, Err(AppError::Auth(_))), "{refused:?}");
    assert!(state.session.read().await.current.is_none());
}

/// AU-36: an administrator never resets their own password here (it would close their session
/// before the temporary password is shown); the profile changes it, with the current one.
#[tokio::test]
async fn an_administrator_cannot_reset_their_own_password() {
    let db = crate::db::test_db::seeded().await;
    let state = AppState::new(db.clone());
    let admin = admin_caller(&db).await;
    let version = || async {
        scalar_i64(
            &db,
            "SELECT row_version AS v FROM user_accounts WHERE id = ?",
            vec![i64::from(admin.user_id).into()],
        )
        .await
    };
    let before = version().await;
    let refused = admin_set_user_password_impl(
        &state,
        &admin,
        AdminSetUserPasswordInput {
            user_id: i64::from(admin.user_id),
            temporary_password: None,
        },
    )
    .await;
    match refused {
        Err(AppError::ValidationFailed(issues)) => {
            assert!(
                issues.iter().any(|i| i.starts_with("GATE_ADMIN_RESET_SELF:")),
                "{issues:?}"
            );
        }
        other => panic!("expected the self-reset refusal, got {other:?}"),
    }
    assert_eq!(version().await, before, "the account is left as it was");
}

#[tokio::test]
async fn a_password_reset_closes_sessions_and_forces_the_change_first() {
    let db = crate::db::test_db::seeded().await;
    let state = AppState::new(db.clone());
    let admin = admin_caller(&db).await;
    let worker = insert_user(&db, "reset_worker").await;
    let session_id = open_session(&state, &db, worker, "reset_worker").await;
    let result = admin_set_user_password_impl(
        &state,
        &admin,
        AdminSetUserPasswordInput {
            user_id: worker,
            temporary_password: None,
        },
    )
    .await
    .expect("reset");
    assert!(result.temporary_password.len() >= 16);
    assert_eq!(
        scalar_i64(
            &db,
            "SELECT is_revoked AS v FROM app_sessions WHERE id = ?",
            vec![session_id.into()],
        )
        .await,
        1,
        "the sessions opened with the old password are closed"
    );

    // A fresh session of an account that must change its password is refused everything.
    let fresh = open_session(&state, &db, worker, "reset_worker").await;
    let refused = crate::auth::session_manager::enforce_stored_session(
        &db,
        &state.session,
        &caller_for(worker, "reset_worker"),
        Some(&fresh),
    )
    .await;
    match refused {
        Err(AppError::PasswordChangeRequired(message)) => {
            assert!(message.starts_with(crate::auth::session_manager::PASSWORD_CHANGE_REQUIRED));
        }
        other => panic!("expected a password-change refusal, got {other:?}"),
    }
    assert!(
        state
            .session
            .read()
            .await
            .current
            .as_ref()
            .is_some_and(|s| s.user.force_password_change),
        "the shell is told to show the change-password screen"
    );
}

#[tokio::test]
async fn emergency_access_respects_the_configured_maximum() {
    let db = crate::db::test_db::seeded().await;
    let state = AppState::new(db.clone());
    let admin = admin_caller(&db).await;
    let user = insert_user(&db, "long_emergency").await;
    let readonly = role_id(&db, "Readonly").await;
    let too_long = grant_emergency_elevation_impl(
        &state,
        &admin,
        GrantEmergencyElevationInput {
            user_id: user,
            role_id: readonly,
            scope_type: "tenant".into(),
            scope_reference: None,
            reason: "Weekend shutdown".into(),
            expires_at: (chrono::Utc::now() + chrono::Duration::hours(9)).to_rfc3339(),
        },
    )
    .await;
    assert!(matches!(too_long, Err(AppError::ValidationFailed(_))), "{too_long:?}");
}

#[tokio::test]
async fn admin_set_passwords_follow_the_plant_policy_too() {
    let db = crate::db::test_db::seeded().await;
    db.execute(Statement::from_string(
        DbBackend::Sqlite,
        "UPDATE rbac_settings SET value = '14' WHERE key = 'password_min_length'".to_string(),
    ))
    .await
    .unwrap();
    assert!(
        validate_admin_set_password(&db, "ValidPass1").await.is_err(),
        "the policy needs 14"
    );
    assert!(validate_admin_set_password(&db, "ValidPassword1234").await.is_ok());
    assert!(validate_admin_set_password(&db, "short").await.is_err());
}

// ── Security review: expiry, permanent rights only, stronger accounts, stale sessions ────────

/// A raw assignment row (emergency grants, validity windows) for the checks below.
#[allow(clippy::too_many_arguments)]
async fn raw_assignment(
    db: &DatabaseConnection,
    tag: &str,
    user: i64,
    role: i64,
    scope_type: &str,
    scope_reference: Option<&str>,
    emergency_expires_at: Option<String>,
    valid_to: Option<String>,
) {
    let now = chrono::Utc::now().to_rfc3339();
    db.execute(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        "INSERT INTO user_scope_assignments \
         (entity_sync_id, user_id, role_id, scope_type, scope_reference, is_emergency, emergency_reason, \
          emergency_expires_at, valid_to, created_at, updated_at, row_version) \
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)",
        [
            format!("{tag}-usa").into(),
            user.into(),
            role.into(),
            scope_type.into(),
            scope_reference.map(str::to_string).into(),
            i32::from(emergency_expires_at.is_some()).into(),
            emergency_expires_at.as_ref().map(|_| "test grant".to_string()).into(),
            emergency_expires_at.into(),
            valid_to.into(),
            now.clone().into(),
            now.into(),
        ],
    ))
    .await
    .unwrap();
}

async fn clear_assignments(db: &DatabaseConnection, user: i64) {
    db.execute(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        "DELETE FROM user_scope_assignments WHERE user_id = ?",
        [user.into()],
    ))
    .await
    .unwrap();
}

fn stamp(offset: chrono::Duration) -> String {
    (chrono::Utc::now() + offset).format("%Y-%m-%dT%H:%M:%SZ").to_string()
}

#[tokio::test]
async fn an_expired_emergency_grant_gives_nothing() {
    use crate::auth::rbac::{check_permission, check_permission_cached, get_user_permissions, PermissionScope};
    let db = crate::db::test_db::seeded().await;
    let state = AppState::new(db.clone());
    let wanted = crate::rbac::permissions::ADM_SETTINGS;
    let (_, settings_role) = account_with_permissions(&db, "settings_source", &[wanted]).await;
    let holder = insert_user(&db, "emergency_holder").await;
    let uid = i32::try_from(holder).unwrap();

    raw_assignment(
        &db,
        "expired-grant",
        holder,
        settings_role,
        "tenant",
        None,
        Some(stamp(-chrono::Duration::minutes(5))),
        None,
    )
    .await;
    assert!(!check_permission(&db, uid, wanted, &PermissionScope::Global)
        .await
        .unwrap());
    assert!(
        !check_permission_cached(&db, &state.permission_cache, uid, wanted, &PermissionScope::Global)
            .await
            .unwrap()
    );
    assert!(!get_user_permissions(&db, uid)
        .await
        .unwrap()
        .iter()
        .any(|p| p.name == wanted));
    assert!(!resolver::all_scope_permissions(&db, holder)
        .await
        .unwrap()
        .contains(wanted));

    // A permanent assignment whose validity ended gives nothing either.
    clear_assignments(&db, holder).await;
    raw_assignment(
        &db,
        "ended-window",
        holder,
        settings_role,
        "tenant",
        None,
        None,
        Some(stamp(-chrono::Duration::minutes(5))),
    )
    .await;
    assert!(!check_permission(&db, uid, wanted, &PermissionScope::Global)
        .await
        .unwrap());

    // A running grant gives it until its expiry, which bounds the cached set.
    clear_assignments(&db, holder).await;
    let expiry = stamp(chrono::Duration::minutes(30));
    raw_assignment(
        &db,
        "running-grant",
        holder,
        settings_role,
        "tenant",
        None,
        Some(expiry.clone()),
        None,
    )
    .await;
    state.permission_cache.write().await.invalidate_user(holder);
    assert!(
        check_permission_cached(&db, &state.permission_cache, uid, wanted, &PermissionScope::Global)
            .await
            .unwrap()
    );
    assert_eq!(
        resolver::next_assignment_change(&db, holder).await.unwrap(),
        Some(expiry),
        "the cache entry ends at the grant's expiry"
    );
}

#[tokio::test]
async fn only_a_permanent_plant_wide_administrator_assignment_elevates() {
    use crate::auth::rbac::user_has_elevated_admin_access;
    let db = crate::db::test_db::seeded().await;
    let state = AppState::new(db.clone());
    let admin_role = role_id(&db, "Administrator").await;
    let other = insert_user(&db, "elevation_target").await;

    let emergency = insert_user(&db, "emergency_admin").await;
    raw_assignment(
        &db,
        "emergency-admin",
        emergency,
        admin_role,
        "tenant",
        None,
        Some(stamp(chrono::Duration::hours(1))),
        None,
    )
    .await;
    let ended = insert_user(&db, "ended_admin").await;
    raw_assignment(
        &db,
        "ended-admin",
        ended,
        admin_role,
        "tenant",
        None,
        None,
        Some(stamp(-chrono::Duration::hours(1))),
    )
    .await;
    let site = insert_user(&db, "site_admin").await;
    raw_assignment(&db, "site-admin", site, admin_role, "site", Some("1"), None, None).await;
    let plant = insert_user(&db, "plant_admin").await;
    raw_assignment(&db, "plant-admin", plant, admin_role, "tenant", None, None, None).await;

    for (id, name) in [(emergency, "emergency"), (ended, "ended"), (site, "site-scoped")] {
        let uid = i32::try_from(id).unwrap();
        assert!(
            !user_has_elevated_admin_access(&db, uid).await.unwrap(),
            "{name} admin elevates"
        );
        assert!(!is_plant_admin(&db, id).await.unwrap(), "{name} admin is a plant admin");
    }
    assert!(user_has_elevated_admin_access(&db, i32::try_from(plant).unwrap())
        .await
        .unwrap());
    let bootstrap = admin_caller(&db).await;
    assert!(
        is_plant_admin(&db, i64::from(bootstrap.user_id)).await.unwrap(),
        "the bootstrap admin keeps working"
    );

    // An emergency administrator cannot hand out an administrator role.
    let r = assign_role_scope_impl(
        &state,
        &caller_for(emergency, "emergency_admin"),
        assign(other, admin_role, "tenant", None),
        false,
        None,
    )
    .await;
    assert!(matches!(r, Err(AppError::PermissionDenied(_))), "{r:?}");
}

#[tokio::test]
async fn an_emergency_grant_never_lets_its_holder_grant_what_it_brings() {
    let db = crate::db::test_db::seeded().await;
    let state = AppState::new(db.clone());
    let (_, settings_role) =
        account_with_permissions(&db, "grant_source", &[crate::rbac::permissions::ADM_SETTINGS]).await;
    let (ops_id, _) = account_with_permissions(&db, "temp_ops", &[crate::rbac::permissions::ADM_USERS]).await;
    raw_assignment(
        &db,
        "temp-ops-grant",
        ops_id,
        settings_role,
        "tenant",
        None,
        Some(stamp(chrono::Duration::hours(1))),
        None,
    )
    .await;
    let other = insert_user(&db, "temp_target").await;
    let r = assign_role_scope_impl(
        &state,
        &caller_for(ops_id, "temp_ops"),
        assign(other, settings_role, "tenant", None),
        false,
        None,
    )
    .await;
    assert!(matches!(r, Err(AppError::PermissionDenied(_))), "{r:?}");
}

#[tokio::test]
async fn a_user_manager_cannot_take_over_a_stronger_account() {
    let db = crate::db::test_db::seeded().await;
    let state = AppState::new(db.clone());
    let (ops_id, _) = account_with_permissions(&db, "user_manager", &[crate::rbac::permissions::ADM_USERS]).await;
    let ops = caller_for(ops_id, "user_manager");
    let (strong, _) = account_with_permissions(
        &db,
        "strong_account",
        &[
            crate::rbac::permissions::ADM_USERS,
            crate::rbac::permissions::ADM_SETTINGS,
        ],
    )
    .await;
    let (weak, _) = account_with_permissions(&db, "weak_account", &[crate::rbac::permissions::ADM_USERS]).await;
    let denied = |r: &AppResult<()>| matches!(r, Err(AppError::PermissionDenied(_)));

    let reset = admin_set_user_password_impl(
        &state,
        &ops,
        AdminSetUserPasswordInput {
            user_id: strong,
            temporary_password: None,
        },
    )
    .await;
    assert!(matches!(reset, Err(AppError::PermissionDenied(_))), "{reset:?}");
    assert!(denied(&unlock_user_account_impl(&state, &ops, strong).await));
    let disable = set_user_active_impl(
        &state,
        &ops,
        SetUserActiveInput {
            user_id: strong,
            reason: "Takeover attempt".into(),
        },
        false,
    )
    .await;
    assert!(denied(&disable), "{disable:?}");
    let edit = update_user_impl(
        &state,
        &ops,
        UpdateUserInput {
            user_id: strong,
            username: None,
            display_name: Some("Taken over".into()),
            email: None,
            phone: None,
            personnel_id: None,
            force_password_change: None,
            is_active: None,
        },
    )
    .await;
    assert!(denied(&edit), "{edit:?}");
    // Ending a session of the stronger account (revoke_session) uses the same rule.
    assert!(denied(&ensure_may_manage_account(&db, &ops, strong).await));

    // An account within the manager's own permissions can be managed.
    admin_set_user_password_impl(
        &state,
        &ops,
        AdminSetUserPasswordInput {
            user_id: weak,
            temporary_password: None,
        },
    )
    .await
    .expect("reset of an account the manager covers");
}

#[tokio::test]
async fn sessions_older_than_the_password_end_even_when_it_changed_on_another_device() {
    use crate::auth::session_manager::enforce_stored_session;
    let db = crate::db::test_db::seeded().await;
    let state = AppState::new(db.clone());
    let worker = insert_user(&db, "roaming_worker").await;
    let user = caller_for(worker, "roaming_worker");
    db.execute(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        "UPDATE user_accounts SET password_changed_at = '2026-01-05T08:00:00Z' WHERE id = ?",
        [worker.into()],
    ))
    .await
    .unwrap();
    let session_id = open_session(&state, &db, worker, "roaming_worker").await;
    enforce_stored_session(&db, &state.session, &user, Some(&session_id))
        .await
        .expect("open session passes");

    // The same date received again with another precision and offset does not end it.
    db.execute(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        "UPDATE user_accounts SET password_changed_at = '2026-01-05T09:00:00.000+01:00' WHERE id = ?",
        [worker.into()],
    ))
    .await
    .unwrap();
    enforce_stored_session(&db, &state.session, &user, Some(&session_id))
        .await
        .expect("the same date");

    // An administrator reset on another device arrives by sync, ten minutes after the session
    // started: new password, change required.
    db.execute(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        "UPDATE app_sessions SET created_at = ? WHERE id = ?",
        [
            (chrono::Utc::now() - chrono::Duration::minutes(10)).to_rfc3339().into(),
            session_id.clone().into(),
        ],
    ))
    .await
    .unwrap();
    db.execute(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        "UPDATE user_accounts SET password_changed_at = ?, force_password_change = 1 WHERE id = ?",
        [chrono::Utc::now().to_rfc3339().into(), worker.into()],
    ))
    .await
    .unwrap();
    let refused = enforce_stored_session(&db, &state.session, &user, Some(&session_id)).await;
    assert!(matches!(refused, Err(AppError::Auth(_))), "{refused:?}");
    assert_eq!(
        scalar_i64(
            &db,
            "SELECT is_revoked AS v FROM app_sessions WHERE id = ?",
            vec![session_id.clone().into()],
        )
        .await,
        1,
        "the stale session row is closed"
    );
    assert!(state.session.read().await.current.is_none());

    // The forced change itself refuses an ended session.
    {
        let mut sm = state.session.write().await;
        sm.create_session(caller_for(worker, "roaming_worker"));
        sm.current.as_mut().unwrap().session_db_id = session_id.clone();
    }
    let forced = crate::commands::auth::force_change_password_impl(
        &state,
        crate::commands::auth::ForceChangePasswordRequest {
            new_password: "NewPassword12".into(),
        },
    )
    .await;
    assert!(matches!(forced, Err(AppError::Auth(_))), "{forced:?}");

    // No stored row: no session (fail closed).
    let ghost = {
        let mut sm = state.session.write().await;
        sm.create_session(caller_for(worker, "roaming_worker"))
            .session_db_id
            .clone()
    };
    let refused = enforce_stored_session(&db, &state.session, &user, Some(&ghost)).await;
    assert!(matches!(refused, Err(AppError::Auth(_))), "{refused:?}");
}

#[tokio::test]
async fn the_forced_change_follows_the_policy_and_leaves_one_live_session() {
    use crate::auth::session_manager::enforce_stored_session;
    let db = crate::db::test_db::seeded().await;
    let state = AppState::new(db.clone());
    let admin = admin_caller(&db).await;
    let worker = insert_user(&db, "forced_worker").await;
    let user = caller_for(worker, "forced_worker");
    admin_set_user_password_impl(
        &state,
        &admin,
        AdminSetUserPasswordInput {
            user_id: worker,
            temporary_password: None,
        },
    )
    .await
    .expect("reset");
    let session_id = open_session(&state, &db, worker, "forced_worker").await;
    let refused = enforce_stored_session(&db, &state.session, &user, Some(&session_id)).await;
    assert!(
        matches!(refused, Err(AppError::PasswordChangeRequired(_))),
        "{refused:?}"
    );

    let change = |p: &str| crate::commands::auth::ForceChangePasswordRequest { new_password: p.into() };
    let weak = crate::commands::auth::force_change_password_impl(&state, change("short")).await;
    assert!(matches!(weak, Err(AppError::ValidationFailed(_))), "{weak:?}");
    crate::commands::auth::force_change_password_impl(&state, change("NewPassword12"))
        .await
        .expect("change");

    let current = state
        .session
        .read()
        .await
        .current
        .as_ref()
        .unwrap()
        .session_db_id
        .clone();
    assert_ne!(current, session_id, "the session continues on a new stored row");
    assert_eq!(
        scalar_i64(
            &db,
            "SELECT is_revoked AS v FROM app_sessions WHERE id = ?",
            vec![session_id.into()],
        )
        .await,
        1
    );
    enforce_stored_session(&db, &state.session, &user, Some(&current))
        .await
        .expect("the changed session works");
    assert!(
        !state
            .session
            .read()
            .await
            .current
            .as_ref()
            .unwrap()
            .user
            .force_password_change
    );

    // Once the change is no longer required (made elsewhere), the screen is left.
    state
        .session
        .write()
        .await
        .current
        .as_mut()
        .unwrap()
        .user
        .force_password_change = true;
    let not_required = crate::commands::auth::force_change_password_impl(&state, change("OtherPassword12")).await;
    assert!(
        matches!(not_required, Err(AppError::ValidationFailed(_))),
        "{not_required:?}"
    );
    assert!(
        !state
            .session
            .read()
            .await
            .current
            .as_ref()
            .unwrap()
            .user
            .force_password_change
    );
}

/// AU-109: an idle-locked session cannot change the password (whoever finds the PC unlocked
/// first, as for every protected command); the password and the lock are left as they were.
#[tokio::test]
async fn the_forced_change_refuses_an_idle_locked_session() {
    let db = crate::db::test_db::seeded().await;
    let state = AppState::new(db.clone());
    let admin = admin_caller(&db).await;
    let worker = insert_user(&db, "locked_worker").await;
    admin_set_user_password_impl(
        &state,
        &admin,
        AdminSetUserPasswordInput {
            user_id: worker,
            temporary_password: None,
        },
    )
    .await
    .expect("reset");
    let session_id = open_session(&state, &db, worker, "locked_worker").await;
    let password_hash = || async {
        db.query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT password_hash FROM user_accounts WHERE id = ?",
            [worker.into()],
        ))
        .await
        .expect("query")
        .expect("row")
        .try_get::<Option<String>>("", "password_hash")
        .expect("decode")
    };
    let hash_before = password_hash().await;
    {
        let mut sm = state.session.write().await;
        let session = sm.current.as_mut().unwrap();
        session.last_activity_at = chrono::Utc::now() - chrono::Duration::minutes(session.idle_timeout_minutes + 1);
    }

    let change = crate::commands::auth::ForceChangePasswordRequest {
        new_password: "NewPassword12".into(),
    };
    let refused = crate::commands::auth::force_change_password_impl(&state, change).await;
    assert!(matches!(refused, Err(AppError::SessionLocked(_))), "{refused:?}");
    assert_eq!(password_hash().await, hash_before, "the password is unchanged");
    let sm = state.session.read().await;
    let session = sm.current.as_ref().expect("the session is kept, locked");
    assert!(session.is_locked, "the lock holds until an unlock");
    assert_eq!(session.session_db_id, session_id);
}

#[tokio::test]
async fn ones_own_password_change_follows_the_policy_and_closes_other_sessions() {
    use crate::auth::session_manager::enforce_stored_session;
    let db = crate::db::test_db::seeded().await;
    let state = AppState::new(db.clone());
    let worker = insert_user(&db, "own_change").await;
    let hash = crate::auth::password::hash_password("OldPassword12").unwrap();
    db.execute(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        "UPDATE user_accounts SET password_hash = ? WHERE id = ?",
        [hash.into(), worker.into()],
    ))
    .await
    .unwrap();
    let other_device = "other-device-session";
    crate::auth::session_manager::create_session_record(
        &db,
        other_device,
        i32::try_from(worker).unwrap(),
        &(chrono::Utc::now() + chrono::Duration::hours(8)).to_rfc3339(),
    )
    .await
    .unwrap();
    let session_id = open_session(&state, &db, worker, "own_change").await;
    let payload = |new: &str| crate::commands::profile::ChangePasswordPayload {
        current_password: "OldPassword12".into(),
        new_password: new.into(),
    };

    let weak = crate::commands::profile::change_password_impl(&state, payload("abcdefgh")).await;
    assert!(matches!(weak, Err(AppError::ValidationFailed(_))), "{weak:?}");
    crate::commands::profile::change_password_impl(&state, payload("NewPassword12"))
        .await
        .expect("change");

    for closed in [other_device.to_string(), session_id] {
        assert_eq!(
            scalar_i64(
                &db,
                "SELECT is_revoked AS v FROM app_sessions WHERE id = ?",
                vec![closed.into()],
            )
            .await,
            1
        );
    }
    let current = state
        .session
        .read()
        .await
        .current
        .as_ref()
        .unwrap()
        .session_db_id
        .clone();
    enforce_stored_session(&db, &state.session, &caller_for(worker, "own_change"), Some(&current))
        .await
        .expect("this session continues");
}

// ── Security re-review: every path uses the shared rule; atomic session writes ──────────────

#[tokio::test]
async fn an_expired_grant_cannot_sign_a_parts_override() {
    let db = crate::db::test_db::seeded().await;
    let supervisor = role_id(&db, "Supervisor").await;
    let allowed = vec!["Supervisor".to_string()];
    let user = insert_user(&db, "override_signer").await;
    raw_assignment(
        &db,
        "override-expired",
        user,
        supervisor,
        "tenant",
        None,
        Some(stamp(-chrono::Duration::minutes(1))),
        None,
    )
    .await;
    assert!(!crate::wo::closeout::has_supervisor_override_role(&db, user, &allowed)
        .await
        .unwrap());
    clear_assignments(&db, user).await;
    raw_assignment(
        &db,
        "override-ended",
        user,
        supervisor,
        "tenant",
        None,
        None,
        Some(stamp(-chrono::Duration::minutes(1))),
    )
    .await;
    assert!(!crate::wo::closeout::has_supervisor_override_role(&db, user, &allowed)
        .await
        .unwrap());
    clear_assignments(&db, user).await;
    raw_assignment(&db, "override-live", user, supervisor, "tenant", None, None, None).await;
    assert!(crate::wo::closeout::has_supervisor_override_role(&db, user, &allowed)
        .await
        .unwrap());
}

#[tokio::test]
async fn an_approval_limit_ends_with_its_grant_not_at_midnight() {
    use crate::inventory::approvals::{ensure_can_approve, upsert_limit, DOC_REQUISITION};
    let db = crate::db::test_db::seeded().await;
    // A limit counts only on a role that holds the approval right (L3-03).
    let (_, approver_role) =
        account_with_permissions(&db, "limit_source", &[crate::rbac::permissions::INV_APPROVE]).await;
    // The user also holds the right permanently through another role with no limit row, so the
    // right check passes in every case below and each refusal comes from the limit's own validity.
    let (_, rights_role) =
        account_with_permissions(&db, "limit_rights", &[crate::rbac::permissions::INV_APPROVE]).await;
    upsert_limit(
        &db,
        crate::inventory::domain::ProcurementApprovalLimitInput {
            role_id: approver_role,
            document_type: DOC_REQUISITION.into(),
            max_amount: None,
            is_active: Some(true),
            actor_id: None,
        },
    )
    .await
    .expect("limit");
    let author = insert_user(&db, "limit_author").await;
    let approver = insert_user(&db, "limit_approver").await;
    let approve = || ensure_can_approve(&db, DOC_REQUISITION, 1, Some(author), Some(approver));
    let give_right = || raw_assignment(&db, "limit-right", approver, rights_role, "tenant", None, None, None);
    give_right().await;

    // An emergency grant that lapsed a minute ago (same day) no longer carries the limit.
    raw_assignment(
        &db,
        "limit-lapsed",
        approver,
        approver_role,
        "tenant",
        None,
        Some(stamp(-chrono::Duration::minutes(1))),
        None,
    )
    .await;
    let refusal = format!(
        "{:?}",
        approve().await.expect_err("a lapsed grant keeps no approval limit")
    );
    assert!(refusal.contains("GATE_PROC_NO_APPROVAL_LIMIT"), "{refusal}");
    clear_assignments(&db, approver).await;
    give_right().await;
    // Nor does an assignment whose validity ended a minute ago.
    raw_assignment(
        &db,
        "limit-ended",
        approver,
        approver_role,
        "tenant",
        None,
        None,
        Some(stamp(-chrono::Duration::minutes(1))),
    )
    .await;
    let refusal = format!(
        "{:?}",
        approve()
            .await
            .expect_err("an ended assignment keeps no approval limit")
    );
    assert!(refusal.contains("GATE_PROC_NO_APPROVAL_LIMIT"), "{refusal}");
    clear_assignments(&db, approver).await;
    give_right().await;
    raw_assignment(
        &db,
        "limit-running",
        approver,
        approver_role,
        "tenant",
        None,
        Some(stamp(chrono::Duration::hours(1))),
        None,
    )
    .await;
    approve().await.expect("a running grant carries the limit");
}

#[tokio::test]
async fn the_last_admin_guard_counts_like_plant_administration() {
    let db = crate::db::test_db::seeded().await;
    let admin_role = role_id(&db, "Administrator").await;
    let base = active_admin_holders(&db).await.unwrap().active;

    let site = insert_user(&db, "guard_site_admin").await;
    raw_assignment(&db, "guard-site", site, admin_role, "site", Some("1"), None, None).await;
    let emergency = insert_user(&db, "guard_emergency_admin").await;
    raw_assignment(
        &db,
        "guard-emergency",
        emergency,
        admin_role,
        "tenant",
        None,
        Some(stamp(chrono::Duration::hours(1))),
        None,
    )
    .await;
    let ended = insert_user(&db, "guard_ended_admin").await;
    raw_assignment(
        &db,
        "guard-ended",
        ended,
        admin_role,
        "tenant",
        None,
        None,
        Some(stamp(-chrono::Duration::hours(1))),
    )
    .await;
    assert_eq!(
        active_admin_holders(&db).await.unwrap().active,
        base,
        "site-scoped, emergency and ended administrators cannot administer the plant"
    );

    let plant = insert_user(&db, "guard_plant_admin").await;
    raw_assignment(&db, "guard-plant", plant, admin_role, "tenant", None, None, None).await;
    assert_eq!(active_admin_holders(&db).await.unwrap().active, base + 1);
    for id in [site, emergency, ended, plant] {
        assert_eq!(
            is_plant_admin(&db, id).await.unwrap(),
            id == plant,
            "the guard and the plant-administrator rule agree"
        );
    }
}

async fn block_session_rows(db: &DatabaseConnection, blocked: bool) {
    let sql = if blocked {
        "CREATE TRIGGER block_session_rows BEFORE INSERT ON app_sessions \
         BEGIN SELECT RAISE(ABORT, 'disk full'); END"
    } else {
        "DROP TRIGGER block_session_rows"
    };
    db.execute(Statement::from_string(DbBackend::Sqlite, sql.to_string()))
        .await
        .unwrap();
}

#[tokio::test]
async fn a_password_change_and_its_session_rotation_commit_together() {
    use crate::auth::session_manager::change_password_and_rotate;
    let db = crate::db::test_db::seeded().await;
    let state = AppState::new(db.clone());
    let worker = insert_user(&db, "atomic_change").await;
    let uid = i32::try_from(worker).unwrap();
    let session_id = open_session(&state, &db, worker, "atomic_change").await;
    let hash = || async {
        db.query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT password_hash FROM user_accounts WHERE id = ?",
            [worker.into()],
        ))
        .await
        .unwrap()
        .unwrap()
        .try_get::<String>("", "password_hash")
        .unwrap()
    };
    let revoked = |id: String| {
        let db = db.clone();
        async move {
            scalar_i64(
                &db,
                "SELECT is_revoked AS v FROM app_sessions WHERE id = ?",
                vec![id.into()],
            )
            .await
        }
    };

    // The new session row cannot be written: nothing changes, not even the password.
    block_session_rows(&db, true).await;
    let failed = change_password_and_rotate(&db, &state.session, uid, own_change("new-hash", false)).await;
    assert!(failed.is_err(), "{failed:?}");
    assert_eq!(hash().await, "x", "no password written without its rotation");
    assert_eq!(revoked(session_id.clone()).await, 0, "the current session stays open");
    assert_eq!(
        state.session.read().await.current.as_ref().unwrap().session_db_id,
        session_id
    );

    block_session_rows(&db, false).await;
    change_password_and_rotate(&db, &state.session, uid, own_change("new-hash", false))
        .await
        .expect("change");
    assert_eq!(hash().await, "new-hash");
    assert_eq!(revoked(session_id).await, 1);
    let current = state
        .session
        .read()
        .await
        .current
        .as_ref()
        .unwrap()
        .session_db_id
        .clone();
    assert_eq!(revoked(current).await, 0, "only the rotated session is alive");
}

#[tokio::test]
async fn a_sign_in_whose_session_row_fails_leaves_no_session_in_memory() {
    use crate::auth::session_manager::{store_session_or_clear, SessionManager};
    let db = crate::db::test_db::seeded().await;
    let worker = insert_user(&db, "row_less_login").await;
    let uid = i32::try_from(worker).unwrap();
    let mut manager = SessionManager::new();
    let (session_id, expires) = {
        let s = manager.create_session(caller_for(worker, "row_less_login"));
        (s.session_db_id.clone(), s.expires_at.to_rfc3339())
    };
    block_session_rows(&db, true).await;
    let failed = store_session_or_clear(&db, &mut manager, uid, &session_id, &expires).await;
    assert!(failed.is_err());
    assert!(manager.current.is_none(), "no row-less session in memory");

    block_session_rows(&db, false).await;
    let (session_id, expires) = {
        let s = manager.create_session(caller_for(worker, "row_less_login"));
        (s.session_db_id.clone(), s.expires_at.to_rfc3339())
    };
    store_session_or_clear(&db, &mut manager, uid, &session_id, &expires)
        .await
        .expect("stored");
    assert!(manager.current.is_some());
}

#[tokio::test]
async fn a_user_created_on_a_site_gets_only_that_site_and_administrators_stay_plant_wide() {
    let db = crate::db::test_db::seeded().await;
    let state = AppState::new(db.clone());
    let caller = admin_caller(&db).await;
    let readonly = role_id(&db, "Readonly").await;
    let administrator = role_id(&db, "Administrator").await;
    // A site of its own (the seeded test database has no org tree).
    for sql in [
        "INSERT INTO org_structure_models (entity_sync_id, version_number, status, description, created_at, updated_at)
         VALUES ('scoped-user-structure', 1, 'active', 'test', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')",
        "INSERT INTO org_node_types (entity_sync_id, structure_model_id, code, label, can_host_assets, can_own_work,
            can_carry_cost_center, can_aggregate_kpis, can_receive_permits, is_root_type, is_active, created_at, updated_at)
         SELECT 'scoped-user-type', id, 'SITE', 'Site', 1, 1, 1, 1, 1, 1, 1, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z'
           FROM org_structure_models WHERE entity_sync_id = 'scoped-user-structure'",
        "INSERT INTO org_nodes (entity_sync_id, code, name, node_type_id, parent_id, ancestor_path, depth, status,
            created_at, updated_at, row_version, structure_model_id)
         SELECT 'scoped-user-site', 'SITE-SU', 'Site SU', t.id, NULL, '/', 0, 'active',
                '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z', 1, t.structure_model_id
           FROM org_node_types t WHERE t.entity_sync_id = 'scoped-user-type'",
    ] {
        db.execute(Statement::from_string(DbBackend::Sqlite, sql.to_string()))
            .await
            .expect(sql);
    }
    let site: i64 = db
        .query_one(Statement::from_string(
            DbBackend::Sqlite,
            "SELECT id FROM org_nodes WHERE entity_sync_id = 'scoped-user-site'".to_string(),
        ))
        .await
        .expect("query")
        .expect("the site")
        .try_get("", "id")
        .expect("id");
    let input = |name: &str, role: i64, node: Option<i64>| CreateUserInput {
        username: name.into(),
        identity_mode: "local".into(),
        role_id: role,
        scope_node_id: node,
        personnel_id: None,
        initial_password: Some("ValidPass1".into()),
        force_password_change: None,
        display_name: None,
    };

    // On a site: one assignment on that node, no plant-wide one added.
    let created = create_user_impl(&state, &caller, input("site.tech", readonly, Some(site)))
        .await
        .expect("site user");
    let scopes = db
        .query_all(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT scope_type, scope_reference FROM user_scope_assignments WHERE user_id = ? AND deleted_at IS NULL",
            [created.id.into()],
        ))
        .await
        .expect("assignments")
        .iter()
        .map(|r| {
            (
                r.try_get::<String>("", "scope_type").expect("type"),
                r.try_get::<Option<String>>("", "scope_reference").expect("reference"),
            )
        })
        .collect::<Vec<_>>();
    assert_eq!(scopes, vec![("org_node".to_string(), Some(site.to_string()))]);

    // A deleted or unknown node is refused; an administrator role on a site is refused.
    assert!(
        create_user_impl(&state, &caller, input("ghost.tech", readonly, Some(999_999)))
            .await
            .is_err()
    );
    let admin_on_site = create_user_impl(&state, &caller, input("site.admin", administrator, Some(site)))
        .await
        .expect_err("administrator on a site");
    assert!(
        format!("{admin_on_site:?}").contains("SCOPE_ADMIN_ROLE_PLANT_WIDE"),
        "{admin_on_site:?}"
    );

    // Emergency access follows the same rule.
    let in_one_hour = (chrono::Utc::now() + chrono::Duration::hours(1)).to_rfc3339();
    let emergency = grant_emergency_elevation_impl(
        &state,
        &caller,
        GrantEmergencyElevationInput {
            user_id: created.id,
            role_id: administrator,
            scope_type: "org_node".into(),
            scope_reference: Some(site.to_string()),
            reason: "Line stop".into(),
            expires_at: in_one_hour,
        },
    )
    .await
    .expect_err("emergency administrator on a site");
    assert!(
        format!("{emergency:?}").contains("SCOPE_ADMIN_ROLE_PLANT_WIDE"),
        "{emergency:?}"
    );
}

/// Audit rows of a session-check event for a session (`action_code`, `details_json`).
async fn session_audit(db: &DatabaseConnection, action: &str, session_id: &str) -> Vec<String> {
    db.query_all(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        "SELECT details_json FROM audit_events WHERE action_code = ? AND target_id = ? ORDER BY id",
        [action.into(), session_id.into()],
    ))
    .await
    .expect("audit rows")
    .iter()
    .map(|r| {
        r.try_get::<Option<String>>("", "details_json")
            .ok()
            .flatten()
            .unwrap_or_default()
    })
    .collect()
}

/// F1 (owner test of 0.9.1): a password date later than this device's clock (written while a
/// clock ran ahead) closed every new session at once, so signing in again never helped. It is now
/// a clock anomaly, recorded once; a real change after sign-in still ends the session.
#[tokio::test]
async fn a_password_date_ahead_of_the_clock_keeps_new_sessions_and_a_real_change_still_ends_them() {
    use crate::auth::session_manager::enforce_stored_session;
    let db = crate::db::test_db::seeded().await;
    let state = AppState::new(db.clone());
    let worker = insert_user(&db, "clock_worker").await;
    let user = caller_for(worker, "clock_worker");
    let ahead = (chrono::Utc::now() + chrono::Duration::days(3)).to_rfc3339();
    db.execute(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        "UPDATE user_accounts SET password_changed_at = ? WHERE id = ?",
        [ahead.into(), worker.into()],
    ))
    .await
    .unwrap();

    let session_id = open_session(&state, &db, worker, "clock_worker").await;
    for _ in 0..3 {
        enforce_stored_session(&db, &state.session, &user, Some(&session_id))
            .await
            .expect("a fresh session survives a password date ahead of the clock");
    }
    let anomalies = session_audit(&db, crate::audit::event_type::SESSION_CLOCK_ANOMALY, &session_id).await;
    assert_eq!(anomalies.len(), 1, "recorded once per session: {anomalies:?}");

    // A real change arrives (on another device, by sync): the stored value changes.
    let changed = (chrono::Utc::now() + chrono::Duration::days(3) + chrono::Duration::hours(1)).to_rfc3339();
    db.execute(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        "UPDATE user_accounts SET password_changed_at = ? WHERE id = ?",
        [changed.into(), worker.into()],
    ))
    .await
    .unwrap();
    let refused = enforce_stored_session(&db, &state.session, &user, Some(&session_id)).await;
    assert!(matches!(refused, Err(AppError::Auth(_))), "{refused:?}");
    assert!(state.session.read().await.current.is_none());
    assert_eq!(
        scalar_i64(
            &db,
            "SELECT is_revoked AS v FROM app_sessions WHERE id = ?",
            vec![session_id.clone().into()],
        )
        .await,
        1
    );
    let closed = session_audit(&db, crate::audit::event_type::SESSION_CLOSED, &session_id).await;
    assert_eq!(closed.len(), 1, "{closed:?}");
    assert!(closed[0].contains("password_changed"), "{closed:?}");
}

/// A change made soon after sign-in (within the clock tolerance of the session start) ends the
/// session once the session has read the account's date: the value changed, whatever the clocks.
#[tokio::test]
async fn a_password_change_soon_after_sign_in_ends_the_session() {
    use crate::auth::session_manager::enforce_stored_session;
    let db = crate::db::test_db::seeded().await;
    let state = AppState::new(db.clone());
    let worker = insert_user(&db, "quick_change").await;
    let user = caller_for(worker, "quick_change");
    let session_id = open_session(&state, &db, worker, "quick_change").await;
    enforce_stored_session(&db, &state.session, &user, Some(&session_id))
        .await
        .expect("open session passes");
    db.execute(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        "UPDATE user_accounts SET password_changed_at = ? WHERE id = ?",
        [chrono::Utc::now().to_rfc3339().into(), worker.into()],
    ))
    .await
    .unwrap();
    let refused = enforce_stored_session(&db, &state.session, &user, Some(&session_id)).await;
    assert!(matches!(refused, Err(AppError::Auth(_))), "{refused:?}");
}

/// Every end of a session by the stored-state check is audited with its reason.
#[tokio::test]
async fn a_closed_session_is_audited_with_its_reason() {
    use crate::auth::session_manager::enforce_stored_session;
    let db = crate::db::test_db::seeded().await;
    let state = AppState::new(db.clone());
    let worker = insert_user(&db, "revoked_reason").await;
    let user = caller_for(worker, "revoked_reason");
    let session_id = open_session(&state, &db, worker, "revoked_reason").await;
    crate::auth::session_manager::revoke_user_sessions(&db, worker)
        .await
        .unwrap();
    let refused = enforce_stored_session(&db, &state.session, &user, Some(&session_id)).await;
    assert!(matches!(refused, Err(AppError::Auth(_))), "{refused:?}");
    let closed = session_audit(&db, crate::audit::event_type::SESSION_CLOSED, &session_id).await;
    assert_eq!(closed.len(), 1, "{closed:?}");
    assert!(closed[0].contains("\"revoked\""), "{closed:?}");
}

/// Sign-in records the session's reference password date: a change made elsewhere right after
/// sign-in (before any command) ends the session even when that date is ahead of this clock.
#[tokio::test]
async fn sign_in_records_the_password_date_so_an_early_change_still_ends_the_session() {
    use crate::auth::session_manager::{enforce_stored_session, store_session_or_clear};
    let db = crate::db::test_db::seeded().await;
    let state = AppState::new(db.clone());
    let worker = insert_user(&db, "early_change").await;
    let user = caller_for(worker, "early_change");
    let session_id = {
        let mut sm = state.session.write().await;
        let id = sm
            .create_session(caller_for(worker, "early_change"))
            .session_db_id
            .clone();
        store_session_or_clear(
            &db,
            &mut sm,
            i32::try_from(worker).unwrap(),
            &id,
            &(chrono::Utc::now() + chrono::Duration::hours(8)).to_rfc3339(),
        )
        .await
        .expect("sign-in stored");
        id
    };
    // Changed on a device whose clock runs an hour ahead, before this session's first command.
    db.execute(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        "UPDATE user_accounts SET password_changed_at = ? WHERE id = ?",
        [
            (chrono::Utc::now() + chrono::Duration::hours(1)).to_rfc3339().into(),
            worker.into(),
        ],
    ))
    .await
    .unwrap();
    let refused = enforce_stored_session(&db, &state.session, &user, Some(&session_id)).await;
    assert!(matches!(refused, Err(AppError::Auth(_))), "{refused:?}");
}

/// Commands run at once at a session's first check (the dashboard): one reference, one audit row.
#[tokio::test]
async fn simultaneous_first_checks_record_one_clock_anomaly() {
    use crate::auth::session_manager::enforce_stored_session;
    let db = crate::db::test_db::seeded().await;
    let state = AppState::new(db.clone());
    let worker = insert_user(&db, "busy_dashboard").await;
    let user = caller_for(worker, "busy_dashboard");
    db.execute(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        "UPDATE user_accounts SET password_changed_at = ? WHERE id = ?",
        [
            (chrono::Utc::now() + chrono::Duration::days(2)).to_rfc3339().into(),
            worker.into(),
        ],
    ))
    .await
    .unwrap();
    let session_id = open_session(&state, &db, worker, "busy_dashboard").await;
    let check = || enforce_stored_session(&db, &state.session, &user, Some(&session_id));
    let (a, b, c, d, e, f) = tokio::join!(check(), check(), check(), check(), check(), check());
    for result in [a, b, c, d, e, f] {
        result.expect("kept");
    }
    let anomalies = session_audit(&db, crate::audit::event_type::SESSION_CLOCK_ANOMALY, &session_id).await;
    assert_eq!(anomalies.len(), 1, "{anomalies:?}");
}

/// Every local password and status write names its author (migration 261, checked on the other PCs
/// by `sync::credential_check`), and the account row sent to them carries it.
#[tokio::test]
async fn every_local_password_and_status_write_names_its_author() {
    use crate::auth::session_manager::change_password_and_rotate;
    let db = crate::db::test_db::seeded().await;
    let state = AppState::new(db.clone());
    let caller = admin_caller(&db).await;
    let admin_id = i64::from(caller.user_id);
    let authors = |user: i64| {
        let db = db.clone();
        async move {
            let row = db
                .query_one(Statement::from_sql_and_values(
                    DbBackend::Sqlite,
                    "SELECT password_changed_by_id, status_changed_by_id, password_changed_at \
                       FROM user_accounts WHERE id = ?",
                    [user.into()],
                ))
                .await
                .expect("query")
                .expect("row");
            (
                row.try_get::<Option<i64>>("", "password_changed_by_id").expect("pw"),
                row.try_get::<Option<i64>>("", "status_changed_by_id").expect("status"),
                row.try_get::<Option<String>>("", "password_changed_at").expect("at"),
            )
        }
    };

    // Created with a password: dated (O5), the creator named for both.
    let readonly = role_id(&db, "Readonly").await;
    let created = create_user_impl(
        &state,
        &caller,
        CreateUserInput {
            username: "authored.user".into(),
            identity_mode: "local".into(),
            role_id: readonly,
            scope_node_id: None,
            personnel_id: None,
            initial_password: Some("ValidPass1".into()),
            force_password_change: None,
            display_name: None,
        },
    )
    .await
    .expect("created");
    let (pw, status, at) = authors(created.id).await;
    assert_eq!((pw, status), (Some(admin_id), Some(admin_id)));
    assert_eq!(
        scalar_i64(
            &db,
            "SELECT COUNT(*) AS v FROM user_accounts WHERE id = ? AND password_set_by_id = ? AND password_set_at = password_changed_at",
            vec![created.id.into(), admin_id.into()],
        )
        .await,
        1,
        "the creator set it"
    );
    assert!(at.is_some(), "a password set at creation is dated");

    // Reset by the administrator.
    let worker = insert_user(&db, "authored_worker").await;
    admin_set_user_password_impl(
        &state,
        &caller,
        AdminSetUserPasswordInput {
            user_id: worker,
            temporary_password: None,
        },
    )
    .await
    .expect("reset");
    assert_eq!(authors(worker).await.0, Some(admin_id));
    let admin_sync: String = db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT entity_sync_id FROM user_accounts WHERE id = ?",
            [admin_id.into()],
        ))
        .await
        .unwrap()
        .unwrap()
        .try_get("", "entity_sync_id")
        .unwrap();
    let sent = crate::sync::test_support::current_payload(
        &db,
        "user_accounts",
        "authored_worker-sync",
        &serde_json::Map::default(),
    )
    .await
    .expect("payload")
    .expect("row");
    assert_eq!(
        sent.get("password_changed_by_sync_id")
            .and_then(serde_json::Value::as_str),
        Some(admin_sync.as_str()),
        "the author travels with the account"
    );

    // Who set it: the administrator, at the reset; sent with the account.
    let root = || {
        let db = db.clone();
        async move {
            let row = db
                .query_one(Statement::from_sql_and_values(
                    DbBackend::Sqlite,
                    "SELECT password_set_by_id, password_set_at, password_changed_at FROM user_accounts WHERE id = ?",
                    [worker.into()],
                ))
                .await
                .expect("query")
                .expect("row");
            (
                row.try_get::<Option<i64>>("", "password_set_by_id").expect("by"),
                row.try_get::<Option<String>>("", "password_set_at").expect("at"),
                row.try_get::<Option<String>>("", "password_changed_at")
                    .expect("changed"),
            )
        }
    };
    let (set_by, set_at, changed_at) = root().await;
    assert_eq!(set_by, Some(admin_id));
    assert!(set_at.is_some() && set_at == changed_at, "set when reset");
    assert_eq!(
        sent.get("password_set_by_sync_id").and_then(serde_json::Value::as_str),
        Some(admin_sync.as_str())
    );

    // Changed by the account itself (forced first change, then a change in the profile): it is the
    // author, and who set the password it replaced is kept (review BLOCKING).
    let uid = i32::try_from(worker).unwrap();
    for forced in [true, false] {
        open_session(&state, &db, worker, "authored_worker").await;
        change_password_and_rotate(&db, &state.session, uid, own_change("own-hash", forced))
            .await
            .expect("own change");
        assert_eq!(authors(worker).await.0, Some(worker), "forced: {forced}");
        let (by, at, _) = root().await;
        assert_eq!((by, at), (Some(admin_id), set_at.clone()), "forced: {forced}");
    }

    // Disabled, then enabled again: who did it is named each time.
    for active in [false, true] {
        set_user_active_impl(
            &state,
            &caller,
            SetUserActiveInput {
                user_id: worker,
                reason: "Shift change".into(),
            },
            active,
        )
        .await
        .expect("status");
        assert_eq!(authors(worker).await.1, Some(admin_id), "active: {active}");
    }

    // `update_user` never switches an account on or off (review SHOULD-FIX: no write of
    // `is_active` without its author): refused, nothing changes.
    set_user_active_impl(
        &state,
        &caller,
        SetUserActiveInput {
            user_id: worker,
            reason: "Leave".into(),
        },
        false,
    )
    .await
    .expect("disabled");
    let refused = update_user_impl(
        &state,
        &caller,
        UpdateUserInput {
            user_id: worker,
            username: None,
            display_name: None,
            email: None,
            phone: None,
            personnel_id: None,
            force_password_change: None,
            is_active: Some(true),
        },
    )
    .await;
    assert!(matches!(refused, Err(AppError::ValidationFailed(_))), "{refused:?}");
    assert_eq!(
        scalar_i64(
            &db,
            "SELECT is_active AS v FROM user_accounts WHERE id = ?",
            vec![worker.into()]
        )
        .await,
        0
    );
    assert_eq!(authors(worker).await.1, Some(admin_id));
}

#[test]
fn an_unknown_permission_is_named_only_when_the_name_fits_a_parameter() {
    assert_eq!(
        unknown_permission_refusal("cst.x"),
        "GATE_ADMIN_PERMISSION_UNKNOWN:permission=cst.x: Permission 'cst.x' does not exist"
    );
    let unnamed = unknown_permission_refusal("a b,c=d");
    assert!(unnamed.starts_with("GATE_ADMIN_PERMISSION_UNKNOWN_UNNAMED: "));
    assert!(!unnamed.contains("permission="));
}

// ── A role limited to part of the plant replaces the plant-wide one (L5-07) ───────────────────

/// A role other than Readonly and the administrator roles (any role a site may carry).
async fn site_role(db: &DatabaseConnection) -> i64 {
    scalar_i64(
        db,
        "SELECT id AS v FROM roles WHERE name NOT IN ('Readonly', 'Administrator', 'Superadmin') \
         AND deleted_at IS NULL AND status != 'retired' ORDER BY id LIMIT 1",
        vec![],
    )
    .await
}

async fn plant_wide_assignment(state: &AppState, caller: &AuthenticatedUser, user: i64, role: i64) -> i64 {
    assign_role_scope_impl(state, caller, assign(user, role, "tenant", None), false, None)
        .await
        .expect("plant-wide role")
        .id
}

fn replacing(user: i64, role: i64, node: &str, ended: &[i64]) -> AssignRoleScopeInput {
    AssignRoleScopeInput {
        end_plant_wide_assignment_ids: ended.to_vec(),
        ..assign(user, role, "org_node", Some(node))
    }
}

async fn is_ended(db: &DatabaseConnection, assignment: i64) -> bool {
    scalar_i64(
        db,
        "SELECT CASE WHEN deleted_at IS NULL THEN 0 ELSE 1 END AS v FROM user_scope_assignments WHERE id = ?",
        vec![assignment.into()],
    )
    .await
        == 1
}

async fn assignment_rows(db: &DatabaseConnection, user: i64) -> i64 {
    scalar_i64(
        db,
        "SELECT COUNT(*) AS v FROM user_scope_assignments WHERE user_id = ?",
        vec![user.into()],
    )
    .await
}

async fn captured_changes(db: &DatabaseConnection, assignment: i64) -> i64 {
    scalar_i64(
        db,
        "SELECT COUNT(*) AS v FROM sync_capture_journal j JOIN user_scope_assignments usa \
         ON usa.entity_sync_id = j.entity_sync_id \
         WHERE j.entity_type = 'user_scope_assignments' AND usa.id = ?",
        vec![assignment.into()],
    )
    .await
}

#[tokio::test]
async fn a_site_role_ends_the_chosen_plant_wide_role_in_the_same_grant() {
    let db = crate::db::test_db::seeded().await;
    crate::sync::capture::install_capture(&db).await.expect("capture");
    seed_org(&db).await;
    let state = AppState::new(db.clone());
    let caller = admin_caller(&db).await;
    let user = insert_user(&db, "site_tech").await;
    let readonly = role_id(&db, "Readonly").await;
    let tech = site_role(&db).await;
    let plant = plant_wide_assignment(&state, &caller, user, readonly).await;
    let captured_before = captured_changes(&db, plant).await;

    let new_id = assign_role_scope_impl(&state, &caller, replacing(user, tech, "902", &[plant]), false, None)
        .await
        .expect("site role replacing the plant-wide one")
        .id;

    assert!(is_ended(&db, plant).await, "the plant-wide role is ended");
    assert!(!is_ended(&db, new_id).await, "the site role is in force");
    assert_eq!(assignment_rows(&db, user).await, 2, "nothing deleted: history kept");
    let row = db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT diff_json FROM admin_change_events WHERE action = 'role_replaced' \
             AND apply_result = 'applied' AND target_user_id = ? AND target_role_id = ?",
            [user.into(), readonly.into()],
        ))
        .await
        .unwrap()
        .expect("ledgered as replaced");
    let diff: serde_json::Value = serde_json::from_str(&row.try_get::<String>("", "diff_json").unwrap()).unwrap();
    assert_eq!(diff["assignment_id"], plant);
    assert_eq!(diff["replaced_by_assignment_id"], new_id);
    assert_eq!(
        scalar_i64(
            &db,
            "SELECT COUNT(*) AS v FROM audit_events WHERE action_code = 'role.replaced' AND target_id = ?",
            vec![plant.to_string().into()],
        )
        .await,
        1,
        "the security journal names the replacement"
    );
    assert!(
        captured_changes(&db, plant).await > captured_before,
        "the ending is captured for the other PCs like any withdrawal"
    );
}

#[tokio::test]
async fn a_site_role_without_replacement_keeps_the_plant_wide_role() {
    let db = crate::db::test_db::seeded().await;
    seed_org(&db).await;
    let state = AppState::new(db.clone());
    let caller = admin_caller(&db).await;
    let user = insert_user(&db, "site_keep").await;
    let readonly = role_id(&db, "Readonly").await;
    let tech = site_role(&db).await;
    let plant = plant_wide_assignment(&state, &caller, user, readonly).await;

    assign_role_scope_impl(&state, &caller, replacing(user, tech, "902", &[]), false, None)
        .await
        .expect("site role kept beside the plant-wide one");
    assert!(!is_ended(&db, plant).await);
    assert_eq!(ledger_count(&db, "role_replaced", "applied").await, 0);
}

#[tokio::test]
async fn a_replacement_is_refused_whole_when_one_choice_is_not_a_plant_wide_role_of_the_account() {
    let db = crate::db::test_db::seeded().await;
    seed_org(&db).await;
    let state = AppState::new(db.clone());
    let caller = admin_caller(&db).await;
    let user = insert_user(&db, "site_mixed").await;
    let other_user = insert_user(&db, "someone_else").await;
    let readonly = role_id(&db, "Readonly").await;
    let tech = site_role(&db).await;
    let plant = plant_wide_assignment(&state, &caller, user, readonly).await;
    let foreign = plant_wide_assignment(&state, &caller, other_user, readonly).await;
    // A site role on another node than the new grant: refused by the plant-wide rule itself, not
    // because the same-scope replacement would have ended it first.
    extra_node(&db, 905, "AREA-A2", Some(901)).await;
    let site_row = assign_role_scope_impl(
        &state,
        &caller,
        assign(user, tech, "org_node", Some("905")),
        false,
        None,
    )
    .await
    .unwrap()
    .id;
    let rows_before = assignment_rows(&db, user).await;

    for bad in [foreign, site_row] {
        let r = assign_role_scope_impl(
            &state,
            &caller,
            replacing(user, readonly, "902", &[plant, bad]),
            false,
            None,
        )
        .await;
        assert!(
            matches!(&r, Err(AppError::ValidationFailed(m)) if m[0].starts_with("GATE_ADMIN_REPLACE_NOT_PLANT_WIDE")),
            "{r:?}"
        );
    }
    // Nothing happened: nothing ended, nothing granted, the site role still in force.
    assert!(!is_ended(&db, plant).await);
    assert!(!is_ended(&db, foreign).await);
    assert!(!is_ended(&db, site_row).await);
    assert_eq!(assignment_rows(&db, user).await, rows_before);

    // A top-level node covers the whole plant: it replaces nothing.
    let r = assign_role_scope_impl(&state, &caller, replacing(user, tech, "901", &[plant]), false, None).await;
    assert!(
        matches!(&r, Err(AppError::ValidationFailed(m)) if m[0].starts_with("GATE_ADMIN_REPLACE_NOT_NARROWER")),
        "{r:?}"
    );
    assert!(!is_ended(&db, plant).await);
}

#[tokio::test]
async fn replacing_needs_the_same_rights_as_withdrawing() {
    let db = crate::db::test_db::seeded().await;
    seed_org(&db).await;
    let state = AppState::new(db.clone());
    let admin = admin_caller(&db).await;
    let (ops_id, ops_role) = account_with_permissions(&db, "ops_replace", &[crate::rbac::permissions::ADM_USERS]).await;
    let ops = caller_for(ops_id, "ops_replace");
    let readonly = role_id(&db, "Readonly").await;
    let stronger = insert_user(&db, "stronger_target").await;
    let plant = plant_wide_assignment(&state, &admin, stronger, readonly).await;

    // The account holds permissions the caller lacks: withdrawing is refused, so is replacing.
    assert!(matches!(
        revoke_assignment_impl(&state, &ops, plant, None, false).await,
        Err(AppError::PermissionDenied(_))
    ));
    let r = assign_role_scope_impl(
        &state,
        &ops,
        replacing(stronger, ops_role, "902", &[plant]),
        false,
        None,
    )
    .await;
    assert!(matches!(r, Err(AppError::PermissionDenied(_))), "{r:?}");
    assert!(!is_ended(&db, plant).await);

    // Nor one's own plant-wide role.
    let own = scalar_i64(
        &db,
        "SELECT id AS v FROM user_scope_assignments WHERE user_id = ? AND deleted_at IS NULL",
        vec![ops_id.into()],
    )
    .await;
    let r = assign_role_scope_impl(&state, &ops, replacing(ops_id, ops_role, "902", &[own]), false, None).await;
    assert!(matches!(r, Err(AppError::PermissionDenied(_))), "{r:?}");
    assert!(!is_ended(&db, own).await);
}

/// One more org node of the seeded structure model (`parent`: `None` for a top node).
async fn extra_node(db: &DatabaseConnection, id: i64, code: &str, parent: Option<i64>) {
    db.execute(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        "INSERT INTO org_nodes (id, entity_sync_id, structure_model_id, code, name, node_type_id, parent_id, \
         status, created_at, updated_at) \
         VALUES (?, ?, 901, ?, ?, 901, ?, 'active', datetime('now'), datetime('now'))",
        [
            id.into(),
            format!("adm-node-{id}").into(),
            code.into(),
            code.into(),
            parent.into(),
        ],
    ))
    .await
    .expect("extra node");
}

/// Roles other than the administrator ones, enough to hold several assignments at one scope.
async fn ordinary_roles(db: &DatabaseConnection) -> Vec<i64> {
    db.query_all(Statement::from_string(
        DbBackend::Sqlite,
        "SELECT id FROM roles WHERE name NOT IN ('Administrator', 'Superadmin') \
         AND deleted_at IS NULL AND status != 'retired' ORDER BY id"
            .to_string(),
    ))
    .await
    .unwrap()
    .iter()
    .map(|r| r.try_get::<i64>("", "id").unwrap())
    .collect()
}

async fn assignment_by_tag(db: &DatabaseConnection, tag: &str) -> i64 {
    scalar_i64(
        db,
        "SELECT id AS v FROM user_scope_assignments WHERE entity_sync_id = ?",
        vec![format!("{tag}-usa").into()],
    )
    .await
}

#[tokio::test]
async fn ended_expired_and_emergency_assignments_are_never_replacement_choices() {
    let db = crate::db::test_db::seeded().await;
    seed_org(&db).await;
    let state = AppState::new(db.clone());
    let caller = admin_caller(&db).await;
    let user = insert_user(&db, "site_bad_ids").await;
    let roles = ordinary_roles(&db).await;
    assert!(roles.len() >= 4, "{roles:?}");
    let tech = roles[0];
    let plant = plant_wide_assignment(&state, &caller, user, roles[1]).await;
    let past = (chrono::Utc::now() - chrono::Duration::days(2))
        .format("%Y-%m-%dT%H:%M:%SZ")
        .to_string();
    let soon = (chrono::Utc::now() + chrono::Duration::hours(2))
        .format("%Y-%m-%dT%H:%M:%SZ")
        .to_string();
    raw_assignment(&db, "bad-ended", user, roles[2], "tenant", None, None, None).await;
    let ended = assignment_by_tag(&db, "bad-ended").await;
    db.execute(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        "UPDATE user_scope_assignments SET deleted_at = ? WHERE id = ?",
        [past.clone().into(), ended.into()],
    ))
    .await
    .unwrap();
    raw_assignment(&db, "bad-expired", user, roles[2], "tenant", None, None, Some(past)).await;
    let expired = assignment_by_tag(&db, "bad-expired").await;
    raw_assignment(&db, "bad-emergency", user, roles[3], "tenant", None, Some(soon), None).await;
    let emergency = assignment_by_tag(&db, "bad-emergency").await;
    let rows_before = assignment_rows(&db, user).await;

    for bad in [ended, expired, emergency] {
        let r = assign_role_scope_impl(
            &state,
            &caller,
            replacing(user, tech, "902", &[plant, bad]),
            false,
            None,
        )
        .await;
        assert!(
            matches!(&r, Err(AppError::ValidationFailed(m)) if m[0].starts_with("GATE_ADMIN_REPLACE_NOT_PLANT_WIDE")),
            "{bad}: {r:?}"
        );
    }
    assert!(!is_ended(&db, plant).await);
    assert!(!is_ended(&db, expired).await);
    assert!(!is_ended(&db, emergency).await);
    assert_eq!(assignment_rows(&db, user).await, rows_before, "nothing granted");
}

#[tokio::test]
async fn with_several_top_nodes_a_top_node_is_only_part_of_the_plant() {
    let db = crate::db::test_db::seeded().await;
    seed_org(&db).await;
    extra_node(&db, 903, "SITE-B", None).await;
    let state = AppState::new(db.clone());
    let caller = admin_caller(&db).await;
    let user = insert_user(&db, "site_multi_root").await;
    let roles = ordinary_roles(&db).await;
    let on_top = assign_role_scope_impl(
        &state,
        &caller,
        assign(user, roles[1], "org_node", Some("901")),
        false,
        None,
    )
    .await
    .unwrap()
    .id;
    let r = assign_role_scope_impl(
        &state,
        &caller,
        replacing(user, roles[0], "902", &[on_top]),
        false,
        None,
    )
    .await;
    assert!(
        matches!(&r, Err(AppError::ValidationFailed(m)) if m[0].starts_with("GATE_ADMIN_REPLACE_NOT_PLANT_WIDE")),
        "{r:?}"
    );
    assert!(!is_ended(&db, on_top).await);

    // A top node is narrower than the plant: a role there replaces the plant-wide one.
    let plant = plant_wide_assignment(&state, &caller, user, roles[2]).await;
    assign_role_scope_impl(&state, &caller, replacing(user, roles[0], "903", &[plant]), false, None)
        .await
        .expect("a top node among several replaces the plant-wide role");
    assert!(is_ended(&db, plant).await);
}

#[tokio::test]
async fn a_node_outside_the_active_structure_replaces_nothing() {
    let db = crate::db::test_db::seeded().await;
    seed_org(&db).await;
    let state = AppState::new(db.clone());
    let caller = admin_caller(&db).await;
    let user = insert_user(&db, "site_old_model").await;
    let roles = ordinary_roles(&db).await;
    let plant = plant_wide_assignment(&state, &caller, user, roles[1]).await;
    db.execute(Statement::from_string(
        DbBackend::Sqlite,
        "UPDATE org_structure_models SET status = 'superseded' WHERE id = 901".to_string(),
    ))
    .await
    .unwrap();
    let r = assign_role_scope_impl(&state, &caller, replacing(user, roles[0], "902", &[plant]), false, None).await;
    assert!(
        matches!(&r, Err(AppError::ValidationFailed(m)) if m[0].starts_with("GATE_ADMIN_REPLACE_NOT_NARROWER")),
        "{r:?}"
    );
    assert!(!is_ended(&db, plant).await);
}

#[tokio::test]
async fn replacing_the_last_administrators_plant_wide_role_is_refused_and_rolled_back() {
    let db = crate::db::test_db::seeded().await;
    seed_org(&db).await;
    let state = AppState::new(db.clone());
    let caller = admin_caller(&db).await;
    let admin_role = role_id(&db, "Administrator").await;
    let tech = site_role(&db).await;
    let boss = insert_user(&db, "plant_boss").await;
    let boss_admin = plant_wide_assignment(&state, &caller, boss, admin_role).await;
    // The built-in account counts as an administrator only once its password was chosen: the
    // other account is the only one now (`auth::last_admin`).
    let only = assignment_by_role(&db, boss, admin_role).await;
    assert_eq!(only, boss_admin);
    assert!(crate::auth::last_admin::is_sole_active_administrator(&db, boss)
        .await
        .unwrap());
    let rows_before = assignment_rows(&db, boss).await;

    let r = assign_role_scope_impl(
        &state,
        &caller,
        replacing(boss, tech, "902", &[boss_admin]),
        false,
        None,
    )
    .await;
    assert!(
        matches!(&r, Err(AppError::OrgValidationFailed(issues))
            if issues.iter().any(|i| i.code == crate::auth::last_admin::LAST_ADMINISTRATOR_REQUIRED)),
        "{r:?}"
    );
    assert!(!is_ended(&db, boss_admin).await, "not ended");
    assert_eq!(assignment_rows(&db, boss).await, rows_before, "not granted");
    assert_eq!(ledger_count(&db, "role_replaced", "applied").await, 0);
}

async fn assignment_by_role(db: &DatabaseConnection, user: i64, role: i64) -> i64 {
    scalar_i64(
        db,
        "SELECT id AS v FROM user_scope_assignments WHERE user_id = ? AND role_id = ? AND deleted_at IS NULL",
        vec![user.into(), role.into()],
    )
    .await
}

#[tokio::test]
async fn the_top_node_of_a_superseded_structure_is_not_the_whole_plant() {
    let db = crate::db::test_db::seeded().await;
    seed_org(&db).await;
    let state = AppState::new(db.clone());
    let caller = admin_caller(&db).await;
    let user = insert_user(&db, "site_old_top").await;
    let roles = ordinary_roles(&db).await;
    // A role on the top node of structure 901, which is then superseded by structure 902.
    let old_top = assign_role_scope_impl(
        &state,
        &caller,
        assign(user, roles[1], "org_node", Some("901")),
        false,
        None,
    )
    .await
    .unwrap()
    .id;
    for sql in [
        "UPDATE org_structure_models SET status = 'superseded' WHERE id = 901",
        "INSERT INTO org_structure_models (id, entity_sync_id, version_number, status, created_at, updated_at) \
         VALUES (902, 'adm-model-2', 2, 'active', datetime('now'), datetime('now'))",
        "INSERT INTO org_node_types (id, entity_sync_id, structure_model_id, code, label, is_active, created_at, updated_at) \
         VALUES (902, 'adm-nt-2', 902, 'SITE', 'Site', 1, datetime('now'), datetime('now'))",
        "INSERT INTO org_nodes (id, entity_sync_id, structure_model_id, code, name, node_type_id, status, created_at, updated_at) \
         VALUES (910, 'adm-top-2', 902, 'TOP-2', 'Top 2', 902, 'active', datetime('now'), datetime('now'))",
        "INSERT INTO org_nodes (id, entity_sync_id, structure_model_id, code, name, node_type_id, parent_id, status, created_at, updated_at) \
         VALUES (911, 'adm-site-2', 902, 'SITE-2', 'Site 2', 902, 910, 'active', datetime('now'), datetime('now'))",
    ] {
        db.execute(Statement::from_string(DbBackend::Sqlite, sql.to_string()))
            .await
            .expect("second structure");
    }
    let rows_before = assignment_rows(&db, user).await;

    let r = assign_role_scope_impl(
        &state,
        &caller,
        replacing(user, roles[0], "911", &[old_top]),
        false,
        None,
    )
    .await;
    assert!(
        matches!(&r, Err(AppError::ValidationFailed(m)) if m[0].starts_with("GATE_ADMIN_REPLACE_NOT_PLANT_WIDE")),
        "{r:?}"
    );
    assert!(!is_ended(&db, old_top).await, "nothing ended");
    assert_eq!(assignment_rows(&db, user).await, rows_before, "nothing granted");
}
