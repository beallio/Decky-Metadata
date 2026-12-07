mod checksum;
mod coordinator;
mod direct;
mod filesystem;
mod heroic;
mod models;
mod steam_shortcuts;

use crate::state::AppState;
use decky_plugin::MethodResult;
use serde_json::{Value, json};
use std::sync::Arc;

pub const METHODS: &[&str] = &[
    "playtime_get_game_checksum",
    "playtime_resolve_game_payloads",
    "playtime_is_flatpak_app_installed",
    "playtime_get_shortcut_app_details",
];

/// Shortcut lookup takes an explicit decimal Steam user ID as the second
/// positional argument for checksum and shortcut-details RPCs; this fork's
/// `DbState` does not yet expose PlayTime's current-user accessor.
pub async fn dispatch(_state: Arc<AppState>, method: &str, args: Vec<Value>) -> MethodResult {
    match method {
        "playtime_get_game_checksum" => {
            let evidence = args.first().cloned().unwrap_or(Value::Null);
            let user_id = args.get(1).and_then(Value::as_str);
            Ok(checksum::get_checksum(&evidence, user_id).await)
        }
        "playtime_resolve_game_payloads" => {
            let requests = args.first().cloned().unwrap_or(Value::Null);
            Ok(coordinator::resolve_batch(&requests).await)
        }
        "playtime_is_flatpak_app_installed" => {
            let Some(app_id) = args.first().and_then(Value::as_str).map(str::to_owned) else {
                return Ok(Value::Bool(false));
            };
            let installed =
                tokio::task::spawn_blocking(move || direct::is_flatpak_app_installed(&app_id))
                    .await
                    .unwrap_or(false);
            Ok(Value::Bool(installed))
        }
        "playtime_get_shortcut_app_details" => {
            let Some(raw_id) = args.first() else {
                return Ok(json!({"status":"failure", "reason":"missing-details"}));
            };
            let app_id = raw_id
                .as_i64()
                .map(|value| value as u32)
                .or_else(|| raw_id.as_u64().map(|value| value as u32));
            let Some(app_id) = app_id else {
                return Ok(json!({"status":"failure", "reason":"missing-details"}));
            };
            let user_id = args.get(1).and_then(Value::as_str).map(str::to_owned);
            Ok(tokio::task::spawn_blocking(move || {
                steam_shortcuts::shortcut_details(app_id, user_id.as_deref())
            })
            .await
            .unwrap_or_else(|_| json!({"status":"failure", "reason":"callback-error"})))
        }
        _ => Err(format!("Plugin has no method {method}")),
    }
}

#[cfg(test)]
mod tests {
    use super::checksum::hash_file;
    use std::{
        fs::{self, File},
        io::Write,
        path::PathBuf,
        sync::atomic::{AtomicU64, Ordering},
    };

    static NEXT_TEMP: AtomicU64 = AtomicU64::new(0);

    struct TempDir(PathBuf);

    impl TempDir {
        fn new() -> Self {
            let path = std::env::temp_dir().join(format!(
                "playtime-resolution-{}-{}",
                std::process::id(),
                NEXT_TEMP.fetch_add(1, Ordering::Relaxed)
            ));
            fs::create_dir(&path).unwrap();
            Self(path)
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn checksum_matches_playtime_head_tail_reference_digests() {
        let temp = TempDir::new();
        let path = temp.0.join("payload");
        let pattern: Vec<u8> = (0..=255).collect();
        let expected = [
            (
                0,
                "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
            ),
            (
                1,
                "6e340b9cffb37a989ca544e6bb780a2c78901d3fb33738768511a30617afa01d",
            ),
            (
                16 * 1024 * 1024 - 1,
                "29f9144eaf55cfa43119b96e3eac0733c6bfb0c1e87528a2c5af7d5aa36163c8",
            ),
            (
                32 * 1024 * 1024,
                "e09320c5b00b34bb704802136c599a95b3996332ba84d7c7f21112b6231b6bd0",
            ),
            (
                32 * 1024 * 1024 + 1,
                "25ade7930641e783e868feb4361fd7c848f77df4600da675127d9929904954bb",
            ),
        ];

        for (size, digest) in expected {
            let mut file = File::create(&path).unwrap();
            for offset in (0..size).step_by(pattern.len()) {
                file.write_all(&pattern[..(size - offset).min(pattern.len())])
                    .unwrap();
            }
            drop(file);
            assert_eq!(
                hash_file(&path).unwrap().as_deref(),
                Some(digest),
                "size {size}"
            );
        }
    }
}
