//! Figures of the "Tableaux de bord" role tabs (F4) that no other projection gives: the monthly
//! work mix (KPI-068), the bad actors (KPI-069), the monthly cost split (KPI-070), the ageing of
//! open work orders (KPI-071), the HSE row (KPI-072 to KPI-077), the repeat-failure share
//! (KPI-078) and the stock-count figures (KPI-079, KPI-080). Definitions: `docs/engineering/KPI_CATALOG.md`.
//!
//! Period: the `period_days` days ending now (`SmrpWindow::last_days`), compared with the period of
//! equal length just before it. Snapshots "à ce jour" (ageing, overdue PM) are counted at now and,
//! for the trend, at the start of the period.
//!
//! Site scope (`docs/SITE_SCOPED_ROLES.md`): each figure is read with the permission that shows its
//! records, on the sites where the reader holds it ([`resolve_scopes`]). "Tous mes sites"
//! (`org_node_id = None`) is the reader's own scope, never the whole plant for a site user; a chosen
//! site narrows every figure to it. A figure whose permission the reader does not hold there is
//! `None`, never 0. Rates are pooled over the rows of the scope (one numerator over one
//! denominator), never averaged per site.

use std::collections::{BTreeMap, BTreeSet, HashMap};

use chrono::{DateTime, Datelike, TimeZone, Utc};
use sea_orm::{ConnectionTrait, DatabaseConnection, DbBackend, QueryResult, Statement, Value};
use serde::{Deserialize, Serialize};

use crate::analytics::as_of::{self, instant};
use crate::analytics::smrp::{SmrpMetric, SmrpRatio, SmrpWindow, WO_MIX_COMPLETED_AT_SQL, WO_MIX_HOURS_SQL};
use crate::assets::criticality::{safety_critical_equipment_sql, RISK_5X5_V1};
use crate::assets::repeat_failures::{repeat_failure_rule, repeat_failure_share_at};
use crate::auth::scope::{ancestor_chain, covers, AccessMap, AccessScope};
use crate::errors::{AppError, AppResult};
use crate::finance::settlement::{SETTLEMENT_LATE_SOURCE_TYPE, SETTLEMENT_SOURCE_TYPE};
use crate::finance::wo_costing::{round_money, BUCKET_LABOR, BUCKET_PARTS, BUCKET_SERVICES};
use crate::rbac::permissions::{EQ_VIEW, FIN_VIEW, INV_VIEW, OT_VIEW, PM_VIEW, PTW_VIEW, RAM_VIEW};
use crate::reliability::study::fleet_kpis::{scope_from_sql, FleetScope, MIN_RATE_WINDOW_DAYS};
use crate::wo::access::{ScopeSql, WO_ANCHOR_SQL};
use crate::wo::backlog::{OPEN_STATUS_SQL, WO_AGE_BUCKET_MAX_DAYS};
use crate::wo::types::MaintenanceNature;

/// The period selector's choices, in days.
pub const ROLE_DASHBOARD_PERIOD_DAYS: [i64; 3] = [30, 90, 365];

/// Rows kept per ranking of the bad actors (KPI-069).
pub const BAD_ACTOR_TOP: usize = 10;

/// The org node an equipment (alias `e`) is read at.
const EQUIPMENT_ANCHOR_SQL: &str = "e.installed_at_node_id";

/// Equipment of a PM occurrence (aliases `po`, `pp`): its own, else the one-equipment plan's
/// (`pm::queries::OCCURRENCE_ASSET`).
const OCCURRENCE_EQUIPMENT_SQL: &str =
    "COALESCE(po.equipment_id, CASE WHEN pp.asset_scope_type = 'equipment' THEN pp.asset_scope_id END)";

#[derive(Debug, Clone, Deserialize)]
pub struct RoleDashboardFilter {
    /// 30, 90 or 365 ([`ROLE_DASHBOARD_PERIOD_DAYS`]).
    pub period_days: i64,
    /// A site (`org_nodes.id`) inside the reader's scope; `None`: all the reader's sites.
    pub org_node_id: Option<i64>,
}

fn checked_filter(filter: &RoleDashboardFilter) -> AppResult<i64> {
    if !ROLE_DASHBOARD_PERIOD_DAYS.contains(&filter.period_days) {
        return Err(AppError::ValidationFailed(vec![format!(
            "GATE_ROLE_DASHBOARD_PERIOD_INVALID:value={0}: the period must be 30, 90 or 365 days (got {0})",
            filter.period_days
        )]));
    }
    if let Some(node) = filter.org_node_id {
        if node <= 0 {
            return Err(AppError::ValidationFailed(vec![format!(
                "GATE_ROLE_DASHBOARD_SITE_INVALID:value={node}: unknown site"
            )]));
        }
    }
    Ok(filter.period_days)
}

// ─── Output ────────────────────────────────────────────────────────────────────────

/// A count over the period and over the period before it (or at now and at the period start).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
pub struct CountPair {
    pub current: i64,
    pub previous: i64,
}

/// An amount over the period and over the period before it.
#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize)]
pub struct AmountPair {
    pub current: f64,
    pub previous: f64,
}

/// Work split into the five bars of the chart, plus the work orders whose type has no nature.
#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize)]
pub struct NatureSplit {
    /// `preventive_predetermined`.
    pub preventive: f64,
    /// `preventive_condition_based` and `preventive_predictive` (EN 13306: predictive is
    /// condition-based maintenance done after a forecast).
    pub condition_based: f64,
    pub improvement: f64,
    /// `corrective_deferred`.
    pub corrective: f64,
    /// `corrective_immediate`.
    pub emergency: f64,
    /// Type without a maintenance nature ("Non classé"): never folded into a bar.
    pub unclassified: f64,
}

impl NatureSplit {
    fn add(&mut self, nature: Option<MaintenanceNature>, value: f64) {
        match nature {
            Some(MaintenanceNature::PreventivePredetermined) => self.preventive += value,
            Some(MaintenanceNature::PreventiveConditionBased | MaintenanceNature::PreventivePredictive) => {
                self.condition_based += value;
            }
            Some(MaintenanceNature::Improvement) => self.improvement += value,
            Some(MaintenanceNature::CorrectiveDeferred) => self.corrective += value,
            Some(MaintenanceNature::CorrectiveImmediate) => self.emergency += value,
            None => self.unclassified += value,
        }
    }

    pub fn total(&self) -> f64 {
        self.preventive + self.condition_based + self.improvement + self.corrective + self.emergency + self.unclassified
    }
}

/// Labour hours and work-order counts of completed work, by bar.
#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize)]
pub struct WorkMixAmounts {
    pub hours: NatureSplit,
    pub work_orders: NatureSplit,
}

impl WorkMixAmounts {
    fn add(&mut self, nature: Option<MaintenanceNature>, hours: f64, work_orders: f64) {
        self.hours.add(nature, hours);
        self.work_orders.add(nature, work_orders);
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct WorkMixMonth {
    /// `YYYY-MM` (UTC).
    pub month: String,
    /// The part of the month inside the period (the first and last months are clipped).
    pub from: String,
    pub to: String,
    pub hours: NatureSplit,
    pub work_orders: NatureSplit,
}

/// KPI-068.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct WorkMixMonthly {
    /// `hours` when the period has recorded hours, else `count` (the `SmrpWorkMix.basis` rule).
    pub basis: String,
    pub months: Vec<WorkMixMonth>,
    pub current: WorkMixAmounts,
    pub previous: WorkMixAmounts,
}

/// KPI-069: one equipment of the bad-actor rankings.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct BadActor {
    pub equipment_id: i64,
    pub asset_code: String,
    pub asset_label: String,
    pub downtime_hours: AmountPair,
    pub failure_count: CountPair,
    /// Corrective cost of its failures; `None` without the finance view at its site.
    pub cost: Option<AmountPair>,
}

/// Work-order cost by budget bucket (tenant base currency).
#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize)]
pub struct CostSplit {
    pub labor: f64,
    pub parts: f64,
    /// Sous-traitance (`services`).
    pub services: f64,
    pub other: f64,
    pub total: f64,
}

impl CostSplit {
    fn add(&mut self, bucket: &str, amount: f64) {
        if bucket == BUCKET_LABOR {
            self.labor += amount;
        } else if bucket == BUCKET_PARTS {
            self.parts += amount;
        } else if bucket == BUCKET_SERVICES {
            self.services += amount;
        } else {
            self.other += amount;
        }
        self.total += amount;
    }

    fn rounded(self) -> Self {
        Self {
            labor: round_money(self.labor),
            parts: round_money(self.parts),
            services: round_money(self.services),
            other: round_money(self.other),
            total: round_money(self.total),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct CostMonth {
    pub month: String,
    pub from: String,
    pub to: String,
    pub cost: CostSplit,
}

/// KPI-070.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct CostSplitMonthly {
    pub months: Vec<CostMonth>,
    pub current: CostSplit,
    pub previous: CostSplit,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct WoAgeBucket {
    pub min_days: i64,
    /// `None`: the open-ended last bucket.
    pub max_days: Option<i64>,
    pub work_orders: i64,
}

/// KPI-071, at now.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct WoAgeing {
    pub at: String,
    pub buckets: Vec<WoAgeBucket>,
}

/// KPI-072 to KPI-076.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
pub struct PermitKpis {
    pub issued: CountPair,
    pub suspensions: CountPair,
    pub overdue_handback: CountPair,
    pub forced_removals: CountPair,
    pub self_approvals: CountPair,
}

/// KPI-077: at now and at the period start.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct SafetyPmOverdue {
    pub current: i64,
    pub previous: i64,
    /// The safety-critical threshold of the criticality method (`RISK_5X5_V1`).
    pub safety_critical_min_score: i64,
    /// Active equipment of the scope never assessed (not counted as safety-critical).
    pub equipment_without_assessment: i64,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
pub struct HseKpis {
    /// `None` without `ptw.view` here.
    pub permits: Option<PermitKpis>,
    /// `None` without `pm.view` here.
    pub safety_pm_overdue: Option<SafetyPmOverdue>,
}

/// KPI-078: at the period end and at the period start.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct RepeatFailureKpi {
    /// flagged ÷ equipment with a failure, pooled.
    pub share: SmrpMetric,
    pub flagged: CountPair,
    /// The rule (tenant settings).
    pub min_failures: i64,
    pub window_days: i64,
}

/// KPI-079, KPI-080 (plant-wide: warehouses have no site yet).
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct InventoryKpis {
    pub accuracy: SmrpMetric,
    pub self_approved: CountPair,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct RoleDashboardKpis {
    pub period_days: i64,
    pub org_node_id: Option<i64>,
    pub period_start: String,
    pub period_end: String,
    pub previous_start: String,
    /// Window of the MTBF / MTTR / availability figures shown with this period: 90 days when the
    /// period is shorter (a rate on fewer days is noise), else the period (CMMS Advisor F4 Q7).
    pub reliability_window_days: i64,
    pub work_mix_monthly: Option<WorkMixMonthly>,
    pub bad_actors: Option<Vec<BadActor>>,
    pub cost_split_monthly: Option<CostSplitMonthly>,
    pub wo_ageing: Option<WoAgeing>,
    pub hse: HseKpis,
    pub repeat_failures: Option<RepeatFailureKpi>,
    pub inventory: Option<InventoryKpis>,
}

// ─── Scope ─────────────────────────────────────────────────────────────────────────

/// Where each figure is read: the reader's scope of its permission, narrowed to the chosen site;
/// `None` when the reader does not hold it there.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct RoleDashboardScopes {
    pub ot: Option<AccessScope>,
    pub ram: Option<AccessScope>,
    pub fin: Option<AccessScope>,
    pub ptw: Option<AccessScope>,
    pub pm: Option<AccessScope>,
    pub eq: Option<AccessScope>,
    /// Plant-wide only, and only for all sites (stock has no site yet).
    pub inv: Option<AccessScope>,
}

/// The reader's scope of `permission`, narrowed to `org` when given: the site itself when the
/// scope covers it, else the reader's sites below it; `None` when nothing is left.
pub async fn narrowed_scope(
    db: &impl ConnectionTrait,
    map: &AccessMap,
    permission: &str,
    org: Option<i64>,
) -> AppResult<Option<AccessScope>> {
    let scope = map.scope_of(permission);
    if !scope.is_anywhere() {
        return Ok(None);
    }
    let Some(node) = org else {
        return Ok(Some(scope));
    };
    if covers(db, &scope, node).await? {
        return Ok(Some(AccessScope::Subtrees(BTreeSet::from([node]))));
    }
    let AccessScope::Subtrees(roots) = &scope else {
        return Ok(None);
    };
    let mut below = BTreeSet::new();
    for root in roots {
        if ancestor_chain(db, *root).await?.contains(&node) {
            below.insert(*root);
        }
    }
    Ok((!below.is_empty()).then_some(AccessScope::Subtrees(below)))
}

/// Every figure's scope for this reader and site (before the licence checks, [`keep_licensed`]).
pub async fn resolve_scopes(
    db: &impl ConnectionTrait,
    map: &AccessMap,
    org: Option<i64>,
) -> AppResult<RoleDashboardScopes> {
    let inv = map.scope_of(INV_VIEW);
    Ok(RoleDashboardScopes {
        ot: narrowed_scope(db, map, OT_VIEW, org).await?,
        ram: narrowed_scope(db, map, RAM_VIEW, org).await?,
        fin: narrowed_scope(db, map, FIN_VIEW, org).await?,
        ptw: narrowed_scope(db, map, PTW_VIEW, org).await?,
        pm: narrowed_scope(db, map, PM_VIEW, org).await?,
        eq: narrowed_scope(db, map, EQ_VIEW, org).await?,
        inv: (org.is_none() && inv.is_everywhere()).then_some(inv),
    })
}

/// Whether the licence lets `user_id` use `permission` now (the entitlement and licence checks of
/// `require_permission!`); a refusal leaves the figure out, any other error is raised.
async fn licensed(db: &DatabaseConnection, user_id: i32, permission: &str) -> AppResult<bool> {
    let outcome = match crate::entitlements::queries::enforce_capability_for_permission(db, permission).await {
        Ok(()) => crate::license::queries::enforce_permission_matrix(db, user_id, permission).await,
        Err(e) => Err(e),
    };
    match outcome {
        Ok(()) => Ok(true),
        Err(AppError::PermissionDenied(_) | AppError::LicenseDenied { .. }) => Ok(false),
        Err(e) => Err(e),
    }
}

async fn keep_if_licensed(
    db: &DatabaseConnection,
    user_id: i32,
    permission: &str,
    scope: Option<AccessScope>,
) -> AppResult<Option<AccessScope>> {
    let Some(scope) = scope else {
        return Ok(None);
    };
    Ok(licensed(db, user_id, permission).await?.then_some(scope))
}

/// [`RoleDashboardScopes`] without the figures the licence does not allow.
pub async fn keep_licensed(
    db: &DatabaseConnection,
    user_id: i32,
    scopes: RoleDashboardScopes,
) -> AppResult<RoleDashboardScopes> {
    Ok(RoleDashboardScopes {
        ot: keep_if_licensed(db, user_id, OT_VIEW, scopes.ot).await?,
        ram: keep_if_licensed(db, user_id, RAM_VIEW, scopes.ram).await?,
        fin: keep_if_licensed(db, user_id, FIN_VIEW, scopes.fin).await?,
        ptw: keep_if_licensed(db, user_id, PTW_VIEW, scopes.ptw).await?,
        pm: keep_if_licensed(db, user_id, PM_VIEW, scopes.pm).await?,
        eq: keep_if_licensed(db, user_id, EQ_VIEW, scopes.eq).await?,
        inv: keep_if_licensed(db, user_id, INV_VIEW, scopes.inv).await?,
    })
}

// ─── SQL helpers ───────────────────────────────────────────────────────────────────

fn decode_err(column: &str, e: impl std::fmt::Debug) -> AppError {
    AppError::Internal(anyhow::anyhow!("role dashboard decode '{column}': {e:?}"))
}

fn get_i64(row: &QueryResult, column: &str) -> AppResult<i64> {
    row.try_get::<i64>("", column).map_err(|e| decode_err(column, e))
}

/// A sum: SQLite types it `INTEGER` when every term is an integer.
fn get_f64(row: &QueryResult, column: &str) -> AppResult<f64> {
    row.try_get::<f64>("", column)
        .or_else(|_| row.try_get::<i64>("", column).map(|v| v as f64))
        .map_err(|e| decode_err(column, e))
}

fn get_opt_string(row: &QueryResult, column: &str) -> AppResult<Option<String>> {
    row.try_get::<Option<String>>("", column)
        .map_err(|e| decode_err(column, e))
}

/// `datetime(col)` in `[?, ?)` (2 binds: [`window_binds`]).
fn in_window_sql(column: &str) -> String {
    format!("datetime({column}) >= datetime(?) AND datetime({column}) < datetime(?)")
}

fn window_binds(window: SmrpWindow) -> Vec<Value> {
    vec![instant(window.from).into(), instant(window.to).into()]
}

/// `SELECT COUNT(*) AS cnt …`: a missing row is an error, never 0.
async fn count(db: &DatabaseConnection, sql: &str, binds: Vec<Value>) -> AppResult<i64> {
    let row = db
        .query_one(Statement::from_sql_and_values(DbBackend::Sqlite, sql, binds))
        .await?
        .ok_or_else(|| AppError::Internal(anyhow::anyhow!("role dashboard count returned no row")))?;
    get_i64(&row, "cnt")
}

/// A count over the period and over the period before it: `from_where` ends with a `WHERE`
/// condition; the window on `date_column` and the scope predicate are ANDed to it.
async fn count_pair(
    db: &DatabaseConnection,
    from_where: &str,
    date_column: &str,
    scope: &ScopeSql,
    window: SmrpWindow,
) -> AppResult<CountPair> {
    let sql = format!(
        "SELECT COUNT(*) AS cnt {from_where} AND {} AND ({})",
        in_window_sql(date_column),
        scope.predicate
    );
    let mut pair = CountPair::default();
    for (slot, w) in [(&mut pair.current, window), (&mut pair.previous, window.previous())] {
        let mut binds = window_binds(w);
        binds.extend(scope.binds.iter().cloned());
        *slot = count(db, &sql, binds).await?;
    }
    Ok(pair)
}

/// One calendar month (UTC) of a period, clipped to it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MonthSlice {
    /// `YYYY-MM`, as SQLite `strftime('%Y-%m', …)` writes it.
    pub key: String,
    pub from: DateTime<Utc>,
    pub to: DateTime<Utc>,
}

fn first_of_month(year: i32, month: u32) -> AppResult<DateTime<Utc>> {
    Utc.with_ymd_and_hms(year, month, 1, 0, 0, 0)
        .single()
        .ok_or_else(|| AppError::Internal(anyhow::anyhow!("no first day for {year}-{month}")))
}

/// The months overlapping `window`, in order, the first and last clipped to it.
pub fn month_slices(window: SmrpWindow) -> AppResult<Vec<MonthSlice>> {
    let mut out = Vec::new();
    let mut start = first_of_month(window.from.year(), window.from.month())?;
    while start < window.to {
        let next = if start.month() == 12 {
            first_of_month(start.year() + 1, 1)?
        } else {
            first_of_month(start.year(), start.month() + 1)?
        };
        out.push(MonthSlice {
            key: start.format("%Y-%m").to_string(),
            from: start.max(window.from),
            to: next.min(window.to),
        });
        start = next;
    }
    Ok(out)
}

// ─── KPI-068: work mix per month ───────────────────────────────────────────────────

/// Completed work in `window` by month (`None` when `by_month` is false) and type nature.
async fn work_mix_rows(
    db: &DatabaseConnection,
    window: SmrpWindow,
    ot: &ScopeSql,
    by_month: bool,
) -> AppResult<Vec<(Option<String>, Option<MaintenanceNature>, f64, f64)>> {
    let month = if by_month {
        format!("strftime('%Y-%m', datetime({WO_MIX_COMPLETED_AT_SQL}))")
    } else {
        "NULL".to_string()
    };
    let sql = format!(
        "SELECT {month} AS month, t.semantic_tag AS nature_code, COUNT(*) AS n, \
                COALESCE(SUM({WO_MIX_HOURS_SQL}), 0) AS hours \
           FROM work_orders wo \
           LEFT JOIN reference_values t ON t.id = wo.type_id \
           JOIN work_order_statuses s ON s.id = wo.status_id \
          WHERE s.code <> 'cancelled' AND {WO_MIX_COMPLETED_AT_SQL} IS NOT NULL \
            AND {} AND ({}) \
          GROUP BY month, t.semantic_tag",
        in_window_sql(WO_MIX_COMPLETED_AT_SQL),
        ot.predicate
    );
    let mut binds = window_binds(window);
    binds.extend(ot.binds.iter().cloned());
    let rows = db
        .query_all(Statement::from_sql_and_values(DbBackend::Sqlite, sql, binds))
        .await?;
    rows.iter()
        .map(|r| {
            let nature = get_opt_string(r, "nature_code")?
                .as_deref()
                .and_then(MaintenanceNature::parse);
            Ok((
                get_opt_string(r, "month")?,
                nature,
                get_f64(r, "n")?,
                get_f64(r, "hours")?,
            ))
        })
        .collect()
}

pub async fn work_mix_monthly(db: &DatabaseConnection, window: SmrpWindow, ot: &ScopeSql) -> AppResult<WorkMixMonthly> {
    let slices = month_slices(window)?;
    let mut by_month: BTreeMap<String, WorkMixAmounts> = BTreeMap::new();
    let mut current = WorkMixAmounts::default();
    for (month, nature, n, hours) in work_mix_rows(db, window, ot, true).await? {
        current.add(nature, hours, n);
        if let Some(m) = month {
            by_month.entry(m).or_default().add(nature, hours, n);
        }
    }
    let mut previous = WorkMixAmounts::default();
    for (_, nature, n, hours) in work_mix_rows(db, window.previous(), ot, false).await? {
        previous.add(nature, hours, n);
    }
    let months = slices
        .into_iter()
        .map(|s| {
            let amounts = by_month.get(&s.key).copied().unwrap_or_default();
            WorkMixMonth {
                month: s.key,
                from: instant(s.from),
                to: instant(s.to),
                hours: amounts.hours,
                work_orders: amounts.work_orders,
            }
        })
        .collect();
    Ok(WorkMixMonthly {
        basis: if current.hours.total() > 0.0 { "hours" } else { "count" }.to_string(),
        months,
        current,
        previous,
    })
}

// ─── KPI-069: bad actors ───────────────────────────────────────────────────────────

#[derive(Debug, Clone)]
struct ActorRow {
    equipment_id: i64,
    asset_code: String,
    asset_label: String,
    cost_visible: bool,
    failure_count: i64,
    downtime_hours: f64,
    cost: f64,
}

/// Per equipment of `ram`, its unplanned failures in `window` (the failure records of
/// `study::fleet_kpis`): count, downtime, corrective cost (`v_cost_of_failure`'s), and whether
/// `fin` shows its cost.
async fn actor_rows(
    db: &DatabaseConnection,
    window: SmrpWindow,
    ram: &ScopeSql,
    fin: &ScopeSql,
) -> AppResult<Vec<ActorRow>> {
    let fleet = FleetScope {
        start: window.from,
        end: window.to,
        equipment_class_id: None,
        org_node_id: None,
    };
    let sql = format!(
        "SELECT e.id AS equipment_id, e.asset_id_code AS asset_code, e.name AS asset_label, \
                CASE WHEN ({fin}) THEN 1 ELSE 0 END AS cost_visible, \
                COUNT(*) AS failure_count, \
                COALESCE(SUM(fe.downtime_duration_hours), 0) AS downtime_hours, \
                COALESCE(SUM(CASE WHEN fe.source_type = 'history_record' \
                    THEN (SELECT COALESCE(h.labor_cost, 0) + COALESCE(h.parts_cost, 0) + COALESCE(h.service_cost, 0) \
                            FROM wo_history_records h WHERE h.id = fe.source_id) \
                    ELSE COALESCE(wo.total_cost, 0) END), 0) AS cost \
         {from} AND ({ram}) \
         GROUP BY e.id, e.asset_id_code, e.name",
        fin = fin.predicate,
        from = scope_from_sql(),
        ram = ram.predicate
    );
    // Placeholders in statement order: the SELECT list's, the scope's, the WHERE's.
    let mut binds: Vec<Value> = fin.binds.clone();
    binds.extend(fleet.binds());
    binds.extend(ram.binds.iter().cloned());
    let rows = db
        .query_all(Statement::from_sql_and_values(DbBackend::Sqlite, sql, binds))
        .await?;
    rows.iter()
        .map(|r| {
            Ok(ActorRow {
                equipment_id: get_i64(r, "equipment_id")?,
                asset_code: r
                    .try_get::<String>("", "asset_code")
                    .map_err(|e| decode_err("asset_code", e))?,
                asset_label: r
                    .try_get::<String>("", "asset_label")
                    .map_err(|e| decode_err("asset_label", e))?,
                cost_visible: get_i64(r, "cost_visible")? == 1,
                failure_count: get_i64(r, "failure_count")?,
                downtime_hours: get_f64(r, "downtime_hours")?,
                cost: get_f64(r, "cost")?,
            })
        })
        .collect()
}

/// The [`BAD_ACTOR_TOP`] rows with the highest positive `measure` among the `eligible` ones.
fn top_ids(rows: &[ActorRow], measure: impl Fn(&ActorRow) -> f64, eligible: impl Fn(&ActorRow) -> bool) -> Vec<i64> {
    let mut picked: Vec<(f64, &ActorRow)> = Vec::new();
    for row in rows {
        let value = measure(row);
        if eligible(row) && value > 0.0 {
            picked.push((value, row));
        }
    }
    picked.sort_by(|a, b| b.0.total_cmp(&a.0).then_with(|| a.1.asset_code.cmp(&b.1.asset_code)));
    picked
        .into_iter()
        .take(BAD_ACTOR_TOP)
        .map(|(_, row)| row.equipment_id)
        .collect()
}

/// KPI-069: the union of the top [`BAD_ACTOR_TOP`] by downtime, by failure count and (with the
/// finance view) by cost, ordered by downtime; sorting the rows on any measure and keeping the
/// first ten gives that measure's own top ten.
pub async fn bad_actors(
    db: &DatabaseConnection,
    window: SmrpWindow,
    ram: &ScopeSql,
    fin: &ScopeSql,
) -> AppResult<Vec<BadActor>> {
    let current = actor_rows(db, window, ram, fin).await?;
    let previous: HashMap<i64, ActorRow> = actor_rows(db, window.previous(), ram, fin)
        .await?
        .into_iter()
        .map(|r| (r.equipment_id, r))
        .collect();
    let mut keep: BTreeSet<i64> = BTreeSet::new();
    keep.extend(top_ids(&current, |r| r.downtime_hours, |_| true));
    keep.extend(top_ids(&current, |r| r.failure_count as f64, |_| true));
    keep.extend(top_ids(&current, |r| r.cost, |r| r.cost_visible));
    let mut rows: Vec<&ActorRow> = current.iter().filter(|r| keep.contains(&r.equipment_id)).collect();
    rows.sort_by(|a, b| {
        b.downtime_hours
            .total_cmp(&a.downtime_hours)
            .then_with(|| b.failure_count.cmp(&a.failure_count))
            .then_with(|| a.asset_code.cmp(&b.asset_code))
    });
    Ok(rows
        .into_iter()
        .map(|r| {
            let before = previous.get(&r.equipment_id);
            BadActor {
                equipment_id: r.equipment_id,
                asset_code: r.asset_code.clone(),
                asset_label: r.asset_label.clone(),
                downtime_hours: AmountPair {
                    current: r.downtime_hours,
                    previous: before.map_or(0.0, |p| p.downtime_hours),
                },
                failure_count: CountPair {
                    current: r.failure_count,
                    previous: before.map_or(0, |p| p.failure_count),
                },
                cost: r.cost_visible.then(|| AmountPair {
                    current: round_money(r.cost),
                    previous: round_money(before.map_or(0.0, |p| p.cost)),
                }),
            }
        })
        .collect())
}

// ─── KPI-070: cost split per month ─────────────────────────────────────────────────

/// When a settled amount counts (alias `ba`): `finance::settlement::settled_wo_cost_between`'s.
const SETTLED_AT_SQL: &str = "COALESCE(ba.event_at, ba.posted_at)";

async fn cost_rows(
    db: &DatabaseConnection,
    window: SmrpWindow,
    fin: &ScopeSql,
    by_month: bool,
) -> AppResult<Vec<(Option<String>, String, f64)>> {
    let month = if by_month {
        format!("strftime('%Y-%m', datetime({SETTLED_AT_SQL}))")
    } else {
        "NULL".to_string()
    };
    let sql = format!(
        "SELECT {month} AS month, ba.budget_bucket AS bucket, COALESCE(SUM(ba.amount_base), 0.0) AS amount \
           FROM budget_actuals ba \
           LEFT JOIN work_orders wo ON wo.id = ba.work_order_id \
          WHERE ba.source_type IN (?, ?) AND ba.posting_status IN ('posted', 'reversed') \
            AND {} AND ({}) \
          GROUP BY month, ba.budget_bucket",
        in_window_sql(SETTLED_AT_SQL),
        fin.predicate
    );
    let mut binds: Vec<Value> = vec![SETTLEMENT_SOURCE_TYPE.into(), SETTLEMENT_LATE_SOURCE_TYPE.into()];
    binds.extend(window_binds(window));
    binds.extend(fin.binds.iter().cloned());
    let rows = db
        .query_all(Statement::from_sql_and_values(DbBackend::Sqlite, sql, binds))
        .await?;
    rows.iter()
        .map(|r| {
            Ok((
                get_opt_string(r, "month")?,
                r.try_get::<String>("", "bucket").map_err(|e| decode_err("bucket", e))?,
                get_f64(r, "amount")?,
            ))
        })
        .collect()
}

/// KPI-070: work-order cost settled into the budget, per month and bucket, on the work orders of
/// the scope (`fin`, on `work_orders.entity_id`). Its total is the executive dashboard's
/// `maintenance_cost` for the same window and site.
pub async fn cost_split_monthly(
    db: &DatabaseConnection,
    window: SmrpWindow,
    fin: &ScopeSql,
) -> AppResult<CostSplitMonthly> {
    let mut by_month: BTreeMap<String, CostSplit> = BTreeMap::new();
    let mut current = CostSplit::default();
    for (month, bucket, amount) in cost_rows(db, window, fin, true).await? {
        current.add(&bucket, amount);
        if let Some(m) = month {
            by_month.entry(m).or_default().add(&bucket, amount);
        }
    }
    let mut previous = CostSplit::default();
    for (_, bucket, amount) in cost_rows(db, window.previous(), fin, false).await? {
        previous.add(&bucket, amount);
    }
    let months = month_slices(window)?
        .into_iter()
        .map(|s| CostMonth {
            cost: by_month.get(&s.key).copied().unwrap_or_default().rounded(),
            month: s.key,
            from: instant(s.from),
            to: instant(s.to),
        })
        .collect();
    Ok(CostSplitMonthly {
        months,
        current: current.rounded(),
        previous: previous.rounded(),
    })
}

// ─── KPI-071: open work-order ageing ───────────────────────────────────────────────

/// Index in [`WO_AGE_BUCKET_MAX_DAYS`] of the bucket of an age in days (the last index + 1 for
/// the open-ended bucket).
pub fn age_bucket(age_days: i64) -> usize {
    WO_AGE_BUCKET_MAX_DAYS
        .iter()
        .position(|max| age_days <= *max)
        .unwrap_or(WO_AGE_BUCKET_MAX_DAYS.len())
}

pub async fn wo_ageing(db: &DatabaseConnection, now: DateTime<Utc>, ot: &ScopeSql) -> AppResult<WoAgeing> {
    let at = instant(now);
    let sql = format!(
        "SELECT CAST(julianday(?) - julianday(wo.created_at) AS INTEGER) AS age_days, COUNT(*) AS cnt \
           FROM work_orders wo JOIN work_order_statuses s ON s.id = wo.status_id \
          WHERE s.code IN {OPEN_STATUS_SQL} AND ({}) \
          GROUP BY age_days",
        ot.predicate
    );
    let mut binds: Vec<Value> = vec![at.clone().into()];
    binds.extend(ot.binds.iter().cloned());
    let rows = db
        .query_all(Statement::from_sql_and_values(DbBackend::Sqlite, sql, binds))
        .await?;
    let mut counts = [0_i64; WO_AGE_BUCKET_MAX_DAYS.len() + 1];
    for r in &rows {
        // An unreadable creation date has no age: it is in no bucket.
        let Some(age) = r
            .try_get::<Option<i64>>("", "age_days")
            .map_err(|e| decode_err("age_days", e))?
        else {
            continue;
        };
        counts[age_bucket(age)] += get_i64(r, "cnt")?;
    }
    let mut buckets = Vec::with_capacity(counts.len());
    let mut min_days = 0;
    for (i, work_orders) in counts.into_iter().enumerate() {
        let max_days = WO_AGE_BUCKET_MAX_DAYS.get(i).copied();
        buckets.push(WoAgeBucket {
            min_days,
            max_days,
            work_orders,
        });
        min_days = max_days.map_or(min_days, |m| m + 1);
    }
    Ok(WoAgeing { at, buckets })
}

// ─── KPI-072 to KPI-077: HSE ───────────────────────────────────────────────────────

pub async fn permit_kpis(db: &DatabaseConnection, window: SmrpWindow, ptw: &ScopeSql) -> AppResult<PermitKpis> {
    let issued = count_pair(db, "FROM work_permits wp WHERE 1=1", "wp.issued_at", ptw, window).await?;
    let suspensions = count_pair(
        db,
        "FROM permit_suspensions ps JOIN work_permits wp ON wp.id = ps.permit_id WHERE 1=1",
        "ps.suspended_at",
        ptw,
        window,
    )
    .await?;
    let overdue_handback = count_pair(
        db,
        "FROM work_permits wp WHERE wp.status <> 'cancelled' AND wp.issued_at IS NOT NULL \
           AND (COALESCE(wp.handed_back_at, wp.closed_at) IS NULL \
                OR datetime(COALESCE(wp.handed_back_at, wp.closed_at)) > datetime(wp.expires_at))",
        "wp.expires_at",
        ptw,
        window,
    )
    .await?;
    let isolations = count_pair(
        db,
        "FROM permit_isolations pi JOIN work_permits wp ON wp.id = pi.permit_id WHERE pi.forced_removal = 1",
        "pi.removed_at",
        ptw,
        window,
    )
    .await?;
    let padlocks = count_pair(
        db,
        "FROM permit_personal_locks pl JOIN work_permits wp ON wp.id = pl.permit_id WHERE pl.forced_removal = 1",
        "pl.removed_at",
        ptw,
        window,
    )
    .await?;
    let self_sql = format!(
        "SELECT COUNT(*) AS cnt FROM work_permits wp \
          WHERE ((wp.self_approved = 1 AND {}) OR (wp.hse_self_approved = 1 AND {})) AND ({})",
        in_window_sql("wp.approved_at"),
        in_window_sql("wp.hse_approved_at"),
        ptw.predicate
    );
    let mut self_approvals = CountPair::default();
    for (slot, w) in [
        (&mut self_approvals.current, window),
        (&mut self_approvals.previous, window.previous()),
    ] {
        let mut binds = window_binds(w);
        binds.extend(window_binds(w));
        binds.extend(ptw.binds.iter().cloned());
        *slot = count(db, &self_sql, binds).await?;
    }
    Ok(PermitKpis {
        issued,
        suspensions,
        overdue_handback,
        forced_removals: CountPair {
            current: isolations.current + padlocks.current,
            previous: isolations.previous + padlocks.previous,
        },
        self_approvals,
    })
}

/// KPI-077, with `pm` the reader's `pm.view` scope.
pub async fn safety_pm_overdue(
    db: &DatabaseConnection,
    now: DateTime<Utc>,
    window: SmrpWindow,
    pm: &AccessScope,
) -> AppResult<SafetyPmOverdue> {
    let occurrences = crate::pm::access::occurrence_view_filter(pm);
    let predicate = format!(
        "{} AND ({})",
        safety_critical_equipment_sql(OCCURRENCE_EQUIPMENT_SQL),
        occurrences.predicate
    );
    let current = as_of::pm_overdue_where_at(db, now, &predicate, occurrences.binds.clone()).await?;
    let previous = as_of::pm_overdue_where_at(db, window.from, &predicate, occurrences.binds.clone()).await?;
    let equipment = ScopeSql::on(pm, EQUIPMENT_ANCHOR_SQL);
    let equipment_without_assessment = count(
        db,
        &format!(
            "SELECT COUNT(*) AS cnt FROM equipment e \
              WHERE e.deleted_at IS NULL AND e.decommissioned_at IS NULL \
                AND NOT EXISTS (SELECT 1 FROM equipment_criticality_assessments a WHERE a.equipment_id = e.id) \
                AND ({})",
            equipment.predicate
        ),
        equipment.binds,
    )
    .await?;
    Ok(SafetyPmOverdue {
        current,
        previous,
        safety_critical_min_score: RISK_5X5_V1.safety_critical_min_score,
        equipment_without_assessment,
    })
}

// ─── KPI-078: repeat failures ──────────────────────────────────────────────────────

pub async fn repeat_failures(
    db: &DatabaseConnection,
    window: SmrpWindow,
    eq: &ScopeSql,
) -> AppResult<RepeatFailureKpi> {
    let rule = repeat_failure_rule(db).await?;
    let cur = repeat_failure_share_at(db, &rule, window.to, &eq.predicate, eq.binds.clone()).await?;
    let prev = repeat_failure_share_at(db, &rule, window.from, &eq.predicate, eq.binds.clone()).await?;
    Ok(RepeatFailureKpi {
        share: SmrpMetric {
            current: SmrpRatio::of(cur.flagged as f64, cur.with_failure as f64),
            previous: SmrpRatio::of(prev.flagged as f64, prev.with_failure as f64),
        },
        flagged: CountPair {
            current: cur.flagged,
            previous: prev.flagged,
        },
        min_failures: rule.min_failures,
        window_days: rule.window_days,
    })
}

// ─── KPI-079, KPI-080: stock counts (plant-wide) ───────────────────────────────────

pub async fn inventory_kpis(db: &DatabaseConnection, window: SmrpWindow) -> AppResult<InventoryKpis> {
    let sql = format!(
        "SELECT COUNT(*) AS lines, COALESCE(SUM(CASE WHEN l.is_critical = 0 THEN 1 ELSE 0 END), 0) AS within \
           FROM inventory_count_lines l JOIN inventory_count_sessions s ON s.id = l.session_id \
          WHERE s.status <> 'cancelled' AND {}",
        in_window_sql("l.created_at")
    );
    let mut ratios = [SmrpRatio::of(0.0, 0.0); 2];
    for (slot, w) in ratios.iter_mut().zip([window, window.previous()]) {
        let row = db
            .query_one(Statement::from_sql_and_values(
                DbBackend::Sqlite,
                sql.as_str(),
                window_binds(w),
            ))
            .await?
            .ok_or_else(|| AppError::Internal(anyhow::anyhow!("count accuracy returned no row")))?;
        *slot = SmrpRatio::of(get_f64(&row, "within")?, get_f64(&row, "lines")?);
    }
    let self_approved = count_pair(
        db,
        "FROM inventory_count_lines l JOIN inventory_count_sessions s ON s.id = l.session_id \
          WHERE l.self_approved = 1 AND s.status <> 'cancelled'",
        "l.approved_at",
        &ScopeSql::everywhere(),
        window,
    )
    .await?;
    Ok(InventoryKpis {
        accuracy: SmrpMetric {
            current: ratios[0],
            previous: ratios[1],
        },
        self_approved,
    })
}

// ─── The whole payload ─────────────────────────────────────────────────────────────

/// Every figure of the role tabs for `filter`, each on its own scope (`scopes`; `None` leaves the
/// figure out), over the period ending at `now`.
pub async fn build_role_dashboard(
    db: &DatabaseConnection,
    filter: &RoleDashboardFilter,
    scopes: &RoleDashboardScopes,
    now: DateTime<Utc>,
) -> AppResult<RoleDashboardKpis> {
    let period = checked_filter(filter)?;
    let window = SmrpWindow::last_days(now, period);
    let wo_scope = |s: &AccessScope| ScopeSql::on(s, WO_ANCHOR_SQL);

    let work_mix_monthly = match &scopes.ot {
        Some(s) => Some(work_mix_monthly(db, window, &wo_scope(s)).await?),
        None => None,
    };
    let wo_ageing = match &scopes.ot {
        Some(s) => Some(wo_ageing(db, now, &wo_scope(s)).await?),
        None => None,
    };
    let bad_actors = match &scopes.ram {
        Some(s) => {
            let fin = ScopeSql::on(
                scopes.fin.as_ref().unwrap_or(&AccessScope::Subtrees(BTreeSet::new())),
                EQUIPMENT_ANCHOR_SQL,
            );
            Some(bad_actors(db, window, &ScopeSql::on(s, EQUIPMENT_ANCHOR_SQL), &fin).await?)
        }
        None => None,
    };
    let cost_split_monthly = match &scopes.fin {
        Some(s) => Some(cost_split_monthly(db, window, &wo_scope(s)).await?),
        None => None,
    };
    let permits = match &scopes.ptw {
        Some(s) => Some(permit_kpis(db, window, &ScopeSql::on(s, crate::permit::access::PERMIT_ANCHOR_SQL)).await?),
        None => None,
    };
    let safety_pm_overdue = match &scopes.pm {
        Some(s) => Some(safety_pm_overdue(db, now, window, s).await?),
        None => None,
    };
    let repeat_failures = match &scopes.eq {
        Some(s) => Some(repeat_failures(db, window, &ScopeSql::on(s, EQUIPMENT_ANCHOR_SQL)).await?),
        None => None,
    };
    let inventory = match &scopes.inv {
        Some(_) => Some(inventory_kpis(db, window).await?),
        None => None,
    };
    Ok(RoleDashboardKpis {
        period_days: period,
        org_node_id: filter.org_node_id,
        period_start: instant(window.from),
        period_end: instant(window.to),
        previous_start: instant(window.previous().from),
        reliability_window_days: period.max(MIN_RATE_WINDOW_DAYS),
        work_mix_monthly,
        bad_actors,
        cost_split_monthly,
        wo_ageing,
        hse: HseKpis {
            permits,
            safety_pm_overdue,
        },
        repeat_failures,
        inventory,
    })
}
