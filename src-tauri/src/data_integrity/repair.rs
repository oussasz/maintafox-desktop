use crate::errors::{AppError, AppResult};
use chrono::Utc;
use sea_orm::{ConnectionTrait, DatabaseConnection, DbBackend, Statement, TransactionTrait};
use serde::Deserialize;
use serde_json::{json, Value};
use uuid::Uuid;

use super::queries::{get_finding, DataIntegrityFindingRow};

#[derive(Debug, Clone, Deserialize)]
pub struct WaiveDataIntegrityFindingInput {
    pub finding_id: i64,
    pub expected_row_version: i64,
    pub reason: String,
    pub approver_id: Option<i64>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct ApplyDataIntegrityRepairInput {
    pub finding_id: i64,
    pub expected_row_version: i64,
    pub repair_kind: String,
}

fn map_err(col: &str, e: sea_orm::DbErr) -> AppError {
    AppError::Internal(anyhow::anyhow!("data_integrity repair {col}: {e}"))
}

async fn update_finding_waived(
    txn: &impl ConnectionTrait,
    id: i64,
    expected_rv: i64,
    waiver_reason: &str,
    waiver_approver_id: i64,
) -> AppResult<()> {
    let now = Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string();
    let aff = txn
        .execute(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "UPDATE data_integrity_findings SET \
             status = 'waived', cleared_at = ?, row_version = row_version + 1, \
             waiver_reason = ?, waiver_approver_id = ? \
             WHERE id = ? AND row_version = ?",
            [
                now.into(),
                waiver_reason.into(),
                waiver_approver_id.into(),
                id.into(),
                expected_rv.into(),
            ],
        ))
        .await?;
    if aff.rows_affected() != 1 {
        return Err(AppError::ValidationFailed(vec![
            "GATE_RECORD_CHANGED_ELSEWHERE: data_integrity_finding was modified elsewhere (stale row_version).".into(),
        ]));
    }
    Ok(())
}

async fn update_finding_repaired(txn: &impl ConnectionTrait, id: i64, expected_rv: i64) -> AppResult<()> {
    let now = Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string();
    let aff = txn
        .execute(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "UPDATE data_integrity_findings SET \
             status = 'repaired', cleared_at = ?, row_version = row_version + 1 \
             WHERE id = ? AND row_version = ?",
            [now.into(), id.into(), expected_rv.into()],
        ))
        .await?;
    if aff.rows_affected() != 1 {
        return Err(AppError::ValidationFailed(vec![
            "GATE_RECORD_CHANGED_ELSEWHERE: data_integrity_finding was modified elsewhere (stale row_version).".into(),
        ]));
    }
    Ok(())
}

async fn reload_finding(txn: &impl ConnectionTrait, id: i64) -> AppResult<DataIntegrityFindingRow> {
    let f = get_finding(txn, id).await?.ok_or_else(|| AppError::NotFound {
        entity: "data_integrity_findings".into(),
        id: id.to_string(),
    })?;
    Ok(f)
}

async fn insert_repair_audit(
    txn: &impl ConnectionTrait,
    finding_id: i64,
    action: &str,
    actor_id: i64,
    before_json: &str,
    after_json: &str,
) -> AppResult<()> {
    let esid = Uuid::new_v4().to_string();
    let now = Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string();
    txn.execute(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        "INSERT INTO data_integrity_repair_actions (entity_sync_id, row_version, finding_id, action, \
         actor_id, performed_at, before_json, after_json) \
         VALUES (?, 1, ?, ?, ?, ?, ?, ?)",
        [
            esid.clone().into(),
            finding_id.into(),
            action.into(),
            actor_id.into(),
            now.into(),
            before_json.into(),
            after_json.into(),
        ],
    ))
    .await?;
    Ok(())
}

/// A second person named on a waiver must be someone who could waive it: an active account holding
/// `integrity.repair` plant-wide now through a role that is not an emergency grant and is within
/// its dates (or an administrator), not any account id (AU-116).
async fn ensure_waiver_approver(txn: &impl ConnectionTrait, approver_id: i64) -> AppResult<()> {
    if crate::settings::site::holds_tenant_right(txn, approver_id, crate::rbac::permissions::INTEGRITY_REPAIR).await? {
        return Ok(());
    }
    Err(AppError::ValidationFailed(vec![
        "GATE_DI_INTEGRITY_APPROVER_NOT_ALLOWED: the approver is not an active account holding integrity.repair".into(),
    ]))
}

pub async fn waive_data_integrity_finding(
    db: &DatabaseConnection,
    input: WaiveDataIntegrityFindingInput,
    actor_id: i64,
) -> AppResult<DataIntegrityFindingRow> {
    if input.reason.trim().is_empty() {
        return Err(AppError::ValidationFailed(vec![
            "GATE_DI_INTEGRITY_WAIVER_REASON_REQUIRED: waiver reason required".into(),
        ]));
    }
    let txn = db.begin().await?;
    let f0 = get_finding(&txn, input.finding_id)
        .await?
        .ok_or_else(|| AppError::NotFound {
            entity: "data_integrity_findings".into(),
            id: input.finding_id.to_string(),
        })?;
    if f0.status != "open" {
        return Err(AppError::ValidationFailed(vec![
            "GATE_DI_INTEGRITY_FINDING_NOT_OPEN: finding is not open".into(),
        ]));
    }
    if f0.row_version != input.expected_row_version {
        return Err(AppError::ValidationFailed(vec![
            "GATE_RECORD_CHANGED_ELSEWHERE: data_integrity_finding was modified elsewhere (stale row_version).".into(),
        ]));
    }
    let waiver_approver = if f0.severity == "error" {
        let appr = input.approver_id.ok_or_else(|| {
            AppError::ValidationFailed(vec![
                "GATE_DI_INTEGRITY_APPROVER_REQUIRED: approver_id required for error severity".into(),
            ])
        })?;
        if appr == actor_id {
            return Err(AppError::ValidationFailed(vec![
                "GATE_DI_INTEGRITY_SECOND_PERSON_REQUIRED: second-person approval required for error findings".into(),
            ]));
        }
        ensure_waiver_approver(&txn, appr).await?;
        appr
    } else {
        // Below error severity no second person is required: the waiver is approved by the person
        // who waives, unless another person is named, who is then checked as for an error finding
        // (a name stored as approver is always someone who could waive it).
        match input.approver_id {
            Some(appr) if appr != actor_id => {
                ensure_waiver_approver(&txn, appr).await?;
                appr
            }
            _ => actor_id,
        }
    };

    let before_json = json!({ "finding": serde_json::to_value(&f0)? }).to_string();

    update_finding_waived(
        &txn,
        input.finding_id,
        input.expected_row_version,
        &input.reason,
        waiver_approver,
    )
    .await?;

    let f1 = reload_finding(&txn, input.finding_id).await?;
    let after_json = json!({ "finding": serde_json::to_value(&f1)? }).to_string();

    insert_repair_audit(&txn, input.finding_id, "waive", actor_id, &before_json, &after_json).await?;

    txn.commit().await?;
    get_finding(db, input.finding_id)
        .await?
        .ok_or_else(|| AppError::Internal(anyhow::anyhow!("finding missing after waive")))
}

/// The failure mode of a failure detail may only be cleared when it is provably dangling: not a
/// value of the governed list (checked again now, not trusted from the finding) and not an older
/// `failure_codes` entry either (a legacy code needs a person to map it, not deletion). The
/// cleared id is kept in the repair audit row (`before`), so it can be restored.
async fn ensure_failure_mode_is_dangling(txn: &impl ConnectionTrait, fd_id: i64) -> AppResult<()> {
    let row = txn
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            format!(
                "SELECT fd.failure_mode_id, {} AS governed, \
                 EXISTS (SELECT 1 FROM failure_codes fc WHERE fc.id = fd.failure_mode_id) AS legacy \
                 FROM work_order_failure_details fd WHERE fd.id = ?",
                crate::data_integrity::detectors::governed_failure_mode_sql("fd.failure_mode_id")
            ),
            [fd_id.into()],
        ))
        .await?
        .ok_or_else(|| AppError::NotFound {
            entity: "work_order_failure_details".into(),
            id: fd_id.to_string(),
        })?;
    let mode: Option<i64> = row
        .try_get("", "failure_mode_id")
        .map_err(|e| map_err("failure_mode_id", e))?;
    let governed: i64 = row.try_get("", "governed").map_err(|e| map_err("governed", e))?;
    let legacy: i64 = row.try_get("", "legacy").map_err(|e| map_err("legacy", e))?;
    let refusal = match (mode, governed != 0, legacy != 0) {
        (None, _, _) => Some("the failure detail has no failure mode any more"),
        (Some(_), true, _) => {
            Some("the failure mode is a value of the governed list WORK.FAILURE_MODES, so it is valid")
        }
        (Some(_), false, true) => {
            Some("the failure mode is a legacy failure code: map it to a governed failure mode instead of clearing it")
        }
        (Some(_), false, false) => None,
    };
    match refusal {
        Some(why) => Err(AppError::ValidationFailed(vec![format!(
            "GATE_DI_INTEGRITY_NOT_ORPHANED: Repair refused, the failure mode is not provably orphaned: {why}."
        )])),
        None => Ok(()),
    }
}

pub async fn apply_data_integrity_repair(
    db: &DatabaseConnection,
    input: ApplyDataIntegrityRepairInput,
    actor_id: i64,
) -> AppResult<DataIntegrityFindingRow> {
    let txn = db.begin().await?;
    let f0 = get_finding(&txn, input.finding_id)
        .await?
        .ok_or_else(|| AppError::NotFound {
            entity: "data_integrity_findings".into(),
            id: input.finding_id.to_string(),
        })?;
    if f0.status != "open" {
        return Err(AppError::ValidationFailed(vec![
            "GATE_DI_INTEGRITY_FINDING_NOT_OPEN: finding is not open".into(),
        ]));
    }
    if f0.row_version != input.expected_row_version {
        return Err(AppError::ValidationFailed(vec![
            "GATE_RECORD_CHANGED_ELSEWHERE: data_integrity_finding was modified elsewhere (stale row_version).".into(),
        ]));
    }

    let details: Value = serde_json::from_str(&f0.details_json)
        .map_err(|e| AppError::ValidationFailed(vec![format!("details_json: {e}")]))?;

    let (before_extra, after_extra, action_label) = match (f0.finding_code.as_str(), input.repair_kind.as_str()) {
        ("FK_ORPHAN_FAILURE_MODE", "clear_failure_mode") => {
            let fd_id = f0.record_id;
            ensure_failure_mode_is_dangling(&txn, fd_id).await?;
            let row = txn
                .query_one(Statement::from_sql_and_values(
                    DbBackend::Sqlite,
                    "SELECT id, work_order_id, failure_mode_id FROM work_order_failure_details WHERE id = ?",
                    [fd_id.into()],
                ))
                .await?
                .ok_or_else(|| AppError::NotFound {
                    entity: "work_order_failure_details".into(),
                    id: fd_id.to_string(),
                })?;
            let before_row = json!({
                "id": row.try_get::<i64>("", "id").map_err(|e| map_err("id", e))?,
                "work_order_id": row.try_get::<i64>("", "work_order_id").map_err(|e| map_err("work_order_id", e))?,
                "failure_mode_id": row.try_get::<Option<i64>>("", "failure_mode_id").map_err(|e| map_err("failure_mode_id", e))?,
            });
            txn.execute(Statement::from_sql_and_values(
                DbBackend::Sqlite,
                "UPDATE work_order_failure_details SET failure_mode_id = NULL, changed_by_id = ? WHERE id = ?",
                [actor_id.into(), fd_id.into()],
            ))
            .await?;
            let row2 = txn
                .query_one(Statement::from_sql_and_values(
                    DbBackend::Sqlite,
                    "SELECT id, work_order_id, failure_mode_id FROM work_order_failure_details WHERE id = ?",
                    [fd_id.into()],
                ))
                .await?
                .ok_or_else(|| AppError::NotFound {
                    entity: "work_order_failure_details".into(),
                    id: fd_id.to_string(),
                })?;
            let after_row = json!({
                "id": row2.try_get::<i64>("", "id").map_err(|e| map_err("id", e))?,
                "work_order_id": row2.try_get::<i64>("", "work_order_id").map_err(|e| map_err("work_order_id", e))?,
                "failure_mode_id": row2.try_get::<Option<i64>>("", "failure_mode_id").map_err(|e| map_err("failure_mode_id", e))?,
            });
            (
                json!({ "failure_detail": before_row }),
                json!({ "failure_detail": after_row }),
                "clear_failure_mode",
            )
        }
        ("WO_DOWNTIME_NEGATIVE_DURATION", "swap_downtime_times") => {
            let seg_id = f0.record_id;
            let row = txn
                .query_one(Statement::from_sql_and_values(
                    DbBackend::Sqlite,
                    "SELECT id, work_order_id, started_at, ended_at FROM work_order_downtime_segments WHERE id = ?",
                    [seg_id.into()],
                ))
                .await?
                .ok_or_else(|| AppError::NotFound {
                    entity: "work_order_downtime_segments".into(),
                    id: seg_id.to_string(),
                })?;
            let s: String = row.try_get("", "started_at").map_err(|e| map_err("started_at", e))?;
            let e: String = row.try_get("", "ended_at").map_err(|e| map_err("ended_at", e))?;
            let before_row = json!({ "started_at": s, "ended_at": e });
            txn.execute(Statement::from_sql_and_values(
                DbBackend::Sqlite,
                "UPDATE work_order_downtime_segments SET started_at = ?, ended_at = ?, changed_by_id = ? WHERE id = ?",
                [e.clone().into(), s.clone().into(), actor_id.into(), seg_id.into()],
            ))
            .await?;
            // The return to service of the work order's failure record (RAMS G5).
            crate::reliability::queries::rederive_restore_of_segment(&txn, seg_id).await?;
            let after_row = json!({ "started_at": e, "ended_at": s });
            (
                json!({ "segment": before_row }),
                json!({ "segment": after_row }),
                "swap_downtime_times",
            )
        }
        ("WO_DOWNTIME_UNCLOSED", "close_downtime_at_start") => {
            let seg_id = f0.record_id;
            let row = txn
                .query_one(Statement::from_sql_and_values(
                    DbBackend::Sqlite,
                    "SELECT id, started_at, ended_at FROM work_order_downtime_segments WHERE id = ?",
                    [seg_id.into()],
                ))
                .await?
                .ok_or_else(|| AppError::NotFound {
                    entity: "work_order_downtime_segments".into(),
                    id: seg_id.to_string(),
                })?;
            let s: String = row.try_get("", "started_at").map_err(|e| map_err("started_at", e))?;
            // Never while a lock is fitted under the work order's permits (a finding raised before
            // the lock was fitted): the downtime ends with the last removal (owner decision D4).
            let held = txn
                .query_one(Statement::from_sql_and_values(
                    DbBackend::Sqlite,
                    format!(
                        "SELECT {} AS held FROM work_order_downtime_segments s WHERE s.id = ?",
                        crate::permit::wo_gate::downtime_held_by_locks_sql("s.work_order_id")
                    ),
                    [seg_id.into()],
                ))
                .await?
                .map(|r| r.try_get::<i64>("", "held"))
                .transpose()
                .map_err(|e| map_err("held", e))?
                .unwrap_or(0);
            if held != 0 {
                return Err(AppError::ValidationFailed(vec![
                    crate::wo::delay::DOWNTIME_HELD_BY_LOCKS.to_string(),
                ]));
            }
            let before_row = json!({ "started_at": s, "ended_at": Option::<String>::None });
            txn.execute(Statement::from_sql_and_values(
                DbBackend::Sqlite,
                "UPDATE work_order_downtime_segments SET ended_at = ?, changed_by_id = ? WHERE id = ?",
                [s.clone().into(), actor_id.into(), seg_id.into()],
            ))
            .await?;
            // The return to service of the work order's failure record (RAMS G5).
            crate::reliability::queries::rederive_restore_of_segment(&txn, seg_id).await?;
            let after_row = json!({ "started_at": s, "ended_at": s });
            (
                json!({ "segment": before_row }),
                json!({ "segment": after_row }),
                "close_downtime_at_start",
            )
        }
        ("WO_DOWNTIME_OVERLAP", "trim_overlap_end") => {
            let a_id = details
                .get("segment_id_a")
                .and_then(|v| v.as_i64())
                .ok_or_else(|| AppError::ValidationFailed(vec!["segment_id_a missing".into()]))?;
            let b_id = details
                .get("segment_id_b")
                .and_then(|v| v.as_i64())
                .ok_or_else(|| AppError::ValidationFailed(vec!["segment_id_b missing".into()]))?;
            let b_row = txn
                .query_one(Statement::from_sql_and_values(
                    DbBackend::Sqlite,
                    "SELECT started_at FROM work_order_downtime_segments WHERE id = ?",
                    [b_id.into()],
                ))
                .await?
                .ok_or_else(|| AppError::NotFound {
                    entity: "work_order_downtime_segments".into(),
                    id: b_id.to_string(),
                })?;
            let b_start: String = b_row.try_get("", "started_at").map_err(|e| map_err("started_at", e))?;
            let a_before = txn
                .query_one(Statement::from_sql_and_values(
                    DbBackend::Sqlite,
                    "SELECT id, started_at, ended_at FROM work_order_downtime_segments WHERE id = ?",
                    [a_id.into()],
                ))
                .await?
                .ok_or_else(|| AppError::NotFound {
                    entity: "work_order_downtime_segments".into(),
                    id: a_id.to_string(),
                })?;
            let before_row = json!({
                "id": a_id,
                "started_at": a_before.try_get::<String>("", "started_at").map_err(|e| map_err("started_at", e))?,
                "ended_at": a_before.try_get::<Option<String>>("", "ended_at").map_err(|e| map_err("ended_at", e))?,
            });
            txn.execute(Statement::from_sql_and_values(
                DbBackend::Sqlite,
                "UPDATE work_order_downtime_segments SET ended_at = ?, changed_by_id = ? WHERE id = ?",
                [b_start.clone().into(), actor_id.into(), a_id.into()],
            ))
            .await?;
            // The return to service of the work order's failure record (RAMS G5).
            crate::reliability::queries::rederive_restore_of_segment(&txn, a_id).await?;
            let a_after = txn
                .query_one(Statement::from_sql_and_values(
                    DbBackend::Sqlite,
                    "SELECT id, started_at, ended_at FROM work_order_downtime_segments WHERE id = ?",
                    [a_id.into()],
                ))
                .await?
                .ok_or_else(|| AppError::NotFound {
                    entity: "work_order_downtime_segments".into(),
                    id: a_id.to_string(),
                })?;
            let after_row = json!({
                "id": a_id,
                "started_at": a_after.try_get::<String>("", "started_at").map_err(|e| map_err("started_at", e))?,
                "ended_at": a_after.try_get::<Option<String>>("", "ended_at").map_err(|e| map_err("ended_at", e))?,
            });
            (
                json!({ "segment": before_row }),
                json!({ "segment": after_row }),
                "trim_overlap_end",
            )
        }
        ("WO_DOWNTIME_SUM_EXCEEDS_WINDOW", _) => {
            return Err(AppError::ValidationFailed(vec![
                "GATE_DI_INTEGRITY_NO_AUTO_REPAIR: no automated repair for WO_DOWNTIME_SUM_EXCEEDS_WINDOW: adjust segments or WO window manually".into(),
            ]));
        }
        _ => {
            return Err(AppError::ValidationFailed(vec![format!(
                "GATE_DI_INTEGRITY_REPAIR_UNSUPPORTED: unsupported repair for {} / {}",
                f0.finding_code, input.repair_kind
            )]));
        }
    };

    let before_json = json!({
        "finding": serde_json::to_value(&f0)?,
        "target": before_extra,
    })
    .to_string();

    update_finding_repaired(&txn, input.finding_id, input.expected_row_version).await?;

    let f1 = reload_finding(&txn, input.finding_id).await?;
    let after_json = json!({
        "finding": serde_json::to_value(&f1)?,
        "target": after_extra,
    })
    .to_string();

    insert_repair_audit(
        &txn,
        input.finding_id,
        action_label,
        actor_id,
        &before_json,
        &after_json,
    )
    .await?;

    txn.commit().await?;

    get_finding(db, input.finding_id)
        .await?
        .ok_or_else(|| AppError::Internal(anyhow::anyhow!("finding missing after repair")))
}
