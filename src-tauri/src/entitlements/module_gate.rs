//! Which rules of another module a work order obeys: those of the modules the licence includes.
//!
//! A gate belongs to a module. It is judged when that module is in the licence. When it is not, the
//! work order goes on without it: nobody could satisfy it (a permit cannot be issued without the
//! permits module). What a safety module already holds open (a live permit, a fitted lock) keeps its
//! gate until it is finished (`permit::wo_gate`).
//!
//! The question is always what the licence **is** (`licence_includes_capability`), never whether the
//! module may be used right now (`check_entitlement_capability`): a customer who has permits keeps the
//! permit gate the day their licence is in grace or expired. Any doubt (no envelope, a map that
//! does not read, a module it does not name) counts as included: the gate is judged.
//!
//! Every refusal in `wo/` and `di/` that reads another module's tables goes through here
//! (`entitlements::tests` lists the direct SQL reads; a refusal made by a function of the other
//! module is not seen by it). The qualification gate is not listed: what becomes of old
//! requirements once training leaves a licence is not decided (docs/KNOWN_LIMITS.md).

use sea_orm::ConnectionTrait;

use crate::errors::AppResult;

/// The rules a work order meets that belong to a module sold separately.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ModuleGate {
    /// A live work permit before the work starts, resumes or is reopened.
    Permit,
    /// The dates and crew of a work order that holds a planning slot, and the frozen weeks.
    PlanningSlot,
    /// The preventive work orders generated in the background.
    PreventiveGeneration,
    /// The part a critical FMECA line asks for, before the work order closes.
    FmecaParts,
    /// A hors-stock purchase still open, before the work order closes or its line is withdrawn.
    NonStockPurchase,
}

impl ModuleGate {
    /// The key of its module in the licence.
    pub const fn module(self) -> &'static str {
        match self {
            Self::Permit => "permits",
            Self::PlanningSlot => "planning",
            Self::PreventiveGeneration => "pm",
            Self::FmecaParts => "rams",
            Self::NonStockPurchase => "inventory",
        }
    }
}

/// Whether `gate` is judged here: its module is in the licence, whatever the licence's state.
pub async fn applies(conn: &impl ConnectionTrait, gate: ModuleGate) -> AppResult<bool> {
    super::queries::licence_includes_capability(conn, gate.module()).await
}
