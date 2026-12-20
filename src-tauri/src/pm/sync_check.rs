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
//!   the plan's anchor;
//! - an approval (a plan received approved by someone, or into approved): its approver with
//!   `pm.approve`, and four-eyes on the approver, by sync identity: neither the creator nor the
//!   proposer, the proposer recorded; a self-approval is accepted only flagged and where the
//!   plan's site opted out here (plant-wide: every site). An approval naming nobody is a
//!   `PM_CHANGE_AUTHOR_UNKNOWN` conflict;
//! - a publish (a version received published by someone, or into published): its publisher with
//!   `pm.edit`, and four-eyes the same way (neither the version's creator nor the person of its
//!   last change, one of them recorded);
//! - a change of the plan's target: `pm.edit` at the former and the new anchor, except the move an
//!   organisation publish makes of a location plan to the node replacing its own
//!   (`org::validation`), which no person makes;
//! - any other change of the content or the status: `pm.edit` at the anchor.
//!
//! Its code (renamed on a code clash), its coverage link (cleared when the covering draft is
//! deleted) and the sync bookkeeping are not judged.
//!
//! A received delete: a plan past draft, a version past draft, or either with occurrences here, is
//! never deleted here (as on this PC: `commands::pm_delete`): a `PM_CHANGE_UNAUTHORISED` conflict.
//! Otherwise the deleter (the row's `delete_requested_by`, stamped and sent before the delete) is
//! judged with `pm.delete` at the anchor.
//!
//! Refused: a `PM_CHANGE_UNAUTHORISED` sync conflict, for a person to decide in the Sync centre.
//! An author or rights not applied here yet, or a site's opt-out still arriving: the row waits. A
//! change whose author is not here at all (sent by a PC from before migration 308, or a row written
//! before it) is applied and recorded in the audit trail (`PM_CHANGE_AUTHOR_NOT_RECEIVED`), never
//! silently. Snapshot rows of a first join are not judged.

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
    /// The author does not hold the right at the plan's anchor here now, or the approval or the
    /// publish breaks four-eyes here, or a plan or version past draft is deleted.
    pub const UNAUTHORISED: &str = "PM_CHANGE_UNAUTHORISED";
    /// An approval or a publish that names nobody.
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

/// Four-eyes on a received approval or publish whose author is not shown to be a second person:
/// accepted only flagged as a self-approval and where the plan's site opted out here.
async fn self_approval_verdict(
    conn: &impl ConnectionTrait,
    what: &str,
    flagged: bool,
    anchor: Anchor,
) -> AppResult<Option<InboundVerdict>> {
    let rule = crate::pm::four_eyes::rule_at(conn, anchor).await?;
    if flagged && rule == SelfApprovalRule::Allowed {
        return Ok(None);
    }
    // The site's opt-out made on another PC and not applied here yet.
    if rule != SelfApprovalRule::Allowed {
        if let Anchor::Node(node) = anchor {
            if let Some(site) = crate::planning::weekly_schedule::planning_site_of_node(conn, node).await? {
                if crate::permit::sync_check::site_rule_change_waiting(conn, site, true).await? {
                    return wait(format!("{what}: the site's four-eyes setting is still arriving"));
                }
            }
        }
    }
    conflict(
        codes::UNAUTHORISED,
        format!(
            "{what}, refused here: four-eyes applies to this plan's site here and its author is not a second \
             person"
        ),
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
    let into_done = field(&row, status_key) == Some(done_status) && (new_here || status_changed);
    // The approval or publish this row records, new or by someone else than held here.
    let done_recorded = field(&row, done_by).is_some() && changed(local, &row, &[done_by]);
    if !new_here && !target_changed && !content_changed && !status_changed && !done_recorded {
        return Ok(None);
    }

    let what = if is_plan {
        format!("PM plan {}", field(&row, "code").unwrap_or(entity_sync_id))
    } else {
        format!("version {entity_sync_id} of a PM plan")
    };
    let anchor = if is_plan {
        payload_anchor(conn, &row).await?
    } else {
        plan_anchor_of(conn, field(&row, "pm_plan_sync_id")).await?
    };
    let Some(anchor) = anchor else {
        return wait(format!("{what}: its target is not applied here yet"));
    };

    // A row from a PC (or a write) from before migration 308 names nobody: applied, recorded. Read
    // from the received row only: a PC from before migration 308 does not send the column, and
    // the person of the last change held here did not make this one.
    let Some(changer) = field(received, "changed_by_sync_id").map(str::to_string) else {
        record_author_not_received(conn, entity_type, entity_sync_id, "change_author_not_received").await?;
        return Ok(None);
    };

    if new_here {
        let creator = field(&row, "created_by_sync_id").unwrap_or(&changer);
        if let Some(v) = judge(conn, &format!("{what}: creation"), creator, PM_CREATE, anchor).await? {
            return Ok(Some(v));
        }
    } else {
        if target_changed && !moved_to_replacing_node(conn, local, &row).await? {
            let Some(former) = payload_anchor(conn, local.unwrap_or(&row)).await? else {
                return wait(format!("{what}: its former target is not applied here yet"));
            };
            for at in [former, anchor] {
                if let Some(v) = judge(conn, &format!("{what}: target change"), &changer, PM_EDIT, at).await? {
                    return Ok(Some(v));
                }
            }
        }
        let other_status = status_changed && !into_done;
        if content_changed || other_status {
            if let Some(v) = judge(conn, &format!("{what}: change"), &changer, PM_EDIT, anchor).await? {
                return Ok(Some(v));
            }
        }
    }

    // The approval (plan) or the publish (version).
    if into_done || done_recorded {
        let step = if is_plan { "approval" } else { "publish" };
        let what = format!("{what}: {step}");
        let Some(by) = field(&row, done_by) else {
            return conflict(codes::AUTHOR_UNKNOWN, format!("{what}: it does not say who made it"));
        };
        let permission = if is_plan { PM_APPROVE } else { PM_EDIT };
        if let Some(v) = judge(conn, &what, by, permission, anchor).await? {
            return Ok(Some(v));
        }
        let creator = field(&row, "created_by_sync_id");
        let second = if is_plan {
            // The approval stamps the approver as the last changer: the one held here is compared.
            let held_changer = local.and_then(|l| field(l, "changed_by_sync_id"));
            crate::pm::four_eyes::approver_is_second_person(
                field(&row, "proposed_by_sync_id").as_ref(),
                &[creator.as_ref(), held_changer.as_ref()],
                &by,
            )
        } else {
            crate::pm::four_eyes::publisher_is_second_person(&[creator.as_ref(), Some(&changer.as_str())], &by)
        };
        if !second {
            let flag_key = if is_plan { "self_approved" } else { "self_published" };
            return self_approval_verdict(conn, &what, flag(&row, flag_key), anchor).await;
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
