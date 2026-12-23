//! L5-08c, remaining lines: work-order lines and close-out details received by synchronisation,
//! re-checked against their author (`changed_by`, migration 309) with the rights held here now
//! (`wo::lines_sync_check`), through the real apply path (`sync::row_codec::apply_row`), on the
//! fixtures of the close-out re-checks.

use sea_orm::{ConnectionTrait, DatabaseConnection, DbBackend, Statement, TransactionTrait};
use serde_json::{json, Map, Value};

use super::closeout_tests::tests::{admin_id, create_wo_in_progress, setup};
use crate::auth::scope_tests::{assign, role, user};
use crate::rbac::permissions::{INV_MANAGE, OT_EDIT};
use crate::sync::materialize::ApplyOutcome;
use crate::wo::execution_actor_sync::{codes, AUTHOR_NOT_RECEIVED};

type Payload = Map<String, Value>;

async fn exec(db: &DatabaseConnection, sql: &str, values: Vec<sea_orm::Value>) {
    db.execute(Statement::from_sql_and_values(DbBackend::Sqlite, sql, values))
        .await
        .unwrap_or_else(|e| panic!("{sql}: {e}"));
}

async fn text(db: &DatabaseConnection, sql: &str, values: Vec<sea_orm::Value>) -> Option<String> {
    db.query_one(Statement::from_sql_and_values(DbBackend::Sqlite, sql, values))
        .await
        .expect(sql)
        .and_then(|r| r.try_get_by_index::<Option<String>>(0).ok().flatten())
}

async fn count(db: &DatabaseConnection, sql: &str, values: Vec<sea_orm::Value>) -> i64 {
    db.query_one(Statement::from_sql_and_values(DbBackend::Sqlite, sql, values))
        .await
        .expect(sql)
        .and_then(|r| r.try_get_by_index::<i64>(0).ok())
        .unwrap_or(0)
}

async fn wire(db: &DatabaseConnection, entity_type: &str, sync_id: &str) -> Payload {
    crate::permit::sync_check::local_wire(db, entity_type, sync_id)
        .await
        .expect("payload")
        .expect("row")
}

fn with(mut p: Payload, changes: &[(&str, Value)]) -> Payload {
    for (k, v) in changes {
        p.insert((*k).to_string(), v.clone());
    }
    p
}

/// Applies a received row as the inbox pass does: kept only when applied.
async fn apply(db: &DatabaseConnection, entity_type: &str, sync_id: &str, payload: &Payload) -> ApplyOutcome {
    let layout = crate::sync::row_layout::layout(db, entity_type).await.expect("layout");
    let tx = db.begin().await.expect("begin");
    let outcome = crate::sync::row_codec::apply_row(
        &tx,
        &layout,
        sync_id,
        "upsert",
        &serde_json::to_string(payload).expect("json"),
    )
    .await
    .expect("apply");
    if matches!(outcome, ApplyOutcome::Applied | ApplyOutcome::Unchanged) {
        tx.commit().await.expect("commit");
    } else {
        tx.rollback().await.expect("rollback");
    }
    crate::sync::row_codec::clear_ref_cache();
    outcome
}

fn code(outcome: &ApplyOutcome) -> Option<&str> {
    match outcome {
        ApplyOutcome::Conflict { code, .. } => Some(code.as_str()),
        _ => None,
    }
}

async fn user_sync(db: &DatabaseConnection, id: i64) -> String {
    text(
        db,
        "SELECT entity_sync_id FROM user_accounts WHERE id = ?",
        vec![id.into()],
    )
    .await
    .expect("user sync id")
}

/// A user holding `permissions` plant-wide, not named on the work order.
async fn person(db: &DatabaseConnection, name: &str, permissions: &[&str]) -> i64 {
    let id = user(db, name).await;
    let r = role(db, &format!("{name}_role"), permissions).await;
    assign(db, id, r, "tenant", None).await;
    i64::from(id)
}

async fn not_received_audits(db: &DatabaseConnection, wo_id: i64) -> i64 {
    count(
        db,
        "SELECT COUNT(*) FROM audit_events WHERE action_code = ? AND target_type = 'work_order' AND target_id = ?",
        vec![AUTHOR_NOT_RECEIVED.into(), wo_id.to_string().into()],
    )
    .await
}

/// A tool of the work order, recorded here by the administrator.
async fn tool_of(db: &DatabaseConnection, wo_id: i64, label: &str) -> String {
    let admin = admin_id(db).await;
    let tool = crate::wo::tools::add_tool(
        db,
        crate::wo::tools::AddToolInput {
            wo_id,
            tool_label: label.into(),
            tool_code: None,
            origin: Some("planned".into()),
            notes: None,
        },
        Some(admin),
    )
    .await
    .expect("tool");
    sync_id_of(db, "work_order_tools", tool.id).await
}

/// The sync id of row `id` of `table`, given one as change capture does (the test database
/// records no capture: a line made here has none yet).
async fn sync_id_of(db: &DatabaseConnection, table: &str, id: i64) -> String {
    exec(
        db,
        &format!(
            "UPDATE {table} SET entity_sync_id = 'lines-' || ? || '-' || id WHERE id = ? AND entity_sync_id IS NULL"
        ),
        vec![table.into(), id.into()],
    )
    .await;
    text(
        db,
        &format!("SELECT entity_sync_id FROM {table} WHERE id = ?"),
        vec![id.into()],
    )
    .await
    .unwrap_or_else(|| panic!("{table} sync id"))
}

/// A tool use received from a colleague holding `ot.edit` but who does not carry the work order
/// out is refused (the reason named); the same use by the administrator (an approver here) is
/// applied, its author kept.
#[tokio::test]
async fn a_tool_use_is_judged_against_its_author() {
    let db = setup().await;
    let (wo_id, _) = create_wo_in_progress(&db).await;
    let colleague = person(&db, "lines_colleague", &[OT_EDIT]).await;
    let tsync = tool_of(&db, wo_id, "Torque wrench").await;
    let base = wire(&db, "work_order_tools", &tsync).await;
    assert_eq!(
        base.get("changed_by_sync_id").and_then(Value::as_str),
        Some(user_sync(&db, admin_id(&db).await).await.as_str()),
        "the writer stamps its author"
    );

    let by_colleague = with(
        base.clone(),
        &[
            ("usage_status", json!("used")),
            ("changed_by_sync_id", json!(user_sync(&db, colleague).await)),
        ],
    );
    let outcome = apply(&db, "work_order_tools", &tsync, &by_colleague).await;
    assert_eq!(code(&outcome), Some(codes::UNAUTHORISED), "{outcome:?}");
    if let ApplyOutcome::Conflict { message, .. } = &outcome {
        assert!(message.contains("refused here"), "the reason is named: {message}");
    }
    assert_eq!(
        text(
            &db,
            "SELECT usage_status FROM work_order_tools WHERE entity_sync_id = ?",
            vec![tsync.clone().into()]
        )
        .await
        .as_deref(),
        Some("planned"),
        "nothing written"
    );

    let by_admin = with(
        base,
        &[
            ("usage_status", json!("used")),
            ("changed_by_sync_id", json!(user_sync(&db, admin_id(&db).await).await)),
        ],
    );
    let outcome = apply(&db, "work_order_tools", &tsync, &by_admin).await;
    assert!(matches!(outcome, ApplyOutcome::Applied), "{outcome:?}");
}

/// A line new here is judged with its author too.
#[tokio::test]
async fn a_new_line_is_judged_against_its_author() {
    let db = setup().await;
    let (wo_id, _) = create_wo_in_progress(&db).await;
    let colleague = person(&db, "lines_newcomer", &[OT_EDIT]).await;
    let tsync = tool_of(&db, wo_id, "Puller").await;
    let base = wire(&db, "work_order_tools", &tsync).await;
    exec(
        &db,
        "DELETE FROM work_order_tools WHERE entity_sync_id = ?",
        vec![tsync.clone().into()],
    )
    .await;
    let received = with(base, &[("changed_by_sync_id", json!(user_sync(&db, colleague).await))]);
    let outcome = apply(&db, "work_order_tools", &tsync, &received).await;
    assert_eq!(code(&outcome), Some(codes::UNAUTHORISED), "{outcome:?}");
}

/// A line from a PC from before migration 309 (no author column) is applied and recorded in the
/// audit trail, never silently; so is a new line naming nobody.
#[tokio::test]
async fn a_line_without_its_author_column_is_applied_and_recorded() {
    let db = setup().await;
    let (wo_id, _) = create_wo_in_progress(&db).await;
    let tsync = tool_of(&db, wo_id, "Gauge").await;
    let base = wire(&db, "work_order_tools", &tsync).await;
    let before = not_received_audits(&db, wo_id).await;

    let mut old_pc = with(base.clone(), &[("usage_status", json!("used"))]);
    old_pc.remove("changed_by_sync_id");
    let outcome = apply(&db, "work_order_tools", &tsync, &old_pc).await;
    assert!(matches!(outcome, ApplyOutcome::Applied), "{outcome:?}");
    assert_eq!(not_received_audits(&db, wo_id).await, before + 1, "recorded");

    let nsync = tool_of(&db, wo_id, "Spare gauge").await;
    let new_line = with(
        wire(&db, "work_order_tools", &nsync).await,
        &[("changed_by_sync_id", Value::Null)],
    );
    exec(
        &db,
        "DELETE FROM work_order_tools WHERE entity_sync_id = ?",
        vec![nsync.clone().into()],
    )
    .await;
    let outcome = apply(&db, "work_order_tools", &nsync, &new_line).await;
    assert!(matches!(outcome, ApplyOutcome::Applied), "{outcome:?}");
    assert_eq!(not_received_audits(&db, wo_id).await, before + 2, "recorded");
}

/// A change of a line held here that names nobody while a column its author answers for changes
/// is refused: the server asks no signature of nobody, so it would dodge the check.
#[tokio::test]
async fn a_line_change_naming_nobody_is_refused() {
    let db = setup().await;
    let (wo_id, _) = create_wo_in_progress(&db).await;
    let tsync = tool_of(&db, wo_id, "Gauge").await;
    // A line written before migration 309: no author held here.
    exec(
        &db,
        "UPDATE work_order_tools SET changed_by_id = NULL WHERE entity_sync_id = ?",
        vec![tsync.clone().into()],
    )
    .await;
    let nobody = with(
        wire(&db, "work_order_tools", &tsync).await,
        &[("usage_status", json!("used")), ("changed_by_sync_id", Value::Null)],
    );
    let outcome = apply(&db, "work_order_tools", &tsync, &nobody).await;
    assert_eq!(code(&outcome), Some(codes::AUTHOR_UNKNOWN), "{outcome:?}");
    assert_eq!(
        text(
            &db,
            "SELECT usage_status FROM work_order_tools WHERE entity_sync_id = ?",
            vec![tsync.into()]
        )
        .await
        .as_deref(),
        Some("planned"),
        "nothing written"
    );
}

/// A change that clears the author held here is refused, even with nothing else changed.
#[tokio::test]
async fn a_line_change_clearing_its_author_is_refused() {
    let db = setup().await;
    let (wo_id, _) = create_wo_in_progress(&db).await;
    let tsync = tool_of(&db, wo_id, "Gauge").await;
    let cleared = with(
        wire(&db, "work_order_tools", &tsync).await,
        &[("changed_by_sync_id", Value::Null)],
    );
    let outcome = apply(&db, "work_order_tools", &tsync, &cleared).await;
    assert_eq!(code(&outcome), Some(codes::UNAUTHORISED), "{outcome:?}");
    if let ApplyOutcome::Conflict { message, .. } = &outcome {
        assert!(
            message.contains("clears who wrote it"),
            "the reason is named: {message}"
        );
    }
    assert!(
        text(
            &db,
            "SELECT CAST(changed_by_id AS TEXT) FROM work_order_tools WHERE entity_sync_id = ?",
            vec![tsync.into()]
        )
        .await
        .is_some(),
        "the author held here is kept"
    );
}

/// What the store writes on a part line (the issue of a quantity "à sortir") is accepted from a
/// storekeeper holding `inv.manage` plant-wide, not from a colleague who only edits work orders
/// and does not carry this one out.
#[tokio::test]
async fn a_store_change_of_a_part_line_is_accepted_from_the_storekeeper() {
    let db = setup().await;
    let (wo_id, _) = create_wo_in_progress(&db).await;
    let admin = admin_id(&db).await;
    let part = crate::wo::parts::add_planned_part_by(
        &db,
        crate::wo::parts::AddPartInput {
            wo_id,
            article_id: None,
            article_ref: Some("JOINT-12".into()),
            quantity_planned: 2.0,
            unit_cost: None,
            stock_location_id: None,
            auto_reserve: Some(false),
            notes: None,
            origin: None,
            is_required: true,
        },
        crate::wo::parts::StockAuthority::MayMoveStock,
        Some(admin),
    )
    .await
    .expect("part");
    let psync = sync_id_of(&db, "work_order_parts", part.id).await;
    let base = wire(&db, "work_order_parts", &psync).await;
    let storekeeper = person(&db, "lines_storekeeper", &[INV_MANAGE]).await;
    let colleague = person(&db, "lines_editor", &[OT_EDIT]).await;
    let issued_by = |who: String| {
        with(
            base.clone(),
            &[
                ("quantity_issued", json!(2.0)),
                ("quantity_used", json!(2.0)),
                ("pending_issue_qty", json!(0.0)),
                ("changed_by_sync_id", json!(who)),
            ],
        )
    };
    let outcome = apply(
        &db,
        "work_order_parts",
        &psync,
        &issued_by(user_sync(&db, colleague).await),
    )
    .await;
    assert_eq!(code(&outcome), Some(codes::UNAUTHORISED), "{outcome:?}");
    let outcome = apply(
        &db,
        "work_order_parts",
        &psync,
        &issued_by(user_sync(&db, storekeeper).await),
    )
    .await;
    assert!(matches!(outcome, ApplyOutcome::Applied), "{outcome:?}");
}

/// The root cause written on another PC is judged with its author (`rca_changed_by`).
#[tokio::test]
async fn a_root_cause_is_judged_against_its_author() {
    let db = setup().await;
    let (wo_id, _) = create_wo_in_progress(&db).await;
    let colleague = person(&db, "lines_rca", &[OT_EDIT]).await;
    let sync = text(
        &db,
        "SELECT entity_sync_id FROM work_orders WHERE id = ?",
        vec![wo_id.into()],
    )
    .await
    .expect("wo sync id");
    let base = wire(&db, "work_orders", &sync).await;
    let rca_by = |who: String| {
        with(
            base.clone(),
            &[
                ("root_cause_summary", json!("Roulement usé")),
                ("rca_changed_by_sync_id", json!(who)),
            ],
        )
    };
    let outcome = apply(&db, "work_orders", &sync, &rca_by(user_sync(&db, colleague).await)).await;
    assert_eq!(code(&outcome), Some(codes::UNAUTHORISED), "{outcome:?}");
    let outcome = apply(
        &db,
        "work_orders",
        &sync,
        &rca_by(user_sync(&db, admin_id(&db).await).await),
    )
    .await;
    assert!(matches!(outcome, ApplyOutcome::Applied), "{outcome:?}");
}

/// The root cause changed before its author lost the right: applied with its audit when the work order
/// received says when it was changed, refused when it does not (its time is the one of an earlier
/// version). A line never says it: refused.
#[tokio::test]
async fn a_change_made_while_its_author_had_the_right_is_applied_only_when_it_says_its_time() {
    for dated in [true, false] {
        let db = setup().await;
        let (wo_id, _) = create_wo_in_progress(&db).await;
        let author = person(&db, "lines_former", &[OT_EDIT]).await;
        let ago = |minutes: i64| {
            (chrono::Utc::now() - chrono::Duration::minutes(minutes))
                .format("%Y-%m-%dT%H:%M:%SZ")
                .to_string()
        };
        exec(
            &db,
            "UPDATE work_orders SET primary_responsible_id = ?, updated_at = ? WHERE id = ?",
            vec![author.into(), ago(120).into(), wo_id.into()],
        )
        .await;
        exec(
            &db,
            "UPDATE user_scope_assignments SET deleted_at = ? WHERE user_id = ?",
            vec![ago(60).into(), author.into()],
        )
        .await;
        let author_sync = user_sync(&db, author).await;
        let sync = text(
            &db,
            "SELECT entity_sync_id FROM work_orders WHERE id = ?",
            vec![wo_id.into()],
        )
        .await
        .expect("wo sync id");
        let mut received = with(
            wire(&db, "work_orders", &sync).await,
            &[
                ("root_cause_summary", json!("Roulement usé")),
                ("rca_changed_by_sync_id", json!(author_sync)),
            ],
        );
        if dated {
            received.insert("updated_at".into(), json!(ago(90)));
        }
        let outcome = apply(&db, "work_orders", &sync, &received).await;
        assert_eq!(
            code(&outcome),
            (!dated).then_some(codes::UNAUTHORISED),
            "dated: {dated}, {outcome:?}"
        );

        let tsync = tool_of(&db, wo_id, "Torque wrench").await;
        let received = with(
            wire(&db, "work_order_tools", &tsync).await,
            &[
                ("changed_by_sync_id", json!(author_sync)),
                ("usage_status", json!("used")),
                ("updated_at", json!(ago(90))),
            ],
        );
        let outcome = apply(&db, "work_order_tools", &tsync, &received).await;
        assert_eq!(code(&outcome), Some(codes::UNAUTHORISED), "a line: {outcome:?}");
        assert_eq!(
            count(
                &db,
                "SELECT COUNT(*) FROM audit_events WHERE action_code = ? AND target_id = ?",
                vec![codes::RIGHT_ENDED_SINCE.into(), wo_id.to_string().into()],
            )
            .await,
            i64::from(dated)
        );
    }
}
