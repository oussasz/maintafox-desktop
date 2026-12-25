use chrono::{DateTime, Duration, Utc};
use sea_orm::{ConnectionTrait, DatabaseConnection, DbBackend, Statement, TransactionTrait};
use serde_json::{json, Value};

use crate::activity::emitter::{emit_activity_event, ActivityEventInput};
use crate::di::queries::{create_intervention_request, DiCreateInput};
use crate::errors::{AppError, AppResult};
use crate::notifications::emitter::{
    emit_device_event_with, emit_event_with as emit_notification_event_with, NotificationEventInput,
    NotificationMessage,
};
use crate::pm::access::{occurrence_view_filter, plan_access_node_sql, plan_view_filter};
use crate::pm::domain::{
    CreatePmPlanInput, CreatePmPlanVersionInput, ExecutePmOccurrenceInput, ExecutePmOccurrenceResult,
    GeneratePmOccurrencesInput, GeneratePmOccurrencesResult, PmDueMetrics, PmEffortVarianceKpi, PmExecution,
    PmExecutionFilter, PmExecutionFindingInput, PmFinding, PmGovernanceKpiInput, PmGovernanceKpiReport, PmOccurrence,
    PmOccurrenceFilter, PmPlan, PmPlanFilter, PmPlanVersion, PmPlanningCandidate, PmPlanningReadinessBlocker,
    PmPlanningReadinessInput, PmPlanningReadinessProjection, PmRateKpi, PmRecurringFinding, PmRecurringFindingsInput,
    PublishPmPlanVersionInput, TransitionPmOccurrenceInput, TransitionPmPlanLifecycleInput, UpdatePmPlanInput,
    UpdatePmPlanVersionInput,
};
use crate::pm::due_day::{PmDays, PM_WORK_FINISHED_SQL};
use crate::wo::domain::WoCreateInput;
use crate::wo::queries as wo_queries;
use crate::wo::types::resolve_work_order_type_code_by_id;

const STRATEGY_TYPES: &[&str] = &["fixed", "floating", "meter", "event", "condition"];
const ASSET_SCOPE_TYPES: &[&str] = &["equipment", "family", "location", "criticality_group"];
const PLAN_LIFECYCLE: &[&str] = &["draft", "proposed", "approved", "active", "suspended", "retired"];

fn parse_bool_to_i64(value: Option<bool>, default_true: bool) -> i64 {
    match value {
        Some(true) => 1,
        Some(false) => 0,
        None => i64::from(default_true),
    }
}

fn normalize_strategy_type(value: &str) -> AppResult<String> {
    let normalized = value.trim().to_lowercase();
    if STRATEGY_TYPES.contains(&normalized.as_str()) {
        Ok(normalized)
    } else {
        Err(AppError::ValidationFailed(vec![format!(
            "GATE_PM_STRATEGY_INVALID: Unsupported PM strategy type '{value}'."
        )]))
    }
}

fn normalize_asset_scope_type(value: &str) -> AppResult<String> {
    let normalized = value.trim().to_lowercase();
    if ASSET_SCOPE_TYPES.contains(&normalized.as_str()) {
        Ok(normalized)
    } else {
        Err(AppError::ValidationFailed(vec![format!(
            "GATE_PM_SCOPE_TYPE_INVALID: Unsupported PM asset scope type '{value}'."
        )]))
    }
}

fn normalize_lifecycle_status(value: &str) -> AppResult<String> {
    let normalized = value.trim().to_lowercase();
    if PLAN_LIFECYCLE.contains(&normalized.as_str()) {
        Ok(normalized)
    } else {
        Err(AppError::ValidationFailed(vec![format!(
            "GATE_PM_STATUS_INVALID: Unsupported PM lifecycle status '{value}'."
        )]))
    }
}

pub(crate) fn lifecycle_transition_allowed(current: &str, next: &str) -> bool {
    matches!(
        (current, next),
        ("draft", "proposed")
            | ("draft", "retired")
            | ("proposed", "draft")
            | ("proposed", "approved")
            | ("proposed", "retired")
            | ("approved", "active")
            | ("approved", "suspended")
            | ("approved", "retired")
            | ("active", "suspended")
            | ("active", "retired")
            | ("suspended", "active")
            | ("suspended", "retired")
    )
}

fn validate_rfc3339(ts: &str, field: &str) -> AppResult<()> {
    DateTime::parse_from_rfc3339(ts).map_err(|_| {
        AppError::ValidationFailed(vec![format!(
            "GATE_PM_DATE_INVALID: {field} must be a valid RFC3339 timestamp."
        )])
    })?;
    Ok(())
}

fn validate_effective_window(effective_from: &str, effective_to: Option<&str>) -> AppResult<()> {
    validate_rfc3339(effective_from, "effective_from")?;
    if let Some(effective_to) = effective_to {
        validate_rfc3339(effective_to, "effective_to")?;
        if DateTime::parse_from_rfc3339(effective_to)
            .map(|v| v.with_timezone(&Utc))
            .map_err(|_| {
                AppError::ValidationFailed(vec![
                    "GATE_PM_DATE_INVALID: effective_to must be a valid RFC3339 timestamp.".to_string(),
                ])
            })?
            < DateTime::parse_from_rfc3339(effective_from)
                .map(|v| v.with_timezone(&Utc))
                .map_err(|_| {
                    AppError::ValidationFailed(vec![
                        "GATE_PM_DATE_INVALID: effective_from must be a valid RFC3339 timestamp.".to_string(),
                    ])
                })?
        {
            return Err(AppError::ValidationFailed(vec![
                "GATE_PM_DATE_ORDER: effective_to must be >= effective_from.".to_string(),
            ]));
        }
    }
    Ok(())
}

async fn ensure_lookup_value_in_domain(
    db: &impl ConnectionTrait,
    value_id: i64,
    expected_domain_key: &str,
    field_name: &str,
) -> AppResult<()> {
    let row = db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT ld.domain_key
             FROM lookup_values lv
             JOIN lookup_domains ld ON ld.id = lv.domain_id
             WHERE lv.id = ? AND lv.deleted_at IS NULL",
            [value_id.into()],
        ))
        .await?;
    let Some(row) = row else {
        return Err(AppError::ValidationFailed(vec![format!(
            "GATE_PM_REFERENCE_INVALID: {field_name} does not exist."
        )]));
    };
    let domain_key: String = row.try_get("", "domain_key")?;
    if domain_key != expected_domain_key {
        return Err(AppError::ValidationFailed(vec![format!(
            "GATE_PM_REFERENCE_INVALID: {field_name} must reference domain '{expected_domain_key}'."
        )]));
    }
    Ok(())
}

async fn validate_required_skills_json(db: &impl ConnectionTrait, input: Option<&str>) -> AppResult<()> {
    let Some(raw) = input else {
        return Ok(());
    };
    let parsed = serde_json::from_str::<Value>(raw).map_err(|_| {
        AppError::ValidationFailed(vec![
            "GATE_PM_DEFINITION_INVALID: required_skills_json must be valid JSON.".to_string(),
        ])
    })?;
    let Some(codes) = parsed.as_array() else {
        return Err(AppError::ValidationFailed(vec![
            "GATE_PM_DEFINITION_INVALID: required_skills_json must be an array of skill codes.".to_string(),
        ]));
    };
    for code in codes {
        let Some(code) = code.as_str() else {
            return Err(AppError::ValidationFailed(vec![
                "GATE_PM_DEFINITION_INVALID: required_skills_json must contain strings only.".to_string(),
            ]));
        };
        let row = db
            .query_one(Statement::from_sql_and_values(
                DbBackend::Sqlite,
                "SELECT COUNT(*) AS cnt
                 FROM reference_values rv
                 JOIN reference_sets rs ON rs.id = rv.set_id
                 JOIN reference_domains rd ON rd.id = rs.domain_id
                 WHERE rd.code = 'PERSONNEL.SKILLS' AND rs.status = 'published' AND rv.is_active = 1 AND rv.code = ?",
                [code.to_string().into()],
            ))
            .await?
            .ok_or_else(|| AppError::Internal(anyhow::anyhow!("skills validation row missing")))?;
        let cnt: i64 = row.try_get("", "cnt")?;
        if cnt == 0 {
            return Err(AppError::ValidationFailed(vec![format!(
                "GATE_PM_SKILL_UNKNOWN: Skill code '{code}' is not published in PERSONNEL.SKILLS."
            )]));
        }
    }
    Ok(())
}

/// Checks a usage (meter) specification: a chosen active `asset_meter_id`, or a meter type
/// (`meter_type`, legacy `meter_source`) resolved per asset at generation time; with an absolute
/// `threshold_value` (chosen meter only) or a recurring `interval_value`.
///
/// `meter_may_be_unset`: a spec naming neither a meter nor a meter type is accepted (still with
/// its interval or threshold) — only for the draft of a duplicated plan whose target asset has no
/// meter of the source meter's unit; publishing it stays refused until a meter is chosen
/// ([`ensure_meter_chosen`]).
async fn validate_meter_spec(
    db: &impl ConnectionTrait,
    spec: &serde_json::Map<String, Value>,
    allow_absolute: bool,
    meter_may_be_unset: bool,
) -> AppResult<()> {
    let meter_id = spec.get("asset_meter_id").and_then(Value::as_i64).unwrap_or(0);
    let threshold_value = spec.get("threshold_value").and_then(Value::as_f64).unwrap_or(0.0);
    let interval_value = spec.get("interval_value").and_then(Value::as_f64).unwrap_or(0.0);
    if let Some(start) = spec.get("start_reading") {
        if !start.is_null() && start.as_f64().map(|r| r < 0.0).unwrap_or(true) {
            return Err(AppError::ValidationFailed(vec![
                "GATE_PM_START_READING_INVALID: start_reading must be a number >= 0.".to_string(),
            ]));
        }
    }
    if meter_id > 0 {
        let exists = db
            .query_one(Statement::from_sql_and_values(
                DbBackend::Sqlite,
                "SELECT id FROM equipment_meters WHERE id = ? AND is_active = 1",
                [meter_id.into()],
            ))
            .await?;
        if exists.is_none() {
            return Err(AppError::ValidationFailed(vec![
                "GATE_PM_METER_UNKNOWN: Meter trigger references unknown or inactive asset meter.".to_string(),
            ]));
        }
        if interval_value > 0.0 || (allow_absolute && threshold_value > 0.0) {
            return Ok(());
        }
        return Err(AppError::ValidationFailed(vec![
            "GATE_PM_METER_INTERVAL_REQUIRED: Meter trigger on an asset meter requires interval_value > 0 (or threshold_value > 0).".to_string(),
        ]));
    }
    let meter_type = spec
        .get("meter_type")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|t| !t.is_empty());
    let meter_source = spec
        .get("meter_source")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .trim()
        .to_lowercase();
    let has_type = meter_type.is_some() || matches!(meter_source.as_str(), "odometer" | "operating_hours");
    if !has_type && meter_may_be_unset {
        if interval_value > 0.0 || (allow_absolute && threshold_value > 0.0) {
            return Ok(());
        }
        return Err(AppError::ValidationFailed(vec![
            "GATE_PM_METER_INTERVAL_REQUIRED: Meter trigger requires interval_value > 0 (or threshold_value > 0)."
                .to_string(),
        ]));
    }
    if !has_type || interval_value <= 0.0 {
        return Err(AppError::ValidationFailed(vec![
            "GATE_PM_METER_INTERVAL_REQUIRED: Meter trigger requires an asset meter or a meter type, and interval_value > 0.".to_string(),
        ]));
    }
    if let Some(meter_type) = meter_type {
        let known = db
            .query_one(Statement::from_sql_and_values(
                DbBackend::Sqlite,
                "SELECT lv.id FROM lookup_values lv
                 JOIN lookup_domains ld ON ld.id = lv.domain_id
                 WHERE ld.domain_key = 'equipment.meter_type' AND UPPER(lv.code) = UPPER(?)
                   AND lv.deleted_at IS NULL",
                [meter_type.to_string().into()],
            ))
            .await?;
        if known.is_none() {
            return Err(AppError::ValidationFailed(vec![format!(
                "GATE_PM_METER_TYPE_UNKNOWN: Unknown meter type '{meter_type}'."
            )]));
        }
    }
    Ok(())
}

/// The meter spec of a trigger: the whole definition of a `meter` plan, the optional `meter`
/// block (whichever comes first) of a `fixed` / `floating` plan; `None` otherwise.
pub(crate) fn meter_spec_of<'a>(
    strategy_type: &str,
    trigger: &'a serde_json::Map<String, Value>,
) -> Option<&'a serde_json::Map<String, Value>> {
    match strategy_type {
        "meter" => Some(trigger),
        "fixed" | "floating" => trigger.get("meter").and_then(Value::as_object),
        _ => None,
    }
}

/// Whether a trigger counts on a meter that is not chosen yet: neither an asset meter nor a meter
/// type (only a duplicated plan's draft can be in that state, see [`validate_meter_spec`]).
pub(crate) fn meter_choice_missing(strategy_type: &str, trigger_definition_json: &str) -> bool {
    let Ok(Value::Object(trigger)) = serde_json::from_str::<Value>(trigger_definition_json) else {
        return false;
    };
    let Some(spec) = meter_spec_of(strategy_type, &trigger) else {
        return false;
    };
    let has_meter = spec.get("asset_meter_id").and_then(Value::as_i64).unwrap_or(0) > 0;
    let has_type = spec
        .get("meter_type")
        .and_then(Value::as_str)
        .is_some_and(|t| !t.trim().is_empty());
    let has_source = matches!(
        spec.get("meter_source")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .trim()
            .to_lowercase()
            .as_str(),
        "odometer" | "operating_hours"
    );
    !(has_meter || has_type || has_source)
}

/// Publishing refused while the trigger's meter is not chosen (L6-11: a plan duplicated onto an
/// asset without a meter of the same unit).
fn ensure_meter_chosen(strategy_type: &str, trigger_definition_json: &str) -> AppResult<()> {
    if meter_choice_missing(strategy_type, trigger_definition_json) {
        return Err(AppError::ValidationFailed(vec![
            "GATE_PM_METER_REQUIRED: Choose the meter of the trigger before publishing this version.".to_string(),
        ]));
    }
    Ok(())
}

async fn validate_trigger_definition_with(
    db: &impl ConnectionTrait,
    strategy_type: &str,
    trigger_definition_json: &str,
    meter_may_be_unset: bool,
) -> AppResult<()> {
    let parsed = serde_json::from_str::<Value>(trigger_definition_json).map_err(|_| {
        AppError::ValidationFailed(vec![
            "GATE_PM_DEFINITION_INVALID: trigger_definition_json must be valid JSON.".to_string(),
        ])
    })?;
    let Some(obj) = parsed.as_object() else {
        return Err(AppError::ValidationFailed(vec![
            "GATE_PM_DEFINITION_INVALID: trigger_definition_json must be an object.".to_string(),
        ]));
    };
    crate::pm::schedule::parse_tolerance(obj)?;
    match strategy_type {
        "fixed" | "floating" => {
            crate::pm::schedule::parse_recurrence(obj)?;
            if let Some(meter) = obj.get("meter").filter(|m| !m.is_null()) {
                let Some(meter) = meter.as_object() else {
                    return Err(AppError::ValidationFailed(vec![
                        "GATE_PM_DEFINITION_INVALID: meter (whichever comes first) must be an object.".to_string(),
                    ]));
                };
                validate_meter_spec(db, meter, false, meter_may_be_unset).await?;
            }
        }
        "meter" => validate_meter_spec(db, obj, true, meter_may_be_unset).await?,
        "event" => {
            let code = obj.get("event_code").and_then(Value::as_str).unwrap_or_default();
            if code.trim().is_empty() {
                return Err(AppError::ValidationFailed(vec![
                    "GATE_PM_TRIGGER_FIELD_REQUIRED: Event trigger requires event_code.".to_string(),
                ]));
            }
        }
        "condition" => {
            let code = obj.get("condition_code").and_then(Value::as_str).unwrap_or_default();
            if code.trim().is_empty() {
                return Err(AppError::ValidationFailed(vec![
                    "GATE_PM_TRIGGER_FIELD_REQUIRED: Condition trigger requires condition_code.".to_string(),
                ]));
            }
        }
        _ => {}
    }
    Ok(())
}

fn decode_pm_plan_row(row: &sea_orm::QueryResult) -> AppResult<PmPlan> {
    Ok(PmPlan {
        id: row.try_get("", "id")?,
        code: row.try_get("", "code")?,
        title: row.try_get("", "title")?,
        description: row.try_get("", "description")?,
        asset_scope_type: row.try_get("", "asset_scope_type")?,
        asset_scope_id: row.try_get("", "asset_scope_id")?,
        strategy_type: row.try_get("", "strategy_type")?,
        criticality_value_id: row.try_get("", "criticality_value_id")?,
        criticality_code: row.try_get("", "criticality_code")?,
        criticality_label: row.try_get("", "criticality_label")?,
        assigned_team_id: row.try_get("", "assigned_team_id")?,
        assigned_team_code: row.try_get::<Option<String>>("", "assigned_team_code").unwrap_or(None),
        assigned_team_name: row.try_get::<Option<String>>("", "assigned_team_name").unwrap_or(None),
        assigned_team_label: row.try_get::<Option<String>>("", "assigned_team_label").unwrap_or(None),
        requires_shutdown: row.try_get("", "requires_shutdown")?,
        requires_permit: row.try_get("", "requires_permit")?,
        is_active: row.try_get("", "is_active")?,
        lifecycle_status: row.try_get("", "lifecycle_status")?,
        current_version_id: row.try_get("", "current_version_id")?,
        row_version: row.try_get("", "row_version")?,
        created_at: row.try_get("", "created_at")?,
        updated_at: row.try_get("", "updated_at")?,
        asset_code: row.try_get("", "asset_code")?,
        asset_name: row.try_get("", "asset_name")?,
        asset_scope_label: row.try_get("", "asset_scope_label")?,
        source_decision_to_review: row.try_get("", "source_decision_to_review")?,
        access_node_id: row.try_get("", "access_node_id")?,
        created_by_name: row.try_get("", "created_by_name")?,
        proposed_by_name: row.try_get("", "proposed_by_name")?,
        proposed_at: row.try_get("", "proposed_at")?,
        approved_by_name: row.try_get("", "approved_by_name")?,
        approved_at: row.try_get("", "approved_at")?,
        self_approved: row.try_get("", "self_approved")?,
    })
}

/// A version as read by the screens, with who created and published it (names, never ids).
const VERSION_SELECT: &str = "SELECT v.id, v.pm_plan_id, \
        (SELECT n.display_no FROM pm_plan_version_numbers n WHERE n.id = v.id) AS version_no, v.status, \
        v.effective_from, v.effective_to, v.trigger_definition_json, v.task_package_json, v.required_parts_json, \
        v.required_skills_json, v.required_tools_json, v.estimated_duration_hours, v.planned_crew_size, \
        v.estimated_labor_cost, v.estimated_parts_cost, v.estimated_service_cost, v.change_reason, v.row_version, \
        v.created_at, v.updated_at, \
        COALESCE(NULLIF(TRIM(ucr.display_name), ''), ucr.username) AS created_by_name, \
        COALESCE(NULLIF(TRIM(upb.display_name), ''), upb.username) AS published_by_name, \
        v.published_at, v.self_published \
     FROM pm_plan_versions v \
     LEFT JOIN user_accounts ucr ON ucr.id = v.created_by_id \
     LEFT JOIN user_accounts upb ON upb.id = v.published_by_id";

fn decode_pm_plan_version_row(row: &sea_orm::QueryResult) -> AppResult<PmPlanVersion> {
    Ok(PmPlanVersion {
        id: row.try_get("", "id")?,
        pm_plan_id: row.try_get("", "pm_plan_id")?,
        version_no: row.try_get("", "version_no")?,
        status: row.try_get("", "status")?,
        effective_from: row.try_get("", "effective_from")?,
        effective_to: row.try_get("", "effective_to")?,
        trigger_definition_json: row.try_get("", "trigger_definition_json")?,
        task_package_json: row.try_get("", "task_package_json")?,
        required_parts_json: row.try_get("", "required_parts_json")?,
        required_skills_json: row.try_get("", "required_skills_json")?,
        required_tools_json: row.try_get("", "required_tools_json")?,
        estimated_duration_hours: row.try_get("", "estimated_duration_hours")?,
        planned_crew_size: row.try_get("", "planned_crew_size")?,
        estimated_labor_cost: row.try_get("", "estimated_labor_cost")?,
        estimated_parts_cost: row.try_get("", "estimated_parts_cost")?,
        estimated_service_cost: row.try_get("", "estimated_service_cost")?,
        change_reason: row.try_get("", "change_reason")?,
        row_version: row.try_get("", "row_version")?,
        created_at: row.try_get("", "created_at")?,
        updated_at: row.try_get("", "updated_at")?,
        created_by_name: row.try_get("", "created_by_name")?,
        published_by_name: row.try_get("", "published_by_name")?,
        published_at: row.try_get("", "published_at")?,
        self_published: row.try_get("", "self_published")?,
    })
}

pub async fn list_pm_plans(db: &DatabaseConnection, filter: PmPlanFilter) -> AppResult<Vec<PmPlan>> {
    list_pm_plans_scoped(db, filter, &crate::auth::scope::AccessScope::Everywhere).await
}

/// [`list_pm_plans`] limited to the plans a reader holding `pm.view` in `scope` sees
/// (`pm::access::plan_view_filter`: their sites, and every family / criticality-group plan).
pub async fn list_pm_plans_scoped(
    db: &DatabaseConnection,
    _filter: PmPlanFilter,
    scope: &crate::auth::scope::AccessScope,
) -> AppResult<Vec<PmPlan>> {
    let node_sql = plan_access_node_sql("p");
    let visible = plan_view_filter(scope, "p");
    let rows = db.query_all(Statement::from_sql_and_values(DbBackend::Sqlite,
        format!("SELECT p.id,p.code,p.title,p.description,p.asset_scope_type,p.asset_scope_id,p.strategy_type,
                p.criticality_value_id,lv.code AS criticality_code,lv.label AS criticality_label,p.assigned_team_id,
                tm.code AS assigned_team_code, tm.name AS assigned_team_name,
                CASE
                  WHEN tm.code IS NOT NULL AND tm.name IS NOT NULL THEN tm.code || ' — ' || tm.name
                  ELSE COALESCE(tm.name, tm.code)
                END AS assigned_team_label,
                p.requires_shutdown,p.requires_permit,p.is_active,p.lifecycle_status,p.current_version_id,p.row_version,p.created_at,p.updated_at,
                eq.asset_id_code AS asset_code, eq.name AS asset_name,
                CASE p.asset_scope_type
                  WHEN 'family' THEN (SELECT rv.label FROM reference_values rv WHERE rv.id = p.asset_scope_id)
                  WHEN 'location' THEN (SELECT n.name FROM org_nodes n WHERE n.id = p.asset_scope_id)
                  WHEN 'criticality_group' THEN (SELECT lv2.label FROM lookup_values lv2 WHERE lv2.id = p.asset_scope_id)
                END AS asset_scope_label,
                EXISTS (SELECT 1 FROM pm_plan_versions cv
                         WHERE cv.id = p.current_version_id AND cv.source_type = 'reliability_study_decision'
                           AND NOT EXISTS (SELECT 1 FROM reliability_study_decisions d
                                            WHERE d.id = cv.source_id AND d.status = 'applied'
                                              AND d.linked_pm_plan_version_id = cv.id
                                              AND d.sync_refused_at IS NULL)) AS source_decision_to_review,
                {node_sql} AS access_node_id,
                COALESCE(NULLIF(TRIM(ucr.display_name), ''), ucr.username) AS created_by_name,
                COALESCE(NULLIF(TRIM(upr.display_name), ''), upr.username) AS proposed_by_name, p.proposed_at,
                COALESCE(NULLIF(TRIM(uap.display_name), ''), uap.username) AS approved_by_name, p.approved_at, p.self_approved
         FROM pm_plans p
         LEFT JOIN user_accounts ucr ON ucr.id = p.created_by_id
         LEFT JOIN user_accounts upr ON upr.id = p.proposed_by_id
         LEFT JOIN user_accounts uap ON uap.id = p.approved_by_id
         LEFT JOIN lookup_values lv ON lv.id = p.criticality_value_id
         LEFT JOIN teams tm ON tm.id = p.assigned_team_id AND tm.deleted_at IS NULL
         LEFT JOIN equipment eq ON eq.id = p.asset_scope_id AND p.asset_scope_type = 'equipment'
         WHERE {}
         ORDER BY p.code", visible.predicate), visible.binds)).await?;
    rows.iter().map(decode_pm_plan_row).collect()
}

pub async fn get_pm_plan(db: &impl ConnectionTrait, plan_id: i64) -> AppResult<PmPlan> {
    let node_sql = plan_access_node_sql("p");
    let row = db.query_one(Statement::from_sql_and_values(DbBackend::Sqlite,
        format!("SELECT p.id,p.code,p.title,p.description,p.asset_scope_type,p.asset_scope_id,p.strategy_type,
                p.criticality_value_id,lv.code AS criticality_code,lv.label AS criticality_label,p.assigned_team_id,
                tm.code AS assigned_team_code, tm.name AS assigned_team_name,
                CASE
                  WHEN tm.code IS NOT NULL AND tm.name IS NOT NULL THEN tm.code || ' — ' || tm.name
                  ELSE COALESCE(tm.name, tm.code)
                END AS assigned_team_label,
                p.requires_shutdown,p.requires_permit,p.is_active,p.lifecycle_status,p.current_version_id,p.row_version,p.created_at,p.updated_at,
                eq.asset_id_code AS asset_code, eq.name AS asset_name,
                CASE p.asset_scope_type
                  WHEN 'family' THEN (SELECT rv.label FROM reference_values rv WHERE rv.id = p.asset_scope_id)
                  WHEN 'location' THEN (SELECT n.name FROM org_nodes n WHERE n.id = p.asset_scope_id)
                  WHEN 'criticality_group' THEN (SELECT lv2.label FROM lookup_values lv2 WHERE lv2.id = p.asset_scope_id)
                END AS asset_scope_label,
                EXISTS (SELECT 1 FROM pm_plan_versions cv
                         WHERE cv.id = p.current_version_id AND cv.source_type = 'reliability_study_decision'
                           AND NOT EXISTS (SELECT 1 FROM reliability_study_decisions d
                                            WHERE d.id = cv.source_id AND d.status = 'applied'
                                              AND d.linked_pm_plan_version_id = cv.id
                                              AND d.sync_refused_at IS NULL)) AS source_decision_to_review,
                {node_sql} AS access_node_id,
                COALESCE(NULLIF(TRIM(ucr.display_name), ''), ucr.username) AS created_by_name,
                COALESCE(NULLIF(TRIM(upr.display_name), ''), upr.username) AS proposed_by_name, p.proposed_at,
                COALESCE(NULLIF(TRIM(uap.display_name), ''), uap.username) AS approved_by_name, p.approved_at, p.self_approved
         FROM pm_plans p
         LEFT JOIN user_accounts ucr ON ucr.id = p.created_by_id
         LEFT JOIN user_accounts upr ON upr.id = p.proposed_by_id
         LEFT JOIN user_accounts uap ON uap.id = p.approved_by_id
         LEFT JOIN lookup_values lv ON lv.id = p.criticality_value_id
         LEFT JOIN teams tm ON tm.id = p.assigned_team_id AND tm.deleted_at IS NULL
         LEFT JOIN equipment eq ON eq.id = p.asset_scope_id AND p.asset_scope_type = 'equipment'
         WHERE p.id = ?"), [plan_id.into()])).await?
        .ok_or_else(|| AppError::NotFound{entity:"pm_plan".to_string(), id:plan_id.to_string()})?;
    decode_pm_plan_row(&row)
}

/// `actor_id`: the session user, recorded as the plan's creator and the person of its last change.
pub async fn create_pm_plan(db: &DatabaseConnection, input: CreatePmPlanInput, actor_id: i64) -> AppResult<PmPlan> {
    let tx = db.begin().await?;
    let plan_id = create_pm_plan_in(&tx, input, actor_id).await?;
    tx.commit().await?;
    get_pm_plan(db, plan_id).await
}

/// The plan code as stored: trimmed, upper case (the rule of every new plan).
pub(crate) fn normalize_plan_code(code: &str) -> String {
    code.trim().to_uppercase()
}

/// [`create_pm_plan`] inside the caller's transaction (a duplicated plan is created with its
/// first version and its audit entry together, `pm::duplicate`); returns the new plan id.
pub(crate) async fn create_pm_plan_in(
    tx: &impl ConnectionTrait,
    input: CreatePmPlanInput,
    actor_id: i64,
) -> AppResult<i64> {
    let code = normalize_plan_code(&input.code);
    let title = input.title.trim().to_string();
    if code.is_empty() || title.is_empty() {
        return Err(AppError::ValidationFailed(vec![
            "GATE_PM_PLAN_CODE_TITLE_REQUIRED: PM plan code and title are required.".to_string(),
        ]));
    }
    let strategy_type = normalize_strategy_type(&input.strategy_type)?;
    let asset_scope_type = normalize_asset_scope_type(&input.asset_scope_type)?;
    if let Some(v) = input.criticality_value_id {
        ensure_lookup_value_in_domain(tx, v, "equipment.criticality", "criticality_value_id").await?;
    }
    if let Some(team_id) = input.assigned_team_id {
        crate::repository::team_repository::assert_active_crew_exists(tx, team_id).await?;
    }
    tx.execute(Statement::from_sql_and_values(DbBackend::Sqlite,
        "INSERT INTO pm_plans (entity_sync_id,code,title,description,asset_scope_type,asset_scope_id,strategy_type,criticality_value_id,assigned_team_id,requires_shutdown,requires_permit,is_active,lifecycle_status,row_version,created_by_id,changed_by_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', 1, ?, ?)",
        [crate::sync::identity::new_entity_sync_id().into(),code.clone().into(),title.into(),input.description.into(),asset_scope_type.into(),input.asset_scope_id.into(),strategy_type.into(),input.criticality_value_id.into(),input.assigned_team_id.into(),i64::from(input.requires_shutdown).into(),i64::from(input.requires_permit).into(),parse_bool_to_i64(input.is_active,true).into(),actor_id.into(),actor_id.into()])).await?;
    let row = tx
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT id FROM pm_plans WHERE code = ?",
            [code.into()],
        ))
        .await?
        .ok_or_else(|| AppError::Internal(anyhow::anyhow!("created pm plan not found")))?;
    Ok(row.try_get("", "id")?)
}

/// `actor_id`: the session user, recorded as the person of the plan's last change.
pub async fn update_pm_plan(
    db: &DatabaseConnection,
    plan_id: i64,
    expected_row_version: i64,
    input: UpdatePmPlanInput,
    actor_id: i64,
) -> AppResult<PmPlan> {
    update_pm_plan_recorded(db, plan_id, expected_row_version, input, None, actor_id).await
}

fn anchor_changed_elsewhere() -> AppError {
    AppError::ValidationFailed(vec![
        "GATE_RECORD_CHANGED_ELSEWHERE: the plan's site changed since its rights were checked (its equipment moved); reload and try again."
            .to_string(),
    ])
}

/// [`update_pm_plan`] after `pm::access::check_plan_update`: inside the transaction the plan's
/// anchor before and after the update is derived again and must be the one checked (else
/// refused: its equipment moved in between), and a site change is recorded in the audit trail by
/// `actor_id`, naming the plan by its sync id (a draft plan can be deleted later; the audit must
/// not depend on the row). The change and its record are kept or rolled back together.
pub async fn update_pm_plan_recorded(
    db: &DatabaseConnection,
    plan_id: i64,
    expected_row_version: i64,
    input: UpdatePmPlanInput,
    checked: Option<&crate::pm::access::PlanUpdateCheck>,
    actor_id: i64,
) -> AppResult<PmPlan> {
    let current = get_pm_plan(db, plan_id).await?;
    if current.row_version != expected_row_version {
        return Err(AppError::ValidationFailed(vec![
            "GATE_RECORD_CHANGED_ELSEWHERE: PM plan was modified elsewhere (stale row_version).".to_string(),
        ]));
    }
    let title = input.title.unwrap_or(current.title);
    let strategy_type = normalize_strategy_type(&input.strategy_type.unwrap_or(current.strategy_type.clone()))?;
    let asset_scope_type =
        normalize_asset_scope_type(&input.asset_scope_type.unwrap_or(current.asset_scope_type.clone()))?;
    // A new scope type needs its own target: the old id names a row of another table.
    if asset_scope_type != current.asset_scope_type && input.asset_scope_id.is_none() {
        return Err(AppError::ValidationFailed(vec![
            "GATE_PM_PLAN_SCOPE_TARGET_REQUIRED: Choose what the plan covers.".to_string(),
        ]));
    }
    let criticality_value_id = input.criticality_value_id.or(current.criticality_value_id);
    if let Some(v) = criticality_value_id {
        ensure_lookup_value_in_domain(db, v, "equipment.criticality", "criticality_value_id").await?;
    }
    let assigned_team_id = input.assigned_team_id.or(current.assigned_team_id);
    if let Some(team_id) = assigned_team_id {
        crate::repository::team_repository::assert_active_crew_exists(db, team_id).await?;
    }
    let tx = db.begin().await?;
    if let Some(checked) = checked {
        if crate::pm::access::plan_anchor(&tx, plan_id).await? != checked.old_anchor {
            return Err(anchor_changed_elsewhere());
        }
    }
    let result = tx.execute(Statement::from_sql_and_values(DbBackend::Sqlite,
        "UPDATE pm_plans SET title=?,description=?,asset_scope_type=?,asset_scope_id=?,strategy_type=?,criticality_value_id=?,assigned_team_id=?,requires_shutdown=?,requires_permit=?,is_active=?,changed_by_id=?,row_version=row_version+1,updated_at=strftime('%Y-%m-%dT%H:%M:%SZ','now')
         WHERE id=? AND row_version=?",
        [title.into(),input.description.or(current.description).into(),asset_scope_type.into(),input.asset_scope_id.or(current.asset_scope_id).into(),strategy_type.into(),criticality_value_id.into(),assigned_team_id.into(),i64::from(input.requires_shutdown.unwrap_or(current.requires_shutdown==1)).into(),i64::from(input.requires_permit.unwrap_or(current.requires_permit==1)).into(),i64::from(input.is_active.unwrap_or(current.is_active==1)).into(),actor_id.into(),plan_id.into(),expected_row_version.into()])).await?;
    if result.rows_affected() == 0 {
        return Err(AppError::ValidationFailed(vec![
            "GATE_RECORD_CHANGED_ELSEWHERE: PM plan update failed.".to_string(),
        ]));
    }
    if let Some(checked) = checked {
        if crate::pm::access::plan_anchor(&tx, plan_id).await? != checked.new_anchor {
            return Err(anchor_changed_elsewhere());
        }
        if let Some(site_move) = checked.site_move.as_ref() {
            let plan_sync_id = crate::sync::identity::optional_entity_sync_id(&tx, "pm_plans", plan_id)
                .await?
                .ok_or_else(|| AppError::Internal(anyhow::anyhow!("pm plan {plan_id} has no sync id")))?;
            crate::audit::emit_in(
                &tx,
                crate::audit::AuditEvent {
                    event_type: crate::pm::access::AUDIT_ACTION_SITE_CHANGED,
                    actor_id: i32::try_from(actor_id).ok(),
                    entity_type: Some("pm_plan"),
                    entity_id: Some(plan_sync_id.as_str()),
                    summary: "PM plan moved to another site",
                    detail_json: Some(site_move.details_json()),
                    ..Default::default()
                },
            )
            .await?;
        }
    }
    tx.commit().await?;
    get_pm_plan(db, plan_id).await
}

/// `actor_id`: the session user. Proposing records who proposed (and clears a former approval);
/// going back to draft clears the proposal and the approval (a fresh proposal is needed); approving
/// is four-eyes (`pm::four_eyes::check_plan_approval`) and records who approved and whether it was a
/// self-approval. Every step records the person of the plan's last change.
pub async fn transition_pm_plan_lifecycle(
    db: &DatabaseConnection,
    input: TransitionPmPlanLifecycleInput,
    actor_id: i64,
) -> AppResult<PmPlan> {
    let current = get_pm_plan(db, input.plan_id).await?;
    if current.row_version != input.expected_row_version {
        return Err(AppError::ValidationFailed(vec![
            "GATE_RECORD_CHANGED_ELSEWHERE: PM lifecycle transition failed (stale row_version).".to_string(),
        ]));
    }
    let next = normalize_lifecycle_status(&input.next_status)?;
    if !lifecycle_transition_allowed(&current.lifecycle_status, &next) {
        return Err(AppError::ValidationFailed(vec![format!(
            "GATE_PM_LIFECYCLE_TRANSITION:from={0},to={1}: Invalid PM lifecycle transition: {} -> {}.",
            current.lifecycle_status, next
        )]));
    }
    if next == "active" && current.current_version_id.is_none() {
        return Err(AppError::ValidationFailed(vec![
            "GATE_PM_NO_PUBLISHED_VERSION: Cannot activate PM plan without a published current version.".to_string(),
        ]));
    }
    let tx = db.begin().await?;
    let now = now_rfc3339();
    let null_text = sea_orm::Value::String(None);
    let null_int = sea_orm::Value::BigInt(None);
    // Who proposed or approved, recorded with the step (a proposal clears a former approval; back to
    // draft clears both: a fresh proposal is needed).
    let record: Vec<(&str, sea_orm::Value)> = match next.as_str() {
        "proposed" => vec![
            ("proposed_by_id", actor_id.into()),
            ("proposed_at", now.into()),
            ("approved_by_id", null_int.clone()),
            ("approved_at", null_text.clone()),
            ("self_approved", null_int),
        ],
        "draft" => vec![
            ("proposed_by_id", null_int.clone()),
            ("proposed_at", null_text.clone()),
            ("approved_by_id", null_int.clone()),
            ("approved_at", null_text),
            ("self_approved", null_int),
        ],
        "approved" => {
            let self_approved = crate::pm::four_eyes::check_plan_approval(&tx, input.plan_id, actor_id).await?;
            vec![
                ("approved_by_id", actor_id.into()),
                ("approved_at", now.into()),
                ("self_approved", i64::from(self_approved).into()),
            ]
        }
        _ => Vec::new(),
    };
    let sets: String = record.iter().map(|(column, _)| format!("{column}=?,")).collect();
    let mut values: Vec<sea_orm::Value> = record.into_iter().map(|(_, value)| value).collect();
    values.extend([
        next.into(),
        actor_id.into(),
        input.plan_id.into(),
        input.expected_row_version.into(),
    ]);
    let result = tx
        .execute(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            format!(
                "UPDATE pm_plans SET {sets}lifecycle_status=?,changed_by_id=?,row_version=row_version+1,\
                 updated_at=strftime('%Y-%m-%dT%H:%M:%SZ','now') WHERE id=? AND row_version=?"
            ),
            values,
        ))
        .await?;
    if result.rows_affected() == 0 {
        return Err(AppError::ValidationFailed(vec![
            "GATE_RECORD_CHANGED_ELSEWHERE: PM lifecycle transition failed (the plan changed meanwhile).".to_string(),
        ]));
    }
    tx.commit().await?;
    get_pm_plan(db, input.plan_id).await
}

pub async fn list_pm_plan_versions(db: &DatabaseConnection, pm_plan_id: i64) -> AppResult<Vec<PmPlanVersion>> {
    let rows = db
        .query_all(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            format!("{VERSION_SELECT} WHERE v.pm_plan_id = ? ORDER BY 3 DESC"),
            [pm_plan_id.into()],
        ))
        .await?;
    rows.iter().map(decode_pm_plan_version_row).collect()
}

/// `actor_id`: the session user, recorded as the version's creator and the person of its last change.
pub async fn create_pm_plan_version(
    db: &DatabaseConnection,
    pm_plan_id: i64,
    input: CreatePmPlanVersionInput,
    actor_id: i64,
) -> AppResult<PmPlanVersion> {
    let tx = db.begin().await?;
    let version = create_pm_plan_version_in(&tx, pm_plan_id, input, actor_id).await?;
    tx.commit().await?;
    Ok(version)
}

/// [`create_pm_plan_version`] inside the caller's transaction (an applied reliability decision
/// creates its draft version and becomes `applied` together, `reliability::study::decisions`).
pub async fn create_pm_plan_version_in(
    tx: &impl ConnectionTrait,
    pm_plan_id: i64,
    input: CreatePmPlanVersionInput,
    actor_id: i64,
) -> AppResult<PmPlanVersion> {
    create_pm_plan_version_in_with(tx, pm_plan_id, input, false, actor_id).await
}

/// [`create_pm_plan_version_in`]; `meter_may_be_unset` lets the trigger's meter be left to choose
/// (the draft of a duplicated plan, `pm::duplicate`: publishing it is refused until it is chosen).
pub(crate) async fn create_pm_plan_version_in_with(
    tx: &impl ConnectionTrait,
    pm_plan_id: i64,
    input: CreatePmPlanVersionInput,
    meter_may_be_unset: bool,
    actor_id: i64,
) -> AppResult<PmPlanVersion> {
    let db = tx;
    let plan = get_pm_plan(db, pm_plan_id).await?;
    validate_effective_window(&input.effective_from, input.effective_to.as_deref())?;
    validate_trigger_definition_with(
        db,
        &plan.strategy_type,
        &input.trigger_definition_json,
        meter_may_be_unset,
    )
    .await?;
    validate_required_skills_json(db, input.required_skills_json.as_deref()).await?;
    crate::pm::wo_content::validate_required_parts_json(input.required_parts_json.as_deref())?;
    crate::planning::load::validate_crew_size(input.planned_crew_size)?;
    let version_no_row = db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT COALESCE(MAX(version_no),0)+1 AS next_no FROM pm_plan_versions WHERE pm_plan_id = ?",
            [pm_plan_id.into()],
        ))
        .await?
        .ok_or_else(|| AppError::Internal(anyhow::anyhow!("next version not found")))?;
    let next_no: i64 = version_no_row.try_get("", "next_no")?;
    let version_entity_sync_id = crate::sync::identity::new_entity_sync_id();
    tx.execute(Statement::from_sql_and_values(DbBackend::Sqlite,
        "INSERT INTO pm_plan_versions (entity_sync_id,pm_plan_id,version_no,status,effective_from,effective_to,trigger_definition_json,task_package_json,required_parts_json,required_skills_json,required_tools_json,estimated_duration_hours,planned_crew_size,estimated_labor_cost,estimated_parts_cost,estimated_service_cost,change_reason,created_by_id,changed_by_id)
         VALUES (?, ?, ?, 'draft', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        [version_entity_sync_id.clone().into(),pm_plan_id.into(),next_no.into(),input.effective_from.into(),input.effective_to.into(),input.trigger_definition_json.into(),input.task_package_json.into(),input.required_parts_json.into(),input.required_skills_json.into(),input.required_tools_json.into(),input.estimated_duration_hours.into(),input.planned_crew_size.into(),input.estimated_labor_cost.into(),input.estimated_parts_cost.into(),input.estimated_service_cost.into(),input.change_reason.into(),actor_id.into(),actor_id.into()])).await?;
    let row = tx
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT id FROM pm_plan_versions WHERE entity_sync_id = ?",
            [version_entity_sync_id.clone().into()],
        ))
        .await?
        .ok_or_else(|| AppError::Internal(anyhow::anyhow!("created version not found")))?;
    let id: i64 = row.try_get("", "id")?;
    let row = tx
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            format!("{VERSION_SELECT} WHERE v.id = ?"),
            [id.into()],
        ))
        .await?
        .ok_or_else(|| AppError::Internal(anyhow::anyhow!("created version missing")))?;
    decode_pm_plan_version_row(&row)
}

/// `actor_id`: the session user, recorded as the person of the version's last change (who then
/// cannot publish it alone where four-eyes applies).
pub async fn update_pm_plan_version(
    db: &DatabaseConnection,
    version_id: i64,
    expected_row_version: i64,
    input: UpdatePmPlanVersionInput,
    actor_id: i64,
) -> AppResult<PmPlanVersion> {
    let row = db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT * FROM pm_plan_versions WHERE id = ?",
            [version_id.into()],
        ))
        .await?
        .ok_or_else(|| AppError::NotFound {
            entity: "pm_plan_version".to_string(),
            id: version_id.to_string(),
        })?;
    let status: String = row.try_get("", "status")?;
    if status != "draft" {
        return Err(AppError::ValidationFailed(vec![
            "GATE_PM_VERSION_NOT_DRAFT_EDIT: Only draft PM plan versions can be edited.".to_string(),
        ]));
    }
    crate::pm::wo_content::validate_required_parts_json(input.required_parts_json.as_deref())?;
    let rv: i64 = row.try_get("", "row_version")?;
    if rv != expected_row_version {
        return Err(AppError::ValidationFailed(vec![
            "GATE_RECORD_CHANGED_ELSEWHERE: PM plan version was modified elsewhere (stale row_version).".to_string(),
        ]));
    }
    let plan_id: i64 = row.try_get("", "pm_plan_id")?;
    let plan = get_pm_plan(db, plan_id).await?;
    let effective_from = input.effective_from.unwrap_or(row.try_get("", "effective_from")?);
    let effective_to = input.effective_to.or(row.try_get("", "effective_to")?);
    let stored_trigger: String = row.try_get("", "trigger_definition_json")?;
    // A duplicated plan's draft whose meter is still to choose can be edited before the meter is
    // chosen; publishing it stays refused until then (`ensure_meter_chosen`).
    let meter_may_be_unset = meter_choice_missing(&plan.strategy_type, &stored_trigger);
    let trigger_definition_json = input.trigger_definition_json.unwrap_or(stored_trigger);
    validate_effective_window(&effective_from, effective_to.as_deref())?;
    validate_trigger_definition_with(db, &plan.strategy_type, &trigger_definition_json, meter_may_be_unset).await?;
    let required_skills_json = input.required_skills_json.or(row.try_get("", "required_skills_json")?);
    validate_required_skills_json(db, required_skills_json.as_deref()).await?;
    crate::planning::load::validate_crew_size(input.planned_crew_size)?;
    let tx = db.begin().await?;
    tx.execute(Statement::from_sql_and_values(DbBackend::Sqlite,
        "UPDATE pm_plan_versions SET effective_from=?,effective_to=?,trigger_definition_json=?,task_package_json=?,required_parts_json=?,required_skills_json=?,required_tools_json=?,estimated_duration_hours=?,planned_crew_size=?,estimated_labor_cost=?,estimated_parts_cost=?,estimated_service_cost=?,change_reason=?,changed_by_id=?,row_version=row_version+1,updated_at=strftime('%Y-%m-%dT%H:%M:%SZ','now') WHERE id=? AND row_version=?",
        [effective_from.into(),effective_to.into(),trigger_definition_json.into(),input.task_package_json.or(row.try_get("", "task_package_json")?).into(),input.required_parts_json.or(row.try_get("", "required_parts_json")?).into(),required_skills_json.into(),input.required_tools_json.or(row.try_get("", "required_tools_json")?).into(),input.estimated_duration_hours.or(row.try_get("", "estimated_duration_hours")?).into(),(if input.clear_planned_crew_size { None } else { input.planned_crew_size.or(row.try_get("", "planned_crew_size")?) }).into(),input.estimated_labor_cost.or(row.try_get("", "estimated_labor_cost")?).into(),input.estimated_parts_cost.or(row.try_get("", "estimated_parts_cost")?).into(),input.estimated_service_cost.or(row.try_get("", "estimated_service_cost")?).into(),input.change_reason.or(row.try_get("", "change_reason")?).into(),actor_id.into(),version_id.into(),expected_row_version.into()])).await?;
    let row = tx
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            format!("{VERSION_SELECT} WHERE v.id = ?"),
            [version_id.into()],
        ))
        .await?
        .ok_or_else(|| AppError::Internal(anyhow::anyhow!("updated version missing")))?;
    let version = decode_pm_plan_version_row(&row)?;
    tx.commit().await?;
    Ok(version)
}

/// A version created from a reliability study decision is published only once that decision is
/// applied here and names this version: a version received by synchronisation (or made by an older
/// version of the app) from a decision that is not approved never becomes the plan's current
/// version (audit finding AU-69). A decision not received yet blocks it until it arrives.
async fn ensure_source_decision_applied(
    db: &impl ConnectionTrait,
    version: &sea_orm::QueryResult,
    version_id: i64,
) -> AppResult<()> {
    let source_type: Option<String> = version.try_get("", "source_type")?;
    if source_type.as_deref() != Some(crate::reliability::rcm_loop::SOURCE_RELIABILITY_DECISION) {
        return Ok(());
    }
    let source_id: Option<i64> = version.try_get("", "source_id")?;
    // A decision refused at synchronisation (here, or on another PC, received with its mark) never
    // has its version published, on any PC (AU-76b, CMMS Advisor Q5).
    if let Some(id) = source_id {
        let refused = db
            .query_one(Statement::from_sql_and_values(
                DbBackend::Sqlite,
                "SELECT 1 AS r FROM reliability_study_decisions WHERE id = ? AND sync_refused_at IS NOT NULL",
                [id.into()],
            ))
            .await?
            .is_some();
        if refused {
            return Err(AppError::ValidationFailed(vec![
                "GATE_PM_SOURCE_DECISION_REFUSED: This version comes from a reliability study decision refused at synchronisation; it cannot be published."
                    .to_string(),
            ]));
        }
    }
    let applied = match source_id {
        Some(id) => db
            .query_one(Statement::from_sql_and_values(
                DbBackend::Sqlite,
                "SELECT 1 AS ok FROM reliability_study_decisions \
                 WHERE id = ? AND status = 'applied' AND linked_pm_plan_version_id = ?",
                [id.into(), version_id.into()],
            ))
            .await?
            .is_some(),
        None => false,
    };
    if applied {
        Ok(())
    } else {
        Err(AppError::ValidationFailed(vec![
            "GATE_PM_SOURCE_DECISION_NOT_APPLIED: This version comes from a reliability study decision that is not applied on this computer; it cannot be published."
                .to_string(),
        ]))
    }
}

/// `actor_id`: the session user. Four-eyes (`pm::four_eyes::check_version_publish`): records who
/// published and whether it was a self-publish; the superseded version and the plan record the
/// publisher as the person of their last change.
pub async fn publish_pm_plan_version(
    db: &DatabaseConnection,
    input: PublishPmPlanVersionInput,
    actor_id: i64,
) -> AppResult<PmPlanVersion> {
    let row = db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT * FROM pm_plan_versions WHERE id = ?",
            [input.version_id.into()],
        ))
        .await?
        .ok_or_else(|| AppError::NotFound {
            entity: "pm_plan_version".to_string(),
            id: input.version_id.to_string(),
        })?;
    let rv: i64 = row.try_get("", "row_version")?;
    if rv != input.expected_row_version {
        return Err(AppError::ValidationFailed(vec![
            "GATE_RECORD_CHANGED_ELSEWHERE: PM version publish failed (stale row_version).".to_string(),
        ]));
    }
    // Only a draft is published: a published (or superseded) version keeps who published it.
    let status: String = row.try_get("", "status")?;
    if status != "draft" {
        return Err(AppError::ValidationFailed(vec![format!(
            "GATE_PM_VERSION_NOT_DRAFT_PUBLISH:status={status}: Only a draft PM plan version can be published."
        )]));
    }
    let plan_id: i64 = row.try_get("", "pm_plan_id")?;
    let plan = get_pm_plan(db, plan_id).await?;
    if !matches!(plan.lifecycle_status.as_str(), "approved" | "active" | "suspended") {
        return Err(AppError::ValidationFailed(vec![
            "GATE_PM_PLAN_NOT_PUBLISHABLE: Plan must be approved, active, or suspended before publishing a version."
                .to_string(),
        ]));
    }
    ensure_source_decision_applied(db, &row, input.version_id).await?;
    let trigger_definition_json: String = row.try_get("", "trigger_definition_json")?;
    ensure_meter_chosen(&plan.strategy_type, &trigger_definition_json)?;
    let tx = db.begin().await?;
    let self_published = crate::pm::four_eyes::check_version_publish(&tx, input.version_id, actor_id).await?;
    tx.execute(Statement::from_sql_and_values(DbBackend::Sqlite, "UPDATE pm_plan_versions SET status='superseded',changed_by_id=?,row_version=row_version+1,updated_at=strftime('%Y-%m-%dT%H:%M:%SZ','now') WHERE pm_plan_id=? AND status='published' AND id != ?", [actor_id.into(), plan_id.into(), input.version_id.into()])).await?;
    let published = tx.execute(Statement::from_sql_and_values(DbBackend::Sqlite, "UPDATE pm_plan_versions SET status='published',published_by_id=?,published_at=?,self_published=?,row_version=row_version+1,updated_at=strftime('%Y-%m-%dT%H:%M:%SZ','now') WHERE id=? AND row_version=? AND status='draft'", [actor_id.into(), now_rfc3339().into(), i64::from(self_published).into(), input.version_id.into(),input.expected_row_version.into()])).await?;
    if published.rows_affected() == 0 {
        return Err(AppError::ValidationFailed(vec![
            "GATE_RECORD_CHANGED_ELSEWHERE: PM version publish failed (the version changed meanwhile).".to_string(),
        ]));
    }
    let next_plan_lifecycle = if plan.lifecycle_status == "approved" {
        "active".to_string()
    } else {
        plan.lifecycle_status
    };
    tx.execute(Statement::from_sql_and_values(DbBackend::Sqlite, "UPDATE pm_plans SET current_version_id=?,lifecycle_status=?,changed_by_id=?,row_version=row_version+1,updated_at=strftime('%Y-%m-%dT%H:%M:%SZ','now') WHERE id=?", [input.version_id.into(), next_plan_lifecycle.into(), actor_id.into(), plan_id.into()])).await?;
    tx.commit().await?;
    let row = db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            format!("{VERSION_SELECT} WHERE v.id = ?"),
            [input.version_id.into()],
        ))
        .await?
        .ok_or_else(|| AppError::Internal(anyhow::anyhow!("published version missing")))?;
    decode_pm_plan_version_row(&row)
}

const OCCURRENCE_STATUSES: &[&str] = &[
    "forecasted",
    "generated",
    "ready_for_scheduling",
    "scheduled",
    "in_progress",
    "completed",
    "deferred",
    "missed",
    "cancelled",
];

fn normalize_occurrence_status(value: &str) -> AppResult<String> {
    let normalized = value.trim().to_lowercase();
    if OCCURRENCE_STATUSES.contains(&normalized.as_str()) {
        Ok(normalized)
    } else {
        Err(AppError::ValidationFailed(vec![format!(
            "GATE_PM_STATUS_INVALID: Unsupported PM occurrence status '{value}'."
        )]))
    }
}

fn occurrence_transition_allowed(current: &str, next: &str) -> bool {
    matches!(
        (current, next),
        ("forecasted", "generated")
            | ("forecasted", "cancelled")
            | ("forecasted", "missed")
            | ("generated", "ready_for_scheduling")
            | ("generated", "deferred")
            | ("generated", "cancelled")
            | ("generated", "missed")
            | ("ready_for_scheduling", "scheduled")
            | ("ready_for_scheduling", "deferred")
            | ("ready_for_scheduling", "cancelled")
            | ("scheduled", "in_progress")
            | ("scheduled", "deferred")
            | ("scheduled", "cancelled")
            | ("scheduled", "missed")
            | ("in_progress", "completed")
            | ("in_progress", "deferred")
            | ("in_progress", "cancelled")
            | ("deferred", "ready_for_scheduling")
            | ("deferred", "scheduled")
            | ("deferred", "missed")
            | ("deferred", "cancelled")
            | ("missed", "generated")
            | ("missed", "cancelled")
    )
}

fn now_rfc3339() -> String {
    crate::clock::now().format("%Y-%m-%dT%H:%M:%SZ").to_string()
}

pub(crate) fn parse_as_of_or_now(as_of: Option<&str>) -> AppResult<DateTime<Utc>> {
    match as_of {
        Some(raw) => {
            let parsed = DateTime::parse_from_rfc3339(raw).map_err(|_| {
                AppError::ValidationFailed(vec![
                    "GATE_PM_DATE_INVALID: as_of must be a valid RFC3339 timestamp.".to_string()
                ])
            })?;
            Ok(parsed.with_timezone(&Utc))
        }
        None => Ok(crate::clock::now()),
    }
}

/// Threshold of a recurring meter PM (every `interval` units from `start`): the latest threshold
/// already crossed by `current` when no occurrence exists for it yet (missed intervals are not
/// replayed one by one), otherwise the next one ahead.
pub(crate) fn next_meter_threshold(start: f64, interval: f64, current: f64, last_threshold: Option<f64>) -> f64 {
    let crossed = ((current - start) / interval).floor();
    let mut threshold = if crossed >= 1.0 {
        start + crossed * interval
    } else {
        start + interval
    };
    if let Some(last) = last_threshold {
        if threshold <= last + f64::EPSILON {
            threshold = last + interval;
        }
    }
    threshold
}

/// Columns of a PM occurrence read model (`po`, `pp` plan, `wo` linked OT, `eq` asset).
const OCCURRENCE_COLUMNS: &str =
    "po.id, po.pm_plan_id, po.plan_version_id, po.due_basis, po.due_at, po.due_meter_value,
                po.generated_at, po.status, po.linked_work_order_id, wo.code AS linked_work_order_code,
                po.deferral_reason, po.missed_reason, po.row_version, po.created_at, po.updated_at,
                pp.code AS plan_code, pp.title AS plan_title, pp.strategy_type,
                eq.id AS equipment_id, eq.asset_id_code AS asset_code, eq.name AS asset_name,
                po.window_start_at, po.window_end_at, po.window_start_meter, po.window_end_meter,
                (SELECT pe.timing_status FROM pm_executions pe WHERE pe.pm_occurrence_id = po.id
                 ORDER BY pe.id DESC LIMIT 1) AS timing_status";

/// The day the work really ended, over `wo` and `pe` (a completed execution): the order's actual
/// end, unless it is after the recording (a value in the future is not believed).
const WORK_ENDED_AT: &str = "CASE WHEN pe.execution_result IN ('completed_no_findings','completed_with_findings') \
     AND datetime(wo.actual_end) <= datetime(pe.executed_at) THEN wo.actual_end END AS work_ended_at";

/// Asset of an occurrence: its own (per-asset occurrence), else the one-equipment plan's.
const OCCURRENCE_ASSET: &str =
    "COALESCE(po.equipment_id, CASE WHEN pp.asset_scope_type = 'equipment' THEN pp.asset_scope_id END)";

fn decode_pm_occurrence_row(row: &sea_orm::QueryResult) -> AppResult<PmOccurrence> {
    Ok(PmOccurrence {
        id: row.try_get("", "id")?,
        pm_plan_id: row.try_get("", "pm_plan_id")?,
        plan_version_id: row.try_get("", "plan_version_id")?,
        due_basis: row.try_get("", "due_basis")?,
        due_at: row.try_get("", "due_at")?,
        due_meter_value: row.try_get("", "due_meter_value")?,
        generated_at: row.try_get("", "generated_at")?,
        status: row.try_get("", "status")?,
        linked_work_order_id: row.try_get("", "linked_work_order_id")?,
        linked_work_order_code: row.try_get("", "linked_work_order_code")?,
        deferral_reason: row.try_get("", "deferral_reason")?,
        missed_reason: row.try_get("", "missed_reason")?,
        row_version: row.try_get("", "row_version")?,
        created_at: row.try_get("", "created_at")?,
        updated_at: row.try_get("", "updated_at")?,
        plan_code: row.try_get("", "plan_code")?,
        plan_title: row.try_get("", "plan_title")?,
        strategy_type: row.try_get("", "strategy_type")?,
        asset_code: row.try_get("", "asset_code")?,
        asset_name: row.try_get("", "asset_name")?,
        equipment_id: row.try_get("", "equipment_id")?,
        window_start_at: row.try_get("", "window_start_at")?,
        window_end_at: row.try_get("", "window_end_at")?,
        window_start_meter: row.try_get("", "window_start_meter")?,
        window_end_meter: row.try_get("", "window_end_meter")?,
        timing_status: row.try_get("", "timing_status")?,
        work_finished: row.try_get::<i64>("", "work_finished")? == 1,
    })
}

pub async fn get_pm_occurrence_by_id(db: &impl ConnectionTrait, occurrence_id: i64) -> AppResult<PmOccurrence> {
    let row = db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            format!(
                "SELECT {OCCURRENCE_COLUMNS}, {PM_WORK_FINISHED_SQL} AS work_finished
             FROM pm_occurrences po
             JOIN pm_plans pp ON pp.id = po.pm_plan_id
         LEFT JOIN equipment eq ON eq.id = {OCCURRENCE_ASSET}
             LEFT JOIN work_orders wo ON wo.id = po.linked_work_order_id
             WHERE po.id = ?"
            ),
            [occurrence_id.into()],
        ))
        .await?
        .ok_or_else(|| AppError::NotFound {
            entity: "pm_occurrence".to_string(),
            id: occurrence_id.to_string(),
        })?;
    let mut occurrence = decode_pm_occurrence_row(&row)?;
    judge_finished_work(db, &mut occurrence).await?;
    Ok(occurrence)
}

/// A line of finished work not yet closed carries the judgement the closing will store
/// (`compliance::finished_work_timing`).
async fn judge_finished_work(db: &impl ConnectionTrait, occurrence: &mut PmOccurrence) -> AppResult<()> {
    if occurrence.work_finished {
        let timing = crate::pm::compliance::finished_work_timing(db, occurrence.id, crate::clock::now()).await?;
        if let Some(timing) = timing {
            occurrence.timing_status = Some(timing.to_string());
        }
    }
    Ok(())
}

pub(crate) async fn occurrence_exists(
    db: &impl ConnectionTrait,
    pm_plan_id: i64,
    plan_version_id: i64,
    due_basis: &str,
    due_at: Option<&str>,
    due_meter_value: Option<f64>,
) -> AppResult<bool> {
    let row = db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT COUNT(*) AS cnt
             FROM pm_occurrences
             WHERE pm_plan_id = ?
               AND plan_version_id = ?
               AND due_basis = ?
               AND COALESCE(due_at, '') = COALESCE(?, '')
               AND COALESCE(due_meter_value, -1) = COALESCE(?, -1)",
            [
                pm_plan_id.into(),
                plan_version_id.into(),
                due_basis.to_string().into(),
                due_at.map(|v| v.to_string()).into(),
                due_meter_value.into(),
            ],
        ))
        .await?
        .ok_or_else(|| AppError::Internal(anyhow::anyhow!("occurrence existence check row missing")))?;

    let count: i64 = row.try_get("", "cnt")?;
    Ok(count > 0)
}

pub(crate) async fn insert_trigger_event(
    db: &impl ConnectionTrait,
    pm_plan_id: i64,
    plan_version_id: i64,
    trigger_type: &str,
    source_reference: Option<String>,
    measured_value: Option<f64>,
    threshold_value: Option<f64>,
    was_generated: bool,
    generated_occurrence_id: Option<i64>,
) -> AppResult<()> {
    db.execute(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        "INSERT INTO pm_trigger_events
         (pm_plan_id, plan_version_id, trigger_type, source_reference, measured_value, threshold_value, was_generated, generated_occurrence_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        [
            pm_plan_id.into(),
            plan_version_id.into(),
            trigger_type.to_string().into(),
            source_reference.into(),
            measured_value.into(),
            threshold_value.into(),
            i64::from(was_generated).into(),
            generated_occurrence_id.into(),
        ],
    ))
    .await?;
    Ok(())
}

/// The occurrence already exists: same natural key (idempotency index) or same deterministic
/// identity (`occurrence_sync_id`).
pub(crate) fn is_occurrence_idempotency_conflict(err: &AppError) -> bool {
    matches!(err, AppError::Database(db_err) if {
        let text = db_err.to_string();
        text.contains("idx_pm_occurrence_idempotency") || text.contains("pm_occurrences.entity_sync_id")
    })
}

/// Identity of a generated occurrence: every device that generates the same occurrence of the
/// same plan version (same due basis, which carries the due date or the meter threshold) gives it
/// the same `entity_sync_id`.
///
/// Without sync identity on the plan (database without sync capture) a random one is used.
pub(crate) async fn occurrence_sync_id(
    db: &impl ConnectionTrait,
    pm_plan_id: i64,
    plan_version_id: i64,
    due_basis: &str,
) -> AppResult<String> {
    use crate::sync::identity::{new_entity_sync_id, optional_entity_sync_id, seeded_entity_sync_id};
    let plan = optional_entity_sync_id(db, "pm_plans", pm_plan_id).await?;
    let version = optional_entity_sync_id(db, "pm_plan_versions", plan_version_id).await?;
    Ok(match (plan, version) {
        (Some(plan), Some(version)) => {
            seeded_entity_sync_id("pm_occurrences", &format!("{plan}|{version}|{due_basis}"))
        }
        _ => new_entity_sync_id(),
    })
}

pub async fn list_pm_occurrences(db: &DatabaseConnection, filter: PmOccurrenceFilter) -> AppResult<Vec<PmOccurrence>> {
    list_pm_occurrences_scoped(db, filter, &crate::auth::scope::AccessScope::Everywhere).await
}

/// [`list_pm_occurrences`] limited to the occurrences of the plans a reader holding `pm.view` in
/// `scope` sees (`pm::access::occurrence_view_filter`).
pub async fn list_pm_occurrences_scoped(
    db: &DatabaseConnection,
    filter: PmOccurrenceFilter,
    scope: &crate::auth::scope::AccessScope,
) -> AppResult<Vec<PmOccurrence>> {
    let visible = occurrence_view_filter(scope);
    let mut sql = format!(
        "SELECT {OCCURRENCE_COLUMNS}, {PM_WORK_FINISHED_SQL} AS work_finished
         FROM pm_occurrences po
         JOIN pm_plans pp ON pp.id = po.pm_plan_id
         LEFT JOIN equipment eq ON eq.id = {OCCURRENCE_ASSET}
         LEFT JOIN work_orders wo ON wo.id = po.linked_work_order_id
         WHERE {}",
        visible.predicate
    );
    let mut binds: Vec<sea_orm::Value> = visible.binds;

    if let Some(pm_plan_id) = filter.pm_plan_id {
        sql.push_str(" AND po.pm_plan_id = ?");
        binds.push(pm_plan_id.into());
    }
    if let Some(status) = filter.status {
        sql.push_str(" AND po.status = ?");
        binds.push(status.into());
    }
    if let Some(due_from) = filter.due_from {
        sql.push_str(" AND po.due_at >= ?");
        binds.push(due_from.into());
    }
    if let Some(due_to) = filter.due_to {
        sql.push_str(" AND po.due_at <= ?");
        binds.push(due_to.into());
    }
    if filter.include_completed != Some(true) {
        sql.push_str(" AND po.status NOT IN ('completed','cancelled')");
    }

    sql.push_str(" ORDER BY CASE WHEN po.due_at IS NULL THEN 1 ELSE 0 END, po.due_at ASC, po.id DESC");

    let rows = db
        .query_all(Statement::from_sql_and_values(DbBackend::Sqlite, &sql, binds))
        .await?;
    let mut occurrences: Vec<PmOccurrence> = rows.iter().map(decode_pm_occurrence_row).collect::<AppResult<_>>()?;
    for occurrence in &mut occurrences {
        judge_finished_work(db, occurrence).await?;
    }
    Ok(occurrences)
}

/// SQL predicate (alias `po`): an occurrence still to do (not completed, cancelled or missed).
pub const PM_PENDING_SQL: &str = "po.status NOT IN ('completed','cancelled','missed')";

pub async fn get_pm_due_metrics(db: &DatabaseConnection) -> AppResult<PmDueMetrics> {
    get_pm_due_metrics_scoped(db, &crate::auth::scope::AccessScope::Everywhere).await
}

/// [`get_pm_due_metrics`] counting only the occurrences of the plans a reader holding `pm.view` in
/// `scope` sees (`pm::access::occurrence_view_filter`).
pub async fn get_pm_due_metrics_scoped(
    db: &DatabaseConnection,
    scope: &crate::auth::scope::AccessScope,
) -> AppResult<PmDueMetrics> {
    let as_of = now_rfc3339();
    let days = PmDays::at(crate::clock::now());
    let visible = occurrence_view_filter(scope);
    let vp = &visible.predicate;
    let with = |mut binds: Vec<sea_orm::Value>| {
        binds.extend(visible.binds.iter().cloned());
        binds
    };
    let overdue_row = db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            format!(
                "SELECT COUNT(*) AS cnt FROM pm_occurrences po WHERE {} AND {vp}",
                days.overdue_sql()
            ),
            with(Vec::new()),
        ))
        .await?
        .ok_or_else(|| AppError::Internal(anyhow::anyhow!("pm overdue metric row missing")))?;
    let overdue_count: i64 = overdue_row.try_get("", "cnt")?;

    let due_today_row = db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            format!(
                "SELECT COUNT(*) AS cnt FROM pm_occurrences po WHERE {PM_PENDING_SQL} AND {} AND {vp}",
                days.due_today_sql()
            ),
            with(Vec::new()),
        ))
        .await?
        .ok_or_else(|| AppError::Internal(anyhow::anyhow!("pm due today metric row missing")))?;
    let due_today_count: i64 = due_today_row.try_get("", "cnt")?;

    let due_next_row = db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            format!(
                "SELECT COUNT(*) AS cnt FROM pm_occurrences po WHERE {PM_PENDING_SQL} AND {} AND {vp}",
                days.due_next_sql(7)
            ),
            with(Vec::new()),
        ))
        .await?
        .ok_or_else(|| AppError::Internal(anyhow::anyhow!("pm due next metric row missing")))?;
    let due_next_7d_count: i64 = due_next_row.try_get("", "cnt")?;

    let ready_row = db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            format!(
                "SELECT COUNT(*) AS cnt FROM pm_occurrences po WHERE po.status = 'ready_for_scheduling' \
                 AND NOT {PM_WORK_FINISHED_SQL} AND {vp}"
            ),
            with(Vec::new()),
        ))
        .await?
        .ok_or_else(|| AppError::Internal(anyhow::anyhow!("pm ready metric row missing")))?;
    let ready_for_scheduling_count: i64 = ready_row.try_get("", "cnt")?;

    Ok(PmDueMetrics {
        as_of,
        overdue_count,
        due_today_count,
        due_next_7d_count,
        ready_for_scheduling_count,
    })
}

pub async fn list_pm_planning_readiness(
    db: &DatabaseConnection,
    input: PmPlanningReadinessInput,
) -> AppResult<PmPlanningReadinessProjection> {
    if let Some(due_from) = input.due_from.as_deref() {
        validate_rfc3339(due_from, "due_from")?;
    }
    if let Some(due_to) = input.due_to.as_deref() {
        validate_rfc3339(due_to, "due_to")?;
    }

    let include_linked_work_orders = input.include_linked_work_orders.unwrap_or(false);
    let limit = input.limit.unwrap_or(200).clamp(1, 1000);

    let mut sql = format!(
        "SELECT {OCCURRENCE_COLUMNS}, {PM_WORK_FINISHED_SQL} AS work_finished,
                pv.required_parts_json, pv.required_skills_json, pp.requires_permit, pp.requires_shutdown
         FROM pm_occurrences po
         JOIN pm_plans pp ON pp.id = po.pm_plan_id
         LEFT JOIN equipment eq ON eq.id = {OCCURRENCE_ASSET}
         JOIN pm_plan_versions pv ON pv.id = po.plan_version_id
         LEFT JOIN work_orders wo ON wo.id = po.linked_work_order_id
         WHERE po.status IN ('generated','ready_for_scheduling','deferred')",
    );
    let mut binds: Vec<sea_orm::Value> = Vec::new();

    if let Some(pm_plan_id) = input.pm_plan_id {
        sql.push_str(" AND po.pm_plan_id = ?");
        binds.push(pm_plan_id.into());
    }
    if let Some(due_from) = input.due_from {
        sql.push_str(" AND po.due_at >= ?");
        binds.push(due_from.into());
    }
    if let Some(due_to) = input.due_to {
        sql.push_str(" AND po.due_at <= ?");
        binds.push(due_to.into());
    }
    if !include_linked_work_orders {
        sql.push_str(" AND po.linked_work_order_id IS NULL");
    }

    sql.push_str(" ORDER BY CASE WHEN po.due_at IS NULL THEN 1 ELSE 0 END, po.due_at ASC, po.id DESC LIMIT ?");
    binds.push(limit.into());

    let rows = db
        .query_all(Statement::from_sql_and_values(DbBackend::Sqlite, &sql, binds))
        .await?;

    let mut candidates = Vec::new();
    let mut ready_count = 0_i64;
    let mut blocked_count = 0_i64;

    for row in rows {
        let occurrence = decode_pm_occurrence_row(&row)?;
        let required_parts_json: Option<String> = row.try_get("", "required_parts_json")?;
        let required_skills_json: Option<String> = row.try_get("", "required_skills_json")?;
        let requires_permit: i64 = row.try_get("", "requires_permit")?;
        let requires_shutdown: i64 = row.try_get("", "requires_shutdown")?;

        let mut blockers: Vec<PmPlanningReadinessBlocker> = Vec::new();

        // Only a REQUIRED part line blocks the projection (planning readiness: an optional part
        // only warns).
        if crate::pm::wo_content::parse_required_parts(required_parts_json.as_deref())
            .iter()
            .any(|p| p.required)
        {
            blockers.push(PmPlanningReadinessBlocker {
                code: "missing_parts".to_string(),
                message: "PM version defines required_parts_json and no planning reservation contract exists yet."
                    .to_string(),
                source: "pm_plan_versions.required_parts_json".to_string(),
            });
        }
        if json_array_has_items(required_skills_json.as_deref()) {
            blockers.push(PmPlanningReadinessBlocker {
                code: "missing_qualification".to_string(),
                message:
                    "PM version defines required_skills_json and no assignment qualification has been committed yet."
                        .to_string(),
                source: "pm_plan_versions.required_skills_json".to_string(),
            });
        }
        if requires_permit == 1 {
            blockers.push(PmPlanningReadinessBlocker {
                code: "permit_not_ready".to_string(),
                message: "Plan requires permit and permit readiness is not committed by planning workflow yet."
                    .to_string(),
                source: "pm_plans.requires_permit".to_string(),
            });
        }
        if requires_shutdown == 1 {
            blockers.push(PmPlanningReadinessBlocker {
                code: "locked_window".to_string(),
                message: "Plan requires shutdown window that is not yet reserved in planning.".to_string(),
                source: "pm_plans.requires_shutdown".to_string(),
            });
        }
        if occurrence.status == "deferred" {
            blockers.push(PmPlanningReadinessBlocker {
                code: "prerequisite_incomplete".to_string(),
                message: format!(
                    "Occurrence is deferred{}.",
                    occurrence
                        .deferral_reason
                        .as_ref()
                        .map(|reason| format!(" (reason: {})", reason))
                        .unwrap_or_default()
                ),
                source: "pm_occurrences.status".to_string(),
            });
        }
        if occurrence.linked_work_order_id.is_some() {
            blockers.push(PmPlanningReadinessBlocker {
                code: "prerequisite_incomplete".to_string(),
                message: "Occurrence already linked to a work order and should not be re-committed by planning."
                    .to_string(),
                source: "pm_occurrences.linked_work_order_id".to_string(),
            });
        }

        let ready_for_scheduling = blockers.is_empty();
        if ready_for_scheduling {
            ready_count += 1;
        } else {
            blocked_count += 1;
        }

        candidates.push(PmPlanningCandidate {
            occurrence,
            ready_for_scheduling,
            blockers,
        });
    }

    Ok(PmPlanningReadinessProjection {
        as_of: now_rfc3339(),
        candidate_count: candidates.len() as i64,
        ready_count,
        blocked_count,
        derivation_rules: vec![
            "Occurrences are source records; readiness output is projection-only and never mutates scheduling commitments.".to_string(),
            "Blocker taxonomy is currently derived from PM plan/version governance fields plus occurrence state.".to_string(),
            "missing_parts/missing_qualification indicate declared requirements without a committed planning assignment/reservation.".to_string(),
        ],
        candidates,
    })
}

pub async fn get_pm_governance_kpi_report(
    db: &DatabaseConnection,
    input: PmGovernanceKpiInput,
) -> AppResult<PmGovernanceKpiReport> {
    let as_of = now_rfc3339();
    let (from, to) = bounded_period(input.from.as_deref(), input.to.as_deref())?;
    let criticality_code = input
        .criticality_code
        .as_ref()
        .map(|value| value.trim().to_uppercase())
        .filter(|value| !value.is_empty());

    // PM compliance: the one definition (`pm::compliance`, SMRP 5.4.1 — done within the tolerance
    // window ÷ due with a known outcome), never a second "completed ÷ not cancelled" rate.
    let parse_bound = |value: &str| {
        DateTime::parse_from_rfc3339(value)
            .map(|d| d.with_timezone(&Utc))
            .map_err(|_| AppError::Internal(anyhow::anyhow!("pm governance period bound '{value}'")))
    };
    let compliance = crate::pm::compliance::compliance_between_for_criticality(
        db,
        parse_bound(&from)?,
        parse_bound(&to)?,
        crate::clock::now(),
        crate::pm::compliance::ComplianceScope {
            pm_plan_id: input.pm_plan_id,
            org_node_id: None,
        },
        criticality_code.as_deref(),
    )
    .await?;
    let compliance_numerator = compliance.on_time_count;
    let compliance_denominator = compliance.due_count;

    // Overdue: the one rule of the due pages (`pm::due_day`).
    let overdue = PmDays::at(crate::clock::now()).overdue_sql();
    let mut overdue_sql = format!(
        "SELECT
            COALESCE(SUM(CASE WHEN {overdue} THEN 1 ELSE 0 END), 0) AS numerator,
            COALESCE(SUM(CASE WHEN po.status NOT IN ('completed','cancelled','missed') THEN 1 ELSE 0 END), 0) AS denominator
         FROM pm_occurrences po
         JOIN pm_plans pp ON pp.id = po.pm_plan_id
         LEFT JOIN lookup_values lv ON lv.id = pp.criticality_value_id
         WHERE po.due_at IS NOT NULL
           AND po.due_at <= ?",
    );
    let mut overdue_binds: Vec<sea_orm::Value> = vec![to.clone().into()];
    if let Some(pm_plan_id) = input.pm_plan_id {
        overdue_sql.push_str(" AND po.pm_plan_id = ?");
        overdue_binds.push(pm_plan_id.into());
    }
    if let Some(code) = criticality_code.as_ref() {
        overdue_sql.push_str(" AND UPPER(COALESCE(lv.code, '')) = ?");
        overdue_binds.push(code.clone().into());
    }
    let overdue_row = db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            &overdue_sql,
            overdue_binds,
        ))
        .await?
        .ok_or_else(|| AppError::Internal(anyhow::anyhow!("pm overdue KPI row missing")))?;
    let overdue_numerator: i64 = overdue_row.try_get("", "numerator")?;
    let overdue_denominator: i64 = overdue_row.try_get("", "denominator")?;

    let mut first_pass_sql = String::from(
        "SELECT
            COALESCE(SUM(CASE WHEN pe.execution_result = 'completed_no_findings' THEN 1 ELSE 0 END), 0) AS numerator,
            COALESCE(SUM(CASE WHEN pe.execution_result IN ('completed_no_findings','completed_with_findings') THEN 1 ELSE 0 END), 0) AS denominator
         FROM pm_executions pe
         JOIN pm_occurrences po ON po.id = pe.pm_occurrence_id
         JOIN pm_plans pp ON pp.id = po.pm_plan_id
         LEFT JOIN lookup_values lv ON lv.id = pp.criticality_value_id
         WHERE pe.executed_at >= ?
           AND pe.executed_at <= ?",
    );
    let mut first_pass_binds: Vec<sea_orm::Value> = vec![from.clone().into(), to.clone().into()];
    if let Some(pm_plan_id) = input.pm_plan_id {
        first_pass_sql.push_str(" AND po.pm_plan_id = ?");
        first_pass_binds.push(pm_plan_id.into());
    }
    if let Some(code) = criticality_code.as_ref() {
        first_pass_sql.push_str(" AND UPPER(COALESCE(lv.code, '')) = ?");
        first_pass_binds.push(code.clone().into());
    }
    let first_pass_row = db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            &first_pass_sql,
            first_pass_binds,
        ))
        .await?
        .ok_or_else(|| AppError::Internal(anyhow::anyhow!("pm first-pass KPI row missing")))?;
    let first_pass_numerator: i64 = first_pass_row.try_get("", "numerator")?;
    let first_pass_denominator: i64 = first_pass_row.try_get("", "denominator")?;

    // Failures found by PM: follow-up work orders that are real failures (corrective nature, EN 13306,
    // not declared "pas une vraie panne", migration 304) raised from the findings of the period,
    // through the PM finding → OT link (`pm_findings.follow_up_work_order_id`).
    let mut follow_up_sql = format!(
        "SELECT
            COALESCE(SUM(CASE WHEN pf.follow_up_di_id IS NOT NULL OR pf.follow_up_work_order_id IS NOT NULL THEN 1 ELSE 0 END), 0) AS numerator,
            COALESCE(COUNT(*), 0) AS denominator,
            COALESCE(SUM(CASE WHEN EXISTS (
                SELECT 1 FROM work_orders fw JOIN reference_values ft ON ft.id = fw.type_id
                 WHERE fw.id = pf.follow_up_work_order_id AND {failure}
            ) THEN 1 ELSE 0 END), 0) AS failures_found
         FROM pm_findings pf
         JOIN pm_executions pe ON pe.id = pf.pm_execution_id
         JOIN pm_occurrences po ON po.id = pe.pm_occurrence_id
         JOIN pm_plans pp ON pp.id = po.pm_plan_id
         LEFT JOIN lookup_values lv ON lv.id = pp.criticality_value_id
         WHERE pe.executed_at >= ?
           AND pe.executed_at <= ?",
        failure = crate::wo::types::effective_failure_sql("fw", "ft.semantic_tag")
    );
    let mut follow_up_binds: Vec<sea_orm::Value> = vec![from.clone().into(), to.clone().into()];
    if let Some(pm_plan_id) = input.pm_plan_id {
        follow_up_sql.push_str(" AND po.pm_plan_id = ?");
        follow_up_binds.push(pm_plan_id.into());
    }
    if let Some(code) = criticality_code.as_ref() {
        follow_up_sql.push_str(" AND UPPER(COALESCE(lv.code, '')) = ?");
        follow_up_binds.push(code.clone().into());
    }
    let follow_up_row = db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            &follow_up_sql,
            follow_up_binds,
        ))
        .await?
        .ok_or_else(|| AppError::Internal(anyhow::anyhow!("pm follow-up KPI row missing")))?;
    let follow_up_numerator: i64 = follow_up_row.try_get("", "numerator")?;
    let follow_up_denominator: i64 = follow_up_row.try_get("", "denominator")?;
    let failures_found_by_pm: i64 = follow_up_row.try_get("", "failures_found")?;

    let mut effort_sql = String::from(
        "SELECT
            COALESCE(COUNT(*), 0) AS sample_size,
            CAST(COALESCE(SUM(COALESCE(pv.estimated_duration_hours, 0.0)), 0.0) AS REAL) AS estimated_hours,
            CAST(COALESCE(SUM(COALESCE(pe.actual_labor_hours, pe.actual_duration_hours, 0.0)), 0.0) AS REAL) AS actual_hours
         FROM pm_executions pe
         JOIN pm_occurrences po ON po.id = pe.pm_occurrence_id
         JOIN pm_plan_versions pv ON pv.id = po.plan_version_id
         JOIN pm_plans pp ON pp.id = po.pm_plan_id
         LEFT JOIN lookup_values lv ON lv.id = pp.criticality_value_id
         WHERE pe.executed_at >= ?
           AND pe.executed_at <= ?
           AND pe.execution_result IN ('completed_no_findings','completed_with_findings')
           AND pv.estimated_duration_hours IS NOT NULL
           AND (pe.actual_labor_hours IS NOT NULL OR pe.actual_duration_hours IS NOT NULL)",
    );
    let mut effort_binds: Vec<sea_orm::Value> = vec![from.clone().into(), to.clone().into()];
    if let Some(pm_plan_id) = input.pm_plan_id {
        effort_sql.push_str(" AND po.pm_plan_id = ?");
        effort_binds.push(pm_plan_id.into());
    }
    if let Some(code) = criticality_code.as_ref() {
        effort_sql.push_str(" AND UPPER(COALESCE(lv.code, '')) = ?");
        effort_binds.push(code.clone().into());
    }
    let effort_row = db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            &effort_sql,
            effort_binds,
        ))
        .await?
        .ok_or_else(|| AppError::Internal(anyhow::anyhow!("pm effort KPI row missing")))?;

    let sample_size: i64 = effort_row.try_get("", "sample_size")?;
    let estimated_hours: f64 = effort_row.try_get("", "estimated_hours")?;
    let actual_hours: f64 = effort_row.try_get("", "actual_hours")?;
    let variance_hours = actual_hours - estimated_hours;
    let variance_pct = if estimated_hours <= 0.0 {
        None
    } else {
        Some((variance_hours * 100.0) / estimated_hours)
    };

    Ok(PmGovernanceKpiReport {
        as_of,
        from,
        to,
        pm_plan_id: input.pm_plan_id,
        criticality_code,
        compliance: PmRateKpi {
            numerator: compliance_numerator,
            denominator: compliance_denominator,
            value_pct: rate_pct(compliance_numerator, compliance_denominator),
            derivation: "pm::compliance (SMRP 5.4.1): occurrences done within their tolerance window / occurrences due in the period whose outcome is known".to_string(),
        },
        overdue_risk: PmRateKpi {
            numerator: overdue_numerator,
            denominator: overdue_denominator,
            value_pct: rate_pct(overdue_numerator, overdue_denominator),
            derivation: "open occurrences past their tolerance window (pm::due_day) / all open occurrences with due_at <= period end".to_string(),
        },
        first_pass_completion: PmRateKpi {
            numerator: first_pass_numerator,
            denominator: first_pass_denominator,
            value_pct: rate_pct(first_pass_numerator, first_pass_denominator),
            derivation: "completed_no_findings executions / all completed executions".to_string(),
        },
        follow_up_ratio: PmRateKpi {
            numerator: follow_up_numerator,
            denominator: follow_up_denominator,
            value_pct: rate_pct(follow_up_numerator, follow_up_denominator),
            derivation: "findings with DI/WO follow-up / all findings on executions in period".to_string(),
        },
        failures_found_by_pm,
        effort_variance: PmEffortVarianceKpi {
            sample_size,
            estimated_hours,
            actual_hours,
            variance_hours,
            variance_pct,
            derivation: "sum(actual labor|duration hours) - sum(estimated_duration_hours) for completed executions with estimates".to_string(),
        },
        derivation_rules: vec![
            "Period filter applies to due_at for compliance/overdue and executed_at for execution/finding KPIs.".to_string(),
            "criticality_code uses pm_plans.criticality_value_id -> lookup_values.code.".to_string(),
            "Effort variance uses execution.actual_labor_hours first, then execution.actual_duration_hours fallback.".to_string(),
        ],
    })
}
/// Forecast run: see `pm::generation` (targets, strategies, windows).
pub async fn generate_pm_occurrences(
    db: &DatabaseConnection,
    input: GeneratePmOccurrencesInput,
) -> AppResult<GeneratePmOccurrencesResult> {
    crate::pm::generation::generate(db, input).await
}

async fn resolve_preventive_work_order_type_id(
    db: &DatabaseConnection,
    explicit_type_id: Option<i64>,
) -> AppResult<i64> {
    if let Some(type_id) = explicit_type_id {
        return Ok(type_id);
    }

    // A PM plan generates time-based preventive work (EN 13306 predetermined maintenance).
    Ok(
        crate::wo::types::default_type_for_nature(db, crate::wo::types::MaintenanceNature::PreventivePredetermined)
            .await?
            .id,
    )
}

pub async fn transition_pm_occurrence(
    db: &DatabaseConnection,
    input: TransitionPmOccurrenceInput,
) -> AppResult<PmOccurrence> {
    let current = get_pm_occurrence_by_id(db, input.occurrence_id).await?;
    if current.row_version != input.expected_row_version {
        return Err(AppError::ValidationFailed(vec![
            "GATE_RECORD_CHANGED_ELSEWHERE: PM occurrence was modified elsewhere (stale row_version).".to_string(),
        ]));
    }

    let next_status = normalize_occurrence_status(&input.next_status)?;
    if !occurrence_transition_allowed(&current.status, &next_status) {
        return Err(AppError::ValidationFailed(vec![format!(
            "GATE_PM_OCCURRENCE_TRANSITION:from={0},to={1}: Invalid PM occurrence transition: {} -> {}.",
            current.status, next_status
        )]));
    }

    if matches!(next_status.as_str(), "deferred" | "missed" | "cancelled")
        && input
            .reason_code
            .as_deref()
            .map(str::trim)
            .unwrap_or_default()
            .is_empty()
    {
        return Err(AppError::ValidationFailed(vec![
            "GATE_PM_REASON_REQUIRED: reason_code is required for deferred, missed, and cancelled transitions."
                .to_string(),
        ]));
    }
    // The reason of a deferral, miss or cancellation is a value of `PM.DEFERRAL_REASONS`.
    let mut input = input;
    if matches!(next_status.as_str(), "deferred" | "missed" | "cancelled") {
        if let Some(code) = input.reason_code.as_deref() {
            input.reason_code = Some(crate::pm::reason_catalog::checked_reason(db, "reason_code", code).await?);
        }
    }

    // The OT receives what the PM version prescribes (title, tasks, tools, parts, duration,
    // permit). See `pm::wo_content` for the mapping rules. Read before the transaction.
    let wo_to_create = if input.generate_work_order == Some(true) && current.linked_work_order_id.is_none() {
        let content = crate::pm::wo_content::build_pm_work_order_content(
            db,
            current.pm_plan_id,
            current.plan_version_id,
            current.equipment_id,
        )
        .await?;
        let wo_type_id = resolve_preventive_work_order_type_id(db, input.work_order_type_id).await?;
        let wo_type_code = resolve_work_order_type_code_by_id(db, wo_type_id).await?;
        Some((content, wo_type_code))
    } else {
        None
    };

    let deferral_reason = if next_status == "deferred" {
        input.reason_code.clone()
    } else {
        None
    };
    let missed_reason = if next_status == "missed" {
        input.reason_code.clone()
    } else {
        None
    };

    // The OT is created and the occurrence claimed (version-checked) in one transaction: when the
    // occurrence changed meanwhile, the refusal rolls the OT back too, never leaving an orphan.
    let tx = db.begin().await?;
    let mut linked_work_order_id = current.linked_work_order_id;
    let mut created_wo: Option<(i64, crate::pm::wo_content::PmWoContent, i64)> = None;
    if let Some((content, wo_type_code)) = wo_to_create {
        // The OT's creator is the person who generated it: never a stand-in user. Also the author
        // of its tool and part lines (migration 309).
        let generated_by = input.actor_id.ok_or_else(|| {
            AppError::ValidationFailed(vec![
                "GATE_PM_ACTING_USER_REQUIRED: An acting user is required to generate the work order of a PM occurrence.".to_string(),
            ])
        })?;
        let wo = wo_queries::create_work_order_in(
            &tx,
            WoCreateInput {
                type_code: wo_type_code,
                equipment_id: content.equipment_id,
                location_id: None,
                source_di_id: None,
                source_inspection_anomaly_id: None,
                source_ram_ishikawa_diagram_id: None,
                source_ishikawa_flow_node_id: None,
                source_rca_cause_text: None,
                entity_id: None, // Derived from equipment in WO create invariants.
                planner_id: None,
                urgency_code: None,
                subtype_code: None,
                title: content.title.clone(),
                description: content.description.clone(),
                // The planner's note on this transition, as written; the PM origin is the
                // occurrence → OT link, not text.
                notes: input
                    .note
                    .clone()
                    .map(|n| n.trim().to_string())
                    .filter(|n| !n.is_empty()),
                // A due date is a day, not an hour, and the new OT has no team yet, so no
                // Classe horaire gives one: the planner chooses the day and time.
                planned_start: None,
                planned_end: None,
                shift: None,
                expected_duration_hours: content.expected_duration_hours,
                creator_id: generated_by,
                requires_permit: Some(content.requires_permit),
            },
        )
        .await?;
        linked_work_order_id = Some(wo.id);
        created_wo = Some((wo.id, content, generated_by));
    }

    let update = tx
        .execute(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "UPDATE pm_occurrences
             SET status = ?,
                 linked_work_order_id = ?,
                 deferral_reason = ?,
                 missed_reason = ?,
                 row_version = row_version + 1,
                 updated_at = strftime('%Y-%m-%dT%H:%M:%SZ','now')
             WHERE id = ? AND row_version = ?",
            [
                next_status.clone().into(),
                linked_work_order_id.into(),
                deferral_reason.into(),
                missed_reason.into(),
                input.occurrence_id.into(),
                input.expected_row_version.into(),
            ],
        ))
        .await?;

    if update.rows_affected() == 0 {
        return Err(AppError::ValidationFailed(vec![
            "GATE_RECORD_CHANGED_ELSEWHERE: PM occurrence transition failed due to stale row_version.".to_string(),
        ]));
    }

    tx.execute(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        "INSERT INTO pm_occurrence_transitions (pm_occurrence_id, from_status, to_status, reason_code, note, actor_id)
         VALUES (?, ?, ?, ?, ?, ?)",
        [
            input.occurrence_id.into(),
            current.status.into(),
            next_status.into(),
            input.reason_code.clone().into(),
            input.note.into(),
            input.actor_id.into(),
        ],
    ))
    .await?;

    // The checklist, tools and parts are added in the same transaction (the WO child functions'
    // own transactions are savepoints of it): a part that cannot be reserved leaves no work order
    // and the occurrence unchanged, never a half-filled linked draft.
    if let Some((wo_id, content, generated_by)) = created_wo {
        crate::pm::wo_content::apply_pm_content_to_work_order(&tx, wo_id, &content, generated_by).await?;
    }

    tx.commit().await?;

    let updated = get_pm_occurrence_by_id(db, input.occurrence_id).await?;
    if updated.status == "missed" {
        let _ = emit_pm_missed_event(db, &updated, input.reason_code.clone()).await;
    } else if updated.status == "deferred" {
        let _ = emit_pm_deferred_event(db, &updated, input.reason_code.clone()).await;
    }
    let _ = emit_pm_occurrence_activity(
        db,
        &updated,
        "pm.occurrence.transition",
        input.actor_id,
        input.reason_code,
    )
    .await;
    Ok(updated)
}

fn decode_pm_execution_row(row: &sea_orm::QueryResult) -> AppResult<PmExecution> {
    Ok(PmExecution {
        id: row.try_get("", "id")?,
        pm_occurrence_id: row.try_get("", "pm_occurrence_id")?,
        work_order_id: row.try_get("", "work_order_id")?,
        work_order_code: row.try_get("", "work_order_code")?,
        execution_result: row.try_get("", "execution_result")?,
        executed_at: row.try_get("", "executed_at")?,
        notes: row.try_get("", "notes")?,
        actor_id: row.try_get("", "actor_id")?,
        actual_duration_hours: row.try_get("", "actual_duration_hours")?,
        actual_labor_hours: row.try_get("", "actual_labor_hours")?,
        created_at: row.try_get("", "created_at")?,
        meter_reading: row.try_get("", "meter_reading")?,
        timing_status: row.try_get("", "timing_status")?,
        work_ended_at: row.try_get("", "work_ended_at")?,
    })
}

fn decode_pm_finding_row(row: &sea_orm::QueryResult) -> AppResult<PmFinding> {
    Ok(PmFinding {
        id: row.try_get("", "id")?,
        pm_execution_id: row.try_get("", "pm_execution_id")?,
        finding_type: row.try_get("", "finding_type")?,
        severity: row.try_get("", "severity")?,
        description: row.try_get("", "description")?,
        follow_up_di_id: row.try_get("", "follow_up_di_id")?,
        follow_up_work_order_id: row.try_get("", "follow_up_work_order_id")?,
        follow_up_di_code: row.try_get("", "follow_up_di_code")?,
        follow_up_work_order_code: row.try_get("", "follow_up_work_order_code")?,
        created_at: row.try_get("", "created_at")?,
    })
}

fn normalize_execution_result(value: &str) -> AppResult<String> {
    let normalized = value.trim().to_lowercase();
    match normalized.as_str() {
        "completed_no_findings" | "completed_with_findings" | "deferred" | "missed" | "cancelled" => Ok(normalized),
        _ => Err(AppError::ValidationFailed(vec![format!(
            "GATE_PM_RESULT_INVALID: Unsupported PM execution result '{}'.",
            value
        )])),
    }
}

fn normalize_optional_reason(value: Option<String>) -> Option<String> {
    value.map(|v| v.trim().to_uppercase()).filter(|v| !v.is_empty())
}

fn json_array_has_items(raw: Option<&str>) -> bool {
    let Some(raw) = raw else {
        return false;
    };
    let Ok(parsed) = serde_json::from_str::<Value>(raw) else {
        return true;
    };
    parsed.as_array().map(|arr| !arr.is_empty()).unwrap_or(true)
}

fn rate_pct(numerator: i64, denominator: i64) -> Option<f64> {
    if denominator <= 0 {
        None
    } else {
        Some(((numerator as f64) * 100.0) / (denominator as f64))
    }
}

fn bounded_period(input_from: Option<&str>, input_to: Option<&str>) -> AppResult<(String, String)> {
    let now = crate::clock::now();
    let from = match input_from {
        Some(value) => DateTime::parse_from_rfc3339(value)
            .map_err(|_| {
                AppError::ValidationFailed(vec![
                    "GATE_PM_DATE_INVALID: from must be a valid RFC3339 timestamp.".to_string()
                ])
            })?
            .with_timezone(&Utc),
        None => now - Duration::days(30),
    };
    let to = match input_to {
        Some(value) => DateTime::parse_from_rfc3339(value)
            .map_err(|_| {
                AppError::ValidationFailed(vec![
                    "GATE_PM_DATE_INVALID: to must be a valid RFC3339 timestamp.".to_string()
                ])
            })?
            .with_timezone(&Utc),
        None => now,
    };
    if to < from {
        return Err(AppError::ValidationFailed(vec![
            "GATE_PM_DATE_ORDER: to must be greater than or equal to from.".to_string(),
        ]));
    }
    Ok((
        from.format("%Y-%m-%dT%H:%M:%SZ").to_string(),
        to.format("%Y-%m-%dT%H:%M:%SZ").to_string(),
    ))
}
async fn load_pm_routing_context(
    db: &impl ConnectionTrait,
    occurrence_id: i64,
) -> AppResult<(Option<i64>, Option<i64>)> {
    let row = db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT pp.assigned_team_id, e.installed_at_node_id
             FROM pm_occurrences po
             JOIN pm_plans pp ON pp.id = po.pm_plan_id
             LEFT JOIN equipment e ON e.id = pp.asset_scope_id AND pp.asset_scope_type = 'equipment'
             WHERE po.id = ?",
            [occurrence_id.into()],
        ))
        .await?
        .ok_or_else(|| AppError::NotFound {
            entity: "pm_occurrence".to_string(),
            id: occurrence_id.to_string(),
        })?;

    let assigned_team_id: Option<i64> = row.try_get("", "assigned_team_id")?;
    let installed_at_node_id: Option<i64> = row.try_get("", "installed_at_node_id")?;
    Ok((assigned_team_id, installed_at_node_id))
}

async fn emit_pm_occurrence_activity(
    db: &impl ConnectionTrait,
    occurrence: &PmOccurrence,
    event_code: &str,
    actor_id: Option<i64>,
    reason_code: Option<String>,
) -> AppResult<()> {
    let summary_json = json!({
        "pm_occurrence_id": occurrence.id,
        "pm_plan_id": occurrence.pm_plan_id,
        "status": occurrence.status,
        "reason_code": reason_code,
        "linked_work_order_id": occurrence.linked_work_order_id,
    });

    // Correlates the events of one occurrence on every device: by sync id, not the local id.
    let correlation = crate::sync::identity::optional_entity_sync_id(db, "pm_occurrences", occurrence.id)
        .await?
        // Every row gets a sync id at insert; a row without one keeps a device-marked key.
        .unwrap_or_else(|| format!("local-{}", occurrence.id));
    let _ = emit_activity_event(
        db,
        ActivityEventInput {
            event_class: "operational".to_string(),
            event_code: event_code.to_string(),
            source_module: "pm".to_string(),
            source_record_type: Some("pm_occurrence".to_string()),
            source_record_id: Some(occurrence.id.to_string()),
            entity_scope_id: None,
            actor_id,
            severity: if occurrence.status == "missed" {
                "warning".to_string()
            } else {
                "info".to_string()
            },
            summary_json: Some(summary_json),
            correlation_id: Some(format!("pm-occ-{correlation}")),
            visibility_scope: "entity".to_string(),
        },
    )
    .await;

    Ok(())
}

/// Who produces a PM notification event.
enum PmEventOrigin {
    /// A person's action on this device: the event is sent to the other devices.
    Person,
    /// Generated by every device for itself (`emitter::emit_device_event`), with the identity
    /// basis built from sync ids (`None` when the occurrence has no sync identity).
    EachDevice(Option<String>),
}

/// Notification about an occurrence.
#[allow(clippy::too_many_arguments)]
async fn emit_pm_notification(
    db: &impl ConnectionTrait,
    occurrence: &PmOccurrence,
    event_code: &str,
    category_code: &str,
    severity: &str,
    dedupe_key: Option<String>,
    reason_code: Option<String>,
    origin: PmEventOrigin,
) -> AppResult<()> {
    let (assigned_team_id, org_node_id) = load_pm_routing_context(db, occurrence.id).await?;
    let payload = json!({
        "source_module": "pm",
        "source_record_id": occurrence.id,
        "pm_occurrence_id": occurrence.id,
        "pm_plan_id": occurrence.pm_plan_id,
        "pm_plan_code": occurrence.plan_code,
        "pm_plan_title": occurrence.plan_title,
        "pm_status": occurrence.status,
        "due_at": occurrence.due_at,
        "assigned_team_id": assigned_team_id,
        "org_node_id": org_node_id,
        "reason_code": reason_code,
    });

    let input = NotificationEventInput {
        source_module: "pm".to_string(),
        source_record_id: Some(occurrence.id.to_string()),
        event_code: event_code.to_string(),
        category_code: category_code.to_string(),
        severity: severity.to_string(),
        dedupe_key,
        payload_json: Some(payload.to_string()),
        // Fallback text (email, older readers); the inbox renders `message` in the reader's language.
        title: match (&occurrence.plan_code, &occurrence.plan_title) {
            (Some(code), Some(title)) => format!("{code} — {title}"),
            (Some(code), None) => code.clone(),
            (None, Some(title)) => title.clone(),
            (None, None) => category_code.to_string(),
        },
        body: Some(format!(
            "{} · {}",
            occurrence.due_at.as_deref().unwrap_or("—"),
            occurrence.status
        )),
        action_url: Some(format!("/pm?occurrence={}", occurrence.id)),
    };
    let message = NotificationMessage::new(
        category_code,
        json!({
            "code": occurrence.plan_code,
            "title": occurrence.plan_title,
            "due_at": occurrence.due_at,
            "status": occurrence.status,
            "reason": reason_code,
        }),
    );
    match origin {
        PmEventOrigin::EachDevice(identity) => {
            emit_device_event_with(db, input, identity.as_deref(), Some(&message)).await?;
        }
        PmEventOrigin::Person => emit_notification_event_with(db, input, Some(&message)).await?,
    }

    Ok(())
}

/// Due occurrences are generated by the PM scheduler of every device (deterministic occurrence
/// ids), so is their notification and activity entry: kept on each device, not sent.
pub(crate) async fn emit_pm_due_event(db: &DatabaseConnection, occurrence_id: i64) -> AppResult<()> {
    let txn = db.begin().await?;
    crate::sync::capture::begin_suppression(&txn).await?;
    let occurrence = get_pm_occurrence_by_id(&txn, occurrence_id).await?;
    let identity = crate::sync::identity::optional_entity_sync_id(&txn, "pm_occurrences", occurrence.id)
        .await?
        .map(|sync_id| format!("pm.due|{sync_id}"));
    emit_pm_notification(
        &txn,
        &occurrence,
        "pm.due",
        "pm_due",
        "info",
        Some(format!("pm-due-{}-{}", occurrence.id, occurrence.due_basis)),
        None,
        PmEventOrigin::EachDevice(identity),
    )
    .await?;
    emit_pm_occurrence_activity(&txn, &occurrence, "pm.occurrence.generated", None, None).await?;
    crate::sync::capture::end_suppression(&txn).await?;
    txn.commit().await?;
    Ok(())
}

async fn emit_pm_missed_event(
    db: &DatabaseConnection,
    occurrence: &PmOccurrence,
    reason_code: Option<String>,
) -> AppResult<()> {
    emit_pm_notification(
        db,
        occurrence,
        "pm.missed",
        "pm_missed",
        "warning",
        Some(format!("pm-missed-open-{}", occurrence.id)),
        reason_code.clone(),
        PmEventOrigin::Person,
    )
    .await?;
    emit_pm_occurrence_activity(db, occurrence, "pm.occurrence.missed", None, reason_code).await?;
    Ok(())
}

async fn emit_pm_deferred_event(
    db: &DatabaseConnection,
    occurrence: &PmOccurrence,
    reason_code: Option<String>,
) -> AppResult<()> {
    emit_pm_notification(
        db,
        occurrence,
        "pm.deferred",
        "pm_deferred",
        "warning",
        Some(format!("pm-deferred-open-{}", occurrence.id)),
        reason_code.clone(),
        PmEventOrigin::Person,
    )
    .await?;
    emit_pm_occurrence_activity(db, occurrence, "pm.occurrence.deferred", None, reason_code).await?;
    Ok(())
}

/// Title of a DI/OT raised from a PM finding: what was found, on which asset (no codes or ids
/// of the PM records, no fixed-language template).
fn follow_up_title(occurrence: &PmOccurrence, finding: &PmExecutionFindingInput) -> String {
    const MAX_CHARS: usize = 120;
    let first_line = finding
        .description
        .lines()
        .map(str::trim)
        .find(|l| !l.is_empty())
        .unwrap_or_default();
    let base: String = if first_line.chars().count() > MAX_CHARS {
        let mut cut: String = first_line.chars().take(MAX_CHARS - 1).collect();
        cut.push('…');
        cut
    } else if first_line.is_empty() {
        occurrence.plan_title.clone().unwrap_or_default()
    } else {
        first_line.to_string()
    };
    crate::pm::wo_content::compose_title(&base, occurrence.asset_code.as_deref())
}

/// The refusals the follow-up of a finding would meet once the execution is written, with the same
/// codes (#185 N-R2-1): no acting user, a plan without an equipment scope, a retired equipment
/// (Déclassé / Rebuté); for a follow-up request an unknown submitter, an equipment with no location
/// or an inactive one, the request catalog (origin `pm`, type `repair`); for a
/// follow-up work order an unknown creator, equipment or org node, an equipment with no node
/// (`wo::queries::refuse_creator_equipment_and_node`), an unreadable planned start, and a type that
/// is unknown or not corrective.
async fn refuse_follow_ups_that_cannot_be_created(
    db: &DatabaseConnection,
    occurrence_id: i64,
    findings: &[PmExecutionFindingInput],
    actor_id: Option<i64>,
) -> AppResult<()> {
    let wants_di = findings.iter().any(|f| f.create_follow_up_di == Some(true));
    let wants_wo = findings.iter().any(|f| f.create_follow_up_work_order == Some(true));
    if !wants_di && !wants_wo {
        return Ok(());
    }
    let Some(actor_id) = actor_id else {
        return Err(AppError::ValidationFailed(vec![
            "GATE_PM_ACTING_USER_REQUIRED: An acting user is required to create the follow-up of a PM finding."
                .to_string(),
        ]));
    };
    let occurrence = get_pm_occurrence_by_id(db, occurrence_id).await?;
    let plan_row = db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT asset_scope_type, asset_scope_id FROM pm_plans WHERE id = ?",
            [occurrence.pm_plan_id.into()],
        ))
        .await?
        .ok_or_else(|| AppError::NotFound {
            entity: "pm_plan".to_string(),
            id: occurrence.pm_plan_id.to_string(),
        })?;
    let asset_scope_type: String = plan_row.try_get("", "asset_scope_type")?;
    let asset_scope_id: Option<i64> = plan_row.try_get("", "asset_scope_id")?;
    let Some(equipment_id) = asset_scope_id.filter(|_| asset_scope_type == "equipment") else {
        return Err(AppError::ValidationFailed(vec![
            "GATE_PM_FOLLOWUP_NO_EQUIPMENT: A PM finding follow-up requires a PM plan scoped to one equipment."
                .to_string(),
        ]));
    };
    if wants_di {
        crate::di::queries::refuse_retired_equipment(db, equipment_id).await?;
        let installed_at: Option<i64> = db
            .query_one(Statement::from_sql_and_values(
                DbBackend::Sqlite,
                "SELECT installed_at_node_id FROM equipment WHERE id = ?",
                [equipment_id.into()],
            ))
            .await?
            .ok_or_else(|| {
                AppError::ValidationFailed(vec![
                    "GATE_PM_FOLLOWUP_NO_EQUIPMENT: PM plan equipment not found for follow-up DI.".to_string(),
                ])
            })?
            .try_get("", "installed_at_node_id")?;
        let Some(org_node_id) = installed_at else {
            return Err(AppError::ValidationFailed(vec![
                "GATE_PM_FOLLOWUP_NO_LOCATION: PM plan equipment must have installed_at_node_id for follow-up DI routing."
                    .to_string(),
            ]));
        };
        crate::org::model_scope::assert_org_node_active(db, org_node_id).await?;
        crate::di::reference_catalog::validate_di_origin_code(db, "pm").await?;
        crate::di::reference_catalog::validate_di_request_type(db, "repair").await?;
        let submitter = db
            .query_one(Statement::from_sql_and_values(
                DbBackend::Sqlite,
                "SELECT id FROM user_accounts WHERE id = ?",
                [actor_id.into()],
            ))
            .await?;
        if submitter.is_none() {
            return Err(crate::di::queries::reference_invalid());
        }
    }
    if wants_wo {
        crate::wo::queries::refuse_retired_equipment(db, equipment_id).await?;
        crate::wo::queries::refuse_creator_equipment_and_node(db, actor_id, Some(equipment_id), None).await?;
        crate::wo::time::stored_planned_time(
            occurrence.due_at.as_deref(),
            crate::wo::time::CODE_PLANNED_START_UNREADABLE,
        )?;
        for finding in findings.iter().filter(|f| f.create_follow_up_work_order == Some(true)) {
            follow_up_work_order_type_code(db, finding.follow_up_work_order_type_id).await?;
        }
    }
    Ok(())
}

async fn create_follow_up_di_from_finding(
    db: &DatabaseConnection,
    occurrence: &PmOccurrence,
    finding: &PmExecutionFindingInput,
    actor_id: i64,
) -> AppResult<i64> {
    let plan_row = db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT asset_scope_type, asset_scope_id
             FROM pm_plans
             WHERE id = ?",
            [occurrence.pm_plan_id.into()],
        ))
        .await?
        .ok_or_else(|| AppError::NotFound {
            entity: "pm_plan".to_string(),
            id: occurrence.pm_plan_id.to_string(),
        })?;

    let asset_scope_type: String = plan_row.try_get("", "asset_scope_type")?;
    let asset_scope_id: Option<i64> = plan_row.try_get("", "asset_scope_id")?;
    if asset_scope_type != "equipment" || asset_scope_id.is_none() {
        return Err(AppError::ValidationFailed(vec![
            "GATE_PM_FOLLOWUP_NO_EQUIPMENT: Follow-up DI creation requires PM plan asset_scope_type = 'equipment' with asset_scope_id.".to_string(),
        ]));
    }

    let equipment_id = asset_scope_id.expect("validated equipment id");
    let node_row = db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT installed_at_node_id FROM equipment WHERE id = ?",
            [equipment_id.into()],
        ))
        .await?
        .ok_or_else(|| {
            AppError::ValidationFailed(vec![
                "GATE_PM_FOLLOWUP_NO_EQUIPMENT: PM plan equipment not found for follow-up DI.".to_string(),
            ])
        })?;
    let org_node_id: Option<i64> = node_row.try_get("", "installed_at_node_id")?;
    let Some(org_node_id) = org_node_id else {
        return Err(AppError::ValidationFailed(vec![
            "GATE_PM_FOLLOWUP_NO_LOCATION: PM plan equipment must have installed_at_node_id for follow-up DI routing."
                .to_string(),
        ]));
    };

    // Finding severity (critical / high / medium / low) → level of the shared DI / OT urgency
    // scale, with the same correspondence as the migrated request codes
    // (`urgency_scale::legacy_urgency_code`); an unknown or missing severity is normal work.
    use crate::reference::urgency_scale::{legacy_urgency_code, UrgencyCode};
    let urgency = finding
        .severity
        .as_deref()
        .and_then(legacy_urgency_code)
        .unwrap_or(UrgencyCode::Normal);

    let impact = match urgency {
        UrgencyCode::Emergency => "critical",
        UrgencyCode::Urgent | UrgencyCode::High => "major",
        UrgencyCode::Normal | UrgencyCode::Low => "minor",
    };

    let symptom_code_id =
        crate::di::reference_catalog::resolve_di_symptom_id_by_code(db, &finding.finding_type).await?;

    let di = create_intervention_request(
        db,
        DiCreateInput {
            equipment_id,
            org_node_id,
            title: follow_up_title(occurrence, finding),
            description: finding.description.clone(),
            origin_type: "pm".to_string(),
            request_type: "repair".to_string(),
            symptom_code_id,
            impact_level: impact.to_string(),
            production_impact: false,
            safety_flag: urgency == UrgencyCode::Emergency,
            environmental_flag: false,
            quality_flag: false,
            reported_urgency: urgency.as_str().to_string(),
            observed_at: Some(now_rfc3339()),
            source_inspection_anomaly_id: None,
            submitter_id: actor_id,
        },
    )
    .await?;

    Ok(di.id)
}

async fn create_follow_up_wo_from_finding(
    db: &DatabaseConnection,
    occurrence: &PmOccurrence,
    finding: &PmExecutionFindingInput,
    actor_id: i64,
    source_di_id: Option<i64>,
) -> AppResult<i64> {
    let plan_row = db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT asset_scope_type, asset_scope_id
             FROM pm_plans
             WHERE id = ?",
            [occurrence.pm_plan_id.into()],
        ))
        .await?
        .ok_or_else(|| AppError::NotFound {
            entity: "pm_plan".to_string(),
            id: occurrence.pm_plan_id.to_string(),
        })?;
    let asset_scope_type: String = plan_row.try_get("", "asset_scope_type")?;
    let asset_scope_id: Option<i64> = plan_row.try_get("", "asset_scope_id")?;
    if asset_scope_type != "equipment" || asset_scope_id.is_none() {
        return Err(AppError::ValidationFailed(vec![
            "GATE_PM_FOLLOWUP_NO_EQUIPMENT: Cannot create follow-up OT without equipment scope on PM plan.".to_string(),
        ]));
    }
    let wo_type_code = follow_up_work_order_type_code(db, finding.follow_up_work_order_type_id).await?;

    let wo = wo_queries::create_work_order(
        db,
        WoCreateInput {
            type_code: wo_type_code,
            equipment_id: asset_scope_id,
            location_id: None,
            source_di_id,
            source_inspection_anomaly_id: None,
            source_ram_ishikawa_diagram_id: None,
            source_ishikawa_flow_node_id: None,
            source_rca_cause_text: None,
            entity_id: None,
            planner_id: None,
            urgency_code: None,
            subtype_code: None,
            title: follow_up_title(occurrence, finding),
            description: Some(finding.description.clone()),
            // The origin is the PM finding → OT link (`pm_findings.follow_up_work_order_id`).
            notes: None,
            planned_start: None,
            planned_end: None,
            shift: None,
            expected_duration_hours: None,
            creator_id: actor_id,
            requires_permit: None,
        },
    )
    .await?;

    Ok(wo.id)
}

/// Stable gate code of a follow-up OT type that is not corrective work.
pub const GATE_PM_FOLLOW_UP_NOT_CORRECTIVE: &str = "GATE_PM_FOLLOW_UP_NOT_CORRECTIVE";

/// Type of the OT raised from a PM finding. A fault found during preventive work is repaired as
/// deferred corrective maintenance (EN 13306), so the OT counts as a failure found by PM; an
/// explicit type must be of a corrective nature.
async fn follow_up_work_order_type_code(db: &DatabaseConnection, explicit_type_id: Option<i64>) -> AppResult<String> {
    use crate::wo::types::{default_type_for_nature, list_work_order_types, MaintenanceNature};
    let Some(type_id) = explicit_type_id else {
        return Ok(default_type_for_nature(db, MaintenanceNature::CorrectiveDeferred)
            .await?
            .code);
    };
    let ty = list_work_order_types(db)
        .await?
        .into_iter()
        .find(|t| t.id == type_id && t.is_active)
        .ok_or_else(|| {
            AppError::ValidationFailed(vec![format!(
                "GATE_PM_WO_TYPE_UNKNOWN: Type d'OT introuvable (type_id={type_id})."
            )])
        })?;
    if !ty
        .nature
        .as_deref()
        .and_then(MaintenanceNature::parse)
        .is_some_and(|n| n.is_corrective())
    {
        return Err(AppError::ValidationFailed(vec![format!(
            "{GATE_PM_FOLLOW_UP_NOT_CORRECTIVE}: un OT de suite de constat préventif est de nature corrective \
             (type '{}' refusé).",
            ty.code
        )]));
    }
    Ok(ty.code)
}

pub async fn list_pm_executions(db: &DatabaseConnection, filter: PmExecutionFilter) -> AppResult<Vec<PmExecution>> {
    let mut sql = format!(
        "SELECT pe.id, pe.pm_occurrence_id, pe.work_order_id, wo.code AS work_order_code, pe.execution_result,
                pe.executed_at, pe.notes, pe.actor_id, pe.actual_duration_hours, pe.actual_labor_hours, pe.created_at,
                pe.meter_reading, pe.timing_status, {WORK_ENDED_AT}
         FROM pm_executions pe
         LEFT JOIN work_orders wo ON wo.id = pe.work_order_id
         LEFT JOIN pm_occurrences po ON po.id = pe.pm_occurrence_id
         WHERE 1 = 1"
    );
    let mut binds: Vec<sea_orm::Value> = Vec::new();

    if let Some(occurrence_id) = filter.occurrence_id {
        sql.push_str(" AND pe.pm_occurrence_id = ?");
        binds.push(occurrence_id.into());
    }
    if let Some(pm_plan_id) = filter.pm_plan_id {
        sql.push_str(" AND po.pm_plan_id = ?");
        binds.push(pm_plan_id.into());
    }

    sql.push_str(" ORDER BY pe.executed_at DESC, pe.id DESC");

    let rows = db
        .query_all(Statement::from_sql_and_values(DbBackend::Sqlite, &sql, binds))
        .await?;
    rows.iter().map(decode_pm_execution_row).collect()
}

pub async fn list_pm_findings(db: &DatabaseConnection, execution_id: i64) -> AppResult<Vec<PmFinding>> {
    let rows = db
        .query_all(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT pf.id, pf.pm_execution_id, pf.finding_type, pf.severity, pf.description,
                    pf.follow_up_di_id, pf.follow_up_work_order_id,
                    di.code AS follow_up_di_code,
                    wo.code AS follow_up_work_order_code,
                    pf.created_at
             FROM pm_findings pf
             LEFT JOIN intervention_requests di ON di.id = pf.follow_up_di_id
             LEFT JOIN work_orders wo ON wo.id = pf.follow_up_work_order_id
             WHERE pf.pm_execution_id = ?
             ORDER BY pf.id ASC",
            [execution_id.into()],
        ))
        .await?;
    rows.iter().map(decode_pm_finding_row).collect()
}

pub async fn list_pm_recurring_findings(
    db: &DatabaseConnection,
    input: PmRecurringFindingsInput,
) -> AppResult<Vec<PmRecurringFinding>> {
    let days_window = input.days_window.unwrap_or(90).clamp(1, 3650);
    let min_occurrences = input.min_occurrences.unwrap_or(2).max(2);
    let threshold = (crate::clock::now() - Duration::days(days_window))
        .format("%Y-%m-%dT%H:%M:%SZ")
        .to_string();

    let mut sql = String::from(
        "SELECT po.pm_plan_id,
                pp.code AS plan_code,
                pf.finding_type,
                COUNT(*) AS occurrence_count,
                MIN(pe.executed_at) AS first_seen_at,
                MAX(pe.executed_at) AS last_seen_at,
                MAX(COALESCE(pf.severity, '')) AS latest_severity
         FROM pm_findings pf
         JOIN pm_executions pe ON pe.id = pf.pm_execution_id
         JOIN pm_occurrences po ON po.id = pe.pm_occurrence_id
         JOIN pm_plans pp ON pp.id = po.pm_plan_id
         WHERE pe.executed_at >= ?",
    );

    let mut binds: Vec<sea_orm::Value> = vec![threshold.into()];
    if let Some(pm_plan_id) = input.pm_plan_id {
        sql.push_str(" AND po.pm_plan_id = ?");
        binds.push(pm_plan_id.into());
    }

    sql.push_str(
        " GROUP BY po.pm_plan_id, pp.code, pf.finding_type
          HAVING COUNT(*) >= ?
          ORDER BY occurrence_count DESC, last_seen_at DESC",
    );
    binds.push(min_occurrences.into());

    let rows = db
        .query_all(Statement::from_sql_and_values(DbBackend::Sqlite, &sql, binds))
        .await?;

    let mut out: Vec<PmRecurringFinding> = Vec::new();
    for row in rows {
        let latest_severity = row.try_get::<String>("", "latest_severity")?;
        out.push(PmRecurringFinding {
            pm_plan_id: row.try_get("", "pm_plan_id")?,
            plan_code: row.try_get("", "plan_code")?,
            finding_type: row.try_get("", "finding_type")?,
            occurrence_count: row.try_get("", "occurrence_count")?,
            first_seen_at: row.try_get("", "first_seen_at")?,
            last_seen_at: row.try_get("", "last_seen_at")?,
            latest_severity: if latest_severity.is_empty() {
                None
            } else {
                Some(latest_severity)
            },
        });
    }

    Ok(out)
}

/// Lifetime reading of the meter the occurrence's version counts on (meter strategy, or the
/// `meter` block of a "whichever comes first" version), on the occurrence's asset.
async fn occurrence_meter_reading(db: &DatabaseConnection, occurrence: &PmOccurrence) -> AppResult<Option<f64>> {
    let row = db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT trigger_definition_json FROM pm_plan_versions WHERE id = ?",
            [occurrence.plan_version_id.into()],
        ))
        .await?;
    let Some(row) = row else {
        return Ok(None);
    };
    let raw: String = row.try_get("", "trigger_definition_json")?;
    meter_reading_of(db, &raw, occurrence.strategy_type.as_deref(), occurrence.equipment_id).await
}

/// The lifetime reading of the meter a plan version's trigger names, on one asset.
pub(crate) async fn meter_reading_of(
    db: &impl ConnectionTrait,
    trigger_definition_json: &str,
    strategy_type: Option<&str>,
    equipment_id: Option<i64>,
) -> AppResult<Option<f64>> {
    let Ok(Value::Object(trigger)) = serde_json::from_str::<Value>(trigger_definition_json) else {
        return Ok(None);
    };
    let spec = if strategy_type == Some("meter") {
        Some(trigger.clone())
    } else {
        trigger.get("meter").and_then(Value::as_object).cloned()
    };
    let Some(spec) = spec else {
        return Ok(None);
    };
    Ok(crate::pm::generation::resolve_meter(db, &spec, equipment_id)
        .await?
        .map(|m| m.lifetime))
}

pub async fn execute_pm_occurrence(
    db: &DatabaseConnection,
    input: ExecutePmOccurrenceInput,
) -> AppResult<ExecutePmOccurrenceResult> {
    let execution_result = normalize_execution_result(&input.execution_result)?;
    let findings_input = input.findings.clone().unwrap_or_default();

    if execution_result == "completed_no_findings" && !findings_input.is_empty() {
        return Err(AppError::ValidationFailed(vec![
            "GATE_PM_FINDINGS_NOT_ALLOWED: completed_no_findings cannot include findings payload.".to_string(),
        ]));
    }
    if execution_result == "completed_with_findings" && findings_input.is_empty() {
        return Err(AppError::ValidationFailed(vec![
            "GATE_PM_FINDINGS_REQUIRED: completed_with_findings requires at least one finding.".to_string(),
        ]));
    }

    // Reasons and severities are values of the governed lists (`pm::reason_catalog`), checked
    // before anything is written.
    let defer_reason = match normalize_optional_reason(input.defer_reason_code.clone()) {
        Some(code) => Some(crate::pm::reason_catalog::checked_reason(db, "defer_reason_code", &code).await?),
        None => None,
    };
    let miss_reason = match normalize_optional_reason(input.miss_reason_code.clone()) {
        Some(code) => Some(crate::pm::reason_catalog::checked_reason(db, "miss_reason_code", &code).await?),
        None => None,
    };
    for finding in &findings_input {
        if finding.finding_type.trim().is_empty() {
            return Err(AppError::ValidationFailed(vec![
                "GATE_PM_FINDING_TYPE_REQUIRED: finding_type is required for each PM finding.".to_string(),
            ]));
        }
        if finding.description.trim().is_empty() {
            return Err(AppError::ValidationFailed(vec![
                "GATE_PM_FINDING_DESCRIPTION_REQUIRED: description is required for each PM finding.".to_string(),
            ]));
        }
        if let Some(severity) = finding.severity.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            crate::pm::reason_catalog::checked_severity(db, severity).await?;
        }
    }

    if execution_result == "deferred" && defer_reason.is_none() {
        return Err(AppError::ValidationFailed(vec![
            "GATE_PM_REASON_REQUIRED: defer_reason_code is required for deferred execution outcomes.".to_string(),
        ]));
    }
    if execution_result == "missed" && miss_reason.is_none() {
        return Err(AppError::ValidationFailed(vec![
            "GATE_PM_REASON_REQUIRED: miss_reason_code is required for missed execution outcomes.".to_string(),
        ]));
    }

    let next_status = match execution_result.as_str() {
        "completed_no_findings" | "completed_with_findings" => "completed".to_string(),
        "deferred" => "deferred".to_string(),
        "missed" => "missed".to_string(),
        "cancelled" => "cancelled".to_string(),
        _ => unreachable!(),
    };

    // The follow-ups the findings ask for are checked before anything is written: an execution
    // is never recorded with its follow-up refused halfway (AU-73, review S4).
    refuse_follow_ups_that_cannot_be_created(db, input.occurrence_id, &findings_input, input.actor_id).await?;

    let executed_at = now_rfc3339();

    // The work order the execution names is checked before anything is written too (#185 N-R2-1).
    // The transition below never links a work order (`generate_work_order: false`), so the
    // occurrence's link read now is the one the execution is recorded against.
    let linked_before = get_pm_occurrence_by_id(db, input.occurrence_id)
        .await?
        .linked_work_order_id;
    if let (Some(linked), Some(provided)) = (linked_before, input.work_order_id) {
        if linked != provided {
            return Err(AppError::ValidationFailed(vec![
                "GATE_PM_WO_MISMATCH: work_order_id must match linked occurrence work order when one already exists."
                    .to_string(),
            ]));
        }
    }
    let wo_row = match input.work_order_id.or(linked_before) {
        Some(wo_id) => Some(
            db.query_one(Statement::from_sql_and_values(
                DbBackend::Sqlite,
                // The order's actual end, unless it is after this recording (`WORK_ENDED_AT`).
                "SELECT id, code, actual_duration_hours, active_labor_hours,
                        CASE WHEN datetime(actual_end) <= datetime(?) THEN actual_end END AS work_ended_at
                 FROM work_orders
                 WHERE id = ?",
                [executed_at.clone().into(), wo_id.into()],
            ))
            .await?
            .ok_or_else(|| {
                AppError::ValidationFailed(vec!["GATE_PM_WO_UNKNOWN: work_order_id does not exist.".to_string()])
            })?,
        ),
        None => None,
    };

    let occurrence = transition_pm_occurrence(
        db,
        TransitionPmOccurrenceInput {
            occurrence_id: input.occurrence_id,
            expected_row_version: input.expected_occurrence_row_version,
            next_status,
            reason_code: defer_reason.clone().or(miss_reason.clone()),
            note: input.note.clone(),
            generate_work_order: Some(false),
            work_order_type_id: None,
            actor_id: input.actor_id,
        },
    )
    .await?;

    // Recorded as given; without one the execution has no actor (never a stand-in user).
    let actor_id = input.actor_id;
    // A follow-up request or work order is created by someone: it needs the acting user.
    let creator = || {
        actor_id.ok_or_else(|| {
            AppError::ValidationFailed(vec![
                "GATE_PM_ACTING_USER_REQUIRED: An acting user is required to create the follow-up of a PM finding."
                    .to_string(),
            ])
        })
    };
    let mut work_order_id = input.work_order_id.or(linked_before);

    let mut work_order_code: Option<String> = None;
    let mut actual_duration_hours: Option<f64> = None;
    let mut actual_labor_hours: Option<f64> = None;
    let mut work_ended_at: Option<String> = None;

    if let Some(wo_row) = wo_row {
        work_order_code = wo_row.try_get("", "code")?;
        actual_duration_hours = wo_row.try_get("", "actual_duration_hours")?;
        actual_labor_hours = wo_row.try_get("", "active_labor_hours")?;
        work_ended_at = wo_row.try_get("", "work_ended_at")?;
    }

    // Completed work: lifetime meter reading (anchor of the next meter cycle) and timing against
    // the occurrence's tolerance window.
    let (meter_reading, timing_status) = if matches!(
        execution_result.as_str(),
        "completed_no_findings" | "completed_with_findings"
    ) {
        let reading = occurrence_meter_reading(db, &occurrence).await?;
        // The day the work ended (the order's actual end, else this recording), against the
        // window's days, on this PC's days. Stored with the execution: a PC that receives it
        // keeps this judgement.
        let days = crate::pm::due_day::PmDays::at(crate::clock::now())
            .timing_days_of(db, occurrence.id, work_ended_at.as_deref().unwrap_or(&executed_at))
            .await?;
        let meter = (occurrence.window_start_meter, occurrence.window_end_meter);
        let timing = crate::pm::schedule::classify_timing(meter, reading, days);
        (reading, timing.map(str::to_string))
    } else {
        (None, None)
    };

    let inserted_execution = db
        .execute(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "INSERT INTO pm_executions
            (pm_occurrence_id, work_order_id, execution_result, executed_at, completed_by_id, notes, actor_id,
             actual_duration_hours, actual_labor_hours, created_at, meter_reading, timing_status)
         VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?)",
            [
                occurrence.id.into(),
                work_order_id.into(),
                execution_result.clone().into(),
                executed_at.clone().into(),
                input.note.clone().into(),
                actor_id.into(),
                actual_duration_hours.into(),
                actual_labor_hours.into(),
                executed_at.clone().into(),
                meter_reading.into(),
                timing_status.clone().into(),
            ],
        ))
        .await?;
    let execution_id = crate::db::inserted_id(&inserted_execution)?;

    let execution_row = db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            format!(
                "SELECT pe.id, pe.pm_occurrence_id, pe.work_order_id, wo.code AS work_order_code,
                        pe.execution_result, pe.executed_at, pe.notes, pe.actor_id, pe.actual_duration_hours,
                        pe.actual_labor_hours, pe.created_at, pe.meter_reading, pe.timing_status, {WORK_ENDED_AT}
                 FROM pm_executions pe
                 LEFT JOIN work_orders wo ON wo.id = pe.work_order_id
                 WHERE pe.id = ?"
            ),
            [execution_id.into()],
        ))
        .await?
        .ok_or_else(|| AppError::Internal(anyhow::anyhow!("failed to read inserted PM execution")))?;
    let execution = decode_pm_execution_row(&execution_row)?;

    for finding in findings_input {
        // Both checked non-empty before anything was written.
        let finding_type = finding.finding_type.trim().to_uppercase();
        let description = finding.description.trim().to_string();

        let mut follow_up_di_id: Option<i64> = None;
        let mut follow_up_wo_id: Option<i64> = None;

        if finding.create_follow_up_di == Some(true) {
            follow_up_di_id = Some(create_follow_up_di_from_finding(db, &occurrence, &finding, creator()?).await?);
        }

        if finding.create_follow_up_work_order == Some(true) {
            follow_up_wo_id =
                Some(create_follow_up_wo_from_finding(db, &occurrence, &finding, creator()?, follow_up_di_id).await?);
        }

        db.execute(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "INSERT INTO pm_findings
                (pm_execution_id, finding_type, severity, description, follow_up_di_id, follow_up_work_order_id)
             VALUES (?, ?, ?, ?, ?, ?)",
            [
                execution.id.into(),
                finding_type.into(),
                finding.severity.clone().map(|v| v.to_lowercase()).into(),
                description.into(),
                follow_up_di_id.into(),
                follow_up_wo_id.into(),
            ],
        ))
        .await?;

        if follow_up_di_id.is_some() || follow_up_wo_id.is_some() {
            let _ = emit_pm_notification(
                db,
                &occurrence,
                "pm.follow_up_created",
                "pm_follow_up_created",
                "info",
                None,
                None,
                PmEventOrigin::Person,
            )
            .await;
            let _ = emit_pm_occurrence_activity(db, &occurrence, "pm.finding.follow_up_created", actor_id, None).await;
        }
    }

    if execution_result == "deferred" {
        let _ = emit_pm_deferred_event(db, &occurrence, defer_reason).await;
    } else if execution_result == "missed" {
        let _ = emit_pm_missed_event(db, &occurrence, miss_reason).await;
    }

    let findings = list_pm_findings(db, execution.id).await?;

    if work_order_code.is_some() && work_order_id.is_none() {
        work_order_id = occurrence.linked_work_order_id;
    }

    // Floating/meter strategies need a fresh due slot after completion.
    if matches!(
        execution_result.as_str(),
        "completed_no_findings" | "completed_with_findings"
    ) {
        let _ = generate_pm_occurrences(
            db,
            GeneratePmOccurrencesInput {
                pm_plan_id: Some(occurrence.pm_plan_id),
                as_of: None,
                horizon_days: Some(30),
                equipment_id: None,
                event_codes: None,
                condition_codes: None,
            },
        )
        .await;
    }

    Ok(ExecutePmOccurrenceResult {
        occurrence,
        execution: PmExecution {
            work_order_id,
            work_order_code,
            actual_duration_hours,
            actual_labor_hours,
            ..execution
        },
        findings,
    })
}

/// Stamps who deletes a PM plan or version (`table`): `delete_requested_by_id` and `changed_by_id`
/// (migration 308), at `expected_row_version` (refused when it changed meanwhile), then stages that
/// change for sync, so it travels before the delete that follows in the same transaction
/// (`commands::pm_delete`; the capture drain stages an entity's current state: drained after the
/// delete, the stamp would be lost). Another PC judges the deleter's `pm.delete` with it
/// (`pm::sync_check::inbound_delete_check`).
pub(crate) async fn stamp_pm_delete(
    tx: &impl ConnectionTrait,
    table: &'static str,
    id: i64,
    expected_row_version: i64,
    actor: i64,
) -> AppResult<()> {
    let stamped = tx
        .execute(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            format!(
                "UPDATE {table} SET delete_requested_by_id = ?, changed_by_id = ?, row_version = row_version + 1 \
                 WHERE id = ? AND row_version = ?"
            ),
            [actor.into(), actor.into(), id.into(), expected_row_version.into()],
        ))
        .await?;
    if stamped.rows_affected() == 0 {
        return Err(AppError::ValidationFailed(vec![
            "GATE_RECORD_CHANGED_ELSEWHERE: PM delete failed (the record changed meanwhile).".to_string(),
        ]));
    }
    crate::sync::capture::drain_capture_journal(tx).await?;
    Ok(())
}
