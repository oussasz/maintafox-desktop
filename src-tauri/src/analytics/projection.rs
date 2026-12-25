//! Named analytics projections for Executive Dashboards (shared by widgets; no formula recompute in TS).

use std::collections::BTreeMap;

use sea_orm::{ConnectionTrait, DatabaseConnection, DbBackend, Statement, TryGetable};
use serde::{Deserialize, Serialize};

use crate::analytics::as_of::{self, PmDueWindow};
use crate::analytics::smrp::{build_smrp_kpis, SmrpKpis, SmrpWindow};
use crate::errors::{AppError, AppResult};
use crate::finance::settlement;
use crate::kpi_definitions;
use crate::pm::due_day::PmDays;
use crate::reliability::fleet::{pooled_fleet_kpis, pooled_fleet_series, FleetWindow};
use crate::reliability::readiness::DQ_GREEN_THRESHOLD;
use crate::reliability::study::domain::FleetKpis;
use crate::reliability::study::fleet_kpis::{fleet_kpis, horizon_start, FleetScope, MIN_RATE_WINDOW_DAYS};

#[derive(Debug, Clone, Deserialize)]
pub struct AnalyticsExecutiveFilter {
    /// Inclusive period length in days (1 to 366; 365 = 12 calendar months).
    pub horizon_days: i64,
    /// Optional org node scope (`org_nodes.id`). Applied as DI.org_node_id / WO.entity_id / equipment.installed_at_node_id.
    pub org_node_id: Option<i64>,
}

#[derive(Debug, Serialize)]
pub struct AnalyticsKpiValue {
    pub key: String,
    pub value: f64,
    pub previous_value: f64,
    pub available: bool,
    pub quality_badge: Option<String>,
    pub catalog_id: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct AnalyticsWorkloadDay {
    pub date: String,
    pub di_created: i64,
    pub wo_completed: i64,
    pub pm_due: i64,
}

#[derive(Debug, Serialize)]
pub struct AnalyticsDiStatusSegment {
    pub status: String,
    pub count: i64,
}

#[derive(Debug, Serialize)]
pub struct AnalyticsReliabilitySeriesPoint {
    pub date: String,
    pub avg_mtbf: Option<f64>,
    pub avg_mttr: Option<f64>,
    pub avg_availability: Option<f64>,
    pub avg_data_quality: Option<f64>,
    pub maintenance_cost: Option<f64>,
}

#[derive(Debug, Serialize)]
pub struct AnalyticsBadActorAsset {
    pub equipment_id: i64,
    pub asset_code: String,
    pub asset_label: String,
    pub event_count: i64,
    pub mtbf_hours: Option<f64>,
    pub availability: Option<f64>,
    pub maintenance_cost: f64,
    pub cost_available: bool,
}

#[derive(Debug, Serialize)]
pub struct AnalyticsExecutiveDashboard {
    pub horizon_days: i64,
    pub org_node_id: Option<i64>,
    pub open_dis: AnalyticsKpiValue,
    pub open_wos: AnalyticsKpiValue,
    /// Which "open OT" rule `open_wos` counts: `wo::backlog::RULE_NOT_YET_CLOSED`
    /// (`as_of::wo_open_at`; the OT list's `not_closed_only` filter).
    pub open_wos_rule: String,
    pub total_assets: AnalyticsKpiValue,
    pub overdue_items: AnalyticsKpiValue,
    pub pm_overdue: AnalyticsKpiValue,
    pub pm_due_today: AnalyticsKpiValue,
    pub pm_due_next_7d: AnalyticsKpiValue,
    /// Fleet reliability figures over `[now − horizon, now]` vs the horizon before it, from the one
    /// live calculation `study::fleet_kpis` (the RAMS home figures; definitions there): MTBF,
    /// MTTR (restore), A_o, and the coding completeness (`avg_data_quality`: complete records /
    /// records). MTBF, MTTR and A_o are computed over [`Self::reliability_window_days`] (at least
    /// 90 days: a rate on fewer days is noise), the rest over the horizon. The `avg_` prefix is
    /// historical: they are pooled ratios, never means of ratios.
    pub avg_mtbf_hours: AnalyticsKpiValue,
    pub avg_mttr_hours: AnalyticsKpiValue,
    pub avg_availability: AnalyticsKpiValue,
    pub avg_data_quality: AnalyticsKpiValue,
    /// Window of MTBF, MTTR and A_o: the horizon, or 90 days when the horizon is shorter (CMMS
    /// Advisor F4 Q7; the screen says so). Every other figure keeps the horizon.
    pub reliability_window_days: i64,
    /// "Taille d'échantillon": mean sample-size score of the latest stored KPI snapshot of each
    /// equipment refreshed in the horizon (1 when its failure count reaches the minimum sample,
    /// less below; `compute::compute_reliability_kpis`). A sample-size measure, never data quality.
    pub sample_size_score: AnalyticsKpiValue,
    /// All live fleet figures of the current horizon (window, hours basis, exclusions, counts).
    pub reliability: Option<FleetKpis>,
    /// OT costs settled into the budget over the horizon (`finance::settlement`); needs the
    /// finance view.
    pub maintenance_cost: AnalyticsKpiValue,
    /// Work orders closed in the horizon whose settlement is still pending (their cost is not
    /// booked yet); `None` without the finance view.
    pub maintenance_cost_pending: Option<i64>,
    /// Equipment with a stored KPI snapshot refreshed in the horizon.
    pub reliability_snapshot_count: i64,
    /// Unplanned failures of the horizon (`reliability.failure_count`).
    pub reliability_total_events: i64,
    pub workload_days: Vec<AnalyticsWorkloadDay>,
    pub workload_quality_badge: Option<String>,
    pub di_status_segments: Vec<AnalyticsDiStatusSegment>,
    /// Trend series from the stored KPI snapshots (pooled per snapshot date), not the live
    /// calculation; any screen showing it says so.
    pub reliability_series: Vec<AnalyticsReliabilitySeriesPoint>,
    pub bad_actor_assets: Vec<AnalyticsBadActorAsset>,
    /// SMRP indicators over the horizon (and the horizon before it); `None` without OT / PM view.
    pub smrp: Option<SmrpKpis>,
}

/// The period selector's choices: 1 to 366 days (365 = 12 calendar months); anything else is
/// refused, never silently replaced by a default.
fn checked_horizon(days: i64) -> AppResult<i64> {
    match days {
        1..=366 => Ok(days),
        other => Err(AppError::ValidationFailed(vec![format!(
            "GATE_ANA_HORIZON_INVALID:value={other}: analytics horizon must be 1 to 366 days (got {other})"
        )])),
    }
}

fn kpi_badge(previous: f64, value: f64) -> Option<String> {
    if previous == 0.0 && value != 0.0 {
        Some(kpi_definitions::quality_badge::INSUFFICIENT_BASELINE.to_string())
    } else {
        None
    }
}

fn denied_kpi(key: &str, catalog_id: Option<&str>) -> AnalyticsKpiValue {
    AnalyticsKpiValue {
        key: key.to_string(),
        value: 0.0,
        previous_value: 0.0,
        available: false,
        quality_badge: None,
        catalog_id: catalog_id.map(str::to_string),
    }
}

fn int_kpi(key: &str, value: i64, previous: i64, catalog_id: Option<&str>) -> AnalyticsKpiValue {
    let v = value as f64;
    let p = previous as f64;
    AnalyticsKpiValue {
        key: key.to_string(),
        value: v,
        previous_value: p,
        available: true,
        quality_badge: kpi_badge(p, v),
        catalog_id: catalog_id.map(str::to_string),
    }
}

fn float_kpi(key: &str, value: Option<f64>, previous: Option<f64>, catalog_id: Option<&str>) -> AnalyticsKpiValue {
    let v = value.unwrap_or(0.0);
    let p = previous.unwrap_or(0.0);
    AnalyticsKpiValue {
        key: key.to_string(),
        value: v,
        previous_value: p,
        available: value.is_some(),
        // No figure for the window before (e.g. no failure record then): no trend at all, never
        // "stable" against a 0 that was never measured.
        quality_badge: match (value, previous) {
            (None, _) => None,
            (Some(_), None) => Some(kpi_definitions::quality_badge::INSUFFICIENT_BASELINE.to_string()),
            (Some(_), Some(_)) => kpi_badge(p, v),
        },
        catalog_id: catalog_id.map(str::to_string),
    }
}

/// The workload chart: one row per day of the horizon up to today, on the PC's days
/// (`pm::due_day`), with the series the person may see (one query per series).
pub(crate) async fn activity_days(
    db: &DatabaseConnection,
    calendar: &PmDays,
    horizon: i64,
    org: Option<i64>,
    can_di: bool,
    can_ot: bool,
    can_pm: bool,
) -> AppResult<Vec<AnalyticsWorkloadDay>> {
    let org_bind: sea_orm::Value = org.into();
    let mut by_date: BTreeMap<String, AnalyticsWorkloadDay> = BTreeMap::new();
    for offset in (0..horizon).rev() {
        let date = (calendar.today() - chrono::Duration::days(offset)).to_string();
        by_date.insert(
            date.clone(),
            AnalyticsWorkloadDay {
                date,
                di_created: 0,
                wo_completed: 0,
                pm_due: 0,
            },
        );
    }
    let first = (calendar.today() - chrono::Duration::days(horizon - 1)).to_string();

    if can_di {
        let day = calendar.day_sql("ir.created_at");
        let rows = db
            .query_all(Statement::from_sql_and_values(
                DbBackend::Sqlite,
                format!(
                    "SELECT {day} AS d, COUNT(*) AS cnt
                     FROM intervention_requests ir
                     WHERE {day} >= ?
                       AND (? IS NULL OR ir.org_node_id IN (SELECT d.id FROM org_nodes d JOIN org_nodes a ON d.ancestor_path LIKE a.ancestor_path || '%' WHERE a.id = ?))
                     GROUP BY {day}"
                ),
                [first.clone().into(), org_bind.clone(), org_bind.clone()],
            ))
            .await?;
        for r in rows {
            let d: String = r.try_get("", "d").unwrap_or_default();
            let cnt: i64 = r.try_get("", "cnt").unwrap_or(0);
            if let Some(day) = by_date.get_mut(&d) {
                day.di_created = cnt;
            }
        }
    }
    if can_ot {
        let day = calendar.day_sql("wo.closed_at");
        let rows = db
            .query_all(Statement::from_sql_and_values(
                DbBackend::Sqlite,
                format!(
                    "SELECT {day} AS d, COUNT(*) AS cnt
                     FROM work_orders wo
                     JOIN work_order_statuses s ON s.id = wo.status_id
                     WHERE s.code = 'closed' AND wo.closed_at IS NOT NULL
                       AND {day} >= ?
                       AND (? IS NULL OR wo.entity_id IN (SELECT d.id FROM org_nodes d JOIN org_nodes a ON d.ancestor_path LIKE a.ancestor_path || '%' WHERE a.id = ?))
                     GROUP BY {day}"
                ),
                [first.clone().into(), org_bind.clone(), org_bind.clone()],
            ))
            .await?;
        for r in rows {
            let d: String = r.try_get("", "d").unwrap_or_default();
            let cnt: i64 = r.try_get("", "cnt").unwrap_or(0);
            if let Some(day) = by_date.get_mut(&d) {
                day.wo_completed = cnt;
            }
        }
    }
    if can_pm {
        let day = calendar.due_day_sql();
        let rows = db
            .query_all(Statement::from_sql_and_values(
                DbBackend::Sqlite,
                format!(
                    "SELECT {day} AS d, COUNT(*) AS cnt
                     FROM pm_occurrences po
                     JOIN pm_plans pp ON pp.id = po.pm_plan_id
                     LEFT JOIN equipment e ON e.id = pp.asset_scope_id AND pp.asset_scope_type = 'equipment'
                     WHERE po.due_at IS NOT NULL
                       AND {day} >= ?
                       AND (? IS NULL OR e.installed_at_node_id IN (SELECT d.id FROM org_nodes d JOIN org_nodes a ON d.ancestor_path LIKE a.ancestor_path || '%' WHERE a.id = ?))
                     GROUP BY {day}"
                ),
                [first.into(), org_bind.clone(), org_bind],
            ))
            .await?;
        for r in rows {
            let d: String = r.try_get("", "d").unwrap_or_default();
            let cnt: i64 = r.try_get("", "cnt").unwrap_or(0);
            if let Some(day) = by_date.get_mut(&d) {
                day.pm_due = cnt;
            }
        }
    }
    Ok(by_date.into_values().collect())
}

/// Build executive dashboard projection for the given filter + permission flags.
#[allow(clippy::too_many_arguments)]
pub async fn build_executive_dashboard(
    db: &DatabaseConnection,
    filter: &AnalyticsExecutiveFilter,
    can_di: bool,
    can_ot: bool,
    can_eq: bool,
    can_pm: bool,
    can_rep: bool,
    can_fin: bool,
) -> AppResult<AnalyticsExecutiveDashboard> {
    let horizon = checked_horizon(filter.horizon_days)?;
    let org = filter.org_node_id;
    let org_bind: sea_orm::Value = org.into();

    // ── Ops KPIs: point-in-time counts now vs at the start of the horizon ──
    // Same measure at both instants (`analytics::as_of`), so the trend is a real change.
    let now = crate::clock::now();
    let start = as_of::days_before(now, horizon);

    let open_dis = if can_di {
        let n = as_of::di_open_at(db, now, None, org).await?;
        let prev = as_of::di_open_at(db, start, None, org).await?;
        int_kpi("open_dis", n, prev, None)
    } else {
        denied_kpi("open_dis", None)
    };

    let open_wos = if can_ot {
        let n = as_of::wo_open_at(db, now, org).await?;
        let prev = as_of::wo_open_at(db, start, org).await?;
        int_kpi("open_wos", n, prev, None)
    } else {
        denied_kpi("open_wos", None)
    };

    let total_assets = if can_eq {
        let n = as_of::assets_at(db, now, org).await?;
        let prev = as_of::assets_at(db, start, org).await?;
        int_kpi("total_assets", n, prev, None)
    } else {
        denied_kpi("total_assets", None)
    };

    // Overdue items, at each instant: requests waiting more than 7 days + PM occurrences past their
    // tolerance window + work orders past their due day (`as_of::wo_overdue_at`, the OT rule).
    let overdue_items = if can_di || can_pm || can_ot {
        let mut total = 0_i64;
        let mut prev_total = 0_i64;
        if can_di {
            total += as_of::di_open_at(db, now, Some(7), org).await?;
            prev_total += as_of::di_open_at(db, start, Some(7), org).await?;
        }
        if can_pm {
            total += as_of::pm_overdue_at(db, now, org).await?;
            prev_total += as_of::pm_overdue_at(db, start, org).await?;
        }
        if can_ot {
            total += as_of::wo_overdue_at(db, now, org).await?;
            prev_total += as_of::wo_overdue_at(db, start, org).await?;
        }
        int_kpi("overdue_items", total, prev_total, None)
    } else {
        denied_kpi("overdue_items", None)
    };

    // ── PM due buckets: now vs the same bucket at the start of the horizon ──
    let (pm_overdue, pm_due_today, pm_due_next_7d) = if can_pm {
        let catalog = Some(kpi_definitions::catalog::PM_ADHERENCE);
        let overdue = as_of::pm_overdue_at(db, now, org).await?;
        let overdue_prev = as_of::pm_overdue_at(db, start, org).await?;
        let today = as_of::pm_due_at(db, now, PmDueWindow::SameDay, org).await?;
        let today_prev = as_of::pm_due_at(db, start, PmDueWindow::SameDay, org).await?;
        let next7 = as_of::pm_due_at(db, now, PmDueWindow::NextDays(7), org).await?;
        let next7_prev = as_of::pm_due_at(db, start, PmDueWindow::NextDays(7), org).await?;
        (
            int_kpi("pm_overdue", overdue, overdue_prev, catalog),
            int_kpi("pm_due_today", today, today_prev, catalog),
            int_kpi("pm_due_next_7d", next7, next7_prev, catalog),
        )
    } else {
        (
            denied_kpi("pm_overdue", Some(kpi_definitions::catalog::PM_ADHERENCE)),
            denied_kpi("pm_due_today", Some(kpi_definitions::catalog::PM_ADHERENCE)),
            denied_kpi("pm_due_next_7d", Some(kpi_definitions::catalog::PM_ADHERENCE)),
        )
    };

    let rate_window = horizon.max(MIN_RATE_WINDOW_DAYS);

    // ── Reliability figures over the horizon: the one live calculation (RAMS home) ──
    // `study::fleet_kpis` over [now − horizon, now] vs the horizon before it; the same figures as
    // the RAMS home for the same window and site. Only the sample-size score and the snapshot
    // count come from the stored snapshots.
    let (
        avg_mtbf_hours,
        avg_mttr_hours,
        avg_availability,
        avg_data_quality,
        sample_size_score,
        reliability,
        reliability_snapshot_count,
        reliability_total_events,
    ) = if can_rep {
        // "12 mois" = 12 calendar months, the RAMS home's window (`fleet_kpis::horizon_start`).
        let rel_start = horizon_start(now, horizon);
        let cur_scope = FleetScope {
            start: rel_start,
            end: now,
            equipment_class_id: None,
            org_node_id: org,
        };
        let prev_scope = FleetScope {
            start: horizon_start(rel_start, horizon),
            end: rel_start,
            ..cur_scope
        };
        let cur = fleet_kpis(db, &cur_scope).await?;
        let prev = fleet_kpis(db, &prev_scope).await?;
        // MTBF, MTTR and A_o: never on fewer than 90 days (`MIN_RATE_WINDOW_DAYS`); a shorter
        // horizon reads them over the 90 days ending now and the 90 days before.
        let longer = if rate_window > horizon {
            let rate_start = horizon_start(now, rate_window);
            let rate_scope = FleetScope {
                start: rate_start,
                ..cur_scope
            };
            let rate_prev_scope = FleetScope {
                start: horizon_start(rate_start, rate_window),
                end: rate_start,
                ..cur_scope
            };
            Some((
                fleet_kpis(db, &rate_scope).await?,
                fleet_kpis(db, &rate_prev_scope).await?,
            ))
        } else {
            None
        };
        let (rate_cur, rate_prev) = match &longer {
            Some((c, p)) => (c, p),
            None => (&cur, &prev),
        };
        let snaps = pooled_fleet_kpis(
            db,
            FleetWindow {
                since_days: horizon,
                until_days: None,
            },
            org,
            DQ_GREEN_THRESHOLD,
        )
        .await?;
        let snaps_prev = pooled_fleet_kpis(
            db,
            FleetWindow {
                since_days: horizon * 2,
                until_days: Some(horizon),
            },
            org,
            DQ_GREEN_THRESHOLD,
        )
        .await?;
        (
            float_kpi(
                "avg_mtbf_hours",
                rate_cur.mtbf_hours,
                rate_prev.mtbf_hours,
                Some(kpi_definitions::catalog::MTBF),
            ),
            float_kpi(
                "avg_mttr_hours",
                rate_cur.mttr_hours,
                rate_prev.mttr_hours,
                Some(kpi_definitions::catalog::MTTR),
            ),
            float_kpi(
                "avg_availability",
                rate_cur.availability_operational,
                rate_prev.availability_operational,
                Some(kpi_definitions::catalog::AVAILABILITY),
            ),
            float_kpi(
                "avg_data_quality",
                cur.data_quality,
                prev.data_quality,
                Some(kpi_definitions::catalog::DATA_QUALITY),
            ),
            float_kpi(
                "sample_size_score",
                snaps.mean_data_quality_score,
                snaps_prev.mean_data_quality_score,
                None,
            ),
            Some(cur.clone()),
            snaps.equipment_count,
            cur.failure_count,
        )
    } else {
        (
            denied_kpi("avg_mtbf_hours", Some(kpi_definitions::catalog::MTBF)),
            denied_kpi("avg_mttr_hours", Some(kpi_definitions::catalog::MTTR)),
            denied_kpi("avg_availability", Some(kpi_definitions::catalog::AVAILABILITY)),
            denied_kpi("avg_data_quality", Some(kpi_definitions::catalog::DATA_QUALITY)),
            denied_kpi("sample_size_score", None),
            None,
            0,
            0,
        )
    };

    // ── Maintenance cost: OT costs settled into the budget over the horizon (Finance flow) ──
    // The budget actuals of the OT settlement (settlements + late costs, reversals netted), the
    // figure the Finance cockpit shows; Finance data, so it needs the finance view. Work orders
    // closed in the horizon whose settlement is still pending are counted apart (not cost yet).
    let (maintenance_cost, maintenance_cost_pending) = if can_fin {
        let (now_s, start_s) = (as_of::instant(now), as_of::instant(start));
        let prev_start_s = as_of::instant(as_of::days_before(start, horizon));
        let cur = settlement::settled_wo_cost_between(db, &start_s, &now_s, org).await?;
        let prev = settlement::settled_wo_cost_between(db, &prev_start_s, &start_s, org).await?;
        let pending = settlement::pending_settlements_closed_between(db, &start_s, &now_s, org).await?;
        (
            AnalyticsKpiValue {
                key: "maintenance_cost".into(),
                value: cur,
                previous_value: prev,
                available: true,
                quality_badge: kpi_badge(prev, cur),
                catalog_id: Some(kpi_definitions::catalog::MAINTENANCE_COST.to_string()),
            },
            Some(pending),
        )
    } else {
        (
            denied_kpi("maintenance_cost", Some(kpi_definitions::catalog::MAINTENANCE_COST)),
            None,
        )
    };

    // ── Workload chart ─────────────────────────────────────────────────────
    let mut workload_days = Vec::new();
    let mut workload_quality_badge = None;
    if can_di || can_ot || can_pm {
        workload_days = activity_days(db, &PmDays::at(now), horizon, org, can_di, can_ot, can_pm).await?;
        let all_zero = workload_days
            .iter()
            .all(|d| d.di_created == 0 && d.wo_completed == 0 && d.pm_due == 0);
        if all_zero {
            workload_quality_badge = Some(kpi_definitions::quality_badge::SPARSE_WORKLOAD.to_string());
        }
    }

    // ── DI status distribution ─────────────────────────────────────────────
    let di_status_segments = if can_di {
        let rows = db
            .query_all(Statement::from_sql_and_values(
                DbBackend::Sqlite,
                "SELECT ir.status AS status, COUNT(*) AS cnt
                 FROM intervention_requests ir
                 WHERE (? IS NULL OR ir.org_node_id IN (SELECT d.id FROM org_nodes d JOIN org_nodes a ON d.ancestor_path LIKE a.ancestor_path || '%' WHERE a.id = ?))
                 GROUP BY ir.status
                 ORDER BY cnt DESC",
                [org_bind.clone(), org_bind.clone()],
            ))
            .await?;
        let mut out = Vec::new();
        for r in rows {
            let status: String = r.try_get("", "status").unwrap_or_else(|_| "unknown".into());
            let count: i64 = r.try_get("", "cnt").unwrap_or(0);
            out.push(AnalyticsDiStatusSegment { status, count });
        }
        out
    } else {
        Vec::new()
    };

    // ── RAMS series (pooled fleet ratios by snapshot date) + closed-WO cost by day ─
    let mut reliability_series: Vec<AnalyticsReliabilitySeriesPoint> = Vec::new();
    if can_rep {
        let mut by_date: BTreeMap<String, AnalyticsReliabilitySeriesPoint> = BTreeMap::new();
        // Pooled per date over the latest snapshot per equipment on that date.
        for (date, k) in pooled_fleet_series(
            db,
            FleetWindow {
                since_days: horizon,
                until_days: None,
            },
            org,
            DQ_GREEN_THRESHOLD,
        )
        .await?
        {
            by_date.insert(
                date.clone(),
                AnalyticsReliabilitySeriesPoint {
                    date,
                    avg_mtbf: k.mtbf_hours,
                    avg_mttr: k.mttr_hours,
                    avg_availability: k.availability_operational,
                    avg_data_quality: k.mean_data_quality_score,
                    maintenance_cost: None,
                },
            );
        }
        if can_ot {
            // The PC's days, as the other daily figures.
            let calendar = PmDays::at(now);
            let day = calendar.day_sql("wo.closed_at");
            let first_day = (calendar.today() - chrono::Duration::days(horizon)).to_string();
            let cost_rows = db
                .query_all(Statement::from_sql_and_values(
                    DbBackend::Sqlite,
                    format!(
                        "SELECT {day} AS d, COALESCE(SUM(wo.total_cost), 0) AS total
                         FROM work_orders wo
                         JOIN work_order_statuses st ON st.id = wo.status_id
                         WHERE st.code = 'closed' AND wo.closed_at IS NOT NULL
                           AND {day} >= ?
                           AND (? IS NULL OR wo.entity_id IN (SELECT d.id FROM org_nodes d JOIN org_nodes a ON d.ancestor_path LIKE a.ancestor_path || '%' WHERE a.id = ?))
                         GROUP BY {day}"
                    ),
                    [first_day.into(), org_bind.clone(), org_bind.clone()],
                ))
                .await?;
            for r in cost_rows {
                let date: String = r.try_get("", "d").unwrap_or_default();
                if date.is_empty() {
                    continue;
                }
                let total = f64::try_get(&r, "", "total").ok();
                by_date
                    .entry(date.clone())
                    .and_modify(|p| p.maintenance_cost = total)
                    .or_insert(AnalyticsReliabilitySeriesPoint {
                        date,
                        avg_mtbf: None,
                        avg_mttr: None,
                        avg_availability: None,
                        avg_data_quality: None,
                        maintenance_cost: total,
                    });
            }
        }
        reliability_series = by_date.into_values().collect();
    }

    // ── Top 5 bad-actor assets (latest snapshot in horizon, most events) ──
    let bad_actor_assets = if can_rep {
        // Their closed-WO cost is a finance figure.
        load_bad_actors(db, start, now, org, can_ot && can_fin, 5).await?
    } else {
        Vec::new()
    };

    let smrp = if can_ot || can_pm {
        Some(
            build_smrp_kpis(
                db,
                SmrpWindow::last_days(now, horizon),
                now,
                org,
                can_ot,
                can_pm,
                can_fin,
            )
            .await?,
        )
    } else {
        None
    };

    Ok(AnalyticsExecutiveDashboard {
        horizon_days: horizon,
        org_node_id: org,
        reliability_window_days: rate_window,
        open_dis,
        open_wos,
        open_wos_rule: crate::wo::backlog::RULE_NOT_YET_CLOSED.to_string(),
        total_assets,
        overdue_items,
        pm_overdue,
        pm_due_today,
        pm_due_next_7d,
        avg_mtbf_hours,
        avg_mttr_hours,
        avg_availability,
        avg_data_quality,
        sample_size_score,
        reliability,
        maintenance_cost,
        maintenance_cost_pending,
        reliability_snapshot_count,
        reliability_total_events,
        workload_days,
        workload_quality_badge,
        di_status_segments,
        reliability_series,
        bad_actor_assets,
        smrp,
    })
}

/// Assets with the most failure events on their latest reliability snapshot ending in
/// `[from, to]`, with the cost of their work orders closed in the same window when `with_cost`.
pub async fn load_bad_actors(
    db: &DatabaseConnection,
    from: chrono::DateTime<chrono::Utc>,
    to: chrono::DateTime<chrono::Utc>,
    org: Option<i64>,
    with_cost: bool,
    limit: i64,
) -> AppResult<Vec<AnalyticsBadActorAsset>> {
    let (from_s, to_s) = (as_of::instant(from), as_of::instant(to));
    let cost_sql = if with_cost {
        "(SELECT COALESCE(SUM(wo.total_cost), 0) FROM work_orders wo \
           JOIN work_order_statuses st ON st.id = wo.status_id \
          WHERE wo.equipment_id = e.id AND st.code = 'closed' AND wo.closed_at IS NOT NULL \
            AND datetime(wo.closed_at) >= datetime(?1) AND datetime(wo.closed_at) <= datetime(?2))          + (SELECT COALESCE(SUM(COALESCE(h.labor_cost, 0) + COALESCE(h.parts_cost, 0) + COALESCE(h.service_cost, 0)), 0)               FROM wo_history_records h              WHERE h.equipment_id = e.id                AND datetime(h.ended_at) >= datetime(?1) AND datetime(h.ended_at) <= datetime(?2))"
    } else {
        "0"
    };
    let sql = format!(
        "WITH ranked AS ( \
            SELECT s.equipment_id, s.event_count, s.mtbf, s.availability, \
                   ROW_NUMBER() OVER (PARTITION BY s.equipment_id ORDER BY s.period_end DESC, s.id DESC) AS rn \
            FROM reliability_kpi_snapshots s \
            JOIN equipment e ON e.id = s.equipment_id \
            WHERE s.equipment_id IS NOT NULL \
              AND datetime(s.period_end) >= datetime(?1) AND datetime(s.period_end) <= datetime(?2) \
              AND (?3 IS NULL OR e.installed_at_node_id IN (SELECT d.id FROM org_nodes d JOIN org_nodes a ON d.ancestor_path LIKE a.ancestor_path || '%' WHERE a.id = ?3)) \
         ) \
         SELECT e.id AS equipment_id, e.asset_id_code AS asset_code, e.name AS asset_label, \
                r.event_count, r.mtbf, r.availability, {cost_sql} AS cost \
         FROM ranked r JOIN equipment e ON e.id = r.equipment_id \
         WHERE r.rn = 1 \
         ORDER BY r.event_count DESC, e.id ASC \
         LIMIT ?4"
    );
    let rows = db
        .query_all(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            &sql,
            vec![from_s.into(), to_s.into(), org.into(), limit.into()],
        ))
        .await?;
    Ok(rows
        .iter()
        .map(|r| AnalyticsBadActorAsset {
            equipment_id: i64::try_get(r, "", "equipment_id").unwrap_or(0),
            asset_code: String::try_get(r, "", "asset_code").unwrap_or_default(),
            asset_label: String::try_get(r, "", "asset_label").unwrap_or_default(),
            event_count: i64::try_get(r, "", "event_count").unwrap_or(0),
            mtbf_hours: f64::try_get(r, "", "mtbf").ok(),
            availability: f64::try_get(r, "", "availability").ok(),
            maintenance_cost: f64::try_get(r, "", "cost").unwrap_or(0.0),
            cost_available: with_cost,
        })
        .collect())
}
