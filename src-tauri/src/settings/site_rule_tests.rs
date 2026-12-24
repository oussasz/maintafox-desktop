//! The value of a site rule at a past moment, and the helpers that set rules in the tests of the
//! modules they relax.

use chrono::{DateTime, Duration, Utc};
use sea_orm::{ConnectionTrait, DatabaseConnection, DbBackend, Statement};

use super::site::{
    inbound_site_setting_event_check, list_site_setting_events, list_site_settings, set_site_setting, site_setting,
    site_setting_was_on, InboundVerdict, SetSiteSettingInput, SITE_SETTINGS,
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

/// The upgrade cancels nothing: a rule switched on earlier by a role made in the plant with the
/// settings right alone stays on, and its holder can still switch it off.
#[tokio::test]
async fn a_rule_switched_on_before_the_upgrade_stays_on() {
    let db = crate::db::test_db::seeded().await;
    crate::wo::closeout_tests::tests::seed_test_equipment(&db).await;
    role_with(&db, "Réglages", &[crate::rbac::permissions::ADM_SETTINGS]).await;
    let holder = person(&db, "reglages", "Réglages", false).await;
    for rule in SITE_SETTINGS {
        set_rule_at(&db, 1, rule.key, true, Utc::now() - Duration::days(30)).await;
    }
    for change in [
        "UPDATE site_settings SET updated_by_id = ?",
        "UPDATE site_setting_events SET changed_by_id = ?",
    ] {
        exec(&db, change, vec![holder.into()]).await;
    }
    for rule in SITE_SETTINGS {
        assert_eq!(on_everywhere(&db, 1, rule.key).await, [true; 3], "{}", rule.key);
        change(&db, rule.key, false, holder).await.expect("switched off");
        assert_eq!(site_setting(&db, 1, rule.key).await.expect("read"), Some(false));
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

/// The server's answer to everything `db` has to send: every change taken, except those of the entity
/// types in `refused`.
async fn server_answers(db: &DatabaseConnection, batch: &str, refused: &[&str]) {
    use crate::sync::domain::{ApplySyncBatchInput, SyncAckInput, SyncRejectedItemInput};
    let push = crate::sync::queries::get_sync_push_payload(db, Some(1000))
        .await
        .expect("push");
    let (mut acknowledged_items, mut rejected_items) = (Vec::new(), Vec::new());
    for item in push.outbox_batch {
        if refused.contains(&item.entity_type.as_str()) {
            rejected_items.push(SyncRejectedItemInput {
                idempotency_key: item.idempotency_key,
                entity_sync_id: item.entity_sync_id,
                operation: item.operation,
                rejection_code: "site_rule_right_required".into(),
                rejection_message: "The author does not hold adm.settings.".into(),
            });
        } else {
            acknowledged_items.push(SyncAckInput {
                idempotency_key: item.idempotency_key,
                entity_sync_id: item.entity_sync_id,
                operation: item.operation,
                server_seq: Some(1),
                duplicate: false,
            });
        }
    }
    assert_eq!(
        rejected_items.is_empty(),
        refused.is_empty(),
        "{batch}: something to refuse"
    );
    crate::sync::queries::apply_sync_batch(
        db,
        ApplySyncBatchInput {
            protocol_version: crate::sync::domain::SYNC_PROTOCOL_VERSION_V2.to_string(),
            server_batch_id: batch.to_string(),
            checkpoint_token: format!("cp-{batch}"),
            acknowledged_items,
            rejected_items,
            inbound_items: vec![],
            conflict_items: vec![],
            policy_metadata_json: None,
        },
    )
    .await
    .expect("answer");
}

/// A planning site of a PC that synchronises, with nothing left to send, and its administrator.
async fn synced_site() -> (DatabaseConnection, i64, i32) {
    use crate::sync::test_support::{scalar_i64, started_device_db, RowFactory};
    let db = started_device_db().await;
    let site = RowFactory::for_device(1)
        .create(&db, "org_nodes")
        .await
        .expect("site")
        .rowid;
    owns_work(&db, site).await;
    exec(
        &db,
        "UPDATE org_nodes SET deleted_at = NULL WHERE id = ?",
        vec![site.into()],
    )
    .await;
    server_answers(&db, "b-start", &[]).await;
    let admin = scalar_i64(&db, "SELECT id FROM user_accounts WHERE username = 'admin'", vec![]).await;
    (db, site, i32::try_from(admin).expect("id"))
}

/// `actor` sets the rule at `site`, `hours` ago: the changes of a test are at different moments.
async fn change_at(db: &DatabaseConnection, site: i64, key: &str, value: bool, actor: i32, hours: i64) {
    let expected_row_version = view(db, site, key).await.row_version;
    set_site_setting(
        db,
        &SetSiteSettingInput {
            site_node_id: site,
            key: key.into(),
            value,
            reason: "Un seul responsable sur ce site".into(),
            expected_row_version,
        },
        actor,
        true,
    )
    .await
    .expect("changed here");
    let at = stamp(Utc::now() - Duration::hours(hours));
    exec(
        db,
        "UPDATE site_settings SET updated_at = ? WHERE site_node_id = ? AND setting_key = ?",
        vec![at.clone().into(), site.into(), key.into()],
    )
    .await;
    exec(
        db,
        "UPDATE site_setting_events SET changed_at = ? WHERE id = (SELECT MAX(id) FROM site_setting_events)",
        vec![at.into()],
    )
    .await;
}

async fn view(db: &DatabaseConnection, site: i64, key: &str) -> super::site::SiteSettingView {
    list_site_settings(db, key)
        .await
        .expect("rules")
        .into_iter()
        .find(|s| s.site_node_id == site)
        .expect("site")
}

/// Whether the rule is on: now, for work done an hour ago, and on the Settings page.
async fn on_everywhere(db: &DatabaseConnection, site: i64, key: &str) -> [bool; 3] {
    [
        site_setting(db, site, key).await.expect("read") == Some(true),
        site_setting_was_on(db, site, key, Utc::now() - Duration::hours(1))
            .await
            .expect("read"),
        view(db, site, key).await.value == Some(true),
    ]
}

/// The server refused the rule, its audited change, or only one of the two: it does not count here, before and after
/// it is sent again, until the server takes it.
#[tokio::test]
async fn a_rule_the_server_refused_is_off_until_it_is_accepted() {
    for refused in [
        &["site_settings", "site_setting_events"][..],
        &["site_setting_events"][..],
        &["site_settings"][..],
    ] {
        let (db, site, admin) = synced_site().await;
        let key = SELF_VERIFICATION_SETTING;
        change_at(&db, site, key, true, admin, 5).await;
        assert_eq!(
            on_everywhere(&db, site, key).await,
            [true; 3],
            "in force until the server answers"
        );
        server_answers(&db, "b-refused", refused).await;
        assert_eq!(on_everywhere(&db, site, key).await, [false; 3], "{refused:?}");
        assert_eq!(view(&db, site, key).await.refused_value, Some(true));
        let history = list_site_setting_events(&db, site, key, 10).await.expect("history");
        assert!(history[0].refused && history[0].new_value, "{history:?}");

        // The bell knows that the server refused it.
        let notices = crate::notifications::watchers::candidates(&db, "sync_conflict", Utc::now(), None, true)
            .await
            .expect("notices");
        assert_eq!(notices.len(), refused.len());
        for notice in &notices {
            assert_eq!(notice.params["source_scope"], "outbox");
            assert_eq!(notice.params["conflict_type"], "site_rule_right_required");
        }

        // Sent again ("retry"): still refused while the server has not answered.
        exec(
            &db,
            "UPDATE sync_outbox SET status = 'pending', rejection_code = NULL WHERE status = 'rejected'",
            vec![],
        )
        .await;
        assert_eq!(on_everywhere(&db, site, key).await, [false; 3], "sent again");
        server_answers(&db, "b-accepted", &[]).await;
        assert_eq!(on_everywhere(&db, site, key).await, [true; 3], "accepted");
        assert_eq!(view(&db, site, key).await.refused_value, None);
    }
}

/// "Keep mine" sends the same change again under a new outbox row: it does not switch the rule on.
/// A new change that the server takes does.
#[tokio::test]
async fn keeping_a_refused_rule_does_not_switch_it_on() {
    let (db, site, admin) = synced_site().await;
    let key = SELF_VERIFICATION_SETTING;
    change_at(&db, site, key, true, admin, 5).await;
    server_answers(&db, "b-refused", &["site_settings", "site_setting_events"]).await;
    let conflicts = crate::sync::queries::list_sync_conflicts(&db, Default::default())
        .await
        .expect("conflicts");
    assert_eq!(conflicts.len(), 2, "{conflicts:?}");
    for conflict in &conflicts {
        crate::sync::conflicts::keep_local_version(&db, conflict)
            .await
            .expect("keep mine");
    }
    assert_eq!(on_everywhere(&db, site, key).await, [false; 3], "kept, not accepted");
    server_answers(&db, "b-refused-again", &["site_settings", "site_setting_events"]).await;
    assert_eq!(on_everywhere(&db, site, key).await, [false; 3], "refused again");

    change_at(&db, site, key, true, admin, 3).await;
    let history = list_site_setting_events(&db, site, key, 10).await.expect("history");
    assert_eq!(history[0].old_value, Some(false), "it was not on");
    server_answers(&db, "b-new", &[]).await;
    assert_eq!(on_everywhere(&db, site, key).await, [true; 3], "a new change, taken");
}

/// A refused "off" is the strict side: it counts here, and the page says that the others keep it on.
#[tokio::test]
async fn a_refused_switch_off_stays_off_here() {
    let (db, site, admin) = synced_site().await;
    let key = SELF_VERIFICATION_SETTING;
    change_at(&db, site, key, true, admin, 5).await;
    server_answers(&db, "b-on", &[]).await;
    change_at(&db, site, key, false, admin, 3).await;
    server_answers(&db, "b-off", &["site_settings", "site_setting_events"]).await;
    assert_eq!(on_everywhere(&db, site, key).await, [false; 3]);
    assert_eq!(view(&db, site, key).await.refused_value, Some(false));
}
