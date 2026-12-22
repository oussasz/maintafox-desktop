//! Reproduction only, on the code BEFORE the fix: not to merge.

use sea_orm::{ConnectionTrait, DatabaseConnection, DbBackend, Statement};
use serde_json::{json, Map, Value};

use super::tests::{
    add_isolation, admin_id, advance_to_issued, apply_and_verify, assigned_wo_requiring_permit, create_from_wo,
    insert_equipment, scalar_i64, set_status, setup, start,
};
use crate::permit::domain::{PermitIsolation, WorkPermit};

type Payload = Map<String, Value>;

const REFUSED_ORDER: &str = "PERMIT_REMOVAL_LOCK_NOT_REMOVED";

fn ago(minutes: i64) -> String {
    (chrono::Utc::now() - chrono::Duration::minutes(minutes))
        .format("%Y-%m-%dT%H:%M:%SZ")
        .to_string()
}

/// A LOTO permit linked to a planned work order, active, its one lock applied and verified.
async fn protected_work(db: &DatabaseConnection, asset_code: &str) -> (i64, i64, WorkPermit, PermitIsolation) {
    let asset = insert_equipment(db, asset_code).await;
    let (wo_id, rv) = assigned_wo_requiring_permit(db, asset).await;
    let wp = advance_to_issued(db, create_from_wo(db, "loto", wo_id).await.expect("permit")).await;
    let lock = apply_and_verify(db, &add_isolation(db, wp.id, &format!("{asset_code} breaker")).await).await;
    let wp = set_status(db, &wp, "active").await.expect("active");
    (wo_id, rv, wp, lock)
}

/// The lock as another PC sends it once taken off by its applier at `removed_at` and that removal
/// verified by its verifier at `verified_at`, both in one row (the server keeps the latest state).
async fn taken_off_and_verified(
    db: &DatabaseConnection,
    lock: &PermitIsolation,
    removed_at: Option<String>,
    verified_at: String,
) -> Payload {
    let mut p = super::sync_check::local_wire(db, "permit_isolations", &lock.entity_sync_id)
        .await
        .expect("payload")
        .expect("lock");
    if let Some(at) = removed_at {
        let applier = p["applied_by_sync_id"].clone();
        p.insert("removed_by_sync_id".into(), applier);
        p.insert("removed_at".into(), json!(at));
    }
    let verifier = p["verified_by_sync_id"].clone();
    p.insert("removal_verified_by_sync_id".into(), verifier);
    p.insert("removal_verified_at".into(), json!(verified_at));
    p
}

/// Puts the received row in the inbox, not applied yet.
async fn deliver(db: &DatabaseConnection, lock: &PermitIsolation, version: i64, payload: &Payload) {
    for sql in ["DELETE FROM sync_capture_journal", "DELETE FROM sync_outbox"] {
        db.execute_unprepared(sql).await.expect("taken as sent");
    }
    db.execute(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        "INSERT INTO sync_inbox (server_batch_id, checkpoint_token, entity_type, entity_sync_id, operation, \
         row_version, payload_json, payload_hash, apply_status) \
         VALUES (?, 'c1', 'permit_isolations', ?, 'upsert', ?, ?, ?, 'pending')",
        [
            format!("b-{version}-{}", lock.entity_sync_id).into(),
            lock.entity_sync_id.clone().into(),
            version.into(),
            serde_json::to_string(payload).expect("json").into(),
            format!("h-{version}-{}", lock.entity_sync_id).into(),
        ],
    ))
    .await
    .expect("inbox");
}

async fn apply_inbox(db: &DatabaseConnection) {
    let result = crate::sync::materialize::materialize_inbox_batch(db, None)
        .await
        .expect("materialize");
    crate::sync::row_codec::clear_ref_cache();
    assert!(result.errors.is_empty(), "{:?}", result.errors);
}

/// The open card of the lock: its id and kind.
async fn open_card(db: &DatabaseConnection, lock: &PermitIsolation) -> Option<(i64, String)> {
    db.query_one(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        "SELECT id, conflict_type FROM sync_conflicts WHERE entity_type = 'permit_isolations' \
         AND entity_sync_id = ? AND status IN ('new', 'triaged', 'escalated') ORDER BY id DESC LIMIT 1",
        [lock.entity_sync_id.clone().into()],
    ))
    .await
    .expect("query")
    .map(|r| {
        (
            r.try_get_by_index::<i64>(0).expect("id"),
            r.try_get_by_index::<String>(1).expect("kind"),
        )
    })
}

async fn settle(db: &DatabaseConnection, card: i64, action: &str) {
    crate::sync::queries::resolve_sync_conflict(
        db,
        admin_id(db).await,
        crate::sync::domain::ResolveSyncConflictInput {
            conflict_id: card,
            expected_row_version: scalar_i64(db, &format!("SELECT row_version FROM sync_conflicts WHERE id = {card}"))
                .await,
            action: action.into(),
            resolution_note: Some("Cadenas vérifié sur place, bien posé".into()),
        },
    )
    .await
    .expect("settled");
}

/// Whether this PC records the lock as taken off.
async fn off_here(db: &DatabaseConnection, lock: &PermitIsolation) -> bool {
    scalar_i64(
        db,
        &format!(
            "SELECT COUNT(*) FROM permit_isolations WHERE id = {} AND removed_at IS NOT NULL",
            lock.id
        ),
    )
    .await
        == 1
}

async fn refused(db: &DatabaseConnection, asset: &str) -> (i64, i64, PermitIsolation, i64) {
    let (wo_id, rv, _, lock) = protected_work(db, asset).await;
    let payload = taken_off_and_verified(db, &lock, Some(ago(1)), ago(4)).await;
    deliver(db, &lock, 9000, &payload).await;
    apply_inbox(db).await;
    let (card, kind) = open_card(db, &lock).await.expect("a card");
    assert_eq!(kind, REFUSED_ORDER);
    assert!(!off_here(db, &lock).await, "the refused removal is not recorded here");
    (wo_id, rv, lock, card)
}

#[tokio::test]
async fn repro_start_with_the_refused_removal_open() {
    let db = setup().await;
    let (wo_id, rv, _, _) = refused(&db, "EQ-REP-1").await;
    let started = start(&db, wo_id, rv).await;
    assert!(started.is_err(), "FAULT REPRODUCED: work started with the refused lock removal open");
}

#[tokio::test]
async fn repro_start_after_the_refused_removal_is_ignored() {
    let db = setup().await;
    let (wo_id, rv, _, card) = refused(&db, "EQ-REP-2").await;
    settle(&db, card, "dismiss").await;
    let started = start(&db, wo_id, rv).await;
    assert!(started.is_err(), "FAULT REPRODUCED: work started after the refused lock removal was ignored");
}
