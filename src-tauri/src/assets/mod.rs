//! Asset identity and lifecycle module.
//!
//! This module provides the Rust service layer for PRD §6.3 — the governed
//! equipment and asset registry backbone.
//!
//! The database tables were created in Phase 1 migration 005 (`equipment`,
//! `equipment_classes`, `equipment_hierarchy`, `equipment_meters`,
//! `equipment_lifecycle_events`) and extended by migration 010 with governed
//! identity columns (`maintainable_boundary`, `decommissioned_at`,
//! `asset_external_ids`, effective-dated hierarchy).
//!
//! Sub-module layout:
//!   `identity`  — asset identity CRUD, classification validation, org binding
//!   `hierarchy` — parent-child relations, cycle checks, org-node moves (Sprint S2)
//!   `lifecycle` — append-only lifecycle event history (File 02, Sprint S1)
//!   `meters`    — meter definitions and governed readings (File 02, Sprint S2)
//!   `documents` — governed document link references (File 02, Sprint S3)

pub mod bindings;
pub mod breakdown_stops;
pub mod characteristics;
pub mod criticality;
pub mod decommission;
pub mod documents;
pub mod governance;
pub mod health;
pub mod hierarchy;
pub mod history;
pub mod identity;
pub mod import;
pub mod isolation_points;
pub mod lifecycle;
pub mod maintenance_profile;
pub mod meters;
pub mod photos;
pub mod registry_metrics;
pub mod repeat_failures;
pub mod search;
pub mod spare_parts;
pub mod taxonomy_reference;
pub mod transfer;
pub mod tree;

#[cfg(test)]
mod characteristics_tests;
#[cfg(test)]
mod decommission_tests;
#[cfg(test)]
mod documents_tests;
#[cfg(test)]
mod hierarchy_tests;
#[cfg(test)]
mod identity_tests;
#[cfg(test)]
mod import_tests;
#[cfg(test)]
mod isolation_points_tests;
#[cfg(test)]
mod lifecycle_tests;
#[cfg(test)]
mod meters_tests;
#[cfg(test)]
mod repeat_failures_tests;
#[cfg(test)]
mod transfer_tests;
#[cfg(test)]
mod tree_tests;
#[cfg(test)]
mod upgrade_tests;

// Re-export most-used types at module root for clean import in command handlers.
pub use bindings::AssetBindingSummary;
pub use decommission::DecommissionAssetPayload;
pub use documents::{AssetDocumentLink, UpsertDocumentLinkPayload};
pub use governance::{ConflictCategory, NormalizedImportRow, ValidationMessage, ValidationOutcome};
pub use hierarchy::{AssetHierarchyRow, LinkAssetPayload};
pub use history::{AssetHistoryEvent, AssetHistoryQuery, AssetHistorySummary};
pub use identity::{Asset, CreateAssetPayload, UpdateAssetIdentityPayload};
pub use import::{ApplyPolicy, ApplyResult, ImportBatchSummary, ImportEvent, ImportPreview, ImportPreviewRow};
pub use lifecycle::{AssetLifecycleEvent, RecordLifecycleEventPayload};
pub use meters::{AssetMeter, CreateAssetMeterPayload, MeterReading, RecordMeterReadingPayload};
pub use taxonomy_reference::{EquipmentTaxonomyCatalog, EquipmentTaxonomyOption};
