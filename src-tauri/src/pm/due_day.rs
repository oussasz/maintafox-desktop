//! The one rule of PM due dates, for every count and list of due occurrences.
//!
//! A due date is a calendar day of this PC, not a moment:
//! - a `due_at` at 00:00:00 UTC (calendar plans) is that day as written;
//! - a `due_at` with a real time (floating plan, meter reading, condition) is the PC's day at that
//!   moment.
//!
//! An occurrence can be done on time up to its due day plus the late tolerance its window holds;
//! it is late from the next day. So an occurrence is at most one of: late, due today, due in the
//! days after today. One that is past its due day but inside its tolerance is none of the three.
//! Work done is judged on the same days (`pm::schedule::classify_timing`): the day it ended (the
//! order's actual end, else the day it is recorded), against the first and last day of the window.
//!
//! The screens apply the same rule (`src/components/pm/pm-model.ts`, `pmDueDay`).

use chrono::{DateTime, Duration, Local, NaiveDate, Utc};
use sea_orm::{ConnectionTrait, DbBackend, QueryResult, Statement};

use super::queries::PM_PENDING_SQL;
use super::schedule::TimingDays;
use crate::errors::AppResult;

/// SQL predicate (occurrence `po`): the work of its order is done and the order not yet closed
/// (neither "Open (work to do)" nor closed, `wo::backlog`). The PM result is recorded at the
/// closing; until then the occurrence is not late.
pub const PM_WORK_FINISHED_SQL: &str = concat!(
    "EXISTS (SELECT 1 FROM work_orders fw JOIN work_order_statuses fs ON fs.id = fw.status_id \
     WHERE fw.id = po.linked_work_order_id AND fs.code NOT IN ",
    crate::wo_open_statuses_sql!(),
    " AND fs.code NOT IN ",
    crate::wo_closed_statuses_sql!(),
    ")"
);

/// Today and the PC's time zone at one instant: what a PM due date is judged against.
///
/// The methods give SQL over `pm_occurrences po`, without bind parameters: the only values written
/// into it are dates and the zone, both built here.
#[derive(Debug, Clone)]
pub struct PmDays {
    today: NaiveDate,
    /// SQLite date modifier taking a stored UTC instant to the PC's time.
    zone: String,
}

/// The calendar day an occurrence (`po`) is due, on the days of `zone` (a SQLite date modifier).
fn due_day_in(zone: &str) -> String {
    format!("CASE WHEN time(po.due_at) = '00:00:00' THEN date(po.due_at) ELSE date(po.due_at, '{zone}') END")
}

/// A window bound is a UTC day counted from the UTC day of `due_at`: it moves with the due day.
fn window_day_in(bound: &str, zone: &str) -> String {
    let due_day = due_day_in(zone);
    format!("date({bound}, printf('%+d days', CAST(julianday({due_day}) - julianday(date(po.due_at)) AS INTEGER)))")
}

fn last_on_time_day_in(zone: &str) -> String {
    window_day_in("COALESCE(po.window_end_at, po.due_at)", zone)
}

/// The last day on time of the plan date a work order (alias `wo`) was made from, on the PC's days:
/// the earliest of its occurrences that was not cancelled, NULL for an order without one.
pub fn wo_plan_day_sql() -> String {
    wo_plan_day_in("localtime")
}

/// [`wo_plan_day_sql`] on the days of `zone`, a SQLite date modifier.
pub(crate) fn wo_plan_day_in(zone: &str) -> String {
    format!(
        "(SELECT MIN({}) FROM pm_occurrences po WHERE po.linked_work_order_id = wo.id \
          AND po.due_at IS NOT NULL AND po.status <> 'cancelled')",
        last_on_time_day_in(zone)
    )
}

impl PmDays {
    /// The PC's days at `at`.
    pub fn at(at: DateTime<Utc>) -> Self {
        Self {
            today: at.with_timezone(&Local).date_naive(),
            zone: "localtime".to_string(),
        }
    }

    /// The days of a fixed offset, so that a test can stand just after local midnight.
    #[cfg(test)]
    pub(crate) fn at_offset(at: DateTime<Utc>, offset: chrono::FixedOffset) -> Self {
        Self {
            today: at.with_timezone(&offset).date_naive(),
            zone: format!("{:+} seconds", offset.local_minus_utc()),
        }
    }

    /// Today on these days.
    pub fn today(&self) -> NaiveDate {
        self.today
    }

    /// The calendar day of a stored UTC instant (`column`) on these days.
    pub fn day_sql(&self, column: &str) -> String {
        format!("date({column}, '{}')", self.zone)
    }

    /// The calendar day the occurrence is due.
    pub fn due_day_sql(&self) -> String {
        due_day_in(&self.zone)
    }

    /// The last day the occurrence can be done on time.
    fn last_on_time_day_sql(&self) -> String {
        last_on_time_day_in(&self.zone)
    }

    /// Columns over `po` that [`timing_days`] reads: the day of `done` (SQL of a stored UTC
    /// instant), the first day on time (NULL without an early bound) and the last one.
    pub fn timing_columns_sql(&self, done: &str) -> String {
        format!(
            "{} AS done_day, {} AS first_day, {} AS last_day",
            self.day_sql(done),
            window_day_in("po.window_start_at", &self.zone),
            self.last_on_time_day_sql()
        )
    }

    /// The days on which work done at `done_at` on the occurrence is judged.
    pub async fn timing_days_of(
        &self,
        db: &impl ConnectionTrait,
        occurrence_id: i64,
        done_at: &str,
    ) -> AppResult<Option<TimingDays>> {
        let sql = format!(
            "SELECT {} FROM pm_occurrences po WHERE po.id = ?",
            self.timing_columns_sql("?")
        );
        let row = db
            .query_one(Statement::from_sql_and_values(
                DbBackend::Sqlite,
                sql,
                [done_at.into(), occurrence_id.into()],
            ))
            .await?;
        Ok(row.as_ref().map(timing_days).transpose()?.flatten())
    }

    /// Past the last day it could be done on time, whatever its status. For a caller that decides
    /// itself which occurrences were still to do (history); counts of today use [`Self::overdue_sql`].
    pub fn late_sql(&self) -> String {
        format!(
            "po.due_at IS NOT NULL AND {} < '{}'",
            self.last_on_time_day_sql(),
            self.today
        )
    }

    /// Still to do and late: the "overdue" of every page. Work finished on its order is not.
    pub fn overdue_sql(&self) -> String {
        format!(
            "{PM_PENDING_SQL} AND NOT {PM_WORK_FINISHED_SQL} AND {}",
            self.late_sql()
        )
    }

    /// Due today or earlier (any status; the caller filters).
    pub fn due_by_today_sql(&self) -> String {
        format!("po.due_at IS NOT NULL AND {} <= '{}'", self.due_day_sql(), self.today)
    }

    /// Due today (any status; the caller filters).
    pub fn due_today_sql(&self) -> String {
        format!("po.due_at IS NOT NULL AND {} = '{}'", self.due_day_sql(), self.today)
    }

    /// Due after today, up to `days` days later (any status; the caller filters).
    pub fn due_next_sql(&self, days: i64) -> String {
        let due_day = self.due_day_sql();
        format!(
            "po.due_at IS NOT NULL AND {due_day} > '{}' AND {due_day} <= '{}'",
            self.today,
            self.today + Duration::days(days)
        )
    }
}

/// The days of a row selected with [`PmDays::timing_columns_sql`]; `None` when the work was not
/// done or the occurrence has no day.
pub fn timing_days(row: &QueryResult) -> AppResult<Option<TimingDays>> {
    let day = |column: &str| -> AppResult<Option<NaiveDate>> {
        Ok(row
            .try_get::<Option<String>>("", column)?
            .and_then(|text| text.parse().ok()))
    };
    let (Some(done), Some(last)) = (day("done_day")?, day("last_day")?) else {
        return Ok(None);
    };
    Ok(Some(TimingDays {
        done,
        first: day("first_day")?,
        last,
    }))
}
