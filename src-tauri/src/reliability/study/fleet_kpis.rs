//! One live calculation of the fleet reliability figures (MTBF, MTTR, A_o, data quality) for a
//! scope = period + equipment class + org node (descendants included). The RAMS home page, the
//! RAMS data-quality page and the Analytique dashboards read their figures from here, so the same
//! filters always give the same numbers (Advisor decisions L2-10 / L2-11, 2026-11-04).
//!
//! # Scope
//! Failure records = `failure_events` that are unplanned (`is_planned = 0`), of equipment not
//! deleted, dated by `COALESCE(failed_at, detected_at, created_at)` inside `[start, end]` (`end`
//! clipped to now), of the equipment class when one is chosen, installed at the org node or below
//! it when one is chosen, and dated inside the equipment's own service period
//! `[commissioning_date, decommissioned_at]`. The fleet = the equipment of the class / org node
//! (with or without failures) observed during the window: every one of them adds its hours, over
//! its own observed window only (`study::observation`).
//!
//! A failure dated in the window but outside its equipment's service period (before
//! commissioning, after decommissioning) sits on no hours: it is out of the scope entirely — MTBF,
//! MTTR, repair hours, downtime, the per-equipment figures AND the coding completeness (home card
//! and quality page share this one scope, so they still agree) — and counted in
//! `mtbf_excluded_outside_service`.
//!
//! A failure is dated once, by `COALESCE(failed_at, detected_at, created_at)`: a failure dated
//! inside the window counts with its full restore time even when it is restored after the window
//! end, and a failure dated before the window start is not counted (even if restored inside it).
//! For a record raised from a work order `failed_at` is the work start (`actual_start`), so such a
//! failure is dated at the work start, not at its detection.
//!
//! The decisions also ask for a stated start of the imported history ("Historique complet depuis
//! le"); no such date is stored yet: the window starts at the first record imported on the
//! equipment, and gaps after it are still counted as observed.
//!
//! # Definitions
//! - **Hours (T)** per equipment, over its own observed window (`study::observation`): from the
//!   latest of the scope start, its commissioning date and its first trace in Maintafox, to the
//!   scope end or its decommissioning (equipment not observed at all during the window is not part
//!   of the fleet):
//!   operating hours when it has run-hour data (meter, runtime log, operating schedule;
//!   `study::clock`) covering at least [`MIN_OPERATING_COVERAGE`] of its window, calendar hours
//!   of its window otherwise (a meter or runtime log that does not cover the window would
//!   under-count; the equipment is then counted on the calendar basis, not as operating). Above
//!   the threshold the uncovered part (at most 5 % of the window) adds no hours: nothing is
//!   extrapolated. A schedule-based clock always covers its window. The mix
//!   is returned (`operating_basis_count` / `calendar_basis_count`) so every screen states it.
//! - **MTBF** = Σ T over the fleet / number of unplanned failures of the scope (CMMS Advisor
//!   ruling, 2026-11-05). Eligibility is evaluated live from the record, never from the frozen
//!   `eligible_flags_json` flag: every unplanned failure (`is_planned = 0`; a work order raises a
//!   failure record only when its type is corrective) with an equipment and a failure date
//!   counts, whatever its coding — cause "not determined" and no mode at all count too (they only
//!   lower the coding completeness below). Left out of the MTBF only: a failure without
//!   equipment (impossible: `failure_events.equipment_id` is NOT NULL) and a failure without a
//!   readable date (`mtbf_excluded_missing_date`: unplanned records of the class / org node whose
//!   `COALESCE(failed_at, detected_at, created_at)` cannot be read, so they belong to no window:
//!   counted over all periods) and a failure outside its equipment's service period
//!   (`mtbf_excluded_outside_service`, see Scope) and the failure that starts the clock of its
//!   equipment (`mtbf_excluded_opening`: still in `failure_count`, the MTTR and the downtime).
//!   No action exists for a person to exclude a failure from the MTBF, so none is read.
//! - **MTTR** = mean time to RESTORE (EN 13306): mean of `restored_at − failed_at` over the
//!   failures that have both times in the right order. Failures without `failed_at`, without
//!   `restored_at`, or restored before they failed (or with an unreadable time) are left out and
//!   counted, each under the first reason that applies. For a record raised from a work order
//!   `failed_at` is the work start (`actual_start`, or the breakdown of a dépannage) and
//!   `restored_at` the return to service (`queries::restore_time`: the verification confirming
//!   it, end of the last downtime segment, work end; the work-order close only as a last resort,
//!   counted in `restore_close_fallback_count` so the screen can say how many MTTRs run to the
//!   close). Imported records carry failure → restore.
//! - **MRT** (mean repair time for A_i, IEC 61703): per failure, time to restore minus the
//!   logistic and administrative delay inside that window — strictly the corrective maintenance
//!   time less that delay (IEC 60050-192), since fault localisation and `pause` holds stay in it.
//!   The delay: for a record raised from a work order, its `prerequisite` holds clipped to
//!   failure → return to service (holds that overlap count twice, so MRT is then low, never below
//!   0); for any other record, its `waiting_hours`. Mean over the failures counted in the MTTR.
//! - **Mean repair person-hours** (second, separately labelled figure): mean of
//!   `active_repair_hours` (for a work order: the Σ of the interveners' hours worked) over the
//!   failures where it is recorded (> 0); the others are counted in
//!   `repair_excluded_missing_hours`.
//! - **A_o** = MTBF / (MTBF + MTTR) with the two figures above (decision L2-11: A_o uses the
//!   restore MTTR): mean up time / (mean up time + mean down time) of IEC 61703 for corrective
//!   downtime. The down time starts at the recorded failure time: for a dépannage the breakdown,
//!   for another work order the work start, so the wait between the stop and the work start of
//!   such a work order is not in it (A_o is then an upper bound; decision register 2026-12-05).
//!   Preventive downtime is not in the failure records and not in A_o.
//! - **A_i** = MTBF / (MTBF + MRT): inherent availability, without the logistic and administrative
//!   delay (RAMS G4).
//!   Undefined when either is undefined.
//! - MTBF, MTTR, mean repair person-hours and A_o are given only for windows of at least
//!   [`MIN_RATE_WINDOW_DAYS`] days; shorter windows give counts only (`window_too_short`). The same
//!   minimum holds for the time observed: per equipment for its own figures, for at least one
//!   equipment for those of a fleet (`observation_too_short`, `rates_available_from`).
//! - **Complete record** (data quality): a failure mode (a reference code) and a cause or "cause not
//!   determined". The mechanism is optional: the records without one are counted for information
//!   (`records_missing_mechanism`) and do not lower the figure. The coding of the work order
//!   close-out is used where the failure record lacks it (the record is written at close and the
//!   close-out coding may be completed after). Data quality = complete / records.

use std::collections::HashMap;

use chrono::{DateTime, Utc};
use sea_orm::{ConnectionTrait, DatabaseConnection, DbBackend, Statement, Value};

use crate::errors::AppResult;
use crate::reliability::study::clock::{load_clock, parse_instant, parse_instant_opt, StudyClock, SOURCE_CALENDAR};
use crate::reliability::study::domain::{FilterOption, FleetKpis};
use crate::reliability::study::observation::{observations, Observation};
use crate::reliability::study::store::{get, opt_i64};

/// Shortest window, in days, for which MTBF, MTTR and A_o are given (Advisor Q2: 7 / 30 days give
/// counts only, "période trop courte pour le MTBF").
pub const MIN_RATE_WINDOW_DAYS: i64 = 90;

/// Start of a window of `months` calendar months ending at `end`: the RAMS home's period
/// (`periodFromMonths`), so "12 mois" is the same window on every screen (365 or 366 days).
#[must_use]
pub fn months_before(end: DateTime<Utc>, months: u32) -> DateTime<Utc> {
    // chrono covers ±262 000 years: never out of range for a real date.
    end.checked_sub_months(chrono::Months::new(months)).unwrap_or(end)
}

/// The Analytique "12 mois" horizon choice, sent as 365 days.
pub const TWELVE_MONTHS_HORIZON_DAYS: i64 = 365;

/// Start of a horizon ending at `end`: "12 mois" (365) is 12 calendar months, as on the RAMS
/// home; 7 / 30 / 90 stay days.
#[must_use]
pub fn horizon_start(end: DateTime<Utc>, horizon_days: i64) -> DateTime<Utc> {
    if horizon_days == TWELVE_MONTHS_HORIZON_DAYS {
        months_before(end, 12)
    } else {
        end - chrono::Duration::days(horizon_days)
    }
}

/// Period, equipment class and org node of a fleet calculation.
#[derive(Debug, Clone, Copy)]
pub struct FleetScope {
    pub start: DateTime<Utc>,
    /// Already clipped to now.
    pub end: DateTime<Utc>,
    pub equipment_class_id: Option<i64>,
    /// Equipment installed at this node or below it.
    pub org_node_id: Option<i64>,
}

impl FleetScope {
    /// Scope from RFC 3339 bounds; an end in the future is clipped to now.
    pub fn new(
        period_start: &str,
        period_end: &str,
        equipment_class_id: Option<i64>,
        org_node_id: Option<i64>,
    ) -> AppResult<Self> {
        let start = parse_instant(period_start)?;
        let end = parse_instant(period_end)?.min(crate::clock::now());
        Ok(Self {
            start,
            end,
            equipment_class_id,
            org_node_id,
        })
    }

    /// Scope of the last `days` days up to now (Analytique windows).
    #[must_use]
    pub fn last_days(days: i64, equipment_class_id: Option<i64>, org_node_id: Option<i64>) -> Self {
        let end = crate::clock::now();
        Self {
            start: end - chrono::Duration::days(days),
            end,
            equipment_class_id,
            org_node_id,
        }
    }

    #[must_use]
    pub fn window_too_short(&self) -> bool {
        self.end - self.start < chrono::Duration::days(MIN_RATE_WINDOW_DAYS)
    }

    /// Bind values of [`scope_from_sql`], in order.
    pub(crate) fn binds(&self) -> Vec<Value> {
        vec![
            self.start.to_rfc3339().into(),
            self.end.to_rfc3339().into(),
            opt_i64(self.equipment_class_id),
            opt_i64(self.equipment_class_id),
            opt_i64(self.org_node_id),
            opt_i64(self.org_node_id),
        ]
    }
}

/// Failure date of a record (SQL, normalised by SQLite `datetime`).
pub(crate) const FAILURE_DATE_SQL: &str = "datetime(COALESCE(fe.failed_at, fe.detected_at, fe.created_at))";

/// The record's failure date lies in its equipment's service period. `datetime()` reads a bare
/// date as the start of the day (UTC) and gives NULL for an unreadable date (no clipping): the
/// same reading the observed window uses ([`observations`]). Never NULL for a
/// record of a scope (its failure date is readable).
fn in_service_sql() -> String {
    format!(
        "((datetime(e.commissioning_date) IS NULL OR {d} >= datetime(e.commissioning_date))
          AND (datetime(e.decommissioned_at) IS NULL OR {d} <= datetime(e.decommissioned_at)))",
        d = FAILURE_DATE_SQL
    )
}

/// `FROM … WHERE …` of the failure records of a scope (6 binds: [`FleetScope::binds`]). Aliases:
/// `fe` failure record, `e` equipment, `n` its org node, `wo` source work order, `wfd` its
/// close-out coding, `di` the request the work order came from. Only records inside their
/// equipment's service period (module header).
pub(crate) fn scope_from_sql() -> String {
    format!("{} AND {}", window_from_sql(), in_service_sql())
}

/// [`scope_from_sql`] without the service-period condition (same binds).
fn window_from_sql() -> String {
    format!(
        "FROM failure_events fe
         JOIN equipment e ON e.id = fe.equipment_id AND e.deleted_at IS NULL
         LEFT JOIN equipment_classes ec ON ec.id = e.class_id
         LEFT JOIN org_nodes n ON n.id = e.installed_at_node_id
         LEFT JOIN work_orders wo ON fe.source_type = 'work_order' AND wo.id = fe.source_id
         LEFT JOIN work_order_failure_details wfd ON wfd.id = {wfd}
         LEFT JOIN intervention_requests di ON di.id = wo.source_di_id
         WHERE COALESCE(fe.is_planned, 0) = 0
           AND datetime(COALESCE(fe.failed_at, fe.detected_at, fe.created_at)) >= datetime(?)
           AND datetime(COALESCE(fe.failed_at, fe.detected_at, fe.created_at)) <= datetime(?)
           AND (? IS NULL OR e.class_id = ?)
           AND (? IS NULL OR n.ancestor_path LIKE '%/' || ? || '/%')",
        wfd = crate::wo::closeout::failure_detail_of_wo_sql("wo.id")
    )
}

/// Failure mode of a record (close-out coding as fallback).
pub(crate) const MODE_SQL: &str = "COALESCE(fe.failure_mode_id, wfd.failure_mode_id)";
/// Cause coded: a cause, or "cause not determined" on the record or its close-out coding.
pub(crate) const CAUSE_CODED_SQL: &str = "(COALESCE(fe.failure_cause_id, wfd.failure_cause_id) IS NOT NULL \
     OR COALESCE(fe.cause_not_determined, 0) = 1 OR COALESCE(wfd.cause_not_determined, 0) = 1)";
/// Failure mechanism of a record (close-out coding as fallback); optional, not in [`complete_sql`].
pub(crate) const MECHANISM_SQL: &str = "COALESCE(fe.failure_mechanism_id, wfd.failure_mechanism_id)";

/// The one completeness predicate (home card, quality page and its gap list): a mode, and a cause
/// or "cause not determined".
pub(crate) fn complete_sql() -> String {
    format!("({MODE_SQL} IS NOT NULL AND {CAUSE_CODED_SQL})")
}

/// Restore time of a record in hours (only meaningful when both times exist).
const RESTORE_HOURS_SQL: &str = "((julianday(fe.restored_at) - julianday(fe.failed_at)) * 24.0)";

/// Logistic and administrative delay inside the restore window of a record (IEC 60050-192). For a
/// record raised from a work order: its `prerequisite` holds (parts, permit, access: the work could
/// not go on; a `pause` is not a logistic delay), each clipped to failure → return to service
/// (overlapping holds are not merged). For any other record: the waiting recorded with it.
const LOGISTIC_DELAY_HOURS_SQL: &str = "(CASE WHEN fe.source_type = 'work_order' THEN COALESCE((
        SELECT SUM(MAX(0.0, (MIN(julianday(COALESCE(d.ended_at, fe.restored_at)), julianday(fe.restored_at))
                             - MAX(julianday(d.started_at), julianday(fe.failed_at))) * 24.0))
          FROM work_order_delay_segments d
         WHERE d.work_order_id = fe.source_id AND d.hold_kind = 'prerequisite'), 0.0)
     ELSE COALESCE(fe.waiting_hours, 0.0) END)";

/// Failure records of one equipment within a scope.
#[derive(Debug, Clone, Default)]
pub(crate) struct AssetAgg {
    pub equipment_id: i64,
    pub asset_code: String,
    pub asset_name: String,
    pub class_id: Option<i64>,
    pub class_name: Option<String>,
    pub failures: i64,
    pub downtime: f64,
    pub restore_hours: f64,
    pub restore_count: i64,
    /// Σ over the failures counted in the MTTR of max(0, restore − waiting).
    pub repair_time_hours: f64,
    /// Failures counted in the MTTR whose restore time is the work-order close.
    pub restore_close_fallback: i64,
    pub missing_failed_at: i64,
    pub missing_restored_at: i64,
    pub restore_inconsistent: i64,
    pub repair_hours: f64,
    pub repair_count: i64,
    pub complete: i64,
    pub missing_mode: i64,
    pub missing_cause: i64,
    pub missing_mechanism: i64,
    /// Records incomplete or whose request was observed more than 1 h before the failure time.
    pub to_check: i64,
}

/// Per-equipment aggregates of the failure records of a scope, ranked by downtime.
pub(crate) async fn load_asset_aggs(db: &impl ConnectionTrait, scope: &FleetScope) -> AppResult<Vec<AssetAgg>> {
    let complete = complete_sql();
    let has_times = "fe.failed_at IS NOT NULL AND fe.restored_at IS NOT NULL";
    let sql = format!(
        "SELECT e.id, e.asset_id_code, e.name, e.class_id, ec.name AS class_name,
                COUNT(fe.id) AS failures,
                COALESCE(SUM(fe.downtime_duration_hours), 0.0) AS downtime,
                COALESCE(SUM(CASE WHEN {has_times} AND {RESTORE_HOURS_SQL} >= 0 THEN {RESTORE_HOURS_SQL} ELSE 0.0 END), 0.0)
                    AS restore_hours,
                SUM(CASE WHEN {has_times} AND {RESTORE_HOURS_SQL} >= 0 THEN 1 ELSE 0 END) AS restore_count,
                COALESCE(SUM(CASE WHEN {has_times} AND {RESTORE_HOURS_SQL} >= 0
                                  THEN MAX(0.0, {RESTORE_HOURS_SQL} - {LOGISTIC_DELAY_HOURS_SQL})
                                  ELSE 0.0 END), 0.0) AS repair_time_hours,
                SUM(CASE WHEN {has_times} AND {RESTORE_HOURS_SQL} >= 0 AND fe.restored_at_source = 'close'
                         THEN 1 ELSE 0 END) AS restore_close_fallback,
                SUM(CASE WHEN fe.failed_at IS NULL THEN 1 ELSE 0 END) AS missing_failed_at,
                SUM(CASE WHEN fe.failed_at IS NOT NULL AND fe.restored_at IS NULL THEN 1 ELSE 0 END)
                    AS missing_restored_at,
                SUM(CASE WHEN {has_times} AND COALESCE({RESTORE_HOURS_SQL} >= 0, 0) = 0 THEN 1 ELSE 0 END)
                    AS restore_inconsistent,
                COALESCE(SUM(CASE WHEN fe.active_repair_hours > 0 THEN fe.active_repair_hours ELSE 0.0 END), 0.0)
                    AS repair_hours,
                SUM(CASE WHEN fe.active_repair_hours > 0 THEN 1 ELSE 0 END) AS repair_count,
                SUM(CASE WHEN {complete} THEN 1 ELSE 0 END) AS complete,
                SUM(CASE WHEN {MODE_SQL} IS NULL THEN 1 ELSE 0 END) AS missing_mode,
                SUM(CASE WHEN NOT {CAUSE_CODED_SQL} THEN 1 ELSE 0 END) AS missing_cause,
                SUM(CASE WHEN {MECHANISM_SQL} IS NULL THEN 1 ELSE 0 END) AS missing_mechanism,
                SUM(CASE WHEN NOT {complete}
                          OR (di.id IS NOT NULL AND fe.failed_at IS NOT NULL
                              AND (julianday(fe.failed_at) - julianday(COALESCE(di.observed_at, di.submitted_at))) * 24.0 > 1.0)
                     THEN 1 ELSE 0 END) AS to_check
         {from}
         GROUP BY e.id
         ORDER BY downtime DESC, failures DESC, e.asset_id_code ASC",
        from = scope_from_sql()
    );
    let rows = db
        .query_all(Statement::from_sql_and_values(DbBackend::Sqlite, sql, scope.binds()))
        .await?;
    rows.iter()
        .map(|r| {
            Ok(AssetAgg {
                equipment_id: get(r, "id")?,
                asset_code: get(r, "asset_id_code")?,
                asset_name: get(r, "name")?,
                class_id: get(r, "class_id")?,
                class_name: get(r, "class_name")?,
                failures: get(r, "failures")?,
                downtime: get(r, "downtime")?,
                restore_hours: get(r, "restore_hours")?,
                restore_count: get(r, "restore_count")?,
                repair_time_hours: get(r, "repair_time_hours")?,
                restore_close_fallback: get(r, "restore_close_fallback")?,
                missing_failed_at: get(r, "missing_failed_at")?,
                missing_restored_at: get(r, "missing_restored_at")?,
                restore_inconsistent: get(r, "restore_inconsistent")?,
                repair_hours: get(r, "repair_hours")?,
                repair_count: get(r, "repair_count")?,
                complete: get(r, "complete")?,
                missing_mode: get(r, "missing_mode")?,
                missing_cause: get(r, "missing_cause")?,
                missing_mechanism: get(r, "missing_mechanism")?,
                to_check: get(r, "to_check")?,
            })
        })
        .collect()
}

/// Coding completeness of the failure records of a scope.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct CodingCounts {
    pub records: i64,
    pub complete: i64,
    pub missing_mode: i64,
    pub missing_cause: i64,
    pub missing_mechanism: i64,
}

impl CodingCounts {
    pub(crate) fn of(aggs: &[AssetAgg]) -> Self {
        Self {
            records: aggs.iter().map(|a| a.failures).sum(),
            complete: aggs.iter().map(|a| a.complete).sum(),
            missing_mode: aggs.iter().map(|a| a.missing_mode).sum(),
            missing_cause: aggs.iter().map(|a| a.missing_cause).sum(),
            missing_mechanism: aggs.iter().map(|a| a.missing_mechanism).sum(),
        }
    }

    /// Complete / records (0–1); `None` without records.
    #[must_use]
    pub fn share(&self) -> Option<f64> {
        (self.records > 0).then(|| self.complete as f64 / self.records as f64)
    }
}

/// Coding completeness of a scope (the quality page; the same numbers as [`fleet_kpis`]).
pub async fn coding_counts(db: &impl ConnectionTrait, scope: &FleetScope) -> AppResult<CodingCounts> {
    Ok(CodingCounts::of(&load_asset_aggs(db, scope).await?))
}

/// Hours of one equipment over the scope and their basis (`study::clock` source).
#[derive(Debug, Clone, Copy)]
pub(crate) struct AssetHours {
    pub hours: f64,
    pub source: &'static str,
}

/// Least share of an equipment's window that its meter or runtime log must cover for its
/// operating hours to be used; below it the equipment counts calendar hours (module header).
pub const MIN_OPERATING_COVERAGE: f64 = 0.95;

/// A stored instant: RFC 3339, SQLite `YYYY-MM-DD HH:MM:SS` or a bare `YYYY-MM-DD` (start of the
/// day, UTC). Unreadable or empty values give `None` (no clipping).
pub(crate) fn stored_instant(raw: Option<&str>) -> Option<DateTime<Utc>> {
    let raw = raw?.trim();
    parse_instant_opt(Some(raw)).or_else(|| {
        chrono::NaiveDate::parse_from_str(raw, "%Y-%m-%d")
            .ok()
            .and_then(|d| d.and_hms_opt(0, 0, 0))
            .map(|n| n.and_utc())
    })
}

/// Hours of one equipment over its window: operating hours when its clock covers the window
/// (at least [`MIN_OPERATING_COVERAGE`]), calendar hours otherwise.
pub(crate) fn asset_hours(clock: &StudyClock, lo: DateTime<Utc>, hi: DateTime<Utc>) -> AssetHours {
    if clock.is_operating() && clock.coverage(lo, hi) >= MIN_OPERATING_COVERAGE {
        AssetHours {
            hours: clock.hours_between(lo, hi),
            source: clock.source(),
        }
    } else {
        AssetHours {
            hours: StudyClock::Calendar.hours_between(lo, hi),
            source: SOURCE_CALENDAR,
        }
    }
}

/// Hours of one equipment and the part of the period they cover.
#[derive(Debug, Clone, Copy)]
pub(crate) struct ObservedHours {
    pub hours: f64,
    pub source: &'static str,
    pub observed: Observation,
}

/// Every equipment of the scope's fleet observed during the window (with or without failures) and
/// its hours over its own observed window ([`observations`]).
pub(crate) async fn fleet_hours(db: &DatabaseConnection, scope: &FleetScope) -> AppResult<HashMap<i64, ObservedHours>> {
    let observed = observations(db, scope).await?;
    let mut out = HashMap::with_capacity(observed.len());
    for (id, observed) in observed {
        let clock = load_clock(db, id).await?;
        let AssetHours { hours, source } = asset_hours(&clock, observed.start, observed.end);
        out.insert(
            id,
            ObservedHours {
                hours,
                source,
                observed,
            },
        );
    }
    Ok(out)
}

/// Unplanned failure records of the scope's class / org node whose failure date cannot be read:
/// they belong to no window, so they are left out of the MTBF (and counted).
pub(crate) async fn missing_date_count(db: &impl ConnectionTrait, scope: &FleetScope) -> AppResult<i64> {
    let row = db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT COUNT(fe.id) AS n FROM failure_events fe
             JOIN equipment e ON e.id = fe.equipment_id AND e.deleted_at IS NULL
             LEFT JOIN org_nodes n ON n.id = e.installed_at_node_id
             WHERE COALESCE(fe.is_planned, 0) = 0
               AND datetime(COALESCE(fe.failed_at, fe.detected_at, fe.created_at)) IS NULL
               AND (? IS NULL OR e.class_id = ?)
               AND (? IS NULL OR n.ancestor_path LIKE '%/' || ? || '/%')",
            [
                opt_i64(scope.equipment_class_id),
                opt_i64(scope.equipment_class_id),
                opt_i64(scope.org_node_id),
                opt_i64(scope.org_node_id),
            ],
        ))
        .await?;
    match row {
        Some(r) => get(&r, "n"),
        None => Ok(0),
    }
}

/// Unplanned failure records of the scope's window, class and org node dated outside their
/// equipment's service period (before commissioning or after decommissioning): no hours stand
/// behind them, so they are out of every figure (and counted).
pub(crate) async fn outside_service_count(db: &impl ConnectionTrait, scope: &FleetScope) -> AppResult<i64> {
    let row = db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            format!(
                "SELECT COUNT(fe.id) AS n {} AND NOT {}",
                window_from_sql(),
                in_service_sql()
            ),
            scope.binds(),
        ))
        .await?;
    match row {
        Some(r) => get(&r, "n"),
        None => Ok(0),
    }
}

fn mean(sum: f64, n: i64) -> Option<f64> {
    (n > 0 && sum.is_finite()).then(|| sum / n as f64)
}

/// MTBF / (MTBF + mean down time), for the fleet and for one equipment: A_o with the MTTR, A_i with
/// the mean repair time. `None` when either is not given.
pub(crate) fn availability_of(mtbf: Option<f64>, down: Option<f64>) -> Option<f64> {
    match (mtbf, down) {
        (Some(b), Some(r)) if b + r > 0.0 => Some(b / (b + r)),
        _ => None,
    }
}

/// The fleet figures from per-equipment aggregates and hours (definitions: module header).
/// `missing_date` = [`missing_date_count`], `outside_service` = [`outside_service_count`] of the
/// scope.
pub(crate) fn kpis_of(
    scope: &FleetScope,
    aggs: &[AssetAgg],
    hours: &HashMap<i64, ObservedHours>,
    missing_date: i64,
    outside_service: i64,
) -> FleetKpis {
    let sum_i = |f: fn(&AssetAgg) -> i64| aggs.iter().map(f).sum::<i64>();
    let sum_f = |f: fn(&AssetAgg) -> f64| aggs.iter().map(f).sum::<f64>();
    let exposure: f64 = hours.values().map(|h| h.hours.max(0.0)).sum();
    let operating = hours.values().filter(|h| h.source != SOURCE_CALENDAR).count() as i64;
    let failures = sum_i(|a| a.failures);
    // Every unplanned failure of the scope counts (CMMS Advisor ruling 2026-11-05), except the one
    // that starts the clock of its equipment: no time was observed before it (`study::observation`).
    let opening = hours.values().map(|h| h.observed.opening_failures).sum::<i64>();
    let eligible = failures - opening;
    let coding = CodingCounts::of(aggs);
    let too_short = scope.window_too_short();
    // The same minimum for the time really observed: at least one equipment must reach it, so a
    // class of one equipment says what the equipment itself says.
    let observation_too_short = !too_short && !hours.is_empty() && !hours.values().any(|h| h.observed.long_enough());
    let rates_available_from = hours
        .values()
        .filter(|_| observation_too_short)
        .filter_map(|h| h.observed.rates_available_from())
        .min();
    let rate = |v: Option<f64>| if too_short || observation_too_short { None } else { v };

    let mtbf = rate((eligible > 0 && exposure > 0.0).then(|| exposure / eligible as f64));
    let mttr = rate(mean(sum_f(|a| a.restore_hours), sum_i(|a| a.restore_count)));
    let repair = rate(mean(sum_f(|a| a.repair_hours), sum_i(|a| a.repair_count)));
    let mrt = rate(mean(sum_f(|a| a.repair_time_hours), sum_i(|a| a.restore_count)));
    let ao = availability_of(mtbf, mttr);
    FleetKpis {
        period_start: scope.start.to_rfc3339(),
        period_end: scope.end.to_rfc3339(),
        window_too_short: too_short,
        observation_too_short,
        rates_available_from: rates_available_from.map(|t| t.to_rfc3339()),
        partly_observed_count: hours.values().filter(|h| h.observed.from_first_trace).count() as i64,
        equipment_count: hours.len() as i64,
        failure_count: failures,
        downtime_hours: sum_f(|a| a.downtime),
        exposure_hours: exposure,
        availability_operational: ao,
        availability_inherent: availability_of(mtbf, mrt),
        mean_repair_time_hours: mrt,
        restore_close_fallback_count: sum_i(|a| a.restore_close_fallback),
        mtbf_hours: mtbf,
        eligible_failure_count: eligible,
        mtbf_excluded_opening: opening,
        mtbf_excluded_missing_date: missing_date,
        mtbf_excluded_outside_service: outside_service,
        mttr_hours: mttr,
        restore_count: sum_i(|a| a.restore_count),
        restore_excluded_missing_failed_at: sum_i(|a| a.missing_failed_at),
        restore_excluded_missing_restored_at: sum_i(|a| a.missing_restored_at),
        restore_excluded_inconsistent: sum_i(|a| a.restore_inconsistent),
        mean_active_repair_hours: repair,
        active_repair_count: sum_i(|a| a.repair_count),
        repair_excluded_missing_hours: failures - sum_i(|a| a.repair_count),
        data_quality: coding.share(),
        records_complete: coding.complete,
        records_missing_mode: coding.missing_mode,
        records_missing_cause: coding.missing_cause,
        records_missing_mechanism: coding.missing_mechanism,
        operating_basis_count: operating,
        calendar_basis_count: hours.len() as i64 - operating,
    }
}

/// The fleet figures of a scope — the entry point Analytique and any other screen call.
pub async fn fleet_kpis(db: &DatabaseConnection, scope: &FleetScope) -> AppResult<FleetKpis> {
    let aggs = load_asset_aggs(db, scope).await?;
    let hours = fleet_hours(db, scope).await?;
    let missing_date = missing_date_count(db, scope).await?;
    let outside_service = outside_service_count(db, scope).await?;
    Ok(kpis_of(scope, &aggs, &hours, missing_date, outside_service))
}

/// Org nodes holding equipment and equipment classes in use (the filters of the fleet screens).
pub(crate) async fn filter_options(db: &DatabaseConnection) -> AppResult<(Vec<FilterOption>, Vec<FilterOption>)> {
    let org_nodes = db
        .query_all(Statement::from_string(
            DbBackend::Sqlite,
            "SELECT DISTINCT n.id, n.name, n.depth, n.ancestor_path FROM org_nodes n
             WHERE n.deleted_at IS NULL AND EXISTS (
                SELECT 1 FROM equipment e JOIN org_nodes h ON h.id = e.installed_at_node_id
                WHERE e.deleted_at IS NULL AND h.ancestor_path LIKE '%/' || n.id || '/%')
             ORDER BY n.ancestor_path ASC"
                .to_string(),
        ))
        .await?
        .iter()
        .map(|r| {
            Ok(FilterOption {
                id: get(r, "id")?,
                label: get(r, "name")?,
                depth: get(r, "depth")?,
            })
        })
        .collect::<AppResult<Vec<_>>>()?;
    let equipment_classes = db
        .query_all(Statement::from_string(
            DbBackend::Sqlite,
            "SELECT DISTINCT ec.id, ec.name FROM equipment_classes ec
             JOIN equipment e ON e.class_id = ec.id AND e.deleted_at IS NULL
             ORDER BY ec.name ASC"
                .to_string(),
        ))
        .await?
        .iter()
        .map(|r| {
            Ok(FilterOption {
                id: get(r, "id")?,
                label: get(r, "name")?,
                depth: 0,
            })
        })
        .collect::<AppResult<Vec<_>>>()?;
    Ok((org_nodes, equipment_classes))
}
