//! System reference catalog integrity.
//!
//! Migrations seed governed `reference_*` catalogs once. Tenant runtime reset
//! keeps `seaql_migrations` and deletes catalog rows, so migrations do not re-run.
//! This module re-applies the system substrate (domains + published sets + required
//! values) idempotently for every domain that must never disappear silently.

use sea_orm::{ConnectionTrait, DatabaseConnection, DbBackend, Statement, TransactionTrait};

use crate::assets::taxonomy_reference;
use crate::errors::AppResult;
use crate::reference::audience::DomainAudience;
use crate::reference::governance::derive_category_for_persist;

const SYSTEM_META: &str = r#"{"origin":"system"}"#;

/// Ensure all system-governed reference catalogs exist after wipe/drift.
///
/// One transaction for the whole pass. Run on the connection itself, every statement was its own
/// commit, and most of them write even when nothing changes (an `INSERT OR IGNORE` into a table
/// with AUTOINCREMENT, an `UPDATE` of an indexed column to the same value): hundreds of syncs of
/// the database file to disk at every start. The statements, their order and what they write are
/// unchanged; a failing step stops the pass (and the startup) as before, and now changes nothing.
pub async fn ensure_system_reference_catalog_integrity(db: &DatabaseConnection) -> AppResult<()> {
    // The tenant's language of the starter qualification lists, read before the transaction: on
    // the app's single-connection pool nothing else can read while it is open. No step of the pass
    // changes it.
    let locale = crate::pm::wo_content::tenant_text_locale(db).await?;
    let tx = db.begin().await?;
    ensure_system_reference_catalog_integrity_in(&tx, &locale).await?;
    tx.commit().await?;
    Ok(())
}

/// The steps of [`ensure_system_reference_catalog_integrity`], on its transaction.
async fn ensure_system_reference_catalog_integrity_in(db: &impl ConnectionTrait, locale: &str) -> AppResult<()> {
    taxonomy_reference::ensure_equipment_taxonomy_reference_integrity(db).await?;
    // Technical characteristics per family (COMPANY list), after the families they hang under.
    crate::assets::characteristics::ensure_characteristic_catalog(db).await?;
    ensure_di_reference_catalog(db).await?;
    ensure_personnel_skills_reference_catalog(db).await?;
    ensure_work_failure_modes_reference_catalog(db).await?;
    ensure_work_delay_reasons_reference_catalog(db).await?;
    ensure_work_part_unused_reason_reference_catalog(db).await?;
    ensure_org_schedule_class_reference_catalog(db).await?;
    // WO close-out coding (symptoms, causes, effects, mechanisms, detection methods).
    crate::wo::closeout_reference_catalog::ensure_closeout_reference_catalogs(db).await?;
    // Failure modes per equipment family (ISO 14224) and the corrective remedies list.
    crate::wo::failure_catalogue::ensure_failure_catalogue(db).await?;
    // Shared DI / OT urgency scale and the OT types with their maintenance nature.
    crate::reference::urgency_scale::ensure_urgency_scale(db).await?;
    // FMECA rating grids (severity, occurrence, detection, criticality zones).
    crate::reliability::study::scales::ensure_fmeca_rating_scales(db).await?;
    crate::wo::types::ensure_work_order_type_catalog(db).await?;
    // OT types without a maintenance nature (a plant's own type, also received by sync) are
    // flagged "to review"; nothing else about them is changed.
    crate::wo::types::flag_types_without_nature(db).await?;
    // Units of measure (COMPANY list) and their physical dimensions (SYSTEM list).
    crate::reference::units::ensure_unit_catalog(db).await?;
    // Finance cost categories and variance reasons.
    crate::finance::reference_catalog::ensure_finance_reference_catalogs(db).await?;
    // Certification / authorisation types and skills in the tenant's language.
    crate::qualification::catalog::ensure_qualification_catalog_in(db, locale).await?;
    // Planning window types (production, maintenance, shutdown, freeze).
    crate::planning::windows::ensure_window_type_catalog(db).await?;
    // LOTO energy types (SYSTEM) and isolation methods (COMPANY); isolations that arrived without
    // links (replayed history) are linked from their typed texts.
    crate::permit::energy_reference::ensure_permit_energy_catalogs(db).await?;
    crate::permit::energy_reference::map_isolation_texts(db).await?;
    // PM deferral / miss reasons (COMPANY) and finding severities (SYSTEM).
    crate::pm::reason_catalog::ensure_pm_reason_catalogs(db).await?;
    // Which work needs a permit at request conversion (COMPANY list, shipped empty).
    crate::permit::requirement_rules::ensure_permit_requirement_rules(db).await?;
    // Permit hand-over roles (COMPANY list, three starter roles to review since migration 239); free
    // texts stored or received by sync from a PC that has not run migration 235 are adopted with
    // their exact text, flagged "à revoir" (the catch-all; a received log adopts its own roles).
    crate::permit::handover_roles::adopt_stored_roles(db).await?;
    // Personnel lists: employment statuses (SYSTEM), employment types, absence types (with their
    // behaviour tag) and position categories (COMPANY); document categories (COMPANY).
    crate::personnel::reference_lists::ensure_personnel_reference_lists(db).await?;
    crate::library_documents::ensure_document_categories(db).await?;
    // Message categories (COMPANY, `messaging`).
    crate::messaging::ensure_message_categories(db).await?;
    // Values stored before the lists existed or received by sync from an older device: adopted
    // with their exact code, flagged "à revoir" (absence types keep their former behaviour).
    crate::personnel::reference_lists::adopt_stored_personnel_values(db).await?;
    crate::library_documents::adopt_stored_document_categories(db).await?;
    // FMECA placeholder rows (former root-cause promotion) that arrived by sync from a device that
    // had not run migration 221 yet are flagged "to review" (exact signature only).
    crate::reliability::study::fmeca::flag_placeholder_rows(db).await?;
    // Break-in reasons (COMPANY list: each plant extends it).
    crate::planning::break_in_reasons::ensure_break_in_reason_catalog(db).await?;
    Ok(())
}

pub(crate) async fn ensure_domain(
    db: &impl ConnectionTrait,
    code: &str,
    name: &str,
    structure_type: &str,
    governance_level: &str,
    is_extendable: i64,
    audience: DomainAudience,
) -> AppResult<()> {
    let category = derive_category_for_persist(code, governance_level);
    db.execute(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        "INSERT OR IGNORE INTO reference_domains \
         (code, name, structure_type, governance_level, governance_category, audience, \
          is_extendable, validation_rules_json, created_at, updated_at) \
         VALUES (?, ?, ?, ?, ?, ?, ?, NULL, \
                 strftime('%Y-%m-%dT%H:%M:%SZ','now'), strftime('%Y-%m-%dT%H:%M:%SZ','now'))",
        [
            code.into(),
            name.into(),
            structure_type.into(),
            governance_level.into(),
            category.as_str().into(),
            audience.as_str().into(),
            is_extendable.into(),
        ],
    ))
    .await?;
    // Keep category and audience aligned (rows created before these columns existed, or changed by
    // a replica): both are decided by the product, not by the plant.
    db.execute(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        "UPDATE reference_domains SET governance_category = ?, audience = ? WHERE UPPER(TRIM(code)) = ?",
        [
            category.as_str().into(),
            audience.as_str().into(),
            code.to_ascii_uppercase().into(),
        ],
    ))
    .await?;
    Ok(())
}

pub(crate) async fn ensure_published_set(db: &impl ConnectionTrait, domain_code: &str) -> AppResult<()> {
    db.execute(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        "INSERT INTO reference_sets \
         (domain_id, version_no, status, effective_from, created_by_id, created_at, published_at) \
         SELECT d.id, 1, 'published', strftime('%Y-%m-%dT%H:%M:%SZ','now'), NULL, \
                strftime('%Y-%m-%dT%H:%M:%SZ','now'), strftime('%Y-%m-%dT%H:%M:%SZ','now') \
           FROM reference_domains d \
          WHERE d.code = ? \
            AND NOT EXISTS ( \
                SELECT 1 FROM reference_sets rs \
                 WHERE rs.domain_id = d.id AND rs.status = 'published' \
            )",
        [domain_code.into()],
    ))
    .await?;
    Ok(())
}

/// One system catalog row. Every replica seeds these itself, so the row's sync identity is
/// derived from `domain:code` and agrees across machines.
struct SeedValue {
    code: &'static str,
    label: &'static str,
    description: Option<&'static str>,
    sort_order: i64,
    color_hex: Option<&'static str>,
    semantic_tag: &'static str,
    metadata_json: Option<&'static str>,
}

const fn seed(code: &'static str, label: &'static str, sort_order: i64, semantic_tag: &'static str) -> SeedValue {
    SeedValue {
        code,
        label,
        description: None,
        sort_order,
        color_hex: None,
        semantic_tag,
        metadata_json: Some(SYSTEM_META),
    }
}

fn seeded_value_sync_id(domain_code: &str, value_code: &str) -> String {
    crate::sync::identity::seeded_entity_sync_id("reference_values", &format!("{domain_code}:{value_code}"))
}

/// Insert missing system rows into the latest published set of `domain_code`.
///
/// Existing rows are left untouched (same `(set_id, code)`), and so is a seeded row that already
/// lives in an older set of the domain (same `entity_sync_id`).
async fn insert_seed_values(db: &impl ConnectionTrait, domain_code: &str, rows: &[SeedValue]) -> AppResult<()> {
    for row in rows {
        db.execute(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "INSERT OR IGNORE INTO reference_values (entity_sync_id, set_id, parent_id, code, label, description, sort_order, color_hex, icon_name, semantic_tag, external_code, is_active, metadata_json) \
             SELECT ?, rs.id, NULL, ?, ?, ?, ?, ?, NULL, ?, NULL, 1, ? \
               FROM reference_domains d \
               JOIN reference_sets rs ON rs.domain_id = d.id AND rs.status = 'published' \
              WHERE UPPER(TRIM(d.code)) = ? \
              ORDER BY rs.version_no DESC \
              LIMIT 1",
            [
                seeded_value_sync_id(domain_code, row.code).into(),
                row.code.into(),
                row.label.into(),
                row.description.into(),
                row.sort_order.into(),
                row.color_hex.into(),
                // An empty tag is no tag (request types without an OT nature).
                Some(row.semantic_tag).filter(|t| !t.is_empty()).map(str::to_string).into(),
                row.metadata_json.into(),
                domain_code.into(),
            ],
        ))
        .await?;
    }
    Ok(())
}

const DI_ORIGINS: &[SeedValue] = &[
    seed("operator", "Opérateur", 1, "di_origin"),
    seed("technician", "Technicien", 2, "di_origin"),
    seed("inspection", "Inspection", 3, "di_origin"),
    seed("pm", "Maintenance préventive", 4, "di_origin"),
    seed("iot", "IoT / Capteur", 5, "di_origin"),
    seed("quality", "Qualité", 6, "di_origin"),
    seed("hse", "HSE", 7, "di_origin"),
    seed("production", "Production", 8, "di_origin"),
    seed("external", "Externe", 9, "di_origin"),
];

const DI_IMPACT_LEVELS: &[SeedValue] = &[
    seed("unknown", "Inconnu", 1, "di_impact_level"),
    seed("none", "Aucun", 2, "di_impact_level"),
    seed("minor", "Mineur", 3, "di_impact_level"),
    seed("major", "Majeur", 4, "di_impact_level"),
    seed("critical", "Critique", 5, "di_impact_level"),
];

/// Request types (COMPANY list, extended by the plant through draft → publish). The semantic tag
/// of a shipped type names the EN 13306 nature of the OT the request becomes
/// (`wo::types::DI_REQUEST_TYPE_NATURES`); a type without a nature tag becomes corrective work.
const DI_REQUEST_TYPES: &[SeedValue] = &[
    SeedValue {
        description: Some("Intervention corrective / réparation."),
        ..seed("repair", "Réparation", 1, "")
    },
    SeedValue {
        description: Some("Maintenance préventive planifiée."),
        ..seed("preventive", "Préventif", 2, "preventive_predetermined")
    },
    SeedValue {
        description: Some("Contrôle / inspection."),
        ..seed("inspection", "Inspection", 3, "preventive_condition_based")
    },
    SeedValue {
        description: Some("Mise en place / installation."),
        ..seed("installation", "Installation", 4, "improvement")
    },
    SeedValue {
        description: Some("Étalonnage / calibrage."),
        ..seed("calibration", "Calibrage", 5, "preventive_predetermined")
    },
    SeedValue {
        description: Some("Amélioration / modification."),
        ..seed("improvement", "Amélioration", 6, "improvement")
    },
    SeedValue {
        description: Some("Information seule — observation."),
        ..seed("observation", "Observation", 7, "")
    },
    SeedValue {
        description: Some("Autre type de demande."),
        ..seed("other", "Autre", 8, "")
    },
];

async fn ensure_di_reference_catalog(db: &impl ConnectionTrait) -> AppResult<()> {
    ensure_domain(
        db,
        "DI.ORIGIN",
        "Origines DI",
        "flat",
        "tenant_managed",
        1,
        DomainAudience::Company,
    )
    .await?;
    ensure_domain(
        db,
        "DI.IMPACT_LEVEL",
        "Niveaux d'impact DI",
        "flat",
        "protected_analytical",
        0,
        DomainAudience::Company,
    )
    .await?;
    ensure_domain(
        db,
        "DI.REQUEST_TYPE",
        "Types de demande DI",
        "flat",
        "protected_analytical",
        1,
        DomainAudience::Company,
    )
    .await?;

    // Symptoms: shared ISO 14224 list `WORK.SYMPTOMS` (migration 199). Urgency: shared scale
    // `WORK.URGENCY` (migration 198, `reference::urgency_scale`).
    for code in ["DI.ORIGIN", "DI.IMPACT_LEVEL", "DI.REQUEST_TYPE"] {
        ensure_published_set(db, code).await?;
    }

    insert_seed_values(db, "DI.ORIGIN", DI_ORIGINS).await?;
    insert_seed_values(db, "DI.IMPACT_LEVEL", DI_IMPACT_LEVELS).await?;
    insert_seed_values(db, "DI.REQUEST_TYPE", DI_REQUEST_TYPES).await?;

    ensure_di_decision_reason_catalogs(db).await?;
    Ok(())
}

/// Reasons a reviewer gives when sending a request back to its requester for information
/// (COMPANY list: each plant words its own questions; the starter set covers the usual gaps).
const DI_RETURN_REASONS: &[SeedValue] = &[
    SeedValue {
        description: Some("La description ne permet pas de comprendre le problème."),
        ..seed("unclear_description", "Description imprécise", 1, "di_return_reason")
    },
    SeedValue {
        description: Some("L'équipement ou l'emplacement indiqué n'est pas le bon ou manque."),
        ..seed(
            "asset_or_location",
            "Équipement / emplacement à préciser",
            2,
            "di_return_reason",
        )
    },
    SeedValue {
        description: Some("Une photo ou un document est nécessaire pour juger la demande."),
        ..seed(
            "missing_evidence",
            "Photo / pièce jointe manquante",
            3,
            "di_return_reason",
        )
    },
    SeedValue {
        description: Some("L'urgence ou l'impact déclaré doit être justifié."),
        ..seed(
            "urgency_to_justify",
            "Urgence / impact à justifier",
            4,
            "di_return_reason",
        )
    },
    SeedValue {
        description: Some("Autre question au demandeur (précisée dans la note)."),
        ..seed("other", "Autre (voir note)", 5, "di_return_reason")
    },
];

/// Reasons a request is deferred to a later date (COMPANY list).
const DI_DEFERRAL_REASONS: &[SeedValue] = &[
    seed("planned_shutdown", "Arrêt planifié", 1, "di_deferral_reason"),
    seed("awaiting_parts", "Attente de pièces", 2, "di_deferral_reason"),
    seed(
        "awaiting_contractor",
        "Attente d'un sous-traitant",
        3,
        "di_deferral_reason",
    ),
    seed(
        "production_constraint",
        "Contrainte de production",
        4,
        "di_deferral_reason",
    ),
    seed("budget", "Budget", 5, "di_deferral_reason"),
    seed("other", "Autre (voir note)", 6, "di_deferral_reason"),
];

/// Reason lists of the request review decisions (return for information, deferral). Run by the
/// integrity pass and by migration 217 for existing databases.
pub(crate) async fn ensure_di_decision_reason_catalogs(db: &impl ConnectionTrait) -> AppResult<()> {
    for (code, name, rows) in [
        (
            crate::di::reference_catalog::DOMAIN_RETURN_REASON,
            "Motifs de retour DI (demande d'information)",
            DI_RETURN_REASONS,
        ),
        (
            crate::di::reference_catalog::DOMAIN_DEFERRAL_REASON,
            "Motifs de report DI",
            DI_DEFERRAL_REASONS,
        ),
    ] {
        ensure_domain(db, code, name, "flat", "tenant_managed", 1, DomainAudience::Company).await?;
        ensure_published_set(db, code).await?;
        insert_seed_values(db, code, rows).await?;
    }
    Ok(())
}

const PERSONNEL_SKILLS: &[SeedValue] = &[
    SeedValue {
        metadata_json: None,
        ..seed("MECH_GENERAL", "General Mechanics", 1, "personnel_skill")
    },
    SeedValue {
        metadata_json: None,
        ..seed("ELEC_INDUSTRIAL", "Industrial Electrical", 2, "personnel_skill")
    },
    SeedValue {
        metadata_json: None,
        ..seed("INSTRUMENTATION", "Instrumentation", 3, "personnel_skill")
    },
    SeedValue {
        metadata_json: None,
        ..seed("WELDING", "Welding", 4, "personnel_skill")
    },
    SeedValue {
        metadata_json: None,
        ..seed("HYDRAULICS", "Hydraulics", 5, "personnel_skill")
    },
    SeedValue {
        metadata_json: None,
        ..seed("CONDITION_MONITOR", "Condition Monitoring", 6, "personnel_skill")
    },
];

async fn ensure_personnel_skills_reference_catalog(db: &impl ConnectionTrait) -> AppResult<()> {
    ensure_domain(
        db,
        "PERSONNEL.SKILLS",
        "Technical Skills",
        "hierarchical",
        "tenant_managed",
        1,
        DomainAudience::Company,
    )
    .await?;
    ensure_published_set(db, "PERSONNEL.SKILLS").await?;
    insert_seed_values(db, "PERSONNEL.SKILLS", PERSONNEL_SKILLS).await?;
    Ok(())
}

/// Baseline catalog independent of `failure_codes` (empty after tenant wipe; migrations do not
/// re-run). Aligns with legacy lookup `failure.mode` codes.
const WORK_FAILURE_MODES: &[SeedValue] = &[
    SeedValue {
        description: Some("Vibration"),
        ..seed("VIBRATION", "Vibration", 1, "mode")
    },
    SeedValue {
        description: Some("Corrosion"),
        ..seed("CORROSION", "Corrosion", 2, "mode")
    },
    SeedValue {
        description: Some("Abnormal noise"),
        ..seed("BRUIT", "Bruit anormal", 3, "mode")
    },
    SeedValue {
        description: Some("Leak"),
        ..seed("FUITE", "Fuite", 4, "mode")
    },
    SeedValue {
        description: Some("Overheating"),
        ..seed("SURCHAUFFE", "Surchauffe", 5, "mode")
    },
    SeedValue {
        description: Some("Electrical fault"),
        ..seed("PANNE_ELEC", "Panne électrique", 6, "mode")
    },
    SeedValue {
        description: Some("Other"),
        ..seed("AUTRE", "Autre", 99, "mode")
    },
];

async fn ensure_work_failure_modes_reference_catalog(db: &impl ConnectionTrait) -> AppResult<()> {
    ensure_domain(
        db,
        "WORK.FAILURE_MODES",
        "Failure modes",
        "hierarchical",
        "system_seeded",
        0,
        DomainAudience::Company,
    )
    .await?;
    ensure_published_set(db, "WORK.FAILURE_MODES").await?;
    insert_seed_values(db, "WORK.FAILURE_MODES", WORK_FAILURE_MODES).await?;

    // Additive merge from legacy `failure_codes` when present (pre-wipe / migration path).
    // Every replica derives these rows from its own seeded `failure_codes`, so they get seeded ids.
    let legacy_modes = db
        .query_all(Statement::from_string(
            DbBackend::Sqlite,
            "SELECT fc.code, fc.label, fc.iso_14224_annex_ref, fc.is_active, \
                    ROW_NUMBER() OVER (ORDER BY fc.code ASC) AS sort_order \
               FROM failure_codes fc \
              WHERE fc.code_type = 'mode' \
              ORDER BY fc.code ASC"
                .to_string(),
        ))
        .await?;
    for mode in legacy_modes {
        let code: String = mode.try_get("", "code")?;
        let label: String = mode.try_get("", "label")?;
        let annex_ref: Option<String> = mode.try_get("", "iso_14224_annex_ref")?;
        let is_active: i64 = mode.try_get("", "is_active")?;
        let sort_order: i64 = mode.try_get("", "sort_order")?;
        let entity_sync_id = seeded_value_sync_id("WORK.FAILURE_MODES", &code);
        db.execute(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            r#"
            WITH latest_set AS (
              SELECT rs.id AS set_id
              FROM reference_sets rs
              INNER JOIN reference_domains rd ON rd.id = rs.domain_id
              WHERE UPPER(TRIM(rd.code)) = UPPER(TRIM('WORK.FAILURE_MODES'))
                AND rs.status = 'published'
              ORDER BY rs.version_no DESC
              LIMIT 1
            )
            INSERT INTO reference_values (
              entity_sync_id, set_id, parent_id, code, label, description, color_hex, sort_order, is_active, metadata_json
            )
            SELECT ?, ls.set_id, NULL, ?, ?, ?, NULL, ?, ?, NULL
            FROM latest_set ls
            WHERE NOT EXISTS (
                SELECT 1
                FROM reference_values rv
                WHERE rv.set_id = ls.set_id
                  AND UPPER(TRIM(rv.code)) = UPPER(TRIM(?))
              )
              AND NOT EXISTS (
                SELECT 1 FROM reference_values rv WHERE rv.entity_sync_id = ?
              )
            "#,
            [
                entity_sync_id.clone().into(),
                code.clone().into(),
                label.into(),
                annex_ref.into(),
                sort_order.into(),
                is_active.into(),
                code.into(),
                entity_sync_id.into(),
            ],
        ))
        .await?;
    }

    Ok(())
}

const WORK_DELAY_REASONS: &[SeedValue] = &[
    seed("no_parts", "Awaiting Spare Parts", 1, "parts"),
    seed("backordered", "Parts Backordered", 2, "parts"),
    seed("no_permit", "Permit Not Issued", 3, "permit"),
    seed("permit_expired", "Permit Expired / Revoked", 4, "permit"),
    seed("no_shutdown", "Shutdown Window Unavailable", 5, "shutdown"),
    seed("vendor_delay", "Vendor / Contractor Delay", 6, "vendor"),
    seed("no_labor", "Insufficient Labor", 7, "labor"),
    seed("no_access", "Access to Equipment Denied", 8, "access"),
    seed("diagnosis", "Awaiting Diagnosis Result", 9, "diagnosis"),
    seed("other", "Other (see notes)", 10, "other"),
    // Written by the backend when a permit's suspension puts its running work order on hold
    // (`wo::execution::PERMIT_SUSPENDED_DELAY_REASON`, owner decision D5).
    seed("permit_suspended", "Permit Suspended", 11, "permit"),
    // Written by the backend when a permit closed, handed back or cancelled on another PC is
    // received while its work order runs here: the work order is put on hold after the apply
    // (`wo::execution::PERMIT_ENDED_DELAY_REASON`, CMMS Advisor answer to AU-101, option B).
    seed("permit_ended", "Permit Ended Elsewhere", 12, "permit"),
];

/// Makes sure the plant's `WORK.DELAY_REASONS` list holds the system reason `code` the backend
/// writes itself (`permit_suspended`, `permit_ended`: `wo::execution`), in the caller's
/// transaction: the same seeded row as at start-up (left untouched when present, in any set).
pub(crate) async fn ensure_system_delay_reason(db: &impl ConnectionTrait, code: &str) -> AppResult<()> {
    let at = WORK_DELAY_REASONS.iter().position(|r| r.code == code).ok_or_else(|| {
        crate::errors::AppError::Internal(anyhow::anyhow!("delay reason '{code}' is not a seeded system reason"))
    })?;
    insert_seed_values(db, "WORK.DELAY_REASONS", &WORK_DELAY_REASONS[at..=at]).await
}

async fn ensure_work_delay_reasons_reference_catalog(db: &impl ConnectionTrait) -> AppResult<()> {
    ensure_domain(
        db,
        "WORK.DELAY_REASONS",
        "Delay reasons",
        "flat",
        "tenant_managed",
        1,
        DomainAudience::Company,
    )
    .await?;
    ensure_published_set(db, "WORK.DELAY_REASONS").await?;
    insert_seed_values(db, "WORK.DELAY_REASONS", WORK_DELAY_REASONS).await?;
    Ok(())
}

const WORK_PART_UNUSED_REASONS: &[SeedValue] = &[
    seed("inspection_ok", "Inspection OK", 1, "part_unused_reason"),
    seed("wrong_diagnosis", "Wrong diagnosis", 2, "part_unused_reason"),
    seed("part_unavailable", "Part unavailable", 3, "part_unused_reason"),
    seed("already_replaced", "Already replaced", 4, "part_unused_reason"),
    seed("other", "Other", 5, "part_unused_reason"),
];

async fn ensure_work_part_unused_reason_reference_catalog(db: &impl ConnectionTrait) -> AppResult<()> {
    ensure_domain(
        db,
        "WORK.PART_UNUSED_REASON",
        "Part unused reasons",
        "flat",
        "tenant_managed",
        1,
        DomainAudience::Company,
    )
    .await?;
    ensure_published_set(db, "WORK.PART_UNUSED_REASON").await?;
    insert_seed_values(db, "WORK.PART_UNUSED_REASON", WORK_PART_UNUSED_REASONS).await?;
    Ok(())
}

const ORG_SCHEDULE_CLASSES: &[SeedValue] = &[SeedValue {
    metadata_json: Some(r#"{"shift_pattern_code":"DAY_SHIFT","is_continuous":false}"#),
    ..seed(
        crate::reference::schedule_patterns::DEFAULT_SCHEDULE_CLASS_CODE,
        "Journée normale",
        1,
        "schedule_class",
    )
}];

async fn ensure_org_schedule_class_reference_catalog(db: &impl ConnectionTrait) -> AppResult<()> {
    ensure_domain(
        db,
        "ORG.SCHEDULE_CLASS",
        "Classes horaires",
        "flat",
        "tenant_managed",
        1,
        DomainAudience::Company,
    )
    .await?;
    ensure_published_set(db, "ORG.SCHEDULE_CLASS").await?;
    insert_seed_values(db, "ORG.SCHEDULE_CLASS", ORG_SCHEDULE_CLASSES).await?;

    // Seed default weekday rows for any schedule class value missing details.
    db.execute(Statement::from_string(
        DbBackend::Sqlite,
        r#"
        INSERT OR IGNORE INTO schedule_details
          (reference_value_id, day_of_week, shift_start, shift_end, is_rest_day)
        SELECT rv.id, d.day, '08:00', '16:00', d.rest
          FROM reference_values rv
          JOIN reference_sets rs ON rs.id = rv.set_id
          JOIN reference_domains dm ON dm.id = rs.domain_id
          CROSS JOIN (
              SELECT 1 AS day, 0 AS rest UNION ALL SELECT 2, 0 UNION ALL SELECT 3, 0
              UNION ALL SELECT 4, 0 UNION ALL SELECT 5, 0 UNION ALL SELECT 6, 1 UNION ALL SELECT 7, 1
          ) d
         WHERE UPPER(TRIM(dm.code)) = 'ORG.SCHEDULE_CLASS'
           AND NOT EXISTS (
             SELECT 1 FROM schedule_details sd WHERE sd.reference_value_id = rv.id
           )
        "#
        .to_string(),
    ))
    .await?;

    Ok(())
}
