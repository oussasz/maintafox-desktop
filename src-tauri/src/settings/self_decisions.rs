//! How many times this month someone decided on their own work where a site allows it: shown next to
//! the rule, so that a plant sees how it is used (owner decision 2026-12-24).

use std::collections::{HashMap, HashSet};

use chrono::{Datelike, NaiveTime, TimeZone, Utc};
use sea_orm::{ConnectionTrait, DatabaseConnection, DbBackend, Statement};

use crate::auth::scope::Anchor;
use crate::di::access::DECLARER_DECISION_SETTING;
use crate::errors::{AppError, AppResult};
use crate::inventory::approvals::PURCHASE_SELF_APPROVAL_SETTING;
use crate::planning::weekly_schedule::planning_site_of_node;
use crate::pm::four_eyes::PLAN_SELF_APPROVAL_SETTING;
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

fn read(e: sea_orm::DbErr) -> AppError {
    AppError::Internal(anyhow::anyhow!("self decisions: {e}"))
}

/// Requisitions and purchase orders approved this month by their author, at each site. An event
/// received before migration 167 holds the other PC's ids (`sync_history_foreign_rows`): not counted.
async fn purchases_this_month(db: &DatabaseConnection) -> AppResult<HashMap<i64, i64>> {
    let since = month_start();
    let n: i64 = db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT (SELECT COUNT(DISTINCT r.id) FROM procurement_requisitions r \
                       JOIN inventory_state_events e ON e.entity_type = 'requisition' AND e.entity_id = r.id \
                      WHERE e.to_status = 'APPROVED' AND e.actor_id = r.requested_by_id AND e.changed_at >= ? \
                        AND NOT EXISTS (SELECT 1 FROM sync_history_foreign_rows f \
                                         WHERE f.entity_type = 'inventory_state_events' \
                                           AND f.entity_sync_id = e.entity_sync_id)) \
                  + (SELECT COUNT(*) FROM purchase_orders po \
                      WHERE po.approved_by_id = po.ordered_by_id AND po.approved_at >= ?) AS n",
            [since.clone().into(), since.into()],
        ))
        .await?
        .map(|r| r.try_get("", "n").map_err(read))
        .transpose()?
        .unwrap_or(0);
    Ok(super::site::planning_sites(db)
        .await?
        .into_iter()
        .map(|site| (site, n))
        .collect())
}

/// Plans approved and plan versions published this month without a second person, by site.
async fn plans_this_month(db: &DatabaseConnection) -> AppResult<HashMap<i64, i64>> {
    let since = month_start();
    let rows = db
        .query_all(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT id AS plan FROM pm_plans WHERE self_approved = 1 AND approved_at >= ? \
             UNION ALL \
             SELECT pm_plan_id FROM pm_plan_versions WHERE self_published = 1 AND published_at >= ?",
            [since.clone().into(), since.into()],
        ))
        .await?;
    let sites = super::site::planning_sites(db).await?;
    let mut counts: HashMap<i64, i64> = HashMap::new();
    for r in rows {
        let plan: i64 = r.try_get("", "plan").map_err(read)?;
        let site = match crate::pm::access::plan_anchor(db, plan).await? {
            Anchor::Node(node) => planning_site_of_node(db, node).await?,
            Anchor::Unknown | Anchor::Plant => None,
        };
        for site in site.map_or_else(|| sites.clone(), |site| vec![site]) {
            *counts.entry(site).or_default() += 1;
        }
    }
    Ok(counts)
}

/// Per site, the records of this month decided by the person the rule `key` normally excludes:
/// requests approved or converted by their declarer, work orders verified by who did the work, plans
/// approved and plan versions published by their author, purchases approved by their author. A
/// purchase, or a plan for the whole plant, belongs to no site: it counts at each.
/// `None` for the other rules.
pub(crate) async fn this_month(db: &DatabaseConnection, key: &str) -> AppResult<Option<HashMap<i64, i64>>> {
    if key == PURCHASE_SELF_APPROVAL_SETTING {
        return purchases_this_month(db).await.map(Some);
    }
    if key == PLAN_SELF_APPROVAL_SETTING {
        return plans_this_month(db).await.map(Some);
    }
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
