//! OT cost flow into the budget, through the real close-out and reopen of a work order:
//! - S1 close posts the OT's labour, parts (ledger issue − return at average cost), contractor
//!   receipts and other costs once, by bucket, and writes the same figures on the OT;
//! - S2 an OT whose cost centre cannot be resolved settles `pending` (no actual), and Finance
//!   posts it once the asset has a cost centre;
//! - S3 reopen reverses the posted actuals; the second close posts the new cycle once;
//! - S4 budget periods: a closed month refuses postings, an unfinished month cannot be closed, a
//!   month with a pending settlement cannot be closed;
//! - S5 cockpit shows budget / committed / actual / forecast and drills down to the OT and PO;
//! - S8 hours without a rate keep the settlement pending; S9 a receipt after the close is booked
//!   once as a late cost and reversed with the settlement; S10 two devices settling the same close
//!   are counted once; S11 a foreign-currency contract is valued in the tenant currency; S12 a
//!   cancelled OT is settled only when it consumed something; S13 an issue made offline before the
//!   close and synced after the settlement is booked once as a late cost; S14 a rate-card change
//!   after the close never reprices work already done, only new labour is a difference; S15 a
//!   settlement synced before its actuals books no delta until they arrive; S16 a cancelled OT that
//!   consumed something without a currency is a visible pending settlement; S17 the fiscal-year
//!   start month is validated and locked once postings exist; S18 a sync pass books no late cost
//!   by itself (a PC joining the plant pushed hundreds of them, in nobody's name): Finance's
//!   catch-up books it, in the name of the person who runs it; S19 the catch-up waits until this PC
//!   has synchronised since it started and applied what it received, and the worklist counts the
//!   settled OTs whose costs wait for it; S20 a cost that arrives after the close while the
//!   settlement is pending leaves one total on every screen, print and PC; S21 the catch-up says how
//!   many settled OTs still wait when the budget cannot take their late costs, and why.

use chrono::{Datelike, Local};
use sea_orm::{ConnectionTrait, DatabaseConnection, DbBackend, Statement};

use crate::finance::cockpit::{self, BudgetCockpitDrilldownFilter, BudgetCockpitFilter};
use crate::finance::periods::{self, CloseBudgetPeriodInput, ReopenBudgetPeriodInput};
use crate::finance::settlement;
use crate::finance::wo_costing;
use crate::inventory::domain::{
    InventoryArticleInput, InventoryReturnInput, InventoryStockAdjustInput, IssueStockRequest,
};
use crate::wo::closeout::{
    self, SaveFailureDetailInput, SaveVerificationInput, UpdateWoRcaInput, WoCloseInput, WoReopenInput,
};
use crate::wo::domain::{WoCancelInput, WoCreateInput};
use crate::wo::execution::{self, WoAssignInput, WoMechCompleteInput, WoPlanInput, WoStartInput};
use crate::wo::labor::{self, AddLaborInput};
use crate::wo::workflow::actions::mark_ready::{mark_wo_ready, WoMarkReadyInput};
use crate::wo::workflow::actions::submit::{submit_wo, WoSubmitInput};

const CC_CODE: &str = "CC-MNT-PMP";

// ── Fixtures ───────────────────────────────────────────────────────────────────────────────

/// Migrated and seeded database (shared template copy; foreign keys on).
async fn setup() -> DatabaseConnection {
    crate::db::test_db::seeded().await
}

async fn exec(db: &DatabaseConnection, sql: &str, values: Vec<sea_orm::Value>) {
    db.execute(Statement::from_sql_and_values(DbBackend::Sqlite, sql, values))
        .await
        .expect("exec");
}

async fn scalar_i64(db: &DatabaseConnection, sql: &str, values: Vec<sea_orm::Value>) -> i64 {
    db.query_one(Statement::from_sql_and_values(DbBackend::Sqlite, sql, values))
        .await
        .expect("query")
        .expect("row")
        .try_get_by_index::<i64>(0)
        .expect("i64")
}

async fn scalar_f64(db: &DatabaseConnection, sql: &str, values: Vec<sea_orm::Value>) -> f64 {
    db.query_one(Statement::from_sql_and_values(DbBackend::Sqlite, sql, values))
        .await
        .expect("query")
        .expect("row")
        .try_get_by_index::<f64>(0)
        .expect("f64")
}

fn close_to(a: f64, b: f64) -> bool {
    (a - b).abs() < 0.01
}

/// Calendar year of today in local time (budget periods follow the plant's calendar).
fn this_year() -> i64 {
    i64::from(Local::now().year())
}

async fn admin_id(db: &DatabaseConnection) -> i64 {
    scalar_i64(
        db,
        "SELECT id FROM user_accounts WHERE username = 'admin' LIMIT 1",
        vec![],
    )
    .await
}

async fn verifier_id(db: &DatabaseConnection) -> i64 {
    exec(
        db,
        "INSERT OR IGNORE INTO user_accounts (entity_sync_id, username, display_name, identity_mode, password_hash,
             is_active, is_admin, force_password_change, failed_login_attempts, created_at, updated_at, row_version)
         VALUES ('fin-verifier', 'fin_verifier', 'Verifier', 'local', 'x', 1, 0, 0, 0,
                 strftime('%Y-%m-%dT%H:%M:%SZ','now'), strftime('%Y-%m-%dT%H:%M:%SZ','now'), 1)",
        vec![],
    )
    .await;
    scalar_i64(
        db,
        "SELECT id FROM user_accounts WHERE username = 'fin_verifier'",
        vec![],
    )
    .await
}

/// Site, pump asset (optionally on a cost centre), the cost centre and an approved budget for
/// this year: labour 1 200, parts 600, services 2 400 (annual lines).
async fn seed_plant(db: &DatabaseConnection, asset_cost_center: Option<&str>) {
    exec(
        db,
        "INSERT OR IGNORE INTO org_structure_models (id, entity_sync_id, version_number, status, created_at, updated_at)
         VALUES (1, 'fin-model', 1, 'active', datetime('now'), datetime('now'))",
        vec![],
    )
    .await;
    exec(
        db,
        "INSERT OR IGNORE INTO org_node_types (id, entity_sync_id, structure_model_id, code, label, is_active,
             created_at, updated_at)
         VALUES (1, 'fin-type', 1, 'SITE', 'Site', 1, datetime('now'), datetime('now'))",
        vec![],
    )
    .await;
    exec(
        db,
        "INSERT OR IGNORE INTO org_nodes (id, entity_sync_id, code, name, node_type_id, status, ancestor_path, depth,
             created_at, updated_at, structure_model_id)
         VALUES (1, 'fin-site', 'SITE-1', 'Site', 1, 'active', '/1/', 0, datetime('now'), datetime('now'), 1)",
        vec![],
    )
    .await;
    exec(
        db,
        "INSERT OR IGNORE INTO equipment (id, entity_sync_id, asset_id_code, name, lifecycle_status,
             installed_at_node_id, cost_center_code, replacement_value, created_at, updated_at)
         VALUES (1, 'fin-eq-1', 'PMP-001', 'Pompe alimentation', 'active_in_service', 1, ?, 20000.0,
                 datetime('now'), datetime('now'))",
        vec![asset_cost_center.map(str::to_string).into()],
    )
    .await;
    exec(
        db,
        "INSERT INTO cost_centers (entity_sync_id, code, name, is_active) VALUES ('fin-cc', ?, 'Maintenance pompes', 1)",
        vec![CC_CODE.into()],
    )
    .await;
    let currency = crate::inventory::fx::tenant_currency(db)
        .await
        .expect("tenant currency");
    exec(
        db,
        "INSERT INTO budget_versions (entity_sync_id, fiscal_year, scenario_type, version_no, status, currency_code, title)
         VALUES ('fin-bv', ?, 'approved', 1, 'approved', ?, 'Budget maintenance')",
        vec![this_year().into(), currency.into()],
    )
    .await;
    let version = scalar_i64(
        db,
        "SELECT id FROM budget_versions WHERE entity_sync_id = 'fin-bv'",
        vec![],
    )
    .await;
    let cc = cost_center_id(db).await;
    for (bucket, amount) in [("labor", 1200.0), ("parts", 600.0), ("services", 2400.0)] {
        exec(
            db,
            "INSERT INTO budget_lines (budget_version_id, cost_center_id, period_month, budget_bucket, planned_amount,
                 source_basis)
             VALUES (?, ?, NULL, ?, ?, 'manual')",
            vec![version.into(), cc.into(), bucket.into(), amount.into()],
        )
        .await;
    }
}

async fn cost_center_id(db: &DatabaseConnection) -> i64 {
    scalar_i64(db, "SELECT id FROM cost_centers WHERE code = ?", vec![CC_CODE.into()]).await
}

async fn lookup_id(db: &DatabaseConnection, domain_key: &str) -> i64 {
    scalar_i64(
        db,
        "SELECT lv.id FROM lookup_values lv JOIN lookup_domains ld ON ld.id = lv.domain_id
         WHERE ld.domain_key = ? AND lv.is_active = 1 AND lv.deleted_at IS NULL
         ORDER BY lv.sort_order ASC, lv.id ASC LIMIT 1",
        vec![domain_key.into()],
    )
    .await
}

/// Stock article "bearing": 10 in the main bin at 5.00 (weighted-average cost 5.00).
async fn bearing_article(db: &DatabaseConnection) -> (i64, i64) {
    let input = InventoryArticleInput {
        article_code: "ROUL-6205".to_string(),
        article_name: "Roulement 6205".to_string(),
        family_id: None,
        unit_value_id: crate::reference::units::unit_id_by_code(db, "U").await.expect("unit U"),
        criticality_value_id: None,
        stocking_type_value_id: lookup_id(db, "inventory.stocking_type").await,
        tax_category_value_id: lookup_id(db, "inventory.tax_category").await,
        procurement_category_value_id: None,
        preferred_warehouse_id: None,
        preferred_location_id: None,
        min_stock: 0.0,
        max_stock: None,
        reorder_point: 0.0,
        safety_stock: 0.0,
        manufacturer_name: None,
        manufacturer_part_number: None,
        oem_part_number: None,
        replenishment_policy_code: None,
        economic_order_qty: None,
        minimum_order_qty: None,
        maximum_order_qty: None,
        order_multiple_qty: None,
        lead_time_days: None,
        review_period_days: None,
        abc_class_code: None,
        xyz_class_code: None,
        is_critical_spare: None,
        requires_expiration: Some(false),
        shelf_life_days: None,
        requires_batch_tracking: Some(false),
        is_active: Some(true),
        barcode: None,
        requires_serial_tracking: Some(false),
    };
    let article_id = crate::inventory::queries::create_article(db, input)
        .await
        .expect("article")
        .id;
    let location_id = scalar_i64(
        db,
        "SELECT id FROM stock_locations WHERE code = 'MAIN-BIN' LIMIT 1",
        vec![],
    )
    .await;
    crate::inventory::queries::adjust_stock_costed(
        db,
        InventoryStockAdjustInput {
            article_id,
            location_id,
            delta_qty: 10.0,
            reason_code: Some("ENTREE_ACHAT".to_string()),
            notes: None,
            source_ref: None,
        },
        Some(5.0),
    )
    .await
    .expect("stock in");
    (article_id, location_id)
}

async fn wo_row_version(db: &DatabaseConnection, wo_id: i64) -> i64 {
    scalar_i64(
        db,
        "SELECT row_version FROM work_orders WHERE id = ?",
        vec![wo_id.into()],
    )
    .await
}

/// Corrective OT on the pump, in progress, with 2 h of labour at 50.00.
async fn wo_in_progress(db: &DatabaseConnection) -> i64 {
    let actor = admin_id(db).await;
    let wo = crate::wo::queries::create_work_order(
        db,
        WoCreateInput {
            type_code: "corrective".into(),
            equipment_id: Some(1),
            location_id: None,
            source_di_id: None,
            source_inspection_anomaly_id: None,
            source_ram_ishikawa_diagram_id: None,
            source_ishikawa_flow_node_id: None,
            source_rca_cause_text: None,
            entity_id: None,
            planner_id: None,
            urgency_code: Some("normal".into()),
            subtype_code: None,
            title: "Fuite garniture pompe".into(),
            description: None,
            notes: None,
            planned_start: None,
            planned_end: None,
            shift: None,
            expected_duration_hours: Some(2.0),
            creator_id: actor,
            requires_permit: None,
        },
    )
    .await
    .expect("create WO");
    let wo = submit_wo(
        db,
        WoSubmitInput {
            wo_id: wo.id,
            actor_id: actor,
            expected_row_version: wo.row_version,
        },
    )
    .await
    .expect("submit");
    let wo = execution::plan_wo(
        db,
        WoPlanInput {
            wo_id: wo.id,
            actor_id: actor,
            expected_row_version: wo.row_version,
            planner_id: Some(actor),
            planned_start: Some("2026-04-10T08:00:00Z".to_string()),
            planned_end: Some("2026-04-10T16:00:00Z".to_string()),
            shift: None,
            shift_class_version_id: None,
            clear_shift: false,
            expected_duration_hours: Some(2.0),
            planned_crew_size: None,
            clear_crew_size: false,
            planned_downtime_hours: None,
            urgency_code: None,
        },
    )
    .await
    .expect("plan");
    let wo = execution::assign_wo(
        db,
        WoAssignInput {
            wo_id: wo.id,
            actor_id: actor,
            expected_row_version: wo.row_version,
            assigned_team_id: None,
            primary_responsible_id: Some(actor),
            scheduled_at: None,
            override_reason: "test".to_string(),
        },
    )
    .await
    .expect("assign");
    let wo = mark_wo_ready(
        db,
        WoMarkReadyInput {
            wo_id: wo.id,
            actor_id: actor,
            expected_row_version: wo.row_version,
        },
    )
    .await
    .expect("ready");
    let wo = execution::start_wo(
        db,
        WoStartInput {
            wo_id: wo.id,
            actor_id: actor,
            expected_row_version: wo.row_version,
            paper_permit_confirmed: false,
        },
    )
    .await
    .expect("start");
    add_labour(db, wo.id, 2.0, "2026-04-10T08:00:00Z", "2026-04-10T10:00:00Z").await;
    wo.id
}

async fn add_labour(db: &DatabaseConnection, wo_id: i64, hours: f64, from: &str, to: &str) {
    add_labour_at(db, wo_id, hours, from, to, Some(50.0)).await;
}

async fn add_labour_at(db: &DatabaseConnection, wo_id: i64, hours: f64, from: &str, to: &str, rate: Option<f64>) {
    labor::add_labor_entry(
        db,
        AddLaborInput {
            wo_id,
            intervener_id: admin_id(db).await,
            skill_id: None,
            started_at: Some(from.into()),
            ended_at: Some(to.into()),
            hours_worked: Some(hours),
            hourly_rate: rate,
            notes: None,
        },
    )
    .await
    .expect("labour");
}

/// Parts: 3 bearings issued at 5.00, 1 returned → 10.00. Contractor: rewinding received 300.00.
/// Open material order (2 × 40.00) stays a commitment. Other: 50.00 entered on the OT.
async fn add_costs(db: &DatabaseConnection, wo_id: i64) {
    let actor = admin_id(db).await;
    let (article_id, location_id) = bearing_article(db).await;
    let issued = crate::inventory::issue::issue_stock(
        db,
        IssueStockRequest {
            article_id,
            location_id,
            quantity: 3.0,
            work_order_id: Some(wo_id),
            reservation_id: None,
            lot_id: None,
            notes: None,
            actor_id: Some(actor),
            entered_unit_value_id: None,
        },
    )
    .await
    .expect("issue to OT");
    crate::inventory::queries::return_reserved_stock(
        db,
        InventoryReturnInput {
            reservation_id: issued.reservation_id,
            quantity: 1.0,
            notes: Some("non utilisé".into()),
        },
    )
    .await
    .expect("return");

    exec(
        db,
        "INSERT INTO purchase_orders (po_number, status, approved_at) VALUES ('PO-FIN-1', 'PARTIALLY_RECEIVED', datetime('now'))",
        vec![],
    )
    .await;
    let po = scalar_i64(
        db,
        "SELECT id FROM purchase_orders WHERE po_number = 'PO-FIN-1'",
        vec![],
    )
    .await;
    exec(
        db,
        "INSERT INTO purchase_order_lines (purchase_order_id, article_id, ordered_qty, received_qty, unit_price,
             demand_source_type, demand_source_id, status)
         VALUES (?, ?, 1, 1, 300.0, 'WORK_ORDER', ?, 'CLOSED'),
                (?, ?, 2, 0, 40.0, 'WORK_ORDER_PART', ?, 'OPEN')",
        vec![
            po.into(),
            article_id.into(),
            wo_id.into(),
            po.into(),
            article_id.into(),
            wo_id.into(),
        ],
    )
    .await;
    let service_line = scalar_i64(
        db,
        "SELECT id FROM purchase_order_lines WHERE purchase_order_id = ? AND demand_source_type = 'WORK_ORDER'",
        vec![po.into()],
    )
    .await;
    exec(
        db,
        "INSERT INTO goods_receipts (gr_number, purchase_order_id, status) VALUES ('GR-FIN-1', ?, 'posted')",
        vec![po.into()],
    )
    .await;
    let gr = scalar_i64(db, "SELECT id FROM goods_receipts WHERE gr_number = 'GR-FIN-1'", vec![]).await;
    exec(
        db,
        "INSERT INTO goods_receipt_lines (goods_receipt_id, po_line_id, article_id, location_id, received_qty,
             accepted_qty, unit_price, unit_cost_tenant)
         VALUES (?, ?, ?, ?, 1, 1, 300.0, 300.0)",
        vec![gr.into(), service_line.into(), article_id.into(), location_id.into()],
    )
    .await;

    crate::wo::costs::update_service_cost(
        db,
        wo_id,
        50.0,
        crate::wo::closeout::wo_row_version(db, wo_id)
            .await
            .expect("wo row_version"),
        actor,
    )
    .await
    .expect("other cost");
}

async fn complete_and_close(db: &DatabaseConnection, wo_id: i64) {
    let actor = admin_id(db).await;
    let verifier = verifier_id(db).await;
    let has_detail = scalar_i64(
        db,
        "SELECT COUNT(*) FROM work_order_failure_details WHERE work_order_id = ?",
        vec![wo_id.into()],
    )
    .await;
    if has_detail == 0 {
        crate::wo::parts::confirm_no_parts_used(db, wo_id, actor)
            .await
            .expect("parts confirmed");
        let symptom_id = crate::di::reference_catalog::resolve_di_symptom_id_by_code(db, "vibration")
            .await
            .expect("symptom lookup")
            .expect("seeded symptom");
        closeout::save_failure_detail(
            db,
            SaveFailureDetailInput {
                wo_id,
                expected_row_version: crate::wo::closeout::wo_row_version(db, wo_id)
                    .await
                    .expect("wo row_version"),
                symptom_id: Some(symptom_id),
                failure_mode_id: None,
                failure_cause_id: None,
                failure_effect_id: None,
                is_temporary_repair: false,
                is_permanent_repair: true,
                cause_not_determined: true,
                notes: Some("Garniture mécanique usée".into()),
            },
        )
        .await
        .expect("failure detail");
        closeout::update_wo_rca(
            db,
            UpdateWoRcaInput {
                wo_id,
                expected_row_version: crate::wo::closeout::wo_row_version(db, wo_id)
                    .await
                    .expect("wo row_version"),
                root_cause_summary: Some("Usure".into()),
                corrective_action_summary: Some("Remplacement garniture".into()),
            },
        )
        .await
        .expect("rca");
    }
    let wo = execution::complete_wo_mechanically(
        db,
        WoMechCompleteInput {
            wo_id,
            actor_id: actor,
            expected_row_version: wo_row_version(db, wo_id).await,
            actual_end: None,
            actual_duration_hours: None,
            conclusion: None,
        },
    )
    .await
    .expect("complete");
    let (_v, wo) = closeout::save_verification(
        db,
        SaveVerificationInput {
            wo_id,
            verified_by_id: verifier,
            result: "pass".into(),
            return_to_service_confirmed: true,
            recurrence_risk_level: Some("low".into()),
            notes: None,
            expected_row_version: wo.row_version,
        },
    )
    .await
    .expect("verify");
    let closed = closeout::close_wo(
        db,
        WoCloseInput {
            wo_id,
            actor_id: actor,
            expected_row_version: wo.row_version,
            ..Default::default()
        },
    )
    .await
    .expect("close");
    assert_eq!(closed.status_code.as_deref(), Some("closed"));
}

async fn reopen(db: &DatabaseConnection, wo_id: i64) {
    closeout::reopen_wo(
        db,
        WoReopenInput {
            wo_id,
            actor_id: admin_id(db).await,
            expected_row_version: wo_row_version(db, wo_id).await,
            reason: "Fuite revenue".into(),
            target_status: None,
            estimated_remaining_hours: None,
            paper_permit_confirmed: false,
        },
    )
    .await
    .expect("reopen");
}

async fn settled(db: &DatabaseConnection, wo_id: i64, bucket: &str) -> f64 {
    scalar_f64(
        db,
        "SELECT COALESCE(SUM(amount_base), 0.0) FROM budget_actuals
         WHERE source_type = 'wo_settlement' AND work_order_id = ? AND budget_bucket = ?",
        vec![wo_id.into(), bucket.into()],
    )
    .await
}

async fn net_actuals(db: &DatabaseConnection, wo_id: i64) -> f64 {
    scalar_f64(
        db,
        "SELECT COALESCE(SUM(amount_base), 0.0) FROM budget_actuals WHERE work_order_id = ?",
        vec![wo_id.into()],
    )
    .await
}

async fn actual_rows(db: &DatabaseConnection, wo_id: i64) -> i64 {
    scalar_i64(
        db,
        "SELECT COUNT(*) FROM budget_actuals WHERE work_order_id = ?",
        vec![wo_id.into()],
    )
    .await
}

// ── Tests ──────────────────────────────────────────────────────────────────────────────────

#[tokio::test]
async fn s1_close_posts_each_cost_once_and_writes_it_on_the_ot() {
    let db = setup().await;
    seed_plant(&db, Some(CC_CODE)).await;
    let wo_id = wo_in_progress(&db).await;
    add_costs(&db, wo_id).await;

    let before = wo_costing::compute_wo_cost_breakdown(&db, wo_id)
        .await
        .expect("breakdown");
    assert!(close_to(before.labor.actual, 100.0), "labour {:?}", before.labor);
    assert!(
        close_to(before.parts.actual, 10.0),
        "parts = issue − return at average cost: {:?}",
        before.parts_lines
    );
    assert!(
        close_to(before.services.actual, 300.0),
        "contractor receipt {:?}",
        before.services
    );
    assert!(close_to(before.other.actual, 50.0));
    assert!(
        close_to(before.parts.committed, 80.0),
        "open material order {:?}",
        before.parts
    );
    assert_eq!(before.cost_center.as_ref().map(|c| c.source.as_str()), Some("asset"));

    complete_and_close(&db, wo_id).await;

    let s = settlement::active_settlement(&db, wo_id)
        .await
        .expect("query")
        .expect("settlement");
    assert_eq!(s.status, "posted", "{s:?}");
    assert_eq!(s.cost_center_code.as_deref(), Some(CC_CODE));
    assert!(close_to(s.total_amount, 460.0), "{s:?}");
    assert!(close_to(settled(&db, wo_id, "labor").await, 100.0));
    assert!(close_to(settled(&db, wo_id, "parts").await, 10.0));
    assert!(close_to(settled(&db, wo_id, "services").await, 300.0));
    assert!(close_to(settled(&db, wo_id, "other").await, 50.0));
    let total_cost = scalar_f64(
        &db,
        "SELECT total_cost FROM work_orders WHERE id = ?",
        vec![wo_id.into()],
    )
    .await;
    assert!(
        close_to(total_cost, 460.0),
        "OT carries the settled total, got {total_cost}"
    );

    // Idempotent: settling the same close again books nothing new.
    let rows = actual_rows(&db, wo_id).await;
    let again = settlement::settle_closed_work_order(&db, wo_id, admin_id(&db).await)
        .await
        .expect("settle again");
    assert_eq!(again.id, s.id);
    assert_eq!(actual_rows(&db, wo_id).await, rows);
}

#[tokio::test]
async fn s2_without_cost_centre_settlement_is_pending_then_posted_by_finance() {
    let db = setup().await;
    seed_plant(&db, None).await;
    let wo_id = wo_in_progress(&db).await;
    complete_and_close(&db, wo_id).await;

    let s = settlement::active_settlement(&db, wo_id)
        .await
        .expect("query")
        .expect("settlement");
    assert_eq!(s.status, "pending");
    assert_eq!(s.pending_reason.as_deref(), Some(settlement::PENDING_NO_COST_CENTER));
    assert!(close_to(s.total_amount, 100.0), "figures kept on the pending row");
    assert_eq!(actual_rows(&db, wo_id).await, 0, "nothing booked while pending");
    let view = cockpit::get_budget_cockpit(
        &db,
        BudgetCockpitFilter {
            fiscal_year: this_year(),
            ..Default::default()
        },
    )
    .await
    .expect("cockpit");
    assert_eq!(view.pending_settlements, 1, "pending is visible in Finance");

    // Fixing the cause (asset on a cost centre) and retrying posts it.
    exec(
        &db,
        "UPDATE equipment SET cost_center_code = ? WHERE id = 1",
        vec![CC_CODE.into()],
    )
    .await;
    let posted = settlement::retry_pending_settlement(&db, s.id, admin_id(&db).await)
        .await
        .expect("retry");
    assert_eq!(posted.status, "posted");
    assert!(close_to(settled(&db, wo_id, "labor").await, 100.0));
    assert!(
        settlement::retry_pending_settlement(&db, s.id, admin_id(&db).await)
            .await
            .is_err(),
        "a posted settlement cannot be retried"
    );
}

#[tokio::test]
async fn s3_reopen_reverses_and_second_close_posts_once() {
    let db = setup().await;
    seed_plant(&db, Some(CC_CODE)).await;
    let wo_id = wo_in_progress(&db).await;
    complete_and_close(&db, wo_id).await;
    assert!(close_to(settled(&db, wo_id, "labor").await, 100.0));

    reopen(&db, wo_id).await;
    let net = net_actuals(&db, wo_id).await;
    assert!(close_to(net, 0.0), "reversal nets the posted cost to 0, got {net}");
    assert!(settlement::active_settlement(&db, wo_id)
        .await
        .expect("query")
        .is_none());
    let reversed = scalar_i64(
        &db,
        "SELECT COUNT(*) FROM wo_cost_settlements WHERE work_order_id = ? AND status = 'reversed'",
        vec![wo_id.into()],
    )
    .await;
    assert_eq!(reversed, 1);

    // One more hour after reopening, then close again: only the new cycle is posted.
    add_labour(&db, wo_id, 1.0, "2026-04-11T08:00:00Z", "2026-04-11T09:00:00Z").await;
    complete_and_close(&db, wo_id).await;

    let s = settlement::active_settlement(&db, wo_id)
        .await
        .expect("query")
        .expect("second settlement");
    assert_eq!(s.status, "posted");
    assert_eq!(s.settlement_cycle, 1);
    let net = net_actuals(&db, wo_id).await;
    assert!(close_to(net, 150.0), "net = second cycle only (3 h × 50), got {net}");
}

#[tokio::test]
async fn s4_closed_periods_refuse_postings_and_wait_for_pending_settlements() {
    let db = setup().await;
    seed_plant(&db, Some(CC_CODE)).await;
    let wo_id = wo_in_progress(&db).await;
    let last_year = this_year() - 1;
    let actor = admin_id(&db).await;

    assert_eq!(
        periods::first_open_month_from(&db, last_year, 3).await.expect("open"),
        Some(3)
    );
    periods::close_budget_period(
        &db,
        actor,
        CloseBudgetPeriodInput {
            fiscal_year: last_year,
            period_month: 3,
            notes: Some("Clôture mars".into()),
        },
    )
    .await
    .expect("close March of last year");
    assert!(!periods::is_period_open(&db, last_year, 3).await.expect("status"));
    assert_eq!(
        periods::first_open_month_from(&db, last_year, 3).await.expect("open"),
        Some(4),
        "settlements move to the next open month"
    );
    assert!(periods::ensure_period_open(&db, last_year, 3).await.is_err());

    // The current month has not ended: it cannot be closed.
    let month = i64::from(Local::now().month());
    assert!(periods::close_budget_period(
        &db,
        actor,
        CloseBudgetPeriodInput {
            fiscal_year: this_year(),
            period_month: month,
            notes: None,
        },
    )
    .await
    .is_err());

    // A month with a pending settlement cannot be closed.
    exec(
        &db,
        "INSERT INTO wo_cost_settlements (entity_sync_id, work_order_id, settlement_cycle, status, pending_reason,
             fiscal_year, currency_code, closed_at, created_at, updated_at)
         VALUES ('pend-1', ?, 0, 'pending', 'no_cost_center', ?, 'DZD', ?, datetime('now'), datetime('now'))",
        vec![
            wo_id.into(),
            last_year.into(),
            format!("{last_year}-05-15T10:00:00Z").into(),
        ],
    )
    .await;
    let blocked = periods::close_budget_period(
        &db,
        actor,
        CloseBudgetPeriodInput {
            fiscal_year: last_year,
            period_month: 5,
            notes: None,
        },
    )
    .await;
    assert!(blocked.is_err(), "pending settlement blocks the close");

    let reopened = periods::reopen_budget_period(
        &db,
        actor,
        ReopenBudgetPeriodInput {
            fiscal_year: last_year,
            period_month: 3,
            reason: "Facture tardive".into(),
        },
    )
    .await
    .expect("reopen");
    assert_eq!(reopened[2].status, "open");
}

#[tokio::test]
async fn s5_cockpit_compares_budget_commitment_actual_and_drills_to_documents() {
    let db = setup().await;
    seed_plant(&db, Some(CC_CODE)).await;
    let wo_id = wo_in_progress(&db).await;
    add_costs(&db, wo_id).await;
    complete_and_close(&db, wo_id).await;

    let view = cockpit::get_budget_cockpit(
        &db,
        BudgetCockpitFilter {
            fiscal_year: this_year(),
            ..Default::default()
        },
    )
    .await
    .expect("cockpit");
    let cc = cost_center_id(&db).await;
    let row = |bucket: &str| {
        view.rows
            .iter()
            .find(|r| r.cost_center_id == cc && r.bucket == bucket)
            .cloned()
            .expect("row")
    };
    let services = row("services");
    assert!(close_to(services.budget, 2400.0));
    assert!(close_to(services.actual, 300.0));
    let parts = row("parts");
    assert!(
        close_to(parts.committed, 80.0),
        "open PO for the OT is committed: {parts:?}"
    );
    assert!(parts.forecast >= parts.actual + parts.committed - 0.01);
    assert!(close_to(view.totals.actual, 460.0), "{:?}", view.totals);

    let drill = cockpit::get_budget_cockpit_drilldown(
        &db,
        BudgetCockpitDrilldownFilter {
            fiscal_year: this_year(),
            budget_version_id: None,
            cost_center_id: cc,
            bucket: Some("parts".into()),
            period_month: None,
            limit: None,
            offset: None,
        },
    )
    .await
    .expect("drilldown");
    assert!(drill.actuals.iter().any(|a| a.work_order_id == Some(wo_id)));
    // The drill-down's total is the cockpit figure, whatever the page shows.
    assert_eq!(drill.actuals_total, i64::try_from(drill.actuals.len()).unwrap());
    assert!(
        close_to(drill.actuals_amount, parts.actual),
        "{} vs {}",
        drill.actuals_amount,
        parts.actual
    );
    let first_page = cockpit::get_budget_cockpit_drilldown(
        &db,
        BudgetCockpitDrilldownFilter {
            fiscal_year: this_year(),
            budget_version_id: None,
            cost_center_id: cc,
            bucket: Some("parts".into()),
            period_month: None,
            limit: Some(1),
            offset: Some(0),
        },
    )
    .await
    .expect("page");
    assert_eq!(first_page.actuals.len(), 1.min(drill.actuals.len()));
    assert_eq!(
        first_page.actuals_total, drill.actuals_total,
        "the total does not depend on the page"
    );
    assert!(close_to(first_page.actuals_amount, drill.actuals_amount));
    assert!(drill
        .commitments
        .iter()
        .any(|c| c.kind == "purchase_order" && c.reference == "PO-FIN-1"));

    let assets = crate::finance::asset_costs::list_asset_cost_history(&db, Default::default())
        .await
        .expect("asset costs");
    let pump = assets.rows.iter().find(|r| r.equipment_id == 1).expect("pump");
    assert!(close_to(pump.lifetime_cost, 460.0));
    assert!(close_to(pump.cost_12m_to_rav_pct.expect("rav"), 2.3));
    assert_eq!(pump.corrective_work_orders, 1);
}

#[test]
fn forecast_at_completion_follows_the_year() {
    // Past year: what was spent.
    assert!(close_to(
        cockpit::forecast_at_completion(2024, 2026, 1000.0, 0.0, 50.0, 800.0),
        800.0
    ));
    // Current year: actual + committed + budget of the months left.
    assert!(close_to(
        cockpit::forecast_at_completion(2026, 2026, 1200.0, 300.0, 100.0, 700.0),
        1100.0
    ));
    // Future year: the budget unless commitments already exceed it.
    assert!(close_to(
        cockpit::forecast_at_completion(2027, 2026, 1000.0, 0.0, 1500.0, 0.0),
        1500.0
    ));
}

#[tokio::test]
async fn s6_cost_categories_and_variance_reasons_come_from_the_reference_data() {
    use crate::finance::reference_catalog::{
        is_active_code, list_finance_catalogs, DOMAIN_COST_CATEGORIES, DOMAIN_VARIANCE_REASONS,
    };
    let db = setup().await;

    let catalogs = list_finance_catalogs(&db).await.expect("catalogs");
    let codes: Vec<&str> = catalogs.cost_categories.iter().map(|v| v.code.as_str()).collect();
    for settled in ["labor", "parts", "services", "other"] {
        assert!(codes.contains(&settled), "{settled} seeded: {codes:?}");
    }
    assert!(catalogs.cost_categories.iter().all(|v| v.is_system && v.is_active));
    assert!(catalogs
        .variance_reasons
        .iter()
        .any(|v| v.code == "labor_overrun" && v.description.as_deref() == Some("Labour overrun")));

    // The categories settlement posts to are locked for tenants.
    let domain = crate::reference::domains::list_reference_domains(&db)
        .await
        .expect("domains")
        .into_iter()
        .find(|d| d.code == DOMAIN_COST_CATEGORIES)
        .expect("cost category domain");
    assert!(crate::reference::governance::system_values_locked(&domain));

    // A category the plant has not defined is refused until it exists in the reference data.
    assert!(!is_active_code(&db, DOMAIN_COST_CATEGORIES, "energy")
        .await
        .expect("lookup"));
    exec(
        &db,
        "INSERT INTO reference_values (entity_sync_id, set_id, code, label, sort_order, is_active)
         SELECT 'energy-cat', rs.id, 'energy', 'Énergie', 99, 1
           FROM reference_sets rs JOIN reference_domains d ON d.id = rs.domain_id
          WHERE d.code = ? AND rs.status = 'published'",
        vec![DOMAIN_COST_CATEGORIES.into()],
    )
    .await;
    assert!(is_active_code(&db, DOMAIN_COST_CATEGORIES, "energy")
        .await
        .expect("lookup"));
    assert!(!is_active_code(&db, DOMAIN_VARIANCE_REASONS, "made_up")
        .await
        .expect("lookup"));
}

#[tokio::test]
async fn s7_fiscal_year_start_month_dates_settlements_in_fiscal_periods() {
    let db = setup().await;
    seed_plant(&db, Some(CC_CODE)).await;
    exec(
        &db,
        "UPDATE app_settings SET setting_value_json = '7' WHERE setting_key = 'locale.fiscal_year_start_month'",
        vec![],
    )
    .await;
    let now = Local::now();
    let (fy, period) = crate::finance::fiscal::fiscal_period(i64::from(now.year()), i64::from(now.month()), 7);
    // The approved budget must belong to the fiscal year the close falls in.
    exec(
        &db,
        "UPDATE budget_versions SET fiscal_year = ? WHERE entity_sync_id = 'fin-bv'",
        vec![fy.into()],
    )
    .await;
    let wo_id = wo_in_progress(&db).await;
    complete_and_close(&db, wo_id).await;
    let s = settlement::active_settlement(&db, wo_id)
        .await
        .expect("query")
        .expect("settlement");
    assert_eq!(s.status, "posted", "{s:?}");
    assert_eq!((s.fiscal_year, s.period_month), (Some(fy), Some(period)));

    let months = periods::list_budget_periods(&db, fy).await.expect("periods");
    assert_eq!(months[0].calendar_month, 7, "period 1 is July");
    assert_eq!(months[11].calendar_month, 6, "period 12 is June");
}

#[tokio::test]
async fn s8_unpriced_labour_keeps_the_settlement_pending_until_it_has_a_rate() {
    let db = setup().await;
    seed_plant(&db, Some(CC_CODE)).await;
    let wo_id = wo_in_progress(&db).await;
    // One hour by a technician with no rate on the entry and no rate card.
    add_labour_at(&db, wo_id, 1.0, "2026-04-10T10:00:00Z", "2026-04-10T11:00:00Z", None).await;
    complete_and_close(&db, wo_id).await;

    let s = settlement::active_settlement(&db, wo_id)
        .await
        .expect("query")
        .expect("settlement");
    assert_eq!(s.status, "pending", "{s:?}");
    assert_eq!(s.pending_reason.as_deref(), Some(settlement::PENDING_UNPRICED_LABOR));
    assert!(close_to(s.unpriced_labor_hours, 1.0));
    assert_eq!(actual_rows(&db, wo_id).await, 0, "no partial labour is booked");

    // The rate is entered: Finance's retry posts the whole labour.
    exec(
        &db,
        "UPDATE work_order_interveners SET hourly_rate = 40.0 WHERE work_order_id = ? AND hourly_rate IS NULL",
        vec![wo_id.into()],
    )
    .await;
    let posted = settlement::retry_pending_settlement(&db, s.id, admin_id(&db).await)
        .await
        .expect("retry");
    assert_eq!(posted.status, "posted", "{posted:?}");
    assert!(close_to(settled(&db, wo_id, "labor").await, 140.0));
}

#[tokio::test]
async fn s9_a_receipt_after_the_close_is_booked_once_as_a_late_cost() {
    let db = setup().await;
    seed_plant(&db, Some(CC_CODE)).await;
    let wo_id = wo_in_progress(&db).await;
    add_costs(&db, wo_id).await;
    complete_and_close(&db, wo_id).await;
    let actor = admin_id(&db).await;
    let s = settlement::active_settlement(&db, wo_id)
        .await
        .expect("query")
        .expect("settlement");
    assert!(close_to(net_actuals(&db, wo_id).await, 460.0));

    // The contractor's last unit is received after the OT was closed.
    let line = scalar_i64(
        &db,
        "SELECT id FROM purchase_order_lines WHERE demand_source_type = 'WORK_ORDER' AND demand_source_id = ?",
        vec![wo_id.into()],
    )
    .await;
    let gr = scalar_i64(
        &db,
        "SELECT id FROM goods_receipts WHERE gr_number = 'GR-FIN-1'",
        vec![],
    )
    .await;
    exec(
        &db,
        "INSERT INTO goods_receipt_lines (goods_receipt_id, po_line_id, article_id, location_id, received_qty,
             accepted_qty, unit_price, unit_cost_tenant)
         SELECT ?, ?, article_id, location_id, 1, 1, 120.0, 120.0
           FROM goods_receipt_lines WHERE goods_receipt_id = ? LIMIT 1",
        vec![gr.into(), line.into(), gr.into()],
    )
    .await;
    assert_eq!(
        settlement::work_orders_of_receipt(&db, gr).await.expect("receipt OTs"),
        vec![wo_id]
    );

    let booked = settlement::post_late_costs(&db, wo_id, actor).await.expect("late");
    assert!(close_to(booked, 120.0), "late receipt booked, got {booked}");
    let rows = actual_rows(&db, wo_id).await;
    // The hook and the catch-up run again: nothing is booked twice.
    settlement::post_late_costs_best_effort(&db, &[wo_id], actor, true).await;
    assert_eq!(
        settlement::post_all_late_costs(&db, actor)
            .await
            .expect("catch-up")
            .work_orders_booked,
        0
    );
    assert_eq!(actual_rows(&db, wo_id).await, rows);
    assert!(close_to(net_actuals(&db, wo_id).await, 580.0));
    assert!(close_to(
        settlement::late_cost_total(&db, &s.entity_sync_id)
            .await
            .expect("late total"),
        120.0
    ));
    let view = settlement::get_wo_cost_view(&db, wo_id, true).await.expect("view");
    assert!(close_to(view.late_cost_total, 120.0));
    let total_cost = scalar_f64(
        &db,
        "SELECT total_cost FROM work_orders WHERE id = ?",
        vec![wo_id.into()],
    )
    .await;
    assert!(
        close_to(total_cost, 580.0),
        "the OT carries the late cost, got {total_cost}"
    );

    // Reopening reverses the settlement and its late cost together.
    reopen(&db, wo_id).await;
    let net = net_actuals(&db, wo_id).await;
    assert!(close_to(net, 0.0), "settlement and late cost reversed, got {net}");
}

/// Copies an OT's settlement and actuals from one device's database into another's, the way the
/// sync applies rows (insert keyed on `entity_sync_id`, an existing identity is kept).
async fn exchange_settlement_rows(from: &DatabaseConnection, to: &DatabaseConnection, wo_id: i64) {
    let settlements = from
        .query_all(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT entity_sync_id, work_order_id, settlement_cycle, status, currency_code, total_amount, closed_at
             FROM wo_cost_settlements WHERE work_order_id = ?",
            [wo_id.into()],
        ))
        .await
        .expect("settlements");
    for r in settlements {
        exec(
            to,
            "INSERT OR IGNORE INTO wo_cost_settlements (entity_sync_id, work_order_id, settlement_cycle, status,
                 currency_code, total_amount, closed_at, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))",
            vec![
                r.try_get::<String>("", "entity_sync_id").expect("sync").into(),
                r.try_get::<i64>("", "work_order_id").expect("wo").into(),
                r.try_get::<i64>("", "settlement_cycle").expect("cycle").into(),
                r.try_get::<String>("", "status").expect("status").into(),
                r.try_get::<String>("", "currency_code").expect("currency").into(),
                r.try_get::<f64>("", "total_amount").expect("total").into(),
                r.try_get::<Option<String>>("", "closed_at").expect("closed").into(),
            ],
        )
        .await;
    }
    let actuals = from
        .query_all(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT entity_sync_id, budget_version_id, cost_center_id, period_month, budget_bucket, amount_source,
                    source_currency, amount_base, base_currency, source_type, source_id, posting_status
             FROM budget_actuals WHERE work_order_id = ?",
            [wo_id.into()],
        ))
        .await
        .expect("actuals");
    for r in actuals {
        exec(
            to,
            "INSERT OR IGNORE INTO budget_actuals (entity_sync_id, budget_version_id, cost_center_id, period_month,
                 budget_bucket, amount_source, source_currency, amount_base, base_currency, source_type, source_id,
                 work_order_id, posting_status, row_version, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, datetime('now'), datetime('now'))",
            vec![
                r.try_get::<String>("", "entity_sync_id").expect("sync").into(),
                r.try_get::<i64>("", "budget_version_id").expect("version").into(),
                r.try_get::<i64>("", "cost_center_id").expect("cc").into(),
                r.try_get::<i64>("", "period_month").expect("month").into(),
                r.try_get::<String>("", "budget_bucket").expect("bucket").into(),
                r.try_get::<f64>("", "amount_source").expect("amount").into(),
                r.try_get::<String>("", "source_currency").expect("currency").into(),
                r.try_get::<f64>("", "amount_base").expect("base").into(),
                r.try_get::<String>("", "base_currency").expect("base currency").into(),
                r.try_get::<String>("", "source_type").expect("type").into(),
                r.try_get::<String>("", "source_id").expect("source").into(),
                wo_id.into(),
                r.try_get::<String>("", "posting_status").expect("status").into(),
            ],
        )
        .await;
    }
}

#[tokio::test]
async fn s10_two_devices_settling_the_same_close_are_counted_once() {
    // Two devices hold the same OT (same sync identity) and each closes it offline.
    let device_a = setup().await;
    let device_b = setup().await;
    let mut wo_ids = Vec::new();
    for db in [&device_a, &device_b] {
        seed_plant(db, Some(CC_CODE)).await;
        let wo_id = wo_in_progress(db).await;
        exec(
            db,
            "UPDATE work_orders SET entity_sync_id = 'wo-shared-0042' WHERE id = ?",
            vec![wo_id.into()],
        )
        .await;
        complete_and_close(db, wo_id).await;
        wo_ids.push(wo_id);
    }
    assert_eq!(wo_ids[0], wo_ids[1], "same seeding, same local id");
    let wo_id = wo_ids[0];
    let sync_a = settlement::active_settlement(&device_a, wo_id)
        .await
        .expect("query")
        .expect("a")
        .entity_sync_id;
    let sync_b = settlement::active_settlement(&device_b, wo_id)
        .await
        .expect("query")
        .expect("b")
        .entity_sync_id;
    assert_eq!(
        sync_a, sync_b,
        "the settlement identity comes from the OT and its close cycle"
    );

    // The sync brings B's rows to A: they collapse onto A's, the budget counts the OT once.
    let rows_before = actual_rows(&device_a, wo_id).await;
    exchange_settlement_rows(&device_b, &device_a, wo_id).await;
    assert_eq!(actual_rows(&device_a, wo_id).await, rows_before);
    assert!(close_to(net_actuals(&device_a, wo_id).await, 100.0));
    let s = settlement::active_settlement(&device_a, wo_id)
        .await
        .expect("query")
        .expect("settlement");
    assert!(!s.duplicate_active, "{s:?}");
}

#[tokio::test]
async fn s11_a_foreign_currency_contract_is_valued_in_the_tenant_currency() {
    let db = setup().await;
    seed_plant(&db, Some(CC_CODE)).await;
    let wo_id = wo_in_progress(&db).await;
    let (article_id, location_id) = bearing_article(&db).await;
    // Rewinding ordered from a European workshop: 2 × 100 EUR, one received at 145 DZD / EUR.
    exec(
        &db,
        "INSERT INTO purchase_orders (po_number, status, currency_code, approved_at)
         VALUES ('PO-FIN-EUR', 'PARTIALLY_RECEIVED', 'EUR', datetime('now'))",
        vec![],
    )
    .await;
    let po = scalar_i64(
        &db,
        "SELECT id FROM purchase_orders WHERE po_number = 'PO-FIN-EUR'",
        vec![],
    )
    .await;
    exec(
        &db,
        "INSERT INTO purchase_order_lines (purchase_order_id, article_id, ordered_qty, received_qty, unit_price,
             demand_source_type, demand_source_id, status)
         VALUES (?, ?, 2, 1, 100.0, 'WORK_ORDER', ?, 'OPEN')",
        vec![po.into(), article_id.into(), wo_id.into()],
    )
    .await;
    let line = scalar_i64(
        &db,
        "SELECT id FROM purchase_order_lines WHERE purchase_order_id = ?",
        vec![po.into()],
    )
    .await;
    exec(
        &db,
        "INSERT INTO goods_receipts (gr_number, purchase_order_id, status) VALUES ('GR-FIN-EUR', ?, 'posted')",
        vec![po.into()],
    )
    .await;
    let gr = scalar_i64(
        &db,
        "SELECT id FROM goods_receipts WHERE gr_number = 'GR-FIN-EUR'",
        vec![],
    )
    .await;
    exec(
        &db,
        "INSERT INTO goods_receipt_lines (goods_receipt_id, po_line_id, article_id, location_id, received_qty,
             accepted_qty, unit_price, unit_cost_tenant)
         VALUES (?, ?, ?, ?, 1, 1, 100.0, 14500.0)",
        vec![gr.into(), line.into(), article_id.into(), location_id.into()],
    )
    .await;

    let b = wo_costing::compute_wo_cost_breakdown(&db, wo_id)
        .await
        .expect("breakdown");
    assert!(
        close_to(b.services.actual, 14500.0),
        "received in DZD: {:?}",
        b.services
    );
    assert!(
        close_to(b.services.committed, 14500.0),
        "open unit at the receipt rate: {:?}",
        b.services
    );
    complete_and_close(&db, wo_id).await;
    assert!(close_to(settled(&db, wo_id, "services").await, 14500.0));
}

#[tokio::test]
async fn s12_a_cancelled_ot_is_settled_only_when_it_consumed_something() {
    let db = setup().await;
    seed_plant(&db, Some(CC_CODE)).await;
    let actor = admin_id(&db).await;

    // Cancelled after 2 h of work: the labour is charged.
    let worked = wo_in_progress(&db).await;
    crate::wo::queries::cancel_work_order(
        &db,
        WoCancelInput {
            id: worked,
            expected_row_version: wo_row_version(&db, worked).await,
            actor_id: actor,
            cancel_reason: "Équipement remplacé".into(),
        },
    )
    .await
    .expect("cancel");
    let s = settlement::active_settlement(&db, worked)
        .await
        .expect("query")
        .expect("settlement");
    assert_eq!(s.status, "posted", "{s:?}");
    assert!(close_to(settled(&db, worked, "labor").await, 100.0));

    // Cancelled before any work: nothing to settle.
    let idle = wo_in_progress(&db).await;
    exec(
        &db,
        "DELETE FROM work_order_interveners WHERE work_order_id = ?",
        vec![idle.into()],
    )
    .await;
    crate::wo::queries::cancel_work_order(
        &db,
        WoCancelInput {
            id: idle,
            expected_row_version: wo_row_version(&db, idle).await,
            actor_id: actor,
            cancel_reason: "Doublon".into(),
        },
    )
    .await
    .expect("cancel");
    assert!(settlement::active_settlement(&db, idle).await.expect("query").is_none());
    assert_eq!(actual_rows(&db, idle).await, 0);
}

async fn late_parts(db: &DatabaseConnection, wo_id: i64) -> f64 {
    scalar_f64(
        db,
        "SELECT COALESCE(SUM(amount_base), 0.0) FROM budget_actuals
         WHERE source_type = 'wo_late_cost' AND work_order_id = ? AND budget_bucket = 'parts'",
        vec![wo_id.into()],
    )
    .await
}

#[tokio::test]
async fn s13_an_issue_made_offline_before_the_close_and_synced_after_it_is_booked_once() {
    let db = setup().await;
    seed_plant(&db, Some(CC_CODE)).await;
    let wo_id = wo_in_progress(&db).await;
    add_costs(&db, wo_id).await;
    complete_and_close(&db, wo_id).await;
    assert!(close_to(net_actuals(&db, wo_id).await, 460.0));

    // The storekeeper's tablet issued 5 bearings to the OT before the close, offline: the movement
    // reaches this device after the settlement, dated before it.
    exec(
        &db,
        "INSERT INTO inventory_transactions (entity_sync_id, article_id, warehouse_id, location_id, movement_type,
             quantity, source_type, source_id, unit_cost, extended_cost, performed_at, created_at)
         SELECT 'offline-issue-1', article_id, warehouse_id, location_id, 'ISSUE', 5, 'WORK_ORDER', ?, 5.0, 25.0,
                '2026-04-10T09:30:00Z', '2026-04-10T09:30:00Z'
           FROM inventory_transactions WHERE movement_type = 'ISSUE' LIMIT 1",
        vec![wo_id.into()],
    )
    .await;
    // Finance's catch-up books it, in the name of the person who runs it.
    let finance = admin_id(&db).await;
    assert_eq!(
        settlement::post_all_late_costs(&db, finance)
            .await
            .expect("catch-up")
            .work_orders_booked,
        1
    );
    assert!(
        close_to(late_parts(&db, wo_id).await, 25.0),
        "difference booked on parts"
    );
    assert!(close_to(net_actuals(&db, wo_id).await, 485.0));

    // The catch-up again, the inventory hook: still booked once.
    let rows = actual_rows(&db, wo_id).await;
    assert_eq!(
        settlement::post_all_late_costs(&db, finance)
            .await
            .expect("catch-up")
            .work_orders_booked,
        0
    );
    settlement::post_late_costs_best_effort(&db, &[wo_id], finance, true).await;
    assert_eq!(actual_rows(&db, wo_id).await, rows);
    assert!(close_to(late_parts(&db, wo_id).await, 25.0));
}

/// Puts the admin account on the register with a rate card in force since January.
async fn give_admin_a_rate(db: &DatabaseConnection, labor_rate: f64, overtime_rate: f64) -> i64 {
    exec(
        db,
        "INSERT INTO personnel (employee_code, full_name, availability_status) VALUES ('T-FIN', 'Karim Benali', 'available')",
        vec![],
    )
    .await;
    let person = scalar_i64(db, "SELECT id FROM personnel WHERE employee_code = 'T-FIN'", vec![]).await;
    exec(
        db,
        "UPDATE user_accounts SET personnel_id = ? WHERE id = ?",
        vec![person.into(), admin_id(db).await.into()],
    )
    .await;
    exec(
        db,
        "INSERT INTO personnel_rate_cards (personnel_id, effective_from, labor_rate, overtime_rate, source_type)
         VALUES (?, '2026-01-01', ?, ?, 'manual')",
        vec![person.into(), labor_rate.into(), overtime_rate.into()],
    )
    .await;
    person
}

/// The completion window compares plan and actual with the figures of the cost table, before any
/// total is stored on the OT.
#[tokio::test]
async fn plan_adherence_compares_the_costs_of_the_cost_table() {
    let db = setup().await;
    seed_plant(&db, Some(CC_CODE)).await;
    give_admin_a_rate(&db, 850.0, 1275.0).await;
    // 2 h planned at 850.00, 1 h 30 done.
    let wo_id = wo_in_progress(&db).await;
    exec(
        &db,
        "DELETE FROM work_order_interveners WHERE work_order_id = ?",
        vec![wo_id.into()],
    )
    .await;

    // Nothing booked yet: no gap, not "-100 %".
    let adherence = crate::wo::plan_adherence::get_plan_adherence(&db, wo_id)
        .await
        .expect("adherence before the first entry");
    assert_eq!(adherence.planned_labor_cost, Some(1700.0));
    assert_eq!(adherence.cost_variance_pct, None);

    add_labour_at(
        &db,
        wo_id,
        1.5,
        "2026-04-10T08:00:00Z",
        "2026-04-10T09:30:00Z",
        Some(850.0),
    )
    .await;

    let table = wo_costing::compute_wo_cost_breakdown(&db, wo_id).await.expect("table");
    let adherence = crate::wo::plan_adherence::get_plan_adherence(&db, wo_id)
        .await
        .expect("adherence");
    assert_eq!(adherence.planned_labor_cost, Some(1700.0));
    assert_eq!(adherence.actual_labor_cost, Some(1275.0));
    assert_eq!(adherence.planned_labor_cost, table.labor.planned);
    assert_eq!(adherence.actual_labor_cost, Some(table.labor.actual));
    let variance = adherence.cost_variance_pct.expect("a cost was planned");
    assert!(close_to(variance, -25.0), "got {variance}");

    // No rate for the responsible person: no planned cost, so nothing to compare with.
    exec(&db, "DELETE FROM personnel_rate_cards", vec![]).await;
    let adherence = crate::wo::plan_adherence::get_plan_adherence(&db, wo_id)
        .await
        .expect("adherence without a plan in money");
    assert_eq!(adherence.planned_labor_cost, None);
    assert_eq!(adherence.actual_labor_cost, Some(1275.0));
    assert_eq!(adherence.cost_variance_pct, None);

    // Only the parts are planned in money: a percentage on half a plan (+12 650 %) says nothing.
    exec(
        &db,
        "INSERT INTO work_order_parts (work_order_id, article_ref, quantity_planned, planned_unit_cost, origin)
         VALUES (?, 'Joint', 1, 10.0, 'planned')",
        vec![wo_id.into()],
    )
    .await;
    let adherence = crate::wo::plan_adherence::get_plan_adherence(&db, wo_id)
        .await
        .expect("adherence with only parts planned");
    assert_eq!(adherence.planned_parts_cost, Some(10.0));
    assert_eq!(adherence.cost_variance_pct, None);

    // Without a tenant currency there is no cost, but the hours are still compared.
    exec(
        &db,
        "DELETE FROM app_settings WHERE setting_key = 'locale.currency_code'",
        vec![],
    )
    .await;
    let adherence = crate::wo::plan_adherence::get_plan_adherence(&db, wo_id)
        .await
        .expect("adherence without a currency");
    assert_eq!(adherence.actual_labor_cost, None);
    assert_eq!(adherence.planned_hours, Some(2.0));
}

#[tokio::test]
async fn s14_a_rate_card_change_after_the_close_never_reprices_work_already_done() {
    let db = setup().await;
    seed_plant(&db, Some(CC_CODE)).await;
    let actor = admin_id(&db).await;
    // The technician is on the register with a rate card of 60.00 since January.
    let person = give_admin_a_rate(&db, 60.0, 90.0).await;
    let wo_id = wo_in_progress(&db).await;
    // The 2 h entry carries no rate of its own (booked on a device that had no card): priced at the
    // card in force on its work date.
    exec(
        &db,
        "UPDATE work_order_interveners SET hourly_rate = NULL WHERE work_order_id = ?",
        vec![wo_id.into()],
    )
    .await;
    complete_and_close(&db, wo_id).await;
    let s = settlement::active_settlement(&db, wo_id)
        .await
        .expect("query")
        .expect("settlement");
    assert_eq!(s.status, "posted", "{s:?}");
    assert!(close_to(settled(&db, wo_id, "labor").await, 120.0), "2 h × 60.00");

    // Finance raises the card afterwards, even by editing it in place: no labour difference.
    exec(
        &db,
        "UPDATE personnel_rate_cards SET labor_rate = 95.0 WHERE personnel_id = ?",
        vec![person.into()],
    )
    .await;
    let booked = settlement::post_late_costs(&db, wo_id, actor).await.expect("late");
    assert!(close_to(booked, 0.0), "work already done is not repriced, got {booked}");
    let b = wo_costing::compute_wo_cost_breakdown(&db, wo_id)
        .await
        .expect("breakdown");
    assert!(
        close_to(b.labor.actual, 120.0),
        "the OT still shows the frozen rate: {:?}",
        b.labor_lines
    );

    // A labour entry synced after the close is a difference, at the rate on its entry.
    exec(
        &db,
        "INSERT INTO work_order_interveners (entity_sync_id, work_order_id, intervener_id, started_at, ended_at,
             hours_worked, hourly_rate)
         VALUES ('late-labour-1', ?, ?, '2026-04-10T13:00:00Z', '2026-04-10T14:00:00Z', 1.0, 70.0)",
        vec![wo_id.into(), actor.into()],
    )
    .await;
    settlement::post_all_late_costs(&db, actor).await.expect("catch-up");
    assert!(close_to(net_actuals(&db, wo_id).await, 190.0), "120 frozen + 70 new");
}

/// Inserts an issue of 5 bearings (25.00) to the OT dated before its close, as an offline device
/// would have recorded it; returns nothing (identity `offline-issue-1`).
async fn offline_issue(db: &DatabaseConnection, wo_id: i64) {
    exec(
        db,
        "INSERT INTO inventory_transactions (entity_sync_id, article_id, warehouse_id, location_id, movement_type,
             quantity, source_type, source_id, unit_cost, extended_cost, performed_at, created_at)
         SELECT 'offline-issue-1', article_id, warehouse_id, location_id, 'ISSUE', 5, 'WORK_ORDER', ?, 5.0, 25.0,
                '2026-04-10T09:30:00Z', '2026-04-10T09:30:00Z'
           FROM inventory_transactions WHERE movement_type = 'ISSUE' LIMIT 1",
        vec![wo_id.into()],
    )
    .await;
}

#[tokio::test]
async fn s15_a_settlement_synced_before_its_actuals_books_no_delta_until_they_arrive() {
    let db = setup().await;
    seed_plant(&db, Some(CC_CODE)).await;
    let wo_id = wo_in_progress(&db).await;
    add_costs(&db, wo_id).await;
    complete_and_close(&db, wo_id).await;

    // As received from another device: the settlement row is here, its actuals are not yet.
    exec(
        &db,
        "CREATE TEMP TABLE held_actuals AS SELECT * FROM budget_actuals WHERE work_order_id = ?",
        vec![wo_id.into()],
    )
    .await;
    exec(
        &db,
        "DELETE FROM budget_actuals WHERE work_order_id = ?",
        vec![wo_id.into()],
    )
    .await;
    assert!(
        settlement::active_settlement(&db, wo_id)
            .await
            .expect("query")
            .is_some(),
        "the settlement is here, its actuals are not"
    );

    // Then an offline issue for the OT arrives: nothing is booked while the actuals are missing.
    offline_issue(&db, wo_id).await;
    let finance = admin_id(&db).await;
    assert_eq!(
        settlement::post_all_late_costs(&db, finance)
            .await
            .expect("catch-up")
            .work_orders_booked,
        0
    );
    assert_eq!(actual_rows(&db, wo_id).await, 0, "no delta against missing actuals");

    // The actuals arrive: only the issue is a difference, once.
    exec(&db, "INSERT INTO budget_actuals SELECT * FROM held_actuals", vec![]).await;
    assert_eq!(
        settlement::post_all_late_costs(&db, finance)
            .await
            .expect("catch-up")
            .work_orders_booked,
        1
    );
    assert_eq!(
        settlement::post_all_late_costs(&db, finance)
            .await
            .expect("catch-up")
            .work_orders_booked,
        0
    );
    assert!(close_to(late_parts(&db, wo_id).await, 25.0));
    assert!(
        close_to(net_actuals(&db, wo_id).await, 485.0),
        "460 settled + 25 late, never twice"
    );
}

#[tokio::test]
async fn s16_a_cancelled_ot_that_consumed_something_without_currency_is_pending() {
    let db = setup().await;
    seed_plant(&db, Some(CC_CODE)).await;
    let actor = admin_id(&db).await;
    let wo_id = wo_in_progress(&db).await;
    exec(
        &db,
        "DELETE FROM app_settings WHERE setting_key = 'locale.currency_code'",
        vec![],
    )
    .await;
    crate::wo::queries::cancel_work_order(
        &db,
        WoCancelInput {
            id: wo_id,
            expected_row_version: wo_row_version(&db, wo_id).await,
            actor_id: actor,
            cancel_reason: "Équipement remplacé".into(),
        },
    )
    .await
    .expect("cancel");
    let s = settlement::active_settlement(&db, wo_id)
        .await
        .expect("query")
        .expect("visible pending settlement");
    assert_eq!(s.status, "pending");
    assert_eq!(s.pending_reason.as_deref(), Some(settlement::PENDING_NO_CURRENCY));
    assert_eq!(actual_rows(&db, wo_id).await, 0);
}

#[tokio::test]
async fn s17_the_fiscal_year_start_month_is_validated_and_locked_once_postings_exist() {
    use crate::finance::fiscal::FISCAL_START_SETTING;
    let db = setup().await;
    let write = |value: &'static str| {
        let db = db.clone();
        async move { crate::settings::set_setting(&db, FISCAL_START_SETTING, "tenant", value, None, "test").await }
    };
    let refused = write("13").await.expect_err("month 13");
    assert!(refused.to_string().contains("GATE_FIN_MONTH_INVALID"), "{refused}");
    write("7").await.expect("free to change before any posting");
    write("1").await.expect("back to January");

    seed_plant(&db, Some(CC_CODE)).await;
    let wo_id = wo_in_progress(&db).await;
    complete_and_close(&db, wo_id).await;
    let locked = write("4").await.expect_err("postings exist");
    assert!(locked.to_string().contains("GATE_FIN_FISCAL_START_LOCKED"), "{locked}");
    write("1").await.expect("saving the same month is not a change");
}

/// S18 — a PC joining the plant receives an OT's settlement and actuals in one pass and the OT's
/// cost documents in later ones. A late cost booked by the pass itself would be computed on a
/// cost only partly here and would name nobody as its poster: the sync server refuses it
/// (`author_not_signer` on `posted_by_sync_id`; 685 such rows from one PC's first synchronisation).
/// The pass books nothing; Finance's catch-up books the difference, in its user's name.
#[tokio::test]
async fn s18_a_sync_pass_books_no_late_cost_by_itself() {
    let db = setup().await;
    seed_plant(&db, Some(CC_CODE)).await;
    let wo_id = wo_in_progress(&db).await;
    add_costs(&db, wo_id).await;
    complete_and_close(&db, wo_id).await;
    // Everything above stands for rows received from the server: identities given, nothing to send.
    crate::sync::capture::install_capture(&db).await.expect("capture");
    exec(&db, "DELETE FROM sync_capture_journal", vec![]).await;
    // The OT's cost here is no longer what is booked: an issue recorded elsewhere, not booked yet.
    offline_issue(&db, wo_id).await;
    let rows = actual_rows(&db, wo_id).await;
    let settlement_sync = settlement::active_settlement(&db, wo_id)
        .await
        .expect("query")
        .expect("settlement")
        .entity_sync_id;

    // A newer version of the OT's settlement arrives and is applied by a pass.
    let mut payload =
        crate::sync::test_support::current_payload(&db, "wo_cost_settlements", &settlement_sync, &Default::default())
            .await
            .expect("payload")
            .expect("settlement row");
    payload.insert("updated_at".into(), serde_json::json!("2026-11-17T02:48:56Z"));
    let json = serde_json::Value::Object(payload).to_string();
    let version = scalar_i64(
        &db,
        "SELECT row_version FROM wo_cost_settlements WHERE entity_sync_id = ?",
        vec![settlement_sync.clone().into()],
    )
    .await
        + 1;
    exec(
        &db,
        "INSERT INTO sync_inbox (server_batch_id, checkpoint_token, entity_type, entity_sync_id, operation,
                                 row_version, payload_json, payload_hash, apply_status)
         VALUES ('s18-join', 'c1', 'wo_cost_settlements', ?, 'upsert', ?, ?, ?, 'pending')",
        vec![
            settlement_sync.clone().into(),
            version.into(),
            json.clone().into(),
            crate::sync::queries::hash_payload(&json).into(),
        ],
    )
    .await;
    let result = crate::sync::materialize::materialize_inbox(&db, 200, true)
        .await
        .expect("materialize");
    assert_eq!(
        scalar_i64(
            &db,
            "SELECT COUNT(*) FROM sync_inbox WHERE server_batch_id = 's18-join' AND apply_status = 'applied'",
            vec![],
        )
        .await,
        1,
        "the received settlement is applied: {result:?}"
    );
    assert_eq!(actual_rows(&db, wo_id).await, rows, "the pass booked nothing");
    assert_eq!(
        scalar_i64(
            &db,
            "SELECT COUNT(*) FROM budget_actuals WHERE posted_at IS NOT NULL AND posted_by_id IS NULL",
            vec![],
        )
        .await,
        0,
        "no actual posted in nobody's name"
    );

    // Finance's catch-up books the difference, in the name of the person who runs it.
    let finance = admin_id(&db).await;
    assert_eq!(
        settlement::post_all_late_costs(&db, finance)
            .await
            .expect("catch-up")
            .work_orders_booked,
        1
    );
    assert!(close_to(late_parts(&db, wo_id).await, 25.0));
    assert_eq!(
        scalar_i64(
            &db,
            "SELECT COUNT(*) FROM budget_actuals WHERE source_type = 'wo_late_cost' AND posted_by_id = ?",
            vec![finance.into()],
        )
        .await,
        1
    );
}

/// Adds a received row to this PC's inbox, in `status` (`pending`: not applied yet; `deferred`:
/// waiting for a parent).
async fn inbox_row(db: &DatabaseConnection, entity_type: &str, sync_id: &str, status: &str) {
    inbox_row_with(db, entity_type, sync_id, status, serde_json::json!({})).await;
}

/// [`inbox_row`] with its received payload.
async fn inbox_row_with(
    db: &DatabaseConnection,
    entity_type: &str,
    sync_id: &str,
    status: &str,
    payload: serde_json::Value,
) {
    exec(
        db,
        "INSERT INTO sync_inbox (server_batch_id, checkpoint_token, entity_type, entity_sync_id, operation,
                                 row_version, payload_json, payload_hash, apply_status)
         VALUES ('s19-batch', 'c1', ?, ?, 'upsert', 1, ?, 'h', ?)",
        vec![
            entity_type.into(),
            sync_id.into(),
            payload.to_string().into(),
            status.into(),
        ],
    )
    .await;
}

/// S19 — Finance's catch-up books against the cost this PC holds. It is refused until this PC has
/// completed a sync since it started and applied what it received (a PC joining the plant holds an
/// OT's settlement before its labour and parts), and while a received cost document waits for the
/// row that ties it to an OT. A waiting document tied to a settled OT (it names the OT, its
/// reservation or its purchase order line) leaves only that OT for later; one of an OT not settled
/// here holds nothing back. The worklist counts both, from the engine.
#[tokio::test]
async fn s19_the_catch_up_waits_for_a_complete_copy_and_the_waiting_costs_are_counted() {
    let db = setup().await;
    seed_plant(&db, Some(CC_CODE)).await;
    let wo_id = wo_in_progress(&db).await;
    add_costs(&db, wo_id).await;
    complete_and_close(&db, wo_id).await;
    let summary = |db: DatabaseConnection| async move { settlement::late_cost_summary(&db).await.expect("summary") };
    assert_eq!(
        summary(db.clone()).await,
        settlement::LateCostSummary::default(),
        "everything booked"
    );
    offline_issue(&db, wo_id).await;
    assert_eq!(
        summary(db.clone()).await.work_orders_to_book,
        1,
        "the issue received after the close waits for the catch-up"
    );
    let refused = |r: crate::errors::AppResult<settlement::LateCostWaits>| {
        format!("{:?}", r.expect_err("refused")).contains(settlement::LATE_COSTS_WAIT_FOR_SYNC)
    };

    // No sync completed since this PC started.
    assert!(refused(
        settlement::ensure_complete_copy_for_late_costs(&db, false).await
    ));
    // Synced, but a received row is not applied yet.
    inbox_row(&db, "teams", "s19-pending", "pending").await;
    assert!(refused(
        settlement::ensure_complete_copy_for_late_costs(&db, true).await
    ));
    exec(
        &db,
        "UPDATE sync_inbox SET apply_status = 'applied' WHERE entity_sync_id = 's19-pending'",
        vec![],
    )
    .await;

    // The server's own rows (a user's signing key) are kept as received and never applied: every PC
    // whose users sign holds some, and they hold nothing back.
    for (server_only, _) in crate::sync::signing_rules::SERVER_ONLY_TYPES {
        inbox_row(&db, server_only, "s19-server-row", "pending").await;
    }
    settlement::ensure_complete_copy_for_late_costs(&db, true)
        .await
        .expect("a row that is never applied is not a synchronisation in progress");

    // Waiting rows of another kind, or of an OT not settled here, hold nothing back.
    inbox_row(&db, "teams", "s19-team-waits", "deferred").await;
    inbox_row_with(
        &db,
        "inventory_transactions",
        "s19-other-issue-waits",
        "deferred",
        serde_json::json!({ "source_type": "WO", "source_sync_id": "wo-never-received", "reservation_sync_id": null, "quantity": 2 }),
    )
    .await;
    let waits = settlement::ensure_complete_copy_for_late_costs(&db, true)
        .await
        .expect("nothing of a settled OT's cost is waiting");
    assert!(waits.work_orders.is_empty());

    // The settled OT's purchase order line and reservation, as their sync ids (the rows a received
    // receipt line or movement names).
    exec(
        &db,
        "UPDATE purchase_order_lines SET entity_sync_id = 's19-po-line'
          WHERE demand_source_type = 'WORK_ORDER' AND demand_source_id = ?
            AND (entity_sync_id IS NULL OR entity_sync_id = '')",
        vec![wo_id.into()],
    )
    .await;
    exec(
        &db,
        "UPDATE stock_reservations SET entity_sync_id = 's19-reservation'
          WHERE source_id = ? AND (entity_sync_id IS NULL OR entity_sync_id = '')",
        vec![wo_id.into()],
    )
    .await;
    let text = |sql: &'static str| {
        let db = db.clone();
        async move {
            db.query_one(Statement::from_sql_and_values(DbBackend::Sqlite, sql, [wo_id.into()]))
                .await
                .expect("query")
                .expect("row")
                .try_get_by_index::<String>(0)
                .expect("sync id")
        }
    };
    let po_line = text(
        "SELECT entity_sync_id FROM purchase_order_lines
          WHERE demand_source_type = 'WORK_ORDER' AND demand_source_id = ? LIMIT 1",
    )
    .await;
    let reservation = text("SELECT entity_sync_id FROM stock_reservations WHERE source_id = ? LIMIT 1").await;
    let wo_sync = text("SELECT entity_sync_id FROM work_orders WHERE id = ?").await;

    // A receipt line of the settled OT's purchase order line, waiting for its receipt header, and
    // a movement tied to the OT only through its reservation: that OT is left for later.
    inbox_row_with(
        &db,
        "goods_receipt_lines",
        "s19-receipt-line-waits",
        "deferred",
        serde_json::json!({ "po_line_sync_id": po_line, "goods_receipt_sync_id": "gr-not-here", "received_qty": 1 }),
    )
    .await;
    inbox_row_with(
        &db,
        "inventory_transactions",
        "s19-reserved-issue-waits",
        "deferred",
        serde_json::json!({ "source_type": null, "source_sync_id": null, "reservation_sync_id": reservation, "quantity": 1 }),
    )
    .await;
    let waits = settlement::ensure_complete_copy_for_late_costs(&db, true)
        .await
        .expect("tied to one OT");
    assert_eq!(waits.work_orders.iter().copied().collect::<Vec<_>>(), vec![wo_id]);
    assert_eq!(
        summary(db.clone()).await,
        settlement::LateCostSummary {
            work_orders_to_book: 0,
            work_orders_waiting_for_sync: 1,
            untied_waiting_documents: 0,
        }
    );
    let finance = admin_id(&db).await;
    assert_eq!(
        settlement::post_all_late_costs_except(&db, finance, &waits.work_orders)
            .await
            .expect("catch-up")
            .work_orders_booked,
        0,
        "the OT waiting for its documents is left for later"
    );
    // The person's own hook leaves it too (Finance's catch-up books it later).
    let rows = actual_rows(&db, wo_id).await;
    settlement::post_late_costs_best_effort(&db, &[wo_id], finance, true).await;
    assert_eq!(actual_rows(&db, wo_id).await, rows, "the hook leaves the waiting OT");

    // A link that waits in the inbox itself is followed: a receipt line of a purchase order line
    // received for the settled OT, both waiting, holds back that OT; one of a purchase order line
    // received for an OT not settled here holds nothing back.
    inbox_row_with(
        &db,
        "purchase_order_lines",
        "s19-po-line-waits",
        "deferred",
        serde_json::json!({ "demand_source_type": "WORK_ORDER", "demand_source_sync_id": wo_sync, "source_reservation_sync_id": null }),
    )
    .await;
    inbox_row_with(
        &db,
        "goods_receipt_lines",
        "s19-receipt-line-of-waiting-po-line",
        "deferred",
        serde_json::json!({ "po_line_sync_id": "s19-po-line-waits", "goods_receipt_sync_id": "gr-not-here", "received_qty": 1 }),
    )
    .await;
    inbox_row_with(
        &db,
        "purchase_order_lines",
        "s19-other-po-line-waits",
        "deferred",
        serde_json::json!({ "demand_source_type": "WORK_ORDER", "demand_source_sync_id": "wo-never-received", "source_reservation_sync_id": null }),
    )
    .await;
    inbox_row_with(
        &db,
        "goods_receipt_lines",
        "s19-receipt-line-of-other-po-line",
        "deferred",
        serde_json::json!({ "po_line_sync_id": "s19-other-po-line-waits", "goods_receipt_sync_id": "gr-not-here", "received_qty": 1 }),
    )
    .await;
    let waits = settlement::ensure_complete_copy_for_late_costs(&db, true)
        .await
        .expect("links waiting here are followed");
    assert_eq!(waits.work_orders.iter().copied().collect::<Vec<_>>(), vec![wo_id]);
    assert_eq!(waits.untied_rows, 0);

    // A purchase order line for this OT taken from a reservation of another settled OT holds back
    // both.
    let wo_b = wo_in_progress(&db).await;
    complete_and_close(&db, wo_b).await;
    let columns: Vec<String> = db
        .query_all(Statement::from_string(
            DbBackend::Sqlite,
            "SELECT name FROM pragma_table_info('stock_reservations') WHERE name <> 'id' ORDER BY cid".to_string(),
        ))
        .await
        .expect("columns")
        .iter()
        .map(|r| r.try_get_by_index::<String>(0).expect("name"))
        .collect();
    let copied: Vec<String> = columns
        .iter()
        .map(|c| match c.as_str() {
            "entity_sync_id" => "'s19-reservation-b'".to_string(),
            "source_id" => wo_b.to_string(),
            other => format!("\"{other}\""),
        })
        .collect();
    exec(
        &db,
        &format!(
            "INSERT INTO stock_reservations ({}) SELECT {} FROM stock_reservations WHERE entity_sync_id = ?",
            columns
                .iter()
                .map(|c| format!("\"{c}\""))
                .collect::<Vec<_>>()
                .join(", "),
            copied.join(", ")
        ),
        vec![reservation.clone().into()],
    )
    .await;
    exec(
        &db,
        "UPDATE purchase_order_lines SET source_reservation_id =
             (SELECT id FROM stock_reservations WHERE entity_sync_id = 's19-reservation-b')
          WHERE entity_sync_id = ?",
        vec![po_line.clone().into()],
    )
    .await;
    // Only the receipt line of that purchase order line waits now: both OTs can come only from it.
    let others = "('s19-reserved-issue-waits', 's19-po-line-waits', 's19-receipt-line-of-waiting-po-line')";
    exec(
        &db,
        &format!("UPDATE sync_inbox SET apply_status = 'applied' WHERE entity_sync_id IN {others}"),
        vec![],
    )
    .await;
    let waits = settlement::ensure_complete_copy_for_late_costs(&db, true)
        .await
        .expect("tied to two OTs");
    let mut both = vec![wo_id, wo_b];
    both.sort_unstable();
    assert_eq!(waits.work_orders.iter().copied().collect::<Vec<_>>(), both);
    exec(
        &db,
        &format!("UPDATE sync_inbox SET apply_status = 'deferred' WHERE entity_sync_id IN {others}"),
        vec![],
    )
    .await;
    exec(
        &db,
        "UPDATE purchase_order_lines SET source_reservation_id = NULL WHERE entity_sync_id = ?",
        vec![po_line.clone().into()],
    )
    .await;

    // Links nowhere on this PC: refused, whatever OT they belong to.
    for (sync_id, entity_type, payload) in [
        (
            "s19-orphan-receipt-line",
            "goods_receipt_lines",
            serde_json::json!({ "po_line_sync_id": "po-line-not-here", "goods_receipt_sync_id": "gr-not-here", "received_qty": 1 }),
        ),
        (
            "s19-orphan-reserved-issue",
            "inventory_transactions",
            serde_json::json!({ "source_type": null, "source_sync_id": null, "reservation_sync_id": "reservation-not-here", "quantity": 1 }),
        ),
        (
            "s19-orphan-reservation-po-line",
            "purchase_order_lines",
            serde_json::json!({ "demand_source_type": "RESERVATION", "demand_source_sync_id": "reservation-not-here", "source_reservation_sync_id": null }),
        ),
    ] {
        inbox_row_with(&db, entity_type, sync_id, "deferred", payload).await;
        assert!(
            refused(settlement::ensure_complete_copy_for_late_costs(&db, true).await),
            "{sync_id}"
        );
        assert_eq!(summary(db.clone()).await.untied_waiting_documents, 1, "{sync_id}");
        exec(
            &db,
            "DELETE FROM sync_inbox WHERE entity_sync_id = ?",
            vec![sync_id.into()],
        )
        .await;
    }

    // A link naming a waiting row of another kind ties nothing: a movement whose reservation sync
    // id is a waiting purchase order line is refused.
    inbox_row_with(
        &db,
        "purchase_order_lines",
        "s19-not-a-reservation",
        "deferred",
        serde_json::json!({ "demand_source_type": "WORK_ORDER", "demand_source_sync_id": wo_sync, "source_reservation_sync_id": null }),
    )
    .await;
    inbox_row_with(
        &db,
        "inventory_transactions",
        "s19-issue-of-wrong-link",
        "deferred",
        serde_json::json!({ "source_type": null, "source_sync_id": null, "reservation_sync_id": "s19-not-a-reservation", "quantity": 1 }),
    )
    .await;
    assert!(refused(
        settlement::ensure_complete_copy_for_late_costs(&db, true).await
    ));
    exec(
        &db,
        "DELETE FROM sync_inbox WHERE entity_sync_id IN ('s19-not-a-reservation', 's19-issue-of-wrong-link')",
        vec![],
    )
    .await;

    // The documents are applied. Before a sync since start-up the person's hook books nothing;
    // after it, the OT is booked in that person's name and the catch-up has nothing left.
    exec(
        &db,
        "DELETE FROM sync_inbox WHERE entity_sync_id IN
             ('s19-receipt-line-waits', 's19-reserved-issue-waits', 's19-po-line-waits',
              's19-receipt-line-of-waiting-po-line')",
        vec![],
    )
    .await;
    let waits = settlement::ensure_complete_copy_for_late_costs(&db, true)
        .await
        .expect("ready");
    assert!(waits.work_orders.is_empty());
    settlement::post_late_costs_best_effort(&db, &[wo_id], finance, false).await;
    assert_eq!(
        actual_rows(&db, wo_id).await,
        rows,
        "no sync since start-up: nothing booked"
    );
    settlement::post_late_costs_best_effort(&db, &[wo_id], finance, true).await;
    assert!(
        close_to(late_parts(&db, wo_id).await, 25.0),
        "booked by the person's hook"
    );
    assert_eq!(
        settlement::post_all_late_costs_except(&db, finance, &waits.work_orders)
            .await
            .expect("catch-up")
            .work_orders_booked,
        0
    );
    assert_eq!(summary(db.clone()).await, settlement::LateCostSummary::default());
}

// ── S20: one total on a closed OT whose settlement is still pending ─────────────────────────

/// The total of an OT everywhere a person reads it, by the name of the screen or print.
async fn totals_shown(db: &DatabaseConnection, wo_id: i64) -> Vec<(&'static str, f64)> {
    use crate::reports::export::{ReportAudience, ReportLocale};
    let panel = settlement::get_wo_cost_view(db, wo_id, true).await.expect("cost panel");
    let sheet = crate::wo::analytics::get_wo_analytics_snapshot(db, wo_id)
        .await
        .expect("printed sheet");
    let assets = crate::finance::asset_costs::list_asset_cost_history(db, Default::default())
        .await
        .expect("equipment costs");
    let equipment = assets.rows.iter().find(|r| r.equipment_id == 1).expect("the pump");
    let profile = crate::assets::maintenance_profile::get_asset_maintenance_profile(db, 1, false, chrono::Utc::now())
        .await
        .expect("equipment record");
    // The monthly report covers the last complete month: read it one month later.
    let next_month = chrono::Utc::now()
        .checked_add_months(chrono::Months::new(1))
        .expect("next month");
    let audience = ReportAudience {
        can_ot: true,
        can_pm: true,
        can_fin: true,
    };
    let monthly = crate::reports::monthly::gather(db, ReportLocale::Fr, next_month, audience)
        .await
        .expect("monthly report");
    let by_type = monthly.cost_by_type.expect("cost by type");
    vec![
        ("cost panel", panel.breakdown.total.actual),
        ("printed sheet", sheet.total_cost),
        ("equipment costs", equipment.lifetime_cost),
        ("equipment record", profile.cost_lifetime.total),
        ("monthly report", by_type.iter().map(|(_, _, total, _)| total).sum()),
    ]
}

async fn assert_one_total(db: &DatabaseConnection, wo_id: i64, expected: f64, when: &str) {
    let shown = totals_shown(db, wo_id).await;
    assert!(
        shown.iter().all(|(_, total)| close_to(*total, expected)),
        "{when}: every reader shows {expected}, got {shown:?}"
    );
}

/// A closed OT of a company without an approved budget: 460.00, its settlement pending.
async fn closed_without_a_budget(db: &DatabaseConnection) -> i64 {
    seed_plant(db, Some(CC_CODE)).await;
    exec(db, "DELETE FROM budget_lines", vec![]).await;
    exec(db, "DELETE FROM budget_versions", vec![]).await;
    let wo_id = wo_in_progress(db).await;
    add_costs(db, wo_id).await;
    complete_and_close(db, wo_id).await;
    let s = settlement::active_settlement(db, wo_id)
        .await
        .expect("query")
        .expect("settlement");
    assert_eq!(s.status, "pending");
    assert_eq!(s.pending_reason.as_deref(), Some(settlement::PENDING_NO_BUDGET_VERSION));
    wo_id
}

/// The contractor's last unit (120.00) is received after the close, then the receipt command's hook.
async fn receive_after_the_close(db: &DatabaseConnection, wo_id: i64) {
    exec(
        db,
        "INSERT INTO goods_receipt_lines (goods_receipt_id, po_line_id, article_id, location_id, received_qty,
             accepted_qty, unit_price, unit_cost_tenant)
         SELECT grl.goods_receipt_id, grl.po_line_id, grl.article_id, grl.location_id, 1, 1, 120.0, 120.0
           FROM goods_receipt_lines grl JOIN purchase_order_lines pol ON pol.id = grl.po_line_id
          WHERE pol.demand_source_type = 'WORK_ORDER' AND pol.demand_source_id = ? LIMIT 1",
        vec![wo_id.into()],
    )
    .await;
    settlement::post_late_costs_best_effort(db, &[wo_id], admin_id(db).await, true).await;
}

#[tokio::test]
async fn s20_a_late_receipt_on_a_pending_settlement_leaves_one_total() {
    let db = setup().await;
    let wo_id = closed_without_a_budget(&db).await;
    assert_one_total(&db, wo_id, 460.0, "at the close").await;

    receive_after_the_close(&db, wo_id).await;
    assert_one_total(&db, wo_id, 580.0, "after the contractor's receipt").await;

    // The settlement is still pending for the same reason, at the new amount, and nothing is booked.
    let s = settlement::active_settlement(&db, wo_id)
        .await
        .expect("query")
        .expect("settlement");
    assert_eq!(s.status, "pending");
    assert_eq!(s.pending_reason.as_deref(), Some(settlement::PENDING_NO_BUDGET_VERSION));
    assert!(close_to(s.total_amount, 580.0), "pending amount {}", s.total_amount);
    assert_eq!(scalar_i64(&db, "SELECT COUNT(*) FROM budget_actuals", vec![]).await, 0);

    // The audit trail says who changed the total, from what to what.
    let details: String = db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT details_json FROM audit_events
              WHERE action_code = 'wo.pending_total_refreshed' AND target_type = 'work_order'
                AND target_id = ? AND actor_id = ?",
            [wo_id.to_string().into(), admin_id(&db).await.into()],
        ))
        .await
        .expect("audit")
        .expect("one audit event")
        .try_get_by_index(0)
        .expect("details");
    let details: serde_json::Value = serde_json::from_str(&details).expect("json");
    assert_eq!(details["changes"][0]["field"], "total_cost");
    assert_eq!(details["changes"][0]["old"], 460.0);
    assert_eq!(details["changes"][0]["new"], 580.0);

    // Run again with nothing new: neither row is written, so nothing more is sent to other PCs.
    let ot_version = wo_row_version(&db, wo_id).await;
    let done = settlement::post_all_late_costs(&db, admin_id(&db).await)
        .await
        .expect("catch-up");
    assert_eq!(
        done,
        settlement::LateCostCatchUp::default(),
        "nothing booked, nothing left to update"
    );
    assert_eq!(wo_row_version(&db, wo_id).await, ot_version);
    assert_eq!(
        scalar_i64(
            &db,
            "SELECT COUNT(*) FROM audit_events WHERE action_code = 'wo.pending_total_refreshed'",
            vec![]
        )
        .await,
        1,
        "no second trace without a change"
    );
    let again = settlement::active_settlement(&db, wo_id)
        .await
        .expect("query")
        .expect("settlement");
    assert_eq!(again.row_version, s.row_version);
}

#[tokio::test]
async fn s20_a_part_returned_after_the_close_on_a_pending_settlement_leaves_one_total() {
    let db = setup().await;
    let wo_id = closed_without_a_budget(&db).await;
    let reservation = scalar_i64(
        &db,
        "SELECT id FROM stock_reservations WHERE source_id = ? AND quantity_issued > 0",
        vec![wo_id.into()],
    )
    .await;
    crate::inventory::queries::return_reserved_stock(
        &db,
        InventoryReturnInput {
            reservation_id: reservation,
            quantity: 1.0,
            notes: Some("non utilisé".into()),
        },
    )
    .await
    .expect("return after the close");
    settlement::post_late_costs_best_effort(&db, &[wo_id], admin_id(&db).await, true).await;
    assert_one_total(&db, wo_id, 455.0, "after the part came back").await;
}

/// The issue was made offline before the close and arrives after it: Finance's catch-up is what
/// looks at the costs a sync brought.
#[tokio::test]
async fn s20_an_issue_synced_after_the_close_on_a_pending_settlement_leaves_one_total() {
    let db = setup().await;
    let wo_id = closed_without_a_budget(&db).await;
    offline_issue(&db, wo_id).await;
    let done = settlement::post_all_late_costs(&db, admin_id(&db).await)
        .await
        .expect("catch-up");
    assert_eq!(
        done,
        settlement::LateCostCatchUp {
            work_orders_booked: 0,
            work_orders_refreshed: 1,
            not_booked: None,
        }
    );
    assert_one_total(&db, wo_id, 485.0, "after the issue made offline arrived").await;
}

/// A cost document of the OT received from another PC still waits here: this PC would store a total
/// without it over the right one of the PC that has it, so it leaves the OT alone until then.
#[tokio::test]
async fn s20_a_pending_settlement_waits_for_the_documents_still_to_be_applied() {
    let db = setup().await;
    let wo_id = closed_without_a_budget(&db).await;
    // The identity the sync gives the purchase order line, which a received receipt line names.
    exec(
        &db,
        "UPDATE purchase_order_lines SET entity_sync_id = 's20-po-line'
          WHERE demand_source_type = 'WORK_ORDER' AND demand_source_id = ?",
        vec![wo_id.into()],
    )
    .await;
    let payload =
        serde_json::json!({ "po_line_sync_id": "s20-po-line", "goods_receipt_sync_id": "gr-not-here", "received_qty": 1 })
            .to_string();
    exec(
        &db,
        "INSERT INTO sync_inbox (server_batch_id, checkpoint_token, entity_type, entity_sync_id, operation,
                                 row_version, payload_json, payload_hash, apply_status)
         VALUES ('s20', 'c1', 'goods_receipt_lines', 's20-receipt-line-waits', 'upsert', 1, ?, ?, 'deferred')",
        vec![
            payload.clone().into(),
            crate::sync::queries::hash_payload(&payload).into(),
        ],
    )
    .await;
    let stored = "SELECT total_cost FROM work_orders WHERE id = ?";

    receive_after_the_close(&db, wo_id).await;
    assert!(close_to(scalar_f64(&db, stored, vec![wo_id.into()]).await, 460.0));

    exec(
        &db,
        "DELETE FROM sync_inbox WHERE entity_sync_id = 's20-receipt-line-waits'",
        vec![],
    )
    .await;
    settlement::post_all_late_costs(&db, admin_id(&db).await)
        .await
        .expect("catch-up");
    assert_one_total(&db, wo_id, 580.0, "once nothing waits").await;
}

/// Sends to `to` every row `from` changed since its journal was emptied, as the sync does: each
/// row's current state into the inbox, then the inbox applied. The audit trail is left out: it
/// travels sealed, with its own tests (`sync::audit_targets_tests`).
async fn sync_changes(from: &DatabaseConnection, to: &DatabaseConnection, batch: &str) {
    let changed = from
        .query_all(Statement::from_string(
            DbBackend::Sqlite,
            "SELECT entity_type, entity_sync_id FROM sync_capture_journal
              WHERE entity_sync_id IS NOT NULL AND operation = 'upsert' AND entity_type <> 'audit_events'
              GROUP BY entity_type, entity_sync_id ORDER BY MIN(id)"
                .to_string(),
        ))
        .await
        .expect("journal");
    assert!(!changed.is_empty(), "something to send");
    for r in changed {
        let entity_type: String = r.try_get("", "entity_type").expect("type");
        let sync_id: String = r.try_get("", "entity_sync_id").expect("sync id");
        let payload = crate::sync::test_support::current_payload(from, &entity_type, &sync_id, &Default::default())
            .await
            .expect("payload")
            .expect("row");
        let json = serde_json::Value::Object(payload).to_string();
        exec(
            to,
            "INSERT INTO sync_inbox (server_batch_id, checkpoint_token, entity_type, entity_sync_id, operation,
                                     row_version, payload_json, payload_hash, apply_status)
             VALUES (?, 'c1', ?, ?, 'upsert', 1000, ?, ?, 'pending')",
            vec![
                batch.into(),
                entity_type.into(),
                sync_id.into(),
                json.clone().into(),
                crate::sync::queries::hash_payload(&json).into(),
            ],
        )
        .await;
    }
    crate::sync::materialize::materialize_inbox(to, 200, true)
        .await
        .expect("materialize");
    let left = scalar_i64(
        to,
        "SELECT COUNT(*) FROM sync_inbox WHERE server_batch_id = ? AND apply_status <> 'applied'",
        vec![batch.into()],
    )
    .await;
    assert_eq!(
        left, 0,
        "every row is applied on the second PC, none waits or conflicts"
    );
}

/// A second PC that holds the closed OT ends with the same total, though nobody runs anything there.
#[tokio::test]
async fn s20_a_second_pc_ends_with_the_same_total() {
    let office = setup().await;
    let wo_id = closed_without_a_budget(&office).await;
    // Both PCs hold the closed OT, synchronised: identities given, nothing left to send.
    crate::sync::capture::install_capture(&office).await.expect("capture");
    exec(&office, "DELETE FROM sync_capture_journal", vec![]).await;
    let workshop = crate::db::test_db::copy_of(&office).await;
    assert_one_total(&workshop, wo_id, 460.0, "the second PC at the close").await;

    receive_after_the_close(&office, wo_id).await;
    sync_changes(&office, &workshop, "s20-late-receipt").await;
    assert_one_total(&office, wo_id, 580.0, "the PC that received").await;
    assert_one_total(&workshop, wo_id, 580.0, "the second PC").await;
}

// ── S21: the catch-up says why late costs still wait ────────────────────────────────────────

/// A settled OT (460.00) with a late issue (25.00) that `budget_change` keeps out of the budget: the
/// catch-up books nothing, leaves the OT's total alone and gives `reason`. Once `budget_repair` is
/// done, the same catch-up books the issue and nothing waits any more.
async fn assert_late_costs_wait_for(budget_change: &str, reason: &'static str, budget_repair: &str) {
    let db = setup().await;
    seed_plant(&db, Some(CC_CODE)).await;
    let wo_id = wo_in_progress(&db).await;
    add_costs(&db, wo_id).await;
    complete_and_close(&db, wo_id).await;
    let finance = admin_id(&db).await;
    let rows = actual_rows(&db, wo_id).await;
    let year = this_year();

    exec(&db, budget_change, vec![year.into()]).await;
    assert_eq!(
        settlement::post_all_late_costs(&db, finance).await.expect("catch-up"),
        settlement::LateCostCatchUp::default(),
        "no late cost yet: nothing waits"
    );
    offline_issue(&db, wo_id).await;
    let version = wo_row_version(&db, wo_id).await;
    assert_eq!(
        settlement::post_all_late_costs(&db, finance).await.expect("catch-up"),
        settlement::LateCostCatchUp {
            work_orders_booked: 0,
            work_orders_refreshed: 0,
            not_booked: Some(settlement::LateCostsNotBooked {
                work_orders: 1,
                reason,
                fiscal_year: year,
            }),
        }
    );
    assert_eq!(actual_rows(&db, wo_id).await, rows, "nothing booked");
    assert_eq!(wo_row_version(&db, wo_id).await, version, "the work order is untouched");

    exec(&db, budget_repair, vec![year.into()]).await;
    assert_eq!(
        settlement::post_all_late_costs(&db, finance).await.expect("catch-up"),
        settlement::LateCostCatchUp {
            work_orders_booked: 1,
            work_orders_refreshed: 0,
            not_booked: None,
        }
    );
    assert!(close_to(late_parts(&db, wo_id).await, 25.0));
}

/// As on 1 January: the only approved budget is last year's.
#[tokio::test]
async fn s21_late_costs_wait_for_the_approved_budget_of_the_year() {
    assert_late_costs_wait_for(
        "UPDATE budget_versions SET fiscal_year = ? - 1 WHERE entity_sync_id = 'fin-bv'",
        settlement::PENDING_NO_BUDGET_VERSION,
        "UPDATE budget_versions SET fiscal_year = ? WHERE entity_sync_id = 'fin-bv'",
    )
    .await;
}

#[tokio::test]
async fn s21_late_costs_wait_for_a_budget_in_the_company_currency() {
    assert_late_costs_wait_for(
        "UPDATE budget_versions SET currency_code = 'XTS' WHERE fiscal_year = ?",
        settlement::PENDING_CURRENCY_MISMATCH,
        "UPDATE budget_versions SET currency_code = (SELECT currency_code FROM wo_cost_settlements LIMIT 1)
         WHERE fiscal_year = ?",
    )
    .await;
}

#[tokio::test]
async fn s21_late_costs_wait_for_an_open_month() {
    assert_late_costs_wait_for(
        "INSERT INTO budget_periods (entity_sync_id, fiscal_year, period_month, status, row_version, created_at,
             updated_at)
         WITH RECURSIVE m(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM m WHERE n < 12)
         SELECT 's21-period-' || n, ?, n, 'closed', 1, datetime('now'), datetime('now') FROM m",
        settlement::PENDING_PERIOD_CLOSED,
        "UPDATE budget_periods SET status = 'open' WHERE fiscal_year = ?",
    )
    .await;
}
