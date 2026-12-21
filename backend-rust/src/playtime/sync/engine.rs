use super::{
    config::{self, SyncConfig},
    r2::{FileGetResult, R2Client, R2Config},
    snapshot,
};
use crate::playtime::db::{DbState, db_path};
use std::{
    fs,
    path::Path,
    time::{SystemTime, UNIX_EPOCH},
};

pub(crate) struct CycleResult {
    pub published: bool,
    pub peers: snapshot::ImportReport,
}

const MAX_PEER_SNAPSHOT_BYTES: u64 = 512 * 1024 * 1024;
pub(crate) async fn run(
    db: &DbState,
    runtime_root: &Path,
    steam_id: &str,
    device_id: &str,
    config: &mut SyncConfig,
) -> Result<CycleResult, String> {
    let account = config::account_dir(runtime_root, steam_id);
    let device_name = config.published_device_name();
    let peers = match config.mode.as_str() {
        "none" => {
            return Ok(CycleResult {
                published: false,
                peers: snapshot::ImportReport { peers: Vec::new() },
            });
        }
        "folder" | "syncthing" => {
            let folder = config
                .folder
                .path
                .as_deref()
                .ok_or("Sync folder path is not configured")?
                .to_path_buf();
            let source = db_path(runtime_root, steam_id);
            let publish_folder = folder.clone();
            let publish_device = device_id.to_owned();
            tokio::task::spawn_blocking(move || {
                snapshot::publish(&source, &publish_folder, &publish_device, &device_name)
            })
            .await
            .map_err(|error| error.to_string())??;
            config.last_publish_at = Some(now());
            import_peers(db, steam_id, &folder, device_id).await?
        }
        "r2" => {
            let credential_path = account.join("r2.json");
            let credentials =
                R2Config::load(&credential_path).map_err(|error| error.to_string())?;
            let client = R2Client::new(credentials).map_err(|error| error.to_string())?;
            let out_dir = account.join("r2-out");
            let source = db_path(runtime_root, steam_id);
            let publish_folder = out_dir.clone();
            let publish_device = device_id.to_owned();
            let published = tokio::task::spawn_blocking(move || {
                snapshot::publish(&source, &publish_folder, &publish_device, &device_name)
            })
            .await
            .map_err(|error| error.to_string())??;
            let upload = client
                .put_object_file(&format!("{device_id}.db"), &published)
                .await
                .map_err(|error| error.to_string());
            let _ = fs::remove_file(&published);
            upload?;
            config.last_publish_at = Some(now());

            let peer_dir = account.join("r2-peers");
            fs::create_dir_all(&peer_dir).map_err(|error| error.to_string())?;
            let mut download_errors = Vec::new();
            for object in client
                .list_objects_v2("")
                .await
                .map_err(|error| error.to_string())?
            {
                let Some(peer_id) = peer_object_id(&object.key) else {
                    continue;
                };
                if peer_id == device_id {
                    continue;
                }
                let peer_path = peer_dir.join(format!("{peer_id}.db"));
                let old_etag = if peer_path.is_file() {
                    config.r2.etags.get(peer_id).map(String::as_str)
                } else {
                    None
                };
                match client
                    .get_object_to_file(
                        &object.key,
                        old_etag,
                        &peer_path,
                        MAX_PEER_SNAPSHOT_BYTES,
                    )
                    .await
                {
                    Ok(FileGetResult::NotModified) => {}
                    Ok(FileGetResult::Body { etag }) => {
                        if let Some(etag) =
                            etag.or_else(|| (!object.etag.is_empty()).then(|| object.etag.clone()))
                        {
                            config.r2.etags.insert(peer_id.to_owned(), etag);
                        }
                    }
                    Err(error) => download_errors.push(snapshot::PeerImport {
                        device_id: peer_id.to_owned(),
                        rows: 0,
                        status: "invalid",
                        error: Some(error.to_string()),
                    }),
                }
            }
            let mut report = import_peers(db, steam_id, &peer_dir, device_id).await?;
            report.peers.retain(|peer| {
                !download_errors
                    .iter()
                    .any(|failed| failed.device_id == peer.device_id)
            });
            report.peers.extend(download_errors);
            report
        }
        mode => return Err(format!("unsupported PlayTime sync mode: {mode}")),
    };
    config.last_sync_at = Some(now());
    config.last_error = None;
    Ok(CycleResult {
        published: true,
        peers,
    })
}

async fn import_peers(
    db: &DbState,
    steam_id: &str,
    sync_dir: &Path,
    local_device_id: &str,
) -> Result<snapshot::ImportReport, String> {
    let dir = sync_dir.to_path_buf();
    let local_device_id = local_device_id.to_owned();
    let files = tokio::task::spawn_blocking(move || {
        snapshot::peer_files(&dir, &local_device_id)
    })
    .await
    .map_err(|error| error.to_string())??;
    let (changed, report) = db
        .with_conn_for_user(steam_id.to_owned(), move |connection| {
            snapshot::changed_peer_files(connection, files)
        })
        .await?;
    let changed = tokio::task::spawn_blocking(move || snapshot::validate_peer_files(changed))
        .await
        .map_err(|error| error.to_string())?;
    db.with_conn_for_user(steam_id.to_owned(), move |connection| {
        snapshot::import_validated_peer_files(connection, changed, report)
    })
    .await
}
fn peer_object_id(key: &str) -> Option<&str> {
    let id = key.strip_suffix(".db")?;
    (id.len() == 32
        && id
            .bytes()
            .all(|byte| byte.is_ascii_hexdigit() && !byte.is_ascii_uppercase()))
    .then_some(id)
}


fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs() as i64
}
