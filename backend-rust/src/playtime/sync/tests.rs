use super::config::SyncConfig;
use super::*;
use crate::playtime::db::{DbState, db_path};
use ring::digest::{SHA256, digest};
use serde_json::json;
use std::{
    collections::{HashMap, HashSet},
    fs,
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex as StdMutex,
        atomic::{AtomicU64, Ordering},
    },
    time::Duration,
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpListener,
    time::{sleep, timeout},
};
use tokio_util::sync::CancellationToken;

static NEXT: AtomicU64 = AtomicU64::new(0);
const DEVICE_A: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const DEVICE_B: &str = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const DEVICE_C: &str = "cccccccccccccccccccccccccccccccc";

#[test]
fn sync_default_folder_sits_in_the_plugin_data_folder() {
    let folder_id = syncthing::folder_id_for_account("100");
    let root = Path::new("/home/deck/homebrew/data/Decky-Metadata/playtime");
    assert_eq!(
        default_sync_folder_path(root, &folder_id).unwrap(),
        Path::new("/home/deck/homebrew/data/Decky-Metadata/playtime-sync").join(&folder_id),
    );
    // No runtime dir means no safe place to create the folder.
    assert!(default_sync_folder_path(Path::new(""), &folder_id).is_err());
}

#[test]
fn sync_config_round_trips_as_json() {
    let root = TestRoot::new();
    let path = config::config_path(root.path(), "100");
    let mut expected = SyncConfig::default();
    expected.mode = "r2".to_owned();
    expected.r2.configured = true;
    expected
        .r2
        .etags
        .insert(DEVICE_B.to_owned(), "\"etag\"".to_owned());
    expected.last_publish_at = Some(123);
    config::save(&path, &expected).unwrap();
    assert_eq!(config::load(&path).unwrap(), expected);
}

struct TestRoot(PathBuf);

impl TestRoot {
    fn new() -> Self {
        let path = std::env::temp_dir().join(format!(
            "playtime-sync-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed),
        ));
        fs::create_dir_all(&path).unwrap();
        Self(path)
    }

    fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for TestRoot {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

async fn active_db(root: &Path, user: &str, device_id: &str, game: &str, seconds: f64) -> DbState {
    let db = DbState::default();
    db.set_device_id(device_id);
    db.set_current_user(root, user).await.unwrap();
    if seconds != 0.0 {
        db.apply_manual_time_correction(vec![(game.to_owned(), format!("Game {game}"), seconds)])
            .await
            .unwrap();
    }
    db
}

async fn total_for_device(db: &DbState, user: &str, device_id: &str) -> f64 {
    let device_id = device_id.to_owned();
    db.with_conn_for_user(user.to_owned(), move |connection| {
        connection
            .query_row(
                "SELECT COALESCE(SUM(duration), 0) FROM play_time WHERE device_id=?1",
                [&device_id],
                |row| row.get(0),
            )
            .map_err(|error| error.to_string())
    })
    .await
    .unwrap()
}

fn test_r2_config(endpoint: String) -> r2::R2Config {
    r2::R2Config {
        account_id: None,
        endpoint: Some(endpoint),
        bucket: "playtime-test".to_owned(),
        access_key_id: "abcd-test-key".to_owned(),
        secret_access_key: "test-secret-never-returned".to_owned(),
    }
}

#[tokio::test]
async fn sync_rpc_errors_without_active_user() {
    let root = TestRoot::new();
    let state = crate::state::AppState::new(decky_plugin::Env {
        plugin_runtime_dir: root.path().join("runtime"),
        ..Default::default()
    })
    .unwrap();
    let device_id = state.playtime.db.device_id();
    assert_eq!(device_id.len(), 32);
    assert!(
        device_id
            .bytes()
            .all(|byte| byte.is_ascii_hexdigit() && !byte.is_ascii_uppercase())
    );
    let result = dispatch(Arc::clone(&state), "playtime_sync_status", Vec::new()).await;
    assert_eq!(result.unwrap_err(), "playtime_no_user");
    state.playtime.shutdown().await;
}

#[tokio::test]
async fn sync_cycle_errors_are_saved_in_account_config() {
    let root = TestRoot::new();
    let runtime = root.path().join("runtime");
    let db = active_db(&runtime, "100", DEVICE_A, "0", 0.0).await;
    let sync = SyncState::new(runtime.clone());
    let mut config = SyncConfig::default();
    config.mode = "folder".to_owned();
    config::save(&config::config_path(&runtime, "100"), &config).unwrap();
    assert_eq!(
        sync.run_now(&db, "100").await.err().unwrap(),
        "Sync folder path is not configured"
    );
    assert_eq!(
        config::load(&config::config_path(&runtime, "100"))
            .unwrap()
            .last_error
            .as_deref(),
        Some("Sync folder path is not configured")
    );
    db.shutdown().await;
}

#[tokio::test]
async fn device_name_is_validated_saved_and_reported() {
    let root = TestRoot::new();
    let runtime = root.path().join("runtime");
    let db = active_db(&runtime, "100", DEVICE_A, "0", 0.0).await;
    let sync = SyncState::new(runtime.clone());
    assert_eq!(
        sync.set_device_name(&db, "100", &json!("  Living room PC  ")).await.unwrap(),
        json!({"device_name": "Living room PC"})
    );
    let status = sync.status(&db, "100").await.unwrap();
    assert_eq!(status["device_name"], "Living room PC");
    assert!(status["default_device_name"].is_string());
    assert_eq!(
        sync.set_device_name(&db, "100", &json!("Deck\n2")).await.unwrap_err(),
        "invalid_device_name"
    );
    assert_eq!(
        sync.set_device_name(&db, "100", &json!("x".repeat(65))).await.unwrap_err(),
        "invalid_device_name"
    );
    assert_eq!(
        sync.set_device_name(&db, "100", &json!("   ")).await.unwrap(),
        json!({"device_name": null})
    );
    assert_eq!(
        config::load(&config::config_path(&runtime, "100")).unwrap().device_name,
        None
    );
    db.shutdown().await;
}

#[tokio::test]
async fn r2_import_rejects_bad_files_and_saves_credentials_private() {
    use std::os::unix::fs::{PermissionsExt, symlink};

    let root = TestRoot::new();
    let sync = SyncState::new(root.path().join("runtime"));
    let valid = json!({
        "endpoint": "https://s3.example.test",
        "bucket": "playtime-test",
        "accessKeyId": "abcd-secret-key",
        "secretAccessKey": "very-secret-value",
    });
    let invalid_json = root.path().join("invalid.json");
    fs::write(&invalid_json, b"{").unwrap();
    assert!(sync.import_r2_config("100", &invalid_json).await.is_err());

    let too_large = root.path().join("large.json");
    fs::write(&too_large, vec![b' '; MAX_R2_CONFIG_BYTES as usize + 1]).unwrap();
    assert!(sync.import_r2_config("100", &too_large).await.is_err());

    let target = root.path().join("target.json");
    fs::write(&target, serde_json::to_vec(&valid).unwrap()).unwrap();
    let link = root.path().join("link.json");
    symlink(&target, &link).unwrap();
    assert!(sync.import_r2_config("100", &link).await.is_err());

    let source = root.path().join("valid.json");
    let account = account_dir(&sync.runtime_root, "100");
    fs::create_dir_all(account.join("r2-peers")).unwrap();
    fs::write(account.join("r2-peers").join(format!("{DEVICE_B}.db")), b"cached").unwrap();
    let mut old_config = SyncConfig::default();
    old_config.r2.configured = true;
    old_config.r2.etags.insert(DEVICE_B.to_owned(), "\"old\"".to_owned());
    config::save(&account.join("sync.json"), &old_config).unwrap();
    fs::write(&source, serde_json::to_vec(&valid).unwrap()).unwrap();
    let summary = sync.import_r2_config("100", &source).await.unwrap();
    assert_eq!(summary["bucket"], "playtime-test");
    assert_eq!(summary["access_key_prefix"], "abcd");
    assert!(!summary.to_string().contains("very-secret-value"));
    let account = account_dir(&sync.runtime_root, "100");
    let mode = fs::metadata(account.join("r2.json"))
        .unwrap()
        .permissions()
        .mode()
        & 0o777;
    assert_eq!(mode, 0o600);
    let config = config::load(&account.join("sync.json")).unwrap();
    assert_eq!(config.mode, "r2");
    assert!(config.r2.configured);
    assert!(config.r2.etags.is_empty());
    assert!(!account.join("r2-peers").exists());
}
#[tokio::test]
async fn missing_r2_credentials_do_not_hide_status_or_disconnect() {
    let root = TestRoot::new();
    let runtime = root.path().join("runtime");
    let db = active_db(&runtime, "100", DEVICE_A, "1", 0.0).await;
    let sync = SyncState::new(runtime.clone());
    let account = account_dir(&runtime, "100");
    let peer_dir = account.join("r2-peers");
    fs::create_dir_all(&peer_dir).unwrap();
    fs::write(peer_dir.join(format!("{DEVICE_B}.db")), b"cached").unwrap();
    let mut config = SyncConfig {
        mode: "r2".to_owned(),
        ..SyncConfig::default()
    };
    config.r2.configured = true;
    config.r2.etags.insert(DEVICE_B.to_owned(), "\"etag\"".to_owned());
    config::save(&account.join("sync.json"), &config).unwrap();

    let status = sync.status(&db, "100").await.unwrap();
    assert_eq!(status["mode"], "r2");
    assert_eq!(status["r2"]["configured"], false);
    sync.disconnect("100").await.unwrap();
    let config = config::load(&account.join("sync.json")).unwrap();
    assert_eq!(config.mode, "none");
    assert!(config.r2.etags.is_empty());
    assert!(!peer_dir.exists());
    db.shutdown().await;
}

#[tokio::test]
async fn folder_cycle_publishes_and_imports_between_databases() {
    let root_a = TestRoot::new();
    let root_b = TestRoot::new();
    let shared = TestRoot::new();
    let db_a = active_db(root_a.path(), "100", DEVICE_A, "1", 7200.0).await;
    let db_b = active_db(root_b.path(), "100", DEVICE_B, "2", 1800.0).await;
    let mut config_a = SyncConfig::default();
    config_a.mode = "folder".to_owned();
    config_a.folder.path = Some(shared.path().to_path_buf());
    let mut config_b = config_a.clone();

    let first = engine::run(&db_a, root_a.path(), "100", DEVICE_A, &mut config_a)
        .await
        .unwrap();
    assert!(first.published);
    let second = engine::run(&db_b, root_b.path(), "100", DEVICE_B, &mut config_b)
        .await
        .unwrap();
    assert!(second.published);
    let third = engine::run(&db_a, root_a.path(), "100", DEVICE_A, &mut config_a)
        .await
        .unwrap();
    assert_eq!(
        third
            .peers
            .peers
            .iter()
            .find(|peer| peer.device_id == DEVICE_B)
            .unwrap()
            .status,
        "imported"
    );

    assert_eq!(total_for_device(&db_a, "100", DEVICE_A).await, 7200.0);
    assert_eq!(total_for_device(&db_a, "100", DEVICE_B).await, 1800.0);
    assert_eq!(total_for_device(&db_b, "100", DEVICE_A).await, 7200.0);
}
#[tokio::test]
async fn three_device_sync_keeps_only_owner_rows_across_two_rounds() {
    let root_a = TestRoot::new();
    let root_b = TestRoot::new();
    let root_c = TestRoot::new();
    let shared = TestRoot::new();
    let db_a = active_db(root_a.path(), "100", DEVICE_A, "1", 7200.0).await;
    let db_b = active_db(root_b.path(), "100", DEVICE_B, "2", 1800.0).await;
    let db_c = active_db(root_c.path(), "100", DEVICE_C, "3", 3600.0).await;
    let mut config_a = SyncConfig {
        mode: "folder".to_owned(),
        ..SyncConfig::default()
    };
    config_a.folder.path = Some(shared.path().to_path_buf());
    let mut config_b = config_a.clone();
    let mut config_c = config_a.clone();

    for _ in 0..2 {
        for (db, root, device, config) in [
            (&db_a, root_a.path(), DEVICE_A, &mut config_a),
            (&db_b, root_b.path(), DEVICE_B, &mut config_b),
            (&db_c, root_c.path(), DEVICE_C, &mut config_c),
        ] {
            engine::run(db, root, "100", device, config).await.unwrap();
        }
    }

    for db in [&db_a, &db_b, &db_c] {
        for (device, total) in [
            (DEVICE_A, 7200.0),
            (DEVICE_B, 1800.0),
            (DEVICE_C, 3600.0),
        ] {
            assert_eq!(total_for_device(db, "100", device).await, total);
        }
    }
    for device in [DEVICE_A, DEVICE_B, DEVICE_C] {
        let snapshot = rusqlite::Connection::open(shared.path().join(format!("{device}.db")))
            .unwrap();
        let owners = snapshot
            .prepare("SELECT DISTINCT device_id FROM play_time")
            .unwrap()
            .query_map([], |row| row.get::<_, String>(0))
            .unwrap()
            .collect::<Result<Vec<_>, _>>()
            .unwrap();
        assert_eq!(owners, [device]);
    }
}

#[derive(Clone)]
struct StoredObject {
    bytes: Vec<u8>,
    etag: String,
}

#[derive(Clone)]
struct MockS3State {
    objects: Arc<StdMutex<HashMap<String, StoredObject>>>,
    gets: Arc<StdMutex<Vec<(String, Option<String>, u16)>>>,
    list_queries: Arc<StdMutex<Vec<String>>>,
    failed_gets: Arc<StdMutex<HashSet<String>>>,
}
impl MockS3State {
    fn new() -> Self {
        Self {
            objects: Arc::new(StdMutex::new(HashMap::new())),
            gets: Arc::new(StdMutex::new(Vec::new())),
            list_queries: Arc::new(StdMutex::new(Vec::new())),
            failed_gets: Arc::new(StdMutex::new(HashSet::new())),
        }
    }

    fn insert(&self, key: &str, bytes: Vec<u8>) {
        let etag = etag(&bytes);
        self.objects
            .lock()
            .unwrap()
            .insert(key.to_owned(), StoredObject { bytes, etag });
    }
    fn fail_get(&self, key: &str) {
        self.failed_gets.lock().unwrap().insert(key.to_owned());
    }
}

struct MockS3 {
    address: String,
    state: MockS3State,
    task: tokio::task::JoinHandle<()>,
}

impl MockS3 {
    async fn start() -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap().to_string();
        let state = MockS3State::new();
        let task_state = state.clone();
        let task = tokio::spawn(async move {
            while let Ok((mut socket, _)) = listener.accept().await {
                let state = task_state.clone();
                tokio::spawn(async move {
                    serve_s3_request(&mut socket, state).await;
                });
            }
        });
        Self {
            address,
            state,
            task,
        }
    }
}

impl Drop for MockS3 {
    fn drop(&mut self) {
        self.task.abort();
    }
}

async fn serve_s3_request(socket: &mut tokio::net::TcpStream, state: MockS3State) {
    let mut bytes = Vec::new();
    let mut buffer = [0u8; 8192];
    let header_end = loop {
        let Ok(count) = socket.read(&mut buffer).await else {
            return;
        };
        if count == 0 {
            return;
        }
        bytes.extend_from_slice(&buffer[..count]);
        if let Some(end) = bytes.windows(4).position(|part| part == b"\r\n\r\n") {
            break end + 4;
        }
        if bytes.len() > 1024 * 1024 {
            return;
        }
    };
    let header_text = String::from_utf8_lossy(&bytes[..header_end]);
    let mut lines = header_text.split("\r\n");
    let Some(request_line) = lines.next() else {
        return;
    };
    let mut request_parts = request_line.split_whitespace();
    let Some(method) = request_parts.next() else {
        return;
    };
    let Some(target) = request_parts.next() else {
        return;
    };
    let mut content_length = 0usize;
    let mut if_none_match = None;
    for line in lines {
        if let Some((name, value)) = line.split_once(':') {
            if name.eq_ignore_ascii_case("content-length") {
                content_length = value.trim().parse().unwrap_or(0);
            }
            if name.eq_ignore_ascii_case("if-none-match") {
                if_none_match = Some(value.trim().to_owned());
            }
        }
    }
    let mut body = bytes[header_end..].to_vec();
    while body.len() < content_length {
        let Ok(count) = socket.read(&mut buffer).await else {
            return;
        };
        if count == 0 {
            return;
        }
        body.extend_from_slice(&buffer[..count]);
    }
    body.truncate(content_length);

    let path = target.split('?').next().unwrap_or(target);
    let key = path.strip_prefix("/playtime-test/").unwrap_or("");
    let (status, headers, response_body) = match method {
        "PUT" => {
            let tag = etag(&body);
            state.objects.lock().unwrap().insert(
                key.to_owned(),
                StoredObject {
                    bytes: body,
                    etag: tag.clone(),
                },
            );
            (200, format!("ETag: {tag}\r\n"), Vec::new())
        }
        "GET" if target.contains("list-type=2") => {
            state.list_queries.lock().unwrap().push(target.to_owned());
            let mut objects = state
                .objects
                .lock()
                .unwrap()
                .iter()
                .map(|(key, value)| (key.clone(), value.clone()))
                .collect::<Vec<_>>();
            objects.sort_by(|left, right| left.0.cmp(&right.0));
            let entries = objects.iter().map(|(key, object)| format!(
                "<Contents><Key>{key}</Key><ETag>{}</ETag><Size>{}</Size><LastModified>2026-01-01T00:00:00.000Z</LastModified></Contents>",
                object.etag, object.bytes.len(),
            )).collect::<String>();
            (
                200,
                "Content-Type: application/xml\r\n".to_owned(),
                format!(
                    "<ListBucketResult>{entries}<IsTruncated>false</IsTruncated></ListBucketResult>"
                )
                .into_bytes(),
            )
        }
        "GET" => {
            if state.failed_gets.lock().unwrap().contains(key) {
                state
                    .gets
                    .lock()
                    .unwrap()
                    .push((key.to_owned(), if_none_match, 500));
                (500, String::new(), b"forced failure".to_vec())
            } else {
                let object = state.objects.lock().unwrap().get(key).cloned();
                match object {
                    Some(object) if if_none_match.as_deref() == Some(object.etag.as_str()) => {
                        state
                            .gets
                            .lock()
                            .unwrap()
                            .push((key.to_owned(), if_none_match, 304));
                        (304, format!("ETag: {}\r\n", object.etag), Vec::new())
                    }
                    Some(object) => {
                        state
                            .gets
                            .lock()
                            .unwrap()
                            .push((key.to_owned(), if_none_match, 200));
                        (200, format!("ETag: {}\r\n", object.etag), object.bytes)
                    }
                    None => (404, String::new(), b"missing".to_vec()),
                }
            }
        }
        _ => (404, String::new(), b"missing".to_vec()),
    };
    let response = format!(
        "HTTP/1.1 {status} {}\r\n{headers}Content-Length: {}\r\nConnection: close\r\n\r\n",
        if status == 200 {
            "OK"
        } else if status == 304 {
            "Not Modified"
        } else {
            "Not Found"
        },
        response_body.len(),
    );
    let _ = socket.write_all(response.as_bytes()).await;
    let _ = socket.write_all(&response_body).await;
    let _ = socket.shutdown().await;
}

fn etag(bytes: &[u8]) -> String {
    let hash = digest(&SHA256, bytes);
    format!(
        "\"{}\"",
        hash.as_ref()
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect::<String>()
    )
}

#[tokio::test]
async fn r2_cycle_publishes_downloads_imports_and_skips_unchanged_etag() {
    let root_a = TestRoot::new();
    let root_b = TestRoot::new();
    let source_dir = TestRoot::new();
    let db_a = active_db(root_a.path(), "100", DEVICE_A, "1", 3600.0).await;
    active_db(root_b.path(), "100", DEVICE_B, "2", 5400.0).await;
    let source =
        snapshot::publish(&db_path(root_b.path(), "100"), source_dir.path(), DEVICE_B, "")
            .unwrap()
            .to_string_lossy()
            .into_owned();

    let server = MockS3::start().await;
    server
        .state
        .insert(&format!("{DEVICE_B}.db"), fs::read(source).unwrap());
    test_r2_config(format!("http://{}", server.address))
        .save(account_dir(root_a.path(), "100").join("r2.json"))
        .unwrap();
    let mut config = SyncConfig::default();
    config.mode = "r2".to_owned();
    config.r2.configured = true;
    config.r2.etags.insert(DEVICE_B.to_owned(), "\"stale\"".to_owned());

    let first = engine::run(&db_a, root_a.path(), "100", DEVICE_A, &mut config)
        .await
        .unwrap();
    assert!(first.published);
    assert_eq!(
        first
            .peers
            .peers
            .iter()
            .find(|peer| peer.device_id == DEVICE_B)
            .unwrap()
            .status,
        "imported"
    );
    assert_eq!(server.state.gets.lock().unwrap()[0].1, None);
    assert_eq!(total_for_device(&db_a, "100", DEVICE_B).await, 5400.0);
    assert!(
        server
            .state
            .objects
            .lock()
            .unwrap()
            .contains_key(&format!("{DEVICE_A}.db"))
    );
    assert!(config.r2.etags.contains_key(DEVICE_B));

    let second = engine::run(&db_a, root_a.path(), "100", DEVICE_A, &mut config)
        .await
        .unwrap();
    assert!(second.published);
    let gets = server.state.gets.lock().unwrap();
    assert_eq!(
        gets.iter()
            .filter(|(key, _, _)| key == &format!("{DEVICE_B}.db"))
            .count(),
        2
    );
    assert_eq!(gets.last().unwrap().2, 304);
    assert!(gets.last().unwrap().1.is_some());
}
#[tokio::test]
async fn r2_connection_test_limits_listing_to_one_object() {
    let root = TestRoot::new();
    let server = MockS3::start().await;
    test_r2_config(format!("http://{}", server.address))
        .save(account_dir(root.path(), "100").join("r2.json"))
        .unwrap();
    let sync = SyncState::new(root.path().to_path_buf());
    assert_eq!(sync.test_r2("100").await["ok"], true);
    assert!(
        server
            .state
            .list_queries
            .lock()
            .unwrap()
            .iter()
            .any(|query| query.contains("max-keys=1"))
    );
}

#[tokio::test]
async fn r2_download_error_does_not_skip_other_peers() {
    let root_a = TestRoot::new();
    let root_c = TestRoot::new();
    let source_dir = TestRoot::new();
    let db_a = active_db(root_a.path(), "100", DEVICE_A, "1", 3600.0).await;
    active_db(root_c.path(), "100", DEVICE_C, "3", 1800.0).await;
    let source =
        snapshot::publish(&db_path(root_c.path(), "100"), source_dir.path(), DEVICE_C, "")
            .unwrap()
            .to_string_lossy()
            .into_owned();
    let server = MockS3::start().await;
    server.state.insert(&format!("{DEVICE_B}.db"), b"bad".to_vec());
    server
        .state
        .insert(&format!("{DEVICE_C}.db"), fs::read(source).unwrap());
    server.state.fail_get(&format!("{DEVICE_B}.db"));
    test_r2_config(format!("http://{}", server.address))
        .save(account_dir(root_a.path(), "100").join("r2.json"))
        .unwrap();
    let mut config = SyncConfig {
        mode: "r2".to_owned(),
        ..SyncConfig::default()
    };
    config.r2.configured = true;

    let result = engine::run(&db_a, root_a.path(), "100", DEVICE_A, &mut config)
        .await
        .unwrap();
    assert_eq!(total_for_device(&db_a, "100", DEVICE_C).await, 1800.0);
    assert_eq!(
        result
            .peers
            .peers
            .iter()
            .find(|peer| peer.device_id == DEVICE_B)
            .unwrap()
            .status,
        "invalid"
    );
    assert_eq!(
        result
            .peers
            .peers
            .iter()
            .find(|peer| peer.device_id == DEVICE_C)
            .unwrap()
            .status,
        "imported"
    );
}

#[tokio::test]
async fn debounce_waits_for_quiet_period_and_rate_limit() {
    let root = TestRoot::new();
    let db = active_db(root.path(), "100", DEVICE_A, "0", 0.0).await;
    let notify = Arc::new(Notify::new());
    let cancel = CancellationToken::new();
    let started = Instant::now();
    let task_db = db.clone();
    let task_notify = Arc::clone(&notify);
    let task_cancel = cancel.clone();
    let mut task = tokio::spawn(async move {
        debounce_window(
            &task_db,
            &task_notify,
            &task_cancel,
            Some(started),
            Duration::from_millis(60),
        )
        .await
    });
    sleep(Duration::from_millis(15)).await;
    notify.notify_one();
    sleep(Duration::from_millis(20)).await;
    notify.notify_one();
    assert!(timeout(Duration::from_millis(40), &mut task).await.is_err());
    assert!(
        timeout(Duration::from_millis(60), &mut task)
            .await
            .unwrap()
            .unwrap()
    );
    let clear_notify = db.write_notify();
    let clear_db = db.clone();
    let clear_cancel = CancellationToken::new();
    let mut pending = tokio::spawn(async move {
        debounce_window(
            &clear_db,
            &clear_notify,
            &clear_cancel,
            None,
            Duration::from_secs(5),
        )
        .await
    });
    db.clear_current_user().await.unwrap();
    assert!(
        !timeout(Duration::from_millis(200), &mut pending)
            .await
            .unwrap()
            .unwrap()
    );
}

#[tokio::test]
async fn folder_setup_creates_default_and_custom_dirs_with_stignore_and_disconnects_cleanly() {
    let root = TestRoot::new();
    let runtime = root.path().join("playtime");
    let db = active_db(&runtime, "100", DEVICE_A, "1", 600.0).await;
    let sync = SyncState::new(runtime.clone());

    let default_setup = sync.setup_folder("100", &[]).await.unwrap();
    let default_dir = PathBuf::from(default_setup["path"].as_str().unwrap());
    assert!(default_dir.is_dir());
    assert!(default_dir.join(".stignore").is_file());

    let custom_dir = root.path().join("custom-sync");
    let custom_setup = sync
        .setup_folder("100", &[json!({ "path": custom_dir.to_string_lossy() })])
        .await
        .unwrap();
    assert_eq!(custom_setup["path"], custom_dir.to_string_lossy().as_ref());
    assert!(custom_dir.join(".stignore").is_file());

    // Place a peer snapshot file and verify status detects it honestly from disk.
    let peer_root = TestRoot::new();
    let _peer_db = active_db(peer_root.path(), "100", DEVICE_B, "2", 900.0).await;
    snapshot::publish(&db_path(peer_root.path(), "100"), &custom_dir, DEVICE_B, "").unwrap();

    let status = sync.status(&db, "100").await.unwrap();
    assert_eq!(status["mode"], "folder");
    assert_eq!(status["folder"]["path"], custom_dir.to_string_lossy().as_ref());
    assert_eq!(status["folder"]["exists"], true);
    assert_eq!(status["folder"]["peer_file_count"], 1);

    // Disconnect turns off folder sync without deleting synced files or forgetting the folder path.
    sync.disconnect("100").await.unwrap();
    let disconnected = sync.status(&db, "100").await.unwrap();
    assert_eq!(disconnected["mode"], "none");
    assert_eq!(
        disconnected["folder"]["path"],
        custom_dir.to_string_lossy().as_ref()
    );
    assert!(custom_dir.join(format!("{DEVICE_B}.db")).is_file());

    // Reject relative paths and file paths.
    assert!(
        sync.setup_folder("100", &[json!({ "path": "relative/path" })])
            .await
            .is_err()
    );
    let file_path = root.path().join("not-a-dir");
    fs::write(&file_path, b"x").unwrap();
    assert!(
        sync.setup_folder("100", &[json!({ "path": file_path.to_string_lossy() })])
            .await
            .is_err()
    );

    db.shutdown().await;
}

#[tokio::test]
async fn legacy_syncthing_sync_json_deserializes_and_runs_as_folder_mode() {
    let root = TestRoot::new();
    let runtime = root.path().join("playtime");
    let shared = root.path().join("legacy-shared");
    fs::create_dir_all(&shared).unwrap();
    let db = active_db(&runtime, "100", DEVICE_A, "1", 1200.0).await;
    let sync = SyncState::new(runtime.clone());
    let cfg_path = config::config_path(&runtime, "100");
    fs::create_dir_all(cfg_path.parent().unwrap()).unwrap();
    fs::write(
        &cfg_path,
        serde_json::to_vec(&json!({
            "mode": "syncthing",
            "syncthing": {
                "folder_id": "playtime-legacy",
                "path": shared.to_string_lossy(),
                "device_ids": ["DEV-1"]
            }
        }))
        .unwrap(),
    )
    .unwrap();

    let status = sync.status(&db, "100").await.unwrap();
    assert_eq!(status["mode"], "folder");
    assert_eq!(status["folder"]["path"], shared.to_string_lossy().as_ref());
    assert_eq!(status["folder"]["exists"], true);

    let result = sync.run_now(&db, "100").await.unwrap();
    assert!(result.published);
    assert!(shared.join(format!("{DEVICE_A}.db")).is_file());

    db.shutdown().await;
}

const EDITED_SESSION: &str = "0123456789abcdef0123456789abcdef";

async fn device_with_peer_session(root: &Path, device: &str) -> DbState {
    let db = DbState::default();
    db.set_device_id(device);
    db.set_current_user(root, "100").await.unwrap();
    db.with_conn(|connection| {
        connection
            .execute(
                "INSERT INTO play_time(date_time, duration, game_id, migrated, session_id, device_id, started_at_utc, tz_offset_min)
                 VALUES ('2026-03-01T20:00:00', 600, 'g', NULL, ?1, ?2, 0, 0)",
                [EDITED_SESSION, DEVICE_C],
            )
            .map_err(|error| error.to_string())?;
        Ok(())
    })
    .await
    .unwrap();
    db
}

async fn import_from(db: &DbState, dir: &Path, local_device: &str) {
    let (dir, local_device) = (dir.to_owned(), local_device.to_owned());
    let statuses = db
        .with_conn(move |connection| {
            let report = snapshot::import_peers(connection, &dir, &local_device)?;
            Ok(report.peers.into_iter().map(|peer| peer.status).collect::<Vec<_>>())
        })
        .await
        .unwrap();
    assert_eq!(statuses, ["imported"]);
}

async fn play_rows(db: &DbState) -> Vec<(String, String, String, i64)> {
    db.with_conn(|connection| {
        let mut statement = connection
            .prepare("SELECT session_id, device_id, date_time, duration FROM play_time ORDER BY session_id")
            .map_err(|error| error.to_string())?;
        statement
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)))
            .map_err(|error| error.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|error| error.to_string())
    })
    .await
    .unwrap()
}

#[tokio::test]
async fn concurrent_edits_with_unequal_piece_counts_converge_on_one_group() {
    // One edit stays on one day, the other crosses midnight and splits into two pieces.
    for (a_start, b_start) in [("2026-03-01T22:00:00", "2026-03-01T23:30:00"), ("2026-03-01T23:30:00", "2026-03-01T22:00:00")] {
        let (root_a, root_b, dir_a, dir_b) = (TestRoot::new(), TestRoot::new(), TestRoot::new(), TestRoot::new());
        let db_a = device_with_peer_session(root_a.path(), DEVICE_A).await;
        let db_b = device_with_peer_session(root_b.path(), DEVICE_B).await;
        db_a.update_session(EDITED_SESSION.into(), a_start.into(), 3600, None).await.unwrap();
        db_b.update_session(EDITED_SESSION.into(), b_start.into(), 3600, None).await.unwrap();
        // DEVICE_A has the lowest device ID, so its whole group wins everywhere.
        let winner = play_rows(&db_a).await;
        assert_eq!(winner.iter().map(|row| row.3).sum::<i64>(), 3600);
        snapshot::publish(&db_path(root_a.path(), "100"), dir_a.path(), DEVICE_A, "").unwrap();
        snapshot::publish(&db_path(root_b.path(), "100"), dir_b.path(), DEVICE_B, "").unwrap();

        import_from(&db_a, dir_b.path(), DEVICE_A).await;
        import_from(&db_b, dir_a.path(), DEVICE_B).await;
        assert_eq!(play_rows(&db_a).await, winner, "editor A after importing B ({a_start})");
        assert_eq!(play_rows(&db_b).await, winner, "editor B after importing A ({a_start})");

        for order in [[&dir_a, &dir_b], [&dir_b, &dir_a]] {
            let root = TestRoot::new();
            let observer = device_with_peer_session(root.path(), DEVICE_C).await;
            for dir in order {
                import_from(&observer, dir.path(), DEVICE_C).await;
            }
            assert_eq!(play_rows(&observer).await, winner, "observer ({a_start})");
            observer.clear_current_user().await.unwrap();
        }
        db_a.clear_current_user().await.unwrap();
        db_b.clear_current_user().await.unwrap();
    }
}
