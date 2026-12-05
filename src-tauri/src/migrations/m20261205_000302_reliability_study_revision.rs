//! Migration 302 — revision and validation state of a reliability study (RAMS G1).
//!
//! - `reliability_studies.revision_no` (synced, ≥ 1): the revision of the study, 1 at creation;
//!   opening a new revision of a validated study adds 1.
//! - `reliability_studies.revision_state` (synced, `draft` | `validated`): a validated study is
//!   frozen (its settings, records, FMECA, RCM and system model are refused) until a person opens
//!   the next revision as a draft. Decisions stay possible on a validated study.
//! - `reliability_study_revisions` (synced, append-only): one row per validation, holding the
//!   report of the study as it was validated (`report_json`, the JSON of
//!   `reliability::study::report::StudyReport`, shape `report_schema_version`) and its SHA-256
//!   (`report_sha256`), who validated it and when, and the validation note. Every signed revision
//!   is kept: a later revision never replaces an earlier one, so the report signed for revision 1
//!   can still be printed after revision 3 is validated (IEC 60300-3-1 study records).
//!
//! Every existing study becomes draft revision 1: additive columns with defaults, no row is
//! rewritten, no revision row is made for it (nothing was validated). The values are checked by
//! the program, not by a CHECK constraint, so a row sent by a later version is never refused by
//! this one. No unique index on (study, revision): two PCs validating the same revision before
//! they synchronise both keep their row, and the list shows both instead of one being refused.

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
        db.execute_unprepared(
            "CREATE TABLE IF NOT EXISTS reliability_study_revisions (
                id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
                entity_sync_id TEXT NOT NULL UNIQUE,
                study_id INTEGER NOT NULL REFERENCES reliability_studies(id),
                revision_no INTEGER NOT NULL,
                report_schema_version INTEGER NOT NULL,
                report_json TEXT NOT NULL,
                report_sha256 TEXT NOT NULL,
                validated_by_id INTEGER NULL REFERENCES user_accounts(id),
                validated_at TEXT NOT NULL,
                validation_note TEXT NOT NULL DEFAULT '',
                row_version INTEGER NOT NULL DEFAULT 1,
                created_at TEXT NOT NULL
            )",
        )
        .await?;
        db.execute_unprepared(
            "CREATE INDEX IF NOT EXISTS idx_reliability_study_revisions_study
                ON reliability_study_revisions(study_id, revision_no)",
        )
        .await?;
        Ok(())
    }

    async fn down(&self, _manager: &SchemaManager) -> Result<(), DbErr> {
        // Additive columns and a new table.
        Ok(())
    }
}
