use crate::auth::builtin_admin::BuildProfile;
use crate::errors::{AppError, AppResult};
use chrono::Utc;
use sea_orm::{ConnectionTrait, DbBackend, Statement, TransactionTrait, Value};

/// Current version of the system seed data set.
/// Increment this when adding new system domains or values in a release.
pub const SEED_SCHEMA_VERSION: i32 = 2;

/// Inserts all system-governed lookup domains and values idempotently.
///
/// Safe to call on every startup: uses INSERT OR IGNORE semantics.
/// On completion, records `seed_schema_version = SEED_SCHEMA_VERSION` in `system_config`.
/// The built-in "admin" account follows the build ([`BuildProfile::current`]): created only in
/// builds with `debug_assertions`, never in a release build (`auth::builtin_admin`).
pub async fn seed_system_data(db: &(impl ConnectionTrait + TransactionTrait)) -> AppResult<()> {
    seed_system_data_for(db, BuildProfile::current()).await
}

/// [`seed_system_data`] for an explicit build profile: what a release build seeds can be checked
/// from a test binary (which is a `debug_assertions` build).
pub(crate) async fn seed_system_data_for(
    db: &(impl ConnectionTrait + TransactionTrait),
    profile: BuildProfile,
) -> AppResult<()> {
    tracing::info!("seeder::starting system seed (version {})", SEED_SCHEMA_VERSION);
    // One transaction for the whole seed. Run on the connection itself, every statement was its own
    // commit, and most of them write even when nothing changes (an `INSERT OR IGNORE` into a table
    // with AUTOINCREMENT, an `UPDATE` of an indexed column to the same value): hundreds of syncs
    // of the database file to disk at every start. The statements, their order and what they
    // write are unchanged.
    let tx = db.begin().await?;
    let seeded = seed_system_data_steps(&tx, profile).await;
    // A failing step stops the seed as before, and what the steps before it wrote is kept, as when
    // each statement was committed on its own (the startup goes on without the rest).
    let committed = tx.commit().await;
    seeded?;
    committed?;
    tracing::info!("seeder::complete — system seed version {} applied", SEED_SCHEMA_VERSION);
    Ok(())
}

/// The steps of [`seed_system_data_for`], on its transaction.
async fn seed_system_data_steps(
    db: &(impl ConnectionTrait + TransactionTrait),
    profile: BuildProfile,
) -> AppResult<()> {
    // ── 1. Insert all domain definitions ─────────────────────────────────
    seed_domain(
        db,
        "equipment.criticality",
        "Criticité équipement",
        "system",
        false,
        true,
    )
    .await?;
    seed_domain(
        db,
        "equipment.lifecycle_status",
        "Statut cycle de vie équipement",
        "system",
        false,
        false,
    )
    .await?;
    seed_domain(
        db,
        "equipment.hierarchy_relationship",
        "Type de relation hiérarchique équipement",
        "system",
        false,
        false,
    )
    .await?;
    seed_domain(
        db,
        "equipment.lifecycle_event_type",
        "Type d'evenement cycle de vie equipement",
        "system",
        false,
        false,
    )
    .await?;
    seed_domain(
        db,
        "equipment.meter_type",
        "Type de compteur equipement",
        "system",
        false,
        true,
    )
    .await?;
    seed_domain(
        db,
        "equipment.reading_source_type",
        "Source de releve compteur",
        "system",
        false,
        false,
    )
    .await?;
    seed_domain(
        db,
        "equipment.document_link_purpose",
        "Objet du lien documentaire equipement",
        "system",
        false,
        true,
    )
    .await?;
    seed_domain(
        db,
        "intervention_request.type",
        "Type de demande d'intervention",
        "tenant",
        false,
        true,
    )
    .await?;
    seed_domain(
        db,
        "intervention_request.urgency",
        "Urgence demande d'intervention",
        "system",
        true,
        true,
    )
    .await?;
    seed_domain(
        db,
        "intervention_request.status",
        "Statut demande d'intervention",
        "system",
        false,
        false,
    )
    .await?;
    seed_domain(db, "work_order.type", "Type d'ordre de travail", "tenant", false, true).await?;
    seed_domain(
        db,
        "work_order.status",
        "Statut ordre de travail",
        "system",
        false,
        false,
    )
    .await?;
    seed_domain(
        db,
        "work_order.priority",
        "Priorité ordre de travail",
        "system",
        true,
        true,
    )
    .await?;
    seed_domain(db, "failure.mode", "Mode de défaillance", "tenant", false, true).await?;
    seed_domain(db, "failure.cause", "Cause de défaillance", "tenant", false, true).await?;
    seed_domain(
        db,
        "work_order.closure_reason",
        "Motif de clôture OT",
        "tenant",
        false,
        true,
    )
    .await?;
    seed_domain(
        db,
        "personnel.skill_proficiency",
        "Niveau de compétence",
        "system",
        true,
        false,
    )
    .await?;
    seed_domain(db, "personnel.contract_type", "Type de contrat", "tenant", false, true).await?;
    // Stock units are the governed list MEASURE.UNITS (`reference::units`, migration 201); the
    // former lookup `inventory.unit_of_measure` is no longer seeded.
    seed_domain(
        db,
        "inventory.movement_type",
        "Type de mouvement stock",
        "system",
        false,
        false,
    )
    .await?;
    seed_domain(
        db,
        "inventory.stocking_type",
        "Type de stockage article",
        "system",
        false,
        false,
    )
    .await?;
    seed_domain(
        db,
        "inventory.tax_category",
        "Catégorie fiscale article",
        "tenant",
        true,
        true,
    )
    .await?;
    seed_domain(
        db,
        "inventory.procurement_category",
        "Catégorie approvisionnement article",
        "tenant",
        true,
        true,
    )
    .await?;
    seed_domain(
        db,
        "inventory.procurement_status",
        "Statut processus approvisionnement",
        "system",
        false,
        false,
    )
    .await?;
    seed_domain(
        db,
        "inventory.erp_posting_state",
        "Statut de publication ERP",
        "system",
        false,
        false,
    )
    .await?;
    seed_domain(
        db,
        "inventory.repairable_status",
        "Statut cycle pièce réparable",
        "system",
        false,
        false,
    )
    .await?;
    seed_domain(
        db,
        "inventory.variance_reason",
        "Code motif écart inventaire",
        "tenant",
        true,
        true,
    )
    .await?;
    seed_domain(
        db,
        "inventory.currency",
        "Devise valorisation stock",
        "system",
        false,
        false,
    )
    .await?;
    seed_domain(
        db,
        "inventory.erp_reconcile_state",
        "Etat rapprochement ERP piece / mouvement",
        "system",
        false,
        false,
    )
    .await?;
    seed_domain(
        db,
        "inventory.supplier_status",
        "Statut fournisseur",
        "system",
        false,
        false,
    )
    .await?;
    seed_domain(
        db,
        "inventory.replenishment_policy",
        "Politique de réapprovisionnement",
        "system",
        false,
        false,
    )
    .await?;
    seed_domain(
        db,
        "inventory.demand_source_type",
        "Type de source de demande",
        "system",
        false,
        false,
    )
    .await?;
    seed_domain(
        db,
        "inventory.purchase_priority",
        "Priorité achat",
        "system",
        false,
        false,
    )
    .await?;
    seed_domain(
        db,
        "inventory.equivalence_type",
        "Type d'équivalence article",
        "system",
        false,
        false,
    )
    .await?;
    seed_domain(
        db,
        "inventory.document_link_purpose",
        "Objet lien document inventaire",
        "system",
        false,
        false,
    )
    .await?;
    seed_domain(db, "inventory.abc_class", "Classe ABC article", "system", false, false).await?;
    seed_domain(db, "inventory.xyz_class", "Classe XYZ article", "system", false, false).await?;
    seed_domain(
        db,
        "org.responsibility_type",
        "Type de responsabilité organisationnelle",
        "system",
        false,
        true,
    )
    .await?;
    seed_domain(db, "permit.type", "Type de permis de travail", "tenant", false, true).await?;

    // ── 2. Resolve domain ids and insert values per domain ────────────────

    // equipment.criticality
    {
        let d = get_domain_id(db, "equipment.criticality").await?;
        seed_value(
            db,
            d,
            "CRITIQUE",
            "Critique",
            "Critique",
            "Critical",
            Some("#dc3545"),
            1,
            true,
        )
        .await?;
        seed_value(
            db,
            d,
            "IMPORTANT",
            "Important",
            "Important",
            "Important",
            Some("#ffc107"),
            2,
            true,
        )
        .await?;
        seed_value(
            db,
            d,
            "STANDARD",
            "Standard",
            "Standard",
            "Standard",
            Some("#0dcaf0"),
            3,
            true,
        )
        .await?;
        seed_value(
            db,
            d,
            "NON_CRITIQUE",
            "Non-critique",
            "Non-critique",
            "Non-critical",
            Some("#198754"),
            4,
            true,
        )
        .await?;
    }

    // equipment.lifecycle_status
    {
        let d = get_domain_id(db, "equipment.lifecycle_status").await?;
        seed_value(
            db,
            d,
            "ACTIVE_IN_SERVICE",
            "En service",
            "En service",
            "In Service",
            Some("#198754"),
            1,
            true,
        )
        .await?;
        seed_value(
            db,
            d,
            "IN_STOCK",
            "En stock",
            "En stock",
            "In Stock",
            Some("#0dcaf0"),
            2,
            true,
        )
        .await?;
        seed_value(
            db,
            d,
            "UNDER_MAINTENANCE",
            "En maintenance",
            "En maintenance",
            "Under Maintenance",
            Some("#ffc107"),
            3,
            true,
        )
        .await?;
        seed_value(
            db,
            d,
            "DECOMMISSIONED",
            "Mis hors service",
            "Mis hors service",
            "Decommissioned",
            Some("#6c757d"),
            4,
            true,
        )
        .await?;
        seed_value(
            db,
            d,
            "SCRAPPED",
            "Mis au rebut",
            "Mis au rebut",
            "Scrapped",
            Some("#dc3545"),
            5,
            true,
        )
        .await?;
        seed_value(
            db,
            d,
            "SPARE",
            "Pièce de rechange",
            "Pièce de rechange",
            "Spare",
            Some("#6c757d"),
            6,
            true,
        )
        .await?;
    }

    // equipment.hierarchy_relationship
    {
        let d = get_domain_id(db, "equipment.hierarchy_relationship").await?;
        seed_value(
            db,
            d,
            "PARENT_CHILD",
            "Parent \u{2014} Enfant",
            "Parent \u{2014} Enfant",
            "Parent \u{2014} Child",
            None,
            1,
            true,
        )
        .await?;
        seed_value(
            db,
            d,
            "INSTALLED_IN",
            "Install\u{00e9} dans",
            "Install\u{00e9} dans",
            "Installed In",
            None,
            2,
            true,
        )
        .await?;
        seed_value(
            db,
            d,
            "DRIVES",
            "Entra\u{00ee}ne",
            "Entra\u{00ee}ne",
            "Drives",
            None,
            3,
            true,
        )
        .await?;
        seed_value(db, d, "FEEDS", "Alimente", "Alimente", "Feeds", None, 4, true).await?;
    }

    // equipment.lifecycle_event_type
    {
        let d = get_domain_id(db, "equipment.lifecycle_event_type").await?;
        seed_value(
            db,
            d,
            "INSTALLED",
            "Install\u{00e9}",
            "Install\u{00e9}",
            "Installed",
            None,
            1,
            true,
        )
        .await?;
        seed_value(
            db,
            d,
            "MOVED",
            "D\u{00e9}plac\u{00e9}",
            "D\u{00e9}plac\u{00e9}",
            "Moved",
            None,
            2,
            true,
        )
        .await?;
        seed_value(
            db,
            d,
            "REPLACED",
            "Remplac\u{00e9}",
            "Remplac\u{00e9}",
            "Replaced",
            None,
            3,
            true,
        )
        .await?;
        seed_value(
            db,
            d,
            "RECLASSIFIED",
            "Reclass\u{00e9}",
            "Reclass\u{00e9}",
            "Reclassified",
            None,
            4,
            true,
        )
        .await?;
        seed_value(
            db,
            d,
            "PRESERVED",
            "Pr\u{00e9}serv\u{00e9}",
            "Pr\u{00e9}serv\u{00e9}",
            "Preserved",
            None,
            5,
            true,
        )
        .await?;
        seed_value(
            db,
            d,
            "DECOMMISSIONED",
            "Mis hors service",
            "Mis hors service",
            "Decommissioned",
            None,
            6,
            true,
        )
        .await?;
        seed_value(
            db,
            d,
            "RECOMMISSIONED",
            "Remis en service",
            "Remis en service",
            "Recommissioned",
            None,
            7,
            true,
        )
        .await?;
        // A component posed on / removed from a parent asset (L2-03 component move).
        seed_value(
            db,
            d,
            "PARENT_CHANGED",
            "Changement de parent",
            "Changement de parent",
            "Parent changed",
            None,
            8,
            true,
        )
        .await?;
    }

    // equipment.meter_type
    {
        let d = get_domain_id(db, "equipment.meter_type").await?;
        seed_value(db, d, "HOURS", "Heures", "Heures", "Hours", None, 1, true).await?;
        seed_value(db, d, "CYCLES", "Cycles", "Cycles", "Cycles", None, 2, true).await?;
        seed_value(db, d, "DISTANCE", "Distance", "Distance", "Distance", None, 3, true).await?;
        seed_value(db, d, "VOLUME", "Volume", "Volume", "Volume", None, 4, true).await?;
        seed_value(
            db,
            d,
            "CUSTOM",
            "Personnalis\u{00e9}",
            "Personnalis\u{00e9}",
            "Custom",
            None,
            5,
            true,
        )
        .await?;
    }

    // equipment.reading_source_type
    {
        let d = get_domain_id(db, "equipment.reading_source_type").await?;
        seed_value(db, d, "MANUAL", "Manuel", "Manuel", "Manual", None, 1, true).await?;
        seed_value(
            db,
            d,
            "IOT",
            "IoT / Capteur",
            "IoT / Capteur",
            "IoT / Sensor",
            None,
            2,
            true,
        )
        .await?;
        seed_value(db, d, "IMPORT", "Import", "Import", "Import", None, 3, true).await?;
    }

    // equipment.document_link_purpose
    {
        let d = get_domain_id(db, "equipment.document_link_purpose").await?;
        seed_value(
            db,
            d,
            "TECHNICAL_DOSSIER",
            "Dossier technique",
            "Dossier technique",
            "Technical Dossier",
            None,
            1,
            true,
        )
        .await?;
        seed_value(db, d, "MANUAL", "Manuel", "Manuel", "Manual", None, 2, true).await?;
        seed_value(db, d, "WARRANTY", "Garantie", "Garantie", "Warranty", None, 3, true).await?;
        seed_value(
            db,
            d,
            "CERTIFICATE",
            "Certificat",
            "Certificat",
            "Certificate",
            None,
            4,
            true,
        )
        .await?;
        seed_value(
            db,
            d,
            "INSPECTION_PACK",
            "Dossier d'inspection",
            "Dossier d'inspection",
            "Inspection Pack",
            None,
            5,
            true,
        )
        .await?;
    }

    // intervention_request.type (tenant-extensible examples)
    {
        let d = get_domain_id(db, "intervention_request.type").await?;
        seed_value(
            db,
            d,
            "CORRECTIVE",
            "Corrective",
            "Corrective",
            "Corrective",
            None,
            1,
            true,
        )
        .await?;
        seed_value(
            db,
            d,
            "SIGNALEMENT",
            "Signalement",
            "Signalement",
            "Observation",
            None,
            2,
            true,
        )
        .await?;
        seed_value(
            db,
            d,
            "AMELIORATION",
            "Am\u{00e9}lioration",
            "Am\u{00e9}lioration",
            "Improvement",
            None,
            3,
            false,
        )
        .await?;
    }

    // intervention_request.urgency
    {
        let d = get_domain_id(db, "intervention_request.urgency").await?;
        seed_value(
            db,
            d,
            "IMMEDIATE",
            "Imm\u{00e9}diate",
            "Imm\u{00e9}diate",
            "Immediate",
            Some("#dc3545"),
            1,
            true,
        )
        .await?;
        seed_value(
            db,
            d,
            "URGENT",
            "Urgente",
            "Urgente",
            "Urgent",
            Some("#ffc107"),
            2,
            true,
        )
        .await?;
        seed_value(
            db,
            d,
            "NORMALE",
            "Normale",
            "Normale",
            "Normal",
            Some("#198754"),
            3,
            true,
        )
        .await?;
        seed_value(
            db,
            d,
            "PLANIFIEE",
            "Planifi\u{00e9}e",
            "Planifi\u{00e9}e",
            "Planned",
            Some("#0dcaf0"),
            4,
            true,
        )
        .await?;
    }

    // intervention_request.status
    {
        let d = get_domain_id(db, "intervention_request.status").await?;
        seed_value(
            db,
            d,
            "DRAFT",
            "Brouillon",
            "Brouillon",
            "Draft",
            Some("#6c757d"),
            1,
            true,
        )
        .await?;
        seed_value(
            db,
            d,
            "SUBMITTED",
            "Soumise",
            "Soumise",
            "Submitted",
            Some("#0dcaf0"),
            2,
            true,
        )
        .await?;
        seed_value(
            db,
            d,
            "ACKNOWLEDGED",
            "Accus\u{00e9}e",
            "Accus\u{00e9}e",
            "Acknowledged",
            Some("#ffc107"),
            3,
            true,
        )
        .await?;
        seed_value(
            db,
            d,
            "IN_PROGRESS",
            "En cours",
            "En cours",
            "In Progress",
            Some("#003d8f"),
            4,
            true,
        )
        .await?;
        seed_value(
            db,
            d,
            "COMPLETED",
            "Cl\u{00f4}tur\u{00e9}e",
            "Cl\u{00f4}tur\u{00e9}e",
            "Completed",
            Some("#198754"),
            5,
            true,
        )
        .await?;
        seed_value(
            db,
            d,
            "REJECTED",
            "Rejet\u{00e9}e",
            "Rejet\u{00e9}e",
            "Rejected",
            Some("#dc3545"),
            6,
            true,
        )
        .await?;
        seed_value(
            db,
            d,
            "CANCELLED",
            "Annul\u{00e9}e",
            "Annul\u{00e9}e",
            "Cancelled",
            Some("#6c757d"),
            7,
            true,
        )
        .await?;
    }

    // work_order.type
    {
        let d = get_domain_id(db, "work_order.type").await?;
        seed_value(
            db,
            d,
            "CORRECTIVE",
            "Corrective",
            "Corrective",
            "Corrective",
            None,
            1,
            true,
        )
        .await?;
        seed_value(
            db,
            d,
            "PREVENTIVE",
            "Pr\u{00e9}ventive",
            "Pr\u{00e9}ventive",
            "Preventive",
            None,
            2,
            true,
        )
        .await?;
        seed_value(
            db,
            d,
            "PREDICTIVE",
            "Pr\u{00e9}dictive",
            "Pr\u{00e9}dictive",
            "Predictive",
            None,
            3,
            true,
        )
        .await?;
        seed_value(
            db,
            d,
            "AMELIORATIVE",
            "Am\u{00e9}liorative",
            "Am\u{00e9}liorative",
            "Improvement",
            None,
            4,
            true,
        )
        .await?;
        seed_value(
            db,
            d,
            "INSPECTION",
            "Inspection",
            "Inspection",
            "Inspection",
            None,
            5,
            true,
        )
        .await?;
    }

    // work_order.status
    {
        let d = get_domain_id(db, "work_order.status").await?;
        seed_value(
            db,
            d,
            "DRAFT",
            "Brouillon",
            "Brouillon",
            "Draft",
            Some("#6c757d"),
            1,
            true,
        )
        .await?;
        seed_value(
            db,
            d,
            "PLANNED",
            "Planifi\u{00e9}",
            "Planifi\u{00e9}",
            "Planned",
            Some("#0dcaf0"),
            2,
            true,
        )
        .await?;
        seed_value(
            db,
            d,
            "RELEASED",
            "Lanc\u{00e9}",
            "Lanc\u{00e9}",
            "Released",
            Some("#003d8f"),
            3,
            true,
        )
        .await?;
        seed_value(
            db,
            d,
            "IN_PROGRESS",
            "En cours",
            "En cours",
            "In Progress",
            Some("#ffc107"),
            4,
            true,
        )
        .await?;
        seed_value(
            db,
            d,
            "ON_HOLD",
            "En attente",
            "En attente",
            "On Hold",
            Some("#f0a500"),
            5,
            true,
        )
        .await?;
        seed_value(
            db,
            d,
            "COMPLETED",
            "Termin\u{00e9}",
            "Termin\u{00e9}",
            "Completed",
            Some("#198754"),
            6,
            true,
        )
        .await?;
        seed_value(
            db,
            d,
            "CLOSED",
            "Cl\u{00f4}tur\u{00e9}",
            "Cl\u{00f4}tur\u{00e9}",
            "Closed",
            Some("#6c757d"),
            7,
            true,
        )
        .await?;
        seed_value(
            db,
            d,
            "CANCELLED",
            "Annul\u{00e9}",
            "Annul\u{00e9}",
            "Cancelled",
            Some("#dc3545"),
            8,
            true,
        )
        .await?;
    }

    // work_order.priority
    {
        let d = get_domain_id(db, "work_order.priority").await?;
        seed_value(
            db,
            d,
            "P1_CRITICAL",
            "P1 \u{2014} Critique",
            "P1 \u{2014} Critique",
            "P1 \u{2014} Critical",
            Some("#dc3545"),
            1,
            true,
        )
        .await?;
        seed_value(
            db,
            d,
            "P2_HIGH",
            "P2 \u{2014} Haute",
            "P2 \u{2014} Haute",
            "P2 \u{2014} High",
            Some("#ffc107"),
            2,
            true,
        )
        .await?;
        seed_value(
            db,
            d,
            "P3_MEDIUM",
            "P3 \u{2014} Moyenne",
            "P3 \u{2014} Moyenne",
            "P3 \u{2014} Medium",
            Some("#0dcaf0"),
            3,
            true,
        )
        .await?;
        seed_value(
            db,
            d,
            "P4_LOW",
            "P4 \u{2014} Basse",
            "P4 \u{2014} Basse",
            "P4 \u{2014} Low",
            Some("#198754"),
            4,
            true,
        )
        .await?;
    }

    // failure.mode (examples — tenant-extensible)
    {
        let d = get_domain_id(db, "failure.mode").await?;
        seed_value(db, d, "VIBRATION", "Vibration", "Vibration", "Vibration", None, 1, true).await?;
        seed_value(db, d, "CORROSION", "Corrosion", "Corrosion", "Corrosion", None, 2, true).await?;
        seed_value(
            db,
            d,
            "BRUIT",
            "Bruit anormal",
            "Bruit anormal",
            "Abnormal Noise",
            None,
            3,
            true,
        )
        .await?;
        seed_value(db, d, "FUITE", "Fuite", "Fuite", "Leak", None, 4, true).await?;
        seed_value(
            db,
            d,
            "SURCHAUFFE",
            "Surchauffe",
            "Surchauffe",
            "Overheating",
            None,
            5,
            true,
        )
        .await?;
        seed_value(
            db,
            d,
            "PANNE_ELEC",
            "Panne \u{00e9}lectrique",
            "Panne \u{00e9}lectrique",
            "Electrical Fault",
            None,
            6,
            true,
        )
        .await?;
        seed_value(db, d, "AUTRE", "Autre", "Autre", "Other", None, 99, true).await?;
    }

    // failure.cause
    {
        let d = get_domain_id(db, "failure.cause").await?;
        seed_value(
            db,
            d,
            "USURE_NORMALE",
            "Usure normale",
            "Usure normale",
            "Normal Wear",
            None,
            1,
            true,
        )
        .await?;
        seed_value(
            db,
            d,
            "MAUVAIS_USAGE",
            "Mauvais usage",
            "Mauvais usage",
            "Misuse",
            None,
            2,
            true,
        )
        .await?;
        seed_value(
            db,
            d,
            "DEFAUT_ENTRETIEN",
            "D\u{00e9}faut d'entretien",
            "D\u{00e9}faut d'entretien",
            "Maintenance Defect",
            None,
            3,
            true,
        )
        .await?;
        seed_value(
            db,
            d,
            "DEFAUT_INSTALL",
            "D\u{00e9}faut d'installation",
            "D\u{00e9}faut d'installation",
            "Installation Defect",
            None,
            4,
            true,
        )
        .await?;
        seed_value(
            db,
            d,
            "DEFAUT_MATERIEL",
            "D\u{00e9}faut mat\u{00e9}riel",
            "D\u{00e9}faut mat\u{00e9}riel",
            "Material Defect",
            None,
            5,
            true,
        )
        .await?;
        seed_value(db, d, "INCONNU", "Inconnu", "Inconnu", "Unknown", None, 99, true).await?;
    }

    // work_order.closure_reason
    {
        let d = get_domain_id(db, "work_order.closure_reason").await?;
        seed_value(
            db,
            d,
            "REPARE",
            "R\u{00e9}par\u{00e9}",
            "R\u{00e9}par\u{00e9}",
            "Repaired",
            Some("#198754"),
            1,
            true,
        )
        .await?;
        seed_value(
            db,
            d,
            "REPORTE",
            "Report\u{00e9}",
            "Report\u{00e9}",
            "Deferred",
            Some("#ffc107"),
            2,
            true,
        )
        .await?;
        seed_value(
            db,
            d,
            "NON_NECESSAIRE",
            "Non n\u{00e9}cessaire",
            "Non n\u{00e9}cessaire",
            "Not Required",
            Some("#6c757d"),
            3,
            true,
        )
        .await?;
        seed_value(
            db,
            d,
            "REMPLACE",
            "Remplac\u{00e9}",
            "Remplac\u{00e9}",
            "Replaced",
            Some("#0dcaf0"),
            4,
            true,
        )
        .await?;
    }

    // personnel.skill_proficiency
    {
        let d = get_domain_id(db, "personnel.skill_proficiency").await?;
        seed_value(
            db,
            d,
            "NIVEAU_1",
            "Niveau 1 \u{2014} Notions",
            "Niveau 1 \u{2014} Notions",
            "Level 1 \u{2014} Awareness",
            None,
            1,
            true,
        )
        .await?;
        seed_value(
            db,
            d,
            "NIVEAU_2",
            "Niveau 2 \u{2014} Appliqu\u{00e9}",
            "Niveau 2 \u{2014} Appliqu\u{00e9}",
            "Level 2 \u{2014} Applied",
            None,
            2,
            true,
        )
        .await?;
        seed_value(
            db,
            d,
            "NIVEAU_3",
            "Niveau 3 \u{2014} Ma\u{00ee}tris\u{00e9}",
            "Niveau 3 \u{2014} Ma\u{00ee}tris\u{00e9}",
            "Level 3 \u{2014} Proficient",
            None,
            3,
            true,
        )
        .await?;
        seed_value(
            db,
            d,
            "NIVEAU_4",
            "Niveau 4 \u{2014} Expert",
            "Niveau 4 \u{2014} Expert",
            "Level 4 \u{2014} Expert",
            None,
            4,
            true,
        )
        .await?;
        seed_value(
            db,
            d,
            "NIVEAU_5",
            "Niveau 5 \u{2014} Ma\u{00ee}tre formateur",
            "Niveau 5 \u{2014} Ma\u{00ee}tre formateur",
            "Level 5 \u{2014} Master Trainer",
            None,
            5,
            true,
        )
        .await?;
    }

    // personnel.contract_type
    {
        let d = get_domain_id(db, "personnel.contract_type").await?;
        seed_value(db, d, "CDI", "CDI", "CDI", "Permanent", None, 1, true).await?;
        seed_value(db, d, "CDD", "CDD", "CDD", "Fixed-term", None, 2, true).await?;
        seed_value(
            db,
            d,
            "INTERIMAIRE",
            "Int\u{00e9}rimaire",
            "Int\u{00e9}rimaire",
            "Temporary Agency",
            None,
            3,
            true,
        )
        .await?;
        seed_value(
            db,
            d,
            "PRESTATAIRE",
            "Prestataire externe",
            "Prestataire externe",
            "Contractor",
            None,
            4,
            true,
        )
        .await?;
        seed_value(db, d, "STAGIAIRE", "Stagiaire", "Stagiaire", "Intern", None, 5, false).await?;
    }

    // inventory.movement_type
    {
        let d = get_domain_id(db, "inventory.movement_type").await?;
        seed_value(
            db,
            d,
            "SORTIE_OT",
            "Sortie sur OT",
            "Sortie sur OT",
            "Issue to WO",
            None,
            1,
            true,
        )
        .await?;
        seed_value(
            db,
            d,
            "ENTREE_ACHAT",
            "Entr\u{00e9}e achat",
            "Entr\u{00e9}e achat",
            "Purchase Receipt",
            None,
            2,
            true,
        )
        .await?;
        seed_value(
            db,
            d,
            "RETOUR_OT",
            "Retour d'OT",
            "Retour d'OT",
            "Return from WO",
            None,
            3,
            true,
        )
        .await?;
        seed_value(
            db,
            d,
            "AJUSTEMENT",
            "Ajustement inventaire",
            "Ajustement inventaire",
            "Inventory Adjustment",
            None,
            4,
            true,
        )
        .await?;
        seed_value(
            db,
            d,
            "INVENTAIRE",
            "Saisie inventaire",
            "Saisie inventaire",
            "Stock Count Entry",
            None,
            5,
            true,
        )
        .await?;
        seed_value(
            db,
            d,
            "RETOUR_FOURNISSEUR",
            "Retour fournisseur",
            "Retour fournisseur",
            "Return to supplier",
            None,
            6,
            true,
        )
        .await?;
    }

    // inventory.stocking_type
    {
        let d = get_domain_id(db, "inventory.stocking_type").await?;
        seed_value(
            db,
            d,
            "STOCKED",
            "Article stocké",
            "Article stocké",
            "Stocked item",
            None,
            1,
            true,
        )
        .await?;
        seed_value(
            db,
            d,
            "NON_STOCK",
            "Article non stocké",
            "Article non stocké",
            "Non-stock item",
            None,
            2,
            true,
        )
        .await?;
        seed_value(
            db,
            d,
            "REPAIRABLE",
            "Pièce réparable",
            "Pièce réparable",
            "Repairable spare",
            None,
            3,
            true,
        )
        .await?;
        seed_value(
            db,
            d,
            "CONSUMABLE",
            "Consommable",
            "Consommable",
            "Consumable",
            None,
            4,
            true,
        )
        .await?;
    }

    // inventory.tax_category
    {
        let d = get_domain_id(db, "inventory.tax_category").await?;
        seed_value(db, d, "TVA_0", "TVA 0%", "TVA 0%", "VAT 0%", None, 1, true).await?;
        seed_value(db, d, "TVA_7", "TVA 7%", "TVA 7%", "VAT 7%", None, 2, true).await?;
        seed_value(db, d, "TVA_10", "TVA 10%", "TVA 10%", "VAT 10%", None, 3, true).await?;
        seed_value(db, d, "TVA_20", "TVA 20%", "TVA 20%", "VAT 20%", None, 4, true).await?;
        // 9 and 19 % are Algeria's rates, offered to every plant. They share a sort order with a
        // neighbour (the lists then sort by code or label), so no existing row is renumbered:
        // 0, 7, 9, 10, 19, 20.
        seed_value(db, d, "TVA_9", "TVA 9%", "TVA 9%", "VAT 9%", None, 2, true).await?;
        seed_value(db, d, "TVA_19", "TVA 19%", "TVA 19%", "VAT 19%", None, 3, true).await?;
    }

    // inventory.procurement_category
    {
        let d = get_domain_id(db, "inventory.procurement_category").await?;
        seed_value(
            db,
            d,
            "BUY",
            "Achat externe",
            "Achat externe",
            "External purchase",
            None,
            1,
            true,
        )
        .await?;
        seed_value(
            db,
            d,
            "REPAIR",
            "Réparation externe",
            "Réparation externe",
            "External repair",
            None,
            2,
            true,
        )
        .await?;
        seed_value(
            db,
            d,
            "INTERNAL",
            "Appro interne",
            "Appro interne",
            "Internal supply",
            None,
            3,
            true,
        )
        .await?;
    }

    // inventory.procurement_status
    {
        let d = get_domain_id(db, "inventory.procurement_status").await?;
        seed_value(db, d, "DRAFT", "Brouillon", "Brouillon", "Draft", None, 1, true).await?;
        seed_value(db, d, "SUBMITTED", "Soumise", "Soumise", "Submitted", None, 2, true).await?;
        seed_value(db, d, "APPROVED", "Approuvée", "Approuvée", "Approved", None, 3, true).await?;
        seed_value(
            db,
            d,
            "PARTIALLY_RECEIVED",
            "Partiellement réceptionnée",
            "Partiellement réceptionnée",
            "Partially received",
            None,
            4,
            true,
        )
        .await?;
        seed_value(
            db,
            d,
            "RECEIVED_CLOSED",
            "Réception terminée",
            "Réception terminée",
            "Received & closed",
            None,
            5,
            true,
        )
        .await?;
        seed_value(db, d, "CANCELLED", "Annulée", "Annulée", "Cancelled", None, 6, true).await?;
        seed_value(db, d, "CLOSED", "Clôturée", "Clôturée", "Closed", None, 7, true).await?;
        // First-class approval rejection — distinct from CANCELLED for audit and future KPIs.
        seed_value(
            db,
            d,
            "REJECTED",
            "Rejetée",
            "Rejetée",
            "Rejected",
            Some("#dc3545"),
            8,
            true,
        )
        .await?;
    }

    // inventory.erp_posting_state
    {
        let d = get_domain_id(db, "inventory.erp_posting_state").await?;
        seed_value(
            db,
            d,
            "PENDING_POSTING",
            "À publier",
            "À publier",
            "Pending posting",
            None,
            1,
            true,
        )
        .await?;
        seed_value(db, d, "POSTED", "Publié", "Publié", "Posted", None, 2, true).await?;
        seed_value(
            db,
            d,
            "POSTING_FAILED",
            "Publication en erreur",
            "Publication en erreur",
            "Posting failed",
            None,
            3,
            true,
        )
        .await?;
        seed_value(
            db,
            d,
            "RECONCILED",
            "Rapproché",
            "Rapproché",
            "Reconciled",
            None,
            4,
            true,
        )
        .await?;
    }

    // inventory.repairable_status
    {
        let d = get_domain_id(db, "inventory.repairable_status").await?;
        seed_value(db, d, "REQUESTED", "Demandée", "Demandée", "Requested", None, 1, true).await?;
        seed_value(
            db,
            d,
            "RELEASED",
            "Sortie magasin",
            "Sortie magasin",
            "Released",
            None,
            2,
            true,
        )
        .await?;
        seed_value(
            db,
            d,
            "SENT_FOR_REPAIR",
            "Envoyée en réparation",
            "Envoyée en réparation",
            "Sent for repair",
            None,
            3,
            true,
        )
        .await?;
        seed_value(
            db,
            d,
            "RETURNED_FROM_REPAIR",
            "Reçue de réparation",
            "Reçue de réparation",
            "Returned from repair",
            None,
            4,
            true,
        )
        .await?;
        seed_value(db, d, "CLOSED", "Clôturée", "Clôturée", "Closed", None, 5, true).await?;
        seed_value(db, d, "SCRAPPED", "Rebut", "Rebut", "Scrapped", None, 6, true).await?;
        seed_value(db, d, "CANCELLED", "Annulée", "Annulée", "Cancelled", None, 7, true).await?;
    }

    // inventory.variance_reason
    {
        let d = get_domain_id(db, "inventory.variance_reason").await?;
        seed_value(
            db,
            d,
            "COUNT_ERROR",
            "Erreur de comptage",
            "Erreur de comptage",
            "Count error",
            None,
            1,
            true,
        )
        .await?;
        seed_value(
            db,
            d,
            "DAMAGE",
            "Dommage / casse",
            "Dommage / casse",
            "Damage / breakage",
            None,
            2,
            true,
        )
        .await?;
        seed_value(
            db,
            d,
            "THEFT_LOSS",
            "Perte / vol",
            "Perte / vol",
            "Loss / theft",
            None,
            3,
            true,
        )
        .await?;
        seed_value(
            db,
            d,
            "UNRECORDED_RECEIPT",
            "Réception non enregistrée",
            "Réception non enregistrée",
            "Unrecorded receipt",
            None,
            4,
            true,
        )
        .await?;
    }

    // inventory.currency
    {
        let d = get_domain_id(db, "inventory.currency").await?;
        seed_value(db, d, "EUR", "EUR", "EUR", "EUR", None, 1, true).await?;
        seed_value(db, d, "USD", "USD", "USD", "USD", None, 2, true).await?;
        // The governed list (Données de référence › Devises) is the source of this copy: it adds
        // the other currencies and the French / English names (`reference::currencies`).
        crate::reference::currencies::ensure_currency_catalog(db).await?;
    }

    // inventory.erp_reconcile_state
    {
        let d = get_domain_id(db, "inventory.erp_reconcile_state").await?;
        seed_value(db, d, "POSTED", "Comptabilise", "Comptabilise", "Posted", None, 1, true).await?;
        seed_value(
            db,
            d,
            "PENDING_RECONCILE",
            "En attente rapprochement",
            "En attente rapprochement",
            "Pending reconcile",
            None,
            2,
            true,
        )
        .await?;
        seed_value(
            db,
            d,
            "RECONCILED",
            "Rapproche",
            "Rapproche",
            "Reconciled",
            None,
            3,
            true,
        )
        .await?;
        seed_value(db, d, "CONFLICT", "Conflit", "Conflit", "Conflict", None, 4, true).await?;
    }

    // inventory.supplier_status
    {
        let d = get_domain_id(db, "inventory.supplier_status").await?;
        seed_value(
            db,
            d,
            "PREFERRED",
            "Préféré",
            "Préféré",
            "Preferred",
            Some("#198754"),
            1,
            true,
        )
        .await?;
        seed_value(
            db,
            d,
            "APPROVED",
            "Approuvé",
            "Approuvé",
            "Approved",
            Some("#0d6efd"),
            2,
            true,
        )
        .await?;
        seed_value(
            db,
            d,
            "UNDER_EVALUATION",
            "En évaluation",
            "En évaluation",
            "Under evaluation",
            Some("#ffc107"),
            3,
            true,
        )
        .await?;
        seed_value(
            db,
            d,
            "BLOCKED",
            "Bloqué",
            "Bloqué",
            "Blocked",
            Some("#dc3545"),
            4,
            true,
        )
        .await?;
    }

    // inventory.replenishment_policy
    {
        let d = get_domain_id(db, "inventory.replenishment_policy").await?;
        seed_value(db, d, "MIN_MAX", "Min/Max", "Min/Max", "Min/Max", None, 1, true).await?;
        seed_value(
            db,
            d,
            "FIXED_QTY",
            "Quantité fixe",
            "Quantité fixe",
            "Fixed quantity",
            None,
            2,
            true,
        )
        .await?;
        seed_value(
            db,
            d,
            "ORDER_UP_TO",
            "Commande jusqu'à",
            "Commande jusqu'à",
            "Order up to",
            None,
            3,
            true,
        )
        .await?;
        seed_value(db, d, "MANUAL", "Manuel", "Manuel", "Manual", None, 4, true).await?;
        seed_value(db, d, "KANBAN", "Kanban", "Kanban", "Kanban", None, 5, true).await?;
        seed_value(
            db,
            d,
            "EMERGENCY_ONLY",
            "Urgence uniquement",
            "Urgence uniquement",
            "Emergency only",
            None,
            6,
            true,
        )
        .await?;
        seed_value(
            db,
            d,
            "REPAIR_ONLY",
            "Réparation uniquement",
            "Réparation uniquement",
            "Repair only",
            None,
            7,
            true,
        )
        .await?;
        seed_value(
            db,
            d,
            "VENDOR_MANAGED",
            "Géré fournisseur",
            "Géré fournisseur",
            "Vendor managed",
            None,
            8,
            true,
        )
        .await?;
    }

    // inventory.demand_source_type
    {
        let d = get_domain_id(db, "inventory.demand_source_type").await?;
        seed_value(db, d, "MANUAL", "Manuel", "Manuel", "Manual", None, 1, true).await?;
        seed_value(
            db,
            d,
            "REORDER",
            "Réapprovisionnement",
            "Réapprovisionnement",
            "Reorder",
            None,
            2,
            true,
        )
        .await?;
        seed_value(
            db,
            d,
            "WORK_ORDER",
            "Ordre de travail",
            "Ordre de travail",
            "Work order",
            None,
            3,
            true,
        )
        .await?;
        seed_value(
            db,
            d,
            "WORK_ORDER_PART",
            "Pièce OT",
            "Pièce OT",
            "WO part",
            None,
            4,
            true,
        )
        .await?;
        seed_value(
            db,
            d,
            "REPAIRABLE",
            "Réparable",
            "Réparable",
            "Repairable",
            None,
            5,
            true,
        )
        .await?;
        seed_value(
            db,
            d,
            "STOCK_COUNT",
            "Inventaire",
            "Inventaire",
            "Stock count",
            None,
            6,
            true,
        )
        .await?;
        seed_value(
            db,
            d,
            "PM",
            "Maintenance préventive",
            "Maintenance préventive",
            "Preventive maintenance",
            None,
            7,
            true,
        )
        .await?;
    }

    // inventory.purchase_priority
    {
        let d = get_domain_id(db, "inventory.purchase_priority").await?;
        seed_value(
            db,
            d,
            "EMERGENCY",
            "Urgence",
            "Urgence",
            "Emergency",
            Some("#dc3545"),
            1,
            true,
        )
        .await?;
        seed_value(db, d, "HIGH", "Haute", "Haute", "High", Some("#fd7e14"), 2, true).await?;
        seed_value(db, d, "NORMAL", "Normale", "Normale", "Normal", None, 3, true).await?;
        seed_value(db, d, "LOW", "Basse", "Basse", "Low", Some("#6c757d"), 4, true).await?;
    }

    // inventory.equivalence_type
    {
        let d = get_domain_id(db, "inventory.equivalence_type").await?;
        seed_value(
            db,
            d,
            "DIRECT",
            "Remplacement direct",
            "Remplacement direct",
            "Direct replacement",
            None,
            1,
            true,
        )
        .await?;
        seed_value(
            db,
            d,
            "FUNCTIONAL",
            "Équivalent fonctionnel",
            "Équivalent fonctionnel",
            "Functional equivalent",
            None,
            2,
            true,
        )
        .await?;
        seed_value(
            db,
            d,
            "UPGRADE",
            "Amélioration",
            "Amélioration",
            "Upgrade",
            None,
            3,
            true,
        )
        .await?;
    }

    // inventory.document_link_purpose
    {
        let d = get_domain_id(db, "inventory.document_link_purpose").await?;
        seed_value(
            db,
            d,
            "DATASHEET",
            "Fiche technique",
            "Fiche technique",
            "Datasheet",
            None,
            1,
            true,
        )
        .await?;
        seed_value(
            db,
            d,
            "CERTIFICATE",
            "Certificat",
            "Certificat",
            "Certificate",
            None,
            2,
            true,
        )
        .await?;
        seed_value(db, d, "INVOICE", "Facture", "Facture", "Invoice", None, 3, true).await?;
        seed_value(db, d, "MANUAL", "Manuel", "Manuel", "Manual", None, 4, true).await?;
        seed_value(db, d, "PHOTO", "Photo", "Photo", "Photo", None, 5, true).await?;
    }

    // inventory.abc_class
    {
        let d = get_domain_id(db, "inventory.abc_class").await?;
        seed_value(
            db,
            d,
            "A",
            "A – Critique (80%)",
            "A – Critique (80%)",
            "A – Critical (80%)",
            Some("#dc3545"),
            1,
            true,
        )
        .await?;
        seed_value(
            db,
            d,
            "B",
            "B – Important (95%)",
            "B – Important (95%)",
            "B – Important (95%)",
            Some("#ffc107"),
            2,
            true,
        )
        .await?;
        seed_value(
            db,
            d,
            "C",
            "C – Courant",
            "C – Courant",
            "C – Standard",
            Some("#198754"),
            3,
            true,
        )
        .await?;
    }

    // inventory.xyz_class
    {
        let d = get_domain_id(db, "inventory.xyz_class").await?;
        seed_value(
            db,
            d,
            "X",
            "X – Régulier",
            "X – Régulier",
            "X – Regular",
            Some("#0d6efd"),
            1,
            true,
        )
        .await?;
        seed_value(
            db,
            d,
            "Y",
            "Y – Variable",
            "Y – Variable",
            "Y – Variable",
            Some("#ffc107"),
            2,
            true,
        )
        .await?;
        seed_value(
            db,
            d,
            "Z",
            "Z – Irrégulier",
            "Z – Irrégulier",
            "Z – Irregular",
            Some("#dc3545"),
            3,
            true,
        )
        .await?;
    }

    // org.responsibility_type
    {
        let d = get_domain_id(db, "org.responsibility_type").await?;
        seed_value(
            db,
            d,
            "MAINTENANCE_OWNER",
            "Responsable maintenance",
            "Responsable maintenance",
            "Maintenance Owner",
            None,
            1,
            true,
        )
        .await?;
        seed_value(
            db,
            d,
            "PRODUCTION_OWNER",
            "Responsable production",
            "Responsable production",
            "Production Owner",
            None,
            2,
            true,
        )
        .await?;
        seed_value(
            db,
            d,
            "HSE_OWNER",
            "Responsable HSE",
            "Responsable HSE",
            "HSE Owner",
            None,
            3,
            true,
        )
        .await?;
        seed_value(
            db,
            d,
            "PLANNER",
            "Planificateur",
            "Planificateur",
            "Planner",
            None,
            4,
            true,
        )
        .await?;
        seed_value(
            db,
            d,
            "APPROVER",
            "Approbateur",
            "Approbateur",
            "Approver",
            None,
            5,
            true,
        )
        .await?;
    }

    // permit.type
    {
        let d = get_domain_id(db, "permit.type").await?;
        seed_value(
            db,
            d,
            "PERMIS_FEU",
            "Permis de feu",
            "Permis de feu",
            "Hot Work Permit",
            None,
            1,
            true,
        )
        .await?;
        seed_value(
            db,
            d,
            "PERMIS_ELECTRIQUE",
            "Permis \u{00e9}lectrique",
            "Permis \u{00e9}lectrique",
            "Electrical Permit",
            None,
            2,
            true,
        )
        .await?;
        seed_value(
            db,
            d,
            "PERMIS_HAUTEUR",
            "Travail en hauteur",
            "Travail en hauteur",
            "Work at Height",
            None,
            3,
            true,
        )
        .await?;
        seed_value(
            db,
            d,
            "PERMIS_ESPACE",
            "Espace confin\u{00e9}",
            "Espace confin\u{00e9}",
            "Confined Space",
            None,
            4,
            true,
        )
        .await?;
        seed_value(
            db,
            d,
            "PERMIS_GENERAL",
            "Permis g\u{00e9}n\u{00e9}ral",
            "Permis g\u{00e9}n\u{00e9}ral",
            "General Permit",
            None,
            5,
            true,
        )
        .await?;
    }

    seed_inventory_valuation_policies(db).await?;

    // ── 3. Seed RBAC: permissions and system roles ───────────────────────
    seed_permissions(db).await?;
    seed_system_roles(db).await?;

    // ── 4. Record seed schema version in system_config ────────────────────
    let now = Utc::now().to_rfc3339();
    db.execute(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        r"INSERT INTO system_config (key, value, updated_at)
           VALUES ('seed_schema_version', ?, ?)
           ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
        [SEED_SCHEMA_VERSION.to_string().into(), now.into()],
    ))
    .await?;

    // ── 5. Ensure admin roles grant RAM analyze permissions (RBAC drift backfill) ─
    ensure_admin_ram_permissions(db).await?;

    // ── 6. Built-in admin: dev account (dev builds only), then retirement of a built-in account
    //       whose password was never changed once another administrator exists, and the
    //       first-administrator marker of PCs administered before it existed.
    seed_builtin_admin(db, profile).await?;
    crate::auth::builtin_admin::reconcile_at_startup(db, profile).await?;

    // ── 7. Seed default application settings ──────────────────────────────
    seed_default_settings(db).await?;

    // ── 8. Ensure default session/backup policy snapshots ─────────────────
    crate::settings::ensure_default_policies(db).await?;

    // The safety rule notice's fixed category and rule rows (never synchronised: a tenant data
    // reset wipes them and only this brings them back, `settings::received_notice`).
    crate::settings::received_notice::ensure_notice_rows(db).await?;
    Ok(())
}

/// Ensures baseline rows exist in `app_settings` (idempotent).
///
/// Uses `INSERT OR IGNORE` per `(setting_key, setting_scope)` so missing defaults are
/// restored after partial wipes — e.g. tenant-scoped rows removed while device-scoped
/// rows remain, which previously caused the seeder to skip entirely and left Settings
/// without localization / appearance / backup categories.
/// Safe to call on every startup after migrations.
pub async fn seed_default_settings(db: &impl ConnectionTrait) -> AppResult<()> {
    let now = Utc::now().to_rfc3339();

    // Shipped values come from the settings catalog (single source of the "Valeur livree").
    for def in crate::settings::catalog::SETTINGS_CATALOG {
        let (setting_key, category, setting_scope, setting_value_json) =
            (&def.key, &def.category, &def.scope, &def.shipped_value_json);
        // Insert missing rows; do not overwrite tenant-customized values. An optional setting is
        // never seeded: no row is its blank value.
        if crate::settings::catalog::is_seeded(def) {
            db.execute(Statement::from_sql_and_values(
                DbBackend::Sqlite,
                r"INSERT OR IGNORE INTO app_settings
                   (setting_key, category, setting_scope, setting_value_json,
                    setting_risk, validation_status, last_modified_at)
               VALUES (?, ?, ?, ?, ?, 'valid', ?)",
                [
                    (*setting_key).into(),
                    (*category).into(),
                    (*setting_scope).into(),
                    (*setting_value_json).into(),
                    def.risk.into(),
                    now.clone().into(),
                ],
            ))
            .await?;
        }

        // Repair category drift from older seeds so Settings tab filters keep matching.
        db.execute(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            r"UPDATE app_settings
               SET category = ?
               WHERE setting_key = ? AND setting_scope = ? AND category != ?",
            [
                (*category).into(),
                (*setting_key).into(),
                (*setting_scope).into(),
                (*category).into(),
            ],
        ))
        .await?;
    }

    // Values in the settings history are kept for plant parameters only (no-op once clean).
    let scrubbed = crate::settings::scrub_hash_only_history(db).await?;
    if scrubbed > 0 {
        tracing::warn!(rows = scrubbed, "settings history: cleared values of hash-only keys");
    }

    // Keep runtime locale resolution aligned with Settings SSOT.
    // Seed system_config tenant default only when missing (do not overwrite admin overrides).
    let existing_default = crate::locale::read_locale_config(db, "locale.default_language").await?;
    if existing_default.is_none() {
        let primary = db
            .query_one(Statement::from_sql_and_values(
                DbBackend::Sqlite,
                r"SELECT setting_value_json FROM app_settings
                   WHERE setting_key = 'locale.primary_language' AND setting_scope = 'tenant'
                   LIMIT 1",
                [],
            ))
            .await?;
        if let Some(row) = primary {
            if let Ok(raw) = row.try_get::<String>("", "setting_value_json") {
                let code = serde_json::from_str::<String>(&raw).unwrap_or(raw);
                let code = code.trim().to_lowercase();
                if matches!(code.as_str(), "fr" | "en") {
                    crate::locale::write_locale_config(db, "locale.default_language", &code).await?;
                }
            }
        }
    }

    tracing::info!(
        count = crate::settings::catalog::SETTINGS_CATALOG.len(),
        "seed_default_settings: baseline settings ensured (idempotent)"
    );

    Ok(())
}

// ── Helper: insert domain if not exists ───────────────────────────────────
async fn seed_inventory_valuation_policies(db: &impl ConnectionTrait) -> AppResult<()> {
    let row = db
        .query_one(Statement::from_string(
            DbBackend::Sqlite,
            "SELECT lv.id AS id FROM lookup_values lv
             INNER JOIN lookup_domains ld ON ld.id = lv.domain_id
             WHERE ld.domain_key = 'inventory.currency' AND lv.code = 'EUR' AND lv.is_active = 1
             LIMIT 1"
                .to_string(),
        ))
        .await?;
    let Some(row) = row else {
        return Ok(());
    };
    let eur_id: i64 = row.try_get("", "id")?;
    let policies: [(&str, &str, &str, i32, Option<f64>); 3] = [
        ("DEFAULT-LAST-RECEIPT", "Default last receipt", "LAST_RECEIPT", 10, None),
        ("DEFAULT-MOVING", "Default moving average", "MOVING_AVG", 20, None),
        (
            "DEFAULT-STANDARD",
            "Default standard fallback",
            "STANDARD",
            100,
            Some(0.0),
        ),
    ];
    for (code, name, method, sort, std) in policies {
        let std_v: Value = match std {
            Some(v) => v.into(),
            None => Value::Float(None),
        };
        let _ = db
            .execute(Statement::from_sql_and_values(
                DbBackend::Sqlite,
                "INSERT OR IGNORE INTO inventory_valuation_policies
                 (code, name, scope_level, warehouse_id, family_id, article_id, valuation_method, currency_value_id, standard_unit_cost, contract_ref, sort_order, is_active, created_at, updated_at)
                 VALUES (?, ?, 0, NULL, NULL, NULL, ?, ?, ?, NULL, ?, 1, strftime('%Y-%m-%dT%H:%M:%SZ','now'), strftime('%Y-%m-%dT%H:%M:%SZ','now'))",
                [
                    (*code).into(),
                    (*name).into(),
                    (*method).into(),
                    eur_id.into(),
                    std_v,
                    sort.into(),
                ],
            ))
            .await;
    }
    Ok(())
}

async fn seed_domain(
    db: &impl ConnectionTrait,
    domain_key: &str,
    display_name: &str,
    domain_type: &str,
    is_ordered: bool,
    is_extensible: bool,
) -> AppResult<()> {
    let now = Utc::now().to_rfc3339();
    // Seeded on every device: identity from the natural key (`sync::seeded_identity`).
    let entity_sync_id = crate::sync::identity::seeded_entity_sync_id("lookup_domains", domain_key);
    db.execute(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        r"INSERT OR IGNORE INTO lookup_domains
               (entity_sync_id, domain_key, display_name, domain_type,
                is_ordered, is_extensible, is_locked, schema_version,
                created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, 0, 1, ?, ?)",
        [
            entity_sync_id.into(),
            domain_key.into(),
            display_name.into(),
            domain_type.into(),
            i32::from(is_ordered).into(),
            i32::from(is_extensible).into(),
            now.clone().into(),
            now.into(),
        ],
    ))
    .await?;
    Ok(())
}

// ── Helper: resolve domain id by key ─────────────────────────────────────
async fn get_domain_id(db: &impl ConnectionTrait, domain_key: &str) -> AppResult<i32> {
    let row = db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT id FROM lookup_domains WHERE domain_key = ? AND deleted_at IS NULL",
            [domain_key.into()],
        ))
        .await?;

    row.and_then(|r| r.try_get::<i32>("", "id").ok())
        .ok_or_else(|| AppError::NotFound {
            entity: "lookup_domain".into(),
            id: domain_key.to_string(),
        })
}

// ── Helper: insert value if not exists ───────────────────────────────────
#[allow(clippy::too_many_arguments)]
async fn seed_value(
    db: &impl ConnectionTrait,
    domain_id: i32,
    code: &str,
    label: &str,
    fr_label: &str,
    en_label: &str,
    color: Option<&str>,
    sort_order: i32,
    is_system: bool,
) -> AppResult<()> {
    let now = Utc::now().to_rfc3339();
    // Seeded on every device: identity from `domain_key:code` (`sync::seeded_identity`).
    let domain_key: String = db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT domain_key FROM lookup_domains WHERE id = ?",
            [domain_id.into()],
        ))
        .await?
        .ok_or_else(|| AppError::NotFound {
            entity: "lookup_domain".into(),
            id: domain_id.to_string(),
        })?
        .try_get("", "domain_key")?;
    let entity_sync_id = crate::sync::identity::seeded_entity_sync_id("lookup_values", &format!("{domain_key}:{code}"));
    db.execute(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        r"INSERT OR IGNORE INTO lookup_values
               (entity_sync_id, domain_id, code, label, fr_label, en_label,
                color, sort_order, is_active, is_system,
                created_at, updated_at, row_version)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, 1)",
        [
            entity_sync_id.into(),
            domain_id.into(),
            code.into(),
            label.into(),
            fr_label.into(),
            en_label.into(),
            color.map(std::string::ToString::to_string).into(),
            sort_order.into(),
            i32::from(is_system).into(),
            now.clone().into(),
            now.into(),
        ],
    ))
    .await?;
    Ok(())
}

// ── Helper: seed bootstrap admin account ──────────────────────────────────

// ── RBAC seeding: permissions and system roles ────────────────────────────

/// Seeds the full permission catalogue from PRD §6.7.
/// Uses INSERT OR IGNORE — safe to call multiple times.
/// Permissions are ordered by domain prefix then action suffix.
/// All seeded permissions have `is_system` = 1 and cannot be deleted.
async fn seed_permissions(db: &impl ConnectionTrait) -> AppResult<()> {
    // Canonical catalog is the sole permission SSOT (shared/rbac/permission-registry.json).
    let now = Utc::now().to_rfc3339();
    for meta in crate::rbac::permissions::CATALOG {
        db.execute(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            r"INSERT OR IGNORE INTO permissions
                   (name, description, category, is_dangerous, requires_step_up, is_system, created_at)
               VALUES (?, ?, ?, ?, ?, 1, ?)",
            [
                meta.name.into(),
                meta.description.into(),
                meta.category.into(),
                i32::from(meta.is_dangerous).into(),
                i32::from(meta.requires_step_up).into(),
                now.clone().into(),
            ],
        ))
        .await?;
    }

    // Every catalog permission is a system permission, however its row first appeared (an older
    // migration may have created it differently): the administrator roles are linked to every
    // system permission below, on every start, so permissions added in later versions reach them.
    for meta in crate::rbac::permissions::CATALOG {
        db.execute(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "UPDATE permissions SET is_system = 1 WHERE name = ? AND is_system <> 1",
            [meta.name.into()],
        ))
        .await?;
    }

    // Keep metadata aligned for rows that already existed under older descriptions.
    for meta in crate::rbac::permissions::CATALOG {
        db.execute(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            r"UPDATE permissions
               SET description = ?, category = ?, is_dangerous = ?, requires_step_up = ?
             WHERE name = ? AND is_system = 1",
            [
                meta.description.into(),
                meta.category.into(),
                i32::from(meta.is_dangerous).into(),
                i32::from(meta.requires_step_up).into(),
                meta.name.into(),
            ],
        ))
        .await?;
    }

    tracing::info!(
        count = crate::rbac::permissions::CATALOG.len(),
        "seeder::permissions_seeded"
    );
    Ok(())
}

/// Views of the read-only roles beyond the technician's: kept out of the field menu (L5-26).
/// `plan.view` stays with the technician: team schedule notifications need it.
const READONLY_EXTRA_VIEWS: &[&str] = &[
    crate::rbac::permissions_generated::FIN_VIEW,
    crate::rbac::permissions_generated::REP_VIEW,
    crate::rbac::permissions_generated::ARC_VIEW,
];

/// Seeds baseline roles and assigns their initial permissions.
///
/// Protection policy:
/// - Locked/system: Administrator, Readonly
/// - Editable/custom baseline: Supervisor, Operator
async fn seed_system_roles(db: &impl ConnectionTrait) -> AppResult<()> {
    let now = Utc::now().to_rfc3339();

    let baseline_roles: &[(&str, &str, i64, &str)] = &[
        ("Administrator", "Full system access. Cannot be deleted.", 1, "system"),
        (
            "Supervisor",
            "Full operational access. Can manage work, personnel, inventory.",
            0,
            "custom",
        ),
        (
            "Operator",
            "Day-to-day CMMS use: view all, create and edit operational records.",
            0,
            "custom",
        ),
        ("Readonly", "Read-only access to all operational modules.", 1, "system"),
        (
            "Finance Manager",
            "Budget preparation, reporting and approval (fin.approve).",
            0,
            "custom",
        ),
    ];

    for (name, desc, is_system, role_type) in baseline_roles {
        // Every device seeds these roles on its own: the id is derived from the role name
        // so the same baseline role has the same sync identity on every device.
        let entity_sync_id = crate::sync::identity::seeded_entity_sync_id("roles", name);
        db.execute(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            r"INSERT OR IGNORE INTO roles
                   (entity_sync_id, name, description, is_system, role_type, status, created_at, updated_at, row_version)
               VALUES (?, ?, ?, ?, ?, 'active', ?, ?, 1)",
            [
                entity_sync_id.into(),
                (*name).into(),
                (*desc).into(),
                (*is_system).into(),
                (*role_type).into(),
                now.clone().into(),
                now.clone().into(),
            ],
        ))
        .await?;
    }

    // ── Assign permissions to roles using name-based resolution ───────────
    // Locked roles get their whole baseline at every start; an editable role gets each baseline
    // permission once only ([`grant_baseline`]), so a right an administrator removed stays removed.

    let operator_permissions = crate::rbac::permissions::OPERATOR_PERMISSIONS;
    let names = |list: &[&str]| list.iter().map(|p| (*p).to_string()).collect::<Vec<_>>();
    #[allow(clippy::case_sensitive_file_extension_comparisons)]
    // Read-only observers (management, audit) see every module a technician sees, plus budget,
    // analytics and archive, which left the technician default (L5-26: a field menu).
    let view_permissions: Vec<String> = operator_permissions
        .iter()
        .filter(|p| p.ends_with(".view"))
        .chain(READONLY_EXTRA_VIEWS.iter())
        .map(|p| (*p).to_string())
        .collect();
    let all_permissions = system_permission_names(db, &[]).await?;
    // All operational permissions (excludes admin-only and control-plane).
    let supervisor_permissions = system_permission_names(db, crate::rbac::permissions::SUPERVISOR_EXCLUSIONS).await?;

    // Administrator -> all permissions
    grant_baseline(db, "Administrator", &all_permissions, &now).await?;
    grant_baseline(db, "Supervisor", &supervisor_permissions, &now).await?;
    // Operator -> view + create/edit operational modules, no delete/approve/dangerous
    grant_baseline(db, "Operator", &names(operator_permissions), &now).await?;
    // Readonly -> only *.view permissions (subset of operator's list)
    grant_baseline(db, "Readonly", &view_permissions, &now).await?;
    // Finance Manager -> budgets end to end, including approval (with Administrator, the only
    // default holders of fin.approve)
    grant_baseline(
        db,
        "Finance Manager",
        &names(crate::rbac::permissions::FINANCE_MANAGER_PERMISSIONS),
        &now,
    )
    .await?;

    // ── Migration-028 system roles (INSERT OR IGNORE'd by the migration) ─
    // These mirror the seeder roles above but with spec-defined names.
    grant_baseline(db, "Superadmin", &all_permissions, &now).await?;
    grant_baseline(db, "Maintenance Supervisor", &supervisor_permissions, &now).await?;
    grant_baseline(db, "Maintenance Technician", &names(operator_permissions), &now).await?;
    // Planner/Scheduler -> planning & scheduling focus
    grant_baseline(
        db,
        "Planner/Scheduler",
        &names(crate::rbac::permissions::PLANNER_PERMISSIONS),
        &now,
    )
    .await?;
    grant_baseline(db, "Read Only Observer", &view_permissions, &now).await?;
    // A delivered right an administrator withdrew from an editable role stays withdrawn, whatever
    // was seeded above.
    crate::rbac::withdrawn_rights::apply_at_start(db).await?;

    // Purchase approval limits fail closed: the Administrator's visible, editable unlimited limit
    // (once per document type, never re-created) keeps the plant from being locked out; every
    // other limit is left for the administrator to set.
    crate::inventory::approvals::seed_administrator_unlimited_limits(db).await?;

    tracing::info!("seeder::system_roles_seeded");
    Ok(())
}

// ── RBAC seeder helpers ───────────────────────────────────────────────────

/// `system_config` key prefix of the baseline permissions the seeder has given an editable role on
/// this PC (value: a JSON array of permission names). Local to this PC, never synchronised.
pub const SEEDED_ROLE_PERMISSIONS_KEY_PREFIX: &str = "seeded_role_permissions:";

/// Names of the system permissions, without `excluded`.
async fn system_permission_names(db: &impl ConnectionTrait, excluded: &[&str]) -> AppResult<Vec<String>> {
    let rows = db
        .query_all(Statement::from_string(
            DbBackend::Sqlite,
            "SELECT name FROM permissions WHERE is_system = 1 ORDER BY name".to_string(),
        ))
        .await?;
    let mut names = Vec::with_capacity(rows.len());
    for row in rows {
        let name: String = row.try_get("", "name")?;
        if !excluded.contains(&name.as_str()) {
            names.push(name);
        }
    }
    Ok(names)
}

/// Gives the role named `role_name` its baseline `permissions`.
/// - A locked role (`is_system = 1`: its permissions cannot be edited, `update_role`) gets every
///   missing one, at every run.
/// - An editable role gets each one once only: the names already given on this PC are kept under
///   [`SEEDED_ROLE_PERMISSIONS_KEY_PREFIX`] + the role's sync identity, so a permission an
///   administrator removed (here or on another PC) is never given back, while a permission new to
///   the baseline still reaches the role. The first run on a PC that has no record yet gives the
///   whole baseline, as every start of earlier versions did.
async fn grant_baseline(
    db: &impl ConnectionTrait,
    role_name: &str,
    permissions: &[String],
    now: &str,
) -> AppResult<()> {
    let Some(role) = db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT id, is_system, COALESCE(entity_sync_id, '') AS sync_id FROM roles
              WHERE name = ? AND deleted_at IS NULL",
            [role_name.into()],
        ))
        .await?
    else {
        return Ok(());
    };
    let role_id: i32 = role.try_get("", "id")?;
    let locked = role.try_get::<i32>("", "is_system")? == 1;
    let sync_id: String = role.try_get("", "sync_id")?;
    let key = format!(
        "{SEEDED_ROLE_PERMISSIONS_KEY_PREFIX}{}",
        if sync_id.is_empty() {
            format!("id:{role_id}")
        } else {
            sync_id
        }
    );

    let mut given: std::collections::BTreeSet<String> = if locked {
        std::collections::BTreeSet::new()
    } else {
        db.query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT value FROM system_config WHERE key = ?",
            [key.clone().into()],
        ))
        .await?
        .map(|r| r.try_get::<String>("", "value"))
        .transpose()?
        .and_then(|raw| {
            // An unreadable record counts as none: the baseline is given again, as before it existed.
            serde_json::from_str(&raw)
                .inspect_err(|e| tracing::warn!(key = %key, error = %e, "seeder::seeded_role_permissions_unreadable"))
                .ok()
        })
        .unwrap_or_default()
    };

    let mut changed = false;
    for permission in permissions {
        if given.contains(permission) {
            continue;
        }
        db.execute(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            r"INSERT OR IGNORE INTO role_permissions (role_id, permission_id, granted_at)
               SELECT ?, id, ? FROM permissions WHERE name = ?",
            [role_id.into(), now.into(), permission.clone().into()],
        ))
        .await?;
        if !locked {
            given.insert(permission.clone());
            changed = true;
        }
    }
    if changed {
        let value = serde_json::to_string(&given).map_err(|e| AppError::Internal(anyhow::anyhow!("{key}: {e}")))?;
        db.execute(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "INSERT INTO system_config (key, value, updated_at) VALUES (?, ?, ?)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
            [key.into(), value.into(), now.into()],
        ))
        .await?;
    }
    Ok(())
}

/// Idempotent backfill: Administrator/Superadmin must hold ram.analyze (added post-seed in some DBs).
async fn ensure_admin_ram_permissions(db: &impl ConnectionTrait) -> AppResult<()> {
    for perm in [
        crate::rbac::permissions::RAM_ANALYZE,
        crate::rbac::permissions::RAM_MANAGE,
        crate::rbac::permissions::RAM_EXPORT,
    ] {
        db.execute(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            r"INSERT OR IGNORE INTO role_permissions (role_id, permission_id, granted_at)
             SELECT r.id, p.id, strftime('%Y-%m-%dT%H:%M:%SZ','now')
             FROM roles r
             CROSS JOIN permissions p
             WHERE r.deleted_at IS NULL
               AND r.name IN ('Administrator', 'Superadmin')
               AND p.name = ?",
            [perm.into()],
        ))
        .await?;
    }
    Ok(())
}

// ── Helper: built-in admin account (dev builds only) ─────────────────────────────

/// The built-in "admin" account: seeded only when the build profile says so
/// ([`BuildProfile::seeds_builtin_admin`]). The seeding code and the dev password are compiled only
/// with `debug_assertions`, so a release binary contains neither.
async fn seed_builtin_admin(db: &impl ConnectionTrait, profile: BuildProfile) -> AppResult<()> {
    if !profile.seeds_builtin_admin() {
        tracing::info!("seeder::builtin_admin not seeded (release build): first start creates the first administrator");
        return Ok(());
    }
    #[cfg(debug_assertions)]
    seed_dev_admin_account(db).await?;
    #[cfg(not(debug_assertions))]
    {
        let _ = db;
    }
    Ok(())
}

/// Dev account "admin" (`auth::builtin_admin::DEV_ADMIN_PASSWORD`, forced change at first sign-in).
/// Skips an existing account (any state): never overwrites it or its password, never brings back
/// one that was disabled or deleted.
#[cfg(debug_assertions)]
async fn seed_dev_admin_account(db: &impl ConnectionTrait) -> AppResult<()> {
    use crate::auth::password::hash_password;

    let existing = db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT id FROM user_accounts WHERE username = ?",
            ["admin".into()],
        ))
        .await?;

    if existing.is_some() {
        tracing::debug!("seeder::admin_account already exists, ensuring role assignment");
        db.execute(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "UPDATE user_accounts SET is_admin = 1 WHERE username = 'admin' AND is_active = 1",
            [],
        ))
        .await?;
        // Even if the admin exists, ensure the Administrator role is assigned
        ensure_admin_role_assignment(db).await?;
        return Ok(());
    }

    let password_hash = hash_password(crate::auth::builtin_admin::DEV_ADMIN_PASSWORD)?;

    let now = Utc::now().to_rfc3339();
    // Every device seeds this account: identity from the username (`sync::seeded_identity`).
    let entity_sync_id = crate::sync::identity::seeded_entity_sync_id("user_accounts", "admin");

    db.execute(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        r"INSERT OR IGNORE INTO user_accounts
               (entity_sync_id, username, display_name, identity_mode, password_hash,
                is_active, is_admin, force_password_change,
                failed_login_attempts, created_at, updated_at, row_version)
           VALUES (?, ?, ?, ?, ?, 1, 1, 1, 0, ?, ?, 1)",
        [
            entity_sync_id.into(),
            "admin".into(),
            "Administrateur Maintafox".into(),
            "local".into(),
            password_hash.into(),
            now.clone().into(),
            now.into(),
        ],
    ))
    .await?;

    // A new dev account (first start, or after a local data reset wiped the accounts) is not the
    // one this PC retired earlier: that retirement marker no longer applies.
    db.execute(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        "DELETE FROM system_config WHERE key = ?",
        [crate::auth::builtin_admin::BUILTIN_ADMIN_RETIRED_KEY.into()],
    ))
    .await?;

    tracing::info!("seeder::admin_account created (force_password_change=1)");

    // Assign the Administrator role to the newly created admin account
    ensure_admin_role_assignment(db).await?;

    Ok(())
}

/// Ensures the admin user has the Administrator role assigned via user_scope_assignments.
/// Idempotent — uses INSERT OR IGNORE.
#[cfg(debug_assertions)]
async fn ensure_admin_role_assignment(db: &impl ConnectionTrait) -> AppResult<()> {
    let now = Utc::now().to_rfc3339();
    // Every device seeds this assignment (`sync::seeded_identity`).
    let entity_sync_id =
        crate::sync::identity::seeded_entity_sync_id("user_scope_assignments", "admin:Administrator:tenant");

    // Resolve user_id for 'admin' and role_id for 'Administrator'
    let result = db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            r"SELECT u.id AS user_id, r.id AS role_id
               FROM user_accounts u, roles r
               WHERE u.username = 'admin'
                 AND r.name = 'Administrator'
                 AND r.deleted_at IS NULL",
            [],
        ))
        .await?;

    if let Some(row) = result {
        let user_id: i32 = row.try_get("", "user_id").unwrap_or(0);
        let role_id: i32 = row.try_get("", "role_id").unwrap_or(0);
        if user_id > 0 && role_id > 0 {
            db.execute(Statement::from_sql_and_values(
                DbBackend::Sqlite,
                r"INSERT OR IGNORE INTO user_scope_assignments
                       (entity_sync_id, user_id, role_id, scope_type, scope_reference,
                        valid_from, valid_to, assigned_by_id, notes, created_at, updated_at, row_version)
                   VALUES (?, ?, ?, 'tenant', NULL, NULL, NULL, NULL, 'System seeder', ?, ?, 1)",
                [
                    entity_sync_id.into(),
                    user_id.into(),
                    role_id.into(),
                    now.clone().into(),
                    now.into(),
                ],
            ))
            .await?;
            tracing::info!(
                "seeder::admin_role_assignment ensured (user_id={}, role_id={})",
                user_id,
                role_id
            );
        }
    }

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn seed_schema_version_is_positive() {
        assert!(
            SEED_SCHEMA_VERSION > 0,
            "Seed schema version must be a positive integer"
        );
    }

    /// Permissions of a later version (and links lost on an older database) reach the
    /// administrator roles at the next start: the seed runs on every start and is idempotent.
    #[tokio::test]
    async fn administrator_roles_hold_every_catalog_permission_after_each_start() {
        let db = crate::db::test_db::seeded().await;
        let probe = crate::rbac::permissions::CATALOG[0].name;
        db.execute(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "UPDATE permissions SET is_system = 0 WHERE name = ?",
            [probe.into()],
        ))
        .await
        .unwrap();
        db.execute(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "DELETE FROM role_permissions WHERE permission_id = (SELECT id FROM permissions WHERE name = ?)",
            [probe.into()],
        ))
        .await
        .unwrap();

        seed_system_data(&db).await.expect("seed again");

        for role in ["Administrator", "Superadmin"] {
            let missing = db
                .query_one(Statement::from_sql_and_values(
                    DbBackend::Sqlite,
                    "SELECT COUNT(*) AS n FROM permissions p \
                      WHERE p.is_system = 1 AND NOT EXISTS ( \
                        SELECT 1 FROM role_permissions rp JOIN roles r ON r.id = rp.role_id \
                         WHERE rp.permission_id = p.id AND r.name = ? AND r.deleted_at IS NULL)",
                    [role.into()],
                ))
                .await
                .unwrap()
                .and_then(|r| r.try_get::<i64>("", "n").ok())
                .unwrap();
            assert_eq!(missing, 0, "{role} misses system permissions");
        }
        let catalog_names = crate::rbac::permissions::CATALOG.len() as i64;
        let system = db
            .query_one(Statement::from_string(
                DbBackend::Sqlite,
                "SELECT COUNT(*) AS n FROM permissions WHERE is_system = 1".to_string(),
            ))
            .await
            .unwrap()
            .and_then(|r| r.try_get::<i64>("", "n").ok())
            .unwrap();
        assert!(
            system >= catalog_names,
            "every catalog permission is a system permission"
        );
    }

    async fn role_holds(db: &impl ConnectionTrait, role: &str, permission: &str) -> bool {
        db.query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT 1 AS c FROM role_permissions rp JOIN roles r ON r.id = rp.role_id \
               JOIN permissions p ON p.id = rp.permission_id \
              WHERE r.name = ? AND r.deleted_at IS NULL AND p.name = ?",
            [role.into(), permission.into()],
        ))
        .await
        .unwrap()
        .is_some()
    }

    async fn remove_from_role(db: &impl ConnectionTrait, role: &str, permission: &str) {
        db.execute(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "DELETE FROM role_permissions \
              WHERE role_id = (SELECT id FROM roles WHERE name = ? AND deleted_at IS NULL) \
                AND permission_id = (SELECT id FROM permissions WHERE name = ?)",
            [role.into(), permission.into()],
        ))
        .await
        .unwrap();
    }

    /// A permission an administrator removed from an editable baseline role stays removed at the
    /// next start (and after a repair, which runs the same seed); a locked role gets its baseline
    /// back; a permission new to an editable role's baseline still reaches it.
    #[tokio::test]
    async fn an_editable_role_keeps_a_permission_removed_by_an_administrator() {
        let db = crate::db::test_db::seeded().await;
        let probe = crate::rbac::permissions::OPERATOR_PERMISSIONS
            .iter()
            .copied()
            .find(|p| p.ends_with(".view"))
            .expect("a view permission");
        assert!(role_holds(&db, "Operator", probe).await, "baseline given");
        assert!(role_holds(&db, "Readonly", probe).await, "baseline given");

        remove_from_role(&db, "Operator", probe).await;
        remove_from_role(&db, "Readonly", probe).await;
        seed_system_data(&db).await.expect("seed again");

        assert!(
            !role_holds(&db, "Operator", probe).await,
            "removal kept (editable role)"
        );
        assert!(role_holds(&db, "Readonly", probe).await, "locked role restored");

        // The same permission new to the Operator baseline (not yet given on this PC).
        let key = format!(
            "{SEEDED_ROLE_PERMISSIONS_KEY_PREFIX}{}",
            crate::sync::identity::seeded_entity_sync_id("roles", "Operator")
        );
        let raw: String = db
            .query_one(Statement::from_sql_and_values(
                DbBackend::Sqlite,
                "SELECT value FROM system_config WHERE key = ?",
                [key.clone().into()],
            ))
            .await
            .unwrap()
            .expect("record")
            .try_get("", "value")
            .unwrap();
        let mut given: std::collections::BTreeSet<String> = serde_json::from_str(&raw).unwrap();
        assert!(given.remove(probe));
        db.execute(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "UPDATE system_config SET value = ? WHERE key = ?",
            [serde_json::to_string(&given).unwrap().into(), key.into()],
        ))
        .await
        .unwrap();
        seed_system_data(&db).await.expect("seed again");
        assert!(
            role_holds(&db, "Operator", probe).await,
            "new baseline permission given"
        );
    }

    #[test]
    fn default_settings_count_is_expected() {
        assert_eq!(
            crate::settings::catalog::SETTINGS_CATALOG.len(),
            // +locale.currency_code, +ram.fmeca_rpn_critical_threshold, +wo.reopen_window_days,
            // +ram.fmeca_rating_scales, +locale.fiscal_year_start_month,
            // +inventory.count_critical_variance, +inventory.reconciliation_drift_break (migration 232),
            // -inventory.count_critical_variance, +inventory.count_four_eyes_value_threshold,
            // +inventory.count_four_eyes_percent_threshold (migration 259, not seeded),
            // +backup.external_dir (L7-03), +5 permit gas-test limits (L4-04, migration 290),
            // +permit.gas_test_validity_hours (L4-04 review, CMMS Advisor 2026-11-11),
            // +reliability.repeat_failure_count, +reliability.repeat_failure_window_days (L2-09),
            // +company.logo
            33,
            "Default settings count changed; update migration and verification checks"
        );
    }
}
