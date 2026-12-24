//! The value of a site rule at a past moment, and the helpers that set rules in the tests of the
//! modules they relax.

use chrono::{DateTime, Duration, Utc};
use sea_orm::{ConnectionTrait, DatabaseConnection, DbBackend, Statement};

use super::site::{
    inbound_site_setting_event_check, set_site_setting, site_setting, site_setting_was_on, InboundVerdict,
    SetSiteSettingInput, SITE_SETTINGS,
};
use crate::wo::self_verification::SELF_VERIFICATION_SETTING;

async fn exec(db: &DatabaseConnection, sql: &str, values: Vec<sea_orm::Value>) {
    db.execute(Statement::from_sql_and_values(DbBackend::Sqlite, sql, values))
        .await
        .unwrap_or_else(|e| panic!("{sql}: {e}"));
}

fn stamp(at: DateTime<Utc>) -> String {
    at.format("%Y-%m-%dT%H:%M:%SZ").to_string()
}

/// `site` can own work: the rules are set per such site.
async fn owns_work(db: &DatabaseConnection, site: i64) {
    exec(
        db,
        "UPDATE org_node_types SET can_own_work = 1 WHERE id = (SELECT node_type_id FROM org_nodes WHERE id = ?)",
        vec![site.into()],
    )
    .await;
}

/// Sets `key` at `site` as the Settings screen did at `at`, with its audited change.
pub(crate) async fn set_rule_at(db: &DatabaseConnection, site: i64, key: &str, value: bool, at: DateTime<Utc>) {
    owns_work(db, site).await;
    let (value, at) = (value.to_string(), stamp(at));
    exec(
        db,
        "INSERT INTO site_setting_events (entity_sync_id, site_node_id, setting_key, new_value_json, reason, \
         changed_by_id, required_step_up, changed_at) \
         SELECT 'rule-' || lower(hex(randomblob(8))), ?, ?, ?, 'Un seul responsable sur ce site', id, 1, ? \
           FROM user_accounts WHERE username = 'admin'",
        vec![site.into(), key.into(), value.clone().into(), at.clone().into()],
    )
    .await;
    exec(
        db,
        "DELETE FROM site_settings WHERE site_node_id = ? AND setting_key = ?",
        vec![site.into(), key.into()],
    )
    .await;
    exec(
        db,
        "INSERT INTO site_settings (entity_sync_id, site_node_id, setting_key, value_json, updated_at) \
         VALUES ('rule-' || lower(hex(randomblob(8))), ?, ?, ?, ?)",
        vec![site.into(), key.into(), value.into(), at.into()],
    )
    .await;
}

/// Sets `key` at `site` now.
pub(crate) async fn set_rule(db: &DatabaseConnection, site: i64, key: &str, value: bool) {
    set_rule_at(db, site, key, value, Utc::now()).await;
}

/// Every site rule of the catalogue switched on, at every node of the plant, since yesterday.
pub(crate) async fn every_rule_on(db: &DatabaseConnection) {
    let nodes = db
        .query_all(Statement::from_string(DbBackend::Sqlite, "SELECT id FROM org_nodes"))
        .await
        .expect("nodes");
    assert!(!nodes.is_empty(), "a plant with a site");
    for node in nodes {
        let node: i64 = node.try_get("", "id").expect("id");
        for rule in SITE_SETTINGS {
            set_rule_at(db, node, rule.key, true, Utc::now() - Duration::days(1)).await;
            assert_eq!(site_setting(db, node, rule.key).await.expect("read"), Some(true));
        }
    }
}

/// The value counts at the time of the action: neither a later change nor an earlier one.
#[tokio::test]
async fn a_rule_is_read_as_it_was_when_the_work_was_done() {
    let db = crate::db::test_db::seeded().await;
    crate::wo::closeout_tests::tests::seed_test_equipment(&db).await;
    let site = 1;
    let key = SELF_VERIFICATION_SETTING;
    let now = Utc::now();
    let was_on = |hours: i64| {
        let db = &db;
        async move {
            site_setting_was_on(db, site, key, now - Duration::hours(hours))
                .await
                .expect("read")
        }
    };
    assert!(!was_on(0).await, "never set: strict");

    set_rule_at(&db, site, key, true, now - Duration::hours(10)).await;
    set_rule_at(&db, site, key, false, now - Duration::hours(4)).await;
    assert!(!was_on(12).await, "before it was switched on");
    assert!(was_on(10).await);
    assert!(was_on(6).await, "while it was on, though it is off now");
    assert!(!was_on(2).await, "after it was switched off");
    assert_eq!(site_setting(&db, site, key).await.expect("read"), Some(false));

    // The clocks of two devices may differ by some minutes.
    let near = |minutes: i64| now - Duration::hours(10) - Duration::minutes(minutes);
    assert!(site_setting_was_on(&db, site, key, near(8)).await.expect("read"));
    assert!(!site_setting_was_on(&db, site, key, near(12)).await.expect("read"));

    // A rule marked on without its audited change relaxes nothing; one marked off counts.
    exec(&db, "DELETE FROM site_setting_events", vec![]).await;
    exec(
        &db,
        "UPDATE site_settings SET value_json = 'true', updated_at = ?",
        vec![stamp(now - Duration::hours(10)).into()],
    )
    .await;
    assert!(!was_on(6).await);

    // A change whose time cannot be read: strict.
    set_rule_at(&db, site, key, true, now - Duration::hours(10)).await;
    assert!(was_on(6).await);
    exec(&db, "UPDATE site_setting_events SET changed_at = 'hier'", vec![]).await;
    assert!(!was_on(6).await);
}

/// An account holding `role` for the whole plant (`emergency`: by a temporary emergency grant).
async fn person(db: &DatabaseConnection, name: &str, role: &str, emergency: bool) -> i32 {
    let now = stamp(Utc::now());
    exec(
        db,
        "INSERT INTO user_accounts (entity_sync_id, username, display_name, identity_mode, is_active, is_admin, \
         force_password_change, created_at, updated_at) VALUES (?, ?, ?, 'local', 1, 0, 0, ?, ?)",
        vec![
            format!("sync-{name}").into(),
            name.into(),
            name.into(),
            now.clone().into(),
            now.clone().into(),
        ],
    )
    .await;
    exec(
        db,
        "INSERT INTO user_scope_assignments (entity_sync_id, user_id, role_id, scope_type, is_emergency, \
         emergency_reason, emergency_expires_at, created_at, updated_at) \
         SELECT 'usa-' || u.username, u.id, r.id, 'tenant', ?, ?, ?, ?, ? FROM user_accounts u, roles r \
          WHERE u.username = ? AND r.name = ?",
        vec![
            i32::from(emergency).into(),
            emergency.then(|| "Remplacement".to_string()).into(),
            emergency.then(|| stamp(Utc::now() + Duration::hours(4))).into(),
            now.clone().into(),
            now.into(),
            name.into(),
            role.into(),
        ],
    )
    .await;
    let row = db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT u.id FROM user_accounts u JOIN user_scope_assignments a ON a.user_id = u.id WHERE u.username = ?",
            [name.into()],
        ))
        .await
        .expect("read")
        .unwrap_or_else(|| panic!("role {role} exists"));
    i32::try_from(row.try_get::<i64>("", "id").expect("id")).expect("id")
}

/// A role made in the plant holding `rights` and nothing else.
async fn role_with(db: &DatabaseConnection, name: &str, rights: &[&str]) {
    exec(
        db,
        "INSERT INTO roles (entity_sync_id, name, role_type, status, is_system, created_at, updated_at, row_version) \
         VALUES (?, ?, 'custom', 'active', 0, ?, ?, 1)",
        vec![
            format!("role-{name}").into(),
            name.into(),
            stamp(Utc::now()).into(),
            stamp(Utc::now()).into(),
        ],
    )
    .await;
    for right in rights {
        exec(
            db,
            "INSERT INTO role_permissions (role_id, permission_id, granted_at) \
             SELECT r.id, p.id, strftime('%Y-%m-%dT%H:%M:%SZ','now') FROM roles r, permissions p WHERE r.name = ? AND p.name = ?",
            vec![name.into(), (*right).into()],
        )
        .await;
    }
}

/// Sets the rule `key` at site 1 on the Settings screen, as `actor`.
async fn change(db: &DatabaseConnection, key: &str, value: bool, actor: i32) -> Result<(), String> {
    let version = super::site::list_site_settings(db, key)
        .await
        .expect("rules")
        .iter()
        .find(|s| s.site_node_id == 1)
        .expect("site")
        .row_version;
    set_site_setting(
        db,
        &SetSiteSettingInput {
            site_node_id: 1,
            key: key.into(),
            value,
            reason: "Un seul responsable sur ce site".into(),
            expected_row_version: version,
        },
        actor,
        true,
    )
    .await
    .map_err(|e| format!("{e:?}"))
}

/// Every rule: only an administrator switches it on; the settings right alone switches it off.
#[tokio::test]
async fn only_an_administrator_switches_a_rule_on() {
    use crate::rbac::permissions::{ADM_ROLES, ADM_SETTINGS};
    let db = crate::db::test_db::seeded().await;
    crate::wo::closeout_tests::tests::seed_test_equipment(&db).await;
    owns_work(&db, 1).await;
    role_with(&db, "Réglages", &[ADM_SETTINGS]).await;
    role_with(&db, "Rôles", &[ADM_ROLES]).await;
    role_with(&db, "Responsable du site", &[ADM_SETTINGS, ADM_ROLES]).await;
    let refused = [
        person(&db, "superviseur", "Supervisor", false).await,
        person(&db, "chef", "Maintenance Supervisor", false).await,
        person(&db, "reglages", "Réglages", false).await,
        person(&db, "roles", "Rôles", false).await,
        person(&db, "remplacant", "Administrator", true).await,
    ];
    let allowed = [
        person(&db, "second.admin", "Administrator", false).await,
        person(&db, "responsable", "Responsable du site", false).await,
    ];
    let supervisor = refused[0];
    for rule in SITE_SETTINGS {
        for actor in refused {
            let outcome = change(&db, rule.key, true, actor).await;
            assert!(
                outcome.as_ref().is_err_and(|e| e.contains("SITE_RULE_ADMIN_REQUIRED")),
                "{} by {actor}: {outcome:?}",
                rule.key
            );
            assert_ne!(site_setting(&db, 1, rule.key).await.expect("read"), Some(true));
        }
        for actor in allowed {
            change(&db, rule.key, true, actor).await.expect("an administrator");
            assert_eq!(site_setting(&db, 1, rule.key).await.expect("read"), Some(true));
            change(&db, rule.key, false, supervisor).await.expect("the strict side");
            assert_eq!(site_setting(&db, 1, rule.key).await.expect("read"), Some(false));
        }
    }
}

/// The same rule on arrival, without judging again a rule already held here.
#[tokio::test]
async fn a_received_change_is_judged_by_the_same_right() {
    use crate::rbac::permissions::ADM_SETTINGS;
    let db = crate::db::test_db::seeded().await;
    crate::wo::closeout_tests::tests::seed_test_equipment(&db).await;
    let key = SELF_VERIFICATION_SETTING;
    set_rule_at(&db, 1, key, true, Utc::now() - Duration::days(2)).await;
    role_with(&db, "Réglages", &[ADM_SETTINGS]).await;
    person(&db, "superviseur", "Supervisor", false).await;
    person(&db, "reglages", "Réglages", false).await;
    person(&db, "second.admin", "Administrator", false).await;
    let event = |author: &str, on: bool| {
        let serde_json::Value::Object(event) = serde_json::json!({
            "site_node_sync_id": "site-1",
            "setting_key": key,
            "new_value_json": on.to_string(),
            "reason": "Un seul responsable sur ce site",
            "changed_by_sync_id": format!("sync-{author}"),
            "required_step_up": 1,
            "changed_at": stamp(Utc::now()),
        }) else {
            unreachable!()
        };
        event
    };
    let judged = |author: &'static str, on: bool| {
        let (db, event) = (&db, event(author, on));
        async move { inbound_site_setting_event_check(db, &event).await.expect("check") }
    };
    for author in ["superviseur", "reglages"] {
        let verdict = judged(author, true).await;
        assert!(
            matches!(
                verdict,
                Some(InboundVerdict::Conflict {
                    code: "SITE_SETTING_UNAUDITED",
                    ..
                })
            ),
            "{author}: {verdict:?}"
        );
        assert_eq!(judged(author, false).await, None, "{author} may switch it off");
    }
    assert_eq!(judged("second.admin", true).await, None);

    // The missing right is on its way (an administrator's role, received, not applied yet): the change waits.
    exec(
        &db,
        "INSERT INTO sync_inbox (server_batch_id, checkpoint_token, entity_type, entity_sync_id, operation, \
         row_version, payload_json, payload_hash, apply_status) \
         SELECT 'b-right', 'c1', 'user_scope_assignments', 'usa-later', 'upsert', 1, \
                json_object('user_sync_id', 'sync-superviseur', 'role_sync_id', entity_sync_id, \
                            'scope_type', 'tenant', 'is_emergency', 0), 'h-right', 'pending' \
           FROM roles WHERE name = 'Administrator'",
        vec![],
    )
    .await;
    let verdict = judged("superviseur", true).await;
    assert!(matches!(verdict, Some(InboundVerdict::Defer(_))), "{verdict:?}");
    let verdict = judged("reglages", true).await;
    assert!(matches!(verdict, Some(InboundVerdict::Conflict { .. })), "{verdict:?}");

    // The rule held here before stays as it was.
    assert_eq!(site_setting(&db, 1, key).await.expect("read"), Some(true));
}
