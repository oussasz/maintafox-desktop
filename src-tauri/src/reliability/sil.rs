//! Safety instrumented function (SIF): average probability of dangerous failure on demand
//! (PFDavg), average frequency of dangerous failure (PFH) and the safety integrity level (SIL)
//! they reach, per IEC 61508 (parts 1, 2 and 6) and IEC 61511.
//!
//! A SIF is a series of subsystems (sensors, logic solver, final elements). Each subsystem has `N`
//! identical channels in `MooN` voting: the function needs `M` working channels, so it is lost when
//! `N − M + 1` channels are failed dangerously (hardware fault tolerance `HFT = N − M`).
//!
//! **Exact calculation** (what the result reports first). Each channel is modelled part by part:
//! - dangerous detected failures (`λDD = λD · DC`), revealed at once by the diagnostics and
//!   repaired in `MTTR` (exponential repair): `q(t) = λ/(λ+μ) · (1 − e^{−(λ+μ)t})`, `μ = 1/MTTR`;
//! - dangerous undetected failures revealed by the proof test (`λDU · PTC`), a periodically tested
//!   component: a failure stays hidden until the end of the next proof test, then the channel is
//!   repaired for `MRT` hours and is as good as new. The probability that the channel is found
//!   failed at each test is carried from one test to the next, so the curve is exact for this
//!   model (constant rate, deterministic test and repair durations);
//! - dangerous undetected failures the proof test does not reveal (`λDU · (1 − PTC)`), hidden for
//!   the whole mission time: `q(t) = 1 − e^{−λt}`;
//! - when the channel is taken off line for the test (test duration, not available during the
//!   test), the channel counts as failed for that window.
//!
//! Common-cause failures use the β-factor model of IEC 61508-6 Annex D: `β · λDU` and `βD · λDD`
//! fail every channel of the subsystem at once (a common part in series with the voting), and the
//! channels keep `(1 − β) · λDU`, `(1 − βD) · λDD`. A common undetected failure is revealed by the
//! proof test of any channel: with staggered tests this assumes the test procedure checks and
//! restores every channel when a common-cause failure is found on one (a note says so). A
//! subsystem without redundancy (`M = N`) already fails on one channel, so β is not applied there
//! (as in IEC 61508-6 B.3.2.2.3, `2oo2`).
//!
//! The instantaneous `PFD(t)` of the SIF is `1 − Π(1 − PFDᵢ(t))` over the subsystems; PFDavg is its
//! time average over the mission, integrated piece by piece between test, repair and test-window
//! instants (5-point Gauss–Legendre on pieces of at most a 32nd of the shortest test interval).
//! The average of the product is taken, not the product of the averages: that is the reason the
//! simplified formulas carry the `tCE · tGE` terms.
//!
//! PFH is the time average of the unconditional dangerous failure intensity of the SIF,
//! `w(t) = Σⱼ λⱼ (1 − qⱼ(t)) · Iⱼ(t)` over the undetected-failure parts `j`, where `Iⱼ` is the
//! Birnbaum importance of part `j` (the probability that its failure alone loses the function).
//! Detected failures are assumed to be acted on, as in the IEC 61508-6 B.3.3 formulas: they make
//! channels unavailable but do not count as dangerous failures of the function by themselves. In
//! high demand or continuous mode, a subsystem without fault tolerance must then go to the safe
//! state on a detected dangerous failure (IEC 61508-2 §7.4.5): a note says the result assumes it.
//! The time a channel is off line for its test is not counted in PFH either (a note says so).
//!
//! **Cross-check.** For the architectures tabulated by IEC 61508-6 Annex B (`1oo1`, `1oo2`, `2oo2`,
//! `2oo3`, `1oo3`) with a full proof test, simultaneous tests and no test window, the simplified
//! formulas (B.3.2.2 for PFDavg, B.3.3.2 for PFH) are reported beside the exact values.
//!
//! **SIL.** From PFDavg (low demand, IEC 61508-1 Table 2) or PFH (high demand or continuous,
//! Table 3), limited by the architectural constraints of IEC 61508-2 §7.4.4: Route 1H (safe failure
//! fraction and HFT, Tables 2 and 3 for type A and type B elements) or Route 2H (minimum HFT,
//! §7.4.4.3.1), the latter only once the analyst confirms the failure data come from field feedback
//! at 90 % confidence (§7.4.4.3.3). Subsystems in series: the lowest SIL (§7.4.4.2.3). The SIL
//! claimed is also limited by the systematic capability given for each subsystem (§7.4.2.2,
//! §7.6); without it no SIL is claimed.

use crate::errors::{AppError, AppResult};

/// Subsystems of one SIF.
pub const SIL_MAX_SUBSYSTEMS: usize = 16;
/// Channels of one subsystem.
pub const SIL_MAX_CHANNELS: u32 = 8;
/// Proof tests of one channel over the mission (beyond it the test interval is unrealistic for
/// the mission time).
pub const SIL_MAX_TESTS_PER_CHANNEL: usize = 10_000;
/// Longest mission time, hours (about 114 years).
pub const SIL_MAX_MISSION_HOURS: f64 = 1_000_000.0;
/// Shortest non-zero test, repair or restoration duration, hours (3.6 s).
pub const SIL_MIN_DURATION_HOURS: f64 = 0.001;
/// Shortest proof test interval, hours: a finer one is not a proof test (it would be a
/// diagnostic), and the test count stays far from any integer limit.
pub const SIL_MIN_TEST_INTERVAL_HOURS: f64 = 1.0;
/// Bound on the work of one calculation (points × weighted subsystem operations, see
/// [`subsystem_work`]): about 1 s for the heaviest accepted input in a release build (measured
/// for 16 subsystems of 1oo1 to 4oo8 with test windows).
const MAX_WORK: f64 = 2.5e8;
/// Integration pieces per shortest test interval.
const PIECES_PER_INTERVAL: f64 = 32.0;
/// Integration pieces of one calculation.
const MAX_PIECES: usize = 500_000;
/// Points of the uniform part of the curve.
const CURVE_UNIFORM_POINTS: usize = 200;
/// Breakpoints shown on the curve (left and right values); above it the curve is uniform only.
const CURVE_MAX_BREAKPOINTS: usize = 1_500;
/// Points of the uniform curve when there are too many breakpoints to show.
const CURVE_DENSE_POINTS: usize = 1_500;

const GAUSS_NODES: [f64; 5] = [
    0.0,
    -0.538_469_310_105_683_1,
    0.538_469_310_105_683_1,
    -0.906_179_845_938_664,
    0.906_179_845_938_664,
];
const GAUSS_WEIGHTS: [f64; 5] = [
    0.568_888_888_888_888_9,
    0.478_628_670_499_366_5,
    0.478_628_670_499_366_5,
    0.236_926_885_056_189_1,
    0.236_926_885_056_189_1,
];

#[derive(Debug, Clone, Copy, serde::Deserialize, serde::Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum DemandMode {
    /// Low demand: at most one demand per year (IEC 61508-4 §3.5.16); SIL from PFDavg.
    Low,
    /// High demand or continuous mode; SIL from PFH.
    High,
}

#[derive(Debug, Clone, Copy, serde::Deserialize, serde::Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ElementType {
    /// Type A: failure modes of all parts well defined, behaviour under fault fully known, field
    /// data dependable (IEC 61508-2 §7.4.4.1.2).
    TypeA,
    /// Type B: any other element (for example one with a microprocessor).
    TypeB,
}

#[derive(Debug, Clone, Copy, serde::Deserialize, serde::Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ArchitectureRoute {
    /// Safe failure fraction and hardware fault tolerance (IEC 61508-2 §7.4.4.2).
    Route1h,
    /// Minimum hardware fault tolerance with field-feedback failure data (IEC 61508-2 §7.4.4.3).
    Route2h,
}

#[derive(Debug, Clone, serde::Deserialize, serde::Serialize, PartialEq)]
pub struct SifSubsystemInput {
    /// Name printed on the result (for example "Pressure transmitters").
    pub name: String,
    /// `M` of `MooN`: channels needed to perform the function.
    pub voting_m: u32,
    /// `N` of `MooN`: channels installed.
    pub channels_n: u32,
    /// Dangerous failure rate of one channel, per hour (`λD = λDU + λDD`).
    pub lambda_d_per_hour: f64,
    /// Diagnostic coverage of the dangerous failures (0–1): `λDD = λD · DC`.
    pub diagnostic_coverage: f64,
    /// Safe failure rate of one channel, per hour, for the safe failure fraction (Route 1H). Leaves
    /// out "no part" and "no effect" failures (IEC 61508-2 Annex C).
    #[serde(default)]
    pub lambda_s_per_hour: Option<f64>,
    /// Fraction of the undetected dangerous failures that cause common-cause failure (0–1).
    pub beta: f64,
    /// Fraction of the detected dangerous failures that cause common-cause failure (0–1).
    pub beta_d: f64,
    /// Proof test interval `T1`, hours.
    pub proof_test_interval_hours: f64,
    /// Instant of each channel's first proof test, hours from the start of the mission (one value
    /// per channel, for staggered tests). Absent: every channel is first tested at `T1`.
    #[serde(default)]
    pub first_test_hours: Option<Vec<f64>>,
    /// Fraction of the undetected dangerous failures the proof test reveals (0–1).
    pub proof_test_coverage: f64,
    /// Duration of one proof test, hours.
    pub test_duration_hours: f64,
    /// Whether the channel still performs its function during its proof test.
    pub available_during_test: bool,
    /// Mean repair time `MRT` after a failure found by the proof test, hours.
    pub mrt_hours: f64,
    /// Mean time to restoration `MTTR` after a failure revealed by the diagnostics, hours.
    pub mttr_hours: f64,
    /// Type A or B element, for Route 1H.
    #[serde(default)]
    pub element_type: Option<ElementType>,
    /// Systematic capability of the subsystem's elements (SC 1–4, IEC 61508-2 §7.4.2.2, §7.6).
    #[serde(default)]
    pub systematic_capability: Option<u8>,
}

#[derive(Debug, Clone, serde::Deserialize, serde::Serialize, PartialEq)]
pub struct SifInput {
    pub demand_mode: DemandMode,
    /// Mission time (useful life), hours: the undetected failures the proof test does not reveal
    /// stay hidden over it.
    pub mission_time_hours: f64,
    pub route: ArchitectureRoute,
    /// Route 2H: the analyst confirms the failure rates come from field feedback, at a confidence
    /// of at least 90 % (IEC 61508-2 §7.4.4.3.3). Without it Route 2H gives no SIL.
    pub route_2h_data_confirmed: bool,
    /// SIL the function is required to reach (1–4).
    #[serde(default)]
    pub target_sil: Option<u8>,
    pub subsystems: Vec<SifSubsystemInput>,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize, PartialEq)]
pub struct IecSimplified {
    pub pfd_avg: f64,
    pub pfh: f64,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize, PartialEq)]
pub struct SifSubsystemResult {
    pub name: String,
    pub voting_m: u32,
    pub channels_n: u32,
    /// `N − M`.
    pub hardware_fault_tolerance: u32,
    pub pfd_avg: f64,
    pub pfd_max: f64,
    pub pfh: f64,
    /// Share of this subsystem in the sum of the subsystems' PFDavg (low demand) or PFH (high).
    pub contribution: f64,
    /// `(λS + λDD) / (λS + λD)`; absent without a safe failure rate.
    pub safe_failure_fraction: Option<f64>,
    /// Highest SIL the architecture allows (0: not allowed); absent when it cannot be checked.
    pub architecture_sil: Option<u8>,
    /// IEC 61508-6 Annex B simplified formulas, when they apply.
    pub iec_simplified: Option<IecSimplified>,
    /// Why the simplified formulas do not apply.
    pub iec_not_applicable: Option<String>,
    /// Codes of what the reader must know about this subsystem.
    pub notes: Vec<String>,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize, PartialEq)]
pub struct PfdPoint {
    pub t_hours: f64,
    pub pfd: f64,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize, PartialEq)]
pub struct SifResult {
    pub demand_mode: DemandMode,
    pub mission_time_hours: f64,
    pub pfd_avg: f64,
    pub pfd_max: f64,
    pub pfh: f64,
    /// Risk reduction factor `1 / PFDavg` (low demand); absent when PFDavg is 0.
    pub risk_reduction_factor: Option<f64>,
    /// Sum of the subsystems' simplified values, when every subsystem has them (IEC B.3.2.1).
    pub iec_simplified: Option<IecSimplified>,
    /// SIL of PFDavg (low demand) or PFH (high demand): 0 when below SIL 1.
    pub probability_sil: u8,
    /// Lowest architecture SIL of the subsystems; absent when one cannot be checked.
    pub architecture_sil: Option<u8>,
    /// Lowest systematic capability of the subsystems; absent when one is not given.
    pub systematic_capability: Option<u8>,
    /// `min(probability, architecture, systematic capability)`; absent while the architecture or
    /// the systematic capability is not established (Route 2H: data basis not confirmed).
    pub achieved_sil: Option<u8>,
    pub target_sil: Option<u8>,
    pub meets_target: Option<bool>,
    pub subsystems: Vec<SifSubsystemResult>,
    /// Instantaneous PFD of the SIF over the mission (left and right values at each test).
    pub curve: Vec<PfdPoint>,
    pub notes: Vec<String>,
}

fn invalid(code: &str) -> AppError {
    AppError::ValidationFailed(vec![code.to_string()])
}

fn fraction(x: f64) -> bool {
    x.is_finite() && (0.0..=1.0).contains(&x)
}

fn non_negative(x: f64) -> bool {
    x.is_finite() && x >= 0.0
}

fn validate(input: &SifInput) -> AppResult<()> {
    if !(input.mission_time_hours.is_finite()
        && input.mission_time_hours > 0.0
        && input.mission_time_hours <= SIL_MAX_MISSION_HOURS)
    {
        return Err(invalid("GATE_REL_SIL_MISSION_TIME"));
    }
    if input.subsystems.is_empty() || input.subsystems.len() > SIL_MAX_SUBSYSTEMS {
        return Err(invalid("GATE_REL_SIL_SUBSYSTEMS"));
    }
    if input.target_sil.is_some_and(|s| !(1..=4).contains(&s)) {
        return Err(invalid("GATE_REL_SIL_TARGET"));
    }
    for s in &input.subsystems {
        let name = s.name.trim();
        if name.is_empty() || name.chars().count() > 120 {
            return Err(invalid("GATE_REL_SIL_NAME"));
        }
        if s.channels_n == 0 || s.channels_n > SIL_MAX_CHANNELS || s.voting_m == 0 || s.voting_m > s.channels_n {
            return Err(invalid("GATE_REL_SIL_VOTING"));
        }
        if !non_negative(s.lambda_d_per_hour) || s.lambda_s_per_hour.is_some_and(|l| !non_negative(l)) {
            return Err(invalid("GATE_REL_SIL_RATE"));
        }
        if ![s.diagnostic_coverage, s.beta, s.beta_d, s.proof_test_coverage]
            .into_iter()
            .all(fraction)
        {
            return Err(invalid("GATE_REL_SIL_FRACTION"));
        }
        let t1 = s.proof_test_interval_hours;
        if !(t1.is_finite() && t1 >= SIL_MIN_TEST_INTERVAL_HOURS) {
            return Err(invalid("GATE_REL_SIL_TEST_INTERVAL"));
        }
        let duration = |d: f64| non_negative(d) && (d == 0.0 || d >= SIL_MIN_DURATION_HOURS);
        if !duration(s.test_duration_hours) || !duration(s.mrt_hours) || !duration(s.mttr_hours) {
            return Err(invalid("GATE_REL_SIL_TEST_TIMES"));
        }
        // A test and the repair it may lead to fit inside one interval.
        if s.test_duration_hours + s.mrt_hours >= t1 {
            return Err(invalid("GATE_REL_SIL_TEST_TIMES"));
        }
        // A mission shorter than the test interval never sees a test: its average would hide the
        // interval's peak.
        if input.mission_time_hours < t1 {
            return Err(invalid("GATE_REL_SIL_MISSION_SHORTER_THAN_TEST"));
        }
        if let Some(first) = &s.first_test_hours {
            if first.len() != s.channels_n as usize
                || first
                    .iter()
                    .any(|f| !(f.is_finite() && *f > 0.0 && *f <= input.mission_time_hours))
            {
                return Err(invalid("GATE_REL_SIL_FIRST_TEST"));
            }
        }
        let earliest = s
            .first_test_hours
            .as_ref()
            .map_or(t1, |f| f.iter().copied().fold(f64::INFINITY, f64::min));
        // Counted in floating point: no integer conversion before the bound is checked.
        if test_count(earliest, t1, input.mission_time_hours) > SIL_MAX_TESTS_PER_CHANNEL as f64 {
            return Err(invalid("GATE_REL_SIL_TOO_MANY_TESTS"));
        }
        if s.systematic_capability.is_some_and(|c| !(1..=4).contains(&c)) {
            return Err(invalid("GATE_REL_SIL_SYSTEMATIC_CAPABILITY"));
        }
    }
    Ok(())
}

/// Proof tests of a channel first tested at `first` (≤ mission), every `t1`, up to the mission.
fn test_count(first: f64, t1: f64, mission: f64) -> f64 {
    if first > mission {
        return 0.0;
    }
    ((mission - first) / t1).floor() + 1.0
}

/// Weighted cost of one subsystem at one instant: `N³` for the voting distributions (one per
/// channel for the failure intensity) plus a fixed part for the channel states, the common-cause
/// parts and their allocations, which dominates for 1oo1 to 1oo3 (measured).
fn subsystem_work(channels_n: u32) -> f64 {
    f64::from(channels_n).powi(3) + 64.0
}

/// A part revealed only at given instants (end of a proof test), then repaired for `mrt` hours.
#[derive(Debug, Clone)]
struct TestedPart {
    lambda: f64,
    /// Sorted instants at which a failure of the part is found.
    detections: Vec<f64>,
    mrt: f64,
    /// `P(failed)` just before each detection.
    p_found: Vec<f64>,
}

impl TestedPart {
    fn new(lambda: f64, mut detections: Vec<f64>, mrt: f64) -> Self {
        detections.sort_by(f64::total_cmp);
        detections.dedup();
        let mut part = Self {
            lambda,
            detections,
            mrt,
            p_found: Vec::new(),
        };
        let mut p_found = Vec::with_capacity(part.detections.len());
        for k in 0..part.detections.len() {
            let before = if k == 0 {
                -(-lambda * part.detections[0]).exp_m1()
            } else {
                part.after(p_found[k - 1], part.detections[k] - part.detections[k - 1])
            };
            p_found.push(before);
        }
        part.p_found = p_found;
        part
    }

    /// `P(unavailable)` `tau` hours after detection `k`, found failed with probability `p`.
    fn after(&self, p: f64, tau: f64) -> f64 {
        let aged = |x: f64| -(-self.lambda * x).exp_m1();
        if tau < self.mrt {
            p + (1.0 - p) * aged(tau)
        } else {
            p * aged(tau - self.mrt) + (1.0 - p) * aged(tau)
        }
    }

    fn q(&self, t: f64) -> f64 {
        if self.lambda == 0.0 {
            return 0.0;
        }
        // Last detection at or before t.
        let k = self.detections.partition_point(|&d| d <= t);
        if k == 0 {
            -(-self.lambda * t).exp_m1()
        } else {
            self.after(self.p_found[k - 1], t - self.detections[k - 1])
        }
    }
}

/// Detected failures, repaired at rate `1 / mttr` from the start of the mission.
fn q_detected(lambda: f64, mttr: f64, t: f64) -> f64 {
    if lambda == 0.0 || mttr == 0.0 {
        return 0.0;
    }
    let s = lambda + 1.0 / mttr;
    lambda / s * -(-s * t).exp_m1()
}

/// Failures hidden for the whole mission.
fn q_hidden(lambda: f64, t: f64) -> f64 {
    -(-lambda * t).exp_m1()
}

#[derive(Debug, Clone)]
struct Channel {
    dd: f64,
    du_tested: TestedPart,
    du_hidden: f64,
    /// Test windows during which the channel is off line.
    offline: Vec<(f64, f64)>,
}

/// One instant of a channel: the parts' unavailabilities.
#[derive(Debug, Clone, Copy)]
struct ChannelState {
    offline: bool,
    dd: f64,
    du_tested: f64,
    du_hidden: f64,
}

impl ChannelState {
    fn q(self) -> f64 {
        if self.offline {
            return 1.0;
        }
        1.0 - (1.0 - self.dd) * (1.0 - self.du_tested) * (1.0 - self.du_hidden)
    }
}

#[derive(Debug, Clone)]
struct Subsystem {
    m: usize,
    mttr: f64,
    channels: Vec<Channel>,
    /// Common-cause parts (absent without redundancy).
    ccf: Option<(f64, TestedPart, f64)>,
    breakpoints: Vec<f64>,
    shortest_interval: f64,
}

/// `P(exactly k of the channels work)` for `k = 0 … n`.
fn working_distribution(q: impl Iterator<Item = f64>) -> Vec<f64> {
    let mut dist = vec![1.0];
    for qi in q {
        let mut next = vec![0.0; dist.len() + 1];
        for (k, p) in dist.iter().enumerate() {
            next[k] += p * qi;
            next[k + 1] += p * (1.0 - qi);
        }
        dist = next;
    }
    dist
}

/// Value of a subsystem at one instant.
#[derive(Debug, Clone, Copy)]
struct SubsystemValue {
    pfd: f64,
    /// Dangerous (undetected) failure intensity of the subsystem alone.
    w: f64,
}

impl Subsystem {
    fn build(s: &SifSubsystemInput, mission: f64) -> Self {
        let n = s.channels_n as usize;
        let m = s.voting_m as usize;
        let redundant = m < n;
        let lambda_dd = s.lambda_d_per_hour * s.diagnostic_coverage;
        let lambda_du = s.lambda_d_per_hour - lambda_dd;
        let (beta, beta_d) = if redundant { (s.beta, s.beta_d) } else { (0.0, 0.0) };
        let t1 = s.proof_test_interval_hours;
        let firsts: Vec<f64> = s.first_test_hours.clone().unwrap_or_else(|| vec![t1; n]);
        let mut breakpoints = vec![0.0, mission];
        let mut all_detections = Vec::new();
        let mut channels = Vec::with_capacity(n);
        for first in &firsts {
            let mut detections = Vec::new();
            let mut offline = Vec::new();
            // An index, not a running sum: the count is bounded by validation (at most
            // `SIL_MAX_TESTS_PER_CHANNEL`), so the conversion is exact.
            let tests = test_count(*first, t1, mission) as usize;
            for i in 0..tests {
                let start = first + i as f64 * t1;
                let end = start + s.test_duration_hours;
                detections.push(end);
                if !s.available_during_test && s.test_duration_hours > 0.0 {
                    offline.push((start, end));
                }
                breakpoints.extend([start, end, end + s.mrt_hours]);
            }
            all_detections.extend(detections.iter().copied());
            channels.push(Channel {
                dd: (1.0 - beta_d) * lambda_dd,
                du_tested: TestedPart::new(
                    (1.0 - beta) * lambda_du * s.proof_test_coverage,
                    detections,
                    s.mrt_hours,
                ),
                du_hidden: (1.0 - beta) * lambda_du * (1.0 - s.proof_test_coverage),
                offline,
            });
        }
        let ccf = redundant.then(|| {
            (
                beta_d * lambda_dd,
                TestedPart::new(beta * lambda_du * s.proof_test_coverage, all_detections, s.mrt_hours),
                beta * lambda_du * (1.0 - s.proof_test_coverage),
            )
        });
        // The detected-failure unavailability rises from 0 with the time constant of the repair:
        // finer pieces over its first hours, where the integration pieces are far longer.
        if s.mttr_hours > 0.0 {
            breakpoints.extend((-3..=8).map(|k| s.mttr_hours * 2f64.powi(k)));
        }
        breakpoints.retain(|b| *b >= 0.0 && *b <= mission);
        breakpoints.sort_by(f64::total_cmp);
        breakpoints.dedup();
        Self {
            m,
            mttr: s.mttr_hours,
            channels,
            ccf,
            breakpoints,
            shortest_interval: t1,
        }
    }

    fn value(&self, t: f64) -> SubsystemValue {
        let states: Vec<ChannelState> = self
            .channels
            .iter()
            .map(|c| ChannelState {
                // Sorted, disjoint windows.
                offline: {
                    let k = c.offline.partition_point(|w| w.0 <= t);
                    k > 0 && t < c.offline[k - 1].1
                },
                dd: q_detected(c.dd, self.mttr, t),
                du_tested: c.du_tested.q(t),
                du_hidden: q_hidden(c.du_hidden, t),
            })
            .collect();
        let q_channels: Vec<f64> = states.iter().map(|s| s.q()).collect();
        let dist = working_distribution(q_channels.iter().copied());
        let q_ind: f64 = dist.iter().take(self.m).sum();
        let (q_ccf, ccf_parts) = match &self.ccf {
            Some((dd, tested, hidden)) => {
                let parts = [q_detected(*dd, self.mttr, t), tested.q(t), q_hidden(*hidden, t)];
                (1.0 - parts.iter().map(|q| 1.0 - q).product::<f64>(), Some(parts))
            }
            None => (0.0, None),
        };
        let pfd = 1.0 - (1.0 - q_ind) * (1.0 - q_ccf);

        // Undetected failure intensity × Birnbaum importance.
        let mut w = 0.0;
        for (c, (channel, state)) in self.channels.iter().zip(&states).enumerate() {
            if state.offline {
                continue;
            }
            let others = working_distribution(q_channels.iter().enumerate().filter(|(i, _)| *i != c).map(|(_, q)| *q));
            // This channel's failure loses the function when exactly M − 1 others work.
            let critical = others.get(self.m - 1).copied().unwrap_or(0.0) * (1.0 - q_ccf);
            if critical == 0.0 {
                continue;
            }
            let tested_rate = channel.du_tested.lambda * (1.0 - state.du_tested);
            let hidden_rate = channel.du_hidden * (1.0 - state.du_hidden);
            // The part fails while the channel's other parts work.
            w += critical
                * (tested_rate * (1.0 - state.dd) * (1.0 - state.du_hidden)
                    + hidden_rate * (1.0 - state.dd) * (1.0 - state.du_tested));
        }
        if let (Some((_, tested, hidden)), Some([q_dd, q_tested, q_hid])) = (&self.ccf, ccf_parts) {
            let critical = 1.0 - q_ind;
            w += critical
                * (tested.lambda * (1.0 - q_tested) * (1.0 - q_dd) * (1.0 - q_hid)
                    + hidden * (1.0 - q_hid) * (1.0 - q_dd) * (1.0 - q_tested));
        }
        SubsystemValue { pfd, w }
    }
}

/// Value of the SIF and of each subsystem at one instant.
fn sif_value(subsystems: &[Subsystem], t: f64, out: &mut [SubsystemValue]) -> (f64, f64) {
    for (o, s) in out.iter_mut().zip(subsystems) {
        *o = s.value(t);
    }
    let available: f64 = out.iter().map(|v| 1.0 - v.pfd).product();
    let mut w = 0.0;
    for (i, v) in out.iter().enumerate() {
        let others: f64 = out
            .iter()
            .enumerate()
            .filter(|(j, _)| *j != i)
            .map(|(_, o)| 1.0 - o.pfd)
            .product();
        w += others * v.w;
    }
    (1.0 - available, w)
}

/// IEC 61508-6 Annex B simplified formulas (B.3.2.2 PFDavg, B.3.3.2 PFH).
fn iec_simplified(s: &SifSubsystemInput) -> Result<IecSimplified, &'static str> {
    if s.proof_test_coverage < 1.0 {
        return Err("SIL_IEC_PARTIAL_PROOF_TEST");
    }
    if s.test_duration_hours > 0.0 && !s.available_during_test {
        return Err("SIL_IEC_TEST_WINDOW");
    }
    if let Some(first) = &s.first_test_hours {
        if first
            .iter()
            .any(|f| (f - s.proof_test_interval_hours).abs() > 1e-9 * s.proof_test_interval_hours)
        {
            return Err("SIL_IEC_STAGGERED_TESTS");
        }
    }
    let ld = s.lambda_d_per_hour;
    let ldd = ld * s.diagnostic_coverage;
    let ldu = ld - ldd;
    let t1 = s.proof_test_interval_hours;
    let (mrt, mttr) = (s.mrt_hours, s.mttr_hours);
    let (beta, beta_d) = (s.beta, s.beta_d);
    if ld == 0.0 {
        return Ok(IecSimplified { pfd_avg: 0.0, pfh: 0.0 });
    }
    let t_ce = ldu / ld * (t1 / 2.0 + mrt) + ldd / ld * mttr;
    let t_ge = ldu / ld * (t1 / 3.0 + mrt) + ldd / ld * mttr;
    let t_g2e = ldu / ld * (t1 / 4.0 + mrt) + ldd / ld * mttr;
    let ind = (1.0 - beta_d) * ldd + (1.0 - beta) * ldu;
    let ccf_pfd = beta_d * ldd * mttr + beta * ldu * (t1 / 2.0 + mrt);
    let ccf_pfh = beta * ldu;
    let indep_du = (1.0 - beta) * ldu;
    match (s.voting_m, s.channels_n) {
        (1, 1) => Ok(IecSimplified {
            pfd_avg: ld * t_ce,
            pfh: ldu,
        }),
        (1, 2) => Ok(IecSimplified {
            pfd_avg: 2.0 * ind.powi(2) * t_ce * t_ge + ccf_pfd,
            pfh: 2.0 * ind * indep_du * t_ce + ccf_pfh,
        }),
        (2, 2) => Ok(IecSimplified {
            pfd_avg: 2.0 * ld * t_ce,
            pfh: 2.0 * ldu,
        }),
        (2, 3) => Ok(IecSimplified {
            pfd_avg: 6.0 * ind.powi(2) * t_ce * t_ge + ccf_pfd,
            pfh: 6.0 * ind * indep_du * t_ce + ccf_pfh,
        }),
        (1, 3) => Ok(IecSimplified {
            pfd_avg: 6.0 * ind.powi(3) * t_ce * t_ge * t_g2e + ccf_pfd,
            pfh: 6.0 * ind.powi(2) * indep_du * t_ce * t_ge + ccf_pfh,
        }),
        _ => Err("SIL_IEC_ARCHITECTURE_NOT_TABULATED"),
    }
}

/// SIL of PFDavg (IEC 61508-1 Table 2) or PFH (Table 3); 0 below SIL 1.
#[must_use]
pub fn probability_sil(mode: DemandMode, value: f64) -> u8 {
    let upper: [f64; 4] = match mode {
        DemandMode::Low => [1e-4, 1e-3, 1e-2, 1e-1],
        DemandMode::High => [1e-8, 1e-7, 1e-6, 1e-5],
    };
    match upper.iter().position(|u| value < *u) {
        Some(0) => 4,
        Some(1) => 3,
        Some(2) => 2,
        Some(3) => 1,
        _ => 0,
    }
}

/// Highest SIL by Route 1H (IEC 61508-2 Tables 2 and 3): 0 when not allowed.
#[must_use]
pub fn route_1h_sil(element: ElementType, sff: f64, hft: u32) -> u8 {
    let band = if sff < 0.60 {
        0
    } else if sff < 0.90 {
        1
    } else if sff < 0.99 {
        2
    } else {
        3
    };
    let hft = hft.min(2) as usize;
    let table: [[u8; 3]; 4] = match element {
        ElementType::TypeA => [[1, 2, 3], [2, 3, 4], [3, 4, 4], [3, 4, 4]],
        ElementType::TypeB => [[0, 1, 2], [1, 2, 3], [2, 3, 4], [3, 4, 4]],
    };
    table[band][hft]
}

/// Highest SIL by Route 2H (IEC 61508-2 §7.4.4.3.1).
#[must_use]
pub fn route_2h_sil(mode: DemandMode, hft: u32) -> u8 {
    match hft {
        0 => match mode {
            DemandMode::Low => 2,
            DemandMode::High => 1,
        },
        1 => 3,
        _ => 4,
    }
}

/// Integrates the SIF over the mission and builds the result.
pub fn evaluate_sif(input: &SifInput) -> AppResult<SifResult> {
    validate(input)?;
    let mission = input.mission_time_hours;
    let subsystems: Vec<Subsystem> = input.subsystems.iter().map(|s| Subsystem::build(s, mission)).collect();

    let mut breakpoints: Vec<f64> = subsystems.iter().flat_map(|s| s.breakpoints.iter().copied()).collect();
    breakpoints.sort_by(f64::total_cmp);
    breakpoints.dedup();
    let h_max = subsystems
        .iter()
        .map(|s| s.shortest_interval)
        .fold(f64::INFINITY, f64::min)
        .min(mission)
        / PIECES_PER_INTERVAL;
    let mut pieces = 0usize;
    for pair in breakpoints.windows(2) {
        pieces += ((pair[1] - pair[0]) / h_max).ceil().max(1.0) as usize;
    }
    let channel_work: f64 = input.subsystems.iter().map(|s| subsystem_work(s.channels_n)).sum();
    if pieces > MAX_PIECES || pieces as f64 * GAUSS_NODES.len() as f64 * channel_work > MAX_WORK {
        return Err(invalid("GATE_REL_SIL_TOO_FINE"));
    }

    let k = subsystems.len();
    let mut scratch = vec![SubsystemValue { pfd: 0.0, w: 0.0 }; k];
    let mut sum_pfd = 0.0;
    let mut sum_w = 0.0;
    let mut sub_pfd = vec![0.0; k];
    let mut sub_w = vec![0.0; k];
    let mut max_pfd: f64 = 0.0;
    let mut sub_max = vec![0.0f64; k];
    for pair in breakpoints.windows(2) {
        let (a, b) = (pair[0], pair[1]);
        if b <= a {
            continue;
        }
        let count = ((b - a) / h_max).ceil().max(1.0) as usize;
        let h = (b - a) / count as f64;
        for i in 0..count {
            let lo = a + h * i as f64;
            let mid = lo + h / 2.0;
            for (node, weight) in GAUSS_NODES.iter().zip(GAUSS_WEIGHTS) {
                let t = mid + node * h / 2.0;
                let (pfd, w) = sif_value(&subsystems, t, &mut scratch);
                let wt = weight * h / 2.0;
                sum_pfd += wt * pfd;
                sum_w += wt * w;
                max_pfd = max_pfd.max(pfd);
                for (j, v) in scratch.iter().enumerate() {
                    sub_pfd[j] += wt * v.pfd;
                    sub_w[j] += wt * v.w;
                    sub_max[j] = sub_max[j].max(v.pfd);
                }
            }
        }
    }
    // Maxima sit at the edges of the pieces (just before a test, during a test window).
    let eps = |t: f64| 1e-9 * t.abs().max(1.0);
    let mut edge_values = |t: f64| {
        let (pfd, _) = sif_value(&subsystems, t, &mut scratch);
        max_pfd = max_pfd.max(pfd);
        for (j, v) in scratch.iter().enumerate() {
            sub_max[j] = sub_max[j].max(v.pfd);
        }
        pfd
    };
    let mut curve = Vec::new();
    if breakpoints.len() <= CURVE_MAX_BREAKPOINTS {
        for &b in &breakpoints {
            if b > 0.0 {
                curve.push(PfdPoint {
                    t_hours: b,
                    pfd: edge_values((b - eps(b)).max(0.0)),
                });
            }
            if b < mission {
                curve.push(PfdPoint {
                    t_hours: b,
                    pfd: edge_values(b + eps(b)),
                });
            }
        }
        for i in 1..CURVE_UNIFORM_POINTS {
            let t = mission * i as f64 / CURVE_UNIFORM_POINTS as f64;
            if breakpoints.binary_search_by(|b| b.total_cmp(&t)).is_err() {
                curve.push(PfdPoint {
                    t_hours: t,
                    pfd: edge_values(t),
                });
            }
        }
        curve.sort_by(|x, y| x.t_hours.total_cmp(&y.t_hours));
    } else {
        for &b in &breakpoints {
            if b > 0.0 {
                edge_values((b - eps(b)).max(0.0));
            }
            if b < mission {
                edge_values(b + eps(b));
            }
        }
        for i in 0..=CURVE_DENSE_POINTS {
            let t = mission * i as f64 / CURVE_DENSE_POINTS as f64;
            curve.push(PfdPoint {
                t_hours: t,
                pfd: edge_values(t),
            });
        }
    }

    let pfd_avg = sum_pfd / mission;
    let pfh = sum_w / mission;
    let mode = input.demand_mode;
    let sub_pfd_avg: Vec<f64> = sub_pfd.iter().map(|s| s / mission).collect();
    let sub_pfh: Vec<f64> = sub_w.iter().map(|s| s / mission).collect();
    let shares: Vec<f64> = match mode {
        DemandMode::Low => sub_pfd_avg.clone(),
        DemandMode::High => sub_pfh.clone(),
    };
    let share_total: f64 = shares.iter().sum();

    let mut notes = Vec::new();
    let mut results = Vec::with_capacity(k);
    let mut iec_total = Some(IecSimplified { pfd_avg: 0.0, pfh: 0.0 });
    let mut arch_sil: Option<u8> = Some(4);
    let mut sc_sil: Option<u8> = Some(4);
    for (j, s) in input.subsystems.iter().enumerate() {
        let hft = s.channels_n - s.voting_m;
        let t1 = s.proof_test_interval_hours;
        let mut sub_notes = Vec::new();
        if hft == 0 && (s.beta > 0.0 || s.beta_d > 0.0) {
            sub_notes.push("SIL_CCF_NOT_APPLIED_NO_REDUNDANCY".to_string());
        }
        let staggered = s
            .first_test_hours
            .as_ref()
            .is_some_and(|f| f.iter().any(|x| (x - f[0]).abs() > 1e-9 * t1));
        if staggered && hft > 0 && s.beta > 0.0 {
            sub_notes.push("SIL_STAGGERED_CCF_ASSUMES_FULL_RESTORE".to_string());
        }
        // The test cycle is complete when the mission ends on a test of the channel tested last
        // in the cycle (staggered tests: every channel has had its test in the final interval).
        let last_first = s
            .first_test_hours
            .as_ref()
            .map_or(t1, |f| f.iter().copied().fold(0.0, f64::max));
        let cycles = (mission - last_first) / t1;
        if (cycles - cycles.round()).abs() > 1e-9 * cycles.max(1.0) {
            sub_notes.push("SIL_MISSION_NOT_WHOLE_TEST_INTERVALS".to_string());
        }
        let lambda_dd = s.lambda_d_per_hour * s.diagnostic_coverage;
        let lambda_du = s.lambda_d_per_hour - lambda_dd;
        if mode == DemandMode::High {
            // A detected failure that alone loses the function: one channel without fault
            // tolerance, or the common-cause share βD of a redundant subsystem.
            if lambda_dd > 0.0 && (hft == 0 || s.beta_d > 0.0) {
                sub_notes.push("SIL_PFH_ASSUMES_DD_SAFE_STATE".to_string());
            }
            if !s.available_during_test && s.test_duration_hours > 0.0 {
                sub_notes.push("SIL_PFH_EXCLUDES_TEST_WINDOWS".to_string());
            }
        }
        let sff = s.lambda_s_per_hour.and_then(|ls| {
            let total = ls + s.lambda_d_per_hour;
            (total > 0.0).then(|| (ls + lambda_dd) / total)
        });
        let architecture = match input.route {
            ArchitectureRoute::Route1h => {
                if s.element_type.is_none() {
                    sub_notes.push("SIL_ELEMENT_TYPE_UNKNOWN".to_string());
                }
                if sff.is_none() {
                    sub_notes.push("SIL_SFF_UNKNOWN".to_string());
                }
                match (s.element_type, sff) {
                    (Some(e), Some(f)) => Some(route_1h_sil(e, f, hft)),
                    _ => None,
                }
            }
            ArchitectureRoute::Route2h => {
                if s.element_type == Some(ElementType::TypeB) && s.diagnostic_coverage < 0.6 {
                    sub_notes.push("SIL_ROUTE_2H_TYPE_B_DC_BELOW_60".to_string());
                }
                // Route 2H rests on field-feedback data: no architecture SIL is shown before the
                // analyst confirms that basis (a result-level note says so).
                input.route_2h_data_confirmed.then(|| route_2h_sil(mode, hft))
            }
        };
        arch_sil = match (arch_sil, architecture) {
            (Some(a), Some(b)) => Some(a.min(b)),
            _ => None,
        };
        if s.systematic_capability.is_none() {
            sub_notes.push("SIL_SYSTEMATIC_CAPABILITY_NOT_GIVEN".to_string());
        }
        sc_sil = match (sc_sil, s.systematic_capability) {
            (Some(a), Some(b)) => Some(a.min(b)),
            _ => None,
        };
        let iec = iec_simplified(s);
        if iec.is_ok() && lambda_du * t1 > 0.1 {
            sub_notes.push("SIL_IEC_LAMBDA_T_NOT_SMALL".to_string());
        }
        match (&mut iec_total, &iec) {
            (Some(total), Ok(v)) => {
                total.pfd_avg += v.pfd_avg;
                total.pfh += v.pfh;
            }
            _ => iec_total = None,
        }
        results.push(SifSubsystemResult {
            name: s.name.trim().to_string(),
            voting_m: s.voting_m,
            channels_n: s.channels_n,
            hardware_fault_tolerance: hft,
            pfd_avg: sub_pfd_avg[j],
            pfd_max: sub_max[j],
            pfh: sub_pfh[j],
            contribution: if share_total > 0.0 {
                shares[j] / share_total
            } else {
                0.0
            },
            safe_failure_fraction: sff,
            architecture_sil: architecture,
            iec_not_applicable: iec.as_ref().err().map(|c| (*c).to_string()),
            iec_simplified: iec.ok(),
            notes: sub_notes,
        });
    }

    let value = match mode {
        DemandMode::Low => pfd_avg,
        DemandMode::High => pfh,
    };
    let probability = probability_sil(mode, value);
    let below_sil4 = match mode {
        DemandMode::Low => value < 1e-5,
        DemandMode::High => value < 1e-9,
    };
    if below_sil4 {
        notes.push("SIL_BEYOND_SIL4_RANGE".to_string());
    }
    let claimable_arch = match input.route {
        ArchitectureRoute::Route2h if !input.route_2h_data_confirmed => {
            notes.push("SIL_ROUTE_2H_DATA_NOT_CONFIRMED".to_string());
            None
        }
        ArchitectureRoute::Route2h => arch_sil,
        ArchitectureRoute::Route1h => {
            if arch_sil.is_none() {
                notes.push("SIL_ARCHITECTURE_NOT_CHECKED".to_string());
            }
            arch_sil
        }
    };
    if sc_sil.is_none() {
        notes.push("SIL_SYSTEMATIC_CAPABILITY_NOT_GIVEN".to_string());
    }
    let achieved = match (claimable_arch, sc_sil) {
        (Some(a), Some(c)) => Some(a.min(c).min(probability)),
        _ => None,
    };
    Ok(SifResult {
        demand_mode: mode,
        mission_time_hours: mission,
        pfd_avg,
        pfd_max: max_pfd,
        pfh,
        risk_reduction_factor: (pfd_avg > 0.0).then(|| 1.0 / pfd_avg),
        iec_simplified: iec_total,
        probability_sil: probability,
        architecture_sil: arch_sil,
        systematic_capability: sc_sil,
        achieved_sil: achieved,
        target_sil: input.target_sil,
        meets_target: input.target_sil.and_then(|t| achieved.map(|a| a >= t)),
        subsystems: results,
        curve,
        notes,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sub(m: u32, n: u32, lambda_d: f64, t1: f64) -> SifSubsystemInput {
        SifSubsystemInput {
            name: "Transmetteurs".into(),
            voting_m: m,
            channels_n: n,
            lambda_d_per_hour: lambda_d,
            diagnostic_coverage: 0.0,
            lambda_s_per_hour: None,
            beta: 0.0,
            beta_d: 0.0,
            proof_test_interval_hours: t1,
            first_test_hours: None,
            proof_test_coverage: 1.0,
            test_duration_hours: 0.0,
            available_during_test: true,
            mrt_hours: 0.0,
            mttr_hours: 0.0,
            element_type: None,
            systematic_capability: None,
        }
    }

    fn sif(mission: f64, subsystems: Vec<SifSubsystemInput>) -> SifInput {
        SifInput {
            demand_mode: DemandMode::Low,
            mission_time_hours: mission,
            route: ArchitectureRoute::Route2h,
            route_2h_data_confirmed: false,
            target_sil: None,
            subsystems,
        }
    }

    /// `(1/T) ∫₀ᵀ (1 − e^{−λτ})ᵏ dτ`, `x = λT`.
    fn e_k(k: u32, x: f64) -> f64 {
        let g = |y: f64| if y == 0.0 { 1.0 } else { -(-y).exp_m1() / y };
        let mut binom = 1.0;
        let mut total = 0.0;
        for j in 0..=k {
            if j > 0 {
                binom = binom * f64::from(k - j + 1) / f64::from(j);
            }
            let sign = if j % 2 == 0 { 1.0 } else { -1.0 };
            total += sign * binom * g(f64::from(j) * x);
        }
        total
    }

    fn rel(a: f64, b: f64) -> f64 {
        ((a - b) / b).abs()
    }

    /// Perfect, instantaneous tests renew every channel at once: the time average over whole
    /// intervals is the closed form for each voting.
    #[test]
    fn exact_pfd_matches_closed_forms_for_each_voting() {
        let t1 = 8_760.0;
        let lambda = 2e-5; // x = λT = 0.1752: far from the small-λT regime of the simplified forms.
        let x = lambda * t1;
        let cases = [
            (1, 1, e_k(1, x)),
            (1, 2, e_k(2, x)),
            (2, 2, 2.0 * e_k(1, x) - e_k(2, x)),
            (2, 3, 3.0 * e_k(2, x) - 2.0 * e_k(3, x)),
            (1, 3, e_k(3, x)),
        ];
        for (m, n, expected) in cases {
            let r = evaluate_sif(&sif(10.0 * t1, vec![sub(m, n, lambda, t1)])).unwrap();
            assert!(rel(r.pfd_avg, expected) < 1e-9, "{m}oo{n}: {} vs {expected}", r.pfd_avg);
            assert!((r.subsystems[0].pfd_avg - expected).abs() < 1e-12);
        }
        // 1oo1, λT small: λT/2 (IEC 61508-6 B.3.2.2.1 with MRT = MTTR = 0).
        let r = evaluate_sif(&sif(10.0 * t1, vec![sub(1, 1, 1e-7, t1)])).unwrap();
        assert!(rel(r.pfd_avg, 1e-7 * t1 / 2.0) < 1e-3);
        // The peak is just before a test: 1 − e^{−λT}.
        assert!(rel(r.pfd_max, -(-1e-7 * t1).exp_m1()) < 1e-6);
    }

    /// Staggered 1oo2 (second channel tested half an interval later): (5/24)(λT)² instead of
    /// (1/3)(λT)² for simultaneous tests.
    #[test]
    fn staggered_tests_lower_a_1oo2() {
        let t1 = 4_380.0;
        let lambda = 1e-7;
        let mut s = sub(1, 2, lambda, t1);
        s.first_test_hours = Some(vec![t1 / 2.0, t1]);
        let r = evaluate_sif(&sif(200.0 * t1, vec![s.clone()])).unwrap();
        let x = lambda * t1;
        assert!(rel(r.pfd_avg, 5.0 / 24.0 * x * x) < 0.01, "{}", r.pfd_avg);
        assert_eq!(
            r.subsystems[0].iec_not_applicable.as_deref(),
            Some("SIL_IEC_STAGGERED_TESTS")
        );
        s.first_test_hours = None;
        let simultaneous = evaluate_sif(&sif(200.0 * t1, vec![s])).unwrap();
        assert!(rel(simultaneous.pfd_avg, x * x / 3.0) < 0.01);
    }

    /// Detected failures only: `λ/(λ+μ) (1 − (1 − e^{−sT})/(sT))`, `s = λ + μ`.
    #[test]
    fn detected_failures_follow_the_repair_model() {
        let mut s = sub(1, 1, 1e-5, 8_760.0);
        s.diagnostic_coverage = 1.0;
        s.mttr_hours = 8.0;
        let mission = 87_600.0;
        let r = evaluate_sif(&sif(mission, vec![s])).unwrap();
        let rate = 1e-5 + 1.0 / 8.0;
        let expected = 1e-5 / rate * (1.0 + (-rate * mission).exp_m1() / (rate * mission));
        assert!(rel(r.pfd_avg, expected) < 1e-9, "{} vs {expected}", r.pfd_avg);
    }

    /// Partial proof test: PTC · λ · T1/2 + (1 − PTC) · λ · LT/2 for small λ.
    #[test]
    fn partial_proof_test_leaves_failures_hidden_for_the_mission() {
        let mut s = sub(1, 1, 1e-7, 8_760.0);
        s.proof_test_coverage = 0.6;
        let lt = 87_600.0;
        let r = evaluate_sif(&sif(lt, vec![s])).unwrap();
        let expected = 0.6 * 1e-7 * 8_760.0 / 2.0 + 0.4 * 1e-7 * lt / 2.0;
        assert!(rel(r.pfd_avg, expected) < 5e-3, "{} vs {expected}", r.pfd_avg);
        assert_eq!(
            r.subsystems[0].iec_not_applicable.as_deref(),
            Some("SIL_IEC_PARTIAL_PROOF_TEST")
        );
    }

    /// A test found failure keeps the channel down for MRT: 1oo1 adds λ·MRT (IEC tCE term).
    #[test]
    fn repair_after_the_test_adds_lambda_mrt() {
        let mut s = sub(1, 1, 1e-6, 8_760.0);
        s.mrt_hours = 72.0;
        let r = evaluate_sif(&sif(87_600.0, vec![s.clone()])).unwrap();
        let iec = r.subsystems[0].iec_simplified.clone().unwrap();
        // IEC: λ (T1/2 + MRT).
        assert!(rel(iec.pfd_avg, 1e-6 * (4_380.0 + 72.0)) < 1e-12);
        assert!(rel(r.pfd_avg, iec.pfd_avg) < 0.01, "{} vs {}", r.pfd_avg, iec.pfd_avg);
    }

    /// The channel taken off line for its test counts as failed for the test window.
    #[test]
    fn test_window_off_line() {
        let mut s = sub(1, 1, 1e-7, 8_760.0);
        s.test_duration_hours = 4.0;
        s.available_during_test = false;
        let r = evaluate_sif(&sif(87_600.0, vec![s.clone()])).unwrap();
        // About λT/2 + 9τ/LT (τ test duration): the tenth test starts at the end of the mission.
        let expected = 1e-7 * 8_760.0 / 2.0 + 9.0 * 4.0 / 87_600.0;
        assert!(rel(r.pfd_avg, expected) < 0.01, "{} vs {expected}", r.pfd_avg);
        assert!((r.pfd_max - 1.0).abs() < 1e-12, "PFD is 1 during the test");
        assert_eq!(
            r.subsystems[0].iec_not_applicable.as_deref(),
            Some("SIL_IEC_TEST_WINDOW")
        );
        s.available_during_test = true;
        let on_line = evaluate_sif(&sif(87_600.0, vec![s])).unwrap();
        // On line during the test: only the ageing, λT/2.
        assert!(rel(on_line.pfd_avg, 1e-7 * 8_760.0 / 2.0) < 0.01, "{}", on_line.pfd_avg);
    }

    /// 1oo2 with diagnostics and common cause: the simplified formula and the exact value agree
    /// within a few per cent, and the common-cause term dominates.
    #[test]
    fn exact_and_simplified_agree_for_1oo2_with_ccf() {
        let mut s = sub(1, 2, 5e-6, 8_760.0);
        s.diagnostic_coverage = 0.6;
        s.beta = 0.1;
        s.beta_d = 0.05;
        s.mrt_hours = 8.0;
        s.mttr_hours = 8.0;
        let r = evaluate_sif(&sif(87_600.0, vec![s])).unwrap();
        let iec = r.iec_simplified.clone().unwrap();
        // tCE = 0.4 · 4388 + 0.6 · 8 = 1760; tGE = 0.4 · 2928 + 4.8 = 1176;
        // 2 (0.95 · 3e-6 + 0.9 · 2e-6)² · 1760 · 1176 + 0.05 · 3e-6 · 8 + 0.1 · 2e-6 · 4388.
        let hand =
            2.0 * (0.95f64 * 3e-6 + 0.9 * 2e-6).powi(2) * 1_760.0 * 1_176.0 + 0.05 * 3e-6 * 8.0 + 0.1 * 2e-6 * 4_388.0;
        assert!(rel(iec.pfd_avg, hand) < 1e-12, "{} vs {hand}", iec.pfd_avg);
        assert!(rel(r.pfd_avg, iec.pfd_avg) < 0.03, "{} vs {}", r.pfd_avg, iec.pfd_avg);
        // PFH: 2 (λDD' + λDU')(1 − β) λDU tCE + β λDU.
        let hand_pfh = 2.0 * (0.95f64 * 3e-6 + 0.9 * 2e-6) * 0.9 * 2e-6 * 1_760.0 + 0.1 * 2e-6;
        assert!(rel(iec.pfh, hand_pfh) < 1e-12);
        assert!(rel(r.pfh, iec.pfh) < 0.05, "{} vs {}", r.pfh, iec.pfh);
        assert_eq!(r.probability_sil, 3);
    }

    /// PFH of a single channel is its undetected dangerous rate (IEC B.3.3.2.1); of 2oo2, twice it.
    #[test]
    fn pfh_of_channels_without_redundancy() {
        let mut s = sub(1, 1, 1e-7, 8_760.0);
        s.diagnostic_coverage = 0.8;
        s.mttr_hours = 8.0;
        let mut input = sif(87_600.0, vec![s.clone()]);
        input.demand_mode = DemandMode::High;
        let r = evaluate_sif(&input).unwrap();
        assert!(rel(r.pfh, 2e-8) < 1e-3, "{}", r.pfh);
        assert_eq!(r.probability_sil, 3);
        s.voting_m = 2;
        s.channels_n = 2;
        input.subsystems = vec![s];
        let r = evaluate_sif(&input).unwrap();
        assert!(rel(r.pfh, 4e-8) < 1e-3, "{}", r.pfh);
        assert!(rel(r.iec_simplified.unwrap().pfh, 4e-8) < 1e-12);
    }

    /// Subsystems in series: PFD(t) = 1 − Π(1 − PFDᵢ(t)), about the sum for small values; the
    /// contribution shares add up to 1.
    #[test]
    fn subsystems_in_series() {
        let sensors = sub(1, 1, 1e-6, 8_760.0);
        let mut valves = sub(1, 1, 3e-6, 8_760.0);
        valves.name = "Vannes".into();
        let r = evaluate_sif(&sif(87_600.0, vec![sensors, valves])).unwrap();
        let sum: f64 = r.subsystems.iter().map(|s| s.pfd_avg).sum();
        assert!(r.pfd_avg < sum && rel(r.pfd_avg, sum) < 0.01);
        // About 3 / 4 (the exact averages are not quite linear in λ).
        assert!(rel(r.subsystems[1].contribution, 0.75) < 5e-3);
        let total: f64 = r.subsystems.iter().map(|s| s.contribution).sum();
        assert!((total - 1.0).abs() < 1e-12);
        assert!(rel(r.iec_simplified.unwrap().pfd_avg, 4e-6 * 4_380.0) < 1e-12);
    }

    /// IEC 61508-1 Tables 2 and 3.
    #[test]
    fn sil_bands() {
        assert_eq!(probability_sil(DemandMode::Low, 5e-6), 4);
        assert_eq!(probability_sil(DemandMode::Low, 1e-5), 4);
        assert_eq!(probability_sil(DemandMode::Low, 9.9e-5), 4);
        assert_eq!(probability_sil(DemandMode::Low, 1e-4), 3);
        assert_eq!(probability_sil(DemandMode::Low, 2e-3), 2);
        assert_eq!(probability_sil(DemandMode::Low, 5e-2), 1);
        assert_eq!(probability_sil(DemandMode::Low, 0.1), 0);
        assert_eq!(probability_sil(DemandMode::High, 5e-9), 4);
        assert_eq!(probability_sil(DemandMode::High, 1e-8), 3);
        assert_eq!(probability_sil(DemandMode::High, 5e-7), 2);
        assert_eq!(probability_sil(DemandMode::High, 9e-6), 1);
        assert_eq!(probability_sil(DemandMode::High, 1e-5), 0);
    }

    /// IEC 61508-2 Tables 2 (type A) and 3 (type B), and §7.4.4.3.1.
    #[test]
    fn architectural_constraints() {
        use ElementType::{TypeA, TypeB};
        assert_eq!(route_1h_sil(TypeA, 0.5, 0), 1);
        assert_eq!(route_1h_sil(TypeA, 0.5, 2), 3);
        assert_eq!(route_1h_sil(TypeA, 0.6, 1), 3);
        assert_eq!(route_1h_sil(TypeA, 0.95, 0), 3);
        assert_eq!(route_1h_sil(TypeA, 0.995, 1), 4);
        assert_eq!(route_1h_sil(TypeB, 0.5, 0), 0);
        assert_eq!(route_1h_sil(TypeB, 0.5, 1), 1);
        assert_eq!(route_1h_sil(TypeB, 0.75, 0), 1);
        assert_eq!(route_1h_sil(TypeB, 0.9, 0), 2);
        assert_eq!(route_1h_sil(TypeB, 0.9, 2), 4);
        assert_eq!(route_1h_sil(TypeB, 0.99, 0), 3);
        assert_eq!(route_1h_sil(TypeB, 0.99, 5), 4);
        assert_eq!(route_2h_sil(DemandMode::Low, 0), 2);
        assert_eq!(route_2h_sil(DemandMode::High, 0), 1);
        assert_eq!(route_2h_sil(DemandMode::Low, 1), 3);
        assert_eq!(route_2h_sil(DemandMode::High, 2), 4);
    }

    /// The achieved SIL is the lower of the probability and the architecture; the target is met
    /// or not; without the element type, Route 1H cannot be checked and no SIL is claimed.
    #[test]
    fn achieved_sil_and_target() {
        let mut s = sub(1, 1, 1e-7, 8_760.0); // PFDavg ≈ 1.8e-4: SIL 3 by probability.
        s.diagnostic_coverage = 0.6;
        s.mttr_hours = 8.0;
        s.lambda_s_per_hour = Some(1e-7); // SFF = (1 + 0.6)/2 = 0.8.
        s.element_type = Some(ElementType::TypeB);
        s.systematic_capability = Some(3);
        let mut input = sif(87_600.0, vec![s.clone()]);
        input.route = ArchitectureRoute::Route1h;
        input.target_sil = Some(2);
        let r = evaluate_sif(&input).unwrap();
        assert_eq!(r.probability_sil, 3);
        assert!(rel(r.subsystems[0].safe_failure_fraction.unwrap(), 0.8) < 1e-12);
        assert_eq!(r.architecture_sil, Some(1)); // Type B, SFF 60–90 %, HFT 0.
        assert_eq!(r.achieved_sil, Some(1));
        assert_eq!(r.meets_target, Some(false));
        s.element_type = None;
        input.subsystems = vec![s];
        let r = evaluate_sif(&input).unwrap();
        assert_eq!(r.achieved_sil, None);
        assert_eq!(r.meets_target, None);
        assert!(r.notes.iter().any(|n| n == "SIL_ARCHITECTURE_NOT_CHECKED"));
        assert_eq!(r.subsystems[0].notes, vec!["SIL_ELEMENT_TYPE_UNKNOWN".to_string()]);
    }

    /// β on a subsystem without redundancy is not applied, and said so.
    #[test]
    fn beta_without_redundancy_is_noted() {
        let mut s = sub(2, 2, 1e-6, 8_760.0);
        s.beta = 0.1;
        let r = evaluate_sif(&sif(87_600.0, vec![s.clone()])).unwrap();
        s.beta = 0.0;
        let plain = evaluate_sif(&sif(87_600.0, vec![s])).unwrap();
        assert!((r.pfd_avg - plain.pfd_avg).abs() < 1e-15);
        assert!(r.subsystems[0]
            .notes
            .iter()
            .any(|n| n == "SIL_CCF_NOT_APPLIED_NO_REDUNDANCY"));
    }

    /// The curve rises between tests and drops at each test; it starts at 0.
    #[test]
    fn curve_shows_the_saw_tooth() {
        let r = evaluate_sif(&sif(3.0 * 8_760.0, vec![sub(1, 1, 1e-6, 8_760.0)])).unwrap();
        assert_eq!(r.curve.first().map(|p| p.t_hours), Some(0.0));
        assert!(r.curve.first().unwrap().pfd.abs() < 1e-12);
        let at_test: Vec<&PfdPoint> = r.curve.iter().filter(|p| (p.t_hours - 8_760.0).abs() < 1e-6).collect();
        assert_eq!(at_test.len(), 2);
        assert!(at_test[0].pfd > 8e-3 && at_test[1].pfd < 1e-9, "{at_test:?}");
        assert!(r.curve.windows(2).all(|w| w[0].t_hours <= w[1].t_hours));
    }

    /// 2oo3 and 1oo3 with diagnostics and common cause: exact and simplified within a few per cent.
    #[test]
    fn exact_and_simplified_agree_for_2oo3_and_1oo3_with_ccf() {
        for (m, n) in [(2, 3), (1, 3)] {
            let mut s = sub(m, n, 5e-6, 8_760.0);
            s.diagnostic_coverage = 0.6;
            s.beta = 0.1;
            s.beta_d = 0.05;
            s.mrt_hours = 8.0;
            s.mttr_hours = 8.0;
            let r = evaluate_sif(&sif(87_600.0, vec![s])).unwrap();
            let iec = r.iec_simplified.clone().unwrap();
            assert!(
                rel(r.pfd_avg, iec.pfd_avg) < 0.03,
                "{m}oo{n}: {} vs {}",
                r.pfd_avg,
                iec.pfd_avg
            );
            assert!(rel(r.pfh, iec.pfh) < 0.05, "{m}oo{n}: {} vs {}", r.pfh, iec.pfh);
        }
    }

    /// 1oo2 without diagnostics, common cause or repair: w(t) = 2λ q (1 − q), so
    /// PFH = 2λ (E₁ − E₂) over whole intervals.
    #[test]
    fn pfh_of_1oo2_matches_its_closed_form() {
        let (lambda, t1) = (2e-5, 8_760.0);
        let mut input = sif(10.0 * t1, vec![sub(1, 2, lambda, t1)]);
        input.demand_mode = DemandMode::High;
        let r = evaluate_sif(&input).unwrap();
        let x = lambda * t1;
        let expected = 2.0 * lambda * (e_k(1, x) - e_k(2, x));
        assert!(rel(r.pfh, expected) < 1e-9, "{} vs {expected}", r.pfh);
        // λT = 0.175: the simplified formulas are outside their small-λT validity.
        assert!(r.subsystems[0].notes.iter().any(|n| n == "SIL_IEC_LAMBDA_T_NOT_SMALL"));
    }

    /// Staggered tests with common cause: the common part is renewed more often (lower PFDavg),
    /// which holds only if a failure found on one channel leads to restoring all: a note says so.
    #[test]
    fn staggered_tests_with_ccf_carry_their_assumption() {
        let mut s = sub(1, 2, 5e-6, 8_760.0);
        s.beta = 0.1;
        let simultaneous = evaluate_sif(&sif(87_600.0, vec![s.clone()])).unwrap();
        let note = "SIL_STAGGERED_CCF_ASSUMES_FULL_RESTORE";
        assert!(!simultaneous.subsystems[0].notes.iter().any(|n| n == note));
        s.first_test_hours = Some(vec![4_380.0, 8_760.0]);
        let staggered = evaluate_sif(&sif(87_600.0, vec![s])).unwrap();
        assert!(staggered.pfd_avg < simultaneous.pfd_avg);
        assert!(staggered.subsystems[0].notes.iter().any(|n| n == note));
    }

    /// Route 1H through the whole calculation: each subsystem from its table, the function takes
    /// the lowest; one subsystem without a safe failure rate leaves the architecture unchecked.
    #[test]
    fn route_1h_takes_the_lowest_subsystem() {
        let mut sensors = sub(1, 2, 1e-7, 8_760.0);
        sensors.diagnostic_coverage = 0.9;
        sensors.mttr_hours = 8.0;
        sensors.lambda_s_per_hour = Some(1e-7); // SFF = 1.9 / 2 = 0.95.
        sensors.element_type = Some(ElementType::TypeA);
        sensors.systematic_capability = Some(3);
        let mut valves = sub(1, 1, 1e-7, 8_760.0);
        valves.name = "Vannes".into();
        valves.diagnostic_coverage = 0.6;
        valves.mttr_hours = 8.0;
        valves.lambda_s_per_hour = Some(1e-7); // SFF 0.8.
        valves.element_type = Some(ElementType::TypeB);
        valves.systematic_capability = Some(3);
        let mut input = sif(87_600.0, vec![sensors, valves.clone()]);
        input.route = ArchitectureRoute::Route1h;
        let r = evaluate_sif(&input).unwrap();
        assert_eq!(r.subsystems[0].architecture_sil, Some(4)); // Type A, SFF 90–99 %, HFT 1.
        assert_eq!(r.subsystems[1].architecture_sil, Some(1)); // Type B, SFF 60–90 %, HFT 0.
        assert_eq!(r.architecture_sil, Some(1));
        assert_eq!(r.achieved_sil, Some(1));
        valves.lambda_s_per_hour = None;
        valves.element_type = None;
        input.subsystems[1] = valves;
        let r = evaluate_sif(&input).unwrap();
        assert_eq!(r.architecture_sil, None);
        assert_eq!(r.achieved_sil, None);
        let notes = &r.subsystems[1].notes;
        assert!(notes.iter().any(|n| n == "SIL_ELEMENT_TYPE_UNKNOWN"));
        assert!(notes.iter().any(|n| n == "SIL_SFF_UNKNOWN"));
    }

    /// The systematic capability caps the SIL claimed; Route 2H claims nothing until its data
    /// basis is confirmed.
    #[test]
    fn systematic_capability_and_route_2h_data_basis() {
        let mut s = sub(1, 2, 1e-7, 8_760.0); // PFDavg ≈ 2.6e-7 with no β: SIL 4 by probability.
        s.systematic_capability = Some(2);
        let mut input = sif(87_600.0, vec![s.clone()]);
        input.target_sil = Some(3);
        let r = evaluate_sif(&input).unwrap();
        assert_eq!(r.probability_sil, 4);
        // No architecture SIL shown before the data basis is confirmed.
        assert_eq!(r.architecture_sil, None);
        assert_eq!(r.subsystems[0].architecture_sil, None);
        assert_eq!(r.achieved_sil, None);
        assert!(r.notes.iter().any(|n| n == "SIL_ROUTE_2H_DATA_NOT_CONFIRMED"));
        input.route_2h_data_confirmed = true;
        let r = evaluate_sif(&input).unwrap();
        assert_eq!(r.architecture_sil, Some(3)); // Route 2H, HFT 1.
        assert_eq!(r.systematic_capability, Some(2));
        assert_eq!(r.achieved_sil, Some(2));
        assert_eq!(r.meets_target, Some(false));
        s.systematic_capability = None;
        input.subsystems = vec![s];
        let r = evaluate_sif(&input).unwrap();
        assert_eq!(r.achieved_sil, None);
        assert!(r.notes.iter().any(|n| n == "SIL_SYSTEMATIC_CAPABILITY_NOT_GIVEN"));
    }

    /// High demand: the assumptions PFH rests on are named.
    #[test]
    fn pfh_assumptions_are_named() {
        let mut s = sub(1, 1, 1e-7, 8_760.0);
        s.diagnostic_coverage = 0.9;
        s.mttr_hours = 8.0;
        s.test_duration_hours = 2.0;
        s.available_during_test = false;
        let mut input = sif(87_600.0, vec![s]);
        input.demand_mode = DemandMode::High;
        let r = evaluate_sif(&input).unwrap();
        let notes = &r.subsystems[0].notes;
        assert!(notes.iter().any(|n| n == "SIL_PFH_ASSUMES_DD_SAFE_STATE"));
        assert!(notes.iter().any(|n| n == "SIL_PFH_EXCLUDES_TEST_WINDOWS"));
    }

    /// A mission that is not a whole number of intervals is said so.
    #[test]
    fn mission_not_whole_intervals_is_noted() {
        let r = evaluate_sif(&sif(1.5 * 8_760.0, vec![sub(1, 1, 1e-7, 8_760.0)])).unwrap();
        let note = "SIL_MISSION_NOT_WHOLE_TEST_INTERVALS";
        assert!(r.subsystems[0].notes.iter().any(|n| n == note));
        let r = evaluate_sif(&sif(2.0 * 8_760.0, vec![sub(1, 1, 1e-7, 8_760.0)])).unwrap();
        assert!(!r.subsystems[0].notes.iter().any(|n| n == note));
        // Staggered tests: the cycle is complete when the mission ends on the test of the channel
        // tested last, not on a multiple of the interval from the start.
        let mut s = sub(1, 2, 1e-7, 8_760.0);
        s.first_test_hours = Some(vec![4_380.0, 6_570.0]);
        let r = evaluate_sif(&sif(6_570.0 + 9.0 * 8_760.0, vec![s.clone()])).unwrap();
        assert!(!r.subsystems[0].notes.iter().any(|n| n == note));
        let r = evaluate_sif(&sif(10.0 * 8_760.0, vec![s])).unwrap();
        assert!(r.subsystems[0].notes.iter().any(|n| n == note));
    }

    /// High demand: a common-cause detected failure (βD) loses a redundant subsystem at once, so
    /// PFH rests on the safe state there too.
    #[test]
    fn pfh_safe_state_note_for_redundant_with_beta_d() {
        let mut s = sub(1, 2, 1e-7, 8_760.0);
        s.diagnostic_coverage = 0.9;
        s.mttr_hours = 8.0;
        let mut input = sif(87_600.0, vec![s.clone()]);
        input.demand_mode = DemandMode::High;
        let note = "SIL_PFH_ASSUMES_DD_SAFE_STATE";
        let r = evaluate_sif(&input).unwrap();
        assert!(!r.subsystems[0].notes.iter().any(|n| n == note));
        s.beta_d = 0.05;
        input.subsystems = vec![s];
        let r = evaluate_sif(&input).unwrap();
        assert!(r.subsystems[0].notes.iter().any(|n| n == note));
    }

    /// The input that ran 15–30 s without progress (16 × 1oo3, 10 000 tests with test windows) is
    /// refused at once with the corrected work weight.
    #[test]
    fn heavy_1oo3_input_is_refused_quickly() {
        let mut s = sub(1, 3, 1e-6, 100.0);
        s.test_duration_hours = 1.0;
        s.available_during_test = false;
        let input = sif(1_000_000.0, vec![s; 16]);
        let started = std::time::Instant::now();
        match evaluate_sif(&input) {
            Err(AppError::ValidationFailed(c)) => assert_eq!(c[0], "GATE_REL_SIL_TOO_FINE"),
            other => panic!("{other:?}"),
        }
        assert!(started.elapsed().as_secs() < 5);
    }

    /// Inputs that would run for minutes are refused at once (16 × 8 channels off line for each of
    /// 10 000 tests).
    #[test]
    fn heavy_input_is_refused_quickly() {
        let mut s = sub(1, 8, 1e-6, 100.0);
        s.test_duration_hours = 1.0;
        s.available_during_test = false;
        let input = sif(1_000_000.0, vec![s; 16]);
        let started = std::time::Instant::now();
        match evaluate_sif(&input) {
            Err(AppError::ValidationFailed(c)) => assert_eq!(c[0], "GATE_REL_SIL_TOO_FINE"),
            other => panic!("{other:?}"),
        }
        assert!(started.elapsed().as_secs() < 5);
    }

    #[test]
    fn rejects_bad_inputs() {
        let ok = sif(87_600.0, vec![sub(1, 2, 1e-6, 8_760.0)]);
        let code = |input: SifInput| match evaluate_sif(&input) {
            Err(AppError::ValidationFailed(c)) => c[0].clone(),
            other => panic!("{other:?}"),
        };
        let with = |f: &dyn Fn(&mut SifSubsystemInput)| {
            let mut i = ok.clone();
            f(&mut i.subsystems[0]);
            i
        };
        assert_eq!(code(with(&|s| s.voting_m = 3)), "GATE_REL_SIL_VOTING");
        assert_eq!(code(with(&|s| s.channels_n = 9)), "GATE_REL_SIL_VOTING");
        assert_eq!(code(with(&|s| s.lambda_d_per_hour = f64::NAN)), "GATE_REL_SIL_RATE");
        assert_eq!(code(with(&|s| s.beta = 1.5)), "GATE_REL_SIL_FRACTION");
        assert_eq!(
            code(with(&|s| s.proof_test_interval_hours = 0.0)),
            "GATE_REL_SIL_TEST_INTERVAL"
        );
        // Under one hour is refused before any counting (a 1e-14 h interval used to overflow the
        // test count).
        for t1 in [0.5, 0.999, 1e-14] {
            assert_eq!(
                code(with(&|s| {
                    s.proof_test_interval_hours = t1;
                    s.test_duration_hours = 0.0;
                    s.mrt_hours = 0.0;
                })),
                "GATE_REL_SIL_TEST_INTERVAL"
            );
        }
        assert_eq!(code(with(&|s| s.mrt_hours = 9_000.0)), "GATE_REL_SIL_TEST_TIMES");
        assert_eq!(
            code(with(&|s| s.first_test_hours = Some(vec![10.0]))),
            "GATE_REL_SIL_FIRST_TEST"
        );
        assert_eq!(code(with(&|s| s.name = "  ".into())), "GATE_REL_SIL_NAME");
        assert_eq!(
            code(with(&|s| s.proof_test_interval_hours = 1.0)),
            "GATE_REL_SIL_TOO_MANY_TESTS"
        );
        assert_eq!(code(with(&|s| s.mttr_hours = 1e-9)), "GATE_REL_SIL_TEST_TIMES");
        assert_eq!(
            code(with(&|s| s.systematic_capability = Some(5))),
            "GATE_REL_SIL_SYSTEMATIC_CAPABILITY"
        );
        assert_eq!(
            code(with(&|s| s.first_test_hours = Some(vec![8_760.0, 90_000.0]))),
            "GATE_REL_SIL_FIRST_TEST"
        );
        assert_eq!(
            code(with(&|s| s.proof_test_interval_hours = 100_000.0)),
            "GATE_REL_SIL_MISSION_SHORTER_THAN_TEST"
        );
        let mut i = ok.clone();
        i.mission_time_hours = 1e17;
        assert_eq!(code(i), "GATE_REL_SIL_MISSION_TIME");
        let mut i = ok.clone();
        i.target_sil = Some(5);
        assert_eq!(code(i), "GATE_REL_SIL_TARGET");
        let mut i = ok.clone();
        i.subsystems.clear();
        assert_eq!(code(i), "GATE_REL_SIL_SUBSYSTEMS");
        let mut i = ok;
        i.mission_time_hours = -1.0;
        assert_eq!(code(i), "GATE_REL_SIL_MISSION_TIME");
    }
}
