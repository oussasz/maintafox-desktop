//! The due-day rule (`pm::due_day`), with the clock just after local midnight.
//!
//! The PC is one hour ahead of UTC and it is 00:30 on 25 December: in UTC it is still the 24th.
//! Due dates and windows are written as the generation writes them (`pm::schedule::time_window`).

use chrono::{DateTime, FixedOffset, SecondsFormat, Utc};
use sea_orm::{ConnectionTrait, Database, DatabaseConnection, DbBackend, Statement};

use super::due_day::{timing_days, PmDays};
use super::schedule::{classify_timing, time_window, Tolerance, ToleranceUnit};

const TODAY: &str = "today";
const NEXT: &str = "next 7 days";
const LATE: &str = "overdue";
const NONE: &str = "none";

fn utc(text: &str) -> DateTime<Utc> {
    DateTime::parse_from_rfc3339(text).expect("instant").with_timezone(&Utc)
}

fn half_past_midnight() -> PmDays {
    PmDays::at_offset(
        utc("2026-12-24T23:30:00Z"),
        FixedOffset::east_opt(3600).expect("offset"),
    )
}

fn late_days(days: f64) -> Tolerance {
    Tolerance {
        unit: ToleranceUnit::Days,
        early: 0.0,
        late: days,
    }
}

/// The window end the generation stores for an occurrence due at `due`.
fn window_end(due: &str, tolerance: Option<&Tolerance>) -> String {
    time_window(utc(due), None, tolerance)
        .1
        .to_rfc3339_opts(SecondsFormat::Secs, true)
}

/// Which of the three figures counts a pending occurrence. Fails if two do.
async fn bucket(db: &DatabaseConnection, days: &PmDays, due: &str, end: Option<&str>) -> &'static str {
    let sql = format!(
        "SELECT ({}) AS late, ({}) AS today, ({}) AS next \
         FROM (SELECT ? AS due_at, ? AS window_end_at, 'generated' AS status, \
         NULL AS linked_work_order_id) po",
        days.overdue_sql(),
        days.due_today_sql(),
        days.due_next_sql(7)
    );
    let row = db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            sql,
            [due.into(), end.map(str::to_string).into()],
        ))
        .await
        .expect("query")
        .expect("row");
    let hit = |column: &str| row.try_get::<i64>("", column).expect(column) == 1;
    let found: Vec<&'static str> = [("late", LATE), ("today", TODAY), ("next", NEXT)]
        .into_iter()
        .filter(|(column, _)| hit(column))
        .map(|(_, name)| name)
        .collect();
    assert!(found.len() <= 1, "due {due} is counted twice: {found:?}");
    found.first().copied().unwrap_or(NONE)
}

async fn memory() -> DatabaseConnection {
    let db = Database::connect("sqlite::memory:").await.expect("database");
    // "Overdue" looks at the linked order; here there is none.
    for sql in [
        "CREATE TABLE work_orders (id INTEGER, status_id INTEGER)",
        "CREATE TABLE work_order_statuses (id INTEGER, code TEXT)",
    ] {
        db.execute(Statement::from_string(DbBackend::Sqlite, sql.to_string()))
            .await
            .expect("table");
    }
    db
}

#[tokio::test]
async fn a_calendar_due_date_is_a_day_of_the_pc() {
    let db = memory().await;
    let days = half_past_midnight();
    for (due, expected) in [
        ("2026-12-24T00:00:00Z", LATE),
        ("2026-12-25T00:00:00Z", TODAY),
        ("2026-12-26T00:00:00Z", NEXT),
        ("2026-12-31T00:00:00Z", NEXT),
        ("2027-01-01T00:00:00Z", NEXT),
        ("2027-01-02T00:00:00Z", NONE),
    ] {
        let end = window_end(due, None);
        assert_eq!(
            bucket(&db, &days, due, Some(&end)).await,
            expected,
            "fixed plan due {due}"
        );
        assert_eq!(bucket(&db, &days, due, None).await, expected, "no window, due {due}");
    }
}

#[tokio::test]
async fn a_due_date_with_a_real_time_is_the_pc_day_at_that_moment() {
    let db = memory().await;
    let days = half_past_midnight();
    // A floating plan (last completion + interval) or a meter reading.
    for (due, expected) in [
        ("2026-12-23T22:30:00Z", LATE),
        // 00:10 on the 25th here, the 24th in UTC.
        ("2026-12-24T23:10:00Z", TODAY),
        ("2026-12-30T23:30:00Z", NEXT),
        // 00:30 on 1 January here: the 7th day.
        ("2026-12-31T23:30:00Z", NEXT),
        // 00:30 on 2 January here: the 8th day.
        ("2027-01-01T23:30:00Z", NONE),
    ] {
        let end = window_end(due, None);
        assert_eq!(bucket(&db, &days, due, Some(&end)).await, expected, "due {due}");
    }
}

#[tokio::test]
async fn an_occurrence_is_late_only_after_its_tolerance() {
    let db = memory().await;
    let days = half_past_midnight();
    let three = late_days(3.0);
    for (due, expected) in [
        // Last day on time: the 24th.
        ("2026-12-21T00:00:00Z", LATE),
        // Past its due day, still inside its tolerance (last day the 25th): in no figure.
        ("2026-12-22T00:00:00Z", NONE),
        ("2026-12-25T00:00:00Z", TODAY),
    ] {
        let end = window_end(due, Some(&three));
        assert_eq!(bucket(&db, &days, due, Some(&end)).await, expected, "due {due}");
    }
    // Real time: due at 00:30 on the 23rd here, two days of tolerance: last day the 25th.
    let due = "2026-12-22T23:30:00Z";
    let end = window_end(due, Some(&late_days(2.0)));
    assert_eq!(bucket(&db, &days, due, Some(&end)).await, NONE);
    let end = window_end(due, Some(&late_days(1.0)));
    assert_eq!(bucket(&db, &days, due, Some(&end)).await, LATE);
}

#[tokio::test]
async fn closed_occurrences_are_never_overdue() {
    let db = memory().await;
    let days = half_past_midnight();
    for status in ["completed", "cancelled", "missed"] {
        let row = db
            .query_one(Statement::from_sql_and_values(
                DbBackend::Sqlite,
                format!(
                    "SELECT ({}) AS late FROM (SELECT '2026-12-01T00:00:00Z' AS due_at, \
                     NULL AS window_end_at, ? AS status, NULL AS linked_work_order_id) po",
                    days.overdue_sql()
                ),
                [status.into()],
            ))
            .await
            .expect("query")
            .expect("row");
        assert_eq!(row.try_get::<i64>("", "late").expect("late"), 0, "{status}");
    }
}

/// The timing recorded for work done at `done` on a PC `seconds` from UTC, the plan date being
/// due at `due` with `tolerance`.
async fn timing(
    db: &DatabaseConnection,
    seconds: i32,
    due: &str,
    tolerance: Option<&Tolerance>,
    done: &str,
) -> Option<&'static str> {
    let (start, end) = time_window(utc(due), None, tolerance);
    let stored = |at: DateTime<Utc>| at.to_rfc3339_opts(SecondsFormat::Secs, true);
    let days = PmDays::at_offset(utc(done), FixedOffset::east_opt(seconds).expect("offset"));
    let sql = format!(
        "SELECT {} FROM (SELECT ? AS due_at, ? AS window_start_at, ? AS window_end_at) po",
        days.timing_columns_sql("?")
    );
    let row = db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            sql,
            [done.into(), due.into(), start.map(stored).into(), stored(end).into()],
        ))
        .await
        .expect("query")
        .expect("row");
    classify_timing((None, None), None, timing_days(&row).expect("days"))
}

#[tokio::test]
async fn work_is_on_time_up_to_local_midnight_of_the_last_day() {
    let db = memory().await;
    let due = "2026-12-20T00:00:00Z";
    // One hour ahead of UTC, then five hours behind: 23:30 on the 20th, then 00:30 on the 21st.
    for (seconds, done, expected) in [
        (3600, "2026-12-20T22:30:00Z", "on_time"),
        (3600, "2026-12-20T23:30:00Z", "late"),
        (-18000, "2026-12-21T04:30:00Z", "on_time"),
        (-18000, "2026-12-21T05:30:00Z", "late"),
    ] {
        assert_eq!(timing(&db, seconds, due, None, done).await, Some(expected), "{done}");
    }
}

#[tokio::test]
async fn a_tolerance_window_opens_and_closes_at_local_midnight() {
    let db = memory().await;
    let due = "2026-12-20T00:00:00Z";
    // From the 18th to the 21st.
    let tolerance = Tolerance {
        unit: ToleranceUnit::Days,
        early: 2.0,
        late: 1.0,
    };
    for (seconds, done, expected) in [
        (3600, "2026-12-17T22:30:00Z", "early"),
        (3600, "2026-12-17T23:30:00Z", "on_time"),
        (3600, "2026-12-21T22:30:00Z", "on_time"),
        (3600, "2026-12-21T23:30:00Z", "late"),
        (-18000, "2026-12-18T04:30:00Z", "early"),
        (-18000, "2026-12-18T05:30:00Z", "on_time"),
        (-18000, "2026-12-22T04:30:00Z", "on_time"),
        (-18000, "2026-12-22T05:30:00Z", "late"),
    ] {
        assert_eq!(
            timing(&db, seconds, due, Some(&tolerance), done).await,
            Some(expected),
            "{done}"
        );
    }
    // A due date with a real time: 00:30 on the 21st one hour ahead, so the 21st is the last day.
    let floating = "2026-12-20T23:30:00Z";
    assert_eq!(
        timing(&db, 3600, floating, None, "2026-12-21T22:30:00Z").await,
        Some("on_time")
    );
    assert_eq!(
        timing(&db, 3600, floating, None, "2026-12-21T23:30:00Z").await,
        Some("late")
    );
}
