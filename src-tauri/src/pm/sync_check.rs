//! PM plans and versions received by synchronisation, re-checked against who made the change
//! (`sync::apply_hooks`; migration 308 records the people).
//!
//! On the PC where it is made, a plan or version change needs its right at the plan's anchor
//! (`pm::access`: its equipment's site, its location; plant-wide for a family or a criticality
//! group) and an approval or a publish is four-eyes where the site did not opt out
//! (`pm::four_eyes`). A person whose right was withdrawn on another PC can still act on a PC that
//! has not received the withdrawal. On arrival, the same rule is judged again, **with the rights
//! the author holds here now** (`auth::scope::access_map_now`; an account disabled or deleted here
//! holds none), the author being the person of the row's last change (`changed_by`, as received:
//! never the one held here):
//! - a plan or version new here: its creator (`created_by`, else `changed_by`) with `pm.create` at
//!   the plan's anchor, also when the change does not say who made it;
//! - its status: only steps a PC can make (`pm::queries::lifecycle_transition_allowed`; several
//!   steps made elsewhere arrive as one change): a step back or an unknown status is refused;
//! - an approval (a plan received approved by someone, or reaching approved, active or suspended
//!   from a draft or a proposal, or new here past it): its approver with `pm.approve`, and
//!   four-eyes on the approver, by sync identity: neither its creator, proposer or last editor as
//!   received or as held here, the proposer recorded; a self-approval is accepted only flagged and
//!   where the plan's site opted out here (plant-wide: every site). An approval naming nobody, or
//!   one that clears who wrote the plan, is refused;
//! - a publish (a version received published by someone, or reaching published or superseded from
//!   a draft, or new here past it): its publisher with `pm.edit`, four-eyes the same way (neither
//!   the version's creator nor its last editor, one of them recorded; a version received
//!   superseded is not compared with the person of that change, who published the next version),
//!   and a version published (or received superseded) only on a plan approved, active or
//!   suspended here, or retired for a superseded one (waits while a change of the plan is
//!   received and not applied, or held as a conflict); the publisher of a version held here
//!   never changes;
//! - a change of the plan's target: `pm.edit` at the former and the new anchor, except the move an
//!   organisation publish makes of a location plan to the node replacing its own
//!   (`org::validation`), which no person makes;
//! - its coverage link: `pm.edit` (cleared: `pm.edit` or `pm.delete`, the delete of the covering
//!   draft clears it); its current version cleared alone: `pm.edit` or `pm.delete` (the delete of
//!   that version); a version moved to another plan is refused (never done on a PC);
//! - any other change of the content or the status: `pm.edit` at the anchor.
//!
//! Its code (renamed on a code clash) and the sync bookkeeping are not judged.
//!
//! A received delete: a plan past draft, a version past draft, or either with occurrences here, is
//! never deleted here (as on this PC: `commands::pm_delete`): a `PM_CHANGE_UNAUTHORISED` conflict.
//! Otherwise the deleter (the row's `delete_requested_by`, stamped and sent before the delete) is
//! judged with `pm.delete` at the anchor; while that stamp is received but not applied here, the
//! delete waits.
//!
//! Refused: a `PM_CHANGE_UNAUTHORISED` sync conflict, for a person to decide in the Sync centre;
//! a change (or an approval, a publish) whose author column is sent but names nobody:
//! `PM_CHANGE_AUTHOR_UNKNOWN`. An author or rights not applied here yet, or a site's opt-out
//! still arriving: the row waits. A change from a PC from before migration 308 (the column is not
//! sent) is applied and recorded in the audit trail (`PM_CHANGE_AUTHOR_NOT_RECEIVED`, kept on
//! this PC), never silently; its approval or publish is still judged. Snapshot rows of a first
//! join are not judged.

use sea_orm::{ConnectionTrait, DbBackend, Statement};
use serde_json::{json, Value};

use crate::auth::scope::Anchor;
use crate::errors::{AppError, AppResult};
use crate::permit::sync_check::{conflict, field, flag, local_id, local_user, local_wire, overlay, wait, Payload};
use crate::rbac::permissions::{PM_APPROVE, PM_CREATE, PM_DELETE, PM_EDIT};
use crate::reliability::study::decisions::SelfApprovalRule;
use crate::settings::site::InboundVerdict;

/// Conflict codes (shown in the sync centre, `sync.conflictKind`).
pub(crate) mod codes {
    /// The author does not hold the right at the plan's anchor here now, the approval or the
    /// publish breaks four-eyes here, the status skips a step a person makes, or a plan or version
    /// past draft (or with occurrences here) is deleted.
    pub const UNAUTHORISED: &str = "PM_CHANGE_UNAUTHORISED";
    /// A change, an approval or a publish whose author column names nobody.
    pub const AUTHOR_UNKNOWN: &str = "PM_CHANGE_AUTHOR_UNKNOWN";
}

/// Audit code of a change applied without its author here (see the module rule).
pub(crate) const AUTHOR_NOT_RECEIVED: &str = "PM_CHANGE_AUTHOR_NOT_RECEIVED";

/// The plan's content judged with `pm.edit` (wire keys; its status and approval apart).
const PLAN_CONTENT_KEYS: &[&str] = &[
    "title",
    "description",
    "strategy_type",
    "criticality_value_sync_id",
    "assigned_team_sync_id",
    "requires_shutdown",
    "requires_permit",
    "is_active",
    "current_version_sync_id",
];

/// The plan's target (judged at the former and the new anchor).
const PLAN_TARGET_KEYS: &[&str] = &["asset_scope_type", "asset_scope_sync_id"];

/// The version's content judged with `pm.edit` (its status apart).
const VERSION_CONTENT_KEYS: &[&str] = &[
    "effective_from",
    "effective_to",
    "trigger_definition_json",
    "task_package_json",
    "required_parts_json",
    "required_skills_json",
    "required_tools_json",
    "estimated_duration_hours",
    "planned_crew_size",
    "estimated_labor_cost",
    "estimated_parts_cost",
    "estimated_service_cost",
    "change_reason",
];

fn sync_err(e: impl std::fmt::Display) -> AppError {
    AppError::SyncError(format!("PM re-check of a received row: {e}"))
}

fn value<'a>(p: Option<&'a Payload>, key: &str) -> &'a Value {
    p.and_then(|p| p.get(key)).unwrap_or(&Value::Null)
}

fn changed(local: Option<&Payload>, row: &Payload, keys: &[&str]) -> bool {
    keys.iter().any(|k| value(local, k) != value(Some(row), k))
}

/// The anchor of a plan as a payload names its target; `None`: its equipment or location is not
/// applied here yet.
async fn payload_anchor(conn: &impl ConnectionTrait, plan: &Payload) -> AppResult<Option<Anchor>> {
    let scope_type = field(plan, "asset_scope_type").unwrap_or_default().to_lowercase();
    let table = match scope_type.as_str() {
        "equipment" => "equipment",
        "location" => "org_nodes",
        _ => return Ok(Some(Anchor::Plant)),
    };
    let Some(target) = field(plan, "asset_scope_sync_id") else {
        return Ok(Some(Anchor::Unknown));
    };
    let Some(id) = local_id(conn, table, target).await? else {
        return Ok(None);
    };
    crate::pm::access::target_anchor(conn, &scope_type, Some(id))
        .await
        .map(Some)
}

/// The anchor of the plan `plan_sync` held here (`None`: not here).
async fn plan_anchor_of(conn: &impl ConnectionTrait, plan_sync: Option<&str>) -> AppResult<Option<Anchor>> {
    let Some(plan_sync) = plan_sync else {
        return Ok(None);
    };
    match local_id(conn, "pm_plans", plan_sync).await? {
        Some(plan) => crate::pm::access::plan_anchor(conn, plan).await.map(Some),
        None => Ok(None),
    }
}

/// `person_sync` judged with `permission` at `anchor`, with the rights held here now: `None` when
/// allowed, else the verdict (waiting while that person or their rights may still arrive).
async fn judge(
    conn: &impl ConnectionTrait,
    what: &str,
    person_sync: &str,
    permission: &str,
    anchor: Anchor,
) -> AppResult<Option<InboundVerdict>> {
    let Some(person) = local_user(conn, person_sync).await? else {
        return wait(format!("{what}: its author {person_sync} is not applied here yet"));
    };
    let account = conn
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT COALESCE(is_active, 0) AS active, deleted_at, \
                    COALESCE(NULLIF(TRIM(display_name), ''), username) AS name \
               FROM user_accounts WHERE id = ?",
            [person.into()],
        ))
        .await?
        .ok_or_else(|| sync_err("account vanished"))?;
    let name: Option<String> = account.try_get("", "name").map_err(sync_err)?;
    let name = name.unwrap_or_else(|| person_sync.to_string());
    let active: i64 = account.try_get("", "active").map_err(sync_err)?;
    let deleted: Option<String> = account.try_get("", "deleted_at").map_err(sync_err)?;
    // An account disabled or deleted here holds no right now.
    if active == 0 || deleted.is_some() {
        return conflict(
            codes::UNAUTHORISED,
            format!("{what}, refused here: its author {name} has no active account here now"),
        );
    }
    let Ok(user) = i32::try_from(person) else {
        return conflict(
            codes::UNAUTHORISED,
            format!("{what}, refused here: its author {name} is not a valid account here"),
        );
    };
    let map = crate::auth::scope::access_map_now(conn, user).await?;
    let scope = map.scope_of(permission);
    let why = match crate::auth::scope::check_anchor(conn, &scope, permission, anchor).await {
        Ok(()) => return Ok(None),
        Err(e @ (AppError::PermissionDenied(_) | AppError::Permission { .. } | AppError::OrgValidationFailed(_))) => {
            e.to_string()
        }
        Err(other) => return Err(other),
    };
    if crate::permit::sync_check::rights_may_still_arrive(conn, person_sync, permission).await? {
        return wait(format!("{what}: the rights of its author {name} are still arriving"));
    }
    conflict(
        codes::UNAUTHORISED,
        format!("{what}, refused here: its author {name} ({permission}): {why}"),
    )
}

/// Whether the plans of `site` may be decided alone here, or a change that would allow it is received
/// and not applied yet: the plan rule switched on, or the shared rule where the plans follow it.
async fn opt_out_here_or_arriving(conn: &impl ConnectionTrait, site: i64) -> AppResult<bool> {
    use crate::permit::sync_check::site_rule_change_waiting_for;
    use crate::pm::four_eyes::{follows_shared_rule, plan_rule_of_site, PLAN_SELF_APPROVAL_SETTING};
    if plan_rule_of_site(conn, site).await? == SelfApprovalRule::Allowed
        || site_rule_change_waiting_for(conn, site, PLAN_SELF_APPROVAL_SETTING, true).await?
    {
        return Ok(true);
    }
    let shared = crate::reliability::study::decisions::SELF_APPROVAL_SETTING;
    Ok(follows_shared_rule(conn, site).await? && site_rule_change_waiting_for(conn, site, shared, true).await?)
}

/// Four-eyes on a received approval or publish whose author is not shown to be a second person
/// (`why`): accepted only flagged as a self-approval and where the plan's site opted out here.
async fn self_approval_verdict(
    conn: &impl ConnectionTrait,
    what: &str,
    why: &str,
    flagged: bool,
    anchor: Anchor,
) -> AppResult<Option<InboundVerdict>> {
    let rule = crate::pm::four_eyes::rule_at(conn, anchor).await?;
    if flagged && rule == SelfApprovalRule::Allowed {
        return Ok(None);
    }
    if rule != SelfApprovalRule::Allowed {
        // The site's opt-out made on another PC and not applied here yet: the plan rule, or the shared
        // one where the plans follow it. A plan without a site needs it at every site
        // (`pm::four_eyes::rule_at`): waited for only when no site stays strict without one coming.
        let site = match anchor {
            Anchor::Node(node) => crate::planning::weekly_schedule::planning_site_of_node(conn, node).await?,
            Anchor::Unknown | Anchor::Plant => None,
        };
        let sites = match site {
            Some(site) => vec![site],
            None => crate::settings::site::planning_sites(conn).await?,
        };
        let mut arriving = !sites.is_empty();
        for site in sites {
            if !opt_out_here_or_arriving(conn, site).await? {
                arriving = false;
                break;
            }
        }
        if arriving {
            return wait(format!("{what}: the site's four-eyes setting is still arriving"));
        }
        return conflict(
            codes::UNAUTHORISED,
            format!("{what}, refused here: {why}, and four-eyes applies to this plan's site here"),
        );
    }
    conflict(
        codes::UNAUTHORISED,
        format!("{what}, refused here: {why}, and it is not recorded as a self-approval"),
    )
}

/// Records a change applied without its author here (see the module rule).
async fn record_author_not_received(
    conn: &impl ConnectionTrait,
    entity_type: &str,
    entity_sync_id: &str,
    reason: &str,
) -> AppResult<()> {
    tracing::warn!(
        entity_type,
        entity_sync_id,
        reason,
        "received PM change applied without its author here"
    );
    crate::audit::writer::write_audit_event_in(
        conn,
        crate::audit::writer::AuditEventInput {
            action_code: AUTHOR_NOT_RECEIVED.to_string(),
            target_type: Some(target_type(entity_type).to_string()),
            target_id: Some(entity_sync_id.to_string()),
            actor_id: None,
            auth_context: "system".to_string(),
            result: "success".to_string(),
            before_hash: None,
            after_hash: None,
            retention_class: "security".to_string(),
            details_json: Some(
                json!({ "entity_type": entity_type, "entity_sync_id": entity_sync_id, "reason": reason }),
            ),
        },
    )
    .await?;
    Ok(())
}

fn target_type(entity_type: &str) -> &'static str {
    if entity_type == "pm_plans" {
        "pm_plan"
    } else {
        "pm_plan_version"
    }
}

/// The plan statuses (`pm::queries::lifecycle_transition_allowed`).
const PLAN_STATUSES: &[&str] = &["draft", "proposed", "approved", "active", "suspended", "retired"];

/// Plan statuses reached only through an approval from a draft or a proposal.
const PLAN_APPROVED_STATUSES: &[&str] = &["approved", "active", "suspended"];

/// The version statuses: a draft is published, a published version is superseded by the next.
const VERSION_STATUSES: &[&str] = &["draft", "published", "superseded"];

/// Whether a version may go from `from` to `to` in one or more local steps.
fn version_status_reachable(from: &str, to: &str) -> bool {
    matches!(
        (from, to),
        ("draft", "published") | ("draft", "superseded") | ("published", "superseded")
    ) || from == to
}

/// Whether a plan may go from `from` to `to` in one or more local steps (several steps made on
/// another PC arrive as one change).
fn plan_status_reachable(from: &str, to: &str) -> bool {
    let mut seen = vec![from];
    let mut i = 0;
    while i < seen.len() {
        let here = seen[i];
        for next in PLAN_STATUSES {
            if !seen.contains(next) && crate::pm::queries::lifecycle_transition_allowed(here, next) {
                seen.push(*next);
            }
        }
        i += 1;
    }
    seen.contains(&to)
}

/// The author key of a received row: absent (a PC from before migration 308 does not send the
/// column), present but naming nobody, or naming someone.
enum Received<'a> {
    Absent,
    Nobody,
    Person(&'a str),
}

fn received_person<'a>(received: &'a Payload, key: &str) -> Received<'a> {
    match received.get(key) {
        None => Received::Absent,
        Some(_) => field(received, key).map_or(Received::Nobody, Received::Person),
    }
}

/// Whether an upsert of `entity_type` / `entity_sync_id` received here is not applied yet
/// (`statuses`: the inbox states that count).
async fn inbox_upsert_waiting(
    conn: &impl ConnectionTrait,
    entity_type: &str,
    entity_sync_id: &str,
    statuses: &str,
) -> AppResult<bool> {
    Ok(conn
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            format!(
                "SELECT 1 AS w FROM sync_inbox WHERE entity_type = ? AND entity_sync_id = ? \
                 AND operation = 'upsert' AND apply_status IN ({statuses}) LIMIT 1"
            ),
            [entity_type.into(), entity_sync_id.into()],
        ))
        .await?
        .is_some())
}

/// `person_sync` judged with `permission`, else with `alternative` (a change two local commands
/// make, under either right): accepted when either passes; otherwise a wait on either right is
/// kept, else the first refusal.
async fn judge_either(
    conn: &impl ConnectionTrait,
    what: &str,
    person_sync: &str,
    permission: &str,
    alternative: &str,
    anchor: Anchor,
) -> AppResult<Option<InboundVerdict>> {
    let Some(first) = judge(conn, what, person_sync, permission, anchor).await? else {
        return Ok(None);
    };
    match judge(conn, what, person_sync, alternative, anchor).await? {
        None => Ok(None),
        Some(InboundVerdict::Defer(why)) if matches!(first, InboundVerdict::Conflict { .. }) => wait(why),
        Some(_) => Ok(Some(first)),
    }
}

/// A received plan or version, before it is written (see the module rule). `Some` stops the apply.
pub(crate) async fn inbound_check(
    conn: &impl ConnectionTrait,
    entity_type: &str,
    entity_sync_id: &str,
    received: &Payload,
) -> AppResult<Option<InboundVerdict>> {
    if crate::sync::materialize::applying_snapshot_row() {
        return Ok(None);
    }
    let is_plan = entity_type == "pm_plans";
    let local = local_wire(conn, entity_type, entity_sync_id).await?;
    let local = local.as_ref();
    let row = overlay(local, received);
    let (status_key, done_status, done_by, content_keys) = if is_plan {
        ("lifecycle_status", "approved", "approved_by_sync_id", PLAN_CONTENT_KEYS)
    } else {
        ("status", "published", "published_by_sync_id", VERSION_CONTENT_KEYS)
    };
    let new_here = local.is_none();
    let target_changed = is_plan && !new_here && changed(local, &row, PLAN_TARGET_KEYS);
    let content_changed = changed(local, &row, content_keys);
    let status_changed = changed(local, &row, &[status_key]);
    // A version moved to another plan (never done on a PC) and a plan's coverage link.
    let plan_changed = !is_plan && !new_here && changed(local, &row, &["pm_plan_sync_id"]);
    let coverage_changed = is_plan && !new_here && changed(local, &row, &["covered_by_plan_sync_id"]);
    let status = field(&row, status_key).unwrap_or_default().to_string();
    let held_status = local.and_then(|l| field(l, status_key)).map(str::to_string);
    // The approval or publish this row records, new or by someone else than held here.
    let done_recorded = field(&row, done_by).is_some() && changed(local, &row, &[done_by]);
    if !new_here
        && !target_changed
        && !content_changed
        && !status_changed
        && !done_recorded
        && !coverage_changed
        && !plan_changed
    {
        return Ok(None);
    }

    let what = if is_plan {
        format!("PM plan {}", field(&row, "code").unwrap_or(entity_sync_id))
    } else {
        format!("version {entity_sync_id} of a PM plan")
    };
    if plan_changed {
        return conflict(
            codes::UNAUTHORISED,
            format!("{what}, refused here: a version never moves to another plan"),
        );
    }
    // The status, in steps a PC can make: several steps arrive as one change; a step back or an
    // unknown status is never made by a person.
    let statuses: &[&str] = if is_plan { PLAN_STATUSES } else { VERSION_STATUSES };
    let reachable = |from: &str, to: &str| {
        if is_plan {
            plan_status_reachable(from, to)
        } else {
            version_status_reachable(from, to)
        }
    };
    if (new_here || status_changed) && !statuses.contains(&status.as_str()) {
        return conflict(
            codes::UNAUTHORISED,
            format!("{what}, refused here: its status \"{status}\" is not a status a person sets"),
        );
    }
    if let (true, Some(from)) = (status_changed, held_status.as_deref()) {
        if statuses.contains(&from) && !reachable(from, &status) {
            return conflict(
                codes::UNAUTHORISED,
                format!("{what}, refused here: its status cannot go from {from} to {status}"),
            );
        }
    }
    // An approval (plan) or a publish (version) the change goes through: into it or past it from
    // a status before it (a draft or a proposal received active), or a new row past it.
    let before_done = |s: Option<&str>| {
        if is_plan {
            matches!(s, None | Some("draft" | "proposed"))
        } else {
            matches!(s, None | Some("draft"))
        }
    };
    let past_done = if is_plan {
        PLAN_APPROVED_STATUSES.contains(&status.as_str())
    } else {
        matches!(status.as_str(), "published" | "superseded")
    };
    let through_done = (new_here || status_changed) && past_done && before_done(held_status.as_deref());
    let needs_done = through_done || done_recorded;

    // Who published a version never changes once held here.
    if !is_plan {
        if let Some(held_by) = local.and_then(|l| field(l, "published_by_sync_id")) {
            if field(&row, "published_by_sync_id") != Some(held_by) {
                return conflict(
                    codes::UNAUTHORISED,
                    format!("{what}, refused here: it names another publisher than the one held here"),
                );
            }
        }
    }

    let anchor = if is_plan {
        payload_anchor(conn, &row).await?
    } else {
        plan_anchor_of(conn, field(&row, "pm_plan_sync_id")).await?
    };
    let Some(anchor) = anchor else {
        // A version whose plan is not held here yet is left to the parent check of the apply: it
        // defers the row naming the plan it waits for (`MISSING_PARENT`), and this check runs again
        // when the plan has arrived.
        if !is_plan {
            if let Some(plan_sync) = field(&row, "pm_plan_sync_id") {
                if local_id(conn, "pm_plans", plan_sync).await?.is_none() {
                    return Ok(None);
                }
            }
        }
        return wait(format!("{what}: its target is not applied here yet"));
    };

    // Who made the change: absent from a PC from before migration 308 (applied, recorded, the
    // approval or publish still judged); present but naming nobody, for a change a person makes:
    // refused. Read from the received row only: the person of the last change held here did not
    // make this one.
    let changer = match received_person(received, "changed_by_sync_id") {
        Received::Person(p) => Some(p.to_string()),
        Received::Absent => {
            record_author_not_received(conn, entity_type, entity_sync_id, "change_author_not_received").await?;
            None
        }
        Received::Nobody => {
            let other_status = status_changed && status != done_status;
            if new_here || target_changed || content_changed || other_status || coverage_changed {
                return conflict(
                    codes::AUTHOR_UNKNOWN,
                    format!("{what}: it does not say who made the change"),
                );
            }
            None
        }
    };

    // A creation is judged with its creator, also when the change does not say who made it.
    if new_here {
        if let Some(creator) = field(&row, "created_by_sync_id").or(changer.as_deref()) {
            if let Some(v) = judge(conn, &format!("{what}: creation"), creator, PM_CREATE, anchor).await? {
                return Ok(Some(v));
            }
        }
    }
    if let (false, Some(changer)) = (new_here, changer.as_deref()) {
        if target_changed && !moved_to_replacing_node(conn, local, &row).await? {
            let Some(former) = payload_anchor(conn, local.unwrap_or(&row)).await? else {
                return wait(format!("{what}: its former target is not applied here yet"));
            };
            for at in [former, anchor] {
                if let Some(v) = judge(conn, &format!("{what}: target change"), changer, PM_EDIT, at).await? {
                    return Ok(Some(v));
                }
            }
        }
        // The step into approved or published is the approver's or the publisher's (below);
        // any other status step (activation, suspension, retirement, superseded) is an edit.
        let other_status = status_changed && status != done_status;
        // The current version cleared alone: the delete of that draft version (`pm.delete`)
        // or an edit.
        let only_current_cleared = is_plan
            && !other_status
            && changed(local, &row, &["current_version_sync_id"])
            && field(&row, "current_version_sync_id").is_none()
            && !PLAN_CONTENT_KEYS
                .iter()
                .filter(|k| **k != "current_version_sync_id")
                .any(|k| changed(local, &row, &[*k]));
        if only_current_cleared {
            let v = judge_either(conn, &format!("{what}: change"), changer, PM_EDIT, PM_DELETE, anchor).await?;
            if v.is_some() {
                return Ok(v);
            }
        } else if content_changed || other_status {
            if let Some(v) = judge(conn, &format!("{what}: change"), changer, PM_EDIT, anchor).await? {
                return Ok(Some(v));
            }
        }
        // The coverage link: set by an edit, cleared also by the delete of the covering draft.
        if coverage_changed {
            let v = if field(&row, "covered_by_plan_sync_id").is_none() {
                judge_either(conn, &format!("{what}: coverage"), changer, PM_EDIT, PM_DELETE, anchor).await?
            } else {
                judge(conn, &format!("{what}: coverage"), changer, PM_EDIT, anchor).await?
            };
            if v.is_some() {
                return Ok(v);
            }
        }
    }

    // A version published here only on a plan approved (or active, suspended) here; one received
    // superseded was published first (a draft is never superseded), on a plan since maybe retired.
    if !is_plan && through_done && matches!(status.as_str(), "published" | "superseded") {
        if let Some(plan_sync) = field(&row, "pm_plan_sync_id") {
            let plan_status = match local_id(conn, "pm_plans", plan_sync).await? {
                Some(plan) => conn
                    .query_one(Statement::from_sql_and_values(
                        DbBackend::Sqlite,
                        "SELECT lifecycle_status FROM pm_plans WHERE id = ?",
                        [plan.into()],
                    ))
                    .await?
                    .map(|r| r.try_get::<String>("", "lifecycle_status"))
                    .transpose()
                    .map_err(sync_err)?,
                None => None,
            };
            let plan_ok = match plan_status.as_deref() {
                Some("approved" | "active" | "suspended") => true,
                Some("retired") => status == "superseded",
                _ => false,
            };
            if !plan_ok {
                if inbox_upsert_waiting(conn, "pm_plans", plan_sync, "'pending', 'deferred', 'conflict'").await? {
                    return wait(format!("{what}: publish: its plan's approval is still arriving"));
                }
                return conflict(
                    codes::UNAUTHORISED,
                    format!(
                        "{what}: publish, refused here: its plan is {} here, not approved",
                        plan_status.as_deref().unwrap_or("not held")
                    ),
                );
            }
        }
    }

    // The approval (plan) or the publish (version), judged whatever else the row says.
    if needs_done {
        let step = if is_plan { "approval" } else { "publish" };
        let what = format!("{what}: {step}");
        let Some(by) = field(&row, done_by) else {
            return conflict(codes::AUTHOR_UNKNOWN, format!("{what}: it does not say who made it"));
        };
        let permission = if is_plan { PM_APPROVE } else { PM_EDIT };
        if let Some(v) = judge(conn, &what, by, permission, anchor).await? {
            return Ok(Some(v));
        }
        // The people it is compared with, as received and as held here: a change that clears one
        // held here is refused (it would hide an author).
        let author_keys: &[&str] = if is_plan {
            &["created_by_sync_id", "proposed_by_sync_id"]
        } else {
            &["created_by_sync_id", "changed_by_sync_id"]
        };
        for key in author_keys {
            if local.and_then(|l| field(l, key)).is_some() && matches!(received_person(received, key), Received::Nobody)
            {
                return conflict(
                    codes::UNAUTHORISED,
                    format!("{what}, refused here: it clears who wrote it ({key})"),
                );
            }
        }
        let held = |key: &str| local.and_then(|l| field(l, key));
        let creator = field(&row, "created_by_sync_id");
        let held_creator = held("created_by_sync_id");
        let held_changer = held("changed_by_sync_id");
        let (second, why) = if is_plan {
            let proposer = field(&row, "proposed_by_sync_id");
            let held_proposer = held("proposed_by_sync_id");
            let second = crate::pm::four_eyes::approver_is_second_person(
                proposer.as_ref(),
                &[
                    creator.as_ref(),
                    held_creator.as_ref(),
                    held_proposer.as_ref(),
                    held_changer.as_ref(),
                ],
                &by,
            );
            let why = if proposer.is_none() {
                "who proposed it is not recorded"
            } else {
                "its approver created, proposed or last changed it"
            };
            (second, why)
        } else {
            // The person of the received change is the publisher's only for a publish: a version
            // superseded is changed by whoever published the next one (`pm::queries`).
            let changer = if status == "published" {
                field(&row, "changed_by_sync_id")
            } else {
                None
            };
            let second = crate::pm::four_eyes::publisher_is_second_person(
                &[
                    creator.as_ref(),
                    changer.as_ref(),
                    held_creator.as_ref(),
                    held_changer.as_ref(),
                ],
                &by,
            );
            let why = if creator.is_none() && changer.is_none() {
                "who wrote it is not recorded"
            } else {
                "its publisher wrote it"
            };
            (second, why)
        };
        if !second {
            let flag_key = if is_plan { "self_approved" } else { "self_published" };
            return self_approval_verdict(conn, &what, why, flag(&row, flag_key), anchor).await;
        }
    }
    Ok(None)
}

/// Whether a plan's target moved off a location deleted here to the node replacing it (an
/// organisation publish, `org::validation`); waits (`Err` never) are read as "not that move": the
/// change is then judged as a person's.
async fn moved_to_replacing_node(
    conn: &impl ConnectionTrait,
    local: Option<&Payload>,
    row: &Payload,
) -> AppResult<bool> {
    let location = |p: &Payload| field(p, "asset_scope_type").is_some_and(|t| t.eq_ignore_ascii_case("location"));
    let Some(local) = local else {
        return Ok(false);
    };
    if !location(local) || !location(row) {
        return Ok(false);
    }
    Ok(crate::permit::sync_check::site_moved_to_replacing_node(
        conn,
        field(local, "asset_scope_sync_id"),
        field(row, "asset_scope_sync_id"),
    )
    .await?
    .unwrap_or(false))
}

/// A received delete of a plan or version (see the module rule). `Some` stops it.
pub(crate) async fn inbound_delete_check(
    conn: &impl ConnectionTrait,
    entity_type: &str,
    entity_sync_id: &str,
) -> AppResult<Option<InboundVerdict>> {
    let Some(local) = local_wire(conn, entity_type, entity_sync_id).await? else {
        return Ok(None);
    };
    let Some(id) = local_id(conn, entity_type, entity_sync_id).await? else {
        return Ok(None);
    };
    let is_plan = entity_type == "pm_plans";
    let (what, status, occurrences_sql) = if is_plan {
        (
            format!("PM plan {}: delete", field(&local, "code").unwrap_or(entity_sync_id)),
            field(&local, "lifecycle_status"),
            "SELECT COUNT(*) AS cnt FROM pm_occurrences WHERE pm_plan_id = ?",
        )
    } else {
        (
            format!("version {entity_sync_id} of a PM plan: delete"),
            field(&local, "status"),
            "SELECT COUNT(*) AS cnt FROM pm_occurrences WHERE plan_version_id = ?",
        )
    };
    if status != Some("draft") {
        return conflict(
            codes::UNAUTHORISED,
            format!(
                "{what}, refused here: it is {} here, and only a draft is deleted",
                status.unwrap_or("?")
            ),
        );
    }
    let occurrences: i64 = conn
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            occurrences_sql,
            [id.into()],
        ))
        .await?
        .map(|r| r.try_get("", "cnt"))
        .transpose()
        .map_err(sync_err)?
        .unwrap_or(0);
    if occurrences > 0 {
        return conflict(
            codes::UNAUTHORISED,
            format!("{what}, refused here: it has {occurrences} generated occurrence(s) here"),
        );
    }
    // Who deletes is stamped on the row and sent just before the delete: while that change is
    // received but not applied here (waiting, or held as a conflict), the delete waits for it.
    if inbox_upsert_waiting(conn, entity_type, entity_sync_id, "'pending', 'deferred', 'conflict'").await? {
        return wait(format!("{what}: who deletes it is still arriving"));
    }
    let Some(deleter) = field(&local, "delete_requested_by_sync_id").map(str::to_string) else {
        record_author_not_received(conn, entity_type, entity_sync_id, "delete_author_not_received").await?;
        return Ok(None);
    };
    let anchor = if is_plan {
        crate::pm::access::plan_anchor(conn, id).await?
    } else {
        match plan_anchor_of(conn, field(&local, "pm_plan_sync_id")).await? {
            Some(anchor) => anchor,
            None => return Ok(None),
        }
    };
    judge(conn, &what, &deleter, PM_DELETE, anchor).await
}
