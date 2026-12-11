use chrono::{Duration, SecondsFormat, Utc};
use sea_orm::{ConnectionTrait, DatabaseConnection, DbBackend, Statement, TransactionTrait};
use uuid::Uuid;

use crate::errors::{AppError, AppResult};
use crate::reliability::analysis_input::{
    build_input_spec_json, dataset_hash_sha256, ExposurePart, ExposureProvenance, FailurePart,
};
use crate::reliability::compute::{
    compute_reliability_kpis, counts_in_mtbf, KpiFailureEvent, ReliabilityKpiComputeInput,
    RELIABILITY_KPI_ALGORITHM_VERSION,
};
use crate::reliability::domain::{
    CostOfFailureFilter, CostOfFailureRow, DeactivateFailureCodeInput, DismissRamDataQualityIssueInput,
    EquipmentMissingExposureRow, FailureCode, FailureCodeUpsertInput, FailureCodesFilter, FailureEvent,
    FailureEventsFilter, FailureHierarchy, FailureHierarchyUpsertInput, Iso14224DatasetCompleteness,
    RamDataQualityIssue, RamDataQualityIssuesFilter, RamEquipmentQualityBadge, RefreshReliabilityKpiSnapshotInput,
    ReliabilityAnalysisInputEvaluation, ReliabilityKpiSnapshot, ReliabilityKpiSnapshotsFilter, RuntimeExposureLog,
    RuntimeExposureLogsFilter, UpsertFailureEventInput, UpsertRuntimeExposureLogInput, UserDismissal,
    WoMissingFailureModeRow,
};
use crate::reliability::exposure_inference::infer_exposure_hours;
use crate::sync::identity::new_entity_sync_id;

const FAILURE_MODES_DOMAIN_CODE: &str = "WORK.FAILURE_MODES";
const SYNTHETIC_FAILURE_HIERARCHY_ID: i64 = 1;

const WO_FAILURE_SOURCE: &str = "work_order";

const EXPOSURE_TYPES: &[&str] = &["hours", "cycles", "output_distance", "production_output"];
const RUNTIME_SOURCE_TYPES: &[&str] = &["meter_reading", "iot_counter", "manual", "calendar_operating_schedule"];

fn decode_err(field: &str, err: impl std::fmt::Display) -> AppError {
    AppError::SyncError(format!("Failed to decode reliability field '{field}': {err}"))
}

fn i64_to_bool(v: i64) -> bool {
    v != 0
}

fn bool_to_i64(b: bool) -> i64 {
    i64::from(b)
}

fn map_hierarchy(row: &sea_orm::QueryResult) -> AppResult<FailureHierarchy> {
    Ok(FailureHierarchy {
        id: row.try_get("", "id").map_err(|e| decode_err("id", e))?,
        entity_sync_id: row
            .try_get("", "entity_sync_id")
            .map_err(|e| decode_err("entity_sync_id", e))?,
        name: row.try_get("", "name").map_err(|e| decode_err("name", e))?,
        asset_scope_json: row
            .try_get("", "asset_scope")
            .map_err(|e| decode_err("asset_scope", e))?,
        version_no: row.try_get("", "version_no").map_err(|e| decode_err("version_no", e))?,
        is_active: i64_to_bool(
            row.try_get::<i64>("", "is_active")
                .map_err(|e| decode_err("is_active", e))?,
        ),
        row_version: row
            .try_get("", "row_version")
            .map_err(|e| decode_err("row_version", e))?,
    })
}

fn map_code(row: &sea_orm::QueryResult) -> AppResult<FailureCode> {
    Ok(FailureCode {
        id: row.try_get("", "id").map_err(|e| decode_err("id", e))?,
        entity_sync_id: row
            .try_get("", "entity_sync_id")
            .map_err(|e| decode_err("entity_sync_id", e))?,
        hierarchy_id: row
            .try_get("", "hierarchy_id")
            .map_err(|e| decode_err("hierarchy_id", e))?,
        parent_id: row
            .try_get::<Option<i64>>("", "parent_id")
            .map_err(|e| decode_err("parent_id", e))?,
        code: row.try_get("", "code").map_err(|e| decode_err("code", e))?,
        label: row.try_get("", "label").map_err(|e| decode_err("label", e))?,
        code_type: row.try_get("", "code_type").map_err(|e| decode_err("code_type", e))?,
        iso_14224_annex_ref: row
            .try_get::<Option<String>>("", "iso_14224_annex_ref")
            .map_err(|e| decode_err("iso_14224_annex_ref", e))?,
        is_active: i64_to_bool(
            row.try_get::<i64>("", "is_active")
                .map_err(|e| decode_err("is_active", e))?,
        ),
        row_version: row
            .try_get("", "row_version")
            .map_err(|e| decode_err("row_version", e))?,
    })
}

fn opt_i64(v: Option<i64>) -> sea_orm::Value {
    v.map(sea_orm::Value::from)
        .unwrap_or_else(|| sea_orm::Value::from(None::<i64>))
}

fn opt_string(v: Option<String>) -> sea_orm::Value {
    v.map(sea_orm::Value::from)
        .unwrap_or_else(|| sea_orm::Value::from(None::<String>))
}

fn validate_asset_scope_json(raw: &str) -> AppResult<()> {
    serde_json::from_str::<serde_json::Value>(raw).map_err(|e| {
        AppError::ValidationFailed(vec![format!("GATE_REL_ASSET_SCOPE_INVALID: asset_scope JSON: {e}")])
    })?;
    Ok(())
}

async fn last_insert_id(db: &impl ConnectionTrait) -> AppResult<i64> {
    let row = db
        .query_one(Statement::from_string(
            DbBackend::Sqlite,
            "SELECT last_insert_rowid() AS id".to_string(),
        ))
        .await?
        .ok_or_else(|| AppError::SyncError("last_insert_rowid missing.".into()))?;
    row.try_get("", "id").map_err(|e| decode_err("id", e))
}

pub async fn list_failure_hierarchies(db: &DatabaseConnection) -> AppResult<Vec<FailureHierarchy>> {
    let domain_row = db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT id, code, name
             FROM reference_domains
             WHERE UPPER(TRIM(code)) = UPPER(TRIM(?))
             LIMIT 1",
            [FAILURE_MODES_DOMAIN_CODE.into()],
        ))
        .await?;
    let Some(row) = domain_row else {
        return Ok(Vec::new());
    };

    let domain_name: String = row
        .try_get::<Option<String>>("", "name")
        .map_err(|e| decode_err("name", e))?
        .unwrap_or_else(|| "Modes de défaillance".to_string());
    Ok(vec![FailureHierarchy {
        id: SYNTHETIC_FAILURE_HIERARCHY_ID,
        entity_sync_id: format!("reference_domain:{FAILURE_MODES_DOMAIN_CODE}"),
        name: domain_name,
        asset_scope_json: "{}".to_string(),
        version_no: 1,
        is_active: true,
        row_version: 1,
    }])
}

pub async fn list_failure_codes(db: &DatabaseConnection, filter: FailureCodesFilter) -> AppResult<Vec<FailureCode>> {
    if filter.hierarchy_id != SYNTHETIC_FAILURE_HIERARCHY_ID {
        return Ok(Vec::new());
    }
    let inc = i64::from(filter.include_inactive.unwrap_or(false));
    let rows = db
        .query_all(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT
                rv.id AS id,
                ('ref_failure_mode:' || rv.id) AS entity_sync_id,
                ? AS hierarchy_id,
                rv.parent_id AS parent_id,
                rv.code AS code,
                rv.label AS label,
                'mode' AS code_type,
                NULL AS iso_14224_annex_ref,
                rv.is_active AS is_active,
                COALESCE(rs.version_no, 1) AS row_version
             FROM reference_values rv
             INNER JOIN reference_sets rs ON rs.id = rv.set_id
             INNER JOIN reference_domains rd ON rd.id = rs.domain_id
             WHERE UPPER(TRIM(rd.code)) = UPPER(TRIM(?))
               AND (rv.is_active = 1 OR ? = 1)
             ORDER BY rv.sort_order ASC, rv.code ASC",
            [
                SYNTHETIC_FAILURE_HIERARCHY_ID.into(),
                FAILURE_MODES_DOMAIN_CODE.into(),
                inc.into(),
            ],
        ))
        .await?;
    rows.iter().map(map_code).collect()
}

pub async fn upsert_failure_hierarchy(
    db: &DatabaseConnection,
    input: FailureHierarchyUpsertInput,
) -> AppResult<FailureHierarchy> {
    validate_asset_scope_json(&input.asset_scope_json)?;
    let name = input.name.trim().to_string();
    if name.is_empty() {
        return Err(AppError::ValidationFailed(vec![
            "GATE_REL_NAME_REQUIRED: name required.".into(),
        ]));
    }

    let txn = db.begin().await?;
    let row = if let Some(id) = input.id {
        let exp = input.expected_row_version.ok_or_else(|| {
            AppError::ValidationFailed(vec![
                "GATE_INV_ROW_VERSION_REQUIRED: expected_row_version required.".into()
            ])
        })?;
        let n = txn
            .execute(Statement::from_sql_and_values(
                DbBackend::Sqlite,
                "UPDATE failure_hierarchies SET name = ?, asset_scope = ?, version_no = ?, is_active = ?,
                 row_version = row_version + 1
                 WHERE id = ? AND row_version = ?",
                [
                    name.clone().into(),
                    input.asset_scope_json.clone().into(),
                    input.version_no.into(),
                    bool_to_i64(input.is_active).into(),
                    id.into(),
                    exp.into(),
                ],
            ))
            .await?
            .rows_affected();
        if n == 0 {
            return Err(AppError::ValidationFailed(vec![
                "GATE_RECORD_CHANGED_ELSEWHERE: failure_hierarchies update conflict or not found.".into(),
            ]));
        }
        txn.query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT id, entity_sync_id, name, asset_scope, version_no, is_active, row_version
             FROM failure_hierarchies WHERE id = ?",
            [id.into()],
        ))
        .await?
    } else {
        let eid = format!("failure_hierarchy:{}", Uuid::new_v4());
        txn.execute(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "INSERT INTO failure_hierarchies (entity_sync_id, name, asset_scope, version_no, is_active, row_version)
             VALUES (?, ?, ?, ?, ?, 1)",
            [
                eid.into(),
                name.into(),
                input.asset_scope_json.into(),
                input.version_no.into(),
                bool_to_i64(input.is_active).into(),
            ],
        ))
        .await?;
        let new_id = last_insert_id(&txn).await?;
        txn.query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT id, entity_sync_id, name, asset_scope, version_no, is_active, row_version
             FROM failure_hierarchies WHERE id = ?",
            [new_id.into()],
        ))
        .await?
    }
    .ok_or_else(|| AppError::SyncError("failure_hierarchies row missing after upsert.".into()))?;

    let mapped = map_hierarchy(&row)?;
    txn.commit().await?;
    Ok(mapped)
}

async fn verify_parent_hierarchy(
    db: &impl ConnectionTrait,
    hierarchy_id: i64,
    parent_id: Option<i64>,
) -> AppResult<()> {
    if let Some(pid) = parent_id {
        let row = db
            .query_one(Statement::from_sql_and_values(
                DbBackend::Sqlite,
                "SELECT 1 AS present
                 FROM reference_values rv
                 INNER JOIN reference_sets rs ON rs.id = rv.set_id
                 INNER JOIN reference_domains rd ON rd.id = rs.domain_id
                 WHERE rv.id = ? AND UPPER(TRIM(rd.code)) = UPPER(TRIM(?))",
                [pid.into(), FAILURE_MODES_DOMAIN_CODE.into()],
            ))
            .await?
            .ok_or_else(|| AppError::ValidationFailed(vec!["GATE_REL_PARENT_UNKNOWN: parent_id not found.".into()]))?;
        let _present: i64 = row.try_get("", "present").map_err(|e| decode_err("present", e))?;
        if hierarchy_id != SYNTHETIC_FAILURE_HIERARCHY_ID {
            return Err(AppError::ValidationFailed(vec![
                "GATE_REL_PARENT_OTHER_HIERARCHY: parent_id must belong to the same hierarchy.".into(),
            ]));
        }
    }
    Ok(())
}

pub async fn upsert_failure_code(db: &DatabaseConnection, input: FailureCodeUpsertInput) -> AppResult<FailureCode> {
    if input.hierarchy_id != SYNTHETIC_FAILURE_HIERARCHY_ID {
        return Err(AppError::ValidationFailed(vec![
            "GATE_REL_HIERARCHY_UNSUPPORTED: Only unified WORK.FAILURE_MODES hierarchy is supported.".into(),
        ]));
    }

    let txn = db.begin().await?;
    let ct = input.code_type.trim().to_string();
    if ct != "mode" {
        return Err(AppError::ValidationFailed(vec![
            "GATE_REL_CODE_TYPE_UNSUPPORTED: Only code_type='mode' is supported in unified failure modes.".into(),
        ]));
    }
    verify_parent_hierarchy(&txn, input.hierarchy_id, input.parent_id).await?;

    let code = input.code.trim().to_string();
    let label = input.label.trim().to_string();
    if code.is_empty() || label.is_empty() {
        return Err(AppError::ValidationFailed(vec![
            "GATE_REL_CODE_LABEL_REQUIRED: code and label required.".into(),
        ]));
    }

    let row = if let Some(id) = input.id {
        let exp = input
            .expected_row_version
            .ok_or_else(|| AppError::ValidationFailed(vec!["GATE_INV_ROW_VERSION_REQUIRED: expected_row_version required.".into()]))?;
        let n = txn
            .execute(Statement::from_sql_and_values(
                DbBackend::Sqlite,
                "UPDATE reference_values
                 SET parent_id = ?, code = ?, label = ?, is_active = ?, sort_order = COALESCE(sort_order, 0)
                 WHERE id = ?
                   AND EXISTS (
                      SELECT 1 FROM reference_sets rs
                      INNER JOIN reference_domains rd ON rd.id = rs.domain_id
                      WHERE rs.id = reference_values.set_id
                        AND UPPER(TRIM(rd.code)) = UPPER(TRIM(?))
                        AND COALESCE(rs.version_no, 1) = ?
                   )",
                [
                    opt_i64(input.parent_id),
                    code.clone().into(),
                    label.into(),
                    bool_to_i64(input.is_active).into(),
                    id.into(),
                    FAILURE_MODES_DOMAIN_CODE.into(),
                    exp.into(),
                ],
            ))
            .await?
            .rows_affected();
        if n == 0 {
            return Err(AppError::ValidationFailed(vec![
                "GATE_RECORD_CHANGED_ELSEWHERE: failure_codes update conflict or not found.".into(),
            ]));
        }
        txn.query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT
                rv.id AS id,
                ('ref_failure_mode:' || rv.id) AS entity_sync_id,
                ? AS hierarchy_id,
                rv.parent_id AS parent_id,
                rv.code AS code,
                rv.label AS label,
                'mode' AS code_type,
                NULL AS iso_14224_annex_ref,
                rv.is_active AS is_active,
                COALESCE(rs.version_no, 1) AS row_version
             FROM reference_values rv
             INNER JOIN reference_sets rs ON rs.id = rv.set_id
             INNER JOIN reference_domains rd ON rd.id = rs.domain_id
             WHERE rv.id = ? AND UPPER(TRIM(rd.code)) = UPPER(TRIM(?))",
            [
                SYNTHETIC_FAILURE_HIERARCHY_ID.into(),
                id.into(),
                FAILURE_MODES_DOMAIN_CODE.into(),
            ],
        ))
        .await?
    } else {
        let target_set = txn
            .query_one(Statement::from_sql_and_values(
                DbBackend::Sqlite,
                "SELECT rs.id AS set_id
                 FROM reference_sets rs
                 INNER JOIN reference_domains rd ON rd.id = rs.domain_id
                 WHERE UPPER(TRIM(rd.code)) = UPPER(TRIM(?))
                 ORDER BY CASE rs.status
                    WHEN 'draft' THEN 0
                    WHEN 'validated' THEN 1
                    WHEN 'published' THEN 2
                    ELSE 3
                 END, rs.version_no DESC
                 LIMIT 1",
                [FAILURE_MODES_DOMAIN_CODE.into()],
            ))
            .await?
            .ok_or_else(|| {
                AppError::ValidationFailed(vec![
                    "GATE_REL_FAILURE_MODES_SET_MISSING: No reference set found for WORK.FAILURE_MODES. Create/publish one in Reference Data.".into(),
                ])
            })?;
        let set_id: i64 = target_set.try_get("", "set_id").map_err(|e| decode_err("set_id", e))?;
        txn.execute(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "INSERT INTO reference_values (
                entity_sync_id, set_id, parent_id, code, label, sort_order, is_active
            ) VALUES (?, ?, ?, ?, ?, COALESCE((SELECT MAX(sort_order) + 1 FROM reference_values WHERE set_id = ?), 1), ?)",
            [
                new_entity_sync_id().into(),
                set_id.into(),
                opt_i64(input.parent_id),
                code.into(),
                label.into(),
                set_id.into(),
                bool_to_i64(input.is_active).into(),
            ],
        ))
        .await
        .map_err(|e| {
            let msg = e.to_string();
            if msg.contains("UNIQUE") {
                AppError::ValidationFailed(vec!["GATE_REL_CODE_DUPLICATE: duplicate (hierarchy_id, code).".into()])
            } else {
                AppError::SyncError(msg)
            }
        })?;
        let new_id = last_insert_id(&txn).await?;
        txn.query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT
                rv.id AS id,
                ('ref_failure_mode:' || rv.id) AS entity_sync_id,
                ? AS hierarchy_id,
                rv.parent_id AS parent_id,
                rv.code AS code,
                rv.label AS label,
                'mode' AS code_type,
                NULL AS iso_14224_annex_ref,
                rv.is_active AS is_active,
                COALESCE(rs.version_no, 1) AS row_version
             FROM reference_values rv
             INNER JOIN reference_sets rs ON rs.id = rv.set_id
             INNER JOIN reference_domains rd ON rd.id = rs.domain_id
             WHERE rv.id = ? AND UPPER(TRIM(rd.code)) = UPPER(TRIM(?))",
            [
                SYNTHETIC_FAILURE_HIERARCHY_ID.into(),
                new_id.into(),
                FAILURE_MODES_DOMAIN_CODE.into(),
            ],
        ))
        .await?
    }
    .ok_or_else(|| AppError::SyncError("reference_values row missing after failure mode upsert.".into()))?;

    let mapped = map_code(&row)?;
    txn.commit().await?;
    Ok(mapped)
}

pub async fn deactivate_failure_code(
    db: &DatabaseConnection,
    input: DeactivateFailureCodeInput,
) -> AppResult<FailureCode> {
    let txn = db.begin().await?;
    let row = txn
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT
                rv.id AS id,
                ('ref_failure_mode:' || rv.id) AS entity_sync_id,
                ? AS hierarchy_id,
                rv.parent_id AS parent_id,
                rv.code AS code,
                rv.label AS label,
                'mode' AS code_type,
                NULL AS iso_14224_annex_ref,
                rv.is_active AS is_active,
                COALESCE(rs.version_no, 1) AS row_version
             FROM reference_values rv
             INNER JOIN reference_sets rs ON rs.id = rv.set_id
             INNER JOIN reference_domains rd ON rd.id = rs.domain_id
             WHERE rv.id = ? AND UPPER(TRIM(rd.code)) = UPPER(TRIM(?))",
            [
                SYNTHETIC_FAILURE_HIERARCHY_ID.into(),
                input.id.into(),
                FAILURE_MODES_DOMAIN_CODE.into(),
            ],
        ))
        .await?
        .ok_or_else(|| AppError::NotFound {
            entity: "FailureCode".into(),
            id: input.id.to_string(),
        })?;

    let current: FailureCode = map_code(&row)?;
    if current.row_version != input.expected_row_version {
        return Err(AppError::ValidationFailed(vec![
            "GATE_RECORD_CHANGED_ELSEWHERE: expected_row_version mismatch.".into(),
        ]));
    }

    if !current.is_active {
        txn.commit().await?;
        return Ok(current);
    }

    let n = txn
        .execute(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "UPDATE reference_values
             SET is_active = 0
             WHERE id = ?
               AND EXISTS (
                 SELECT 1 FROM reference_sets rs
                 INNER JOIN reference_domains rd ON rd.id = rs.domain_id
                 WHERE rs.id = reference_values.set_id
                   AND UPPER(TRIM(rd.code)) = UPPER(TRIM(?))
                   AND COALESCE(rs.version_no, 1) = ?
               )",
            [
                input.id.into(),
                FAILURE_MODES_DOMAIN_CODE.into(),
                input.expected_row_version.into(),
            ],
        ))
        .await?
        .rows_affected();
    if n == 0 {
        return Err(AppError::ValidationFailed(vec![
            "GATE_RECORD_CHANGED_ELSEWHERE: deactivate conflict.".into(),
        ]));
    }

    let updated = txn
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT
                rv.id AS id,
                ('ref_failure_mode:' || rv.id) AS entity_sync_id,
                ? AS hierarchy_id,
                rv.parent_id AS parent_id,
                rv.code AS code,
                rv.label AS label,
                'mode' AS code_type,
                NULL AS iso_14224_annex_ref,
                rv.is_active AS is_active,
                COALESCE(rs.version_no, 1) AS row_version
             FROM reference_values rv
             INNER JOIN reference_sets rs ON rs.id = rv.set_id
             INNER JOIN reference_domains rd ON rd.id = rs.domain_id
             WHERE rv.id = ? AND UPPER(TRIM(rd.code)) = UPPER(TRIM(?))",
            [
                SYNTHETIC_FAILURE_HIERARCHY_ID.into(),
                input.id.into(),
                FAILURE_MODES_DOMAIN_CODE.into(),
            ],
        ))
        .await?
        .ok_or_else(|| AppError::SyncError("reference failure mode missing after deactivate.".into()))?;
    let mapped = map_code(&updated)?;
    txn.commit().await?;
    Ok(mapped)
}

fn utc_now_rfc3339() -> String {
    crate::clock::now().to_rfc3339_opts(SecondsFormat::Secs, true)
}

fn map_failure_event(row: &sea_orm::QueryResult) -> AppResult<FailureEvent> {
    Ok(FailureEvent {
        id: row.try_get("", "id").map_err(|e| decode_err("id", e))?,
        entity_sync_id: row
            .try_get("", "entity_sync_id")
            .map_err(|e| decode_err("entity_sync_id", e))?,
        source_type: row
            .try_get("", "source_type")
            .map_err(|e| decode_err("source_type", e))?,
        source_id: row.try_get("", "source_id").map_err(|e| decode_err("source_id", e))?,
        equipment_id: row
            .try_get("", "equipment_id")
            .map_err(|e| decode_err("equipment_id", e))?,
        component_id: row
            .try_get::<Option<i64>>("", "component_id")
            .map_err(|e| decode_err("component_id", e))?,
        detected_at: row
            .try_get::<Option<String>>("", "detected_at")
            .map_err(|e| decode_err("detected_at", e))?,
        failed_at: row
            .try_get::<Option<String>>("", "failed_at")
            .map_err(|e| decode_err("failed_at", e))?,
        restored_at: row
            .try_get::<Option<String>>("", "restored_at")
            .map_err(|e| decode_err("restored_at", e))?,
        downtime_duration_hours: row
            .try_get("", "downtime_duration_hours")
            .map_err(|e| decode_err("downtime_duration_hours", e))?,
        active_repair_hours: row
            .try_get("", "active_repair_hours")
            .map_err(|e| decode_err("active_repair_hours", e))?,
        waiting_hours: row
            .try_get("", "waiting_hours")
            .map_err(|e| decode_err("waiting_hours", e))?,
        is_planned: i64_to_bool(
            row.try_get::<i64>("", "is_planned")
                .map_err(|e| decode_err("is_planned", e))?,
        ),
        failure_class_id: row
            .try_get::<Option<i64>>("", "failure_class_id")
            .map_err(|e| decode_err("failure_class_id", e))?,
        failure_mode_id: row
            .try_get::<Option<i64>>("", "failure_mode_id")
            .map_err(|e| decode_err("failure_mode_id", e))?,
        symptom_id: row
            .try_get::<Option<i64>>("", "symptom_id")
            .map_err(|e| decode_err("symptom_id", e))?,
        failure_cause_id: row
            .try_get::<Option<i64>>("", "failure_cause_id")
            .map_err(|e| decode_err("failure_cause_id", e))?,
        failure_effect_id: row
            .try_get::<Option<i64>>("", "failure_effect_id")
            .map_err(|e| decode_err("failure_effect_id", e))?,
        failure_mechanism_id: row
            .try_get::<Option<i64>>("", "failure_mechanism_id")
            .map_err(|e| decode_err("failure_mechanism_id", e))?,
        cause_not_determined: i64_to_bool(
            row.try_get::<i64>("", "cause_not_determined")
                .map_err(|e| decode_err("cause_not_determined", e))?,
        ),
        production_impact_level: row
            .try_get::<Option<i64>>("", "production_impact_level")
            .map_err(|e| decode_err("production_impact_level", e))?,
        safety_impact_level: row
            .try_get::<Option<i64>>("", "safety_impact_level")
            .map_err(|e| decode_err("safety_impact_level", e))?,
        recorded_by_id: row
            .try_get::<Option<i64>>("", "recorded_by_id")
            .map_err(|e| decode_err("recorded_by_id", e))?,
        verification_status: row
            .try_get("", "verification_status")
            .map_err(|e| decode_err("verification_status", e))?,
        eligible_flags_json: row
            .try_get("", "eligible_flags_json")
            .map_err(|e| decode_err("eligible_flags_json", e))?,
        row_version: row
            .try_get("", "row_version")
            .map_err(|e| decode_err("row_version", e))?,
        created_at: row.try_get("", "created_at").map_err(|e| decode_err("created_at", e))?,
        updated_at: row.try_get("", "updated_at").map_err(|e| decode_err("updated_at", e))?,
    })
}

fn map_cost_of_failure(row: &sea_orm::QueryResult) -> AppResult<CostOfFailureRow> {
    Ok(CostOfFailureRow {
        equipment_id: row
            .try_get("", "equipment_id")
            .map_err(|e| decode_err("equipment_id", e))?,
        period: row.try_get("", "period").map_err(|e| decode_err("period", e))?,
        total_downtime_cost: row
            .try_get("", "total_downtime_cost")
            .map_err(|e| decode_err("total_downtime_cost", e))?,
        total_corrective_cost: row
            .try_get("", "total_corrective_cost")
            .map_err(|e| decode_err("total_corrective_cost", e))?,
        currency_code: row
            .try_get("", "currency_code")
            .map_err(|e| decode_err("currency_code", e))?,
    })
}

async fn assert_equipment_exists(db: &impl ConnectionTrait, equipment_id: i64) -> AppResult<()> {
    let n: i64 = db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT COUNT(*) AS c FROM equipment WHERE id = ?",
            [equipment_id.into()],
        ))
        .await?
        .ok_or_else(|| AppError::SyncError("equipment count missing.".into()))?
        .try_get("", "c")
        .map_err(|e| decode_err("c", e))?;
    if n == 0 {
        return Err(AppError::ValidationFailed(vec![format!(
            "GATE_REL_EQUIPMENT_UNKNOWN:equipment_id={equipment_id}: equipment_id not found."
        )]));
    }
    Ok(())
}

pub async fn list_cost_of_failure(
    db: &DatabaseConnection,
    filter: CostOfFailureFilter,
) -> AppResult<Vec<CostOfFailureRow>> {
    let limit = filter.limit.unwrap_or(200).clamp(1, 500);
    let mut sql =
        String::from("SELECT equipment_id, period, total_downtime_cost, total_corrective_cost, currency_code FROM v_cost_of_failure WHERE 1 = 1");
    let mut values: Vec<sea_orm::Value> = Vec::new();
    if let Some(eid) = filter.equipment_id {
        sql.push_str(" AND equipment_id = ?");
        values.push(eid.into());
    }
    if let Some(ref p) = filter.period {
        let trimmed = p.trim();
        if !trimmed.is_empty() {
            sql.push_str(" AND period = ?");
            values.push(trimmed.to_string().into());
        }
    }
    sql.push_str(" ORDER BY period DESC, equipment_id ASC LIMIT ?");
    values.push(limit.into());
    let rows = db
        .query_all(Statement::from_sql_and_values(DbBackend::Sqlite, sql, values))
        .await?;
    rows.iter().map(map_cost_of_failure).collect()
}

pub async fn upsert_failure_event(db: &DatabaseConnection, input: UpsertFailureEventInput) -> AppResult<FailureEvent> {
    serde_json::from_str::<serde_json::Value>(&input.eligible_flags_json).map_err(|e| {
        AppError::ValidationFailed(vec![format!(
            "GATE_REL_ELIGIBLE_FLAGS_INVALID: eligible_flags_json: {e}"
        )])
    })?;
    let st = input.source_type.trim().to_string();
    if st.is_empty() {
        return Err(AppError::ValidationFailed(vec![
            "GATE_REL_SOURCE_TYPE_REQUIRED: source_type required.".into(),
        ]));
    }

    let txn = db.begin().await?;
    let mut vs = input.verification_status.trim().to_string();
    if vs.is_empty() {
        vs = "recorded".to_string();
    }
    assert_equipment_exists(&txn, input.equipment_id).await?;

    let row = if let Some(id) = input.id {
        let exp = input
            .expected_row_version
            .ok_or_else(|| AppError::ValidationFailed(vec!["GATE_INV_ROW_VERSION_REQUIRED: expected_row_version required.".into()]))?;
        let now = utc_now_rfc3339();
        // Internal constants, written into the SQL as literals.
        let derived_sources = DERIVED_RESTORE_SOURCES
            .iter()
            .map(|s| format!("'{s}'"))
            .collect::<Vec<_>>()
            .join(", ");
        let n = txn
            .execute(Statement::from_sql_and_values(
                DbBackend::Sqlite,
                format!(
                "UPDATE failure_events SET source_type = ?, source_id = ?, equipment_id = ?, component_id = ?,
                 detected_at = ?, failed_at = ?,
                 restored_at_source = CASE
                     WHEN ? IS NULL THEN NULL
                     WHEN restored_at IS NOT ? THEN 'recorded'
                     WHEN ? <> 'work_order'
                          AND restored_at_source IN ({derived_sources})
                          THEN 'recorded'
                     ELSE restored_at_source END,
                 restored_at = ?,
                 downtime_duration_hours = ?, active_repair_hours = ?, waiting_hours = ?,
                 is_planned = ?,
                 failure_class_id = ?, failure_mode_id = ?, failure_cause_id = ?, failure_effect_id = ?, failure_mechanism_id = ?,
                 cause_not_determined = ?, production_impact_level = ?, safety_impact_level = ?,
                 recorded_by_id = ?, verification_status = ?, eligible_flags_json = ?,
                 row_version = row_version + 1, updated_at = ?
                 WHERE id = ? AND row_version = ?"
                ),
                [
                    st.clone().into(),
                    input.source_id.into(),
                    input.equipment_id.into(),
                    opt_i64(input.component_id),
                    opt_string(input.detected_at.clone()),
                    opt_string(input.failed_at.clone()),
                    opt_string(input.restored_at.clone()),
                    opt_string(input.restored_at.clone()),
                    st.clone().into(),
                    opt_string(input.restored_at.clone()),
                    input.downtime_duration_hours.into(),
                    input.active_repair_hours.into(),
                    input.waiting_hours.into(),
                    bool_to_i64(input.is_planned).into(),
                    opt_i64(input.failure_class_id),
                    opt_i64(input.failure_mode_id),
                    opt_i64(input.failure_cause_id),
                    opt_i64(input.failure_effect_id),
                    opt_i64(input.failure_mechanism_id),
                    bool_to_i64(input.cause_not_determined).into(),
                    opt_i64(input.production_impact_level),
                    opt_i64(input.safety_impact_level),
                    opt_i64(input.recorded_by_id),
                    vs.clone().into(),
                    input.eligible_flags_json.clone().into(),
                    now.into(),
                    id.into(),
                    exp.into(),
                ],
            ))
            .await?
            .rows_affected();
        if n == 0 {
            return Err(AppError::ValidationFailed(vec![
                "GATE_RECORD_CHANGED_ELSEWHERE: failure_events update conflict or not found.".into(),
            ]));
        }
        // The failure time bounds the return to service (G5): a derived restore time is worked out
        // again here, as the receiving PCs do. A time typed in this save is `recorded` and kept; a
        // time cleared leaves no source, so it is derived again; a record moved off its work order
        // keeps the derived time as typed (`recorded`), there is no work order left to derive from.
        rederive_restore_of_event(&txn, id).await?;
        txn.query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT id, entity_sync_id, source_type, source_id, equipment_id, component_id,
                    detected_at, failed_at, restored_at,
                    downtime_duration_hours, active_repair_hours, waiting_hours,
                    is_planned, failure_class_id, failure_mode_id, failure_cause_id, failure_effect_id, failure_mechanism_id, symptom_id,
                    cause_not_determined, production_impact_level, safety_impact_level,
                    recorded_by_id, verification_status, eligible_flags_json,
                    row_version, created_at, updated_at
             FROM failure_events WHERE id = ?",
            [id.into()],
        ))
        .await?
    } else {
        let eid = format!("failure_event:{}", Uuid::new_v4());
        let ts = utc_now_rfc3339();
        txn.execute(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "INSERT INTO failure_events (
                entity_sync_id, source_type, source_id, equipment_id, component_id,
                detected_at, failed_at, restored_at, restored_at_source,
                downtime_duration_hours, active_repair_hours, waiting_hours,
                is_planned,
                failure_class_id, failure_mode_id, failure_cause_id, failure_effect_id, failure_mechanism_id,
                cause_not_determined, production_impact_level, safety_impact_level,
                recorded_by_id, verification_status, eligible_flags_json,
                row_version, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)",
            [
                eid.into(),
                st.into(),
                input.source_id.into(),
                input.equipment_id.into(),
                opt_i64(input.component_id),
                opt_string(input.detected_at),
                opt_string(input.failed_at),
                opt_string(input.restored_at.clone()),
                opt_string(input.restored_at.as_ref().map(|_| RESTORED_FROM_RECORDED.to_string())),
                input.downtime_duration_hours.into(),
                input.active_repair_hours.into(),
                input.waiting_hours.into(),
                bool_to_i64(input.is_planned).into(),
                opt_i64(input.failure_class_id),
                opt_i64(input.failure_mode_id),
                opt_i64(input.failure_cause_id),
                opt_i64(input.failure_effect_id),
                opt_i64(input.failure_mechanism_id),
                bool_to_i64(input.cause_not_determined).into(),
                opt_i64(input.production_impact_level),
                opt_i64(input.safety_impact_level),
                opt_i64(input.recorded_by_id),
                vs.into(),
                input.eligible_flags_json.into(),
                ts.clone().into(),
                ts.into(),
            ],
        ))
        .await?;
        let new_id = last_insert_id(&txn).await?;
        // A record raised against a work order without a typed restore time gets the derived one
        // now, not at the work order's next event.
        rederive_restore_of_event(&txn, new_id).await?;
        txn.query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT id, entity_sync_id, source_type, source_id, equipment_id, component_id,
                    detected_at, failed_at, restored_at,
                    downtime_duration_hours, active_repair_hours, waiting_hours,
                    is_planned, failure_class_id, failure_mode_id, failure_cause_id, failure_effect_id, failure_mechanism_id, symptom_id,
                    cause_not_determined, production_impact_level, safety_impact_level,
                    recorded_by_id, verification_status, eligible_flags_json,
                    row_version, created_at, updated_at
             FROM failure_events WHERE id = ?",
            [new_id.into()],
        ))
        .await?
    }
    .ok_or_else(|| AppError::SyncError("failure_events row missing after upsert.".into()))?;

    let mapped = map_failure_event(&row)?;
    txn.commit().await?;
    Ok(mapped)
}

async fn is_failure_mode_active_mode<C: ConnectionTrait>(db: &C, mode_id: Option<i64>) -> AppResult<bool> {
    let Some(mid) = mode_id else {
        return Ok(false);
    };
    let row = db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT 1 AS x
             FROM reference_values rv
             INNER JOIN reference_sets rs ON rs.id = rv.set_id
             INNER JOIN reference_domains rd ON rd.id = rs.domain_id
             WHERE rv.id = ?
               AND rv.is_active = 1
               AND UPPER(TRIM(rd.code)) = UPPER(TRIM(?))",
            [mid.into(), FAILURE_MODES_DOMAIN_CODE.into()],
        ))
        .await?;
    Ok(row.is_some())
}

/// The failure coding of the failure record raised from work order `wo_id`, when its coding was
/// completed after the close (`wo::post_close_coding`): mode, cause, effect and mechanism follow the
/// work order's coding row, and the MTBF eligibility is worked out again as at the close (an active
/// failure mode, unplanned, cause determined). Times, downtime and labour are not touched. Returns
/// whether a record was there. The caller owns the transaction (the capture triggers stage it).
pub(crate) async fn recode_wo_failure_event<C: ConnectionTrait>(
    db: &C,
    wo_id: i64,
    coding: [Option<i64>; 4],
) -> AppResult<bool> {
    let [mode, cause, effect, mechanism] = coding;
    let mode_ok = is_failure_mode_active_mode(db, mode).await?;
    let updated = db
        .execute(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "UPDATE failure_events SET failure_mode_id = ?, failure_cause_id = ?, failure_effect_id = ?, \
                    failure_mechanism_id = ?, \
                    eligible_flags_json = json_set(COALESCE(eligible_flags_json, '{}'), \
                        '$.eligible_unplanned_mtbf', json(CASE WHEN ? = 1 AND is_planned = 0 AND cause_not_determined = 0 THEN 'true' ELSE 'false' END), \
                        '$.eligible_for_strict_mtbf', json(CASE WHEN ? = 1 AND is_planned = 0 AND cause_not_determined = 0 THEN 'true' ELSE 'false' END)), \
                    row_version = row_version + 1, updated_at = ? \
              WHERE source_type = ? AND source_id = ?",
            [
                opt_i64(mode),
                opt_i64(cause),
                opt_i64(effect),
                opt_i64(mechanism),
                bool_to_i64(mode_ok).into(),
                bool_to_i64(mode_ok).into(),
                utc_now_rfc3339().into(),
                WO_FAILURE_SOURCE.into(),
                wo_id.into(),
            ],
        ))
        .await?;
    Ok(updated.rows_affected() > 0)
}

/// `failure_events.restored_at_source` values (RAMS G5).
pub const RESTORED_FROM_VERIFICATION: &str = "verification";
pub const RESTORED_FROM_DOWNTIME_SEGMENT: &str = "downtime_segment";
pub const RESTORED_FROM_WORK_END: &str = "work_end";
pub const RESTORED_FROM_CLOSE: &str = "close";
pub const RESTORED_FROM_RECORDED: &str = "recorded";
/// Written by a development build of migration 301 for the dépannage verification; worked out
/// again like the others.
const RESTORED_FROM_DEPANNAGE_LEGACY: &str = "depannage";

/// Sources this program works out from the work order (re-derived on every PC from the synchronised
/// work order, so they agree once the work order is the same everywhere); `recorded` is typed by a
/// person and kept.
pub const DERIVED_RESTORE_SOURCES: &[&str] = &[
    RESTORED_FROM_VERIFICATION,
    RESTORED_FROM_DOWNTIME_SEGMENT,
    RESTORED_FROM_WORK_END,
    RESTORED_FROM_CLOSE,
    RESTORED_FROM_DEPANNAGE_LEGACY,
];

/// What a work order tells of the return to service of its failure.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct RestoreInputs {
    /// Verifications passed with the return to service confirmed.
    pub confirmed_returns: Vec<String>,
    /// Closed downtime segments: end, and whether the stop was full (`downtime_type = 'full'`).
    pub downtime_ends: Vec<(String, bool)>,
    pub actual_end: Option<String>,
    pub closed_at: Option<String>,
}

/// Return to service of a failure raised from a work order (EN 13306: time to restoration ends
/// when the item is back in service, not at the administrative close), first that applies:
/// 1. the first verification that passed with the return to service confirmed;
/// 2. the end of the last closed downtime segment, a full stop before a partial one (a critical
///    failure is restored when the item can do its required function again);
/// 3. the work end;
/// 4. the close (last resort, counted apart by the fleet figures).
///
/// Steps 1–3 apply only between the failure and the close; an unreadable time is skipped, and an
/// unreadable failure or close leaves that bound open. Times are compared as instants, not text;
/// equal instants written differently are told apart by their text, so every PC picks the same.
#[must_use]
pub fn restore_time(inputs: &RestoreInputs, failed_at: Option<&str>) -> (Option<String>, Option<&'static str>) {
    let parse = crate::settings::site::instant;
    let failed = failed_at.and_then(parse);
    let close = inputs.closed_at.as_deref().and_then(parse);
    let within = |t: &str| parse(t).filter(|t| failed.is_none_or(|f| *t >= f) && close.is_none_or(|c| *t <= c));
    let first_return = inputs
        .confirmed_returns
        .iter()
        .filter_map(|t| within(t).map(|i| (i, t)))
        .min_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(b.1)));
    if let Some((_, t)) = first_return {
        return (Some(t.clone()), Some(RESTORED_FROM_VERIFICATION));
    }
    let last_end = |full_only: bool| {
        inputs
            .downtime_ends
            .iter()
            .filter(|(_, full)| *full || !full_only)
            .filter_map(|(t, _)| within(t).map(|i| (i, t)))
            .max_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(b.1)))
            .map(|(_, t)| t.clone())
    };
    if let Some(t) = last_end(true).or_else(|| last_end(false)) {
        return (Some(t), Some(RESTORED_FROM_DOWNTIME_SEGMENT));
    }
    if let Some(t) = inputs.actual_end.as_ref().filter(|t| within(t).is_some()) {
        return (Some(t.clone()), Some(RESTORED_FROM_WORK_END));
    }
    match &inputs.closed_at {
        Some(c) => (Some(c.clone()), Some(RESTORED_FROM_CLOSE)),
        None => (None, None),
    }
}

#[cfg(test)]
mod restore_time_tests {
    use super::*;

    const FAILED: &str = "2026-03-01T10:00:00Z";
    const CLOSE: &str = "2026-03-02T08:00:00Z";

    fn s(v: &str) -> Option<String> {
        Some(v.to_string())
    }

    fn inputs(confirmed: Option<&str>, ends: &[(&str, bool)], end: Option<&str>) -> RestoreInputs {
        RestoreInputs {
            confirmed_returns: confirmed.map(str::to_string).into_iter().collect(),
            downtime_ends: ends.iter().map(|(t, f)| ((*t).to_string(), *f)).collect(),
            actual_end: end.map(str::to_string),
            closed_at: s(CLOSE),
        }
    }

    #[test]
    fn back_in_service_before_the_close() {
        // The verification confirming the return to service first.
        let i = inputs(Some("2026-03-01T18:00:00Z"), &[("2026-03-01T20:00:00Z", true)], None);
        assert_eq!(
            restore_time(&i, Some(FAILED)),
            (s("2026-03-01T18:00:00Z"), Some(RESTORED_FROM_VERIFICATION))
        );
        // Then the last downtime segment end.
        let i = inputs(None, &[("2026-03-01T20:00:00Z", true)], Some("2026-03-01T22:00:00Z"));
        assert_eq!(
            restore_time(&i, Some(FAILED)),
            (s("2026-03-01T20:00:00Z"), Some(RESTORED_FROM_DOWNTIME_SEGMENT))
        );
        // Then the work end.
        let i = inputs(None, &[], Some("2026-03-01T22:00:00Z"));
        assert_eq!(
            restore_time(&i, Some(FAILED)),
            (s("2026-03-01T22:00:00Z"), Some(RESTORED_FROM_WORK_END))
        );
        // A verification after the close, or a segment end before the failure, is not a return to
        // service.
        let i = inputs(
            Some("2026-03-03T09:00:00Z"),
            &[("2026-03-01T09:00:00Z", true)],
            Some("2026-03-01T22:00:00Z"),
        );
        assert_eq!(restore_time(&i, Some(FAILED)).1, Some(RESTORED_FROM_WORK_END));
        let i = inputs(None, &[("2026-03-03T09:00:00Z", true)], None);
        assert_eq!(restore_time(&i, Some(FAILED)), (s(CLOSE), Some(RESTORED_FROM_CLOSE)));
        // Unreadable time: skipped (`YYYY-MM-DDTHH:MM` is not an instant).
        let i = inputs(Some("2026-03-01T18:00"), &[("not a time", true)], None);
        assert_eq!(restore_time(&i, Some(FAILED)).1, Some(RESTORED_FROM_CLOSE));
        // Nothing at all.
        assert_eq!(restore_time(&RestoreInputs::default(), Some(FAILED)), (None, None));
        // Failure time unknown or unreadable: only the close bounds the candidate.
        let i = inputs(None, &[("2026-03-01T20:00:00Z", true)], None);
        assert_eq!(restore_time(&i, None).1, Some(RESTORED_FROM_DOWNTIME_SEGMENT));
        assert_eq!(
            restore_time(&i, Some("garbage")).1,
            Some(RESTORED_FROM_DOWNTIME_SEGMENT)
        );
    }

    #[test]
    fn first_confirmed_return_inside_the_window() {
        let mut i = inputs(None, &[], None);
        // The latest is after the close; an earlier one is the return to service.
        i.confirmed_returns = vec![
            "2026-03-03T09:00:00Z".into(),
            "2026-03-01T19:00:00Z".into(),
            "2026-03-01T18:00:00+00:00".into(),
        ];
        assert_eq!(
            restore_time(&i, Some(FAILED)),
            (s("2026-03-01T18:00:00+00:00"), Some(RESTORED_FROM_VERIFICATION))
        );
        // The same instant written two ways: the same pick whatever the order read.
        i.confirmed_returns = vec!["2026-03-01T18:00:00Z".into(), "2026-03-01T18:00:00+00:00".into()];
        let a = restore_time(&i, Some(FAILED));
        i.confirmed_returns.reverse();
        assert_eq!(restore_time(&i, Some(FAILED)), a);
    }

    #[test]
    fn last_full_stop_before_a_partial_one_compared_as_instants() {
        // The partial stop ends later, but the item did its function again at the full stop's end.
        let i = inputs(
            None,
            &[("2026-03-01T15:00:00Z", true), ("2026-03-01T21:00:00Z", false)],
            None,
        );
        assert_eq!(restore_time(&i, Some(FAILED)).0, s("2026-03-01T15:00:00Z"));
        // Only partial stops: the last of them.
        let i = inputs(None, &[("2026-03-01T21:00:00Z", false)], None);
        assert_eq!(restore_time(&i, Some(FAILED)).0, s("2026-03-01T21:00:00Z"));
        // Mixed offsets: 12:00+01:00 (11:00Z) is earlier than 11:30Z although it sorts later as text.
        let i = inputs(
            None,
            &[("2026-03-01T12:00:00+01:00", true), ("2026-03-01T11:30:00Z", true)],
            None,
        );
        assert_eq!(restore_time(&i, Some(FAILED)).0, s("2026-03-01T11:30:00Z"));
    }
}

/// [`RestoreInputs`] of a work order (`None`: no such work order here yet).
pub(crate) async fn wo_restore_inputs(conn: &impl ConnectionTrait, wo_id: i64) -> AppResult<Option<RestoreInputs>> {
    let Some(row) = conn
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT wo.actual_end, wo.closed_at FROM work_orders wo WHERE wo.id = ?",
            [wo_id.into()],
        ))
        .await?
    else {
        return Ok(None);
    };
    let text = |col: &str| -> AppResult<Option<String>> {
        row.try_get::<Option<String>>("", col).map_err(|e| decode_err(col, e))
    };
    let segments = conn
        .query_all(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT ended_at, downtime_type FROM work_order_downtime_segments
              WHERE work_order_id = ? AND ended_at IS NOT NULL",
            [wo_id.into()],
        ))
        .await?;
    let verifications = conn
        .query_all(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT verified_at FROM work_order_verifications
              WHERE work_order_id = ? AND result = 'pass' AND return_to_service_confirmed = 1",
            [wo_id.into()],
        ))
        .await?;
    let mut confirmed_returns = Vec::with_capacity(verifications.len());
    for v in &verifications {
        confirmed_returns.push(
            v.try_get::<String>("", "verified_at")
                .map_err(|e| decode_err("verified_at", e))?,
        );
    }
    let mut downtime_ends = Vec::with_capacity(segments.len());
    for s in &segments {
        let end: String = s.try_get("", "ended_at").map_err(|e| decode_err("ended_at", e))?;
        let kind: String = s
            .try_get("", "downtime_type")
            .map_err(|e| decode_err("downtime_type", e))?;
        downtime_ends.push((end, kind == "full"));
    }
    Ok(Some(RestoreInputs {
        confirmed_returns,
        downtime_ends,
        actual_end: text("actual_end")?,
        closed_at: text("closed_at")?,
    }))
}

/// Re-derives the restore time of one failure record raised from a work order; returns whether it
/// changed. A derived source ([`DERIVED_RESTORE_SOURCES`]) is worked out again from the work order
/// here; a record with no source (written before migration 301, or received from a PC that has not
/// upgraded) only when its restore time is none, the close (the value the ingestion wrote) or the
/// one worked out now (a derived time sent back by that PC); another time was typed by a person
/// and is kept, as is `recorded`.
///
/// Run on every PC wherever a work order's restore inputs change: migration 301, close, reopen,
/// completion (`actual_end`), verification, a downtime segment closed (by hand, or when the last
/// padlock is verified removed), downtime-segment repair, and the arrival by sync of the record,
/// its work order, a downtime segment or a verification. Opening a segment changes nothing (open
/// segments are not read). The change is never sent: each PC works it out from the synchronised
/// work order, so PCs agree once they hold the same work order. `row_version` (the local edit
/// counter, not the sync version) is bumped, so a form opened before the change cannot save the
/// old time over it.
///
/// Known edges of the no-source rule, both needing a PC that has not upgraded:
/// - a typed time that happens to equal the derived one is taken as derived and moves with later
///   work-order changes;
/// - such a PC never receives a re-derived time (it is not sent) and keeps the time of the first
///   close. When it edits the record after the work order was reopened and closed again, it sends
///   that stale time without a source; it matches neither the close nor the derived time, so every
///   PC keeps it as typed, and it stays so after that PC upgrades (a person corrects it). Upgrade
///   every PC before work orders with failure records are reopened.
///
/// Must run inside a transaction: capture is suppressed for the update, and outside a transaction
/// the suppression would be visible to writes from other connections meanwhile.
pub(crate) async fn rederive_restore_of_event(conn: &impl ConnectionTrait, event_id: i64) -> AppResult<bool> {
    let Some(row) = conn
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT source_type, source_id, failed_at, restored_at, restored_at_source
               FROM failure_events WHERE id = ?",
            [event_id.into()],
        ))
        .await?
    else {
        return Ok(false);
    };
    let text = |col: &str| -> AppResult<Option<String>> {
        row.try_get::<Option<String>>("", col).map_err(|e| decode_err(col, e))
    };
    if text("source_type")?.as_deref() != Some(WO_FAILURE_SOURCE) {
        return Ok(false);
    }
    let Some(wo_id) = row
        .try_get::<Option<i64>>("", "source_id")
        .map_err(|e| decode_err("source_id", e))?
    else {
        return Ok(false);
    };
    let source = text("restored_at_source")?;
    let restored = text("restored_at")?;
    if source.as_deref().is_some_and(|s| !DERIVED_RESTORE_SOURCES.contains(&s)) {
        return Ok(false);
    }
    let Some(inputs) = wo_restore_inputs(conn, wo_id).await? else {
        return Ok(false);
    };
    let failed = text("failed_at")?;
    let (new_restored, new_source) = restore_time(&inputs, failed.as_deref());
    if source.is_none() && restored.is_some() && restored != inputs.closed_at && restored != new_restored {
        return Ok(false);
    }
    if new_restored == restored && new_source == source.as_deref() {
        return Ok(false);
    }
    // Every PC derives this value from the same synchronised work order, so the re-derivation is
    // not captured (capture suppressed, as for other derived rows): sending it would raise an edit
    // conflict against an unsent edit of the record on another PC for a value both PCs compute
    // anyway. When the same transaction holds a person's edit of the record (a failure time
    // corrected, a record created), that edit is sent with the row as it stands, re-derived time
    // included; the receiving PCs work out the same value. Inside a received row's apply or the
    // migration capture is already off: left as it is.
    let suppressed = conn
        .query_one(Statement::from_string(
            DbBackend::Sqlite,
            "SELECT 1 AS s FROM sync_capture_suppression LIMIT 1".to_string(),
        ))
        .await?
        .is_some();
    if !suppressed {
        crate::sync::capture::begin_suppression(conn).await?;
    }
    let updated = conn
        .execute(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "UPDATE failure_events SET restored_at = ?, restored_at_source = ?, row_version = row_version + 1
              WHERE id = ?",
            [
                opt_string(new_restored),
                opt_string(new_source.map(str::to_string)),
                event_id.into(),
            ],
        ))
        .await;
    // Capture back on even when the update failed (the transaction may still be committed by a
    // caller that handles the error); the update's error is the one reported.
    if !suppressed {
        let ended = crate::sync::capture::end_suppression(conn).await;
        if let (Err(update_err), Err(end_err)) = (&updated, &ended) {
            tracing::warn!("restore re-derivation failed ({update_err}); capture not turned back on: {end_err}");
        }
        updated?;
        ended?;
    } else {
        updated?;
    }
    Ok(true)
}

/// A failure record received by synchronisation. Sent by a PC that has not upgraded (no
/// `restored_at_source` in the payload), its restore time is that PC's own: a derived source held
/// here no longer describes it and is cleared first (the time is then worked out again when it is
/// still the close, kept as typed otherwise); `recorded` stays. Then re-derived as everywhere else.
pub(crate) async fn after_failure_event_received(
    conn: &impl ConnectionTrait,
    event_id: i64,
    sent_with_source: bool,
) -> AppResult<()> {
    if !sent_with_source {
        let placeholders = vec!["?"; DERIVED_RESTORE_SOURCES.len()].join(", ");
        let mut values: Vec<sea_orm::Value> = vec![event_id.into()];
        values.extend(DERIVED_RESTORE_SOURCES.iter().map(|s| (*s).into()));
        conn.execute(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            format!(
                "UPDATE failure_events SET restored_at_source = NULL
                  WHERE id = ? AND restored_at_source IN ({placeholders})"
            ),
            values,
        ))
        .await?;
    }
    rederive_restore_of_event(conn, event_id).await?;
    Ok(())
}

/// Whether a failure record was raised from the work order `wo_id` (at an earlier close).
pub(crate) async fn wo_has_failure_record(conn: &impl ConnectionTrait, wo_id: i64) -> AppResult<bool> {
    Ok(conn
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT 1 AS ok FROM failure_events WHERE source_type = ? AND source_id = ? LIMIT 1",
            [WO_FAILURE_SOURCE.into(), wo_id.into()],
        ))
        .await?
        .is_some())
}

/// Re-derives the failure records of one work order (its times changed or arrived here).
pub(crate) async fn rederive_restore_of_wo(conn: &impl ConnectionTrait, wo_id: i64) -> AppResult<()> {
    let rows = conn
        .query_all(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT id FROM failure_events WHERE source_type = ? AND source_id = ?",
            [WO_FAILURE_SOURCE.into(), wo_id.into()],
        ))
        .await?;
    for r in &rows {
        let id: i64 = r.try_get("", "id").map_err(|e| decode_err("id", e))?;
        rederive_restore_of_event(conn, id).await?;
    }
    Ok(())
}

/// Re-derives the failure records of the work order of a downtime segment.
pub(crate) async fn rederive_restore_of_segment(conn: &impl ConnectionTrait, segment_id: i64) -> AppResult<()> {
    let wo_id = conn
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT work_order_id FROM work_order_downtime_segments WHERE id = ?",
            [segment_id.into()],
        ))
        .await?
        .map(|r| r.try_get::<i64>("", "work_order_id"))
        .transpose()
        .map_err(|e| decode_err("work_order_id", e))?;
    match wo_id {
        Some(wo_id) => rederive_restore_of_wo(conn, wo_id).await,
        None => Ok(()),
    }
}

/// Re-derives every failure record raised from a work order (migration 301, RAMS G5).
pub(crate) async fn rederive_wo_restore_times(conn: &impl ConnectionTrait) -> AppResult<()> {
    let rows = conn
        .query_all(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT id FROM failure_events WHERE source_type = ?",
            [WO_FAILURE_SOURCE.into()],
        ))
        .await?;
    for r in &rows {
        let id: i64 = r.try_get("", "id").map_err(|e| decode_err("id", e))?;
        rederive_restore_of_event(conn, id).await?;
    }
    Ok(())
}

/// Ingest the governed failure event for a closed WO that is a real failure ("vraie panne",
/// `wo::types::effective_is_failure`: corrective nature, not declared otherwise).
///
/// Generic over the connection so `wo::closeout` runs it inside the close transaction (audit P1-6):
/// if ingest fails the close is rolled back instead of silently losing the reliability record.
/// Returns the inserted event, or `None` when the WO is not ingestible or the event already exists.
/// The capture triggers stage it for sync inside the caller's transaction.
pub async fn ingest_failure_event_from_closed_wo<C: ConnectionTrait>(
    db: &C,
    wo_id: i64,
    actor_id: i64,
) -> AppResult<Option<FailureEvent>> {
    let wo_row = db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            format!(
                "SELECT wo.equipment_id, wo.closed_at, wo.actual_start, wo.created_at, \
                        wot.semantic_tag AS nature_code, {} AS is_failure \
                 FROM work_orders wo \
                 LEFT JOIN reference_values wot ON wot.id = wo.type_id \
                 WHERE wo.id = ?",
                crate::wo::types::stored_failure_sql("wo")
            ),
            [wo_id.into()],
        ))
        .await?
        .ok_or_else(|| AppError::NotFound {
            entity: "WorkOrder".into(),
            id: wo_id.to_string(),
        })?;

    // Only a real failure is a failure event: corrective work (EN 13306 nature of the OT type) not
    // declared "pas une vraie panne" (migration 304). MTBF, MTTR, availability and the Weibull
    // studies read these events, so they count real failures only.
    let nature_code: Option<String> = wo_row
        .try_get("", "nature_code")
        .map_err(|e| decode_err("nature_code", e))?;
    let stored: Option<i64> = wo_row
        .try_get("", "is_failure")
        .map_err(|e| decode_err("is_failure", e))?;
    if !crate::wo::types::effective_is_failure(
        nature_code
            .as_deref()
            .and_then(crate::wo::types::MaintenanceNature::parse),
        stored.map(|v| v != 0),
    ) {
        return Ok(None);
    }

    let equipment_id: Option<i64> = wo_row
        .try_get::<Option<i64>>("", "equipment_id")
        .map_err(|e| decode_err("equipment_id", e))?;
    let Some(equipment_id) = equipment_id else {
        return Ok(None);
    };

    let closed_at: Option<String> = wo_row
        .try_get::<Option<String>>("", "closed_at")
        .map_err(|e| decode_err("closed_at", e))?;
    let actual_start: Option<String> = wo_row
        .try_get::<Option<String>>("", "actual_start")
        .map_err(|e| decode_err("actual_start", e))?;
    let created_at: String = wo_row
        .try_get("", "created_at")
        .map_err(|e| decode_err("created_at", e))?;

    let t_detect = actual_start.clone().or_else(|| Some(created_at.clone()));
    // A dépannage carries its own times (EN 13306, CMMS Advisor decision 2026-11-04): found at its
    // "panne constatée à", down from the breakdown when the machine was stopped (else from the later
    // machine stop recorded), back in service at the verification confirming it (else the close).
    let depannage = crate::wo::depannage_validation::depannage_times(db, wo_id).await?;

    let fd_row = db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            format!(
                "SELECT symptom_id, failure_mode_id, failure_cause_id, failure_effect_id, cause_not_determined \
                 FROM work_order_failure_details WHERE id = {}",
                crate::wo::closeout::failure_detail_of_wo_sql("?")
            ),
            [wo_id.into()],
        ))
        .await?;

    // The observed symptom (shared ISO 14224 list, carried from the request through the close-out)
    // is recorded on the failure event with the failure mode, cause and effect.
    let (symptom_id, failure_mode_id, failure_cause_id, failure_effect_id, cause_not_determined_i) =
        if let Some(r) = fd_row {
            (
                r.try_get::<Option<i64>>("", "symptom_id").ok().flatten(),
                r.try_get::<Option<i64>>("", "failure_mode_id").ok().flatten(),
                r.try_get::<Option<i64>>("", "failure_cause_id").ok().flatten(),
                r.try_get::<Option<i64>>("", "failure_effect_id").ok().flatten(),
                r.try_get::<i64>("", "cause_not_determined").unwrap_or(0),
            )
        } else {
            (None, None, None, None, 0)
        };

    let cause_nd = cause_not_determined_i != 0;

    let dt_row = db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT COALESCE(SUM( \
                 MAX(0.0, (JULIANDAY(COALESCE(ended_at, ?)) - JULIANDAY(started_at)) * 24.0) \
               ), 0.0) AS h \
             FROM work_order_downtime_segments WHERE work_order_id = ? AND (ended_at IS NOT NULL OR ? IS NOT NULL)",
            [
                opt_string(closed_at.clone()),
                wo_id.into(),
                opt_string(closed_at.clone()),
            ],
        ))
        .await?
        .ok_or_else(|| AppError::SyncError("downtime sum missing.".into()))?;
    let segments_downtime_h: f64 = dt_row.try_get("", "h").map_err(|e| decode_err("h", e))?;
    // The machine stopped at the breakdown: down from the breakdown until it is back in service
    // (never less than the downtime segments recorded).
    let downtime_h = match depannage.as_ref().and_then(|d| d.stopped_hours) {
        Some(stopped) => stopped.max(segments_downtime_h),
        None => segments_downtime_h,
    };
    let (detected_at, failed_at) = match &depannage {
        Some(d) => (
            d.breakdown_at.clone().or(t_detect),
            d.downtime_start.clone().or_else(|| d.breakdown_at.clone()),
        ),
        None => (t_detect, actual_start.clone()),
    };
    // EN 13306: restored when back in service, not at the close (RAMS G5).
    let restore_inputs = wo_restore_inputs(db, wo_id).await?.unwrap_or_default();
    let (restored_at, restored_at_source) = restore_time(&restore_inputs, failed_at.as_deref());

    let wh_row = db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT COALESCE(SUM( \
                 MAX(0.0, (JULIANDAY(COALESCE(ended_at, ?)) - JULIANDAY(started_at)) * 24.0) \
               ), 0.0) AS h \
             FROM work_order_delay_segments WHERE work_order_id = ? AND (ended_at IS NOT NULL OR ? IS NOT NULL)",
            [
                opt_string(closed_at.clone()),
                wo_id.into(),
                opt_string(closed_at.clone()),
            ],
        ))
        .await?
        .ok_or_else(|| AppError::SyncError("waiting sum missing.".into()))?;
    let waiting_h: f64 = wh_row.try_get("", "h").map_err(|e| decode_err("h", e))?;

    let lab_row = db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT COALESCE(SUM(hours_worked), 0.0) AS h FROM work_order_interveners WHERE work_order_id = ?",
            [wo_id.into()],
        ))
        .await?
        .ok_or_else(|| AppError::SyncError("labor sum missing.".into()))?;
    let labor_h: f64 = lab_row.try_get("", "h").map_err(|e| decode_err("h", e))?;

    let ver_row = db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT result FROM work_order_verifications WHERE work_order_id = ? ORDER BY verified_at DESC LIMIT 1",
            [wo_id.into()],
        ))
        .await?;
    let verification_status = ver_row
        .and_then(|r| r.try_get::<String>("", "result").ok())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "recorded".to_string());

    let mode_ok = is_failure_mode_active_mode(db, failure_mode_id).await?;
    let is_planned = false;
    let eligible_unplanned = !is_planned && mode_ok && !cause_nd;
    let eligible_json = serde_json::json!({
        "eligible_unplanned_mtbf": eligible_unplanned,
        "eligible_for_strict_mtbf": eligible_unplanned,
    })
    .to_string();

    let entity_sync_id = format!("failure_event:{}", Uuid::new_v4());
    let ts = utc_now_rfc3339();

    let ins = db
        .execute(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "INSERT OR IGNORE INTO failure_events (
                entity_sync_id, source_type, source_id, equipment_id, component_id,
                detected_at, failed_at, restored_at, restored_at_source,
                downtime_duration_hours, active_repair_hours, waiting_hours,
                is_planned,
                failure_class_id, failure_mode_id, failure_cause_id, failure_effect_id, failure_mechanism_id,
                symptom_id,
                cause_not_determined, production_impact_level, safety_impact_level,
                recorded_by_id, verification_status, eligible_flags_json,
                row_version, created_at, updated_at
            ) VALUES (
                ?, ?, ?, ?, NULL,
                ?, ?, ?, ?,
                ?, ?, ?,
                ?,
                NULL, ?, ?, ?, NULL,
                ?,
                ?, NULL, NULL,
                ?, ?, ?,
                1, ?, ?
            )",
            [
                entity_sync_id.into(),
                WO_FAILURE_SOURCE.into(),
                wo_id.into(),
                equipment_id.into(),
                opt_string(detected_at),
                opt_string(failed_at),
                opt_string(restored_at),
                opt_string(restored_at_source.map(str::to_string)),
                downtime_h.into(),
                labor_h.into(),
                waiting_h.into(),
                bool_to_i64(is_planned).into(),
                opt_i64(failure_mode_id),
                opt_i64(failure_cause_id),
                opt_i64(failure_effect_id),
                opt_i64(symptom_id),
                bool_to_i64(cause_nd).into(),
                actor_id.into(),
                verification_status.into(),
                eligible_json.into(),
                ts.clone().into(),
                ts.into(),
            ],
        ))
        .await?;
    if ins.rows_affected() == 0 {
        return Ok(None);
    }

    let row = db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT id, entity_sync_id, source_type, source_id, equipment_id, component_id,
                    detected_at, failed_at, restored_at,
                    downtime_duration_hours, active_repair_hours, waiting_hours,
                    is_planned, failure_class_id, failure_mode_id, failure_cause_id, failure_effect_id, failure_mechanism_id, symptom_id,
                    cause_not_determined, production_impact_level, safety_impact_level,
                    recorded_by_id, verification_status, eligible_flags_json,
                    row_version, created_at, updated_at
             FROM failure_events WHERE source_type = ? AND source_id = ?",
            [WO_FAILURE_SOURCE.into(), wo_id.into()],
        ))
        .await?
        .ok_or_else(|| AppError::SyncError("failure_events row missing after ingest.".into()))?;

    Ok(Some(map_failure_event(&row)?))
}

pub async fn list_failure_events(db: &DatabaseConnection, filter: FailureEventsFilter) -> AppResult<Vec<FailureEvent>> {
    let limit = filter.limit.unwrap_or(100).clamp(1, 500);
    let mut sql = String::from(
        "SELECT id, entity_sync_id, source_type, source_id, equipment_id, component_id,
                detected_at, failed_at, restored_at,
                downtime_duration_hours, active_repair_hours, waiting_hours,
                is_planned, failure_class_id, failure_mode_id, failure_cause_id, failure_effect_id, failure_mechanism_id, symptom_id,
                cause_not_determined, production_impact_level, safety_impact_level,
                recorded_by_id, verification_status, eligible_flags_json,
                row_version, created_at, updated_at
         FROM failure_events WHERE 1 = 1",
    );
    let mut vals: Vec<sea_orm::Value> = Vec::new();
    if let Some(eid) = filter.equipment_id {
        sql.push_str(" AND equipment_id = ?");
        vals.push(eid.into());
    }
    sql.push_str(" ORDER BY id DESC LIMIT ?");
    vals.push(limit.into());
    let rows = db
        .query_all(Statement::from_sql_and_values(DbBackend::Sqlite, sql, vals))
        .await?;
    rows.iter().map(map_failure_event).collect()
}

fn parse_dt_utc(s: &str) -> AppResult<chrono::DateTime<Utc>> {
    let t = s.trim();
    if let Ok(d) = chrono::DateTime::parse_from_rfc3339(t) {
        return Ok(d.with_timezone(&Utc));
    }
    if let Ok(n) = chrono::NaiveDateTime::parse_from_str(t, "%Y-%m-%d %H:%M:%S") {
        return Ok(chrono::DateTime::from_naive_utc_and_offset(n, Utc));
    }
    if let Ok(d) = chrono::NaiveDate::parse_from_str(t, "%Y-%m-%d") {
        let n = d.and_hms_opt(0, 0, 0).unwrap();
        return Ok(chrono::DateTime::from_naive_utc_and_offset(n, Utc));
    }
    Err(AppError::ValidationFailed(vec![format!(
        "GATE_REL_DATE_INVALID: invalid datetime: {s}"
    )]))
}

fn validate_exposure_type(t: &str) -> AppResult<()> {
    if EXPOSURE_TYPES.contains(&t) {
        Ok(())
    } else {
        Err(AppError::ValidationFailed(vec![format!(
            "GATE_REL_EXPOSURE_TYPE_INVALID: exposure_type must be one of: {EXPOSURE_TYPES:?}"
        )]))
    }
}

fn validate_runtime_source_type(t: &str) -> AppResult<()> {
    if RUNTIME_SOURCE_TYPES.contains(&t) {
        Ok(())
    } else {
        Err(AppError::ValidationFailed(vec![format!(
            "GATE_REL_RUNTIME_SOURCE_INVALID: source_type must be one of: {RUNTIME_SOURCE_TYPES:?}"
        )]))
    }
}

fn map_runtime_exposure_log(row: &sea_orm::QueryResult) -> AppResult<RuntimeExposureLog> {
    Ok(RuntimeExposureLog {
        id: row.try_get("", "id").map_err(|e| decode_err("id", e))?,
        entity_sync_id: row
            .try_get("", "entity_sync_id")
            .map_err(|e| decode_err("entity_sync_id", e))?,
        equipment_id: row
            .try_get("", "equipment_id")
            .map_err(|e| decode_err("equipment_id", e))?,
        exposure_type: row
            .try_get("", "exposure_type")
            .map_err(|e| decode_err("exposure_type", e))?,
        value: row.try_get("", "value").map_err(|e| decode_err("value", e))?,
        recorded_at: row
            .try_get("", "recorded_at")
            .map_err(|e| decode_err("recorded_at", e))?,
        source_type: row
            .try_get("", "source_type")
            .map_err(|e| decode_err("source_type", e))?,
        row_version: row
            .try_get("", "row_version")
            .map_err(|e| decode_err("row_version", e))?,
    })
}

fn map_kpi_snapshot(row: &sea_orm::QueryResult) -> AppResult<ReliabilityKpiSnapshot> {
    Ok(ReliabilityKpiSnapshot {
        id: row.try_get("", "id").map_err(|e| decode_err("id", e))?,
        entity_sync_id: row
            .try_get("", "entity_sync_id")
            .map_err(|e| decode_err("entity_sync_id", e))?,
        equipment_id: row
            .try_get::<Option<i64>>("", "equipment_id")
            .map_err(|e| decode_err("equipment_id", e))?,
        asset_group_id: row
            .try_get::<Option<i64>>("", "asset_group_id")
            .map_err(|e| decode_err("asset_group_id", e))?,
        period_start: row
            .try_get("", "period_start")
            .map_err(|e| decode_err("period_start", e))?,
        period_end: row.try_get("", "period_end").map_err(|e| decode_err("period_end", e))?,
        mtbf: row
            .try_get::<Option<f64>>("", "mtbf")
            .map_err(|e| decode_err("mtbf", e))?,
        mttr: row
            .try_get::<Option<f64>>("", "mttr")
            .map_err(|e| decode_err("mttr", e))?,
        availability: row
            .try_get::<Option<f64>>("", "availability")
            .map_err(|e| decode_err("availability", e))?,
        failure_rate: row
            .try_get::<Option<f64>>("", "failure_rate")
            .map_err(|e| decode_err("failure_rate", e))?,
        repeat_failure_rate: row
            .try_get::<Option<f64>>("", "repeat_failure_rate")
            .map_err(|e| decode_err("repeat_failure_rate", e))?,
        event_count: row
            .try_get("", "event_count")
            .map_err(|e| decode_err("event_count", e))?,
        data_quality_score: row
            .try_get("", "data_quality_score")
            .map_err(|e| decode_err("data_quality_score", e))?,
        inspection_signal_json: row
            .try_get::<Option<String>>("", "inspection_signal_json")
            .map_err(|e| decode_err("inspection_signal_json", e))?,
        analysis_dataset_hash_sha256: row
            .try_get("", "analysis_dataset_hash_sha256")
            .map_err(|e| decode_err("analysis_dataset_hash_sha256", e))?,
        analysis_input_spec_json: row
            .try_get("", "analysis_input_spec_json")
            .map_err(|e| decode_err("analysis_input_spec_json", e))?,
        plot_payload_json: row
            .try_get("", "plot_payload_json")
            .map_err(|e| decode_err("plot_payload_json", e))?,
        row_version: row
            .try_get("", "row_version")
            .map_err(|e| decode_err("row_version", e))?,
        algorithm_version: row
            .try_get::<Option<String>>("", "algorithm_version")
            .map_err(|e| decode_err("algorithm_version", e))?,
        exposure_hours: row
            .try_get::<Option<f64>>("", "exposure_hours")
            .map_err(|e| decode_err("exposure_hours", e))?,
        repair_event_count: row
            .try_get::<Option<i64>>("", "repair_event_count")
            .map_err(|e| decode_err("repair_event_count", e))?,
        active_repair_hours_total: row
            .try_get::<Option<f64>>("", "active_repair_hours_total")
            .map_err(|e| decode_err("active_repair_hours_total", e))?,
        downtime_hours_total: row
            .try_get::<Option<f64>>("", "downtime_hours_total")
            .map_err(|e| decode_err("downtime_hours_total", e))?,
        availability_inherent: row
            .try_get::<Option<f64>>("", "availability_inherent")
            .map_err(|e| decode_err("availability_inherent", e))?,
        availability_operational: row
            .try_get::<Option<f64>>("", "availability_operational")
            .map_err(|e| decode_err("availability_operational", e))?,
        mttf: row
            .try_get::<Option<f64>>("", "mttf")
            .map_err(|e| decode_err("mttf", e))?,
    })
}

pub async fn upsert_runtime_exposure_log(
    db: &DatabaseConnection,
    input: UpsertRuntimeExposureLogInput,
) -> AppResult<RuntimeExposureLog> {
    validate_exposure_type(&input.exposure_type)?;
    validate_runtime_source_type(&input.source_type)?;
    if !input.value.is_finite() {
        return Err(AppError::ValidationFailed(vec![
            "GATE_REL_EXPOSURE_VALUE_INVALID: value must be finite.".into(),
        ]));
    }

    let txn = db.begin().await?;
    let row = if let Some(id) = input.id {
        let exp = input
            .expected_row_version
            .ok_or_else(|| AppError::ValidationFailed(vec!["GATE_INV_ROW_VERSION_REQUIRED: expected_row_version required.".into()]))?;
        let n = txn
            .execute(Statement::from_sql_and_values(
                DbBackend::Sqlite,
                "UPDATE runtime_exposure_logs SET equipment_id = ?, exposure_type = ?, value = ?,
                 recorded_at = ?, source_type = ?, row_version = row_version + 1
                 WHERE id = ? AND row_version = ?",
                [
                    input.equipment_id.into(),
                    input.exposure_type.clone().into(),
                    input.value.into(),
                    input.recorded_at.clone().into(),
                    input.source_type.clone().into(),
                    id.into(),
                    exp.into(),
                ],
            ))
            .await?
            .rows_affected();
        if n == 0 {
            return Err(AppError::ValidationFailed(vec![
                "GATE_RECORD_CHANGED_ELSEWHERE: runtime_exposure_logs update conflict or not found.".into(),
            ]));
        }
        txn.query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT id, entity_sync_id, equipment_id, exposure_type, value, recorded_at, source_type, row_version
             FROM runtime_exposure_logs WHERE id = ?",
            [id.into()],
        ))
        .await?
    } else {
        let eid = format!("runtime_exposure:{}", Uuid::new_v4());
        txn.execute(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "INSERT INTO runtime_exposure_logs (entity_sync_id, equipment_id, exposure_type, value, recorded_at, source_type, row_version)
             VALUES (?, ?, ?, ?, ?, ?, 1)",
            [
                eid.into(),
                input.equipment_id.into(),
                input.exposure_type.into(),
                input.value.into(),
                input.recorded_at.into(),
                input.source_type.into(),
            ],
        ))
        .await?;
        let new_id = last_insert_id(&txn).await?;
        txn.query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT id, entity_sync_id, equipment_id, exposure_type, value, recorded_at, source_type, row_version
             FROM runtime_exposure_logs WHERE id = ?",
            [new_id.into()],
        ))
        .await?
    }
    .ok_or_else(|| AppError::SyncError("runtime_exposure_logs row missing after upsert.".into()))?;

    let mapped = map_runtime_exposure_log(&row)?;
    txn.commit().await?;
    Ok(mapped)
}

pub async fn list_runtime_exposure_logs(
    db: &DatabaseConnection,
    filter: RuntimeExposureLogsFilter,
) -> AppResult<Vec<RuntimeExposureLog>> {
    let limit = filter.limit.unwrap_or(200).clamp(1, 1000);
    let mut sql = String::from(
        "SELECT id, entity_sync_id, equipment_id, exposure_type, value, recorded_at, source_type, row_version
         FROM runtime_exposure_logs WHERE 1 = 1",
    );
    let mut vals: Vec<sea_orm::Value> = Vec::new();
    if let Some(eid) = filter.equipment_id {
        sql.push_str(" AND equipment_id = ?");
        vals.push(eid.into());
    }
    if let Some(ref ps) = filter.period_start {
        sql.push_str(" AND recorded_at >= ?");
        vals.push(ps.clone().into());
    }
    if let Some(ref pe) = filter.period_end {
        sql.push_str(" AND recorded_at <= ?");
        vals.push(pe.clone().into());
    }
    sql.push_str(" ORDER BY id DESC LIMIT ?");
    vals.push(limit.into());
    let rows = db
        .query_all(Statement::from_sql_and_values(DbBackend::Sqlite, sql, vals))
        .await?;
    rows.iter().map(map_runtime_exposure_log).collect()
}

struct KpiRefreshCore {
    p0s: String,
    p1s: String,
    t_exp: f64,
    mtbf: Option<f64>,
    mttr: Option<f64>,
    availability: Option<f64>,
    availability_inherent: Option<f64>,
    mttf: Option<f64>,
    repair_event_count: i64,
    active_repair_hours_total: f64,
    downtime_hours_total: f64,
    failure_rate: Option<f64>,
    repeat_failure_rate: Option<f64>,
    f: i64,
    dq: f64,
    dataset_hash: String,
    input_spec_json: String,
    plot_payload_json: String,
}

/// `equipment.rams_is_repairable` (migration 151): MTBF for repairable items, MTTF otherwise.
pub(crate) async fn equipment_is_repairable(db: &DatabaseConnection, equipment_id: i64) -> AppResult<bool> {
    let row = db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT rams_is_repairable FROM equipment WHERE id = ?",
            [equipment_id.into()],
        ))
        .await?
        .ok_or_else(|| AppError::NotFound {
            entity: "equipment".into(),
            id: equipment_id.to_string(),
        })?;
    let v: i64 = row
        .try_get("", "rams_is_repairable")
        .map_err(|e| decode_err("rams_is_repairable", e))?;
    Ok(v != 0)
}

/// Minimum eligible sample for a KPI snapshot: a caller may ask for a stricter value, never a
/// looser one than the governed default (a sample of 1 would mark any asset "qualified").
fn governed_min_sample_n(requested: Option<i64>) -> i64 {
    let floor = crate::reliability::readiness::MIN_SAMPLE_N_DEFAULT;
    requested.unwrap_or(floor).max(floor)
}

async fn kpi_refresh_core(
    db: &DatabaseConnection,
    input: &RefreshReliabilityKpiSnapshotInput,
) -> AppResult<KpiRefreshCore> {
    let p0 = parse_dt_utc(&input.period_start)?;
    let p1 = parse_dt_utc(&input.period_end)?;
    if p1 < p0 {
        return Err(AppError::ValidationFailed(vec![
            "GATE_REL_PERIOD_ORDER: period_end before period_start.".into(),
        ]));
    }
    let lookback = input.repeat_lookback_days.unwrap_or(30).max(1);
    let min_n = governed_min_sample_n(input.min_sample_n);
    let lb = Duration::days(lookback);
    let ext_start = p0 - lb;
    let ext_start_s = ext_start.to_rfc3339_opts(SecondsFormat::Secs, true);
    let p0s = p0.to_rfc3339_opts(SecondsFormat::Secs, true);
    let p1s = p1.to_rfc3339_opts(SecondsFormat::Secs, true);

    let exposure_computation = infer_exposure_hours(db, input.equipment_id, &p0s, &p1s).await?;
    let t_exp = exposure_computation.hours.max(0.0);

    let exp_log_rows = db
        .query_all(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT id, exposure_type, value, recorded_at, source_type FROM runtime_exposure_logs
             WHERE equipment_id = ? AND exposure_type = 'hours'
               AND recorded_at >= ? AND recorded_at <= ?
             ORDER BY id ASC",
            [input.equipment_id.into(), p0s.clone().into(), p1s.clone().into()],
        ))
        .await?;

    let mut exposure_parts: Vec<ExposurePart> = Vec::new();
    for r in &exp_log_rows {
        exposure_parts.push(ExposurePart {
            id: r.try_get("", "id").map_err(|e| decode_err("id", e))?,
            exposure_type: r
                .try_get("", "exposure_type")
                .map_err(|e| decode_err("exposure_type", e))?,
            value: r.try_get("", "value").map_err(|e| decode_err("value", e))?,
            recorded_at: r.try_get("", "recorded_at").map_err(|e| decode_err("recorded_at", e))?,
            source_type: r.try_get("", "source_type").map_err(|e| decode_err("source_type", e))?,
        });
    }
    // Persist exposure provenance in canonical dataset hash without hidden defaults.
    exposure_parts.push(ExposurePart {
        id: -1,
        exposure_type: "hours".into(),
        value: t_exp,
        recorded_at: p1s.clone(),
        source_type: exposure_computation.source.clone(),
    });

    let fe_rows = db
        .query_all(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT id, eligible_flags_json, downtime_duration_hours, active_repair_hours, failure_mode_id,
                    COALESCE(is_planned, 0) AS is_planned,
                    COALESCE(failed_at, detected_at, created_at) AS ev_ts
             FROM failure_events
             WHERE equipment_id = ?
               AND COALESCE(failed_at, detected_at, created_at) >= ?
               AND COALESCE(failed_at, detected_at, created_at) <= ?
             ORDER BY ev_ts ASC",
            [input.equipment_id.into(), ext_start_s.into(), p1s.clone().into()],
        ))
        .await?;

    let mut failure_parts: Vec<FailurePart> = Vec::new();
    let mut events: Vec<KpiFailureEvent> = Vec::new();
    for r in &fe_rows {
        let ts_s: String = r.try_get("", "ev_ts").map_err(|e| decode_err("ev_ts", e))?;
        let ts = parse_dt_utc(&ts_s).unwrap_or(p0);
        let flags: String = r
            .try_get("", "eligible_flags_json")
            .map_err(|e| decode_err("eligible_flags_json", e))?;
        let id: i64 = r.try_get("", "id").map_err(|e| decode_err("id", e))?;
        let is_planned: i64 = r.try_get("", "is_planned").map_err(|e| decode_err("is_planned", e))?;
        failure_parts.push(FailurePart {
            id,
            ev_ts: ts_s,
            eligible_flags_json: flags,
            is_planned,
            downtime_duration_hours: r
                .try_get("", "downtime_duration_hours")
                .map_err(|e| decode_err("downtime_duration_hours", e))?,
            active_repair_hours: r
                .try_get("", "active_repair_hours")
                .map_err(|e| decode_err("active_repair_hours", e))?,
            failure_mode_id: r
                .try_get::<Option<i64>>("", "failure_mode_id")
                .map_err(|e| decode_err("failure_mode_id", e))?,
        });
        events.push(KpiFailureEvent {
            id,
            event_ts: ts,
            // Live rule (every unplanned failure), not the stored flag kept above as provenance.
            counts_in_mtbf: counts_in_mtbf(is_planned != 0),
            downtime_duration_hours: r
                .try_get("", "downtime_duration_hours")
                .map_err(|e| decode_err("downtime_duration_hours", e))?,
            active_repair_hours: r
                .try_get("", "active_repair_hours")
                .map_err(|e| decode_err("active_repair_hours", e))?,
            failure_mode_id: r
                .try_get::<Option<i64>>("", "failure_mode_id")
                .map_err(|e| decode_err("failure_mode_id", e))?,
        });
    }

    let repairable = equipment_is_repairable(db, input.equipment_id).await?;
    let computed = compute_reliability_kpis(&ReliabilityKpiComputeInput {
        period_start: p0,
        period_end: p1,
        t_exp_hours: t_exp,
        repeat_lookback_days: lookback,
        min_sample_n: min_n,
        repairable,
        events,
    });

    let dataset_hash = dataset_hash_sha256(
        input.equipment_id,
        &p0s,
        &p1s,
        lookback,
        min_n,
        t_exp,
        exposure_parts,
        failure_parts,
    );
    let fallback_reason = if exposure_computation
        .source
        .starts_with("runtime_exposure_logs_fallback_")
    {
        Some(
            exposure_computation
                .source
                .trim_start_matches("runtime_exposure_logs_fallback_")
                .to_string(),
        )
    } else {
        None
    };
    let input_spec_json = build_input_spec_json(
        t_exp,
        computed.event_count,
        min_n,
        ExposureProvenance {
            source: exposure_computation.source.clone(),
            schedule_reference_value_id: exposure_computation.schedule_reference_value_id,
            utilization_factor: exposure_computation.utilization_factor,
            last_completed_wo_closed_at: exposure_computation.last_completed_wo_closed_at.clone(),
            fallback_reason,
        },
    );
    let plot_payload_json = crate::reliability::plot_payload::build_kpi_plot_payload_json(
        input.equipment_id,
        &p0s,
        &p1s,
        &dataset_hash,
        t_exp,
        computed.event_count,
        computed.mtbf,
        computed.mttr,
        computed.availability,
        computed.failure_rate,
        computed.repeat_failure_rate,
    );

    Ok(KpiRefreshCore {
        p0s,
        p1s,
        t_exp,
        mtbf: computed.mtbf,
        mttr: computed.mttr,
        availability: computed.availability,
        availability_inherent: computed.availability_inherent,
        mttf: computed.mttf,
        repair_event_count: computed.repair_event_count,
        active_repair_hours_total: computed.active_repair_hours_total,
        downtime_hours_total: computed.downtime_hours_total,
        failure_rate: computed.failure_rate,
        repeat_failure_rate: computed.repeat_failure_rate,
        f: computed.event_count,
        dq: computed.data_quality_score,
        dataset_hash,
        input_spec_json,
        plot_payload_json,
    })
}

pub async fn evaluate_reliability_analysis_input(
    db: &DatabaseConnection,
    input: RefreshReliabilityKpiSnapshotInput,
) -> AppResult<ReliabilityAnalysisInputEvaluation> {
    let core = kpi_refresh_core(db, &input).await?;
    Ok(ReliabilityAnalysisInputEvaluation {
        equipment_id: input.equipment_id,
        period_start: input.period_start,
        period_end: input.period_end,
        exposure_hours: core.t_exp,
        eligible_event_count: core.f,
        min_sample_n: governed_min_sample_n(input.min_sample_n),
        analysis_dataset_hash_sha256: core.dataset_hash,
        analysis_input_spec_json: core.input_spec_json,
    })
}

pub async fn refresh_reliability_kpi_snapshot(
    db: &DatabaseConnection,
    input: RefreshReliabilityKpiSnapshotInput,
) -> AppResult<ReliabilityKpiSnapshot> {
    let core = kpi_refresh_core(db, &input).await?;
    let txn = db.begin().await?;
    let p0s = core.p0s.clone();
    let p1s = core.p1s.clone();
    let mtbf = core.mtbf;
    let mttr = core.mttr;
    let availability = core.availability;
    let failure_rate = core.failure_rate;
    let repeat_failure_rate = core.repeat_failure_rate;
    let f = core.f;
    let dq = core.dq;
    let dataset_hash = core.dataset_hash.clone();
    let input_spec_json = core.input_spec_json.clone();
    let plot_payload_json = core.plot_payload_json.clone();

    let sig_row = txn
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT warning_count, fail_count, anomaly_open_count, checkpoint_coverage_ratio
             FROM inspection_reliability_signals
             WHERE equipment_id = ? AND period_start = ? AND period_end = ?",
            [input.equipment_id.into(), p0s.clone().into(), p1s.clone().into()],
        ))
        .await?;

    let inspection_signal_json = if let Some(sr) = sig_row {
        let w: i64 = sr
            .try_get("", "warning_count")
            .map_err(|e| decode_err("warning_count", e))?;
        let fc: i64 = sr.try_get("", "fail_count").map_err(|e| decode_err("fail_count", e))?;
        let ao: i64 = sr
            .try_get("", "anomaly_open_count")
            .map_err(|e| decode_err("anomaly_open_count", e))?;
        let cc: f64 = sr
            .try_get("", "checkpoint_coverage_ratio")
            .map_err(|e| decode_err("checkpoint_coverage_ratio", e))?;
        Some(
            serde_json::json!({
                "warning_count": w,
                "fail_count": fc,
                "anomaly_open_count": ao,
                "checkpoint_coverage_ratio": cc,
            })
            .to_string(),
        )
    } else {
        None
    };

    let existing = txn
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT id, entity_sync_id, row_version FROM reliability_kpi_snapshots
             WHERE equipment_id = ? AND period_start = ? AND period_end = ?",
            [input.equipment_id.into(), p0s.clone().into(), p1s.clone().into()],
        ))
        .await?;

    let out = if let Some(ex) = existing {
        let ex_id: i64 = ex.try_get("", "id").map_err(|e| decode_err("id", e))?;
        txn.execute(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "UPDATE reliability_kpi_snapshots SET
                mtbf = ?, mttr = ?, availability = ?, failure_rate = ?, repeat_failure_rate = ?,
                event_count = ?, data_quality_score = ?, inspection_signal_json = ?,
                analysis_dataset_hash_sha256 = ?, analysis_input_spec_json = ?, plot_payload_json = ?,
                algorithm_version = ?, exposure_hours = ?, repair_event_count = ?,
                active_repair_hours_total = ?, downtime_hours_total = ?,
                availability_inherent = ?, availability_operational = ?, mttf = ?,
                row_version = row_version + 1
             WHERE id = ?",
            [
                opt_f64(mtbf),
                opt_f64(mttr),
                opt_f64(availability),
                opt_f64(failure_rate),
                opt_f64(repeat_failure_rate),
                f.into(),
                dq.into(),
                opt_string(inspection_signal_json.clone()),
                dataset_hash.clone().into(),
                input_spec_json.clone().into(),
                plot_payload_json.clone().into(),
                RELIABILITY_KPI_ALGORITHM_VERSION.into(),
                core.t_exp.into(),
                core.repair_event_count.into(),
                core.active_repair_hours_total.into(),
                core.downtime_hours_total.into(),
                opt_f64(core.availability_inherent),
                opt_f64(availability),
                opt_f64(core.mttf),
                ex_id.into(),
            ],
        ))
        .await?;
        txn.query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT id, entity_sync_id, equipment_id, asset_group_id, period_start, period_end,
                    mtbf, mttr, availability, failure_rate, repeat_failure_rate,
                    event_count, data_quality_score, inspection_signal_json,
                    analysis_dataset_hash_sha256, analysis_input_spec_json, plot_payload_json, row_version,
                    algorithm_version, exposure_hours, repair_event_count, active_repair_hours_total,
                    downtime_hours_total, availability_inherent, availability_operational, mttf
             FROM reliability_kpi_snapshots WHERE id = ?",
            [ex_id.into()],
        ))
        .await?
    } else {
        let eid = format!("kpi_snapshot:{}", Uuid::new_v4());
        txn.execute(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "INSERT INTO reliability_kpi_snapshots (
                entity_sync_id, equipment_id, asset_group_id, period_start, period_end,
                mtbf, mttr, availability, failure_rate, repeat_failure_rate,
                event_count, data_quality_score, inspection_signal_json,
                analysis_dataset_hash_sha256, analysis_input_spec_json, plot_payload_json,
                algorithm_version, exposure_hours, repair_event_count,
                active_repair_hours_total, downtime_hours_total,
                availability_inherent, availability_operational, mttf, row_version
            ) VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)",
            [
                eid.into(),
                input.equipment_id.into(),
                p0s.clone().into(),
                p1s.clone().into(),
                opt_f64(mtbf),
                opt_f64(mttr),
                opt_f64(availability),
                opt_f64(failure_rate),
                opt_f64(repeat_failure_rate),
                f.into(),
                dq.into(),
                opt_string(inspection_signal_json.clone()),
                dataset_hash.into(),
                input_spec_json.into(),
                plot_payload_json.into(),
                RELIABILITY_KPI_ALGORITHM_VERSION.into(),
                core.t_exp.into(),
                core.repair_event_count.into(),
                core.active_repair_hours_total.into(),
                core.downtime_hours_total.into(),
                opt_f64(core.availability_inherent),
                opt_f64(availability),
                opt_f64(core.mttf),
            ],
        ))
        .await?;
        let nid = last_insert_id(&txn).await?;
        txn.query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT id, entity_sync_id, equipment_id, asset_group_id, period_start, period_end,
                    mtbf, mttr, availability, failure_rate, repeat_failure_rate,
                    event_count, data_quality_score, inspection_signal_json,
                    analysis_dataset_hash_sha256, analysis_input_spec_json, plot_payload_json, row_version,
                    algorithm_version, exposure_hours, repair_event_count, active_repair_hours_total,
                    downtime_hours_total, availability_inherent, availability_operational, mttf
             FROM reliability_kpi_snapshots WHERE id = ?",
            [nid.into()],
        ))
        .await?
    }
    .ok_or_else(|| AppError::SyncError("reliability_kpi_snapshots row missing after refresh.".into()))?;

    let mapped = map_kpi_snapshot(&out)?;
    txn.commit().await?;
    Ok(mapped)
}

fn opt_f64(v: Option<f64>) -> sea_orm::Value {
    v.map(sea_orm::Value::from)
        .unwrap_or_else(|| sea_orm::Value::from(None::<f64>))
}

pub async fn list_reliability_kpi_snapshots(
    db: &DatabaseConnection,
    filter: ReliabilityKpiSnapshotsFilter,
) -> AppResult<Vec<ReliabilityKpiSnapshot>> {
    let limit = filter.limit.unwrap_or(100).clamp(1, 500);
    let mut sql = String::from(
        "SELECT id, entity_sync_id, equipment_id, asset_group_id, period_start, period_end,
                mtbf, mttr, availability, failure_rate, repeat_failure_rate,
                event_count, data_quality_score, inspection_signal_json,
                analysis_dataset_hash_sha256, analysis_input_spec_json, plot_payload_json, row_version,
                    algorithm_version, exposure_hours, repair_event_count, active_repair_hours_total,
                    downtime_hours_total, availability_inherent, availability_operational, mttf
         FROM reliability_kpi_snapshots WHERE 1 = 1",
    );
    let mut vals: Vec<sea_orm::Value> = Vec::new();
    if let Some(eid) = filter.equipment_id {
        sql.push_str(" AND equipment_id = ?");
        vals.push(eid.into());
    }
    sql.push_str(" ORDER BY id DESC LIMIT ?");
    vals.push(limit.into());
    let rows = db
        .query_all(Statement::from_sql_and_values(DbBackend::Sqlite, sql, vals))
        .await?;
    rows.iter().map(map_kpi_snapshot).collect()
}

pub async fn get_reliability_kpi_snapshot(db: &DatabaseConnection, id: i64) -> AppResult<ReliabilityKpiSnapshot> {
    let row = db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT id, entity_sync_id, equipment_id, asset_group_id, period_start, period_end,
                    mtbf, mttr, availability, failure_rate, repeat_failure_rate,
                    event_count, data_quality_score, inspection_signal_json,
                    analysis_dataset_hash_sha256, analysis_input_spec_json, plot_payload_json, row_version,
                    algorithm_version, exposure_hours, repair_event_count, active_repair_hours_total,
                    downtime_hours_total, availability_inherent, availability_operational, mttf
             FROM reliability_kpi_snapshots WHERE id = ?",
            [id.into()],
        ))
        .await?
        .ok_or_else(|| AppError::NotFound {
            entity: "ReliabilityKpiSnapshot".into(),
            id: id.to_string(),
        })?;
    map_kpi_snapshot(&row)
}

/// Identity of a dismissal: the same person dismissing the same issue on the same equipment from
/// two devices gives the same id (one row everywhere, not two that collide on the scope key).
async fn dismissal_sync_id(
    txn: &impl ConnectionTrait,
    user_id: i32,
    issue_code: &str,
    equipment_id: i64,
) -> AppResult<String> {
    use crate::sync::identity::{new_entity_sync_id, optional_entity_sync_id, seeded_entity_sync_id};
    let user = optional_entity_sync_id(txn, "user_accounts", i64::from(user_id)).await?;
    let equipment = optional_entity_sync_id(txn, "equipment", equipment_id).await?;
    Ok(match (user, equipment) {
        (Some(user), Some(equipment)) => {
            seeded_entity_sync_id("user_dismissals", &format!("{user}|{issue_code}|{equipment}"))
        }
        _ => new_entity_sync_id(),
    })
}

fn ram_scope_key(issue_code: &str, equipment_id: i64) -> String {
    format!("{issue_code}:{equipment_id}")
}

fn map_ram_issue(row: &sea_orm::QueryResult) -> AppResult<RamDataQualityIssue> {
    Ok(RamDataQualityIssue {
        equipment_id: row
            .try_get("", "equipment_id")
            .map_err(|e| decode_err("equipment_id", e))?,
        issue_code: row.try_get("", "issue_code").map_err(|e| decode_err("issue_code", e))?,
        severity: row.try_get("", "severity").map_err(|e| decode_err("severity", e))?,
        remediation_url: row
            .try_get("", "remediation_url")
            .map_err(|e| decode_err("remediation_url", e))?,
    })
}

fn map_user_dismissal_row(row: &sea_orm::QueryResult) -> AppResult<UserDismissal> {
    Ok(UserDismissal {
        id: row.try_get("", "id").map_err(|e| decode_err("id", e))?,
        entity_sync_id: row
            .try_get("", "entity_sync_id")
            .map_err(|e| decode_err("entity_sync_id", e))?,
        user_id: row.try_get("", "user_id").map_err(|e| decode_err("user_id", e))?,
        equipment_id: row
            .try_get("", "equipment_id")
            .map_err(|e| decode_err("equipment_id", e))?,
        issue_code: row.try_get("", "issue_code").map_err(|e| decode_err("issue_code", e))?,
        scope_key: row.try_get("", "scope_key").map_err(|e| decode_err("scope_key", e))?,
        dismissed_at: row
            .try_get("", "dismissed_at")
            .map_err(|e| decode_err("dismissed_at", e))?,
        row_version: row
            .try_get("", "row_version")
            .map_err(|e| decode_err("row_version", e))?,
    })
}

pub async fn list_ram_data_quality_issues(
    db: &DatabaseConnection,
    filter: RamDataQualityIssuesFilter,
    user_id: i32,
) -> AppResult<Vec<RamDataQualityIssue>> {
    let mut sql = String::from(
        "SELECT v.equipment_id, v.issue_code, v.severity, v.remediation_url
         FROM v_ram_data_quality_issues v
         WHERE NOT EXISTS (
           SELECT 1 FROM user_dismissals ud
           WHERE ud.user_id = ? AND ud.scope_key = (v.issue_code || ':' || CAST(v.equipment_id AS TEXT))
         )",
    );
    let mut vals: Vec<sea_orm::Value> = vec![user_id.into()];
    if let Some(eid) = filter.equipment_id {
        sql.push_str(" AND v.equipment_id = ?");
        vals.push(eid.into());
    }
    sql.push_str(" ORDER BY CASE v.severity WHEN 'blocking' THEN 0 ELSE 1 END, v.equipment_id, v.issue_code");
    let rows = db
        .query_all(Statement::from_sql_and_values(DbBackend::Sqlite, sql, vals))
        .await?;
    rows.iter().map(map_ram_issue).collect()
}

pub async fn list_wos_missing_failure_mode(
    db: &DatabaseConnection,
    equipment_id: Option<i64>,
    limit: Option<i64>,
) -> AppResult<Vec<WoMissingFailureModeRow>> {
    let lim = limit.unwrap_or(200).clamp(1, 500);
    let mut sql = format!(
        "SELECT wo.id AS work_order_id, wo.equipment_id, wo.closed_at, wot.code AS type_code
         FROM work_orders wo
         INNER JOIN work_order_failure_details wfd ON wfd.id = {}
         INNER JOIN reference_values wot ON wot.id = wo.type_id
         WHERE wo.closed_at IS NOT NULL
           AND wo.equipment_id IS NOT NULL
           AND wfd.failure_mode_id IS NULL
           AND {}",
        crate::wo::closeout::failure_detail_of_wo_sql("wo.id"),
        // Real failures only ("vraie panne", migration 304): other work needs no failure mode.
        crate::wo::types::effective_failure_sql("wo", "wot.semantic_tag")
    );
    let mut vals: Vec<sea_orm::Value> = Vec::new();
    if let Some(eid) = equipment_id {
        sql.push_str(" AND wo.equipment_id = ?");
        vals.push(eid.into());
    }
    sql.push_str(" ORDER BY wo.closed_at DESC LIMIT ?");
    vals.push(lim.into());
    let rows = db
        .query_all(Statement::from_sql_and_values(DbBackend::Sqlite, sql, vals))
        .await?;
    rows.iter()
        .map(|r| {
            Ok(WoMissingFailureModeRow {
                work_order_id: r
                    .try_get("", "work_order_id")
                    .map_err(|e| decode_err("work_order_id", e))?,
                equipment_id: r
                    .try_get("", "equipment_id")
                    .map_err(|e| decode_err("equipment_id", e))?,
                closed_at: r
                    .try_get::<Option<String>>("", "closed_at")
                    .map_err(|e| decode_err("closed_at", e))?,
                type_code: r.try_get("", "type_code").map_err(|e| decode_err("type_code", e))?,
            })
        })
        .collect()
}

pub async fn list_equipment_missing_exposure_90d(
    db: &DatabaseConnection,
    limit: Option<i64>,
) -> AppResult<Vec<EquipmentMissingExposureRow>> {
    let lim = limit.unwrap_or(200).clamp(1, 500);
    let rows = db
        .query_all(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT e.id AS equipment_id, e.name AS equipment_name
             FROM equipment e
             WHERE NOT EXISTS (
               SELECT 1 FROM runtime_exposure_logs rel
               WHERE rel.equipment_id = e.id
                 AND rel.recorded_at >= datetime('now', '-90 days')
             )
             ORDER BY e.id ASC
             LIMIT ?",
            [lim.into()],
        ))
        .await?;
    rows.iter()
        .map(|r| {
            Ok(EquipmentMissingExposureRow {
                equipment_id: r
                    .try_get("", "equipment_id")
                    .map_err(|e| decode_err("equipment_id", e))?,
                equipment_name: r
                    .try_get("", "equipment_name")
                    .map_err(|e| decode_err("equipment_name", e))?,
            })
        })
        .collect()
}

pub async fn get_ram_equipment_quality_badge(
    db: &DatabaseConnection,
    equipment_id: i64,
    user_id: i32,
) -> AppResult<RamEquipmentQualityBadge> {
    let score_row = db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT data_quality_score FROM reliability_kpi_snapshots
             WHERE equipment_id = ? ORDER BY id DESC LIMIT 1",
            [equipment_id.into()],
        ))
        .await?;
    let data_quality_score: Option<f64> =
        score_row.and_then(|r| r.try_get::<Option<f64>>("", "data_quality_score").ok().flatten());

    let issue_rows = db
        .query_all(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT v.issue_code, v.severity FROM v_ram_data_quality_issues v
             WHERE v.equipment_id = ?
               AND NOT EXISTS (
                 SELECT 1 FROM user_dismissals ud
                 WHERE ud.user_id = ? AND ud.scope_key = (v.issue_code || ':' || CAST(v.equipment_id AS TEXT))
               )",
            [equipment_id.into(), i64::from(user_id).into()],
        ))
        .await?;

    let mut blocking_issue_codes: Vec<String> = Vec::new();
    for r in &issue_rows {
        let sev: String = r.try_get("", "severity").map_err(|e| decode_err("severity", e))?;
        if sev == "blocking" {
            let code: String = r.try_get("", "issue_code").map_err(|e| decode_err("issue_code", e))?;
            if !blocking_issue_codes.contains(&code) {
                blocking_issue_codes.push(code);
            }
        }
    }

    let badge = if !blocking_issue_codes.is_empty() {
        "red"
    } else if data_quality_score.map(|s| s >= 0.85).unwrap_or(false) {
        "green"
    } else {
        "yellow"
    }
    .to_string();

    Ok(RamEquipmentQualityBadge {
        equipment_id,
        data_quality_score,
        badge,
        blocking_issue_codes,
    })
}

pub async fn iso_14224_failure_dataset_completeness(
    db: &DatabaseConnection,
    equipment_id: i64,
) -> AppResult<Iso14224DatasetCompleteness> {
    let row = db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            r#"SELECT COUNT(*) AS n,
                      AVG(CASE WHEN fe.equipment_id IS NOT NULL THEN 1.0 ELSE 0.0 END) AS d_eq,
                      AVG(CASE WHEN (fe.failed_at IS NOT NULL OR fe.detected_at IS NOT NULL)
                                    AND fe.restored_at IS NOT NULL THEN 1.0 ELSE 0.0 END) AS d_win,
                      AVG(CASE WHEN fe.failure_mode_id IS NOT NULL THEN 1.0 ELSE 0.0 END) AS d_mode,
                      AVG(CASE WHEN fe.restored_at IS NOT NULL
                                    OR (fe.source_type = 'work_order' AND wo.closed_at IS NOT NULL)
                               THEN 1.0 ELSE 0.0 END) AS d_corr
               FROM failure_events fe
               LEFT JOIN work_orders wo ON fe.source_type = 'work_order' AND fe.source_id = wo.id
               WHERE fe.equipment_id = ?"#,
            [equipment_id.into()],
        ))
        .await?;
    let Some(r) = row else {
        return Ok(Iso14224DatasetCompleteness {
            equipment_id,
            event_count: 0,
            completeness_percent: 0.0,
            dim_equipment_id_pct: 0.0,
            dim_failure_interval_pct: 0.0,
            dim_failure_mode_pct: 0.0,
            dim_corrective_closure_pct: 0.0,
        });
    };
    let n: i64 = r.try_get("", "n").map_err(|e| decode_err("n", e))?;
    if n == 0 {
        return Ok(Iso14224DatasetCompleteness {
            equipment_id,
            event_count: 0,
            completeness_percent: 0.0,
            dim_equipment_id_pct: 0.0,
            dim_failure_interval_pct: 0.0,
            dim_failure_mode_pct: 0.0,
            dim_corrective_closure_pct: 0.0,
        });
    }
    let d_eq: f64 = r.try_get("", "d_eq").map_err(|e| decode_err("d_eq", e))?;
    let d_win: f64 = r.try_get("", "d_win").map_err(|e| decode_err("d_win", e))?;
    let d_mode: f64 = r.try_get("", "d_mode").map_err(|e| decode_err("d_mode", e))?;
    let d_corr: f64 = r.try_get("", "d_corr").map_err(|e| decode_err("d_corr", e))?;
    let completeness_percent = ((d_eq + d_win + d_mode + d_corr) / 4.0) * 100.0;
    Ok(Iso14224DatasetCompleteness {
        equipment_id,
        event_count: n,
        completeness_percent,
        dim_equipment_id_pct: d_eq * 100.0,
        dim_failure_interval_pct: d_win * 100.0,
        dim_failure_mode_pct: d_mode * 100.0,
        dim_corrective_closure_pct: d_corr * 100.0,
    })
}

pub async fn dismiss_ram_data_quality_issue(
    db: &DatabaseConnection,
    user_id: i32,
    input: DismissRamDataQualityIssueInput,
) -> AppResult<UserDismissal> {
    let issue_code = input.issue_code.trim();
    if issue_code.is_empty() {
        return Err(AppError::ValidationFailed(vec![
            "GATE_REL_ISSUE_CODE_REQUIRED: issue_code required.".into(),
        ]));
    }
    let scope_key = ram_scope_key(issue_code, input.equipment_id);
    let ts = utc_now_rfc3339();
    let txn = db.begin().await?;
    let eid = dismissal_sync_id(&txn, user_id, issue_code, input.equipment_id).await?;
    txn.execute(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        "INSERT INTO user_dismissals (entity_sync_id, user_id, equipment_id, issue_code, scope_key, dismissed_at, row_version)
         VALUES (?, ?, ?, ?, ?, ?, 1)
         ON CONFLICT(user_id, scope_key) DO UPDATE SET
           dismissed_at = excluded.dismissed_at,
           row_version = user_dismissals.row_version + 1",
        [
            eid.clone().into(),
            i64::from(user_id).into(),
            input.equipment_id.into(),
            issue_code.to_string().into(),
            scope_key.clone().into(),
            ts.clone().into(),
        ],
    ))
    .await?;
    let row = txn
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT id, entity_sync_id, user_id, equipment_id, issue_code, scope_key, dismissed_at, row_version
             FROM user_dismissals WHERE user_id = ? AND scope_key = ?",
            [i64::from(user_id).into(), scope_key.into()],
        ))
        .await?
        .ok_or_else(|| AppError::SyncError("user_dismissals row missing after upsert.".into()))?;
    let mapped = map_user_dismissal_row(&row)?;
    txn.commit().await?;
    Ok(mapped)
}
