//! Fleet view of the reliability module: KPIs of the filtered fleet over a period and the
//! equipment ranked by downtime, computed live from the failure records of the period.
//!
//! The KPIs and the per-equipment MTBF / MTTR come from the one shared calculation
//! (`study::fleet_kpis`, definitions there): MTBF over every unplanned failure, MTTR = mean time
//! to restore, A_o = MTBF / (MTBF + MTTR), data quality = completely coded records.

use std::cmp::Ordering;
use std::collections::HashMap;

use sea_orm::{ConnectionTrait, DatabaseConnection, DbBackend, Statement};

use crate::errors::{AppError, AppResult};
use crate::reliability::study::clock::SOURCE_CALENDAR;
use crate::reliability::study::domain::{
    AssetReliabilityFigures, FleetAssetRow, FleetView, FleetViewFilter, ObservedFigures,
};
use crate::reliability::study::fleet_kpis::{
    availability_of, filter_options, fleet_hours, kpis_of, load_asset_aggs, missing_date_count, outside_service_count,
    scope_from_sql, AssetAgg, FleetScope, ObservedHours,
};
use crate::reliability::study::store::get;

const DEFAULT_LIMIT: i64 = 50;
const MAX_LIMIT: i64 = 200;
/// Columns the ranking can be sorted by.
const SORT_KEYS: [&str; 4] = ["failures", "downtime", "mtbf", "cost"];

/// What the figures of one equipment with `failures` failures rest on.
fn observed_figures(scope: &FleetScope, failures: i64, h: &ObservedHours) -> ObservedFigures {
    let o = &h.observed;
    ObservedFigures {
        since: (o.start > scope.start).then(|| o.start.to_rfc3339()),
        hours: h.hours,
        mtbf_failures: failures - o.opening_failures,
        too_short: !o.long_enough(),
        rates_available_from: o.rates_available_from().map(|t| t.to_rfc3339()),
        commissioning_missing: o.commissioning_missing,
    }
}

/// MTBF of one equipment, same definition as the fleet figure: its observed hours / the failures
/// counted. Not given under the minimum window, of the period or observed.
fn asset_mtbf(scope: &FleetScope, a: &AssetAgg, hours: &HashMap<i64, ObservedHours>) -> Option<f64> {
    let o = observed_figures(scope, a.failures, hours.get(&a.equipment_id)?);
    (!scope.window_too_short() && !o.too_short && o.mtbf_failures > 0 && o.hours > 0.0)
        .then(|| o.hours / o.mtbf_failures as f64)
}

/// Mean of `sum` over the restored failures of one equipment, under the same minimum window.
fn per_restore(scope: &FleetScope, a: &AssetAgg, hours: &HashMap<i64, ObservedHours>, sum: f64) -> Option<f64> {
    let observed = hours.get(&a.equipment_id)?.observed;
    (!scope.window_too_short() && observed.long_enough() && a.restore_count > 0).then(|| sum / a.restore_count as f64)
}

/// MTTR of one equipment (mean time to restore).
fn asset_mttr(scope: &FleetScope, a: &AssetAgg, hours: &HashMap<i64, ObservedHours>) -> Option<f64> {
    per_restore(scope, a, hours, a.restore_hours)
}

/// Cost of the work behind the failure records of the scope, per equipment (work-order total
/// cost; imported history labour + parts + services).
async fn failure_costs(db: &DatabaseConnection, scope: &FleetScope) -> AppResult<HashMap<i64, f64>> {
    let sql = format!(
        "SELECT fe2.equipment_id AS equipment_id,
                COALESCE(SUM(CASE WHEN fe2.source_type = 'work_order' THEN w.total_cost
                                  WHEN fe2.source_type = 'history_record'
                                  THEN COALESCE(h.labor_cost, 0) + COALESCE(h.parts_cost, 0) + COALESCE(h.service_cost, 0)
                             END), 0.0) AS cost
         FROM failure_events fe2
         LEFT JOIN work_orders w ON fe2.source_type = 'work_order' AND w.id = fe2.source_id
         LEFT JOIN wo_history_records h ON fe2.source_type = 'history_record' AND h.id = fe2.source_id
         WHERE fe2.id IN (SELECT fe.id {from})
         GROUP BY fe2.equipment_id",
        from = scope_from_sql()
    );
    let rows = db
        .query_all(Statement::from_sql_and_values(DbBackend::Sqlite, sql, scope.binds()))
        .await?;
    let mut out = HashMap::new();
    for r in &rows {
        let id: i64 = get(r, "equipment_id")?;
        let cost: f64 = get(r, "cost")?;
        out.insert(id, cost);
    }
    Ok(out)
}

/// Failure figures of one equipment over a period, from the same calculation as the fleet view.
pub async fn asset_figures(
    db: &DatabaseConnection,
    equipment_id: i64,
    period_start: &str,
    period_end: &str,
) -> AppResult<AssetReliabilityFigures> {
    let scope = FleetScope::new(period_start, period_end, None, None)?;
    let mut figures = figures_of(db, &scope, &[equipment_id]).await?;
    figures
        .pop()
        .ok_or_else(|| AppError::Internal(anyhow::anyhow!("no figures for the equipment asked for")))
}

/// The same figures for several equipment of one scope, in the order asked for.
pub(crate) async fn figures_of(
    db: &DatabaseConnection,
    scope: &FleetScope,
    equipment_ids: &[i64],
) -> AppResult<Vec<AssetReliabilityFigures>> {
    let aggs: HashMap<i64, AssetAgg> = load_asset_aggs(db, scope)
        .await?
        .into_iter()
        .map(|a| (a.equipment_id, a))
        .collect();
    let hours = fleet_hours(db, scope).await?;
    Ok(equipment_ids
        .iter()
        .map(|id| {
            let agg = aggs.get(id);
            let failures = agg.map_or(0, |a| a.failures);
            let mtbf = agg.and_then(|a| asset_mtbf(scope, a, &hours));
            let mttr = agg.and_then(|a| asset_mttr(scope, a, &hours));
            let repair = agg.and_then(|a| per_restore(scope, a, &hours, a.repair_time_hours));
            AssetReliabilityFigures {
                equipment_id: *id,
                period_start: scope.start.to_rfc3339(),
                period_end: scope.end.to_rfc3339(),
                window_too_short: scope.window_too_short(),
                failures,
                downtime_hours: agg.map_or(0.0, |a| a.downtime),
                observed: hours.get(id).map(|h| observed_figures(scope, failures, h)),
                mtbf_hours: mtbf,
                mttr_hours: mttr,
                availability_operational: availability_of(mtbf, mttr),
                availability_inherent: availability_of(mtbf, repair),
            }
        })
        .collect())
}

pub async fn fleet_view(db: &DatabaseConnection, filter: FleetViewFilter) -> AppResult<FleetView> {
    let scope = FleetScope::new(
        &filter.period_start,
        &filter.period_end,
        filter.equipment_class_id,
        filter.org_node_id,
    )?;
    let limit = filter.limit.unwrap_or(DEFAULT_LIMIT).clamp(1, MAX_LIMIT);
    let offset = filter.offset.unwrap_or(0).max(0);
    if let Some(key) = filter.sort_by.as_deref() {
        if !SORT_KEYS.contains(&key) {
            return Err(AppError::ValidationFailed(vec![format!(
                "GATE_REL_FLEET_SORT_INVALID: sort_by must be one of {SORT_KEYS:?}."
            )]));
        }
    }
    let mut aggs = load_asset_aggs(db, &scope).await?;
    let costs = failure_costs(db, &scope).await?;
    // Equipment of the filtered fleet with no failure still count in the hours (A_o, MTBF).
    let hours = fleet_hours(db, &scope).await?;
    let missing_date = missing_date_count(db, &scope).await?;
    let outside_service = outside_service_count(db, &scope).await?;
    let kpis = kpis_of(&scope, &aggs, &hours, missing_date, outside_service);
    let downtime_total = kpis.downtime_hours;

    // The ranking is ordered before it is paged, so a page is the Nth slice of the chosen column.
    // Without a chosen column the default order (downtime, failures, code) is kept.
    if let Some(key) = filter.sort_by.as_deref() {
        let desc = filter.sort_desc.unwrap_or(key != "mtbf");
        let value = |a: &AssetAgg| -> Option<f64> {
            match key {
                "failures" => Some(a.failures as f64),
                "downtime" => Some(a.downtime),
                "cost" => Some(costs.get(&a.equipment_id).copied().unwrap_or(0.0)),
                _ => asset_mtbf(&scope, a, &hours),
            }
        };
        aggs.sort_by(|x, y| match (value(x), value(y)) {
            (Some(a), Some(b)) => {
                let o = a.partial_cmp(&b).unwrap_or(Ordering::Equal);
                (if desc { o.reverse() } else { o }).then_with(|| x.asset_code.cmp(&y.asset_code))
            }
            (Some(_), None) => Ordering::Less,
            (None, Some(_)) => Ordering::Greater,
            (None, None) => x.asset_code.cmp(&y.asset_code),
        });
    }

    let total_rows = aggs.len() as i64;
    let mut out_rows = Vec::new();
    // Pages of the ranking: the fleet KPIs above always cover every asset.
    for a in aggs.iter().skip(offset as usize).take(limit as usize) {
        let observed = hours.get(&a.equipment_id);
        let source = observed.map_or(SOURCE_CALENDAR, |h| h.source);
        let last = db
            .query_one(Statement::from_sql_and_values(
                DbBackend::Sqlite,
                "SELECT s.id, s.title, s.updated_at FROM reliability_studies s
                 JOIN reliability_study_assets sa ON sa.study_id = s.id
                 WHERE sa.equipment_id = ? AND s.status = 'active'
                 ORDER BY s.updated_at DESC, s.id DESC LIMIT 1",
                [a.equipment_id.into()],
            ))
            .await?;
        out_rows.push(FleetAssetRow {
            equipment_id: a.equipment_id,
            asset_code: a.asset_code.clone(),
            asset_name: a.asset_name.clone(),
            class_id: a.class_id,
            class_name: a.class_name.clone(),
            failures: a.failures,
            observed: observed.map_or_else(ObservedFigures::default, |h| observed_figures(&scope, a.failures, h)),
            downtime_hours: a.downtime,
            downtime_share: if downtime_total > 0.0 {
                a.downtime / downtime_total
            } else {
                0.0
            },
            // Same definitions as the fleet figures (every unplanned failure, time to restore).
            mtbf_hours: asset_mtbf(&scope, a, &hours),
            mttr_hours: asset_mttr(&scope, a, &hours),
            failure_cost: costs.get(&a.equipment_id).copied().filter(|c| *c > 0.0),
            time_basis: source.to_string(),
            data_quality: if source == SOURCE_CALENDAR {
                "no_operating_hours"
            } else if a.to_check > 0 {
                "to_check"
            } else {
                "complete"
            }
            .into(),
            records_to_check: a.to_check,
            last_study_id: last.as_ref().map(|r| get(r, "id")).transpose()?,
            last_study_title: last.as_ref().map(|r| get(r, "title")).transpose()?,
            last_study_updated_at: last.as_ref().map(|r| get(r, "updated_at")).transpose()?,
        });
    }

    let (org_nodes, equipment_classes) = filter_options(db).await?;
    Ok(FleetView {
        period_start: kpis.period_start.clone(),
        period_end: kpis.period_end.clone(),
        kpis,
        rows: out_rows,
        total_rows,
        org_nodes,
        equipment_classes,
    })
}
