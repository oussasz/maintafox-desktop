//! The plant's own messaging groups (Données de référence → Messagerie → Groupes, `msg.manage`).
//!
//! Teams are groups already (a team is a recipient of its own); these groups gather people, teams
//! and organisation units that do not form a team: "Chefs d'équipe", "Astreinte week-end",
//! "Magasin + Achats". Members are resolved when read. A removed member keeps its row with
//! `removed_at`; a group is deactivated, never deleted, so the conversations that named it keep
//! their label. Every change is written in the audit chain.

use std::collections::BTreeSet;

use sea_orm::{ConnectionTrait, DbBackend, Statement, TransactionTrait};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use super::{
    now_utc, refuse, ERR_GROUP_MEMBER_UNKNOWN, ERR_GROUP_NAME_REQUIRED, ERR_GROUP_NAME_TAKEN, ERR_GROUP_NOT_FOUND,
    ERR_GROUP_STALE, MEMBER_ORG_NODE, MEMBER_TEAM, MEMBER_USER,
};
use crate::errors::AppResult;

const MAX_NAME_CHARS: usize = 80;
const MAX_DESCRIPTION_CHARS: usize = 500;
const MAX_MEMBERS: usize = 500;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct GroupMember {
    /// `user`, `team` or `org_node`.
    pub kind: String,
    pub ref_id: i64,
    pub label: String,
    /// Team or organisation unit code.
    pub code: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct MessagingGroup {
    pub id: i64,
    pub name: String,
    pub description: String,
    pub is_active: bool,
    /// People in the group today (members, team members, people of the units).
    pub people_count: i64,
    pub members: Vec<GroupMember>,
    pub row_version: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct GroupMemberInput {
    pub kind: String,
    pub id: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct SaveGroupInput {
    /// `None`: a new group.
    pub id: Option<i64>,
    /// The version read, for an existing group (a change made meanwhile is refused).
    pub expected_row_version: Option<i64>,
    pub name: String,
    #[serde(default)]
    pub description: String,
    pub members: Vec<GroupMemberInput>,
}

/// Distinct active accounts in the group bound as the only `?` (column `user_id`).
const PEOPLE_OF_GROUP_SQL: &str = "WITH RECURSIVE \
    mem AS (SELECT * FROM msg_group_members WHERE msg_group_id = ? AND removed_at IS NULL), \
    nodes(id) AS (SELECT org_node_id FROM mem WHERE member_kind = 'org_node' AND org_node_id IS NOT NULL \
                  UNION SELECT n.id FROM org_nodes n JOIN nodes p ON n.parent_id = p.id), \
    everyone(user_id) AS ( \
      SELECT user_id FROM mem WHERE member_kind = 'user' AND user_id IS NOT NULL \
      UNION SELECT ua.id FROM personnel_team_assignments pta \
        JOIN user_accounts ua ON ua.personnel_id = pta.personnel_id \
        JOIN teams tm ON tm.id = pta.team_id AND tm.deleted_at IS NULL \
       WHERE pta.team_id IN (SELECT team_id FROM mem WHERE member_kind = 'team') \
         AND (pta.valid_from IS NULL OR date(pta.valid_from) <= date('now')) \
         AND (pta.valid_to IS NULL OR date(pta.valid_to) >= date('now')) \
      UNION SELECT ua.id FROM user_accounts ua JOIN personnel p ON p.id = ua.personnel_id \
       WHERE p.primary_entity_id IN (SELECT id FROM nodes)) \
    SELECT DISTINCT e.user_id FROM everyone e \
      JOIN user_accounts ua ON ua.id = e.user_id AND ua.is_active = 1 AND ua.deleted_at IS NULL";

async fn people_count(conn: &impl ConnectionTrait, group_id: i64) -> AppResult<i64> {
    Ok(conn
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            format!("SELECT COUNT(*) AS n FROM ({PEOPLE_OF_GROUP_SQL})"),
            [group_id.into()],
        ))
        .await?
        .map(|r| r.try_get::<i64>("", "n"))
        .transpose()?
        .unwrap_or(0))
}

async fn members_of(conn: &impl ConnectionTrait, group_id: i64) -> AppResult<Vec<GroupMember>> {
    let rows = conn
        .query_all(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT gm.member_kind, gm.user_id, gm.team_id, gm.org_node_id, \
                    COALESCE(u.display_name, u.username) AS user_name, tm.code AS team_code, tm.name AS team_name, \
                    n.code AS node_code, n.name AS node_name \
               FROM msg_group_members gm \
               LEFT JOIN user_accounts u ON u.id = gm.user_id \
               LEFT JOIN teams tm ON tm.id = gm.team_id \
               LEFT JOIN org_nodes n ON n.id = gm.org_node_id \
              WHERE gm.msg_group_id = ? AND gm.removed_at IS NULL ORDER BY gm.id",
            [group_id.into()],
        ))
        .await?;
    let mut seen = BTreeSet::new();
    let mut out = Vec::new();
    for r in &rows {
        let kind: String = r.try_get("", "member_kind")?;
        let (id, label, code) = match kind.as_str() {
            MEMBER_USER => (
                r.try_get::<Option<i64>>("", "user_id")?,
                r.try_get::<Option<String>>("", "user_name")?,
                None,
            ),
            MEMBER_TEAM => (
                r.try_get::<Option<i64>>("", "team_id")?,
                r.try_get::<Option<String>>("", "team_name")?,
                r.try_get::<Option<String>>("", "team_code")?,
            ),
            MEMBER_ORG_NODE => (
                r.try_get::<Option<i64>>("", "org_node_id")?,
                r.try_get::<Option<String>>("", "node_name")?,
                r.try_get::<Option<String>>("", "node_code")?,
            ),
            _ => continue,
        };
        let (Some(ref_id), Some(label)) = (id, label) else {
            continue;
        };
        if seen.insert((kind.clone(), ref_id)) {
            out.push(GroupMember {
                kind,
                ref_id,
                label,
                code,
            });
        }
    }
    Ok(out)
}

async fn group_row(conn: &impl ConnectionTrait, r: &sea_orm::QueryResult) -> AppResult<MessagingGroup> {
    let id: i64 = r.try_get("", "id")?;
    Ok(MessagingGroup {
        id,
        name: r.try_get("", "name")?,
        description: r.try_get("", "description")?,
        is_active: r.try_get::<i64>("", "is_active")? != 0,
        people_count: people_count(conn, id).await?,
        members: members_of(conn, id).await?,
        row_version: r.try_get("", "row_version")?,
    })
}

/// Every group, active first, by name.
pub async fn list_groups(conn: &impl ConnectionTrait) -> AppResult<Vec<MessagingGroup>> {
    let rows = conn
        .query_all(Statement::from_string(
            DbBackend::Sqlite,
            "SELECT id, name, description, is_active, row_version FROM msg_groups \
              ORDER BY is_active DESC, name COLLATE NOCASE, id"
                .to_string(),
        ))
        .await?;
    let mut out = Vec::with_capacity(rows.len());
    for r in &rows {
        out.push(group_row(conn, r).await?);
    }
    Ok(out)
}

/// The active groups (recipients).
pub async fn active_groups(conn: &impl ConnectionTrait) -> AppResult<Vec<MessagingGroup>> {
    Ok(list_groups(conn).await?.into_iter().filter(|g| g.is_active).collect())
}

async fn member_exists(conn: &impl ConnectionTrait, m: &GroupMemberInput) -> AppResult<bool> {
    let sql = match m.kind.as_str() {
        MEMBER_USER => "SELECT 1 AS ok FROM user_accounts WHERE id = ? AND deleted_at IS NULL",
        MEMBER_TEAM => "SELECT 1 AS ok FROM teams WHERE id = ? AND deleted_at IS NULL",
        MEMBER_ORG_NODE => "SELECT 1 AS ok FROM org_nodes WHERE id = ?",
        _ => return Ok(false),
    };
    Ok(conn
        .query_one(Statement::from_sql_and_values(DbBackend::Sqlite, sql, [m.id.into()]))
        .await?
        .is_some())
}

fn audit(
    action: &str,
    group_id: i64,
    actor_id: i64,
    details: serde_json::Value,
) -> crate::audit::writer::AuditEventInput {
    crate::audit::writer::AuditEventInput {
        action_code: action.to_string(),
        target_type: Some("msg_group".to_string()),
        target_id: Some(group_id.to_string()),
        actor_id: Some(actor_id),
        auth_context: "session".to_string(),
        result: "success".to_string(),
        before_hash: None,
        after_hash: None,
        retention_class: "standard".to_string(),
        details_json: Some(details),
    }
}

/// Creates or changes a group: name, description and members (members no longer listed are
/// removed, new ones added), in one transaction with its audit line.
pub async fn save_group<C: ConnectionTrait + TransactionTrait>(
    db: &C,
    actor_id: i64,
    input: &SaveGroupInput,
) -> AppResult<i64> {
    let name = input.name.trim();
    if name.is_empty() {
        return Err(refuse(ERR_GROUP_NAME_REQUIRED, "a group needs a name"));
    }
    if name.chars().count() > MAX_NAME_CHARS {
        return Err(refuse(
            ERR_GROUP_NAME_REQUIRED,
            format!("at most {MAX_NAME_CHARS} characters"),
        ));
    }
    let description: String = input.description.trim().chars().take(MAX_DESCRIPTION_CHARS).collect();
    let mut wanted: Vec<GroupMemberInput> = Vec::new();
    let mut seen = BTreeSet::new();
    for m in input.members.iter().take(MAX_MEMBERS) {
        if !seen.insert((m.kind.clone(), m.id)) {
            continue;
        }
        if !member_exists(db, m).await? {
            return Err(refuse(ERR_GROUP_MEMBER_UNKNOWN, "member not found"));
        }
        wanted.push(m.clone());
    }
    // Compared here, not in SQL: SQLite's LOWER folds only ASCII ("Équipe" and "équipe" are one name).
    let wanted_name = name.to_lowercase();
    let taken = db
        .query_all(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT name FROM msg_groups WHERE id <> ?",
            [input.id.unwrap_or(0).into()],
        ))
        .await?
        .iter()
        .filter_map(|row| row.try_get::<String>("", "name").ok())
        .any(|other| other.trim().to_lowercase() == wanted_name);
    if taken {
        return Err(refuse(ERR_GROUP_NAME_TAKEN, "another group has this name"));
    }
    let now = now_utc();
    let txn = db.begin().await?;
    let (group_id, created) = match input.id {
        None => {
            let res = txn
                .execute(Statement::from_sql_and_values(
                    DbBackend::Sqlite,
                    "INSERT INTO msg_groups (entity_sync_id, name, description, is_active, created_by_id, \
                        created_at, updated_at, row_version) VALUES (?, ?, ?, 1, ?, ?, ?, 1)",
                    [
                        Uuid::new_v4().to_string().into(),
                        name.into(),
                        description.clone().into(),
                        actor_id.into(),
                        now.clone().into(),
                        now.clone().into(),
                    ],
                ))
                .await?;
            (i64::try_from(res.last_insert_id()).unwrap_or_default(), true)
        }
        Some(id) => {
            let res = txn
                .execute(Statement::from_sql_and_values(
                    DbBackend::Sqlite,
                    "UPDATE msg_groups SET name = ?, description = ?, updated_by_id = ?, updated_at = ?, \
                        row_version = row_version + 1 WHERE id = ? AND row_version = ?",
                    [
                        name.into(),
                        description.clone().into(),
                        actor_id.into(),
                        now.clone().into(),
                        id.into(),
                        input.expected_row_version.unwrap_or(-1).into(),
                    ],
                ))
                .await?;
            if res.rows_affected() == 0 {
                let exists = txn
                    .query_one(Statement::from_sql_and_values(
                        DbBackend::Sqlite,
                        "SELECT 1 AS ok FROM msg_groups WHERE id = ?",
                        [id.into()],
                    ))
                    .await?
                    .is_some();
                return Err(if exists {
                    refuse(ERR_GROUP_STALE, "the group was changed meanwhile; reload it")
                } else {
                    refuse(ERR_GROUP_NOT_FOUND, "group not found")
                });
            }
            (id, false)
        }
    };
    let current = members_of(&txn, group_id).await?;
    let current_keys: BTreeSet<(String, i64)> = current.iter().map(|m| (m.kind.clone(), m.ref_id)).collect();
    let wanted_keys: BTreeSet<(String, i64)> = wanted.iter().map(|m| (m.kind.clone(), m.id)).collect();
    let mut added = Vec::new();
    for m in &wanted {
        if current_keys.contains(&(m.kind.clone(), m.id)) {
            continue;
        }
        let (user, team, node) = match m.kind.as_str() {
            MEMBER_USER => (Some(m.id), None, None),
            MEMBER_TEAM => (None, Some(m.id), None),
            _ => (None, None, Some(m.id)),
        };
        txn.execute(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "INSERT INTO msg_group_members (entity_sync_id, msg_group_id, member_kind, user_id, team_id, org_node_id, \
                added_by_id, created_at, updated_at, row_version) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1)",
            [
                Uuid::new_v4().to_string().into(),
                group_id.into(),
                m.kind.clone().into(),
                user.into(),
                team.into(),
                node.into(),
                actor_id.into(),
                now.clone().into(),
                now.clone().into(),
            ],
        ))
        .await?;
        added.push((m.kind.clone(), m.id));
    }
    // Members named by their label, as the removed ones: the audit travels, and a local id means
    // nothing on another PC.
    let labelled = members_of(&txn, group_id).await?;
    let added: Vec<serde_json::Value> = added
        .iter()
        .map(|(kind, id)| {
            let label = labelled
                .iter()
                .find(|m| &m.kind == kind && m.ref_id == *id)
                .map(|m| m.label.clone())
                .unwrap_or_default();
            serde_json::json!({ "kind": kind, "label": label })
        })
        .collect();
    let mut removed = Vec::new();
    for m in &current {
        if wanted_keys.contains(&(m.kind.clone(), m.ref_id)) {
            continue;
        }
        let column = match m.kind.as_str() {
            MEMBER_USER => "user_id",
            MEMBER_TEAM => "team_id",
            _ => "org_node_id",
        };
        txn.execute(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            format!(
                "UPDATE msg_group_members SET removed_at = ?, removed_by_id = ?, updated_at = ?, \
                    row_version = row_version + 1 \
                  WHERE msg_group_id = ? AND member_kind = ? AND {column} = ? AND removed_at IS NULL"
            ),
            [
                now.clone().into(),
                actor_id.into(),
                now.clone().into(),
                group_id.into(),
                m.kind.clone().into(),
                m.ref_id.into(),
            ],
        ))
        .await?;
        removed.push(serde_json::json!({ "kind": m.kind, "label": m.label }));
    }
    crate::audit::writer::write_audit_event_in(
        &txn,
        audit(
            if created {
                "msg.group.created"
            } else {
                "msg.group.changed"
            },
            group_id,
            actor_id,
            serde_json::json!({ "name": name, "members_added": added, "members_removed": removed }),
        ),
    )
    .await?;
    txn.commit().await?;
    Ok(group_id)
}

/// Deactivates or reactivates a group (a deactivated group is no longer offered nor resolved:
/// its conversations stay with the people named in them).
pub async fn set_group_active<C: ConnectionTrait + TransactionTrait>(
    db: &C,
    actor_id: i64,
    group_id: i64,
    expected_row_version: i64,
    active: bool,
) -> AppResult<()> {
    let now = now_utc();
    let txn = db.begin().await?;
    let res = txn
        .execute(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "UPDATE msg_groups SET is_active = ?, updated_by_id = ?, updated_at = ?, row_version = row_version + 1 \
              WHERE id = ? AND row_version = ?",
            [
                i64::from(active).into(),
                actor_id.into(),
                now.into(),
                group_id.into(),
                expected_row_version.into(),
            ],
        ))
        .await?;
    if res.rows_affected() == 0 {
        return Err(refuse(ERR_GROUP_STALE, "the group was changed meanwhile; reload it"));
    }
    crate::audit::writer::write_audit_event_in(
        &txn,
        audit(
            if active {
                "msg.group.reactivated"
            } else {
                "msg.group.deactivated"
            },
            group_id,
            actor_id,
            serde_json::json!({}),
        ),
    )
    .await?;
    txn.commit().await?;
    Ok(())
}
