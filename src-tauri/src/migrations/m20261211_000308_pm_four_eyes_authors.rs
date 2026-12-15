//! Migration 308 — who did what on a PM plan and its versions: four-eyes on plan approval and on
//! version publishing (owner four-eyes rule of 2026-10-17, CMMS Advisor 2026-11-06), and the
//! author of every change, re-checked on arrival by sync (`pm::sync_check`).
//!
//! `pm_plans` gains:
//! - `created_by_id`: who created the plan;
//! - `proposed_by_id` / `proposed_at`: who proposed it for approval and when (draft → proposed;
//!   cleared, with the approval, when it goes back to draft);
//! - `approved_by_id` / `approved_at`: who approved it and when (proposed → approved);
//! - `self_approved`: 1 when approved without a shown second person, allowed only where the plan's
//!   site (every site, for a plant-wide plan) opted out of four-eyes; 0 for a four-eyes approval;
//! - `changed_by_id`: the person of the last change of the row (every local writer sets it);
//! - `delete_requested_by_id`: who deleted it (stamped just before the delete, which is sent after).
//!
//! `pm_plan_versions` gains `created_by_id`, `changed_by_id`, `published_by_id` / `published_at`,
//! `self_published` (same meaning, for the publish) and `delete_requested_by_id`.
//!
//! All nullable and NULL on existing rows: nobody is invented for a plan or version written before
//! this version. The user columns sync with the row as user references (`sync::row_spec`) and are
//! author fields of the per-user signing (`sync::signing_rules`).

use sea_orm::{ConnectionTrait, DatabaseBackend, Statement, TransactionTrait};
use sea_orm_migration::prelude::*;

pub struct Migration;

impl MigrationName for Migration {
    fn name(&self) -> &str {
        "m20261211_000308_pm_four_eyes_authors"
    }
}

const PLAN_COLUMNS: &[(&str, &str)] = &[
    ("created_by_id", "INTEGER NULL REFERENCES user_accounts(id)"),
    ("proposed_by_id", "INTEGER NULL REFERENCES user_accounts(id)"),
    ("proposed_at", "TEXT NULL"),
    ("approved_by_id", "INTEGER NULL REFERENCES user_accounts(id)"),
    ("approved_at", "TEXT NULL"),
    ("self_approved", "INTEGER NULL CHECK (self_approved IN (0, 1))"),
    ("changed_by_id", "INTEGER NULL REFERENCES user_accounts(id)"),
    ("delete_requested_by_id", "INTEGER NULL REFERENCES user_accounts(id)"),
];

const VERSION_COLUMNS: &[(&str, &str)] = &[
    ("created_by_id", "INTEGER NULL REFERENCES user_accounts(id)"),
    ("changed_by_id", "INTEGER NULL REFERENCES user_accounts(id)"),
    ("published_by_id", "INTEGER NULL REFERENCES user_accounts(id)"),
    ("published_at", "TEXT NULL"),
    ("self_published", "INTEGER NULL CHECK (self_published IN (0, 1))"),
    ("delete_requested_by_id", "INTEGER NULL REFERENCES user_accounts(id)"),
];

#[async_trait::async_trait]
impl MigrationTrait for Migration {
    async fn up(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        // sea-orm-migration does not open a transaction for SQLite: one here.
        let txn = manager.get_connection().begin().await?;
        for (table, columns) in [("pm_plans", PLAN_COLUMNS), ("pm_plan_versions", VERSION_COLUMNS)] {
            for (column, ddl) in columns {
                let exists = txn
                    .query_one(Statement::from_sql_and_values(
                        DatabaseBackend::Sqlite,
                        "SELECT 1 AS ok FROM pragma_table_info(?) WHERE name = ?",
                        [table.into(), (*column).into()],
                    ))
                    .await?
                    .is_some();
                if !exists {
                    txn.execute_unprepared(&format!("ALTER TABLE {table} ADD COLUMN {column} {ddl}"))
                        .await?;
                }
            }
        }
        txn.commit().await
    }

    async fn down(&self, _manager: &SchemaManager) -> Result<(), DbErr> {
        // The record of who created, proposed, approved and published: kept.
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use sea_orm::{ConnectionTrait, DbBackend, Statement};
    use sea_orm_migration::MigratorTrait;

    use crate::migrations::Migrator;

    const NAME: &str = "m20261211_000308_pm_four_eyes_authors";

    /// Plans and versions recorded before this step are not rewritten: nobody is invented as their
    /// author, proposer, approver or publisher, and nothing else of them changes.
    #[tokio::test]
    async fn existing_plans_and_versions_are_not_rewritten() {
        let db = crate::db::test_db::empty_memory_db().await;
        let pos = Migrator::migrations()
            .iter()
            .position(|m| m.name() == NAME)
            .expect("registered");
        Migrator::up(&db, Some(u32::try_from(pos).expect("position")))
            .await
            .expect("up to 307");
        db.execute(Statement::from_string(
            DbBackend::Sqlite,
            "INSERT INTO pm_plans (entity_sync_id, code, title, asset_scope_type, strategy_type, lifecycle_status, \
             row_version) VALUES ('pm-old', 'PM-OLD', 'Old plan', 'family', 'fixed', 'approved', 4)"
                .to_string(),
        ))
        .await
        .expect("old plan");
        db.execute(Statement::from_string(
            DbBackend::Sqlite,
            "INSERT INTO pm_plan_versions (entity_sync_id, pm_plan_id, version_no, status, effective_from, \
             trigger_definition_json) SELECT 'pmv-old', id, 1, 'published', '2026-01-01T00:00:00Z', '{}' \
             FROM pm_plans WHERE entity_sync_id = 'pm-old'"
                .to_string(),
        ))
        .await
        .expect("old version");
        let snapshot = |sql: &'static str| {
            let db = db.clone();
            async move {
                db.query_all(Statement::from_string(DbBackend::Sqlite, sql.to_string()))
                    .await
                    .expect("query")
                    .iter()
                    .map(|r| r.try_get_by_index::<String>(0).expect("text"))
                    .collect::<Vec<_>>()
            }
        };
        let plans = "SELECT entity_sync_id || '|' || lifecycle_status || '|' || row_version FROM pm_plans ORDER BY id";
        let versions = "SELECT entity_sync_id || '|' || status || '|' || row_version FROM pm_plan_versions ORDER BY id";
        let before = (snapshot(plans).await, snapshot(versions).await);
        Migrator::up(&db, None).await.expect("308");
        assert_eq!((snapshot(plans).await, snapshot(versions).await), before);
        let recorded = snapshot(
            "SELECT code FROM pm_plans WHERE created_by_id IS NOT NULL OR proposed_by_id IS NOT NULL \
             OR proposed_at IS NOT NULL OR approved_by_id IS NOT NULL OR approved_at IS NOT NULL \
             OR self_approved IS NOT NULL OR changed_by_id IS NOT NULL OR delete_requested_by_id IS NOT NULL \
             UNION ALL SELECT entity_sync_id FROM pm_plan_versions WHERE created_by_id IS NOT NULL \
             OR changed_by_id IS NOT NULL OR published_by_id IS NOT NULL OR published_at IS NOT NULL \
             OR self_published IS NOT NULL OR delete_requested_by_id IS NOT NULL",
        )
        .await;
        assert!(recorded.is_empty(), "nobody invented: {recorded:?}");
    }
}
