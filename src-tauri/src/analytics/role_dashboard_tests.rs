//! Role dashboards (`analytics::role_dashboard`, KPI-068 to KPI-080) on hand-computed fixtures:
//! each figure's rule, the period before, the site scope (a site reader never sees another site,
//! a chosen site outside the scope is refused), pooled rates and `None` without the permission.
//!
//! Sites: 9001 (site A) with 9003 (a workshop) below it, and 9002 (site B). Every timestamp is
//! relative to one fixed `now`.

use std::collections::{BTreeMap, BTreeSet};

use chrono::{DateTime, Duration, SecondsFormat, TimeZone, Timelike, Utc};
use sea_orm::{ConnectionTrait, DatabaseConnection, DbBackend, Statement};

use crate::analytics::role_dashboard::{
    age_bucket, bad_actors, build_role_dashboard, cost_split_monthly, inventory_kpis, month_slices, narrowed_scope,
    permit_kpis, repeat_failures, resolve_scopes, safety_pm_overdue, wo_ageing, work_mix_monthly, NatureSplit,
    RoleDashboardFilter, RoleDashboardScopes,
};
use crate::analytics::smrp::{self, SmrpWindow};
use crate::auth::scope::{check_anchor, AccessMap, AccessScope, Anchor};
use crate::errors::AppError;
use crate::rbac::permissions::{EQ_VIEW, FIN_VIEW, INV_VIEW, OT_VIEW, PM_VIEW, PTW_VIEW, RAM_VIEW, REP_VIEW};
use crate::wo::access::ScopeSql;

const SITE_A: i64 = 9001;
const SITE_B: i64 = 9002;
const WORKSHOP_A: i64 = 9003;

async fn setup() -> DatabaseConnection {
    let db = crate::db::test_db::seeded().await;
    // Fixture rows reference sessions, articles, budget versions and workers the figures do not read.
    db.execute_unprepared("PRAGMA foreign_keys = OFF")
        .await
        .expect("fk off");
    for sql in [
        "INSERT OR IGNORE INTO org_structure_models (id, entity_sync_id, version_number, status, created_at, updated_at) \
         VALUES (1, 'rd-model', 1, 'active', datetime('now'), datetime('now'))",
        "INSERT OR IGNORE INTO org_node_types (id, entity_sync_id, structure_model_id, code, label, is_active, \
         created_at, updated_at) VALUES (1, 'rd-type', 1, 'SITE', 'Site', 1, datetime('now'), datetime('now'))",
        "INSERT INTO org_nodes (id, entity_sync_id, code, name, node_type_id, parent_id, status, created_at, \
         updated_at, structure_model_id, ancestor_path) VALUES (9001, 'rd-node-a', 'RD-A', 'Site A', 1, NULL, \
         'active', datetime('now'), datetime('now'), 1, '/9001/')",
        "INSERT INTO org_nodes (id, entity_sync_id, code, name, node_type_id, parent_id, status, created_at, \
         updated_at, structure_model_id, ancestor_path) VALUES (9002, 'rd-node-b', 'RD-B', 'Site B', 1, NULL, \
         'active', datetime('now'), datetime('now'), 1, '/9002/')",
        "INSERT INTO org_nodes (id, entity_sync_id, code, name, node_type_id, parent_id, status, created_at, \
         updated_at, structure_model_id, ancestor_path) VALUES (9003, 'rd-node-a1', 'RD-A1', 'Atelier A', 1, 9001, \
         'active', datetime('now'), datetime('now'), 1, '/9001/9003/')",
    ] {
        exec(&db, sql).await;
    }
    db
}

async fn exec(db: &DatabaseConnection, sql: &str) {
    db.execute(Statement::from_string(DbBackend::Sqlite, sql.to_string()))
        .await
        .unwrap_or_else(|e| panic!("{sql}: {e}"));
}

async fn id_of(db: &DatabaseConnection, sql: &str) -> i64 {
    db.query_one(Statement::from_string(DbBackend::Sqlite, sql.to_string()))
        .await
        .unwrap_or_else(|e| panic!("{sql}: {e}"))
        .unwrap_or_else(|| panic!("{sql}: no row"))
        .try_get_by_index::<i64>(0)
        .unwrap_or_else(|e| panic!("{sql}: {e}"))
}

/// Noon UTC yesterday, so day arithmetic never crosses midnight by accident.
fn fixed_now() -> DateTime<Utc> {
    Utc::now()
        .with_hour(12)
        .and_then(|t| t.with_minute(0))
        .and_then(|t| t.with_second(0))
        .and_then(|t| t.with_nanosecond(0))
        .expect("noon")
        - Duration::days(1)
}

/// `'YYYY-MM-DDTHH:MM:SSZ'` (quoted), `days` days and `hours` hours after `now`.
fn ts(now: DateTime<Utc>, days: i64, hours: i64) -> String {
    format!(
        "'{}'",
        (now + Duration::days(days) + Duration::hours(hours)).to_rfc3339_opts(SecondsFormat::Secs, true)
    )
}

fn close(a: f64, b: f64) -> bool {
    (a - b).abs() < 1e-9
}

fn subtrees(nodes: &[i64]) -> AccessScope {
    AccessScope::Subtrees(nodes.iter().copied().collect())
}

/// A reader holding `perms` plant-wide.
fn plant_map(perms: &[&str]) -> AccessMap {
    AccessMap {
        everywhere: perms.iter().map(|p| (*p).to_string()).collect(),
        ..AccessMap::default()
    }
}

/// A reader holding `perms` on the org nodes `nodes` only.
fn site_map(perms: &[&str], nodes: &[i64]) -> AccessMap {
    AccessMap {
        on_nodes: perms
            .iter()
            .map(|p| ((*p).to_string(), nodes.iter().copied().collect::<BTreeSet<i64>>()))
            .collect::<BTreeMap<String, BTreeSet<i64>>>(),
        ..AccessMap::default()
    }
}

const ALL_PERMS: [&str; 8] = [
    REP_VIEW, OT_VIEW, RAM_VIEW, FIN_VIEW, PTW_VIEW, PM_VIEW, EQ_VIEW, INV_VIEW,
];

async fn equipment(db: &DatabaseConnection, code: &str, node: i64) -> i64 {
    exec(
        db,
        &format!(
            "INSERT INTO equipment (entity_sync_id, asset_id_code, name, lifecycle_status, installed_at_node_id, \
             created_at, updated_at) VALUES ('rd-eq-{code}', '{code}', '{code}', 'active_in_service', {node}, \
             datetime('now'), datetime('now'))"
        ),
    )
    .await;
    id_of(db, &format!("SELECT id FROM equipment WHERE asset_id_code = '{code}'")).await
}

async fn type_id(db: &DatabaseConnection, code: &str) -> i64 {
    id_of(
        db,
        &format!(
            "SELECT v.id FROM reference_values v JOIN reference_sets s ON s.id = v.set_id \
             JOIN reference_domains d ON d.id = s.domain_id \
             WHERE d.code = 'WORK.ORDER_TYPES' AND v.code = '{code}' ORDER BY v.id LIMIT 1"
        ),
    )
    .await
}

/// A work order of type `type_code` in `status` at org node `node`; `extra` adds columns.
async fn insert_wo(
    db: &DatabaseConnection,
    code: &str,
    type_code: &str,
    status: &str,
    node: i64,
    created: &str,
    extra: &[(&str, String)],
) -> i64 {
    let t = type_id(db, type_code).await;
    let s = id_of(
        db,
        &format!("SELECT id FROM work_order_statuses WHERE code = '{status}'"),
    )
    .await;
    let cols: String = extra.iter().map(|(c, _)| format!(", {c}")).collect();
    let vals: String = extra.iter().map(|(_, v)| format!(", {v}")).collect();
    exec(
        db,
        &format!(
            "INSERT INTO work_orders (code, type_id, status_id, title, entity_id, row_version, created_at, updated_at{cols}) \
             VALUES ('{code}', {t}, {s}, '{code}', {node}, 1, {created}, {created}{vals})"
        ),
    )
    .await;
    id_of(db, &format!("SELECT id FROM work_orders WHERE code = '{code}'")).await
}

/// An unplanned (or planned) failure record of `eq` at `at` with `downtime` hours.
async fn failure(
    db: &DatabaseConnection,
    key: &str,
    eq: i64,
    at: &str,
    downtime: f64,
    planned: bool,
    source: (&str, i64),
) {
    exec(
        db,
        &format!(
            "INSERT INTO failure_events (entity_sync_id, source_type, source_id, equipment_id, failed_at, \
             downtime_duration_hours, is_planned, created_at, updated_at) \
             VALUES ('rd-fe-{key}', '{}', {}, {eq}, {at}, {downtime}, {}, {at}, {at})",
            source.0,
            source.1,
            i64::from(planned)
        ),
    )
    .await;
}

// ── Scope ──────────────────────────────────────────────────────────────────────────────────

#[tokio::test]
async fn scope_is_the_readers_own_and_a_site_narrows_it() {
    let db = setup().await;
    let site = site_map(&ALL_PERMS, &[SITE_A]);

    // "Tous mes sites" for a site reader: their site, never plant-wide.
    assert_eq!(
        narrowed_scope(&db, &site, OT_VIEW, None).await.unwrap(),
        Some(subtrees(&[SITE_A]))
    );
    // A node below their site: that node.
    assert_eq!(
        narrowed_scope(&db, &site, OT_VIEW, Some(WORKSHOP_A)).await.unwrap(),
        Some(subtrees(&[WORKSHOP_A]))
    );
    // Another site: nothing.
    assert_eq!(narrowed_scope(&db, &site, OT_VIEW, Some(SITE_B)).await.unwrap(), None);
    // Held only on the workshop, site A chosen: the workshop.
    let workshop = site_map(&[OT_VIEW], &[WORKSHOP_A]);
    assert_eq!(
        narrowed_scope(&db, &workshop, OT_VIEW, Some(SITE_A)).await.unwrap(),
        Some(subtrees(&[WORKSHOP_A]))
    );
    // Plant-wide reader: everywhere, or the chosen site.
    let plant = plant_map(&ALL_PERMS);
    assert_eq!(
        narrowed_scope(&db, &plant, OT_VIEW, None).await.unwrap(),
        Some(AccessScope::Everywhere)
    );
    assert_eq!(
        narrowed_scope(&db, &plant, OT_VIEW, Some(SITE_B)).await.unwrap(),
        Some(subtrees(&[SITE_B]))
    );
    // Not held at all.
    assert_eq!(narrowed_scope(&db, &workshop, PTW_VIEW, None).await.unwrap(), None);

    // Stock counts have no site: plant-wide readers on all sites only.
    assert_eq!(resolve_scopes(&db, &site, None).await.unwrap().inv, None);
    assert_eq!(resolve_scopes(&db, &plant, Some(SITE_A)).await.unwrap().inv, None);
    assert_eq!(
        resolve_scopes(&db, &plant, None).await.unwrap().inv,
        Some(AccessScope::Everywhere)
    );

    // The command's gate: a chosen site outside the reader's report scope is refused.
    let refused = check_anchor(&db, &subtrees(&[SITE_A]), REP_VIEW, Anchor::Node(SITE_B))
        .await
        .unwrap_err();
    assert!(format!("{refused:?}").contains("SCOPE_OUTSIDE_SITE"), "{refused:?}");
    check_anchor(&db, &subtrees(&[SITE_A]), REP_VIEW, Anchor::Node(WORKSHOP_A))
        .await
        .expect("a node below the reader's site is inside it");
}

#[tokio::test]
async fn every_figure_is_none_without_its_permission_and_the_period_is_checked() {
    let db = setup().await;
    let now = fixed_now();
    let none = RoleDashboardScopes::default();
    let filter = |p: i64| RoleDashboardFilter {
        period_days: p,
        org_node_id: None,
    };
    let x = build_role_dashboard(&db, &filter(30), &none, now).await.unwrap();
    assert!(x.work_mix_monthly.is_none() && x.bad_actors.is_none() && x.cost_split_monthly.is_none());
    assert!(x.wo_ageing.is_none() && x.repeat_failures.is_none() && x.inventory.is_none());
    assert!(x.hse.permits.is_none() && x.hse.safety_pm_overdue.is_none());
    // MTBF / MTTR / A_o never on fewer than 90 days.
    assert_eq!(x.reliability_window_days, 90);
    assert_eq!(
        build_role_dashboard(&db, &filter(90), &none, now)
            .await
            .unwrap()
            .reliability_window_days,
        90
    );
    assert_eq!(
        build_role_dashboard(&db, &filter(365), &none, now)
            .await
            .unwrap()
            .reliability_window_days,
        365
    );
    assert!(matches!(
        build_role_dashboard(&db, &filter(45), &none, now).await,
        Err(AppError::ValidationFailed(_))
    ));
    let bad_site = RoleDashboardFilter {
        period_days: 30,
        org_node_id: Some(0),
    };
    assert!(matches!(
        build_role_dashboard(&db, &bad_site, &none, now).await,
        Err(AppError::ValidationFailed(_))
    ));
}

#[test]
fn months_are_calendar_months_clipped_to_the_period() {
    let at = |y: i32, m: u32, d: u32, h: u32| Utc.with_ymd_and_hms(y, m, d, h, 0, 0).single().expect("date");
    let slices = month_slices(SmrpWindow {
        from: at(2025, 12, 15, 12),
        to: at(2026, 2, 10, 0),
    })
    .unwrap();
    let keys: Vec<&str> = slices.iter().map(|s| s.key.as_str()).collect();
    assert_eq!(keys, ["2025-12", "2026-01", "2026-02"]);
    assert_eq!(slices[0].from, at(2025, 12, 15, 12));
    assert_eq!(slices[0].to, at(2026, 1, 1, 0));
    assert_eq!(slices[2].from, at(2026, 2, 1, 0));
    assert_eq!(slices[2].to, at(2026, 2, 10, 0));
}

#[test]
fn ageing_buckets_include_their_upper_bound() {
    assert_eq!([0, 7, 8, 30, 31, 90, 91, 400].map(age_bucket), [0, 0, 1, 1, 2, 2, 3, 3]);
}

// ── KPI-068 ────────────────────────────────────────────────────────────────────────────────

/// Site A, completed in the last 30 days (hours = actual duration): preventive 2 h, condition-based
/// 1 h + predictive 1.5 h, improvement 3 h, corrective 4 h, emergency 0.5 h, a type without nature
/// 2 h; a cancelled corrective (excluded); preventive 5 h −40 d (period before). Site B: corrective
/// 6 h (another site).
#[tokio::test]
async fn work_mix_by_month_splits_the_five_natures_and_matches_the_smrp_tiles() {
    let db = setup().await;
    let now = fixed_now();
    exec(
        &db,
        "INSERT INTO reference_values (set_id, code, label, sort_order, is_active, semantic_tag, metadata_json) \
         SELECT rs.id, 'RD_PLANT_OWN', 'Type maison', 99, 1, NULL, '{\"origin\":\"migrated\"}' \
           FROM reference_sets rs JOIN reference_domains d ON d.id = rs.domain_id \
          WHERE d.code = 'WORK.ORDER_TYPES' AND rs.status = 'published'",
    )
    .await;
    let done = |d: i64, h: f64| vec![("closed_at", ts(now, d, 0)), ("actual_duration_hours", h.to_string())];
    for (code, ty, status, node, d, h) in [
        ("M1", "preventive", "closed", SITE_A, -3, 2.0),
        ("M3", "predictive", "closed", SITE_A, -5, 1.5),
        ("M4", "improvement", "closed", SITE_A, -6, 3.0),
        ("M5", "corrective", "closed", SITE_A, -7, 4.0),
        ("M6", "emergency", "closed", SITE_A, -8, 0.5),
        ("M7", "RD_PLANT_OWN", "closed", SITE_A, -9, 2.0),
        ("M8", "corrective", "cancelled", SITE_A, -2, 9.0),
        ("M9", "preventive", "closed", SITE_A, -40, 5.0),
        ("M10", "corrective", "closed", SITE_B, -3, 6.0),
    ] {
        insert_wo(&db, code, ty, status, node, &ts(now, d - 1, 0), &done(d, h)).await;
    }
    insert_wo(
        &db,
        "M2",
        "condition_based",
        "completed",
        WORKSHOP_A,
        &ts(now, -5, 0),
        &[
            ("mechanically_completed_at", ts(now, -4, 0)),
            ("actual_duration_hours", "1.0".to_string()),
        ],
    )
    .await;

    let window = SmrpWindow::last_days(now, 30);
    let site_a = ScopeSql::on(&subtrees(&[SITE_A]), "wo.entity_id");
    let m = work_mix_monthly(&db, window, &site_a).await.unwrap();
    assert_eq!(m.basis, "hours");
    let h = m.current.hours;
    assert!(close(h.preventive, 2.0), "{h:?}");
    assert!(close(h.condition_based, 2.5), "condition-based + predictive: {h:?}");
    assert!(
        close(h.improvement, 3.0) && close(h.corrective, 4.0) && close(h.emergency, 0.5),
        "{h:?}"
    );
    assert!(close(h.unclassified, 2.0), "never folded into a bar: {h:?}");
    let n = m.current.work_orders;
    assert!(
        close(n.condition_based, 2.0) && close(n.corrective, 1.0) && close(n.total(), 7.0),
        "{n:?}"
    );
    assert!(close(m.previous.hours.preventive, 5.0) && close(m.previous.hours.total(), 5.0));

    // The months add up to the period.
    let mut summed = NatureSplit::default();
    for month in &m.months {
        summed.preventive += month.hours.preventive;
        summed.condition_based += month.hours.condition_based;
        summed.improvement += month.hours.improvement;
        summed.corrective += month.hours.corrective;
        summed.emergency += month.hours.emergency;
        summed.unclassified += month.hours.unclassified;
    }
    assert!(close(summed.total(), h.total()) && close(summed.corrective, h.corrective));
    assert_eq!(m.months.len(), month_slices(window).unwrap().len());

    // Same work as the SMRP tiles (KPI-053 / 054 / 055) of the same site and window.
    let smrp = smrp::work_mix(&db, window, Some(SITE_A)).await.unwrap();
    assert!(close(
        smrp.planned.current.numerator,
        h.preventive + h.condition_based + h.improvement
    ));
    assert!(close(smrp.reactive.current.numerator, h.corrective + h.emergency));
    assert!(close(smrp.emergency.current.numerator, h.emergency));
    assert!(close(smrp.planned.current.denominator, h.total()));

    // Plant-wide: site B's corrective counts too.
    let all = work_mix_monthly(&db, window, &ScopeSql::everywhere()).await.unwrap();
    assert!(close(all.current.hours.corrective, 10.0));
}

// ── KPI-069 ────────────────────────────────────────────────────────────────────────────────

/// Site A: BA-01 (1 failure, 1 h), BA-02 (1, 2 h), BA-03 … BA-12 (2 failures, k h in all),
/// BA-13 (3 failures, 0 h); BA-01 also has a planned stop of 50 h (never a failure); BA-12 had
/// one failure of 7 h −40 d. Site B: BA-B (1 failure, 100 h, its work order cost 250).
#[tokio::test]
async fn bad_actors_union_the_three_rankings_with_the_period_before() {
    let db = setup().await;
    let now = fixed_now();
    let mut source = 0;
    let mut next = || {
        source += 1;
        ("work_order", 900_000 + source)
    };
    for k in 1..=13_i64 {
        let eq = equipment(&db, &format!("BA-{k:02}"), SITE_A).await;
        let at = |d: i64| ts(now, d, 0);
        match k {
            1 | 2 => failure(&db, &format!("{k}-1"), eq, &at(-2), k as f64, false, next()).await,
            13 => {
                for n in 1..=3 {
                    failure(&db, &format!("{k}-{n}"), eq, &at(-1 - n), 0.0, false, next()).await;
                }
            }
            _ => {
                failure(&db, &format!("{k}-1"), eq, &at(-2), k as f64 / 2.0, false, next()).await;
                failure(&db, &format!("{k}-2"), eq, &at(-3), k as f64 / 2.0, false, next()).await;
            }
        }
        if k == 1 {
            failure(&db, "1-planned", eq, &at(-2), 50.0, true, next()).await;
        }
        if k == 12 {
            failure(&db, "12-old", eq, &at(-40), 7.0, false, next()).await;
        }
    }
    let eq_b = equipment(&db, "BA-B", SITE_B).await;
    let wo_b = insert_wo(
        &db,
        "WO-BA-B",
        "corrective",
        "closed",
        SITE_B,
        &ts(now, -6, 0),
        &[("closed_at", ts(now, -4, 0)), ("total_cost", "250.0".to_string())],
    )
    .await;
    failure(&db, "b-1", eq_b, &ts(now, -5, 0), 100.0, false, ("work_order", wo_b)).await;

    let window = SmrpWindow::last_days(now, 30);
    let nowhere = ScopeSql::on(&AccessScope::Subtrees(BTreeSet::new()), "e.installed_at_node_id");

    // Site A reader without the finance view.
    let rows = bad_actors(
        &db,
        window,
        &ScopeSql::on(&subtrees(&[SITE_A]), "e.installed_at_node_id"),
        &nowhere,
    )
    .await
    .unwrap();
    let codes: Vec<&str> = rows.iter().map(|r| r.asset_code.as_str()).collect();
    assert_eq!(codes.len(), 11, "{codes:?}");
    assert_eq!(codes[0], "BA-12", "ordered by downtime");
    assert_eq!(codes[10], "BA-13", "in by failure count, no downtime");
    assert!(!codes.contains(&"BA-01") && !codes.contains(&"BA-02"), "{codes:?}");
    assert!(!codes.contains(&"BA-B"), "another site");
    let top = &rows[0];
    assert!(close(top.downtime_hours.current, 12.0) && close(top.downtime_hours.previous, 7.0));
    assert_eq!((top.failure_count.current, top.failure_count.previous), (2, 1));
    assert!(rows.iter().all(|r| r.cost.is_none()), "no finance view");

    // Plant-wide reader, finance view on site B only.
    let rows = bad_actors(
        &db,
        window,
        &ScopeSql::everywhere(),
        &ScopeSql::on(&subtrees(&[SITE_B]), "e.installed_at_node_id"),
    )
    .await
    .unwrap();
    assert_eq!(rows.len(), 12, "BA-B joins; BA-03 stays by failure count");
    assert_eq!(rows[0].asset_code, "BA-B");
    let cost = rows[0].cost.expect("finance view at site B");
    assert!(close(cost.current, 250.0) && close(cost.previous, 0.0));
    assert!(rows[1..].iter().all(|r| r.cost.is_none()), "no finance view at site A");
}

// ── KPI-070 ────────────────────────────────────────────────────────────────────────────────

#[tokio::test]
async fn cost_split_by_bucket_adds_up_to_the_settled_cost() {
    let db = setup().await;
    let now = fixed_now();
    let wa = insert_wo(&db, "WA", "corrective", "closed", SITE_A, &ts(now, -50, 0), &[]).await;
    let wb = insert_wo(&db, "WB", "corrective", "closed", SITE_B, &ts(now, -50, 0), &[]).await;
    for (key, wo, bucket, source, amount, days, status) in [
        ("1", wa, "labor", "wo_settlement", 100.0, -5, "posted"),
        ("2", wa, "parts", "wo_settlement", 40.0, -5, "posted"),
        ("3", wa, "services", "wo_settlement", 60.0, -40, "posted"),
        ("4", wb, "parts", "wo_late_cost", 30.0, -3, "posted"),
        ("5", wa, "labor", "wo_settlement", 20.0, -4, "reversed"),
        ("6", wa, "labor", "wo_settlement", -20.0, -4, "reversed"),
        ("7", wa, "other", "wo_settlement", 5.0, -2, "provisional"),
        ("8", wa, "labor", "manual_adjustment", 500.0, -2, "posted"),
        ("9", wa, "other", "wo_settlement", 7.0, -2, "posted"),
    ] {
        exec(
            &db,
            &format!(
                "INSERT INTO budget_actuals (entity_sync_id, budget_version_id, cost_center_id, period_month, \
                 budget_bucket, amount_source, source_currency, amount_base, base_currency, source_type, source_id, \
                 work_order_id, posting_status, posted_at, event_at) \
                 VALUES ('rd-ba-{key}', 1, 1, 1, '{bucket}', {amount}, 'DZD', {amount}, 'DZD', '{source}', \
                 'rd-src-{key}', {wo}, '{status}', {at}, {at})",
                at = ts(now, days, 0)
            ),
        )
        .await;
    }
    let window = SmrpWindow::last_days(now, 30);
    let (from, to) = (
        crate::analytics::as_of::instant(window.from),
        crate::analytics::as_of::instant(window.to),
    );

    let all = cost_split_monthly(&db, window, &ScopeSql::everywhere()).await.unwrap();
    let c = all.current;
    assert!(
        close(c.labor, 100.0) && close(c.parts, 70.0) && close(c.services, 0.0) && close(c.other, 7.0),
        "{c:?}"
    );
    assert!(close(c.total, 177.0), "{c:?}");
    let settled = crate::finance::settlement::settled_wo_cost_between(&db, &from, &to, None)
        .await
        .unwrap();
    assert!(close(c.total, settled), "same rows as the cost tile: {settled}");
    assert!(close(all.previous.services, 60.0) && close(all.previous.total, 60.0));
    let month_total: f64 = all.months.iter().map(|m| m.cost.total).sum();
    assert!(close(month_total, c.total));

    let site_a = cost_split_monthly(&db, window, &ScopeSql::on(&subtrees(&[SITE_A]), "wo.entity_id"))
        .await
        .unwrap();
    let settled_a = crate::finance::settlement::settled_wo_cost_between(&db, &from, &to, Some(SITE_A))
        .await
        .unwrap();
    assert!(close(site_a.current.total, 147.0) && close(site_a.current.total, settled_a));
    assert!(close(site_a.current.parts, 40.0), "site B's parts are not site A's");
}

// ── KPI-071 ────────────────────────────────────────────────────────────────────────────────

#[tokio::test]
async fn open_work_orders_age_into_four_buckets_on_the_readers_sites() {
    let db = setup().await;
    let now = fixed_now();
    for (code, status, node, days, hours) in [
        ("AG1", "draft", SITE_A, 0, -12),
        ("AG2", "planning", SITE_A, -7, -12),
        ("AG3", "ready", SITE_A, -8, -12),
        ("AG4", "in_progress", SITE_A, -30, -12),
        ("AG5", "on_hold", SITE_A, -31, -12),
        ("AG6", "in_progress", WORKSHOP_A, -90, -12),
        ("AG7", "draft", SITE_A, -91, -12),
        ("AG8", "closed", SITE_A, -200, 0),
        ("AG9", "draft", SITE_B, -1, 0),
    ] {
        insert_wo(&db, code, "corrective", status, node, &ts(now, days, hours), &[]).await;
    }
    let a = wo_ageing(&db, now, &ScopeSql::on(&subtrees(&[SITE_A]), "wo.entity_id"))
        .await
        .unwrap();
    let counts: Vec<i64> = a.buckets.iter().map(|b| b.work_orders).collect();
    assert_eq!(counts, [2, 2, 2, 1], "0–7, 8–30, 31–90, > 90");
    let bounds: Vec<(i64, Option<i64>)> = a.buckets.iter().map(|b| (b.min_days, b.max_days)).collect();
    assert_eq!(bounds, [(0, Some(7)), (8, Some(30)), (31, Some(90)), (91, None)]);

    // Through the payload: a site A reader's "all my sites" leaves site B out.
    let scopes = resolve_scopes(&db, &site_map(&ALL_PERMS, &[SITE_A]), None)
        .await
        .unwrap();
    let filter = RoleDashboardFilter {
        period_days: 30,
        org_node_id: None,
    };
    let x = build_role_dashboard(&db, &filter, &scopes, now).await.unwrap();
    assert_eq!(x.wo_ageing.expect("work orders visible").buckets[0].work_orders, 2);
    let plant = resolve_scopes(&db, &plant_map(&ALL_PERMS), None).await.unwrap();
    let x = build_role_dashboard(&db, &filter, &plant, now).await.unwrap();
    assert_eq!(x.wo_ageing.expect("work orders visible").buckets[0].work_orders, 3);
    let site_b = resolve_scopes(&db, &plant_map(&ALL_PERMS), Some(SITE_B)).await.unwrap();
    let x = build_role_dashboard(
        &db,
        &RoleDashboardFilter {
            period_days: 30,
            org_node_id: Some(SITE_B),
        },
        &site_b,
        now,
    )
    .await
    .unwrap();
    let only_b: i64 = x
        .wo_ageing
        .expect("work orders visible")
        .buckets
        .iter()
        .map(|b| b.work_orders)
        .sum();
    assert_eq!(only_b, 1);
}

// ── KPI-072 to KPI-076 ─────────────────────────────────────────────────────────────────────

/// Site A: P1 issued −5 d, expires −2 d, still active, self-approved −5 d; P2 issued −40 d,
/// expired −35 d, handed back −36 d, self-approved −41 d; P3 issued −10 d, expired −8 d, handed
/// back −7 d (late), HSE self-approved −9 d; P4 issued −4 d, expired −3 d, cancelled.
/// Site B: P5 issued −3 d, expires −1 d, self-approved −3 d.
#[tokio::test]
async fn permit_figures_follow_their_rules_and_the_readers_sites() {
    let db = setup().await;
    let now = fixed_now();
    let t = |d: i64| ts(now, d, 0);
    let null = || "NULL".to_string();
    for (code, node, status, issued, expires, handed, self_at, hse_self_at) in [
        ("P1", SITE_A, "active", t(-5), t(-2), null(), t(-5), null()),
        ("P2", SITE_A, "closed", t(-40), t(-35), t(-36), t(-41), null()),
        ("P3", SITE_A, "closed", t(-10), t(-8), t(-7), null(), t(-9)),
        ("P4", SITE_A, "cancelled", t(-4), t(-3), null(), null(), null()),
        ("P5", SITE_B, "active", t(-3), t(-1), null(), t(-3), null()),
        // Never issued: a draft gets its planned expiry at creation; it is not "hors délai".
        ("P6", SITE_A, "draft", null(), t(-2), null(), null(), null()),
    ] {
        let self_flag = if self_at == "NULL" { "0" } else { "1" };
        let hse_flag = if hse_self_at == "NULL" { "NULL" } else { "1" };
        exec(
            &db,
            &format!(
                "INSERT INTO work_permits (entity_sync_id, code, permit_type_id, asset_id, entity_id, status, issued_at, \
                 expires_at, handed_back_at, approved_at, self_approved, hse_approved_at, hse_self_approved, row_version) \
                 VALUES ('rd-wp-{code}', '{code}', 1, 1, {node}, '{status}', {issued}, {expires}, {handed}, {self_at}, \
                 {self_flag}, {hse_self_at}, {hse_flag}, 1)"
            ),
        )
        .await;
    }
    let permit = |code: &str| format!("(SELECT id FROM work_permits WHERE code = '{code}')");
    for (key, code, at) in [("s1", "P1", t(-4)), ("s2", "P1", t(-3)), ("s3", "P5", t(-2))] {
        exec(
            &db,
            &format!(
                "INSERT INTO permit_suspensions (entity_sync_id, permit_id, reason, suspended_by_id, suspended_at, \
                 reactivation_conditions, row_version) VALUES ('rd-{key}', {}, 'gas', 1, {at}, 'retest', 1)",
                permit(code)
            ),
        )
        .await;
    }
    for (key, code, forced, at) in [("i1", "P1", 1, t(-2)), ("i2", "P1", 0, t(-2)), ("i3", "P5", 1, t(-1))] {
        exec(
            &db,
            &format!(
                "INSERT INTO permit_isolations (entity_sync_id, permit_id, isolation_point, energy_type, \
                 isolation_method, row_version, removed_at, forced_removal) \
                 VALUES ('rd-{key}', {}, 'V1', 'electrical', 'lock', 1, {at}, {forced})",
                permit(code)
            ),
        )
        .await;
    }
    for (key, code, at) in [("l1", "P3", t(-7)), ("l2", "P3", t(-45))] {
        exec(
            &db,
            &format!(
                "INSERT INTO permit_personal_locks (entity_sync_id, permit_id, worker_id, lock_number, placed_by_id, \
                 placed_at, removed_at, forced_removal, row_version, created_at, updated_at) \
                 VALUES ('rd-{key}', {}, 1, '{key}', 1, {placed}, {at}, 1, 1, {placed}, {placed})",
                permit(code),
                placed = t(-60)
            ),
        )
        .await;
    }

    let window = SmrpWindow::last_days(now, 30);
    let a = permit_kpis(&db, window, &ScopeSql::on(&subtrees(&[SITE_A]), "wp.entity_id"))
        .await
        .unwrap();
    assert_eq!((a.issued.current, a.issued.previous), (3, 1), "P1, P3, P4 | P2");
    assert_eq!((a.suspensions.current, a.suspensions.previous), (2, 0));
    assert_eq!(
        (a.overdue_handback.current, a.overdue_handback.previous),
        (2, 0),
        "P1 still open, P3 late; P4 cancelled, P2 on time, P6 never issued"
    );
    assert_eq!(
        (a.forced_removals.current, a.forced_removals.previous),
        (2, 1),
        "one forced isolation + one forced padlock | the old padlock"
    );
    assert_eq!(
        (a.self_approvals.current, a.self_approvals.previous),
        (2, 1),
        "P1, P3 | P2"
    );

    let all = permit_kpis(&db, window, &ScopeSql::everywhere()).await.unwrap();
    assert_eq!(all.issued.current, 4);
    assert_eq!(all.suspensions.current, 3);
    assert_eq!(all.overdue_handback.current, 3);
    assert_eq!(all.forced_removals.current, 3);
    assert_eq!(all.self_approvals.current, 3);
}

// ── KPI-077 ────────────────────────────────────────────────────────────────────────────────

/// Workshop A: S1 latest assessment safety 4 (an older one said 1) → safety-critical; S2 latest
/// safety 2 (an older one said 5) → not; S3 environment 4 → safety-critical; S4 never assessed.
/// Site B: SB safety 5. Overdue pending PM: S1 due −35 d (created −40 d), S3 due −2 d, S2 and S4
/// due −3 d, SB due −3 d.
#[tokio::test]
async fn safety_pm_overdue_counts_safety_critical_equipment_by_its_latest_assessment() {
    let db = setup().await;
    let now = fixed_now();
    let s1 = equipment(&db, "S1", WORKSHOP_A).await;
    let s2 = equipment(&db, "S2", WORKSHOP_A).await;
    let s3 = equipment(&db, "S3", WORKSHOP_A).await;
    let s4 = equipment(&db, "S4", WORKSHOP_A).await;
    let sb = equipment(&db, "SB", SITE_B).await;
    for (key, eq, safety, env, days) in [
        ("a1", s1, 1, 1, -100),
        ("a2", s1, 4, 1, -10),
        ("a3", s2, 5, 1, -100),
        ("a4", s2, 2, 2, -10),
        ("a5", s3, 1, 4, -50),
        ("a6", sb, 5, 1, -50),
    ] {
        exec(
            &db,
            &format!(
                "INSERT INTO equipment_criticality_assessments (entity_sync_id, equipment_id, method_code, \
                 safety_score, environment_score, production_score, quality_score, cost_score, likelihood_score, \
                 risk_score, resulting_class, assessed_at, created_at) \
                 VALUES ('rd-{key}', {eq}, 'RISK_5X5_V1', {safety}, {env}, 1, 1, 1, 1, 5, 'C', {at}, {at})",
                at = ts(now, days, 0)
            ),
        )
        .await;
    }
    for (key, eq, created, due) in [
        ("o1", s1, -40, -35),
        ("o2", s3, -5, -2),
        ("o3", s2, -5, -3),
        ("o4", s4, -5, -3),
        ("o6", sb, -5, -3),
    ] {
        exec(
            &db,
            &format!(
                "INSERT INTO pm_plans (code, title, asset_scope_type, asset_scope_id, strategy_type, lifecycle_status, \
                 is_active, row_version, created_at, updated_at) VALUES ('RD-PM-{key}', 'PM', 'equipment', {eq}, \
                 'fixed', 'active', 1, 1, datetime('now'), datetime('now'))"
            ),
        )
        .await;
        exec(
            &db,
            &format!(
                "INSERT INTO pm_occurrences (pm_plan_id, plan_version_id, due_basis, due_at, status, equipment_id, \
                 created_at, updated_at) VALUES ((SELECT id FROM pm_plans WHERE code = 'RD-PM-{key}'), 1, \
                 'calendar-{key}', {due}, 'forecasted', {eq}, {created}, {created})",
                due = ts(now, due, 0),
                created = ts(now, created, 0)
            ),
        )
        .await;
    }

    let window = SmrpWindow::last_days(now, 30);
    let x = safety_pm_overdue(&db, now, window, &subtrees(&[WORKSHOP_A]))
        .await
        .unwrap();
    assert_eq!(x.current, 2, "S1 and S3");
    assert_eq!(x.previous, 1, "S1 was already overdue at the period start");
    assert_eq!(x.safety_critical_min_score, 4);
    assert_eq!(x.equipment_without_assessment, 1, "S4");

    let all = safety_pm_overdue(&db, now, window, &AccessScope::Everywhere)
        .await
        .unwrap();
    assert_eq!(all.current, 3, "SB joins plant-wide");
}

// ── KPI-078 ────────────────────────────────────────────────────────────────────────────────

/// Site A: R1 fails N times in the last days (flagged) and once −40 d. Site B: R2, R3, R4 fail
/// once −5 d; R2 also has planned stops (never failures).
#[tokio::test]
async fn repeat_failure_share_is_pooled_over_the_readers_equipment() {
    let db = setup().await;
    let now = fixed_now();
    let rule = crate::assets::repeat_failures::repeat_failure_rule(&db).await.unwrap();
    assert!(rule.min_failures >= 2 && rule.window_days >= 10, "{rule:?}");
    let mut source = 0;
    let mut next = || {
        source += 1;
        ("work_order", 800_000 + source)
    };
    let r1 = equipment(&db, "R1", SITE_A).await;
    for n in 1..=rule.min_failures {
        failure(&db, &format!("r1-{n}"), r1, &ts(now, -n, 0), 1.0, false, next()).await;
    }
    failure(&db, "r1-old", r1, &ts(now, -40, 0), 1.0, false, next()).await;
    for code in ["R2", "R3", "R4"] {
        let eq = equipment(&db, code, SITE_B).await;
        failure(&db, &format!("{code}-1"), eq, &ts(now, -5, 0), 1.0, false, next()).await;
        if code == "R2" {
            for n in 1..=rule.min_failures {
                failure(&db, &format!("{code}-p{n}"), eq, &ts(now, -6, 0), 1.0, true, next()).await;
            }
        }
    }

    let window = SmrpWindow::last_days(now, 30);
    let all = repeat_failures(&db, window, &ScopeSql::everywhere()).await.unwrap();
    assert_eq!((all.share.current.numerator, all.share.current.denominator), (1.0, 4.0));
    assert_eq!(
        all.share.current.value_pct,
        Some(25.0),
        "pooled, not the mean of 100 % and 0 %"
    );
    assert_eq!((all.flagged.current, all.flagged.previous), (1, 0));
    assert_eq!(
        all.share.previous.denominator, 1.0,
        "R1's −40 d failure at the period start"
    );
    assert_eq!(
        (all.min_failures, all.window_days),
        (rule.min_failures, rule.window_days)
    );

    let a = repeat_failures(
        &db,
        window,
        &ScopeSql::on(&subtrees(&[SITE_A]), "e.installed_at_node_id"),
    )
    .await
    .unwrap();
    assert_eq!(a.share.current.value_pct, Some(100.0));
}

// ── KPI-079, KPI-080 ───────────────────────────────────────────────────────────────────────

#[tokio::test]
async fn count_accuracy_and_self_approved_counts() {
    let db = setup().await;
    let now = fixed_now();
    for (id, status) in [(1, "posted"), (2, "cancelled")] {
        exec(
            &db,
            &format!(
                "INSERT INTO inventory_count_sessions (id, session_code, warehouse_id, status) \
                 VALUES ({id}, 'CC-RD-{id}', 1, '{status}')"
            ),
        )
        .await;
    }
    // Session 2 is cancelled: its lines (5, 6) count in neither figure.
    for (session, article, critical, created, self_approved, approved) in [
        (1, 1, 0, ts(now, -2, 0), 0, "NULL".to_string()),
        (1, 2, 0, ts(now, -2, 0), 0, "NULL".to_string()),
        (1, 3, 1, ts(now, -2, 0), 1, ts(now, -1, 0)),
        (1, 4, 0, ts(now, -40, 0), 1, ts(now, -40, 0)),
        (2, 5, 1, ts(now, -2, 0), 1, ts(now, -1, 0)),
        (2, 6, 0, ts(now, -40, 0), 0, "NULL".to_string()),
    ] {
        exec(
            &db,
            &format!(
                "INSERT INTO inventory_count_lines (session_id, article_id, warehouse_id, location_id, system_qty, \
                 counted_qty, variance_qty, is_critical, approval_required, self_approved, approved_at, created_at, \
                 updated_at) VALUES ({session}, {article}, 1, 1, 10, 9, -1, {critical}, {critical}, {self_approved}, \
                 {approved}, {created}, {created})"
            ),
        )
        .await;
    }
    let x = inventory_kpis(&db, SmrpWindow::last_days(now, 30)).await.unwrap();
    assert_eq!(
        (x.accuracy.current.numerator, x.accuracy.current.denominator),
        (2.0, 3.0)
    );
    assert_eq!(x.accuracy.previous.value_pct, Some(100.0));
    assert_eq!((x.self_approved.current, x.self_approved.previous), (1, 1));
}
