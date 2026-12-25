//! Contractor company figures on a real migrated and seeded in-memory database.

use sea_orm::{ConnectionTrait, DatabaseConnection, DbBackend, Statement};

async fn exec(db: &DatabaseConnection, sql: &str) {
    db.execute(Statement::from_string(DbBackend::Sqlite, sql.to_string()))
        .await
        .unwrap_or_else(|e| panic!("{sql}: {e}"));
}

/// (orders closed with a due day, of which on time) of the contractor, on the days of `zone`.
async fn on_time(db: &DatabaseConnection, zone: &str) -> (i64, i64) {
    let sql = format!(
        "SELECT wo_closed_with_deadline, wo_on_time FROM ({}) WHERE name = 'Atelier'",
        super::queries::company_select(zone)
    );
    let row = db
        .query_one(Statement::from_string(DbBackend::Sqlite, sql))
        .await
        .expect("company")
        .expect("company row");
    (
        row.try_get("", "wo_closed_with_deadline")
            .expect("closed with a due day"),
        row.try_get("", "wo_on_time").expect("on time"),
    )
}

#[tokio::test]
async fn contractor_on_time_is_judged_by_day_on_the_pcs_days() {
    let db = crate::db::test_db::seeded().await;
    exec(
        &db,
        "INSERT INTO external_companies (name, service_domain, is_active) VALUES ('Atelier', 'mechanics', 1)",
    )
    .await;
    for (code, status, start, end, closed) in [
        // Closed after the planned minute, the same day: on time.
        (
            "C-SAME-DAY",
            "closed",
            "NULL",
            "'2026-12-20T08:00:00Z'",
            "2026-12-20T15:00:00Z",
        ),
        // 00:30 on the 21st on a PC one hour ahead: late there, on time on a PC at UTC.
        (
            "C-MIDNIGHT",
            "closed",
            "NULL",
            "'2026-12-20T12:00:00Z'",
            "2026-12-20T23:30:00Z",
        ),
        // No planned end: due on the day of the planned start.
        (
            "C-START-ONLY",
            "closed",
            "'2026-12-20T08:00:00Z'",
            "NULL",
            "2026-12-20T17:00:00Z",
        ),
        // No date at all: never judged.
        ("C-NO-DATE", "closed", "NULL", "NULL", "2026-12-20T17:00:00Z"),
        (
            "C-CANCELLED",
            "cancelled",
            "NULL",
            "'2026-12-20T12:00:00Z'",
            "2026-12-20T17:00:00Z",
        ),
    ] {
        exec(
            &db,
            &format!(
                "INSERT INTO work_orders (code, type_id, status_id, title, external_company_id, planned_start, \
                 planned_end, closed_at, row_version, created_at, updated_at) VALUES ('{code}', \
                 (SELECT rv.id FROM reference_values rv JOIN reference_sets rs ON rs.id = rv.set_id \
                  JOIN reference_domains d ON d.id = rs.domain_id WHERE d.code = 'WORK.ORDER_TYPES' \
                  AND rs.status = 'published' AND rv.code = 'corrective'), \
                 (SELECT id FROM work_order_statuses WHERE code = '{status}'), '{code}', \
                 (SELECT id FROM external_companies WHERE name = 'Atelier'), {start}, {end}, '{closed}', 1, \
                 datetime('now'), datetime('now'))"
            ),
        )
        .await;
    }

    assert_eq!(on_time(&db, "+3600 seconds").await, (3, 2));
    assert_eq!(on_time(&db, "+0 seconds").await, (3, 3));
}
