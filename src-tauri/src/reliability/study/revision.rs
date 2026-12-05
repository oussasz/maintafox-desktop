//! Validated revisions of a study (RAMS G1, migration 302).
//!
//! Validating a draft study freezes its report: the report as it stands
//! ([`report::study_report`]), with the study header showing the validated state and who
//! validated it, is stored as JSON with its SHA-256 in `reliability_study_revisions` (synced,
//! append-only), and the study becomes `validated` (edits refused until a person opens the next
//! revision, [`store::open_next_revision`]). Every validated revision is kept, so the report signed
//! for an earlier revision can still be printed byte for byte; reading one checks the stored JSON
//! against its digest.
//!
//! The frozen report also carries a fingerprint of what the study itself held when it was
//! validated ([`study_content_digest`]): its own rows in their synchronised form, the same on every
//! PC. [`revision_matches_study`] compares it with the rows now, so a decision taken since, a new
//! failure on the plant or a new reference value does not read as a change of the study.

use sea_orm::{ConnectionTrait, DatabaseConnection, DbBackend, QueryResult, Statement, TransactionTrait};
use serde::Serialize;
use serde_json::Value;

use crate::errors::{AppError, AppResult};
use crate::reliability::study::report::{self, ReportValidation, REPORT_SCHEMA_VERSION};
use crate::reliability::study::store::{get, get_study, REVISION_DRAFT, REVISION_VALIDATED, STUDY_ACTIVE};

/// Longest validation note kept (characters).
pub const MAX_VALIDATION_NOTE: usize = 2000;

/// Version of [`study_content_digest`]: a revision fingerprinted under another version is not
/// compared. Bump when the rows or keys it covers change.
pub const CONTENT_VERSION: u32 = 1;

/// Rows a study owns: entity type, and the SQL selecting their `entity_sync_id` from the study id.
const OWNED_ROWS: [(&str, &str); 9] = [
    (
        "reliability_studies",
        "SELECT entity_sync_id AS s FROM reliability_studies WHERE id = ?",
    ),
    (
        "reliability_study_assets",
        "SELECT entity_sync_id AS s FROM reliability_study_assets WHERE study_id = ?",
    ),
    (
        "reliability_study_record_events",
        "SELECT entity_sync_id AS s FROM reliability_study_record_events WHERE study_id = ?",
    ),
    (
        "fmeca_analyses",
        "SELECT m.entity_sync_id AS s FROM fmeca_analyses m
         JOIN reliability_studies st ON st.fmeca_analysis_id = m.id WHERE st.id = ?",
    ),
    (
        "fmeca_items",
        "SELECT i.entity_sync_id AS s FROM fmeca_items i
         JOIN reliability_studies st ON st.fmeca_analysis_id = i.analysis_id WHERE st.id = ?",
    ),
    (
        "rcm_studies",
        "SELECT m.entity_sync_id AS s FROM rcm_studies m
         JOIN reliability_studies st ON st.rcm_study_id = m.id WHERE st.id = ?",
    ),
    (
        "rcm_decisions",
        "SELECT d.entity_sync_id AS s FROM rcm_decisions d
         JOIN reliability_studies st ON st.rcm_study_id = d.study_id WHERE st.id = ?",
    ),
    (
        "rbd_models",
        "SELECT m.entity_sync_id AS s FROM rbd_models m
         JOIN reliability_studies st ON st.rbd_model_id = m.id WHERE st.id = ?",
    ),
    (
        "fta_models",
        "SELECT m.entity_sync_id AS s FROM fta_models m
         JOIN reliability_studies st ON st.fta_model_id = m.id WHERE st.id = ?",
    ),
];

/// Keys of a synchronised row that are not the study's analysis: timestamps and who last edited,
/// the follow-up links written when a plan or work order is raised from a row (allowed on a
/// validated study), the review flag set at start-up on placeholder rows, results a diagram
/// evaluation stores, and the status and revision header of the study.
fn outside_content(entity_type: &str, key: &str) -> bool {
    key == crate::sync::row_layout::PAYLOAD_FORMAT_KEY
        || key.ends_with("_at")
        || key.starts_with("updated_by")
        || key.starts_with("linked_")
        || key == "review_required"
        || key == "result_json"
        || (entity_type == "reliability_studies" && matches!(key, "status" | "revision_no" | "revision_state"))
}

/// SHA-256 of what a study owns, in the synchronised form of its rows (references as sync ids,
/// no local id or edit counter), so two PCs holding the same study get the same value: its
/// settings and assets, its record choices, its FMECA, RCM and diagrams. Data the study reads
/// without owning (failure records, reference lists, plant settings) and its decisions are not in
/// it.
pub async fn study_content_digest(conn: &impl ConnectionTrait, study_id: i64) -> AppResult<String> {
    use crate::sync::{row_codec, row_layout};
    let mut content = serde_json::Map::new();
    for (entity_type, sql) in OWNED_ROWS {
        let rows = conn
            .query_all(Statement::from_sql_and_values(
                DbBackend::Sqlite,
                sql,
                [study_id.into()],
            ))
            .await?;
        let layout = row_layout::layout(conn, entity_type).await?;
        let mut items: Vec<(String, Value)> = Vec::with_capacity(rows.len());
        for r in &rows {
            let sync_id: String = get(r, "s")?;
            let locator = row_codec::RowLocator::Identity(sync_id.clone());
            let Some(row) = row_codec::load_row_payload(conn, &layout, &locator).await? else {
                continue;
            };
            let mut payload = row.payload;
            payload.retain(|k, _| !outside_content(entity_type, k));
            payload.insert("entity_sync_id".into(), Value::String(sync_id.clone()));
            items.push((sync_id, Value::Object(payload)));
        }
        items.sort_by(|a, b| a.0.cmp(&b.0));
        content.insert(
            entity_type.to_string(),
            Value::Array(items.into_iter().map(|(_, v)| v).collect()),
        );
    }
    Ok(report::digest_of(&report::canonical_json(&Value::Object(content))))
}

/// A validated revision, without its report.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct StudyRevision {
    pub id: i64,
    pub study_id: i64,
    pub revision_no: i64,
    pub report_schema_version: i64,
    pub report_sha256: String,
    /// The stored report still has the digest recorded at validation; `None` in lists, which do
    /// not load the reports.
    pub digest_ok: Option<bool>,
    pub validated_by_id: Option<i64>,
    pub validated_by_name: Option<String>,
    pub validated_at: String,
    pub validation_note: String,
}

/// A validated revision with its frozen report (`report::frozen_value` of the study report).
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct StudyRevisionReport {
    pub revision: StudyRevision,
    pub report_json: String,
}

fn invalid(code: &str) -> AppError {
    AppError::ValidationFailed(vec![code.to_string()])
}

const REVISION_COLS: &str = "r.id, r.study_id, r.revision_no, r.report_schema_version, r.report_sha256,
        r.validated_by_id, COALESCE(u.display_name, u.username) AS validated_by_name,
        r.validated_at, r.validation_note";
const REVISION_FROM: &str = "FROM reliability_study_revisions r LEFT JOIN user_accounts u ON u.id = r.validated_by_id";

fn map_revision(row: &QueryResult, report_json: Option<&str>) -> AppResult<StudyRevision> {
    let report_sha256: String = get(row, "report_sha256")?;
    Ok(StudyRevision {
        id: get(row, "id")?,
        study_id: get(row, "study_id")?,
        revision_no: get(row, "revision_no")?,
        report_schema_version: get(row, "report_schema_version")?,
        digest_ok: report_json.map(|json| report::digest_of(json).eq_ignore_ascii_case(&report_sha256)),
        report_sha256,
        validated_by_id: get(row, "validated_by_id")?,
        validated_by_name: get(row, "validated_by_name")?,
        validated_at: get(row, "validated_at")?,
        validation_note: get(row, "validation_note")?,
    })
}

async fn user_name(db: &impl ConnectionTrait, user_id: i64) -> AppResult<Option<String>> {
    let row = db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT COALESCE(display_name, username) AS name FROM user_accounts WHERE id = ?",
            [user_id.into()],
        ))
        .await?;
    match row {
        Some(r) => get(&r, "name"),
        None => Ok(None),
    }
}

/// Validates the draft revision of a study: freezes its report and refuses edits until the next
/// revision is opened. `STUDY_STALE` when the study changed since it was read, `STUDY_ARCHIVED`,
/// `STUDY_NOT_DRAFT` when the revision is already validated.
pub async fn validate_study(
    db: &DatabaseConnection,
    study_id: i64,
    expected_row_version: i64,
    note: Option<&str>,
    actor_id: i64,
) -> AppResult<StudyRevision> {
    let study = get_study(db, study_id).await?;
    if study.row_version != expected_row_version {
        return Err(invalid("STUDY_STALE"));
    }
    if study.status != STUDY_ACTIVE {
        return Err(invalid("STUDY_ARCHIVED"));
    }
    if study.revision_state != REVISION_DRAFT {
        return Err(invalid("STUDY_NOT_DRAFT"));
    }
    let note = note.map(str::trim).unwrap_or_default().to_string();
    if note.chars().count() > MAX_VALIDATION_NOTE {
        return Err(invalid("STUDY_VALIDATION_NOTE_TOO_LONG"));
    }
    let validated_at = crate::clock::now().to_rfc3339();
    let validated_by_name = user_name(db, actor_id).await?;

    let content_sha256 = study_content_digest(db, study_id).await?;
    let mut frozen = report::study_report(db, study_id).await?;
    // The frozen header is the study as validated, not the draft it was a moment before.
    frozen.study.revision_state = REVISION_VALIDATED.to_string();
    frozen.study.editable = false;
    frozen.study.updated_at.clone_from(&validated_at);
    frozen.validation = Some(ReportValidation {
        revision_no: study.revision_no,
        validated_by_name: validated_by_name.clone(),
        validated_at: validated_at.clone(),
        note: note.clone(),
        content_version: CONTENT_VERSION,
        content_sha256: content_sha256.clone(),
    });
    let (report_json, report_sha256) = report::freeze(&frozen)?;

    let sync_id = crate::sync::identity::new_entity_sync_id();
    let txn = db.begin().await?;
    // Guarded by the row version read above: a change made while the report was built is not
    // validated under it.
    let res = txn
        .execute(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "UPDATE reliability_studies SET revision_state = ?, row_version = row_version + 1, updated_at = ?
             WHERE id = ? AND row_version = ? AND revision_state = ? AND status = ?",
            [
                REVISION_VALIDATED.into(),
                validated_at.clone().into(),
                study_id.into(),
                expected_row_version.into(),
                REVISION_DRAFT.into(),
                STUDY_ACTIVE.into(),
            ],
        ))
        .await?;
    // An FMECA row, RCM answer or diagram saved while the report was built does not change the
    // study's row version: the content is fingerprinted again, and a change refuses the validation.
    if res.rows_affected() == 0 || study_content_digest(&txn, study_id).await? != content_sha256 {
        txn.rollback().await?;
        return Err(invalid("STUDY_STALE"));
    }
    txn.execute(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        "INSERT INTO reliability_study_revisions (entity_sync_id, study_id, revision_no, report_schema_version,
            report_json, report_sha256, validated_by_id, validated_at, validation_note, row_version, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)",
        [
            sync_id.clone().into(),
            study_id.into(),
            study.revision_no.into(),
            i64::from(REPORT_SCHEMA_VERSION).into(),
            report_json.into(),
            report_sha256.clone().into(),
            actor_id.into(),
            validated_at.clone().into(),
            note.clone().into(),
            validated_at.clone().into(),
        ],
    ))
    .await?;
    let id: i64 = get(
        &txn.query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT id FROM reliability_study_revisions WHERE entity_sync_id = ?",
            [sync_id.into()],
        ))
        .await?
        .ok_or_else(|| AppError::SyncError("reliability study revision not stored".into()))?,
        "id",
    )?;
    txn.commit().await?;
    Ok(StudyRevision {
        id,
        study_id,
        revision_no: study.revision_no,
        report_schema_version: i64::from(REPORT_SCHEMA_VERSION),
        report_sha256,
        digest_ok: Some(true),
        validated_by_id: Some(actor_id),
        validated_by_name,
        validated_at,
        validation_note: note,
    })
}

/// Validated revisions of a study, latest first (two rows with the same number come from two PCs
/// validating the same draft before they synchronised; both are listed).
pub async fn list_revisions(db: &DatabaseConnection, study_id: i64) -> AppResult<Vec<StudyRevision>> {
    get_study(db, study_id).await?;
    let rows = db
        .query_all(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            format!(
                "SELECT {REVISION_COLS} {REVISION_FROM} WHERE r.study_id = ?
                 ORDER BY r.revision_no DESC, r.validated_at DESC, r.id DESC"
            ),
            [study_id.into()],
        ))
        .await?;
    rows.iter().map(|r| map_revision(r, None)).collect()
}

/// One validated revision with its frozen report.
pub async fn get_revision(db: &DatabaseConnection, revision_id: i64) -> AppResult<StudyRevisionReport> {
    let row = db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            format!("SELECT {REVISION_COLS}, r.report_json {REVISION_FROM} WHERE r.id = ?"),
            [revision_id.into()],
        ))
        .await?
        .ok_or_else(|| AppError::NotFound {
            entity: "reliability_study_revision".into(),
            id: revision_id.to_string(),
        })?;
    let report_json: String = get(&row, "report_json")?;
    Ok(StudyRevisionReport {
        revision: map_revision(&row, Some(&report_json))?,
        report_json,
    })
}

/// Whether the study still holds what this revision froze: its fingerprint now
/// ([`study_content_digest`]) against the one stored in the frozen report. A decision, a new
/// failure on the plant or a new reference value is not a change of the study. `None` when it
/// cannot be told: the study has moved to another revision, the stored report no longer has its
/// digest, or it was fingerprinted under another [`CONTENT_VERSION`]. A validated study can still
/// change by synchronisation from a PC that has not upgraded: this is how a screen tells it.
pub async fn revision_matches_study(db: &DatabaseConnection, revision_id: i64) -> AppResult<Option<bool>> {
    let stored = get_revision(db, revision_id).await?;
    let study = get_study(db, stored.revision.study_id).await?;
    if study.revision_no != stored.revision.revision_no || stored.revision.digest_ok != Some(true) {
        return Ok(None);
    }
    let frozen: Value = serde_json::from_str(&stored.report_json)?;
    let validation = frozen.get("validation");
    let version = validation
        .and_then(|v| v.get("content_version"))
        .and_then(Value::as_u64);
    let Some(fingerprint) = validation.and_then(|v| v.get("content_sha256")).and_then(Value::as_str) else {
        return Ok(None);
    };
    if version != Some(u64::from(CONTENT_VERSION)) {
        return Ok(None);
    }
    Ok(Some(study_content_digest(db, study.id).await? == fingerprint))
}
