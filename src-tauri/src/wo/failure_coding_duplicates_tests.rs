//! Duplicate failure coding (migration 306, `wo::failure_coding_duplicates`): the migration's
//! marks and review items, and the reliability data-quality view reading the active row only. The
//! arrival of a second coding by sync is covered in `closeout_sync_tests`.

#[cfg(test)]
mod tests {
    use sea_orm::{ConnectionTrait, DatabaseConnection, DbBackend, Statement};
    use sea_orm_migration::MigratorTrait;

    use crate::wo::closeout_tests::tests::{create_wo_in_progress, setup};
    use crate::wo::failure_coding_duplicates::FINDING_CODE;

    const MIGRATION: &str = "m20261211_000306_failure_coding_duplicates";

    async fn exec(db: &DatabaseConnection, sql: &str, values: Vec<sea_orm::Value>) {
        db.execute(Statement::from_sql_and_values(DbBackend::Sqlite, sql, values))
            .await
            .unwrap_or_else(|e| panic!("{sql}: {e}"));
    }

    async fn texts(db: &DatabaseConnection, sql: &str, values: Vec<sea_orm::Value>) -> Vec<String> {
        db.query_all(Statement::from_sql_and_values(DbBackend::Sqlite, sql, values))
            .await
            .unwrap_or_else(|e| panic!("{sql}: {e}"))
            .iter()
            .map(|r| r.try_get_by_index::<String>(0).expect("text"))
            .collect()
    }

    async fn count(db: &DatabaseConnection, sql: &str, values: Vec<sea_orm::Value>) -> i64 {
        db.query_one(Statement::from_sql_and_values(DbBackend::Sqlite, sql, values))
            .await
            .unwrap_or_else(|e| panic!("{sql}: {e}"))
            .expect("row")
            .try_get_by_index::<i64>(0)
            .expect("count")
    }

    /// A coding row as it stood before migration 306 (no duplicate mark yet).
    async fn coding_row(db: &DatabaseConnection, wo_id: i64, sync_id: &str, notes: &str) {
        exec(
            db,
            "INSERT INTO work_order_failure_details (work_order_id, notes, is_permanent_repair, entity_sync_id) \
             VALUES (?, ?, 1, ?)",
            vec![wo_id.into(), notes.into(), sync_id.into()],
        )
        .await;
    }

    /// Everything of the coding rows but the new mark, to show the migration rewrites nothing else.
    const ROWS_SNAPSHOT: &str = "SELECT id || '|' || work_order_id || '|' || COALESCE(entity_sync_id, '-') || '|' || \
         COALESCE(notes, '-') || '|' || is_permanent_repair || '|' || COALESCE(failure_mode_id, '-') \
         FROM work_order_failure_details ORDER BY id";

    /// Migration 306 on rows from before it: of a work order coded on two PCs, the row with the
    /// larger sync id is marked duplicate whatever its insertion order; a work order with one row is
    /// left alone; nothing else is rewritten; one review item for the work order with duplicates,
    /// with the identity the detector and the apply give it, not sent; the unique index then refuses
    /// a second active row.
    #[tokio::test]
    async fn migration_marks_duplicates_by_the_rule_and_raises_one_item_per_work_order() {
        let db = crate::sync::test_support::started_db_before_migration(MIGRATION).await;
        let (wo_dup, _) = create_wo_in_progress(&db).await;
        let (wo_single, _) = create_wo_in_progress(&db).await;
        // Inserted first, larger sync id: the duplicate by the rule.
        coding_row(&db, wo_dup, "fd-mig-b", "Coded on PC1").await;
        coding_row(&db, wo_dup, "fd-mig-a", "Coded on PC2").await;
        coding_row(&db, wo_single, "fd-mig-single", "Only coding").await;
        let before = texts(&db, ROWS_SNAPSHOT, vec![]).await;

        crate::migrations::Migrator::up(&db, None).await.expect("migration 306");

        assert_eq!(
            texts(&db, ROWS_SNAPSHOT, vec![]).await,
            before,
            "nothing rewritten but the mark"
        );
        let marks = texts(
            &db,
            "SELECT entity_sync_id || ':' || is_duplicate FROM work_order_failure_details ORDER BY entity_sync_id",
            vec![],
        )
        .await;
        assert_eq!(marks, vec!["fd-mig-a:0", "fd-mig-b:1", "fd-mig-single:0"]);

        let findings = texts(
            &db,
            "SELECT entity_sync_id || '|' || record_id || '|' || domain || '|' || severity || '|' || status \
             FROM data_integrity_findings WHERE finding_code = ? AND record_class = 'work_orders'",
            vec![FINDING_CODE.into()],
        )
        .await;
        let finding_id =
            crate::data_integrity::detectors::finding_sync_id(&db, FINDING_CODE, "work_orders", wo_dup, None)
                .await
                .expect("finding id");
        assert_eq!(
            findings,
            vec![format!("{finding_id}|{wo_dup}|failure_coding|warning|open")],
            "one item, for the work order with duplicates only"
        );
        let details = texts(
            &db,
            "SELECT details_json FROM data_integrity_findings WHERE entity_sync_id = ?",
            vec![finding_id.clone().into()],
        )
        .await;
        let details: serde_json::Value = serde_json::from_str(&details[0]).expect("json");
        assert_eq!(details["active_sync_id"], "fd-mig-a");
        assert_eq!(details["duplicate_sync_ids"], serde_json::json!(["fd-mig-b"]));
        assert_eq!(details["duplicate_count"], 1);
        let wo_code = texts(&db, "SELECT code FROM work_orders WHERE id = ?", vec![wo_dup.into()]).await;
        assert_eq!(details["wo_code"], wo_code[0].as_str());
        assert_eq!(
            count(
                &db,
                "SELECT COUNT(*) FROM sync_capture_journal WHERE entity_type = 'data_integrity_findings'",
                vec![],
            )
            .await,
            0,
            "raised on every PC, not sent"
        );

        // The detector run raises the same item, still one.
        crate::data_integrity::detectors::run_data_integrity_detectors(&db)
            .await
            .expect("detectors");
        assert_eq!(
            texts(
                &db,
                "SELECT entity_sync_id FROM data_integrity_findings WHERE finding_code = ?",
                vec![FINDING_CODE.into()],
            )
            .await,
            vec![finding_id]
        );

        // At most one active row per work order.
        let second = db
            .execute(Statement::from_sql_and_values(
                DbBackend::Sqlite,
                "INSERT INTO work_order_failure_details (work_order_id, entity_sync_id) VALUES (?, 'fd-mig-second')",
                [wo_single.into()],
            ))
            .await;
        assert!(second.is_err(), "a second active row is refused");
    }

    /// The reliability data-quality view (`v_ram_data_quality_issues`) reads the active coding row
    /// only: a duplicate without a failure mode does not list the closed corrective work order, an
    /// active row without one does.
    #[tokio::test]
    async fn data_quality_view_counts_only_the_active_row() {
        let db = setup().await;
        let (wo_id, _) = create_wo_in_progress(&db).await;
        let mode_id = crate::wo::gap06_regression_tests::tests::ensure_failure_mode_and_cause_ids(&db)
            .await
            .0;
        exec(
            &db,
            "UPDATE work_orders SET closed_at = '2026-12-01T00:00:00Z', is_failure = 1 WHERE id = ?",
            vec![wo_id.into()],
        )
        .await;
        // Active row coded, duplicate row without a failure mode.
        exec(
            &db,
            "INSERT INTO work_order_failure_details (work_order_id, failure_mode_id, entity_sync_id, is_duplicate) \
             VALUES (?, ?, 'fd-view-a', 1), (?, NULL, 'fd-view-b', 1)",
            vec![wo_id.into(), mode_id.into(), wo_id.into()],
        )
        .await;
        crate::wo::failure_coding_duplicates::mark_duplicates_of_wo(&db, wo_id)
            .await
            .expect("mark");
        let equipment: i64 = count(
            &db,
            "SELECT equipment_id FROM work_orders WHERE id = ?",
            vec![wo_id.into()],
        )
        .await;
        let missing = "SELECT COUNT(*) FROM v_ram_data_quality_issues \
                       WHERE issue_code = 'MISSING_FAILURE_MODE' AND equipment_id = ?";
        assert_eq!(
            count(&db, missing, vec![equipment.into()]).await,
            0,
            "the duplicate is not counted"
        );

        // The active row loses its mode, the duplicate holds one: listed.
        exec(
            &db,
            "UPDATE work_order_failure_details SET failure_mode_id = CASE entity_sync_id \
             WHEN 'fd-view-a' THEN NULL ELSE ? END WHERE work_order_id = ?",
            vec![mode_id.into(), wo_id.into()],
        )
        .await;
        assert_eq!(
            count(&db, missing, vec![equipment.into()]).await,
            1,
            "the active row is counted"
        );
    }
}
