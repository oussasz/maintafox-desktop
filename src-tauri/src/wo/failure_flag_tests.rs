//! "Vraie panne" (migration 304, `wo::failure_flag`): the back-fill of closed work orders, the
//! decision at the close and before it, and what it changes (failure record, coding gates).

#[cfg(test)]
mod tests {
    use sea_orm::{ConnectionTrait, DbBackend, Statement};

    use crate::errors::AppError;
    use crate::migrations::m20261210_000304_work_order_real_failure::BACKFILL_SQL;
    use crate::wo::closeout::{self, WoCloseInput};
    use crate::wo::closeout_tests::tests::{
        admin_id, advance_to_completed_verified, clear_rams_for_close_gate, create_wo_in_progress, setup,
    };
    use crate::wo::failure_flag::{self, WoFailureFlagInput, CODE_CLOSED, CODE_NOT_CORRECTIVE, CODE_RECORDED};
    use crate::wo::types::{effective_is_failure, work_order_is_failure, MaintenanceNature};

    async fn stored_flag(db: &sea_orm::DatabaseConnection, wo_id: i64) -> Option<i64> {
        db.query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT is_failure FROM work_orders WHERE id = ?",
            [wo_id.into()],
        ))
        .await
        .expect("read flag")
        .expect("work order")
        .try_get::<Option<i64>>("", "is_failure")
        .expect("is_failure")
    }

    async fn set_stored_flag(db: &sea_orm::DatabaseConnection, wo_id: i64, value: Option<i64>) {
        db.execute(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "UPDATE work_orders SET is_failure = ? WHERE id = ?",
            [value.into(), wo_id.into()],
        ))
        .await
        .expect("set flag");
    }

    async fn failure_event_count(db: &sea_orm::DatabaseConnection, wo_id: i64) -> i64 {
        db.query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT COUNT(*) AS n FROM failure_events WHERE source_type = 'work_order' AND source_id = ?",
            [wo_id.into()],
        ))
        .await
        .expect("count events")
        .expect("row")
        .try_get::<i64>("", "n")
        .expect("n")
    }

    async fn make_preventive(db: &sea_orm::DatabaseConnection, wo_id: i64) {
        let type_id = crate::wo::types::resolve_work_order_type_id_by_code(db, "preventive")
            .await
            .expect("preventive type");
        db.execute(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "UPDATE work_orders SET type_id = ? WHERE id = ?",
            [type_id.into(), wo_id.into()],
        ))
        .await
        .expect("preventive");
    }

    async fn mark_closed(db: &sea_orm::DatabaseConnection, wo_id: i64) {
        db.execute(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "UPDATE work_orders SET status_id = (SELECT id FROM work_order_statuses WHERE code = 'closed'), \
                    closed_at = '2026-11-01T00:00:00Z' WHERE id = ?",
            [wo_id.into()],
        ))
        .await
        .expect("closed");
    }

    fn refused_with(err: AppError, code: &str) {
        match err {
            AppError::ValidationFailed(msgs) => assert!(msgs.iter().any(|m| m.starts_with(code)), "{msgs:?}"),
            other => panic!("expected {code}, got {other:?}"),
        }
    }

    #[test]
    fn only_corrective_work_can_be_a_failure() {
        let corrective = Some(MaintenanceNature::CorrectiveImmediate);
        assert!(effective_is_failure(corrective, None), "undecided corrective = failure");
        assert!(effective_is_failure(corrective, Some(true)));
        assert!(!effective_is_failure(corrective, Some(false)));
        let preventive = Some(MaintenanceNature::PreventivePredetermined);
        assert!(!effective_is_failure(preventive, None));
        assert!(
            !effective_is_failure(preventive, Some(true)),
            "a stray 1 is not a failure"
        );
        assert!(!effective_is_failure(None, Some(true)));
    }

    #[tokio::test]
    async fn backfill_sets_closed_work_orders_only_and_keeps_decisions() {
        let db = setup().await;
        let (closed_corrective, _) = create_wo_in_progress(&db).await;
        let (closed_preventive, _) = create_wo_in_progress(&db).await;
        let (open_corrective, _) = create_wo_in_progress(&db).await;
        let (closed_decided, _) = create_wo_in_progress(&db).await;
        make_preventive(&db, closed_preventive).await;
        for wo in [closed_corrective, closed_preventive, closed_decided] {
            mark_closed(&db, wo).await;
        }
        for wo in [closed_corrective, closed_preventive, open_corrective] {
            set_stored_flag(&db, wo, None).await;
        }
        set_stored_flag(&db, closed_decided, Some(0)).await;

        db.execute_unprepared(BACKFILL_SQL).await.expect("backfill");
        assert_eq!(stored_flag(&db, closed_corrective).await, Some(1));
        assert_eq!(
            stored_flag(&db, closed_preventive).await,
            None,
            "only corrective work stores a value"
        );
        assert_eq!(stored_flag(&db, open_corrective).await, None, "open stays undecided");
        assert_eq!(stored_flag(&db, closed_decided).await, Some(0), "a decision is kept");

        // Run twice: nothing changes.
        db.execute_unprepared(BACKFILL_SQL).await.expect("backfill again");
        assert_eq!(stored_flag(&db, closed_corrective).await, Some(1));
    }

    #[tokio::test]
    async fn closing_without_a_decision_keeps_todays_behaviour() {
        let db = setup().await;
        let actor = admin_id(&db).await;
        let (wo_id, rv) = create_wo_in_progress(&db).await;
        let rv = advance_to_completed_verified(&db, wo_id, rv).await;
        let closed = closeout::close_wo(
            &db,
            WoCloseInput {
                wo_id,
                actor_id: actor,
                expected_row_version: rv,
                ..Default::default()
            },
        )
        .await
        .expect("close");
        assert_eq!(closed.is_failure, Some(true));
        assert_eq!(failure_event_count(&db, wo_id).await, 1, "a failure record as before");
    }

    #[tokio::test]
    async fn not_a_real_failure_needs_no_coding_and_raises_no_failure_record() {
        let db = setup().await;
        let actor = admin_id(&db).await;
        let (wo_id, rv) = create_wo_in_progress(&db).await;
        let rv = advance_to_completed_verified(&db, wo_id, rv).await;
        clear_rams_for_close_gate(&db, wo_id).await;

        // Undecided: a corrective work order is a failure, so its coding is still required.
        let err = closeout::close_wo(
            &db,
            WoCloseInput {
                wo_id,
                actor_id: actor,
                expected_row_version: rv,
                ..Default::default()
            },
        )
        .await
        .expect_err("coding required");
        refused_with(err, "GATE_CLOSEOUT_FAILURE_CODING_REQUIRED");
        assert_eq!(stored_flag(&db, wo_id).await, None, "the refused close stored nothing");

        let closed = closeout::close_wo(
            &db,
            WoCloseInput {
                wo_id,
                actor_id: actor,
                expected_row_version: rv,
                is_failure: Some(false),
                ..Default::default()
            },
        )
        .await
        .expect("close without coding");
        assert_eq!(closed.status_code.as_deref(), Some("closed"));
        assert_eq!(closed.is_failure, Some(false));
        assert_eq!(failure_event_count(&db, wo_id).await, 0, "no failure record");
        let missing = crate::reliability::queries::list_wos_missing_failure_mode(&db, None, None)
            .await
            .expect("missing failure mode");
        assert!(missing.iter().all(|r| r.work_order_id != wo_id), "{missing:?}");
    }

    #[tokio::test]
    async fn a_stale_close_is_refused_before_the_decision_is_read() {
        let db = setup().await;
        let actor = admin_id(&db).await;
        let (wo_id, rv) = create_wo_in_progress(&db).await;
        let rv = advance_to_completed_verified(&db, wo_id, rv).await;
        make_preventive(&db, wo_id).await;
        // A refused decision on a stale version: the version check answers first, so the work order
        // is left exactly as it was, whatever the decision said.
        let err = closeout::close_wo(
            &db,
            WoCloseInput {
                wo_id,
                actor_id: actor,
                expected_row_version: rv - 1,
                is_failure: Some(true),
                ..Default::default()
            },
        )
        .await
        .expect_err("stale");
        refused_with(err, "GATE_RECORD_CHANGED_ELSEWHERE");
        assert_eq!(stored_flag(&db, wo_id).await, None, "nothing written");
    }

    #[tokio::test]
    async fn a_preventive_work_order_cannot_be_declared_a_failure() {
        let db = setup().await;
        let actor = admin_id(&db).await;
        let (wo_id, rv) = create_wo_in_progress(&db).await;
        let rv = advance_to_completed_verified(&db, wo_id, rv).await;
        make_preventive(&db, wo_id).await;
        let err = closeout::close_wo(
            &db,
            WoCloseInput {
                wo_id,
                actor_id: actor,
                expected_row_version: rv,
                is_failure: Some(true),
                ..Default::default()
            },
        )
        .await
        .expect_err("refused");
        refused_with(err, CODE_NOT_CORRECTIVE);
        assert_eq!(stored_flag(&db, wo_id).await, None);

        let closed = closeout::close_wo(
            &db,
            WoCloseInput {
                wo_id,
                actor_id: actor,
                expected_row_version: rv,
                ..Default::default()
            },
        )
        .await
        .expect("close preventive");
        assert_eq!(closed.is_failure, None, "not corrective: nothing stored");
        assert_eq!(stored_flag(&db, wo_id).await, None);
        assert_eq!(failure_event_count(&db, wo_id).await, 0);
    }

    #[tokio::test]
    async fn the_flag_is_set_on_an_open_corrective_work_order_only() {
        let db = setup().await;
        let actor = admin_id(&db).await;
        let (wo_id, rv) = create_wo_in_progress(&db).await;

        // Stale version: refused.
        let err = failure_flag::set_failure_flag(
            &db,
            WoFailureFlagInput {
                wo_id,
                is_failure: false,
                expected_row_version: rv - 1,
            },
        )
        .await
        .expect_err("stale");
        refused_with(err, "GATE_RECORD_CHANGED_ELSEWHERE");

        let wo = failure_flag::set_failure_flag(
            &db,
            WoFailureFlagInput {
                wo_id,
                is_failure: false,
                expected_row_version: rv,
            },
        )
        .await
        .expect("set");
        assert_eq!(wo.is_failure, Some(false));
        assert_eq!(wo.row_version, rv + 1);

        // Not a failure: the completion asks for no failure coding.
        clear_rams_for_close_gate(&db, wo_id).await;
        let gates = crate::wo::execution::evaluate_completion_gates(&db, wo_id)
            .await
            .expect("gates");
        for code in ["FAILURE_MODE", "SYMPTOM", "ROOT_CAUSE"] {
            assert!(gates.iter().any(|g| g.code == code && !g.required), "{code}: {gates:?}");
        }

        // The close keeps the stored decision.
        let rv = advance_to_completed_verified(&db, wo_id, wo.row_version).await;
        clear_rams_for_close_gate(&db, wo_id).await;
        let closed = closeout::close_wo(
            &db,
            WoCloseInput {
                wo_id,
                actor_id: actor,
                expected_row_version: rv,
                ..Default::default()
            },
        )
        .await
        .expect("close");
        assert_eq!(closed.is_failure, Some(false));
        assert_eq!(failure_event_count(&db, wo_id).await, 0);

        // Closed: no change any more.
        let err = failure_flag::set_failure_flag(
            &db,
            WoFailureFlagInput {
                wo_id,
                is_failure: true,
                expected_row_version: closed.row_version,
            },
        )
        .await
        .expect_err("closed");
        refused_with(err, CODE_CLOSED);

        // Not corrective: refused.
        let (preventive, prv) = create_wo_in_progress(&db).await;
        make_preventive(&db, preventive).await;
        let err = failure_flag::set_failure_flag(
            &db,
            WoFailureFlagInput {
                wo_id: preventive,
                is_failure: true,
                expected_row_version: prv,
            },
        )
        .await
        .expect_err("preventive");
        refused_with(err, CODE_NOT_CORRECTIVE);
    }

    #[tokio::test]
    async fn a_reopened_failure_with_its_record_stays_a_failure() {
        let db = setup().await;
        let actor = admin_id(&db).await;
        let (wo_id, rv) = create_wo_in_progress(&db).await;
        let rv = advance_to_completed_verified(&db, wo_id, rv).await;
        let closed = closeout::close_wo(
            &db,
            WoCloseInput {
                wo_id,
                actor_id: actor,
                expected_row_version: rv,
                ..Default::default()
            },
        )
        .await
        .expect("close");
        assert_eq!(failure_event_count(&db, wo_id).await, 1);
        let reopened = closeout::reopen_wo(
            &db,
            closeout::WoReopenInput {
                wo_id,
                actor_id: actor,
                expected_row_version: closed.row_version,
                reason: "Leak came back".into(),
                target_status: None,
                estimated_remaining_hours: None,
                paper_permit_confirmed: false,
            },
        )
        .await
        .expect("reopen");

        let err = failure_flag::set_failure_flag(
            &db,
            WoFailureFlagInput {
                wo_id,
                is_failure: false,
                expected_row_version: reopened.row_version,
            },
        )
        .await
        .expect_err("recorded");
        refused_with(err, CODE_RECORDED);
        assert_eq!(stored_flag(&db, wo_id).await, Some(1));

        // Nor at the close.
        let err = closeout::store_close_failure_flag(&db, wo_id, Some(false))
            .await
            .expect_err("recorded at close");
        refused_with(err, CODE_RECORDED);

        // A stored 0 next to the record (a close from a PC without the column, a sync race) still
        // reads as a failure everywhere: the record wins.
        set_stored_flag(&db, wo_id, Some(0)).await;
        assert!(work_order_is_failure(&db, wo_id).await.expect("reading"));
        let wo = crate::wo::queries::get_work_order(&db, wo_id)
            .await
            .expect("read")
            .expect("wo");
        assert_eq!(wo.is_failure, Some(true));
        assert!(closeout::store_close_failure_flag(&db, wo_id, None)
            .await
            .expect("close keeps it a failure"));
        assert_eq!(stored_flag(&db, wo_id).await, Some(1));
    }

    #[tokio::test]
    async fn the_data_quality_view_lists_real_failures_only() {
        let db = setup().await;
        let actor = admin_id(&db).await;
        let (wo_id, rv) = create_wo_in_progress(&db).await;
        let rv = advance_to_completed_verified(&db, wo_id, rv).await;
        clear_rams_for_close_gate(&db, wo_id).await;
        closeout::close_wo(
            &db,
            WoCloseInput {
                wo_id,
                actor_id: actor,
                expected_row_version: rv,
                is_failure: Some(false),
                ..Default::default()
            },
        )
        .await
        .expect("close, not a failure");
        db.execute(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "INSERT INTO work_order_failure_details (work_order_id) VALUES (?)",
            [wo_id.into()],
        ))
        .await
        .expect("uncoded failure details");

        async fn flagged(db: &sea_orm::DatabaseConnection, wo_id: i64) -> bool {
            db.query_one(Statement::from_sql_and_values(
                DbBackend::Sqlite,
                "SELECT COUNT(*) AS n FROM v_ram_data_quality_issues v \
                  WHERE v.issue_code = 'MISSING_FAILURE_MODE' \
                    AND v.equipment_id = (SELECT equipment_id FROM work_orders WHERE id = ?)",
                [wo_id.into()],
            ))
            .await
            .expect("view")
            .expect("row")
            .try_get::<i64>("", "n")
            .expect("n")
                > 0
        }
        assert!(!flagged(&db, wo_id).await, "not a real failure: no coding gap");
        set_stored_flag(&db, wo_id, None).await;
        assert!(
            flagged(&db, wo_id).await,
            "an undecided corrective work order is a failure"
        );
    }
}
