//! Index of the plan dates by the work order made from them.
//!
//! The due day of an order made from a plan date is read from `pm_occurrences` by
//! `linked_work_order_id` (`wo::backlog::wo_due_day_sql`), once per order in the "late" counts,
//! lists and notification watcher: without the index each read goes through every plan date.
//! An index only: no table, column or row is changed.

use sea_orm::ConnectionTrait;
use sea_orm_migration::prelude::*;

pub struct Migration;

impl MigrationName for Migration {
    fn name(&self) -> &str {
        "m20261225_000313_pm_occurrence_order_index"
    }
}

#[async_trait::async_trait]
impl MigrationTrait for Migration {
    async fn up(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        manager
            .get_connection()
            .execute_unprepared(
                "CREATE INDEX IF NOT EXISTS idx_pm_occurrences_work_order ON pm_occurrences(linked_work_order_id)",
            )
            .await?;
        Ok(())
    }

    async fn down(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        manager
            .get_connection()
            .execute_unprepared("DROP INDEX IF EXISTS idx_pm_occurrences_work_order")
            .await?;
        Ok(())
    }
}
