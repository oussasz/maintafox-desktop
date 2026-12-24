//! The permit told before an order is created is the one the order gets (`permit::requirement_preview`).

use sea_orm::DatabaseConnection;

use super::requirement_preview::{preview, PermitPreviewInput, PermitPreviewItem};
use super::requirement_rules::{CRITICAL_ASSET_CRITICALITY, CRITICAL_ASSET_RULE_CODE};
use super::requirement_rules_tests::{
    add_rule, add_second_site, admin, convert_request, direct_input, draft_edit, exec, make_critical, setup,
};
use crate::wo::domain::WorkOrder;
use crate::wo::workflow::actions::permit_requirement::{clear_permit_rule_flag, WoPermitRuleClearInput};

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
    items.iter().filter_map(|i| i.rule_code.as_deref()).collect()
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
    assert_eq!(items[0].permit_type_code.as_deref(), Some("loto"));
    assert_eq!(items[0].permit_type_name.as_deref(), Some("LOTO"));
    assert!(
        items[0]
            .rule_label
            .as_deref()
            .is_some_and(|l| l.starts_with("Équipement critique")),
        "the rule's name, not its code: {:?}",
        items[0].rule_label
    );
    let wo = crate::wo::queries::create_work_order(&db, direct_input(actor, None))
        .await
        .expect("create");
    assert!(wo.requires_permit);
    assert_eq!(wo.permit_rule_code.as_deref(), items[0].rule_code.as_deref());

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

/// Pump 2 on the pump's site and pump 3 on the second site, of the pump's class.
async fn two_more_pumps(db: &DatabaseConnection) {
    add_second_site(db).await;
    for (id, node) in [(2, 1), (3, 2)] {
        exec(
            db,
            &format!(
                "INSERT INTO equipment (id, entity_sync_id, asset_id_code, name, lifecycle_status, \
                 installed_at_node_id, equipment_class_ref_id, created_at, updated_at) \
                 SELECT {id}, 'pv-eq-{id}', 'PV-PUMP-{id}', 'Pump {id}', 'active_in_service', {node}, \
                        equipment_class_ref_id, datetime('now'), datetime('now') FROM equipment WHERE id = 1"
            ),
        )
        .await;
    }
}

async fn back_to_draft(db: &DatabaseConnection, wo_id: i64) -> WorkOrder {
    exec(
        db,
        &format!(
            "UPDATE work_orders SET status_id = (SELECT id FROM work_order_statuses WHERE code = 'draft') \
              WHERE id = {wo_id}"
        ),
    )
    .await;
    crate::wo::queries::get_work_order(db, wo_id)
        .await
        .expect("read")
        .expect("order")
}

/// The order put back to draft, its only required permit lifted with a reason.
async fn lifted_draft(db: &DatabaseConnection, wo_id: i64, actor: i64) -> WorkOrder {
    let wo = back_to_draft(db, wo_id).await;
    let lifted = clear_permit_rule_flag(
        db,
        WoPermitRuleClearInput {
            wo_id,
            expected_row_version: wo.row_version,
            reason: "Contrôle visuel seulement".into(),
            permit_type_code: None,
        },
        actor,
    )
    .await
    .expect("lifted");
    assert!(!lifted.requires_permit);
    lifted
}

/// Told for the draft with this equipment, then saved with it. See [`told_then_saved_as`].
async fn told_then_saved(db: &DatabaseConnection, wo: &WorkOrder, equipment: Option<i64>, actor: i64) -> Vec<String> {
    told_then_saved_as(db, wo, equipment, None, actor).await
}

/// Told for the draft with this equipment and work type, then saved with them (and its title, which
/// the form always sends): the save requires a permit exactly when one was told, of the types told.
/// Returns the rules told.
async fn told_then_saved_as(
    db: &DatabaseConnection,
    wo: &WorkOrder,
    equipment: Option<i64>,
    work_type: Option<&str>,
    actor: i64,
) -> Vec<String> {
    let items = told(
        db,
        PermitPreviewInput {
            wo_id: Some(wo.id),
            equipment_id: equipment,
            work_type_code: work_type.map(str::to_string),
            ..PermitPreviewInput::default()
        },
    )
    .await;
    let mut edit = draft_edit(wo);
    edit.title = Some(wo.title.clone());
    edit.equipment_id = equipment;
    edit.type_code = work_type.map(str::to_string);
    let saved = crate::wo::queries::update_wo_draft_fields(db, edit, Some(actor))
        .await
        .expect("saved");
    assert_eq!(saved.requires_permit, !items.is_empty(), "told {items:?}");
    let held = super::required_set::read(db, wo.id)
        .await
        .expect("set")
        .expect("order")
        .uncleared_types();
    let types: Vec<String> = items.iter().filter_map(|i| i.permit_type_code.clone()).collect();
    assert_eq!(types, held);
    items.into_iter().filter_map(|i| i.rule_code).collect()
}

/// A lifting stays while the draft stays on its site: nothing is told, with its own equipment or
/// with another critical one there.
#[tokio::test]
async fn a_lifted_permit_is_not_told_on_the_site_it_was_lifted_at() {
    for equipment in [None, Some(1), Some(2)] {
        let db = setup().await;
        let actor = admin(&db).await;
        two_more_pumps(&db).await;
        make_critical(&db, 1).await;
        make_critical(&db, 2).await;
        let wo = crate::wo::queries::create_work_order(&db, direct_input(actor, None))
            .await
            .expect("create");
        let wo = lifted_draft(&db, wo.id, actor).await;
        assert!(told_then_saved(&db, &wo, equipment, actor).await.is_empty());
    }
}

/// Moved to another site, the lifting is void: the permit is told again, whether or not a rule
/// matches the new equipment (a type required is never dropped).
#[tokio::test]
async fn a_lifted_permit_is_told_again_when_the_draft_leaves_its_site() {
    for critical_there in [true, false] {
        let db = setup().await;
        let actor = admin(&db).await;
        two_more_pumps(&db).await;
        make_critical(&db, 1).await;
        if critical_there {
            make_critical(&db, 3).await;
        }
        let wo = crate::wo::queries::create_work_order(&db, direct_input(actor, None))
            .await
            .expect("create");
        let wo = lifted_draft(&db, wo.id, actor).await;
        assert_eq!(
            told_then_saved(&db, &wo, Some(3), actor).await,
            vec![CRITICAL_ASSET_RULE_CODE.to_string()]
        );
    }
}

/// The requirement of a safety request, lifted, comes back at another site: told without a rule.
#[tokio::test]
async fn a_lifted_safety_requirement_is_told_again_when_the_draft_leaves_its_site() {
    let db = setup().await;
    let actor = admin(&db).await;
    two_more_pumps(&db).await;
    let converted = convert_request(&db, actor, true).await;
    let wo = lifted_draft(&db, converted.wo_id, actor).await;
    let edited = |equipment| PermitPreviewInput {
        wo_id: Some(wo.id),
        equipment_id: Some(equipment),
        ..PermitPreviewInput::default()
    };
    assert_eq!(told(&db, edited(2)).await, vec![], "same site");
    let items = told(&db, edited(3)).await;
    assert_eq!(items.len(), 1);
    assert_eq!(items[0].rule_code, None);
    assert!(
        told_then_saved(&db, &wo, Some(3), actor).await.is_empty(),
        "no rule named"
    );
}

/// A draft edited with no equipment in hand is told for the one it keeps.
#[tokio::test]
async fn an_edited_draft_is_told_for_the_equipment_it_keeps() {
    let db = setup().await;
    let actor = admin(&db).await;
    let wo = crate::wo::queries::create_work_order(&db, direct_input(actor, None))
        .await
        .expect("create");
    make_critical(&db, 1).await;
    exec(
        &db,
        &format!(
            "UPDATE work_orders SET status_id = (SELECT id FROM work_order_statuses WHERE code = 'draft') \
              WHERE id = {}",
            wo.id
        ),
    )
    .await;
    assert_eq!(
        told_then_saved(&db, &wo, None, actor).await,
        vec![CRITICAL_ASSET_RULE_CODE.to_string()]
    );
}

/// A draft given another work type is told for the new one.
#[tokio::test]
async fn an_edited_draft_is_told_for_its_new_work_type() {
    let db = setup().await;
    let actor = admin(&db).await;
    add_rule(
        &db,
        "INSPECTIONS_HOT",
        serde_json::json!({ "work_type_code": "inspection", "permit_type_code": "hot_work" }),
    )
    .await;
    let created = crate::wo::queries::create_work_order(&db, direct_input(actor, None))
        .await
        .expect("create");
    assert!(!created.requires_permit);
    let wo = back_to_draft(&db, created.id).await;
    assert_eq!(
        told_then_saved_as(&db, &wo, None, Some("inspection"), actor).await,
        vec!["INSPECTIONS_HOT".to_string()]
    );
}

/// A rule received from another PC, that nothing here gave, is judged again by the save: when the
/// list here gives another rule for the new equipment, what was lifted for the first is required
/// again, and told.
#[tokio::test]
async fn a_received_rule_replaced_by_the_save_is_told_even_if_it_was_lifted() {
    let db = setup().await;
    let actor = admin(&db).await;
    two_more_pumps(&db).await;
    add_rule(
        &db,
        "PUMPS_LOTO",
        serde_json::json!({ "equipment_class_code": "PUMP", "permit_type_code": "loto" }),
    )
    .await;
    let wo = crate::wo::queries::create_work_order(&db, direct_input(actor, None))
        .await
        .expect("create");
    assert_eq!(wo.permit_rule_code.as_deref(), Some("PUMPS_LOTO"));
    // As if it came from another PC whose list has a rule this one does not have.
    exec(
        &db,
        "UPDATE reference_values SET is_active = 0 WHERE code = 'PUMPS_LOTO'",
    )
    .await;
    let received = serde_json::json!({
        "cause": "rule_received_unmatched", "rule_code": "PUMPS_LOTO", "permit_type_code": "loto"
    });
    crate::wo::workflow::events::emit_action_event(
        &db,
        wo.id,
        "permit_rule_applied",
        None,
        None,
        None,
        Some(&received.to_string()),
    )
    .await
    .expect("mark");
    let wo = lifted_draft(&db, wo.id, actor).await;
    let edited = |equipment| PermitPreviewInput {
        wo_id: Some(wo.id),
        equipment_id: Some(equipment),
        ..PermitPreviewInput::default()
    };
    assert_eq!(told(&db, edited(2)).await, vec![], "no rule here: the lifting stands");
    make_critical(&db, 2).await;
    assert_eq!(
        told_then_saved(&db, &wo, Some(2), actor).await,
        vec![CRITICAL_ASSET_RULE_CODE.to_string()]
    );
}
