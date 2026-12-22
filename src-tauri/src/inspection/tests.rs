//! Inspection rounds: thresholds, evidence rules, automatic anomalies, round lifecycle,
//! runner view and the visible offline queue (PRD §6.25, Phase 6.2); recurring schedules,
//! module figures, anomaly follow-up and checkpoint history (Phase 6.3).

use sea_orm::{ConnectionTrait, DatabaseConnection, DbBackend, Statement};

use crate::errors::AppError;
use crate::inspection::domain::{
    AddInspectionPhotoInput, CreateInspectionTemplateInput, GenerateInspectionRoundsInput, InspectionAnomalyRowFilter,
    InspectionCheckpoint, InspectionCheckpointDraft, InspectionKpisInput, InspectionRound, InspectionRoundActionInput,
    InspectionRoundSummaryFilter, PublishInspectionTemplateVersionInput, RecordInspectionResultInput,
    SaveInspectionScheduleInput, ScheduleInspectionRoundInput,
};
use crate::inspection::results::{eval_numeric_status, record_inspection_result};
use crate::inspection::{insights, queries, routing, runner, scheduling};
use crate::sync::row_state::{row_sync_states, ROW_SYNC_ERROR, ROW_SYNC_SYNCED, ROW_SYNC_WAITING};

async fn setup() -> DatabaseConnection {
    let db = crate::db::test_db::seeded().await;
    for sql in [
        "INSERT OR IGNORE INTO org_structure_models (id, entity_sync_id, version_number, status, created_at, updated_at) \
         VALUES (1, 'insp-test-model', 1, 'active', datetime('now'), datetime('now'))",
        "INSERT OR IGNORE INTO org_node_types (id, entity_sync_id, structure_model_id, code, label, is_active, \
         created_at, updated_at) VALUES (1, 'insp-test-type', 1, 'SITE', 'Site', 1, datetime('now'), datetime('now'))",
        "INSERT OR IGNORE INTO org_nodes (id, entity_sync_id, code, name, node_type_id, status, created_at, \
         updated_at, structure_model_id) VALUES (1, 'insp-test-node', 'SITE-INS', 'Site', 1, 'active', \
         datetime('now'), datetime('now'), 1)",
        "INSERT INTO equipment (entity_sync_id, asset_id_code, name, lifecycle_status, installed_at_node_id, \
         created_at, updated_at) VALUES ('insp-eq-1', 'PMP-101', 'Feed pump 101', 'active_in_service', 1, \
         datetime('now'), datetime('now'))",
        "INSERT INTO personnel (employee_code, full_name, availability_status) VALUES ('T-001', 'Amina Tech', 'available')",
    ] {
        db.execute(Statement::from_string(DbBackend::Sqlite, sql.to_string()))
            .await
            .expect("fixture");
    }
    db
}

async fn scalar_i64(db: &DatabaseConnection, sql: &str) -> i64 {
    db.query_one(Statement::from_string(DbBackend::Sqlite, sql.to_string()))
        .await
        .expect("query")
        .expect("row")
        .try_get_by_index::<i64>(0)
        .expect("i64")
}

async fn technician(db: &DatabaseConnection) -> i64 {
    scalar_i64(db, "SELECT id FROM personnel WHERE employee_code = 'T-001'").await
}

async fn admin_user(db: &DatabaseConnection) -> i64 {
    scalar_i64(db, "SELECT id FROM user_accounts WHERE username = 'admin'").await
}

fn draft(seq: i64, code: &str, check_type: &str) -> InspectionCheckpointDraft {
    InspectionCheckpointDraft {
        sequence_order: seq,
        asset_id: None,
        component_id: None,
        checkpoint_code: code.into(),
        description: None,
        check_type: check_type.into(),
        measurement_unit_id: None,
        normal_min: None,
        normal_max: None,
        warning_min: None,
        warning_max: None,
        requires_photo: None,
        requires_comment_on_exception: None,
    }
}

fn numeric(
    seq: i64,
    code: &str,
    n: (Option<f64>, Option<f64>),
    w: (Option<f64>, Option<f64>),
) -> InspectionCheckpointDraft {
    InspectionCheckpointDraft {
        normal_min: n.0,
        normal_max: n.1,
        warning_min: w.0,
        warning_max: w.1,
        ..draft(seq, code, "numeric")
    }
}

fn cp_from(d: &InspectionCheckpointDraft) -> InspectionCheckpoint {
    InspectionCheckpoint {
        id: 1,
        entity_sync_id: "cp".into(),
        template_version_id: 1,
        sequence_order: d.sequence_order,
        asset_id: None,
        component_id: None,
        checkpoint_code: d.checkpoint_code.clone(),
        description: None,
        check_type: d.check_type.clone(),
        measurement_unit_id: d.measurement_unit_id,
        measurement_unit: None,
        normal_min: d.normal_min,
        normal_max: d.normal_max,
        warning_min: d.warning_min,
        warning_max: d.warning_max,
        requires_photo: false,
        requires_comment_on_exception: false,
        row_version: 1,
    }
}

/// Template with: bearing temperature (≤ 70 normal, ≤ 85 warning, comment on exception), a
/// visual pass/fail with a mandatory photo, and a boolean guard check. Returns the round.
async fn scheduled_round(db: &DatabaseConnection) -> InspectionRound {
    let asset = scalar_i64(db, "SELECT id FROM equipment WHERE asset_id_code = 'PMP-101'").await;
    let mut temp = numeric(1, "TEMP-BRG", (None, Some(70.0)), (None, Some(85.0)));
    temp.asset_id = Some(asset);
    temp.description = Some("Bearing temperature, drive end".into());
    temp.requires_comment_on_exception = Some(true);
    let mut visual = draft(2, "VIS-LEAK", "pass_fail");
    visual.requires_photo = Some(true);
    let (template, _, _) = queries::create_inspection_template(
        db,
        CreateInspectionTemplateInput {
            code: "RND-PUMPS".into(),
            name: "Pump house round".into(),
            org_scope_id: None,
            route_scope: None,
            estimated_duration_minutes: Some(20),
            is_active: Some(true),
            checkpoints: vec![temp, visual, draft(3, "GUARD", "boolean")],
        },
    )
    .await
    .expect("create template");
    queries::schedule_inspection_round(
        db,
        ScheduleInspectionRoundInput {
            template_id: template.id,
            scheduled_at: Some("2026-10-12T06:00:00Z".into()),
            assigned_to_id: Some(technician(db).await),
            explicit_template_version_id: None,
            assigned_team_id: None,
        },
    )
    .await
    .expect("schedule")
}

async fn checkpoint_id(db: &DatabaseConnection, code: &str) -> i64 {
    scalar_i64(
        db,
        &format!("SELECT id FROM inspection_checkpoints WHERE checkpoint_code = '{code}'"),
    )
    .await
}

fn record(round_id: i64, checkpoint_id: i64) -> RecordInspectionResultInput {
    RecordInspectionResultInput {
        round_id,
        checkpoint_id,
        result_status: None,
        numeric_value: None,
        text_value: None,
        boolean_value: None,
        comment: None,
        expected_row_version: None,
    }
}

fn assert_validation<T: std::fmt::Debug>(res: Result<T, AppError>, needle: &str) {
    match res {
        Err(AppError::ValidationFailed(msgs)) => assert!(
            msgs.iter().any(|m| m.contains(needle)),
            "expected {needle:?} in {msgs:?}"
        ),
        other => panic!("expected ValidationFailed({needle:?}), got {other:?}"),
    }
}

async fn round(db: &DatabaseConnection, id: i64) -> InspectionRound {
    queries::get_inspection_round_by_id(db, id)
        .await
        .expect("load")
        .expect("round")
}

fn action(r: &InspectionRound) -> InspectionRoundActionInput {
    InspectionRoundActionInput {
        round_id: r.id,
        expected_row_version: r.row_version,
        note: None,
    }
}

async fn open_anomaly(db: &DatabaseConnection, where_clause: &str) -> (i64, i64) {
    let row = db
        .query_one(Statement::from_string(
            DbBackend::Sqlite,
            format!(
                "SELECT id, row_version FROM inspection_anomalies WHERE {where_clause} AND resolution_status = 'open'"
            ),
        ))
        .await
        .expect("query")
        .expect("open anomaly");
    (
        row.try_get("", "id").expect("id"),
        row.try_get("", "row_version").expect("rv"),
    )
}

// ── Thresholds ─────────────────────────────────────────────────────────────────────────

#[test]
fn numeric_bands_two_sided_and_one_sided() {
    let two = cp_from(&numeric(1, "P", (Some(2.0), Some(4.0)), (Some(1.0), Some(5.0))));
    assert_eq!(eval_numeric_status(3.0, &two), "pass");
    assert_eq!(eval_numeric_status(4.5, &two), "warning");
    assert_eq!(eval_numeric_status(0.5, &two), "fail");
    assert_eq!(eval_numeric_status(5.0, &two), "warning", "band edges are inclusive");

    // "≤ 70 °C, warning up to 85 °C": one-sided limits were ignored before (always pass).
    let upper = cp_from(&numeric(1, "T", (None, Some(70.0)), (None, Some(85.0))));
    assert_eq!(eval_numeric_status(65.0, &upper), "pass");
    assert_eq!(eval_numeric_status(80.0, &upper), "warning");
    assert_eq!(eval_numeric_status(90.0, &upper), "fail");

    let normal_only = cp_from(&numeric(1, "N", (Some(10.0), None), (None, None)));
    assert_eq!(eval_numeric_status(9.0, &normal_only), "warning");

    let plain = cp_from(&numeric(1, "M", (None, None), (None, None)));
    assert_eq!(eval_numeric_status(1e6, &plain), "pass", "a plain measurement");
}

#[tokio::test]
async fn template_limits_are_validated() {
    let db = setup().await;
    let make = |cp: InspectionCheckpointDraft| CreateInspectionTemplateInput {
        code: format!("T-{}", cp.checkpoint_code),
        name: "Bad".into(),
        org_scope_id: None,
        route_scope: None,
        estimated_duration_minutes: None,
        is_active: None,
        checkpoints: vec![cp],
    };
    let inverted = numeric(1, "INV", (Some(5.0), Some(1.0)), (None, None));
    assert_validation(
        queries::create_inspection_template(&db, make(inverted)).await,
        "greater than",
    );
    let narrow_warning = numeric(1, "NW", (Some(0.0), Some(10.0)), (Some(1.0), Some(12.0)));
    assert_validation(
        queries::create_inspection_template(&db, make(narrow_warning)).await,
        "must contain the normal band",
    );
    let mut limits_on_bool = draft(1, "BOOL", "boolean");
    limits_on_bool.normal_max = Some(1.0);
    assert_validation(
        queries::create_inspection_template(&db, make(limits_on_bool)).await,
        "only allowed on numeric",
    );
}

#[tokio::test]
async fn invalid_escalation_rules_are_rejected_at_publish() {
    let db = setup().await;
    let r = scheduled_round(&db).await;
    let template = queries::list_inspection_templates(&db)
        .await
        .expect("list")
        .into_iter()
        .find(|t| t.id == r.template_id)
        .expect("template");
    let res = queries::publish_inspection_template_version(
        &db,
        PublishInspectionTemplateVersionInput {
            template_id: template.id,
            expected_row_version: template.row_version,
            effective_from: None,
            requires_review: None,
            tolerance_rules_json: None,
            escalation_rules_json: Some(r#"{"anomaly_on":["broken"]}"#.into()),
            checkpoints: vec![draft(1, "X", "pass_fail")],
        },
    )
    .await;
    assert_validation(res, "unknown result status");
}

// ── Results and automatic anomalies ──────────────────────────────────────────────────────

#[tokio::test]
async fn first_result_starts_the_round_and_breach_creates_one_anomaly() {
    let db = setup().await;
    let r = scheduled_round(&db).await;
    let tech = technician(&db).await;
    let temp = checkpoint_id(&db, "TEMP-BRG").await;

    let res = record_inspection_result(
        &db,
        RecordInspectionResultInput {
            numeric_value: Some(90.0),
            comment: Some("Hot to the touch".into()),
            ..record(r.id, temp)
        },
        tech,
    )
    .await
    .expect("record");
    assert_eq!(res.result_status, "fail");
    let started = round(&db, r.id).await;
    assert_eq!(started.status, "in_progress");
    assert!(started.started_at.is_some());

    // Re-recording a failing value refreshes the anomaly, never duplicates it.
    record_inspection_result(
        &db,
        RecordInspectionResultInput {
            numeric_value: Some(91.0),
            comment: Some("Still hot".into()),
            ..record(r.id, temp)
        },
        tech,
    )
    .await
    .expect("re-record");
    let open = scalar_i64(
        &db,
        &format!(
            "SELECT COUNT(*) FROM inspection_anomalies WHERE result_id = {} AND anomaly_type = 'threshold_breach' \
             AND resolution_status = 'open'",
            res.id
        ),
    )
    .await;
    assert_eq!(open, 1);
}

#[tokio::test]
async fn corrected_reading_cancels_the_open_anomaly_but_keeps_decided_ones() {
    let db = setup().await;
    let r = scheduled_round(&db).await;
    let tech = technician(&db).await;
    let temp = checkpoint_id(&db, "TEMP-BRG").await;
    let fail = RecordInspectionResultInput {
        numeric_value: Some(95.0),
        comment: Some("Reading".into()),
        ..record(r.id, temp)
    };
    let res = record_inspection_result(&db, fail.clone(), tech).await.expect("fail");

    // Typo corrected: the open, unrouted anomaly is cancelled (kept for history, not deleted).
    record_inspection_result(
        &db,
        RecordInspectionResultInput {
            numeric_value: Some(60.0),
            ..record(r.id, temp)
        },
        tech,
    )
    .await
    .expect("pass");
    let cancelled = scalar_i64(
        &db,
        &format!(
            "SELECT COUNT(*) FROM inspection_anomalies WHERE result_id = {} AND resolution_status = 'cancelled'",
            res.id
        ),
    )
    .await;
    assert_eq!(cancelled, 1);

    // Failing again creates a new anomaly; once deferred (a decision was taken), a later
    // reading neither deletes nor duplicates it.
    record_inspection_result(&db, fail.clone(), tech)
        .await
        .expect("fail again");
    let (anomaly_id, rv) = open_anomaly(&db, &format!("result_id = {}", res.id)).await;
    routing::defer_inspection_anomaly(&db, anomaly_id, rv)
        .await
        .expect("defer");
    record_inspection_result(&db, fail, tech).await.expect("fail once more");
    let total = scalar_i64(
        &db,
        &format!("SELECT COUNT(*) FROM inspection_anomalies WHERE result_id = {}", res.id),
    )
    .await;
    assert_eq!(total, 2, "cancelled + deferred, no duplicate");
    let deferred = scalar_i64(
        &db,
        &format!(
            "SELECT COUNT(*) FROM inspection_anomalies WHERE id = {anomaly_id} AND resolution_status = 'deferred'"
        ),
    )
    .await;
    assert_eq!(deferred, 1);
}

#[tokio::test]
async fn not_performed_checks_need_a_reason_and_exceptions_need_a_comment() {
    let db = setup().await;
    let r = scheduled_round(&db).await;
    let tech = technician(&db).await;
    let visual = checkpoint_id(&db, "VIS-LEAK").await;
    let temp = checkpoint_id(&db, "TEMP-BRG").await;
    assert_validation(
        record_inspection_result(
            &db,
            RecordInspectionResultInput {
                result_status: Some("not_accessible".into()),
                ..record(r.id, visual)
            },
            tech,
        )
        .await,
        "reason",
    );
    assert_validation(
        record_inspection_result(
            &db,
            RecordInspectionResultInput {
                numeric_value: Some(80.0),
                ..record(r.id, temp)
            },
            tech,
        )
        .await,
        "comment or evidence required",
    );
}

// ── Round lifecycle ──────────────────────────────────────────────────────────────────────

#[tokio::test]
async fn complete_requires_every_answer_and_photo_then_review_requires_decisions() {
    let db = setup().await;
    let r = scheduled_round(&db).await;
    let tech = technician(&db).await;
    let started = runner::start_inspection_round(&db, action(&r)).await.expect("start");
    assert_eq!(started.round.status, "in_progress");

    let temp = checkpoint_id(&db, "TEMP-BRG").await;
    let visual = checkpoint_id(&db, "VIS-LEAK").await;
    let guard = checkpoint_id(&db, "GUARD").await;

    record_inspection_result(
        &db,
        RecordInspectionResultInput {
            numeric_value: Some(78.0),
            comment: Some("Slightly warm".into()),
            ..record(r.id, temp)
        },
        tech,
    )
    .await
    .expect("temp");
    let current = round(&db, r.id).await;
    assert_validation(
        runner::complete_inspection_round(&db, action(&current)).await,
        "unanswered checkpoints",
    );

    let visual_res = record_inspection_result(
        &db,
        RecordInspectionResultInput {
            result_status: Some("pass".into()),
            ..record(r.id, visual)
        },
        tech,
    )
    .await
    .expect("visual");
    record_inspection_result(
        &db,
        RecordInspectionResultInput {
            boolean_value: Some(true),
            ..record(r.id, guard)
        },
        tech,
    )
    .await
    .expect("guard");

    // The mandatory photo of VIS-LEAK is still missing.
    let view = runner::get_inspection_round_runner(&db, r.id).await.expect("runner");
    let vis = view
        .checkpoints
        .iter()
        .find(|c| c.checkpoint.checkpoint_code == "VIS-LEAK")
        .expect("vis");
    assert_eq!(vis.missing, vec![runner::MISSING_PHOTO.to_string()]);
    assert_eq!(vis.open_anomalies.len(), 1, "missing-photo anomaly");
    let current = round(&db, r.id).await;
    assert_validation(
        runner::complete_inspection_round(&db, action(&current)).await,
        "VIS-LEAK: photo",
    );

    let dir = tempfile::tempdir().expect("tempdir");
    let ev = runner::add_inspection_photo_evidence(
        &db,
        dir.path(),
        AddInspectionPhotoInput {
            result_id: visual_res.id,
            file_name: "leak.jpg".into(),
            mime_type: "image/jpeg".into(),
            file_bytes: vec![0xFF, 0xD8, 0xFF, 0xE0, 1, 2, 3],
        },
    )
    .await
    .expect("photo");
    assert!(dir.path().join(&ev.file_path_or_value).exists(), "file written");
    let media = scalar_i64(
        &db,
        &format!(
            "SELECT COUNT(*) FROM media_attachments WHERE parent_entity_type = 'inspection_evidence' \
             AND parent_entity_sync_id = '{}'",
            ev.entity_sync_id
        ),
    )
    .await;
    assert_eq!(media, 1, "media row so the file syncs");

    let current = round(&db, r.id).await;
    let done = runner::complete_inspection_round(&db, action(&current))
        .await
        .expect("complete");
    assert_eq!(done.round.status, "completed_with_findings", "TEMP-BRG is a warning");
    assert_eq!(done.round.completion_percentage, Some(100.0));
    assert!(done.round.completed_at.is_some());

    // Results are frozen once the round is completed.
    assert_validation(
        record_inspection_result(
            &db,
            RecordInspectionResultInput {
                boolean_value: Some(false),
                ..record(r.id, guard)
            },
            tech,
        )
        .await,
        "can no longer be recorded",
    );

    // Review is refused while the threshold anomaly has no decision.
    let current = round(&db, r.id).await;
    let admin = admin_user(&db).await;
    assert_validation(
        runner::review_inspection_round(&db, action(&current), admin).await,
        "still need a decision",
    );
    let (id, rv) = open_anomaly(&db, &format!("round_id = {}", r.id)).await;
    routing::defer_inspection_anomaly(&db, id, rv).await.expect("defer");
    let current = round(&db, r.id).await;
    let reviewed = runner::review_inspection_round(
        &db,
        InspectionRoundActionInput {
            note: Some("Bearing to be checked at next stop".into()),
            ..action(&current)
        },
        admin,
    )
    .await
    .expect("review");
    assert_eq!(reviewed.round.status, "reviewed");
    assert_eq!(reviewed.round.reviewed_by_id, Some(admin));
    assert!(reviewed.reviewed_by_name.is_some());
}

#[tokio::test]
async fn not_accessible_is_a_finding_and_lowers_completion() {
    let db = setup().await;
    let r = scheduled_round(&db).await;
    let tech = technician(&db).await;
    let temp = checkpoint_id(&db, "TEMP-BRG").await;
    let visual = checkpoint_id(&db, "VIS-LEAK").await;
    let guard = checkpoint_id(&db, "GUARD").await;
    record_inspection_result(
        &db,
        RecordInspectionResultInput {
            numeric_value: Some(50.0),
            ..record(r.id, temp)
        },
        tech,
    )
    .await
    .expect("temp");
    let vis = record_inspection_result(
        &db,
        RecordInspectionResultInput {
            result_status: Some("not_accessible".into()),
            comment: Some("Area fenced off".into()),
            ..record(r.id, visual)
        },
        tech,
    )
    .await
    .expect("visual");
    let dir = tempfile::tempdir().expect("tempdir");
    runner::add_inspection_photo_evidence(
        &db,
        dir.path(),
        AddInspectionPhotoInput {
            result_id: vis.id,
            file_name: "fence.png".into(),
            mime_type: "image/png".into(),
            file_bytes: vec![0x89, b'P', b'N', b'G'],
        },
    )
    .await
    .expect("photo");
    record_inspection_result(
        &db,
        RecordInspectionResultInput {
            boolean_value: Some(true),
            ..record(r.id, guard)
        },
        tech,
    )
    .await
    .expect("guard");
    let current = round(&db, r.id).await;
    let done = runner::complete_inspection_round(&db, action(&current))
        .await
        .expect("complete");
    assert_eq!(done.round.status, "completed_with_findings");
    let pct = done.round.completion_percentage.expect("pct");
    assert!((pct - 200.0 / 3.0).abs() < 1e-9, "{pct}");
}

#[tokio::test]
async fn photo_evidence_rejects_wrong_types_and_bad_names() {
    let db = setup().await;
    let r = scheduled_round(&db).await;
    let tech = technician(&db).await;
    let guard = checkpoint_id(&db, "GUARD").await;
    let res = record_inspection_result(
        &db,
        RecordInspectionResultInput {
            boolean_value: Some(true),
            ..record(r.id, guard)
        },
        tech,
    )
    .await
    .expect("guard");
    let dir = tempfile::tempdir().expect("tempdir");
    let photo = |mime: &str, name: &str| AddInspectionPhotoInput {
        result_id: res.id,
        file_name: name.into(),
        mime_type: mime.into(),
        file_bytes: vec![1, 2, 3],
    };
    assert_validation(
        runner::add_inspection_photo_evidence(&db, dir.path(), photo("application/pdf", "x.pdf")).await,
        "Unsupported photo type",
    );
    // A path is reduced to its file name: nothing is written outside the evidence folder.
    let ev = runner::add_inspection_photo_evidence(&db, dir.path(), photo("image/jpeg", "../../evil.jpg"))
        .await
        .expect("sanitised name");
    assert!(ev.file_path_or_value.starts_with("inspection_evidence/"));
    assert!(!ev.file_path_or_value.contains(".."));
}

// ── Runner view and offline queue ────────────────────────────────────────────────────────

#[tokio::test]
async fn runner_view_resolves_labels_and_summary_counts() {
    let db = setup().await;
    let r = scheduled_round(&db).await;
    let tech = technician(&db).await;
    let temp = checkpoint_id(&db, "TEMP-BRG").await;
    record_inspection_result(
        &db,
        RecordInspectionResultInput {
            numeric_value: Some(99.0),
            comment: Some("Smoke".into()),
            ..record(r.id, temp)
        },
        tech,
    )
    .await
    .expect("temp");

    let view = runner::get_inspection_round_runner(&db, r.id).await.expect("runner");
    assert_eq!(view.summary.template_name, "Pump house round");
    assert_eq!(view.summary.assigned_to_name.as_deref(), Some("Amina Tech"));
    assert_eq!(view.summary.checkpoint_count, 3);
    assert_eq!(view.summary.recorded_count, 1);
    assert_eq!(view.summary.exception_count, 1);
    assert_eq!(view.summary.open_anomaly_count, 1);
    let t = &view.checkpoints[0];
    assert_eq!(t.asset_code.as_deref(), Some("PMP-101"));
    assert_eq!(t.asset_name.as_deref(), Some("Feed pump 101"));
    assert_eq!(
        t.checkpoint.description.as_deref(),
        Some("Bearing temperature, drive end")
    );
    assert!(t.missing.is_empty());
    assert_eq!(view.checkpoints[1].sync_state, "not_recorded");
    assert_eq!(view.checkpoints[1].missing, vec![runner::MISSING_RESULT.to_string()]);

    let listed = runner::list_inspection_round_summaries(
        &db,
        InspectionRoundSummaryFilter {
            statuses: Some(vec!["in_progress".into()]),
            ..Default::default()
        },
    )
    .await
    .expect("list");
    assert_eq!(listed.len(), 1);
    assert_validation(
        runner::list_inspection_round_summaries(
            &db,
            InspectionRoundSummaryFilter {
                statuses: Some(vec!["bogus".into()]),
                ..Default::default()
            },
        )
        .await,
        "Unknown round status",
    );
}

#[tokio::test]
async fn row_sync_state_follows_journal_and_outbox() {
    let db = setup().await;
    for sql in [
        "INSERT INTO sync_capture_journal (entity_type, entity_sync_id, operation) \
         VALUES ('inspection_results', 'a', 'upsert')",
        "INSERT INTO sync_capture_journal (entity_type, entity_sync_id, operation, last_error) \
         VALUES ('inspection_results', 'b', 'upsert', 'stage failed')",
        "INSERT INTO sync_outbox (idempotency_key, entity_type, entity_sync_id, operation, row_version, payload_json, \
         payload_hash, status) VALUES ('k1', 'inspection_results', 'c', 'upsert', 1, '{}', 'h1', 'acked')",
        "INSERT INTO sync_outbox (idempotency_key, entity_type, entity_sync_id, operation, row_version, payload_json, \
         payload_hash, status) VALUES ('k2', 'inspection_results', 'c', 'upsert', 2, '{}', 'h2', 'pending')",
        "INSERT INTO sync_outbox (idempotency_key, entity_type, entity_sync_id, operation, row_version, payload_json, \
         payload_hash, status) VALUES ('k3', 'inspection_results', 'd', 'upsert', 1, '{}', 'h3', 'rejected')",
    ] {
        db.execute(Statement::from_string(DbBackend::Sqlite, sql.to_string()))
            .await
            .expect("fixture");
    }
    let ids: Vec<String> = ["a", "b", "c", "d", "e"].iter().map(|s| (*s).to_string()).collect();
    let states = row_sync_states(&db, "inspection_results", &ids).await.expect("states");
    assert_eq!(states["a"], ROW_SYNC_WAITING);
    assert_eq!(states["b"], ROW_SYNC_ERROR);
    assert_eq!(states["c"], ROW_SYNC_WAITING, "latest outbox entry decides");
    assert_eq!(states["d"], ROW_SYNC_ERROR);
    assert_eq!(states["e"], ROW_SYNC_SYNCED);
}

// ── Phase 6.3: template gates, readings out of tolerance, history ─────────────────────────

#[tokio::test]
async fn template_rows_are_refused_with_stable_codes() {
    let db = setup().await;
    let make = |checkpoints: Vec<InspectionCheckpointDraft>| CreateInspectionTemplateInput {
        code: "T-GATES".into(),
        name: "Gates".into(),
        org_scope_id: None,
        route_scope: None,
        estimated_duration_minutes: None,
        is_active: None,
        checkpoints,
    };
    assert_validation(
        queries::create_inspection_template(&db, make(vec![])).await,
        "GATE_INSP_TEMPLATE_NO_CHECK",
    );
    assert_validation(
        queries::create_inspection_template(&db, make(vec![draft(1, "A", "pass_fail"), draft(2, "a", "boolean")]))
            .await,
        "GATE_INSP_CHECK_CODE_DUPLICATE: checkpoint 2",
    );
    assert_validation(
        queries::create_inspection_template(&db, make(vec![draft(1, "A", "pass_fail"), draft(2, " ", "boolean")]))
            .await,
        "GATE_INSP_CHECK_CODE_REQUIRED: checkpoint 2",
    );
    assert_validation(
        queries::create_inspection_template(&db, make(vec![numeric(1, "INV", (Some(5.0), Some(1.0)), (None, None))]))
            .await,
        "GATE_INSP_CHECK_LIMITS_ORDER",
    );
}

/// Template with one plain numeric reading (no "comment on exception" flag) on PMP-101.
async fn pressure_round(db: &DatabaseConnection, code: &str, scheduled_at: &str) -> InspectionRound {
    let asset = scalar_i64(db, "SELECT id FROM equipment WHERE asset_id_code = 'PMP-101'").await;
    let template_id = match queries::list_inspection_templates(db)
        .await
        .expect("list")
        .into_iter()
        .find(|t| t.code == code)
    {
        Some(t) => t.id,
        None => {
            let mut press = numeric(1, "PRESS", (None, Some(7.5)), (None, Some(9.0)));
            press.measurement_unit_id = Some(crate::reference::units::unit_id_by_code(db, "BAR").await.expect("bar"));
            press.asset_id = Some(asset);
            press.description = Some("Discharge pressure".into());
            queries::create_inspection_template(
                db,
                CreateInspectionTemplateInput {
                    code: code.into(),
                    name: "Pressure round".into(),
                    org_scope_id: None,
                    route_scope: None,
                    estimated_duration_minutes: None,
                    is_active: Some(true),
                    checkpoints: vec![press],
                },
            )
            .await
            .expect("template")
            .0
            .id
        }
    };
    queries::schedule_inspection_round(
        db,
        ScheduleInspectionRoundInput {
            template_id,
            scheduled_at: Some(scheduled_at.into()),
            assigned_to_id: Some(technician(db).await),
            explicit_template_version_id: None,
            assigned_team_id: None,
        },
    )
    .await
    .expect("schedule")
}

#[tokio::test]
async fn a_reading_out_of_tolerance_needs_a_comment_and_is_missing_until_given() {
    let db = setup().await;
    let r = pressure_round(&db, "RND-PRESS", "2026-10-12T06:00:00Z").await;
    let tech = technician(&db).await;
    let press = checkpoint_id(&db, "PRESS").await;
    assert_validation(
        record_inspection_result(
            &db,
            RecordInspectionResultInput {
                numeric_value: Some(8.4),
                ..record(r.id, press)
            },
            tech,
        )
        .await,
        "GATE_INSP_READING_COMMENT_REQUIRED",
    );
    // Inside the limits no comment is needed.
    record_inspection_result(
        &db,
        RecordInspectionResultInput {
            numeric_value: Some(7.0),
            ..record(r.id, press)
        },
        tech,
    )
    .await
    .expect("in tolerance");
    let res = record_inspection_result(
        &db,
        RecordInspectionResultInput {
            numeric_value: Some(8.4),
            comment: Some("Gauge vibrating".into()),
            ..record(r.id, press)
        },
        tech,
    )
    .await
    .expect("with comment");
    assert_eq!(res.result_status, "warning");
}

#[tokio::test]
async fn the_runner_shows_earlier_results_of_the_same_checkpoint() {
    let db = setup().await;
    let tech = technician(&db).await;
    let first = pressure_round(&db, "RND-PRESS", "2026-10-10T06:00:00Z").await;
    let press = checkpoint_id(&db, "PRESS").await;
    for (value, comment) in [(6.9, None), (8.1, Some("High"))] {
        record_inspection_result(
            &db,
            RecordInspectionResultInput {
                numeric_value: Some(value),
                comment: comment.map(str::to_string),
                ..record(first.id, press)
            },
            tech,
        )
        .await
        .expect("first round reading");
    }
    let second = pressure_round(&db, "RND-PRESS", "2026-10-11T06:00:00Z").await;
    let view = runner::get_inspection_round_runner(&db, second.id)
        .await
        .expect("runner");
    let history = &view.checkpoints[0].history;
    assert_eq!(history.len(), 1, "one result per round, the latest reading");
    assert_eq!(history[0].round_id, first.id);
    assert_eq!(history[0].numeric_value, Some(8.1));
    assert_eq!(history[0].result_status, "warning");
    let own = runner::get_inspection_round_runner(&db, first.id)
        .await
        .expect("runner");
    assert!(own.checkpoints[0].history.is_empty(), "a round never lists itself");
}

// ── Phase 6.3: anomaly → request / work order ────────────────────────────────────────────

#[tokio::test]
async fn an_out_of_tolerance_anomaly_becomes_a_linked_request_with_a_written_title() {
    let db = setup().await;
    let r = scheduled_round(&db).await;
    let tech = technician(&db).await;
    let admin = admin_user(&db).await;
    let temp = checkpoint_id(&db, "TEMP-BRG").await;
    let res = record_inspection_result(
        &db,
        RecordInspectionResultInput {
            numeric_value: Some(90.0),
            comment: Some("Hot to the touch".into()),
            ..record(r.id, temp)
        },
        tech,
    )
    .await
    .expect("record");
    let (anomaly_id, rv) = open_anomaly(&db, &format!("result_id = {}", res.id)).await;

    let row = insights::get_inspection_anomaly_row(&db, anomaly_id)
        .await
        .expect("row");
    assert_eq!(row.asset_code.as_deref(), Some("PMP-101"));
    assert!(row.asset_has_location);
    assert_eq!(row.numeric_value, Some(90.0));
    assert_eq!(row.violation_direction.as_deref(), Some("above"));
    assert_eq!(
        row.violation_limit,
        Some(85.0),
        "beyond the warning band: the warning limit"
    );
    assert_eq!(row.result_comment.as_deref(), Some("Hot to the touch"));
    assert_eq!(row.template_name, "Pump house round");

    assert_validation(
        routing::route_inspection_anomaly_to_di(&db, anomaly_id, rv, admin, Some("  ".into()), None, None, Some(false))
            .await,
        "GATE_INSP_FOLLOW_UP_TITLE_REQUIRED",
    );
    let title = "Bearing temperature out of tolerance on PMP-101: 90 °C > 85 °C";
    let (di, anomaly) = routing::route_inspection_anomaly_to_di(
        &db,
        anomaly_id,
        rv,
        admin,
        Some(title.into()),
        Some("Round RND-PUMPS planned 12/10/2026. Reading 90 °C.".into()),
        None,
        Some(false),
    )
    .await
    .expect("route to DI");
    assert_eq!(di.title, title);
    assert_eq!(di.equipment_id, row.asset_id.expect("asset"));
    assert_eq!(
        di.source_inspection_anomaly_id,
        Some(anomaly_id),
        "the request points back"
    );
    // Urgency and impact are real codes of the governed DI lists, so conversion to an OT keeps them.
    assert_eq!(di.reported_urgency, routing::severity_urgency_code(anomaly.severity));
    assert!(["low", "normal", "high", "urgent", "emergency"].contains(&di.reported_urgency.as_str()));
    assert_eq!(di.impact_level, "unknown");
    // The finding names no symptom: the request has none (it was stored as "Low output").
    assert_eq!(di.symptom_code_id, None);
    assert!(di.description.contains("Reading 90"));
    assert_eq!(anomaly.linked_di_id, Some(di.id));
    assert_eq!(anomaly.resolution_status, "triaged");

    // The follow-up list links the created request.
    let page = insights::list_inspection_anomaly_rows(
        &db,
        InspectionAnomalyRowFilter {
            round_id: Some(r.id),
            ..Default::default()
        },
    )
    .await
    .expect("rows");
    let linked = page
        .items
        .iter()
        .find(|x| x.anomaly.id == anomaly_id)
        .expect("routed anomaly");
    assert_eq!(linked.linked_di_code.as_deref(), Some(di.code.as_str()));
    assert_eq!(linked.linked_di_title.as_deref(), Some(title));

    assert_validation(
        routing::route_inspection_anomaly_to_di(
            &db,
            anomaly_id,
            anomaly.row_version,
            admin,
            Some(title.into()),
            None,
            None,
            Some(false),
        )
        .await,
        "GATE_INSP_ANOMALY_ALREADY_ROUTED",
    );
}

#[tokio::test]
async fn a_follow_up_needs_equipment_and_a_work_order_links_back() {
    let db = setup().await;
    let r = scheduled_round(&db).await;
    let tech = technician(&db).await;
    let admin = admin_user(&db).await;
    let wo_type: String = db
        .query_one(Statement::from_string(
            DbBackend::Sqlite,
            "SELECT v.code FROM reference_values v JOIN reference_sets s ON s.id = v.set_id \
             JOIN reference_domains d ON d.id = s.domain_id \
             WHERE d.code = 'WORK.ORDER_TYPES' AND v.code = 'corrective'"
                .to_string(),
        ))
        .await
        .expect("query")
        .expect("row")
        .try_get("", "code")
        .expect("code");

    // VIS-LEAK has no equipment: without one chosen, neither a request nor a work order is written.
    let visual = checkpoint_id(&db, "VIS-LEAK").await;
    let leak = record_inspection_result(
        &db,
        RecordInspectionResultInput {
            result_status: Some("fail".into()),
            ..record(r.id, visual)
        },
        tech,
    )
    .await
    .expect("record");
    let (leak_anomaly, leak_rv) = open_anomaly(
        &db,
        &format!("result_id = {} AND anomaly_type = 'threshold_breach'", leak.id),
    )
    .await;
    assert_eq!(
        insights::get_inspection_anomaly_row(&db, leak_anomaly)
            .await
            .expect("row")
            .asset_id,
        None
    );
    assert_validation(
        routing::route_inspection_anomaly_to_di(
            &db,
            leak_anomaly,
            leak_rv,
            admin,
            Some("Leak".into()),
            None,
            None,
            Some(false),
        )
        .await,
        "GATE_INSP_ANOMALY_NO_EQUIPMENT",
    );
    assert_validation(
        routing::route_inspection_anomaly_to_wo(
            &db,
            leak_anomaly,
            leak_rv,
            admin,
            wo_type.clone(),
            Some("Leak".into()),
            None,
            None,
            Some(false),
        )
        .await,
        "GATE_INSP_ANOMALY_NO_EQUIPMENT",
    );

    // TEMP-BRG is on PMP-101: the work order takes the written title and points back.
    let temp = checkpoint_id(&db, "TEMP-BRG").await;
    let hot = record_inspection_result(
        &db,
        RecordInspectionResultInput {
            numeric_value: Some(88.0),
            comment: Some("Hot".into()),
            ..record(r.id, temp)
        },
        tech,
    )
    .await
    .expect("record");
    let (anomaly_id, rv) = open_anomaly(&db, &format!("result_id = {}", hot.id)).await;
    assert_validation(
        routing::route_inspection_anomaly_to_wo(
            &db,
            anomaly_id,
            rv,
            admin,
            wo_type.clone(),
            None,
            None,
            None,
            Some(false),
        )
        .await,
        "GATE_INSP_FOLLOW_UP_TITLE_REQUIRED",
    );
    let (wo, anomaly) = routing::route_inspection_anomaly_to_wo(
        &db,
        anomaly_id,
        rv,
        admin,
        wo_type,
        Some("Replace drive-end bearing on PMP-101".into()),
        Some("Reading 88 °C, warning limit 85 °C.".into()),
        None,
        Some(false),
    )
    .await
    .expect("route to WO");
    assert_eq!(wo.title, "Replace drive-end bearing on PMP-101");
    assert!(
        wo.urgency_id.is_some(),
        "the OT gets the urgency matching the finding's severity"
    );
    assert_eq!(anomaly.linked_work_order_id, Some(wo.id));
    let source: Option<i64> = db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT source_inspection_anomaly_id FROM work_orders WHERE id = ?",
            [wo.id.into()],
        ))
        .await
        .expect("query")
        .expect("row")
        .try_get("", "source_inspection_anomaly_id")
        .expect("source");
    assert_eq!(source, Some(anomaly_id), "the work order points back");
    let linked = insights::get_inspection_anomaly_row(&db, anomaly_id)
        .await
        .expect("row");
    assert_eq!(linked.linked_wo_code.as_deref(), Some(wo.code.as_str()));
}

/// The anomaly of a failed visual check that names no equipment (VIS-LEAK), and its version.
async fn leak_anomaly(db: &DatabaseConnection) -> (i64, i64) {
    let r = scheduled_round(db).await;
    let visual = checkpoint_id(db, "VIS-LEAK").await;
    let leak = record_inspection_result(
        db,
        RecordInspectionResultInput {
            result_status: Some("fail".into()),
            ..record(r.id, visual)
        },
        technician(db).await,
    )
    .await
    .expect("record");
    open_anomaly(
        db,
        &format!("result_id = {} AND anomaly_type = 'threshold_breach'", leak.id),
    )
    .await
}

/// A second equipment installed at `node` (`None`: nowhere), with its lifecycle status.
async fn other_equipment(db: &DatabaseConnection, code: &str, node: Option<i64>, status: &str) -> i64 {
    db.execute(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        "INSERT INTO equipment (entity_sync_id, asset_id_code, name, lifecycle_status, installed_at_node_id, \
         created_at, updated_at) VALUES (?, ?, ?, ?, ?, datetime('now'), datetime('now'))",
        [
            format!("insp-{code}").into(),
            code.into(),
            code.into(),
            status.into(),
            node.into(),
        ],
    ))
    .await
    .expect("equipment");
    scalar_i64(db, &format!("SELECT id FROM equipment WHERE asset_id_code = '{code}'")).await
}

/// Both follow-ups of one anomaly tried with the same chosen equipment: their refusals.
async fn both_refused(db: &DatabaseConnection, (anomaly, rv): (i64, i64), user: i64, eq: Option<i64>) -> [AppError; 2] {
    let title = || Some("Oil leak".to_string());
    [
        routing::route_inspection_anomaly_to_di(db, anomaly, rv, user, title(), None, eq, Some(false))
            .await
            .expect_err("request refused"),
        routing::route_inspection_anomaly_to_wo(
            db,
            anomaly,
            rv,
            user,
            "corrective".into(),
            title(),
            None,
            eq,
            Some(false),
        )
        .await
        .expect_err("work order refused"),
    ]
}

/// A check without equipment: the person chooses it for the request; the checkpoint is unchanged,
/// and another PC takes the anomaly with its link.
#[tokio::test]
async fn a_check_without_equipment_gives_a_request_on_the_chosen_one() {
    let db = setup().await;
    let (anomaly_id, rv) = leak_anomaly(&db).await;
    let admin = admin_user(&db).await;
    let pump = scalar_i64(&db, "SELECT id FROM equipment WHERE asset_id_code = 'PMP-101'").await;
    let sync_id: String = db
        .query_one(Statement::from_string(
            DbBackend::Sqlite,
            format!("SELECT entity_sync_id FROM inspection_anomalies WHERE id = {anomaly_id}"),
        ))
        .await
        .expect("query")
        .expect("row")
        .try_get("", "entity_sync_id")
        .expect("sync id");

    let (di, anomaly) = routing::route_inspection_anomaly_to_di(
        &db,
        anomaly_id,
        rv,
        admin,
        Some("Oil leak".into()),
        None,
        Some(pump),
        Some(false),
    )
    .await
    .expect("request on the chosen equipment");
    assert_eq!((di.equipment_id, di.org_node_id), (pump, 1));
    assert_eq!(di.source_inspection_anomaly_id, Some(anomaly_id));
    assert_eq!(anomaly.linked_di_id, Some(di.id));
    let visual = checkpoint_id(&db, "VIS-LEAK").await;
    assert_eq!(
        scalar_i64(
            &db,
            &format!("SELECT COUNT(*) FROM inspection_checkpoints WHERE id = {visual} AND asset_id IS NULL"),
        )
        .await,
        1,
        "the checkpoint is not changed"
    );

    // The anomaly as this PC sends it, received where it is still open: applied, with its link.
    let sent = crate::permit::sync_check::local_wire(&db, "inspection_anomalies", &sync_id)
        .await
        .expect("wire")
        .expect("row");
    db.execute(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        "UPDATE inspection_anomalies SET resolution_status = 'open', routing_decision = NULL, linked_di_id = NULL \
         WHERE id = ?",
        [anomaly_id.into()],
    ))
    .await
    .expect("still open there");
    let outcome = apply_received_anomaly(&db, &sync_id, &sent).await;
    assert!(
        matches!(outcome, crate::sync::materialize::ApplyOutcome::Applied),
        "{outcome:?}"
    );
    assert_eq!(
        scalar_i64(
            &db,
            &format!("SELECT linked_di_id FROM inspection_anomalies WHERE id = {anomaly_id}"),
        )
        .await,
        di.id
    );
}

#[tokio::test]
async fn a_check_without_equipment_gives_a_work_order_on_the_chosen_one() {
    let db = setup().await;
    let (anomaly_id, rv) = leak_anomaly(&db).await;
    let admin = admin_user(&db).await;
    let pump = scalar_i64(&db, "SELECT id FROM equipment WHERE asset_id_code = 'PMP-101'").await;
    let (wo, anomaly) = routing::route_inspection_anomaly_to_wo(
        &db,
        anomaly_id,
        rv,
        admin,
        "corrective".into(),
        Some("Oil leak".into()),
        None,
        Some(pump),
        Some(false),
    )
    .await
    .expect("work order on the chosen equipment");
    assert_eq!(wo.equipment_id, Some(pump));
    assert_eq!(anomaly.linked_work_order_id, Some(wo.id));
}

/// The chosen equipment passes the checks of any request or work order: it exists, is not retired,
/// has a site, inside the person's sites. Nothing is written otherwise.
#[tokio::test]
async fn a_chosen_equipment_passes_the_usual_checks() {
    use crate::auth::scope_tests;
    let db = setup().await;
    let anomaly = leak_anomaly(&db).await;
    let admin = admin_user(&db).await;

    for err in both_refused(&db, anomaly, admin, None).await {
        assert_validation::<()>(Err(err), "GATE_INSP_ANOMALY_NO_EQUIPMENT");
    }
    for err in both_refused(&db, anomaly, admin, Some(987_654)).await {
        assert!(matches!(err, AppError::NotFound { .. }), "{err:?}");
    }
    let retired = other_equipment(&db, "OLD-1", Some(1), "DECOMMISSIONED").await;
    let [di, wo] = both_refused(&db, anomaly, admin, Some(retired)).await;
    assert_validation::<()>(Err(di), "GATE_DI_EQUIPMENT_RETIRED");
    assert_validation::<()>(Err(wo), "GATE_WO_EQUIPMENT_RETIRED");
    let nowhere = other_equipment(&db, "SPARE-1", None, "active_in_service").await;
    let [di, wo] = both_refused(&db, anomaly, admin, Some(nowhere)).await;
    assert_validation::<()>(Err(di), "GATE_INSP_EQUIPMENT_NO_LOCATION");
    assert_validation::<()>(Err(wo), "GATE_WO_EQUIPMENT_NO_NODE");

    // Rights on another site only.
    db.execute(Statement::from_string(
        DbBackend::Sqlite,
        "INSERT INTO org_nodes (id, entity_sync_id, code, name, node_type_id, status, created_at, updated_at, \
         structure_model_id) VALUES (2, 'insp-test-node-2', 'SITE-INS-2', 'Other site', 1, 'active', \
         datetime('now'), datetime('now'), 1)"
            .to_string(),
    ))
    .await
    .expect("other site");
    let person = scope_tests::user(&db, "insp_other_site").await;
    let role = scope_tests::role(
        &db,
        "insp_other_site",
        &[crate::rbac::permissions::DI_CREATE, crate::rbac::permissions::OT_CREATE],
    )
    .await;
    scope_tests::assign(&db, person, role, "org_node", Some(2)).await;
    let pump = scalar_i64(&db, "SELECT id FROM equipment WHERE asset_id_code = 'PMP-101'").await;
    for err in both_refused(&db, anomaly, i64::from(person), Some(pump)).await {
        assert_eq!(scope_tests::code_of(&err), "SCOPE_OUTSIDE_SITE", "{err:?}");
    }
    assert_eq!(follow_ups_of(&db, anomaly.0).await, (0, 0), "nothing written");
}

/// A checkpoint that has its equipment keeps it: another choice is refused, the same one accepted.
#[tokio::test]
async fn a_different_equipment_than_the_checkpoints_is_refused() {
    let db = setup().await;
    let r = scheduled_round(&db).await;
    let admin = admin_user(&db).await;
    let anomaly = hot_bearing_anomaly(&db, &r).await;
    let other = other_equipment(&db, "PMP-102", Some(1), "active_in_service").await;
    for err in both_refused(&db, anomaly, admin, Some(other)).await {
        assert_validation::<()>(Err(err), "GATE_INSP_ANOMALY_EQUIPMENT_MISMATCH");
    }
    assert_eq!(follow_ups_of(&db, anomaly.0).await, (0, 0), "nothing written");
    let pump = scalar_i64(&db, "SELECT id FROM equipment WHERE asset_id_code = 'PMP-101'").await;
    let (di, _) = routing::route_inspection_anomaly_to_di(
        &db,
        anomaly.0,
        anomaly.1,
        admin,
        Some("Hot bearing".into()),
        None,
        Some(pump),
        Some(false),
    )
    .await
    .expect("the checkpoint's own equipment");
    assert_eq!(di.equipment_id, pump);
}

// ── Phase 6.3: recurring rounds ──────────────────────────────────────────────────────────

fn utc(raw: &str) -> chrono::DateTime<chrono::Utc> {
    chrono::DateTime::parse_from_rfc3339(raw)
        .expect("ts")
        .with_timezone(&chrono::Utc)
}

#[test]
fn calendar_dates_skip_closed_windows_on_the_first_run_then_continue_after_the_last_round() {
    let anchor = utc("2026-10-01T06:00:00Z");
    let daily = scheduling::schedule_recurrence("day", 1).expect("daily");
    let as_of = utc("2026-10-05T10:00:00Z");
    let grace = chrono::Duration::hours(6);
    let horizon = as_of + chrono::Duration::days(2);
    // First run: the windows of 1–4 Oct closed before 5 Oct 10:00; the 5th is open until 12:00.
    let (dates, cut) = scheduling::calendar_due_dates(anchor, daily, None, as_of, grace, horizon, 100);
    assert!(!cut);
    assert_eq!(
        dates,
        vec![
            utc("2026-10-05T06:00:00Z"),
            utc("2026-10-06T06:00:00Z"),
            utc("2026-10-07T06:00:00Z")
        ]
    );
    // Next run three days later: continues after the last generated date, closed ones included
    // (they are recorded as missed: the application was not running).
    let later = utc("2026-10-10T10:00:00Z");
    let (dates, _) = scheduling::calendar_due_dates(
        anchor,
        daily,
        Some(utc("2026-10-07T06:00:00Z")),
        later,
        grace,
        later + chrono::Duration::days(1),
        100,
    );
    assert_eq!(dates.first(), Some(&utc("2026-10-08T06:00:00Z")));
    assert_eq!(dates.last(), Some(&utc("2026-10-11T06:00:00Z")));
    // The limit cuts and says so.
    let (dates, cut) = scheduling::calendar_due_dates(anchor, daily, None, anchor, grace, horizon, 2);
    assert_eq!(dates.len(), 2);
    assert!(cut);
    // Months follow the calendar (31 Jan → 28 Feb → 31 Mar), as for PM.
    let monthly = scheduling::schedule_recurrence("month", 1).expect("monthly");
    let (dates, _) = scheduling::calendar_due_dates(
        utc("2027-01-31T06:00:00Z"),
        monthly,
        None,
        utc("2027-01-01T00:00:00Z"),
        grace,
        utc("2027-03-31T23:00:00Z"),
        10,
    );
    assert_eq!(
        dates,
        vec![
            utc("2027-01-31T06:00:00Z"),
            utc("2027-02-28T06:00:00Z"),
            utc("2027-03-31T06:00:00Z")
        ]
    );
}

fn schedule_input(template_id: i64, assignee: Option<i64>) -> SaveInspectionScheduleInput {
    SaveInspectionScheduleInput {
        id: None,
        expected_row_version: None,
        code: "SCH-PUMPS".into(),
        name: "Pump house, daily".into(),
        template_id,
        trigger_kind: "calendar".into(),
        interval_unit: Some("day".into()),
        interval_value: Some(1),
        anchor_at: None,
        meter_id: None,
        meter_interval: None,
        meter_start_reading: None,
        assigned_to_id: assignee,
        assigned_team_id: None,
        grace_hours: 6,
        horizon_days: 3,
        is_active: true,
    }
}

#[test]
fn schedule_input_is_validated_with_stable_codes() {
    let ok = SaveInspectionScheduleInput {
        anchor_at: Some("2026-10-15T06:00:00Z".into()),
        ..schedule_input(1, Some(1))
    };
    assert!(scheduling::validate_schedule_input(&ok).is_ok());
    let cases: Vec<(SaveInspectionScheduleInput, &str)> = vec![
        (
            SaveInspectionScheduleInput {
                code: " ".into(),
                ..ok.clone()
            },
            "GATE_INSP_SCHEDULE_CODE_REQUIRED",
        ),
        (
            SaveInspectionScheduleInput {
                assigned_to_id: None,
                ..ok.clone()
            },
            "GATE_INSP_SCHEDULE_ASSIGNEE_REQUIRED",
        ),
        (
            SaveInspectionScheduleInput {
                grace_hours: 0,
                ..ok.clone()
            },
            "GATE_INSP_SCHEDULE_GRACE_RANGE",
        ),
        (
            SaveInspectionScheduleInput {
                horizon_days: 400,
                ..ok.clone()
            },
            "GATE_INSP_SCHEDULE_HORIZON_RANGE",
        ),
        (
            SaveInspectionScheduleInput {
                interval_unit: Some("fortnight".into()),
                ..ok.clone()
            },
            "GATE_INSP_SCHEDULE_INTERVAL_REQUIRED",
        ),
        (
            SaveInspectionScheduleInput {
                anchor_at: None,
                ..ok.clone()
            },
            "GATE_INSP_SCHEDULE_ANCHOR_REQUIRED",
        ),
        (
            SaveInspectionScheduleInput {
                trigger_kind: "meter".into(),
                ..ok.clone()
            },
            "GATE_INSP_SCHEDULE_METER_REQUIRED",
        ),
        (
            SaveInspectionScheduleInput {
                trigger_kind: "meter".into(),
                meter_id: Some(1),
                meter_interval: Some(0.0),
                ..ok.clone()
            },
            "GATE_INSP_SCHEDULE_METER_INTERVAL",
        ),
        (
            SaveInspectionScheduleInput {
                trigger_kind: "weekly".into(),
                ..ok.clone()
            },
            "GATE_INSP_SCHEDULE_TRIGGER_INVALID",
        ),
    ];
    for (input, code) in cases {
        assert_validation(scheduling::validate_schedule_input(&input), code);
    }
}

async fn template_id(db: &DatabaseConnection) -> i64 {
    scheduled_round(db).await.template_id
}

async fn schedule_rounds(db: &DatabaseConnection, schedule_id: i64) -> Vec<InspectionRound> {
    let mut rows = runner::list_inspection_round_summaries(
        db,
        InspectionRoundSummaryFilter {
            schedule_id: Some(schedule_id),
            ..Default::default()
        },
    )
    .await
    .expect("rounds")
    .into_iter()
    .map(|s| s.round)
    .collect::<Vec<_>>();
    rows.sort_by(|a, b| a.scheduled_at.cmp(&b.scheduled_at));
    rows
}

#[tokio::test]
async fn a_calendar_schedule_generates_assigned_rounds_once_and_marks_missed_ones() {
    let db = setup().await;
    let template = template_id(&db).await;
    let tech = technician(&db).await;
    let now = chrono::Utc::now();
    // Daily at "now − 50 h": the round of now − 2 h is still in its 6 h window.
    let anchor = now - chrono::Duration::hours(50);
    let saved = scheduling::save_inspection_schedule(
        &db,
        SaveInspectionScheduleInput {
            anchor_at: Some(scheduling::ts(anchor)),
            ..schedule_input(template, Some(tech))
        },
    )
    .await
    .expect("save schedule");
    assert_eq!(saved.template_name, "Pump house round");
    assert_eq!(saved.assigned_to_name.as_deref(), Some("Amina Tech"));
    let rounds = schedule_rounds(&db, saved.schedule.id).await;
    // now − 2 h, + 22 h, + 46 h, + 70 h (3-day look-ahead); closed windows are not back-filled.
    assert_eq!(rounds.len(), 4, "{rounds:?}");
    assert!(rounds.iter().all(|r| r.status == "scheduled"));
    assert!(rounds.iter().all(|r| r.assigned_to_id == Some(tech)));
    assert!(rounds
        .iter()
        .all(|r| r.due_basis.as_deref().is_some_and(|b| b.starts_with("calendar:"))));
    let first = &rounds[0];
    let due = utc(first.scheduled_at.as_deref().expect("due"));
    assert_eq!(
        utc(first.window_end_at.as_deref().expect("window")),
        due + chrono::Duration::hours(6)
    );
    assert_eq!(saved.open_round_count, 4);
    assert_eq!(saved.overdue_round_count, 1, "the round of now − 2 h");

    // Generating again never duplicates.
    let again = scheduling::generate_inspection_rounds(&db, GenerateInspectionRoundsInput::default())
        .await
        .expect("again");
    assert_eq!(again.generated, 0);
    assert_eq!(again.skipped, 0, "dates after the last generated round only");
    assert_eq!(schedule_rounds(&db, saved.schedule.id).await.len(), 4);

    // Five hours later the first window closed: the unstarted round is missed.
    let later = scheduling::generate_inspection_rounds(
        &db,
        GenerateInspectionRoundsInput {
            as_of: Some(scheduling::ts(now + chrono::Duration::hours(5))),
            schedule_id: None,
        },
    )
    .await
    .expect("later");
    assert_eq!(later.missed, 1);
    assert!(later.issues.is_empty());
    let missed = round(&db, first.id).await;
    assert_eq!(missed.status, "missed");
    assert_eq!(missed.missed_at, first.window_end_at);

    let overdue_page = runner::list_inspection_round_page(
        &db,
        InspectionRoundSummaryFilter {
            overdue_only: Some(true),
            schedule_id: Some(saved.schedule.id),
            ..Default::default()
        },
    )
    .await
    .expect("overdue");
    assert_eq!(overdue_page.total, 0, "a missed round is no longer to do");
}

#[tokio::test]
async fn editing_a_schedule_replaces_its_unstarted_future_rounds() {
    let db = setup().await;
    let template = template_id(&db).await;
    let tech = technician(&db).await;
    let anchor = chrono::Utc::now() + chrono::Duration::hours(1);
    let saved = scheduling::save_inspection_schedule(
        &db,
        SaveInspectionScheduleInput {
            anchor_at: Some(scheduling::ts(anchor)),
            ..schedule_input(template, Some(tech))
        },
    )
    .await
    .expect("save");
    let before = schedule_rounds(&db, saved.schedule.id).await;
    assert_eq!(before.len(), 3, "+1 h, +25 h, +49 h within 3 days");
    // One round was started: it is kept whatever the new rules.
    runner::start_inspection_round(&db, action(&before[0]))
        .await
        .expect("start");

    assert_validation(
        scheduling::save_inspection_schedule(
            &db,
            SaveInspectionScheduleInput {
                id: Some(saved.schedule.id),
                expected_row_version: Some(saved.schedule.row_version + 7),
                anchor_at: Some(scheduling::ts(anchor)),
                ..schedule_input(template, Some(tech))
            },
        )
        .await,
        "row_version mismatch",
    );
    let edited = scheduling::save_inspection_schedule(
        &db,
        SaveInspectionScheduleInput {
            id: Some(saved.schedule.id),
            expected_row_version: Some(saved.schedule.row_version),
            interval_value: Some(2),
            anchor_at: Some(scheduling::ts(anchor)),
            ..schedule_input(template, Some(tech))
        },
    )
    .await
    .expect("edit");
    let after = schedule_rounds(&db, saved.schedule.id).await;
    assert_eq!(after[0].id, before[0].id, "the started round stays");
    assert_eq!(after[0].status, "in_progress");
    // Every 2 days after the started round: +49 h (the +25 h round was replaced).
    assert_eq!(after.len(), 2, "{after:?}");
    assert_eq!(after[1].scheduled_at, before[2].scheduled_at);
    assert_ne!(
        after[1].entity_sync_id, before[2].entity_sync_id,
        "new rules, new identity"
    );
    assert_eq!(edited.schedule.row_version, saved.schedule.row_version + 1);

    // Another schedule cannot take the same code.
    assert_validation(
        scheduling::save_inspection_schedule(
            &db,
            SaveInspectionScheduleInput {
                anchor_at: Some(scheduling::ts(anchor)),
                code: "sch-pumps".into(),
                ..schedule_input(template, Some(tech))
            },
        )
        .await,
        "GATE_INSP_SCHEDULE_CODE_TAKEN",
    );
}

#[tokio::test]
async fn generated_rounds_have_the_same_identity_on_every_device() {
    let a = setup().await;
    let b = setup().await;
    let mut ids = Vec::new();
    for db in [&a, &b] {
        let template = template_id(db).await;
        let tech = technician(db).await;
        // Same schedule identity on both devices (as after sync).
        let saved = scheduling::save_inspection_schedule(
            db,
            SaveInspectionScheduleInput {
                anchor_at: Some("2099-01-01T06:00:00Z".into()),
                is_active: false,
                ..schedule_input(template, Some(tech))
            },
        )
        .await
        .expect("save");
        db.execute(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "UPDATE inspection_schedules SET entity_sync_id = 'shared-schedule', is_active = 1 WHERE id = ?",
            [saved.schedule.id.into()],
        ))
        .await
        .expect("align identity");
        scheduling::generate_inspection_rounds(
            db,
            GenerateInspectionRoundsInput {
                as_of: Some("2098-12-31T06:00:00Z".into()),
                schedule_id: Some(saved.schedule.id),
            },
        )
        .await
        .expect("generate");
        ids.push(
            schedule_rounds(db, saved.schedule.id)
                .await
                .into_iter()
                .map(|r| r.entity_sync_id)
                .collect::<Vec<_>>(),
        );
    }
    assert!(!ids[0].is_empty());
    assert_eq!(ids[0], ids[1]);
}

#[tokio::test]
async fn a_meter_schedule_generates_one_round_when_the_meter_crosses_its_interval() {
    let db = setup().await;
    let template = template_id(&db).await;
    let tech = technician(&db).await;
    let asset = scalar_i64(&db, "SELECT id FROM equipment WHERE asset_id_code = 'PMP-101'").await;
    db.execute(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        "INSERT INTO equipment_meters (entity_sync_id, equipment_id, name, meter_type, unit_value_id, current_reading, \
         expected_rate_per_day, is_primary, is_active, created_at, updated_at) \
         VALUES ('insp-meter', ?, 'Run hours', 'HOURS', (SELECT v.id FROM reference_values v JOIN reference_sets s ON s.id = v.set_id JOIN reference_domains d ON d.id = s.domain_id WHERE d.code = 'MEASURE.UNITS' AND s.status = 'published' AND v.code = 'H'), 50, 0, 1, 1, datetime('now'), datetime('now'))",
        [asset.into()],
    ))
    .await
    .expect("meter");
    let meter = scalar_i64(
        &db,
        "SELECT id FROM equipment_meters WHERE entity_sync_id = 'insp-meter'",
    )
    .await;
    let saved = scheduling::save_inspection_schedule(
        &db,
        SaveInspectionScheduleInput {
            trigger_kind: "meter".into(),
            interval_unit: None,
            interval_value: None,
            meter_id: Some(meter),
            meter_interval: Some(100.0),
            meter_start_reading: Some(0.0),
            ..schedule_input(template, Some(tech))
        },
    )
    .await
    .expect("meter schedule");
    assert_eq!(saved.meter_name.as_deref(), Some("Run hours"));
    assert_eq!(saved.meter_asset_code.as_deref(), Some("PMP-101"));
    assert!(schedule_rounds(&db, saved.schedule.id).await.is_empty(), "50 h < 100 h");

    db.execute(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        "UPDATE equipment_meters SET current_reading = 120 WHERE id = ?",
        [meter.into()],
    ))
    .await
    .expect("reading");
    let run = scheduling::generate_inspection_rounds(&db, GenerateInspectionRoundsInput::default())
        .await
        .expect("generate");
    assert_eq!(run.generated, 1);
    let rounds = schedule_rounds(&db, saved.schedule.id).await;
    assert_eq!(rounds.len(), 1);
    assert_eq!(rounds[0].due_meter_value, Some(100.0));
    assert!(rounds[0].due_basis.as_deref().is_some_and(|b| b.starts_with("meter:")));

    // While that round is open, no other one; once done, the next threshold is 200 h.
    db.execute(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        "UPDATE equipment_meters SET current_reading = 230 WHERE id = ?",
        [meter.into()],
    ))
    .await
    .expect("reading");
    let run = scheduling::generate_inspection_rounds(&db, GenerateInspectionRoundsInput::default())
        .await
        .expect("generate");
    assert_eq!(run.generated, 0);
    db.execute(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        "UPDATE inspection_rounds SET status = 'completed', completed_at = datetime('now') WHERE id = ?",
        [rounds[0].id.into()],
    ))
    .await
    .expect("complete");
    scheduling::generate_inspection_rounds(&db, GenerateInspectionRoundsInput::default())
        .await
        .expect("generate");
    let rounds = schedule_rounds(&db, saved.schedule.id).await;
    assert_eq!(rounds.len(), 2);
    assert!(rounds.iter().any(|r| r.due_meter_value == Some(200.0)));
}

#[tokio::test]
async fn a_schedule_without_a_published_checklist_is_reported_not_fatal() {
    let db = setup().await;
    let template = template_id(&db).await;
    let tech = technician(&db).await;
    let saved = scheduling::save_inspection_schedule(
        &db,
        SaveInspectionScheduleInput {
            anchor_at: Some(scheduling::ts(chrono::Utc::now() + chrono::Duration::hours(1))),
            ..schedule_input(template, Some(tech))
        },
    )
    .await
    .expect("save");
    db.execute(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        "UPDATE inspection_templates SET is_active = 0 WHERE id = ?",
        [template.into()],
    ))
    .await
    .expect("deactivate");
    let run = scheduling::generate_inspection_rounds(&db, GenerateInspectionRoundsInput::default())
        .await
        .expect("generate");
    assert_eq!(run.issues.len(), 1);
    assert_eq!(run.issues[0].schedule_code, saved.schedule.code);
    assert!(run.issues[0]
        .message
        .starts_with("GATE_INSP_SCHEDULE_TEMPLATE_NOT_PUBLISHED"));
}

// ── Phase 6.3: module figures and round lists ────────────────────────────────────────────

#[tokio::test]
async fn kpis_count_due_done_on_time_missed_overdue_and_open_anomalies() {
    let db = setup().await;
    let tech = technician(&db).await;
    let now = chrono::Utc::now();
    let ts = |h: i64| scheduling::ts(now - chrono::Duration::hours(h));
    // Planned 10 h ago and done on time, 30 h ago and done late, 20 h ago still to do,
    // 40 h ago missed, 60 days ago (outside a 30-day period).
    let on_time = pressure_round(&db, "RND-PRESS", &ts(10)).await;
    let late = pressure_round(&db, "RND-PRESS", &ts(30)).await;
    let todo = pressure_round(&db, "RND-PRESS", &ts(20)).await;
    let missed = pressure_round(&db, "RND-PRESS", &ts(40)).await;
    let old = pressure_round(&db, "RND-PRESS", &ts(24 * 60)).await;
    for (r, status, completed, window) in [
        (&on_time, "completed", Some(ts(9)), Some(ts(4))),
        (&late, "completed_with_findings", Some(ts(2)), Some(ts(24))),
        (&missed, "missed", None, Some(ts(34))),
        (&old, "reviewed", Some(ts(24 * 60 - 1)), None),
    ] {
        db.execute(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "UPDATE inspection_rounds SET status = ?, completed_at = ?, window_end_at = ? WHERE id = ?",
            [status.into(), completed.into(), window.into(), r.id.into()],
        ))
        .await
        .expect("set state");
    }
    let press = checkpoint_id(&db, "PRESS").await;
    record_inspection_result(
        &db,
        RecordInspectionResultInput {
            numeric_value: Some(9.5),
            comment: Some("Way above".into()),
            ..record(todo.id, press)
        },
        tech,
    )
    .await
    .expect("anomaly");

    let k = insights::get_inspection_kpis(&db, InspectionKpisInput { period_days: 30 })
        .await
        .expect("kpis");
    assert_eq!(k.due_count, 4);
    assert_eq!(k.done_count, 2);
    assert_eq!(k.done_on_time_count, 1);
    assert_eq!(k.missed_count, 1);
    assert_eq!(k.overdue_count, 1, "the round still to do (now in progress)");
    assert_eq!(k.open_anomaly_count, 1);
    assert_eq!(k.compliance_pct, Some(25.0));
    assert_validation(
        insights::get_inspection_kpis(&db, InspectionKpisInput { period_days: 0 }).await,
        "GATE_INSP_KPI_PERIOD_RANGE",
    );

    // The lists behind the tiles show the same rounds.
    let not_cancelled: Vec<String> = runner::ROUND_STATUSES
        .iter()
        .filter(|s| **s != "cancelled")
        .map(|s| (*s).to_string())
        .collect();
    let due = runner::list_inspection_round_page(
        &db,
        InspectionRoundSummaryFilter {
            statuses: Some(not_cancelled),
            due_from: Some(k.period_start.clone()),
            due_to: Some(k.period_end.clone()),
            ..Default::default()
        },
    )
    .await
    .expect("due list");
    assert_eq!(due.total, k.due_count);
    let overdue = runner::list_inspection_round_page(
        &db,
        InspectionRoundSummaryFilter {
            overdue_only: Some(true),
            ..Default::default()
        },
    )
    .await
    .expect("overdue list");
    assert_eq!(overdue.total, k.overdue_count);
    assert!(overdue.items[0].is_overdue);
    let anomalies = insights::list_inspection_anomaly_rows(
        &db,
        InspectionAnomalyRowFilter {
            statuses: Some(vec!["open".into()]),
            ..Default::default()
        },
    )
    .await
    .expect("anomalies");
    assert_eq!(anomalies.total, k.open_anomaly_count);
}

#[tokio::test]
async fn the_round_page_searches_and_counts_beyond_the_page() {
    let db = setup().await;
    for h in 1..=3 {
        pressure_round(&db, "RND-PRESS", &format!("2026-10-1{h}T06:00:00Z")).await;
    }
    scheduled_round(&db).await;
    let page = runner::list_inspection_round_page(
        &db,
        InspectionRoundSummaryFilter {
            search: Some("pressure".into()),
            limit: Some(2),
            ..Default::default()
        },
    )
    .await
    .expect("page");
    assert_eq!(page.total, 3);
    assert_eq!(page.items.len(), 2);
    let next = runner::list_inspection_round_page(
        &db,
        InspectionRoundSummaryFilter {
            search: Some("pressure".into()),
            limit: Some(2),
            offset: Some(2),
            ..Default::default()
        },
    )
    .await
    .expect("next page");
    assert_eq!(next.items.len(), 1);
    let by_person = runner::list_inspection_round_page(
        &db,
        InspectionRoundSummaryFilter {
            search: Some("Amina".into()),
            ..Default::default()
        },
    )
    .await
    .expect("by person");
    assert_eq!(by_person.total, 4);
    assert_validation(
        runner::list_inspection_round_page(
            &db,
            InspectionRoundSummaryFilter {
                due_from: Some("yesterday".into()),
                ..Default::default()
            },
        )
        .await,
        "due_from must be an RFC 3339 timestamp",
    );
}

#[test]
fn finding_severity_maps_to_governed_urgency_codes() {
    use routing::severity_urgency_code as code;
    assert_eq!(
        [code(1), code(2), code(3), code(4), code(5)],
        ["low", "normal", "high", "urgent", "emergency"]
    );
}

/// An open anomaly on PMP-101 (bearing temperature beyond its warning limit): its id and version.
async fn hot_bearing_anomaly(db: &DatabaseConnection, r: &InspectionRound) -> (i64, i64) {
    let tech = technician(db).await;
    let temp = checkpoint_id(db, "TEMP-BRG").await;
    let hot = record_inspection_result(
        db,
        RecordInspectionResultInput {
            numeric_value: Some(88.0),
            comment: Some("Hot".into()),
            ..record(r.id, temp)
        },
        tech,
    )
    .await
    .expect("record");
    open_anomaly(db, &format!("result_id = {}", hot.id)).await
}

/// The anomaly marked "revue permis requise": its new version.
async fn require_permit_review(db: &DatabaseConnection, anomaly_id: i64) -> i64 {
    db.execute(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        "UPDATE inspection_anomalies SET requires_permit_review = 1, row_version = row_version + 1 WHERE id = ?",
        [anomaly_id.into()],
    ))
    .await
    .expect("review flag");
    scalar_i64(
        db,
        &format!("SELECT row_version FROM inspection_anomalies WHERE id = {anomaly_id}"),
    )
    .await
}

/// AU-72: the anomaly's "revue permis requise" requires the permit on the work order raised from it.
#[tokio::test]
async fn a_work_order_from_an_anomaly_keeps_its_permit_review() {
    let db = setup().await;
    let r = scheduled_round(&db).await;
    let admin = admin_user(&db).await;
    let (anomaly_id, _) = hot_bearing_anomaly(&db, &r).await;
    let rv = require_permit_review(&db, anomaly_id).await;
    let (wo, _) = routing::route_inspection_anomaly_to_wo(
        &db,
        anomaly_id,
        rv,
        admin,
        "corrective".into(),
        Some("Replace drive-end bearing on PMP-101".into()),
        None,
        None,
        Some(false),
    )
    .await
    .expect("route to WO");
    assert!(wo.requires_permit, "the anomaly's permit review");
    assert_eq!(wo.permit_rule_code, None, "no plant rule configured");
}

/// Owner decision D2 (a), audit finding AU-04 (with AU-72): the work order raised from an anomaly
/// gets the plant's permit rule as well as the anomaly's permit review; both apply.
#[tokio::test]
async fn a_work_order_from_an_anomaly_gets_the_plant_rule_and_the_permit_review() {
    let db = setup().await;
    crate::permit::requirement_rules::add_published_rule(
        &db,
        "CORRECTIVE_LOTO",
        serde_json::json!({ "work_type_code": "corrective", "permit_type_code": "loto" }),
    )
    .await;
    let r = scheduled_round(&db).await;
    let admin = admin_user(&db).await;
    let (anomaly_id, _) = hot_bearing_anomaly(&db, &r).await;
    let rv = require_permit_review(&db, anomaly_id).await;
    let (wo, anomaly) = routing::route_inspection_anomaly_to_wo(
        &db,
        anomaly_id,
        rv,
        admin,
        "corrective".into(),
        Some("Replace drive-end bearing on PMP-101".into()),
        None,
        None,
        Some(false),
    )
    .await
    .expect("route to WO");
    assert!(anomaly.requires_permit_review, "the review flag is kept");
    assert!(wo.requires_permit);
    assert_eq!(wo.permit_rule_code.as_deref(), Some("CORRECTIVE_LOTO"));
    assert_eq!(wo.permit_rule_permit_type.as_deref(), Some("loto"));
}

// ── AU-71: a follow-up and its link to the anomaly are written together ──────────────────────

async fn follow_ups_of(db: &DatabaseConnection, anomaly_id: i64) -> (i64, i64) {
    (
        scalar_i64(
            db,
            &format!("SELECT COUNT(*) FROM intervention_requests WHERE source_inspection_anomaly_id = {anomaly_id}"),
        )
        .await,
        scalar_i64(
            db,
            &format!("SELECT COUNT(*) FROM work_orders WHERE source_inspection_anomaly_id = {anomaly_id}"),
        )
        .await,
    )
}

/// The same anomaly sent twice at once (a double click, two screens): one request, linked; the
/// other submission is refused as changed elsewhere.
#[tokio::test]
async fn a_double_submit_writes_one_request() {
    let db = setup().await;
    let r = scheduled_round(&db).await;
    let admin = admin_user(&db).await;
    let (anomaly_id, rv) = hot_bearing_anomaly(&db, &r).await;
    let submit = || {
        routing::route_inspection_anomaly_to_di(
            &db,
            anomaly_id,
            rv,
            admin,
            Some("Hot bearing".into()),
            None,
            None,
            Some(false),
        )
    };
    let (first, second) = tokio::join!(submit(), submit());
    let (ok, refused) = match (first, second) {
        (Ok(done), Err(e)) | (Err(e), Ok(done)) => (done, e),
        other => panic!("expected one request and one refusal, got {other:?}"),
    };
    assert_validation::<()>(Err(refused), "GATE_RECORD_CHANGED_ELSEWHERE");
    assert_eq!(follow_ups_of(&db, anomaly_id).await, (1, 0), "one request");
    assert_eq!(ok.1.linked_di_id, Some(ok.0.id));
    assert_eq!(ok.1.resolution_status, "triaged");
}

/// The anomaly changed between its read and its link (here by a trigger standing for another
/// writer): nothing is kept, neither the follow-up nor a half link, and the version error is
/// returned; the anomaly stays open.
#[tokio::test]
async fn a_stale_anomaly_keeps_no_follow_up() {
    let db = setup().await;
    let r = scheduled_round(&db).await;
    let admin = admin_user(&db).await;
    let (anomaly_id, rv) = hot_bearing_anomaly(&db, &r).await;

    // A version already stale when sent.
    assert_validation(
        routing::route_inspection_anomaly_to_di(
            &db,
            anomaly_id,
            rv - 1,
            admin,
            Some("Hot".into()),
            None,
            None,
            Some(false),
        )
        .await,
        "GATE_RECORD_CHANGED_ELSEWHERE",
    );

    // Changed by another writer while the follow-up is written.
    for sql in [
        "CREATE TRIGGER au71_di AFTER INSERT ON intervention_requests WHEN NEW.source_inspection_anomaly_id IS NOT NULL \
         BEGIN UPDATE inspection_anomalies SET row_version = row_version + 1 WHERE id = NEW.source_inspection_anomaly_id; END",
        "CREATE TRIGGER au71_wo AFTER INSERT ON work_orders WHEN NEW.source_inspection_anomaly_id IS NOT NULL \
         BEGIN UPDATE inspection_anomalies SET row_version = row_version + 1 WHERE id = NEW.source_inspection_anomaly_id; END",
    ] {
        db.execute(Statement::from_string(DbBackend::Sqlite, sql.to_string()))
            .await
            .expect("trigger");
    }
    assert_validation(
        routing::route_inspection_anomaly_to_di(
            &db,
            anomaly_id,
            rv,
            admin,
            Some("Hot".into()),
            None,
            None,
            Some(false),
        )
        .await,
        "GATE_RECORD_CHANGED_ELSEWHERE",
    );
    assert_validation(
        routing::route_inspection_anomaly_to_wo(
            &db,
            anomaly_id,
            rv,
            admin,
            "corrective".into(),
            Some("Hot".into()),
            None,
            None,
            Some(false),
        )
        .await,
        "GATE_RECORD_CHANGED_ELSEWHERE",
    );
    assert_eq!(follow_ups_of(&db, anomaly_id).await, (0, 0), "nothing kept");
    let (still_open, same_rv) = open_anomaly(&db, &format!("id = {anomaly_id}")).await;
    assert_eq!(
        (still_open, same_rv),
        (anomaly_id, rv),
        "the anomaly is untouched and open"
    );
}

// ── AU-72 S4: received anomalies keep the decision rules ─────────────────────────────────────

/// Applies a received anomaly row as the inbox pass does (kept only when applied).
async fn apply_received_anomaly(
    db: &DatabaseConnection,
    sync_id: &str,
    payload: &serde_json::Map<String, serde_json::Value>,
) -> crate::sync::materialize::ApplyOutcome {
    use crate::sync::materialize::ApplyOutcome;
    use sea_orm::TransactionTrait;
    let layout = crate::sync::row_layout::layout(db, "inspection_anomalies")
        .await
        .expect("layout");
    let tx = db.begin().await.expect("begin");
    let outcome = crate::sync::row_codec::apply_row(
        &tx,
        &layout,
        sync_id,
        "upsert",
        &serde_json::to_string(payload).expect("json"),
    )
    .await
    .expect("apply");
    if matches!(outcome, ApplyOutcome::Applied | ApplyOutcome::Unchanged) {
        tx.commit().await.expect("commit");
    } else {
        tx.rollback().await.expect("rollback");
    }
    crate::sync::row_codec::clear_ref_cache();
    outcome
}

fn conflict_code(outcome: &crate::sync::materialize::ApplyOutcome) -> Option<&str> {
    match outcome {
        crate::sync::materialize::ApplyOutcome::Conflict { code, .. } => Some(code.as_str()),
        _ => None,
    }
}

/// A received anomaly row is refused when it clears "revue permis requise", closes the anomaly
/// without a decision, or reopens a decided one; a decision made as this PC makes it is applied.
#[tokio::test]
async fn a_received_anomaly_keeps_the_decision_rules() {
    use serde_json::{json, Value};
    let db = setup().await;
    let r = scheduled_round(&db).await;
    let (anomaly_id, _) = hot_bearing_anomaly(&db, &r).await;
    require_permit_review(&db, anomaly_id).await;
    let sync_id: String = db
        .query_one(Statement::from_string(
            DbBackend::Sqlite,
            format!("SELECT entity_sync_id FROM inspection_anomalies WHERE id = {anomaly_id}"),
        ))
        .await
        .expect("query")
        .expect("row")
        .try_get("", "entity_sync_id")
        .expect("sync id");
    let held = crate::permit::sync_check::local_wire(&db, "inspection_anomalies", &sync_id)
        .await
        .expect("wire")
        .expect("row");
    let with = |changes: &[(&str, Value)]| {
        let mut p = held.clone();
        for (k, v) in changes {
            p.insert((*k).to_string(), v.clone());
        }
        p
    };
    for (changes, expected) in [
        (
            vec![("requires_permit_review", json!(0))],
            "INSP_ANOMALY_PERMIT_REVIEW_CLEARED",
        ),
        (
            vec![("resolution_status", json!("resolved"))],
            "INSP_ANOMALY_DECISION_INVALID",
        ),
        (
            vec![
                ("resolution_status", json!("triaged")),
                ("routing_decision", json!("wo")),
            ],
            "INSP_ANOMALY_DECISION_INVALID",
        ),
    ] {
        let outcome = apply_received_anomaly(&db, &sync_id, &with(&changes)).await;
        assert_eq!(conflict_code(&outcome), Some(expected), "{changes:?}: {outcome:?}");
    }
    // Deferred as here: applied; then reopened elsewhere: refused.
    let deferred = with(&[
        ("resolution_status", json!("deferred")),
        ("routing_decision", json!("defer")),
    ]);
    let outcome = apply_received_anomaly(&db, &sync_id, &deferred).await;
    assert!(
        matches!(outcome, crate::sync::materialize::ApplyOutcome::Applied),
        "{outcome:?}"
    );
    let mut reopened = deferred.clone();
    reopened.insert("resolution_status".into(), json!("open"));
    reopened.insert("routing_decision".into(), Value::Null);
    let outcome = apply_received_anomaly(&db, &sync_id, &reopened).await;
    assert_eq!(
        conflict_code(&outcome),
        Some("INSP_ANOMALY_DECISION_INVALID"),
        "{outcome:?}"
    );
}

/// AU-72 R2-S4: a deferred anomaly routed on another PC (allowed here too: routing checks only the
/// link) is applied; its link, once set, is never removed or replaced by a received row
/// (`INSP_ANOMALY_LINK_CHANGED`); a deferred anomaly is never cancelled or reopened.
#[tokio::test]
async fn a_received_route_of_a_deferred_anomaly_is_applied_and_its_link_kept() {
    use serde_json::{json, Value};
    let db = setup().await;
    let r = scheduled_round(&db).await;
    let admin = admin_user(&db).await;
    let (anomaly_id, rv) = hot_bearing_anomaly(&db, &r).await;
    let deferred = routing::defer_inspection_anomaly(&db, anomaly_id, rv)
        .await
        .expect("defer");
    // Routed while deferred, as this PC allows: the row as the routing PC sends it.
    let (_, routed) = routing::route_inspection_anomaly_to_di(
        &db,
        anomaly_id,
        deferred.row_version,
        admin,
        Some("Bearing too hot on PMP-101".into()),
        None,
        None,
        Some(false),
    )
    .await
    .expect("route a deferred anomaly");
    assert_eq!(routed.resolution_status, "triaged");
    let sync_id = routed.entity_sync_id.clone();
    let sent = crate::permit::sync_check::local_wire(&db, "inspection_anomalies", &sync_id)
        .await
        .expect("wire")
        .expect("row");
    assert!(
        sent.get("linked_di_sync_id").and_then(Value::as_str).is_some(),
        "{sent:?}"
    );
    // This PC still holds it deferred.
    db.execute(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        "UPDATE inspection_anomalies SET resolution_status = 'deferred', routing_decision = 'defer', \
         linked_di_id = NULL WHERE id = ?",
        [anomaly_id.into()],
    ))
    .await
    .expect("held deferred");
    let held = crate::permit::sync_check::local_wire(&db, "inspection_anomalies", &sync_id)
        .await
        .expect("wire")
        .expect("row");
    let with = |base: &serde_json::Map<String, Value>, changes: &[(&str, Value)]| {
        let mut p = base.clone();
        for (k, v) in changes {
            p.insert((*k).to_string(), v.clone());
        }
        p
    };
    // A deferred anomaly cancelled or reopened elsewhere: refused.
    for status in ["cancelled", "open"] {
        let moved = with(
            &held,
            &[("resolution_status", json!(status)), ("routing_decision", Value::Null)],
        );
        let outcome = apply_received_anomaly(&db, &sync_id, &moved).await;
        assert_eq!(
            conflict_code(&outcome),
            Some("INSP_ANOMALY_DECISION_INVALID"),
            "{status}: {outcome:?}"
        );
    }
    // Routed elsewhere: applied, with its link.
    let outcome = apply_received_anomaly(&db, &sync_id, &sent).await;
    assert!(
        matches!(outcome, crate::sync::materialize::ApplyOutcome::Applied),
        "{outcome:?}"
    );
    assert_eq!(
        scalar_i64(
            &db,
            &format!(
                "SELECT COUNT(*) FROM inspection_anomalies WHERE id = {anomaly_id} AND resolution_status = 'triaged' \
                 AND linked_di_id IS NOT NULL"
            )
        )
        .await,
        1
    );
    // The link, once set, is never replaced or removed.
    for link in [json!("another-request"), Value::Null] {
        let changed = with(&sent, &[("linked_di_sync_id", link.clone())]);
        let outcome = apply_received_anomaly(&db, &sync_id, &changed).await;
        assert_eq!(
            conflict_code(&outcome),
            Some("INSP_ANOMALY_LINK_CHANGED"),
            "{link:?}: {outcome:?}"
        );
    }
}

// ── AU-72, CMMS Advisor decision (option B): a cancelled anomaly is never routed or deferred; a
// routed anomaly whose condition is gone is cancelled, its follow-up kept, its responsible told ──

/// The bearing reading of the round corrected into tolerance.
async fn correct_bearing_reading(db: &DatabaseConnection, r: &InspectionRound) {
    let tech = technician(db).await;
    let temp = checkpoint_id(db, "TEMP-BRG").await;
    record_inspection_result(
        db,
        RecordInspectionResultInput {
            numeric_value: Some(60.0),
            ..record(r.id, temp)
        },
        tech,
    )
    .await
    .expect("corrected");
}

/// Safety notices of the "originating anomaly cancelled" category to `user`.
async fn origin_cancelled_notices(db: &DatabaseConnection, user: i64) -> i64 {
    scalar_i64(
        db,
        &format!(
            "SELECT COUNT(*) FROM notifications n JOIN notification_events e ON e.id = n.notification_event_id \
             WHERE e.category_code = 'insp_anomaly_origin_cancelled' AND n.recipient_user_id = {user}"
        ),
    )
    .await
}

/// Option B: a cancelled anomaly (its reading corrected) can be neither routed nor deferred; the
/// condition back opens a new open anomaly, which holds the round review.
#[tokio::test]
async fn a_cancelled_anomaly_is_never_routed_or_deferred_and_a_recurrence_opens_a_new_one() {
    let db = setup().await;
    let r = scheduled_round(&db).await;
    let admin = admin_user(&db).await;
    let (anomaly_id, _) = hot_bearing_anomaly(&db, &r).await;
    correct_bearing_reading(&db, &r).await;
    let rv = scalar_i64(
        &db,
        &format!(
            "SELECT row_version FROM inspection_anomalies WHERE id = {anomaly_id} AND resolution_status = 'cancelled'"
        ),
    )
    .await;
    assert_validation(
        routing::defer_inspection_anomaly(&db, anomaly_id, rv).await,
        "GATE_INSP_ANOMALY_CANCELLED",
    );
    assert_validation(
        routing::route_inspection_anomaly_to_di(
            &db,
            anomaly_id,
            rv,
            admin,
            Some("Bearing".into()),
            None,
            None,
            Some(false),
        )
        .await,
        "GATE_INSP_ANOMALY_CANCELLED",
    );
    assert_validation(
        routing::route_inspection_anomaly_to_wo(
            &db,
            anomaly_id,
            rv,
            admin,
            "corrective".into(),
            Some("Bearing".into()),
            None,
            None,
            Some(false),
        )
        .await,
        "GATE_INSP_ANOMALY_CANCELLED",
    );
    // The condition back (a corrected reading still out of tolerance): its own new open anomaly.
    let (again, _) = hot_bearing_anomaly(&db, &r).await;
    assert_ne!(again, anomaly_id, "a new anomaly");
    assert_eq!(
        scalar_i64(
            &db,
            &format!(
                "SELECT COUNT(*) FROM inspection_anomalies WHERE round_id = {} AND resolution_status = 'open'",
                r.id
            ),
        )
        .await,
        1,
        "it holds the round review"
    );
}

/// Option B: an anomaly routed to a work order whose reading is then corrected is cancelled, its
/// decision and link kept; the work order is not changed (its permit review stays) and its
/// responsible is told; with no responsible, its planner.
#[tokio::test]
async fn a_routed_anomaly_cancelled_keeps_its_work_order_and_tells_its_responsible() {
    for case in ["responsible", "planner"] {
        let db = setup().await;
        let admin = admin_user(&db).await;
        let responsible = i64::from(crate::auth::scope_tests::user(&db, "insp_wo_responsible").await);
        let planner = i64::from(crate::auth::scope_tests::user(&db, "insp_wo_planner").await);
        let (responsible_of_wo, told, not_told) = if case == "responsible" {
            (Some(responsible), responsible, Some(planner))
        } else {
            (None, planner, None)
        };
        let planner_of_wo = Some(planner);
        let r = scheduled_round(&db).await;
        let (anomaly_id, _) = hot_bearing_anomaly(&db, &r).await;
        let rv = require_permit_review(&db, anomaly_id).await;
        let (wo, _) = routing::route_inspection_anomaly_to_wo(
            &db,
            anomaly_id,
            rv,
            admin,
            "corrective".into(),
            Some("Replace drive-end bearing on PMP-101".into()),
            None,
            None,
            Some(false),
        )
        .await
        .expect("route to WO");
        assert!(wo.requires_permit);
        db.execute(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "UPDATE work_orders SET primary_responsible_id = ?, planner_id = ? WHERE id = ?",
            [responsible_of_wo.into(), planner_of_wo.into(), wo.id.into()],
        ))
        .await
        .expect("people of the work order");
        let before = origin_cancelled_notices(&db, told).await;
        let wo_version = scalar_i64(
            &db,
            &format!("SELECT row_version FROM work_orders WHERE id = {}", wo.id),
        )
        .await;
        correct_bearing_reading(&db, &r).await;
        assert_eq!(
            scalar_i64(
                &db,
                &format!(
                    "SELECT COUNT(*) FROM inspection_anomalies WHERE id = {anomaly_id} AND resolution_status = 'cancelled' \
                     AND routing_decision = 'wo' AND linked_work_order_id = {} AND requires_permit_review = 1",
                    wo.id
                ),
            )
            .await,
            1,
            "{case}: cancelled, its decision, link and permit review kept"
        );
        assert_eq!(
            scalar_i64(
                &db,
                &format!(
                    "SELECT COUNT(*) FROM work_orders WHERE id = {} AND requires_permit = 1 AND row_version = {wo_version}",
                    wo.id
                ),
            )
            .await,
            1,
            "{case}: the work order is not changed"
        );
        assert_eq!(origin_cancelled_notices(&db, told).await, before + 1, "{case}: told");
        if let Some(other) = not_told {
            assert_eq!(
                origin_cancelled_notices(&db, other).await,
                0,
                "only the responsible when there is one"
            );
        }
    }
}

/// Option B on arrival: a received route or deferral of an anomaly cancelled here is refused; a
/// received cancel of an anomaly routed here (its link kept) is applied and its responsible here told.
#[tokio::test]
async fn a_received_cancel_of_a_routed_anomaly_is_applied_and_a_route_of_a_cancelled_one_refused() {
    use serde_json::{json, Value};
    let db = setup().await;
    let r = scheduled_round(&db).await;
    let admin = admin_user(&db).await;
    let responsible = i64::from(crate::auth::scope_tests::user(&db, "insp_rx_responsible").await);
    let (anomaly_id, rv) = hot_bearing_anomaly(&db, &r).await;
    let (wo, routed) = routing::route_inspection_anomaly_to_wo(
        &db,
        anomaly_id,
        rv,
        admin,
        "corrective".into(),
        Some("Replace drive-end bearing on PMP-101".into()),
        None,
        None,
        Some(false),
    )
    .await
    .expect("route to WO");
    db.execute(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        "UPDATE work_orders SET primary_responsible_id = ? WHERE id = ?",
        [responsible.into(), wo.id.into()],
    ))
    .await
    .expect("responsible");
    let sync_id = routed.entity_sync_id.clone();
    let routed_row = crate::permit::sync_check::local_wire(&db, "inspection_anomalies", &sync_id)
        .await
        .expect("wire")
        .expect("row");
    let mut cancelled = routed_row.clone();
    cancelled.insert("resolution_status".into(), json!("cancelled"));
    let outcome = apply_received_anomaly(&db, &sync_id, &cancelled).await;
    assert!(
        matches!(outcome, crate::sync::materialize::ApplyOutcome::Applied),
        "{outcome:?}"
    );
    assert_eq!(origin_cancelled_notices(&db, responsible).await, 1, "told here too");
    // Cancelled here: a received route (back to triaged) or deferral is refused.
    let mut deferred = cancelled.clone();
    deferred.insert("resolution_status".into(), json!("deferred"));
    deferred.insert("routing_decision".into(), json!("defer"));
    deferred.insert("linked_work_order_sync_id".into(), Value::Null);
    for (row, expected) in [
        (routed_row, "INSP_ANOMALY_DECISION_INVALID"),
        (deferred, "INSP_ANOMALY_LINK_CHANGED"),
    ] {
        let outcome = apply_received_anomaly(&db, &sync_id, &row).await;
        assert_eq!(conflict_code(&outcome), Some(expected), "{outcome:?}");
    }
}

/// Option B, request-linked (AU-72 R4-N6): an anomaly routed to a request whose reading is then
/// corrected is cancelled with its link kept; the request is not changed and its reviewer is told
/// (a request has no responsible or planner), not the inspection technician.
#[tokio::test]
async fn a_request_linked_anomaly_cancelled_keeps_its_request_and_tells_its_reviewer() {
    let db = setup().await;
    let r = scheduled_round(&db).await;
    let admin = admin_user(&db).await;
    let reviewer = i64::from(crate::auth::scope_tests::user(&db, "insp_di_reviewer").await);
    let bystander = i64::from(crate::auth::scope_tests::user(&db, "insp_di_bystander").await);
    let (anomaly_id, rv) = hot_bearing_anomaly(&db, &r).await;
    let (di, _) = routing::route_inspection_anomaly_to_di(
        &db,
        anomaly_id,
        rv,
        admin,
        Some("Bearing too hot on PMP-101".into()),
        None,
        None,
        Some(false),
    )
    .await
    .expect("route to DI");
    db.execute(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        "UPDATE intervention_requests SET reviewer_id = ? WHERE id = ?",
        [reviewer.into(), di.id.into()],
    ))
    .await
    .expect("reviewer");
    let di_version = scalar_i64(
        &db,
        &format!("SELECT row_version FROM intervention_requests WHERE id = {}", di.id),
    )
    .await;
    correct_bearing_reading(&db, &r).await;
    assert_eq!(
        scalar_i64(
            &db,
            &format!(
                "SELECT COUNT(*) FROM inspection_anomalies WHERE id = {anomaly_id} AND resolution_status = 'cancelled' \
                 AND routing_decision = 'di' AND linked_di_id = {}",
                di.id
            ),
        )
        .await,
        1,
        "cancelled, its decision and link kept"
    );
    assert_eq!(
        scalar_i64(
            &db,
            &format!("SELECT row_version FROM intervention_requests WHERE id = {}", di.id),
        )
        .await,
        di_version,
        "the request is not changed"
    );
    assert_eq!(origin_cancelled_notices(&db, reviewer).await, 1, "its reviewer is told");
    assert_eq!(origin_cancelled_notices(&db, bystander).await, 0);
    assert_eq!(
        scalar_i64(
            &db,
            "SELECT COUNT(*) FROM notifications n JOIN notification_events e ON e.id = n.notification_event_id \
             WHERE e.category_code = 'insp_anomaly_origin_cancelled' \
               AND (n.body LIKE '%corrected%' OR n.body LIKE '%corrigée%')",
        )
        .await,
        0,
        "the text claims no cause"
    );
}

// ── CMMS Advisor decision, 2026-12-22: a danger to people is said by a person, never guessed from
// the severity of the finding ──

/// The failed yes/no guard check of a new round (no equipment on it): its anomaly and version.
async fn missing_guard_anomaly(db: &DatabaseConnection) -> (i64, i64) {
    let r = scheduled_round(db).await;
    let guard = checkpoint_id(db, "GUARD").await;
    let res = record_inspection_result(
        db,
        RecordInspectionResultInput {
            boolean_value: Some(false),
            ..record(r.id, guard)
        },
        technician(db).await,
    )
    .await
    .expect("record");
    assert_eq!(res.result_status, "fail");
    open_anomaly(db, &format!("result_id = {}", res.id)).await
}

async fn severity_of(db: &DatabaseConnection, anomaly_id: i64) -> i64 {
    scalar_i64(
        db,
        &format!("SELECT severity FROM inspection_anomalies WHERE id = {anomaly_id}"),
    )
    .await
}

/// Safety alerts raised on this PC (`received_notice::announce_di_safety_alert`).
async fn safety_alerts(db: &DatabaseConnection) -> i64 {
    scalar_i64(
        db,
        &format!(
            "SELECT COUNT(*) FROM notification_events WHERE category_code = '{}'",
            crate::settings::received_notice::DI_SAFETY_ALERT_CATEGORY
        ),
    )
    .await
}

/// The urgency code of a work order, and whether its permit comes from a safety request.
async fn urgency_and_safety_origin(db: &DatabaseConnection, wo_id: i64) -> (String, i64) {
    let row = db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT v.code AS code, wo.permit_from_safety_di AS safety_di FROM work_orders wo \
             JOIN reference_values v ON v.id = wo.urgency_id WHERE wo.id = ?",
            [wo_id.into()],
        ))
        .await
        .expect("query")
        .expect("work order with an urgency");
    (
        row.try_get("", "code").expect("code"),
        row.try_get("", "safety_di").expect("safety origin"),
    )
}

#[tokio::test]
async fn only_a_reading_beyond_its_limits_is_severity_4() {
    let db = setup().await;
    let (guard, _) = missing_guard_anomaly(&db).await;
    assert_eq!(severity_of(&db, guard).await, 3, "a failed yes/no check");
    let round_id = scalar_i64(
        &db,
        &format!("SELECT round_id FROM inspection_anomalies WHERE id = {guard}"),
    )
    .await;
    let r = round(&db, round_id).await;
    let (hot, _) = hot_bearing_anomaly(&db, &r).await;
    assert_eq!(severity_of(&db, hot).await, 4, "a reading beyond its limits");

    // A visual check: failed 3, to watch 2, its missing mandatory photo 3.
    let visual = checkpoint_id(&db, "VIS-LEAK").await;
    for (status, severity) in [("fail", 3), ("warning", 2)] {
        let res = record_inspection_result(
            &db,
            RecordInspectionResultInput {
                result_status: Some(status.into()),
                ..record(r.id, visual)
            },
            technician(&db).await,
        )
        .await
        .expect("record");
        for (kind, expected) in [("threshold_breach", severity), ("missing_mandatory_photo", 3)] {
            let (id, _) = open_anomaly(&db, &format!("result_id = {} AND anomaly_type = '{kind}'", res.id)).await;
            assert_eq!(severity_of(&db, id).await, expected, "{status}: {kind}");
        }
    }
}

#[tokio::test]
async fn a_request_without_danger_is_not_flagged_whatever_the_severity() {
    let db = setup().await;
    let r = scheduled_round(&db).await;
    let admin = admin_user(&db).await;
    let (anomaly_id, rv) = hot_bearing_anomaly(&db, &r).await;
    assert_eq!(severity_of(&db, anomaly_id).await, 4);
    let (di, _) = routing::route_inspection_anomaly_to_di(
        &db,
        anomaly_id,
        rv,
        admin,
        Some("Hot bearing".into()),
        None,
        None,
        Some(false),
    )
    .await
    .expect("request");
    assert!(!di.safety_flag, "nobody said there was a danger");
    assert_eq!(di.reported_urgency, "urgent", "the urgency of severity 4");
    assert_eq!(safety_alerts(&db).await, 0, "nobody is alerted");
}

#[tokio::test]
async fn a_request_with_a_danger_is_flagged_urgent_and_alerted() {
    let db = setup().await;
    let admin = admin_user(&db).await;
    let pump = scalar_i64(&db, "SELECT id FROM equipment WHERE asset_id_code = 'PMP-101'").await;
    let (anomaly_id, rv) = missing_guard_anomaly(&db).await;
    assert_eq!(severity_of(&db, anomaly_id).await, 3);
    let (di, _) = routing::route_inspection_anomaly_to_di(
        &db,
        anomaly_id,
        rv,
        admin,
        Some("Guard missing".into()),
        Some("Coupling exposed on the walkway".into()),
        Some(pump),
        Some(true),
    )
    .await
    .expect("request");
    assert!(di.safety_flag);
    assert_eq!(di.reported_urgency, "urgent", "raised from high");
    assert_eq!(safety_alerts(&db).await, 1);
}

#[tokio::test]
async fn a_follow_up_without_the_safety_answer_is_refused() {
    let db = setup().await;
    let r = scheduled_round(&db).await;
    let admin = admin_user(&db).await;
    let (anomaly_id, rv) = hot_bearing_anomaly(&db, &r).await;
    let title = || Some("Hot bearing".to_string());
    assert_validation(
        routing::route_inspection_anomaly_to_di(&db, anomaly_id, rv, admin, title(), None, None, None).await,
        "GATE_INSP_SAFETY_ANSWER_REQUIRED",
    );
    assert_validation(
        routing::route_inspection_anomaly_to_wo(
            &db,
            anomaly_id,
            rv,
            admin,
            "corrective".into(),
            title(),
            None,
            None,
            None,
        )
        .await,
        "GATE_INSP_SAFETY_ANSWER_REQUIRED",
    );
    assert_eq!(follow_ups_of(&db, anomaly_id).await, (0, 0), "nothing written");
    assert_eq!(
        open_anomaly(&db, &format!("id = {anomaly_id}")).await,
        (anomaly_id, rv),
        "the finding stays open"
    );
}

#[tokio::test]
async fn a_work_order_is_urgent_with_a_permit_only_when_there_is_a_danger() {
    for (danger, urgency) in [(true, "urgent"), (false, "high")] {
        let db = setup().await;
        let admin = admin_user(&db).await;
        let pump = scalar_i64(&db, "SELECT id FROM equipment WHERE asset_id_code = 'PMP-101'").await;
        let (anomaly_id, rv) = missing_guard_anomaly(&db).await;
        let (wo, _) = routing::route_inspection_anomaly_to_wo(
            &db,
            anomaly_id,
            rv,
            admin,
            "corrective".into(),
            Some("Refit the guard".into()),
            None,
            Some(pump),
            Some(danger),
        )
        .await
        .expect("work order");
        assert_eq!(wo.requires_permit, danger, "danger {danger}");
        assert_eq!(
            urgency_and_safety_origin(&db, wo.id).await,
            (urgency.to_string(), 0),
            "danger {danger}: the permit does not come from a safety request"
        );
    }
}

/// PCs on either side of the change exchange their findings: a failed check received with 3 or with
/// the older 4 is applied as sent.
#[tokio::test]
async fn a_received_finding_keeps_its_severity_3_or_4() {
    let db = setup().await;
    let (anomaly_id, _) = missing_guard_anomaly(&db).await;
    let sync_id: String = db
        .query_one(Statement::from_string(
            DbBackend::Sqlite,
            format!("SELECT entity_sync_id FROM inspection_anomalies WHERE id = {anomaly_id}"),
        ))
        .await
        .expect("query")
        .expect("row")
        .try_get("", "entity_sync_id")
        .expect("sync id");
    let mut sent = crate::permit::sync_check::local_wire(&db, "inspection_anomalies", &sync_id)
        .await
        .expect("wire")
        .expect("row");
    for severity in [4, 3] {
        sent.insert("severity".into(), serde_json::json!(severity));
        let outcome = apply_received_anomaly(&db, &sync_id, &sent).await;
        assert!(
            matches!(outcome, crate::sync::materialize::ApplyOutcome::Applied),
            "{severity}: {outcome:?}"
        );
        assert_eq!(severity_of(&db, anomaly_id).await, severity);
    }
}

// ── Through the commands ─────────────────────────────────────────────────────────────────────────

/// An application state signed in as the administrator (a session row stored, as at sign-in).
async fn signed_in_admin(db: &DatabaseConnection) -> crate::state::AppState {
    db.execute(Statement::from_string(
        DbBackend::Sqlite,
        "UPDATE user_accounts SET force_password_change = 0 WHERE username = 'admin'".to_string(),
    ))
    .await
    .expect("password already changed");
    let user_id = i32::try_from(admin_user(db).await).expect("user id");
    let state = crate::state::AppState::new(db.clone());
    let (session_id, expires) = {
        let mut guard = state.session.write().await;
        guard.create_session(crate::auth::session_manager::AuthenticatedUser {
            user_id,
            username: "admin".into(),
            display_name: None,
            is_admin: true,
            force_password_change: false,
            tenant_id: "tenant-test".into(),
            token_tenant_id: "tenant-test".into(),
        });
        let current = guard.current.as_ref().expect("session");
        (current.session_db_id.clone(), current.expires_at.to_rfc3339())
    };
    crate::auth::session_manager::create_session_record(db, &session_id, user_id, &expires)
        .await
        .expect("stored session");
    state
}

/// What the screen sends to follow up `anomaly_id`, the danger answer given as `danger` (left out
/// when `None`).
fn follow_up_json(anomaly_id: i64, rv: i64, pump: i64, danger: Option<serde_json::Value>) -> serde_json::Value {
    let mut input = serde_json::json!({
        "anomaly_id": anomaly_id,
        "expected_row_version": rv,
        "type_code": "corrective",
        "title": "Refit the guard",
        "description": "Coupling exposed",
        "equipment_id": pump,
    });
    if let Some(danger) = danger {
        input["danger_to_people"] = danger;
    }
    input
}

#[tokio::test]
async fn a_command_input_without_the_danger_answer_is_read_as_none_and_refused() {
    let db = setup().await;
    let state = signed_in_admin(&db).await;
    let pump = scalar_i64(&db, "SELECT id FROM equipment WHERE asset_id_code = 'PMP-101'").await;
    let (anomaly_id, rv) = missing_guard_anomaly(&db).await;
    for danger in [None, Some(serde_json::Value::Null)] {
        let json = follow_up_json(anomaly_id, rv, pump, danger);
        let di: crate::commands::inspection::RouteInspectionAnomalyToDiInput =
            serde_json::from_value(json.clone()).expect("request input");
        assert_eq!(di.danger_to_people, None, "{json}");
        assert_validation(
            crate::commands::inspection::route_inspection_anomaly_to_di_impl(&state, di).await,
            "GATE_INSP_SAFETY_ANSWER_REQUIRED",
        );
        let wo: crate::commands::inspection::RouteInspectionAnomalyToWoInput =
            serde_json::from_value(json.clone()).expect("work order input");
        assert_eq!(wo.danger_to_people, None, "{json}");
        assert_validation(
            crate::commands::inspection::route_inspection_anomaly_to_wo_impl(&state, wo).await,
            "GATE_INSP_SAFETY_ANSWER_REQUIRED",
        );
    }
    assert_eq!(follow_ups_of(&db, anomaly_id).await, (0, 0), "nothing written");
}

/// The details of the only `created` event `table` keeps for a follow-up.
async fn created_event_details(db: &DatabaseConnection, table: &str, column: &str, id: i64) -> serde_json::Value {
    let rows = db
        .query_all(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            format!("SELECT details_json FROM {table} WHERE {column} = ? AND action = 'created'"),
            [id.into()],
        ))
        .await
        .expect("query");
    assert_eq!(rows.len(), 1, "{table}");
    let details: String = rows[0].try_get("", "details_json").expect("details");
    serde_json::from_str(&details).expect("json")
}

#[tokio::test]
async fn the_danger_answer_yes_or_no_is_audited_on_both_follow_ups() {
    for danger in [true, false] {
        let expected = serde_json::json!({ "danger_to_people": danger });

        let db = setup().await;
        let state = signed_in_admin(&db).await;
        let pump = scalar_i64(&db, "SELECT id FROM equipment WHERE asset_id_code = 'PMP-101'").await;
        let (anomaly_id, rv) = missing_guard_anomaly(&db).await;
        let json = follow_up_json(anomaly_id, rv, pump, Some(danger.into()));
        let (di, _) = crate::commands::inspection::route_inspection_anomaly_to_di_impl(
            &state,
            serde_json::from_value(json).expect("request input"),
        )
        .await
        .expect("request");
        assert_eq!(
            created_event_details(&db, "di_change_events", "di_id", di.id).await,
            expected
        );

        let db = setup().await;
        let state = signed_in_admin(&db).await;
        let pump = scalar_i64(&db, "SELECT id FROM equipment WHERE asset_id_code = 'PMP-101'").await;
        let (anomaly_id, rv) = missing_guard_anomaly(&db).await;
        let json = follow_up_json(anomaly_id, rv, pump, Some(danger.into()));
        let (wo, _) = crate::commands::inspection::route_inspection_anomaly_to_wo_impl(
            &state,
            serde_json::from_value(json).expect("work order input"),
        )
        .await
        .expect("work order");
        assert_eq!(
            created_event_details(&db, "wo_change_events", "wo_id", wo.id).await,
            expected
        );
    }
}

#[tokio::test]
async fn the_general_work_order_command_refuses_a_finding() {
    let db = setup().await;
    let state = signed_in_admin(&db).await;
    let pump = scalar_i64(&db, "SELECT id FROM equipment WHERE asset_id_code = 'PMP-101'").await;
    let (anomaly_id, _) = missing_guard_anomaly(&db).await;
    let input = |finding: Option<i64>| -> crate::wo::domain::WoCreateInput {
        serde_json::from_value(serde_json::json!({
            "type_code": "corrective",
            "equipment_id": pump,
            "source_inspection_anomaly_id": finding,
            "title": "Refit the guard",
            "creator_id": 0,
        }))
        .expect("input")
    };
    assert_validation(
        crate::commands::wo::create_wo_impl(&state, input(Some(anomaly_id))).await,
        "GATE_INSP_FOLLOW_UP_FROM_FINDING_ONLY",
    );
    assert_eq!(follow_ups_of(&db, anomaly_id).await, (0, 0), "nothing written");
    crate::commands::wo::create_wo_impl(&state, input(None))
        .await
        .expect("the same work order without the finding");
}

#[tokio::test]
async fn the_general_request_command_refuses_a_finding() {
    let db = setup().await;
    let state = signed_in_admin(&db).await;
    let pump = scalar_i64(&db, "SELECT id FROM equipment WHERE asset_id_code = 'PMP-101'").await;
    let (anomaly_id, _) = missing_guard_anomaly(&db).await;
    let input = |finding: Option<i64>| -> crate::di::queries::DiCreateInput {
        serde_json::from_value(serde_json::json!({
            "equipment_id": pump,
            "org_node_id": 1,
            "title": "Guard missing",
            "description": "Coupling exposed on the walkway",
            "origin_type": "inspection",
            "impact_level": "unknown",
            "production_impact": false,
            "safety_flag": false,
            "environmental_flag": false,
            "quality_flag": false,
            "reported_urgency": "normal",
            "submitter_id": 0,
            "source_inspection_anomaly_id": finding,
        }))
        .expect("input")
    };
    assert_validation(
        crate::commands::di::create_di_impl(&state, input(Some(anomaly_id))).await,
        "GATE_INSP_FOLLOW_UP_FROM_FINDING_ONLY",
    );
    assert_eq!(follow_ups_of(&db, anomaly_id).await, (0, 0), "nothing written");
    crate::commands::di::create_di_impl(&state, input(None))
        .await
        .expect("the same request without the finding");
}
