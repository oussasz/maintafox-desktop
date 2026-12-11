//! Migration 306 — safety instrumented function of a reliability study (RAMS 0.9.5, SIL screen).
//!
//! `reliability_studies.sif_json` holds the SIF the study's SIL tab saved: its inputs, the result
//! computed when it was saved and the save time (`reliability::study::sif`). The calculation is
//! kept as saved, so a validated revision prints it unchanged (decision register, RAMS models:
//! saving).
//!
//! Additive, nullable column on a tenant-synchronised table. It holds no local id (subsystem names
//! and figures only), so it travels as stored with the study row.

use sea_orm::{ConnectionTrait, DbBackend, Statement};
use sea_orm_migration::prelude::*;

pub struct Migration;

impl MigrationName for Migration {
    fn name(&self) -> &str {
        "m20261211_000306_reliability_study_sif"
    }
}

async fn column_exists<C: ConnectionTrait>(db: &C, table: &str, column: &str) -> Result<bool, DbErr> {
    Ok(db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT 1 FROM pragma_table_info(?) WHERE name = ? LIMIT 1",
            [table.into(), column.into()],
        ))
        .await?
        .is_some())
}

#[async_trait::async_trait]
impl MigrationTrait for Migration {
    async fn up(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        let db = manager.get_connection();
        if !column_exists(db, "reliability_studies", "sif_json").await? {
            db.execute_unprepared("ALTER TABLE reliability_studies ADD COLUMN sif_json TEXT NULL")
                .await?;
        }
        Ok(())
    }

    async fn down(&self, _manager: &SchemaManager) -> Result<(), DbErr> {
        // Additive, nullable column only.
        Ok(())
    }
}
