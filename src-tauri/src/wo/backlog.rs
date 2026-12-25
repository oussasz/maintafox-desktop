//! Backlog heatmap (PRD §6.5): planned workload per day against crew capacity, plus the work
//! that is not on the calendar (unscheduled, overdue) and the work that is blocked, by delay
//! reason category.
//!
//! - Planned load of a day: open work orders whose `planned_start` falls on that day, summed on
//!   `expected_duration_hours`. Orders without an estimate are counted separately (never as 0 h).
//! - Capacity of a day: for every active crew, the hours its members' Classes horaires give for
//!   work orders that day plus the planner's overtime ceiling (`personnel::capacity`, the same
//!   figure planning books against). Without any crew working to a schedule in the period the
//!   capacity is unknown (`None`) and no day is called overloaded.
//! - Blocked work: orders on hold, grouped by the semantic tag of their open delay reason.

use std::collections::BTreeMap;

use chrono::{Duration, NaiveDate};
use sea_orm::{ConnectionTrait, DbBackend, Statement};
use serde::{Deserialize, Serialize};

use crate::errors::{AppError, AppResult};
use crate::pm::due_day::PmDays;

// ── The two "open work order" rules (owner decision: keep both, name them) ──────────────────
//
// - "Open (work to do)" ([`RULE_OPEN_WORK_TO_DO`]): status in [`OPEN_STATUS_SQL`] — draft to on
//   hold, the work still ahead. Home, backlog, OT lists, asset figures, workload.
// - "Not yet closed" ([`RULE_NOT_YET_CLOSED`]): status not in [`CLOSED_STATUS_SQL`] — also counts
//   the completed OTs waiting for close-out. Reports and the analytics as-of counts.
//
// Every SQL predicate on an OT's open state uses one of the two lists (`{alias}.code IN
// {OPEN_STATUS_SQL}` / `{alias}.code NOT IN {CLOSED_STATUS_SQL}`); none is written by hand.

/// [`OPEN_STATUS_SQL`] as a literal, for `concat!` in `const` SQL.
#[macro_export]
macro_rules! wo_open_statuses_sql {
    () => {
        "('draft', 'planning', 'ready', 'in_progress', 'on_hold')"
    };
}

/// [`CLOSED_STATUS_SQL`] as a literal, for `concat!` in `const` SQL.
#[macro_export]
macro_rules! wo_closed_statuses_sql {
    () => {
        "('closed', 'cancelled')"
    };
}

/// Statuses whose work is still ahead (not finished, not abandoned): "Open (work to do)".
pub const OPEN_STATUS_SQL: &str = wo_open_statuses_sql!();

/// Statuses that end an OT (closed or cancelled). Not in this list = "Not yet closed".
pub const CLOSED_STATUS_SQL: &str = wo_closed_statuses_sql!();

/// SQL predicate (status alias `s`): the OT is not yet closed ([`CLOSED_STATUS_SQL`]).
pub const NOT_CLOSED_SQL: &str = concat!("(s.code NOT IN ", wo_closed_statuses_sql!(), ")");

/// Rule code of a figure counting "Open (work to do)" OTs ([`OPEN_STATUS_SQL`]).
pub const RULE_OPEN_WORK_TO_DO: &str = "open_work_to_do";

/// Upper bounds (whole days since creation, inclusive) of the ageing buckets of open OTs:
/// 0–7, 8–30, 31–90; older is "> 90" (KPI-071). Every ageing chart uses these bounds.
pub const WO_AGE_BUCKET_MAX_DAYS: [i64; 3] = [7, 30, 90];
/// Rule code of a figure counting "Not yet closed" OTs ([`NOT_CLOSED_SQL`]).
pub const RULE_NOT_YET_CLOSED: &str = "not_yet_closed";

/// SQL expression (alias `wo`): the day an order is due, NULL without one. An order made from a
/// plan date is due on the last day that date can be met (`pm::due_day`); any other on the PC's day
/// of its planned end, or of its planned start when it has no end.
pub fn wo_due_day_sql() -> String {
    wo_due_day_in("localtime")
}

/// [`wo_due_day_sql`] on the days of `zone`, a SQLite date modifier.
pub(crate) fn wo_due_day_in(zone: &str) -> String {
    format!(
        "COALESCE({}, date(COALESCE(wo.planned_end, wo.planned_start), '{zone}'))",
        crate::pm::due_day::wo_plan_day_in(zone)
    )
}

/// SQL predicate (alias `wo`; `status` is the alias of its status row): an OT whose work is still
/// ahead ([`OPEN_STATUS_SQL`]) and whose due day ([`wo_due_day_sql`]) is before `today`, a SQL date.
/// Never NULL. The one "overdue" rule of work orders, so overdue is part of open: late from the day
/// after the due day, as for PM dates.
pub fn wo_late_sql(status: &str, today: &str) -> String {
    format!(
        "({status}.code IN {OPEN_STATUS_SQL} AND IFNULL({} < {today}, 0))",
        wo_due_day_sql()
    )
}

/// [`wo_late_sql`] for a status joined as `s`; one bind: the instant judged (RFC 3339).
pub fn wo_overdue_sql() -> String {
    wo_late_sql("s", "date(?, 'localtime')")
}

pub const MAX_WEEKS: i64 = 12;

#[derive(Debug, Clone, Deserialize)]
pub struct WoBacklogHeatmapInput {
    /// First day (`YYYY-MM-DD`); today when omitted.
    #[serde(default)]
    pub start_date: Option<String>,
    /// Number of weeks shown (1..=12).
    pub weeks: i64,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct BacklogDay {
    pub date: String,
    pub planned_hours: f64,
    pub wo_count: i64,
    /// Orders planned that day without an estimated duration.
    pub unestimated_count: i64,
    pub capacity_hours: Option<f64>,
    pub overloaded: bool,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct BacklogBucket {
    pub wo_count: i64,
    pub estimated_hours: f64,
    pub unestimated_count: i64,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct BlockedCategory {
    /// Delay reason semantic tag (`parts`, `permit`, `shutdown`, …); `unknown` when the hold has
    /// no open delay segment.
    pub category: String,
    pub wo_count: i64,
    /// Hours on hold so far, summed over the orders.
    pub waiting_hours: f64,
}

#[derive(Debug, Clone, Serialize)]
pub struct WoBacklogHeatmap {
    pub start_date: String,
    pub days: Vec<BacklogDay>,
    pub capacity_configured: bool,
    pub unscheduled: BacklogBucket,
    pub overdue: BacklogBucket,
    pub blocked: Vec<BlockedCategory>,
}

fn decode_err(field: &str, err: impl std::fmt::Display) -> AppError {
    AppError::SyncError(format!("backlog heatmap decode '{field}': {err}"))
}

async fn bucket(
    db: &impl ConnectionTrait,
    where_clause: &str,
    values: Vec<sea_orm::Value>,
) -> AppResult<BacklogBucket> {
    let row = db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            format!(
                "SELECT COUNT(*) AS n, COALESCE(SUM(wo.expected_duration_hours), 0.0) AS h, \
                 SUM(CASE WHEN wo.expected_duration_hours IS NULL THEN 1 ELSE 0 END) AS u \
                 FROM work_orders wo JOIN work_order_statuses s ON s.id = wo.status_id \
                 WHERE s.code IN {OPEN_STATUS_SQL} AND {where_clause}"
            ),
            values,
        ))
        .await?
        .ok_or_else(|| AppError::Internal(anyhow::anyhow!("backlog bucket")))?;
    Ok(BacklogBucket {
        wo_count: row.try_get("", "n").map_err(|e| decode_err("n", e))?,
        estimated_hours: row.try_get("", "h").map_err(|e| decode_err("h", e))?,
        unestimated_count: row
            .try_get::<Option<i64>>("", "u")
            .map_err(|e| decode_err("u", e))?
            .unwrap_or(0),
    })
}

/// Capacity of each day: the sum over the active crews of their capacity (`personnel::capacity`).
/// `teams_scope` limits the crews to the reader's sites (on `teams.primary_node_id`): a site user
/// compares their sites' planned load with their sites' crews, never with the whole plant's.
async fn capacity_by_day(
    db: &impl ConnectionTrait,
    days: &[NaiveDate],
    teams_scope: &super::access::ScopeSql,
) -> AppResult<Option<BTreeMap<String, f64>>> {
    let (Some(first), Some(last)) = (days.iter().min(), days.iter().max()) else {
        return Ok(None);
    };
    let teams: Vec<i64> = db
        .query_all(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            format!(
                "SELECT id FROM teams WHERE status = 'active' AND deleted_at IS NULL AND ({}) ORDER BY id",
                teams_scope.predicate
            ),
            teams_scope.binds.clone(),
        ))
        .await?
        .iter()
        .map(|r| r.try_get::<i64>("", "id").map_err(|e| decode_err("id", e)))
        .collect::<AppResult<_>>()?;
    if teams.is_empty() {
        return Ok(None);
    }
    let mut out: BTreeMap<String, f64> = days.iter().map(|d| (d.format("%Y-%m-%d").to_string(), 0.0)).collect();
    // Without any crew working to a schedule in the period, capacity is unknown: no day is called
    // overloaded (an upgraded database whose people have no Classe horaire yet).
    let mut any_schedule = false;
    for team in teams {
        for day in crate::personnel::capacity::team_capacity_span(db, team, *first, *last).await? {
            any_schedule |= day.basis == "roster";
            if let Some(total) = out.get_mut(&day.day) {
                *total += day.available_hours + day.rule_overtime_hours.unwrap_or(0.0);
            }
        }
    }
    Ok(any_schedule.then_some(out))
}

pub async fn get_wo_backlog_heatmap(
    db: &impl ConnectionTrait,
    input: WoBacklogHeatmapInput,
) -> AppResult<WoBacklogHeatmap> {
    get_wo_backlog_heatmap_in_scope(db, input, &crate::auth::scope::AccessScope::Everywhere).await
}

/// [`get_wo_backlog_heatmap`] over the reader's scope (where they hold `ot.view`): the work
/// orders of their sites (`wo.entity_id`) and the crews of their sites (`teams.primary_node_id`).
/// Plant-wide: every work order and every crew, as before.
pub async fn get_wo_backlog_heatmap_in_scope(
    db: &impl ConnectionTrait,
    input: WoBacklogHeatmapInput,
    scope: &crate::auth::scope::AccessScope,
) -> AppResult<WoBacklogHeatmap> {
    heatmap_on(db, input, scope, &PmDays::at(crate::clock::now())).await
}

/// The heatmap on the days of `calendar`: a planned start counts on the PC's day.
async fn heatmap_on(
    db: &impl ConnectionTrait,
    input: WoBacklogHeatmapInput,
    scope: &crate::auth::scope::AccessScope,
    calendar: &PmDays,
) -> AppResult<WoBacklogHeatmap> {
    let wo_scope = super::access::ScopeSql::of(scope);
    let teams_scope = super::access::ScopeSql::on(scope, "teams.primary_node_id");
    let with_scope = |own: Vec<sea_orm::Value>| -> Vec<sea_orm::Value> {
        let mut values = own;
        values.extend(wo_scope.binds.iter().cloned());
        values
    };
    if !(1..=MAX_WEEKS).contains(&input.weeks) {
        return Err(AppError::ValidationFailed(vec![format!(
            "GATE_WO_BACKLOG_WEEKS_RANGE:max={MAX_WEEKS}: weeks must be between 1 and {MAX_WEEKS}."
        )]));
    }
    let start = match input.start_date.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(raw) => NaiveDate::parse_from_str(raw, "%Y-%m-%d").map_err(|_| {
            AppError::ValidationFailed(vec!["GATE_WO_BACKLOG_START_DATE: start_date must be YYYY-MM-DD.".into()])
        })?,
        None => calendar.today(),
    };
    let days: Vec<NaiveDate> = (0..input.weeks * 7).map(|i| start + Duration::days(i)).collect();
    let end = start + Duration::days(input.weeks * 7);

    let planned_day = calendar.day_sql("wo.planned_start");
    let planned = db
        .query_all(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            format!(
                "SELECT {planned_day} AS d, COUNT(*) AS n, \
                 COALESCE(SUM(wo.expected_duration_hours), 0.0) AS h, \
                 SUM(CASE WHEN wo.expected_duration_hours IS NULL THEN 1 ELSE 0 END) AS u \
                 FROM work_orders wo JOIN work_order_statuses s ON s.id = wo.status_id \
                 WHERE s.code IN {OPEN_STATUS_SQL} AND wo.planned_start IS NOT NULL \
                   AND {planned_day} >= ? AND {planned_day} < ? \
                   AND ({scope_pred}) \
                 GROUP BY {planned_day}",
                scope_pred = wo_scope.predicate
            ),
            with_scope(vec![
                start.format("%Y-%m-%d").to_string().into(),
                end.format("%Y-%m-%d").to_string().into(),
            ]),
        ))
        .await?;
    let mut by_day: BTreeMap<String, (i64, f64, i64)> = BTreeMap::new();
    for r in &planned {
        let d: String = r.try_get("", "d").map_err(|e| decode_err("d", e))?;
        let n: i64 = r.try_get("", "n").map_err(|e| decode_err("n", e))?;
        let h: f64 = r.try_get("", "h").map_err(|e| decode_err("h", e))?;
        let u: Option<i64> = r.try_get("", "u").map_err(|e| decode_err("u", e))?;
        by_day.insert(d, (n, h, u.unwrap_or(0)));
    }
    let capacity = capacity_by_day(db, &days, &teams_scope).await?;
    let out_days = days
        .iter()
        .map(|d| {
            let key = d.format("%Y-%m-%d").to_string();
            let (n, h, u) = by_day.get(&key).copied().unwrap_or((0, 0.0, 0));
            let cap = capacity.as_ref().and_then(|c| c.get(&key).copied());
            BacklogDay {
                overloaded: cap.is_some_and(|c| h > c),
                date: key,
                planned_hours: h,
                wo_count: n,
                unestimated_count: u,
                capacity_hours: cap,
            }
        })
        .collect();

    let now = crate::clock::now().to_rfc3339();
    // The scope predicate closes each bucket's WHERE: its binds follow the bucket's own.
    let unscheduled = bucket(
        db,
        &format!(
            "wo.planned_start IS NULL AND s.code IN ('draft', 'planning', 'ready') AND ({})",
            wo_scope.predicate
        ),
        with_scope(vec![]),
    )
    .await?;
    let overdue = bucket(
        db,
        &format!("{} AND ({})", wo_overdue_sql(), wo_scope.predicate),
        with_scope(vec![now.clone().into()]),
    )
    .await?;

    // The `now` bind (SELECT) comes before the scope's (WHERE).
    let blocked_rows = db
        .query_all(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            format!(
                "SELECT COALESCE(rv.semantic_tag, 'unknown') AS category, COUNT(DISTINCT wo.id) AS n, \
                 COALESCE(SUM((julianday(?) - julianday(ds.started_at)) * 24.0), 0.0) AS h \
                 FROM work_orders wo \
                 JOIN work_order_statuses s ON s.id = wo.status_id \
                 LEFT JOIN work_order_delay_segments ds ON ds.work_order_id = wo.id AND ds.ended_at IS NULL \
                 LEFT JOIN reference_values rv ON rv.id = ds.delay_reason_id \
                 WHERE s.code = 'on_hold' AND ({}) \
                 GROUP BY COALESCE(rv.semantic_tag, 'unknown') \
                 ORDER BY n DESC, category",
                wo_scope.predicate
            ),
            with_scope(vec![now.into()]),
        ))
        .await?;
    let mut blocked = Vec::with_capacity(blocked_rows.len());
    for r in &blocked_rows {
        blocked.push(BlockedCategory {
            category: r.try_get("", "category").map_err(|e| decode_err("category", e))?,
            wo_count: r.try_get("", "n").map_err(|e| decode_err("n", e))?,
            waiting_hours: r.try_get("", "h").map_err(|e| decode_err("h", e))?,
        });
    }

    Ok(WoBacklogHeatmap {
        start_date: start.format("%Y-%m-%d").to_string(),
        days: out_days,
        capacity_configured: capacity.is_some(),
        unscheduled,
        overdue,
        blocked,
    })
}

#[cfg(test)]
mod local_day_tests {
    use sea_orm::{ConnectionTrait, DbBackend, Statement};

    use super::{heatmap_on, PmDays, WoBacklogHeatmapInput};

    #[tokio::test]
    async fn a_start_planned_just_after_local_midnight_counts_on_that_day() {
        let db = crate::db::test_db::seeded().await;
        db.execute(Statement::from_string(
            DbBackend::Sqlite,
            "INSERT INTO work_orders (entity_sync_id, code, type_id, status_id, title, planned_start, row_version, \
             created_at, updated_at) SELECT 'bl-midnight', 'WO-MIDNIGHT', (SELECT v.id FROM reference_values v \
             JOIN reference_sets s ON s.id = v.set_id JOIN reference_domains d ON d.id = s.domain_id \
             WHERE d.code = 'WORK.ORDER_TYPES' AND v.code = 'corrective'), \
             (SELECT id FROM work_order_statuses WHERE code = 'ready'), 'Midnight', '2026-06-09T23:30:00Z', 1, \
             '2026-06-01T00:00:00Z', '2026-06-01T00:00:00Z'"
                .to_string(),
        ))
        .await
        .expect("order");
        let at = chrono::DateTime::parse_from_rfc3339("2026-06-09T23:45:00Z")
            .expect("now")
            .with_timezone(&chrono::Utc);
        for (seconds, today, counted) in [(3600, "2026-06-10", 1), (0, "2026-06-09", 1), (-18000, "2026-06-09", 1)] {
            let offset = chrono::FixedOffset::east_opt(seconds).expect("offset");
            let map = heatmap_on(
                &db,
                WoBacklogHeatmapInput {
                    start_date: None,
                    weeks: 1,
                },
                &crate::auth::scope::AccessScope::Everywhere,
                &PmDays::at_offset(at, offset),
            )
            .await
            .expect("heatmap");
            assert_eq!(map.days[0].date, today, "offset {seconds}");
            assert_eq!(map.days[0].wo_count, counted, "offset {seconds}");
        }
    }
}
