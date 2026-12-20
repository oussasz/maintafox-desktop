//! Migration 309 — who made the last change of a work order's lines and close-out details, so a
//! line received by synchronisation is re-checked against its author (L5-08c, remaining lines;
//! `wo::lines_sync_check`).
//!
//! `changed_by_id` (the person of the row's last change; every local writer sets it) on:
//! - `work_order_parts` (part lines: planned, added, used, not used, cancelled, issued);
//! - `work_order_tools` (tools planned and used);
//! - `work_order_downtime_segments` (downtime opened and ended by a person);
//! - `work_order_interveners` (labour entries);
//! - `work_order_failure_details` (failure coding, at the close-out or after the close).
//!
//! The root cause and the corrective action are columns of the work order itself
//! (`root_cause_summary`, `corrective_action_summary`): `work_orders.rca_changed_by_id` names the
//! person of their last change (`wo::closeout::update_wo_rca`).
//!
//! All nullable and NULL on existing rows: nobody is invented for a line written before this
//! version. The columns sync with the row as user references (`sync::row_spec`) and are author
//! fields of the per-user signing (`sync::signing_rules`).

use sea_orm::{ConnectionTrait, DatabaseBackend, Statement, TransactionTrait};
use sea_orm_migration::prelude::*;

pub struct Migration;

impl MigrationName for Migration {
    fn name(&self) -> &str {
        "m20261211_000309_wo_line_authors"
    }
}

const USER_REF: &str = "INTEGER NULL REFERENCES user_accounts(id)";

/// (table, column) added, each a reference to `user_accounts`.
const AUTHOR_COLUMNS: &[(&str, &str)] = &[
    ("work_order_parts", "changed_by_id"),
    ("work_order_tools", "changed_by_id"),
    ("work_order_downtime_segments", "changed_by_id"),
    ("work_order_interveners", "changed_by_id"),
    ("work_order_failure_details", "changed_by_id"),
    ("work_orders", "rca_changed_by_id"),
];

#[async_trait::async_trait]
impl MigrationTrait for Migration {
    async fn up(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        // sea-orm-migration does not open a transaction for SQLite: one here.
        let txn = manager.get_connection().begin().await?;
        for (table, column) in AUTHOR_COLUMNS {
            let exists = txn
                .query_one(Statement::from_sql_and_values(
                    DatabaseBackend::Sqlite,
                    "SELECT 1 AS ok FROM pragma_table_info(?) WHERE name = ?",
                    [(*table).into(), (*column).into()],
                ))
                .await?
                .is_some();
            if !exists {
                txn.execute_unprepared(&format!("ALTER TABLE {table} ADD COLUMN {column} {USER_REF}"))
                    .await?;
            }
        }
        txn.commit().await
    }

    async fn down(&self, _manager: &SchemaManager) -> Result<(), DbErr> {
        // The record of who changed the lines: kept.
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use sea_orm::{ConnectionTrait, DbBackend, Statement};
    use sea_orm_migration::MigratorTrait;

    use super::AUTHOR_COLUMNS;
    use crate::migrations::Migrator;

    const NAME: &str = "m20261211_000309_wo_line_authors";

    /// The author columns exist afterwards and name nobody on the rows held before (the step only
    /// adds nullable columns, it writes no row).
    #[tokio::test]
    async fn existing_lines_get_no_invented_author() {
        let db = crate::db::test_db::empty_memory_db().await;
        let pos = Migrator::migrations()
            .iter()
            .position(|m| m.name() == NAME)
            .expect("registered");
        Migrator::up(&db, Some(u32::try_from(pos).expect("position")))
            .await
            .expect("up to the step before");
        Migrator::up(&db, None).await.expect("309");
        for (table, column) in AUTHOR_COLUMNS {
            let present = db
                .query_one(Statement::from_sql_and_values(
                    DbBackend::Sqlite,
                    "SELECT 1 AS ok FROM pragma_table_info(?) WHERE name = ?",
                    [(*table).into(), (*column).into()],
                ))
                .await
                .expect("pragma")
                .is_some();
            assert!(present, "{table}.{column} added");
            let named = db
                .query_one(Statement::from_string(
                    DbBackend::Sqlite,
                    format!("SELECT COUNT(*) AS n FROM {table} WHERE {column} IS NOT NULL"),
                ))
                .await
                .expect("count")
                .map(|r| r.try_get::<i64>("", "n").expect("n"))
                .unwrap_or(0);
            assert_eq!(named, 0, "nobody invented on {table}");
        }
    }
}
