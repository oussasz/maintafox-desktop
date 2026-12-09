//! Migration 303 — internal messaging (Messagerie, v0.9.4).
//!
//! Conversations between the people of one plant, about its work. Every table is synchronised
//! (`sync::registry`) and keeps `entity_sync_id`, `row_version`, `created_at` and `updated_at`.
//!
//! - `msg_threads` (append-only): a conversation: subject, category (a code of the plant's
//!   `MSG.CATEGORY` list), the important flag and who started it.
//! - `msg_thread_participants` (append-only): who takes part: a person (`user_id`), a team
//!   (`team_id`: its members with an assignment in force, resolved when read) or a messaging group
//!   (`msg_group_id`, resolved when read), and who added them. Two PCs adding the same participant
//!   both keep their row; reading counts it once.
//! - `msg_messages` (append-only): a message: author, plain-text body, the message it answers. A
//!   message is never edited nor deleted (a written record of the plant's exchanges).
//! - `msg_message_links` (append-only): a record a message points to (`record_kind` names the
//!   entity type, `record_id` its row): work order, request, equipment, permit, PM plan.
//! - `msg_groups`, `msg_group_members` (operator review): the plant's own groups of people, teams
//!   and organisation units, kept by the holders of `msg.manage`. A member is removed by setting
//!   `removed_at`, never deleted, so the group's history stays readable.
//! - `msg_user_marks` (append-only, synchronised to its owner only): what one person did with a
//!   conversation (read up to a message, archived, starred, muted, and the reverse). The latest
//!   mark of each kind wins, so two PCs never conflict over it.
//!
//! The values of the `*_kind` columns are checked by the program, not by CHECK constraints, so a row
//! sent by a later version is never refused by this one.
//!
//! Also seeded: the `MSG.CATEGORY` list (COMPANY, four starter values) and the retention policy of
//! conversations (`retention_policies` `msg` / `conversation`: 3 years, purged automatically,
//! settable from 1 to 10 years by a holder of `msg.manage`).

use sea_orm::{ConnectionTrait, DbBackend, Statement, TransactionTrait};
use sea_orm_migration::prelude::*;

pub struct Migration;

impl MigrationName for Migration {
    fn name(&self) -> &str {
        "m20261209_000303_messaging"
    }
}

const TABLES: &[&str] = &[
    "CREATE TABLE IF NOT EXISTS msg_threads (
        id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
        entity_sync_id TEXT NOT NULL UNIQUE,
        subject TEXT NOT NULL,
        category_code TEXT NULL,
        is_important INTEGER NOT NULL DEFAULT 0,
        created_by_id INTEGER NOT NULL REFERENCES user_accounts(id),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        row_version INTEGER NOT NULL DEFAULT 1
    )",
    "CREATE TABLE IF NOT EXISTS msg_groups (
        id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
        entity_sync_id TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        is_active INTEGER NOT NULL DEFAULT 1,
        created_by_id INTEGER NOT NULL REFERENCES user_accounts(id),
        updated_by_id INTEGER NULL REFERENCES user_accounts(id),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        row_version INTEGER NOT NULL DEFAULT 1
    )",
    "CREATE TABLE IF NOT EXISTS msg_group_members (
        id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
        entity_sync_id TEXT NOT NULL UNIQUE,
        msg_group_id INTEGER NOT NULL REFERENCES msg_groups(id),
        member_kind TEXT NOT NULL,
        user_id INTEGER NULL REFERENCES user_accounts(id),
        team_id INTEGER NULL REFERENCES teams(id),
        org_node_id INTEGER NULL REFERENCES org_nodes(id),
        added_by_id INTEGER NOT NULL REFERENCES user_accounts(id),
        removed_at TEXT NULL,
        removed_by_id INTEGER NULL REFERENCES user_accounts(id),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        row_version INTEGER NOT NULL DEFAULT 1
    )",
    "CREATE TABLE IF NOT EXISTS msg_thread_participants (
        id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
        entity_sync_id TEXT NOT NULL UNIQUE,
        thread_id INTEGER NOT NULL REFERENCES msg_threads(id),
        participant_kind TEXT NOT NULL,
        user_id INTEGER NULL REFERENCES user_accounts(id),
        team_id INTEGER NULL REFERENCES teams(id),
        msg_group_id INTEGER NULL REFERENCES msg_groups(id),
        added_by_id INTEGER NOT NULL REFERENCES user_accounts(id),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        row_version INTEGER NOT NULL DEFAULT 1
    )",
    "CREATE TABLE IF NOT EXISTS msg_messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
        entity_sync_id TEXT NOT NULL UNIQUE,
        thread_id INTEGER NOT NULL REFERENCES msg_threads(id),
        author_id INTEGER NOT NULL REFERENCES user_accounts(id),
        body TEXT NOT NULL,
        reply_to_message_id INTEGER NULL REFERENCES msg_messages(id),
        sent_at TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        row_version INTEGER NOT NULL DEFAULT 1
    )",
    "CREATE TABLE IF NOT EXISTS msg_message_links (
        id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
        entity_sync_id TEXT NOT NULL UNIQUE,
        message_id INTEGER NOT NULL REFERENCES msg_messages(id),
        record_kind TEXT NOT NULL,
        record_id INTEGER NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        row_version INTEGER NOT NULL DEFAULT 1
    )",
    "CREATE TABLE IF NOT EXISTS msg_user_marks (
        id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
        entity_sync_id TEXT NOT NULL UNIQUE,
        user_id INTEGER NOT NULL REFERENCES user_accounts(id),
        thread_id INTEGER NOT NULL REFERENCES msg_threads(id),
        mark_kind TEXT NOT NULL,
        read_up_to_message_id INTEGER NULL REFERENCES msg_messages(id),
        marked_at TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        row_version INTEGER NOT NULL DEFAULT 1
    )",
];

const INDEXES: &[&str] = &[
    "CREATE INDEX IF NOT EXISTS idx_msg_participants_thread ON msg_thread_participants(thread_id)",
    "CREATE INDEX IF NOT EXISTS idx_msg_participants_user ON msg_thread_participants(user_id)",
    "CREATE INDEX IF NOT EXISTS idx_msg_participants_team ON msg_thread_participants(team_id)",
    "CREATE INDEX IF NOT EXISTS idx_msg_participants_group ON msg_thread_participants(msg_group_id)",
    "CREATE INDEX IF NOT EXISTS idx_msg_messages_thread ON msg_messages(thread_id, sent_at)",
    "CREATE INDEX IF NOT EXISTS idx_msg_links_message ON msg_message_links(message_id)",
    "CREATE INDEX IF NOT EXISTS idx_msg_group_members_group ON msg_group_members(msg_group_id)",
    "CREATE INDEX IF NOT EXISTS idx_msg_marks_user_thread ON msg_user_marks(user_id, thread_id, mark_kind)",
];

#[async_trait::async_trait]
impl MigrationTrait for Migration {
    async fn up(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        // sea-orm-migration does not open a transaction for SQLite: one here.
        let txn = manager.get_connection().begin().await?;
        for sql in TABLES.iter().chain(INDEXES) {
            txn.execute_unprepared(sql).await?;
        }
        crate::messaging::ensure_message_categories(&txn)
            .await
            .map_err(|e| DbErr::Custom(e.to_string()))?;
        let policy_sync_id = crate::sync::identity::seeded_entity_sync_id(
            "retention_policies",
            &format!(
                "{}:{}",
                crate::messaging::RETENTION_MODULE,
                crate::messaging::RETENTION_CLASS
            ),
        );
        txn.execute(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "INSERT OR IGNORE INTO retention_policies
                (entity_sync_id, module_code, archive_class, retention_years, purge_mode, allow_restore,
                 allow_purge, requires_legal_hold_check)
             VALUES (?, ?, ?, ?, 'scheduled', 0, 1, 0)",
            [
                policy_sync_id.into(),
                crate::messaging::RETENTION_MODULE.into(),
                crate::messaging::RETENTION_CLASS.into(),
                crate::messaging::DEFAULT_RETENTION_YEARS.into(),
            ],
        ))
        .await?;
        txn.commit().await
    }

    async fn down(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        let db = manager.get_connection();
        for table in [
            "msg_user_marks",
            "msg_message_links",
            "msg_messages",
            "msg_thread_participants",
            "msg_group_members",
            "msg_groups",
            "msg_threads",
        ] {
            db.execute_unprepared(&format!("DROP TABLE IF EXISTS {table}")).await?;
        }
        Ok(())
    }
}
