//! Special functions and a portable random generator for the reliability calculations:
//! regularised incomplete gamma, χ² and standard normal distributions, and SplitMix64.
//!
//! - `gamma_p` / `gamma_q`: series for `x < a + 1`, Lentz continued fraction otherwise
//!   (Numerical Recipes §6.2); relative accuracy ~1e-14.
//! - χ² quantile: bracketed bisection on the CDF (monotone), to 1e-12 relative.
//! - normal quantile: Acklam's rational approximation refined by one Halley step on `normal_cdf`.
//! - `SplitMix64`: the stated output of Steele, Lea & Flood (2014). Unlike `rand::StdRng`, its
//!   sequence never changes between library versions, so a bootstrap p-value printed in a
//!   validated study report can be reproduced.

pub use crate::reliability::life_metrics::ln_gamma;

const EPS: f64 = 1e-15;
const MAX_ITER: usize = 10_000;
const TINY: f64 = 1e-300;

/// Lower regularised incomplete gamma `P(a, x) = γ(a, x) / Γ(a)`, `a > 0`, `x ≥ 0`.
#[must_use]
pub fn gamma_p(a: f64, x: f64) -> f64 {
    if a.is_nan() || a <= 0.0 || x.is_nan() {
        return f64::NAN;
    }
    if x <= 0.0 {
        return 0.0;
    }
    if x < a + 1.0 {
        gamma_series(a, x)
    } else {
        1.0 - gamma_cf(a, x)
    }
}

/// Upper regularised incomplete gamma `Q(a, x) = 1 − P(a, x)`, computed without cancellation.
#[must_use]
pub fn gamma_q(a: f64, x: f64) -> f64 {
    if a.is_nan() || a <= 0.0 || x.is_nan() {
        return f64::NAN;
    }
    if x <= 0.0 {
        return 1.0;
    }
    if x < a + 1.0 {
        1.0 - gamma_series(a, x)
    } else {
        gamma_cf(a, x)
    }
}

fn gamma_series(a: f64, x: f64) -> f64 {
    let mut ap = a;
    let mut sum = 1.0 / a;
    let mut del = sum;
    for _ in 0..MAX_ITER {
        ap += 1.0;
        del *= x / ap;
        sum += del;
        if del.abs() < sum.abs() * EPS {
            break;
        }
    }
    sum * (-x + a * x.ln() - ln_gamma(a)).exp()
}

fn gamma_cf(a: f64, x: f64) -> f64 {
    let mut b = x + 1.0 - a;
    let mut c = 1.0 / TINY;
    let mut d = 1.0 / b;
    let mut h = d;
    for i in 1..MAX_ITER {
        let an = -(i as f64) * (i as f64 - a);
        b += 2.0;
        d = an * d + b;
        if d.abs() < TINY {
            d = TINY;
        }
        c = b + an / c;
        if c.abs() < TINY {
            c = TINY;
        }
        d = 1.0 / d;
        let del = d * c;
        h *= del;
        if (del - 1.0).abs() < EPS {
            break;
        }
    }
    (-x + a * x.ln() - ln_gamma(a)).exp() * h
}

/// χ² CDF with `k` degrees of freedom.
#[must_use]
pub fn chi2_cdf(x: f64, k: f64) -> f64 {
    gamma_p(k / 2.0, x / 2.0)
}

/// χ² upper tail `P(X > x)`.
#[must_use]
pub fn chi2_sf(x: f64, k: f64) -> f64 {
    gamma_q(k / 2.0, x / 2.0)
}

/// χ² quantile: the `x` with `chi2_cdf(x, k) = p`, `0 < p < 1`.
#[must_use]
pub fn chi2_quantile(p: f64, k: f64) -> f64 {
    if !(p > 0.0 && p < 1.0) || k.is_nan() || k <= 0.0 {
        return f64::NAN;
    }
    let mut lo = 0.0_f64;
    let mut hi = k.max(1.0);
    while chi2_cdf(hi, k) < p {
        hi *= 2.0;
        if !hi.is_finite() {
            return f64::NAN;
        }
    }
    for _ in 0..300 {
        let mid = 0.5 * (lo + hi);
        if chi2_cdf(mid, k) < p {
            lo = mid;
        } else {
            hi = mid;
        }
        if hi - lo <= 1e-12 * hi.max(1e-300) {
            break;
        }
    }
    0.5 * (lo + hi)
}

/// Complementary error function.
#[must_use]
pub fn erfc(x: f64) -> f64 {
    if x.is_nan() {
        return f64::NAN;
    }
    if x >= 0.0 {
        gamma_q(0.5, x * x)
    } else {
        2.0 - gamma_q(0.5, x * x)
    }
}

/// Standard normal CDF Φ(z).
#[must_use]
pub fn normal_cdf(z: f64) -> f64 {
    0.5 * erfc(-z / std::f64::consts::SQRT_2)
}

/// Standard normal quantile Φ⁻¹(p), `0 < p < 1`.
#[must_use]
pub fn normal_quantile(p: f64) -> f64 {
    if !(p > 0.0 && p < 1.0) {
        return f64::NAN;
    }
    const A: [f64; 6] = [
        -3.969_683_028_665_376e1,
        2.209_460_984_245_205e2,
        -2.759_285_104_469_687e2,
        1.383_577_518_672_69e2,
        -3.066_479_806_614_716e1,
        2.506_628_277_459_239,
    ];
    const B: [f64; 5] = [
        -5.447_609_879_822_406e1,
        1.615_858_368_580_409e2,
        -1.556_989_798_598_866e2,
        6.680_131_188_771_972e1,
        -1.328_068_155_288_572e1,
    ];
    const C: [f64; 6] = [
        -7.784_894_002_430_293e-3,
        -3.223_964_580_411_365e-1,
        -2.400_758_277_161_838,
        -2.549_732_539_343_734,
        4.374_664_141_464_968,
        2.938_163_982_698_783,
    ];
    const D: [f64; 4] = [
        7.784_695_709_041_462e-3,
        3.224_671_290_700_398e-1,
        2.445_134_137_142_996,
        3.754_408_661_907_416,
    ];
    const P_LOW: f64 = 0.024_25;
    let x = if p < P_LOW {
        let q = (-2.0 * p.ln()).sqrt();
        (((((C[0] * q + C[1]) * q + C[2]) * q + C[3]) * q + C[4]) * q + C[5])
            / ((((D[0] * q + D[1]) * q + D[2]) * q + D[3]) * q + 1.0)
    } else if p <= 1.0 - P_LOW {
        let q = p - 0.5;
        let r = q * q;
        (((((A[0] * r + A[1]) * r + A[2]) * r + A[3]) * r + A[4]) * r + A[5]) * q
            / (((((B[0] * r + B[1]) * r + B[2]) * r + B[3]) * r + B[4]) * r + 1.0)
    } else {
        let q = (-2.0 * (1.0 - p).ln()).sqrt();
        -(((((C[0] * q + C[1]) * q + C[2]) * q + C[3]) * q + C[4]) * q + C[5])
            / ((((D[0] * q + D[1]) * q + D[2]) * q + D[3]) * q + 1.0)
    };
    // One Halley step on Φ(x) − p.
    let e = normal_cdf(x) - p;
    let u = e * (2.0 * std::f64::consts::PI).sqrt() * (x * x / 2.0).exp();
    x - u / (1.0 + x * u / 2.0)
}

/// SplitMix64 (Steele, Lea & Flood 2014): portable, fixed sequence for a given seed.
#[derive(Debug, Clone)]
pub struct SplitMix64(u64);

impl SplitMix64 {
    #[must_use]
    pub fn new(seed: u64) -> Self {
        Self(seed)
    }

    pub fn next_u64(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z ^ (z >> 31)
    }

    /// Uniform in the open interval (0, 1): 53 random bits, never exactly 0 or 1.
    pub fn next_open01(&mut self) -> f64 {
        ((self.next_u64() >> 11) as f64 + 0.5) / (1u64 << 53) as f64
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn close(a: f64, b: f64, tol: f64) -> bool {
        (a - b).abs() <= tol * b.abs().max(1e-300)
    }

    // Reference values: standard statistical tables (Abramowitz & Stegun 26.2, 26.4), to the
    // digits published in R 4.x `qchisq`, `pchisq`, `qnorm`, `pnorm`.
    #[test]
    fn chi2_quantiles_match_tables() {
        assert!(close(chi2_quantile(0.95, 1.0), 3.841_458_820_694_124, 1e-9));
        assert!(close(chi2_quantile(0.95, 10.0), 18.307_038_053_275_146, 1e-9));
        assert!(close(chi2_quantile(0.05, 20.0), 10.850_811_394_182_59, 1e-9));
        assert!(close(chi2_quantile(0.10, 2.0), 0.210_721_031_315_652_5, 1e-9));
        assert!(close(chi2_quantile(0.995, 40.0), 66.765_961_832_803_6, 1e-9));
    }

    #[test]
    fn chi2_cdf_matches_tables() {
        assert!(close(chi2_cdf(3.841_458_820_694_124, 1.0), 0.95, 1e-12));
        assert!(close(chi2_sf(18.307_038_053_275_146, 10.0), 0.05, 1e-10));
        // χ²(2) is exponential with mean 2: P(X ≤ x) = 1 − e^{−x/2}.
        assert!(close(chi2_cdf(3.0, 2.0), 1.0 - (-1.5_f64).exp(), 1e-13));
    }

    #[test]
    fn normal_matches_tables() {
        assert!(close(normal_cdf(1.96), 0.975_002_104_851_779_5, 1e-12));
        assert!(close(normal_cdf(-1.0), 0.158_655_253_931_457_05, 1e-12));
        assert!(close(normal_quantile(0.95), 1.644_853_626_951_472_2, 1e-12));
        assert!(close(normal_quantile(0.975), 1.959_963_984_540_054, 1e-12));
        assert!(close(normal_quantile(0.001), -3.090_232_306_167_813_5, 1e-12));
        assert!(close(normal_quantile(0.9), 1.281_551_565_544_600_5, 1e-12));
    }

    #[test]
    fn ln_gamma_half() {
        assert!(close(ln_gamma(0.5), 0.572_364_942_924_700_1, 1e-13));
    }

    #[test]
    fn splitmix_is_fixed_and_open() {
        // First outputs of SplitMix64 seeded with 0 (reference implementation, Vigna).
        let mut r = SplitMix64::new(0);
        assert_eq!(r.next_u64(), 0xE220_A839_7B1D_CDAF);
        assert_eq!(r.next_u64(), 0x6E78_9E6A_A1B9_65F4);
        let mut r = SplitMix64::new(42);
        for _ in 0..10_000 {
            let u = r.next_open01();
            assert!(u > 0.0 && u < 1.0);
        }
    }
}
