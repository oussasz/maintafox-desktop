//! The "Technicien" role model holds the two rights the phone asks for in a technician's everyday
//! work (CMMS Advisor 2026-12-24): reading the lists of Données de référence (`ref.view`) and the
//! synchronisation status (`sync.view`).
//!
//! The model row stored earlier gets the rights it misses, nothing else changes: no role, no grant
//! is touched (a role made earlier from the model keeps its rights, which the administrator adapts
//! in the role editor).
//!
//! Made by this migration on every PC with the same result: nothing is sent to the sync.

use sea_orm::{ConnectionTrait, DatabaseBackend, Statement, TransactionTrait};
use sea_orm_migration::prelude::*;

use crate::rbac::permissions::{REF_VIEW, SYNC_VIEW};

pub struct Migration;

impl MigrationName for Migration {
    fn name(&self) -> &str {
        "m20261224_000312_technician_model_phone_rights"
    }
}

pub(crate) const MODEL: &str = "Technician Template";
pub(crate) const ADDED: [&str; 2] = [REF_VIEW, SYNC_VIEW];

#[async_trait::async_trait]
impl MigrationTrait for Migration {
    async fn up(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        // sea-orm-migration does not open a transaction for SQLite: one here.
        let txn = manager.get_connection().begin().await?;
        let Some(row) = txn
            .query_one(Statement::from_sql_and_values(
                DatabaseBackend::Sqlite,
                "SELECT module_set_json AS rights FROM role_templates WHERE name = ? AND is_system = 1",
                [MODEL.into()],
            ))
            .await?
        else {
            return txn.commit().await;
        };
        let stored: String = row.try_get("", "rights")?;
        let mut rights: Vec<String> =
            serde_json::from_str(&stored).map_err(|e| DbErr::Custom(format!("role model {MODEL}: {e}")))?;
        let missing: Vec<String> = ADDED
            .iter()
            .filter(|added| !rights.iter().any(|held| held == *added))
            .map(|added| (*added).to_string())
            .collect();
        if missing.is_empty() {
            return txn.commit().await;
        }
        rights.extend(missing);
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
            "UPDATE role_templates \
             SET module_set_json = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%SZ','now') \
             WHERE name = ? AND is_system = 1",
            [
                serde_json::to_string(&rights)
                    .map_err(|e| DbErr::Custom(e.to_string()))?
                    .into(),
                MODEL.into(),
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

    async fn down(&self, _manager: &SchemaManager) -> Result<(), DbErr> {
        // The rights stay: the earlier list is not kept (a model only, never a role).
        Ok(())
    }
}
