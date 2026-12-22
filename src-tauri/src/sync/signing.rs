//! Per-user signing of sync changes, desktop side (sync-signing-design.md v9 §4, §7, §9).
//!
//! - **Enrolment** (§4): a user's key is enrolled with the sync server once per PC, with the
//!   password they just typed (sign-in, a second-signer password, or the sync centre's
//!   "Confirmez votre mot de passe pour envoyer vos modifications").
//! - **Signing** (§7, §9): before each push, every unsent item gets its maker's signature when the
//!   maker's enrolled key is held in this session (only the maker's own key: an item made in V's
//!   session waits for V), plus the signature of a second signer named in its author fields whose
//!   password was typed for it in this session.
//! - **Session end**: what the user did since the last push is staged and signed before their key is
//!   released, so it leaves with the next exchange whoever is signed in, or nobody
//!   ([`end_signing_session`]); likewise when the app closes, and before an update installs
//!   (`commands::auth::sign_work_before_exit`, `commands::auth::sign_work_before_install`). Not when
//!   the session ends for another plant.
//! - **Password change** (§6): the server revokes every key of a user from the change of their
//!   password on. The change itself, and what is before it in the outbox, are signed with the key
//!   it replaces; what comes after waits for the new key, enrolled once the server accepted the
//!   change ([`key_standing`], [`enrol_when_account_reaches_server`]). When the server did not know the
//!   replaced key at the sign-out, the next sign-in takes over from there ([`restore_replaced_keys`]).
//! - **Account disabled** (§6): the server revokes the user's keys then too, for good: enabling the
//!   account again does not bring them back. A key revoked, or about to be, signs nothing past that
//!   point, and the next sign-in makes a new one ([`key_is_spent`]).
//! - **Holding back**: an item with a maker that is not signed by them yet is not sent, nor are
//!   the later changes of the same record (they are built on it). It waits for the maker's next
//!   sign-in on this PC: their key was not enrolled when their session ended, or was revoked, or the
//!   session ended without a word (crash, power cut, expiry). Likewise an item that sets or changes an
//!   author field (or what that field vouches for) naming someone other than its maker is held until
//!   that person signed it (`sync_outbox.awaiting_signers_json`, design §9 "never sent"; the server's
//!   rule 4 would refuse it).

use std::collections::HashMap;

use base64::Engine as _;
use sea_orm::{ConnectionTrait, DatabaseBackend, DatabaseConnection, Statement, TransactionTrait};
use serde_json::Value;

use crate::auth::session_manager::SessionManager;
use crate::auth::signing_keys::{self, ChangeSigningInput, SessionKeys, UnlockedSigningKey};
use crate::errors::{AppError, AppResult};
use crate::sync::signing_rules::{author_payload_key, signing_rule};
use crate::sync::transport::wire::WireSignature;

/// At most this many signatures per item (server contract).
const MAX_SIGNATURES: usize = 8;

/// SQL over the outbox alias `o`: an earlier or this unsent change of the same record still waits
/// for its maker's signature, or for a second signer it names ([`sign_pending_items`] writes
/// `awaiting_signers_json`: the people whose signature is missing or whose key is not enrolled yet,
/// `'[]'` when there is none, NULL while not judged yet, so an item never judged is held, never
/// sent).
pub(crate) const AWAITING_MAKER_SIGNATURE_SQL: &str = "EXISTS (
    SELECT 1 FROM sync_outbox w
    WHERE w.entity_type = o.entity_type AND w.entity_sync_id = o.entity_sync_id AND w.id <= o.id
      AND w.status IN ('pending', 'in_flight') AND w.maker_user_sync_id IS NOT NULL
      AND (COALESCE(w.awaiting_signers_json, 'unjudged') <> '[]'
           OR NOT EXISTS (
               SELECT 1 FROM json_each(COALESCE(w.signatures_json, '[]')) s
               WHERE json_extract(s.value, '$.user_sync_id') = w.maker_user_sync_id)))";

/// What a key of this PC may still sign, as the server will judge it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct KeyStanding {
    /// The server knows the key.
    enrolled: bool,
    /// The last outbox item the key may sign: every item ([`KeyStanding::ANY_ITEM`]) for the
    /// current key of its user, up to the change of their account that revokes it (another password,
    /// the account disabled) while that change is still to be sent, and none
    /// ([`KeyStanding::NO_ITEM`]) once it left this PC or was made on another one.
    last_item: i64,
}

impl KeyStanding {
    const ANY_ITEM: i64 = i64::MAX;
    const NO_ITEM: i64 = 0;

    fn may_sign(self, item_id: i64) -> bool {
        item_id <= self.last_item
    }

    /// The server knows the key, or it is a replaced one, which signs even before it does
    /// ([`maker_key`]).
    fn signs(self) -> bool {
        self.enrolled || self.last_item != Self::ANY_ITEM
    }
}

/// The standing of `key_id`. The server judges the items of a push in outbox order and revokes a
/// user's keys when it accepts the change of their password, or the disabling of their account: a key
/// is good up to that change (for a password, the first item of the account that carries the one of
/// the next key, or brings back the key's own over another) while it is still to be sent, and worth
/// nothing once it was sent or when it was made on another PC.
async fn key_standing(conn: &impl ConnectionTrait, key_id: &str) -> AppResult<KeyStanding> {
    let read = |e: sea_orm::DbErr| AppError::SyncError(format!("signing key standing: {e}"));
    let key = conn
        .query_one(Statement::from_sql_and_values(
            DatabaseBackend::Sqlite,
            "SELECT k.user_sync_id, k.password_hash_digest,
                    k.enrolled_at IS NOT NULL AS enrolled, k.retired_at IS NOT NULL AS retired,
                    (SELECT n.password_hash_digest FROM user_signing_keys_local n
                     WHERE n.user_id = k.user_id AND n.id > k.id ORDER BY n.id LIMIT 1) AS next_password
             FROM user_signing_keys_local k WHERE k.key_id = ?",
            [key_id.into()],
        ))
        .await?;
    let Some(key) = key else {
        return Ok(KeyStanding {
            enrolled: false,
            last_item: KeyStanding::NO_ITEM,
        });
    };
    let enrolled = key.try_get::<i64>("", "enrolled").map_err(read)? != 0;
    let retired = key.try_get::<i64>("", "retired").map_err(read)? != 0;
    let user_sync_id: String = key.try_get("", "user_sync_id").map_err(read)?;
    let password: String = key.try_get("", "password_hash_digest").map_err(read)?;
    let next_password: Option<String> = key.try_get("", "next_password").map_err(read)?;

    let revoked = revoked_by_server(conn, key_id).await?;
    let items = account_items(conn, &user_sync_id).await?;
    let up_to = |item: &AccountItem| {
        if item.status == "pending" {
            item.id
        } else {
            KeyStanding::NO_ITEM
        }
    };
    // The change that brings back this key's own password over another one ("keep mine") revokes it
    // too. Before its enrolment the server has nothing to revoke: [`own_account_upload`] says when it
    // may know the key.
    let own_password = if enrolled {
        unsent_password_change(conn, &user_sync_id, &items, &password).await?
    } else {
        None
    };
    let until_revoked = [unsent_disable(&items), own_password]
        .into_iter()
        .flatten()
        .map(up_to)
        .min();
    let last_item = match next_password.filter(|next| retired && *next != password) {
        // Even if the server said that it revoked the key: it may have done so for this very change,
        // which is then sent again exactly as it was.
        Some(next) => items
            .iter()
            .find(|item| item.carries(&next))
            .map_or(KeyStanding::NO_ITEM, up_to)
            .min(until_revoked.unwrap_or(KeyStanding::ANY_ITEM)),
        None if revoked => KeyStanding::NO_ITEM,
        None if retired => until_revoked.unwrap_or(KeyStanding::NO_ITEM),
        None if !enrolled => KeyStanding::ANY_ITEM,
        None => until_revoked.unwrap_or(KeyStanding::ANY_ITEM),
    };
    Ok(KeyStanding { enrolled, last_item })
}

/// Whether the server said that it revoked this key. Its `user_signing_keys` rows are written to no
/// table (the type is not in `sync::registry`); `sync_inbox` keeps them as received, never applied.
async fn revoked_by_server(conn: &impl ConnectionTrait, key_id: &str) -> AppResult<bool> {
    Ok(conn
        .query_one(Statement::from_sql_and_values(
            DatabaseBackend::Sqlite,
            "SELECT 1 AS revoked FROM sync_inbox
             WHERE entity_type = 'user_signing_keys' AND entity_sync_id = ?
               AND json_extract(payload_json, '$.revoked_at') IS NOT NULL
             LIMIT 1",
            [key_id.into()],
        ))
        .await?
        .is_some())
}

/// The first unsent change that leaves the account disabled: the server revokes every key of the user
/// it knows when it judges it, also when the account is enabled again right after.
fn unsent_disable(items: &[AccountItem]) -> Option<&AccountItem> {
    items.iter().find(|item| item.disables && item.is_unsent())
}

/// The first unsent change that puts this password (`password_hash_digest`) in place of another one:
/// the server revokes the user's keys when it judges it, even one enrolled with that same password.
/// Not a new account: the server has no key of it to revoke.
async fn unsent_password_change<'a>(
    conn: &impl ConnectionTrait,
    user_sync_id: &str,
    items: &'a [AccountItem],
    password_hash_digest: &str,
) -> AppResult<Option<&'a AccountItem>> {
    for item in items {
        if !item.is_unsent() || !item.carries(password_hash_digest) {
            continue;
        }
        let before = password_before(conn, user_sync_id, item).await?;
        if before.is_some_and(|before| before != password_hash_digest) {
            return Ok(Some(item));
        }
    }
    Ok(None)
}

/// Whether the current key of a user must be replaced at their sign-in though their password is the
/// same, because the server revoked it (it never takes such a key again): it said so, or it accepted
/// from this PC, after the key was enrolled, a change that disabled the account (its own word on the
/// key may come later; an answer dated later than now was dated by a clock since put right, and says
/// nothing of a key made after it); or because it will, when it judges such a change still unsent, or
/// one that brings the key's password back ([`unsent_password_change`]). A key it does not know yet is
/// kept: it is enrolled only once that change was judged ([`own_account_upload`]).
pub(crate) async fn key_is_spent(
    conn: &impl ConnectionTrait,
    user_sync_id: &str,
    key: &signing_keys::LocalKeyRow,
) -> AppResult<bool> {
    if revoked_by_server(conn, &key.key_id).await? {
        return Ok(true);
    }
    let Some(enrolled_at) = key.enrolled_at.as_deref() else {
        return Ok(false);
    };
    let now = chrono::Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string();
    let since_enrolled = |at: &str| at >= enrolled_at && at <= now.as_str();
    let items = account_items(conn, user_sync_id).await?;
    let disabled = items
        .iter()
        .any(|item| item.disables && (item.is_unsent() || item.acknowledged_at.as_deref().is_some_and(since_enrolled)));
    Ok(disabled
        || unsent_password_change(conn, user_sync_id, &items, &key.password_hash_digest)
            .await?
            .is_some())
}

/// [`key_standing`], read once per key while one push is signed.
async fn standing_of(
    conn: &impl ConnectionTrait,
    known: &mut HashMap<String, KeyStanding>,
    key_id: &str,
) -> AppResult<KeyStanding> {
    if let Some(standing) = known.get(key_id) {
        return Ok(*standing);
    }
    let standing = key_standing(conn, key_id).await?;
    known.insert(key_id.to_string(), standing);
    Ok(standing)
}

/// An outbox item of a user account.
struct AccountItem {
    id: i64,
    status: String,
    row_version: i64,
    base_row_version: Option<i64>,
    /// The password it carries, as a key is bound to it (`signing_keys::password_hash_digest`).
    password_digest: Option<String>,
    /// Leaves the account disabled.
    disables: bool,
    /// Made by the user themselves and not signed by them yet.
    awaits_owner: bool,
    /// When this PC learned that the server accepted it.
    acknowledged_at: Option<String>,
}

impl AccountItem {
    fn carries(&self, password_digest: &str) -> bool {
        self.password_digest.as_deref() == Some(password_digest)
    }

    /// Not judged by the server yet.
    fn is_unsent(&self) -> bool {
        matches!(self.status.as_str(), "pending" | "in_flight")
    }
}

/// The outbox items of a user account, oldest first; those replaced by a later choice of the user
/// (`superseded`) are left out.
async fn account_items(conn: &impl ConnectionTrait, user_sync_id: &str) -> AppResult<Vec<AccountItem>> {
    let read = |e: sea_orm::DbErr| AppError::SyncError(format!("own account items: {e}"));
    let rows = conn
        .query_all(Statement::from_sql_and_values(
            DatabaseBackend::Sqlite,
            "SELECT o.id, o.status, o.row_version, o.base_row_version, o.acknowledged_at,
                    json_extract(o.payload_json, '$.password_hash') AS password_hash,
                    COALESCE(json_extract(o.payload_json, '$.is_active') = 0, 0) AS disables,
                    COALESCE(o.maker_user_sync_id = o.entity_sync_id, 0)
                        AND NOT EXISTS (
                            SELECT 1 FROM json_each(COALESCE(o.signatures_json, '[]')) s
                            WHERE json_extract(s.value, '$.user_sync_id') = o.maker_user_sync_id
                        ) AS awaits_owner
             FROM sync_outbox o
             WHERE o.entity_type = 'user_accounts' AND o.entity_sync_id = ? AND o.status <> 'superseded'
             ORDER BY o.id",
            [user_sync_id.into()],
        ))
        .await?;
    rows.iter()
        .map(|row| {
            let hash: Option<String> = row.try_get("", "password_hash").map_err(read)?;
            Ok(AccountItem {
                id: row.try_get("", "id").map_err(read)?,
                status: row.try_get("", "status").map_err(read)?,
                row_version: row.try_get("", "row_version").map_err(read)?,
                base_row_version: row.try_get("", "base_row_version").map_err(read)?,
                password_digest: hash.as_deref().map(signing_keys::password_hash_digest),
                disables: row.try_get::<i64>("", "disables").map_err(read)? != 0,
                awaits_owner: row.try_get::<i64>("", "awaits_owner").map_err(read)? != 0,
                acknowledged_at: row.try_get("", "acknowledged_at").map_err(read)?,
            })
        })
        .collect()
}

/// As the server's rule 4 (`same` of signing-rules.ts): missing and null are equal; an empty
/// string is not equal to null.
fn same(a: Option<&Value>, b: Option<&Value>) -> bool {
    a.unwrap_or(&Value::Null) == b.unwrap_or(&Value::Null)
}

/// The people other than `maker` whose signature the server's rule 4 requires on this payload:
/// each author field that is set or changed against `previous` (or whose guarded columns
/// changed) and names someone else. `previous = None`: the record is new to the server.
pub(crate) fn required_cosigners(
    entity_type: &str,
    payload_json: &str,
    previous_json: Option<&str>,
    maker: &str,
) -> Vec<String> {
    let mut required: Vec<String> = Vec::new();
    for (_, named) in required_cosigner_fields(entity_type, payload_json, previous_json, maker) {
        if !required.contains(&named) {
            required.push(named);
        }
    }
    required
}

/// [`required_cosigners`] with the payload key of each author field: `(field, named person)`.
pub(crate) fn required_cosigner_fields(
    entity_type: &str,
    payload_json: &str,
    previous_json: Option<&str>,
    maker: &str,
) -> Vec<(String, String)> {
    let Some(rule) = signing_rule(entity_type) else {
        return Vec::new();
    };
    let Ok(Value::Object(payload)) = serde_json::from_str::<Value>(payload_json) else {
        return Vec::new();
    };
    let previous = previous_json.and_then(|p| match serde_json::from_str::<Value>(p) {
        Ok(Value::Object(map)) => Some(map),
        _ => None,
    });
    let before = |key: &str| previous.as_ref().and_then(|p| p.get(key));
    let mut required: Vec<(String, String)> = Vec::new();
    for field in rule.author_fields {
        let key = author_payload_key(field);
        let value = payload.get(&key);
        let changed = !same(value, before(&key))
            || field
                .guards
                .iter()
                .chain(field.vouches)
                .any(|g| !same(payload.get(*g), before(g)));
        if !changed {
            continue;
        }
        if let Some(named) = value.and_then(Value::as_str).filter(|v| !v.is_empty()) {
            if named != maker {
                required.push((key, named.to_string()));
            }
        }
    }
    required
}

/// The latest version of a record sent or applied here before the outbox item `before_id`: the
/// latest item of the record, or the latest version received from the server and applied, whichever
/// is newer. `None` when the record is new to the server (or its last version deletes it).
///
/// A version of the server taken by a person to settle a conflict may be missing here (its row stays
/// a `conflict` in the inbox): [`version_payload`] finds it by its number.
async fn previous_payload(
    conn: &impl ConnectionTrait,
    entity_type: &str,
    entity_sync_id: &str,
    before_id: i64,
) -> AppResult<Option<String>> {
    let row = conn
        .query_one(Statement::from_sql_and_values(
            DatabaseBackend::Sqlite,
            "SELECT payload_json, operation FROM (
                 SELECT payload_json, operation, row_version, 0 AS source FROM sync_outbox
                 WHERE entity_type = ? AND entity_sync_id = ? AND id < ?
                   AND status IN ('pending', 'in_flight', 'acked')
                 UNION ALL
                 SELECT payload_json, operation, row_version, 1 AS source FROM sync_inbox
                 WHERE entity_type = ? AND entity_sync_id = ? AND apply_status = 'applied'
             )
             ORDER BY row_version DESC, source ASC LIMIT 1",
            [
                entity_type.into(),
                entity_sync_id.into(),
                before_id.into(),
                entity_type.into(),
                entity_sync_id.into(),
            ],
        ))
        .await?;
    let read = |e: sea_orm::DbErr| AppError::SyncError(format!("sync signing previous version: {e}"));
    let Some(row) = row else {
        return Ok(None);
    };
    let operation: String = row.try_get("", "operation").map_err(read)?;
    if operation == "delete" {
        return Ok(None);
    }
    Ok(Some(row.try_get("", "payload_json").map_err(read)?))
}

/// The payload of version `row_version` of a record: this PC's own item before `before_id`, unless
/// it was refused or replaced, or else the row received from the server, applied here or not (a
/// refused item and the server's version it met have the same number). `None` when it is not known
/// here, or deletes the record.
async fn version_payload(
    conn: &impl ConnectionTrait,
    entity_type: &str,
    entity_sync_id: &str,
    row_version: i64,
    before_id: i64,
) -> AppResult<Option<String>> {
    let row = conn
        .query_one(Statement::from_sql_and_values(
            DatabaseBackend::Sqlite,
            "SELECT payload_json FROM (
                 SELECT payload_json, operation, id, 0 AS source FROM sync_outbox
                 WHERE entity_type = ? AND entity_sync_id = ? AND row_version = ? AND id < ?
                   AND status IN ('pending', 'in_flight', 'acked')
                 UNION ALL
                 SELECT payload_json, operation, id, 1 AS source FROM sync_inbox
                 WHERE entity_type = ? AND entity_sync_id = ? AND row_version = ?
             )
             WHERE operation <> 'delete'
             ORDER BY source ASC, id DESC LIMIT 1",
            [
                entity_type.into(),
                entity_sync_id.into(),
                row_version.into(),
                before_id.into(),
                entity_type.into(),
                entity_sync_id.into(),
                row_version.into(),
            ],
        ))
        .await?;
    row.map(|row| {
        row.try_get("", "payload_json")
            .map_err(|e| AppError::SyncError(format!("sync signing base version: {e}")))
    })
    .transpose()
}

/// The payload of the version a change was built on (`base_row_version`), the one the server compares
/// it with; [`previous_payload`] when that version is not known here.
async fn base_payload(
    conn: &impl ConnectionTrait,
    entity_type: &str,
    entity_sync_id: &str,
    base_row_version: Option<i64>,
    before_id: i64,
) -> AppResult<Option<String>> {
    if let Some(base) = base_row_version {
        if let Some(payload) = version_payload(conn, entity_type, entity_sync_id, base, before_id).await? {
            return Ok(Some(payload));
        }
    }
    previous_payload(conn, entity_type, entity_sync_id, before_id).await
}

/// The columns [`PendingItem::read`] needs.
const PENDING_ITEM_COLUMNS: &str = "id, entity_type, entity_sync_id, operation, row_version, base_row_version, \
    payload_json, maker_user_sync_id, signatures_json";

struct PendingItem {
    id: i64,
    entity_type: String,
    entity_sync_id: String,
    operation: String,
    row_version: i64,
    base_row_version: Option<i64>,
    payload_json: String,
    maker: String,
    signatures: Vec<WireSignature>,
}

impl PendingItem {
    /// An item that has a maker, from its [`PENDING_ITEM_COLUMNS`].
    fn read(row: &sea_orm::QueryResult) -> AppResult<Self> {
        let read = |e: sea_orm::DbErr| AppError::SyncError(format!("sync_outbox signing: {e}"));
        let signatures_json: Option<String> = row.try_get("", "signatures_json").map_err(read)?;
        Ok(Self {
            id: row.try_get("", "id").map_err(read)?,
            entity_type: row.try_get("", "entity_type").map_err(read)?,
            entity_sync_id: row.try_get("", "entity_sync_id").map_err(read)?,
            operation: row.try_get("", "operation").map_err(read)?,
            row_version: row.try_get("", "row_version").map_err(read)?,
            base_row_version: row.try_get("", "base_row_version").map_err(read)?,
            payload_json: row.try_get("", "payload_json").map_err(read)?,
            maker: row.try_get("", "maker_user_sync_id").map_err(read)?,
            signatures: signatures_json
                .as_deref()
                .and_then(|s| serde_json::from_str(s).ok())
                .unwrap_or_default(),
        })
    }
}

fn sign_item(item: &PendingItem, tenant_id: &str, key: &UnlockedSigningKey) -> AppResult<WireSignature> {
    let signature = key.sign_change(&ChangeSigningInput {
        tenant_id,
        entity_type: &item.entity_type,
        entity_sync_id: &item.entity_sync_id,
        operation: &item.operation,
        row_version: item.row_version,
        base_row_version: item.base_row_version,
        payload_json: &item.payload_json,
        signer_user_sync_id: key.user_sync_id(),
        key_id: key.key_id(),
    })?;
    Ok(WireSignature {
        user_sync_id: key.user_sync_id().to_string(),
        key_id: key.key_id().to_string(),
        signature,
    })
}

/// The second signers an item waits for: those its changes since the version before it require. After
/// "take theirs" that version may be older than the one the change was made on: someone whom only
/// the server's version named is not asked for a signature the server does not require, and which
/// they could never give here.
async fn cosigners_to_wait_for(conn: &impl ConnectionTrait, item: &PendingItem) -> AppResult<Vec<String>> {
    let required =
        |previous: Option<&str>| required_cosigners(&item.entity_type, &item.payload_json, previous, &item.maker);
    let previous = previous_payload(conn, &item.entity_type, &item.entity_sync_id, item.id).await?;
    let mut waited_for = required(previous.as_deref());
    if !waited_for.is_empty() {
        let base = base_payload(
            conn,
            &item.entity_type,
            &item.entity_sync_id,
            item.base_row_version,
            item.id,
        )
        .await?;
        let by_the_server = required(base.as_deref());
        waited_for.retain(|named| by_the_server.contains(named));
    }
    Ok(waited_for)
}

/// The key among `held`, those of the item's maker, that signs it: the current one once enrolled, or one they
/// replaced by changing their password while the item comes no later than that change (the oldest
/// such key: the next one is enrolled only after the change). A replaced key signs even before it
/// is enrolled, so its signature is stored while the key is held; the item is sent only once it is.
async fn maker_key(
    conn: &impl ConnectionTrait,
    known: &mut HashMap<String, KeyStanding>,
    item: &PendingItem,
    held: Vec<std::sync::Arc<UnlockedSigningKey>>,
) -> AppResult<Option<std::sync::Arc<UnlockedSigningKey>>> {
    let mut chosen: Option<(KeyStanding, std::sync::Arc<UnlockedSigningKey>)> = None;
    for key in held {
        let standing = standing_of(conn, known, key.key_id()).await?;
        if standing.may_sign(item.id)
            && chosen
                .as_ref()
                .is_none_or(|(best, _)| standing.last_item < best.last_item)
        {
            chosen = Some((standing, key));
        }
    }
    Ok(chosen.filter(|(standing, _)| standing.signs()).map(|(_, key)| key))
}

/// Signs the unsent items this session can sign (maker first, then named second signers). A
/// maker's signature the server would refuse because their key was revoked since (an item held
/// back while the change went ahead) is dropped, and made again with their current key.
/// Returns how many items gained a signature.
pub async fn sign_pending_items(conn: &impl ConnectionTrait, tenant_id: &str) -> AppResult<i64> {
    let rows = conn
        .query_all(Statement::from_string(
            DatabaseBackend::Sqlite,
            format!(
                "SELECT {PENDING_ITEM_COLUMNS}, awaiting_signers_json
                 FROM sync_outbox
                 WHERE status = 'pending' AND maker_user_sync_id IS NOT NULL
                 ORDER BY id"
            ),
        ))
        .await?;
    let read = |e: sea_orm::DbErr| AppError::SyncError(format!("sync_outbox signing: {e}"));
    let mut signed_items = 0_i64;
    let mut known: HashMap<String, KeyStanding> = HashMap::new();
    for row in &rows {
        let item = PendingItem::read(row)?;
        let mut signatures = item.signatures.clone();
        let mut changed = false;
        let mut signed = false;
        let by_maker = |s: &WireSignature| s.user_sync_id == item.maker;

        if let Some(at) = signatures.iter().position(by_maker) {
            let standing = standing_of(conn, &mut known, &signatures[at].key_id).await?;
            if !standing.may_sign(item.id) {
                signatures.remove(at);
                changed = true;
            }
        }
        if !signatures.iter().any(by_maker) {
            if let Some(key) = maker_key(conn, &mut known, &item, signing_keys::held_keys(&item.maker)).await? {
                signatures.insert(0, sign_item(&item, tenant_id, &key)?);
                changed = true;
                signed = true;
            }
        }
        // Who else must still sign before the item may be sent (server rule 4, review F3): a
        // second person named by a set or changed author field, until their signature is there
        // and their key is enrolled with the server (a co-signature is stored when the action
        // commits, `cosign_committed`, possibly before the enrolment). Not when that key was revoked
        // since: they never sign the item again, so waiting would only hide the server's refusal,
        // which the sync centre shows. A delete names nobody. The maker too, when they signed with
        // a key they replaced before the server knew it.
        let mut awaiting: Vec<String> = Vec::new();
        if let Some(sig) = signatures.iter().find(|s| by_maker(s)) {
            if !standing_of(conn, &mut known, &sig.key_id).await?.enrolled {
                awaiting.push(item.maker.clone());
            }
        }
        if item.operation != "delete" {
            for named in cosigners_to_wait_for(conn, &item).await? {
                let ready = match signatures.iter().find(|s| s.user_sync_id == named) {
                    Some(sig) => standing_of(conn, &mut known, &sig.key_id).await?.enrolled,
                    None => false,
                };
                if !ready {
                    awaiting.push(named);
                }
            }
        }
        let awaiting_json = serde_json::to_string(&awaiting)?;
        let stored_awaiting: Option<String> = row.try_get("", "awaiting_signers_json").map_err(read)?;
        if changed || stored_awaiting.as_deref() != Some(awaiting_json.as_str()) {
            conn.execute(Statement::from_sql_and_values(
                DatabaseBackend::Sqlite,
                "UPDATE sync_outbox SET signatures_json = ?, awaiting_signers_json = ?,
                        updated_at = strftime('%Y-%m-%dT%H:%M:%SZ','now')
                 WHERE id = ? AND status = 'pending'",
                [
                    if signatures.is_empty() {
                        None::<String>.into()
                    } else {
                        Some(serde_json::to_string(&signatures)?).into()
                    },
                    awaiting_json.into(),
                    item.id.into(),
                ],
            ))
            .await?;
        }
        if signed {
            signed_items += 1;
        }
    }
    Ok(signed_items)
}

// ── Password change of the signed-in user (design §6) ───────────────────────────────────────

/// In the transaction of the signed-in user's own password change, once it is written: stages the
/// change, makes `key` their current key on this PC, and signs with the key it replaces (still the
/// held one) everything up to that change. The signatures are stored with it, so the change can
/// reach the server even if the session ends right after; nothing later is ever signed with the
/// old key ([`key_standing`]).
///
/// The caller staged what came before the change first (`sync::capture::drain_capture_journal`),
/// so the change is last in the outbox. `carried`: the passwords of the replaced keys the server does
/// not know yet, without which the change could not be sent once the session ended
/// ([`restore_replaced_keys`]).
pub(crate) async fn replace_key_with_password(
    conn: &impl ConnectionTrait,
    user_id: i64,
    key: &UnlockedSigningKey,
    wrapped: &signing_keys::WrappedKey,
    new_password_hash: &str,
    carried: &signing_keys::CarriedPasswords,
) -> AppResult<()> {
    crate::sync::capture::drain_capture_journal(conn).await?;
    signing_keys::replace_local_key(conn, user_id, key, wrapped, new_password_hash, carried).await?;
    // Not activated: nothing can be sent or signed yet; signed later in the session (`maker_key`).
    if let Some(tenant_id) = crate::commands::product_license::get_activation_claim_tenant_id(conn).await? {
        sign_pending_items(conn, &tenant_id).await?;
    }
    Ok(())
}

// ── Co-signature of a committed action (review F2, review of 5feb40ade) ─────────────────────

/// The record a second signer's password was typed for, who made the change, and the author
/// field (payload key) the action names them in.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CosignGrant {
    pub entity_type: String,
    pub entity_sync_id: String,
    pub maker_user_sync_id: String,
    pub author_field: String,
}

/// Right after the action committed: stages its captured changes and signs, with the second
/// signer's key, exactly the items of that record by that maker staged after the password check
/// (`after_outbox_id`) whose set or changed author fields name the second signer. The signature is
/// stored at once (the key is then dropped), so the item no longer depends on the second signer
/// staying here; it is sent once their key is enrolled. Returns how many items were co-signed.
pub async fn cosign_committed(
    db: &DatabaseConnection,
    key: &UnlockedSigningKey,
    grant: &CosignGrant,
    after_outbox_id: i64,
    tenant_id: &str,
) -> AppResult<i64> {
    let txn = db.begin().await?;
    crate::sync::capture::drain_capture_journal(&txn).await?;
    let rows = txn
        .query_all(Statement::from_sql_and_values(
            DatabaseBackend::Sqlite,
            format!(
                "SELECT {PENDING_ITEM_COLUMNS}
                 FROM sync_outbox
                 WHERE status = 'pending' AND entity_type = ? AND entity_sync_id = ?
                   AND maker_user_sync_id = ? AND id > ?
                 ORDER BY id"
            ),
            [
                grant.entity_type.clone().into(),
                grant.entity_sync_id.clone().into(),
                grant.maker_user_sync_id.clone().into(),
                after_outbox_id.into(),
            ],
        ))
        .await?;
    let mut cosigned = 0_i64;
    for row in &rows {
        let item = PendingItem::read(row)?;
        if item.operation == "delete"
            || item.signatures.len() >= MAX_SIGNATURES
            || item.signatures.iter().any(|s| s.user_sync_id == key.user_sync_id())
        {
            continue;
        }
        let previous = base_payload(
            &txn,
            &item.entity_type,
            &item.entity_sync_id,
            item.base_row_version,
            item.id,
        )
        .await?;
        // Only an item where the action's author field names them, and no other changed author
        // field does: an earlier change of the same record (still in the capture journal when
        // the password was typed, so staged with this one) naming them elsewhere is not theirs
        // to vouch for (review of 31c3820f8, LOW 3).
        let theirs: Vec<String> =
            required_cosigner_fields(&item.entity_type, &item.payload_json, previous.as_deref(), &item.maker)
                .into_iter()
                .filter(|(_, named)| named == key.user_sync_id())
                .map(|(field, _)| field)
                .collect();
        if theirs.is_empty() || theirs.iter().any(|field| *field != grant.author_field) {
            continue;
        }
        let mut signatures = item.signatures.clone();
        signatures.push(sign_item(&item, tenant_id, key)?);
        txn.execute(Statement::from_sql_and_values(
            DatabaseBackend::Sqlite,
            "UPDATE sync_outbox SET signatures_json = ?, awaiting_signers_json = NULL,
                    updated_at = strftime('%Y-%m-%dT%H:%M:%SZ','now')
             WHERE id = ? AND status = 'pending'",
            [serde_json::to_string(&signatures)?.into(), item.id.into()],
        ))
        .await?;
        cosigned += 1;
    }
    txn.commit().await?;
    Ok(cosigned)
}

// ── Session end (review F1) ─────────────────────────────────────────────────────────────────

/// What an ending session may still sign: its keys, taken from it, and the plant it was opened for.
///
/// Taken before the session is cleared, which wipes them (`SessionManager::clear_session`). From then on
/// nothing else signs with them, and they are wiped when this is dropped, whatever happened.
pub struct LastWork {
    keys: SessionKeys,
    tenant_id: String,
}

impl LastWork {
    /// The keys of the session open in `manager`. `None` when there is none.
    pub fn take_from(manager: &SessionManager) -> Option<Self> {
        let session = manager.current.as_ref()?;
        Some(Self::take(&session.user.tenant_id))
    }

    pub(crate) fn take(tenant_id: &str) -> Self {
        Self {
            keys: signing_keys::take_session_keys(),
            tenant_id: tenant_id.to_string(),
        }
    }
}

/// How long the end of a session may sign for. What is left (a PC that worked for months before its
/// user's key was enrolled) waits for that user's next sign-in here. Shorter than what closing the app
/// allows (`commands::auth::sign_work_before_exit`): what was signed is then stored.
const LAST_WORK_BUDGET: std::time::Duration = std::time::Duration::from_secs(2);

/// Signs, oldest first, the unsent items their maker did not sign yet, with that maker's own keys of
/// this session and by the rule of every push ([`maker_key`]): nothing with a key the server does not
/// know, nor past the point where it revokes it. Nothing for another plant than the session's.
///
/// Who else must sign is judged at the next push, as for every item ([`sign_pending_items`]), which also
/// drops a signature whose key the server revoked meanwhile. The outbox is read only for a key that
/// can sign, and only the items to sign are loaded. Returns how many were signed.
pub(super) async fn sign_last_work(
    conn: &impl ConnectionTrait,
    work: &LastWork,
    budget: std::time::Duration,
) -> AppResult<i64> {
    if work.keys.is_empty() {
        return Ok(0);
    }
    let tenant_id = crate::commands::product_license::get_activation_claim_tenant_id(conn).await?;
    if tenant_id.as_deref() != Some(work.tenant_id.as_str()) {
        return Ok(0);
    }
    let read = |e: sea_orm::DbErr| AppError::SyncError(format!("sync_outbox last signing: {e}"));
    let started = std::time::Instant::now();
    let mut known: HashMap<String, KeyStanding> = HashMap::new();
    let mut signed = 0_i64;
    for maker in work.keys.users() {
        let mut last_item = KeyStanding::NO_ITEM;
        for key in work.keys.of(maker) {
            let standing = standing_of(conn, &mut known, key.key_id()).await?;
            if standing.signs() {
                last_item = last_item.max(standing.last_item);
            }
        }
        if last_item == KeyStanding::NO_ITEM {
            continue;
        }
        let unsigned = conn
            .query_all(Statement::from_sql_and_values(
                DatabaseBackend::Sqlite,
                "SELECT o.id FROM sync_outbox o
                 WHERE o.status = 'pending' AND o.maker_user_sync_id = ? AND o.id <= ?
                   AND NOT EXISTS (
                       SELECT 1 FROM json_each(COALESCE(o.signatures_json, '[]')) s
                       WHERE json_extract(s.value, '$.user_sync_id') = o.maker_user_sync_id)
                 ORDER BY o.id",
                [maker.into(), last_item.into()],
            ))
            .await?;
        for (done, row) in unsigned.iter().enumerate() {
            if started.elapsed() >= budget {
                tracing::warn!(
                    left = unsigned.len() - done,
                    "sync signing: too much to sign at the session's end; the rest waits for the next sign-in"
                );
                return Ok(signed);
            }
            let id: i64 = row.try_get("", "id").map_err(read)?;
            let Some(row) = conn
                .query_one(Statement::from_sql_and_values(
                    DatabaseBackend::Sqlite,
                    format!("SELECT {PENDING_ITEM_COLUMNS} FROM sync_outbox WHERE id = ?"),
                    [id.into()],
                ))
                .await?
            else {
                continue;
            };
            let item = PendingItem::read(&row)?;
            let Some(key) = maker_key(conn, &mut known, &item, work.keys.of(maker)).await? else {
                continue;
            };
            let mut signatures = item.signatures.clone();
            signatures.insert(0, sign_item(&item, &work.tenant_id, &key)?);
            conn.execute(Statement::from_sql_and_values(
                DatabaseBackend::Sqlite,
                "UPDATE sync_outbox SET signatures_json = ?, awaiting_signers_json = NULL,
                        updated_at = strftime('%Y-%m-%dT%H:%M:%SZ','now')
                 WHERE id = ? AND status = 'pending'",
                [serde_json::to_string(&signatures)?.into(), id.into()],
            ))
            .await?;
            signed += 1;
        }
    }
    Ok(signed)
}

/// Stages what the open session did so far and signs it, the session going on with its keys: before
/// the app stops (closing, an update installing). The capture actor stays too: what is still saved
/// afterwards is captured as theirs.
pub async fn sign_open_session(db: &DatabaseConnection, tenant_id: &str) -> AppResult<i64> {
    let work = LastWork {
        keys: signing_keys::session_keys(),
        tenant_id: tenant_id.to_string(),
    };
    if work.keys.is_empty() {
        return Ok(0);
    }
    let txn = db.begin().await?;
    crate::sync::capture::drain_capture_journal(&txn).await?;
    let signed = sign_last_work(&txn, &work, LAST_WORK_BUDGET).await?;
    txn.commit().await?;
    Ok(signed)
}

/// Ends per-user signing for a session that ended, however it ended: every held key and typed co-signer
/// password is released, what was captured is staged as its maker's, and the capture actor is cleared so
/// nobody is the maker of later changes. Even if clearing the actor fails, it is inert once the session
/// row is revoked or past its expiry (`sync::capture::LIVE_CAPTURE_ACTOR_SQL`).
///
/// `last_work`: what the session did and has not signed yet is signed in the same transaction, so
/// nothing is captured in between and the PC's only connection is waited for once. A failure there is
/// logged and changes nothing else: those changes wait for the user's next sign-in here. `None` when the
/// session never was theirs to work in (a sign-in that failed) or ends for another plant (activation
/// or tenant reset, stale tenant claim).
pub async fn end_signing_session(db: &DatabaseConnection, last_work: Option<LastWork>) -> AppResult<()> {
    signing_keys::release_session_keys();
    crate::auth::second_signer::release_pending_enrolments();
    let txn = db.begin().await?;
    crate::sync::capture::drain_capture_journal(&txn).await?;
    if let Some(work) = last_work {
        // No savepoint: each signature is whole by itself, those made before a failure are kept.
        match sign_last_work(&txn, &work, LAST_WORK_BUDGET).await {
            Ok(signed) => tracing::debug!(signed, "sync signing: last work of the session signed"),
            Err(e) => tracing::error!(error = %e, "sync signing: last work of the session not signed"),
        }
    }
    crate::sync::capture::record_capture_actor(&txn, None).await?;
    txn.commit().await?;
    Ok(())
}

/// [`end_signing_session`] for paths that must not fail on it (the session is already ended).
pub async fn end_signing_session_logged(db: &DatabaseConnection, last_work: Option<LastWork>, context: &'static str) {
    if let Err(e) = end_signing_session(db, last_work).await {
        tracing::error!(error = %e, context, "sync signing: capture actor not cleared at session end");
    }
}

// ── Enrolment (design §4) ────────────────────────────────────────────────────────────────

/// What the server answered to an enrolment.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EnrolOutcome {
    Enrolled,
    /// Wrong password, inactive account, seeded admin with its default password, or bad proof.
    Refused,
    /// Too many failed attempts on this PC: try again later.
    Locked,
    /// The PC is not activated or the server cannot be reached: try again later.
    Unavailable,
}

const ENROL_PATH: &str = "/api/v1/sync/user-keys/enrol";

/// Enrols `key` with the sync server, proving the password of its user. The password is sent over
/// TLS only for this check (the server never stores it, design §4 / KNOWN_LIMITS).
pub async fn enrol_key(db: &DatabaseConnection, key: &UnlockedSigningKey, password: &str) -> AppResult<EnrolOutcome> {
    let Some(claim) = crate::commands::product_license::get_activation_claim_record(db).await? else {
        return Ok(EnrolOutcome::Unavailable);
    };
    let Some(token) = crate::commands::product_license::sync_activation_bearer_token(db).await? else {
        return Ok(EnrolOutcome::Unavailable);
    };
    let proof = key.sign(&signing_keys::enrol_proof_message(
        &claim.tenant_id,
        key.user_sync_id(),
        key.key_id(),
        &claim.machine_fingerprint,
    ))?;
    // Serialised straight from borrowed fields: the request body is the only copy of the password
    // made here (no intermediate JSON value). That body is handed to the HTTP client, which owns
    // and frees it (review F8; it cannot be wiped from here).
    #[derive(serde::Serialize)]
    struct EnrolBody<'a> {
        user_sync_id: &'a str,
        public_key: String,
        password: &'a str,
        proof_signature: String,
    }
    let body = serde_json::to_string(&EnrolBody {
        user_sync_id: key.user_sync_id(),
        public_key: key.public_key_b64(),
        password,
        proof_signature: base64::engine::general_purpose::STANDARD.encode(proof),
    })?;
    let client = crate::sync::transport::client::ControlPlaneClient::new(
        env!("MAINTAFOX_CONTROL_PLANE_API_BASE_URL"),
        crate::sync::transport::SyncTiming::production().timeouts,
    )
    .map_err(|e| AppError::SyncError(format!("sync client: {e}")))?;
    let outcome = match client.post_json_raw(ENROL_PATH, Some(&token), body).await {
        Ok((status, _)) if (200..300).contains(&status) => EnrolOutcome::Enrolled,
        // The same key enrolled by an earlier attempt whose answer was lost.
        Ok((409, text)) if text.contains("key_already_enrolled") => EnrolOutcome::Enrolled,
        Ok((403, _)) => EnrolOutcome::Refused,
        Ok((429, _)) => EnrolOutcome::Locked,
        Ok((status, _)) => {
            tracing::warn!(status, "sync signing: enrolment answered unexpectedly");
            EnrolOutcome::Unavailable
        }
        Err(e) => {
            tracing::warn!(error = %e.message(), "sync signing: enrolment not reached");
            EnrolOutcome::Unavailable
        }
    };
    if outcome == EnrolOutcome::Enrolled {
        signing_keys::mark_enrolled(db, key.key_id()).await?;
    }
    Ok(outcome)
}

/// How long an enrolment is tried, at most, after the password was typed: while the user's own
/// account, or the change of their password, has not reached the server, or the server cannot
/// answer ([`enrol_when_account_reaches_server`]).
const ENROL_RETRY_WINDOW: std::time::Duration = std::time::Duration::from_secs(30 * 60);
/// How often that wait looks at the account's sync state (the sync worker pushes every minute).
const ENROL_RETRY_POLL: std::time::Duration = std::time::Duration::from_secs(15);
/// How long an enrolment leaves the server alone after "too many failed attempts" (the server
/// counts them over 15 minutes, and does not count what it refuses to look at).
const ENROL_LOCKED_PAUSE: std::time::Duration = std::time::Duration::from_secs(2 * 60);

/// Where this PC's user account stands with the sync server, for the enrolment of a key.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum OwnAccountUpload {
    /// The server has not accepted the change that gave the account the key's password (the account
    /// itself when it is new): it is still to be sent, or waits for a person's decision.
    PasswordUnsent,
    /// A change that left the account disabled is still to be sent, whether or not the account was
    /// enabled again since: the server revokes every key it knows when it judges it.
    DisableUnsent,
    /// Another change of the account waits to be sent; the server has the key's password.
    OtherChangeUnsent,
    /// Nothing of the account waits: sent, or received from the server.
    Settled,
}

/// The password a version of an account carries, as a key is bound to it.
fn password_in(payload_json: Option<&str>) -> Option<String> {
    let payload = serde_json::from_str::<Value>(payload_json?).ok()?;
    payload
        .get("password_hash")
        .and_then(Value::as_str)
        .map(signing_keys::password_hash_digest)
}

/// The password of the version this change of an account was made on: the change brings the password
/// it carries when it is not the same. `None` for a new account.
async fn password_before(
    conn: &impl ConnectionTrait,
    user_sync_id: &str,
    item: &AccountItem,
) -> AppResult<Option<String>> {
    let base = base_payload(conn, "user_accounts", user_sync_id, item.base_row_version, item.id).await?;
    Ok(password_in(base.as_deref()))
}

/// `password_hash_digest`: the password the key to enrol is bound to. What counts is the change
/// that brings that password: the one that carries it while the version it was made on does not. A
/// later change of the account (its profile) carries it too, but waits for this very key. So does a
/// change that brings the password back over the server's version ("keep mine") when the user made it
/// and no key of theirs signed it. The sync centre refuses that choice to the user themselves
/// (`sync::queries::ensure_own_account_not_stranded`), since the server takes no key for a password it
/// does not hold; should such a change be there all the same, it is the last one the key signs
/// ([`key_standing`]).
pub(crate) async fn own_account_upload(
    conn: &impl ConnectionTrait,
    user_sync_id: &str,
    password_hash_digest: &str,
) -> AppResult<OwnAccountUpload> {
    // Captured but not staged yet: staging sends the row as it is now. A row that could not be
    // staged is tried again at each push, so it counts as well.
    let captured = conn
        .query_one(Statement::from_sql_and_values(
            DatabaseBackend::Sqlite,
            "SELECT (SELECT u.password_hash FROM user_accounts u
                     WHERE u.entity_sync_id = j.entity_sync_id) AS password_hash
             FROM sync_capture_journal j
             WHERE j.entity_type = 'user_accounts' AND j.entity_sync_id = ? LIMIT 1",
            [user_sync_id.into()],
        ))
        .await?;
    // Read after the capture: a change staged in between is in one or the other.
    let items = account_items(conn, user_sync_id).await?;
    let mut waiting = captured.is_some();
    if let Some(row) = captured {
        let hash: Option<String> = row
            .try_get("", "password_hash")
            .map_err(|e| AppError::SyncError(format!("own account capture: {e}")))?;
        if hash.is_some_and(|hash| signing_keys::password_hash_digest(&hash) == password_hash_digest) {
            // The version it will be staged on (`sync::queries::stage_outbox_item`).
            let base = match items.iter().rev().find(|item| item.is_unsent()) {
                Some(unsent) => Some(unsent.row_version),
                None => crate::sync::queries::synced_row_version(conn, "user_accounts", user_sync_id)
                    .await?
                    .map(|(version, _)| version),
            };
            let last = base_payload(conn, "user_accounts", user_sync_id, base, i64::MAX).await?;
            if password_in(last.as_deref()).as_deref() != Some(password_hash_digest) {
                return Ok(OwnAccountUpload::PasswordUnsent);
            }
        }
    }
    for item in items.iter().rev().filter(|item| item.carries(password_hash_digest)) {
        waiting |= item.is_unsent();
        if password_before(conn, user_sync_id, item).await?.as_deref() == Some(password_hash_digest) {
            continue;
        }
        // The latest change that brought it: an earlier one, refused, was made again by it.
        if item.status != "acked" && !(item.is_unsent() && item.awaits_owner) {
            return Ok(OwnAccountUpload::PasswordUnsent);
        }
        break;
    }
    if let Some(disable) = unsent_disable(&items) {
        // Unless an earlier change by the user themselves still needs the key: the disabling, a later
        // change of the same record, waits for it. The key is revoked right after, and replaced at
        // the next sign-in.
        let needed_before = items
            .iter()
            .any(|item| item.id < disable.id && item.status == "pending" && item.awaits_owner);
        if !needed_before {
            return Ok(OwnAccountUpload::DisableUnsent);
        }
    }
    Ok(if waiting {
        OwnAccountUpload::OtherChangeUnsent
    } else {
        OwnAccountUpload::Settled
    })
}

/// How long the enrolment is tried, and at which pace.
#[derive(Debug, Clone, Copy)]
pub(crate) struct EnrolWait {
    pub poll: std::time::Duration,
    pub locked_pause: std::time::Duration,
    pub window: std::time::Duration,
}

/// Enrols with `attempt`, never before the server accepted the password the key is bound to.
///
/// Enrolling earlier is worse than useless. The server usually refuses (it has another password, or
/// no account at all for the first administrator of a new plant) and counts the failure. When the
/// user kept or took back the same password it accepts, then revokes the new key with the others as
/// soon as the change arrives (each change of the stored hash is a password change, design §6),
/// while this PC still believes it enrolled. So no attempt is made while the change that brings the
/// password is unsent ([`OwnAccountUpload::PasswordUnsent`]), whoever made it and whenever the
/// password was typed; nor while a change that disabled the account is unsent
/// ([`OwnAccountUpload::DisableUnsent`]), for the same reason. Any other unsent change of the
/// account is not waited for: it needs this key. The disabling is not waited for either when it
/// waits for this key itself, behind a change of the account the user made and has not signed yet: the
/// key is enrolled for that change, revoked by the server when it judges the disabling, and replaced
/// at the next sign-in ([`key_is_spent`]). Nor is a password the user brought back themselves without
/// signing it, a choice the sync centre refuses them ([`own_account_upload`]).
///
/// From then on, until the session ends (`still_held`) or `window` passes:
/// - no answer from the server: tried again at each look, since everything the user changed waits
///   for this key, and the change of their password for the key it replaces;
/// - too many failed attempts: tried again after a pause;
/// - refused: final, except once more when another change of the account was still unsent (an
///   account reactivated on this PC).
pub(crate) async fn enrol_when_account_reaches_server<F, Fut>(
    conn: &impl ConnectionTrait,
    user_sync_id: &str,
    password_hash_digest: &str,
    mut attempt: F,
    still_held: impl Fn() -> bool,
    wait: EnrolWait,
) -> AppResult<EnrolOutcome>
where
    F: FnMut() -> Fut,
    Fut: std::future::Future<Output = AppResult<EnrolOutcome>>,
{
    let started = std::time::Instant::now();
    let mut not_before = started;
    let mut refused = false;
    let mut last = EnrolOutcome::Unavailable;
    loop {
        // Read before the attempt: an exchange may acknowledge the account between the server's
        // refusal and the next look, which must still retry (review note on 402c6935).
        let upload = own_account_upload(conn, user_sync_id, password_hash_digest).await?;
        let ready = match upload {
            OwnAccountUpload::PasswordUnsent | OwnAccountUpload::DisableUnsent => false,
            OwnAccountUpload::OtherChangeUnsent => !refused,
            OwnAccountUpload::Settled => true,
        };
        if ready && std::time::Instant::now() >= not_before {
            last = attempt().await?;
            match last {
                EnrolOutcome::Enrolled => return Ok(last),
                EnrolOutcome::Refused if upload == OwnAccountUpload::Settled => return Ok(last),
                EnrolOutcome::Refused => refused = true,
                EnrolOutcome::Locked => not_before = std::time::Instant::now() + wait.locked_pause,
                EnrolOutcome::Unavailable => {}
            }
        }
        // Looked at before the pause too: the password is not kept for a key nobody holds.
        if !still_held() {
            return Ok(last);
        }
        tokio::time::sleep(wait.poll).await;
        if !still_held() || started.elapsed() >= wait.window {
            return Ok(last);
        }
    }
}

/// Whether the server knows the key, and the password it is bound to.
async fn enrolment_state(conn: &impl ConnectionTrait, key_id: &str) -> AppResult<Option<(bool, String)>> {
    let read = |e: sea_orm::DbErr| AppError::SyncError(format!("signing key enrolment: {e}"));
    let row = conn
        .query_one(Statement::from_sql_and_values(
            DatabaseBackend::Sqlite,
            "SELECT enrolled_at IS NOT NULL AS enrolled, password_hash_digest
             FROM user_signing_keys_local WHERE key_id = ?",
            [key_id.into()],
        ))
        .await?;
    let Some(row) = row else {
        return Ok(None);
    };
    let enrolled = row.try_get::<i64>("", "enrolled").map_err(read)? != 0;
    let password_hash_digest: String = row.try_get("", "password_hash_digest").map_err(read)?;
    Ok(Some((enrolled, password_hash_digest)))
}

/// Enrols the key in the background when it is not enrolled yet (never delays the action that
/// unlocked it), once the server has the password it is bound to and answers
/// ([`enrol_when_account_reaches_server`]): the password copy is held by this task until then, the
/// session ends, or [`ENROL_RETRY_WINDOW`] passes (the session already holds the user's unwrapped
/// signing key for as long). The password copy is wiped when done. A key replaced by a password
/// change keeps its running enrolment: the change waits for it. A second signer's key is not held
/// by the session: its enrolment is tried once.
pub fn spawn_enrolment_if_needed(db: DatabaseConnection, key: std::sync::Arc<UnlockedSigningKey>, password: String) {
    tauri::async_runtime::spawn(async move {
        let mut password = password;
        match enrolment_state(&db, key.key_id()).await {
            Ok(Some((true, _))) => {}
            Ok(Some((false, password_hash_digest))) => {
                let still_held = || {
                    signing_keys::held_keys(key.user_sync_id())
                        .iter()
                        .any(|held| held.key_id() == key.key_id())
                };
                let outcome = enrol_when_account_reaches_server(
                    &db,
                    key.user_sync_id(),
                    &password_hash_digest,
                    || enrol_key(&db, &key, &password),
                    still_held,
                    EnrolWait {
                        poll: ENROL_RETRY_POLL,
                        locked_pause: ENROL_LOCKED_PAUSE,
                        window: ENROL_RETRY_WINDOW,
                    },
                )
                .await;
                match outcome {
                    Ok(outcome) => tracing::info!(?outcome, key_id = %key.key_id(), "sync signing: enrolment"),
                    Err(e) => tracing::warn!(error = %e, "sync signing: enrolment failed"),
                }
            }
            Ok(None) => tracing::warn!(key_id = %key.key_id(), "sync signing: key not stored on this PC"),
            Err(e) => tracing::warn!(error = %e, "sync signing: enrolment state unreadable"),
        }
        wipe_string(&mut password);
    });
}

/// At sign-in, with the password just proved: holds again the keys the user replaced in earlier sessions
/// and that the server does not know yet, each returned with its own password, oldest first. This is
/// where their last session stood: each key signs up to the change that replaced it
/// ([`key_standing`]) and is enrolled once the server has its password
/// ([`enrol_when_account_reaches_server`]), so the changes leave one after the other.
pub(crate) async fn restore_replaced_keys(
    conn: &impl ConnectionTrait,
    user_id: i64,
    user_sync_id: &str,
    password: &str,
) -> AppResult<Vec<(std::sync::Arc<UnlockedSigningKey>, signing_keys::TypedPassword)>> {
    let mut restored = Vec::new();
    for (row, replaced) in signing_keys::carried_passwords(conn, user_id, password).await? {
        match signing_keys::unwrap_key(
            replaced.as_str(),
            user_sync_id,
            &row.key_id,
            &row.public_key,
            &row.wrapped,
        ) {
            Ok(key) => match signing_keys::hold_restored_key(key) {
                Some(key) => restored.push((key, replaced)),
                None => break, // signed out meanwhile
            },
            Err(e) => tracing::warn!(key_id = %row.key_id, error = %e, "sync signing: replaced key not restored"),
        }
    }
    Ok(restored)
}

/// [`restore_replaced_keys`] and their enrolments, in the background: opening them takes a moment, at
/// each sign-in as long as the server is not reached, and nothing the user does waits for it.
pub fn spawn_replaced_key_enrolments(db: DatabaseConnection, user_id: i64, user_sync_id: String, password: &str) {
    let password = signing_keys::TypedPassword::new(password);
    let task = async move {
        match restore_replaced_keys(&db, user_id, &user_sync_id, password.as_str()).await {
            Ok(restored) => {
                for (key, replaced) in restored {
                    spawn_enrolment_if_needed(db.clone(), key, replaced.as_str().to_string());
                }
            }
            Err(e) => tracing::warn!(error = %e, "sync signing: replaced keys not restored"),
        }
    };
    #[cfg(not(test))]
    tauri::async_runtime::spawn(task);
    // On the test's own thread, where its held keys are (`signing_keys`: per thread in tests).
    #[cfg(test)]
    tokio::spawn(task);
}

pub(crate) fn wipe_string(s: &mut String) {
    // SAFETY: zero bytes are valid UTF-8, so the string stays valid while it is overwritten.
    for b in unsafe { s.as_bytes_mut() } {
        // SAFETY: `b` is a valid, exclusive reference into the string's buffer.
        unsafe { std::ptr::write_volatile(b, 0) };
    }
    s.clear();
}
