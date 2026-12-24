//! Per-user sync signing keys (sync-signing-design.md v9 §3, §4, §7).
//!
//! One Ed25519 key per (user, PC). The private key (PKCS#8) is wrapped with AES-256-GCM under a key
//! derived with Argon2id from the user's password and its own salt, and stored in the device-local
//! table `user_signing_keys_local` (never synced, not in the Windows keyring: plant PCs often
//! share one Windows account). It is unwrapped when the user signs in with their password, held in
//! memory for the session and wiped at sign-out.
//!
//! A key is bound to the account's password hash at creation (`password_hash_digest`): any
//! password change or reset gives a new key, and so does an account disabled then enabled again, on
//! this PC or another. The server revokes the old key when it judges the password change or the
//! disabling (§6). The user's own password change gives the new key at once ([`replace_local_key`]);
//! anything else, at their next sign-in ([`unlock_or_create`]). An old key is never re-attested.
//!
//! The password change itself goes under the key it replaces, which the server takes only with the
//! password it replaces. When the server does not know that key yet, that password is kept with it,
//! sealed under the new one ([`carry_passwords`]), so that the user's next sign-in can still enrol it.
//! It is erased once the server has the key, and by the database itself (migration 310) as soon as the
//! account gets another password, is disabled or is deleted.
//!
//! Signed messages (§7): an ASCII tag, then each field as `<u32 big-endian length><UTF-8 bytes>`.
//! The payload digest is always recomputed from `payload_json`. The cross-language vector
//! `auth/testdata/sync-signing-vector.json` is shared with the sync server.

use std::fmt;

use argon2::{Algorithm, Argon2, Params, Version};
use base64::Engine as _;
use ring::aead::{self, Aad, LessSafeKey, Nonce, UnboundKey};
use ring::rand::{SecureRandom, SystemRandom};
use ring::signature::{self, Ed25519KeyPair, KeyPair, UnparsedPublicKey};
use sea_orm::{ConnectionTrait, DatabaseBackend, Statement};
use sha2::{Digest, Sha256};

use crate::errors::{AppError, AppResult};

pub const CHANGE_SIGNATURE_TAG: &str = "mfx-sync-sig-v1";
pub const ENROL_PROOF_TAG: &str = "mfx-user-key-enrol-v1";
const WRAP_AAD_TAG: &str = "mfx-user-key-wrap-v1";
const CARRY_AAD_TAG: &str = "mfx-user-password-carry-v1";
/// A carried password is padded to a multiple of this before it is sealed: its length stays unknown.
const CARRY_BLOCK_BYTES: usize = 128;

/// Argon2id cost of the wrapping key: the same as the login hash (`auth::password`), so a copied
/// `user_signing_keys_local` row is no cheaper a password oracle than the account hash (review
/// F4). The cost is recorded with each wrapped key (`kdf_params`); a key wrapped under any other
/// cost is refused (none was ever released).
const WRAP_MEMORY_KIB: u32 = 64 * 1024;
const WRAP_TIME_COST: u32 = 3;
const WRAP_PARALLELISM: u32 = 1;
const WRAP_SALT_BYTES: usize = 16;

/// `<tag><u32 BE len><utf8>...` (design §7).
pub fn encode_signed(tag: &str, fields: &[&str]) -> Vec<u8> {
    let mut out = Vec::new();
    for value in std::iter::once(tag).chain(fields.iter().copied()) {
        let bytes = value.as_bytes();
        let len = u32::try_from(bytes.len()).expect("signed field longer than 4 GiB");
        out.extend_from_slice(&len.to_be_bytes());
        out.extend_from_slice(bytes);
    }
    out
}

/// What a user signs for one change.
#[derive(Debug, Clone, Copy)]
pub struct ChangeSigningInput<'a> {
    pub tenant_id: &'a str,
    pub entity_type: &'a str,
    pub entity_sync_id: &'a str,
    pub operation: &'a str,
    pub row_version: i64,
    pub base_row_version: Option<i64>,
    pub payload_json: &'a str,
    pub signer_user_sync_id: &'a str,
    pub key_id: &'a str,
}

/// The bytes a user signs for one change (design §7).
pub fn change_signing_message(input: &ChangeSigningInput<'_>) -> Vec<u8> {
    let row_version = input.row_version.to_string();
    let base = input.base_row_version.map(|v| v.to_string()).unwrap_or_default();
    let digest = hex::encode(Sha256::digest(input.payload_json.as_bytes()));
    encode_signed(
        CHANGE_SIGNATURE_TAG,
        &[
            input.tenant_id,
            input.entity_type,
            input.entity_sync_id,
            input.operation,
            &row_version,
            &base,
            &digest,
            input.signer_user_sync_id,
            input.key_id,
        ],
    )
}

/// The bytes signed at enrolment to prove possession of the private key (design §4).
pub fn enrol_proof_message(tenant_id: &str, user_sync_id: &str, key_id: &str, machine_fingerprint: &str) -> Vec<u8> {
    encode_signed(ENROL_PROOF_TAG, &[tenant_id, user_sync_id, key_id, machine_fingerprint])
}

/// `key_id` = hex of the first 16 bytes of SHA-256(raw public key).
pub fn key_id_of(raw_public_key: &[u8]) -> String {
    hex::encode(&Sha256::digest(raw_public_key)[..16])
}

/// SHA-256 hex of the account's stored password hash (PHC string): binds a key to one password.
pub fn password_hash_digest(password_hash: &str) -> String {
    hex::encode(Sha256::digest(password_hash.as_bytes()))
}

/// True when `signature` is a valid Ed25519 signature of `message` by `raw_public_key`.
pub fn verify_signature(raw_public_key: &[u8], message: &[u8], signature: &[u8]) -> bool {
    UnparsedPublicKey::new(&signature::ED25519, raw_public_key)
        .verify(message, signature)
        .is_ok()
}

fn crypto_err(what: &str) -> AppError {
    AppError::Auth(format!("signing key: {what}"))
}

/// Overwrites a buffer before it is freed (the private key must not linger in freed memory).
fn wipe(buf: &mut [u8]) {
    for b in buf.iter_mut() {
        // SAFETY: `b` is a valid, exclusive reference into `buf`.
        unsafe { std::ptr::write_volatile(b, 0) };
    }
    std::sync::atomic::compiler_fence(std::sync::atomic::Ordering::SeqCst);
}

/// A typed password held in memory. Wiped on drop; never printed.
pub struct TypedPassword(String);

impl TypedPassword {
    pub fn new(password: &str) -> Self {
        Self(password.to_string())
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl fmt::Debug for TypedPassword {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("TypedPassword(..)")
    }
}

impl Drop for TypedPassword {
    fn drop(&mut self) {
        // SAFETY: zero bytes are valid UTF-8, so the string stays valid while it is overwritten.
        wipe(unsafe { self.0.as_bytes_mut() });
    }
}

/// An unwrapped private key, held for the session of its user. Wiped on drop; never printed.
pub struct UnlockedSigningKey {
    user_sync_id: String,
    key_id: String,
    public_key: Vec<u8>,
    pkcs8: Vec<u8>,
}

impl fmt::Debug for UnlockedSigningKey {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("UnlockedSigningKey")
            .field("user_sync_id", &self.user_sync_id)
            .field("key_id", &self.key_id)
            .finish_non_exhaustive()
    }
}

impl Drop for UnlockedSigningKey {
    fn drop(&mut self) {
        wipe(&mut self.pkcs8);
    }
}

impl UnlockedSigningKey {
    fn from_pkcs8(user_sync_id: &str, mut pkcs8: Vec<u8>) -> AppResult<Self> {
        let pair = match Ed25519KeyPair::from_pkcs8(&pkcs8) {
            Ok(pair) => pair,
            Err(_) => {
                // Not a usable key, but still private material: wiped before it is freed.
                wipe(&mut pkcs8);
                return Err(crypto_err("invalid private key"));
            }
        };
        let public_key = pair.public_key().as_ref().to_vec();
        Ok(Self {
            user_sync_id: user_sync_id.to_string(),
            key_id: key_id_of(&public_key),
            public_key,
            pkcs8,
        })
    }

    pub fn user_sync_id(&self) -> &str {
        &self.user_sync_id
    }

    pub fn key_id(&self) -> &str {
        &self.key_id
    }

    pub fn public_key(&self) -> &[u8] {
        &self.public_key
    }

    pub fn public_key_b64(&self) -> String {
        base64::engine::general_purpose::STANDARD.encode(&self.public_key)
    }

    /// Ed25519 signature of `message` (64 bytes).
    pub fn sign(&self, message: &[u8]) -> AppResult<Vec<u8>> {
        let pair = Ed25519KeyPair::from_pkcs8(&self.pkcs8).map_err(|_| crypto_err("invalid private key"))?;
        Ok(pair.sign(message).as_ref().to_vec())
    }

    /// Signature of one change by this key's user, base64 (design §7).
    pub fn sign_change(&self, change: &ChangeSigningInput<'_>) -> AppResult<String> {
        if change.signer_user_sync_id != self.user_sync_id || change.key_id != self.key_id {
            return Err(crypto_err("change names another signer"));
        }
        let sig = self.sign(&change_signing_message(change))?;
        Ok(base64::engine::general_purpose::STANDARD.encode(sig))
    }
}

/// A private key, or a carried password, wrapped for storage.
#[derive(Debug, Clone)]
pub struct WrappedKey {
    pub kdf_salt: Vec<u8>,
    pub nonce: Vec<u8>,
    pub ciphertext: Vec<u8>,
    pub kdf_params: String,
}

fn wrap_kdf_params() -> String {
    format!("argon2id;m={WRAP_MEMORY_KIB};t={WRAP_TIME_COST};p={WRAP_PARALLELISM}")
}

fn derive_wrapping_key(password: &str, salt: &[u8], kdf_params: &str) -> AppResult<LessSafeKey> {
    if kdf_params != wrap_kdf_params() {
        return Err(crypto_err("unknown key derivation parameters"));
    }
    let params = Params::new(WRAP_MEMORY_KIB, WRAP_TIME_COST, WRAP_PARALLELISM, Some(32))
        .map_err(|_| crypto_err("key derivation parameters"))?;
    let mut key = [0u8; 32];
    let derived = Argon2::new(Algorithm::Argon2id, Version::V0x13, params)
        .hash_password_into(password.as_bytes(), salt, &mut key)
        .map_err(|_| crypto_err("key derivation"));
    let unbound =
        derived.and_then(|()| UnboundKey::new(&aead::AES_256_GCM, &key).map_err(|_| crypto_err("wrapping key")));
    wipe(&mut key);
    Ok(LessSafeKey::new(unbound?))
}

fn wrap_aad(user_sync_id: &str, key_id: &str) -> Vec<u8> {
    encode_signed(WRAP_AAD_TAG, &[user_sync_id, key_id])
}

/// Creates a new key for `user_sync_id` and wraps it under `password`.
pub fn generate_wrapped(password: &str, user_sync_id: &str) -> AppResult<(UnlockedSigningKey, WrappedKey)> {
    let rng = SystemRandom::new();
    let doc = Ed25519KeyPair::generate_pkcs8(&rng).map_err(|_| crypto_err("key generation"))?;
    let key = UnlockedSigningKey::from_pkcs8(user_sync_id, doc.as_ref().to_vec())?;
    let wrapped = wrap(password, &key, &rng)?;
    Ok((key, wrapped))
}

fn wrap(password: &str, key: &UnlockedSigningKey, rng: &SystemRandom) -> AppResult<WrappedKey> {
    let salt = random_salt(rng)?;
    let sealing = derive_wrapping_key(password, &salt, &wrap_kdf_params())?;
    let aad = wrap_aad(&key.user_sync_id, &key.key_id);
    seal(&sealing, &salt, aad, key.pkcs8.clone(), rng)
}

fn random_salt(rng: &SystemRandom) -> AppResult<Vec<u8>> {
    let mut salt = vec![0u8; WRAP_SALT_BYTES];
    rng.fill(&mut salt).map_err(|_| crypto_err("random salt"))?;
    Ok(salt)
}

/// Seals `plain` in place with a fresh nonce, under a key derived with `salt`.
fn seal(
    sealing: &LessSafeKey,
    salt: &[u8],
    aad: Vec<u8>,
    mut plain: Vec<u8>,
    rng: &SystemRandom,
) -> AppResult<WrappedKey> {
    let mut nonce = [0u8; aead::NONCE_LEN];
    if rng.fill(&mut nonce).is_err() {
        wipe(&mut plain);
        return Err(crypto_err("random nonce"));
    }
    let sealed = sealing.seal_in_place_append_tag(Nonce::assume_unique_for_key(nonce), Aad::from(aad), &mut plain);
    if sealed.is_err() {
        wipe(&mut plain);
        return Err(crypto_err("wrap"));
    }
    Ok(WrappedKey {
        kdf_salt: salt.to_vec(),
        nonce: nonce.to_vec(),
        ciphertext: plain,
        kdf_params: wrap_kdf_params(),
    })
}

/// What [`seal`] sealed. The caller wipes it.
fn open(opening: &LessSafeKey, aad: Vec<u8>, sealed: &WrappedKey) -> AppResult<Vec<u8>> {
    let nonce: [u8; aead::NONCE_LEN] = sealed
        .nonce
        .as_slice()
        .try_into()
        .map_err(|_| crypto_err("stored nonce"))?;
    let mut buf = sealed.ciphertext.clone();
    let opened = opening
        .open_in_place(Nonce::assume_unique_for_key(nonce), Aad::from(aad), &mut buf)
        .map(|plain| plain.to_vec());
    wipe(&mut buf);
    opened.map_err(|_| crypto_err("cannot unwrap (wrong password or altered key)"))
}

/// Unwraps a stored key with `password`; fails when the password is wrong or the stored row was
/// altered (the AEAD binds the user and the key id; the public key is re-derived and compared).
pub fn unwrap_key(
    password: &str,
    user_sync_id: &str,
    key_id: &str,
    public_key: &[u8],
    wrapped: &WrappedKey,
) -> AppResult<UnlockedSigningKey> {
    let opening = derive_wrapping_key(password, &wrapped.kdf_salt, &wrapped.kdf_params)?;
    let pkcs8 = open(&opening, wrap_aad(user_sync_id, key_id), wrapped)?;
    let key = UnlockedSigningKey::from_pkcs8(user_sync_id, pkcs8)?;
    if key.key_id != key_id || key.public_key != public_key {
        return Err(crypto_err("stored key does not match its public key"));
    }
    Ok(key)
}

// ── Keys held in memory ────────────────────────────────────────────────────────────────────
//
// The signed-in user's key (`Store::Session`) is held here by user sync id so the sync push can
// sign the session's own changes. A key the user replaced by changing their password in this
// session (`Store::Replaced`, by key id) is kept beside it, with the same end: it may still sign
// what comes up to that password change, never later (`sync::signing::key_standing`). A second
// signer's key (`Store::Cosigner`) is staged when their password is checked and taken once by
// `auth::second_signer` when the action commits, to sign that action's item right away
// (`sync::signing::cosign_committed`). Every key is released when the session is created or cleared
// (`SessionManager`); dropping the last reference wipes it. Tests keep one store per thread
// (each `#[tokio::test]` runs on its own thread), so parallel tests never share keys.

/// A held key and the instant after which it may no longer sign (the session's absolute expiry,
/// or the co-signature's short window): a key past it is dropped when looked up, so a session
/// that expires without a sign-out never keeps signing (review F1).
struct HeldKey {
    key: std::sync::Arc<UnlockedSigningKey>,
    deadline: chrono::DateTime<chrono::Utc>,
    /// Co-signer keys only: the last outbox item id when the password was checked; only items
    /// staged after it (the action's own) may be co-signed.
    after_outbox_id: i64,
    /// Session key only: the password it was unlocked with, while the user must change it
    /// ([`hold_typed_password`]).
    password: Option<TypedPassword>,
}

type KeyMap = std::collections::HashMap<String, HeldKey>;

/// How long a staged second signer's key waits for its action to commit.
const COSIGNER_WINDOW_MINUTES: i64 = 5;

#[derive(Clone, Copy)]
enum Store {
    Session,
    Replaced,
    Cosigner,
}

#[cfg(not(test))]
fn with_store<R>(store: Store, f: impl FnOnce(&mut KeyMap) -> R) -> Option<R> {
    static SESSION: std::sync::OnceLock<std::sync::Mutex<KeyMap>> = std::sync::OnceLock::new();
    static REPLACED: std::sync::OnceLock<std::sync::Mutex<KeyMap>> = std::sync::OnceLock::new();
    static COSIGNER: std::sync::OnceLock<std::sync::Mutex<KeyMap>> = std::sync::OnceLock::new();
    let cell = match store {
        Store::Session => &SESSION,
        Store::Replaced => &REPLACED,
        Store::Cosigner => &COSIGNER,
    };
    // A poisoned lock still holds plain data: recover it, so a release is never skipped.
    let mut keys = cell
        .get_or_init(Default::default)
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    Some(f(&mut keys))
}

#[cfg(test)]
fn with_store<R>(store: Store, f: impl FnOnce(&mut KeyMap) -> R) -> Option<R> {
    thread_local! {
        static SESSION: std::cell::RefCell<KeyMap> = std::cell::RefCell::new(KeyMap::new());
        static REPLACED: std::cell::RefCell<KeyMap> = std::cell::RefCell::new(KeyMap::new());
        static COSIGNER: std::cell::RefCell<KeyMap> = std::cell::RefCell::new(KeyMap::new());
    }
    let cell = match store {
        Store::Session => &SESSION,
        Store::Replaced => &REPLACED,
        Store::Cosigner => &COSIGNER,
    };
    Some(cell.with(|keys| f(&mut keys.borrow_mut())))
}

/// Drops every entry past its deadline (the key is wiped when its last reference goes).
fn sweep_expired(keys: &mut KeyMap) {
    let now = chrono::Utc::now();
    keys.retain(|_, held| now <= held.deadline);
}

/// The live entry of `user_sync_id` in `keys`; an entry past its deadline is removed.
fn live_entry<'a>(keys: &'a mut KeyMap, user_sync_id: &str) -> Option<&'a HeldKey> {
    if keys
        .get(user_sync_id)
        .is_some_and(|held| chrono::Utc::now() > held.deadline)
    {
        keys.remove(user_sync_id);
    }
    keys.get(user_sync_id)
}

/// Holds `key` for its user until the session ends or `session_expires_at` passes.
pub fn hold_session_key(
    key: UnlockedSigningKey,
    session_expires_at: chrono::DateTime<chrono::Utc>,
) -> std::sync::Arc<UnlockedSigningKey> {
    let key = std::sync::Arc::new(key);
    with_store(Store::Session, |keys| {
        keys.insert(
            key.user_sync_id.clone(),
            HeldKey {
                key: key.clone(),
                deadline: session_expires_at,
                after_outbox_id: 0,
                password: None,
            },
        )
    });
    key
}

/// The held key of `user_sync_id`, if that user signed in in this session and it has not expired.
pub fn held_key(user_sync_id: &str) -> Option<std::sync::Arc<UnlockedSigningKey>> {
    with_store(Store::Session, |keys| {
        live_entry(keys, user_sync_id).map(|held| held.key.clone())
    })
    .flatten()
}

/// Holds the key made by a password change of the signed-in user in place of the one it replaces.
/// The replaced key stays held until the same session end: the password change itself, and what was
/// changed before it, must reach the server under its signature.
pub fn hold_replacement_key(
    key: UnlockedSigningKey,
    session_expires_at: chrono::DateTime<chrono::Utc>,
) -> std::sync::Arc<UnlockedSigningKey> {
    let replaced = with_store(Store::Session, |keys| {
        live_entry(keys, &key.user_sync_id).map(|held| (held.key.clone(), held.deadline))
    })
    .flatten();
    if let Some((replaced, deadline)) = replaced {
        with_store(Store::Replaced, |keys| {
            sweep_expired(keys);
            keys.insert(
                replaced.key_id.clone(),
                HeldKey {
                    key: replaced,
                    deadline,
                    after_outbox_id: 0,
                    password: None,
                },
            )
        });
    }
    hold_session_key(key, session_expires_at)
}

/// Holds again, beside the user's current key and until the same session end, a key they replaced in
/// an earlier session. `None` when their session ended meanwhile: the key is dropped.
pub fn hold_restored_key(key: UnlockedSigningKey) -> Option<std::sync::Arc<UnlockedSigningKey>> {
    let key = std::sync::Arc::new(key);
    with_store(Store::Session, |session| {
        let deadline = live_entry(session, &key.user_sync_id)?.deadline;
        // While the session's keys are locked: a release comes before, or releases this one too.
        with_store(Store::Replaced, |replaced| {
            sweep_expired(replaced);
            replaced.insert(
                key.key_id.clone(),
                HeldKey {
                    key: key.clone(),
                    deadline,
                    after_outbox_id: 0,
                    password: None,
                },
            );
        })?;
        Some(key.clone())
    })
    .flatten()
}

/// Keeps the password just typed at sign-in with the user's held key, for a session that must begin
/// with a password change: the change screen does not ask it again, and the key it replaces may still
/// need it ([`carry_passwords`]). Wiped with that change (a new key is held), or with the session.
pub fn hold_typed_password(user_sync_id: &str, password: &str) {
    with_store(Store::Session, |keys| {
        if let Some(held) = keys.get_mut(user_sync_id) {
            held.password = Some(TypedPassword::new(password));
        }
    });
}

/// The password kept by [`hold_typed_password`].
pub fn held_typed_password(user_sync_id: &str) -> Option<TypedPassword> {
    with_store(Store::Session, |keys| {
        live_entry(keys, user_sync_id)
            .and_then(|held| held.password.as_ref())
            .map(|password| TypedPassword::new(password.as_str()))
    })
    .flatten()
}

/// Every key of `user_sync_id` held in this session: the current one and those it replaced.
pub fn held_keys(user_sync_id: &str) -> Vec<std::sync::Arc<UnlockedSigningKey>> {
    let mut held = with_store(Store::Replaced, |keys| {
        sweep_expired(keys);
        keys.values()
            .filter(|held| held.key.user_sync_id == user_sync_id)
            .map(|held| held.key.clone())
            .collect::<Vec<_>>()
    })
    .unwrap_or_default();
    held.extend(held_key(user_sync_id));
    held
}

/// Stages a second signer's key after they typed their password for an action of this session
/// (`auth::second_signer`). It signs nothing by itself: it is taken once when the action commits
/// ([`take_cosigner_key`]), dropped when it did not, after a short window, or with the session.
/// `after_outbox_id`: the last outbox item id when the password was checked.
pub fn hold_cosigner_key(key: UnlockedSigningKey, after_outbox_id: i64) {
    let key = std::sync::Arc::new(key);
    with_store(Store::Cosigner, |keys| {
        sweep_expired(keys);
        keys.insert(
            key.user_sync_id.clone(),
            HeldKey {
                key,
                deadline: chrono::Utc::now() + chrono::TimeDelta::minutes(COSIGNER_WINDOW_MINUTES),
                after_outbox_id,
                password: None,
            },
        )
    });
}

/// Takes (removes) the staged key of `user_sync_id`, with the outbox id it was staged after.
pub fn take_cosigner_key(user_sync_id: &str) -> Option<(std::sync::Arc<UnlockedSigningKey>, i64)> {
    with_store(Store::Cosigner, |keys| {
        sweep_expired(keys);
        let live = live_entry(keys, user_sync_id).is_some();
        let held = keys.remove(user_sync_id)?;
        live.then_some((held.key, held.after_outbox_id))
    })
    .flatten()
}

/// The keys of one session, each signing only for its own user: the current one of the signed-in user
/// and those they replaced in it. Never a second signer's. Wiped when dropped.
pub struct SessionKeys(Vec<std::sync::Arc<UnlockedSigningKey>>);

impl SessionKeys {
    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }

    /// The people these keys belong to, each once.
    pub fn users(&self) -> std::collections::BTreeSet<&str> {
        self.0.iter().map(|key| key.user_sync_id()).collect()
    }

    pub fn of(&self, user_sync_id: &str) -> Vec<std::sync::Arc<UnlockedSigningKey>> {
        self.0
            .iter()
            .filter(|key| key.user_sync_id == user_sync_id)
            .cloned()
            .collect()
    }
}

/// The session's live keys, which stay held.
pub fn session_keys() -> SessionKeys {
    let mut found = Vec::new();
    for store in [Store::Session, Store::Replaced] {
        with_store(store, |keys| {
            sweep_expired(keys);
            found.extend(keys.values().map(|held| held.key.clone()));
        });
    }
    SessionKeys(found)
}

/// Releases every held key as [`release_session_keys`] and gives the session's live ones to the caller,
/// for the last signatures of the session it ends.
pub fn take_session_keys() -> SessionKeys {
    let mut taken = Vec::new();
    for store in [Store::Session, Store::Replaced] {
        with_store(store, |keys| {
            sweep_expired(keys);
            taken.extend(keys.drain().map(|(_, held)| held.key));
        });
    }
    with_store(Store::Cosigner, KeyMap::clear);
    SessionKeys(taken)
}

/// Releases every held key (sign-out, session expiry, tenant change, new session).
pub fn release_session_keys() {
    with_store(Store::Session, KeyMap::clear);
    with_store(Store::Replaced, KeyMap::clear);
    with_store(Store::Cosigner, KeyMap::clear);
}

// ── Device-local storage (`user_signing_keys_local`, migration 297) ──────────────────────────

/// One stored key of this PC.
#[derive(Debug, Clone)]
pub struct LocalKeyRow {
    pub id: i64,
    pub user_id: i64,
    pub user_sync_id: String,
    pub key_id: String,
    pub public_key: Vec<u8>,
    pub wrapped: WrappedKey,
    pub password_hash_digest: String,
    pub enrolled_at: Option<String>,
}

fn stmt(sql: &str, values: Vec<sea_orm::Value>) -> Statement {
    Statement::from_sql_and_values(DatabaseBackend::Sqlite, sql, values)
}

fn read_err(e: sea_orm::DbErr) -> AppError {
    AppError::SyncError(format!("user_signing_keys_local: {e}"))
}

fn row_to_key(row: &sea_orm::QueryResult) -> AppResult<LocalKeyRow> {
    Ok(LocalKeyRow {
        id: row.try_get("", "id").map_err(read_err)?,
        user_id: row.try_get("", "user_id").map_err(read_err)?,
        user_sync_id: row.try_get("", "user_sync_id").map_err(read_err)?,
        key_id: row.try_get("", "key_id").map_err(read_err)?,
        public_key: row.try_get("", "public_key").map_err(read_err)?,
        wrapped: WrappedKey {
            kdf_salt: row.try_get("", "kdf_salt").map_err(read_err)?,
            nonce: row.try_get("", "wrap_nonce").map_err(read_err)?,
            ciphertext: row.try_get("", "wrapped_private_key").map_err(read_err)?,
            kdf_params: row.try_get("", "kdf_params").map_err(read_err)?,
        },
        password_hash_digest: row.try_get("", "password_hash_digest").map_err(read_err)?,
        enrolled_at: row.try_get("", "enrolled_at").map_err(read_err)?,
    })
}

const KEY_COLUMNS: &str = "id, user_id, user_sync_id, key_id, public_key, kdf_salt, wrap_nonce, \
    wrapped_private_key, kdf_params, password_hash_digest, enrolled_at";

/// The current (not retired) key of a user on this PC.
pub async fn current_local_key(conn: &impl ConnectionTrait, user_id: i64) -> AppResult<Option<LocalKeyRow>> {
    let row = conn
        .query_one(stmt(
            &format!(
                "SELECT {KEY_COLUMNS} FROM user_signing_keys_local
                 WHERE user_id = ? AND retired_at IS NULL ORDER BY id DESC LIMIT 1"
            ),
            vec![user_id.into()],
        ))
        .await?;
    row.as_ref().map(row_to_key).transpose()
}

/// Where a user stands with their own signing key on this device: what they do leaves it only once
/// the server accepted the key.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub enum OwnKeyState {
    Accepted,
    /// The server does not have it yet: a first sign-in, or a password just changed.
    Waiting,
    /// No key here: one is made at the next sign-in.
    Missing,
}

/// [`OwnKeyState`] of a user on this device.
pub async fn own_key_state(conn: &impl ConnectionTrait, user_id: i64) -> AppResult<OwnKeyState> {
    Ok(match current_local_key(conn, user_id).await? {
        Some(key) if key.enrolled_at.is_some() => OwnKeyState::Accepted,
        Some(_) => OwnKeyState::Waiting,
        None => OwnKeyState::Missing,
    })
}

/// Marks the user's keys retired (a new one is created at the next unlock).
pub async fn retire_local_keys(conn: &impl ConnectionTrait, user_id: i64, reason: &str) -> AppResult<()> {
    conn.execute(stmt(
        "UPDATE user_signing_keys_local
         SET retired_at = strftime('%Y-%m-%dT%H:%M:%SZ','now'), retired_reason = ?
         WHERE user_id = ? AND retired_at IS NULL",
        vec![reason.into(), user_id.into()],
    ))
    .await?;
    Ok(())
}

/// Records that the server accepted this key's enrolment, and erases the password carried for it. Those
/// carried for the user's earlier keys go too: the server has a later password, so it would never take
/// them again.
pub async fn mark_enrolled(conn: &impl ConnectionTrait, key_id: &str) -> AppResult<()> {
    conn.execute(stmt(
        "UPDATE user_signing_keys_local
         SET enrolled_at = CASE WHEN key_id = ?
                 THEN COALESCE(enrolled_at, strftime('%Y-%m-%dT%H:%M:%SZ','now')) ELSE enrolled_at END,
             carried_salt = NULL, carried_nonce = NULL, carried_password = NULL, carried_kdf_params = NULL
         WHERE key_id = ?
            OR (carried_password IS NOT NULL
                AND user_id = (SELECT k.user_id FROM user_signing_keys_local k WHERE k.key_id = ?)
                AND id < (SELECT k.id FROM user_signing_keys_local k WHERE k.key_id = ?))",
        vec![key_id.into(), key_id.into(), key_id.into(), key_id.into()],
    ))
    .await?;
    Ok(())
}

async fn insert_local_key(
    conn: &impl ConnectionTrait,
    user_id: i64,
    key: &UnlockedSigningKey,
    wrapped: &WrappedKey,
    password_hash_digest: &str,
) -> AppResult<()> {
    conn.execute(stmt(
        "INSERT INTO user_signing_keys_local
            (user_id, user_sync_id, key_id, public_key, kdf_salt, wrap_nonce, wrapped_private_key,
             kdf_params, password_hash_digest, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%SZ','now'))",
        vec![
            user_id.into(),
            key.user_sync_id.clone().into(),
            key.key_id.clone().into(),
            key.public_key.clone().into(),
            wrapped.kdf_salt.clone().into(),
            wrapped.nonce.clone().into(),
            wrapped.ciphertext.clone().into(),
            wrapped.kdf_params.clone().into(),
            password_hash_digest.into(),
        ],
    ))
    .await?;
    Ok(())
}

// ── Passwords carried for replaced keys the server does not know yet (migration 310) ────────

/// The passwords of the user's replaced keys, sealed under their new password, for the transaction of
/// a password change ([`carry_passwords`], [`replace_local_key`]).
#[derive(Debug, Default)]
pub struct CarriedPasswords {
    /// The key the change replaces, as it was when they were sealed.
    replaced_key_id: Option<String>,
    /// By key id.
    sealed: Vec<(String, WrappedKey)>,
}

impl CarriedPasswords {
    pub fn replaced_key_id(&self) -> Option<&str> {
        self.replaced_key_id.as_deref()
    }
}

/// A replaced key and the password carried for it, still sealed.
struct CarriedKey {
    row: LocalKeyRow,
    sealed: WrappedKey,
}

/// The replaced keys of a user the server does not know and that carry their password, oldest first.
async fn carried_keys(conn: &impl ConnectionTrait, user_id: i64) -> AppResult<Vec<CarriedKey>> {
    let rows = conn
        .query_all(stmt(
            &format!(
                "SELECT {KEY_COLUMNS}, carried_salt, carried_nonce, carried_password, carried_kdf_params
                 FROM user_signing_keys_local
                 WHERE user_id = ? AND carried_password IS NOT NULL AND enrolled_at IS NULL ORDER BY id"
            ),
            vec![user_id.into()],
        ))
        .await?;
    rows.iter()
        .map(|row| {
            Ok(CarriedKey {
                row: row_to_key(row)?,
                sealed: WrappedKey {
                    kdf_salt: row.try_get("", "carried_salt").map_err(read_err)?,
                    nonce: row.try_get("", "carried_nonce").map_err(read_err)?,
                    ciphertext: row.try_get("", "carried_password").map_err(read_err)?,
                    kdf_params: row.try_get("", "carried_kdf_params").map_err(read_err)?,
                },
            })
        })
        .collect()
}

/// Bound to its key: a carried password copied to another row does not open.
fn carry_aad(row: &LocalKeyRow) -> Vec<u8> {
    encode_signed(CARRY_AAD_TAG, &[&row.user_sync_id, &row.key_id])
}

/// `<u32 BE length><password><zeros>`. Room is left for the seal's tag: no copy is left behind by a
/// buffer that grows.
fn padded(password: &str) -> AppResult<Vec<u8>> {
    let len = u32::try_from(password.len()).map_err(|_| crypto_err("password too long"))?;
    let total = (4 + password.len()).next_multiple_of(CARRY_BLOCK_BYTES);
    let mut plain = Vec::with_capacity(total + aead::MAX_TAG_LEN);
    plain.extend_from_slice(&len.to_be_bytes());
    plain.extend_from_slice(password.as_bytes());
    plain.resize(total, 0);
    Ok(plain)
}

fn unpadded(plain: &[u8]) -> Option<TypedPassword> {
    let (len, rest) = plain.split_first_chunk::<4>()?;
    let len = usize::try_from(u32::from_be_bytes(*len)).ok()?;
    std::str::from_utf8(rest.get(..len)?).ok().map(TypedPassword::new)
}

/// Opens one carried password. `opening` is the last key derived from `password`, with its salt:
/// passwords sealed together share it, so they cost one derivation.
fn open_carried(
    opening: &mut Option<(Vec<u8>, LessSafeKey)>,
    password: &str,
    carried: &CarriedKey,
) -> AppResult<TypedPassword> {
    let sealed = &carried.sealed;
    let key = match opening.take() {
        Some((salt, key)) if salt == sealed.kdf_salt => key,
        _ => derive_wrapping_key(password, &sealed.kdf_salt, &sealed.kdf_params)?,
    };
    let (_, key) = opening.insert((sealed.kdf_salt.clone(), key));
    let mut plain = open(key, carry_aad(&carried.row), sealed)?;
    let opened = unpadded(&plain);
    wipe(&mut plain);
    opened.ok_or_else(|| crypto_err("carried password unreadable"))
}

/// The replaced keys of a user the server does not know yet, oldest first, each with its password,
/// for someone who proved `password`, the account's current one. One that does not open (another
/// password, an altered row) is left out and left as it is.
pub async fn carried_passwords(
    conn: &impl ConnectionTrait,
    user_id: i64,
    password: &str,
) -> AppResult<Vec<(LocalKeyRow, TypedPassword)>> {
    let mut opening = None;
    let mut opened = Vec::new();
    for carried in carried_keys(conn, user_id).await? {
        match open_carried(&mut opening, password, &carried) {
            Ok(replaced) => opened.push((carried.row, replaced)),
            Err(e) => tracing::warn!(key_id = %carried.row.key_id, error = %e, "carried password not opened"),
        }
    }
    Ok(opened)
}

/// Before the user's own password change: seals under `new_password` the password of the key it
/// replaces, when the server does not know that key yet, and again those already carried for earlier
/// keys. The server takes a key only with the password it holds itself, and each change is sent under
/// the key it replaces: after several changes, all of these are needed, one after the other.
///
/// `password` is the one the user proved, `None` when it is not known any more (nothing is carried:
/// the change is sent only if the enrolment already running succeeds). Nothing is derived when the
/// server knows the key.
pub async fn carry_passwords(
    conn: &impl ConnectionTrait,
    user_id: i64,
    password: Option<&str>,
    new_password: &str,
) -> AppResult<CarriedPasswords> {
    let current = current_local_key(conn, user_id).await?;
    let mut carried = CarriedPasswords {
        replaced_key_id: current.as_ref().map(|row| row.key_id.clone()),
        sealed: Vec::new(),
    };
    let Some(current) = current.filter(|row| row.enrolled_at.is_none()) else {
        return Ok(carried);
    };
    let Some(password) = password else {
        tracing::warn!(key_id = %current.key_id, "replaced signing key not enrolled and its password not known");
        return Ok(carried);
    };
    let mut passwords = carried_passwords(conn, user_id, password).await?;
    passwords.push((current, TypedPassword::new(password)));

    let rng = SystemRandom::new();
    let salt = random_salt(&rng)?;
    let sealing = derive_wrapping_key(new_password, &salt, &wrap_kdf_params())?;
    for (row, password) in &passwords {
        let sealed = seal(&sealing, &salt, carry_aad(row), padded(password.as_str())?, &rng)?;
        carried.sealed.push((row.key_id.clone(), sealed));
    }
    Ok(carried)
}

/// Replaces what the user's keys carry with `carried`, except for a key the server took meanwhile.
async fn store_carried_passwords(
    conn: &impl ConnectionTrait,
    user_id: i64,
    carried: &CarriedPasswords,
) -> AppResult<()> {
    conn.execute(stmt(
        "UPDATE user_signing_keys_local
         SET carried_salt = NULL, carried_nonce = NULL, carried_password = NULL, carried_kdf_params = NULL
         WHERE user_id = ? AND carried_password IS NOT NULL",
        vec![user_id.into()],
    ))
    .await?;
    for (key_id, sealed) in &carried.sealed {
        conn.execute(stmt(
            "UPDATE user_signing_keys_local
             SET carried_salt = ?, carried_nonce = ?, carried_password = ?, carried_kdf_params = ?
             WHERE user_id = ? AND key_id = ? AND enrolled_at IS NULL",
            vec![
                sealed.kdf_salt.clone().into(),
                sealed.nonce.clone().into(),
                sealed.ciphertext.clone().into(),
                sealed.kdf_params.clone().into(),
                user_id.into(),
                key_id.clone().into(),
            ],
        ))
        .await?;
    }
    Ok(())
}

/// Stores `key` as the user's current key on this PC, bound to the account's new password hash, and
/// retires the one it replaces, with the passwords `carried` for the keys the server does not know yet.
/// For the transaction that writes the user's own password change, after that write (which erases what
/// was carried under the former password): all together or not at all.
pub async fn replace_local_key(
    conn: &impl ConnectionTrait,
    user_id: i64,
    key: &UnlockedSigningKey,
    wrapped: &WrappedKey,
    new_password_hash: &str,
    carried: &CarriedPasswords,
) -> AppResult<()> {
    store_carried_passwords(conn, user_id, carried).await?;
    retire_local_keys(conn, user_id, "password_changed").await?;
    insert_local_key(conn, user_id, key, wrapped, &password_hash_digest(new_password_hash)).await
}

/// Unlocks the user's key with the password they just proved, creating a new key when there is
/// none, when the account's password changed since the key was made (design §3), or when the server
/// revoked the key or is about to (`sync::signing::key_is_spent`). The caller has already verified
/// `password` against `password_hash` (the account's current hash).
pub async fn unlock_or_create(
    conn: &impl ConnectionTrait,
    user_id: i64,
    user_sync_id: &str,
    password: &str,
    password_hash: &str,
) -> AppResult<UnlockedSigningKey> {
    let digest = password_hash_digest(password_hash);
    if let Some(row) = current_local_key(conn, user_id).await? {
        let mut reason = "password_changed";
        if crate::sync::signing::key_is_spent(conn, user_sync_id, &row).await? {
            reason = "revoked";
        } else if row.password_hash_digest == digest && row.user_sync_id == user_sync_id {
            match unwrap_key(password, user_sync_id, &row.key_id, &row.public_key, &row.wrapped) {
                Ok(key) => return Ok(key),
                Err(_) => tracing::warn!(key_id = %row.key_id, "signing key could not be unwrapped; replaced"),
            }
        }
        retire_local_keys(conn, user_id, reason).await?;
    }
    let (key, wrapped) = generate_wrapped(password, user_sync_id)?;
    insert_local_key(conn, user_id, &key, &wrapped, &digest).await?;
    Ok(key)
}

#[cfg(test)]
#[path = "signing_keys_tests.rs"]
mod tests;
