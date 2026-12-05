//! Trend of the failures of repairable equipment, and the Crow-AMSAA (power-law NHPP) model
//! (IEC 61710, IEC 61164, MIL-HDBK-189C; NIST/SEMATECH e-Handbook §8.2.3.4 and §8.4.5.2).
//!
//! A Weibull fit of times between failures assumes every repair renews the equipment
//! ("as good as new") and the times are alike. A trend in the failure times — failures coming
//! closer together (deterioration) or further apart (improvement) — breaks that assumption, so
//! the study checks it first.
//!
//! Each equipment `i` is observed from 0 to `Tᵢ` (time-terminated) with failures at cumulative
//! times `0 < tᵢⱼ ≤ Tᵢ`, all in the study time base. `N = Σ nᵢ`.
//!
//! - **Laplace**: `U = (Σ tᵢⱼ − Σ nᵢTᵢ/2) / √(Σ nᵢTᵢ²/12)`, standard normal without trend;
//!   `U > 0` = deterioration.
//! - **MIL-HDBK-189**: `χ² = 2 Σ ln(Tᵢ/tᵢⱼ)` with `2N` degrees of freedom without trend; a small
//!   value = deterioration. It is the most powerful test against the power law, so it gives the
//!   verdict (two-sided, 5 %); Laplace is reported beside it.
//! - **Crow-AMSAA**: intensity of one equipment `u(t) = λβt^{β−1}`. MLE: `λ = N / Σ Tᵢ^β` and
//!   `N/β + Σ ln tᵢⱼ − N Σ Tᵢ^β ln Tᵢ / Σ Tᵢ^β = 0` (decreasing in β, solved by bisection).
//!   With one common end `T` the MLE is `β̂ = N / Σ ln(T/tᵢⱼ)`, the unbiased estimate is
//!   `β̄ = (N − 1)/N · β̂`, `2Nβ/β̂ ~ χ²(2N)` gives exact bounds on β, the current MTBF of one
//!   equipment is `K·T / (N·β̄)` and its bounds follow Crow's approximation as printed by NIST.
//!   With different ends (equipment commissioned in the period, different operating hours) the
//!   bounds on β are Fisher (log-scale Wald) and no MTBF bound is given.

use crate::reliability::special::{chi2_cdf, chi2_quantile, normal_cdf, normal_quantile};

/// Fewest failures for a trend verdict.
pub const MIN_TREND_FAILURES: usize = 3;
/// Two-sided significance of the verdict.
pub const TREND_ALPHA: f64 = 0.05;

pub const TREND_DETERIORATING: &str = "deteriorating";
pub const TREND_IMPROVING: &str = "improving";
pub const TREND_NONE: &str = "no_trend";
pub const TREND_INSUFFICIENT: &str = "insufficient_data";

const BETA_LO: f64 = 1e-3;
const BETA_HI: f64 = 50.0;

/// Failure history of one equipment over its observation window `[0, end]`.
#[derive(Debug, Clone, PartialEq)]
pub struct SystemHistory {
    pub end: f64,
    /// Cumulative failure times in `(0, end]`.
    pub failures: Vec<f64>,
}

#[derive(Debug, Clone, serde::Serialize, PartialEq)]
pub struct TrendTest {
    pub statistic: f64,
    /// Two-sided p-value of "no trend".
    pub p_value: f64,
    pub degrees_of_freedom: Option<f64>,
}

#[derive(Debug, Clone, serde::Serialize, PartialEq)]
pub struct CrowAmsaa {
    pub beta_mle: f64,
    /// `(N − 1)/N · β̂` (common end only).
    pub beta_unbiased: Option<f64>,
    /// Scale of the intensity of one equipment, with the β used for the MTBF.
    pub lambda: f64,
    pub confidence: f64,
    pub beta_lower: f64,
    pub beta_upper: f64,
    /// `chi_square` (common end) | `fisher` (different ends).
    pub bounds_method: String,
    /// Instantaneous MTBF of one equipment at `reference_time` (`1 / u(T)`).
    pub current_mtbf: f64,
    pub current_mtbf_lower: Option<f64>,
    pub current_mtbf_upper: Option<f64>,
    /// Common end, or the mean of the ends.
    pub reference_time: f64,
}

#[derive(Debug, Clone, serde::Serialize, PartialEq)]
pub struct TrendAnalysis {
    pub systems: usize,
    pub failures: usize,
    pub total_time: f64,
    pub common_end: bool,
    pub laplace: Option<TrendTest>,
    pub mil_hdbk_189: Option<TrendTest>,
    /// `deteriorating` | `improving` | `no_trend` | `insufficient_data`.
    pub verdict: String,
    pub crow_amsaa: Option<CrowAmsaa>,
}

fn clean(systems: &[SystemHistory]) -> Option<Vec<SystemHistory>> {
    let mut out = Vec::new();
    for s in systems {
        if !(s.end.is_finite() && s.end > 0.0) {
            continue;
        }
        if s.failures
            .iter()
            .any(|&t| !(t.is_finite() && t > 0.0 && t <= s.end * (1.0 + 1e-12)))
        {
            return None;
        }
        let mut f = s.failures.clone();
        f.sort_by(f64::total_cmp);
        out.push(SystemHistory {
            end: s.end,
            failures: f,
        });
    }
    Some(out)
}

/// Laplace test (multiple equipment, time-terminated).
#[must_use]
pub fn laplace(systems: &[SystemHistory]) -> Option<TrendTest> {
    let n: usize = systems.iter().map(|s| s.failures.len()).sum();
    if n == 0 {
        return None;
    }
    let sum_t: f64 = systems.iter().flat_map(|s| s.failures.iter()).sum();
    let centre: f64 = systems.iter().map(|s| s.failures.len() as f64 * s.end / 2.0).sum();
    let var: f64 = systems
        .iter()
        .map(|s| s.failures.len() as f64 * s.end * s.end / 12.0)
        .sum();
    if var.is_nan() || var <= 0.0 {
        return None;
    }
    let u = (sum_t - centre) / var.sqrt();
    Some(TrendTest {
        statistic: u,
        p_value: (2.0 * (1.0 - normal_cdf(u.abs()))).min(1.0),
        degrees_of_freedom: None,
    })
}

/// MIL-HDBK-189 test (multiple equipment, time-terminated).
#[must_use]
pub fn mil_hdbk_189(systems: &[SystemHistory]) -> Option<TrendTest> {
    let n: usize = systems.iter().map(|s| s.failures.len()).sum();
    if n == 0 {
        return None;
    }
    let chi: f64 = 2.0
        * systems
            .iter()
            .flat_map(|s| s.failures.iter().map(move |&t| (s.end / t).ln().max(0.0)))
            .sum::<f64>();
    let df = 2.0 * n as f64;
    let cdf = chi2_cdf(chi, df);
    Some(TrendTest {
        statistic: chi,
        p_value: (2.0 * cdf.min(1.0 - cdf)).min(1.0),
        degrees_of_freedom: Some(df),
    })
}

fn profile_score(systems: &[SystemHistory], beta: f64, n: f64, sum_ln_t: f64, scale: f64) -> f64 {
    let mut s0 = 0.0;
    let mut s1 = 0.0;
    for s in systems {
        let x = s.end / scale;
        let xb = x.powf(beta);
        s0 += xb;
        s1 += xb * x.ln();
    }
    n / beta + sum_ln_t - n * s1 / s0
}

/// Crow-AMSAA MLE and bounds at the two-sided `confidence`.
#[must_use]
pub fn crow_amsaa(systems: &[SystemHistory], confidence: f64) -> Option<CrowAmsaa> {
    let systems: Vec<&SystemHistory> = systems.iter().filter(|s| s.end > 0.0).collect();
    // Failure times must lie in (0, end]: a direct caller may not have cleaned them.
    if systems.iter().any(|s| {
        s.failures
            .iter()
            .any(|&t| !(t.is_finite() && t > 0.0 && t <= s.end * (1.0 + 1e-12)))
    }) {
        return None;
    }
    let k = systems.len();
    let n_usize: usize = systems.iter().map(|s| s.failures.len()).sum();
    if k == 0 || n_usize < 2 || !(confidence > 0.0 && confidence < 1.0) {
        return None;
    }
    let n = n_usize as f64;
    let first_end = systems[0].end;
    let common_end = systems.iter().all(|s| (s.end - first_end).abs() <= 1e-9 * first_end);
    let alpha = 1.0 - confidence;

    if common_end {
        let t = first_end;
        let sum_ln: f64 = systems
            .iter()
            .flat_map(|s| s.failures.iter().map(move |&x| (t / x).ln()))
            .sum();
        if sum_ln.is_nan() || sum_ln <= 0.0 {
            return None;
        }
        let beta_mle = n / sum_ln;
        let beta_bar = (n - 1.0) / n * beta_mle;
        let lambda = n / (k as f64 * t.powf(beta_bar));
        let mtbf = k as f64 * t / (n * beta_bar);
        let df = 2.0 * n;
        let beta_lower = beta_mle * chi2_quantile(alpha / 2.0, df) / df;
        let beta_upper = beta_mle * chi2_quantile(1.0 - alpha / 2.0, df) / df;
        let z = normal_quantile(1.0 - alpha / 2.0);
        let rr = n * (n - 1.0);
        let lo_den = n + z * z / 4.0 + (n * z * z / 2.0 + z.powi(4) / 16.0).sqrt();
        let lower = mtbf * rr / (lo_den * lo_den);
        let hi_den = n - z * (n / 2.0).sqrt();
        let upper = (hi_den > 0.0).then(|| mtbf * rr / (hi_den * hi_den));
        return Some(CrowAmsaa {
            beta_mle,
            beta_unbiased: Some(beta_bar),
            lambda,
            confidence,
            beta_lower,
            beta_upper,
            bounds_method: "chi_square".into(),
            current_mtbf: mtbf,
            current_mtbf_lower: Some(lower),
            current_mtbf_upper: upper,
            reference_time: t,
        });
    }

    // Different ends: profile likelihood.
    let scale = systems.iter().map(|s| s.end).fold(0.0_f64, f64::max);
    let sum_ln_t: f64 = systems
        .iter()
        .flat_map(|s| s.failures.iter().map(move |&x| (x / scale).ln()))
        .sum();
    let owned: Vec<SystemHistory> = systems.iter().map(|s| (*s).clone()).collect();
    let (mut lo, mut hi) = (BETA_LO, BETA_HI);
    let g = |b: f64| profile_score(&owned, b, n, sum_ln_t, scale);
    if !(g(lo) > 0.0 && g(hi) < 0.0) {
        return None;
    }
    for _ in 0..200 {
        let mid = 0.5 * (lo + hi);
        if g(mid) > 0.0 {
            lo = mid;
        } else {
            hi = mid;
        }
        if hi - lo < 1e-13 * mid {
            break;
        }
    }
    let beta = 0.5 * (lo + hi);
    let sum_tb: f64 = systems.iter().map(|s| s.end.powf(beta)).sum();
    let lambda = n / sum_tb;
    // Observed information in (β, λ).
    let s1: f64 = systems.iter().map(|s| s.end.powf(beta) * s.end.ln()).sum();
    let s2: f64 = systems.iter().map(|s| s.end.powf(beta) * s.end.ln().powi(2)).sum();
    let i_bb = n / (beta * beta) + lambda * s2;
    let i_ll = n / (lambda * lambda);
    let i_bl = s1;
    let det = i_bb * i_ll - i_bl * i_bl;
    if det.is_nan() || det <= 0.0 {
        return None;
    }
    let var_b = i_ll / det;
    let z = normal_quantile(1.0 - alpha / 2.0);
    let kf = (z * var_b.sqrt() / beta).exp();
    let t_ref = systems.iter().map(|s| s.end).sum::<f64>() / k as f64;
    let mtbf = 1.0 / (lambda * beta * t_ref.powf(beta - 1.0));
    Some(CrowAmsaa {
        beta_mle: beta,
        beta_unbiased: None,
        lambda,
        confidence,
        beta_lower: beta / kf,
        beta_upper: beta * kf,
        bounds_method: "fisher".into(),
        current_mtbf: mtbf,
        current_mtbf_lower: None,
        current_mtbf_upper: None,
        reference_time: t_ref,
    })
}

/// Trend tests and Crow-AMSAA of the equipment histories.
#[must_use]
pub fn analyse_trend(systems: &[SystemHistory], confidence: f64) -> Option<TrendAnalysis> {
    let systems = clean(systems)?;
    let failures: usize = systems.iter().map(|s| s.failures.len()).sum();
    let total_time: f64 = systems.iter().map(|s| s.end).sum();
    let common_end = systems
        .first()
        .is_some_and(|f| systems.iter().all(|s| (s.end - f.end).abs() <= 1e-9 * f.end));
    if failures < MIN_TREND_FAILURES {
        return Some(TrendAnalysis {
            systems: systems.len(),
            failures,
            total_time,
            common_end,
            laplace: None,
            mil_hdbk_189: None,
            verdict: TREND_INSUFFICIENT.into(),
            crow_amsaa: None,
        });
    }
    let lap = laplace(&systems);
    let mil = mil_hdbk_189(&systems);
    let verdict = match &mil {
        Some(m) if m.p_value < TREND_ALPHA => {
            // Small χ² (failures late in the windows) = deterioration.
            let df = m.degrees_of_freedom.unwrap_or(1.0);
            if m.statistic < df {
                TREND_DETERIORATING
            } else {
                TREND_IMPROVING
            }
        }
        Some(_) => TREND_NONE,
        None => TREND_INSUFFICIENT,
    };
    Some(TrendAnalysis {
        systems: systems.len(),
        failures,
        total_time,
        common_end,
        laplace: lap,
        mil_hdbk_189: mil,
        verdict: verdict.into(),
        crow_amsaa: crow_amsaa(&systems, confidence),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn one(end: f64, f: &[f64]) -> Vec<SystemHistory> {
        vec![SystemHistory {
            end,
            failures: f.to_vec(),
        }]
    }

    /// NIST/SEMATECH e-Handbook §8.4.5.2 (apr452): T = 1500 h, 10 failures.
    /// Published: β (NIST, = 1 − b) = 0.5165 → b̄ = 0.4835; a = 0.2913; MTBF at end = 310.234;
    /// 80 % two-sided interval (157.7139, 548.5565).
    const NIST_T: f64 = 1500.0;
    const NIST_F: [f64; 10] = [5.0, 40.0, 43.0, 175.0, 389.0, 712.0, 747.0, 795.0, 1299.0, 1478.0];

    #[test]
    fn crow_amsaa_matches_nist_example() {
        let c = crow_amsaa(&one(NIST_T, &NIST_F), 0.80).expect("fit");
        let b = c.beta_unbiased.unwrap();
        assert!((1.0 - b - 0.5165).abs() < 5e-5, "1 − b̄ = {}", 1.0 - b);
        assert!((c.lambda - 0.2913).abs() < 5e-5, "a = {}", c.lambda);
        assert!((c.current_mtbf - 310.234).abs() < 5e-3, "mtbf {}", c.current_mtbf);
        assert!((c.current_mtbf_lower.unwrap() - 157.7139).abs() < 5e-4);
        assert!((c.current_mtbf_upper.unwrap() - 548.5565).abs() < 5e-4);
        assert_eq!(c.bounds_method, "chi_square");
        assert!(c.beta_lower < c.beta_mle && c.beta_mle < c.beta_upper);
    }

    /// Same data, MIL-HDBK-189 test: published χ² = 37.23 with 20 df, significant at 98.9 %
    /// (improvement: failures further apart).
    #[test]
    fn mil_hdbk_test_matches_nist_case_study() {
        let m = mil_hdbk_189(&one(NIST_T, &NIST_F)).expect("test");
        assert!((m.statistic - 37.23).abs() < 5e-3, "chi {}", m.statistic);
        assert_eq!(m.degrees_of_freedom, Some(20.0));
        let pct = chi2_cdf(m.statistic, 20.0);
        assert!((pct - 0.989).abs() < 5e-4, "percentile {pct}");
        let a = analyse_trend(&one(NIST_T, &NIST_F), 0.90).unwrap();
        assert_eq!(a.verdict, TREND_IMPROVING);
    }

    /// NIST §8.2.3.4 simple example: repairs at 22, 58, 71, 156, 225, end 300: χ² = 13.28 with
    /// 10 df, at the 79th percentile (not significant).
    #[test]
    fn mil_hdbk_test_matches_nist_simple_example() {
        let h = one(300.0, &[22.0, 58.0, 71.0, 156.0, 225.0]);
        let m = mil_hdbk_189(&h).unwrap();
        assert!((m.statistic - 13.28).abs() < 5e-3, "chi {}", m.statistic);
        assert!((chi2_cdf(m.statistic, 10.0) - 0.79).abs() < 5e-3);
        assert_eq!(analyse_trend(&h, 0.9).unwrap().verdict, TREND_NONE);
    }

    #[test]
    fn laplace_follows_the_published_formula() {
        // z = √(12r) Σ(Tᵢ − T/2) / (r T)   (NIST §8.2.3.4).
        let f = [22.0, 58.0, 71.0, 156.0, 225.0];
        let expected = (12.0_f64 * 5.0).sqrt() * f.iter().map(|t| t - 150.0).sum::<f64>() / (5.0 * 300.0);
        let l = laplace(&one(300.0, &f)).unwrap();
        assert!((l.statistic - expected).abs() < 1e-12);
    }

    #[test]
    fn deterioration_is_detected_and_beta_above_one() {
        // Power law β = 3 quantiles: tⱼ = T (j/(n+1))^{1/3}.
        let n = 15;
        let f: Vec<f64> = (1..=n)
            .map(|j| 1000.0 * (j as f64 / (n + 1) as f64).powf(1.0 / 3.0))
            .collect();
        let a = analyse_trend(&one(1000.0, &f), 0.9).unwrap();
        assert_eq!(a.verdict, TREND_DETERIORATING);
        assert!(a.laplace.unwrap().statistic > 1.96);
        assert!(a.crow_amsaa.unwrap().beta_lower > 1.0);
    }

    #[test]
    fn different_ends_use_profile_likelihood() {
        // Two equipment with the same process: MLE must satisfy the profile equation.
        let h = vec![
            SystemHistory {
                end: 1000.0,
                failures: vec![200.0, 450.0, 700.0, 900.0],
            },
            SystemHistory {
                end: 600.0,
                failures: vec![150.0, 320.0, 500.0],
            },
        ];
        let c = crow_amsaa(&h, 0.9).unwrap();
        assert_eq!(c.bounds_method, "fisher");
        let n = 7.0;
        let sum_ln_t: f64 = h.iter().flat_map(|s| s.failures.iter().map(|t| t.ln())).sum();
        let s0: f64 = h.iter().map(|s| s.end.powf(c.beta_mle)).sum();
        let s1: f64 = h.iter().map(|s| s.end.powf(c.beta_mle) * s.end.ln()).sum();
        let score = n / c.beta_mle + sum_ln_t - n * s1 / s0;
        assert!(score.abs() < 1e-8, "score {score}");
        assert!((c.lambda - n / s0).abs() < 1e-12);
        // Same end for both reduces to the closed form.
        let eq = vec![
            SystemHistory {
                end: 1000.0,
                failures: vec![200.0, 450.0, 700.0, 900.0],
            },
            SystemHistory {
                end: 1000.0,
                failures: vec![150.0, 320.0, 500.0],
            },
        ];
        let c = crow_amsaa(&eq, 0.9).unwrap();
        let closed = 7.0
            / eq.iter()
                .flat_map(|s| s.failures.iter().map(|t| (1000.0 / t).ln()))
                .sum::<f64>();
        assert!((c.beta_mle - closed).abs() < 1e-12);
    }

    #[test]
    fn too_few_failures_give_no_verdict() {
        let a = analyse_trend(&one(500.0, &[100.0, 200.0]), 0.9).unwrap();
        assert_eq!(a.verdict, TREND_INSUFFICIENT);
        assert!(a.crow_amsaa.is_none());
        assert!(
            analyse_trend(&one(500.0, &[600.0]), 0.9).is_none(),
            "failure after the end"
        );
        assert!(
            crow_amsaa(&one(500.0, &[100.0, 200.0, 600.0]), 0.9).is_none(),
            "crow_amsaa checks failure times itself"
        );
        assert!(crow_amsaa(&one(500.0, &[0.0, 200.0, 300.0]), 0.9).is_none());
    }
}
