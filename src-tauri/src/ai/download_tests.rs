use super::*;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

fn test_client() -> reqwest::Client {
    crate::ai::download::install_tls_provider();
    reqwest::Client::builder().no_proxy().build().unwrap()
}

/// A tiny HTTP server on 127.0.0.1: serves `body`, honours `Range: bytes=N-` when `ranges` is set,
/// and stops after `cut` bytes of the first response when `cut` is set (a dropped connection).
async fn serve(body: Vec<u8>, ranges: bool, cut: Option<usize>) -> String {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move {
        let mut first = true;
        loop {
            let Ok((mut sock, _)) = listener.accept().await else {
                return;
            };
            let mut req = vec![0u8; 4096];
            let n = sock.read(&mut req).await.unwrap_or(0);
            let req = String::from_utf8_lossy(&req[..n]).to_lowercase();
            let start = req
                .lines()
                .find_map(|l| l.strip_prefix("range: bytes="))
                .and_then(|r| {
                    r.trim_end_matches('-')
                        .trim()
                        .trim_end_matches('-')
                        .parse::<usize>()
                        .ok()
                })
                .filter(|_| ranges)
                .unwrap_or(0);
            let slice = &body[start..];
            let head = if start > 0 {
                format!(
                    "HTTP/1.1 206 Partial Content\r\nContent-Length: {}\r\nContent-Range: bytes {}-{}/{}\r\nConnection: close\r\n\r\n",
                    slice.len(),
                    start,
                    body.len() - 1,
                    body.len()
                )
            } else {
                format!(
                    "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    slice.len()
                )
            };
            let _ = sock.write_all(head.as_bytes()).await;
            let send = match (first, cut) {
                (true, Some(c)) => &slice[..c.min(slice.len())],
                _ => slice,
            };
            first = false;
            let _ = sock.write_all(send).await;
            let _ = sock.shutdown().await;
        }
    });
    format!("http://{addr}/model.gguf")
}

fn sha(data: &[u8]) -> String {
    format!("{:x}", Sha256::digest(data))
}

fn body() -> Vec<u8> {
    (0..300_000u32).map(|i| (i % 251) as u8).collect()
}

#[tokio::test]
async fn downloads_and_verifies() {
    let data = body();
    let url = serve(data.clone(), true, None).await;
    let dir = tempfile::tempdir().unwrap();
    let (part, dest) = (dir.path().join("m.part"), dir.path().join("m.gguf"));
    let mut events = vec![];
    let client = test_client();
    download_verified(
        &client,
        &url,
        data.len() as u64,
        &sha(&data),
        &part,
        &dest,
        &CancellationToken::new(),
        |e| events.push(e),
    )
    .await
    .unwrap();
    assert_eq!(std::fs::read(&dest).unwrap(), data);
    assert!(!part.exists());
    assert_eq!(events.last(), Some(&TransferEvent::Done));
    assert!(events.contains(&TransferEvent::Verifying));
}

#[tokio::test]
async fn wrong_checksum_deletes_the_file() {
    let data = body();
    let url = serve(data.clone(), true, None).await;
    let dir = tempfile::tempdir().unwrap();
    let (part, dest) = (dir.path().join("m.part"), dir.path().join("m.gguf"));
    let err = download_verified(
        &test_client(),
        &url,
        data.len() as u64,
        &sha(b"something else"),
        &part,
        &dest,
        &CancellationToken::new(),
        |_| {},
    )
    .await
    .unwrap_err();
    assert_eq!(err.code(), "AI_MODEL_CHECKSUM_MISMATCH");
    assert!(!part.exists() && !dest.exists());
}

#[tokio::test]
async fn interrupted_download_resumes_with_range() {
    let data = body();
    let url = serve(data.clone(), true, Some(100_000)).await;
    let dir = tempfile::tempdir().unwrap();
    let (part, dest) = (dir.path().join("m.part"), dir.path().join("m.gguf"));
    let client = test_client();
    let (size, digest) = (data.len() as u64, sha(&data));
    let first = download_verified(
        &client,
        &url,
        size,
        &digest,
        &part,
        &dest,
        &CancellationToken::new(),
        |_| {},
    )
    .await;
    assert_eq!(first.unwrap_err().code(), "AI_DOWNLOAD_NETWORK");
    // The server cuts after 100 000 bytes; under load the client may have read a little less.
    let kept = std::fs::metadata(&part).unwrap().len();
    assert!(kept > 0 && kept <= 100_000, "kept {kept} bytes for the resume");
    download_verified(
        &client,
        &url,
        size,
        &digest,
        &part,
        &dest,
        &CancellationToken::new(),
        |_| {},
    )
    .await
    .unwrap();
    assert_eq!(std::fs::read(&dest).unwrap(), data);
}

#[tokio::test]
async fn server_without_ranges_restarts_from_zero() {
    let data = body();
    let url = serve(data.clone(), false, None).await;
    let dir = tempfile::tempdir().unwrap();
    let (part, dest) = (dir.path().join("m.part"), dir.path().join("m.gguf"));
    std::fs::write(&part, &data[..5_000]).unwrap();
    download_verified(
        &test_client(),
        &url,
        data.len() as u64,
        &sha(&data),
        &part,
        &dest,
        &CancellationToken::new(),
        |_| {},
    )
    .await
    .unwrap();
    assert_eq!(std::fs::read(&dest).unwrap(), data);
}

#[tokio::test]
async fn cancel_keeps_nothing_final() {
    let data = body();
    let url = serve(data.clone(), true, None).await;
    let dir = tempfile::tempdir().unwrap();
    let (part, dest) = (dir.path().join("m.part"), dir.path().join("m.gguf"));
    let cancel = CancellationToken::new();
    cancel.cancel();
    let err = download_verified(
        &test_client(),
        &url,
        data.len() as u64,
        &sha(&data),
        &part,
        &dest,
        &cancel,
        |_| {},
    )
    .await
    .unwrap_err();
    assert_eq!(err, TransferError::Cancelled);
    assert!(!dest.exists());
}

#[tokio::test]
async fn import_checks_size_and_hash() {
    let data = body();
    let dir = tempfile::tempdir().unwrap();
    let src = dir.path().join("usb.gguf");
    std::fs::write(&src, &data).unwrap();
    let (part, dest) = (dir.path().join("m.part"), dir.path().join("m.gguf"));
    let wrong = import_verified(
        &src,
        data.len() as u64 + 1,
        &sha(&data),
        &part,
        &dest,
        &CancellationToken::new(),
        |_| {},
    )
    .await
    .unwrap_err();
    assert_eq!(wrong.code(), "AI_MODEL_CHECKSUM_MISMATCH");
    let bad_hash = import_verified(
        &src,
        data.len() as u64,
        &sha(b"x"),
        &part,
        &dest,
        &CancellationToken::new(),
        |_| {},
    )
    .await
    .unwrap_err();
    assert_eq!(bad_hash.code(), "AI_MODEL_CHECKSUM_MISMATCH");
    assert!(!part.exists() && !dest.exists());
    import_verified(
        &src,
        data.len() as u64,
        &sha(&data),
        &part,
        &dest,
        &CancellationToken::new(),
        |_| {},
    )
    .await
    .unwrap();
    assert_eq!(std::fs::read(&dest).unwrap(), data);
}
