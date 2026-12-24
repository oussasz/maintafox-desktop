//! How many times this month someone decided on their own work where a site allows it: shown next to
//! the rule, so that a plant sees how it is used (owner decision 2026-12-24).

use std::collections::{HashMap, HashSet};

use chrono::{Datelike, NaiveTime, TimeZone, Utc};
use sea_orm::{ConnectionTrait, DatabaseConnection, DbBackend, Statement};

use crate::di::access::DECLARER_DECISION_SETTING;
use crate::errors::{AppError, AppResult};
use crate::planning::weekly_schedule::planning_site_of_node;
use crate::wo::closeout::verifier_conflict;
use crate::wo::self_verification::SELF_VERIFICATION_SETTING;

/// The first moment of the current month on this PC, as stored times are written.
fn month_start() -> String {
    let now = crate::clock::now_local();
    let first = now.date_naive().with_day(1).unwrap_or_else(|| now.date_naive());
    let at = chrono::Local
        .from_local_datetime(&first.and_time(NaiveTime::MIN))
        .earliest()
        .map_or_else(|| now.with_timezone(&Utc), |d| d.with_timezone(&Utc));
    at.format("%Y-%m-%dT%H:%M:%SZ").to_string()
}

/// Per site, the records of this month decided by the person the rule `key` normally excludes:
/// requests approved or converted by their declarer, work orders verified by who did the work.
/// `None` for the other rules.
pub(crate) async fn this_month(db: &DatabaseConnection, key: &str) -> AppResult<Option<HashMap<i64, i64>>> {
    let sql = match key {
        DECLARER_DECISION_SETTING => {
            "SELECT DISTINCT r.id AS record, r.org_node_id AS node, e.actor_id AS person \
               FROM di_review_events e JOIN intervention_requests r ON r.id = e.di_id \
              WHERE e.event_type IN ('approved', 'converted') AND e.actor_id = r.submitter_id AND e.acted_at >= ?"
        }
        SELF_VERIFICATION_SETTING => {
            "SELECT DISTINCT wo.id AS record, wo.entity_id AS node, v.verified_by_id AS person \
               FROM work_order_verifications v JOIN work_orders wo ON wo.id = v.work_order_id \
              WHERE wo.entity_id IS NOT NULL AND v.verified_at >= ?"
        }
        _ => return Ok(None),
    };
    let rows = db
        .query_all(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            sql,
            [month_start().into()],
        ))
        .await?;
    let read = |e: sea_orm::DbErr| AppError::Internal(anyhow::anyhow!("self decisions: {e}"));
    let mut site_of: HashMap<i64, Option<i64>> = HashMap::new();
    let mut seen: HashSet<i64> = HashSet::new();
    let mut counts: HashMap<i64, i64> = HashMap::new();
    for r in rows {
        let record: i64 = r.try_get("", "record").map_err(read)?;
        let node: i64 = r.try_get("", "node").map_err(read)?;
        let person: Option<i64> = r.try_get("", "person").map_err(read)?;
        let Some(person) = person else { continue };
        if seen.contains(&record) {
            continue;
        }
        if key == SELF_VERIFICATION_SETTING && verifier_conflict(db, record, person).await?.is_none() {
            continue;
        }
        let site = match site_of.get(&node) {
            Some(site) => *site,
            None => {
                let site = planning_site_of_node(db, node).await?;
                site_of.insert(node, site);
                site
            }
        };
        if let Some(site) = site {
            seen.insert(record);
            *counts.entry(site).or_default() += 1;
        }
    }
    Ok(Some(counts))
}
