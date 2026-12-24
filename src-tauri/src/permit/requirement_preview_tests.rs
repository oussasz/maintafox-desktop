//! The permit told before an order is created is the one the order gets (`permit::requirement_preview`).

use sea_orm::DatabaseConnection;

use super::requirement_preview::{preview, PermitPreviewInput, PermitPreviewItem};
use super::requirement_rules::{CRITICAL_ASSET_CRITICALITY, CRITICAL_ASSET_RULE_CODE};
use super::requirement_rules_tests::{add_rule, admin, direct_input, exec, make_critical, setup};

fn order_on_pump() -> PermitPreviewInput {
    PermitPreviewInput {
        equipment_id: Some(1),
        work_type_code: Some("corrective".into()),
        ..PermitPreviewInput::default()
    }
}

async fn told(db: &DatabaseConnection, input: PermitPreviewInput) -> Vec<PermitPreviewItem> {
    preview(db, input).await.expect("preview")
}

fn rules_of(items: &[PermitPreviewItem]) -> Vec<&str> {
    items.iter().map(|i| i.rule_code.as_str()).collect()
}

/// The order gets the rule and the type that were told; without the rule in the list, neither.
#[tokio::test]
async fn what_is_told_is_what_the_order_gets() {
    let db = setup().await;
    let actor = admin(&db).await;
    assert_eq!(told(&db, order_on_pump()).await, vec![], "the pump is not critical");

    make_critical(&db, 1).await;
    let items = told(&db, order_on_pump()).await;
    assert_eq!(rules_of(&items), vec![CRITICAL_ASSET_RULE_CODE]);
    assert_eq!(items[0].permit_type_code, "loto");
    assert_eq!(items[0].permit_type_name, "LOTO");
    assert!(
        items[0].rule_label.starts_with("Équipement critique"),
        "the rule's name, not its code: {}",
        items[0].rule_label
    );
    let wo = crate::wo::queries::create_work_order(&db, direct_input(actor, None))
        .await
        .expect("create");
    assert!(wo.requires_permit);
    assert_eq!(wo.permit_rule_code.as_deref(), Some(items[0].rule_code.as_str()));

    exec(
        &db,
        &format!("UPDATE reference_values SET is_active = 0 WHERE code = '{CRITICAL_ASSET_RULE_CODE}'"),
    )
    .await;
    assert_eq!(told(&db, order_on_pump()).await, vec![], "the plant removed the rule");
    let wo = crate::wo::queries::create_work_order(&db, direct_input(actor, None))
        .await
        .expect("create");
    assert!(!wo.requires_permit);
}

/// An equipment being described: its chosen class and criticality; a rule for one work type only
/// is not told, since it does not apply to every order.
#[tokio::test]
async fn the_equipment_form_is_told_what_applies_to_every_order() {
    let db = setup().await;
    add_rule(
        &db,
        "PUMPS_CORRECTIVE",
        serde_json::json!({
            "equipment_class_code": "PUMP", "work_type_code": "corrective", "permit_type_code": "hot_work"
        }),
    )
    .await;
    let chosen = |criticality: &str| PermitPreviewInput {
        class_code: Some("PUMP".into()),
        criticality_code: Some(criticality.into()),
        ..PermitPreviewInput::default()
    };
    assert_eq!(
        rules_of(&told(&db, chosen(CRITICAL_ASSET_CRITICALITY)).await),
        vec![CRITICAL_ASSET_RULE_CODE]
    );
    // A legacy word still shown by the form reads as the letter it will be saved as.
    assert_eq!(
        rules_of(&told(&db, chosen("CRITIQUE")).await),
        vec![CRITICAL_ASSET_RULE_CODE]
    );
    assert_eq!(told(&db, chosen("C")).await, vec![]);
    assert_eq!(told(&db, PermitPreviewInput::default()).await, vec![]);
}

/// A dépannage with no type chosen is matched with the type it will be created with; every type a
/// matching rule gives is told.
#[tokio::test]
async fn a_breakdown_is_told_for_the_type_it_will_have() {
    let db = setup().await;
    make_critical(&db, 1).await;
    let default_type =
        crate::wo::types::default_type_for_nature(&db, crate::wo::types::MaintenanceNature::CorrectiveImmediate)
            .await
            .expect("type")
            .code;
    add_rule(
        &db,
        "BREAKDOWN_HOT",
        serde_json::json!({ "work_type_code": default_type, "permit_type_code": "hot_work" }),
    )
    .await;
    let items = told(
        &db,
        PermitPreviewInput {
            equipment_id: Some(1),
            breakdown: true,
            ..PermitPreviewInput::default()
        },
    )
    .await;
    assert_eq!(rules_of(&items), vec!["BREAKDOWN_HOT", CRITICAL_ASSET_RULE_CODE]);
}
