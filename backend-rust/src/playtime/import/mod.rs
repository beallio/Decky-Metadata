mod database;

use crate::state::AppState;
use decky_plugin::MethodResult;
use serde_json::Value;
use std::{collections::HashSet, sync::Arc};

pub const METHODS: &[&str] = &["playtime_import_scan", "playtime_import_run"];

pub async fn dispatch(state: Arc<AppState>, method: &str, args: Vec<Value>) -> MethodResult {
    match method {
        "playtime_import_scan" => {
            if !args.is_empty() {
                return Err(format!("expected 0 arguments, got {}", args.len()));
            }
            let runtime_root = state.playtime.runtime_root.clone();
            tokio::task::spawn_blocking(move || database::scan(&runtime_root))
                .await
                .map_err(|error| error.to_string())?
        }
        "playtime_import_run" => {
            if args.len() != 1 {
                return Err(format!("expected 1 argument, got {}", args.len()));
            }
            let request = args[0]
                .as_object()
                .filter(|object| object.len() == 2)
                .ok_or_else(|| "invalid_playtime_import_request".to_owned())?;
            let account_values = request
                .get("accounts")
                .and_then(Value::as_array)
                .ok_or_else(|| "invalid_playtime_import_accounts".to_owned())?;
            let mut seen = HashSet::with_capacity(account_values.len());
            let mut accounts = Vec::with_capacity(account_values.len());
            for value in account_values {
                let steam_id = value
                    .as_str()
                    .filter(|id| !id.is_empty() && id.bytes().all(|byte| byte.is_ascii_digit()))
                    .ok_or_else(|| "invalid_playtime_import_account".to_owned())?;
                if !seen.insert(steam_id.to_owned()) {
                    return Err("duplicate_playtime_import_account".to_owned());
                }
                accounts.push(steam_id.to_owned());
            }
            let legacy_target = match request.get("legacy_target") {
                Some(Value::Null) => None,
                Some(value) => Some(
                    value
                        .as_str()
                        .filter(|id| !id.is_empty() && id.bytes().all(|byte| byte.is_ascii_digit()))
                        .ok_or_else(|| "invalid_playtime_import_target".to_owned())?
                        .to_owned(),
                ),
                None => return Err("invalid_playtime_import_target".to_owned()),
            };
            let result = database::run(
                &state.playtime.runtime_root,
                &state.playtime.db,
                accounts,
                legacy_target,
                &state.playtime.db.device_id(),
            )
            .await?;
            if let Ok(store) = state.store().await {
                let metadata = store.data()["metadata"].clone();
                let _ = state
                    .playtime
                    .db
                    .with_conn(move |connection| {
                        super::db::identity::sync_all_metadata(connection, &metadata)
                    })
                    .await;
            }
            Ok(result)
        }
        _ => Err(format!("Plugin has no method {method}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn importer_methods_are_registered() {
        assert_eq!(METHODS, &["playtime_import_scan", "playtime_import_run"]);
    }
}
