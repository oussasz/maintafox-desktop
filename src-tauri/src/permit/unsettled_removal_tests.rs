//! A lock whose removal was received and refused, or is still waiting, protects no work here
//! (`permit::unsettled_removal`): start, resume and activation are refused until the open item is
//! settled, whatever the reason of the refusal.

use sea_orm::{ConnectionTrait, DatabaseConnection, DbBackend, Statement};
use serde_json::{json, Map, Value};

use super::tests::{
    action, add_isolation, admin_id, advance_to_issued, apply_and_verify, assigned_wo_requiring_permit, create_from_wo,
    create_permit, insert_equipment, scalar_i64, set_status, setup, start, take_off,
};
use super::unsettled_removal::CODE_LOCK_REMOVAL_UNSETTLED;
use crate::errors::AppError;
use crate::permit::domain::{PermitIsolation, WorkPermit};
use crate::sync::domain::SyncConflictRecord;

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
        AppError::ValidationFailed(messages) => messages
            .first()
            .and_then(|m| m.split(':').next())
            .unwrap_or_default()
            .to_string(),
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

/// Notices of a lock that may be off under running work received by `user_id`.
async fn removal_notices_to(db: &DatabaseConnection, user_id: i64) -> i64 {
    scalar_i64(
        db,
        &format!(
            "SELECT COUNT(*) FROM notifications n JOIN notification_events e ON e.id = n.notification_event_id \
             WHERE e.category_code = 'permit_ended_under_work' AND e.message_key = 'permit_lock_removal_under_work' \
               AND n.recipient_user_id = {user_id}"
        ),
    )
    .await
}

/// The person's choice on a card, with the box "lock checked on site" ticked or not.
async fn choose(
    db: &DatabaseConnection,
    card: i64,
    action: &str,
    lock_checked_on_site: bool,
) -> Result<SyncConflictRecord, AppError> {
    choose_with(db, card, action, lock_checked_on_site, &[]).await
}

/// [`choose`], the person having been shown the `other` cards of the lock too.
async fn choose_with(
    db: &DatabaseConnection,
    card: i64,
    action: &str,
    lock_checked_on_site: bool,
    other: &[i64],
) -> Result<SyncConflictRecord, AppError> {
    crate::sync::queries::resolve_sync_conflict(
        db,
        admin_id(db).await,
        crate::sync::domain::ResolveSyncConflictInput {
            conflict_id: card,
            expected_row_version: scalar_i64(db, &format!("SELECT row_version FROM sync_conflicts WHERE id = {card}"))
                .await,
            action: action.into(),
            resolution_note: Some("Cadenas vérifié sur place, bien posé".into()),
            lock_checked_on_site,
            other_lock_reports: other.to_vec(),
        },
    )
    .await
}

/// The lock's removal received, refused because verified before it was made, and its card.
async fn refused_removal(db: &DatabaseConnection, lock: &PermitIsolation) -> i64 {
    let payload = taken_off_and_verified(db, lock, Some(ago(1)), ago(4)).await;
    deliver(db, lock, 9000, &payload).await;
    apply_inbox(db).await;
    let (card, kind) = open_card(db, lock).await.expect("a card");
    assert_eq!(kind, REFUSED_ORDER);
    card
}

/// The version of the lock this PC takes as the server's.
async fn applied_version(db: &DatabaseConnection, lock: &PermitIsolation) -> i64 {
    scalar_i64(
        db,
        &format!(
            "SELECT synced_row_version FROM sync_entity_state WHERE entity_type = 'permit_isolations' \
             AND entity_sync_id = '{}'",
            lock.entity_sync_id
        ),
    )
    .await
}

/// Changes of the lock waiting to be sent.
async fn waiting_to_be_sent(db: &DatabaseConnection, lock: &PermitIsolation) -> i64 {
    crate::sync::capture::drain_capture_journal(db).await.expect("drained");
    scalar_i64(
        db,
        &format!(
            "SELECT COUNT(*) FROM sync_outbox WHERE entity_type = 'permit_isolations' \
             AND entity_sync_id = '{}' AND status = 'pending'",
            lock.entity_sync_id
        ),
    )
    .await
}

/// The card as the sync centre lists it.
async fn listed(db: &DatabaseConnection, card: i64) -> SyncConflictRecord {
    crate::sync::queries::list_sync_conflicts(db, crate::sync::domain::SyncConflictFilter::default())
        .await
        .expect("list")
        .into_iter()
        .find(|c| c.id == card)
        .expect("the card is listed")
}

/// The details of the audit event of the choice made on `card`.
async fn audited(db: &DatabaseConnection, card: i64) -> Value {
    let row = db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT details_json FROM audit_events WHERE action_code = ? AND target_id = ?",
            [
                crate::sync::queries::CONFLICT_RESOLVED_ACTION.into(),
                card.to_string().into(),
            ],
        ))
        .await
        .expect("query")
        .expect("one audit event");
    serde_json::from_str(&row.try_get_by_index::<String>(0).expect("details")).expect("readable details")
}

async fn permit_now(db: &DatabaseConnection, wp: &WorkPermit) -> WorkPermit {
    super::queries::get_work_permit(db, wp.id)
        .await
        .expect("read")
        .expect("permit")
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

    choose(&db, card, "escalate", false).await.expect("escalated");
    let err = start(&db, wo_id, rv).await.expect_err("escalated is still open");
    assert_eq!(code(err), CODE_LOCK_REMOVAL_UNSETTLED);

    choose(&db, card, "accept_local", true).await.expect("kept");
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
                paper_permit_confirmed: false,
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

const REMOVAL_OPEN: &str = "GATE_SYNC_CONFLICT_LOCK_REMOVAL_OPEN";
const UNKNOWN_HERE: &str = "GATE_SYNC_CONFLICT_LOCK_UNKNOWN_HERE";
const REPORT_OUTDATED: &str = "GATE_SYNC_CONFLICT_LOCK_REPORT_OUTDATED";
const CHECK_REQUIRED: &str = "GATE_SYNC_CONFLICT_LOCK_CHECK_REQUIRED";

/// Dismissing the card would only hide it: refused while the permit is live and the lock not off
/// here, and the start stays refused.
#[tokio::test]
async fn the_card_of_a_removed_lock_is_not_dismissed_while_its_permit_is_live() {
    let db = setup().await;
    let (wo_id, rv, wp, lock) = protected_work(&db, "EQ-UNS-6").await;
    let card = refused_removal(&db, &lock).await;

    // The screen is told what the server accepts.
    let shown = listed(&db, card).await.lock_removal.expect("a lock removal card");
    assert!(shown.lock.contains("EQ-UNS-6 breaker"), "{shown:?}");
    assert_eq!(shown.permit.as_deref(), Some(wp.code.as_str()));
    assert!(
        !shown.off_here && !shown.unknown_here && !shown.permit_ended_here,
        "{shown:?}"
    );

    // The box is about "keep mine" only: it does not open "dismiss".
    for checked in [false, true] {
        let err = choose(&db, card, "dismiss", checked).await.expect_err("not dismissed");
        assert_eq!(code(err), REMOVAL_OPEN);
    }
    assert!(open_card(&db, &lock).await.is_some(), "still open");
    let err = start(&db, wo_id, rv).await.expect_err("still refused");
    assert_eq!(code(err), CODE_LOCK_REMOVAL_UNSETTLED);
}

/// The lock found off on site: its removal is recorded here with the card open. The card may then be
/// dismissed, and the start is refused because the lock is off.
#[tokio::test]
async fn recording_the_removal_here_settles_the_card() {
    let db = setup().await;
    let (wo_id, rv, _, lock) = protected_work(&db, "EQ-UNS-7").await;
    let card = refused_removal(&db, &lock).await;

    take_off(&db, &lock).await;
    assert!(off_here(&db, &lock).await);
    let err = start(&db, wo_id, rv).await.expect_err("the lock is off");
    assert_eq!(code(err), "LOTO_ISOLATION_REMOVED");

    let settled = choose(&db, card, "dismiss", false).await.expect("dismissed");
    assert_eq!(settled.status, "dismissed");
    assert!(settled.lock_removal.expect("a lock removal card").off_here);
    let err = start(&db, wo_id, rv).await.expect_err("the lock is still off");
    assert_eq!(code(err), "LOTO_ISOLATION_REMOVED");
}

/// The way out when nothing else is possible: the permit is cancelled with the card open, the card
/// may then be dismissed, and the work starts under a new permit with its own lock.
#[tokio::test]
async fn cancelling_the_permit_settles_the_card_and_a_new_permit_protects_the_work() {
    let db = setup().await;
    let (wo_id, _, wp, lock) = protected_work(&db, "EQ-UNS-8").await;
    let card = refused_removal(&db, &lock).await;

    let cancelled = set_status(&db, &permit_now(&db, &wp).await, "cancelled")
        .await
        .expect("cancelled with the card open");
    assert_eq!(cancelled.status, "cancelled");

    let fresh = advance_to_issued(&db, create_from_wo(&db, "loto", wo_id).await.expect("new permit")).await;
    apply_and_verify(&db, &add_isolation(&db, fresh.id, "EQ-UNS-8 new lock").await).await;
    set_status(&db, &fresh, "active").await.expect("active");
    start(&db, wo_id, wo_version(&db, wo_id).await)
        .await
        .expect("the card of the cancelled permit does not hold the new one");

    let settled = choose(&db, card, "dismiss", false).await.expect("dismissed");
    assert!(settled.lock_removal.expect("a lock removal card").permit_ended_here);
}

/// Keeping this PC's version says that the lock is on the machine: refused without the person's
/// confirmation, and kept with it in the audit trail.
#[tokio::test]
async fn the_lock_is_kept_as_fitted_only_once_checked_on_site() {
    let db = setup().await;
    let (wo_id, rv, wp, lock) = protected_work(&db, "EQ-UNS-9").await;
    let card = refused_removal(&db, &lock).await;

    let err = choose(&db, card, "accept_local", false).await.expect_err("not checked");
    assert_eq!(code(err), CHECK_REQUIRED);
    let err = start(&db, wo_id, rv).await.expect_err("nothing settled");
    assert_eq!(code(err), CODE_LOCK_REMOVAL_UNSETTLED);

    choose(&db, card, "accept_local", true).await.expect("kept");
    let details = audited(&db, card).await;
    assert_eq!(details["lock_checked_on_site"], json!(true));
    assert_eq!(details["permit"], json!(wp.code));
    assert!(
        details["lock"].as_str().is_some_and(|l| l.contains("EQ-UNS-9 breaker")),
        "{details}"
    );
    start(&db, wo_id, rv).await.expect("checked on site and kept");
}

/// Another PC kept the lock as fitted and sent it: that newer version applies here, but it does not say
/// that anybody checked on site. The start stays refused until the check is confirmed here, and nothing
/// is sent: the version applied stays the base.
#[tokio::test]
async fn a_newer_fitted_version_does_not_release_the_work() {
    let db = setup().await;
    let (wo_id, rv, _, lock) = protected_work(&db, "EQ-UNS-15").await;
    let card = refused_removal(&db, &lock).await;
    let fitted = super::sync_check::local_wire(&db, "permit_isolations", &lock.entity_sync_id)
        .await
        .expect("payload")
        .expect("lock");
    deliver(&db, &lock, 9001, &fitted).await;
    apply_inbox(&db).await;
    assert_eq!(applied_version(&db, &lock).await, 9001, "the newer version applies");

    let err = start(&db, wo_id, rv).await.expect_err("nobody checked here");
    assert_eq!(code(err), CODE_LOCK_REMOVAL_UNSETTLED);
    assert!(listed(&db, card).await.lock_removal.expect("a card").outdated);
    let err = choose(&db, card, "dismiss", true).await.expect_err("not dismissed");
    assert_eq!(code(err), REMOVAL_OPEN);
    let err = choose(&db, card, "accept_remote", true)
        .await
        .expect_err("an older version is not taken");
    assert_eq!(code(err), REPORT_OUTDATED);
    let err = choose(&db, card, "accept_local", false).await.expect_err("not checked");
    assert_eq!(code(err), CHECK_REQUIRED);

    choose(&db, card, "accept_local", true).await.expect("checked on site");
    assert_eq!(applied_version(&db, &lock).await, 9001, "the base does not go back");
    assert_eq!(waiting_to_be_sent(&db, &lock).await, 0, "nothing is sent");
    start(&db, wo_id, rv).await.expect("checked on site here");
}

/// Two refused reports of one lock: one check on site settles both, from either card, on top of the
/// newest version; the audit names both. A report the person was not shown stays open.
#[tokio::test]
async fn one_check_on_site_settles_every_report_shown() {
    let db = setup().await;
    for (n, from_newest) in [(1, true), (2, false)] {
        let (wo_id, rv, _, lock) = protected_work(&db, &format!("EQ-UNS-16{n}")).await;
        let older = refused_removal(&db, &lock).await;
        let again = taken_off_and_verified(&db, &lock, Some(ago(1)), ago(3)).await;
        deliver(&db, &lock, 9001, &again).await;
        apply_inbox(&db).await;
        let (newest, _) = open_card(&db, &lock).await.expect("a second card");
        assert_ne!(newest, older, "case {n}");
        let (chosen, other) = if from_newest { (newest, older) } else { (older, newest) };
        let shown = listed(&db, chosen).await.lock_removal.expect("a card").other_reports;
        assert_eq!(shown, vec![other], "case {n}");

        choose_with(&db, chosen, "accept_local", true, &shown)
            .await
            .expect("checked on site");
        assert!(open_card(&db, &lock).await.is_none(), "case {n}: both settled");
        assert_eq!(
            applied_version(&db, &lock).await,
            9001,
            "case {n}: the newest is the base"
        );
        assert_eq!(waiting_to_be_sent(&db, &lock).await, 1, "case {n}: sent once");
        let details = audited(&db, chosen).await;
        let mut versions: Vec<i64> = details["reports"]
            .as_array()
            .expect("reports")
            .iter()
            .filter_map(|r| r["version"].as_i64())
            .collect();
        versions.sort_unstable();
        assert_eq!(versions, vec![9000, 9001], "case {n}");
        start(&db, wo_id, rv).await.expect("checked on site");
    }

    // The version applied lies between the two reports: the newer one is the base, and this PC's
    // version is sent, even from the older card.
    let (wo_id, rv, _, lock) = protected_work(&db, "EQ-UNS-165").await;
    let older = refused_removal(&db, &lock).await;
    let fitted = super::sync_check::local_wire(&db, "permit_isolations", &lock.entity_sync_id)
        .await
        .expect("payload")
        .expect("lock");
    deliver(&db, &lock, 9001, &fitted).await;
    apply_inbox(&db).await;
    let again = taken_off_and_verified(&db, &lock, Some(ago(1)), ago(3)).await;
    deliver(&db, &lock, 9002, &again).await;
    apply_inbox(&db).await;
    let card = listed(&db, older).await.lock_removal.expect("a card");
    assert!(card.outdated);
    assert_eq!(card.other_reports.len(), 1);
    choose_with(&db, older, "accept_local", true, &card.other_reports)
        .await
        .expect("checked on site");
    assert_eq!(applied_version(&db, &lock).await, 9002);
    assert_eq!(waiting_to_be_sent(&db, &lock).await, 1);
    start(&db, wo_id, rv).await.expect("checked on site");

    // The second report arrived after the person read the screen.
    let (wo_id, rv, _, lock) = protected_work(&db, "EQ-UNS-163").await;
    let first = refused_removal(&db, &lock).await;
    let shown = listed(&db, first).await.lock_removal.expect("a card").other_reports;
    assert!(shown.is_empty());
    let again = taken_off_and_verified(&db, &lock, Some(ago(0)), ago(3)).await;
    deliver(&db, &lock, 9001, &again).await;
    apply_inbox(&db).await;
    choose_with(&db, first, "accept_local", true, &shown)
        .await
        .expect("the first is settled");
    let (left, _) = open_card(&db, &lock).await.expect("the second stays open");
    assert_ne!(left, first);
    let err = start(&db, wo_id, rv).await.expect_err("a report not answered");
    assert_eq!(code(err), CODE_LOCK_REMOVAL_UNSETTLED);

    // The card of another lock is never settled with this one, even when named.
    let (_, _, _, stranger) = protected_work(&db, "EQ-UNS-164").await;
    let strange = refused_removal(&db, &stranger).await;
    choose_with(&db, left, "accept_local", true, &[strange])
        .await
        .expect("its own card");
    assert!(open_card(&db, &stranger).await.is_some());
    start(&db, wo_id, rv).await.expect("both reports answered");
}

/// The lock found off while the permit cannot record it (issued, not active): the permit is cancelled,
/// the removal is recorded on it, and the card may be dismissed.
#[tokio::test]
async fn a_lock_found_off_under_an_issued_permit_is_recorded_once_it_is_cancelled() {
    let db = setup().await;
    let asset = insert_equipment(&db, "EQ-UNS-17").await;
    let wp = advance_to_issued(&db, create_permit(&db, "loto", asset).await).await;
    let lock = apply_and_verify(&db, &add_isolation(&db, wp.id, "EQ-UNS-17 breaker").await).await;
    let payload = taken_off_and_verified(&db, &lock, Some(ago(4)), ago(1)).await;
    deliver(&db, &lock, 9000, &payload).await;
    apply_inbox(&db).await;
    let (card, _) = open_card(&db, &lock).await.expect("a card");

    let applier = lock.applied_by_id.expect("applied");
    let removal = || super::queries::record_permit_isolation_removed(&db, action(&lock), applier);
    removal().await.expect_err("not on an issued permit");
    set_status(&db, &permit_now(&db, &wp).await, "cancelled")
        .await
        .expect("cancelled with the card open");
    removal().await.expect("recorded on the cancelled permit");
    assert!(off_here(&db, &lock).await);
    choose(&db, card, "dismiss", false).await.expect("dismissed");
}

/// A PC that never held the lock: its permit is active without it, the start is refused, and there is
/// no version to keep, box ticked or not.
#[tokio::test]
async fn a_removed_lock_unknown_here_holds_the_work_and_cannot_be_kept() {
    let db = setup().await;
    let asset = insert_equipment(&db, "EQ-UNS-10").await;
    let (wo_id, rv) = assigned_wo_requiring_permit(&db, asset).await;
    let wp = advance_to_issued(&db, create_from_wo(&db, "loto", wo_id).await.expect("permit")).await;
    apply_and_verify(&db, &add_isolation(&db, wp.id, "Known breaker").await).await;
    let unknown = apply_and_verify(&db, &add_isolation(&db, wp.id, "Unknown valve").await).await;
    let wp = set_status(&db, &wp, "active").await.expect("active");
    let payload = taken_off_and_verified(&db, &unknown, Some(ago(1)), ago(4)).await;
    db.execute_unprepared(&format!("DELETE FROM permit_isolations WHERE id = {}", unknown.id))
        .await
        .expect("never received here");
    deliver(&db, &unknown, 9000, &payload).await;
    apply_inbox(&db).await;
    let (card, _) = open_card(&db, &unknown).await.expect("a card");
    let locks = super::queries::list_permit_isolations(&db, wp.id).await.expect("locks");
    assert_eq!(locks.len(), 1, "the lock is not in the permit's list");

    let err = start(&db, wo_id, rv)
        .await
        .expect_err("a lock of the permit may be off");
    assert_eq!(code(err), CODE_LOCK_REMOVAL_UNSETTLED);
    for checked in [false, true] {
        let err = choose(&db, card, "accept_local", checked)
            .await
            .expect_err("nothing to keep");
        assert_eq!(code(err), UNKNOWN_HERE);
    }
    let err = choose(&db, card, "dismiss", false)
        .await
        .expect_err("the permit is live");
    assert_eq!(code(err), REMOVAL_OPEN);

    set_status(&db, &permit_now(&db, &wp).await, "cancelled")
        .await
        .expect("cancelled");
    choose(&db, card, "dismiss", false).await.expect("dismissed");
}

/// A permit past its expiry has not ended: its expiry may still be moved (here while it is prepared,
/// by a received version once active), so the card stays.
#[tokio::test]
async fn a_permit_past_its_expiry_does_not_let_the_card_be_dismissed() {
    let db = setup().await;
    for (n, activate) in [(1, false), (2, true)] {
        let asset = insert_equipment(&db, &format!("EQ-UNS-11{n}")).await;
        let wp = advance_to_issued(&db, create_permit(&db, "loto", asset).await).await;
        let lock = apply_and_verify(&db, &add_isolation(&db, wp.id, &format!("Valve {n}")).await).await;
        if activate {
            set_status(&db, &wp, "active").await.expect("active");
        }
        let card = refused_removal(&db, &lock).await;
        db.execute_unprepared(&format!(
            "UPDATE work_permits SET expires_at = '{}' WHERE id = {}",
            ago(60),
            wp.id
        ))
        .await
        .expect("expired");
        let err = choose(&db, card, "dismiss", false).await.expect_err("not ended");
        assert_eq!(code(err), REMOVAL_OPEN, "case {n}");
    }
}

/// An ordinary conflict on a lock (no removal in the received version) is settled as before.
#[tokio::test]
async fn an_ordinary_conflict_on_a_lock_is_dismissed_or_kept_as_before() {
    let db = setup().await;
    for (n, action, status) in [(1, "dismiss", "dismissed"), (2, "accept_local", "resolved_local")] {
        let (_, _, _, lock) = protected_work(&db, &format!("EQ-UNS-12{n}")).await;
        let mut payload = super::sync_check::local_wire(&db, "permit_isolations", &lock.entity_sync_id)
            .await
            .expect("payload")
            .expect("lock");
        // Verified by its own fitter: refused, with no removal in it.
        let fitter = payload["applied_by_sync_id"].clone();
        payload.insert("verified_by_sync_id".into(), fitter);
        deliver(&db, &lock, 9000, &payload).await;
        apply_inbox(&db).await;
        let (card, _) = open_card(&db, &lock).await.expect("a card");
        let settled = choose(&db, card, action, false).await.expect("as before");
        assert_eq!(settled.status, status);
        assert_eq!(settled.lock_removal, None);
    }
}

/// Work running when the removal arrives: its responsible and the close-right holders of the permit's
/// site are told, once, and again for another removal of the lock only. The work is not put on hold.
#[tokio::test]
async fn running_work_is_told_once_that_a_lock_may_be_off() {
    use crate::auth::scope_tests::{assign, node, role, user};
    let db = setup().await;
    let (wo_id, rv, _, lock) = protected_work(&db, "EQ-UNS-13").await;
    // After the equipment, which creates its site under a fixed number: the first site would be that one.
    let elsewhere_site = node(&db, "UNS-OTHER", None).await;
    let closer = role(&db, "uns closer", &[crate::rbac::permissions::PTW_CLOSE]).await;
    let here = user(&db, "uns_closer_here").await;
    let elsewhere = user(&db, "uns_closer_elsewhere").await;
    assign(&db, here, closer, "org_node", Some(1)).await;
    assign(&db, elsewhere, closer, "org_node", Some(elsewhere_site)).await;
    let (here, elsewhere) = (i64::from(here), i64::from(elsewhere));
    let responsible = admin_id(&db).await;
    assert_ne!(elsewhere_site, 1, "another site than the permit's");

    // Work running under a permit without such an item: nobody is told.
    start(&db, wo_id, rv).await.expect("started");
    assert_eq!(crate::permit::ended_hold::sweep(&db).await.removal_notices, 0);
    assert_eq!(removal_notices_to(&db, responsible).await, 0);

    // The pass that receives the removal tells them; the next sweeps do not repeat it.
    let removed_at = ago(1);
    let payload = taken_off_and_verified(&db, &lock, Some(removed_at.clone()), ago(4)).await;
    deliver(&db, &lock, 9000, &payload).await;
    apply_inbox(&db).await;
    assert_eq!(open_card(&db, &lock).await.expect("a card").1, REFUSED_ORDER);
    for _ in 0..2 {
        let report = crate::permit::ended_hold::sweep(&db).await;
        assert_eq!((report.removal_notices, report.failures), (0, 0));
    }
    assert_eq!(removal_notices_to(&db, responsible).await, 1);
    assert_eq!(removal_notices_to(&db, here).await, 1);
    assert_eq!(removal_notices_to(&db, elsewhere).await, 0);
    let running = scalar_i64(
        &db,
        &format!(
            "SELECT COUNT(*) FROM work_orders w JOIN work_order_statuses s ON s.id = w.status_id \
             WHERE w.id = {wo_id} AND s.code = 'in_progress'"
        ),
    )
    .await;
    assert_eq!(running, 1, "told, not held");

    // A later version of the same removal, refused too: already told.
    let again = taken_off_and_verified(&db, &lock, Some(removed_at), ago(3)).await;
    deliver(&db, &lock, 9001, &again).await;
    apply_inbox(&db).await;
    assert_eq!(removal_notices_to(&db, here).await, 1);

    // Another removal of the lock: told again.
    let other = taken_off_and_verified(&db, &lock, Some(ago(0)), ago(2)).await;
    deliver(&db, &lock, 9002, &other).await;
    apply_inbox(&db).await;
    assert_eq!(removal_notices_to(&db, here).await, 2);
}

/// The permit screen, the LOTO card and the planning readiness say that the lock is to be checked, and
/// count it as verified again once it was found fitted.
#[tokio::test]
async fn a_lock_that_may_be_off_is_never_shown_as_simply_fitted() {
    let db = setup().await;
    let (wo_id, _, wp, lock) = protected_work(&db, "EQ-UNS-14").await;
    let shown = || async {
        let locks = super::queries::list_permit_isolations(&db, wp.id).await.expect("locks");
        let card = super::queries::get_loto_card_view(&db, wp.id, lock.id)
            .await
            .expect("card");
        let findings: Vec<&str> = crate::planning::readiness::permit_findings(&db, "work_order", wo_id, None)
            .await
            .expect("findings")
            .iter()
            .map(|f| f.reason_code)
            .collect();
        (locks[0].removal_unsettled, card.removal_unsettled, findings)
    };
    assert_eq!(shown().await, (false, false, vec![]));

    let card = refused_removal(&db, &lock).await;
    assert_eq!(shown().await, (true, true, vec![CODE_LOCK_REMOVAL_UNSETTLED]));

    choose(&db, card, "accept_local", true).await.expect("kept");
    assert_eq!(shown().await, (false, false, vec![]));
}
