//! WO IPC commands.
//!
//! Phase 2 – Sub-phase 05 – File 01 Sprint S2 + File 02 Sprint S2 + File 03 Sprint S2.
//!
//! Permission gates:
//!   ot.view    — list, get, list_labor, list_tasks, list_wo_parts, list_delay_segments,
//!                list_downtime_segments, get_cost_summary, list_wo_attachments,
//!                get_cost_posting_hook, get_wo_analytics_snapshot, get_wo_stats
//!   ot.create  — create work order
//!   ot.edit    — update draft, cancel, plan, assign, start, pause, resume, hold,
//!                complete_mechanically, add_labor, close_labor, correct_labor, add_part,
//!                record_part_usage, confirm_no_parts, add_task, complete_task,
//!                open_downtime, close_downtime, save_failure_detail, save_verification,
//!                close_wo, upload_wo_attachment, update_service_cost
//!   ot.admin   — reopen_wo, delete_wo_attachment
//!   ot.create + ot.edit (+ ot.emergency_assign to assign someone else) — start_depannage_wo
//!   ot.edit    — set_wo_breakdown_at, join_wo (own labour only; the joiner is not an execution actor)
//!   ot.approve — validate_depannage_wo (never by the dépannage's starter)
//!   ot.view    — get_depannage_times
//!   session    — list_refused_wo_changes, mark_refused_wo_change_read (the signed-in person's own only)
//!
//! Site scope (step 6, `docs/SITE_SCOPED_ROLES.md`): every work order is checked at its org node
//! `work_orders.entity_id` (`wo::access`), with the same permission as before; what belongs to a
//! work order (labour, parts, tasks, tools, downtime, attachments) at its work order's node. The
//! list, the statistics, the backlog heatmap and the audit log are limited in SQL to where the
//! user holds the right; the list says how many work orders it leaves out and why. A plant-wide
//! role sees and acts everywhere, as before. The actor of an action is always the signed-in
//! user. Reference catalogs (types, statuses, urgency) and the people pickers stay plant-wide.

use tauri::State;

use crate::auth::rbac::PermissionScope;
use crate::auth::scope::{AccessScope, Anchor};
use crate::errors::{AppError, AppResult};
use crate::state::AppState;
use crate::wo::types;
use crate::wo::{
    access, analytics, attachments, audit, closeout, costs, delay, depannage, execution, execution_actor, labor, parts,
    queries, refused_start, stats, statuses, tasks,
};
use crate::{require_permission, require_session};

use sea_orm::{ConnectionTrait, DbBackend, Statement};
use tauri::Manager;

// ═══════════════════════════════════════════════════════════════════════════════
// Site-scope checks shared by the commands (`wo::access`)
// ═══════════════════════════════════════════════════════════════════════════════

/// Where the user holds `permission` (held nowhere: refused as before); filters lists and figures.
async fn require_anywhere(state: &AppState, user_id: i32, permission: &str) -> AppResult<AccessScope> {
    access::require_anywhere(&state.db, &state.permission_cache, user_id, permission).await
}

/// `permission` on the work order `wo_id` (held nowhere: refused as before; no such work order:
/// not found; else checked at its org node).
async fn require_on_wo(state: &AppState, user_id: i32, permission: &str, wo_id: i64) -> AppResult<Anchor> {
    access::require_on_wo(&state.db, &state.permission_cache, user_id, permission, wo_id).await
}

/// `permission` for the reads of what belongs to the work order `wo_id` (a work order that no
/// longer exists has no site: plant-wide users only, who read what is left of it as before).
async fn require_on_wo_records(state: &AppState, user_id: i32, permission: &str, wo_id: i64) -> AppResult<()> {
    access::require_on_wo_records(&state.db, &state.permission_cache, user_id, permission, wo_id).await
}

/// `permission` on the work order a labour entry, part line, task, tool, downtime segment or
/// attachment belongs to (no such record: not found).
async fn require_on_child(
    state: &AppState,
    user_id: i32,
    permission: &str,
    child: access::WoChild,
    id: i64,
) -> AppResult<()> {
    access::require_on_child(&state.db, &state.permission_cache, user_id, permission, child, id).await
}

/// An execution action (close-out details, completion, close, cancel): `permission` on the work
/// order as before, then the execution-actor rule (`wo::execution_actor`), which only narrows.
async fn require_execution_on_wo(state: &AppState, user_id: i32, permission: &str, wo_id: i64) -> AppResult<()> {
    execution_actor::require_execution_on_wo(&state.db, &state.permission_cache, user_id, permission, wo_id).await
}

/// An execution action on a record of the work order (task result, part or tool use, downtime):
/// `permission` on its work order, then the actor rule.
async fn require_execution_on_child(
    state: &AppState,
    user_id: i32,
    permission: &str,
    child: access::WoChild,
    id: i64,
) -> AppResult<()> {
    execution_actor::require_execution_on_child(&state.db, &state.permission_cache, user_id, permission, child, id)
        .await
}

/// `permission` on the work order, and at the new equipment's node when the equipment changes.
async fn require_equipment_change(
    state: &AppState,
    user_id: i32,
    permission: &str,
    wo_id: i64,
    new_equipment_id: Option<i64>,
) -> AppResult<()> {
    access::require_equipment_change(
        &state.db,
        &state.permission_cache,
        user_id,
        permission,
        wo_id,
        new_equipment_id,
    )
    .await
}

/// The reference catalogs of the work-order screens (types, statuses) are plant-wide objects any
/// work-order user reads: `ref.view` plant-wide, or `ot.view` / `ot.create` held anywhere (a
/// site-only user reads them too). Refused as before otherwise.
async fn require_wo_catalog_read(state: &AppState, user_id: i32) -> AppResult<()> {
    let has_ref_view = crate::auth::rbac::check_permission(
        &state.db,
        user_id,
        crate::rbac::permissions::REF_VIEW,
        &PermissionScope::Global,
    )
    .await?;
    if has_ref_view {
        return Ok(());
    }
    if access::holds_anywhere(
        &state.db,
        &state.permission_cache,
        user_id,
        crate::rbac::permissions::OT_VIEW,
    )
    .await?
    {
        return Ok(());
    }
    require_anywhere(state, user_id, crate::rbac::permissions::OT_CREATE)
        .await
        .map(|_| ())
}

// ═══════════════════════════════════════════════════════════════════════════════
// A) list_wo — requires ot.view
// ═══════════════════════════════════════════════════════════════════════════════

#[tauri::command]
pub async fn list_wo(filter: queries::WoListFilter, state: State<'_, AppState>) -> AppResult<queries::WoListPage> {
    let user = require_session!(state);
    let scope = require_anywhere(&state, user.user_id, crate::rbac::permissions::OT_VIEW).await?;
    // Where the user holds ot.view, in SQL before paging; the page counts what it leaves out.
    queries::list_work_orders_in_scope(&state.db, filter, &scope).await
}

/// Work orders and requests open on retired equipment, crossed in sync ("équipement déclassé — à
/// revoir", AU-73b, `wo::retired_equipment_review`): requires ot.view; the work orders where the
/// user holds ot.view, the requests where they hold di.view (none without it). With
/// `requests_only` (the Requests page, AU-112) it requires di.view instead and lists the requests
/// only, so a reviewer without ot.view reaches them. Read only: they are settled by the existing
/// actions (cancel, reject, return to service).
#[tauri::command]
pub async fn list_retired_equipment_reviews(
    include_closed: bool,
    requests_only: Option<bool>,
    state: State<'_, AppState>,
) -> AppResult<crate::wo::retired_equipment_review::RetiredEquipmentReviewList> {
    let user = require_session!(state);
    if requests_only.unwrap_or(false) {
        let di_scope = crate::di::access::require_anywhere(
            &state.db,
            &state.permission_cache,
            user.user_id,
            crate::rbac::permissions::DI_VIEW,
        )
        .await?;
        let no_work_orders = AccessScope::Subtrees(Default::default());
        return crate::wo::retired_equipment_review::list_reviews(
            &state.db,
            &no_work_orders,
            &di_scope,
            include_closed,
        )
        .await;
    }
    let wo_scope = require_anywhere(&state, user.user_id, crate::rbac::permissions::OT_VIEW).await?;
    let di_scope = if access::holds_anywhere(
        &state.db,
        &state.permission_cache,
        user.user_id,
        crate::rbac::permissions::DI_VIEW,
    )
    .await?
    {
        crate::di::access::require_anywhere(
            &state.db,
            &state.permission_cache,
            user.user_id,
            crate::rbac::permissions::DI_VIEW,
        )
        .await?
    } else {
        AccessScope::Subtrees(Default::default())
    };
    crate::wo::retired_equipment_review::list_reviews(&state.db, &wo_scope, &di_scope, include_closed).await
}

// ═══════════════════════════════════════════════════════════════════════════════
// B) get_wo — requires ot.view
// ═══════════════════════════════════════════════════════════════════════════════

#[tauri::command]
pub async fn get_wo(id: i64, state: State<'_, AppState>) -> AppResult<queries::WoGetResponse> {
    let user = require_session!(state);
    let scope = require_anywhere(&state, user.user_id, crate::rbac::permissions::OT_VIEW).await?;

    let mut wo = queries::get_work_order(&state.db, id)
        .await?
        .ok_or_else(|| AppError::NotFound {
            entity: "WorkOrder".into(),
            id: id.to_string(),
        })?;
    crate::auth::scope::check_anchor(
        &state.db,
        &scope,
        crate::rbac::permissions::OT_VIEW,
        Anchor::of(wo.entity_id),
    )
    .await?;
    // Every permit type the plant's rules require of it, each live, missing or cleared (judged as the
    // start gate judges it; CMMS Advisor 2026-11-04).
    wo.required_permits = crate::permit::wo_gate::required_permit_views(&state.db, id).await?;
    wo.paper_permit = crate::permit::paper::paper_permit_view(&state.db, id).await?;

    let transitions = queries::get_wo_transition_log(&state.db, id).await?;
    // Read after the work order: a coding saved in between moved the version, so the next
    // version-checked save is refused instead of overwriting it.
    let failure_detail = closeout::get_failure_details(&state.db, id).await?.into_iter().next();

    Ok(queries::WoGetResponse {
        wo,
        transitions,
        failure_detail,
    })
}

/// Whether the signed-in user carries out this work order (its assignee, a member of its team,
/// its planner, or an `ot.approve` holder at its site), and else why not: the screens grey the
/// execution actions with that reason (`wo::execution_actor`). Read with `ot.view` on the work order.
#[tauri::command]
pub async fn get_wo_execution_standing(
    wo_id: i64,
    state: State<'_, AppState>,
) -> AppResult<execution_actor::ExecutionStanding> {
    let user = require_session!(state);
    require_on_wo(&state, user.user_id, crate::rbac::permissions::OT_VIEW, wo_id).await?;
    execution_actor::standing_of(&state.db, &state.permission_cache, user.user_id, wo_id).await
}

/// The starts, resumes, pauses and finishes of the signed-in person that the server did not accept, with what
/// only this phone holds of them (`wo::refused_start`). Session only: their own changes, and they are
/// told to stop working also when the order, or their right to see it, was taken from them.
#[tauri::command]
pub async fn list_refused_wo_changes(state: State<'_, AppState>) -> AppResult<Vec<refused_start::RefusedChange>> {
    let user = require_session!(state);
    let map = crate::auth::scope::access_map_cached(&state.db, &state.permission_cache, user.user_id).await?;
    refused_start::notices_of(&state.db, &map, i64::from(user.user_id)).await
}

/// "Understood" on one of them: read, nothing else changes. Session only: their own.
#[tauri::command]
pub async fn mark_refused_wo_change_read(id: i64, state: State<'_, AppState>) -> AppResult<()> {
    let user = require_session!(state);
    let map = crate::auth::scope::access_map_cached(&state.db, &state.permission_cache, user.user_id).await?;
    refused_start::mark_read(&state.db, &map, i64::from(user.user_id), id).await
}

// ═══════════════════════════════════════════════════════════════════════════════
// C) create_wo — requires ot.create
// ═══════════════════════════════════════════════════════════════════════════════

#[tauri::command]
pub async fn create_wo(
    input: crate::wo::domain::WoCreateInput,
    state: State<'_, AppState>,
) -> AppResult<crate::wo::domain::WorkOrder> {
    create_wo_impl(state.inner(), input).await
}

/// The command body, callable with an `AppState` (command-level tests, L5-08).
pub(crate) async fn create_wo_impl(
    state: &AppState,
    mut input: crate::wo::domain::WoCreateInput,
) -> AppResult<crate::wo::domain::WorkOrder> {
    let user = require_session!(state);
    // The creator (requester of record) is the signed-in user, never an id sent by the screen.
    input.creator_id = i64::from(user.user_id);
    // Rule §2.6: ot.create at the new work order's org node (the node given, else its equipment's
    // installed node — as the create derives it) and at the equipment's node when that is
    // another one. No derivable node: plant-wide users only (the create then refuses it for
    // everyone, as before).
    access::require_create_at(
        &state.db,
        &state.permission_cache,
        user.user_id,
        input.entity_id,
        input.equipment_id,
    )
    .await?;
    // Naming the planner needs ot.approve or plan.confirm at the new work order's site (CMMS
    // Advisor 2026-11-06): refused, never dropped silently.
    execution_actor::require_people_on_create(
        &state.db,
        &state.permission_cache,
        user.user_id,
        input.entity_id,
        input.equipment_id,
        input.planner_id,
    )
    .await?;

    crate::inspection::routing::refuse_finding_outside_routing(input.source_inspection_anomaly_id)?;

    // ── Validate required fields ─────────────────────────────────────────
    let mut errors: Vec<String> = Vec::new();

    if input.title.trim().is_empty() {
        errors.push("GATE_WO_TITLE_REQUIRED: Le titre est obligatoire.".into());
    }

    // Validate type_code resolves
    match types::resolve_work_order_type_id_by_code(&state.db, &input.type_code).await {
        Ok(_) => {}
        Err(AppError::ValidationFailed(mut errs)) => errors.append(&mut errs),
        Err(e) => return Err(e),
    }

    // Validate source_di_id resolves if provided; linking a request needs the request view right
    // at the request's site (no work order tied to another site's request).
    if let Some(di_id) = input.source_di_id {
        let di_row = state
            .db
            .query_one(Statement::from_sql_and_values(
                DbBackend::Sqlite,
                "SELECT org_node_id FROM intervention_requests WHERE id = ?",
                [di_id.into()],
            ))
            .await?;
        match di_row {
            None => errors.push(format!(
                "GATE_WO_SOURCE_DI_NOT_FOUND:source_di_id={di_id}: DI introuvable (source_di_id={di_id})."
            )),
            Some(row) => {
                let di_node: Option<i64> = row.try_get("", "org_node_id")?;
                crate::auth::scope::require_at(
                    &state.db,
                    &state.permission_cache,
                    user.user_id,
                    crate::rbac::permissions::DI_VIEW,
                    crate::auth::scope::Anchor::of(di_node),
                )
                .await?;
            }
        }
    }
    // A cause diagram belongs to its equipment's site.
    if let Some(did) = input.source_ram_ishikawa_diagram_id {
        let node = state
            .db
            .query_one(Statement::from_sql_and_values(
                DbBackend::Sqlite,
                "SELECT e.installed_at_node_id AS node FROM ram_ishikawa_diagrams d \
                   LEFT JOIN equipment e ON e.id = d.equipment_id WHERE d.id = ?",
                [did.into()],
            ))
            .await?
            .map(|row| row.try_get::<Option<i64>>("", "node"))
            .transpose()?
            .flatten();
        crate::auth::scope::require_at(
            &state.db,
            &state.permission_cache,
            user.user_id,
            crate::rbac::permissions::OT_CREATE,
            crate::auth::scope::Anchor::of(node),
        )
        .await?;
    }

    if !errors.is_empty() {
        return Err(AppError::ValidationFailed(errors));
    }

    let wo = queries::create_work_order(&state.db, input).await?;
    audit::record_wo_change_event(
        &state.db,
        audit::WoAuditInput {
            wo_id: Some(wo.id),
            action: "created".into(),
            actor_id: Some(i64::from(user.user_id)),
            summary: Some("Work order created".into()),
            details_json: None,
            requires_step_up: false,
            apply_result: "applied".into(),
        },
    )
    .await;
    Ok(wo)
}

#[tauri::command]
pub async fn list_work_order_types(state: State<'_, AppState>) -> AppResult<Vec<types::WorkOrderTypeOption>> {
    let user = require_session!(state);
    require_wo_catalog_read(&state, user.user_id).await?;
    types::list_work_order_types(&state.db).await
}

/// OT types without a maintenance nature, with how many work orders use each (they count in no
/// work mix). Same reading rights as the OT type list.
#[tauri::command]
pub async fn list_work_order_types_to_review(
    state: State<'_, AppState>,
) -> AppResult<Vec<types::WorkOrderTypeToReview>> {
    let user = require_session!(state);
    let has_ref_view = crate::auth::rbac::check_permission(
        &state.db,
        user.user_id,
        crate::rbac::permissions::REF_VIEW,
        &PermissionScope::Global,
    )
    .await?;
    if !has_ref_view {
        require_permission!(state, &user, crate::rbac::permissions::OT_VIEW, PermissionScope::Global);
    }
    types::list_types_without_nature(&state.db).await
}

/// Give a plant's own OT type without a nature its maintenance nature (reference-data manage
/// right, reason, audited).
#[tauri::command]
pub async fn set_work_order_type_nature(
    input: types::SetWorkOrderTypeNatureInput,
    state: State<'_, AppState>,
) -> AppResult<types::WorkOrderTypeOption> {
    let user = require_session!(state);
    require_permission!(
        state,
        &user,
        crate::rbac::permissions::REF_MANAGE,
        PermissionScope::Global
    );
    types::set_work_order_type_nature(&state.db, input, i64::from(user.user_id)).await
}

/// The shift windows a work order can be planned on: its assigned team's — or `team_id`'s, the
/// team being assigned — Classes horaires at `planned_start` (local `YYYY-MM-DDTHH:MM` as typed,
/// or a stored instant; default: its planned start). Empty, with the reason, when there is no
/// team or no date, or nobody of the team works then.
#[tauri::command]
pub async fn list_wo_shift_options(
    wo_id: i64,
    planned_start: Option<String>,
    team_id: Option<i64>,
    state: State<'_, AppState>,
) -> AppResult<crate::wo::shifts::WoShiftOptions> {
    let user = require_session!(state);
    require_on_wo_records(&state, user.user_id, crate::rbac::permissions::OT_VIEW, wo_id).await?;
    crate::wo::shifts::list_wo_shift_options(&state.db, wo_id, planned_start.as_deref(), team_id).await
}

/// The plant's OT sub-types (`WORK.ORDER_SUBTYPES`), each with the maintenance nature it belongs to.
#[tauri::command]
pub async fn list_work_order_subtypes(state: State<'_, AppState>) -> AppResult<Vec<types::WorkOrderSubtypeOption>> {
    let _user = require_session!(state);
    types::list_work_order_subtypes(&state.db).await
}

/// The shared DI / OT urgency scale (`WORK.URGENCY`), most urgent first, with the plant's
/// labels and target times. Read by the request and work-order forms, lists and SLA screens.
#[tauri::command]
pub async fn list_urgency_levels(
    state: State<'_, AppState>,
) -> AppResult<Vec<crate::reference::urgency_scale::UrgencyLevel>> {
    let _user = require_session!(state);
    crate::reference::urgency_scale::list_urgency_levels(&state.db).await
}

/// Saves the company attributes of one urgency level (labels FR/EN and target times). The
/// levels themselves are fixed by Maintafox.
#[tauri::command]
pub async fn update_urgency_level(
    code: String,
    input: crate::reference::urgency_scale::UpdateUrgencyLevelInput,
    state: State<'_, AppState>,
) -> AppResult<crate::reference::urgency_scale::UrgencyLevel> {
    let user = require_session!(state);
    require_permission!(
        state,
        &user,
        crate::rbac::permissions::REF_MANAGE,
        PermissionScope::Global
    );
    crate::reference::audience::assert_module_catalog_editable(
        crate::reference::audience::MODULE_CATALOG_URGENCY_SCALE,
    )?;
    crate::reference::urgency_scale::update_urgency_level(&state.db, &code, input).await
}

#[tauri::command]
pub async fn list_work_order_statuses(state: State<'_, AppState>) -> AppResult<Vec<statuses::WorkOrderStatusOption>> {
    let user = require_session!(state);
    require_wo_catalog_read(&state, user.user_id).await?;
    statuses::list_work_order_statuses(&state.db).await
}

#[tauri::command]
pub async fn update_work_order_status(
    id: i64,
    input: statuses::UpdateWorkOrderStatusInput,
    state: State<'_, AppState>,
) -> AppResult<statuses::WorkOrderStatusOption> {
    let user = require_session!(state);
    require_permission!(
        state,
        &user,
        crate::rbac::permissions::REF_MANAGE,
        PermissionScope::Global
    );
    crate::reference::audience::assert_module_catalog_editable(
        crate::reference::audience::MODULE_CATALOG_WORK_ORDER_STATUSES,
    )?;
    statuses::update_work_order_status(&state.db, id, input).await
}

// ═══════════════════════════════════════════════════════════════════════════════
// D) update_wo_draft — requires ot.edit
// ═══════════════════════════════════════════════════════════════════════════════

#[tauri::command]
pub async fn update_wo_draft(
    input: crate::wo::domain::WoDraftUpdateInput,
    state: State<'_, AppState>,
) -> AppResult<crate::wo::domain::WorkOrder> {
    let user = require_session!(state);
    // At the work order's site, and at the new equipment's site when the equipment changes
    // (rule §2.7; the order's own node is not changed by a draft edit).
    require_equipment_change(
        &state,
        user.user_id,
        crate::rbac::permissions::OT_EDIT,
        input.id,
        input.equipment_id,
    )
    .await?;
    // L1-35: only its execution actors (assignee, team, planner, `ot.approve`) or its creator edit a draft.
    execution_actor::require_draft_edit(
        &state.db,
        &state.permission_cache,
        user.user_id,
        crate::rbac::permissions::OT_EDIT,
        input.id,
    )
    .await?;
    let before = queries::get_work_order(&state.db, input.id).await?;
    let expected = input.expected_row_version;
    let wo = queries::update_wo_draft_fields(&state.db, input, Some(i64::from(user.user_id))).await?;
    // Every change of a draft's equipment is recorded (who, when, old and new equipment), and
    // whether the order moved with it to another location (org node).
    // Any other edit is recorded as "updated" with the fields it changed (old → new values).
    let equipment_changed = before.as_ref().is_some_and(|b| b.equipment_id != wo.equipment_id);
    if let Some(before) = before.as_ref().filter(|_| equipment_changed) {
        let moved = before.entity_id != wo.entity_id;
        audit::record_wo_change_with_diff(
            &state.db,
            audit::WoAuditInput {
                wo_id: Some(wo.id),
                action: if moved { "site_moved" } else { "equipment_changed" }.into(),
                actor_id: Some(i64::from(user.user_id)),
                summary: Some(
                    if moved {
                        "Draft moved with its new equipment to another location"
                    } else {
                        "Draft equipment changed (same location)"
                    }
                    .into(),
                ),
                details_json: Some(
                    serde_json::json!({
                        "old_entity_id": before.entity_id,
                        "new_entity_id": wo.entity_id,
                        "old_equipment_id": before.equipment_id,
                        "new_equipment_id": wo.equipment_id,
                    })
                    .to_string(),
                ),
                requires_step_up: false,
                apply_result: "applied".into(),
            },
            Some(before),
            Some(&wo),
            Some(expected),
        )
        .await;
    } else if let Some(before) = before.as_ref() {
        if !audit::wo_field_changes(before, &wo).is_empty() {
            audit::record_wo_change_with_diff(
                &state.db,
                audit::WoAuditInput {
                    wo_id: Some(wo.id),
                    action: "updated".into(),
                    actor_id: Some(i64::from(user.user_id)),
                    summary: Some("OT modifié".into()),
                    details_json: None,
                    requires_step_up: false,
                    apply_result: "applied".into(),
                },
                Some(before),
                Some(&wo),
                Some(expected),
            )
            .await;
        }
    }
    Ok(wo)
}

// ═══════════════════════════════════════════════════════════════════════════════
// E) cancel_wo — requires ot.edit + step-up if in_progress or later
// ═══════════════════════════════════════════════════════════════════════════════

#[tauri::command]
pub async fn cancel_wo(
    input: crate::wo::domain::WoCancelInput,
    state: State<'_, AppState>,
) -> AppResult<crate::wo::domain::WorkOrder> {
    cancel_wo_impl(state.inner(), input).await
}

/// The command body, callable with an `AppState` (command-level tests, L5-08).
pub(crate) async fn cancel_wo_impl(
    state: &AppState,
    mut input: crate::wo::domain::WoCancelInput,
) -> AppResult<crate::wo::domain::WorkOrder> {
    let user = require_session!(state);
    // Cancelling is an execution action: its right, then its assignee / team / planner / approver;
    // the creator of a draft cancels it too (CMMS Advisor 2026-11-06).
    execution_actor::require_cancel(
        &state.db,
        &state.permission_cache,
        user.user_id,
        crate::rbac::permissions::OT_EDIT,
        input.id,
    )
    .await?;
    // The actor is the signed-in user, never an id sent by the screen.
    input.actor_id = i64::from(user.user_id);

    // Check if the WO is in_progress or later — require step-up
    let current = queries::get_work_order(&state.db, input.id)
        .await?
        .ok_or_else(|| AppError::NotFound {
            entity: "WorkOrder".into(),
            id: input.id.to_string(),
        })?;

    let status_code = current.status_code.as_deref().unwrap_or("unknown");
    let status = crate::wo::domain::WoStatus::try_from_str(status_code)
        .map_err(|e| AppError::Internal(anyhow::anyhow!("Stored WO has invalid status: {e}")))?;

    // Step-up required for executing or completed states
    if status.is_executing() || matches!(status, crate::wo::domain::WoStatus::Completed) {
        let guard = state.session.read().await;
        if !guard.is_step_up_valid() {
            audit::record_wo_change_event(
                &state.db,
                audit::WoAuditInput {
                    wo_id: Some(input.id),
                    action: "cancelled".into(),
                    actor_id: Some(i64::from(user.user_id)),
                    summary: Some("Cancellation blocked: step-up verification failed".into()),
                    details_json: None,
                    requires_step_up: true,
                    apply_result: "blocked".into(),
                },
            )
            .await;
            return Err(AppError::StepUpRequired);
        }
    }

    let before = queries::get_work_order(&state.db, input.id).await.ok().flatten();
    let expected = input.expected_row_version;
    let wo = queries::cancel_work_order(&state.db, input).await?;
    audit::record_wo_change_with_diff(
        &state.db,
        audit::WoAuditInput {
            wo_id: Some(wo.id),
            action: "cancelled".into(),
            actor_id: Some(i64::from(user.user_id)),
            summary: Some("Work order cancelled".into()),
            details_json: None,
            requires_step_up: false,
            apply_result: "applied".into(),
        },
        before.as_ref(),
        Some(&wo),
        Some(expected),
    )
    .await;
    Ok(wo)
}

// ═══════════════════════════════════════════════════════════════════════════════
// F) plan_wo — ot.edit
// ═══════════════════════════════════════════════════════════════════════════════

#[tauri::command]
pub async fn plan_wo(
    input: execution::WoPlanInput,
    state: State<'_, AppState>,
) -> AppResult<crate::wo::domain::WorkOrder> {
    plan_wo_impl(state.inner(), input).await
}

/// The command body, callable with an `AppState` (command-level tests, L5-08).
pub(crate) async fn plan_wo_impl(
    state: &AppState,
    mut input: execution::WoPlanInput,
) -> AppResult<crate::wo::domain::WorkOrder> {
    let user = require_session!(state);
    require_on_wo(state, user.user_id, crate::rbac::permissions::OT_EDIT, input.wo_id).await?;
    // Changing the planner needs ot.approve or plan.confirm at the site (CMMS Advisor 2026-11-06);
    // the planner already recorded passes, so the dates and the rest are planned as before.
    execution_actor::require_planner_change(
        &state.db,
        &state.permission_cache,
        user.user_id,
        input.wo_id,
        input.planner_id,
    )
    .await?;
    // The actor is the signed-in user, never an id sent by the screen.
    input.actor_id = i64::from(user.user_id);
    let before = queries::get_work_order(&state.db, input.wo_id).await.ok().flatten();
    let expected = input.expected_row_version;
    let wo = execution::plan_wo(&state.db, input).await?;
    audit::record_wo_change_with_diff(
        &state.db,
        audit::WoAuditInput {
            wo_id: Some(wo.id),
            action: "planned".into(),
            actor_id: Some(i64::from(user.user_id)),
            summary: Some("Work order planned".into()),
            details_json: None,
            requires_step_up: false,
            apply_result: "applied".into(),
        },
        before.as_ref(),
        Some(&wo),
        Some(expected),
    )
    .await;
    Ok(wo)
}

// ═══════════════════════════════════════════════════════════════════════════════
// F1) set_wo_permit_requirement — ot.edit (draft / planning / ready only)
// ═══════════════════════════════════════════════════════════════════════════════

#[tauri::command]
pub async fn set_wo_permit_requirement(
    input: crate::wo::workflow::actions::WoPermitRequirementInput,
    state: State<'_, AppState>,
) -> AppResult<crate::wo::domain::WorkOrder> {
    let user = require_session!(state);
    require_on_wo(&state, user.user_id, crate::rbac::permissions::OT_EDIT, input.wo_id).await?;
    let actor_id = i64::from(user.user_id);
    let requires_permit = input.requires_permit;
    let before = queries::get_work_order(&state.db, input.wo_id).await.ok().flatten();
    let expected = input.expected_row_version;
    let wo = crate::wo::workflow::actions::set_permit_requirement(&state.db, input, actor_id).await?;
    audit::record_wo_change_with_diff(
        &state.db,
        audit::WoAuditInput {
            wo_id: Some(wo.id),
            action: "permit_requirement_changed".into(),
            actor_id: Some(actor_id),
            summary: Some(
                if requires_permit {
                    "Permis / consignation exigé"
                } else {
                    "Permis / consignation non exigé"
                }
                .into(),
            ),
            details_json: Some(serde_json::json!({ "requires_permit": requires_permit }).to_string()),
            requires_step_up: false,
            apply_result: "applied".into(),
        },
        before.as_ref(),
        Some(&wo),
        Some(expected),
    )
    .await;
    Ok(wo)
}

/// Clear one permit type a plant rule requires of the work order (`input.permit_type_code`, or its
/// primary type when it is the only one not lifted), or the permit requirement carried from a request flagged "sécurité"
/// (migration 255). Needs the permit-issue right (`ptw.issue`) at the work order's site — editing the
/// work order is not enough — with the right to read it there (`ot.view`: the whole work order is
/// returned), and a reason of 10 characters or more; recorded on the work order and in its audit trail.
#[tauri::command]
pub async fn clear_wo_permit_rule_flag(
    input: crate::wo::workflow::actions::permit_requirement::WoPermitRuleClearInput,
    state: State<'_, AppState>,
) -> AppResult<crate::wo::domain::WorkOrder> {
    let user = require_session!(state);
    // A safety gate: `ptw.issue` at the work order's site (plant-wide for a work order without a
    // site), with the entitlement and licence checks. The action re-checks it in its transaction,
    // for a plant rule's permit type as for a safety request (lead decision D-a, CMMS Advisor
    // decision D1). `ot.view` there too: the whole work order is returned.
    access::require_permit_rule_clear(&state.db, &state.permission_cache, user.user_id, input.wo_id).await?;
    let actor_id = i64::from(user.user_id);
    // The action writes the audit trail entry (origin, type, reason, site) in its own transaction.
    let mut wo =
        crate::wo::workflow::actions::permit_requirement::clear_permit_rule_flag(&state.db, input, actor_id).await?;
    // The screen shows the permit types left to obtain at once.
    wo.required_permits = crate::permit::wo_gate::required_permit_views(&state.db, wo.id).await?;
    wo.paper_permit = crate::permit::paper::paper_permit_view(&state.db, wo.id).await?;
    Ok(wo)
}

// ═══════════════════════════════════════════════════════════════════════════════
// F2) submit / mark ready / readiness / return / approve — ot.edit / ot.plan
// ═══════════════════════════════════════════════════════════════════════════════

#[tauri::command]
pub async fn submit_wo(
    mut input: crate::wo::workflow::actions::WoSubmitInput,
    state: State<'_, AppState>,
) -> AppResult<crate::wo::domain::WorkOrder> {
    let user = require_session!(state);
    require_on_wo(&state, user.user_id, crate::rbac::permissions::OT_EDIT, input.wo_id).await?;
    // The actor is the signed-in user, never an id sent by the screen.
    input.actor_id = i64::from(user.user_id);
    let before = queries::get_work_order(&state.db, input.wo_id).await.ok().flatten();
    let expected = input.expected_row_version;
    let wo = crate::wo::workflow::actions::submit_wo(&state.db, input).await?;
    audit::record_wo_change_with_diff(
        &state.db,
        audit::WoAuditInput {
            wo_id: Some(wo.id),
            action: "submitted".into(),
            actor_id: Some(i64::from(user.user_id)),
            summary: Some("Work order submitted to planning".into()),
            details_json: None,
            requires_step_up: false,
            apply_result: "applied".into(),
        },
        before.as_ref(),
        Some(&wo),
        Some(expected),
    )
    .await;
    Ok(wo)
}

#[tauri::command]
pub async fn evaluate_wo_readiness(
    wo_id: i64,
    state: State<'_, AppState>,
) -> AppResult<crate::wo::workflow::readiness::ReadinessReport> {
    let user = require_session!(state);
    require_on_wo_records(&state, user.user_id, crate::rbac::permissions::OT_VIEW, wo_id).await?;
    crate::wo::workflow::readiness::evaluate_wo_readiness(&state.db, wo_id).await
}

#[tauri::command]
pub async fn mark_wo_ready(
    mut input: crate::wo::workflow::actions::WoMarkReadyInput,
    state: State<'_, AppState>,
) -> AppResult<crate::wo::domain::WorkOrder> {
    let user = require_session!(state);
    require_on_wo(&state, user.user_id, crate::rbac::permissions::OT_EDIT, input.wo_id).await?;
    // The actor is the signed-in user, never an id sent by the screen.
    input.actor_id = i64::from(user.user_id);
    let before = queries::get_work_order(&state.db, input.wo_id).await.ok().flatten();
    let expected = input.expected_row_version;
    let wo = crate::wo::workflow::actions::mark_wo_ready(&state.db, input).await?;
    audit::record_wo_change_with_diff(
        &state.db,
        audit::WoAuditInput {
            wo_id: Some(wo.id),
            action: "marked_ready".into(),
            actor_id: Some(i64::from(user.user_id)),
            summary: Some("Work order marked ready".into()),
            details_json: None,
            requires_step_up: false,
            apply_result: "applied".into(),
        },
        before.as_ref(),
        Some(&wo),
        Some(expected),
    )
    .await;
    Ok(wo)
}

#[tauri::command]
pub async fn return_to_planning(
    mut input: crate::wo::workflow::actions::WoReturnToPlanningInput,
    state: State<'_, AppState>,
) -> AppResult<crate::wo::domain::WorkOrder> {
    let user = require_session!(state);
    require_on_wo(&state, user.user_id, crate::rbac::permissions::OT_EDIT, input.wo_id).await?;
    // The actor is the signed-in user, never an id sent by the screen.
    input.actor_id = i64::from(user.user_id);
    let before = queries::get_work_order(&state.db, input.wo_id).await.ok().flatten();
    let expected = input.expected_row_version;
    let wo = crate::wo::workflow::actions::return_to_planning(&state.db, input).await?;
    audit::record_wo_change_with_diff(
        &state.db,
        audit::WoAuditInput {
            wo_id: Some(wo.id),
            action: "returned_to_planning".into(),
            actor_id: Some(i64::from(user.user_id)),
            summary: Some("Work order returned to planning".into()),
            details_json: None,
            requires_step_up: false,
            apply_result: "applied".into(),
        },
        before.as_ref(),
        Some(&wo),
        Some(expected),
    )
    .await;
    Ok(wo)
}

#[tauri::command]
pub async fn approve_planning(
    mut input: crate::wo::workflow::actions::WoApprovePlanningInput,
    state: State<'_, AppState>,
) -> AppResult<crate::wo::domain::WorkOrder> {
    let user = require_session!(state);
    require_on_wo(&state, user.user_id, crate::rbac::permissions::OT_APPROVE, input.wo_id).await?;
    // The actor is the signed-in user, never an id sent by the screen.
    input.actor_id = i64::from(user.user_id);
    let before = queries::get_work_order(&state.db, input.wo_id).await.ok().flatten();
    let expected = input.expected_row_version;
    let wo = crate::wo::workflow::actions::approve_planning(&state.db, input).await?;
    audit::record_wo_change_with_diff(
        &state.db,
        audit::WoAuditInput {
            wo_id: Some(wo.id),
            action: "planning_approved".into(),
            actor_id: Some(i64::from(user.user_id)),
            summary: Some("Work order planning approved".into()),
            details_json: None,
            requires_step_up: false,
            apply_result: "applied".into(),
        },
        before.as_ref(),
        Some(&wo),
        Some(expected),
    )
    .await;
    Ok(wo)
}

// ═══════════════════════════════════════════════════════════════════════════════
// G) assign_wo — ot.edit at the work order's site (routine "Affecter", no waiver reason; the
//    emergency override is emergency_reassign_wo)
// ═══════════════════════════════════════════════════════════════════════════════

#[tauri::command]
pub async fn assign_wo(
    mut input: execution::WoAssignInput,
    state: State<'_, AppState>,
) -> AppResult<crate::wo::domain::WorkOrder> {
    let user = require_session!(state);
    require_on_wo(&state, user.user_id, crate::rbac::permissions::OT_EDIT, input.wo_id).await?;
    // The actor is the signed-in user, never an id sent by the screen.
    input.actor_id = i64::from(user.user_id);
    let before = queries::get_work_order(&state.db, input.wo_id).await.ok().flatten();
    let expected = input.expected_row_version;
    let wo = execution::assign_wo(&state.db, input).await?;
    audit::record_wo_change_with_diff(
        &state.db,
        audit::WoAuditInput {
            wo_id: Some(wo.id),
            action: "assigned".into(),
            actor_id: Some(i64::from(user.user_id)),
            summary: Some("Work order assigned".into()),
            details_json: None,
            requires_step_up: false,
            apply_result: "applied".into(),
        },
        before.as_ref(),
        Some(&wo),
        Some(expected),
    )
    .await;
    Ok(wo)
}

// ═══════════════════════════════════════════════════════════════════════════════
// G2) emergency_reassign_wo — ot.emergency_assign
// ═══════════════════════════════════════════════════════════════════════════════

#[tauri::command]
pub async fn emergency_reassign_wo(
    mut input: execution::WoEmergencyReassignInput,
    state: State<'_, AppState>,
) -> AppResult<crate::wo::domain::WorkOrder> {
    let user = require_session!(state);
    require_on_wo(
        &state,
        user.user_id,
        crate::rbac::permissions::OT_EMERGENCY_ASSIGN,
        input.wo_id,
    )
    .await?;
    // The actor is the signed-in user, never an id sent by the screen.
    input.actor_id = i64::from(user.user_id);
    let reason = input.override_reason.clone();
    let before = queries::get_work_order(&state.db, input.wo_id).await.ok().flatten();
    let expected = input.expected_row_version;
    let wo = execution::emergency_reassign_wo(&state.db, input).await?;
    audit::record_wo_change_with_diff(
        &state.db,
        audit::WoAuditInput {
            wo_id: Some(wo.id),
            action: "emergency_reassigned".into(),
            actor_id: Some(i64::from(user.user_id)),
            summary: Some("Work order emergency reassigned".into()),
            details_json: Some(serde_json::json!({ "override_reason": reason }).to_string()),
            requires_step_up: false,
            apply_result: "applied".into(),
        },
        before.as_ref(),
        Some(&wo),
        Some(expected),
    )
    .await;
    Ok(wo)
}

// ═══════════════════════════════════════════════════════════════════════════════
// G3) start_depannage_wo — ot.create + ot.edit at the site (+ ot.emergency_assign for another
//     assignee); set_wo_breakdown_at — ot.edit
// ═══════════════════════════════════════════════════════════════════════════════

/// Creates a corrective work order and starts it at once (`wo::depannage`), in one transaction; when
/// a permit is needed it stays ready, waiting for it (never refused for the permit).
#[tauri::command]
pub async fn start_depannage_wo(
    mut input: depannage::WoDepannageInput,
    state: State<'_, AppState>,
) -> AppResult<depannage::WoDepannageStartResult> {
    let user = require_session!(state);
    // The actor is the signed-in user, never an id sent by the screen.
    input.actor_id = i64::from(user.user_id);
    let assigned_to_other = input.assignee_id.is_some_and(|a| a != input.actor_id);
    access::require_depannage_at(
        &state.db,
        &state.permission_cache,
        user.user_id,
        None,
        Some(input.equipment_id),
        assigned_to_other,
    )
    .await?;
    // Permit drafts only with the permit-issue right (checked per draft at the work order's site).
    input.permit_drafting =
        crate::permit::access::permit_drafting_rights(&state.db, &state.permission_cache, user.user_id).await;
    let result = depannage::start_depannage(&state.db, input).await?;
    let waiting = result.outcome == depannage::DepannageOutcome::WaitingForPermit;
    audit::record_wo_change_event(
        &state.db,
        audit::WoAuditInput {
            wo_id: Some(result.wo.id),
            action: if waiting {
                "depannage_waiting_permit"
            } else {
                "depannage_started"
            }
            .into(),
            actor_id: Some(i64::from(user.user_id)),
            summary: Some(
                if waiting {
                    "Dépannage work order created, waiting for its permit"
                } else {
                    "Dépannage work order created and started"
                }
                .into(),
            ),
            details_json: Some(
                serde_json::json!({
                    "breakdown_at": result.wo.breakdown_at,
                    "machine_stopped": result.wo.machine_stopped,
                    "primary_responsible_id": result.wo.primary_responsible_id,
                    "breakdown_old_warning": result.breakdown_old_warning,
                    "outcome": result.outcome,
                    "required_permit_types": result.required_permit_types,
                    "permit_draft_ids": result.permit_draft_ids,
                })
                .to_string(),
            ),
            requires_step_up: false,
            apply_result: "applied".into(),
        },
    )
    .await;
    Ok(result)
}

/// "Rejoindre": joins a work order in progress or on hold by starting one's own labour on it
/// (ot.edit at the work order's site); the assignee is told. The joiner is not an execution actor
/// (`wo::join`).
#[tauri::command]
pub async fn join_wo(
    mut input: crate::wo::join::WoJoinInput,
    state: State<'_, AppState>,
) -> AppResult<labor::WoIntervener> {
    let user = require_session!(state);
    require_on_wo(&state, user.user_id, crate::rbac::permissions::OT_EDIT, input.wo_id).await?;
    input.actor_id = i64::from(user.user_id);
    let wo_id = input.wo_id;
    let entry = crate::wo::join::join_wo(&state.db, input).await?;
    audit::record_wo_change_event(
        &state.db,
        audit::WoAuditInput {
            wo_id: Some(wo_id),
            action: "joined".into(),
            actor_id: Some(i64::from(user.user_id)),
            summary: Some("Joined the work order (own labour started)".into()),
            details_json: Some(serde_json::json!({ "labor_entry_id": entry.id }).to_string()),
            requires_step_up: false,
            apply_result: "applied".into(),
        },
    )
    .await;
    Ok(entry)
}

/// Changes the "Panne constatée à" of a dépannage until it is closed; audited with old → new.
#[tauri::command]
pub async fn set_wo_breakdown_at(
    mut input: depannage::WoBreakdownAtInput,
    state: State<'_, AppState>,
) -> AppResult<depannage::WoDepannageResult> {
    let user = require_session!(state);
    require_on_wo(&state, user.user_id, crate::rbac::permissions::OT_EDIT, input.wo_id).await?;
    input.actor_id = i64::from(user.user_id);
    let before = queries::get_work_order(&state.db, input.wo_id).await.ok().flatten();
    let expected = input.expected_row_version;
    let result = depannage::set_breakdown_at(&state.db, input).await?;
    audit::record_wo_change_with_diff(
        &state.db,
        audit::WoAuditInput {
            wo_id: Some(result.wo.id),
            action: "breakdown_at_changed".into(),
            actor_id: Some(i64::from(user.user_id)),
            summary: Some("Dépannage breakdown time changed".into()),
            details_json: None,
            requires_step_up: false,
            apply_result: "applied".into(),
        },
        before.as_ref(),
        Some(&result.wo),
        Some(expected),
    )
    .await;
    Ok(result)
}

/// "Vraie panne": records whether the equipment of an open corrective work order really failed
/// (`wo::failure_flag`); ot.edit at the work order's site; audited with old → new.
#[tauri::command]
pub async fn set_work_order_failure_flag(
    input: crate::wo::failure_flag::WoFailureFlagInput,
    state: State<'_, AppState>,
) -> AppResult<crate::wo::domain::WorkOrder> {
    let user = require_session!(state);
    require_on_wo(&state, user.user_id, crate::rbac::permissions::OT_EDIT, input.wo_id).await?;
    let before = queries::get_work_order(&state.db, input.wo_id).await.ok().flatten();
    let expected = input.expected_row_version;
    let wo = crate::wo::failure_flag::set_failure_flag(&state.db, input).await?;
    audit::record_wo_change_with_diff(
        &state.db,
        audit::WoAuditInput {
            wo_id: Some(wo.id),
            action: "failure_flag_changed".into(),
            actor_id: Some(i64::from(user.user_id)),
            summary: Some("Real failure (vraie panne) changed".into()),
            details_json: None,
            requires_step_up: false,
            apply_result: "applied".into(),
        },
        before.as_ref(),
        Some(&wo),
        Some(expected),
    )
    .await;
    Ok(wo)
}

/// Validates a dépannage after the fact (four-eyes): ot.approve at the work order's site, never by
/// the person who started it (`wo::depannage_validation`); audited.
#[tauri::command]
pub async fn validate_depannage_wo(
    mut input: crate::wo::depannage_validation::WoDepannageValidateInput,
    state: State<'_, AppState>,
) -> AppResult<crate::wo::domain::WorkOrder> {
    let user = require_session!(state);
    require_on_wo(&state, user.user_id, crate::rbac::permissions::OT_APPROVE, input.wo_id).await?;
    input.actor_id = i64::from(user.user_id);
    let before = queries::get_work_order(&state.db, input.wo_id).await.ok().flatten();
    let expected = input.expected_row_version;
    let wo = crate::wo::depannage_validation::validate_depannage(&state.db, input).await?;
    audit::record_wo_change_with_diff(
        &state.db,
        audit::WoAuditInput {
            wo_id: Some(wo.id),
            action: "depannage_validated".into(),
            actor_id: Some(i64::from(user.user_id)),
            summary: Some("Dépannage validated after the fact".into()),
            details_json: None,
            requires_step_up: false,
            apply_result: "applied".into(),
        },
        before.as_ref(),
        Some(&wo),
        Some(expected),
    )
    .await;
    Ok(wo)
}

/// The times of a dépannage (response, active repair, time to restore; EN 13306): ot.view at the
/// work order's site. `None`: not a dépannage.
#[tauri::command]
pub async fn get_depannage_times(
    wo_id: i64,
    state: State<'_, AppState>,
) -> AppResult<Option<crate::wo::depannage_validation::DepannageTimes>> {
    let user = require_session!(state);
    require_on_wo(&state, user.user_id, crate::rbac::permissions::OT_VIEW, wo_id).await?;
    crate::wo::depannage_validation::depannage_times(&state.db, wo_id).await
}

// ═══════════════════════════════════════════════════════════════════════════════
// H) start_wo — ot.edit
// ═══════════════════════════════════════════════════════════════════════════════

#[tauri::command]
pub async fn start_wo(
    input: execution::WoStartInput,
    state: State<'_, AppState>,
) -> AppResult<crate::wo::domain::WorkOrder> {
    start_wo_impl(state.inner(), input).await
}

/// The command body, callable with an `AppState` (command-level tests, L5-08).
pub(crate) async fn start_wo_impl(
    state: &AppState,
    mut input: execution::WoStartInput,
) -> AppResult<crate::wo::domain::WorkOrder> {
    let user = require_session!(state);
    // An execution action (L5-08): the edit right, then the execution-actor rule.
    require_execution_on_wo(state, user.user_id, crate::rbac::permissions::OT_EDIT, input.wo_id).await?;
    // The actor is the signed-in user, never an id sent by the screen.
    input.actor_id = i64::from(user.user_id);
    let before = queries::get_work_order(&state.db, input.wo_id).await.ok().flatten();
    let expected = input.expected_row_version;
    let wo = execution::start_wo(&state.db, input).await?;
    audit::record_wo_change_with_diff(
        &state.db,
        audit::WoAuditInput {
            wo_id: Some(wo.id),
            action: "started".into(),
            actor_id: Some(i64::from(user.user_id)),
            summary: Some("Work order started".into()),
            details_json: None,
            requires_step_up: false,
            apply_result: "applied".into(),
        },
        before.as_ref(),
        Some(&wo),
        Some(expected),
    )
    .await;
    Ok(wo)
}

// ═══════════════════════════════════════════════════════════════════════════════
// I) pause_wo — ot.edit
// ═══════════════════════════════════════════════════════════════════════════════

#[tauri::command]
pub async fn pause_wo(
    mut input: execution::WoPauseInput,
    state: State<'_, AppState>,
) -> AppResult<crate::wo::domain::WorkOrder> {
    let user = require_session!(state);
    // An execution action (L5-08): the edit right, then the execution-actor rule.
    require_execution_on_wo(&state, user.user_id, crate::rbac::permissions::OT_EDIT, input.wo_id).await?;
    // The actor is the signed-in user, never an id sent by the screen.
    input.actor_id = i64::from(user.user_id);
    let before = queries::get_work_order(&state.db, input.wo_id).await.ok().flatten();
    let expected = input.expected_row_version;
    let wo = execution::pause_wo(&state.db, input).await?;
    audit::record_wo_change_with_diff(
        &state.db,
        audit::WoAuditInput {
            wo_id: Some(wo.id),
            action: "paused".into(),
            actor_id: Some(i64::from(user.user_id)),
            summary: Some("Work order paused".into()),
            details_json: None,
            requires_step_up: false,
            apply_result: "applied".into(),
        },
        before.as_ref(),
        Some(&wo),
        Some(expected),
    )
    .await;
    Ok(wo)
}

// ═══════════════════════════════════════════════════════════════════════════════
// J) resume_wo — ot.edit
// ═══════════════════════════════════════════════════════════════════════════════

#[tauri::command]
pub async fn resume_wo(
    mut input: execution::WoResumeInput,
    state: State<'_, AppState>,
) -> AppResult<crate::wo::domain::WorkOrder> {
    let user = require_session!(state);
    // An execution action (L5-08): the edit right, then the execution-actor rule.
    require_execution_on_wo(&state, user.user_id, crate::rbac::permissions::OT_EDIT, input.wo_id).await?;
    // The actor is the signed-in user, never an id sent by the screen.
    input.actor_id = i64::from(user.user_id);
    let before = queries::get_work_order(&state.db, input.wo_id).await.ok().flatten();
    let expected = input.expected_row_version;
    let wo = execution::resume_wo(&state.db, input).await?;
    audit::record_wo_change_with_diff(
        &state.db,
        audit::WoAuditInput {
            wo_id: Some(wo.id),
            action: "resumed".into(),
            actor_id: Some(i64::from(user.user_id)),
            summary: Some("Work order resumed".into()),
            details_json: None,
            requires_step_up: false,
            apply_result: "applied".into(),
        },
        before.as_ref(),
        Some(&wo),
        Some(expected),
    )
    .await;
    Ok(wo)
}

// ═══════════════════════════════════════════════════════════════════════════════
// K) hold_wo — ot.edit
// ═══════════════════════════════════════════════════════════════════════════════

#[tauri::command]
pub async fn hold_wo(
    mut input: execution::WoHoldInput,
    state: State<'_, AppState>,
) -> AppResult<crate::wo::domain::WorkOrder> {
    let user = require_session!(state);
    // An execution action (L5-08): the edit right, then the execution-actor rule.
    require_execution_on_wo(&state, user.user_id, crate::rbac::permissions::OT_EDIT, input.wo_id).await?;
    // The actor is the signed-in user, never an id sent by the screen.
    input.actor_id = i64::from(user.user_id);
    let before = queries::get_work_order(&state.db, input.wo_id).await.ok().flatten();
    let expected = input.expected_row_version;
    let wo = execution::set_waiting_for_prerequisite(&state.db, input).await?;
    audit::record_wo_change_with_diff(
        &state.db,
        audit::WoAuditInput {
            wo_id: Some(wo.id),
            action: "held".into(),
            actor_id: Some(i64::from(user.user_id)),
            summary: Some("Work order put on hold".into()),
            details_json: None,
            requires_step_up: false,
            apply_result: "applied".into(),
        },
        before.as_ref(),
        Some(&wo),
        Some(expected),
    )
    .await;
    Ok(wo)
}

// ═══════════════════════════════════════════════════════════════════════════════
// L) complete_wo_mechanically — ot.edit
// ═══════════════════════════════════════════════════════════════════════════════

#[tauri::command]
pub async fn complete_wo_mechanically(
    mut input: execution::WoMechCompleteInput,
    state: State<'_, AppState>,
) -> AppResult<crate::wo::domain::WorkOrder> {
    let user = require_session!(state);
    // "Terminé" is an execution action: its right, then the execution-actor rule.
    require_execution_on_wo(&state, user.user_id, crate::rbac::permissions::OT_EDIT, input.wo_id).await?;
    // The actor is the signed-in user, never an id sent by the screen.
    input.actor_id = i64::from(user.user_id);
    execution::refuse_future_end(input.actual_end.as_deref(), crate::clock::now())?;
    let before = queries::get_work_order(&state.db, input.wo_id).await.ok().flatten();
    let expected = input.expected_row_version;
    let wo = execution::complete_wo_mechanically(&state.db, input).await?;
    audit::record_wo_change_with_diff(
        &state.db,
        audit::WoAuditInput {
            wo_id: Some(wo.id),
            action: "mechanically_completed".into(),
            actor_id: Some(i64::from(user.user_id)),
            summary: Some("Work order mechanically completed".into()),
            details_json: None,
            requires_step_up: false,
            apply_result: "applied".into(),
        },
        before.as_ref(),
        Some(&wo),
        Some(expected),
    )
    .await;
    Ok(wo)
}

#[tauri::command]
pub async fn evaluate_wo_completion_gates(
    wo_id: i64,
    state: State<'_, AppState>,
) -> AppResult<Vec<crate::wo::execution::WoCompletionGate>> {
    let user = require_session!(state);
    require_on_wo_records(&state, user.user_id, crate::rbac::permissions::OT_VIEW, wo_id).await?;
    crate::wo::execution::evaluate_completion_gates(&state.db, wo_id).await
}

// ═══════════════════════════════════════════════════════════════════════════════
// M) add_labor — ot.edit
// ═══════════════════════════════════════════════════════════════════════════════

#[tauri::command]
pub async fn add_labor(input: labor::AddLaborInput, state: State<'_, AppState>) -> AppResult<labor::WoIntervener> {
    add_labor_impl(state.inner(), input).await
}

/// The command body, callable with an `AppState` (command-level tests, L5-08).
pub(crate) async fn add_labor_impl(state: &AppState, input: labor::AddLaborInput) -> AppResult<labor::WoIntervener> {
    let user = require_session!(state);
    require_on_wo(state, user.user_id, crate::rbac::permissions::OT_EDIT, input.wo_id).await?;
    // Someone who does not carry out this work order books their own hours only.
    execution_actor::require_labor_for(
        &state.db,
        &state.permission_cache,
        user.user_id,
        input.wo_id,
        Some(input.intervener_id),
        None,
    )
    .await?;
    let entry = labor::add_labor_entry_by(&state.db, input, Some(i64::from(user.user_id))).await?;
    record_labor_added(state, i64::from(user.user_id), &entry).await;
    Ok(entry)
}

/// L1-36: a labour entry, retroactive included, appears in the WO history.
async fn record_labor_added(state: &AppState, actor_id: i64, entry: &labor::WoIntervener) {
    audit::record_wo_change_event(
        &state.db,
        audit::WoAuditInput {
            wo_id: Some(entry.work_order_id),
            action: "labor_added".into(),
            actor_id: Some(actor_id),
            summary: Some(match entry.hours_worked {
                Some(h) => format!("{h:.2} h de main-d'œuvre saisies"),
                None => "Main-d'œuvre démarrée".to_string(),
            }),
            details_json: Some(
                serde_json::json!({
                    "labor_id": entry.id,
                    "started_at": entry.started_at,
                    "ended_at": entry.ended_at,
                    "hours_worked": entry.hours_worked,
                })
                .to_string(),
            ),
            requires_step_up: false,
            apply_result: "applied".into(),
        },
    )
    .await;
}

/// Labour for a person of the register, login or not (contractor technicians). Refused with
/// the reason when they lack a qualification the work order requires, unless an override was
/// recorded (`record_qualification_override`).
#[tauri::command]
pub async fn add_personnel_labor(
    input: labor::AddPersonnelLaborInput,
    state: State<'_, AppState>,
) -> AppResult<labor::WoIntervener> {
    let user = require_session!(state);
    require_on_wo(&state, user.user_id, crate::rbac::permissions::OT_EDIT, input.wo_id).await?;
    // Someone who does not carry out this work order books their own hours only.
    execution_actor::require_labor_for(
        &state.db,
        &state.permission_cache,
        user.user_id,
        input.wo_id,
        None,
        Some(input.personnel_id),
    )
    .await?;
    // Without the right to see the staff register, a user books his own hours only.
    if !can_see_staff_register(&state, &user).await? {
        let own = crate::commands::qualification::linked_personnel_id(&state, user.user_id).await?;
        if own != Some(input.personnel_id) {
            return Err(AppError::PermissionDenied(
                "Vous ne pouvez saisir que vos propres heures.".to_string(),
            ));
        }
    }
    let entry = labor::add_personnel_labor_entry(&state.db, input, Some(i64::from(user.user_id))).await?;
    record_labor_added(&state, i64::from(user.user_id), &entry).await;
    Ok(entry)
}

/// Whether the user may see people other than himself (training or personnel view right).
async fn can_see_staff_register(
    state: &AppState,
    user: &crate::auth::session_manager::AuthenticatedUser,
) -> AppResult<bool> {
    match crate::commands::qualification::require_any_permission(
        state,
        user,
        crate::commands::qualification::PEOPLE_VIEW,
    )
    .await
    {
        Ok(()) => Ok(true),
        Err(AppError::PermissionDenied(_)) => Ok(false),
        Err(e) => Err(e),
    }
}

/// Everyone who can be booked for labour (active personnel, with or without a login). A user
/// without the right to see the staff register gets his own personnel card only, so a
/// technician can always book his hours.
#[tauri::command]
pub async fn list_wo_labor_people(state: State<'_, AppState>) -> AppResult<Vec<labor::WoLaborPerson>> {
    list_wo_labor_people_impl(state.inner()).await
}

/// The command body, callable with an `AppState` (command-level tests).
pub(crate) async fn list_wo_labor_people_impl(state: &AppState) -> AppResult<Vec<labor::WoLaborPerson>> {
    let user = require_session!(state);
    require_permission!(state, &user, crate::rbac::permissions::OT_VIEW, PermissionScope::Global);
    let own = crate::commands::qualification::linked_personnel_id(state, user.user_id).await?;
    if can_see_staff_register(state, &user).await? {
        labor::list_labor_people(&state.db, None, own).await
    } else {
        match own {
            Some(pid) => labor::list_labor_people(&state.db, Some(pid), own).await,
            None => Ok(Vec::new()),
        }
    }
}

/// Hourly rates that a labour entry for this person and day will be priced at.
#[tauri::command]
pub async fn preview_wo_labor_rate(
    personnel_id: i64,
    day: String,
    state: State<'_, AppState>,
) -> AppResult<labor::WoLaborRatePreview> {
    let user = require_session!(state);
    require_permission!(state, &user, crate::rbac::permissions::OT_VIEW, PermissionScope::Global);
    // Pay rates follow the one sensitive-data rule (per.sensitiveview, or the person's own card).
    if !crate::commands::personnel::SensitiveAccess::load(&state, user.user_id)
        .await?
        .can_view(personnel_id)
    {
        return Err(AppError::PermissionDenied(
            "Vous ne pouvez consulter que votre propre taux.".to_string(),
        ));
    }
    labor::preview_labor_rate(&state.db, personnel_id, &day).await
}

// ═══════════════════════════════════════════════════════════════════════════════
// N) close_labor — ot.edit
// ═══════════════════════════════════════════════════════════════════════════════

#[tauri::command]
pub async fn close_labor(
    intervener_id: i64,
    ended_at: String,
    actor_id: i64,
    state: State<'_, AppState>,
) -> AppResult<labor::WoIntervener> {
    close_labor_impl(state.inner(), intervener_id, ended_at, actor_id).await
}

/// The command body, callable with an `AppState` (command-level tests, L5-08).
pub(crate) async fn close_labor_impl(
    state: &AppState,
    intervener_id: i64,
    ended_at: String,
    actor_id: i64,
) -> AppResult<labor::WoIntervener> {
    let user = require_session!(state);
    require_on_child(
        state,
        user.user_id,
        crate::rbac::permissions::OT_EDIT,
        access::WoChild::Labor,
        intervener_id,
    )
    .await?;
    // Someone who does not carry out this work order closes their own labour entries only.
    execution_actor::require_labor_entry(&state.db, &state.permission_cache, user.user_id, intervener_id).await?;
    // The actor is the signed-in user; the id the screen still sends is not used.
    let _ = actor_id;
    labor::close_labor_entry(&state.db, intervener_id, ended_at, i64::from(user.user_id)).await
}

/// A person corrects the start and end of their own labour entry (the phone's "my time").
#[tauri::command]
pub async fn correct_labor(
    intervener_id: i64,
    started_at: String,
    ended_at: Option<String>,
    state: State<'_, AppState>,
) -> AppResult<labor::WoIntervener> {
    correct_labor_impl(state.inner(), intervener_id, started_at, ended_at).await
}

/// The command body, callable with an `AppState` (command-level tests).
pub(crate) async fn correct_labor_impl(
    state: &AppState,
    intervener_id: i64,
    started_at: String,
    ended_at: Option<String>,
) -> AppResult<labor::WoIntervener> {
    let user = require_session!(state);
    require_on_child(
        state,
        user.user_id,
        crate::rbac::permissions::OT_EDIT,
        access::WoChild::Labor,
        intervener_id,
    )
    .await?;
    execution_actor::require_labor_entry(&state.db, &state.permission_cache, user.user_id, intervener_id).await?;
    labor::correct_own_labor_entry(&state.db, intervener_id, started_at, ended_at, i64::from(user.user_id)).await
}

// ═══════════════════════════════════════════════════════════════════════════════
// O) list_labor — ot.view
// ═══════════════════════════════════════════════════════════════════════════════

#[tauri::command]
pub async fn list_labor(wo_id: i64, state: State<'_, AppState>) -> AppResult<Vec<labor::WoIntervener>> {
    let user = require_session!(state);
    require_on_wo_records(&state, user.user_id, crate::rbac::permissions::OT_VIEW, wo_id).await?;
    labor::list_labor_entries(&state.db, wo_id).await
}

/// People who can be booked on a WO labour entry (personnel register ∩ active logins).
#[tauri::command]
pub async fn list_wo_labor_candidates(state: State<'_, AppState>) -> AppResult<Vec<labor::WoLaborCandidate>> {
    let user = require_session!(state);
    require_permission!(state, &user, crate::rbac::permissions::OT_VIEW, PermissionScope::Global);
    labor::list_labor_candidates(&state.db).await
}

// ═══════════════════════════════════════════════════════════════════════════════
// P) add_part — ot.edit
// ═══════════════════════════════════════════════════════════════════════════════

/// Whether the user may move stock (`inv.manage`, as the store desk checks it, L3-21): refused by
/// the role, the entitlement or the licence means "à sortir" for the storekeeper, never an error
/// of the work-order action itself.
async fn stock_authority(state: &AppState, user_id: i32) -> AppResult<parts::StockAuthority> {
    let perm = crate::rbac::permissions::INV_MANAGE;
    let held = crate::auth::rbac::check_permission_cached(
        &state.db,
        &state.permission_cache,
        user_id,
        perm,
        &PermissionScope::Global,
    )
    .await?;
    if !held {
        return Ok(parts::StockAuthority::RequestOnly);
    }
    let enforced = match crate::entitlements::queries::enforce_capability_for_permission(&state.db, perm).await {
        Ok(()) => crate::license::queries::enforce_permission_matrix(&state.db, user_id, perm).await,
        Err(err) => Err(err),
    };
    match enforced {
        Ok(()) => Ok(parts::StockAuthority::MayMoveStock),
        Err(AppError::PermissionDenied(_) | AppError::LicenseDenied { .. }) => Ok(parts::StockAuthority::RequestOnly),
        Err(err) => Err(err),
    }
}

#[tauri::command]
pub async fn add_part(input: parts::AddPartInput, state: State<'_, AppState>) -> AppResult<parts::WoPart> {
    let user = require_session!(state);
    // An execution action (L5-08): the edit right, then the execution-actor rule.
    require_execution_on_wo(&state, user.user_id, crate::rbac::permissions::OT_EDIT, input.wo_id).await?;
    // A hors-stock part is bought for the work order (`create_wo_non_stock_purchase`), never added
    // from the store by hand. PM generation keeps its own path (`pm::wo_content`).
    if let Some(article_id) = input.article_id {
        crate::inventory::non_stock::ensure_stock_article_line(&state.db, article_id).await?;
    }
    let authority = stock_authority(&state, user.user_id).await?;
    parts::add_planned_part_by(&state.db, input, authority, Some(i64::from(user.user_id))).await
}

// ── Hors-stock purchase charged to the work order (L3-04) ──────────────────────────────────

/// Hors-stock articles to reuse before creating one — ot.view.
#[tauri::command]
pub async fn search_non_stock_articles(
    query: Option<String>,
    state: State<'_, AppState>,
) -> AppResult<Vec<crate::inventory::non_stock::NonStockArticle>> {
    let user = require_session!(state);
    require_permission!(state, &user, crate::rbac::permissions::OT_VIEW, PermissionScope::Global);
    crate::inventory::non_stock::search_non_stock_articles(&state.db, query).await
}

/// Ask for a hors-stock part on the work order: article (reused or created "à revoir"), work-order
/// line and requisition in one step — ot.edit at the work order's site. The requisition then goes
/// through the normal approvals; the buyer orders it.
#[tauri::command]
pub async fn create_wo_non_stock_purchase(
    input: crate::inventory::non_stock::CreateWoNonStockPurchaseInput,
    state: State<'_, AppState>,
) -> AppResult<crate::inventory::non_stock::WoNonStockPurchase> {
    let user = require_session!(state);
    // An execution action like adding a part: the edit right, then the execution-actor rule.
    require_execution_on_wo(
        &state,
        user.user_id,
        crate::rbac::permissions::OT_EDIT,
        input.work_order_id,
    )
    .await?;
    crate::inventory::non_stock::create_wo_non_stock_purchase(&state.db, input, user.user_id.into()).await
}

/// "Remis à <personne>" on a received hors-stock line — ot.edit at the work order's site.
#[tauri::command]
pub async fn set_wo_part_handed_to(
    wo_part_id: i64,
    personnel_id: Option<i64>,
    state: State<'_, AppState>,
) -> AppResult<parts::WoPart> {
    let user = require_session!(state);
    require_execution_on_child(
        &state,
        user.user_id,
        crate::rbac::permissions::OT_EDIT,
        access::WoChild::Part,
        wo_part_id,
    )
    .await?;
    crate::inventory::non_stock::set_part_handed_to(&state.db, wo_part_id, personnel_id, i64::from(user.user_id)).await
}

// ═══════════════════════════════════════════════════════════════════════════════
// Q) record_part_usage — ot.edit
// ═══════════════════════════════════════════════════════════════════════════════

#[tauri::command]
pub async fn record_part_usage(
    wo_part_id: i64,
    quantity_used: f64,
    unit_cost: Option<f64>,
    state: State<'_, AppState>,
) -> AppResult<parts::WoPart> {
    record_part_usage_impl(state.inner(), wo_part_id, quantity_used, unit_cost).await
}

/// The command body, callable with an `AppState` (command-level tests, L5-08).
pub(crate) async fn record_part_usage_impl(
    state: &AppState,
    wo_part_id: i64,
    quantity_used: f64,
    unit_cost: Option<f64>,
) -> AppResult<parts::WoPart> {
    let user = require_session!(state);
    // An execution action (L5-08): the edit right, then the execution-actor rule.
    require_execution_on_child(
        state,
        user.user_id,
        crate::rbac::permissions::OT_EDIT,
        access::WoChild::Part,
        wo_part_id,
    )
    .await?;
    let authority = stock_authority(state, user.user_id).await?;
    parts::record_actual_usage_by(
        &state.db,
        wo_part_id,
        quantity_used,
        unit_cost,
        authority,
        Some(i64::from(user.user_id)),
    )
    .await
}

// ═══════════════════════════════════════════════════════════════════════════════
// Q2) parts "à sortir" — the storekeeper's list, issue and cancellation (L3-21)
// ═══════════════════════════════════════════════════════════════════════════════

#[tauri::command]
pub async fn list_wo_parts_to_issue(state: State<'_, AppState>) -> AppResult<Vec<parts::PartToIssue>> {
    let user = require_session!(state);
    require_permission!(
        state,
        &user,
        crate::rbac::permissions::INV_MANAGE,
        PermissionScope::Global
    );
    parts::list_parts_to_issue(&state.db).await
}

#[tauri::command]
pub async fn issue_wo_part_to_issue(
    input: parts::IssuePartToIssueInput,
    state: State<'_, AppState>,
) -> AppResult<parts::WoPart> {
    issue_wo_part_to_issue_impl(state.inner(), input).await
}

/// The command body, callable with an `AppState` (command-level tests, L5-08).
pub(crate) async fn issue_wo_part_to_issue_impl(
    state: &AppState,
    input: parts::IssuePartToIssueInput,
) -> AppResult<parts::WoPart> {
    let user = require_session!(state);
    require_permission!(
        state,
        &user,
        crate::rbac::permissions::INV_MANAGE,
        PermissionScope::Global
    );
    let issued = parts::issue_part_to_issue(&state.db, input, i64::from(user.user_id)).await?;
    // An issue reaching an already settled OT is a late cost (finance settlement), as at the desk.
    crate::finance::settlement::post_late_costs_best_effort(
        &state.db,
        &[issued.work_order_id],
        i64::from(user.user_id),
        state.sync_worker.synced_since_start(),
    )
    .await;
    Ok(issued)
}

/// The storekeeper (stock right) or whoever edits the work order (the person who recorded the
/// use) withdraws a quantity "à sortir" with a reason; no stock moves.
#[tauri::command]
pub async fn cancel_wo_part_to_issue(
    input: parts::CancelPartToIssueInput,
    state: State<'_, AppState>,
) -> AppResult<parts::WoPart> {
    cancel_wo_part_to_issue_impl(state.inner(), input).await
}

/// The command body, callable with an `AppState` (command-level tests, L5-08).
pub(crate) async fn cancel_wo_part_to_issue_impl(
    state: &AppState,
    input: parts::CancelPartToIssueInput,
) -> AppResult<parts::WoPart> {
    let user = require_session!(state);
    if stock_authority(state, user.user_id).await? == parts::StockAuthority::RequestOnly {
        // Without the stock right, withdrawing the use is an execution action on the work order
        // (it resets the recorded use, L5-08): its edit right, then the execution-actor rule. The
        // storekeeper's path (`inv.manage`) is unchanged.
        require_execution_on_child(
            state,
            user.user_id,
            crate::rbac::permissions::OT_EDIT,
            access::WoChild::Part,
            input.wo_part_id,
        )
        .await?;
    }
    parts::cancel_part_to_issue(&state.db, input, i64::from(user.user_id)).await
}

#[tauri::command]
pub async fn mark_part_not_used(
    input: parts::MarkPartNotUsedInput,
    state: State<'_, AppState>,
) -> AppResult<parts::WoPart> {
    let user = require_session!(state);
    // An execution action (L5-08): the edit right, then the execution-actor rule.
    require_execution_on_child(
        &state,
        user.user_id,
        crate::rbac::permissions::OT_EDIT,
        access::WoChild::Part,
        input.wo_part_id,
    )
    .await?;
    // The actor is the signed-in user, never an id sent by the screen.
    let mut input = input;
    input.actor_id = Some(user.user_id.into());
    parts::mark_part_not_used(&state.db, input).await
}

/// Cancel a planned part line (kept as `cancelled`, its reservation released) — ot.edit.
#[tauri::command]
pub async fn cancel_planned_part(
    input: parts::CancelPlannedPartInput,
    state: State<'_, AppState>,
) -> AppResult<parts::WoPart> {
    let user = require_session!(state);
    require_on_child(
        &state,
        user.user_id,
        crate::rbac::permissions::OT_EDIT,
        access::WoChild::Part,
        input.wo_part_id,
    )
    .await?;
    parts::cancel_planned_part(&state.db, input, user.user_id.into()).await
}

/// Switch a planned part line between required and optional — ot.edit.
#[tauri::command]
pub async fn set_planned_part_required(
    input: parts::SetPlannedPartRequiredInput,
    state: State<'_, AppState>,
) -> AppResult<parts::WoPart> {
    let user = require_session!(state);
    require_on_child(
        &state,
        user.user_id,
        crate::rbac::permissions::OT_EDIT,
        access::WoChild::Part,
        input.wo_part_id,
    )
    .await?;
    parts::set_planned_part_required(&state.db, input, user.user_id.into()).await
}

// ═══════════════════════════════════════════════════════════════════════════════
// R) confirm_no_parts — ot.edit
// ═══════════════════════════════════════════════════════════════════════════════

#[tauri::command]
pub async fn confirm_no_parts(wo_id: i64, state: State<'_, AppState>) -> AppResult<()> {
    let user = require_session!(state);
    // An execution action (L5-08): the edit right, then the execution-actor rule.
    require_execution_on_wo(&state, user.user_id, crate::rbac::permissions::OT_EDIT, wo_id).await?;
    parts::confirm_no_parts_used(&state.db, wo_id, user.user_id.into()).await
}

#[tauri::command]
pub async fn unconfirm_no_parts(wo_id: i64, state: State<'_, AppState>) -> AppResult<()> {
    let user = require_session!(state);
    // An execution action (L5-08): the edit right, then the execution-actor rule.
    require_execution_on_wo(&state, user.user_id, crate::rbac::permissions::OT_EDIT, wo_id).await?;
    parts::unconfirm_no_parts_used(&state.db, wo_id, user.user_id.into()).await
}

// ═══════════════════════════════════════════════════════════════════════════════
// R2) list_wo_parts — ot.view
// ═══════════════════════════════════════════════════════════════════════════════

#[tauri::command]
pub async fn list_wo_parts(wo_id: i64, state: State<'_, AppState>) -> AppResult<Vec<parts::WoPart>> {
    let user = require_session!(state);
    require_on_wo_records(&state, user.user_id, crate::rbac::permissions::OT_VIEW, wo_id).await?;
    parts::list_wo_parts(&state.db, wo_id).await
}

// ═══════════════════════════════════════════════════════════════════════════════
// S) add_task — ot.edit
// ═══════════════════════════════════════════════════════════════════════════════

#[tauri::command]
pub async fn add_task(input: tasks::AddTaskInput, state: State<'_, AppState>) -> AppResult<tasks::WoTask> {
    let user = require_session!(state);
    require_on_wo(&state, user.user_id, crate::rbac::permissions::OT_EDIT, input.wo_id).await?;
    tasks::add_task(&state.db, input).await
}

// ═══════════════════════════════════════════════════════════════════════════════
// T) complete_task — ot.edit
// ═══════════════════════════════════════════════════════════════════════════════

#[tauri::command]
pub async fn complete_task(
    task_id: i64,
    actor_id: i64,
    result_code: String,
    notes: Option<String>,
    finding_note: Option<String>,
    follow_up_work_order_id: Option<i64>,
    state: State<'_, AppState>,
) -> AppResult<tasks::WoTask> {
    complete_task_impl(
        state.inner(),
        task_id,
        actor_id,
        result_code,
        notes,
        finding_note,
        follow_up_work_order_id,
    )
    .await
}

/// The command body, callable with an `AppState` (command-level tests, L5-08).
pub(crate) async fn complete_task_impl(
    state: &AppState,
    task_id: i64,
    actor_id: i64,
    result_code: String,
    notes: Option<String>,
    finding_note: Option<String>,
    follow_up_work_order_id: Option<i64>,
) -> AppResult<tasks::WoTask> {
    let user = require_session!(state);
    // A task result is an execution action: the edit right, then the execution-actor rule.
    require_execution_on_child(
        state,
        user.user_id,
        crate::rbac::permissions::OT_EDIT,
        access::WoChild::Task,
        task_id,
    )
    .await?;
    // The actor is the signed-in user; the id the screen still sends is not used.
    let _ = actor_id;
    tasks::complete_task_with(
        &state.db,
        task_id,
        i64::from(user.user_id),
        tasks::CompleteTaskInput {
            result_code,
            notes,
            finding_note,
            follow_up_work_order_id,
        },
    )
    .await
}

// ═══════════════════════════════════════════════════════════════════════════════
// T2) reopen_task — "Rouvrir la tâche", same right as recording a result (ot.edit at the WO's site)
// ═══════════════════════════════════════════════════════════════════════════════

#[tauri::command]
pub async fn reopen_task(task_id: i64, comment: String, state: State<'_, AppState>) -> AppResult<tasks::WoTask> {
    let user = require_session!(state);
    // A task result is an execution action: the edit right, then the execution-actor rule.
    require_execution_on_child(
        &state,
        user.user_id,
        crate::rbac::permissions::OT_EDIT,
        access::WoChild::Task,
        task_id,
    )
    .await?;
    tasks::reopen_task(&state.db, task_id, i64::from(user.user_id), comment).await
}

// ═══════════════════════════════════════════════════════════════════════════════
// U) list_tasks — ot.view
// ═══════════════════════════════════════════════════════════════════════════════

#[tauri::command]
pub async fn list_tasks(wo_id: i64, state: State<'_, AppState>) -> AppResult<Vec<tasks::WoTask>> {
    let user = require_session!(state);
    require_on_wo_records(&state, user.user_id, crate::rbac::permissions::OT_VIEW, wo_id).await?;
    tasks::list_tasks(&state.db, wo_id).await
}

#[tauri::command]
pub async fn get_wo_plan_adherence(
    wo_id: i64,
    state: State<'_, AppState>,
) -> AppResult<crate::wo::plan_adherence::WoPlanAdherence> {
    let user = require_session!(state);
    require_on_wo_records(&state, user.user_id, crate::rbac::permissions::OT_VIEW, wo_id).await?;
    crate::wo::plan_adherence::get_plan_adherence(&state.db, wo_id).await
}

#[tauri::command]
pub async fn list_wo_execution_events(
    wo_id: i64,
    state: State<'_, AppState>,
) -> AppResult<Vec<crate::wo::execution_log::WoExecutionEvent>> {
    let user = require_session!(state);
    require_on_wo_records(&state, user.user_id, crate::rbac::permissions::OT_VIEW, wo_id).await?;
    crate::wo::execution_log::list_execution_events(&state.db, wo_id).await
}

#[tauri::command]
pub async fn list_wo_tools(wo_id: i64, state: State<'_, AppState>) -> AppResult<Vec<crate::wo::tools::WoTool>> {
    let user = require_session!(state);
    require_on_wo_records(&state, user.user_id, crate::rbac::permissions::OT_VIEW, wo_id).await?;
    crate::wo::tools::list_tools(&state.db, wo_id).await
}

#[tauri::command]
pub async fn add_wo_tool(
    input: crate::wo::tools::AddToolInput,
    state: State<'_, AppState>,
) -> AppResult<crate::wo::tools::WoTool> {
    let user = require_session!(state);
    // An execution action (L5-08): the edit right, then the execution-actor rule.
    require_execution_on_wo(&state, user.user_id, crate::rbac::permissions::OT_EDIT, input.wo_id).await?;
    crate::wo::tools::add_tool(&state.db, input, Some(i64::from(user.user_id))).await
}

#[tauri::command]
pub async fn mark_wo_tool_used(tool_id: i64, state: State<'_, AppState>) -> AppResult<crate::wo::tools::WoTool> {
    let user = require_session!(state);
    // An execution action (L5-08): the edit right, then the execution-actor rule.
    require_execution_on_child(
        &state,
        user.user_id,
        crate::rbac::permissions::OT_EDIT,
        access::WoChild::Tool,
        tool_id,
    )
    .await?;
    crate::wo::tools::mark_tool_used(&state.db, tool_id, i64::from(user.user_id)).await
}

#[tauri::command]
pub async fn mark_wo_tool_not_used(tool_id: i64, state: State<'_, AppState>) -> AppResult<crate::wo::tools::WoTool> {
    let user = require_session!(state);
    // An execution action (L5-08): the edit right, then the execution-actor rule.
    require_execution_on_child(
        &state,
        user.user_id,
        crate::rbac::permissions::OT_EDIT,
        access::WoChild::Tool,
        tool_id,
    )
    .await?;
    crate::wo::tools::mark_tool_not_used(&state.db, tool_id, i64::from(user.user_id)).await
}

// ═══════════════════════════════════════════════════════════════════════════════
// V) open_downtime — ot.edit
// ═══════════════════════════════════════════════════════════════════════════════

#[tauri::command]
pub async fn open_downtime(
    wo_id: i64,
    downtime_type: String,
    comment: Option<String>,
    actor_id: i64,
    classification_code: Option<String>,
    state: State<'_, AppState>,
) -> AppResult<delay::WoDowntimeSegment> {
    let user = require_session!(state);
    // An execution action (L5-08): the edit right, then the execution-actor rule.
    require_execution_on_wo(&state, user.user_id, crate::rbac::permissions::OT_EDIT, wo_id).await?;
    // The actor is the signed-in user; the id the screen still sends is not used.
    let _ = actor_id;
    delay::open_downtime_segment(
        &state.db,
        delay::OpenDowntimeInput {
            wo_id,
            downtime_type,
            comment,
            actor_id: i64::from(user.user_id),
            classification_code,
        },
    )
    .await
}

// ═══════════════════════════════════════════════════════════════════════════════
// W) close_downtime — ot.edit
// ═══════════════════════════════════════════════════════════════════════════════

#[tauri::command]
pub async fn close_downtime(
    segment_id: i64,
    ended_at: Option<String>,
    state: State<'_, AppState>,
) -> AppResult<delay::WoDowntimeSegment> {
    let user = require_session!(state);
    // An execution action (L5-08): the edit right, then the execution-actor rule.
    require_execution_on_child(
        &state,
        user.user_id,
        crate::rbac::permissions::OT_EDIT,
        access::WoChild::Downtime,
        segment_id,
    )
    .await?;
    delay::close_downtime_segment(&state.db, segment_id, ended_at).await
}

// ═══════════════════════════════════════════════════════════════════════════════
// X) list_delay_segments — ot.view
// ═══════════════════════════════════════════════════════════════════════════════

#[tauri::command]
pub async fn list_delay_segments(wo_id: i64, state: State<'_, AppState>) -> AppResult<Vec<delay::WoDelaySegment>> {
    let user = require_session!(state);
    require_on_wo_records(&state, user.user_id, crate::rbac::permissions::OT_VIEW, wo_id).await?;
    delay::list_delay_segments(&state.db, wo_id).await
}

// ═══════════════════════════════════════════════════════════════════════════════
// Y) list_downtime_segments — ot.view
// ═══════════════════════════════════════════════════════════════════════════════

#[tauri::command]
pub async fn list_downtime_segments(
    wo_id: i64,
    state: State<'_, AppState>,
) -> AppResult<Vec<delay::WoDowntimeSegment>> {
    let user = require_session!(state);
    require_on_wo_records(&state, user.user_id, crate::rbac::permissions::OT_VIEW, wo_id).await?;
    delay::list_downtime_segments(&state.db, wo_id).await
}

// ═══════════════════════════════════════════════════════════════════════════════
// File 03 — Close-Out, Verification, Cost, Attachments, Analytics
// ═══════════════════════════════════════════════════════════════════════════════

// ═══════════════════════════════════════════════════════════════════════════════
// Z) save_failure_detail — ot.edit
// ═══════════════════════════════════════════════════════════════════════════════

#[tauri::command]
pub async fn save_failure_detail(
    input: closeout::SaveFailureCodingInput,
    state: State<'_, AppState>,
) -> AppResult<closeout::FailureDetailSaved> {
    let user = require_session!(state);
    // The close-out details are an execution action: the edit right, then the actor rule.
    require_execution_on_wo(
        &state,
        user.user_id,
        crate::rbac::permissions::OT_EDIT,
        input.base.wo_id,
    )
    .await?;
    let wo_id = input.base.wo_id;
    let detail = closeout::save_failure_coding_by(&state.db, input, Some(i64::from(user.user_id))).await?;
    audit::record_wo_change_event(
        &state.db,
        audit::WoAuditInput {
            wo_id: Some(wo_id),
            action: "failure_detail_saved".into(),
            actor_id: Some(i64::from(user.user_id)),
            summary: Some("Failure detail recorded".into()),
            details_json: None,
            requires_step_up: false,
            apply_result: "applied".into(),
        },
    )
    .await;
    Ok(detail)
}

/// Completes or corrects the failure coding of a CLOSED work order that is a real failure
/// (`wo::post_close_coding`, decision 2026-12-10): the failure coding right (`ot.edit`) at the work
/// order's site, without the execution-actor rule of the close-out (the work order is no longer
/// executed). The work order stays closed; the change and its audit entry (before → after) are
/// written together.
#[tauri::command]
pub async fn complete_closed_wo_coding(
    input: crate::wo::post_close_coding::PostCloseCodingInput,
    state: State<'_, AppState>,
) -> AppResult<crate::wo::post_close_coding::PostCloseCodingSaved> {
    let user = require_session!(state);
    require_on_wo(&state, user.user_id, crate::rbac::permissions::OT_EDIT, input.wo_id).await?;
    crate::wo::post_close_coding::complete_coding(&state.db, input, i64::from(user.user_id)).await
}

// ═══════════════════════════════════════════════════════════════════════════════
// AA) save_verification — ot.edit (confirmed in a dialog; no step-up)
// ═══════════════════════════════════════════════════════════════════════════════

#[tauri::command]
pub async fn save_verification(
    mut input: closeout::SaveVerificationInput,
    state: State<'_, AppState>,
) -> AppResult<(closeout::WoVerification, crate::wo::domain::WorkOrder)> {
    let user = require_session!(state);
    require_on_wo(&state, user.user_id, crate::rbac::permissions::OT_EDIT, input.wo_id).await?;
    // The verifier is the signed-in user (as the screen sends), never another id.
    input.verified_by_id = i64::from(user.user_id);

    // Only a pass with the return to service confirmed writes the work order row
    // (`closeout::save_verification`); any other review changes none of its fields, so none is
    // recorded (a change made by someone else meanwhile is never credited to the reviewer).
    let writes_wo = input.result == "pass" && input.return_to_service_confirmed;
    let before = if writes_wo {
        queries::get_work_order(&state.db, input.wo_id).await.ok().flatten()
    } else {
        None
    };
    let expected = input.expected_row_version;
    let result = closeout::save_verification(&state.db, input).await?;
    audit::record_wo_change_with_diff(
        &state.db,
        audit::WoAuditInput {
            wo_id: Some(result.1.id),
            action: "verification_saved".into(),
            actor_id: Some(i64::from(user.user_id)),
            summary: Some(
                if result.0.self_verified {
                    "Technical verification recorded by the person who did the work (site rule)"
                } else {
                    "Technical verification recorded"
                }
                .into(),
            ),
            details_json: result
                .0
                .self_verified
                .then(|| serde_json::json!({ "self_verified": true }).to_string()),
            requires_step_up: false,
            apply_result: "applied".into(),
        },
        before.as_ref(),
        Some(&result.1),
        Some(expected),
    )
    .await;
    Ok(result)
}

// ═══════════════════════════════════════════════════════════════════════════════
// AB) close_wo — ot.close (confirmed in a dialog; no step-up)
// ═══════════════════════════════════════════════════════════════════════════════

#[tauri::command]
pub async fn close_wo(
    input: closeout::WoCloseInput,
    state: State<'_, AppState>,
) -> AppResult<crate::wo::domain::WorkOrder> {
    close_wo_impl(state.inner(), input).await
}

pub(crate) async fn close_wo_impl(
    state: &AppState,
    mut input: closeout::WoCloseInput,
) -> AppResult<crate::wo::domain::WorkOrder> {
    let user = require_session!(state);
    // `ot.close` as before, then the execution-actor rule (it never stands in for the right).
    require_execution_on_wo(state, user.user_id, crate::rbac::permissions::OT_CLOSE, input.wo_id).await?;
    // The actor is the signed-in user, never an id sent by the screen.
    input.actor_id = i64::from(user.user_id);

    // Self-signed override (the policy may allow the closer as signer): the password checked is
    // the signed-in user's own, so a lockout it causes ends the session, as every other password
    // check inside a session does (`commands::auth::check_session_password`).
    let self_signed = input.fmeca_parts_override_signed_by_id == Some(input.actor_id)
        && input
            .fmeca_parts_override_signer_password
            .as_deref()
            .is_some_and(|p| !p.trim().is_empty());
    let own_session = if self_signed {
        let id = crate::commands::auth::current_session_db_id(state).await?;
        crate::commands::auth::end_session_if_locked_out(state, &user, &id).await?;
        Some(id)
    } else {
        None
    };

    let result = close_wo_audited(state, &user, input).await;
    // Checked whatever the outcome: the signer password is checked and counted even when the
    // close-out goes through (critical FMECA suggestions with matched parts), so a close that
    // succeeds can still have locked the account. A committed close stays reported as such.
    if let Some(id) = &own_session {
        let locked_out = crate::commands::auth::end_session_if_locked_out(state, &user, id).await;
        if result.is_err() {
            locked_out?;
        }
    }
    result
}

async fn close_wo_audited(
    state: &AppState,
    user: &crate::auth::session_manager::AuthenticatedUser,
    input: closeout::WoCloseInput,
) -> AppResult<crate::wo::domain::WorkOrder> {
    let before = queries::get_work_order(&state.db, input.wo_id).await.ok().flatten();
    let expected = input.expected_row_version;
    match closeout::close_wo(&state.db, input).await {
        Ok(wo) => {
            audit::record_wo_change_with_diff(
                &state.db,
                audit::WoAuditInput {
                    wo_id: Some(wo.id),
                    action: "closed".into(),
                    actor_id: Some(i64::from(user.user_id)),
                    summary: Some("Work order closed".into()),
                    details_json: None,
                    requires_step_up: false,
                    apply_result: "applied".into(),
                },
                before.as_ref(),
                // Read after the close's commit (PM generation, KPI refresh… run in between):
                // not a proof; the work order is read again and must be one version later.
                None,
                Some(expected),
            )
            .await;
            // L1-31: the requester of the request it came from is told the work is done.
            if let Some(di_id) = wo.source_di_id {
                crate::di::notifications::notify_work_done(&state.db, di_id, wo.id, &wo.code).await;
            }
            Ok(wo)
        }
        Err(AppError::ValidationFailed(ref errs)) => {
            let details = serde_json::json!({ "quality_gate_errors": errs }).to_string();
            audit::record_wo_change_event(
                &state.db,
                audit::WoAuditInput {
                    wo_id: None,
                    action: "closed".into(),
                    actor_id: Some(i64::from(user.user_id)),
                    summary: Some("Close blocked: quality gate failed".into()),
                    details_json: Some(details),
                    requires_step_up: false,
                    apply_result: "blocked".into(),
                },
            )
            .await;
            Err(AppError::ValidationFailed(errs.clone()))
        }
        Err(other) => Err(other),
    }
}

// ═══════════════════════════════════════════════════════════════════════════════
// AC) reopen_wo — ot.reopen + step-up
// ═══════════════════════════════════════════════════════════════════════════════

#[tauri::command]
pub async fn reopen_wo(
    mut input: closeout::WoReopenInput,
    state: State<'_, AppState>,
) -> AppResult<crate::wo::domain::WorkOrder> {
    let user = require_session!(state);
    require_on_wo(&state, user.user_id, crate::rbac::permissions::OT_REOPEN, input.wo_id).await?;
    // The actor is the signed-in user, never an id sent by the screen.
    input.actor_id = i64::from(user.user_id);

    // Manual step-up check to record blocked event
    {
        let guard = state.session.read().await;
        if !guard.is_step_up_valid() {
            audit::record_wo_change_event(
                &state.db,
                audit::WoAuditInput {
                    wo_id: Some(input.wo_id),
                    action: "reopened".into(),
                    actor_id: Some(i64::from(user.user_id)),
                    summary: Some("Reopen blocked: step-up verification failed".into()),
                    details_json: None,
                    requires_step_up: true,
                    apply_result: "blocked".into(),
                },
            )
            .await;
            return Err(AppError::StepUpRequired);
        }
    }

    let before = queries::get_work_order(&state.db, input.wo_id).await.ok().flatten();
    let expected = input.expected_row_version;
    let wo = closeout::reopen_wo(&state.db, input).await?;
    audit::record_wo_change_with_diff(
        &state.db,
        audit::WoAuditInput {
            wo_id: Some(wo.id),
            action: "reopened".into(),
            actor_id: Some(i64::from(user.user_id)),
            summary: Some("Work order reopened".into()),
            details_json: None,
            requires_step_up: true,
            apply_result: "applied".into(),
        },
        before.as_ref(),
        Some(&wo),
        Some(expected),
    )
    .await;
    Ok(wo)
}

// ═══════════════════════════════════════════════════════════════════════════════
// AC-2) update_wo_rca — ot.edit
// ═══════════════════════════════════════════════════════════════════════════════

#[tauri::command]
pub async fn update_wo_rca(input: closeout::UpdateWoRcaInput, state: State<'_, AppState>) -> AppResult<i64> {
    let user = require_session!(state);
    // Root cause and corrective action: close-out details, an execution action.
    require_execution_on_wo(&state, user.user_id, crate::rbac::permissions::OT_EDIT, input.wo_id).await?;
    let wo_id = input.wo_id;
    let row_version = closeout::update_wo_rca_by(&state.db, input, Some(i64::from(user.user_id))).await?;
    audit::record_wo_change_event(
        &state.db,
        audit::WoAuditInput {
            wo_id: Some(wo_id),
            action: "rca_updated".into(),
            actor_id: Some(i64::from(user.user_id)),
            summary: Some("Root cause analysis updated".into()),
            details_json: None,
            requires_step_up: false,
            apply_result: "applied".into(),
        },
    )
    .await;
    Ok(row_version)
}

// ═══════════════════════════════════════════════════════════════════════════════
// AD) upload_wo_attachment — ot.edit
// ═══════════════════════════════════════════════════════════════════════════════

#[tauri::command]
pub async fn upload_wo_attachment(
    app: tauri::AppHandle,
    wo_id: i64,
    file_name: String,
    file_bytes: Vec<u8>,
    mime_type: String,
    notes: Option<String>,
    phase: Option<String>,
    state: State<'_, AppState>,
) -> AppResult<attachments::WoAttachment> {
    let user = require_session!(state);
    require_on_wo(&state, user.user_id, crate::rbac::permissions::OT_EDIT, wo_id).await?;

    let app_data_dir = app
        .path()
        .app_data_dir()
        .map_err(|e| AppError::Internal(anyhow::anyhow!("app_data_dir: {e}")))?;

    let input = attachments::WoAttachmentInput {
        wo_id,
        file_name,
        file_bytes,
        mime_type,
        notes,
        uploaded_by_id: i64::from(user.user_id),
        phase,
    };

    let attachment = attachments::save_wo_attachment(&state.db, &app_data_dir, input).await?;
    audit::record_wo_change_event(
        &state.db,
        audit::WoAuditInput {
            wo_id: Some(wo_id),
            action: "attachment_uploaded".into(),
            actor_id: Some(i64::from(user.user_id)),
            summary: Some("Attachment uploaded".into()),
            details_json: None,
            requires_step_up: false,
            apply_result: "applied".into(),
        },
    )
    .await;
    Ok(attachment)
}

// ═══════════════════════════════════════════════════════════════════════════════
// AE) list_wo_attachments — ot.view
// ═══════════════════════════════════════════════════════════════════════════════

#[tauri::command]
pub async fn list_wo_attachments(wo_id: i64, state: State<'_, AppState>) -> AppResult<Vec<attachments::WoAttachment>> {
    let user = require_session!(state);
    require_on_wo_records(&state, user.user_id, crate::rbac::permissions::OT_VIEW, wo_id).await?;
    attachments::list_wo_attachments(&state.db, wo_id).await
}

// ═══════════════════════════════════════════════════════════════════════════════
// AF) delete_wo_attachment — ot.admin
// ═══════════════════════════════════════════════════════════════════════════════

#[tauri::command]
pub async fn delete_wo_attachment(attachment_id: i64, state: State<'_, AppState>) -> AppResult<()> {
    let user = require_session!(state);
    require_on_child(
        &state,
        user.user_id,
        crate::rbac::permissions::OT_ADMIN,
        access::WoChild::Attachment,
        attachment_id,
    )
    .await?;
    attachments::delete_wo_attachment_record(&state.db, attachment_id).await
}

// ═══════════════════════════════════════════════════════════════════════════════
// AG) get_cost_summary — ot.view
// ═══════════════════════════════════════════════════════════════════════════════

#[tauri::command]
pub async fn get_cost_summary(wo_id: i64, state: State<'_, AppState>) -> AppResult<costs::WoCostSummary> {
    let user = require_session!(state);
    require_on_wo_records(&state, user.user_id, crate::rbac::permissions::OT_VIEW, wo_id).await?;
    costs::get_cost_summary(&state.db, wo_id).await
}

// ═══════════════════════════════════════════════════════════════════════════════
// AH) update_service_cost — ot.edit
// ═══════════════════════════════════════════════════════════════════════════════

#[tauri::command]
pub async fn update_service_cost(
    wo_id: i64,
    service_cost: f64,
    expected_row_version: i64,
    state: State<'_, AppState>,
) -> AppResult<i64> {
    let user = require_session!(state);
    // Saved with the close-out details (an execution action): the edit right, then the actor rule.
    require_execution_on_wo(&state, user.user_id, crate::rbac::permissions::OT_EDIT, wo_id).await?;
    let before = queries::get_work_order(&state.db, wo_id).await.ok().flatten();
    let expected = expected_row_version;
    let row_version = costs::update_service_cost(
        &state.db,
        wo_id,
        service_cost,
        expected_row_version,
        i64::from(user.user_id),
    )
    .await?;
    audit::record_wo_change_with_diff(
        &state.db,
        audit::WoAuditInput {
            wo_id: Some(wo_id),
            action: "service_cost_updated".into(),
            actor_id: Some(i64::from(user.user_id)),
            summary: Some(format!("Service cost updated to {service_cost}")),
            details_json: None,
            requires_step_up: false,
            apply_result: "applied".into(),
        },
        before.as_ref(),
        None,
        Some(expected),
    )
    .await;
    Ok(row_version)
}

// ═══════════════════════════════════════════════════════════════════════════════
// AI) get_cost_posting_hook — ot.view
// ═══════════════════════════════════════════════════════════════════════════════

#[tauri::command]
pub async fn get_cost_posting_hook(wo_id: i64, state: State<'_, AppState>) -> AppResult<costs::CostPostingHook> {
    let user = require_session!(state);
    require_on_wo_records(&state, user.user_id, crate::rbac::permissions::OT_VIEW, wo_id).await?;
    costs::get_cost_posting_hook(&state.db, wo_id).await
}

// ═══════════════════════════════════════════════════════════════════════════════
// AJ) get_wo_analytics_snapshot — ot.view
// ═══════════════════════════════════════════════════════════════════════════════

/// Backlog heatmap (PRD §6.5): planned load per day vs crew capacity, unscheduled, overdue and
/// blocked work by delay category.
#[tauri::command]
pub async fn get_wo_backlog_heatmap(
    input: crate::wo::backlog::WoBacklogHeatmapInput,
    state: State<'_, AppState>,
) -> AppResult<crate::wo::backlog::WoBacklogHeatmap> {
    let user = require_session!(state);
    let scope = require_anywhere(&state, user.user_id, crate::rbac::permissions::OT_VIEW).await?;
    // The work orders and the crews of the user's sites (plant-wide: all of them, as before).
    crate::wo::backlog::get_wo_backlog_heatmap_in_scope(&state.db, input, &scope).await
}

#[tauri::command]
pub async fn get_wo_analytics_snapshot(
    wo_id: i64,
    state: State<'_, AppState>,
) -> AppResult<analytics::WoAnalyticsSnapshot> {
    let user = require_session!(state);
    require_on_wo_records(&state, user.user_id, crate::rbac::permissions::OT_VIEW, wo_id).await?;
    analytics::get_wo_analytics_snapshot(&state.db, wo_id).await
}

// ═══════════════════════════════════════════════════════════════════════════════
// AK) get_wo_stats — ot.view
// ═══════════════════════════════════════════════════════════════════════════════

#[tauri::command]
pub async fn get_wo_stats(state: State<'_, AppState>) -> AppResult<stats::WoStatsPayload> {
    let user = require_session!(state);
    let scope = require_anywhere(&state, user.user_id, crate::rbac::permissions::OT_VIEW).await?;
    // Figures over the work orders of the user's sites only (rule §2.8).
    stats::get_wo_stats_in_scope(&state.db, &access::ScopeSql::of(&scope)).await
}

// ═══════════════════════════════════════════════════════════════════════════════
// AL) list_wo_change_events — ot.view (per-WO audit timeline)
// ═══════════════════════════════════════════════════════════════════════════════

#[tauri::command]
pub async fn list_wo_change_events(
    wo_id: i64,
    limit: Option<i64>,
    state: State<'_, AppState>,
) -> AppResult<Vec<audit::WoChangeEvent>> {
    let user = require_session!(state);
    require_on_wo_records(&state, user.user_id, crate::rbac::permissions::OT_VIEW, wo_id).await?;
    // The WO's change events and the audit-trail events about it (close-out, imported history).
    audit::list_wo_history(&state.db, wo_id, limit.unwrap_or(50)).await
}

// ═══════════════════════════════════════════════════════════════════════════════
// AM) list_all_wo_change_events — ot.admin (global audit log)
// ═══════════════════════════════════════════════════════════════════════════════

#[tauri::command]
pub async fn list_all_wo_change_events(
    filter: audit::WoAuditFilter,
    state: State<'_, AppState>,
) -> AppResult<Vec<audit::WoChangeEvent>> {
    let user = require_session!(state);
    let scope = require_anywhere(&state, user.user_id, crate::rbac::permissions::OT_ADMIN).await?;
    // The events of the work orders of the user's sites (no work order: plant-wide users only).
    audit::list_all_wo_change_events_in_scope(&state.db, filter, &access::ScopeSql::of(&scope)).await
}

// ═══════════════════════════════════════════════════════════════════════════════
// set_wo_requires_shutdown — ot.edit (a planning field, like plan_wo)
// ═══════════════════════════════════════════════════════════════════════════════

/// Flags (or unflags) a work order being prepared as needing the equipment stopped; planning then
/// checks it against shutdown windows like a PM plan.
#[tauri::command]
pub async fn set_wo_requires_shutdown(
    wo_id: i64,
    requires_shutdown: bool,
    expected_row_version: i64,
    state: State<'_, AppState>,
) -> AppResult<crate::wo::domain::WorkOrder> {
    let user = require_session!(state);
    require_on_wo(&state, user.user_id, crate::rbac::permissions::OT_EDIT, wo_id).await?;
    let before = queries::get_work_order(&state.db, wo_id).await.ok().flatten();
    let expected = expected_row_version;
    let wo = crate::wo::workflow::actions::schedule::save_shutdown_requirement(
        &state.db,
        wo_id,
        requires_shutdown,
        expected_row_version,
        i64::from(user.user_id),
    )
    .await?;
    audit::record_wo_change_with_diff(
        &state.db,
        audit::WoAuditInput {
            wo_id: Some(wo.id),
            action: if requires_shutdown {
                "shutdown_required_set".into()
            } else {
                "shutdown_required_cleared".into()
            },
            actor_id: Some(i64::from(user.user_id)),
            summary: Some(if requires_shutdown {
                "Work order flagged as needing a shutdown".into()
            } else {
                "Work order no longer needs a shutdown".into()
            }),
            details_json: None,
            requires_step_up: false,
            apply_result: "applied".into(),
        },
        before.as_ref(),
        Some(&wo),
        Some(expected),
    )
    .await;
    Ok(wo)
}

// ═══════════════════════════════════════════════════════════════════════════════
// AI) contractor work on the work order — ot.view / ot.edit
// ═══════════════════════════════════════════════════════════════════════════════

/// Contractor, order reference, hours and cost of one work order.
#[tauri::command]
pub async fn get_wo_subcontracting(
    wo_id: i64,
    state: State<'_, AppState>,
) -> AppResult<crate::wo::subcontracting::WoSubcontracting> {
    let user = require_session!(state);
    require_on_wo_records(&state, user.user_id, crate::rbac::permissions::OT_VIEW, wo_id).await?;
    crate::wo::subcontracting::get_wo_subcontracting(&state.db, wo_id).await
}

/// Active contractors the work order screen offers (name, contract number and state).
#[tauri::command]
pub async fn list_wo_contractor_options(
    state: State<'_, AppState>,
) -> AppResult<Vec<crate::wo::subcontracting::WoContractorOption>> {
    let user = require_session!(state);
    require_permission!(state, &user, crate::rbac::permissions::OT_VIEW, PermissionScope::Global);
    crate::wo::subcontracting::list_wo_contractor_options(&state.db).await
}

/// Saves the contractor, its order reference, hours and cost on the work order (an execution
/// action: the edit right, then the actor rule).
#[tauri::command]
pub async fn set_wo_subcontracting(
    input: crate::wo::subcontracting::SetWoSubcontractingInput,
    state: State<'_, AppState>,
) -> AppResult<crate::wo::subcontracting::WoSubcontracting> {
    let user = require_session!(state);
    require_execution_on_wo(&state, user.user_id, crate::rbac::permissions::OT_EDIT, input.wo_id).await?;
    let before = queries::get_work_order(&state.db, input.wo_id).await.ok().flatten();
    let wo_id = input.wo_id;
    let expected = input.expected_row_version;
    let summary = format!(
        "Contractor updated (company {}, cost {}{})",
        input
            .external_company_id
            .map_or_else(|| "none".to_string(), |id| id.to_string()),
        input.service_cost.unwrap_or(0.0),
        match input.under_warranty {
            Some(true) => ", under warranty",
            Some(false) => ", not under warranty",
            None => "",
        }
    );
    let saved = crate::wo::subcontracting::set_wo_subcontracting(&state.db, input).await?;
    audit::record_wo_change_with_diff(
        &state.db,
        audit::WoAuditInput {
            wo_id: Some(wo_id),
            action: "service_cost_updated".into(),
            actor_id: Some(i64::from(user.user_id)),
            summary: Some(summary),
            details_json: None,
            requires_step_up: false,
            apply_result: "applied".into(),
        },
        before.as_ref(),
        None,
        Some(expected),
    )
    .await;
    Ok(saved)
}
