//! Arabic labels for the phone (`reference::label_ar`): they travel with their rows from one device
//! to another (universal-entity-sync), and the work order read by the phone carries them.

use sea_orm::DatabaseConnection;

use crate::permit::domain::PermitTypeUpsertInput;
use crate::permit::queries::{upsert_permit_type, PermitTypeWriter};
use crate::reference::urgency_scale::{self, UpdateUrgencyLevelInput};
use crate::sync::test_support::{exec, scalar_i64, scalar_opt_text, started_device_db, RowFactory, TestServer};

/// The seeded administrator: same identity on every device.
const ADMIN: &str = "SELECT id FROM user_accounts ORDER BY id LIMIT 1";

async fn urgency_label_ar(db: &DatabaseConnection, code: &str) -> Option<String> {
    scalar_opt_text(
        db,
        "SELECT json_extract(rv.metadata_json, '$.label_ar') FROM reference_values rv \
           JOIN reference_sets rs ON rs.id = rv.set_id JOIN reference_domains d ON d.id = rs.domain_id \
          WHERE d.code = 'WORK.URGENCY' AND rv.code = ?",
        vec![code.into()],
    )
    .await
}

#[tokio::test]
async fn an_arabic_label_saved_on_one_device_reaches_the_other() {
    let a = started_device_db().await;
    let b = started_device_db().await;
    let mut server = TestServer::new();

    // The plant names the "urgent" level in Arabic on A.
    urgency_scale::update_urgency_level(
        &a,
        "urgent",
        UpdateUrgencyLevelInput {
            label_fr: "Urgent".into(),
            label_en: "Urgent".into(),
            label_ar: Some("عاجل جداً".into()),
            response_target_hours: 2,
            completion_target_hours: 16,
            escalation_threshold_hours: 8,
        },
    )
    .await
    .expect("urgency level saved on A");

    // And creates a permit type with an Arabic name there.
    let actor = scalar_i64(&a, ADMIN, vec![]).await;
    let created = upsert_permit_type(
        &a,
        PermitTypeUpsertInput {
            id: None,
            code: "tank_work".into(),
            name: "Travaux sur réservoir".into(),
            name_ar: Some("أعمال على الخزانات".into()),
            description: None,
            requires_hse_approval: false,
            requires_operations_approval: false,
            requires_atmospheric_test: false,
            max_duration_hours: None,
            mandatory_ppe_ids_json: None,
            mandatory_control_rules_json: None,
            requires_energy_isolation: None,
            disable_isolation_reason: None,
            requires_three_person_removal: None,
            three_person_change_reason: None,
        },
        PermitTypeWriter {
            actor_id: actor,
            may_relax_isolation: false,
            may_change_three_person: false,
        },
    )
    .await
    .expect("permit type created on A");

    assert_eq!(
        urgency_label_ar(&b, "urgent").await.as_deref(),
        Some("عاجل"),
        "starter on B"
    );
    server.exchange("A", &a).await;
    server.exchange("B", &b).await;

    assert_eq!(urgency_label_ar(&b, "urgent").await.as_deref(), Some("عاجل جداً"));
    assert_eq!(
        scalar_opt_text(
            &b,
            "SELECT name_ar FROM permit_types WHERE entity_sync_id = ?",
            vec![created.entity_sync_id.clone().into()],
        )
        .await
        .as_deref(),
        Some("أعمال على الخزانات")
    );
    // B's startup steps keep what it received.
    crate::reference::urgency_scale::ensure_urgency_scale(&b)
        .await
        .expect("reseed");
    assert_eq!(urgency_label_ar(&b, "urgent").await.as_deref(), Some("عاجل جداً"));
}

#[tokio::test]
async fn the_work_order_carries_the_arabic_labels_of_its_type_and_urgency() {
    let db = started_device_db().await;
    let mut factory = RowFactory::for_device(1);
    let wo = factory.create(&db, "work_orders").await.expect("work order");
    exec(
        &db,
        "UPDATE work_orders SET \
           type_id = (SELECT rv.id FROM reference_values rv JOIN reference_sets rs ON rs.id = rv.set_id \
                       JOIN reference_domains d ON d.id = rs.domain_id \
                      WHERE d.code = 'WORK.ORDER_TYPES' AND rv.code = 'emergency'), \
           urgency_id = (SELECT rv.id FROM reference_values rv JOIN reference_sets rs ON rs.id = rv.set_id \
                          JOIN reference_domains d ON d.id = rs.domain_id \
                         WHERE d.code = 'WORK.URGENCY' AND rv.code = 'urgent') \
         WHERE rowid = ?",
        vec![wo.rowid.into()],
    )
    .await;
    let id = scalar_i64(&db, "SELECT id FROM work_orders WHERE rowid = ?", vec![wo.rowid.into()]).await;
    let read = crate::wo::queries::get_work_order(&db, id)
        .await
        .expect("read")
        .expect("work order");
    assert_eq!(read.type_label_ar.as_deref(), Some("إصلاح طارئ"));
    assert_eq!(read.urgency_label_ar.as_deref(), Some("عاجل"));

    // A level without an Arabic label: none, and the phone shows the French label.
    exec(
        &db,
        "UPDATE reference_values SET metadata_json = json_set(metadata_json, '$.label_ar', '') \
          WHERE code = 'urgent' AND set_id IN (SELECT rs.id FROM reference_sets rs \
                JOIN reference_domains d ON d.id = rs.domain_id WHERE d.code = 'WORK.URGENCY')",
        vec![],
    )
    .await;
    let read = crate::wo::queries::get_work_order(&db, id)
        .await
        .expect("read")
        .expect("work order");
    assert_eq!(read.urgency_label_ar, None);
}
