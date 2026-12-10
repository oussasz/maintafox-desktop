//! Migration 305 — availability models of a reliability study (RAMS 0.9.4).
//!
//! `reliability_studies` links the Markov availability model (`markov_models`) and the redundancy
//! simulation, a stochastic Petri net (`mc_models`), saved with the study, as it links its block
//! diagram and fault tree (migration 180).
//!
//! Additive, nullable columns on a tenant-synchronised table; the foreign keys are mapped by the
//! sync row layout and listed as registry parents.

use sea_orm::{ConnectionTrait, DbBackend, Statement};
use sea_orm_migration::prelude::*;

pub struct Migration;

impl MigrationName for Migration {
    fn name(&self) -> &str {
        "m20261210_000305_reliability_study_availability_models"
    }
}

const COLUMNS: &[(&str, &str, &str)] = &[
    (
        "reliability_studies",
        "markov_model_id",
        "INTEGER NULL REFERENCES markov_models(id)",
    ),
    (
        "reliability_studies",
        "mc_model_id",
        "INTEGER NULL REFERENCES mc_models(id)",
    ),
];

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
        for (table, column, ddl) in COLUMNS {
            if !column_exists(db, table, column).await? {
                db.execute_unprepared(&format!("ALTER TABLE {table} ADD COLUMN {column} {ddl}"))
                    .await?;
            }
        }
        Ok(())
    }

    async fn down(&self, _manager: &SchemaManager) -> Result<(), DbErr> {
        // Additive, nullable columns only.
        Ok(())
    }
}
