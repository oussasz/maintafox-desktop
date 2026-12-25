//! Command-level tests of the reliability study workspace on a migrated in-memory database.

use sea_orm::{ConnectionTrait, DatabaseConnection, DbBackend, Statement};

use crate::errors::{AppError, AppResult};
use crate::pm::domain::{CreatePmPlanInput, CreatePmPlanVersionInput};
use crate::reliability::study::analysis::{life_analysis, life_diagnostics};
use crate::reliability::study::decisions::{
    apply_decision, approve_decision, create_decision, inbound_self_approval_check, list_decisions, reject_decision,
    InboundDecisionVerdict, SELF_APPROVAL_SETTING,
};
use crate::reliability::study::domain::{
    CreateDecisionInput, CreateStudyInput, DecideDecisionInput, FleetViewFilter, LifeAnalysisRequest,
    SaveStudyCostsInput, SetStudyRecordInput, UpdateStudyInput,
};
use crate::reliability::study::fleet_view::{asset_figures, fleet_view};
use crate::reliability::study::life::{analyse_life, LifeInputs};
use crate::reliability::study::records::build_dataset;
use crate::reliability::study::store::{
    append_record_event, create_study, save_costs, update_study, upsert_cost_profile,
};
use crate::reliability::weibull_fit::WeibullObservation;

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

fn close(actual: f64, expected: f64, tol: f64) {
    assert!((actual - expected).abs() <= tol, "expected {expected}, got {actual}");
}

struct Fixture {
    db: DatabaseConnection,
    p101: i64,
    p102: i64,
    class_id: i64,
    mode_id: i64,
    admin: i64,
    /// A second person: approves what the admin proposes (separation of duties).
    reviewer: i64,
}

const ELIGIBLE: &str = r#"{"eligible_unplanned_mtbf":true,"eligible_for_strict_mtbf":true}"#;
const NOT_ELIGIBLE: &str = r#"{"eligible_unplanned_mtbf":false,"eligible_for_strict_mtbf":false}"#;

async fn failure(
    db: &DatabaseConnection,
    tag: &str,
    eq: i64,
    failed_at: &str,
    restored_at: Option<&str>,
    mode: Option<i64>,
    source_wo: Option<i64>,
    downtime: f64,
) {
    let restored = restored_at.map_or("NULL".to_string(), |r| format!("'{r}'"));
    let mode_sql = mode.map_or("NULL".to_string(), |m| m.to_string());
    let flags = if mode.is_some() { ELIGIBLE } else { NOT_ELIGIBLE };
    let (src_type, src_id) = source_wo.map_or_else(
        || {
            (
                "manual",
                "(SELECT COALESCE(MAX(id), 0) + 100000 FROM failure_events)".to_string(),
            )
        },
        |w| ("work_order", w.to_string()),
    );
    exec(
        db,
        &format!(
            "INSERT INTO failure_events (entity_sync_id, source_type, source_id, equipment_id, detected_at, failed_at, \
             restored_at, downtime_duration_hours, active_repair_hours, waiting_hours, is_planned, failure_mode_id, \
             failure_cause_id, cause_not_determined, verification_status, eligible_flags_json, row_version, created_at, \
             updated_at) VALUES ('st-fe-{tag}', '{src_type}', {src_id}, {eq}, '{failed_at}', '{failed_at}', {restored}, \
             {downtime}, {}, 0, 0, {mode_sql}, NULL, 0, 'recorded', '{flags}', 1, '{failed_at}', '{failed_at}')",
            downtime / 2.0
        ),
    )
    .await;
}

async fn setup() -> Fixture {
    let db = crate::db::test_db::seeded().await;
    // FMECA rating grids (Données de référence), as startup integrity seeds them.
    crate::reliability::study::scales::ensure_fmeca_rating_scales(&db)
        .await
        .expect("FMECA rating grids");
    for sql in [
        "INSERT OR IGNORE INTO org_structure_models (id, entity_sync_id, version_number, status, created_at, updated_at) \
         VALUES (1, 'st-model', 1, 'active', datetime('now'), datetime('now'))",
        "INSERT OR IGNORE INTO org_node_types (id, entity_sync_id, structure_model_id, code, label, is_active, \
         created_at, updated_at) VALUES (1, 'st-type', 1, 'SITE', 'Site', 1, datetime('now'), datetime('now'))",
        "INSERT OR IGNORE INTO org_nodes (id, entity_sync_id, code, name, node_type_id, status, ancestor_path, depth, \
         created_at, updated_at, structure_model_id) VALUES (1, 'st-node', 'SITE-ST', 'Usine', 1, 'active', '/1/', 0, \
         datetime('now'), datetime('now'), 1)",
        "INSERT INTO equipment_classes (entity_sync_id, code, name, parent_id, level, is_active, created_at, updated_at) \
         VALUES ('st-class-pump', 'ST_PUMP', 'Pompe centrifuge', NULL, 'class', 1, datetime('now'), datetime('now'))",
    ] {
        exec(&db, sql).await;
    }
    // Failure modes are governed reference values (domain WORK.FAILURE_MODES, migrations 114 / 178).
    for (code, label) in [("ST_BRD", "Rupture roulement"), ("ST_ELP", "Fuite externe")] {
        crate::wo::closeout_reference_catalog::ensure_value(&db, "WORK.FAILURE_MODES", code, label, None, None, 90)
            .await
            .expect("failure mode");
    }
    let class_id = scalar(&db, "SELECT id FROM equipment_classes WHERE code = 'ST_PUMP'").await;
    // In Maintafox since 2020: observed over every period of these tests.
    for (code, name) in [("P-101", "Pompe de transfert 1"), ("P-102", "Pompe de transfert 2")] {
        exec(
            &db,
            &format!(
                "INSERT INTO equipment (entity_sync_id, asset_id_code, name, class_id, lifecycle_status, \
                 installed_at_node_id, created_at, updated_at) VALUES ('st-{code}', '{code}', '{name}', {class_id}, \
                 'active_in_service', 1, '2020-01-01 00:00:00', '2020-01-01 00:00:00')"
            ),
        )
        .await;
    }
    exec(
        &db,
        "INSERT INTO user_accounts (entity_sync_id, username, display_name, identity_mode, is_active, \
         is_admin, force_password_change, created_at, updated_at) \
         VALUES ('rs-user-reviewer', 'reviewer', 'Reviewer', 'local', 1, 0, 0, \
         strftime('%Y-%m-%dT%H:%M:%SZ','now'), strftime('%Y-%m-%dT%H:%M:%SZ','now'))",
    )
    .await;
    Fixture {
        reviewer: scalar(&db, "SELECT id FROM user_accounts WHERE username = 'reviewer'").await,
        p101: scalar(&db, "SELECT id FROM equipment WHERE asset_id_code = 'P-101'").await,
        p102: scalar(&db, "SELECT id FROM equipment WHERE asset_id_code = 'P-102'").await,
        mode_id: scalar(&db, "SELECT id FROM reference_values WHERE code = 'ST_BRD'").await,
        admin: scalar(&db, "SELECT id FROM user_accounts WHERE username = 'admin'").await,
        class_id,
        db,
    }
}

/// A corrective WO raised from a DI submitted `di_at`; returns the WO id.
async fn wo_from_di(f: &Fixture, code: &str, eq: i64, di_at: &str) -> i64 {
    exec(
        &f.db,
        &format!(
            "INSERT INTO intervention_requests (code, equipment_id, org_node_id, status, title, description, origin_type, \
             impact_level, reported_urgency, submitted_at, submitter_id, created_at, updated_at) VALUES ('DI-{code}', \
             {eq}, 1, 'converted_to_work_order', 'Bruit roulement', 'desc', 'operator', 'unknown', 'medium', '{di_at}', \
             {admin}, '{di_at}', '{di_at}')",
            admin = f.admin
        ),
    )
    .await;
    exec(
        &f.db,
        &format!(
            "INSERT INTO work_orders (code, type_id, status_id, equipment_id, entity_id, title, source_di_id, row_version, \
             created_at, updated_at) VALUES ('{code}', (SELECT v.id FROM reference_values v JOIN reference_sets s ON s.id = v.set_id JOIN reference_domains d ON d.id = s.domain_id WHERE d.code = 'WORK.ORDER_TYPES' AND v.code = 'corrective'), \
             (SELECT id FROM work_order_statuses WHERE code = 'closed'), {eq}, 1, 'Roulement', \
             (SELECT id FROM intervention_requests WHERE code = 'DI-{code}'), 1, '{di_at}', '{di_at}')"
        ),
    )
    .await;
    scalar(&f.db, &format!("SELECT id FROM work_orders WHERE code = '{code}'")).await
}

async fn pm_wo(f: &Fixture, code: &str, eq: i64, done_at: &str) -> i64 {
    exec(
        &f.db,
        &format!(
            "INSERT INTO work_orders (code, type_id, status_id, equipment_id, entity_id, title, actual_end, closed_at, \
             row_version, created_at, updated_at) VALUES ('{code}', (SELECT v.id FROM reference_values v JOIN reference_sets s ON s.id = v.set_id JOIN reference_domains d ON d.id = s.domain_id WHERE d.code = 'WORK.ORDER_TYPES' AND v.code = 'preventive'), (SELECT id FROM work_order_statuses WHERE code = 'closed'), {eq}, 1, 'Remplacement roulement', \
             '{done_at}', '{done_at}', 1, '{done_at}', '{done_at}')"
        ),
    )
    .await;
    scalar(&f.db, &format!("SELECT id FROM work_orders WHERE code = '{code}'")).await
}

/// Calendar-time scenario (no run-hour data):
/// P-101: previous failure 2025-01-01 (restored 10:00); F1 2025-03-01 10:00 (DI 8 h earlier,
/// restored 20:00); PM 2025-05-01 20:00; F2 2025-07-01 20:00.
/// P-102: F3 2025-04-01 (no known start); F4 2025-08-01; F5 2025-09-01 without failure mode.
async fn scenario(f: &Fixture) -> i64 {
    let m = Some(f.mode_id);
    failure(
        &f.db,
        "prev",
        f.p101,
        "2025-01-01T00:00:00Z",
        Some("2025-01-01T10:00:00Z"),
        m,
        None,
        10.0,
    )
    .await;
    let wo1 = wo_from_di(f, "OT-2025-0412", f.p101, "2025-03-01T02:00:00Z").await;
    failure(
        &f.db,
        "f1",
        f.p101,
        "2025-03-01T10:00:00Z",
        Some("2025-03-01T20:00:00Z"),
        m,
        Some(wo1),
        10.0,
    )
    .await;
    pm_wo(f, "MP-2025-0310", f.p101, "2025-05-01T20:00:00Z").await;
    failure(&f.db, "f2", f.p101, "2025-07-01T20:00:00Z", None, m, None, 6.0).await;
    failure(&f.db, "f3", f.p102, "2025-04-01T00:00:00Z", None, m, None, 4.0).await;
    failure(&f.db, "f4", f.p102, "2025-08-01T00:00:00Z", None, m, None, 4.0).await;
    failure(&f.db, "f5", f.p102, "2025-09-01T00:00:00Z", None, None, None, 2.0).await;
    let study = create_study(
        &f.db,
        CreateStudyInput {
            title: None,
            equipment_ids: vec![f.p101, f.p102],
            period_start: "2025-02-01T00:00:00Z".into(),
            period_end: "2025-12-31T00:00:00Z".into(),
            failure_mode_id: Some(f.mode_id),
            accept_mixed_classes: false,
            method: None,
        },
        f.admin,
    )
    .await
    .expect("study");
    assert!(
        study.title.starts_with("P-101, P-102 · Rupture roulement · 20"),
        "default name: equipment, mode and creation day ({})",
        study.title
    );
    assert_eq!(study.assets.len(), 2);
    study.id
}

fn rec<'a>(
    d: &'a crate::reliability::study::domain::StudyDataset,
    key_prefix: &str,
    tag_at: &str,
) -> &'a crate::reliability::study::domain::StudyRecord {
    d.records
        .iter()
        .find(|r| r.key.starts_with(key_prefix) && r.event_at.starts_with(tag_at))
        .unwrap_or_else(|| panic!("record {key_prefix} at {tag_at}"))
}

/// L2-10: a study's default selection is decided live from the record: a failure with a mode is in
/// by default even when its cause is "not determined" or its stored flag says not eligible.
#[tokio::test]
async fn study_default_selection_is_live_from_the_record() {
    let f = setup().await;
    let study_id = scenario(&f).await;
    let m = Some(f.mode_id);
    failure(&f.db, "nd", f.p101, "2025-10-01T00:00:00Z", None, m, None, 2.0).await;
    failure(&f.db, "frozen", f.p101, "2025-11-01T00:00:00Z", None, m, None, 2.0).await;
    exec(
        &f.db,
        &format!(
            "UPDATE failure_events SET cause_not_determined = 1, eligible_flags_json = '{NOT_ELIGIBLE}' \
             WHERE entity_sync_id = 'st-fe-nd'"
        ),
    )
    .await;
    exec(
        &f.db,
        &format!(
            "UPDATE failure_events SET eligible_flags_json = '{NOT_ELIGIBLE}' WHERE entity_sync_id = 'st-fe-frozen'"
        ),
    )
    .await;
    let d = build_dataset(&f.db, study_id).await.expect("dataset").dataset;
    for at in ["2025-10-01", "2025-11-01"] {
        let r = rec(&d, "failure:", at);
        assert!(r.included, "{at}: in by default");
        assert_eq!(r.state_reason, None, "{at}");
    }
    // Still out by default: no failure mode.
    assert_eq!(
        rec(&d, "failure:", "2025-09-01").state_reason.as_deref(),
        Some("not_eligible")
    );
}

/// A failure without its mechanism is not a point to check, whether its cause is known or closed as
/// "not determined" (which leaves no mechanism to give); a missing cause still is.
#[tokio::test]
async fn a_missing_mechanism_is_not_a_point_to_check() {
    let f = setup().await;
    let study_id = scenario(&f).await;
    let m = Some(f.mode_id);
    failure(&f.db, "nd", f.p101, "2025-10-01T00:00:00Z", None, m, None, 2.0).await;
    failure(&f.db, "known", f.p101, "2025-11-01T00:00:00Z", None, m, None, 2.0).await;
    failure(&f.db, "nocause", f.p101, "2025-12-01T00:00:00Z", None, m, None, 2.0).await;
    crate::wo::closeout_reference_catalog::ensure_value(
        &f.db,
        "WORK.FAILURE_CAUSES",
        "ST_LUB",
        "Lubrification",
        None,
        None,
        90,
    )
    .await
    .expect("cause");
    for set in [
        "cause_not_determined = 1 WHERE entity_sync_id = 'st-fe-nd'",
        "failure_cause_id = (SELECT id FROM reference_values WHERE code = 'ST_LUB') WHERE entity_sync_id = 'st-fe-known'",
    ] {
        exec(&f.db, &format!("UPDATE failure_events SET {set}")).await;
    }
    let d = build_dataset(&f.db, study_id).await.expect("dataset").dataset;
    for at in ["2025-10-01", "2025-11-01"] {
        let r = rec(&d, "failure:", at);
        assert!(r.failure_mechanism_label.is_none(), "{at}");
        assert!(r.flags.is_empty(), "{at}: {:?}", r.flags);
        assert!(
            d.checks.iter().all(|c| c.record_key.as_deref() != Some(r.key.as_str())),
            "{at}: no check"
        );
    }
    assert!(rec(&d, "failure:", "2025-10-01").cause_not_determined);
    assert_eq!(
        rec(&d, "failure:", "2025-11-01").failure_cause_label.as_deref(),
        Some("Lubrification")
    );
    let open = rec(&d, "failure:", "2025-12-01");
    assert_eq!(open.flags, ["cause_missing"]);
    assert!(d.checks.iter().any(|c| {
        c.kind == "cause_missing" && c.severity == "warning" && c.record_key.as_deref() == Some(open.key.as_str())
    }));
}

#[tokio::test]
async fn dataset_builds_ages_suspensions_and_checks() {
    let f = setup().await;
    let study_id = scenario(&f).await;
    let d = build_dataset(&f.db, study_id).await.expect("dataset").dataset;
    assert_eq!(d.effective_time_basis, "calendar");

    let f1 = rec(&d, "failure:", "2025-03-01");
    close(f1.age_hours.expect("age"), 59.0 * 24.0, 1e-9);
    assert!(f1.included);
    assert_eq!(f1.work_order_code.as_deref(), Some("OT-2025-0412"));
    assert_eq!(f1.di_code.as_deref(), Some("DI-OT-2025-0412"));
    assert!(f1.flags.contains(&"di_earlier".to_string()));
    close(f1.di_lead_hours.expect("lead"), 8.0, 1e-9);

    let pm = rec(&d, "pm:", "2025-05-01");
    assert!(!pm.included, "a preventive WO is a suspension only once confirmed");
    assert_eq!(pm.state_reason.as_deref(), Some("pm_not_confirmed"));
    close(pm.age_hours.expect("age"), 61.0 * 24.0, 1e-9);

    let f2 = rec(&d, "failure:", "2025-07-01");
    close(f2.age_hours.expect("age"), 122.0 * 24.0, 1e-9);

    let f3 = rec(&d, "failure:", "2025-04-01");
    assert!(f3.age_hours.is_none() && !f3.included);
    assert_eq!(f3.state_reason.as_deref(), Some("no_known_start"));
    let f4 = rec(&d, "failure:", "2025-08-01");
    close(
        f4.age_hours.expect("age after an unknown-age repair"),
        122.0 * 24.0,
        1e-9,
    );
    let f5 = rec(&d, "failure:", "2025-09-01");
    assert!(!f5.included && f5.flags.contains(&"mode_missing".to_string()));
    assert_eq!(f5.state_reason.as_deref(), Some("not_eligible"));

    // Still running at the end of the period.
    let end101 = d
        .records
        .iter()
        .find(|r| r.key == format!("end:{}", f.p101))
        .expect("end P-101");
    close(
        end101.age_hours.expect("age"),
        (31 + 31 + 30 + 31 + 30 + 30) as f64 * 24.0 - 20.0,
        1e-9,
    );
    assert!(end101.included);

    assert_eq!((d.failures_used, d.suspensions_used), (3, 2));
    assert_eq!(d.excluded, 3);
    for kind in [
        "di_earlier",
        "mode_missing",
        "no_operating_hours",
        "pm_to_confirm",
        "no_known_start",
    ] {
        assert!(d.checks.iter().any(|c| c.kind == kind), "check {kind}");
    }

    // Analyst choices: use the DI time, confirm the PM removal, exclude F2 with a reason.
    for (key, action, reason) in [
        (f1.key.clone(), "use_di_time", None),
        (pm.key.clone(), "include", Some("Roulement remplacé")),
        (f2.key.clone(), "exclude", Some("Défaut de montage")),
    ] {
        append_record_event(
            &f.db,
            &SetStudyRecordInput {
                study_id,
                record_key: key,
                action: action.into(),
                reason: reason.map(str::to_string),
            },
            f.admin,
        )
        .await
        .expect("choice");
    }
    let refused = append_record_event(
        &f.db,
        &SetStudyRecordInput {
            study_id,
            record_key: f4.key.clone(),
            action: "exclude".into(),
            reason: Some("  ".into()),
        },
        f.admin,
    )
    .await;
    assert!(matches!(refused, Err(AppError::ValidationFailed(m)) if m[0] == "STUDY_RECORD_REASON_REQUIRED"));

    let d = build_dataset(&f.db, study_id).await.expect("dataset").dataset;
    let f1 = rec(&d, "failure:", "2025-03-01T02");
    assert_eq!(f1.event_time_source, "di");
    close(f1.age_hours.expect("age"), 59.0 * 24.0 - 8.0, 1e-9);
    let pm = rec(&d, "pm:", "2025-05-01");
    assert!(pm.included && pm.state_reason.is_none());
    let f2 = rec(&d, "failure:", "2025-07-01");
    assert!(!f2.included);
    assert_eq!(f2.state_reason.as_deref(), Some("analyst"));
    assert_eq!(f2.analyst_note.as_deref(), Some("Défaut de montage"));
    // F2 is ignored: the end-of-period suspension counts from the PM removal.
    let end101 = d
        .records
        .iter()
        .find(|r| r.key == format!("end:{}", f.p101))
        .expect("end P-101");
    close(end101.age_hours.expect("age"), 244.0 * 24.0 - 20.0, 1e-9);
    assert_eq!(d.history.len(), 3);
    assert_eq!(d.history[0].reason, "Défaut de montage", "latest first");
}

#[tokio::test]
async fn run_hours_meter_gives_operating_ages() {
    let f = setup().await;
    exec(
        &f.db,
        &format!(
            "INSERT INTO equipment_meters (entity_sync_id, equipment_id, name, meter_type, unit_value_id, current_reading, \
             is_primary, is_active, created_at, updated_at) VALUES ('st-meter', {}, 'Compteur', 'HOURS', (SELECT v.id FROM reference_values v JOIN reference_sets s ON s.id = v.set_id JOIN reference_domains d ON d.id = s.domain_id WHERE d.code = 'MEASURE.UNITS' AND s.status = 'published' AND v.code = 'H'), 0, 1, 1, \
             datetime('now'), datetime('now'))",
            f.p101
        ),
    )
    .await;
    let meter = scalar(
        &f.db,
        "SELECT id FROM equipment_meters WHERE entity_sync_id = 'st-meter'",
    )
    .await;
    // 12 h of running per day.
    for (day, reading) in [
        ("2025-01-01", 0.0),
        ("2025-03-01", 708.0),
        ("2025-07-01", 2172.0),
        ("2025-12-31", 4368.0),
    ] {
        exec(
            &f.db,
            &format!(
                "INSERT INTO asset_meter_readings (meter_id, reading_value, reading_at, source_type, quality_flag, \
                 created_at) VALUES ({meter}, {reading}, '{day}T00:00:00Z', 'manual', 'accepted', datetime('now'))"
            ),
        )
        .await;
    }
    let m = Some(f.mode_id);
    failure(&f.db, "a", f.p101, "2025-01-01T00:00:00Z", None, m, None, 1.0).await;
    failure(&f.db, "b", f.p101, "2025-03-01T00:00:00Z", None, m, None, 1.0).await;
    failure(&f.db, "c", f.p101, "2025-07-01T00:00:00Z", None, m, None, 1.0).await;
    let study = create_study(
        &f.db,
        CreateStudyInput {
            title: Some("Roulements P-101".into()),
            equipment_ids: vec![f.p101],
            period_start: "2025-02-01T00:00:00Z".into(),
            period_end: "2025-12-31T00:00:00Z".into(),
            failure_mode_id: m,
            accept_mixed_classes: false,
            method: None,
        },
        f.admin,
    )
    .await
    .expect("study");
    let d = build_dataset(&f.db, study.id).await.expect("dataset").dataset;
    assert_eq!(d.effective_time_basis, "operating");
    assert_eq!(d.clocks[0].source, "run_hours_meter");
    close(rec(&d, "failure:", "2025-03-01").age_hours.expect("age"), 708.0, 1e-9);
    close(
        rec(&d, "failure:", "2025-07-01").age_hours.expect("age"),
        2172.0 - 708.0,
        1e-9,
    );

    // Forcing calendar time switches every age to wall-clock hours.
    update_study(
        &f.db,
        UpdateStudyInput {
            id: study.id,
            expected_row_version: study.row_version,
            title: None,
            period_start: None,
            period_end: None,
            failure_mode_id: None,
            clear_failure_mode: false,
            time_basis: Some("calendar".into()),
            competing_modes: None,
            pm_plan_id: None,
            clear_pm_plan: false,
            equipment_ids: None,
            accept_mixed_classes: false,
            status: None,
        },
    )
    .await
    .expect("update");
    let d = build_dataset(&f.db, study.id).await.expect("dataset").dataset;
    assert_eq!(d.effective_time_basis, "calendar");
    close(
        rec(&d, "failure:", "2025-03-01").age_hours.expect("age"),
        59.0 * 24.0,
        1e-9,
    );
}

/// Six failures at known calendar ages on one pump; the command reproduces the direct fit and
/// prices the replacement interval with the class default, then the study's own costs.
async fn life_fixture(f: &Fixture) -> i64 {
    let m = Some(f.mode_id);
    // Renewal 2025-01-01, then failures after 40, 55, 70, 85, 100, 115 days of calendar time.
    failure(&f.db, "l0", f.p101, "2025-01-01T00:00:00Z", None, m, None, 8.0).await;
    let mut day = chrono::NaiveDate::from_ymd_opt(2025, 1, 1).expect("date");
    for (i, gap) in [40_i64, 55, 70, 85, 100, 115].iter().enumerate() {
        day += chrono::Duration::days(*gap);
        failure(
            &f.db,
            &format!("l{}", i + 1),
            f.p101,
            &format!("{day}T00:00:00Z"),
            None,
            m,
            None,
            8.0,
        )
        .await;
    }
    create_study(
        &f.db,
        CreateStudyInput {
            title: None,
            equipment_ids: vec![f.p101],
            period_start: "2025-01-02T00:00:00Z".into(),
            period_end: day.and_hms_opt(0, 0, 0).expect("t").and_utc().to_rfc3339(),
            failure_mode_id: m,
            accept_mixed_classes: false,
            method: None,
        },
        f.admin,
    )
    .await
    .expect("study")
    .id
}

/// The diagnostics are asked for apart from the analysis (no bootstrap on each cost change).
#[tokio::test]
async fn life_analysis_diagnostics_trend_fit_and_competing_modes() {
    let f = setup().await;
    let study_id = life_fixture(&f).await;
    let (plain, _) = life_analysis(
        &f.db,
        LifeAnalysisRequest {
            study_id,
            planned_cost: None,
            failure_cost: None,
            pm_plan_id: None,
        },
    )
    .await
    .expect("analysis");
    let fit = plain.fit.as_ref().expect("fit");

    let a = life_diagnostics(&f.db, study_id).await.expect("diagnostics");
    let gof = a.goodness_of_fit.as_ref().expect("goodness of fit");
    let p = gof.anderson_darling.p_value.expect("p-value");
    assert!(p > 0.0 && p <= 1.0);
    assert!(
        gof.anderson_darling.modified.is_some(),
        "complete sample: Stephens table applies"
    );
    assert!(gof.exponential.statistic >= 0.0);

    // Failures 39, 94, 164, 249, 349 and 464 days after the period start; the period ends on the
    // last one. Gaps 55 → 115 days grow, but not significantly (MIL-HDBK-189 χ² ≈ 12.04, 12 df).
    let t = a.trend.as_ref().expect("trend");
    assert_eq!((t.systems, t.failures, t.common_end), (1, 6, true));
    let days = [39.0_f64, 94.0, 164.0, 249.0, 349.0, 464.0];
    let sum_ln: f64 = days.iter().map(|d| (464.0 / d).ln()).sum();
    let mil = t.mil_hdbk_189.as_ref().expect("mil");
    close(mil.statistic, 2.0 * sum_ln, 1e-9);
    assert_eq!(t.verdict, "no_trend");
    assert!(!a.renewal_doubtful);
    close(t.crow_amsaa.as_ref().expect("crow").beta_mle, 6.0 / sum_ln, 1e-9);

    // Single-mode study without other modes: the other choice gives the same fit.
    let s = a.competing_sensitivity.as_ref().expect("sensitivity");
    let study = crate::reliability::study::store::get_study(&f.db, study_id)
        .await
        .expect("study");
    assert_ne!(s.alternative, study.competing_modes);
    assert_eq!((s.n_failures, s.n_suspensions), (plain.n_failures, plain.n_suspensions));
    close(s.beta.expect("beta"), fit.beta, 1e-12);
    close(s.eta.expect("eta"), fit.eta, 1e-9);
}

#[tokio::test]
async fn life_analysis_matches_the_direct_fit_and_resolves_costs() {
    let f = setup().await;
    let study_id = life_fixture(&f).await;
    let ages: Vec<WeibullObservation> = [40.0, 55.0, 70.0, 85.0, 100.0, 115.0]
        .iter()
        .map(|d| WeibullObservation::failure(d * 24.0))
        .collect();
    let direct = analyse_life(&LifeInputs {
        observations: ages,
        ..LifeInputs::default()
    });
    let req = |planned: Option<f64>, failure: Option<f64>| LifeAnalysisRequest {
        study_id,
        planned_cost: planned,
        failure_cost: failure,
        pm_plan_id: None,
    };
    let (a, _) = life_analysis(&f.db, req(None, None)).await.expect("analysis");
    let (fit, want) = (a.fit.as_ref().expect("fit"), direct.fit.as_ref().expect("direct fit"));
    assert_eq!(
        (a.n_failures, a.n_suspensions),
        (6, 0),
        "period ends on the last failure"
    );
    close(fit.beta, want.beta, 1e-12);
    close(fit.eta, want.eta, 1e-9);
    assert_eq!(a.cost_source, "missing");
    assert!(a.cost.is_none());
    assert_eq!(a.effective_time_basis, "calendar");
    close(a.operating_hours_per_year.expect("hours per year"), 8766.0, 1e-9);

    upsert_cost_profile(&f.db, f.class_id, 1_000.0, 9_000.0, "DZD", f.admin)
        .await
        .expect("profile");
    let (a, _) = life_analysis(&f.db, req(None, None)).await.expect("analysis");
    assert_eq!(a.cost_source, "class_default");
    assert_eq!(a.cost_class_name.as_deref(), Some("Pompe centrifuge"));
    let c = a.cost.as_ref().expect("cost");
    close(c.planned_cost, 1_000.0, 0.0);
    assert!(
        c.proposed.is_some(),
        "wear-out data with a 9:1 cost ratio has an optimum"
    );

    let study = crate::reliability::study::store::get_study(&f.db, study_id)
        .await
        .expect("study");
    save_costs(
        &f.db,
        SaveStudyCostsInput {
            study_id,
            expected_row_version: study.row_version,
            planned_cost: 2_000.0,
            failure_cost: 12_000.0,
            currency_code: "dzd".into(),
            save_as_class_default_for: None,
        },
        f.admin,
    )
    .await
    .expect("costs");
    let (a, _) = life_analysis(&f.db, req(None, None)).await.expect("analysis");
    assert_eq!(a.cost_source, "study");
    assert_eq!(a.cost_currency_code.as_deref(), Some("DZD"));
    let (a, _) = life_analysis(&f.db, req(Some(500.0), Some(800.0)))
        .await
        .expect("analysis");
    assert_eq!(a.cost_source, "input");
    close(a.cost.as_ref().expect("cost").failure_cost, 800.0, 0.0);
}

#[tokio::test]
async fn decision_creates_a_pm_revision_with_the_new_interval_then_a_work_order() {
    let f = setup().await;
    let study_id = life_fixture(&f).await;
    let plan = crate::pm::queries::create_pm_plan(
        &f.db,
        CreatePmPlanInput {
            code: "PM-ST-014".into(),
            title: "Roulement pompe".into(),
            description: None,
            asset_scope_type: "equipment".into(),
            asset_scope_id: Some(f.p101),
            strategy_type: "fixed".into(),
            criticality_value_id: None,
            assigned_team_id: None,
            requires_shutdown: false,
            requires_permit: false,
            is_active: Some(true),
        },
        1,
    )
    .await
    .expect("plan");
    crate::pm::queries::create_pm_plan_version(
        &f.db,
        plan.id,
        CreatePmPlanVersionInput {
            effective_from: "2025-01-01T00:00:00Z".into(),
            effective_to: None,
            trigger_definition_json: r#"{"interval_unit":"week","interval_value":36}"#.into(),
            task_package_json: None,
            required_parts_json: None,
            required_skills_json: Some("[]".into()),
            required_tools_json: None,
            estimated_duration_hours: Some(3.0),
            planned_crew_size: None,
            estimated_labor_cost: None,
            estimated_parts_cost: None,
            estimated_service_cost: None,
            change_reason: None,
        },
        1,
    )
    .await
    .expect("version 1");

    let (a, _) = life_analysis(
        &f.db,
        LifeAnalysisRequest {
            study_id,
            ..LifeAnalysisRequest::default()
        },
    )
    .await
    .expect("analysis");
    assert_eq!(a.selected_pm_plan_id, Some(plan.id));
    let candidate = a.pm_plans.iter().find(|p| p.pm_plan_id == plan.id).expect("candidate");
    close(candidate.interval_hours.expect("interval"), 36.0 * 168.0, 1e-9);

    // The pumps' node is a planning site: the decision stores it when proposed.
    make_site(&f, 1).await;
    let decision = create_decision(
        &f.db,
        CreateDecisionInput {
            study_id,
            title: "Remplacer le roulement toutes les 16 semaines".into(),
            action_kind: "pm_interval".into(),
            equipment_id: None,
            pm_plan_id: Some(plan.id),
            proposed_interval_hours: Some(16.0 * 168.0),
            wo_type_code: None,
            approver_id: None,
            fmeca_item_id: None,
            rcm_decision_id: None,
            justification: Some("Usure nette".into()),
            planned_cost: Some(1_000.0),
            failure_cost: Some(9_000.0),
        },
        f.admin,
    )
    .await
    .expect("decision");
    assert_eq!(decision.status, "proposed");
    assert_eq!(decision.proposed_trigger_interval_value, Some(16.0));
    assert_eq!(decision.proposed_trigger_interval_unit.as_deref(), Some("week"));
    assert_eq!(decision.evidence.n_failures, 6);
    assert!(decision.evidence.beta.is_some() && decision.evidence.current_interval.is_some());
    assert_eq!(decision.effect.state, "not_applied");

    let early = apply_decision(
        &f.db,
        DecideDecisionInput {
            decision_id: decision.id,
            expected_row_version: decision.row_version,
            note: None,
        },
        f.admin,
    )
    .await;
    assert!(matches!(early, Err(AppError::ValidationFailed(m)) if m[0] == "DECISION_NOT_APPROVED"));
    // Four-eyes: the proposer never approves their own decision.
    let own_input = || DecideDecisionInput {
        decision_id: decision.id,
        expected_row_version: decision.row_version,
        note: Some("OK".into()),
    };
    let refusal = |r: Result<_, AppError>| match r {
        Err(AppError::ValidationFailed(m)) => m[0].clone(),
        other => panic!("expected a refusal, got {other:?}"),
    };
    // The equipment loses its planning site after the proposal: four-eyes applies and the
    // refusal says why (the stricter of the stored and the current site).
    exec(&f.db, "UPDATE org_node_types SET can_own_work = 0").await;
    assert_eq!(
        refusal(approve_decision(&f.db, own_input(), f.admin).await),
        "DECISION_SELF_APPROVAL_SITE_UNKNOWN"
    );
    // The pumps' node becomes a planning site (no rule set there: four-eyes). With nobody else
    // holding the approve right, the refusal says how to fix it.
    make_site(&f, 1).await;
    assert_eq!(
        refusal(approve_decision(&f.db, own_input(), f.admin).await),
        "DECISION_NO_SECOND_APPROVER"
    );
    grant_ram_manage(&f, f.reviewer).await;
    assert_eq!(
        refusal(approve_decision(&f.db, own_input(), f.admin).await),
        "DECISION_SELF_APPROVAL"
    );
    assert_eq!(decision.proposed_by_id, Some(f.admin));
    assert!(!decision.site_allows_self_approval);
    let approved = approve_decision(
        &f.db,
        DecideDecisionInput {
            decision_id: decision.id,
            expected_row_version: decision.row_version,
            note: Some("OK".into()),
        },
        f.reviewer,
    )
    .await
    .expect("approve");
    assert_eq!(approved.status, "approved");
    assert!(!approved.self_approved, "approved by a second person");
    assert_eq!(approved.decided_by_id, Some(f.reviewer));
    let applied = apply_decision(
        &f.db,
        DecideDecisionInput {
            decision_id: decision.id,
            expected_row_version: approved.row_version,
            note: None,
        },
        f.admin,
    )
    .await
    .expect("apply");
    assert_eq!(applied.status, "applied");
    assert_eq!(applied.linked_pm_version_no, Some(2));
    assert_eq!(applied.effect.state, "not_yet_measured");
    let trig: String =
        f.db.query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT trigger_definition_json || '|' || source_type FROM pm_plan_versions WHERE id = ?",
            [applied.linked_pm_plan_version_id.expect("version").into()],
        ))
        .await
        .expect("q")
        .expect("row")
        .try_get_by_index(0)
        .expect("s");
    let (json, source) = trig.split_once('|').expect("pair");
    let v: serde_json::Value = serde_json::from_str(json).expect("json");
    assert_eq!(
        (v["interval_unit"].as_str(), v["interval_value"].as_f64()),
        (Some("week"), Some(16.0))
    );
    assert_eq!(source, "reliability_study_decision");

    // A one-off work order on the pump, rejected first, then recorded again and applied.
    let wo_input = || CreateDecisionInput {
        study_id,
        title: "Contrôle d'alignement P-101".into(),
        action_kind: "one_off_wo".into(),
        equipment_id: Some(f.p101),
        pm_plan_id: None,
        proposed_interval_hours: None,
        wo_type_code: Some("corrective".into()),
        approver_id: None,
        fmeca_item_id: None,
        rcm_decision_id: None,
        justification: Some("Taux de défaillance relevé par l'étude".into()),
        planned_cost: None,
        failure_cost: None,
    };
    let d = create_decision(&f.db, wo_input(), f.admin).await.expect("wo decision");
    let missing_reason = reject_decision(
        &f.db,
        DecideDecisionInput {
            decision_id: d.id,
            expected_row_version: d.row_version,
            note: None,
        },
        f.admin,
    )
    .await;
    assert!(matches!(missing_reason, Err(AppError::ValidationFailed(m)) if m[0] == "DECISION_REJECT_REASON_REQUIRED"));
    let self_designated = create_decision(
        &f.db,
        CreateDecisionInput {
            approver_id: Some(f.admin),
            ..wo_input()
        },
        f.admin,
    )
    .await;
    assert!(matches!(self_designated, Err(AppError::ValidationFailed(m)) if m[0] == "DECISION_SELF_APPROVER"));
    let d = create_decision(&f.db, wo_input(), f.admin).await.expect("wo decision");
    let d = approve_decision(
        &f.db,
        DecideDecisionInput {
            decision_id: d.id,
            expected_row_version: d.row_version,
            note: None,
        },
        f.reviewer,
    )
    .await
    .expect("approve");
    let d = apply_decision(
        &f.db,
        DecideDecisionInput {
            decision_id: d.id,
            expected_row_version: d.row_version,
            note: None,
        },
        f.admin,
    )
    .await
    .expect("apply wo");
    assert!(d.linked_work_order_code.is_some());
    let all = list_decisions(&f.db, study_id).await.expect("list");
    assert_eq!(all.len(), 3);

    // The pumps' site opts out: the proposer may name themselves approver and approve; the record
    // says so.
    grant_ram_manage(&f, f.admin).await;
    set_opt_out(&f, 1, true, None).await;
    let mine = create_decision(
        &f.db,
        CreateDecisionInput {
            approver_id: Some(f.admin),
            ..wo_input()
        },
        f.admin,
    )
    .await
    .expect("self-designated under the site opt-out");
    assert!(mine.site_allows_self_approval);
    let mine = approve_decision(
        &f.db,
        DecideDecisionInput {
            decision_id: mine.id,
            expected_row_version: mine.row_version,
            note: None,
        },
        f.admin,
    )
    .await
    .expect("self-approval under the site opt-out");
    assert!(mine.self_approved);

    // A self-approval arriving by synchronisation follows the same site rule.
    let study_sync: String = text(
        &f,
        &format!("SELECT entity_sync_id FROM reliability_studies WHERE id = {study_id}"),
    )
    .await;
    let pump_sync: String = text(
        &f,
        &format!("SELECT entity_sync_id FROM equipment WHERE id = {}", f.p101),
    )
    .await;
    let payload = |decider: &str, study: &str| {
        serde_json::json!({
            "entity_sync_id": "rsd-remote-1",
            "title": "Contrôle d'alignement",
            "status": "approved",
            "study_sync_id": study,
            "equipment_sync_id": pump_sync,
            "proposed_by_sync_id": "user-a",
            "decided_by_sync_id": decider,
        })
        .as_object()
        .cloned()
        .expect("object")
    };
    let db = &f.db;
    let inbound = |p: serde_json::Map<String, serde_json::Value>| async move {
        inbound_self_approval_check(
            db,
            p.get("entity_sync_id")
                .and_then(serde_json::Value::as_str)
                .unwrap_or_default(),
            &p,
        )
        .await
        .expect("check")
    };
    let is_conflict = |v: &Option<InboundDecisionVerdict>, needle: &str| matches!(v, Some(InboundDecisionVerdict::Conflict(m)) if m.contains(needle));
    assert!(
        inbound(payload("user-a", &study_sync)).await.is_none(),
        "site opted out"
    );

    // Back to four-eyes (audited): the stored self-approval keeps its label, derived at read.
    set_opt_out(&f, 1, false, Some(1)).await;
    let audit = text(
        &f,
        &format!(
            "SELECT COALESCE(old_value_json, '-') || '>' || new_value_json || '|' || changed_by_id || '|' || \
                    required_step_up || '|' || reason || '|' || (changed_at IS NOT NULL) \
             FROM site_setting_events WHERE site_node_id = 1 AND setting_key = '{SELF_APPROVAL_SETTING}' \
             ORDER BY id DESC LIMIT 1"
        ),
    )
    .await;
    assert_eq!(
        audit,
        format!("true>false|{}|1|Single reliability engineer on this site|1", f.admin)
    );
    let listed = list_decisions(&f.db, study_id).await.expect("list");
    assert!(listed
        .iter()
        .any(|d| d.id == mine.id && d.self_approved && !d.site_allows_self_approval));
    assert_eq!(listed.iter().filter(|d| d.self_approved).count(), 1);
    // A stale row version is refused (someone changed the rule meanwhile).
    let stale = crate::settings::site::set_site_setting(
        &f.db,
        &crate::settings::site::SetSiteSettingInput {
            site_node_id: 1,
            key: SELF_APPROVAL_SETTING.into(),
            value: true,
            reason: "Single reliability engineer on this site".into(),
            expected_row_version: Some(1),
        },
        i32::try_from(f.admin).expect("id"),
        true,
    )
    .await;
    assert!(matches!(stale, Err(AppError::ValidationFailed(m)) if m[0] == "SITE_SETTING_STALE"));

    assert!(is_conflict(&inbound(payload("user-a", &study_sync)).await, "four-eyes"));
    assert!(
        inbound(payload("user-b", &study_sync)).await.is_none(),
        "approved by a second person"
    );
    // A study not applied here yet: the row waits (missing parent), it is not judged.
    assert!(matches!(
        inbound(payload("user-a", "unknown-study")).await,
        Some(InboundDecisionVerdict::Defer(_))
    ));
    // A local id instead of a sync id is not trusted.
    let mut numeric = payload("user-a", &study_sync);
    numeric.insert("study_sync_id".into(), serde_json::json!(study_id));
    assert!(matches!(inbound(numeric).await, Some(InboundDecisionVerdict::Defer(_))));
    // Still proposed but naming its proposer as decider: refused.
    let mut proposed = payload("user-a", &study_sync);
    proposed.insert("status".into(), "proposed".into());
    assert!(is_conflict(&inbound(proposed).await, "still proposed"));
    // Rejected by its proposer (a withdrawal): accepted, as on this device.
    let mut withdrawn = payload("user-a", &study_sync);
    withdrawn.insert("status".into(), "rejected".into());
    assert!(inbound(withdrawn).await.is_none());

    // "Already held": the self-approval stored here before (under the opt-out) comes back.
    let mine_sync = text(
        &f,
        &format!(
            "SELECT entity_sync_id FROM reliability_study_decisions WHERE id = {}",
            mine.id
        ),
    )
    .await;
    let admin_sync = text(
        &f,
        &format!("SELECT entity_sync_id FROM user_accounts WHERE id = {}", f.admin),
    )
    .await;
    let held = |status: &str, equipment: &str| {
        serde_json::json!({
            "entity_sync_id": mine_sync,
            "title": "Contrôle d'alignement",
            "status": status,
            "study_sync_id": study_sync,
            "equipment_sync_id": equipment,
            "proposed_by_sync_id": admin_sync,
            "decided_by_sync_id": admin_sync,
        })
        .as_object()
        .cloned()
        .expect("object")
    };
    assert!(
        inbound(held("approved", &pump_sync)).await.is_none(),
        "same approval, same parties"
    );
    assert!(inbound(held("applied", &pump_sync)).await.is_none(), "further along");
    let other_pump = text(
        &f,
        &format!("SELECT entity_sync_id FROM equipment WHERE id = {}", f.p102),
    )
    .await;
    assert!(
        is_conflict(&inbound(held("approved", &other_pump)).await, "four-eyes"),
        "a held approval does not cover another equipment"
    );
    // Parties left out of the payload are taken from the local row.
    let mut partial = held("approved", &other_pump);
    partial.remove("proposed_by_sync_id");
    partial.remove("decided_by_sync_id");
    assert!(is_conflict(&inbound(partial).await, "four-eyes"));

    // The real wire format, through the materializer: the stored self-approval as this device
    // would send it comes back unchanged; the same row naming another equipment is a conflict.
    let layout = crate::sync::row_layout::layout(&f.db, "reliability_study_decisions")
        .await
        .expect("layout");
    let wire = crate::sync::row_codec::load_row_payload(
        &f.db,
        &layout,
        &crate::sync::row_codec::RowLocator::Identity(mine_sync.clone()),
    )
    .await
    .expect("payload")
    .expect("row");
    assert!(wire.payload.contains_key("proposed_by_sync_id") && wire.payload.contains_key("study_sync_id"));
    let replayed = crate::sync::row_codec::apply_row(
        &f.db,
        &layout,
        &wire.entity_sync_id,
        "upsert",
        &wire.payload_json().expect("json"),
    )
    .await
    .expect("apply");
    assert!(
        !matches!(replayed, crate::sync::materialize::ApplyOutcome::Conflict { .. }),
        "a held self-approval replayed is not refused: {replayed:?}"
    );
    let mut moved = wire.payload.clone();
    moved.insert("equipment_sync_id".into(), other_pump.clone().into());
    let refused = crate::sync::row_codec::apply_row(
        &f.db,
        &layout,
        &wire.entity_sync_id,
        "upsert",
        &serde_json::to_string(&moved).expect("json"),
    )
    .await
    .expect("apply");
    assert!(
        matches!(refused, crate::sync::materialize::ApplyOutcome::Conflict { ref code, .. } if code == "DECISION_SELF_APPROVAL"),
        "{refused:?}"
    );
}

#[tokio::test]
async fn the_decision_site_comes_from_the_resolved_equipment_and_the_strictest_site_applies() {
    let f = setup().await;
    let study_id = scenario(&f).await;
    make_site(&f, 1).await;
    grant_ram_manage(&f, f.admin).await;
    grant_ram_manage(&f, f.reviewer).await;
    set_opt_out(&f, 1, true, None).await;
    // P-102 leaves every site: a work order on P-101 still resolves to site 1 (no false
    // "site unknown" for a study spanning equipment without a site).
    exec(
        &f.db,
        &format!("UPDATE equipment SET installed_at_node_id = NULL WHERE id = {}", f.p102),
    )
    .await;
    let input = |equipment: i64| CreateDecisionInput {
        study_id,
        title: "Contrôle".into(),
        action_kind: "one_off_wo".into(),
        equipment_id: Some(equipment),
        pm_plan_id: None,
        proposed_interval_hours: None,
        wo_type_code: Some("corrective".into()),
        approver_id: Some(f.admin),
        fmeca_item_id: None,
        rcm_decision_id: None,
        justification: Some("Taux de défaillance relevé par l'étude".into()),
        planned_cost: None,
        failure_cost: None,
    };
    let d = create_decision(&f.db, input(f.p101), f.admin)
        .await
        .expect("self-designated at site 1");
    assert!(d.site_allows_self_approval);
    let on_p102 = create_decision(&f.db, input(f.p102), f.admin).await;
    assert!(
        matches!(on_p102, Err(AppError::ValidationFailed(ref m)) if m[0] == "DECISION_SELF_APPROVAL_SITE_UNKNOWN"),
        "{on_p102:?}"
    );
    // Moving P-101 out of its site after the proposal does not lift four-eyes: the strictest of
    // the stored site (1, opted out) and the current one (none) applies.
    exec(
        &f.db,
        &format!("UPDATE equipment SET installed_at_node_id = NULL WHERE id = {}", f.p101),
    )
    .await;
    let refused = approve_decision(
        &f.db,
        DecideDecisionInput {
            decision_id: d.id,
            expected_row_version: d.row_version,
            note: None,
        },
        f.admin,
    )
    .await;
    assert!(
        matches!(refused, Err(AppError::ValidationFailed(ref m)) if m[0] == "DECISION_SELF_APPROVAL_SITE_UNKNOWN"),
        "{refused:?}"
    );
    let stored: i64 = scalar(
        &f.db,
        &format!(
            "SELECT site_recorded FROM reliability_study_decisions WHERE id = {}",
            d.id
        ),
    )
    .await;
    assert_eq!(stored, 1);
}

#[tokio::test]
async fn site_rules_are_validated_audited_and_fail_safe() {
    let f = setup().await;
    make_site(&f, 1).await;
    let set = |site: i64, key: &str, reason: &str| crate::settings::site::SetSiteSettingInput {
        site_node_id: site,
        key: key.into(),
        value: true,
        reason: reason.into(),
        expected_row_version: None,
    };
    let code = |r: AppResult<()>| match r {
        Err(AppError::ValidationFailed(m)) => m[0].clone(),
        other => panic!("expected a refusal, got {other:?}"),
    };
    let admin = i32::try_from(f.admin).expect("id");
    let reason = "Single reliability engineer on this site";
    assert_eq!(
        code(
            crate::settings::site::set_site_setting(&f.db, &set(1, SELF_APPROVAL_SETTING, "short"), admin, true).await
        ),
        "SETTING_REASON_REQUIRED"
    );
    assert_eq!(
        code(crate::settings::site::set_site_setting(&f.db, &set(1, "no.such.rule", reason), admin, true).await),
        "SITE_SETTING_UNKNOWN"
    );
    assert_eq!(
        code(
            crate::settings::site::set_site_setting(&f.db, &set(999_999, SELF_APPROVAL_SETTING, reason), admin, true)
                .await
        ),
        "SITE_SETTING_NOT_A_SITE"
    );

    // An unreadable stored value reads as four-eyes and is flagged, it never breaks the screens.
    exec(
        &f.db,
        &format!(
            "INSERT INTO site_settings (entity_sync_id, site_node_id, setting_key, value_json) \
             VALUES ('ss-bad', 1, '{SELF_APPROVAL_SETTING}', 'yes please')"
        ),
    )
    .await;
    assert_eq!(
        crate::settings::site::site_setting(&f.db, 1, SELF_APPROVAL_SETTING)
            .await
            .expect("read"),
        None
    );
    let views = crate::settings::site::list_site_settings(&f.db, SELF_APPROVAL_SETTING)
        .await
        .expect("list");
    assert!(views
        .iter()
        .any(|v| v.site_node_id == 1 && v.value_unreadable && v.value.is_none()));
    exec(&f.db, "DELETE FROM site_settings WHERE entity_sync_id = 'ss-bad'").await;
}

#[tokio::test]
async fn a_synced_site_opt_out_needs_its_audited_change() {
    use crate::settings::site::{inbound_site_setting_check, inbound_site_setting_event_check, InboundVerdict};
    let f = setup().await;
    make_site(&f, 1).await;
    let site_sync = text(&f, "SELECT entity_sync_id FROM org_nodes WHERE id = 1").await;
    let admin_sync = text(
        &f,
        &format!("SELECT entity_sync_id FROM user_accounts WHERE id = {}", f.admin),
    )
    .await;
    let rule = |value: &str, at: &str, by: &str| {
        serde_json::json!({
            "entity_sync_id": "ss-remote",
            "site_node_sync_id": site_sync,
            "setting_key": SELF_APPROVAL_SETTING,
            "value_json": value,
            "updated_by_sync_id": by,
            "updated_at": at,
        })
        .as_object()
        .cloned()
        .expect("object")
    };
    let verdict = |p: serde_json::Map<String, serde_json::Value>| {
        let db = &f.db;
        async move { inbound_site_setting_check(db, "ss-remote", &p).await.expect("check") }
    };
    let conflict_code = |v: &Option<InboundVerdict>| match v {
        Some(InboundVerdict::Conflict { code, .. }) => *code,
        other => panic!("expected a conflict, got {other:?}"),
    };
    // Turned on with no audit event received yet (a sync page or push batch can end between the
    // rule and its event): the rule waits for it, never applied meanwhile.
    assert!(matches!(
        verdict(rule("true", "2026-10-17T10:00:00Z", &admin_sync)).await,
        Some(InboundVerdict::Defer(_))
    ));
    // Turning it off (the strict side) is applied.
    assert!(verdict(rule("false", "2026-10-17T10:00:00Z", &admin_sync))
        .await
        .is_none());
    // Unknown rule or unreadable value: conflict.
    let mut unknown = rule("true", "2026-10-17T10:00:00Z", &admin_sync);
    unknown.insert("setting_key".into(), "no.such.rule".into());
    assert_eq!(conflict_code(&verdict(unknown).await), "SITE_SETTING_UNKNOWN");
    assert_eq!(
        conflict_code(&verdict(rule("\"yes\"", "2026-10-17T10:00:00Z", &admin_sync)).await),
        "SITE_SETTING_INVALID"
    );
    // The audit event still in the inbox: the rule waits for it.
    let event_payload = serde_json::json!({
        "entity_sync_id": "sse-remote",
        "site_node_sync_id": site_sync,
        "setting_key": SELF_APPROVAL_SETTING,
        "old_value_json": null,
        "new_value_json": "true",
        "reason": "Single reliability engineer on this site",
        "changed_by_sync_id": admin_sync,
        "required_step_up": 1,
        "changed_at": "2026-10-17T10:00:00Z",
    });
    exec(
        &f.db,
        &format!(
            "INSERT INTO sync_inbox (server_batch_id, checkpoint_token, entity_type, entity_sync_id, operation, \
             row_version, payload_json, payload_hash) VALUES ('b1', 'c1', 'site_setting_events', 'sse-remote', \
             'upsert', 1, '{}', 'h1')",
            event_payload.to_string().replace('\'', "''")
        ),
    )
    .await;
    assert!(matches!(
        verdict(rule("true", "2026-10-17T10:00:00Z", &admin_sync)).await,
        Some(InboundVerdict::Defer(_))
    ));
    // The audit event checks: a relaxing change without step-up or without a reason is refused.
    let mut no_step_up = event_payload.as_object().cloned().expect("object");
    no_step_up.insert("required_step_up".into(), serde_json::json!(0));
    assert!(matches!(
        inbound_site_setting_event_check(&f.db, &no_step_up)
            .await
            .expect("check"),
        Some(InboundVerdict::Conflict { .. })
    ));
    let mut no_reason = event_payload.as_object().cloned().expect("object");
    no_reason.insert("reason".into(), "ok".into());
    assert!(matches!(
        inbound_site_setting_event_check(&f.db, &no_reason)
            .await
            .expect("check"),
        Some(InboundVerdict::Conflict { .. })
    ));
    assert!(
        inbound_site_setting_event_check(&f.db, event_payload.as_object().expect("object"))
            .await
            .expect("check")
            .is_none()
    );
    // With its audited change here (made under step-up by a settings administrator): applied.
    crate::settings::site::set_site_setting(
        &f.db,
        &crate::settings::site::SetSiteSettingInput {
            site_node_id: 1,
            key: SELF_APPROVAL_SETTING.into(),
            value: true,
            reason: "Single reliability engineer on this site".into(),
            expected_row_version: None,
        },
        i32::try_from(f.admin).expect("id"),
        true,
    )
    .await
    .expect("local audited change");
    let at = text(
        &f,
        &format!("SELECT changed_at FROM site_setting_events WHERE setting_key = '{SELF_APPROVAL_SETTING}' ORDER BY id DESC LIMIT 1"),
    )
    .await;
    assert!(
        verdict(rule("true", &at, &admin_sync)).await.is_none(),
        "audited by an administrator"
    );
    // The same change claimed by someone else than its audited author: conflict.
    let reviewer_sync = text(
        &f,
        &format!("SELECT entity_sync_id FROM user_accounts WHERE id = {}", f.reviewer),
    )
    .await;
    assert_eq!(
        conflict_code(&verdict(rule("true", &at, &reviewer_sync)).await),
        "SITE_SETTING_UNAUDITED"
    );
}

/// Received site rule times are compared as instants, whatever their format: an older "on"
/// replayed after a later "off" written in another format does not win, and a rule whose time
/// cannot be read is refused as invalid.
#[tokio::test]
async fn a_received_site_rule_time_is_read_as_an_instant_in_any_format() {
    use crate::settings::site::{inbound_site_setting_check, InboundVerdict};
    let f = setup().await;
    make_site(&f, 1).await;
    let site_sync = text(&f, "SELECT entity_sync_id FROM org_nodes WHERE id = 1").await;
    let admin_sync = text(
        &f,
        &format!("SELECT entity_sync_id FROM user_accounts WHERE id = {}", f.admin),
    )
    .await;
    let rule = |at: &str| {
        serde_json::json!({
            "entity_sync_id": "ss-formats",
            "site_node_sync_id": site_sync,
            "setting_key": SELF_APPROVAL_SETTING,
            "value_json": "true",
            "updated_by_sync_id": admin_sync,
            "updated_at": at,
        })
        .as_object()
        .cloned()
        .expect("object")
    };
    let conflict_code = |v: Option<InboundVerdict>| match v {
        Some(InboundVerdict::Conflict { code, .. }) => code,
        other => panic!("expected a conflict, got {other:?}"),
    };
    // "On" at 09:00 UTC written in the SQLite form, then "off" at 10:00 UTC written with an offset
    // (08:00-02:00): as text the "off" reads earlier than a 09:00 UTC replay, so only an instant
    // comparison sees that the "off" is the latest change.
    for (id, old, new, reason, at) in [
        (
            "sse-fmt-on",
            "false",
            "true",
            "Single reliability engineer on this site",
            "2026-10-18 09:00:00",
        ),
        (
            "sse-fmt-off",
            "true",
            "false",
            "Second engineer joined the site",
            "2026-10-18T08:00:00-02:00",
        ),
    ] {
        exec(
            &f.db,
            &format!(
                "INSERT INTO site_setting_events (entity_sync_id, site_node_id, setting_key, old_value_json, \
                 new_value_json, reason, changed_by_id, required_step_up, changed_at) VALUES \
                 ('{id}', 1, '{SELF_APPROVAL_SETTING}', '{old}', '{new}', '{reason}', {}, 1, '{at}')",
                f.admin
            ),
        )
        .await;
    }
    // The 09:00 "on" replayed, in a third format (fractional seconds, `Z`): the later "off" wins.
    let replay = inbound_site_setting_check(&f.db, "ss-formats", &rule("2026-10-18T09:00:00.000Z"))
        .await
        .expect("check");
    assert_eq!(conflict_code(replay), "SITE_SETTING_UNAUDITED");
    // A rule whose time of change cannot be read: invalid, never applied.
    let unreadable = inbound_site_setting_check(&f.db, "ss-formats", &rule("yesterday morning"))
        .await
        .expect("check");
    assert_eq!(conflict_code(unreadable), "SITE_SETTING_INVALID");
}

/// Makes `node`'s type able to own work: the node is a planning site.
async fn make_site(f: &Fixture, node: i64) {
    exec(
        &f.db,
        &format!("UPDATE org_node_types SET can_own_work = 1 WHERE id = (SELECT node_type_id FROM org_nodes WHERE id = {node})"),
    )
    .await;
}

async fn text(f: &Fixture, sql: &str) -> String {
    f.db.query_one(Statement::from_string(DbBackend::Sqlite, sql.to_string()))
        .await
        .expect("q")
        .expect("row")
        .try_get_by_index::<String>(0)
        .expect("text")
}

/// Gives `user` a tenant-wide role holding the approve right of reliability decisions.
async fn grant_ram_manage(f: &Fixture, user: i64) {
    let role = scalar(
        &f.db,
        &format!(
            "SELECT rp.role_id FROM role_permissions rp JOIN permissions p ON p.id = rp.permission_id              WHERE p.name = '{}' ORDER BY rp.role_id LIMIT 1",
            crate::rbac::permissions::RAM_MANAGE
        ),
    )
    .await;
    exec(
        &f.db,
        &format!(
            "INSERT OR IGNORE INTO user_scope_assignments (entity_sync_id, user_id, role_id, scope_type, \
             created_at, updated_at, row_version) VALUES ('rs-usa-{user}', {user}, {role}, 'tenant', \
             strftime('%Y-%m-%dT%H:%M:%SZ','now'), strftime('%Y-%m-%dT%H:%M:%SZ','now'), 1)"
        ),
    )
    .await;
}

/// Sets the site's four-eyes opt-out as Settings does (audited).
async fn set_opt_out(f: &Fixture, site: i64, allowed: bool, expected_row_version: Option<i64>) {
    crate::settings::site::set_site_setting(
        &f.db,
        &crate::settings::site::SetSiteSettingInput {
            site_node_id: site,
            key: SELF_APPROVAL_SETTING.into(),
            value: allowed,
            reason: "Single reliability engineer on this site".into(),
            expected_row_version,
        },
        i32::try_from(f.admin).expect("id"),
        true,
    )
    .await
    .expect("site rule");
}

#[tokio::test]
async fn fleet_view_ranks_equipment_by_downtime_with_pooled_kpis() {
    let f = setup().await;
    scenario(&f).await;
    let v = fleet_view(
        &f.db,
        FleetViewFilter {
            period_start: "2025-02-01T00:00:00Z".into(),
            period_end: "2025-12-31T00:00:00Z".into(),
            org_node_id: Some(1),
            equipment_class_id: Some(f.class_id),
            limit: None,
            offset: None,
            ..FleetViewFilter::default()
        },
    )
    .await
    .expect("fleet");
    assert_eq!(v.kpis.equipment_count, 2);
    assert!(!v.kpis.window_too_short);
    // P-101: F1 10 h + F2 6 h; P-102: 4 + 4 + 2 h.
    assert_eq!(v.kpis.failure_count, 5);
    close(v.kpis.downtime_hours, 26.0, 1e-9);
    assert_eq!(v.rows[0].asset_code, "P-101");
    close(v.rows[0].downtime_share, 16.0 / 26.0, 1e-12);
    let hours = 333.0 * 24.0;
    close(v.kpis.exposure_hours, 2.0 * hours, 1e-6);
    // MTBF over every unplanned failure (F5 has no failure mode: it still counts).
    close(v.rows[0].mtbf_hours.expect("mtbf"), hours / 2.0, 1e-6);
    assert_eq!(
        (v.kpis.eligible_failure_count, v.kpis.mtbf_excluded_missing_date),
        (5, 0)
    );
    close(v.kpis.mtbf_hours.expect("fleet mtbf"), 2.0 * hours / 5.0, 1e-6);
    // MTTR = time to restore: only F1 has both times (10:00 -> 20:00); F2..F5 lack restored_at.
    // julianday() arithmetic is precise to about a millisecond.
    close(v.rows[0].mttr_hours.expect("mttr"), 10.0, 1e-6);
    close(v.kpis.mttr_hours.expect("fleet mttr"), 10.0, 1e-6);
    assert_eq!(v.kpis.restore_count, 1);
    assert_eq!(v.kpis.restore_excluded_missing_restored_at, 4);
    assert_eq!(v.kpis.restore_excluded_missing_failed_at, 0);
    // Mean active repair (separate figure): 5 + 3 + 2 + 2 + 1 h over 5 failures.
    close(v.kpis.mean_active_repair_hours.expect("repair"), 13.0 / 5.0, 1e-9);
    assert_eq!(
        (v.kpis.active_repair_count, v.kpis.repair_excluded_missing_hours),
        (5, 0)
    );
    // A_o = MTBF / (MTBF + MTTR restore).
    let mtbf = 2.0 * hours / 5.0;
    close(v.kpis.availability_operational.expect("ao"), mtbf / (mtbf + 10.0), 1e-9);
    // Nothing has a cause: no record is complete.
    close(v.kpis.data_quality.expect("dq"), 0.0, 1e-12);
    assert_eq!(v.kpis.records_missing_mode, 1);
    assert_eq!(v.kpis.records_missing_cause, 5);
    assert_eq!(v.kpis.records_missing_mechanism, 5);
    assert_eq!((v.kpis.operating_basis_count, v.kpis.calendar_basis_count), (0, 2));
    assert_eq!(v.rows[0].data_quality, "no_operating_hours");
    assert!(v.rows[0].last_study_id.is_some());
    assert!(v.equipment_classes.iter().any(|c| c.id == f.class_id));
    assert!(v.org_nodes.iter().any(|n| n.id == 1));

    // Pages of the ranking: the second page holds the second asset; KPIs still cover both.
    let page2 = fleet_view(
        &f.db,
        FleetViewFilter {
            period_start: "2025-02-01T00:00:00Z".into(),
            period_end: "2025-12-31T00:00:00Z".into(),
            org_node_id: Some(1),
            equipment_class_id: Some(f.class_id),
            limit: Some(1),
            offset: Some(1),
            ..FleetViewFilter::default()
        },
    )
    .await
    .expect("page 2");
    assert_eq!((page2.rows.len(), page2.total_rows), (1, 2));
    assert_eq!(page2.rows[0].equipment_id, v.rows[1].equipment_id);
    assert_eq!(page2.kpis.equipment_count, 2);

    let other = fleet_view(
        &f.db,
        FleetViewFilter {
            period_start: "2024-01-01T00:00:00Z".into(),
            period_end: "2024-06-01T00:00:00Z".into(),
            ..FleetViewFilter::default()
        },
    )
    .await
    .expect("empty period");
    assert_eq!(other.kpis.failure_count, 0);
    assert!(other.rows.is_empty() && other.kpis.data_quality.is_none());
}

/// L2-17 / L2-22: the ranking can be ordered by a column before it is paged, an unknown column is
/// refused with its GATE_ code, and one equipment's figures are the fleet row's.
#[tokio::test]
async fn fleet_view_sorts_by_column_and_asset_figures_match_the_row() {
    let f = setup().await;
    scenario(&f).await;
    let filter = |sort_by: &str, sort_desc: Option<bool>| FleetViewFilter {
        period_start: "2025-02-01T00:00:00Z".into(),
        period_end: "2025-12-31T00:00:00Z".into(),
        org_node_id: Some(1),
        equipment_class_id: Some(f.class_id),
        sort_by: Some(sort_by.into()),
        sort_desc,
        ..FleetViewFilter::default()
    };
    // P-101: 2 failures, 16 h; P-102: 3 failures, 10 h.
    let by_failures = fleet_view(&f.db, filter("failures", None)).await.expect("failures");
    assert_eq!(by_failures.rows[0].asset_code, "P-102");
    let ascending = fleet_view(&f.db, filter("failures", Some(false)))
        .await
        .expect("failures asc");
    assert_eq!(ascending.rows[0].asset_code, "P-101");
    let refused = fleet_view(&f.db, filter("colour", None)).await;
    match refused {
        Err(AppError::ValidationFailed(m)) => assert!(m[0].starts_with("GATE_REL_FLEET_SORT_INVALID")),
        _ => panic!("an unknown sort column must be refused"),
    }
    let figures = asset_figures(
        &f.db,
        by_failures.rows[0].equipment_id,
        "2025-02-01T00:00:00Z",
        "2025-12-31T00:00:00Z",
    )
    .await
    .expect("asset figures");
    assert_eq!(figures.failures, by_failures.rows[0].failures);
    close(figures.downtime_hours, by_failures.rows[0].downtime_hours, 1e-9);
}

/// Sets cause "not determined" and a mechanism on the failure record `tag` (complete coding).
async fn code_completely(f: &Fixture, tag: &str, mechanism: i64) {
    exec(
        &f.db,
        &format!(
            "UPDATE failure_events SET cause_not_determined = 1, failure_mechanism_id = {mechanism} \
             WHERE entity_sync_id = 'st-fe-{tag}'"
        ),
    )
    .await;
}

async fn mechanism_id(f: &Fixture) -> i64 {
    crate::wo::closeout_reference_catalog::ensure_value(
        &f.db,
        "WORK.FAILURE_MECHANISMS",
        "ST_WEAR",
        "Usure",
        None,
        None,
        90,
    )
    .await
    .expect("mechanism");
    scalar(
        &f.db,
        "SELECT v.id FROM reference_values v JOIN reference_sets s ON s.id = v.set_id \
         JOIN reference_domains d ON d.id = s.domain_id WHERE d.code = 'WORK.FAILURE_MECHANISMS' AND v.code = 'ST_WEAR'",
    )
    .await
}

fn quality_filter(class: Option<i64>, org: Option<i64>) -> crate::reliability::study::data_quality::DataQualityFilter {
    crate::reliability::study::data_quality::DataQualityFilter {
        period_start: "2025-02-01T00:00:00Z".into(),
        period_end: "2025-12-31T00:00:00Z".into(),
        org_node_id: org,
        equipment_class_id: class,
    }
}

fn fleet_filter(class: Option<i64>, org: Option<i64>) -> FleetViewFilter {
    FleetViewFilter {
        period_start: "2025-02-01T00:00:00Z".into(),
        period_end: "2025-12-31T00:00:00Z".into(),
        org_node_id: org,
        equipment_class_id: class,
        limit: None,
        offset: None,
        ..FleetViewFilter::default()
    }
}

/// L2-11: the RAMS home card and the quality page count complete records with one predicate
/// (mode + cause or not determined, close-out coding as fallback; the mechanism is optional) under
/// the same period, class and site.
#[tokio::test]
async fn home_card_and_quality_page_share_the_completeness_predicate() {
    let f = setup().await;
    scenario(&f).await;
    let mech = mechanism_id(&f).await;
    // F2 coded on the record itself; F1 (from OT-2025-0412) coded on its close-out only.
    code_completely(&f, "f2", mech).await;
    exec(
        &f.db,
        &format!(
            "INSERT INTO work_order_failure_details (work_order_id, failure_mode_id, cause_not_determined, \
             failure_mechanism_id) VALUES ((SELECT id FROM work_orders WHERE code = 'OT-2025-0412'), {}, 1, {mech})",
            f.mode_id
        ),
    )
    .await;
    // F4: mode and cause (not determined), no mechanism -> complete, the mechanism is optional.
    exec(
        &f.db,
        "UPDATE failure_events SET cause_not_determined = 1 WHERE entity_sync_id = 'st-fe-f4'",
    )
    .await;
    let admin = i32::try_from(f.admin).expect("id");

    for (class, org) in [(None, None), (Some(f.class_id), Some(1)), (Some(f.class_id), None)] {
        let home = fleet_view(&f.db, fleet_filter(class, org)).await.expect("fleet").kpis;
        let page = crate::reliability::study::data_quality::data_quality(&f.db, &quality_filter(class, org), admin)
            .await
            .expect("quality");
        assert_eq!(
            (home.failure_count, home.records_complete),
            (page.records, page.records_complete)
        );
        assert_eq!((page.records, page.records_complete), (5, 3), "{class:?} {org:?}");
        assert_eq!(
            (
                home.records_missing_mode,
                home.records_missing_cause,
                home.records_missing_mechanism
            ),
            (
                page.records_missing_mode,
                page.records_missing_cause,
                page.records_missing_mechanism
            )
        );
        assert_eq!(
            (
                page.records_missing_mode,
                page.records_missing_cause,
                page.records_missing_mechanism
            ),
            (1, 2, 3)
        );
        close(home.data_quality.expect("dq"), 3.0 / 5.0, 1e-12);
        // F1 is complete through its close-out coding: it is not in the gap list.
        assert!(page.coding_gaps.iter().all(|g| g.work_order_code != "OT-2025-0412"));
    }

    // Another class, another site: both screens are empty.
    exec(
        &f.db,
        "INSERT INTO equipment_classes (entity_sync_id, code, name, parent_id, level, is_active, created_at, updated_at) \
         VALUES ('st-class-fan', 'ST_FAN', 'Ventilateur', NULL, 'class', 1, datetime('now'), datetime('now'))",
    )
    .await;
    let fan = scalar(&f.db, "SELECT id FROM equipment_classes WHERE code = 'ST_FAN'").await;
    let home = fleet_view(&f.db, fleet_filter(Some(fan), None))
        .await
        .expect("fleet")
        .kpis;
    let page = crate::reliability::study::data_quality::data_quality(&f.db, &quality_filter(Some(fan), None), admin)
        .await
        .expect("quality");
    assert_eq!((home.failure_count, page.records, page.records_complete), (0, 0, 0));
    assert!(home.data_quality.is_none() && page.coding_gaps.is_empty() && page.no_operating_hours.is_empty());

    // Without its mechanism the record raised from a work order is still complete: counted for
    // information, not listed.
    exec(
        &f.db,
        "UPDATE work_order_failure_details SET failure_mechanism_id = NULL \
         WHERE work_order_id = (SELECT id FROM work_orders WHERE code = 'OT-2025-0412')",
    )
    .await;
    let page = crate::reliability::study::data_quality::data_quality(&f.db, &quality_filter(None, None), admin)
        .await
        .expect("quality");
    assert!(page.coding_gaps.iter().all(|g| g.work_order_code != "OT-2025-0412"));
    assert_eq!((page.records_complete, page.records_missing_mechanism), (3, 4));

    // The gap list names the first missing field of an incomplete record raised from a work order.
    exec(
        &f.db,
        "UPDATE work_order_failure_details SET cause_not_determined = 0 \
         WHERE work_order_id = (SELECT id FROM work_orders WHERE code = 'OT-2025-0412')",
    )
    .await;
    let page = crate::reliability::study::data_quality::data_quality(&f.db, &quality_filter(None, None), admin)
        .await
        .expect("quality");
    let gap = page
        .coding_gaps
        .iter()
        .find(|g| g.work_order_code == "OT-2025-0412")
        .expect("F1 listed");
    assert_eq!(gap.gap, "cause_missing");
    assert_eq!(page.records_complete, 2);
}

/// MTBF counts every unplanned failure; MTTR is the time to restore over failures with both times;
/// the excluded records are counted under the first reason that applies.
#[tokio::test]
async fn fleet_kpis_eligibility_restore_and_exclusions() {
    use crate::reliability::study::fleet_kpis::{fleet_kpis, FleetScope};
    let f = setup().await;
    let m = Some(f.mode_id);
    // P-101: restored after 4 h (active repair 1 h); restored after 8 h (active repair 3 h).
    failure(
        &f.db,
        "a",
        f.p101,
        "2025-03-01T00:00:00Z",
        Some("2025-03-01T04:00:00Z"),
        m,
        None,
        2.0,
    )
    .await;
    failure(
        &f.db,
        "b",
        f.p101,
        "2025-04-01T00:00:00Z",
        Some("2025-04-01T08:00:00Z"),
        m,
        None,
        6.0,
    )
    .await;
    // P-102: not eligible (no mode), restored after 6 h; restored before it failed; no repair hours.
    failure(
        &f.db,
        "c",
        f.p102,
        "2025-05-01T00:00:00Z",
        Some("2025-05-01T06:00:00Z"),
        None,
        None,
        2.0,
    )
    .await;
    failure(
        &f.db,
        "d",
        f.p102,
        "2025-06-01T10:00:00Z",
        Some("2025-06-01T09:00:00Z"),
        m,
        None,
        0.0,
    )
    .await;
    // An eligible record without failure time (dated by detection).
    failure(&f.db, "e", f.p102, "2025-07-01T00:00:00Z", None, m, None, 4.0).await;
    exec(
        &f.db,
        "UPDATE failure_events SET failed_at = NULL WHERE entity_sync_id = 'st-fe-e'",
    )
    .await;
    // A record whose flags are not valid JSON is not eligible (no SQL error).
    failure(&f.db, "g", f.p101, "2025-08-01T00:00:00Z", None, m, None, 2.0).await;
    exec(
        &f.db,
        "UPDATE failure_events SET eligible_flags_json = 'not json' WHERE entity_sync_id = 'st-fe-g'",
    )
    .await;
    // A planned stop is never a failure.
    failure(
        &f.db,
        "p",
        f.p101,
        "2025-09-01T00:00:00Z",
        Some("2025-09-01T05:00:00Z"),
        m,
        None,
        5.0,
    )
    .await;
    exec(
        &f.db,
        "UPDATE failure_events SET is_planned = 1 WHERE entity_sync_id = 'st-fe-p'",
    )
    .await;

    let scope = FleetScope::new("2025-02-01T00:00:00Z", "2025-12-31T00:00:00Z", Some(f.class_id), None).expect("scope");
    let k = fleet_kpis(&f.db, &scope).await.expect("kpis");
    assert_eq!(k.failure_count, 6);
    // Every unplanned failure counts in the MTBF, whatever its coding or its frozen flag (c has no
    // mode, g has unreadable flags).
    assert_eq!((k.eligible_failure_count, k.mtbf_excluded_missing_date), (6, 0));
    let hours = 333.0 * 24.0 * 2.0;
    close(k.mtbf_hours.expect("mtbf"), hours / 6.0, 1e-6);
    // Restore: a 4 h, b 8 h, c 6 h; d restored before failing; e without failure time; g not restored.
    assert_eq!(k.restore_count, 3);
    close(k.mttr_hours.expect("mttr"), 18.0 / 3.0, 1e-9);
    assert_eq!(
        (
            k.restore_excluded_missing_failed_at,
            k.restore_excluded_missing_restored_at,
            k.restore_excluded_inconsistent
        ),
        (1, 1, 1)
    );
    // Active repair (downtime / 2 in the fixture): 1, 3, 1, 2, 1 h; d has none recorded.
    close(k.mean_active_repair_hours.expect("repair"), 8.0 / 5.0, 1e-9);
    assert_eq!((k.active_repair_count, k.repair_excluded_missing_hours), (5, 1));
    let mtbf = hours / 6.0;
    close(k.availability_operational.expect("ao"), mtbf / (mtbf + 6.0), 1e-12);

    // Windows under 90 days give counts only.
    let short = FleetScope::new("2025-03-01T00:00:00Z", "2025-03-31T00:00:00Z", Some(f.class_id), None).expect("scope");
    let k = fleet_kpis(&f.db, &short).await.expect("kpis");
    assert!(k.window_too_short);
    assert_eq!(k.failure_count, 1);
    assert!(k.mtbf_hours.is_none() && k.mttr_hours.is_none());
    assert!(k.mean_active_repair_hours.is_none() && k.availability_operational.is_none());
    let rows = fleet_view(
        &f.db,
        FleetViewFilter {
            period_start: "2025-03-01T00:00:00Z".into(),
            period_end: "2025-03-31T00:00:00Z".into(),
            ..FleetViewFilter::default()
        },
    )
    .await
    .expect("fleet")
    .rows;
    assert!(rows.iter().all(|r| r.mtbf_hours.is_none() && r.mttr_hours.is_none()));
}

/// Hours per equipment: operating hours where run-hour data exists, calendar otherwise; the mix is
/// counted and MTBF uses the hours of every equipment of the fleet.
#[test]
fn fleet_kpis_hours_mix_counts() {
    use std::collections::HashMap;

    use crate::reliability::study::clock::{SOURCE_CALENDAR, SOURCE_METER, SOURCE_RUNTIME_LOGS};
    use crate::reliability::study::fleet_kpis::{kpis_of, AssetAgg, FleetScope, ObservedHours};
    use crate::reliability::study::observation::Observation;
    let scope = FleetScope::new("2025-01-01T00:00:00Z", "2025-12-31T00:00:00Z", None, None).expect("scope");
    let observed = Observation {
        start: scope.start,
        end: scope.end,
        from_first_trace: false,
        opening_failures: 0,
        commissioning_missing: true,
        ended: false,
    };
    let hours: HashMap<i64, ObservedHours> = [
        (
            1,
            ObservedHours {
                hours: 4000.0,
                source: SOURCE_METER,
                observed,
            },
        ),
        (
            2,
            ObservedHours {
                hours: 2000.0,
                source: SOURCE_RUNTIME_LOGS,
                observed,
            },
        ),
        (
            3,
            ObservedHours {
                hours: 8736.0,
                source: SOURCE_CALENDAR,
                observed,
            },
        ),
    ]
    .into_iter()
    .collect();
    let aggs = vec![AssetAgg {
        equipment_id: 1,
        failures: 3,
        restore_hours: 9.0,
        restore_count: 3,
        repair_time_hours: 6.0,
        restore_close_fallback: 1,
        repair_hours: 4.5,
        repair_count: 3,
        ..AssetAgg::default()
    }];
    let k = kpis_of(&scope, &aggs, &hours, 0, 0);
    assert_eq!(
        (k.equipment_count, k.operating_basis_count, k.calendar_basis_count),
        (3, 2, 1)
    );
    close(k.exposure_hours, 14736.0, 1e-9);
    close(k.mtbf_hours.expect("mtbf"), 14736.0 / 3.0, 1e-9);
    close(k.mttr_hours.expect("mttr"), 3.0, 1e-12);
    close(k.mean_active_repair_hours.expect("repair"), 1.5, 1e-12);
    // G4: A_o with the restore time, A_i with the repair time (waiting left out).
    let mtbf = 14736.0 / 3.0;
    close(k.mean_repair_time_hours.expect("mrt"), 2.0, 1e-12);
    close(k.availability_operational.expect("ao"), mtbf / (mtbf + 3.0), 1e-12);
    close(k.availability_inherent.expect("ai"), mtbf / (mtbf + 2.0), 1e-12);
    assert!(k.availability_inherent > k.availability_operational);
    assert_eq!(k.restore_close_fallback_count, 1);
    // No failure: no MTBF and no A_o (never a made-up 100 %).
    let k = kpis_of(&scope, &[], &hours, 0, 0);
    assert!(k.mtbf_hours.is_none() && k.availability_operational.is_none());
    assert!(k.availability_inherent.is_none() && k.mean_repair_time_hours.is_none());
    assert_eq!(k.calendar_basis_count, 1);
}

/// RAMS G5 (EN 13306): a failure raised from a work order is restored when the equipment is back
/// in service, not at the close. Migration 301 re-derives the rows still carrying the close; a
/// time typed by a person is left alone.
#[tokio::test]
async fn work_order_failures_are_restored_at_the_return_to_service() {
    let f = setup().await;
    let m = Some(f.mode_id);
    let wo = |code: &'static str, di_at: &'static str| wo_from_di(&f, code, f.p101, di_at);
    let seg = wo("OT-G5-SEG", "2026-03-01T08:00:00Z").await;
    let end = wo("OT-G5-END", "2026-04-01T08:00:00Z").await;
    let close = wo("OT-G5-CLOSE", "2026-05-01T08:00:00Z").await;
    let typed = wo("OT-G5-TYPED", "2026-06-01T08:00:00Z").await;
    for (id, actual_end, closed_at) in [
        (seg, "'2026-03-01T22:00:00Z'", "2026-03-02T08:00:00Z"),
        (end, "'2026-04-01T15:00:00Z'", "2026-04-02T08:00:00Z"),
        (close, "NULL", "2026-05-02T08:00:00Z"),
        (typed, "NULL", "2026-06-02T08:00:00Z"),
    ] {
        exec(
            &f.db,
            &format!("UPDATE work_orders SET actual_end = {actual_end}, closed_at = '{closed_at}' WHERE id = {id}"),
        )
        .await;
    }
    exec(
        &f.db,
        &format!(
            "INSERT INTO work_order_downtime_segments (work_order_id, started_at, ended_at, downtime_type) VALUES \
             ({seg}, '2026-03-01T10:00:00Z', '2026-03-01T16:00:00Z', 'full'), \
             ({seg}, '2026-03-01T17:00:00Z', '2026-03-01T20:00:00Z', 'full'), \
             ({end}, '2026-04-01T09:00:00Z', NULL, 'full')"
        ),
    )
    .await;
    let rows = [
        ("g5seg", seg, "2026-03-01T10:00:00Z", "2026-03-02T08:00:00Z"),
        ("g5end", end, "2026-04-01T10:00:00Z", "2026-04-02T08:00:00Z"),
        ("g5close", close, "2026-05-01T10:00:00Z", "2026-05-02T08:00:00Z"),
        ("g5typed", typed, "2026-06-01T10:00:00Z", "2026-06-01T12:00:00Z"),
    ];
    for (tag, wo_id, failed, restored) in rows {
        failure(&f.db, tag, f.p101, failed, Some(restored), m, Some(wo_id), 1.0).await;
    }
    // As written before migration 301: no source.
    exec(
        &f.db,
        "UPDATE failure_events SET restored_at_source = NULL WHERE entity_sync_id LIKE 'st-fe-g5%'",
    )
    .await;

    crate::reliability::queries::rederive_wo_restore_times(&f.db)
        .await
        .expect("re-derive");
    crate::reliability::queries::rederive_wo_restore_times(&f.db)
        .await
        .expect("idempotent");

    let row = |tag: &'static str| {
        let db = &f.db;
        async move {
            let r = db
                .query_one(Statement::from_string(
                    DbBackend::Sqlite,
                    format!("SELECT restored_at, restored_at_source FROM failure_events WHERE entity_sync_id = 'st-fe-{tag}'"),
                ))
                .await
                .expect("query")
                .expect("row");
            (
                r.try_get::<Option<String>>("", "restored_at").expect("restored_at"),
                r.try_get::<Option<String>>("", "restored_at_source").expect("source"),
            )
        }
    };
    let some = |v: &str| Some(v.to_string());
    assert_eq!(
        row("g5seg").await,
        (some("2026-03-01T20:00:00Z"), some("downtime_segment")),
        "last segment end"
    );
    assert_eq!(
        row("g5end").await,
        (some("2026-04-01T15:00:00Z"), some("work_end")),
        "open segment: work end"
    );
    assert_eq!(
        row("g5close").await,
        (some("2026-05-02T08:00:00Z"), some("close")),
        "nothing better: the close"
    );
    assert_eq!(
        row("g5typed").await,
        (some("2026-06-01T12:00:00Z"), None),
        "typed by a person: untouched"
    );

    // Arrival of the work order's times on this PC (sync hooks): the return to service confirmed by
    // a passed verification comes first, for every corrective work order.
    exec(
        &f.db,
        &format!(
            "INSERT INTO work_order_verifications (work_order_id, verified_by_id, verified_at, result, \
             return_to_service_confirmed) VALUES ({close}, {admin}, '2026-05-01T18:00:00Z', 'pass', 1), \
             ({typed}, {admin}, '2026-06-01T18:00:00Z', 'pass', 1)",
            admin = f.admin
        ),
    )
    .await;
    for id in [close, typed] {
        crate::reliability::queries::rederive_restore_of_wo(&f.db, id)
            .await
            .expect("re-derive work order");
    }
    assert_eq!(
        row("g5close").await,
        (some("2026-05-01T18:00:00Z"), some("verification")),
        "derived source worked out again"
    );
    assert_eq!(
        row("g5typed").await,
        (some("2026-06-01T12:00:00Z"), None),
        "typed by a person: still untouched"
    );
    // A PC that has not upgraded sends the close back over a derived time: worked out again here.
    exec(
        &f.db,
        "UPDATE failure_events SET restored_at = '2026-03-02T08:00:00Z' WHERE entity_sync_id = 'st-fe-g5seg'",
    )
    .await;
    crate::reliability::queries::rederive_restore_of_wo(&f.db, seg)
        .await
        .expect("re-derive work order");
    assert_eq!(
        row("g5seg").await,
        (some("2026-03-01T20:00:00Z"), some("downtime_segment")),
        "no drift back to the close"
    );

    // Reopened (`wo::closeout::reopen_wo` clears the close and the work end, then re-derives):
    // no longer restored at that close. Closed again (`close_wo` re-derives the record the
    // ingestion does not write twice): restored at the new work end.
    exec(
        &f.db,
        &format!("UPDATE work_orders SET closed_at = NULL, actual_end = NULL WHERE id = {end}"),
    )
    .await;
    crate::reliability::queries::rederive_restore_of_wo(&f.db, end)
        .await
        .expect("reopen");
    assert_eq!(row("g5end").await, (None, None), "reopened: not restored yet");
    exec(
        &f.db,
        &format!(
            "UPDATE work_orders SET actual_end = '2026-04-03T11:00:00Z', closed_at = '2026-04-03T16:00:00Z' WHERE id = {end}"
        ),
    )
    .await;
    crate::reliability::queries::rederive_restore_of_wo(&f.db, end)
        .await
        .expect("close again");
    assert_eq!(
        row("g5end").await,
        (some("2026-04-03T11:00:00Z"), some("work_end")),
        "closed again: the new work end"
    );
    // Its downtime segment closed by hand (`wo::delay::close_downtime_segment`, which re-derives
    // itself): the end of the stop now restores it, ahead of the work end.
    let open_segment: i64 =
        f.db.query_one(Statement::from_string(
            DbBackend::Sqlite,
            format!("SELECT id FROM work_order_downtime_segments WHERE work_order_id = {end} AND ended_at IS NULL"),
        ))
        .await
        .expect("query")
        .expect("open segment")
        .try_get("", "id")
        .expect("id");
    crate::wo::delay::close_downtime_segment(&f.db, open_segment, Some("2026-04-03T09:00:00Z".into()))
        .await
        .expect("close the segment");
    assert_eq!(
        row("g5end").await,
        (some("2026-04-03T09:00:00Z"), some("downtime_segment")),
        "segment closed: restored at the end of the stop"
    );

    // The record form (`queries::upsert_failure_event`). A derived time cleared is not kept empty
    // as if typed: no time is typed, so it is derived again. A record created against a work
    // order without a time gets the derived one at once (one record per work order: the
    // UNIQUE (source_type, source_id) of `failure_events`, so a work order of its own).
    let form = |id: Option<i64>, version: Option<i64>, wo_id: i64, failed_at: &str, restored_at: Option<&str>| {
        crate::reliability::domain::UpsertFailureEventInput {
            id,
            expected_row_version: version,
            source_type: "work_order".into(),
            source_id: wo_id,
            equipment_id: f.p101,
            component_id: None,
            detected_at: Some(failed_at.into()),
            failed_at: Some(failed_at.into()),
            restored_at: restored_at.map(str::to_string),
            downtime_duration_hours: 2.0,
            active_repair_hours: 1.0,
            waiting_hours: 0.0,
            is_planned: false,
            failure_class_id: None,
            failure_mode_id: Some(f.mode_id),
            failure_cause_id: None,
            failure_effect_id: None,
            failure_mechanism_id: None,
            cause_not_determined: false,
            production_impact_level: None,
            safety_impact_level: None,
            recorded_by_id: None,
            verification_status: "recorded".into(),
            eligible_flags_json: "{}".into(),
        }
    };
    let (end_event, end_version, end_failed): (i64, i64, String) = {
        let r =
            f.db.query_one(Statement::from_string(
                DbBackend::Sqlite,
                "SELECT id, row_version, failed_at FROM failure_events WHERE entity_sync_id = 'st-fe-g5end'"
                    .to_string(),
            ))
            .await
            .expect("query")
            .expect("row");
        (
            r.try_get("", "id").expect("id"),
            r.try_get("", "row_version").expect("row_version"),
            r.try_get("", "failed_at").expect("failed_at"),
        )
    };
    crate::reliability::queries::upsert_failure_event(
        &f.db,
        form(Some(end_event), Some(end_version), end, &end_failed, None),
    )
    .await
    .expect("clear the time");
    assert_eq!(
        row("g5end").await,
        (some("2026-04-03T09:00:00Z"), some("downtime_segment")),
        "cleared: derived again"
    );
    let fresh = wo("OT-G5-FORM", "2026-07-01T08:00:00Z").await;
    exec(
        &f.db,
        &format!(
            "UPDATE work_orders SET actual_end = '2026-07-01T16:00:00Z', closed_at = '2026-07-02T08:00:00Z' \
             WHERE id = {fresh}"
        ),
    )
    .await;
    exec(
        &f.db,
        &format!(
            "INSERT INTO work_order_downtime_segments (work_order_id, started_at, ended_at, downtime_type) \
             VALUES ({fresh}, '2026-07-01T09:00:00Z', '2026-07-01T14:00:00Z', 'full')"
        ),
    )
    .await;
    let created =
        crate::reliability::queries::upsert_failure_event(&f.db, form(None, None, fresh, "2026-07-01T09:00:00Z", None))
            .await
            .expect("record created against the work order");
    let created_source: Option<String> =
        f.db.query_one(Statement::from_string(
            DbBackend::Sqlite,
            format!(
                "SELECT restored_at_source FROM failure_events WHERE id = {}",
                created.id
            ),
        ))
        .await
        .expect("query")
        .expect("row")
        .try_get("", "restored_at_source")
        .expect("source");
    assert_eq!(
        (created.restored_at.as_deref(), created_source.as_deref()),
        (Some("2026-07-01T14:00:00Z"), Some("downtime_segment")),
        "created: derived at once"
    );
}

/// RAMS G4 (IEC 60050-192): the repair time of a work-order failure leaves out only its logistic
/// and administrative delay inside the restore window — `prerequisite` holds clipped to failure →
/// return to service; a `pause` stays in the repair time.
#[tokio::test]
async fn fleet_repair_time_leaves_out_prerequisite_holds_inside_the_window() {
    use crate::reliability::study::fleet_kpis::{fleet_kpis, FleetScope};
    let f = setup().await;
    let wo = wo_from_di(&f, "OT-G4-MRT", f.p101, "2026-03-01T08:00:00Z").await;
    failure(
        &f.db,
        "g4mrt",
        f.p101,
        "2026-03-01T10:00:00Z",
        Some("2026-03-01T20:00:00Z"),
        Some(f.mode_id),
        Some(wo),
        10.0,
    )
    .await;
    exec(
        &f.db,
        &format!(
            "INSERT INTO work_order_delay_segments (work_order_id, started_at, ended_at, delay_reason_id, hold_kind) VALUES \
             ({wo}, '2026-03-01T08:00:00Z', '2026-03-01T12:00:00Z', {r}, 'prerequisite'), \
             ({wo}, '2026-03-01T13:00:00Z', '2026-03-01T14:00:00Z', {r}, 'prerequisite'), \
             ({wo}, '2026-03-01T15:00:00Z', '2026-03-01T17:00:00Z', {r}, 'pause'), \
             ({wo}, '2026-03-01T19:00:00Z', NULL, {r}, 'prerequisite')",
            r = f.mode_id
        ),
    )
    .await;
    let scope = FleetScope::new("2026-01-01T00:00:00Z", "2026-12-31T00:00:00Z", Some(f.class_id), None).expect("scope");
    let k = fleet_kpis(&f.db, &scope).await.expect("kpis");
    // Hours come from SQLite `julianday` (a day count near 2.46e6 in an f64: one step is about
    // 1e-8 h), so compare to 1e-6 h like the other fleet figures.
    close(k.mttr_hours.expect("mttr"), 10.0, 1e-6);
    // 10 h − (2 h clipped from the first hold + 1 h + 1 h of the open hold up to the restore).
    close(k.mean_repair_time_hours.expect("mrt"), 6.0, 1e-6);
}

/// CMMS Advisor ruling 2026-11-05: MTBF eligibility is evaluated live; every unplanned failure
/// with an equipment and a readable date counts, whatever its coding; a missing date is excluded
/// and counted.
#[tokio::test]
async fn fleet_kpis_mtbf_counts_every_unplanned_failure() {
    use crate::reliability::study::fleet_kpis::{fleet_kpis, FleetScope};
    let f = setup().await;
    let m = Some(f.mode_id);
    let mech = mechanism_id(&f).await;
    // Cause "not determined", fully coded: counts, complete.
    failure(&f.db, "nd", f.p101, "2025-03-01T00:00:00Z", None, m, None, 2.0).await;
    code_completely(&f, "nd", mech).await;
    // No mode at all: counts, but is not complete.
    failure(&f.db, "nomode", f.p101, "2025-04-01T00:00:00Z", None, None, None, 2.0).await;
    // Coded after close: written without a mode (frozen flag false), mode added later: counts.
    failure(&f.db, "late", f.p102, "2025-05-01T00:00:00Z", None, None, None, 2.0).await;
    exec(
        &f.db,
        &format!(
            "UPDATE failure_events SET failure_mode_id = {} WHERE entity_sync_id = 'st-fe-late'",
            f.mode_id
        ),
    )
    .await;
    // No readable failure date: belongs to no window, excluded from the MTBF and counted.
    failure(&f.db, "nodate", f.p102, "2025-06-01T00:00:00Z", None, m, None, 2.0).await;
    exec(
        &f.db,
        "UPDATE failure_events SET failed_at = NULL, detected_at = NULL, created_at = 'inconnue' \
         WHERE entity_sync_id = 'st-fe-nodate'",
    )
    .await;

    let scope = FleetScope::new("2025-02-01T00:00:00Z", "2025-12-31T00:00:00Z", Some(f.class_id), None).expect("scope");
    let k = fleet_kpis(&f.db, &scope).await.expect("kpis");
    assert_eq!(k.failure_count, 3);
    assert_eq!((k.eligible_failure_count, k.mtbf_excluded_missing_date), (3, 1));
    close(k.mtbf_hours.expect("mtbf"), 333.0 * 24.0 * 2.0 / 3.0, 1e-6);
    assert_eq!((k.records_complete, k.records_missing_mode), (1, 1));
}

/// Hours of each equipment cover only the part of the window it was in service
/// (commissioning date, decommissioning date); out of service all window: not in the fleet.
#[tokio::test]
async fn fleet_hours_clip_to_commissioning_and_decommissioning() {
    use crate::reliability::study::fleet_kpis::{fleet_kpis, FleetScope};
    let f = setup().await;
    failure(
        &f.db,
        "a",
        f.p101,
        "2025-08-01T00:00:00Z",
        None,
        Some(f.mode_id),
        None,
        2.0,
    )
    .await;
    // P-101 commissioned mid-window (bare date), P-102 decommissioned mid-window.
    exec(
        &f.db,
        &format!(
            "UPDATE equipment SET commissioning_date = '2025-07-01' WHERE id = {}",
            f.p101
        ),
    )
    .await;
    exec(
        &f.db,
        &format!(
            "UPDATE equipment SET decommissioned_at = '2025-04-01T00:00:00Z' WHERE id = {}",
            f.p102
        ),
    )
    .await;
    let scope = FleetScope::new("2025-02-01T00:00:00Z", "2025-12-31T00:00:00Z", Some(f.class_id), None).expect("scope");
    let k = fleet_kpis(&f.db, &scope).await.expect("kpis");
    // P-101: Jul 1 → Dec 31 = 183 days; P-102: Feb 1 → Apr 1 = 59 days.
    assert_eq!(k.equipment_count, 2);
    close(k.exposure_hours, (183.0 + 59.0) * 24.0, 1e-6);
    close(k.mtbf_hours.expect("mtbf"), (183.0 + 59.0) * 24.0, 1e-6);

    // Decommissioned before the window: not part of the fleet, no hours.
    exec(
        &f.db,
        &format!(
            "UPDATE equipment SET decommissioned_at = '2025-01-15T00:00:00Z' WHERE id = {}",
            f.p102
        ),
    )
    .await;
    let k = fleet_kpis(&f.db, &scope).await.expect("kpis");
    assert_eq!(k.equipment_count, 1);
    close(k.exposure_hours, 183.0 * 24.0, 1e-6);
}

/// Sets when an equipment was entered in Maintafox.
async fn entered(f: &Fixture, equipment: i64, at: &str) {
    exec(
        &f.db,
        &format!("UPDATE equipment SET created_at = '{at}' WHERE id = {equipment}"),
    )
    .await;
}

/// 2025 up to December 25, over the pumps of the tests.
fn year_2025(f: &Fixture) -> crate::reliability::study::fleet_kpis::FleetScope {
    crate::reliability::study::fleet_kpis::FleetScope::new(
        "2024-12-25T00:00:00Z",
        "2025-12-25T00:00:00Z",
        Some(f.class_id),
        None,
    )
    .expect("scope")
}

async fn figures(f: &Fixture, equipment: i64) -> crate::reliability::study::domain::AssetReliabilityFigures {
    crate::reliability::study::fleet_view::asset_figures(
        &f.db,
        equipment,
        "2024-12-25T00:00:00Z",
        "2025-12-25T00:00:00Z",
    )
    .await
    .expect("figures")
}

/// An equipment without a commissioning date, entered in the middle of the period: the months
/// before are not failure-free hours. Under 90 days observed it has no MTBF of its own, and its
/// hours and failures still count in the fleet.
#[tokio::test]
async fn hours_start_when_the_equipment_is_first_known() {
    use crate::reliability::study::fleet_kpis::fleet_kpis;
    let f = setup().await;
    let m = Some(f.mode_id);
    entered(&f, f.p101, "2025-11-01T00:00:00+00:00").await;
    for (tag, at, back) in [
        ("a", "2025-11-10T00:00:00Z", "2025-11-10T08:00:00Z"),
        ("b", "2025-11-25T00:00:00Z", "2025-11-25T08:00:00Z"),
        ("c", "2025-12-15T00:00:00Z", "2025-12-15T08:00:00Z"),
    ] {
        failure(&f.db, tag, f.p101, at, Some(back), m, None, 8.0).await;
    }
    let own = figures(&f, f.p101).await;
    let o = own.observed.expect("observed");
    assert_eq!(o.since.as_deref(), Some("2025-11-01T00:00:00+00:00"));
    assert_eq!(o.rates_available_from.as_deref(), Some("2026-01-30T00:00:00+00:00"));
    assert!(o.too_short && o.commissioning_missing);
    assert_eq!((own.failures, o.mtbf_failures), (3, 3));
    close(o.hours, 54.0 * 24.0, 1e-6);
    assert!(own.mtbf_hours.is_none() && own.mttr_hours.is_none());

    // The fleet: P-102 over the 365 days, P-101 over its 54 days with its three failures.
    let k = fleet_kpis(&f.db, &year_2025(&f)).await.expect("kpis");
    assert_eq!((k.equipment_count, k.partly_observed_count), (2, 1));
    assert!(!k.observation_too_short && k.rates_available_from.is_none());
    close(k.exposure_hours, (365.0 + 54.0) * 24.0, 1e-6);
    close(k.mtbf_hours.expect("mtbf"), (365.0 + 54.0) * 24.0 / 3.0, 1e-6);

    // The equipment source of a system model follows the same rule: counted, no time of its own.
    let study = create_study(
        &f.db,
        CreateStudyInput {
            title: None,
            equipment_ids: vec![f.p101],
            period_start: "2024-12-25T00:00:00Z".into(),
            period_end: "2025-12-25T00:00:00Z".into(),
            failure_mode_id: None,
            accept_mixed_classes: false,
            method: None,
        },
        f.admin,
    )
    .await
    .expect("study");
    let (data, _) = crate::reliability::study::system_model::load_source_data(&f.db, &study)
        .await
        .expect("sources");
    let life = data.equipment.get(&f.p101).expect("equipment life");
    assert!(life.observed_too_short);
    assert_eq!((life.failures, life.mtbf_failures), (3, 3));
    close(life.hours, 54.0 * 24.0, 1e-6);
    assert!(life.mtbf_hours.is_none() && life.mttr_hours.is_none() && life.mean_down_time_hours.is_none());

    // Alone in its scope, the fleet says what the equipment says.
    exec(
        &f.db,
        &format!(
            "UPDATE equipment SET deleted_at = '2025-12-20T00:00:00Z' WHERE id = {}",
            f.p102
        ),
    )
    .await;
    let k = fleet_kpis(&f.db, &year_2025(&f)).await.expect("kpis");
    assert!(k.observation_too_short && !k.window_too_short);
    assert_eq!(k.rates_available_from.as_deref(), Some("2026-01-30T00:00:00+00:00"));
    assert_eq!(k.failure_count, 3);
    assert!(k.mtbf_hours.is_none() && k.mttr_hours.is_none() && k.availability_operational.is_none());

    // Entered on August 1: long enough, over its own hours only.
    entered(&f, f.p101, "2025-08-01T00:00:00+00:00").await;
    let own = figures(&f, f.p101).await;
    close(own.mtbf_hours.expect("mtbf"), 146.0 * 24.0 / 3.0, 1e-6);
    close(own.mttr_hours.expect("mttr"), 8.0, 1e-6);
    let mtbf = 146.0 * 24.0 / 3.0;
    close(own.availability_operational.expect("A_o"), mtbf / (mtbf + 8.0), 1e-9);
    assert!(own.availability_inherent.expect("A_i") >= own.availability_operational.expect("A_o"));
}

/// The failure that starts the clock stays in the number of failures and the restore time, not in
/// the MTBF; the order and request it came from are not traces of their own.
#[tokio::test]
async fn the_failure_that_starts_the_clock_is_not_in_the_mtbf() {
    use crate::reliability::study::fleet_kpis::fleet_kpis;
    let f = setup().await;
    let m = Some(f.mode_id);
    entered(&f, f.p101, "2025-11-01T00:00:00+00:00").await;
    // Requested a day before the work: the failure is dated at the work start.
    let wo = wo_from_di(&f, "OT-OPEN", f.p101, "2025-04-30T00:00:00Z").await;
    failure(
        &f.db,
        "open",
        f.p101,
        "2025-05-01T00:00:00Z",
        Some("2025-05-01T06:00:00Z"),
        m,
        Some(wo),
        6.0,
    )
    .await;
    failure(
        &f.db,
        "next",
        f.p101,
        "2025-08-01T00:00:00Z",
        Some("2025-08-01T10:00:00Z"),
        m,
        None,
        10.0,
    )
    .await;
    let own = figures(&f, f.p101).await;
    let o = own.observed.clone().expect("observed");
    assert_eq!(o.since.as_deref(), Some("2025-05-01T00:00:00+00:00"));
    assert_eq!((own.failures, o.mtbf_failures), (2, 1));
    // May 1 to December 25 = 238 days, one failure since the clock started.
    close(own.mtbf_hours.expect("mtbf"), 238.0 * 24.0, 1e-6);
    close(own.mttr_hours.expect("mttr"), 8.0, 1e-6);
    let k = fleet_kpis(&f.db, &year_2025(&f)).await.expect("kpis");
    assert_eq!(
        (k.failure_count, k.eligible_failure_count, k.mtbf_excluded_opening),
        (2, 1, 1)
    );
    close(k.downtime_hours, 16.0, 1e-9);

    // Work done before the failure is an earlier trace: it starts the clock, both failures count.
    pm_wo(&f, "OT-PM", f.p101, "2025-04-01T00:00:00Z").await;
    let own = figures(&f, f.p101).await;
    let o = own.observed.clone().expect("observed");
    assert_eq!(o.since.as_deref(), Some("2025-04-01T00:00:00+00:00"));
    assert_eq!((own.failures, o.mtbf_failures), (2, 2));
}

/// A study of the pumps over [`year_2025`].
async fn study_2025(f: &Fixture, equipment_ids: Vec<i64>) -> i64 {
    create_study(
        &f.db,
        CreateStudyInput {
            title: None,
            equipment_ids,
            period_start: "2024-12-25T00:00:00Z".into(),
            period_end: "2025-12-25T00:00:00Z".into(),
            failure_mode_id: None,
            accept_mixed_classes: false,
            method: None,
        },
        f.admin,
    )
    .await
    .expect("study")
    .id
}

/// The "MTBF before" of a new decision follows the observed period: no hours before the first
/// trace, the failure that starts the clock not counted, no value under 90 days. A decision already
/// stored keeps its own.
#[tokio::test]
async fn the_mtbf_before_a_new_decision_follows_the_observed_period() {
    let f = setup().await;
    let m = Some(f.mode_id);
    entered(&f, f.p101, "2025-11-01T00:00:00+00:00").await;
    failure(&f.db, "open", f.p101, "2025-05-01T00:00:00Z", None, m, None, 6.0).await;
    failure(&f.db, "next", f.p101, "2025-08-01T00:00:00Z", None, m, None, 6.0).await;
    let study = study_2025(&f, vec![f.p101]).await;
    let stored = |id: i64| {
        let db = f.db.clone();
        async move {
            let r = db
                .query_one(Statement::from_string(
                    DbBackend::Sqlite,
                    format!(
                        "SELECT baseline_failures AS n, baseline_exposure_hours AS h, baseline_mtbf_hours AS m \
                         FROM reliability_study_decisions WHERE id = {id}"
                    ),
                ))
                .await
                .expect("query")
                .expect("decision");
            (
                r.try_get::<i64>("", "n").expect("n"),
                r.try_get::<f64>("", "h").expect("h"),
                r.try_get::<Option<f64>>("", "m").expect("m"),
            )
        }
    };

    // May 1 (the failure that starts the clock) to December 25: 238 days, one failure.
    let first = wo_decision(&f, study, None).await;
    let (n, h, mtbf) = stored(first.id).await;
    assert_eq!(n, 1);
    close(h, 238.0 * 24.0, 1e-6);
    close(mtbf.expect("mtbf"), 238.0 * 24.0, 1e-6);
    close(first.effect.mtbf_before.expect("before"), 238.0 * 24.0, 1e-6);

    // Without its earlier traces the pump is followed from November 1: 54 days, no MTBF.
    exec(&f.db, "DELETE FROM failure_events").await;
    failure(&f.db, "late", f.p101, "2025-11-20T00:00:00Z", None, m, None, 6.0).await;
    let second = wo_decision(&f, study, None).await;
    let (n, h, mtbf) = stored(second.id).await;
    assert_eq!((n, mtbf), (1, None));
    close(h, 54.0 * 24.0, 1e-6);
    assert!(second.effect.mtbf_before.is_none());
    close(stored(first.id).await.2.expect("kept"), 238.0 * 24.0, 1e-6);

    // With a pump followed all year, both count: 365 + 54 days, one failure.
    let both = study_2025(&f, vec![f.p101, f.p102]).await;
    let (n, h, mtbf) = stored(wo_decision(&f, both, None).await.id).await;
    assert_eq!(n, 1);
    close(h, 419.0 * 24.0, 1e-6);
    close(mtbf.expect("mtbf"), 419.0 * 24.0, 1e-6);
}

/// The pooled repair time of a study needs one equipment observed for 90 days; then every repair
/// counts.
#[tokio::test]
async fn the_repair_time_of_a_study_needs_an_equipment_observed_long_enough() {
    let f = setup().await;
    let m = Some(f.mode_id);
    entered(&f, f.p101, "2025-11-01T00:00:00+00:00").await;
    // Active repair time = half the downtime in these records.
    failure(&f.db, "a", f.p101, "2025-11-20T00:00:00Z", None, m, None, 8.0).await;
    let pooled = |id: i64| {
        let db = f.db.clone();
        async move {
            let study = crate::reliability::study::store::get_study(&db, id)
                .await
                .expect("study");
            crate::reliability::study::system_model::load_source_data(&db, &study)
                .await
                .expect("sources")
                .0
                .study_mttr_hours
        }
    };
    let alone = study_2025(&f, vec![f.p101]).await;
    assert_eq!(pooled(alone).await, None);
    let both = study_2025(&f, vec![f.p101, f.p102]).await;
    close(pooled(both).await.expect("pooled"), 4.0, 1e-9);
}

/// Dates that cannot be a trace do not move the start: an event in the future, or before the
/// commissioning date. The date used is when the event happened, not when it was typed in.
#[tokio::test]
async fn impossible_dates_do_not_move_the_start() {
    let f = setup().await;
    let m = Some(f.mode_id);
    entered(&f, f.p101, "2025-07-01T00:00:00+00:00").await;
    pm_wo(&f, "OT-FUTURE", f.p101, "2999-01-01T00:00:00Z").await;
    let since = |x: crate::reliability::study::domain::AssetReliabilityFigures| x.observed.expect("observed").since;
    assert_eq!(
        since(figures(&f, f.p101).await).as_deref(),
        Some("2025-07-01T00:00:00+00:00")
    );
    // Typed in December, happened on June 1.
    failure(&f.db, "typed", f.p101, "2025-06-01T00:00:00Z", None, m, None, 1.0).await;
    exec(
        &f.db,
        "UPDATE failure_events SET created_at = '2025-12-01T00:00:00Z' WHERE entity_sync_id = 'st-fe-typed'",
    )
    .await;
    assert_eq!(
        since(figures(&f, f.p101).await).as_deref(),
        Some("2025-06-01T00:00:00+00:00")
    );
    // Commissioned after that failure: the failure is outside the service period, the entry of
    // the equipment starts the hours.
    exec(
        &f.db,
        &format!(
            "UPDATE equipment SET commissioning_date = '2025-06-15' WHERE id = {}",
            f.p101
        ),
    )
    .await;
    let own = figures(&f, f.p101).await;
    assert_eq!(own.failures, 0);
    let o = own.observed.expect("observed");
    assert_eq!(o.since.as_deref(), Some("2025-07-01T00:00:00+00:00"));
    assert!(!o.commissioning_missing);
}

/// Failures count only inside their equipment's service period (the window of its hours); the
/// others are out of every figure and counted in `mtbf_excluded_outside_service`.
#[tokio::test]
async fn fleet_failures_limited_to_the_service_period() {
    use crate::reliability::study::fleet_kpis::{coding_counts, fleet_kpis, FleetScope};
    let f = setup().await;
    let m = Some(f.mode_id);
    // P-101 commissioned Jul 1 (bare date): two failures before (b2 one hour before), two from it
    // on (a1 at the commissioning instant).
    for (tag, at) in [
        ("b1", "2025-03-01T00:00:00Z"),
        ("b2", "2025-06-30T23:00:00Z"),
        ("a1", "2025-07-01T00:00:00Z"),
        ("a2", "2025-09-01T00:00:00Z"),
    ] {
        failure(&f.db, tag, f.p101, at, Some(at), m, None, 2.0).await;
    }
    // P-102 decommissioned before the window, with failures inside the window.
    failure(&f.db, "d1", f.p102, "2025-04-01T00:00:00Z", None, m, None, 2.0).await;
    failure(&f.db, "d2", f.p102, "2025-05-01T00:00:00Z", None, m, None, 2.0).await;
    exec(
        &f.db,
        &format!(
            "UPDATE equipment SET commissioning_date = '2025-07-01' WHERE id = {}",
            f.p101
        ),
    )
    .await;
    exec(
        &f.db,
        &format!(
            "UPDATE equipment SET decommissioned_at = '2025-01-15T00:00:00Z' WHERE id = {}",
            f.p102
        ),
    )
    .await;
    let scope = FleetScope::new("2025-02-01T00:00:00Z", "2025-12-31T00:00:00Z", Some(f.class_id), None).expect("scope");
    let k = fleet_kpis(&f.db, &scope).await.expect("kpis");
    assert_eq!(k.equipment_count, 1);
    assert_eq!((k.failure_count, k.eligible_failure_count), (2, 2));
    assert_eq!(k.mtbf_excluded_outside_service, 4);
    // P-101: Jul 1 → Dec 31 = 183 days over its two failures.
    close(k.mtbf_hours.expect("mtbf"), 183.0 * 24.0 / 2.0, 1e-6);
    close(k.downtime_hours, 4.0, 1e-9);
    // The quality page reads the same scope.
    assert_eq!(coding_counts(&f.db, &scope).await.expect("coding").records, 2);

    // Per equipment: P-102 is not ranked at all (no zero-hours MTBF).
    let rows = fleet_view(
        &f.db,
        FleetViewFilter {
            period_start: "2025-02-01T00:00:00Z".into(),
            period_end: "2025-12-31T00:00:00Z".into(),
            equipment_class_id: Some(f.class_id),
            ..FleetViewFilter::default()
        },
    )
    .await
    .expect("fleet")
    .rows;
    assert_eq!(rows.len(), 1);
    assert_eq!((rows[0].equipment_id, rows[0].failures), (f.p101, 2));
    close(rows[0].mtbf_hours.expect("mtbf"), 183.0 * 24.0 / 2.0, 1e-6);
}

/// A meter that does not cover the equipment's window gives calendar hours, counted on the
/// calendar basis; a meter covering it gives its operating hours.
#[test]
fn asset_hours_fall_back_to_calendar_when_the_meter_does_not_cover_the_window() {
    use chrono::TimeZone;

    use crate::reliability::study::clock::{StudyClock, SOURCE_CALENDAR, SOURCE_METER};
    use crate::reliability::study::fleet_kpis::asset_hours;
    let day = |d: u32| chrono::Utc.with_ymd_and_hms(2025, 1, d, 0, 0, 0).unwrap();
    // 12 h of running per day, readings on Jan 1 and Jan 11.
    let clock = StudyClock::Meter(vec![(day(1), 0.0), (day(11), 120.0)]);
    let covered = asset_hours(&clock, day(1), day(11));
    assert_eq!(covered.source, SOURCE_METER);
    close(covered.hours, 120.0, 1e-9);
    // Window Jan 1 → Jan 21: the meter covers half of it -> calendar hours of the whole window.
    let uncovered = asset_hours(&clock, day(1), day(21));
    assert_eq!(uncovered.source, SOURCE_CALENDAR);
    close(uncovered.hours, 20.0 * 24.0, 1e-9);
}

// ── Part B: FMECA, RCM, system model, competing modes ───────────────────────────────────────

fn update_basis(id: i64, row_version: i64, competing: Option<&str>) -> UpdateStudyInput {
    UpdateStudyInput {
        id,
        expected_row_version: row_version,
        title: None,
        period_start: None,
        period_end: None,
        failure_mode_id: None,
        clear_failure_mode: false,
        time_basis: None,
        competing_modes: competing.map(str::to_string),
        pm_plan_id: None,
        clear_pm_plan: false,
        equipment_ids: None,
        accept_mixed_classes: false,
        status: None,
    }
}

async fn elp_id(f: &Fixture) -> i64 {
    scalar(&f.db, "SELECT id FROM reference_values WHERE code = 'ST_ELP'").await
}

#[tokio::test]
async fn competing_modes_become_suspensions_of_the_studied_mode() {
    let f = setup().await;
    let study_id = scenario(&f).await;
    let elp = elp_id(&f).await;
    failure(&f.db, "elp", f.p101, "2025-04-01T20:00:00Z", None, Some(elp), None, 3.0).await;
    let d = build_dataset(&f.db, study_id).await.expect("dataset").dataset;
    assert!(
        d.records.iter().all(|r| r.kind != "competing_mode"),
        "ignored by default"
    );
    let study = crate::reliability::study::store::get_study(&f.db, study_id)
        .await
        .expect("study");
    update_study(&f.db, update_basis(study_id, study.row_version, Some("suspend")))
        .await
        .expect("suspend");
    let d = build_dataset(&f.db, study_id).await.expect("dataset").dataset;
    let c = d
        .records
        .iter()
        .find(|r| r.kind == "competing_mode")
        .expect("competing record");
    assert!(c.included);
    close(c.age_hours.expect("age"), 31.0 * 24.0, 1e-9);
    // F2 now counts from the repair of the other mode (2025-04-01 20:00).
    let f2 = rec(&d, "failure:", "2025-07-01");
    close(f2.age_hours.expect("age"), 91.0 * 24.0, 1e-9);
    assert_eq!(d.suspensions_used, 3);
    // The analyst can still exclude it, with a reason.
    append_record_event(
        &f.db,
        &SetStudyRecordInput {
            study_id,
            record_key: c.key.clone(),
            action: "exclude".into(),
            reason: Some("Pas une remise à neuf du roulement".into()),
        },
        f.admin,
    )
    .await
    .expect("exclude");
    let d = build_dataset(&f.db, study_id).await.expect("dataset").dataset;
    close(
        rec(&d, "failure:", "2025-07-01").age_hours.expect("age"),
        122.0 * 24.0,
        1e-9,
    );
}

#[tokio::test]
async fn fmeca_worksheet_proposes_modes_saves_rows_and_feeds_rcm_and_decisions() {
    let f = setup().await;
    let study_id = scenario(&f).await;
    let elp = elp_id(&f).await;
    failure(&f.db, "elp", f.p101, "2025-04-01T20:00:00Z", None, Some(elp), None, 3.0).await;
    let admin = f.admin as i32;
    let ws = crate::reliability::study::fmeca::get_worksheet(&f.db, study_id)
        .await
        .expect("worksheet");
    assert!(
        ws.analysis_id.is_none() && ws.rows.is_empty(),
        "nothing is written on opening"
    );
    let brd = ws
        .proposals
        .iter()
        .find(|p| p.failure_mode_id == f.mode_id)
        .expect("BRD proposed")
        .clone();
    assert_eq!(brd.failures_in_period, 4);
    // 4 failures over 2 equipment × 333 days: history basis (3 failures used: no Weibull fit).
    let eq_years = 2.0 * 333.0 * 24.0 / 8766.0;
    close(brd.occurrence.equipment_years, eq_years, 1e-9);
    close(brd.occurrence.events_per_year, 4.0 / eq_years, 1e-9);
    assert_eq!(brd.occurrence.source, "history");
    assert_eq!(brd.occurrence.score, ws.scales.occurrence_score(4.0 / eq_years));
    assert!(ws
        .proposals
        .iter()
        .any(|p| p.failure_mode_id == elp && p.failures_in_period == 1));

    let ws = crate::reliability::study::fmeca::save_item(
        &f.db,
        crate::reliability::study::fmeca::SaveFmecaItemInput {
            study_id,
            item_id: None,
            expected_row_version: None,
            failure_mode_id: f.mode_id,
            component_label: Some("Roulement côté accouplement".into()),
            functional_failure: None,
            failure_effect: Some("Grippage pompe, arrêt de ligne".into()),
            failure_mechanism_id: None,
            failure_cause_id: None,
            severity: 8,
            occurrence: brd.occurrence.score,
            detectability: 5,
            current_control: None,
            recommended_action: None,
            occurrence_source: "history".into(),
            occurrence_events_per_year: Some(brd.occurrence.events_per_year),
            source_ram_ishikawa_diagram_id: None,
            source_ishikawa_flow_node_id: None,
        },
        admin,
    )
    .await
    .expect("save item");
    assert!(ws.analysis_id.is_some());
    let row = ws.rows[0].clone();
    assert_eq!(row.rpn, 8 * brd.occurrence.score * 5);
    assert_eq!(row.mode_label.as_deref(), Some("Rupture roulement"));
    assert_eq!(
        row.functional_failure, "Rupture roulement",
        "defaults to the mode label"
    );
    assert!(ws.proposals.iter().all(|p| p.failure_mode_id != f.mode_id));
    let cell = ws
        .matrix
        .iter()
        .find(|c| c.severity_class == row.severity_class && c.occurrence_class == row.occurrence_class)
        .expect("cell");
    assert_eq!(cell.count, 1);
    assert_eq!(cell.zone, row.zone);

    // RCM: pre-filled from the row (G 8 operational, D 5 evident, no fit) + a P-F interval.
    let rcm = crate::reliability::study::rcm::get_worksheet(&f.db, study_id)
        .await
        .expect("rcm");
    let r = &rcm.rows[0];
    assert!(r.saved.is_none() && r.prefilled.failure_evident && r.prefilled.operational_impact);
    assert!(
        !r.prefilled.scheduled_restoration_feasible,
        "no fit: not pre-answered yes"
    );
    // L2-15 (b): the RCM row is written with the logic in one transaction. With this row critical
    // and the logic recommending run to failure, a save refused by the logic (redesign without a
    // justification) and a save of run to failure both leave no RCM row behind.
    let rcm_rows = |item: i64| {
        let db = &f.db;
        async move {
            scalar(
                db,
                &format!("SELECT COUNT(*) FROM rcm_decisions WHERE fmeca_item_id = {item}"),
            )
            .await
        }
    };
    assert_eq!(
        crate::reliability::rcm_loop::recommend_tactic(&r.prefilled).recommended_tactic,
        "run_to_failure"
    );
    exec(
        &f.db,
        &format!(
            "UPDATE app_settings SET setting_value_json = '{}' WHERE setting_key = 'ram.fmeca_rpn_critical_threshold'",
            row.rpn
        ),
    )
    .await;
    for (tactic, code) in [
        ("redesign", "GATE_REL_TACTIC_JUSTIFICATION_REQUIRED"),
        ("run_to_failure", "GATE_REL_RCM_RUN_TO_FAILURE_CRITICAL"),
    ] {
        assert_eq!(
            refusal_code(
                crate::reliability::study::rcm::save_decision(
                    &f.db,
                    crate::reliability::study::rcm::SaveRcmInput {
                        study_id,
                        fmeca_item_id: row.item_id,
                        answers: r.prefilled.clone(),
                        selected_tactic: Some(tactic.into()),
                        justification: None,
                        pf_interval_hours: None,
                    },
                    admin,
                )
                .await
            ),
            code
        );
        assert_eq!(rcm_rows(row.item_id).await, 0, "{tactic}: nothing stored");
    }
    let mut answers = r.prefilled.clone();
    answers.on_condition_feasible = true;
    let rcm = crate::reliability::study::rcm::save_decision(
        &f.db,
        crate::reliability::study::rcm::SaveRcmInput {
            study_id,
            fmeca_item_id: row.item_id,
            answers,
            selected_tactic: None,
            justification: None,
            pf_interval_hours: Some(400.0),
        },
        admin,
    )
    .await
    .expect("rcm decision");
    let r = &rcm.rows[0];
    let saved = r.saved.as_ref().expect("saved");
    assert_eq!(saved.selected_tactic, "condition_based");
    assert_eq!(r.inspection_interval_hours, Some(200.0));
    assert!(rcm.rcm_study_id.is_some());

    // L2-15: with the plant's critical RPN at this row's RPN, running to failure is refused.
    exec(
        &f.db,
        &format!(
            "UPDATE app_settings SET setting_value_json = '{}' WHERE setting_key = 'ram.fmeca_rpn_critical_threshold'",
            row.rpn
        ),
    )
    .await;
    let critical = crate::reliability::study::rcm::get_worksheet(&f.db, study_id)
        .await
        .expect("rcm");
    assert_eq!(critical.rpn_threshold, row.rpn);
    assert_eq!(
        refusal_code(
            crate::reliability::study::rcm::save_decision(
                &f.db,
                crate::reliability::study::rcm::SaveRcmInput {
                    study_id,
                    fmeca_item_id: row.item_id,
                    answers: critical.rows[0].answers.clone(),
                    selected_tactic: Some("run_to_failure".into()),
                    justification: Some("Pièce de rechange en stock".into()),
                    pf_interval_hours: Some(400.0),
                },
                admin,
            )
            .await
        ),
        "GATE_REL_RCM_RUN_TO_FAILURE_CRITICAL"
    );
    // L2-15 (a): the same rule in the shared RCM logic and in the RCM row edit (advanced RAMS
    // commands), for a decision that answers this critical row.
    assert_eq!(
        refusal_code(
            crate::reliability::rcm_loop::apply_rcm_decision_logic(
                &f.db,
                crate::reliability::rcm_loop::ApplyRcmLogicInput {
                    decision_id: saved.decision_id,
                    expected_row_version: saved.row_version,
                    answers: critical.rows[0].answers.clone(),
                    selected_tactic: Some("run_to_failure".into()),
                    justification: Some("Pièce de rechange en stock".into()),
                },
            )
            .await
        ),
        "GATE_REL_RCM_RUN_TO_FAILURE_CRITICAL"
    );
    assert_eq!(
        refusal_code(
            crate::reliability::advanced_rams::queries::upsert_rcm_decision(
                &f.db,
                crate::reliability::advanced_rams::domain::UpsertRcmDecisionInput {
                    id: Some(saved.decision_id),
                    study_id: rcm.rcm_study_id.expect("rcm study"),
                    expected_row_version: Some(saved.row_version),
                    function_description: None,
                    functional_failure: None,
                    failure_mode_id: None,
                    consequence_category: None,
                    selected_tactic: "run_to_failure".into(),
                    justification: Some("Pièce de rechange en stock".into()),
                    review_due_at: None,
                    linked_pm_plan_id: None,
                },
            )
            .await
        ),
        "GATE_REL_RCM_RUN_TO_FAILURE_CRITICAL"
    );
    let still = crate::reliability::rcm_loop::get_rcm_decision_logic(&f.db, saved.decision_id)
        .await
        .expect("logic");
    assert_eq!(still.selected_tactic, "condition_based");

    // Step 6 decision linked to the FMECA row and the RCM decision.
    let d = create_decision(
        &f.db,
        CreateDecisionInput {
            study_id,
            title: "Ronde vibratoire toutes les 200 h".into(),
            action_kind: "one_off_wo".into(),
            equipment_id: Some(f.p101),
            pm_plan_id: None,
            proposed_interval_hours: None,
            wo_type_code: Some("corrective".into()),
            approver_id: None,
            fmeca_item_id: Some(row.item_id),
            rcm_decision_id: Some(saved.decision_id),
            justification: Some("Taux de défaillance relevé par l'étude".into()),
            planned_cost: None,
            failure_cost: None,
        },
        f.admin,
    )
    .await
    .expect("decision");
    assert_eq!(d.evidence.rpn, Some(row.rpn));
    assert_eq!(d.evidence.rcm_tactic.as_deref(), Some("condition_based"));
    assert_eq!(d.fmeca_item_id, Some(row.item_id));
    let ws = crate::reliability::study::fmeca::get_worksheet(&f.db, study_id)
        .await
        .expect("worksheet");
    assert_eq!(ws.rows[0].rcm_tactic.as_deref(), Some("condition_based"));
    assert_eq!(ws.rows[0].decision_status.as_deref(), Some("proposed"));
    let refused = crate::reliability::study::fmeca::delete_item(&f.db, study_id, row.item_id).await;
    assert!(matches!(refused, Err(AppError::ValidationFailed(m)) if m[0] == "FMECA_ITEM_HAS_DECISIONS"));

    // A row whose ratings nobody chose (former root-cause placeholder, migration 221): listed and
    // flagged, but out of the matrix, the RPN ranking, RCM and decisions until a person saves it.
    let analysis = ws.analysis_id.expect("analysis");
    exec(
        &f.db,
        &format!(
            "INSERT INTO fmeca_items (entity_sync_id, analysis_id, functional_failure, failure_mode_id, failure_effect,              severity, occurrence, detectability, rpn, recommended_action, current_control, row_version, updated_at,              review_required) VALUES ('fm-placeholder', {analysis}, 'Desserrage', {mode}, 'Desserrage', 5, 5, 5, 125,              'Address RCA cause: Desserrage', '', 1, datetime('now'), 1)",
            mode = f.mode_id
        ),
    )
    .await;
    let placeholder = scalar(
        &f.db,
        "SELECT id FROM fmeca_items WHERE entity_sync_id = 'fm-placeholder'",
    )
    .await;
    let ws = crate::reliability::study::fmeca::get_worksheet(&f.db, study_id)
        .await
        .expect("worksheet");
    assert_eq!(ws.rows_to_review, 1);
    assert_eq!(ws.rows.len(), 2, "still listed");
    let last = ws.rows.last().expect("row");
    assert!(
        last.review_required && last.item_id == placeholder,
        "ranked after the rated rows"
    );
    assert_eq!(
        ws.matrix.iter().map(|c| c.count).sum::<i64>(),
        1,
        "not counted in the matrix"
    );
    // The equipment FMECA list shows it flagged, after the ranked rows, never as a critical row.
    let equipment = scalar(
        &f.db,
        &format!("SELECT equipment_id FROM fmeca_analyses WHERE id = {analysis}"),
    )
    .await;
    let listed = crate::reliability::advanced_rams::queries::list_fmeca_items_for_equipment(
        &f.db,
        crate::reliability::advanced_rams::domain::FmecaItemsEquipmentFilter {
            equipment_id: equipment,
            severity: None,
            occurrence: None,
            limit: None,
        },
    )
    .await
    .expect("equipment fmeca");
    let tail = listed.last().expect("listed");
    assert!(tail.item.review_required && tail.item.id == placeholder);
    assert_eq!(tail.inventory_status, "not_applicable");
    // The RCM / criticality loop refuses to work on it.
    let refused = crate::reliability::rcm_loop::fmeca_criticality_evidence(&f.db, placeholder).await;
    assert!(
        matches!(&refused, Err(AppError::ValidationFailed(m)) if m[0] == "FMECA_ITEM_REVIEW_REQUIRED"),
        "{refused:?}"
    );
    let rcm = crate::reliability::study::rcm::get_worksheet(&f.db, study_id)
        .await
        .expect("rcm");
    assert_eq!((rcm.rows.len(), rcm.rows_to_review), (1, 1));
    let refused = create_decision(
        &f.db,
        CreateDecisionInput {
            study_id,
            title: "Sur une ligne non cotée".into(),
            action_kind: "one_off_wo".into(),
            equipment_id: Some(f.p101),
            pm_plan_id: None,
            proposed_interval_hours: None,
            wo_type_code: Some("corrective".into()),
            approver_id: None,
            fmeca_item_id: Some(placeholder),
            rcm_decision_id: None,
            justification: Some("Taux de défaillance relevé par l'étude".into()),
            planned_cost: None,
            failure_cost: None,
        },
        f.admin,
    )
    .await;
    assert!(
        matches!(&refused, Err(AppError::ValidationFailed(m)) if m[0] == "FMECA_ITEM_REVIEW_REQUIRED"),
        "{refused:?}"
    );
    // The analyst rates it and saves: it counts again.
    let ws = crate::reliability::study::fmeca::save_item(
        &f.db,
        crate::reliability::study::fmeca::SaveFmecaItemInput {
            study_id,
            item_id: Some(placeholder),
            expected_row_version: Some(1),
            failure_mode_id: f.mode_id,
            component_label: None,
            functional_failure: None,
            failure_effect: Some("Desserrage du palier".into()),
            failure_mechanism_id: None,
            failure_cause_id: None,
            severity: 6,
            occurrence: 3,
            detectability: 4,
            current_control: None,
            recommended_action: None,
            occurrence_source: "analyst".into(),
            occurrence_events_per_year: None,
            source_ram_ishikawa_diagram_id: None,
            source_ishikawa_flow_node_id: None,
        },
        admin,
    )
    .await
    .expect("review saved");
    assert_eq!(ws.rows_to_review, 0);
    assert!(ws.rows.iter().all(|r| !r.review_required));
    assert_eq!(ws.matrix.iter().map(|c| c.count).sum::<i64>(), 2);

    // A placeholder row synced from a device that had not run migration 221 arrives unflagged:
    // the startup pass flags it (exact signature only, once).
    exec(
        &f.db,
        &format!(
            "INSERT INTO ram_ishikawa_diagrams (entity_sync_id, equipment_id, title, flow_json, created_at, \
             updated_at) VALUES ('ish-synced', {equipment}, 'Ishikawa', '{{}}', datetime('now'), datetime('now'))"
        ),
    )
    .await;
    for (key, action) in [
        ("fm-synced", "Address RCA cause: Jeu"),
        ("fm-rated", "Contrôler le jeu"),
    ] {
        exec(
            &f.db,
            &format!(
                "INSERT INTO fmeca_items (entity_sync_id, analysis_id, functional_failure, failure_mode_id, \
                 failure_effect, severity, occurrence, detectability, rpn, recommended_action, current_control, \
                 source_ram_ishikawa_diagram_id, row_version, updated_at) \
                 VALUES ('{key}', {analysis}, 'Jeu', {mode}, 'Jeu', 5, 5, 5, 125, '{action}', '', \
                 (SELECT id FROM ram_ishikawa_diagrams WHERE entity_sync_id = 'ish-synced'), 1, datetime('now'))",
                mode = f.mode_id
            ),
        )
        .await;
    }
    let flagged = crate::reliability::study::fmeca::flag_placeholder_rows(&f.db)
        .await
        .expect("flag");
    assert_eq!(flagged, 1, "the rated row with its own action is left alone");
    assert_eq!(
        crate::reliability::study::fmeca::flag_placeholder_rows(&f.db)
            .await
            .expect("again"),
        0
    );
    assert_eq!(
        scalar(
            &f.db,
            "SELECT review_required FROM fmeca_items WHERE entity_sync_id = 'fm-synced'"
        )
        .await,
        1
    );
}

#[tokio::test]
async fn system_model_uses_equipment_history_and_saves_rbd_and_fault_tree() {
    use crate::reliability::study::system_model::{
        get_system_model, save_system_model, FtNode, FtSpec, LifeSource, RbdNode, RbdSpec, SaveSystemModelInput,
    };
    let f = setup().await;
    let study_id = scenario(&f).await;
    let model = get_system_model(&f.db, study_id).await.expect("model");
    assert!(model.rbd.is_none() && model.fta.is_none());
    let p101 = model
        .equipment
        .iter()
        .find(|e| e.equipment_id == f.p101)
        .expect("P-101")
        .clone();
    // P-101: F1 and F2 in the period, 333 days of calendar time.
    assert_eq!(p101.failures, 2);
    close(p101.mtbf_hours.expect("mtbf"), 333.0 * 24.0 / 2.0, 1e-6);
    let block = |id: &str, eq: i64| RbdNode {
        id: id.into(),
        label: id.into(),
        node_type: "block".into(),
        children: vec![],
        k: None,
        source: Some(LifeSource::EquipmentHistory { equipment_id: eq }),
        group: Some("Pompes".into()),
        mttr_hours: None,
    };
    let rbd = RbdSpec {
        root_id: "root".into(),
        nodes: vec![
            RbdNode {
                id: "root".into(),
                label: "Station".into(),
                node_type: "parallel".into(),
                children: vec!["a".into(), "b".into()],
                k: Some(1),
                source: None,
                group: None,
                mttr_hours: None,
            },
            block("a", f.p101),
            block("b", f.p102),
        ],
    };
    let fta = FtSpec {
        top_id: "top".into(),
        nodes: vec![
            FtNode {
                id: "top".into(),
                label: "Perte de transfert".into(),
                node_type: "and".into(),
                inputs: vec!["x".into(), "y".into()],
                source: None,
                k: None,
            },
            FtNode {
                id: "x".into(),
                label: "P-101 en panne".into(),
                node_type: "basic".into(),
                inputs: vec![],
                source: Some(LifeSource::EquipmentHistory { equipment_id: f.p101 }),
                k: None,
            },
            FtNode {
                id: "y".into(),
                label: "P-102 en panne".into(),
                node_type: "basic".into(),
                inputs: vec![],
                source: Some(LifeSource::Rate { per_hour: 0.0005 }),
                k: None,
            },
        ],
        ccf_groups: vec![],
    };
    let saved = save_system_model(
        &f.db,
        SaveSystemModelInput {
            study_id,
            mission_hours: 1000.0,
            rbd: Some(rbd.clone()),
            fta: Some(fta.clone()),
            workspace: None,
            fta_workspace: None,
            draft: false,
        },
        f.admin,
    )
    .await
    .expect("save");
    assert_eq!(saved.mission_hours, Some(1000.0));
    assert_eq!(saved.rbd.as_ref().map(|m| &m.spec), Some(&rbd));
    assert_eq!(saved.fta.as_ref().map(|m| &m.spec), Some(&fta));
    // The stored graph is evaluated by the existing RBD evaluator with the resolved values.
    let result: String =
        f.db.query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT result_json FROM rbd_models WHERE id = ?",
            [saved.rbd.as_ref().expect("rbd").model_id.into()],
        ))
        .await
        .expect("q")
        .expect("row")
        .try_get_by_index(0)
        .expect("s");
    let v: serde_json::Value = serde_json::from_str(&result).expect("json");
    let ra = (-1000.0 / p101.mtbf_hours.unwrap()).exp();
    let p102 = saved
        .equipment
        .iter()
        .find(|e| e.equipment_id == f.p102)
        .expect("P-102");
    let rb = (-1000.0 / p102.mtbf_hours.unwrap()).exp();
    let expected = 1.0 - (1.0 - ra) * (1.0 - rb);
    let stored = v["evaluation"]["system_reliability"]
        .as_f64()
        .expect("system_reliability");
    close(stored, expected, 1e-9);
    let incomplete = save_system_model(
        &f.db,
        SaveSystemModelInput {
            study_id,
            mission_hours: 1000.0,
            rbd: Some(RbdSpec {
                root_id: "missing".into(),
                nodes: vec![],
            }),
            fta: None,
            workspace: None,
            fta_workspace: None,
            draft: false,
        },
        f.admin,
    )
    .await;
    assert!(matches!(incomplete, Err(AppError::ValidationFailed(m)) if m[0] == "SYSTEM_MODEL_INCOMPLETE"));
    // A draft keeps an incomplete diagram (a block without a value yet) with its workspace layout.
    let draft_spec = RbdSpec {
        root_id: "x".into(),
        nodes: vec![RbdNode {
            id: "x".into(),
            label: "X".into(),
            node_type: "block".into(),
            children: vec![],
            k: None,
            source: None,
            group: None,
            mttr_hours: None,
        }],
    };
    let workspace = serde_json::json!({ "v": 1, "pages": [{ "id": "p1", "name": "Page 1" }] });
    let drafted = save_system_model(
        &f.db,
        SaveSystemModelInput {
            study_id,
            mission_hours: 1000.0,
            rbd: Some(draft_spec.clone()),
            fta: None,
            workspace: Some(workspace.clone()),
            fta_workspace: None,
            draft: true,
        },
        f.admin,
    )
    .await
    .expect("draft");
    let kept = drafted.rbd.expect("rbd");
    assert!(kept.draft);
    assert_eq!(kept.workspace, Some(workspace.clone()));
    assert_eq!(kept.spec, draft_spec);
    // A save that sends no workspace (the classic editor) keeps the stored one.
    let again = save_system_model(
        &f.db,
        SaveSystemModelInput {
            study_id,
            mission_hours: 1000.0,
            rbd: Some(draft_spec.clone()),
            fta: None,
            workspace: None,
            fta_workspace: None,
            draft: true,
        },
        f.admin,
    )
    .await
    .expect("draft again");
    assert_eq!(again.rbd.expect("rbd").workspace, Some(workspace));
}

#[tokio::test]
async fn fault_tree_vote_inhibit_and_common_cause_are_saved_and_evaluated_by_the_stored_graph() {
    use crate::reliability::study::system_model::{
        get_system_model, save_system_model, FtCcfGroup, FtNode, FtSpec, LifeSource, SaveSystemModelInput,
    };
    let f = setup().await;
    let study_id = scenario(&f).await;
    let node = |id: &str, node_type: &str, inputs: &[&str], k: Option<i64>, p: Option<f64>| FtNode {
        id: id.into(),
        label: id.to_uppercase(),
        node_type: node_type.into(),
        inputs: inputs.iter().map(|s| (*s).to_string()).collect(),
        source: p.map(|value| LifeSource::Probability { value }),
        k,
    };
    // (2 out of 3 pumps, β-factor 0.1) OR (loss of supply while the bypass is open).
    let fta = FtSpec {
        top_id: "top".into(),
        nodes: vec![
            node("top", "or", &["vote", "inh"], None, None),
            node("vote", "vote", &["a", "b", "c"], Some(2), None),
            node("inh", "inhibit", &["supply", "bypass"], None, None),
            node("a", "basic", &[], None, Some(0.1)),
            node("b", "basic", &[], None, Some(0.1)),
            node("c", "basic", &[], None, Some(0.1)),
            node("supply", "basic", &[], None, Some(0.02)),
            node("bypass", "basic", &[], None, Some(0.5)),
        ],
        ccf_groups: vec![FtCcfGroup {
            id: "pumps".into(),
            label: "Pompes".into(),
            model: "beta_factor".into(),
            members: vec!["a".into(), "b".into(), "c".into()],
            beta: Some(0.1),
            gamma: None,
            delta: None,
        }],
    };
    let saved = save_system_model(
        &f.db,
        SaveSystemModelInput {
            study_id,
            mission_hours: 1000.0,
            rbd: None,
            fta: Some(fta.clone()),
            workspace: None,
            fta_workspace: None,
            draft: false,
        },
        f.admin,
    )
    .await
    .expect("save");
    assert_eq!(saved.fta.as_ref().map(|m| &m.spec), Some(&fta));
    let reloaded = get_system_model(&f.db, study_id).await.expect("reload");
    assert_eq!(reloaded.fta.map(|m| m.spec), Some(fta.clone()));
    // The stored graph (fta_models format) is evaluated by the model evaluator to the same value.
    let result: String =
        f.db.query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT result_json FROM fta_models WHERE id = ?",
            [saved.fta.as_ref().expect("fta").model_id.into()],
        ))
        .await
        .expect("q")
        .expect("row")
        .try_get_by_index(0)
        .expect("s");
    let v: serde_json::Value = serde_json::from_str(&result).expect("json");
    let q: f64 = 0.09;
    let pumps = 0.01 + 0.99 * (3.0 * q * q - 2.0 * q * q * q);
    let expected = 1.0 - (1.0 - pumps) * (1.0 - 0.02 * 0.5);
    let stored = v["evaluation"]["top_probability"].as_f64().expect("top_probability");
    close(stored, expected, 1e-9);
    assert_eq!(v["evaluation"]["ccf_events"].as_array().map(Vec::len), Some(1));
    // The layout of the workspace is stored beside the fault tree; a save that sends none keeps it,
    // and the stored graph still evaluates to the same value.
    let layout = serde_json::json!({ "version": 1, "positions": { "top": { "x": 0, "y": 0 } } });
    let with_layout = save_system_model(
        &f.db,
        SaveSystemModelInput {
            study_id,
            mission_hours: 1000.0,
            rbd: None,
            fta: Some(fta.clone()),
            workspace: None,
            fta_workspace: Some(layout.clone()),
            draft: false,
        },
        f.admin,
    )
    .await
    .expect("save with layout");
    assert_eq!(
        with_layout.fta.as_ref().and_then(|m| m.workspace.clone()),
        Some(layout.clone())
    );
    let kept = save_system_model(
        &f.db,
        SaveSystemModelInput {
            study_id,
            mission_hours: 1000.0,
            rbd: None,
            fta: Some(fta.clone()),
            workspace: None,
            fta_workspace: None,
            draft: false,
        },
        f.admin,
    )
    .await
    .expect("save without layout");
    assert_eq!(kept.fta.as_ref().and_then(|m| m.workspace.clone()), Some(layout));
    assert_eq!(kept.fta.as_ref().map(|m| &m.spec), Some(&fta));
    let again: String =
        f.db.query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT result_json FROM fta_models WHERE id = ?",
            [kept.fta.as_ref().expect("fta").model_id.into()],
        ))
        .await
        .expect("q")
        .expect("row")
        .try_get_by_index(0)
        .expect("s");
    let v2: serde_json::Value = serde_json::from_str(&again).expect("json");
    close(v2["evaluation"]["top_probability"].as_f64().expect("p"), expected, 1e-9);
}

/// Applies a received row as the sync worker does (real layout, hooks, codec).
async fn apply_wire(
    f: &Fixture,
    entity_type: &str,
    sync_id: &str,
    operation: &str,
    payload: &serde_json::Map<String, serde_json::Value>,
) -> crate::sync::materialize::ApplyOutcome {
    let layout = crate::sync::row_layout::layout(&f.db, entity_type)
        .await
        .expect("layout");
    crate::sync::row_codec::apply_row(
        &f.db,
        &layout,
        sync_id,
        operation,
        &serde_json::to_string(payload).expect("json"),
    )
    .await
    .expect("apply")
}

/// The row as this device would send it.
async fn wire_of(f: &Fixture, entity_type: &str, sync_id: &str) -> serde_json::Map<String, serde_json::Value> {
    let layout = crate::sync::row_layout::layout(&f.db, entity_type)
        .await
        .expect("layout");
    crate::sync::row_codec::load_row_payload(
        &f.db,
        &layout,
        &crate::sync::row_codec::RowLocator::Identity(sync_id.to_string()),
    )
    .await
    .expect("payload")
    .expect("row")
    .payload
}

fn conflict_code(outcome: &crate::sync::materialize::ApplyOutcome) -> Option<&str> {
    match outcome {
        crate::sync::materialize::ApplyOutcome::Conflict { code, .. } => Some(code.as_str()),
        _ => None,
    }
}

/// The audit event of an approval as the approver's PC sends it with the decision
/// (`decisions::APPROVED_EVENT`, by `actor_sync`, the seal in its details; none from an app version
/// older than the seal). A decision new here waits for it (`decision_sync::inbound_approval_check`).
/// `tag` keeps several events for one decision apart.
async fn approval_event(f: &Fixture, decision_sync: &str, actor_sync: &str, seal: Option<&str>, tag: &str) {
    let details = match seal {
        Some(seal) => serde_json::json!({ "approval_seal": seal }),
        None => serde_json::json!({}),
    };
    exec(
        &f.db,
        &format!(
            "INSERT INTO audit_events (entity_sync_id, action_code, target_type, target_id, actor_id, auth_context,              result, retention_class, happened_at, details_json, chain_origin, chain_seq) VALUES              ('ae-{decision_sync}-{tag}', '{}', 'reliability_study_decisions', '{decision_sync}',              (SELECT id FROM user_accounts WHERE entity_sync_id = '{actor_sync}'), 'session', 'success', 'standard',              strftime('%Y-%m-%dT%H:%M:%SZ','now'), '{details}', 'test-copy-{decision_sync}-{tag}', 1)",
            crate::reliability::study::decisions::APPROVED_EVENT
        ),
    )
    .await;
}

/// The approval event of a received decision, by its decider, with its seal (`approval_event`).
async fn record_approval(f: &Fixture, decision_sync: &str, p: &serde_json::Map<String, serde_json::Value>) {
    let decider = p
        .get("decided_by_sync_id")
        .and_then(serde_json::Value::as_str)
        .expect("decider");
    let seal = p.get("approval_seal").and_then(serde_json::Value::as_str);
    approval_event(f, decision_sync, decider, seal, "rec").await;
}

/// A second planning site (node 2) under the fixture's model.
async fn second_site(f: &Fixture) {
    exec(
        &f.db,
        "INSERT OR IGNORE INTO org_nodes (id, entity_sync_id, code, name, node_type_id, status, ancestor_path, depth, \
         created_at, updated_at, structure_model_id) VALUES (2, 'st-node-2', 'SITE-2', 'Usine 2', 1, 'active', '/2/', 0, \
         datetime('now'), datetime('now'), 1)",
    )
    .await;
    make_site(f, 2).await;
}

#[tokio::test]
async fn a_received_decision_keeps_the_strictest_site_and_its_local_fields() {
    let f = setup().await;
    let study_id = scenario(&f).await;
    second_site(&f).await;
    make_site(&f, 1).await;
    grant_ram_manage(&f, f.reviewer).await;
    // Proposed while the pumps are at site 1 (four-eyes): the decision stores site 1.
    let d = create_decision(
        &f.db,
        CreateDecisionInput {
            study_id,
            title: "Contrôle".into(),
            action_kind: "one_off_wo".into(),
            equipment_id: Some(f.p101),
            pm_plan_id: None,
            proposed_interval_hours: None,
            wo_type_code: Some("corrective".into()),
            approver_id: None,
            fmeca_item_id: None,
            rcm_decision_id: None,
            justification: Some("Taux de défaillance relevé par l'étude".into()),
            planned_cost: None,
            failure_cost: None,
        },
        f.admin,
    )
    .await
    .expect("decision");
    let sync_id = text(
        &f,
        &format!(
            "SELECT entity_sync_id FROM reliability_study_decisions WHERE id = {}",
            d.id
        ),
    )
    .await;
    let admin_sync = text(
        &f,
        &format!("SELECT entity_sync_id FROM user_accounts WHERE id = {}", f.admin),
    )
    .await;
    // P-101 then moves to site 2, which allows self-approval.
    exec(
        &f.db,
        &format!("UPDATE equipment SET installed_at_node_id = 2 WHERE id = {}", f.p101),
    )
    .await;
    set_opt_out(&f, 2, true, None).await;

    // An older device sends the self-approval without the stored site: the site stored here
    // (four-eyes) still applies.
    let mut wire = wire_of(&f, "reliability_study_decisions", &sync_id).await;
    wire.insert("status".into(), "approved".into());
    wire.insert("decided_by_sync_id".into(), admin_sync.clone().into());
    wire.remove("site_node_sync_id");
    wire.remove("site_recorded");
    let outcome = apply_wire(&f, "reliability_study_decisions", &sync_id, "upsert", &wire).await;
    assert_eq!(conflict_code(&outcome), Some("DECISION_SELF_APPROVAL"), "{outcome:?}");

    // No status in the payload: the local one (proposed) is used; no decider then is fine.
    let mut no_status = wire_of(&f, "reliability_study_decisions", &sync_id).await;
    no_status.remove("status");
    let outcome = apply_wire(&f, "reliability_study_decisions", &sync_id, "upsert", &no_status).await;
    assert_eq!(conflict_code(&outcome), None, "{outcome:?}");

    // Approved with nobody named as approver, here or in the payload: refused.
    let mut nobody = wire_of(&f, "reliability_study_decisions", &sync_id).await;
    nobody.insert("status".into(), "approved".into());
    nobody.insert("decided_by_sync_id".into(), serde_json::Value::Null);
    let outcome = apply_wire(&f, "reliability_study_decisions", &sync_id, "upsert", &nobody).await;
    assert_eq!(conflict_code(&outcome), Some("DECISION_SELF_APPROVAL"), "{outcome:?}");
}

/// A new organisation structure published on another PC moves a decision, its equipment and its
/// site's rules to the copy of its site (`org::validation::publish_model_with_remap`). Received
/// here once the former site is deleted here, a self-approval is judged on the copy's rule: the
/// deleted node no longer holds one. Received on any other site, the site stored here still
/// counts (four-eyes).
#[tokio::test]
async fn a_received_decision_moved_to_the_copy_of_its_deleted_site_is_judged_on_the_copy() {
    let f = setup().await;
    let study_id = scenario(&f).await;
    second_site(&f).await;
    make_site(&f, 1).await;
    grant_ram_manage(&f, f.reviewer).await;
    // Proposed at site 1 (four-eyes): the decision stores site 1.
    let d = create_decision(
        &f.db,
        CreateDecisionInput {
            study_id,
            title: "Contrôle".into(),
            action_kind: "one_off_wo".into(),
            equipment_id: Some(f.p101),
            pm_plan_id: None,
            proposed_interval_hours: None,
            wo_type_code: Some("corrective".into()),
            approver_id: None,
            fmeca_item_id: None,
            rcm_decision_id: None,
            justification: Some("Taux de défaillance relevé par l'étude".into()),
            planned_cost: None,
            failure_cost: None,
        },
        f.admin,
    )
    .await
    .expect("decision");
    let sync_id = text(
        &f,
        &format!(
            "SELECT entity_sync_id FROM reliability_study_decisions WHERE id = {}",
            d.id
        ),
    )
    .await;
    let admin_sync = text(
        &f,
        &format!("SELECT entity_sync_id FROM user_accounts WHERE id = {}", f.admin),
    )
    .await;
    // Site 2 allows self-approval (set while it is a site of the structure in use).
    set_opt_out(&f, 2, true, None).await;
    // The publish as received here: site 1 deleted; its copy (node 90, same code and node type, in
    // structure model 90, which superseded model 1 at the moment it was activated, as a publish
    // records it) holds the site's rule, moved there turned on; P-101 moved there too.
    for sql in [
        "UPDATE org_structure_models SET status = 'superseded', superseded_at = '2026-10-01T00:00:00+00:00' \
         WHERE id = 1"
            .to_string(),
        "INSERT INTO org_structure_models (id, entity_sync_id, version_number, status, activated_at, created_at, \
         updated_at) VALUES (90, 'st-model-90', 90, 'active', '2026-10-01T00:00:00+00:00', datetime('now'), \
         datetime('now'))"
            .to_string(),
        "INSERT INTO org_node_types (id, entity_sync_id, structure_model_id, code, label, can_own_work, is_active, \
         created_at, updated_at) SELECT 90, 'st-type-90', 90, code, label, can_own_work, 1, datetime('now'), \
         datetime('now') FROM org_node_types WHERE id = 1"
            .to_string(),
        "INSERT INTO org_nodes (id, entity_sync_id, code, name, node_type_id, status, ancestor_path, depth, \
         created_at, updated_at, structure_model_id) SELECT 90, 'st-node-90', code, name, 90, 'active', '/90/', 0, \
         datetime('now'), datetime('now'), 90 FROM org_nodes WHERE id = 1"
            .to_string(),
        "UPDATE org_nodes SET deleted_at = datetime('now') WHERE id = 1".to_string(),
        format!(
            "INSERT INTO site_settings (entity_sync_id, site_node_id, setting_key, value_json) \
             VALUES ('st-moved-rule', 90, '{SELF_APPROVAL_SETTING}', 'true')"
        ),
        format!("UPDATE equipment SET installed_at_node_id = 90 WHERE id = {}", f.p101),
    ] {
        exec(&f.db, &sql).await;
    }
    let self_approved = |site: &str| {
        let f = &f;
        let sync_id = sync_id.clone();
        let admin_sync = admin_sync.clone();
        let site = site.to_string();
        async move {
            let mut wire = wire_of(f, "reliability_study_decisions", &sync_id).await;
            wire.insert("status".into(), "approved".into());
            wire.insert("decided_by_sync_id".into(), admin_sync.clone().into());
            wire.insert("site_node_sync_id".into(), site.clone().into());
            wire.insert("site_recorded".into(), 1.into());
            // Sealed, as an app version that seals approvals sends it (AU-76b).
            wire.insert("decided_at".into(), "2026-10-02T08:00:00Z".into());
            let seal = crate::reliability::study::decision_sync::approval_seal(&wire);
            // With its approval's audit event, as the approver's PC sends it.
            approval_event(f, &sync_id, &admin_sync, Some(&seal), &site).await;
            wire.insert("approval_seal".into(), seal.into());
            apply_wire(f, "reliability_study_decisions", &sync_id, "upsert", &wire).await
        }
    };
    // Received on site 2 (allows it, but not the copy of site 1): the site stored here counts.
    let outcome = self_approved("st-node-2").await;
    assert_eq!(conflict_code(&outcome), Some("DECISION_SELF_APPROVAL"), "{outcome:?}");
    // Received on the copy of site 1, whose rule allows it: applied.
    let outcome = self_approved("st-node-90").await;
    assert_eq!(conflict_code(&outcome), None, "{outcome:?}");
    assert_eq!(
        text(
            &f,
            &format!("SELECT status FROM reliability_study_decisions WHERE id = {}", d.id)
        )
        .await,
        "approved"
    );
}

#[tokio::test]
async fn a_received_site_rule_is_applied_only_with_its_latest_audited_change() {
    let f = setup().await;
    make_site(&f, 1).await;
    let site_sync = text(&f, "SELECT entity_sync_id FROM org_nodes WHERE id = 1").await;
    let admin_sync = text(
        &f,
        &format!("SELECT entity_sync_id FROM user_accounts WHERE id = {}", f.admin),
    )
    .await;
    let reviewer_sync = text(
        &f,
        &format!("SELECT entity_sync_id FROM user_accounts WHERE id = {}", f.reviewer),
    )
    .await;
    let rule_sync = "ss-wire-1";
    let rule = |value: &str, at: &str, by: &str| {
        serde_json::json!({
            "site_node_sync_id": site_sync,
            "setting_key": SELF_APPROVAL_SETTING,
            "value_json": value,
            "updated_by_sync_id": by,
            "updated_at": at,
            "row_version": 7,
            "_sync_format": "row.v1",
        })
        .as_object()
        .cloned()
        .expect("object")
    };
    let event = |by: i64, at: &str| {
        format!(
            "INSERT INTO site_setting_events (entity_sync_id, site_node_id, setting_key, old_value_json, \
             new_value_json, reason, changed_by_id, required_step_up, changed_at) VALUES \
             ('sse-{at}-{by}', 1, '{SELF_APPROVAL_SETTING}', 'false', 'true', \
             'Single reliability engineer on this site', {by}, 1, '{at}')"
        )
    };

    // Turned on by someone without the settings right, even with an audit event: conflict.
    exec(&f.db, &event(f.reviewer, "2026-10-18T08:00:00Z")).await;
    let outcome = apply_wire(
        &f,
        "site_settings",
        rule_sync,
        "upsert",
        &rule("true", "2026-10-18T08:00:00Z", &reviewer_sync),
    )
    .await;
    assert_eq!(conflict_code(&outcome), Some("SITE_SETTING_UNAUDITED"), "{outcome:?}");

    // Received before its audited change (the change comes in a later sync page or push batch):
    // the rule waits, it is not a conflict and is not applied.
    let outcome = apply_wire(
        &f,
        "site_settings",
        rule_sync,
        "upsert",
        &rule("true", "2026-10-18T08:30:00Z", &admin_sync),
    )
    .await;
    assert!(
        matches!(outcome, crate::sync::materialize::ApplyOutcome::Deferred { .. }),
        "{outcome:?}"
    );
    assert_ne!(
        crate::settings::site::site_setting(&f.db, 1, SELF_APPROVAL_SETTING)
            .await
            .expect("read"),
        Some(true)
    );

    // The audited change still in the inbox: the rule waits; once the change is here: applied.
    let pending_event = serde_json::json!({
        "site_node_sync_id": site_sync,
        "setting_key": SELF_APPROVAL_SETTING,
        "changed_at": "2026-10-18T09:00:00Z",
    });
    exec(
        &f.db,
        &format!(
            "INSERT INTO sync_inbox (server_batch_id, checkpoint_token, entity_type, entity_sync_id, operation, \
             row_version, payload_json, payload_hash) VALUES ('b2', 'c2', 'site_setting_events', 'sse-wire-9', \
             'upsert', 1, '{}', 'h9')",
            pending_event.to_string().replace('\'', "''")
        ),
    )
    .await;
    let outcome = apply_wire(
        &f,
        "site_settings",
        rule_sync,
        "upsert",
        &rule("true", "2026-10-18T09:00:00Z", &admin_sync),
    )
    .await;
    assert!(
        matches!(outcome, crate::sync::materialize::ApplyOutcome::Deferred { .. }),
        "{outcome:?}"
    );
    exec(&f.db, &event(f.admin, "2026-10-18T09:00:00Z")).await;
    let outcome = apply_wire(
        &f,
        "site_settings",
        rule_sync,
        "upsert",
        &rule("true", "2026-10-18T09:00:00Z", &admin_sync),
    )
    .await;
    assert_eq!(conflict_code(&outcome), None, "{outcome:?}");
    assert_eq!(
        crate::settings::site::site_setting(&f.db, 1, SELF_APPROVAL_SETTING)
            .await
            .expect("read"),
        Some(true)
    );

    // Off at 10:00 (audited, latest), then the 09:00 "on" replayed (any row version): conflict.
    let off = rule("false", "2026-10-18T10:00:00Z", &admin_sync);
    exec(
        &f.db,
        &format!(
            "INSERT INTO site_setting_events (entity_sync_id, site_node_id, setting_key, old_value_json, \
             new_value_json, reason, changed_by_id, required_step_up, changed_at) VALUES ('sse-off', 1, \
             '{SELF_APPROVAL_SETTING}', 'true', 'false', 'Second engineer joined the site', {}, 1, \
             '2026-10-18T10:00:00Z')",
            f.admin
        ),
    )
    .await;
    assert_eq!(
        conflict_code(&apply_wire(&f, "site_settings", rule_sync, "upsert", &off).await),
        None
    );
    let mut replay = rule("true", "2026-10-18T09:00:00Z", &admin_sync);
    replay.insert("row_version".into(), serde_json::json!(99));
    let outcome = apply_wire(&f, "site_settings", rule_sync, "upsert", &replay).await;
    assert_eq!(conflict_code(&outcome), Some("SITE_SETTING_UNAUDITED"), "{outcome:?}");
    assert_eq!(
        crate::settings::site::site_setting(&f.db, 1, SELF_APPROVAL_SETTING)
            .await
            .expect("read"),
        Some(false)
    );

    // History is never erased by synchronisation.
    let layout = crate::sync::row_layout::layout(&f.db, "site_setting_events")
        .await
        .expect("layout");
    let delete = crate::sync::row_codec::delete_payload(&layout, None);
    let outcome = apply_wire(&f, "site_setting_events", "sse-off", "delete", &delete).await;
    assert_eq!(conflict_code(&outcome), Some("APPEND_ONLY_DELETE"), "{outcome:?}");
    assert_eq!(
        scalar(
            &f.db,
            "SELECT COUNT(*) FROM site_setting_events WHERE entity_sync_id = 'sse-off'"
        )
        .await,
        1
    );
}

#[tokio::test]
async fn site_rule_times_are_instants_and_never_in_the_future() {
    use crate::settings::site::{inbound_site_setting_event_check, InboundVerdict};
    let f = setup().await;
    make_site(&f, 1).await;
    let site_sync = text(&f, "SELECT entity_sync_id FROM org_nodes WHERE id = 1").await;
    let admin_sync = text(
        &f,
        &format!("SELECT entity_sync_id FROM user_accounts WHERE id = {}", f.admin),
    )
    .await;
    let event = |at: &str| {
        serde_json::json!({
            "site_node_sync_id": site_sync,
            "setting_key": SELF_APPROVAL_SETTING,
            "old_value_json": "false",
            "new_value_json": "true",
            "reason": "Single reliability engineer on this site",
            "changed_by_sync_id": admin_sync,
            "required_step_up": 1,
            "changed_at": at,
        })
        .as_object()
        .cloned()
        .expect("object")
    };
    // An event dated far ahead would stay "latest" for ever: refused.
    assert!(matches!(
        inbound_site_setting_event_check(&f.db, &event("2099-01-01T00:00:00Z"))
            .await
            .expect("check"),
        Some(InboundVerdict::Conflict { .. })
    ));
    // Within the tolerated clock difference, and any RFC 3339 form: accepted.
    let soon = (chrono::Utc::now() + chrono::Duration::minutes(2)).to_rfc3339();
    assert!(inbound_site_setting_event_check(&f.db, &event(&soon))
        .await
        .expect("check")
        .is_none());
    assert!(
        inbound_site_setting_event_check(&f.db, &event("2026-10-17T11:00:00.000+00:00"))
            .await
            .expect("check")
            .is_none()
    );

    // The audited change stored as "+00:00" with fractions matches a rule sent with "Z".
    exec(
        &f.db,
        &format!(
            "INSERT INTO site_setting_events (entity_sync_id, site_node_id, setting_key, old_value_json, \
             new_value_json, reason, changed_by_id, required_step_up, changed_at) VALUES ('sse-fmt', 1, \
             '{SELF_APPROVAL_SETTING}', 'false', 'true', 'Single reliability engineer on this site', {}, 1, \
             '2026-10-17T11:00:00.000+00:00')",
            f.admin
        ),
    )
    .await;
    let rule = serde_json::json!({
        "site_node_sync_id": site_sync,
        "setting_key": SELF_APPROVAL_SETTING,
        "value_json": "true",
        "updated_by_sync_id": admin_sync,
        "updated_at": "2026-10-17T11:00:00Z",
        "_sync_format": "row.v1",
    })
    .as_object()
    .cloned()
    .expect("object");
    let outcome = apply_wire(&f, "site_settings", "ss-fmt", "upsert", &rule).await;
    assert_eq!(conflict_code(&outcome), None, "{outcome:?}");
    assert_eq!(
        crate::settings::site::site_setting(&f.db, 1, SELF_APPROVAL_SETTING)
            .await
            .expect("read"),
        Some(true)
    );
}

// ── Audit findings AU-69, AU-76 and owner decision D10 ─────────────────────────────────────────

/// A user besides the admin and the reviewer, for "someone else" cases.
async fn third_user(f: &Fixture) -> i64 {
    exec(
        &f.db,
        "INSERT INTO user_accounts (entity_sync_id, username, display_name, identity_mode, is_active, \
         is_admin, force_password_change, created_at, updated_at) \
         VALUES ('rs-user-other', 'other', 'Other', 'local', 1, 0, 0, \
         strftime('%Y-%m-%dT%H:%M:%SZ','now'), strftime('%Y-%m-%dT%H:%M:%SZ','now'))",
    )
    .await;
    scalar(&f.db, "SELECT id FROM user_accounts WHERE username = 'other'").await
}

/// A one-off work-order decision on P-101 proposed by the admin.
async fn wo_decision(
    f: &Fixture,
    study_id: i64,
    approver: Option<i64>,
) -> crate::reliability::study::domain::StudyDecision {
    create_decision(
        &f.db,
        CreateDecisionInput {
            study_id,
            title: "Contrôle d'alignement P-101".into(),
            action_kind: "one_off_wo".into(),
            equipment_id: Some(f.p101),
            pm_plan_id: None,
            proposed_interval_hours: None,
            wo_type_code: Some("corrective".into()),
            approver_id: approver,
            fmeca_item_id: None,
            rcm_decision_id: None,
            justification: Some("Taux de défaillance relevé par l'étude".into()),
            planned_cost: None,
            failure_cost: None,
        },
        f.admin,
    )
    .await
    .expect("wo decision")
}

fn decide(d: &crate::reliability::study::domain::StudyDecision, note: Option<&str>) -> DecideDecisionInput {
    DecideDecisionInput {
        decision_id: d.id,
        expected_row_version: d.row_version,
        note: note.map(str::to_string),
    }
}

fn refusal_code<T: std::fmt::Debug>(r: AppResult<T>) -> String {
    match r {
        Err(AppError::ValidationFailed(m)) => m[0].split(':').next().unwrap_or_default().to_string(),
        other => panic!("expected a refusal, got {other:?}"),
    }
}

/// Work orders raised from reliability study decisions.
async fn decision_wos(f: &Fixture) -> i64 {
    scalar(
        &f.db,
        "SELECT COUNT(*) FROM work_orders WHERE source_rca_cause_text LIKE 'reliability_study_decision:%'",
    )
    .await
}

async fn decision_sync_id(f: &Fixture, id: i64) -> String {
    text(
        f,
        &format!("SELECT entity_sync_id FROM reliability_study_decisions WHERE id = {id}"),
    )
    .await
}

async fn decision_status(f: &Fixture, id: i64) -> String {
    text(
        f,
        &format!("SELECT status FROM reliability_study_decisions WHERE id = {id}"),
    )
    .await
}

#[tokio::test]
async fn a_reliability_decision_is_carried_out_only_by_applying_it_once_approved() {
    use crate::reliability::rcm_loop::{
        create_pm_revision_from_source, create_wo_from_source, PmRevisionFromSourceInput, WoFromSourceInput,
        SOURCE_RELIABILITY_DECISION,
    };
    let f = setup().await;
    let study_id = life_fixture(&f).await;
    make_site(&f, 1).await;
    grant_ram_manage(&f, f.reviewer).await;
    let d = wo_decision(&f, study_id, None).await;
    assert_eq!(d.status, "proposed");

    // The generic "action from a RAMS source" path refuses a study decision, proposed or approved:
    // no work order, no PM version, no link.
    let wo_from = || WoFromSourceInput {
        source_type: SOURCE_RELIABILITY_DECISION.into(),
        source_id: d.id,
        type_code: "corrective".into(),
        title: None,
    };
    let pm_from = || PmRevisionFromSourceInput {
        source_type: SOURCE_RELIABILITY_DECISION.into(),
        source_id: d.id,
        pm_plan_id: 1,
        trigger_definition_json: None,
        change_note: "bypass".into(),
    };
    assert_eq!(
        refusal_code(create_wo_from_source(&f.db, wo_from(), f.admin).await),
        "GATE_REL_DECISION_APPLY_ONLY"
    );
    assert_eq!(
        refusal_code(create_pm_revision_from_source(&f.db, pm_from(), 1).await),
        "GATE_REL_DECISION_APPLY_ONLY"
    );
    let approved = approve_decision(&f.db, decide(&d, None), f.reviewer)
        .await
        .expect("approve");
    assert_eq!(
        refusal_code(create_wo_from_source(&f.db, wo_from(), f.admin).await),
        "GATE_REL_DECISION_APPLY_ONLY"
    );
    assert_eq!(
        refusal_code(create_pm_revision_from_source(&f.db, pm_from(), 1).await),
        "GATE_REL_DECISION_APPLY_ONLY"
    );
    assert_eq!(decision_wos(&f).await, 0);
    let held = crate::reliability::study::decisions::get_decision(&f.db, d.id)
        .await
        .expect("get");
    assert_eq!(held.status, "approved");
    assert!(held.linked_work_order_id.is_none() && held.linked_pm_plan_version_id.is_none());

    // The governed path carries it out.
    let applied = apply_decision(&f.db, decide(&approved, None), f.admin)
        .await
        .expect("apply");
    assert_eq!(applied.status, "applied");
    assert!(applied.linked_work_order_id.is_some());
    assert_eq!(decision_wos(&f).await, 1);

    // By synchronisation: the same decision received while proposed or rejected, naming the work
    // order created from it, is refused (never applied here).
    let sync_id = decision_sync_id(&f, d.id).await;
    let wire = wire_of(&f, "reliability_study_decisions", &sync_id).await;
    assert!(
        wire.get("linked_work_order_sync_id")
            .is_some_and(serde_json::Value::is_string),
        "the link travels by sync id: {wire:?}"
    );
    for status in ["proposed", "rejected"] {
        let mut unapproved = wire.clone();
        unapproved.insert("status".into(), status.into());
        unapproved.insert("decided_by_sync_id".into(), serde_json::Value::Null);
        let outcome = apply_wire(&f, "reliability_study_decisions", &sync_id, "upsert", &unapproved).await;
        assert_eq!(conflict_code(&outcome), Some("INVALID_VALUE"), "{status}: {outcome:?}");
        assert!(
            matches!(&outcome, crate::sync::materialize::ApplyOutcome::Conflict { message, .. } if message.contains("only an approved decision")),
            "{outcome:?}"
        );
    }
    assert_eq!(
        decision_status(&f, d.id).await,
        "applied",
        "the refused rows changed nothing here"
    );
    // A proposed decision received without any link is applied as before.
    let fresh = wo_decision(&f, study_id, None).await;
    let fresh_sync = decision_sync_id(&f, fresh.id).await;
    let fresh_wire = wire_of(&f, "reliability_study_decisions", &fresh_sync).await;
    let outcome = apply_wire(&f, "reliability_study_decisions", &fresh_sync, "upsert", &fresh_wire).await;
    assert_eq!(conflict_code(&outcome), None, "{outcome:?}");
}

#[tokio::test]
async fn applying_a_decision_twice_creates_one_work_order() {
    let f = setup().await;
    let study_id = life_fixture(&f).await;
    make_site(&f, 1).await;
    grant_ram_manage(&f, f.reviewer).await;

    // Two applies at the same time, on the version both screens show: exactly one work order.
    let d = wo_decision(&f, study_id, None).await;
    let approved = approve_decision(&f.db, decide(&d, None), f.reviewer)
        .await
        .expect("approve");
    let (a, b) = tokio::join!(
        apply_decision(&f.db, decide(&approved, None), f.admin),
        apply_decision(&f.db, decide(&approved, None), f.reviewer),
    );
    let (ok, refused): (Vec<_>, Vec<_>) = [a, b].into_iter().partition(Result::is_ok);
    assert_eq!((ok.len(), refused.len()), (1, 1), "one apply wins");
    assert_eq!(
        refusal_code(refused.into_iter().next().expect("refused")),
        "DECISION_NOT_APPROVED"
    );
    assert_eq!(decision_wos(&f).await, 1);
    // Again, later, with the version that was shown: refused, still one work order.
    assert_eq!(
        refusal_code(apply_decision(&f.db, decide(&approved, None), f.admin).await),
        "DECISION_NOT_APPROVED"
    );
    assert_eq!(decision_wos(&f).await, 1);

    // An approved decision applied from an older version than the current one: reload first.
    let d2 = wo_decision(&f, study_id, None).await;
    let approved2 = approve_decision(&f.db, decide(&d2, None), f.reviewer)
        .await
        .expect("approve");
    assert_eq!(
        refusal_code(apply_decision(&f.db, decide(&d2, None), f.admin).await),
        "DECISION_STALE"
    );
    // A failure while creating the work order leaves the decision approved, nothing created.
    exec(
        &f.db,
        &format!(
            "UPDATE reliability_study_decisions SET wo_type_code = 'NO_SUCH_TYPE' WHERE id = {}",
            d2.id
        ),
    )
    .await;
    assert!(apply_decision(&f.db, decide(&approved2, None), f.admin).await.is_err());
    assert_eq!(decision_status(&f, d2.id).await, "approved");
    assert_eq!(
        scalar(
            &f.db,
            &format!(
                "SELECT COUNT(*) FROM reliability_study_decisions WHERE id = {} \
                 AND linked_work_order_id IS NULL AND applied_at IS NULL AND applied_by_id IS NULL",
                d2.id
            ),
        )
        .await,
        1
    );
    assert_eq!(decision_wos(&f).await, 1);
}

#[tokio::test]
async fn the_proposer_withdraws_their_own_proposal_until_it_is_decided() {
    let f = setup().await;
    let study_id = life_fixture(&f).await;
    make_site(&f, 1).await;
    grant_ram_manage(&f, f.reviewer).await;
    let other = third_user(&f).await;
    grant_ram_manage(&f, other).await;
    let audits = |action: &'static str, id: i64| {
        let db = &f.db;
        async move {
            scalar(
                db,
                &format!(
                    "SELECT COUNT(*) FROM audit_events WHERE action_code = '{action}' \
                     AND target_type = 'reliability_study_decisions' \
                     AND target_id = (SELECT entity_sync_id FROM reliability_study_decisions WHERE id = {id}) \
                     AND json_extract(details_json, '$.reason') IS NOT NULL"
                ),
            )
            .await
        }
    };

    // The reviewer is designated: someone else who may approve decisions cannot reject it, nor
    // withdraw it on the proposer's behalf.
    let d = wo_decision(&f, study_id, Some(f.reviewer)).await;
    assert_eq!(
        refusal_code(reject_decision(&f.db, decide(&d, Some("Pas d'accord")), other).await),
        "DECISION_NOT_DESIGNATED_APPROVER"
    );
    // The proposer withdraws it, whoever was designated (a reason is required).
    assert_eq!(
        refusal_code(reject_decision(&f.db, decide(&d, None), f.admin).await),
        "DECISION_REJECT_REASON_REQUIRED"
    );
    assert!(crate::reliability::study::decisions::is_proposer(&f.db, d.id, f.admin)
        .await
        .expect("proposer"));
    let withdrawn = reject_decision(&f.db, decide(&d, Some("Proposition retirée")), f.admin)
        .await
        .expect("the proposer withdraws");
    assert_eq!(withdrawn.status, "rejected");
    assert_eq!(withdrawn.decided_by_id, Some(f.admin));
    assert!(!withdrawn.self_approved, "a withdrawal approves nothing");
    assert_eq!(audits("reliability.decision.withdrawn", d.id).await, 1);
    // Once decided, it can no longer be withdrawn or rejected, and nothing more is audited.
    assert_eq!(
        refusal_code(reject_decision(&f.db, decide(&withdrawn, Some("Encore")), f.admin).await),
        "GATE_REL_DECISION_ALREADY_DECIDED"
    );
    assert_eq!(audits("reliability.decision.withdrawn", d.id).await, 1);

    // Approved by the designated approver: the proposer can no longer withdraw it; applied, neither.
    let d2 = wo_decision(&f, study_id, Some(f.reviewer)).await;
    let approved = approve_decision(&f.db, decide(&d2, None), f.reviewer)
        .await
        .expect("approve");
    assert_eq!(
        refusal_code(reject_decision(&f.db, decide(&approved, Some("Trop tard")), f.admin).await),
        "GATE_REL_DECISION_ALREADY_DECIDED"
    );
    let applied = apply_decision(&f.db, decide(&approved, None), f.admin)
        .await
        .expect("apply");
    assert_eq!(
        refusal_code(reject_decision(&f.db, decide(&applied, Some("Trop tard")), f.admin).await),
        "GATE_REL_DECISION_ALREADY_DECIDED"
    );
    assert_eq!(decision_status(&f, d2.id).await, "applied");
    assert_eq!(audits("reliability.decision.withdrawn", d2.id).await, 0);

    // The designated approver rejects: audited as a rejection, not a withdrawal.
    let d3 = wo_decision(&f, study_id, Some(f.reviewer)).await;
    let rejected = reject_decision(&f.db, decide(&d3, Some("Non justifié")), f.reviewer)
        .await
        .expect("designated approver rejects");
    assert_eq!(rejected.decided_by_id, Some(f.reviewer));
    assert_eq!(audits("reliability.decision.rejected", d3.id).await, 1);
    assert_eq!(audits("reliability.decision.withdrawn", d3.id).await, 0);
}

#[test]
fn the_proposer_withdraws_with_either_reliability_right() {
    use crate::rbac::permissions::{RAM_ANALYZE, RAM_MANAGE};
    use crate::reliability::study::decisions::reject_right;
    // The proposer: the right they proposed with, or (without it) the approve right.
    assert_eq!(reject_right(true, true), RAM_ANALYZE);
    assert_eq!(reject_right(true, false), RAM_MANAGE);
    // Anyone else rejects with the approve right only.
    assert_eq!(reject_right(false, true), RAM_MANAGE);
    assert_eq!(reject_right(false, false), RAM_MANAGE);
}

/// A PM-interval decision on a plan of P-101 with one version, proposed by the admin.
async fn pm_decision(f: &Fixture, study_id: i64, plan_id: i64) -> crate::reliability::study::domain::StudyDecision {
    create_decision(
        &f.db,
        CreateDecisionInput {
            study_id,
            title: "Remplacer le roulement toutes les 16 semaines".into(),
            action_kind: "pm_interval".into(),
            equipment_id: None,
            pm_plan_id: Some(plan_id),
            proposed_interval_hours: Some(16.0 * 168.0),
            wo_type_code: None,
            approver_id: None,
            fmeca_item_id: None,
            rcm_decision_id: None,
            justification: Some("Taux de défaillance relevé par l'étude".into()),
            planned_cost: Some(1_000.0),
            failure_cost: Some(9_000.0),
        },
        f.admin,
    )
    .await
    .expect("pm decision")
}

#[tokio::test]
async fn a_pm_version_from_a_decision_is_published_only_once_the_decision_is_applied() {
    use crate::pm::domain::PublishPmPlanVersionInput;
    use crate::pm::queries::{create_pm_plan, create_pm_plan_version, publish_pm_plan_version};
    let f = setup().await;
    let study_id = life_fixture(&f).await;
    make_site(&f, 1).await;
    grant_ram_manage(&f, f.reviewer).await;
    let plan = create_pm_plan(
        &f.db,
        CreatePmPlanInput {
            code: "PM-ST-N5".into(),
            title: "Roulement pompe".into(),
            description: None,
            asset_scope_type: "equipment".into(),
            asset_scope_id: Some(f.p101),
            strategy_type: "fixed".into(),
            criticality_value_id: None,
            assigned_team_id: None,
            requires_shutdown: false,
            requires_permit: false,
            is_active: Some(true),
        },
        1,
    )
    .await
    .expect("plan");
    let version_input = || CreatePmPlanVersionInput {
        effective_from: "2025-01-01T00:00:00Z".into(),
        effective_to: None,
        trigger_definition_json: r#"{"interval_unit":"week","interval_value":36}"#.into(),
        task_package_json: None,
        required_parts_json: None,
        required_skills_json: Some("[]".into()),
        required_tools_json: None,
        estimated_duration_hours: Some(3.0),
        planned_crew_size: None,
        estimated_labor_cost: None,
        estimated_parts_cost: None,
        estimated_service_cost: None,
        change_reason: None,
    };
    create_pm_plan_version(&f.db, plan.id, version_input(), 1)
        .await
        .expect("version 1");
    exec(
        &f.db,
        &format!(
            "UPDATE pm_plans SET lifecycle_status = 'approved' WHERE id = {}",
            plan.id
        ),
    )
    .await;
    let publish = |version_id: i64| {
        let db = &f.db;
        async move {
            let rv = scalar(
                db,
                &format!("SELECT row_version FROM pm_plan_versions WHERE id = {version_id}"),
            )
            .await;
            publish_pm_plan_version(
                db,
                PublishPmPlanVersionInput {
                    version_id,
                    expected_row_version: rv,
                },
                crate::pm::four_eyes::second_person(db).await,
            )
            .await
        }
    };

    // A draft naming a decision still proposed here (as received from another computer, or made
    // by an older version through the generic path): never published.
    let proposed = pm_decision(&f, study_id, plan.id).await;
    let foreign = create_pm_plan_version(&f.db, plan.id, version_input(), 1)
        .await
        .expect("draft");
    exec(
        &f.db,
        &format!(
            "UPDATE pm_plan_versions SET source_type = 'reliability_study_decision', source_id = {} WHERE id = {}",
            proposed.id, foreign.id
        ),
    )
    .await;
    assert_eq!(
        refusal_code(publish(foreign.id).await),
        "GATE_PM_SOURCE_DECISION_NOT_APPLIED"
    );
    // Its decision not received here yet (no local id): refused too.
    exec(
        &f.db,
        &format!("UPDATE pm_plan_versions SET source_id = NULL WHERE id = {}", foreign.id),
    )
    .await;
    assert_eq!(
        refusal_code(publish(foreign.id).await),
        "GATE_PM_SOURCE_DECISION_NOT_APPLIED"
    );

    // Approved and applied here: its own draft is published.
    let approved = approve_decision(&f.db, decide(&proposed, None), f.reviewer)
        .await
        .expect("approve");
    let applied = apply_decision(&f.db, decide(&approved, None), f.admin)
        .await
        .expect("apply");
    let own = applied.linked_pm_plan_version_id.expect("draft of the decision");
    // Another draft naming the applied decision, but not the one it created: refused.
    exec(
        &f.db,
        &format!(
            "UPDATE pm_plan_versions SET source_id = {} WHERE id = {}",
            proposed.id, foreign.id
        ),
    )
    .await;
    assert_eq!(
        refusal_code(publish(foreign.id).await),
        "GATE_PM_SOURCE_DECISION_NOT_APPLIED"
    );
    let published = publish(own).await.expect("publish the applied decision's draft");
    assert_eq!(published.status, "published");
}

/// L2-18: equipment of different classes are pooled only once the person acknowledged it.
#[tokio::test]
async fn a_study_of_mixed_classes_needs_the_acknowledgement() {
    let f = setup().await;
    exec(
        &f.db,
        "INSERT INTO equipment_classes (entity_sync_id, code, name, parent_id, level, is_active, created_at, updated_at)          VALUES ('st-class-crane', 'ST_CRANE', 'Pont roulant', NULL, 'class', 1, datetime('now'), datetime('now'))",
    )
    .await;
    let crane_class = scalar(&f.db, "SELECT id FROM equipment_classes WHERE code = 'ST_CRANE'").await;
    exec(
        &f.db,
        &format!(
            "INSERT INTO equipment (entity_sync_id, asset_id_code, name, class_id, lifecycle_status,              installed_at_node_id, created_at, updated_at) VALUES ('st-PR-1', 'PR-1', 'Pont roulant 1', {crane_class},              'active_in_service', 1, datetime('now'), datetime('now'))"
        ),
    )
    .await;
    let crane = scalar(&f.db, "SELECT id FROM equipment WHERE asset_id_code = 'PR-1'").await;
    let input = |accept: bool| CreateStudyInput {
        title: None,
        equipment_ids: vec![f.p101, crane],
        period_start: "2025-02-01T00:00:00Z".into(),
        period_end: "2025-12-31T00:00:00Z".into(),
        failure_mode_id: None,
        accept_mixed_classes: accept,
        method: None,
    };
    assert_eq!(
        refusal_code(create_study(&f.db, input(false), f.admin).await),
        "GATE_REL_STUDY_MIXED_CLASSES"
    );
    let study = create_study(&f.db, input(true), f.admin)
        .await
        .expect("acknowledged mixed study");
    assert_eq!(study.assets.len(), 2);
    // Same class: no acknowledgement needed; adding the crane later asks for it again.
    let pumps = create_study(
        &f.db,
        CreateStudyInput {
            equipment_ids: vec![f.p101, f.p102],
            ..input(false)
        },
        f.admin,
    )
    .await
    .expect("same class");
    let mut grow = update_basis(pumps.id, pumps.row_version, None);
    grow.equipment_ids = Some(vec![f.p101, f.p102, crane]);
    assert_eq!(
        refusal_code(update_study(&f.db, grow.clone()).await),
        "GATE_REL_STUDY_MIXED_CLASSES"
    );
    grow.accept_mixed_classes = true;
    assert_eq!(update_study(&f.db, grow).await.expect("acknowledged").assets.len(), 3);
}

/// L2-13: a study without a name is named after its equipment and its creation day, and can be
/// renamed.
#[tokio::test]
async fn a_study_is_named_at_creation_and_can_be_renamed() {
    let f = setup().await;
    let study_id = scenario(&f).await;
    let study = crate::reliability::study::store::get_study(&f.db, study_id)
        .await
        .expect("study");
    let day = crate::clock::now().format("%Y-%m-%d").to_string();
    assert!(study.title.ends_with(&day), "{} names its day", study.title);
    let mut rename = update_basis(study_id, study.row_version, None);
    rename.title = Some("  Roulements pompes de transfert  ".into());
    let renamed = update_study(&f.db, rename).await.expect("rename");
    assert_eq!(renamed.title, "Roulements pompes de transfert");
}

/// L2-16: a decision always says why; its proposer edits it by recording the corrected decision,
/// the one it replaces being withdrawn with the reason; nobody else edits it, nor once decided.
#[tokio::test]
async fn a_decision_needs_a_justification_and_is_edited_by_its_proposer() {
    let f = setup().await;
    let study_id = scenario(&f).await;
    let blank = |justification: Option<&str>| CreateDecisionInput {
        study_id,
        title: "Contrôle d'alignement P-101".into(),
        action_kind: "one_off_wo".into(),
        equipment_id: Some(f.p101),
        pm_plan_id: None,
        proposed_interval_hours: None,
        wo_type_code: Some("corrective".into()),
        approver_id: None,
        fmeca_item_id: None,
        rcm_decision_id: None,
        justification: justification.map(str::to_string),
        planned_cost: None,
        failure_cost: None,
    };
    for missing in [None, Some("   ")] {
        assert_eq!(
            refusal_code(create_decision(&f.db, blank(missing), f.admin).await),
            "GATE_REL_DECISION_JUSTIFICATION_REQUIRED"
        );
    }
    let first = wo_decision(&f, study_id, None).await;
    let revise = |d: &crate::reliability::study::domain::StudyDecision, reason: &str| {
        crate::reliability::study::domain::ReviseDecisionInput {
            decision_id: d.id,
            expected_row_version: d.row_version,
            reason: reason.into(),
            decision: CreateDecisionInput {
                title: "Contrôle d'alignement et de jeu P-101".into(),
                ..blank(Some("Deux ruptures en six mois"))
            },
        }
    };
    use crate::reliability::study::decisions::revise_decision;
    assert_eq!(
        refusal_code(revise_decision(&f.db, revise(&first, " "), f.admin).await),
        "GATE_REL_DECISION_REVISE_REASON_REQUIRED"
    );
    assert_eq!(
        refusal_code(revise_decision(&f.db, revise(&first, "Titre précisé"), f.reviewer).await),
        "GATE_REL_DECISION_REVISE_NOT_PROPOSER"
    );
    let second = revise_decision(&f.db, revise(&first, "Titre précisé"), f.admin)
        .await
        .expect("revise");
    assert_eq!(second.status, "proposed");
    assert_eq!(second.title, "Contrôle d'alignement et de jeu P-101");
    assert_eq!(second.justification, "Deux ruptures en six mois");
    assert_eq!(decision_status(&f, first.id).await, "rejected");
    let replaced = crate::reliability::study::decisions::get_decision(&f.db, first.id)
        .await
        .expect("replaced");
    assert_eq!(replaced.decision_note.as_deref(), Some("Titre précisé"));
    assert_eq!(replaced.decided_by_id, Some(f.admin));
    // The replaced one cannot be edited again; a stale edit leaves a single proposal open.
    assert_eq!(
        refusal_code(revise_decision(&f.db, revise(&replaced, "Encore"), f.admin).await),
        "GATE_REL_DECISION_ALREADY_DECIDED"
    );
    let stale = crate::reliability::study::domain::ReviseDecisionInput {
        expected_row_version: second.row_version + 7,
        ..revise(&second, "Version périmée")
    };
    assert_eq!(
        refusal_code(revise_decision(&f.db, stale, f.admin).await),
        "DECISION_STALE"
    );
    let open = list_decisions(&f.db, study_id)
        .await
        .expect("list")
        .into_iter()
        .filter(|d| d.status == "proposed")
        .count();
    assert_eq!(open, 1, "a refused edit records nothing");
    let total = list_decisions(&f.db, study_id).await.expect("list").len();
    assert_eq!(total, 2, "the replaced decision and its correction only");
}

/// L2-21: a RAMS failure figure opens the OT list behind it. The list's RAMS filter reuses the
/// figure's own failure records (period, class, site, unplanned, in service), so it holds exactly
/// the work orders the figure counts; a ranking row adds its equipment.
#[tokio::test]
async fn rams_failure_figure_lists_the_work_orders_it_counts() {
    use crate::reliability::study::fleet_kpis::{fleet_kpis, FleetScope};
    use crate::wo::queries::{list_work_orders, WoListFilter, WoRamsFailureScope};

    let f = setup().await;
    let m = Some(f.mode_id);
    let w1 = wo_from_di(&f, "OT-R1", f.p101, "2025-03-01T00:00:00Z").await;
    let w2 = wo_from_di(&f, "OT-R2", f.p102, "2025-04-01T00:00:00Z").await;
    let w_old = wo_from_di(&f, "OT-R3", f.p101, "2024-01-01T00:00:00Z").await;
    let w_planned = wo_from_di(&f, "OT-R4", f.p101, "2025-05-01T00:00:00Z").await;
    failure(&f.db, "r1", f.p101, "2025-03-01T02:00:00Z", None, m, Some(w1), 1.0).await;
    failure(&f.db, "r2", f.p102, "2025-04-01T02:00:00Z", None, m, Some(w2), 1.0).await;
    failure(&f.db, "r3", f.p101, "2024-01-01T02:00:00Z", None, m, Some(w_old), 1.0).await;
    failure(
        &f.db,
        "r4",
        f.p101,
        "2025-05-01T02:00:00Z",
        None,
        m,
        Some(w_planned),
        1.0,
    )
    .await;
    exec(
        &f.db,
        "UPDATE failure_events SET is_planned = 1 WHERE entity_sync_id = 'st-fe-r4'",
    )
    .await;
    // A failure recorded without a work order counts in the figure but has no OT to list.
    failure(&f.db, "r5", f.p102, "2025-06-01T02:00:00Z", None, m, None, 1.0).await;

    let (start, end) = ("2025-02-01T00:00:00Z", "2025-12-31T00:00:00Z");
    let scope = FleetScope::new(start, end, Some(f.class_id), None).expect("scope");
    assert_eq!(fleet_kpis(&f.db, &scope).await.expect("kpis").failure_count, 3);

    let rams = WoRamsFailureScope {
        period_start: start.into(),
        period_end: end.into(),
        equipment_class_id: Some(f.class_id),
        org_node_id: None,
    };
    let listed = |equipment_id: Option<i64>| {
        let rams = rams.clone();
        let db = f.db.clone();
        async move {
            let page = list_work_orders(
                &db,
                WoListFilter {
                    rams_failures: Some(rams),
                    equipment_id,
                    limit: 50,
                    offset: 0,
                    ..Default::default()
                },
            )
            .await
            .expect("list");
            let mut ids: Vec<i64> = page.items.iter().map(|w| w.id).collect();
            ids.sort_unstable();
            (page.total, ids)
        }
    };
    let mut both = vec![w1, w2];
    both.sort_unstable();
    assert_eq!(
        listed(None).await,
        (2, both),
        "outside the period and planned stops are left out"
    );
    assert_eq!(
        listed(Some(f.p101)).await,
        (1, vec![w1]),
        "a ranking row adds its equipment"
    );
}

#[path = "decision_sync_tests.rs"]
mod decision_sync_tests;

/// RAMS G1: a validated study is frozen. Its settings and costs are refused until a person opens
/// the next revision as a draft; it can still be archived. Opening a revision adds 1.
#[tokio::test]
async fn validated_study_is_frozen_until_the_next_revision() {
    use crate::reliability::study::store::{get_study, open_next_revision};
    let f = setup().await;
    let id = life_fixture(&f).await;
    let study = get_study(&f.db, id).await.expect("study");
    assert_eq!(
        (study.revision_no, study.revision_state.as_str(), study.editable),
        (1, "draft", true)
    );
    // Draft: opening a revision changes nothing.
    let same = open_next_revision(&f.db, id, study.row_version).await.expect("draft");
    assert_eq!((same.revision_no, same.row_version), (1, study.row_version));

    exec(
        &f.db,
        &format!("UPDATE reliability_studies SET revision_state = 'validated' WHERE id = {id}"),
    )
    .await;
    let study = get_study(&f.db, id).await.expect("study");
    assert!(!study.editable);
    assert_eq!(
        refusal_code(update_study(&f.db, update_basis(id, study.row_version, Some("suspend"))).await),
        "STUDY_VALIDATED"
    );
    assert_eq!(
        refusal_code(
            save_costs(
                &f.db,
                SaveStudyCostsInput {
                    study_id: id,
                    expected_row_version: study.row_version,
                    planned_cost: 2_000.0,
                    failure_cost: 12_000.0,
                    currency_code: "dzd".into(),
                    save_as_class_default_for: None,
                },
                f.admin,
            )
            .await
        ),
        "STUDY_VALIDATED"
    );
    let fmeca = crate::reliability::study::fmeca::get_worksheet(&f.db, id)
        .await
        .expect("fmeca");
    assert!(!fmeca.editable);

    // The status alone can still change (archive, bring back).
    let mut archive = update_basis(id, study.row_version, None);
    archive.status = Some("archived".into());
    let archived = update_study(&f.db, archive).await.expect("archive a validated study");
    assert_eq!(archived.status, "archived");
    let mut back = update_basis(id, archived.row_version, None);
    back.status = Some("active".into());
    let study = update_study(&f.db, back).await.expect("bring it back");

    // Stale version refused; then the next revision opens as a draft.
    assert_eq!(
        refusal_code(open_next_revision(&f.db, id, study.row_version - 1).await),
        "STUDY_STALE"
    );
    let next = open_next_revision(&f.db, id, study.row_version)
        .await
        .expect("next revision");
    assert_eq!(
        (next.revision_no, next.revision_state.as_str(), next.editable),
        (2, "draft", true)
    );
    update_study(&f.db, update_basis(id, next.row_version, Some("suspend")))
        .await
        .expect("a draft can be changed again");
}

#[tokio::test]
async fn validation_freezes_the_report_and_keeps_every_revision() {
    use crate::reliability::study::revision::{
        get_revision, list_revisions, revision_matches_study, validate_study, MAX_VALIDATION_NOTE,
    };
    use crate::reliability::study::store::{get_study, open_next_revision};
    let f = setup().await;
    let id = life_fixture(&f).await;
    let study = get_study(&f.db, id).await.expect("study");

    assert_eq!(
        refusal_code(validate_study(&f.db, id, study.row_version - 1, None, f.admin).await),
        "STUDY_STALE"
    );
    let long = "x".repeat(MAX_VALIDATION_NOTE + 1);
    assert_eq!(
        refusal_code(validate_study(&f.db, id, study.row_version, Some(&long), f.admin).await),
        "STUDY_VALIDATION_NOTE_TOO_LONG"
    );
    let first = validate_study(&f.db, id, study.row_version, Some("  Revue annuelle  "), f.admin)
        .await
        .expect("validate revision 1");
    assert_eq!(
        (first.revision_no, first.validation_note.as_str()),
        (1, "Revue annuelle")
    );
    assert_eq!(first.digest_ok, Some(true));
    let validated = get_study(&f.db, id).await.expect("study");
    assert_eq!(
        (
            validated.revision_state.as_str(),
            validated.editable,
            validated.row_version
        ),
        ("validated", false, study.row_version + 1)
    );
    assert_eq!(
        refusal_code(validate_study(&f.db, id, validated.row_version, None, f.admin).await),
        "STUDY_NOT_DRAFT"
    );

    // The frozen report is the study as validated, with who validated it.
    let stored = get_revision(&f.db, first.id).await.expect("revision 1");
    assert_eq!(stored.revision.digest_ok, Some(true));
    let report: serde_json::Value = serde_json::from_str(&stored.report_json).expect("report json");
    assert_eq!(report["study"]["revision_state"], "validated");
    assert_eq!(report["study"]["editable"], false);
    // Stored in a synchronised row: no local id of this PC, labels kept.
    assert!(
        report["study"]["id"].as_str().is_some_and(|t| t.starts_with('#'))
            && report["study"].get("row_version").is_none()
    );
    assert!(report["study"]["title"].is_string());
    fn local_ids(v: &serde_json::Value, out: &mut Vec<String>) {
        match v {
            serde_json::Value::Object(m) => {
                for (k, x) in m {
                    if (k == "id" || k.ends_with("_id")) && x.is_number() {
                        out.push(k.clone());
                    }
                    local_ids(x, out);
                }
            }
            serde_json::Value::Array(a) => a.iter().for_each(|x| local_ids(x, out)),
            _ => {}
        }
    }
    let mut ids = Vec::new();
    local_ids(&report, &mut ids);
    assert!(ids.is_empty(), "local ids in the frozen report: {ids:?}");
    assert_eq!(
        revision_matches_study(&f.db, first.id).await.expect("check"),
        Some(true),
        "nothing changed since the validation"
    );
    assert_eq!(report["validation"]["content_version"], 1);
    let content = &report["validation"]["content"];
    assert!(
        content["reliability_studies"].as_object().is_some_and(|m| m.len() == 1)
            && content["reliability_study_assets"]
                .as_object()
                .is_some_and(|m| !m.is_empty()),
        "the study's own rows are frozen with the report: {content}"
    );
    assert!(
        content["reliability_studies"]
            .as_object()
            .and_then(|m| m.values().next())
            .is_some_and(|row| row.get("status").is_none() && row.get("title").is_some()),
        "the study status is not content, its title is"
    ); // A decision proposed on the validated study, and plant data the study only reads (a new
       // failure on its equipment), are not a change of the study.
    create_decision(
        &f.db,
        CreateDecisionInput {
            study_id: id,
            title: "Contrôle d'alignement P-101".into(),
            action_kind: "one_off_wo".into(),
            equipment_id: Some(f.p101),
            pm_plan_id: None,
            proposed_interval_hours: None,
            wo_type_code: Some("corrective".into()),
            approver_id: None,
            fmeca_item_id: None,
            rcm_decision_id: None,
            justification: Some("Taux de défaillance relevé par l'étude".into()),
            planned_cost: None,
            failure_cost: None,
        },
        f.admin,
    )
    .await
    .expect("decision on a validated study");
    failure(
        &f.db,
        "after-validation",
        f.p101,
        "2025-07-01T00:00:00Z",
        None,
        Some(f.mode_id),
        None,
        4.0,
    )
    .await;
    assert_eq!(
        revision_matches_study(&f.db, first.id).await.expect("check"),
        Some(true),
        "decisions and plant data are not the study's content"
    );
    // Archiving does not change the analysis; a change by a PC without the lock does.
    exec(
        &f.db,
        &format!("UPDATE reliability_studies SET status = 'archived' WHERE id = {id}"),
    )
    .await;
    assert_eq!(
        revision_matches_study(&f.db, first.id).await.expect("check"),
        Some(true)
    );
    exec(
        &f.db,
        &format!("UPDATE reliability_studies SET status = 'active', title = 'Changé ailleurs' WHERE id = {id}"),
    )
    .await;
    assert_eq!(
        revision_matches_study(&f.db, first.id).await.expect("check"),
        Some(false)
    );
    let validated = get_study(&f.db, id).await.expect("study");
    assert_eq!(report["validation"]["revision_no"], 1);
    assert_eq!(report["validation"]["note"], "Revue annuelle");
    assert!(report["validation"]["validated_by_name"].is_string());

    // Revision 2 is validated in its turn; revision 1 stays as it was signed.
    let next = open_next_revision(&f.db, id, validated.row_version)
        .await
        .expect("next revision");
    update_study(&f.db, update_basis(id, next.row_version, Some("suspend")))
        .await
        .expect("change the draft");
    let draft = get_study(&f.db, id).await.expect("study");
    let second = validate_study(&f.db, id, draft.row_version, None, f.admin)
        .await
        .expect("validate revision 2");
    assert_eq!(second.revision_no, 2);
    let list = list_revisions(&f.db, id).await.expect("revisions");
    assert_eq!(list.iter().map(|r| r.revision_no).collect::<Vec<_>>(), vec![2, 1]);
    assert!(
        list.iter().all(|r| r.digest_ok.is_none()),
        "lists do not load the reports"
    );
    assert_eq!(
        revision_matches_study(&f.db, first.id).await.expect("check"),
        None,
        "the study moved to revision 2"
    );
    let again = get_revision(&f.db, first.id).await.expect("revision 1 again");
    assert_eq!(again.report_json, stored.report_json);

    // A stored report changed afterwards no longer matches its digest.
    exec(
        &f.db,
        &format!(
            "UPDATE reliability_study_revisions SET report_json = report_json || ' ' WHERE id = {}",
            first.id
        ),
    )
    .await;
    assert_eq!(
        get_revision(&f.db, first.id)
            .await
            .expect("tampered")
            .revision
            .digest_ok,
        Some(false)
    );
}

/// RAMS G2: the study report carries every section; a section the data cannot support is listed
/// as a refusal instead of failing the report; the frozen JSON matches its SHA-256.
#[tokio::test]
async fn study_report_lists_sections_and_refusals() {
    use crate::reliability::study::report::{digest_of, freeze, study_report, SECTION_LIFE};
    let f = setup().await;
    let id = life_fixture(&f).await;
    let report = study_report(&f.db, id).await.expect("report");
    assert_eq!(report.study.id, id);
    assert!(
        report.life.is_some() && report.diagnostics.is_some(),
        "life fixture is fitted"
    );
    assert!(report.fmeca.is_some() && report.rcm.is_some() && report.system.is_some());
    assert!(report.refusals.is_empty(), "{:?}", report.refusals);
    let (json, digest) = freeze(&report).expect("freeze");
    assert_eq!(digest, digest_of(&json));
    assert_eq!(digest.len(), 64);

    // No failure at all on the equipment: no fit, nothing refused, the report still comes.
    let empty = create_study(
        &f.db,
        CreateStudyInput {
            title: None,
            equipment_ids: vec![f.p102],
            period_start: "2025-01-02T00:00:00Z".into(),
            period_end: "2025-06-01T00:00:00Z".into(),
            failure_mode_id: None,
            accept_mixed_classes: false,
            method: None,
        },
        f.admin,
    )
    .await
    .expect("study");
    let report = study_report(&f.db, empty.id)
        .await
        .expect("report of a study without data");
    assert!(
        report.life.as_ref().is_some_and(|l| l.fit.is_none()),
        "no fit without failures"
    );
    assert!(report.diagnostics.as_ref().is_some_and(|d| d.goodness_of_fit.is_none()));
    assert!(report.refusals.iter().all(|r| r.section != SECTION_LIFE));
}

#[tokio::test]
async fn sif_layout_is_stored_beside_the_function_and_never_changes_the_result() {
    use crate::reliability::sil::{ArchitectureRoute, DemandMode, SifInput, SifSubsystemInput};
    use crate::reliability::study::sif::{save_study_sif, SaveStudySifInput};
    let f = setup().await;
    let id = life_fixture(&f).await;
    let input = SifInput {
        demand_mode: DemandMode::Low,
        mission_time_hours: 87_600.0,
        route: ArchitectureRoute::Route1h,
        route_2h_data_confirmed: false,
        target_sil: Some(2),
        subsystems: vec![SifSubsystemInput {
            name: "Transmetteurs de pression".into(),
            voting_m: 1,
            channels_n: 2,
            lambda_d_per_hour: 1e-6,
            diagnostic_coverage: 0.6,
            lambda_s_per_hour: Some(1e-6),
            beta: 0.05,
            beta_d: 0.02,
            proof_test_interval_hours: 8_760.0,
            first_test_hours: None,
            proof_test_coverage: 0.9,
            test_duration_hours: 2.0,
            available_during_test: false,
            mrt_hours: 8.0,
            mttr_hours: 8.0,
            element_type: Some(crate::reliability::sil::ElementType::TypeA),
            systematic_capability: Some(2),
        }],
    };
    let save = |workspace: Option<serde_json::Value>| {
        save_study_sif(
            &f.db,
            SaveStudySifInput {
                study_id: id,
                sif: Some(input.clone()),
                workspace,
            },
        )
    };
    let plain = save(None).await.expect("save").sif.expect("sif");
    assert!(plain.workspace.is_none());
    let layout = serde_json::json!({ "version": 1, "positions": { "a": { "x": 1, "y": 2 } } });
    let with_layout = save(Some(layout.clone())).await.expect("save").sif.expect("sif");
    assert_eq!(with_layout.workspace, Some(layout.clone()));
    // The layout never changes the result.
    assert_eq!(with_layout.result.pfd_avg, plain.result.pfd_avg);
    assert_eq!(with_layout.result.achieved_sil, plain.result.achieved_sil);
    // A save without a layout keeps the stored one; a new layout replaces it.
    let kept = save(None).await.expect("save").sif.expect("sif");
    assert_eq!(kept.workspace, Some(layout.clone()));
    let newer = serde_json::json!({ "version": 1, "positions": { "a": { "x": 9, "y": 9 } } });
    let replaced = save(Some(newer.clone())).await.expect("save").sif.expect("sif");
    assert_eq!(replaced.workspace, Some(newer));
    // Not an object, or too large: refused, and nothing is written.
    for bad in [
        serde_json::json!("text"),
        serde_json::json!({ "pad": "x".repeat(70 * 1024) }),
    ] {
        assert_eq!(refusal_code(save(Some(bad)).await), "AVAILABILITY_WORKSPACE_INVALID");
    }
    let after = crate::reliability::study::system_model::get_system_model(&f.db, id)
        .await
        .expect("model")
        .sif
        .expect("sif");
    assert_eq!(after.workspace, replaced.workspace);
}

#[tokio::test]
async fn sif_is_saved_with_the_study_and_frozen_with_validation() {
    use crate::reliability::sil::{ArchitectureRoute, DemandMode, SifInput, SifSubsystemInput};
    use crate::reliability::study::sif::{save_study_sif, SaveStudySifInput};
    use crate::reliability::study::system_model::get_system_model;
    let f = setup().await;
    let id = life_fixture(&f).await;
    assert!(get_system_model(&f.db, id).await.expect("model").sif.is_none());
    let input = SifInput {
        demand_mode: DemandMode::Low,
        mission_time_hours: 87_600.0,
        route: ArchitectureRoute::Route1h,
        route_2h_data_confirmed: false,
        target_sil: Some(2),
        subsystems: vec![SifSubsystemInput {
            name: "Transmetteurs de pression".into(),
            voting_m: 1,
            channels_n: 2,
            lambda_d_per_hour: 1e-6,
            diagnostic_coverage: 0.6,
            lambda_s_per_hour: Some(1e-6),
            beta: 0.05,
            beta_d: 0.02,
            proof_test_interval_hours: 8_760.0,
            first_test_hours: None,
            proof_test_coverage: 0.9,
            test_duration_hours: 2.0,
            available_during_test: false,
            mrt_hours: 8.0,
            mttr_hours: 8.0,
            element_type: Some(crate::reliability::sil::ElementType::TypeA),
            systematic_capability: Some(2),
        }],
    };
    let saved = save_study_sif(
        &f.db,
        SaveStudySifInput {
            study_id: id,
            sif: Some(input.clone()),
            workspace: None,
        },
    )
    .await
    .expect("save");
    let sif = saved.sif.expect("saved SIF");
    assert_eq!(sif.input, input);
    // Compared through the same JSON text the stored copy was read from (a 17-digit float can
    // parse back one unit in the last place off).
    let expected = crate::reliability::sil::evaluate_sif(&input).expect("evaluate");
    let expected: crate::reliability::sil::SifResult =
        serde_json::from_str(&serde_json::to_string(&expected).expect("json")).expect("parse");
    assert_eq!(sif.result.pfd_avg, expected.pfd_avg);
    assert_eq!(sif.result.achieved_sil, expected.achieved_sil);
    // Read back as stored, not recomputed.
    let again = get_system_model(&f.db, id).await.expect("model").sif.expect("sif");
    assert_eq!(again, sif);

    // An invalid function writes nothing.
    let mut bad = input.clone();
    bad.subsystems[0].proof_test_interval_hours = 0.5;
    assert_eq!(
        refusal_code(
            save_study_sif(
                &f.db,
                SaveStudySifInput {
                    study_id: id,
                    sif: Some(bad),
                    workspace: None,
                },
            )
            .await
        ),
        "GATE_REL_SIL_TEST_INTERVAL"
    );
    assert_eq!(get_system_model(&f.db, id).await.expect("model").sif, Some(sif.clone()));

    // A validated study refuses the change and keeps the saved SIF.
    exec(
        &f.db,
        &format!("UPDATE reliability_studies SET revision_state = 'validated' WHERE id = {id}"),
    )
    .await;
    assert_eq!(
        refusal_code(
            save_study_sif(
                &f.db,
                SaveStudySifInput {
                    study_id: id,
                    sif: None,
                    workspace: None,
                },
            )
            .await
        ),
        "STUDY_VALIDATED"
    );
    exec(
        &f.db,
        &format!("UPDATE reliability_studies SET revision_state = 'draft' WHERE id = {id}"),
    )
    .await;
    // Taking it off the study.
    let cleared = save_study_sif(
        &f.db,
        SaveStudySifInput {
            study_id: id,
            sif: None,
            workspace: None,
        },
    )
    .await
    .expect("clear");
    assert!(cleared.sif.is_none());
    // A stored text this version does not read is shown as no SIF.
    exec(
        &f.db,
        &format!("UPDATE reliability_studies SET sif_json = '{{\"spec_version\":99}}' WHERE id = {id}"),
    )
    .await;
    assert!(get_system_model(&f.db, id).await.expect("model").sif.is_none());
}
