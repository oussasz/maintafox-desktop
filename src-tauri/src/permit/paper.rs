//! The paper permit of a work order where the permits module is not in the licence (owner decision
//! 2026-12-24).
//!
//! The danger does not disappear because the module was not bought: the requirement is still computed,
//! stored and shown. Nobody can issue the permit here, so the work goes on once the person starting,
//! resuming or reopening it confirms that the permit is handled on paper: who and when, in the work
//! order's history, written with the start itself or not at all.
//!
//! With the permits module in the licence, whatever the licence's state (grace and expiry included),
//! nothing here applies: the gate of `permit::wo_gate` is the only way through. A permit still open or
//! a lock still fitted from a time when the module was there keeps that gate too.

use std::collections::HashMap;

use chrono::{DateTime, Utc};
use sea_orm::{ConnectionTrait, DbBackend, Statement};

use crate::entitlements::module_gate::{self, ModuleGate};
use crate::errors::{org_validation_failed, AppError, AppResult};
use crate::wo::domain::PaperPermitView;

use super::wo_gate::{
    assert_in_progress_permit_gate_with, permit_holds, permit_requirement, permit_type_name, PermitRequirement,
};

/// Stable code: the work order needs a permit, handled on paper here, and nobody confirmed it.
pub const CODE_PAPER_PERMIT_TO_CONFIRM: &str = "PAPER_PERMIT_TO_CONFIRM";
/// The confirmation in the work order's history (`wo_change_events.action`).
pub const PAPER_PERMIT_CONFIRMED: &str = "paper_permit_confirmed";

/// What the work order asks for on paper; `None` when it asks for no permit, or when the gate of the
/// permits module judges it: the module is in the licence, or one of its permits is still open or
/// one of its locks still fitted.
pub(crate) async fn on_paper(db: &impl ConnectionTrait, wo_id: i64) -> AppResult<Option<PermitRequirement>> {
    if module_gate::applies(db, ModuleGate::Permit).await? {
        return Ok(None);
    }
    let requirement = permit_requirement(db, wo_id).await?;
    if !requirement.needs_permit() {
        return Ok(None);
    }
    let holds = permit_holds(db, wo_id).await?;
    Ok((holds.open_permits == 0 && holds.fitted_locks == 0).then_some(requirement))
}

/// The way through the permit gate at a start, resume or reopening.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum PermitPassed {
    /// The gate of the permits module (`permit::wo_gate`).
    ByModule,
    /// The paper permit, confirmed and recorded.
    OnPaper,
}

/// The permit gate of a start, resume or reopening by `actor_id` at `at`, in the caller's
/// transaction: the paper permit when the permits module is not in the licence ([`on_paper`]),
/// refused until `confirmed` and then recorded in the history; the module's gate otherwise, where
/// `confirmed` stands in for nothing.
pub(crate) async fn pass_permit_gate(
    txn: &impl ConnectionTrait,
    wo_id: i64,
    actor_id: i64,
    remaining_hours: Option<f64>,
    at: DateTime<Utc>,
    confirmed: bool,
) -> AppResult<PermitPassed> {
    let Some(requirement) = on_paper(txn, wo_id).await? else {
        assert_in_progress_permit_gate_with(txn, wo_id, remaining_hours, at).await?;
        return Ok(PermitPassed::ByModule);
    };
    if !confirmed {
        return Err(to_confirm(txn, &requirement.permit_types).await?);
    }
    crate::wo::audit::insert_wo_change_event(
        txn,
        &crate::wo::audit::WoAuditInput {
            wo_id: Some(wo_id),
            action: PAPER_PERMIT_CONFIRMED.into(),
            actor_id: Some(actor_id),
            summary: Some("Paper permit confirmed before the work".into()),
            details_json: Some(serde_json::json!({ "permit_types": requirement.permit_types }).to_string()),
            requires_step_up: false,
            apply_result: "applied".into(),
        },
    )
    .await?;
    Ok(PermitPassed::OnPaper)
}

/// The question asked before the work: the paper permit, and its types when a rule names some.
pub(crate) async fn to_confirm(db: &impl ConnectionTrait, permit_types: &[String]) -> AppResult<AppError> {
    let mut names = Vec::with_capacity(permit_types.len());
    for permit_type in permit_types {
        names.push(permit_type_name(db, permit_type).await?);
    }
    Ok(org_validation_failed(
        CODE_PAPER_PERMIT_TO_CONFIRM,
        "This work order requires a work permit, handled on paper: confirm that the paper permit is in place before the work.",
        HashMap::from([
            ("permit_types".to_string(), permit_types.join(", ")),
            ("permit_type_names".to_string(), names.join(", ")),
        ]),
    ))
}

/// The paper permit as the work order's screen and print show it: whether its permit is handled on
/// paper now, and who last confirmed it and when (kept when the module is bought later). `None` when
/// there is neither.
pub async fn paper_permit_view(db: &impl ConnectionTrait, wo_id: i64) -> AppResult<Option<PaperPermitView>> {
    let on_paper = on_paper(db, wo_id).await?.is_some();
    let last = db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT e.acted_at AS at, COALESCE(NULLIF(TRIM(u.display_name), ''), u.username) AS name \
               FROM wo_change_events e LEFT JOIN user_accounts u ON u.id = e.actor_id \
              WHERE e.wo_id = ? AND e.action = ? AND e.apply_result = 'applied' \
              ORDER BY julianday(e.acted_at) DESC, e.id DESC LIMIT 1",
            [wo_id.into(), PAPER_PERMIT_CONFIRMED.into()],
        ))
        .await?;
    let decode = |e: sea_orm::DbErr| AppError::Internal(anyhow::anyhow!("paper permit decode: {e}"));
    let (confirmed_at, confirmed_by_name) = match last {
        Some(r) => (
            r.try_get::<Option<String>>("", "at").map_err(decode)?,
            r.try_get::<Option<String>>("", "name").map_err(decode)?,
        ),
        None => (None, None),
    };
    Ok((on_paper || confirmed_at.is_some()).then_some(PaperPermitView {
        on_paper,
        confirmed_at,
        confirmed_by_name,
    }))
}
