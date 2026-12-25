//! Failure-mode Pareto on real failure events, and the reliability report export (PDF + Excel).

use sea_orm::{ConnectionTrait, DatabaseConnection, DbBackend, Statement};

use crate::errors::AppError;
use crate::reliability::pareto::{get_failure_mode_pareto, FailureModeParetoInput};
use crate::reports::reliability_export::export_reliability_report;

async fn exec(db: &DatabaseConnection, sql: &str) {
    db.execute(Statement::from_string(DbBackend::Sqlite, sql.to_string()))
        .await
        .unwrap_or_else(|e| panic!("{sql}: {e}"));
}

async fn scalar(db: &DatabaseConnection, sql: &str) -> i64 {
    db.query_one(Statement::from_string(DbBackend::Sqlite, sql.to_string()))
        .await
        .expect("query")
        .expect("row")
        .try_get_by_index::<i64>(0)
        .expect("i64")
}

async fn legacy_code(db: &DatabaseConnection, id: i64, code: &str, label: &str) {
    exec(
        db,
        &format!(
            "INSERT OR REPLACE INTO failure_codes (id, entity_sync_id, hierarchy_id, parent_id, code, label, \
             code_type, is_active, row_version) VALUES ({id}, 'fc:re:{code}', \
             (SELECT id FROM failure_hierarchies ORDER BY id LIMIT 1), NULL, '{code}', '{label}', 'mode', 1, 1)"
        ),
    )
    .await;
}

/// Equipment FAN-07 with failures: 3 x "Bearing seizure" (2 h downtime each), 1 x "Belt slip"
/// (10 h), 1 unclassified, 1 planned replacement (excluded); one FMECA item with criticality.
async fn setup() -> (DatabaseConnection, i64) {
    let db = crate::db::test_db::seeded().await;
    for sql in [
        "INSERT OR IGNORE INTO org_structure_models (id, entity_sync_id, version_number, status, created_at, updated_at) \
         VALUES (1, 're-model', 1, 'active', datetime('now'), datetime('now'))",
        "INSERT OR IGNORE INTO org_node_types (id, entity_sync_id, structure_model_id, code, label, is_active, \
         created_at, updated_at) VALUES (1, 're-type', 1, 'SITE', 'Site', 1, datetime('now'), datetime('now'))",
        "INSERT OR IGNORE INTO org_nodes (id, entity_sync_id, code, name, node_type_id, status, created_at, \
         updated_at, structure_model_id) VALUES (1, 're-node', 'SITE-RE', 'Site', 1, 'active', \
         datetime('now'), datetime('now'), 1)",
        "INSERT INTO equipment (entity_sync_id, asset_id_code, name, lifecycle_status, installed_at_node_id, \
         created_at, updated_at) VALUES ('re-eq', 'FAN-07', 'Ventilateur de refroidissement', 'active_in_service', 1, \
         datetime('now'), datetime('now'))",
    ] {
        exec(&db, sql).await;
    }
    // Failure modes are governed reference values. Each has an old `failure_codes` entry holding the
    // same number under another name: ids are plain integers in both tables.
    for (code, label) in [("RE_BEAR", "Bearing seizure"), ("RE_BELT", "Belt slip")] {
        crate::wo::closeout_reference_catalog::ensure_value(&db, "WORK.FAILURE_MODES", code, label, None, None, 90)
            .await
            .expect("failure mode");
        let id = scalar(&db, &format!("SELECT id FROM reference_values WHERE code = '{code}'")).await;
        legacy_code(&db, id, &format!("OLD_{code}"), "Borrowed name").await;
    }
    let eq = scalar(&db, "SELECT id FROM equipment WHERE asset_id_code = 'FAN-07'").await;
    let events = [
        (1, "RE_BEAR", 2.0, 0, "2026-03-01T08:00:00Z"),
        (2, "RE_BEAR", 2.0, 0, "2026-04-01T08:00:00Z"),
        (3, "RE_BEAR", 2.0, 0, "2026-05-01T08:00:00Z"),
        (4, "RE_BELT", 10.0, 0, "2026-05-15T08:00:00Z"),
        (5, "", 1.0, 0, "2026-06-01T08:00:00Z"),
        (6, "RE_BELT", 50.0, 1, "2026-06-10T08:00:00Z"),
    ];
    for (n, mode, dt, planned, at) in events {
        let mode_sql = if mode.is_empty() {
            "NULL".to_string()
        } else {
            format!("(SELECT id FROM reference_values WHERE code = '{mode}')")
        };
        exec(
            &db,
            &format!(
                "INSERT INTO failure_events (entity_sync_id, source_type, source_id, equipment_id, failed_at, \
                 downtime_duration_hours, is_planned, failure_mode_id, created_at, updated_at) \
                 VALUES ('re-fe-{n}', 'manual', {n}, {eq}, '{at}', {dt}, {planned}, {mode_sql}, '{at}', '{at}')"
            ),
        )
        .await;
    }
    exec(
        &db,
        &format!(
            "INSERT INTO fmeca_analyses (entity_sync_id, equipment_id, title, created_at, updated_at) \
             VALUES ('re-fa', {eq}, 'AMDEC ventilateur', datetime('now'), datetime('now'))"
        ),
    )
    .await;
    exec(
        &db,
        "INSERT INTO fmeca_items (entity_sync_id, analysis_id, functional_failure, failure_effect, severity, \
         occurrence, detectability, rpn, recommended_action, current_control, criticality_number, row_version, \
         updated_at) VALUES ('re-item', (SELECT id FROM fmeca_analyses), 'Grippage du roulement', \
         'Moteur en surchauffe', 8, 4, 5, 160, 'Surveillance vibratoire', '', 0.00042, 1, datetime('now'))",
    )
    .await;
    (db, eq)
}

#[tokio::test]
async fn pareto_by_count_excludes_planned_and_ranks_modes() {
    let (db, eq) = setup().await;
    let p = get_failure_mode_pareto(
        &db,
        FailureModeParetoInput {
            metric: "count".into(),
            equipment_id: Some(eq),
            ..Default::default()
        },
    )
    .await
    .expect("pareto");
    assert_eq!(p.total, 5.0, "planned replacement is not a failure");
    assert_eq!(p.rows[0].mode_code.as_deref(), Some("RE_BEAR"));
    assert_eq!(p.rows[0].failure_count, 3);
    assert!((p.rows[0].share - 0.6).abs() < 1e-12);
    assert!((p.rows.last().expect("rows").cumulative_share - 1.0).abs() < 1e-12);
    assert!(p
        .rows
        .iter()
        .any(|r| r.failure_mode_id.is_none() && r.failure_count == 1));
}

#[tokio::test]
async fn pareto_names_a_mode_from_the_governed_list_only() {
    let (db, eq) = setup().await;
    // An old id that is no failure mode, while another list holds a value with the same number.
    let other = scalar(
        &db,
        "SELECT rv.id FROM reference_values rv JOIN reference_sets rs ON rs.id = rv.set_id \
           JOIN reference_domains d ON d.id = rs.domain_id \
          WHERE UPPER(TRIM(d.code)) <> 'WORK.FAILURE_MODES' ORDER BY rv.id DESC LIMIT 1",
    )
    .await;
    legacy_code(&db, other, "OLD_ONLY", "Legacy only").await;
    exec(
        &db,
        &format!(
            "INSERT INTO failure_events (entity_sync_id, source_type, source_id, equipment_id, failed_at, \
             downtime_duration_hours, is_planned, failure_mode_id, created_at, updated_at) \
             VALUES ('re-fe-7', 'manual', 7, {eq}, '2026-06-20T08:00:00Z', 0.0, 0, {other}, \
             '2026-06-20T08:00:00Z', '2026-06-20T08:00:00Z')"
        ),
    )
    .await;

    let p = get_failure_mode_pareto(
        &db,
        FailureModeParetoInput {
            metric: "count".into(),
            equipment_id: Some(eq),
            ..Default::default()
        },
    )
    .await
    .expect("pareto");
    let named: Vec<(Option<&str>, i64)> = p
        .rows
        .iter()
        .map(|r| (r.mode_label.as_deref(), r.failure_count))
        .collect();
    assert_eq!(
        named,
        vec![(Some("Bearing seizure"), 3), (None, 2), (Some("Belt slip"), 1)],
        "the legacy failure counts with the uncoded one"
    );
    assert!(p
        .rows
        .iter()
        .all(|r| r.mode_label.is_some() == r.failure_mode_id.is_some()));
}

#[tokio::test]
async fn pareto_by_downtime_and_period_filter() {
    let (db, eq) = setup().await;
    let p = get_failure_mode_pareto(
        &db,
        FailureModeParetoInput {
            metric: "downtime".into(),
            equipment_id: Some(eq),
            ..Default::default()
        },
    )
    .await
    .expect("pareto");
    assert_eq!(p.rows[0].mode_code.as_deref(), Some("RE_BELT"), "10 h beats 3 x 2 h");
    assert!((p.rows[0].value - 10.0).abs() < 1e-12);

    let window = get_failure_mode_pareto(
        &db,
        FailureModeParetoInput {
            metric: "count".into(),
            period_start: Some("2026-03-15T00:00:00Z".into()),
            period_end: Some("2026-05-10T00:00:00Z".into()),
            equipment_id: Some(eq),
        },
    )
    .await
    .expect("pareto");
    assert_eq!(window.total, 2.0);
    assert_eq!(window.rows.len(), 1);
}

#[tokio::test]
async fn pareto_rejects_bad_input() {
    let (db, _) = setup().await;
    for input in [
        FailureModeParetoInput {
            metric: "mtbf".into(),
            ..Default::default()
        },
        FailureModeParetoInput {
            metric: "count".into(),
            period_start: Some("last month".into()),
            ..Default::default()
        },
    ] {
        assert!(matches!(
            get_failure_mode_pareto(&db, input).await,
            Err(AppError::ValidationFailed(_))
        ));
    }
}

#[tokio::test]
async fn reliability_report_exports_excel_with_every_section() {
    use calamine::Reader;
    let (db, eq) = setup().await;
    // A figure stored before the observed period was taken into account: never printed.
    exec(
        &db,
        &format!(
            "INSERT INTO reliability_kpi_snapshots (entity_sync_id, equipment_id, period_start, period_end, mtbf, \
             event_count, data_quality_score) \
             VALUES ('re-snap', {eq}, '2026-01-01T00:00:00Z', '2026-09-30T00:00:00Z', 98765, 5, 1.0)"
        ),
    )
    .await;
    // In Maintafox for three years, with one failure 20 days ago (the fixture's dates get old).
    for sql in [
        format!("UPDATE equipment SET created_at = datetime('now', '-3 years') WHERE id = {eq}"),
        format!(
            "INSERT INTO failure_events (entity_sync_id, source_type, source_id, equipment_id, failed_at, restored_at, \
             downtime_duration_hours, is_planned, created_at, updated_at) VALUES ('re-fe-new', 'manual', 9, {eq}, \
             datetime('now', '-20 days'), datetime('now', '-20 days', '+4 hours'), 4.0, 0, datetime('now'), \
             datetime('now'))"
        ),
    ] {
        exec(&db, &sql).await;
    }
    let doc = export_reliability_report(&db, eq, "xlsx").await.expect("xlsx");
    assert_eq!(doc.file_name, "reliability-FAN-07.xlsx");
    let mut wb: calamine::Xlsx<_> =
        calamine::open_workbook_from_rs(std::io::Cursor::new(doc.bytes)).expect("readable workbook");
    let names = wb.sheet_names();
    assert_eq!(names.len(), 4, "{names:?}");
    // The MTBF of the reliability screens over the same 12 months.
    let now = crate::clock::now();
    let live = crate::reliability::study::fleet_view::asset_figures(
        &db,
        eq,
        &crate::reliability::study::fleet_kpis::months_before(now, 12).to_rfc3339(),
        &now.to_rfc3339(),
    )
    .await
    .expect("figures");
    let kpis = wb.worksheet_range(&names[0]).expect("kpi sheet");
    let rows: Vec<Vec<String>> = kpis
        .rows()
        .map(|r| r.iter().map(ToString::to_string).collect())
        .collect();
    let printed: f64 = rows
        .iter()
        .find(|r| r[0] == "MTBF (h)")
        .and_then(|r| r[1].parse().ok())
        .expect("mtbf row");
    assert!((printed - live.mtbf_hours.expect("mtbf")).abs() < 0.02, "{printed}");
    assert!(!rows.iter().flatten().any(|c| c.contains("98765")), "{rows:?}");
    // A percentage: 0.998 rounded to two decimals would read as a perfect 1.
    let a_o = live.availability_operational.expect("availability");
    let shown = rows.iter().find(|r| r[0] == "A_o").map(|r| r[1].clone());
    assert_eq!(shown, Some(format!("{:.2} %", a_o * 100.0)));
    let fmeca = wb.worksheet_range(&names[2]).expect("fmeca sheet");
    let cells: Vec<String> = fmeca.cells().map(|(_, _, c)| c.to_string()).collect();
    assert!(cells.iter().any(|c| c == "Grippage du roulement"), "{cells:?}");
    assert!(cells.iter().any(|c| c == "160"));
    let pareto = wb.worksheet_range(&names[3]).expect("pareto sheet");
    let cells: Vec<String> = pareto.cells().map(|(_, _, c)| c.to_string()).collect();
    assert!(cells.iter().any(|c| c == "Bearing seizure"), "{cells:?}");
}

#[tokio::test]
async fn reliability_report_pdf_or_clear_font_error() {
    let (db, eq) = setup().await;
    match export_reliability_report(&db, eq, "pdf").await {
        Ok(doc) => {
            assert!(doc.bytes.starts_with(b"%PDF-"));
            assert_eq!(doc.mime_type, "application/pdf");
        }
        Err(AppError::ValidationFailed(m)) => assert!(m[0].contains("No embeddable TrueType font"), "{m:?}"),
        Err(e) => panic!("unexpected {e:?}"),
    }
}

#[tokio::test]
async fn reliability_report_rejects_unknown_equipment_and_format() {
    let (db, eq) = setup().await;
    assert!(matches!(
        export_reliability_report(&db, eq, "docx").await,
        Err(AppError::ValidationFailed(_))
    ));
    assert!(matches!(
        export_reliability_report(&db, 99_999, "xlsx").await,
        Err(AppError::NotFound { .. })
    ));
}

#[tokio::test]
async fn reliability_report_says_why_a_new_equipment_has_no_mtbf() {
    use calamine::Reader;
    // Entered today, without any earlier trace.
    let (db, eq) = setup().await;
    exec(&db, "DELETE FROM failure_events").await;
    let doc = export_reliability_report(&db, eq, "xlsx").await.expect("xlsx");
    let mut wb: calamine::Xlsx<_> =
        calamine::open_workbook_from_rs(std::io::Cursor::new(doc.bytes)).expect("readable workbook");
    let names = wb.sheet_names();
    let kpis = wb.worksheet_range(&names[0]).expect("kpi sheet");
    let mtbf = kpis
        .rows()
        .find(|r| r[0].to_string() == "MTBF (h)")
        .map(|r| r[1].to_string())
        .expect("mtbf row");
    assert!(mtbf.starts_with("available from "), "{mtbf}");
}
