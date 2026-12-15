//! Duplicate failure coding of a work order (migration 307).
//!
//! On one PC a work order has at most one failure coding row: every save edits the row the readers
//! use (`wo::closeout::failure_detail_of_wo_sql`) or adds the first one, and the unique index
//! `uq_wo_failure_details_active` refuses a second active row. Two PCs can still each record the
//! coding of the same work order before they synchronise; the work order then holds both rows.
//!
//! The active row is the one the permanent rule chooses (CMMS Advisor 2026-10-27): the smallest
//! `entity_sync_id`, then `id` ([`rule_row_of_wo_sql`]). Every other row of the work order is
//! marked `is_duplicate = 1` ("doublon"). Every PC holding the same rows marks the same one,
//! whatever order they arrived in: on the usual arrival (the PC's own row first, the other PC's
//! row received later with a larger sync id) the received row is the duplicate. The mark is
//! derived on each PC and never sent (`sync::row_spec`: a received row is written as a duplicate,
//! then [`mark_duplicates_of_wo`] runs in the same transaction, `sync::apply_hooks`).
//!
//! Duplicates are kept as they are: never merged, rewritten or deleted. One review item per work
//! order holding duplicates is raised for a reliability engineer ([`raise_finding`]): a
//! data-integrity finding `WO_FAILURE_CODING_DUPLICATE` on the work order, with its code and the
//! rows' sync ids, the same identity on every PC (`data_integrity::detectors::finding_sync_id`).
//! It is raised by migration 307, on the arrival of a duplicate and by the detector run, each with
//! capture suppressed (every PC raises it itself); a person's waiver is sent like any other.

use chrono::Utc;
use sea_orm::{ConnectionTrait, DbBackend, Statement};
use serde_json::json;

use crate::errors::{AppError, AppResult};

/// Code of the review item raised for a work order holding duplicate coding rows.
pub(crate) const FINDING_CODE: &str = "WO_FAILURE_CODING_DUPLICATE";

/// Data-integrity domain of the review item (cleared and raised again by the detector run).
const FINDING_DOMAIN: &str = "failure_coding";

/// The coding row of work order `wo` (an SQL expression) that the permanent rule makes active,
/// read over all its rows, marked or not.
pub(crate) fn rule_row_of_wo_sql(wo: &str) -> String {
    format!(
        "(SELECT x.id FROM work_order_failure_details x WHERE x.work_order_id = {wo} \
         ORDER BY x.entity_sync_id, x.id LIMIT 1)"
    )
}

fn decode_err(column: &str, e: sea_orm::DbErr) -> AppError {
    AppError::Internal(anyhow::anyhow!("failure coding duplicates: column '{column}': {e}"))
}

/// Marks every coding row of work order `wo_id` duplicate but the rule's row; returns how many
/// rows the work order holds. All rows first, then the active one, so the unique index on active
/// rows is never broken in between. Only the mark is written.
pub(crate) async fn mark_duplicates_of_wo(conn: &impl ConnectionTrait, wo_id: i64) -> AppResult<i64> {
    conn.execute(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        "UPDATE work_order_failure_details SET is_duplicate = 1 WHERE work_order_id = ? AND is_duplicate = 0",
        [wo_id.into()],
    ))
    .await?;
    conn.execute(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        format!(
            "UPDATE work_order_failure_details SET is_duplicate = 0 WHERE id = {}",
            rule_row_of_wo_sql("?")
        ),
        [wo_id.into()],
    ))
    .await?;
    let rows = conn
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT COUNT(*) AS n FROM work_order_failure_details WHERE work_order_id = ?",
            [wo_id.into()],
        ))
        .await?
        .map(|r| r.try_get::<i64>("", "n"))
        .transpose()
        .map_err(|e| decode_err("n", e))?
        .unwrap_or(0);
    Ok(rows)
}

/// A coding row received from another PC (`detail_id`, just written): its work order's rows are
/// marked again and, when it holds more than one, its review item is raised. Runs inside the
/// apply, capture suppressed.
pub(crate) async fn after_received_coding(conn: &impl ConnectionTrait, detail_id: i64) -> AppResult<()> {
    let wo_id: Option<i64> = conn
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT work_order_id FROM work_order_failure_details WHERE id = ?",
            [detail_id.into()],
        ))
        .await?
        .map(|r| r.try_get("", "work_order_id"))
        .transpose()
        .map_err(|e| decode_err("work_order_id", e))?;
    let Some(wo_id) = wo_id else {
        return Ok(());
    };
    if mark_duplicates_of_wo(conn, wo_id).await? > 1 {
        raise_finding(conn, wo_id).await?;
    }
    Ok(())
}

/// After a received delete of a coding row: a work order left with rows but no active one (the
/// active row was the one deleted) gets the rule's row active again. Runs inside the apply.
pub(crate) async fn activate_rule_rows_left_inactive(conn: &impl ConnectionTrait) -> AppResult<()> {
    conn.execute(Statement::from_string(
        DbBackend::Sqlite,
        format!(
            "UPDATE work_order_failure_details SET is_duplicate = 0 \
             WHERE id = {} \
               AND NOT EXISTS (SELECT 1 FROM work_order_failure_details a \
                                WHERE a.work_order_id = work_order_failure_details.work_order_id \
                                  AND a.is_duplicate = 0)",
            rule_row_of_wo_sql("work_order_failure_details.work_order_id")
        ),
    ))
    .await?;
    Ok(())
}

/// Raises (or brings up to date, while open) the review item of work order `wo_id`, which holds
/// duplicate coding rows: its code, the active row's and the duplicates' sync ids. An item already
/// waived or repaired is kept as it is. The caller suppresses capture.
pub(crate) async fn raise_finding(conn: &impl ConnectionTrait, wo_id: i64) -> AppResult<()> {
    let wo_code: Option<String> = conn
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT code FROM work_orders WHERE id = ?",
            [wo_id.into()],
        ))
        .await?
        .map(|r| r.try_get("", "code"))
        .transpose()
        .map_err(|e| decode_err("code", e))?
        .flatten();
    let rows = conn
        .query_all(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT entity_sync_id, is_duplicate FROM work_order_failure_details \
             WHERE work_order_id = ? ORDER BY entity_sync_id, id",
            [wo_id.into()],
        ))
        .await?;
    let mut active = None;
    let mut duplicates = Vec::new();
    for row in &rows {
        let sync_id: Option<String> = row
            .try_get("", "entity_sync_id")
            .map_err(|e| decode_err("entity_sync_id", e))?;
        if row
            .try_get::<i64>("", "is_duplicate")
            .map_err(|e| decode_err("is_duplicate", e))?
            == 1
        {
            duplicates.push(sync_id);
        } else {
            active = sync_id;
        }
    }
    if duplicates.is_empty() {
        return Ok(());
    }
    let details = json!({
        "wo_code": wo_code,
        "active_sync_id": active,
        "duplicate_sync_ids": duplicates,
        "duplicate_count": duplicates.len(),
    })
    .to_string();
    let finding_id =
        crate::data_integrity::detectors::finding_sync_id(conn, FINDING_CODE, "work_orders", wo_id, None).await?;
    let now = Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string();
    conn.execute(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        "INSERT INTO data_integrity_findings (entity_sync_id, row_version, severity, domain, \
         record_class, record_id, finding_code, details_json, detected_at, status) \
         VALUES (?, 1, 'warning', ?, 'work_orders', ?, ?, ?, ?, 'open') \
         ON CONFLICT(entity_sync_id) DO UPDATE SET details_json = excluded.details_json \
         WHERE data_integrity_findings.status = 'open' \
           AND data_integrity_findings.details_json IS NOT excluded.details_json",
        [
            finding_id.into(),
            FINDING_DOMAIN.into(),
            wo_id.into(),
            FINDING_CODE.into(),
            details.into(),
            now.into(),
        ],
    ))
    .await?;
    Ok(())
}

/// The detector run: the review item of every work order holding duplicate coding rows; returns
/// how many. The caller suppresses capture.
pub(crate) async fn raise_all_findings(conn: &impl ConnectionTrait) -> AppResult<i64> {
    let work_orders = conn
        .query_all(Statement::from_string(
            DbBackend::Sqlite,
            "SELECT DISTINCT work_order_id FROM work_order_failure_details WHERE is_duplicate = 1 \
             ORDER BY work_order_id"
                .to_string(),
        ))
        .await?;
    let mut n = 0;
    for row in &work_orders {
        let wo_id: i64 = row
            .try_get("", "work_order_id")
            .map_err(|e| decode_err("work_order_id", e))?;
        raise_finding(conn, wo_id).await?;
        n += 1;
    }
    Ok(n)
}
