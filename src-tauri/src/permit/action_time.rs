//! The time of an act that follows a record this PC holds: a lock removal verified, the worker of a
//! forced removal told, a personal padlock taken off (CMMS Advisor decision of 2026-12-23).
//!
//! The PC holds the earlier record, so the order of the two acts is proven, whatever the clocks of the
//! PCs that recorded them read. An act dated before the record it follows would be refused by every
//! other PC (`permit::sync_check::removal_record_breach`, `permit::workers_sync::personal_lock_breach`,
//! unchanged): when this PC's clock is behind the record, the act carries the time of the record. The
//! audit keeps what the clock read and by how much it was behind. Only a time given by the clock is
//! moved so, never one a person entered.

use chrono::{DateTime, Duration, Utc};
use serde_json::Value;

use crate::errors::AppResult;
use crate::settings::site::{instant, MAX_CLOCK_SKEW_MINUTES};

const STORED: &str = "%Y-%m-%dT%H:%M:%SZ";

/// Stable code: the lock removal is dated after this PC's clock by more than the tolerated difference.
pub const CODE_REMOVAL_CLOCK_BEHIND: &str = "PERMIT_REMOVAL_CLOCK_BEHIND";
/// Stable code: the padlock's placement is dated after this PC's clock by more than the tolerated
/// difference.
pub const CODE_PLACEMENT_CLOCK_BEHIND: &str = "PERMIT_PLACEMENT_CLOCK_BEHIND";

/// Stable code: the last reopening, completion or verification of the work order is dated after this
/// PC's clock by more than the tolerated difference (`wo::reverification`).
pub const CODE_WORK_ORDER_CLOCK_BEHIND: &str = "WO_CLOCK_BEHIND";

/// The time an act is recorded at.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ActionTime {
    /// As it is stored: this PC's clock, or the record it follows when the clock is behind it.
    pub at: String,
    /// What this PC's clock read.
    clock: String,
    /// How far the clock is behind the record, 0 when it is not.
    behind_seconds: i64,
}

impl ActionTime {
    /// The act made now, after `record` (a stored time; none or unreadable: now).
    pub(crate) fn after(record: Option<&str>) -> Self {
        Self::after_at(record, crate::clock::now())
    }

    fn after_at(record: Option<&str>, now: DateTime<Utc>) -> Self {
        let clock = now.format(STORED).to_string();
        // To the second, as stored; a record with a fraction counts at the next second, so that the act
        // is never before it.
        let clock_at = instant(&clock).unwrap_or(now);
        let follows = record.and_then(instant).map(|t| {
            if t.timestamp_subsec_nanos() == 0 {
                t
            } else {
                t - Duration::nanoseconds(i64::from(t.timestamp_subsec_nanos())) + Duration::seconds(1)
            }
        });
        match follows.filter(|t| *t > clock_at) {
            Some(t) => Self {
                at: t.format(STORED).to_string(),
                clock,
                behind_seconds: (t - clock_at).num_seconds(),
            },
            None => Self {
                at: clock.clone(),
                clock,
                behind_seconds: 0,
            },
        }
    }

    /// [`Self::after`] a lock removal, refused beyond the tolerated difference: one of the two clocks is
    /// wrong, and the record would be too.
    pub(crate) fn after_removal(removed_at: Option<&str>) -> AppResult<Self> {
        Self::after(removed_at).within_tolerance(CODE_REMOVAL_CLOCK_BEHIND, "The lock removal", "removed_at")
    }

    /// [`Self::after`] the placement of a padlock, refused beyond the tolerated difference.
    pub(crate) fn after_placement(placed_at: &str) -> AppResult<Self> {
        Self::after(Some(placed_at)).within_tolerance(
            CODE_PLACEMENT_CLOCK_BEHIND,
            "The padlock's placement",
            "placed_at",
        )
    }

    /// [`Self::after`] a record of a work order, refused beyond the tolerated difference.
    pub(crate) fn after_work_order_record(record: Option<&str>) -> AppResult<Self> {
        Self::after(record).within_tolerance(CODE_WORK_ORDER_CLOCK_BEHIND, "The last step of this work order", "last")
    }

    fn within_tolerance(self, code: &str, record: &str, param: &str) -> AppResult<Self> {
        if self.behind_seconds <= MAX_CLOCK_SKEW_MINUTES * 60 {
            return Ok(self);
        }
        Err(crate::errors::org_validation_failed(
            code,
            format!(
                "{record} is dated {}, more than {MAX_CLOCK_SKEW_MINUTES} minutes after this PC's time.",
                self.at
            ),
            crate::errors::issue_params(&[(param, self.at.clone())]),
        ))
    }

    /// Adds to an audit's details what this PC's clock read, when it was behind the record.
    pub(crate) fn audited(&self, mut details: Value) -> Value {
        if self.behind_seconds > 0 {
            details["pc_clock"] = Value::from(self.clock.clone());
            details["pc_clock_behind_seconds"] = Value::from(self.behind_seconds);
        }
        details
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(record: &str) -> ActionTime {
        let now = instant("2026-12-23T10:00:00.900Z").expect("a time");
        ActionTime::after_at(Some(record), now)
    }

    #[test]
    fn the_later_of_the_clock_and_the_record_is_written() {
        for (record, written, behind) in [
            ("2026-12-23T09:59:00Z", "2026-12-23T10:00:00Z", 0),
            ("2026-12-23T10:00:00Z", "2026-12-23T10:00:00Z", 0),
            ("2026-12-23T10:00:01Z", "2026-12-23T10:00:01Z", 1),
            ("2026-12-23T10:10:00Z", "2026-12-23T10:10:00Z", 600),
            // Another form of the same time, and a fraction never cut below the record.
            ("2026-12-23T11:03:00+01:00", "2026-12-23T10:03:00Z", 180),
            ("2026-12-23T10:00:00.950Z", "2026-12-23T10:00:01Z", 1),
            ("not a time", "2026-12-23T10:00:00Z", 0),
        ] {
            let time = at(record);
            assert_eq!((time.at.as_str(), time.behind_seconds), (written, behind), "{record}");
            assert_eq!(time.clock, "2026-12-23T10:00:00Z");
        }
    }

    #[test]
    fn the_tolerated_difference_is_accepted_and_no_more() {
        let accepted = |record: &str| {
            at(record)
                .within_tolerance(CODE_REMOVAL_CLOCK_BEHIND, "The lock removal", "removed_at")
                .is_ok()
        };
        assert!(accepted("2026-12-23T10:10:00Z"));
        assert!(!accepted("2026-12-23T10:10:01Z"));
    }

    #[test]
    fn the_audit_says_so_only_when_the_clock_was_behind() {
        let details = serde_json::json!({ "code": "PTW-1" });
        assert_eq!(at("2026-12-23T09:00:00Z").audited(details.clone()), details);
        assert_eq!(
            at("2026-12-23T10:02:00Z").audited(details),
            serde_json::json!({ "code": "PTW-1", "pc_clock": "2026-12-23T10:00:00Z", "pc_clock_behind_seconds": 120 })
        );
    }
}
