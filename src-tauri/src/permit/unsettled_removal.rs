//! A lock this PC still holds as fitted although its removal was received and not applied.
//!
//! The server sends the latest state of a row only: a PC that did not synchronise between a lock's
//! removal and its verification receives both in one row, and refuses or holds back both when either
//! breaks a rule. The lock then reads "fitted and verified" here while it may be off the machine. The
//! permit protects no work here until the received row is applied or a person has settled its card in
//! the sync centre: activation, start, resume (`permit::queries::activation_ready`) and the personal
//! padlocks (`permit::workers`) are refused, whatever the reason the row was refused for.
//!
//! Such a card ([`LockRemovalCard`]) is not dismissed while it matters, nor is this PC's version kept
//! without the lock checked on site (CMMS Advisor decision of 2026-12-22;
//! `sync::queries::resolve_sync_conflict`). It ends when this PC shows the lock off (the removal recorded
//! here, or a received version showing it applied), when the lock is found fitted on site, or with the
//! permit. A newer received version showing the lock fitted does not end it: it does not say whether
//! anybody checked on site, so the check is confirmed here too, and nothing is sent. One check answers
//! every report of the lock shown to the person (CMMS Advisor decision of 2026-12-23).

use sea_orm::{ConnectionTrait, DbBackend, Statement};
use serde::{Deserialize, Serialize};

use crate::errors::{AppError, AppResult};
use crate::sync::domain::SyncConflictRecord;

/// Stable code of the refusal.
pub const CODE_LOCK_REMOVAL_UNSETTLED: &str = "PERMIT_LOCK_REMOVAL_UNSETTLED";

/// Whether a received payload records a removal or its verification. One that cannot be read may, so
/// it counts; a card without a received version (a change of this PC not sent) does not.
fn records_removal(payload: &str) -> String {
    format!(
        "CASE WHEN {payload} IS NULL THEN 0 WHEN json_valid({payload}) THEN \
         (json_extract({payload}, '$.removed_at') IS NOT NULL OR json_extract({payload}, '$.removal_verified_at') IS NOT NULL) \
         ELSE 1 END"
    )
}

fn text_of(payload: &str, key: &str) -> String {
    format!("CASE WHEN json_valid({payload}) THEN CAST(json_extract({payload}, '$.{key}') AS TEXT) END")
}

/// The received versions of locks not applied here and not settled: waiting in the inbox, or on an
/// open card.
const RECEIVED_SQL: &str = "( \
    SELECT entity_sync_id AS sid, payload_json AS payload, row_version AS version FROM sync_inbox \
     WHERE entity_type = 'permit_isolations' AND apply_status IN ('pending', 'deferred') \
    UNION ALL \
    SELECT entity_sync_id AS sid, inbound_payload_json AS payload, inbound_row_version AS version FROM sync_conflicts \
     WHERE entity_type = 'permit_isolations' AND status IN ('new', 'triaged', 'escalated') \
    )";

/// Statuses a permit never comes back from (`permit::sync_check` refuses a received return). An open
/// permit past its expiry is not one: a received version may still extend it.
const ENDED_PERMITS_SQL: &str = "('closed', 'handed_back', 'cancelled', 'expired')";

fn decode(e: impl std::fmt::Display) -> AppError {
    AppError::SyncError(format!("Failed to read a received lock removal: {e}"))
}

/// A lock as people name it: its isolation point, with its lock number when it has one.
fn lock_name(row: &sea_orm::QueryResult) -> AppResult<String> {
    let point: String = row.try_get("", "point").map_err(decode)?;
    let lock: Option<String> = row.try_get("", "lock_number").map_err(decode)?;
    Ok(match lock.filter(|l| !l.trim().is_empty()) {
        Some(lock) => format!("{point} ({lock})"),
        None => point,
    })
}

/// The first lock of the permit whose removal was received here and is waiting or refused, not
/// settled yet, while this PC records no removal of it: its isolation point, with its lock number
/// when it has one. A lock this PC does not hold at all counts by the permit its row names.
pub(crate) async fn unsettled_removal(db: &impl ConnectionTrait, permit_id: i64) -> AppResult<Option<String>> {
    let sql = format!(
        "SELECT COALESCE(pi.isolation_point, {point}, '?') AS point, COALESCE(pi.lock_number, {lock}) AS lock_number \
         FROM {RECEIVED_SQL} r \
         LEFT JOIN permit_isolations pi ON pi.entity_sync_id = r.sid \
         WHERE {removal} \
           AND pi.removed_at IS NULL AND pi.removal_verified_at IS NULL \
           AND (pi.permit_id = ? OR (pi.id IS NULL AND {permit} = (SELECT entity_sync_id FROM work_permits WHERE id = ?))) \
         ORDER BY point, r.sid LIMIT 1",
        point = text_of("r.payload", "isolation_point"),
        lock = text_of("r.payload", "lock_number"),
        permit = text_of("r.payload", "permit_sync_id"),
        removal = records_removal("r.payload"),
    );
    let Some(row) = db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            sql,
            [permit_id.into(), permit_id.into()],
        ))
        .await?
    else {
        return Ok(None);
    };
    Ok(Some(lock_name(&row)?))
}

/// SQL condition (columns of `permit_isolations pi`) of a lock this PC records as on although a received
/// removal of it is not settled ([`unsettled_removal`]): it is shown and counted apart, never as
/// simply fitted.
pub(crate) fn unsettled_lock_sql() -> String {
    format!(
        "(pi.removed_at IS NULL AND pi.removal_verified_at IS NULL \
          AND EXISTS (SELECT 1 FROM {RECEIVED_SQL} r WHERE r.sid = pi.entity_sync_id AND {removal}))",
        removal = records_removal("r.payload"),
    )
}

/// Refuses while a received removal of one of the permit's locks is not settled here.
pub(crate) async fn ensure_removals_settled(
    db: &impl ConnectionTrait,
    permit_id: i64,
    permit_code: &str,
) -> AppResult<()> {
    let Some(lock) = unsettled_removal(db, permit_id).await? else {
        return Ok(());
    };
    Err(crate::errors::org_validation_failed(
        CODE_LOCK_REMOVAL_UNSETTLED,
        format!(
            "Permit {permit_code}: another device recorded that lock {lock} was taken off, and that record is not \
             applied here. Check the lock on site, then settle the open item in the sync centre."
        ),
        std::collections::HashMap::from([
            ("permit".to_string(), permit_code.to_string()),
            ("lock".to_string(), lock),
        ]),
    ))
}

/// A work order running here under a permit one of whose locks may be off ([`unsettled_removal`]).
pub(crate) struct RemovalUnderWork {
    pub wo_id: i64,
    pub wo_sync_id: String,
    pub wo_code: String,
    pub permit_id: i64,
    pub permit_code: String,
    pub lock_sync_id: String,
    pub lock: String,
    /// Which removal of that lock: its time as received (of its verification without one), or the
    /// received version when it cannot be read.
    pub removal: String,
}

/// Every unsettled removal of a lock of a live permit whose work runs here, read from the stored state.
pub(crate) async fn removals_under_running_work(db: &impl ConnectionTrait) -> AppResult<Vec<RemovalUnderWork>> {
    let sql = format!(
        "SELECT w.id AS wo_id, COALESCE(w.entity_sync_id, CAST(w.id AS TEXT)) AS wo_sync_id, w.code AS wo_code, \
                p.id AS permit_id, p.code AS permit_code, r.sid AS lock_sync_id, \
                COALESCE(pi.isolation_point, {point}, '?') AS point, COALESCE(pi.lock_number, {lock}) AS lock_number, \
                COALESCE({removed_at}, {verified_at}, 'v' || r.version, '?') AS removal \
         FROM {RECEIVED_SQL} r \
         LEFT JOIN permit_isolations pi ON pi.entity_sync_id = r.sid \
         JOIN work_permits p ON p.id = pi.permit_id OR (pi.id IS NULL AND p.entity_sync_id = {permit}) \
         JOIN work_orders w ON w.id = p.linked_work_order_id \
         JOIN work_order_statuses s ON s.id = w.status_id \
         WHERE {removal} \
           AND pi.removed_at IS NULL AND pi.removal_verified_at IS NULL \
           AND p.status NOT IN {ENDED_PERMITS_SQL} AND s.code = 'in_progress' \
         ORDER BY w.id, p.id, r.sid",
        point = text_of("r.payload", "isolation_point"),
        lock = text_of("r.payload", "lock_number"),
        removed_at = text_of("r.payload", "removed_at"),
        verified_at = text_of("r.payload", "removal_verified_at"),
        permit = text_of("r.payload", "permit_sync_id"),
        removal = records_removal("r.payload"),
    );
    db.query_all(Statement::from_string(DbBackend::Sqlite, sql))
        .await?
        .iter()
        .map(|row| {
            Ok(RemovalUnderWork {
                wo_id: row.try_get("", "wo_id").map_err(decode)?,
                wo_sync_id: row.try_get("", "wo_sync_id").map_err(decode)?,
                wo_code: row.try_get("", "wo_code").map_err(decode)?,
                permit_id: row.try_get("", "permit_id").map_err(decode)?,
                permit_code: row.try_get("", "permit_code").map_err(decode)?,
                lock_sync_id: row.try_get("", "lock_sync_id").map_err(decode)?,
                lock: lock_name(row)?,
                removal: row.try_get("", "removal").map_err(decode)?,
            })
        })
        .collect()
}

/// What the sync centre and its rules know of a card whose received version records that a lock was
/// taken off (or cannot be read, and so may).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LockRemovalCard {
    /// The isolation point, with its lock number when it has one.
    pub lock: String,
    /// The permit's number, when this PC holds the permit.
    pub permit: Option<String>,
    /// This PC records the lock as taken off too: nothing left to settle on site.
    pub off_here: bool,
    /// This PC does not hold the lock at all: it has no version of it to keep.
    pub unknown_here: bool,
    /// The permit is closed, handed back, cancelled or expired here: it protects no work any more.
    pub permit_ended_here: bool,
    /// A newer version of the lock is already applied here: this one is not taken, and the lock found
    /// fitted is recorded here without sending anything.
    pub outdated: bool,
    /// The other open cards of the same lock that report it taken off: one check on site settles those
    /// the person was shown.
    pub other_reports: Vec<i64>,
}

/// The lock removal a conflict carries, `None` for any other conflict (a lock's ordinary change, or a
/// change of this PC not sent, included).
pub(crate) async fn removal_card(
    db: &impl ConnectionTrait,
    conflict: &SyncConflictRecord,
) -> AppResult<Option<LockRemovalCard>> {
    let (true, Some(received)) = (
        conflict.entity_type == "permit_isolations",
        conflict.inbound_payload_json.as_deref(),
    ) else {
        return Ok(None);
    };
    let sql = format!(
        "SELECT COALESCE(pi.isolation_point, {point}, '?') AS point, COALESCE(pi.lock_number, {lock}) AS lock_number, \
                wp.code AS permit_code, \
                (pi.removed_at IS NOT NULL OR pi.removal_verified_at IS NOT NULL) AS off_here, \
                (pi.id IS NULL) AS unknown_here, \
                COALESCE(wp.status IN {ENDED_PERMITS_SQL}, 0) AS permit_ended_here, \
                COALESCE((SELECT es.synced_row_version > r.version FROM sync_entity_state es \
                           WHERE es.entity_type = 'permit_isolations' AND es.entity_sync_id = r.sid), 0) AS outdated \
         FROM (SELECT ? AS sid, ? AS payload, ? AS version) r \
         LEFT JOIN permit_isolations pi ON pi.entity_sync_id = r.sid \
         LEFT JOIN work_permits wp ON wp.id = pi.permit_id OR (pi.id IS NULL AND wp.entity_sync_id = {permit}) \
         WHERE {removal}",
        point = text_of("r.payload", "isolation_point"),
        lock = text_of("r.payload", "lock_number"),
        permit = text_of("r.payload", "permit_sync_id"),
        removal = records_removal("r.payload"),
    );
    let Some(row) = db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            sql,
            [
                conflict.entity_sync_id.clone().into(),
                received.into(),
                conflict.inbound_row_version.into(),
            ],
        ))
        .await?
    else {
        return Ok(None);
    };
    let flag = |column: &str| row.try_get::<i64>("", column).map(|v| v != 0).map_err(decode);
    Ok(Some(LockRemovalCard {
        lock: lock_name(&row)?,
        permit: row.try_get("", "permit_code").map_err(decode)?,
        off_here: flag("off_here")?,
        unknown_here: flag("unknown_here")?,
        permit_ended_here: flag("permit_ended_here")?,
        outdated: flag("outdated")?,
        other_reports: other_open_reports(db, conflict).await?,
    }))
}

/// The other open cards of the lock of `conflict` whose received version records a removal.
async fn other_open_reports(db: &impl ConnectionTrait, conflict: &SyncConflictRecord) -> AppResult<Vec<i64>> {
    let sql = format!(
        "SELECT c.id AS id FROM sync_conflicts c \
         WHERE c.entity_type = 'permit_isolations' AND c.entity_sync_id = ? AND c.id <> ? \
           AND c.status IN ('new', 'triaged', 'escalated') AND {removal} \
         ORDER BY c.id",
        removal = records_removal("c.inbound_payload_json"),
    );
    db.query_all(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        sql,
        [conflict.entity_sync_id.clone().into(), conflict.id.into()],
    ))
    .await?
    .iter()
    .map(|row| row.try_get("", "id").map_err(decode))
    .collect()
}
