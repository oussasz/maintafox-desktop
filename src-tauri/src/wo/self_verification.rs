//! Verification of a work order by the person who did it (owner decision 2026-12-24, for a plant
//! with one maintenance manager).
//!
//! The rule stays: the verifier neither did the work nor was its responsible, in any cycle of the
//! work order (`wo::closeout::verifier_conflict`). A site may lift it with [`SELF_VERIFICATION_SETTING`] (off by default). The verification itself is still
//! required, and it stays visible as made by the person who did the work.
//!
//! Never lifted, whatever the site chose, for a work order that required a permit (also one lifted
//! since, by the clearing of a rule or by hand, or a permit linked to it) or that comes from a request
//! flagged "sécurité". A work order placed at another site than its equipment follows both sites: each
//! must allow it.
//!
//! A recorded verification is judged by the value in force when it was made
//! (`settings::site::site_setting_was_on`): switching the rule off later does not undo it, and
//! switching it on later does not make an earlier one valid. On an ordinary order it also keeps the
//! narrower rule it was made under (`verifier_conflict_before_095`); on a permit or safety order the
//! full rule judges it.

use sea_orm::{ConnectionTrait, DbBackend, Statement};

use crate::errors::{AppError, AppResult};
use crate::settings::site::{instant, site_setting, site_setting_was_on};
use crate::wo::closeout::{verifier_conflict, verifier_conflict_before_095};

/// Site rule: the person who did the work may verify it.
pub const SELF_VERIFICATION_SETTING: &str = "wo.allow_self_verification";

/// When the verification is made.
#[derive(Debug, Clone, Copy)]
pub(crate) enum VerifiedAt<'a> {
    /// Being recorded here now: the site's present value.
    Now,
    /// Recorded earlier, here or on another device (`verified_at`).
    Recorded(&'a str),
}

/// Whether someone may be the verifier of a work order.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum VerifierVerdict {
    /// Not the person who did the work.
    Independent,
    /// The person who did the work, as `site` allowed at that time.
    /// `equipment_site`: the site of its equipment, when it is another one (it allowed it too).
    SelfAllowed { site: i64, equipment_site: Option<i64> },
    /// Refused with this code of `wo::closeout`; `rule` says whether a site rule could allow it.
    Refused { code: &'static str, rule: SiteRule },
}

/// The site rule that applies to a work order.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum SiteRule {
    /// The rule of this site decides.
    Of(i64),
    /// The work order is attached to no site: strict.
    NoSite,
    /// A permit or a safety origin: no rule ever lifts it.
    NeverLifted,
}

/// Judges `verifier_user_id` on the work order `wo_id`.
pub(crate) async fn judge_verifier(
    conn: &impl ConnectionTrait,
    wo_id: i64,
    verifier_user_id: i64,
    at: VerifiedAt<'_>,
) -> AppResult<VerifierVerdict> {
    // The full rule first: it covers everyone the narrower one does, and most verifiers stop here,
    // without reading what makes the order a safety one (its audit trail included).
    let Some(mut code) = verifier_conflict(conn, wo_id, verifier_user_id).await? else {
        return Ok(VerifierVerdict::Independent);
    };
    let rules = rules_of(conn, wo_id).await?;
    if let (VerifiedAt::Recorded(_), Ok(_) | Err(SiteRule::NoSite)) = (at, &rules) {
        let Some(before) = verifier_conflict_before_095(conn, wo_id, verifier_user_id).await? else {
            return Ok(VerifierVerdict::Independent);
        };
        code = before;
    }
    let sites = match rules {
        Ok(sites) => sites,
        Err(rule) => return Ok(VerifierVerdict::Refused { code, rule }),
    };
    for site in [Some(sites.order), sites.equipment].into_iter().flatten() {
        let allowed = match at {
            VerifiedAt::Now => site_setting(conn, site, SELF_VERIFICATION_SETTING).await? == Some(true),
            VerifiedAt::Recorded(raw) => match instant(raw) {
                Some(when) => site_setting_was_on(conn, site, SELF_VERIFICATION_SETTING, when).await?,
                None => false,
            },
        };
        if !allowed {
            return Ok(VerifierVerdict::Refused {
                code,
                rule: SiteRule::Of(site),
            });
        }
    }
    Ok(VerifierVerdict::SelfAllowed {
        site: sites.order,
        equipment_site: sites.equipment,
    })
}

/// The sites whose rule decides on a work order.
struct RuleSites {
    order: i64,
    /// The site of its equipment, when it is another one.
    equipment: Option<i64>,
}

/// `Err`: no site rule can allow it. A change of the permit requirement received but not applied yet
/// counts at once: it is applied after its work order, so waiting for it here could never end.
async fn rules_of(conn: &impl ConnectionTrait, wo_id: i64) -> AppResult<Result<RuleSites, SiteRule>> {
    let row = conn
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT wo.entity_id, eq.installed_at_node_id AS equipment_node, \
                    (COALESCE(wo.requires_permit, 0) <> 0 OR COALESCE(wo.permit_from_safety_di, 0) <> 0 \
                     OR wo.permit_rule_code IS NOT NULL OR wo.permit_rule_cleared_at IS NOT NULL \
                     OR EXISTS (SELECT 1 FROM work_permits p WHERE p.linked_work_order_id = wo.id) \
                     OR EXISTS (SELECT 1 FROM wo_change_events c WHERE c.wo_id = wo.id AND c.action = ?1) \
                     OR EXISTS (SELECT 1 FROM wo_action_events e \
                                 WHERE e.wo_id = wo.id AND e.action_code = 'permit_requirement_changed') \
                     OR EXISTS (SELECT 1 FROM sync_inbox i \
                                 WHERE i.entity_type = 'wo_action_events' AND i.apply_status IN ('pending', 'deferred') \
                                   AND json_extract(i.payload_json, '$.wo_sync_id') = wo.entity_sync_id \
                                   AND json_extract(i.payload_json, '$.action_code') = 'permit_requirement_changed') \
                     OR EXISTS (SELECT 1 FROM intervention_requests r \
                                 WHERE r.id = wo.source_di_id AND COALESCE(r.safety_flag, 0) <> 0)) AS safety \
               FROM work_orders wo LEFT JOIN equipment eq ON eq.id = wo.equipment_id WHERE wo.id = ?2",
            [crate::permit::paper::PAPER_PERMIT_CONFIRMED.into(), wo_id.into()],
        ))
        .await?
        .ok_or_else(|| AppError::NotFound {
            entity: "WorkOrder".into(),
            id: wo_id.to_string(),
        })?;
    let read = |e: sea_orm::DbErr| AppError::Internal(anyhow::anyhow!("self verification: {e}"));
    let safety: i64 = row.try_get("", "safety").map_err(read)?;
    let node: Option<i64> = row.try_get("", "entity_id").map_err(read)?;
    let equipment_node: Option<i64> = row.try_get("", "equipment_node").map_err(read)?;
    if safety != 0 {
        return Ok(Err(SiteRule::NeverLifted));
    }
    let Some(order) = site_of(conn, node).await? else {
        return Ok(Err(SiteRule::NoSite));
    };
    let equipment = site_of(conn, equipment_node).await?.filter(|site| *site != order);
    Ok(Ok(RuleSites { order, equipment }))
}

async fn site_of(conn: &impl ConnectionTrait, node: Option<i64>) -> AppResult<Option<i64>> {
    match node {
        Some(node) => crate::planning::weekly_schedule::planning_site_of_node(conn, node).await,
        None => Ok(None),
    }
}
