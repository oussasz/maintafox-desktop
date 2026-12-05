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
//! (structs serialise in field order, lists are ordered, the goodness-of-fit bootstrap has a
//! fixed seed), so its SHA-256 identifies the frozen content of a revision.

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

/// A section the data could not support, with the refusal codes of the calculation.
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

/// Who validated the revision a frozen report belongs to (names, not ids: the report is printed).
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct ReportValidation {
    pub revision_no: i64,
    pub validated_by_name: Option<String>,
    pub validated_at: String,
    pub note: String,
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
    let system = section(SECTION_SYSTEM, system_report(db, &study).await, &mut refusals)?;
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

/// JSON of a report and its SHA-256 (lower-case hex), as frozen in a validated revision.
pub fn freeze(report: &StudyReport) -> AppResult<(String, String)> {
    let json = serde_json::to_string(report)?;
    let digest = hex::encode(Sha256::digest(json.as_bytes()));
    Ok((json, digest))
}

/// SHA-256 of frozen report JSON, to check a stored revision against its recorded digest.
#[must_use]
pub fn digest_of(json: &str) -> String {
    hex::encode(Sha256::digest(json.as_bytes()))
}
