//! Migration 301 — failure records restored at the return to service, not at the close (RAMS G5).
//!
//! EN 13306 time to restoration stops when the item is back in service. A failure record raised
//! from a work order took `restored_at` from the work-order close (`closed_at`) when no dépannage
//! restore was recorded, so its MTTR held the administrative time up to the close.
//!
//! - `failure_events.restored_at_source` (synced, NULL): where `restored_at` comes from —
//!   `verification` (the verification passed with the return to service confirmed),
//!   `downtime_segment` (end of the last closed downtime segment of the work order), `work_end`
//!   (work-order `actual_end`), `close` (the close, last resort, counted apart by the fleet
//!   figures), `recorded` (typed by a person). NULL on records not raised from a work order and on
//!   work-order records whose time was typed before this migration.
//! - Re-derivation of the work-order records (`reliability::queries::rederive_wo_restore_times`):
//!   a record carrying the close as `restored_at` (the value the ingestion wrote), or the time
//!   `queries::restore_time` works out now (a dépannage restore at its verification), gets that
//!   return to service with its source; any other time was typed by a person and is left alone. Nothing is lost: the previous value is the work order's `closed_at`,
//!   still stored. Every PC runs this itself on the same synchronised work orders, so the change
//!   is not sent (capture suppressed, as in migration 268), and works the time out again, also
//!   unsent, wherever a work order's restore inputs change (close, reopen, completion,
//!   verification, a downtime segment closed, segment repair, arrival by sync in
//!   `sync::apply_hooks::after_upsert`), so PCs agree.

use sea_orm::{ConnectionTrait, DatabaseBackend, Statement, TransactionTrait};
use sea_orm_migration::prelude::*;

pub struct Migration;

impl MigrationName for Migration {
    fn name(&self) -> &str {
        "m20261205_000301_failure_restore_source"
    }
}

#[async_trait::async_trait]
impl MigrationTrait for Migration {
    async fn up(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        let db = manager.get_connection();
        let present = db
            .query_one(Statement::from_string(
                DatabaseBackend::Sqlite,
                "SELECT 1 AS present FROM pragma_table_info('failure_events') WHERE name = 'restored_at_source'"
                    .to_string(),
            ))
            .await?
            .is_some();
        if present {
            return Ok(());
        }
        // sea-orm-migration does not open a transaction for SQLite: one here, column included, so a
        // failed re-derivation leaves no column behind and runs again at the next start.
        let txn = db.begin().await?;
        txn.execute_unprepared("ALTER TABLE failure_events ADD COLUMN restored_at_source TEXT NULL")
            .await?;
        // Always present (migration 162); the re-derivation reads it too.
        let capture = txn
            .query_one(Statement::from_string(
                DatabaseBackend::Sqlite,
                "SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'sync_capture_suppression'"
                    .to_string(),
            ))
            .await?
            .is_some();
        if capture {
            crate::sync::capture::begin_suppression(&txn)
                .await
                .map_err(|e| DbErr::Custom(e.to_string()))?;
        }
        crate::reliability::queries::rederive_wo_restore_times(&txn)
            .await
            .map_err(|e| DbErr::Custom(e.to_string()))?;
        if capture {
            crate::sync::capture::end_suppression(&txn)
                .await
                .map_err(|e| DbErr::Custom(e.to_string()))?;
        }
        txn.commit().await?;
        Ok(())
    }

    async fn down(&self, _manager: &SchemaManager) -> Result<(), DbErr> {
        // Additive column; the re-derived times are recomputable from the work orders.
        Ok(())
    }
}
