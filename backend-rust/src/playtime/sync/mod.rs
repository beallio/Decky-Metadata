pub mod config;
pub mod device_id;
mod engine;
pub mod r2;
pub mod snapshot;
pub mod syncthing;

use crate::{playtime::db::DbState, state::AppState};
use crate::playtime::db::db_path;
use config::{R2State, account_dir, config_path};
use decky_plugin::MethodResult;
use serde_json::{Value, json};
use std::sync::{Arc, OnceLock, Weak};
use std::{
    fs::{self, OpenOptions},
    io::Read,
    os::unix::fs::{MetadataExt, OpenOptionsExt},
    path::{Path, PathBuf},
    sync::Mutex,
    time::Duration,
};
use tokio::sync::Mutex as AsyncMutex;
use tokio::sync::Notify;
use tokio::{
    task::JoinHandle,
    time::{Instant, sleep_until, timeout},
};
use tokio_util::sync::CancellationToken;

pub const METHODS: &[&str] = &[
    "playtime_sync_status",
    "playtime_sync_folder_setup",
    "playtime_sync_r2_import_config",
    "playtime_sync_r2_test",
    "playtime_sync_disconnect",
    "playtime_sync_now",
    "playtime_sync_set_device_name",
];

const DEBOUNCE: Duration = Duration::from_secs(60);
const MAX_R2_CONFIG_BYTES: u64 = 16 * 1024;

pub struct SyncState {
    runtime_root: PathBuf,
    background: Mutex<Option<JoinHandle<()>>>,
    cancel: CancellationToken,
    cycle_lock: Arc<AsyncMutex<()>>,
    /// Set once the app exists, so background imports can update Metadata finished flags.
    app: Arc<OnceLock<Weak<AppState>>>,
}

impl Default for SyncState {
    fn default() -> Self {
        Self::new(PathBuf::new())
    }
}

impl SyncState {
    pub fn new(runtime_root: PathBuf) -> Self {
        Self {
            runtime_root,
            background: Mutex::new(None),
            cancel: CancellationToken::new(),
            cycle_lock: Arc::new(AsyncMutex::new(())),
            app: Arc::new(OnceLock::new()),
        }
    }

    pub fn attach_app(&self, app: Weak<AppState>) {
        let _ = self.app.set(app);
    }

    pub fn start_background(&self, db: DbState) {
        if self.runtime_root.as_os_str().is_empty() {
            return;
        }
        let Ok(handle) = tokio::runtime::Handle::try_current() else {
            return;
        };
        let mut task = self
            .background
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        if task.is_some() || self.cancel.is_cancelled() {
            return;
        }
        let root = self.runtime_root.clone();
        let cancel = self.cancel.clone();
        let cycle_lock = Arc::clone(&self.cycle_lock);
        let app = Arc::clone(&self.app);
        let notify = db.write_notify();
        *task = Some(handle.spawn(async move {
            background_loop(root, db, notify, cancel, cycle_lock, app).await;
        }));
    }

    pub async fn shutdown(&self, db: &DbState) {
        self.cancel.cancel();
        let task = self
            .background
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .take();
        if let Some(task) = task {
            task.abort();
            let _ = task.await;
        }

        let Some(user) = db.current_user() else {
            return;
        };
        let Ok(config) = config::load(&config_path(&self.runtime_root, &user)) else {
            return;
        };
        if !config.is_folder_mode() {
            return;
        }
        let device_name = config.published_device_name();
        let Some(folder) = config.folder.path else {
            return;
        };
        let device_id = db.device_id();
        if device_id.is_empty() {
            return;
        }
        if let Err(error) = timeout(
            Duration::from_secs(1),
            publish_folder(
                db_path(&self.runtime_root, &user),
                &device_id,
                &device_name,
                &folder,
            ),
        )
        .await
        .unwrap_or_else(|_| Err("shutdown sync publish timed out".to_owned()))
        {
            log::warn!("Unable to publish PlayTime snapshot during shutdown: {error}");
        }
    }

    async fn run_now(&self, db: &DbState, user: &str) -> Result<engine::CycleResult, String> {
        let _guard = self.cycle_lock.lock().await;
        perform_cycle(db, &self.runtime_root, user).await
    }

    async fn status(&self, db: &DbState, user: &str) -> Result<Value, String> {
        let path = config_path(&self.runtime_root, user);
        let config = config::load(&path)?;
        let device_id = db.device_id();
        let peers = db
            .with_conn_for_user(user.to_owned(), |connection| {
                Ok(snapshot::peer_freshness(connection)
                    .into_iter()
                    .map(|peer| {
                        json!({
                            "device_id": peer.device_id,
                            "device_name": peer.device_name,
                            "imported_at": peer.imported_at,
                            "mtime": peer.mtime,
                        })
                    })
                    .collect::<Vec<_>>())
            })
            .await?;
        let default_folder_id = syncthing::folder_id_for_account(user);
        let default_path = default_sync_folder_path(&self.runtime_root, &default_folder_id).ok();
        let folder_path = config.folder.path.clone();
        let (folder_exists, peer_file_count) = match folder_path.clone() {
            Some(dir) => {
                let local_id = device_id.clone();
                tokio::task::spawn_blocking(move || {
                    if !dir.is_dir() {
                        return (false, 0usize);
                    }
                    let count = snapshot::peer_files(&dir, &local_id)
                        .map(|files| files.len())
                        .unwrap_or(0);
                    (true, count)
                })
                .await
                .unwrap_or((false, 0))
            }
            None => (false, 0),
        };
        let credentials = if config.r2.configured {
            r2::R2Config::load(account_dir(&self.runtime_root, user).join("r2.json")).ok()
        } else {
            None
        };
        let r2_summary = credentials
            .as_ref()
            .map(|credentials| r2_summary(credentials));
        Ok(json!({
            "device_id": device_id,
            "device_name": config.device_name,
            "default_device_name": config::hostname(),
            "mode": config.normalized_mode(),
            "folder": {
                "folder_id": config.folder.folder_id.unwrap_or(default_folder_id),
                "path": folder_path.map(|path| path.to_string_lossy().into_owned()),
                "default_path": default_path.map(|path| path.to_string_lossy().into_owned()),
                "exists": folder_exists,
                "peer_file_count": peer_file_count,
            },
            "r2": {
                "configured": credentials.is_some(),
                "bucket": r2_summary.as_ref().and_then(|summary| summary.get("bucket")).cloned().unwrap_or(Value::Null),
                "endpoint_host": r2_summary.as_ref().and_then(|summary| summary.get("endpoint_host")).cloned().unwrap_or(Value::Null),
            },
            "peers": peers,
            "last_publish_at": config.last_publish_at,
            "last_sync_at": config.last_sync_at,
            "last_error": config.last_error,
        }))
    }

    async fn setup_folder(&self, user: &str, args: &[Value]) -> Result<Value, String> {
        let input = match args.first() {
            None | Some(Value::Null) => None,
            Some(Value::Object(map)) => Some(map),
            Some(_) => return Err("setup argument must be an object".to_owned()),
        };
        let folder_id = syncthing::folder_id_for_account(user);
        let default_path = default_sync_folder_path(&self.runtime_root, &folder_id)?;
        let path = match input.and_then(|map| map.get("path")) {
            None | Some(Value::Null) => default_path.clone(),
            Some(Value::String(raw)) => {
                let trimmed = raw.trim();
                if trimmed.is_empty() {
                    default_path.clone()
                } else {
                    let candidate = PathBuf::from(trimmed);
                    if !candidate.is_absolute() {
                        return Err("Sync folder path must be an absolute path".to_owned());
                    }
                    candidate
                }
            }
            _ => return Err("path must be a string".to_owned()),
        };
        if path.exists() && !path.is_dir() {
            return Err("Sync folder path must be a directory".to_owned());
        }
        let prep_path = path.clone();
        tokio::task::spawn_blocking(move || -> Result<(), String> {
            fs::create_dir_all(&prep_path).map_err(|error| error.to_string())?;
            syncthing::ensure_stignore(&prep_path).map_err(|error| error.to_string())?;
            Ok(())
        })
        .await
        .map_err(|error| error.to_string())??;

        let _guard = self.cycle_lock.lock().await;
        let mut config = config::load(&config_path(&self.runtime_root, user))?;
        config.mode = "folder".to_owned();
        config.folder.folder_id = Some(folder_id.clone());
        config.folder.path = Some(path.clone());
        config.last_error = None;
        config::save(&config_path(&self.runtime_root, user), &config)?;
        Ok(json!({
            "folder_id": folder_id,
            "path": path.to_string_lossy(),
            "default_path": default_path.to_string_lossy(),
        }))
    }

    async fn import_r2_config(&self, user: &str, source: &Path) -> Result<Value, String> {
        let credentials = read_r2_config(source)?;
        let _guard = self.cycle_lock.lock().await;
        let account = account_dir(&self.runtime_root, user);
        let mut config = config::load(&account.join("sync.json"))?;
        clear_r2_cache(&account)?;
        credentials
            .save(account.join("r2.json"))
            .map_err(|error| error.to_string())?;
        config.mode = "r2".to_owned();
        config.r2 = R2State {
            configured: true,
            ..R2State::default()
        };
        config.last_error = None;
        config::save(&account.join("sync.json"), &config)?;
        Ok(r2_summary(&credentials))
    }

    async fn test_r2(&self, user: &str) -> Value {
        let credentials = r2::R2Config::load(account_dir(&self.runtime_root, user).join("r2.json"));
        match credentials.and_then(|config| r2::R2Client::new(config)) {
            Ok(client) => match client.test_connection().await {
                Ok(()) => json!({"ok": true}),
                Err(error) => json!({"ok": false, "error": error.to_string()}),
            },
            Err(error) => json!({"ok": false, "error": error.to_string()}),
        }
    }

    async fn set_device_name(&self, db: &DbState, user: &str, raw: &Value) -> Result<Value, String> {
        let device_name = match raw {
            Value::Null => None,
            Value::String(raw) if raw.chars().any(char::is_control) => {
                return Err("invalid_device_name".to_owned());
            }
            Value::String(raw) if raw.trim().chars().count() > snapshot::MAX_DEVICE_NAME_CHARS => {
                return Err("invalid_device_name".to_owned());
            }
            Value::String(raw) => snapshot::clean_device_name(raw),
            _ => return Err("device name must be a string or null".to_owned()),
        };
        let _guard = self.cycle_lock.lock().await;
        let path = config_path(&self.runtime_root, user);
        let mut config = config::load(&path)?;
        config.device_name = device_name.clone();
        config::save(&path, &config)?;
        // Republish so peers pick up the new name on their next sync.
        db.notify_write();
        Ok(json!({"device_name": device_name}))
    }

    async fn disconnect(&self, user: &str) -> Result<Value, String> {
        let _guard = self.cycle_lock.lock().await;
        let account = account_dir(&self.runtime_root, user);
        let mut config = config::load(&account.join("sync.json"))?;
        clear_r2_cache(&account)?;
        config.mode = "none".to_owned();
        config.r2 = R2State::default();
        config.last_error = None;
        config::save(&account.join("sync.json"), &config)?;
        match fs::remove_file(account.join("r2.json")) {
            Ok(()) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(error.to_string()),
        }
        Ok(json!({"mode": "none"}))
    }
}
fn clear_r2_cache(account: &Path) -> Result<(), String> {
    match fs::remove_dir_all(account.join("r2-peers")) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(error.to_string()),
    }
}

async fn perform_cycle(
    db: &DbState,
    runtime_root: &Path,
    user: &str,
) -> Result<engine::CycleResult, String> {
    let device_id = db.device_id();
    if device_id.is_empty() {
        return Err("playtime_device_unknown".to_owned());
    }
    let path = config_path(runtime_root, user);
    let mut config = config::load(&path)?;
    match engine::run(db, runtime_root, user, &device_id, &mut config).await {
        Ok(result) => {
            if let Err(error) = config::save(&path, &config) {
                record_error(&path, &error);
                return Err(error);
            }
            Ok(result)
        }
        Err(error) => {
            config.last_error = Some(error.clone());
            if let Err(save_error) = config::save(&path, &config) {
                log::warn!("Unable to record PlayTime sync error: {save_error}");
            }
            Err(error)
        }
    }
}

fn record_error(path: &Path, error: &str) {
    match config::load(path) {
        Ok(mut config) => {
            config.last_error = Some(error.to_owned());
            if let Err(save_error) = config::save(path, &config) {
                log::warn!("Unable to record PlayTime sync error: {save_error}");
            }
        }
        Err(load_error) => {
            log::warn!("Unable to read PlayTime sync config to record error: {load_error}")
        }
    }
}

async fn background_loop(
    runtime_root: PathBuf,
    db: DbState,
    notify: Arc<Notify>,
    cancel: CancellationToken,
    cycle_lock: Arc<AsyncMutex<()>>,
    app: Arc<OnceLock<Weak<AppState>>>,
) {
    let mut last_cycle = None;
    loop {
        tokio::select! {
            _ = cancel.cancelled() => return,
            _ = notify.notified() => {}
        }
        if db.current_user().is_none() {
            continue;
        }
        let ready = debounce_window(&db, &notify, &cancel, last_cycle, DEBOUNCE).await;
        if !ready {
            if cancel.is_cancelled() {
                return;
            }
            continue;
        }
        if cancel.is_cancelled() {
            return;
        }
        let Some(user) = db.current_user() else {
            continue;
        };
        let _guard = cycle_lock.lock().await;
        if db.current_user().as_deref() != Some(user.as_str()) {
            continue;
        }
        match perform_cycle(&db, &runtime_root, &user).await {
            Ok(result) => {
                let imported = result.peers.peers.iter().any(|peer| peer.status == "imported");
                if let Some(app) = app.get().and_then(Weak::upgrade).filter(|_| imported) {
                    drop(_guard);
                    if let Err(error) = crate::metadata::reconcile_finished_with_playtime(&app).await {
                        log::warn!("Unable to apply synced finished flags: {error}");
                    }
                }
            }
            Err(error) => log::warn!("Automatic PlayTime sync failed: {error}"),
        }
        last_cycle = Some(Instant::now());
    }
}

async fn debounce_window(
    db: &DbState,
    notify: &Notify,
    cancel: &CancellationToken,
    last_cycle: Option<Instant>,
    delay: Duration,
) -> bool {
    let mut quiet_until = Instant::now() + delay;
    loop {
        let due = last_cycle.map_or(quiet_until, |last| quiet_until.max(last + delay));
        tokio::select! {
            _ = cancel.cancelled() => return false,
            _ = notify.notified() => {
                if db.current_user().is_none() {
                    return false;
                }
                quiet_until = Instant::now() + delay;
            }
            _ = sleep_until(due) => return db.current_user().is_some(),
        }
    }
}

async fn publish_folder(
    source: PathBuf,
    device_id: &str,
    device_name: &str,
    folder: &Path,
) -> Result<(), String> {
    let folder = folder.to_path_buf();
    let device_id = device_id.to_owned();
    let device_name = device_name.to_owned();
    tokio::task::spawn_blocking(move || {
        snapshot::publish(&source, &folder, &device_id, &device_name).map(|_| ())
    })
    .await
    .map_err(|error| error.to_string())?
}

pub async fn dispatch(state: Arc<AppState>, method: &str, args: Vec<Value>) -> MethodResult {
    let db = &state.playtime.db;
    state.playtime.sync.start_background(db.clone());
    let user = db.current_user().ok_or("playtime_no_user")?;
    match method {
        "playtime_sync_status" => state.playtime.sync.status(db, &user).await,
        "playtime_sync_folder_setup" => state.playtime.sync.setup_folder(&user, &args).await,
        "playtime_sync_r2_import_config" => {
            let path = arg(&args, 0)?
                .as_str()
                .ok_or("file_path must be a string")?;
            state
                .playtime
                .sync
                .import_r2_config(&user, Path::new(path))
                .await
        }
        "playtime_sync_r2_test" => Ok(state.playtime.sync.test_r2(&user).await),
        "playtime_sync_disconnect" => state.playtime.sync.disconnect(&user).await,
        "playtime_sync_set_device_name" => {
            state
                .playtime
                .sync
                .set_device_name(db, &user, arg(&args, 0)?)
                .await
        }
        "playtime_sync_now" => {
            let _ = crate::metadata::reconcile_finished_with_playtime(&state).await;
            let result = state.playtime.sync.run_now(db, &user).await?;
            let _ = crate::metadata::reconcile_finished_with_playtime(&state).await;
            Ok(json!({"published": result.published, "peers": report_json(result.peers)}))
        }
        _ => Err(format!("Plugin has no method {method}")),
    }
}

fn report_json(report: snapshot::ImportReport) -> Value {
    json!({"peers": report.peers.into_iter().map(|peer| json!({
        "device_id": peer.device_id,
        "rows": peer.rows,
        "status": peer.status,
        "error": peer.error,
    })).collect::<Vec<_>>()})
}

fn arg(args: &[Value], index: usize) -> Result<&Value, String> {
    args.get(index)
        .ok_or_else(|| format!("argument {index} is required"))
}

// runtime_root is <plugin data dir>/playtime; the shared folder sits beside it.
fn default_sync_folder_path(runtime_root: &Path, folder_id: &str) -> Result<PathBuf, String> {
    let data_dir = runtime_root
        .parent()
        .filter(|root| !root.as_os_str().is_empty())
        .ok_or("DECKY_PLUGIN_RUNTIME_DIR is not set")?;
    Ok(data_dir.join("playtime-sync").join(folder_id))
}

fn r2_summary(credentials: &r2::R2Config) -> Value {
    let endpoint = credentials.endpoint.clone().or_else(|| {
        credentials
            .account_id
            .as_ref()
            .map(|id| format!("https://{id}.r2.cloudflarestorage.com"))
    });
    let host = endpoint
        .and_then(|endpoint| reqwest::Url::parse(&endpoint).ok())
        .and_then(|url| url.host_str().map(str::to_owned));
    json!({
        "bucket": credentials.bucket,
        "endpoint_host": host,
        "access_key_prefix": credentials.access_key_id.chars().take(4).collect::<String>(),
    })
}

fn read_r2_config(path: &Path) -> Result<r2::R2Config, String> {
    let before = fs::symlink_metadata(path).map_err(|error| error.to_string())?;
    if !before.file_type().is_file() || before.len() > MAX_R2_CONFIG_BYTES {
        return Err("R2 config must be a regular file no larger than 16 KiB".to_owned());
    }
    let mut options = OpenOptions::new();
    options.read(true);
    // Linux O_NOFOLLOW prevents a symlink swap between metadata and open.
    options.custom_flags(0x20000);
    let file = options.open(path).map_err(|error| error.to_string())?;
    let after = file.metadata().map_err(|error| error.to_string())?;
    if !after.is_file()
        || before.dev() != after.dev()
        || before.ino() != after.ino()
        || after.len() > MAX_R2_CONFIG_BYTES
    {
        return Err("R2 config must be a regular file no larger than 16 KiB".to_owned());
    }
    let mut bytes = Vec::with_capacity(after.len() as usize);
    file.take(MAX_R2_CONFIG_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|error| error.to_string())?;
    if bytes.len() as u64 > MAX_R2_CONFIG_BYTES {
        return Err("R2 config must be a regular file no larger than 16 KiB".to_owned());
    }
    let value: Value = serde_json::from_slice(&bytes).map_err(|error| error.to_string())?;
    r2::R2Config::from_json(&value).map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests;
