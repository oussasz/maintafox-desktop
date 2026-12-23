//! A start or a resume made offline that the server did not accept (CMMS Advisor decisions of
//! 2026-12-23). What is said of a start below holds for a resume.
//!
//! A technician starts an order on a phone without network while the order is changed or reassigned on
//! a PC. The server refuses the phone's version of the order, but the status-history row of the start
//! and the labour line travel on their own and are accepted. Without this module the phone keeps the
//! order "in progress" with a running timer, and nobody is told.
//!
//! - **On the phone** ([`phone_sweep`]: after every materialize pass and once at start-up). An order
//!   whose start was refused is replaced by the server's version, and the person is told
//!   ([`START_REFUSED`], [`RESUME_REFUSED`]). The replaced version stays on that notice: the report,
//!   the root cause and "no parts used" exist nowhere else. The labour line and the history are not
//!   touched, and no end is invented. A pause or a finish refused after an accepted start is only told
//!   ([`PAUSE_REFUSED`], [`FINISH_REFUSED`]): the phone's version stays, with its conflict.
//! - **On a PC** ([`review_sweep`]: after every complete pull). A received start that the order does not
//!   hold is raised for review, once per order and person
//!   (`START_NOT_ACCEPTED`, `RESUME_NOT_ACCEPTED` of `wo::execution_actor_sync::codes`): to call that
//!   person, who is not the one who settles it. It closes by itself only when that same start is
//!   accepted after all.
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
use crate::permit::sync_check::{field, flag, local_wire, status_code, Payload};
use crate::rbac::permissions::OT_EDIT;
use crate::sync::domain::SyncConflictRecord;
use crate::sync::queries::{record_sync_conflict, to_sync_conflict, NewSyncConflict, CONFLICT_COLUMNS};
use crate::wo::execution_actor_sync::{
    self,
    codes::{RESUME_NOT_ACCEPTED, START_NOT_ACCEPTED},
    HISTORY_AHEAD, HISTORY_REFUSED,
};

/// The person's start was not accepted: the server's version replaced theirs.
pub(crate) const START_REFUSED: &str = "WO_OWN_START_REFUSED";
/// The same for their resume.
pub(crate) const RESUME_REFUSED: &str = "WO_OWN_RESUME_REFUSED";
/// Their start was accepted, their pause was not: their version of the order is kept.
pub(crate) const PAUSE_REFUSED: &str = "WO_OWN_PAUSE_REFUSED";
/// Their start was accepted, their finish was not: their version of the order is kept.
pub(crate) const FINISH_REFUSED: &str = "WO_OWN_FINISH_REFUSED";

/// The notices of this module: records of what was refused, never a conflict to settle.
pub(crate) fn is_notice(conflict_type: &str) -> bool {
    [START_REFUSED, RESUME_REFUSED, PAUSE_REFUSED, FINISH_REFUSED].contains(&conflict_type)
}

const NOTICES_SQL: &str =
    "('WO_OWN_START_REFUSED', 'WO_OWN_RESUME_REFUSED', 'WO_OWN_PAUSE_REFUSED', 'WO_OWN_FINISH_REFUSED')";
const OPEN_SQL: &str = "('new', 'triaged', 'escalated')";
/// Conflicts that say the server holds another version than the one changed here.
const VERSION_CONFLICTS_SQL: &str = "('SERVER_CONFLICT', 'CONCURRENT_EDIT')";

/// `resolution_note` of a start or resume notice once the server's version was taken: that change is
/// settled, whatever conflict the order has later.
const VERSION_TAKEN: &str = "server_version_taken";
/// `resolution_action` of the conflicts closed with it.
const CLOSED_WITH_START: &str = "start_refused_version_taken";
/// `resolution_action` of a notice its author has read.
const READ: &str = "read";
/// The same, read while they were told to go on ([`Situation::UnderWay`]): nothing more to say of it.
const READ_AND_GONE_ON: &str = "read_and_gone_on";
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
    /// Starts and resumes.
    pub starts_refused: u32,
    /// Pauses and finishes.
    pub actions_refused: u32,
    pub failures: u32,
}

/// An order of this phone whose change the server refused.
struct RefusedOrder {
    id: i64,
    sync_id: String,
    status: String,
    /// Reopened at least once: it then keeps the time of its first start.
    reopened: bool,
}

/// A status change made on this phone.
struct OwnChange {
    id: i64,
    sync_id: String,
    action: String,
    acted_at: String,
}

/// Tells the person of their starts, resumes, pauses and finishes the server did not accept, and takes
/// the server's version of an order whose start or resume was refused (module documentation). Derived from the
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
            Ok(Some(START_REFUSED | RESUME_REFUSED)) => report.starts_refused += 1,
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
                "SELECT DISTINCT w.id, w.entity_sync_id AS sync_id, s.code AS status, \
                        COALESCE(w.reopen_count, 0) > 0 AS reopened \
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
                reopened: r.try_get::<i64>("", "reopened").map_err(sync_err)? != 0,
            })
        })
        .collect()
}

/// The status changes a person made on this phone on `wo_id` (never received from the server), the
/// newest first, those of `action` only when it is given.
async fn own_changes(conn: &impl ConnectionTrait, wo_id: i64, action: Option<&str>) -> AppResult<Vec<OwnChange>> {
    let rows = conn
        .query_all(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT t.id, t.entity_sync_id AS sync_id, t.action, t.acted_at FROM wo_state_transition_log t \
                  WHERE t.wo_id = ?1 AND t.actor_id IS NOT NULL AND t.entity_sync_id IS NOT NULL \
                    AND t.acted_at IS NOT NULL AND (?2 IS NULL OR t.action = ?2) \
                    AND NOT EXISTS (SELECT 1 FROM sync_inbox i WHERE i.entity_type = 'wo_state_transition_log' \
                                       AND i.entity_sync_id = t.entity_sync_id) \
                  ORDER BY t.id DESC",
            [wo_id.into(), action.map(str::to_string).into()],
        ))
        .await?;
    rows.iter()
        .map(|r| {
            Ok(OwnChange {
                id: r.try_get("", "id").map_err(sync_err)?,
                sync_id: r.try_get("", "sync_id").map_err(sync_err)?,
                action: r.try_get("", "action").map_err(sync_err)?,
                acted_at: r.try_get("", "acted_at").map_err(sync_err)?,
            })
        })
        .collect()
}

async fn newest_own_change(
    conn: &impl ConnectionTrait,
    wo_id: i64,
    action: Option<&str>,
) -> AppResult<Option<OwnChange>> {
    Ok(own_changes(conn, wo_id, action).await?.into_iter().next())
}

/// Whether the server accepted a version of the order that holds this start or resume.
///
/// An order never reopened keeps the time of its start: the accepted version names it. Otherwise by
/// time, a version at least as recent as the change (both are written with the same time): a clock set
/// back in between can then hide a refusal (`docs/KNOWN_LIMITS.md`).
async fn version_accepted(conn: &impl ConnectionTrait, order: &RefusedOrder, change: &OwnChange) -> AppResult<bool> {
    let holds = if change.action == "start" && !order.reopened {
        "julianday(json_extract(payload_json, '$.actual_start')) = julianday(?)"
    } else {
        "julianday(json_extract(payload_json, '$.updated_at')) >= julianday(?)"
    };
    Ok(conn
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            format!(
                "SELECT 1 AS x FROM sync_outbox \
                  WHERE entity_type = 'work_orders' AND entity_sync_id = ? AND status = 'acked' AND {holds} LIMIT 1"
            ),
            [order.sync_id.as_str().into(), change.acted_at.as_str().into()],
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

/// Whether a notice is held on the history row `sync_id`.
async fn notice_on(conn: &impl ConnectionTrait, sync_id: &str) -> AppResult<bool> {
    Ok(conn
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            format!(
                "SELECT 1 AS x FROM sync_conflicts \
                  WHERE entity_type = 'wo_state_transition_log' AND entity_sync_id = ? \
                    AND conflict_type IN {NOTICES_SQL} LIMIT 1"
            ),
            [sync_id.into()],
        ))
        .await?
        .is_some())
}

/// Whether `change` went with a version of the order already replaced by the server's: the notice
/// written then speaks for it ([`refused_with`]).
async fn replaced_since(conn: &impl ConnectionTrait, wo_id: i64, change: &OwnChange) -> AppResult<bool> {
    Ok(conn
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            format!(
                "SELECT 1 AS x FROM sync_conflicts c \
                   JOIN wo_state_transition_log t ON t.entity_sync_id = c.entity_sync_id \
                  WHERE c.entity_type = 'wo_state_transition_log' \
                    AND c.conflict_type IN ('{START_REFUSED}', '{RESUME_REFUSED}') \
                    AND c.resolution_note = '{VERSION_TAKEN}' AND t.wo_id = ?1 \
                    AND (c.entity_sync_id = ?2 OR instr(COALESCE(c.detail_message, ''), ?2) > 0) LIMIT 1"
            ),
            [wo_id.into(), change.sync_id.as_str().into()],
        ))
        .await?
        .is_some())
}

/// The changes made here that go with the version replaced for `change`: those made after it, and the
/// resumes and pauses before it that no accepted version holds.
async fn refused_with(conn: &impl ConnectionTrait, order: &RefusedOrder, change: &OwnChange) -> AppResult<Vec<String>> {
    let mut with = Vec::new();
    for other in own_changes(conn, order.id, None).await? {
        if other.id == change.id {
            continue;
        }
        if other.id < change.id
            && (!matches!(other.action.as_str(), "resume" | "hold") || version_accepted(conn, order, &other).await?)
        {
            // Accepted, and so is everything before it.
            break;
        }
        with.push(other.sync_id);
    }
    Ok(with)
}

/// A start or resume made on this phone that the server refused, when it was made.
pub(crate) struct RefusedEntry {
    pub(crate) sync_id: String,
    pub(crate) acted_at: String,
}

/// The entries into "in progress" of the order `wo_sync` made on this phone and refused with a version
/// it was told of: named by a [`START_REFUSED`] or [`RESUME_REFUSED`] notice of that order, and never
/// received from the server. They are no part of the server's version, which is judged without them
/// (`permit::sync_check::inbound_work_order_check`). A PC has no such notice: always empty there.
pub(crate) async fn refused_entries(conn: &impl ConnectionTrait, wo_sync: &str) -> AppResult<Vec<RefusedEntry>> {
    conn.query_all(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        format!(
            "SELECT t.entity_sync_id AS sync_id, t.acted_at FROM wo_state_transition_log t \
               JOIN work_orders w ON w.id = t.wo_id \
              WHERE w.entity_sync_id = ? AND t.to_status = 'in_progress' AND t.action IN ('start', 'resume') \
                AND t.entity_sync_id IS NOT NULL AND t.acted_at IS NOT NULL \
                AND NOT EXISTS (SELECT 1 FROM sync_inbox i WHERE i.entity_type = 'wo_state_transition_log' \
                                   AND i.entity_sync_id = t.entity_sync_id) \
                AND EXISTS (SELECT 1 FROM sync_conflicts c \
                              JOIN wo_state_transition_log h ON h.entity_sync_id = c.entity_sync_id \
                             WHERE c.entity_type = 'wo_state_transition_log' \
                               AND c.conflict_type IN ('{START_REFUSED}', '{RESUME_REFUSED}') AND h.wo_id = t.wo_id \
                               AND (h.id = t.id OR instr(COALESCE(c.detail_message, ''), t.entity_sync_id) > 0))"
        ),
        [wo_sync.into()],
    ))
    .await?
    .iter()
    .map(|r| {
        Ok(RefusedEntry {
            sync_id: r.try_get("", "sync_id").map_err(sync_err)?,
            acted_at: r.try_get("", "acted_at").map_err(sync_err)?,
        })
    })
    .collect()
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

    // The start first: a resume made after a refused start was refused with it.
    let start = newest_own_change(db, order.id, Some("start")).await?;
    let resume = newest_own_change(db, order.id, Some("resume"))
        .await?
        .filter(|r| start.as_ref().is_none_or(|s| r.id > s.id));
    // When the server holds the change, by its own version: an order keeps the time of its start; a
    // resume has none, its order is dated with it.
    let begun = [
        (start, START_REFUSED, "actual_start"),
        (resume, RESUME_REFUSED, "updated_at"),
    ];
    for (change, kind, held_by_server) in begun {
        let Some(change) = change else {
            continue;
        };
        if same_instant(on_server(held_by_server), &change.acted_at)
            || version_accepted(db, order, &change).await?
            || replaced_since(db, order.id, &change).await?
        {
            continue;
        }
        let told = notice_on(db, &change.sync_id).await?;
        // Told first, on its own: a server version that cannot be written yet does not keep the
        // person from being told to stop.
        if !told {
            record_notice(db, order, &change, kind, newest).await?;
        }
        take_server_version(db, order, &change, kind, &conflicts).await?;
        return Ok((!told).then_some(kind));
    }

    let Some(last) = newest_own_change(db, order.id, None).await? else {
        return Ok(None);
    };
    let (kind, held_by_server) = match (last.action.as_str(), order.status.as_str()) {
        ("hold", "on_hold") => (PAUSE_REFUSED, on_server("updated_at")),
        ("complete", "completed") => (FINISH_REFUSED, on_server("mechanically_completed_at")),
        _ => return Ok(None),
    };
    if same_instant(held_by_server, &last.acted_at)
        || version_accepted(db, order, &last).await?
        || notice_on(db, &last.sync_id).await?
        || replaced_since(db, order.id, &last).await?
    {
        return Ok(None);
    }
    record_notice(db, order, &last, kind, newest).await?;
    Ok(Some(kind))
}

fn refusal_text(order: &RefusedOrder, change: &OwnChange) -> String {
    format!(
        "work order {}: '{}' made on {} was not accepted by the server",
        order.sync_id, change.action, change.acted_at
    )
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
            detail_message: Some(refusal_text(order, change)),
        },
    )
    .await?;
    txn.commit().await?;
    tracing::warn!(target: "maintafox::sync", work_order_id = order.id, kind, "the server refused a change made here");
    Ok(())
}

/// The texts of a report a notice keeps ([`RefusedChange`]).
const KEPT_TEXTS: [&str; 3] = ["conclusion", "root_cause_summary", "corrective_action_summary"];

/// The last version of the order this phone and the server agreed on (`sync_entity_state`): sent and
/// accepted, received, or taken from the server through a conflict. `None`: not known here.
async fn agreed_version(conn: &impl ConnectionTrait, wo_sync: &str) -> AppResult<Option<Payload>> {
    // A version sent from here and refused can carry the same number: only an accepted one counts. Of
    // two contents under one number, the one recorded as agreed.
    let row = conn
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT v.p AS p FROM sync_entity_state e JOIN ( \
                 SELECT row_version AS n, payload_json AS p, payload_hash AS h FROM sync_outbox \
                  WHERE entity_type = 'work_orders' AND entity_sync_id = ?1 AND operation = 'upsert' \
                    AND status = 'acked' \
                 UNION ALL \
                 SELECT row_version, payload_json, payload_hash FROM sync_inbox \
                  WHERE entity_type = 'work_orders' AND entity_sync_id = ?1 AND operation = 'upsert' \
                 UNION ALL \
                 SELECT inbound_row_version, inbound_payload_json, NULL FROM sync_conflicts \
                  WHERE entity_type = 'work_orders' AND entity_sync_id = ?1 \
                    AND inbound_payload_json IS NOT NULL) v ON v.n = e.synced_row_version \
              WHERE e.entity_type = 'work_orders' AND e.entity_sync_id = ?1 \
              ORDER BY LOWER(v.h) = LOWER(e.synced_payload_hash) DESC LIMIT 1",
            [wo_sync.into()],
        ))
        .await?;
    let Some(row) = row else {
        return Ok(None);
    };
    let payload: String = row.try_get("", "p").map_err(sync_err)?;
    Ok(serde_json::from_str(&payload).ok())
}

/// Keeps on the notice what the order holds now, just before it is replaced: the person may have gone
/// on writing since they were told, while the server's version could not be taken. A text kept before is
/// never replaced by an empty one, and an order that already is the agreed version (nothing written
/// here since) leaves the notice as it is.
async fn refresh_notice(
    conn: &impl ConnectionTrait,
    order: &RefusedOrder,
    change: &OwnChange,
    kind: &str,
    server: &SyncConflictRecord,
    agreed: Option<&Payload>,
) -> AppResult<()> {
    let Some(mut mine) = local_wire(conn, "work_orders", &order.sync_id).await? else {
        return Ok(());
    };
    // The time alone does not tell that nothing was written since: it is in whole seconds, and two
    // writes can share one. The texts are compared too.
    let unchanged = agreed.is_some_and(|a| {
        field(&mine, "updated_at").is_some_and(|at| same_instant(field(a, "updated_at"), at))
            && KEPT_TEXTS.iter().all(|key| field(&mine, key) == field(a, key))
    });
    if unchanged {
        return Ok(());
    }
    let kept = conn
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT local_payload_json AS p FROM sync_conflicts \
              WHERE entity_type = 'wo_state_transition_log' AND entity_sync_id = ? AND conflict_type = ?",
            [change.sync_id.as_str().into(), kind.into()],
        ))
        .await?
        .map(|r| r.try_get::<Option<String>>("", "p").map_err(sync_err))
        .transpose()?
        .flatten()
        .and_then(|p| serde_json::from_str::<Payload>(&p).ok())
        .unwrap_or_default();
    for key in KEPT_TEXTS {
        if field(&mine, key).is_none() && field(&kept, key).is_some() {
            if let Some(text) = kept.get(key) {
                mine.insert(key.to_string(), text.clone());
            }
        }
    }
    conn.execute(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        "UPDATE sync_conflicts SET local_payload_json = ?, \
                inbound_payload_json = COALESCE(?, inbound_payload_json) \
          WHERE entity_type = 'wo_state_transition_log' AND entity_sync_id = ? AND conflict_type = ?",
        [
            serde_json::to_string(&mine)?.into(),
            server.inbound_payload_json.clone().into(),
            change.sync_id.as_str().into(),
            kind.into(),
        ],
    ))
    .await?;
    Ok(())
}

/// Puts back the root cause and the corrective action, with their author, as in the `agreed` version
/// ([`agreed_version`]), before the server's version is judged. What the person wrote since was refused
/// with their start and stays on the notice ([`refresh_notice`]). Left here, its absence from the
/// server's version would be judged as someone clearing it without a name
/// (`wo::lines_sync_check::inbound_rca_check`), and the order would never be replaced. That check is
/// not relaxed: a change made on the server since the agreed version is judged by it as any other.
async fn put_back_root_cause(conn: &impl ConnectionTrait, order: &RefusedOrder, agreed: &Payload) -> AppResult<()> {
    let text = |key: &str| agreed.get(key).and_then(|v| v.as_str()).map(str::to_string);
    conn.execute(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        "UPDATE work_orders SET root_cause_summary = ?, corrective_action_summary = ?, \
                rca_changed_by_id = (SELECT id FROM user_accounts WHERE entity_sync_id = ?) \
          WHERE id = ?",
        [
            text("root_cause_summary").into(),
            text("corrective_action_summary").into(),
            text("rca_changed_by_sync_id").into(),
            order.id.into(),
        ],
    ))
    .await?;
    Ok(())
}

/// Writes the server's version of the order and closes its version conflicts (`conflicts`, the most
/// recent first), in one transaction.
async fn take_server_version(
    db: &DatabaseConnection,
    order: &RefusedOrder,
    change: &OwnChange,
    kind: &str,
    conflicts: &[SyncConflictRecord],
) -> AppResult<()> {
    let Some(newest) = conflicts.first() else {
        return Ok(());
    };
    let txn = db.begin().await?;
    // Named on the notice first: the server's version is judged without them ([`refused_entries`]).
    let with = refused_with(&txn, order, change).await?;
    if !with.is_empty() {
        txn.execute(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "UPDATE sync_conflicts SET detail_message = ? \
              WHERE entity_type = 'wo_state_transition_log' AND entity_sync_id = ? AND conflict_type = ?",
            [
                format!("{}; with it: {}", refusal_text(order, change), with.join(", ")).into(),
                change.sync_id.as_str().into(),
                kind.into(),
            ],
        ))
        .await?;
    }
    let agreed = agreed_version(&txn, &order.sync_id).await?;
    refresh_notice(&txn, order, change, kind, newest, agreed.as_ref()).await?;
    if let Some(agreed) = &agreed {
        put_back_root_cause(&txn, order, agreed).await?;
    }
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
        [VERSION_TAKEN.into(), change.sync_id.as_str().into(), kind.into()],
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
    Resume,
    Pause,
    Finish,
}

/// The order as it is now, for the person whose start or resume was refused.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Situation {
    /// This person no longer carries it out.
    Reassigned,
    /// Still theirs, and ready (a refused resume: or on hold): they read it again, then start or
    /// resume it.
    StillYours,
    /// A refused resume of an order in progress and still theirs: they read it again and go on.
    UnderWay,
    /// Cancelled, closed, or in any other state.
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
    /// The last thing to say of this order: no later notice, and not started or resumed again by
    /// them since, and not read while they were told to go on.
    pub current: bool,
    /// For a start or a resume only.
    pub situation: Option<Situation>,
    /// The order is ready: it is started, also after a refused resume.
    pub order_ready: bool,
    /// The replaced version was finished: the machine may be back in service.
    pub finished: bool,
    /// The person, else the team, the order is assigned to; `None` when it is nobody or themselves.
    pub assigned_to: Option<String>,
    /// Start of their time recorded before the refusal was told and still without an end.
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
                        COALESCE(c.resolution_action, '') IN ('{READ}', '{READ_AND_GONE_ON}') AS is_read, \
                        t.acted_at, t.wo_id, \
                        COALESCE(w.code, '') AS wo_code, COALESCE(w.title, '') AS wo_title, s.code AS status, \
                        w.primary_responsible_id AS assignee_id, \
                        COALESCE(NULLIF(TRIM(u.display_name), ''), u.username) AS assignee, tm.name AS team, \
                        COALESCE(c.resolution_action, '') <> '{READ_AND_GONE_ON}' \
                        AND NOT EXISTS (SELECT 1 FROM wo_state_transition_log n \
                                     WHERE n.wo_id = t.wo_id AND n.id > t.id AND n.actor_id = t.actor_id \
                                       AND (n.action = 'start' OR (n.action = 'resume' \
                                         AND (c.conflict_type <> '{START_REFUSED}' \
                                           OR julianday(n.acted_at) > julianday(c.created_at))))) \
                        AND NOT EXISTS (SELECT 1 FROM sync_conflicts d \
                                          JOIN wo_state_transition_log n ON n.entity_sync_id = d.entity_sync_id \
                                         WHERE d.entity_type = 'wo_state_transition_log' \
                                           AND d.conflict_type IN {NOTICES_SQL} \
                                           AND n.wo_id = t.wo_id AND n.id > t.id AND n.actor_id = t.actor_id) \
                          AS is_current, \
                        (SELECT l.started_at FROM work_order_interveners l \
                          WHERE l.work_order_id = t.wo_id AND l.intervener_id = t.actor_id \
                            AND l.started_at IS NOT NULL AND l.ended_at IS NULL \
                            AND julianday(l.started_at) <= julianday(c.created_at) \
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
        RESUME_REFUSED => RefusedAction::Resume,
        _ => RefusedAction::Start,
    };
    let status: String = row.try_get("", "status").map_err(sync_err)?;
    let situation = match action {
        RefusedAction::Start | RefusedAction::Resume => {
            Some(situation_of(db, map, user_id, wo_id, &status, action).await?)
        }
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
    let finished = match field(&mine, "status_sync_id") {
        Some(status_sync) => status_code(db, status_sync).await?.as_deref() == Some("completed"),
        None => false,
    };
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
        order_ready: status == "ready",
        finished: situation.is_some() && finished,
        assigned_to,
        time_open_since: text("time_open_since")?,
        conclusion: only_here("conclusion"),
        root_cause: only_here("root_cause_summary"),
        corrective_action: only_here("corrective_action_summary"),
        no_parts_used: flag(&mine, "parts_actuals_confirmed") && !flag(&server, "parts_actuals_confirmed"),
    })
}

/// In this order: cancelled or closed; no longer carried out by this person; in progress after a
/// refused resume; ready, or on hold after a refused resume; anything else.
async fn situation_of(
    db: &impl ConnectionTrait,
    map: &AccessMap,
    user_id: i64,
    wo_id: i64,
    status: &str,
    refused: RefusedAction,
) -> AppResult<Situation> {
    if matches!(status, "cancelled" | "closed") {
        return Ok(Situation::NotReady);
    }
    let allowed = crate::wo::execution_actor::check_execution_on_wo(db, map, user_id, OT_EDIT, wo_id).await;
    if execution_actor_sync::refused(allowed)?.is_some() {
        return Ok(Situation::Reassigned);
    }
    if status == "in_progress" && refused == RefusedAction::Resume {
        return Ok(Situation::UnderWay);
    }
    let again = status == "ready" || (status == "on_hold" && refused == RefusedAction::Resume);
    Ok(if again {
        Situation::StillYours
    } else {
        Situation::NotReady
    })
}

/// "Understood": `user_id` has read their own notice `id`. The notice and what it keeps stay. `map`:
/// their rights now, as for [`notices_of`].
pub async fn mark_read(db: &DatabaseConnection, map: &AccessMap, user_id: i64, id: i64) -> AppResult<()> {
    let under_way = notices_of(db, map, user_id)
        .await?
        .iter()
        .any(|n| n.id == id && n.situation == Some(Situation::UnderWay));
    let read = if under_way { READ_AND_GONE_ON } else { READ };
    let updated = db
        .execute(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            format!(
                "UPDATE sync_conflicts \
                    SET resolution_action = '{read}', resolved_by_id = ?1, \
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

/// Two times less than two seconds apart are the same time (`julianday` days).
const SAME_TIME_DAYS: &str = "0.0000232";

/// What one [`review_sweep`] did.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct ReviewSweepReport {
    pub raised: u32,
    pub closed: u64,
    pub failures: u32,
}

/// Raises for review every received start and resume that its order does not hold (module
/// documentation), once per order and person: a later one only once the earlier review is closed.
/// After a complete pull only. Best effort; a failure is logged and retried by the next pull.
pub async fn review_sweep(db: &DatabaseConnection) -> ReviewSweepReport {
    let mut report = ReviewSweepReport::default();
    match close_accepted(db).await {
        Ok(closed) => report.closed = closed,
        Err(err) => {
            report.failures += 1;
            tracing::error!(target: "maintafox::sync", error = %err, "reviews of accepted starts not closed");
        }
    }
    let refused = match not_accepted(db).await {
        Ok(refused) => refused,
        Err(err) => {
            report.failures += 1;
            tracing::error!(target: "maintafox::sync", error = %err, "starts and resumes not accepted not read");
            return report;
        }
    };
    let mut raised = std::collections::HashSet::new();
    for (sync_id, wo_id, actor_id) in refused {
        // The earliest one speaks for the others of the same person on the same order.
        if !raised.insert((wo_id, actor_id)) {
            continue;
        }
        match execution_actor_sync::review_not_accepted(db, &sync_id).await {
            Ok(true) => report.raised += 1,
            Ok(false) => {}
            Err(err) => {
                report.failures += 1;
                tracing::error!(
                    target: "maintafox::sync",
                    work_order_id = wo_id,
                    error = %err,
                    "start or resume not accepted not raised for review; retried after the next pull"
                );
            }
        }
    }
    report
}

/// The received starts and resumes their order does not hold and that no review covers yet, the
/// earliest first: `(history row, order, person)`.
///
/// **A start.** Never reopened, an order has one start and keeps its time (`actual_start`,
/// `wo::execution`): any other start was refused. Reopened, it keeps the time of its first start: a
/// start is refused when the received order never took it into account (`HISTORY_AHEAD`) and the order
/// is not started, or was started before it.
///
/// **A resume** has no time of its own on the order, but its order is dated with it, and the device
/// that made it sends the order first: accepted, a version of the order at least as recent was received
/// here. Without one it was refused. With one, dated otherwise, someone changed the order after the
/// resume: it was refused when the history shows that the work was not under way after it (taken up
/// again without a stop in between by a change the order holds, or nothing after it and the order is
/// not under way). A resume followed by a stop, or of an order under way, is then not raised: it
/// cannot be told from an accepted one. A resume before the order's start was made after a
/// refused start, which says it.
///
/// One older than the last reopening is past. One refused here for its author (`HISTORY_REFUSED`) has
/// its own conflict. The history of a first join (`snapshot-`) is as the plant holds it. Of the changes
/// of one person on one order received together, one review speaks for all.
async fn not_accepted(db: &DatabaseConnection) -> AppResult<Vec<(String, i64, i64)>> {
    let not_the_start = format!("ABS(julianday(t.acted_at) - julianday(w.actual_start)) > {SAME_TIME_DAYS}");
    let received = "i.entity_type = 'wo_state_transition_log' AND i.entity_sync_id = t.entity_sync_id \
                    AND i.apply_status = 'applied'";
    let start = format!(
        "t.action = 'start' \
         AND ((COALESCE(w.reopen_count, 0) = 0 AND (w.actual_start IS NULL OR {not_the_start})) \
           OR (COALESCE(w.reopen_count, 0) > 0 AND {not_the_start} \
               AND EXISTS (SELECT 1 FROM sync_inbox i WHERE {received} AND i.rejection_code = '{HISTORY_AHEAD}') \
               AND (s.code IN ('draft', 'planning', 'ready', 'cancelled') \
                 OR EXISTS (SELECT 1 FROM wo_state_transition_log o \
                             WHERE o.wo_id = t.wo_id AND o.id <> t.id AND o.action = 'start' \
                               AND julianday(o.acted_at) < julianday(t.acted_at) \
                               AND NOT EXISTS (SELECT 1 FROM wo_state_transition_log r \
                                                WHERE r.wo_id = t.wo_id AND r.action = 'reopen' \
                                                  AND julianday(r.acted_at) >= julianday(o.acted_at))))))"
    );
    // The versions of the order received here, dated from the change `row`.
    let versions = |row: &str| {
        format!(
            "SELECT julianday(json_extract(v.payload_json, '$.updated_at')) - julianday({row}.acted_at) AS later \
               FROM sync_inbox v \
              WHERE v.entity_type = 'work_orders' AND v.entity_sync_id = w.entity_sync_id"
        )
    };
    let held = |row: &str| {
        format!(
            "EXISTS (SELECT 1 FROM ({}) WHERE ABS(later) <= {SAME_TIME_DAYS})",
            versions(row)
        )
    };
    // What the history says of the work after the resume.
    let next = format!(
        "SELECT CASE WHEN n.from_status = 'in_progress' THEN 'stopped' ELSE 'again' END \
           FROM wo_state_transition_log n \
          WHERE n.wo_id = t.wo_id AND n.id <> t.id \
            AND (n.from_status = 'in_progress' OR (n.to_status = 'in_progress' AND {held_next})) \
            AND (julianday(n.acted_at) > julianday(t.acted_at) \
              OR (julianday(n.acted_at) = julianday(t.acted_at) AND n.id > t.id)) \
          ORDER BY julianday(n.acted_at), n.id LIMIT 1",
        held_next = held("n")
    );
    let resume = format!(
        "t.action = 'resume' AND julianday(t.acted_at) >= julianday(w.actual_start) \
         AND (NOT EXISTS (SELECT 1 FROM ({versions}) WHERE later >= -{SAME_TIME_DAYS}) \
           OR (NOT {held} \
               AND CASE COALESCE(({next}), 'nothing') WHEN 'stopped' THEN 0 WHEN 'again' THEN 1 \
                        ELSE s.code NOT IN ('in_progress', 'completed', 'closed') END))",
        versions = versions("t"),
        held = held("t"),
    );
    let sql = format!(
        "SELECT t.entity_sync_id AS sync_id, t.wo_id, t.actor_id \
           FROM wo_state_transition_log t \
           JOIN work_orders w ON w.id = t.wo_id \
           JOIN work_order_statuses s ON s.id = w.status_id \
          WHERE t.action IN ('start', 'resume') AND t.to_status = 'in_progress' \
            AND t.actor_id IS NOT NULL AND t.acted_at IS NOT NULL \
            AND EXISTS (SELECT 1 FROM sync_inbox i WHERE {received} \
                           AND i.server_batch_id NOT LIKE '{snapshot}%') \
            AND (({start}) OR ({resume})) \
            AND NOT EXISTS (SELECT 1 FROM wo_state_transition_log r \
                             WHERE r.wo_id = t.wo_id AND r.action = 'reopen' \
                               AND julianday(r.acted_at) >= julianday(t.acted_at)) \
            AND NOT EXISTS (SELECT 1 FROM sync_inbox i WHERE {received} AND i.rejection_code = '{HISTORY_REFUSED}') \
            AND NOT EXISTS (SELECT 1 FROM sync_inbox i WHERE i.entity_type = 'work_orders' \
                               AND i.entity_sync_id = w.entity_sync_id \
                               AND i.apply_status IN ('pending', 'deferred')) \
            AND NOT EXISTS (SELECT 1 FROM sync_conflicts c WHERE c.entity_type = 'work_orders' \
                               AND c.entity_sync_id = w.entity_sync_id AND c.status IN {OPEN_SQL}) \
            AND NOT EXISTS (SELECT 1 FROM sync_conflicts c \
                              JOIN wo_state_transition_log h ON h.entity_sync_id = c.entity_sync_id \
                             WHERE c.entity_type = 'wo_state_transition_log' \
                               AND c.conflict_type IN ('{START_NOT_ACCEPTED}', '{RESUME_NOT_ACCEPTED}') \
                               AND h.wo_id = t.wo_id AND h.actor_id = t.actor_id \
                               AND (h.id = t.id \
                                 OR c.created_at >= (SELECT MIN(i.created_at) FROM sync_inbox i WHERE {received}) \
                                 OR (h.action = t.action AND (c.status IN {OPEN_SQL} \
                                   OR c.resolved_at >= (SELECT MIN(i.created_at) FROM sync_inbox i \
                                                         WHERE {received}))))) \
          ORDER BY julianday(t.acted_at), t.id",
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

/// Closes the reviews whose start or resume the order holds after all (its phone sent the order again).
async fn close_accepted(db: &DatabaseConnection) -> AppResult<u64> {
    let closed = db
        .execute(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            format!(
                "UPDATE sync_conflicts SET status = 'resolved_remote', resolution_action = ?, \
                        resolved_at = strftime('%Y-%m-%dT%H:%M:%SZ','now'), row_version = row_version + 1, \
                        updated_at = strftime('%Y-%m-%dT%H:%M:%SZ','now') \
                  WHERE entity_type = 'wo_state_transition_log' AND conflict_type IN (?, ?) AND status IN {OPEN_SQL} \
                    AND EXISTS (SELECT 1 FROM wo_state_transition_log t JOIN work_orders w ON w.id = t.wo_id \
                                 WHERE t.entity_sync_id = sync_conflicts.entity_sync_id \
                                   AND ((t.action = 'start' AND COALESCE(w.reopen_count, 0) = 0 \
                                         AND ABS(julianday(t.acted_at) - julianday(w.actual_start)) <= {SAME_TIME_DAYS}) \
                                     OR (t.action = 'resume' AND EXISTS (SELECT 1 FROM sync_inbox v \
                                          WHERE v.entity_type = 'work_orders' AND v.entity_sync_id = w.entity_sync_id \
                                            AND ABS(julianday(json_extract(v.payload_json, '$.updated_at')) \
                                                    - julianday(t.acted_at)) <= {SAME_TIME_DAYS}))))"
            ),
            [
                START_ACCEPTED.into(),
                START_NOT_ACCEPTED.into(),
                RESUME_NOT_ACCEPTED.into(),
            ],
        ))
        .await?;
    Ok(closed.rows_affected())
}
