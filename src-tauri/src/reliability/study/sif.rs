//! Safety instrumented function (SIF) of a study: the SIL tab of the study workspace computes it
//! with `reliability::sil` and saves it with the study (`reliability_studies.sif_json`, migration
//! 306).
//!
//! The inputs and the result computed at the save are stored together, with the save time. A
//! validated revision prints that stored result; it is never recomputed on reading, so a later
//! change of the engine cannot move a signed report (decision register, RAMS models: saving).
//! The saved SIF comes with the system model (`SystemModel::sif`), so the study report and the
//! frozen revisions carry it.

use sea_orm::{ConnectionTrait, DatabaseConnection, DbBackend, Statement, TransactionTrait};
use serde::{Deserialize, Serialize};

use crate::errors::{AppError, AppResult};
use crate::reliability::sil::{evaluate_sif, SifInput, SifResult};
use crate::reliability::study::availability::validate_workspace;
use crate::reliability::study::store::{ensure_editable, get, get_study, REVISION_DRAFT, STUDY_ACTIVE};
use crate::reliability::study::system_model::{get_system_model, SystemModel};

/// A study refusal by its `STUDY_*` code (texts under `errors` in reliability.json, as in the other study files).
fn invalid(code: &str) -> AppError {
    AppError::ValidationFailed(vec![code.to_string()])
}

/// Bump when the stored shape changes; a row of another version is not read as a SIF.
const SIF_SPEC_VERSION: u32 = 1;

/// The SIF saved with a study.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct SavedSif {
    pub input: SifInput,
    /// Result computed when the SIF was saved.
    pub result: SifResult,
    pub saved_at: String,
    /// Layout of the SIL workspace (position of each subsystem, result cards, notes), stored beside
    /// the function and opaque to the calculation. It is not part of the inputs: it never changes
    /// the result.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub workspace: Option<serde_json::Value>,
}

#[derive(Debug, Deserialize)]
struct StoredSif {
    spec_version: u32,
    #[serde(flatten)]
    saved: SavedSif,
}

#[derive(Debug, Clone, Deserialize)]
pub struct SaveStudySifInput {
    pub study_id: i64,
    /// The function to save; absent: the saved SIF is taken off the study.
    #[serde(default)]
    pub sif: Option<SifInput>,
    /// Layout of the workspace; absent: the layout already stored with the function is kept.
    #[serde(default)]
    pub workspace: Option<serde_json::Value>,
}

/// The SIF saved with a study, or `None` when there is none or the stored text is not one this
/// version reads (an unreadable row is shown as "no SIF", never as a wrong one).
pub async fn load_study_sif(db: &impl ConnectionTrait, study_id: i64) -> AppResult<Option<SavedSif>> {
    let r = db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT sif_json FROM reliability_studies WHERE id = ?",
            [study_id.into()],
        ))
        .await?
        .ok_or_else(|| AppError::NotFound {
            entity: "reliability_study".into(),
            id: study_id.to_string(),
        })?;
    let text: Option<String> = get(&r, "sif_json")?;
    Ok(text
        .and_then(|t| serde_json::from_str::<StoredSif>(&t).ok())
        .filter(|s| s.spec_version == SIF_SPEC_VERSION)
        .map(|s| s.saved))
}

fn stored_json(saved: &SavedSif) -> AppResult<String> {
    let mut value = serde_json::to_value(saved)?;
    if let Some(map) = value.as_object_mut() {
        map.insert("spec_version".into(), SIF_SPEC_VERSION.into());
    }
    Ok(value.to_string())
}

/// Computes the SIF, then stores it with the study (or takes it off) in one guarded write.
pub async fn save_study_sif(db: &DatabaseConnection, input: SaveStudySifInput) -> AppResult<SystemModel> {
    let study = get_study(db, input.study_id).await?;
    ensure_editable(&study)?;

    validate_workspace(&input.workspace)?;

    // 1. Computed and checked first: an invalid function writes nothing.
    let computed = match input.sif {
        Some(sif) => {
            let to_compute = sif.clone();
            // CPU-bound integration: off the async runtime.
            let result = tokio::task::spawn_blocking(move || evaluate_sif(&to_compute))
                .await
                .map_err(|e| AppError::Internal(anyhow::anyhow!("SIF calculation stopped: {e}")))??;
            Some((sif, result))
        }
        None => None,
    };

    // 2. The study may have been validated (here or by sync) while the calculation ran: re-read
    // inside the transaction, and the update is guarded on an active draft again.
    let txn = db.begin().await?;
    let study = get_study(&txn, study.id).await?;
    ensure_editable(&study)?;
    let stored = match computed {
        Some((sif, result)) => {
            // A save that sends no layout keeps the one already stored.
            let workspace = match input.workspace {
                Some(w) => Some(w),
                None => load_study_sif(&txn, study.id).await?.and_then(|saved| saved.workspace),
            };
            Some(stored_json(&SavedSif {
                input: sif,
                result,
                saved_at: crate::clock::now().to_rfc3339(),
                workspace,
            })?)
        }
        None => None,
    };
    let written = txn
        .execute(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "UPDATE reliability_studies SET sif_json = ?, row_version = row_version + 1, updated_at = ?
             WHERE id = ? AND status = ? AND revision_state = ?",
            [
                stored
                    .map(sea_orm::Value::from)
                    .unwrap_or_else(|| sea_orm::Value::from(None::<String>)),
                crate::clock::now().to_rfc3339().into(),
                study.id.into(),
                STUDY_ACTIVE.into(),
                REVISION_DRAFT.into(),
            ],
        ))
        .await?;
    if written.rows_affected() == 0 {
        let now = get_study(&txn, study.id).await?;
        ensure_editable(&now)?;
        return Err(invalid("STUDY_VALIDATED"));
    }
    txn.commit().await?;
    get_system_model(db, study.id).await
}
