//! Sync worker against an in-process HTTP stub of the control API (protocol v2).
//!
//! The stub is a minimal HTTP/1.1 server on 127.0.0.1 (one request per connection). Nothing here
//! talks to a real server.

use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use sea_orm::{ConnectionTrait, DatabaseBackend, DatabaseConnection, Statement};
use serde_json::{json, Value};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio_util::sync::CancellationToken;

use super::client::ClientTimeouts;
use super::store;
use super::wire::ExchangeOutboxItem;
use super::worker::{
    pause_sync, resume_sync, CycleOutcome, SyncAccess, SyncAccessProvider, SyncCommand, SyncTiming, SyncWorker,
    SyncWorkerConfig, SyncWorkerHandle, SyncWorkerState, BLOCKER_ACTIVATION_REFUSED,
};
use crate::errors::AppResult;
use crate::sync::domain::{StageOutboxItemInput, SyncOutboxItem};
use crate::sync::plant_join::PlantJoinState;
use crate::sync::queries::{self, hash_payload, OUTBOX_MAX_DELIVERY_ATTEMPTS};

// ── Stub control API ────────────────────────────────────────────────────────────────────────

#[derive(Debug, Clone)]
struct Recorded {
    method: String,
    path: String,
    headers: Vec<(String, String)>,
    body: String,
}

impl Recorded {
    fn json(&self) -> Value {
        serde_json::from_str(&self.body).expect("request body is JSON")
    }
    fn header(&self, name: &str) -> Option<&str> {
        self.headers.iter().find(|(k, _)| k == name).map(|(_, v)| v.as_str())
    }
}

enum Reply {
    Json {
        status: u16,
        body: Value,
        headers: Vec<(&'static str, String)>,
    },
    /// Raw bytes (object storage answer to a presigned GET).
    Bytes { status: u16, body: Vec<u8> },
    /// Close the connection without answering (the server may have processed the request).
    Drop,
    /// `then`, sent once `until` fires: what the test does meanwhile happens with the request in flight.
    Held {
        until: tokio::sync::oneshot::Receiver<()>,
        then: Box<Reply>,
    },
}

fn ok(body: Value) -> Reply {
    Reply::Json {
        status: 200,
        body,
        headers: vec![],
    }
}

fn status(status: u16, body: Value) -> Reply {
    Reply::Json {
        status,
        body,
        headers: vec![],
    }
}

type Handler = Box<dyn FnMut(&Recorded) -> Reply + Send>;

struct StubState {
    handler: Mutex<Handler>,
    requests: Mutex<Vec<Recorded>>,
}

struct Stub {
    base_url: String,
    state: Arc<StubState>,
}

impl Stub {
    fn requests(&self) -> Vec<Recorded> {
        self.state.requests.lock().expect("requests").clone()
    }
    fn requests_to(&self, path: &str) -> Vec<Recorded> {
        self.requests().into_iter().filter(|r| r.path == path).collect()
    }
    fn set_handler(&self, handler: impl FnMut(&Recorded) -> Reply + Send + 'static) {
        *self.state.handler.lock().expect("handler") = Box::new(handler);
    }
}

fn find_header_end(buf: &[u8]) -> Option<usize> {
    buf.windows(4).position(|w| w == b"\r\n\r\n").map(|p| p + 4)
}

async fn serve_connection(mut socket: TcpStream, state: Arc<StubState>) {
    let mut buf = Vec::new();
    let mut chunk = [0_u8; 16 * 1024];
    let header_end = loop {
        match socket.read(&mut chunk).await {
            Ok(0) | Err(_) => return,
            Ok(n) => buf.extend_from_slice(&chunk[..n]),
        }
        if let Some(end) = find_header_end(&buf) {
            break end;
        }
    };
    let head = String::from_utf8_lossy(&buf[..header_end]).to_string();
    let mut lines = head.split("\r\n");
    let mut request_line = lines.next().unwrap_or_default().split(' ');
    let method = request_line.next().unwrap_or_default().to_string();
    let path = request_line.next().unwrap_or_default().to_string();
    let headers: Vec<(String, String)> = lines
        .filter_map(|l| l.split_once(':'))
        .map(|(k, v)| (k.trim().to_ascii_lowercase(), v.trim().to_string()))
        .collect();
    let length: usize = headers
        .iter()
        .find(|(k, _)| k == "content-length")
        .and_then(|(_, v)| v.parse().ok())
        .unwrap_or(0);
    while buf.len() < header_end + length {
        match socket.read(&mut chunk).await {
            Ok(0) | Err(_) => return,
            Ok(n) => buf.extend_from_slice(&chunk[..n]),
        }
    }
    let recorded = Recorded {
        method,
        path,
        headers,
        body: String::from_utf8_lossy(&buf[header_end..header_end + length]).to_string(),
    };
    let reply = {
        let mut handler = state.handler.lock().expect("handler");
        (handler)(&recorded)
    };
    state.requests.lock().expect("requests").push(recorded);
    let reply = match reply {
        Reply::Held { until, then } => {
            let _ = until.await;
            *then
        }
        other => other,
    };
    match reply {
        Reply::Held { .. } => unreachable!("an answer is held once"),
        Reply::Drop => {}
        Reply::Bytes { status, body } => {
            let head = format!(
                "HTTP/1.1 {status} STUB\r\nContent-Type: application/octet-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                body.len()
            );
            let _ = socket.write_all(head.as_bytes()).await;
            let _ = socket.write_all(&body).await;
            let _ = socket.shutdown().await;
        }
        Reply::Json { status, body, headers } => {
            let body = body.to_string();
            let mut response = format!(
                "HTTP/1.1 {status} STUB\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n",
                body.len()
            );
            for (k, v) in headers {
                response.push_str(&format!("{k}: {v}\r\n"));
            }
            response.push_str("\r\n");
            response.push_str(&body);
            let _ = socket.write_all(response.as_bytes()).await;
            let _ = socket.shutdown().await;
        }
    }
}

async fn start_stub_on(listener: TcpListener, handler: impl FnMut(&Recorded) -> Reply + Send + 'static) -> Stub {
    let base_url = format!("http://{}", listener.local_addr().expect("addr"));
    let state = Arc::new(StubState {
        handler: Mutex::new(Box::new(handler)),
        requests: Mutex::new(Vec::new()),
    });
    let accept_state = state.clone();
    tokio::spawn(async move {
        while let Ok((socket, _)) = listener.accept().await {
            tokio::spawn(serve_connection(socket, accept_state.clone()));
        }
    });
    Stub { base_url, state }
}

async fn start_stub(handler: impl FnMut(&Recorded) -> Reply + Send + 'static) -> Stub {
    start_stub_on(TcpListener::bind("127.0.0.1:0").await.expect("bind"), handler).await
}

// ── Answers shaped like the server's ──────────────────────────────────────────────────────

fn outbox_of(request: &Recorded) -> Vec<Value> {
    request.json()["outbox_batch"].as_array().cloned().unwrap_or_default()
}

fn acks_for(request: &Recorded, first_seq: i64) -> Vec<Value> {
    outbox_of(request)
        .iter()
        .enumerate()
        .map(|(i, item)| {
            json!({
                "idempotency_key": item["idempotency_key"],
                "entity_type": item["entity_type"],
                "entity_sync_id": item["entity_sync_id"],
                "operation": item["operation"],
                "row_version": item["row_version"],
                "server_seq": first_seq + i64::try_from(i).expect("index"),
                "duplicate": false,
            })
        })
        .collect()
}

fn inbound(entity_sync_id: &str, seq: i64) -> Value {
    let payload = json!({ "entity_sync_id": entity_sync_id, "label": "from server" }).to_string();
    json!({
        "server_seq": seq,
        "entity_type": "future_widgets",
        "entity_sync_id": entity_sync_id,
        "operation": "update",
        "row_version": 2,
        "payload_json": payload,
        "payload_hash": hash_payload(&payload),
        "owner_user_sync_id": null,
        "deleted": false,
    })
}

fn exchange_answer(checkpoint: &str, acks: Vec<Value>, inbound_items: Vec<Value>, has_more: bool) -> Value {
    json!({
        "protocol_version": "v2",
        "server_batch_id": format!("batch_{checkpoint}"),
        "checkpoint_token": checkpoint,
        "acknowledged_items": acks,
        "rejected_items": [],
        "conflict_items": [],
        "inbound_items": inbound_items,
        "has_more": has_more,
        "user_snapshot_required": [],
        "policy_metadata_json": null,
    })
}

fn snapshot_page(items: Vec<Value>, next_page_token: Option<&str>, checkpoint: Option<&str>) -> Value {
    json!({
        "protocol_version": "v2",
        "items": items,
        "has_more": next_page_token.is_some(),
        "next_page_token": next_page_token,
        "checkpoint_token": checkpoint,
    })
}

// ── Local fixtures ──────────────────────────────────────────────────────────────────────────

const TOKEN: &str = "activation-token-a";

struct FixedAccess(Mutex<String>);

impl FixedAccess {
    fn new(token: &str) -> Arc<Self> {
        Arc::new(Self(Mutex::new(token.to_string())))
    }
    fn set(&self, token: &str) {
        *self.0.lock().expect("token") = token.to_string();
    }
}

impl SyncAccessProvider for FixedAccess {
    fn access<'a>(
        &'a self,
        _db: &'a DatabaseConnection,
    ) -> std::pin::Pin<Box<dyn std::future::Future<Output = AppResult<SyncAccess>> + Send + 'a>> {
        let token = self.0.lock().expect("token").clone();
        Box::pin(async move { Ok(SyncAccess::Granted { token }) })
    }
}

fn test_timing() -> SyncTiming {
    SyncTiming {
        idle_interval: Duration::from_millis(50),
        retry_base: Duration::from_millis(20),
        retry_max: Duration::from_millis(200),
        blocked_recheck: Duration::from_millis(50),
        network_wake_min_spacing: Duration::from_millis(10),
        phone_refresh_recheck: Duration::from_secs(15 * 60),
        media_retry_base: Duration::from_millis(20),
        media_retry_max: Duration::from_millis(200),
        timeouts: ClientTimeouts {
            connect: Duration::from_secs(2),
            request: Duration::from_secs(5),
            media_transfer: Duration::from_secs(5),
        },
    }
}

fn media_root() -> PathBuf {
    let dir = std::env::temp_dir().join(format!("maintafox-sync-test-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).expect("media root");
    dir
}

async fn setup_db() -> DatabaseConnection {
    crate::db::test_db::migrated().await
}

fn make_worker(
    db: &DatabaseConnection,
    base_url: &str,
    access: Arc<FixedAccess>,
    timing: SyncTiming,
) -> (SyncWorker, SyncWorkerHandle) {
    let handle = SyncWorkerHandle::new();
    let worker = SyncWorker::new(
        db.clone(),
        handle.clone(),
        SyncWorkerConfig {
            api_base_url: base_url.to_string(),
            media_root: media_root(),
            timing,
        },
        access,
    )
    .expect("worker");
    (worker, handle)
}

async fn exec(db: &DatabaseConnection, sql: &str, values: Vec<sea_orm::Value>) {
    db.execute(Statement::from_sql_and_values(DatabaseBackend::Sqlite, sql, values))
        .await
        .expect("fixture statement");
}

async fn scalar<T: sea_orm::TryGetable>(db: &DatabaseConnection, sql: &str, values: Vec<sea_orm::Value>) -> T {
    db.query_one(Statement::from_sql_and_values(DatabaseBackend::Sqlite, sql, values))
        .await
        .expect("query")
        .expect("row")
        .try_get_by_index::<T>(0)
        .expect("value")
}

async fn stage_team(db: &DatabaseConnection, sync_id: &str) -> SyncOutboxItem {
    queries::stage_outbox_item(
        db,
        StageOutboxItemInput {
            entity_type: "teams".to_string(),
            entity_sync_id: sync_id.to_string(),
            operation: "create".to_string(),
            payload_json: json!({ "entity_sync_id": sync_id, "code": sync_id }).to_string(),
        },
    )
    .await
    .expect("stage outbox item")
}

/// A device that already has a v2 delta checkpoint (no bootstrap snapshot).
async fn seed_checkpoint(db: &DatabaseConnection, token: &str) {
    queries::apply_snapshot_page(db, "seed", &[], Some(token))
        .await
        .expect("seed checkpoint");
}

async fn checkpoint(db: &DatabaseConnection) -> Option<String> {
    scalar::<Option<String>>(db, "SELECT checkpoint_token FROM sync_checkpoint WHERE id = 1", vec![]).await
}

// ── Tests ───────────────────────────────────────────────────────────────────────────────────

#[tokio::test]
async fn bootstrap_then_push_and_pull() {
    let db = setup_db().await;
    let staged = stage_team(&db, "team-1").await;
    let stub = start_stub(|req| match req.path.as_str() {
        "/api/v1/sync/snapshot" => ok(snapshot_page(vec![inbound("w-0", 1)], None, Some("v2.cp0.sig"))),
        "/api/v1/sync/exchange" => ok(exchange_answer(
            "v2.cp1.sig",
            acks_for(req, 41),
            vec![inbound("w-1", 42)],
            false,
        )),
        _ => status(404, json!({ "error": "not_found" })),
    })
    .await;
    let (worker, handle) = make_worker(&db, &stub.base_url, FixedAccess::new(TOKEN), test_timing());

    let (outcome, wait) = worker.cycle_once().await;
    assert_eq!(outcome, CycleOutcome::Synced { more_work: false });
    assert_eq!(wait, test_timing().idle_interval);

    let requests = stub.requests();
    assert_eq!(
        requests.iter().map(|r| r.path.as_str()).collect::<Vec<_>>(),
        vec!["/api/v1/sync/snapshot", "/api/v1/sync/exchange"]
    );
    let snapshot = requests[0].json();
    assert_eq!(snapshot["protocol_version"], "v2");
    assert_eq!(snapshot["scope"], "all");
    assert_eq!(snapshot["page_token"], Value::Null);
    let exchange = &requests[1];
    assert_eq!(exchange.method, "POST");
    assert_eq!(exchange.header("authorization"), Some("Bearer activation-token-a"));
    let body = exchange.json();
    assert_eq!(body["protocol_version"], "v2");
    assert_eq!(body["device_class"], "desktop");
    assert_eq!(body["checkpoint_token"], "v2.cp0.sig");
    assert_eq!(body["current_user_sync_ids"], json!([]));
    assert!(body["idempotency_key"].as_str().is_some_and(|k| k.len() >= 8));
    let item = &body["outbox_batch"][0];
    assert_eq!(item["idempotency_key"], staged.idempotency_key.as_str());
    assert_eq!(item["row_version"], 1);
    assert!(
        item.as_object().expect("item").contains_key("base_row_version") && item["base_row_version"].is_null(),
        "base_row_version must be sent as an explicit null for a create"
    );

    let (status, seq, duplicate): (String, Option<i64>, i64) = (
        scalar(
            &db,
            "SELECT status FROM sync_outbox WHERE id = ?",
            vec![staged.id.into()],
        )
        .await,
        scalar(
            &db,
            "SELECT server_seq FROM sync_outbox WHERE id = ?",
            vec![staged.id.into()],
        )
        .await,
        scalar(
            &db,
            "SELECT ack_duplicate FROM sync_outbox WHERE id = ?",
            vec![staged.id.into()],
        )
        .await,
    );
    assert_eq!((status.as_str(), seq, duplicate), ("acked", Some(41), 0));
    let inbox: i64 = scalar(
        &db,
        "SELECT COUNT(*) FROM sync_inbox WHERE entity_sync_id IN ('w-0', 'w-1')",
        vec![],
    )
    .await;
    assert_eq!(inbox, 2, "snapshot row and delta row are both in the inbox");
    assert_eq!(checkpoint(&db).await.as_deref(), Some("v2.cp1.sig"));
    assert!(store::load_state(&db).await.expect("state").pending.is_none());

    let published = handle.status();
    assert_eq!(published.state, SyncWorkerState::Idle);
    assert!(published.last_success_at.is_some());
    assert_eq!(published.pending_outbox_count, 0);
}

#[tokio::test]
async fn has_more_pages_through_the_delta() {
    let db = setup_db().await;
    seed_checkpoint(&db, "v2.start").await;
    let stub = start_stub(|req| {
        let body = req.json();
        match body["checkpoint_token"].as_str() {
            Some("v2.start") => ok(exchange_answer("v2.p1", vec![], vec![inbound("w-a", 1)], true)),
            Some("v2.p1") => ok(exchange_answer("v2.p2", vec![], vec![inbound("w-b", 2)], false)),
            other => status(400, json!({ "error": "unexpected", "message": format!("{other:?}") })),
        }
    })
    .await;
    let (worker, _) = make_worker(&db, &stub.base_url, FixedAccess::new(TOKEN), test_timing());

    let (outcome, _) = worker.cycle_once().await;
    assert_eq!(outcome, CycleOutcome::Synced { more_work: false });
    assert_eq!(stub.requests_to("/api/v1/sync/exchange").len(), 2);
    assert!(stub.requests_to("/api/v1/sync/snapshot").is_empty());
    assert_eq!(checkpoint(&db).await.as_deref(), Some("v2.p2"));
    let inbox: i64 = scalar(
        &db,
        "SELECT COUNT(*) FROM sync_inbox WHERE entity_type = 'future_widgets'",
        vec![],
    )
    .await;
    assert_eq!(inbox, 2);
}

#[tokio::test]
async fn lost_answer_is_resent_with_the_same_key_and_body_after_a_restart() {
    let db = setup_db().await;
    seed_checkpoint(&db, "v2.start").await;
    let staged = stage_team(&db, "team-1").await;
    // The server processes the request but the answer never arrives.
    let stub = start_stub(|_| Reply::Drop).await;
    {
        let (worker, _) = make_worker(&db, &stub.base_url, FixedAccess::new(TOKEN), test_timing());
        let (outcome, _) = worker.cycle_once().await;
        assert!(matches!(outcome, CycleOutcome::Retry { .. }), "{outcome:?}");
    } // the app stops ("crash")
    let stored = store::load_state(&db)
        .await
        .expect("state")
        .pending
        .expect("request kept for a resend");

    stub.set_handler(|req| {
        let mut acks = acks_for(req, 7);
        for ack in &mut acks {
            ack["duplicate"] = json!(true);
        }
        ok(exchange_answer("v2.after", acks, vec![], false))
    });
    let (worker, _) = make_worker(&db, &stub.base_url, FixedAccess::new(TOKEN), test_timing());
    let (outcome, _) = worker.cycle_once().await;
    assert_eq!(outcome, CycleOutcome::Synced { more_work: false });

    let exchanges = stub.requests_to("/api/v1/sync/exchange");
    assert_eq!(exchanges.len(), 2);
    assert_eq!(exchanges[0].body, exchanges[1].body, "same body byte for byte");
    assert_eq!(exchanges[1].body, stored.body);
    assert_eq!(exchanges[1].json()["idempotency_key"], stored.idempotency_key.as_str());
    let (status, attempts, duplicate): (String, i64, i64) = (
        scalar(
            &db,
            "SELECT status FROM sync_outbox WHERE id = ?",
            vec![staged.id.into()],
        )
        .await,
        scalar(
            &db,
            "SELECT attempt_count FROM sync_outbox WHERE id = ?",
            vec![staged.id.into()],
        )
        .await,
        scalar(
            &db,
            "SELECT ack_duplicate FROM sync_outbox WHERE id = ?",
            vec![staged.id.into()],
        )
        .await,
    );
    assert_eq!((status.as_str(), attempts, duplicate), ("acked", 2, 1));
}

#[tokio::test]
async fn idempotency_key_reused_is_surfaced_and_rebuilt_with_a_new_key() {
    let db = setup_db().await;
    seed_checkpoint(&db, "v2.start").await;
    let staged = stage_team(&db, "team-1").await;
    let stub = start_stub(|_| {
        status(
            409,
            json!({ "error": "idempotency_key_reused", "message": "different body" }),
        )
    })
    .await;
    let (worker, handle) = make_worker(&db, &stub.base_url, FixedAccess::new(TOKEN), test_timing());

    let (outcome, _) = worker.cycle_once().await;
    let CycleOutcome::Failed { error } = outcome else {
        panic!("expected a failure, got {outcome:?}");
    };
    assert_eq!(error.code, "idempotency_key_reused");
    assert_eq!(handle.status().state, SyncWorkerState::Error);
    assert_eq!(
        handle.status().last_error.map(|e| e.code).as_deref(),
        Some("idempotency_key_reused")
    );
    assert!(store::load_state(&db).await.expect("state").pending.is_none());
    let attempts: i64 = scalar(
        &db,
        "SELECT attempt_count FROM sync_outbox WHERE id = ?",
        vec![staged.id.into()],
    )
    .await;
    assert_eq!(attempts, 0, "a refused key is not a delivery attempt");

    stub.set_handler(|req| ok(exchange_answer("v2.after", acks_for(req, 1), vec![], false)));
    let (outcome, _) = worker.cycle_once().await;
    assert_eq!(outcome, CycleOutcome::Synced { more_work: false });
    let exchanges = stub.requests_to("/api/v1/sync/exchange");
    assert_eq!(exchanges.len(), 2, "one request per cycle: never retried blindly");
    assert_ne!(
        exchanges[0].json()["idempotency_key"],
        exchanges[1].json()["idempotency_key"]
    );
}

#[tokio::test]
async fn refused_checkpoint_bootstraps_with_a_paged_snapshot() {
    let db = setup_db().await;
    seed_checkpoint(&db, "v2.stale").await;
    let stub = start_stub(|req| match (req.path.as_str(), req.json()) {
        ("/api/v1/sync/exchange", body) if body["checkpoint_token"] == "v2.stale" => status(
            400,
            json!({ "error": "invalid_checkpoint_token", "message": "issued to another device" }),
        ),
        ("/api/v1/sync/exchange", body) if body["checkpoint_token"] == "v2.fresh" => {
            ok(exchange_answer("v2.after", vec![], vec![], false))
        }
        ("/api/v1/sync/snapshot", body) if body["page_token"].is_null() => {
            ok(snapshot_page(vec![inbound("w-x", 1)], Some("page-2"), None))
        }
        ("/api/v1/sync/snapshot", body) if body["page_token"] == "page-2" => {
            ok(snapshot_page(vec![inbound("w-y", 2)], None, Some("v2.fresh")))
        }
        _ => status(400, json!({ "error": "unexpected" })),
    })
    .await;
    let (worker, _) = make_worker(&db, &stub.base_url, FixedAccess::new(TOKEN), test_timing());

    let (outcome, _) = worker.cycle_once().await;
    assert_eq!(outcome, CycleOutcome::Synced { more_work: false });
    let paths: Vec<String> = stub.requests().iter().map(|r| r.path.clone()).collect();
    assert_eq!(
        paths,
        vec![
            "/api/v1/sync/exchange",
            "/api/v1/sync/snapshot",
            "/api/v1/sync/snapshot",
            "/api/v1/sync/exchange"
        ]
    );
    assert_eq!(checkpoint(&db).await.as_deref(), Some("v2.after"));
    let inbox: i64 = scalar(
        &db,
        "SELECT COUNT(*) FROM sync_inbox WHERE entity_sync_id IN ('w-x', 'w-y')",
        vec![],
    )
    .await;
    assert_eq!(inbox, 2);
}

#[tokio::test]
async fn conflict_items_are_recorded_for_a_person() {
    let db = setup_db().await;
    seed_checkpoint(&db, "v2.start").await;
    let staged = stage_team(&db, "team-1").await;
    let stub = start_stub(|req| {
        let item = &outbox_of(req)[0];
        let mut answer = exchange_answer("v2.after", vec![], vec![], false);
        answer["conflict_items"] = json!([{
            "idempotency_key": item["idempotency_key"],
            "entity_type": "teams",
            "entity_sync_id": "team-1",
            "local_row_version": 1,
            "local_base_row_version": null,
            "server_row_version": 3,
            "server_operation": "update",
            "server_payload_json": "{\"entity_sync_id\":\"team-1\",\"code\":\"SERVER\"}",
            "server_payload_hash": null,
            "server_owner_user_sync_id": null,
            "server_deleted": false,
        }]);
        ok(answer)
    })
    .await;
    let (worker, handle) = make_worker(&db, &stub.base_url, FixedAccess::new(TOKEN), test_timing());

    let (outcome, _) = worker.cycle_once().await;
    assert_eq!(outcome, CycleOutcome::Synced { more_work: false });
    let status: String = scalar(
        &db,
        "SELECT status FROM sync_outbox WHERE id = ?",
        vec![staged.id.into()],
    )
    .await;
    assert_eq!(status, "conflict");
    let (kind, remote): (String, i64) = (
        scalar(
            &db,
            "SELECT conflict_type FROM sync_conflicts WHERE linked_outbox_id = ?",
            vec![staged.id.into()],
        )
        .await,
        scalar(
            &db,
            "SELECT inbound_row_version FROM sync_conflicts WHERE linked_outbox_id = ?",
            vec![staged.id.into()],
        )
        .await,
    );
    assert_eq!((kind.as_str(), remote), ("SERVER_CONFLICT", 3));
    assert_eq!(handle.status().unresolved_conflict_count, 1);
}

#[tokio::test]
async fn rate_limit_and_server_errors_back_off() {
    let db = setup_db().await;
    seed_checkpoint(&db, "v2.start").await;
    let staged = stage_team(&db, "team-1").await;
    let stub = start_stub(|_| Reply::Json {
        status: 429,
        body: json!({ "error": "rate_limited", "message": "Too many requests; retry later." }),
        headers: vec![("Retry-After", "7".to_string())],
    })
    .await;
    let timing = test_timing();
    let (worker, handle) = make_worker(&db, &stub.base_url, FixedAccess::new(TOKEN), timing);

    let (outcome, wait) = worker.cycle_once().await;
    assert!(
        matches!(&outcome, CycleOutcome::Retry { retry_after: Some(d), .. } if *d == Duration::from_secs(7)),
        "{outcome:?}"
    );
    assert!(wait >= Duration::from_secs(7), "Retry-After is honoured: {wait:?}");
    let attempts: i64 = scalar(
        &db,
        "SELECT attempt_count FROM sync_outbox WHERE id = ?",
        vec![staged.id.into()],
    )
    .await;
    assert_eq!(attempts, 0, "a rate-limited request is not a delivery attempt");

    stub.set_handler(|_| status(503, json!({ "error": "sync_exchange_failed" })));
    let (outcome, wait) = worker.cycle_once().await;
    assert!(
        matches!(outcome, CycleOutcome::Retry { retry_after: None, .. }),
        "{outcome:?}"
    );
    // Second consecutive failure: base × 2, ±25 % jitter, capped.
    let nominal = timing.retry_base * 2;
    assert!(
        wait >= nominal.mul_f64(0.75) && wait <= nominal.mul_f64(1.25),
        "{wait:?}"
    );
    let attempts: i64 = scalar(
        &db,
        "SELECT attempt_count FROM sync_outbox WHERE id = ?",
        vec![staged.id.into()],
    )
    .await;
    assert_eq!(attempts, 1, "a 5xx counts as a delivery attempt");
    let status = handle.status();
    assert_eq!(status.state, SyncWorkerState::Retrying);
    assert_eq!(status.consecutive_failures, 2);
    assert_eq!(status.last_error.map(|e| e.http_status), Some(Some(503)));
}

#[tokio::test]
async fn offline_worker_waits_and_resumes_when_the_network_returns() {
    let db = setup_db().await;
    seed_checkpoint(&db, "v2.start").await;
    let staged = stage_team(&db, "team-1").await;
    // A port with nothing listening: connections are refused.
    let addr = {
        let probe = std::net::TcpListener::bind("127.0.0.1:0").expect("probe");
        probe.local_addr().expect("addr")
    };
    // Long backoff: only the network event can bring the worker back quickly.
    let timing = SyncTiming {
        retry_base: Duration::from_secs(60),
        retry_max: Duration::from_secs(60),
        ..test_timing()
    };
    let (worker, handle) = make_worker(&db, &format!("http://{addr}"), FixedAccess::new(TOKEN), timing);
    let commands = handle.take_receiver().expect("receiver");
    let cancel = CancellationToken::new();
    let task = tokio::spawn(worker.run(commands, cancel.clone()));

    let mut status = handle.subscribe();
    tokio::time::timeout(
        Duration::from_secs(10),
        status.wait_for(|s| s.state == SyncWorkerState::Offline),
    )
    .await
    .expect("worker goes offline")
    .expect("status channel");
    let attempts: i64 = scalar(
        &db,
        "SELECT attempt_count FROM sync_outbox WHERE id = ?",
        vec![staged.id.into()],
    )
    .await;
    assert_eq!(attempts, 0, "nothing was sent while offline");

    let listener = TcpListener::bind(addr).await.expect("rebind the port");
    let stub = start_stub_on(listener, |req| {
        ok(exchange_answer("v2.after", acks_for(req, 1), vec![], false))
    })
    .await;
    handle.send(SyncCommand::NetworkOnline);
    tokio::time::timeout(
        Duration::from_secs(10),
        status.wait_for(|s| s.state == SyncWorkerState::Idle),
    )
    .await
    .expect("worker syncs once the network is back")
    .expect("status channel");
    assert_eq!(stub.requests_to("/api/v1/sync/exchange").len(), 1);
    let item_status: String = scalar(
        &db,
        "SELECT status FROM sync_outbox WHERE id = ?",
        vec![staged.id.into()],
    )
    .await;
    assert_eq!(item_status, "acked");

    cancel.cancel();
    tokio::time::timeout(Duration::from_secs(5), task)
        .await
        .expect("worker stops on cancel")
        .expect("worker task");
}

#[tokio::test]
async fn refused_activation_stops_until_the_token_changes() {
    let db = setup_db().await;
    seed_checkpoint(&db, "v2.start").await;
    stage_team(&db, "team-1").await;
    let stub = start_stub(|_| status(403, json!({ "error": "activation_revoked" }))).await;
    let access = FixedAccess::new(TOKEN);
    let (worker, handle) = make_worker(&db, &stub.base_url, access.clone(), test_timing());

    let (outcome, _) = worker.cycle_once().await;
    assert!(
        matches!(&outcome, CycleOutcome::Blocked { reason, .. } if reason == BLOCKER_ACTIVATION_REFUSED),
        "{outcome:?}"
    );
    assert_eq!(handle.status().blocker.as_deref(), Some(BLOCKER_ACTIVATION_REFUSED));
    assert_eq!(
        handle.status().last_error.map(|e| e.code).as_deref(),
        Some("activation_revoked")
    );
    let stored = store::load_state(&db).await.expect("state");
    assert_eq!(
        stored.refused_token_sha256.as_deref(),
        Some(hash_payload(TOKEN).as_str())
    );
    let first_key = stored.pending.expect("request kept").idempotency_key;

    // Same token: the worker stays stopped and does not call the server.
    let (outcome, _) = worker.cycle_once().await;
    assert!(matches!(outcome, CycleOutcome::Blocked { .. }));
    assert_eq!(stub.requests().len(), 1);

    // The licence check re-claimed: new token, the stored request goes out unchanged.
    access.set("activation-token-b");
    stub.set_handler(|req| ok(exchange_answer("v2.after", acks_for(req, 1), vec![], false)));
    let (outcome, _) = worker.cycle_once().await;
    assert_eq!(outcome, CycleOutcome::Synced { more_work: false });
    let exchanges = stub.requests_to("/api/v1/sync/exchange");
    assert_eq!(exchanges.len(), 2);
    assert_eq!(exchanges[1].json()["idempotency_key"], first_key.as_str());
    assert_eq!(exchanges[1].header("authorization"), Some("Bearer activation-token-b"));
    assert!(store::load_state(&db)
        .await
        .expect("state")
        .refused_token_sha256
        .is_none());
}

#[tokio::test]
async fn repeated_server_failures_dead_letter_the_item() {
    let db = setup_db().await;
    seed_checkpoint(&db, "v2.start").await;
    let staged = stage_team(&db, "team-1").await;
    exec(
        &db,
        "UPDATE sync_outbox SET attempt_count = ? WHERE id = ?",
        vec![(OUTBOX_MAX_DELIVERY_ATTEMPTS - 1).into(), staged.id.into()],
    )
    .await;
    let stub = start_stub(|_| status(500, json!({ "error": "sync_exchange_failed" }))).await;
    let (worker, handle) = make_worker(&db, &stub.base_url, FixedAccess::new(TOKEN), test_timing());

    let (outcome, _) = worker.cycle_once().await;
    assert!(matches!(outcome, CycleOutcome::Retry { .. }), "{outcome:?}");
    let status: String = scalar(
        &db,
        "SELECT status FROM sync_outbox WHERE id = ?",
        vec![staged.id.into()],
    )
    .await;
    assert_eq!(status, "dead_letter");
    let conflict: String = scalar(
        &db,
        "SELECT conflict_type FROM sync_conflicts WHERE linked_outbox_id = ?",
        vec![staged.id.into()],
    )
    .await;
    assert_eq!(conflict, "OUTBOX_DEAD_LETTER");
    assert!(
        store::load_state(&db).await.expect("state").pending.is_none(),
        "the next request is rebuilt without the dead-lettered item"
    );
    assert_eq!(handle.status().dead_letter_outbox_count, 1);
}

#[tokio::test]
async fn user_scope_fields_and_user_snapshot() {
    let db = setup_db().await;
    seed_checkpoint(&db, "v2.start").await;
    exec(
        &db,
        "INSERT INTO user_accounts (entity_sync_id, username, display_name, identity_mode, is_active, is_admin,
                                    force_password_change, created_at, updated_at)
         VALUES ('user-a', 'user_a', 'User A', 'local', 1, 0, 0, '2026-10-11T00:00:00Z', '2026-10-11T00:00:00Z')",
        vec![],
    )
    .await;
    let user_id: i64 = scalar(
        &db,
        "SELECT id FROM user_accounts WHERE entity_sync_id = 'user-a'",
        vec![],
    )
    .await;
    exec(
        &db,
        "INSERT INTO trusted_devices (id, device_fingerprint, user_id, trusted_at, is_revoked)
         VALUES ('td-1', 'fp-1', ?, '2026-10-11T00:00:00Z', 0)",
        vec![user_id.to_string().into()],
    )
    .await;
    let stub = start_stub(|req| match req.path.as_str() {
        "/api/v1/sync/exchange" => {
            let mut answer = exchange_answer("v2.after", vec![], vec![], false);
            answer["user_snapshot_required"] = json!(["user-a"]);
            ok(answer)
        }
        "/api/v1/sync/snapshot" => ok(snapshot_page(vec![inbound("w-user", 3)], None, Some("v2.user-only"))),
        _ => status(404, json!({ "error": "not_found" })),
    })
    .await;
    let (worker, _) = make_worker(&db, &stub.base_url, FixedAccess::new(TOKEN), test_timing());

    let (outcome, _) = worker.cycle_once().await;
    assert_eq!(outcome, CycleOutcome::Synced { more_work: false });
    let exchange = stub.requests_to("/api/v1/sync/exchange")[0].json();
    assert_eq!(exchange["current_user_sync_ids"], json!(["user-a"]));
    let snapshot = stub.requests_to("/api/v1/sync/snapshot")[0].json();
    assert_eq!(snapshot["scope"], "user");
    assert_eq!(snapshot["current_user_sync_ids"], json!(["user-a"]));
    assert_eq!(
        checkpoint(&db).await.as_deref(),
        Some("v2.after"),
        "a user snapshot never replaces the delta checkpoint"
    );
    let inbox: i64 = scalar(
        &db,
        "SELECT COUNT(*) FROM sync_inbox WHERE entity_sync_id = 'w-user'",
        vec![],
    )
    .await;
    assert_eq!(inbox, 1);
}

#[test]
fn outbox_items_carry_owner_and_explicit_base_version() {
    let item = SyncOutboxItem {
        id: 1,
        idempotency_key: "k-1".into(),
        entity_type: "user_dismissals".into(),
        entity_sync_id: "d-1".into(),
        operation: "update".into(),
        row_version: 4,
        payload_json: "{}".into(),
        payload_hash: hash_payload("{}"),
        status: "pending".into(),
        acknowledged_at: None,
        rejection_code: None,
        rejection_message: None,
        origin_machine_id: None,
        base_row_version: Some(3),
        owner_user_sync_id: Some("user-a".into()),
        attempt_count: 0,
        last_attempt_at: None,
        last_error: None,
        created_at: String::new(),
        updated_at: String::new(),
        signatures_json: None,
    };
    let wire = serde_json::to_value(ExchangeOutboxItem::from(&item)).expect("serialize");
    // An unsigned item carries no signatures key (an old server never sees an unknown field).
    assert!(wire.get("signatures").is_none());
    assert_eq!(wire["owner_user_sync_id"], "user-a");
    assert_eq!(wire["base_row_version"], 3);
    assert_eq!(wire["row_version"], 4);
    let keys: Vec<&String> = wire.as_object().expect("object").keys().collect();
    assert_eq!(keys.len(), 9, "only the contract's item keys are sent: {keys:?}");
}

#[tokio::test]
async fn pause_and_resume() {
    let db = setup_db().await;
    seed_checkpoint(&db, "v2.start").await;
    let stub = start_stub(|_| ok(exchange_answer("v2.after", vec![], vec![], false))).await;
    let (worker, handle) = make_worker(&db, &stub.base_url, FixedAccess::new(TOKEN), test_timing());

    let until = pause_sync(&db, &handle, 30).await.expect("pause");
    let (outcome, wait) = worker.cycle_once().await;
    assert_eq!(outcome, CycleOutcome::Paused { until: until.clone() });
    assert!(wait > Duration::from_secs(29 * 60));
    assert_eq!(handle.status().state, SyncWorkerState::Paused);
    assert_eq!(handle.status().paused_until.as_deref(), Some(until.as_str()));
    assert!(stub.requests().is_empty());
    assert!(pause_sync(&db, &handle, 0).await.is_err());

    resume_sync(&db, &handle).await.expect("resume");
    let (outcome, _) = worker.cycle_once().await;
    assert_eq!(outcome, CycleOutcome::Synced { more_work: false });
    assert_eq!(stub.requests().len(), 1);
}

#[tokio::test]
async fn media_is_uploaded_through_a_presigned_url() {
    let db = setup_db().await;
    seed_checkpoint(&db, "v2.start").await;
    let bytes = b"photo bytes".to_vec();
    let sha = crate::sync::media::content_sha256_hex(&bytes);
    let object_key = format!("prod/media/tenant-1/equipment/eq-1/{sha}");
    let root = media_root();
    std::fs::create_dir_all(root.join("asset_photos/1")).expect("dir");
    std::fs::write(root.join("asset_photos/1/p.jpg"), &bytes).expect("file");
    crate::sync::media::upsert_media_attachment_row(
        &db,
        &crate::sync::domain::MediaAttachmentSyncPayload {
            entity_sync_id: "media-1".into(),
            row_version: 1,
            parent_entity_type: "equipment".into(),
            parent_entity_sync_id: "eq-1".into(),
            content_sha256: sha.clone(),
            mime_type: "image/jpeg".into(),
            byte_size: i64::try_from(bytes.len()).expect("size"),
            object_key: object_key.clone(),
            file_name: "p.jpg".into(),
            relative_path: Some("asset_photos/1/p.jpg".into()),
            capture_meta_json: None,
            updated_at: None,
        },
    )
    .await
    .expect("media row");
    store::record_media_manifest(
        &db,
        &[crate::sync::domain::SyncMediaManifestItem {
            entity_sync_id: "media-1".into(),
            content_sha256: sha.clone(),
            object_key: object_key.clone(),
            byte_size: i64::try_from(bytes.len()).expect("size"),
        }],
    )
    .await
    .expect("manifest");

    let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
    let base = format!("http://{}", listener.local_addr().expect("addr"));
    let upload_url = format!("{base}/object-storage/upload-1");
    let key_for_stub = object_key.clone();
    let stub = start_stub_on(listener, move |req| match req.path.as_str() {
        "/api/v1/sync/media/presign-put" => ok(json!({
            "url": upload_url,
            "method": "PUT",
            "bucket": "media",
            "object_key": key_for_stub,
            "expires_in_seconds": 900,
        })),
        "/object-storage/upload-1" => ok(json!({})),
        "/api/v1/sync/exchange" => ok(exchange_answer("v2.after", vec![], vec![], false)),
        _ => status(404, json!({ "error": "not_found" })),
    })
    .await;
    let handle = SyncWorkerHandle::new();
    let worker = SyncWorker::new(
        db.clone(),
        handle.clone(),
        SyncWorkerConfig {
            api_base_url: stub.base_url.clone(),
            media_root: root,
            timing: test_timing(),
        },
        FixedAccess::new(TOKEN),
    )
    .expect("worker");

    let (outcome, _) = worker.cycle_once().await;
    assert_eq!(outcome, CycleOutcome::Synced { more_work: false });
    let presign = stub.requests_to("/api/v1/sync/media/presign-put");
    assert_eq!(presign.len(), 1);
    assert_eq!(presign[0].json()["object_key"], object_key.as_str());
    assert_eq!(presign[0].json()["content_sha256"], sha.as_str());
    let put = stub.requests_to("/object-storage/upload-1");
    assert_eq!(put.len(), 1);
    assert_eq!(put[0].method, "PUT");
    assert_eq!(put[0].body.as_bytes(), bytes.as_slice());
    assert_eq!(
        put[0].header("authorization"),
        None,
        "the presigned URL is the credential"
    );
    let state: String = scalar(
        &db,
        "SELECT status FROM sync_media_uploads WHERE object_key = ?",
        vec![object_key.into()],
    )
    .await;
    assert_eq!(state, "uploaded");
    assert_eq!(handle.status().media_pending_count, 0);
}

#[tokio::test]
async fn control_rows_are_recreated_after_a_local_data_wipe() {
    let db = setup_db().await;
    // `reset_local_tenant_runtime_data` deletes every row of these tables.
    exec(&db, "DELETE FROM sync_replica_identity", vec![]).await;
    exec(&db, "DELETE FROM sync_transport_state", vec![]).await;
    assert!(store::load_state(&db).await.is_err());

    queries::ensure_sync_control_rows(&db).await.expect("re-seed");
    queries::ensure_sync_control_rows(&db).await.expect("idempotent");
    stage_team(&db, "team-after-reset").await;
    let state = store::load_state(&db).await.expect("state");
    assert!(state.pending.is_none() && state.paused_until.is_none());
}

#[tokio::test]
async fn received_media_is_downloaded_verified_and_retried() {
    let db = setup_db().await;
    seed_checkpoint(&db, "v2.start").await;
    let bytes = b"%PDF report from device A".to_vec();
    let sha = crate::sync::media::content_sha256_hex(&bytes);
    let object_key = format!("prod/media/tenant-1/work_orders/wo-1/{sha}");
    let relative = "wo_attachments/7/0b7c-report.pdf".to_string();
    crate::sync::media::queue_media_download(
        &db,
        "media-in-1",
        &object_key,
        &sha,
        i64::try_from(bytes.len()).expect("size"),
        Some(&relative),
    )
    .await
    .expect("queue");
    // A row whose storage location would leave the media directories is never written.
    crate::sync::media::queue_media_download(&db, "media-in-2", &object_key, &sha, 3, Some("maintafox.db"))
        .await
        .expect("queue");

    let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
    let base = format!("http://{}", listener.local_addr().expect("addr"));
    let get_url = format!("{base}/object-storage/get-1");
    let key_for_stub = object_key.clone();
    // Object storage answers: not uploaded yet, then wrong bytes, then the file.
    let answers = Arc::new(Mutex::new(vec![
        Reply::Bytes {
            status: 200,
            body: bytes.clone(),
        },
        Reply::Bytes {
            status: 200,
            body: b"%PDF REPORT from device A".to_vec(),
        },
        Reply::Bytes {
            status: 404,
            body: b"<Error><Code>NoSuchKey</Code></Error>".to_vec(),
        },
    ]));
    let stub = start_stub_on(listener, move |req| match req.path.as_str() {
        "/api/v1/sync/media/presign-get" => ok(json!({
            "url": get_url,
            "method": "GET",
            "bucket": "media",
            "object_key": key_for_stub,
            "expires_in_seconds": 900,
        })),
        "/object-storage/get-1" => answers.lock().expect("answers").pop().expect("an answer"),
        "/api/v1/sync/exchange" => ok(exchange_answer("v2.after", vec![], vec![], false)),
        _ => status(404, json!({ "error": "not_found" })),
    })
    .await;
    let root = media_root();
    let handle = SyncWorkerHandle::new();
    let worker = SyncWorker::new(
        db.clone(),
        handle.clone(),
        SyncWorkerConfig {
            api_base_url: stub.base_url.clone(),
            media_root: root.clone(),
            timing: test_timing(),
        },
        FixedAccess::new(TOKEN),
    )
    .expect("worker");
    let file_state = |db: DatabaseConnection, root: PathBuf, path: String| async move {
        crate::sync::media::media_file_states(&db, &root, &[path])
            .await
            .expect("states")
            .remove(0)
    };
    let due_now = || exec(&db, "UPDATE sync_media_downloads SET next_attempt_at = NULL", vec![]);

    // 1. Not on object storage yet: stays pending, retried later, never given up.
    let (outcome, _) = worker.cycle_once().await;
    assert_eq!(outcome, CycleOutcome::Synced { more_work: false });
    let state = file_state(db.clone(), root.clone(), relative.clone()).await;
    assert_eq!(state.state, "pending");
    assert!(state
        .last_error
        .as_deref()
        .unwrap_or_default()
        .contains("not on the server yet"));
    let next: Option<String> = scalar(
        &db,
        "SELECT next_attempt_at FROM sync_media_downloads WHERE entity_sync_id = 'media-in-1'",
        vec![],
    )
    .await;
    assert!(next.is_some(), "a retry is scheduled");
    let bad: String = scalar(
        &db,
        "SELECT status FROM sync_media_downloads WHERE entity_sync_id = 'media-in-2'",
        vec![],
    )
    .await;
    assert_eq!(bad, "failed", "a path outside the media directories is refused");
    assert!(!root.join("maintafox.db").exists());
    assert_eq!(handle.status().media_download_pending_count, 1);
    assert_eq!(handle.status().media_download_failed_count, 1);

    // 2. Wrong content: refused, nothing left on disk.
    due_now().await;
    worker.cycle_once().await;
    let state = file_state(db.clone(), root.clone(), relative.clone()).await;
    assert_eq!(state.state, "pending");
    assert!(state
        .last_error
        .as_deref()
        .unwrap_or_default()
        .contains("content hash mismatch"));
    let leftovers = std::fs::read_dir(root.join("wo_attachments/7")).expect("dir").count();
    assert_eq!(leftovers, 0, "a refused download leaves no file");

    // 3. The file: stored at its place, verified.
    due_now().await;
    worker.cycle_once().await;
    assert_eq!(std::fs::read(root.join(&relative)).expect("file"), bytes);
    let state = file_state(db.clone(), root.clone(), relative.clone()).await;
    assert_eq!(state.state, "available");
    assert_eq!(stub.requests_to("/object-storage/get-1").len(), 3);
    for get in stub.requests_to("/object-storage/get-1") {
        assert_eq!(get.header("authorization"), None, "the presigned URL is the credential");
    }
    assert_eq!(handle.status().media_download_pending_count, 0);

    // 4. A failed download can be queued again by a person.
    assert_eq!(
        crate::sync::media::retry_media_download(&db, "maintafox.db")
            .await
            .expect("retry"),
        1
    );
    let again: String = scalar(
        &db,
        "SELECT status FROM sync_media_downloads WHERE entity_sync_id = 'media-in-2'",
        vec![],
    )
    .await;
    assert_eq!(again, "pending");
}

#[tokio::test]
async fn a_rate_limited_snapshot_continues_from_the_stored_page() {
    let db = setup_db().await;
    let refused_once = Arc::new(Mutex::new(false));
    let refused = refused_once.clone();
    let stub = start_stub(move |req| match req.path.as_str() {
        "/api/v1/sync/snapshot" => match req.json()["page_token"].as_str() {
            None => ok(snapshot_page(vec![inbound("w-0", 1)], Some("page-2"), None)),
            Some("page-2") => {
                let mut refused = refused.lock().expect("flag");
                if *refused {
                    ok(snapshot_page(vec![inbound("w-1", 2)], None, Some("v2.cp.sig")))
                } else {
                    *refused = true;
                    Reply::Json {
                        status: 429,
                        body: json!({ "error": "rate_limited", "message": "Too many requests; retry later." }),
                        headers: vec![("Retry-After", "1".to_string())],
                    }
                }
            }
            Some(other) => status(400, json!({ "error": "invalid_page_token", "message": other })),
        },
        "/api/v1/sync/exchange" => ok(exchange_answer("v2.cp2.sig", vec![], vec![], false)),
        _ => status(404, json!({ "error": "not_found" })),
    })
    .await;
    let (worker, _handle) = make_worker(&db, &stub.base_url, FixedAccess::new(TOKEN), test_timing());

    let (outcome, _) = worker.cycle_once().await;
    assert!(
        matches!(outcome, CycleOutcome::Retry { retry_after: Some(d), .. } if d == Duration::from_secs(1)),
        "{outcome:?}"
    );
    assert_eq!(
        store::load_snapshot_progress(&db)
            .await
            .expect("progress")
            .map(|(_, t)| t)
            .as_deref(),
        Some("page-2"),
        "the position of the snapshot is kept"
    );

    let (outcome, _) = worker.cycle_once().await;
    assert_eq!(outcome, CycleOutcome::Synced { more_work: false });
    let tokens: Vec<Value> = stub
        .requests_to("/api/v1/sync/snapshot")
        .iter()
        .map(|r| r.json()["page_token"].clone())
        .collect();
    assert_eq!(
        tokens,
        vec![Value::Null, json!("page-2"), json!("page-2")],
        "the second cycle continues with page 2, not from the first page"
    );
    assert_eq!(store::load_snapshot_progress(&db).await.expect("progress"), None);
    let received: i64 = scalar(
        &db,
        "SELECT COUNT(*) FROM sync_inbox WHERE entity_sync_id IN ('w-0', 'w-1')",
        vec![],
    )
    .await;
    assert_eq!(received, 2, "the rows of both pages are kept");
}

// ── Support bundle upload (diagnostics::upload) ─────────────────────────────────────────────

#[tokio::test]
async fn support_bundle_is_declared_uploaded_and_completed() {
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
    let base = format!("http://{}", listener.local_addr().expect("addr"));
    let upload_url = format!("{base}/object-storage/bundle-1");
    let stub = start_stub_on(listener, move |req| match req.path.as_str() {
        "/api/v1/sync/diagnostic-bundles" => ok(json!({
            "bundle_id": "bundle_1",
            "upload": { "url": upload_url, "method": "PUT", "bucket": "media", "object_key": "k", "expires_in_seconds": 900 },
        })),
        "/object-storage/bundle-1" => ok(json!({})),
        "/api/v1/sync/diagnostic-bundles/bundle_1/complete" => ok(json!({
            "bundle_id": "bundle_1", "status": "uploaded", "ticket_id": "sup_1",
        })),
        _ => status(404, json!({ "error": "not_found" })),
    })
    .await;
    let client = super::client::ControlPlaneClient::new(&stub.base_url, test_timing().timeouts).expect("client");
    let bytes = br#"{"log_lines":["a","b"]}"#.to_vec();
    let ticket = crate::diagnostics::upload::ticket_from_note(Some("Sync fails")).expect("note");
    let done = crate::diagnostics::upload::upload_bundle_bytes(&client, TOKEN, bytes.clone(), "1.2.3", ticket)
        .await
        .expect("upload");
    assert_eq!(done.bundle_id, "bundle_1");
    assert_eq!(done.ticket_id.as_deref(), Some("sup_1"));

    let declared = stub.requests_to("/api/v1/sync/diagnostic-bundles");
    assert_eq!(declared.len(), 1);
    let body = declared[0].json();
    let sha = crate::diagnostics::upload::sha256_hex(&bytes);
    assert_eq!(body["content_sha256"], sha.as_str());
    assert_eq!(body["byte_size"], bytes.len());
    assert_eq!(body["redaction_profile"], "desktop_log_sanitizer_v1");
    assert_eq!(body["artifacts"][0]["sha256"], sha.as_str());
    assert_eq!(body["ticket"]["summary"], "Sync fails");
    assert_eq!(
        declared[0].header("authorization"),
        Some(format!("Bearer {TOKEN}").as_str())
    );
    let put = stub.requests_to("/object-storage/bundle-1");
    assert_eq!(put.len(), 1);
    assert_eq!(put[0].method, "PUT");
    assert_eq!(put[0].body.as_bytes(), bytes.as_slice());
    assert_eq!(
        stub.requests_to("/api/v1/sync/diagnostic-bundles/bundle_1/complete")
            .len(),
        1
    );
}

#[tokio::test]
async fn support_bundle_upload_reports_a_refused_verification() {
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
    let base = format!("http://{}", listener.local_addr().expect("addr"));
    let upload_url = format!("{base}/object-storage/bundle-2");
    let stub = start_stub_on(listener, move |req| match req.path.as_str() {
        "/api/v1/sync/diagnostic-bundles" => ok(json!({
            "bundle_id": "bundle_2",
            "upload": { "url": upload_url, "method": "PUT", "bucket": "media", "object_key": "k", "expires_in_seconds": 900 },
        })),
        "/object-storage/bundle-2" => ok(json!({})),
        _ => status(422, json!({ "error": "bundle_verification_failed", "message": "size differs" })),
    })
    .await;
    let client = super::client::ControlPlaneClient::new(&stub.base_url, test_timing().timeouts).expect("client");
    let err = crate::diagnostics::upload::upload_bundle_bytes(&client, TOKEN, b"x".to_vec(), "1.2.3", None)
        .await
        .expect_err("refused");
    assert_eq!(err.http_status(), Some(422));
    assert_eq!(err.code(), "bundle_verification_failed");
    assert!(stub.requests_to("/api/v1/sync/diagnostic-bundles")[0]
        .json()
        .get("ticket")
        .is_none());
}

// ── Joining the plant before the first administrator (`sync::plant_join`) ────────────────────

const PLANT: &str = "tenant-plant-join";

/// A new PC just activated for `PLANT`: the system seed, the claim, no pull yet.
async fn newly_activated_pc() -> DatabaseConnection {
    let db = crate::db::test_db::seeded().await;
    crate::commands::product_license::record_activation_claim_for_tests(&db, PLANT, "fp-join", TOKEN)
        .await
        .expect("claim");
    db
}

async fn create_first_admin(db: &DatabaseConnection, username: &str) -> AppResult<()> {
    crate::commands::product_license::bootstrap_initial_tenant_admin_in(
        db,
        crate::commands::product_license::BootstrapInitialAdminInput {
            username: username.into(),
            email: format!("{username}@plant.example"),
            password: "Chef-Usine-2026!Sur".into(),
            display_name: None,
        },
    )
    .await
}

fn error_code(err: &crate::errors::AppError) -> Option<&str> {
    match err {
        crate::errors::AppError::OrgValidationFailed(issues) => issues.first().map(|i| i.code.as_str()),
        _ => None,
    }
}

async fn join_state(db: &DatabaseConnection, handle: &SyncWorkerHandle) -> PlantJoinState {
    crate::commands::product_license::get_activation_bootstrap_state_in(db, &handle.status())
        .await
        .expect("bootstrap state")
        .plant_join
        .expect("activated")
}

async fn confirmed_empty(db: &DatabaseConnection) -> bool {
    crate::sync::plant_join::server_confirmed_no_accounts(db, PLANT)
        .await
        .expect("fact")
}

/// A user account as another PC of the plant sent it.
fn inbound_account(entity_sync_id: &str, username: &str, seq: i64) -> Value {
    let payload = json!({ "entity_sync_id": entity_sync_id, "username": username, "is_active": 1 }).to_string();
    json!({
        "server_seq": seq,
        "entity_type": "user_accounts",
        "entity_sync_id": entity_sync_id,
        "operation": "create",
        "row_version": 1,
        "payload_json": payload,
        "payload_hash": hash_payload(&payload),
        "owner_user_sync_id": null,
        "deleted": false,
    })
}

/// The second PC of a plant whose server holds an administrator: the pull brings the account, the
/// first-start screen sends to sign-in and the creation is refused.
#[tokio::test]
async fn a_pc_joining_a_plant_with_accounts_goes_to_sign_in() {
    let db = newly_activated_pc().await;
    let stub = start_stub(|req| match req.path.as_str() {
        "/api/v1/sync/snapshot" => ok(snapshot_page(
            vec![inbound_account("acct-chef", "chef", 1)],
            None,
            Some("v2.cp1.sig"),
        )),
        "/api/v1/sync/exchange" => ok(exchange_answer("v2.cp2.sig", acks_for(req, 2), vec![], false)),
        _ => status(404, json!({ "error": "not_found" })),
    })
    .await;
    let (worker, handle) = make_worker(&db, &stub.base_url, FixedAccess::new(TOKEN), test_timing());
    assert_eq!(
        join_state(&db, &handle).await,
        PlantJoinState::Joining,
        "before the pull"
    );

    let (outcome, _) = worker.cycle_once().await;
    assert_eq!(outcome, CycleOutcome::Synced { more_work: false });
    assert!(!confirmed_empty(&db).await);
    assert_eq!(join_state(&db, &handle).await, PlantJoinState::SignIn);
    let err = create_first_admin(&db, "chef2").await.expect_err("accounts exist");
    assert_eq!(error_code(&err), Some("FIRST_ADMIN_PLANT_JOIN_REQUIRED"), "{err:?}");
}

/// A truly empty plant: once the pull has reached the server head with no account, the first
/// administrator may be created; the creation consumes the fact.
#[tokio::test]
async fn a_complete_pull_of_an_empty_plant_allows_the_first_administrator() {
    let db = newly_activated_pc().await;
    let exchanges = Arc::new(Mutex::new(0_u32));
    let counter = exchanges.clone();
    let stub = start_stub(move |req| match req.path.as_str() {
        "/api/v1/sync/snapshot" => ok(snapshot_page(vec![], None, Some("v2.cp1.sig"))),
        "/api/v1/sync/exchange" => {
            let mut n = counter.lock().expect("counter");
            *n += 1;
            // The first answer is not the server head yet.
            ok(exchange_answer(
                &format!("v2.cp{}.sig", *n + 1),
                acks_for(req, 1),
                vec![],
                *n == 1,
            ))
        }
        _ => status(404, json!({ "error": "not_found" })),
    })
    .await;
    let (worker, handle) = make_worker(&db, &stub.base_url, FixedAccess::new(TOKEN), test_timing());

    let (outcome, _) = worker.cycle_once().await;
    assert_eq!(outcome, CycleOutcome::Synced { more_work: false });
    assert_eq!(
        *exchanges.lock().expect("counter"),
        2,
        "exchanged until has_more was false"
    );
    assert_eq!(join_state(&db, &handle).await, PlantJoinState::CreateFirstAdmin);
    create_first_admin(&db, "chef").await.expect("first administrator");
    assert!(!confirmed_empty(&db).await, "consumed by the creation");
    assert_eq!(join_state(&db, &handle).await, PlantJoinState::SignIn);
}

/// Offline, or a pull that fails or stops before the server head: no fact, no first administrator,
/// and the screen asks for a connection.
#[tokio::test]
async fn without_a_complete_pull_the_first_administrator_is_refused() {
    // Offline: a port with nothing listening.
    let db = newly_activated_pc().await;
    let addr = {
        let probe = std::net::TcpListener::bind("127.0.0.1:0").expect("probe");
        probe.local_addr().expect("addr")
    };
    let (worker, handle) = make_worker(&db, &format!("http://{addr}"), FixedAccess::new(TOKEN), test_timing());
    let (outcome, _) = worker.cycle_once().await;
    assert!(matches!(outcome, CycleOutcome::Offline { .. }), "{outcome:?}");
    assert_eq!(join_state(&db, &handle).await, PlantJoinState::ConnectionNeeded);
    let err = create_first_admin(&db, "chef").await.expect_err("offline");
    assert_eq!(error_code(&err), Some("FIRST_ADMIN_PLANT_JOIN_REQUIRED"), "{err:?}");

    // The snapshot succeeds but the exchange fails: the pull is not complete.
    let db = newly_activated_pc().await;
    let stub = start_stub(|req| match req.path.as_str() {
        "/api/v1/sync/snapshot" => ok(snapshot_page(vec![], None, Some("v2.cp1.sig"))),
        _ => status(503, json!({ "error": "sync_exchange_failed" })),
    })
    .await;
    let (worker, handle) = make_worker(&db, &stub.base_url, FixedAccess::new(TOKEN), test_timing());
    let (outcome, _) = worker.cycle_once().await;
    assert!(matches!(outcome, CycleOutcome::Retry { .. }), "{outcome:?}");
    assert_eq!(join_state(&db, &handle).await, PlantJoinState::ConnectionNeeded);
    let err = create_first_admin(&db, "chef").await.expect_err("pull failed");
    assert_eq!(error_code(&err), Some("FIRST_ADMIN_PLANT_JOIN_REQUIRED"), "{err:?}");

    // The cycle stops at its exchange limit while the server still has more: not the head yet.
    let db = newly_activated_pc().await;
    let stub = start_stub(|req| match req.path.as_str() {
        "/api/v1/sync/snapshot" => ok(snapshot_page(vec![], None, Some("v2.cp1.sig"))),
        _ => ok(exchange_answer("v2.more.sig", acks_for(req, 1), vec![], true)),
    })
    .await;
    let (worker, _handle) = make_worker(&db, &stub.base_url, FixedAccess::new(TOKEN), test_timing());
    let (outcome, _) = worker.cycle_once().await;
    assert_eq!(outcome, CycleOutcome::Synced { more_work: true });
    assert!(!confirmed_empty(&db).await);
}

/// The first-start screen's join requests (`SyncCommand::JoinPlant`): repeated requests while
/// offline coalesce into one early cycle and keep the failure count (unlike `RunNow`).
#[tokio::test]
async fn join_requests_coalesce_and_keep_the_backoff_count() {
    let db = setup_db().await;
    seed_checkpoint(&db, "v2.start").await;
    let addr = {
        let probe = std::net::TcpListener::bind("127.0.0.1:0").expect("probe");
        probe.local_addr().expect("addr")
    };
    let timing = SyncTiming {
        retry_base: Duration::from_secs(60),
        retry_max: Duration::from_secs(60),
        ..test_timing()
    };
    let (worker, handle) = make_worker(&db, &format!("http://{addr}"), FixedAccess::new(TOKEN), timing);
    let commands = handle.take_receiver().expect("receiver");
    let cancel = CancellationToken::new();
    let task = tokio::spawn(worker.run(commands, cancel.clone()));
    let mut status = handle.subscribe();
    tokio::time::timeout(
        Duration::from_secs(10),
        status.wait_for(|s| s.state == SyncWorkerState::Offline),
    )
    .await
    .expect("offline")
    .expect("status channel");

    for _ in 0..3 {
        handle.send(SyncCommand::JoinPlant);
    }
    tokio::time::timeout(
        Duration::from_secs(10),
        status.wait_for(|s| s.consecutive_failures == 2),
    )
    .await
    .expect("one early cycle, failure count kept")
    .expect("status channel");
    tokio::time::sleep(Duration::from_millis(400)).await;
    assert_eq!(
        handle.status().consecutive_failures,
        2,
        "the three requests made one cycle"
    );

    cancel.cancel();
    let _ = tokio::time::timeout(Duration::from_secs(5), task).await;
}

/// A join request never runs a cycle before the server's `Retry-After`.
#[tokio::test]
async fn a_join_request_waits_for_retry_after() {
    let db = setup_db().await;
    seed_checkpoint(&db, "v2.start").await;
    let stub = start_stub(|_| Reply::Json {
        status: 429,
        body: json!({ "error": "rate_limited" }),
        headers: vec![("Retry-After", "30".to_string())],
    })
    .await;
    let (worker, handle) = make_worker(&db, &stub.base_url, FixedAccess::new(TOKEN), test_timing());
    let commands = handle.take_receiver().expect("receiver");
    let cancel = CancellationToken::new();
    let task = tokio::spawn(worker.run(commands, cancel.clone()));
    let mut status = handle.subscribe();
    tokio::time::timeout(
        Duration::from_secs(10),
        status.wait_for(|s| s.state == SyncWorkerState::Retrying),
    )
    .await
    .expect("rate limited")
    .expect("status channel");

    handle.send(SyncCommand::JoinPlant);
    tokio::time::sleep(Duration::from_millis(400)).await;
    assert_eq!(
        stub.requests_to("/api/v1/sync/exchange").len(),
        1,
        "Retry-After honoured"
    );

    cancel.cancel();
    let _ = tokio::time::timeout(Duration::from_secs(5), task).await;
}

// ── Phone removal (`removal`), the worker's own steps against the stub ─────────────────────────
//
// The worker is run as a phone (`as_phone`) on any host. Whatever the server does short of its
// explicit erase marker, the phone never erases work the server has not acknowledged.

mod phone_removal {
    use super::*;
    use crate::sync::transport::removal::{self, RemovalKind, RemovalPhase};

    pub(super) const DEVICE_TOKEN: &str = "device-token-removed-phone";
    pub(super) const WIPE_CONFIRMED: &str = "/api/v1/mobile-device/wipe-confirmed";
    pub(super) const PROBE: &str = "/api/v1/activation/tenant-status";
    pub(super) const EXCHANGE: &str = "/api/v1/sync/exchange";

    /// An enrolled phone with a delta checkpoint, removed by its administrator.
    async fn removed_phone(with_token: bool) -> DatabaseConnection {
        let db = enrolled_phone(with_token).await;
        removal::record(&db, RemovalKind::Removed).await.expect("removed");
        db
    }

    /// An enrolled phone with a delta checkpoint (with its device token, or without one).
    pub(super) async fn enrolled_phone(with_token: bool) -> DatabaseConnection {
        let db = setup_db().await;
        seed_checkpoint(&db, "v2.start").await;
        if with_token {
            crate::commands::product_license::record_enrolled_claim_for_tests(
                &db,
                "tenant-1",
                "fp-phone",
                DEVICE_TOKEN,
                Some(&crate::commands::product_license::MobileEnrolmentBinding {
                    enrolment_id: "enr-1".into(),
                    person_sync_id: "person-1".into(),
                    person_label: "Amina Benali".into(),
                    site_sync_id: "site-1".into(),
                    site_label: "Usine Nord".into(),
                    enrolled_at: "2026-10-29T08:00:00Z".into(),
                }),
            )
            .await
            .expect("activated");
        }
        db
    }

    fn phone_worker(db: &DatabaseConnection, base_url: &str, root: PathBuf) -> (SyncWorker, SyncWorkerHandle) {
        let handle = SyncWorkerHandle::new();
        let worker = SyncWorker::new(
            db.clone(),
            handle.clone(),
            SyncWorkerConfig {
                api_base_url: base_url.to_string(),
                media_root: root,
                timing: test_timing(),
            },
            FixedAccess::new(TOKEN),
        )
        .expect("worker")
        .as_phone();
        (worker, handle)
    }

    pub(super) async fn outbox_status(db: &DatabaseConnection, id: i64) -> String {
        scalar(db, "SELECT status FROM sync_outbox WHERE id = ?", vec![id.into()]).await
    }

    pub(super) fn acked(req: &Recorded) -> Reply {
        ok(exchange_answer("v2.start", acks_for(req, 1), vec![], false))
    }

    /// The removal check runs on the first cycle after the app starts and again on "Sync now",
    /// not on every idle cycle (phone walk 2026-12-04: a removed phone kept reporting "up to date"
    /// until its 15-minute check).
    #[tokio::test]
    async fn the_removal_check_runs_at_start_and_on_sync_now() {
        let db = enrolled_phone(true).await;
        let stub = start_stub(|req| match req.path.as_str() {
            EXCHANGE => ok(exchange_answer("v2.start", vec![], vec![], false)),
            PROBE => ok(json!({ "tenant_id": "tenant-1", "is_initialized": true })),
            _ => status(404, json!({ "error": "not_found" })),
        })
        .await;
        let (worker, handle) = phone_worker(&db, &stub.base_url, media_root());
        let commands = handle.take_receiver().expect("receiver");
        let cancel = CancellationToken::new();
        let task = tokio::spawn(worker.run(commands, cancel.clone()));

        let probes_reach = |n: usize| {
            let stub = &stub;
            async move {
                tokio::time::timeout(Duration::from_secs(10), async {
                    while stub.requests_to(PROBE).len() < n {
                        tokio::time::sleep(Duration::from_millis(10)).await;
                    }
                })
                .await
                .is_ok()
            }
        };
        assert!(probes_reach(1).await, "asked on the first cycle after start");
        // Idle cycles run every 50 ms in tests: three more exchanges pass without asking again.
        let idle_cycles = tokio::time::timeout(Duration::from_secs(10), async {
            while stub.requests_to(EXCHANGE).len() < 4 {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await;
        assert!(idle_cycles.is_ok(), "several idle cycles ran");
        assert_eq!(stub.requests_to(PROBE).len(), 1, "not on every idle cycle");

        handle.send(SyncCommand::RunNow);
        assert!(probes_reach(2).await, "asked again on Sync now");

        cancel.cancel();
        let _ = tokio::time::timeout(Duration::from_secs(5), task).await;
    }

    #[tokio::test]
    async fn thirty_server_errors_keep_the_data_and_never_erase() {
        let db = removed_phone(true).await;
        let staged = stage_team(&db, "team-kept").await;
        let stub = start_stub(|req| match req.path.as_str() {
            EXCHANGE => status(503, json!({ "error": "unavailable" })),
            _ => status(404, json!({ "error": "not_found" })),
        })
        .await;
        let (worker, handle) = phone_worker(&db, &stub.base_url, media_root());
        for _ in 0..30 {
            let (outcome, _) = worker.cycle_once().await;
            assert!(matches!(outcome, CycleOutcome::Retry { .. }), "{outcome:?}");
        }
        assert_eq!(stub.requests_to(EXCHANGE).len(), 30);
        assert!(OUTBOX_MAX_DELIVERY_ATTEMPTS < 30);
        let status_now = outbox_status(&db, staged.id).await;
        assert!(
            status_now == "pending" || status_now == "in_flight",
            "{status_now}: never given up"
        );
        let pending = removal::pending(&db).await.expect("read").expect("still pending");
        assert!(!pending.erased);
        assert!(stub.requests_to(WIPE_CONFIRMED).is_empty());
        assert_eq!(handle.removal_status().phase, RemovalPhase::WaitingToUpload);
        assert!(crate::commands::product_license::get_activation_claim_tenant_id(&db)
            .await
            .expect("tenant")
            .is_some());
    }

    #[tokio::test]
    async fn dead_letters_from_before_are_uploaded_then_the_phone_erases_and_reads_not_activated() {
        let db = removed_phone(true).await;
        let staged = stage_team(&db, "team-dead").await;
        exec(
            &db,
            "UPDATE sync_outbox SET status = 'dead_letter', attempt_count = 25 WHERE id = ?",
            vec![staged.id.into()],
        )
        .await;
        let stub = start_stub(|req| match req.path.as_str() {
            EXCHANGE => acked(req),
            WIPE_CONFIRMED => ok(json!({ "ok": true })),
            _ => status(404, json!({ "error": "not_found" })),
        })
        .await;
        let (worker, handle) = phone_worker(&db, &stub.base_url, media_root());
        let (outcome, _) = worker.cycle_once().await;
        assert!(
            matches!(outcome, CycleOutcome::Blocked { ref reason, .. } if reason == "phone_removed"),
            "{outcome:?}"
        );

        let exchanges = stub.requests_to(EXCHANGE);
        assert_eq!(exchanges.len(), 1);
        assert_eq!(outbox_of(&exchanges[0])[0]["entity_sync_id"], "team-dead");
        let confirm = stub.requests_to(WIPE_CONFIRMED);
        assert_eq!(confirm.len(), 1);
        assert_eq!(
            confirm[0].header("authorization"),
            Some("Bearer device-token-removed-phone")
        );
        assert_eq!(confirm[0].json(), json!({}), "nothing dropped");

        let done = handle.removal_status();
        assert_eq!(done.phase, RemovalPhase::Done);
        assert_eq!(done.uploaded_count, 1);
        assert_eq!(done.uploaded_by_kind.get("teams"), Some(&1));
        assert_eq!(done.wipe_confirmed, Some(true));
        // After the erase the phone is not activated: the app shows the enrolment, never sign-in.
        assert_eq!(removal::pending(&db).await.expect("read"), None);
        assert!(crate::commands::product_license::get_activation_claim_tenant_id(&db)
            .await
            .expect("tenant")
            .is_none());
        let bootstrap = crate::commands::product_license::get_activation_bootstrap_state_in(&db, &handle.status())
            .await
            .expect("bootstrap");
        assert!(bootstrap.tenant_id.is_none());
        assert!(bootstrap.plant_join.is_none());
        assert!(bootstrap.phone_binding.is_none());
    }

    #[tokio::test]
    async fn no_device_token_with_unsent_work_keeps_the_data_and_the_lock() {
        let db = removed_phone(false).await;
        let staged = stage_team(&db, "team-no-token").await;
        let stub = start_stub(|_| status(500, json!({ "error": "unexpected" }))).await;
        let (worker, handle) = phone_worker(&db, &stub.base_url, media_root());
        let (outcome, _) = worker.cycle_once().await;
        assert!(
            matches!(outcome, CycleOutcome::Retry { ref error, .. } if error.code == "no_device_token"),
            "{outcome:?}"
        );
        assert!(stub.requests().is_empty(), "nothing sent without a token");
        assert_eq!(outbox_status(&db, staged.id).await, "pending");
        assert!(!removal::pending(&db).await.expect("read").expect("pending").erased);
        assert_eq!(handle.removal_status().phase, RemovalPhase::WaitingToUpload);
    }

    #[tokio::test]
    async fn the_photos_are_uploaded_after_their_record_and_before_the_erase() {
        let db = removed_phone(true).await;
        stage_team(&db, "team-with-photo").await;
        let bytes = b"photo of the pump".to_vec();
        let sha = crate::sync::media::content_sha256_hex(&bytes);
        let object_key = format!("prod/media/tenant-1/work_orders/wo-1/{sha}");
        let root = media_root();
        std::fs::create_dir_all(root.join("asset_photos/1")).expect("dir");
        std::fs::write(root.join("asset_photos/1/p.jpg"), &bytes).expect("file");
        crate::sync::media::upsert_media_attachment_row(
            &db,
            &crate::sync::domain::MediaAttachmentSyncPayload {
                entity_sync_id: "media-1".into(),
                row_version: 1,
                parent_entity_type: "work_orders".into(),
                parent_entity_sync_id: "wo-1".into(),
                content_sha256: sha.clone(),
                mime_type: "image/jpeg".into(),
                byte_size: i64::try_from(bytes.len()).expect("size"),
                object_key: object_key.clone(),
                file_name: "p.jpg".into(),
                relative_path: Some("asset_photos/1/p.jpg".into()),
                capture_meta_json: None,
                updated_at: None,
            },
        )
        .await
        .expect("media row");
        store::record_media_manifest(
            &db,
            &[crate::sync::domain::SyncMediaManifestItem {
                entity_sync_id: "media-1".into(),
                content_sha256: sha.clone(),
                object_key: object_key.clone(),
                byte_size: i64::try_from(bytes.len()).expect("size"),
            }],
        )
        .await
        .expect("manifest");

        let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let base = format!("http://{}", listener.local_addr().expect("addr"));
        let upload_url = format!("{base}/object-storage/photo");
        let key = object_key.clone();
        let stub = start_stub_on(listener, move |req| match req.path.as_str() {
            EXCHANGE => acked(req),
            "/api/v1/sync/media/presign-put" => ok(json!({
                "url": upload_url,
                "method": "PUT",
                "bucket": "media",
                "object_key": key,
                "expires_in_seconds": 900,
                "headers": { "x-amz-checksum-sha256": "c2lnbmVk" },
            })),
            "/object-storage/photo" => ok(json!({})),
            WIPE_CONFIRMED => ok(json!({ "ok": true })),
            _ => status(404, json!({ "error": "not_found" })),
        })
        .await;
        let (worker, handle) = phone_worker(&db, &stub.base_url, root.clone());
        worker.cycle_once().await;

        let order: Vec<String> = stub.requests().iter().map(|r| r.path.clone()).collect();
        assert_eq!(
            order,
            [
                EXCHANGE,
                "/api/v1/sync/media/presign-put",
                "/object-storage/photo",
                WIPE_CONFIRMED
            ],
            "record and manifest first, then the file, then the erase and its confirmation"
        );
        let put = &stub.requests_to("/object-storage/photo")[0];
        assert_eq!(put.body.as_bytes(), bytes.as_slice());
        assert_eq!(
            put.header("x-amz-checksum-sha256"),
            Some("c2lnbmVk"),
            "the signed header is sent"
        );
        let done = handle.removal_status();
        assert_eq!(done.phase, RemovalPhase::Done);
        assert_eq!(done.uploaded_by_kind.get("media_files"), Some(&1));
        assert_eq!(done.dropped_count, 0);
        assert!(!root.join("asset_photos").exists(), "the files go with the erase");
    }

    #[tokio::test]
    async fn a_file_already_stored_counts_as_uploaded_and_one_refused_for_good_as_dropped() {
        for (answer, uploaded, dropped) in [
            (status(409, json!({ "error": "media_already_stored" })), 1, 0),
            (status(403, json!({ "error": "media_not_from_this_device" })), 0, 1),
        ] {
            let db = removed_phone(true).await;
            let bytes = b"photo".to_vec();
            let sha = crate::sync::media::content_sha256_hex(&bytes);
            let object_key = format!("prod/media/tenant-1/work_orders/wo-2/{sha}");
            let root = media_root();
            std::fs::create_dir_all(root.join("asset_photos/2")).expect("dir");
            std::fs::write(root.join("asset_photos/2/p.jpg"), &bytes).expect("file");
            crate::sync::media::upsert_media_attachment_row(
                &db,
                &crate::sync::domain::MediaAttachmentSyncPayload {
                    entity_sync_id: "media-2".into(),
                    row_version: 1,
                    parent_entity_type: "work_orders".into(),
                    parent_entity_sync_id: "wo-2".into(),
                    content_sha256: sha.clone(),
                    mime_type: "image/jpeg".into(),
                    byte_size: 5,
                    object_key: object_key.clone(),
                    file_name: "p.jpg".into(),
                    relative_path: Some("asset_photos/2/p.jpg".into()),
                    capture_meta_json: None,
                    updated_at: None,
                },
            )
            .await
            .expect("media row");
            store::record_media_manifest(
                &db,
                &[crate::sync::domain::SyncMediaManifestItem {
                    entity_sync_id: "media-2".into(),
                    content_sha256: sha,
                    object_key,
                    byte_size: 5,
                }],
            )
            .await
            .expect("manifest");
            let reply = std::sync::Mutex::new(Some(answer));
            let stub = start_stub(move |req| match req.path.as_str() {
                "/api/v1/sync/media/presign-put" => reply
                    .lock()
                    .expect("reply")
                    .take()
                    .unwrap_or_else(|| status(500, json!({ "error": "twice" }))),
                WIPE_CONFIRMED => ok(json!({ "ok": true })),
                _ => status(404, json!({ "error": "not_found" })),
            })
            .await;
            let (worker, handle) = phone_worker(&db, &stub.base_url, root);
            worker.cycle_once().await;
            let done = handle.removal_status();
            assert_eq!(done.phase, RemovalPhase::Done, "{done:?}");
            assert_eq!(done.uploaded_by_kind.get("media_files").copied().unwrap_or(0), uploaded);
            assert_eq!(done.dropped_by_kind.get("media_files").copied().unwrap_or(0), dropped);
            let body = stub.requests_to(WIPE_CONFIRMED)[0].json();
            if dropped > 0 {
                assert_eq!(
                    body,
                    json!({ "dropped": { "total": 1, "by_kind": { "media_files": 1 } } })
                );
            } else {
                assert_eq!(body, json!({}));
            }
        }
    }

    #[tokio::test]
    async fn a_file_refused_without_the_servers_word_is_kept_and_nothing_is_erased() {
        const PRESIGN: &str = "/api/v1/sync/media/presign-put";
        const PUT: &str = "/object-storage/photo";
        // A proxy's 404 page in front of the presign route; object storage's own 400
        // (RequestTimeout): neither is the server's `media_not_from_this_device`.
        for (refused_path, body) in [
            (PRESIGN, b"<html>Not Found</html>".to_vec()),
            (PUT, b"<Error><Code>RequestTimeout</Code></Error>".to_vec()),
        ] {
            let db = removed_phone(true).await;
            let bytes = b"photo".to_vec();
            let sha = crate::sync::media::content_sha256_hex(&bytes);
            let object_key = format!("prod/media/tenant-1/work_orders/wo-3/{sha}");
            let root = media_root();
            std::fs::create_dir_all(root.join("asset_photos/3")).expect("dir");
            std::fs::write(root.join("asset_photos/3/p.jpg"), &bytes).expect("file");
            crate::sync::media::upsert_media_attachment_row(
                &db,
                &crate::sync::domain::MediaAttachmentSyncPayload {
                    entity_sync_id: "media-3".into(),
                    row_version: 1,
                    parent_entity_type: "work_orders".into(),
                    parent_entity_sync_id: "wo-3".into(),
                    content_sha256: sha.clone(),
                    mime_type: "image/jpeg".into(),
                    byte_size: 5,
                    object_key: object_key.clone(),
                    file_name: "p.jpg".into(),
                    relative_path: Some("asset_photos/3/p.jpg".into()),
                    capture_meta_json: None,
                    updated_at: None,
                },
            )
            .await
            .expect("media row");
            store::record_media_manifest(
                &db,
                &[crate::sync::domain::SyncMediaManifestItem {
                    entity_sync_id: "media-3".into(),
                    content_sha256: sha,
                    object_key: object_key.clone(),
                    byte_size: 5,
                }],
            )
            .await
            .expect("manifest");
            let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
            let upload_url = format!("http://{}{PUT}", listener.local_addr().expect("addr"));
            let key = object_key.clone();
            let stub = start_stub_on(listener, move |req| match req.path.as_str() {
                path if path == refused_path => Reply::Bytes {
                    status: if path == PRESIGN { 404 } else { 400 },
                    body: body.clone(),
                },
                PRESIGN => ok(json!({
                    "url": upload_url,
                    "method": "PUT",
                    "bucket": "media",
                    "object_key": key,
                    "expires_in_seconds": 900,
                    "headers": {},
                })),
                WIPE_CONFIRMED => ok(json!({ "ok": true })),
                _ => status(404, json!({ "error": "not_found" })),
            })
            .await;
            let (worker, handle) = phone_worker(&db, &stub.base_url, root.clone());
            for _ in 0..3 {
                let (outcome, _) = worker.cycle_once().await;
                assert!(
                    matches!(outcome, CycleOutcome::Retry { .. }),
                    "{refused_path}: {outcome:?}"
                );
            }
            assert_eq!(stub.requests_to(refused_path).len(), 3, "{refused_path}: tried again");
            let upload_status: String = scalar(
                &db,
                "SELECT status FROM sync_media_uploads WHERE object_key = ?",
                vec![object_key.into()],
            )
            .await;
            assert_eq!(upload_status, "pending", "{refused_path}: the file is kept");
            assert!(stub.requests_to(WIPE_CONFIRMED).is_empty(), "{refused_path}");
            assert!(!removal::pending(&db).await.expect("read").expect("pending").erased);
            assert_eq!(handle.removal_status().phase, RemovalPhase::WaitingToUpload);
            assert!(
                root.join("asset_photos/3/p.jpg").exists(),
                "{refused_path}: nothing erased"
            );
        }
    }

    #[tokio::test]
    async fn an_item_the_server_refuses_by_name_is_split_out_dropped_counted_and_reported() {
        let db = removed_phone(true).await;
        let good = stage_team(&db, "team-good").await;
        let refused = stage_team(&db, "team-refused").await;
        let stub = start_stub(|req| match req.path.as_str() {
            EXCHANGE if outbox_of(req).iter().any(|i| i["entity_sync_id"] == "team-refused") => {
                status(400, json!({ "error": "validation_error", "message": "bad item" }))
            }
            EXCHANGE => acked(req),
            WIPE_CONFIRMED => ok(json!({ "ok": true })),
            _ => status(404, json!({ "error": "not_found" })),
        })
        .await;
        let (worker, handle) = phone_worker(&db, &stub.base_url, media_root());
        let (outcome, _) = worker.cycle_once().await;
        assert!(matches!(outcome, CycleOutcome::Retry { .. }), "{outcome:?}");
        assert_eq!(outbox_status(&db, good.id).await, "acked");
        assert_eq!(outbox_status(&db, refused.id).await, "dead_letter");
        let sizes: Vec<usize> = stub.requests_to(EXCHANGE).iter().map(|r| outbox_of(r).len()).collect();
        // Both refused, split; the good one alone; the refused one alone; the same request
        // without it, accepted.
        assert_eq!(sizes, [2, 1, 1, 0]);
        assert!(stub.requests_to(WIPE_CONFIRMED).is_empty(), "never in the same attempt");

        worker.cycle_once().await;
        let done = handle.removal_status();
        assert_eq!(done.phase, RemovalPhase::Done);
        assert_eq!(done.uploaded_by_kind.get("teams"), Some(&1));
        assert_eq!(done.dropped_by_kind.get("teams"), Some(&1));
        assert_eq!(
            stub.requests_to(WIPE_CONFIRMED)[0].json(),
            json!({ "dropped": { "total": 1, "by_kind": { "teams": 1 } } })
        );
    }

    /// No erase, the lock kept, every item still to be sent.
    async fn assert_kept(db: &DatabaseConnection, stub: &Stub, handle: &SyncWorkerHandle, ids: &[i64]) {
        for id in ids {
            assert_eq!(outbox_status(db, *id).await, "pending", "item {id} kept");
        }
        assert!(stub.requests_to(WIPE_CONFIRMED).is_empty());
        assert!(!removal::pending(db).await.expect("read").expect("pending").erased);
        assert_eq!(handle.removal_status().phase, RemovalPhase::WaitingToUpload);
    }

    #[tokio::test]
    async fn a_refusal_without_the_servers_item_code_gives_nothing_up() {
        // A proxy's 413 page, a firewall's 400: a status without the server's JSON.
        for refusal in [413_u16, 400] {
            let db = removed_phone(true).await;
            let a = stage_team(&db, "team-a").await;
            let b = stage_team(&db, "team-b").await;
            let stub = start_stub(move |req| match req.path.as_str() {
                EXCHANGE => Reply::Bytes {
                    status: refusal,
                    body: b"<html><body>Request refused</body></html>".to_vec(),
                },
                WIPE_CONFIRMED => ok(json!({ "ok": true })),
                _ => status(404, json!({ "error": "not_found" })),
            })
            .await;
            let (worker, handle) = phone_worker(&db, &stub.base_url, media_root());
            for _ in 0..3 {
                let (outcome, _) = worker.cycle_once().await;
                assert!(matches!(outcome, CycleOutcome::Retry { .. }), "{refusal}: {outcome:?}");
            }
            assert!(
                stub.requests_to(EXCHANGE).iter().all(|r| outbox_of(r).len() == 2),
                "{refusal}: the same request again, never split"
            );
            assert_kept(&db, &stub, &handle, &[a.id, b.id]).await;
        }
    }

    #[tokio::test]
    async fn a_refusal_of_the_request_itself_keeps_every_item_and_the_lock() {
        // The server's item code, but for the request (it comes back without the item too).
        let db = removed_phone(true).await;
        let a = stage_team(&db, "team-a").await;
        let b = stage_team(&db, "team-b").await;
        let stub = start_stub(|req| match req.path.as_str() {
            EXCHANGE => status(
                400,
                json!({ "error": "validation_error", "message": "current_user_sync_ids" }),
            ),
            WIPE_CONFIRMED => ok(json!({ "ok": true })),
            _ => status(404, json!({ "error": "not_found" })),
        })
        .await;
        let (worker, handle) = phone_worker(&db, &stub.base_url, media_root());
        for _ in 0..3 {
            let (outcome, _) = worker.cycle_once().await;
            assert!(matches!(outcome, CycleOutcome::Retry { .. }), "{outcome:?}");
        }
        let exchanges = stub.requests_to(EXCHANGE);
        assert!(
            exchanges.iter().any(|r| outbox_of(r).is_empty()),
            "asked without the item"
        );
        assert_eq!(
            scalar::<i64>(
                &db,
                "SELECT COUNT(*) FROM sync_outbox WHERE status = 'dead_letter'",
                vec![]
            )
            .await,
            0
        );
        assert_kept(&db, &stub, &handle, &[a.id, b.id]).await;
    }

    #[tokio::test]
    async fn a_refused_checkpoint_is_forgotten_and_the_push_goes_again_from_zero() {
        for (refusal, code) in [
            (409_u16, "checkpoint_ahead_of_server"),
            (400, "invalid_checkpoint_token"),
        ] {
            let db = removed_phone(true).await;
            let staged = stage_team(&db, "team-after-restore").await;
            let stub = start_stub(move |req| match req.path.as_str() {
                EXCHANGE if req.json()["checkpoint_token"].is_null() => acked(req),
                EXCHANGE => status(refusal, json!({ "error": code })),
                WIPE_CONFIRMED => ok(json!({ "ok": true })),
                _ => status(404, json!({ "error": "not_found" })),
            })
            .await;
            let (worker, handle) = phone_worker(&db, &stub.base_url, media_root());
            let (outcome, _) = worker.cycle_once().await;
            assert!(matches!(outcome, CycleOutcome::Retry { .. }), "{code}: {outcome:?}");
            assert_eq!(checkpoint(&db).await, None, "{code}: forgotten");
            assert_eq!(outbox_status(&db, staged.id).await, "pending");

            worker.cycle_once().await;
            let exchanges = stub.requests_to(EXCHANGE);
            assert_eq!(exchanges.len(), 2, "{code}");
            assert_eq!(exchanges[0].json()["checkpoint_token"], "v2.start");
            assert!(
                exchanges[1].json()["checkpoint_token"].is_null(),
                "{code}: from sequence 0"
            );
            let done = handle.removal_status();
            assert_eq!(done.phase, RemovalPhase::Done, "{code}");
            assert_eq!(done.uploaded_by_kind.get("teams"), Some(&1));
            assert_eq!(done.dropped_count, 0);
        }
    }

    #[tokio::test]
    async fn a_refusal_without_the_marker_locks_keeps_the_data_and_lifts_when_accepted() {
        let db = removed_phone(true).await;
        let staged = stage_team(&db, "team-locked").await;
        let accepted = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let flag = accepted.clone();
        let stub = start_stub(move |req| match req.path.as_str() {
            EXCHANGE if flag.load(std::sync::atomic::Ordering::SeqCst) => acked(req),
            EXCHANGE => status(403, json!({ "error": "activation_revoked" })),
            PROBE if flag.load(std::sync::atomic::Ordering::SeqCst) => {
                ok(json!({ "tenant_id": "tenant-1", "is_initialized": true }))
            }
            PROBE => status(403, json!({ "error": "activation_revoked" })),
            _ => status(404, json!({ "error": "not_found" })),
        })
        .await;
        let (worker, handle) = phone_worker(&db, &stub.base_url, media_root());
        worker.cycle_once().await;
        let (outcome, _) = worker.cycle_once().await;
        assert!(
            matches!(outcome, CycleOutcome::Blocked { ref reason, .. } if reason == "phone_locked"),
            "{outcome:?}"
        );
        let status_now = handle.removal_status();
        assert_eq!(status_now.phase, RemovalPhase::Blocked);
        assert_eq!(status_now.kind, Some(RemovalKind::RevokedUnconfirmed));
        assert_eq!(outbox_status(&db, staged.id).await, "pending");
        assert!(stub.requests_to(WIPE_CONFIRMED).is_empty());
        assert!(crate::commands::product_license::get_activation_claim_tenant_id(&db)
            .await
            .expect("tenant")
            .is_some());

        accepted.store(true, std::sync::atomic::Ordering::SeqCst);
        let (outcome, _) = worker.cycle_once().await;
        assert_eq!(removal::pending(&db).await.expect("read"), None, "lock lifted");
        assert_eq!(handle.removal_status().phase, RemovalPhase::None);
        // The normal sync goes on in the same cycle: the kept work reaches the server.
        assert!(matches!(outcome, CycleOutcome::Synced { .. }), "{outcome:?}");
        assert_eq!(outbox_status(&db, staged.id).await, "acked");
    }

    #[tokio::test]
    async fn the_marker_erases_without_upload_and_counts_what_was_lost() {
        let db = removed_phone(true).await;
        stage_team(&db, "team-lost").await;
        let stub = start_stub(|req| match req.path.as_str() {
            EXCHANGE => status(
                403,
                json!({ "error": "activation_revoked", "message": "lost", "wipe": "without_upload", "reason": "lost" }),
            ),
            _ => status(404, json!({ "error": "not_found" })),
        })
        .await;
        let (worker, handle) = phone_worker(&db, &stub.base_url, media_root());
        worker.cycle_once().await;
        let done = handle.removal_status();
        assert_eq!(done.phase, RemovalPhase::Done);
        assert_eq!(done.kind, Some(RemovalKind::Revoked));
        assert_eq!(done.dropped_by_kind.get("teams"), Some(&1));
        assert!(
            stub.requests_to(WIPE_CONFIRMED).is_empty(),
            "a revoked phone confirms nothing"
        );
    }

    #[tokio::test]
    async fn a_lost_confirmation_answer_is_sent_again_and_the_marker_reads_as_confirmed() {
        let db = removed_phone(true).await;
        let sent = Arc::new(std::sync::atomic::AtomicU32::new(0));
        let count = sent.clone();
        let stub = start_stub(move |req| match req.path.as_str() {
            WIPE_CONFIRMED => {
                if count.fetch_add(1, std::sync::atomic::Ordering::SeqCst) == 0 {
                    Reply::Drop
                } else {
                    status(
                        403,
                        json!({ "error": "activation_revoked", "wipe": "without_upload", "reason": "upload_window_closed" }),
                    )
                }
            }
            _ => status(404, json!({ "error": "not_found" })),
        })
        .await;
        let (worker, handle) = phone_worker(&db, &stub.base_url, media_root());
        worker.cycle_once().await;
        assert_eq!(stub.requests_to(WIPE_CONFIRMED).len(), 2);
        assert_eq!(handle.removal_status().wipe_confirmed, Some(true));
    }
}

// ── A phone's licence refresh (`SyncWorker::refresh_when_due`) ─────────────────────────────────────

#[path = "phone_refresh_tests.rs"]
mod phone_licence_refresh;

// ── A phone's licence contact (`SyncWorker::renew_licence_contact`, `check_expired_contact`) ───────
//
// The production licence access on an enrolled phone whose licence has its real offline grace: only
// the licence server's own positive answer renews the contact, and nothing but the expired grace is
// ever lifted by it.

mod phone_licence_contact {
    use super::phone_removal::{acked, enrolled_phone, outbox_status, DEVICE_TOKEN, EXCHANGE, PROBE, WIPE_CONFIRMED};
    use super::*;
    use crate::commands::product_license::{
        edit_licence_record_for_tests, renew_phone_licence_contact, set_licence_contact_for_tests,
        stored_licence_record_for_tests, sync_activation_bearer_token, ProductLicenseActivationStatus,
    };
    use crate::sync::transport::removal::{self, RemovalKind};
    use crate::sync::transport::worker::{
        LicenseSyncAccess, BLOCKER_NOT_LICENSED, BLOCKER_OFFLINE_GRACE_EXPIRED, BLOCKER_PHONE_LOCKED,
        REMOVAL_PROBE_INTERVAL,
    };

    /// The licence default (`offline_grace_hours`).
    const GRACE_HOURS: u32 = 72;
    const LONG_AGO: &str = "2020-01-01T00:00:00+00:00";

    /// An enrolled phone (organisation `tenant-1`) whose last licence contact was at `last_contact`.
    async fn phone_last_seen(last_contact: &str) -> DatabaseConnection {
        let db = enrolled_phone(true).await;
        set_licence_contact_for_tests(&db, GRACE_HOURS, last_contact)
            .await
            .expect("last contact");
        db
    }

    fn hours_ago(hours: i64) -> String {
        (chrono::Utc::now() - chrono::Duration::hours(hours)).to_rfc3339()
    }

    /// The production worker: the licence decides the access. `phone`: on a phone, or on a PC.
    pub(super) fn licensed_worker(
        db: &DatabaseConnection,
        base_url: &str,
        timing: SyncTiming,
        phone: bool,
    ) -> (SyncWorker, SyncWorkerHandle) {
        let handle = SyncWorkerHandle::new();
        let worker = SyncWorker::new(
            db.clone(),
            handle.clone(),
            SyncWorkerConfig {
                api_base_url: base_url.to_string(),
                media_root: media_root(),
                timing,
            },
            Arc::new(LicenseSyncAccess),
        )
        .expect("worker");
        (if phone { worker.as_phone() } else { worker }, handle)
    }

    /// The server's positive tenant-status answer.
    fn accepted() -> Reply {
        ok(json!({ "tenant_id": "tenant-1", "is_initialized": true }))
    }

    pub(super) async fn stored(db: &DatabaseConnection) -> Value {
        serde_json::to_value(stored_licence_record_for_tests(db).await.expect("record")).expect("json")
    }

    /// Takes the two contact dates out of a stored record: (last success, last reconciliation).
    fn take_contact(record: &mut Value) -> (Value, Value) {
        (
            record["reconciliation"]["last_success_at"].take(),
            record["last_reconciled_at"].take(),
        )
    }

    fn is_grace_expired(outcome: &CycleOutcome) -> bool {
        matches!(outcome, CycleOutcome::Blocked { reason, .. } if reason == BLOCKER_OFFLINE_GRACE_EXPIRED)
    }

    #[tokio::test]
    async fn a_phone_that_syncs_renews_its_contact_and_nothing_else_of_its_licence() {
        let last = hours_ago(71);
        let db = phone_last_seen(&last).await;
        let mut before = stored(&db).await;
        let stub = start_stub(|req| match req.path.as_str() {
            EXCHANGE => acked(req),
            PROBE => accepted(),
            _ => status(404, json!({ "error": "not_found" })),
        })
        .await;
        let started = chrono::Utc::now();
        let (worker, _) = licensed_worker(&db, &stub.base_url, test_timing(), true);
        let (outcome, _) = worker.cycle_once().await;
        assert!(matches!(outcome, CycleOutcome::Synced { .. }), "{outcome:?}");

        let mut after = stored(&db).await;
        assert_eq!(take_contact(&mut before).0, json!(last));
        let (success, reconciled) = take_contact(&mut after);
        for date in [&success, &reconciled] {
            let renewed = chrono::DateTime::parse_from_rfc3339(date.as_str().expect("date")).expect("RFC 3339");
            assert!(renewed >= started, "{date} is the time of this check");
        }
        assert_eq!(after, before, "status, terms, token and enrolment untouched");
    }

    #[tokio::test]
    async fn a_phone_that_keeps_syncing_renews_its_contact_again_every_quarter_of_an_hour() {
        let db = phone_last_seen(&hours_ago(71)).await;
        let stub = start_stub(|req| match req.path.as_str() {
            EXCHANGE => acked(req),
            PROBE => accepted(),
            _ => status(404, json!({ "error": "not_found" })),
        })
        .await;
        let (worker, _) = licensed_worker(&db, &stub.base_url, test_timing(), true);
        worker.cycle_once().await;
        let first = take_contact(&mut stored(&db).await).0;
        worker.cycle_once().await;
        assert_eq!(take_contact(&mut stored(&db).await).0, first, "not at every cycle");

        worker.age_removal_probe(REMOVAL_PROBE_INTERVAL);
        worker.cycle_once().await;
        assert_eq!(stub.requests_to(PROBE).len(), 2);
        let second = take_contact(&mut stored(&db).await).0;
        let at = |date: &Value| chrono::DateTime::parse_from_rfc3339(date.as_str().expect("date")).expect("RFC 3339");
        assert!(at(&second) > at(&first), "{second} after {first}");
    }

    #[tokio::test]
    async fn past_the_grace_an_accepted_phone_syncs_again_in_the_same_cycle() {
        let db = phone_last_seen(LONG_AGO).await;
        let staged = stage_team(&db, "team-after-grace").await;
        assert_eq!(sync_activation_bearer_token(&db).await.expect("token"), None, "blocked");
        let stub = start_stub(|req| match req.path.as_str() {
            EXCHANGE => acked(req),
            PROBE => accepted(),
            _ => status(404, json!({ "error": "not_found" })),
        })
        .await;
        let (worker, handle) = licensed_worker(&db, &stub.base_url, test_timing(), true);
        let (outcome, _) = worker.cycle_once().await;
        assert!(matches!(outcome, CycleOutcome::Synced { .. }), "{outcome:?}");
        assert_eq!(handle.status().blocker, None);
        assert_eq!(outbox_status(&db, staged.id).await, "acked", "the kept work left");

        let requests = stub.requests();
        assert_eq!(requests[0].path, PROBE, "asked before anything else");
        assert_eq!(
            requests[0].header("authorization"),
            Some(format!("Bearer {DEVICE_TOKEN}").as_str())
        );
        assert_eq!(stub.requests_to(PROBE).len(), 1, "asked once, also for the removal");
        assert_eq!(
            sync_activation_bearer_token(&db).await.expect("token").as_deref(),
            Some(DEVICE_TOKEN)
        );
    }

    #[tokio::test]
    async fn past_the_grace_a_refusal_or_no_licence_answer_renews_nothing() {
        let answers: [(&str, fn() -> Reply); 11] = [
            ("licence revoked", || status(403, json!({ "error": "license_revoked" }))),
            ("licence expired", || status(403, json!({ "error": "license_expired" }))),
            ("organisation inactive", || {
                status(403, json!({ "error": "tenant_inactive" }))
            }),
            ("token replaced", || status(401, json!({ "error": "token_superseded" }))),
            ("rate limited", || status(429, json!({ "error": "rate_limited" }))),
            ("server error", || status(500, json!({ "error": "internal_error" }))),
            ("server down", || status(503, json!({ "error": "unavailable" }))),
            ("no answer", || Reply::Drop),
            ("a portal's page", || Reply::Bytes {
                status: 200,
                body: b"<html>Sign in to the network</html>".to_vec(),
            }),
            ("no organisation named", || ok(json!({ "is_initialized": true }))),
            ("another organisation", || {
                ok(json!({ "tenant_id": "tenant-2", "is_initialized": true }))
            }),
        ];
        for (case, answer) in answers {
            let db = phone_last_seen(LONG_AGO).await;
            let staged = stage_team(&db, "team-kept").await;
            let before = stored(&db).await;
            let stub = start_stub(move |req| match req.path.as_str() {
                PROBE => answer(),
                _ => status(404, json!({ "error": "not_found" })),
            })
            .await;
            let (worker, handle) = licensed_worker(&db, &stub.base_url, test_timing(), true);
            for cycle in 1..=2_usize {
                let (outcome, _) = worker.cycle_once().await;
                assert!(is_grace_expired(&outcome), "{case}: {outcome:?}");
                assert!(
                    stub.requests_to(PROBE).len() >= cycle,
                    "{case}: asked at each blocked re-check"
                );
            }
            assert_eq!(handle.status().blocker.as_deref(), Some(BLOCKER_OFFLINE_GRACE_EXPIRED));
            assert!(stub.requests_to(EXCHANGE).is_empty(), "{case}: nothing synced");
            assert_eq!(stored(&db).await, before, "{case}: nothing renewed");
            assert_eq!(removal::pending(&db).await.expect("read"), None, "{case}");
            assert_eq!(outbox_status(&db, staged.id).await, "pending", "{case}: work kept");
        }
    }

    #[tokio::test]
    async fn past_the_grace_an_offline_phone_stays_blocked() {
        let db = phone_last_seen(LONG_AGO).await;
        let before = stored(&db).await;
        // Nothing listens there.
        let (worker, _) = licensed_worker(&db, "http://127.0.0.1:9", test_timing(), true);
        let (outcome, _) = worker.cycle_once().await;
        assert!(is_grace_expired(&outcome), "{outcome:?}");
        assert_eq!(stored(&db).await, before);
    }

    #[tokio::test]
    async fn past_the_grace_a_phone_blocked_offline_asks_again_when_the_network_returns() {
        let db = phone_last_seen(LONG_AGO).await;
        let stub = start_stub(|_| status(503, json!({ "error": "unavailable" }))).await;
        let timing = SyncTiming {
            blocked_recheck: Duration::from_secs(600),
            ..test_timing()
        };
        let (worker, handle) = licensed_worker(&db, &stub.base_url, timing, true);
        let commands = handle.take_receiver().expect("receiver");
        let cancel = CancellationToken::new();
        let task = tokio::spawn(worker.run(commands, cancel.clone()));
        let mut status_now = handle.subscribe();
        tokio::time::timeout(
            Duration::from_secs(10),
            status_now.wait_for(|s| s.state == SyncWorkerState::Blocked),
        )
        .await
        .expect("blocked")
        .expect("status channel");

        stub.set_handler(|req| match req.path.as_str() {
            EXCHANGE => acked(req),
            PROBE => accepted(),
            _ => status(404, json!({ "error": "not_found" })),
        });
        handle.send(SyncCommand::NetworkOnline);
        tokio::time::timeout(
            Duration::from_secs(10),
            status_now.wait_for(|s| s.state == SyncWorkerState::Idle),
        )
        .await
        .expect("synced long before the ten-minute re-check")
        .expect("status channel");

        cancel.cancel();
        let _ = tokio::time::timeout(Duration::from_secs(5), task).await;
    }

    /// Unanswered checks slow down, and once the server accepts the phone, sync retries as if they
    /// had never happened.
    #[tokio::test]
    async fn past_the_grace_unanswered_checks_slow_down_and_do_not_delay_the_sync_after_them() {
        let db = phone_last_seen(LONG_AGO).await;
        let stub = start_stub(|_| status(503, json!({ "error": "unavailable" }))).await;
        let timing = SyncTiming {
            blocked_recheck: Duration::from_secs(60),
            retry_base: Duration::from_secs(2),
            retry_max: Duration::from_secs(300),
            ..test_timing()
        };
        let (worker, handle) = licensed_worker(&db, &stub.base_url, timing, true);
        let mut waits = Vec::new();
        for _ in 0..5 {
            let (outcome, wait) = worker.cycle_once().await;
            assert!(is_grace_expired(&outcome), "{outcome:?}");
            waits.push(wait);
        }
        assert!(waits[0] <= Duration::from_secs(75), "{waits:?}");
        assert!(waits[4] >= Duration::from_secs(225), "{waits:?}");
        assert!(waits.iter().all(|w| *w <= Duration::from_secs(300)), "{waits:?}");

        stub.set_handler(|req| match req.path.as_str() {
            PROBE => accepted(),
            _ => status(503, json!({ "error": "unavailable" })),
        });
        let (outcome, wait) = worker.cycle_once().await;
        assert!(matches!(outcome, CycleOutcome::Retry { .. }), "{outcome:?}");
        assert_eq!(handle.status().consecutive_failures, 1, "the sync's own first failure");
        assert!(wait <= Duration::from_secs(3), "{wait:?}");
    }

    /// The entitlement of the licence ran out too (`LicenseSyncAccess` then answers "not licensed"
    /// before it looks at the grace).
    async fn expire_entitlement(db: &DatabaseConnection) {
        exec(
            db,
            "INSERT INTO entitlement_envelopes (envelope_id, lineage_version, issuer, key_id, signature_alg, tier,
                 state, channel, machine_slots, feature_flags_json, capabilities_json, policy_json, issued_at,
                 valid_from, valid_until, offline_grace_until, payload_hash, signature, verified_at,
                 verification_result)
             VALUES ('env-expired', 1, 'test', 'test', 'ed25519', 'professional', 'active', 'stable', 5, '{}', '{}',
                 '{}', '2019-01-01T00:00:00Z', '2019-01-01T00:00:00Z', '2020-01-01T00:00:00Z',
                 '2020-01-04T00:00:00Z', 'hash', 'signature', '2019-01-01T00:00:00Z', 'verified')",
            vec![],
        )
        .await;
    }

    #[tokio::test]
    async fn past_the_grace_with_an_expired_entitlement_the_phone_still_asks_but_never_syncs() {
        let db = phone_last_seen(LONG_AGO).await;
        expire_entitlement(&db).await;
        let before = stored(&db).await;
        let stub = start_stub(|_| status(503, json!({ "error": "unavailable" }))).await;
        let timing = SyncTiming {
            blocked_recheck: Duration::from_secs(600),
            ..test_timing()
        };
        let (worker, handle) = licensed_worker(&db, &stub.base_url, timing, true);
        let (outcome, _) = worker.cycle_once().await;
        assert!(
            matches!(&outcome, CycleOutcome::Blocked { reason, .. } if reason == BLOCKER_NOT_LICENSED),
            "{outcome:?}"
        );
        assert_eq!(stub.requests_to(PROBE).len(), 1, "asked all the same");
        assert_eq!(stored(&db).await, before);

        // The return of the network brings the next check forward for this phone too.
        let commands = handle.take_receiver().expect("receiver");
        let cancel = CancellationToken::new();
        let task = tokio::spawn(worker.run(commands, cancel.clone()));
        let probes_reach = |n: usize| {
            let stub = &stub;
            async move {
                tokio::time::timeout(Duration::from_secs(10), async {
                    while stub.requests_to(PROBE).len() < n {
                        tokio::time::sleep(Duration::from_millis(10)).await;
                    }
                })
                .await
                .is_ok()
            }
        };
        assert!(probes_reach(2).await, "the running worker's first cycle");
        stub.set_handler(|_| accepted());
        handle.send(SyncCommand::NetworkOnline);
        assert!(probes_reach(3).await, "long before the ten-minute re-check");
        let renewed = tokio::time::timeout(Duration::from_secs(10), async {
            while stored(&db).await == before {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await;
        assert!(renewed.is_ok(), "contact renewed: the licence screen opens");
        cancel.cancel();
        let _ = tokio::time::timeout(Duration::from_secs(5), task).await;
        assert!(
            stub.requests_to(EXCHANGE).is_empty(),
            "the entitlement still stops sync"
        );
    }

    #[tokio::test]
    async fn past_the_grace_with_an_expired_entitlement_a_removal_is_still_learned() {
        let db = phone_last_seen(LONG_AGO).await;
        expire_entitlement(&db).await;
        let stub = start_stub(|_| status(403, json!({ "error": "device_wipe_required" }))).await;
        let (worker, _) = licensed_worker(&db, &stub.base_url, test_timing(), true);
        let (_, wait) = worker.cycle_once().await;
        assert_eq!(wait, Duration::ZERO, "the removal starts at once");
        let pending = removal::pending(&db).await.expect("read").expect("removal recorded");
        assert_eq!(pending.kind, RemovalKind::Removed);
    }

    /// Only the licence server's own answer lifts the lock of a phone refused without the erase marker.
    #[tokio::test]
    async fn past_the_grace_a_locked_phone_accepted_again_is_unlocked_renewed_and_syncs() {
        let db = phone_last_seen(LONG_AGO).await;
        removal::record(&db, RemovalKind::RevokedUnconfirmed)
            .await
            .expect("locked");
        let staged = stage_team(&db, "team-locked").await;
        let before = stored(&db).await;
        let others: [fn() -> Reply; 3] = [
            || Reply::Bytes {
                status: 200,
                body: b"<html>Sign in to the network</html>".to_vec(),
            },
            || ok(json!({ "is_initialized": true })),
            || ok(json!({ "tenant_id": "tenant-2", "is_initialized": true })),
        ];
        let stub = start_stub(|_| status(503, json!({ "error": "unavailable" }))).await;
        let (worker, _) = licensed_worker(&db, &stub.base_url, test_timing(), true);
        for other in others {
            stub.set_handler(move |_| other());
            let (outcome, _) = worker.cycle_once().await;
            assert!(
                matches!(&outcome, CycleOutcome::Blocked { reason, .. } if reason == BLOCKER_PHONE_LOCKED),
                "{outcome:?}"
            );
            assert!(removal::pending(&db).await.expect("read").is_some(), "still locked");
            assert_eq!(stored(&db).await, before);
        }

        stub.set_handler(|req| match req.path.as_str() {
            EXCHANGE => acked(req),
            PROBE => accepted(),
            _ => status(404, json!({ "error": "not_found" })),
        });
        let (outcome, _) = worker.cycle_once().await;
        assert!(matches!(outcome, CycleOutcome::Synced { .. }), "{outcome:?}");
        assert_eq!(removal::pending(&db).await.expect("read"), None, "lock lifted");
        assert_ne!(stored(&db).await, before, "contact renewed");
        assert_eq!(outbox_status(&db, staged.id).await, "acked");
    }

    /// The token is replaced (a new activation) while the server answers for the old one.
    #[tokio::test]
    async fn an_answer_for_a_token_replaced_meanwhile_renews_nothing() {
        const NEW_TOKEN: &str = "device-token-new";
        let db = phone_last_seen(LONG_AGO).await;
        let (release, until) = tokio::sync::oneshot::channel();
        let mut until = Some(until);
        let stub = start_stub(move |req| match req.path.as_str() {
            EXCHANGE => acked(req),
            PROBE => match until.take() {
                Some(until) => Reply::Held {
                    until,
                    then: Box::new(accepted()),
                },
                None => accepted(),
            },
            _ => status(404, json!({ "error": "not_found" })),
        })
        .await;
        let (worker, _) = licensed_worker(&db, &stub.base_url, test_timing(), true);
        let ((outcome, _), replaced) = tokio::join!(worker.cycle_once(), async {
            while stub.requests_to(PROBE).is_empty() {
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
            edit_licence_record_for_tests(&db, |record| {
                if let Some(claim) = record.activation_claim.as_mut() {
                    claim.activation_token = NEW_TOKEN.to_string();
                }
            })
            .await
            .expect("token replaced");
            let replaced = stored(&db).await;
            release.send(()).expect("answer released");
            replaced
        });
        assert!(is_grace_expired(&outcome), "{outcome:?}");
        assert_eq!(stored(&db).await, replaced, "the old token's answer renews nothing");
        assert!(stub.requests_to(EXCHANGE).is_empty());

        let (outcome, _) = worker.cycle_once().await;
        assert!(matches!(outcome, CycleOutcome::Synced { .. }), "{outcome:?}");
        assert_eq!(
            stub.requests_to(PROBE)[1].header("authorization"),
            Some(format!("Bearer {NEW_TOKEN}").as_str()),
            "asked again with the new one"
        );
    }

    #[tokio::test]
    async fn past_the_grace_a_removed_phone_still_uploads_then_erases_itself() {
        let db = phone_last_seen(LONG_AGO).await;
        let staged = stage_team(&db, "team-last-work").await;
        let before = stored(&db).await;
        let stub = start_stub(|req| match req.path.as_str() {
            PROBE => status(403, json!({ "error": "device_wipe_required" })),
            EXCHANGE => acked(req),
            WIPE_CONFIRMED => ok(json!({ "ok": true })),
            _ => status(404, json!({ "error": "not_found" })),
        })
        .await;
        let (worker, _) = licensed_worker(&db, &stub.base_url, test_timing(), true);
        let (outcome, wait) = worker.cycle_once().await;
        assert!(is_grace_expired(&outcome), "{outcome:?}");
        assert_eq!(wait, Duration::ZERO, "the removal starts at once");
        assert_eq!(stored(&db).await, before, "a removed phone renews nothing");
        assert_eq!(outbox_status(&db, staged.id).await, "pending");
        let pending = removal::pending(&db).await.expect("read").expect("removal recorded");
        assert_eq!(pending.kind, RemovalKind::Removed);

        let (outcome, _) = worker.cycle_once().await;
        assert!(
            matches!(outcome, CycleOutcome::Blocked { ref reason, .. } if reason == "phone_removed"),
            "{outcome:?}"
        );
        assert_eq!(
            outbox_of(&stub.requests_to(EXCHANGE)[0])[0]["entity_sync_id"],
            "team-last-work"
        );
        assert_eq!(stub.requests_to(WIPE_CONFIRMED).len(), 1);
        assert!(stored_licence_record_for_tests(&db).await.is_err(), "erased");
    }

    #[tokio::test]
    async fn past_the_grace_a_revoked_phone_locks_or_erases_as_the_server_says() {
        for (answer, kind) in [
            (
                json!({ "error": "activation_revoked" }),
                RemovalKind::RevokedUnconfirmed,
            ),
            (
                json!({ "error": "activation_revoked", "wipe": "without_upload", "reason": "lost" }),
                RemovalKind::Revoked,
            ),
        ] {
            let db = phone_last_seen(LONG_AGO).await;
            let before = stored(&db).await;
            let stub = start_stub(move |_| status(403, answer.clone())).await;
            let (worker, _) = licensed_worker(&db, &stub.base_url, test_timing(), true);
            let (outcome, _) = worker.cycle_once().await;
            assert!(is_grace_expired(&outcome), "{kind:?}: {outcome:?}");
            let pending = removal::pending(&db).await.expect("read").expect("removal recorded");
            assert_eq!(pending.kind, kind);
            assert_eq!(stored(&db).await, before, "{kind:?}: nothing renewed");
        }
    }

    /// A contact ends the expired grace and nothing else: a denial recorded in the licence, or the
    /// sync server's refusal of this token, stays.
    #[tokio::test]
    async fn a_contact_never_lifts_another_denial() {
        for denial in [
            ProductLicenseActivationStatus::Uninitialized,
            ProductLicenseActivationStatus::PendingOnlineValidation,
            ProductLicenseActivationStatus::DeniedRevoked,
            ProductLicenseActivationStatus::DeniedExpired,
            ProductLicenseActivationStatus::DeniedSlotLimit,
            ProductLicenseActivationStatus::DeniedForceUpdateRequired,
            ProductLicenseActivationStatus::DeniedInvalid,
            ProductLicenseActivationStatus::DeniedOfflineGraceExpired,
        ] {
            let db = phone_last_seen(LONG_AGO).await;
            edit_licence_record_for_tests(&db, |record| record.status = denial.clone())
                .await
                .expect("denial stored");
            let before = stored(&db).await;
            let stub = start_stub(|_| accepted()).await;
            let (worker, _) = licensed_worker(&db, &stub.base_url, test_timing(), true);
            let (outcome, _) = worker.cycle_once().await;
            assert!(
                !matches!(outcome, CycleOutcome::Synced { .. }),
                "{denial:?}: {outcome:?}"
            );
            assert!(!renew_phone_licence_contact(&db, DEVICE_TOKEN, "tenant-1")
                .await
                .expect("renewal"));
            assert_eq!(stored(&db).await, before, "{denial:?} stays");
            assert_eq!(sync_activation_bearer_token(&db).await.expect("token"), None);
        }

        let db = phone_last_seen(LONG_AGO).await;
        store::set_refused(&db, &hash_payload(DEVICE_TOKEN), BLOCKER_ACTIVATION_REFUSED)
            .await
            .expect("refused");
        let stub = start_stub(|_| accepted()).await;
        let (worker, _) = licensed_worker(&db, &stub.base_url, test_timing(), true);
        let (outcome, _) = worker.cycle_once().await;
        assert!(
            matches!(&outcome, CycleOutcome::Blocked { reason, .. } if reason == BLOCKER_ACTIVATION_REFUSED),
            "{outcome:?}"
        );
        assert!(
            stub.requests_to(EXCHANGE).is_empty(),
            "the refused token is not sent to sync"
        );
    }

    /// The answer counts for the activation it was given for: another token or organisation stored
    /// meanwhile (reset, new enrolment) is not renewed by it.
    #[tokio::test]
    async fn an_answer_for_another_activation_renews_nothing() {
        let db = phone_last_seen(LONG_AGO).await;
        let before = stored(&db).await;
        for (token, tenant) in [
            ("an-earlier-token", "tenant-1"),
            (DEVICE_TOKEN, "tenant-2"),
            (DEVICE_TOKEN, ""),
        ] {
            assert!(
                !renew_phone_licence_contact(&db, token, tenant).await.expect("renewal"),
                "{token} / {tenant}"
            );
        }
        assert_eq!(stored(&db).await, before);
        assert!(renew_phone_licence_contact(&db, DEVICE_TOKEN, "tenant-1")
            .await
            .expect("renewal"));

        let empty = setup_db().await;
        assert!(!renew_phone_licence_contact(&empty, DEVICE_TOKEN, "tenant-1")
            .await
            .expect("no activation"));
    }

    /// A PC renews its contact with its licence screen's policy refresh, never here.
    #[tokio::test]
    async fn a_pc_past_its_grace_asks_nothing_and_stays_blocked() {
        let db = phone_last_seen(LONG_AGO).await;
        let before = stored(&db).await;
        let stub = start_stub(|_| accepted()).await;
        let (worker, _) = licensed_worker(&db, &stub.base_url, test_timing(), false);
        for _ in 0..2 {
            let (outcome, _) = worker.cycle_once().await;
            assert!(is_grace_expired(&outcome), "{outcome:?}");
        }
        assert!(stub.requests().is_empty(), "no request");
        assert_eq!(stored(&db).await, before);

        let last = hours_ago(71);
        let db = phone_last_seen(&last).await;
        let stub = start_stub(|req| match req.path.as_str() {
            EXCHANGE => acked(req),
            _ => accepted(),
        })
        .await;
        let (worker, _) = licensed_worker(&db, &stub.base_url, test_timing(), false);
        let (outcome, _) = worker.cycle_once().await;
        assert!(matches!(outcome, CycleOutcome::Synced { .. }), "{outcome:?}");
        assert!(stub.requests_to(PROBE).is_empty());
        assert_eq!(
            take_contact(&mut stored(&db).await).0,
            json!(last),
            "sync alone renews nothing"
        );
    }
}
