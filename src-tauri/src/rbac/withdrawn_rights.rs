//! Delivered rights withdrawn from an editable role (owner decision of 2026-12-24, CMMS Advisor S6).
//!
//! Every device seeds the same delivered roles itself: a delivered right (a `role_permissions` row
//! without an author, `granted_by_id IS NULL`) is never sent, so its removal cannot be sent either,
//! and a device that joins later seeds it again. What says "this right was withdrawn from this role"
//! is therefore a lasting synchronised row of `rbac_settings`
//! ([`WITHDRAWN_KEY_PREFIX`] + role sync identity + `:` + permission, value [`WITHDRAWN`]).
//!
//! It only ever takes away, and only a delivered right of an editable role:
//! - a locked role (`is_system = 1`) is never touched;
//! - a right an administrator gave (its row names them) is never touched, so giving a withdrawn
//!   right back in the roles screen needs nothing else: that row travels as any other grant;
//! - it never gives a right.
//!
//! The rows are never changed nor deleted afterwards (two administrators withdrawing the same right
//! on two devices write the same row). An earlier version of the app stores them and ignores them.
//!
//! The sync server accepts a change of `rbac_settings` only signed by a holder of `adm.settings`
//! plant-wide, as far as it knows the rights itself ([`server_accepts`]): it never receives the
//! delivered rights, so the delivered "Administrator" role gives none there. From anyone else no such
//! row is written (the removal then stays on their device, as before; `docs/KNOWN_LIMITS.md`), and
//! the rows of a new plant, whose first administrator is created before anybody can sign, are written
//! at that administrator's sign-in. On arrival the author's `adm.roles` is not checked: the record
//! only takes delivered rights away.

use sea_orm::{ConnectionTrait, DatabaseConnection, DbBackend, Statement, TransactionTrait};

use crate::commands::admin_governance::{write_admin_event, AdminEventRecord, APPLY_RESULT_APPLIED};
use crate::errors::{AppError, AppResult};
use crate::rbac::permissions::{ADM_ROLES, ADM_SETTINGS, EQ_MANAGE, OT_CLOSE, OT_EMERGENCY_ASSIGN};

/// `rbac_settings` key prefix of a withdrawn delivered right.
pub(crate) const WITHDRAWN_KEY_PREFIX: &str = "role_right_withdrawn:";
const WITHDRAWN: &str = "1";

/// The delivered role a new plant gives its technicians.
const NEW_PLANT_ROLE: &str = "Operator";
/// The delivered rights that role does not hold on a new plant: technicians work on equipment and
/// orders, their manager changes the equipment register, closes the orders and assigns in an emergency.
pub(crate) const NEW_PLANT_WITHDRAWN: [&str; 3] = [EQ_MANAGE, OT_CLOSE, OT_EMERGENCY_ASSIGN];

/// `system_config` key (local to this PC): the new plant's withdrawn rights are not recorded for the
/// other devices yet (value: a JSON array of permission names).
pub(crate) const NEW_PLANT_PENDING_KEY: &str = "new_plant_withdrawn_role_rights";

fn text(e: serde_json::Error) -> AppError {
    AppError::Internal(anyhow::anyhow!("withdrawn role rights: {e}"))
}

/// A delivered right of an editable role recorded as withdrawn.
const WITHDRAWN_DELIVERED_SQL: &str = "granted_by_id IS NULL AND EXISTS (
        SELECT 1 FROM roles r
          JOIN permissions p ON p.id = role_permissions.permission_id
          JOIN rbac_settings s ON s.key = ? || r.entity_sync_id || ':' || p.name AND s.value = ?
         WHERE r.id = role_permissions.role_id AND r.is_system = 0)";

/// Takes the withdrawn rights away from the delivered roles of this device. The caller has turned
/// the capture of changes off (rows being received), or uses [`apply_at_start`].
pub(crate) async fn apply(conn: &impl ConnectionTrait) -> AppResult<u64> {
    Ok(conn
        .execute(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            format!("DELETE FROM role_permissions WHERE {WITHDRAWN_DELIVERED_SQL}"),
            [WITHDRAWN_KEY_PREFIX.into(), WITHDRAWN.into()],
        ))
        .await?
        .rows_affected())
}

/// [`apply`] after the delivered roles were seeded, on the seed's transaction: a PC updated after the
/// rows reached it, or whose record of the rights already given could not be read.
pub(crate) async fn apply_at_start(conn: &impl ConnectionTrait) -> AppResult<()> {
    let any = conn
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            format!("SELECT 1 AS found FROM role_permissions WHERE {WITHDRAWN_DELIVERED_SQL} LIMIT 1"),
            [WITHDRAWN_KEY_PREFIX.into(), WITHDRAWN.into()],
        ))
        .await?;
    if any.is_none() {
        return Ok(());
    }
    // This device's own upkeep, never a change for the others. The capture comes back even when the
    // removal fails: the seed's transaction is committed either way.
    crate::sync::capture::begin_suppression(conn).await?;
    let removed = apply(conn).await;
    crate::sync::capture::end_suppression(conn).await?;
    tracing::info!(removed = removed?, "rbac::withdrawn_rights applied at start");
    Ok(())
}

/// Whether the sync server accepts from `user_id` what the plant-wide `permission` allows: an active
/// account that is the plant's first administrator (`is_admin`), or that holds the permission
/// through a grant and a role the server received. A delivered grant (no author) or role is never
/// sent, so it does not count there, not even with a grant added here (`holdsTenantRight` and
/// `roleRights` in the server's `authority.ts`). Only the role is known to be there: when the server
/// refused the grant or the assignment itself, it refuses the record too (shown in the sync centre).
async fn server_accepts(conn: &impl ConnectionTrait, user_id: i64, permission: &str) -> AppResult<bool> {
    use crate::rbac::resolver::{assignment_clock, permanent_binds, PERMANENT_ASSIGNMENT_IN_FORCE_SQL};
    let mut values: Vec<sea_orm::Value> = permanent_binds(&assignment_clock()).into();
    values.push(permission.into());
    values.push(user_id.into());
    Ok(conn
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            format!(
                "SELECT 1 AS ok FROM user_accounts ua
                  WHERE ua.is_active = 1 AND ua.deleted_at IS NULL AND (ua.is_admin = 1 OR EXISTS (
                        SELECT 1 FROM user_scope_assignments usa
                          JOIN role_permissions rp ON rp.role_id = usa.role_id AND rp.granted_by_id IS NOT NULL
                          JOIN permissions p ON p.id = rp.permission_id
                          JOIN roles r ON r.id = usa.role_id AND r.deleted_at IS NULL
                          JOIN sync_entity_state s ON s.entity_type = 'roles' AND s.entity_sync_id = r.entity_sync_id
                         WHERE usa.user_id = ua.id AND usa.scope_type = 'tenant'
                           AND {PERMANENT_ASSIGNMENT_IN_FORCE_SQL} AND p.name = ?))
                    AND ua.id = ?"
            ),
            values,
        ))
        .await?
        .is_some())
}

/// Records for every device that the delivered `permissions` are withdrawn from the role.
async fn record(conn: &impl ConnectionTrait, role_id: i64, permissions: &[String]) -> AppResult<()> {
    for permission in permissions {
        conn.execute(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "INSERT INTO rbac_settings (key, value)
             SELECT ? || entity_sync_id || ':' || ?, ? FROM roles
              WHERE id = ? AND is_system = 0 AND COALESCE(entity_sync_id, '') <> ''
             ON CONFLICT(key) DO UPDATE SET value = excluded.value WHERE value <> excluded.value",
            [
                WITHDRAWN_KEY_PREFIX.into(),
                permission.clone().into(),
                WITHDRAWN.into(),
                role_id.into(),
            ],
        ))
        .await?;
    }
    Ok(())
}

/// An administrator removes `removed` from the role in the roles screen: called before the rows are
/// deleted, in the same transaction. Records those that a device seeds itself (a row without an
/// author here, or a right the seeder gave this role, given back since by an administrator), when the
/// sync server will accept it from them.
pub(crate) async fn record_removed_by(
    conn: &impl ConnectionTrait,
    user_id: i64,
    role_id: i64,
    removed: &[String],
) -> AppResult<()> {
    let mut delivered = Vec::new();
    for permission in removed {
        let row = conn
            .query_one(Statement::from_sql_and_values(
                DbBackend::Sqlite,
                "SELECT 1 AS found FROM role_permissions rp
                   JOIN permissions p ON p.id = rp.permission_id
                   JOIN roles r ON r.id = rp.role_id
                  WHERE r.id = ? AND r.is_system = 0 AND p.name = ?
                    AND (rp.granted_by_id IS NULL OR EXISTS (
                         SELECT 1 FROM system_config c,
                                json_each(CASE WHEN json_valid(c.value) THEN c.value ELSE '[]' END) given
                          WHERE c.key = ? || r.entity_sync_id AND given.value = p.name))",
                [
                    role_id.into(),
                    permission.clone().into(),
                    crate::db::seeder::SEEDED_ROLE_PERMISSIONS_KEY_PREFIX.into(),
                ],
            ))
            .await?;
        if row.is_some() {
            delivered.push(permission.clone());
        }
    }
    if delivered.is_empty() {
        return Ok(());
    }
    if !server_accepts(conn, user_id, ADM_SETTINGS).await? {
        tracing::warn!(
            user_id,
            role_id,
            "rbac::withdrawn_rights the sync server would refuse the record from this editor: the removal stays on this device"
        );
        return Ok(());
    }
    record(conn, role_id, &delivered).await
}

/// The first administrator of a new plant is being created on this PC (same transaction): the role
/// of its technicians loses [`NEW_PLANT_WITHDRAWN`] here now, and the other devices learn it once
/// that administrator signs in ([`record_new_plant`]). A plant already installed never comes here.
pub(crate) async fn withdraw_on_new_plant(conn: &impl ConnectionTrait) -> AppResult<()> {
    // Never sent by this PC: nothing to withdraw elsewhere yet, so nothing is captured.
    crate::sync::capture::begin_suppression(conn).await?;
    let mut withdrawn: Vec<&str> = Vec::new();
    for permission in NEW_PLANT_WITHDRAWN {
        let removed = conn
            .execute(Statement::from_sql_and_values(
                DbBackend::Sqlite,
                "DELETE FROM role_permissions WHERE granted_by_id IS NULL
                    AND role_id = (SELECT id FROM roles WHERE name = ? AND is_system = 0 AND deleted_at IS NULL)
                    AND permission_id = (SELECT id FROM permissions WHERE name = ?)",
                [NEW_PLANT_ROLE.into(), permission.into()],
            ))
            .await?
            .rows_affected();
        if removed > 0 {
            withdrawn.push(permission);
        }
    }
    crate::sync::capture::end_suppression(conn).await?;
    if withdrawn.is_empty() {
        return Ok(());
    }
    conn.execute(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        "INSERT INTO system_config (key, value, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
        [
            NEW_PLANT_PENDING_KEY.into(),
            serde_json::to_string(&withdrawn).map_err(text)?.into(),
            chrono::Utc::now().to_rfc3339().into(),
        ],
    ))
    .await?;
    Ok(())
}

/// At a sign-in, once the changes made here are captured as that person's: records what
/// [`withdraw_on_new_plant`] took away, as their signed change, with one line in the history of
/// administration changes. Done once; nothing to do on every other PC and at every other sign-in.
pub(crate) async fn record_new_plant(db: &DatabaseConnection, user_id: i64) -> AppResult<()> {
    let Some(raw) = db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT value FROM system_config WHERE key = ?",
            [NEW_PLANT_PENDING_KEY.into()],
        ))
        .await?
        .map(|r| r.try_get::<String>("", "value"))
        .transpose()?
    else {
        return Ok(());
    };
    // Both rights: the sync server judges the rows on the first, a role is changed with the second.
    // From anyone else they wait here for the first administrator's next sign-in.
    if !server_accepts(db, user_id, ADM_SETTINGS).await? || !server_accepts(db, user_id, ADM_ROLES).await? {
        return Ok(());
    }
    let withdrawn: Vec<String> = serde_json::from_str(&raw).map_err(text)?;

    let tx = db.begin().await?;
    if let Some(role) = tx
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT id FROM roles WHERE name = ? AND is_system = 0 AND deleted_at IS NULL",
            [NEW_PLANT_ROLE.into()],
        ))
        .await?
    {
        let role_id: i64 = role.try_get("", "id")?;
        record(&tx, role_id, &withdrawn).await?;
        write_admin_event(
            &tx,
            user_id,
            &AdminEventRecord {
                action: "role_updated",
                target_role_id: Some(role_id),
                summary: Some(format!(
                    "Role '{NEW_PLANT_ROLE}' updated (+0 / -{} permissions)",
                    withdrawn.len()
                )),
                diff: Some(serde_json::json!({ "permissions_removed": withdrawn })),
                ..Default::default()
            },
            APPLY_RESULT_APPLIED,
        )
        .await?;
    }
    tx.execute(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        "DELETE FROM system_config WHERE key = ?",
        [NEW_PLANT_PENDING_KEY.into()],
    ))
    .await?;
    tx.commit().await?;
    Ok(())
}
