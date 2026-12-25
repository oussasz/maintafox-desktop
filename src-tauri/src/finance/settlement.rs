//! Settlement of a closed work order (OT) into the budget — SAP PM "order settlement".
//!
//! Called from `wo::closeout::close_wo`, `reopen_wo` and `wo::queries::cancel_work_order`, inside
//! their transaction:
//! - close: the OT's cost breakdown (`wo_costing`) is written back on `work_orders` (labour, parts,
//!   services + other, total) so every reader (asset cost, SMRP cost/RAV, RAMS) sees the same
//!   figures, then posted once to `budget_actuals` against the OT's cost centre, the approved
//!   budget version of the year and the first open month from the close date. One `posted` row per
//!   bucket (labour regular / overtime, parts, services, other), `source_type = 'wo_settlement'`.
//! - When the cost centre, an approved budget version, an open month or the tenant currency is
//!   missing, nothing is booked: the settlement is recorded `pending` with its reason, shown on
//!   the OT and in the Finance worklist, and Finance settles it once the cause is fixed.
//! - Idempotent and sync-safe: while an OT has a `posted` or `pending` settlement, closing again
//!   does nothing; the settlement and every actual carry a deterministic sync identity (the OT sync id
//!   and close cycle; the actual source id), inserted `OR IGNORE`, so two devices settling the same OT
//!   produce the same rows and the budget counts them once.
//! - cancel: an OT cancelled after consuming labour, parts or services is settled like a closed one.
//! - late costs: when a settled OT's cost changes (receipt, issue, return or labour recorded after
//!   the close, or synced after it), the difference with what is booked is posted (`wo_late_cost`)
//!   in the name of the person who changed it (the inventory and work-order hooks of their command)
//!   or of the Finance user who runs the catch-up ([`post_all_late_costs`]). A sync pass books
//!   nothing by itself: a posted actual names who posted it (the sync server refuses it unsigned),
//!   and a first synchronisation brings an OT's settlement and its documents in different passes.
//!   While the settlement is pending there is nothing to correct in the budget: the same hooks and
//!   catch-up bring the figures stored on the OT and on the pending settlement up to date.
//! - reopen: the posted actuals (settlement and late costs) are reversed (negated rows, status
//!   `reversed`) and the settlement becomes `reversed`; the next close settles the new cycle.

use std::collections::HashMap;

use chrono::Datelike;
use sea_orm::{ConnectionTrait, DbBackend, QueryResult, Statement};
use serde::{Deserialize, Serialize};

use crate::errors::{AppError, AppResult};
use crate::finance::wo_costing::{
    compute_wo_cost_breakdown, decode, resolve_wo_cost_center, round_money, WoCostBreakdown, BUCKET_LABOR,
    BUCKET_OTHER, BUCKET_PARTS, BUCKET_SERVICES,
};
use crate::finance::{fiscal, periods};

pub const SETTLEMENT_SOURCE_TYPE: &str = "wo_settlement";

pub const PENDING_NO_CURRENCY: &str = "no_currency";
pub const PENDING_NO_COST_CENTER: &str = "no_cost_center";
pub const PENDING_NO_BUDGET_VERSION: &str = "no_budget_version";
pub const PENDING_CURRENCY_MISMATCH: &str = "currency_mismatch";
pub const PENDING_PERIOD_CLOSED: &str = "period_closed";
pub const PENDING_NO_FISCAL_CALENDAR: &str = "no_fiscal_calendar";
pub const PENDING_UNPRICED_LABOR: &str = "unpriced_labor";
/// Cost documents reaching an OT after its settlement (late receipts, issues, returns).
pub const SETTLEMENT_LATE_SOURCE_TYPE: &str = "wo_late_cost";

/// Work-order cost settled into the budget with a posting instant in `[from, to)` (RFC 3339): the
/// budget actuals of the OT settlement flow — settlements and late costs, reversals netted — in the
/// tenant base currency, as the Finance cockpit counts them. `org` limits it to the work orders of
/// one site (`work_orders.entity_id`). Pending settlements are not cost yet ([`pending_settlements_closed_between`]).
pub async fn settled_wo_cost_between<C: ConnectionTrait>(
    db: &C,
    from: &str,
    to: &str,
    org: Option<i64>,
) -> AppResult<f64> {
    let row = db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT COALESCE(SUM(ba.amount_base), 0.0) AS total
               FROM budget_actuals ba
               LEFT JOIN work_orders wo ON wo.id = ba.work_order_id
              WHERE ba.source_type IN (?, ?)
                AND ba.posting_status IN ('posted', 'reversed')
                AND datetime(COALESCE(ba.event_at, ba.posted_at)) >= datetime(?)
                AND datetime(COALESCE(ba.event_at, ba.posted_at)) < datetime(?)
                AND (? IS NULL OR wo.entity_id = ?)",
            [
                SETTLEMENT_SOURCE_TYPE.into(),
                SETTLEMENT_LATE_SOURCE_TYPE.into(),
                from.into(),
                to.into(),
                org.into(),
                org.into(),
            ],
        ))
        .await?
        .ok_or_else(|| AppError::Internal(anyhow::anyhow!("settled cost total returned no row")))?;
    let total: f64 = decode(&row, "total")?;
    Ok(round_money(total))
}

/// Work orders closed (or cancelled) in `[from, to)` whose settlement is still pending: their cost
/// is not in [`settled_wo_cost_between`] until Finance settles them.
pub async fn pending_settlements_closed_between<C: ConnectionTrait>(
    db: &C,
    from: &str,
    to: &str,
    org: Option<i64>,
) -> AppResult<i64> {
    let row = db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT COUNT(*) AS n
               FROM wo_cost_settlements s
               JOIN work_orders wo ON wo.id = s.work_order_id
              WHERE s.status = 'pending'
                AND datetime(s.closed_at) >= datetime(?) AND datetime(s.closed_at) < datetime(?)
                AND (? IS NULL OR wo.entity_id = ?)",
            [from.into(), to.into(), org.into(), org.into()],
        ))
        .await?
        .ok_or_else(|| AppError::Internal(anyhow::anyhow!("pending settlement count returned no row")))?;
    decode(&row, "n")
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WoCostSettlement {
    pub id: i64,
    pub entity_sync_id: String,
    pub work_order_id: i64,
    pub work_order_code: String,
    pub work_order_title: Option<String>,
    pub equipment_id: Option<i64>,
    pub equipment_code: Option<String>,
    pub settlement_cycle: i64,
    /// `posted` | `pending` | `reversed`
    pub status: String,
    pub pending_reason: Option<String>,
    pub cost_center_id: Option<i64>,
    pub cost_center_code: Option<String>,
    pub cost_center_name: Option<String>,
    pub budget_version_id: Option<i64>,
    pub budget_version_title: Option<String>,
    pub fiscal_year: Option<i64>,
    pub period_month: Option<i64>,
    pub currency_code: String,
    pub labor_amount: f64,
    pub labor_overtime_amount: f64,
    pub parts_amount: f64,
    pub services_amount: f64,
    pub other_amount: f64,
    pub total_amount: f64,
    pub overtime_captured: bool,
    pub unpriced_labor_hours: f64,
    pub unvalued_parts_qty: f64,
    pub closed_at: Option<String>,
    pub posted_at: Option<String>,
    pub reversed_at: Option<String>,
    pub reversal_reason: Option<String>,
    pub row_version: i64,
    /// More than one posted / pending settlement exists for the OT (for instance two devices closed
    /// it offline in different close cycles): flagged in the worklist for Finance to review.
    pub duplicate_active: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct WoSettlementFilter {
    /// `posted` | `pending` | `reversed`; None = all.
    pub status: Option<String>,
    pub work_order_id: Option<i64>,
    pub cost_center_id: Option<i64>,
    pub fiscal_year: Option<i64>,
    pub limit: Option<i64>,
}

const SETTLEMENT_SELECT: &str = "SELECT s.id, s.entity_sync_id, s.work_order_id, wo.code AS work_order_code,
        wo.title AS work_order_title, wo.equipment_id, e.asset_id_code AS equipment_code,
        s.settlement_cycle, s.status, s.pending_reason, s.cost_center_id, cc.code AS cost_center_code,
        cc.name AS cost_center_name, s.budget_version_id, bv.title AS budget_version_title,
        s.fiscal_year, s.period_month, s.currency_code, s.labor_amount, s.labor_overtime_amount,
        s.parts_amount, s.services_amount, s.other_amount, s.total_amount, s.overtime_captured,
        s.unpriced_labor_hours, s.unvalued_parts_qty, s.closed_at, s.posted_at, s.reversed_at,
        s.reversal_reason, s.row_version,
        (SELECT COUNT(*) FROM wo_cost_settlements s2
          WHERE s2.work_order_id = s.work_order_id AND s2.status IN ('posted', 'pending')) AS active_count
     FROM wo_cost_settlements s
     JOIN work_orders wo ON wo.id = s.work_order_id
     LEFT JOIN equipment e ON e.id = wo.equipment_id
     LEFT JOIN cost_centers cc ON cc.id = s.cost_center_id
     LEFT JOIN budget_versions bv ON bv.id = s.budget_version_id";

fn map_settlement(r: &QueryResult) -> AppResult<WoCostSettlement> {
    Ok(WoCostSettlement {
        id: decode(r, "id")?,
        entity_sync_id: decode(r, "entity_sync_id")?,
        work_order_id: decode(r, "work_order_id")?,
        work_order_code: decode(r, "work_order_code")?,
        work_order_title: decode(r, "work_order_title")?,
        equipment_id: decode(r, "equipment_id")?,
        equipment_code: decode(r, "equipment_code")?,
        settlement_cycle: decode(r, "settlement_cycle")?,
        status: decode(r, "status")?,
        pending_reason: decode(r, "pending_reason")?,
        cost_center_id: decode(r, "cost_center_id")?,
        cost_center_code: decode(r, "cost_center_code")?,
        cost_center_name: decode(r, "cost_center_name")?,
        budget_version_id: decode(r, "budget_version_id")?,
        budget_version_title: decode(r, "budget_version_title")?,
        fiscal_year: decode(r, "fiscal_year")?,
        period_month: decode(r, "period_month")?,
        currency_code: decode(r, "currency_code")?,
        labor_amount: decode(r, "labor_amount")?,
        labor_overtime_amount: decode(r, "labor_overtime_amount")?,
        parts_amount: decode(r, "parts_amount")?,
        services_amount: decode(r, "services_amount")?,
        other_amount: decode(r, "other_amount")?,
        total_amount: decode(r, "total_amount")?,
        overtime_captured: decode::<i64>(r, "overtime_captured")? != 0,
        unpriced_labor_hours: decode(r, "unpriced_labor_hours")?,
        unvalued_parts_qty: decode(r, "unvalued_parts_qty")?,
        closed_at: decode(r, "closed_at")?,
        posted_at: decode(r, "posted_at")?,
        reversed_at: decode(r, "reversed_at")?,
        reversal_reason: decode(r, "reversal_reason")?,
        row_version: decode(r, "row_version")?,
        duplicate_active: decode::<i64>(r, "active_count")? > 1,
    })
}

pub async fn get_settlement<C: ConnectionTrait>(db: &C, id: i64) -> AppResult<WoCostSettlement> {
    let row = db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            format!("{SETTLEMENT_SELECT} WHERE s.id = ?"),
            [id.into()],
        ))
        .await?
        .ok_or_else(|| AppError::NotFound {
            entity: "WoCostSettlement".into(),
            id: id.to_string(),
        })?;
    map_settlement(&row)
}

pub async fn list_wo_settlements<C: ConnectionTrait>(
    db: &C,
    filter: WoSettlementFilter,
) -> AppResult<Vec<WoCostSettlement>> {
    let mut sql = format!("{SETTLEMENT_SELECT} WHERE 1 = 1");
    let mut values: Vec<sea_orm::Value> = Vec::new();
    if let Some(status) = filter.status.filter(|s| !s.trim().is_empty()) {
        sql.push_str(" AND s.status = ?");
        values.push(status.into());
    }
    if let Some(wo) = filter.work_order_id {
        sql.push_str(" AND s.work_order_id = ?");
        values.push(wo.into());
    }
    if let Some(cc) = filter.cost_center_id {
        sql.push_str(" AND s.cost_center_id = ?");
        values.push(cc.into());
    }
    if let Some(fy) = filter.fiscal_year {
        // A pending row without a fiscal year (no fiscal calendar when it closed) is dated by its
        // close in the local calendar; without a calendar at all its fiscal year is the calendar year.
        let start = fiscal::fiscal_start_month(db).await.unwrap_or(1);
        sql.push_str(&format!(
            " AND (s.fiscal_year = ? OR (s.fiscal_year IS NULL AND {} = ?))",
            fiscal::sql_fiscal_year("s.closed_at", "?")
        ));
        values.push(fy.into());
        values.push(start.into());
        values.push(fy.into());
    }
    sql.push_str(" ORDER BY COALESCE(s.closed_at, s.created_at) DESC, s.id DESC LIMIT ?");
    values.push(filter.limit.unwrap_or(500).clamp(1, 5000).into());
    let rows = db
        .query_all(Statement::from_sql_and_values(DbBackend::Sqlite, sql, values))
        .await?;
    rows.iter().map(map_settlement).collect()
}

/// The OT's `posted` or `pending` settlement, if any (at most one by construction).
pub async fn active_settlement<C: ConnectionTrait>(db: &C, wo_id: i64) -> AppResult<Option<WoCostSettlement>> {
    let row = db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            format!(
                "{SETTLEMENT_SELECT} WHERE s.work_order_id = ? AND s.status IN ('posted', 'pending')
                 ORDER BY s.id DESC LIMIT 1"
            ),
            [wo_id.into()],
        ))
        .await?;
    row.as_ref().map(map_settlement).transpose()
}

/// Latest settlement of the OT whatever its status (for the OT cost panel).
pub async fn latest_settlement<C: ConnectionTrait>(db: &C, wo_id: i64) -> AppResult<Option<WoCostSettlement>> {
    let row = db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            format!("{SETTLEMENT_SELECT} WHERE s.work_order_id = ? ORDER BY s.id DESC LIMIT 1"),
            [wo_id.into()],
        ))
        .await?;
    row.as_ref().map(map_settlement).transpose()
}

/// Approved budget version a year's actuals post to: frozen or approved, not a what-if; the
/// approved scenario first, then original, then reforecast; latest version number first.
pub async fn posting_budget_version<C: ConnectionTrait>(db: &C, fiscal_year: i64) -> AppResult<Option<(i64, String)>> {
    let row = db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT id, currency_code FROM budget_versions
             WHERE fiscal_year = ? AND status IN ('approved', 'frozen') AND scenario_type <> 'what_if'
             ORDER BY CASE scenario_type WHEN 'approved' THEN 0 WHEN 'original' THEN 1
                                         WHEN 'reforecast' THEN 2 ELSE 3 END,
                      version_no DESC, id DESC
             LIMIT 1",
            [fiscal_year.into()],
        ))
        .await?;
    row.map(|r| Ok((decode(&r, "id")?, decode(&r, "currency_code")?)))
        .transpose()
}

/// Where a settlement lands, or why it cannot be posted yet.
struct Placement {
    cost_center_id: Option<i64>,
    budget_version_id: Option<i64>,
    fiscal_year: i64,
    period_month: Option<i64>,
    pending_reason: Option<&'static str>,
}

async fn place<C: ConnectionTrait>(db: &C, wo_id: i64, currency: &str, year: i64, month: i64) -> AppResult<Placement> {
    let mut placement = Placement {
        cost_center_id: resolve_wo_cost_center(db, wo_id).await?.map(|c| c.cost_center_id),
        budget_version_id: None,
        fiscal_year: year,
        period_month: None,
        pending_reason: None,
    };
    if placement.cost_center_id.is_none() {
        placement.pending_reason = Some(PENDING_NO_COST_CENTER);
        return Ok(placement);
    }
    let Some((version_id, version_currency)) = posting_budget_version(db, year).await? else {
        placement.pending_reason = Some(PENDING_NO_BUDGET_VERSION);
        return Ok(placement);
    };
    placement.budget_version_id = Some(version_id);
    if version_currency != currency {
        placement.pending_reason = Some(PENDING_CURRENCY_MISMATCH);
        return Ok(placement);
    }
    match periods::first_open_month_from(db, year, month).await? {
        Some(m) => placement.period_month = Some(m),
        None => placement.pending_reason = Some(PENDING_PERIOD_CLOSED),
    }
    Ok(placement)
}

fn now_text() -> String {
    crate::clock::now().format("%Y-%m-%dT%H:%M:%SZ").to_string()
}

/// Cost columns on `work_orders` follow the settlement figures.
async fn write_back_wo_costs<C: ConnectionTrait>(
    db: &C,
    breakdown: &WoCostBreakdown,
    bump_version: bool,
) -> AppResult<()> {
    let sql = if bump_version {
        "UPDATE work_orders SET labor_cost = ?, parts_cost = ?, service_cost = ?, total_cost = ?,
                row_version = row_version + 1, updated_at = ?
         WHERE id = ?"
    } else {
        "UPDATE work_orders SET labor_cost = ?, parts_cost = ?, service_cost = ?, total_cost = ?, updated_at = ?
         WHERE id = ?"
    };
    db.execute(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        sql,
        [
            breakdown.labor.actual.into(),
            breakdown.parts.actual.into(),
            round_money(breakdown.services.actual + breakdown.other.actual).into(),
            breakdown.total.actual.into(),
            now_text().into(),
            breakdown.work_order_id.into(),
        ],
    ))
    .await?;
    Ok(())
}

/// Deterministic sync identity of a budget actual: two devices posting the same thing produce the
/// same row, so duplicates collapse on arrival (UNIQUE `entity_sync_id`) instead of double-counting.
fn actual_sync_id(source_id: &str) -> String {
    crate::sync::identity::seeded_entity_sync_id("budget_actuals", source_id)
}

/// One budget actual row (INSERT OR IGNORE on its deterministic identity).
#[allow(clippy::too_many_arguments)]
async fn insert_actual<C: ConnectionTrait>(
    db: &C,
    source_type: &str,
    source_id: &str,
    version_id: i64,
    cost_center_id: i64,
    period: i64,
    bucket: &str,
    lane: Option<&str>,
    amount: f64,
    currency: &str,
    work_order_id: i64,
    equipment_id: Option<i64>,
    actor_id: Option<i64>,
) -> AppResult<()> {
    let now = now_text();
    db.execute(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        "INSERT OR IGNORE INTO budget_actuals
            (entity_sync_id, budget_version_id, cost_center_id, period_month, budget_bucket,
             amount_source, source_currency, amount_base, base_currency, source_type, source_id,
             work_order_id, equipment_id, posting_status, posted_at, posted_by_id, rate_card_lane,
             event_at, row_version, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'posted', ?, ?, ?, ?, 1, ?, ?)",
        [
            actual_sync_id(source_id).into(),
            version_id.into(),
            cost_center_id.into(),
            period.into(),
            bucket.into(),
            amount.into(),
            currency.into(),
            amount.into(),
            currency.into(),
            source_type.into(),
            source_id.into(),
            work_order_id.into(),
            equipment_id.into(),
            now.clone().into(),
            actor_id.into(),
            lane.map(str::to_string).into(),
            now.clone().into(),
            now.clone().into(),
            now.into(),
        ],
    ))
    .await?;
    Ok(())
}

/// Books the actual rows of a posted settlement.
async fn insert_settlement_actuals<C: ConnectionTrait>(
    db: &C,
    settlement_sync_id: &str,
    breakdown: &WoCostBreakdown,
    placement: &Placement,
    currency: &str,
    actor_id: i64,
) -> AppResult<()> {
    let (Some(version_id), Some(cost_center_id), Some(period)) = (
        placement.budget_version_id,
        placement.cost_center_id,
        placement.period_month,
    ) else {
        return Err(AppError::Internal(anyhow::anyhow!("posting without placement")));
    };
    for (bucket, lane, amount) in settlement_rows(breakdown) {
        if amount.abs() < 0.005 {
            continue;
        }
        let source_id = match lane {
            Some(lane) => format!("{settlement_sync_id}:{bucket}:{lane}"),
            None => format!("{settlement_sync_id}:{bucket}"),
        };
        insert_actual(
            db,
            SETTLEMENT_SOURCE_TYPE,
            &source_id,
            version_id,
            cost_center_id,
            period,
            bucket,
            lane,
            amount,
            currency,
            breakdown.work_order_id,
            breakdown.equipment_id,
            Some(actor_id),
        )
        .await?;
    }
    Ok(())
}

/// Labour rates frozen by a posted settlement (see `wo_costing::LaborRateSnapshot`); None while
/// the settlement is pending.
fn labor_snapshot_json(breakdown: &WoCostBreakdown, posted: bool) -> AppResult<Option<String>> {
    if !posted {
        return Ok(None);
    }
    serde_json::to_string(&crate::finance::wo_costing::labor_rate_snapshot(&breakdown.labor_lines))
        .map(Some)
        .map_err(|e| AppError::Internal(anyhow::anyhow!("labour snapshot: {e}")))
}

/// Close cycle, posting date (close, else cancellation) and sync identity of the OT.
async fn settlement_context<C: ConnectionTrait>(db: &C, wo_id: i64) -> AppResult<(i64, Option<String>, String)> {
    let row = db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT COALESCE(reopen_count, 0) AS reopen_count, COALESCE(closed_at, cancelled_at) AS closed_at,
                    COALESCE(entity_sync_id, 'wo-' || id) AS wo_sync_id
             FROM work_orders WHERE id = ?",
            [wo_id.into()],
        ))
        .await?
        .ok_or_else(|| AppError::NotFound {
            entity: "WorkOrder".into(),
            id: wo_id.to_string(),
        })?;
    Ok((
        decode(&row, "reopen_count")?,
        decode(&row, "closed_at")?,
        decode(&row, "wo_sync_id")?,
    ))
}

/// Fiscal year and period of a timestamp in the tenant's local calendar (else today).
fn posting_period(at: Option<&str>, fiscal_start: i64) -> (i64, i64) {
    let date = at
        .and_then(|c| chrono::DateTime::parse_from_rfc3339(c).ok())
        .map(|d| d.with_timezone(&chrono::Local))
        .unwrap_or_else(crate::clock::now_local);
    fiscal::fiscal_period(i64::from(date.year()), i64::from(date.month()), fiscal_start)
}

/// Settles a just-closed OT (close-out hook). Never fails for a business reason: anything that
/// prevents posting yields a `pending` settlement. Returns the OT's active settlement.
pub async fn settle_closed_work_order<C: ConnectionTrait>(
    db: &C,
    wo_id: i64,
    actor_id: i64,
) -> AppResult<WoCostSettlement> {
    settle_work_order(db, wo_id, actor_id, false)
        .await?
        .ok_or_else(|| AppError::Internal(anyhow::anyhow!("settlement row missing")))
}

/// Cancel hook: a cancelled OT that consumed labour, parts or services is charged like a closed
/// one; an OT cancelled before any cost is not settled. Returns the settlement when one exists.
pub async fn settle_cancelled_work_order<C: ConnectionTrait>(
    db: &C,
    wo_id: i64,
    actor_id: i64,
) -> AppResult<Option<WoCostSettlement>> {
    settle_work_order(db, wo_id, actor_id, true).await
}

async fn settle_work_order<C: ConnectionTrait>(
    db: &C,
    wo_id: i64,
    actor_id: i64,
    only_with_cost: bool,
) -> AppResult<Option<WoCostSettlement>> {
    if let Some(existing) = active_settlement(db, wo_id).await? {
        return Ok(Some(existing));
    }
    let (cycle, closed_at, wo_sync_id) = settlement_context(db, wo_id).await?;
    let closed_at = closed_at.unwrap_or_else(now_text);
    let now = now_text();
    let sync_id = crate::sync::identity::seeded_entity_sync_id("wo_cost_settlements", &format!("{wo_sync_id}:{cycle}"));

    // Without the tenant currency or fiscal calendar nothing can be dated or valued: pending.
    let currency = crate::inventory::fx::tenant_currency(db).await.ok();
    let fiscal_start = fiscal::fiscal_start_month(db).await.ok();
    let (currency, fiscal_start) = match (currency, fiscal_start) {
        (Some(currency), Some(fiscal_start)) => (currency, fiscal_start),
        (_, missing_calendar) => {
            // A cancelled OT is settled only when it consumed something. Without a currency the
            // purchase lines cannot be valued; an OT whose cost cannot be read is shown pending.
            if only_with_cost {
                if let Ok(b) = compute_wo_cost_breakdown(db, wo_id).await {
                    if b.total.actual.abs() < 0.005 {
                        return Ok(None);
                    }
                }
            }
            let reason = if missing_calendar.is_none() {
                PENDING_NO_FISCAL_CALENDAR
            } else {
                PENDING_NO_CURRENCY
            };
            db.execute(Statement::from_sql_and_values(
                DbBackend::Sqlite,
                "INSERT OR IGNORE INTO wo_cost_settlements
                    (entity_sync_id, work_order_id, settlement_cycle, status, pending_reason, fiscal_year,
                     currency_code, closed_at, row_version, created_at, updated_at)
                 VALUES (?, ?, ?, 'pending', ?, ?, '', ?, 1, ?, ?)",
                [
                    sync_id.into(),
                    wo_id.into(),
                    cycle.into(),
                    reason.into(),
                    // Fiscal year of the close; the calendar year when no fiscal calendar is set.
                    posting_period(Some(&closed_at), missing_calendar.unwrap_or(1)).0.into(),
                    closed_at.into(),
                    now.clone().into(),
                    now.into(),
                ],
            ))
            .await?;
            return active_settlement(db, wo_id).await;
        }
    };

    let breakdown = compute_wo_cost_breakdown(db, wo_id).await?;
    if only_with_cost && breakdown.total.actual.abs() < 0.005 {
        return Ok(None);
    }
    write_back_wo_costs(db, &breakdown, false).await?;
    let (year, month) = posting_period(Some(&closed_at), fiscal_start);
    let mut placement = place(db, wo_id, &currency, year, month).await?;
    if placement.pending_reason.is_none() && breakdown.unpriced_labor_hours > 0.0 {
        placement.pending_reason = Some(PENDING_UNPRICED_LABOR);
    }
    let posted = placement.pending_reason.is_none();
    db.execute(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        "INSERT OR IGNORE INTO wo_cost_settlements
            (entity_sync_id, work_order_id, settlement_cycle, status, pending_reason, cost_center_id,
             budget_version_id, fiscal_year, period_month, currency_code, labor_amount, labor_overtime_amount,
             parts_amount, services_amount, other_amount, total_amount, overtime_captured, unpriced_labor_hours,
             unvalued_parts_qty, closed_at, posted_at, posted_by_id, labor_snapshot_json, row_version, created_at,
             updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)",
        [
            sync_id.clone().into(),
            wo_id.into(),
            cycle.into(),
            (if posted { "posted" } else { "pending" }).into(),
            placement.pending_reason.map(str::to_string).into(),
            placement.cost_center_id.into(),
            placement.budget_version_id.into(),
            placement.fiscal_year.into(),
            placement.period_month.into(),
            currency.clone().into(),
            breakdown.labor.actual.into(),
            breakdown.labor_overtime_amount.into(),
            breakdown.parts.actual.into(),
            breakdown.services.actual.into(),
            breakdown.other.actual.into(),
            breakdown.total.actual.into(),
            i64::from(breakdown.overtime_captured).into(),
            breakdown.unpriced_labor_hours.into(),
            breakdown.unvalued_parts_qty.into(),
            closed_at.into(),
            posted.then(|| now.clone()).into(),
            posted.then_some(actor_id).into(),
            labor_snapshot_json(&breakdown, posted)?.into(),
            now.clone().into(),
            now.into(),
        ],
    ))
    .await?;
    if posted {
        insert_settlement_actuals(db, &sync_id, &breakdown, &placement, &currency, actor_id).await?;
    }
    active_settlement(db, wo_id).await
}

/// Finance retries a pending settlement once its cause is fixed (cost centre set on the OT or
/// asset, budget version approved, period reopened, currency configured, rate card created).
/// Figures are recomputed. Returns the settlement, still pending (with the current reason) or
/// posted.
pub async fn retry_pending_settlement<C: ConnectionTrait>(
    db: &C,
    settlement_id: i64,
    actor_id: i64,
) -> AppResult<WoCostSettlement> {
    let current = get_settlement(db, settlement_id).await?;
    if current.status != "pending" {
        return Err(AppError::ValidationFailed(vec![
            "GATE_FIN_SETTLEMENT_NOT_PENDING: only a pending settlement can be retried".to_string(),
        ]));
    }
    let currency = crate::inventory::fx::tenant_currency(db).await?;
    let fiscal_start = fiscal::fiscal_start_month(db).await?;
    let (year, month) = posting_period(current.closed_at.as_deref(), fiscal_start);
    let breakdown = compute_wo_cost_breakdown(db, current.work_order_id).await?;
    write_back_wo_costs(db, &breakdown, true).await?;
    let mut placement = place(db, current.work_order_id, &currency, year, month).await?;
    if placement.pending_reason.is_none() && breakdown.unpriced_labor_hours > 0.0 {
        placement.pending_reason = Some(PENDING_UNPRICED_LABOR);
    }
    let posted = placement.pending_reason.is_none();
    let now = now_text();
    let result = db
        .execute(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "UPDATE wo_cost_settlements SET status = ?, pending_reason = ?, cost_center_id = ?, budget_version_id = ?,
                    fiscal_year = ?, period_month = ?, currency_code = ?, labor_amount = ?, labor_overtime_amount = ?,
                    parts_amount = ?, services_amount = ?, other_amount = ?, total_amount = ?, overtime_captured = ?,
                    unpriced_labor_hours = ?, unvalued_parts_qty = ?, posted_at = ?, posted_by_id = ?,
                    labor_snapshot_json = ?, row_version = row_version + 1, updated_at = ?
             WHERE id = ? AND status = 'pending' AND row_version = ?",
            [
                (if posted { "posted" } else { "pending" }).into(),
                placement.pending_reason.map(str::to_string).into(),
                placement.cost_center_id.into(),
                placement.budget_version_id.into(),
                placement.fiscal_year.into(),
                placement.period_month.into(),
                currency.clone().into(),
                breakdown.labor.actual.into(),
                breakdown.labor_overtime_amount.into(),
                breakdown.parts.actual.into(),
                breakdown.services.actual.into(),
                breakdown.other.actual.into(),
                breakdown.total.actual.into(),
                i64::from(breakdown.overtime_captured).into(),
                breakdown.unpriced_labor_hours.into(),
                breakdown.unvalued_parts_qty.into(),
                posted.then(|| now.clone()).into(),
                posted.then_some(actor_id).into(),
                labor_snapshot_json(&breakdown, posted)?.into(),
                now.into(),
                settlement_id.into(),
                current.row_version.into(),
            ],
        ))
        .await?;
    if result.rows_affected() == 0 {
        return Err(AppError::ValidationFailed(vec![
            "GATE_FIN_SETTLEMENT_CHANGED: the settlement was changed meanwhile, reload it".to_string(),
        ]));
    }
    if posted {
        insert_settlement_actuals(db, &current.entity_sync_id, &breakdown, &placement, &currency, actor_id).await?;
    }
    get_settlement(db, settlement_id).await
}

/// What a settlement's actuals add up to, by bucket and lane: labour regular / overtime, parts,
/// services, other.
fn settlement_rows(breakdown: &WoCostBreakdown) -> [(&'static str, Option<&'static str>, f64); 5] {
    [
        (
            BUCKET_LABOR,
            Some("regular"),
            round_money(breakdown.labor.actual - breakdown.labor_overtime_amount),
        ),
        (BUCKET_LABOR, Some("overtime"), breakdown.labor_overtime_amount),
        (BUCKET_PARTS, None, breakdown.parts.actual),
        (BUCKET_SERVICES, None, breakdown.services.actual),
        (BUCKET_OTHER, None, breakdown.other.actual),
    ]
}

/// Late costs of a settled OT: whatever changed its cost after the settlement was posted — a
/// receipt, issue or return recorded later, one created offline before the close and synced after
/// it, a labour entry synced late. The OT's cost is recomputed and compared, bucket by bucket,
/// with everything already booked on its settlement (original rows and earlier deltas); the
/// difference is booked today. No document date is trusted.
///
/// A delta's identity derives from the settlement, the bucket, the delta's rank and its amount:
/// devices computing the same delta from the same data book one row, and devices that saw
/// different documents converge once their rows are exchanged (each recomputes against what it
/// holds). A delta that cannot be placed yet (no approved version in the currency, or no open month
/// this fiscal year) is left for the next run. Returns the amount booked.
///
/// While the settlement is pending nothing is booked: the stored figures follow the cost instead
/// ([`refresh_pending_costs`]), and 0 is returned.
pub async fn post_late_costs<C: ConnectionTrait>(db: &C, wo_id: i64, actor_id: i64) -> AppResult<f64> {
    if refresh_pending_costs(db, wo_id, actor_id).await?.is_some() {
        return Ok(0.0);
    }
    Ok(match book_late_costs(db, wo_id, actor_id).await? {
        LateCostBooking::Booked(amount) => amount,
        LateCostBooking::NotBookable { .. } => 0.0,
    })
}

/// What [`book_late_costs`] did with the late costs of one settled OT.
enum LateCostBooking {
    /// Amount booked, 0 when nothing was due.
    Booked(f64),
    /// Late costs are due and the budget of `fiscal_year` cannot take them now: `reason` is one of
    /// the `PENDING_*` codes. Nothing was booked.
    NotBookable { reason: &'static str, fiscal_year: i64 },
}

/// The booking part of [`post_late_costs`], for a posted settlement.
async fn book_late_costs<C: ConnectionTrait>(db: &C, wo_id: i64, actor_id: i64) -> AppResult<LateCostBooking> {
    let Some(due) = late_cost_due(db, wo_id).await? else {
        return Ok(LateCostBooking::Booked(0.0));
    };
    if due.deltas.is_empty() {
        return Ok(LateCostBooking::Booked(0.0));
    }
    let currency = crate::inventory::fx::tenant_currency(db).await?;
    let fiscal_start = fiscal::fiscal_start_month(db).await?;
    let (year, month) = posting_period(None, fiscal_start);
    let not_bookable = |reason| LateCostBooking::NotBookable {
        reason,
        fiscal_year: year,
    };
    let Some((version_id, version_currency)) = posting_budget_version(db, year).await? else {
        return Ok(not_bookable(PENDING_NO_BUDGET_VERSION));
    };
    if version_currency != currency {
        return Ok(not_bookable(PENDING_CURRENCY_MISMATCH));
    }
    let Some(period) = periods::first_open_month_from(db, year, month).await? else {
        return Ok(not_bookable(PENDING_PERIOD_CLOSED));
    };
    let mut total = 0.0;
    for delta in &due.deltas {
        let lane_part = delta.lane.map(|l| format!(":{l}")).unwrap_or_default();
        let cents = (delta.amount * 100.0).round() as i64;
        let source_id = format!(
            "{}late:{}{lane_part}:{}:{cents}",
            due.prefix,
            delta.bucket,
            delta.rank + 1
        );
        insert_actual(
            db,
            SETTLEMENT_LATE_SOURCE_TYPE,
            &source_id,
            version_id,
            due.cost_center_id,
            period,
            delta.bucket,
            delta.lane,
            delta.amount,
            &currency,
            wo_id,
            due.breakdown.equipment_id,
            Some(actor_id),
        )
        .await?;
        total += delta.amount;
    }
    if total.abs() >= 0.005 {
        write_back_wo_costs(db, &due.breakdown, true).await?;
    }
    Ok(LateCostBooking::Booked(round_money(total)))
}

/// A cost that reached an OT whose settlement is pending (no approved budget, no cost centre, hours
/// without a rate…): the figures stored on the OT and on the pending settlement follow the cost now,
/// so the printed sheet, the equipment costs and the monthly report show the cost panel's total. The
/// settlement stays pending with its reason and nothing is booked: Finance's retry does that.
/// Nothing is written when the figures are already right, nor before the tenant has the currency its
/// settlement is valued in. Like the late costs, it runs only on a complete copy (the callers check
/// it): a PC missing a document would store a lower total than the PC that has it.
///
/// A changed amount is written to the audit trail in the name of `actor_id`, with the old and new
/// total. Returns whether an amount changed, `None` when the OT has no pending settlement.
async fn refresh_pending_costs<C: ConnectionTrait>(db: &C, wo_id: i64, actor_id: i64) -> AppResult<Option<bool>> {
    let Some(pending) = active_settlement(db, wo_id).await?.filter(|s| s.status == "pending") else {
        return Ok(None);
    };
    if crate::inventory::fx::tenant_currency(db).await.ok().as_deref() != Some(pending.currency_code.as_str()) {
        return Ok(Some(false));
    }
    let breakdown = compute_wo_cost_breakdown(db, pending.work_order_id).await?;
    let differs = |stored: f64, now: f64| (stored - now).abs() >= 0.005;
    let stored = db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT COALESCE(labor_cost, 0.0) AS labor, COALESCE(parts_cost, 0.0) AS parts,
                    COALESCE(service_cost, 0.0) AS services, COALESCE(total_cost, 0.0) AS total
             FROM work_orders WHERE id = ?",
            [pending.work_order_id.into()],
        ))
        .await?;
    let mut old_total = None;
    if let Some(row) = stored {
        let services = round_money(breakdown.services.actual + breakdown.other.actual);
        if differs(decode(&row, "labor")?, breakdown.labor.actual)
            || differs(decode(&row, "parts")?, breakdown.parts.actual)
            || differs(decode(&row, "services")?, services)
            || differs(decode(&row, "total")?, breakdown.total.actual)
        {
            write_back_wo_costs(db, &breakdown, true).await?;
            old_total = Some(decode::<f64>(&row, "total")?);
        }
    }
    let settlement_amounts_change = differs(pending.labor_amount, breakdown.labor.actual)
        || differs(pending.parts_amount, breakdown.parts.actual)
        || differs(pending.services_amount, breakdown.services.actual)
        || differs(pending.other_amount, breakdown.other.actual)
        || differs(pending.total_amount, breakdown.total.actual);
    if settlement_amounts_change {
        old_total = old_total.or(Some(pending.total_amount));
    }
    if settlement_amounts_change
        || differs(pending.unpriced_labor_hours, breakdown.unpriced_labor_hours)
        || differs(pending.unvalued_parts_qty, breakdown.unvalued_parts_qty)
    {
        db.execute(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "UPDATE wo_cost_settlements SET labor_amount = ?, labor_overtime_amount = ?, parts_amount = ?,
                    services_amount = ?, other_amount = ?, total_amount = ?, overtime_captured = ?,
                    unpriced_labor_hours = ?, unvalued_parts_qty = ?, row_version = row_version + 1, updated_at = ?
             WHERE id = ? AND status = 'pending'",
            [
                breakdown.labor.actual.into(),
                breakdown.labor_overtime_amount.into(),
                breakdown.parts.actual.into(),
                breakdown.services.actual.into(),
                breakdown.other.actual.into(),
                breakdown.total.actual.into(),
                i64::from(breakdown.overtime_captured).into(),
                breakdown.unpriced_labor_hours.into(),
                breakdown.unvalued_parts_qty.into(),
                now_text().into(),
                pending.id.into(),
            ],
        ))
        .await?;
    }
    let Some(old_total) = old_total else {
        return Ok(Some(false));
    };
    crate::audit::writer::write_audit_event_in(
        db,
        crate::audit::writer::AuditEventInput {
            action_code: "wo.pending_total_refreshed".to_string(),
            target_type: Some("work_order".to_string()),
            target_id: Some(wo_id.to_string()),
            actor_id: Some(actor_id),
            auth_context: "session".to_string(),
            result: "success".to_string(),
            before_hash: None,
            after_hash: None,
            retention_class: "standard".to_string(),
            details_json: Some(serde_json::json!({
                "summary": "Total of a closed work order brought up to date while its settlement is pending; nothing booked",
                "wo_code": pending.work_order_code,
                "currency": pending.currency_code,
                "changes": [{ "field": "total_cost", "old": old_total, "new": breakdown.total.actual }],
            })),
        },
    )
    .await?;
    Ok(Some(true))
}

/// One bucket (and labour lane) of a settled OT whose current cost differs from what is booked.
struct LateCostDelta {
    bucket: &'static str,
    lane: Option<&'static str>,
    amount: f64,
    /// Late costs already booked on this bucket (the next one takes `rank + 1`).
    rank: i64,
}

/// What a settled OT would book as late costs now ([`post_late_costs`]), read without writing.
struct LateCostDue {
    cost_center_id: i64,
    breakdown: WoCostBreakdown,
    /// `<settlement sync id>:`, the prefix of every source id booked on the settlement.
    prefix: String,
    deltas: Vec<LateCostDelta>,
}

/// The late costs of OT `wo_id` not booked yet: its cost recomputed now, bucket by bucket, against
/// everything booked on its posted settlement. `None` when it has no posted settlement, or one whose
/// original actuals are not all here yet (synced from another device before them: "booked" would
/// read too low and the delta would double-count).
async fn late_cost_due<C: ConnectionTrait>(db: &C, wo_id: i64) -> AppResult<Option<LateCostDue>> {
    let Some(active) = active_settlement(db, wo_id).await? else {
        return Ok(None);
    };
    let Some(cost_center_id) = active.cost_center_id.filter(|_| active.status == "posted") else {
        return Ok(None);
    };
    if !settlement_actuals_complete(db, &active).await? {
        return Ok(None);
    }
    let breakdown = compute_wo_cost_breakdown(db, wo_id).await?;
    let prefix = format!("{}:", active.entity_sync_id);
    let rows = db
        .query_all(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT budget_bucket, rate_card_lane, COALESCE(SUM(amount_base), 0.0) AS amount,
                    SUM(CASE WHEN source_type = ? THEN 1 ELSE 0 END) AS deltas
             FROM budget_actuals
             WHERE source_type IN (?, ?) AND work_order_id = ? AND posting_status = 'posted'
               AND substr(source_id, 1, ?) = ?
             GROUP BY budget_bucket, rate_card_lane",
            [
                SETTLEMENT_LATE_SOURCE_TYPE.into(),
                SETTLEMENT_SOURCE_TYPE.into(),
                SETTLEMENT_LATE_SOURCE_TYPE.into(),
                wo_id.into(),
                (prefix.chars().count() as i64).into(),
                prefix.clone().into(),
            ],
        ))
        .await?;
    let mut booked: HashMap<(String, Option<String>), (f64, i64)> = HashMap::new();
    for r in rows {
        booked.insert(
            (decode(&r, "budget_bucket")?, decode(&r, "rate_card_lane")?),
            (decode(&r, "amount")?, decode(&r, "deltas")?),
        );
    }
    let mut deltas = Vec::new();
    for (bucket, lane, amount) in settlement_rows(&breakdown) {
        let (already, rank) = booked
            .get(&(bucket.to_string(), lane.map(str::to_string)))
            .copied()
            .unwrap_or((0.0, 0));
        let delta = round_money(amount - already);
        if delta.abs() >= 0.005 {
            deltas.push(LateCostDelta {
                bucket,
                lane,
                amount: delta,
                rank,
            });
        }
    }
    Ok(Some(LateCostDue {
        cost_center_id,
        breakdown,
        prefix,
        deltas,
    }))
}

/// What Finance's catch-up would do now, shown next to it in the settlement worklist (a sync books
/// nothing by itself, so cost documents received from other PCs wait for it).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct LateCostSummary {
    /// Settled OTs whose cost now differs from what is booked and that the catch-up books.
    pub work_orders_to_book: i64,
    /// Settled OTs the catch-up leaves for later: a cost document of theirs received from another
    /// PC is still waiting here for a row it depends on.
    pub work_orders_waiting_for_sync: i64,
    /// Received cost documents waiting for the row that ties them to an OT, which is nowhere on this
    /// PC yet: the catch-up is refused until they are applied (they may belong to any settled OT).
    pub untied_waiting_documents: i64,
}

/// [`LateCostSummary`] of this PC.
pub async fn late_cost_summary<C: ConnectionTrait>(db: &C) -> AppResult<LateCostSummary> {
    let waits = late_cost_waits(db).await?;
    let rows = db
        .query_all(Statement::from_string(
            DbBackend::Sqlite,
            "SELECT DISTINCT work_order_id FROM wo_cost_settlements WHERE status = 'posted'".to_string(),
        ))
        .await?;
    let mut summary = LateCostSummary {
        work_orders_waiting_for_sync: i64::try_from(waits.work_orders.len()).unwrap_or(i64::MAX),
        untied_waiting_documents: waits.untied_rows,
        ..LateCostSummary::default()
    };
    for r in rows {
        let wo_id: i64 = decode(&r, "work_order_id")?;
        if waits.work_orders.contains(&wo_id) {
            continue;
        }
        if late_cost_due(db, wo_id)
            .await?
            .is_some_and(|due| !due.deltas.is_empty())
        {
            summary.work_orders_to_book += 1;
        }
    }
    Ok(summary)
}

/// Synchronised types an OT's cost or its booking is made of (`wo_costing`, the settlement).
pub const LATE_COST_SOURCE_TYPES: &[&str] = &[
    "work_orders",
    "work_order_interveners",
    "inventory_transactions",
    "stock_reservations",
    "goods_receipt_lines",
    "purchase_order_lines",
    "wo_cost_settlements",
    "budget_actuals",
];

/// Code of the refusal of Finance's catch-up while this PC's copy may be incomplete.
pub const LATE_COSTS_WAIT_FOR_SYNC: &str = "GATE_FIN_LATE_COSTS_WAIT_FOR_SYNC";

/// Received cost documents still waiting here for a row they depend on ([`late_cost_waits`]).
#[derive(Debug, Clone, Default)]
pub struct LateCostWaits {
    /// Settled OTs (local ids) one of them belongs to: left out of the catch-up for now.
    pub work_orders: std::collections::BTreeSet<i64>,
    /// Waiting rows that cannot be tied to an OT here (the receipt line's purchase order line, the
    /// movement's reservation or the purchase line's reservation has not arrived): they may belong
    /// to any settled OT, so the catch-up waits for them.
    pub untied_rows: i64,
}

/// Sync id → local settled OTs of every row a settled OT's cost is read through (`wo_costing`),
/// its settlement posted or pending (a pending one's stored figures follow the cost too):
/// the OT itself, its settlement, its reservations, and the purchase order lines whose
/// demand or source reservation is the OT or one of those reservations. A received row names its
/// direct parent by sync id. One row may tie to several OTs (a purchase line for OT A sourced from
/// a reservation of OT B): it holds back each of them.
async fn settled_cost_ties<C: ConnectionTrait>(db: &C) -> AppResult<HashMap<String, std::collections::BTreeSet<i64>>> {
    let types = crate::finance::wo_costing::WO_SOURCE_TYPES_SQL;
    let rows = db
        .query_all(Statement::from_string(
            DbBackend::Sqlite,
            format!(
                "WITH settled(wo_id) AS (
                     SELECT DISTINCT work_order_id FROM wo_cost_settlements WHERE status IN ('posted', 'pending')
                 ),
                 reservations(sync_id, local_id, wo_id) AS (
                     SELECT r.entity_sync_id, r.id, r.source_id FROM stock_reservations r
                      WHERE r.source_type IN ({types}) AND r.source_id IN (SELECT wo_id FROM settled)
                 )
                 SELECT w.entity_sync_id AS sync_id, w.id AS wo_id FROM work_orders w
                  WHERE w.id IN (SELECT wo_id FROM settled)
                 UNION ALL
                 SELECT s.entity_sync_id, s.work_order_id FROM wo_cost_settlements s
                  WHERE s.status IN ('posted', 'pending')
                 UNION ALL
                 SELECT sync_id, wo_id FROM reservations
                 UNION ALL
                 SELECT pol.entity_sync_id, pol.demand_source_id FROM purchase_order_lines pol
                  WHERE pol.demand_source_type IN ('WORK_ORDER', 'WORK_ORDER_PART')
                    AND pol.demand_source_id IN (SELECT wo_id FROM settled)
                 UNION ALL
                 SELECT pol.entity_sync_id, res.wo_id FROM purchase_order_lines pol
                   JOIN reservations res ON res.local_id = pol.demand_source_id
                  WHERE pol.demand_source_type = 'RESERVATION'
                 UNION ALL
                 SELECT pol.entity_sync_id, res.wo_id FROM purchase_order_lines pol
                   JOIN reservations res ON res.local_id = pol.source_reservation_id"
            ),
        ))
        .await?;
    let mut ties: HashMap<String, std::collections::BTreeSet<i64>> = HashMap::new();
    for r in rows {
        let sync_id: Option<String> = decode(&r, "sync_id")?;
        let wo_id: Option<i64> = decode(&r, "wo_id")?;
        if let (Some(sync_id), Some(wo_id)) = (sync_id, wo_id) {
            ties.entry(sync_id).or_default().insert(wo_id);
        }
    }
    Ok(ties)
}

/// Every text value of a received payload (the sync ids it names among them).
fn payload_texts(value: &serde_json::Value, out: &mut Vec<String>) {
    match value {
        serde_json::Value::String(s) => out.push(s.clone()),
        serde_json::Value::Array(items) => items.iter().for_each(|v| payload_texts(v, out)),
        serde_json::Value::Object(map) => map.values().for_each(|v| payload_texts(v, out)),
        _ => {}
    }
}

/// Sync ids of the rows of `table` held here.
async fn sync_ids_here<C: ConnectionTrait>(db: &C, table: &str) -> AppResult<std::collections::HashSet<String>> {
    let rows = db
        .query_all(Statement::from_string(
            DbBackend::Sqlite,
            format!("SELECT entity_sync_id FROM {table} WHERE entity_sync_id IS NOT NULL"),
        ))
        .await?;
    rows.iter().map(|r| decode::<String>(r, "entity_sync_id")).collect()
}

/// What ties a waiting cost document to the OTs: the settled OTs it holds back, or `None` when the
/// row it is tied through is nowhere on this PC (not held, not waiting in the inbox either).
struct TieContext<'a> {
    ties: &'a HashMap<String, std::collections::BTreeSet<i64>>,
    /// Deferred received cost rows by sync id: `(entity_type, payload)`.
    deferred: &'a HashMap<String, (String, serde_json::Value)>,
    po_lines_here: &'a std::collections::HashSet<String>,
    reservations_here: &'a std::collections::HashSet<String>,
}

/// Links of a received cost row to the rows that tie it to an OT: `(payload key, kind, required)`,
/// kind `true` for a purchase order line, `false` for a reservation.
fn tie_links(entity_type: &str, payload: &serde_json::Value) -> Vec<(&'static str, bool, bool)> {
    match entity_type {
        "goods_receipt_lines" => vec![("po_line_sync_id", true, true)],
        "inventory_transactions" => vec![("reservation_sync_id", false, false)],
        "purchase_order_lines" => {
            let mut links = vec![("source_reservation_sync_id", false, false)];
            if payload.get("demand_source_type").and_then(serde_json::Value::as_str) == Some("RESERVATION") {
                links.push(("demand_source_sync_id", false, false));
            }
            links
        }
        _ => Vec::new(),
    }
}

impl TieContext<'_> {
    /// The settled OTs the received row `sync_id` of `entity_type` holds back; `None` when its link
    /// to an OT is nowhere on this PC. A link waiting in the inbox itself (behind a parent in
    /// conflict, or one deleted elsewhere) is followed through its own payload.
    fn work_orders_of(
        &self,
        sync_id: &str,
        entity_type: &str,
        payload: &serde_json::Value,
        depth: u8,
    ) -> Option<std::collections::BTreeSet<i64>> {
        let mut texts = vec![sync_id.to_string()];
        payload_texts(payload, &mut texts);
        let mut work_orders: std::collections::BTreeSet<i64> = texts
            .iter()
            .filter_map(|t| self.ties.get(t))
            .flatten()
            .copied()
            .collect();
        for (key, is_po_line, required) in tie_links(entity_type, payload) {
            let Some(link) = payload.get(key).and_then(serde_json::Value::as_str) else {
                if required {
                    return None;
                }
                continue;
            };
            let here = if is_po_line {
                self.po_lines_here.contains(link)
            } else {
                self.reservations_here.contains(link)
            };
            if here {
                // Held here: its OT, when settled, is among the ties above.
                continue;
            }
            let expected = if is_po_line {
                "purchase_order_lines"
            } else {
                "stock_reservations"
            };
            match self.deferred.get(link) {
                // A waiting row of another kind under that sync id ties nothing: untied.
                Some((link_type, link_payload)) if depth < 4 && link_type.as_str() == expected => {
                    work_orders.extend(self.work_orders_of(link, link_type, link_payload, depth + 1)?);
                }
                _ => return None,
            }
        }
        Some(work_orders)
    }
}

/// The received cost documents ([`LATE_COST_SOURCE_TYPES`]) still waiting here for a row they
/// depend on (`deferred`): the settled OTs they belong to, and how many cannot be tied to an OT
/// because the row that ties them is nowhere on this PC. A waiting row that names no settled OT and
/// whose link to an OT is here (or waits here too) belongs to an OT not settled here: the catch-up
/// does not book that OT anyway.
pub async fn late_cost_waits<C: ConnectionTrait>(db: &C) -> AppResult<LateCostWaits> {
    let rows = db
        .query_all(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT entity_type, entity_sync_id, payload_json FROM sync_inbox
              WHERE apply_status = 'deferred' AND entity_type IN (SELECT value FROM json_each(?))
              ORDER BY id",
            [serde_json::to_string(LATE_COST_SOURCE_TYPES)?.into()],
        ))
        .await?;
    let mut waits = LateCostWaits::default();
    if rows.is_empty() {
        return Ok(waits);
    }
    let mut deferred: HashMap<String, (String, serde_json::Value)> = HashMap::new();
    for r in &rows {
        let entity_type: String = decode(r, "entity_type")?;
        let entity_sync_id: String = decode(r, "entity_sync_id")?;
        let payload_json: Option<String> = decode(r, "payload_json")?;
        let payload: serde_json::Value = payload_json
            .as_deref()
            .and_then(|p| serde_json::from_str(p).ok())
            .unwrap_or(serde_json::Value::Null);
        deferred.insert(entity_sync_id, (entity_type, payload));
    }
    let ties = settled_cost_ties(db).await?;
    let po_lines_here = sync_ids_here(db, "purchase_order_lines").await?;
    let reservations_here = sync_ids_here(db, "stock_reservations").await?;
    let context = TieContext {
        ties: &ties,
        deferred: &deferred,
        po_lines_here: &po_lines_here,
        reservations_here: &reservations_here,
    };
    for (sync_id, (entity_type, payload)) in &deferred {
        match context.work_orders_of(sync_id, entity_type, payload, 0) {
            Some(work_orders) => waits.work_orders.extend(work_orders),
            None => waits.untied_rows += 1,
        }
    }
    Ok(waits)
}

/// Finance's catch-up books against the cost this PC holds. It is refused while this PC has not
/// completed a sync since it started (`synced_since_start`, `planning::scheduler::shared_actions_allowed`),
/// while received rows are not applied yet (a PC joining the plant receives a settlement in one pass
/// and its labour and parts in later ones), and while a received cost document waits for a row
/// that ties it to an OT (it may belong to any settled OT). Otherwise it returns the settled OTs
/// whose received cost documents still wait here: the catch-up leaves those OTs for later
/// ([`post_all_late_costs_except`]) and books the others.
pub async fn ensure_complete_copy_for_late_costs<C: ConnectionTrait>(
    db: &C,
    synced_since_start: bool,
) -> AppResult<LateCostWaits> {
    let pending = db
        .query_one(Statement::from_string(
            DbBackend::Sqlite,
            "SELECT COUNT(*) AS n FROM sync_inbox WHERE apply_status = 'pending'".to_string(),
        ))
        .await?
        .map(|r| decode::<i64>(&r, "n"))
        .transpose()?
        .unwrap_or(0);
    let waits = if synced_since_start && pending == 0 {
        late_cost_waits(db).await?
    } else {
        LateCostWaits::default()
    };
    if !synced_since_start || pending > 0 || waits.untied_rows > 0 {
        return Err(AppError::ValidationFailed(vec![format!(
            "{LATE_COSTS_WAIT_FOR_SYNC}: les coûts tardifs seront imputables quand ce poste aura terminé \
             sa synchronisation (données reçues pas encore toutes appliquées)."
        )]));
    }
    Ok(waits)
}

/// True when every original actual of a posted settlement is present locally (one row per
/// non-zero bucket / lane of the settlement).
async fn settlement_actuals_complete<C: ConnectionTrait>(db: &C, settlement: &WoCostSettlement) -> AppResult<bool> {
    let expected = [
        round_money(settlement.labor_amount - settlement.labor_overtime_amount),
        settlement.labor_overtime_amount,
        settlement.parts_amount,
        settlement.services_amount,
        settlement.other_amount,
    ]
    .iter()
    .filter(|a| a.abs() >= 0.005)
    .count() as i64;
    let prefix = format!("{}:", settlement.entity_sync_id);
    let row = db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT COUNT(*) AS n FROM budget_actuals
             WHERE source_type = ? AND work_order_id = ? AND substr(source_id, 1, ?) = ?",
            [
                SETTLEMENT_SOURCE_TYPE.into(),
                settlement.work_order_id.into(),
                (prefix.chars().count() as i64).into(),
                prefix.into(),
            ],
        ))
        .await?;
    let present: i64 = match row {
        Some(r) => decode(&r, "n")?,
        None => 0,
    };
    Ok(present >= expected)
}

/// Inventory hook, after a receipt, issue or return is committed: books the late costs of the OTs
/// it touched. Best effort: the stock movement is already committed and Finance's catch-up
/// (`post_all_late_costs`) books anything left, so a failure is logged, never returned.
///
/// Like the catch-up, it books only on a complete copy ([`ensure_complete_copy_for_late_costs`]):
/// nothing before this PC has synchronised since it started (`synced_since_start`) or while
/// received rows wait, and never an OT whose received cost documents still wait here. What it
/// leaves is booked by Finance's catch-up later.
pub async fn post_late_costs_best_effort(
    db: &sea_orm::DatabaseConnection,
    wo_ids: &[i64],
    actor_id: i64,
    synced_since_start: bool,
) {
    for &wo_id in wo_ids {
        let result = async {
            let txn = sea_orm::TransactionTrait::begin(db).await?;
            let waits = match ensure_complete_copy_for_late_costs(&txn, synced_since_start).await {
                Ok(waits) => waits,
                Err(AppError::ValidationFailed(_)) => {
                    tracing::info!(
                        target: "maintafox",
                        "late cost of work order {wo_id} left for Finance's catch-up: this PC's copy is not complete yet"
                    );
                    txn.rollback().await?;
                    return Ok(());
                }
                Err(e) => return Err(e),
            };
            if waits.work_orders.contains(&wo_id) {
                txn.rollback().await?;
                return Ok(());
            }
            post_late_costs(&txn, wo_id, actor_id).await?;
            txn.commit().await?;
            Ok::<(), AppError>(())
        }
        .await;
        if let Err(e) = result {
            tracing::warn!(target: "maintafox", "late cost posting for work order {wo_id}: {e}");
        }
    }
}

/// OT a reservation or movement belongs to, from its source.
pub fn work_order_of_source(source_type: &str, source_id: Option<i64>) -> Option<i64> {
    let is_wo = crate::finance::wo_costing::WO_SOURCE_TYPES_SQL
        .split(',')
        .any(|t| t.trim().trim_matches('\'') == source_type);
    if is_wo {
        source_id
    } else {
        None
    }
}

/// OTs whose PO lines a goods receipt received against.
pub async fn work_orders_of_receipt<C: ConnectionTrait>(db: &C, goods_receipt_id: i64) -> AppResult<Vec<i64>> {
    let rows = db
        .query_all(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT DISTINCT pol.demand_source_id AS wo_id
             FROM goods_receipt_lines grl
             JOIN purchase_order_lines pol ON pol.id = grl.po_line_id
             WHERE grl.goods_receipt_id = ? AND pol.demand_source_type = 'WORK_ORDER'
               AND pol.demand_source_id IS NOT NULL",
            [goods_receipt_id.into()],
        ))
        .await?;
    rows.iter().map(|r| decode(r, "wo_id")).collect()
}

/// Late costs booked on a settlement (shown on the OT cost panel).
pub async fn late_cost_total<C: ConnectionTrait>(db: &C, settlement_sync_id: &str) -> AppResult<f64> {
    let prefix = format!("{settlement_sync_id}:late:");
    let row = db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT COALESCE(SUM(amount_base), 0.0) AS total FROM budget_actuals
             WHERE source_type = ? AND posting_status = 'posted' AND substr(source_id, 1, ?) = ?",
            [
                SETTLEMENT_LATE_SOURCE_TYPE.into(),
                (prefix.chars().count() as i64).into(),
                prefix.into(),
            ],
        ))
        .await?;
    Ok(match row {
        Some(r) => round_money(decode(&r, "total")?),
        None => 0.0,
    })
}

/// What a catch-up did, shown to the person who ran it.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct LateCostCatchUp {
    /// Settled OTs on which a late cost was booked.
    pub work_orders_booked: i64,
    /// OTs whose settlement is pending and whose stored total was brought up to date, nothing booked.
    pub work_orders_refreshed: i64,
    /// Settled OTs whose late costs still wait because the budget cannot take them now.
    pub not_booked: Option<LateCostsNotBooked>,
}

/// Late costs a catch-up had to leave, and why. Late costs are booked on the day of the catch-up, so
/// the budget year and the reason are the same for every OT of one run.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct LateCostsNotBooked {
    pub work_orders: i64,
    /// [`PENDING_NO_BUDGET_VERSION`], [`PENDING_CURRENCY_MISMATCH`] or [`PENDING_PERIOD_CLOSED`].
    pub reason: &'static str,
    /// Fiscal year whose budget has to be put right.
    pub fiscal_year: i64,
}

/// Catch-up for every settled OT: books the late costs not yet booked, and brings the stored figures
/// of the pending ones up to date (see [`post_late_costs`]).
pub async fn post_all_late_costs<C: ConnectionTrait>(db: &C, actor_id: i64) -> AppResult<LateCostCatchUp> {
    post_all_late_costs_except(db, actor_id, &std::collections::BTreeSet::new()).await
}

/// [`post_all_late_costs`] leaving out the OTs in `waiting` (their received cost documents still
/// wait here, [`LateCostWaits`]): booked by a later catch-up once those documents are applied.
pub async fn post_all_late_costs_except<C: ConnectionTrait>(
    db: &C,
    actor_id: i64,
    waiting: &std::collections::BTreeSet<i64>,
) -> AppResult<LateCostCatchUp> {
    let rows = db
        .query_all(Statement::from_string(
            DbBackend::Sqlite,
            "SELECT DISTINCT work_order_id FROM wo_cost_settlements WHERE status IN ('posted', 'pending')".to_string(),
        ))
        .await?;
    let mut done = LateCostCatchUp::default();
    for r in rows {
        let wo_id: i64 = decode(&r, "work_order_id")?;
        if waiting.contains(&wo_id) {
            continue;
        }
        match refresh_pending_costs(db, wo_id, actor_id).await? {
            Some(true) => done.work_orders_refreshed += 1,
            Some(false) => {}
            None => match book_late_costs(db, wo_id, actor_id).await? {
                LateCostBooking::Booked(amount) if amount.abs() >= 0.005 => done.work_orders_booked += 1,
                LateCostBooking::Booked(_) => {}
                LateCostBooking::NotBookable { reason, fiscal_year } => {
                    done.not_booked
                        .get_or_insert(LateCostsNotBooked {
                            work_orders: 0,
                            reason,
                            fiscal_year,
                        })
                        .work_orders += 1;
                }
            },
        }
    }
    Ok(done)
}

/// Period a reversal lands in: the first open month of the settlement's fiscal year from today
/// (else the latest earlier open month); when that whole year is closed, the first open month of
/// the current fiscal year in its posting version (prior-year correction booked now, as in
/// accounting practice). None only when no open month exists in either year.
async fn reversal_target<C: ConnectionTrait>(
    db: &C,
    settlement_fy: i64,
    settlement_version: i64,
) -> AppResult<Option<(i64, i64)>> {
    let (this_year, this_month) = fiscal::current_period(fiscal::fiscal_start_month(db).await?);
    let from_month = match this_year.cmp(&settlement_fy) {
        std::cmp::Ordering::Equal => this_month,
        std::cmp::Ordering::Greater => 12,
        std::cmp::Ordering::Less => 1,
    };
    if let Some(m) = periods::first_open_month_from(db, settlement_fy, from_month).await? {
        return Ok(Some((settlement_version, m)));
    }
    for m in (1..from_month).rev() {
        if periods::is_period_open(db, settlement_fy, m).await? {
            return Ok(Some((settlement_version, m)));
        }
    }
    if this_year != settlement_fy {
        if let Some((version_id, _)) = posting_budget_version(db, this_year).await? {
            if let Some(m) = periods::first_open_month_from(db, this_year, this_month).await? {
                return Ok(Some((version_id, m)));
            }
        }
    }
    Ok(None)
}

/// Reopen hook: undoes the OT's active settlement. Posted actuals (settlement and late costs) get
/// a negated `reversed` row in an open month (see [`reversal_target`]); the originals are marked
/// `reversed`. Nothing to undo (OT reopened from completed, or never settled) is not an error.
pub async fn reverse_work_order_settlement<C: ConnectionTrait>(
    db: &C,
    wo_id: i64,
    actor_id: i64,
    reason: &str,
) -> AppResult<Option<WoCostSettlement>> {
    let Some(active) = active_settlement(db, wo_id).await? else {
        return Ok(None);
    };
    let now = now_text();
    if active.status == "posted" {
        let (Some(fiscal_year), Some(version)) = (active.fiscal_year, active.budget_version_id) else {
            return Err(AppError::Internal(anyhow::anyhow!(
                "posted settlement without placement"
            )));
        };
        let Some((target_version, target_month)) = reversal_target(db, fiscal_year, version).await? else {
            return Err(AppError::ValidationFailed(vec![format!(
                "GATE_FIN_REVERSAL_NO_OPEN_PERIOD: every budget period of {fiscal_year} and of the current year is closed"
            )]));
        };
        let prefix = format!("{}:", active.entity_sync_id);
        let originals = db
            .query_all(Statement::from_sql_and_values(
                DbBackend::Sqlite,
                "SELECT id, cost_center_id, budget_bucket, amount_source, source_currency,
                        amount_base, base_currency, source_id, work_order_id, equipment_id, rate_card_lane
                 FROM budget_actuals
                 WHERE source_type IN (?, ?) AND work_order_id = ? AND posting_status = 'posted'
                   AND substr(source_id, 1, ?) = ?",
                [
                    SETTLEMENT_SOURCE_TYPE.into(),
                    SETTLEMENT_LATE_SOURCE_TYPE.into(),
                    wo_id.into(),
                    (prefix.chars().count() as i64).into(),
                    prefix.clone().into(),
                ],
            ))
            .await?;
        for row in originals {
            let id: i64 = decode(&row, "id")?;
            let source_id: String = decode(&row, "source_id")?;
            let reversal_source = format!("REV-{source_id}");
            db.execute(Statement::from_sql_and_values(
                DbBackend::Sqlite,
                "INSERT OR IGNORE INTO budget_actuals
                    (entity_sync_id, budget_version_id, cost_center_id, period_month, budget_bucket,
                     amount_source, source_currency, amount_base, base_currency, source_type, source_id,
                     work_order_id, equipment_id, posting_status, posted_at, posted_by_id,
                     reversal_of_actual_id, reversal_reason, rate_card_lane, event_at, row_version,
                     created_at, updated_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'reversed', ?, ?, ?, ?, ?, ?, 1, ?, ?)",
                [
                    actual_sync_id(&reversal_source).into(),
                    target_version.into(),
                    decode::<i64>(&row, "cost_center_id")?.into(),
                    target_month.into(),
                    decode::<String>(&row, "budget_bucket")?.into(),
                    (-decode::<f64>(&row, "amount_source")?).into(),
                    decode::<String>(&row, "source_currency")?.into(),
                    (-decode::<f64>(&row, "amount_base")?).into(),
                    decode::<String>(&row, "base_currency")?.into(),
                    SETTLEMENT_SOURCE_TYPE.into(),
                    reversal_source.into(),
                    decode::<Option<i64>>(&row, "work_order_id")?.into(),
                    decode::<Option<i64>>(&row, "equipment_id")?.into(),
                    now.clone().into(),
                    actor_id.into(),
                    id.into(),
                    reason.to_string().into(),
                    decode::<Option<String>>(&row, "rate_card_lane")?.into(),
                    now.clone().into(),
                    now.clone().into(),
                    now.clone().into(),
                ],
            ))
            .await?;
            db.execute(Statement::from_sql_and_values(
                DbBackend::Sqlite,
                "UPDATE budget_actuals SET posting_status = 'reversed', reversal_reason = ?,
                        row_version = row_version + 1, updated_at = ?
                 WHERE id = ?",
                [reason.to_string().into(), now.clone().into(), id.into()],
            ))
            .await?;
        }
    }
    db.execute(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        "UPDATE wo_cost_settlements SET status = 'reversed', reversed_at = ?, reversed_by_id = ?,
                reversal_reason = ?, row_version = row_version + 1, updated_at = ?
         WHERE id = ?",
        [
            now.clone().into(),
            actor_id.into(),
            reason.to_string().into(),
            now.into(),
            active.id.into(),
        ],
    ))
    .await?;
    Ok(Some(get_settlement(db, active.id).await?))
}

/// Everything the OT cost panel shows: the live breakdown and the settlement history.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WoCostView {
    pub breakdown: WoCostBreakdown,
    pub settlements: Vec<WoCostSettlement>,
    /// Late costs booked on the active settlement (receipts, issues, returns after the close).
    pub late_cost_total: f64,
    /// True when the per-person labour lines (names, hourly rates) were withheld: they need
    /// `fin.view`; the labour totals stay visible.
    pub labor_lines_hidden: bool,
    /// Number of labour entries, counted before the lines are withheld.
    pub labor_line_count: usize,
}

pub async fn get_wo_cost_view<C: ConnectionTrait>(db: &C, wo_id: i64, show_labor_lines: bool) -> AppResult<WoCostView> {
    let mut breakdown = compute_wo_cost_breakdown(db, wo_id).await?;
    let labor_line_count = breakdown.labor_lines.len();
    let labor_lines_hidden = !show_labor_lines && labor_line_count > 0;
    if !show_labor_lines {
        breakdown.labor_lines.clear();
    }
    let late_cost_total = match active_settlement(db, wo_id).await? {
        Some(active) if active.status == "posted" => late_cost_total(db, &active.entity_sync_id).await?,
        _ => 0.0,
    };
    Ok(WoCostView {
        breakdown,
        settlements: list_wo_settlements(
            db,
            WoSettlementFilter {
                work_order_id: Some(wo_id),
                limit: Some(50),
                ..WoSettlementFilter::default()
            },
        )
        .await?,
        late_cost_total,
        labor_lines_hidden,
        labor_line_count,
    })
}
