//! Goodness of fit of the 2-parameter Weibull fitted by maximum likelihood (`weibull_fit`).
//!
//! # Anderson–Darling
//! `A² = n ∫ (F_n(x) − F(x))² / (F(x)(1 − F(x))) dF(x)`, with `F` the fitted Weibull and `F_n`
//! the empirical distribution. With suspensions, `F_n` is the Kaplan–Meier estimate and the
//! integral stops at `F(x_max)` when the largest observation is a suspension (Kaplan–Meier is not
//! defined beyond it). In `u = F(x)`, `F_n` is a step `c` on each segment `[a, b)`, and
//! `∫ₐᵇ (c − u)² / (u(1 − u)) du = −(b − a) + c² ln(b/a) + (1 − c)² ln((1 − a)/(1 − b))`, so the
//! statistic is exact (no quadrature). For complete data it equals the classical
//! `A² = −n − (1/n) Σ (2i − 1)[ln uᵢ + ln(1 − u₍ₙ₊₁₋ᵢ₎)]`.
//!
//! The p-value is a parametric bootstrap (the parameters are estimated, so the table of the
//! fully specified case does not apply): `B` samples of the fitted Weibull, with the censoring of
//! the data reproduced by sampling suspension times from the reverse Kaplan–Meier estimate of the
//! censoring distribution (random-censorship model, Efron 1981), each refitted by MLE, and
//! `p = (1 + #{A²_b ≥ A²}) / (1 + B_valid)`. The generator is SplitMix64 with a fixed seed: the
//! same data always give the same p-value.
//!
//! For complete samples the modified statistic `A*² = A²(1 + 0.2/√n)` is also compared with the
//! published critical value for the Weibull / extreme-value case with both parameters estimated
//! (D'Agostino & Stephens 1986, Table 4.17: 0.757 at 5 %).
//!
//! # Weibull against exponential
//! Likelihood-ratio test of `β = 1` (constant failure rate): `Λ = 2(ℓ_W − ℓ_E)` with the
//! censored exponential MLE `λ̂ = r / Σ xₖ`, `ℓ_E = r ln λ̂ − r`, compared with χ²(1). AIC of both
//! models is returned so the report can say which one the data prefer.

use crate::reliability::special::{chi2_sf, SplitMix64};
use crate::reliability::weibull_fit::{fit_weibull_mle_censored, neg_log_likelihood, WeibullObservation};

/// Bootstrap replicates of the AD p-value.
pub const GOF_BOOTSTRAP_REPLICATES: usize = 1000;
/// Simulated observations allowed for one bootstrap (replicates × n): 1000 replicates up to
/// 2000 observations, fewer above.
pub const GOF_BOOTSTRAP_BUDGET: usize = 2_000_000;
/// Below this many replicates the p-value is too coarse: none is computed (the statistic, the
/// critical value of complete samples and the β = 1 test remain).
pub const GOF_MIN_REPLICATES: usize = 200;

/// Replicates for a sample of `n` observations within [`GOF_BOOTSTRAP_BUDGET`].
#[must_use]
pub fn bootstrap_replicates(n: usize) -> usize {
    let r = (GOF_BOOTSTRAP_BUDGET / n.max(1)).min(GOF_BOOTSTRAP_REPLICATES);
    if r < GOF_MIN_REPLICATES {
        0
    } else {
        r
    }
}
/// Fixed seed: a study report printed twice shows the same p-value.
pub const GOF_BOOTSTRAP_SEED: u64 = 0x4D41_494E_5441_4658; // "MAINTAFX"
/// D'Agostino & Stephens (1986) Table 4.17, extreme-value / Weibull, both parameters estimated,
/// modified statistic `A²(1 + 0.2/√n)`: upper-tail critical values.
pub const AD_WEIBULL_CRITICAL: [(f64, f64); 5] = [
    (0.25, 0.474),
    (0.10, 0.637),
    (0.05, 0.757),
    (0.025, 0.877),
    (0.01, 1.038),
];
/// Significance level of the verdicts.
pub const GOF_ALPHA: f64 = 0.05;
/// Fewest failures a bootstrap replicate must contain to be refitted.
const MIN_REPLICATE_FAILURES: usize = 2;

pub const VERDICT_ADEQUATE: &str = "adequate";
pub const VERDICT_REJECTED: &str = "rejected";

#[derive(Debug, Clone, serde::Serialize, PartialEq)]
pub struct AndersonDarling {
    pub statistic: f64,
    /// `A²(1 + 0.2/√n)`, complete samples only.
    pub modified: Option<f64>,
    /// Critical value of `modified` at 5 % (complete samples only).
    pub critical_5pct: Option<f64>,
    /// Parametric-bootstrap p-value.
    pub p_value: Option<f64>,
    /// Replicates that could be refitted (out of [`GOF_BOOTSTRAP_REPLICATES`]).
    pub replicates: usize,
    /// `adequate` (p ≥ 5 %) | `rejected` (p < 5 %); `None` when no p-value.
    pub verdict: Option<String>,
}

#[derive(Debug, Clone, serde::Serialize, PartialEq)]
pub struct ExponentialComparison {
    /// `2(ℓ_W − ℓ_E)`.
    pub statistic: f64,
    pub p_value: f64,
    /// The data reject a constant failure rate at 5 % (β differs from 1).
    pub beta_differs_from_one: bool,
    pub log_likelihood_weibull: f64,
    pub log_likelihood_exponential: f64,
    pub aic_weibull: f64,
    pub aic_exponential: f64,
    /// Exponential MLE `λ̂ = r / Σ x` (per hour) and its mean `1/λ̂`.
    pub exponential_rate: f64,
    pub exponential_mean: f64,
}

#[derive(Debug, Clone, serde::Serialize, PartialEq)]
pub struct GoodnessOfFit {
    pub anderson_darling: AndersonDarling,
    pub exponential: ExponentialComparison,
}

/// `(u, 1 − u)` of the fitted Weibull at `x`, both computed without cancellation.
fn cdf_pair(x: f64, beta: f64, eta: f64) -> (f64, f64) {
    let z = (x / eta).powf(beta);
    let s = (-z).exp();
    (-(-z).exp_m1(), s)
}

/// `∫ₐᵇ (c − u)² / (u(1 − u)) du`, with `a, b` given as `(u, 1 − u)` pairs.
fn segment(c: f64, a: (f64, f64), b: (f64, f64)) -> f64 {
    if b.0 <= a.0 {
        return 0.0;
    }
    let mut v = -(b.0 - a.0);
    if c > 0.0 {
        v += c * c * (b.0.ln() - a.0.ln());
    }
    if c < 1.0 {
        v += (1.0 - c) * (1.0 - c) * (a.1.ln() - b.1.ln());
    }
    v
}

/// Anderson–Darling statistic of the fitted Weibull against the (Kaplan–Meier) empirical
/// distribution. `NaN` when the data or parameters are invalid.
#[must_use]
pub fn anderson_darling(obs: &[WeibullObservation], beta: f64, eta: f64) -> f64 {
    let n = obs.len();
    if n == 0 || !(beta > 0.0 && eta > 0.0) || obs.iter().any(|o| !(o.hours > 0.0 && o.hours.is_finite())) {
        return f64::NAN;
    }
    let mut sorted: Vec<WeibullObservation> = obs.to_vec();
    // Ties: a failure comes before a suspension at the same age (Kaplan–Meier convention).
    sorted.sort_by(|x, y| x.hours.total_cmp(&y.hours).then(x.censored.cmp(&y.censored)));
    let mut at_risk = n as f64;
    let mut surv = 1.0_f64;
    let mut prev = (0.0_f64, 1.0_f64);
    let mut total = 0.0_f64;
    let mut i = 0;
    while i < sorted.len() {
        let t = sorted[i].hours;
        let mut d = 0usize;
        let mut c = 0usize;
        while i < sorted.len() && sorted[i].hours == t {
            if sorted[i].censored {
                c += 1;
            } else {
                d += 1;
            }
            i += 1;
        }
        if d > 0 {
            let here = cdf_pair(t, beta, eta);
            total += segment(1.0 - surv, prev, here);
            prev = here;
            surv *= 1.0 - d as f64 / at_risk;
        }
        at_risk -= (d + c) as f64;
    }
    let last = sorted[sorted.len() - 1];
    let end = if last.censored {
        cdf_pair(last.hours, beta, eta)
    } else {
        (1.0, 0.0)
    };
    // `segment` with b = (1, 0) and c = 1 − surv = 1: −(1 − a) + ln(1/a), finite.
    if end.1 == 0.0 {
        let c = 1.0 - surv;
        let mut v = -(1.0 - prev.0);
        if c > 0.0 {
            v += c * c * (-prev.0.ln());
        }
        if c < 1.0 - 1e-12 {
            return f64::INFINITY;
        }
        total += v;
    } else {
        total += segment(1.0 - surv, prev, end);
    }
    n as f64 * total
}

/// Classical complete-sample formula (used to check the general statistic).
#[must_use]
pub fn anderson_darling_complete(times: &[f64], beta: f64, eta: f64) -> f64 {
    let mut t: Vec<f64> = times.to_vec();
    t.sort_by(f64::total_cmp);
    let n = t.len();
    let pairs: Vec<(f64, f64)> = t.iter().map(|&x| cdf_pair(x, beta, eta)).collect();
    let s: f64 = (0..n)
        .map(|i| (2 * i + 1) as f64 * (pairs[i].0.ln() + pairs[n - 1 - i].1.ln()))
        .sum();
    -(n as f64) - s / n as f64
}

/// Censoring distribution from the reverse Kaplan–Meier estimate: `(time, mass)` points and the
/// mass left beyond the last suspension (no censoring).
fn censoring_distribution(obs: &[WeibullObservation]) -> (Vec<(f64, f64)>, f64) {
    let mut sorted: Vec<WeibullObservation> = obs.to_vec();
    // Reverse KM: a suspension at a tied age is the "event", failures there are still at risk.
    sorted.sort_by(|x, y| x.hours.total_cmp(&y.hours).then(y.censored.cmp(&x.censored)));
    let mut at_risk = sorted.len() as f64;
    let mut surv = 1.0_f64;
    let mut points = Vec::new();
    let mut i = 0;
    while i < sorted.len() {
        let t = sorted[i].hours;
        let (mut c, mut d) = (0usize, 0usize);
        while i < sorted.len() && sorted[i].hours == t {
            if sorted[i].censored {
                c += 1;
            } else {
                d += 1;
            }
            i += 1;
        }
        if c > 0 {
            let next = surv * (1.0 - c as f64 / at_risk);
            points.push((t, surv - next));
            surv = next;
        }
        at_risk -= (c + d) as f64;
    }
    (points, surv.max(0.0))
}

fn sample_censoring(points: &[(f64, f64)], rng: &mut SplitMix64) -> Option<f64> {
    let u = rng.next_open01();
    let mut acc = 0.0;
    for &(t, m) in points {
        acc += m;
        if u < acc {
            return Some(t);
        }
    }
    None
}

/// Bootstrap p-value of the AD statistic, and the number of replicates refitted.
#[must_use]
pub fn ad_bootstrap_p_value(
    obs: &[WeibullObservation],
    beta: f64,
    eta: f64,
    observed: f64,
    replicates: usize,
    seed: u64,
) -> (Option<f64>, usize) {
    if !observed.is_finite() {
        return (None, 0);
    }
    let n = obs.len();
    let (points, _) = censoring_distribution(obs);
    let mut rng = SplitMix64::new(seed);
    let mut valid = 0usize;
    let mut exceed = 0usize;
    let mut sample = Vec::with_capacity(n);
    for _ in 0..replicates {
        sample.clear();
        for _ in 0..n {
            let u = rng.next_open01();
            let t = eta * (-(-u).ln_1p()).powf(1.0 / beta);
            let c = sample_censoring(&points, &mut rng);
            sample.push(match c {
                Some(c) if c < t => WeibullObservation::censored(c),
                _ => WeibullObservation::failure(t),
            });
        }
        if sample.iter().filter(|o| !o.censored).count() < MIN_REPLICATE_FAILURES {
            continue;
        }
        let Some((b, e)) = fit_weibull_mle_censored(&sample) else {
            continue;
        };
        let a = anderson_darling(&sample, b, e);
        if !a.is_finite() {
            continue;
        }
        valid += 1;
        if a >= observed {
            exceed += 1;
        }
    }
    if valid == 0 {
        return (None, 0);
    }
    (Some((1 + exceed) as f64 / (1 + valid) as f64), valid)
}

/// Likelihood-ratio comparison with the exponential model (β = 1).
#[must_use]
pub fn exponential_comparison(obs: &[WeibullObservation], beta: f64, eta: f64) -> Option<ExponentialComparison> {
    let r = obs.iter().filter(|o| !o.censored).count();
    let total: f64 = obs.iter().map(|o| o.hours).sum();
    if r == 0 || total.is_nan() || total <= 0.0 {
        return None;
    }
    let rate = r as f64 / total;
    let ll_e = r as f64 * rate.ln() - r as f64;
    let ll_w = -neg_log_likelihood(obs, beta, eta);
    if !ll_w.is_finite() {
        return None;
    }
    let stat = (2.0 * (ll_w - ll_e)).max(0.0);
    let p = chi2_sf(stat, 1.0);
    Some(ExponentialComparison {
        statistic: stat,
        p_value: p,
        beta_differs_from_one: p < GOF_ALPHA,
        log_likelihood_weibull: ll_w,
        log_likelihood_exponential: ll_e,
        aic_weibull: 4.0 - 2.0 * ll_w,
        aic_exponential: 2.0 - 2.0 * ll_e,
        exponential_rate: rate,
        exponential_mean: 1.0 / rate,
    })
}

/// Goodness of fit of `(β, η)` (the MLE of `obs`).
#[must_use]
pub fn goodness_of_fit(obs: &[WeibullObservation], beta: f64, eta: f64) -> Option<GoodnessOfFit> {
    goodness_of_fit_with(obs, beta, eta, bootstrap_replicates(obs.len()), GOF_BOOTSTRAP_SEED)
}

#[must_use]
pub fn goodness_of_fit_with(
    obs: &[WeibullObservation],
    beta: f64,
    eta: f64,
    replicates: usize,
    seed: u64,
) -> Option<GoodnessOfFit> {
    let exponential = exponential_comparison(obs, beta, eta)?;
    let a2 = anderson_darling(obs, beta, eta);
    if !a2.is_finite() {
        return None;
    }
    let complete = obs.iter().all(|o| !o.censored);
    let n = obs.len() as f64;
    let (p, valid) = ad_bootstrap_p_value(obs, beta, eta, a2, replicates, seed);
    Some(GoodnessOfFit {
        anderson_darling: AndersonDarling {
            statistic: a2,
            modified: complete.then(|| a2 * (1.0 + 0.2 / n.sqrt())),
            critical_5pct: complete.then_some(AD_WEIBULL_CRITICAL[2].1),
            p_value: p,
            replicates: valid,
            verdict: p.map(|p| {
                if p < GOF_ALPHA {
                    VERDICT_REJECTED.to_string()
                } else {
                    VERDICT_ADEQUATE.to_string()
                }
            }),
        },
        exponential,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::reliability::weibull_fit::{fit_weibull_mle, VALIDATION_WEIBULL_SAMPLE};

    fn obs(fail: &[f64], cens: &[f64]) -> Vec<WeibullObservation> {
        fail.iter()
            .copied()
            .map(WeibullObservation::failure)
            .chain(cens.iter().copied().map(WeibullObservation::censored))
            .collect()
    }

    /// NIST/SEMATECH e-Handbook §8.4.1.3 (apr413): 10 failures, 10 units removed at 500 h.
    /// Published: β̂ = 1.7208, η̂ = 606.5280, log-likelihood = −75.135, AIC (Weibull) = 154.27.
    #[test]
    fn nist_censored_example_log_likelihood_and_aic() {
        let o = obs(
            &[54.0, 187.0, 216.0, 240.0, 244.0, 335.0, 361.0, 373.0, 375.0, 386.0],
            &[500.0; 10],
        );
        let (b, e) = fit_weibull_mle_censored(&o).expect("mle");
        assert!((b - 1.7208).abs() < 5e-4, "beta {b}");
        assert!((e - 606.5280).abs() < 5e-3, "eta {e}");
        let cmp = exponential_comparison(&o, b, e).expect("lr");
        assert!(
            (cmp.log_likelihood_weibull - (-75.135)).abs() < 5e-4,
            "ll {}",
            cmp.log_likelihood_weibull
        );
        assert!((cmp.aic_weibull - 154.27).abs() < 5e-3, "aic {}", cmp.aic_weibull);
        // Exponential: λ̂ = 10 / (2771 + 5000).
        assert!((cmp.exponential_rate - 10.0 / 7771.0).abs() < 1e-15);
        assert!(cmp.statistic >= 0.0 && cmp.p_value > 0.0 && cmp.p_value < 1.0);
    }

    #[test]
    fn general_statistic_equals_classical_formula_on_complete_data() {
        let t = VALIDATION_WEIBULL_SAMPLE.to_vec();
        let (b, e) = fit_weibull_mle(&t).expect("mle");
        let general = anderson_darling(&obs(&t, &[]), b, e);
        let classical = anderson_darling_complete(&t, b, e);
        assert!((general - classical).abs() < 1e-10, "{general} vs {classical}");
        assert!(general > 0.0 && general < 0.5);
    }

    /// Calibration against the published table: for complete Weibull samples (n = 20) the
    /// bootstrap 95th percentile of `A²(1 + 0.2/√n)` must sit near Stephens' 0.757.
    #[test]
    fn bootstrap_reproduces_stephens_critical_value() {
        let mut rng = SplitMix64::new(7);
        let n = 20usize;
        let mut stats = Vec::new();
        for _ in 0..2000 {
            let t: Vec<f64> = (0..n)
                .map(|_| 100.0 * (-(-rng.next_open01()).ln_1p()).powf(1.0 / 1.8))
                .collect();
            let (b, e) = fit_weibull_mle(&t).expect("mle");
            stats.push(anderson_darling_complete(&t, b, e) * (1.0 + 0.2 / (n as f64).sqrt()));
        }
        stats.sort_by(f64::total_cmp);
        let q95 = stats[(0.95 * stats.len() as f64) as usize];
        assert!((q95 - 0.757).abs() < 0.06, "simulated 95 % point {q95}");
    }

    #[test]
    fn weibull_data_pass_and_bimodal_data_fail() {
        let t = VALIDATION_WEIBULL_SAMPLE.to_vec();
        let (b, e) = fit_weibull_mle(&t).expect("mle");
        let g = goodness_of_fit_with(&obs(&t, &[]), b, e, 400, 1).expect("gof");
        assert_eq!(g.anderson_darling.verdict.as_deref(), Some(VERDICT_ADEQUATE));
        assert!(g.anderson_darling.modified.unwrap() < AD_WEIBULL_CRITICAL[2].1);

        // Two separated clusters: no single Weibull fits.
        let bad: Vec<f64> = [1.0, 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 1.7, 1.8, 1.9]
            .iter()
            .copied()
            .chain([500.0, 510.0, 520.0, 530.0, 540.0, 550.0, 560.0, 570.0, 580.0, 590.0])
            .collect();
        let (b, e) = fit_weibull_mle(&bad).expect("mle");
        let g = goodness_of_fit_with(&obs(&bad, &[]), b, e, 400, 1).expect("gof");
        assert_eq!(g.anderson_darling.verdict.as_deref(), Some(VERDICT_REJECTED));
        assert!(g.anderson_darling.modified.unwrap() > AD_WEIBULL_CRITICAL[4].1);
    }

    #[test]
    fn bootstrap_size_stays_within_budget() {
        assert_eq!(bootstrap_replicates(0), GOF_BOOTSTRAP_REPLICATES);
        assert_eq!(bootstrap_replicates(30), GOF_BOOTSTRAP_REPLICATES);
        assert_eq!(bootstrap_replicates(2000), GOF_BOOTSTRAP_REPLICATES);
        assert_eq!(bootstrap_replicates(4000), 500);
        assert_eq!(bootstrap_replicates(10_000), GOF_MIN_REPLICATES);
        assert_eq!(bootstrap_replicates(10_001), 0, "too coarse: no p-value");
    }

    #[test]
    fn censored_statistic_is_finite_and_p_value_is_deterministic() {
        let o = obs(&[16.0, 34.0, 53.0, 75.0, 93.0, 120.0], &[150.0, 150.0, 150.0, 150.0]);
        let (b, e) = fit_weibull_mle_censored(&o).expect("mle");
        let g1 = goodness_of_fit_with(&o, b, e, 300, 9).expect("gof");
        let g2 = goodness_of_fit_with(&o, b, e, 300, 9).expect("gof");
        assert_eq!(g1, g2);
        assert!(g1.anderson_darling.statistic.is_finite());
        assert!(
            g1.anderson_darling.modified.is_none(),
            "table applies to complete data only"
        );
        assert!(g1.anderson_darling.replicates > 250);
        let p = g1.anderson_darling.p_value.unwrap();
        assert!(p > 0.0 && p <= 1.0);
    }

    #[test]
    fn exponential_data_do_not_reject_beta_one() {
        // Exponential quantiles of mean 200 at (i − 0.5)/n.
        let n = 25;
        let t: Vec<f64> = (1..=n)
            .map(|i| -200.0 * (1.0 - (i as f64 - 0.5) / n as f64).ln())
            .collect();
        let (b, e) = fit_weibull_mle(&t).expect("mle");
        let c = exponential_comparison(&obs(&t, &[]), b, e).expect("lr");
        assert!(!c.beta_differs_from_one, "p {}", c.p_value);
        // Clearly wear-out data reject β = 1.
        let w: Vec<f64> = (1..=n)
            .map(|i| 100.0 * (-(1.0 - (i as f64 - 0.5) / n as f64).ln()).powf(1.0 / 4.0))
            .collect();
        let (b, e) = fit_weibull_mle(&w).expect("mle");
        let c = exponential_comparison(&obs(&w, &[]), b, e).expect("lr");
        assert!(c.beta_differs_from_one && b > 3.0);
    }
}
