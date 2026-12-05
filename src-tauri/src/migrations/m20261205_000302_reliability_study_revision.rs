//! Migration 302 — revision and validation state of a reliability study (RAMS G1).
//!
//! - `reliability_studies.revision_no` (synced, ≥ 1): the revision of the study, 1 at creation;
//!   opening a new revision of a validated study adds 1.
//! - `reliability_studies.revision_state` (synced, `draft` | `validated`): a validated study is
//!   frozen (its settings, records, FMECA, RCM and system model are refused) until a person opens
//!   the next revision as a draft. Decisions stay possible on a validated study.
//!
//! Every existing study becomes draft revision 1: additive columns with defaults, no row is
//! rewritten. The values are checked by the program, not by a CHECK constraint, so a row sent by
//! a later version is never refused by this one.

use sea_orm::{ConnectionTrait, DatabaseBackend, Statement};
use sea_orm_migration::prelude::*;

pub struct Migration;

impl MigrationName for Migration {
    fn name(&self) -> &str {
        "m20261205_000302_reliability_study_revision"
    }
}

async fn has_column(db: &impl ConnectionTrait, column: &str) -> Result<bool, DbErr> {
    Ok(db
        .query_one(Statement::from_sql_and_values(
            DatabaseBackend::Sqlite,
            "SELECT 1 AS present FROM pragma_table_info('reliability_studies') WHERE name = ?",
            [column.into()],
        ))
        .await?
        .is_some())
}

#[async_trait::async_trait]
impl MigrationTrait for Migration {
    async fn up(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        let db = manager.get_connection();
        if !has_column(db, "revision_no").await? {
            db.execute_unprepared("ALTER TABLE reliability_studies ADD COLUMN revision_no INTEGER NOT NULL DEFAULT 1")
                .await?;
        }
        if !has_column(db, "revision_state").await? {
            db.execute_unprepared(
                "ALTER TABLE reliability_studies ADD COLUMN revision_state TEXT NOT NULL DEFAULT 'draft'",
            )
            .await?;
        }
        Ok(())
    }

    async fn down(&self, _manager: &SchemaManager) -> Result<(), DbErr> {
        // Additive columns.
        Ok(())
    }
}
