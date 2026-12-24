//! After a reopening, a work order is verified again: only a verification made after the latest
//! reopening counts, its return to service included. The earlier ones stay as history. No setting
//! switches this off.
//!
//! - The reopening is dated by its recorded status change (`wo_state_transition_log`, action
//!   `reopen`), which travels with the work order: every PC judges with the same time, never with
//!   its own clock. The log being append-only, "after the latest" is "after every one".
//! - In the same second as the reopening, a verification does not count: the order of the two is
//!   not known, and asking again is the safe side. One made here after a reopening held here is
//!   dated one second later at least ([`verification_time`]), so it always counts.
//! - A work order is verified once completed: on a reopened one, a verification older than its
//!   latest completion is of the work before it (made elsewhere before the reopening was known
//!   there), and does not count either.
//! - The PC that acts holds the records its act follows, so their order is proven whatever its
//!   clock reads: a clock behind them (`permit::action_time`) never dates a reopening before the
//!   verification it makes void, nor a verification before the reopening it follows.
//!
//! [`verification_counts_sql!`](crate::verification_counts_sql) is the one rule: the close made here
//! and the one received (`closeout::close_preflight`), the state shown (`lifecycle`,
//! [`VERIFIED_AT_SQL`]) and the machine held by a breakdown order
//! (`assets::taxonomy_reference::BREAKDOWN_STOP_ORDERS_SQL`) all read it.

use sea_orm::{ConnectionTrait, DbBackend, Statement};

use crate::errors::{AppError, AppResult};
use crate::permit::action_time::ActionTime;

/// SQL predicate (0 or 1, never NULL; no bind): a verification dated `$verified_at` counts for the
/// work order of alias `$wo`. A time that cannot be read does not count.
#[macro_export]
macro_rules! verification_counts_sql {
    ($verified_at:literal, $wo:literal) => {
        concat!(
            "(NOT EXISTS (SELECT 1 FROM wo_state_transition_log ro \
               WHERE ro.wo_id = ",
            $wo,
            ".id AND ro.action = 'reopen' \
                 AND COALESCE(datetime(",
            $verified_at,
            ") > datetime(ro.acted_at), 0) = 0) \
              AND (COALESCE(",
            $wo,
            ".reopen_count, 0) = 0 \
                   OR COALESCE(datetime(",
            $verified_at,
            ") >= datetime(",
            $wo,
            ".mechanically_completed_at), 0) = 1))"
        )
    };
}

/// SQL expression (work order alias `wo`, no bind): when the work order was technically verified,
/// NULL when it is to be verified again. The stored stamp of a closed work order is read as it is:
/// what was closed before this rule is not judged again.
pub(crate) const VERIFIED_AT_SQL: &str = concat!(
    "(CASE WHEN wo.technically_verified_at IS NULL THEN NULL \
           WHEN wo.closed_at IS NOT NULL OR ",
    crate::verification_counts_sql!("wo.technically_verified_at", "wo"),
    " THEN wo.technically_verified_at END)"
);

/// Whether a verification dated `verified_at` is not after a reopening of the work order, held here or
/// received and not applied yet (in its group the verifications come before the status changes).
pub(crate) async fn made_void_by_a_reopening(
    conn: &impl ConnectionTrait,
    wo_id: i64,
    verified_at: &str,
) -> AppResult<bool> {
    Ok(conn
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT 1 AS void FROM ( \
                SELECT ro.acted_at AS at FROM wo_state_transition_log ro WHERE ro.wo_id = ?1 AND ro.action = 'reopen' \
                UNION ALL \
                SELECT json_extract(i.payload_json, '$.acted_at') FROM sync_inbox i \
                 WHERE i.entity_type = 'wo_state_transition_log' AND i.apply_status IN ('pending', 'deferred') \
                   AND json_extract(i.payload_json, '$.wo_sync_id') = \
                       (SELECT wo.entity_sync_id FROM work_orders wo WHERE wo.id = ?1) \
                   AND json_extract(i.payload_json, '$.action') = 'reopen') reopening \
              WHERE datetime(?2) <= datetime(reopening.at) LIMIT 1",
            [wo_id.into(), verified_at.into()],
        ))
        .await?
        .is_some())
}

/// The time of the latest of the records given by `sql` (one bind: the work order), if any.
async fn latest(conn: &impl ConnectionTrait, sql: &str, wo_id: i64) -> AppResult<Option<String>> {
    conn.query_one(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        format!("SELECT strftime('%Y-%m-%dT%H:%M:%SZ', MAX(r.at)) AS at FROM ({sql}) r"),
        [wo_id.into()],
    ))
    .await?
    .map(|r| r.try_get::<Option<String>>("", "at"))
    .transpose()
    .map(Option::flatten)
    .map_err(|e| AppError::Internal(anyhow::anyhow!("latest record of a work order: {e}")))
}

/// The time of a verification made now: after the latest reopening held here, and not before the
/// completion of the reopened work. Refused when this PC's clock is too far behind them.
pub(crate) async fn verification_time(conn: &impl ConnectionTrait, wo_id: i64) -> AppResult<String> {
    let record = latest(
        conn,
        "SELECT MAX(datetime(ro.acted_at, '+1 second'), \
                    COALESCE(datetime(w.mechanically_completed_at), datetime(ro.acted_at, '+1 second'))) AS at \
           FROM wo_state_transition_log ro JOIN work_orders w ON w.id = ro.wo_id \
          WHERE ro.wo_id = ? AND ro.action = 'reopen'",
        wo_id,
    )
    .await?;
    Ok(ActionTime::after_work_order_record(record.as_deref())?.at)
}

/// The time of a reopening made now: not before the verifications held here, which it makes void.
/// Refused when this PC's clock is too far behind them.
pub(crate) async fn reopening_time(conn: &impl ConnectionTrait, wo_id: i64) -> AppResult<String> {
    let record = latest(
        conn,
        "SELECT datetime(v.verified_at) AS at FROM work_order_verifications v WHERE v.work_order_id = ?",
        wo_id,
    )
    .await?;
    Ok(ActionTime::after_work_order_record(record.as_deref())?.at)
}

/// The time of a completion made now: not before the reopening it follows. Never refused for a
/// clock: too far behind, it is dated by the clock, and the verification that follows is refused.
pub(crate) async fn completion_time(conn: &impl ConnectionTrait, wo_id: i64) -> AppResult<String> {
    let record = latest(
        conn,
        "SELECT datetime(ro.acted_at) AS at FROM wo_state_transition_log ro \
          WHERE ro.wo_id = ? AND ro.action = 'reopen'",
        wo_id,
    )
    .await?;
    Ok(ActionTime::after_work_order_record(record.as_deref())
        .unwrap_or_else(|_| ActionTime::after(None))
        .at)
}
