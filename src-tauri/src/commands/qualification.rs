//! Training / qualification IPC (PRD §6.20).

use tauri::State;

use sea_orm::{ConnectionTrait, DbBackend, Statement, TransactionTrait};

use crate::auth::rbac::PermissionScope;
use crate::errors::AppResult;
use crate::qualification::bulk_validation::{
    self, PendingQualificationList, QualificationValidationItem, QualificationValidationResult,
};
use crate::qualification::domain::{
    CertificationExpiryDrilldownRow, CertificationType, CertificationTypeUpsertInput, CrewPermitSkillGapInput,
    CrewPermitSkillGapResult, DocumentAcknowledgement, DocumentAcknowledgementListFilter,
    DocumentAcknowledgementUpsertInput, PersonnelCertification, PersonnelCertificationListFilter,
    PersonnelCertificationUpsertInput, PersonnelReadinessFilter, PersonnelReadinessRow, PersonnelReadinessSnapshot,
    PersonnelReadinessSnapshotUpsertInput, QualificationRequirementProfile, QualificationRequirementProfileUpsertInput,
    TrainingAttendance, TrainingAttendanceListFilter, TrainingAttendanceUpsertInput, TrainingExpiryAlertEvent,
    TrainingExpiryAlertEventListFilter, TrainingSession, TrainingSessionUpsertInput,
};
use crate::qualification::expiry_alerts;
use crate::qualification::gate::{
    self, PersonQualificationCheck, QualificationOverrideFilter, QualificationOverrideInput, QualificationOverrideRow,
    WoQualificationAssessment, WoStartQualifications,
};
use crate::qualification::matrix::{self, QualificationMatrix, QualificationMatrixFilter};
use crate::qualification::queries;
use crate::qualification::readiness;
use crate::qualification::requirements::{
    self, QualificationRequirement, QualificationRequirementFilter, QualificationRequirementUpsertInput,
};
use crate::qualification::training;
use crate::state::AppState;
use crate::{require_permission, require_session, require_step_up};

/// At least one of `perms` (global scope), with the same entitlement and licence checks as
/// `require_permission!`. A right held whose module the licence does not allow does not hide the
/// next one: someone who holds both the training and the personnel view reads people's names on a
/// licence without training. Refused for the module only when no right held passes. Reads that show
/// people's names or qualification gaps need a training or personnel view right on top of the
/// module's own.
pub(crate) async fn require_any_permission(
    state: &AppState,
    user: &crate::auth::session_manager::AuthenticatedUser,
    perms: &[&str],
) -> AppResult<()> {
    let mut module_off = None;
    for perm in perms {
        let held = first_held_permission(
            &state.db,
            &state.permission_cache,
            user.user_id,
            std::slice::from_ref(perm),
        )
        .await?;
        if held.is_none() {
            continue;
        }
        if crate::entitlements::queries::capability_allowed_for_permission(&state.db, perm).await? {
            return crate::license::queries::enforce_permission_matrix(&state.db, user.user_id, perm).await;
        }
        module_off.get_or_insert(*perm);
    }
    if let Some(perm) = module_off {
        // Said as for every command: the module is not included, or the licence is not in force.
        crate::entitlements::queries::enforce_capability_for_permission(&state.db, perm).await?;
    }
    Err(crate::errors::AppError::PermissionDenied(format!(
        "Permission requise : {}",
        perms.join(" / ")
    )))
}

/// The first of `perms` the user holds plant-wide (RBAC only, before the entitlement and licence
/// checks of [`require_any_permission`]).
pub(crate) async fn first_held_permission<'p>(
    db: &sea_orm::DatabaseConnection,
    cache: &tokio::sync::RwLock<crate::rbac::cache::PermissionCache>,
    user_id: i32,
    perms: &[&'p str],
) -> AppResult<Option<&'p str>> {
    for perm in perms {
        if crate::auth::rbac::check_permission_cached(db, cache, user_id, perm, &PermissionScope::Global).await? {
            return Ok(Some(perm));
        }
    }
    Ok(None)
}

/// Training or personnel view: who holds what.
pub(crate) const PEOPLE_VIEW: &[&str] = &[crate::rbac::permissions::TRN_VIEW, crate::rbac::permissions::PER_VIEW];

pub(crate) async fn linked_personnel_id(state: &AppState, user_id: i32) -> AppResult<Option<i64>> {
    let row = state
        .db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT personnel_id FROM user_accounts WHERE id = ? AND deleted_at IS NULL",
            [user_id.into()],
        ))
        .await?;
    Ok(row.and_then(|r| r.try_get("", "personnel_id").ok()).flatten())
}

#[tauri::command]
pub async fn list_certification_types(state: State<'_, AppState>) -> AppResult<Vec<CertificationType>> {
    let user = require_session!(state);
    require_permission!(
        state,
        &user,
        crate::rbac::permissions::TRN_VIEW,
        PermissionScope::Global
    );
    queries::list_certification_types(&state.db).await
}

#[tauri::command]
pub async fn upsert_certification_type(
    input: CertificationTypeUpsertInput,
    state: State<'_, AppState>,
) -> AppResult<CertificationType> {
    let user = require_session!(state);
    require_permission!(
        state,
        &user,
        crate::rbac::permissions::TRN_MANAGE,
        PermissionScope::Global
    );
    queries::upsert_certification_type(&state.db, input).await
}

#[tauri::command]
pub async fn list_qualification_requirement_profiles(
    state: State<'_, AppState>,
) -> AppResult<Vec<QualificationRequirementProfile>> {
    let user = require_session!(state);
    require_permission!(
        state,
        &user,
        crate::rbac::permissions::TRN_VIEW,
        PermissionScope::Global
    );
    queries::list_qualification_requirement_profiles(&state.db).await
}

#[tauri::command]
pub async fn upsert_qualification_requirement_profile(
    input: QualificationRequirementProfileUpsertInput,
    state: State<'_, AppState>,
) -> AppResult<QualificationRequirementProfile> {
    let user = require_session!(state);
    require_permission!(
        state,
        &user,
        crate::rbac::permissions::TRN_MANAGE,
        PermissionScope::Global
    );
    queries::upsert_qualification_requirement_profile(&state.db, input).await
}

#[tauri::command]
pub async fn list_personnel_certifications(
    filter: PersonnelCertificationListFilter,
    state: State<'_, AppState>,
) -> AppResult<Vec<PersonnelCertification>> {
    let user = require_session!(state);
    require_permission!(
        state,
        &user,
        crate::rbac::permissions::TRN_VIEW,
        PermissionScope::Global
    );
    queries::list_personnel_certifications(&state.db, filter).await
}

#[tauri::command]
pub async fn upsert_personnel_certification(
    input: PersonnelCertificationUpsertInput,
    state: State<'_, AppState>,
) -> AppResult<PersonnelCertification> {
    let user = require_session!(state);
    require_permission!(
        state,
        &user,
        crate::rbac::permissions::TRN_CERTIFY,
        PermissionScope::Global
    );
    // Certifying (marking verified) is the dangerous act the permission registry gates with a
    // step-up; recording a certificate still to be checked is not.
    if input.verification_status == "verified" {
        require_step_up!(state);
    }
    queries::upsert_personnel_certification(&state.db, input).await
}

/// The validation list: unvalidated skills and certificates waiting for verification (names
/// people, so it needs the training view right).
#[tauri::command]
pub async fn list_pending_qualifications(state: State<'_, AppState>) -> AppResult<PendingQualificationList> {
    let user = require_session!(state);
    require_permission!(
        state,
        &user,
        crate::rbac::permissions::TRN_VIEW,
        PermissionScope::Global
    );
    let lines = bulk_validation::list_pending_qualifications(&state.db).await?;
    let validator_linked = crate::commands::personnel::linked_personnel_id_in(&state.db, user.user_id)
        .await?
        .is_some();
    Ok(PendingQualificationList {
        lines,
        validator_linked,
    })
}

/// Validates a selection from the validation list, line by line (each audited). Validating is a
/// certification act (`trn.certify`); validating skills also records them on the personnel
/// sheet (`per.manage`, as on the sheet), and verifying a certificate needs a recent step-up.
#[tauri::command]
pub async fn validate_pending_qualifications(
    items: Vec<QualificationValidationItem>,
    state: State<'_, AppState>,
) -> AppResult<Vec<QualificationValidationResult>> {
    let user = require_session!(state);
    require_permission!(
        state,
        &user,
        crate::rbac::permissions::TRN_CERTIFY,
        PermissionScope::Global
    );
    if items.iter().any(|i| i.kind == bulk_validation::KIND_SKILL) {
        require_permission!(
            state,
            &user,
            crate::rbac::permissions::PER_MANAGE,
            PermissionScope::Global
        );
    }
    if items.iter().any(|i| i.kind == bulk_validation::KIND_CERTIFICATION) {
        require_step_up!(state);
    }
    let validator_personnel = crate::commands::personnel::linked_personnel_id_in(&state.db, user.user_id).await?;
    bulk_validation::validate_qualifications(
        &state.db,
        &items,
        bulk_validation::Validator {
            user_id: i64::from(user.user_id),
            personnel_id: validator_personnel,
        },
    )
    .await
}

#[tauri::command]
pub async fn list_training_sessions(state: State<'_, AppState>) -> AppResult<Vec<TrainingSession>> {
    let user = require_session!(state);
    require_permission!(
        state,
        &user,
        crate::rbac::permissions::TRN_VIEW,
        PermissionScope::Global
    );
    training::list_training_sessions(&state.db).await
}

#[tauri::command]
pub async fn upsert_training_session(
    input: TrainingSessionUpsertInput,
    state: State<'_, AppState>,
) -> AppResult<TrainingSession> {
    let user = require_session!(state);
    require_permission!(
        state,
        &user,
        crate::rbac::permissions::TRN_MANAGE,
        PermissionScope::Global
    );
    training::upsert_training_session(&state.db, input).await
}

#[tauri::command]
pub async fn list_training_attendance(
    filter: TrainingAttendanceListFilter,
    state: State<'_, AppState>,
) -> AppResult<Vec<TrainingAttendance>> {
    let user = require_session!(state);
    require_permission!(
        state,
        &user,
        crate::rbac::permissions::TRN_VIEW,
        PermissionScope::Global
    );
    training::list_training_attendance(&state.db, filter).await
}

#[tauri::command]
pub async fn upsert_training_attendance(
    input: TrainingAttendanceUpsertInput,
    state: State<'_, AppState>,
) -> AppResult<TrainingAttendance> {
    let user = require_session!(state);
    require_permission!(
        state,
        &user,
        crate::rbac::permissions::TRN_MANAGE,
        PermissionScope::Global
    );
    training::upsert_training_attendance(&state.db, input).await
}

#[tauri::command]
pub async fn list_document_acknowledgements(
    filter: DocumentAcknowledgementListFilter,
    state: State<'_, AppState>,
) -> AppResult<Vec<DocumentAcknowledgement>> {
    let user = require_session!(state);
    require_permission!(
        state,
        &user,
        crate::rbac::permissions::TRN_VIEW,
        PermissionScope::Global
    );
    training::list_document_acknowledgements(&state.db, filter).await
}

#[tauri::command]
pub async fn upsert_document_acknowledgement(
    input: DocumentAcknowledgementUpsertInput,
    state: State<'_, AppState>,
) -> AppResult<DocumentAcknowledgement> {
    let user = require_session!(state);
    require_permission!(
        state,
        &user,
        crate::rbac::permissions::TRN_MANAGE,
        PermissionScope::Global
    );
    training::upsert_document_acknowledgement(&state.db, input).await
}

#[tauri::command]
pub async fn list_my_training_sessions(state: State<'_, AppState>) -> AppResult<Vec<TrainingAttendance>> {
    let user = require_session!(state);
    require_permission!(
        state,
        &user,
        crate::rbac::permissions::TRN_VIEW,
        PermissionScope::Global
    );
    let Some(pid) = linked_personnel_id(&state, user.user_id).await? else {
        return Ok(vec![]);
    };
    training::list_training_attendance(
        &state.db,
        TrainingAttendanceListFilter {
            session_id: None,
            personnel_id: Some(pid),
            limit: Some(200),
        },
    )
    .await
}

#[tauri::command]
pub async fn list_my_personnel_certifications(state: State<'_, AppState>) -> AppResult<Vec<PersonnelCertification>> {
    let user = require_session!(state);
    require_permission!(
        state,
        &user,
        crate::rbac::permissions::TRN_VIEW,
        PermissionScope::Global
    );
    let Some(pid) = linked_personnel_id(&state, user.user_id).await? else {
        return Ok(vec![]);
    };
    queries::list_personnel_certifications(
        &state.db,
        PersonnelCertificationListFilter {
            personnel_id: Some(pid),
            limit: Some(200),
        },
    )
    .await
}

#[tauri::command]
pub async fn list_personnel_readiness(
    filter: PersonnelReadinessFilter,
    state: State<'_, AppState>,
) -> AppResult<Vec<PersonnelReadinessRow>> {
    let user = require_session!(state);
    require_permission!(
        state,
        &user,
        crate::rbac::permissions::TRN_VIEW,
        PermissionScope::Global
    );
    readiness::list_personnel_readiness(&state.db, filter).await
}

#[tauri::command]
pub async fn evaluate_crew_permit_skill_gaps(
    input: CrewPermitSkillGapInput,
    state: State<'_, AppState>,
) -> AppResult<CrewPermitSkillGapResult> {
    let user = require_session!(state);
    require_permission!(
        state,
        &user,
        crate::rbac::permissions::TRN_VIEW,
        PermissionScope::Global
    );
    readiness::evaluate_crew_permit_skill_gaps(&state.db, input).await
}

#[tauri::command]
pub async fn list_personnel_readiness_snapshots(
    state: State<'_, AppState>,
) -> AppResult<Vec<PersonnelReadinessSnapshot>> {
    let user = require_session!(state);
    require_permission!(
        state,
        &user,
        crate::rbac::permissions::TRN_VIEW,
        PermissionScope::Global
    );
    readiness::list_personnel_readiness_snapshots(&state.db).await
}

#[tauri::command]
pub async fn upsert_personnel_readiness_snapshot(
    input: PersonnelReadinessSnapshotUpsertInput,
    state: State<'_, AppState>,
) -> AppResult<PersonnelReadinessSnapshot> {
    let user = require_session!(state);
    require_permission!(
        state,
        &user,
        crate::rbac::permissions::TRN_MANAGE,
        PermissionScope::Global
    );
    readiness::upsert_personnel_readiness_snapshot(&state.db, input).await
}

#[tauri::command]
pub async fn refresh_personnel_readiness_snapshot(
    period: String,
    state: State<'_, AppState>,
) -> AppResult<PersonnelReadinessSnapshot> {
    let user = require_session!(state);
    require_permission!(
        state,
        &user,
        crate::rbac::permissions::TRN_MANAGE,
        PermissionScope::Global
    );
    readiness::refresh_personnel_readiness_snapshot_payload(&state.db, period).await
}

#[tauri::command]
pub async fn list_training_expiry_alert_events(
    filter: TrainingExpiryAlertEventListFilter,
    state: State<'_, AppState>,
) -> AppResult<Vec<TrainingExpiryAlertEvent>> {
    let user = require_session!(state);
    require_permission!(
        state,
        &user,
        crate::rbac::permissions::TRN_VIEW,
        PermissionScope::Global
    );
    expiry_alerts::list_training_expiry_alert_events(&state.db, filter).await
}

#[tauri::command]
pub async fn scan_training_expiry_alerts(
    lookahead_days: Option<i64>,
    state: State<'_, AppState>,
) -> AppResult<Vec<TrainingExpiryAlertEvent>> {
    let user = require_session!(state);
    require_permission!(
        state,
        &user,
        crate::rbac::permissions::TRN_MANAGE,
        PermissionScope::Global
    );
    expiry_alerts::scan_training_expiry_alerts(&state.db, lookahead_days.unwrap_or(90)).await
}

#[tauri::command]
pub async fn list_certification_expiry_drilldown(
    entity_id: Option<i64>,
    lookahead_days: Option<i64>,
    state: State<'_, AppState>,
) -> AppResult<Vec<CertificationExpiryDrilldownRow>> {
    let user = require_session!(state);
    require_permission!(
        state,
        &user,
        crate::rbac::permissions::TRN_VIEW,
        PermissionScope::Global
    );
    expiry_alerts::list_certification_expiry_drilldown(&state.db, entity_id, lookahead_days.unwrap_or(90)).await
}

// ═══════════════════════════════════════════════════════════════════════════════
// Job requirements, the qualification gate, overrides, matrix
// ═══════════════════════════════════════════════════════════════════════════════

#[tauri::command]
pub async fn list_qualification_requirements(
    filter: QualificationRequirementFilter,
    state: State<'_, AppState>,
) -> AppResult<Vec<QualificationRequirement>> {
    let user = require_session!(state);
    require_permission!(
        state,
        &user,
        crate::rbac::permissions::TRN_VIEW,
        PermissionScope::Global
    );
    requirements::list_requirements(&state.db, filter).await
}

#[tauri::command]
pub async fn upsert_qualification_requirement(
    input: QualificationRequirementUpsertInput,
    state: State<'_, AppState>,
) -> AppResult<QualificationRequirement> {
    let user = require_session!(state);
    require_permission!(
        state,
        &user,
        crate::rbac::permissions::TRN_MANAGE,
        PermissionScope::Global
    );
    // Deactivating, retargeting or loosening a requirement is a safety change.
    if requirements::is_weakening_change(&state.db, &input).await? {
        require_permission!(
            state,
            &user,
            crate::rbac::permissions::TRN_CERTIFY,
            PermissionScope::Global
        );
        require_step_up!(state);
    }
    requirements::upsert_requirement(&state.db, input, i64::from(user.user_id)).await
}

/// Whole-crew qualification picture of a work order (OT screen, planning, readiness).
#[tauri::command]
pub async fn get_wo_qualification_assessment(
    wo_id: i64,
    state: State<'_, AppState>,
) -> AppResult<WoQualificationAssessment> {
    let user = require_session!(state);
    require_permission!(state, &user, crate::rbac::permissions::OT_VIEW, PermissionScope::Global);
    require_any_permission(&state, &user, PEOPLE_VIEW).await?;
    gate::assess_work_order(&state.db, wo_id).await
}

/// The assignee and the crew members of a work order as its start and resume will judge them, for
/// the supervisor who may record an override (`record_qualification_override`, same right).
#[tauri::command]
pub async fn get_wo_start_qualifications(wo_id: i64, state: State<'_, AppState>) -> AppResult<WoStartQualifications> {
    let user = require_session!(state);
    require_permission!(state, &user, crate::rbac::permissions::OT_VIEW, PermissionScope::Global);
    require_permission!(
        state,
        &user,
        crate::rbac::permissions::TRN_CERTIFY,
        PermissionScope::Global
    );
    gate::people_starting_work_order(&state.db, wo_id).await
}

/// One person against a work order, before booking or assigning them.
#[tauri::command]
pub async fn check_person_for_work_order(
    personnel_id: i64,
    wo_id: i64,
    state: State<'_, AppState>,
) -> AppResult<PersonQualificationCheck> {
    let user = require_session!(state);
    require_permission!(state, &user, crate::rbac::permissions::OT_VIEW, PermissionScope::Global);
    // Anyone may check himself (a technician booking his own hours); others need a people view right.
    if linked_personnel_id(&state, user.user_id).await? != Some(personnel_id) {
        require_any_permission(&state, &user, PEOPLE_VIEW).await?;
    }
    gate::check_person_for_work_order(&state.db, personnel_id, wo_id).await
}

/// One person against a LOTO role on a permit.
#[tauri::command]
pub async fn check_person_for_permit_role(
    personnel_id: i64,
    permit_id: i64,
    role: String,
    state: State<'_, AppState>,
) -> AppResult<PersonQualificationCheck> {
    let user = require_session!(state);
    // The permit view right at the permit's site (step 6, `permit::access`).
    crate::permit::access::require_on_permit(
        &state.db,
        &state.permission_cache,
        user.user_id,
        crate::rbac::permissions::PTW_VIEW,
        permit_id,
    )
    .await?;
    require_any_permission(&state, &user, PEOPLE_VIEW).await?;
    gate::check_person_for_permit_role(&state.db, personnel_id, permit_id, &role).await
}

#[derive(Debug, Clone, serde::Deserialize)]
pub struct RecordQualificationOverrideInput {
    /// The person overridden…
    pub personnel_id: Option<i64>,
    /// …or a login that has no personnel record (work orders only).
    pub user_id: Option<i64>,
    /// `work_order` | `permit_role`.
    pub context_kind: String,
    pub work_order_id: Option<i64>,
    pub permit_id: Option<i64>,
    pub role: Option<String>,
    pub reason: String,
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct RecordedQualificationOverride {
    pub override_id: i64,
    /// The person's check after the override (`None` for a login with no personnel record).
    pub check: Option<PersonQualificationCheck>,
}

/// An authorised supervisor lets a person — or, on a work order, a login with no personnel
/// record — work although a requirement is not met (recorded, synchronised and audited; the
/// assignment can then go ahead). Never the supervisor's own gap.
#[tauri::command]
pub async fn record_qualification_override(
    input: RecordQualificationOverrideInput,
    state: State<'_, AppState>,
) -> AppResult<RecordedQualificationOverride> {
    let user = require_session!(state);
    require_permission!(
        state,
        &user,
        crate::rbac::permissions::TRN_CERTIFY,
        PermissionScope::Global
    );
    require_step_up!(state);
    let override_input = QualificationOverrideInput {
        reason: input.reason,
        approved_by_id: i64::from(user.user_id),
    };
    let txn = state.db.begin().await?;
    // A login linked to a personnel record is overridden as that person.
    let personnel_id = match (input.personnel_id, input.user_id) {
        (Some(pid), _) => pid,
        (None, Some(uid)) => match gate::personnel_for_user(&txn, uid).await? {
            Some(pid) => pid,
            None => {
                if input.context_kind != "work_order" {
                    return Err(crate::qualification::issue(
                        "QUALIFICATION_PERSON_UNKNOWN",
                        "This role requires qualifications: link this account to a personnel record first.",
                        &[("name", gate::user_name(&txn, uid).await?)],
                    ));
                }
                let wo_id = input.work_order_id.ok_or_else(|| {
                    crate::qualification::issue("REQUIREMENT_TARGET_REQUIRED", "Choose the work order.", &[])
                })?;
                let override_id = gate::record_account_work_order_override(&txn, uid, wo_id, &override_input).await?;
                txn.commit().await?;
                return Ok(RecordedQualificationOverride {
                    override_id,
                    check: None,
                });
            }
        },
        (None, None) => {
            return Err(crate::qualification::issue(
                "REQUIREMENT_TARGET_REQUIRED",
                "Choose the person.",
                &[],
            ))
        }
    };
    let (override_id, check) = match input.context_kind.as_str() {
        "work_order" => {
            let wo_id = input.work_order_id.ok_or_else(|| {
                crate::qualification::issue("REQUIREMENT_TARGET_REQUIRED", "Choose the work order.", &[])
            })?;
            let before = gate::check_person_for_work_order(&txn, personnel_id, wo_id).await?;
            if before.qualified {
                return Err(crate::qualification::issue(
                    "QUALIFICATION_OVERRIDE_NOT_NEEDED",
                    "This person already meets the requirements; no override is needed.",
                    &[("person", before.full_name)],
                ));
            }
            let id = gate::enforce_work_order_assignment(&txn, personnel_id, wo_id, Some(&override_input)).await?;
            (id, gate::check_person_for_work_order(&txn, personnel_id, wo_id).await?)
        }
        "permit_role" => {
            let permit_id = input
                .permit_id
                .ok_or_else(|| crate::qualification::issue("REQUIREMENT_TARGET_REQUIRED", "Choose the permit.", &[]))?;
            let role = input.role.unwrap_or_default();
            let before = gate::check_person_for_permit_role(&txn, personnel_id, permit_id, &role).await?;
            if before.qualified {
                return Err(crate::qualification::issue(
                    "QUALIFICATION_OVERRIDE_NOT_NEEDED",
                    "This person already meets the requirements; no override is needed.",
                    &[("person", before.full_name)],
                ));
            }
            let id = gate::enforce_permit_role(&txn, personnel_id, permit_id, &role, Some(&override_input)).await?;
            (
                id,
                gate::check_person_for_permit_role(&txn, personnel_id, permit_id, &role).await?,
            )
        }
        other => {
            return Err(crate::qualification::issue(
                "REQUIREMENT_TARGET_UNKNOWN",
                "Choose a work order or a permit role.",
                &[("target", other.to_string())],
            ))
        }
    };
    let override_id = override_id
        .ok_or_else(|| crate::errors::AppError::Internal(anyhow::anyhow!("qualification override: not recorded")))?;
    txn.commit().await?;
    Ok(RecordedQualificationOverride {
        override_id,
        check: Some(check),
    })
}

#[tauri::command]
pub async fn list_qualification_overrides(
    filter: QualificationOverrideFilter,
    state: State<'_, AppState>,
) -> AppResult<Vec<QualificationOverrideRow>> {
    let user = require_session!(state);
    require_permission!(
        state,
        &user,
        crate::rbac::permissions::TRN_VIEW,
        PermissionScope::Global
    );
    gate::list_overrides(&state.db, filter).await
}

#[tauri::command]
pub async fn get_qualification_matrix(
    filter: QualificationMatrixFilter,
    state: State<'_, AppState>,
) -> AppResult<QualificationMatrix> {
    let user = require_session!(state);
    require_permission!(
        state,
        &user,
        crate::rbac::permissions::TRN_VIEW,
        PermissionScope::Global
    );
    matrix::get_qualification_matrix(&state.db, filter).await
}
