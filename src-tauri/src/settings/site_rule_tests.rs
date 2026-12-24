//! The value of a site rule at a past moment, and the helpers that set rules in the tests of the
//! modules they relax.

use chrono::{DateTime, Duration, Utc};
use sea_orm::{ConnectionTrait, DatabaseConnection, DbBackend, Statement};

use super::site::{site_setting, site_setting_was_on, SITE_SETTINGS};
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
