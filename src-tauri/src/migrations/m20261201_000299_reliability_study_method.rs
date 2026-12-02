//! Migration 299 — the RAMS sub-module (method) a reliability study was created in.
//!
//! - `reliability_studies.method` (synced, NULL | `weibull` | `fmeca` | `rcm` | `system` |
//!   `ishikawa`): each RAMS sub-module lists the studies of its method. Every existing study stays
//!   NULL (made before the sub-modules) and is listed in every sub-module.

use sea_orm::{ConnectionTrait, DatabaseBackend, Statement};
use sea_orm_migration::prelude::*;

pub struct Migration;

impl MigrationName for Migration {
    fn name(&self) -> &str {
        "m20261201_000299_reliability_study_method"
    }
}

#[async_trait::async_trait]
impl MigrationTrait for Migration {
    async fn up(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        let db = manager.get_connection();
        let present = db
            .query_one(Statement::from_string(
                DatabaseBackend::Sqlite,
                "SELECT 1 AS present FROM pragma_table_info('reliability_studies') WHERE name = 'method'".to_string(),
            ))
            .await?
            .is_some();
        if !present {
            db.execute_unprepared("ALTER TABLE reliability_studies ADD COLUMN method TEXT NULL")
                .await?;
        }
        Ok(())
    }

    async fn down(&self, _manager: &SchemaManager) -> Result<(), DbErr> {
        Ok(())
    }
}
