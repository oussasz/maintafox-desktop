//! Point-in-time ("as of") counts used for KPI values and their baselines.
//!
//! A trend compares the same measure at two instants: the value now and the value at the start of
//! the window (now − horizon). Each function below evaluates its measure at an arbitrary instant
//! from the records' own lifecycle timestamps, so `f(now)` and `f(now − horizon)` are the same
//! formula — never "currently open records created before X", which can only ever be smaller.
//!
//! Lifecycle timestamps used (a terminal record without its timestamp ends at `updated_at`, the
//! last time the row changed, so `f(now)` always equals the status-based count):
//! - DI: open from `submitted_at` until `closed_at` / `converted_at` / `declined_at` / `archived_at`.
//! - WO: open from `created_at` until `closed_at` / `cancelled_at`; "not yet done" (backlog) also
//!   ends at `mechanically_completed_at`. In-progress state comes from `wo_state_transition_log`.
//! - PM occurrence: pending from `created_at` until its transition to completed / cancelled / missed
//!   (`pm_occurrence_transitions.transitioned_at`).
//! - Asset: exists from `created_at` until `deleted_at`.

use chrono::{DateTime, Duration, SecondsFormat, Utc};
use sea_orm::{ConnectionTrait, DatabaseConnection, DbBackend, Statement, TryGetable, Value};

use crate::errors::{AppError, AppResult};
use crate::pm::due_day::PmDays;

/// RFC 3339 UTC with a `Z` suffix — the format SQLite `datetime()` parses.
pub fn instant(at: DateTime<Utc>) -> String {
    at.to_rfc3339_opts(SecondsFormat::Secs, true)
}

/// The instant `days` before `at`.
pub fn days_before(at: DateTime<Utc>, days: i64) -> DateTime<Utc> {
    at - Duration::days(days)
}

/// SQL expression: when the DI stopped being open (NULL while open). Open is the DI module's
/// definition (`di::stats::OPEN_SQL`: not in a terminal status and not turned into a work order;
/// one terminal list, `di_terminal_statuses_sql!`), so at `now` the count is the DI page's: it
/// ends at the earlier of the conversion and the closing.
const DI_END: &str = concat!(
    "CASE WHEN ir.status IN ",
    crate::di_terminal_statuses_sql!(),
    " AND ir.converted_at IS NOT NULL THEN MIN(datetime(ir.converted_at), \
     datetime(COALESCE(ir.closed_at, ir.declined_at, ir.archived_at, ir.updated_at))) \
     WHEN ir.status IN ",
    crate::di_terminal_statuses_sql!(),
    " THEN COALESCE(ir.closed_at, ir.declined_at, ir.archived_at, ir.updated_at) \
     WHEN ir.converted_at IS NOT NULL THEN ir.converted_at END"
);

/// SQL expression: when the WO stopped being "not yet closed" (`wo::backlog::CLOSED_STATUS_SQL`).
const WO_END_OPEN: &str = concat!(
    "CASE WHEN s.code IN ",
    crate::wo_closed_statuses_sql!(),
    " THEN COALESCE(wo.closed_at, wo.cancelled_at, wo.updated_at) END"
);

/// SQL expression: when the WO stopped being "open (work to do)" (`wo::backlog::OPEN_STATUS_SQL`):
/// its work was done or dropped.
const WO_END_WORK: &str = concat!(
    "CASE WHEN s.code NOT IN ",
    crate::wo_open_statuses_sql!(),
    " THEN COALESCE(wo.mechanically_completed_at, wo.closed_at, wo.cancelled_at, wo.updated_at) END"
);

/// SQL expression: when the PM occurrence was completed / cancelled / missed.
const PM_END: &str = "CASE WHEN po.status IN ('completed','cancelled','missed') THEN COALESCE(\
(SELECT MAX(t.transitioned_at) FROM pm_occurrence_transitions t \
 WHERE t.pm_occurrence_id = po.id AND t.to_status = po.status), po.updated_at) END";

/// `pm::due_day::PM_WORK_FINISHED_SQL` as it stood at a past instant (two binds, both that
/// instant): the order's work was done by then and the order not yet closed.
fn pm_work_finished_at_sql() -> &'static str {
    concat!(
        "EXISTS (SELECT 1 FROM work_orders fw JOIN work_order_statuses fs ON fs.id = fw.status_id \
         WHERE fw.id = po.linked_work_order_id AND fs.code <> 'cancelled' AND fs.code NOT IN ",
        crate::wo_open_statuses_sql!(),
        " AND datetime(COALESCE(fw.mechanically_completed_at, fw.updated_at)) <= datetime(?) \
         AND (fw.closed_at IS NULL OR datetime(fw.closed_at) > datetime(?)))"
    )
}

/// `COUNT(*) AS cnt` — a missing row or an unreadable count is an error, never 0.
async fn count(db: &DatabaseConnection, sql: &str, binds: Vec<Value>) -> AppResult<i64> {
    let row = db
        .query_one(Statement::from_sql_and_values(DbBackend::Sqlite, sql, binds))
        .await?
        .ok_or_else(|| AppError::Internal(anyhow::anyhow!("as-of count returned no row")))?;
    i64::try_get(&row, "", "cnt").map_err(|e| AppError::Internal(anyhow::anyhow!("as-of count decode: {e:?}")))
}

/// `COALESCE(SUM(…), 0) AS total` — a missing row or an unreadable total is an error, never 0.
/// SQLite types the sum `INTEGER` when every term (or the `0` fallback) is an integer.
async fn total(db: &DatabaseConnection, sql: &str, binds: Vec<Value>) -> AppResult<f64> {
    let row = db
        .query_one(Statement::from_sql_and_values(DbBackend::Sqlite, sql, binds))
        .await?
        .ok_or_else(|| AppError::Internal(anyhow::anyhow!("as-of total returned no row")))?;
    f64::try_get(&row, "", "total")
        .or_else(|_| i64::try_get(&row, "", "total").map(|v| v as f64))
        .map_err(|e| AppError::Internal(anyhow::anyhow!("as-of total decode: {e:?}")))
}

/// Intervention requests open at `at`. With `waiting_days`, only those submitted at least that many
/// days before `at` (the "waiting too long" measure).
pub async fn di_open_at(
    db: &DatabaseConnection,
    at: DateTime<Utc>,
    waiting_days: Option<i64>,
    org: Option<i64>,
) -> AppResult<i64> {
    let at_s = instant(at);
    let submitted_before = instant(days_before(at, waiting_days.unwrap_or(0)));
    let sql = format!(
        "SELECT COUNT(*) AS cnt FROM intervention_requests ir \
         WHERE datetime(COALESCE(ir.submitted_at, ir.created_at)) <= datetime(?) \
           AND ({DI_END} IS NULL OR datetime({DI_END}) > datetime(?)) \
           AND (? IS NULL OR ir.org_node_id IN (SELECT d.id FROM org_nodes d JOIN org_nodes a ON d.ancestor_path LIKE a.ancestor_path || '%' WHERE a.id = ?))"
    );
    count(
        db,
        &sql,
        vec![submitted_before.into(), at_s.into(), org.into(), org.into()],
    )
    .await
}

/// Work orders "not yet closed" at `at` (`wo::backlog::RULE_NOT_YET_CLOSED`): at now, the
/// `wo::backlog::NOT_CLOSED_SQL` count (the OT list's `not_closed_only` filter).
pub async fn wo_open_at(db: &DatabaseConnection, at: DateTime<Utc>, org: Option<i64>) -> AppResult<i64> {
    let at_s = instant(at);
    let sql = format!(
        "SELECT COUNT(*) AS cnt FROM work_orders wo JOIN work_order_statuses s ON s.id = wo.status_id \
         WHERE datetime(wo.created_at) <= datetime(?) \
           AND ({WO_END_OPEN} IS NULL OR datetime({WO_END_OPEN}) > datetime(?)) \
           AND (? IS NULL OR wo.entity_id IN (SELECT d.id FROM org_nodes d JOIN org_nodes a ON d.ancestor_path LIKE a.ancestor_path || '%' WHERE a.id = ?))"
    );
    count(db, &sql, vec![at_s.clone().into(), at_s.into(), org.into(), org.into()]).await
}

/// Work orders whose work was not done at `at` (not yet completed, closed or cancelled) and whose
/// due day (`wo::backlog::wo_due_day_sql`) was already past — at now, `wo::backlog::wo_late_sql`
/// (overdue is part of the work still ahead).
pub async fn wo_overdue_at(db: &DatabaseConnection, at: DateTime<Utc>, org: Option<i64>) -> AppResult<i64> {
    let at_s = instant(at);
    let sql = format!(
        "SELECT COUNT(*) AS cnt FROM work_orders wo JOIN work_order_statuses s ON s.id = wo.status_id \
         WHERE datetime(wo.created_at) <= datetime(?) \
           AND ({WO_END_WORK} IS NULL OR datetime({WO_END_WORK}) > datetime(?)) \
           AND (? IS NULL OR wo.entity_id IN (SELECT d.id FROM org_nodes d JOIN org_nodes a ON d.ancestor_path LIKE a.ancestor_path || '%' WHERE a.id = ?)) \
           AND IFNULL({due_day} < date(?, 'localtime'), 0)",
        due_day = crate::wo::backlog::wo_due_day_sql()
    );
    count(
        db,
        &sql,
        vec![
            at_s.clone().into(),
            at_s.clone().into(),
            org.into(),
            org.into(),
            at_s.into(),
        ],
    )
    .await
}

/// Planned hours (`expected_duration_hours`) of work orders whose work was not done at `at`.
pub async fn wo_backlog_hours_at(db: &DatabaseConnection, at: DateTime<Utc>, org: Option<i64>) -> AppResult<f64> {
    let at_s = instant(at);
    let sql = format!(
        "SELECT COALESCE(SUM(COALESCE(wo.expected_duration_hours, 0)), 0) AS total \
         FROM work_orders wo JOIN work_order_statuses s ON s.id = wo.status_id \
         WHERE datetime(wo.created_at) <= datetime(?) \
           AND ({WO_END_WORK} IS NULL OR datetime({WO_END_WORK}) > datetime(?)) \
           AND (? IS NULL OR wo.entity_id IN (SELECT d.id FROM org_nodes d JOIN org_nodes a ON d.ancestor_path LIKE a.ancestor_path || '%' WHERE a.id = ?))"
    );
    total(db, &sql, vec![at_s.clone().into(), at_s.into(), org.into(), org.into()]).await
}

/// Work orders in progress at `at`: the last logged status at or before `at` is `in_progress`.
/// A work order with no transition log at all is read from its current status. The history of a
/// change received and refused here (`wo::execution_actor_sync::HISTORY_REFUSED`) does not count.
pub async fn wo_in_progress_at(db: &DatabaseConnection, at: DateTime<Utc>, org: Option<i64>) -> AppResult<i64> {
    let at_s = instant(at);
    let refused = crate::wo::execution_actor_sync::HISTORY_REFUSED;
    let applied = |log: &str| {
        format!(
            "NOT EXISTS (SELECT 1 FROM sync_inbox i WHERE i.entity_type = 'wo_state_transition_log' \
                AND i.entity_sync_id = {log}.entity_sync_id AND i.apply_status = 'applied' \
                AND i.rejection_code = '{refused}')"
        )
    };
    let (l_applied, l2_applied) = (applied("l"), applied("l2"));
    let sql = format!("SELECT COUNT(*) AS cnt FROM work_orders wo JOIN work_order_statuses s ON s.id = wo.status_id \
         WHERE datetime(wo.created_at) <= datetime(?) \
           AND (? IS NULL OR wo.entity_id IN (SELECT d.id FROM org_nodes d JOIN org_nodes a ON d.ancestor_path LIKE a.ancestor_path || '%' WHERE a.id = ?)) \
           AND COALESCE( \
             (SELECT l.to_status FROM wo_state_transition_log l \
               WHERE l.wo_id = wo.id AND datetime(l.acted_at) <= datetime(?) AND {l_applied} \
               ORDER BY datetime(l.acted_at) DESC, l.id DESC LIMIT 1), \
             CASE WHEN NOT EXISTS (SELECT 1 FROM wo_state_transition_log l2 WHERE l2.wo_id = wo.id AND {l2_applied}) \
                  THEN s.code END \
           ) = 'in_progress'");
    count(db, &sql, vec![at_s.clone().into(), org.into(), org.into(), at_s.into()]).await
}

/// PM occurrences still pending at `at` and already overdue then: past their last day on time
/// (`pm::due_day`) — at now, the PM page's and the home page's "overdue".
pub async fn pm_overdue_at(db: &DatabaseConnection, at: DateTime<Utc>, org: Option<i64>) -> AppResult<i64> {
    pm_overdue_where_at(
        db,
        at,
        "? IS NULL OR e.installed_at_node_id IN (SELECT d.id FROM org_nodes d JOIN org_nodes a ON d.ancestor_path LIKE a.ancestor_path || '%' WHERE a.id = ?)",
        vec![org.into(), org.into()],
    )
    .await
}

/// [`pm_overdue_at`] with the caller's own filter instead of the org filter: `predicate` (SQL
/// written by the caller, never user input; aliases `po` occurrence, `pp` plan, `e` the plan's
/// equipment) is ANDed to the overdue rule and `binds` bind its `?`. The role dashboards count the
/// overdue safety-critical PM of the reader's sites with it (KPI-077), on the same rule.
pub async fn pm_overdue_where_at(
    db: &DatabaseConnection,
    at: DateTime<Utc>,
    predicate: &str,
    binds: Vec<Value>,
) -> AppResult<i64> {
    let at_s = instant(at);
    let late = PmDays::at(at).late_sql();
    let sql = format!(
        "SELECT COUNT(*) AS cnt FROM pm_occurrences po \
         JOIN pm_plans pp ON pp.id = po.pm_plan_id \
         LEFT JOIN equipment e ON e.id = pp.asset_scope_id AND pp.asset_scope_type = 'equipment' \
         WHERE {late} \
           AND datetime(po.created_at) <= datetime(?) \
           AND ({PM_END} IS NULL OR datetime({PM_END}) > datetime(?)) \
           AND NOT {finished} \
           AND ({predicate})",
        finished = pm_work_finished_at_sql(),
    );
    let mut values: Vec<Value> = vec![
        at_s.clone().into(),
        at_s.clone().into(),
        at_s.clone().into(),
        at_s.into(),
    ];
    values.extend(binds);
    count(db, &sql, values).await
}

/// Which due dates a PM "due" count looks at, relative to the instant it is evaluated at.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PmDueWindow {
    /// Due on the PC's day of the instant (`pm::due_day`).
    SameDay,
    /// Due after that day, up to `n` days later.
    NextDays(i64),
}

/// PM occurrences pending at `at` and due in `window` (relative to `at`).
pub async fn pm_due_at(
    db: &DatabaseConnection,
    at: DateTime<Utc>,
    window: PmDueWindow,
    org: Option<i64>,
) -> AppResult<i64> {
    let at_s = instant(at);
    let days = PmDays::at(at);
    let window_sql = match window {
        PmDueWindow::SameDay => days.due_today_sql(),
        PmDueWindow::NextDays(n) => days.due_next_sql(n),
    };
    let sql = format!(
        "SELECT COUNT(*) AS cnt FROM pm_occurrences po          JOIN pm_plans pp ON pp.id = po.pm_plan_id          LEFT JOIN equipment e ON e.id = pp.asset_scope_id AND pp.asset_scope_type = 'equipment'          WHERE {window_sql}            AND datetime(po.created_at) <= datetime(?)            AND ({PM_END} IS NULL OR datetime({PM_END}) > datetime(?))            AND (? IS NULL OR e.installed_at_node_id IN (SELECT d.id FROM org_nodes d JOIN org_nodes a ON d.ancestor_path LIKE a.ancestor_path || '%' WHERE a.id = ?))"
    );
    let binds = vec![at_s.clone().into(), at_s.into(), org.into(), org.into()];
    count(db, &sql, binds).await
}

/// Registered (not deleted) assets at `at`.
pub async fn assets_at(db: &DatabaseConnection, at: DateTime<Utc>, org: Option<i64>) -> AppResult<i64> {
    let at_s = instant(at);
    count(
        db,
        "SELECT COUNT(*) AS cnt FROM equipment e \
         WHERE datetime(e.created_at) <= datetime(?) \
           AND (e.deleted_at IS NULL OR datetime(e.deleted_at) > datetime(?)) \
           AND (? IS NULL OR e.installed_at_node_id IN (SELECT d.id FROM org_nodes d JOIN org_nodes a ON d.ancestor_path LIKE a.ancestor_path || '%' WHERE a.id = ?))",
        vec![at_s.clone().into(), at_s.into(), org.into(), org.into()],
    )
    .await
}
