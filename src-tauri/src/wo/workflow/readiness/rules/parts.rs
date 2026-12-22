use chrono::NaiveDate;

use crate::wo::workflow::readiness::rule::{check, ReadinessOutcome, ReadinessRule, RuleCategory, RuleSeverity};
use crate::wo::workflow::readiness::WoReadinessContext;

/// Material readiness for planned WO parts (stock available / reserved).
/// Severity is Recommended (warn) — tenant policy may elevate to Blocking later.
pub struct PartsReserved;

impl ReadinessRule for PartsReserved {
    fn code(&self) -> &'static str {
        "material_readiness"
    }
    fn category(&self) -> RuleCategory {
        RuleCategory::Parts
    }
    fn severity(&self) -> RuleSeverity {
        RuleSeverity::Recommended
    }
    fn validate(&self, ctx: &WoReadinessContext) -> crate::wo::workflow::readiness::rule::ReadinessCheck {
        // No planned parts → N/A (not a materials gate).
        if ctx.planned_parts_count == 0 {
            return check(self, ReadinessOutcome::Na, None);
        }
        if ctx.materials_ready {
            return check(
                self,
                ReadinessOutcome::Pass,
                Some(ready_text(ctx.materials_ready_pct, ctx.materials_reserved_pct)),
            );
        }
        let text = missing_text(
            ctx.materials_ready_pct,
            ctx.materials_missing_parts,
            ctx.materials_expected_arrival.as_deref(),
        );
        check(self, ReadinessOutcome::Fail, Some(text))
    }
}

fn ready_text(ready_pct: f64, reserved_pct: f64) -> String {
    format!("Pièces prêtes : {ready_pct:.0} % disponibles, {reserved_pct:.0} % réservées")
}

fn missing_text(ready_pct: f64, missing: i64, expected_arrival: Option<&str>) -> String {
    let lines = if missing > 1 {
        "lignes manquantes"
    } else {
        "ligne manquante"
    };
    let mut text = format!("Pièces incomplètes : {ready_pct:.0} % disponibles, {missing} {lines}");
    let arrival = expected_arrival.and_then(|s| NaiveDate::parse_from_str(s.get(..10)?, "%Y-%m-%d").ok());
    if let Some(day) = arrival {
        text.push_str(&format!(", arrivée prévue le {}", day.format("%d/%m/%Y")));
    }
    text
}

#[cfg(test)]
mod tests {
    use super::{missing_text, ready_text};

    #[test]
    fn says_in_french_whether_the_parts_are_ready() {
        assert_eq!(
            ready_text(100.0, 100.0),
            "Pièces prêtes : 100 % disponibles, 100 % réservées"
        );
        assert_eq!(
            missing_text(50.0, 2, Some("2026-12-24")),
            "Pièces incomplètes : 50 % disponibles, 2 lignes manquantes, arrivée prévue le 24/12/2026"
        );
        assert_eq!(
            missing_text(66.7, 1, Some("2026-12-24T00:00:00Z")),
            "Pièces incomplètes : 67 % disponibles, 1 ligne manquante, arrivée prévue le 24/12/2026"
        );
        assert_eq!(
            missing_text(0.0, 1, None),
            "Pièces incomplètes : 0 % disponibles, 1 ligne manquante"
        );
    }
}
