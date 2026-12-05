//! Spare-parts stock by the Poisson law (IEC 60300-3-12 logistic support; classic
//! "stock level for a service level" sizing).
//!
//! Demand for a part over the replenishment lead time `L` comes from `n` installed items, each
//! failing at the rate `λ` (per hour of the study time base). For a constant rate — or, by
//! Drenick's theorem, for many renewing items whatever their life law, with `λ = 1 / MTTF` —
//! the demand is Poisson with mean `m = n · λ · L`. The stock `S` is the smallest level with
//! `P(X ≤ S) ≥` the target service level (probability of no stock-out during one lead time).
//! `P(X ≤ s) = Q(s + 1, m)`, the upper regularised incomplete gamma, so the sum is exact for any
//! `m` (no factorial overflow).

use crate::errors::{AppError, AppResult};
use crate::reliability::special::gamma_q;

/// Highest stock level searched (beyond it the input is unrealistic for one part).
pub const SPARES_MAX_LEVEL: u32 = 10_000;

#[derive(Debug, Clone, serde::Deserialize, serde::Serialize, PartialEq)]
pub struct SparesInput {
    /// Items of this part installed (in service).
    pub installed_quantity: u32,
    /// Failures per item per hour (`1 / MTTF`, `1 / MTBF`).
    pub failure_rate_per_hour: f64,
    /// Replenishment lead time in hours of the same time base.
    pub lead_time_hours: f64,
    /// Target probability of no stock-out during one lead time (0–1, exclusive).
    pub target_service_level: f64,
    /// Stock held today, to show its service level.
    #[serde(default)]
    pub current_stock: Option<u32>,
}

#[derive(Debug, Clone, serde::Serialize, PartialEq)]
pub struct StockLevel {
    pub stock: u32,
    /// `P(demand ≤ stock)` during one lead time.
    pub service_level: f64,
}

#[derive(Debug, Clone, serde::Serialize, PartialEq)]
pub struct SparesResult {
    pub mean_demand: f64,
    pub recommended_stock: u32,
    pub recommended_service_level: f64,
    pub current_service_level: Option<f64>,
    /// Levels 0 … recommended + 2.
    pub levels: Vec<StockLevel>,
}

/// `P(X ≤ s)` for `X ~ Poisson(m)`.
#[must_use]
pub fn poisson_cdf(s: u32, m: f64) -> f64 {
    if m <= 0.0 {
        return 1.0;
    }
    gamma_q(f64::from(s) + 1.0, m)
}

fn invalid(code: &str) -> AppError {
    AppError::ValidationFailed(vec![code.to_string()])
}

/// Stock level for the target service level.
pub fn size_stock(input: &SparesInput) -> AppResult<SparesResult> {
    if input.installed_quantity == 0 {
        return Err(invalid("GATE_REL_SPARES_QUANTITY"));
    }
    if !(input.failure_rate_per_hour.is_finite() && input.failure_rate_per_hour > 0.0) {
        return Err(invalid("GATE_REL_SPARES_RATE"));
    }
    if !(input.lead_time_hours.is_finite() && input.lead_time_hours > 0.0) {
        return Err(invalid("GATE_REL_SPARES_LEAD_TIME"));
    }
    if !(input.target_service_level > 0.0 && input.target_service_level < 1.0) {
        return Err(invalid("GATE_REL_SPARES_SERVICE_LEVEL"));
    }
    let m = f64::from(input.installed_quantity) * input.failure_rate_per_hour * input.lead_time_hours;
    if !m.is_finite() {
        return Err(invalid("GATE_REL_SPARES_DEMAND_TOO_HIGH"));
    }
    let mut s = 0u32;
    while poisson_cdf(s, m) < input.target_service_level {
        s += 1;
        if s > SPARES_MAX_LEVEL {
            return Err(invalid("GATE_REL_SPARES_DEMAND_TOO_HIGH"));
        }
    }
    let levels = (0..=s + 2)
        .map(|k| StockLevel {
            stock: k,
            service_level: poisson_cdf(k, m),
        })
        .collect();
    Ok(SparesResult {
        mean_demand: m,
        recommended_stock: s,
        recommended_service_level: poisson_cdf(s, m),
        current_service_level: input.current_stock.map(|c| poisson_cdf(c, m)),
        levels,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Poisson table (m = 2): 0.1353, 0.4060, 0.6767, 0.8571, 0.9473, 0.9834.
    #[test]
    fn poisson_cdf_matches_table() {
        let table = [
            0.135_335_283,
            0.406_005_850,
            0.676_676_416,
            0.857_123_460,
            0.947_346_983,
            0.983_436_391,
        ];
        for (s, p) in table.iter().enumerate() {
            assert!((poisson_cdf(s as u32, 2.0) - p).abs() < 1e-8, "s={s}");
        }
        // Large mean: no overflow; P(X ≤ m) slightly above 0.5.
        let p = poisson_cdf(1000, 1000.0);
        assert!(p > 0.5 && p < 0.52, "{p}");
    }

    #[test]
    fn stock_for_95_percent_at_mean_two() {
        // 4 pumps, MTBF 8 760 h each, lead time 4 380 h → m = 2 → S = 5 (P = 0.9834 ≥ 0.95).
        let r = size_stock(&SparesInput {
            installed_quantity: 4,
            failure_rate_per_hour: 1.0 / 8760.0,
            lead_time_hours: 4380.0,
            target_service_level: 0.95,
            current_stock: Some(2),
        })
        .unwrap();
        assert!((r.mean_demand - 2.0).abs() < 1e-12);
        // P(X ≤ 4) = 0.9473 < 0.95, so 5.
        assert_eq!(r.recommended_stock, 5);
        assert!((r.recommended_service_level - 0.983_436_391).abs() < 1e-8);
        assert!((r.current_service_level.unwrap() - 0.676_676_416).abs() < 1e-8);
        assert_eq!(r.levels.len(), r.recommended_stock as usize + 3);
    }

    #[test]
    fn rejects_bad_inputs() {
        let base = SparesInput {
            installed_quantity: 1,
            failure_rate_per_hour: 1e-4,
            lead_time_hours: 100.0,
            target_service_level: 0.9,
            current_stock: None,
        };
        assert!(size_stock(&SparesInput {
            installed_quantity: 0,
            ..base.clone()
        })
        .is_err());
        assert!(size_stock(&SparesInput {
            target_service_level: 1.0,
            ..base.clone()
        })
        .is_err());
        assert!(size_stock(&SparesInput {
            lead_time_hours: -1.0,
            ..base.clone()
        })
        .is_err());
        // Demand that overflows to infinity is refused, not sized as zero stock.
        assert!(size_stock(&SparesInput {
            installed_quantity: u32::MAX,
            failure_rate_per_hour: f64::MAX,
            lead_time_hours: 1e300,
            ..base
        })
        .is_err());
    }
}
