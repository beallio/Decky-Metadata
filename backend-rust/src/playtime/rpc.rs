use super::{backup, db, import, sync};
use crate::state::AppState;
use decky_plugin::MethodResult;
use serde_json::Value;
use std::sync::Arc;

pub const METHOD_GROUPS: &[&[&str]] = &[
    backup::METHODS,
    db::METHODS,
    import::METHODS,
    sync::METHODS,
];

pub async fn dispatch(state: Arc<AppState>, method: &str, args: Vec<Value>) -> MethodResult {
    if method != "playtime_clear_current_user" {
        let enabled = state.store().await?.data()["settings"]["playtime"]["enabled"]
            .as_bool()
            .unwrap_or(false);
        if !enabled {
            return Err("playtime_disabled".to_owned());
        }
    }
    if backup::METHODS.contains(&method) {
        return backup::dispatch(state, method, args).await;
    }
    if db::METHODS.contains(&method) {
        return db::dispatch(state, method, args).await;
    }
    if import::METHODS.contains(&method) {
        return import::dispatch(state, method, args).await;
    }
    if sync::METHODS.contains(&method) {
        return sync::dispatch(state, method, args).await;
    }
    Err(format!("Plugin has no method {method}"))
}
