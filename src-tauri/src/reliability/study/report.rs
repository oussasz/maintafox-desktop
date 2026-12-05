//! Report model of a study (RAMS G2): everything the printed study report shows, computed here so
//! a validated revision freezes the same content the screen showed (G1) and the report can be
//! printed again byte for byte.
//!
//! Every section of the study record is included, whatever the method the study was created in:
//! a section with nothing in it comes out empty (a life analysis without failures has no fit),
//! and a section whose calculation refuses is listed in `refusals` with the refusal codes the
//! screen shows, instead of failing the whole report. Labels only for people: internal ids in the
//! model are for the program, the report renders the codes and names next to them.
//!
//! The JSON of [`StudyReport`] is deterministic for the same data apart from `generated_at`
//! (lists are ordered, the goodness-of-fit bootstrap has a fixed seed). The frozen form of a
//! validated revision ([`frozen_value`]) is stored in a synchronised row, so no database id of
//! this PC is left in it as a number another PC could take for one of its own: an id (`id`, `*_id`,
//! `*_ids` holding numbers) becomes the text `#n`, so equal ids stay equal within the report (a plan
//! and the selected plan, a proposer and the person who decided, a diagram block and its asset, an
//! FMECA row and its RCM decision), `record_key` and the local `row_version` are taken out, the
//! labels and codes next to them stay, and every `editable` flag is false. Its text has sorted keys
//! ([`canonical_json`]), so its SHA-256 identifies the content of a revision.

use sea_orm::DatabaseConnection;
use serde::Serialize;
use sha2::{Digest, Sha256};

use crate::errors::{AppError, AppResult};
use crate::reliability::study::analysis::{life_analysis, life_diagnostics};
use crate::reliability::study::decisions::list_decisions;
use crate::reliability::study::domain::{
    LifeAnalysis, LifeAnalysisRequest, LifeDiagnostics, ReliabilityStudy, StudyDecision,
};
use crate::reliability::study::fmeca::{self, FmecaWorksheet};
use crate::reliability::study::rcm::{self, RcmWorksheet};
use crate::reliability::study::store::get_study;
use crate::reliability::study::system_model::{
    evaluate_ft_spec, evaluate_rbd_spec, get_system_model, load_source_data, FtResult, RbdResult, SystemModel,
};

/// Bump when the shape of the report changes, so a frozen revision says which shape it holds.
pub const REPORT_SCHEMA_VERSION: u32 = 1;

pub const SECTION_LIFE: &str = "life";
pub const SECTION_DIAGNOSTICS: &str = "diagnostics";
pub const SECTION_FMECA: &str = "fmeca";
pub const SECTION_RCM: &str = "rcm";
pub const SECTION_SYSTEM: &str = "system";

/// A section the data could not support, with the refusal codes of the calculation. The system
/// section refused only for reasons already listed under life has no code of its own (empty).
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct SectionRefusal {
    pub section: &'static str,
    pub codes: Vec<String>,
}

/// System model of the study with the evaluation of its saved diagrams over the mission time.
#[derive(Debug, Clone, Serialize)]
pub struct SystemReport {
    pub model: SystemModel,
    pub rbd_result: Option<RbdResult>,
    pub ft_result: Option<FtResult>,
}

/// Who validated the revision a frozen report belongs to (names, not ids: the report is printed),
/// and what the study held then (`revision::study_content`).
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct ReportValidation {
    pub revision_no: i64,
    pub validated_by_name: Option<String>,
    pub validated_at: String,
    pub note: String,
    /// Version of the content below (`revision::CONTENT_VERSION`).
    pub content_version: u32,
    /// The study's own rows in their synchronised form when it was validated, by entity type and
    /// sync id: references are sync ids or reference codes; a diagram's text is kept as the PC that
    /// drew it stored it, as it travels in its synchronised row.
    pub content: serde_json::Value,
}

#[derive(Debug, Clone, Serialize)]
pub struct StudyReport {
    pub schema_version: u32,
    pub generated_at: String,
    /// Settings and header of the study (title, period, equipment, mode, time basis, costs,
    /// revision and validation state).
    pub study: ReliabilityStudy,
    pub life: Option<LifeAnalysis>,
    pub diagnostics: Option<LifeDiagnostics>,
    pub fmeca: Option<FmecaWorksheet>,
    pub rcm: Option<RcmWorksheet>,
    pub system: Option<SystemReport>,
    pub decisions: Vec<StudyDecision>,
    pub refusals: Vec<SectionRefusal>,
    /// Set in the report frozen at validation (`revision::validate_study`); `None` on the report
    /// of the study as it stands.
    pub validation: Option<ReportValidation>,
}

/// A refusal of the calculation becomes a refusal of the section; any other error stops the report.
fn section<T>(section: &'static str, result: AppResult<T>, refusals: &mut Vec<SectionRefusal>) -> AppResult<Option<T>> {
    match result {
        Ok(v) => Ok(Some(v)),
        Err(AppError::ValidationFailed(codes)) => {
            refusals.push(SectionRefusal { section, codes });
            Ok(None)
        }
        Err(e) => Err(e),
    }
}

async fn system_report(db: &DatabaseConnection, study: &ReliabilityStudy) -> AppResult<SystemReport> {
    let model = get_system_model(db, study.id).await?;
    let mission = model.mission_hours;
    let (rbd_result, ft_result) = match (mission, model.rbd.is_some() || model.fta.is_some()) {
        (Some(mission), true) => {
            let (data, _) = load_source_data(db, study).await?;
            (
                model.rbd.as_ref().map(|m| evaluate_rbd_spec(&m.spec, &data, mission)),
                model.fta.as_ref().map(|m| evaluate_ft_spec(&m.spec, &data, mission)),
            )
        }
        _ => (None, None),
    };
    Ok(SystemReport {
        model,
        rbd_result,
        ft_result,
    })
}

/// The report of a study as it stands now.
pub async fn study_report(db: &DatabaseConnection, study_id: i64) -> AppResult<StudyReport> {
    let study = get_study(db, study_id).await?;
    let mut refusals = Vec::new();
    let life = section(
        SECTION_LIFE,
        life_analysis(
            db,
            LifeAnalysisRequest {
                study_id,
                ..LifeAnalysisRequest::default()
            },
        )
        .await
        .map(|(a, _)| a),
        &mut refusals,
    )?;
    // The diagnostics refuse for the same reasons as the analysis: not listed twice.
    let diagnostics = match life {
        Some(_) => section(SECTION_DIAGNOSTICS, life_diagnostics(db, study_id).await, &mut refusals)?,
        None => None,
    };
    let fmeca = section(SECTION_FMECA, fmeca::get_worksheet(db, study_id).await, &mut refusals)?;
    let rcm = section(SECTION_RCM, rcm::get_worksheet(db, study_id).await, &mut refusals)?;
    let mut system_refusals = Vec::new();
    let system = section(SECTION_SYSTEM, system_report(db, &study).await, &mut system_refusals)?;
    // The system model reads the life analysis again: its refusal is listed once, under life.
    let life_codes: Vec<String> = refusals
        .iter()
        .filter(|r| r.section == SECTION_LIFE)
        .flat_map(|r| r.codes.clone())
        .collect();
    // Refused only for the life reasons: still listed, with no code of its own, so the section
    // does not vanish from the report.
    for mut r in system_refusals {
        r.codes.retain(|c| !life_codes.contains(c));
        refusals.push(r);
    }
    let decisions = list_decisions(db, study_id).await?;
    Ok(StudyReport {
        schema_version: REPORT_SCHEMA_VERSION,
        generated_at: crate::clock::now().to_rfc3339(),
        study,
        life,
        diagnostics,
        fmeca,
        rcm,
        system,
        decisions,
        refusals,
        validation: None,
    })
}

/// A key holding a database id of this PC (a number, or a list of numbers).
fn is_local_id(key: &str, value: &serde_json::Value) -> bool {
    use serde_json::Value;
    let numeric = match value {
        Value::Number(_) => true,
        Value::Array(items) => !items.is_empty() && items.iter().all(Value::is_number),
        _ => false,
    };
    numeric && (key == "id" || key.ends_with("_id") || key.ends_with("_ids"))
}

/// A local id as the text `#n`: still equal to the same id elsewhere in the report, never a number.
fn id_token(value: &serde_json::Value) -> serde_json::Value {
    use serde_json::Value;
    match value {
        Value::Array(items) => Value::Array(items.iter().map(id_token).collect()),
        other => Value::String(format!("#{other}")),
    }
}

/// Turns local ids into tokens, drops `record_key` and `row_version`, sets every `editable` to
/// false (the frozen form, see the module documentation).
pub(crate) fn strip_local(value: &mut serde_json::Value) {
    use serde_json::Value;
    match value {
        Value::Object(map) => {
            map.retain(|k, _| k != "record_key" && k != "row_version");
            for (k, v) in map.iter_mut() {
                if is_local_id(k, v) {
                    *v = id_token(v);
                } else if k == "editable" {
                    *v = Value::Bool(false);
                } else {
                    strip_local(v);
                }
            }
        }
        Value::Array(items) => items.iter_mut().for_each(strip_local),
        _ => {}
    }
}

/// The report as frozen in a validated revision: no local id as a number, nothing editable (see
/// the module documentation). Diagram node ids are text in the diagram, not database ids, and stay.
pub fn frozen_value(report: &StudyReport) -> AppResult<serde_json::Value> {
    let mut value = serde_json::to_value(report)?;
    strip_local(&mut value);
    Ok(value)
}

/// JSON text with the keys of every object sorted, whatever map order serde_json was built with.
#[must_use]
pub fn canonical_json(value: &serde_json::Value) -> String {
    use serde_json::Value;
    match value {
        Value::Object(map) => {
            let mut keys: Vec<&String> = map.keys().collect();
            keys.sort();
            let parts: Vec<String> = keys
                .into_iter()
                .map(|k| format!("{}:{}", Value::String(k.clone()), canonical_json(&map[k])))
                .collect();
            format!("{{{}}}", parts.join(","))
        }
        Value::Array(items) => format!("[{}]", items.iter().map(canonical_json).collect::<Vec<_>>().join(",")),
        other => other.to_string(),
    }
}

/// JSON of the frozen report and its SHA-256 (lower-case hex), as stored in a validated revision.
pub fn freeze(report: &StudyReport) -> AppResult<(String, String)> {
    let json = canonical_json(&frozen_value(report)?);
    let digest = digest_of(&json);
    Ok((json, digest))
}

/// SHA-256 of frozen report JSON, to check a stored revision against its recorded digest.
#[must_use]
pub fn digest_of(json: &str) -> String {
    hex::encode(Sha256::digest(json.as_bytes()))
}

#[cfg(test)]
mod frozen_tests {
    use super::strip_local;
    use serde_json::json;

    #[test]
    fn frozen_form_turns_local_ids_into_tokens_and_keeps_labels_and_diagram_ids() {
        let mut v = json!({
            "id": 7,
            "row_version": 3,
            "title": "Pompes P-101",
            "editable": true,
            "pm_plan_id": 4,
            "selected_pm_plan_id": 4,
            "assets": [{ "equipment_id": 12, "asset_code": "P-101" }],
            "entity_sync_id": "abc",
            "linked_sync_id": "def",
            "proposed_by_id": null,
            "record_key": "f:44",
            "member_ids": [1, 2],
            "rbd": {
                "spec": { "nodes": [{ "id": "b1", "source": { "equipment_id": 12 } }], "edges": [] },
                "editable": true
            }
        });
        strip_local(&mut v);
        assert_eq!(
            v,
            json!({
                "id": "#7",
                "title": "Pompes P-101",
                "editable": false,
                "pm_plan_id": "#4",
                "selected_pm_plan_id": "#4",
                "assets": [{ "equipment_id": "#12", "asset_code": "P-101" }],
                "entity_sync_id": "abc",
                "linked_sync_id": "def",
                "proposed_by_id": null,
                "member_ids": ["#1", "#2"],
                "rbd": {
                    "spec": { "nodes": [{ "id": "b1", "source": { "equipment_id": "#12" } }], "edges": [] },
                    "editable": false
                }
            })
        );
    }

    #[test]
    fn canonical_json_sorts_keys_at_every_level() {
        let v = json!({ "b": 1, "a": { "d": [ { "z": 1, "y": 2.5 } ], "c": "x\"" } });
        assert_eq!(
            super::canonical_json(&v),
            r#"{"a":{"c":"x\"","d":[{"y":2.5,"z":1}]},"b":1}"#
        );
    }
}
