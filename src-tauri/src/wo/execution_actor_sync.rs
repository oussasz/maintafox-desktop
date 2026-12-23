//! Work-order execution changes received by synchronisation, re-checked against who made them
//! (L5-08c, `sync::apply_hooks`).
//!
//! On the PC where it is made, an execution action of a work order needs its right at the work
//! order's site (`ot.edit`, `ot.close` for the close) and its author must carry the work order out
//! (`wo::execution_actor`: its assignee, a member of its team, its planner, or an `ot.approve` holder
//! at its site). A person whose right or assignment was withdrawn on another PC can still act on a
//! PC that has not received the withdrawal. On arrival, the same rule is judged again on the work order
//! as written here, **first with the rights the author holds here now** (`auth::scope::access_map_now`,
//! the map the local commands use; an account disabled or deleted here holds none), then, when those
//! refuse and none is still waiting in the inbox, **with the ones they held when they made the change**
//! (its own time, at most now; missing or unreadable: refused). See "Rights that ended since":
//! - **a status change** (start, hold or pause, resume, "Terminé", close, cancellation), after the
//!   work order and its group are written ([`judge_received_transition`], after
//!   `wo::closeout_sync::judge_closeout`): its author is the person of the status-history row of
//!   the change (`wo_state_transition_log.actor_id`, the transition into the work order's status
//!   now among the rows this change brings, whatever the time it records; see "Order of arrival").
//!   The rule comes from the status reached, not from the word of the row ([`rule_of`]: a word that
//!   never leads to that status is refused, one of a newer version is judged by the status). It is
//!   the command's: `wo::execution_actor::check_execution_on_wo` (`ot.close` for the close, `ot.edit`
//!   otherwise), `check_cancel_from` for a cancellation (the creator of a draft cancels it, judged
//!   on the status it was cancelled from), `wo::access::check_depannage_at` for the start a
//!   dépannage makes at its creation (`wo::depannage::AUTO_REASON_CODE`, the work order new here;
//!   received on a work order held here, that start keeps the actor rule). A hold the application
//!   makes for a permit (suspended, ended elsewhere, expired: the fixed delay reasons of
//!   `wo::execution`) stops the work and is not judged. Planning, and the reopening of a work order
//!   completed or closed here, are outside the rule (a reopening received on another status needs
//!   `ot.reopen`).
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
//! **Rights that ended since** (CMMS Advisor decision of 2026-12-22). Work done while its author had the
//! right is not lost because the withdrawal arrived first:
//! - they had it then, it ended since (role, crew or account; `auth::rights_at`,
//!   `wo::execution_actor::check_execution_at`): applied, recorded on this PC
//!   (`WO_EXECUTION_RIGHT_ENDED_SINCE`: author, action, time, what ended and when) and, for a status
//!   change, raised once for review under the same code, to dismiss with the reason or escalate by
//!   someone else than its author (`sync::queries`). A phone keeps the audit only: it has no screen to
//!   settle a review; the PCs that receive the change raise it;
//! - it had ended by then, or was never held: refused, the text saying which, and to check first
//!   whether someone is working on the equipment ([`ExecutionRight`], shown on the card).
//!
//! The assignee, team and planner are those of the work order as received. The permit, isolation, gas
//! test and completion gates are judged as for any change (`permit::sync_check`,
//! `wo::closeout_sync`).
//!
//! **Order of arrival.** The status history is applied before the work orders (`sync::registry`,
//! apply priority: it has no parent), so on a work order held here the history row of a change is
//! normally written before the change itself, in its own transaction, and may be so long before (the
//! work order waits for a permit, is refused, or comes with a later page). Such a row keeps
//! [`HISTORY_AHEAD`] on its applied inbox row ([`history_mark`], `sync::materialize`) until a
//! status change applied here takes it into account: it counts among the rows of that change. So does
//! the history of a later version that comes with an earlier one of the same work order. A row
//! already taken into account never speaks for a later change; the history of a **refused** change
//! keeps [`HISTORY_REFUSED`] until that change is itself accepted, so taking it from the server later,
//! or receiving it again without its history, is judged again. A history row received **after** its
//! change (that change was applied and recorded as above) is judged when it arrives
//! ([`judge_late_history`]): allowed, a second audit says so (`WO_EXECUTION_AUTHOR_RECEIVED_LATE`,
//! kept on this PC too); refused, a `WO_EXECUTION_UNAUTHORISED_APPLIED` conflict is raised for
//! review, the work order left as it is (undoing work recorded since is a person's decision). One that
//! may be that history (dated after the version received, or followed by a row leaving the status) is
//! judged too, but only a refusal, or a right ended since, is raised: it may belong to a later change.
//!
//! The lines and close-out details of a work order (parts, tools, downtime, labour, failure coding,
//! root cause) are judged with the same author rule by `wo::lines_sync_check` (migration 309).

use chrono::{DateTime, SecondsFormat, Utc};
use sea_orm::{ConnectionTrait, DbBackend, Statement};
use serde_json::json;

use crate::auth::scope::AccessMap;
use crate::errors::{AppError, AppResult};
use crate::permit::sync_check::{conflict, field, local_id, local_user, local_wire, overlay, wait, Payload};
use crate::rbac::permissions::{OT_APPROVE, OT_CLOSE, OT_CREATE, OT_EDIT, OT_EMERGENCY_ASSIGN, OT_REOPEN};
use crate::settings::site::InboundVerdict;
use crate::sync::materialize::ApplyOutcome;
use crate::wo::closeout_sync::CloseoutEntry;

/// Conflict codes (shown in the sync centre, `sync.conflictKind`).
pub(crate) mod codes {
    /// The author does not hold the right at the work order's site, or does not carry it out
    /// (assignee, team, planner, approver): neither now nor when they made the change.
    pub const UNAUTHORISED: &str = "WO_EXECUTION_UNAUTHORISED";
    /// The history row of a change a person makes names nobody.
    pub const AUTHOR_UNKNOWN: &str = "WO_EXECUTION_AUTHOR_UNKNOWN";
    /// The history row of a change already applied here arrived after it, and its author is refused:
    /// for review only, by someone else than its author (`sync::queries`, review-only conflicts).
    pub const UNAUTHORISED_APPLIED: &str = "WO_EXECUTION_UNAUTHORISED_APPLIED";
    /// A status change applied because its author still had the right when they made it, ended since:
    /// for review only, by someone else than its author (`sync::queries`). Also the code of its audit
    /// record, kept on this PC (`sync::row_spec`), alone for a task result or a line.
    pub const RIGHT_ENDED_SINCE: &str = "WO_EXECUTION_RIGHT_ENDED_SINCE";
    /// The history row of a start made offline is here, but the server did not accept the start: the
    /// person may be working. For review only, by someone else than them (`wo::refused_start`).
    pub const START_NOT_ACCEPTED: &str = "WO_START_NOT_ACCEPTED";
    /// The same for a resume made offline.
    pub const RESUME_NOT_ACCEPTED: &str = "WO_RESUME_NOT_ACCEPTED";
}

/// Audit code of an execution change applied without its author here (see the module rule).
pub(crate) const AUTHOR_NOT_RECEIVED: &str = "WO_EXECUTION_AUTHOR_NOT_RECEIVED";

/// Audit code of a change recorded as [`AUTHOR_NOT_RECEIVED`] whose history row arrived later and
/// passed the rule.
pub(crate) const AUTHOR_RECEIVED_LATE: &str = "WO_EXECUTION_AUTHOR_RECEIVED_LATE";

/// Code kept on the applied inbox row of a history row written before the status change it belongs
/// to (see the module rule), until that change is applied here.
pub(crate) const HISTORY_AHEAD: &str = "HISTORY_AHEAD_OF_WORK_ORDER";

/// Code kept on the applied inbox row of the history row of a change that was refused here: it stays
/// the history of that change (taken from the server later, or sent again) until the change is
/// accepted.
pub(crate) const HISTORY_REFUSED: &str = "HISTORY_OF_REFUSED_CHANGE";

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

/// What a status-history row asks.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Asks {
    /// Not an execution action (planning, reopening), or a hold made for a permit.
    Nothing,
    Of(Rule),
    /// Its action never leads to its status: no version of the application writes it.
    Impossible,
}

/// The statuses each action leads to (`wo::execution`, `wo::closeout`, `wo::workflow`,
/// `wo::queries`, `di::conversion`); `None`: a word this version does not know.
fn leads_to(action: &str) -> Option<&'static [&'static str]> {
    Some(match action {
        "create" => &["draft"],
        "create_from_di" | "submit" | "return_to_planning" => &["planning"],
        "mark_ready" => &["ready"],
        "start" | "resume" => &["in_progress"],
        "hold" => &["on_hold"],
        "complete" => &["completed"],
        "close" => &["closed"],
        "reopen" => &["planning", "in_progress"],
        "cancel" => &["cancelled"],
        _ => return None,
    })
}

/// What a status-history row into `to_status` asks. The status decides, not the word of the row (a
/// modified sender could name another action): a known word that never leads to it is impossible, a
/// word of a newer version is judged by the status. `held`: the status held here before the change
/// (`None`: the work order is new here; the dépannage start made at its creation comes only so).
fn rule_of(action: &str, to_status: &str, reason_code: Option<&str>, is_depannage: bool, held: Option<&str>) -> Asks {
    let execution = matches!(
        to_status,
        "in_progress" | "on_hold" | "completed" | "closed" | "cancelled"
    );
    let planning_word = matches!(
        action,
        "create" | "create_from_di" | "submit" | "return_to_planning" | "mark_ready"
    );
    if leads_to(action).is_some_and(|to| !to.contains(&to_status)) && (execution || !planning_word) {
        return Asks::Impossible;
    }
    match to_status {
        "in_progress" if action == "reopen" => {
            // The work order is completed or closed here: a reopening, outside the rule. Held
            // otherwise (its completion was not received, or came with it): the reopening right, so
            // the word never stands for a start.
            if matches!(held, Some("completed" | "closed")) {
                Asks::Nothing
            } else {
                Asks::Of(Rule::OnWo(OT_REOPEN))
            }
        }
        "in_progress"
            if action == "start"
                && held.is_none()
                && is_depannage
                && reason_code == Some(crate::wo::depannage::AUTO_REASON_CODE) =>
        {
            Asks::Of(Rule::DepannageStart)
        }
        "on_hold"
            if reason_code.is_some_and(|r| {
                [
                    crate::wo::execution::PERMIT_SUSPENDED_DELAY_REASON,
                    crate::wo::execution::PERMIT_ENDED_DELAY_REASON,
                    crate::wo::execution::PERMIT_EXPIRED_DELAY_REASON,
                ]
                .contains(&r)
            }) =>
        {
            Asks::Nothing
        }
        "in_progress" | "on_hold" | "completed" => Asks::Of(Rule::Execution(OT_EDIT)),
        "closed" => Asks::Of(Rule::Execution(OT_CLOSE)),
        "cancelled" => Asks::Of(Rule::Cancel),
        _ => Asks::Nothing,
    }
}

fn permission_of(rule: Rule) -> &'static str {
    match rule {
        Rule::Execution(p) | Rule::OnWo(p) => p,
        Rule::Cancel | Rule::DepannageStart | Rule::Labor { .. } => OT_EDIT,
    }
}

/// A refusal of the rule (`Some`: why), the database errors passed on.
pub(crate) fn refused(result: AppResult<()>) -> AppResult<Option<String>> {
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

/// What a person had when they made a change, and lost since.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct EndedSince {
    pub name: String,
    /// The instant judged (the time of the change, at most now).
    pub at: String,
    /// `role`, `crew` or `account`.
    pub ended: &'static str,
    /// When it ended, when that is recorded here.
    pub ended_at: Option<String>,
}

/// How a received execution change is judged.
pub(crate) enum Judgement {
    Allowed,
    /// Refused now, but the author still had the right when they made the change: it is applied,
    /// recorded, and reviewed for a status change.
    EndedSince(EndedSince),
    /// The author or their rights are still arriving.
    Wait(String),
    Refused(String),
}

/// An instant as this module writes it.
fn stamp(at: DateTime<Utc>) -> String {
    at.to_rfc3339_opts(SecondsFormat::Secs, true)
}

/// The instant a change is judged at when the rights held now refuse it: its own time as received,
/// at most now. `None`: missing or unreadable.
fn judged_at(acted_at: Option<&str>) -> Option<DateTime<Utc>> {
    let at = crate::auth::rights_at::moment(acted_at?)?;
    Some(at.min(crate::clock::now()))
}

/// `Some`: why `rule` refuses `author` with the rights `map` on work order `wo_id` as written here
/// (`crew_at`: see `wo::execution_actor::check_execution_at`).
async fn refusal_of(
    conn: &impl ConnectionTrait,
    map: &AccessMap,
    author: i64,
    wo_id: i64,
    rule: Rule,
    from_status: Option<&str>,
    crew_at: Option<&str>,
) -> AppResult<Option<String>> {
    use crate::wo::{access, execution_actor};
    refused(match rule {
        Rule::Execution(p) => execution_actor::check_execution_at(conn, map, author, p, wo_id, crew_at).await,
        Rule::Cancel => {
            execution_actor::check_cancel_from(
                conn,
                map,
                author,
                OT_EDIT,
                wo_id,
                from_status.unwrap_or_default(),
                crew_at,
            )
            .await
        }
        Rule::DepannageStart => depannage_start(conn, map, author, wo_id).await,
        Rule::OnWo(p) => access::check_on_wo(conn, map, p, wo_id).await.map(|_| ()),
        Rule::Labor {
            booked_user,
            booked_personnel,
        } => match access::check_on_wo(conn, map, OT_EDIT, wo_id).await {
            Ok(_) => {
                execution_actor::check_labor_at(conn, map, author, wo_id, booked_user, booked_personnel, crew_at).await
            }
            Err(e) => Err(e),
        },
    })
}

/// `author` (local id) judged on work order `wo_id` as written here: with the rights held here now;
/// refused, with those they held when they made the change (`acted_at`, see the module rule).
pub(crate) async fn judge_author(
    conn: &impl ConnectionTrait,
    author: i64,
    wo_id: i64,
    rule: Rule,
    from_status: Option<&str>,
    acted_at: Option<&str>,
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
    let Ok(user) = i32::try_from(author) else {
        return Ok(Judgement::Refused(format!(
            "its author {name} is not a valid account here"
        )));
    };
    // An account disabled or deleted here holds no right now.
    let account_active = active != 0 && deleted.is_none();
    let why = if account_active {
        let map = crate::auth::scope::access_map_now(conn, user).await?;
        match refusal_of(conn, &map, author, wo_id, rule, from_status, None).await? {
            None => return Ok(Judgement::Allowed),
            Some(why) => why,
        }
    } else {
        "no active account here now".to_string()
    };
    // Rights still waiting in the inbox (a role given before the change, not applied yet).
    if let Some(sync) = author_sync.as_deref() {
        for p in [permission_of(rule), OT_APPROVE] {
            if crate::permit::sync_check::rights_may_still_arrive(conn, sync, p).await? {
                return Ok(Judgement::Wait(format!(
                    "the rights of its author {name} are still arriving"
                )));
            }
        }
    }
    let Some(at) = judged_at(acted_at) else {
        return Ok(Judgement::Refused(format!("its author {name}: {why}")));
    };
    judge_at(conn, user, name, &why, account_active, wo_id, rule, from_status, at).await
}

/// [`judge_author`] at the instant `at` of the change, once refused now (`why`): applied when the
/// author still had the right then, else refused saying whether it had ended by then or was never
/// held.
async fn judge_at(
    conn: &impl ConnectionTrait,
    user: i32,
    name: String,
    why: &str,
    account_active_now: bool,
    wo_id: i64,
    rule: Rule,
    from_status: Option<&str>,
    at: DateTime<Utc>,
) -> AppResult<Judgement> {
    use crate::auth::rights_at::{account_at, rights_at};
    use crate::wo::execution_actor::crew_end;
    let author = i64::from(user);
    let crew_at = stamp(at);
    let account = account_at(conn, author, at).await?;
    let account_then = account.is_some_and(|a| a.active);
    let account_ended = account.and_then(|a| a.ended_at).map(stamp);
    let rights = rights_at(conn, author, at).await?;
    let refused_then = refusal_of(conn, &rights.map, author, wo_id, rule, from_status, Some(&crew_at)).await?;
    if account_then && refused_then.is_none() {
        let (ended, ended_at) = if !account_active_now {
            ("account", account_ended)
        } else {
            let map_now = crate::auth::scope::access_map_now(conn, user).await?;
            let by_crew_alone = refusal_of(conn, &map_now, author, wo_id, rule, from_status, Some(&crew_at))
                .await?
                .is_none();
            if by_crew_alone {
                ("crew", crew_end(conn, author, wo_id, &crew_at, true).await?)
            } else {
                ("role", role_end(conn, &rights, &rights_of(rule), wo_id, true).await?)
            }
        };
        return Ok(Judgement::EndedSince(EndedSince {
            name,
            at: crew_at,
            ended,
            ended_at,
        }));
    }
    // Ended before the change, or never held. What was missing then says where to look.
    let ended_before = if !account_then {
        account_ended.map(|t| ("account", t))
    } else {
        let right = permission_of(rule);
        let held_right = refused(
            crate::wo::access::check_on_wo(conn, &rights.map, right, wo_id)
                .await
                .map(|_| ()),
        )?
        .is_none();
        if held_right {
            // The right, but not carrying the work order out: its team left, or no approver any more.
            match crew_end(conn, author, wo_id, &crew_at, false).await? {
                Some(t) => Some(("crew", t)),
                None => role_end(conn, &rights, &[OT_APPROVE], wo_id, false)
                    .await?
                    .map(|t| ("role", t)),
            }
        } else {
            role_end(conn, &rights, &[right], wo_id, false)
                .await?
                .map(|t| ("role", t))
        }
    };
    let (ended, ended_at) = match ended_before {
        Some((what, t)) => (what, Some(t)),
        None => ("never", None),
    };
    let story = match &ended_at {
        Some(t) => format!("their right ({ended}) had ended on {t}, before the action of {crew_at}"),
        None => format!("they never held it at the time of the action ({crew_at})"),
    };
    Ok(Judgement::Refused(format!(
        "its author {name}: {why}; {story}. First check whether someone is working on the equipment.{}",
        ExecutionRight {
            author: name.clone(),
            acted_at: crew_at,
            ended: ended.to_string(),
            ended_at,
            before: true,
        }
        .mark()
    )))
}

/// When the last of `permissions` that covered work order `wo_id` ended (the others had gone by
/// then), among the rights held at the instant asked (`held_then`) or ended by then.
async fn role_end(
    conn: &impl ConnectionTrait,
    rights: &crate::auth::rights_at::RightsAt,
    permissions: &[&'static str],
    wo_id: i64,
    held_then: bool,
) -> AppResult<Option<String>> {
    let mut last: Option<DateTime<Utc>> = None;
    for right in rights.ended.iter().filter(|r| r.held_then == held_then) {
        let permission = match right.permission.as_deref() {
            Some(p) if permissions.contains(&p) => p,
            Some(_) => continue,
            // An administrator role: any of them.
            None => match permissions.first().copied() {
                Some(p) => p,
                None => continue,
            },
        };
        let covers = crate::wo::access::check_on_wo(conn, &right.as_map(), permission, wo_id)
            .await
            .map(|_| ());
        if refused(covers)?.is_none() {
            last = last.max(Some(right.ended_at));
        }
    }
    Ok(last.map(stamp))
}

/// The rights whose end can end what `rule` asks (the approver carries every work order out).
fn rights_of(rule: Rule) -> Vec<&'static str> {
    match rule {
        Rule::DepannageStart => vec![OT_EDIT, OT_CREATE, OT_EMERGENCY_ASSIGN],
        Rule::OnWo(p) => vec![p],
        Rule::Execution(_) | Rule::Cancel | Rule::Labor { .. } => vec![permission_of(rule), OT_APPROVE],
    }
}

/// What a `WO_EXECUTION_*` conflict says of its author's right, shown on its card in the person's
/// language (`SyncConflictRecord::execution_right`). Kept at the end of the conflict's detail text:
/// what was true when it was judged, whatever changes here since.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct ExecutionRight {
    pub author: String,
    pub acted_at: String,
    /// `role`, `crew`, `account`, or `never` (not held at that time either); `not_accepted` for a
    /// start or a resume the server did not accept ([`codes::START_NOT_ACCEPTED`],
    /// [`codes::RESUME_NOT_ACCEPTED`]), whose right is not in question.
    pub ended: String,
    pub ended_at: Option<String>,
    /// It had ended before the action (refused); `false`: after it (applied).
    pub before: bool,
}

const RIGHT_MARK: &str = " [execution_right=";

impl ExecutionRight {
    fn mark(&self) -> String {
        serde_json::to_string(self).map_or_else(|_| String::new(), |json| format!("{RIGHT_MARK}{json}]"))
    }

    /// The one a conflict's detail text carries.
    pub(crate) fn of(conflict_type: &str, detail: Option<&str>) -> Option<Self> {
        if ![
            codes::UNAUTHORISED,
            codes::UNAUTHORISED_APPLIED,
            codes::RIGHT_ENDED_SINCE,
            codes::START_NOT_ACCEPTED,
            codes::RESUME_NOT_ACCEPTED,
        ]
        .contains(&conflict_type)
        {
            return None;
        }
        let detail = detail?;
        let json = &detail[detail.rfind(RIGHT_MARK)? + RIGHT_MARK.len()..];
        serde_json::Deserializer::from_str(json).into_iter().next()?.ok()
    }
}

/// Whether `permission` was held plant-wide by `author` when they made the change (`acted_at`) and
/// ended since: the alternative right of a line (`wo::lines_sync_check`), refused now.
pub(crate) async fn plant_wide_then(
    conn: &impl ConnectionTrait,
    author: i64,
    permission: &'static str,
    acted_at: Option<&str>,
) -> AppResult<Option<EndedSince>> {
    use crate::auth::rights_at::{account_at, rights_at};
    let Some(at) = judged_at(acted_at) else {
        return Ok(None);
    };
    let account = account_at(conn, author, at).await?;
    let rights = rights_at(conn, author, at).await?;
    if !account.is_some_and(|a| a.active)
        || rights.map.scope_of(permission) != crate::auth::scope::AccessScope::Everywhere
    {
        return Ok(None);
    }
    let role_end = rights
        .ended
        .iter()
        .filter(|r| r.held_then && r.node.is_none() && r.permission.as_deref().is_none_or(|p| p == permission))
        .map(|r| r.ended_at)
        .max();
    let (ended, ended_at) = match (account.and_then(|a| a.ended_at), role_end) {
        (Some(t), _) => ("account", Some(t)),
        (None, t) => ("role", t),
    };
    let name = person_name(conn, author).await?;
    Ok(Some(EndedSince {
        name,
        at: stamp(at),
        ended,
        ended_at: ended_at.map(stamp),
    }))
}

/// The name the review cards give the account `author`.
async fn person_name(conn: &impl ConnectionTrait, author: i64) -> AppResult<String> {
    Ok(conn
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT COALESCE(NULLIF(TRIM(display_name), ''), username) AS name FROM user_accounts WHERE id = ?",
            [author.into()],
        ))
        .await?
        .and_then(|r| r.try_get::<String>("", "name").ok())
        .unwrap_or_else(|| format!("n° {author}")))
}

/// Records a change applied because its author still had the right when they made it
/// ([`Judgement::EndedSince`]): the audit of work order `wo_id`, with `details` naming the record.
pub(crate) async fn record_right_ended_since(
    conn: &impl ConnectionTrait,
    wo_id: i64,
    author: i64,
    action: &str,
    since: &EndedSince,
    details: serde_json::Value,
) -> AppResult<()> {
    let mut details = details;
    if let Some(d) = details.as_object_mut() {
        d.insert("author_id".into(), json!(author));
        d.insert("author".into(), json!(since.name));
        d.insert("action".into(), json!(action));
        d.insert("acted_at".into(), json!(since.at));
        d.insert("ended".into(), json!(since.ended));
        d.insert("ended_at".into(), json!(since.ended_at));
    }
    record(conn, codes::RIGHT_ENDED_SINCE, "work_order", wo_id, details).await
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
/// transaction): its author judged (see the module rule). `Some` (a conflict, or a wait) rolls
/// everything back.
pub(crate) async fn judge_received_transition(
    conn: &impl ConnectionTrait,
    entry: &CloseoutEntry,
) -> AppResult<Option<ApplyOutcome>> {
    if !entry.judged {
        // Snapshot history of a first join: none of it speaks for a later change.
        if let Some(wo_id) = local_id(conn, "work_orders", &entry.wo_sync_id).await? {
            clear_marks(conn, wo_id, None).await?;
        }
        return Ok(None);
    }
    let Some(row) = conn
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT w.id, w.updated_at, s.code AS status \
               FROM work_orders w JOIN work_order_statuses s ON s.id = w.status_id \
              WHERE w.entity_sync_id = ?",
            [entry.wo_sync_id.as_str().into()],
        ))
        .await?
    else {
        return Ok(None);
    };
    let wo_id: i64 = row.try_get("", "id").map_err(sync_err)?;
    let status: String = row.try_get("", "status").map_err(sync_err)?;
    let updated_at: Option<String> = row.try_get("", "updated_at").map_err(sync_err)?;
    if entry.previous_status.as_deref() == Some(status.as_str()) && !matches!(status.as_str(), "completed" | "closed") {
        return Ok(None);
    }
    let (transition, left_since) = transition_of_change(conn, entry, wo_id, &status).await?;
    let Some(transition) = transition else {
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
        // A row into this status is here, but the history says the status was left again since: it
        // may be this change's own. Not taken for it, only its refusal is raised for review.
        let Some(row) = left_since else {
            return Ok(None);
        };
        return match judge_row(conn, &row, entry.previous_status.as_deref()).await? {
            Some(Judgement::Wait(why)) => Ok(crate::sync::grant_check::wait(format!("{}: {why}", row.what()))),
            Some(Judgement::Refused(why)) => {
                review_applied(conn, &row, &why).await?;
                Ok(None)
            }
            Some(Judgement::EndedSince(since)) => {
                applied_since_ended(conn, &row, &since, None).await?;
                Ok(None)
            }
            Some(Judgement::Allowed) | None => Ok(None),
        };
    };
    // Taken into account by this change: kept only if it is (a refusal or a wait rolls it back).
    clear_marks(conn, wo_id, Some(&transition)).await?;
    let Some(judgement) = judge_row(conn, &transition, entry.previous_status.as_deref()).await? else {
        return Ok(None);
    };
    // The history row is named: a refusal keeps it as the history of this change
    // ([`keep_refused_history`]).
    let what = format!("{} (history {})", transition.what(), transition.sync_id);
    Ok(match judgement {
        Judgement::Allowed => None,
        Judgement::EndedSince(since) => {
            applied_since_ended(conn, &transition, &since, None).await?;
            None
        }
        Judgement::Wait(why) => crate::sync::grant_check::wait(format!("{what}: {why}")),
        Judgement::Refused(_) if transition.actor_id.is_none() => Some(ApplyOutcome::Conflict {
            code: codes::AUTHOR_UNKNOWN.into(),
            message: format!("{what}: its status history does not say who made it"),
        }),
        Judgement::Refused(why) => Some(ApplyOutcome::Conflict {
            code: codes::UNAUTHORISED.into(),
            message: format!("{what}, refused here: {why}"),
        }),
    })
}

/// The history row judged against its author on its work order as it is here, `held` being the
/// status held here before its change. `None`: it asks nothing of its author.
async fn judge_row(conn: &impl ConnectionTrait, row: &HistoryRow, held: Option<&str>) -> AppResult<Option<Judgement>> {
    let rule = match rule_of(
        &row.action,
        &row.to_status,
        row.reason_code.as_deref(),
        row.is_depannage,
        held,
    ) {
        Asks::Nothing => return Ok(None),
        Asks::Impossible => {
            // Named first when nobody is: the reason a person can act on.
            let why = if row.actor_id.is_none() {
                "its status history does not say who made it"
            } else {
                "this action never leads to this status"
            };
            return Ok(Some(Judgement::Refused(why.to_string())));
        }
        Asks::Of(rule) => rule,
    };
    let Some(author) = row.actor_id else {
        return Ok(Some(Judgement::Refused(
            "its status history does not say who made it".to_string(),
        )));
    };
    judge_author(
        conn,
        author,
        row.wo_id,
        rule,
        row.from_status.as_deref(),
        row.acted_at.as_deref(),
    )
    .await
    .map(Some)
}

/// The history row of a received change of the work order `wo_id` into `status` (just written),
/// among the rows written by this apply and those received before it and not taken into account yet
/// ([`HISTORY_AHEAD`], [`HISTORY_REFUSED`]). A row held here before without either mark belongs to an
/// earlier change, unless it was received, its time is the work order's own and its status was not left
/// since: the change was refused for another reason than its author, another one was accepted since,
/// and it is now taken again. In this order:
/// - the row dated as the work order itself says the change was made (its completion, close,
///   cancellation or first start) comes before a row dated otherwise;
/// - one dated after this version of the work order belongs to a later change: taken last;
/// - the latest by its time (a backdated one is judged too).
///
/// Never taken: a row received before when the work order says another time (a finish refused here,
/// whatever the reason, never speaks for the finish someone else made, nor the reverse); a row
/// received before when the history says the status was left again since (a row leaving it, no later
/// than this version), unless its time is the work order's own. The first row passed over for that
/// last reason alone is returned second.
async fn transition_of_change(
    conn: &impl ConnectionTrait,
    entry: &CloseoutEntry,
    wo_id: i64,
    status: &str,
) -> AppResult<(Option<HistoryRow>, Option<HistoryRow>)> {
    // `actual_start` is the first start of the work order, kept by a pause and a reopening: it says
    // another time only for a start made before it. A start, a resume or a hold has no time of its own
    // on the work order: its row is that change's when the version received is dated at that moment
    // (`updated_at`, written with it).
    let sql = format!(
        "SELECT x.* FROM ( \
           SELECT {HISTORY_COLUMNS}, t.id > ?3 AS with_change, \
                  EXISTS (SELECT 1 FROM sync_inbox i WHERE i.entity_type = 'wo_state_transition_log' \
                             AND i.entity_sync_id = t.entity_sync_id AND i.apply_status = 'applied' \
                             AND i.rejection_code = ?4) AS ahead, \
                  EXISTS (SELECT 1 FROM sync_inbox i WHERE i.entity_type = 'wo_state_transition_log' \
                             AND i.entity_sync_id = t.entity_sync_id AND i.apply_status = 'applied' \
                             AND i.rejection_code = ?5) AS refused, \
                  COALESCE(julianday(t.acted_at) = julianday(CASE t.to_status \
                             WHEN 'completed' THEN w.mechanically_completed_at WHEN 'closed' THEN w.closed_at \
                             WHEN 'cancelled' THEN w.cancelled_at \
                             WHEN 'in_progress' THEN w.updated_at WHEN 'on_hold' THEN w.updated_at END), 0) \
                    AS same_time, \
                  EXISTS (SELECT 1 FROM sync_inbox i WHERE i.entity_type = 'wo_state_transition_log' \
                             AND i.entity_sync_id = t.entity_sync_id AND i.apply_status = 'applied') AS received, \
                  COALESCE(CASE t.to_status \
                             WHEN 'completed' THEN julianday(t.acted_at) <> julianday(w.mechanically_completed_at) \
                             WHEN 'closed' THEN julianday(t.acted_at) <> julianday(w.closed_at) \
                             WHEN 'cancelled' THEN julianday(t.acted_at) <> julianday(w.cancelled_at) \
                             WHEN 'in_progress' THEN t.action = 'start' AND COALESCE(w.reopen_count, 0) = 0 \
                                                     AND julianday(t.acted_at) < julianday(w.actual_start) \
                           END, 0) AS other_time, \
                  EXISTS (SELECT 1 FROM wo_state_transition_log n \
                           WHERE n.wo_id = t.wo_id AND n.id > t.id AND n.from_status = t.to_status \
                             AND COALESCE(julianday(n.acted_at) <= julianday(w.updated_at), 1)) AS left_since, \
                  COALESCE(julianday(t.acted_at) > julianday(w.updated_at), 0) AS dated_after, \
                  julianday(t.acted_at) AS acted_day \
             {HISTORY_FROM} WHERE t.wo_id = ?1 AND t.to_status = ?2) x \
          WHERE x.with_change OR x.ahead OR x.refused \
             OR (x.received AND x.same_time AND NOT x.left_since) \
          ORDER BY x.other_time, x.dated_after, x.acted_day DESC, x.id DESC"
    );
    let rows = conn
        .query_all(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            sql,
            [
                wo_id.into(),
                status.into(),
                entry.held_transition_max_id.into(),
                HISTORY_AHEAD.into(),
                HISTORY_REFUSED.into(),
            ],
        ))
        .await?;
    let mut left = None;
    for r in &rows {
        let is = |column: &str| r.try_get::<i64>("", column).map(|v| v != 0).map_err(sync_err);
        let with_change = is("with_change")?;
        if !with_change && is("other_time")? {
            continue;
        }
        if with_change || is("same_time")? || !is("left_since")? {
            return Ok((Some(HistoryRow::read(r)?), None));
        }
        if left.is_none() {
            left = Some(HistoryRow::read(r)?);
        }
    }
    Ok((None, left))
}

/// The history rows of work order `wo_id` that no longer speak for a later change: those not later
/// than `judged`, taken into account by the change applied here (`None`: all). The history of a
/// refused change keeps its mark until it is itself the one judged and accepted.
async fn clear_marks(conn: &impl ConnectionTrait, wo_id: i64, judged: Option<&HistoryRow>) -> AppResult<()> {
    const CLEAR: &str = "UPDATE sync_inbox SET rejection_code = NULL, rejection_message = NULL \
          WHERE entity_type = 'wo_state_transition_log' AND apply_status = 'applied'";
    let Some(judged) = judged else {
        conn.execute(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            format!(
                "{CLEAR} AND rejection_code = ? \
                   AND entity_sync_id IN (SELECT entity_sync_id FROM wo_state_transition_log WHERE wo_id = ?)"
            ),
            [HISTORY_AHEAD.into(), wo_id.into()],
        ))
        .await?;
        return Ok(());
    };
    conn.execute(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        format!(
            "{CLEAR} AND ((rejection_code IN (?1, ?2) AND entity_sync_id = ?3) \
                  OR (rejection_code = ?1 AND entity_sync_id IN ( \
                        SELECT entity_sync_id FROM wo_state_transition_log \
                         WHERE wo_id = ?4 AND id <= ?5 \
                           AND COALESCE(julianday(acted_at) <= julianday(?6), 1))))"
        ),
        [
            HISTORY_AHEAD.into(),
            HISTORY_REFUSED.into(),
            judged.sync_id.as_str().into(),
            wo_id.into(),
            judged.id.into(),
            judged.acted_at.clone().into(),
        ],
    ))
    .await?;
    Ok(())
}

/// A change of work order `wo_sync` was refused (`code`, `message`: the conflict recorded, after its
/// rollback): the history row it names, applied here before it, stays the history of that change
/// ([`HISTORY_REFUSED`]). One written only with the change was rolled back with it, and gets that
/// mark when it is applied ([`history_mark`]).
pub(crate) async fn keep_refused_history(
    conn: &impl ConnectionTrait,
    wo_sync: &str,
    code: &str,
    message: &str,
) -> AppResult<()> {
    if ![codes::UNAUTHORISED, codes::AUTHOR_UNKNOWN].contains(&code) {
        return Ok(());
    }
    conn.execute(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        "UPDATE sync_inbox SET rejection_code = ? \
          WHERE entity_type = 'wo_state_transition_log' AND apply_status = 'applied' AND rejection_code = ? \
            AND entity_sync_id IN (SELECT t.entity_sync_id FROM wo_state_transition_log t \
                                     JOIN work_orders w ON w.id = t.wo_id WHERE w.entity_sync_id = ?) \
            AND instr(?, entity_sync_id) > 0",
        [
            HISTORY_REFUSED.into(),
            HISTORY_AHEAD.into(),
            wo_sync.into(),
            message.into(),
        ],
    ))
    .await?;
    Ok(())
}

/// A received history row as written here, with its work order.
struct HistoryRow {
    id: i64,
    sync_id: String,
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

const HISTORY_COLUMNS: &str = "t.id, COALESCE(t.entity_sync_id, '') AS sync_id, t.wo_id, t.action, t.from_status, \
     t.to_status, t.actor_id, t.reason_code, t.acted_at, w.entity_sync_id AS wo_sync_id, \
     COALESCE(w.code, w.entity_sync_id) AS wo_code, COALESCE(w.is_depannage, 0) AS is_depannage, \
     s.code AS wo_status";
const HISTORY_FROM: &str = "FROM wo_state_transition_log t JOIN work_orders w ON w.id = t.wo_id \
     JOIN work_order_statuses s ON s.id = w.status_id";

impl HistoryRow {
    fn read(r: &sea_orm::QueryResult) -> AppResult<Self> {
        Ok(Self {
            id: r.try_get("", "id").map_err(sync_err)?,
            sync_id: r.try_get("", "sync_id").map_err(sync_err)?,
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
        })
    }

    fn what(&self) -> String {
        format!(
            "work order {}: '{}' to '{}' made on {}",
            self.wo_code,
            self.action,
            self.to_status,
            self.acted_at.as_deref().unwrap_or("?")
        )
    }
}

async fn history_row(conn: &impl ConnectionTrait, sync_id: &str) -> AppResult<Option<HistoryRow>> {
    let row = conn
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            format!(
                "SELECT {HISTORY_COLUMNS} {HISTORY_FROM} WHERE t.entity_sync_id = ? AND w.entity_sync_id IS NOT NULL"
            ),
            [sync_id.into()],
        ))
        .await?;
    row.as_ref().map(HistoryRow::read).transpose()
}

/// A status change applied here without its history row ([`AUTHOR_NOT_RECEIVED`]).
struct UnauthoredChange {
    audit_id: i64,
    /// The status the work order had here before that change (`None`: it was new here).
    previous_status: Option<String>,
    /// The row is not dated after the version received: it is that change's. Otherwise it may be the
    /// history of a later change, whose work order is not here yet.
    certain: bool,
}

/// The change recorded as applied without its history row that `row` belongs to: the first one of
/// its work order into the same status whose received version is not older than the row. A record
/// written before this version did not keep that time: it is not matched. Failing that, while the
/// work order still has that status, the last such change whose author is not known yet: `row`, dated
/// after it (or without a readable time), may be its history too (the sender's clock was moved).
async fn unauthored_change_of(conn: &impl ConnectionTrait, row: &HistoryRow) -> AppResult<Option<UnauthoredChange>> {
    use crate::settings::site::instant;
    let acted_at = row.acted_at.as_deref().and_then(instant);
    let records = conn
        .query_all(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT id, action_code, details_json FROM audit_events \
              WHERE target_type = 'work_order' AND target_id = ? AND action_code IN (?, ?, ?) ORDER BY id",
            [
                row.wo_id.to_string().into(),
                AUTHOR_NOT_RECEIVED.into(),
                AUTHOR_RECEIVED_LATE.into(),
                codes::RIGHT_ENDED_SINCE.into(),
            ],
        ))
        .await?;
    let mut last: Option<UnauthoredChange> = None;
    for r in &records {
        let details: Option<String> = r.try_get("", "details_json").map_err(sync_err)?;
        let Some(details) = details.and_then(|d| serde_json::from_str::<serde_json::Value>(&d).ok()) else {
            continue;
        };
        if r.try_get::<String>("", "action_code").map_err(sync_err)? != AUTHOR_NOT_RECEIVED {
            // The author of a recorded change, received since.
            let answered = details
                .get("recorded_by_audit_event")
                .and_then(serde_json::Value::as_i64);
            if last.as_ref().is_some_and(|l| Some(l.audit_id) == answered) {
                last = None;
            }
            continue;
        }
        let says = |key: &str| details.get(key).and_then(serde_json::Value::as_str);
        if says("reason") != Some(TRANSITION_NOT_RECEIVED) || says("status") != Some(row.to_status.as_str()) {
            continue;
        }
        let Some(received) = says("work_order_updated_at").and_then(instant) else {
            continue;
        };
        let change = UnauthoredChange {
            audit_id: r.try_get("", "id").map_err(sync_err)?,
            previous_status: says("previous_status").map(str::to_string),
            certain: acted_at.is_some_and(|t| t <= received),
        };
        if change.certain {
            return Ok(Some(change));
        }
        last = Some(change);
    }
    Ok(last.filter(|_| row.wo_status == row.to_status))
}

/// The code the history row `sync_id`, just written by an inbox apply and new here, keeps on its
/// inbox row (see the module rule): the history of a change refused here ([`HISTORY_REFUSED`]), or
/// one still waiting for the status change it belongs to ([`HISTORY_AHEAD`]; written with its work
/// order, it keeps it until that work order is judged, so the history of a later version is not
/// lost). `None`: the late history of a change applied here, judged when it was written.
pub(crate) async fn history_mark(conn: &impl ConnectionTrait, sync_id: &str) -> AppResult<Option<&'static str>> {
    let Some(row) = history_row(conn, sync_id).await? else {
        return Ok(None);
    };
    let refused = conn
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT 1 AS x FROM sync_conflicts \
              WHERE entity_type = 'work_orders' AND entity_sync_id = ? AND conflict_type IN (?, ?) \
                AND instr(COALESCE(detail_message, ''), ?) > 0 LIMIT 1",
            [
                row.wo_sync_id.as_str().into(),
                codes::UNAUTHORISED.into(),
                codes::AUTHOR_UNKNOWN.into(),
                sync_id.into(),
            ],
        ))
        .await?
        .is_some();
    if refused {
        return Ok(Some(HISTORY_REFUSED));
    }
    let judged_late = unauthored_change_of(conn, &row).await?.is_some_and(|c| c.certain);
    Ok((!judged_late).then_some(HISTORY_AHEAD))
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
    match judge_row(conn, &row, change.previous_status.as_deref()).await? {
        Some(Judgement::Wait(why)) => {
            return Ok(crate::sync::grant_check::wait(format!("{}: {why}", row.what())));
        }
        Some(Judgement::Allowed) if change.certain => {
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
        Some(Judgement::EndedSince(since)) => {
            applied_since_ended(conn, &row, &since, Some(change.audit_id)).await?;
        }
        Some(Judgement::Refused(why)) => review_applied(conn, &row, &why).await?,
        // Nothing asked of its author, or not certain to be this change's: nothing to say of it.
        Some(Judgement::Allowed) | None => {}
    }
    Ok(None)
}

/// A change already applied here whose author is refused (`why`): raised for review, the work order
/// left as it is.
async fn review_applied(conn: &impl ConnectionTrait, row: &HistoryRow, why: &str) -> AppResult<()> {
    let detail = format!(
        "{}, already applied here before its author was known: {why}",
        row.what()
    );
    raise_review(conn, row, codes::UNAUTHORISED_APPLIED, detail).await
}

/// A change applied because its author still had the right when they made it: recorded, and raised
/// once for review by someone else (one review per history row). The phone has no screen to settle
/// a review (`src/mobile`): it keeps the audit record only; every PC receiving the change raises it.
async fn applied_since_ended(
    conn: &impl ConnectionTrait,
    row: &HistoryRow,
    since: &EndedSince,
    recorded_by: Option<i64>,
) -> AppResult<()> {
    record_right_ended_since(
        conn,
        row.wo_id,
        row.actor_id.unwrap_or_default(),
        &row.action,
        since,
        json!({
            "work_order_sync_id": row.wo_sync_id,
            "status": row.to_status,
            "transition_sync_id": row.sync_id,
            "recorded_by_audit_event": recorded_by,
        }),
    )
    .await?;
    if cfg!(target_os = "android") {
        return Ok(());
    }
    let detail = format!(
        "{}, applied: its author {} still had the right then; it ended on {} ({}). Check the order, then dismiss \
         with the reason.{}",
        row.what(),
        since.name,
        since.ended_at.as_deref().unwrap_or("?"),
        since.ended,
        ExecutionRight {
            author: since.name.clone(),
            acted_at: since.at.clone(),
            ended: since.ended.to_string(),
            ended_at: since.ended_at.clone(),
            before: false,
        }
        .mark()
    );
    raise_review(conn, row, codes::RIGHT_ENDED_SINCE, detail).await
}

/// Raises the review conflict `code` over the applied history row `row`.
async fn raise_review(conn: &impl ConnectionTrait, row: &HistoryRow, code: &str, detail: String) -> AppResult<()> {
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
            entity_sync_id: row.sync_id.clone(),
            operation: "upsert".to_string(),
            conflict_type: code.to_string(),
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
    Ok(())
}

/// Raises for review the start or resume of the history row `sync_id`, which the server did not accept
/// (`wo::refused_start`, which decides it and that no review covers it yet). `false`: the row, or its
/// author, is not here.
pub(crate) async fn review_not_accepted(conn: &impl ConnectionTrait, sync_id: &str) -> AppResult<bool> {
    let Some(row) = history_row(conn, sync_id).await? else {
        return Ok(false);
    };
    let (Some(author), Some(acted_at)) = (row.actor_id, row.acted_at.clone()) else {
        return Ok(false);
    };
    let name = person_name(conn, author).await?;
    let detail = format!(
        "{}: the order had been changed, the server did not accept this change by {name}.{}",
        row.what(),
        ExecutionRight {
            author: name.clone(),
            acted_at,
            ended: "not_accepted".to_string(),
            ended_at: None,
            before: false,
        }
        .mark()
    );
    let code = if row.action == "resume" {
        codes::RESUME_NOT_ACCEPTED
    } else {
        codes::START_NOT_ACCEPTED
    };
    raise_review(conn, &row, code, detail).await?;
    Ok(true)
}

/// Whether `user_id` made the change that conflict `conflict_type` on the history row `sync_id`
/// reviews, applied although their right ended since or although they did not have it, or a start
/// or resume that was not accepted: someone else settles it (`sync::queries`).
pub(crate) async fn own_change_to_review(
    conn: &impl ConnectionTrait,
    conflict_type: &str,
    sync_id: &str,
    user_id: i64,
) -> AppResult<bool> {
    if ![
        codes::RIGHT_ENDED_SINCE,
        codes::UNAUTHORISED_APPLIED,
        codes::START_NOT_ACCEPTED,
        codes::RESUME_NOT_ACCEPTED,
    ]
    .contains(&conflict_type)
    {
        return Ok(false);
    }
    Ok(conn
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT 1 AS x FROM wo_state_transition_log WHERE entity_sync_id = ? AND actor_id = ?",
            [sync_id.into(), user_id.into()],
        ))
        .await?
        .is_some())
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
/// `ot.edit` and the actor rule on its work order (see the module rule), at `completed_at` when the
/// rights held now refuse. Before the task is written.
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
    let completed_at = field(&row, "completed_at");
    match judge_author(conn, author, wo_id, Rule::Execution(OT_EDIT), None, completed_at).await? {
        Judgement::Allowed => Ok(None),
        Judgement::EndedSince(since) => {
            record_right_ended_since(
                conn,
                wo_id,
                author,
                "task_result",
                &since,
                json!({ "work_order_sync_id": wo_sync, "task_sync_id": entity_sync_id }),
            )
            .await?;
            Ok(None)
        }
        Judgement::Wait(why) => wait(format!("{what}: {why}")),
        Judgement::Refused(why) => conflict(codes::UNAUTHORISED, format!("{what}, refused here: {why}")),
    }
}

#[cfg(test)]
mod tests {
    use super::{codes, rule_of, Asks, ExecutionRight, Rule};
    use crate::rbac::permissions::{OT_CLOSE, OT_EDIT, OT_REOPEN};

    const EDIT: Asks = Asks::Of(Rule::Execution(OT_EDIT));

    #[test]
    fn the_rule_of_each_status_change() {
        let held = Some("ready");
        assert_eq!(rule_of("start", "in_progress", None, false, held), EDIT);
        assert_eq!(rule_of("resume", "in_progress", None, false, held), EDIT);
        assert_eq!(rule_of("hold", "on_hold", Some("waiting_parts"), false, held), EDIT);
        assert_eq!(rule_of("complete", "completed", None, false, held), EDIT);
        assert_eq!(
            rule_of("close", "closed", None, false, held),
            Asks::Of(Rule::Execution(OT_CLOSE))
        );
        assert_eq!(
            rule_of("cancel", "cancelled", None, false, held),
            Asks::Of(Rule::Cancel)
        );
        // The start a dépannage makes at its creation; a later normal start keeps the actor rule.
        let auto = Some(crate::wo::depannage::AUTO_REASON_CODE);
        assert_eq!(
            rule_of("start", "in_progress", auto, true, None),
            Asks::Of(Rule::DepannageStart)
        );
        // Received on a work order held here: that start keeps the actor rule.
        assert_eq!(rule_of("start", "in_progress", auto, true, held), EDIT);
        assert_eq!(rule_of("start", "in_progress", None, true, None), EDIT);
        // A hold the permit made stops the work: not judged; its reason excuses nothing else.
        for reason in [
            crate::wo::execution::PERMIT_SUSPENDED_DELAY_REASON,
            crate::wo::execution::PERMIT_ENDED_DELAY_REASON,
            crate::wo::execution::PERMIT_EXPIRED_DELAY_REASON,
        ] {
            assert_eq!(rule_of("hold", "on_hold", Some(reason), false, held), Asks::Nothing);
            assert_eq!(rule_of("complete", "completed", Some(reason), false, held), EDIT);
        }
        // Planning is outside the rule, and so is reopening what is completed or closed here.
        for (action, to) in [
            ("create", "draft"),
            ("submit", "planning"),
            ("mark_ready", "ready"),
            ("reopen", "planning"),
        ] {
            assert_eq!(rule_of(action, to, None, false, held), Asks::Nothing, "{action}");
        }
        for before in ["completed", "closed"] {
            assert_eq!(
                rule_of("reopen", "in_progress", None, false, Some(before)),
                Asks::Nothing
            );
        }
        assert_eq!(
            rule_of("reopen", "in_progress", None, false, held),
            Asks::Of(Rule::OnWo(OT_REOPEN))
        );
    }

    /// The status decides, not the word: a known word that never leads to it is impossible, a word
    /// of a newer version is judged by the status.
    #[test]
    fn the_word_of_a_row_never_excuses_its_status() {
        for (action, to) in [
            ("reopen", "completed"),
            ("mark_ready", "in_progress"),
            ("create", "closed"),
            ("hold", "cancelled"),
            ("start", "ready"),
        ] {
            assert_eq!(
                rule_of(action, to, None, false, Some("ready")),
                Asks::Impossible,
                "{action} to {to}"
            );
        }
        assert_eq!(rule_of("finish_remote", "completed", None, false, Some("ready")), EDIT);
        assert_eq!(
            rule_of("finish_remote", "closed", None, false, Some("ready")),
            Asks::Of(Rule::Execution(OT_CLOSE))
        );
        assert_eq!(
            rule_of("replan_remote", "planning", None, false, Some("ready")),
            Asks::Nothing
        );
    }

    #[test]
    fn a_conflict_carries_what_it_says_of_the_right() {
        let right = ExecutionRight {
            author: "Amel [chef]".to_string(),
            acted_at: "2026-05-01T08:00:00Z".to_string(),
            ended: "crew".to_string(),
            ended_at: Some("2026-05-02T08:00:00Z".to_string()),
            before: false,
        };
        let detail = format!("work order OT-1: applied.{}", right.mark());
        assert_eq!(ExecutionRight::of(codes::RIGHT_ENDED_SINCE, Some(&detail)), Some(right));
        assert_eq!(ExecutionRight::of("CODE_CLASH", Some(&detail)), None);
        assert_eq!(ExecutionRight::of(codes::UNAUTHORISED, Some("refused")), None);
    }
}
