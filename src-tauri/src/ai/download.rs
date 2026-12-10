//! Model download and import with SHA-256 verification (ADR-006).
//!
//! The file is written to `<name>.part`, hashed as it arrives, and renamed to its final name only
//! when its size and SHA-256 match the pinned values. An interrupted download resumes from the
//! `.part` file (HTTP `Range`); a file that does not match is deleted.

use std::path::Path;
use std::time::{Duration, Instant};

use serde::Serialize;
use sha2::{Digest, Sha256};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio_util::sync::CancellationToken;

/// Progress sent to the Settings screen.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum TransferEvent {
    #[serde(rename_all = "camelCase")]
    Progress {
        received: u64,
        total: u64,
    },
    Verifying,
    Done,
}

#[derive(Debug, PartialEq)]
pub enum TransferError {
    /// The network failed; the `.part` file is kept so the next try resumes.
    Network(String),
    /// The server or the file gave a different size or SHA-256: the file was deleted.
    Mismatch(String),
    Cancelled,
    Disk(String),
}

impl TransferError {
    pub fn code(&self) -> &'static str {
        match self {
            TransferError::Network(_) => "AI_DOWNLOAD_NETWORK",
            TransferError::Mismatch(_) => "AI_MODEL_CHECKSUM_MISMATCH",
            TransferError::Cancelled => "AI_DOWNLOAD_CANCELLED",
            TransferError::Disk(_) => "AI_DOWNLOAD_DISK",
        }
    }
    pub fn detail(&self) -> String {
        match self {
            TransferError::Network(m) | TransferError::Mismatch(m) | TransferError::Disk(m) => m.clone(),
            TransferError::Cancelled => "cancelled".into(),
        }
    }
}

fn disk(e: std::io::Error) -> TransferError {
    TransferError::Disk(e.to_string())
}

/// Sends a progress event at most every 250 ms (and always the last one).
struct Throttle {
    last: Option<Instant>,
}

impl Throttle {
    fn due(&mut self) -> bool {
        let now = Instant::now();
        match self.last {
            Some(t) if now.duration_since(t) < Duration::from_millis(250) => false,
            _ => {
                self.last = Some(now);
                true
            }
        }
    }
}

/// Hashes what is already in `part` (resume) and returns its length.
async fn hash_existing(part: &Path, hasher: &mut Sha256, cancel: &CancellationToken) -> Result<u64, TransferError> {
    let mut file = match tokio::fs::File::open(part).await {
        Ok(f) => f,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(0),
        Err(e) => return Err(disk(e)),
    };
    let mut buf = vec![0u8; 1 << 20];
    let mut total = 0u64;
    loop {
        if cancel.is_cancelled() {
            return Err(TransferError::Cancelled);
        }
        let n = file.read(&mut buf).await.map_err(disk)?;
        if n == 0 {
            return Ok(total);
        }
        hasher.update(&buf[..n]);
        total += n as u64;
    }
}

async fn finish(
    part: &Path,
    dest: &Path,
    received: u64,
    expected_size: u64,
    hasher: Sha256,
    expected_sha256: &str,
    progress: &mut impl FnMut(TransferEvent),
) -> Result<(), TransferError> {
    progress(TransferEvent::Verifying);
    if received != expected_size {
        let _ = tokio::fs::remove_file(part).await;
        return Err(TransferError::Mismatch(format!(
            "received {received} bytes, expected {expected_size}"
        )));
    }
    let actual = format!("{:x}", hasher.finalize());
    if actual != expected_sha256 {
        let _ = tokio::fs::remove_file(part).await;
        return Err(TransferError::Mismatch(format!(
            "SHA-256 {actual}, expected {expected_sha256}"
        )));
    }
    tokio::fs::rename(part, dest).await.map_err(disk)?;
    progress(TransferEvent::Done);
    Ok(())
}

/// Downloads `url` to `dest` through `part`, resuming a previous `part` when the server allows it.
#[allow(clippy::too_many_arguments)]
pub async fn download_verified(
    client: &reqwest::Client,
    url: &str,
    expected_size: u64,
    expected_sha256: &str,
    part: &Path,
    dest: &Path,
    cancel: &CancellationToken,
    mut progress: impl FnMut(TransferEvent),
) -> Result<(), TransferError> {
    if let Some(dir) = part.parent() {
        tokio::fs::create_dir_all(dir).await.map_err(disk)?;
    }
    let mut hasher = Sha256::new();
    let mut received = hash_existing(part, &mut hasher, cancel).await?;
    if received > expected_size {
        tokio::fs::remove_file(part).await.map_err(disk)?;
        hasher = Sha256::new();
        received = 0;
    }
    if received == expected_size {
        return finish(
            part,
            dest,
            received,
            expected_size,
            hasher,
            expected_sha256,
            &mut progress,
        )
        .await;
    }

    let mut request = client.get(url);
    if received > 0 {
        request = request.header(reqwest::header::RANGE, format!("bytes={received}-"));
    }
    let mut response = tokio::select! {
        r = request.send() => r.map_err(|e| TransferError::Network(e.to_string()))?,
        _ = cancel.cancelled() => return Err(TransferError::Cancelled),
    };
    let status = response.status();
    let append = if received > 0 && status == reqwest::StatusCode::PARTIAL_CONTENT {
        true
    } else if status.is_success() {
        // The server ignored the range (or there was nothing to resume): start again.
        hasher = Sha256::new();
        received = 0;
        false
    } else {
        return Err(TransferError::Network(format!("HTTP {status}")));
    };
    let mut file = if append {
        tokio::fs::OpenOptions::new()
            .append(true)
            .open(part)
            .await
            .map_err(disk)?
    } else {
        tokio::fs::File::create(part).await.map_err(disk)?
    };

    let mut throttle = Throttle { last: None };
    progress(TransferEvent::Progress {
        received,
        total: expected_size,
    });
    loop {
        let chunk = tokio::select! {
            c = response.chunk() => c.map_err(|e| TransferError::Network(e.to_string()))?,
            _ = cancel.cancelled() => {
                let _ = file.flush().await;
                return Err(TransferError::Cancelled);
            }
        };
        let Some(chunk) = chunk else { break };
        received += chunk.len() as u64;
        if received > expected_size {
            drop(file);
            let _ = tokio::fs::remove_file(part).await;
            return Err(TransferError::Mismatch(format!(
                "the server sent more than the expected {expected_size} bytes"
            )));
        }
        hasher.update(&chunk);
        file.write_all(&chunk).await.map_err(disk)?;
        if throttle.due() {
            progress(TransferEvent::Progress {
                received,
                total: expected_size,
            });
        }
    }
    file.flush().await.map_err(disk)?;
    file.sync_all().await.map_err(disk)?;
    drop(file);
    progress(TransferEvent::Progress {
        received,
        total: expected_size,
    });
    if received < expected_size {
        // The connection ended early: keep the part for a resume.
        return Err(TransferError::Network(format!(
            "connection closed after {received} of {expected_size} bytes"
        )));
    }
    finish(
        part,
        dest,
        received,
        expected_size,
        hasher,
        expected_sha256,
        &mut progress,
    )
    .await
}

/// Copies a model file the administrator picked (USB key, shared folder) and keeps it only if it
/// matches the pinned size and SHA-256.
pub async fn import_verified(
    source: &Path,
    expected_size: u64,
    expected_sha256: &str,
    part: &Path,
    dest: &Path,
    cancel: &CancellationToken,
    mut progress: impl FnMut(TransferEvent),
) -> Result<(), TransferError> {
    let len = tokio::fs::metadata(source).await.map_err(disk)?.len();
    if len != expected_size {
        return Err(TransferError::Mismatch(format!(
            "the file has {len} bytes, expected {expected_size}"
        )));
    }
    if let Some(dir) = part.parent() {
        tokio::fs::create_dir_all(dir).await.map_err(disk)?;
    }
    let mut input = tokio::fs::File::open(source).await.map_err(disk)?;
    let mut output = tokio::fs::File::create(part).await.map_err(disk)?;
    let mut hasher = Sha256::new();
    let mut buf = vec![0u8; 1 << 20];
    let mut received = 0u64;
    let mut throttle = Throttle { last: None };
    loop {
        if cancel.is_cancelled() {
            drop(output);
            let _ = tokio::fs::remove_file(part).await;
            return Err(TransferError::Cancelled);
        }
        let n = input.read(&mut buf).await.map_err(disk)?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
        output.write_all(&buf[..n]).await.map_err(disk)?;
        received += n as u64;
        if throttle.due() {
            progress(TransferEvent::Progress {
                received,
                total: expected_size,
            });
        }
    }
    output.flush().await.map_err(disk)?;
    output.sync_all().await.map_err(disk)?;
    drop(output);
    finish(
        part,
        dest,
        received,
        expected_size,
        hasher,
        expected_sha256,
        &mut progress,
    )
    .await
}

/// HTTP client for model downloads: no overall timeout (files of several GB), but a read timeout so
/// a dead connection fails and can be resumed.
/// reqwest is built without a default crypto provider (see sync/transport/client.rs): every
/// client of this module installs it first, or building the client panics.
pub fn install_tls_provider() {
    let _ = rustls::crypto::ring::default_provider().install_default();
}

pub fn http_client() -> Result<reqwest::Client, String> {
    install_tls_provider();
    reqwest::Client::builder()
        .user_agent(format!("Maintafox-Desktop/{}", env!("CARGO_PKG_VERSION")))
        .connect_timeout(Duration::from_secs(30))
        .read_timeout(Duration::from_secs(90))
        .build()
        .map_err(|e| e.to_string())
}

#[cfg(test)]
#[path = "download_tests.rs"]
mod tests;
