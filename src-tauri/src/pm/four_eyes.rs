//! Four-eyes on PM plans (owner four-eyes rule of 2026-10-17, CMMS Advisor 2026-11-06, migration
//! 308), optional per site: the plan rule ([`PLAN_SELF_APPROVAL_SETTING`], CMMS Advisor 2026-12-24)
//! decides alone once it is set at a site, on or off; where it was never set, the opt-out shared with
//! permits and reliability decisions (`reliability::study::decisions::SELF_APPROVAL_SETTING`) is read
//! as before (a rule left on the node a publish replaced counts as set, and is strict: see
//! [`follows_shared_rule`]). The plan rule never lifts anything but the two acts below. No rule set
//! at a site, or one that cannot be read = four-eyes:
//! - **approval** of a plan (proposed → approved, `pm.approve`): the approver is neither the person
//!   who created it nor the person who proposed it, and who proposed it is recorded (a plan proposed
//!   before this version is sent back to draft and proposed again);
//! - **publishing** a version (`pm.edit`): the publisher is neither the person who created the
//!   version nor the person of its last change, and at least one of them is recorded (a draft
//!   written before this version is edited once).
//!
//! Where the plan's site opted out of four-eyes, the same person may do both: the approval or the
//! publish is then flagged (`self_approved`, `self_published`). The site of a plan is the planning
//! site of its anchor (`pm::access`: its equipment's node, its location). A plant-wide plan (an
//! equipment family, a criticality group) or a plan without a site may be self-approved only when
//! every planning site allows it (the strictest rule, as a reliability decision spanning sites).
//!
//! The same rules are judged again on a received approval or publish (`pm::sync_check`), by sync
//! identity, with the opt-out held on the receiving PC.

use sea_orm::{ConnectionTrait, DbBackend, Statement};

use crate::auth::scope::Anchor;
use crate::errors::{AppError, AppResult};
use crate::reliability::study::decisions::{site_rule, strictest, SelfApprovalRule};
use crate::settings::site::{planning_sites, stored_rule, StoredRule};

/// Per-site rule: the author of a plan may approve it and publish its versions.
pub const PLAN_SELF_APPROVAL_SETTING: &str = "pm.allow_self_approval";

/// Refusal codes (`pm:errors.<CODE>`).
pub(crate) mod codes {
    /// The approver created or proposed the plan.
    pub const APPROVER_IS_AUTHOR: &str = "PM_APPROVER_IS_AUTHOR";
    /// Who proposed the plan is not recorded (proposed before this version).
    pub const APPROVAL_AUTHOR_UNKNOWN: &str = "PM_APPROVAL_AUTHOR_UNKNOWN";
    /// The publisher created the version or made its last change.
    pub const PUBLISHER_IS_AUTHOR: &str = "PM_PUBLISHER_IS_AUTHOR";
    /// Neither who created the version nor who last changed it is recorded.
    pub const PUBLISH_AUTHOR_UNKNOWN: &str = "PM_PUBLISH_AUTHOR_UNKNOWN";
}

fn refused(code: &str, message: impl Into<String>, params: &[(&str, String)]) -> AppError {
    crate::errors::org_validation_failed(
        code,
        message,
        params.iter().map(|(k, v)| ((*k).to_string(), v.clone())).collect(),
    )
}

/// Whether `approver` is shown to be a second person on a plan: who proposed it is recorded and is
/// not the approver, and the approver is none of `others` (its creator and the person of its last
/// change; one not recorded, on a plan written before this version, does not stop a proposal made
/// since). Only the creator, the proposer and the last editor are known: someone who edited the plan
/// in between is not (docs/KNOWN_LIMITS.md).
pub(crate) fn approver_is_second_person<T: PartialEq>(
    proposer: Option<&T>,
    others: &[Option<&T>],
    approver: &T,
) -> bool {
    proposer.is_some_and(|p| p != approver) && others.iter().all(|o| *o != Some(approver))
}

/// Whether `publisher` is shown to be a second person on a version: one of `authors` (its creator,
/// the person of its last change) is recorded, and the publisher is none of them.
pub(crate) fn publisher_is_second_person<T: PartialEq>(authors: &[Option<&T>], publisher: &T) -> bool {
    authors.iter().any(Option::is_some) && authors.iter().all(|a| *a != Some(publisher))
}

/// Whether the plans of the planning site `site` follow the shared rule: the plan rule was never set
/// there. A publish of the organisation moves the rules of a site to the node replacing it; an "off"
/// made on another PC before that publish and received after it stays on, or goes back to, the former
/// node (`settings::site::received_site_not_a_site`). The site did set its plan rule then: four-eyes
/// until it is set again, never the shared rule.
pub(crate) async fn follows_shared_rule(db: &impl ConnectionTrait, site: i64) -> AppResult<bool> {
    if stored_rule(db, site, PLAN_SELF_APPROVAL_SETTING).await? != StoredRule::NotSet {
        return Ok(false);
    }
    Ok(db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            format!(
                "SELECT 1 AS held FROM site_settings s WHERE s.setting_key = ? AND s.site_node_id IN ({}) LIMIT 1",
                crate::org::validation::NODES_REPLACED_BY_SQL
            ),
            [PLAN_SELF_APPROVAL_SETTING.into(), site.into()],
        ))
        .await?
        .is_none())
}

/// Four-eyes or the opt-out for the plans of the planning site `site`: the plan rule where it is
/// set, else the shared rule.
pub(crate) async fn plan_rule_of_site(db: &impl ConnectionTrait, site: i64) -> AppResult<SelfApprovalRule> {
    if follows_shared_rule(db, site).await? {
        return site_rule(db, Some(site)).await;
    }
    Ok(match stored_rule(db, site, PLAN_SELF_APPROVAL_SETTING).await? {
        StoredRule::Set(true) => SelfApprovalRule::Allowed,
        StoredRule::Set(false) | StoredRule::Unreadable | StoredRule::NotSet => SelfApprovalRule::FourEyes,
    })
}

/// Every planning site, strictest: self-approval only when each allows it; no site at all: four-eyes.
async fn every_site_rule(db: &impl ConnectionTrait) -> AppResult<SelfApprovalRule> {
    let mut rule: Option<SelfApprovalRule> = None;
    for site in planning_sites(db).await? {
        let here = plan_rule_of_site(db, site).await?;
        rule = Some(rule.map_or(here, |known| strictest(known, here)));
    }
    Ok(rule.unwrap_or(SelfApprovalRule::SiteUnresolved))
}

/// Four-eyes or the opt-out for a plan anchored at `anchor` (see the module rule).
pub(crate) async fn rule_at(db: &impl ConnectionTrait, anchor: Anchor) -> AppResult<SelfApprovalRule> {
    let site = match anchor {
        Anchor::Node(node) => crate::planning::weekly_schedule::planning_site_of_node(db, node).await?,
        Anchor::Unknown | Anchor::Plant => None,
    };
    match site {
        Some(site) => plan_rule_of_site(db, site).await,
        None => every_site_rule(db).await,
    }
}

fn get<T: sea_orm::TryGetable>(row: &sea_orm::QueryResult, column: &str) -> AppResult<T> {
    row.try_get("", column)
        .map_err(|e| AppError::Internal(anyhow::anyhow!("pm four-eyes: {column}: {e}")))
}

/// The approval of plan `plan_id` by `actor_id` (proposed → approved): `Ok(true)` when it is a
/// self-approval (allowed only where the plan's site opted out), `Ok(false)` for a four-eyes
/// approval, refused otherwise with why. Nothing is written.
pub(crate) async fn check_plan_approval(db: &impl ConnectionTrait, plan_id: i64, actor_id: i64) -> AppResult<bool> {
    let row = db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT code, created_by_id, proposed_by_id, changed_by_id FROM pm_plans WHERE id = ?",
            [plan_id.into()],
        ))
        .await?
        .ok_or_else(|| AppError::NotFound {
            entity: "pm_plan".into(),
            id: plan_id.to_string(),
        })?;
    let code: String = get(&row, "code")?;
    let creator: Option<i64> = get(&row, "created_by_id")?;
    let proposer: Option<i64> = get(&row, "proposed_by_id")?;
    let changer: Option<i64> = get(&row, "changed_by_id")?;
    if approver_is_second_person(proposer.as_ref(), &[creator.as_ref(), changer.as_ref()], &actor_id) {
        return Ok(false);
    }
    let anchor = crate::pm::access::plan_anchor(db, plan_id).await?;
    if rule_at(db, anchor).await? == SelfApprovalRule::Allowed {
        return Ok(true);
    }
    Err(if [proposer, creator, changer].contains(&Some(actor_id)) {
        refused(
            codes::APPROVER_IS_AUTHOR,
            format!(
                "PM plan {code} was created, proposed or last changed by you: another person approves it (four-eyes)."
            ),
            &[("plan", code.clone())],
        )
    } else {
        refused(
            codes::APPROVAL_AUTHOR_UNKNOWN,
            format!(
                "PM plan {code}: who proposed it is not recorded (proposed before the update): send it back to \
                 draft and propose it again."
            ),
            &[("plan", code.clone())],
        )
    })
}

/// The publish of version `version_id` by `actor_id`: `Ok(true)` when it is a self-publish
/// (allowed only where the plan's site opted out), `Ok(false)` for a four-eyes publish, refused
/// otherwise with why. Nothing is written.
pub(crate) async fn check_version_publish(
    db: &impl ConnectionTrait,
    version_id: i64,
    actor_id: i64,
) -> AppResult<bool> {
    let row = db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT v.pm_plan_id, v.created_by_id, v.changed_by_id, p.code, \
                    (SELECT n.display_no FROM pm_plan_version_numbers n WHERE n.id = v.id) AS version_no \
               FROM pm_plan_versions v JOIN pm_plans p ON p.id = v.pm_plan_id WHERE v.id = ?",
            [version_id.into()],
        ))
        .await?
        .ok_or_else(|| AppError::NotFound {
            entity: "pm_plan_version".into(),
            id: version_id.to_string(),
        })?;
    let plan_id: i64 = get(&row, "pm_plan_id")?;
    let creator: Option<i64> = get(&row, "created_by_id")?;
    let changer: Option<i64> = get(&row, "changed_by_id")?;
    if publisher_is_second_person(&[creator.as_ref(), changer.as_ref()], &actor_id) {
        return Ok(false);
    }
    let anchor = crate::pm::access::plan_anchor(db, plan_id).await?;
    if rule_at(db, anchor).await? == SelfApprovalRule::Allowed {
        return Ok(true);
    }
    let code: String = get(&row, "code")?;
    let number: Option<i64> = get(&row, "version_no")?;
    let version = number.map_or_else(|| "?".to_string(), |n| n.to_string());
    let params = [("plan", code.clone()), ("version", version.clone())];
    Err(if creator == Some(actor_id) || changer == Some(actor_id) {
        refused(
            codes::PUBLISHER_IS_AUTHOR,
            format!("Version {version} of PM plan {code} was written by you: another person publishes it (four-eyes)."),
            &params,
        )
    } else {
        refused(
            codes::PUBLISH_AUTHOR_UNKNOWN,
            format!(
                "Version {version} of PM plan {code}: who wrote it is not recorded (written before the update): \
                 edit it once, then another person publishes it."
            ),
            &params,
        )
    })
}

/// A second account for tests that approve or publish what the seeded administrator (id 1) wrote:
/// created once per database, its id returned.
#[cfg(test)]
pub(crate) async fn second_person(db: &impl ConnectionTrait) -> i64 {
    db.execute(Statement::from_string(
        DbBackend::Sqlite,
        "INSERT INTO user_accounts (entity_sync_id, username, display_name, identity_mode, is_active, is_admin, \
         force_password_change, created_at, updated_at) \
         SELECT 'user-sync-pm-second-person', 'pm_second_person', 'PM Second Person', 'local', 1, 0, 0, \
                strftime('%Y-%m-%dT%H:%M:%SZ','now'), strftime('%Y-%m-%dT%H:%M:%SZ','now') \
          WHERE NOT EXISTS (SELECT 1 FROM user_accounts WHERE username = 'pm_second_person')"
            .to_string(),
    ))
    .await
    .expect("second person");
    db.query_one(Statement::from_string(
        DbBackend::Sqlite,
        "SELECT id FROM user_accounts WHERE username = 'pm_second_person'".to_string(),
    ))
    .await
    .expect("read second person")
    .expect("second person row")
    .try_get("", "id")
    .expect("id")
}

#[cfg(test)]
mod tests {
    use super::{approver_is_second_person, publisher_is_second_person};

    #[test]
    fn who_counts_as_a_second_person() {
        // Approval: the proposer is recorded and differs, the approver neither created nor last
        // changed the plan.
        assert!(approver_is_second_person(Some(&2), &[Some(&1), Some(&2)], &3));
        assert!(approver_is_second_person(Some(&2), &[None, None], &3));
        assert!(!approver_is_second_person(Some(&2), &[Some(&3), Some(&2)], &3));
        assert!(!approver_is_second_person(Some(&2), &[Some(&1), Some(&3)], &3));
        assert!(!approver_is_second_person(Some(&3), &[Some(&1), Some(&1)], &3));
        assert!(!approver_is_second_person(None, &[Some(&1), Some(&1)], &3));
        // Publish: at least one author recorded, the publisher neither.
        assert!(publisher_is_second_person(&[Some(&1), None], &3));
        assert!(publisher_is_second_person(&[None, Some(&2)], &3));
        assert!(!publisher_is_second_person::<i32>(&[None, None], &3));
        assert!(!publisher_is_second_person(&[Some(&1), Some(&3)], &3));
        assert!(!publisher_is_second_person(&[Some(&3), None], &3));
    }
}
