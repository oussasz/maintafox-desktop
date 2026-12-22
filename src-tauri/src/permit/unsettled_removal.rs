//! A lock this PC still holds as fitted although its removal was received and not applied.
//!
//! The server sends the latest state of a row only: a PC that did not synchronise between a lock's
//! removal and its verification receives both in one row, and refuses or holds back both when either
//! breaks a rule. The lock then reads "fitted and verified" here while it may be off the machine. The
//! permit protects no work here until the received row is applied or a person has settled its card in
//! the sync centre: activation, start, resume (`permit::queries::activation_ready`) and the personal
//! padlocks (`permit::workers`) are refused, whatever the reason the row was refused for.

use sea_orm::{ConnectionTrait, DbBackend, Statement};

use crate::errors::{AppError, AppResult};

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
    format!("CASE WHEN json_valid({payload}) THEN json_extract({payload}, '$.{key}') END")
}

/// The first lock of the permit whose removal was received here and is waiting or refused, not
/// settled yet, while this PC records no removal of it: its isolation point, with its lock number
/// when it has one. A lock this PC does not hold at all counts by the permit its row names.
pub(crate) async fn unsettled_removal(db: &impl ConnectionTrait, permit_id: i64) -> AppResult<Option<String>> {
    let sql = format!(
        "SELECT COALESCE(pi.isolation_point, {point}, '?') AS point, COALESCE(pi.lock_number, {lock}) AS lock_number \
         FROM ( \
             SELECT entity_sync_id AS sid, payload_json AS payload FROM sync_inbox \
              WHERE entity_type = 'permit_isolations' AND apply_status IN ('pending', 'deferred') \
             UNION ALL \
             SELECT entity_sync_id AS sid, inbound_payload_json AS payload FROM sync_conflicts \
              WHERE entity_type = 'permit_isolations' AND status IN ('new', 'triaged', 'escalated') \
         ) r \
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
    let decode = |e: sea_orm::DbErr| AppError::SyncError(format!("Failed to read a received lock removal: {e}"));
    let point: String = row.try_get("", "point").map_err(decode)?;
    let lock: Option<String> = row.try_get("", "lock_number").map_err(decode)?;
    Ok(Some(match lock.filter(|l| !l.trim().is_empty()) {
        Some(lock) => format!("{point} ({lock})"),
        None => point,
    }))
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
