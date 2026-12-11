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
//! The frozen report also carries what the study itself held when it was validated
//! ([`study_content`]): its own rows in their synchronised form, the same on every PC.
//! [`revision_matches_study`] compares them with the rows now, so a decision taken since, a new
//! failure on the plant, a new version of a reference list or a column added by a later version
//! does not read as a change of the study.

use sea_orm::{ConnectionTrait, DatabaseConnection, DbBackend, QueryResult, Statement, TransactionTrait};
use serde::Serialize;
use serde_json::Value;

use crate::errors::{AppError, AppResult};
use crate::reliability::study::report::{self, ReportValidation, REPORT_SCHEMA_VERSION};
use crate::reliability::study::store::{get, get_study, REVISION_DRAFT, REVISION_VALIDATED, STUDY_ACTIVE};

/// Longest validation note kept (characters).
pub const MAX_VALIDATION_NOTE: usize = 2000;

/// Largest frozen report kept, as it travels: the revision row goes whole in a sync push, where
/// the report is a string inside the row's payload, itself a string in the push body, so each quote
/// takes four bytes (about 1.5 times the JSON). The server takes a push up to 32 MB and the PC
/// batches by row count, not size: three revisions at the cap fit in one push; four can exceed it
/// until pushes are batched by size. The report holds the worksheets and, in its validation, the
/// study's rows again: a very large FMECA with long texts can reach the cap, and is refused with
/// `STUDY_REPORT_TOO_LARGE` rather than blocking the sync.
pub const MAX_REPORT_BYTES: usize = 8 * 1024 * 1024;

/// Version of [`study_content`]: a revision frozen under another version is not compared. Bump
/// when the meaning of the rows or keys it holds changes (a column added later needs no bump: only
/// the keys stored at validation are compared).
pub const CONTENT_VERSION: u32 = 1;

/// Rows a study owns: entity type, and the SQL selecting their `entity_sync_id` from the study id.
const OWNED_ROWS: [(&str, &str); 11] = [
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
    (
        "markov_models",
        "SELECT m.entity_sync_id AS s FROM markov_models m
         JOIN reliability_studies st ON st.markov_model_id = m.id WHERE st.id = ?",
    ),
    (
        "mc_models",
        "SELECT m.entity_sync_id AS s FROM mc_models m
         JOIN reliability_studies st ON st.mc_model_id = m.id WHERE st.id = ?",
    ),
];

/// Keys of a synchronised row that are not the study's analysis: timestamps and who last edited
/// (a review date is analysis), the follow-up links written when a plan or work order is raised
/// from a row (allowed on a validated study), the review flag set at start-up on placeholder rows,
/// results a diagram evaluation stores, and the status and revision header of the study.
fn outside_content(entity_type: &str, key: &str) -> bool {
    key == crate::sync::row_layout::PAYLOAD_FORMAT_KEY
        || (key.ends_with("_at") && key != "review_due_at")
        || key.starts_with("updated_by")
        || key.starts_with("linked_")
        || key == "review_required"
        || key == "result_json"
        || (entity_type == "reliability_studies" && matches!(key, "status" | "revision_no" | "revision_state"))
}

/// A real number as text with 9 significant digits (as the decision seal keeps them). A value
/// received by synchronisation can come back a unit or so in the last place off the sender's
/// (decimal parsing), and as a JSON number the frozen copy would be parsed again on each PC: as
/// rounded text it compares the same everywhere, unless the value sits on a rounding edge of the
/// ninth digit.
fn content_number(value: &mut Value) {
    match value {
        Value::Number(n) if n.as_i64().is_none() && n.as_u64().is_none() => {
            if let Some(f) = n.as_f64() {
                *value = Value::String(format!("{f:.8e}"));
            }
        }
        Value::Array(items) => items.iter_mut().for_each(content_number),
        Value::Object(map) => map.values_mut().for_each(content_number),
        _ => {}
    }
}

/// A reference value by its list and code (`DOMAIN:code`, both stored normalised): publishing a
/// new version of a list points the rows at copies with other sync ids, and that is not a change of
/// the study. `None` when the value has not reached this PC yet: the row keeps the sync id.
async fn reference_code(conn: &impl ConnectionTrait, sync_id: &str) -> AppResult<Option<String>> {
    let row = conn
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT d.code AS domain, rv.code AS code FROM reference_values rv
             JOIN reference_sets rs ON rs.id = rv.set_id
             JOIN reference_domains d ON d.id = rs.domain_id
             WHERE rv.entity_sync_id = ?",
            [sync_id.into()],
        ))
        .await?;
    match row {
        Some(r) => Ok(Some(format!(
            "{}:{}",
            get::<String>(&r, "domain")?,
            get::<String>(&r, "code")?
        ))),
        None => Ok(None),
    }
}

/// What a study owns, in the synchronised form of its rows (references as sync ids, reference
/// values as `DOMAIN:code`, real numbers as text, no local id or edit counter), so two PCs holding
/// the same study get the same value: its settings and assets, its record choices, its FMECA, RCM
/// and diagrams, by entity type and sync id. Data the study reads without owning (failure records,
/// reference lists, plant settings) and its decisions are not in it. `None` when a row cannot be
/// put in its synchronised form (a local link with no synchronised meaning, a value out of range):
/// such a row cannot leave this PC either.
pub async fn study_content(conn: &impl ConnectionTrait, study_id: i64) -> AppResult<Option<Value>> {
    use crate::sync::row_codec;
    use crate::sync::row_layout::{self, Role, Target};
    let mut content = serde_json::Map::new();
    let mut codes: std::collections::HashMap<String, Option<String>> = std::collections::HashMap::new();
    for (entity_type, sql) in OWNED_ROWS {
        let rows = conn
            .query_all(Statement::from_sql_and_values(
                DbBackend::Sqlite,
                sql,
                [study_id.into()],
            ))
            .await?;
        let layout = row_layout::layout(conn, entity_type).await?;
        let reference_keys: Vec<&str> = layout
            .columns
            .iter()
            .filter_map(|c| match &c.role {
                Role::Ref {
                    key,
                    target:
                        Target::Entity {
                            entity_type: "reference_values",
                            ..
                        },
                    ..
                } => Some(key.as_str()),
                _ => None,
            })
            .collect();
        let mut by_sync_id = serde_json::Map::new();
        for r in &rows {
            let sync_id: String = get(r, "s")?;
            let locator = row_codec::RowLocator::Identity(sync_id.clone());
            // Only the row's own encoding is a refusal of the content; any other error is one.
            let row = match row_codec::load_row_payload(conn, &layout, &locator).await {
                Ok(Some(row)) => row,
                Ok(None) => continue,
                Err(AppError::SyncError(_)) => return Ok(None),
                Err(e) => return Err(e),
            };
            let mut payload = row.payload;
            payload.retain(|k, _| !outside_content(entity_type, k));
            for key in &reference_keys {
                let Some(target) = payload.get(*key).and_then(Value::as_str).map(str::to_string) else {
                    continue;
                };
                let code = match codes.get(&target) {
                    Some(c) => c.clone(),
                    None => {
                        let c = reference_code(conn, &target).await?;
                        codes.insert(target.clone(), c.clone());
                        c
                    }
                };
                if let Some(code) = code {
                    payload.insert((*key).to_string(), Value::String(code));
                }
            }
            let mut payload = Value::Object(payload);
            content_number(&mut payload);
            by_sync_id.insert(sync_id, payload);
        }
        content.insert(entity_type.to_string(), Value::Object(by_sync_id));
    }
    Ok(Some(Value::Object(content)))
}

/// Whether the study content now differs from what a revision froze: a row added or removed, or
/// a key stored at validation that now holds another value. Keys that only one side has (a column
/// added or dropped by a later version) are not compared.
#[must_use]
pub fn content_changed(frozen: &Value, now: &Value) -> bool {
    let (Some(frozen), Some(now)) = (frozen.as_object(), now.as_object()) else {
        return frozen != now;
    };
    let empty = serde_json::Map::new();
    let tables: std::collections::BTreeSet<&String> = frozen.keys().chain(now.keys()).collect();
    tables.into_iter().any(|table| {
        let then_rows = frozen.get(table).and_then(Value::as_object).unwrap_or(&empty);
        let now_rows = now.get(table).and_then(Value::as_object).unwrap_or(&empty);
        then_rows.len() != now_rows.len()
            || then_rows.iter().any(|(sync_id, then_row)| match now_rows.get(sync_id) {
                None => true,
                Some(now_row) => match (then_row.as_object(), now_row.as_object()) {
                    (Some(a), Some(b)) => a.iter().any(|(k, v)| b.get(k).is_some_and(|w| w != v)),
                    _ => then_row != now_row,
                },
            })
    })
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

/// Bytes the frozen report takes in a sync push: escaped once as a string in the row's payload,
/// and again as the payload string in the push body.
fn pushed_len(report_json: &str) -> AppResult<usize> {
    Ok(serde_json::to_string(&serde_json::to_string(report_json)?)?.len())
}

/// Validates the draft revision of a study: freezes its report and refuses edits until the next
/// revision is opened. `STUDY_STALE` when the study changed since it was read, `STUDY_ARCHIVED`,
/// `STUDY_NOT_DRAFT` when the revision is already validated, `STUDY_CONTENT_UNREADABLE` when a row
/// of the study cannot be put in its synchronised form, `STUDY_REPORT_TOO_LARGE` above
/// [`MAX_REPORT_BYTES`].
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

    let content = study_content(db, study_id)
        .await?
        .ok_or_else(|| invalid("STUDY_CONTENT_UNREADABLE"))?;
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
        content: content.clone(),
    });
    let (report_json, report_sha256) = report::freeze(&frozen)?;
    if pushed_len(&report_json)? > MAX_REPORT_BYTES {
        return Err(invalid("STUDY_REPORT_TOO_LARGE"));
    }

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
    if res.rows_affected() == 0 || study_content(&txn, study_id).await?.as_ref() != Some(&content) {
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

/// Whether the study still holds what this revision froze: its content now ([`study_content`])
/// against the content stored in the frozen report ([`content_changed`]). A decision, a new
/// failure on the plant or a new version of a reference list is not a change of the study. `None`
/// when it cannot be told: the study has moved to another revision, the stored report no longer
/// has its digest, it was frozen under another [`CONTENT_VERSION`], or a row of the study cannot be
/// put in its synchronised form. A validated study can still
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
    let Some(content) = validation.and_then(|v| v.get("content")) else {
        return Ok(None);
    };
    if version != Some(u64::from(CONTENT_VERSION)) {
        return Ok(None);
    }
    // The stored content went through the frozen form with the rest of the report: so does this.
    let Some(mut now) = study_content(db, study.id).await? else {
        return Ok(None);
    };
    report::strip_local(&mut now);
    Ok(Some(!content_changed(content, &now)))
}

#[cfg(test)]
mod content_tests {
    use super::{content_changed, content_number};
    use serde_json::json;

    #[test]
    fn real_numbers_compare_as_text_with_nine_digits() {
        // One bit apart, as a received value can be: the same text.
        let a = 0.1_f64 + 0.2;
        let b = f64::from_bits(a.to_bits() + 1);
        let (mut x, mut y) = (json!({ "rate": a, "n": 3 }), json!({ "rate": b, "n": 3 }));
        content_number(&mut x);
        content_number(&mut y);
        assert_eq!(x, y);
        assert_eq!(x, json!({ "rate": "3.00000000e-1", "n": 3 }));
    }

    #[test]
    fn only_rows_and_keys_frozen_are_compared() {
        let frozen = json!({
            "fmeca_items": { "s1": { "severity": 8, "failure_mode_sync_id": "MODES:WEAR" } },
            "rcm_decisions": {}
        });
        // A column added by a later version, and a table the frozen copy did not know.
        let later = json!({
            "fmeca_items": { "s1": { "severity": 8, "failure_mode_sync_id": "MODES:WEAR", "new_column": 0 } },
            "rcm_decisions": {},
            "new_table": {}
        });
        assert!(!content_changed(&frozen, &later));
        let edited = json!({ "fmeca_items": { "s1": { "severity": 9, "failure_mode_sync_id": "MODES:WEAR" } } });
        assert!(content_changed(&frozen, &edited));
        let added = json!({ "fmeca_items": { "s1": { "severity": 8 }, "s2": { "severity": 4 } } });
        assert!(content_changed(&frozen, &added));
        let replaced = json!({ "fmeca_items": { "s9": { "severity": 8 } } });
        assert!(content_changed(&frozen, &replaced));
        let new_rows = json!({ "fmeca_items": { "s1": { "severity": 8 } }, "new_table": { "x": {} } });
        assert!(
            content_changed(&frozen, &new_rows),
            "a row in a table the frozen copy had not"
        );
    }
}

#[cfg(test)]
mod float_tests {
    use super::content_number;
    use serde_json::{json, Value};

    fn text(f: f64) -> Value {
        let mut v = json!(f);
        content_number(&mut v);
        v
    }

    /// A real received a unit in the last place off the sender's value still compares equal, and a
    /// change at the ninth digit is a change.
    #[test]
    fn a_real_a_unit_off_in_the_last_place_keeps_the_same_content() {
        for f in [0.1_f64, 2.1, 1234.5678, 3.3e-7, 87.6, 0.95, 1.0 / 3.0, 720.0 / 7.0] {
            let up = f64::from_bits(f.to_bits() + 1);
            let down = f64::from_bits(f.to_bits() - 1);
            assert_eq!(text(f), text(up), "{f}");
            assert_eq!(text(f), text(down), "{f}");
        }
        assert_ne!(text(1234.5678), text(1234.5679));
        assert_eq!(text(2.1), json!("2.10000000e0"));
    }

    /// Each quote of the report takes four bytes in the push: `"` → `\"` → `\\\"`.
    #[test]
    fn pushed_length_counts_both_escapes() {
        assert_eq!(
            super::pushed_len(r#"{"a":1}"#).expect("len"),
            r#""\"{\\\"a\\\":1}\"""#.len()
        );
        assert_eq!(super::pushed_len("ab").expect("len"), 8);
    }
}
