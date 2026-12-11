//! Failure coding completed after the close (`wo::post_close_coding`): what is written, what is
//! never touched, the refusals, and the sync re-check exception.

#[cfg(test)]
mod tests {
    use sea_orm::{ConnectionTrait, DatabaseConnection, DbBackend, Statement};
    use serde_json::{json, Map, Value};

    use crate::errors::AppError;
    use crate::wo::closeout_tests::tests::{admin_id, create_wo_in_progress, setup};
    use crate::wo::post_close_coding::{
        complete_coding, is_coding_completion, received_completion_allowed, PostCloseCodingInput, AUDIT_ACTION,
        CODE_CAUSE_NOT_DETERMINED, CODE_NOT_CLOSED, CODE_NOT_FAILURE, CODE_VALUE,
    };

    async fn exec(db: &DatabaseConnection, sql: &str, values: Vec<sea_orm::Value>) {
        db.execute(Statement::from_sql_and_values(DbBackend::Sqlite, sql, values))
            .await
            .expect("exec");
    }

    async fn one(db: &DatabaseConnection, sql: &str, values: Vec<sea_orm::Value>) -> sea_orm::QueryResult {
        db.query_one(Statement::from_sql_and_values(DbBackend::Sqlite, sql, values))
            .await
            .expect("query")
            .expect("row")
    }

    async fn value_id(db: &DatabaseConnection, domain: &str, code: &str) -> i64 {
        crate::wo::closeout_reference_catalog::ensure_value(db, domain, code, code, None, None, 90)
            .await
            .expect("value");
        one(
            db,
            "SELECT rv.id FROM reference_values rv JOIN reference_sets rs ON rs.id = rv.set_id \
             JOIN reference_domains rd ON rd.id = rs.domain_id WHERE rd.code = ? AND rv.code = ?",
            vec![domain.into(), code.into()],
        )
        .await
        .try_get("", "id")
        .expect("id")
    }

    /// A corrective work order closed on 2026-11-01 with its failure record, as a close leaves it;
    /// returns (wo id, row_version).
    async fn closed_failure(db: &DatabaseConnection) -> (i64, i64) {
        let (wo_id, _) = create_wo_in_progress(db).await;
        exec(
            db,
            "UPDATE work_orders SET status_id = (SELECT id FROM work_order_statuses WHERE code = 'closed'), \
                    closed_at = '2026-11-01T00:00:00Z', actual_end = '2026-11-01T00:00:00Z' WHERE id = ?",
            vec![wo_id.into()],
        )
        .await;
        let actor = admin_id(db).await;
        crate::reliability::queries::ingest_failure_event_from_closed_wo(db, wo_id, actor)
            .await
            .expect("ingest")
            .expect("failure record");
        let rv = crate::wo::closeout::wo_row_version(db, wo_id).await.expect("rv");
        (wo_id, rv)
    }

    fn input(wo_id: i64, rv: i64, mode: Option<i64>) -> PostCloseCodingInput {
        PostCloseCodingInput {
            wo_id,
            expected_row_version: rv,
            failure_mode_id: mode,
            failure_cause_id: None,
            failure_mechanism_id: None,
            detection_method_id: None,
            failure_effect_id: None,
        }
    }

    fn refused_with(result: Result<impl std::fmt::Debug, AppError>, code: &str) {
        match result {
            Err(AppError::ValidationFailed(msgs)) => assert!(msgs.iter().any(|m| m.starts_with(code)), "{msgs:?}"),
            other => panic!("expected {code}, got {other:?}"),
        }
    }

    async fn audit_count(db: &DatabaseConnection, wo_id: i64) -> i64 {
        one(
            db,
            "SELECT COUNT(*) AS n FROM wo_change_events WHERE wo_id = ? AND action = ?",
            vec![wo_id.into(), AUDIT_ACTION.into()],
        )
        .await
        .try_get("", "n")
        .expect("n")
    }

    #[tokio::test]
    async fn a_closed_failure_gets_its_coding_and_its_failure_record_follows() {
        let db = setup().await;
        let (wo_id, rv) = closed_failure(&db).await;
        let mode = value_id(&db, "WORK.FAILURE_MODES", "PCC-BRG").await;
        let effect = value_id(&db, "WORK.FAILURE_EFFECTS", "PCC-STOP").await;
        let before = one(
            &db,
            "SELECT status_id, closed_at, actual_start, actual_end, downtime_hours FROM work_orders WHERE id = ?",
            vec![wo_id.into()],
        )
        .await;
        let event_before = one(
            &db,
            "SELECT failed_at, restored_at, downtime_duration_hours, active_repair_hours, row_version \
             FROM failure_events WHERE source_type = 'work_order' AND source_id = ?",
            vec![wo_id.into()],
        )
        .await;

        let actor = admin_id(&db).await;
        let mut coding = input(wo_id, rv, Some(mode));
        coding.failure_effect_id = Some(effect);
        let saved = complete_coding(&db, coding, actor).await.expect("completed");
        assert_eq!(saved.wo_row_version, rv + 1);

        // The coding row every reader uses carries the values.
        let fd = one(
            &db,
            &format!(
                "SELECT failure_mode_id, failure_effect_id, cause_not_determined FROM work_order_failure_details \
                 WHERE id = {}",
                crate::wo::closeout::failure_detail_of_wo_sql("?")
            ),
            vec![wo_id.into()],
        )
        .await;
        assert_eq!(
            fd.try_get::<Option<i64>>("", "failure_mode_id").expect("mode"),
            Some(mode)
        );
        assert_eq!(
            fd.try_get::<Option<i64>>("", "failure_effect_id").expect("effect"),
            Some(effect)
        );

        // The work order is still closed, with the same dates and downtime.
        let after = one(
            &db,
            "SELECT status_id, closed_at, actual_start, actual_end, downtime_hours FROM work_orders WHERE id = ?",
            vec![wo_id.into()],
        )
        .await;
        assert_eq!(
            before.try_get::<i64>("", "status_id").expect("status"),
            after.try_get::<i64>("", "status_id").expect("status")
        );
        for c in ["closed_at", "actual_start", "actual_end"] {
            assert_eq!(
                before.try_get::<Option<String>>("", c).expect(c),
                after.try_get::<Option<String>>("", c).expect(c),
                "{c} unchanged"
            );
        }
        assert_eq!(
            before.try_get::<Option<f64>>("", "downtime_hours").expect("downtime"),
            after.try_get::<Option<f64>>("", "downtime_hours").expect("downtime")
        );

        // The failure record: coded, counted for MTBF, its times untouched, its version bumped.
        let event = one(
            &db,
            "SELECT failure_mode_id, failure_effect_id, eligible_flags_json, failed_at, restored_at, \
                    downtime_duration_hours, active_repair_hours, row_version \
             FROM failure_events WHERE source_type = 'work_order' AND source_id = ?",
            vec![wo_id.into()],
        )
        .await;
        assert_eq!(
            event.try_get::<Option<i64>>("", "failure_mode_id").expect("mode"),
            Some(mode)
        );
        assert_eq!(
            event.try_get::<Option<i64>>("", "failure_effect_id").expect("effect"),
            Some(effect)
        );
        let flags: Value =
            serde_json::from_str(&event.try_get::<String>("", "eligible_flags_json").expect("flags")).expect("json");
        assert_eq!(flags["eligible_unplanned_mtbf"], json!(true));
        assert_eq!(flags["eligible_for_strict_mtbf"], json!(true));
        for c in ["failed_at", "restored_at"] {
            assert_eq!(
                event_before.try_get::<Option<String>>("", c).expect(c),
                event.try_get::<Option<String>>("", c).expect(c),
                "{c} unchanged"
            );
        }
        for c in ["downtime_duration_hours", "active_repair_hours"] {
            assert_eq!(
                event_before.try_get::<Option<f64>>("", c).expect(c),
                event.try_get::<Option<f64>>("", c).expect(c),
                "{c} unchanged"
            );
        }
        assert_eq!(
            event.try_get::<i64>("", "row_version").expect("rv"),
            event_before.try_get::<i64>("", "row_version").expect("rv") + 1
        );

        // Audited once: who, before (empty) and after.
        let audit = one(
            &db,
            "SELECT actor_id, details_json FROM wo_change_events WHERE wo_id = ? AND action = ?",
            vec![wo_id.into(), AUDIT_ACTION.into()],
        )
        .await;
        assert_eq!(
            audit.try_get::<Option<i64>>("", "actor_id").expect("actor"),
            Some(actor)
        );
        let details: Value =
            serde_json::from_str(&audit.try_get::<String>("", "details_json").expect("details")).expect("json");
        assert_eq!(details["before"]["failure_mode_id"], Value::Null);
        assert_eq!(details["after"]["failure_mode_id"], json!(mode));
        assert_eq!(details["failure_record_updated"], json!(true));

        // A correction updates the same row and is audited again, before = the first coding.
        let other = value_id(&db, "WORK.FAILURE_MODES", "PCC-SEAL").await;
        complete_coding(&db, input(wo_id, rv + 1, Some(other)), actor)
            .await
            .expect("corrected");
        let rows: i64 = one(
            &db,
            "SELECT COUNT(*) AS n FROM work_order_failure_details WHERE work_order_id = ?",
            vec![wo_id.into()],
        )
        .await
        .try_get("", "n")
        .expect("n");
        assert_eq!(rows, 1, "one coding row");
        assert_eq!(audit_count(&db, wo_id).await, 2);
    }

    #[tokio::test]
    async fn only_a_closed_real_failure_at_the_screen_version_is_completed() {
        let db = setup().await;
        let actor = admin_id(&db).await;
        let mode = value_id(&db, "WORK.FAILURE_MODES", "PCC-BRG").await;

        // Open: coded at its close-out, not here.
        let (open, open_rv) = create_wo_in_progress(&db).await;
        let open_rv = crate::wo::closeout::wo_row_version(&db, open).await.unwrap_or(open_rv);
        refused_with(
            complete_coding(&db, input(open, open_rv, Some(mode)), actor).await,
            CODE_NOT_CLOSED,
        );

        // Stale: refused, nothing written (no row, no audit, the failure record not coded).
        let (wo_id, rv) = closed_failure(&db).await;
        refused_with(
            complete_coding(&db, input(wo_id, rv - 1, Some(mode)), actor).await,
            "GATE_RECORD_CHANGED_ELSEWHERE",
        );
        assert_eq!(audit_count(&db, wo_id).await, 0);
        let coded: Option<i64> = one(
            &db,
            "SELECT failure_mode_id FROM failure_events WHERE source_type = 'work_order' AND source_id = ?",
            vec![wo_id.into()],
        )
        .await
        .try_get("", "failure_mode_id")
        .expect("mode");
        assert_eq!(coded, None);

        // A value outside the active published list: refused.
        refused_with(
            complete_coding(&db, input(wo_id, rv, Some(mode + 100_000)), actor).await,
            CODE_VALUE,
        );

        // "Cause non déterminée" at the close: no cause afterwards.
        exec(
            &db,
            "INSERT INTO work_order_failure_details (work_order_id, cause_not_determined, is_temporary_repair, \
             is_permanent_repair) VALUES (?, 1, 0, 0)",
            vec![wo_id.into()],
        )
        .await;
        let cause = value_id(&db, "WORK.FAILURE_CAUSES", "PCC-WEAR").await;
        let mut with_cause = input(wo_id, rv, Some(mode));
        with_cause.failure_cause_id = Some(cause);
        refused_with(complete_coding(&db, with_cause, actor).await, CODE_CAUSE_NOT_DETERMINED);

        // Not a real failure (declared so on a work order without a failure record): nothing to code.
        let (other, _) = create_wo_in_progress(&db).await;
        exec(
            &db,
            "UPDATE work_orders SET is_failure = 0, status_id = (SELECT id FROM work_order_statuses WHERE code = 'closed'), \
                    closed_at = '2026-11-02T00:00:00Z' WHERE id = ?",
            vec![other.into()],
        )
        .await;
        let other_rv = crate::wo::closeout::wo_row_version(&db, other).await.expect("rv");
        refused_with(
            complete_coding(&db, input(other, other_rv, Some(mode)), actor).await,
            CODE_NOT_FAILURE,
        );
    }

    fn map(v: Value) -> Map<String, Value> {
        v.as_object().expect("object").clone()
    }

    #[test]
    fn the_sync_exception_covers_the_five_coding_columns_only() {
        let ignored = ["updated_at"];
        let local = map(json!({
            "work_order_sync_id": "wo-1", "symptom_sync_id": "s-1", "failure_mode_sync_id": null,
            "failure_cause_id": null, "detection_method_id": null, "notes": "Compte rendu",
            "cause_not_determined": 0, "updated_at": "a"
        }));
        let mut coded = local.clone();
        coded.insert("failure_mode_sync_id".into(), json!("m-1"));
        coded.insert("detection_method_id".into(), json!(7));
        coded.insert("updated_at".into(), json!("b"));
        assert!(is_coding_completion(Some(&local), &coded, &ignored));

        let mut notes = coded.clone();
        notes.insert("notes".into(), json!("Autre texte"));
        assert!(
            !is_coding_completion(Some(&local), &notes, &ignored),
            "the narrative is not coding"
        );
        let mut nd = coded.clone();
        nd.insert("cause_not_determined".into(), json!(1));
        assert!(!is_coding_completion(Some(&local), &nd, &ignored));
        let mut symptom = coded.clone();
        symptom.insert("symptom_sync_id".into(), json!("s-2"));
        assert!(
            !is_coding_completion(Some(&local), &symptom, &ignored),
            "the symptom is not completed here"
        );

        // A new row: coding only.
        let new_row = map(json!({
            "work_order_sync_id": "wo-1", "failure_mode_sync_id": "m-1", "symptom_sync_id": null,
            "is_temporary_repair": 0, "is_permanent_repair": 0, "cause_not_determined": 0, "notes": null
        }));
        assert!(is_coding_completion(None, &new_row, &ignored));
        let mut with_symptom = new_row.clone();
        with_symptom.insert("symptom_sync_id".into(), json!("s-1"));
        assert!(!is_coding_completion(None, &with_symptom, &ignored));
        let mut repaired = new_row;
        repaired.insert("is_permanent_repair".into(), json!(1));
        assert!(!is_coding_completion(None, &repaired, &ignored));

        // "Cause non déterminée" keeps cause and mechanism empty, received or not.
        let mut nd_local = local.clone();
        nd_local.insert("cause_not_determined".into(), json!(1));
        let mut nd_cause = nd_local.clone();
        nd_cause.insert("failure_cause_id".into(), json!(9));
        assert!(!is_coding_completion(Some(&nd_local), &nd_cause, &ignored));
        let mut nd_mode = nd_local.clone();
        nd_mode.insert("failure_mode_sync_id".into(), json!("m-1"));
        assert!(is_coding_completion(Some(&nd_local), &nd_mode, &ignored));
    }

    #[tokio::test]
    async fn a_received_coding_applies_only_where_this_pc_would_save_it() {
        let db = setup().await;
        let (wo_id, rv) = closed_failure(&db).await;
        exec(
            &db,
            "UPDATE work_orders SET entity_sync_id = 'wo-sync-1' WHERE id = ?",
            vec![wo_id.into()],
        )
        .await;
        assert!(received_completion_allowed(&db, "wo-sync-1", true)
            .await
            .expect("check"));

        // Once the work order has its coding row, a second (new) row is refused; a change to it is not.
        let mode = value_id(&db, "WORK.FAILURE_MODES", "PCC-BRG").await;
        complete_coding(&db, input(wo_id, rv, Some(mode)), admin_id(&db).await)
            .await
            .expect("coded");
        assert!(!received_completion_allowed(&db, "wo-sync-1", true)
            .await
            .expect("check"));
        assert!(received_completion_allowed(&db, "wo-sync-1", false)
            .await
            .expect("check"));

        // Not a real failure (a closed work order without a failure record), or not here: refused.
        let (other, _) = create_wo_in_progress(&db).await;
        exec(
            &db,
            "UPDATE work_orders SET is_failure = 0, entity_sync_id = 'wo-sync-2', \
                    status_id = (SELECT id FROM work_order_statuses WHERE code = 'closed'), \
                    closed_at = '2026-11-02T00:00:00Z' WHERE id = ?",
            vec![other.into()],
        )
        .await;
        assert!(!received_completion_allowed(&db, "wo-sync-2", true)
            .await
            .expect("check"));
        assert!(!received_completion_allowed(&db, "wo-unknown", false)
            .await
            .expect("check"));
    }
}
