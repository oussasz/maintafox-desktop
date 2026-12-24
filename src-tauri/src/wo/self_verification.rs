//! Verification of a work order by the person who did it (owner decision 2026-12-24, for a plant
//! with one maintenance manager).
//!
//! The rule stays: the verifier is not the responsible of the work order, nor, without a
//! responsible, someone who recorded labour on it (`wo::closeout::verifier_conflict`). A site may
//! lift it with [`SELF_VERIFICATION_SETTING`] (off by default). The verification itself is still
//! required, and it stays visible as made by the person who did the work.
//!
//! Never lifted, whatever the site chose, for a work order that required a permit (also one lifted
//! since, or a permit linked to it) or that comes from a request flagged "sécurité".
//!
//! A recorded verification is judged by the value in force when it was made
//! (`settings::site::site_setting_was_on`): switching the rule off later does not undo it, and
//! switching it on later does not make an earlier one valid.

use sea_orm::{ConnectionTrait, DbBackend, Statement};

use crate::errors::{AppError, AppResult};
use crate::settings::site::{instant, site_setting, site_setting_was_on};
use crate::wo::closeout::verifier_conflict;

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
    SelfAllowed { site: i64 },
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
    let Some(code) = verifier_conflict(conn, wo_id, verifier_user_id).await? else {
        return Ok(VerifierVerdict::Independent);
    };
    let rule = rule_of(conn, wo_id).await?;
    let SiteRule::Of(site) = rule else {
        return Ok(VerifierVerdict::Refused { code, rule });
    };
    let allowed = match at {
        VerifiedAt::Now => site_setting(conn, site, SELF_VERIFICATION_SETTING).await? == Some(true),
        VerifiedAt::Recorded(raw) => match instant(raw) {
            Some(when) => site_setting_was_on(conn, site, SELF_VERIFICATION_SETTING, when).await?,
            None => false,
        },
    };
    Ok(if allowed {
        VerifierVerdict::SelfAllowed { site }
    } else {
        VerifierVerdict::Refused { code, rule }
    })
}

async fn rule_of(conn: &impl ConnectionTrait, wo_id: i64) -> AppResult<SiteRule> {
    let row = conn
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT wo.entity_id, \
                    (COALESCE(wo.requires_permit, 0) <> 0 OR COALESCE(wo.permit_from_safety_di, 0) <> 0 \
                     OR wo.permit_rule_code IS NOT NULL OR wo.permit_rule_cleared_at IS NOT NULL \
                     OR EXISTS (SELECT 1 FROM work_permits p WHERE p.linked_work_order_id = wo.id) \
                     OR EXISTS (SELECT 1 FROM intervention_requests r \
                                 WHERE r.id = wo.source_di_id AND COALESCE(r.safety_flag, 0) <> 0)) AS safety \
               FROM work_orders wo WHERE wo.id = ?",
            [wo_id.into()],
        ))
        .await?
        .ok_or_else(|| AppError::NotFound {
            entity: "WorkOrder".into(),
            id: wo_id.to_string(),
        })?;
    let read = |e: sea_orm::DbErr| AppError::Internal(anyhow::anyhow!("self verification: {e}"));
    let safety: i64 = row.try_get("", "safety").map_err(read)?;
    let node: Option<i64> = row.try_get("", "entity_id").map_err(read)?;
    if safety != 0 {
        return Ok(SiteRule::NeverLifted);
    }
    let site = match node {
        Some(node) => crate::planning::weekly_schedule::planning_site_of_node(conn, node).await?,
        None => None,
    };
    Ok(site.map_or(SiteRule::NoSite, SiteRule::Of))
}
