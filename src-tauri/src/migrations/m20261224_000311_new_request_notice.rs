//! Migration 311 — the notice of a new request (owner decision 2026-12-24).
//!
//! The category `di_new` (module `di`, seen with `di.view`) and its rule: every new request is told
//! once, in the bell and as a system message, to the holders of the request review right
//! (`di.review`) at its site, plant-wide ones included (`notifications::watchers`). Each person may
//! turn it off or mute it, and the plant may change its recipients.
//!
//! Existing categories, rules and preferences are not touched. The rows are the same on every PC and
//! are not sent (capture suppressed), nor is any later change of them
//! (`notifications::catalog::local_notice_categories_sql`).

use sea_orm::{ConnectionTrait, DatabaseBackend, Statement, TransactionTrait};
use sea_orm_migration::prelude::*;

use crate::notifications::catalog::DI_NEW_CATEGORY;
use crate::sync::identity::seeded_entity_sync_id;

pub struct Migration;

impl MigrationName for Migration {
    fn name(&self) -> &str {
        "m20261224_000311_new_request_notice"
    }
}

#[async_trait::async_trait]
impl MigrationTrait for Migration {
    async fn up(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        // sea-orm-migration does not open a transaction for SQLite: one here.
        let txn = manager.get_connection().begin().await?;
        let capture = txn
            .query_one(Statement::from_string(
                DatabaseBackend::Sqlite,
                "SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'sync_capture_suppression'"
                    .to_string(),
            ))
            .await?
            .is_some();
        if capture {
            crate::sync::capture::begin_suppression(&txn)
                .await
                .map_err(|e| DbErr::Custom(e.to_string()))?;
        }
        txn.execute(Statement::from_sql_and_values(
            DatabaseBackend::Sqlite,
            "INSERT OR IGNORE INTO notification_categories \
             (entity_sync_id, code, label, default_severity, default_requires_ack, is_user_configurable, \
              module_code, is_offered) VALUES (?, ?, 'New request', 'info', 0, 1, 'di', 1)",
            [
                seeded_entity_sync_id("notification_categories", DI_NEW_CATEGORY).into(),
                DI_NEW_CATEGORY.into(),
            ],
        ))
        .await?;
        txn.execute(Statement::from_sql_and_values(
            DatabaseBackend::Sqlite,
            "INSERT INTO notification_rules \
             (entity_sync_id, category_code, routing_mode, requires_ack, dedupe_window_minutes, \
              escalation_policy_id, is_active, lead_time_minutes, audiences_json) \
             SELECT ?, ?, 'manual', 0, 0, NULL, 1, NULL, ? \
             WHERE NOT EXISTS (SELECT 1 FROM notification_rules WHERE category_code = ?)",
            [
                seeded_entity_sync_id("notification_rules", DI_NEW_CATEGORY).into(),
                DI_NEW_CATEGORY.into(),
                format!(r#"["permission:{}"]"#, crate::rbac::permissions::DI_REVIEW).into(),
                DI_NEW_CATEGORY.into(),
            ],
        ))
        .await?;
        if capture {
            crate::sync::capture::end_suppression(&txn)
                .await
                .map_err(|e| DbErr::Custom(e.to_string()))?;
        }
        txn.commit().await
    }

    async fn down(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        let db = manager.get_connection();
        for (table, column) in [
            ("notification_preferences", "category_code"),
            ("notification_rules", "category_code"),
            ("notification_categories", "code"),
        ] {
            db.execute(Statement::from_sql_and_values(
                DatabaseBackend::Sqlite,
                format!("DELETE FROM {table} WHERE {column} = ?"),
                [DI_NEW_CATEGORY.into()],
            ))
            .await?;
        }
        Ok(())
    }
}
