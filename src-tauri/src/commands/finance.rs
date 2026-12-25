//! Budget and finance IPC commands.

use tauri::State;

use crate::auth::rbac::{check_permission, PermissionScope};
use crate::errors::{AppError, AppResult};
use crate::finance::domain::{
    AcknowledgeBudgetAlertInput, BudgetActual, BudgetActualFilter, BudgetAlertConfig, BudgetAlertConfigFilter,
    BudgetAlertEvaluationResult, BudgetAlertEvent, BudgetAlertEventFilter, BudgetCommitment, BudgetCommitmentFilter,
    BudgetDashboardFilter, BudgetDashboardRow, BudgetDrilldownRow, BudgetForecast, BudgetForecastFilter,
    BudgetForecastGenerationResult, BudgetLine, BudgetLineFilter, BudgetReportPack, BudgetReportPackExport,
    BudgetReportPackFilter, BudgetVarianceReview, BudgetVarianceReviewFilter, BudgetVersion, BudgetVersionFilter,
    CostCenter, CostCenterFilter, CreateBudgetActualInput, CreateBudgetAlertConfigInput, CreateBudgetCommitmentInput,
    CreateBudgetLineInput, CreateBudgetSuccessorInput, CreateBudgetVarianceReviewInput, CreateBudgetVersionInput,
    CreateCostCenterInput, ErpApprovedReforecastExportItem, ErpExportBatchResult, ErpMasterImportResult,
    ErpPostedActualExportItem, EvaluateBudgetAlertsInput, ExportBudgetReportPackInput, ForecastRun,
    GenerateBudgetForecastInput, ImportErpCostCenterMasterInput, IntegrationException, IntegrationExceptionFilter,
    PostBudgetActualInput, PostedExportBatch, PostedExportBatchFilter, RecordErpExportBatchInput,
    ReverseBudgetActualInput, TransitionBudgetVarianceReviewInput, TransitionBudgetVersionLifecycleInput,
    UpdateBudgetAlertConfigInput, UpdateBudgetLineInput, UpdateBudgetVersionInput, UpdateCostCenterInput,
    UpdateIntegrationExceptionInput,
};
use crate::finance::queries;
use crate::state::AppState;
use crate::{require_permission, require_session};

async fn require_fin_budget_or_legacy_manage(state: &State<'_, AppState>, user_id: i32) -> AppResult<()> {
    if check_permission(
        &state.db,
        user_id,
        crate::rbac::permissions::FIN_BUDGET,
        &PermissionScope::Global,
    )
    .await?
    {
        crate::entitlements::queries::enforce_capability_for_permission(
            &state.db,
            crate::rbac::permissions::FIN_BUDGET,
        )
        .await?;
        crate::license::queries::enforce_permission_matrix(&state.db, user_id, crate::rbac::permissions::FIN_BUDGET)
            .await?;
        return Ok(());
    }
    if check_permission(
        &state.db,
        user_id,
        crate::rbac::permissions::FIN_MANAGE,
        &PermissionScope::Global,
    )
    .await?
    {
        crate::entitlements::queries::enforce_capability_for_permission(
            &state.db,
            crate::rbac::permissions::FIN_MANAGE,
        )
        .await?;
        crate::license::queries::enforce_permission_matrix(&state.db, user_id, crate::rbac::permissions::FIN_MANAGE)
            .await?;
        return Ok(());
    }
    Err(AppError::PermissionDenied(
        "Required permission: fin.budget (or legacy fin.manage compatibility).".to_string(),
    ))
}

async fn require_fin_post(state: &State<'_, AppState>, user_id: i32) -> AppResult<()> {
    if check_permission(
        &state.db,
        user_id,
        crate::rbac::permissions::FIN_POST,
        &PermissionScope::Global,
    )
    .await?
    {
        crate::entitlements::queries::enforce_capability_for_permission(&state.db, crate::rbac::permissions::FIN_POST)
            .await?;
        crate::license::queries::enforce_permission_matrix(&state.db, user_id, crate::rbac::permissions::FIN_POST)
            .await?;
        return Ok(());
    }
    Err(AppError::PermissionDenied("Required permission: fin.post.".to_string()))
}

/// Approval decisions (budget version → `approved`, variance review → `accepted`/`closed`) need
/// `fin.approve` plus a fresh step-up, so preparing a budget and approving it are separate rights.
async fn require_fin_approve(state: &State<'_, AppState>, user_id: i32) -> AppResult<()> {
    if !check_permission(
        &state.db,
        user_id,
        crate::rbac::permissions::FIN_APPROVE,
        &PermissionScope::Global,
    )
    .await?
    {
        return Err(AppError::PermissionDenied(
            "Required permission: fin.approve.".to_string(),
        ));
    }
    crate::entitlements::queries::enforce_capability_for_permission(&state.db, crate::rbac::permissions::FIN_APPROVE)
        .await?;
    crate::license::queries::enforce_permission_matrix(&state.db, user_id, crate::rbac::permissions::FIN_APPROVE)
        .await?;
    crate::require_step_up!(state);
    Ok(())
}

/// Budget version transitions that are approval decisions.
pub(crate) fn is_budget_approval_transition(next_status: &str) -> bool {
    next_status == "approved"
}

/// Variance review transitions that are approval decisions.
pub(crate) fn is_variance_approval_transition(next_status: &str) -> bool {
    matches!(next_status, "accepted" | "closed")
}

async fn require_fin_report(state: &State<'_, AppState>, user_id: i32) -> AppResult<()> {
    if check_permission(
        &state.db,
        user_id,
        crate::rbac::permissions::FIN_REPORT,
        &PermissionScope::Global,
    )
    .await?
    {
        crate::entitlements::queries::enforce_capability_for_permission(
            &state.db,
            crate::rbac::permissions::FIN_REPORT,
        )
        .await?;
        crate::license::queries::enforce_permission_matrix(&state.db, user_id, crate::rbac::permissions::FIN_REPORT)
            .await?;
        return Ok(());
    }
    Err(AppError::PermissionDenied(
        "Required permission: fin.report.".to_string(),
    ))
}

#[tauri::command]
pub async fn list_cost_centers(filter: CostCenterFilter, state: State<'_, AppState>) -> AppResult<Vec<CostCenter>> {
    let user = require_session!(state);
    require_permission!(
        state,
        &user,
        crate::rbac::permissions::FIN_VIEW,
        PermissionScope::Global
    );
    queries::list_cost_centers(&state.db, filter).await
}

#[tauri::command]
pub async fn create_cost_center(input: CreateCostCenterInput, state: State<'_, AppState>) -> AppResult<CostCenter> {
    let user = require_session!(state);
    require_fin_budget_or_legacy_manage(&state, user.user_id).await?;
    queries::create_cost_center(&state.db, input).await
}

#[tauri::command]
pub async fn update_cost_center(
    cost_center_id: i64,
    expected_row_version: i64,
    input: UpdateCostCenterInput,
    state: State<'_, AppState>,
) -> AppResult<CostCenter> {
    let user = require_session!(state);
    require_fin_budget_or_legacy_manage(&state, user.user_id).await?;
    queries::update_cost_center(&state.db, cost_center_id, expected_row_version, input).await
}

#[tauri::command]
pub async fn list_budget_versions(
    filter: BudgetVersionFilter,
    state: State<'_, AppState>,
) -> AppResult<Vec<BudgetVersion>> {
    let user = require_session!(state);
    require_permission!(
        state,
        &user,
        crate::rbac::permissions::FIN_VIEW,
        PermissionScope::Global
    );
    queries::list_budget_versions(&state.db, filter).await
}

#[tauri::command]
pub async fn create_budget_version(
    input: CreateBudgetVersionInput,
    state: State<'_, AppState>,
) -> AppResult<BudgetVersion> {
    let user = require_session!(state);
    require_fin_budget_or_legacy_manage(&state, user.user_id).await?;
    queries::create_budget_version(&state.db, i64::from(user.user_id), input).await
}

#[tauri::command]
pub async fn create_budget_successor_version(
    input: CreateBudgetSuccessorInput,
    state: State<'_, AppState>,
) -> AppResult<BudgetVersion> {
    let user = require_session!(state);
    require_fin_budget_or_legacy_manage(&state, user.user_id).await?;
    queries::create_budget_successor_version(&state.db, i64::from(user.user_id), input).await
}

#[tauri::command]
pub async fn update_budget_version(
    version_id: i64,
    expected_row_version: i64,
    input: UpdateBudgetVersionInput,
    state: State<'_, AppState>,
) -> AppResult<BudgetVersion> {
    let user = require_session!(state);
    require_fin_budget_or_legacy_manage(&state, user.user_id).await?;
    queries::update_budget_version(&state.db, version_id, expected_row_version, input).await
}

#[tauri::command]
pub async fn transition_budget_version_lifecycle(
    input: TransitionBudgetVersionLifecycleInput,
    state: State<'_, AppState>,
) -> AppResult<BudgetVersion> {
    let user = require_session!(state);
    if is_budget_approval_transition(input.next_status.trim()) {
        require_fin_approve(&state, user.user_id).await?;
    } else {
        require_fin_budget_or_legacy_manage(&state, user.user_id).await?;
    }
    queries::transition_budget_version_lifecycle(&state.db, i64::from(user.user_id), input).await
}

#[tauri::command]
pub async fn list_budget_lines(filter: BudgetLineFilter, state: State<'_, AppState>) -> AppResult<Vec<BudgetLine>> {
    let user = require_session!(state);
    require_permission!(
        state,
        &user,
        crate::rbac::permissions::FIN_VIEW,
        PermissionScope::Global
    );
    queries::list_budget_lines(&state.db, filter).await
}

#[tauri::command]
pub async fn create_budget_line(input: CreateBudgetLineInput, state: State<'_, AppState>) -> AppResult<BudgetLine> {
    let user = require_session!(state);
    require_fin_budget_or_legacy_manage(&state, user.user_id).await?;
    queries::create_budget_line(&state.db, input).await
}

#[tauri::command]
pub async fn update_budget_line(
    line_id: i64,
    expected_row_version: i64,
    input: UpdateBudgetLineInput,
    state: State<'_, AppState>,
) -> AppResult<BudgetLine> {
    let user = require_session!(state);
    require_fin_budget_or_legacy_manage(&state, user.user_id).await?;
    queries::update_budget_line(&state.db, line_id, expected_row_version, input).await
}

#[tauri::command]
pub async fn list_budget_actuals(
    filter: BudgetActualFilter,
    state: State<'_, AppState>,
) -> AppResult<Vec<BudgetActual>> {
    let user = require_session!(state);
    require_permission!(
        state,
        &user,
        crate::rbac::permissions::FIN_VIEW,
        PermissionScope::Global
    );
    queries::list_budget_actuals(&state.db, filter).await
}

#[tauri::command]
pub async fn create_budget_actual(
    input: CreateBudgetActualInput,
    state: State<'_, AppState>,
) -> AppResult<BudgetActual> {
    let user = require_session!(state);
    let allow_posted = check_permission(
        &state.db,
        user.user_id,
        crate::rbac::permissions::FIN_POST,
        &PermissionScope::Global,
    )
    .await?;
    require_fin_budget_or_legacy_manage(&state, user.user_id).await?;
    queries::create_budget_actual(&state.db, i64::from(user.user_id), input, allow_posted).await
}

#[tauri::command]
pub async fn post_budget_actual(input: PostBudgetActualInput, state: State<'_, AppState>) -> AppResult<BudgetActual> {
    let user = require_session!(state);
    require_fin_post(&state, user.user_id).await?;
    queries::post_budget_actual(&state.db, i64::from(user.user_id), input).await
}

#[tauri::command]
pub async fn reverse_budget_actual(
    input: ReverseBudgetActualInput,
    state: State<'_, AppState>,
) -> AppResult<BudgetActual> {
    let user = require_session!(state);
    require_fin_post(&state, user.user_id).await?;
    queries::reverse_budget_actual(&state.db, i64::from(user.user_id), input).await
}

#[tauri::command]
pub async fn list_budget_commitments(
    filter: BudgetCommitmentFilter,
    state: State<'_, AppState>,
) -> AppResult<Vec<BudgetCommitment>> {
    let user = require_session!(state);
    require_permission!(
        state,
        &user,
        crate::rbac::permissions::FIN_VIEW,
        PermissionScope::Global
    );
    queries::list_budget_commitments(&state.db, filter).await
}

#[tauri::command]
pub async fn create_budget_commitment(
    input: CreateBudgetCommitmentInput,
    state: State<'_, AppState>,
) -> AppResult<BudgetCommitment> {
    let user = require_session!(state);
    require_fin_budget_or_legacy_manage(&state, user.user_id).await?;
    queries::create_budget_commitment(&state.db, input).await
}

#[tauri::command]
pub async fn list_forecast_runs(
    budget_version_id: Option<i64>,
    state: State<'_, AppState>,
) -> AppResult<Vec<ForecastRun>> {
    let user = require_session!(state);
    require_permission!(
        state,
        &user,
        crate::rbac::permissions::FIN_VIEW,
        PermissionScope::Global
    );
    queries::list_forecast_runs(&state.db, budget_version_id).await
}

#[tauri::command]
pub async fn list_budget_forecasts(
    filter: BudgetForecastFilter,
    state: State<'_, AppState>,
) -> AppResult<Vec<BudgetForecast>> {
    let user = require_session!(state);
    require_permission!(
        state,
        &user,
        crate::rbac::permissions::FIN_VIEW,
        PermissionScope::Global
    );
    queries::list_budget_forecasts(&state.db, filter).await
}

#[tauri::command]
pub async fn generate_budget_forecasts(
    input: GenerateBudgetForecastInput,
    state: State<'_, AppState>,
) -> AppResult<BudgetForecastGenerationResult> {
    let user = require_session!(state);
    require_fin_budget_or_legacy_manage(&state, user.user_id).await?;
    queries::generate_budget_forecasts(&state.db, i64::from(user.user_id), input).await
}

#[tauri::command]
pub async fn list_budget_variance_reviews(
    filter: BudgetVarianceReviewFilter,
    state: State<'_, AppState>,
) -> AppResult<Vec<BudgetVarianceReview>> {
    let user = require_session!(state);
    require_permission!(
        state,
        &user,
        crate::rbac::permissions::FIN_VIEW,
        PermissionScope::Global
    );
    queries::list_budget_variance_reviews(&state.db, filter).await
}

#[tauri::command]
pub async fn create_budget_variance_review(
    input: CreateBudgetVarianceReviewInput,
    state: State<'_, AppState>,
) -> AppResult<BudgetVarianceReview> {
    let user = require_session!(state);
    require_fin_budget_or_legacy_manage(&state, user.user_id).await?;
    queries::create_budget_variance_review(&state.db, input).await
}

#[tauri::command]
pub async fn transition_budget_variance_review(
    input: TransitionBudgetVarianceReviewInput,
    state: State<'_, AppState>,
) -> AppResult<BudgetVarianceReview> {
    let user = require_session!(state);
    if is_variance_approval_transition(input.next_status.trim()) {
        require_fin_approve(&state, user.user_id).await?;
    } else {
        require_fin_budget_or_legacy_manage(&state, user.user_id).await?;
    }
    queries::transition_budget_variance_review(&state.db, input).await
}

#[tauri::command]
pub async fn list_budget_dashboard_rows(
    filter: BudgetDashboardFilter,
    state: State<'_, AppState>,
) -> AppResult<Vec<BudgetDashboardRow>> {
    let user = require_session!(state);
    require_permission!(
        state,
        &user,
        crate::rbac::permissions::FIN_VIEW,
        PermissionScope::Global
    );
    queries::list_budget_dashboard_rows(&state.db, filter).await
}

#[tauri::command]
pub async fn list_budget_dashboard_drilldown(
    filter: BudgetDashboardFilter,
    state: State<'_, AppState>,
) -> AppResult<Vec<BudgetDrilldownRow>> {
    let user = require_session!(state);
    require_permission!(
        state,
        &user,
        crate::rbac::permissions::FIN_VIEW,
        PermissionScope::Global
    );
    queries::list_budget_dashboard_drilldown(&state.db, filter).await
}

#[tauri::command]
pub async fn import_erp_cost_center_master(
    input: ImportErpCostCenterMasterInput,
    state: State<'_, AppState>,
) -> AppResult<ErpMasterImportResult> {
    let user = require_session!(state);
    require_fin_report(&state, user.user_id).await?;
    queries::import_erp_cost_center_master(&state.db, input).await
}

#[tauri::command]
pub async fn export_posted_actuals_for_erp(state: State<'_, AppState>) -> AppResult<Vec<ErpPostedActualExportItem>> {
    let user = require_session!(state);
    require_fin_report(&state, user.user_id).await?;
    queries::export_posted_actuals_for_erp(&state.db).await
}

#[tauri::command]
pub async fn export_approved_reforecasts_for_erp(
    state: State<'_, AppState>,
) -> AppResult<Vec<ErpApprovedReforecastExportItem>> {
    let user = require_session!(state);
    require_fin_report(&state, user.user_id).await?;
    queries::export_approved_reforecasts_for_erp(&state.db).await
}

#[tauri::command]
pub async fn record_erp_export_batch(
    input: RecordErpExportBatchInput,
    state: State<'_, AppState>,
) -> AppResult<ErpExportBatchResult> {
    let user = require_session!(state);
    require_fin_report(&state, user.user_id).await?;
    queries::record_erp_export_batch(&state.db, input).await
}

#[tauri::command]
pub async fn list_posted_export_batches(
    filter: PostedExportBatchFilter,
    state: State<'_, AppState>,
) -> AppResult<Vec<PostedExportBatch>> {
    let user = require_session!(state);
    require_permission!(
        state,
        &user,
        crate::rbac::permissions::FIN_VIEW,
        PermissionScope::Global
    );
    queries::list_posted_export_batches(&state.db, filter).await
}

#[tauri::command]
pub async fn list_integration_exceptions(
    filter: IntegrationExceptionFilter,
    state: State<'_, AppState>,
) -> AppResult<Vec<IntegrationException>> {
    let user = require_session!(state);
    require_permission!(
        state,
        &user,
        crate::rbac::permissions::FIN_VIEW,
        PermissionScope::Global
    );
    queries::list_integration_exceptions(&state.db, filter).await
}

#[tauri::command]
pub async fn update_integration_exception(
    exception_id: i64,
    expected_row_version: i64,
    input: UpdateIntegrationExceptionInput,
    state: State<'_, AppState>,
) -> AppResult<IntegrationException> {
    let user = require_session!(state);
    require_fin_report(&state, user.user_id).await?;
    queries::update_integration_exception(&state.db, exception_id, expected_row_version, input).await
}

#[tauri::command]
pub async fn list_budget_alert_configs(
    filter: BudgetAlertConfigFilter,
    state: State<'_, AppState>,
) -> AppResult<Vec<BudgetAlertConfig>> {
    let user = require_session!(state);
    require_permission!(
        state,
        &user,
        crate::rbac::permissions::FIN_VIEW,
        PermissionScope::Global
    );
    queries::list_budget_alert_configs(&state.db, filter).await
}

#[tauri::command]
pub async fn create_budget_alert_config(
    input: CreateBudgetAlertConfigInput,
    state: State<'_, AppState>,
) -> AppResult<BudgetAlertConfig> {
    let user = require_session!(state);
    require_fin_budget_or_legacy_manage(&state, user.user_id).await?;
    queries::create_budget_alert_config(&state.db, input).await
}

#[tauri::command]
pub async fn update_budget_alert_config(
    config_id: i64,
    expected_row_version: i64,
    input: UpdateBudgetAlertConfigInput,
    state: State<'_, AppState>,
) -> AppResult<BudgetAlertConfig> {
    let user = require_session!(state);
    require_fin_budget_or_legacy_manage(&state, user.user_id).await?;
    queries::update_budget_alert_config(&state.db, config_id, expected_row_version, input).await
}

#[tauri::command]
pub async fn list_budget_alert_events(
    filter: BudgetAlertEventFilter,
    state: State<'_, AppState>,
) -> AppResult<Vec<BudgetAlertEvent>> {
    let user = require_session!(state);
    require_permission!(
        state,
        &user,
        crate::rbac::permissions::FIN_VIEW,
        PermissionScope::Global
    );
    queries::list_budget_alert_events(&state.db, filter).await
}

#[tauri::command]
pub async fn evaluate_budget_alerts(
    input: EvaluateBudgetAlertsInput,
    state: State<'_, AppState>,
) -> AppResult<BudgetAlertEvaluationResult> {
    let user = require_session!(state);
    require_fin_budget_or_legacy_manage(&state, user.user_id).await?;
    queries::evaluate_budget_alerts(&state.db, i64::from(user.user_id), input).await
}

#[tauri::command]
pub async fn acknowledge_budget_alert(
    input: AcknowledgeBudgetAlertInput,
    state: State<'_, AppState>,
) -> AppResult<BudgetAlertEvent> {
    let user = require_session!(state);
    require_permission!(
        state,
        &user,
        crate::rbac::permissions::FIN_VIEW,
        PermissionScope::Global
    );
    queries::acknowledge_budget_alert(&state.db, i64::from(user.user_id), input).await
}

#[tauri::command]
pub async fn build_budget_report_pack(
    filter: BudgetReportPackFilter,
    state: State<'_, AppState>,
) -> AppResult<BudgetReportPack> {
    let user = require_session!(state);
    require_permission!(
        state,
        &user,
        crate::rbac::permissions::FIN_VIEW,
        PermissionScope::Global
    );
    queries::build_budget_report_pack(&state.db, filter).await
}

#[tauri::command]
pub async fn export_budget_report_pack(
    input: ExportBudgetReportPackInput,
    state: State<'_, AppState>,
) -> AppResult<BudgetReportPackExport> {
    let user = require_session!(state);
    require_fin_report(&state, user.user_id).await?;
    queries::export_budget_report_pack(&state.db, input).await
}

// ── Work-order cost flow (estimate, settlement), budget cockpit, periods, asset costs ──────────

#[tauri::command]
pub async fn get_wo_cost_view(
    work_order_id: i64,
    state: State<'_, AppState>,
) -> AppResult<crate::finance::settlement::WoCostView> {
    let user = require_session!(state);
    require_permission!(state, &user, crate::rbac::permissions::OT_VIEW, PermissionScope::Global);
    // Per-person lines carry names and pay rates: Finance only.
    let show_labor_lines = check_permission(
        &state.db,
        user.user_id,
        crate::rbac::permissions::FIN_VIEW,
        &PermissionScope::Global,
    )
    .await?;
    crate::finance::settlement::get_wo_cost_view(&state.db, work_order_id, show_labor_lines).await
}

#[tauri::command]
pub async fn upsert_wo_cost_estimate(
    input: crate::finance::wo_costing::UpsertWoCostEstimateInput,
    state: State<'_, AppState>,
) -> AppResult<crate::finance::wo_costing::WoCostEstimate> {
    let user = require_session!(state);
    require_permission!(state, &user, crate::rbac::permissions::OT_EDIT, PermissionScope::Global);
    // Choosing where the OT is charged is a posting decision: changing the cost-centre override
    // needs `fin.post`; planners keep editing the estimated amounts.
    let current_override = crate::finance::wo_costing::get_wo_cost_estimate(&state.db, input.work_order_id)
        .await?
        .and_then(|e| e.cost_center_id);
    if input.cost_center_id != current_override {
        require_fin_post(&state, user.user_id).await?;
    }
    crate::finance::wo_costing::upsert_wo_cost_estimate(&state.db, i64::from(user.user_id), input).await
}

#[tauri::command]
pub async fn list_wo_settlements(
    filter: crate::finance::settlement::WoSettlementFilter,
    state: State<'_, AppState>,
) -> AppResult<Vec<crate::finance::settlement::WoCostSettlement>> {
    let user = require_session!(state);
    require_permission!(
        state,
        &user,
        crate::rbac::permissions::FIN_VIEW,
        PermissionScope::Global
    );
    crate::finance::settlement::list_wo_settlements(&state.db, filter).await
}

#[tauri::command]
pub async fn retry_wo_settlement(
    settlement_id: i64,
    state: State<'_, AppState>,
) -> AppResult<crate::finance::settlement::WoCostSettlement> {
    let user = require_session!(state);
    require_fin_post(&state, user.user_id).await?;
    let txn = sea_orm::TransactionTrait::begin(&state.db).await?;
    let settlement =
        crate::finance::settlement::retry_pending_settlement(&txn, settlement_id, i64::from(user.user_id)).await?;
    txn.commit().await?;
    Ok(settlement)
}

/// What Finance's catch-up would do now (`finance::settlement::late_cost_summary`): the settled OTs
/// it books and those it leaves for later, shown next to it in the settlement worklist.
#[tauri::command]
pub async fn get_late_wo_cost_summary(
    state: State<'_, AppState>,
) -> AppResult<crate::finance::settlement::LateCostSummary> {
    let user = require_session!(state);
    require_permission!(
        state,
        &user,
        crate::rbac::permissions::FIN_VIEW,
        PermissionScope::Global
    );
    crate::finance::settlement::late_cost_summary(&state.db).await
}

/// Finance catch-up: books the cost documents that reached settled OTs after their settlement
/// (for instance receipts or movements brought by a sync), in the name of the user who runs it.
/// Refused until this PC has completed a sync since it started and applied what it received
/// (`finance::settlement::ensure_complete_copy_for_late_costs`); the OTs whose received cost
/// documents still wait here are left for a later catch-up. A pending settlement books nothing: its
/// OT's stored total is brought up to date. Returns how many OTs were booked, how many updated, and
/// how many settled OTs still wait because the budget of the year cannot take their late costs.
#[tauri::command]
pub async fn post_late_wo_costs(state: State<'_, AppState>) -> AppResult<crate::finance::settlement::LateCostCatchUp> {
    let user = require_session!(state);
    require_fin_post(&state, user.user_id).await?;
    let synced_since_start = state.sync_worker.synced_since_start();
    // Judged and booked in one transaction: no received row is applied between the check and the
    // booking.
    let txn = sea_orm::TransactionTrait::begin(&state.db).await?;
    let waits = crate::finance::settlement::ensure_complete_copy_for_late_costs(&txn, synced_since_start).await?;
    let done =
        crate::finance::settlement::post_all_late_costs_except(&txn, i64::from(user.user_id), &waits.work_orders)
            .await?;
    txn.commit().await?;
    Ok(done)
}

#[tauri::command]
pub async fn get_budget_cockpit(
    filter: crate::finance::cockpit::BudgetCockpitFilter,
    state: State<'_, AppState>,
) -> AppResult<crate::finance::cockpit::BudgetCockpit> {
    let user = require_session!(state);
    require_permission!(
        state,
        &user,
        crate::rbac::permissions::FIN_VIEW,
        PermissionScope::Global
    );
    crate::finance::cockpit::get_budget_cockpit(&state.db, filter).await
}

#[tauri::command]
pub async fn get_budget_cockpit_drilldown(
    filter: crate::finance::cockpit::BudgetCockpitDrilldownFilter,
    state: State<'_, AppState>,
) -> AppResult<crate::finance::cockpit::BudgetCockpitDrilldown> {
    let user = require_session!(state);
    require_permission!(
        state,
        &user,
        crate::rbac::permissions::FIN_VIEW,
        PermissionScope::Global
    );
    crate::finance::cockpit::get_budget_cockpit_drilldown(&state.db, filter).await
}

#[tauri::command]
pub async fn list_budget_periods(
    fiscal_year: i64,
    state: State<'_, AppState>,
) -> AppResult<Vec<crate::finance::periods::BudgetPeriod>> {
    let user = require_session!(state);
    require_permission!(
        state,
        &user,
        crate::rbac::permissions::FIN_VIEW,
        PermissionScope::Global
    );
    crate::finance::periods::list_budget_periods(&state.db, fiscal_year).await
}

/// Closing a month freezes its reported figures: approval right (`fin.approve` + step-up).
#[tauri::command]
pub async fn close_budget_period(
    input: crate::finance::periods::CloseBudgetPeriodInput,
    state: State<'_, AppState>,
) -> AppResult<Vec<crate::finance::periods::BudgetPeriod>> {
    let user = require_session!(state);
    require_fin_approve(&state, user.user_id).await?;
    crate::finance::periods::close_budget_period(&state.db, i64::from(user.user_id), input).await
}

/// Reopening a closed month changes reported figures: approval right (`fin.approve` + step-up).
#[tauri::command]
pub async fn reopen_budget_period(
    input: crate::finance::periods::ReopenBudgetPeriodInput,
    state: State<'_, AppState>,
) -> AppResult<Vec<crate::finance::periods::BudgetPeriod>> {
    let user = require_session!(state);
    require_fin_approve(&state, user.user_id).await?;
    crate::finance::periods::reopen_budget_period(&state.db, i64::from(user.user_id), input).await
}

#[tauri::command]
pub async fn list_asset_cost_history(
    filter: crate::finance::asset_costs::AssetCostFilter,
    state: State<'_, AppState>,
) -> AppResult<crate::finance::asset_costs::AssetCostHistory> {
    let user = require_session!(state);
    require_permission!(
        state,
        &user,
        crate::rbac::permissions::FIN_VIEW,
        PermissionScope::Global
    );
    crate::finance::asset_costs::list_asset_cost_history(&state.db, filter).await
}

/// Finance catalogs from the reference data (cost categories, variance reasons), readable by
/// anyone who sees budget or OT costs — maintaining them stays in Données de référence.
#[tauri::command]
pub async fn list_finance_catalogs(
    state: State<'_, AppState>,
) -> AppResult<crate::finance::reference_catalog::FinanceCatalogs> {
    let user = require_session!(state);
    let mut allowed = false;
    for permission in [crate::rbac::permissions::FIN_VIEW, crate::rbac::permissions::OT_VIEW] {
        if check_permission(&state.db, user.user_id, permission, &PermissionScope::Global).await? {
            allowed = true;
            break;
        }
    }
    if !allowed {
        return Err(AppError::PermissionDenied(
            "Required permission: fin.view or ot.view.".to_string(),
        ));
    }
    crate::finance::reference_catalog::list_finance_catalogs(&state.db).await
}
