//! Per-user signing, capture side (design v9 §9): every staged change records whose session made
//! it, the outbox never merges two makers, and a change made while nobody is signed in has none.

use chrono::{TimeDelta, Utc};
use sea_orm::DatabaseConnection;

use super::capture::{
    current_capture_actor, drain_capture_journal, restage_current_state, set_capture_actor, CaptureActor,
};
use super::signing::{own_account_upload, EnrolOutcome, EnrolWait, LastWork, OwnAccountUpload};
use super::test_support::{exec, scalar_i64, started_device_db, CreatedRow, RowFactory};
use crate::auth::signing_keys::{self, password_hash_digest, UnlockedSigningKey};

/// Local account id used for a test user sync id (the stored session row names it).
fn local_id(user_sync_id: &str) -> i64 {
    match user_sync_id {
        "user-v" => 101,
        "user-u" => 102,
        "user-n" => 103,
        "user-b" => 104,
        _ => 199,
    }
}

/// `user_sync_id` signs in on this PC: an open stored session, and capture for that user.
async fn sign_in(db: &DatabaseConnection, user_sync_id: &str) {
    sign_in_until(db, user_sync_id, Utc::now() + TimeDelta::hours(1)).await;
}

async fn sign_in_until(db: &DatabaseConnection, user_sync_id: &str, expires_at: chrono::DateTime<Utc>) {
    let user_id = local_id(user_sync_id);
    exec(
        db,
        "INSERT OR REPLACE INTO app_sessions (id, user_id, created_at, expires_at, last_activity_at, is_revoked)
         VALUES (?, ?, '2026-01-01T00:00:00Z', ?, NULL, 0)",
        vec![
            format!("session-{user_id}").into(),
            user_id.to_string().into(),
            expires_at.to_rfc3339().into(),
        ],
    )
    .await;
    set_capture_actor(
        db,
        Some(&CaptureActor {
            user_sync_id,
            user_id,
            session_id: &format!("session-{user_id}"),
            expires_at,
        }),
    )
    .await
    .expect("sign in");
}

fn session_end() -> chrono::DateTime<Utc> {
    Utc::now() + TimeDelta::hours(1)
}

async fn makers(db: &DatabaseConnection, entity_sync_id: &str) -> Vec<(i64, Option<String>)> {
    use sea_orm::{ConnectionTrait, DatabaseBackend, Statement};
    db.query_all(Statement::from_sql_and_values(
        DatabaseBackend::Sqlite,
        "SELECT row_version, maker_user_sync_id FROM sync_outbox WHERE entity_sync_id = ? ORDER BY id",
        [entity_sync_id.into()],
    ))
    .await
    .expect("outbox")
    .iter()
    .map(|r| {
        (
            r.try_get::<i64>("", "row_version").expect("row_version"),
            r.try_get::<Option<String>>("", "maker_user_sync_id").expect("maker"),
        )
    })
    .collect()
}

async fn set_reference(db: &DatabaseConnection, rowid: i64, reference: &str) {
    exec(
        db,
        "UPDATE user_scope_assignments SET scope_type = 'tenant', scope_reference = ? WHERE id = ?",
        vec![reference.into(), rowid.into()],
    )
    .await;
}

#[tokio::test]
async fn only_the_session_user_is_the_maker_and_makers_never_merge() {
    let db = started_device_db().await;
    set_capture_actor(&db, None).await.expect("no actor");
    let mut factory = RowFactory::new();
    let row = factory.create(&db, "user_scope_assignments").await.expect("row");
    drain_capture_journal(&db).await.expect("drain");
    // Made while nobody is signed in (startup seeders, background jobs): no maker, nobody signs.
    assert_eq!(makers(&db, &row.entity_sync_id).await, vec![(1, None)]);

    sign_in(&db, "user-v").await;
    assert_eq!(
        current_capture_actor(&db).await.expect("actor").as_deref(),
        Some("user-v")
    );
    set_reference(&db, row.rowid, "x").await;
    // V signs out and U signs in before any push: V's change is staged as V's first.
    sign_in(&db, "user-u").await;
    set_reference(&db, row.rowid, "y").await;
    set_capture_actor(&db, None).await.expect("U signs out");

    assert_eq!(
        makers(&db, &row.entity_sync_id).await,
        vec![
            (1, None),
            (2, Some("user-v".to_string())),
            (3, Some("user-u".to_string())),
        ]
    );
    assert_eq!(current_capture_actor(&db).await.expect("actor"), None);
}

/// Inbound rows are applied with capture suppressed: nothing is journaled, so no session user can
/// ever sign a row received from another PC.
#[tokio::test]
async fn suppressed_writes_are_not_captured_for_the_session_user() {
    let db = started_device_db().await;
    let mut factory = RowFactory::new();
    let row = factory.create(&db, "user_scope_assignments").await.expect("row");
    sign_in(&db, "user-u").await;
    exec(&db, "INSERT INTO sync_capture_suppression (id) VALUES (1)", vec![]).await;
    set_reference(&db, row.rowid, "z").await;
    exec(&db, "DELETE FROM sync_capture_suppression", vec![]).await;
    set_capture_actor(&db, None).await.expect("sign out");
    assert!(makers(&db, &row.entity_sync_id)
        .await
        .iter()
        .all(|(_, maker)| maker.as_deref() != Some("user-u")));
}

/// The password of [`user_with_key`]'s accounts, and its stored hash.
const FIRST_PASSWORD: &str = "pw-123456789";
const FIRST_HASH: &str = "pw-123456789#first";

/// An account with [`FIRST_PASSWORD`]. `first_administrator`: as the first-start screen makes it.
async fn insert_account(db: &DatabaseConnection, sync_id: &str, first_administrator: bool) {
    exec(
        db,
        "INSERT INTO user_accounts (entity_sync_id, username, identity_mode, password_hash, is_active, is_admin,
             force_password_change, password_changed_at, failed_login_attempts, created_at, updated_at, row_version)
         VALUES (?, ?, 'local', ?, 1, ?, 0, '2026-01-01T00:00:00Z', 0, '2026-01-01T00:00:00Z',
                 '2026-01-01T00:00:00Z', 1)",
        vec![
            sync_id.into(),
            format!("login-{sync_id}").into(),
            FIRST_HASH.into(),
            i64::from(first_administrator).into(),
        ],
    )
    .await;
}

async fn user_with_key(
    db: &DatabaseConnection,
    sync_id: &str,
    enrolled: bool,
) -> crate::auth::signing_keys::UnlockedSigningKey {
    use sea_orm::{ConnectionTrait, DatabaseBackend, Statement};
    insert_account(db, sync_id, false).await;
    let user_id: i64 = db
        .query_one(Statement::from_sql_and_values(
            DatabaseBackend::Sqlite,
            "SELECT id FROM user_accounts WHERE entity_sync_id = ?",
            [sync_id.into()],
        ))
        .await
        .expect("select")
        .expect("user")
        .try_get("", "id")
        .expect("id");
    let key = crate::auth::signing_keys::unlock_or_create(db, user_id, sync_id, FIRST_PASSWORD, FIRST_HASH)
        .await
        .expect("key");
    if enrolled {
        crate::auth::signing_keys::mark_enrolled(db, key.key_id())
            .await
            .expect("enrolled");
    }
    key
}

async fn signatures(db: &DatabaseConnection, entity_sync_id: &str) -> Vec<Vec<super::transport::wire::WireSignature>> {
    use sea_orm::{ConnectionTrait, DatabaseBackend, Statement};
    db.query_all(Statement::from_sql_and_values(
        DatabaseBackend::Sqlite,
        "SELECT signatures_json FROM sync_outbox WHERE entity_sync_id = ? ORDER BY id",
        [entity_sync_id.into()],
    ))
    .await
    .expect("outbox")
    .iter()
    .map(|r| {
        r.try_get::<Option<String>>("", "signatures_json")
            .expect("signatures")
            .map(|s| serde_json::from_str(&s).expect("json"))
            .unwrap_or_default()
    })
    .collect()
}

async fn awaiting(db: &DatabaseConnection, entity_sync_id: &str) -> Vec<bool> {
    use sea_orm::{ConnectionTrait, DatabaseBackend, Statement};
    db.query_all(Statement::from_sql_and_values(
        DatabaseBackend::Sqlite,
        format!(
            "SELECT {} AS held FROM sync_outbox o WHERE o.entity_sync_id = ? ORDER BY o.id",
            super::signing::AWAITING_MAKER_SIGNATURE_SQL
        ),
        [entity_sync_id.into()],
    ))
    .await
    .expect("awaiting")
    .iter()
    .map(|r| r.try_get::<bool>("", "held").expect("held"))
    .collect()
}

/// Only the maker's own enrolled key signs; another user's held key never signs it; an item
/// waiting for its maker holds back the later changes of the same record.
#[tokio::test]
async fn only_the_makers_key_signs_and_unsigned_items_wait() {
    use crate::auth::signing_keys::{change_signing_message, hold_session_key, release_session_keys, verify_signature};
    let db = started_device_db().await;
    let v_key = user_with_key(&db, "user-v", true).await;
    let u_key = user_with_key(&db, "user-u", true).await;
    let mut factory = RowFactory::new();
    let row = factory.create(&db, "user_scope_assignments").await.expect("row");
    sign_in(&db, "user-v").await;
    set_reference(&db, row.rowid, "x").await;
    sign_in(&db, "user-u").await;
    set_reference(&db, row.rowid, "y").await;
    set_capture_actor(&db, None).await.expect("none");

    // U is signed in (V is not): U's key does not sign V's item, so V's and U's items wait.
    release_session_keys();
    hold_session_key(u_key, session_end());
    super::signing::sign_pending_items(&db, "tenant-1").await.expect("sign");
    let sigs = signatures(&db, &row.entity_sync_id).await;
    assert!(sigs[1].is_empty(), "V's change is not signed by U");
    assert_eq!(sigs[2][0].user_sync_id, "user-u");
    assert_eq!(awaiting(&db, &row.entity_sync_id).await, vec![false, true, true]);

    // V signs in: V's item is signed by V's key, and nothing waits any more.
    hold_session_key(v_key, session_end());
    super::signing::sign_pending_items(&db, "tenant-1").await.expect("sign");
    let sigs = signatures(&db, &row.entity_sync_id).await;
    assert_eq!(sigs[1].len(), 1);
    assert_eq!(sigs[1][0].user_sync_id, "user-v");
    assert_eq!(awaiting(&db, &row.entity_sync_id).await, vec![false, false, false]);

    // The signature verifies over the exact item (server rule §7).
    use sea_orm::{ConnectionTrait, DatabaseBackend, Statement};
    let item = db
        .query_one(Statement::from_sql_and_values(
            DatabaseBackend::Sqlite,
            "SELECT entity_type, operation, row_version, base_row_version, payload_json FROM sync_outbox
             WHERE entity_sync_id = ? ORDER BY id LIMIT 1 OFFSET 1",
            [row.entity_sync_id.clone().into()],
        ))
        .await
        .expect("item")
        .expect("row");
    let held = crate::auth::signing_keys::held_key("user-v").expect("held");
    let payload: String = item.try_get("", "payload_json").expect("payload");
    let message = change_signing_message(&crate::auth::signing_keys::ChangeSigningInput {
        tenant_id: "tenant-1",
        entity_type: &item.try_get::<String>("", "entity_type").expect("type"),
        entity_sync_id: &row.entity_sync_id,
        operation: &item.try_get::<String>("", "operation").expect("op"),
        row_version: item.try_get("", "row_version").expect("rv"),
        base_row_version: item.try_get("", "base_row_version").expect("base"),
        payload_json: &payload,
        signer_user_sync_id: "user-v",
        key_id: held.key_id(),
    });
    let sig = base64::Engine::decode(&base64::engine::general_purpose::STANDARD, &sigs[1][0].signature).expect("b64");
    assert!(verify_signature(held.public_key(), &message, &sig));
    release_session_keys();
}

/// A key not enrolled with the server yet never signs (the server would refuse the item).
#[tokio::test]
async fn an_unenrolled_key_does_not_sign() {
    let db = started_device_db().await;
    let key = user_with_key(&db, "user-n", false).await;
    let mut factory = RowFactory::new();
    let row = factory.create(&db, "user_scope_assignments").await.expect("row");
    sign_in(&db, "user-n").await;
    set_reference(&db, row.rowid, "x").await;
    set_capture_actor(&db, None).await.expect("none");

    crate::auth::signing_keys::hold_session_key(key, session_end());
    super::signing::sign_pending_items(&db, "tenant-1").await.expect("sign");
    assert!(signatures(&db, &row.entity_sync_id).await[1].is_empty());
    assert_eq!(awaiting(&db, &row.entity_sync_id).await[1], true);
}

/// A session that expired or was closed without a sign-out (expiry, deactivation, password reset
/// elsewhere, a clear that failed) makes nobody the maker of later changes (review F1).
#[tokio::test]
async fn an_expired_or_closed_session_captures_nobody() {
    let db = started_device_db().await;
    let mut factory = RowFactory::new();
    let row = factory.create(&db, "user_scope_assignments").await.expect("row");

    sign_in(&db, "user-u").await;
    exec(&db, "UPDATE app_sessions SET is_revoked = 1", vec![]).await;
    assert_eq!(current_capture_actor(&db).await.expect("actor"), None);
    set_reference(&db, row.rowid, "closed").await;

    sign_in_until(&db, "user-u", Utc::now() - TimeDelta::minutes(1)).await;
    assert_eq!(current_capture_actor(&db).await.expect("actor"), None);
    set_reference(&db, row.rowid, "expired").await;
    drain_capture_journal(&db).await.expect("drain");

    assert!(makers(&db, &row.entity_sync_id)
        .await
        .iter()
        .all(|(_, maker)| maker.is_none()));
}

/// A held key past its session's expiry never signs (review F1).
#[tokio::test]
async fn a_key_past_its_session_expiry_does_not_sign() {
    let db = started_device_db().await;
    let key = user_with_key(&db, "user-u", true).await;
    let mut factory = RowFactory::new();
    let row = factory.create(&db, "user_scope_assignments").await.expect("row");
    sign_in(&db, "user-u").await;
    set_reference(&db, row.rowid, "x").await;
    set_capture_actor(&db, None).await.expect("none");

    crate::auth::signing_keys::hold_session_key(key, Utc::now() - TimeDelta::seconds(1));
    assert!(crate::auth::signing_keys::held_key("user-u").is_none());
    super::signing::sign_pending_items(&db, "tenant-1").await.expect("sign");
    assert!(signatures(&db, &row.entity_sync_id).await[1].is_empty());
    assert!(awaiting(&db, &row.entity_sync_id).await[1]);
}

/// When the action commits, the second signer's key signs right away exactly the items of that
/// record by that maker staged after their password was checked and naming them; the item is
/// then sent once the maker signed and the second signer's key is enrolled (review F2, review of
/// 5feb40ade: the co-signature no longer depends on the second signer staying here).
#[tokio::test]
async fn a_committed_action_is_cosigned_at_once_and_only_its_item() {
    use sea_orm::{ConnectionTrait, DatabaseBackend, Statement};
    let db = started_device_db().await;
    let v_key = user_with_key(&db, "user-v", true).await;
    let b_key = user_with_key(&db, "user-b", true).await;
    let b_local: i64 = db
        .query_one(Statement::from_sql_and_values(
            DatabaseBackend::Sqlite,
            "SELECT id FROM user_accounts WHERE entity_sync_id = 'user-b'",
            [],
        ))
        .await
        .expect("select")
        .expect("user")
        .try_get("", "id")
        .expect("id");
    let mut factory = RowFactory::new();
    let row = factory.create(&db, "user_scope_assignments").await.expect("row");
    sign_in(&db, "user-v").await;
    // An earlier change of V, staged before B typed the password: never co-signed by B.
    set_reference(&db, row.rowid, "before").await;
    drain_capture_journal(&db).await.expect("drain");
    let after: i64 = db
        .query_one(Statement::from_string(
            DatabaseBackend::Sqlite,
            "SELECT MAX(id) AS m FROM sync_outbox".to_string(),
        ))
        .await
        .expect("select")
        .expect("row")
        .try_get("", "m")
        .expect("max");
    // The action: V records B as the approver.
    exec(
        &db,
        "UPDATE user_scope_assignments SET assigned_by_id = ? WHERE id = ?",
        vec![b_local.into(), row.rowid.into()],
    )
    .await;
    let grant = super::signing::CosignGrant {
        entity_type: "user_scope_assignments".to_string(),
        entity_sync_id: row.entity_sync_id.clone(),
        maker_user_sync_id: "user-v".to_string(),
        author_field: "assigned_by_sync_id".to_string(),
    };
    let n = super::signing::cosign_committed(&db, &b_key, &grant, after, "tenant-1")
        .await
        .expect("cosign");
    assert_eq!(n, 1);
    let sigs = signatures(&db, &row.entity_sync_id).await;
    assert!(
        sigs[1].iter().all(|s| s.user_sync_id != "user-b"),
        "earlier item not co-signed"
    );
    assert_eq!(sigs.last().expect("item")[0].user_sync_id, "user-b");

    // The maker signs at the push; B's key is enrolled: nothing waits.
    crate::auth::signing_keys::hold_session_key(v_key, session_end());
    super::signing::sign_pending_items(&db, "tenant-1").await.expect("sign");
    assert!(!*awaiting(&db, &row.entity_sync_id).await.last().expect("item"));
    crate::auth::signing_keys::release_session_keys();
}

/// The second signer's key was revoked after they signed and before the item was sent (account
/// disabled, password changed on another PC). They cannot sign it again: it is sent as it is, for the
/// server to refuse it where the user sees it, not held for ever.
#[tokio::test]
async fn an_item_cosigned_with_a_key_revoked_since_is_sent() {
    let db = started_device_db().await;
    let b_key = user_with_key(&db, "user-b", true).await;
    let (_, row) = signed_in_with_key(&db, true).await;
    let after = scalar_i64(&db, "SELECT MAX(id) FROM sync_outbox", vec![]).await;
    exec(
        &db,
        "UPDATE user_scope_assignments SET assigned_by_id =
             (SELECT id FROM user_accounts WHERE entity_sync_id = 'user-b') WHERE id = ?",
        vec![row.rowid.into()],
    )
    .await;
    let grant = super::signing::CosignGrant {
        entity_type: RECORD.to_string(),
        entity_sync_id: row.entity_sync_id.clone(),
        maker_user_sync_id: USER.to_string(),
        author_field: "assigned_by_sync_id".to_string(),
    };
    let cosigned = super::signing::cosign_committed(&db, &b_key, &grant, after, "tenant-1")
        .await
        .expect("cosign");
    assert_eq!(cosigned, 1);
    let revoked = revoked_key("user-b", b_key.key_id().to_string());
    answer(&db, vec![], vec![revoked], vec![]).await;

    let push = super::queries::get_sync_push_payload(&db, Some(1000))
        .await
        .expect("push");
    let [item] = push.outbox_batch.as_slice() else {
        panic!("the cosigned item is not sent: {:?}", push.outbox_batch);
    };
    assert_eq!(item.entity_sync_id, row.entity_sync_id);
    let sigs = signatures(&db, &row.entity_sync_id).await;
    let signers: Vec<&str> = sigs
        .last()
        .expect("item")
        .iter()
        .map(|s| s.user_sync_id.as_str())
        .collect();
    assert_eq!(signers, [USER, "user-b"], "both signatures go with it");
    signing_keys::release_session_keys();
}

/// A staged second signer's key is taken once, and never after the session ends.
#[tokio::test]
async fn a_staged_cosigner_key_is_taken_once() {
    use crate::auth::signing_keys::{hold_cosigner_key, release_session_keys, take_cosigner_key};
    let db = started_device_db().await;
    let key = user_with_key(&db, "user-b", true).await;
    hold_cosigner_key(key, 7);
    let (_, after) = take_cosigner_key("user-b").expect("staged");
    assert_eq!(after, 7);
    assert!(take_cosigner_key("user-b").is_none(), "taken once");
    let again = user_with_key(&db, "user-n", true).await;
    hold_cosigner_key(again, 0);
    release_session_keys();
    assert!(take_cosigner_key("user-n").is_none(), "released with the session");
}

/// An item that sets or changes an author field naming someone other than its maker is held until
/// that person signed it; an unchanged author field named in the payload is not (review F3).
#[test]
fn required_cosigners_follow_set_or_changed_author_fields() {
    use super::signing::required_cosigners;
    let before = r#"{"assigned_by_sync_id":"user-x","scope_reference":"a"}"#;
    // Unchanged author (made by someone earlier): nobody else must sign.
    let edit = r#"{"assigned_by_sync_id":"user-x","scope_reference":"b"}"#;
    assert!(required_cosigners("user_scope_assignments", edit, Some(before), "user-v").is_empty());
    // Changed to another person: that person must sign.
    let other = r#"{"assigned_by_sync_id":"user-b","scope_reference":"a"}"#;
    assert_eq!(
        required_cosigners("user_scope_assignments", other, Some(before), "user-v"),
        vec!["user-b".to_string()]
    );
    // Changed to the maker: the maker's own signature is enough.
    let own = r#"{"assigned_by_sync_id":"user-v","scope_reference":"a"}"#;
    assert!(required_cosigners("user_scope_assignments", own, Some(before), "user-v").is_empty());
    // New to the server: every author it names is set.
    assert_eq!(
        required_cosigners("user_scope_assignments", before, None, "user-v"),
        vec!["user-x".to_string()]
    );
}

/// The push holds back an item naming a second signer who has not signed it, even when its maker
/// did, and the later changes of the same record with it (review F3).
#[tokio::test]
async fn an_item_naming_an_unsigned_second_person_is_held() {
    use sea_orm::{ConnectionTrait, DatabaseBackend, Statement};
    let db = started_device_db().await;
    let v_key = user_with_key(&db, "user-v", true).await;
    let _b_key = user_with_key(&db, "user-b", true).await;
    let b_local: i64 = db
        .query_one(Statement::from_sql_and_values(
            DatabaseBackend::Sqlite,
            "SELECT id FROM user_accounts WHERE entity_sync_id = 'user-b'",
            [],
        ))
        .await
        .expect("select")
        .expect("user")
        .try_get("", "id")
        .expect("id");
    let mut factory = RowFactory::new();
    let row = factory.create(&db, "user_scope_assignments").await.expect("row");
    sign_in(&db, "user-v").await;
    exec(
        &db,
        "UPDATE user_scope_assignments SET assigned_by_id = ? WHERE id = ?",
        vec![b_local.into(), row.rowid.into()],
    )
    .await;
    set_reference(&db, row.rowid, "later").await;
    drain_capture_journal(&db).await.expect("drain");

    crate::auth::signing_keys::hold_session_key(v_key, session_end());
    super::signing::sign_pending_items(&db, "tenant-1").await.expect("sign");
    let sigs = signatures(&db, &row.entity_sync_id).await;
    assert_eq!(sigs.last().expect("item")[0].user_sync_id, "user-v");
    assert!(
        *awaiting(&db, &row.entity_sync_id).await.last().expect("item"),
        "B named, not signed: held"
    );
    crate::auth::signing_keys::release_session_keys();
}

/// A rewritten unsent item loses its signatures and is judged again (review F7).
#[tokio::test]
async fn a_rewritten_item_loses_its_signatures() {
    use sea_orm::{ConnectionTrait, DatabaseBackend, Statement};
    let db = started_device_db().await;
    let key = user_with_key(&db, "user-u", true).await;
    let mut factory = RowFactory::new();
    let row = factory.create(&db, "user_scope_assignments").await.expect("row");
    sign_in(&db, "user-u").await;
    set_reference(&db, row.rowid, "x").await;
    drain_capture_journal(&db).await.expect("drain");
    crate::auth::signing_keys::hold_session_key(key, session_end());
    super::signing::sign_pending_items(&db, "tenant-1").await.expect("sign");
    assert!(!signatures(&db, &row.entity_sync_id).await[1].is_empty());

    exec(
        &db,
        "UPDATE sync_outbox SET payload_json = '{}', payload_hash = 'rewritten' WHERE entity_sync_id = ? AND maker_user_sync_id = 'user-u'",
        vec![row.entity_sync_id.clone().into()],
    )
    .await;
    let cleared = db
        .query_one(Statement::from_sql_and_values(
            DatabaseBackend::Sqlite,
            "SELECT signatures_json IS NULL AND awaiting_signers_json IS NULL AS cleared FROM sync_outbox
             WHERE entity_sync_id = ? AND maker_user_sync_id = 'user-u'",
            [row.entity_sync_id.clone().into()],
        ))
        .await
        .expect("select")
        .expect("row")
        .try_get::<bool>("", "cleared")
        .expect("cleared");
    assert!(cleared);
    crate::auth::signing_keys::release_session_keys();
}

// ── Enrolment retry once the user's own account reached the server ─────────────────────────

/// The first administrator's account, made on this PC outside any session (first-start screen),
/// staged in the outbox and not sent yet.
/// One `factory` per test: a fresh factory repeats its values (username) and the second account
/// would clash with the first.
async fn unsent_own_account(db: &DatabaseConnection, factory: &mut RowFactory) -> String {
    set_capture_actor(db, None).await.expect("no actor");
    let row = factory.create(db, "user_accounts").await.expect("account");
    exec(
        db,
        "UPDATE user_accounts SET password_hash = ? WHERE id = ?",
        vec![format!("hash-of-{}", row.entity_sync_id).into(), row.rowid.into()],
    )
    .await;
    drain_capture_journal(db).await.expect("drain");
    row.entity_sync_id
}

/// The password [`unsent_own_account`] gave the account, as a key made for it is bound to it.
fn account_password(account: &str) -> String {
    password_hash_digest(&format!("hash-of-{account}"))
}

/// An enrolment attempt that answers `outcomes` in turn and counts its calls.
fn scripted_enrolment(
    outcomes: Vec<crate::sync::signing::EnrolOutcome>,
) -> (
    std::sync::Arc<std::sync::atomic::AtomicUsize>,
    impl FnMut() -> std::future::Ready<crate::errors::AppResult<crate::sync::signing::EnrolOutcome>>,
) {
    let calls = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let counter = calls.clone();
    let attempt = move || {
        let n = counter.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        std::future::ready(Ok(outcomes[n.min(outcomes.len() - 1)]))
    };
    (calls, attempt)
}

const RETRY_POLL: std::time::Duration = std::time::Duration::from_millis(5);
const RETRY_WINDOW: std::time::Duration = std::time::Duration::from_secs(10);

const ENROL_WAIT: EnrolWait = EnrolWait {
    poll: RETRY_POLL,
    locked_pause: RETRY_POLL,
    window: RETRY_WINDOW,
};

async fn upload_state(db: &DatabaseConnection, account: &str, password_digest: &str) -> OwnAccountUpload {
    own_account_upload(db, account, password_digest).await.expect("state")
}

/// The background enrolment with `outcomes` as the server's answers: the last one, and how many
/// attempts were made.
async fn enrol_scripted(
    db: &DatabaseConnection,
    account: &str,
    password_digest: &str,
    outcomes: Vec<EnrolOutcome>,
    still_held: bool,
) -> (EnrolOutcome, usize) {
    let (calls, attempt) = scripted_enrolment(outcomes);
    let outcome = super::signing::enrol_when_account_reaches_server(
        db,
        account,
        password_digest,
        attempt,
        || still_held,
        ENROL_WAIT,
    )
    .await
    .expect("enrol");
    (outcome, calls.load(std::sync::atomic::Ordering::SeqCst))
}

async fn set_every_item(db: &DatabaseConnection, status: &'static str) {
    exec(db, "UPDATE sync_outbox SET status = ?", vec![status.into()]).await;
}

/// The first administrator of a new plant signs in before their account was sent: the server is not
/// asked before it accepted the account, then once.
#[tokio::test]
async fn enrolment_waits_for_a_new_account_to_reach_the_server() {
    use std::sync::atomic::Ordering;
    let db = started_device_db().await;
    let mut factory = RowFactory::new();
    let account = unsent_own_account(&db, &mut factory).await;
    let password = account_password(&account);
    assert_eq!(
        upload_state(&db, &account, &password).await,
        OwnAccountUpload::PasswordUnsent
    );

    let (calls, attempt) = scripted_enrolment(vec![EnrolOutcome::Enrolled]);
    let acker = {
        let db = db.clone();
        let calls = calls.clone();
        tokio::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_millis(40)).await;
            let before_the_ack = calls.load(Ordering::SeqCst);
            set_every_item(&db, "acked").await;
            before_the_ack
        })
    };
    let outcome =
        super::signing::enrol_when_account_reaches_server(&db, &account, &password, attempt, || true, ENROL_WAIT)
            .await
            .expect("enrol");
    assert_eq!(acker.await.expect("acker"), 0, "not tried before the ack");
    assert_eq!((outcome, calls.load(Ordering::SeqCst)), (EnrolOutcome::Enrolled, 1));
}

/// A refusal for an account the server already knows (received from it, or already accepted) is
/// final: no retry, no second password check.
#[tokio::test]
async fn enrolment_refused_for_an_account_already_on_the_server_is_not_retried() {
    let db = started_device_db().await;
    let mut factory = RowFactory::new();
    let account = unsent_own_account(&db, &mut factory).await;
    let password = account_password(&account);
    set_every_item(&db, "acked").await;
    let refused_first = || vec![EnrolOutcome::Refused, EnrolOutcome::Enrolled];
    assert_eq!(upload_state(&db, &account, &password).await, OwnAccountUpload::Settled);
    assert_eq!(
        enrol_scripted(&db, &account, &password, refused_first(), true).await,
        (EnrolOutcome::Refused, 1)
    );

    // Received from the server: nothing of it in this PC's outbox.
    exec(&db, "DELETE FROM sync_outbox", vec![]).await;
    assert_eq!(upload_state(&db, &account, &password).await, OwnAccountUpload::Settled);
    assert_eq!(
        enrol_scripted(&db, &account, &password, refused_first(), true).await,
        (EnrolOutcome::Refused, 1)
    );
}

/// An unreachable server, and one that refuses to look because of earlier failures, are asked again
/// for a plain sign-in too: a password change made later in the session needs this key.
#[tokio::test]
async fn enrolment_is_tried_until_the_server_answers_or_the_session_ends() {
    let db = started_device_db().await;
    let mut factory = RowFactory::new();
    let account = unsent_own_account(&db, &mut factory).await;
    let password = account_password(&account);
    set_every_item(&db, "acked").await;
    let answers = || {
        vec![
            EnrolOutcome::Unavailable,
            EnrolOutcome::Unavailable,
            EnrolOutcome::Locked,
            EnrolOutcome::Enrolled,
        ]
    };
    assert_eq!(
        enrol_scripted(&db, &account, &password, answers(), true).await,
        (EnrolOutcome::Enrolled, 4)
    );
    assert_eq!(
        enrol_scripted(&db, &account, &password, answers(), false).await,
        (EnrolOutcome::Unavailable, 1),
        "signed out"
    );
}

/// No attempt is made while the server refused the account, or when the session ended first (the
/// password copy is not kept beyond the session).
#[tokio::test]
async fn enrolment_is_never_tried_for_a_refused_account_or_after_sign_out() {
    let db = started_device_db().await;
    let mut factory = RowFactory::new();
    let account = unsent_own_account(&db, &mut factory).await;
    let password = account_password(&account);
    let enrolled = || vec![EnrolOutcome::Enrolled];
    assert_eq!(
        enrol_scripted(&db, &account, &password, enrolled(), false).await,
        (EnrolOutcome::Unavailable, 0),
        "signed out while waiting"
    );

    set_every_item(&db, "rejected").await;
    assert_eq!(
        upload_state(&db, &account, &password).await,
        OwnAccountUpload::PasswordUnsent
    );
    let (calls, attempt) = scripted_enrolment(enrolled());
    let outcome = super::signing::enrol_when_account_reaches_server(
        &db,
        &account,
        &password,
        attempt,
        || true,
        EnrolWait {
            window: std::time::Duration::from_millis(40),
            ..ENROL_WAIT
        },
    )
    .await
    .expect("enrol");
    assert_eq!(
        (outcome, calls.load(std::sync::atomic::Ordering::SeqCst)),
        (EnrolOutcome::Unavailable, 0),
        "until the window passed"
    );

    // Sent again and accepted: the refused item no longer counts.
    restage_current_state(&db, ACCOUNT, &account, &[])
        .await
        .expect("sent again");
    exec(
        &db,
        "UPDATE sync_outbox SET status = 'acked' WHERE status = 'pending'",
        vec![],
    )
    .await;
    assert_eq!(upload_state(&db, &account, &password).await, OwnAccountUpload::Settled);
}

/// The account was reactivated on this PC and that change is not sent yet: the server refuses, and
/// is asked once more when it has the change, also when it arrives during the refused attempt.
#[tokio::test]
async fn enrolment_refused_while_another_change_of_the_account_waits_is_retried_after_it() {
    let db = started_device_db().await;
    let mut factory = RowFactory::new();
    let account = unsent_own_account(&db, &mut factory).await;
    let password = account_password(&account);
    set_every_item(&db, "acked").await;
    exec(
        &db,
        "UPDATE user_accounts SET display_name = 'Reactivated' WHERE entity_sync_id = ?",
        vec![account.clone().into()],
    )
    .await;
    assert_eq!(
        upload_state(&db, &account, &password).await,
        OwnAccountUpload::OtherChangeUnsent
    );
    let calls = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let attempt = {
        let db = db.clone();
        let calls = calls.clone();
        move || {
            let db = db.clone();
            let n = calls.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            async move {
                if n == 0 {
                    drain_capture_journal(&db).await.expect("drain");
                    set_every_item(&db, "acked").await;
                    Ok(EnrolOutcome::Refused)
                } else {
                    Ok(EnrolOutcome::Enrolled)
                }
            }
        }
    };
    let outcome =
        super::signing::enrol_when_account_reaches_server(&db, &account, &password, attempt, || true, ENROL_WAIT)
            .await
            .expect("enrol");
    assert_eq!(
        (outcome, calls.load(std::sync::atomic::Ordering::SeqCst)),
        (EnrolOutcome::Enrolled, 2)
    );
}

/// After a password change the account sent when it was created says nothing of the new password:
/// the change itself must be accepted, whether it is still captured or already staged.
#[tokio::test]
async fn the_new_password_is_unsent_until_the_change_itself_is_accepted() {
    let db = started_device_db().await;
    let mut factory = RowFactory::new();
    let account = unsent_own_account(&db, &mut factory).await;
    set_every_item(&db, "acked").await;
    exec(
        &db,
        "UPDATE user_accounts SET password_hash = 'hash-new' WHERE entity_sync_id = ?",
        vec![account.clone().into()],
    )
    .await;
    let new_password = password_hash_digest("hash-new");
    // Captured, then staged.
    for _ in 0..2 {
        assert_eq!(
            upload_state(&db, &account, &new_password).await,
            OwnAccountUpload::PasswordUnsent
        );
        drain_capture_journal(&db).await.expect("drain");
    }
    assert_eq!(
        upload_state(&db, &account, &account_password(&account)).await,
        OwnAccountUpload::Settled,
        "the first password reached the server"
    );
    set_every_item(&db, "acked").await;
    assert_eq!(
        upload_state(&db, &account, &new_password).await,
        OwnAccountUpload::Settled
    );
}

// ── Password change of the signed-in user (design §6) ──────────────────────────────────────

const USER: &str = "user-u";

/// The sync server's rules for keys: the items of an exchange are judged in order; an item must be
/// signed, and only by keys the server knows (never one it revoked); a changed password hash, even
/// of the same password, or a disabled account revokes every key of the user from there on, for good,
/// and the answer says so; a key is enrolled only while the account is active, with its password as
/// the server has it at that moment.
struct KeyServer {
    /// `USER`'s keys.
    keys: std::collections::HashSet<String>,
    revoked: std::collections::HashSet<String>,
    /// Revoked keys this PC was not told about yet.
    unannounced: Vec<String>,
    /// The administrator's key, never revoked here.
    administrator_key: Option<String>,
    /// It has `USER`'s account: it takes no key of an account it was not sent.
    known: bool,
    password_hash: String,
    active: bool,
    /// Password checks asked for, whatever the answer.
    checks: usize,
}

impl KeyServer {
    /// Has `USER`'s account as [`signed_in_with_key`] made it.
    fn knowing(key_ids: &[&str]) -> Self {
        Self {
            keys: key_ids.iter().map(ToString::to_string).collect(),
            revoked: std::collections::HashSet::new(),
            unannounced: Vec::new(),
            administrator_key: None,
            known: true,
            password_hash: FIRST_HASH.to_string(),
            active: true,
            checks: 0,
        }
    }

    /// [`KeyServer::knowing`], and the administrator's key too.
    fn with_administrator(administrator: &UnlockedSigningKey, key_ids: &[&str]) -> Self {
        Self {
            administrator_key: Some(administrator.key_id().to_string()),
            ..Self::knowing(key_ids)
        }
    }

    /// Was not sent `USER`'s account yet.
    fn without_account(administrator: &UnlockedSigningKey) -> Self {
        Self {
            known: false,
            ..Self::with_administrator(administrator, &[])
        }
    }

    fn check_password(&mut self, key_id: &str, password: &str) -> EnrolOutcome {
        self.checks += 1;
        // A stored hash of these tests is `password#salt`.
        if !self.known || !self.active || self.password_hash.split_once('#').map(|(p, _)| p) != Some(password) {
            return EnrolOutcome::Refused;
        }
        // A key presented again, even revoked, is answered `key_already_enrolled`, which this PC
        // reads as enrolled; a revoked one stays revoked.
        if !self.revoked.contains(key_id) {
            self.keys.insert(key_id.to_string());
        }
        EnrolOutcome::Enrolled
    }

    /// One look of the background enrolment of `key_id`, for which `password` was typed: `None`
    /// when it did not ask the server.
    async fn try_enrol(&mut self, db: &DatabaseConnection, key_id: &str, password: &str) -> Option<EnrolOutcome> {
        let checks = self.checks;
        let digest = key_password_digest(db, key_id).await;
        let attempt = || {
            let outcome = self.check_password(key_id, password);
            async move {
                if outcome == EnrolOutcome::Enrolled {
                    signing_keys::mark_enrolled(db, key_id).await.expect("enrolled");
                }
                Ok(outcome)
            }
        };
        let outcome =
            super::signing::enrol_when_account_reaches_server(db, USER, &digest, attempt, || false, ENROL_WAIT)
                .await
                .expect("enrolment");
        (self.checks > checks).then_some(outcome)
    }

    async fn enrol(&mut self, db: &DatabaseConnection, key_id: &str, password: &str) {
        assert_eq!(self.try_enrol(db, key_id, password).await, Some(EnrolOutcome::Enrolled));
    }

    /// One exchange: every item sent must be accepted. Returns them with the key of their maker.
    async fn exchange(&mut self, db: &DatabaseConnection) -> Vec<(String, String)> {
        self.exchange_up_to(db, 1000).await
    }

    /// [`KeyServer::exchange`] of at most `limit` items.
    async fn exchange_up_to(&mut self, db: &DatabaseConnection, limit: i64) -> Vec<(String, String)> {
        let push = super::queries::get_sync_push_payload(db, Some(limit))
            .await
            .expect("push");
        let mut accepted = Vec::new();
        let mut acknowledged = Vec::new();
        for item in &push.outbox_batch {
            let signatures: Vec<super::transport::wire::WireSignature> = item
                .signatures_json
                .as_deref()
                .map(|s| serde_json::from_str(s).expect("signatures"))
                .unwrap_or_default();
            let what = format!("{} {}", item.entity_type, item.entity_sync_id);
            for signature in &signatures {
                assert!(
                    self.keys.contains(&signature.key_id) || self.administrator_key.as_ref() == Some(&signature.key_id),
                    "signing_key_revoked: {what}"
                );
            }
            let payload: serde_json::Value = serde_json::from_str(&item.payload_json).expect("payload");
            let own_account = item.entity_type == ACCOUNT && item.entity_sync_id == USER;
            let maker = match signatures.first() {
                Some(signature) => signature.key_id.clone(),
                None if own_account && !self.known && is_set(&payload["is_admin"]) => FOUNDING.to_string(),
                None => panic!("signature_required: {what}"),
            };
            accepted.push((item.entity_type.clone(), maker));
            if own_account {
                self.judge_account(&payload);
            }
            acknowledged.push(acknowledgement(item));
        }
        answer(db, acknowledged, self.revocations(), vec![]).await;
        accepted
    }

    /// The rows announcing the keys revoked since the last answer.
    fn revocations(&mut self) -> Vec<super::domain::SyncInboundItemInput> {
        std::mem::take(&mut self.unannounced)
            .into_iter()
            .map(|key_id| revoked_key(USER, key_id))
            .collect()
    }

    /// The server's answer to `USER`'s own edit of their account, the only item sent, when another
    /// PC changed the account first: `changed` in the server's version, which arrives with it.
    async fn refuse_own_edit(
        &mut self,
        db: &DatabaseConnection,
        changed: &[(&str, &str)],
    ) -> super::domain::SyncConflictRecord {
        let push = super::queries::get_sync_push_payload(db, Some(1000))
            .await
            .expect("push");
        let [item] = push.outbox_batch.as_slice() else {
            panic!("one item expected: {:?}", push.outbox_batch);
        };
        assert_eq!(
            (item.entity_type.as_str(), item.entity_sync_id.as_str()),
            (ACCOUNT, USER)
        );
        let mut theirs: serde_json::Value = serde_json::from_str(&item.payload_json).expect("payload");
        for (key, value) in changed {
            theirs[*key] = (*value).into();
        }
        self.judge_account(&theirs);
        let payload_json = theirs.to_string();
        let mut inbound = self.revocations();
        inbound.push(super::domain::SyncInboundItemInput {
            entity_type: ACCOUNT.into(),
            entity_sync_id: USER.into(),
            operation: "upsert".into(),
            row_version: item.row_version,
            payload_json: payload_json.clone(),
            ..Default::default()
        });
        answer(
            db,
            vec![],
            inbound,
            vec![super::domain::SyncServerConflictInput {
                idempotency_key: item.idempotency_key.clone(),
                entity_type: ACCOUNT.into(),
                entity_sync_id: USER.into(),
                local_row_version: item.row_version,
                local_base_row_version: item.base_row_version,
                server_row_version: item.row_version,
                server_operation: "upsert".into(),
                server_payload_json: Some(payload_json),
                server_payload_hash: None,
                server_owner_user_sync_id: None,
                server_deleted: false,
            }],
        )
        .await;
        super::materialize::materialize_inbox_batch(db, None)
            .await
            .expect("materialize");
        super::queries::list_sync_conflicts(
            db,
            super::domain::SyncConflictFilter {
                conflict_type: Some("SERVER_CONFLICT".into()),
                ..Default::default()
            },
        )
        .await
        .expect("conflicts")
        .pop()
        .expect("conflict")
    }

    /// The server takes this version of `USER`'s account (`revocationReason` of signing-rules.ts).
    fn judge_account(&mut self, payload: &serde_json::Value) {
        let password_hash = payload["password_hash"].as_str().expect("hash").to_string();
        let active = is_set(&payload["is_active"]);
        if self.known && ((self.active && !active) || self.password_hash != password_hash) {
            self.revoke_keys();
        }
        self.known = true;
        self.password_hash = password_hash;
        self.active = active;
    }

    fn revoke_keys(&mut self) {
        for key_id in std::mem::take(&mut self.keys) {
            self.revoked.insert(key_id.clone());
            self.unannounced.push(key_id);
        }
    }
}

/// The maker noted for the account of the plant's first administrator, which the server takes
/// unsigned, once (`isFoundingItem` of signing-rules.ts).
const FOUNDING: &str = "founding";

fn is_set(flag: &serde_json::Value) -> bool {
    flag.as_i64() == Some(1) || flag.as_bool() == Some(true)
}

/// The row by which the server says that it revoked this key.
fn revoked_key(user_sync_id: &str, key_id: String) -> super::domain::SyncInboundItemInput {
    super::domain::SyncInboundItemInput {
        entity_type: "user_signing_keys".into(),
        operation: "upsert".into(),
        row_version: 2,
        payload_json: serde_json::json!({
            "_sync_format": "row.v1",
            "key_id": key_id,
            "revoked_at": "2026-02-01T00:00:00.000Z",
            "user_sync_id": user_sync_id,
        })
        .to_string(),
        entity_sync_id: key_id,
        ..Default::default()
    }
}

fn acknowledgement(item: &super::domain::SyncOutboxItem) -> super::domain::SyncAckInput {
    super::domain::SyncAckInput {
        idempotency_key: item.idempotency_key.clone(),
        entity_sync_id: item.entity_sync_id.clone(),
        operation: item.operation.clone(),
        ..Default::default()
    }
}

/// The server's answer to an exchange that accepted these items.
async fn acknowledge(db: &DatabaseConnection, acknowledged_items: Vec<super::domain::SyncAckInput>) {
    answer(db, acknowledged_items, vec![], vec![]).await;
}

/// The server's answer to an exchange.
async fn answer(
    db: &DatabaseConnection,
    acknowledged_items: Vec<super::domain::SyncAckInput>,
    inbound_items: Vec<super::domain::SyncInboundItemInput>,
    conflict_items: Vec<super::domain::SyncServerConflictInput>,
) {
    let batch = uuid::Uuid::new_v4();
    super::queries::apply_sync_batch(
        db,
        super::domain::ApplySyncBatchInput {
            protocol_version: super::domain::SYNC_PROTOCOL_VERSION_V2.to_string(),
            server_batch_id: format!("batch-{batch}"),
            checkpoint_token: format!("v2.test.{batch}"),
            acknowledged_items,
            rejected_items: vec![],
            inbound_items,
            conflict_items,
            policy_metadata_json: None,
        },
    )
    .await
    .expect("answer");
}

async fn key_password_digest(db: &DatabaseConnection, key_id: &str) -> String {
    use sea_orm::{ConnectionTrait, DatabaseBackend, Statement};
    db.query_one(Statement::from_sql_and_values(
        DatabaseBackend::Sqlite,
        "SELECT password_hash_digest FROM user_signing_keys_local WHERE key_id = ?",
        [key_id.into()],
    ))
    .await
    .expect("select")
    .expect("key")
    .try_get("", "password_hash_digest")
    .expect("digest")
}

/// `USER` signed in on an activated PC, their key held, with a record to change. The server has
/// everything made before.
async fn signed_in_with_key(db: &DatabaseConnection, enrolled: bool) -> (String, CreatedRow) {
    crate::commands::product_license::record_activation_claim_for_tests(db, "tenant-1", "fp-1", "token-1")
        .await
        .expect("activation claim");
    let key = user_with_key(db, USER, enrolled).await;
    let key_id = key.key_id().to_string();
    let row = RowFactory::new()
        .create(db, "user_scope_assignments")
        .await
        .expect("row");
    send_everything(db).await;
    sign_in(db, USER).await;
    signing_keys::release_session_keys();
    signing_keys::hold_session_key(key, session_end());
    (key_id, row)
}

/// The server accepts everything there is to send.
async fn send_everything(db: &DatabaseConnection) {
    loop {
        let before = super::queries::get_sync_push_payload(db, Some(1000))
            .await
            .expect("push")
            .outbox_batch;
        if before.is_empty() {
            break;
        }
        acknowledge(db, before.iter().map(acknowledgement).collect()).await;
    }
}

/// The signed-in person signs out: what they did is signed with the keys held for them.
async fn sign_out(db: &DatabaseConnection) {
    super::signing::end_signing_session(db, Some(LastWork::take("tenant-1")))
        .await
        .expect("sign out");
}

/// `USER` signs out, then in again with `password` (the account's current one): their key's id.
async fn sign_out_and_in(db: &DatabaseConnection, password: &str, hash: &str) -> String {
    sign_out(db).await;
    let key = signing_keys::unlock_or_create(db, user_id(db).await, USER, password, hash)
        .await
        .expect("sign in again");
    let key_id = key.key_id().to_string();
    signing_keys::hold_session_key(key, session_end());
    sign_in(db, USER).await;
    key_id
}

async fn user_id(db: &DatabaseConnection) -> i64 {
    scalar_i64(
        db,
        "SELECT id FROM user_accounts WHERE entity_sync_id = ?",
        vec![USER.into()],
    )
    .await
}

/// [`change_password_from`], the password replaced not being known any more.
async fn change_password(db: &DatabaseConnection, new_password: &str, new_hash: &str) -> String {
    change_password_from(db, None, new_password, new_hash).await
}

/// The signing part of `change_password_and_rotate`: returns the new key's id.
async fn change_password_from(
    db: &DatabaseConnection,
    password: Option<&str>,
    new_password: &str,
    new_hash: &str,
) -> String {
    let carried = signing_keys::carry_passwords(db, user_id(db).await, password, new_password)
        .await
        .expect("carry");
    drain_capture_journal(db).await.expect("drain");
    exec(
        db,
        "UPDATE user_accounts SET password_hash = ? WHERE entity_sync_id = ?",
        vec![new_hash.into(), USER.into()],
    )
    .await;
    let (key, wrapped): (UnlockedSigningKey, _) = signing_keys::generate_wrapped(new_password, USER).expect("new key");
    super::signing::replace_key_with_password(db, user_id(db).await, &key, &wrapped, new_hash, &carried)
        .await
        .expect("replace");
    signing_keys::hold_replacement_key(key, session_end())
        .key_id()
        .to_string()
}

fn sent(items: &[(&str, &str)]) -> Vec<(String, String)> {
    items
        .iter()
        .map(|(entity_type, key_id)| (entity_type.to_string(), key_id.to_string()))
        .collect()
}

const NEW_PASSWORD: &str = "pw-new-12345";
const NEW_HASH: &str = "pw-new-12345#new";
const RECORD: &str = "user_scope_assignments";
const ACCOUNT: &str = "user_accounts";

/// A change captured before the password change, and the password change, reach the server under
/// the old key; the next change of the same record waits for the new key, then goes: nothing is
/// refused, without a sign-out.
#[tokio::test]
async fn after_a_password_change_the_session_goes_on_with_the_new_key() {
    let db = started_device_db().await;
    let (old, row) = signed_in_with_key(&db, true).await;
    let mut server = KeyServer::knowing(&[&old]);
    set_reference(&db, row.rowid, "before").await;
    let new = change_password(&db, NEW_PASSWORD, NEW_HASH).await;
    assert_ne!(new, old);
    set_reference(&db, row.rowid, "after").await;

    assert_eq!(
        server.exchange(&db).await,
        sent(&[(RECORD, old.as_str()), (ACCOUNT, old.as_str())])
    );
    assert_eq!(server.exchange(&db).await, vec![], "waits for the new key");
    assert!(signatures(&db, &row.entity_sync_id)
        .await
        .last()
        .expect("item")
        .is_empty());

    server.enrol(&db, &new, NEW_PASSWORD).await;
    assert_eq!(server.exchange(&db).await, sent(&[(RECORD, new.as_str())]));
    signing_keys::release_session_keys();
}

/// The server does not know the old key yet when the password changes (its enrolment still
/// running): the change is signed with it at once but sent only once that key is enrolled, then
/// the new key follows.
#[tokio::test]
async fn a_password_change_waits_for_an_old_key_not_enrolled_yet() {
    let db = started_device_db().await;
    let (old, row) = signed_in_with_key(&db, false).await;
    let mut server = KeyServer::knowing(&[]);
    set_reference(&db, row.rowid, "before").await;
    let new = change_password(&db, NEW_PASSWORD, NEW_HASH).await;
    set_reference(&db, row.rowid, "after").await;

    assert_eq!(server.exchange(&db).await, vec![]);
    let account = signatures(&db, USER).await;
    assert_eq!(account.last().expect("change")[0].key_id, old, "already signed");
    assert_eq!(awaiting(&db, USER).await.last(), Some(&true), "held");

    server.enrol(&db, &old, FIRST_PASSWORD).await;
    assert_eq!(
        server.exchange(&db).await,
        sent(&[(RECORD, old.as_str()), (ACCOUNT, old.as_str())])
    );
    server.enrol(&db, &new, NEW_PASSWORD).await;
    assert_eq!(server.exchange(&db).await, sent(&[(RECORD, new.as_str())]));
    signing_keys::release_session_keys();
}

/// Password changed offline, then signed out before anything was sent: the signatures are stored
/// with the change, so both items still go, and the next sign-in with the new password finds the
/// new key for what followed.
#[tokio::test]
async fn a_password_change_made_offline_is_sent_after_the_session_ended() {
    let db = started_device_db().await;
    let (old, row) = signed_in_with_key(&db, true).await;
    let mut server = KeyServer::knowing(&[&old]);
    set_reference(&db, row.rowid, "before").await;
    let new = change_password(&db, NEW_PASSWORD, NEW_HASH).await;
    set_reference(&db, row.rowid, "after").await;
    sign_out(&db).await;
    assert!(signing_keys::held_keys(USER).is_empty(), "both keys released");

    assert_eq!(
        server.exchange(&db).await,
        sent(&[(RECORD, old.as_str()), (ACCOUNT, old.as_str())])
    );
    let key = signing_keys::unlock_or_create(&db, user_id(&db).await, USER, NEW_PASSWORD, NEW_HASH)
        .await
        .expect("sign in again");
    assert_eq!(key.key_id(), new);
    signing_keys::hold_session_key(key, session_end());
    server.enrol(&db, &new, NEW_PASSWORD).await;
    assert_eq!(server.exchange(&db).await, sent(&[(RECORD, new.as_str())]));
    signing_keys::release_session_keys();
}

/// A change signed before the password change but held back while that change went ahead (a
/// conflict on its record, a dead letter): the old signature would now be refused, so it is made
/// again with the new key instead of being sent.
#[tokio::test]
async fn an_item_left_behind_by_the_password_change_is_signed_again() {
    let db = started_device_db().await;
    let (old, row) = signed_in_with_key(&db, true).await;
    let mut server = KeyServer::knowing(&[&old]);
    set_reference(&db, row.rowid, "held").await;
    drain_capture_journal(&db).await.expect("drain");
    super::signing::sign_pending_items(&db, "tenant-1").await.expect("sign");
    let set_held_status = |status: &'static str| {
        exec(
            &db,
            "UPDATE sync_outbox SET status = ? WHERE entity_sync_id = ? AND maker_user_sync_id = ?",
            vec![status.into(), row.entity_sync_id.clone().into(), USER.into()],
        )
    };
    set_held_status("dead_letter").await;
    let new = change_password(&db, NEW_PASSWORD, NEW_HASH).await;
    assert_eq!(server.exchange(&db).await, sent(&[(ACCOUNT, old.as_str())]));

    set_held_status("pending").await;
    assert_eq!(server.exchange(&db).await, vec![], "not sent with the revoked key");
    server.enrol(&db, &new, NEW_PASSWORD).await;
    assert_eq!(server.exchange(&db).await, sent(&[(RECORD, new.as_str())]));
    signing_keys::release_session_keys();
}

/// Two password changes before the first is sent: each is signed with the key it replaces, and
/// each key signs only up to the change that replaced it.
#[tokio::test]
async fn two_password_changes_in_a_row_are_signed_one_after_the_other() {
    let db = started_device_db().await;
    let (first, row) = signed_in_with_key(&db, true).await;
    let mut server = KeyServer::knowing(&[&first]);
    let second = change_password(&db, "pw-second-1", "pw-second-1#s").await;
    set_reference(&db, row.rowid, "between").await;
    let third = change_password(&db, "pw-third-12", "pw-third-12#s").await;
    set_reference(&db, row.rowid, "last").await;

    assert_eq!(server.exchange(&db).await, sent(&[(ACCOUNT, first.as_str())]));
    server.enrol(&db, &second, "pw-second-1").await;
    assert_eq!(
        server.exchange(&db).await,
        sent(&[(RECORD, second.as_str()), (ACCOUNT, second.as_str())])
    );
    server.enrol(&db, &third, "pw-third-12").await;
    assert_eq!(server.exchange(&db).await, sent(&[(RECORD, third.as_str())]));
    signing_keys::release_session_keys();
}

/// The password change itself met another change of the account on the server, and the user keeps
/// theirs: it is staged again, and still signed with the old key, the only one the server knows.
#[tokio::test]
async fn a_password_change_kept_after_a_conflict_is_signed_with_the_old_key() {
    let db = started_device_db().await;
    let (old, _row) = signed_in_with_key(&db, true).await;
    let mut server = KeyServer::knowing(&[&old]);
    change_password(&db, NEW_PASSWORD, NEW_HASH).await;
    exec(
        &db,
        "UPDATE sync_outbox SET status = 'superseded' WHERE entity_type = ? AND entity_sync_id = ? AND maker_user_sync_id = ?",
        vec![ACCOUNT.into(), USER.into(), USER.into()],
    )
    .await;
    restage_current_state(&db, ACCOUNT, USER, &[]).await.expect("keep mine");
    assert_eq!(server.exchange(&db).await, sent(&[(ACCOUNT, old.as_str())]));
    signing_keys::release_session_keys();
}

/// The same password typed again (another hash of it), then sign-out and sign-in before anything
/// was sent. The server still has the old hash of that password, so it would accept the new key at
/// once, and revoke it with the old one when the change arrives, unknown to this PC: the key is not
/// presented before the change is accepted.
#[tokio::test]
async fn a_key_for_the_same_password_is_not_enrolled_before_its_change_is_accepted() {
    let db = started_device_db().await;
    let (old, row) = signed_in_with_key(&db, true).await;
    let mut server = KeyServer::knowing(&[&old]);
    let same_hash = "pw-123456789#again";
    let new = change_password(&db, FIRST_PASSWORD, same_hash).await;
    assert_eq!(server.try_enrol(&db, &new, FIRST_PASSWORD).await, None);
    assert_eq!(sign_out_and_in(&db, FIRST_PASSWORD, same_hash).await, new);
    set_reference(&db, row.rowid, "after").await;
    assert_eq!(server.try_enrol(&db, &new, FIRST_PASSWORD).await, None);

    assert_eq!(server.exchange(&db).await, sent(&[(ACCOUNT, old.as_str())]));
    server.enrol(&db, &new, FIRST_PASSWORD).await;
    assert_eq!(server.exchange(&db).await, sent(&[(RECORD, new.as_str())]));
    signing_keys::release_session_keys();
}

/// To another password and back to the first before anything was sent: the last key waits for the
/// second change, though the server has had that very password all along until the first one; the
/// key in between is enrolled when its own change is accepted, never before.
#[tokio::test]
async fn a_password_changed_and_taken_back_enrols_each_key_after_its_own_change() {
    let db = started_device_db().await;
    let (first, row) = signed_in_with_key(&db, true).await;
    let mut server = KeyServer::knowing(&[&first]);
    let second = change_password(&db, NEW_PASSWORD, NEW_HASH).await;
    let third = change_password(&db, FIRST_PASSWORD, "pw-123456789#back").await;
    set_reference(&db, row.rowid, "after").await;
    assert_eq!(server.try_enrol(&db, &second, NEW_PASSWORD).await, None);
    assert_eq!(server.try_enrol(&db, &third, FIRST_PASSWORD).await, None);

    assert_eq!(server.exchange(&db).await, sent(&[(ACCOUNT, first.as_str())]));
    assert_eq!(server.try_enrol(&db, &third, FIRST_PASSWORD).await, None);
    server.enrol(&db, &second, NEW_PASSWORD).await;
    assert_eq!(server.exchange(&db).await, sent(&[(ACCOUNT, second.as_str())]));
    server.enrol(&db, &third, FIRST_PASSWORD).await;
    assert_eq!(server.exchange(&db).await, sent(&[(RECORD, third.as_str())]));
    signing_keys::release_session_keys();
}

/// Two changes in one session, the first to the same password: the key it made is replaced before
/// it was enrolled, and still waits for its own change.
#[tokio::test]
async fn a_replaced_key_for_the_same_password_waits_for_its_own_change_too() {
    let db = started_device_db().await;
    let (first, _row) = signed_in_with_key(&db, true).await;
    let mut server = KeyServer::knowing(&[&first]);
    let second = change_password(&db, FIRST_PASSWORD, "pw-123456789#again").await;
    let third = change_password(&db, NEW_PASSWORD, NEW_HASH).await;
    assert_eq!(server.try_enrol(&db, &second, FIRST_PASSWORD).await, None);

    assert_eq!(server.exchange(&db).await, sent(&[(ACCOUNT, first.as_str())]));
    server.enrol(&db, &second, FIRST_PASSWORD).await;
    assert_eq!(server.exchange(&db).await, sent(&[(ACCOUNT, second.as_str())]));
    server.enrol(&db, &third, NEW_PASSWORD).await;
    signing_keys::release_session_keys();
}

/// The user edits their profile after the server accepted the password change: that edit carries the
/// new password's hash and waits for the new key, so the key does not wait for it.
#[tokio::test]
async fn a_waiting_profile_edit_does_not_hold_back_the_key_it_needs() {
    let db = started_device_db().await;
    let (old, _row) = signed_in_with_key(&db, true).await;
    let mut server = KeyServer::knowing(&[&old]);
    let new = change_password(&db, NEW_PASSWORD, NEW_HASH).await;
    assert_eq!(server.exchange(&db).await, sent(&[(ACCOUNT, old.as_str())]));
    exec(
        &db,
        "UPDATE user_accounts SET display_name = 'New name' WHERE entity_sync_id = ?",
        vec![USER.into()],
    )
    .await;
    let digest = password_hash_digest(NEW_HASH);
    // Captured, then staged.
    assert_eq!(
        upload_state(&db, USER, &digest).await,
        OwnAccountUpload::OtherChangeUnsent
    );
    assert_eq!(server.exchange(&db).await, vec![], "waits for the new key");
    assert_eq!(
        upload_state(&db, USER, &digest).await,
        OwnAccountUpload::OtherChangeUnsent
    );

    server.enrol(&db, &new, NEW_PASSWORD).await;
    assert_eq!(server.exchange(&db).await, sent(&[(ACCOUNT, new.as_str())]));
    signing_keys::release_session_keys();
}

/// The password change does not fit in the first exchange: what goes before it changes nothing for
/// the new key.
#[tokio::test]
async fn a_password_change_sent_in_a_later_batch_still_comes_before_the_new_key() {
    let db = started_device_db().await;
    let (old, row) = signed_in_with_key(&db, true).await;
    let mut server = KeyServer::knowing(&[&old]);
    set_reference(&db, row.rowid, "before").await;
    let new = change_password(&db, NEW_PASSWORD, NEW_HASH).await;
    set_reference(&db, row.rowid, "after").await;

    assert_eq!(server.exchange_up_to(&db, 1).await, sent(&[(RECORD, old.as_str())]));
    assert_eq!(server.try_enrol(&db, &new, NEW_PASSWORD).await, None);
    assert_eq!(server.exchange_up_to(&db, 1).await, sent(&[(ACCOUNT, old.as_str())]));
    assert_eq!(server.exchange_up_to(&db, 1).await, vec![]);
    server.enrol(&db, &new, NEW_PASSWORD).await;
    assert_eq!(server.exchange_up_to(&db, 1).await, sent(&[(RECORD, new.as_str())]));
    signing_keys::release_session_keys();
}

/// An administrator resets the user's password on this PC to the one they had, and the user signs in
/// before that reset is sent: the change that brings the password is the administrator's.
#[tokio::test]
async fn a_key_waits_for_an_unsent_reset_made_by_an_administrator() {
    let db = started_device_db().await;
    let (old, _row) = signed_in_with_key(&db, true).await;
    let mut server = KeyServer::knowing(&[&old]);
    sign_out(&db).await;
    sign_in(&db, "user-v").await;
    let same_hash = "pw-123456789#reset";
    exec(
        &db,
        "UPDATE user_accounts SET password_hash = ? WHERE entity_sync_id = ?",
        vec![same_hash.into(), USER.into()],
    )
    .await;
    let new = sign_out_and_in(&db, FIRST_PASSWORD, same_hash).await;
    assert_ne!(new, old);
    assert_eq!(server.try_enrol(&db, &new, FIRST_PASSWORD).await, None);
    signing_keys::release_session_keys();
}

/// `USER` edits their own profile.
async fn edit_profile(db: &DatabaseConnection, display_name: &str) {
    exec(
        db,
        "UPDATE user_accounts SET display_name = ? WHERE entity_sync_id = ?",
        vec![display_name.into(), USER.into()],
    )
    .await;
}

/// The user's password changed on another PC while their profile was edited here: conflict, "take
/// theirs", sign-in with the new password, and another edit before the new key is enrolled. That edit
/// brings no password: it waits for the key, the key does not wait for it. Nor does it wait for the
/// administrator the server's version names, whom the edit does not touch.
#[tokio::test]
async fn an_edit_made_after_taking_the_server_version_does_not_hold_back_the_key_it_needs() {
    let db = started_device_db().await;
    let _administrator = user_with_key(&db, "user-v", true).await;
    let (old, _row) = signed_in_with_key(&db, true).await;
    // Dated, or the password change received is held back (`sync::credential_check`).
    exec(
        &db,
        "UPDATE user_accounts SET password_set_at = '2026-01-01T00:00:00Z' WHERE entity_sync_id = ?",
        vec![USER.into()],
    )
    .await;
    let mut server = KeyServer::knowing(&[&old]);
    edit_profile(&db, "Edited here").await;
    let conflict = server
        .refuse_own_edit(
            &db,
            &[
                ("password_hash", NEW_HASH),
                ("password_changed_at", "2026-02-01T00:00:00Z"),
                ("password_changed_by_sync_id", USER),
                ("status_changed_by_sync_id", "user-v"),
            ],
        )
        .await;
    super::conflicts::take_remote_version(&db, &conflict)
        .await
        .expect("take theirs");
    assert_eq!(
        super::test_support::scalar_opt_text(
            &db,
            "SELECT password_hash FROM user_accounts WHERE entity_sync_id = ?",
            vec![USER.into()],
        )
        .await
        .as_deref(),
        Some(NEW_HASH)
    );

    let new = sign_out_and_in(&db, NEW_PASSWORD, NEW_HASH).await;
    assert_ne!(new, old);
    edit_profile(&db, "Edited again").await;
    // Captured, then staged.
    for _ in 0..2 {
        assert_eq!(
            upload_state(&db, USER, &password_hash_digest(NEW_HASH)).await,
            OwnAccountUpload::OtherChangeUnsent
        );
        assert_eq!(server.exchange(&db).await, vec![], "waits for the new key");
    }
    server.enrol(&db, &new, NEW_PASSWORD).await;
    assert_eq!(server.exchange(&db).await, sent(&[(ACCOUNT, new.as_str())]));
    signing_keys::release_session_keys();
}

/// `person` settles this conflict in the sync centre.
async fn resolve_as(
    db: &DatabaseConnection,
    person: &str,
    conflict: &super::domain::SyncConflictRecord,
    action: &str,
) -> crate::errors::AppResult<super::domain::SyncConflictRecord> {
    super::queries::resolve_sync_conflict(
        db,
        account_id(db, person).await,
        super::domain::ResolveSyncConflictInput {
            conflict_id: conflict.id,
            expected_row_version: conflict.row_version,
            action: action.into(),
            resolution_note: Some("Settled by a test".into()),
            lock_checked_on_site: false,
            other_lock_reports: Vec::new(),
        },
    )
    .await
}

async fn account_id(db: &DatabaseConnection, sync_id: &str) -> i64 {
    scalar_i64(
        db,
        "SELECT id FROM user_accounts WHERE entity_sync_id = ?",
        vec![sync_id.into()],
    )
    .await
}

/// What settling a conflict writes: the changes to send, the conflicts, the replays, the account.
async fn sync_centre_state(db: &DatabaseConnection) -> Option<String> {
    super::test_support::scalar_opt_text(
        db,
        "SELECT COALESCE((SELECT group_concat(id || ' ' || status || ' ' || payload_json, ';')
                          FROM sync_outbox), '')
             || '/' || COALESCE((SELECT group_concat(id || ' ' || status || ' ' || row_version, ';')
                                 FROM sync_conflicts), '')
             || '/' || (SELECT COUNT(*) FROM sync_replay_runs)
             || '/' || (SELECT password_hash || ' ' || display_name FROM user_accounts WHERE entity_sync_id = ?)",
        vec![USER.into()],
    )
    .await
}

const PASSWORD_DIFFERS: &str = "GATE_SYNC_OWN_ACCOUNT_PASSWORD_DIFFERS";
const ACCOUNT_UNUSABLE: &str = "GATE_SYNC_OWN_ACCOUNT_UNUSABLE";

fn assert_refused<T: std::fmt::Debug>(result: crate::errors::AppResult<T>, code: &str) {
    match result {
        Err(crate::errors::AppError::ValidationFailed(errors)) => {
            assert_eq!(errors[0].split(':').next(), Some(code), "{errors:?}");
        }
        other => panic!("refused expected: {other:?}"),
    }
}

/// The user's password changed on another PC while their profile was edited here. The server would
/// refuse the key made here with the old password, so they can neither keep this PC's version nor
/// dismiss the conflict, from either conflict, and nothing is written. Escalated, the conflict stays
/// open. Taking the server's version, they sign in with the new password
/// and their work is sent.
#[tokio::test]
async fn keeping_ones_own_account_over_another_password_is_refused() {
    let db = started_device_db().await;
    let (old, row) = signed_in_with_key(&db, true).await;
    // Dated, or the password change received is held back (`sync::credential_check`).
    exec(
        &db,
        "UPDATE user_accounts SET password_set_at = '2026-01-01T00:00:00Z' WHERE entity_sync_id = ?",
        vec![USER.into()],
    )
    .await;
    let mut server = KeyServer::knowing(&[&old]);
    edit_profile(&db, "Edited here").await;
    let refused = server
        .refuse_own_edit(
            &db,
            &[
                ("password_hash", NEW_HASH),
                ("password_changed_at", "2026-02-01T00:00:00Z"),
                ("password_changed_by_sync_id", USER),
            ],
        )
        .await;
    let before = sync_centre_state(&db).await;
    assert!(before.is_some());
    let conflicts = super::queries::list_sync_conflicts(&db, super::domain::SyncConflictFilter::default())
        .await
        .expect("conflicts");
    assert!(conflicts.iter().any(|c| c.id == refused.id));
    for conflict in conflicts.iter().filter(|c| c.entity_type == ACCOUNT) {
        for action in ["accept_local", "dismiss"] {
            assert_refused(resolve_as(&db, USER, conflict, action).await, PASSWORD_DIFFERS);
        }
    }
    assert_eq!(sync_centre_state(&db).await, before, "nothing written");
    // What the refusal avoids: the key made with the old password is not taken.
    let stale = sign_out_and_in(&db, FIRST_PASSWORD, FIRST_HASH).await;
    assert_ne!(stale, old);
    assert_eq!(
        server.try_enrol(&db, &stale, FIRST_PASSWORD).await,
        Some(EnrolOutcome::Refused)
    );

    let refused = resolve_as(&db, USER, &refused, "retry_later")
        .await
        .expect("retry later");
    let refused = resolve_as(&db, USER, &refused, "escalate").await.expect("escalate");
    assert_eq!(refused.status, "escalated");
    resolve_as(&db, USER, &refused, "accept_remote")
        .await
        .expect("take theirs");
    assert_eq!(
        super::test_support::scalar_opt_text(
            &db,
            "SELECT password_hash FROM user_accounts WHERE entity_sync_id = ?",
            vec![USER.into()],
        )
        .await
        .as_deref(),
        Some(NEW_HASH)
    );
    let new = sign_out_and_in(&db, NEW_PASSWORD, NEW_HASH).await;
    server.enrol(&db, &new, NEW_PASSWORD).await;
    edit_profile(&db, "Edited again").await;
    set_reference(&db, row.rowid, "after").await;
    let mut accepted = besides_the_choices_made(server.exchange(&db).await, &new);
    accepted.sort();
    assert_eq!(accepted, sent(&[(ACCOUNT, new.as_str()), (RECORD, new.as_str())]));
    assert_eq!(sign_out_and_in(&db, NEW_PASSWORD, NEW_HASH).await, new, "kept");
    signing_keys::release_session_keys();
}

/// What was sent, without the trail of the choices made in the sync centre: each is an audit event kept
/// on this PC, whose hash alone is sent, signed like the rest by `maker`.
fn besides_the_choices_made(accepted: Vec<(String, String)>, maker: &str) -> Vec<(String, String)> {
    let (hashes, rest): (Vec<_>, Vec<_>) = accepted
        .into_iter()
        .partition(|(entity_type, _)| entity_type == "audit_chain_stubs");
    assert!(!hashes.is_empty(), "the choices leave a trail");
    assert!(hashes.iter().all(|(_, key)| key == maker), "{hashes:?}");
    rest
}

/// Leaves the server's version of `USER`'s account only in the conflict of the answer, as when the
/// page that brings the row comes later.
async fn forget_received_account(db: &DatabaseConnection) {
    exec(
        db,
        "DELETE FROM sync_conflicts WHERE entity_type = 'user_accounts' AND conflict_type <> 'SERVER_CONFLICT'",
        vec![],
    )
    .await;
    exec(
        db,
        "DELETE FROM sync_inbox WHERE entity_type = 'user_accounts' AND entity_sync_id = ?",
        vec![USER.into()],
    )
    .await;
}

/// The same when only the conflict holds the server's version.
#[tokio::test]
async fn the_version_a_conflict_carries_is_enough_to_refuse() {
    let db = started_device_db().await;
    let (old, _row) = signed_in_with_key(&db, true).await;
    let mut server = KeyServer::knowing(&[&old]);
    edit_profile(&db, "Edited here").await;
    let conflict = server.refuse_own_edit(&db, &[("password_hash", NEW_HASH)]).await;
    forget_received_account(&db).await;
    let before = sync_centre_state(&db).await;
    assert!(before.is_some());
    for action in ["accept_local", "dismiss"] {
        assert_refused(resolve_as(&db, USER, &conflict, action).await, PASSWORD_DIFFERS);
    }
    assert_eq!(sync_centre_state(&db).await, before, "nothing written");
    signing_keys::release_session_keys();
}

/// The profile alone was edited elsewhere, the password is the same: the user keeps their version, and
/// it is sent with the key they have.
#[tokio::test]
async fn keeping_ones_own_account_with_the_same_password_is_allowed() {
    let db = started_device_db().await;
    let (old, _row) = signed_in_with_key(&db, true).await;
    let mut server = KeyServer::knowing(&[&old]);
    edit_profile(&db, "Edited here").await;
    let conflict = server
        .refuse_own_edit(&db, &[("display_name", "Edited elsewhere")])
        .await;
    resolve_as(&db, USER, &conflict, "accept_local")
        .await
        .expect("keep mine");
    assert_eq!(
        besides_the_choices_made(server.exchange(&db).await, &old),
        sent(&[(ACCOUNT, old.as_str())])
    );
    assert_eq!(
        sign_out_and_in(&db, FIRST_PASSWORD, FIRST_HASH).await,
        old,
        "nothing revoked"
    );
    signing_keys::release_session_keys();
}

/// The account was disabled, deleted or left without a password on the server, which then takes no key
/// of the user: same refusals, with what to do then.
#[tokio::test]
async fn keeping_ones_own_account_unusable_on_the_server_is_refused() {
    let db = started_device_db().await;
    let (old, _row) = signed_in_with_key(&db, true).await;
    let mut server = KeyServer::knowing(&[&old]);
    edit_profile(&db, "Edited here").await;
    let conflict = server
        .refuse_own_edit(&db, &[("display_name", "Edited elsewhere")])
        .await;
    forget_received_account(&db).await;
    let payload = conflict.inbound_payload_json.clone().expect("the server's version");
    for (key, value) in [
        ("is_active", serde_json::json!(0)),
        ("deleted_at", serde_json::json!("2026-02-01T00:00:00Z")),
        ("password_hash", serde_json::Value::Null),
        ("operation", serde_json::json!("delete")),
    ] {
        let mut theirs: serde_json::Value = serde_json::from_str(&payload).expect("payload");
        let mut operation = "upsert";
        if key == "operation" {
            operation = "delete";
        } else {
            theirs[key] = value;
        }
        exec(
            &db,
            "UPDATE sync_conflicts SET operation = ?, inbound_payload_json = ? WHERE id = ?",
            vec![operation.into(), theirs.to_string().into(), conflict.id.into()],
        )
        .await;
        let before = sync_centre_state(&db).await;
        assert!(before.is_some());
        for action in ["accept_local", "dismiss"] {
            assert_refused(resolve_as(&db, USER, &conflict, action).await, ACCOUNT_UNUSABLE);
        }
        assert_eq!(sync_centre_state(&db).await, before, "{key}: nothing written");
    }
    signing_keys::release_session_keys();
}

/// "Send again" of an edit of one's own account given up after its delivery attempts follows the same
/// rule, against the version received since; an administrator may send it again.
#[tokio::test]
async fn sending_ones_own_account_again_over_another_password_is_refused() {
    let db = started_device_db().await;
    let _administrator = user_with_key(&db, "user-v", true).await;
    let (_old, _row) = signed_in_with_key(&db, true).await;
    edit_profile(&db, "Edited here").await;
    let push = super::queries::get_sync_push_payload(&db, Some(1000))
        .await
        .expect("push");
    let [item] = push.outbox_batch.as_slice() else {
        panic!("one item expected: {:?}", push.outbox_batch);
    };
    exec(
        &db,
        "UPDATE sync_outbox SET status = 'dead_letter' WHERE id = ?",
        vec![item.id.into()],
    )
    .await;
    let mut theirs: serde_json::Value = serde_json::from_str(&item.payload_json).expect("payload");
    theirs["password_hash"] = NEW_HASH.into();
    let received = super::domain::SyncInboundItemInput {
        entity_type: ACCOUNT.into(),
        entity_sync_id: USER.into(),
        operation: "upsert".into(),
        row_version: item.row_version,
        payload_json: theirs.to_string(),
        ..Default::default()
    };
    // Received, not applied yet.
    answer(&db, vec![], vec![received], vec![]).await;
    let again = |key: &str| super::domain::ReplaySyncFailuresInput {
        replay_key: key.into(),
        mode: "single_item".into(),
        reason: "Sent again by a test".into(),
        conflict_id: None,
        outbox_id: Some(item.id),
        server_batch_id: None,
        window_start: None,
        window_end: None,
        checkpoint_token: None,
    };

    let before = sync_centre_state(&db).await;
    assert!(before.is_some());
    assert_refused(
        super::queries::replay_sync_failures(&db, user_id(&db).await, again("own")).await,
        PASSWORD_DIFFERS,
    );
    assert_eq!(sync_centre_state(&db).await, before, "nothing written");

    let by_administrator =
        super::queries::replay_sync_failures(&db, account_id(&db, "user-v").await, again("administrator"))
            .await
            .expect("sent again");
    assert_eq!(by_administrator.requeued_outbox_count, 1);
    signing_keys::release_session_keys();
}

/// The administrator `user-v`, made by [`user_with_key`], signs in on this PC in place of `USER`.
async fn administrator_signs_in(db: &DatabaseConnection) {
    sign_out(db).await;
    let id = scalar_i64(
        db,
        "SELECT id FROM user_accounts WHERE entity_sync_id = 'user-v'",
        vec![],
    )
    .await;
    let key = signing_keys::unlock_or_create(db, id, "user-v", FIRST_PASSWORD, FIRST_HASH)
        .await
        .expect("administrator's key");
    signing_keys::hold_session_key(key, session_end());
    sign_in(db, "user-v").await;
}

/// The user's password was reset to the same one on another PC while their profile was edited here,
/// and an administrator keeps this PC's version: it brings back this PC's hash of the password, a
/// password change for the server, which would revoke a key enrolled before it.
#[tokio::test]
async fn a_key_waits_for_a_kept_version_that_brings_its_password_back() {
    let db = started_device_db().await;
    let _administrator = user_with_key(&db, "user-v", true).await;
    let (old, _row) = signed_in_with_key(&db, true).await;
    let mut server = KeyServer::knowing(&[&old]);
    edit_profile(&db, "Edited here").await;
    let conflict = server
        .refuse_own_edit(&db, &[("password_hash", "pw-123456789#reset")])
        .await;
    administrator_signs_in(&db).await;
    resolve_as(&db, "user-v", &conflict, "accept_local")
        .await
        .expect("an administrator keeps it");
    let password = password_hash_digest(FIRST_HASH);
    assert_eq!(
        upload_state(&db, USER, &password).await,
        OwnAccountUpload::PasswordUnsent
    );
    set_every_item(&db, "acked").await;
    assert_eq!(upload_state(&db, USER, &password).await, OwnAccountUpload::Settled);
    signing_keys::release_session_keys();
}

/// Second guard: the sync centre refuses this choice to the user themselves
/// ([`keeping_ones_own_account_over_another_password_is_refused`]). Had their own version been kept in
/// the same situation, it could not be sent without their new key, so the key does not wait for it. The
/// server, whose hash is of the same password here, takes the key, then revokes it with the
/// password change: what the user did since is held back, not refused, and goes with the key of the
/// next sign-in.
#[tokio::test]
async fn a_version_kept_by_its_user_gets_the_key_it_needs() {
    let db = started_device_db().await;
    let (old, row) = signed_in_with_key(&db, true).await;
    let mut server = KeyServer::knowing(&[&old]);
    edit_profile(&db, "Edited here").await;
    let conflict = server
        .refuse_own_edit(&db, &[("password_hash", "pw-123456789#reset")])
        .await;
    super::conflicts::keep_local_version(&db, &conflict)
        .await
        .expect("keep mine");
    assert_eq!(server.exchange(&db).await, vec![], "not sent with the revoked key");

    let new = sign_out_and_in(&db, FIRST_PASSWORD, FIRST_HASH).await;
    assert_ne!(new, old);
    set_reference(&db, row.rowid, "after").await;
    server.enrol(&db, &new, FIRST_PASSWORD).await;
    assert_eq!(server.exchange(&db).await, sent(&[(ACCOUNT, new.as_str())]));
    assert_eq!(server.exchange(&db).await, vec![], "the new key was revoked in turn");

    let last = sign_out_and_in(&db, FIRST_PASSWORD, FIRST_HASH).await;
    assert_ne!(last, new);
    server.enrol(&db, &last, FIRST_PASSWORD).await;
    assert_eq!(server.exchange(&db).await, sent(&[(RECORD, last.as_str())]));
    signing_keys::release_session_keys();
}

/// The same, with a sign-in after the kept version was signed and before it was sent: that sign-in
/// already makes the next key, presented only once the server judged the kept version, which still
/// goes with the signature it has.
#[tokio::test]
async fn a_sign_in_before_a_signed_kept_version_is_sent_makes_the_next_key() {
    let db = started_device_db().await;
    let (old, row) = signed_in_with_key(&db, true).await;
    let mut server = KeyServer::knowing(&[&old]);
    edit_profile(&db, "Edited here").await;
    let conflict = server
        .refuse_own_edit(&db, &[("password_hash", "pw-123456789#reset")])
        .await;
    super::conflicts::keep_local_version(&db, &conflict)
        .await
        .expect("keep mine");
    let new = sign_out_and_in(&db, FIRST_PASSWORD, FIRST_HASH).await;
    server.enrol(&db, &new, FIRST_PASSWORD).await;
    drain_capture_journal(&db).await.expect("drain");
    super::signing::sign_pending_items(&db, "tenant-1").await.expect("sign");

    let last = sign_out_and_in(&db, FIRST_PASSWORD, FIRST_HASH).await;
    assert_ne!(last, new);
    set_reference(&db, row.rowid, "after").await;
    assert_eq!(server.try_enrol(&db, &last, FIRST_PASSWORD).await, None);
    assert_eq!(server.exchange(&db).await, sent(&[(ACCOUNT, new.as_str())]));
    server.enrol(&db, &last, FIRST_PASSWORD).await;
    assert_eq!(server.exchange(&db).await, sent(&[(RECORD, last.as_str())]));
    signing_keys::release_session_keys();
}

// ── Account disabled, then enabled again (design §6) ───────────────────────────────────────

/// The administrator signed in on this PC disables or enables `USER`'s account; the change is staged
/// and signed, as the sync worker does every minute, not sent.
async fn set_user_active(db: &DatabaseConnection, active: bool) {
    exec(
        db,
        "UPDATE user_accounts SET is_active = ?,
             status_changed_by_id = (SELECT v.id FROM user_accounts v WHERE v.entity_sync_id = 'user-v')
         WHERE entity_sync_id = ?",
        vec![i64::from(active).into(), USER.into()],
    )
    .await;
    drain_capture_journal(db).await.expect("drain");
    super::signing::sign_pending_items(db, "tenant-1").await.expect("sign");
}

/// Disabled and enabled again on this PC, each sent at once: the user signs in with a new key, even
/// before the server's word on the old one arrived.
#[tokio::test]
async fn an_account_disabled_then_enabled_here_gets_a_new_key() {
    let db = started_device_db().await;
    let administrator = user_with_key(&db, "user-v", true).await;
    let (old, row) = signed_in_with_key(&db, true).await;
    let mut server = KeyServer::with_administrator(&administrator, &[&old]);
    administrator_signs_in(&db).await;
    for active in [false, true] {
        set_user_active(&db, active).await;
        assert_eq!(server.exchange(&db).await, sent(&[(ACCOUNT, administrator.key_id())]));
    }
    exec(
        &db,
        "DELETE FROM sync_inbox WHERE entity_type = 'user_signing_keys'",
        vec![],
    )
    .await;

    let new = sign_out_and_in(&db, FIRST_PASSWORD, FIRST_HASH).await;
    assert_ne!(new, old);
    set_reference(&db, row.rowid, "after").await;
    assert_eq!(server.exchange(&db).await, vec![], "waits for the new key");
    server.enrol(&db, &new, FIRST_PASSWORD).await;
    assert_eq!(server.exchange(&db).await, sent(&[(RECORD, new.as_str())]));
    signing_keys::release_session_keys();
}

/// The same with the clock of this PC ahead when the server's answer arrived, then put right: the
/// disabling dated in the future does not make each new key look revoked.
#[tokio::test]
async fn a_disabling_dated_in_the_future_does_not_spend_the_next_keys() {
    let db = started_device_db().await;
    let administrator = user_with_key(&db, "user-v", true).await;
    let (old, row) = signed_in_with_key(&db, true).await;
    let mut server = KeyServer::with_administrator(&administrator, &[&old]);
    administrator_signs_in(&db).await;
    for active in [false, true] {
        set_user_active(&db, active).await;
        assert_eq!(server.exchange(&db).await, sent(&[(ACCOUNT, administrator.key_id())]));
    }
    exec(
        &db,
        "UPDATE sync_outbox SET acknowledged_at = '2999-01-01T00:00:00Z'
         WHERE entity_type = 'user_accounts' AND acknowledged_at IS NOT NULL",
        vec![],
    )
    .await;

    let new = sign_out_and_in(&db, FIRST_PASSWORD, FIRST_HASH).await;
    assert_ne!(new, old, "the server said that it revoked the old one");
    server.enrol(&db, &new, FIRST_PASSWORD).await;
    assert_eq!(sign_out_and_in(&db, FIRST_PASSWORD, FIRST_HASH).await, new, "kept");
    set_reference(&db, row.rowid, "after").await;
    assert_eq!(server.exchange(&db).await, sent(&[(RECORD, new.as_str())]));
    signing_keys::release_session_keys();
}

/// Disabled and enabled again on another PC: once the server said that it revoked the key, nothing
/// more is sent with it, and the next sign-in makes a new one.
#[tokio::test]
async fn an_account_disabled_then_enabled_elsewhere_gets_a_new_key() {
    let db = started_device_db().await;
    let (old, row) = signed_in_with_key(&db, true).await;
    let mut server = KeyServer::knowing(&[&old]);
    server.revoke_keys();
    assert_eq!(server.exchange(&db).await, vec![], "nothing to send");

    set_reference(&db, row.rowid, "after").await;
    assert_eq!(server.exchange(&db).await, vec![], "not sent with the revoked key");
    // The revoked key presented again is not taken back.
    server.enrol(&db, &old, FIRST_PASSWORD).await;
    assert_eq!(server.exchange(&db).await, vec![], "still revoked");

    let new = sign_out_and_in(&db, FIRST_PASSWORD, FIRST_HASH).await;
    assert_ne!(new, old);
    server.enrol(&db, &new, FIRST_PASSWORD).await;
    assert_eq!(server.exchange(&db).await, sent(&[(RECORD, new.as_str())]));
    assert_eq!(sign_out_and_in(&db, FIRST_PASSWORD, FIRST_HASH).await, new, "kept");
    signing_keys::release_session_keys();
}

/// Disabled and enabled again on this PC, neither sent: what the user signed before goes with the old
/// key; the new one, kept from one sign-in to the next, is not presented before the server judged the
/// disabling, which would revoke it too.
#[tokio::test]
async fn a_new_key_waits_for_the_unsent_disabling_of_its_account() {
    let db = started_device_db().await;
    let administrator = user_with_key(&db, "user-v", true).await;
    let (old, row) = signed_in_with_key(&db, true).await;
    let mut server = KeyServer::with_administrator(&administrator, &[&old]);
    set_reference(&db, row.rowid, "before").await;
    drain_capture_journal(&db).await.expect("drain");
    super::signing::sign_pending_items(&db, "tenant-1").await.expect("sign");
    administrator_signs_in(&db).await;
    set_user_active(&db, false).await;
    set_user_active(&db, true).await;

    let new = sign_out_and_in(&db, FIRST_PASSWORD, FIRST_HASH).await;
    assert_ne!(new, old);
    assert_eq!(sign_out_and_in(&db, FIRST_PASSWORD, FIRST_HASH).await, new, "kept");
    set_reference(&db, row.rowid, "after").await;
    assert_eq!(
        upload_state(&db, USER, &password_hash_digest(FIRST_HASH)).await,
        OwnAccountUpload::DisableUnsent
    );
    assert_eq!(server.try_enrol(&db, &new, FIRST_PASSWORD).await, None);

    assert_eq!(
        server.exchange(&db).await,
        sent(&[
            (RECORD, old.as_str()),
            (ACCOUNT, administrator.key_id()),
            (ACCOUNT, administrator.key_id()),
        ])
    );
    server.enrol(&db, &new, FIRST_PASSWORD).await;
    assert_eq!(server.exchange(&db).await, sent(&[(RECORD, new.as_str())]));
    signing_keys::release_session_keys();
}

/// The same with an edit of their own account the user left unsigned (the PC stopped before the edit
/// was signed; a sign-out signs it): the disabling waits for that edit, the edit for the new key, so
/// the key does not wait for the disabling. The server revokes it right after; the next sign-in makes
/// another one, and nothing is refused.
#[tokio::test]
async fn an_unsigned_edit_before_the_disabling_gets_the_key_it_needs() {
    let db = started_device_db().await;
    let administrator = user_with_key(&db, "user-v", true).await;
    let (old, row) = signed_in_with_key(&db, true).await;
    let mut server = KeyServer::with_administrator(&administrator, &[&old]);
    edit_profile(&db, "Edited here").await;
    signing_keys::release_session_keys();
    administrator_signs_in(&db).await;
    set_user_active(&db, false).await;
    set_user_active(&db, true).await;

    let new = sign_out_and_in(&db, FIRST_PASSWORD, FIRST_HASH).await;
    assert_ne!(new, old);
    set_reference(&db, row.rowid, "after").await;
    assert_eq!(server.exchange(&db).await, vec![], "all wait for the new key");
    server.enrol(&db, &new, FIRST_PASSWORD).await;
    assert_eq!(
        server.exchange(&db).await,
        sent(&[
            (ACCOUNT, new.as_str()),
            (ACCOUNT, administrator.key_id()),
            (ACCOUNT, administrator.key_id()),
        ])
    );
    assert_eq!(server.exchange(&db).await, vec![], "the new key was revoked in turn");

    let last = sign_out_and_in(&db, FIRST_PASSWORD, FIRST_HASH).await;
    assert_ne!(last, new);
    server.enrol(&db, &last, FIRST_PASSWORD).await;
    assert_eq!(server.exchange(&db).await, sent(&[(RECORD, last.as_str())]));
    signing_keys::release_session_keys();
}

// ── Password changed before the server knew the key it replaces (migration 310) ─────────────

/// `USER`'s account, made on this activated PC and not sent yet: by the administrator `user-v` signed
/// in here, whose key the server knows, or by the first-start screen, outside any session. Nobody is
/// signed in afterwards; everything made before is on the server.
async fn account_made_here(db: &DatabaseConnection, first_administrator: bool) -> (UnlockedSigningKey, CreatedRow) {
    crate::commands::product_license::record_activation_claim_for_tests(db, "tenant-1", "fp-1", "token-1")
        .await
        .expect("activation claim");
    let administrator = user_with_key(db, "user-v", true).await;
    let row = RowFactory::new().create(db, RECORD).await.expect("row");
    send_everything(db).await;
    if !first_administrator {
        administrator_signs_in(db).await;
    }
    insert_account(db, USER, first_administrator).await;
    drain_capture_journal(db).await.expect("drain");
    super::signing::sign_pending_items(db, "tenant-1").await.expect("sign");
    sign_out(db).await;
    (administrator, row)
}

type RestoredKeys = Vec<(std::sync::Arc<UnlockedSigningKey>, signing_keys::TypedPassword)>;

/// [`sign_out_and_in`], with what the app takes up again: the keys replaced in earlier sessions, each
/// with its password.
async fn sign_in_again(db: &DatabaseConnection, password: &str, hash: &str) -> (String, RestoredKeys) {
    let current = sign_out_and_in(db, password, hash).await;
    let restored = super::signing::restore_replaced_keys(db, user_id(db).await, USER, password)
        .await
        .expect("restore");
    (current, restored)
}

fn key_ids(restored: &RestoredKeys) -> Vec<&str> {
    restored.iter().map(|(key, _)| key.key_id()).collect()
}

/// How many keys of this PC still carry something of a password.
async fn carried_count(db: &DatabaseConnection) -> i64 {
    scalar_i64(
        db,
        "SELECT COUNT(*) FROM user_signing_keys_local
         WHERE carried_salt IS NOT NULL OR carried_nonce IS NOT NULL OR carried_password IS NOT NULL
            OR carried_kdf_params IS NOT NULL",
        vec![],
    )
    .await
}

/// First day of a plant: the account is made on this PC, its user signs in, changes the password and
/// signs out before the account was sent. Their next sign-in, with the new password, sends the change
/// and what they do next; nothing is refused, and the first password is kept no longer. The same for
/// the first administrator, whose account is made by the first-start screen.
#[tokio::test]
async fn a_password_changed_before_the_account_was_sent_reaches_the_server() {
    for first_administrator in [false, true] {
        let db = started_device_db().await;
        let (administrator, row) = account_made_here(&db, first_administrator).await;
        let mut server = KeyServer::without_account(&administrator);
        let first = sign_out_and_in(&db, FIRST_PASSWORD, FIRST_HASH).await;
        assert_eq!(server.try_enrol(&db, &first, FIRST_PASSWORD).await, None);
        let new = change_password_from(&db, Some(FIRST_PASSWORD), NEW_PASSWORD, NEW_HASH).await;
        sign_out(&db).await;

        let maker = if first_administrator {
            FOUNDING
        } else {
            administrator.key_id()
        };
        assert_eq!(server.exchange(&db).await, sent(&[(ACCOUNT, maker)]));
        assert_eq!(server.exchange(&db).await, vec![], "the change waits for the first key");
        assert_eq!(carried_count(&db).await, 1);

        let (current, restored) = sign_in_again(&db, NEW_PASSWORD, NEW_HASH).await;
        assert_eq!(current, new);
        assert_eq!(key_ids(&restored), [first.as_str()]);
        set_reference(&db, row.rowid, "after").await;
        assert_eq!(server.try_enrol(&db, &new, NEW_PASSWORD).await, None);
        server.enrol(&db, &first, restored[0].1.as_str()).await;
        assert_eq!(carried_count(&db).await, 0, "erased once the server has the key");
        assert_eq!(server.exchange(&db).await, sent(&[(ACCOUNT, first.as_str())]));
        server.enrol(&db, &new, NEW_PASSWORD).await;
        assert_eq!(server.exchange(&db).await, sent(&[(RECORD, new.as_str())]));

        let (current, restored) = sign_in_again(&db, NEW_PASSWORD, NEW_HASH).await;
        assert_eq!((current, restored.len()), (new, 0));
        signing_keys::release_session_keys();
    }
}

/// A plant without sync: the account is made, its password changed twice in two sessions, work done in
/// between, nothing ever sent. Then sync is added: at the next sign-in, each change goes under the key
/// it replaced, one after the other, and so does the work; each password is erased with its key's
/// enrolment.
#[tokio::test]
async fn sync_added_after_two_password_changes_sends_everything() {
    const SECOND: (&str, &str) = ("pw-second-1", "pw-second-1#s");
    const THIRD: (&str, &str) = ("pw-third-12", "pw-third-12#s");
    let db = started_device_db().await;
    let (administrator, row) = account_made_here(&db, false).await;
    let first = sign_out_and_in(&db, FIRST_PASSWORD, FIRST_HASH).await;
    let second = change_password_from(&db, Some(FIRST_PASSWORD), SECOND.0, SECOND.1).await;
    set_reference(&db, row.rowid, "between").await;
    let (current, restored) = sign_in_again(&db, SECOND.0, SECOND.1).await;
    assert_eq!(
        (current.as_str(), key_ids(&restored)),
        (second.as_str(), vec![first.as_str()])
    );
    let third = change_password_from(&db, Some(SECOND.0), THIRD.0, THIRD.1).await;
    set_reference(&db, row.rowid, "last").await;
    // Sign-ins that reach no server change nothing.
    for _ in 0..2 {
        let (current, restored) = sign_in_again(&db, THIRD.0, THIRD.1).await;
        assert_eq!(current, third);
        assert_eq!(key_ids(&restored), [first.as_str(), second.as_str()]);
        assert_eq!(carried_count(&db).await, 2);
    }

    let (_, restored) = sign_in_again(&db, THIRD.0, THIRD.1).await;
    let mut server = KeyServer::without_account(&administrator);
    assert_eq!(server.exchange(&db).await, sent(&[(ACCOUNT, administrator.key_id())]));
    assert_eq!(server.try_enrol(&db, &second, restored[1].1.as_str()).await, None);
    server.enrol(&db, &first, restored[0].1.as_str()).await;
    assert_eq!(carried_count(&db).await, 1);
    assert_eq!(server.exchange(&db).await, sent(&[(ACCOUNT, first.as_str())]));
    server.enrol(&db, &second, restored[1].1.as_str()).await;
    assert_eq!(carried_count(&db).await, 0);
    assert_eq!(
        server.exchange(&db).await,
        sent(&[(RECORD, second.as_str()), (ACCOUNT, second.as_str())])
    );
    server.enrol(&db, &third, THIRD.0).await;
    assert_eq!(server.exchange(&db).await, sent(&[(RECORD, third.as_str())]));
    signing_keys::release_session_keys();
}

/// The server has the account but could not be reached in the session where the password was changed
/// twice. The sign-in that follows reaches it only for the first change; the one after that finishes.
#[tokio::test]
async fn two_offline_password_changes_are_sent_over_the_next_sign_ins() {
    let db = started_device_db().await;
    let (first, row) = signed_in_with_key(&db, false).await;
    let mut server = KeyServer::knowing(&[]);
    let second = change_password_from(&db, Some(FIRST_PASSWORD), "pw-second-1", "pw-second-1#s").await;
    let third = change_password_from(&db, Some("pw-second-1"), NEW_PASSWORD, NEW_HASH).await;
    set_reference(&db, row.rowid, "after").await;

    let (_, restored) = sign_in_again(&db, NEW_PASSWORD, NEW_HASH).await;
    assert_eq!(key_ids(&restored), [first.as_str(), second.as_str()]);
    server.enrol(&db, &first, restored[0].1.as_str()).await;
    sign_out(&db).await;
    assert_eq!(server.exchange(&db).await, sent(&[(ACCOUNT, first.as_str())]));

    let (current, restored) = sign_in_again(&db, NEW_PASSWORD, NEW_HASH).await;
    assert_eq!(
        (current.as_str(), key_ids(&restored)),
        (third.as_str(), vec![second.as_str()])
    );
    server.enrol(&db, &second, restored[0].1.as_str()).await;
    assert_eq!(carried_count(&db).await, 0);
    assert_eq!(server.exchange(&db).await, sent(&[(ACCOUNT, second.as_str())]));
    server.enrol(&db, &third, NEW_PASSWORD).await;
    assert_eq!(server.exchange(&db).await, sent(&[(RECORD, third.as_str())]));
    signing_keys::release_session_keys();
}

/// An administrator resets the password before the user's own change was sent: what was kept is erased
/// at once, and neither password opens anything afterwards.
#[tokio::test]
async fn a_reset_by_an_administrator_erases_the_kept_password() {
    let db = started_device_db().await;
    let _administrator = user_with_key(&db, "user-v", true).await;
    signed_in_with_key(&db, false).await;
    change_password_from(&db, Some(FIRST_PASSWORD), NEW_PASSWORD, NEW_HASH).await;
    administrator_signs_in(&db).await;
    assert_eq!(carried_count(&db).await, 1);
    exec(
        &db,
        "UPDATE user_accounts SET password_hash = 'pw-reset-123#r' WHERE entity_sync_id = ?",
        vec![USER.into()],
    )
    .await;
    assert_eq!(carried_count(&db).await, 0);
    for password in [NEW_PASSWORD, "pw-reset-123"] {
        let opened = signing_keys::carried_passwords(&db, user_id(&db).await, password)
            .await
            .expect("read");
        assert!(opened.is_empty());
    }
    let (_, restored) = sign_in_again(&db, "pw-reset-123", "pw-reset-123#r").await;
    assert!(restored.is_empty());
    signing_keys::release_session_keys();
}

/// What is kept is on a table that never leaves the PC, and no change to send contains it.
#[tokio::test]
async fn a_kept_password_is_in_no_change_to_send() {
    let db = started_device_db().await;
    signed_in_with_key(&db, false).await;
    change_password_from(&db, Some(FIRST_PASSWORD), NEW_PASSWORD, NEW_HASH).await;
    assert_eq!(carried_count(&db).await, 1, "kept");
    drain_capture_journal(&db).await.expect("drain");
    assert!(super::registry::LOCAL_ONLY_TABLES
        .iter()
        .any(|t| t.table == "user_signing_keys_local"));
    let staged = scalar_i64(
        &db,
        "SELECT COUNT(*) FROM sync_outbox
         WHERE entity_type = 'user_signing_keys_local' OR payload_json LIKE '%carried_password%'",
        vec![],
    )
    .await;
    assert_eq!(staged, 0);
    signing_keys::release_session_keys();
}

// ── What was done just before the session ended ────────────────────────────────────────────

/// A change made just before the sign-out, still in the capture journal, leaves with the next exchange
/// although nobody is signed in. Before, it waited for the same person's next sign-in on this PC.
#[tokio::test]
async fn a_change_made_just_before_the_sign_out_is_sent_with_nobody_signed_in() {
    let db = started_device_db().await;
    let (key, row) = signed_in_with_key(&db, true).await;
    let mut server = KeyServer::knowing(&[&key]);
    set_reference(&db, row.rowid, "last").await;

    sign_out(&db).await;

    assert!(signing_keys::held_keys(USER).is_empty(), "the key is released");
    assert_eq!(current_capture_actor(&db).await.expect("actor"), None);
    assert_eq!(server.exchange(&db).await, sent(&[(RECORD, key.as_str())]));
}

/// The same when another person signs in: each change is signed by the person who made it, and by
/// nobody else, whichever keys were held at the sign-out.
#[tokio::test]
async fn a_change_made_just_before_another_person_signs_in_is_signed_by_its_maker_only() {
    let db = started_device_db().await;
    let administrator = user_with_key(&db, "user-v", true).await;
    let administrator_key = administrator.key_id().to_string();
    let (key, row) = signed_in_with_key(&db, true).await;
    let mut server = KeyServer::with_administrator(&administrator, &[&key]);
    // The administrator's change was left unsigned here, and their password was typed since as a
    // second signature in the user's session.
    sign_in(&db, "user-v").await;
    set_reference(&db, row.rowid, "administrator, unsigned").await;
    sign_in(&db, USER).await;
    signing_keys::hold_cosigner_key(administrator, 0);
    set_reference(&db, row.rowid, "user").await;

    sign_out(&db).await;

    let signers = |signatures: Vec<Vec<super::transport::wire::WireSignature>>| -> Vec<Vec<String>> {
        signatures
            .into_iter()
            .map(|item| item.into_iter().map(|s| s.key_id).collect())
            .collect()
    };
    let after_sign_out = signers(signatures(&db, &row.entity_sync_id).await);
    assert_eq!(
        after_sign_out[after_sign_out.len() - 2..],
        [vec![], vec![key.clone()]],
        "a second signer's key signs nothing at the sign-out"
    );
    assert_eq!(
        server.exchange(&db).await,
        vec![],
        "the record waits for the first of them"
    );

    administrator_signs_in(&db).await;
    set_reference(&db, row.rowid, "administrator").await;
    assert_eq!(
        server.exchange(&db).await,
        sent(&[
            (RECORD, administrator_key.as_str()),
            (RECORD, key.as_str()),
            (RECORD, administrator_key.as_str()),
        ])
    );
    signing_keys::release_session_keys();
}

/// The server does not know the key yet: nothing is signed at the sign-out, and the change goes at the
/// person's next sign-in, once their key is enrolled.
#[tokio::test]
async fn a_key_not_enrolled_signs_nothing_at_the_sign_out() {
    let db = started_device_db().await;
    let (key, row) = signed_in_with_key(&db, false).await;
    let mut server = KeyServer::knowing(&[]);
    set_reference(&db, row.rowid, "last").await;

    sign_out(&db).await;

    assert_eq!(signatures(&db, &row.entity_sync_id).await.last(), Some(&vec![]));
    assert_eq!(server.exchange(&db).await, vec![]);

    assert_eq!(sign_out_and_in(&db, FIRST_PASSWORD, FIRST_HASH).await, key);
    server.enrol(&db, &key, FIRST_PASSWORD).await;
    assert_eq!(server.exchange(&db).await, sent(&[(RECORD, key.as_str())]));
    signing_keys::release_session_keys();
}

/// The session disabled its own user's account, which revokes the key once the server has it: what was
/// done before and the disabling are signed at the sign-out, what followed is not. A key the server
/// said that it revoked signs nothing at all.
#[tokio::test]
async fn a_key_the_server_will_revoke_signs_nothing_past_that_point_at_the_sign_out() {
    let db = started_device_db().await;
    let (key, row) = signed_in_with_key(&db, true).await;
    let mut server = KeyServer::knowing(&[&key]);
    set_reference(&db, row.rowid, "before").await;
    drain_capture_journal(&db).await.expect("drain");
    exec(
        &db,
        "UPDATE user_accounts SET is_active = 0 WHERE entity_sync_id = ?",
        vec![USER.into()],
    )
    .await;
    drain_capture_journal(&db).await.expect("drain");
    set_reference(&db, row.rowid, "after").await;

    sign_out(&db).await;

    assert_eq!(signatures(&db, &row.entity_sync_id).await.last(), Some(&vec![]));
    assert_eq!(
        server.exchange(&db).await,
        sent(&[(RECORD, key.as_str()), (ACCOUNT, key.as_str())])
    );
    assert_eq!(server.exchange(&db).await, vec![], "the rest is not sent with that key");

    let db = started_device_db().await;
    let (key, row) = signed_in_with_key(&db, true).await;
    let mut server = KeyServer::knowing(&[&key]);
    server.revoke_keys();
    assert_eq!(server.exchange(&db).await, vec![], "the answer says so");
    set_reference(&db, row.rowid, "revoked").await;
    sign_out(&db).await;
    assert_eq!(signatures(&db, &row.entity_sync_id).await.last(), Some(&vec![]));
}

/// The end of a session does not sign for longer than its budget: the rest waits for the next sign-in.
#[tokio::test]
async fn what_is_not_signed_in_time_at_the_sign_out_waits_for_the_next_sign_in() {
    let db = started_device_db().await;
    let (key, row) = signed_in_with_key(&db, true).await;
    let mut server = KeyServer::knowing(&[&key]);
    set_reference(&db, row.rowid, "last").await;
    drain_capture_journal(&db).await.expect("drain");

    let work = LastWork::take("tenant-1");
    let signed = super::signing::sign_last_work(&db, &work, std::time::Duration::ZERO)
        .await
        .expect("sign");
    assert_eq!(signed, 0);
    assert_eq!(server.exchange(&db).await, vec![]);

    assert_eq!(sign_out_and_in(&db, FIRST_PASSWORD, FIRST_HASH).await, key);
    assert_eq!(server.exchange(&db).await, sent(&[(RECORD, key.as_str())]));
    signing_keys::release_session_keys();
}
