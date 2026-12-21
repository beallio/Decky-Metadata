use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    fs::{self, OpenOptions},
    io::Write,
    os::unix::fs::OpenOptionsExt,
    path::{Path, PathBuf},
    sync::atomic::{AtomicU64, Ordering},
};

static TEMP_ID: AtomicU64 = AtomicU64::new(0);

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub(crate) struct SyncConfig {
    pub mode: String,
    #[serde(alias = "syncthing")]
    pub folder: FolderSyncConfig,
    pub r2: R2State,
    pub last_publish_at: Option<i64>,
    pub last_sync_at: Option<i64>,
    pub last_error: Option<String>,
    /// Name the user gave this device; peers show it instead of "Other device".
    pub device_name: Option<String>,
}

/// This device's hostname, the name published when the user has not set one.
pub(crate) fn hostname() -> String {
    fs::read_to_string("/proc/sys/kernel/hostname")
        .ok()
        .and_then(|name| super::snapshot::clean_device_name(&name))
        .unwrap_or_default()
}

impl SyncConfig {
    pub(crate) fn published_device_name(&self) -> String {
        self.device_name.clone().unwrap_or_else(hostname)
    }

    pub(crate) fn normalized_mode(&self) -> &str {
        match self.mode.as_str() {
            "syncthing" | "folder" => "folder",
            "r2" => "r2",
            _ => "none",
        }
    }

    pub(crate) fn is_folder_mode(&self) -> bool {
        self.normalized_mode() == "folder"
    }
}

impl Default for SyncConfig {
    fn default() -> Self {
        Self {
            mode: "none".to_owned(),
            folder: FolderSyncConfig::default(),
            r2: R2State::default(),
            last_publish_at: None,
            last_sync_at: None,
            last_error: None,
            device_name: None,
        }
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub(crate) struct FolderSyncConfig {
    pub folder_id: Option<String>,
    pub path: Option<PathBuf>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub(crate) struct R2State {
    pub configured: bool,
    pub etags: BTreeMap<String, String>,
}

pub(crate) fn account_dir(runtime_root: &Path, steam_id: &str) -> PathBuf {
    runtime_root.join("users").join(steam_id)
}

pub(crate) fn config_path(runtime_root: &Path, steam_id: &str) -> PathBuf {
    account_dir(runtime_root, steam_id).join("sync.json")
}

pub(crate) fn load(path: &Path) -> Result<SyncConfig, String> {
    match fs::read(path) {
        Ok(bytes) => serde_json::from_slice(&bytes).map_err(|error| error.to_string()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(SyncConfig::default()),
        Err(error) => Err(error.to_string()),
    }
}

pub(crate) fn save(path: &Path, config: &SyncConfig) -> Result<(), String> {
    let bytes = serde_json::to_vec(config).map_err(|error| error.to_string())?;
    atomic_write(path, &bytes)
}

pub(crate) fn atomic_write(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let parent = path
        .parent()
        .filter(|parent| !parent.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    fs::create_dir_all(parent).map_err(|error| error.to_string())?;
    let id = TEMP_ID.fetch_add(1, Ordering::Relaxed);
    let temp = parent.join(format!(".playtime-sync-{}-{id}.tmp", std::process::id()));
    let result = (|| {
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(&temp)
            .map_err(|error| error.to_string())?;
        file.write_all(bytes).map_err(|error| error.to_string())?;
        file.sync_all().map_err(|error| error.to_string())?;
        drop(file);
        fs::rename(&temp, path).map_err(|error| error.to_string())?;
        Ok(())
    })();
    if result.is_err() {
        let _ = fs::remove_file(temp);
    }
    result
}
