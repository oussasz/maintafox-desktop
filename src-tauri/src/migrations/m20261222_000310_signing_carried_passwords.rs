//! Migration 310 — the password a user's own change replaced, kept while the sync server does not know
//! the signing key it goes with (`auth::signing_keys::carry_passwords`).
//!
//! The change of a password is sent under the key it replaces, and the server takes a key only with the
//! password it holds itself. A user who changed the temporary password of an account not sent yet, then
//! signed out, could never prove it again: the change and all their later work stayed on the PC.
//!
//! Device-local, on `user_signing_keys_local` (`sync::registry::LOCAL_ONLY_TABLES`, never
//! synchronised), on the row of the replaced key:
//! - `carried_password`: that key's password, sealed with AES-256-GCM under an Argon2id key of the
//!   user's new password, like the private keys beside it; `carried_salt`, `carried_nonce` and
//!   `carried_kdf_params` go with it. NULL as soon as the server has the key.
//! - a trigger erases them when the account gets another password (an administrator's reset, a change
//!   received by synchronisation), is disabled or is deleted, whatever wrote it. The user's own change
//!   writes them again after it, sealed under the new password, in the same transaction.
//!
//! Existing rows carry nothing: a password replaced before this version is not known any more
//! (docs/KNOWN_LIMITS.md, "password changed by its user").

use sea_orm::{ConnectionTrait, DatabaseBackend, Statement, TransactionTrait};
use sea_orm_migration::prelude::*;

pub struct Migration;

impl MigrationName for Migration {
    fn name(&self) -> &str {
        "m20261222_000310_signing_carried_passwords"
    }
}

const TABLE: &str = "user_signing_keys_local";

const CARRIED_COLUMNS: &[(&str, &str)] = &[
    ("carried_salt", "BLOB NULL"),
    ("carried_nonce", "BLOB NULL"),
    ("carried_password", "BLOB NULL"),
    ("carried_kdf_params", "TEXT NULL"),
];

#[async_trait::async_trait]
impl MigrationTrait for Migration {
    async fn up(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        // sea-orm-migration does not open a transaction for SQLite: one here.
        let txn = manager.get_connection().begin().await?;
        for (column, definition) in CARRIED_COLUMNS {
            let exists = txn
                .query_one(Statement::from_sql_and_values(
                    DatabaseBackend::Sqlite,
                    "SELECT 1 AS ok FROM pragma_table_info(?) WHERE name = ?",
                    [TABLE.into(), (*column).into()],
                ))
                .await?
                .is_some();
            if !exists {
                txn.execute_unprepared(&format!("ALTER TABLE {TABLE} ADD COLUMN {column} {definition}"))
                    .await?;
            }
        }
        txn.execute_unprepared(
            "CREATE TRIGGER IF NOT EXISTS trg_user_accounts_forget_carried_passwords
             AFTER UPDATE OF password_hash, is_active, deleted_at ON user_accounts
             WHEN NEW.password_hash IS NOT OLD.password_hash OR NEW.is_active = 0 OR NEW.deleted_at IS NOT NULL
             BEGIN
                UPDATE user_signing_keys_local
                SET carried_salt = NULL, carried_nonce = NULL, carried_password = NULL, carried_kdf_params = NULL
                WHERE user_id = NEW.id AND carried_password IS NOT NULL;
             END",
        )
        .await?;
        txn.commit().await
    }

    async fn down(&self, _manager: &SchemaManager) -> Result<(), DbErr> {
        // Kept: without them the changes they belong to could never be sent.
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use sea_orm::ConnectionTrait;
    use sea_orm_migration::MigratorTrait;

    use crate::migrations::Migrator;
    use crate::sync::test_support::{exec, scalar_i64};

    const NAME: &str = "m20261222_000310_signing_carried_passwords";

    /// A key made before this version is kept as it is and carries nothing.
    #[tokio::test]
    async fn existing_keys_are_kept_and_carry_nothing() {
        let db = crate::db::test_db::empty_memory_db().await;
        let pos = Migrator::migrations()
            .iter()
            .position(|m| m.name() == NAME)
            .expect("registered");
        Migrator::up(&db, Some(u32::try_from(pos).expect("position")))
            .await
            .expect("up to the step before");
        exec(
            &db,
            "INSERT INTO user_accounts (entity_sync_id, username, identity_mode, password_hash, is_active, is_admin,
                 force_password_change, failed_login_attempts, created_at, updated_at, row_version)
             VALUES ('user-m', 'login-m', 'local', 'hash', 1, 0, 0, 0, '2026-01-01T00:00:00Z',
                 '2026-01-01T00:00:00Z', 1)",
            vec![],
        )
        .await;
        exec(
            &db,
            "INSERT INTO user_signing_keys_local (user_id, user_sync_id, key_id, public_key, kdf_salt, wrap_nonce,
                 wrapped_private_key, kdf_params, password_hash_digest, created_at)
             SELECT id, 'user-m', 'key-m', x'01', x'02', x'03', x'04', 'params', 'digest', '2026-01-01T00:00:00Z'
             FROM user_accounts WHERE entity_sync_id = 'user-m'",
            vec![],
        )
        .await;

        Migrator::up(&db, None).await.expect("310");
        let kept = "SELECT COUNT(*) FROM user_signing_keys_local
                    WHERE key_id = 'key-m' AND wrapped_private_key = x'04' AND carried_salt IS NULL
                      AND carried_nonce IS NULL AND carried_password IS NULL AND carried_kdf_params IS NULL";
        assert_eq!(scalar_i64(&db, kept, vec![]).await, 1);
        // The trigger accepts any change of the account.
        db.execute_unprepared("UPDATE user_accounts SET password_hash = 'other' WHERE entity_sync_id = 'user-m'")
            .await
            .expect("another password");
        assert_eq!(scalar_i64(&db, kept, vec![]).await, 1);
    }
}
