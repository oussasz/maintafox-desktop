//! Work-order lines and close-out details received by synchronisation, re-checked against who
//! made them (L5-08c, remaining lines; `sync::apply_hooks`, migration 309 records the people).
//!
//! On the PC where it is made, a line of a work order needs the right its command checks at the
//! work order's site, and, for an execution action, the execution-actor rule
//! (`wo::execution_actor`: its assignee, a member of its team, its planner, or an `ot.approve`
//! holder at its site). A person whose right or assignment was withdrawn on another PC can still
//! act on a PC that has not received the withdrawal. On arrival, the same rule is judged again,
//! with the rights the author holds here now, or, when those refuse, with the ones they held at the
//! time of the change ([`time_of_change`]: applied, and recorded in the audit trail,
//! `WO_EXECUTION_RIGHT_ENDED_SINCE`; `wo::execution_actor_sync::judge_author`), on the work order as
//! written here. The author is
//! the person of the line's last change as received (`changed_by`; never the one held here):
//! - a part line (`work_order_parts`), a tool (`work_order_tools`), a downtime segment
//!   (`work_order_downtime_segments`): `ot.edit` and the actor rule (`add_part`, `add_wo_tool`,
//!   `open_downtime`, ...). A part line whose change is only a planning one (cancelled, made
//!   required or optional: `cancel_planned_part`, `set_planned_part_required`): `ot.edit` at the
//!   site. A part line whose change is only what the store writes (issued, reserved, used
//!   quantities, location, status, cost, "à sortir": `issue_wo_part_to_issue`,
//!   `cancel_wo_part_to_issue`): also accepted from a holder of `inv.manage` plant-wide;
//! - a labour entry (`work_order_interveners`): `ot.edit` at the site and the labour rule (someone
//!   who does not carry the work order out books their own hours only). An entry only ended while
//!   its work order is closed or cancelled here is the end that close or cancellation writes,
//!   judged with that status change (`wo::execution_actor_sync::judge_received_transition`);
//! - a failure coding (`work_order_failure_details`): `ot.edit` and the actor rule (close-out
//!   details); on a work order closed here before this change, the coding completed after the
//!   close (`wo::post_close_coding`): `ot.edit` at the site;
//! - the root cause and corrective action of a work order (`work_orders.rca_changed_by_id`,
//!   [`inbound_rca_check`]): `ot.edit` and the actor rule (`update_wo_rca`);
//! - a data-integrity repair (a failure mode cleared, a downtime segment's times corrected,
//!   `data_integrity::repair`): also accepted from a holder of `integrity.repair` plant-wide.
//!
//! A line is judged when it is new here, when a column its author answers for changes (the guards
//! of `sync::signing_rules`), or when it names another author than the one held here. Columns the
//! store, a receipt or the application write after that person (a store issue, a hors-stock
//! receipt, a valuation, the downtime ended at the last lock removal) keep the line's author and
//! are not judged as theirs.
//!
//! Refused: a `WO_EXECUTION_UNAUTHORISED` sync conflict, the reason named, for a person to decide
//! in the Sync centre. An author or rights not applied here yet: the row waits. A change that
//! names nobody while a column its author answers for changes on a line held here
//! (`WO_EXECUTION_AUTHOR_UNKNOWN`), or that clears the author held here
//! (`WO_EXECUTION_UNAUTHORISED`), is refused: the server asks no signature of nobody. A line
//! without the author column (sent by a PC from before migration 309), or a new line naming nobody,
//! is applied and recorded in the audit trail (`WO_EXECUTION_AUTHOR_NOT_RECEIVED`, kept on this
//! PC, target the work order), never silently, as a task result without its author.
//! Lines received with their work order's own creation (in its group, new here) are part of that
//! creation (made by the command creating the work order: a planner, a PM generation, a request's
//! conversion) and are not judged as line changes. Snapshot history of a first join is not judged.
//! A received delete of a line is not judged here: the local deletes do not stamp who deleted the
//! line (the close-out delete checks of `wo::closeout_sync` still apply).

use sea_orm::ConnectionTrait;
use serde_json::{json, Value};

use crate::auth::scope::Anchor;
use crate::errors::{AppError, AppResult};
use crate::permit::sync_check::{conflict, field, local_id, local_user, local_wire, overlay, wait, Payload};
use crate::rbac::permissions::{INTEGRITY_REPAIR, INV_MANAGE, OT_EDIT};
use crate::settings::site::InboundVerdict;
use crate::wo::execution_actor_sync::{
    codes, judge_author, plant_wide_then, record_author_not_received, record_right_ended_since, Judgement, Rule,
};

/// Payload key of a line's author.
const AUTHOR_KEY: &str = "changed_by_sync_id";

/// Payload key of the author of a work order's root cause and corrective action.
const RCA_AUTHOR_KEY: &str = "rca_changed_by_sync_id";

/// The root cause and corrective action of a work order (wire keys).
const RCA_KEYS: &[&str] = &["root_cause_summary", "corrective_action_summary"];

/// Keys that change with every save, or are bookkeeping or derived here: never judged.
const IGNORED_KEYS: &[&str] = &[
    "updated_at",
    "created_at",
    "row_version",
    "entity_sync_id",
    "is_duplicate",
    AUTHOR_KEY,
    crate::sync::row_layout::PAYLOAD_FORMAT_KEY,
];

/// What the store writes on a part line (issue, reservation, return, "à sortir").
const PART_STORE_KEYS: &[&str] = &[
    "quantity_used",
    "quantity_issued",
    "quantity_reserved",
    "reservation_sync_id",
    "pending_issue_qty",
    "consumption_status",
    "unit_cost",
    "stock_location_sync_id",
    "non_stock_received_qty",
];

/// What a planning change of a part line writes (cancelled, required or optional).
const PART_PLANNING_KEYS: &[&str] = &[
    "is_required",
    "consumption_status",
    "reservation_sync_id",
    "quantity_reserved",
];

/// What the end of a labour entry writes (by hand, or by its work order's close or cancellation).
const LABOUR_END_KEYS: &[&str] = &["ended_at", "hours_worked", "notes"];

/// What a data-integrity repair writes on a downtime segment.
const DOWNTIME_REPAIR_KEYS: &[&str] = &["started_at", "ended_at"];

fn sync_err(e: impl std::fmt::Display) -> AppError {
    AppError::SyncError(format!("line re-check of a received row: {e}"))
}

fn value<'a>(p: Option<&'a Payload>, key: &str) -> &'a Value {
    p.and_then(|p| p.get(key)).unwrap_or(&Value::Null)
}

/// The keys of `row` whose value differs from the one held here (bookkeeping left out).
fn changed_keys<'a>(local: Option<&Payload>, row: &'a Payload) -> Vec<&'a str> {
    row.keys()
        .map(String::as_str)
        .filter(|k| !IGNORED_KEYS.contains(k))
        .filter(|k| value(local, k) != value(Some(row), k))
        .collect()
}

/// The columns the author of a line answers for (`sync::signing_rules`, the guards of its
/// `changed_by_id`).
fn guarded_keys(entity_type: &str) -> &'static [&'static str] {
    crate::sync::signing_rules::signing_rule(entity_type)
        .and_then(|r| r.author_fields.iter().find(|f| f.column == "changed_by_id"))
        .map(|f| f.guards)
        .unwrap_or(&[])
}

/// The author key of a received row: absent (a PC from before migration 309 does not send the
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

/// Whether `person` (local id) holds `permission` plant-wide here now.
async fn holds_plant_wide(conn: &impl ConnectionTrait, person: i64, permission: &str) -> AppResult<bool> {
    let Ok(user) = i32::try_from(person) else {
        return Ok(false);
    };
    let active = conn
        .query_one(sea_orm::Statement::from_sql_and_values(
            sea_orm::DbBackend::Sqlite,
            "SELECT 1 AS ok FROM user_accounts WHERE id = ? AND COALESCE(is_active, 0) = 1 AND deleted_at IS NULL",
            [person.into()],
        ))
        .await?
        .is_some();
    if !active {
        return Ok(false);
    }
    let map = crate::auth::scope::access_map_now(conn, user).await?;
    match crate::auth::scope::check_anchor(conn, &map.scope_of(permission), permission, Anchor::Plant).await {
        Ok(()) => Ok(true),
        Err(AppError::PermissionDenied(_) | AppError::Permission { .. } | AppError::OrgValidationFailed(_)) => {
            Ok(false)
        }
        Err(other) => Err(other),
    }
}

/// The status of work order `wo_sync` here before this change: its status before the change when
/// the line comes in its group, else the status held here.
async fn status_before(conn: &impl ConnectionTrait, wo_sync: &str) -> AppResult<Option<String>> {
    if let Some(previous) = crate::permit::sync_check::group_previous_status(wo_sync) {
        return Ok(previous);
    }
    status_now(conn, wo_sync).await
}

/// The status of work order `wo_sync` as written here now.
async fn status_now(conn: &impl ConnectionTrait, wo_sync: &str) -> AppResult<Option<String>> {
    let row = conn
        .query_one(sea_orm::Statement::from_sql_and_values(
            sea_orm::DbBackend::Sqlite,
            "SELECT s.code AS status FROM work_orders w JOIN work_order_statuses s ON s.id = w.status_id \
              WHERE w.entity_sync_id = ?",
            [wo_sync.into()],
        ))
        .await?;
    row.map(|r| r.try_get::<String>("", "status"))
        .transpose()
        .map_err(sync_err)
}

/// How a received line is judged: the rule of its command, and a plant-wide right also accepted
/// for the change (the store, a data-integrity repair). `None`: not a line change to judge.
async fn rule_of_line(
    conn: &impl ConnectionTrait,
    entity_type: &str,
    wo_sync: &str,
    new_here: bool,
    row: &Payload,
    changed: &[&str],
) -> AppResult<Option<(Rule, Option<&'static str>)>> {
    let only = |keys: &[&str]| !changed.is_empty() && changed.iter().all(|k| keys.contains(k));
    Ok(Some(match entity_type {
        "work_order_parts" => {
            let cancelled_or_kept = field(row, "consumption_status") == Some(crate::wo::parts::PART_STATUS_CANCELLED)
                || !changed.contains(&"consumption_status");
            if !new_here && only(PART_PLANNING_KEYS) && cancelled_or_kept {
                (Rule::OnWo(OT_EDIT), None)
            } else if !new_here && only(PART_STORE_KEYS) {
                (Rule::Execution(OT_EDIT), Some(INV_MANAGE))
            } else {
                (Rule::Execution(OT_EDIT), None)
            }
        }
        "work_order_tools" => (Rule::Execution(OT_EDIT), None),
        "work_order_downtime_segments" => {
            let repair = (!new_here && only(DOWNTIME_REPAIR_KEYS)).then_some(INTEGRITY_REPAIR);
            (Rule::Execution(OT_EDIT), repair)
        }
        "work_order_interveners" => {
            // The end its work order's close or cancellation writes: judged with that change.
            if !new_here
                && only(LABOUR_END_KEYS)
                && matches!(
                    status_now(conn, wo_sync).await?.as_deref(),
                    Some("closed" | "cancelled")
                )
            {
                return Ok(None);
            }
            let booked_user = match field(row, "intervener_sync_id") {
                Some(sync) => local_user(conn, sync).await?,
                None => None,
            };
            let booked_personnel = match field(row, "personnel_sync_id") {
                Some(sync) => local_id(conn, "personnel", sync).await?,
                None => None,
            };
            (
                Rule::Labor {
                    booked_user,
                    booked_personnel,
                },
                None,
            )
        }
        "work_order_failure_details" => {
            let repair = (!new_here && only(&["failure_mode_sync_id"]) && field(row, "failure_mode_sync_id").is_none())
                .then_some(INTEGRITY_REPAIR);
            // The coding completed after the close (`wo::post_close_coding`): the coding right at
            // the site, without the actor rule.
            if status_before(conn, wo_sync).await?.as_deref() == Some("closed") {
                (Rule::OnWo(OT_EDIT), repair)
            } else {
                (Rule::Execution(OT_EDIT), repair)
            }
        }
        _ => return Ok(None),
    }))
}

/// When a received row was changed: its `updated_at`, only when this version moved the one held here.
/// An unmoved one says when an earlier version was written, and the one of a row not held here may be
/// the time of its creation: neither stands for this change (its author is then judged with the
/// rights held now only). The lines of a work order have no such column: in practice only its root
/// cause says when it was changed.
fn time_of_change<'a>(local: Option<&Payload>, received: &'a Payload) -> Option<&'a str> {
    let at = field(received, "updated_at")?;
    (field(local?, "updated_at") != Some(at)).then_some(at)
}

/// `author_sync` judged with `rule` (else with the plant-wide `alternative`) on work order `wo_id`,
/// for a change made at `acted_at`; `record` names it in the audit trail.
async fn judge(
    conn: &impl ConnectionTrait,
    what: &str,
    author_sync: &str,
    wo_id: i64,
    rule: Rule,
    alternative: Option<&'static str>,
    acted_at: Option<&str>,
    record: Value,
) -> AppResult<Option<InboundVerdict>> {
    let Some(author) = local_user(conn, author_sync).await? else {
        return wait(format!("{what}: its author {author_sync} is not applied here yet"));
    };
    match judge_author(conn, author, wo_id, rule, None, acted_at).await? {
        Judgement::Allowed => Ok(None),
        mut verdict => {
            if let Some(permission) = alternative {
                if holds_plant_wide(conn, author, permission).await? {
                    return Ok(None);
                }
                if matches!(verdict, Judgement::Refused(_)) {
                    if let Some(since) = plant_wide_then(conn, author, permission, acted_at).await? {
                        verdict = Judgement::EndedSince(since);
                    }
                }
            }
            match verdict {
                Judgement::EndedSince(since) => {
                    record_right_ended_since(conn, wo_id, author, "line_change", &since, record).await?;
                    Ok(None)
                }
                Judgement::Wait(why) => wait(format!("{what}: {why}")),
                Judgement::Refused(why) => conflict(codes::UNAUTHORISED, format!("{what}, refused here: {why}")),
                Judgement::Allowed => Ok(None),
            }
        }
    }
}

/// A received change that dodges its author: naming nobody while a column its author answers for
/// changes on a row held here (`WO_EXECUTION_AUTHOR_UNKNOWN`), or clearing the author held here
/// (`WO_EXECUTION_UNAUTHORISED`). `None`: not a dodge.
fn dodged_author(
    what: &str,
    guarded_change_held_here: bool,
    held_author: bool,
    received: &Received<'_>,
    column: &str,
) -> Option<AppResult<Option<InboundVerdict>>> {
    if !matches!(received, Received::Nobody) {
        return None;
    }
    if held_author {
        return Some(conflict(
            codes::UNAUTHORISED,
            format!("{what}, refused here: it clears who wrote it ({column})"),
        ));
    }
    guarded_change_held_here.then(|| {
        conflict(
            codes::AUTHOR_UNKNOWN,
            format!("{what}, refused here: it does not say who made the change ({column})"),
        )
    })
}

fn line_label(entity_type: &str) -> &'static str {
    match entity_type {
        "work_order_parts" => "part line",
        "work_order_tools" => "tool",
        "work_order_downtime_segments" => "downtime segment",
        "work_order_interveners" => "labour entry",
        "work_order_failure_details" => "failure coding",
        _ => "line",
    }
}

/// A received line of a work order (part, tool, downtime, labour, failure coding), before it is
/// written: its author judged (see the module rule). `Some` stops
/// the apply.
pub(crate) async fn inbound_line_check(
    conn: &impl ConnectionTrait,
    entity_type: &str,
    entity_sync_id: &str,
    received: &Payload,
) -> AppResult<Option<InboundVerdict>> {
    let local = local_wire(conn, entity_type, entity_sync_id).await?;
    let local = local.as_ref();
    let row = overlay(local, received);
    let Some(wo_sync) = field(&row, "work_order_sync_id").map(str::to_string) else {
        return Ok(None);
    };
    // First-join snapshot history (its work order's decision): applied as the plant holds it.
    if crate::sync::materialize::applying_snapshot_row()
        && crate::permit::sync_check::group_parent_judged(&wo_sync) == Some(false)
    {
        return Ok(None);
    }
    let new_here = local.is_none();
    let changed = changed_keys(local, &row);
    let guards = guarded_keys(entity_type);
    let content_changed = changed.iter().any(|k| guards.contains(k));
    let held_author = local.and_then(|l| field(l, AUTHOR_KEY));
    let received_author = received_person(received, AUTHOR_KEY);
    let author_changed = matches!(received_author, Received::Person(p) if Some(p) != held_author);
    // A change that names nobody, or clears the author held here, while a column its author answers
    // for changes: refused (the server asks no signature of nobody; it would dodge the check). A
    // line without the column at all comes from a PC from before migration 309 (judged below).
    if let Some(verdict) = dodged_author(
        &format!("{} {entity_sync_id} of work order {wo_sync}", line_label(entity_type)),
        !new_here && content_changed,
        held_author.is_some(),
        &received_author,
        "changed_by",
    ) {
        return verdict;
    }
    if !new_here && !content_changed && !author_changed {
        return Ok(None);
    }
    // Lines received with their work order's creation are part of it (see the module rule).
    if new_here && crate::permit::sync_check::group_previous_status(&wo_sync) == Some(None) {
        return Ok(None);
    }
    let Some(wo_id) = local_id(conn, "work_orders", &wo_sync).await? else {
        // Its work order is not here: the apply waits for it as for any row.
        return Ok(None);
    };
    let Some((rule, alternative)) = rule_of_line(conn, entity_type, &wo_sync, new_here, &row, &changed).await? else {
        return Ok(None);
    };
    let what = format!("{} {entity_sync_id} of work order {wo_sync}", line_label(entity_type));
    let author = match received_author {
        Received::Person(p) => p.to_string(),
        absent_or_nobody => {
            // Absent: a PC from before migration 309. Nobody: a new line naming nobody.
            let reason = if matches!(absent_or_nobody, Received::Absent) {
                "line_author_not_received"
            } else {
                "line_author_not_recorded"
            };
            record_author_not_received(
                conn,
                "work_order",
                wo_id,
                json!({
                    "work_order_sync_id": wo_sync,
                    "entity_type": entity_type,
                    "entity_sync_id": entity_sync_id,
                    "reason": reason,
                }),
            )
            .await?;
            return Ok(None);
        }
    };
    let record = json!({
        "work_order_sync_id": wo_sync,
        "entity_type": entity_type,
        "entity_sync_id": entity_sync_id,
    });
    let acted_at = time_of_change(local, received);
    judge(conn, &what, &author, wo_id, rule, alternative, acted_at, record).await
}

/// A received work order whose root cause or corrective action is changed, before it is written:
/// the author of that change (`rca_changed_by`) judged with `ot.edit` and the actor rule on the
/// work order as held here (`update_wo_rca`, see the module rule). A work order new here is not
/// judged by this rule: its root cause comes with its creation.
pub(crate) async fn inbound_rca_check(
    conn: &impl ConnectionTrait,
    entity_sync_id: &str,
    received: &Payload,
) -> AppResult<Option<InboundVerdict>> {
    // Only a work order held here is judged by this rule; such a work order received again in a
    // snapshot is judged like any received change (`wo::closeout_sync`: only a work order new here
    // at the first join is the plant's unjudged history), so snapshot rows are not skipped.
    let Some(local) = local_wire(conn, "work_orders", entity_sync_id).await? else {
        return Ok(None);
    };
    let row = overlay(Some(&local), received);
    let rca_changed = RCA_KEYS.iter().any(|k| value(Some(&local), k) != value(Some(&row), k));
    let held_author = field(&local, RCA_AUTHOR_KEY);
    let received_author = received_person(received, RCA_AUTHOR_KEY);
    let author_changed = matches!(received_author, Received::Person(p) if Some(p) != held_author);
    if let Some(verdict) = dodged_author(
        &format!("root cause of work order {entity_sync_id}"),
        rca_changed,
        held_author.is_some(),
        &received_author,
        "rca_changed_by",
    ) {
        return verdict;
    }
    if !rca_changed && !author_changed {
        return Ok(None);
    }
    let Some(wo_id) = local_id(conn, "work_orders", entity_sync_id).await? else {
        return Ok(None);
    };
    let what = format!(
        "root cause of work order {}",
        field(&row, "code").unwrap_or(entity_sync_id)
    );
    let author = match received_author {
        Received::Person(p) => p.to_string(),
        absent_or_nobody => {
            let reason = if matches!(absent_or_nobody, Received::Absent) {
                "rca_author_not_received"
            } else {
                "rca_author_not_recorded"
            };
            record_author_not_received(
                conn,
                "work_order",
                wo_id,
                json!({ "work_order_sync_id": entity_sync_id, "reason": reason }),
            )
            .await?;
            return Ok(None);
        }
    };
    let record = json!({ "work_order_sync_id": entity_sync_id, "entity_type": "work_order_root_cause" });
    let acted_at = time_of_change(Some(&local), received);
    let rule = Rule::Execution(OT_EDIT);
    judge(conn, &what, &author, wo_id, rule, None, acted_at, record).await
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::{changed_keys, guarded_keys, time_of_change, Payload};

    fn payload(v: serde_json::Value) -> Payload {
        v.as_object().expect("object").clone()
    }

    /// Every line type names the columns its author answers for (the signing guards), and the
    /// bookkeeping never counts as a change.
    #[test]
    fn guards_and_changed_keys() {
        for t in [
            "work_order_parts",
            "work_order_tools",
            "work_order_downtime_segments",
            "work_order_interveners",
            "work_order_failure_details",
        ] {
            assert!(!guarded_keys(t).is_empty(), "{t} has guards");
        }
        assert!(!guarded_keys("work_order_downtime_segments").contains(&"ended_at"));
        assert!(!guarded_keys("work_order_parts").contains(&"quantity_used"));
        let local =
            payload(json!({ "notes": "a", "updated_at": "1", "changed_by_sync_id": "u1", "usage_status": "planned" }));
        let row =
            payload(json!({ "notes": "a", "updated_at": "2", "changed_by_sync_id": "u2", "usage_status": "used" }));
        assert_eq!(changed_keys(Some(&local), &row), vec!["usage_status"]);
        assert_eq!(time_of_change(Some(&local), &row), Some("2"));
        assert_eq!(time_of_change(None, &row), None, "it may be the time of its creation");
        assert_eq!(time_of_change(Some(&row), &row), None, "the time of an earlier version");
    }
}
