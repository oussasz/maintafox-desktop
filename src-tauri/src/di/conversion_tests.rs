//! Conversion tests (lifecycle redesign, 7-state model).
//!
//! V1 – Conversion atomicity (row-version conflict → transaction rollback).
//! V2 – State-machine guard (only `approved` can convert).
//! V3 – Missing classification → descriptive error.
//! V4 – Successful conversion → DI status=closed, disposition=converted_to_wo, WO stub created.
//! V5 – DI locked after conversion → update_di_draft_fields must fail.

#[cfg(test)]
mod tests {
    use sea_orm::{ConnectionTrait, DbBackend, Statement};

    use crate::di::conversion::{convert_di_to_work_order, WoConversionInput};
    use crate::di::queries::{create_intervention_request, update_di_draft_fields, DiCreateInput, DiDraftUpdateInput};
    use crate::di::review::{approve_di, get_review_events, screen_di, DiApproveInput, DiScreenInput};

    // ═══════════════════════════════════════════════════════════════════════
    // Setup helpers
    // ═══════════════════════════════════════════════════════════════════════

    async fn setup() -> sea_orm::DatabaseConnection {
        let db = crate::db::test_db::seeded().await;

        seed_fk_data(&db).await;

        db
    }

    async fn seed_fk_data(db: &sea_orm::DatabaseConnection) {
        db.execute(Statement::from_string(
            DbBackend::Sqlite,
            "INSERT INTO equipment (id, entity_sync_id, asset_id_code, name, lifecycle_status, created_at, updated_at) \
             VALUES (1, 'test-eq-001', 'EQ-TEST-001', 'Test Equipment', 'active_in_service', \
             datetime('now'), datetime('now'));"
                .to_string(),
        ))
        .await
        .expect("insert test equipment");

        db.execute(Statement::from_string(
            DbBackend::Sqlite,
            "INSERT INTO org_structure_models (id, entity_sync_id, version_number, status, created_at, updated_at) \
             VALUES (1, 'test-model-001', 1, 'active', datetime('now'), datetime('now'));"
                .to_string(),
        ))
        .await
        .expect("insert test structure model");

        db.execute(Statement::from_string(
            DbBackend::Sqlite,
            "INSERT INTO org_node_types (id, entity_sync_id, structure_model_id, code, label, is_active, created_at, updated_at) \
             VALUES (1, 'test-type-001', 1, 'SITE', 'Site', 1, datetime('now'), datetime('now'));".to_string(),
        ))
        .await
        .expect("insert test node type");

        db.execute(Statement::from_string(
            DbBackend::Sqlite,
            "INSERT INTO org_nodes (id, entity_sync_id, code, name, node_type_id, status, created_at, updated_at, structure_model_id) \
             VALUES (1, 'test-org-001', 'SITE-001', 'Test Site', 1, 'active', \
             datetime('now'), datetime('now'), 1);".to_string(),
        ))
        .await
        .expect("insert test org_node");

        db.execute(Statement::from_string(
            DbBackend::Sqlite,
            "INSERT INTO reference_domains (id, code, name, structure_type, governance_level, is_extendable, created_at, updated_at) \
             VALUES (900001, 'DI_CLASSIFICATION', 'DI Classification', 'flat', 'tenant_managed', 1, \
             datetime('now'), datetime('now'));".to_string(),
        ))
        .await
        .expect("insert test reference_domain");

        db.execute(Statement::from_string(
            DbBackend::Sqlite,
            "INSERT INTO reference_sets (id, domain_id, version_no, status, created_at) \
             VALUES (900001, 900001, 1, 'published', datetime('now'));"
                .to_string(),
        ))
        .await
        .expect("insert test reference_set");

        db.execute(Statement::from_string(
            DbBackend::Sqlite,
            "INSERT INTO reference_values (id, set_id, code, label, is_active) \
             VALUES (900001, 900001, 'MECH', 'Mécanique', 1);"
                .to_string(),
        ))
        .await
        .expect("insert test reference_value");
    }

    async fn get_user_id(db: &sea_orm::DatabaseConnection) -> i64 {
        db.query_one(Statement::from_string(
            DbBackend::Sqlite,
            "SELECT id FROM user_accounts LIMIT 1;".to_string(),
        ))
        .await
        .expect("query")
        .expect("user must exist")
        .try_get::<i64>("", "id")
        .expect("id")
    }

    async fn seeded_symptom_id(db: &sea_orm::DatabaseConnection) -> i64 {
        crate::di::reference_catalog::resolve_di_symptom_id_by_code(db, "vibration")
            .await
            .expect("symptom lookup")
            .expect("seeded DI.SYMPTOM vibration")
    }

    async fn make_create_input(db: &sea_orm::DatabaseConnection, user_id: i64) -> DiCreateInput {
        DiCreateInput {
            equipment_id: 1,
            org_node_id: 1,
            title: "Pump vibration alert".to_string(),
            description: "Excessive vibration on pump P-101".to_string(),
            origin_type: "operator".to_string(),
            request_type: "repair".to_string(),
            symptom_code_id: Some(seeded_symptom_id(db).await),
            impact_level: "unknown".to_string(),
            production_impact: false,
            safety_flag: false,
            environmental_flag: false,
            quality_flag: false,
            reported_urgency: "normal".to_string(),
            observed_at: None,
            source_inspection_anomaly_id: None,
            submitter_id: user_id,
        }
    }

    async fn advance_to_in_review(db: &sea_orm::DatabaseConnection, di_id: i64) {
        db.execute(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "UPDATE intervention_requests SET status = 'in_review', \
             row_version = row_version + 1, updated_at = datetime('now') \
             WHERE id = ?",
            [di_id.into()],
        ))
        .await
        .expect("advance to in_review");
    }

    async fn get_di_status(db: &sea_orm::DatabaseConnection, di_id: i64) -> String {
        db.query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT status FROM intervention_requests WHERE id = ?",
            [di_id.into()],
        ))
        .await
        .expect("query")
        .expect("DI must exist")
        .try_get::<String>("", "status")
        .expect("status")
    }

    async fn get_row_version(db: &sea_orm::DatabaseConnection, di_id: i64) -> i64 {
        db.query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT row_version FROM intervention_requests WHERE id = ?",
            [di_id.into()],
        ))
        .await
        .expect("query")
        .expect("DI must exist")
        .try_get::<i64>("", "row_version")
        .expect("row_version")
    }

    /// Advance a DI through: create → in_review → screen → approve.
    /// Returns (di_id, row_version after approval).
    async fn advance_to_approved(db: &sea_orm::DatabaseConnection, user_id: i64) -> (i64, i64) {
        let symptom = seeded_symptom_id(db).await;
        approved_request(db, user_id, Some(symptom), 900001).await
    }

    /// [`advance_to_approved`] with the symptom the reporter gave and the classification kept at
    /// triage.
    async fn approved_request(
        db: &sea_orm::DatabaseConnection,
        user_id: i64,
        symptom_code_id: Option<i64>,
        classification_code_id: i64,
    ) -> (i64, i64) {
        let input = DiCreateInput {
            symptom_code_id,
            ..make_create_input(db, user_id).await
        };
        let di = create_intervention_request(db, input).await.expect("create DI");
        advance_to_in_review(db, di.id).await;

        let screened = screen_di(
            db,
            DiScreenInput {
                di_id: di.id,
                actor_id: user_id,
                expected_row_version: 2,
                validated_urgency: "high".to_string(),
                classification_code_id: Some(classification_code_id),
                reviewer_note: Some("Screened OK".to_string()),
            },
        )
        .await
        .expect("screen should succeed");

        let approved = approve_di(
            db,
            DiApproveInput {
                di_id: di.id,
                actor_id: user_id,
                expected_row_version: screened.row_version,
                notes: Some("Approved for planning".to_string()),
            },
        )
        .await
        .expect("approve should succeed");

        assert_eq!(approved.status, "approved");
        (di.id, approved.row_version)
    }

    // ═══════════════════════════════════════════════════════════════════════
    // V1 – Conversion atomicity (row-version conflict → rollback)
    // ═══════════════════════════════════════════════════════════════════════

    #[tokio::test]
    async fn v1_row_version_conflict_rolls_back_entire_transaction() {
        let db = setup().await;
        let user_id = get_user_id(&db).await;
        let (di_id, correct_version) = advance_to_approved(&db, user_id).await;

        let result = convert_di_to_work_order(
            &db,
            WoConversionInput {
                di_id,
                actor_id: user_id,
                expected_row_version: correct_version + 999,
                conversion_notes: None,
            },
        )
        .await;

        assert!(result.is_err(), "conversion must fail with stale row_version");

        let status = get_di_status(&db, di_id).await;
        assert_eq!(status, "approved", "DI must remain approved after failed conversion");

        let wo_count: i64 = db
            .query_one(Statement::from_sql_and_values(
                DbBackend::Sqlite,
                "SELECT COUNT(*) AS cnt FROM work_orders WHERE source_di_id = ?",
                [di_id.into()],
            ))
            .await
            .expect("query")
            .expect("row")
            .try_get("", "cnt")
            .expect("cnt");
        assert_eq!(wo_count, 0, "No WO must exist after rolled-back conversion");

        let log_cnt: i64 = db
            .query_one(Statement::from_sql_and_values(
                DbBackend::Sqlite,
                "SELECT COUNT(*) AS cnt FROM di_state_transition_log WHERE di_id = ? AND action = 'convert'",
                [di_id.into()],
            ))
            .await
            .expect("query")
            .expect("row")
            .try_get("", "cnt")
            .expect("cnt");
        assert_eq!(log_cnt, 0, "No transition log for 'convert' must exist after rollback");
    }

    // ═══════════════════════════════════════════════════════════════════════
    // V2 – State-machine guard: only `approved` can convert
    // ═══════════════════════════════════════════════════════════════════════

    #[tokio::test]
    async fn v2_conversion_from_submitted_fails() {
        let db = setup().await;
        let user_id = get_user_id(&db).await;

        let di = create_intervention_request(&db, make_create_input(&db, user_id).await)
            .await
            .expect("create DI");

        let result = convert_di_to_work_order(
            &db,
            WoConversionInput {
                di_id: di.id,
                actor_id: user_id,
                expected_row_version: di.row_version,
                conversion_notes: None,
            },
        )
        .await;

        assert!(result.is_err(), "conversion must fail when DI is in 'submitted'");
    }

    #[tokio::test]
    async fn v2_conversion_from_in_review_fails() {
        let db = setup().await;
        let user_id = get_user_id(&db).await;

        let di = create_intervention_request(&db, make_create_input(&db, user_id).await)
            .await
            .expect("create DI");
        advance_to_in_review(&db, di.id).await;

        let result = convert_di_to_work_order(
            &db,
            WoConversionInput {
                di_id: di.id,
                actor_id: user_id,
                expected_row_version: 2,
                conversion_notes: None,
            },
        )
        .await;

        assert!(result.is_err(), "conversion must fail when DI is in 'in_review'");
    }

    #[tokio::test]
    async fn v2_conversion_from_awaiting_approval_fails() {
        let db = setup().await;
        let user_id = get_user_id(&db).await;

        let di = create_intervention_request(&db, make_create_input(&db, user_id).await)
            .await
            .expect("create DI");
        advance_to_in_review(&db, di.id).await;

        let screened = screen_di(
            &db,
            DiScreenInput {
                di_id: di.id,
                actor_id: user_id,
                expected_row_version: 2,
                validated_urgency: "high".to_string(),
                classification_code_id: Some(900001),
                reviewer_note: None,
            },
        )
        .await
        .expect("screen");

        let result = convert_di_to_work_order(
            &db,
            WoConversionInput {
                di_id: di.id,
                actor_id: user_id,
                expected_row_version: screened.row_version,
                conversion_notes: None,
            },
        )
        .await;

        assert!(
            result.is_err(),
            "conversion must fail when DI is in 'awaiting_approval'"
        );
    }

    #[tokio::test]
    async fn v2_approval_and_conversion_are_confirmed_without_step_up() {
        // Owner decision (2026-10-14): approve and convert are confirmed in a dialog; the
        // permissions stay dangerous (audited) but no longer require password re-entry.
        let db = setup().await;

        for name in [
            crate::rbac::permissions::DI_APPROVE,
            crate::rbac::permissions::DI_CONVERT,
        ] {
            let row = db
                .query_one(Statement::from_sql_and_values(
                    DbBackend::Sqlite,
                    "SELECT requires_step_up, is_dangerous FROM permissions WHERE name = ?",
                    [name.into()],
                ))
                .await
                .expect("query")
                .unwrap_or_else(|| panic!("{name} must exist in seed data"));
            let requires: i64 = row.try_get("", "requires_step_up").expect("column");
            let dangerous: i64 = row.try_get("", "is_dangerous").expect("column");
            assert_eq!(requires, 0, "{name} must not require step-up");
            assert_eq!(dangerous, 1, "{name} stays a dangerous, audited permission");
        }
    }

    // ═══════════════════════════════════════════════════════════════════════
    // V3 – Missing classification → descriptive error
    // ═══════════════════════════════════════════════════════════════════════

    #[tokio::test]
    async fn v3_missing_classification_prevents_conversion() {
        let db = setup().await;
        let user_id = get_user_id(&db).await;
        let (di_id, version) = advance_to_approved(&db, user_id).await;

        db.execute(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "UPDATE intervention_requests SET classification_code_id = NULL WHERE id = ?",
            [di_id.into()],
        ))
        .await
        .expect("clear classification");

        let result = convert_di_to_work_order(
            &db,
            WoConversionInput {
                di_id,
                actor_id: user_id,
                expected_row_version: version,
                conversion_notes: None,
            },
        )
        .await;

        assert!(result.is_err(), "conversion must fail with missing classification");

        let err = result.unwrap_err();
        let err_str = err.to_string();
        assert!(
            err_str.contains("Classification") || err_str.contains("classification"),
            "Error must mention classification requirement: got '{err_str}'"
        );

        let status = get_di_status(&db, di_id).await;
        assert_eq!(status, "approved");
    }

    #[tokio::test]
    async fn v3_missing_asset_prevents_conversion() {
        let db = setup().await;
        let user_id = get_user_id(&db).await;
        let (di_id, version) = advance_to_approved(&db, user_id).await;

        db.execute(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "UPDATE intervention_requests SET equipment_id = 0 WHERE id = ?",
            [di_id.into()],
        ))
        .await
        .expect("clear equipment_id");

        let result = convert_di_to_work_order(
            &db,
            WoConversionInput {
                di_id,
                actor_id: user_id,
                expected_row_version: version,
                conversion_notes: None,
            },
        )
        .await;

        assert!(result.is_err(), "conversion must fail with missing asset");

        let err = result.unwrap_err();
        let err_str = err.to_string();
        assert!(
            err_str.contains("actif") || err_str.contains("asset"),
            "Error must mention asset requirement: got '{err_str}'"
        );
    }

    // ═══════════════════════════════════════════════════════════════════════
    // V4 – Successful conversion creates WO stub, closes DI
    // ═══════════════════════════════════════════════════════════════════════

    #[tokio::test]
    async fn v4_successful_conversion_closes_di_and_creates_wo_stub() {
        let db = setup().await;
        let user_id = get_user_id(&db).await;
        let (di_id, version) = advance_to_approved(&db, user_id).await;

        let result = convert_di_to_work_order(
            &db,
            WoConversionInput {
                di_id,
                actor_id: user_id,
                expected_row_version: version,
                conversion_notes: Some("Converting for scheduled shutdown".to_string()),
            },
        )
        .await
        .expect("conversion should succeed");

        // DI must be closed with disposition converted_to_wo
        assert_eq!(result.di.status, "closed");
        assert_eq!(result.di.disposition_code.as_deref(), Some("converted_to_wo"));
        assert!(result.di.closed_at.is_some(), "closed_at must be set");
        assert_eq!(result.di.closed_by_id, Some(user_id));
        assert!(result.di.converted_at.is_some(), "converted_at must be set");
        assert_eq!(
            result.di.converted_to_wo_id,
            Some(result.wo_id),
            "DI.converted_to_wo_id must reference the WO stub"
        );

        // WO code must match OT-NNNN pattern
        assert!(
            result.wo_code.starts_with("OT-"),
            "WO code must start with 'OT-': got '{}'",
            result.wo_code
        );

        // WO row must exist with correct data
        let wo_row = db
            .query_one(Statement::from_sql_and_values(
                DbBackend::Sqlite,
                "SELECT w.id, w.code, w.source_di_id, w.equipment_id, s.code AS status \
                 FROM work_orders w \
                 JOIN work_order_statuses s ON s.id = w.status_id \
                 WHERE w.id = ?",
                [result.wo_id.into()],
            ))
            .await
            .expect("query")
            .expect("WO must exist");

        let wo_source: i64 = wo_row.try_get("", "source_di_id").expect("source_di_id");
        let wo_status: String = wo_row.try_get("", "status").expect("status");
        let wo_code: String = wo_row.try_get("", "code").expect("code");

        assert_eq!(wo_source, di_id, "WO must reference the source DI");
        assert!(
            wo_status == "draft" || wo_status == "planning",
            "WO status must be draft/planning shell; got '{wo_status}'"
        );
        assert_eq!(wo_code, result.wo_code, "WO code must match result");

        let rv = get_row_version(&db, di_id).await;
        assert_eq!(rv, version + 1, "row_version must increment by 1");
    }

    #[tokio::test]
    async fn v4_conversion_records_event_and_transition_log() {
        let db = setup().await;
        let user_id = get_user_id(&db).await;
        let (di_id, version) = advance_to_approved(&db, user_id).await;

        convert_di_to_work_order(
            &db,
            WoConversionInput {
                di_id,
                actor_id: user_id,
                expected_row_version: version,
                conversion_notes: Some("Test notes".to_string()),
            },
        )
        .await
        .expect("conversion should succeed");

        // Review event: 'converted' with step_up_used = true
        let events = get_review_events(&db, di_id).await.expect("events");
        let convert_event = events
            .iter()
            .find(|e| e.event_type == "converted")
            .expect("must have a 'converted' event");
        assert!(
            convert_event.step_up_used,
            "converted event must record step_up_used = true"
        );
        assert_eq!(convert_event.from_status.as_str(), "approved");
        assert_eq!(convert_event.to_status.as_str(), "closed");
        assert_eq!(convert_event.reason_code.as_deref(), Some("converted_to_wo"));

        // State transition log
        let log_row = db
            .query_one(Statement::from_sql_and_values(
                DbBackend::Sqlite,
                "SELECT from_status, to_status, action, notes \
                 FROM di_state_transition_log WHERE di_id = ? AND action = 'convert'",
                [di_id.into()],
            ))
            .await
            .expect("query")
            .expect("transition log must exist for 'convert'");

        let from: String = log_row.try_get("", "from_status").expect("from_status");
        let to: String = log_row.try_get("", "to_status").expect("to_status");
        let notes: Option<String> = log_row.try_get("", "notes").ok();

        assert_eq!(from, "approved");
        assert_eq!(to, "closed");
        assert_eq!(notes.as_deref(), Some("Test notes"));
    }

    #[tokio::test]
    async fn v4_wo_code_increments_sequentially() {
        let db = setup().await;
        let user_id = get_user_id(&db).await;

        let (di_id_1, v1) = advance_to_approved(&db, user_id).await;
        let r1 = convert_di_to_work_order(
            &db,
            WoConversionInput {
                di_id: di_id_1,
                actor_id: user_id,
                expected_row_version: v1,
                conversion_notes: None,
            },
        )
        .await
        .expect("first conversion");

        let (di_id_2, v2) = advance_to_approved(&db, user_id).await;
        let r2 = convert_di_to_work_order(
            &db,
            WoConversionInput {
                di_id: di_id_2,
                actor_id: user_id,
                expected_row_version: v2,
                conversion_notes: None,
            },
        )
        .await
        .expect("second conversion");

        let dev = crate::sync::device_code::this_device_code(&db)
            .await
            .expect("device code");
        assert_eq!(r1.wo_code, format!("OT-{dev}-0001"), "first WO code of this device");
        assert_eq!(r2.wo_code, format!("OT-{dev}-0002"), "second WO code of this device");
    }

    // ═══════════════════════════════════════════════════════════════════════
    // V5 – DI locked after conversion
    // ═══════════════════════════════════════════════════════════════════════

    #[tokio::test]
    async fn v5_converted_di_rejects_draft_field_updates() {
        let db = setup().await;
        let user_id = get_user_id(&db).await;
        let (di_id, version) = advance_to_approved(&db, user_id).await;

        let converted = convert_di_to_work_order(
            &db,
            WoConversionInput {
                di_id,
                actor_id: user_id,
                expected_row_version: version,
                conversion_notes: None,
            },
        )
        .await
        .expect("conversion should succeed");

        assert_eq!(converted.di.status, "closed");

        let result = update_di_draft_fields(
            &db,
            DiDraftUpdateInput {
                id: di_id,
                expected_row_version: converted.di.row_version,
                title: Some("Modified title after conversion".to_string()),
                description: None,
                request_type: None,
                symptom_code_id: None,
                impact_level: None,
                production_impact: None,
                safety_flag: None,
                environmental_flag: None,
                quality_flag: None,
                reported_urgency: None,
                observed_at: None,
            },
            None,
        )
        .await;

        assert!(result.is_err(), "update_di_draft_fields must fail on a closed DI");

        let err = result.unwrap_err();
        let err_str = err.to_string();
        assert!(
            err_str.contains("submitted") || err_str.contains("returned_for_clarification"),
            "Error must mention allowed statuses: got '{err_str}'"
        );
    }

    #[tokio::test]
    async fn v5_double_conversion_fails() {
        let db = setup().await;
        let user_id = get_user_id(&db).await;
        let (di_id, version) = advance_to_approved(&db, user_id).await;

        let converted = convert_di_to_work_order(
            &db,
            WoConversionInput {
                di_id,
                actor_id: user_id,
                expected_row_version: version,
                conversion_notes: None,
            },
        )
        .await
        .expect("first conversion should succeed");

        let result = convert_di_to_work_order(
            &db,
            WoConversionInput {
                di_id,
                actor_id: user_id,
                expected_row_version: converted.di.row_version,
                conversion_notes: None,
            },
        )
        .await;

        assert!(
            result.is_err(),
            "second conversion attempt must fail — DI is already closed"
        );
    }
    // ═══════════════════════════════════════════════════════════════════════
    // V6 – Triage context carried onto the WO (urgency, permit / LOTO gate)
    // ═══════════════════════════════════════════════════════════════════════

    async fn wo_urgency_code_and_permit(db: &sea_orm::DatabaseConnection, wo_id: i64) -> (Option<String>, i64) {
        let row = db
            .query_one(Statement::from_sql_and_values(
                DbBackend::Sqlite,
                "SELECT ul.code AS urgency_code, w.requires_permit \
                 FROM work_orders w LEFT JOIN reference_values ul ON ul.id = w.urgency_id \
                 WHERE w.id = ?",
                [wo_id.into()],
            ))
            .await
            .expect("query")
            .expect("WO must exist");
        (
            row.try_get::<Option<String>>("", "urgency_code").expect("urgency_code"),
            row.try_get::<i64>("", "requires_permit").expect("requires_permit"),
        )
    }

    #[tokio::test]
    async fn v6_safety_flagged_di_converts_to_permit_required_wo_with_validated_urgency() {
        let db = setup().await;
        let user_id = get_user_id(&db).await;
        let (di_id, _) = advance_to_approved(&db, user_id).await;
        db.execute(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "UPDATE intervention_requests SET safety_flag = 1 WHERE id = ?",
            [di_id.into()],
        ))
        .await
        .expect("flag DI as safety-relevant");

        let result = convert_di_to_work_order(
            &db,
            WoConversionInput {
                di_id,
                actor_id: user_id,
                expected_row_version: get_row_version(&db, di_id).await,
                conversion_notes: None,
            },
        )
        .await
        .expect("conversion should succeed");

        let (urgency, requires_permit) = wo_urgency_code_and_permit(&db, result.wo_id).await;
        // Screening validated `high` over the reported `medium`.
        assert_eq!(urgency.as_deref(), Some("high"), "validated urgency must be carried");
        assert_eq!(
            requires_permit, 1,
            "safety flag must make the permit / LOTO gate mandatory"
        );
    }

    #[tokio::test]
    async fn v6_unvalidated_urgency_falls_back_to_reported_and_no_permit_without_safety_flag() {
        let db = setup().await;
        let user_id = get_user_id(&db).await;
        let (di_id, _) = advance_to_approved(&db, user_id).await;
        db.execute(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "UPDATE intervention_requests SET validated_urgency = NULL, reported_urgency = 'emergency' WHERE id = ?",
            [di_id.into()],
        ))
        .await
        .expect("clear validated urgency");

        let result = convert_di_to_work_order(
            &db,
            WoConversionInput {
                di_id,
                actor_id: user_id,
                expected_row_version: get_row_version(&db, di_id).await,
                conversion_notes: None,
            },
        )
        .await
        .expect("conversion should succeed");

        let (urgency, requires_permit) = wo_urgency_code_and_permit(&db, result.wo_id).await;
        assert_eq!(
            urgency.as_deref(),
            Some("emergency"),
            "reported urgency is the fallback"
        );
        assert_eq!(requires_permit, 0, "no safety flag → no permit requirement forced");
    }

    // ═══════════════════════════════════════════════════════════════════════
    // V7 – Shared urgency scale, maintenance nature and symptom carried onto the WO
    // ═══════════════════════════════════════════════════════════════════════

    async fn convert(db: &sea_orm::DatabaseConnection, user_id: i64, di_id: i64) -> i64 {
        convert_di_to_work_order(
            db,
            WoConversionInput {
                di_id,
                actor_id: user_id,
                expected_row_version: get_row_version(db, di_id).await,
                conversion_notes: None,
            },
        )
        .await
        .expect("conversion should succeed")
        .wo_id
    }

    async fn wo_type_code(db: &sea_orm::DatabaseConnection, wo_id: i64) -> String {
        db.query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT t.code FROM work_orders w JOIN reference_values t ON t.id = w.type_id WHERE w.id = ?",
            [wo_id.into()],
        ))
        .await
        .expect("query")
        .expect("WO type")
        .try_get::<String>("", "code")
        .expect("code")
    }

    #[tokio::test]
    async fn v7_emergency_request_becomes_immediate_corrective_work_on_the_shared_scale() {
        let db = setup().await;
        let user_id = get_user_id(&db).await;
        let (di_id, _) = advance_to_approved(&db, user_id).await;
        db.execute(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "UPDATE intervention_requests SET validated_urgency = 'emergency' WHERE id = ?",
            [di_id.into()],
        ))
        .await
        .expect("validate as emergency");

        let wo_id = convert(&db, user_id, di_id).await;
        let (urgency, _) = wo_urgency_code_and_permit(&db, wo_id).await;
        assert_eq!(urgency.as_deref(), Some("emergency"));
        assert_eq!(wo_type_code(&db, wo_id).await, "emergency");
        assert_eq!(
            crate::wo::types::work_order_nature(&db, wo_id).await.unwrap(),
            Some(crate::wo::types::MaintenanceNature::CorrectiveImmediate)
        );
        let wo = crate::wo::queries::get_work_order(&db, wo_id).await.unwrap().unwrap();
        assert_eq!(wo.urgency_code.as_deref(), Some("emergency"));
        assert_eq!(wo.urgency_rank, Some(1));
        assert_eq!(wo.nature_code.as_deref(), Some("corrective_immediate"));
    }

    #[tokio::test]
    async fn v7_non_emergency_repair_is_deferred_corrective_and_preventive_request_is_preventive() {
        let db = setup().await;
        let user_id = get_user_id(&db).await;
        let (repair, _) = advance_to_approved(&db, user_id).await;
        let wo_repair = convert(&db, user_id, repair).await;
        assert_eq!(wo_type_code(&db, wo_repair).await, "corrective");
        assert_eq!(
            crate::wo::types::work_order_nature(&db, wo_repair).await.unwrap(),
            Some(crate::wo::types::MaintenanceNature::CorrectiveDeferred)
        );

        let (preventive, _) = advance_to_approved(&db, user_id).await;
        db.execute(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "UPDATE intervention_requests SET request_type = 'preventive' WHERE id = ?",
            [preventive.into()],
        ))
        .await
        .expect("preventive request");
        let wo_preventive = convert(&db, user_id, preventive).await;
        assert_eq!(wo_type_code(&db, wo_preventive).await, "preventive");
    }

    async fn wo_symptom(db: &sea_orm::DatabaseConnection, wo_id: i64) -> Option<i64> {
        db.query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT symptom_id FROM work_order_failure_details WHERE work_order_id = ?",
            [wo_id.into()],
        ))
        .await
        .expect("query")
        .expect("failure details")
        .try_get("", "symptom_id")
        .expect("symptom_id")
    }

    #[tokio::test]
    async fn v7_the_classification_kept_at_triage_is_the_symptom_of_the_order() {
        let db = setup().await;
        let user_id = get_user_id(&db).await;
        let reported = seeded_symptom_id(&db).await;
        let validated = crate::di::reference_catalog::resolve_di_symptom_id_by_code(&db, "noise")
            .await
            .expect("lookup")
            .expect("seeded symptom");

        // A quick request without a symptom, classified by the supervisor.
        let (quick, _) = approved_request(&db, user_id, None, validated).await;
        // Both given: the supervisor's word wins over the reporter's.
        let (both, _) = approved_request(&db, user_id, Some(reported), validated).await;
        // A classification of another list (older data) is no symptom: the reporter's stays, and
        // the conversion goes through with none at all.
        let (other_list, _) = approved_request(&db, user_id, Some(reported), 900001).await;
        let (none, _) = approved_request(&db, user_id, None, 900001).await;

        // The similar requests follow the same rule: `quick` and `both` are the noise ones.
        let mut noisy: Vec<i64> = crate::di::queries::get_recent_similar_dis(&db, 1, Some(validated), 7)
            .await
            .expect("similar")
            .iter()
            .map(|d| d.id)
            .collect();
        noisy.sort_unstable();
        assert_eq!(noisy, vec![quick, both]);

        for (di_id, expected) in [
            (quick, Some(validated)),
            (both, Some(validated)),
            (other_list, Some(reported)),
            (none, None),
        ] {
            let wo_id = convert(&db, user_id, di_id).await;
            assert_eq!(wo_symptom(&db, wo_id).await, expected, "request {di_id}");
        }
    }

    #[tokio::test]
    async fn v7_request_symptom_is_carried_as_is_onto_the_close_out() {
        let db = setup().await;
        let user_id = get_user_id(&db).await;
        let (di_id, _) = advance_to_approved(&db, user_id).await;
        let di_symptom: i64 = db
            .query_one(Statement::from_sql_and_values(
                DbBackend::Sqlite,
                "SELECT symptom_code_id FROM intervention_requests WHERE id = ?",
                [di_id.into()],
            ))
            .await
            .unwrap()
            .unwrap()
            .try_get("", "symptom_code_id")
            .unwrap();
        let wo_id = convert(&db, user_id, di_id).await;
        let wo_symptom: Option<i64> = db
            .query_one(Statement::from_sql_and_values(
                DbBackend::Sqlite,
                "SELECT symptom_id FROM work_order_failure_details WHERE work_order_id = ?",
                [wo_id.into()],
            ))
            .await
            .unwrap()
            .unwrap()
            .try_get("", "symptom_id")
            .unwrap();
        assert_eq!(wo_symptom, Some(di_symptom), "one list: the same value on both records");
        let in_shared_list = crate::wo::closeout_reference_catalog::resolve_work_symptom_id_by_code(&db, "vibration")
            .await
            .unwrap();
        assert_eq!(in_shared_list, Some(di_symptom));
    }

    // ═══════════════════════════════════════════════════════════════════════
    // AU-73 – no request, and no conversion, on retired equipment
    // ═══════════════════════════════════════════════════════════════════════

    /// Retires equipment 1 (Déclassé), the status tagged `retired` in the published list.
    async fn retire_equipment(db: &sea_orm::DatabaseConnection) {
        crate::assets::taxonomy_reference::ensure_equipment_taxonomy_reference_integrity(db)
            .await
            .expect("status tags");
        db.execute(Statement::from_string(
            DbBackend::Sqlite,
            "UPDATE equipment SET lifecycle_status = 'DECOMMISSIONED' WHERE id = 1".to_string(),
        ))
        .await
        .expect("retire equipment");
    }

    fn refused_with(err: crate::errors::AppError, code: &str) -> bool {
        matches!(err, crate::errors::AppError::ValidationFailed(lines) if lines.iter().any(|l| l.starts_with(code)))
    }

    #[tokio::test]
    async fn au73_a_request_on_retired_equipment_is_refused() {
        let db = setup().await;
        let user_id = get_user_id(&db).await;
        retire_equipment(&db).await;
        let before = count_dis(&db).await;

        let err = create_intervention_request(&db, make_create_input(&db, user_id).await)
            .await
            .expect_err("retired equipment");
        assert!(refused_with(err, "GATE_DI_EQUIPMENT_RETIRED:asset=EQ-TEST-001:"));
        assert_eq!(count_dis(&db).await, before, "nothing written");
    }

    #[tokio::test]
    async fn au73_an_approved_request_is_not_converted_once_its_equipment_is_retired() {
        let db = setup().await;
        let user_id = get_user_id(&db).await;
        let (di_id, version) = advance_to_approved(&db, user_id).await;
        retire_equipment(&db).await;

        let err = convert_di_to_work_order(
            &db,
            WoConversionInput {
                di_id,
                actor_id: user_id,
                expected_row_version: version,
                conversion_notes: None,
            },
        )
        .await
        .expect_err("retired equipment");
        assert!(refused_with(err, "GATE_WO_EQUIPMENT_RETIRED:asset=EQ-TEST-001:"));
        assert_eq!(
            get_di_status(&db, di_id).await,
            "approved",
            "the request stays approved"
        );
        let wos = db
            .query_one(Statement::from_sql_and_values(
                DbBackend::Sqlite,
                "SELECT COUNT(*) AS c FROM work_orders WHERE source_di_id = ?",
                [di_id.into()],
            ))
            .await
            .expect("query")
            .expect("row")
            .try_get::<i64>("", "c")
            .expect("c");
        assert_eq!(wos, 0, "no work order");
    }

    async fn count_dis(db: &sea_orm::DatabaseConnection) -> i64 {
        db.query_one(Statement::from_string(
            DbBackend::Sqlite,
            "SELECT COUNT(*) AS c FROM intervention_requests".to_string(),
        ))
        .await
        .expect("query")
        .expect("row")
        .try_get::<i64>("", "c")
        .expect("c")
    }
}
