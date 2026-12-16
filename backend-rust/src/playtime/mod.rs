pub mod backup;
pub mod covers;
pub mod db;
pub mod import;
pub mod rpc;
pub mod sync;

use std::path::PathBuf;

pub struct Playtime {
    pub runtime_root: PathBuf,
    pub db: db::DbState,
    pub sync: sync::SyncState,
}

impl Playtime {
    pub fn new(runtime_dir: Option<PathBuf>) -> Self {
        let runtime_root = runtime_dir
            .map(|path| path.join("playtime"))
            .unwrap_or_default();
        let db = db::DbState::default();
        if !runtime_root.as_os_str().is_empty() {
            match sync::device_id::local_device_id_with_fallback(
                std::path::Path::new("/"),
                &runtime_root.join("device_id"),
            ) {
                Ok(id) => db.set_device_id(&id),
                Err(error) => log::warn!("Unable to initialize PlayTime device ID: {error}"),
            }
        }
        let sync = sync::SyncState::new(runtime_root.clone());
        sync.start_background(db.clone());
        Self {
            runtime_root,
            db,
            sync,
        }
    }

    pub async fn shutdown(&self) {
        self.sync.shutdown(&self.db).await;
        self.db.shutdown().await;
    }
}
