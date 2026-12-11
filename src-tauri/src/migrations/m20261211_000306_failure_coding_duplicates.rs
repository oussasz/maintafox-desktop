//! Migration 306 — a work order coded on two PCs before they synced keeps one active failure
//! coding row; the others are marked duplicate ("doublon") and listed for review.
//!
//! Two PCs can each record the failure coding of the same work order before they synchronise: the
//! work order then holds two coding rows. Every reader already uses the same one
//! (`wo::closeout::failure_detail_of_wo_sql`, CMMS Advisor 2026-10-27: the smallest
//! `entity_sync_id`, `id` only breaking a tie), but the other row was counted by the reliability
//! data-quality view and nothing told a person about it.
//!
//! - `work_order_failure_details.is_duplicate` (0/1): `1` on every row of a work order but the one
//!   the rule chooses. Each PC derives it from the same synchronised rows, so every PC marks the
//!   same row and it is never sent (`sync::row_spec` derived column, recomputed on arrival by
//!   `sync::apply_hooks` through `wo::failure_coding_duplicates`).
//! - Existing duplicates are marked by that rule here. Nothing else of the rows is rewritten,
//!   nothing is merged or deleted, no date is invented.
//! - One review item per work order holding duplicates: a data-integrity finding
//!   (`WO_FAILURE_CODING_DUPLICATE`, domain `failure_coding`, on the work order) with the work
//!   order's code and the rows' sync ids, for a reliability engineer (waived with the existing
//!   `integrity.repair` flow). Its identity is the same on every PC (as
//!   `data_integrity::detectors::finding_sync_id` gives it), and every PC raises it itself, so it
//!   is not sent (capture suppressed, as in migration 304); a waiver is sent like any other.
//! - `uq_wo_failure_details_active`: at most one active row per work order, so no save can add a
//!   second one.
//! - `v_ram_data_quality_issues` (migration 304) is recreated so that its "work order without a
//!   failure mode" part reads the active row only. Its other parts are unchanged.

use sea_orm::{ConnectionTrait, DatabaseBackend, Statement, TransactionTrait};
use sea_orm_migration::prelude::*;

pub struct Migration;

impl MigrationName for Migration {
    fn name(&self) -> &str {
        "m20261211_000306_failure_coding_duplicates"
    }
}

/// Every row of a work order but the one the permanent rule chooses (smallest `entity_sync_id`,
/// then `id`; `wo::closeout::failure_detail_of_wo_sql` as of this migration, fixed SQL) is marked
/// duplicate. Run before the unique index exists; marks only, idempotent.
pub(crate) const MARK_SQL: &str = "UPDATE work_order_failure_details SET is_duplicate = 1
     WHERE id <> (SELECT x.id FROM work_order_failure_details x
                   WHERE x.work_order_id = work_order_failure_details.work_order_id
                   ORDER BY x.entity_sync_id, x.id LIMIT 1)";

const INDEX_SQL: &str = "CREATE UNIQUE INDEX IF NOT EXISTS uq_wo_failure_details_active
     ON work_order_failure_details(work_order_id) WHERE is_duplicate = 0";

/// Code of the review item (`wo::failure_coding_duplicates::FINDING_CODE` as of this migration).
const FINDING_CODE: &str = "WO_FAILURE_CODING_DUPLICATE";

/// The view of migration 304, its work orders without a failure mode read from the active coding
/// row only (a duplicate row is not the work order's coding).
pub(crate) const VIEW_SQL: &str = "CREATE VIEW v_ram_data_quality_issues AS
         SELECT DISTINCT wo.equipment_id AS equipment_id,
                'MISSING_FAILURE_MODE' AS issue_code,
                'blocking' AS severity,
                'maintafox://ram/equipment/' || wo.equipment_id || '/failure-mode' AS remediation_url
         FROM work_orders wo
         INNER JOIN work_order_failure_details wfd ON wfd.work_order_id = wo.id AND wfd.is_duplicate = 0
         INNER JOIN reference_values wot ON wot.id = wo.type_id
         WHERE wo.equipment_id IS NOT NULL
           AND wo.closed_at IS NOT NULL
           AND wfd.failure_mode_id IS NULL
           AND COALESCE(TRIM(wot.semantic_tag, ' ' || char(9) || char(10) || char(13)), '')
               IN ('corrective_immediate', 'corrective_deferred')
           AND COALESCE(CASE WHEN EXISTS (SELECT 1 FROM failure_events fe
                                           WHERE fe.source_type = 'work_order' AND fe.source_id = wo.id)
                             THEN 1 ELSE wo.is_failure END, 1) = 1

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
         WHERE s.checkpoint_coverage_ratio < 0.85";

/// One review item per work order holding duplicate coding rows (rows already marked). An item
/// already here (received, or waived) is kept as it is.
async fn raise_findings(txn: &impl ConnectionTrait) -> Result<(), DbErr> {
    let work_orders = txn
        .query_all(Statement::from_string(
            DatabaseBackend::Sqlite,
            "SELECT wo.id, wo.code, wo.entity_sync_id FROM work_orders wo
              WHERE EXISTS (SELECT 1 FROM work_order_failure_details fd
                             WHERE fd.work_order_id = wo.id AND fd.is_duplicate = 1)
              ORDER BY wo.id"
                .to_string(),
        ))
        .await?;
    let now = chrono::Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string();
    for wo in &work_orders {
        let wo_id: i64 = wo.try_get("", "id")?;
        let wo_code: Option<String> = wo.try_get("", "code")?;
        let wo_sync_id: Option<String> = wo.try_get("", "entity_sync_id")?;
        let rows = txn
            .query_all(Statement::from_sql_and_values(
                DatabaseBackend::Sqlite,
                "SELECT entity_sync_id, is_duplicate FROM work_order_failure_details
                  WHERE work_order_id = ? ORDER BY entity_sync_id, id",
                [wo_id.into()],
            ))
            .await?;
        let mut active = None;
        let mut duplicates = Vec::new();
        for row in &rows {
            let sync_id: Option<String> = row.try_get("", "entity_sync_id")?;
            if row.try_get::<i64>("", "is_duplicate")? == 1 {
                duplicates.push(sync_id);
            } else {
                active = sync_id;
            }
        }
        let details = serde_json::json!({
            "wo_code": wo_code,
            "active_sync_id": active,
            "duplicate_sync_ids": duplicates,
            "duplicate_count": duplicates.len(),
        })
        .to_string();
        // `data_integrity::detectors::finding_sync_id` for a finding on one work order, fixed here:
        // the same id on every PC; a work order without a sync identity gets a random one.
        let finding_id = match wo_sync_id {
            Some(sync_id) => crate::sync::identity::seeded_entity_sync_id(
                "data_integrity_findings",
                &format!("{FINDING_CODE}|work_orders|{sync_id}"),
            ),
            None => crate::sync::identity::new_entity_sync_id(),
        };
        txn.execute(Statement::from_sql_and_values(
            DatabaseBackend::Sqlite,
            "INSERT INTO data_integrity_findings (entity_sync_id, row_version, severity, domain, \
             record_class, record_id, finding_code, details_json, detected_at, status) \
             VALUES (?, 1, 'warning', 'failure_coding', 'work_orders', ?, ?, ?, ?, 'open') \
             ON CONFLICT(entity_sync_id) DO NOTHING",
            [
                finding_id.into(),
                wo_id.into(),
                FINDING_CODE.into(),
                details.into(),
                now.clone().into(),
            ],
        ))
        .await?;
    }
    Ok(())
}

#[async_trait::async_trait]
impl MigrationTrait for Migration {
    async fn up(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        let db = manager.get_connection();
        // sea-orm-migration does not open a transaction for SQLite: one here, so a failure leaves
        // nothing behind and the whole runs again at the next start.
        let txn = db.begin().await?;
        let present = txn
            .query_one(Statement::from_string(
                DatabaseBackend::Sqlite,
                "SELECT 1 AS present FROM pragma_table_info('work_order_failure_details') WHERE name = 'is_duplicate'"
                    .to_string(),
            ))
            .await?
            .is_some();
        if !present {
            txn.execute_unprepared(
                "ALTER TABLE work_order_failure_details ADD COLUMN is_duplicate INTEGER NOT NULL DEFAULT 0 \
                 CHECK (is_duplicate IN (0, 1))",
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
        // The marks and the findings are derived on every PC: neither is sent, whatever capture
        // triggers this database already holds.
        txn.execute_unprepared(MARK_SQL).await?;
        raise_findings(&txn).await?;
        if capture {
            crate::sync::capture::end_suppression(&txn)
                .await
                .map_err(|e| DbErr::Custom(e.to_string()))?;
        }
        txn.execute_unprepared(INDEX_SQL).await?;
        txn.execute_unprepared("DROP VIEW IF EXISTS v_ram_data_quality_issues")
            .await?;
        txn.execute_unprepared(VIEW_SQL).await?;
        txn.commit().await?;
        Ok(())
    }

    async fn down(&self, _manager: &SchemaManager) -> Result<(), DbErr> {
        // Additive column and index; the duplicate marks and review items are kept.
        Ok(())
    }
}
