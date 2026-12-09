//! Migration 303 — "vraie panne": a corrective work order says whether the equipment really failed
//! (F4, EN 13306 §3.1 failure, ISO 14224 §9.2).
//!
//! MTBF, MTTR, availability and the Weibull studies read the failure records (`failure_events`).
//! Until now every closed corrective work order raised one, so a corrective job on an equipment that
//! had not failed (a loose cover, an adjustment found during a round) counted as a failure.
//!
//! - `work_orders.is_failure` (synced, NULL): `1` the equipment failed, `0` it did not. NULL means
//!   not decided yet (an open work order, or a row from a PC without the column). The value a reader
//!   uses is [`crate::wo::types::effective_is_failure`]: only a corrective nature can be a failure,
//!   and an undecided corrective work order is one (the behaviour before this migration).
//! - Back-fill of the CLOSED work orders only: `1` when the type's nature is corrective, else `0`,
//!   the value the close now stores. It writes exactly what every reader already assumed, so no
//!   figure moves and no failure record is touched. Every PC computes the same values from the same
//!   synchronised work orders, so the back-fill is not sent (capture suppressed, as in migration
//!   301).
//! - `v_ram_data_quality_issues` (migration 237) is recreated so that its "work order without a
//!   failure mode" part lists real failures only: a corrective work order declared "pas une vraie
//!   panne" needs no failure coding (`wo::closeout::close_preflight`). Its other three parts are
//!   unchanged. A view holds no data and is not synchronised.

use sea_orm::{ConnectionTrait, DatabaseBackend, Statement, TransactionTrait};
use sea_orm_migration::prelude::*;

use crate::wo::types::effective_failure_sql;

pub struct Migration;

impl MigrationName for Migration {
    fn name(&self) -> &str {
        "m20261209_000303_work_order_real_failure"
    }
}

/// The view of migration 237, its work orders without a failure mode limited to real failures.
fn view_sql() -> String {
    let failure = effective_failure_sql("wo.is_failure", "wot.semantic_tag");
    format!(
        "CREATE VIEW v_ram_data_quality_issues AS
         SELECT DISTINCT wo.equipment_id AS equipment_id,
                'MISSING_FAILURE_MODE' AS issue_code,
                'blocking' AS severity,
                'maintafox://ram/equipment/' || wo.equipment_id || '/failure-mode' AS remediation_url
         FROM work_orders wo
         INNER JOIN work_order_failure_details wfd ON wfd.work_order_id = wo.id
         INNER JOIN reference_values wot ON wot.id = wo.type_id
         WHERE wo.equipment_id IS NOT NULL
           AND wo.closed_at IS NOT NULL
           AND wfd.failure_mode_id IS NULL
           AND {failure}

         UNION ALL

         SELECT e.id AS equipment_id,
                'MISSING_EXPOSURE' AS issue_code,
                'blocking' AS severity,
                'maintafox://ram/equipment/' || e.id || '/exposure' AS remediation_url
         FROM equipment e
         WHERE NOT EXISTS (
           SELECT 1 FROM runtime_exposure_logs rel
           WHERE rel.equipment_id = e.id
             AND rel.recorded_at >= datetime('now', '-90 days')
         )

         UNION ALL

         SELECT DISTINCT k.equipment_id AS equipment_id,
                'LOW_SAMPLE' AS issue_code,
                'warning' AS severity,
                'maintafox://ram/equipment/' || k.equipment_id || '/kpi' AS remediation_url
         FROM reliability_kpi_snapshots k
         WHERE k.equipment_id IS NOT NULL
           AND (k.data_quality_score < 0.85 OR k.event_count < 5)

         UNION ALL

         SELECT DISTINCT s.equipment_id AS equipment_id,
                'MISSING_INSPECTION_COVERAGE' AS issue_code,
                'warning' AS severity,
                'maintafox://ram/equipment/' || s.equipment_id || '/inspection' AS remediation_url
         FROM inspection_reliability_signals s
         WHERE s.checkpoint_coverage_ratio < 0.85"
    )
}

#[async_trait::async_trait]
impl MigrationTrait for Migration {
    async fn up(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        let db = manager.get_connection();
        // sea-orm-migration does not open a transaction for SQLite: one here, column, back-fill and
        // view together, so a failure leaves nothing behind and the whole runs again at next start.
        let txn = db.begin().await?;
        let present = txn
            .query_one(Statement::from_string(
                DatabaseBackend::Sqlite,
                "SELECT 1 AS present FROM pragma_table_info('work_orders') WHERE name = 'is_failure'".to_string(),
            ))
            .await?
            .is_some();
        if !present {
            txn.execute_unprepared(
                "ALTER TABLE work_orders ADD COLUMN is_failure INTEGER NULL CHECK (is_failure IN (0, 1))",
            )
            .await?;
        }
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
        // Undecided closed work orders only: idempotent, never overwrites a decision.
        crate::wo::types::backfill_closed_failure_flags(&txn)
            .await
            .map_err(|e| DbErr::Custom(e.to_string()))?;
        if capture {
            crate::sync::capture::end_suppression(&txn)
                .await
                .map_err(|e| DbErr::Custom(e.to_string()))?;
        }
        txn.execute_unprepared("DROP VIEW IF EXISTS v_ram_data_quality_issues")
            .await?;
        txn.execute_unprepared(&view_sql()).await?;
        txn.commit().await?;
        Ok(())
    }

    async fn down(&self, _manager: &SchemaManager) -> Result<(), DbErr> {
        // Additive column: decisions may already be recorded on open work orders; kept. The view
        // only leaves out work orders that need no failure coding.
        Ok(())
    }
}
