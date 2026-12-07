pub mod db;
pub mod import;
pub mod resolution;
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
        Self {
            runtime_root: runtime_dir.map(|path| path.join("playtime")).unwrap_or_default(),
            db: db::DbState::default(),
            sync: sync::SyncState::default(),
        }
    }

    pub async fn shutdown(&self) {
        self.db.shutdown().await;
        self.sync.shutdown().await;
    }
}
