//! Per-site rules (`site_settings`, migration 227).
//!
//! A site is a planning site: an organisation node whose type can own work
//! (`planning::weekly_schedule::planning_site_of_node`). A rule holds for a site only once someone
//! set it there; without a row the rule's strict default applies (`SiteSettingDefinition::default`).
//! Every change is audited in `site_setting_events` — who, when, old → new and the reason — and is
//! made under step-up with a reason of at least [`super::catalog::MIN_REASON_CHARS`] characters.
//! Switching a rule ON relaxes a control: an administrator does it ([`RELAXING_RIGHTS`]). Switching it
//! off needs the settings right alone.
//!
//! By synchronisation, a rule that RELAXES a site (value `true`) is applied only when its audit
//! event is here: a `site_setting_events` row for that site, rule, value and moment, made under
//! step-up, with a reason, by an administrator ([`RELAXING_RIGHTS`]). While that event is still in the
//! inbox the rule waits for it; without one it is a sync conflict for a person to decide — never
//! applied silently ([`inbound_site_setting_check`], [`inbound_site_setting_event_check`]).
//!
//! A change made here that the server refused relaxes nothing here either: no other PC has it
//! ([`server_refused_sql`]). The stored value stays as it was written; it reads as off, and the
//! Settings page says so.
//!
//! A stored value that cannot be read never breaks the screens using it: the rule reads as its
//! strict default and the Settings screen shows the value as unreadable.

use chrono::Utc;
use sea_orm::{ConnectionTrait, DatabaseConnection, DbBackend, QueryResult, Statement, TransactionTrait};
use serde::{Deserialize, Serialize};

use crate::errors::{AppError, AppResult};
use crate::sync::identity::{new_entity_sync_id, optional_entity_sync_id, seeded_entity_sync_id};

/// A rule a site may set.
#[derive(Debug, Clone, Copy)]
pub struct SiteSettingDefinition {
    pub key: &'static str,
    /// Applies where the site has no row (the strict choice).
    pub default: bool,
}

/// Every per-site rule. Values are JSON booleans.
pub const SITE_SETTINGS: &[SiteSettingDefinition] = &[
    SiteSettingDefinition {
        key: crate::reliability::study::decisions::SELF_APPROVAL_SETTING,
        default: false,
    },
    // Dépannages of the site approved automatically at their close (`wo::depannage_validation`).
    SiteSettingDefinition {
        key: crate::wo::depannage_validation::AUTO_VALIDATION_SETTING,
        default: false,
    },
    // The declarer of a request may approve and convert it (`di::access::check_not_declarer`).
    SiteSettingDefinition {
        key: crate::di::access::DECLARER_DECISION_SETTING,
        default: false,
    },
    // The person who did the work may verify it (`wo::self_verification`).
    SiteSettingDefinition {
        key: crate::wo::self_verification::SELF_VERIFICATION_SETTING,
        default: false,
    },
    // The author of a maintenance plan may approve and publish it (`pm::four_eyes`). Where it is not
    // set, the shared self-approval rule above is read.
    SiteSettingDefinition {
        key: crate::pm::four_eyes::PLAN_SELF_APPROVAL_SETTING,
        default: false,
    },
    // The author of a requisition or a purchase order may approve it, once every planning site has
    // the rule on (`inventory::approvals`).
    SiteSettingDefinition {
        key: crate::inventory::approvals::PURCHASE_SELF_APPROVAL_SETTING,
        default: false,
    },
];

/// The rights, together and for the whole plant, of the administrator who may switch a rule on. The
/// delivered Administrator roles hold both; the delivered Supervisor roles hold `adm.settings` but
/// not `adm.roles` (`rbac::permissions::SUPERVISOR_EXCLUSIONS`).
pub(crate) const RELAXING_RIGHTS: [&str; 2] = [
    crate::rbac::permissions::ADM_SETTINGS,
    crate::rbac::permissions::ADM_ROLES,
];

pub fn site_definition(key: &str) -> Option<&'static SiteSettingDefinition> {
    SITE_SETTINGS.iter().find(|d| d.key == key)
}

fn invalid(code: &str) -> AppError {
    AppError::ValidationFailed(vec![code.to_string()])
}

fn decode_err(field: &str, e: impl std::fmt::Display) -> AppError {
    AppError::Internal(anyhow::anyhow!("site_settings.{field}: {e}"))
}

fn get<T: sea_orm::TryGetable>(r: &QueryResult, col: &str) -> AppResult<T> {
    r.try_get("", col).map_err(|e| decode_err(col, e))
}

/// SQL condition: the server refused the change that the row `alias` of `table` records, whatever its
/// reason, and has not taken it since. A change is known by its moment (`time`, the column holding
/// it): sending it again, or "keep mine", makes another outbox row of the same change, and it stays
/// refused until one of them is acknowledged. One received from the server was accepted there.
fn server_refused_sql(table: &str, alias: &str, time: &str) -> String {
    refused_at_sql(table, alias, time, &format!("{alias}.{time}"))
}

/// [`server_refused_sql`] for the change of the row `alias` made at `moment` (an SQL expression), which
/// the row may no longer record.
fn refused_at_sql(table: &str, alias: &str, time: &str, moment: &str) -> String {
    let same = |other: &str| {
        format!(
            "{other}.entity_type = '{table}' AND {other}.entity_sync_id = {alias}.entity_sync_id \
             AND json_extract({other}.payload_json, '$.{time}') = {moment}"
        )
    };
    format!(
        "(EXISTS (SELECT 1 FROM sync_rejections sr JOIN sync_outbox so ON so.id = sr.linked_record_id \
                   WHERE sr.source = 'outbox' AND sr.entity_type = '{table}' \
                     AND sr.entity_sync_id = {alias}.entity_sync_id AND {}) \
          AND NOT EXISTS (SELECT 1 FROM sync_outbox sa WHERE {} AND sa.status = 'acked') \
          AND NOT EXISTS (SELECT 1 FROM sync_inbox si WHERE {} AND si.apply_status = 'applied'))",
        same("so"),
        same("sa"),
        same("si"),
    )
}

/// SQL condition: the server refused the last change of the rule `s` (`site_settings`), or the audited
/// change it was made with ([`server_refused_sql`]). A rule without its event relaxes nothing on the
/// PCs that receive it.
fn rule_refused_sql() -> String {
    format!(
        "({} OR EXISTS (SELECT 1 FROM site_setting_events se \
                         WHERE se.setting_key = s.setting_key AND se.changed_at = s.updated_at \
                           AND (se.site_node_id = s.site_node_id OR se.site_node_id IN ({})) AND {}))",
        server_refused_sql("site_settings", "s", "updated_at"),
        crate::org::validation::NODES_REPLACED_BY_SQL.replace('?', "s.site_node_id"),
        server_refused_sql("site_setting_events", "se", "changed_at"),
    )
}

/// SQL condition: the server refused the audited change `e` (`site_setting_events`), or the rule
/// written with it at the same moment, held at the site bound to its one `?`. The past reads as the
/// present does ([`rule_refused_sql`]).
fn event_refused_sql() -> String {
    format!(
        "({} OR EXISTS (SELECT 1 FROM site_settings sc \
                         WHERE sc.site_node_id = ? AND sc.setting_key = e.setting_key AND {}))",
        server_refused_sql("site_setting_events", "e", "changed_at"),
        refused_at_sql("site_settings", "sc", "updated_at", "e.changed_at"),
    )
}

/// Whether the rule `entity_sync_id` held here is on and counts (not refused by the server).
pub(crate) async fn rule_in_force<C: ConnectionTrait>(conn: &C, entity_sync_id: &str) -> AppResult<bool> {
    let row = conn
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            format!(
                "SELECT s.value_json, {} AS refused FROM site_settings s WHERE s.entity_sync_id = ?",
                rule_refused_sql()
            ),
            [entity_sync_id.into()],
        ))
        .await?;
    let Some(r) = row else { return Ok(false) };
    Ok(bool_of(get::<Option<String>>(&r, "value_json")?.as_deref()) == Some(true) && get::<i64>(&r, "refused")? == 0)
}

/// What a site holds for a rule.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum StoredRule {
    NotSet,
    /// The stored value cannot be read: strict, never taken as "not set".
    Unreadable,
    /// A rule switched on here that the server refused reads as off ([`rule_refused_sql`]).
    Set(bool),
}

/// What `site` holds for `key`.
pub(crate) async fn stored_rule<C: ConnectionTrait>(db: &C, site_node_id: i64, key: &str) -> AppResult<StoredRule> {
    let row = db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            format!(
                "SELECT s.value_json, {} AS refused FROM site_settings s WHERE s.site_node_id = ? AND s.setting_key = ?",
                rule_refused_sql()
            ),
            [site_node_id.into(), key.into()],
        ))
        .await?;
    let Some(r) = row else { return Ok(StoredRule::NotSet) };
    let v: String = get(&r, "value_json")?;
    let refused = get::<i64>(&r, "refused")? != 0;
    Ok(match serde_json::from_str::<bool>(v.trim()) {
        Ok(b) => StoredRule::Set(b && !refused),
        Err(_) => {
            tracing::error!(site_node_id, key, "site rule value unreadable: strict default applies");
            StoredRule::Unreadable
        }
    })
}

/// The value of `key` at `site` (`None`: never set there). An unreadable stored value reads as
/// `None` (the strict default applies) and is logged; the Settings screen flags it. A rule switched on
/// here that the server refused reads as off ([`rule_refused_sql`]).
pub async fn site_setting<C: ConnectionTrait>(db: &C, site_node_id: i64, key: &str) -> AppResult<Option<bool>> {
    Ok(match stored_rule(db, site_node_id, key).await? {
        StoredRule::Set(on) => Some(on),
        StoredRule::NotSet | StoredRule::Unreadable => None,
    })
}

/// Every planning site: the live nodes whose type can own work, outside a draft structure.
pub(crate) async fn planning_sites<C: ConnectionTrait>(db: &C) -> AppResult<Vec<i64>> {
    db.query_all(Statement::from_string(
        DbBackend::Sqlite,
        format!(
            "SELECT n.id AS id FROM org_nodes n \
             JOIN org_node_types t ON t.id = n.node_type_id AND t.can_own_work = 1 \
             WHERE n.deleted_at IS NULL AND {NOT_A_DRAFT_NODE_SQL} ORDER BY n.id"
        ),
    ))
    .await?
    .iter()
    .map(|r| get::<i64>(r, "id"))
    .collect()
}

/// Whether the rule `key` is on at every planning site: for a record that belongs to no site. No
/// planning site at all: off.
pub(crate) async fn on_at_every_site<C: ConnectionTrait>(db: &C, key: &str) -> AppResult<bool> {
    let sites = planning_sites(db).await?;
    for site in &sites {
        if site_setting(db, *site, key).await? != Some(true) {
            return Ok(false);
        }
    }
    Ok(!sites.is_empty())
}

/// Whether the rule `key` was on at `site` when something was done at `at`, from its audited changes
/// (including those made at the nodes the site replaced, as [`list_site_setting_events`]). The two
/// clocks may differ by [`MAX_CLOCK_SKEW_MINUTES`], so a value in force within that margin counts.
///
/// Strict when it is not known: no change recorded, or one whose time cannot be read. A stored
/// "off" whose own change has not arrived yet counts from its time. A rule switched on here that the
/// server refused was never on ([`event_refused_sql`]).
pub(crate) async fn site_setting_was_on<C: ConnectionTrait>(
    db: &C,
    site_node_id: i64,
    key: &str,
    at: chrono::DateTime<Utc>,
) -> AppResult<bool> {
    let rows = db
        .query_all(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            format!(
                "SELECT e.changed_at AS at, e.new_value_json AS value, 0 AS stored, e.id AS seq, {} AS refused \
                   FROM site_setting_events e \
                  WHERE (e.site_node_id = ? OR e.site_node_id IN ({})) AND e.setting_key = ? \
                 UNION ALL \
                 SELECT s.updated_at, s.value_json, 1, 0, 0 FROM site_settings s \
                  WHERE s.site_node_id = ? AND s.setting_key = ?",
                event_refused_sql(),
                crate::org::validation::NODES_REPLACED_BY_SQL
            ),
            [
                site_node_id.into(),
                site_node_id.into(),
                site_node_id.into(),
                key.into(),
                site_node_id.into(),
                key.into(),
            ],
        ))
        .await?;
    let mut changes = Vec::with_capacity(rows.len());
    for r in &rows {
        let value = bool_of(get::<Option<String>>(r, "value")?.as_deref()).unwrap_or(false);
        let stored = get::<i64>(r, "stored")? != 0;
        if value && (stored || get::<i64>(r, "refused")? != 0) {
            // A rule switched on counts through its audited change only, and not one refused.
            continue;
        }
        let Some(changed) = get::<Option<String>>(r, "at")?.as_deref().and_then(instant) else {
            return Ok(false);
        };
        changes.push((changed, get::<i64>(r, "seq")?, value));
    }
    changes.sort_unstable();
    let margin = chrono::Duration::minutes(MAX_CLOCK_SKEW_MINUTES);
    let before = changes.iter().rev().find(|(t, _, _)| *t <= at - margin);
    let around = changes
        .iter()
        .any(|(t, _, on)| *on && *t > at - margin && *t <= at + margin);
    Ok(around || before.is_some_and(|(_, _, on)| *on))
}

/// A rule at one planning site, for the Settings screen.
#[derive(Debug, Clone, Serialize)]
pub struct SiteSettingView {
    pub site_node_id: i64,
    pub site_code: String,
    pub site_name: String,
    /// `None`: never set at this site, or unreadable (the default applies). As [`site_setting`]: a
    /// rule switched on here that the server refused is off.
    pub value: Option<bool>,
    /// The last change, made here, was refused by the server: the value it set (on: it does not
    /// count; off: it counts here, the other PCs keep the rule on).
    pub refused_value: Option<bool>,
    /// The stored value cannot be read: the default applies until someone sets the rule again.
    pub value_unreadable: bool,
    /// Applies while `value` is `None`. For the plan rule never set at the site: the shared
    /// self-approval rule as it is there (`pm::four_eyes`).
    pub default_value: bool,
    pub updated_by_name: Option<String>,
    pub updated_at: Option<String>,
    pub row_version: Option<i64>,
    /// This month's decisions made at the site by the person the rule normally excludes; `None`
    /// for a rule that is not counted (`settings::self_decisions`).
    pub self_decisions_this_month: Option<i64>,
}

/// Nodes of a draft organisation structure are not sites yet: a rule set on one would be in force
/// nowhere, and the publish could not move the rule of the node it copies onto it
/// (`org::validation::collect_site_rules_on_draft_copies`).
pub(crate) const NOT_A_DRAFT_NODE_SQL: &str = "NOT EXISTS (SELECT 1 FROM org_structure_models m \
     WHERE m.id = n.structure_model_id AND m.status = 'draft')";

/// `key` at every planning site (live nodes whose type can own work, outside a draft structure),
/// by site name.
pub async fn list_site_settings(db: &DatabaseConnection, key: &str) -> AppResult<Vec<SiteSettingView>> {
    let def = site_definition(key).ok_or_else(|| invalid("SITE_SETTING_UNKNOWN"))?;
    let rows = db
        .query_all(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            format!(
                "SELECT n.id AS site_node_id, n.code AS site_code, n.name AS site_name, s.value_json, \
                        COALESCE(u.display_name, u.username) AS updated_by_name, s.updated_at, s.row_version, \
                        {} AS refused \
                 FROM org_nodes n \
                 JOIN org_node_types t ON t.id = n.node_type_id AND t.can_own_work = 1 \
                 LEFT JOIN site_settings s ON s.site_node_id = n.id AND s.setting_key = ? \
                 LEFT JOIN user_accounts u ON u.id = s.updated_by_id \
                 WHERE n.deleted_at IS NULL AND {NOT_A_DRAFT_NODE_SQL} \
                 ORDER BY n.name COLLATE NOCASE, n.id",
                rule_refused_sql()
            ),
            [key.into()],
        ))
        .await?;
    let counts = super::self_decisions::this_month(db, key).await?;
    let mut inherited = std::collections::HashSet::new();
    if key == crate::pm::four_eyes::PLAN_SELF_APPROVAL_SETTING {
        for r in &rows {
            let site: i64 = get(r, "site_node_id")?;
            if crate::pm::four_eyes::follows_shared_rule(db, site).await?
                && site_setting(db, site, crate::reliability::study::decisions::SELF_APPROVAL_SETTING).await?
                    == Some(true)
            {
                inherited.insert(site);
            }
        }
    }
    rows.iter()
        .map(|r| {
            let site: i64 = get(r, "site_node_id")?;
            let value_json: Option<String> = get(r, "value_json")?;
            let refused = get::<i64>(r, "refused")? != 0;
            let parsed = value_json
                .as_deref()
                .map(|v| serde_json::from_str::<bool>(v.trim()).ok());
            let refused_value = parsed.flatten().filter(|_| refused);
            Ok(SiteSettingView {
                site_node_id: site,
                self_decisions_this_month: counts.as_ref().map(|c| c.get(&site).copied().unwrap_or(0)),
                site_code: get(r, "site_code")?,
                site_name: get(r, "site_name")?,
                value: parsed.flatten().map(|on| on && !refused),
                refused_value,
                value_unreadable: matches!(parsed, Some(None)),
                default_value: def.default || (value_json.is_none() && inherited.contains(&site)),
                updated_by_name: get(r, "updated_by_name")?,
                updated_at: get(r, "updated_at")?,
                row_version: get(r, "row_version")?,
            })
        })
        .collect()
}

#[derive(Debug, Clone, Deserialize)]
pub struct SetSiteSettingInput {
    pub site_node_id: i64,
    pub key: String,
    pub value: bool,
    /// Why (audited); at least `MIN_REASON_CHARS` characters.
    pub reason: String,
    /// The row version read (`None`: the site had no row).
    pub expected_row_version: Option<i64>,
}

/// Sets `key` at a planning site and appends its audit event, in one transaction. Switching it on is
/// refused to anyone but an administrator, judged as on the PCs that receive it ([`may_relax`]).
pub async fn set_site_setting(
    db: &DatabaseConnection,
    input: &SetSiteSettingInput,
    actor_id: i32,
    required_step_up: bool,
) -> AppResult<()> {
    site_definition(&input.key).ok_or_else(|| invalid("SITE_SETTING_UNKNOWN"))?;
    let reason = input.reason.trim();
    if reason.chars().count() < super::catalog::MIN_REASON_CHARS {
        return Err(invalid("SETTING_REASON_REQUIRED"));
    }
    let tx = db.begin().await?;
    if input.value && !may_relax(&tx, i64::from(actor_id)).await? {
        return Err(invalid("SITE_RULE_ADMIN_REQUIRED"));
    }
    let is_site = tx
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            format!(
                "SELECT 1 AS ok FROM org_nodes n JOIN org_node_types t ON t.id = n.node_type_id \
                  WHERE n.id = ? AND n.deleted_at IS NULL AND t.can_own_work = 1 AND {NOT_A_DRAFT_NODE_SQL}"
            ),
            [input.site_node_id.into()],
        ))
        .await?
        .is_some();
    if !is_site {
        return Err(invalid("SITE_SETTING_NOT_A_SITE"));
    }
    let current = tx
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            format!(
                "SELECT CASE WHEN {} THEN 'false' ELSE s.value_json END AS value_json, s.row_version \
                   FROM site_settings s WHERE s.site_node_id = ? AND s.setting_key = ?",
                rule_refused_sql()
            ),
            [input.site_node_id.into(), input.key.clone().into()],
        ))
        .await?;
    let (old_value, current_version) = match &current {
        Some(r) => (
            Some(get::<String>(r, "value_json")?),
            Some(get::<i64>(r, "row_version")?),
        ),
        None => (None, None),
    };
    if current_version != input.expected_row_version {
        return Err(invalid("SITE_SETTING_STALE"));
    }
    let new_value = input.value.to_string();
    let now = Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string();
    if current.is_some() {
        tx.execute(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "UPDATE site_settings SET value_json = ?, updated_by_id = ?, updated_at = ?, row_version = row_version + 1 \
             WHERE site_node_id = ? AND setting_key = ?",
            [
                new_value.clone().into(),
                actor_id.into(),
                now.clone().into(),
                input.site_node_id.into(),
                input.key.clone().into(),
            ],
        ))
        .await?;
    } else {
        // One identity per site and rule on every device (two devices setting it meet on one row).
        let sync_id = match optional_entity_sync_id(&tx, "org_nodes", input.site_node_id).await? {
            Some(site) => seeded_entity_sync_id("site_settings", &format!("{site}|{}", input.key)),
            None => new_entity_sync_id(),
        };
        tx.execute(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "INSERT INTO site_settings (entity_sync_id, site_node_id, setting_key, value_json, updated_by_id, \
             updated_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
            [
                sync_id.into(),
                input.site_node_id.into(),
                input.key.clone().into(),
                new_value.clone().into(),
                actor_id.into(),
                now.clone().into(),
                now.clone().into(),
            ],
        ))
        .await?;
    }
    tx.execute(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        "INSERT INTO site_setting_events (entity_sync_id, site_node_id, setting_key, old_value_json, \
         new_value_json, reason, changed_by_id, required_step_up, changed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        [
            new_entity_sync_id().into(),
            input.site_node_id.into(),
            input.key.clone().into(),
            old_value.into(),
            new_value.into(),
            reason.to_string().into(),
            actor_id.into(),
            i32::from(required_step_up).into(),
            now.into(),
        ],
    ))
    .await?;
    tx.commit().await?;
    Ok(())
}

/// One audited change of a site rule.
#[derive(Debug, Clone, Serialize)]
pub struct SiteSettingEvent {
    pub id: i64,
    pub old_value: Option<bool>,
    pub new_value: bool,
    pub reason: String,
    pub changed_by_name: Option<String>,
    pub required_step_up: bool,
    pub changed_at: String,
    /// Made here and refused by the server.
    pub refused: bool,
}

/// The changes of `key` at a site, newest first, including those made at the nodes it replaced
/// (a new organisation structure moves a site's rules, not their audit events:
/// `org::validation::NODES_REPLACED_BY_SQL`).
pub async fn list_site_setting_events(
    db: &DatabaseConnection,
    site_node_id: i64,
    key: &str,
    limit: u64,
) -> AppResult<Vec<SiteSettingEvent>> {
    let rows = db
        .query_all(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            format!(
                "SELECT e.id, e.old_value_json, e.new_value_json, e.reason, e.required_step_up, e.changed_at, \
                        COALESCE(u.display_name, u.username) AS changed_by_name, {} AS refused \
                 FROM site_setting_events e LEFT JOIN user_accounts u ON u.id = e.changed_by_id \
                 WHERE (e.site_node_id = ? OR e.site_node_id IN ({})) AND e.setting_key = ? \
                 ORDER BY e.changed_at DESC, e.id DESC LIMIT ?",
                event_refused_sql(),
                crate::org::validation::NODES_REPLACED_BY_SQL
            ),
            [
                site_node_id.into(),
                site_node_id.into(),
                site_node_id.into(),
                key.into(),
                limit.min(200).into(),
            ],
        ))
        .await?;
    let flag = |v: Option<String>| -> AppResult<Option<bool>> {
        Ok(v.and_then(|s| serde_json::from_str::<bool>(s.trim()).ok()))
    };
    rows.iter()
        .map(|r| {
            Ok(SiteSettingEvent {
                id: get(r, "id")?,
                old_value: flag(get(r, "old_value_json")?)?,
                new_value: flag(Some(get(r, "new_value_json")?))?.unwrap_or(false),
                reason: get(r, "reason")?,
                changed_by_name: get(r, "changed_by_name")?,
                required_step_up: get::<i64>(r, "required_step_up")? != 0,
                changed_at: get(r, "changed_at")?,
                refused: get::<i64>(r, "refused")? != 0,
            })
        })
        .collect()
}

// ── Arrival by synchronisation ─────────────────────────────────────────────────────────

/// What to do with a received row.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum InboundVerdict {
    /// Wait (a parent row or its audit event has not been applied yet).
    Defer(String),
    /// Refuse: a sync conflict for a person to decide.
    Conflict { code: &'static str, message: String },
}

fn text<'a>(payload: &'a serde_json::Map<String, serde_json::Value>, key: &str) -> Option<&'a str> {
    payload.get(key).and_then(serde_json::Value::as_str)
}

/// Local id of a row referenced by its sync id in a payload.
async fn local_id<C: ConnectionTrait>(conn: &C, table: &str, sync_id: Option<&str>) -> AppResult<Option<i64>> {
    let Some(sync_id) = sync_id else { return Ok(None) };
    conn.query_one(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        format!("SELECT id FROM {table} WHERE entity_sync_id = ?"),
        [sync_id.into()],
    ))
    .await?
    .map(|r| get::<i64>(&r, "id"))
    .transpose()
}

/// Whether `user_id` may switch a rule on: every one of [`RELAXING_RIGHTS`], plant-wide.
async fn may_relax<C: ConnectionTrait>(conn: &C, user_id: i64) -> AppResult<bool> {
    for right in RELAXING_RIGHTS {
        if !holds_tenant_right(conn, user_id, right).await? {
            return Ok(false);
        }
    }
    Ok(true)
}

/// The single rule of a plant-wide right holder, over `user_accounts ua`: an active, not deleted
/// account that is an administrator or holds the permission (bound last) through a tenant-scope
/// assignment in force that is not an emergency grant
/// ([`crate::rbac::resolver::PERMANENT_ASSIGNMENT_IN_FORCE_SQL`]). Shared by
/// [`holds_tenant_right`] and [`tenant_right_holders`] so the check and the list never differ.
fn tenant_right_holder_condition(permission: &str) -> (String, Vec<sea_orm::Value>) {
    use crate::rbac::resolver::{assignment_clock, permanent_binds, PERMANENT_ASSIGNMENT_IN_FORCE_SQL};
    let sql = format!(
        "ua.is_active = 1 AND ua.deleted_at IS NULL AND (ua.is_admin = 1 OR EXISTS ( \
           SELECT 1 FROM user_scope_assignments usa \
             JOIN role_permissions rp ON rp.role_id = usa.role_id \
             JOIN permissions p ON p.id = rp.permission_id \
            WHERE usa.user_id = ua.id AND usa.scope_type = 'tenant' \
              AND {PERMANENT_ASSIGNMENT_IN_FORCE_SQL} AND p.name = ?))"
    );
    let mut values: Vec<sea_orm::Value> = permanent_binds(&assignment_clock()).into();
    values.push(permission.into());
    (sql, values)
}

/// Whether `user_id` (active account) holds `permission` tenant-wide now, through a role in force
/// that is not an emergency grant, or is an administrator. Used to re-check, on arrival, the right
/// of the person named by a received row.
pub(crate) async fn holds_tenant_right<C: ConnectionTrait>(
    conn: &C,
    user_id: i64,
    permission: &str,
) -> AppResult<bool> {
    let (condition, mut values) = tenant_right_holder_condition(permission);
    values.push(user_id.into());
    Ok(conn
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            format!("SELECT 1 AS ok FROM user_accounts ua WHERE {condition} AND ua.id = ?"),
            values,
        ))
        .await?
        .is_some())
}

/// Every account that [`holds_tenant_right`] accepts for `permission` now, as (id, display name or
/// user name), ordered by name: the people a screen may offer where that check will be made.
pub(crate) async fn tenant_right_holders<C: ConnectionTrait>(
    conn: &C,
    permission: &str,
) -> AppResult<Vec<(i64, String)>> {
    let (condition, values) = tenant_right_holder_condition(permission);
    conn.query_all(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        format!(
            "SELECT ua.id, COALESCE(ua.display_name, ua.username) AS name FROM user_accounts ua \
             WHERE {condition} ORDER BY name COLLATE NOCASE, ua.id"
        ),
        values,
    ))
    .await?
    .iter()
    .map(|r| Ok((get::<i64>(r, "id")?, get::<String>(r, "name")?)))
    .collect()
}

/// Clock difference tolerated between devices for a received change of a site rule. Desktop
/// clocks without time synchronisation drift by seconds to a few minutes; ten minutes covers
/// that, while an event dated further ahead could otherwise stay the "latest" change for ever
/// and block every later legitimate change of the rule.
pub(crate) const MAX_CLOCK_SKEW_MINUTES: i64 = 10;

/// A timestamp as a UTC instant (RFC 3339 with `Z`, an offset, or fractional seconds; or the
/// SQLite `YYYY-MM-DD HH:MM:SS` form, read as UTC). `None` when unreadable.
pub(crate) fn instant(raw: &str) -> Option<chrono::DateTime<Utc>> {
    let raw = raw.trim();
    chrono::DateTime::parse_from_rfc3339(raw)
        .map(|d| d.with_timezone(&Utc))
        .ok()
        .or_else(|| {
            chrono::NaiveDateTime::parse_from_str(raw, "%Y-%m-%d %H:%M:%S")
                .ok()
                .map(|n| n.and_utc())
        })
}

fn bool_of(raw: Option<&str>) -> Option<bool> {
    raw.and_then(|v| serde_json::from_str::<bool>(v.trim()).ok())
}

/// A per-site rule received by synchronisation (`site_settings`). Unknown rule or unreadable
/// value: conflict. Turning a rule OFF (the strict side) is applied. Turning it ON is applied only
/// with its audit event here (same site, rule, value and moment; step-up; a reason; made by an
/// administrator, [`RELAXING_RIGHTS`]); until that event is here the rule waits (deferred), whether the event
/// is already in the inbox or not received yet. A later audited change that does not match (an
/// older "on" replayed, another author, no step-up or reason) is a conflict.
///
/// One move needs no new audit event: the publish of a new organisation structure moves every
/// rule from a former node to the node replacing it (`org::validation::publish_model_with_remap`),
/// keeping its value, time and author. A rule held here (same row) turned on, received still on,
/// with the same time and author, but on another site, is applied when the site held here is a
/// node deleted here, the received site is the node that replaced it
/// (`org::validation::node_replaces_deleted_node`) and no change of the rule is recorded here at
/// that site or the nodes it replaced after the time held: nothing is turned on that was not
/// already on, and the rule stays on the site it was audited for, under its new node. Any other
/// such row (another time or author, or a later change recorded here, such as an audited "off" at
/// the copy) is judged as a rule turned on. A move off a node deleted here onto any other site is a
/// conflict; a move while the site held here is still live (the node deletes not received yet)
/// waits like a rule turned on.
///
/// A rule received turned on at a node deleted here, or received (on or off) on a node of a draft
/// structure, is a conflict, as `set_site_setting` refuses it: neither is a site, and a rule on a
/// draft copy would block every later publish (`org::validation::collect_site_rules_on_draft_copies`).
/// Except a rule moved by a publish that arrived here only in part (its former nodes deleted, its
/// new structure not activated yet: `org::validation::node_copy_awaits_activation`): it waits. A
/// rule received turned off at a node deleted here (turned off there before the publish) is
/// applied: the strict side, which takes the rule off the copy it was moved to.
pub(crate) async fn inbound_site_setting_check<C: ConnectionTrait>(
    conn: &C,
    entity_sync_id: &str,
    payload: &serde_json::Map<String, serde_json::Value>,
) -> AppResult<Option<InboundVerdict>> {
    let key = text(payload, "setting_key").unwrap_or_default();
    if site_definition(key).is_none() {
        return Ok(Some(InboundVerdict::Conflict {
            code: "SITE_SETTING_UNKNOWN",
            message: format!("unknown site rule '{key}'"),
        }));
    }
    let Some(value) = bool_of(text(payload, "value_json")) else {
        return Ok(Some(InboundVerdict::Conflict {
            code: "SITE_SETTING_INVALID",
            message: format!("site rule '{key}': value is not true or false"),
        }));
    };
    let site_sync = text(payload, "site_node_sync_id");
    let Some(site) = local_id(conn, "org_nodes", site_sync).await? else {
        return Ok(Some(InboundVerdict::Defer("site not applied yet".into())));
    };
    if let Some(verdict) = received_site_not_a_site(conn, key, site, value).await? {
        return Ok(Some(verdict));
    }
    if !value {
        return Ok(None);
    }
    if let Some(verdict) = moved_by_publish(conn, entity_sync_id, key, site, payload).await? {
        return Ok(verdict);
    }
    let Some(changed_at) = text(payload, "updated_at").and_then(instant) else {
        return Ok(Some(InboundVerdict::Conflict {
            code: "SITE_SETTING_INVALID",
            message: format!("site rule '{key}': the time of the change cannot be read"),
        }));
    };
    // The rule's latest audited change at this site, compared as instants (formats differ
    // between devices): an older "on" replayed after a later "off" is refused. The site's history
    // includes the nodes it replaced (a publish moves the rule, keeping its time and author, but
    // not its events: `org::validation::NODES_REPLACED_BY_SQL`), so a PC that did not hold the rule
    // before the publish still finds the change it records.
    let events = conn
        .query_all(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            format!(
                "SELECT id, changed_by_id, new_value_json, required_step_up, reason, changed_at FROM site_setting_events \
                  WHERE (site_node_id = ? OR site_node_id IN ({})) AND setting_key = ?",
                crate::org::validation::NODES_REPLACED_BY_SQL
            ),
            [site.into(), site.into(), key.into()],
        ))
        .await?;
    let mut latest: Option<(chrono::DateTime<Utc>, i64, &QueryResult)> = None;
    for e in &events {
        let Some(at) = instant(&get::<String>(e, "changed_at")?) else {
            continue;
        };
        let id: i64 = get(e, "id")?;
        if latest.as_ref().is_none_or(|(l_at, l_id, _)| (at, id) > (*l_at, *l_id)) {
            latest = Some((at, id, e));
        }
    }
    if let Some((event_at, _, event)) = latest {
        if event_at >= changed_at {
            let by: Option<i64> = get(event, "changed_by_id")?;
            let reason: String = get(event, "reason")?;
            let audited_on = event_at == changed_at
                && bool_of(Some(get::<String>(event, "new_value_json")?.as_str())) == Some(true)
                && get::<i64>(event, "required_step_up")? == 1
                && reason.trim().chars().count() >= super::catalog::MIN_REASON_CHARS;
            let updated_by = local_id(conn, "user_accounts", text(payload, "updated_by_sync_id")).await?;
            let by_administrator = match by {
                Some(u) => may_relax(conn, u).await?,
                None => false,
            };
            if audited_on && by.is_some() && by == updated_by && by_administrator {
                return Ok(None);
            }
            return Ok(Some(InboundVerdict::Conflict {
                code: "SITE_SETTING_UNAUDITED",
                message: format!(
                    "site rule '{key}' turned on without being its latest audited change by an administrator"
                ),
            }));
        }
    }
    // No audited change at or after this one here yet. The origin writes the rule and then its
    // event in one transaction, so the event follows the rule in the outbox; but a push batch
    // (`SYNC_OUTBOX_BATCH_SIZE`, outbox id order) or a server delta page can end between the two,
    // and this device applies each exchange's rows before the next one arrives. So the rule waits
    // for its event like a row waiting for its parent, instead of becoming a conflict a person must
    // resolve for a legitimate change. While it waits the rule is not on here (the strict side), and
    // the wait shows in the sync status as a deferred row.
    //
    // Not for an author who may not change it: their event is refused
    // ([`inbound_site_setting_event_check`]) and would never come.
    if let Some(verdict) = switched_on_by(conn, key, text(payload, "updated_by_sync_id")).await? {
        return Ok(Some(verdict));
    }
    let waiting = conn
        .query_all(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT json_extract(payload_json, '$.changed_at') AS changed_at FROM sync_inbox \
              WHERE entity_type = 'site_setting_events' AND apply_status IN ('pending', 'deferred') \
                AND json_extract(payload_json, '$.site_node_sync_id') = ? \
                AND json_extract(payload_json, '$.setting_key') = ?",
            [site_sync.unwrap_or_default().into(), key.into()],
        ))
        .await?;
    let mut in_inbox = false;
    for w in &waiting {
        if get::<Option<String>>(w, "changed_at")?.as_deref().and_then(instant) == Some(changed_at) {
            in_inbox = true;
        }
    }
    Ok(Some(InboundVerdict::Defer(if in_inbox {
        format!("site rule '{key}': its audit event is received but not applied yet")
    } else {
        format!("site rule '{key}': waiting for its audit event (step-up, reason, administrator)")
    })))
}

/// A received rule whose site (`site`, local id) is no site here: a node deleted here, or a node of
/// a draft structure. `None`: a live node outside a draft. A node of a draft that is the copy of
/// a node deleted here while its structure awaits activation (a publish arrived in part) waits.
///
/// Also `None` for a rule turned off (`value` false) on a node deleted here: an "off" made at a
/// site before a publish replaced it, received after the publish. The publish moved the rule held
/// here to the copy; applying the "off" (same row) takes it back off the copy, so the copy falls to
/// the strict default, as on the PC that turned it off. Refusing it would leave the copy on here
/// while the "off" event at the former node (append-only) reaches every PC.
async fn received_site_not_a_site<C: ConnectionTrait>(
    conn: &C,
    key: &str,
    site: i64,
    value: bool,
) -> AppResult<Option<InboundVerdict>> {
    let Some(node) = conn
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            format!(
                "SELECT CASE WHEN n.deleted_at IS NULL THEN 0 ELSE 1 END AS deleted, \
                        CASE WHEN {NOT_A_DRAFT_NODE_SQL} THEN 0 ELSE 1 END AS draft \
                   FROM org_nodes n WHERE n.id = ?"
            ),
            [site.into()],
        ))
        .await?
    else {
        return Ok(Some(InboundVerdict::Defer("site not applied yet".into())));
    };
    let deleted = get::<i64>(&node, "deleted")? != 0;
    let draft = get::<i64>(&node, "draft")? != 0;
    if (!deleted && !draft) || (deleted && !value) {
        return Ok(None);
    }
    if !deleted && crate::org::validation::node_copy_awaits_activation(conn, None, site).await? {
        return Ok(Some(InboundVerdict::Defer(format!(
            "site rule '{key}': the new organisation structure of its site is not active here yet"
        ))));
    }
    Ok(Some(InboundVerdict::Conflict {
        code: "SITE_SETTING_NOT_A_SITE",
        message: format!(
            "site rule '{key}' received on a node that is no site here ({})",
            if deleted {
                "deleted by a new organisation structure"
            } else {
                "a node of a draft organisation structure"
            }
        ),
    }))
}

/// A received rule turned on (`key` at local site `site`) judged as the move of the row held here
/// by an organisation publish ([`inbound_site_setting_check`]). `None`: not such a move (no row held
/// here, same site, another rule, or not on here, or its site here not deleted), or not the row as
/// the publish moved it (another time or author than held here, or a change of the rule recorded
/// here at the site or the nodes it replaced after that time): judged as a rule turned on.
/// `Some(None)`: the rule held on moves, unchanged, to the node replacing its deleted node:
/// applied. `Some(Some(conflict))`: moved off a node deleted here onto a site that does not replace
/// it.
///
/// The time and author must be the ones held here because the publish keeps both: a row received
/// with another time or author was changed after the move, and only an audit event can accept that
/// (otherwise the author shown in Settings could be forged, or an older "on" replayed with a new
/// time). The later changes recorded here are checked because this PC may hold the rule on at the
/// former node while it already holds a later audited "off" at the copy (made on another PC after
/// the publish): a replayed "on" must meet that "off", which [`inbound_site_setting_check`] refuses.
async fn moved_by_publish<C: ConnectionTrait>(
    conn: &C,
    entity_sync_id: &str,
    key: &str,
    site: i64,
    payload: &serde_json::Map<String, serde_json::Value>,
) -> AppResult<Option<Option<InboundVerdict>>> {
    let Some(held) = conn
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT s.site_node_id, s.setting_key, s.updated_by_id, s.updated_at, \
                    CASE WHEN n.deleted_at IS NULL THEN 0 ELSE 1 END AS site_deleted \
             FROM site_settings s JOIN org_nodes n ON n.id = s.site_node_id \
             WHERE s.entity_sync_id = ?",
            [entity_sync_id.into()],
        ))
        .await?
    else {
        return Ok(None);
    };
    let held_site: i64 = get(&held, "site_node_id")?;
    let held_key: String = get(&held, "setting_key")?;
    let held_on = rule_in_force(conn, entity_sync_id).await?;
    if held_site == site || held_key != key || !held_on || get::<i64>(&held, "site_deleted")? == 0 {
        return Ok(None);
    }
    if !crate::org::validation::node_replaces_deleted_node(conn, held_site, site).await? {
        return Ok(Some(Some(InboundVerdict::Conflict {
            code: "SITE_SETTING_MOVED",
            message: format!(
                "site rule '{key}' turned on here at a site deleted here: received on another site that does not \
                 replace it (a new organisation structure moves a rule only to the copy of its site)"
            ),
        })));
    }
    // The row as the publish moved it: same time (as instants: formats differ between devices)
    // and same author as held here.
    let Some(held_at) = get::<Option<String>>(&held, "updated_at")?.as_deref().and_then(instant) else {
        return Ok(None);
    };
    let held_by: Option<i64> = get(&held, "updated_by_id")?;
    let received_by = local_id(conn, "user_accounts", text(payload, "updated_by_sync_id")).await?;
    if text(payload, "updated_at").and_then(instant) != Some(held_at) || held_by.is_none() || received_by != held_by {
        return Ok(None);
    }
    // No change of the rule recorded here after that time, at the site or the nodes it replaced.
    let events = conn
        .query_all(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            format!(
                "SELECT changed_at FROM site_setting_events \
                  WHERE (site_node_id = ? OR site_node_id IN ({})) AND setting_key = ?",
                crate::org::validation::NODES_REPLACED_BY_SQL
            ),
            [site.into(), site.into(), key.into()],
        ))
        .await?;
    for e in &events {
        // An unreadable time cannot be ordered: not the row as moved, judged as a rule turned on.
        match instant(&get::<String>(e, "changed_at")?) {
            Some(at) if at <= held_at => {}
            _ => return Ok(None),
        }
    }
    Ok(Some(None))
}

/// Who switched the rule `key` on (`author`: their sync id). `None`: an administrator here now
/// ([`may_relax`]). It waits while the account or its rights are still arriving; else it is a conflict.
async fn switched_on_by<C: ConnectionTrait>(
    conn: &C,
    key: &str,
    author: Option<&str>,
) -> AppResult<Option<InboundVerdict>> {
    let unaudited = |why: &str| {
        Ok(Some(InboundVerdict::Conflict {
            code: "SITE_SETTING_UNAUDITED",
            message: format!("site rule '{key}' turned on {why}"),
        }))
    };
    let Some(author) = author else {
        return unaudited("without its author");
    };
    let Some(user) = local_id(conn, "user_accounts", Some(author)).await? else {
        return Ok(Some(InboundVerdict::Defer(format!(
            "site rule '{key}': its author {author} is not applied yet"
        ))));
    };
    if may_relax(conn, user).await? {
        return Ok(None);
    }
    // Waiting helps only when every right they lack is on its way.
    let mut rights_arriving = true;
    for right in RELAXING_RIGHTS {
        rights_arriving = rights_arriving
            && (holds_tenant_right(conn, user, right).await?
                || crate::permit::sync_check::rights_may_still_arrive(conn, author, right).await?);
    }
    if rights_arriving || crate::sync::grant_check::admin_rights_may_still_arrive(conn, author).await? {
        return Ok(Some(InboundVerdict::Defer(format!(
            "site rule '{key}': the rights of its author {author} are still arriving"
        ))));
    }
    unaudited("by someone who is not an administrator here")
}

/// An audit event of a per-site rule received by synchronisation (`site_setting_events`): known
/// rule, readable values, a reason, and, when it relaxes the site, step-up and an administrator
/// ([`RELAXING_RIGHTS`]). The history alone decides on work already done ([`site_setting_was_on`]), so its
/// author is judged when it arrives, never again afterwards: an administrator who leaves later does
/// not undo the work done under the rule.
pub(crate) async fn inbound_site_setting_event_check<C: ConnectionTrait>(
    conn: &C,
    payload: &serde_json::Map<String, serde_json::Value>,
) -> AppResult<Option<InboundVerdict>> {
    let key = text(payload, "setting_key").unwrap_or_default();
    let conflict = |message: String| {
        Ok(Some(InboundVerdict::Conflict {
            code: "SITE_SETTING_EVENT_INVALID",
            message,
        }))
    };
    if site_definition(key).is_none() {
        return conflict(format!("unknown site rule '{key}'"));
    }
    let Some(new_value) = bool_of(text(payload, "new_value_json")) else {
        return conflict(format!("site rule '{key}': new value is not true or false"));
    };
    if text(payload, "old_value_json").is_some() && bool_of(text(payload, "old_value_json")).is_none() {
        return conflict(format!("site rule '{key}': old value is not true or false"));
    }
    let reason_ok =
        text(payload, "reason").is_some_and(|r| r.trim().chars().count() >= super::catalog::MIN_REASON_CHARS);
    let step_up = payload
        .get("required_step_up")
        .and_then(|v| v.as_i64().or_else(|| v.as_bool().map(i64::from)))
        == Some(1);
    if !reason_ok || (new_value && !step_up) {
        return conflict(format!("site rule '{key}': change without a reason or without step-up"));
    }
    let Some(at) = text(payload, "changed_at").and_then(instant) else {
        return conflict(format!("site rule '{key}': the time of the change cannot be read"));
    };
    if at > Utc::now() + chrono::Duration::minutes(MAX_CLOCK_SKEW_MINUTES) {
        return conflict(format!("site rule '{key}': change dated in the future ({at})"));
    }
    if new_value {
        return switched_on_by(conn, key, text(payload, "changed_by_sync_id")).await;
    }
    Ok(None)
}
