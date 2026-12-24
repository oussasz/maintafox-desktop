//! Work permit IPC (PRD §6.23).
//!
//! Site scope (step 6, `docs/SITE_SCOPED_ROLES.md`): every permit is checked at its org node
//! `work_permits.entity_id` (`permit::access`), with the same permission as before; what belongs to
//! a permit (isolations, suspensions, hand-over logs, LOTO cards) at its permit's node. The list,
//! the open-permits report and the compliance figure are limited in SQL to where the user holds
//! `ptw.view`; the lists say how many permits they leave out and why. A plant-wide role sees and
//! acts everywhere, as before. The actor (signer, verifier, applier) is always the signed-in user.
//! Plant-wide reference data stays plant-wide: permit types, isolation options, hand-over roles.

use tauri::State;

use crate::auth::rbac::PermissionScope;
use crate::auth::session_manager::AuthenticatedUser;
use crate::errors::{AppError, AppResult};
use crate::permit::access::{self, PermitChild};
use crate::permit::domain::{
    LotoCardPrintInput, LotoCardPrintJob, LotoCardView, PermitComplianceKpi30d, PermitHandoverLog,
    PermitHandoverLogInput, PermitIsolation, PermitIsolationActionInput, PermitIsolationCancelInput,
    PermitIsolationUpsertInput, PermitSuspendInput, PermitSuspension, PermitType, PermitTypeUpsertInput, WorkPermit,
    WorkPermitCreateInput, WorkPermitListFilter, WorkPermitListPage, WorkPermitStatusInput, WorkPermitUpdateInput,
};
use crate::permit::queries;
use crate::permit::requirement_preview::{self, PermitPreviewInput, PermitPreviewItem};
use crate::permit::safety_content;
use crate::permit::workers;
use crate::rbac::permissions::{PTW_CLOSE, PTW_ISSUE, PTW_VIEW};
use crate::state::AppState;
use crate::{require_permission, require_session};

// ═══════════════════════════════════════════════════════════════════════════════
// Site-scope checks shared by the commands (`permit::access`)
// ═══════════════════════════════════════════════════════════════════════════════

/// Where the user holds `permission` (held nowhere: refused as before); filters lists and figures.
async fn require_anywhere(
    state: &AppState,
    user_id: i32,
    permission: &str,
) -> AppResult<crate::auth::scope::AccessScope> {
    access::require_anywhere(&state.db, &state.permission_cache, user_id, permission).await
}

/// `permission` on the permit `permit_id` (held nowhere: refused as before; no such permit: not
/// found; else checked at its org node).
async fn require_on_permit(state: &AppState, user_id: i32, permission: &str, permit_id: i64) -> AppResult<()> {
    access::require_on_permit(&state.db, &state.permission_cache, user_id, permission, permit_id)
        .await
        .map(|_| ())
}

/// `permission` for the reads of what belongs to the permit `permit_id` (a permit that no longer
/// exists has no site: plant-wide users only, who read what is left of it as before).
async fn require_on_permit_records(state: &AppState, user_id: i32, permission: &str, permit_id: i64) -> AppResult<()> {
    access::require_on_permit_records(&state.db, &state.permission_cache, user_id, permission, permit_id).await
}

/// `permission` on the permit an isolation belongs to, addressed by the isolation's own id.
async fn require_on_isolation(state: &AppState, user_id: i32, permission: &str, isolation_id: i64) -> AppResult<()> {
    access::require_on_child(
        &state.db,
        &state.permission_cache,
        user_id,
        permission,
        PermitChild::Isolation,
        isolation_id,
    )
    .await
}

#[tauri::command]
pub async fn list_permit_types(state: State<'_, AppState>) -> AppResult<Vec<PermitType>> {
    let user = require_session!(state);
    require_permission!(
        state,
        &user,
        crate::rbac::permissions::PTW_VIEW,
        PermissionScope::Global
    );
    queries::list_permit_types(&state.db).await
}

/// The permits the plant's rules would require of an order being prepared, or of any order on an
/// equipment being described (`permit::requirement_preview`). Read only. The equipment view right
/// (the one the equipment picker and form need) is enough: the order's writer is told the name of the
/// rule and its permit type without `ptw.view` nor `ref.view`. A draft being edited is read with the
/// work order view right at its site, as its record is.
#[tauri::command]
pub async fn preview_permit_requirement(
    input: PermitPreviewInput,
    state: State<'_, AppState>,
) -> AppResult<Vec<PermitPreviewItem>> {
    let user = require_session!(state);
    require_permission!(state, &user, crate::rbac::permissions::EQ_VIEW, PermissionScope::Global);
    if let Some(wo_id) = input.wo_id {
        let scope = require_anywhere(&state, user.user_id, crate::rbac::permissions::OT_VIEW).await?;
        let wo = crate::wo::queries::get_work_order(&state.db, wo_id)
            .await?
            .ok_or_else(|| AppError::NotFound {
                entity: "WorkOrder".into(),
                id: wo_id.to_string(),
            })?;
        crate::auth::scope::check_anchor(
            &state.db,
            &scope,
            crate::rbac::permissions::OT_VIEW,
            crate::auth::scope::Anchor::of(wo.entity_id),
        )
        .await?;
    }
    requirement_preview::preview(&state.db, input).await
}

#[tauri::command]
pub async fn upsert_permit_type(input: PermitTypeUpsertInput, state: State<'_, AppState>) -> AppResult<PermitType> {
    let user = require_session!(state);
    upsert_permit_type_impl(&state, &user, input).await
}

/// `upsert_permit_type` once the session is known (tests call it with a session of their own).
pub(crate) async fn upsert_permit_type_impl(
    state: &AppState,
    user: &AuthenticatedUser,
    input: PermitTypeUpsertInput,
) -> AppResult<PermitType> {
    require_permission!(
        state,
        user,
        crate::rbac::permissions::PTW_ISSUE,
        PermissionScope::Global
    );
    // Also the Données de référence catalog `PERMIT.TYPES`: one write path, same rules.
    crate::reference::audience::assert_module_catalog_editable(
        crate::reference::audience::MODULE_CATALOG_PERMIT_TYPES,
    )?;
    // Switching the energy-isolation rule off weakens the start gate, and changing the
    // three-person lock-removal chain (either way, or a new type with it on) changes who may
    // confirm that locks came off: administrator + step-up (the query refuses it otherwise,
    // needs a reason and audits it; the LOTO type keeps its isolation rule).
    let current = match input.id {
        Some(id) => queries::get_permit_type(&state.db, id).await?,
        None => None,
    };
    let relaxes_isolation = current
        .as_ref()
        .is_some_and(|c| queries::relaxes_energy_isolation(c, &input));
    let changes_three_person =
        (input.id.is_none() || current.is_some()) && queries::changes_three_person_removal(current.as_ref(), &input);
    // Checked below only when needed: true means `adm.settings` and a valid step-up were checked.
    let admin_step_up = relaxes_isolation || changes_three_person;
    if admin_step_up {
        require_permission!(
            state,
            user,
            crate::rbac::permissions::ADM_SETTINGS,
            PermissionScope::Global
        );
        crate::require_step_up!(state);
    }
    queries::upsert_permit_type(
        &state.db,
        input,
        queries::PermitTypeWriter {
            actor_id: i64::from(user.user_id),
            may_relax_isolation: admin_step_up,
            may_change_three_person: admin_step_up,
        },
    )
    .await
}

#[tauri::command]
pub async fn list_work_permits(
    filter: WorkPermitListFilter,
    state: State<'_, AppState>,
) -> AppResult<WorkPermitListPage> {
    let user = require_session!(state);
    let scope = require_anywhere(&state, user.user_id, PTW_VIEW).await?;
    // Where the user holds ptw.view, in SQL before the limit; the page counts what it leaves out.
    queries::list_work_permits_in_scope(&state.db, filter, &scope).await
}

#[tauri::command]
pub async fn get_work_permit(id: i64, state: State<'_, AppState>) -> AppResult<WorkPermit> {
    let user = require_session!(state);
    require_on_permit(&state, user.user_id, PTW_VIEW, id).await?;
    queries::get_work_permit(&state.db, id)
        .await?
        .ok_or_else(|| AppError::NotFound {
            entity: "WorkPermit".into(),
            id: id.to_string(),
        })
}

#[tauri::command]
pub async fn create_work_permit(input: WorkPermitCreateInput, state: State<'_, AppState>) -> AppResult<WorkPermit> {
    let user = require_session!(state);
    // Rule §2.6: at the new permit's node, its equipment's node and its linked work order's node.
    access::require_create_at(&state.db, &state.permission_cache, user.user_id, &input).await?;
    // The session user is recorded as the permit's author (four-eyes: not its approver).
    queries::create_work_permit(&state.db, input, i64::from(user.user_id)).await
}

#[tauri::command]
pub async fn update_work_permit(input: WorkPermitUpdateInput, state: State<'_, AppState>) -> AppResult<WorkPermit> {
    let user = require_session!(state);
    // Rule §2.7: at the permit's node, and at the node it will have, its new equipment's and its new
    // work order's. A change of equipment or work order (draft or waiting for review only) moves the
    // permit to their site and is audited with the session user. The save stores only the node that
    // was checked (else a concurrent update).
    let checked = access::require_update(&state.db, &state.permission_cache, user.user_id, &input).await?;
    queries::update_work_permit_checked(&state.db, input, i64::from(user.user_id), &checked).await
}

#[tauri::command]
pub async fn set_work_permit_status(input: WorkPermitStatusInput, state: State<'_, AppState>) -> AppResult<WorkPermit> {
    let user = require_session!(state);
    let permission = match input.status.as_str() {
        "closed" | "handed_back" | "cancelled" => PTW_CLOSE,
        _ => PTW_ISSUE,
    };
    require_on_permit(&state, user.user_id, permission, input.id).await?;
    // The session user is recorded as the submitter / approver; the approver is neither the author
    // nor the submitter unless the permit's site opted out of four-eyes (checked in the query).
    queries::set_work_permit_status(&state.db, input, i64::from(user.user_id)).await
}

/// Whether the session user may approve this permit now (four-eyes), without approving it: the
/// screen greys the approve step with the refusal's reason. Same right as the approval itself.
#[tauri::command]
pub async fn check_work_permit_approval(permit_id: i64, state: State<'_, AppState>) -> AppResult<()> {
    let user = require_session!(state);
    require_on_permit(&state, user.user_id, PTW_ISSUE, permit_id).await?;
    queries::check_work_permit_approval(&state.db, permit_id, i64::from(user.user_id)).await
}

/// Choices of the isolation form (energy types, the plant's isolation methods). Read with the
/// permit view right: a technician recording a LOTO needs no reference-data permission.
#[tauri::command]
pub async fn list_permit_isolation_options(
    state: State<'_, AppState>,
) -> AppResult<crate::permit::energy_reference::IsolationOptions> {
    let user = require_session!(state);
    require_permission!(
        state,
        &user,
        crate::rbac::permissions::PTW_VIEW,
        PermissionScope::Global
    );
    crate::permit::energy_reference::list_isolation_options(&state.db).await
}

#[tauri::command]
pub async fn list_permit_isolations(permit_id: i64, state: State<'_, AppState>) -> AppResult<Vec<PermitIsolation>> {
    let user = require_session!(state);
    require_on_permit_records(&state, user.user_id, PTW_VIEW, permit_id).await?;
    queries::list_permit_isolations(&state.db, permit_id).await
}

#[tauri::command]
pub async fn upsert_permit_isolation(
    input: PermitIsolationUpsertInput,
    state: State<'_, AppState>,
) -> AppResult<PermitIsolation> {
    let user = require_session!(state);
    // A new isolation at its permit's node; an existing one at its own permit's node and at the
    // permit named (the save refuses moving it to another permit).
    access::require_isolation_upsert(
        &state.db,
        &state.permission_cache,
        user.user_id,
        input.id,
        input.permit_id,
    )
    .await?;
    queries::upsert_permit_isolation(&state.db, input).await
}

/// Records the session user as the person who applied the isolation (lock fitted).
#[tauri::command]
pub async fn apply_permit_isolation(
    input: PermitIsolationActionInput,
    state: State<'_, AppState>,
) -> AppResult<PermitIsolation> {
    let user = require_session!(state);
    require_on_isolation(&state, user.user_id, PTW_ISSUE, input.isolation_id).await?;
    queries::apply_permit_isolation(&state.db, input, i64::from(user.user_id)).await
}

/// Records the session user as verifier; rejected when they also applied it (two-person rule).
#[tauri::command]
pub async fn verify_permit_isolation(
    input: PermitIsolationActionInput,
    state: State<'_, AppState>,
) -> AppResult<PermitIsolation> {
    let user = require_session!(state);
    require_on_isolation(&state, user.user_id, PTW_ISSUE, input.isolation_id).await?;
    queries::verify_permit_isolation(&state.db, input, i64::from(user.user_id)).await
}

/// Cancels a planned isolation line (never applied) of a permit that is a draft or waiting for
/// review: kept as cancelled with the session user and time, audited; a permit waiting for review
/// goes back to draft. Requires `ptw.issue` at the permit's site. Returns the permit and the line.
#[tauri::command]
pub async fn cancel_permit_isolation(
    input: PermitIsolationCancelInput,
    state: State<'_, AppState>,
) -> AppResult<(WorkPermit, PermitIsolation)> {
    let user = require_session!(state);
    access::require_isolation_cancel(&state.db, &state.permission_cache, user.user_id, input.isolation_id).await?;
    queries::cancel_permit_isolation(&state.db, input, i64::from(user.user_id)).await
}

/// "J'ai retiré mon cadenas": the session user, who fitted the lock, records that they took it off
/// (the removal is then verified by someone else). Requires `ptw.issue` at the permit's site, as
/// fitting it did; the save refuses anyone but the lock's applier.
#[tauri::command]
pub async fn record_permit_isolation_removed(
    input: PermitIsolationActionInput,
    state: State<'_, AppState>,
) -> AppResult<PermitIsolation> {
    let user = require_session!(state);
    require_on_isolation(&state, user.user_id, PTW_ISSUE, input.isolation_id).await?;
    queries::record_permit_isolation_removed(&state.db, input, i64::from(user.user_id)).await
}

/// Forced removal of a lock whose applier is absent: the session user authorises it, holding
/// `ptw.close` at the permit's site, after a step-up re-authentication; the save checks the people,
/// the reason, the attestation and the contact attempts, audits it and tells the site's `ptw.close`
/// holders.
#[tauri::command]
pub async fn force_permit_isolation_removal(
    input: crate::permit::domain::PermitForcedRemovalInput,
    state: State<'_, AppState>,
) -> AppResult<PermitIsolation> {
    let user = require_session!(state);
    require_on_isolation(&state, user.user_id, PTW_CLOSE, input.isolation_id).await?;
    crate::require_step_up!(state);
    queries::force_permit_isolation_removal(&state.db, input, i64::from(user.user_id)).await
}

/// Who may be named to take off a lock in a forced removal: active accounts other than the person
/// asking and the lock's applier, by name, paged with the total. Requires `ptw.close` at the
/// permit's site.
#[tauri::command]
pub async fn list_permit_lock_removers(
    isolation_id: i64,
    search: Option<String>,
    limit: Option<u64>,
    offset: Option<u64>,
    state: State<'_, AppState>,
) -> AppResult<queries::HandoverReceiverPage> {
    let user = require_session!(state);
    require_on_isolation(&state, user.user_id, PTW_CLOSE, isolation_id).await?;
    queries::list_lock_removers(&state.db, i64::from(user.user_id), isolation_id, search, limit, offset).await
}

/// The worker of a forced removal was told of it, recorded by the session user (holding
/// `ptw.close` at the permit's site): a worker without an account, or told in person.
#[tauri::command]
pub async fn record_permit_worker_informed(
    input: crate::permit::domain::PermitWorkerInformedInput,
    state: State<'_, AppState>,
) -> AppResult<PermitIsolation> {
    let user = require_session!(state);
    require_on_isolation(&state, user.user_id, PTW_CLOSE, input.isolation_id).await?;
    queries::record_worker_informed(&state.db, input, i64::from(user.user_id)).await
}

/// The signed-in worker's locks taken off by a forced removal they have not acknowledged yet (the
/// blocking screen at sign-in). The session only: the list is the worker's own.
#[tauri::command]
pub async fn list_my_forced_lock_removals(
    state: State<'_, AppState>,
) -> AppResult<Vec<crate::permit::domain::ForcedRemovalItem>> {
    let user = require_session!(state);
    queries::forced_removals_to_acknowledge(&state.db, i64::from(user.user_id)).await
}

/// The signed-in worker acknowledges the forced removal of their own lock (recorded as told,
/// "in-app acknowledgement", audited). The session only: the save refuses anyone but the lock's
/// applier.
#[tauri::command]
pub async fn acknowledge_forced_lock_removal(
    isolation_id: i64,
    state: State<'_, AppState>,
) -> AppResult<PermitIsolation> {
    let user = require_session!(state);
    queries::acknowledge_forced_removal(&state.db, isolation_id, i64::from(user.user_id)).await
}

/// The review list: forced removals whose worker was not told yet, at the sites where the user
/// holds `ptw.close` (and those the user authorised), closed permits included.
#[tauri::command]
pub async fn list_open_forced_lock_removals(
    state: State<'_, AppState>,
) -> AppResult<Vec<crate::permit::domain::ForcedRemovalItem>> {
    let user = require_session!(state);
    let scope = require_anywhere(&state, user.user_id, PTW_CLOSE).await?;
    queries::open_forced_removals_in_scope(&state.db, &scope, i64::from(user.user_id)).await
}

/// Records verified lock removal by the session user (part of closing a permit); the lock must have
/// been taken off first, by someone other than the verifier.
#[tauri::command]
pub async fn verify_permit_isolation_removal(
    input: PermitIsolationActionInput,
    state: State<'_, AppState>,
) -> AppResult<PermitIsolation> {
    let user = require_session!(state);
    require_on_isolation(&state, user.user_id, PTW_CLOSE, input.isolation_id).await?;
    queries::verify_permit_isolation_removal(&state.db, input, i64::from(user.user_id)).await
}

#[tauri::command]
pub async fn suspend_work_permit(
    input: PermitSuspendInput,
    state: State<'_, AppState>,
) -> AppResult<(WorkPermit, PermitSuspension)> {
    let user = require_session!(state);
    require_on_permit(&state, user.user_id, PTW_ISSUE, input.permit_id).await?;
    queries::suspend_work_permit(&state.db, input, i64::from(user.user_id)).await
}

#[tauri::command]
pub async fn append_permit_handover_log(
    input: PermitHandoverLogInput,
    state: State<'_, AppState>,
) -> AppResult<PermitHandoverLog> {
    let user = require_session!(state);
    require_on_permit(&state, user.user_id, PTW_CLOSE, input.permit_id).await?;
    // The signer is the session user, never a value from the screen; the receiver must hold
    // ptw.close at the permit's site (checked by the save).
    queries::append_permit_handover_log(&state.db, input, i64::from(user.user_id)).await
}

/// Who may receive the hand-over of the permit `permit_id`: active accounts holding `ptw.close` at
/// the permit's site (plant-wide holders included), by name, never the person asking, paged with
/// the total. Requires `ptw.close` at the permit's site.
#[tauri::command]
pub async fn list_permit_handover_receivers(
    permit_id: i64,
    search: Option<String>,
    limit: Option<u64>,
    offset: Option<u64>,
    state: State<'_, AppState>,
) -> AppResult<queries::HandoverReceiverPage> {
    let user = require_session!(state);
    require_on_permit(&state, user.user_id, PTW_CLOSE, permit_id).await?;
    queries::list_handover_receivers(&state.db, i64::from(user.user_id), permit_id, search, limit, offset).await
}

/// The plant's hand-over roles (Données de référence › `PERMIT.HANDOVER_ROLES`). Requires `ptw.view`
/// or `ptw.close` at any site (a site-only supervisor records hand-overs at their site).
#[tauri::command]
pub async fn list_permit_handover_roles(
    state: State<'_, AppState>,
) -> AppResult<Vec<crate::permit::handover_roles::HandoverRoleOption>> {
    let user = require_session!(state);
    access::require_any_anywhere(&state.db, &state.permission_cache, user.user_id, &[PTW_VIEW, PTW_CLOSE]).await?;
    crate::permit::handover_roles::list_handover_roles(&state.db).await
}

/// The plant's contact methods (Données de référence › `PERMIT.CONTACT_METHODS`): how an absent
/// worker was reached before a forced lock removal, and how they were told of it. Requires `ptw.view`
/// or `ptw.close` at any site (a site-only supervisor records forced removals at their site).
#[tauri::command]
pub async fn list_permit_contact_methods(
    state: State<'_, AppState>,
) -> AppResult<Vec<crate::permit::contact_methods::ContactMethodOption>> {
    let user = require_session!(state);
    access::require_any_anywhere(&state.db, &state.permission_cache, user.user_id, &[PTW_VIEW, PTW_CLOSE]).await?;
    crate::permit::contact_methods::list_contact_methods(&state.db).await
}

#[tauri::command]
pub async fn list_permit_suspensions(permit_id: i64, state: State<'_, AppState>) -> AppResult<Vec<PermitSuspension>> {
    let user = require_session!(state);
    require_on_permit_records(&state, user.user_id, PTW_VIEW, permit_id).await?;
    queries::list_permit_suspensions(&state.db, permit_id).await
}

#[tauri::command]
pub async fn list_permit_handover_logs(
    permit_id: i64,
    state: State<'_, AppState>,
) -> AppResult<Vec<PermitHandoverLog>> {
    let user = require_session!(state);
    require_on_permit_records(&state, user.user_id, PTW_VIEW, permit_id).await?;
    queries::list_permit_handover_logs(&state.db, permit_id).await
}

#[tauri::command]
pub async fn get_loto_card_view(
    permit_id: i64,
    isolation_id: i64,
    state: State<'_, AppState>,
) -> AppResult<LotoCardView> {
    let user = require_session!(state);
    // At the node of the isolation's own permit (the view also requires it to be this permit's).
    require_on_isolation(&state, user.user_id, PTW_VIEW, isolation_id).await?;
    queries::get_loto_card_view(&state.db, permit_id, isolation_id).await
}

#[tauri::command]
pub async fn record_loto_card_print(
    input: LotoCardPrintInput,
    state: State<'_, AppState>,
) -> AppResult<LotoCardPrintJob> {
    let user = require_session!(state);
    require_on_isolation(&state, user.user_id, PTW_ISSUE, input.isolation_id).await?;
    queries::record_loto_card_print(&state.db, input, i64::from(user.user_id)).await
}

#[tauri::command]
pub async fn list_open_permits_report(state: State<'_, AppState>) -> AppResult<WorkPermitListPage> {
    let user = require_session!(state);
    // Rule §2.8: the open permits of the user's sites only, with the count of those left out.
    let scope = require_anywhere(&state, user.user_id, PTW_VIEW).await?;
    queries::list_open_permits_report_in_scope(&state.db, &scope).await
}

/// Open permits past their expiry, isolations possibly still in place (L4-08): the user's sites
/// only, like the open permits.
#[tauri::command]
pub async fn list_overdue_permits_report(state: State<'_, AppState>) -> AppResult<WorkPermitListPage> {
    let user = require_session!(state);
    let scope = require_anywhere(&state, user.user_id, PTW_VIEW).await?;
    queries::list_overdue_permits_report_in_scope(&state.db, &scope).await
}

#[tauri::command]
pub async fn permit_compliance_kpi_30d(state: State<'_, AppState>) -> AppResult<PermitComplianceKpi30d> {
    let user = require_session!(state);
    // Rule §2.8: the figure of the user's sites only (never plant-wide for a site-only user).
    let scope = require_anywhere(&state, user.user_id, PTW_VIEW).await?;
    queries::permit_compliance_kpi_30d_in_scope(&state.db, &scope).await
}

// ═══════════════════════════════════════════════════════════════════════════════
// Content, HSE approval and gas tests (L4-03 / L4-04), proposed isolation points (L4-12)
// ═══════════════════════════════════════════════════════════════════════════════

/// What the permit says (work, risks, preventive measures, PPE), its HSE approval, its gas tests
/// with the limits of the settings, and what still blocks its issue. Read with the permit view
/// right at its site.
#[tauri::command]
pub async fn get_permit_safety_content(
    permit_id: i64,
    state: State<'_, AppState>,
) -> AppResult<safety_content::PermitSafetyContent> {
    let user = require_session!(state);
    require_on_permit_records(&state, user.user_id, PTW_VIEW, permit_id).await?;
    safety_content::get_permit_safety_content(&state.db, permit_id).await
}

/// Writes the permit's content (draft or waiting for review), with the right that writes and
/// issues permits at its site.
#[tauri::command]
pub async fn save_permit_safety_content(
    input: safety_content::PermitSafetyContentInput,
    state: State<'_, AppState>,
) -> AppResult<safety_content::PermitSafetyContent> {
    let user = require_session!(state);
    require_on_permit(&state, user.user_id, PTW_ISSUE, input.permit_id).await?;
    safety_content::save_permit_safety_content(&state.db, input, i64::from(user.user_id)).await
}

/// Records the session user as the permit's HSE approver (the HSE approval right at its site,
/// CMMS Advisor 2026-11-11; the approver is neither the author nor the submitter).
#[tauri::command]
pub async fn record_permit_hse_approval(
    input: safety_content::PermitHseApprovalInput,
    state: State<'_, AppState>,
) -> AppResult<safety_content::PermitSafetyContent> {
    let user = require_session!(state);
    require_on_permit(
        &state,
        user.user_id,
        crate::rbac::permissions::PTW_HSE_APPROVE,
        input.permit_id,
    )
    .await?;
    safety_content::record_permit_hse_approval(&state.db, input, i64::from(user.user_id)).await
}

/// Records a gas test measured by the session user (the issue right at the permit's site).
#[tauri::command]
pub async fn record_permit_gas_test(
    input: safety_content::PermitGasTestInput,
    state: State<'_, AppState>,
) -> AppResult<safety_content::PermitSafetyContent> {
    let user = require_session!(state);
    require_on_permit(&state, user.user_id, PTW_ISSUE, input.permit_id).await?;
    safety_content::record_permit_gas_test(&state.db, input, i64::from(user.user_id)).await
}

// ── Workers and personal padlocks (L4-05, L4-06, L4-18, migration 294) ────────────────────────────

/// The workers of a permit and the padlocks on its group lock box: read with the permit view right
/// at its site, or with the narrow padlock right there (a worker without other permit rights sees
/// the permit's workers to place their own padlock).
#[tauri::command]
pub async fn list_permit_workers(permit_id: i64, state: State<'_, AppState>) -> AppResult<workers::PermitWorkersView> {
    let user = require_session!(state);
    if require_on_permit_records(&state, user.user_id, PTW_VIEW, permit_id)
        .await
        .is_err()
    {
        require_on_permit(&state, user.user_id, crate::rbac::permissions::PTW_LOCK_OWN, permit_id).await?;
    }
    workers::list_permit_workers(&state.db, permit_id, i64::from(user.user_id)).await
}

/// Adds a worker (the right that writes and issues permits at its site); refused when they lack a
/// qualification the permit's type requires.
#[tauri::command]
pub async fn add_permit_worker(
    input: workers::PermitWorkerAddInput,
    state: State<'_, AppState>,
) -> AppResult<workers::PermitWorkersView> {
    let user = require_session!(state);
    require_on_permit(&state, user.user_id, PTW_ISSUE, input.permit_id).await?;
    workers::add_permit_worker(&state.db, input, i64::from(user.user_id)).await
}

/// Records the induction of an external worker, given by the session user.
#[tauri::command]
pub async fn record_permit_worker_induction(
    input: workers::PermitWorkerInductionInput,
    state: State<'_, AppState>,
) -> AppResult<workers::PermitWorkersView> {
    let user = require_session!(state);
    let permit_id = workers::worker_permit_id(&state.db, input.worker_id).await?;
    require_on_permit(&state, user.user_id, PTW_ISSUE, permit_id).await?;
    workers::record_permit_worker_induction(&state.db, input, i64::from(user.user_id)).await
}

/// Withdraws a worker from the permit (not while their padlock is on the box).
#[tauri::command]
pub async fn withdraw_permit_worker(
    input: workers::PermitWorkerWithdrawInput,
    state: State<'_, AppState>,
) -> AppResult<workers::PermitWorkersView> {
    let user = require_session!(state);
    let permit_id = workers::worker_permit_id(&state.db, input.worker_id).await?;
    require_on_permit(&state, user.user_id, PTW_ISSUE, permit_id).await?;
    workers::withdraw_permit_worker(&state.db, input, i64::from(user.user_id)).await
}

/// "Je pose mon cadenas" (L4-18): the narrow padlock right at the permit's site; the server checks
/// that the session user is a worker of the permit and places only their own padlock.
#[tauri::command]
pub async fn place_my_permit_lock(
    input: workers::PersonalLockPlaceInput,
    state: State<'_, AppState>,
) -> AppResult<workers::PermitWorkersView> {
    let user = require_session!(state);
    require_on_permit(
        &state,
        user.user_id,
        crate::rbac::permissions::PTW_LOCK_OWN,
        input.permit_id,
    )
    .await?;
    workers::place_my_personal_lock(&state.db, input, i64::from(user.user_id)).await
}

/// "J'ai retiré mon cadenas" (L4-18): the narrow padlock right at the permit's site; only the
/// padlock's owner removes it.
#[tauri::command]
pub async fn remove_my_permit_lock(
    input: workers::PersonalLockRemoveInput,
    state: State<'_, AppState>,
) -> AppResult<workers::PermitWorkersView> {
    let user = require_session!(state);
    let permit_id = workers::lock_permit_id(&state.db, input.lock_id).await?;
    require_on_permit(&state, user.user_id, crate::rbac::permissions::PTW_LOCK_OWN, permit_id).await?;
    workers::remove_my_personal_lock(&state.db, input, i64::from(user.user_id)).await
}

/// A padlock whose owner is absent, removed by force: the close right at the permit's site, after
/// a step-up, with a reason and the attestation that the worker is not on site.
#[tauri::command]
pub async fn force_remove_permit_lock(
    input: workers::PersonalLockForceRemoveInput,
    state: State<'_, AppState>,
) -> AppResult<workers::PermitWorkersView> {
    let user = require_session!(state);
    let permit_id = workers::lock_permit_id(&state.db, input.lock_id).await?;
    require_on_permit(&state, user.user_id, PTW_CLOSE, permit_id).await?;
    crate::require_step_up!(state);
    workers::force_remove_personal_lock(&state.db, input, i64::from(user.user_id)).await
}

/// Who may be named to take off an absent worker's padlock (active accounts other than the person
/// asking and the padlock's owner): the close right at the permit's site.
#[tauri::command]
pub async fn list_permit_padlock_removers(
    lock_id: i64,
    search: Option<String>,
    limit: Option<u64>,
    offset: Option<u64>,
    state: State<'_, AppState>,
) -> AppResult<queries::HandoverReceiverPage> {
    let user = require_session!(state);
    let permit_id = workers::lock_permit_id(&state.db, lock_id).await?;
    require_on_permit(&state, user.user_id, PTW_CLOSE, permit_id).await?;
    workers::list_padlock_removers(&state.db, i64::from(user.user_id), lock_id, search, limit, offset).await
}

/// The owner of a padlock removed by force acknowledges it (the session only: the save refuses
/// anyone but the padlock's owner), as for an isolation lock.
#[tauri::command]
pub async fn acknowledge_forced_padlock_removal(
    lock_id: i64,
    state: State<'_, AppState>,
) -> AppResult<workers::PermitWorkersView> {
    let user = require_session!(state);
    workers::acknowledge_forced_padlock_removal(&state.db, lock_id, i64::from(user.user_id)).await
}

/// The owner of a padlock removed by force was told, recorded by the session user (the close right
/// at the permit's site).
#[tauri::command]
pub async fn record_padlock_worker_informed(
    input: workers::PersonalLockInformedInput,
    state: State<'_, AppState>,
) -> AppResult<workers::PermitWorkersView> {
    let user = require_session!(state);
    let permit_id = workers::lock_permit_id(&state.db, input.lock_id).await?;
    require_on_permit(&state, user.user_id, PTW_CLOSE, permit_id).await?;
    workers::record_padlock_worker_informed(&state.db, input, i64::from(user.user_id)).await
}

/// "Mes cadenas" (L4-18): the permits, at the sites where the session user holds the narrow padlock
/// right, on which they are a listed worker, with their workers and padlocks.
#[tauri::command]
pub async fn list_my_padlock_permits(state: State<'_, AppState>) -> AppResult<Vec<workers::MyPadlockPermit>> {
    let user = require_session!(state);
    let scope = require_anywhere(&state, user.user_id, crate::rbac::permissions::PTW_LOCK_OWN).await?;
    workers::list_my_padlock_permits(&state.db, &scope, i64::from(user.user_id)).await
}

/// The isolation points of the permit's equipment, proposed on its isolation form (read with the
/// permit view right at its site: no equipment right needed to use them).
#[tauri::command]
pub async fn list_permit_proposed_isolation_points(
    permit_id: i64,
    state: State<'_, AppState>,
) -> AppResult<Vec<crate::assets::isolation_points::ProposedIsolationPoint>> {
    let user = require_session!(state);
    require_on_permit_records(&state, user.user_id, PTW_VIEW, permit_id).await?;
    crate::assets::isolation_points::list_proposed_isolation_points(&state.db, permit_id).await
}
