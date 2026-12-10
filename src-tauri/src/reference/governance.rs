//! Reference governance policy — single decision engine (A/B/C).
//!
//! Product philosophy: `docs/engineering/REFERENCE_GOVERNANCE.md`
//!
//! Every backend permission for create / edit / deactivate / move / draft-set /
//! publish / operational-create must go through this module. Call sites must not
//! re-implement checks against raw `governance_level`, `is_extendable`, or
//! ad-hoc domain-code branches.
//!
//! # Enforcement phases
//!
//! - [`EnforcementPhase::Compat`]: Category A fully read-only; B/C draft-only
//!   mutate; B draft/publish still allowed (bridge before UI cutover).
//! - [`EnforcementPhase::Target`] (**active**): B live CRUD on published working
//!   catalog; draft/publish restricted to C; A fully read-only for tenants.
//!
//! Flip [`ACTIVE_ENFORCEMENT_PHASE`] only intentionally — Manager and Combobox
//! consume the same capability snapshot and need no structural rewrite.

use crate::errors::{AppError, AppResult};
use crate::reference::audience::DomainAudience;
use crate::reference::domains::ReferenceDomain;
use crate::reference::sets::ReferenceSet;
use serde::{Deserialize, Serialize};

// ─── Categories ───────────────────────────────────────────────────────────────

/// Canonical governance category (A / B / C).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum GovernanceCategory {
    /// A — System Catalog (product-owned, tenant read-only).
    SystemCatalog,
    /// B — Operational Dictionary (tenant live CRUD under Target phase).
    OperationalDictionary,
    /// C — Controlled Business Catalog (draft → publish).
    ControlledCatalog,
}

impl GovernanceCategory {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::SystemCatalog => "system_catalog",
            Self::OperationalDictionary => "operational_dictionary",
            Self::ControlledCatalog => "controlled_catalog",
        }
    }

    pub fn parse(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "system_catalog" | "a" => Some(Self::SystemCatalog),
            "operational_dictionary" | "b" => Some(Self::OperationalDictionary),
            "controlled_catalog" | "c" => Some(Self::ControlledCatalog),
            _ => None,
        }
    }
}

pub const GOVERNANCE_CATEGORIES: &[&str] = &["system_catalog", "operational_dictionary", "controlled_catalog"];

// ─── Enforcement phase ────────────────────────────────────────────────────────

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EnforcementPhase {
    /// Preserve B/C draft-only mutate; A is read-only (Manager SSOT).
    Compat,
    /// Full A/B/C target matrix (enable in a later PR).
    Target,
}

impl EnforcementPhase {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Compat => "compat",
            Self::Target => "target",
        }
    }
}

/// Active enforcement. Keep Compat until Combobox also consumes Target rules.
pub const ACTIVE_ENFORCEMENT_PHASE: EnforcementPhase = EnforcementPhase::Target;

// ─── Canonical domain → category map ──────────────────────────────────────────

/// Known production domain codes → category (philosophy table).
fn category_for_known_code(code: &str) -> Option<GovernanceCategory> {
    match normalize_domain_code(code).as_str() {
        "EQUIPMENT.STATUS"
        | "EQUIPMENT.CRITICALITY"
        | "DI.IMPACT_LEVEL"
        | "WORK.URGENCY"
        | "WORK.MAINTENANCE_NATURES"
        | "WORK.ORDER_TYPES"
        // Physical dimensions of the units: the conversion guard depends on them (`units`).
        | "MEASURE.DIMENSIONS"
        // LOTO energy sources (ISO 14118 / OSHA 1910.147), `permit::energy_reference`.
        | "PERMIT.ENERGY_TYPES"
        // Severity of a PM finding: mapped to the follow-up urgency (`pm::reason_catalog`).
        | "PM.FINDING_SEVERITY"
        // Employment statuses: `active` / `terminated` drive availability and locking.
        | "PERSONNEL.EMPLOYMENT_STATUSES" => Some(GovernanceCategory::SystemCatalog),

        "EQUIPMENT.FAMILY"
        | "EQUIPMENT.SUBFAMILY"
        | "DI.ORIGIN"
        | "DI.DISPOSITION"
        // Reasons of the request review decisions (return for information, deferral).
        | "DI.RETURN_REASON"
        | "DI.DEFERRAL_REASON"
        | "PERSONNEL.SKILLS"
        | "ORG.SCHEDULE_CLASS"
        | "WORK.DELAY_REASONS"
        | "WORK.PART_UNUSED_REASON"
        // How a plant isolates an energy for LOTO (`permit::energy_reference`).
        | "PERMIT.ISOLATION_METHODS"
        // Why a PM is deferred, missed or cancelled (`pm::reason_catalog`).
        | "PM.DEFERRAL_REASONS"
        // Personnel and document lists of each plant (`personnel::reference_lists`,
        // `library_documents`); absence types carry a required behaviour tag.
        | "PERSONNEL.EMPLOYMENT_TYPES"
        | "PERSONNEL.ABSENCE_TYPES"
        | "PERSONNEL.POSITION_CATEGORIES"
        | "DOCUMENT.CATEGORIES"
        // Message categories of each plant (`messaging`).
        | "MSG.CATEGORY" => Some(GovernanceCategory::OperationalDictionary),

        // Equipment classes (ISO 14224 taxonomy): the product seeds the baseline classes, each plant
        // adds its own (presses, boilers, transformers, packaging lines, …) through draft → publish.
        // The seeded classes stay protected (see `system_values_locked`).
        "EQUIPMENT.CLASS"
        | "WORK.FAILURE_MODES"
        | "WORK.SYMPTOMS"
        | "WORK.FAILURE_CAUSES"
        | "WORK.FAILURE_EFFECTS"
        | "PM.MAINTENANCE_TASK_LIST"
        // Electrical habilitations (NF C 18-510): starter symbols, the company adds or retires its own.
        | "PERSONNEL.HABILITATIONS"
        // Request types differ per plant and are extended through draft → publish (owner, 2026-10-15).
        | "DI.REQUEST_TYPE"
        // A plant's own OT sub-types, each under one protected maintenance nature, governed through
        // draft → validate → publish like the other governed lists (owner, 2026-10-15).
        | "WORK.ORDER_SUBTYPES"
        // Units of measure: the plant adds its own units through draft → validate → publish, every
        // module links them by id (`units`, owner decision of the reference data review).
        | "MEASURE.UNITS"
        // ISO 4217 currencies: shipped ones, the plant adds others (`reference::currencies`).
        | "INVENTORY.CURRENCY" => Some(GovernanceCategory::ControlledCatalog),

        _ => None,
    }
}

/// Domains that require analytical publish impact / protected delete semantics.
/// Subset of Category A (not all system catalogs).
fn is_analytical_system_code(code: &str) -> bool {
    matches!(normalize_domain_code(code).as_str(), "DI.IMPACT_LEVEL")
}

fn normalize_domain_code(code: &str) -> String {
    code.trim().to_ascii_uppercase()
}

/// Map legacy `governance_level` when no known code / stored category exists.
fn category_from_legacy_level(governance_level: &str) -> GovernanceCategory {
    match governance_level.trim() {
        "tenant_managed" => GovernanceCategory::OperationalDictionary,
        "protected_analytical" | "system_seeded" | "erp_synced" => GovernanceCategory::SystemCatalog,
        _ => GovernanceCategory::OperationalDictionary,
    }
}

/// Resolve the effective category for a domain.
///
/// Precedence: known product code map → stored `governance_category` → legacy level.
///
/// The product domains of the map are governed by this file alone: the stored column is only a
/// copy kept aligned by the integrity seeders, and some seeders write a fixed value for it. Letting
/// the map win keeps one decision for those domains whatever an older seeder or replica stored.
/// Tenant-created domains (codes outside the map) keep their stored category.
pub fn resolve_category(
    domain_code: &str,
    legacy_governance_level: &str,
    stored_category: Option<&str>,
) -> GovernanceCategory {
    if let Some(cat) = category_for_known_code(domain_code) {
        return cat;
    }
    if let Some(raw) = stored_category {
        if let Some(cat) = GovernanceCategory::parse(raw) {
            return cat;
        }
    }
    category_from_legacy_level(legacy_governance_level)
}

/// Resolve category from a loaded domain row.
pub fn category_of(domain: &ReferenceDomain) -> GovernanceCategory {
    resolve_category(
        &domain.code,
        &domain.governance_level,
        Some(domain.governance_category.as_str()),
    )
}

/// Derive category to persist when creating/updating a domain.
pub fn derive_category_for_persist(domain_code: &str, legacy_governance_level: &str) -> GovernanceCategory {
    resolve_category(domain_code, legacy_governance_level, None)
}

/// Compat `is_extendable` mirror derived from category (A=false; B/C=true).
pub fn default_is_extendable(category: GovernanceCategory) -> bool {
    !matches!(category, GovernanceCategory::SystemCatalog)
}

// ─── Capability queries ───────────────────────────────────────────────────────

fn set_is_draft(set: &ReferenceSet) -> bool {
    set.status == "draft"
}

/// Operational create-from-dropdown (published working catalog).
pub fn allows_operational_create(category: GovernanceCategory) -> bool {
    match ACTIVE_ENFORCEMENT_PHASE {
        EnforcementPhase::Compat | EnforcementPhase::Target => {
            matches!(category, GovernanceCategory::OperationalDictionary)
        }
    }
}

/// Manager / draft CRUD create-update-deactivate-move on a given set.
pub fn allows_value_mutation(category: GovernanceCategory, set: &ReferenceSet) -> bool {
    match ACTIVE_ENFORCEMENT_PHASE {
        EnforcementPhase::Compat => match category {
            GovernanceCategory::SystemCatalog => false,
            GovernanceCategory::OperationalDictionary | GovernanceCategory::ControlledCatalog => set_is_draft(set),
        },
        EnforcementPhase::Target => match category {
            GovernanceCategory::SystemCatalog => false,
            GovernanceCategory::OperationalDictionary => set.status == "published",
            GovernanceCategory::ControlledCatalog => set_is_draft(set),
        },
    }
}

/// Creating a new draft set for the domain.
pub fn allows_create_draft_set(category: GovernanceCategory) -> bool {
    match ACTIVE_ENFORCEMENT_PHASE {
        EnforcementPhase::Compat => match category {
            GovernanceCategory::SystemCatalog => false,
            GovernanceCategory::OperationalDictionary | GovernanceCategory::ControlledCatalog => true,
        },
        EnforcementPhase::Target => match category {
            GovernanceCategory::SystemCatalog => false,
            GovernanceCategory::OperationalDictionary => false,
            GovernanceCategory::ControlledCatalog => true,
        },
    }
}

/// Publishing a validated set (and related validate→publish path).
pub fn allows_publish(category: GovernanceCategory) -> bool {
    match ACTIVE_ENFORCEMENT_PHASE {
        EnforcementPhase::Compat => match category {
            GovernanceCategory::SystemCatalog => false,
            GovernanceCategory::OperationalDictionary | GovernanceCategory::ControlledCatalog => true,
        },
        EnforcementPhase::Target => match category {
            GovernanceCategory::SystemCatalog => false,
            GovernanceCategory::OperationalDictionary => false,
            GovernanceCategory::ControlledCatalog => true,
        },
    }
}

/// Domains whose product-seeded values (`metadata_json.origin = "system"`) are owned by the
/// startup integrity seeders, which re-apply their label, order and active flag on every run
/// (`assets::taxonomy_reference`). Tenants extend these domains with their own values; the seeded
/// values cannot be edited, deactivated or re-parented, because the next startup would silently
/// undo the change. Local wording for a seeded value goes through aliases.
fn has_integrity_owned_system_values(code: &str) -> bool {
    matches!(
        normalize_domain_code(code).as_str(),
        "EQUIPMENT.CLASS"
            | "EQUIPMENT.FAMILY"
            | "EQUIPMENT.SUBFAMILY"
            | "EQUIPMENT.STATUS"
            | "EQUIPMENT.CRITICALITY"
            // OT settlement posts to the seeded cost categories: tenants add categories, never
            // retire or recode the seeded ones.
            | "FINANCE.COST_CATEGORIES"
            // Standard units of measure: stock and meter history depend on them; the plant adds
            // its own units (`reference::units`), never retires or recodes the standard ones.
            | "MEASURE.UNITS"
            // Shipped ISO currencies: stock costs and the tenant currency depend on them.
            | "INVENTORY.CURRENCY"
    )
}

/// Whether the product-seeded values of this domain are locked for tenants.
pub fn system_values_locked(domain: &ReferenceDomain) -> bool {
    has_integrity_owned_system_values(&domain.code)
}

/// `metadata_json` marks a product-seeded value (`{"origin":"system"}`).
pub fn metadata_marks_system_origin(metadata_json: Option<&str>) -> bool {
    let Some(raw) = metadata_json else {
        return false;
    };
    match serde_json::from_str::<serde_json::Value>(raw) {
        Ok(v) => v.get("origin").and_then(|o| o.as_str()) == Some("system"),
        Err(_) => false,
    }
}

/// Refuses a tenant change to a product-seeded value of a locked domain.
pub fn assert_system_value_mutable(domain: &ReferenceDomain, value_metadata_json: Option<&str>) -> AppResult<()> {
    if system_values_locked(domain) && metadata_marks_system_origin(value_metadata_json) {
        return Err(AppError::ValidationFailed(vec![format!(
            "GATE_REF_PRODUCT_VALUE_LOCKED: Cette valeur est fournie par le produit pour le domaine '{}' et ne peut pas être modifiée              ni désactivée. Ajoutez un alias pour un libellé local, ou créez votre propre valeur.",
            domain.code
        )]));
    }
    Ok(())
}

/// Refuses tenant input that claims product origin (only the seeders create system values).
pub fn assert_not_claiming_system_origin(metadata_json: Option<&str>) -> AppResult<()> {
    if metadata_marks_system_origin(metadata_json) {
        return Err(AppError::ValidationFailed(vec![
            "GATE_REF_ORIGIN_RESERVED: L'origine « system » est réservée aux valeurs fournies par le produit.".into(),
        ]));
    }
    Ok(())
}

/// Whether governed publish requires an impact preview (analytical catalogs).
pub fn requires_publish_impact_preview(domain: &ReferenceDomain) -> bool {
    requires_analytical_protection(domain)
}

/// Protected-analytical delete / deactivate / import semantics.
pub fn requires_analytical_protection(domain: &ReferenceDomain) -> bool {
    // Compat-preserving: legacy level OR known analytical system codes.
    if domain.governance_level == "protected_analytical" {
        return true;
    }
    let cat = category_of(domain);
    matches!(cat, GovernanceCategory::SystemCatalog) && is_analytical_system_code(&domain.code)
}

// ─── Capabilities DTO (Manager / Combobox SSOT over the wire) ─────────────────

/// Snapshot of what the current actor's UI may offer for a domain (+ optional set).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ReferenceGovernanceCapabilities {
    pub category: String,
    pub enforcement_phase: String,
    pub can_create_value: bool,
    pub can_update_value: bool,
    pub can_deactivate_value: bool,
    pub can_create_draft_set: bool,
    pub can_discard_draft_set: bool,
    pub can_publish: bool,
    pub can_operational_create: bool,
    pub is_read_only: bool,
    pub requires_analytical_protection: bool,
    pub set_status: Option<String>,
    /// Product-seeded values of this domain cannot be edited, deactivated or moved by tenants.
    pub system_values_locked: bool,
    /// `system` | `company` (see `reference::audience`). A SYSTEM domain is fully read-only.
    pub audience: String,
}

/// Build capability snapshot for a domain and optional selected set.
///
/// When `set` is `None`, value-mutation flags are `false` (mutation is set-scoped).
/// A SYSTEM domain (`reference::audience`) is read-only whatever its category.
pub fn capabilities_for(domain: &ReferenceDomain, set: Option<&ReferenceSet>) -> ReferenceGovernanceCapabilities {
    let cat = category_of(domain);
    let editable = domain.audience == DomainAudience::Company;
    let can_mutate = editable && set.map(|s| allows_value_mutation(cat, s)).unwrap_or(false);
    let can_draft = editable && allows_create_draft_set(cat);
    let can_discard = can_draft && set.map(|s| s.status == "draft").unwrap_or(false);
    let can_pub = editable && allows_publish(cat);
    let can_op = editable && allows_operational_create(cat);
    let read_only = !editable
        || matches!(cat, GovernanceCategory::SystemCatalog)
        || (!can_mutate && !can_draft && !can_pub && !can_op);

    ReferenceGovernanceCapabilities {
        category: cat.as_str().to_string(),
        enforcement_phase: ACTIVE_ENFORCEMENT_PHASE.as_str().to_string(),
        can_create_value: can_mutate,
        can_update_value: can_mutate,
        can_deactivate_value: can_mutate,
        can_create_draft_set: can_draft,
        can_discard_draft_set: can_discard,
        can_publish: can_pub,
        can_operational_create: can_op,
        is_read_only: read_only,
        requires_analytical_protection: requires_analytical_protection(domain),
        set_status: set.map(|s| s.status.clone()),
        system_values_locked: system_values_locked(domain),
        audience: domain.audience.as_str().to_string(),
    }
}

// ─── Assert helpers (AppResult) ───────────────────────────────────────────────

pub fn assert_allows_operational_create(domain: &ReferenceDomain) -> AppResult<()> {
    let cat = category_of(domain);
    if allows_operational_create(cat) {
        return Ok(());
    }
    Err(AppError::ValidationFailed(vec![format!(
        "GATE_REF_DOMAIN_NO_OPERATIONAL_CREATE: Le domaine '{}' n'autorise pas la création opérationnelle \
         (catégorie={}).",
        domain.code,
        cat.as_str()
    )]))
}

pub fn assert_allows_value_mutation(domain: &ReferenceDomain, set: &ReferenceSet) -> AppResult<()> {
    let cat = category_of(domain);
    if allows_value_mutation(cat, set) {
        return Ok(());
    }
    if matches!(cat, GovernanceCategory::SystemCatalog) {
        return Err(AppError::ValidationFailed(vec![format!(
            "GATE_REF_DOMAIN_SYSTEM_READONLY: Le domaine '{}' est un catalogue système (lecture seule).",
            domain.code
        )]));
    }
    if !set_is_draft(set) {
        return Err(AppError::ValidationFailed(vec![format!(
            "GATE_REF_SET_DRAFT_ONLY:status={0}: Impossible de modifier un jeu en statut '{0}'. \
             Seuls les brouillons ('draft') peuvent être modifiés.",
            set.status
        )]));
    }
    Err(AppError::ValidationFailed(vec![format!(
        "GATE_REF_DOMAIN_NO_MUTATION_IN_SET:status={2}: Le domaine '{0}' (catégorie={1}) n'autorise pas cette mutation \
         sur un jeu en statut '{2}'.",
        domain.code,
        cat.as_str(),
        set.status
    )]))
}

pub fn assert_allows_create_draft_set(domain: &ReferenceDomain) -> AppResult<()> {
    let cat = category_of(domain);
    if allows_create_draft_set(cat) {
        return Ok(());
    }
    Err(AppError::ValidationFailed(vec![format!(
        "GATE_REF_DOMAIN_NO_DRAFT: Le domaine '{}' (catégorie={}) n'autorise pas la création de brouillons.",
        domain.code,
        cat.as_str()
    )]))
}

pub fn assert_allows_publish(domain: &ReferenceDomain) -> AppResult<()> {
    let cat = category_of(domain);
    if allows_publish(cat) {
        return Ok(());
    }
    Err(AppError::ValidationFailed(vec![format!(
        "GATE_REF_DOMAIN_NO_PUBLISH: Le domaine '{}' (catégorie={}) n'autorise pas la publication de jeux.",
        domain.code,
        cat.as_str()
    )]))
}

#[cfg(test)]
mod phase_tests {
    use super::*;

    #[test]
    fn active_phase_is_target() {
        assert_eq!(ACTIVE_ENFORCEMENT_PHASE, EnforcementPhase::Target);
    }
}
