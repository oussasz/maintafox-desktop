//! One question to the control API, asked because a person waits for the answer: can this device
//! reach its server now? It reads only; nothing is stored and no licence state changes (the worker
//! alone acts on what the server says of the activation).

use sea_orm::DatabaseConnection;
use serde::Serialize;

use super::client::{ClientTimeouts, ControlPlaneClient, TransportError};
use super::worker::{
    names_own_organisation, SyncAccess, SyncAccessProvider, BLOCKER_NOT_ACTIVATED, BLOCKER_NOT_LICENSED,
    BLOCKER_OFFLINE_GRACE_EXPIRED, TENANT_STATUS_PATH,
};
use crate::errors::{AppError, AppResult};

/// Shorter than the worker's: someone looks at the screen meanwhile.
pub const REACH_TIMEOUTS: ClientTimeouts = ClientTimeouts {
    connect: std::time::Duration::from_secs(10),
    request: std::time::Duration::from_secs(20),
    media_transfer: std::time::Duration::from_secs(20),
};

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum ServerReach {
    /// The server answered and knows this device's organisation.
    Reachable,
    /// No connection, or it broke before the answer.
    Offline,
    /// Something answered, but not as the server does when it accepts this device.
    ServerError,
    /// Nothing can be sent until this is settled (the worker's `BLOCKER_*` codes).
    Blocked { reason: String },
}

fn blocked(reason: &str) -> ServerReach {
    ServerReach::Blocked {
        reason: reason.to_string(),
    }
}

/// Asks the server at `base_url` whether it accepts this device's activation.
pub async fn ask_server(
    db: &DatabaseConnection,
    access: &dyn SyncAccessProvider,
    base_url: &str,
    timeouts: ClientTimeouts,
) -> AppResult<ServerReach> {
    let token = match access.access(db).await? {
        SyncAccess::Granted { token } => token,
        SyncAccess::NotLicensed => return Ok(blocked(BLOCKER_NOT_LICENSED)),
        SyncAccess::NotActivated => return Ok(blocked(BLOCKER_NOT_ACTIVATED)),
        SyncAccess::OfflineGraceExpired => return Ok(blocked(BLOCKER_OFFLINE_GRACE_EXPIRED)),
    };
    let client =
        ControlPlaneClient::new(base_url, timeouts).map_err(|e| AppError::SyncError(format!("sync client: {e}")))?;
    Ok(match client.get_json_raw(TENANT_STATUS_PATH, Some(&token)).await {
        // A 2xx that does not name the organisation is not the server's (a Wi-Fi sign-in page).
        Ok((status, body)) if (200..300).contains(&status) => {
            if names_own_organisation(db, &body).await?.is_some() {
                ServerReach::Reachable
            } else {
                ServerReach::ServerError
            }
        }
        Ok((status, _)) => {
            tracing::warn!(status, "the server did not accept this device's question");
            ServerReach::ServerError
        }
        Err(e @ (TransportError::Offline(_) | TransportError::Interrupted(_))) => {
            tracing::info!(error = %e.message(), "the server was not reached");
            ServerReach::Offline
        }
        Err(e) => {
            tracing::warn!(error = %e.message(), "the server answered unexpectedly");
            ServerReach::ServerError
        }
    })
}
