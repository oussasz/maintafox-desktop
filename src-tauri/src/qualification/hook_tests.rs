//! The qualification gate wired into the jobs: labour booking (people without a login
//! included), WO readiness, responsible assignment, start and resume by the person doing the
//! work, planning commitments and LOTO roles.
//! Each hook is refused without an override and allowed once a supervisor override is
//! recorded (with its audit row).

use sea_orm::{ConnectionTrait, DatabaseConnection, DbBackend, Statement};

use crate::errors::AppError;
use crate::qualification::gate::{enforce_permit_role, enforce_work_order_assignment, QualificationOverrideInput};
use crate::qualification::requirements::{upsert_requirement, QualificationRequirementUpsertInput};
use crate::wo::domain::WoCreateInput;

const TECH_USER: i64 = 2;

async fn exec(db: &DatabaseConnection, sql: &str) {
    db.execute(Statement::from_string(DbBackend::Sqlite, sql.to_string()))
        .await
        .unwrap_or_else(|e| panic!("{sql}: {e}"));
}

async fn scalar_i64(db: &DatabaseConnection, sql: &str) -> i64 {
    db.query_one(Statement::from_string(DbBackend::Sqlite, sql.to_string()))
        .await
        .expect("query")
        .expect("row")
        .try_get_by_index::<i64>(0)
        .expect("i64")
}

async fn admin(db: &DatabaseConnection) -> i64 {
    scalar_i64(db, "SELECT id FROM user_accounts WHERE username = 'admin'").await
}

/// Site, asset, a technician with a login (user 2) and a contractor without one; the HAB
/// certification type.
async fn setup() -> DatabaseConnection {
    let db = crate::db::test_db::seeded().await;
    for sql in [
        "INSERT OR IGNORE INTO org_structure_models (id, entity_sync_id, version_number, status, created_at, updated_at) \
         VALUES (1, 'hook-model', 1, 'active', datetime('now'), datetime('now'))",
        "INSERT OR IGNORE INTO org_node_types (id, entity_sync_id, structure_model_id, code, label, is_active, \
         created_at, updated_at) VALUES (1, 'hook-type', 1, 'SITE', 'Site', 1, datetime('now'), datetime('now'))",
        "INSERT OR IGNORE INTO org_nodes (id, entity_sync_id, code, name, node_type_id, status, created_at, updated_at, \
         structure_model_id) VALUES (1, 'hook-site', 'SITE-H', 'Usine', 1, 'active', datetime('now'), datetime('now'), 1)",
        "INSERT INTO equipment (entity_sync_id, asset_id_code, name, lifecycle_status, installed_at_node_id, created_at, \
         updated_at) VALUES ('hook-eq', 'TGBT-01', 'TGBT', 'active_in_service', 1, datetime('now'), datetime('now'))",
        "INSERT INTO personnel (employee_code, full_name, availability_status) VALUES ('H-1', 'Nadia Technicienne', 'available')",
        "INSERT INTO personnel (employee_code, full_name, availability_status, employment_type, employment_origin) \
         VALUES ('EXT-9', 'Yacine Prestataire', 'available', 'contractor', 'external')",
        "INSERT INTO certification_types (entity_sync_id, code, name, category, row_version) \
         VALUES ('ct-hook-hab', 'HAB-T', 'Habilitation BR', 'electrical', 1)",
        "INSERT INTO certification_types (entity_sync_id, code, name, category, row_version) \
         VALUES ('ct-hook-loto', 'LOTO-T', 'Chargé de consignation', 'loto', 1)",
    ] {
        exec(&db, sql).await;
    }
    let tech = scalar_i64(&db, "SELECT id FROM personnel WHERE employee_code = 'H-1'").await;
    db.execute(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        "INSERT INTO user_accounts (id, entity_sync_id, username, display_name, identity_mode, is_active, is_admin, \
         force_password_change, personnel_id, created_at, updated_at) \
         VALUES (?, 'hook-user-2', 'nadia', 'Nadia', 'local', 1, 0, 0, ?, datetime('now'), datetime('now'))",
        [TECH_USER.into(), tech.into()],
    ))
    .await
    .expect("technician login");
    db
}

async fn person(db: &DatabaseConnection, code: &str) -> i64 {
    scalar_i64(db, &format!("SELECT id FROM personnel WHERE employee_code = '{code}'")).await
}

async fn cert(db: &DatabaseConnection, code: &str) -> i64 {
    scalar_i64(db, &format!("SELECT id FROM certification_types WHERE code = '{code}'")).await
}

async fn work_order(db: &DatabaseConnection) -> crate::wo::domain::WorkOrder {
    crate::wo::queries::create_work_order(
        db,
        WoCreateInput {
            type_code: "corrective".into(),
            equipment_id: Some(scalar_i64(db, "SELECT id FROM equipment WHERE asset_id_code = 'TGBT-01'").await),
            location_id: None,
            source_di_id: None,
            source_inspection_anomaly_id: None,
            source_ram_ishikawa_diagram_id: None,
            source_ishikawa_flow_node_id: None,
            source_rca_cause_text: None,
            entity_id: Some(1),
            planner_id: None,
            urgency_code: Some("normal".into()),
            subtype_code: None,
            title: "Remplacement disjoncteur départ 4".into(),
            description: None,
            notes: None,
            planned_start: None,
            planned_end: None,
            shift: None,
            expected_duration_hours: None,
            creator_id: admin(db).await,
            requires_permit: Some(false),
        },
    )
    .await
    .expect("wo")
}

/// A work order being executed: labour is booked only in progress or on hold (`wo::labor`).
async fn executing_work_order(db: &DatabaseConnection) -> crate::wo::domain::WorkOrder {
    let wo = work_order(db).await;
    exec(
        db,
        &format!(
            "UPDATE work_orders SET status_id = (SELECT id FROM work_order_statuses WHERE code = 'in_progress') \
             WHERE id = {}",
            wo.id
        ),
    )
    .await;
    wo
}

async fn require_on_wo(db: &DatabaseConnection, wo: i64, ct: i64) {
    upsert_requirement(
        db,
        QualificationRequirementUpsertInput {
            id: None,
            expected_row_version: None,
            target_kind: "work_order".into(),
            work_order_id: Some(wo),
            target_code: None,
            certification_type_id: Some(ct),
            skill_reference_value_id: None,
            min_proficiency_level: None,
            coverage: Some("each".into()),
            notes: None,
            is_active: None,
        },
        admin(db).await,
    )
    .await
    .expect("requirement");
}

async fn override_on_wo(db: &DatabaseConnection, personnel_id: i64, wo: i64) {
    let input = QualificationOverrideInput {
        reason: "Habilitation en cours de renouvellement, encadré sur place".into(),
        approved_by_id: admin(db).await,
    };
    enforce_work_order_assignment(db, personnel_id, wo, Some(&input))
        .await
        .expect("override")
        .expect("override recorded");
}

fn codes(err: AppError) -> Vec<String> {
    match err {
        AppError::OrgValidationFailed(issues) => issues.into_iter().map(|i| i.code).collect(),
        other => panic!("expected coded issues, got {other:?}"),
    }
}

async fn audit_overrides(db: &DatabaseConnection) -> i64 {
    scalar_i64(
        db,
        "SELECT COUNT(*) FROM audit_events WHERE action_code = 'qualification.override'",
    )
    .await
}

fn yesterday(hour: u32) -> String {
    (chrono::Utc::now().date_naive() - chrono::Duration::days(1))
        .and_hms_opt(hour, 0, 0)
        .expect("time")
        .format("%Y-%m-%dT%H:%M:%SZ")
        .to_string()
}

#[tokio::test]
async fn labour_for_a_person_without_login_is_gated_named_and_costed() {
    let db = setup().await;
    let contractor = person(&db, "EXT-9").await;
    let wo = executing_work_order(&db).await;
    require_on_wo(&db, wo.id, cert(&db, "HAB-T").await).await;
    exec(
        &db,
        &format!(
            "INSERT INTO personnel_rate_cards (personnel_id, effective_from, labor_rate, overtime_rate, source_type, created_at) \
             VALUES ({contractor}, '2026-01-01', 40.0, 60.0, 'manual', datetime('now'))"
        ),
    )
    .await;
    let input = || crate::wo::labor::AddPersonnelLaborInput {
        wo_id: wo.id,
        personnel_id: contractor,
        is_overtime: true,
        skill_id: None,
        started_at: Some(yesterday(18)),
        ended_at: Some(yesterday(20)),
        hours_worked: None,
        hourly_rate: None,
        notes: None,
    };

    let refused = crate::wo::labor::add_personnel_labor_entry(&db, input(), None)
        .await
        .expect_err("unqualified contractor");
    assert_eq!(codes(refused)[0], "QUALIFICATION_MISSING");

    override_on_wo(&db, contractor, wo.id).await;
    let entry = crate::wo::labor::add_personnel_labor_entry(&db, input(), None)
        .await
        .expect("booked under override");
    assert_eq!(entry.intervener_id, None);
    assert_eq!(entry.personnel_id, Some(contractor));
    assert!(entry.is_overtime);
    assert_eq!(entry.hourly_rate, Some(60.0), "overtime rate of the person's card");
    assert_eq!(entry.intervener_display_name.as_deref(), Some("Yacine Prestataire"));
    assert_eq!(audit_overrides(&db).await, 1);
}

#[tokio::test]
async fn labour_people_list_can_be_limited_to_one_person_and_shows_the_rate_before_booking() {
    let db = setup().await;
    let first = person(&db, "EXT-9").await;
    let second = person(&db, "H-1").await;
    exec(
        &db,
        &format!(
            "INSERT INTO personnel_rate_cards (personnel_id, effective_from, labor_rate, overtime_rate, source_type, created_at) \
             VALUES ({first}, '2026-01-01', 40.0, 60.0, 'manual', datetime('now'))"
        ),
    )
    .await;

    let everyone = crate::wo::labor::list_labor_people(&db, None, Some(second))
        .await
        .expect("everyone");
    assert!(everyone.len() >= 2);
    assert!(everyone.iter().any(|p| p.personnel_id == second && p.is_self));
    assert!(everyone.iter().all(|p| p.personnel_id == second || !p.is_self));

    let only_self = crate::wo::labor::list_labor_people(&db, Some(second), Some(second))
        .await
        .expect("self only");
    assert_eq!(only_self.len(), 1);
    assert_eq!(only_self[0].personnel_id, second);

    let rate = crate::wo::labor::preview_labor_rate(&db, first, "2026-06-01")
        .await
        .expect("rate");
    assert_eq!((rate.normal_rate, rate.overtime_rate), (Some(40.0), Some(60.0)));
    let none = crate::wo::labor::preview_labor_rate(&db, second, "2026-06-01")
        .await
        .expect("no card");
    assert_eq!((none.normal_rate, none.overtime_rate), (None, None));
}

#[tokio::test]
async fn readiness_blocks_an_unqualified_crew_until_overridden() {
    let db = setup().await;
    let contractor = person(&db, "EXT-9").await;
    let wo = work_order(&db).await;
    require_on_wo(&db, wo.id, cert(&db, "HAB-T").await).await;
    // Labour recorded before the requirement existed puts the contractor on the job.
    exec(
        &db,
        &format!(
            "INSERT INTO work_order_interveners (work_order_id, personnel_id, hours_worked) VALUES ({}, {contractor}, 1.0)",
            wo.id
        ),
    )
    .await;

    let report = crate::wo::workflow::readiness::evaluate_wo_readiness(&db, wo.id)
        .await
        .expect("readiness");
    let crew = report.checks.iter().find(|c| c.code == "crew_qualified").expect("rule");
    assert_eq!(crew.outcome, "fail");
    assert!(crew.blocking);
    assert!(crew
        .message
        .as_deref()
        .unwrap_or_default()
        .contains("Yacine Prestataire"));

    override_on_wo(&db, contractor, wo.id).await;
    let report = crate::wo::workflow::readiness::evaluate_wo_readiness(&db, wo.id)
        .await
        .expect("readiness");
    let crew = report.checks.iter().find(|c| c.code == "crew_qualified").expect("rule");
    assert_eq!(crew.outcome, "pass");
}

#[tokio::test]
async fn responsible_without_the_qualification_is_refused_until_overridden() {
    let db = setup().await;
    let tech = person(&db, "H-1").await;
    let actor = admin(&db).await;
    let wo = work_order(&db).await;
    require_on_wo(&db, wo.id, cert(&db, "HAB-T").await).await;
    let wo = crate::wo::workflow::actions::submit::submit_wo(
        &db,
        crate::wo::workflow::actions::submit::WoSubmitInput {
            wo_id: wo.id,
            actor_id: actor,
            expected_row_version: wo.row_version,
        },
    )
    .await
    .expect("submit");
    let reassign = |rv: i64| crate::wo::workflow::actions::assign::WoEmergencyReassignInput {
        wo_id: wo.id,
        actor_id: actor,
        expected_row_version: rv,
        assigned_team_id: None,
        primary_responsible_id: Some(TECH_USER),
        override_reason: "Équipe de nuit indisponible".into(),
        shift_class_version_id: None,
        clear_shift: false,
    };

    let refused = crate::wo::workflow::actions::assign::emergency_reassign(&db, reassign(wo.row_version))
        .await
        .expect_err("unqualified responsible");
    assert!(codes(refused).contains(&"QUALIFICATION_GATE_BLOCKED".to_string()));

    override_on_wo(&db, tech, wo.id).await;
    let updated = crate::wo::workflow::actions::assign::emergency_reassign(&db, reassign(wo.row_version))
        .await
        .expect("assigned under override");
    assert_eq!(updated.primary_responsible_id, Some(TECH_USER));
    assert_eq!(audit_overrides(&db).await, 1);
}

#[tokio::test]
async fn planning_assignee_is_gated_and_capacity_has_no_default_hours() {
    let db = setup().await;
    let tech = person(&db, "H-1").await;
    let wo = work_order(&db).await;
    require_on_wo(&db, wo.id, cert(&db, "HAB-T").await).await;

    let slot = "2026-05-04T08:00:00Z";
    let refused = crate::planning::scheduling::enforce_assignee_qualifications(&db, "work_order", wo.id, tech, slot)
        .await
        .expect_err("unqualified assignee");
    assert_eq!(codes(refused)[0], "QUALIFICATION_MISSING");
    // An unknown PM occurrence asks nothing (PM and request requirements: planning tests).
    crate::planning::scheduling::enforce_assignee_qualifications(&db, "pm_occurrence", -1, tech, slot)
        .await
        .expect("no such job");
    override_on_wo(&db, tech, wo.id).await;
    crate::planning::scheduling::enforce_assignee_qualifications(&db, "work_order", wo.id, tech, slot)
        .await
        .expect("allowed under override");
    assert_eq!(audit_overrides(&db).await, 1);

    exec(
        &db,
        "INSERT INTO teams (entity_sync_id, code, name, team_type, status, created_at, updated_at) \
         VALUES ('hook-team', 'EQ-H', 'Électricité', 'maintenance', 'active', datetime('now'), datetime('now'))",
    )
    .await;
    let team = scalar_i64(&db, "SELECT id FROM teams WHERE code = 'EQ-H'").await;
    let day = chrono::NaiveDate::from_ymd_opt(2026, 10, 12).expect("day");
    let empty = crate::planning::scheduling::team_day_hours(&db, team, day)
        .await
        .expect("hours");
    assert_eq!(empty.basis, "no_members");
    assert_eq!(empty.available, 0.0);
    // Hours typed on a capacity rule do not make capacity: only its overtime ceiling counts.
    exec(
        &db,
        &format!(
            "INSERT INTO capacity_rules (team_id, effective_start, available_hours_per_day, max_overtime_hours_per_day, \
             row_version, created_at, updated_at) VALUES ({team}, '2026-01-01', 16, 2, 1, datetime('now'), datetime('now'))"
        ),
    )
    .await;
    exec(
        &db,
        &format!("UPDATE personnel SET primary_team_id = {team} WHERE id = {tech}"),
    )
    .await;
    let unscheduled = crate::planning::scheduling::team_day_hours(&db, team, day)
        .await
        .expect("hours");
    assert_eq!(unscheduled.basis, "no_schedule");
    assert_eq!(unscheduled.available, 0.0);
    assert_eq!(unscheduled.overtime, 2.0);
}

#[tokio::test]
async fn loto_roles_require_the_authorisation_until_overridden() {
    let db = setup().await;
    let tech = person(&db, "H-1").await;
    let loto = cert(&db, "LOTO-T").await;
    upsert_requirement(
        &db,
        QualificationRequirementUpsertInput {
            id: None,
            expected_row_version: None,
            target_kind: "loto_role".into(),
            work_order_id: None,
            target_code: Some("isolation_apply".into()),
            certification_type_id: Some(loto),
            skill_reference_value_id: None,
            min_proficiency_level: None,
            coverage: None,
            notes: None,
            is_active: None,
        },
        admin(&db).await,
    )
    .await
    .expect("role requirement");

    let asset = scalar_i64(&db, "SELECT id FROM equipment WHERE asset_id_code = 'TGBT-01'").await;
    let mut wp = crate::permit::queries::create_work_permit(
        &db,
        crate::permit::domain::WorkPermitCreateInput {
            permit_type_id: scalar_i64(&db, "SELECT id FROM permit_types WHERE code = 'loto'").await,
            asset_id: Some(asset),
            entity_id: Some(1),
            linked_work_order_id: None,
            expires_at: Some((chrono::Utc::now() + chrono::Duration::hours(8)).to_rfc3339()),
        },
        admin(&db).await,
    )
    .await
    .expect("permit");
    for status in ["pending_review", "approved", "issued"] {
        // Four-eyes: the technician with a login (user 2 of `setup`) approves what the admin wrote.
        let actor = if status == "approved" {
            scalar_i64(&db, "SELECT id FROM user_accounts WHERE id = 2").await
        } else {
            admin(&db).await
        };
        if status == "issued" {
            crate::permit::safety_content::fill_issue_requirements_for_tests(&db, wp.id).await;
        }
        wp = crate::permit::queries::set_work_permit_status(
            &db,
            crate::permit::domain::WorkPermitStatusInput {
                id: wp.id,
                status: status.into(),
                expected_row_version: wp.row_version,
                reason: (status == "cancelled").then(|| "Essai : permis annulé".to_string()),
            },
            actor,
        )
        .await
        .unwrap_or_else(|e| panic!("-> {status}: {e:?}"));
    }
    let iso = crate::permit::queries::upsert_permit_isolation(
        &db,
        crate::permit::domain::PermitIsolationUpsertInput {
            id: None,
            permit_id: wp.id,
            isolation_point: "Départ 4 — disjoncteur Q4".into(),
            energy_type_id: Some(
                crate::permit::energy_reference::value_id_for_tests(
                    &db,
                    crate::permit::energy_reference::ENERGY_TYPES_DOMAIN,
                    "ELECTRICAL",
                )
                .await,
            ),
            isolation_method_id: Some(
                crate::permit::energy_reference::value_id_for_tests(
                    &db,
                    crate::permit::energy_reference::ISOLATION_METHODS_DOMAIN,
                    "BREAKER_LOCKOUT",
                )
                .await,
            ),
            lock_number: None,
        },
    )
    .await
    .expect("isolation");
    let action = |rv: i64| crate::permit::domain::PermitIsolationActionInput {
        isolation_id: iso.id,
        expected_row_version: rv,
        lock_number: Some("C-12".into()),
        zero_energy_confirmed: Some(true),
        zero_energy_note: Some("Essai de démarrage refusé, VAT 0 V".into()),
    };

    let refused = crate::permit::queries::apply_permit_isolation(&db, action(iso.row_version), TECH_USER)
        .await
        .expect_err("no LOTO authority");
    assert_eq!(codes(refused)[0], "QUALIFICATION_MISSING");
    // A login not linked to a personnel record cannot be checked: refused (fail closed).
    let unknown = crate::permit::queries::apply_permit_isolation(&db, action(iso.row_version), admin(&db).await)
        .await
        .expect_err("unlinked login");
    assert_eq!(codes(unknown), vec!["LOTO_ROLE_PERSON_UNKNOWN"]);

    enforce_permit_role(
        &db,
        tech,
        wp.id,
        "isolation_apply",
        Some(&QualificationOverrideInput {
            reason: "Chargé de consignation absent, consignation sous contrôle du responsable".into(),
            approved_by_id: admin(&db).await,
        }),
    )
    .await
    .expect("override")
    .expect("override recorded");
    let applied = crate::permit::queries::apply_permit_isolation(&db, action(iso.row_version), TECH_USER)
        .await
        .expect("applied under override");
    assert!(applied.applied_at.is_some());
    assert_eq!(audit_overrides(&db).await, 1);
}

/// A login with no personnel card cannot be checked: on a work order with requirements, booking
/// its labour or making it responsible is refused (fails closed) and readiness names it; on a
/// work order without requirements it is accepted.
#[tokio::test]
async fn a_login_without_a_personnel_card_is_refused_where_qualifications_are_required() {
    let db = setup().await;
    let actor = admin(&db).await;
    let labour = |wo_id: i64| crate::wo::labor::AddLaborInput {
        wo_id,
        intervener_id: actor,
        skill_id: None,
        started_at: Some(yesterday(8)),
        ended_at: Some(yesterday(10)),
        hours_worked: None,
        hourly_rate: None,
        notes: None,
    };

    let free = executing_work_order(&db).await;
    crate::wo::labor::add_labor_entry(&db, labour(free.id))
        .await
        .expect("no requirement: accepted");

    let wo = executing_work_order(&db).await;
    require_on_wo(&db, wo.id, cert(&db, "HAB-T").await).await;
    let refused = crate::wo::labor::add_labor_entry(&db, labour(wo.id))
        .await
        .expect_err("unlinked login on a job with requirements");
    assert_eq!(codes(refused), vec!["QUALIFICATION_PERSON_UNKNOWN".to_string()]);

    // The same work order, back in draft, goes through planning (the responsible check).
    exec(
        &db,
        &format!(
            "UPDATE work_orders SET status_id = (SELECT id FROM work_order_statuses WHERE code = 'draft') WHERE id = {}",
            wo.id
        ),
    )
    .await;
    let wo = crate::wo::workflow::actions::submit::submit_wo(
        &db,
        crate::wo::workflow::actions::submit::WoSubmitInput {
            wo_id: wo.id,
            actor_id: actor,
            expected_row_version: wo.row_version,
        },
    )
    .await
    .expect("submit");
    let refused = crate::wo::workflow::actions::assign::emergency_reassign(
        &db,
        crate::wo::workflow::actions::assign::WoEmergencyReassignInput {
            wo_id: wo.id,
            actor_id: actor,
            expected_row_version: wo.row_version,
            assigned_team_id: None,
            primary_responsible_id: Some(actor),
            override_reason: "Responsable de garde".into(),
            shift_class_version_id: None,
            clear_shift: false,
        },
    )
    .await
    .expect_err("unlinked responsible");
    assert_eq!(codes(refused), vec!["QUALIFICATION_PERSON_UNKNOWN".to_string()]);

    // Labour recorded before the requirement existed: readiness names the unlinked login.
    exec(
        &db,
        &format!(
            "INSERT INTO work_order_interveners (work_order_id, intervener_id, hours_worked) VALUES ({}, {actor}, 1.0)",
            wo.id
        ),
    )
    .await;
    let assessment = crate::qualification::gate::assess_work_order(&db, wo.id)
        .await
        .expect("assessment");
    assert!(!assessment.ok);
    assert_eq!(assessment.unidentified.len(), 1);
    assert_eq!(assessment.unidentified[0].role, "labor");
    let report = crate::wo::workflow::readiness::evaluate_wo_readiness(&db, wo.id)
        .await
        .expect("readiness");
    let crew = report.checks.iter().find(|c| c.code == "crew_qualified").expect("rule");
    assert_eq!(crew.outcome, "fail");
    assert!(crew
        .message
        .as_deref()
        .unwrap_or_default()
        .contains("fiche du personnel"));
}

/// Separation of duties: a supervisor cannot waive their own qualification gap.
#[tokio::test]
async fn nobody_overrides_their_own_qualification_gap() {
    let db = setup().await;
    let tech = person(&db, "H-1").await;
    let wo = work_order(&db).await;
    require_on_wo(&db, wo.id, cert(&db, "HAB-T").await).await;
    let own = QualificationOverrideInput {
        reason: "Je connais l'installation, pas de risque".into(),
        approved_by_id: TECH_USER,
    };
    let refused = enforce_work_order_assignment(&db, tech, wo.id, Some(&own))
        .await
        .expect_err("self override");
    assert_eq!(codes(refused), vec!["QUALIFICATION_OVERRIDE_SELF".to_string()]);
    assert_eq!(audit_overrides(&db).await, 0);
    override_on_wo(&db, tech, wo.id).await;
    assert_eq!(audit_overrides(&db).await, 1);
}

/// A login with no personnel card on a work order with requirements is not stuck: another
/// authorised supervisor records an override for that login on that work order (audited, never
/// the login itself); a requirement added later blocks it again.
#[tokio::test]
async fn an_account_without_a_personnel_card_can_be_overridden_on_a_work_order() {
    use crate::qualification::gate::{list_overrides, record_account_work_order_override, QualificationOverrideFilter};

    let db = setup().await;
    let actor = admin(&db).await;
    let labour = |wo_id: i64| crate::wo::labor::AddLaborInput {
        wo_id,
        intervener_id: actor,
        skill_id: None,
        started_at: Some(yesterday(8)),
        ended_at: Some(yesterday(10)),
        hours_worked: None,
        hourly_rate: None,
        notes: None,
    };
    let wo = executing_work_order(&db).await;
    require_on_wo(&db, wo.id, cert(&db, "HAB-T").await).await;

    // The refusal names both ways out.
    let refused = crate::wo::labor::add_labor_entry(&db, labour(wo.id))
        .await
        .expect_err("unlinked login");
    match refused {
        AppError::OrgValidationFailed(issues) => {
            assert_eq!(issues[0].code, "QUALIFICATION_PERSON_UNKNOWN");
            assert!(issues[0].message.contains("personnel record"), "{}", issues[0].message);
            assert!(issues[0].message.contains("override"), "{}", issues[0].message);
        }
        other => panic!("expected coded issues, got {other:?}"),
    }

    // Not by the login itself.
    let own = QualificationOverrideInput {
        reason: "Intervention urgente sous ma responsabilité".into(),
        approved_by_id: actor,
    };
    let refused = record_account_work_order_override(&db, actor, wo.id, &own)
        .await
        .expect_err("self override");
    assert_eq!(codes(refused), vec!["QUALIFICATION_OVERRIDE_SELF".to_string()]);
    // A login linked to a personnel record is overridden as the person.
    let linked = record_account_work_order_override(
        &db,
        TECH_USER,
        wo.id,
        &QualificationOverrideInput {
            reason: "Intervention urgente sous contrôle".into(),
            approved_by_id: actor,
        },
    )
    .await
    .expect_err("linked login");
    assert_eq!(codes(linked), vec!["QUALIFICATION_OVERRIDE_USE_PERSON".to_string()]);
    assert_eq!(audit_overrides(&db).await, 0);

    // Another supervisor lets it work.
    let by_supervisor = QualificationOverrideInput {
        reason: "Intérimaire encadré par le chef d'équipe habilité".into(),
        approved_by_id: TECH_USER,
    };
    record_account_work_order_override(&db, actor, wo.id, &by_supervisor)
        .await
        .expect("override recorded");
    assert_eq!(audit_overrides(&db).await, 1);
    crate::wo::labor::add_labor_entry(&db, labour(wo.id))
        .await
        .expect("accepted under the override");
    let assessment = crate::qualification::gate::assess_work_order(&db, wo.id)
        .await
        .expect("assessment");
    assert!(assessment.unidentified.is_empty(), "{:?}", assessment.unidentified);
    let again = record_account_work_order_override(&db, actor, wo.id, &by_supervisor)
        .await
        .expect_err("already covered");
    assert_eq!(codes(again), vec!["QUALIFICATION_OVERRIDE_NOT_NEEDED".to_string()]);
    let log = list_overrides(
        &db,
        QualificationOverrideFilter {
            work_order_id: Some(wo.id),
            ..Default::default()
        },
    )
    .await
    .expect("log");
    assert_eq!(log.len(), 1);
    assert_eq!(log[0].user_id, Some(actor));
    assert_eq!(log[0].personnel_id, None);
    assert_eq!(log[0].gaps[0].status, "unverifiable");

    // A requirement added afterwards is not covered: refused again.
    require_on_wo(&db, wo.id, cert(&db, "LOTO-T").await).await;
    let refused = crate::wo::labor::add_labor_entry(&db, labour(wo.id))
        .await
        .expect_err("new requirement");
    assert_eq!(codes(refused), vec!["QUALIFICATION_PERSON_UNKNOWN".to_string()]);
}

// ═══════════════════════════════════════════════════════════════════════════════
// Start and resume (CMMS Advisor 2026-12-22)
// ═══════════════════════════════════════════════════════════════════════════════

/// A work order ready to start, assigned by `assignment` (the SET list of its people columns).
async fn ready_work_order(db: &DatabaseConnection, assignment: &str) -> i64 {
    let wo = work_order(db).await;
    exec(
        db,
        &format!(
            "UPDATE work_orders SET status_id = (SELECT id FROM work_order_statuses WHERE code = 'ready'), \
             {assignment} WHERE id = {}",
            wo.id
        ),
    )
    .await;
    wo.id
}

/// A crew with the technician of `setup` as a member.
async fn crew_of_the_technician(db: &DatabaseConnection) -> i64 {
    exec(
        db,
        "INSERT INTO teams (entity_sync_id, code, name, team_type, status, created_at, updated_at) \
         VALUES ('hook-crew', 'EQ-S', 'Équipe de jour', 'maintenance', 'active', datetime('now'), datetime('now'))",
    )
    .await;
    let team = scalar_i64(db, "SELECT id FROM teams WHERE code = 'EQ-S'").await;
    let tech = person(db, "H-1").await;
    exec(
        db,
        &format!(
            "INSERT INTO personnel_team_assignments (personnel_id, team_id, valid_from) \
             VALUES ({tech}, {team}, '2020-01-01')"
        ),
    )
    .await;
    team
}

/// The technician's verified certificate, valid until `days` from today (negative: expired).
async fn set_certificate(db: &DatabaseConnection, ct: i64, days: i64) -> String {
    let expires = (chrono::Utc::now().date_naive() + chrono::Duration::days(days)).to_string();
    let tech = person(db, "H-1").await;
    exec(
        db,
        &format!("DELETE FROM personnel_certifications WHERE personnel_id = {tech} AND certification_type_id = {ct}"),
    )
    .await;
    exec(
        db,
        &format!(
            "INSERT INTO personnel_certifications (entity_sync_id, personnel_id, certification_type_id, issued_at, \
             expires_at, verification_status, row_version) \
             VALUES ('{}', {tech}, {ct}, '2020-01-01', '{expires}', 'verified', 1)",
            uuid::Uuid::new_v4()
        ),
    )
    .await;
    expires
}

async fn row_version(db: &DatabaseConnection, wo: i64) -> i64 {
    scalar_i64(db, &format!("SELECT row_version FROM work_orders WHERE id = {wo}")).await
}

async fn start(db: &DatabaseConnection, wo: i64, actor: i64) -> Result<crate::wo::domain::WorkOrder, AppError> {
    crate::wo::execution::start_wo(
        db,
        crate::wo::execution::WoStartInput {
            wo_id: wo,
            actor_id: actor,
            expected_row_version: row_version(db, wo).await,
        },
    )
    .await
}

async fn pause(db: &DatabaseConnection, wo: i64, actor: i64) {
    crate::wo::execution::pause_wo(
        db,
        crate::wo::execution::WoPauseInput {
            wo_id: wo,
            actor_id: actor,
            expected_row_version: row_version(db, wo).await,
            delay_reason_id: scalar_i64(
                db,
                "SELECT rv.id FROM reference_values rv JOIN reference_sets rs ON rs.id = rv.set_id \
                 JOIN reference_domains rd ON rd.id = rs.domain_id WHERE UPPER(rd.code) = 'WORK.DELAY_REASONS' \
                 AND rs.status = 'published' AND rv.code = 'no_parts'",
            )
            .await,
            comment: None,
        },
    )
    .await
    .expect("pause");
}

async fn resume(db: &DatabaseConnection, wo: i64, actor: i64) -> Result<crate::wo::domain::WorkOrder, AppError> {
    crate::wo::execution::resume_wo(
        db,
        crate::wo::execution::WoResumeInput {
            wo_id: wo,
            actor_id: actor,
            expected_row_version: row_version(db, wo).await,
            estimated_remaining_hours: None,
        },
    )
    .await
}

/// What a start or a resume writes: the work order's status, version and start, its waits, its
/// transition log and its events.
async fn written(db: &DatabaseConnection, wo: i64) -> Vec<i64> {
    let mut out = Vec::new();
    for sql in [
        format!("SELECT status_id FROM work_orders WHERE id = {wo}"),
        format!("SELECT row_version FROM work_orders WHERE id = {wo}"),
        format!("SELECT COUNT(actual_start) FROM work_orders WHERE id = {wo}"),
        format!("SELECT COUNT(*) FROM work_order_delay_segments WHERE work_order_id = {wo} AND ended_at IS NULL"),
        "SELECT COUNT(*) FROM wo_state_transition_log".to_string(),
        "SELECT COUNT(*) FROM wo_action_events".to_string(),
    ] {
        out.push(scalar_i64(db, &sql).await);
    }
    out
}

/// Assigned to a crew only, nobody was checked at the assignment: a member who lacks the
/// qualification is refused when they start, nothing is written, and they start once they hold it.
#[tokio::test]
async fn a_crew_member_without_the_qualification_does_not_start_a_crew_work_order() {
    let db = setup().await;
    let hab = cert(&db, "HAB-T").await;
    let team = crew_of_the_technician(&db).await;
    let wo = ready_work_order(&db, &format!("assigned_team_id = {team}")).await;
    require_on_wo(&db, wo, hab).await;

    let before = written(&db, wo).await;
    let refused = start(&db, wo, TECH_USER).await.expect_err("unqualified crew member");
    assert_eq!(
        codes(refused),
        vec![
            "QUALIFICATION_MISSING".to_string(),
            "QUALIFICATION_GATE_BLOCKED".to_string()
        ]
    );
    assert_eq!(written(&db, wo).await, before, "nothing written");

    set_certificate(&db, hab, 30).await;
    let started = start(&db, wo, TECH_USER).await.expect("qualified crew member");
    assert_eq!(started.status_code.as_deref(), Some("in_progress"));
}

/// A certificate valid at the assignment and expired since: refused at the start and at the
/// resume, with its expiry date, nothing written; renewed, both pass.
#[tokio::test]
async fn a_certificate_expired_since_the_assignment_refuses_the_start_and_the_resume() {
    let db = setup().await;
    let hab = cert(&db, "HAB-T").await;
    let wo = ready_work_order(&db, &format!("primary_responsible_id = {TECH_USER}")).await;
    require_on_wo(&db, wo, hab).await;
    set_certificate(&db, hab, 30).await;
    crate::qualification::gate::enforce_user_on_work_order(&db, TECH_USER, wo)
        .await
        .expect("qualified at the assignment");

    let expired_on = set_certificate(&db, hab, -1).await;
    let before = written(&db, wo).await;
    match start(&db, wo, TECH_USER).await.expect_err("expired at the start") {
        AppError::OrgValidationFailed(issues) => {
            assert_eq!(issues[0].code, "QUALIFICATION_EXPIRED");
            assert_eq!(
                issues[0].params.get("qualification").map(String::as_str),
                Some("Habilitation BR")
            );
            assert_eq!(issues[0].params.get("expiresAt"), Some(&expired_on));
        }
        other => panic!("expected coded issues, got {other:?}"),
    }
    assert_eq!(written(&db, wo).await, before, "nothing written at the start");

    set_certificate(&db, hab, 30).await;
    start(&db, wo, TECH_USER).await.expect("renewed: started");
    pause(&db, wo, TECH_USER).await;

    set_certificate(&db, hab, -1).await;
    let before = written(&db, wo).await;
    let refused = resume(&db, wo, TECH_USER).await.expect_err("expired at the resume");
    assert_eq!(codes(refused)[0], "QUALIFICATION_EXPIRED");
    assert_eq!(written(&db, wo).await, before, "nothing written at the resume");

    set_certificate(&db, hab, 30).await;
    let resumed = resume(&db, wo, TECH_USER).await.expect("renewed: resumed");
    assert_eq!(resumed.status_code.as_deref(), Some("in_progress"));
}

/// The supervisor's override recorded on the work order covers the start and the resume.
#[tokio::test]
async fn an_override_lets_the_assignee_start_and_resume() {
    let db = setup().await;
    let tech = person(&db, "H-1").await;
    let wo = ready_work_order(&db, &format!("primary_responsible_id = {TECH_USER}")).await;
    require_on_wo(&db, wo, cert(&db, "HAB-T").await).await;
    start(&db, wo, TECH_USER).await.expect_err("no override yet");

    override_on_wo(&db, tech, wo).await;
    start(&db, wo, TECH_USER).await.expect("started under the override");
    pause(&db, wo, TECH_USER).await;
    resume(&db, wo, TECH_USER).await.expect("resumed under the override");
    assert_eq!(audit_overrides(&db).await, 1, "one override, recorded once");
}

/// No requirement set by the plant: nothing changes, for a person with no certificate and for a
/// login with no personnel record.
#[tokio::test]
async fn without_a_requirement_the_start_and_the_resume_are_unchanged() {
    let db = setup().await;
    for user in [TECH_USER, admin(&db).await] {
        let wo = ready_work_order(&db, &format!("primary_responsible_id = {user}")).await;
        start(&db, wo, user).await.expect("started");
        pause(&db, wo, user).await;
        resume(&db, wo, user).await.expect("resumed");
    }
}

/// A planner starting and resuming the work of others is not checked (they are when hours are
/// booked); the same planner, when also a member of the crew, does the work and is checked.
#[tokio::test]
async fn a_planner_starts_for_others_but_is_checked_as_a_crew_member() {
    let db = setup().await;
    let hab = cert(&db, "HAB-T").await;
    let planner = admin(&db).await;
    let wo = ready_work_order(
        &db,
        &format!("primary_responsible_id = {TECH_USER}, planner_id = {planner}"),
    )
    .await;
    require_on_wo(&db, wo, hab).await;
    start(&db, wo, planner).await.expect("started for the assignee");
    pause(&db, wo, planner).await;
    resume(&db, wo, planner).await.expect("resumed for the assignee");

    let team = crew_of_the_technician(&db).await;
    let wo = ready_work_order(&db, &format!("assigned_team_id = {team}, planner_id = {TECH_USER}")).await;
    require_on_wo(&db, wo, hab).await;
    let refused = start(&db, wo, TECH_USER).await.expect_err("planner and crew member");
    assert_eq!(codes(refused)[0], "QUALIFICATION_MISSING");
}

/// An assignee whose login has no personnel record cannot be checked: refused where the work order
/// requires qualifications.
#[tokio::test]
async fn an_assignee_without_a_personnel_card_does_not_start_where_qualifications_are_required() {
    let db = setup().await;
    let assignee = admin(&db).await;
    let wo = ready_work_order(&db, &format!("primary_responsible_id = {assignee}")).await;
    require_on_wo(&db, wo, cert(&db, "HAB-T").await).await;
    let refused = start(&db, wo, assignee).await.expect_err("unlinked login");
    assert_eq!(codes(refused), vec!["QUALIFICATION_PERSON_UNKNOWN".to_string()]);
}

async fn reopen(
    db: &DatabaseConnection,
    wo: i64,
    actor: i64,
    target: &str,
) -> Result<crate::wo::domain::WorkOrder, AppError> {
    crate::wo::closeout::reopen_wo(
        db,
        crate::wo::closeout::WoReopenInput {
            wo_id: wo,
            actor_id: actor,
            expected_row_version: row_version(db, wo).await,
            reason: "La fuite est revenue".into(),
            target_status: Some(target.into()),
            estimated_remaining_hours: None,
        },
    )
    .await
}

/// A completed work order assigned to the technician, who lacks what it requires.
async fn completed_work_order(db: &DatabaseConnection) -> i64 {
    let wo = ready_work_order(db, &format!("primary_responsible_id = {TECH_USER}")).await;
    require_on_wo(db, wo, cert(db, "HAB-T").await).await;
    exec(
        db,
        &format!(
            "UPDATE work_orders SET status_id = (SELECT id FROM work_order_statuses WHERE code = 'completed') \
             WHERE id = {wo}"
        ),
    )
    .await;
    wo
}

/// Reopening to in progress restarts the work: the assignee is judged as at the start, and passes
/// under the supervisor's override.
#[tokio::test]
async fn an_unqualified_assignee_reopens_to_in_progress_only_under_an_override() {
    let db = setup().await;
    let wo = completed_work_order(&db).await;
    let before = written(&db, wo).await;
    let refused = reopen(&db, wo, TECH_USER, "in_progress")
        .await
        .expect_err("unqualified assignee");
    assert_eq!(codes(refused)[0], "QUALIFICATION_MISSING");
    assert_eq!(written(&db, wo).await, before, "nothing written");

    override_on_wo(&db, person(&db, "H-1").await, wo).await;
    let reopened = reopen(&db, wo, TECH_USER, "in_progress")
        .await
        .expect("under the override");
    assert_eq!(reopened.status_code.as_deref(), Some("in_progress"));
}

/// A supervisor reopening the work of others is not checked, nor is a reopening to planning.
#[tokio::test]
async fn a_reopening_for_others_or_to_planning_is_not_checked() {
    let db = setup().await;
    let wo = completed_work_order(&db).await;
    reopen(&db, wo, admin(&db).await, "in_progress")
        .await
        .expect("for the assignee");
    let wo = completed_work_order(&db).await;
    reopen(&db, wo, TECH_USER, "planning").await.expect("to planning");
}

/// What the supervisor reads before the start is what the start judges: the crew member it would
/// refuse, then nobody blocked once the override is recorded; nothing without a requirement.
#[tokio::test]
async fn the_people_a_start_would_refuse_are_shown_to_the_supervisor() {
    use crate::qualification::gate::{people_starting_work_order, record_account_work_order_override};

    let db = setup().await;
    let tech = person(&db, "H-1").await;
    let team = crew_of_the_technician(&db).await;
    let assignee = admin(&db).await;
    let wo = ready_work_order(
        &db,
        &format!("assigned_team_id = {team}, primary_responsible_id = {assignee}"),
    )
    .await;
    let shown = people_starting_work_order(&db, wo).await.expect("no requirement");
    assert!(shown.people.is_empty() && shown.unidentified.is_empty(), "{shown:?}");

    require_on_wo(&db, wo, cert(&db, "HAB-T").await).await;
    let shown = people_starting_work_order(&db, wo).await.expect("shown");
    assert_eq!(shown.people.len(), 1);
    assert_eq!(shown.people[0].personnel_id, tech);
    assert!(!shown.people[0].qualified);
    assert_eq!(shown.people[0].gaps[0].status, "missing");
    let accounts: Vec<i64> = shown.unidentified.iter().map(|u| u.user_id).collect();
    assert_eq!(accounts, vec![assignee], "the assignee has no personnel card");

    override_on_wo(&db, tech, wo).await;
    record_account_work_order_override(
        &db,
        assignee,
        wo,
        &QualificationOverrideInput {
            reason: "Encadré sur place par le chef d'équipe".into(),
            approved_by_id: TECH_USER,
        },
    )
    .await
    .expect("account override");
    let shown = people_starting_work_order(&db, wo).await.expect("shown");
    assert!(shown.people[0].qualified && shown.people[0].override_info.is_some());
    assert!(shown.unidentified.is_empty());
    start(&db, wo, assignee).await.expect("started under the override");
}

/// The permit gate speaks first: a missing permit is never hidden by the qualification refusal.
#[tokio::test]
async fn a_missing_permit_is_said_before_the_qualification() {
    let db = setup().await;
    let wo = ready_work_order(
        &db,
        &format!("primary_responsible_id = {TECH_USER}, requires_permit = 1"),
    )
    .await;
    require_on_wo(&db, wo, cert(&db, "HAB-T").await).await;
    let refused = start(&db, wo, TECH_USER)
        .await
        .expect_err("no permit, no qualification");
    assert_eq!(codes(refused), vec!["PERMIT_REQUIRED_TO_START".to_string()]);
}

async fn crew_check(db: &DatabaseConnection, wo: i64) -> (String, bool, String) {
    let report = crate::wo::workflow::readiness::evaluate_wo_readiness(db, wo)
        .await
        .expect("readiness");
    let crew = report
        .checks
        .into_iter()
        .find(|c| c.code == "crew_qualified")
        .expect("rule");
    (crew.outcome, crew.blocking, crew.message.unwrap_or_default())
}

/// A crew member is judged when they start, so the pre-start check judges them too: nobody able to
/// start blocks it; otherwise it does not tick, names who would be refused and does not block.
#[tokio::test]
async fn the_readiness_check_judges_the_crew_the_start_judges() {
    let db = setup().await;
    let hab = cert(&db, "HAB-T").await;
    let team = crew_of_the_technician(&db).await;
    let wo = ready_work_order(&db, &format!("assigned_team_id = {team}")).await;
    require_on_wo(&db, wo, hab).await;

    let (outcome, blocking, message) = crew_check(&db, wo).await;
    assert_eq!((outcome.as_str(), blocking), ("fail", true), "{message}");
    assert!(
        message.contains("Nadia Technicienne") && message.contains("Habilitation BR"),
        "{message}"
    );

    // A second member who may do the work (by override): it can start, the first still cannot.
    let other = person(&db, "EXT-9").await;
    exec(
        &db,
        &format!(
            "INSERT INTO user_accounts (id, entity_sync_id, username, display_name, identity_mode, is_active, \
             is_admin, force_password_change, personnel_id, created_at, updated_at) \
             VALUES (3, 'hook-user-3', 'yacine', 'Yacine', 'local', 1, 0, 0, {other}, datetime('now'), datetime('now'))"
        ),
    )
    .await;
    exec(
        &db,
        &format!(
            "INSERT INTO personnel_team_assignments (personnel_id, team_id, valid_from) \
             VALUES ({other}, {team}, '2020-01-01')"
        ),
    )
    .await;
    override_on_wo(&db, other, wo).await;

    let (outcome, blocking, message) = crew_check(&db, wo).await;
    assert_eq!((outcome.as_str(), blocking), ("fail", false), "{message}");
    assert!(
        message.contains("Nadia Technicienne") && !message.contains("Yacine"),
        "{message}"
    );
    start(&db, wo, TECH_USER).await.expect_err("as the check says");

    set_certificate(&db, hab, 30).await;
    assert_eq!(crew_check(&db, wo).await.0, "pass");
}
