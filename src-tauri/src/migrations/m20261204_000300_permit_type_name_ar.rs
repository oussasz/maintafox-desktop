//! Migration 300 — the Arabic name of a permit type, for the phone.
//!
//! - `permit_types.name_ar` (synced, NULL): the name an Arabic phone shows (`reference::label_ar`).
//!   Additive only: every existing type stays NULL, so the phone keeps showing the name it showed
//!   (the shipped types by their translated name, the others by `name`). Nothing is rewritten.

use sea_orm::{ConnectionTrait, DatabaseBackend, Statement};
use sea_orm_migration::prelude::*;

pub struct Migration;

impl MigrationName for Migration {
    fn name(&self) -> &str {
        "m20261204_000300_permit_type_name_ar"
    }
}

#[async_trait::async_trait]
impl MigrationTrait for Migration {
    async fn up(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        let db = manager.get_connection();
        let present = db
            .query_one(Statement::from_string(
                DatabaseBackend::Sqlite,
                "SELECT 1 AS present FROM pragma_table_info('permit_types') WHERE name = 'name_ar'".to_string(),
            ))
            .await?
            .is_some();
        if !present {
            db.execute_unprepared("ALTER TABLE permit_types ADD COLUMN name_ar TEXT NULL")
                .await?;
        }
        Ok(())
    }

    async fn down(&self, _manager: &SchemaManager) -> Result<(), DbErr> {
        Ok(())
    }
}
