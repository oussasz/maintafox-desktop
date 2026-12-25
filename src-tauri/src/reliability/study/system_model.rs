//! Study step 5 — system model: a reliability block diagram (series / parallel / k-out-of-n)
//! and a fault tree (AND / OR / k-out-of-n / inhibit gates, with common-cause groups) whose block
//! and event values come from the study: the fitted life, an equipment's recorded MTBF, or a value
//! typed by the analyst. Nothing is fixed.
//!
//! - RBD: system reliability over the mission time, reliability of every sub-structure, and per
//!   block the Birnbaum importance `I_B = R_s(R_i = 1) − R_s(R_i = 0)` and the criticality
//!   importance `I_C = I_B · (1 − R_i) / (1 − R_s)` (share of the system unreliability).
//! - FTA: top-event probability and minimal cut sets from `fta_rbd_eta::fta_eval` (reused), and
//!   per basic event the Birnbaum importance, Fussell–Vesely `1 − P(top | p_i = 0) / P(top)` and
//!   the risk achievement worth `P(top | p_i = 1) / P(top)`. A common-cause group (β-factor or
//!   MGL, `fta_eval`) splits each member into its independent failure, whose importance the member
//!   row gives, and common-cause events failing several members, listed as events of their own.
//!
//! Evaluation reads data only; saving writes the model to `rbd_models` / `fta_models` (graph in
//! the existing format with resolved values, plus the study specification) and links it to the
//! study.

use std::collections::{HashMap, HashSet};

use sea_orm::{ConnectionTrait, DatabaseConnection, DbBackend, Statement};
use serde::{Deserialize, Serialize};

use crate::errors::{AppError, AppResult};
use crate::reliability::fta_rbd_eta::domain::{
    CreateFtaModelInput, CreateRbdModelInput, UpdateFtaModelInput, UpdateRbdModelInput,
};
use crate::reliability::fta_rbd_eta::fta_eval::{
    evaluate_fta, top_probability_of, CcfGroup, CcfModel, FtaGraph, FtaNodeKind, CCF_MAX_MEMBERS, MGL_MAX_MEMBERS,
};
use crate::reliability::fta_rbd_eta::queries as model_queries;
use crate::reliability::life_metrics::reliability;
use crate::reliability::study::analysis::life_analysis;
use crate::reliability::study::availability::{load_study_availability, SavedMarkovModel, SavedPetriModel};
use crate::reliability::study::clock::{load_clock, parse_instant, StudyClock};
use crate::reliability::study::domain::{LifeAnalysisRequest, ReliabilityStudy};
use crate::reliability::study::fleet_kpis::FleetScope;
use crate::reliability::study::observation::observations;
use crate::reliability::study::records::BASIS_OPERATING;
use crate::reliability::study::sif::{load_study_sif, SavedSif};
use crate::reliability::study::store::{ensure_editable, get, get_study};

fn invalid(code: &str) -> AppError {
    AppError::ValidationFailed(vec![code.to_string()])
}

/// Where the value of a block or basic event comes from.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum LifeSource {
    /// Weibull fit of the study (step 2).
    StudyFit,
    /// Recorded MTBF of an equipment over the study period (exponential life).
    EquipmentHistory {
        equipment_id: i64,
    },
    Weibull {
        beta: f64,
        eta: f64,
    },
    Exponential {
        mtbf_hours: f64,
    },
    /// Reliability over the mission (RBD) — `1 − value` as an event probability (FTA).
    Reliability {
        value: f64,
    },
    /// Probability of the event over the mission (FTA).
    Probability {
        value: f64,
    },
    /// Constant failure rate per hour.
    Rate {
        per_hour: f64,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct RbdNode {
    pub id: String,
    pub label: String,
    /// `block` | `series` | `parallel`.
    pub node_type: String,
    #[serde(default)]
    pub children: Vec<String>,
    /// Parallel: number of children that must work (1 = redundancy, default).
    #[serde(default)]
    pub k: Option<i64>,
    #[serde(default)]
    pub source: Option<LifeSource>,
    /// Block type used to group the contributions (e.g. "Pompes").
    #[serde(default)]
    pub group: Option<String>,
    /// Mean repair time of the block (simulation).
    #[serde(default)]
    pub mttr_hours: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct RbdSpec {
    pub root_id: String,
    pub nodes: Vec<RbdNode>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct FtNode {
    pub id: String,
    pub label: String,
    /// `basic` | `and` | `or` | `vote` (k-out-of-n) | `inhibit`.
    pub node_type: String,
    /// Inputs of a gate. An inhibit gate has two: the input event, then the condition.
    #[serde(default)]
    pub inputs: Vec<String>,
    #[serde(default)]
    pub source: Option<LifeSource>,
    /// Vote gate: number of failed inputs that fail the gate (1 = OR, n = AND).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub k: Option<i64>,
}

/// Basic events of identical components failed together by a common cause (IEC 61508-6 Annex D,
/// NUREG/CR-5485), evaluated by `fta_eval`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct FtCcfGroup {
    pub id: String,
    pub label: String,
    /// `beta_factor` | `mgl`.
    pub model: String,
    /// Basic events of the group; they must have the same probability.
    pub members: Vec<String>,
    /// Share of a member's failures that fail all members (β-factor) or at least one other (MGL);
    /// `None` until the analyst gives it.
    #[serde(default)]
    pub beta: Option<f64>,
    /// MGL, groups of 3 or 4 members.
    #[serde(default)]
    pub gamma: Option<f64>,
    /// MGL, groups of 4 members.
    #[serde(default)]
    pub delta: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct FtSpec {
    pub top_id: String,
    pub nodes: Vec<FtNode>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub ccf_groups: Vec<FtCcfGroup>,
}

/// Numbers a resolved value was computed from.
#[derive(Debug, Clone, Serialize, PartialEq, Default)]
pub struct SourceBasis {
    pub kind: String,
    pub beta: Option<f64>,
    pub eta: Option<f64>,
    pub mtbf_hours: Option<f64>,
    pub failures: Option<i64>,
    pub hours: Option<f64>,
    pub asset_code: Option<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct ModelIssue {
    pub node_id: String,
    /// `missing_node` | `cycle` | `duplicate_id` | `no_source` | `no_fit` | `no_failures`
    /// | `observed_too_short`
    /// | `unknown_equipment` | `invalid_value` | `invalid_k` | `empty_structure` | `wrong_source`
    /// | `needs_life_distribution` | `needs_mttr` | `duplicate_input` | `invalid_inhibit`
    /// | `invalid_ccf_group` | `invalid_ccf_factor` | `ccf_unequal` | `too_many_cut_sets`.
    /// A common-cause group's issue carries the group id.
    pub code: String,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct RbdNodeResult {
    pub id: String,
    pub label: String,
    pub node_type: String,
    pub reliability: f64,
    pub birnbaum: Option<f64>,
    pub criticality: Option<f64>,
    /// Block whose failure alone fails the system (`R_s(R_i = 0) = 0`).
    pub single_point: Option<bool>,
    pub basis: Option<SourceBasis>,
}

/// What the RBD result means, as codes and labels the screen and the report translate (G8).
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct RbdInterpretation {
    /// Block with the largest share of the system unreliability (criticality importance).
    pub weakest_block_label: Option<String>,
    pub weakest_block_criticality: Option<f64>,
    /// Blocks whose failure alone fails the system, by decreasing criticality.
    pub single_point_labels: Vec<String>,
    /// Probability the system fails during the mission (`1 − R_s`).
    pub mission_unreliability: f64,
}

/// What the fault-tree result means (G8).
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct FtInterpretation {
    /// Most probable minimal cut set and its share of the top-event probability.
    pub dominant_cut_set_labels: Vec<String>,
    pub dominant_cut_set_share: Option<f64>,
    /// Minimal cut sets of a single event: one failure causes the top event.
    pub single_event_cut_sets: usize,
    /// Basic event with the largest Fussell–Vesely importance.
    pub top_contributor_label: Option<String>,
    pub top_contributor_fussell_vesely: Option<f64>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct GroupShare {
    pub group: String,
    pub share: f64,
}

#[derive(Debug, Clone, Serialize)]
pub struct RbdResult {
    pub mission_hours: f64,
    pub system_reliability: Option<f64>,
    pub nodes: Vec<RbdNodeResult>,
    pub groups: Vec<GroupShare>,
    pub issues: Vec<ModelIssue>,
    pub interpretation: Option<RbdInterpretation>,
}

#[derive(Debug, Clone, Serialize)]
pub struct CutSetResult {
    pub event_ids: Vec<String>,
    pub labels: Vec<String>,
    pub probability: f64,
}

#[derive(Debug, Clone, Serialize)]
pub struct EventResult {
    pub id: String,
    pub label: String,
    /// Basic event: its probability over the mission (from its source). Common-cause event: the
    /// probability of that common failure.
    pub probability: f64,
    /// Member of a common-cause group: the probability of its independent failure, which its
    /// importance measures are about.
    pub independent_probability: Option<f64>,
    /// Common-cause event: the group it belongs to (`None` for a basic event).
    pub common_cause_group: Option<String>,
    pub birnbaum: f64,
    pub fussell_vesely: f64,
    pub risk_achievement_worth: f64,
    pub basis: Option<SourceBasis>,
}

#[derive(Debug, Clone, Serialize)]
pub struct FtResult {
    pub mission_hours: f64,
    pub top_probability: Option<f64>,
    /// `exact_inclusion_exclusion` | `min_cut_upper_bound`.
    pub probability_method: Option<String>,
    pub cut_sets: Vec<CutSetResult>,
    pub events: Vec<EventResult>,
    pub issues: Vec<ModelIssue>,
    pub interpretation: Option<FtInterpretation>,
}

/// Data a source can draw on.
#[derive(Debug, Clone, Default)]
pub struct SourceData {
    pub fit: Option<(f64, f64)>,
    /// Confidence bounds of the fitted β (the availability models warn on constant rates only
    /// when 1 lies outside them).
    pub fit_beta_ci: Option<(f64, f64)>,
    pub study_mttr_hours: Option<f64>,
    pub equipment: HashMap<i64, EquipmentLife>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct EquipmentLife {
    pub equipment_id: i64,
    pub asset_code: String,
    pub asset_name: String,
    pub failures: i64,
    /// Failures counted in the MTBF: `failures` less the one that started the clock.
    pub mtbf_failures: i64,
    /// Hours of the observed part of the study period (`study::observation`).
    pub hours: f64,
    /// Not given under the minimum observed window (`observed_too_short`).
    pub mtbf_hours: Option<f64>,
    pub observed_too_short: bool,
    pub mttr_hours: Option<f64>,
    /// Mean down time: failure → return to service (waiting included), over the failures with
    /// both times (IEC 61703 mean down time, the availability models' repair time).
    pub mean_down_time_hours: Option<f64>,
    /// The hours are calendar hours (no operating-hours data): the mean up time is MTBF minus
    /// the mean down time.
    pub calendar_basis: bool,
}

/// Life distribution of a source: `(β, η, basis)`.
pub fn life_of(source: &LifeSource, data: &SourceData) -> Result<(f64, f64, SourceBasis), &'static str> {
    let ok = |v: f64| v.is_finite() && v > 0.0;
    match source {
        LifeSource::StudyFit => {
            let (b, e) = data.fit.ok_or("no_fit")?;
            Ok((
                b,
                e,
                SourceBasis {
                    kind: "study_fit".into(),
                    beta: Some(b),
                    eta: Some(e),
                    ..SourceBasis::default()
                },
            ))
        }
        LifeSource::EquipmentHistory { equipment_id } => {
            let eq = data.equipment.get(equipment_id).ok_or("unknown_equipment")?;
            let mtbf = eq.mtbf_hours.ok_or(if eq.observed_too_short {
                "observed_too_short"
            } else {
                "no_failures"
            })?;
            Ok((
                1.0,
                mtbf,
                SourceBasis {
                    kind: "equipment_history".into(),
                    mtbf_hours: Some(mtbf),
                    failures: Some(eq.mtbf_failures),
                    hours: Some(eq.hours),
                    asset_code: Some(eq.asset_code.clone()),
                    ..SourceBasis::default()
                },
            ))
        }
        LifeSource::Weibull { beta, eta } if ok(*beta) && ok(*eta) => Ok((
            *beta,
            *eta,
            SourceBasis {
                kind: "weibull".into(),
                beta: Some(*beta),
                eta: Some(*eta),
                ..SourceBasis::default()
            },
        )),
        LifeSource::Exponential { mtbf_hours } if ok(*mtbf_hours) => Ok((
            1.0,
            *mtbf_hours,
            SourceBasis {
                kind: "exponential".into(),
                mtbf_hours: Some(*mtbf_hours),
                ..SourceBasis::default()
            },
        )),
        LifeSource::Rate { per_hour } if ok(*per_hour) => Ok((
            1.0,
            1.0 / per_hour,
            SourceBasis {
                kind: "rate".into(),
                mtbf_hours: Some(1.0 / per_hour),
                ..SourceBasis::default()
            },
        )),
        LifeSource::Reliability { .. } | LifeSource::Probability { .. } => Err("needs_life_distribution"),
        _ => Err("invalid_value"),
    }
}

/// Reliability of a source over `t` hours.
pub fn reliability_of(source: &LifeSource, data: &SourceData, t: f64) -> Result<(f64, SourceBasis), &'static str> {
    match source {
        LifeSource::Reliability { value } if (0.0..=1.0).contains(value) => Ok((
            *value,
            SourceBasis {
                kind: "reliability".into(),
                ..SourceBasis::default()
            },
        )),
        LifeSource::Probability { value } if (0.0..=1.0).contains(value) => Ok((
            1.0 - value,
            SourceBasis {
                kind: "probability".into(),
                ..SourceBasis::default()
            },
        )),
        LifeSource::Reliability { .. } | LifeSource::Probability { .. } => Err("invalid_value"),
        other => {
            let (b, e, basis) = life_of(other, data)?;
            Ok((reliability(t, b, e), basis))
        }
    }
}

/// Probability that at least `k` of independent items with reliabilities `rs` work.
#[must_use]
pub fn k_out_of_n(k: usize, rs: &[f64]) -> f64 {
    // dp[j] = probability that exactly j items work among those seen so far.
    let mut dp = vec![0.0; rs.len() + 1];
    dp[0] = 1.0;
    for (i, r) in rs.iter().enumerate() {
        for j in (0..=i + 1).rev() {
            let work = if j > 0 { dp[j - 1] * r } else { 0.0 };
            dp[j] = dp[j] * (1.0 - r) + work;
        }
    }
    dp.iter().skip(k).sum::<f64>().clamp(0.0, 1.0)
}

/// Structure checks: unique ids, references, no cycle, types, sources and k.
pub fn check_rbd(spec: &RbdSpec) -> Vec<ModelIssue> {
    let mut issues = Vec::new();
    let mut seen = HashSet::new();
    for n in &spec.nodes {
        if !seen.insert(n.id.as_str()) {
            issues.push(ModelIssue {
                node_id: n.id.clone(),
                code: "duplicate_id".into(),
            });
        }
    }
    let by_id: HashMap<&str, &RbdNode> = spec.nodes.iter().map(|n| (n.id.as_str(), n)).collect();
    if !by_id.contains_key(spec.root_id.as_str()) {
        issues.push(ModelIssue {
            node_id: spec.root_id.clone(),
            code: "missing_node".into(),
        });
        return issues;
    }
    for n in &spec.nodes {
        match n.node_type.as_str() {
            "block" => {
                if n.source.is_none() {
                    issues.push(ModelIssue {
                        node_id: n.id.clone(),
                        code: "no_source".into(),
                    });
                }
            }
            "series" | "parallel" => {
                if n.children.is_empty() {
                    issues.push(ModelIssue {
                        node_id: n.id.clone(),
                        code: "empty_structure".into(),
                    });
                }
                for c in &n.children {
                    if !by_id.contains_key(c.as_str()) {
                        issues.push(ModelIssue {
                            node_id: c.clone(),
                            code: "missing_node".into(),
                        });
                    }
                }
                if n.node_type == "parallel" {
                    let k = n.k.unwrap_or(1);
                    if k < 1 || k as usize > n.children.len().max(1) {
                        issues.push(ModelIssue {
                            node_id: n.id.clone(),
                            code: "invalid_k".into(),
                        });
                    }
                }
            }
            _ => issues.push(ModelIssue {
                node_id: n.id.clone(),
                code: "invalid_value".into(),
            }),
        }
    }
    // Cycle check from the root.
    fn visit<'a>(id: &'a str, by: &HashMap<&'a str, &'a RbdNode>, stack: &mut Vec<&'a str>, out: &mut Vec<ModelIssue>) {
        if stack.contains(&id) {
            out.push(ModelIssue {
                node_id: id.to_string(),
                code: "cycle".into(),
            });
            return;
        }
        let Some(n) = by.get(id) else { return };
        stack.push(id);
        for c in &n.children {
            visit(c.as_str(), by, stack, out);
        }
        stack.pop();
    }
    if issues.is_empty() {
        visit(spec.root_id.as_str(), &by_id, &mut Vec::new(), &mut issues);
    }
    issues
}

/// System reliability for given block reliabilities (structure assumed valid).
#[must_use]
pub fn rbd_value(spec: &RbdSpec, block_r: &HashMap<String, f64>) -> f64 {
    let by_id: HashMap<&str, &RbdNode> = spec.nodes.iter().map(|n| (n.id.as_str(), n)).collect();
    fn eval(id: &str, by: &HashMap<&str, &RbdNode>, r: &HashMap<String, f64>) -> f64 {
        let Some(n) = by.get(id) else { return 0.0 };
        match n.node_type.as_str() {
            "block" => r.get(id).copied().unwrap_or(0.0),
            "series" => n.children.iter().map(|c| eval(c, by, r)).product(),
            _ => {
                let rs: Vec<f64> = n.children.iter().map(|c| eval(c, by, r)).collect();
                k_out_of_n(n.k.unwrap_or(1).max(1) as usize, &rs)
            }
        }
    }
    eval(&spec.root_id, &by_id, block_r)
}

fn node_value(spec: &RbdSpec, id: &str, block_r: &HashMap<String, f64>) -> f64 {
    rbd_value(
        &RbdSpec {
            root_id: id.to_string(),
            nodes: spec.nodes.clone(),
        },
        block_r,
    )
}

/// Evaluate an RBD over `mission_hours` (pure).
#[must_use]
pub fn evaluate_rbd_spec(spec: &RbdSpec, data: &SourceData, mission_hours: f64) -> RbdResult {
    let mut issues = check_rbd(spec);
    if !(mission_hours.is_finite() && mission_hours > 0.0) {
        issues.push(ModelIssue {
            node_id: spec.root_id.clone(),
            code: "invalid_value".into(),
        });
    }
    let mut block_r = HashMap::new();
    let mut bases = HashMap::new();
    for n in spec.nodes.iter().filter(|n| n.node_type == "block") {
        if let Some(src) = &n.source {
            match reliability_of(src, data, mission_hours) {
                Ok((r, basis)) => {
                    block_r.insert(n.id.clone(), r);
                    bases.insert(n.id.clone(), basis);
                }
                Err(code) => issues.push(ModelIssue {
                    node_id: n.id.clone(),
                    code: code.into(),
                }),
            }
        }
    }
    if !issues.is_empty() {
        return RbdResult {
            mission_hours,
            system_reliability: None,
            nodes: Vec::new(),
            groups: Vec::new(),
            issues,
            interpretation: None,
        };
    }
    let rs = rbd_value(spec, &block_r);
    let mut nodes = Vec::new();
    let mut group_crit: Vec<(String, f64)> = Vec::new();
    for n in &spec.nodes {
        if n.node_type == "block" {
            let ri = block_r[&n.id];
            let mut up = block_r.clone();
            up.insert(n.id.clone(), 1.0);
            let mut down = block_r.clone();
            down.insert(n.id.clone(), 0.0);
            let r_down = rbd_value(spec, &down);
            let ib = rbd_value(spec, &up) - r_down;
            let ic = if rs < 1.0 { ib * (1.0 - ri) / (1.0 - rs) } else { 0.0 };
            let group = n
                .group
                .clone()
                .filter(|g| !g.trim().is_empty())
                .unwrap_or_else(|| n.label.clone());
            match group_crit.iter_mut().find(|(g, _)| *g == group) {
                Some(g) => g.1 += ic,
                None => group_crit.push((group, ic)),
            }
            nodes.push(RbdNodeResult {
                id: n.id.clone(),
                label: n.label.clone(),
                node_type: n.node_type.clone(),
                reliability: ri,
                birnbaum: Some(ib),
                criticality: Some(ic),
                single_point: Some(r_down <= 1e-12),
                basis: bases.get(&n.id).cloned(),
            });
        } else {
            nodes.push(RbdNodeResult {
                id: n.id.clone(),
                label: n.label.clone(),
                node_type: n.node_type.clone(),
                reliability: node_value(spec, &n.id, &block_r),
                birnbaum: None,
                criticality: None,
                single_point: None,
                basis: None,
            });
        }
    }
    let total: f64 = group_crit.iter().map(|g| g.1).sum();
    let mut groups: Vec<GroupShare> = group_crit
        .into_iter()
        .map(|(group, v)| GroupShare {
            group,
            share: if total > 0.0 { v / total } else { 0.0 },
        })
        .collect();
    groups.sort_by(|a, b| b.share.partial_cmp(&a.share).unwrap_or(std::cmp::Ordering::Equal));
    let interpretation = Some(interpret_rbd(rs, &nodes));
    RbdResult {
        mission_hours,
        system_reliability: Some(rs),
        nodes,
        groups,
        issues,
        interpretation,
    }
}

/// Weakest block and single points of failure of an evaluated RBD.
#[must_use]
pub fn interpret_rbd(system_reliability: f64, nodes: &[RbdNodeResult]) -> RbdInterpretation {
    let mut blocks: Vec<&RbdNodeResult> = nodes.iter().filter(|n| n.criticality.is_some()).collect();
    blocks.sort_by(|a, b| b.criticality.unwrap_or(0.0).total_cmp(&a.criticality.unwrap_or(0.0)));
    let weakest = blocks.first().filter(|b| b.criticality.unwrap_or(0.0) > 0.0);
    RbdInterpretation {
        weakest_block_label: weakest.map(|b| b.label.clone()),
        weakest_block_criticality: weakest.and_then(|b| b.criticality),
        single_point_labels: blocks
            .iter()
            .filter(|b| b.single_point == Some(true))
            .map(|b| b.label.clone())
            .collect(),
        mission_unreliability: (1.0 - system_reliability).max(0.0),
    }
}

/// Dominant cut set, single-event cut sets and top contributor of an evaluated fault tree.
#[must_use]
pub fn interpret_ft(top_probability: f64, cut_sets: &[CutSetResult], events: &[EventResult]) -> FtInterpretation {
    let dominant = cut_sets.iter().max_by(|a, b| a.probability.total_cmp(&b.probability));
    let top = events
        .iter()
        .filter(|e| e.fussell_vesely > 0.0)
        .max_by(|a, b| a.fussell_vesely.total_cmp(&b.fussell_vesely));
    FtInterpretation {
        dominant_cut_set_labels: dominant.map(|c| c.labels.clone()).unwrap_or_default(),
        dominant_cut_set_share: dominant
            .filter(|_| top_probability > 0.0)
            .map(|c| (c.probability / top_probability).min(1.0)),
        single_event_cut_sets: cut_sets.iter().filter(|c| c.event_ids.len() == 1).count(),
        top_contributor_label: top.map(|e| e.label.clone()),
        top_contributor_fussell_vesely: top.map(|e| e.fussell_vesely),
    }
}

pub fn check_ft(spec: &FtSpec) -> Vec<ModelIssue> {
    let mut issues = Vec::new();
    let mut seen = HashSet::new();
    for n in &spec.nodes {
        if !seen.insert(n.id.as_str()) {
            issues.push(ModelIssue {
                node_id: n.id.clone(),
                code: "duplicate_id".into(),
            });
        }
    }
    let ids: HashSet<&str> = spec.nodes.iter().map(|n| n.id.as_str()).collect();
    match spec.nodes.iter().find(|n| n.id == spec.top_id) {
        None => issues.push(ModelIssue {
            node_id: spec.top_id.clone(),
            code: "missing_node".into(),
        }),
        Some(top) if top.node_type == "basic" => issues.push(ModelIssue {
            node_id: spec.top_id.clone(),
            code: "wrong_source".into(),
        }),
        Some(_) => {}
    }
    for n in &spec.nodes {
        match n.node_type.as_str() {
            "basic" => {
                if n.source.is_none() {
                    issues.push(ModelIssue {
                        node_id: n.id.clone(),
                        code: "no_source".into(),
                    });
                }
            }
            "and" | "or" | "vote" | "inhibit" => {
                let issue = |code: &str| ModelIssue {
                    node_id: n.id.clone(),
                    code: code.into(),
                };
                if n.inputs.is_empty() {
                    issues.push(issue("empty_structure"));
                }
                let distinct: HashSet<&str> = n.inputs.iter().map(String::as_str).collect();
                if distinct.len() != n.inputs.len() {
                    issues.push(issue("duplicate_input"));
                }
                match n.node_type.as_str() {
                    "vote" if !n.inputs.is_empty() => {
                        if !n.k.is_some_and(|k| (1..=n.inputs.len() as i64).contains(&k)) {
                            issues.push(issue("invalid_k"));
                        }
                    }
                    "inhibit" if !n.inputs.is_empty() && n.inputs.len() != 2 => {
                        issues.push(issue("invalid_inhibit"));
                    }
                    _ => {}
                }
                for c in &n.inputs {
                    if !ids.contains(c.as_str()) {
                        issues.push(ModelIssue {
                            node_id: c.clone(),
                            code: "missing_node".into(),
                        });
                    }
                }
            }
            _ => issues.push(ModelIssue {
                node_id: n.id.clone(),
                code: "invalid_value".into(),
            }),
        }
    }
    check_ccf_groups(spec, &mut issues);
    issues
}

/// Common-cause groups: distinct ids, 2 to 16 basic events (4 for MGL) in one group each, factors
/// between 0 and 1 (the bounds `fta_eval` refuses).
fn check_ccf_groups(spec: &FtSpec, issues: &mut Vec<ModelIssue>) {
    let basic: HashSet<&str> = spec
        .nodes
        .iter()
        .filter(|n| n.node_type == "basic")
        .map(|n| n.id.as_str())
        .collect();
    let mut ids: HashSet<&str> = spec.nodes.iter().map(|n| n.id.as_str()).collect();
    let mut grouped: HashSet<&str> = HashSet::new();
    // Common-cause events are named `ccf:{group}:{members}`: a node may not take such a name.
    if !spec.ccf_groups.is_empty() {
        for n in spec.nodes.iter().filter(|n| n.id.starts_with("ccf:")) {
            issues.push(ModelIssue {
                node_id: n.id.clone(),
                code: "duplicate_id".into(),
            });
        }
    }
    for g in &spec.ccf_groups {
        let issue = |code: &str| ModelIssue {
            node_id: g.id.clone(),
            code: code.into(),
        };
        // The engine trims group ids: a padded id would clash with, or not find, its trimmed form.
        if g.id.trim().is_empty() || g.id.trim() != g.id || !ids.insert(g.id.as_str()) {
            issues.push(issue("duplicate_id"));
        }
        let m = g.members.len();
        let max = if g.model == "mgl" {
            MGL_MAX_MEMBERS
        } else {
            CCF_MAX_MEMBERS
        };
        let mut members_ok = (2..=max).contains(&m) && matches!(g.model.as_str(), "beta_factor" | "mgl");
        for mem in &g.members {
            members_ok &= basic.contains(mem.as_str()) && grouped.insert(mem.as_str());
        }
        if !members_ok {
            issues.push(issue("invalid_ccf_group"));
        }
        let fraction = |v: Option<f64>| v.is_some_and(|x| (0.0..=1.0).contains(&x));
        let factors_ok =
            fraction(g.beta) && (g.model != "mgl" || ((m < 3 || fraction(g.gamma)) && (m < 4 || fraction(g.delta))));
        if !factors_ok {
            issues.push(issue("invalid_ccf_factor"));
        }
    }
}

/// Members of a common-cause group stand for identical components: `fta_eval` needs them to have
/// the same probability (relative tolerance 1e-9).
fn check_ccf_probabilities(spec: &FtSpec, p: &HashMap<String, f64>, issues: &mut Vec<ModelIssue>) {
    for g in &spec.ccf_groups {
        let values: Vec<f64> = g.members.iter().filter_map(|m| p.get(m).copied()).collect();
        let unequal = values
            .iter()
            .any(|v| (v - values[0]).abs() > 1e-9 * v.abs().max(values[0].abs()));
        if unequal {
            issues.push(ModelIssue {
                node_id: g.id.clone(),
                code: "ccf_unequal".into(),
            });
        }
    }
}

fn fta_graph(spec: &FtSpec, p: &HashMap<String, f64>) -> FtaGraph {
    let nodes = spec
        .nodes
        .iter()
        .map(|n| {
            let kind = match n.node_type.as_str() {
                "basic" => FtaNodeKind::Basic {
                    p: p.get(&n.id).copied().unwrap_or(0.0),
                },
                "and" => FtaNodeKind::And {
                    inputs: n.inputs.clone(),
                },
                "vote" => FtaNodeKind::Vote {
                    k: usize::try_from(n.k.unwrap_or(0)).unwrap_or(0),
                    inputs: n.inputs.clone(),
                },
                "inhibit" => FtaNodeKind::Inhibit {
                    input: n.inputs.first().cloned().unwrap_or_default(),
                    condition: n.inputs.get(1).cloned().unwrap_or_default(),
                },
                _ => FtaNodeKind::Or {
                    inputs: n.inputs.clone(),
                },
            };
            (n.id.clone(), kind)
        })
        .collect();
    FtaGraph {
        spec_version: 1,
        top_id: spec.top_id.clone(),
        nodes,
        ccf_groups: spec
            .ccf_groups
            .iter()
            .map(|g| CcfGroup {
                id: g.id.clone(),
                model: if g.model == "mgl" {
                    CcfModel::Mgl
                } else {
                    CcfModel::BetaFactor
                },
                members: g.members.clone(),
                beta: g.beta.unwrap_or(f64::NAN),
                gamma: g.gamma,
                delta: g.delta,
            })
            .collect(),
    }
}

/// The stored-graph form of a gate (the `fta_models` format, `fta_eval::FtaNodeKind`).
fn stored_gate(n: &FtNode) -> serde_json::Value {
    match n.node_type.as_str() {
        "vote" => serde_json::json!({ "kind": "vote", "label": n.label, "k": n.k, "inputs": n.inputs }),
        "inhibit" => serde_json::json!({
            "kind": "inhibit",
            "label": n.label,
            "input": n.inputs.first(),
            "condition": n.inputs.get(1),
        }),
        t => serde_json::json!({ "kind": t, "label": n.label, "inputs": n.inputs }),
    }
}

/// Probability of a basic event over `t` hours.
pub fn event_probability(source: &LifeSource, data: &SourceData, t: f64) -> Result<(f64, SourceBasis), &'static str> {
    match source {
        LifeSource::Probability { value } if (0.0..=1.0).contains(value) => Ok((
            *value,
            SourceBasis {
                kind: "probability".into(),
                ..SourceBasis::default()
            },
        )),
        other => reliability_of(other, data, t).map(|(r, b)| (1.0 - r, b)),
    }
}

/// Evaluate a fault tree over `mission_hours` (pure).
#[must_use]
pub fn evaluate_ft_spec(spec: &FtSpec, data: &SourceData, mission_hours: f64) -> FtResult {
    let mut issues = check_ft(spec);
    let mut p = HashMap::new();
    let mut bases = HashMap::new();
    for n in spec.nodes.iter().filter(|n| n.node_type == "basic") {
        if let Some(src) = &n.source {
            match event_probability(src, data, mission_hours) {
                Ok((v, basis)) => {
                    p.insert(n.id.clone(), v);
                    bases.insert(n.id.clone(), basis);
                }
                Err(code) => issues.push(ModelIssue {
                    node_id: n.id.clone(),
                    code: code.into(),
                }),
            }
        }
    }
    let empty = |issues: Vec<ModelIssue>| FtResult {
        mission_hours,
        top_probability: None,
        probability_method: None,
        cut_sets: Vec::new(),
        events: Vec::new(),
        issues,
        interpretation: None,
    };
    if issues.is_empty() {
        check_ccf_probabilities(spec, &p, &mut issues);
    }
    if !issues.is_empty() {
        return empty(issues);
    }
    let base = match evaluate_fta(&fta_graph(spec, &p)) {
        Ok(r) => r,
        Err(e) => {
            return empty(vec![ModelIssue {
                node_id: spec.top_id.clone(),
                code: if e.starts_with("GATE_REL_FTA_TOO_MANY_CUT_SETS") {
                    "too_many_cut_sets"
                } else if [
                    "GATE_REL_FTA_VOTE",
                    "GATE_REL_FTA_INHIBIT",
                    "GATE_REL_FTA_CCF_GROUP",
                    "GATE_REL_FTA_CCF_UNEQUAL",
                    "GATE_REL_FTA_CCF_FACTOR",
                ]
                .iter()
                .any(|code| e.starts_with(code))
                {
                    "invalid_value"
                } else {
                    "cycle"
                }
                .into(),
            }])
        }
    };
    let label: HashMap<&str, &str> = spec.nodes.iter().map(|n| (n.id.as_str(), n.label.as_str())).collect();
    let group_label: HashMap<&str, &str> = spec
        .ccf_groups
        .iter()
        .map(|g| (g.id.as_str(), g.label.as_str()))
        .collect();
    // A common-cause event reads as its group and the members it fails: "Pumps (A, B)".
    let ccf_label: HashMap<&str, String> = base
        .ccf_events
        .iter()
        .map(|e| {
            let members: Vec<&str> = e
                .members
                .iter()
                .map(|m| label.get(m.as_str()).copied().unwrap_or(""))
                .collect();
            let group = group_label.get(e.group_id.as_str()).copied().unwrap_or("");
            (e.id.as_str(), format!("{group} ({})", members.join(", ")))
        })
        .collect();
    let label_of = |id: &str| -> String {
        ccf_label
            .get(id)
            .cloned()
            .or_else(|| label.get(id).map(|l| (*l).to_string()))
            .unwrap_or_default()
    };
    let top = base.top_probability;
    let grouped: HashSet<&str> = spec
        .ccf_groups
        .iter()
        .flat_map(|g| g.members.iter().map(String::as_str))
        .collect();
    // Importance of an event: the top probability with it failed for sure, then impossible, over
    // the same minimal cut sets (a member of a common-cause group: its independent failure).
    let measures = |id: &str| -> (f64, f64, f64) {
        let with = |v: f64| {
            let mut q = base.event_probabilities.clone();
            q.insert(id.to_string(), v);
            top_probability_of(&q, &base.minimal_cut_sets)
        };
        let (hi, lo) = (with(1.0), with(0.0));
        (
            hi - lo,
            if top > 0.0 { 1.0 - lo / top } else { 0.0 },
            if top > 0.0 { hi / top } else { 0.0 },
        )
    };
    let mut events = Vec::new();
    for n in spec.nodes.iter().filter(|n| n.node_type == "basic") {
        let (birnbaum, fussell_vesely, risk_achievement_worth) = measures(&n.id);
        events.push(EventResult {
            id: n.id.clone(),
            label: n.label.clone(),
            probability: p[&n.id],
            independent_probability: grouped
                .contains(n.id.as_str())
                .then(|| base.event_probabilities.get(&n.id).copied().unwrap_or(0.0)),
            common_cause_group: None,
            birnbaum,
            fussell_vesely,
            risk_achievement_worth,
            basis: bases.get(&n.id).cloned(),
        });
    }
    for e in &base.ccf_events {
        let (birnbaum, fussell_vesely, risk_achievement_worth) = measures(&e.id);
        events.push(EventResult {
            id: e.id.clone(),
            label: label_of(&e.id),
            probability: e.probability,
            independent_probability: None,
            common_cause_group: Some(e.group_id.clone()),
            birnbaum,
            fussell_vesely,
            risk_achievement_worth,
            basis: None,
        });
    }
    events.sort_by(|a, b| {
        b.fussell_vesely
            .partial_cmp(&a.fussell_vesely)
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    let mut cut_sets: Vec<CutSetResult> = base
        .minimal_cut_sets
        .iter()
        .zip(base.cut_set_probabilities.iter())
        .map(|(ids, prob)| CutSetResult {
            labels: ids.iter().map(|i| label_of(i)).collect(),
            event_ids: ids.clone(),
            probability: *prob,
        })
        .collect();
    cut_sets.sort_by(|a, b| {
        b.probability
            .partial_cmp(&a.probability)
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    let interpretation = Some(interpret_ft(top, &cut_sets, &events));
    FtResult {
        mission_hours,
        top_probability: Some(top),
        probability_method: Some(base.probability_method),
        cut_sets,
        events,
        issues,
        interpretation,
    }
}

// ── Data and persistence ────────────────────────────────────────────────────────────────────

/// Fit, study MTTR and the recorded life of every study equipment.
pub async fn load_source_data(db: &DatabaseConnection, study: &ReliabilityStudy) -> AppResult<(SourceData, String)> {
    let (a, built) = life_analysis(
        db,
        LifeAnalysisRequest {
            study_id: study.id,
            ..LifeAnalysisRequest::default()
        },
    )
    .await?;
    let operating = a.effective_time_basis == BASIS_OPERATING;
    let start = parse_instant(&study.period_start)?;
    let end = built.period_end;
    // The observed part of the study period, as for the fleet and equipment figures.
    let observed = observations(
        db,
        &FleetScope {
            start,
            end,
            equipment_class_id: None,
            org_node_id: None,
        },
    )
    .await?;
    let mut equipment = HashMap::new();
    let mut repair_sum = 0.0;
    let mut repair_n = 0_i64;
    let mut any_long_enough = false;
    for asset in &study.assets {
        let window = observed.get(&asset.equipment_id);
        // Not observed at any time of the period: no hours and no failures.
        let (from, to) = window.map_or((end, start), |o| (o.start, o.end));
        let row = db
            .query_one(Statement::from_sql_and_values(
                DbBackend::Sqlite,
                "SELECT COUNT(*) AS n, COALESCE(SUM(active_repair_hours), 0.0) AS rep,
                        COALESCE(SUM(CASE WHEN failed_at IS NOT NULL AND restored_at IS NOT NULL
                                           AND julianday(restored_at) >= julianday(failed_at)
                                      THEN (julianday(restored_at) - julianday(failed_at)) * 24.0
                                      ELSE 0.0 END), 0.0) AS down,
                        SUM(CASE WHEN failed_at IS NOT NULL AND restored_at IS NOT NULL
                                  AND julianday(restored_at) >= julianday(failed_at)
                             THEN 1 ELSE 0 END) AS down_n
                 FROM failure_events
                 WHERE equipment_id = ? AND COALESCE(is_planned, 0) = 0
                   AND datetime(COALESCE(failed_at, detected_at, created_at)) >= datetime(?)
                   AND datetime(COALESCE(failed_at, detected_at, created_at)) <= datetime(?)",
                [
                    asset.equipment_id.into(),
                    from.to_rfc3339().into(),
                    to.to_rfc3339().into(),
                ],
            ))
            .await?;
        let (n, rep, down, down_n): (i64, f64, f64, i64) = match row {
            Some(r) => (
                get(&r, "n")?,
                get(&r, "rep")?,
                get(&r, "down")?,
                get::<Option<i64>>(&r, "down_n")?.unwrap_or(0),
            ),
            None => (0, 0.0, 0.0, 0),
        };
        let clock = load_clock(db, asset.equipment_id).await?;
        let clock = if operating && clock.is_operating() {
            clock
        } else {
            StudyClock::Calendar
        };
        let hours = if window.is_some() {
            clock.hours_between(from, to)
        } else {
            0.0
        };
        let mtbf_failures = n - window.map_or(0, |o| o.opening_failures);
        let observed_too_short = window.is_some_and(|o| !o.long_enough());
        any_long_enough |= window.is_some_and(|o| o.long_enough());
        repair_sum += rep;
        repair_n += n;
        equipment.insert(
            asset.equipment_id,
            EquipmentLife {
                equipment_id: asset.equipment_id,
                asset_code: asset.asset_code.clone(),
                asset_name: asset.asset_name.clone(),
                failures: n,
                mtbf_failures,
                hours,
                mtbf_hours: (!observed_too_short && mtbf_failures > 0 && hours > 0.0)
                    .then(|| hours / mtbf_failures as f64),
                observed_too_short,
                // Under 90 days observed no time of its own is given, like its MTBF.
                mttr_hours: (!observed_too_short && n > 0).then(|| rep / n as f64),
                mean_down_time_hours: (!observed_too_short && down_n > 0).then(|| down / down_n as f64),
                calendar_basis: !clock.is_operating(),
            },
        );
    }
    Ok((
        SourceData {
            fit: a.fit.as_ref().map(|f| (f.beta, f.eta)),
            fit_beta_ci: a.fit.as_ref().map(|f| (f.beta_lower, f.beta_upper)),
            // As for the fleet: every repair counts, but no pooled time is given when no equipment
            // of the study was observed for the 90 days an MTTR needs.
            study_mttr_hours: (any_long_enough && repair_n > 0).then(|| repair_sum / repair_n as f64),
            equipment,
        },
        a.effective_time_basis,
    ))
}

#[derive(Debug, Clone, Serialize)]
pub struct SavedModel<T> {
    pub model_id: i64,
    pub row_version: i64,
    pub title: String,
    pub spec: T,
    /// The diagram of the modelling workspace (blocks, wires, pages, layout) stored beside the
    /// study specification; the screen owns its format. `None` for a model made before it.
    pub workspace: Option<serde_json::Value>,
    /// The model was saved incomplete (a draft): its stored classic graph is not evaluable.
    pub draft: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct SystemModel {
    pub study_id: i64,
    pub mission_hours: Option<f64>,
    pub time_basis: String,
    pub fit: Option<(f64, f64)>,
    /// Confidence bounds of the fitted β.
    pub fit_beta_ci: Option<(f64, f64)>,
    pub study_mttr_hours: Option<f64>,
    pub equipment: Vec<EquipmentLife>,
    pub rbd: Option<SavedModel<RbdSpec>>,
    pub fta: Option<SavedModel<FtSpec>>,
    /// Markov availability model saved with the study, with its stored result.
    pub markov: Option<SavedMarkovModel>,
    /// Redundancy simulation (Petri net) saved with the study, with its stored result.
    pub petri: Option<SavedPetriModel>,
    /// Safety instrumented function saved with the study (SIL tab), with its stored result.
    pub sif: Option<SavedSif>,
    pub editable: bool,
}

#[derive(Debug, Deserialize)]
struct StoredGraph<T> {
    study_spec: T,
    #[serde(default)]
    workspace: Option<serde_json::Value>,
    #[serde(default)]
    draft: bool,
}

async fn study_links(db: &impl ConnectionTrait, study_id: i64) -> AppResult<(Option<i64>, Option<i64>, Option<f64>)> {
    let r = db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT rbd_model_id, fta_model_id, mission_hours FROM reliability_studies WHERE id = ?",
            [study_id.into()],
        ))
        .await?
        .ok_or_else(|| AppError::NotFound {
            entity: "reliability_study".into(),
            id: study_id.to_string(),
        })?;
    Ok((
        get(&r, "rbd_model_id")?,
        get(&r, "fta_model_id")?,
        get(&r, "mission_hours")?,
    ))
}

async fn load_saved<T: for<'de> Deserialize<'de>>(
    db: &impl ConnectionTrait,
    table: &str,
    id: Option<i64>,
) -> AppResult<Option<SavedModel<T>>> {
    let Some(id) = id else { return Ok(None) };
    let Some(r) = db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            format!("SELECT id, row_version, title, graph_json FROM {table} WHERE id = ?"),
            [id.into()],
        ))
        .await?
    else {
        return Ok(None);
    };
    let graph: String = get(&r, "graph_json")?;
    let Ok(stored) = serde_json::from_str::<StoredGraph<T>>(&graph) else {
        return Ok(None);
    };
    Ok(Some(SavedModel {
        model_id: get(&r, "id")?,
        row_version: get(&r, "row_version")?,
        title: get(&r, "title")?,
        spec: stored.study_spec,
        workspace: stored.workspace,
        draft: stored.draft,
    }))
}

pub async fn get_system_model(db: &DatabaseConnection, study_id: i64) -> AppResult<SystemModel> {
    let study = get_study(db, study_id).await?;
    let (data, basis) = load_source_data(db, &study).await?;
    let (rbd_id, fta_id, mission) = study_links(db, study_id).await?;
    let mut equipment: Vec<EquipmentLife> = data.equipment.values().cloned().collect();
    equipment.sort_by(|a, b| a.asset_code.cmp(&b.asset_code));
    let (markov, petri) = load_study_availability(db, study_id).await?;
    Ok(SystemModel {
        study_id,
        mission_hours: mission,
        time_basis: basis,
        fit: data.fit,
        fit_beta_ci: data.fit_beta_ci,
        study_mttr_hours: data.study_mttr_hours,
        equipment,
        rbd: load_saved(db, "rbd_models", rbd_id).await?,
        fta: load_saved(db, "fta_models", fta_id).await?,
        markov,
        petri,
        sif: load_study_sif(db, study_id).await?,
        editable: study.editable,
    })
}

#[derive(Debug, Clone, Deserialize)]
pub struct EvaluateRbdInput {
    pub study_id: i64,
    pub mission_hours: f64,
    pub spec: RbdSpec,
}

#[derive(Debug, Clone, Deserialize)]
pub struct EvaluateFtInput {
    pub study_id: i64,
    pub mission_hours: f64,
    pub spec: FtSpec,
}

pub async fn evaluate_rbd_for_study(db: &DatabaseConnection, input: EvaluateRbdInput) -> AppResult<RbdResult> {
    let study = get_study(db, input.study_id).await?;
    let (data, _) = load_source_data(db, &study).await?;
    Ok(evaluate_rbd_spec(&input.spec, &data, input.mission_hours))
}

pub async fn evaluate_ft_for_study(db: &DatabaseConnection, input: EvaluateFtInput) -> AppResult<FtResult> {
    let study = get_study(db, input.study_id).await?;
    let (data, _) = load_source_data(db, &study).await?;
    Ok(evaluate_ft_spec(&input.spec, &data, input.mission_hours))
}

#[derive(Debug, Clone, Deserialize)]
pub struct SaveSystemModelInput {
    pub study_id: i64,
    pub mission_hours: f64,
    #[serde(default)]
    pub rbd: Option<RbdSpec>,
    #[serde(default)]
    pub fta: Option<FtSpec>,
    /// Diagram of the modelling workspace, stored with the RBD (opaque to the engine).
    #[serde(default)]
    pub workspace: Option<serde_json::Value>,
    /// Layout of the fault-tree workspace (positions of the events and gates, result blocks),
    /// stored beside the fault tree (opaque to the engine). A save that sends none keeps the
    /// stored one.
    #[serde(default)]
    pub fta_workspace: Option<serde_json::Value>,
    /// Keep an incomplete RBD as a draft (blocks without a value yet): the layout is saved, the
    /// classic graph is marked draft and not evaluated.
    #[serde(default)]
    pub draft: bool,
}

async fn save_graph(
    db: &DatabaseConnection,
    study: &ReliabilityStudy,
    kind: &str,
    existing: Option<i64>,
    graph_json: String,
    actor_id: i64,
    evaluate: bool,
) -> AppResult<i64> {
    let first = study.assets.first().ok_or_else(|| invalid("STUDY_NO_ASSETS"))?;
    let title = format!("{} · {}", if kind == "rbd" { "RBD" } else { "FTA" }, study.title);
    let current = match existing {
        Some(id) => db
            .query_one(Statement::from_sql_and_values(
                DbBackend::Sqlite,
                format!("SELECT row_version FROM {}_models WHERE id = ?", kind),
                [id.into()],
            ))
            .await?
            .map(|r| get::<i64>(&r, "row_version"))
            .transpose()?
            .map(|v| (id, v)),
        None => None,
    };
    let id = match (kind, current) {
        ("rbd", Some((id, v))) => {
            model_queries::update_rbd_model(
                db,
                UpdateRbdModelInput {
                    id,
                    expected_row_version: v,
                    title: Some(title),
                    graph_json: Some(graph_json),
                    status: None,
                },
            )
            .await?
            .id
        }
        ("rbd", None) => {
            model_queries::create_rbd_model(
                db,
                Some(actor_id),
                CreateRbdModelInput {
                    equipment_id: first.equipment_id,
                    title,
                    graph_json: Some(graph_json),
                    status: None,
                },
            )
            .await?
            .id
        }
        (_, Some((id, v))) => {
            model_queries::update_fta_model(
                db,
                UpdateFtaModelInput {
                    id,
                    expected_row_version: v,
                    title: Some(title),
                    graph_json: Some(graph_json),
                    status: None,
                },
            )
            .await?
            .id
        }
        (_, None) => {
            model_queries::create_fta_model(
                db,
                Some(actor_id),
                CreateFtaModelInput {
                    equipment_id: first.equipment_id,
                    title,
                    graph_json: Some(graph_json),
                    status: None,
                },
            )
            .await?
            .id
        }
    };
    // Stored result in the existing format, computed by the existing evaluators (not for a draft).
    if !evaluate {
        return Ok(id);
    }
    if kind == "rbd" {
        model_queries::evaluate_rbd_model(db, id).await?;
    } else {
        model_queries::evaluate_fta_model(db, id).await?;
    }
    Ok(id)
}

pub async fn save_system_model(
    db: &DatabaseConnection,
    input: SaveSystemModelInput,
    actor_id: i64,
) -> AppResult<SystemModel> {
    let study = get_study(db, input.study_id).await?;
    ensure_editable(&study)?;
    if !(input.mission_hours.is_finite() && input.mission_hours > 0.0) {
        return Err(invalid("SYSTEM_MISSION_INVALID"));
    }
    let (data, _) = load_source_data(db, &study).await?;
    let (rbd_id, fta_id, _) = study_links(db, study.id).await?;
    let mut new_rbd = rbd_id;
    let mut new_fta = fta_id;
    if let Some(spec) = &input.rbd {
        let res = evaluate_rbd_spec(spec, &data, input.mission_hours);
        let draft = input.draft && !res.issues.is_empty();
        if !res.issues.is_empty() && !input.draft {
            return Err(invalid("SYSTEM_MODEL_INCOMPLETE"));
        }
        let nodes: serde_json::Map<String, serde_json::Value> = spec
            .nodes
            .iter()
            .map(|n| {
                let v = match n.node_type.as_str() {
                    // A draft has no evaluated value: the block carries none, so the stored
                    // graph is refused by the classic evaluators instead of read as reliability 0.
                    "block" if draft => serde_json::json!({ "kind": "block", "label": n.label }),
                    "parallel" if draft && n.k.unwrap_or(1) != 1 => {
                        serde_json::json!({ "kind": "block", "label": n.label })
                    }
                    "block" => serde_json::json!({
                        "kind": "block",
                        "label": n.label,
                        "r": res.nodes.iter().find(|x| x.id == n.id).map_or(0.0, |x| x.reliability),
                    }),
                    // The stored graph format knows 1-out-of-n only: a k-out-of-n structure is
                    // kept as a block carrying its evaluated reliability.
                    "parallel" if n.k.unwrap_or(1) != 1 => serde_json::json!({
                        "kind": "block",
                        "label": n.label,
                        "r": res.nodes.iter().find(|x| x.id == n.id).map_or(0.0, |x| x.reliability),
                    }),
                    t => serde_json::json!({ "kind": t, "label": n.label, "children": n.children }),
                };
                (n.id.clone(), v)
            })
            .collect();
        // A save that sends no diagram (the classic editor) keeps the stored one.
        let workspace = match &input.workspace {
            Some(w) => Some(w.clone()),
            None => load_saved::<RbdSpec>(db, "rbd_models", rbd_id)
                .await?
                .and_then(|m| m.workspace),
        };
        let graph = serde_json::json!({
            "spec_version": 1,
            "root_id": spec.root_id,
            "nodes": nodes,
            "mission_hours": input.mission_hours,
            "study_spec": spec,
            "workspace": workspace,
            "draft": draft,
        });
        let saved = save_graph(db, &study, "rbd", rbd_id, graph.to_string(), actor_id, !draft).await?;
        if draft {
            // The stored result belonged to the previous graph: it no longer describes this one.
            db.execute(Statement::from_sql_and_values(
                DbBackend::Sqlite,
                "UPDATE rbd_models SET result_json = '{}' WHERE id = ?",
                [saved.into()],
            ))
            .await?;
        }
        new_rbd = Some(saved);
    }
    if let Some(spec) = &input.fta {
        let res = evaluate_ft_spec(spec, &data, input.mission_hours);
        if !res.issues.is_empty() {
            return Err(invalid("SYSTEM_MODEL_INCOMPLETE"));
        }
        let nodes: serde_json::Map<String, serde_json::Value> = spec
            .nodes
            .iter()
            .map(|n| {
                let v = match n.node_type.as_str() {
                    "basic" => serde_json::json!({
                        "kind": "basic",
                        "label": n.label,
                        "p": res.events.iter().find(|x| x.id == n.id).map_or(0.0, |x| x.probability),
                    }),
                    _ => stored_gate(n),
                };
                (n.id.clone(), v)
            })
            .collect();
        let ccf_groups: Vec<serde_json::Value> = spec
            .ccf_groups
            .iter()
            .map(|g| {
                serde_json::json!({
                    "id": g.id,
                    "label": g.label,
                    "model": g.model,
                    "members": g.members,
                    "beta": g.beta,
                    "gamma": g.gamma,
                    "delta": g.delta,
                })
            })
            .collect();
        let workspace = match &input.fta_workspace {
            Some(w) => Some(w.clone()),
            None => load_saved::<FtSpec>(db, "fta_models", fta_id)
                .await?
                .and_then(|m| m.workspace),
        };
        let graph = serde_json::json!({
            "spec_version": 1,
            "top_id": spec.top_id,
            "nodes": nodes,
            "ccf_groups": ccf_groups,
            "mission_hours": input.mission_hours,
            "study_spec": spec,
            "workspace": workspace,
        });
        new_fta = Some(save_graph(db, &study, "fta", fta_id, graph.to_string(), actor_id, true).await?);
    }
    db.execute(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        "UPDATE reliability_studies SET rbd_model_id = ?, fta_model_id = ?, mission_hours = ?,
            row_version = row_version + 1, updated_at = ? WHERE id = ?",
        [
            new_rbd
                .map(sea_orm::Value::from)
                .unwrap_or_else(|| sea_orm::Value::from(None::<i64>)),
            new_fta
                .map(sea_orm::Value::from)
                .unwrap_or_else(|| sea_orm::Value::from(None::<i64>)),
            input.mission_hours.into(),
            crate::clock::now().to_rfc3339().into(),
            study.id.into(),
        ],
    ))
    .await?;
    get_system_model(db, study.id).await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn block(id: &str, label: &str, r: f64, group: &str) -> RbdNode {
        RbdNode {
            id: id.into(),
            label: label.into(),
            node_type: "block".into(),
            children: vec![],
            k: None,
            source: Some(LifeSource::Reliability { value: r }),
            group: Some(group.into()),
            mttr_hours: None,
        }
    }

    fn structure(id: &str, t: &str, children: &[&str], k: Option<i64>) -> RbdNode {
        RbdNode {
            id: id.into(),
            label: id.into(),
            node_type: t.into(),
            children: children.iter().map(|c| c.to_string()).collect(),
            k,
            source: None,
            group: None,
            mttr_hours: None,
        }
    }

    /// The pumping station of the approved mockup: two trains in parallel (1 out of 2), each
    /// motor 0.83 · coupling 0.92 · pump 0.41 in series.
    fn station() -> RbdSpec {
        RbdSpec {
            root_id: "station".into(),
            nodes: vec![
                structure("station", "parallel", &["t1", "t2"], Some(1)),
                structure("t1", "series", &["m1", "c1", "p1"], None),
                structure("t2", "series", &["m2", "c2", "p2"], None),
                block("m1", "Moteur M-101", 0.83, "Moteurs"),
                block("c1", "Accouplement 1", 0.92, "Accouplements"),
                block("p1", "Pompe P-101", 0.41, "Pompes"),
                block("m2", "Moteur M-102", 0.83, "Moteurs"),
                block("c2", "Accouplement 2", 0.92, "Accouplements"),
                block("p2", "Pompe P-102", 0.41, "Pompes"),
            ],
        }
    }

    #[test]
    fn station_rbd_matches_hand_calculation() {
        let r = evaluate_rbd_spec(&station(), &SourceData::default(), 8760.0);
        assert!(r.issues.is_empty(), "{:?}", r.issues);
        let train = 0.83 * 0.92 * 0.41;
        let rs = 1.0 - (1.0 - train) * (1.0 - train);
        assert!((r.system_reliability.unwrap() - rs).abs() < 1e-12);
        let t1 = r.nodes.iter().find(|n| n.id == "t1").unwrap();
        assert!((t1.reliability - train).abs() < 1e-12);
        // Birnbaum of P-101 = ∂Rs/∂R_p1 = (1 − R_t2) · m1 · c1.
        let p1 = r.nodes.iter().find(|n| n.id == "p1").unwrap();
        assert!((p1.birnbaum.unwrap() - (1.0 - train) * 0.83 * 0.92).abs() < 1e-12);
        let ic = p1.birnbaum.unwrap() * (1.0 - 0.41) / (1.0 - rs);
        assert!((p1.criticality.unwrap() - ic).abs() < 1e-12);
        assert_eq!(r.groups[0].group, "Pompes", "pumps dominate the unreliability");
        assert!((r.groups.iter().map(|g| g.share).sum::<f64>() - 1.0).abs() < 1e-12);
    }

    #[test]
    fn rbd_interpretation_names_the_weakest_block_and_single_points() {
        let r = evaluate_rbd_spec(&station(), &SourceData::default(), 8760.0);
        let i = r.interpretation.as_ref().expect("interpretation");
        // Redundant trains: no single block fails the station; a pump is the weakest block.
        assert!(i.single_point_labels.is_empty());
        assert!(i.weakest_block_label.as_deref().is_some_and(|l| l.starts_with("Pompe")));
        assert!((i.mission_unreliability - (1.0 - r.system_reliability.unwrap())).abs() < 1e-15);
        // One train alone: every block is a single point of failure, the pump first.
        let mut one = station();
        one.root_id = "t1".into();
        let r = evaluate_rbd_spec(&one, &SourceData::default(), 8760.0);
        let i = r.interpretation.expect("interpretation");
        assert_eq!(i.single_point_labels.first().map(String::as_str), Some("Pompe P-101"));
        assert_eq!(i.single_point_labels.len(), 3);
    }

    #[test]
    fn fault_tree_interpretation_names_the_dominant_cut_set() {
        // Top = (A AND B) OR C: cut sets {C} 0.05 and {A, B} 0.02.
        let cut = |ids: &[&str], p: f64| CutSetResult {
            event_ids: ids.iter().map(|s| s.to_string()).collect(),
            labels: ids.iter().map(|s| format!("Event {s}")).collect(),
            probability: p,
        };
        let ev = |id: &str, fv: f64| EventResult {
            id: id.into(),
            label: format!("Event {id}"),
            probability: 0.1,
            birnbaum: 0.0,
            fussell_vesely: fv,
            risk_achievement_worth: 1.0,
            basis: None,
            independent_probability: None,
            common_cause_group: None,
        };
        let top = 1.0 - (1.0 - 0.02) * (1.0 - 0.05);
        let i = interpret_ft(
            top,
            &[cut(&["a", "b"], 0.02), cut(&["c"], 0.05)],
            &[ev("a", 0.29), ev("b", 0.29), ev("c", 0.73)],
        );
        assert_eq!(i.dominant_cut_set_labels, vec!["Event c".to_string()]);
        assert!((i.dominant_cut_set_share.unwrap() - 0.05 / top).abs() < 1e-12);
        assert_eq!(i.single_event_cut_sets, 1);
        assert_eq!(i.top_contributor_label.as_deref(), Some("Event c"));
    }

    #[test]
    fn k_out_of_n_matches_binomial() {
        // 2 out of 3 identical items, R = 0.9: 3R² − 2R³.
        let r = k_out_of_n(2, &[0.9, 0.9, 0.9]);
        assert!((r - (3.0 * 0.81 - 2.0 * 0.729)).abs() < 1e-12);
        assert!((k_out_of_n(1, &[0.9, 0.8]) - (1.0 - 0.1 * 0.2)).abs() < 1e-12);
        assert!((k_out_of_n(2, &[0.9, 0.8]) - 0.72).abs() < 1e-12);
    }

    #[test]
    fn study_fit_blocks_use_the_weibull_reliability_and_report_missing_data() {
        let mut spec = station();
        for n in spec.nodes.iter_mut().filter(|n| n.id.starts_with('p')) {
            n.source = Some(LifeSource::StudyFit);
        }
        let none = evaluate_rbd_spec(&spec, &SourceData::default(), 8760.0);
        assert!(none.system_reliability.is_none());
        assert!(none.issues.iter().any(|i| i.code == "no_fit"));
        let data = SourceData {
            fit: Some((3.04, 4440.0)),
            ..SourceData::default()
        };
        let r = evaluate_rbd_spec(&spec, &data, 1000.0);
        let p1 = r.nodes.iter().find(|n| n.id == "p1").unwrap();
        assert!((p1.reliability - (-(1000.0f64 / 4440.0).powf(3.04)).exp()).abs() < 1e-12);
        assert_eq!(p1.basis.as_ref().unwrap().kind, "study_fit");
        let mut cyc = station();
        cyc.nodes[1].children.push("station".into());
        assert!(evaluate_rbd_spec(&cyc, &SourceData::default(), 10.0)
            .issues
            .iter()
            .any(|i| i.code == "cycle"));
    }

    #[test]
    fn fault_tree_cut_sets_and_importance() {
        // Top = (A AND B) OR C, P(A) = 0.1, P(B) = 0.2, P(C) = 0.05.
        let ev = |id: &str, p: f64| FtNode {
            id: id.into(),
            label: format!("Event {id}"),
            node_type: "basic".into(),
            inputs: vec![],
            source: Some(LifeSource::Probability { value: p }),
            k: None,
        };
        let spec = FtSpec {
            top_id: "top".into(),
            nodes: vec![
                FtNode {
                    id: "top".into(),
                    label: "Perte de transfert".into(),
                    node_type: "or".into(),
                    inputs: vec!["g".into(), "c".into()],
                    source: None,
                    k: None,
                },
                FtNode {
                    id: "g".into(),
                    label: "Deux pompes".into(),
                    node_type: "and".into(),
                    inputs: vec!["a".into(), "b".into()],
                    source: None,
                    k: None,
                },
                ev("a", 0.1),
                ev("b", 0.2),
                ev("c", 0.05),
            ],
            ccf_groups: vec![],
        };
        let r = evaluate_ft_spec(&spec, &SourceData::default(), 8760.0);
        assert!(r.issues.is_empty());
        let top = 0.02 + 0.05 - 0.02 * 0.05;
        assert!((r.top_probability.unwrap() - top).abs() < 1e-12);
        assert_eq!(r.cut_sets.len(), 2);
        assert_eq!(r.cut_sets[0].labels, vec!["Event c".to_string()]);
        let a = r.events.iter().find(|e| e.id == "a").unwrap();
        // Birnbaum(A) = P(B)·(1 − P(C)); FV(A) = 1 − P(top | A = 0)/P(top) = 1 − 0.05/top.
        assert!((a.birnbaum - 0.2 * 0.95).abs() < 1e-12);
        assert!((a.fussell_vesely - (1.0 - 0.05 / top)).abs() < 1e-12);
        assert!((a.risk_achievement_worth - (0.2 + 0.05 - 0.2 * 0.05) / top).abs() < 1e-12);
        let mut bad = spec.clone();
        bad.top_id = "a".into();
        assert!(evaluate_ft_spec(&bad, &SourceData::default(), 1.0)
            .issues
            .iter()
            .any(|i| i.code == "wrong_source"));
    }

    fn ft_basic(id: &str, p: f64) -> FtNode {
        FtNode {
            id: id.into(),
            label: format!("Event {id}"),
            node_type: "basic".into(),
            inputs: vec![],
            source: Some(LifeSource::Probability { value: p }),
            k: None,
        }
    }

    fn ft_gate(id: &str, node_type: &str, inputs: &[&str], k: Option<i64>) -> FtNode {
        FtNode {
            id: id.into(),
            label: format!("Gate {id}"),
            node_type: node_type.into(),
            inputs: inputs.iter().map(|s| (*s).to_string()).collect(),
            source: None,
            k,
        }
    }

    fn pumps(model: &str, members: &[&str], beta: f64, gamma: Option<f64>) -> FtCcfGroup {
        FtCcfGroup {
            id: "ccf1".into(),
            label: "Pumps".into(),
            model: model.into(),
            members: members.iter().map(|s| (*s).to_string()).collect(),
            beta: Some(beta),
            gamma,
            delta: None,
        }
    }

    #[test]
    fn vote_gate_with_a_beta_factor_group() {
        // 2 out of 3 pumps, each p = 0.1, β = 0.1: independent part 0.09, one common event 0.01.
        let spec = FtSpec {
            top_id: "top".into(),
            nodes: vec![
                ft_gate("top", "vote", &["a", "b", "c"], Some(2)),
                ft_basic("a", 0.1),
                ft_basic("b", 0.1),
                ft_basic("c", 0.1),
            ],
            ccf_groups: vec![pumps("beta_factor", &["a", "b", "c"], 0.1, None)],
        };
        let r = evaluate_ft_spec(&spec, &SourceData::default(), 8760.0);
        assert!(r.issues.is_empty(), "{:?}", r.issues);
        let q: f64 = 0.09;
        let two_of_three = 3.0 * q * q - 2.0 * q * q * q;
        let top = 0.01 + (1.0 - 0.01) * two_of_three;
        assert!((r.top_probability.unwrap() - top).abs() < 1e-12);
        assert_eq!(r.cut_sets.len(), 4);
        assert_eq!(
            r.cut_sets[0].labels,
            vec!["Pumps (Event a, Event b, Event c)".to_string()]
        );
        let a = r.events.iter().find(|e| e.id == "a").unwrap();
        assert!((a.probability - 0.1).abs() < 1e-15);
        assert!((a.independent_probability.unwrap() - q).abs() < 1e-12);
        assert!(a.common_cause_group.is_none());
        let ccf = r.events.iter().find(|e| e.common_cause_group.is_some()).unwrap();
        assert_eq!(ccf.common_cause_group.as_deref(), Some("ccf1"));
        assert!((ccf.probability - 0.01).abs() < 1e-12);
        assert!((ccf.fussell_vesely - (1.0 - two_of_three / top)).abs() < 1e-12);
        assert!((ccf.birnbaum - (1.0 - two_of_three)).abs() < 1e-12);
        assert_eq!(ccf.label, "Pumps (Event a, Event b, Event c)");
    }

    #[test]
    fn inhibit_gate_is_input_and_condition() {
        let spec = FtSpec {
            top_id: "top".into(),
            nodes: vec![
                ft_gate("top", "inhibit", &["a", "c"], None),
                ft_basic("a", 0.1),
                ft_basic("c", 0.05),
            ],
            ccf_groups: vec![],
        };
        let r = evaluate_ft_spec(&spec, &SourceData::default(), 1.0);
        assert!(r.issues.is_empty());
        assert!((r.top_probability.unwrap() - 0.005).abs() < 1e-15);
    }

    #[test]
    fn bad_gates_and_groups_are_reported() {
        let codes = |spec: &FtSpec| -> Vec<String> {
            evaluate_ft_spec(spec, &SourceData::default(), 1.0)
                .issues
                .into_iter()
                .map(|i| format!("{}:{}", i.node_id, i.code))
                .collect()
        };
        let base = |top: FtNode, groups: Vec<FtCcfGroup>| FtSpec {
            top_id: "top".into(),
            nodes: vec![top, ft_basic("a", 0.1), ft_basic("b", 0.1), ft_basic("c", 0.2)],
            ccf_groups: groups,
        };
        assert_eq!(
            codes(&base(ft_gate("top", "vote", &["a", "b"], Some(3)), vec![])),
            ["top:invalid_k"]
        );
        assert_eq!(
            codes(&base(ft_gate("top", "vote", &["a", "b"], None), vec![])),
            ["top:invalid_k"]
        );
        assert_eq!(
            codes(&base(ft_gate("top", "inhibit", &["a", "b", "c"], None), vec![])),
            ["top:invalid_inhibit"]
        );
        assert_eq!(
            codes(&base(ft_gate("top", "and", &["a", "a"], None), vec![])),
            ["top:duplicate_input"]
        );
        let or = || ft_gate("top", "or", &["a", "b", "c"], None);
        assert_eq!(
            codes(&base(or(), vec![pumps("beta_factor", &["a"], 0.1, None)])),
            ["ccf1:invalid_ccf_group"]
        );
        assert_eq!(
            codes(&base(or(), vec![pumps("beta_factor", &["a", "top"], 0.1, None)])),
            ["ccf1:invalid_ccf_group"]
        );
        assert_eq!(
            codes(&base(or(), vec![pumps("beta_factor", &["a", "b"], 1.5, None)])),
            ["ccf1:invalid_ccf_factor"]
        );
        assert_eq!(
            codes(&base(or(), vec![pumps("mgl", &["a", "b", "c"], 0.1, None)])),
            ["ccf1:invalid_ccf_factor"]
        );
        assert_eq!(
            codes(&base(or(), vec![pumps("beta_factor", &["a", "c"], 0.1, None)])),
            ["ccf1:ccf_unequal"]
        );
        let mut padded = pumps("beta_factor", &["a", "b"], 0.1, None);
        padded.id = " ccf1".into();
        assert_eq!(codes(&base(or(), vec![padded])), [" ccf1:duplicate_id"]);
        let mut reserved = base(
            ft_gate("top", "or", &["ccf:x", "b"], None),
            vec![pumps("beta_factor", &["ccf:x", "b"], 0.1, None)],
        );
        reserved.nodes[1].id = "ccf:x".into();
        assert_eq!(codes(&reserved), ["ccf:x:duplicate_id"]);
        let mut no_beta = pumps("beta_factor", &["a", "b"], 0.1, None);
        no_beta.beta = None;
        assert_eq!(codes(&base(or(), vec![no_beta])), ["ccf1:invalid_ccf_factor"]);
        let mut twice = pumps("beta_factor", &["b", "a"], 0.1, None);
        twice.id = "ccf2".into();
        assert_eq!(
            codes(&base(or(), vec![pumps("beta_factor", &["a", "b"], 0.1, None), twice])),
            ["ccf2:invalid_ccf_group"]
        );
        // MGL on two members needs β only.
        assert!(codes(&base(
            ft_gate("top", "vote", &["a", "b"], Some(2)),
            vec![pumps("mgl", &["a", "b"], 0.1, None)]
        ))
        .is_empty());
    }
}
