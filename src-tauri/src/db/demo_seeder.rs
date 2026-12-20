//! Demo / development seed data.
//!
//! Inserts a complete organisational tree, equipment catalogue, and
//! intervention requests so that the desktop UI is usable out-of-the-box
//! without manual data entry.
//!
//! **Idempotent** — skips if demo data already exists (checks a sentinel row).
//!
//! When a product license activation is complete, all entry points no-op so
//! demo rows never mix with a licensed tenant. Dev startup only runs these
//! seeders when `MAINTAFOX_SEED_DEMO=1` and activation is not complete.

use crate::errors::{AppError, AppResult};
use crate::reference::audience::DomainAudience;
use crate::reference::governance::derive_category_for_persist;
use chrono::Utc;
use sea_orm::{ConnectionTrait, DatabaseConnection, DbBackend, Statement};
use uuid::Uuid;

/// When true, no demo rows may be inserted — licensed activation means this DB is tenant-scoped.
async fn skip_demo_seeding_for_license_isolation(db: &DatabaseConnection) -> AppResult<bool> {
    if crate::commands::product_license::is_product_activation_complete(db).await? {
        tracing::info!(
            target: "demo_seeder",
            "demo seed skipped: product license activation is active (tenant data isolation)"
        );
        return Ok(true);
    }
    Ok(false)
}

/// Entry point — call from a Tauri command or startup hook.
pub async fn seed_demo_data(db: &DatabaseConnection) -> AppResult<()> {
    if skip_demo_seeding_for_license_isolation(db).await? {
        return Ok(());
    }
    // Guard: skip if demo data already seeded.
    let sentinel = db
        .query_one(Statement::from_string(
            DbBackend::Sqlite,
            "SELECT id FROM org_nodes WHERE code = 'DEMO-SITE' LIMIT 1".to_string(),
        ))
        .await?;
    if sentinel.is_some() {
        tracing::info!("demo_seeder: demo data already present — skipping");
        return Ok(());
    }

    tracing::info!("demo_seeder: inserting demo data …");
    let now = Utc::now().to_rfc3339();

    // ── 1. Org structure model (required for org_node_types) ──────────
    let model_sync = Uuid::new_v4().to_string();
    let inserted = db
        .execute(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            r"INSERT INTO org_structure_models
            (entity_sync_id, version_number, status, description, activated_at, created_at, updated_at)
          VALUES (?, 1, 'active', 'Modèle démo', ?, ?, ?)",
            [
                model_sync.clone().into(),
                now.clone().into(),
                now.clone().into(),
                now.clone().into(),
            ],
        ))
        .await?;

    let model_id = crate::db::inserted_id(&inserted)?;

    // ── 2. Org node types ─────────────────────────────────────────────
    let types = [
        ("SITE", "Site industriel", 1, 0, 1),
        ("ZONE", "Zone de production", 0, 1, 0),
        ("BUILDING", "Bâtiment", 0, 0, 0),
        ("LINE", "Ligne de production", 1, 1, 0),
    ];
    let mut type_ids: Vec<i64> = Vec::new();
    for (code, label, can_host, can_own, is_root) in &types {
        let inserted = db.execute(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            r"INSERT INTO org_node_types
                (entity_sync_id, structure_model_id, code, label, can_host_assets, can_own_work, is_root_type, created_at, updated_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
            [
                Uuid::new_v4().to_string().into(),
                model_id.into(),
                (*code).into(),
                (*label).into(),
                (*can_host).into(),
                (*can_own).into(),
                (*is_root).into(),
                now.clone().into(),
                now.clone().into(),
            ],
        ))
        .await?;
        type_ids.push(crate::db::inserted_id(&inserted)?);
    }

    // ── 3. Org nodes (site → zones → buildings → lines) ──────────────
    // Root site
    let site_id = insert_org_node(
        db,
        model_id,
        "DEMO-SITE",
        "Site Casablanca",
        type_ids[0],
        None,
        "/",
        0,
        &now,
    )
    .await?;

    // Zones
    let zone_prod = insert_org_node(
        db,
        model_id,
        "ZONE-PROD",
        "Zone Production",
        type_ids[1],
        Some(site_id),
        &format!("/{site_id}/"),
        1,
        &now,
    )
    .await?;
    let zone_util = insert_org_node(
        db,
        model_id,
        "ZONE-UTIL",
        "Zone Utilités",
        type_ids[1],
        Some(site_id),
        &format!("/{site_id}/"),
        1,
        &now,
    )
    .await?;

    // Buildings
    let bat_a = insert_org_node(
        db,
        model_id,
        "BAT-A",
        "Bâtiment A – Production",
        type_ids[2],
        Some(zone_prod),
        &format!("/{site_id}/{zone_prod}/"),
        2,
        &now,
    )
    .await?;
    let _bat_b = insert_org_node(
        db,
        model_id,
        "BAT-B",
        "Bâtiment B – Conditionnement",
        type_ids[2],
        Some(zone_prod),
        &format!("/{site_id}/{zone_prod}/"),
        2,
        &now,
    )
    .await?;
    let bat_util = insert_org_node(
        db,
        model_id,
        "BAT-UTIL",
        "Bâtiment Utilités",
        type_ids[2],
        Some(zone_util),
        &format!("/{site_id}/{zone_util}/"),
        2,
        &now,
    )
    .await?;

    // Lines
    let line_1 = insert_org_node(
        db,
        model_id,
        "LIGNE-01",
        "Ligne 1 – Embouteillage",
        type_ids[3],
        Some(bat_a),
        &format!("/{site_id}/{zone_prod}/{bat_a}/"),
        3,
        &now,
    )
    .await?;
    let line_2 = insert_org_node(
        db,
        model_id,
        "LIGNE-02",
        "Ligne 2 – Mélange",
        type_ids[3],
        Some(bat_a),
        &format!("/{site_id}/{zone_prod}/{bat_a}/"),
        3,
        &now,
    )
    .await?;
    let _line_util = insert_org_node(
        db,
        model_id,
        "LIGNE-UTIL",
        "Circuit eau glacée",
        type_ids[3],
        Some(bat_util),
        &format!("/{site_id}/{zone_util}/{bat_util}/"),
        3,
        &now,
    )
    .await?;

    // ── 4. Equipment classes ──────────────────────────────────────────
    let cls_pump = insert_eq_class(db, "POMPE", "Pompes", None, "class", &now).await?;
    let cls_motor = insert_eq_class(db, "MOTEUR", "Moteurs", None, "class", &now).await?;
    let cls_conv = insert_eq_class(db, "CONVOYEUR", "Convoyeurs", None, "class", &now).await?;
    let cls_comp = insert_eq_class(db, "COMPRESSEUR", "Compresseurs", None, "class", &now).await?;
    let cls_valve = insert_eq_class(db, "VANNE", "Vannes industrielles", None, "class", &now).await?;

    // Sub-classes (families)
    let _fam_centri = insert_eq_class(db, "POMPE-CENT", "Pompe centrifuge", Some(cls_pump), "family", &now).await?;
    let _fam_gear = insert_eq_class(db, "POMPE-ENG", "Pompe à engrenage", Some(cls_pump), "family", &now).await?;

    // ── 5. Equipment items ────────────────────────────────────────────
    let eq_data: &[(&str, &str, Option<i64>, i64, &str)] = &[
        (
            "POMPE-001",
            "Pompe centrifuge alimentation chaudière",
            Some(cls_pump),
            line_1,
            "Grundfos",
        ),
        (
            "POMPE-002",
            "Pompe doseuse produit chimique",
            Some(cls_pump),
            line_2,
            "Grundfos",
        ),
        (
            "MOT-001",
            "Moteur principal convoyeur L1",
            Some(cls_motor),
            line_1,
            "ABB",
        ),
        (
            "MOT-002",
            "Moteur agitateur cuve T2",
            Some(cls_motor),
            line_2,
            "Siemens",
        ),
        (
            "CONV-001",
            "Convoyeur à bande entrée ligne 1",
            Some(cls_conv),
            line_1,
            "FlexLink",
        ),
        (
            "CONV-002",
            "Convoyeur à rouleaux sortie L2",
            Some(cls_conv),
            line_2,
            "Hytrol",
        ),
        (
            "COMP-001",
            "Compresseur air comprimé bâtiment A",
            Some(cls_comp),
            bat_a,
            "Atlas Copco",
        ),
        (
            "COMP-002",
            "Compresseur réfrigérant",
            Some(cls_comp),
            bat_util,
            "Bitzer",
        ),
        (
            "VAN-001",
            "Vanne de régulation vapeur",
            Some(cls_valve),
            line_1,
            "Fisher",
        ),
        (
            "VAN-002",
            "Vanne papillon circuit eau",
            Some(cls_valve),
            bat_util,
            "Butterfly",
        ),
        (
            "POMPE-003",
            "Pompe circulation eau glacée",
            Some(cls_pump),
            bat_util,
            "Wilo",
        ),
        ("MOT-003", "Moteur pompe surpression", Some(cls_motor), bat_util, "WEG"),
    ];

    let mut eq_ids: Vec<i64> = Vec::new();
    for (code, name, class_id, node_id, mfr) in eq_data {
        let eid = insert_equipment(db, code, name, *class_id, *node_id, mfr, &now).await?;
        eq_ids.push(eid);
    }

    // ── 6. Get the admin user id (submitter) ──────────────────────────
    let admin_row = db
        .query_one(Statement::from_string(
            DbBackend::Sqlite,
            "SELECT id FROM user_accounts WHERE username = 'admin' LIMIT 1".to_string(),
        ))
        .await?;
    let admin_id: i64 = admin_row
        .map(|r| {
            use sea_orm::TryGetable;
            i64::try_get(&r, "", "id").unwrap_or(1)
        })
        .unwrap_or(1);

    // ── 7. Intervention requests ──────────────────────────────────────
    let di_data: &[(&str, &str, usize, i64, &str, &str, &str, bool)] = &[
        // (title, description, eq_index, org_node, urgency, origin, status, safety)
        (
            "Vibration anormale pompe P-001",
            "Vibrations détectées sur palier côté accouplement. Amplitude 8mm/s dépassant le seuil ISO 10816.",
            0,
            line_1,
            "high",
            "operator",
            "submitted",
            false,
        ),
        (
            "Fuite huile réducteur moteur M-001",
            "Fuite d'huile visible au niveau du joint SPI côté ventilateur. Tache au sol ~30cm diamètre.",
            2,
            line_1,
            "normal",
            "technician",
            "in_review",
            false,
        ),
        (
            "Bande convoyeur décentrée CONV-001",
            "La bande du convoyeur a tendance à dériver vers la droite. Risque de détérioration bord de bande.",
            4,
            line_1,
            "high",
            "operator",
            "awaiting_approval",
            false,
        ),
        (
            "Alarme surpression compresseur COMP-001",
            "Alarme surpression répétée 3 fois ce matin. Soupape de sécurité s'est déclenchée une fois.",
            6,
            bat_a,
            "emergency",
            "operator",
            "approved",
            true,
        ),
        (
            "Roulement bruyant moteur agitateur M-002",
            "Bruit de roulement type grincement sur moteur agitateur cuve T2. Détecté lors de la ronde hebdomadaire.",
            3,
            line_2,
            "normal",
            "inspection",
            "submitted",
            false,
        ),
        (
            "Vanne VAN-001 fuit en position fermée",
            "La vanne de régulation vapeur ne ferme plus complètement. Passage de vapeur détecté en aval.",
            8,
            line_1,
            "high",
            "technician",
            "in_review",
            true,
        ),
        (
            "Pompe doseuse P-002 débit irrégulier",
            "Le débit de la pompe doseuse oscille entre 30% et 80% de la consigne. Impact sur la qualité produit.",
            1,
            line_2,
            "emergency",
            "quality",
            "approved",
            false,
        ),
        (
            "Convoyeur CONV-002 moteur en surcharge",
            "Courant moteur supérieur à 120% nominal depuis hier. Risque de déclenchement thermique.",
            5,
            line_2,
            "high",
            "operator",
            "submitted",
            false,
        ),
        (
            "Compresseur COMP-002 niveau huile bas",
            "Niveau huile compresseur réfrigérant sous le minimum. À compléter avant prochaine mise en route.",
            7,
            bat_util,
            "low",
            "inspection",
            "awaiting_approval",
            false,
        ),
        (
            "Pompe eau glacée P-003 cavitation",
            "Bruit de cavitation détecté à la mise en route. Pression d'aspiration insuffisante ?",
            10,
            bat_util,
            "normal",
            "technician",
            "submitted",
            false,
        ),
        (
            "Moteur surpression M-003 échauffement",
            "Température carter moteur 95°C relevée par caméra thermique. Normal < 70°C.",
            11,
            bat_util,
            "high",
            "inspection",
            "in_review",
            false,
        ),
        (
            "Remplacement joint pompe P-001 (planifié)",
            "Suite DI vibrations : le joint mécanique doit être remplacé lors de l'arrêt programmé.",
            0,
            line_1,
            "normal",
            "pm",
            "deferred",
            false,
        ),
    ];

    for (i, (title, desc, eq_idx, org_id, urgency, origin, status, safety)) in di_data.iter().enumerate() {
        let code = format!("DI-{:04}", i + 1);
        let submitted_offset = format!("2026-03-{:02}T08:00:00+00:00", (i % 28) + 1);
        insert_di(
            db,
            &code,
            title,
            desc,
            eq_ids[*eq_idx],
            *org_id,
            admin_id,
            urgency,
            origin,
            status,
            *safety,
            &submitted_offset,
            &now,
        )
        .await?;
    }

    tracing::info!(
        "demo_seeder: complete — {} org nodes, {} equipment, {} DIs inserted",
        8,
        eq_data.len(),
        di_data.len()
    );

    // Seed reference domain governance demo data (separate sentinel)
    seed_reference_demo_data(db).await?;

    // Seed a limited test user for permission testing
    seed_test_viewer_user(db).await?;

    // Seed technicien user for lockout testing
    seed_technicien_user(db).await?;

    Ok(())
}

// ═════════════════════════════════════════════════════════════════════════════
// Reference domain demo data
// ═════════════════════════════════════════════════════════════════════════════

/// Seeds reference domains, sets, and values for the governance UI demo.
/// Uses its own sentinel so it can run even when org/equipment demo data
/// was already present from a previous startup.
pub async fn seed_reference_demo_data(db: &DatabaseConnection) -> AppResult<()> {
    if skip_demo_seeding_for_license_isolation(db).await? {
        return Ok(());
    }
    let sentinel = db
        .query_one(Statement::from_string(
            DbBackend::Sqlite,
            "SELECT id FROM reference_domains WHERE code = 'EQUIPMENT.FAMILY' LIMIT 1".to_string(),
        ))
        .await?;
    if sentinel.is_some() {
        tracing::info!("demo_seeder: reference demo data already present — skipping");
        return Ok(());
    }

    tracing::info!("demo_seeder: inserting reference domain demo data …");
    let now = Utc::now().to_rfc3339();

    // ── Reference domains ─────────────────────────────────────────────
    // (code, name, structure, governance level, extendable, audience). EQUIPMENT.STATUS is a
    // Maintafox list (its codes drive decommissioning); the rest are the company's own lists.
    let domains: &[(&str, &str, &str, &str, bool, DomainAudience)] = &[
        (
            "EQUIPMENT.FAMILY",
            "Familles d'équipements",
            "hierarchical",
            "tenant_managed",
            true,
            DomainAudience::Company,
        ),
        (
            "EQUIPMENT.CLASS",
            "Classes d'équipements",
            "flat",
            "system_seeded",
            false,
            DomainAudience::Company,
        ),
        (
            "EQUIPMENT.STATUS",
            "Statuts équipement",
            "flat",
            "system_seeded",
            false,
            DomainAudience::System,
        ),
        (
            "WORK.PRIORITY",
            "Priorités ordre de travail",
            "flat",
            "protected_analytical",
            false,
            DomainAudience::Company,
        ),
        (
            "WORK.FAILURE_MODES",
            "Modes de défaillance",
            "hierarchical",
            "system_seeded",
            false,
            DomainAudience::Company,
        ),
        (
            "ORG.POSITIONS",
            "Postes organisationnels",
            "flat",
            "tenant_managed",
            true,
            DomainAudience::Company,
        ),
        (
            "ORG.SCHEDULE_CLASS",
            "Classes horaires",
            "flat",
            "tenant_managed",
            true,
            DomainAudience::Company,
        ),
        (
            "PERSONNEL.SKILLS",
            "Compétences techniques",
            "hierarchical",
            "tenant_managed",
            true,
            DomainAudience::Company,
        ),
        (
            "PERSONNEL.CERTIFICATIONS",
            "Certifications et habilitations",
            "flat",
            "tenant_managed",
            true,
            DomainAudience::Company,
        ),
    ];

    let mut domain_ids: Vec<(i64, &str)> = Vec::new();
    for (code, name, structure, governance, extendable, audience) in domains {
        let category = derive_category_for_persist(code, governance);
        let inserted = db
            .execute(Statement::from_sql_and_values(
                DbBackend::Sqlite,
                r"INSERT INTO reference_domains
                (code, name, structure_type, governance_level, governance_category, audience, is_extendable,
                 created_at, updated_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                [
                    (*code).into(),
                    (*name).into(),
                    (*structure).into(),
                    (*governance).into(),
                    category.as_str().into(),
                    audience.as_str().into(),
                    (*extendable as i32).into(),
                    now.clone().into(),
                    now.clone().into(),
                ],
            ))
            .await?;
        let id = crate::db::inserted_id(&inserted)?;
        domain_ids.push((id, *code));
    }

    // ── Reference sets (each domain gets one published set + some get a draft) ──
    for (domain_id, code) in &domain_ids {
        // Published set v1
        let inserted = db
            .execute(Statement::from_sql_and_values(
                DbBackend::Sqlite,
                r"INSERT INTO reference_sets
                (domain_id, version_no, status, effective_from, created_by_id, created_at, published_at)
              VALUES (?, 1, 'published', ?, 1, ?, ?)",
                [
                    (*domain_id).into(),
                    now.clone().into(),
                    now.clone().into(),
                    now.clone().into(),
                ],
            ))
            .await?;
        let set_id = crate::db::inserted_id(&inserted)?;

        // Seed values for key domains
        match *code {
            "EQUIPMENT.FAMILY" => {
                seed_ref_values(
                    db,
                    set_id,
                    code,
                    &[
                        ("POMPES", "Pompes", None, 1, None),
                        ("MOTEURS", "Moteurs électriques", None, 2, None),
                        ("CONVOYEURS", "Convoyeurs", None, 3, None),
                        ("COMPRESSEURS", "Compresseurs", None, 4, None),
                        ("VANNES", "Vannes industrielles", None, 5, None),
                        ("INSTRUMENTS", "Instrumentation", None, 6, None),
                    ],
                    &now,
                )
                .await?;
                // Add some child values for hierarchical demo
                let parent = get_ref_value_id(db, set_id, "POMPES").await?;
                seed_ref_values(
                    db,
                    set_id,
                    code,
                    &[
                        ("POMPES.CENTRIFUGES", "Pompes centrifuges", Some(parent), 1, None),
                        ("POMPES.ENGRENAGES", "Pompes à engrenages", Some(parent), 2, None),
                        ("POMPES.DOSEUSES", "Pompes doseuses", Some(parent), 3, None),
                    ],
                    &now,
                )
                .await?;
            }
            "EQUIPMENT.CLASS" => {
                seed_ref_values(
                    db,
                    set_id,
                    code,
                    &[
                        ("ROTATING", "Machines tournantes", None, 1, None),
                        ("STATIC", "Équipements statiques", None, 2, None),
                        ("ELECTRICAL", "Équipements électriques", None, 3, None),
                        ("PIPING", "Tuyauterie et robinetterie", None, 4, None),
                    ],
                    &now,
                )
                .await?;
            }
            "EQUIPMENT.STATUS" => {
                seed_ref_values(
                    db,
                    set_id,
                    code,
                    &[
                        ("IN_SERVICE", "En service", None, 1, Some("#198754")),
                        ("OUT_OF_SERVICE", "Hors service", None, 2, Some("#dc3545")),
                        ("STANDBY", "En attente", None, 3, Some("#ffc107")),
                        ("DECOMMISSIONED", "Déclassé", None, 4, Some("#6c757d")),
                    ],
                    &now,
                )
                .await?;
            }
            "WORK.PRIORITY" => {
                seed_ref_values(
                    db,
                    set_id,
                    code,
                    &[
                        ("P1_CRITICAL", "P1 – Critique", None, 1, Some("#dc3545")),
                        ("P2_HIGH", "P2 – Haute", None, 2, Some("#fd7e14")),
                        ("P3_MEDIUM", "P3 – Moyenne", None, 3, Some("#ffc107")),
                        ("P4_LOW", "P4 – Basse", None, 4, Some("#198754")),
                    ],
                    &now,
                )
                .await?;
            }
            "WORK.FAILURE_MODES" => {
                seed_ref_values(
                    db,
                    set_id,
                    code,
                    &[
                        ("MECHANICAL", "Défaillance mécanique", None, 1, None),
                        ("ELECTRICAL", "Défaillance électrique", None, 2, None),
                        ("PROCESS", "Défaillance processus", None, 3, None),
                        ("INSTRUMENT", "Défaillance instrumentation", None, 4, None),
                    ],
                    &now,
                )
                .await?;
                // Hierarchical children
                let mech = get_ref_value_id(db, set_id, "MECHANICAL").await?;
                seed_ref_values(
                    db,
                    set_id,
                    code,
                    &[
                        ("MECH.BEARING", "Roulement défectueux", Some(mech), 1, None),
                        ("MECH.VIBRATION", "Vibration excessive", Some(mech), 2, None),
                        ("MECH.SEAL", "Fuite joint mécanique", Some(mech), 3, None),
                    ],
                    &now,
                )
                .await?;
            }
            "PERSONNEL.SKILLS" => {
                seed_ref_values(
                    db,
                    set_id,
                    code,
                    &[
                        ("MECH_GENERAL", "Mécanique générale", None, 1, None),
                        ("ELEC_INDUSTRIAL", "Électricité industrielle", None, 2, None),
                        ("INSTRUMENTATION", "Instrumentation", None, 3, None),
                        ("WELDING", "Soudure", None, 4, None),
                        ("HYDRAULICS", "Hydraulique", None, 5, None),
                    ],
                    &now,
                )
                .await?;
            }
            "PERSONNEL.CERTIFICATIONS" => {
                seed_ref_values(
                    db,
                    set_id,
                    code,
                    &[
                        ("ELEC_HAB", "Habilitation électrique", None, 1, None),
                        ("HEIGHT_CERT", "Travail en hauteur", None, 2, None),
                        ("CONFINED", "Espace confiné", None, 3, None),
                        ("HOT_WORK", "Permis feu / travaux chauds", None, 4, None),
                    ],
                    &now,
                )
                .await?;
            }
            "ORG.SCHEDULE_CLASS" => {
                // Prefer integrity guard for weekday details; seed identity row here for demo.
                seed_ref_values(
                    db,
                    set_id,
                    code,
                    &[
                        ("DAY_SHIFT", "Journée normale", None, 1, None),
                        ("NIGHT_SHIFT", "Équipe de nuit", None, 2, None),
                        ("CONTINUOUS_24", "Continuité 24h", None, 3, None),
                    ],
                    &now,
                )
                .await?;
                // Attach schedule metadata on DAY_SHIFT
                db.execute(Statement::from_sql_and_values(
                    DbBackend::Sqlite,
                    "UPDATE reference_values SET metadata_json = ?, semantic_tag = 'schedule_class' \
                     WHERE set_id = ? AND code = 'DAY_SHIFT'",
                    [
                        r#"{"shift_pattern_code":"DAY_SHIFT","is_continuous":false,"nominal_hours_per_day":8.0}"#
                            .into(),
                        set_id.into(),
                    ],
                ))
                .await?;
                db.execute(Statement::from_sql_and_values(
                    DbBackend::Sqlite,
                    "UPDATE reference_values SET metadata_json = ?, semantic_tag = 'schedule_class' \
                     WHERE set_id = ? AND code = 'NIGHT_SHIFT'",
                    [
                        r#"{"shift_pattern_code":"NIGHT_SHIFT","is_continuous":false,"nominal_hours_per_day":8.0}"#
                            .into(),
                        set_id.into(),
                    ],
                ))
                .await?;
                db.execute(Statement::from_sql_and_values(
                    DbBackend::Sqlite,
                    "UPDATE reference_values SET metadata_json = ?, semantic_tag = 'schedule_class' \
                     WHERE set_id = ? AND code = 'CONTINUOUS_24'",
                    [
                        r#"{"shift_pattern_code":"CONTINUOUS_24","is_continuous":true,"nominal_hours_per_day":24.0}"#
                            .into(),
                        set_id.into(),
                    ],
                ))
                .await?;
            }
            _ => {
                // ORG.POSITIONS — minimal seed
                seed_ref_values(
                    db,
                    set_id,
                    code,
                    &[("DEFAULT", "Valeur par défaut", None, 1, None)],
                    &now,
                )
                .await?;
            }
        }

        // Add a draft v2 set for EQUIPMENT.FAMILY and WORK.PRIORITY domains
        if *code == "EQUIPMENT.FAMILY" || *code == "WORK.PRIORITY" {
            db.execute(Statement::from_sql_and_values(
                DbBackend::Sqlite,
                r"INSERT INTO reference_sets
                    (domain_id, version_no, status, created_by_id, created_at)
                  VALUES (?, 2, 'draft', 1, ?)",
                [(*domain_id).into(), now.clone().into()],
            ))
            .await?;
        }
    }

    tracing::info!("demo_seeder: reference domains seeded — {} domains", domain_ids.len());
    Ok(())
}

/// Seed reference values in bulk.
async fn seed_ref_values(
    db: &DatabaseConnection,
    set_id: i64,
    domain_code: &str,
    values: &[(&str, &str, Option<i64>, i32, Option<&str>)],
    now: &str,
) -> AppResult<()> {
    for (code, label, parent_id, sort_order, color) in values {
        db.execute(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            r"INSERT INTO reference_values
                (entity_sync_id, set_id, parent_id, code, label, sort_order, color_hex, is_active, created_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)",
            [
                crate::sync::identity::seeded_entity_sync_id("reference_values", &format!("{domain_code}:{code}"))
                    .into(),
                set_id.into(),
                parent_id.map_or(sea_orm::Value::String(None), |v| v.into()),
                (*code).into(),
                (*label).into(),
                (*sort_order).into(),
                color.map_or(sea_orm::Value::String(None), |c| c.into()),
                now.into(),
            ],
        ))
        .await?;
    }
    Ok(())
}

/// Get the id of a reference value by set_id and code.
async fn get_ref_value_id(db: &DatabaseConnection, set_id: i64, code: &str) -> AppResult<i64> {
    let row = db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT id FROM reference_values WHERE set_id = ? AND code = ? LIMIT 1",
            [set_id.into(), code.into()],
        ))
        .await?
        .ok_or_else(|| AppError::Internal(anyhow::anyhow!("ref value not found: {code}")))?;
    use sea_orm::TryGetable;
    let id = i64::try_get(&row, "", "id").map_err(|e| AppError::Internal(anyhow::anyhow!("{e:?}")))?;
    Ok(id)
}

// ═════════════════════════════════════════════════════════════════════════════
// Test user for permission verification
// ═════════════════════════════════════════════════════════════════════════════

/// Creates a test user with no role assignment (no permissions at all).
/// Used for V4 permission gate verification.
pub async fn seed_test_viewer_user(db: &DatabaseConnection) -> AppResult<()> {
    if skip_demo_seeding_for_license_isolation(db).await? {
        return Ok(());
    }
    let existing = db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT id FROM user_accounts WHERE username = ?",
            ["viewer_noref".into()],
        ))
        .await?;
    if existing.is_some() {
        tracing::info!("demo_seeder: test viewer user already exists — skipping");
        return Ok(());
    }

    let password_hash = crate::auth::password::hash_password("Test#2026!")?;
    let now = Utc::now().to_rfc3339();

    db.execute(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        r"INSERT INTO user_accounts
            (entity_sync_id, username, display_name, identity_mode, password_hash,
             is_active, is_admin, force_password_change, failed_login_attempts,
             created_at, updated_at, row_version)
          VALUES (?, ?, ?, 'local', ?, 1, 0, 0, 0, ?, ?, 1)",
        [
            Uuid::new_v4().to_string().into(),
            "viewer_noref".into(),
            "Viewer (sans référence)".into(),
            password_hash.into(),
            now.clone().into(),
            now.into(),
        ],
    ))
    .await?;

    tracing::info!("demo_seeder: test user 'viewer_noref' created (no role, no permissions)");
    Ok(())
}

/// Creates a "technicien" demo user with a basic role for lockout testing.
pub async fn seed_technicien_user(db: &DatabaseConnection) -> AppResult<()> {
    if skip_demo_seeding_for_license_isolation(db).await? {
        return Ok(());
    }
    let existing = db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT id FROM user_accounts WHERE username = ?",
            ["technicien".into()],
        ))
        .await?;
    if existing.is_some() {
        // Reset lockout counters in case of stale test state
        db.execute(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "UPDATE user_accounts SET failed_login_attempts = 0, locked_until = NULL, consecutive_lockouts = 0 WHERE username = ?",
            ["technicien".into()],
        ))
        .await?;
        tracing::info!("demo_seeder: technicien user already exists — lockout counters reset");
        return Ok(());
    }

    let password_hash = crate::auth::password::hash_password("Tech#2026!")?;
    let now = Utc::now().to_rfc3339();

    db.execute(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        r"INSERT INTO user_accounts
            (entity_sync_id, username, display_name, identity_mode, password_hash,
             is_active, is_admin, force_password_change, failed_login_attempts,
             created_at, updated_at, row_version)
          VALUES (?, ?, ?, 'local', ?, 1, 0, 0, 0, ?, ?, 1)",
        [
            Uuid::new_v4().to_string().into(),
            "technicien".into(),
            "Technicien Terrain".into(),
            password_hash.into(),
            now.clone().into(),
            now.into(),
        ],
    ))
    .await?;

    tracing::info!("demo_seeder: technicien user created (password: Tech#2026!)");
    Ok(())
}

// ═════════════════════════════════════════════════════════════════════════════
// Work order demo data
// ═════════════════════════════════════════════════════════════════════════════

/// Seeds work orders across multiple statuses so the desktop UI has realistic
/// data for every view (list, kanban, calendar, detail dialog) and for manual
/// verification of close-out / attachment panels.
///
/// Own sentinel → idempotent.
pub async fn seed_demo_work_orders(db: &DatabaseConnection) -> AppResult<()> {
    if skip_demo_seeding_for_license_isolation(db).await? {
        return Ok(());
    }
    let sentinel = db
        .query_one(Statement::from_string(
            DbBackend::Sqlite,
            "SELECT id FROM work_orders WHERE title = 'Remplacement roulement pompe P-001' LIMIT 1".to_string(),
        ))
        .await?;
    if sentinel.is_some() {
        tracing::info!("demo_seeder: work order demo data already present — skipping");
        return Ok(());
    }

    tracing::info!("demo_seeder: inserting work order demo data …");
    let now = Utc::now().to_rfc3339();

    // Helper: resolve status id by code
    async fn status_id(db: &DatabaseConnection, code: &str) -> AppResult<i64> {
        let row = db
            .query_one(Statement::from_sql_and_values(
                DbBackend::Sqlite,
                "SELECT id FROM work_order_statuses WHERE code = ?",
                [code.into()],
            ))
            .await?
            .ok_or_else(|| AppError::Internal(anyhow::anyhow!("WO status not found: {code}")))?;
        use sea_orm::TryGetable;
        i64::try_get(&row, "", "id").map_err(|e| AppError::Internal(anyhow::anyhow!("{e:?}")))
    }

    // Resolve admin
    let admin_id: i64 = db
        .query_one(Statement::from_string(
            DbBackend::Sqlite,
            "SELECT id FROM user_accounts WHERE username = 'admin' LIMIT 1".to_string(),
        ))
        .await?
        .map(|r| {
            use sea_orm::TryGetable;
            i64::try_get(&r, "", "id").unwrap_or(1)
        })
        .unwrap_or(1);

    // Resolve equipment ids (need a few for linking)
    let mut eq_ids: Vec<i64> = Vec::new();
    let eq_rows = db
        .query_all(Statement::from_string(
            DbBackend::Sqlite,
            "SELECT id FROM equipment ORDER BY id LIMIT 12".to_string(),
        ))
        .await?;
    for r in eq_rows {
        use sea_orm::TryGetable;
        eq_ids.push(i64::try_get(&r, "", "id").unwrap_or(0));
    }

    // Resolve an org node (first active one)
    let entity_id: i64 = db
        .query_one(Statement::from_string(
            DbBackend::Sqlite,
            "SELECT id FROM org_nodes WHERE code = 'DEMO-SITE' LIMIT 1".to_string(),
        ))
        .await?
        .map(|r| {
            use sea_orm::TryGetable;
            i64::try_get(&r, "", "id").unwrap_or(1)
        })
        .unwrap_or(1);

    // Pre-resolve status IDs
    // Current lifecycle codes only (`wo::statuses`); the pre-130 codes are retired rows.
    let s_draft = status_id(db, "draft").await?;
    let s_planned = status_id(db, "planning").await?;
    let s_ready = status_id(db, "ready").await?;
    let s_assigned = s_ready;
    let s_in_progress = status_id(db, "in_progress").await?;
    let s_paused = status_id(db, "on_hold").await?;
    let s_mech_complete = status_id(db, "completed").await?;
    let s_tech_verified = s_mech_complete;
    let s_closed = status_id(db, "closed").await?;

    // WO definitions:
    // (demo_key, title, description, OT type code, status_id, urgency level code, eq_index, planned_start, planned_end, duration_h)
    let wo_defs: &[(&str, &str, &str, &str, i64, &str, usize, &str, &str, f64)] = &[
        // 1. Draft — corrective
        (
            "demo_001",
            "Remplacement roulement pompe P-001",
            "Suite DI vibrations anormales. Roulement côté accouplement à remplacer. Prévoir joint mécanique en même temps.",
            "corrective", s_draft, "high", 0,
            "2026-04-15T08:00:00Z", "2026-04-15T16:00:00Z", 8.0,
        ),
        // 2. Draft — preventive
        (
            "demo_002",
            "Lubrification générale moteur MOT-001",
            "Lubrification planifiée semestrielle. Graisse EP2, points A/B/C selon fiche constructeur.",
            "preventive", s_draft, "low", 1,
            "2026-04-20T08:00:00Z", "2026-04-20T12:00:00Z", 4.0,
        ),
        // 3. Planned
        (
            "demo_003",
            "Contrôle alignement laser pompe P-002",
            "Alignement laser après intervention roulement. Tolérance constructeur ±0.05 mm.",
            "corrective", s_planned, "normal", 2,
            "2026-04-10T07:00:00Z", "2026-04-10T11:00:00Z", 4.0,
        ),
        // 4. Ready to schedule
        (
            "demo_004",
            "Remplacement courroie ventilateur VEN-001",
            "Courroie usée détectée en ronde. Remplacement préventif avant rupture.",
            "preventive", s_ready, "normal", 3,
            "2026-04-12T08:00:00Z", "2026-04-12T10:00:00Z", 2.0,
        ),
        // 5. Assigned
        (
            "demo_005",
            "Inspection visuelle réducteur RED-001",
            "Inspection visuelle et contrôle niveau huile. Signalement DI bruits anormaux.",
            "inspection", s_assigned, "normal", 4,
            "2026-04-08T08:00:00Z", "2026-04-08T12:00:00Z", 4.0,
        ),
        // 6. In progress
        (
            "demo_006",
            "Diagnostic cavitation pompe P-003",
            "Pompe en cavitation intermittente. Diagnostic en cours : NPSH, crépine, vanne aspiration.",
            "corrective", s_in_progress, "high", 0,
            "2026-04-05T06:00:00Z", "2026-04-05T18:00:00Z", 12.0,
        ),
        // 7. Paused
        (
            "demo_007",
            "Remplacement joint torique vérin HYD-001",
            "En attente pièce joint torique 50x3 NBR70. Fournisseur confirmé livraison J+2.",
            "corrective", s_paused, "normal", 5,
            "2026-04-01T08:00:00Z", "2026-04-03T16:00:00Z", 4.0,
        ),
        // 8. Mechanically complete (older status name may map differently — keep seed status ids)
        (
            "demo_008",
            "Réglage fin de course vérin HYD-002",
            "Fin de course mécanique réglée. Essais à vide OK. En attente validation production.",
            "corrective", s_mech_complete, "low", 6,
            "2026-03-28T08:00:00Z", "2026-03-28T12:00:00Z", 4.0,
        ),
        // 9. Mechanically complete — partial close-out
        (
            "demo_009",
            "Changement filtre hydraulique HYD-003",
            "Filtre remplacé. Analyse huile en attente retour labo.",
            "preventive", s_mech_complete, "low", 7,
            "2026-03-25T08:00:00Z", "2026-03-25T10:00:00Z", 2.0,
        ),
        // 10. Technically verified — full close-out data
        (
            "demo_010",
            "Remplacement roulement moteur MOT-002",
            "Roulement NDE remplacé. Alignement vérifié. Vibrations nominales après reprise.",
            "corrective", s_tech_verified, "high", 1,
            "2026-03-20T06:00:00Z", "2026-03-20T18:00:00Z", 10.0,
        ),
        // 11. Closed — full close-out
        (
            "demo_011",
            "Révision annuelle compresseur COMP-001",
            "Révision annuelle complète. Filtres, séparateur, clapets, huile. Rapport joint.",
            "preventive", s_closed, "low", 8,
            "2026-03-10T06:00:00Z", "2026-03-12T18:00:00Z", 24.0,
        ),
        // 12. Closed — emergency
        (
            "demo_012",
            "Dépannage bande convoyeur CONV-002",
            "Bande décentrée corrigée. Réglage tension et alignement galets effectués. Reprise production OK.",
            "emergency", s_closed, "high", 5,
            "2026-03-28T06:00:00Z", "2026-03-28T14:00:00Z", 6.0,
        ),
    ];

    for (demo_key, title, desc, type_code, sid, urgency_code, eq_idx, p_start, p_end, dur) in wo_defs {
        let type_id = crate::wo::types::resolve_work_order_type_id_by_code(db, type_code).await?;
        let urgency_id = crate::reference::urgency_scale::urgency_value_id(db, urgency_code).await?;
        let eq_id = if *eq_idx < eq_ids.len() {
            Some(eq_ids[*eq_idx])
        } else {
            None
        };
        let code = crate::wo::domain::generate_wo_code(db).await?;

        let inserted = db
            .execute(Statement::from_sql_and_values(
                DbBackend::Sqlite,
                r"INSERT INTO work_orders (
                entity_sync_id, code, type_id, status_id, equipment_id, entity_id,
                requester_id, planner_id, urgency_id,
                title, description,
                planned_start, planned_end, expected_duration_hours,
                row_version, created_at, updated_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)",
                [
                    crate::sync::identity::new_entity_sync_id().into(),
                    code.into(),
                    type_id.into(),
                    (*sid).into(),
                    eq_id
                        .map(sea_orm::Value::from)
                        .unwrap_or(sea_orm::Value::from(None::<i64>)),
                    entity_id.into(),
                    admin_id.into(),
                    admin_id.into(),
                    urgency_id.into(),
                    (*title).into(),
                    (*desc).into(),
                    (*p_start).into(),
                    (*p_end).into(),
                    (*dur).into(),
                    now.clone().into(),
                    now.clone().into(),
                ],
            ))
            .await?;

        let wo_id = crate::db::inserted_id(&inserted)?;

        // Transition log: record creation
        db.execute(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "INSERT INTO wo_state_transition_log \
             (wo_id, from_status, to_status, action, actor_id, acted_at) \
             VALUES (?, 'none', 'draft', 'create', ?, ?)",
            [wo_id.into(), admin_id.into(), now.clone().into()],
        ))
        .await?;

        // ── Sub-entity data for specific WOs ──────────────────────────

        // demo_006 (in_progress): add tasks + failure detail with cause_not_determined
        if *demo_key == "demo_006" {
            // Tasks
            for (seq, task_desc, mandatory) in [
                (1, "Vérifier pression aspiration (manomètre)", true),
                (2, "Contrôler état roue de pompe", true),
                (3, "Calculer NPSH disponible vs requis", false),
                (4, "Inspecter crépine d'aspiration", true),
            ] {
                db.execute(Statement::from_sql_and_values(
                    DbBackend::Sqlite,
                    "INSERT INTO work_order_tasks (entity_sync_id, work_order_id, task_description, sequence_order, is_mandatory, is_completed) \
                     VALUES (?, ?, ?, ?, ?, 0)",
                    [crate::sync::identity::new_entity_sync_id().into(), wo_id.into(), task_desc.into(), seq.into(), (mandatory as i32).into()],
                ))
                .await?;
            }

            // Failure detail: cause NOT determined (for V1 test)
            db.execute(Statement::from_sql_and_values(
                DbBackend::Sqlite,
                "INSERT INTO work_order_failure_details \
                 (work_order_id, cause_not_determined, is_temporary_repair, is_permanent_repair, notes, changed_by_id) \
                 VALUES (?, 1, 0, 0, 'Diagnostic en cours — cause cavitation non confirmée', ?)",
                [wo_id.into(), admin_id.into()],
            ))
            .await?;

            // Labor / intervener
            db.execute(Statement::from_sql_and_values(
                DbBackend::Sqlite,
                "INSERT INTO work_order_interveners (entity_sync_id, work_order_id, intervener_id, started_at, hours_worked, hourly_rate, notes, changed_by_id) \
                 VALUES (?, ?, ?, '2026-04-12T08:00:00Z', 4.0, 45.0, 'Diagnostic mécanique en cours', ?)",
                [crate::sync::identity::new_entity_sync_id().into(), wo_id.into(), admin_id.into(), admin_id.into()],
            ))
            .await?;
        }

        // demo_010 (technically_verified): full data for close-out test
        if *demo_key == "demo_010" {
            // Tasks (all completed)
            for (seq, task_desc) in [
                (1, "Déposer roulement côté accouplement"),
                (2, "Vérifier portée arbre et logement"),
                (3, "Monter roulement neuf SKF 6312-2Z"),
                (4, "Contrôle alignement laser"),
                (5, "Test vibrations post-montage"),
            ] {
                db.execute(Statement::from_sql_and_values(
                    DbBackend::Sqlite,
                    "INSERT INTO work_order_tasks (entity_sync_id, work_order_id, task_description, sequence_order, is_mandatory, is_completed, completed_by_id, completed_at, result_code) \
                     VALUES (?, ?, ?, ?, 1, 1, ?, '2026-04-06T14:00:00Z', 'ok')",
                    [crate::sync::identity::new_entity_sync_id().into(), wo_id.into(), task_desc.into(), seq.into(), admin_id.into()],
                ))
                .await?;
            }

            // Parts
            for (ref_code, qty, cost, notes) in [
                ("SKF-6312-2Z", 1.0, 85.50, "Roulement rigide à billes"),
                ("LOCTITE-641", 0.1, 12.00, "Adhésif de blocage roulement"),
                ("GRAISSE-SKF-LGMT2", 0.5, 8.50, "Graisse lithium pour remontage"),
            ] {
                db.execute(Statement::from_sql_and_values(
                    DbBackend::Sqlite,
                    "INSERT INTO work_order_parts \
                     (work_order_id, article_ref, quantity_planned, quantity_used, unit_cost, notes, is_required, changed_by_id) \
                     VALUES (?, ?, ?, ?, ?, ?, 1, ?)",
                    [
                        wo_id.into(),
                        ref_code.into(),
                        qty.into(),
                        qty.into(),
                        cost.into(),
                        notes.into(),
                        admin_id.into(),
                    ],
                ))
                .await?;
            }

            // Labor
            db.execute(Statement::from_sql_and_values(
                DbBackend::Sqlite,
                "INSERT INTO work_order_interveners (entity_sync_id, work_order_id, intervener_id, started_at, ended_at, hours_worked, hourly_rate, notes, changed_by_id) \
                 VALUES (?, ?, ?, '2026-04-05T08:00:00Z', '2026-04-06T16:00:00Z', 12.0, 45.0, 'Remplacement complet roulement + alignement', ?)",
                [crate::sync::identity::new_entity_sync_id().into(), wo_id.into(), admin_id.into(), admin_id.into()],
            ))
            .await?;

            // Failure detail: worn bearing, no failure-mode code chosen (cause not determined, with
            // the notes the close-out policy asks for), so the demo close goes through.
            db.execute(Statement::from_sql_and_values(
                DbBackend::Sqlite,
                "INSERT INTO work_order_failure_details \
                 (work_order_id, cause_not_determined, is_temporary_repair, is_permanent_repair, notes, changed_by_id) \
                 VALUES (?, 1, 0, 1, 'Roulement grippé — usure normale fin de vie (18000h). Remplacé par neuf.', ?)",
                [wo_id.into(), admin_id.into()],
            ))
            .await?;
            // Root cause, and a responsible other than the verifier (the technician demo account
            // when seeded): the verification is independent (D7).
            db.execute(Statement::from_sql_and_values(
                DbBackend::Sqlite,
                "UPDATE work_orders SET root_cause_summary = 'Usure normale du roulement en fin de vie', \
                 rca_changed_by_id = ?, \
                 primary_responsible_id = (SELECT id FROM user_accounts WHERE username = 'technicien') \
                 WHERE id = ?",
                [admin_id.into(), wo_id.into()],
            ))
            .await?;

            // Verification record: passed, return to service confirmed
            db.execute(Statement::from_sql_and_values(
                DbBackend::Sqlite,
                "INSERT INTO work_order_verifications \
                 (work_order_id, verified_by_id, verified_at, result, return_to_service_confirmed, recurrence_risk_level, notes) \
                 VALUES (?, ?, '2026-04-06T15:00:00Z', 'pass', 1, 'low', 'Vibrations post-montage: 2.1 mm/s — conforme ISO 10816')",
                [wo_id.into(), admin_id.into()],
            ))
            .await?;
        }

        // demo_009 (mechanically complete): partial data
        if *demo_key == "demo_009" {
            db.execute(Statement::from_sql_and_values(
                DbBackend::Sqlite,
                "INSERT INTO work_order_tasks (entity_sync_id, work_order_id, task_description, sequence_order, is_mandatory, is_completed, completed_by_id, completed_at, result_code) \
                 VALUES (?, ?, 'Démonter vanne et remplacer garniture', 1, 1, 1, ?, '2026-04-08T14:00:00Z', 'ok')",
                [crate::sync::identity::new_entity_sync_id().into(), wo_id.into(), admin_id.into()],
            ))
            .await?;
            db.execute(Statement::from_sql_and_values(
                DbBackend::Sqlite,
                "INSERT INTO work_order_tasks (entity_sync_id, work_order_id, task_description, sequence_order, is_mandatory, is_completed, completed_by_id, completed_at, result_code) \
                 VALUES (?, ?, 'Test étanchéité sous pression', 2, 1, 1, ?, '2026-04-08T14:30:00Z', 'ok')",
                [crate::sync::identity::new_entity_sync_id().into(), wo_id.into(), admin_id.into()],
            ))
            .await?;

            db.execute(Statement::from_sql_and_values(
                DbBackend::Sqlite,
                "INSERT INTO work_order_interveners (entity_sync_id, work_order_id, intervener_id, started_at, ended_at, hours_worked, hourly_rate, changed_by_id) \
                 VALUES (?, ?, ?, '2026-04-08T08:00:00Z', '2026-04-08T15:00:00Z', 5.0, 45.0, ?)",
                [crate::sync::identity::new_entity_sync_id().into(), wo_id.into(), admin_id.into(), admin_id.into()],
            ))
            .await?;

            db.execute(Statement::from_sql_and_values(
                DbBackend::Sqlite,
                "INSERT INTO work_order_parts \
                 (work_order_id, article_ref, quantity_planned, quantity_used, unit_cost, notes, is_required, changed_by_id) \
                 VALUES (?, 'GARNITURE-DN100', 1.0, 1.0, 125.00, 'Garniture PTFE vanne papillon DN100', 1, ?)",
                [wo_id.into(), admin_id.into()],
            ))
            .await?;
        }

        // demo_011 (closed): full close-out data
        if *demo_key == "demo_011" {
            db.execute(Statement::from_sql_and_values(
                DbBackend::Sqlite,
                "INSERT INTO work_order_tasks (entity_sync_id, work_order_id, task_description, sequence_order, is_mandatory, is_completed, completed_by_id, completed_at, result_code) \
                 VALUES (?, ?, 'Vidanger huile usagée', 1, 1, 1, ?, '2026-04-01T09:30:00Z', 'ok')",
                [crate::sync::identity::new_entity_sync_id().into(), wo_id.into(), admin_id.into()],
            ))
            .await?;
            db.execute(Statement::from_sql_and_values(
                DbBackend::Sqlite,
                "INSERT INTO work_order_tasks (entity_sync_id, work_order_id, task_description, sequence_order, is_mandatory, is_completed, completed_by_id, completed_at, result_code) \
                 VALUES (?, ?, 'Remplacer filtre huile', 2, 1, 1, ?, '2026-04-01T10:00:00Z', 'ok')",
                [crate::sync::identity::new_entity_sync_id().into(), wo_id.into(), admin_id.into()],
            ))
            .await?;
            db.execute(Statement::from_sql_and_values(
                DbBackend::Sqlite,
                "INSERT INTO work_order_tasks (entity_sync_id, work_order_id, task_description, sequence_order, is_mandatory, is_completed, completed_by_id, completed_at, result_code) \
                 VALUES (?, ?, 'Remplir huile neuve et vérifier niveau', 3, 1, 1, ?, '2026-04-01T10:30:00Z', 'ok')",
                [crate::sync::identity::new_entity_sync_id().into(), wo_id.into(), admin_id.into()],
            ))
            .await?;

            db.execute(Statement::from_sql_and_values(
                DbBackend::Sqlite,
                "INSERT INTO work_order_parts \
                 (work_order_id, article_ref, quantity_planned, quantity_used, unit_cost, notes, is_required, changed_by_id) \
                 VALUES (?, 'HUILE-BITZER-BSE32', 5.0, 4.5, 18.00, 'Huile synthétique Bitzer BSE32', 1, ?)",
                [wo_id.into(), admin_id.into()],
            ))
            .await?;
            db.execute(Statement::from_sql_and_values(
                DbBackend::Sqlite,
                "INSERT INTO work_order_parts \
                 (work_order_id, article_ref, quantity_planned, quantity_used, unit_cost, notes, is_required, changed_by_id) \
                 VALUES (?, 'FILTRE-BITZER-362104', 1.0, 1.0, 42.00, 'Filtre huile compresseur', 1, ?)",
                [wo_id.into(), admin_id.into()],
            ))
            .await?;

            db.execute(Statement::from_sql_and_values(
                DbBackend::Sqlite,
                "INSERT INTO work_order_interveners (entity_sync_id, work_order_id, intervener_id, started_at, ended_at, hours_worked, hourly_rate, changed_by_id) \
                 VALUES (?, ?, ?, '2026-04-01T08:00:00Z', '2026-04-01T11:00:00Z', 3.0, 45.0, ?)",
                [crate::sync::identity::new_entity_sync_id().into(), wo_id.into(), admin_id.into(), admin_id.into()],
            ))
            .await?;

            // Failure detail
            db.execute(Statement::from_sql_and_values(
                DbBackend::Sqlite,
                "INSERT INTO work_order_failure_details \
                 (work_order_id, cause_not_determined, is_temporary_repair, is_permanent_repair, notes, changed_by_id) \
                 VALUES (?, 0, 0, 1, 'Maintenance préventive — vidange planifiée', ?)",
                [wo_id.into(), admin_id.into()],
            ))
            .await?;

            // Verification
            db.execute(Statement::from_sql_and_values(
                DbBackend::Sqlite,
                "INSERT INTO work_order_verifications \
                 (work_order_id, verified_by_id, verified_at, result, return_to_service_confirmed, notes) \
                 VALUES (?, ?, '2026-04-01T11:30:00Z', 'approved', 1, 'Niveau huile OK. Compresseur remis en service.')",
                [wo_id.into(), admin_id.into()],
            ))
            .await?;
        }
    }

    db.execute(Statement::from_string(
        DbBackend::Sqlite,
        "UPDATE work_orders SET \
         entity_sync_id = lower(hex(randomblob(16))), \
         closeout_validation_profile_id = COALESCE(closeout_validation_profile_id, 1) \
         WHERE entity_sync_id IS NULL"
            .to_string(),
    ))
    .await?;

    tracing::info!("demo_seeder: {} work orders seeded", wo_defs.len());
    Ok(())
}

async fn insert_org_node(
    db: &DatabaseConnection,
    structure_model_id: i64,
    code: &str,
    name: &str,
    type_id: i64,
    parent_id: Option<i64>,
    ancestor_path: &str,
    depth: i32,
    now: &str,
) -> AppResult<i64> {
    let inserted = db
        .execute(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            r"INSERT INTO org_nodes
            (entity_sync_id, code, name, node_type_id, parent_id, ancestor_path, depth, status,
             created_at, updated_at, row_version, structure_model_id)
          VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, 1, ?)",
            [
                Uuid::new_v4().to_string().into(),
                code.into(),
                name.into(),
                type_id.into(),
                parent_id.map_or(sea_orm::Value::String(None), |v| v.into()),
                ancestor_path.into(),
                depth.into(),
                now.into(),
                now.into(),
                structure_model_id.into(),
            ],
        ))
        .await?;
    crate::db::inserted_id(&inserted)
}

async fn insert_eq_class(
    db: &DatabaseConnection,
    code: &str,
    name: &str,
    parent_id: Option<i64>,
    level: &str,
    now: &str,
) -> AppResult<i64> {
    let inserted = db
        .execute(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            r"INSERT INTO equipment_classes
            (entity_sync_id, code, name, parent_id, level, is_active, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, 1, ?, ?)",
            [
                Uuid::new_v4().to_string().into(),
                code.into(),
                name.into(),
                parent_id.map_or(sea_orm::Value::String(None), |v| v.into()),
                level.into(),
                now.into(),
                now.into(),
            ],
        ))
        .await?;
    crate::db::inserted_id(&inserted)
}

async fn insert_equipment(
    db: &DatabaseConnection,
    asset_code: &str,
    name: &str,
    class_id: Option<i64>,
    node_id: i64,
    manufacturer: &str,
    now: &str,
) -> AppResult<i64> {
    let inserted = db
        .execute(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            r"INSERT INTO equipment
            (entity_sync_id, asset_id_code, name, class_id, lifecycle_status, installed_at_node_id,
             manufacturer, created_at, updated_at, row_version)
          VALUES (?, ?, ?, ?, 'active_in_service', ?, ?, ?, ?, 1)",
            [
                Uuid::new_v4().to_string().into(),
                asset_code.into(),
                name.into(),
                class_id.map_or(sea_orm::Value::String(None), |v| v.into()),
                node_id.into(),
                manufacturer.into(),
                now.into(),
                now.into(),
            ],
        ))
        .await?;
    crate::db::inserted_id(&inserted)
}

#[allow(clippy::too_many_arguments)]
async fn insert_di(
    db: &DatabaseConnection,
    code: &str,
    title: &str,
    description: &str,
    asset_id: i64,
    org_node_id: i64,
    submitter_id: i64,
    urgency: &str,
    origin: &str,
    status: &str,
    safety: bool,
    submitted_at: &str,
    now: &str,
) -> AppResult<i64> {
    let inserted = db
        .execute(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            r"INSERT INTO intervention_requests
            (entity_sync_id, code, equipment_id, org_node_id, status, title, description, origin_type,
             impact_level, production_impact, safety_flag, environmental_flag, quality_flag,
             reported_urgency, submitted_at, submitter_id, row_version, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'unknown', 0, ?, 0, 0, ?, ?, ?, 1, ?, ?)",
            [
                crate::sync::identity::new_entity_sync_id().into(),
                code.into(),
                asset_id.into(),
                org_node_id.into(),
                status.into(),
                title.into(),
                description.into(),
                origin.into(),
                (safety as i32).into(),
                urgency.into(),
                submitted_at.into(),
                submitter_id.into(),
                now.into(),
                now.into(),
            ],
        ))
        .await?;
    crate::db::inserted_id(&inserted)
}

#[cfg(test)]
mod tests {
    use sea_orm::{ConnectionTrait, DbBackend, Statement};

    async fn codes(db: &sea_orm::DatabaseConnection, sql: &str) -> Vec<String> {
        db.query_all(Statement::from_string(DbBackend::Sqlite, sql.to_string()))
            .await
            .expect(sql)
            .iter()
            .map(|r| r.try_get_by_index::<String>(0).expect("code"))
            .collect()
    }

    /// The demo plant only uses the current status and code sets: a request or a work order seeded
    /// with a retired code (pre-139 DI, pre-130 OT) would be invisible to every list and figure.
    #[tokio::test]
    async fn every_seeded_status_and_code_is_in_its_current_set() {
        let db = crate::db::test_db::seeded().await;
        super::seed_demo_data(&db).await.expect("demo data");
        super::seed_technicien_user(&db).await.expect("technician account");
        super::seed_demo_work_orders(&db).await.expect("demo work orders");

        // The demo close-out (demo_010, technically verified) passes every close gate.
        let demo_010: i64 = db
            .query_one(Statement::from_string(
                DbBackend::Sqlite,
                "SELECT id FROM work_orders WHERE title = 'Remplacement roulement moteur MOT-002'".to_string(),
            ))
            .await
            .expect("demo_010")
            .expect("demo_010 seeded")
            .try_get_by_index(0)
            .expect("id");
        let rpn = crate::reliability::advanced_rams::queries::fmeca_rpn_critical_threshold_i64_in(&db)
            .await
            .expect("rpn threshold");
        let evidence = crate::wo::closeout::CloseEvidence {
            closer_user_id: None,
            no_downtime_attestation: None,
            no_downtime_attestation_reason: None,
            fmeca_override_reason: None,
            fmeca_override_signer_id: None,
            fmeca_override_signer_password: crate::wo::closeout::SignerPassword::Given(None),
        };
        let (errors, _, _) = crate::wo::closeout::close_preflight(&db, demo_010, &evidence, rpn)
            .await
            .expect("close preflight");
        assert!(errors.is_empty(), "demo_010 close-out blocked: {errors:?}");

        let di = codes(&db, "SELECT DISTINCT status FROM intervention_requests").await;
        assert!(!di.is_empty(), "the demo seeds requests");
        for s in &di {
            assert!(
                crate::di::domain::DiStatus::try_from_str(s).is_ok(),
                "seeded DI status '{s}' is not a current status"
            );
        }
        for u in codes(&db, "SELECT DISTINCT reported_urgency FROM intervention_requests").await {
            assert!(
                crate::reference::urgency_scale::UrgencyCode::parse(&u).is_some(),
                "seeded DI urgency '{u}'"
            );
        }
        for o in codes(&db, "SELECT DISTINCT origin_type FROM intervention_requests").await {
            crate::di::reference_catalog::validate_di_origin_code(&db, &o)
                .await
                .unwrap_or_else(|e| panic!("seeded DI origin '{o}': {e}"));
        }

        // Current OT statuses are the system rows (`wo::statuses`); the retired ones are not.
        let wo = codes(
            &db,
            "SELECT DISTINCT s.code FROM work_orders wo JOIN work_order_statuses s ON s.id = wo.status_id \
             WHERE s.is_system = 0",
        )
        .await;
        assert!(wo.is_empty(), "seeded OT with retired statuses: {wo:?}");
        let seeded_wo = codes(&db, "SELECT DISTINCT title FROM work_orders").await;
        assert!(!seeded_wo.is_empty(), "the demo seeds work orders");

        // A completed, verified or closed demo OT has its mandatory tasks closed with an accepted
        // result (D3), so the demo close-out goes through.
        let done = db
            .query_all(Statement::from_string(
                DbBackend::Sqlite,
                "SELECT wo.id FROM work_orders wo JOIN work_order_statuses s ON s.id = wo.status_id \
                 WHERE s.code IN ('completed', 'closed')"
                    .to_string(),
            ))
            .await
            .expect("done work orders");
        assert!(!done.is_empty(), "the demo seeds completed work orders");
        for r in done {
            let id: i64 = r.try_get_by_index(0).expect("id");
            let open = crate::wo::tasks::open_mandatory_tasks(&db, id)
                .await
                .expect("open tasks");
            assert!(open.is_empty(), "demo OT {id} has open mandatory tasks: {open:?}");
        }
    }
}
