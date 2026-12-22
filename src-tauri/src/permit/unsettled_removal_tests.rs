//! A lock whose removal was received and refused, or is still waiting, protects no work here
//! (`permit::unsettled_removal`): start, resume and activation are refused until the open item is
//! settled, whatever the reason of the refusal.

use sea_orm::{ConnectionTrait, DatabaseConnection, DbBackend, Statement};
use serde_json::{json, Map, Value};

use super::tests::{
    add_isolation, admin_id, advance_to_issued, apply_and_verify, assigned_wo_requiring_permit, create_from_wo,
    create_permit, insert_equipment, scalar_i64, set_status, setup, start,
};
use super::unsettled_removal::CODE_LOCK_REMOVAL_UNSETTLED;
use crate::errors::AppError;
use crate::permit::domain::{PermitIsolation, WorkPermit};

type Payload = Map<String, Value>;

const REFUSED_ORDER: &str = "PERMIT_REMOVAL_LOCK_NOT_REMOVED";

fn ago(minutes: i64) -> String {
    (chrono::Utc::now() - chrono::Duration::minutes(minutes))
        .format("%Y-%m-%dT%H:%M:%SZ")
        .to_string()
}

fn code(err: AppError) -> String {
    match err {
        AppError::OrgValidationFailed(issues) => issues.first().map(|i| i.code.clone()).unwrap_or_default(),
        other => format!("{other:?}"),
    }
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

async fn wo_version(db: &DatabaseConnection, wo_id: i64) -> i64 {
    scalar_i64(db, &format!("SELECT row_version FROM work_orders WHERE id = {wo_id}")).await
}

/// The case found: this PC did not synchronise between the removal and its verification, dated by a
/// slower clock. It refuses both in one row and still holds the lock as fitted and verified: the
/// start is refused while the card is open (escalated included). Settled with nothing else changed,
/// the start goes through: nothing but this check stood between the refused row and the start.
#[tokio::test]
async fn work_does_not_start_while_a_refused_lock_removal_is_open() {
    let db = setup().await;
    let (wo_id, rv, _, lock) = protected_work(&db, "EQ-UNS-1").await;
    let payload = taken_off_and_verified(&db, &lock, Some(ago(1)), ago(4)).await;
    deliver(&db, &lock, 9000, &payload).await;
    apply_inbox(&db).await;

    let (card, kind) = open_card(&db, &lock).await.expect("a card");
    assert_eq!(kind, REFUSED_ORDER);
    assert!(!off_here(&db, &lock).await, "the refused removal is not recorded here");

    let err = start(&db, wo_id, rv).await.expect_err("the lock may be off");
    match &err {
        AppError::OrgValidationFailed(issues) => {
            assert!(
                issues[0].params["lock"].contains("EQ-UNS-1 breaker"),
                "the lock is named: {issues:?}"
            );
        }
        other => panic!("coded refusal expected: {other:?}"),
    }
    assert_eq!(code(err), CODE_LOCK_REMOVAL_UNSETTLED);

    settle(&db, card, "escalate").await;
    let err = start(&db, wo_id, rv).await.expect_err("escalated is still open");
    assert_eq!(code(err), CODE_LOCK_REMOVAL_UNSETTLED);

    settle(&db, card, "accept_local").await;
    start(&db, wo_id, rv).await.expect("checked on site and settled");
}

/// Work on hold does not resume either; a later, accepted version of the lock settles it by itself:
/// the lock is off here too, and the permit no longer protects the work.
#[tokio::test]
async fn work_does_not_resume_and_the_accepted_removal_takes_over() {
    let db = setup().await;
    let (wo_id, rv, _, lock) = protected_work(&db, "EQ-UNS-2").await;
    start(&db, wo_id, rv).await.expect("started");
    let reason = scalar_i64(
        &db,
        "SELECT rv.id FROM reference_values rv JOIN reference_sets rs ON rs.id = rv.set_id \
         JOIN reference_domains rd ON rd.id = rs.domain_id \
         WHERE UPPER(TRIM(rd.code)) = 'WORK.DELAY_REASONS' AND rv.code = 'other' AND rs.status = 'published' LIMIT 1",
    )
    .await;
    crate::wo::execution::pause_wo(
        &db,
        crate::wo::execution::WoPauseInput {
            wo_id,
            actor_id: admin_id(&db).await,
            expected_row_version: wo_version(&db, wo_id).await,
            delay_reason_id: reason,
            comment: None,
        },
    )
    .await
    .expect("pause");
    let resume = || async {
        crate::wo::execution::resume_wo(
            &db,
            crate::wo::execution::WoResumeInput {
                wo_id,
                actor_id: admin_id(&db).await,
                expected_row_version: wo_version(&db, wo_id).await,
                estimated_remaining_hours: None,
            },
        )
        .await
        .map(|_| ())
    };

    let refused = taken_off_and_verified(&db, &lock, Some(ago(1)), ago(4)).await;
    deliver(&db, &lock, 9000, &refused).await;
    apply_inbox(&db).await;
    assert_eq!(code(resume().await.expect_err("refused")), CODE_LOCK_REMOVAL_UNSETTLED);

    let verified_again = taken_off_and_verified(&db, &lock, Some(ago(1)), ago(0)).await;
    deliver(&db, &lock, 9001, &verified_again).await;
    apply_inbox(&db).await;
    assert!(off_here(&db, &lock).await, "the later version applies");
    assert_eq!(code(resume().await.expect_err("lock off")), "LOTO_ISOLATION_REMOVED");
}

/// Activation, for other reasons of refusal and for a removal received but not applied yet.
#[tokio::test]
async fn a_permit_is_not_activated_on_a_lock_whose_removal_is_refused_or_waiting() {
    let db = setup().await;
    for (n, removed_at, waiting) in [
        // Verified with no trace of the lock taken off (a PC before the update).
        (1, None, false),
        // The usual order, refused because the permit is not active here.
        (2, Some(ago(4)), false),
        // Received, not applied yet.
        (3, Some(ago(4)), true),
    ] {
        let asset = insert_equipment(&db, &format!("EQ-UNS-3{n}")).await;
        let wp = advance_to_issued(&db, create_permit(&db, "loto", asset).await).await;
        let lock = apply_and_verify(&db, &add_isolation(&db, wp.id, &format!("Valve {n}")).await).await;
        let payload = taken_off_and_verified(&db, &lock, removed_at, ago(1)).await;
        deliver(&db, &lock, 9000, &payload).await;
        if !waiting {
            apply_inbox(&db).await;
            let (_, kind) = open_card(&db, &lock).await.expect("a card");
            assert_ne!(kind, REFUSED_ORDER, "case {n}: another reason");
        }
        assert!(!off_here(&db, &lock).await, "case {n}");
        let err = set_status(&db, &wp, "active").await.expect_err("the lock may be off");
        assert_eq!(code(err), CODE_LOCK_REMOVAL_UNSETTLED, "case {n}");
    }
}

/// Nothing changes for a permit without such an item: a refused removal of another permit's lock, or
/// a received row of this lock that records no removal, does not hold the work.
#[tokio::test]
async fn an_order_whose_locks_have_no_open_removal_starts_as_before() {
    let db = setup().await;
    let (_, _, _, other_lock) = protected_work(&db, "EQ-UNS-4").await;
    let payload = taken_off_and_verified(&db, &other_lock, Some(ago(1)), ago(4)).await;
    deliver(&db, &other_lock, 9000, &payload).await;
    apply_inbox(&db).await;
    assert!(open_card(&db, &other_lock).await.is_some());

    let (wo_id, rv, _, lock) = protected_work(&db, "EQ-UNS-5").await;
    let same = super::sync_check::local_wire(&db, "permit_isolations", &lock.entity_sync_id)
        .await
        .expect("payload")
        .expect("lock");
    deliver(&db, &lock, 9000, &same).await;
    start(&db, wo_id, rv).await.expect("starts as before");
}
