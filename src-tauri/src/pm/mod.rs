//! Preventive Maintenance bounded context (PRD §6.9).

pub mod access;
pub mod compliance;
pub mod coverage;
pub mod domain;
pub mod due_day;
pub mod duplicate;
pub mod four_eyes;
pub mod generation;
pub mod generation_control;
pub mod plan_tools;
pub mod queries;
pub mod reason_catalog;
pub mod schedule;
pub mod scheduler;
pub mod sync_check;
pub mod version_clash;
pub mod wo_content;

#[cfg(test)]
mod access_tests;
#[cfg(test)]
mod benchmark_tests;
#[cfg(test)]
mod due_day_tests;
#[cfg(test)]
mod duplicate_tests;
#[cfg(test)]
mod four_eyes_tests;
#[cfg(test)]
mod sync_check_tests;
#[cfg(test)]
mod tests;
