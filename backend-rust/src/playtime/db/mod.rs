use crate::state::AppState;
use decky_plugin::MethodResult;
use serde_json::Value;
use std::sync::Arc;

pub const METHODS: &[&str] = &[];

#[derive(Default)]
pub struct DbState;

impl DbState {
    pub async fn shutdown(&self) {}
}

pub async fn dispatch(_state: Arc<AppState>, method: &str, _args: Vec<Value>) -> MethodResult {
    Err(format!("Plugin has no method {method}"))
}
