//! Failure coding completed after the close (decision register 2026-12-10, ISO 14224 / EN 13306
//! data-quality review): the failure mode, cause, mechanism, detection method and effect of a
//! CLOSED work order that is a real failure may be filled in or corrected afterwards.
//!
//! It is completion only. The work order stays closed: its status, dates, labour, parts and costs
//! are never touched. The close-out save (`closeout::save_failure_detail`) keeps refusing closed
//! work orders (`GATE_CLOSEOUT_FAILURE_DETAILS_LOCKED`), and its execution-actor rule is not
//! loosened: this is a separate path with its own right (the failure coding right of a work order,
//! `ot.edit` at the work order's site, as for imported history records, Advisor Q3), checked by
//! the command.
//!
//! In one transaction: the work order's version is claimed (the screen's `row_version`; the bump
//! carries the change to the other PCs), the coding row every reader uses is written (only the five
//! coding columns; the symptom, repair kind, "cause non déterminée" and notes stay as the close left
//! them), the failure record raised at the close follows the new coding (`reliability::queries::
//! recode_wo_failure_event`, MTBF eligibility worked out again), and the audit entry (who, when,
//! before → after) is written, or nothing is. A received row of such a change is accepted by the
//! sync re-check on a closed work order (`wo::closeout_sync`, R7) only when it changes these five
//! columns and nothing else.

use sea_orm::{ConnectionTrait, DatabaseConnection, DbBackend, Statement, TransactionTrait};
use serde::{Deserialize, Serialize};
use serde_json::json;

use crate::errors::{AppError, AppResult};
use crate::wo::closeout::failure_detail_of_wo_sql;

/// Refusal: the work order is not closed (open: its close-out codes it; cancelled: never coded).
pub const CODE_NOT_CLOSED: &str = "GATE_WO_POST_CLOSE_CODING_NOT_CLOSED";
/// Refusal: the work order is not a real failure ("vraie panne"), so it has no failure to code.
pub const CODE_NOT_FAILURE: &str = "GATE_WO_POST_CLOSE_CODING_NOT_FAILURE";
/// Refusal: the close recorded "cause non déterminée"; a cause or mechanism would contradict it.
pub const CODE_CAUSE_NOT_DETERMINED: &str = "GATE_WO_POST_CLOSE_CODING_CAUSE_ND";
/// Refusal: a value is not in the active published list of its field.
pub const CODE_VALUE: &str = "GATE_WO_POST_CLOSE_CODING_VALUE";

/// The audit action of a post-close coding (`wo_change_events`).
pub const AUDIT_ACTION: &str = "failure_coding_completed_after_close";

/// The five coding columns this path writes, their reference domain and their label.
pub const CODING_COLUMNS: [(&str, &str, &str); 5] = [
    ("failure_mode_id", "WORK.FAILURE_MODES", "Mode de défaillance"),
    ("failure_cause_id", "WORK.FAILURE_CAUSES", "Cause"),
    ("failure_mechanism_id", "WORK.FAILURE_MECHANISMS", "Mécanisme"),
    ("detection_method_id", "WORK.DETECTION_METHODS", "Méthode de détection"),
    ("failure_effect_id", "WORK.FAILURE_EFFECTS", "Effet"),
];

/// The coding to store on a closed work order (`None`: not coded).
#[derive(Debug, Clone, Deserialize)]
pub struct PostCloseCodingInput {
    pub wo_id: i64,
    pub expected_row_version: i64,
    pub failure_mode_id: Option<i64>,
    pub failure_cause_id: Option<i64>,
    pub failure_mechanism_id: Option<i64>,
    pub detection_method_id: Option<i64>,
    pub failure_effect_id: Option<i64>,
}

impl PostCloseCodingInput {
    /// The values in the order of [`CODING_COLUMNS`].
    fn values(&self) -> [Option<i64>; 5] {
        [
            self.failure_mode_id,
            self.failure_cause_id,
            self.failure_mechanism_id,
            self.detection_method_id,
            self.failure_effect_id,
        ]
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct PostCloseCodingSaved {
    pub wo_id: i64,
    /// The work order's new version.
    pub wo_row_version: i64,
}

/// `value` is an active value of the published list `domain`, or the value the work order already
/// has (a value retired since stays as it was).
async fn value_ok(
    db: &impl ConnectionTrait,
    domain: &str,
    value: Option<i64>,
    current: Option<i64>,
) -> AppResult<bool> {
    let Some(id) = value else { return Ok(true) };
    if Some(id) == current {
        return Ok(true);
    }
    Ok(db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT 1 AS ok FROM reference_values rv \
             JOIN reference_sets rs ON rs.id = rv.set_id \
             JOIN reference_domains rd ON rd.id = rs.domain_id \
             WHERE rv.id = ? AND rd.code = ? AND rs.status = 'published' AND rv.is_active = 1",
            [id.into(), domain.into()],
        ))
        .await?
        .is_some())
}

/// Fills in or corrects the failure coding of the closed work order `input.wo_id` (see the module
/// documentation). The caller checked the right; `actor_id` is the signed-in user.
pub async fn complete_coding(
    db: &DatabaseConnection,
    input: PostCloseCodingInput,
    actor_id: i64,
) -> AppResult<PostCloseCodingSaved> {
    let txn = db.begin().await?;
    let wo = txn
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            format!(
                "SELECT wo.code, wos.code AS status_code, {} AS real_failure, \
                        fd.id AS detail_id, COALESCE(fd.cause_not_determined, 0) AS cause_nd, \
                        fd.failure_mode_id, fd.failure_cause_id, fd.failure_mechanism_id, \
                        fd.detection_method_id, fd.failure_effect_id \
                 FROM work_orders wo \
                 JOIN work_order_statuses wos ON wos.id = wo.status_id \
                 LEFT JOIN reference_values wot ON wot.id = wo.type_id \
                 LEFT JOIN work_order_failure_details fd ON fd.id = {} \
                 WHERE wo.id = ?",
                crate::wo::types::effective_failure_sql("wo", "wot.semantic_tag"),
                failure_detail_of_wo_sql("wo.id")
            ),
            [input.wo_id.into()],
        ))
        .await?
        .ok_or_else(|| AppError::NotFound {
            entity: "WorkOrder".into(),
            id: input.wo_id.to_string(),
        })?;
    let status: String = wo.try_get("", "status_code")?;
    if status != "closed" {
        return Err(AppError::ValidationFailed(vec![format!(
            "{CODE_NOT_CLOSED}:status={}: Seul un OT clôturé se complète ici ; un OT ouvert se code à sa clôture.",
            crate::wo::workflow::state_machine::status_i18n_key(&status)
        )]));
    }
    if wo.try_get::<i64>("", "real_failure")? != 1 {
        return Err(AppError::ValidationFailed(vec![format!(
            "{CODE_NOT_FAILURE}: Cet OT n'est pas une vraie panne : il n'a pas de défaillance à coder."
        )]));
    }
    let wo_code: String = wo.try_get("", "code")?;
    let detail_id: Option<i64> = wo.try_get("", "detail_id")?;
    let cause_nd = wo.try_get::<i64>("", "cause_nd")? != 0;
    if cause_nd && (input.failure_cause_id.is_some() || input.failure_mechanism_id.is_some()) {
        return Err(AppError::ValidationFailed(vec![format!(
            "{CODE_CAUSE_NOT_DETERMINED}: La clôture a enregistré « cause non déterminée » : la cause et le mécanisme restent vides."
        )]));
    }

    let values = input.values();
    let mut before = serde_json::Map::new();
    let mut after = serde_json::Map::new();
    let mut errors = Vec::new();
    for ((column, domain, label), value) in CODING_COLUMNS.into_iter().zip(values) {
        let current: Option<i64> = wo.try_get("", column)?;
        before.insert(column.to_string(), json!(current));
        after.insert(column.to_string(), json!(value));
        if !value_ok(&txn, domain, value, current).await? {
            errors.push(format!(
                "{CODE_VALUE}:field={column}: {label} : valeur absente de la liste active « {domain} »."
            ));
        }
    }
    if !errors.is_empty() {
        return Err(AppError::ValidationFailed(errors));
    }

    // Nobody changed the work order since the screen read it (refused here writes nothing).
    let wo_row_version = crate::wo::closeout::claim_wo_version(&txn, input.wo_id, input.expected_row_version).await?;

    let [mode, cause, mechanism, detection, effect] = values;
    match detail_id {
        Some(id) => {
            txn.execute(Statement::from_sql_and_values(
                DbBackend::Sqlite,
                "UPDATE work_order_failure_details SET failure_mode_id = ?, failure_cause_id = ?, \
                        failure_mechanism_id = ?, detection_method_id = ?, failure_effect_id = ?, \
                        changed_by_id = ? \
                 WHERE id = ?",
                [
                    mode.into(),
                    cause.into(),
                    mechanism.into(),
                    detection.into(),
                    effect.into(),
                    actor_id.into(),
                    id.into(),
                ],
            ))
            .await?;
        }
        None => {
            txn.execute(Statement::from_sql_and_values(
                DbBackend::Sqlite,
                "INSERT INTO work_order_failure_details \
                    (work_order_id, failure_mode_id, failure_cause_id, failure_mechanism_id, \
                     detection_method_id, failure_effect_id, is_temporary_repair, is_permanent_repair, \
                     cause_not_determined, changed_by_id) \
                 VALUES (?, ?, ?, ?, ?, ?, 0, 0, 0, ?)",
                [
                    input.wo_id.into(),
                    mode.into(),
                    cause.into(),
                    mechanism.into(),
                    detection.into(),
                    effect.into(),
                    actor_id.into(),
                ],
            ))
            .await?;
        }
    }

    let failure_record =
        crate::reliability::queries::recode_wo_failure_event(&txn, input.wo_id, [mode, cause, effect, mechanism])
            .await?;

    let details = json!({
        "wo_code": wo_code,
        "before": before,
        "after": after,
        "failure_record_updated": failure_record,
    })
    .to_string();
    crate::wo::audit::insert_wo_change_event(
        &txn,
        &crate::wo::audit::WoAuditInput {
            wo_id: Some(input.wo_id),
            action: AUDIT_ACTION.into(),
            actor_id: Some(actor_id),
            summary: Some("Failure coding completed after the close".into()),
            details_json: Some(details),
            requires_step_up: false,
            apply_result: "applied".into(),
        },
    )
    .await?;
    txn.commit().await?;
    Ok(PostCloseCodingSaved {
        wo_id: input.wo_id,
        wo_row_version,
    })
}

/// A coding row received from another PC under the sync exception applies only where this PC's own
/// save would ([`complete_coding`]): the work order here is a real failure and, for a row new here,
/// has no coding row yet (a second row would make readers switch rows, losing the close-out's
/// symptom and notes, and count the work order twice).
pub(crate) async fn received_completion_allowed<C: ConnectionTrait>(
    conn: &C,
    wo_sync_id: &str,
    new_row: bool,
) -> AppResult<bool> {
    let wo = conn
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            format!(
                "SELECT {} AS real_failure, \
                        (SELECT COUNT(*) FROM work_order_failure_details fd \
                          WHERE fd.work_order_id = wo.id) AS details \
                 FROM work_orders wo \
                 LEFT JOIN reference_values wot ON wot.id = wo.type_id \
                 WHERE wo.entity_sync_id = ?",
                crate::wo::types::effective_failure_sql("wo", "wot.semantic_tag"),
            ),
            [wo_sync_id.into()],
        ))
        .await?;
    let Some(wo) = wo else {
        return Ok(false);
    };
    Ok(wo.try_get::<i64>("", "real_failure")? == 1 && (!new_row || wo.try_get::<i64>("", "details")? == 0))
}

/// R7 exception of the sync re-check (`wo::closeout_sync`): a received coding row of a CLOSED work
/// order is a post-close completion when, compared with the row held here (`local`; none: a row
/// this path created), it differs only in the five coding columns. A new row must carry nothing
/// but coding (no symptom, repair kind, "cause non déterminée" or notes). `ignored` are keys that
/// change with every save.
pub(crate) fn is_coding_completion(
    local: Option<&serde_json::Map<String, serde_json::Value>>,
    row: &serde_json::Map<String, serde_json::Value>,
    ignored: &[&str],
) -> bool {
    use serde_json::Value;
    let coding = |k: &str| CODING_COLUMNS.iter().any(|(c, _, _)| same_column(k, c));
    let null = Value::Null;
    // "Cause non déterminée" keeps cause and mechanism empty, as in [`complete_coding`].
    let set = |column: &str| row.iter().any(|(k, v)| same_column(k, column) && is_set_value(v));
    if set("cause_not_determined") && (set("failure_cause_id") || set("failure_mechanism_id")) {
        return false;
    }
    match local {
        Some(local) => {
            let keys: std::collections::BTreeSet<&String> = local.keys().chain(row.keys()).collect();
            keys.into_iter()
                .filter(|k| !ignored.contains(&k.as_str()) && !coding(k))
                .all(|k| local.get(k).unwrap_or(&null) == row.get(k).unwrap_or(&null))
        }
        None => {
            let unset_value = |v: &Value| match v {
                Value::Null => true,
                Value::Number(n) => n.as_i64() == Some(0),
                Value::String(s) => s.trim().is_empty(),
                _ => false,
            };
            let unset = |column: &str| {
                row.iter()
                    .filter(|(k, _)| same_column(k, column))
                    .all(|(_, v)| unset_value(v))
            };
            [
                "symptom_id",
                "is_temporary_repair",
                "is_permanent_repair",
                "cause_not_determined",
                "notes",
            ]
            .into_iter()
            .all(unset)
        }
    }
}

/// A payload value that holds something: not null, not false or 0, not blank.
fn is_set_value(value: &serde_json::Value) -> bool {
    use serde_json::Value;
    match value {
        Value::Null => false,
        Value::Bool(b) => *b,
        Value::Number(n) => n.as_f64() != Some(0.0),
        Value::String(s) => !s.trim().is_empty(),
        _ => true,
    }
}

/// `key` (a sync payload key) names `column`: as it is, or as its reference (`symptom_id` →
/// `symptom_sync_id`, the payload form of a foreign key, `sync::row_layout`).
fn same_column(key: &str, column: &str) -> bool {
    key == column
        || column
            .strip_suffix("_id")
            .is_some_and(|base| key.strip_prefix(base) == Some("_sync_id"))
}
