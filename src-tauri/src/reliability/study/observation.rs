//! Observed part of a period, per equipment: the one rule every live MTBF and availability uses
//! (fleet, class and equipment figures, `study::fleet_kpis`; the equipment source of a system
//! model, `study::system_model`).
//!
//! An equipment counts hours only while its failures could be recorded. Hours before that would be
//! read as failure-free and raise the MTBF, so its window starts at the latest of:
//! - the start of the period;
//! - its commissioning date, when filled in;
//! - its first trace in Maintafox: the earliest of its creation and of the events dated on it
//!   (failure, work start, request, imported history, run-hour log, meter reading), each at the
//!   time it happened, not when it was typed in or received by sync. An event dated in the future
//!   or before the commissioning date is not a trace.
//!
//! It ends at the end of the period or at the decommissioning date. Nothing is written on the
//! equipment: a missing commissioning date stays missing.
//!
//! # The failure that starts the clock
//! When the first trace is itself an unplanned failure, the hours start at that failure: counting
//! it would add a failure with no time before it. It is left out of the MTBF only
//! ([`Observation::opening_failures`]); it stays in the number of failures, the downtime and the
//! time to restore. The work order, request or history record a failure came from is the same event
//! as the failure, so it is not a trace of its own.
//!
//! # Limits
//! An imported history with gaps after its first record still counts the gaps as observed.
//!
//! # Cost
//! One query for the whole scope. Events are looked up (by the indexes on the equipment) only for
//! an equipment created after both the period start and its commissioning date: for the others the
//! creation already covers the window. `CROSS JOIN` fixes the join order: without statistics SQLite
//! starts from the wrong table.

use std::collections::HashMap;

use chrono::{DateTime, Duration, Utc};
use sea_orm::{ConnectionTrait, DbBackend, Statement};

use crate::errors::AppResult;
use crate::reliability::study::fleet_kpis::{stored_instant, FleetScope, FAILURE_DATE_SQL, MIN_RATE_WINDOW_DAYS};
use crate::reliability::study::store::{get, opt_i64};

/// Observed window of one equipment inside a period.
#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) struct Observation {
    pub start: DateTime<Utc>,
    pub end: DateTime<Utc>,
    /// The window starts at the first trace, after the period start and the commissioning date.
    pub from_first_trace: bool,
    /// Unplanned failures at `start` when they are the first trace: not counted in the MTBF.
    pub opening_failures: i64,
    pub commissioning_missing: bool,
    /// The window ends at the decommissioning date: it cannot get longer.
    pub ended: bool,
}

impl Observation {
    /// Observed for the shortest window that gives MTBF, MTTR and A_o.
    #[must_use]
    pub fn long_enough(&self) -> bool {
        self.end - self.start >= Duration::days(MIN_RATE_WINDOW_DAYS)
    }

    /// When the window reaches that minimum; `None` when it already does or never will.
    #[must_use]
    pub fn rates_available_from(&self) -> Option<DateTime<Utc>> {
        (!self.long_enough() && !self.ended).then(|| self.start + Duration::days(MIN_RATE_WINDOW_DAYS))
    }
}

/// What the database knows of one equipment (dates already read by SQLite `datetime`).
#[derive(Debug, Clone, Copy, Default)]
pub(crate) struct Traces {
    pub commissioned: Option<DateTime<Utc>>,
    pub decommissioned: Option<DateTime<Utc>>,
    pub created: Option<DateTime<Utc>>,
    pub first_event: Option<DateTime<Utc>>,
    /// Unplanned failures dated at `first_event`.
    pub failures_at_first_event: i64,
}

/// The observed window (module header); `None` when the equipment was not observed at any time of
/// the period.
pub(crate) fn observe(period_start: DateTime<Utc>, period_end: DateTime<Utc>, t: &Traces) -> Option<Observation> {
    let known = t.commissioned.map_or(period_start, |c| c.max(period_start));
    let first_trace = match (t.created, t.first_event) {
        (Some(c), Some(e)) => c.min(e),
        (c, e) => c.or(e)?,
    };
    let from_first_trace = first_trace > known;
    let start = first_trace.max(known);
    let end = t.decommissioned.map_or(period_end, |d| d.min(period_end));
    let opened_by_event = from_first_trace && t.first_event == Some(start) && t.created != Some(start);
    (end > start).then_some(Observation {
        start,
        end,
        from_first_trace,
        opening_failures: if opened_by_event { t.failures_at_first_event } else { 0 },
        commissioning_missing: t.commissioned.is_none(),
        ended: t.decommissioned.is_some_and(|d| d <= period_end),
    })
}

/// Earliest `date` of the rows `from … where …` of the equipment `f`, among the valid traces.
fn first_event_sql(date: &str, from: &str, condition: &str) -> String {
    format!(
        "COALESCE((SELECT MIN(datetime({date})) FROM {from}
                   WHERE {condition}
                     AND datetime({date}) <= f.now_at
                     AND (f.commissioned IS NULL OR datetime({date}) >= f.commissioned)), '9999')"
    )
}

fn traces_sql() -> String {
    let from_failure = |source: &str, id: &str| {
        format!("SELECT 1 FROM failure_events x WHERE x.source_type = '{source}' AND x.source_id = {id}")
    };
    let failure = first_event_sql(
        "COALESCE(fe.failed_at, fe.detected_at, fe.created_at)",
        "failure_events fe",
        "fe.equipment_id = f.id",
    );
    let work = first_event_sql(
        "COALESCE(wo.actual_start, wo.actual_end)",
        "work_orders wo",
        &format!(
            "wo.equipment_id = f.id AND NOT EXISTS ({})",
            from_failure("work_order", "wo.id")
        ),
    );
    let request = first_event_sql(
        "COALESCE(di.observed_at, di.submitted_at)",
        "intervention_requests di",
        "di.equipment_id = f.id AND NOT EXISTS (
             SELECT 1 FROM work_orders w CROSS JOIN failure_events x
              WHERE w.source_di_id = di.id AND x.source_type = 'work_order' AND x.source_id = w.id)",
    );
    let history = first_event_sql(
        "h.started_at",
        "wo_history_records h",
        &format!(
            "h.equipment_id = f.id AND NOT EXISTS ({})",
            from_failure("history_record", "h.id")
        ),
    );
    let run_hours = first_event_sql("rl.recorded_at", "runtime_exposure_logs rl", "rl.equipment_id = f.id");
    let reading = first_event_sql(
        "mr.reading_at",
        "equipment_meters m CROSS JOIN asset_meter_readings mr",
        &format!(
            "m.equipment_id = f.id AND mr.meter_id = m.id AND {}",
            crate::assets::meters::VALID_READING_SQL
        ),
    );
    // ?1 now, ?2 period start, ?3 class, ?4 org node. MATERIALIZED: the first event is worked out
    // once per equipment, not at each mention.
    format!(
        "WITH fleet AS (
            SELECT e.id,
                   datetime(e.commissioning_date) AS commissioned,
                   datetime(e.decommissioned_at) AS decommissioned,
                   CASE WHEN datetime(e.created_at) <= datetime(?1) THEN datetime(e.created_at) END AS created,
                   datetime(?1) AS now_at,
                   datetime(?2) AS period_from
              FROM equipment e LEFT JOIN org_nodes n ON n.id = e.installed_at_node_id
             WHERE e.deleted_at IS NULL
               AND (?3 IS NULL OR e.class_id = ?3)
               AND (?4 IS NULL OR n.ancestor_path LIKE '%/' || ?4 || '/%')),
         traced AS MATERIALIZED (
            SELECT f.id, f.commissioned, f.decommissioned, f.created,
                   CASE WHEN f.created <= MAX(f.period_from, COALESCE(f.commissioned, '')) THEN NULL
                        ELSE NULLIF(MIN({failure}, {work}, {request}, {history}, {run_hours}, {reading}), '9999')
                   END AS first_event
              FROM fleet f)
         SELECT t.id, t.commissioned, t.decommissioned, t.created, t.first_event,
                CASE WHEN t.first_event IS NULL THEN 0 ELSE (
                    SELECT COUNT(*) FROM failure_events fe
                     WHERE fe.equipment_id = t.id AND COALESCE(fe.is_planned, 0) = 0
                       AND {FAILURE_DATE_SQL} = t.first_event) END AS failures_at_first_event
           FROM traced t"
    )
}

/// Observed window of every equipment of the scope (class, org node) observed during its period.
pub(crate) async fn observations(
    db: &impl ConnectionTrait,
    scope: &FleetScope,
) -> AppResult<HashMap<i64, Observation>> {
    let rows = db
        .query_all(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            traces_sql(),
            [
                crate::clock::now().to_rfc3339().into(),
                scope.start.to_rfc3339().into(),
                opt_i64(scope.equipment_class_id),
                opt_i64(scope.org_node_id),
            ],
        ))
        .await?;
    let mut out = HashMap::with_capacity(rows.len());
    for r in &rows {
        let date = |column: &str| -> AppResult<Option<DateTime<Utc>>> {
            let raw: Option<String> = get(r, column)?;
            Ok(stored_instant(raw.as_deref()))
        };
        let traces = Traces {
            commissioned: date("commissioned")?,
            decommissioned: date("decommissioned")?,
            created: date("created")?,
            first_event: date("first_event")?,
            failures_at_first_event: get(r, "failures_at_first_event")?,
        };
        if let Some(o) = observe(scope.start, scope.end, &traces) {
            out.insert(get(r, "id")?, o);
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::TimeZone;

    fn day(m: u32, d: u32) -> DateTime<Utc> {
        Utc.with_ymd_and_hms(2026, m, d, 0, 0, 0).unwrap()
    }

    fn year(t: &Traces) -> Option<Observation> {
        observe(day(1, 1), day(12, 25), t)
    }

    #[test]
    fn the_window_starts_at_the_latest_known_date() {
        // Entered on November 1 without a commissioning date: nothing is counted before.
        let entered = Traces {
            created: Some(day(11, 1)),
            ..Traces::default()
        };
        let o = year(&entered).expect("observed");
        assert_eq!((o.start, o.end), (day(11, 1), day(12, 25)));
        assert!(o.from_first_trace && o.commissioning_missing && !o.long_enough());
        assert_eq!(o.rates_available_from(), Some(day(11, 1) + Duration::days(90)));

        // An old commissioning date does not reopen the months before the first trace.
        let old = Traces {
            commissioned: Some(Utc.with_ymd_and_hms(2015, 3, 1, 0, 0, 0).unwrap()),
            ..entered
        };
        let o = year(&old).expect("observed");
        assert_eq!(o.start, day(11, 1));
        assert!(o.from_first_trace && !o.commissioning_missing);

        // Entered before its commissioning: the commissioning date starts the window.
        let planned = Traces {
            commissioned: Some(day(6, 1)),
            created: Some(day(3, 1)),
            ..Traces::default()
        };
        let o = year(&planned).expect("observed");
        assert_eq!(o.start, day(6, 1));
        assert!(!o.from_first_trace && o.long_enough() && o.rates_available_from().is_none());

        // Known before the period: the whole period.
        let known = Traces {
            created: Some(Utc.with_ymd_and_hms(2024, 1, 1, 0, 0, 0).unwrap()),
            ..Traces::default()
        };
        let o = year(&known).expect("observed");
        assert_eq!(o.start, day(1, 1));
        assert!(!o.from_first_trace);
    }

    #[test]
    fn only_a_failure_that_starts_the_clock_is_left_out() {
        let t = Traces {
            created: Some(day(11, 1)),
            first_event: Some(day(5, 1)),
            failures_at_first_event: 1,
            ..Traces::default()
        };
        let o = year(&t).expect("observed");
        assert_eq!((o.start, o.opening_failures), (day(5, 1), 1));
        // The commissioning date or the period starts the clock: every failure counts.
        let commissioned = Traces {
            commissioned: Some(day(5, 1)),
            ..t
        };
        assert_eq!(year(&commissioned).expect("observed").opening_failures, 0);
        let later = observe(day(6, 1), day(12, 25), &t).expect("observed");
        assert_eq!((later.start, later.opening_failures), (day(6, 1), 0));
        // Entered before the event: the creation started the clock.
        let created_first = Traces {
            created: Some(day(4, 1)),
            ..t
        };
        assert_eq!(year(&created_first).expect("observed").opening_failures, 0);
    }

    #[test]
    fn a_retired_or_untraced_equipment() {
        let retired = Traces {
            created: Some(day(2, 1)),
            decommissioned: Some(day(3, 1)),
            ..Traces::default()
        };
        let o = year(&retired).expect("observed");
        assert_eq!((o.start, o.end), (day(2, 1), day(3, 1)));
        // Too short, and it will never be longer: no date is promised.
        assert!(!o.long_enough() && o.rates_available_from().is_none());
        // Retired before its first trace, or no trace at all: not observed.
        let before = Traces {
            decommissioned: Some(day(1, 15)),
            ..retired
        };
        assert!(year(&before).is_none());
        assert!(year(&Traces::default()).is_none());
    }
}
