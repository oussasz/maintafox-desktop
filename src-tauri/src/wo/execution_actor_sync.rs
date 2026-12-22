//! Work-order execution changes received by synchronisation, re-checked against who made them
//! (L5-08c, `sync::apply_hooks`).
//!
//! On the PC where it is made, an execution action of a work order needs its right at the work
//! order's site (`ot.edit`, `ot.close` for the close) and its author must carry the work order out
//! (`wo::execution_actor`: its assignee, a member of its team, its planner, or an `ot.approve` holder
//! at its site). A person whose right or assignment was withdrawn on another PC can still act on a
//! PC that has not received the withdrawal. On arrival, the same rule is judged again, **with the
//! rights the author holds here now** (`auth::scope::access_map_now`, the map the local commands
//! use; an account disabled or deleted here holds none) and the work order as written here:
//! - **a status change** (start, hold or pause, resume, "Terminé", close, cancellation), after the
//!   work order and its group are written ([`judge_received_transition`], after
//!   `wo::closeout_sync::judge_closeout`): its author is the person of the status-history row of
//!   the change (`wo_state_transition_log.actor_id`, the transition into the work order's status
//!   now among the rows this change brings, whatever the time it records; see "Order of arrival").
//!   The rule is the
//!   command's: `wo::execution_actor::check_execution_on_wo` (`ot.close` for the close, `ot.edit`
//!   otherwise), `check_cancel_from` for a cancellation (the creator of a draft cancels it, judged
//!   on the status it was cancelled from), `wo::access::check_depannage_at` for the start a
//!   dépannage makes at its creation (`wo::depannage::AUTO_REASON_CODE`, the work order new here;
//!   received on a work order held here, that start keeps the actor rule). A hold the application
//!   makes for a permit (suspended, ended elsewhere, expired: the fixed delay reasons of
//!   `wo::execution`) stops the work and is not judged. Reopening and planning are outside the rule.
//! - **a task result** (a result new or changed, `work_order_tasks`), before it is written
//!   ([`inbound_task_result_check`]): its author is `completed_by`, judged with `ot.edit` and the
//!   actor rule on its work order.
//!
//! Refused: a `WO_EXECUTION_UNAUTHORISED` sync conflict (the work order's whole group, or the task,
//! is rolled back; "take theirs" judges it again), for a person to decide in the Sync centre. A
//! history row that names nobody for a change a person makes: `WO_EXECUTION_AUTHOR_UNKNOWN` (fail
//! closed). An author not applied here yet, or whose rights are still waiting in the inbox: the row
//! waits. A change whose author is not here at all (its history row not received: rows recorded
//! before the status history travelled, a page split; or a task result without its author)
//! is applied and recorded in the audit trail (`WO_EXECUTION_AUTHOR_NOT_RECEIVED`), never silently.
//! That audit stays on the PC that applied the change (`sync::row_spec`, audit row filter): only
//! its chain stub travels, so it never waits on another PC for a work order deleted there.
//! Snapshot history of a first join is not judged (`CloseoutEntry::judged`).
//!
//! **Order of arrival.** The status history is applied before the work orders (`sync::registry`,
//! apply priority: it has no parent), so on a work order held here the history row of a change is
//! normally written before the change itself, in its own transaction, and may be so long before (the
//! work order waits for a permit, is refused, or comes with a later page). Such a row keeps
//! [`HISTORY_AHEAD`] on its applied inbox row ([`history_ahead`], `sync::materialize`) until a
//! status change applied here takes it into account: it counts among the rows of that change. A row
//! already taken into account never speaks for a later change. A history row received **after** its
//! change (that change was applied and recorded as above) is judged when it arrives
//! ([`judge_late_history`]): allowed, a second audit says so (`WO_EXECUTION_AUTHOR_RECEIVED_LATE`,
//! kept on this PC too); refused, a `WO_EXECUTION_UNAUTHORISED_APPLIED` conflict is raised for
//! review, the work order left as it is (undoing work recorded since is a person's decision).
//!
//! The lines and close-out details of a work order (parts, tools, downtime, labour, failure coding,
//! root cause) are judged with the same author rule by `wo::lines_sync_check` (migration 309).

use sea_orm::{ConnectionTrait, DbBackend, Statement};
use serde_json::json;

use crate::auth::scope::AccessMap;
use crate::errors::{AppError, AppResult};
use crate::permit::sync_check::{conflict, field, local_id, local_user, local_wire, overlay, wait, Payload};
use crate::rbac::permissions::{OT_APPROVE, OT_CLOSE, OT_EDIT};
use crate::settings::site::InboundVerdict;
use crate::sync::materialize::ApplyOutcome;
use crate::wo::closeout_sync::CloseoutEntry;

/// Conflict codes (shown in the sync centre, `sync.conflictKind`).
pub(crate) mod codes {
    /// The author does not hold the right at the work order's site here now, or does not carry it
    /// out (assignee, team, planner, approver).
    pub const UNAUTHORISED: &str = "WO_EXECUTION_UNAUTHORISED";
    /// The history row of a change a person makes names nobody.
    pub const AUTHOR_UNKNOWN: &str = "WO_EXECUTION_AUTHOR_UNKNOWN";
    /// The history row of a change already applied here arrived after it, and its author is refused:
    /// for review only (`sync::queries`, review-only conflicts).
    pub const UNAUTHORISED_APPLIED: &str = "WO_EXECUTION_UNAUTHORISED_APPLIED";
}

/// Audit code of an execution change applied without its author here (see the module rule).
pub(crate) const AUTHOR_NOT_RECEIVED: &str = "WO_EXECUTION_AUTHOR_NOT_RECEIVED";

/// Audit code of a change recorded as [`AUTHOR_NOT_RECEIVED`] whose history row arrived later and
/// passed the rule.
pub(crate) const AUTHOR_RECEIVED_LATE: &str = "WO_EXECUTION_AUTHOR_RECEIVED_LATE";

/// Code kept on the applied inbox row of a history row written before the status change it belongs
/// to (see the module rule), until that change is applied here.
pub(crate) const HISTORY_AHEAD: &str = "HISTORY_AHEAD_OF_WORK_ORDER";

/// `reason` of the [`AUTHOR_NOT_RECEIVED`] audit of a status change without its history row.
const TRANSITION_NOT_RECEIVED: &str = "transition_not_received";

/// The fields of a task's result (as `wo::closeout_sync`).
const TASK_RESULT_KEYS: &[&str] = &["is_completed", "result_code", "completed_at", "completed_by_sync_id"];

fn sync_err(e: impl std::fmt::Display) -> AppError {
    AppError::SyncError(format!("execution re-check of a received row: {e}"))
}

/// The status history of work order `wo_sync` held here: the highest local id of its rows (0: none;
/// read before a received change is written, so the rows this apply writes have higher ids).
pub(crate) async fn held_transition_max_id(conn: &impl ConnectionTrait, wo_sync: &str) -> AppResult<i64> {
    let row = conn
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT COALESCE(MAX(t.id), 0) AS max_id \
               FROM work_orders w JOIN wo_state_transition_log t ON t.wo_id = w.id \
              WHERE w.entity_sync_id = ?",
            [wo_sync.into()],
        ))
        .await?;
    match row {
        Some(row) => row.try_get("", "max_id").map_err(sync_err),
        None => Ok(0),
    }
}

/// What a change asks of its author.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Rule {
    /// `check_execution_on_wo` with this right.
    Execution(&'static str),
    /// `check_cancel_from` (`ot.edit`).
    Cancel,
    /// The start a dépannage makes at its creation (`check_depannage_at`).
    DepannageStart,
    /// This right at the work order's site only (`wo::access::check_on_wo`): a planning change of a
    /// line, or the failure coding completed after the close (`wo::lines_sync_check`).
    OnWo(&'static str),
    /// Labour (`ot.edit` at the site, then `wo::execution_actor::check_labor_for`: someone who does
    /// not carry the work order out books their own hours only), for the login and the register
    /// card the entry is for.
    Labor {
        booked_user: Option<i64>,
        booked_personnel: Option<i64>,
    },
}

/// The rule of a status-history row (`None`: not an execution action, or a hold made for a permit).
/// `new_here`: the work order did not exist here before this apply (the dépannage start made at its
/// creation comes only with the work order itself).
fn rule_of(action: &str, reason_code: Option<&str>, is_depannage: bool, new_here: bool) -> Option<Rule> {
    match action {
        "start" if new_here && is_depannage && reason_code == Some(crate::wo::depannage::AUTO_REASON_CODE) => {
            Some(Rule::DepannageStart)
        }
        "hold"
            if reason_code.is_some_and(|r| {
                [
                    crate::wo::execution::PERMIT_SUSPENDED_DELAY_REASON,
                    crate::wo::execution::PERMIT_ENDED_DELAY_REASON,
                    crate::wo::execution::PERMIT_EXPIRED_DELAY_REASON,
                ]
                .contains(&r)
            }) =>
        {
            None
        }
        "start" | "hold" | "resume" | "complete" => Some(Rule::Execution(OT_EDIT)),
        "close" => Some(Rule::Execution(OT_CLOSE)),
        "cancel" => Some(Rule::Cancel),
        _ => None,
    }
}

fn permission_of(rule: Rule) -> &'static str {
    match rule {
        Rule::Execution(p) | Rule::OnWo(p) => p,
        Rule::Cancel | Rule::DepannageStart | Rule::Labor { .. } => OT_EDIT,
    }
}

/// A refusal of the rule (`Some`: why), the database errors passed on.
fn refused(result: AppResult<()>) -> AppResult<Option<String>> {
    match result {
        Ok(()) => Ok(None),
        Err(
            e @ (AppError::PermissionDenied(_)
            | AppError::Permission { .. }
            | AppError::ValidationFailed(_)
            | AppError::OrgValidationFailed(_)),
        ) => Ok(Some(e.to_string())),
        Err(other) => Err(other),
    }
}

/// How a received execution change is judged.
pub(crate) enum Judgement {
    Allowed,
    /// The author or their rights are still arriving.
    Wait(String),
    Refused(String),
}

/// `author` (local id), judged with the rights held here now on work order `wo_id` as written here.
pub(crate) async fn judge_author(
    conn: &impl ConnectionTrait,
    author: i64,
    wo_id: i64,
    rule: Rule,
    from_status: Option<&str>,
) -> AppResult<Judgement> {
    let account = conn
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT entity_sync_id, COALESCE(is_active, 0) AS active, deleted_at, \
                    COALESCE(NULLIF(TRIM(display_name), ''), username) AS name \
               FROM user_accounts WHERE id = ?",
            [author.into()],
        ))
        .await?;
    let Some(account) = account else {
        return Ok(Judgement::Refused(format!(
            "its author (n° {author}) is not an account here"
        )));
    };
    let author_sync: Option<String> = account.try_get("", "entity_sync_id").map_err(sync_err)?;
    let name: Option<String> = account.try_get("", "name").map_err(sync_err)?;
    let name = name.unwrap_or_else(|| format!("n° {author}"));
    let active: i64 = account.try_get("", "active").map_err(sync_err)?;
    let deleted: Option<String> = account.try_get("", "deleted_at").map_err(sync_err)?;
    // An account disabled or deleted here holds no right now.
    if active == 0 || deleted.is_some() {
        return Ok(Judgement::Refused(format!(
            "its author {name} has no active account here now"
        )));
    }
    let Ok(user) = i32::try_from(author) else {
        return Ok(Judgement::Refused(format!(
            "its author {name} is not a valid account here"
        )));
    };
    let map: AccessMap = crate::auth::scope::access_map_now(conn, user).await?;
    let permission = permission_of(rule);
    let outcome = match rule {
        Rule::Execution(p) => crate::wo::execution_actor::check_execution_on_wo(conn, &map, author, p, wo_id).await,
        Rule::Cancel => {
            crate::wo::execution_actor::check_cancel_from(
                conn,
                &map,
                author,
                OT_EDIT,
                wo_id,
                from_status.unwrap_or_default(),
            )
            .await
        }
        Rule::DepannageStart => depannage_start(conn, &map, author, wo_id).await,
        Rule::OnWo(p) => crate::wo::access::check_on_wo(conn, &map, p, wo_id).await.map(|_| ()),
        Rule::Labor {
            booked_user,
            booked_personnel,
        } => match crate::wo::access::check_on_wo(conn, &map, OT_EDIT, wo_id).await {
            Ok(_) => {
                crate::wo::execution_actor::check_labor_for(conn, &map, author, wo_id, booked_user, booked_personnel)
                    .await
            }
            Err(e) => Err(e),
        },
    };
    let Some(why) = refused(outcome)? else {
        return Ok(Judgement::Allowed);
    };
    // Rights still waiting in the inbox (a role given before the change, not applied yet).
    if let Some(sync) = author_sync.as_deref() {
        for p in [permission, OT_APPROVE] {
            if crate::permit::sync_check::rights_may_still_arrive(conn, sync, p).await? {
                return Ok(Judgement::Wait(format!(
                    "the rights of its author {name} are still arriving"
                )));
            }
        }
    }
    Ok(Judgement::Refused(format!("its author {name}: {why}")))
}

/// The dépannage rule (`wo::access::check_depannage_at`) on the work order as written: created and
/// started by `author`, assigned to someone else only with `ot.emergency_assign`.
async fn depannage_start(conn: &impl ConnectionTrait, map: &AccessMap, author: i64, wo_id: i64) -> AppResult<()> {
    let row = conn
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT entity_id, equipment_id, primary_responsible_id FROM work_orders WHERE id = ?",
            [wo_id.into()],
        ))
        .await?
        .ok_or_else(|| sync_err("work order vanished after its apply"))?;
    let entity: Option<i64> = row.try_get("", "entity_id").map_err(sync_err)?;
    let equipment: Option<i64> = row.try_get("", "equipment_id").map_err(sync_err)?;
    let assignee: Option<i64> = row.try_get("", "primary_responsible_id").map_err(sync_err)?;
    let to_other = assignee.is_some_and(|a| a > 0 && a != author);
    crate::wo::access::check_depannage_at(conn, map, entity, equipment, to_other).await
}

/// Records an execution change applied without its author here (see the module rule).
pub(crate) async fn record_author_not_received(
    conn: &impl ConnectionTrait,
    target_type: &str,
    target_id: i64,
    details: serde_json::Value,
) -> AppResult<()> {
    tracing::warn!(target_type, target_id, %details, "received execution change applied without its author here");
    record(conn, AUTHOR_NOT_RECEIVED, target_type, target_id, details).await
}

async fn record(
    conn: &impl ConnectionTrait,
    action_code: &str,
    target_type: &str,
    target_id: i64,
    details: serde_json::Value,
) -> AppResult<()> {
    crate::audit::writer::write_audit_event_in(
        conn,
        crate::audit::writer::AuditEventInput {
            action_code: action_code.to_string(),
            target_type: Some(target_type.to_string()),
            target_id: Some(target_id.to_string()),
            actor_id: None,
            auth_context: "system".to_string(),
            result: "success".to_string(),
            before_hash: None,
            after_hash: None,
            retention_class: "security".to_string(),
            details_json: Some(details),
        },
    )
    .await?;
    Ok(())
}

/// A received status change of a work order, after it and its group were written (same
/// transaction): its author judged with the rights held here now (see the module rule). `Some` (a
/// conflict, or a wait) rolls everything back.
pub(crate) async fn judge_received_transition(
    conn: &impl ConnectionTrait,
    entry: &CloseoutEntry,
) -> AppResult<Option<ApplyOutcome>> {
    if !entry.judged {
        return Ok(None);
    }
    let Some(row) = conn
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT w.id, w.code, COALESCE(w.is_depannage, 0) AS is_depannage, w.updated_at, s.code AS status \
               FROM work_orders w JOIN work_order_statuses s ON s.id = w.status_id \
              WHERE w.entity_sync_id = ?",
            [entry.wo_sync_id.as_str().into()],
        ))
        .await?
    else {
        return Ok(None);
    };
    let wo_id: i64 = row.try_get("", "id").map_err(sync_err)?;
    let code: Option<String> = row.try_get("", "code").map_err(sync_err)?;
    let code = code.unwrap_or_else(|| entry.wo_sync_id.clone());
    let is_depannage: i64 = row.try_get("", "is_depannage").map_err(sync_err)?;
    let status: String = row.try_get("", "status").map_err(sync_err)?;
    let updated_at: Option<String> = row.try_get("", "updated_at").map_err(sync_err)?;
    if entry.previous_status.as_deref() == Some(status.as_str()) && !matches!(status.as_str(), "completed" | "closed") {
        return Ok(None);
    }
    let transition = transition_of_change(conn, entry, wo_id, &status, updated_at.as_deref()).await?;
    let transition = match transition {
        Some(t) => t,
        None => {
            // Its history row is not here (see the module rule): applied, recorded.
            record_author_not_received(
                conn,
                "work_order",
                wo_id,
                json!({
                    "work_order_sync_id": entry.wo_sync_id,
                    "status": status,
                    "previous_status": entry.previous_status,
                    "reason": TRANSITION_NOT_RECEIVED,
                    "work_order_updated_at": updated_at,
                }),
            )
            .await?;
            return Ok(None);
        }
    };
    // Taken into account by this change: kept only if it is (a refusal or a wait rolls it back).
    let transition_id: i64 = transition.try_get("", "id").map_err(sync_err)?;
    account_for_history(conn, wo_id, transition_id).await?;
    let action: String = transition.try_get("", "action").map_err(sync_err)?;
    let reason: Option<String> = transition.try_get("", "reason_code").map_err(sync_err)?;
    let Some(rule) = rule_of(
        &action,
        reason.as_deref(),
        is_depannage != 0,
        entry.previous_status.is_none(),
    ) else {
        return Ok(None);
    };
    let from_status: Option<String> = transition.try_get("", "from_status").map_err(sync_err)?;
    let acted_at: Option<String> = transition.try_get("", "acted_at").map_err(sync_err)?;
    let what = format!(
        "work order {code}: '{action}' to '{status}' made on {}",
        acted_at.as_deref().unwrap_or("?")
    );
    let Some(author) = transition.try_get::<Option<i64>>("", "actor_id").map_err(sync_err)? else {
        return Ok(Some(ApplyOutcome::Conflict {
            code: codes::AUTHOR_UNKNOWN.into(),
            message: format!("{what}: its status history does not say who made it"),
        }));
    };
    Ok(
        match judge_author(conn, author, wo_id, rule, from_status.as_deref()).await? {
            Judgement::Allowed => None,
            Judgement::Wait(why) => crate::sync::grant_check::wait(format!("{what}: {why}")),
            Judgement::Refused(why) => Some(ApplyOutcome::Conflict {
                code: codes::UNAUTHORISED.into(),
                message: format!("{what}, refused here: {why}"),
            }),
        },
    )
}

/// The history row of a received change of work order `wo_id` into `status` (its row dated
/// `updated_at`), the latest by its time (a backdated one is judged too), among:
/// - the rows written by this apply, with the change;
/// - the rows received before it and not taken into account yet ([`HISTORY_AHEAD`]), unless the
///   history says that status was left again since (a row leaving it, no later than this version
///   of the work order). One dated after this version belongs to another change: taken last.
///
/// A row held here before and already taken into account belongs to an earlier change.
async fn transition_of_change(
    conn: &impl ConnectionTrait,
    entry: &CloseoutEntry,
    wo_id: i64,
    status: &str,
    updated_at: Option<&str>,
) -> AppResult<Option<sea_orm::QueryResult>> {
    Ok(conn
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT t.id, t.action, t.from_status, t.actor_id, t.reason_code, t.acted_at \
               FROM wo_state_transition_log t \
              WHERE t.wo_id = ?1 AND t.to_status = ?2 \
                AND (t.id > ?3 \
                     OR (EXISTS (SELECT 1 FROM sync_inbox i \
                                  WHERE i.entity_type = 'wo_state_transition_log' \
                                    AND i.entity_sync_id = t.entity_sync_id \
                                    AND i.apply_status = 'applied' AND i.rejection_code = ?4) \
                         AND NOT EXISTS (SELECT 1 FROM wo_state_transition_log n \
                                          WHERE n.wo_id = t.wo_id AND n.id > t.id AND n.from_status = t.to_status \
                                            AND COALESCE(julianday(n.acted_at) <= julianday(?5), 1)))) \
              ORDER BY CASE WHEN t.id > ?3 THEN 0 \
                            ELSE COALESCE(julianday(t.acted_at) > julianday(?5), 0) END, \
                       julianday(t.acted_at) DESC, t.id DESC LIMIT 1",
            [
                wo_id.into(),
                status.into(),
                entry.held_transition_max_id.into(),
                HISTORY_AHEAD.into(),
                updated_at.map(str::to_string).into(),
            ],
        ))
        .await?)
}

/// The history rows of work order `wo_id` up to `transition_id` are taken into account by the change
/// applied here: they no longer speak for a later one.
async fn account_for_history(conn: &impl ConnectionTrait, wo_id: i64, transition_id: i64) -> AppResult<()> {
    conn.execute(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        "UPDATE sync_inbox SET rejection_code = NULL, rejection_message = NULL \
          WHERE entity_type = 'wo_state_transition_log' AND apply_status = 'applied' AND rejection_code = ? \
            AND entity_sync_id IN (SELECT entity_sync_id FROM wo_state_transition_log WHERE wo_id = ? AND id <= ?)",
        [HISTORY_AHEAD.into(), wo_id.into(), transition_id.into()],
    ))
    .await?;
    Ok(())
}

/// A received history row as written here, with its work order.
struct HistoryRow {
    id: i64,
    wo_id: i64,
    wo_sync_id: String,
    wo_code: String,
    wo_status: String,
    is_depannage: bool,
    action: String,
    from_status: Option<String>,
    to_status: String,
    actor_id: Option<i64>,
    reason_code: Option<String>,
    acted_at: Option<String>,
}

async fn history_row(conn: &impl ConnectionTrait, sync_id: &str) -> AppResult<Option<HistoryRow>> {
    let row = conn
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT t.id, t.wo_id, t.action, t.from_status, t.to_status, t.actor_id, t.reason_code, t.acted_at, \
                    w.entity_sync_id AS wo_sync_id, COALESCE(w.code, w.entity_sync_id) AS wo_code, \
                    COALESCE(w.is_depannage, 0) AS is_depannage, s.code AS wo_status \
               FROM wo_state_transition_log t \
               JOIN work_orders w ON w.id = t.wo_id \
               JOIN work_order_statuses s ON s.id = w.status_id \
              WHERE t.entity_sync_id = ? AND w.entity_sync_id IS NOT NULL",
            [sync_id.into()],
        ))
        .await?;
    let Some(r) = row else {
        return Ok(None);
    };
    Ok(Some(HistoryRow {
        id: r.try_get("", "id").map_err(sync_err)?,
        wo_id: r.try_get("", "wo_id").map_err(sync_err)?,
        wo_sync_id: r.try_get("", "wo_sync_id").map_err(sync_err)?,
        wo_code: r.try_get("", "wo_code").map_err(sync_err)?,
        wo_status: r.try_get("", "wo_status").map_err(sync_err)?,
        is_depannage: r.try_get::<i64>("", "is_depannage").map_err(sync_err)? != 0,
        action: r.try_get("", "action").map_err(sync_err)?,
        from_status: r.try_get("", "from_status").map_err(sync_err)?,
        to_status: r.try_get("", "to_status").map_err(sync_err)?,
        actor_id: r.try_get("", "actor_id").map_err(sync_err)?,
        reason_code: r.try_get("", "reason_code").map_err(sync_err)?,
        acted_at: r.try_get("", "acted_at").map_err(sync_err)?,
    }))
}

/// A status change applied here without its history row ([`AUTHOR_NOT_RECEIVED`]).
struct UnauthoredChange {
    audit_id: i64,
    /// The work order was new here with that change.
    new_here: bool,
}

/// The change recorded as applied without its history row that `row` belongs to: the first one of
/// its work order into the same status whose received version is not older than the row. A record
/// written before this version did not keep that time: it is not matched.
async fn unauthored_change_of(conn: &impl ConnectionTrait, row: &HistoryRow) -> AppResult<Option<UnauthoredChange>> {
    use crate::settings::site::instant;
    let Some(acted_at) = row.acted_at.as_deref().and_then(instant) else {
        return Ok(None);
    };
    let records = conn
        .query_all(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT id, details_json FROM audit_events \
              WHERE target_type = 'work_order' AND target_id = ? AND action_code = ? ORDER BY id",
            [row.wo_id.to_string().into(), AUTHOR_NOT_RECEIVED.into()],
        ))
        .await?;
    for r in &records {
        let details: Option<String> = r.try_get("", "details_json").map_err(sync_err)?;
        let Some(details) = details.and_then(|d| serde_json::from_str::<serde_json::Value>(&d).ok()) else {
            continue;
        };
        let says = |key: &str| details.get(key).and_then(serde_json::Value::as_str);
        if says("reason") == Some(TRANSITION_NOT_RECEIVED)
            && says("status") == Some(row.to_status.as_str())
            && says("work_order_updated_at")
                .and_then(instant)
                .is_some_and(|received| acted_at <= received)
        {
            return Ok(Some(UnauthoredChange {
                audit_id: r.try_get("", "id").map_err(sync_err)?,
                new_here: says("previous_status").is_none(),
            }));
        }
    }
    Ok(None)
}

/// Whether the history row `sync_id`, just written by an inbox apply and new here, came before the
/// status change it belongs to (see the module rule): written on its own, not with its work order,
/// and not the late history of the status its work order already has here.
pub(crate) async fn history_ahead(conn: &impl ConnectionTrait, sync_id: &str) -> AppResult<bool> {
    let Some(row) = history_row(conn, sync_id).await? else {
        return Ok(false);
    };
    if crate::permit::sync_check::group_previous_status(&row.wo_sync_id).is_some() {
        return Ok(false);
    }
    Ok(row.wo_status != row.to_status || unauthored_change_of(conn, &row).await?.is_none())
}

/// A received history row new here, after it was written (same transaction): when the change it
/// belongs to was applied here without it, its author is judged now (see the module rule). `Some`
/// (the author's rights are still arriving) rolls it back: the row waits.
pub(crate) async fn judge_late_history(conn: &impl ConnectionTrait, sync_id: &str) -> AppResult<Option<ApplyOutcome>> {
    let Some(row) = history_row(conn, sync_id).await? else {
        return Ok(None);
    };
    let Some(change) = unauthored_change_of(conn, &row).await? else {
        return Ok(None);
    };
    let what = format!(
        "work order {}: '{}' to '{}' made on {}",
        row.wo_code,
        row.action,
        row.to_status,
        row.acted_at.as_deref().unwrap_or("?")
    );
    let judgement = match (
        rule_of(
            &row.action,
            row.reason_code.as_deref(),
            row.is_depannage,
            change.new_here,
        ),
        row.actor_id,
    ) {
        (None, _) => Judgement::Allowed,
        (Some(_), None) => Judgement::Refused("its status history does not say who made it".to_string()),
        (Some(rule), Some(author)) => judge_author(conn, author, row.wo_id, rule, row.from_status.as_deref()).await?,
    };
    match judgement {
        Judgement::Wait(why) => return Ok(crate::sync::grant_check::wait(format!("{what}: {why}"))),
        Judgement::Allowed => {
            record(
                conn,
                AUTHOR_RECEIVED_LATE,
                "work_order",
                row.wo_id,
                json!({
                    "work_order_sync_id": row.wo_sync_id,
                    "status": row.to_status,
                    "transition_sync_id": sync_id,
                    "recorded_by_audit_event": change.audit_id,
                }),
            )
            .await?;
        }
        Judgement::Refused(why) => {
            let detail = format!("{what}, already applied here before its author was known: {why}");
            tracing::warn!(work_order = %row.wo_code, transition_id = row.id, %detail, "received execution change to review");
            let work_order = local_wire(conn, "work_orders", &row.wo_sync_id).await?;
            crate::sync::queries::record_sync_conflict(
                conn,
                crate::sync::queries::NewSyncConflict {
                    source_scope: "inbound",
                    source_batch_id: None,
                    linked_outbox_id: None,
                    // Not linked to its inbox row: the row is applied, a choice on the review must
                    // not mark it otherwise (as `permit::ended_under_work`).
                    linked_inbox_id: None,
                    entity_type: "wo_state_transition_log".to_string(),
                    entity_sync_id: sync_id.to_string(),
                    operation: "upsert".to_string(),
                    conflict_type: codes::UNAUTHORISED_APPLIED.to_string(),
                    // The work order as held here: the screen names it by its number.
                    local_payload_json: work_order.map(|w| serde_json::to_string(&w)).transpose()?,
                    inbound_payload_json: None,
                    checkpoint_token: None,
                    local_row_version: None,
                    inbound_row_version: None,
                    detail_message: Some(detail),
                },
            )
            .await?;
        }
    }
    Ok(None)
}

fn result_changed(local: Option<&Payload>, row: &Payload) -> bool {
    TASK_RESULT_KEYS.iter().any(|k| {
        local.and_then(|l| l.get(*k)).unwrap_or(&serde_json::Value::Null)
            != row.get(*k).unwrap_or(&serde_json::Value::Null)
    })
}

fn completed(p: &Payload) -> bool {
    crate::sync::grant_check::truthy(p, "is_completed")
}

/// A received task whose result is new or changed: its author (`completed_by`) judged with
/// `ot.edit` and the actor rule on its work order, with the rights held here now (see the module
/// rule). Before the task is written.
pub(crate) async fn inbound_task_result_check(
    conn: &impl ConnectionTrait,
    entity_sync_id: &str,
    received: &Payload,
) -> AppResult<Option<InboundVerdict>> {
    let local = local_wire(conn, "work_order_tasks", entity_sync_id).await?;
    let row = overlay(local.as_ref(), received);
    if !completed(&row) || !result_changed(local.as_ref(), &row) {
        return Ok(None);
    }
    let Some(wo_sync) = field(&row, "work_order_sync_id").map(str::to_string) else {
        return Ok(None);
    };
    // First-join snapshot history (its work order's decision): applied as the plant holds it.
    if crate::sync::materialize::applying_snapshot_row()
        && crate::permit::sync_check::group_parent_judged(&wo_sync) == Some(false)
    {
        return Ok(None);
    }
    let Some(wo_id) = local_id(conn, "work_orders", &wo_sync).await? else {
        // Its work order is not here: the apply waits for it as for any row.
        return Ok(None);
    };
    let what = format!("task {entity_sync_id} of work order {wo_sync}: result");
    let Some(author_sync) = field(&row, "completed_by_sync_id").map(str::to_string) else {
        let task_id = local_id(conn, "work_order_tasks", entity_sync_id).await?.unwrap_or(0);
        record_author_not_received(
            conn,
            "work_order_task",
            task_id,
            json!({
                "task_sync_id": entity_sync_id,
                "work_order_sync_id": wo_sync,
                "reason": "result_author_not_received",
            }),
        )
        .await?;
        return Ok(None);
    };
    let Some(author) = local_user(conn, &author_sync).await? else {
        return wait(format!("{what}: its author {author_sync} is not applied here yet"));
    };
    match judge_author(conn, author, wo_id, Rule::Execution(OT_EDIT), None).await? {
        Judgement::Allowed => Ok(None),
        Judgement::Wait(why) => wait(format!("{what}: {why}")),
        Judgement::Refused(why) => conflict(codes::UNAUTHORISED, format!("{what}, refused here: {why}")),
    }
}

#[cfg(test)]
mod tests {
    use super::{rule_of, Rule};
    use crate::rbac::permissions::{OT_CLOSE, OT_EDIT};

    #[test]
    fn the_rule_of_each_status_change() {
        assert_eq!(rule_of("start", None, false, false), Some(Rule::Execution(OT_EDIT)));
        assert_eq!(rule_of("resume", None, false, false), Some(Rule::Execution(OT_EDIT)));
        assert_eq!(
            rule_of("hold", Some("waiting_parts"), false, false),
            Some(Rule::Execution(OT_EDIT))
        );
        assert_eq!(rule_of("complete", None, false, false), Some(Rule::Execution(OT_EDIT)));
        assert_eq!(rule_of("close", None, false, false), Some(Rule::Execution(OT_CLOSE)));
        assert_eq!(rule_of("cancel", None, false, false), Some(Rule::Cancel));
        // The start a dépannage makes at its creation; a later normal start keeps the actor rule.
        assert_eq!(
            rule_of("start", Some(crate::wo::depannage::AUTO_REASON_CODE), true, true),
            Some(Rule::DepannageStart)
        );
        // Received on a work order held here: that start keeps the actor rule.
        assert_eq!(
            rule_of("start", Some(crate::wo::depannage::AUTO_REASON_CODE), true, false),
            Some(Rule::Execution(OT_EDIT))
        );
        assert_eq!(rule_of("start", None, true, false), Some(Rule::Execution(OT_EDIT)));
        // A hold the permit made stops the work: not judged.
        for reason in [
            crate::wo::execution::PERMIT_SUSPENDED_DELAY_REASON,
            crate::wo::execution::PERMIT_ENDED_DELAY_REASON,
            crate::wo::execution::PERMIT_EXPIRED_DELAY_REASON,
        ] {
            assert_eq!(rule_of("hold", Some(reason), false, false), None);
        }
        // Planning and reopening are outside the rule.
        for action in ["create", "submit", "mark_ready", "reopen", "approve"] {
            assert_eq!(rule_of(action, None, false, false), None);
        }
    }
}
