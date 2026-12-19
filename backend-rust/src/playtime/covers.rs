use crate::{
    artwork::{self, ArtworkSlot},
    matching,
    providers::steam,
    state::AppState,
    steamgriddb,
    storage,
};
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Map, Value, json};
use std::{
    collections::{HashMap, HashSet},
    fs,
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};

const NEGATIVE_CACHE_TTL_SECS: i64 = 14 * 24 * 3600;
const MAX_SNAPSHOT_BYTES: u64 = 2 * 1024 * 1024;
const MAX_REQUESTS_PER_CALL: usize = 60;
const MAX_ONLINE_LOOKUPS_PER_CALL: usize = 8;
const COVER_EXTENSIONS: [&str; 4] = ["jpg", "png", "webp", "jpeg"];

#[derive(Clone, Debug)]
pub struct CoverRequest {
    pub game_id: String,
    pub name: String,
    pub allow_online: bool,
}

fn now_secs() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs() as i64
}

fn is_safe_cover_id(game_id: &str) -> bool {
    !game_id.is_empty()
        && game_id.len() <= 64
        && game_id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
}

pub fn covers_dir(runtime_root: &Path) -> Option<PathBuf> {
    if runtime_root.as_os_str().is_empty() {
        return None;
    }
    Some(runtime_root.join("covers"))
}

fn find_saved_cover_file(runtime_root: &Path, game_id: &str) -> Option<PathBuf> {
    if !is_safe_cover_id(game_id) {
        return None;
    }
    let dir = covers_dir(runtime_root)?;
    for ext in COVER_EXTENSIONS {
        let candidate = dir.join(format!("{game_id}.{ext}"));
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    None
}

fn read_image_data_url(path: &Path) -> Option<String> {
    let metadata = fs::metadata(path).ok()?;
    if metadata.len() == 0 || metadata.len() > MAX_SNAPSHOT_BYTES {
        return None;
    }
    let bytes = fs::read(path).ok()?;
    let (_, mime) = artwork::sniff_image_format(&bytes)?;
    Some(format!("data:{mime};base64,{}", artwork::encode_base64(&bytes)))
}

fn find_local_grid_cover(app_id: u32, grid_dir: Option<&Path>) -> Option<PathBuf> {
    let grid_dir = grid_dir?;
    for slot in [ArtworkSlot::Wide, ArtworkSlot::Hero, ArtworkSlot::Cover] {
        if let Some(path) = artwork::local_slot_file(app_id, slot, Some(grid_dir), None) {
            return Some(path);
        }
    }
    None
}

/// Copies a local Steam `config/grid/` image into `playtime/covers/<game_id>.<ext>` so
/// custom local artwork survives future shortcut deletion or grid cleanup.
pub fn snapshot_local_grid_cover(
    runtime_root: &Path,
    game_id: &str,
    grid_dir: Option<&Path>,
) -> Option<PathBuf> {
    if let Some(existing) = find_saved_cover_file(runtime_root, game_id) {
        return Some(existing);
    }
    if !is_safe_cover_id(game_id) {
        return None;
    }
    let app_id: u32 = game_id.parse().ok().filter(|id| *id > 0)?;
    let source = find_local_grid_cover(app_id, grid_dir)?;
    let metadata = fs::metadata(&source).ok()?;
    if metadata.len() == 0 || metadata.len() > MAX_SNAPSHOT_BYTES {
        return None;
    }
    let bytes = fs::read(&source).ok()?;
    let (ext, _) = artwork::sniff_image_format(&bytes)?;
    let dir = covers_dir(runtime_root)?;
    if fs::create_dir_all(&dir).is_err() {
        return Some(source);
    }
    let target = dir.join(format!("{game_id}.{ext}"));
    let tmp = dir.join(format!(".{game_id}.{ext}.tmp"));
    if fs::write(&tmp, &bytes).and_then(|()| fs::rename(&tmp, &target)).is_ok() {
        Some(target)
    } else {
        let _ = fs::remove_file(&tmp);
        Some(source)
    }
}

fn cache_table_exists(connection: &Connection) -> bool {
    connection
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'game_cover_cache')",
            [],
            |row| row.get(0),
        )
        .unwrap_or(false)
}

fn read_cached_cover(
    connection: &Connection,
    game_id: &str,
) -> Result<Option<(Option<String>, String, i64)>, String> {
    if !cache_table_exists(connection) {
        return Ok(None);
    }
    connection
        .query_row(
            "SELECT cover_url, source, checked_at FROM game_cover_cache WHERE game_id = ?1",
            [game_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .optional()
        .map_err(|error| error.to_string())
}

fn write_cached_cover(
    connection: &Connection,
    game_id: &str,
    cover_url: Option<&str>,
    source: &str,
) -> Result<(), String> {
    if !cache_table_exists(connection) {
        return Ok(());
    }
    connection
        .execute(
            "INSERT INTO game_cover_cache(game_id, cover_url, source, checked_at)
             VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT(game_id) DO UPDATE SET
                 cover_url = excluded.cover_url,
                 source = excluded.source,
                 checked_at = excluded.checked_at",
            params![game_id, cover_url, source, now_secs()],
        )
        .map_err(|error| error.to_string())?;
    Ok(())
}

fn first_metadata_screenshot_url(record: &Value) -> Option<String> {
    record
        .get("screenshots")
        .and_then(Value::as_array)
        .and_then(|items| {
            items.iter().find_map(|item| {
                item.get("url")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|url| url.starts_with("https://"))
                    .map(str::to_owned)
            })
        })
}

fn best_steam_asset_url(assets: &artwork::ResolvedSteamAssets) -> Option<String> {
    assets
        .wide
        .clone()
        .or_else(|| assets.hero.clone())
        .or_else(|| assets.cover.clone())
}

fn steam_header_url(steam_appid: u32) -> String {
    format!("https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/{steam_appid}/header.jpg")
}

/// Best-effort Tier 3 preservation on session commit: sync external IDs from Decky Metadata,
/// snapshot local grid art, and seed a syncable cover URL when a Steam match or screenshot exists.
pub async fn preserve_session_game_assets(state: &AppState, game_id: &str) {
    let record = {
        let Ok(store) = state.store().await else {
            return;
        };
        store.data()["metadata"].get(game_id).cloned()
    };
    let gid = game_id.to_owned();
    let rec_for_db = record.clone();
    let _ = state
        .playtime
        .db
        .with_conn(move |connection| {
            let _ = super::db::identity::sync_metadata_record(
                connection,
                &gid,
                rec_for_db.as_ref(),
            );
            if let Some(rec) = rec_for_db.as_ref() {
                let existing = read_cached_cover(connection, &gid)?.and_then(|(url, _, _)| url);
                if existing.is_none() {
                    if let Some(steam_appid) = storage::positive_steam_app_id(&rec["steam_appid"]) {
                        let url = steam_header_url(steam_appid);
                        let _ = write_cached_cover(connection, &gid, Some(&url), "metadata_steam");
                    } else if let Some(shot) = first_metadata_screenshot_url(rec) {
                        let _ =
                            write_cached_cover(connection, &gid, Some(&shot), "metadata_screenshot");
                    }
                }
            }
            Ok(())
        })
        .await;

    let runtime_root = state.playtime.runtime_root.clone();
    let gid = game_id.to_owned();
    let _ = tokio::task::spawn_blocking(move || {
        let grid_dir = artwork::first_user_grid_dir();
        let _ = snapshot_local_grid_cover(&runtime_root, &gid, grid_dir.as_deref());
    })
    .await;
}

struct DbCoverState {
    cached: HashMap<String, (Option<String>, String, i64)>,
    external_steam: HashMap<String, u32>,
    sibling_by_clean_name: HashMap<String, Vec<String>>,
}

fn load_db_cover_state(connection: &Connection, game_ids: &[String]) -> Result<DbCoverState, String> {
    let mut cached = HashMap::new();
    if cache_table_exists(connection) {
        let mut stmt = connection
            .prepare("SELECT game_id, cover_url, source, checked_at FROM game_cover_cache")
            .map_err(|error| error.to_string())?;
        let rows = stmt
            .query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, Option<String>>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, i64>(3)?,
                ))
            })
            .map_err(|error| error.to_string())?;
        for row in rows {
            let (gid, url, source, checked_at) = row.map_err(|error| error.to_string())?;
            cached.insert(gid, (url, source, checked_at));
        }
    }

    let mut external_steam = HashMap::new();
    let has_ext: bool = connection
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'game_external_id')",
            [],
            |row| row.get(0),
        )
        .unwrap_or(false);
    if has_ext {
        let mut stmt = connection
            .prepare("SELECT game_id, external_id FROM game_external_id WHERE namespace = 'steam'")
            .map_err(|error| error.to_string())?;
        let rows = stmt
            .query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)))
            .map_err(|error| error.to_string())?;
        for row in rows {
            let (gid, ext) = row.map_err(|error| error.to_string())?;
            if let Ok(appid) = ext.parse::<u32>() {
                if appid > 0 && appid < 0x8000_0000 {
                    external_steam.insert(gid, appid);
                }
            }
        }
    }

    let mut sibling_by_clean_name: HashMap<String, Vec<String>> = HashMap::new();
    let requested_set: HashSet<&str> = game_ids.iter().map(String::as_str).collect();
    let mut stmt = connection
        .prepare("SELECT game_id, name FROM game_dict")
        .map_err(|error| error.to_string())?;
    let rows = stmt
        .query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, Option<String>>(1)?)))
        .map_err(|error| error.to_string())?;
    for row in rows {
        let (gid, name) = row.map_err(|error| error.to_string())?;
        if let Some(name) = name {
            let clean = matching::clean_game_title(&name).to_ascii_lowercase();
            if !clean.is_empty() && (!requested_set.is_empty() || !cached.is_empty()) {
                sibling_by_clean_name.entry(clean).or_default().push(gid);
            }
        }
    }

    Ok(DbCoverState {
        cached,
        external_steam,
        sibling_by_clean_name,
    })
}

async fn lookup_sgdb_wide_cover(state: &AppState, title: &str) -> Option<String> {
    let clean = matching::clean_game_title(title);
    if clean.is_empty() {
        return None;
    }
    let games = steamgriddb::sgdb_search_games(state, &json!(clean)).await.ok()?;
    let first_id = games
        .as_array()?
        .first()?
        .get("id")?
        .as_u64()
        .filter(|id| *id > 0)?;
    for slot in ["wide", "hero", "cover"] {
        if let Ok(page) =
            steamgriddb::sgdb_list_assets(state, &json!(first_id), &json!(slot), &json!(0), &Value::Null)
                .await
        {
            if let Some(url) = page
                .get("items")
                .and_then(Value::as_array)
                .and_then(|items| items.first())
                .and_then(|item| item.get("thumb").or_else(|| item.get("url")))
                .and_then(Value::as_str)
                .filter(|url| steamgriddb::is_allowed_sgdb_url(url))
            {
                return Some(url.to_owned());
            }
        }
    }
    None
}

pub async fn resolve_covers(
    state: &AppState,
    raw_requests: &Value,
) -> Result<Value, String> {
    let items = raw_requests
        .as_array()
        .ok_or_else(|| "requests must be a list".to_owned())?;
    let mut requests = Vec::new();
    let mut seen = HashSet::new();
    for item in items.iter().take(MAX_REQUESTS_PER_CALL) {
        let Some(game_id) = item.get("game_id").and_then(Value::as_str).map(str::trim) else {
            continue;
        };
        if game_id.is_empty() || !seen.insert(game_id.to_owned()) {
            continue;
        }
        let name = item
            .get("name")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_owned();
        let allow_online = item
            .get("allow_online")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        requests.push(CoverRequest {
            game_id: game_id.to_owned(),
            name,
            allow_online,
        });
    }
    if requests.is_empty() {
        return Ok(json!({ "covers": {} }));
    }

    let metadata = {
        let store = state.store().await?;
        store.data()["metadata"].clone()
    };
    let metadata_by_clean_title: HashMap<String, Value> = metadata
        .as_object()
        .map(|records| {
            let mut map = HashMap::new();
            for record in records.values() {
                if let Some(title) = record.get("title").and_then(Value::as_str) {
                    let clean = matching::clean_game_title(title).to_ascii_lowercase();
                    if !clean.is_empty() {
                        map.entry(clean).or_insert_with(|| record.clone());
                    }
                }
            }
            map
        })
        .unwrap_or_default();

    let requested_ids: Vec<String> = requests.iter().map(|r| r.game_id.clone()).collect();
    let db_state = state
        .playtime
        .db
        .with_conn(move |connection| load_db_cover_state(connection, &requested_ids))
        .await?;

    let runtime_root = state.playtime.runtime_root.clone();
    let grid_dir = tokio::task::spawn_blocking(artwork::first_user_grid_dir)
        .await
        .ok()
        .flatten();

    let mut covers = Map::new();
    let mut cache_updates: Vec<(String, Option<String>, &'static str)> = Vec::new();
    let mut pending_online: Vec<(CoverRequest, Option<u32>, Option<String>)> = Vec::new();
    let now = now_secs();

    for req in requests {
        // 1. Tier 3 preserved local cover file
        let runtime_clone = runtime_root.clone();
        let gid_clone = req.game_id.clone();
        let grid_clone = grid_dir.clone();
        let local_data_url = tokio::task::spawn_blocking(move || {
            if let Some(saved) = find_saved_cover_file(&runtime_clone, &gid_clone) {
                return read_image_data_url(&saved);
            }
            // Check local Steam config/grid/ (works even when shortcut was deleted!) and snapshot it.
            let snapshotted =
                snapshot_local_grid_cover(&runtime_clone, &gid_clone, grid_clone.as_deref())?;
            read_image_data_url(&snapshotted)
        })
        .await
        .ok()
        .flatten();
        if let Some(data_url) = local_data_url {
            covers.insert(req.game_id, Value::String(data_url));
            continue;
        }

        // 2. Persistent SQLite cover cache
        if let Some((Some(url), _, _)) = db_state.cached.get(&req.game_id) {
            covers.insert(req.game_id, Value::String(url.clone()));
            continue;
        }

        // 3. External ID / Decky Metadata (by game_id or normalized title)
        let clean_name = matching::clean_game_title(&req.name).to_ascii_lowercase();
        let meta_record = metadata
            .get(&req.game_id)
            .or_else(|| metadata_by_clean_title.get(&clean_name));
        let meta_steam_appid = db_state
            .external_steam
            .get(&req.game_id)
            .copied()
            .or_else(|| meta_record.and_then(|rec| storage::positive_steam_app_id(&rec["steam_appid"])));
        let meta_screenshot = meta_record.and_then(first_metadata_screenshot_url);

        if let Some(steam_appid) = meta_steam_appid {
            if !req.allow_online {
                let url = steam_header_url(steam_appid);
                cache_updates.push((req.game_id.clone(), Some(url.clone()), "metadata_steam"));
                covers.insert(req.game_id, Value::String(url));
                continue;
            }
            // Fall through to online StoreBrowse resolution below so hashed headers also resolve.
        } else if let Some(shot) = meta_screenshot.clone() {
            cache_updates.push((req.game_id.clone(), Some(shot.clone()), "metadata_screenshot"));
            covers.insert(req.game_id, Value::String(shot));
            continue;
        }

        // 4. Sibling game in playtime.db with the same cleaned title
        let mut sibling_hit = None;
        if !clean_name.is_empty() {
            if let Some(siblings) = db_state.sibling_by_clean_name.get(&clean_name) {
                for sibling_id in siblings {
                    if sibling_id == &req.game_id {
                        continue;
                    }
                    if let Some((Some(url), _, _)) = db_state.cached.get(sibling_id) {
                        sibling_hit = Some((url.clone(), true));
                        break;
                    }
                    if let Some(steam_appid) = db_state.external_steam.get(sibling_id) {
                        sibling_hit = Some((steam_header_url(*steam_appid), true));
                        break;
                    }
                    if let Ok(appid) = sibling_id.parse::<u32>() {
                        if appid > 0 && appid < 0x8000_0000 {
                            sibling_hit = Some((steam_header_url(appid), true));
                            break;
                        }
                    }
                    let rt = runtime_root.clone();
                    let sid = sibling_id.clone();
                    let gd = grid_dir.clone();
                    if let Ok(Some(data_url)) = tokio::task::spawn_blocking(move || {
                        let path = find_saved_cover_file(&rt, &sid)
                            .or_else(|| snapshot_local_grid_cover(&rt, &sid, gd.as_deref()))?;
                        read_image_data_url(&path)
                    })
                    .await
                    {
                        sibling_hit = Some((data_url, false));
                        break;
                    }
                }
            }
        }
        if let Some((url, persistable)) = sibling_hit {
            if persistable {
                cache_updates.push((req.game_id.clone(), Some(url.clone()), "sibling"));
            }
            covers.insert(req.game_id, Value::String(url));
            continue;
        }

        // 5. Queue for bounded Tier 2 online lookup if allowed and not negatively cached
        if req.allow_online {
            let negatively_cached = db_state
                .cached
                .get(&req.game_id)
                .is_some_and(|(url, source, checked_at)| {
                    url.is_none()
                        && source == "none"
                        && now.saturating_sub(*checked_at) < NEGATIVE_CACHE_TTL_SECS
                });
            if !negatively_cached && pending_online.len() < MAX_ONLINE_LOOKUPS_PER_CALL {
                pending_online.push((req, meta_steam_appid, meta_screenshot));
            }
        }
    }

    // Tier 2: bounded online lookups (StoreBrowse for Steam IDs, Steam Search -> SGDB for Non-Steam)
    for (req, meta_steam_appid, meta_screenshot) in pending_online {
        let native_steam_id = req
            .game_id
            .parse::<u32>()
            .ok()
            .filter(|id| *id > 0 && *id < 0x8000_0000);
        let steam_id = meta_steam_appid.or(native_steam_id);
        let mut resolved_url: Option<String> = None;
        let mut source_tag: &'static str = "none";

        if let Some(appid) = steam_id {
            let assets =
                artwork::resolve_steam_assets(&state.http, &state.artwork_asset_cache, appid).await;
            if let Some(url) = best_steam_asset_url(&assets) {
                resolved_url = Some(url);
                source_tag = if meta_steam_appid.is_some() {
                    "metadata_steam"
                } else {
                    "steam_browse"
                };
            }
        }

        if resolved_url.is_none() && native_steam_id.is_none() && !req.name.is_empty() {
            let (matched_appid, _) =
                steam::resolve_steam_appid_for_title(&state.http, &req.name, None, "english", None)
                    .await;
            if let Some(appid) = matched_appid.and_then(|id| u32::try_from(id).ok()) {
                let assets =
                    artwork::resolve_steam_assets(&state.http, &state.artwork_asset_cache, appid)
                        .await;
                if let Some(url) = best_steam_asset_url(&assets) {
                    resolved_url = Some(url);
                    source_tag = "steam_search";
                }
            }
            if resolved_url.is_none() {
                if let Some(sgdb_url) = lookup_sgdb_wide_cover(state, &req.name).await {
                    resolved_url = Some(sgdb_url);
                    source_tag = "sgdb_search";
                }
            }
        }

        if resolved_url.is_none() {
            if let Some(shot) = meta_screenshot {
                resolved_url = Some(shot);
                source_tag = "metadata_screenshot";
            }
        }

        if let Some(url) = resolved_url {
            cache_updates.push((req.game_id.clone(), Some(url.clone()), source_tag));
            covers.insert(req.game_id, Value::String(url));
        } else {
            cache_updates.push((req.game_id, None, "none"));
        }
    }

    if !cache_updates.is_empty() {
        let _ = state
            .playtime
            .db
            .with_conn(move |connection| {
                for (gid, url, source) in cache_updates {
                    let _ = write_cached_cover(connection, &gid, url.as_deref(), source);
                }
                Ok(())
            })
            .await;
    }

    Ok(json!({ "covers": Value::Object(covers) }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};

    static TEST_DIR_COUNTER: AtomicU64 = AtomicU64::new(0);

    fn temp_dir() -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "playtime-covers-test-{}-{}",
            std::process::id(),
            TEST_DIR_COUNTER.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn snapshots_local_grid_wide_before_hero_and_cover_and_survives_grid_deletion() {
        let root = temp_dir();
        let grid = root.join("grid");
        let runtime = root.join("playtime");
        fs::create_dir_all(&grid).unwrap();
        let png = b"\x89PNG\r\n\x1a\nfake-wide-png";
        let hero = b"\x89PNG\r\n\x1a\nfake-hero-png";
        fs::write(grid.join("3000000001.png"), png).unwrap();
        fs::write(grid.join("3000000001_hero.png"), hero).unwrap();

        let saved = snapshot_local_grid_cover(&runtime, "3000000001", Some(&grid)).unwrap();
        assert!(saved.starts_with(runtime.join("covers")));
        assert_eq!(fs::read(&saved).unwrap(), png);

        // Even after Steam's grid folder is deleted, the preserved cover remains readable.
        fs::remove_dir_all(&grid).unwrap();
        let preserved = find_saved_cover_file(&runtime, "3000000001").unwrap();
        let data_url = read_image_data_url(&preserved).unwrap();
        assert!(data_url.starts_with("data:image/png;base64,"));

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn rejects_path_traversal_game_ids_when_snapshotting_covers() {
        let root = temp_dir();
        assert!(find_saved_cover_file(&root, "../escape").is_none());
        assert!(snapshot_local_grid_cover(&root, "../escape", None).is_none());
        let _ = fs::remove_dir_all(&root);
    }
}
