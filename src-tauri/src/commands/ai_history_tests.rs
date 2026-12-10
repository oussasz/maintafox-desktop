//! "À structurer" queue: which lines are listed, in which order, and who may read them.

use sea_orm::{ConnectionTrait, DatabaseConnection, DbBackend, Statement};

use super::{
    check_read_at_equipment, for_records, list_uncoded, propose_preflight, record_coding_text, record_text,
    worth_asking, HistoryLineKind, MAX_PART_CHARS, MAX_QUEUE_LINES,
};
use crate::ai::structurer::{self, CatalogueValue, CodingAsk, CodingCatalogue, CodingField};
use crate::auth::scope_tests::{assign, role, tree, user};
use crate::errors::AppError;
use crate::rbac::permissions::{EQ_VIEW, OT_VIEW};

async fn exec(db: &DatabaseConnection, sql: &str) {
    db.execute(Statement::from_string(DbBackend::Sqlite, sql.to_string()))
        .await
        .expect("exec");
}

async fn id_of(db: &DatabaseConnection, sql: &str) -> i64 {
    db.query_one(Statement::from_string(DbBackend::Sqlite, sql.to_string()))
        .await
        .expect("query")
        .expect("row")
        .try_get("", "id")
        .expect("id")
}

async fn equipment(db: &DatabaseConnection, code: &str, node: Option<i64>) -> i64 {
    let node = node.map_or("NULL".to_string(), |n| n.to_string());
    exec(
        db,
        &format!(
            "INSERT INTO equipment (entity_sync_id, asset_id_code, name, lifecycle_status, installed_at_node_id, \
             created_at, updated_at) VALUES ('aih-eq-{code}', '{code}', 'Pompe {code}', 'active_in_service', \
             {node}, datetime('now'), datetime('now'))"
        ),
    )
    .await;
    id_of(db, &format!("SELECT id FROM equipment WHERE asset_id_code = '{code}'")).await
}

async fn nature(db: &DatabaseConnection) -> i64 {
    id_of(
        db,
        "SELECT rv.id FROM reference_values rv JOIN reference_sets rs ON rs.id = rv.set_id \
         JOIN reference_domains rd ON rd.id = rs.domain_id \
         WHERE rd.code = 'WORK.ORDER_TYPES' AND rs.status = 'published' AND rv.is_active = 1 ORDER BY rv.id LIMIT 1",
    )
    .await
}

/// An imported record; `mode` is a reference value id or none.
#[allow(clippy::too_many_arguments)]
async fn record(
    db: &DatabaseConnection,
    reference: &str,
    equipment_id: i64,
    is_failure: bool,
    ended_at: &str,
    mode: Option<i64>,
    description: Option<&str>,
    work_done: Option<&str>,
) -> i64 {
    let nature = nature(db).await;
    let text = |v: Option<&str>| v.map_or("NULL".to_string(), |s| format!("'{s}'"));
    exec(
        db,
        &format!(
            "INSERT INTO wo_history_records (entity_sync_id, import_ref, equipment_id, type_id, is_failure, \
             started_at, ended_at, failure_mode_id, description, work_done, downtime_hours, created_at, updated_at) \
             VALUES ('aih-{reference}-{equipment_id}', '{reference}', {equipment_id}, {nature}, {failure}, \
             '{ended_at}', '{ended_at}', {mode}, {description}, {work_done}, 2.5, datetime('now'), datetime('now'))",
            failure = i64::from(is_failure),
            mode = mode.map_or("NULL".to_string(), |m| m.to_string()),
            description = text(description),
            work_done = text(work_done),
        ),
    )
    .await;
    id_of(
        db,
        &format!(
            "SELECT id FROM wo_history_records WHERE import_ref = '{reference}' AND equipment_id = {equipment_id}"
        ),
    )
    .await
}

async fn access(db: &DatabaseConnection, user_id: i32) -> crate::auth::scope::AccessMap {
    let cache = tokio::sync::RwLock::new(crate::rbac::cache::PermissionCache::default());
    crate::auth::scope::access_map_cached(db, &cache, user_id)
        .await
        .expect("access map")
}

#[tokio::test]
async fn the_queue_lists_only_the_uncoded_failures_of_the_equipment_most_recent_first() {
    let db = crate::db::test_db::seeded().await;
    let t = tree(&db).await;
    let pump = equipment(&db, "P-01", Some(t.site_a)).await;
    let other = equipment(&db, "P-02", Some(t.site_a)).await;
    crate::wo::closeout_reference_catalog::ensure_value(&db, "WORK.FAILURE_MODES", "BRG", "Roulement", None, None, 90)
        .await
        .expect("failure mode");
    let brg = id_of(
        &db,
        "SELECT rv.id FROM reference_values rv JOIN reference_sets rs ON rs.id = rv.set_id \
         JOIN reference_domains rd ON rd.id = rs.domain_id WHERE rd.code = 'WORK.FAILURE_MODES' AND rv.code = 'BRG'",
    )
    .await;

    let old = record(
        &db,
        "OT-1",
        pump,
        true,
        "2024-01-10T10:00:00Z",
        None,
        Some("Fuite"),
        None,
    )
    .await;
    let recent = record(
        &db,
        "OT-2",
        pump,
        true,
        "2025-06-01T10:00:00Z",
        None,
        Some("Bruit palier"),
        Some("Remplacement roulement"),
    )
    .await;
    // Already coded, not a failure, or on another equipment: not in the queue.
    record(
        &db,
        "OT-3",
        pump,
        true,
        "2025-07-01T10:00:00Z",
        Some(brg),
        Some("Casse"),
        None,
    )
    .await;
    record(
        &db,
        "OT-4",
        pump,
        false,
        "2025-08-01T10:00:00Z",
        None,
        Some("Graissage"),
        None,
    )
    .await;
    record(
        &db,
        "OT-5",
        other,
        true,
        "2025-09-01T10:00:00Z",
        None,
        Some("Fuite"),
        None,
    )
    .await;

    let queue = list_uncoded(&db, pump).await.expect("queue");
    assert_eq!(queue.total, 2);
    let ids: Vec<i64> = queue.lines.iter().map(|l| l.record_id).collect();
    assert_eq!(ids, vec![recent, old]);
    let line = &queue.lines[0];
    assert_eq!(line.kind, HistoryLineKind::HistoryRecord);
    assert_eq!(line.reference, "OT-2");
    assert_eq!(line.row_version, 1);
    assert_eq!(line.description.as_deref(), Some("Bruit palier"));
    assert_eq!(line.work_done.as_deref(), Some("Remplacement roulement"));
    assert_eq!(line.downtime_hours, Some(2.5));
    assert!(
        line.nature_label.is_some(),
        "the nature is read from the reference data"
    );
    assert_eq!(line.failure_cause_id, None);

    // A line keeps the coding it already has, so the save sends it back unchanged.
    // (Any reference value id: the listing does not check the list it belongs to.)
    let stored = brg;
    exec(
        &db,
        &format!("UPDATE wo_history_records SET failure_effect_id = {stored} WHERE id = {old}"),
    )
    .await;
    let queue = list_uncoded(&db, pump).await.expect("queue");
    assert_eq!(queue.lines[1].failure_effect_id, Some(stored));

    // Coding the failure mode takes the line out of the queue.
    exec(
        &db,
        &format!("UPDATE wo_history_records SET failure_mode_id = {brg} WHERE id = {recent}"),
    )
    .await;
    let queue = list_uncoded(&db, pump).await.expect("queue");
    assert_eq!(queue.total, 1);
    assert_eq!(queue.lines[0].record_id, old);

    // An equipment with no uncoded failure: an empty queue, not an error.
    let none = list_uncoded(&db, other + 1000).await.expect("queue");
    assert_eq!((none.total, none.lines.len()), (0, 0));
}

#[tokio::test]
async fn the_queue_sends_at_most_its_page_and_counts_them_all() {
    let db = crate::db::test_db::seeded().await;
    let t = tree(&db).await;
    let pump = equipment(&db, "P-10", Some(t.site_a)).await;
    let n = MAX_QUEUE_LINES + 3;
    for i in 0..n {
        record(
            &db,
            &format!("OT-{i}"),
            pump,
            true,
            "2025-01-01T00:00:00Z",
            None,
            Some("Fuite"),
            None,
        )
        .await;
    }
    let queue = list_uncoded(&db, pump).await.expect("queue");
    assert_eq!(queue.total, i64::try_from(n).expect("count"));
    assert_eq!(queue.lines.len() as u64, MAX_QUEUE_LINES);
}

#[tokio::test]
async fn the_queue_is_read_with_the_equipment_right_at_its_site() {
    let db = crate::db::test_db::seeded().await;
    let t = tree(&db).await;
    let on_a = equipment(&db, "P-A", Some(t.site_a)).await;
    let nowhere = equipment(&db, "P-X", None).await;
    let reader = role(&db, "Equipment reader", &[EQ_VIEW]).await;

    // The right on site B: refused on equipment of site A, naming site A.
    let site_b = user(&db, "aih_reader_b").await;
    assign(&db, site_b, reader, "org_node", Some(t.site_b)).await;
    let denied = check_read_at_equipment(&db, &access(&db, site_b).await, on_a).await;
    assert!(
        matches!(
            &denied,
            Err(AppError::OrgValidationFailed(issues))
                if issues.iter().any(|i| i.code == "SCOPE_OUTSIDE_SITE"
                    && i.params.get("org_node_id") == Some(&t.site_a.to_string()))
        ),
        "{denied:?}"
    );
    // Equipment installed nowhere: plant-wide readers only.
    let denied = check_read_at_equipment(&db, &access(&db, site_b).await, nowhere).await;
    assert!(
        matches!(&denied, Err(AppError::OrgValidationFailed(issues))
            if issues.iter().any(|i| i.code == "SCOPE_RECORD_WITHOUT_SITE")),
        "{denied:?}"
    );

    // No equipment right anywhere (work orders only): refused.
    let wo_reader = user(&db, "aih_wo_reader").await;
    let wo_role = role(&db, "WO reader", &[OT_VIEW]).await;
    assign(&db, wo_reader, wo_role, "org_node", Some(t.site_a)).await;
    assert!(matches!(
        check_read_at_equipment(&db, &access(&db, wo_reader).await, on_a).await,
        Err(AppError::PermissionDenied(_))
    ));

    // The right on site A: allowed. Plant-wide: allowed everywhere, also on equipment installed nowhere.
    let site_a = user(&db, "aih_reader_a").await;
    assign(&db, site_a, reader, "org_node", Some(t.site_a)).await;
    check_read_at_equipment(&db, &access(&db, site_a).await, on_a)
        .await
        .expect("site A reads");
    // A role on site A covers equipment installed below it (a line of site A).
    let on_line = equipment(&db, "P-A1", Some(t.line_a1)).await;
    check_read_at_equipment(&db, &access(&db, site_a).await, on_line)
        .await
        .expect("site A reads its lines");
    let plant = user(&db, "aih_reader_plant").await;
    assign(&db, plant, reader, "tenant", None).await;
    check_read_at_equipment(&db, &access(&db, plant).await, nowhere)
        .await
        .expect("plant-wide reads");
}

#[tokio::test]
async fn the_model_reads_the_record_words_and_its_equipment() {
    let db = crate::db::test_db::seeded().await;
    let t = tree(&db).await;
    let pump = equipment(&db, "P-20", Some(t.site_a)).await;
    let id = record(
        &db,
        "OT-20",
        pump,
        true,
        "2025-01-01T00:00:00Z",
        None,
        Some("  Bruit palier côté accouplement "),
        Some("Remplacement roulement"),
    )
    .await;
    let r = record_text(&db, id).await.expect("record");
    assert_eq!(r.equipment_id, pump);
    assert!(r.is_failure);
    // Its own words only: the labels are not counted.
    assert_eq!(
        r.own_chars,
        "Bruit palier côté accouplement".chars().count() + "Remplacement roulement".chars().count()
    );
    assert_eq!(r.text.equipment, "P-20 — Pompe P-20");
    assert_eq!(
        r.text.text,
        "Constat : Bruit palier côté accouplement\nAction : Remplacement roulement"
    );
    assert!(matches!(
        record_text(&db, id + 1000).await,
        Err(AppError::NotFound { .. })
    ));

    assert_eq!(record_coding_text(None, Some("  ")), "");
    assert_eq!(record_coding_text(None, Some("Serrage")), "Action : Serrage");
    // A long description never pushes the work done out: each part is cut on its own.
    let long = "é".repeat(MAX_PART_CHARS + 500);
    let text = record_coding_text(Some(&long), Some("Serrage"));
    assert!(text.ends_with("\nAction : Serrage"), "{text}");
    assert_eq!(
        text.chars().count(),
        "Constat : ".len() + MAX_PART_CHARS + "\nAction : Serrage".len()
    );
}

#[tokio::test]
async fn a_proposal_checks_the_equipment_right_before_telling_a_record_exists() {
    let db = crate::db::test_db::seeded().await;
    let t = tree(&db).await;
    let pump = equipment(&db, "P-30", Some(t.site_a)).await;
    let failure = record(
        &db,
        "OT-30",
        pump,
        true,
        "2025-01-01T00:00:00Z",
        None,
        Some("Fuite garniture"),
        Some("Joint remplacé"),
    )
    .await;
    let missing = failure + 1000;

    // No equipment right anywhere: refused, the same for an existing and a missing record.
    let wo_only = user(&db, "aih_pf_wo").await;
    let wo_role = role(&db, "WO reader pf", &[OT_VIEW]).await;
    assign(&db, wo_only, wo_role, "org_node", Some(t.site_a)).await;
    let a = access(&db, wo_only).await;
    assert!(matches!(
        propose_preflight(&db, &a, failure).await,
        Err(AppError::PermissionDenied(_))
    ));
    assert!(matches!(
        propose_preflight(&db, &a, missing).await,
        Err(AppError::PermissionDenied(_))
    ));

    // An equipment reader of site B: a missing record is not found, a record of site A is refused.
    let reader = role(&db, "Equipment reader pf", &[EQ_VIEW]).await;
    let site_b = user(&db, "aih_pf_b").await;
    assign(&db, site_b, reader, "org_node", Some(t.site_b)).await;
    let b = access(&db, site_b).await;
    assert!(matches!(
        propose_preflight(&db, &b, missing).await,
        Err(AppError::NotFound { .. })
    ));
    assert!(matches!(
        propose_preflight(&db, &b, failure).await,
        Err(AppError::OrgValidationFailed(_))
    ));

    // A reader of site A gets the record, worth asking.
    let site_a = user(&db, "aih_pf_a").await;
    assign(&db, site_a, reader, "org_node", Some(t.site_a)).await;
    let r = propose_preflight(&db, &access(&db, site_a).await, failure)
        .await
        .expect("site A");
    assert!(worth_asking(&r));
}

#[tokio::test]
async fn only_a_failure_with_enough_own_words_is_sent_to_the_model() {
    let db = crate::db::test_db::seeded().await;
    let t = tree(&db).await;
    let pump = equipment(&db, "P-40", Some(t.site_a)).await;
    let at = "2025-01-01T00:00:00Z";
    let not_failure = record(&db, "OT-40", pump, false, at, None, Some("Graissage complet"), None).await;
    // "x" is 1 character of its own, 11 with its label: still too short.
    let short = record(&db, "OT-41", pump, true, at, None, Some("x"), Some("  ")).await;
    let enough = record(&db, "OT-42", pump, true, at, None, Some("Fuite"), Some("Joint")).await;
    let read = |id| record_text(&db, id);
    assert!(!worth_asking(&read(not_failure).await.expect("record")));
    assert!(!worth_asking(&read(short).await.expect("record")));
    assert!(worth_asking(&read(enough).await.expect("record")));
}

#[test]
fn a_record_is_never_asked_a_symptom_a_cause_or_a_mechanism() {
    let mut catalogue = CodingCatalogue::default();
    for (i, field) in CodingField::ALL.into_iter().enumerate() {
        let id = i64::try_from(i).expect("index") + 1;
        catalogue.values.insert(
            field,
            vec![CatalogueValue {
                id,
                code: format!("C{id}"),
                label: format!("Valeur {id}"),
            }],
        );
    }
    let ask = CodingAsk {
        coding: true,
        real_failure: false,
    };
    let schema = structurer::answer_schema(&for_records(catalogue), ask);
    let mut asked: Vec<&str> = schema["properties"]
        .as_object()
        .expect("properties")
        .keys()
        .map(String::as_str)
        .collect();
    asked.sort_unstable();
    assert_eq!(asked, vec!["detection", "effet", "mode"]);
}
