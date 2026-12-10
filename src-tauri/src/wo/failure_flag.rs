//! "Vraie panne" (migration 303): whether the equipment of a corrective work order really failed
//! (EN 13306 §3.1, ISO 14224 §9.2).
//!
//! Only a real failure raises a failure record at the close
//! (`reliability::queries::ingest_failure_event_from_closed_wo`), so MTBF, MTTR, availability and
//! the Weibull studies count real failures only; only a real failure needs the failure coding at
//! completion and close. The flag is read through [`crate::wo::types::effective_is_failure`].
//!
//! It is decided while the work order is open, here (a person, or the AI assistant on a person's
//! behalf through the same command), or at the close (`wo::closeout::WoCloseInput::is_failure`).
//! Changing it after the close (requalification) is not offered: the failure record raised at the
//! close would have to follow it (KNOWN_LIMITS). For the same reason a work order reopened after a
//! close that raised its failure record cannot be declared "pas une vraie panne" ([`CODE_RECORDED`]).

use sea_orm::{ConnectionTrait, DatabaseConnection, DbBackend, Statement, TransactionTrait};
use serde::Deserialize;

use crate::errors::{AppError, AppResult};
use crate::wo::domain::WorkOrder;
use crate::wo::queries::get_work_order;
use crate::wo::workflow::transition::{check_concurrency, load_wo_status};

/// Refusal: the work order is not corrective, so it cannot be a failure.
pub const CODE_NOT_CORRECTIVE: &str = "GATE_WO_FAILURE_NOT_CORRECTIVE";
/// Refusal for declaring a non-corrective work order a real failure (flag command and close).
pub(crate) fn not_corrective_refusal() -> AppError {
    AppError::ValidationFailed(vec![format!(
        "{CODE_NOT_CORRECTIVE}: Seul un OT correctif peut être déclaré « vraie panne »."
    )])
}

/// Refusal: the work order is closed or cancelled.
pub const CODE_CLOSED: &str = "GATE_WO_FAILURE_FLAG_CLOSED";
/// Refusal: a failure record was raised from this work order at an earlier close (reopened since);
/// declaring it "pas une vraie panne" would leave that record counted.
pub const CODE_RECORDED: &str = "GATE_WO_FAILURE_ALREADY_RECORDED";

/// [`CODE_RECORDED`] when the work order `wo_id` would become "pas une vraie panne" while a failure
/// record raised from it exists.
pub(crate) async fn refuse_unrecording(conn: &impl ConnectionTrait, wo_id: i64, is_failure: bool) -> AppResult<()> {
    if !is_failure && crate::reliability::queries::wo_has_failure_record(conn, wo_id).await? {
        return Err(AppError::ValidationFailed(vec![format!(
            "{CODE_RECORDED}: Une panne est déjà enregistrée pour cet OT (clôture précédente) : il ne peut plus être déclaré « pas une vraie panne »."
        )]));
    }
    Ok(())
}

/// Setting "vraie panne" on an open corrective work order.
#[derive(Debug, Clone, Deserialize)]
pub struct WoFailureFlagInput {
    pub wo_id: i64,
    pub is_failure: bool,
    pub expected_row_version: i64,
}

/// Records whether the equipment of the open corrective work order `wo_id` really failed. Refused
/// on a closed or cancelled work order and on one that is not corrective; version-checked; one
/// row-version bump (captured for sync like any work-order edit). The command audits it.
pub async fn set_failure_flag(db: &DatabaseConnection, input: WoFailureFlagInput) -> AppResult<WorkOrder> {
    let txn = db.begin().await?;
    let (_, status, _) = load_wo_status(&txn, input.wo_id).await?;
    if status.is_terminal() {
        return Err(AppError::ValidationFailed(vec![format!(
            "{CODE_CLOSED}:status={}: « Vraie panne » ne se modifie plus une fois l'OT clôturé ou annulé.",
            crate::wo::workflow::state_machine::status_i18n_key(status.as_str())
        )]));
    }
    let nature = crate::wo::types::work_order_nature(&txn, input.wo_id).await?;
    if !nature.is_some_and(|n| n.is_corrective()) {
        return Err(not_corrective_refusal());
    }
    refuse_unrecording(&txn, input.wo_id, input.is_failure).await?;
    let now = crate::wo::time::now_utc_z();
    let result = txn
        .execute(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "UPDATE work_orders SET is_failure = ?, row_version = row_version + 1, updated_at = ? \
              WHERE id = ? AND row_version = ?",
            [
                i64::from(input.is_failure).into(),
                now.into(),
                input.wo_id.into(),
                input.expected_row_version.into(),
            ],
        ))
        .await?;
    check_concurrency(result.rows_affected())?;
    let wo = get_work_order(&txn, input.wo_id)
        .await?
        .ok_or_else(|| AppError::NotFound {
            entity: "WorkOrder".into(),
            id: input.wo_id.to_string(),
        })?;
    txn.commit().await?;
    Ok(wo)
}
