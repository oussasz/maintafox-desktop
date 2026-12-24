//! Consolidated WO test suite for Option B lifecycle.

#[cfg(test)]
mod tests {
    use sea_orm::{ConnectionTrait, DbBackend, Statement};

    use crate::di::queries::{create_intervention_request, DiCreateInput};
    use crate::errors::AppError;
    use crate::wo::analytics;
    use crate::wo::audit;
    use crate::wo::closeout::{
        self, SaveFailureDetailInput, SaveVerificationInput, UpdateWoRcaInput, WoCloseInput, WoReopenInput,
    };
    use crate::wo::costs;
    use crate::wo::delay::{self, OpenDowntimeInput};
    use crate::wo::domain::{guard_wo_transition, WoCreateInput, WoStatus};
    use crate::wo::execution::{
        self, WoAssignInput, WoMechCompleteInput, WoPauseInput, WoPlanInput, WoResumeInput, WoStartInput,
    };
    use crate::wo::labor::{self, AddLaborInput};
    use crate::wo::parts::{self, AddPartInput};
    use crate::wo::queries;
    use crate::wo::tasks::{self, AddTaskInput};
    use crate::wo::workflow::actions::mark_ready::{mark_wo_ready, WoMarkReadyInput};
    use crate::wo::workflow::actions::submit::{submit_wo, WoSubmitInput};

    async fn setup() -> sea_orm::DatabaseConnection {
        crate::db::test_db::seeded().await
    }

    async fn resolve_delay_reason_id(db: &sea_orm::DatabaseConnection, code: &str) -> i64 {
        let row = db
            .query_one(Statement::from_sql_and_values(
                DbBackend::Sqlite,
                "SELECT rv.id AS id \
                 FROM reference_values rv \
                 INNER JOIN reference_sets rs ON rs.id = rv.set_id \
                 INNER JOIN reference_domains rd ON rd.id = rs.domain_id \
                 WHERE UPPER(TRIM(rd.code)) = 'WORK.DELAY_REASONS' \
                   AND UPPER(TRIM(rv.code)) = UPPER(TRIM(?)) \
                   AND rv.is_active = 1 \
                   AND rs.status = 'published' \
                 LIMIT 1",
                [code.into()],
            ))
            .await
            .expect("delay reason query")
            .expect("WORK.DELAY_REASONS value must be seeded");
        row.try_get::<i64>("", "id").expect("id")
    }

    async fn admin_id(db: &sea_orm::DatabaseConnection) -> i64 {
        let row = db
            .query_one(Statement::from_string(
                DbBackend::Sqlite,
                "SELECT id FROM user_accounts WHERE username = 'admin' LIMIT 1".to_string(),
            ))
            .await
            .expect("query")
            .expect("admin user must exist");
        row.try_get::<i64>("", "id").expect("decode admin id")
    }

    async fn create_verifier(db: &sea_orm::DatabaseConnection, username: &str) -> i64 {
        let now = chrono::Utc::now().to_rfc3339();
        let entity_sync_id = format!("{username}-sync");
        let display_name = format!("{username} display");

        db.execute(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "INSERT INTO user_accounts \
             (entity_sync_id, username, display_name, identity_mode, password_hash, \
              is_active, is_admin, force_password_change, failed_login_attempts, \
              created_at, updated_at, row_version) \
             VALUES (?, ?, ?, 'local', 'no-login-needed', 1, 0, 0, 0, ?, ?, 1)",
            [
                entity_sync_id.into(),
                username.to_string().into(),
                display_name.into(),
                now.clone().into(),
                now.into(),
            ],
        ))
        .await
        .expect("insert verifier user");

        let row = db
            .query_one(Statement::from_sql_and_values(
                DbBackend::Sqlite,
                "SELECT id FROM user_accounts WHERE username = ? LIMIT 1",
                [username.to_string().into()],
            ))
            .await
            .expect("query verifier")
            .expect("verifier should exist");
        row.try_get::<i64>("", "id").expect("decode verifier id")
    }

    /// Insert a minimal equipment row (id=1) for readiness gate.
    async fn seed_test_equipment(db: &sea_orm::DatabaseConnection) {
        // Ensure org scaffolding for installed_at_node_id FK
        let _ = db
            .execute(Statement::from_string(
                DbBackend::Sqlite,
                "INSERT OR IGNORE INTO org_structure_models \
                 (id, entity_sync_id, version_number, status, created_at, updated_at) \
                 VALUES (1, 'test-model-001', 1, 'active', datetime('now'), datetime('now'));"
                    .to_string(),
            ))
            .await;

        db.execute(Statement::from_string(
            DbBackend::Sqlite,
            "INSERT OR IGNORE INTO org_node_types \
             (id, entity_sync_id, structure_model_id, code, label, is_active, created_at, updated_at) \
             VALUES (1, 'test-type-001', 1, 'SITE', 'Site', 1, datetime('now'), datetime('now'));"
                .to_string(),
        ))
        .await
        .expect("insert org_node_types");

        db.execute(Statement::from_string(
            DbBackend::Sqlite,
            "INSERT OR IGNORE INTO org_nodes \
             (id, entity_sync_id, code, name, node_type_id, status, created_at, updated_at, structure_model_id) \
             VALUES (1, 'test-org-001', 'SITE-001', 'Test Site', 1, 'active', \
                     datetime('now'), datetime('now'), 1);"
                .to_string(),
        ))
        .await
        .expect("insert org_nodes");

        db.execute(Statement::from_string(
            DbBackend::Sqlite,
            "INSERT OR IGNORE INTO equipment \
             (id, entity_sync_id, asset_id_code, name, lifecycle_status, installed_at_node_id, \
              created_at, updated_at) \
             VALUES (1, 'test-eq-001', 'EQ-TEST-001', 'Test Equipment', 'active_in_service', 1, \
                     datetime('now'), datetime('now'));"
                .to_string(),
        ))
        .await
        .expect("insert test equipment");

        db.execute(Statement::from_string(
            DbBackend::Sqlite,
            "UPDATE equipment SET installed_at_node_id = 1 \
             WHERE id = 1 AND installed_at_node_id IS NULL;"
                .to_string(),
        ))
        .await
        .expect("ensure installed_at_node_id");
    }

    async fn create_wo_draft(db: &sea_orm::DatabaseConnection, title: &str) -> crate::wo::domain::WorkOrder {
        seed_test_equipment(db).await;
        let actor = admin_id(db).await;
        queries::create_work_order(
            db,
            WoCreateInput {
                type_code: "corrective".into(),
                equipment_id: Some(1),
                location_id: None,
                source_di_id: None,
                source_inspection_anomaly_id: None,
                source_ram_ishikawa_diagram_id: None,
                source_ishikawa_flow_node_id: None,
                source_rca_cause_text: None,
                entity_id: None,
                planner_id: None,
                urgency_code: Some("normal".into()),
                subtype_code: None,
                title: title.to_string(),
                description: Some("test WO".into()),
                notes: None,
                planned_start: None,
                planned_end: None,
                shift: None,
                expected_duration_hours: Some(8.0),
                creator_id: actor,
                requires_permit: None,
            },
        )
        .await
        .expect("create_work_order")
    }

    /// Seed failure coding + RCA required before `complete_wo_mechanically` for corrective/emergency WOs.
    async fn seed_rams_for_complete(db: &sea_orm::DatabaseConnection, wo_id: i64) -> i64 {
        let symptom_id = crate::di::reference_catalog::resolve_di_symptom_id_by_code(db, "vibration")
            .await
            .expect("lookup symptom")
            .expect("seeded DI.SYMPTOM vibration");

        closeout::save_failure_detail(
            db,
            SaveFailureDetailInput {
                wo_id,
                expected_row_version: crate::wo::closeout::wo_row_version(db, wo_id)
                    .await
                    .expect("wo row_version"),
                symptom_id: Some(symptom_id),
                failure_mode_id: None,
                failure_cause_id: None,
                failure_effect_id: None,
                is_temporary_repair: false,
                is_permanent_repair: true,
                cause_not_determined: true,
                notes: Some("Test failure detail notes for RAMS complete gate".into()),
            },
        )
        .await
        .expect("seed_rams_for_complete: save_failure_detail");

        closeout::update_wo_rca(
            db,
            UpdateWoRcaInput {
                wo_id,
                expected_row_version: crate::wo::closeout::wo_row_version(db, wo_id)
                    .await
                    .expect("wo row_version"),
                root_cause_summary: Some("Test root cause".into()),
                corrective_action_summary: Some("Test corrective action".into()),
            },
        )
        .await
        .expect("seed_rams_for_complete: update_wo_rca")
    }

    /// Strip RAMS fields so close_wo quality gates can still assert missing failure coding.
    async fn clear_rams_for_close_gate(db: &sea_orm::DatabaseConnection, wo_id: i64) {
        db.execute(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "DELETE FROM work_order_failure_details WHERE work_order_id = ?",
            [wo_id.into()],
        ))
        .await
        .expect("clear failure details");
        db.execute(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "UPDATE work_orders SET root_cause_summary = NULL, corrective_action_summary = NULL WHERE id = ?",
            [wo_id.into()],
        ))
        .await
        .expect("clear root_cause_summary");
    }

    /// Advance a WO from draft to in_progress using the Option B lifecycle:
    /// draft → planning (submit) → planning (plan_wo) → planning (assign_wo) → ready (mark_wo_ready) → in_progress (start_wo).
    async fn transition_to_in_progress(
        db: &sea_orm::DatabaseConnection,
        wo_id: i64,
        start_rv: i64,
        actor: i64,
    ) -> crate::wo::domain::WorkOrder {
        // submit: draft → planning
        let wo = submit_wo(
            db,
            WoSubmitInput {
                wo_id,
                actor_id: actor,
                expected_row_version: start_rv,
            },
        )
        .await
        .expect("submit_wo");

        // plan (non-status save, stays planning)
        let wo = execution::plan_wo(
            db,
            WoPlanInput {
                wo_id,
                actor_id: actor,
                expected_row_version: wo.row_version,
                planner_id: Some(actor),
                planned_start: Some("2026-04-10T08:00:00Z".to_string()),
                planned_end: Some("2026-04-10T16:00:00Z".to_string()),
                shift: None,
                shift_class_version_id: None,
                clear_shift: false,
                expected_duration_hours: Some(8.0),
                planned_crew_size: None,
                clear_crew_size: false,
                planned_downtime_hours: None,
                urgency_code: None,
            },
        )
        .await
        .expect("plan_wo");

        // assign (non-status save, stays planning)
        let wo = execution::assign_wo(
            db,
            WoAssignInput {
                wo_id,
                actor_id: actor,
                expected_row_version: wo.row_version,
                assigned_team_id: None,
                primary_responsible_id: Some(actor),
                scheduled_at: None,
                override_reason: "test assign".to_string(),
            },
        )
        .await
        .expect("assign_wo");

        // mark ready: planning → ready
        let wo = mark_wo_ready(
            db,
            WoMarkReadyInput {
                wo_id,
                actor_id: actor,
                expected_row_version: wo.row_version,
            },
        )
        .await
        .expect("mark_wo_ready");

        // start: ready → in_progress
        execution::start_wo(
            db,
            WoStartInput {
                wo_id,
                actor_id: actor,
                expected_row_version: wo.row_version,
                paper_permit_confirmed: false,
            },
        )
        .await
        .expect("start_wo")
    }

    async fn seed_di_fk_data(db: &sea_orm::DatabaseConnection) {
        db.execute(Statement::from_string(
            DbBackend::Sqlite,
            "INSERT OR IGNORE INTO equipment \
             (id, entity_sync_id, asset_id_code, name, lifecycle_status, created_at, updated_at) \
             VALUES (1, 'test-eq-001', 'EQ-TEST-001', 'Test Equipment', 'active_in_service', \
                     datetime('now'), datetime('now'));"
                .to_string(),
        ))
        .await
        .expect("insert equipment");

        db.execute(Statement::from_string(
            DbBackend::Sqlite,
            "INSERT OR IGNORE INTO org_structure_models \
             (id, entity_sync_id, version_number, status, created_at, updated_at) \
             VALUES (1, 'test-model-001', 1, 'active', datetime('now'), datetime('now'));"
                .to_string(),
        ))
        .await
        .expect("insert structure model");

        db.execute(Statement::from_string(
            DbBackend::Sqlite,
            "INSERT OR IGNORE INTO org_node_types \
             (id, entity_sync_id, structure_model_id, code, label, is_active, created_at, updated_at) \
             VALUES (1, 'test-type-001', 1, 'SITE', 'Site', 1, datetime('now'), datetime('now'));"
                .to_string(),
        ))
        .await
        .expect("insert node type");

        db.execute(Statement::from_string(
            DbBackend::Sqlite,
            "INSERT OR IGNORE INTO org_nodes \
             (id, entity_sync_id, code, name, node_type_id, status, created_at, updated_at, structure_model_id) \
             VALUES (1, 'test-org-001', 'SITE-001', 'Test Site', 1, 'active', \
                     datetime('now'), datetime('now'), 1);"
                .to_string(),
        ))
        .await
        .expect("insert org node");

        db.execute(Statement::from_string(
            DbBackend::Sqlite,
            "UPDATE equipment SET installed_at_node_id = 1 \
             WHERE id = 1 AND installed_at_node_id IS NULL;"
                .to_string(),
        ))
        .await
        .expect("ensure installed_at_node_id");
    }

    fn approx_eq(a: f64, b: f64, tolerance: f64) {
        let delta = (a - b).abs();
        assert!(
            delta <= tolerance,
            "expected {a} ~= {b} within {tolerance}, delta={delta}"
        );
    }

    // ── Option B: 8 statuses ──────────────────────────────────────────────────

    #[tokio::test]
    async fn test_wo_01_all_valid_transitions() {
        let states = [
            WoStatus::Draft,
            WoStatus::Planning,
            WoStatus::Ready,
            WoStatus::InProgress,
            WoStatus::OnHold,
            WoStatus::Completed,
            WoStatus::Closed,
            WoStatus::Cancelled,
        ];

        for from in states {
            for to in from.allowed_transitions() {
                let res = guard_wo_transition(&from, to);
                assert!(
                    res.is_ok(),
                    "expected valid transition {} -> {}, got {res:?}",
                    from.as_str(),
                    to.as_str()
                );
            }
        }
    }

    #[tokio::test]
    async fn test_wo_02_invalid_transitions() {
        let invalid = [
            (WoStatus::Draft, WoStatus::InProgress),
            (WoStatus::Draft, WoStatus::Ready),
            (WoStatus::Draft, WoStatus::Closed),
            (WoStatus::Planning, WoStatus::InProgress),
            (WoStatus::Closed, WoStatus::Draft),
            (WoStatus::Cancelled, WoStatus::Draft),
            (WoStatus::InProgress, WoStatus::Draft),
            (WoStatus::Ready, WoStatus::Completed),
        ];

        for (from, to) in invalid {
            let res = guard_wo_transition(&from, &to);
            assert!(
                res.is_err(),
                "expected invalid transition {} -> {}",
                from.as_str(),
                to.as_str()
            );
        }
    }

    #[tokio::test]
    async fn test_wo_03_terminal_states() {
        assert!(WoStatus::Closed.is_terminal());
        assert!(WoStatus::Cancelled.is_terminal());

        for s in [
            WoStatus::Draft,
            WoStatus::Planning,
            WoStatus::Ready,
            WoStatus::InProgress,
            WoStatus::OnHold,
            WoStatus::Completed,
        ] {
            assert!(!s.is_terminal(), "{s:?} must not be terminal");
        }
    }

    #[tokio::test]
    async fn test_wo_04_cancelled_reachability() {
        let from_states = [
            WoStatus::Draft,
            WoStatus::Planning,
            WoStatus::Ready,
            WoStatus::InProgress,
            WoStatus::OnHold,
            WoStatus::Completed,
        ];

        for from in from_states {
            assert!(
                from.allowed_transitions().contains(&WoStatus::Cancelled),
                "cancelled must be reachable from {:?}",
                from
            );
        }
    }

    #[tokio::test]
    async fn test_wo_05_wo_code_generation() {
        let db = setup().await;

        let wo1 = create_wo_draft(&db, "WO-1").await;
        let wo2 = create_wo_draft(&db, "WO-2").await;
        let wo3 = create_wo_draft(&db, "WO-3").await;

        let dev = crate::sync::device_code::this_device_code(&db)
            .await
            .expect("device code");
        assert_eq!(wo1.code, format!("OT-{dev}-0001"));
        assert_eq!(wo2.code, format!("OT-{dev}-0002"));
        assert_eq!(wo3.code, format!("OT-{dev}-0003"));
    }

    /// plan_wo validates dates before checking status — fires from draft.
    #[tokio::test]
    async fn test_wo_06_plan_requires_dates() {
        let db = setup().await;
        let actor = admin_id(&db).await;
        let wo = create_wo_draft(&db, "Plan invalid dates").await;

        let res = execution::plan_wo(
            &db,
            WoPlanInput {
                wo_id: wo.id,
                actor_id: actor,
                expected_row_version: wo.row_version,
                planner_id: Some(actor),
                planned_start: Some("2026-04-10T16:00:00Z".to_string()),
                planned_end: Some("2026-04-10T08:00:00Z".to_string()),
                shift: None,
                shift_class_version_id: None,
                clear_shift: false,
                expected_duration_hours: Some(8.0),
                planned_crew_size: None,
                clear_crew_size: false,
                planned_downtime_hours: None,
                urgency_code: None,
            },
        )
        .await;

        let errs = match res {
            Err(AppError::ValidationFailed(e)) => e,
            other => panic!("expected ValidationFailed, got {other:?}"),
        };
        let joined = errs.join(" | ").to_lowercase();
        assert!(joined.contains("planned_end"));
    }

    /// assign_wo validates nulls before checking status.
    #[tokio::test]
    async fn test_wo_07_assign_requires_assignee() {
        let db = setup().await;
        let actor = admin_id(&db).await;
        let wo = create_wo_draft(&db, "Assign without assignee").await;

        // submit: draft → planning
        let wo = submit_wo(
            &db,
            WoSubmitInput {
                wo_id: wo.id,
                actor_id: actor,
                expected_row_version: wo.row_version,
            },
        )
        .await
        .expect("submit_wo");

        let res = execution::assign_wo(
            &db,
            WoAssignInput {
                wo_id: wo.id,
                actor_id: actor,
                expected_row_version: wo.row_version,
                assigned_team_id: None,
                primary_responsible_id: None,
                scheduled_at: None,
                override_reason: "test assign".to_string(),
            },
        )
        .await;

        let errs = match res {
            Err(AppError::ValidationFailed(e)) => e,
            other => panic!("expected ValidationFailed, got {other:?}"),
        };
        let joined = errs.join(" | ").to_lowercase();
        assert!(joined.contains("assigned_team_id") || joined.contains("au moins un"));
    }

    #[tokio::test]
    async fn test_wo_08_pause_requires_delay_reason() {
        let db = setup().await;
        let actor = admin_id(&db).await;
        let wo = create_wo_draft(&db, "Pause invalid reason").await;
        let wo = transition_to_in_progress(&db, wo.id, wo.row_version, actor).await;

        let res = execution::pause_wo(
            &db,
            WoPauseInput {
                wo_id: wo.id,
                actor_id: actor,
                expected_row_version: wo.row_version,
                delay_reason_id: 999_999,
                comment: Some("invalid reason".into()),
            },
        )
        .await;

        let errs = match res {
            Err(AppError::ValidationFailed(e)) => e,
            other => panic!("expected ValidationFailed, got {other:?}"),
        };
        let joined = errs.join(" | ").to_lowercase();
        assert!(joined.contains("delay_reason") || joined.contains("délai") || joined.contains("delai"));
    }

    #[tokio::test]
    async fn test_wo_09_close_all_gates() {
        let db = setup().await;
        let actor = admin_id(&db).await;
        let verifier = create_verifier(&db, "wo09verifier").await;
        let wo = create_wo_draft(&db, "Close all gates").await;
        let wo = transition_to_in_progress(&db, wo.id, wo.row_version, actor).await;

        labor::add_labor_entry(
            &db,
            AddLaborInput {
                wo_id: wo.id,
                intervener_id: actor,
                skill_id: None,
                started_at: Some("2026-04-10T08:00:00Z".into()),
                ended_at: Some("2026-04-10T10:00:00Z".into()),
                hours_worked: None,
                hourly_rate: Some(60.0),
                notes: None,
            },
        )
        .await
        .expect("add_labor");

        let part = parts::add_planned_part(
            &db,
            AddPartInput {
                wo_id: wo.id,
                article_id: None,
                article_ref: Some("P-001".into()),
                quantity_planned: 2.0,
                unit_cost: Some(45.0),
                stock_location_id: None,
                auto_reserve: Some(false),
                notes: None,
                origin: None,
                is_required: true,
            },
            crate::wo::parts::StockAuthority::MayMoveStock,
        )
        .await
        .expect("add_planned_part");

        parts::record_actual_usage(
            &db,
            part.id,
            2.0,
            Some(45.0),
            crate::wo::parts::StockAuthority::MayMoveStock,
        )
        .await
        .expect("record_actual_usage");

        let rv = seed_rams_for_complete(&db, wo.id).await;

        let wo = execution::complete_wo_mechanically(
            &db,
            WoMechCompleteInput {
                wo_id: wo.id,
                actor_id: actor,
                expected_row_version: rv,
                actual_end: None,
                actual_duration_hours: None,
                conclusion: Some("mechanical done".into()),
            },
        )
        .await
        .expect("complete_wo_mechanically");

        assert_eq!(wo.status_code.as_deref(), Some("completed"));

        // save_verification stays on completed (no status change)
        let (_v, wo) = closeout::save_verification(
            &db,
            SaveVerificationInput {
                wo_id: wo.id,
                verified_by_id: verifier,
                result: "pass".into(),
                return_to_service_confirmed: true,
                recurrence_risk_level: Some("low".into()),
                notes: None,
                expected_row_version: wo.row_version,
            },
        )
        .await
        .expect("save_verification");

        assert_eq!(wo.status_code.as_deref(), Some("completed"));

        let wo = closeout::close_wo(
            &db,
            WoCloseInput {
                wo_id: wo.id,
                actor_id: actor,
                expected_row_version: wo.row_version,
                ..Default::default()
            },
        )
        .await
        .expect("close_wo");

        assert_eq!(wo.status_code.as_deref(), Some("closed"));
    }

    #[tokio::test]
    async fn test_wo_10_close_missing_failure_coding() {
        let db = setup().await;
        let actor = admin_id(&db).await;
        let verifier = create_verifier(&db, "wo10verifier").await;
        let wo = create_wo_draft(&db, "Missing failure coding").await;
        let wo = transition_to_in_progress(&db, wo.id, wo.row_version, actor).await;

        labor::add_labor_entry(
            &db,
            AddLaborInput {
                wo_id: wo.id,
                intervener_id: actor,
                skill_id: None,
                started_at: Some("2026-04-10T08:00:00Z".into()),
                ended_at: Some("2026-04-10T10:00:00Z".into()),
                hours_worked: None,
                hourly_rate: Some(60.0),
                notes: None,
            },
        )
        .await
        .expect("add_labor");

        parts::confirm_no_parts_used(&db, wo.id, actor)
            .await
            .expect("confirm_no_parts_used");

        let rv = seed_rams_for_complete(&db, wo.id).await;

        let wo = execution::complete_wo_mechanically(
            &db,
            WoMechCompleteInput {
                wo_id: wo.id,
                actor_id: actor,
                expected_row_version: rv,
                actual_end: None,
                actual_duration_hours: None,
                conclusion: None,
            },
        )
        .await
        .expect("complete_wo_mechanically");

        assert_eq!(wo.status_code.as_deref(), Some("completed"));

        // Drop RAMS so the close gate still asserts missing failure coding.
        clear_rams_for_close_gate(&db, wo.id).await;

        // save_verification stays on completed (no status change)
        let (_v, wo) = closeout::save_verification(
            &db,
            SaveVerificationInput {
                wo_id: wo.id,
                verified_by_id: verifier,
                result: "pass".into(),
                return_to_service_confirmed: true,
                recurrence_risk_level: Some("low".into()),
                notes: None,
                expected_row_version: wo.row_version,
            },
        )
        .await
        .expect("save_verification");

        let res = closeout::close_wo(
            &db,
            WoCloseInput {
                wo_id: wo.id,
                actor_id: actor,
                expected_row_version: wo.row_version,
                ..Default::default()
            },
        )
        .await;

        let errs = match res {
            Err(AppError::ValidationFailed(e)) => e,
            other => panic!("expected ValidationFailed, got {other:?}"),
        };
        let joined = errs.join(" | ").to_lowercase();
        assert!(joined.contains("failure coding") || joined.contains("defaillance"));
    }

    /// close_wo from completed without save_verification must fail the verification gate.
    #[tokio::test]
    async fn test_wo_11_close_missing_verification() {
        let db = setup().await;
        let actor = admin_id(&db).await;
        let wo = create_wo_draft(&db, "Missing verification").await;
        let wo = transition_to_in_progress(&db, wo.id, wo.row_version, actor).await;

        labor::add_labor_entry(
            &db,
            AddLaborInput {
                wo_id: wo.id,
                intervener_id: actor,
                skill_id: None,
                started_at: Some("2026-04-10T08:00:00Z".into()),
                ended_at: Some("2026-04-10T10:00:00Z".into()),
                hours_worked: None,
                hourly_rate: Some(60.0),
                notes: None,
            },
        )
        .await
        .expect("add_labor");

        parts::confirm_no_parts_used(&db, wo.id, actor)
            .await
            .expect("confirm_no_parts");

        let rv = seed_rams_for_complete(&db, wo.id).await;

        let wo = execution::complete_wo_mechanically(
            &db,
            WoMechCompleteInput {
                wo_id: wo.id,
                actor_id: actor,
                expected_row_version: rv,
                actual_end: None,
                actual_duration_hours: None,
                conclusion: None,
            },
        )
        .await
        .expect("complete_wo_mechanically");

        assert_eq!(wo.status_code.as_deref(), Some("completed"));

        // Intentionally skip save_verification — should cause close_wo to fail.
        let res = closeout::close_wo(
            &db,
            WoCloseInput {
                wo_id: wo.id,
                actor_id: actor,
                expected_row_version: wo.row_version,
                ..Default::default()
            },
        )
        .await;

        let errs = match res {
            Err(AppError::ValidationFailed(e)) => e,
            other => panic!("expected ValidationFailed, got {other:?}"),
        };
        let joined = errs.join(" | ").to_lowercase();
        assert!(
            joined.contains("technical verification")
                || joined.contains("verification technique")
                || joined.contains("verification")
                || joined.contains("retour en service")
                || joined.contains("return-to-service"),
            "expected verification gate error, got: {joined}"
        );
    }

    #[tokio::test]
    async fn test_wo_12_cost_roll_up() {
        let db = setup().await;
        let actor = admin_id(&db).await;
        let verifier = create_verifier(&db, "wo12verifier").await;
        let wo = create_wo_draft(&db, "Cost roll-up").await;
        let wo = transition_to_in_progress(&db, wo.id, wo.row_version, actor).await;

        labor::add_labor_entry(
            &db,
            AddLaborInput {
                wo_id: wo.id,
                intervener_id: actor,
                skill_id: None,
                started_at: None,
                ended_at: None,
                hours_worked: Some(3.0),
                hourly_rate: Some(60.0),
                notes: None,
            },
        )
        .await
        .expect("labor1");

        labor::add_labor_entry(
            &db,
            AddLaborInput {
                wo_id: wo.id,
                intervener_id: actor,
                skill_id: None,
                started_at: None,
                ended_at: None,
                hours_worked: Some(2.0),
                hourly_rate: Some(50.0),
                notes: None,
            },
        )
        .await
        .expect("labor2");

        let part = parts::add_planned_part(
            &db,
            AddPartInput {
                wo_id: wo.id,
                article_id: None,
                article_ref: Some("P-ROLLUP".into()),
                quantity_planned: 2.0,
                unit_cost: Some(45.0),
                stock_location_id: None,
                auto_reserve: Some(false),
                notes: None,
                origin: None,
                is_required: true,
            },
            crate::wo::parts::StockAuthority::MayMoveStock,
        )
        .await
        .expect("add part");

        parts::record_actual_usage(
            &db,
            part.id,
            2.0,
            Some(45.0),
            crate::wo::parts::StockAuthority::MayMoveStock,
        )
        .await
        .expect("record usage");

        costs::update_service_cost(
            &db,
            wo.id,
            30.0,
            crate::wo::closeout::wo_row_version(&db, wo.id)
                .await
                .expect("wo row_version"),
            actor,
        )
        .await
        .expect("update service cost");

        let rv = seed_rams_for_complete(&db, wo.id).await;

        let wo = execution::complete_wo_mechanically(
            &db,
            WoMechCompleteInput {
                wo_id: wo.id,
                actor_id: actor,
                expected_row_version: rv,
                actual_end: None,
                actual_duration_hours: None,
                conclusion: None,
            },
        )
        .await
        .expect("complete mech");

        // save_verification stays on completed
        let (_ver, wo) = closeout::save_verification(
            &db,
            SaveVerificationInput {
                wo_id: wo.id,
                verified_by_id: verifier,
                result: "pass".into(),
                return_to_service_confirmed: true,
                recurrence_risk_level: Some("low".into()),
                notes: None,
                expected_row_version: wo.row_version,
            },
        )
        .await
        .expect("save verification");

        assert_eq!(wo.status_code.as_deref(), Some("completed"));

        closeout::close_wo(
            &db,
            WoCloseInput {
                wo_id: wo.id,
                actor_id: actor,
                expected_row_version: wo.row_version,
                ..Default::default()
            },
        )
        .await
        .expect("close_wo");

        let summary = costs::get_cost_summary(&db, wo.id).await.expect("get_cost_summary");

        approx_eq(summary.labor_cost, 280.0, 0.01);
        approx_eq(summary.parts_cost, 90.0, 0.01);
        approx_eq(summary.service_cost, 30.0, 0.01);
        approx_eq(summary.total_cost, 400.0, 0.01);
    }

    /// Review N6: costs and hours left empty (NULL) on a work order are read as 0.0 by the cost
    /// summary, the cost-posting hook, the plan adherence and the close-out gate, never refused as an
    /// integer 0 that does not read as a number.
    #[tokio::test]
    async fn empty_costs_and_hours_read_as_zero() {
        let db = setup().await;
        let wo = create_wo_draft(&db, "Empty costs and hours").await;
        db.execute(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "UPDATE work_orders SET labor_cost = NULL, parts_cost = NULL, service_cost = NULL, \
                    service_cost_input = NULL, total_cost = NULL, active_labor_hours = NULL, \
                    total_waiting_hours = NULL, downtime_hours = NULL WHERE id = ?",
            [wo.id.into()],
        ))
        .await
        .expect("empty");

        let summary = costs::get_cost_summary(&db, wo.id).await.expect("cost summary");
        approx_eq(summary.total_cost, 0.0, 0.001);
        crate::wo::plan_adherence::get_plan_adherence(&db, wo.id)
            .await
            .expect("plan adherence");
        let evidence = crate::wo::closeout::CloseEvidence {
            closer_user_id: Some(admin_id(&db).await),
            no_downtime_attestation: None,
            no_downtime_attestation_reason: None,
            fmeca_override_reason: None,
            fmeca_override_signer_id: None,
            fmeca_override_signer_password: crate::wo::closeout::SignerPassword::Given(None),
        };
        let refusals = crate::wo::closeout::close_preflight(&db, wo.id, &evidence, 1000)
            .await
            .expect("close-out gate")
            .0;
        assert!(
            refusals.iter().any(|m| m.starts_with("GATE_CLOSEOUT_LABOR_REQUIRED")),
            "{refusals:?}"
        );

        // L1-36: an intervener row with no hours does not count as labour.
        db.execute(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "INSERT INTO work_order_interveners (work_order_id, intervener_id, hours_worked) VALUES (?, ?, 0)",
            [wo.id.into(), admin_id(&db).await.into()],
        ))
        .await
        .expect("zero-hour intervener");
        let refusals = crate::wo::closeout::close_preflight(&db, wo.id, &evidence, 1000)
            .await
            .expect("close-out gate")
            .0;
        assert!(
            refusals.iter().any(|m| m.starts_with("GATE_CLOSEOUT_LABOR_REQUIRED")),
            "zero-hour intervener must not satisfy the labour gate: {refusals:?}"
        );

        db.execute(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "UPDATE work_orders SET status_id = (SELECT id FROM work_order_statuses WHERE code = 'closed') \
              WHERE id = ?",
            [wo.id.into()],
        ))
        .await
        .expect("closed");
        let hook = costs::get_cost_posting_hook(&db, wo.id).await.expect("cost hook");
        approx_eq(hook.total_cost, 0.0, 0.001);
    }

    #[tokio::test]
    async fn test_wo_13_optimistic_lock_on_plan() {
        let db = setup().await;
        let actor = admin_id(&db).await;
        let wo = create_wo_draft(&db, "Optimistic lock plan").await;

        // plan_wo only allowed in planning/ready — submit first, then stale version.
        let wo = submit_wo(
            &db,
            WoSubmitInput {
                wo_id: wo.id,
                actor_id: actor,
                expected_row_version: wo.row_version,
            },
        )
        .await
        .expect("submit_wo");

        let res = execution::plan_wo(
            &db,
            WoPlanInput {
                wo_id: wo.id,
                actor_id: actor,
                expected_row_version: 0,
                planner_id: Some(actor),
                planned_start: Some("2026-04-10T08:00:00Z".to_string()),
                planned_end: Some("2026-04-10T16:00:00Z".to_string()),
                shift: None,
                shift_class_version_id: None,
                clear_shift: false,
                expected_duration_hours: Some(8.0),
                planned_crew_size: None,
                clear_crew_size: false,
                planned_downtime_hours: None,
                urgency_code: None,
            },
        )
        .await;

        let errs = match res {
            Err(AppError::ValidationFailed(e)) => e,
            other => panic!("expected ValidationFailed, got {other:?}"),
        };
        let joined = errs.join(" | ").to_lowercase();
        assert!(joined.contains("conflit de version") || joined.contains("version"));
    }

    #[tokio::test]
    async fn test_wo_14_full_wo_lifecycle() {
        let db = setup().await;
        let actor = admin_id(&db).await;
        let verifier = create_verifier(&db, "wo14verifier").await;

        // Phase A — Create WO from DI mock
        seed_di_fk_data(&db).await;
        let symptom_id = crate::di::reference_catalog::resolve_di_symptom_id_by_code(&db, "vibration")
            .await
            .expect("lookup")
            .expect("seeded");
        let di = create_intervention_request(
            &db,
            DiCreateInput {
                equipment_id: 1,
                org_node_id: 1,
                title: "Mock DI for WO lifecycle".into(),
                description: "DI created for test_wo_14".into(),
                origin_type: "operator".into(),
                request_type: "repair".to_string(),
                symptom_code_id: Some(symptom_id),
                impact_level: "major".into(),
                production_impact: true,
                safety_flag: false,
                environmental_flag: false,
                quality_flag: false,
                reported_urgency: "high".into(),
                observed_at: Some("2026-04-10T07:30:00Z".into()),
                source_inspection_anomaly_id: None,
                submitter_id: actor,
            },
        )
        .await
        .expect("create_intervention_request");

        let wo = queries::create_work_order(
            &db,
            WoCreateInput {
                type_code: "corrective".into(),
                equipment_id: Some(1),
                location_id: None,
                source_di_id: Some(di.id),
                source_inspection_anomaly_id: None,
                source_ram_ishikawa_diagram_id: None,
                source_ishikawa_flow_node_id: None,
                source_rca_cause_text: None,
                entity_id: Some(1),
                planner_id: None,
                urgency_code: Some("high".into()),
                subtype_code: None,
                title: "WO from DI".into(),
                description: Some("Full lifecycle".into()),
                notes: None,
                planned_start: None,
                planned_end: None,
                shift: None,
                expected_duration_hours: Some(8.0),
                creator_id: actor,
                requires_permit: None,
            },
        )
        .await
        .expect("create_work_order from DI");

        assert_eq!(wo.status_code.as_deref(), Some("draft"));
        let dev = crate::sync::device_code::this_device_code(&db)
            .await
            .expect("device code");
        assert_eq!(wo.code, format!("OT-{dev}-0001"));
        assert_eq!(wo.source_di_id, Some(di.id));
        assert_eq!(
            wo.source_di_code.as_deref(),
            Some(di.code.as_str()),
            "source_di_code must be enriched from intervention_requests"
        );
        assert_eq!(
            wo.source_di_title.as_deref(),
            Some(di.title.as_str()),
            "source_di_title must be enriched from intervention_requests"
        );
        assert_eq!(
            wo.source_di_status.as_deref(),
            Some(di.status.as_str()),
            "source_di_status must be enriched from intervention_requests"
        );
        audit::record_wo_change_event(
            &db,
            audit::WoAuditInput {
                wo_id: Some(wo.id),
                action: "created".into(),
                actor_id: Some(actor),
                summary: Some("created".into()),
                details_json: None,
                requires_step_up: false,
                apply_result: "applied".into(),
            },
        )
        .await;

        // Phase B — Submit (draft → planning)
        let wo = submit_wo(
            &db,
            WoSubmitInput {
                wo_id: wo.id,
                actor_id: actor,
                expected_row_version: wo.row_version,
            },
        )
        .await
        .expect("submit_wo");
        assert_eq!(wo.status_code.as_deref(), Some("planning"));
        audit::record_wo_change_event(
            &db,
            audit::WoAuditInput {
                wo_id: Some(wo.id),
                action: "submitted".into(),
                actor_id: Some(actor),
                summary: Some("submitted".into()),
                details_json: None,
                requires_step_up: false,
                apply_result: "applied".into(),
            },
        )
        .await;

        // Phase C — Plan + Assign + Mark Ready
        let wo = execution::plan_wo(
            &db,
            WoPlanInput {
                wo_id: wo.id,
                actor_id: actor,
                expected_row_version: wo.row_version,
                planner_id: Some(actor),
                planned_start: Some("2026-04-10T08:00:00Z".to_string()),
                planned_end: Some("2026-04-10T16:00:00Z".to_string()),
                shift: None,
                shift_class_version_id: None,
                clear_shift: false,
                expected_duration_hours: Some(8.0),
                planned_crew_size: None,
                clear_crew_size: false,
                planned_downtime_hours: None,
                urgency_code: None,
            },
        )
        .await
        .expect("plan_wo");
        assert_eq!(wo.status_code.as_deref(), Some("planning"));
        assert!(wo.planned_start.is_some());

        let wo = execution::assign_wo(
            &db,
            WoAssignInput {
                wo_id: wo.id,
                actor_id: actor,
                expected_row_version: wo.row_version,
                assigned_team_id: None,
                primary_responsible_id: Some(actor),
                scheduled_at: None,
                override_reason: "test assign".to_string(),
            },
        )
        .await
        .expect("assign_wo");
        assert_eq!(wo.status_code.as_deref(), Some("planning"));
        assert_eq!(wo.primary_responsible_id, Some(actor));
        audit::record_wo_change_event(
            &db,
            audit::WoAuditInput {
                wo_id: Some(wo.id),
                action: "assigned".into(),
                actor_id: Some(actor),
                summary: Some("assigned".into()),
                details_json: None,
                requires_step_up: false,
                apply_result: "applied".into(),
            },
        )
        .await;

        let task = tasks::add_task(
            &db,
            AddTaskInput {
                wo_id: wo.id,
                task_description: "Mandatory execution checklist".into(),
                sequence_order: 1,
                is_mandatory: true,
                estimated_minutes: Some(30),
                origin: None,
            },
        )
        .await
        .expect("add_task mandatory");

        let wo = mark_wo_ready(
            &db,
            WoMarkReadyInput {
                wo_id: wo.id,
                actor_id: actor,
                expected_row_version: wo.row_version,
            },
        )
        .await
        .expect("mark_wo_ready");
        assert_eq!(wo.status_code.as_deref(), Some("ready"));

        // Phase D — Execute
        let mut wo = execution::start_wo(
            &db,
            WoStartInput {
                wo_id: wo.id,
                actor_id: actor,
                expected_row_version: wo.row_version,
                paper_permit_confirmed: false,
            },
        )
        .await
        .expect("start_wo");
        assert_eq!(wo.status_code.as_deref(), Some("in_progress"));
        audit::record_wo_change_event(
            &db,
            audit::WoAuditInput {
                wo_id: Some(wo.id),
                action: "started".into(),
                actor_id: Some(actor),
                summary: Some("started".into()),
                details_json: None,
                requires_step_up: false,
                apply_result: "applied".into(),
            },
        )
        .await;

        let labor_row = labor::add_labor_entry(
            &db,
            AddLaborInput {
                wo_id: wo.id,
                intervener_id: actor,
                skill_id: None,
                started_at: Some("2026-04-10T08:00:00Z".into()),
                ended_at: None,
                hours_worked: None,
                hourly_rate: Some(60.0),
                notes: None,
            },
        )
        .await
        .expect("add_labor in progress");

        let part = parts::add_planned_part(
            &db,
            AddPartInput {
                wo_id: wo.id,
                article_id: None,
                article_ref: Some("FULL-14".into()),
                quantity_planned: 2.0,
                unit_cost: Some(45.0),
                stock_location_id: None,
                auto_reserve: Some(false),
                notes: None,
                origin: None,
                is_required: true,
            },
            crate::wo::parts::StockAuthority::MayMoveStock,
        )
        .await
        .expect("add_part");

        tasks::complete_task(&db, task.id, actor, "ok".into(), Some("done".into()))
            .await
            .expect("complete_task");

        let dt = delay::open_downtime_segment(
            &db,
            OpenDowntimeInput {
                wo_id: wo.id,
                downtime_type: "partial".into(),
                comment: Some("brief stop".into()),
                classification_code: None,
                actor_id: actor,
            },
        )
        .await
        .expect("open_downtime");
        delay::close_downtime_segment(&db, dt.id, Some("2026-04-10T10:00:00Z".into()))
            .await
            .expect("close_downtime");

        wo = execution::pause_wo(
            &db,
            WoPauseInput {
                wo_id: wo.id,
                actor_id: actor,
                expected_row_version: wo.row_version,
                delay_reason_id: resolve_delay_reason_id(&db, "no_parts").await,
                comment: Some("waiting part".into()),
            },
        )
        .await
        .expect("pause_wo");
        assert_eq!(wo.status_code.as_deref(), Some("on_hold"));
        audit::record_wo_change_event(
            &db,
            audit::WoAuditInput {
                wo_id: Some(wo.id),
                action: "paused".into(),
                actor_id: Some(actor),
                summary: Some("on hold".into()),
                details_json: None,
                requires_step_up: false,
                apply_result: "applied".into(),
            },
        )
        .await;

        db.execute(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "UPDATE work_order_delay_segments SET started_at = '2026-04-10T09:00:00Z' WHERE work_order_id = ? AND ended_at IS NULL",
            [wo.id.into()],
        ))
        .await
        .expect("backdate open delay segment");

        wo = execution::resume_wo(
            &db,
            WoResumeInput {
                wo_id: wo.id,
                actor_id: actor,
                expected_row_version: wo.row_version,
                estimated_remaining_hours: None,
                paper_permit_confirmed: false,
            },
        )
        .await
        .expect("resume_wo");
        assert_eq!(wo.status_code.as_deref(), Some("in_progress"));
        assert!(wo.total_waiting_hours.unwrap_or(0.0) > 0.0);
        audit::record_wo_change_event(
            &db,
            audit::WoAuditInput {
                wo_id: Some(wo.id),
                action: "resumed".into(),
                actor_id: Some(actor),
                summary: Some("resumed".into()),
                details_json: None,
                requires_step_up: false,
                apply_result: "applied".into(),
            },
        )
        .await;

        // Phase E — Mechanical completion
        parts::record_actual_usage(
            &db,
            part.id,
            2.0,
            Some(45.0),
            crate::wo::parts::StockAuthority::MayMoveStock,
        )
        .await
        .expect("record_part_usage");

        labor::close_labor_entry(&db, labor_row.id, "2026-04-10T10:00:00Z".into(), actor)
            .await
            .expect("close_labor");

        let rv = seed_rams_for_complete(&db, wo.id).await;

        let wo = execution::complete_wo_mechanically(
            &db,
            WoMechCompleteInput {
                wo_id: wo.id,
                actor_id: actor,
                expected_row_version: rv,
                actual_end: Some("2026-04-10T10:00:00Z".into()),
                actual_duration_hours: Some(2.0),
                conclusion: Some("mechanical complete".into()),
            },
        )
        .await
        .expect("complete_wo_mechanically");
        assert_eq!(wo.status_code.as_deref(), Some("completed"));
        assert!(wo.mechanically_completed_at.is_some());
        audit::record_wo_change_event(
            &db,
            audit::WoAuditInput {
                wo_id: Some(wo.id),
                action: "mechanically_completed".into(),
                actor_id: Some(actor),
                summary: Some("mech complete".into()),
                details_json: None,
                requires_step_up: false,
                apply_result: "applied".into(),
            },
        )
        .await;

        // Phase F — Verification (failure/RCA already seeded before complete)
        // save_verification: no status change, stamps technically_verified_at
        let (_ver, wo) = closeout::save_verification(
            &db,
            SaveVerificationInput {
                wo_id: wo.id,
                verified_by_id: verifier,
                result: "pass".into(),
                return_to_service_confirmed: true,
                recurrence_risk_level: Some("low".into()),
                notes: Some("ok".into()),
                expected_row_version: wo.row_version,
            },
        )
        .await
        .expect("save_verification");
        assert_eq!(wo.status_code.as_deref(), Some("completed"));
        audit::record_wo_change_event(
            &db,
            audit::WoAuditInput {
                wo_id: Some(wo.id),
                action: "verification_saved".into(),
                actor_id: Some(actor),
                summary: Some("verified".into()),
                details_json: None,
                requires_step_up: true,
                apply_result: "applied".into(),
            },
        )
        .await;

        // Phase G — Analytics snapshot (verified completed WO before close/reopen).
        // Cost roll-up onto work_orders happens at close; assert activity counts here.
        let snap = analytics::get_wo_analytics_snapshot(&db, wo.id)
            .await
            .expect("get_wo_analytics_snapshot");
        assert_eq!(snap.failure_details.len(), 1);
        assert_eq!(snap.verifications.len(), 1);
        assert!(snap.labor_entries_count > 0);
        assert!(snap.parts_entries_count > 0);
        assert!(snap.was_planned);
        assert_eq!(snap.reopen_count, 0);

        // Phase H — Reopen from completed → in_progress, re-complete, close
        let mut wo = closeout::reopen_wo(
            &db,
            WoReopenInput {
                wo_id: wo.id,
                actor_id: actor,
                expected_row_version: wo.row_version,
                reason: "Need final adjustment".into(),
                target_status: None, // defaults to in_progress
                estimated_remaining_hours: None,
                paper_permit_confirmed: false,
            },
        )
        .await
        .expect("reopen_wo");
        assert_eq!(wo.status_code.as_deref(), Some("in_progress"));
        assert_eq!(wo.reopen_count, 1);
        audit::record_wo_change_event(
            &db,
            audit::WoAuditInput {
                wo_id: Some(wo.id),
                action: "reopened".into(),
                actor_id: Some(actor),
                summary: Some("reopened".into()),
                details_json: None,
                requires_step_up: true,
                apply_result: "applied".into(),
            },
        )
        .await;

        // Re-complete (quality gates pass from previous data)
        wo = execution::complete_wo_mechanically(
            &db,
            WoMechCompleteInput {
                wo_id: wo.id,
                actor_id: actor,
                expected_row_version: wo.row_version,
                actual_end: None,
                actual_duration_hours: None,
                conclusion: Some("re-completed".into()),
            },
        )
        .await
        .expect("re-complete");
        assert_eq!(wo.status_code.as_deref(), Some("completed"));

        // Verified again: the verification made before the reopening no longer counts.
        let (_ver, verified) = closeout::save_verification(
            &db,
            SaveVerificationInput {
                wo_id: wo.id,
                verified_by_id: verifier,
                result: "pass".into(),
                return_to_service_confirmed: true,
                recurrence_risk_level: None,
                notes: None,
                expected_row_version: wo.row_version,
            },
        )
        .await
        .expect("verify again");
        wo = verified;

        // Close
        wo = closeout::close_wo(
            &db,
            WoCloseInput {
                wo_id: wo.id,
                actor_id: actor,
                expected_row_version: wo.row_version,
                ..Default::default()
            },
        )
        .await
        .expect("close_wo");
        assert_eq!(wo.status_code.as_deref(), Some("closed"));
        assert_eq!(wo.reopen_count, 1);
        audit::record_wo_change_event(
            &db,
            audit::WoAuditInput {
                wo_id: Some(wo.id),
                action: "closed".into(),
                actor_id: Some(actor),
                summary: Some("closed".into()),
                details_json: None,
                requires_step_up: true,
                apply_result: "applied".into(),
            },
        )
        .await;

        // Phase I — Audit trail
        let events = audit::list_wo_change_events(&db, wo.id, 100)
            .await
            .expect("list_wo_change_events");
        let actions: Vec<String> = events.iter().map(|e| e.action.clone()).collect();

        for expected in [
            "created",
            "submitted",
            "assigned",
            "started",
            "paused",
            "resumed",
            "mechanically_completed",
            "verification_saved",
            "reopened",
            "closed",
        ] {
            assert!(
                actions.iter().any(|a| a == expected),
                "missing expected action '{expected}' in {actions:?}"
            );
        }

        let closed_count = actions.iter().filter(|a| a.as_str() == "closed").count();
        assert!(closed_count >= 1, "expected at least one 'closed' event");
        assert!(events.len() >= 10, "expected at least 10 events, got {}", events.len());
    }

    /// A full history page keeps the LATEST events (oldest first on screen), not the first ones.
    #[tokio::test]
    async fn wo_change_events_page_keeps_latest_events_in_order() {
        let db = setup().await;
        let wo = create_wo_draft(&db, "history page").await;
        let actor = admin_id(&db).await;
        for action in ["e1", "e2", "e3"] {
            audit::record_wo_change_event(
                &db,
                audit::WoAuditInput {
                    wo_id: Some(wo.id),
                    action: action.into(),
                    actor_id: Some(actor),
                    summary: None,
                    details_json: None,
                    requires_step_up: false,
                    apply_result: "applied".into(),
                },
            )
            .await;
        }
        let all = audit::list_wo_change_events(&db, wo.id, 500).await.expect("all");
        let total = all.len();
        assert!(total >= 3, "created + 3 recorded events");

        let page = audit::list_wo_change_events(&db, wo.id, 2).await.expect("page");
        let actions: Vec<&str> = page.iter().map(|e| e.action.as_str()).collect();
        assert_eq!(actions, vec!["e2", "e3"], "latest two, chronological");

        // Limit is clamped: 0 still returns one event, never an error or everything.
        let one = audit::list_wo_change_events(&db, wo.id, 0).await.expect("clamped");
        assert_eq!(one.len(), 1);
        assert_eq!(one[0].action, "e3");
    }

    /// L1-36: a retroactive entry keeps the net hours given with its times (break deducted) and
    /// an end before the start is refused.
    #[tokio::test]
    async fn retroactive_labor_keeps_net_hours_and_refuses_reversed_times() {
        let db = setup().await;
        let actor = admin_id(&db).await;
        let wo = create_wo_draft(&db, "Retroactive labour").await;
        let wo = transition_to_in_progress(&db, wo.id, wo.row_version, actor).await;
        let entry = |start: &str, end: &str, hours: Option<f64>| AddLaborInput {
            wo_id: wo.id,
            intervener_id: actor,
            skill_id: None,
            started_at: Some(start.into()),
            ended_at: Some(end.into()),
            hours_worked: hours,
            hourly_rate: Some(60.0),
            notes: None,
        };
        let net = labor::add_labor_entry(&db, entry("2026-04-10T08:00:00Z", "2026-04-10T12:00:00Z", Some(3.5)))
            .await
            .expect("net hours");
        approx_eq(net.hours_worked.unwrap_or(0.0), 3.5, 0.001);
        let too_many = labor::add_labor_entry(&db, entry("2026-04-10T13:00:00Z", "2026-04-10T15:00:00Z", Some(9.0)))
            .await
            .expect("gross span");
        approx_eq(too_many.hours_worked.unwrap_or(0.0), 2.0, 0.001);
        let reversed = labor::add_labor_entry(&db, entry("2026-04-10T15:00:00Z", "2026-04-10T13:00:00Z", None)).await;
        assert!(
            matches!(&reversed, Err(AppError::ValidationFailed(m)) if m.iter().any(|x| x.starts_with("GATE_WO_LABOR_END_BEFORE_START"))),
            "{reversed:?}"
        );
    }
}
