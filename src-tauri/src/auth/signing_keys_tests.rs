//! Tests of `auth::signing_keys`: the cross-language vector shared with the sync server, key
//! wrapping, and the one-key-per-password rule.

use base64::Engine as _;
use ring::signature::{Ed25519KeyPair, KeyPair};
use sea_orm::{ConnectionTrait, DatabaseBackend, Statement};
use serde_json::Value;

use super::*;

fn b64(s: &str) -> Vec<u8> {
    base64::engine::general_purpose::STANDARD.decode(s).expect("base64")
}

fn vector() -> Value {
    let raw = include_str!("testdata/sync-signing-vector.json");
    serde_json::from_str(raw).expect("vector json")
}

fn change_input(v: &Value) -> ChangeSigningInput<'_> {
    ChangeSigningInput {
        tenant_id: v["tenant_id"].as_str().expect("tenant_id"),
        entity_type: v["entity_type"].as_str().expect("entity_type"),
        entity_sync_id: v["entity_sync_id"].as_str().expect("entity_sync_id"),
        operation: v["operation"].as_str().expect("operation"),
        row_version: v["row_version"].as_i64().expect("row_version"),
        base_row_version: v["base_row_version"].as_i64(),
        payload_json: v["payload_json"].as_str().expect("payload_json"),
        signer_user_sync_id: v["signer_user_sync_id"].as_str().expect("signer"),
        key_id: v["key_id"].as_str().expect("key_id"),
    }
}

/// The desktop builds byte-for-byte the messages the sync server verifies, and its Ed25519
/// signatures equal the server-side ones (vector generated independently with Node's crypto).
#[test]
fn shared_vector_messages_and_signatures_match() {
    let v = vector();
    let seed = hex::decode(v["seed_hex"].as_str().expect("seed")).expect("seed hex");
    let pair = Ed25519KeyPair::from_seed_unchecked(&seed).expect("seed key");
    let public_key = pair.public_key().as_ref().to_vec();
    assert_eq!(public_key, b64(v["public_key_b64"].as_str().expect("pub")));
    assert_eq!(key_id_of(&public_key), v["key_id"].as_str().expect("key_id"));

    for case in v["changes"].as_array().expect("changes") {
        let input = change_input(&case["input"]);
        let message = change_signing_message(&input);
        assert_eq!(
            hex::encode(&message),
            case["message_hex"].as_str().expect("message_hex")
        );
        let expected = b64(case["signature_b64"].as_str().expect("signature"));
        assert_eq!(pair.sign(&message).as_ref(), expected.as_slice());
        assert!(verify_signature(&public_key, &message, &expected));

        // Any other entity, version or payload byte breaks the signature (replay on another item).
        let other_version = ChangeSigningInput {
            row_version: input.row_version + 1,
            ..input
        };
        assert!(!verify_signature(
            &public_key,
            &change_signing_message(&other_version),
            &expected
        ));
        let other_tenant = ChangeSigningInput {
            tenant_id: "tenant-0002",
            ..input
        };
        assert!(!verify_signature(
            &public_key,
            &change_signing_message(&other_tenant),
            &expected
        ));
        let tampered = format!("{} ", input.payload_json);
        let other_payload = ChangeSigningInput {
            payload_json: &tampered,
            ..input
        };
        assert!(!verify_signature(
            &public_key,
            &change_signing_message(&other_payload),
            &expected
        ));
    }

    let enrol = &v["enrol"];
    let i = &enrol["input"];
    let message = enrol_proof_message(
        i["tenant_id"].as_str().expect("tenant"),
        i["user_sync_id"].as_str().expect("user"),
        i["key_id"].as_str().expect("key"),
        i["machine_fingerprint"].as_str().expect("fp"),
    );
    assert_eq!(
        hex::encode(&message),
        enrol["message_hex"].as_str().expect("message_hex")
    );
    assert_eq!(
        pair.sign(&message).as_ref(),
        b64(enrol["signature_b64"].as_str().expect("signature")).as_slice()
    );
}

/// A length prefix keeps one field from bleeding into the next.
#[test]
fn encoding_is_length_prefixed() {
    assert_ne!(encode_signed("t", &["ab", "c"]), encode_signed("t", &["a", "bc"]));
    assert_eq!(encode_signed("t", &[""]), vec![0, 0, 0, 1, b't', 0, 0, 0, 0]);
}

#[test]
fn wrapped_key_opens_only_with_its_password_and_owner() {
    let (key, wrapped) = generate_wrapped("Correct-horse-1", "user-a").expect("generate");
    let opened = unwrap_key("Correct-horse-1", "user-a", key.key_id(), key.public_key(), &wrapped).expect("unwrap");
    assert_eq!(opened.key_id(), key.key_id());
    assert!(unwrap_key("wrong", "user-a", key.key_id(), key.public_key(), &wrapped).is_err());
    // The wrap is bound to its user and key id: a row copied to another user does not open.
    assert!(unwrap_key("Correct-horse-1", "user-b", key.key_id(), key.public_key(), &wrapped).is_err());
    let mut altered = wrapped.clone();
    altered.ciphertext[0] ^= 1;
    assert!(unwrap_key("Correct-horse-1", "user-a", key.key_id(), key.public_key(), &altered).is_err());
    assert!(!format!("{key:?}").contains("pkcs8"));
}

#[test]
fn a_key_signs_only_as_its_own_user() {
    let (key, _) = generate_wrapped("pw-123456789", "user-a").expect("generate");
    let payload = r#"{"a":1}"#;
    let mine = ChangeSigningInput {
        tenant_id: "t",
        entity_type: "work_permits",
        entity_sync_id: "e",
        operation: "update",
        row_version: 2,
        base_row_version: Some(1),
        payload_json: payload,
        signer_user_sync_id: "user-a",
        key_id: key.key_id(),
    };
    let sig = key.sign_change(&mine).expect("sign");
    assert!(verify_signature(
        key.public_key(),
        &change_signing_message(&mine),
        &b64(&sig)
    ));
    let forged = ChangeSigningInput {
        signer_user_sync_id: "user-b",
        ..mine
    };
    assert!(key.sign_change(&forged).is_err());
}

async fn insert_user(db: &impl ConnectionTrait, sync_id: &str) -> i64 {
    db.execute(Statement::from_sql_and_values(
        DatabaseBackend::Sqlite,
        "INSERT INTO user_accounts \
         (entity_sync_id, username, identity_mode, password_hash, is_active, is_admin, \
          force_password_change, password_changed_at, failed_login_attempts, created_at, updated_at, row_version) \
         VALUES (?, ?, 'local', 'x', 1, 0, 0, '2026-01-01T00:00:00Z', 0, '2026-01-01T00:00:00Z', \
                 '2026-01-01T00:00:00Z', 1)",
        vec![sync_id.into(), format!("u-{sync_id}").into()],
    ))
    .await
    .expect("insert user");
    db.query_one(Statement::from_sql_and_values(
        DatabaseBackend::Sqlite,
        "SELECT id FROM user_accounts WHERE entity_sync_id = ?",
        vec![sync_id.into()],
    ))
    .await
    .expect("select")
    .expect("user row")
    .try_get("", "id")
    .expect("id")
}

/// Same password ⇒ same key; a password change anywhere (new hash) ⇒ a new key, the old one retired.
#[tokio::test]
async fn one_key_per_password() {
    let db = crate::db::test_db::migrated().await;
    let user_id = insert_user(&db, "user-k").await;
    let first = unlock_or_create(&db, user_id, "user-k", "pw-one-123", "$argon2id$hash-1")
        .await
        .expect("create");
    let again = unlock_or_create(&db, user_id, "user-k", "pw-one-123", "$argon2id$hash-1")
        .await
        .expect("unlock");
    assert_eq!(first.key_id(), again.key_id());

    let rotated = unlock_or_create(&db, user_id, "user-k", "pw-two-456", "$argon2id$hash-2")
        .await
        .expect("rotate");
    assert_ne!(rotated.key_id(), first.key_id());
    let current = current_local_key(&db, user_id).await.expect("read").expect("current");
    assert_eq!(current.key_id, rotated.key_id());
    let retired: i64 = db
        .query_one(Statement::from_sql_and_values(
            DatabaseBackend::Sqlite,
            "SELECT COUNT(*) AS n FROM user_signing_keys_local WHERE user_id = ? AND retired_at IS NOT NULL",
            vec![user_id.into()],
        ))
        .await
        .expect("count")
        .expect("row")
        .try_get("", "n")
        .expect("n");
    assert_eq!(retired, 1);

    mark_enrolled(&db, rotated.key_id()).await.expect("enrol");
    let enrolled = current_local_key(&db, user_id).await.expect("read").expect("current");
    assert!(enrolled.enrolled_at.is_some());
}

/// A replaced key stays held beside the new one until the session ends, and no longer.
#[test]
fn a_replaced_key_is_released_with_the_session() {
    let key = || generate_wrapped("pw-one-123", "user-r").expect("key").0;
    let ids = || {
        held_keys("user-r")
            .iter()
            .map(|k| k.key_id().to_string())
            .collect::<Vec<_>>()
    };
    let end = chrono::Utc::now() + chrono::TimeDelta::hours(1);
    release_session_keys();
    let first = hold_session_key(key(), end).key_id().to_string();
    let second = hold_replacement_key(key(), end).key_id().to_string();
    assert_eq!(ids(), vec![first, second.clone()]);
    assert_eq!(held_key("user-r").expect("current").key_id(), second);
    assert!(held_keys("user-other").is_empty());
    release_session_keys();
    assert!(ids().is_empty());

    // The session's expiry ends both.
    hold_session_key(key(), chrono::Utc::now() + chrono::TimeDelta::milliseconds(300));
    hold_replacement_key(key(), chrono::Utc::now() + chrono::TimeDelta::milliseconds(300));
    std::thread::sleep(std::time::Duration::from_millis(400));
    assert!(ids().is_empty());
    release_session_keys();
}

// ── Passwords carried for replaced keys (migration 310) ─────────────────────────────────────

const CARRIED: &str = "SELECT COUNT(*) AS n FROM user_signing_keys_local
     WHERE carried_salt IS NOT NULL OR carried_nonce IS NOT NULL OR carried_password IS NOT NULL
        OR carried_kdf_params IS NOT NULL";

async fn count(db: &impl ConnectionTrait, sql: &str) -> i64 {
    db.query_one(Statement::from_string(DatabaseBackend::Sqlite, sql.to_string()))
        .await
        .expect("count")
        .expect("row")
        .try_get("", "n")
        .expect("n")
}

/// `user_id` changes their own password from `password`: the new key.
async fn change_own(
    db: &impl ConnectionTrait,
    user_id: i64,
    password: Option<&str>,
    new_password: &str,
) -> UnlockedSigningKey {
    let carried = carry_passwords(db, user_id, password, new_password)
        .await
        .expect("carry");
    let (key, wrapped) = generate_wrapped(new_password, "user-c").expect("key");
    let hash = format!("hash of {new_password}");
    replace_local_key(db, user_id, &key, &wrapped, &hash, &carried)
        .await
        .expect("replace");
    key
}

/// `user-c`, whose first key the server does not know, changed their password once.
async fn changed_once(db: &impl ConnectionTrait) -> (i64, UnlockedSigningKey) {
    let user_id = insert_user(db, "user-c").await;
    let first = unlock_or_create(db, user_id, "user-c", "pw-one-123", "hash of pw-one-123")
        .await
        .expect("first key");
    change_own(db, user_id, Some("pw-one-123"), "pw-two-456").await;
    (user_id, first)
}

/// The carried password opens with the current password only, and only on the row of its own key;
/// neither its text nor its length can be read from the row.
#[tokio::test]
async fn a_carried_password_opens_with_the_current_password_only() {
    let db = crate::db::test_db::migrated().await;
    let (user_id, first) = changed_once(&db).await;
    for wrong in ["pw-one-123", "pw-two-457", ""] {
        assert!(carried_passwords(&db, user_id, wrong).await.expect("read").is_empty());
    }
    let opened = carried_passwords(&db, user_id, "pw-two-456").await.expect("read");
    assert_eq!(opened.len(), 1, "a wrong password erases nothing");
    assert_eq!(
        (opened[0].0.key_id.as_str(), opened[0].1.as_str()),
        (first.key_id(), "pw-one-123")
    );
    assert_eq!(format!("{:?}", opened[0].1), "TypedPassword(..)");

    let sealed = carried_keys(&db, user_id).await.expect("keys").remove(0).sealed;
    assert_eq!(sealed.ciphertext.len(), CARRY_BLOCK_BYTES + aead::MAX_TAG_LEN);
    let text = b"pw-one-123";
    assert!(!sealed.ciphertext.windows(text.len()).any(|w| w == text));

    // Another change: the former password opens nothing any more, the new one opens both, in order.
    change_own(&db, user_id, Some("pw-two-456"), "pw-three-789").await;
    assert!(carried_passwords(&db, user_id, "pw-two-456")
        .await
        .expect("read")
        .is_empty());
    let opened = carried_passwords(&db, user_id, "pw-three-789").await.expect("read");
    let passwords: Vec<&str> = opened.iter().map(|(_, password)| password.as_str()).collect();
    assert_eq!(passwords, ["pw-one-123", "pw-two-456"]);

    // Swapped between the two rows, they do not open.
    let rows = carried_keys(&db, user_id).await.expect("keys");
    for (row, other) in [(&rows[0], &rows[1]), (&rows[1], &rows[0])] {
        db.execute(stmt(
            "UPDATE user_signing_keys_local SET carried_nonce = ?, carried_password = ? WHERE key_id = ?",
            vec![
                other.sealed.nonce.clone().into(),
                other.sealed.ciphertext.clone().into(),
                row.row.key_id.clone().into(),
            ],
        ))
        .await
        .expect("swap");
    }
    assert!(carried_passwords(&db, user_id, "pw-three-789")
        .await
        .expect("read")
        .is_empty());
}

#[test]
fn any_password_survives_its_padding() {
    for password in ["", "a", "mot de passe à accents é", &"x".repeat(124), &"x".repeat(125)] {
        let plain = padded(password).expect("pad");
        assert_eq!(plain.len() % CARRY_BLOCK_BYTES, 0);
        assert_eq!(unpadded(&plain).expect("unpad").as_str(), password);
    }
    assert!(unpadded(&[0, 0, 0, 9, b'a']).is_none(), "longer than what is there");
}

/// Another password, a disabled or a deleted account: the database erases what is carried, whatever
/// wrote the change. A change of the profile erases nothing.
#[tokio::test]
async fn a_carried_password_does_not_outlive_the_password_it_is_sealed_with() {
    for (change, left) in [
        ("display_name = 'Someone'", 1),
        // A version received by synchronisation writes every column, the same values included.
        ("password_hash = password_hash, is_active = 1, deleted_at = NULL", 1),
        ("password_hash = 'reset'", 0),
        ("password_hash = NULL", 0),
        ("is_active = 0", 0),
        ("deleted_at = '2026-02-01T00:00:00Z'", 0),
    ] {
        let db = crate::db::test_db::migrated().await;
        let (user_id, _) = changed_once(&db).await;
        assert_eq!(count(&db, CARRIED).await, 1);
        db.execute(stmt(
            &format!("UPDATE user_accounts SET {change} WHERE id = ?"),
            vec![user_id.into()],
        ))
        .await
        .expect("change");
        assert_eq!(count(&db, CARRIED).await, left, "{change}");
    }
}

/// Nothing is carried for a key the server knows, nor once it took the key, nor when the password is
/// not known.
#[tokio::test]
async fn a_password_is_carried_only_while_the_server_does_not_know_the_key() {
    let db = crate::db::test_db::migrated().await;
    let (user_id, first) = changed_once(&db).await;
    // Accepted while another change was being prepared: not written back.
    let carried = carry_passwords(&db, user_id, Some("pw-two-456"), "pw-three-789")
        .await
        .expect("carry");
    assert_eq!(carried.sealed.len(), 2);
    mark_enrolled(&db, first.key_id()).await.expect("enrolled");
    assert_eq!(count(&db, CARRIED).await, 0);
    store_carried_passwords(&db, user_id, &carried).await.expect("store");
    assert_eq!(count(&db, CARRIED).await, 1, "the second key's only");

    // A later key accepted: the server will never take the earlier ones.
    let third = change_own(&db, user_id, Some("pw-two-456"), "pw-three-789").await;
    assert_eq!(count(&db, CARRIED).await, 1);
    mark_enrolled(&db, third.key_id()).await.expect("enrolled");
    assert_eq!(count(&db, CARRIED).await, 0);
    let fourth = change_own(&db, user_id, Some("pw-three-789"), "pw-four-012").await;
    assert_eq!(count(&db, CARRIED).await, 0, "the replaced key is known");

    let carried = carry_passwords(&db, user_id, None, "pw-five-345").await.expect("carry");
    assert_eq!(carried.replaced_key_id(), Some(fourth.key_id()));
    assert!(carried.sealed.is_empty());
}

/// A key replaced in an earlier session is held again with the user's session, never without it; the
/// password typed at sign-in goes with that session, or with the change it was kept for.
#[test]
fn restored_keys_and_the_typed_password_end_with_the_session() {
    let key = || generate_wrapped("pw-one-123", "user-h").expect("key").0;
    let end = chrono::Utc::now() + chrono::TimeDelta::hours(1);
    release_session_keys();
    assert!(hold_restored_key(key()).is_none(), "nobody signed in");
    hold_typed_password("user-h", "pw-one-123");
    assert!(held_typed_password("user-h").is_none());

    hold_session_key(key(), end);
    hold_typed_password("user-h", "pw-one-123");
    assert_eq!(held_typed_password("user-h").expect("kept").as_str(), "pw-one-123");
    let restored = hold_restored_key(key()).expect("held").key_id().to_string();
    assert!(held_keys("user-h").iter().any(|k| k.key_id() == restored));
    hold_replacement_key(key(), end);
    assert!(held_typed_password("user-h").is_none(), "changed");
    assert_eq!(held_keys("user-h").len(), 3);

    hold_typed_password("user-h", "pw-one-123");
    release_session_keys();
    assert!(held_keys("user-h").is_empty());
    assert!(held_typed_password("user-h").is_none());
}
