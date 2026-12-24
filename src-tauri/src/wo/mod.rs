pub mod access;
pub mod analytics;
pub mod attachments;
pub mod audit;
pub mod backlog;
pub mod closeout;
pub mod closeout_reference_catalog;
pub(crate) mod closeout_sync;
pub mod costs;
pub mod delay;
pub mod depannage;
pub mod depannage_validation;
pub mod domain;
pub mod execution;
pub mod execution_actor;
pub(crate) mod execution_actor_sync;
pub mod execution_log;
pub mod failure_catalogue;
pub(crate) mod failure_coding_duplicates;
pub mod failure_flag;
pub mod join;
pub mod labor;
pub mod lifecycle;
pub(crate) mod lines_sync_check;
pub mod parts;
pub mod permissions;
pub mod plan_adherence;
pub mod post_close_coding;
pub mod queries;
pub mod refused_start;
pub mod retired_equipment_review;
pub(crate) mod reverification;
pub mod self_verification;
pub mod shifts;
pub mod stats;
pub mod statuses;
pub mod subcontracting;
pub mod tasks;
pub mod time;
pub mod tools;
pub mod types;
pub mod workflow;

#[cfg(test)]
mod access_tests;
#[cfg(test)]
mod analytics_tests;
#[cfg(test)]
mod audit_tests;
#[cfg(test)]
mod backlog_tests;
#[cfg(test)]
mod closeout_gates_tests;
#[cfg(test)]
mod closeout_sync_tests;
#[cfg(test)]
pub(crate) mod closeout_tests;
#[cfg(test)]
mod depannage_tests;
#[cfg(test)]
mod depannage_validation_tests;
#[cfg(test)]
mod execution_actor_sync_tests;
#[cfg(test)]
pub(crate) mod execution_actor_tests;
#[cfg(test)]
mod execution_tests;
#[cfg(test)]
mod failure_coding_duplicates_tests;
#[cfg(test)]
mod failure_flag_tests;
#[cfg(test)]
mod gap06_regression_tests;
#[cfg(test)]
mod join_tests;
#[cfg(test)]
mod lines_sync_check_tests;
#[cfg(test)]
mod migration_tests;
#[cfg(test)]
mod part_lines_tests;
#[cfg(test)]
mod parts_to_issue_tests;
#[cfg(test)]
mod post_close_coding_tests;
#[cfg(test)]
mod refused_start_tests;
#[cfg(test)]
mod reopen_verification_tests;
#[cfg(test)]
mod retired_equipment_review_tests;
#[cfg(test)]
mod retired_equipment_tests;
#[cfg(test)]
mod shift_tests;
#[cfg(test)]
mod tests;
