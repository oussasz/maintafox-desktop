//! Availability models of a study (RAMS 0.9.4): a Markov availability model of a repairable
//! architecture and a stochastic Petri net simulation of a redundancy, both saved with the study.
//!
//! The analyst picks an architecture instead of typing a chain (CMMS Advisor, 2026-12-10):
//! `n` identical units (1–4) of which `k` are needed, in active redundancy (all run) or in cold
//! standby (`k` run, the others wait without ageing and may fail to start), `r` shared repair
//! crews, and a β-factor common cause in active redundancy (all running units fail together at
//! `β·λ`; independent failures at `(1 − β)·λ` per unit, so a unit's total rate stays `λ`).
//!
//! - **Markov** (IEC 61165): a continuous-time chain on the number of failed units, solved by
//!   [`advanced::evaluate_markov`] (steady state, availability, failure frequency, mean up and
//!   down times). Constant rates: `λ = 1 / mean up time`, `μ = 1 / mean down time` (failure →
//!   return to service, waiting included, IEC 61703). A custom chain typed by the analyst is
//!   solved the same way.
//! - **Petri** (IEC 62551): the same architecture as a stochastic Petri net, simulated over the
//!   mission. Places: running units, standby units, failed units waiting for a crew, units in
//!   repair, free crews. Timed transitions with one clock per token: failure (Weibull or
//!   exponential life, renewed as good as new by repair), end of repair (exponential), common
//!   cause (exponential, takes every running unit). Immediate transitions: start of a standby
//!   unit while fewer than `k` run (fails with the start-failure probability; the unit then
//!   joins the repair queue), start of a repair while a crew is free. Results as the block
//!   diagram simulation ([`advanced::Spread`]) plus crew occupancy and waiting for a crew. With
//!   an exponential life the long-run Markov value of the same architecture is given beside it.
//!
//! Both models give the inherent availability: planned maintenance is not in them. Units keep
//! running and failing while the system is down (conservative, the same in both models).
//!
//! Saving writes the model, its inputs, its seed and its results to `markov_models` /
//! `mc_models` and links it to the study; the values the inputs came from (equipment figures,
//! study fit, period) are copied at that moment, so a validated revision never recomputes and
//! never moves when new failures are recorded.

use std::collections::BTreeMap;

use rand::rngs::StdRng;
use rand::{Rng, SeedableRng};
use sea_orm::{ConnectionTrait, DatabaseConnection, DbBackend, Statement, TransactionTrait};
use serde::{Deserialize, Serialize};

use crate::errors::{AppError, AppResult};
use crate::reliability::life_metrics::ln_gamma;
use crate::reliability::markov_mc::domain::{
    CreateMarkovModelInput, CreateMcModelInput, UpdateMarkovModelInput, UpdateMcModelInput,
};
use crate::reliability::markov_mc::guardrails::{load_guardrails, GuardrailFlags};
use crate::reliability::markov_mc::queries as model_queries;
use crate::reliability::study::advanced::{
    evaluate_markov, spread, MarkovInput, MarkovResult, MarkovState, MarkovTransition, Spread,
};
use crate::reliability::study::analysis::HOURS_PER_YEAR;
use crate::reliability::study::store::{ensure_editable, get, get_study, StudyModel, REVISION_DRAFT, STUDY_ACTIVE};
use crate::reliability::study::system_model::{get_system_model, load_source_data, SourceData, SystemModel};

pub const MODE_ACTIVE: &str = "active";
pub const MODE_STANDBY: &str = "standby";
pub const MAX_UNITS: u32 = 4;
/// Trials of a redundancy simulation (CMMS Advisor: 2,000 by default, 500 to 10,000).
pub const MIN_TRIALS: i64 = 500;
pub const MAX_TRIALS: i64 = 10_000;
/// Bounds of a mean time (up, down, Weibull η), hours: keeps the rates of a chain within what the
/// solver resolves, and a simulation finite.
pub const MIN_TIME_HOURS: f64 = 0.1;
pub const MAX_TIME_HOURS: f64 = 10_000_000.0;
/// Shape bounds of a Weibull life.
pub const MIN_WEIBULL_SHAPE: f64 = 0.1;
pub const MAX_WEIBULL_SHAPE: f64 = 20.0;
/// Longest simulated mission, hours (about 114 years).
pub const MAX_MISSION_HOURS: f64 = 1_000_000.0;
/// Cap on the expected events of one simulation (trials × mission × units × total rate), so a
/// request cannot hold a worker for minutes.
pub const MAX_SIMULATION_EVENTS: f64 = 50_000_000.0;
/// Largest seed a client keeps exactly (2^53 − 1, a JavaScript safe integer).
pub const MAX_SEED: u64 = 9_007_199_254_740_991;
/// Longest state id or label of a typed chain.
const MAX_LABEL_CHARS: usize = 80;
/// Graph kinds stored in `markov_models` / `mc_models` for a study model.
pub const KIND_STUDY_MARKOV: &str = "study_availability_markov";
pub const KIND_STUDY_PETRI: &str = "study_redundancy_petri";
/// Architecture presets of the Markov model (the screen's choice, kept to show it again).
pub const MARKOV_TEMPLATES: [&str; 5] = ["single", "active_1oo2", "standby", "two_of_three", "custom"];

fn invalid(code: &str) -> AppError {
    AppError::ValidationFailed(vec![code.to_string()])
}

fn positive(v: f64) -> bool {
    v.is_finite() && v > 0.0
}

/// A mean time within [`MIN_TIME_HOURS`, `MAX_TIME_HOURS`].
fn time_ok(v: f64) -> bool {
    v.is_finite() && (MIN_TIME_HOURS..=MAX_TIME_HOURS).contains(&v)
}

// ── Inputs ──────────────────────────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Architecture {
    /// `active` | `standby` (cold).
    pub mode: String,
    /// Identical units, 1–4.
    pub units: u32,
    /// Units needed for the system to deliver its function.
    pub required: u32,
    /// Repair crews shared by the units.
    pub crews: u32,
    /// Probability that a standby unit fails to start (cold standby only).
    #[serde(default)]
    pub start_failure: f64,
    /// β-factor of the common cause (active redundancy of 2 units or more only).
    #[serde(default)]
    pub common_cause_beta: f64,
}

impl Architecture {
    pub fn validate(&self) -> AppResult<()> {
        let n = self.units;
        let standby = self.mode == MODE_STANDBY;
        let ok = (self.mode == MODE_ACTIVE || standby)
            && (1..=MAX_UNITS).contains(&n)
            && (1..=n).contains(&self.required)
            && (1..=n).contains(&self.crews)
            && (!standby || self.required < n)
            && self.start_failure.is_finite()
            && (0.0..1.0).contains(&self.start_failure)
            && (standby || self.start_failure == 0.0)
            && self.common_cause_beta.is_finite()
            && (0.0..1.0).contains(&self.common_cause_beta)
            && ((!standby && n >= 2) || self.common_cause_beta == 0.0);
        if ok {
            Ok(())
        } else {
            Err(invalid("AVAILABILITY_ARCHITECTURE_INVALID"))
        }
    }

    fn is_standby(&self) -> bool {
        self.mode == MODE_STANDBY
    }
}

/// Mean times of one unit, in hours.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
pub struct UnitTimes {
    /// Mean up time (time in service between failures).
    pub mean_up_hours: f64,
    /// Mean down time: failure → return to service, waiting for parts and people included.
    pub mean_down_hours: f64,
}

impl UnitTimes {
    fn validate(&self) -> AppResult<()> {
        if time_ok(self.mean_up_hours) && time_ok(self.mean_down_hours) {
            Ok(())
        } else {
            Err(invalid("AVAILABILITY_TIME_INVALID"))
        }
    }
}

/// The Markov model of a study.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct MarkovModelSpec {
    /// One of [`MARKOV_TEMPLATES`].
    pub template: String,
    /// Architecture and unit times (every template but `custom`).
    #[serde(default)]
    pub architecture: Option<Architecture>,
    #[serde(default)]
    pub times: Option<UnitTimes>,
    /// Chain typed by the analyst (`custom`).
    #[serde(default)]
    pub custom: Option<MarkovInput>,
    /// Equipment of the study whose figures filled the times (copied when saved).
    #[serde(default)]
    pub source_equipment_id: Option<i64>,
    /// Layout of the Markov workspace (position of each state, result blocks, notes), stored
    /// beside the model and opaque to the engine. It never changes the result.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub workspace: Option<serde_json::Value>,
}

/// Largest stored workspace layout, bytes of its JSON (a chain has at most a few dozen states).
const MAX_WORKSPACE_BYTES: usize = 64 * 1024;

/// A stored workspace is a JSON object of bounded size: it is synced with the study.
pub(crate) fn validate_workspace(w: &Option<serde_json::Value>) -> AppResult<()> {
    let Some(w) = w else { return Ok(()) };
    let size = serde_json::to_string(w).map(|t| t.len()).unwrap_or(usize::MAX);
    if w.is_object() && size <= MAX_WORKSPACE_BYTES {
        Ok(())
    } else {
        Err(invalid("AVAILABILITY_WORKSPACE_INVALID"))
    }
}

/// Life of one unit in the redundancy simulation.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum UnitLife {
    Exponential { mean_up_hours: f64 },
    Weibull { beta: f64, eta: f64 },
}

impl UnitLife {
    fn validate(&self) -> AppResult<()> {
        if let UnitLife::Weibull { beta, .. } = self {
            if !(beta.is_finite() && (MIN_WEIBULL_SHAPE..=MAX_WEIBULL_SHAPE).contains(beta)) {
                return Err(invalid("AVAILABILITY_WEIBULL_SHAPE_INVALID"));
            }
        }
        let ok = match self {
            UnitLife::Exponential { mean_up_hours } => time_ok(*mean_up_hours),
            UnitLife::Weibull { eta, .. } => time_ok(*eta),
        };
        if ok {
            Ok(())
        } else {
            Err(invalid("AVAILABILITY_TIME_INVALID"))
        }
    }

    /// Weibull `(β, η)` of the life (an exponential life is β = 1).
    fn weibull(&self) -> (f64, f64) {
        match self {
            UnitLife::Exponential { mean_up_hours } => (1.0, *mean_up_hours),
            UnitLife::Weibull { beta, eta } => (*beta, *eta),
        }
    }

    /// Mean life `η·Γ(1 + 1/β)`.
    pub fn mean_hours(&self) -> f64 {
        let (beta, eta) = self.weibull();
        eta * ln_gamma(1.0 + 1.0 / beta).exp()
    }
}

/// The Petri net (redundancy simulation) model of a study.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct PetriModelSpec {
    pub architecture: Architecture,
    pub life: UnitLife,
    /// Mean down time of a unit (exponential repair), hours.
    pub mean_down_hours: f64,
    pub mission_hours: f64,
    pub trials: i64,
    pub seed: u64,
    /// The life is the study Weibull fit (copied when saved).
    #[serde(default)]
    pub life_from_study_fit: bool,
    /// Equipment of the study whose figures filled the times (copied when saved).
    #[serde(default)]
    pub source_equipment_id: Option<i64>,
    /// Layout of the Petri workspace (position of each place and transition, result blocks,
    /// notes), stored beside the model and opaque to the simulation. It never changes the result.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub workspace: Option<serde_json::Value>,
}

// ── Markov ──────────────────────────────────────────────────────────────────────────────────

/// Continuous-time chain of an architecture on the number of failed units (state `f{j}`, `j`
/// failed; its label is `j`). See the module documentation for the rules.
pub fn redundancy_chain(arch: &Architecture, times: &UnitTimes) -> AppResult<MarkovInput> {
    arch.validate()?;
    times.validate()?;
    let n = arch.units as usize;
    let k = arch.required as usize;
    let r = arch.crews as usize;
    let lambda = 1.0 / times.mean_up_hours;
    let mu = 1.0 / times.mean_down_hours;
    let beta = arch.common_cause_beta;
    let p = arch.start_failure;
    let mut rates: BTreeMap<(usize, usize), f64> = BTreeMap::new();
    let mut add = |i: usize, j: usize, v: f64| {
        if i != j && v > 0.0 {
            *rates.entry((i, j)).or_insert(0.0) += v;
        }
    };
    for j in 0..=n {
        let alive = n - j;
        if arch.is_standby() {
            let running = alive.min(k);
            let standby = alive - running;
            if running > 0 {
                // A running unit fails; standby units are started one after the other until one
                // starts (each start fails with probability p and that unit waits for repair).
                let rate = running as f64 * lambda;
                let mut reach = 1.0;
                for i in 0..standby {
                    add(j, j + 1 + i, rate * reach * (1.0 - p));
                    reach *= p;
                }
                add(j, j + 1 + standby, rate * reach);
            }
        } else if alive >= 2 {
            add(j, j + 1, alive as f64 * (1.0 - beta) * lambda);
            add(j, n, beta * lambda);
        } else if alive == 1 {
            add(j, n, lambda);
        }
        if j >= 1 {
            let rate = j.min(r) as f64 * mu;
            // A repaired standby unit goes back to standby; when fewer than k run it is started
            // at once and that start can fail (it then stays failed: no change of state).
            if arch.is_standby() && alive < k {
                add(j, j - 1, rate * (1.0 - p));
            } else {
                add(j, j - 1, rate);
            }
        }
    }
    Ok(MarkovInput {
        states: (0..=n)
            .map(|j| MarkovState {
                id: format!("f{j}"),
                label: j.to_string(),
                up: n - j >= k,
            })
            .collect(),
        transitions: rates
            .into_iter()
            .map(|((i, j), v)| MarkovTransition {
                from: format!("f{i}"),
                to: format!("f{j}"),
                rate_per_hour: v,
            })
            .collect(),
    })
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MarkovModelResult {
    /// The chain solved (generated from the architecture, or typed).
    pub chain: MarkovInput,
    pub solution: MarkovResult,
    /// `(1 − A)` in hours per year.
    pub unavailability_hours_per_year: f64,
}

pub fn evaluate_markov_model_spec(spec: &MarkovModelSpec, max_states: usize) -> AppResult<MarkovModelResult> {
    validate_workspace(&spec.workspace)?;
    if !MARKOV_TEMPLATES.contains(&spec.template.as_str()) {
        return Err(invalid("AVAILABILITY_TEMPLATE_INVALID"));
    }
    let chain = if spec.template == "custom" {
        let chain = spec
            .custom
            .clone()
            .ok_or_else(|| invalid("AVAILABILITY_TEMPLATE_INVALID"))?;
        // Stored and synced with the study: bounded size.
        let n = chain.states.len();
        let long = |t: &str| t.chars().count() > MAX_LABEL_CHARS;
        if chain.transitions.len() > n * n || chain.states.iter().any(|s| long(&s.id) || long(&s.label)) {
            return Err(invalid("AVAILABILITY_CHAIN_TOO_LARGE"));
        }
        // Rates as the mean times of the templates allow: within what the solver resolves.
        let rate_ok = |r: f64| r.is_finite() && (1.0 / MAX_TIME_HOURS..=1.0 / MIN_TIME_HOURS).contains(&r);
        if chain.transitions.iter().any(|t| !rate_ok(t.rate_per_hour)) {
            return Err(invalid("AVAILABILITY_RATE_INVALID"));
        }
        chain
    } else {
        let (Some(arch), Some(times)) = (&spec.architecture, &spec.times) else {
            return Err(invalid("AVAILABILITY_TEMPLATE_INVALID"));
        };
        redundancy_chain(arch, times)?
    };
    let solution = evaluate_markov(&chain, max_states)?;
    let unavailability_hours_per_year = (1.0 - solution.availability).max(0.0) * HOURS_PER_YEAR;
    Ok(MarkovModelResult {
        chain,
        solution,
        unavailability_hours_per_year,
    })
}

// ── Petri net simulation ────────────────────────────────────────────────────────────────────

/// Long-run Markov value of the same architecture (exponential life only).
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
pub struct MarkovReference {
    pub availability: f64,
    pub failures_per_year: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PetriResult {
    pub trials: i64,
    pub seed: u64,
    pub mission_hours: f64,
    pub availability: Spread,
    pub system_failures: Spread,
    pub downtime_hours: Spread,
    /// Mean system failures per year over the mission.
    pub failures_per_year: f64,
    /// Mean system downtime per system failure, hours (`None` when no system failure).
    pub mean_down_time_hours: Option<f64>,
    /// Share of trials without any system failure over the mission.
    pub mission_reliability: f64,
    /// Mean share of the crews' time spent repairing (0–1).
    pub crew_occupancy: f64,
    /// Mean share of the mission with at least one failed unit waiting for a crew (0–1).
    pub waiting_share: f64,
    /// Mean unit failures per trial (common cause counted per unit).
    pub unit_failures: f64,
    /// Mean failed starts of standby units per trial.
    pub failed_starts: f64,
    pub markov_reference: Option<MarkovReference>,
}

fn exp_sample(rng: &mut StdRng, mean: f64) -> f64 {
    let u: f64 = rng.gen::<f64>().max(f64::MIN_POSITIVE);
    -mean * u.ln()
}

/// Index and value of the smallest clock.
fn first_clock(clocks: &[f64]) -> (usize, f64) {
    clocks.iter().enumerate().fold(
        (usize::MAX, f64::INFINITY),
        |acc, (i, &v)| if v < acc.1 { (i, v) } else { acc },
    )
}

/// Simulate the redundancy Petri net (pure, deterministic for a seed).
#[allow(clippy::too_many_lines)]
pub fn simulate_petri(spec: &PetriModelSpec, max_trials: i64) -> AppResult<PetriResult> {
    validate_workspace(&spec.workspace)?;
    let arch = &spec.architecture;
    arch.validate()?;
    spec.life.validate()?;
    if !time_ok(spec.mean_down_hours) {
        return Err(invalid("AVAILABILITY_TIME_INVALID"));
    }
    if !positive(spec.mission_hours) || spec.mission_hours > MAX_MISSION_HOURS {
        return Err(invalid("SIMULATION_MISSION_INVALID"));
    }
    if spec.trials < MIN_TRIALS || spec.trials > MAX_TRIALS.min(max_trials) {
        return Err(invalid("SIMULATION_TRIALS_INVALID"));
    }
    if spec.seed > MAX_SEED {
        return Err(invalid("AVAILABILITY_SEED_INVALID"));
    }
    // Expected events: failures and repairs of every unit over the mission, in every trial.
    let events = spec.trials as f64
        * spec.mission_hours
        * f64::from(arch.units)
        * (1.0 / spec.life.mean_hours() + 1.0 / spec.mean_down_hours);
    if events > MAX_SIMULATION_EVENTS {
        return Err(invalid("SIMULATION_TOO_LONG"));
    }
    let n = arch.units as usize;
    let k = arch.required as usize;
    let crews_total = arch.crews as usize;
    let p = arch.start_failure;
    let ccf = arch.common_cause_beta;
    let mission = spec.mission_hours;
    let mean_life = spec.life.mean_hours();
    let (wb_beta, wb_eta) = spec.life.weibull();
    // Independent failures carry (1 − β) of the rate: the mean independent life is the mean life
    // divided by (1 − β) (scale of the Weibull), the common cause the rest (exponential).
    let indep_eta = wb_eta / (1.0 - ccf);
    let ccf_mean = if ccf > 0.0 { Some(mean_life / ccf) } else { None };
    let life = |rng: &mut StdRng, t: f64| {
        let u: f64 = rng.gen::<f64>().max(f64::MIN_POSITIVE);
        t + indep_eta * (-u.ln()).powf(1.0 / wb_beta)
    };
    let mut rng = StdRng::seed_from_u64(spec.seed);
    let trials = spec.trials as usize;
    let mut avail = Vec::with_capacity(trials);
    let mut sys_fail = Vec::with_capacity(trials);
    let mut downtime = Vec::with_capacity(trials);
    let (mut survived, mut occupancy, mut waiting) = (0_i64, 0.0, 0.0);
    let (mut unit_failures, mut failed_starts) = (0_i64, 0_i64);
    for _ in 0..trials {
        let mut t = 0.0;
        // Marking: running units (failure clocks), standby, failed waiting, in repair (end
        // clocks), free crews.
        let first = if arch.is_standby() { k } else { n };
        let mut running: Vec<f64> = (0..first).map(|_| life(&mut rng, 0.0)).collect();
        let mut standby = n - first;
        let mut failed = 0_usize;
        let mut repair: Vec<f64> = Vec::new();
        let mut crews = crews_total;
        let mut system_up = running.len() >= k;
        let (mut uptime, mut busy, mut wait) = (0.0, 0.0, 0.0);
        let mut failures = 0_i64;
        loop {
            // Immediate transitions until none is enabled.
            loop {
                if standby > 0 && running.len() < k {
                    standby -= 1;
                    if rng.gen::<f64>() < p {
                        failed += 1;
                        failed_starts += 1;
                    } else {
                        let c = life(&mut rng, t);
                        running.push(c);
                    }
                    continue;
                }
                if failed > 0 && crews > 0 {
                    failed -= 1;
                    crews -= 1;
                    repair.push(t + exp_sample(&mut rng, spec.mean_down_hours));
                    continue;
                }
                break;
            }
            let now_up = running.len() >= k;
            if system_up && !now_up {
                failures += 1;
            }
            system_up = now_up;
            // Common cause: memoryless, drawn again at each step while a unit runs.
            let ccf_at = match ccf_mean {
                Some(m) if !running.is_empty() => t + exp_sample(&mut rng, m),
                _ => f64::INFINITY,
            };
            let (fi, fail_at) = first_clock(&running);
            let (ri, repair_at) = first_clock(&repair);
            let next = ccf_at.min(fail_at).min(repair_at).min(mission);
            let dt = next - t;
            if system_up {
                uptime += dt;
            }
            busy += (crews_total - crews) as f64 * dt;
            if failed > 0 {
                wait += dt;
            }
            t = next;
            if t >= mission {
                break;
            }
            if next == ccf_at {
                unit_failures += running.len() as i64;
                failed += running.len();
                running.clear();
            } else if next == fail_at {
                running.swap_remove(fi);
                failed += 1;
                unit_failures += 1;
            } else {
                repair.swap_remove(ri);
                crews += 1;
                if arch.is_standby() {
                    standby += 1;
                } else {
                    let c = life(&mut rng, t);
                    running.push(c);
                }
            }
        }
        if failures == 0 {
            survived += 1;
        }
        avail.push(uptime / mission);
        sys_fail.push(failures as f64);
        downtime.push(mission - uptime);
        occupancy += busy / (mission * crews_total as f64);
        waiting += wait / mission;
    }
    let total_failures: f64 = sys_fail.iter().sum();
    let total_down: f64 = downtime.iter().sum();
    let tn = trials as f64;
    let markov_reference = match spec.life {
        UnitLife::Exponential { mean_up_hours } => {
            let chain = redundancy_chain(
                arch,
                &UnitTimes {
                    mean_up_hours,
                    mean_down_hours: spec.mean_down_hours,
                },
            )?;
            let m = evaluate_markov(&chain, (MAX_UNITS + 1) as usize)?;
            Some(MarkovReference {
                availability: m.availability,
                failures_per_year: m.failures_per_year,
            })
        }
        UnitLife::Weibull { .. } => None,
    };
    Ok(PetriResult {
        trials: spec.trials,
        seed: spec.seed,
        mission_hours: mission,
        failures_per_year: total_failures / tn * HOURS_PER_YEAR / mission,
        mean_down_time_hours: (total_failures > 0.0).then(|| total_down / total_failures),
        mission_reliability: survived as f64 / tn,
        crew_occupancy: occupancy / tn,
        waiting_share: waiting / tn,
        unit_failures: unit_failures as f64 / tn,
        failed_starts: failed_starts as f64 / tn,
        availability: spread(avail),
        system_failures: spread(sys_fail),
        downtime_hours: spread(downtime),
        markov_reference,
    })
}

// ── Saved models ────────────────────────────────────────────────────────────────────────────

/// The values the inputs of a saved model came from, copied when it was saved.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
pub struct CapturedSource {
    pub captured_at: String,
    pub period_start: String,
    pub period_end: String,
    #[serde(default)]
    pub equipment_id: Option<i64>,
    #[serde(default)]
    pub asset_code: Option<String>,
    #[serde(default)]
    pub asset_name: Option<String>,
    #[serde(default)]
    pub failures: Option<i64>,
    #[serde(default)]
    pub hours: Option<f64>,
    #[serde(default)]
    pub mtbf_hours: Option<f64>,
    #[serde(default)]
    pub mean_down_time_hours: Option<f64>,
    #[serde(default)]
    pub calendar_basis: Option<bool>,
    /// Study Weibull fit `(β, η)` when the life came from it.
    #[serde(default)]
    pub fit: Option<(f64, f64)>,
}

#[derive(Debug, Clone, Serialize)]
pub struct SavedAvailabilityModel<S, R> {
    pub model_id: i64,
    pub row_version: i64,
    pub title: String,
    pub spec: S,
    pub result: R,
    pub source: CapturedSource,
    pub saved_at: String,
}

#[derive(Debug, Deserialize)]
struct StoredAvailability<S> {
    kind: String,
    study_spec: S,
    source: CapturedSource,
}

/// A saved study model, or `None` when the link is empty or the stored row is not one.
pub async fn load_saved_availability<S, R>(
    db: &impl ConnectionTrait,
    table: &str,
    kind: &str,
    id: Option<i64>,
) -> AppResult<Option<SavedAvailabilityModel<S, R>>>
where
    S: for<'de> Deserialize<'de>,
    R: for<'de> Deserialize<'de>,
{
    let Some(id) = id else { return Ok(None) };
    let Some(r) = db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            format!("SELECT id, row_version, title, graph_json, result_json, updated_at FROM {table} WHERE id = ?"),
            [id.into()],
        ))
        .await?
    else {
        return Ok(None);
    };
    let graph: String = get(&r, "graph_json")?;
    let result: String = get(&r, "result_json")?;
    let (Ok(stored), Ok(result)) = (
        serde_json::from_str::<StoredAvailability<S>>(&graph),
        serde_json::from_str::<R>(&result),
    ) else {
        return Ok(None);
    };
    if stored.kind != kind {
        return Ok(None);
    }
    Ok(Some(SavedAvailabilityModel {
        model_id: get(&r, "id")?,
        row_version: get(&r, "row_version")?,
        title: get(&r, "title")?,
        spec: stored.study_spec,
        result,
        source: stored.source,
        saved_at: get(&r, "updated_at")?,
    }))
}

#[derive(Debug, Clone, Deserialize)]
pub struct SaveAvailabilityModelsInput {
    pub study_id: i64,
    #[serde(default)]
    pub markov: Option<MarkovModelSpec>,
    #[serde(default)]
    pub petri: Option<PetriModelSpec>,
    /// Takes the saved Markov model off the study (the model row is kept).
    #[serde(default)]
    pub clear_markov: bool,
    #[serde(default)]
    pub clear_petri: bool,
}

fn capture(
    study_period: (&str, &str),
    data: &SourceData,
    equipment_id: Option<i64>,
    fit: bool,
) -> AppResult<CapturedSource> {
    let mut c = CapturedSource {
        captured_at: crate::clock::now().to_rfc3339(),
        period_start: study_period.0.to_string(),
        period_end: study_period.1.to_string(),
        ..CapturedSource::default()
    };
    if let Some(id) = equipment_id {
        let e = data
            .equipment
            .get(&id)
            .ok_or_else(|| invalid("AVAILABILITY_SOURCE_NOT_IN_STUDY"))?;
        c.equipment_id = Some(id);
        c.asset_code = Some(e.asset_code.clone());
        c.asset_name = Some(e.asset_name.clone());
        // What the captured MTBF was computed from.
        c.failures = Some(e.mtbf_failures);
        c.hours = Some(e.hours);
        c.mtbf_hours = e.mtbf_hours;
        c.mean_down_time_hours = e.mean_down_time_hours;
        c.calendar_basis = Some(e.calendar_basis);
    }
    if fit {
        c.fit = Some(data.fit.ok_or_else(|| invalid("AVAILABILITY_NO_STUDY_FIT"))?);
    }
    Ok(c)
}

async fn study_availability_links(db: &impl ConnectionTrait, study_id: i64) -> AppResult<(Option<i64>, Option<i64>)> {
    let r = db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT markov_model_id, mc_model_id FROM reliability_studies WHERE id = ?",
            [study_id.into()],
        ))
        .await?
        .ok_or_else(|| AppError::NotFound {
            entity: "reliability_study".into(),
            id: study_id.to_string(),
        })?;
    Ok((get(&r, "markov_model_id")?, get(&r, "mc_model_id")?))
}

pub type SavedMarkovModel = SavedAvailabilityModel<MarkovModelSpec, MarkovModelResult>;
pub type SavedPetriModel = SavedAvailabilityModel<PetriModelSpec, PetriResult>;

/// Saved Markov and Petri models of a study (for the system model).
pub async fn load_study_availability(
    db: &impl ConnectionTrait,
    study_id: i64,
) -> AppResult<(Option<SavedMarkovModel>, Option<SavedPetriModel>)> {
    let (markov_id, mc_id) = study_availability_links(db, study_id).await?;
    Ok((
        load_saved_availability(db, "markov_models", KIND_STUDY_MARKOV, markov_id).await?,
        load_saved_availability(db, "mc_models", KIND_STUDY_PETRI, mc_id).await?,
    ))
}

async fn current_row_version(db: &impl ConnectionTrait, table: &str, id: Option<i64>) -> AppResult<Option<(i64, i64)>> {
    let Some(id) = id else { return Ok(None) };
    Ok(db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            format!("SELECT row_version FROM {table} WHERE id = ?"),
            [id.into()],
        ))
        .await?
        .map(|r| get::<i64>(&r, "row_version"))
        .transpose()?
        .map(|v| (id, v)))
}

fn graph_json<S: Serialize>(kind: &str, spec: &S, source: &CapturedSource) -> String {
    serde_json::json!({
        "spec_version": 1,
        "kind": kind,
        "study_spec": spec,
        "source": source,
    })
    .to_string()
}

async fn store_result(db: &impl ConnectionTrait, table: &str, id: i64, result_json: String) -> AppResult<()> {
    db.execute(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        format!("UPDATE {table} SET result_json = ?, row_version = row_version + 1, updated_at = ? WHERE id = ?"),
        [result_json.into(), crate::clock::now().to_rfc3339().into(), id.into()],
    ))
    .await?;
    Ok(())
}

fn tool_disabled() -> AppError {
    AppError::ValidationFailed(vec![
        "GATE_REL_ADVANCED_TOOL_DISABLED: Advanced reliability tools are disabled.".into(),
    ])
}

/// What a save writes for one model, computed before anything is written.
struct PreparedModel<S> {
    spec: S,
    result_json: String,
    source: CapturedSource,
}

pub async fn save_availability_models(
    db: &DatabaseConnection,
    input: SaveAvailabilityModelsInput,
    actor_id: i64,
) -> AppResult<SystemModel> {
    let study = get_study(db, input.study_id).await?;
    ensure_editable(&study)?;

    // 1. Everything is computed and checked first: an invalid model writes nothing.
    let mut markov: Option<PreparedModel<MarkovModelSpec>> = None;
    let mut petri: Option<PreparedModel<PetriModelSpec>> = None;
    let mut first_asset = None;
    if input.markov.is_some() || input.petri.is_some() {
        let flags: GuardrailFlags = load_guardrails(db).await?;
        let (data, _) = load_source_data(db, &study).await?;
        first_asset = Some(
            study
                .assets
                .first()
                .ok_or_else(|| invalid("STUDY_NO_ASSETS"))?
                .equipment_id,
        );
        let period = (study.period_start.as_str(), study.period_end.as_str());
        if let Some(spec) = &input.markov {
            if !flags.markov_enabled {
                return Err(tool_disabled());
            }
            let result = evaluate_markov_model_spec(spec, flags.markov_max_states.max(2) as usize)?;
            markov = Some(PreparedModel {
                spec: spec.clone(),
                result_json: serde_json::to_string(&result)?,
                source: capture(period, &data, spec.source_equipment_id, false)?,
            });
        }
        if let Some(spec) = &input.petri {
            if !flags.monte_carlo_enabled {
                return Err(tool_disabled());
            }
            let mut spec = spec.clone();
            if spec.life_from_study_fit {
                // The stored source says "study fit": the life is that fit, whatever was sent.
                let (beta, eta) = data.fit.ok_or_else(|| invalid("AVAILABILITY_NO_STUDY_FIT"))?;
                spec.life = UnitLife::Weibull { beta, eta };
            }
            let source = capture(period, &data, spec.source_equipment_id, spec.life_from_study_fit)?;
            let max_trials = flags.mc_max_trials.max(1);
            let sim_spec = spec.clone();
            // CPU-bound: off the async runtime.
            let result = tokio::task::spawn_blocking(move || simulate_petri(&sim_spec, max_trials))
                .await
                .map_err(|e| AppError::SyncError(format!("simulation task: {e}")))??;
            petri = Some(PreparedModel {
                spec,
                result_json: serde_json::to_string(&result)?,
                source,
            });
        }
    }

    // 2. One transaction: the models and the study link are written together or not at all. The
    // study may have been validated (here or by sync) while the simulation ran: re-read inside
    // the transaction, and the link update below is guarded again.
    let txn = db.begin().await?;
    let study = get_study(&txn, study.id).await?;
    ensure_editable(&study)?;
    // The links as they are now, inside the transaction (sync or another save may have changed them).
    let (markov_id, mc_id) = study_availability_links(&txn, study.id).await?;
    let mut new_markov = if input.clear_markov { None } else { markov_id };
    let mut new_mc = if input.clear_petri { None } else { mc_id };
    let title_of = |what: &str| format!("{what} · {}", study.title);

    if let Some(mut m) = markov {
        // A save that sends no layout (the classic form) keeps the one already stored.
        if m.spec.workspace.is_none() {
            m.spec.workspace = load_saved_availability::<MarkovModelSpec, MarkovModelResult>(
                &txn,
                "markov_models",
                KIND_STUDY_MARKOV,
                markov_id,
            )
            .await?
            .and_then(|saved| saved.spec.workspace);
        }
        let graph = graph_json(KIND_STUDY_MARKOV, &m.spec, &m.source);
        let equipment_id = m.spec.source_equipment_id.or(first_asset).unwrap_or_default();
        let id = match current_row_version(&txn, "markov_models", markov_id).await? {
            Some((id, v)) => {
                model_queries::update_markov_model(
                    &txn,
                    UpdateMarkovModelInput {
                        id,
                        expected_row_version: v,
                        title: Some(title_of("Markov")),
                        graph_json: Some(graph),
                        status: None,
                    },
                )
                .await?
                .id
            }
            None => {
                model_queries::create_markov_model(
                    &txn,
                    Some(actor_id),
                    CreateMarkovModelInput {
                        equipment_id,
                        title: title_of("Markov"),
                        graph_json: Some(graph),
                        status: None,
                    },
                )
                .await?
                .id
            }
        };
        store_result(&txn, "markov_models", id, m.result_json).await?;
        new_markov = Some(id);
    }

    if let Some(mut m) = petri {
        // A save that sends no layout keeps the one already stored.
        if m.spec.workspace.is_none() {
            m.spec.workspace =
                load_saved_availability::<PetriModelSpec, PetriResult>(&txn, "mc_models", KIND_STUDY_PETRI, mc_id)
                    .await?
                    .and_then(|saved| saved.spec.workspace);
        }
        let graph = graph_json(KIND_STUDY_PETRI, &m.spec, &m.source);
        let equipment_id = m.spec.source_equipment_id.or(first_asset).unwrap_or_default();
        // The seed is at most 2^53 − 1 (checked by the simulation), so it fits an i64.
        let seed = i64::try_from(m.spec.seed).map_err(|_| invalid("AVAILABILITY_SEED_INVALID"))?;
        let id = match current_row_version(&txn, "mc_models", mc_id).await? {
            Some((id, v)) => {
                model_queries::update_mc_model(
                    &txn,
                    UpdateMcModelInput {
                        id,
                        expected_row_version: v,
                        title: Some(title_of("Petri")),
                        graph_json: Some(graph),
                        trials: Some(m.spec.trials),
                        seed: Some(seed),
                        status: None,
                    },
                )
                .await?
                .id
            }
            None => {
                model_queries::create_mc_model(
                    &txn,
                    Some(actor_id),
                    CreateMcModelInput {
                        equipment_id,
                        title: title_of("Petri"),
                        graph_json: Some(graph),
                        trials: Some(m.spec.trials),
                        seed: Some(seed),
                        status: None,
                    },
                )
                .await?
                .id
            }
        };
        store_result(&txn, "mc_models", id, m.result_json).await?;
        new_mc = Some(id);
    }

    let linked = txn
        .execute(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "UPDATE reliability_studies SET markov_model_id = ?, mc_model_id = ?,
                row_version = row_version + 1, updated_at = ?
             WHERE id = ? AND status = ? AND revision_state = ?",
            [
                new_markov
                    .map(sea_orm::Value::from)
                    .unwrap_or_else(|| sea_orm::Value::from(None::<i64>)),
                new_mc
                    .map(sea_orm::Value::from)
                    .unwrap_or_else(|| sea_orm::Value::from(None::<i64>)),
                crate::clock::now().to_rfc3339().into(),
                study.id.into(),
                STUDY_ACTIVE.into(),
                REVISION_DRAFT.into(),
            ],
        ))
        .await?;
    if linked.rows_affected() == 0 {
        // Dropping the transaction rolls the model writes back.
        let now = get_study(&txn, study.id).await?;
        ensure_editable(&now)?;
        return Err(invalid("STUDY_VALIDATED"));
    }
    txn.commit().await?;
    get_system_model(db, study.id).await
}

/// Refuses a change through the general Markov / Monte Carlo commands to a model a study uses:
/// the study's own tab saves it, with its inputs and figures; an outside edit would leave the
/// study pointing at a model it can no longer read.
pub async fn ensure_not_study_model(db: &impl ConnectionTrait, model: StudyModel) -> AppResult<()> {
    let (column, id) = model.link();
    let linked = db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            format!("SELECT 1 AS one FROM reliability_studies WHERE {column} = ? LIMIT 1"),
            [id.into()],
        ))
        .await?;
    if linked.is_some() {
        return Err(invalid("AVAILABILITY_MODEL_OF_STUDY"));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn arch(mode: &str, n: u32, k: u32, r: u32, p: f64, beta: f64) -> Architecture {
        Architecture {
            mode: mode.into(),
            units: n,
            required: k,
            crews: r,
            start_failure: p,
            common_cause_beta: beta,
        }
    }

    const TIMES: UnitTimes = UnitTimes {
        mean_up_hours: 500.0,
        mean_down_hours: 50.0,
    };

    fn availability(a: &Architecture) -> f64 {
        evaluate_markov(&redundancy_chain(a, &TIMES).unwrap(), 8)
            .unwrap()
            .availability
    }

    fn rate(chain: &MarkovInput, from: &str, to: &str) -> f64 {
        chain
            .transitions
            .iter()
            .find(|t| t.from == from && t.to == to)
            .map_or(0.0, |t| t.rate_per_hour)
    }

    #[test]
    fn single_unit_is_mut_over_mut_plus_mdt() {
        let a = availability(&arch(MODE_ACTIVE, 1, 1, 1, 0.0, 0.0));
        assert!((a - 500.0 / 550.0).abs() < 1e-12);
    }

    #[test]
    fn one_out_of_two_with_one_crew_matches_closed_form() {
        let (l, m) = (1.0 / 500.0, 1.0 / 50.0);
        let p2 = 2.0 * l * l / (m * m);
        let closed = 1.0 - p2 / (1.0 + 2.0 * l / m + p2);
        assert!((availability(&arch(MODE_ACTIVE, 2, 1, 1, 0.0, 0.0)) - closed).abs() < 1e-12);
        // A second crew helps.
        assert!(availability(&arch(MODE_ACTIVE, 2, 1, 2, 0.0, 0.0)) > closed);
    }

    #[test]
    fn common_cause_keeps_unit_rate_and_lowers_availability() {
        let c = redundancy_chain(&arch(MODE_ACTIVE, 2, 1, 1, 0.0, 0.1), &TIMES).unwrap();
        let l = 1.0 / 500.0;
        assert!((rate(&c, "f0", "f1") - 2.0 * 0.9 * l).abs() < 1e-15);
        assert!((rate(&c, "f0", "f2") - 0.1 * l).abs() < 1e-15);
        assert!((rate(&c, "f1", "f2") - l).abs() < 1e-15);
        assert!(
            availability(&arch(MODE_ACTIVE, 2, 1, 1, 0.0, 0.1)) < availability(&arch(MODE_ACTIVE, 2, 1, 1, 0.0, 0.0))
        );
    }

    #[test]
    fn cold_standby_chain_with_start_failure() {
        let c = redundancy_chain(&arch(MODE_STANDBY, 2, 1, 1, 0.05, 0.0), &TIMES).unwrap();
        let (l, m) = (1.0 / 500.0, 1.0 / 50.0);
        assert!((rate(&c, "f0", "f1") - l * 0.95).abs() < 1e-15);
        assert!((rate(&c, "f0", "f2") - l * 0.05).abs() < 1e-15);
        assert!((rate(&c, "f1", "f2") - l).abs() < 1e-15);
        assert!((rate(&c, "f1", "f0") - m).abs() < 1e-15);
        assert!((rate(&c, "f2", "f1") - m * 0.95).abs() < 1e-15);
        // A perfect standby beats active redundancy (the waiting unit does not age).
        assert!(
            availability(&arch(MODE_STANDBY, 2, 1, 1, 0.0, 0.0)) > availability(&arch(MODE_ACTIVE, 2, 1, 1, 0.0, 0.0))
        );
    }

    #[test]
    fn two_out_of_three_states_up_with_at_most_one_failed() {
        let c = redundancy_chain(&arch(MODE_ACTIVE, 3, 2, 1, 0.0, 0.0), &TIMES).unwrap();
        let up: Vec<bool> = c.states.iter().map(|s| s.up).collect();
        assert_eq!(up, vec![true, true, false, false]);
    }

    #[test]
    fn invalid_architectures_are_refused() {
        for a in [
            arch("warm", 2, 1, 1, 0.0, 0.0),
            arch(MODE_ACTIVE, 5, 1, 1, 0.0, 0.0),
            arch(MODE_ACTIVE, 2, 3, 1, 0.0, 0.0),
            arch(MODE_STANDBY, 2, 2, 1, 0.0, 0.0),
            arch(MODE_ACTIVE, 2, 1, 1, 0.1, 0.0),
            arch(MODE_STANDBY, 2, 1, 1, 0.0, 0.1),
            arch(MODE_ACTIVE, 1, 1, 1, 0.0, 0.1),
            arch(MODE_STANDBY, 2, 1, 1, 1.0, 0.0),
        ] {
            assert!(a.validate().is_err(), "{a:?}");
        }
    }

    fn petri(a: Architecture, life: UnitLife) -> PetriModelSpec {
        PetriModelSpec {
            architecture: a,
            life,
            mean_down_hours: 50.0,
            mission_hours: 200_000.0,
            trials: 500,
            seed: 42,
            life_from_study_fit: false,
            source_equipment_id: None,
            workspace: None,
        }
    }

    /// The simulated net agrees with the Markov chain of the same architecture (exponential life,
    /// long mission), for every architecture the screen offers.
    #[test]
    fn petri_simulation_matches_markov() {
        for a in [
            arch(MODE_ACTIVE, 1, 1, 1, 0.0, 0.0),
            arch(MODE_ACTIVE, 2, 1, 1, 0.0, 0.0),
            arch(MODE_ACTIVE, 2, 1, 2, 0.0, 0.0),
            arch(MODE_ACTIVE, 2, 1, 1, 0.0, 0.05),
            arch(MODE_STANDBY, 2, 1, 1, 0.05, 0.0),
            arch(MODE_ACTIVE, 3, 2, 1, 0.0, 0.0),
            arch(MODE_STANDBY, 4, 2, 2, 0.1, 0.0),
        ] {
            let r = simulate_petri(
                &petri(a.clone(), UnitLife::Exponential { mean_up_hours: 500.0 }),
                1_000_000,
            )
            .unwrap();
            let m = r.markov_reference.unwrap();
            assert!(
                (r.availability.mean - m.availability).abs() < 0.002,
                "{a:?}: {} vs {}",
                r.availability.mean,
                m.availability
            );
            let rel = (r.failures_per_year - m.failures_per_year).abs() / m.failures_per_year;
            assert!(rel < 0.05, "{a:?}: {} vs {}", r.failures_per_year, m.failures_per_year);
        }
    }

    #[test]
    fn petri_is_reproducible_and_reports_crews() {
        let spec = petri(
            arch(MODE_ACTIVE, 2, 1, 1, 0.0, 0.0),
            UnitLife::Weibull { beta: 2.5, eta: 600.0 },
        );
        let a = simulate_petri(&spec, 1_000_000).unwrap();
        let b = simulate_petri(&spec, 1_000_000).unwrap();
        assert_eq!(a.availability, b.availability);
        assert!(a.markov_reference.is_none());
        assert!(a.crew_occupancy > 0.0 && a.crew_occupancy < 1.0);
        assert!(a.waiting_share >= 0.0 && a.waiting_share < a.crew_occupancy);
        assert!(a.failed_starts == 0.0);
    }

    #[test]
    fn petri_refuses_trials_outside_the_range() {
        let mut spec = petri(
            arch(MODE_ACTIVE, 2, 1, 1, 0.0, 0.0),
            UnitLife::Exponential { mean_up_hours: 500.0 },
        );
        spec.trials = 100;
        assert!(simulate_petri(&spec, 1_000_000).is_err());
        spec.trials = 2_000;
        assert!(simulate_petri(&spec, 1_000).is_err());
    }

    #[test]
    fn petri_refuses_unbounded_work_and_unsafe_seeds() {
        let base = petri(
            arch(MODE_ACTIVE, 2, 1, 1, 0.0, 0.0),
            UnitLife::Exponential { mean_up_hours: 500.0 },
        );
        let err = |spec: &PetriModelSpec| match simulate_petri(spec, 1_000_000) {
            Err(AppError::ValidationFailed(codes)) => codes[0].clone(),
            other => panic!("expected a refusal, got {other:?}"),
        };
        let mut spec = base.clone();
        spec.mission_hours = MAX_MISSION_HOURS * 2.0;
        assert_eq!(err(&spec), "SIMULATION_MISSION_INVALID");
        let mut spec = base.clone();
        spec.mean_down_hours = 0.5;
        spec.mission_hours = MAX_MISSION_HOURS;
        spec.trials = 10_000;
        assert_eq!(err(&spec), "SIMULATION_TOO_LONG");
        let mut spec = base.clone();
        spec.seed = MAX_SEED + 1;
        assert_eq!(err(&spec), "AVAILABILITY_SEED_INVALID");
        let mut spec = base;
        spec.mean_down_hours = MAX_TIME_HOURS * 10.0;
        assert_eq!(err(&spec), "AVAILABILITY_TIME_INVALID");
    }

    #[test]
    fn markov_refuses_out_of_range_times_and_oversized_chains() {
        let spec = MarkovModelSpec {
            template: "single".into(),
            architecture: Some(arch(MODE_ACTIVE, 1, 1, 1, 0.0, 0.0)),
            times: Some(UnitTimes {
                mean_up_hours: 0.01,
                mean_down_hours: 10.0,
            }),
            custom: None,
            source_equipment_id: None,
            workspace: None,
        };
        assert!(evaluate_markov_model_spec(&spec, 32).is_err());
        let state = |id: &str, up: bool| MarkovState {
            id: id.into(),
            label: "x".repeat(MAX_LABEL_CHARS + 1),
            up,
        };
        let custom = MarkovModelSpec {
            template: "custom".into(),
            architecture: None,
            times: None,
            custom: Some(MarkovInput {
                states: vec![state("a", true), state("b", false)],
                transitions: vec![
                    MarkovTransition {
                        from: "a".into(),
                        to: "b".into(),
                        rate_per_hour: 0.01,
                    },
                    MarkovTransition {
                        from: "b".into(),
                        to: "a".into(),
                        rate_per_hour: 0.1,
                    },
                ],
            }),
            source_equipment_id: None,
            workspace: None,
        };
        match evaluate_markov_model_spec(&custom, 32) {
            Err(AppError::ValidationFailed(codes)) => assert_eq!(codes[0], "AVAILABILITY_CHAIN_TOO_LARGE"),
            other => panic!("expected a refusal, got {other:?}"),
        }
    }

    #[test]
    fn markov_workspace_is_bounded_and_never_changes_the_result() {
        let base = MarkovModelSpec {
            template: "single".into(),
            architecture: Some(arch(MODE_ACTIVE, 1, 1, 1, 0.0, 0.0)),
            times: Some(UnitTimes {
                mean_up_hours: 1000.0,
                mean_down_hours: 10.0,
            }),
            custom: None,
            source_equipment_id: None,
            workspace: None,
        };
        let plain = evaluate_markov_model_spec(&base, 32).expect("evaluates");
        let mut with_layout = base.clone();
        with_layout.workspace = Some(serde_json::json!({ "version": 1, "positions": { "f0": { "x": 1, "y": 2 } } }));
        let laid_out = evaluate_markov_model_spec(&with_layout, 32).expect("evaluates");
        assert_eq!(plain.solution.availability, laid_out.solution.availability);
        // The layout survives a round trip through the stored JSON; a missing one stays missing.
        let back: MarkovModelSpec = serde_json::from_str(&serde_json::to_string(&with_layout).unwrap()).unwrap();
        assert_eq!(back, with_layout);
        let old: MarkovModelSpec = serde_json::from_str(&serde_json::to_string(&base).unwrap()).unwrap();
        assert!(old.workspace.is_none());
        // Not an object, or too large: refused.
        for bad in [
            serde_json::json!("text"),
            serde_json::json!([1, 2]),
            serde_json::json!({ "pad": "x".repeat(MAX_WORKSPACE_BYTES) }),
        ] {
            let mut spec = base.clone();
            spec.workspace = Some(bad);
            match evaluate_markov_model_spec(&spec, 32) {
                Err(AppError::ValidationFailed(codes)) => assert_eq!(codes[0], "AVAILABILITY_WORKSPACE_INVALID"),
                other => panic!("expected a refusal, got {other:?}"),
            }
        }
    }

    #[test]
    fn petri_workspace_is_bounded_and_never_changes_the_result() {
        let base = petri(
            arch(MODE_ACTIVE, 2, 1, 1, 0.0, 0.0),
            UnitLife::Exponential { mean_up_hours: 500.0 },
        );
        let plain = simulate_petri(&base, 1_000_000).expect("simulates");
        let mut with_layout = base.clone();
        with_layout.workspace = Some(serde_json::json!({ "version": 1, "positions": { "run": { "x": 1, "y": 2 } } }));
        let laid_out = simulate_petri(&with_layout, 1_000_000).expect("simulates");
        assert_eq!(plain.availability.mean, laid_out.availability.mean);
        assert_eq!(plain.system_failures.mean, laid_out.system_failures.mean);
        // The layout survives a round trip through the stored JSON; a missing one stays missing.
        let back: PetriModelSpec = serde_json::from_str(&serde_json::to_string(&with_layout).unwrap()).unwrap();
        assert_eq!(back, with_layout);
        let old: PetriModelSpec = serde_json::from_str(&serde_json::to_string(&base).unwrap()).unwrap();
        assert!(old.workspace.is_none());
        // Not an object, or too large: refused.
        for bad in [
            serde_json::json!("text"),
            serde_json::json!([1, 2]),
            serde_json::json!({ "pad": "x".repeat(MAX_WORKSPACE_BYTES) }),
        ] {
            let mut spec = base.clone();
            spec.workspace = Some(bad);
            match simulate_petri(&spec, 1_000_000) {
                Err(AppError::ValidationFailed(codes)) => assert_eq!(codes[0], "AVAILABILITY_WORKSPACE_INVALID"),
                other => panic!("expected a refusal, got {other:?}"),
            }
        }
    }

    #[test]
    fn typed_chain_rates_and_weibull_shape_are_bounded() {
        let state = |id: &str, up: bool| MarkovState {
            id: id.into(),
            label: id.into(),
            up,
        };
        let custom = |rate: f64| MarkovModelSpec {
            template: "custom".into(),
            architecture: None,
            times: None,
            custom: Some(MarkovInput {
                states: vec![state("a", true), state("b", false)],
                transitions: vec![
                    MarkovTransition {
                        from: "a".into(),
                        to: "b".into(),
                        rate_per_hour: rate,
                    },
                    MarkovTransition {
                        from: "b".into(),
                        to: "a".into(),
                        rate_per_hour: 0.1,
                    },
                ],
            }),
            source_equipment_id: None,
            workspace: None,
        };
        assert!(evaluate_markov_model_spec(&custom(0.01), 32).is_ok());
        for rate in [0.0, 1e-9, 100.0, f64::NAN] {
            match evaluate_markov_model_spec(&custom(rate), 32) {
                Err(AppError::ValidationFailed(codes)) => assert_eq!(codes[0], "AVAILABILITY_RATE_INVALID"),
                other => panic!("expected a refusal for {rate}, got {other:?}"),
            }
        }
        match (UnitLife::Weibull { beta: 30.0, eta: 500.0 }).validate() {
            Err(AppError::ValidationFailed(codes)) => assert_eq!(codes[0], "AVAILABILITY_WEIBULL_SHAPE_INVALID"),
            other => panic!("expected a refusal, got {other:?}"),
        }
    }

    #[test]
    fn weibull_mean_life() {
        let l = UnitLife::Weibull { beta: 1.0, eta: 700.0 };
        assert!((l.mean_hours() - 700.0).abs() < 1e-9);
        let l = UnitLife::Weibull { beta: 2.0, eta: 1000.0 };
        assert!((l.mean_hours() - 886.226_925_452_758).abs() < 1e-6);
    }
}
