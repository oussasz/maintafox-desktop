//! A start made offline that the server did not accept (CMMS Advisor decision of 2026-12-23).
//!
//! A technician starts an order on a phone without network while the order is changed or reassigned on
//! a PC. The server refuses the phone's version of the order, but the status-history row of the start
//! and the labour line travel on their own and are accepted. Without this module the phone keeps the
//! order "in progress" with a running timer, and nobody is told.
//!
//! - **On the phone** ([`phone_sweep`]: after every materialize pass and once at start-up). An order
//!   whose start was refused is replaced by the server's version, and the person is told
//!   ([`START_REFUSED`]). The replaced version stays on that notice: the report, the root cause and
//!   "no parts used" exist nowhere else. The labour line and the history are not touched, and no end is
//!   invented. A pause or a finish refused after an accepted start is only told ([`PAUSE_REFUSED`],
//!   [`FINISH_REFUSED`]): the phone's version stays, with its conflict.
//! - **On a PC** ([`review_sweep`]: after every complete pull). A received start that the order does not
//!   hold is raised for review, once per order and person
//!   (`wo::execution_actor_sync::codes::START_NOT_ACCEPTED`): to call that person, who is not the one
//!   who settles it. It closes by itself only when that same start is accepted after all.
//!
//! **Why a received start can be judged on a PC.** A device sends the order before the history row of
//! its change (`sync::capture`, one change per record in the order of the first change). Once the
//! history row is here and the pull is complete, the server has judged the order: the start is either
//! in it, or refused. An order still waiting in the inbox, or in conflict here, is not judged.
//!
//! A notice is a closed conflict record (nothing to settle: `sync::queries`, conflict policy), read by
//! its author only ([`notices_of`], [`mark_read`]). What it says of the order is read from the order as
//! it is now ([`Situation`]).

use sea_orm::{ConnectionTrait, DatabaseConnection, DbBackend, QueryResult, Statement, TransactionTrait};
use serde::Serialize;

use crate::auth::scope::AccessMap;
use crate::errors::{AppError, AppResult};
use crate::permit::sync_check::{field, flag, local_wire, Payload};
use crate::rbac::permissions::OT_EDIT;
use crate::sync::domain::SyncConflictRecord;
use crate::sync::queries::{record_sync_conflict, to_sync_conflict, NewSyncConflict, CONFLICT_COLUMNS};
use crate::wo::execution_actor_sync::{self, codes::START_NOT_ACCEPTED, HISTORY_AHEAD, HISTORY_REFUSED};

/// The person's start was not accepted: the server's version replaced theirs.
pub(crate) const START_REFUSED: &str = "WO_OWN_START_REFUSED";
/// Their start was accepted, their pause was not: their version of the order is kept.
pub(crate) const PAUSE_REFUSED: &str = "WO_OWN_PAUSE_REFUSED";
/// Their start was accepted, their finish was not: their version of the order is kept.
pub(crate) const FINISH_REFUSED: &str = "WO_OWN_FINISH_REFUSED";

/// The notices of this module: records of what was refused, never a conflict to settle.
pub(crate) fn is_notice(conflict_type: &str) -> bool {
    [START_REFUSED, PAUSE_REFUSED, FINISH_REFUSED].contains(&conflict_type)
}

const NOTICES_SQL: &str = "('WO_OWN_START_REFUSED', 'WO_OWN_PAUSE_REFUSED', 'WO_OWN_FINISH_REFUSED')";
const OPEN_SQL: &str = "('new', 'triaged', 'escalated')";
/// Conflicts that say the server holds another version than the one changed here.
const VERSION_CONFLICTS_SQL: &str = "('SERVER_CONFLICT', 'CONCURRENT_EDIT')";

/// `resolution_note` of a [`START_REFUSED`] notice once the server's version was taken: that start is
/// settled, whatever conflict the order has later.
const VERSION_TAKEN: &str = "server_version_taken";
/// `resolution_action` of the conflicts closed with it.
const CLOSED_WITH_START: &str = "start_refused_version_taken";
/// `resolution_action` of a notice its author has read.
const READ: &str = "read";
/// `resolution_action` of a review closed because its start was accepted after all.
const START_ACCEPTED: &str = "start_accepted";

fn sync_err(e: impl std::fmt::Display) -> AppError {
    AppError::SyncError(format!("refused start: {e}"))
}

// ═══════════════════════════════════════════════════════════════════════════════
// On the phone
// ═══════════════════════════════════════════════════════════════════════════════

/// What one [`phone_sweep`] did.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct PhoneSweepReport {
    pub starts_refused: u32,
    pub actions_refused: u32,
    pub failures: u32,
}

/// An order of this phone whose change the server refused.
struct RefusedOrder {
    id: i64,
    sync_id: String,
    status: String,
}

/// A status change made on this phone.
struct OwnChange {
    id: i64,
    sync_id: String,
    action: String,
    acted_at: String,
}

/// Tells the person of their starts, pauses and finishes the server did not accept, and takes the
/// server's version of an order whose start was refused (module documentation). Derived from the
/// stored state: an order already stuck before this version is put right too. Best effort, each order on
/// its own; a failure is logged and retried by the next sweep.
pub async fn phone_sweep(db: &DatabaseConnection) -> PhoneSweepReport {
    let mut report = PhoneSweepReport::default();
    let orders = match refused_orders(db).await {
        Ok(orders) => orders,
        Err(err) => {
            report.failures += 1;
            tracing::error!(target: "maintafox::sync", error = %err, "orders refused by the server not read");
            return report;
        }
    };
    for order in &orders {
        match settle_order(db, order).await {
            Ok(Some(START_REFUSED)) => report.starts_refused += 1,
            Ok(Some(_)) => report.actions_refused += 1,
            Ok(None) => {}
            Err(err) => {
                report.failures += 1;
                tracing::error!(
                    target: "maintafox::sync",
                    work_order_id = order.id,
                    error = %err,
                    "order refused by the server not settled; retried at the next sweep"
                );
            }
        }
    }
    report
}

/// The orders under way here with a version the server refused.
async fn refused_orders(db: &DatabaseConnection) -> AppResult<Vec<RefusedOrder>> {
    let rows = db
        .query_all(Statement::from_string(
            DbBackend::Sqlite,
            format!(
                "SELECT DISTINCT w.id, w.entity_sync_id AS sync_id, s.code AS status \
                   FROM sync_conflicts c \
                   JOIN work_orders w ON w.entity_sync_id = c.entity_sync_id \
                   JOIN work_order_statuses s ON s.id = w.status_id \
                  WHERE c.entity_type = 'work_orders' AND c.conflict_type IN {VERSION_CONFLICTS_SQL} \
                    AND c.status IN {OPEN_SQL} AND s.code IN ('in_progress', 'on_hold', 'completed') \
                  ORDER BY w.id"
            ),
        ))
        .await?;
    rows.iter()
        .map(|r| {
            Ok(RefusedOrder {
                id: r.try_get("", "id").map_err(sync_err)?,
                sync_id: r.try_get("", "sync_id").map_err(sync_err)?,
                status: r.try_get("", "status").map_err(sync_err)?,
            })
        })
        .collect()
}

/// The newest status change a person made on this phone on `wo_id` (never received from the server),
/// among the starts only when `starts_only`.
async fn newest_own_change(conn: &impl ConnectionTrait, wo_id: i64, starts_only: bool) -> AppResult<Option<OwnChange>> {
    let which = if starts_only { "AND t.action = 'start'" } else { "" };
    let row = conn
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            format!(
                "SELECT t.id, t.entity_sync_id AS sync_id, t.action, t.acted_at FROM wo_state_transition_log t \
                  WHERE t.wo_id = ? AND t.actor_id IS NOT NULL AND t.entity_sync_id IS NOT NULL \
                    AND t.acted_at IS NOT NULL {which} \
                    AND NOT EXISTS (SELECT 1 FROM sync_inbox i WHERE i.entity_type = 'wo_state_transition_log' \
                                       AND i.entity_sync_id = t.entity_sync_id) \
                  ORDER BY t.id DESC LIMIT 1"
            ),
            [wo_id.into()],
        ))
        .await?;
    row.map(|r| -> AppResult<OwnChange> {
        Ok(OwnChange {
            id: r.try_get("", "id").map_err(sync_err)?,
            sync_id: r.try_get("", "sync_id").map_err(sync_err)?,
            action: r.try_get("", "action").map_err(sync_err)?,
            acted_at: r.try_get("", "acted_at").map_err(sync_err)?,
        })
    })
    .transpose()
}

/// Whether the server accepted a version of the order at least as recent as the change made at
/// `acted_at` (a change and its order are written with the same time).
async fn version_accepted(conn: &impl ConnectionTrait, wo_sync: &str, acted_at: &str) -> AppResult<bool> {
    Ok(conn
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT 1 AS x FROM sync_outbox \
              WHERE entity_type = 'work_orders' AND entity_sync_id = ? AND status = 'acked' \
                AND julianday(json_extract(payload_json, '$.updated_at')) >= julianday(?) LIMIT 1",
            [wo_sync.into(), acted_at.into()],
        ))
        .await?
        .is_some())
}

/// The open version conflicts of the order, the most recent version of the server first.
async fn version_conflicts(conn: &impl ConnectionTrait, wo_sync: &str) -> AppResult<Vec<SyncConflictRecord>> {
    conn.query_all(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        format!(
            "SELECT {CONFLICT_COLUMNS} FROM sync_conflicts \
              WHERE entity_type = 'work_orders' AND entity_sync_id = ? \
                AND conflict_type IN {VERSION_CONFLICTS_SQL} AND status IN {OPEN_SQL} \
              ORDER BY inbound_payload_json IS NULL, inbound_row_version DESC, id DESC"
        ),
        [wo_sync.into()],
    ))
    .await?
    .iter()
    .map(to_sync_conflict)
    .collect()
}

/// The notice held on the history row `sync_id`: `Some(taken)`, whether the server's version was taken
/// with it.
async fn notice_on(conn: &impl ConnectionTrait, sync_id: &str) -> AppResult<Option<bool>> {
    let row = conn
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            format!(
                "SELECT COALESCE(resolution_note, '') = '{VERSION_TAKEN}' AS taken FROM sync_conflicts \
                  WHERE entity_type = 'wo_state_transition_log' AND entity_sync_id = ? \
                    AND conflict_type IN {NOTICES_SQL} LIMIT 1"
            ),
            [sync_id.into()],
        ))
        .await?;
    row.map(|r| r.try_get::<i64>("", "taken").map(|v| v != 0).map_err(sync_err))
        .transpose()
}

/// Same instant, whatever the notation.
fn same_instant(a: Option<&str>, b: &str) -> bool {
    match (
        a.and_then(crate::auth::rights_at::moment),
        crate::auth::rights_at::moment(b),
    ) {
        (Some(a), Some(b)) => a == b,
        _ => false,
    }
}

/// Settles one order (module documentation). `Some`: the notice written now.
async fn settle_order(db: &DatabaseConnection, order: &RefusedOrder) -> AppResult<Option<&'static str>> {
    let conflicts = version_conflicts(db, &order.sync_id).await?;
    let Some(newest) = conflicts.first() else {
        return Ok(None);
    };
    let server = newest
        .inbound_payload_json
        .as_deref()
        .and_then(|p| serde_json::from_str::<Payload>(p).ok());
    let on_server = |key: &str| server.as_ref().and_then(|p| field(p, key));

    if let Some(start) = newest_own_change(db, order.id, true).await? {
        let accepted = same_instant(on_server("actual_start"), &start.acted_at)
            || version_accepted(db, &order.sync_id, &start.acted_at).await?;
        let notice = notice_on(db, &start.sync_id).await?;
        if !accepted && notice != Some(true) {
            // Told first, on its own: a server version that cannot be written yet does not keep the
            // person from being told to stop.
            if notice.is_none() {
                record_notice(db, order, &start, START_REFUSED, newest).await?;
            }
            take_server_version(db, &start, &conflicts).await?;
            return Ok(notice.is_none().then_some(START_REFUSED));
        }
    }

    let Some(last) = newest_own_change(db, order.id, false).await? else {
        return Ok(None);
    };
    let (kind, held_by_server) = match (last.action.as_str(), order.status.as_str()) {
        ("hold", "on_hold") => (PAUSE_REFUSED, on_server("updated_at")),
        ("complete", "completed") => (FINISH_REFUSED, on_server("mechanically_completed_at")),
        _ => return Ok(None),
    };
    if same_instant(held_by_server, &last.acted_at)
        || version_accepted(db, &order.sync_id, &last.acted_at).await?
        || notice_on(db, &last.sync_id).await?.is_some()
    {
        return Ok(None);
    }
    record_notice(db, order, &last, kind, newest).await?;
    Ok(Some(kind))
}

/// Keeps what the person's version of the order holds, on the history row of the refused change.
async fn record_notice(
    db: &DatabaseConnection,
    order: &RefusedOrder,
    change: &OwnChange,
    kind: &'static str,
    server: &SyncConflictRecord,
) -> AppResult<()> {
    let txn = db.begin().await?;
    let mine = local_wire(&txn, "work_orders", &order.sync_id).await?;
    record_sync_conflict(
        &txn,
        NewSyncConflict {
            source_scope: "outbox",
            source_batch_id: None,
            linked_outbox_id: None,
            linked_inbox_id: None,
            entity_type: "wo_state_transition_log".to_string(),
            entity_sync_id: change.sync_id.clone(),
            operation: "upsert".to_string(),
            conflict_type: kind.to_string(),
            local_payload_json: mine.map(|w| serde_json::to_string(&w)).transpose()?,
            inbound_payload_json: server.inbound_payload_json.clone(),
            checkpoint_token: None,
            local_row_version: None,
            // Left out: it would name the notice by the server's version, one per version.
            inbound_row_version: None,
            detail_message: Some(format!(
                "work order {}: '{}' made on {} was not accepted by the server",
                order.sync_id, change.action, change.acted_at
            )),
        },
    )
    .await?;
    txn.commit().await?;
    tracing::warn!(target: "maintafox::sync", work_order_id = order.id, kind, "the server refused a change made here");
    Ok(())
}

/// Writes the server's version of the order and closes its version conflicts (`conflicts`, the most
/// recent first), in one transaction.
async fn take_server_version(
    db: &DatabaseConnection,
    start: &OwnChange,
    conflicts: &[SyncConflictRecord],
) -> AppResult<()> {
    let Some(newest) = conflicts.first() else {
        return Ok(());
    };
    let txn = db.begin().await?;
    crate::sync::conflicts::take_remote_version(&txn, newest).await?;
    for conflict in conflicts {
        if conflict.id != newest.id {
            // An older version of the server, or the same one told twice (on the push and on the pull).
            crate::sync::conflicts::set_linked_inbox_status(&txn, conflict, "superseded").await?;
        }
        txn.execute(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "UPDATE sync_conflicts SET status = 'resolved_remote', resolution_action = ?, \
                    resolved_at = strftime('%Y-%m-%dT%H:%M:%SZ','now'), row_version = row_version + 1, \
                    updated_at = strftime('%Y-%m-%dT%H:%M:%SZ','now') WHERE id = ?",
            [CLOSED_WITH_START.into(), conflict.id.into()],
        ))
        .await?;
    }
    txn.execute(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        "UPDATE sync_conflicts SET resolution_note = ? \
          WHERE entity_type = 'wo_state_transition_log' AND entity_sync_id = ? AND conflict_type = ?",
        [
            VERSION_TAKEN.into(),
            start.sync_id.as_str().into(),
            START_REFUSED.into(),
        ],
    ))
    .await?;
    txn.commit().await?;
    Ok(())
}

// ═══════════════════════════════════════════════════════════════════════════════
// What the person is told
// ═══════════════════════════════════════════════════════════════════════════════

/// What was refused.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum RefusedAction {
    Start,
    Pause,
    Finish,
}

/// The order as it is now, for the person whose start was refused.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Situation {
    /// This person no longer carries it out.
    Reassigned,
    /// Ready, and still theirs: they read it again and start it again.
    StillYours,
    /// Cancelled, closed, or in any other state than ready.
    NotReady,
}

/// A change of the signed-in person that the server refused.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct RefusedChange {
    pub id: i64,
    pub wo_id: i64,
    pub wo_code: String,
    pub wo_title: String,
    pub action: RefusedAction,
    /// When they made it.
    pub acted_at: String,
    /// They said they have read it. Nothing else changes with it.
    pub read: bool,
    /// The last thing to say of this order: no later notice, and not started again by them since.
    pub current: bool,
    /// For a start only.
    pub situation: Option<Situation>,
    /// The person, else the team, the order is assigned to; `None` when it is nobody or themselves.
    pub assigned_to: Option<String>,
    /// Start of their time still recorded without an end on this order.
    pub time_open_since: Option<String>,
    /// What only this phone holds: entered in the refused version, not in the server's.
    pub conclusion: Option<String>,
    pub root_cause: Option<String>,
    pub corrective_action: Option<String>,
    pub no_parts_used: bool,
}

/// The refused changes of `user_id`, the latest first, read or not. `map`: their rights now.
pub async fn notices_of(db: &impl ConnectionTrait, map: &AccessMap, user_id: i64) -> AppResult<Vec<RefusedChange>> {
    let rows = db
        .query_all(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            format!(
                "SELECT c.id, c.conflict_type, c.local_payload_json, c.inbound_payload_json, \
                        COALESCE(c.resolution_action, '') = '{READ}' AS is_read, t.acted_at, t.wo_id, \
                        COALESCE(w.code, '') AS wo_code, COALESCE(w.title, '') AS wo_title, s.code AS status, \
                        w.primary_responsible_id AS assignee_id, \
                        COALESCE(NULLIF(TRIM(u.display_name), ''), u.username) AS assignee, tm.name AS team, \
                        NOT EXISTS (SELECT 1 FROM wo_state_transition_log n \
                                     WHERE n.wo_id = t.wo_id AND n.id > t.id AND n.actor_id = t.actor_id \
                                       AND n.action = 'start') \
                        AND NOT EXISTS (SELECT 1 FROM sync_conflicts d \
                                          JOIN wo_state_transition_log n ON n.entity_sync_id = d.entity_sync_id \
                                         WHERE d.entity_type = 'wo_state_transition_log' \
                                           AND d.conflict_type IN {NOTICES_SQL} \
                                           AND n.wo_id = t.wo_id AND n.id > t.id AND n.actor_id = t.actor_id) \
                          AS is_current, \
                        (SELECT l.started_at FROM work_order_interveners l \
                          WHERE l.work_order_id = t.wo_id AND l.intervener_id = t.actor_id \
                            AND l.started_at IS NOT NULL AND l.ended_at IS NULL \
                            AND COALESCE(l.hours_worked, 0) <= 0 ORDER BY l.started_at LIMIT 1) \
                          AS time_open_since \
                   FROM sync_conflicts c \
                   JOIN wo_state_transition_log t ON t.entity_sync_id = c.entity_sync_id \
                   JOIN work_orders w ON w.id = t.wo_id \
                   JOIN work_order_statuses s ON s.id = w.status_id \
                   LEFT JOIN user_accounts u ON u.id = w.primary_responsible_id \
                   LEFT JOIN teams tm ON tm.id = w.assigned_team_id \
                  WHERE c.entity_type = 'wo_state_transition_log' AND c.conflict_type IN {NOTICES_SQL} \
                    AND t.actor_id = ? \
                  ORDER BY t.id DESC"
            ),
            [user_id.into()],
        ))
        .await?;
    let mut notices = Vec::with_capacity(rows.len());
    for row in &rows {
        notices.push(notice(db, map, user_id, row).await?);
    }
    Ok(notices)
}

async fn notice(
    db: &impl ConnectionTrait,
    map: &AccessMap,
    user_id: i64,
    row: &QueryResult,
) -> AppResult<RefusedChange> {
    let text = |column: &str| row.try_get::<Option<String>>("", column).map_err(sync_err);
    let is = |column: &str| row.try_get::<i64>("", column).map(|v| v != 0).map_err(sync_err);
    let wo_id: i64 = row.try_get("", "wo_id").map_err(sync_err)?;
    let kind: String = row.try_get("", "conflict_type").map_err(sync_err)?;
    let action = match kind.as_str() {
        PAUSE_REFUSED => RefusedAction::Pause,
        FINISH_REFUSED => RefusedAction::Finish,
        _ => RefusedAction::Start,
    };
    let status: String = row.try_get("", "status").map_err(sync_err)?;
    let situation = match action {
        RefusedAction::Start => Some(situation_of(db, map, user_id, wo_id, &status).await?),
        RefusedAction::Pause | RefusedAction::Finish => None,
    };
    let assignee_id: Option<i64> = row.try_get("", "assignee_id").map_err(sync_err)?;
    let assigned_to = match assignee_id.filter(|id| *id > 0) {
        Some(id) if id == user_id => None,
        Some(_) => text("assignee")?,
        None => text("team")?,
    };

    let payload = |json: Option<String>| {
        json.and_then(|p| serde_json::from_str::<Payload>(&p).ok())
            .unwrap_or_default()
    };
    let mine = payload(text("local_payload_json")?);
    let server = payload(text("inbound_payload_json")?);
    let only_here = |key: &str| {
        field(&mine, key)
            .filter(|v| field(&server, key) != Some(*v))
            .map(str::to_string)
    };
    Ok(RefusedChange {
        id: row.try_get("", "id").map_err(sync_err)?,
        wo_id,
        wo_code: row.try_get("", "wo_code").map_err(sync_err)?,
        wo_title: row.try_get("", "wo_title").map_err(sync_err)?,
        action,
        acted_at: row.try_get("", "acted_at").map_err(sync_err)?,
        read: is("is_read")?,
        current: is("is_current")?,
        situation,
        assigned_to,
        time_open_since: text("time_open_since")?,
        conclusion: only_here("conclusion"),
        root_cause: only_here("root_cause_summary"),
        corrective_action: only_here("corrective_action_summary"),
        no_parts_used: flag(&mine, "parts_actuals_confirmed") && !flag(&server, "parts_actuals_confirmed"),
    })
}

/// In this order: cancelled or closed; no longer carried out by this person; ready; anything else.
async fn situation_of(
    db: &impl ConnectionTrait,
    map: &AccessMap,
    user_id: i64,
    wo_id: i64,
    status: &str,
) -> AppResult<Situation> {
    if matches!(status, "cancelled" | "closed") {
        return Ok(Situation::NotReady);
    }
    let allowed = crate::wo::execution_actor::check_execution_on_wo(db, map, user_id, OT_EDIT, wo_id).await;
    if execution_actor_sync::refused(allowed)?.is_some() {
        return Ok(Situation::Reassigned);
    }
    Ok(if status == "ready" {
        Situation::StillYours
    } else {
        Situation::NotReady
    })
}

/// "Understood": `user_id` has read their own notice `id`. The notice and what it keeps stay.
pub async fn mark_read(db: &DatabaseConnection, user_id: i64, id: i64) -> AppResult<()> {
    let updated = db
        .execute(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            format!(
                "UPDATE sync_conflicts \
                    SET resolution_action = '{READ}', resolved_by_id = ?1, \
                        resolved_at = COALESCE(resolved_at, strftime('%Y-%m-%dT%H:%M:%SZ','now')), \
                        updated_at = strftime('%Y-%m-%dT%H:%M:%SZ','now') \
                  WHERE id = ?2 AND entity_type = 'wo_state_transition_log' AND conflict_type IN {NOTICES_SQL} \
                    AND EXISTS (SELECT 1 FROM wo_state_transition_log t \
                                 WHERE t.entity_sync_id = sync_conflicts.entity_sync_id AND t.actor_id = ?1)"
            ),
            [user_id.into(), id.into()],
        ))
        .await?;
    if updated.rows_affected() == 0 {
        return Err(AppError::NotFound {
            entity: "RefusedChange".into(),
            id: id.to_string(),
        });
    }
    Ok(())
}

// ═══════════════════════════════════════════════════════════════════════════════
// On a PC
// ═══════════════════════════════════════════════════════════════════════════════

/// Two times less than two seconds apart are the same start (`julianday` days).
const SAME_START_DAYS: &str = "0.0000232";

/// What one [`review_sweep`] did.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct ReviewSweepReport {
    pub raised: u32,
    pub closed: u64,
    pub failures: u32,
}

/// Raises for review every received start that its order does not hold (module documentation), once per
/// order and person: a later one only once the earlier review is closed. After a complete pull only.
/// Best effort; a failure is logged and retried by the next pull.
pub async fn review_sweep(db: &DatabaseConnection) -> ReviewSweepReport {
    let mut report = ReviewSweepReport::default();
    match close_accepted(db).await {
        Ok(closed) => report.closed = closed,
        Err(err) => {
            report.failures += 1;
            tracing::error!(target: "maintafox::sync", error = %err, "reviews of accepted starts not closed");
        }
    }
    let starts = match starts_not_accepted(db).await {
        Ok(starts) => starts,
        Err(err) => {
            report.failures += 1;
            tracing::error!(target: "maintafox::sync", error = %err, "starts not accepted not read");
            return report;
        }
    };
    let mut raised = std::collections::HashSet::new();
    for (sync_id, wo_id, actor_id) in starts {
        // The earliest one speaks for the others of the same person on the same order.
        if !raised.insert((wo_id, actor_id)) {
            continue;
        }
        match execution_actor_sync::review_start_not_accepted(db, &sync_id).await {
            Ok(true) => report.raised += 1,
            Ok(false) => {}
            Err(err) => {
                report.failures += 1;
                tracing::error!(
                    target: "maintafox::sync",
                    work_order_id = wo_id,
                    error = %err,
                    "start not accepted not raised for review; retried after the next pull"
                );
            }
        }
    }
    report
}

/// The received starts their order does not hold and that no review covers yet, the earliest first:
/// `(history row, order, person)`.
///
/// Never reopened, an order has one start and keeps its time (`actual_start`, `wo::execution`): any
/// other start was refused. Reopened, it keeps the time of its first start: a start is refused when the
/// received order never took it into account (`HISTORY_AHEAD`) and the order is not started, or was
/// started before it. A start older than the last reopening is past. A start refused here for its
/// author (`HISTORY_REFUSED`) has its own conflict. The history of a first join (`snapshot-`) is as the
/// plant holds it.
async fn starts_not_accepted(db: &DatabaseConnection) -> AppResult<Vec<(String, i64, i64)>> {
    let other_time = |time: &str| format!("ABS(julianday(t.acted_at) - julianday({time})) > {SAME_START_DAYS}");
    let received = "i.entity_type = 'wo_state_transition_log' AND i.entity_sync_id = t.entity_sync_id \
                    AND i.apply_status = 'applied'";
    let sql = format!(
        "SELECT t.entity_sync_id AS sync_id, t.wo_id, t.actor_id \
           FROM wo_state_transition_log t \
           JOIN work_orders w ON w.id = t.wo_id \
           JOIN work_order_statuses s ON s.id = w.status_id \
          WHERE t.action = 'start' AND t.to_status = 'in_progress' \
            AND t.actor_id IS NOT NULL AND t.acted_at IS NOT NULL \
            AND ((COALESCE(w.reopen_count, 0) = 0 AND (w.actual_start IS NULL OR {not_the_start})) \
              OR (COALESCE(w.reopen_count, 0) > 0 AND {not_the_start} \
                  AND EXISTS (SELECT 1 FROM sync_inbox i WHERE {received} AND i.rejection_code = '{HISTORY_AHEAD}') \
                  AND (s.code IN ('draft', 'planning', 'ready', 'cancelled') \
                    OR EXISTS (SELECT 1 FROM wo_state_transition_log o \
                                WHERE o.wo_id = t.wo_id AND o.id <> t.id AND o.action = 'start' \
                                  AND julianday(o.acted_at) < julianday(t.acted_at) \
                                  AND NOT EXISTS (SELECT 1 FROM wo_state_transition_log r \
                                                   WHERE r.wo_id = t.wo_id AND r.action = 'reopen' \
                                                     AND julianday(r.acted_at) >= julianday(o.acted_at)))))) \
            AND NOT EXISTS (SELECT 1 FROM wo_state_transition_log r \
                             WHERE r.wo_id = t.wo_id AND r.action = 'reopen' \
                               AND julianday(r.acted_at) >= julianday(t.acted_at)) \
            AND EXISTS (SELECT 1 FROM sync_inbox i WHERE {received} \
                           AND i.server_batch_id NOT LIKE '{snapshot}%') \
            AND NOT EXISTS (SELECT 1 FROM sync_inbox i WHERE {received} AND i.rejection_code = '{HISTORY_REFUSED}') \
            AND NOT EXISTS (SELECT 1 FROM sync_inbox i WHERE i.entity_type = 'work_orders' \
                               AND i.entity_sync_id = w.entity_sync_id \
                               AND i.apply_status IN ('pending', 'deferred')) \
            AND NOT EXISTS (SELECT 1 FROM sync_conflicts c WHERE c.entity_type = 'work_orders' \
                               AND c.entity_sync_id = w.entity_sync_id AND c.status IN {OPEN_SQL}) \
            AND NOT EXISTS (SELECT 1 FROM sync_conflicts c \
                              JOIN wo_state_transition_log h ON h.entity_sync_id = c.entity_sync_id \
                             WHERE c.entity_type = 'wo_state_transition_log' \
                               AND c.conflict_type = '{START_NOT_ACCEPTED}' \
                               AND h.wo_id = t.wo_id AND h.actor_id = t.actor_id \
                               AND (h.id = t.id OR c.status IN {OPEN_SQL} \
                                 OR c.resolved_at >= (SELECT MIN(i.created_at) FROM sync_inbox i WHERE {received}))) \
          ORDER BY julianday(t.acted_at), t.id",
        not_the_start = other_time("w.actual_start"),
        snapshot = crate::sync::materialize::SNAPSHOT_BATCH_PREFIX,
    );
    db.query_all(Statement::from_string(DbBackend::Sqlite, sql))
        .await?
        .iter()
        .map(|r| {
            Ok((
                r.try_get("", "sync_id").map_err(sync_err)?,
                r.try_get("", "wo_id").map_err(sync_err)?,
                r.try_get("", "actor_id").map_err(sync_err)?,
            ))
        })
        .collect()
}

/// Closes the reviews whose start the order holds after all (its phone sent the order again).
async fn close_accepted(db: &DatabaseConnection) -> AppResult<u64> {
    let closed = db
        .execute(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            format!(
                "UPDATE sync_conflicts SET status = 'resolved_remote', resolution_action = ?, \
                        resolved_at = strftime('%Y-%m-%dT%H:%M:%SZ','now'), row_version = row_version + 1, \
                        updated_at = strftime('%Y-%m-%dT%H:%M:%SZ','now') \
                  WHERE entity_type = 'wo_state_transition_log' AND conflict_type = ? AND status IN {OPEN_SQL} \
                    AND EXISTS (SELECT 1 FROM wo_state_transition_log t JOIN work_orders w ON w.id = t.wo_id \
                                 WHERE t.entity_sync_id = sync_conflicts.entity_sync_id \
                                   AND COALESCE(w.reopen_count, 0) = 0 \
                                   AND ABS(julianday(t.acted_at) - julianday(w.actual_start)) <= {SAME_START_DAYS})"
            ),
            [START_ACCEPTED.into(), START_NOT_ACCEPTED.into()],
        ))
        .await?;
    Ok(closed.rows_affected())
}
