//! First steps of a new plant (home page): what already exists, in the order a plant is really set
//! up — a site, a machine, a team, a technician, a work order, its closing (CMMS Advisor
//! 2026-12-24, decisions D3 to D5).
//!
//! Read only. Nothing is stored about the steps: each one is read from the plant's own records at
//! every call, so a deleted machine takes its tick away.

use chrono::{DateTime, Utc};
use sea_orm::{ConnectionTrait, DatabaseConnection, DbBackend, Statement, Value};
use serde::Serialize;

use super::decode;
use crate::auth::rbac::elevated_admin_user_ids;
use crate::errors::AppResult;

/// First version with the guidance: the date this PC applied this migration separates a plant that
/// existed before the update from a plant started with it.
const GUIDANCE_SINCE_MIGRATION: &str = "m20261224_000312_technician_model_phone_rights";
/// The day of that migration: a PC that says it applied it earlier had a wrong clock.
const GUIDANCE_WRITTEN_ON: &str = "2026-12-24T00:00:00Z";

/// Which steps the person can do themselves: right, licence and module (checked by the command).
#[derive(Debug, Clone, Copy, Default)]
pub struct FirstStepsAccess {
    /// Sets up the plant (`org.manage` on the whole plant): without it, no list at all.
    pub sets_up: bool,
    pub site: bool,
    pub machine: bool,
    pub people: bool,
    pub order: bool,
    pub close_order: bool,
}

#[derive(Debug, Serialize, PartialEq, Eq)]
pub struct FirstStepState {
    pub done: bool,
    /// The record that makes the step done, as people call it (never an id).
    pub done_with: Option<String>,
}

/// A `None` step: the person cannot do it, so it is not shown.
#[derive(Debug, Serialize, PartialEq, Eq)]
pub struct FirstStepsList {
    pub site: Option<FirstStepState>,
    pub machine: Option<FirstStepState>,
    pub team: Option<FirstStepState>,
    pub technician: Option<FirstStepState>,
    /// The only person on record is an administrator's own file: it counts as the technician only
    /// for somebody who says they work alone.
    pub only_administrator_person: Option<String>,
    pub order: Option<FirstStepState>,
    pub close_order: Option<FirstStepState>,
    /// The oldest order still open, to open its record (navigation only, never displayed).
    pub order_to_close_id: Option<i64>,
}

#[derive(Debug, Serialize, PartialEq, Eq)]
pub struct FirstSteps {
    /// Every account of the plant is newer than the guidance on this PC. False when unsure.
    pub new_plant: bool,
    /// No request and no work order yet, whatever their status.
    pub not_started: bool,
    pub machine_exists: bool,
    /// `None`: the person does not set up the plant, or the plant started with sample data.
    pub list: Option<FirstStepsList>,
}

pub async fn build_first_steps(db: &DatabaseConnection, access: FirstStepsAccess) -> AppResult<FirstSteps> {
    let machine = first_name(
        db,
        "SELECT asset_id_code || ' · ' || name AS name FROM equipment WHERE deleted_at IS NULL ORDER BY id LIMIT 1",
        vec![],
    )
    .await?;
    let list = if access.sets_up && !crate::db::tenant_bootstrap::sample_data_seeded(db).await? {
        Some(build_list(db, access, machine.clone()).await?)
    } else {
        None
    };
    Ok(FirstSteps {
        new_plant: is_new_plant(db).await?,
        not_started: not_started(db).await?,
        machine_exists: machine.is_some(),
        list,
    })
}

async fn build_list(
    db: &DatabaseConnection,
    access: FirstStepsAccess,
    machine: Option<String>,
) -> AppResult<FirstStepsList> {
    let site = if access.site {
        Some(step(
            first_name(
                db,
                "SELECT n.name AS name FROM org_nodes n \
                 JOIN org_structure_models m ON m.id = n.structure_model_id AND m.status = 'active' \
                 WHERE n.parent_id IS NOT NULL AND n.deleted_at IS NULL AND n.status = 'active' \
                 ORDER BY n.id LIMIT 1",
                vec![],
            )
            .await?,
        ))
    } else {
        None
    };
    let (team, technician, only_administrator_person) = if access.people {
        let team = first_name(
            db,
            "SELECT name FROM teams WHERE deleted_at IS NULL AND status = 'active' ORDER BY id LIMIT 1",
            vec![],
        )
        .await?;
        let (technician, administrator) = people(db).await?;
        let alone = if technician.is_none() { administrator } else { None };
        (Some(step(team)), Some(step(technician)), alone)
    } else {
        (None, None, None)
    };
    let order = if access.order {
        Some(step(order_code(db, "s.code <> 'cancelled'").await?))
    } else {
        None
    };
    let close_order = if access.close_order {
        Some(step(order_code(db, "s.code = 'closed'").await?))
    } else {
        None
    };
    let order_to_close_id = if access.close_order {
        open_order_id(db).await?
    } else {
        None
    };
    Ok(FirstStepsList {
        site,
        machine: access.machine.then(|| step(machine)),
        team,
        technician,
        only_administrator_person,
        order,
        close_order,
        order_to_close_id,
    })
}

fn step(done_with: Option<String>) -> FirstStepState {
    FirstStepState {
        done: done_with.is_some(),
        done_with,
    }
}

async fn first_name(db: &DatabaseConnection, sql: &str, values: Vec<Value>) -> AppResult<Option<String>> {
    db.query_one(Statement::from_sql_and_values(DbBackend::Sqlite, sql, values))
        .await?
        .map(|row| decode::<String>(&row, "name"))
        .transpose()
}

async fn order_code(db: &DatabaseConnection, status_rule: &str) -> AppResult<Option<String>> {
    first_name(
        db,
        &format!(
            "SELECT wo.code AS name FROM work_orders wo JOIN work_order_statuses s ON s.id = wo.status_id \
             WHERE {status_rule} ORDER BY wo.id LIMIT 1"
        ),
        vec![],
    )
    .await
}

async fn open_order_id(db: &DatabaseConnection) -> AppResult<Option<i64>> {
    db.query_one(Statement::from_string(
        DbBackend::Sqlite,
        "SELECT wo.id AS id FROM work_orders wo JOIN work_order_statuses s ON s.id = wo.status_id \
         WHERE s.code NOT IN ('closed', 'cancelled') ORDER BY wo.id LIMIT 1"
            .to_string(),
    ))
    .await?
    .map(|row| decode::<i64>(&row, "id"))
    .transpose()
}

/// The first active person who is not an administrator, and the first who is.
async fn people(db: &DatabaseConnection) -> AppResult<(Option<String>, Option<String>)> {
    let administrators = elevated_admin_user_ids(db).await?;
    let marks = vec!["?"; administrators.len()].join(", ");
    let linked = format!("EXISTS (SELECT 1 FROM user_accounts ua WHERE ua.personnel_id = p.id AND ua.id IN ({marks}))");
    let person = |rule: String| {
        format!("SELECT p.full_name AS name FROM personnel p WHERE p.employment_status = 'active' AND {rule} ORDER BY p.id LIMIT 1")
    };
    let ids: Vec<Value> = administrators.into_iter().map(Value::from).collect();
    let technician = first_name(db, &person(format!("NOT {linked}")), ids.clone()).await?;
    let administrator = first_name(db, &person(linked), ids).await?;
    Ok((technician, administrator))
}

async fn not_started(db: &DatabaseConnection) -> AppResult<bool> {
    let row = db
        .query_one(Statement::from_string(
            DbBackend::Sqlite,
            "SELECT NOT EXISTS (SELECT 1 FROM intervention_requests) \
                AND NOT EXISTS (SELECT 1 FROM work_orders) AS not_started"
                .to_string(),
        ))
        .await?;
    Ok(match row {
        Some(r) => decode::<i64>(&r, "not_started")? == 1,
        None => false,
    })
}

/// Every account, deleted ones included, is at least as recent as the guidance on this PC. An
/// account received and not applied yet, a clock that went back between two updates (an earlier
/// migration applied "after" this one), or no migration date, means "not new": nothing opens by
/// itself.
async fn is_new_plant(db: &DatabaseConnection) -> AppResult<bool> {
    let Some(row) = db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT g.applied_at AS applied_at, \
                 EXISTS (SELECT 1 FROM sync_inbox \
                         WHERE entity_type = 'user_accounts' AND apply_status <> 'applied') \
                 OR EXISTS (SELECT 1 FROM sync_conflicts WHERE entity_type = 'user_accounts') \
                 OR EXISTS (SELECT 1 FROM seaql_migrations o \
                            WHERE o.version < g.version AND o.applied_at > g.applied_at) AS doubt \
             FROM seaql_migrations g WHERE g.version = ?",
            [GUIDANCE_SINCE_MIGRATION.into()],
        ))
        .await?
    else {
        return Ok(false);
    };
    if decode::<i64>(&row, "doubt")? == 1 {
        return Ok(false);
    }
    let Some(since) = DateTime::<Utc>::from_timestamp(decode::<i64>(&row, "applied_at")?, 0) else {
        return Ok(false);
    };
    let accounts = db
        .query_all(Statement::from_string(
            DbBackend::Sqlite,
            "SELECT created_at FROM user_accounts".to_string(),
        ))
        .await?
        .iter()
        .map(|row| decode::<Option<String>>(row, "created_at"))
        .collect::<AppResult<Vec<_>>>()?;
    Ok(all_newer(since, Utc::now(), &accounts))
}

/// Whether the accounts were all created with the guidance already there. Any doubt is a no: no
/// account, an unreadable date, or a clock that was wrong (the migration applied before the day it
/// was written, an account created after now).
pub(super) fn all_newer(since: DateTime<Utc>, now: DateTime<Utc>, created: &[Option<String>]) -> bool {
    let written = account_date(GUIDANCE_WRITTEN_ON);
    !created.is_empty()
        && written.is_some_and(|day| since >= day)
        && created.iter().all(|date| {
            date.as_deref()
                .and_then(account_date)
                .is_some_and(|d| d >= since && d <= now)
        })
}

/// `2026-12-24T08:00:00Z`, or the UTC form `SQLite` writes (`2026-12-24 08:00:00`).
fn account_date(value: &str) -> Option<DateTime<Utc>> {
    let text = value.trim();
    DateTime::parse_from_rfc3339(text)
        .map(|d| d.with_timezone(&Utc))
        .or_else(|_| chrono::NaiveDateTime::parse_from_str(text, "%Y-%m-%d %H:%M:%S").map(|d| d.and_utc()))
        .ok()
}
