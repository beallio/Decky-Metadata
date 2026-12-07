use super::{
    config::{self, SyncConfig},
    r2::{GetResult, R2Client, R2Config},
    snapshot,
};
use crate::playtime::db::DbState;
use ring::rand::{SecureRandom, SystemRandom};
use std::{
    fs,
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};

pub(crate) struct CycleResult {
    pub published: bool,
    pub peers: snapshot::ImportReport,
}

pub(crate) async fn run(
    db: &DbState,
    runtime_root: &Path,
    steam_id: &str,
    device_id: &str,
    config: &mut SyncConfig,
) -> Result<CycleResult, String> {
    let account = config::account_dir(runtime_root, steam_id);
    let peers = match config.mode.as_str() {
        "none" => {
            return Ok(CycleResult {
                published: false,
                peers: snapshot::ImportReport { peers: Vec::new() },
            });
        }
        "syncthing" => {
            let folder = config
                .syncthing
                .path
                .as_deref()
                .ok_or("Syncthing folder path is not configured")?
                .to_path_buf();
            let publish_device = device_id.to_owned();
            let publish_folder = folder.clone();
            db.with_conn_for_user(steam_id.to_owned(), move |connection| {
                snapshot::publish(connection, &publish_folder, &publish_device).map(|_| ())
            })
            .await?;
            config.last_publish_at = Some(now());
            let import_device = device_id.to_owned();
            db.with_conn_for_user(steam_id.to_owned(), move |connection| {
                snapshot::import_peers(connection, &folder, &import_device)
            })
            .await?
        }
        "r2" => {
            let credential_path = account.join("r2.json");
            let credentials =
                R2Config::load(&credential_path).map_err(|error| error.to_string())?;
            let client = R2Client::new(credentials).map_err(|error| error.to_string())?;
            let out_dir = account.join("r2-out");
            fs::create_dir_all(&out_dir).map_err(|error| error.to_string())?;
            let temp = temporary_snapshot(&out_dir)?;
            let sql_path = temp.to_string_lossy().replace('\'', "''");
            let temp_for_vacuum = temp.clone();
            let device_for_vacuum = device_id.to_owned();
            if let Err(error) = db
                .with_conn_for_user(steam_id.to_owned(), move |connection| {
                    let result = connection.execute_batch(&format!("VACUUM INTO '{sql_path}'"));
                    if result.is_err() {
                        let _ = fs::remove_file(temp_for_vacuum);
                    }
                    result.map_err(|error| error.to_string())
                })
                .await
            {
                let _ = fs::remove_file(&temp);
                return Err(error);
            }
            let upload_result = async {
                let bytes = tokio::fs::read(&temp)
                    .await
                    .map_err(|error| error.to_string())?;
                client
                    .put_object(&format!("{device_for_vacuum}.db"), &bytes)
                    .await
                    .map_err(|error| error.to_string())
            }
            .await;
            let _ = fs::remove_file(&temp);
            upload_result?;
            config.last_publish_at = Some(now());

            let peer_dir = account.join("r2-peers");
            fs::create_dir_all(&peer_dir).map_err(|error| error.to_string())?;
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
                let old_etag = config.r2.etags.get(peer_id).map(String::as_str);
                match client
                    .get_object(&object.key, old_etag)
                    .await
                    .map_err(|error| error.to_string())?
                {
                    GetResult::NotModified => {}
                    GetResult::Body { bytes, etag } => {
                        config::atomic_write(&peer_dir.join(format!("{peer_id}.db")), &bytes)?;
                        if let Some(etag) =
                            etag.or_else(|| (!object.etag.is_empty()).then(|| object.etag.clone()))
                        {
                            config.r2.etags.insert(peer_id.to_owned(), etag);
                        }
                    }
                }
            }
            let import_device = device_id.to_owned();
            db.with_conn_for_user(steam_id.to_owned(), move |connection| {
                snapshot::import_peers(connection, &peer_dir, &import_device)
            })
            .await?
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

fn peer_object_id(key: &str) -> Option<&str> {
    let id = key.strip_suffix(".db")?;
    (id.len() == 32
        && id
            .bytes()
            .all(|byte| byte.is_ascii_hexdigit() && !byte.is_ascii_uppercase()))
    .then_some(id)
}

fn temporary_snapshot(dir: &Path) -> Result<PathBuf, String> {
    let mut bytes = [0u8; 16];
    SystemRandom::new()
        .fill(&mut bytes)
        .map_err(|_| "generating snapshot temporary name failed".to_owned())?;
    let id = bytes
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect::<String>();
    Ok(dir.join(format!(".playtime-r2-{id}.db")))
}

fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs() as i64
}
