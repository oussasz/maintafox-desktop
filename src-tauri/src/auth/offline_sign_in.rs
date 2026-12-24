//! Sign-in without a network: the one rule, and the clock it is held to.
//!
//! The licence says how long a device may stay without contact with the licence server
//! (`offline_grace_hours`, set per customer by the vendor and signed in the entitlement envelope).
//! Without a network, a person signs in when all of this holds:
//!
//! 1. they already signed in on this device with a network, and the device is not revoked for them
//!    (`trusted_devices`, PRD 6.1);
//! 2. the licence is in force: stored as usable, its signed envelope active, its end date not reached;
//! 3. the last contact with the licence server is not older than the licence's period: the signed
//!    one, or the claim's when it is shorter, and never more than `device::MAX_OFFLINE_GRACE_HOURS`.
//!    No signed period, no offline sign-in;
//! 4. the clock did not go back before the last contact nor the last use of the app.
//!
//! A machine activation contract (`activation`), when one exists, can only add a refusal. Nothing
//! here lengthens the period: only a contact with the licence server starts it again.

use chrono::{DateTime, Duration, Utc};
use sea_orm::{ConnectionTrait, DatabaseConnection, DbBackend, Statement};
use serde::{Deserialize, Serialize};

use crate::auth::device::MAX_OFFLINE_GRACE_HOURS;
use crate::commands::product_license::{offline_licence, ProductLicenseActivationStatus};
use crate::entitlements::queries::signed_offline_terms;
use crate::errors::AppResult;

/// How far behind the last recorded instant the clock may be read without being refused: a clock set
/// right by the system. It gives no extra time, the period being counted from the latest instant known.
const CLOCK_TOLERANCE_MINUTES: i64 = 5;

/// The last use of the app since the last contact with the licence server ([`LastUse`]), on this
/// device only (`system_config` never syncs).
const LAST_USE_KEY: &str = "offline_sign_in.last_use";

/// Why a sign-in without a network is refused. The screens translate it from its code.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OfflineRefusal {
    /// This person never signed in on this device with a network.
    FirstSignIn,
    /// The device is revoked for this person, or its machine activation is.
    DeviceRefused,
    /// No licence, or none whose signed offline period can be read, was confirmed here yet.
    LicenceUnconfirmed,
    LicenceRevoked,
    LicenceExpired,
    /// The licence server refused this licence for another reason (device limit, forced update...).
    LicenceRefused,
    /// No contact with the licence server for longer than the licence allows.
    PeriodEnded,
    /// The clock reads earlier than the last contact or the last use.
    ClockBack,
}

impl OfflineRefusal {
    pub const fn code(self) -> &'static str {
        match self {
            Self::FirstSignIn => "OFFLINE_FIRST_SIGN_IN",
            Self::DeviceRefused => "OFFLINE_DEVICE_REFUSED",
            Self::LicenceUnconfirmed => "OFFLINE_LICENCE_UNCONFIRMED",
            Self::LicenceRevoked => "OFFLINE_LICENCE_REVOKED",
            Self::LicenceExpired => "OFFLINE_LICENCE_EXPIRED",
            Self::LicenceRefused => "OFFLINE_LICENCE_REFUSED",
            Self::PeriodEnded => "OFFLINE_PERIOD_ENDED",
            Self::ClockBack => "OFFLINE_CLOCK_BACK",
        }
    }

    /// The sentence kept with the code for support; the screens show their own text.
    const fn sentence(self) -> &'static str {
        match self {
            Self::FirstSignIn => "la première connexion sur cet appareil nécessite le réseau.",
            Self::DeviceRefused => "cet appareil n'est plus autorisé sans réseau.",
            Self::LicenceUnconfirmed => "la licence n'a pas encore été confirmée sur cet appareil.",
            Self::LicenceRevoked => "la licence est révoquée ou suspendue.",
            Self::LicenceExpired => "la licence est arrivée à son terme.",
            Self::LicenceRefused => "le serveur de licences a refusé cette licence.",
            Self::PeriodEnded => "la durée hors ligne prévue par la licence est dépassée.",
            Self::ClockBack => "l'horloge de l'appareil est revenue en arrière.",
        }
    }
}

impl std::fmt::Display for OfflineRefusal {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}: {}", self.code(), self.sentence())
    }
}

/// An offline sign-in the rule accepts, and until when it does without a new contact.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct OfflineAccess {
    pub until: DateTime<Utc>,
}

/// The latest instant the app was used at since the contact `contact_at`. A new contact makes it
/// void: a clock that was once ahead does not shut the device out after the server was reached.
#[derive(Serialize, Deserialize)]
struct LastUse {
    contact_at: String,
    used_at: String,
}

fn instant(value: &str) -> Option<DateTime<Utc>> {
    DateTime::parse_from_rfc3339(value)
        .ok()
        .map(|instant| instant.with_timezone(&Utc))
}

async fn last_use_since(db: &DatabaseConnection, contact_at: &str) -> AppResult<Option<DateTime<Utc>>> {
    let Some(row) = db
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "SELECT value FROM system_config WHERE key = ?",
            [LAST_USE_KEY.into()],
        ))
        .await?
    else {
        return Ok(None);
    };
    let stored: String = row.try_get("", "value")?;
    let Ok(last_use) = serde_json::from_str::<LastUse>(&stored) else {
        tracing::warn!("offline_sign_in::last use unreadable, counted from the last contact");
        return Ok(None);
    };
    Ok((last_use.contact_at == contact_at)
        .then(|| instant(&last_use.used_at))
        .flatten())
}

/// Records that the app is used at `now`: at every sign-in without a network, accepted or not, and
/// while a session is used (`touch_session`). The instant recorded only moves forward until the next
/// contact with the licence server, so a clock set back later is seen.
pub async fn record_use(db: &DatabaseConnection, now: DateTime<Utc>) -> AppResult<()> {
    let Some(contact_at) = offline_licence(db).await?.and_then(|licence| licence.last_contact) else {
        return Ok(());
    };
    let used_at = last_use_since(db, &contact_at).await?.map_or(now, |last| last.max(now));
    let value = serde_json::to_string(&LastUse {
        contact_at,
        used_at: used_at.to_rfc3339(),
    })?;
    db.execute(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        "INSERT INTO system_config (key, value, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
        [LAST_USE_KEY.into(), value.into(), now.to_rfc3339().into()],
    ))
    .await?;
    Ok(())
}

/// Whether `user_id` may sign in on the device `fingerprint` at `now` without a network (the rule of
/// this module). Reads only; an error is a refusal for the caller too.
pub async fn check(
    db: &DatabaseConnection,
    user_id: i32,
    fingerprint: &str,
    now: DateTime<Utc>,
) -> AppResult<Result<OfflineAccess, OfflineRefusal>> {
    match crate::auth::device::get_device_trust(db, user_id, fingerprint).await? {
        None => return Ok(Err(OfflineRefusal::FirstSignIn)),
        Some(trust) if trust.is_revoked => return Ok(Err(OfflineRefusal::DeviceRefused)),
        Some(_) => {}
    }

    let Some(licence) = offline_licence(db).await? else {
        return Ok(Err(OfflineRefusal::LicenceUnconfirmed));
    };
    match licence.status {
        ProductLicenseActivationStatus::Active | ProductLicenseActivationStatus::DegradedApiUnavailable => {}
        ProductLicenseActivationStatus::Uninitialized | ProductLicenseActivationStatus::PendingOnlineValidation => {
            return Ok(Err(OfflineRefusal::LicenceUnconfirmed));
        }
        ProductLicenseActivationStatus::DeniedRevoked => return Ok(Err(OfflineRefusal::LicenceRevoked)),
        ProductLicenseActivationStatus::DeniedExpired => return Ok(Err(OfflineRefusal::LicenceExpired)),
        ProductLicenseActivationStatus::DeniedOfflineGraceExpired => return Ok(Err(OfflineRefusal::PeriodEnded)),
        ProductLicenseActivationStatus::DeniedSlotLimit
        | ProductLicenseActivationStatus::DeniedForceUpdateRequired
        | ProductLicenseActivationStatus::DeniedInvalid => return Ok(Err(OfflineRefusal::LicenceRefused)),
    }
    let Some(signed) = signed_offline_terms(db).await? else {
        return Ok(Err(OfflineRefusal::LicenceUnconfirmed));
    };
    match signed.state.as_str() {
        "active" => {}
        "suspended" | "revoked" => return Ok(Err(OfflineRefusal::LicenceRevoked)),
        _ => return Ok(Err(OfflineRefusal::LicenceExpired)),
    }

    // The latest instant known here: a clock set back never gives time back.
    let Some((contact_at, contact)) = licence
        .last_contact
        .as_deref()
        .and_then(|at| instant(at).map(|contact| (at, contact)))
    else {
        return Ok(Err(OfflineRefusal::LicenceUnconfirmed));
    };
    let last_known = last_use_since(db, contact_at)
        .await?
        .map_or(contact, |used| used.max(contact));
    let latest = now.max(last_known);

    let ends_at = licence
        .expires_at
        .map_or(signed.valid_until, |expiry| expiry.min(signed.valid_until));
    if latest >= ends_at {
        return Ok(Err(OfflineRefusal::LicenceExpired));
    }
    let period = licence
        .period
        .map_or(signed.period, |period| period.min(signed.period))
        .min(Duration::hours(MAX_OFFLINE_GRACE_HOURS));
    let Some(period_end) = contact.checked_add_signed(period) else {
        return Ok(Err(OfflineRefusal::LicenceUnconfirmed));
    };
    if latest > period_end {
        return Ok(Err(OfflineRefusal::PeriodEnded));
    }
    if now + Duration::minutes(CLOCK_TOLERANCE_MINUTES) < last_known {
        return Ok(Err(OfflineRefusal::ClockBack));
    }
    if crate::activation::queries::contract_refuses_offline(db, latest).await? {
        return Ok(Err(OfflineRefusal::DeviceRefused));
    }
    Ok(Ok(OfflineAccess {
        until: period_end.min(ends_at),
    }))
}

/// Tests: gives this device, already activated, the signed licence of a real one: `hours` of offline
/// period, last contact at `last_contact`, end date `ends_at` (none: an open-ended licence).
#[cfg(test)]
pub(crate) async fn licence_in_force_for_tests(
    db: &DatabaseConnection,
    hours: u32,
    last_contact: DateTime<Utc>,
    ends_at: Option<DateTime<Utc>>,
) {
    signed_licence_for_tests(db, "active", hours, last_contact, ends_at).await;
}

/// Tests: [`licence_in_force_for_tests`] with the signed `state` of the licence.
#[cfg(test)]
pub(crate) async fn signed_licence_for_tests(
    db: &DatabaseConnection,
    state: &str,
    hours: u32,
    last_contact: DateTime<Utc>,
    ends_at: Option<DateTime<Utc>>,
) {
    use crate::entitlements::domain::{EntitlementEnvelopeInput, ENTITLEMENT_SIGNATURE_ALG};
    let issued_at = Utc::now();
    let envelope = crate::entitlements::test_support::sign_with_test_key(EntitlementEnvelopeInput {
        envelope_id: format!("env-offline-{}", uuid::Uuid::new_v4()),
        previous_envelope_id: None,
        lineage_version: 1,
        issuer: String::new(),
        key_id: String::new(),
        signature_alg: ENTITLEMENT_SIGNATURE_ALG.into(),
        tier: "standard".into(),
        state: state.into(),
        channel: "stable".into(),
        machine_slots: 1,
        feature_flags_json: "{}".into(),
        capabilities_json: "{}".into(),
        policy_json: "{}".into(),
        issued_at: issued_at.to_rfc3339(),
        valid_from: issued_at.to_rfc3339(),
        // As the control plane writes them (`resolveEnvelopeValidity`).
        valid_until: ends_at.map_or_else(|| "2099-01-01T00:00:00.000Z".to_string(), |end| end.to_rfc3339()),
        offline_grace_until: (ends_at.unwrap_or(issued_at) + Duration::hours(i64::from(hours))).to_rfc3339(),
        signature: String::new(),
    });
    crate::license::security::ensure_default_licensing_trust_keys(db)
        .await
        .expect("trust keys");
    crate::entitlements::queries::apply_entitlement_envelope(db, envelope)
        .await
        .expect("signed licence");
    crate::commands::product_license::set_licence_contact_for_tests(db, hours, &last_contact.to_rfc3339())
        .await
        .expect("last contact");
}

#[cfg(test)]
#[path = "offline_sign_in_tests.rs"]
mod tests;
