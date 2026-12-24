//! Crew qualified: the people on the work order hold what it requires (habilitations,
//! authorisations, skills — `qualification::gate`), or a supervisor recorded an override. A crew
//! only partly qualified does not tick either; it does not block, as the others can start.

use crate::qualification::gate::CrewReadiness;
use crate::wo::workflow::readiness::rule::{check, ReadinessOutcome, ReadinessRule, RuleCategory, RuleSeverity};
use crate::wo::workflow::readiness::WoReadinessContext;

pub struct CrewQualified;

impl ReadinessRule for CrewQualified {
    fn code(&self) -> &'static str {
        "crew_qualified"
    }
    fn category(&self) -> RuleCategory {
        RuleCategory::Assignment
    }
    fn severity(&self) -> RuleSeverity {
        RuleSeverity::Blocking
    }
    fn validate(&self, ctx: &WoReadinessContext) -> crate::wo::workflow::readiness::rule::ReadinessCheck {
        match &ctx.crew {
            CrewReadiness::Qualified => check(self, ReadinessOutcome::Pass, None),
            CrewReadiness::Partly(message) => {
                let mut partly = check(self, ReadinessOutcome::Fail, Some(message.clone()));
                partly.severity = RuleSeverity::Recommended;
                partly.blocking = false;
                partly
            }
            CrewReadiness::Blocked(message) => check(self, ReadinessOutcome::Fail, Some(message.clone())),
        }
    }
}
