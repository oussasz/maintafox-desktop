//! Crew qualified: the people on the work order hold what it requires (habilitations,
//! authorisations, skills — `qualification::gate`), or a supervisor recorded an override. A team
//! member the start would refuse keeps it from ticking, without blocking.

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
            CrewReadiness::StartRefused(message) => {
                let mut refused = check(self, ReadinessOutcome::Warn, Some(message.clone()));
                refused.severity = RuleSeverity::Recommended;
                refused.blocking = false;
                refused
            }
            CrewReadiness::Blocked(message) => check(self, ReadinessOutcome::Fail, Some(message.clone())),
        }
    }
}
