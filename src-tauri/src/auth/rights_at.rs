//! The rights and the account of a person **at a past instant**, read from what this PC holds now:
//! the arrival re-checks of synchronisation judge a change made before its author lost their right
//! with it (`wo::execution_actor_sync`, CMMS Advisor decision of 2026-12-22). Read only when the
//! rights held now refuse.
//!
//! What is kept of the past:
//! - a role assignment: its start (`valid_from`, else `created_at`) and its ends (withdrawn: a dated
//!   `deleted_at`; `valid_to`; the expiry of an emergency grant);
//! - the content of a role: the `role_updated` events of the admin ledger (`permissions_added`,
//!   `permissions_removed`): the first one after the instant that names the permission says whether
//!   the role had it then; none: as the role is now;
//! - the account: `deleted_at` and the `user_deactivated` / `user_reactivated` events; an account
//!   inactive here with no such event as its last one is taken as disabled at its `updated_at`
//!   (a later edit of the account moves it: the change is then judged as made while it was active,
//!   applied and reviewed).
//!
//! Read as now, nothing older being kept: the `is_admin` flag, and an org node deleted since (a role
//! on it gives nothing, also at the instant: the stricter side). An unreadable date gives nothing.

use std::collections::{BTreeSet, HashMap};

use chrono::{DateTime, NaiveDate, NaiveDateTime, Utc};
use sea_orm::{ConnectionTrait, DbBackend, Statement};

use crate::auth::scope::{AccessMap, LIVE_NODE_ASSIGNMENT_SQL};
use crate::errors::AppResult;

/// A right that ended: by the end of its assignment, or taken off its role.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct EndedRight {
    /// `None`: every permission (an administrator role).
    pub permission: Option<String>,
    /// The org node it was held on (`None`: plant-wide).
    pub node: Option<i64>,
    pub ended_at: DateTime<Utc>,
    /// Held at the instant asked (it ended after it); `false`: it had ended by then.
    pub held_then: bool,
}

impl EndedRight {
    /// This right alone, to see what it covered.
    pub(crate) fn as_map(&self) -> AccessMap {
        let mut map = AccessMap::default();
        match (&self.permission, self.node) {
            (None, _) => map.elevated = true,
            (Some(p), None) => {
                map.everywhere.insert(p.clone());
            }
            (Some(p), Some(node)) => {
                map.on_nodes.entry(p.clone()).or_default().insert(node);
            }
        }
        map
    }
}

/// The rights held at an instant, and those that ended by now.
#[derive(Debug, Default)]
pub(crate) struct RightsAt {
    pub map: AccessMap,
    pub ended: Vec<EndedRight>,
}

/// The account at an instant.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct AccountAt {
    pub active: bool,
    /// When it was disabled or deleted, when it is not active now or was not then.
    pub ended_at: Option<DateTime<Utc>>,
}

/// A stored date as an instant; a plain date is its first moment, as the text rule of
/// `rbac::resolver` reads it. `None`: empty or unreadable.
pub(crate) fn moment(raw: &str) -> Option<DateTime<Utc>> {
    let raw = raw.trim();
    crate::settings::site::instant(raw)
        .or_else(|| {
            NaiveDateTime::parse_from_str(raw, "%Y-%m-%dT%H:%M:%S%.f")
                .ok()
                .map(|n| n.and_utc())
        })
        .or_else(|| {
            NaiveDate::parse_from_str(raw, "%Y-%m-%d")
                .ok()
                .and_then(|d| d.and_hms_opt(0, 0, 0))
                .map(|n| n.and_utc())
        })
}

/// An optional end: `Ok(None)` when there is none, `Err(())` when it is unreadable.
fn end_of(raw: Option<String>) -> Result<Option<DateTime<Utc>>, ()> {
    match raw.as_deref().map(str::trim).filter(|r| !r.is_empty()) {
        None => Ok(None),
        Some(r) => moment(r).map(Some).ok_or(()),
    }
}

/// A `role_updated` event.
struct RoleChange {
    at: DateTime<Utc>,
    added: BTreeSet<String>,
    removed: BTreeSet<String>,
}

/// Whether a role had `permission` at `at`, and when it lost it: after `at` when it had it, before
/// when it had not.
fn role_had(
    changes: &[RoleChange],
    has_now: bool,
    permission: &str,
    at: DateTime<Utc>,
) -> (bool, Option<DateTime<Utc>>) {
    let next = changes
        .iter()
        .find(|c| c.at > at && (c.added.contains(permission) || c.removed.contains(permission)));
    let had = next.map_or(has_now, |c| c.removed.contains(permission));
    let lost = if had {
        next.map(|c| c.at)
    } else {
        changes
            .iter()
            .rev()
            .find(|c| c.at <= at && c.removed.contains(permission))
            .map(|c| c.at)
    };
    (had, lost)
}

/// The rights of `user_id` at `at` (see the module rule), the account itself apart ([`account_at`]).
pub(crate) async fn rights_at(db: &impl ConnectionTrait, user_id: i64, at: DateTime<Utc>) -> AppResult<RightsAt> {
    let now = crate::clock::now();
    let assignments = db
        .query_all(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            format!(
                "SELECT usa.role_id, r.name AS role_name, usa.scope_reference, \
                        COALESCE(NULLIF(TRIM(usa.valid_from), ''), usa.created_at) AS started_at, \
                        usa.valid_to, usa.deleted_at, COALESCE(usa.is_emergency, 0) AS is_emergency, \
                        usa.emergency_expires_at, \
                        CASE WHEN usa.scope_type = 'tenant' THEN 1 ELSE 0 END AS plant_wide, \
                        CASE WHEN {LIVE_NODE_ASSIGNMENT_SQL} THEN 1 ELSE 0 END AS live_node, \
                        CASE WHEN r.deleted_at IS NULL \
                              AND r.name IN {admin_roles} THEN 1 ELSE 0 END AS admin_role \
                   FROM user_scope_assignments usa JOIN roles r ON r.id = usa.role_id \
                  WHERE usa.user_id = ? ORDER BY usa.id",
                admin_roles = crate::auth::rbac::ELEVATED_ADMIN_ROLES_SQL
            ),
            [user_id.into()],
        ))
        .await?;
    const ROLES_OF_USER: &str = "SELECT role_id FROM user_scope_assignments WHERE user_id = ?";
    let mut content: HashMap<i64, BTreeSet<String>> = HashMap::new();
    for r in db
        .query_all(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            format!(
                "SELECT rp.role_id, p.name FROM role_permissions rp JOIN permissions p ON p.id = rp.permission_id \
                  WHERE rp.role_id IN ({ROLES_OF_USER})"
            ),
            [user_id.into()],
        ))
        .await?
    {
        content
            .entry(r.try_get("", "role_id")?)
            .or_default()
            .insert(r.try_get("", "name")?);
    }
    let mut changes: HashMap<i64, Vec<RoleChange>> = HashMap::new();
    for r in db
        .query_all(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            format!(
                "SELECT target_role_id, acted_at, diff_json FROM admin_change_events \
                  WHERE action = 'role_updated' AND apply_result = 'applied' \
                    AND target_role_id IN ({ROLES_OF_USER}) ORDER BY id"
            ),
            [user_id.into()],
        ))
        .await?
    {
        let acted_at: String = r.try_get("", "acted_at")?;
        let diff: Option<String> = r.try_get("", "diff_json")?;
        let (Some(at), Some(diff)) = (
            moment(&acted_at),
            diff.and_then(|d| serde_json::from_str::<serde_json::Value>(&d).ok()),
        ) else {
            continue;
        };
        let names = |key: &str| -> BTreeSet<String> {
            diff.get(key)
                .and_then(serde_json::Value::as_array)
                .into_iter()
                .flatten()
                .filter_map(|v| v.as_str().map(str::to_string))
                .collect()
        };
        changes
            .entry(r.try_get("", "target_role_id")?)
            .or_default()
            .push(RoleChange {
                at,
                added: names("permissions_added"),
                removed: names("permissions_removed"),
            });
    }
    for list in changes.values_mut() {
        // Stable: events of one second keep their order of writing.
        list.sort_by_key(|c| c.at);
    }

    let mut rights = RightsAt::default();
    rights.map.elevated = db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT 1 AS x FROM user_accounts WHERE id = ? AND is_admin = 1",
            [user_id.into()],
        ))
        .await?
        .is_some();
    for a in assignments {
        let started_at: Option<String> = a.try_get("", "started_at")?;
        let Some(start) = started_at.as_deref().and_then(moment).filter(|s| *s <= at) else {
            continue;
        };
        let emergency = a.try_get::<i64>("", "is_emergency")? != 0;
        let (Ok(withdrawn), Ok(valid_to), Ok(expiry)) = (
            end_of(a.try_get("", "deleted_at")?),
            end_of(a.try_get("", "valid_to")?),
            end_of(a.try_get("", "emergency_expires_at")?),
        ) else {
            continue;
        };
        if emergency && expiry.is_none() {
            continue;
        }
        let expiry = expiry.filter(|_| emergency);
        let plant_wide = a.try_get::<i64>("", "plant_wide")? != 0;
        let node = if plant_wide {
            None
        } else {
            let reference: Option<String> = a.try_get("", "scope_reference")?;
            let live = a.try_get::<i64>("", "live_node")? != 0;
            match reference.as_deref().and_then(|r| r.trim().parse::<i64>().ok()) {
                Some(node) if live => Some(node),
                _ => continue,
            }
        };
        let in_force =
            withdrawn.is_none_or(|t| t > at) && valid_to.is_none_or(|t| t >= at) && expiry.is_none_or(|t| t > at);
        let end = [withdrawn, valid_to, expiry].into_iter().flatten().min();
        let ended = |permission: Option<String>, ended_at: Option<DateTime<Utc>>, held_then: bool| {
            ended_at.filter(|t| *t <= now).map(|ended_at| EndedRight {
                permission,
                node,
                ended_at,
                held_then,
            })
        };
        if plant_wide && !emergency && a.try_get::<i64>("", "admin_role")? != 0 {
            rights.map.elevated |= in_force;
            rights.ended.extend(ended(None, end, in_force));
        }
        let role_id: i64 = a.try_get("", "role_id")?;
        let has_now = content.get(&role_id).cloned().unwrap_or_default();
        let role_changes = changes.get(&role_id).map(Vec::as_slice).unwrap_or_default();
        let mut permissions = has_now.clone();
        for c in role_changes {
            permissions.extend(c.added.iter().chain(&c.removed).cloned());
        }
        for p in permissions {
            let now_in_role = has_now.contains(&p);
            let (had, lost) = role_had(role_changes, now_in_role, &p, at);
            if in_force && had {
                match node {
                    None => {
                        rights.map.everywhere.insert(p.clone());
                    }
                    Some(node) => {
                        rights.map.on_nodes.entry(p.clone()).or_default().insert(node);
                    }
                }
                let first_end = [end, lost].into_iter().flatten().min();
                rights.ended.extend(ended(Some(p), first_end, true));
            } else if in_force {
                // Taken off the role before, while this assignment held it.
                rights.ended.extend(ended(Some(p), lost.filter(|t| *t >= start), false));
            } else if end.is_some_and(|e| role_had(role_changes, now_in_role, &p, e).0) {
                rights.ended.extend(ended(Some(p), end, false));
            }
        }
    }
    for name in &rights.map.everywhere {
        rights.map.on_nodes.remove(name);
    }
    Ok(rights)
}

/// The account `user_id` at `at` (see the module rule); `None`: no such account here.
pub(crate) async fn account_at(
    db: &impl ConnectionTrait,
    user_id: i64,
    at: DateTime<Utc>,
) -> AppResult<Option<AccountAt>> {
    let Some(row) = db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT COALESCE(is_active, 0) AS active, deleted_at, updated_at FROM user_accounts WHERE id = ?",
            [user_id.into()],
        ))
        .await?
    else {
        return Ok(None);
    };
    let active_now = row.try_get::<i64>("", "active")? != 0;
    let Ok(deleted) = end_of(row.try_get("", "deleted_at")?) else {
        return Ok(Some(AccountAt {
            active: false,
            ended_at: None,
        }));
    };
    // (when, enabled) in order.
    let mut switches: Vec<(DateTime<Utc>, bool)> = Vec::new();
    for r in db
        .query_all(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT action, acted_at FROM admin_change_events \
              WHERE target_user_id = ? AND action IN ('user_deactivated', 'user_reactivated') \
                AND apply_result = 'applied' ORDER BY id",
            [user_id.into()],
        ))
        .await?
    {
        let acted_at: String = r.try_get("", "acted_at")?;
        if let Some(t) = moment(&acted_at) {
            switches.push((t, r.try_get::<String>("", "action")? == "user_reactivated"));
        }
    }
    switches.sort_by_key(|(t, _)| *t);
    if !active_now && switches.last().is_none_or(|(_, enabled)| *enabled) {
        // Disabled without its event here: at its last change.
        let updated_at: Option<String> = row.try_get("", "updated_at")?;
        let Some(updated_at) = updated_at.as_deref().and_then(moment) else {
            return Ok(Some(AccountAt {
                active: false,
                ended_at: deleted,
            }));
        };
        switches.push((updated_at, false));
        switches.sort_by_key(|(t, _)| *t);
    }
    let before = switches.iter().rev().find(|(t, _)| *t <= at);
    let after = switches.iter().find(|(t, _)| *t > at);
    let enabled = match (before, after) {
        (Some((_, enabled)), _) => *enabled,
        (None, Some((_, enabled_after))) => !*enabled_after,
        (None, None) => active_now,
    };
    let active = enabled && deleted.is_none_or(|t| t > at);
    let disabled_at = if active {
        // The end that holds now, if any.
        switches
            .last()
            .filter(|(t, enabled)| !*enabled && *t > at)
            .map(|(t, _)| *t)
    } else {
        before.filter(|(_, enabled)| !*enabled).map(|(t, _)| *t)
    };
    let deleted = deleted.filter(|t| active || *t <= at);
    Ok(Some(AccountAt {
        active,
        ended_at: [disabled_at, deleted].into_iter().flatten().min(),
    }))
}

#[cfg(test)]
mod tests {
    use super::{moment, role_had, RoleChange};
    use crate::rbac::permissions::{OT_CLOSE, OT_EDIT};

    fn change(at: &str, added: &[&str], removed: &[&str]) -> RoleChange {
        let names = |l: &[&str]| l.iter().map(|s| (*s).to_string()).collect();
        RoleChange {
            at: moment(at).expect("time"),
            added: names(added),
            removed: names(removed),
        }
    }

    /// The content of a role at an instant comes from the first change after it that names the
    /// permission; without one, the role is as it is now.
    #[test]
    fn a_role_is_read_as_it_stood() {
        let at = |s: &str| moment(s).expect("time");
        let changes = [
            change("2026-03-01T08:00:00Z", &[OT_EDIT], &[]),
            change("2026-05-01T08:00:00Z", &[], &[OT_EDIT]),
        ];
        assert_eq!(
            role_had(&changes, false, OT_EDIT, at("2026-02-01")),
            (false, None),
            "before it was given"
        );
        assert_eq!(
            role_had(&changes, false, OT_EDIT, at("2026-04-01")),
            (true, Some(at("2026-05-01T08:00:00Z"))),
            "given, not taken off yet"
        );
        assert_eq!(
            role_had(&changes, false, OT_EDIT, at("2026-06-01")),
            (false, Some(at("2026-05-01T08:00:00Z"))),
            "taken off before"
        );
        assert_eq!(role_had(&changes, true, OT_CLOSE, at("2026-04-01")), (true, None));
    }

    #[test]
    fn dates_are_read_in_every_stored_form() {
        for raw in [
            "2026-05-01T00:00:00Z",
            "2026-05-01 00:00:00",
            "2026-05-01T00:00:00",
            "2026-05-01",
            "2026-05-01T01:00:00+01:00",
        ] {
            assert_eq!(moment(raw), moment("2026-05-01T00:00:00Z"), "{raw}");
        }
        assert_eq!(moment("soon"), None);
        assert_eq!(moment(""), None);
    }
}
