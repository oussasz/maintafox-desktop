//! Reliability (RAMS) module IPC — fleet view, studies, life analysis, decision log.

use tauri::State;

use crate::auth::rbac::PermissionScope;
use crate::errors::AppResult;
use crate::rbac::permissions::{OT_CREATE, PM_EDIT, RAM_ANALYZE, RAM_MANAGE, RAM_VIEW};
use crate::reliability::sil::{evaluate_sif, SifInput, SifResult};
use crate::reliability::spares::{size_stock, SparesInput, SparesResult};
use crate::reliability::study::domain::{
    ApproverOption, AssetReliabilityFigures, CreateDecisionInput, CreateStudyInput, DecideDecisionInput, FleetView,
    FleetViewFilter, LifeAnalysis, LifeAnalysisRequest, LifeDiagnostics, ReliabilityStudy, ReviseDecisionInput,
    SaveStudyCostsInput, SetStudyRecordInput, StudyDataset, StudyDecision, UpdateStudyInput, DECISION_PM_INTERVAL,
};
use crate::reliability::study::report::StudyReport;
use crate::reliability::study::revision::{self, StudyRevision, StudyRevisionReport};
use crate::reliability::study::sif::{self, SaveStudySifInput};
use crate::reliability::study::{analysis, decisions, fleet_view, records, report, store};
use crate::state::AppState;
use crate::{require_permission, require_session};

#[tauri::command]
pub async fn get_reliability_fleet_view(filter: FleetViewFilter, state: State<'_, AppState>) -> AppResult<FleetView> {
    let user = require_session!(state);
    require_permission!(state, &user, RAM_VIEW, PermissionScope::Global);
    fleet_view::fleet_view(&state.db, filter).await
}

/// Failure figures of one equipment over a period (the RAMS calculation), for the asset record.
#[tauri::command]
pub async fn get_reliability_asset_figures(
    equipment_id: i64,
    period_start: String,
    period_end: String,
    state: State<'_, AppState>,
) -> AppResult<AssetReliabilityFigures> {
    let user = require_session!(state);
    require_permission!(state, &user, RAM_VIEW, PermissionScope::Global);
    fleet_view::asset_figures(&state.db, equipment_id, &period_start, &period_end).await
}

#[tauri::command]
pub async fn list_reliability_studies(
    include_archived: Option<bool>,
    state: State<'_, AppState>,
) -> AppResult<Vec<ReliabilityStudy>> {
    let user = require_session!(state);
    require_permission!(state, &user, RAM_VIEW, PermissionScope::Global);
    store::list_studies(&state.db, include_archived.unwrap_or(false)).await
}

#[tauri::command]
pub async fn create_reliability_study(
    input: CreateStudyInput,
    state: State<'_, AppState>,
) -> AppResult<ReliabilityStudy> {
    let user = require_session!(state);
    require_permission!(state, &user, RAM_ANALYZE, PermissionScope::Global);
    store::create_study(&state.db, input, i64::from(user.user_id)).await
}

#[tauri::command]
pub async fn update_reliability_study(
    input: UpdateStudyInput,
    state: State<'_, AppState>,
) -> AppResult<ReliabilityStudy> {
    let user = require_session!(state);
    require_permission!(state, &user, RAM_ANALYZE, PermissionScope::Global);
    store::update_study(&state.db, input).await
}

/// Cost inputs of the age-replacement model, optionally kept as the equipment class default.
#[tauri::command]
pub async fn save_reliability_study_costs(
    input: SaveStudyCostsInput,
    state: State<'_, AppState>,
) -> AppResult<ReliabilityStudy> {
    let user = require_session!(state);
    require_permission!(state, &user, RAM_ANALYZE, PermissionScope::Global);
    if input.save_as_class_default_for.is_some() {
        require_permission!(state, &user, RAM_MANAGE, PermissionScope::Global);
    }
    store::save_costs(&state.db, input, i64::from(user.user_id)).await
}

/// Step 1: failure and suspension records of the study with ages, choices and data checks.
#[tauri::command]
pub async fn get_reliability_study_dataset(study_id: i64, state: State<'_, AppState>) -> AppResult<StudyDataset> {
    let user = require_session!(state);
    require_permission!(state, &user, RAM_VIEW, PermissionScope::Global);
    Ok(records::build_dataset(&state.db, study_id).await?.dataset)
}

/// Include / exclude a record (with its reason) or take its failure instant from the request.
#[tauri::command]
pub async fn set_reliability_study_record(
    input: SetStudyRecordInput,
    state: State<'_, AppState>,
) -> AppResult<StudyDataset> {
    let user = require_session!(state);
    require_permission!(state, &user, RAM_ANALYZE, PermissionScope::Global);
    store::append_record_event(&state.db, &input, i64::from(user.user_id)).await?;
    Ok(records::build_dataset(&state.db, input.study_id).await?.dataset)
}

/// Step 2: Weibull fit with 90 % bounds, life metrics, plots and the replacement-interval costs.
#[tauri::command]
pub async fn get_reliability_study_life_analysis(
    input: LifeAnalysisRequest,
    state: State<'_, AppState>,
) -> AppResult<LifeAnalysis> {
    let user = require_session!(state);
    require_permission!(state, &user, RAM_VIEW, PermissionScope::Global);
    Ok(analysis::life_analysis(&state.db, input).await?.0)
}

/// Step 2 checks: goodness of fit, failure trend and the competing-modes sensitivity. Apart from
/// the analysis so the bootstrap is not rerun on every cost change.
#[tauri::command]
pub async fn get_reliability_study_life_diagnostics(
    study_id: i64,
    state: State<'_, AppState>,
) -> AppResult<LifeDiagnostics> {
    let user = require_session!(state);
    require_permission!(state, &user, RAM_VIEW, PermissionScope::Global);
    analysis::life_diagnostics(&state.db, study_id).await
}

/// The report of a study as it stands now (RAMS G2): settings, life analysis and diagnostics,
/// FMECA, RCM, system model, decisions, and the sections the data could not support.
#[tauri::command]
pub async fn get_reliability_study_report(study_id: i64, state: State<'_, AppState>) -> AppResult<StudyReport> {
    let user = require_session!(state);
    require_permission!(state, &user, RAM_VIEW, PermissionScope::Global);
    report::study_report(&state.db, study_id).await
}

/// Opens the next revision of a validated study as a draft (RAMS G1).
#[tauri::command]
pub async fn open_reliability_study_revision(
    study_id: i64,
    expected_row_version: i64,
    state: State<'_, AppState>,
) -> AppResult<ReliabilityStudy> {
    let user = require_session!(state);
    require_permission!(state, &user, RAM_MANAGE, PermissionScope::Global);
    store::open_next_revision(&state.db, study_id, expected_row_version).await
}

/// Validates the draft revision of a study: its report is frozen with its digest and the study is
/// refused edits until the next revision is opened (RAMS G1).
#[tauri::command]
pub async fn validate_reliability_study(
    study_id: i64,
    expected_row_version: i64,
    note: Option<String>,
    state: State<'_, AppState>,
) -> AppResult<StudyRevision> {
    let user = require_session!(state);
    require_permission!(state, &user, RAM_MANAGE, PermissionScope::Global);
    revision::validate_study(
        &state.db,
        study_id,
        expected_row_version,
        note.as_deref(),
        i64::from(user.user_id),
    )
    .await
}

/// Validated revisions of a study, latest first.
#[tauri::command]
pub async fn list_reliability_study_revisions(
    study_id: i64,
    state: State<'_, AppState>,
) -> AppResult<Vec<StudyRevision>> {
    let user = require_session!(state);
    require_permission!(state, &user, RAM_VIEW, PermissionScope::Global);
    revision::list_revisions(&state.db, study_id).await
}

/// One validated revision with its frozen report and the check of its digest.
#[tauri::command]
pub async fn get_reliability_study_revision(
    revision_id: i64,
    state: State<'_, AppState>,
) -> AppResult<StudyRevisionReport> {
    let user = require_session!(state);
    require_permission!(state, &user, RAM_VIEW, PermissionScope::Global);
    revision::get_revision(&state.db, revision_id).await
}

/// Whether the study's analysis is still the one a validated revision froze (`None` once the
/// study has moved to another revision).
#[tauri::command]
pub async fn check_reliability_study_revision(revision_id: i64, state: State<'_, AppState>) -> AppResult<Option<bool>> {
    let user = require_session!(state);
    require_permission!(state, &user, RAM_VIEW, PermissionScope::Global);
    revision::revision_matches_study(&state.db, revision_id).await
}

/// Spare-parts stock for a service level (Poisson demand over the lead time).
#[tauri::command]
pub async fn compute_reliability_spares(input: SparesInput, state: State<'_, AppState>) -> AppResult<SparesResult> {
    let user = require_session!(state);
    require_permission!(state, &user, RAM_VIEW, PermissionScope::Global);
    size_stock(&input)
}

/// PFDavg / PFH and SIL of a safety instrumented function (IEC 61508-6, exact and simplified).
#[tauri::command]
pub async fn compute_reliability_sif(input: SifInput, state: State<'_, AppState>) -> AppResult<SifResult> {
    let user = require_session!(state);
    require_permission!(state, &user, RAM_VIEW, PermissionScope::Global);
    // CPU-bound integration: off the async runtime.
    tokio::task::spawn_blocking(move || evaluate_sif(&input))
        .await
        .map_err(|e| crate::errors::AppError::Internal(anyhow::anyhow!("SIF calculation stopped: {e}")))?
}

#[tauri::command]
pub async fn list_reliability_study_decisions(
    study_id: i64,
    state: State<'_, AppState>,
) -> AppResult<Vec<StudyDecision>> {
    let user = require_session!(state);
    require_permission!(state, &user, RAM_VIEW, PermissionScope::Global);
    decisions::list_decisions(&state.db, study_id).await
}

/// People who can approve a reliability decision (`ram.manage`).
#[tauri::command]
pub async fn list_reliability_decision_approvers(state: State<'_, AppState>) -> AppResult<Vec<ApproverOption>> {
    let user = require_session!(state);
    require_permission!(state, &user, RAM_VIEW, PermissionScope::Global);
    decisions::list_approvers(&state.db).await
}

#[tauri::command]
pub async fn create_reliability_study_decision(
    input: CreateDecisionInput,
    state: State<'_, AppState>,
) -> AppResult<StudyDecision> {
    let user = require_session!(state);
    require_permission!(state, &user, RAM_ANALYZE, PermissionScope::Global);
    decisions::create_decision(&state.db, input, i64::from(user.user_id)).await
}

#[tauri::command]
pub async fn approve_reliability_study_decision(
    input: DecideDecisionInput,
    state: State<'_, AppState>,
) -> AppResult<StudyDecision> {
    let user = require_session!(state);
    require_permission!(state, &user, RAM_MANAGE, PermissionScope::Global);
    decisions::approve_decision(&state.db, input, i64::from(user.user_id)).await
}

/// Rejects a proposed decision (`ram.manage`, as its designated approver when one is named), or
/// withdraws it when the user proposed it: the proposer needs the right they proposed with
/// (`ram.analyze`) or `ram.manage`, whoever was designated (owner decision D10: a withdrawal
/// approves nothing).
#[tauri::command]
pub async fn reject_reliability_study_decision(
    input: DecideDecisionInput,
    state: State<'_, AppState>,
) -> AppResult<StudyDecision> {
    let user = require_session!(state);
    let actor = i64::from(user.user_id);
    let is_proposer = decisions::is_proposer(&state.db, input.decision_id, actor).await?;
    let holds_analyze = is_proposer
        && crate::auth::rbac::check_permission_cached(
            &state.db,
            &state.permission_cache,
            user.user_id,
            RAM_ANALYZE,
            &PermissionScope::Global,
        )
        .await?;
    if decisions::reject_right(is_proposer, holds_analyze) == RAM_ANALYZE {
        require_permission!(state, &user, RAM_ANALYZE, PermissionScope::Global);
    } else {
        require_permission!(state, &user, RAM_MANAGE, PermissionScope::Global);
    }
    decisions::reject_decision(&state.db, input, actor).await
}

/// Edits a proposed decision: its proposer records the corrected decision and the one it replaces
/// is withdrawn with the reason (a decision never changes once proposed). Same right as proposing
/// (`ram.analyze`); the proposer check is in `decisions::revise_decision`.
#[tauri::command]
pub async fn revise_reliability_study_decision(
    input: ReviseDecisionInput,
    state: State<'_, AppState>,
) -> AppResult<StudyDecision> {
    let user = require_session!(state);
    require_permission!(state, &user, RAM_ANALYZE, PermissionScope::Global);
    decisions::revise_decision(&state.db, input, i64::from(user.user_id)).await
}

/// Create the PM plan draft version or the work order of an approved decision.
#[tauri::command]
pub async fn apply_reliability_study_decision(
    input: DecideDecisionInput,
    state: State<'_, AppState>,
) -> AppResult<StudyDecision> {
    let user = require_session!(state);
    require_permission!(state, &user, RAM_MANAGE, PermissionScope::Global);
    let current = decisions::get_decision(&state.db, input.decision_id).await?;
    if current.action_kind == DECISION_PM_INTERVAL {
        require_permission!(state, &user, PM_EDIT, PermissionScope::Global);
    } else {
        require_permission!(state, &user, OT_CREATE, PermissionScope::Global);
    }
    decisions::apply_decision(&state.db, input, i64::from(user.user_id)).await
}

// ── Part B: FMECA, RCM, system model, advanced tools, data quality ────────────────────────────

use crate::reliability::study::advanced::{
    EventTreeInput, EventTreeResult, MarkovInput, MarkovResult, SimulationInput, SimulationResult,
};
use crate::reliability::study::availability::{
    MarkovModelResult, MarkovModelSpec, PetriModelSpec, PetriResult, SaveAvailabilityModelsInput,
};
use crate::reliability::study::data_quality::{DataQualityFilter, DataQualityView};
use crate::reliability::study::fmeca::{FmecaWorksheet, SaveFmecaItemInput};
use crate::reliability::study::rcm::{RcmWorksheet, SaveRcmInput};
use crate::reliability::study::scales::RatingScales;
use crate::reliability::study::system_model::{
    EvaluateFtInput, EvaluateRbdInput, FtResult, RbdResult, SaveSystemModelInput, SystemModel,
};
use crate::reliability::study::{advanced, availability, data_quality, fmeca, rcm, scales, system_model};

fn tool_disabled() -> crate::errors::AppError {
    crate::errors::AppError::ValidationFailed(vec![
        "GATE_REL_ADVANCED_TOOL_DISABLED: Advanced reliability tools are disabled.".into(),
    ])
}

/// Step 3: FMECA worksheet with occurrence proposals and the criticality matrix (no write).
#[tauri::command]
pub async fn get_reliability_study_fmeca(study_id: i64, state: State<'_, AppState>) -> AppResult<FmecaWorksheet> {
    let user = require_session!(state);
    require_permission!(state, &user, RAM_VIEW, PermissionScope::Global);
    fmeca::get_worksheet(&state.db, study_id).await
}

#[tauri::command]
pub async fn save_reliability_study_fmeca_item(
    input: SaveFmecaItemInput,
    state: State<'_, AppState>,
) -> AppResult<FmecaWorksheet> {
    let user = require_session!(state);
    require_permission!(state, &user, RAM_ANALYZE, PermissionScope::Global);
    fmeca::save_item(&state.db, input, user.user_id).await
}

#[tauri::command]
pub async fn delete_reliability_study_fmeca_item(
    study_id: i64,
    item_id: i64,
    state: State<'_, AppState>,
) -> AppResult<FmecaWorksheet> {
    let user = require_session!(state);
    require_permission!(state, &user, RAM_ANALYZE, PermissionScope::Global);
    fmeca::delete_item(&state.db, study_id, item_id).await
}

#[tauri::command]
pub async fn get_reliability_rating_scales(state: State<'_, AppState>) -> AppResult<RatingScales> {
    let user = require_session!(state);
    require_permission!(state, &user, RAM_VIEW, PermissionScope::Global);
    scales::load_scales(&state.db).await
}

/// Plant FMECA rating grids (severity / occurrence / detection, matrix zones).
#[tauri::command]
pub async fn save_reliability_rating_scales(
    scales: RatingScales,
    state: State<'_, AppState>,
) -> AppResult<RatingScales> {
    let user = require_session!(state);
    require_permission!(state, &user, RAM_MANAGE, PermissionScope::Global);
    scales::save_scales(&state.db, &scales, user.user_id).await
}

/// Step 4: RCM rows with pre-filled answers and their basis (no write).
#[tauri::command]
pub async fn get_reliability_study_rcm(study_id: i64, state: State<'_, AppState>) -> AppResult<RcmWorksheet> {
    let user = require_session!(state);
    require_permission!(state, &user, RAM_VIEW, PermissionScope::Global);
    rcm::get_worksheet(&state.db, study_id).await
}

#[tauri::command]
pub async fn save_reliability_study_rcm_decision(
    input: SaveRcmInput,
    state: State<'_, AppState>,
) -> AppResult<RcmWorksheet> {
    let user = require_session!(state);
    require_permission!(state, &user, RAM_ANALYZE, PermissionScope::Global);
    rcm::save_decision(&state.db, input, user.user_id).await
}

/// Step 5: saved RBD / fault tree of the study and the values its sources can use (no write).
#[tauri::command]
pub async fn get_reliability_study_system_model(study_id: i64, state: State<'_, AppState>) -> AppResult<SystemModel> {
    let user = require_session!(state);
    require_permission!(state, &user, RAM_VIEW, PermissionScope::Global);
    system_model::get_system_model(&state.db, study_id).await
}

#[tauri::command]
pub async fn evaluate_reliability_study_rbd(
    input: EvaluateRbdInput,
    state: State<'_, AppState>,
) -> AppResult<RbdResult> {
    let user = require_session!(state);
    require_permission!(state, &user, RAM_VIEW, PermissionScope::Global);
    system_model::evaluate_rbd_for_study(&state.db, input).await
}

#[tauri::command]
pub async fn evaluate_reliability_study_fault_tree(
    input: EvaluateFtInput,
    state: State<'_, AppState>,
) -> AppResult<FtResult> {
    let user = require_session!(state);
    require_permission!(state, &user, RAM_VIEW, PermissionScope::Global);
    system_model::evaluate_ft_for_study(&state.db, input).await
}

#[tauri::command]
pub async fn save_reliability_study_system_model(
    input: SaveSystemModelInput,
    state: State<'_, AppState>,
) -> AppResult<SystemModel> {
    let user = require_session!(state);
    require_permission!(state, &user, RAM_ANALYZE, PermissionScope::Global);
    system_model::save_system_model(&state.db, input, i64::from(user.user_id)).await
}

/// Markov steady state of a repairable system (states and rates typed in a table).
#[tauri::command]
pub async fn evaluate_reliability_markov(input: MarkovInput, state: State<'_, AppState>) -> AppResult<MarkovResult> {
    let user = require_session!(state);
    require_permission!(state, &user, RAM_VIEW, PermissionScope::Global);
    let flags = crate::reliability::markov_mc::guardrails::load_guardrails(&state.db).await?;
    if !flags.markov_enabled {
        return Err(tool_disabled());
    }
    advanced::evaluate_markov(&input, flags.markov_max_states.max(2) as usize)
}

#[tauri::command]
pub async fn evaluate_reliability_event_tree(
    input: EventTreeInput,
    state: State<'_, AppState>,
) -> AppResult<EventTreeResult> {
    let user = require_session!(state);
    require_permission!(state, &user, RAM_VIEW, PermissionScope::Global);
    advanced::evaluate_event_tree(&input)
}

/// Monte Carlo simulation of the study block diagram over the mission.
#[tauri::command]
pub async fn simulate_reliability_study_system(
    input: SimulationInput,
    state: State<'_, AppState>,
) -> AppResult<SimulationResult> {
    let user = require_session!(state);
    require_permission!(state, &user, RAM_VIEW, PermissionScope::Global);
    let flags = crate::reliability::markov_mc::guardrails::load_guardrails(&state.db).await?;
    if !flags.monte_carlo_enabled {
        return Err(tool_disabled());
    }
    let study = store::get_study(&state.db, input.study_id).await?;
    let (data, _) = system_model::load_source_data(&state.db, &study).await?;
    let max_trials = flags.mc_max_trials.max(1);
    // CPU-bound: off the async runtime.
    tokio::task::spawn_blocking(move || advanced::simulate(&input, &data, max_trials))
        .await
        .map_err(|e| crate::errors::AppError::SyncError(format!("simulation task: {e}")))?
}

/// Markov availability model of an architecture (or a typed chain), computed without writing.
#[tauri::command]
pub async fn evaluate_reliability_availability_markov(
    input: MarkovModelSpec,
    state: State<'_, AppState>,
) -> AppResult<MarkovModelResult> {
    let user = require_session!(state);
    require_permission!(state, &user, RAM_VIEW, PermissionScope::Global);
    let flags = crate::reliability::markov_mc::guardrails::load_guardrails(&state.db).await?;
    if !flags.markov_enabled {
        return Err(tool_disabled());
    }
    availability::evaluate_markov_model_spec(&input, flags.markov_max_states.max(2) as usize)
}

/// Redundancy simulation (stochastic Petri net) of an architecture, computed without writing.
#[tauri::command]
pub async fn simulate_reliability_redundancy(
    input: PetriModelSpec,
    state: State<'_, AppState>,
) -> AppResult<PetriResult> {
    let user = require_session!(state);
    require_permission!(state, &user, RAM_VIEW, PermissionScope::Global);
    let flags = crate::reliability::markov_mc::guardrails::load_guardrails(&state.db).await?;
    if !flags.monte_carlo_enabled {
        return Err(tool_disabled());
    }
    let max_trials = flags.mc_max_trials.max(1);
    // CPU-bound: off the async runtime.
    tokio::task::spawn_blocking(move || availability::simulate_petri(&input, max_trials))
        .await
        .map_err(|e| crate::errors::AppError::SyncError(format!("simulation task: {e}")))?
}

/// Saves the Markov and / or Petri model with the study (inputs, seed, results and the values
/// they came from), or takes one off it.
#[tauri::command]
pub async fn save_reliability_study_availability_models(
    input: SaveAvailabilityModelsInput,
    state: State<'_, AppState>,
) -> AppResult<SystemModel> {
    let user = require_session!(state);
    require_permission!(state, &user, RAM_ANALYZE, PermissionScope::Global);
    availability::save_availability_models(&state.db, input, i64::from(user.user_id)).await
}

/// Computes the safety instrumented function and saves it with the study (inputs and result), or
/// takes it off (`sif` absent).
#[tauri::command]
pub async fn save_reliability_study_sif(
    input: SaveStudySifInput,
    state: State<'_, AppState>,
) -> AppResult<SystemModel> {
    let user = require_session!(state);
    require_permission!(state, &user, RAM_ANALYZE, PermissionScope::Global);
    sif::save_study_sif(&state.db, input).await
}

/// Data-quality worklist of the reliability module.
#[tauri::command]
pub async fn get_reliability_data_quality(
    filter: DataQualityFilter,
    state: State<'_, AppState>,
) -> AppResult<DataQualityView> {
    let user = require_session!(state);
    require_permission!(state, &user, RAM_VIEW, PermissionScope::Global);
    data_quality::data_quality(&state.db, &filter, user.user_id).await
}
