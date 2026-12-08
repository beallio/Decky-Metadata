use crate::{
    http::{Http, Redirects},
    shortcuts_vdf::Shortcut,
    state::AppState,
    steam_paths,
    storage,
};
use reqwest::Method;
use serde_json::{Map, Value, json};
use std::{
    collections::HashMap,
    fs,
    path::{Path, PathBuf},
    time::{Duration, Instant},
    fmt::Write as _,
};
use tokio::sync::Mutex;

const STORE_BROWSE_URL: &str = "https://api.steampowered.com/IStoreBrowseService/GetItems/v1/";
const STORE_ASSET_CDN: &str = "https://shared.steamstatic.com/store_item_assets/";
const COMMUNITY_ICON_BASE: &str = "https://shared.steamstatic.com/community_assets/images/apps/";
const ASSET_CACHE_TTL: Duration = Duration::from_secs(600);
const ASSET_FETCH_TIMEOUT: Duration = Duration::from_secs(20);
const MAX_IMAGE_BYTES: usize = 10 * 1024 * 1024;
const MAX_PREVIEW_BYTES: u64 = 4 * 1024 * 1024;
const GRID_EXTENSIONS: [&str; 5] = ["png", "jpg", "jpeg", "webp", "ico"];

#[derive(Clone, Copy, Debug, Eq, PartialEq, Hash)]
pub enum ArtworkSlot {
    Cover,
    Wide,
    Hero,
    Logo,
    Icon,
}

pub const ALL_SLOTS: [ArtworkSlot; 5] = [
    ArtworkSlot::Cover,
    ArtworkSlot::Wide,
    ArtworkSlot::Hero,
    ArtworkSlot::Logo,
    ArtworkSlot::Icon,
];

impl ArtworkSlot {
    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "cover" => Some(Self::Cover),
            "wide" => Some(Self::Wide),
            "hero" => Some(Self::Hero),
            "logo" => Some(Self::Logo),
            "icon" => Some(Self::Icon),
            _ => None,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Cover => "cover",
            Self::Wide => "wide",
            Self::Hero => "hero",
            Self::Logo => "logo",
            Self::Icon => "icon",
        }
    }

    pub fn grid_stem(self, app_id: u32) -> String {
        match self {
            Self::Cover => format!("{app_id}p"),
            Self::Wide => format!("{app_id}"),
            Self::Hero => format!("{app_id}_hero"),
            Self::Logo => format!("{app_id}_logo"),
            Self::Icon => format!("{app_id}_icon"),
        }
    }
}

#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct ResolvedSteamAssets {
    pub cover: Option<String>,
    pub wide: Option<String>,
    pub hero: Option<String>,
    pub logo: Option<String>,
    pub icon: Option<String>,
}

impl ResolvedSteamAssets {
    pub fn get(&self, slot: ArtworkSlot) -> Option<&str> {
        match slot {
            ArtworkSlot::Cover => self.cover.as_deref(),
            ArtworkSlot::Wide => self.wide.as_deref(),
            ArtworkSlot::Hero => self.hero.as_deref(),
            ArtworkSlot::Logo => self.logo.as_deref(),
            ArtworkSlot::Icon => self.icon.as_deref(),
        }
    }
}

#[derive(Default)]
pub struct AssetCache {
    entries: HashMap<u32, (Instant, ResolvedSteamAssets)>,
}

impl AssetCache {
    pub fn get(&self, steam_appid: u32) -> Option<ResolvedSteamAssets> {
        let (stored_at, assets) = self.entries.get(&steam_appid)?;
        (stored_at.elapsed() < ASSET_CACHE_TTL).then(|| assets.clone())
    }

    pub fn insert(&mut self, steam_appid: u32, assets: ResolvedSteamAssets) {
        if self.entries.len() >= 512 {
            self.entries.retain(|_, (stored_at, _)| stored_at.elapsed() < ASSET_CACHE_TTL);
            if self.entries.len() >= 512 && !self.entries.contains_key(&steam_appid) {
                if let Some(oldest) = self
                    .entries
                    .iter()
                    .min_by_key(|(_, (stored_at, _))| stored_at)
                    .map(|(appid, _)| *appid)
                {
                    self.entries.remove(&oldest);
                }
            }
        }
        self.entries.insert(steam_appid, (Instant::now(), assets));
    }
}

pub fn is_allowed_steam_asset_url(raw: &str) -> bool {
    let Ok(url) = reqwest::Url::parse(raw) else {
        return false;
    };
    if url.scheme() != "https" || !url.username().is_empty() || url.password().is_some() {
        return false;
    }
    if url.port_or_known_default() != Some(443) {
        return false;
    }
    let Some(host) = url.host_str().map(str::to_ascii_lowercase) else {
        return false;
    };
    host == "steamstatic.com"
        || host.ends_with(".steamstatic.com")
        || host == "steamcdn-a.akamaihd.net"
        || host == "media.steampowered.com"
}

pub fn sniff_image_format(bytes: &[u8]) -> Option<(&'static str, &'static str)> {
    if bytes.len() >= 8 && bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        return Some(("png", "image/png"));
    }
    if bytes.len() >= 3 && bytes.starts_with(&[0xff, 0xd8, 0xff]) {
        return Some(("jpg", "image/jpeg"));
    }
    if bytes.len() >= 12 && bytes.starts_with(b"RIFF") && &bytes[8..12] == b"WEBP" {
        return Some(("webp", "image/webp"));
    }
    if bytes.len() >= 4 && bytes.starts_with(&[0x00, 0x00, 0x01, 0x00]) {
        return Some(("ico", "image/x-icon"));
    }
    None
}

pub fn encode_base64(input: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut output = String::with_capacity(input.len().div_ceil(3) * 4);
    for chunk in input.chunks(3) {
        let b0 = chunk[0];
        let b1 = *chunk.get(1).unwrap_or(&0);
        let b2 = *chunk.get(2).unwrap_or(&0);
        output.push(TABLE[(b0 >> 2) as usize] as char);
        output.push(TABLE[(((b0 & 0x03) << 4) | (b1 >> 4)) as usize] as char);
        if chunk.len() > 1 {
            output.push(TABLE[(((b1 & 0x0f) << 2) | (b2 >> 6)) as usize] as char);
        } else {
            output.push('=');
        }
        if chunk.len() > 2 {
            output.push(TABLE[(b2 & 0x3f) as usize] as char);
        } else {
            output.push('=');
        }
    }
    output
}
fn base64_value(value: u8) -> Option<u8> {
    match value {
        b'A'..=b'Z' => Some(value - b'A'),
        b'a'..=b'z' => Some(value - b'a' + 26),
        b'0'..=b'9' => Some(value - b'0' + 52),
        b'+' => Some(62),
        b'/' => Some(63),
        _ => None,
    }
}

fn decode_base64(encoded: &str) -> Result<Vec<u8>, String> {
    let input = encoded.as_bytes();
    if input.len() % 4 != 0 || input.len() / 4 > MAX_IMAGE_BYTES.div_ceil(3) {
        return Err("artwork_invalid_image".to_owned());
    }
    let mut output = Vec::with_capacity(input.len() / 4 * 3);
    for (index, chunk) in input.chunks_exact(4).enumerate() {
        let last = index + 1 == input.len() / 4;
        let a = base64_value(chunk[0]).ok_or_else(|| "artwork_invalid_image".to_owned())?;
        let b = base64_value(chunk[1]).ok_or_else(|| "artwork_invalid_image".to_owned())?;
        let pad_c = chunk[2] == b'=';
        let pad_d = chunk[3] == b'=';
        if ((pad_c || pad_d) && !last) || (pad_c && !pad_d) {
            return Err("artwork_invalid_image".to_owned());
        }
        if pad_c {
            if b & 0x0f != 0 {
                return Err("artwork_invalid_image".to_owned());
            }
            output.push((a << 2) | (b >> 4));
            continue;
        }
        let c = base64_value(chunk[2]).ok_or_else(|| "artwork_invalid_image".to_owned())?;
        output.push((a << 2) | (b >> 4));
        output.push((b << 4) | (c >> 2));
        if pad_d {
            if c & 0x03 != 0 {
                return Err("artwork_invalid_image".to_owned());
            }
        } else {
            let d = base64_value(chunk[3]).ok_or_else(|| "artwork_invalid_image".to_owned())?;
            output.push((c << 6) | d);
        }
    }
    if output.len() > MAX_IMAGE_BYTES {
        return Err("artwork_invalid_image".to_owned());
    }
    Ok(output)
}

pub(crate) fn sha256_hex(bytes: &[u8]) -> String {
    let digest = ring::digest::digest(&ring::digest::SHA256, bytes);
    let mut hex = String::with_capacity(digest.as_ref().len() * 2);
    for byte in digest.as_ref() {
        write!(hex, "{byte:02x}").expect("writing to a String cannot fail");
    }
    hex
}

pub(crate) fn fetched_asset_payload(
    slot: ArtworkSlot,
    base64: String,
    ext: &str,
    mime: &str,
    file_path: Option<String>,
    sha256: String,
) -> Value {
    json!({
        "slot": slot.as_str(),
        "base64": base64,
        "ext": ext,
        "mime": mime,
        "file_path": file_path,
        "sha256": sha256,
    })
}

pub(crate) fn validate_applied_artwork(
    app_id_arg: &Value,
    slot_arg: &Value,
    source_arg: &Value,
    sgdb_id_arg: &Value,
    steam_appid_arg: &Value,
    sha256_arg: &Value,
) -> Result<(u32, ArtworkSlot, Value), String> {
    let app_id = storage::positive_shortcut_app_id(app_id_arg)
        .ok_or("invalid_shortcut_app_id")?;
    let slot = slot_arg
        .as_str()
        .and_then(ArtworkSlot::parse)
        .ok_or("artwork_invalid_slot")?;
    let source = source_arg.as_str().ok_or("artwork_invalid_source")?;
    let (sgdb_id, steam_appid) = match source {
        "sgdb" if steam_appid_arg.is_null() => (
            Some(
                sgdb_id_arg
                    .as_u64()
                    .filter(|id| *id > 0)
                    .ok_or("artwork_invalid_sgdb_id")?,
            ),
            None,
        ),
        "sgdb" => return Err("artwork_invalid_steam_appid".to_owned()),
        "official" if sgdb_id_arg.is_null() => (
            None,
            Some(
                storage::positive_steam_app_id(steam_appid_arg)
                    .ok_or("artwork_invalid_steam_appid")?,
            ),
        ),
        "official" => return Err("artwork_invalid_sgdb_id".to_owned()),
        _ => return Err("artwork_invalid_source".to_owned()),
    };
    let sha256 = sha256_arg.as_str().ok_or("artwork_invalid_sha256")?;
    if sha256.len() != 64
        || !sha256
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
    {
        return Err("artwork_invalid_sha256".to_owned());
    }
    Ok((
        app_id,
        slot,
        json!({"source": source, "sgdb_id": sgdb_id, "steam_appid": steam_appid, "sha256": sha256}),
    ))
}

fn is_valid_applied_record(app_id: u32, slot: ArtworkSlot, record: &Value) -> bool {
    validate_applied_artwork(
        &json!(app_id),
        &json!(slot.as_str()),
        &record["source"],
        &record["sgdb_id"],
        &record["steam_appid"],
        &record["sha256"],
    )
    .is_ok()
}

fn applied_artwork_state(record: &Value, current_sha256: Option<&str>) -> Value {
    let valid_record = match record["source"].as_str() {
        Some("sgdb") => {
            record["sgdb_id"].as_u64().is_some_and(|id| id > 0)
                && record["steam_appid"].is_null()
        }
        Some("official") => {
            record["sgdb_id"].is_null()
                && storage::positive_steam_app_id(&record["steam_appid"]).is_some()
        }
        _ => false,
    };
    if valid_record
        && current_sha256.is_some_and(|sha| record["sha256"].as_str() == Some(sha))
    {
        json!({"source": record["source"], "sgdb_id": record["sgdb_id"], "steam_appid": record["steam_appid"]})
    } else {
        Value::Null
    }
}

pub async fn record_applied_artwork(
    state: &AppState,
    app_id_arg: &Value,
    slot_arg: &Value,
    source_arg: &Value,
    sgdb_id_arg: &Value,
    steam_appid_arg: &Value,
    sha256_arg: &Value,
) -> Result<Value, String> {
    let (app_id, slot, record) = validate_applied_artwork(
        app_id_arg,
        slot_arg,
        source_arg,
        sgdb_id_arg,
        steam_appid_arg,
        sha256_arg,
    )?;
    let app_key = app_id.to_string();
    let slot_key = slot.as_str();
    state
        .change(|transaction| {
            transaction.set(&["artwork_applied", &app_key, slot_key], record)?;
            Ok(Value::Bool(true))
        })
        .await
}

pub async fn forget_applied_artwork(
    state: &AppState,
    app_id_arg: &Value,
    slot_arg: &Value,
) -> Result<Value, String> {
    let app_id =
        storage::positive_shortcut_app_id(app_id_arg).ok_or("invalid_shortcut_app_id")?;
    let slot = slot_arg
        .as_str()
        .and_then(ArtworkSlot::parse)
        .ok_or("artwork_invalid_slot")?;
    let app_key = app_id.to_string();
    let slot_key = slot.as_str();
    state
        .change(|transaction| {
            remove_applied_artwork_record(transaction, &app_key, slot_key)?;
            Ok(Value::Bool(true))
        })
        .await
}

fn remove_applied_artwork_record(
    transaction: &mut storage::StoreTransaction<'_>,
    app_key: &str,
    slot_key: &str,
) -> Result<(), String> {
    transaction.remove(&["artwork_applied", app_key, slot_key])?;
    if transaction
        .get(&["artwork_applied", app_key])
        .is_some_and(|records| records.as_object().is_some_and(Map::is_empty))
    {
        transaction.remove(&["artwork_applied", app_key])?;
    }
    Ok(())
}

fn is_community_icon_hash(value: &str) -> bool {
    value.len() == 40 && value.bytes().all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
}

fn format_store_asset_url(steam_appid: u32, format_template: Option<&str>, filename: &str) -> Option<String> {
    let filename = filename.trim();
    if filename.is_empty() {
        return None;
    }
    let url = if filename.starts_with("https://") {
        filename.to_owned()
    } else if let Some(template) = format_template.filter(|template| !template.trim().is_empty()) {
        let replaced = template.trim().replace("${FILENAME}", filename);
        if replaced.starts_with("https://") {
            replaced
        } else {
            format!("{STORE_ASSET_CDN}{}", replaced.trim_start_matches('/'))
        }
    } else {
        format!("{STORE_ASSET_CDN}steam/apps/{steam_appid}/{filename}")
    };
    is_allowed_steam_asset_url(&url).then_some(url)
}

pub fn parse_store_browse_assets(steam_appid: u32, payload: &Value) -> ResolvedSteamAssets {
    let Some(assets) = payload
        .get("response")
        .and_then(|response| response.get("store_items"))
        .and_then(Value::as_array)
        .and_then(|items| items.first())
        .and_then(|item| item.get("assets"))
        .and_then(Value::as_object)
    else {
        return ResolvedSteamAssets::default();
    };
    let template = assets.get("asset_url_format").and_then(Value::as_str);
    let pick = |keys: &[&str]| -> Option<String> {
        keys.iter()
            .filter_map(|key| assets.get(*key).and_then(Value::as_str))
            .find_map(|filename| format_store_asset_url(steam_appid, template, filename))
    };
    let icon = assets
        .get("community_icon")
        .and_then(Value::as_str)
        .filter(|hash| is_community_icon_hash(hash))
        .map(|hash| format!("{COMMUNITY_ICON_BASE}{steam_appid}/{hash}.jpg"));
    ResolvedSteamAssets {
        cover: pick(&["library_capsule_2x", "library_capsule"]),
        wide: pick(&["header_2x", "header"]),
        hero: pick(&["library_hero_2x", "library_hero"]),
        // IStoreBrowseService sends no logo key; resolve_steam_assets probes the CDN for it.
        logo: None,
        icon,
    }
}

async fn probe_url_exists(http: &Http, url: &str) -> bool {
    if !is_allowed_steam_asset_url(url) {
        return false;
    }
    match http
        .request(
            Method::HEAD,
            url,
            &[],
            None,
            Duration::from_secs(8),
            8 * 1024,
            Redirects::Default,
        )
        .await
    {
        Ok(response) => (200..300).contains(&response.status),
        Err(_) => false,
    }
}

async fn probe_cdn_candidate(
    http: &Http,
    steam_appid: u32,
    filename: &str,
    needed: bool,
) -> Option<String> {
    if !needed {
        return None;
    }
    let url = format!("{STORE_ASSET_CDN}steam/apps/{steam_appid}/{filename}");
    probe_url_exists(http, &url).await.then_some(url)
}

async fn probe_missing_cdn_assets(
    http: &Http,
    steam_appid: u32,
    resolved: &mut ResolvedSteamAssets,
) {
    // Delisted or hidden titles often omit IStoreBrowseService assets; probe CDN candidates together.
    let (cover_2x, cover, wide, hero, logo_2x, logo) = tokio::join!(
        probe_cdn_candidate(
            http,
            steam_appid,
            "library_600x900_2x.jpg",
            resolved.cover.is_none()
        ),
        probe_cdn_candidate(
            http,
            steam_appid,
            "library_600x900.jpg",
            resolved.cover.is_none()
        ),
        probe_cdn_candidate(http, steam_appid, "header.jpg", resolved.wide.is_none()),
        probe_cdn_candidate(
            http,
            steam_appid,
            "library_hero.jpg",
            resolved.hero.is_none()
        ),
        probe_cdn_candidate(http, steam_appid, "logo_2x.png", resolved.logo.is_none()),
        probe_cdn_candidate(http, steam_appid, "logo.png", resolved.logo.is_none()),
    );
    resolved.cover = resolved.cover.take().or(cover_2x).or(cover);
    resolved.wide = resolved.wide.take().or(wide);
    resolved.hero = resolved.hero.take().or(hero);
    resolved.logo = resolved.logo.take().or(logo_2x).or(logo);
}

pub async fn resolve_steam_assets(
    http: &Http,
    cache: &Mutex<AssetCache>,
    steam_appid: u32,
) -> ResolvedSteamAssets {
    if let Some(cached) = cache.lock().await.get(steam_appid) {
        return cached;
    }
    let input = json!({
        "ids": [{"appid": steam_appid}],
        "context": {"language": "english", "country_code": "US"},
        "data_request": {"include_assets": true},
    });
    let mut url = reqwest::Url::parse(STORE_BROWSE_URL).expect("fixed Steam browse URL");
    url.query_pairs_mut()
        .append_pair("input_json", &input.to_string());
    let browse = http
        .json(url.as_str(), Duration::from_secs(12), 512 * 1024)
        .await;
    let browse_ok = browse.is_ok();
    let mut resolved = browse
        .map(|payload| parse_store_browse_assets(steam_appid, &payload))
        .unwrap_or_default();
    probe_missing_cdn_assets(http, steam_appid, &mut resolved).await;
    // A network failure must not hide the game's artwork for the whole TTL.
    if browse_ok || resolved != ResolvedSteamAssets::default() {
        cache.lock().await.insert(steam_appid, resolved.clone());
    }
    resolved
}

pub(crate) fn first_user_grid_dir() -> Option<PathBuf> {
    steam_paths::detect_steam_installs(&steam_paths::discover_steam_roots())
        .into_iter()
        .find_map(|install| steam_paths::preferred_userdata_dir(&install))
        .map(|user| user.join("config/grid"))
}

fn grid_dir_of(shortcut: Option<&Shortcut>) -> Option<PathBuf> {
    shortcut
        .and_then(|shortcut| shortcut.shortcut_file.parent())
        .map(|config_dir| config_dir.join("grid"))
}

fn shortcut_grid_dir(app_id: u32, shortcuts: &[Shortcut]) -> Option<PathBuf> {
    grid_dir_of(shortcuts.iter().find(|shortcut| shortcut.app_id == app_id))
        .or_else(first_user_grid_dir)
}

fn find_grid_file(grid_dir: &Path, stem: &str) -> Option<PathBuf> {
    for ext in GRID_EXTENSIONS {
        let candidate = grid_dir.join(format!("{stem}.{ext}"));
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    None
}

pub fn local_slot_file(
    app_id: u32,
    slot: ArtworkSlot,
    grid_dir: Option<&Path>,
    shortcut_icon: Option<&str>,
) -> Option<PathBuf> {
    if slot == ArtworkSlot::Icon {
        if let Some(icon) = shortcut_icon.map(str::trim).filter(|icon| !icon.is_empty()) {
            let path = PathBuf::from(icon);
            if path.is_file() {
                return Some(path);
            }
        }
    }
    let grid_dir = grid_dir?;
    find_grid_file(grid_dir, &slot.grid_stem(app_id))
}

fn preview_data_url(bytes: &[u8]) -> Option<String> {
    let (_, mime) = sniff_image_format(bytes)?;
    Some(format!("data:{mime};base64,{}", encode_base64(bytes)))
}

fn file_preview_data_url(path: &Path) -> Option<String> {
    let metadata = fs::metadata(path).ok()?;
    if metadata.len() == 0 || metadata.len() > MAX_PREVIEW_BYTES {
        return None;
    }
    preview_data_url(&fs::read(path).ok()?)
}

pub fn enabled_slots_from_settings(settings: &Value) -> [bool; 5] {
    let slots = &settings["slots"];
    [
        slots["cover"].as_bool().unwrap_or(true),
        slots["wide"].as_bool().unwrap_or(true),
        slots["hero"].as_bool().unwrap_or(true),
        slots["logo"].as_bool().unwrap_or(true),
        slots["icon"].as_bool().unwrap_or(true),
    ]
}

fn game_ids_from_value(games: &Value) -> Vec<u32> {
    games
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|item| item.get("appid").and_then(storage::positive_shortcut_app_id))
        .collect()
}

pub fn summarize_artwork_sync(
    game_ids: &[u32],
    metadata: &Value,
    locks: &Value,
    settings: &Value,
    shortcuts: &[Shortcut],
    fallback_grid_dir: Option<&Path>,
) -> Value {
    let enabled = enabled_slots_from_settings(settings);
    let enabled_indices: Vec<usize> = enabled
        .iter()
        .enumerate()
        .filter_map(|(idx, on)| on.then_some(idx))
        .collect();
    let mut matched = 0usize;
    let mut complete = 0usize;
    let mut missing_games = 0usize;
    let mut missing_slots = 0usize;
    let mut existing_enabled_slots = 0usize;
    let mut locked_games = 0usize;

    for &app_id in game_ids {
        let key = app_id.to_string();
        let Some(record) = metadata.get(&key) else {
            continue;
        };
        if storage::positive_steam_app_id(&record["steam_appid"]).is_none() {
            continue;
        }
        matched += 1;
        let locked = locks.get(&key).and_then(Value::as_bool).unwrap_or(false);
        if locked {
            locked_games += 1;
        }
        let shortcut = shortcuts.iter().find(|item| item.app_id == app_id);
        let grid_dir =
            grid_dir_of(shortcut).or_else(|| fallback_grid_dir.map(Path::to_path_buf));
        let shortcut_icon = shortcut.map(|item| item.icon.as_str());
        let mut game_missing = 0usize;
        for &idx in &enabled_indices {
            let present =
                local_slot_file(app_id, ALL_SLOTS[idx], grid_dir.as_deref(), shortcut_icon)
                    .is_some();
            if present {
                if !locked {
                    existing_enabled_slots += 1;
                }
            } else {
                game_missing += 1;
                if !locked {
                    missing_slots += 1;
                }
            }
        }
        if game_missing == 0 {
            complete += 1;
        } else {
            missing_games += 1;
        }
    }

    json!({
        "matched": matched,
        "complete": complete,
        "missing_games": missing_games,
        "missing_slots": missing_slots,
        "existing_enabled_slots": existing_enabled_slots,
        "locked_games": locked_games,
    })
}

pub async fn get_artwork_summary(state: &AppState, games: &Value) -> Result<Value, String> {
    let game_ids = game_ids_from_value(games);
    let (metadata, locks, settings) = {
        let store = state.store().await?;
        let data = store.data();
        (
            data["metadata"].clone(),
            data["artwork_locks"].clone(),
            storage::normalize_artwork_settings(&data["settings"]["steam_artwork"]),
        )
    };
    let shortcuts = state.local_shortcuts().await?;
    tokio::task::spawn_blocking(move || {
        let fallback_grid = first_user_grid_dir();
        summarize_artwork_sync(
            &game_ids,
            &metadata,
            &locks,
            &settings,
            &shortcuts,
            fallback_grid.as_deref(),
        )
    })
    .await
    .map_err(|error| error.to_string())
}

fn slot_preview_and_applied(
    file: Option<&Path>,
    app_id: u32,
    slot: ArtworkSlot,
    record: &Value,
) -> (Option<String>, Value) {
    let valid_record = is_valid_applied_record(app_id, slot, record);
    if valid_record {
        let bytes = file.and_then(|path| {
            let metadata = fs::metadata(path).ok()?;
            (metadata.len() <= MAX_IMAGE_BYTES as u64).then(|| fs::read(path).ok())?
        });
        let preview = bytes
            .as_deref()
            .filter(|bytes| !bytes.is_empty() && bytes.len() as u64 <= MAX_PREVIEW_BYTES)
            .and_then(preview_data_url);
        let hash = bytes.as_deref().map(sha256_hex);
        return (preview, applied_artwork_state(record, hash.as_deref()));
    }
    (file.and_then(file_preview_data_url), Value::Null)
}

pub async fn get_game_artwork_state(
    state: &AppState,
    app_id_arg: &Value,
    steam_appid_arg: &Value,
) -> Result<Value, String> {
    let app_id =
        storage::positive_shortcut_app_id(app_id_arg).ok_or("invalid_shortcut_app_id")?;
    let steam_appid = storage::positive_steam_app_id(steam_appid_arg);

    let (locked, applied_records) = {
        let store = state.store().await?;
        (
            store.data()["artwork_locks"]
                .get(app_id.to_string())
                .and_then(Value::as_bool)
                .unwrap_or(false),
            store.data()["artwork_applied"]
                .get(app_id.to_string())
                .cloned()
                .unwrap_or(Value::Null),
        )
    };
    let shortcuts = state.local_shortcuts().await?;
    let steam_assets = match steam_appid {
        Some(id) => resolve_steam_assets(&state.http, &state.artwork_asset_cache, id).await,
        None => ResolvedSteamAssets::default(),
    };
    let local_slots = tokio::task::spawn_blocking(move || {
        let grid_dir = shortcut_grid_dir(app_id, &shortcuts);
        let shortcut_icon = shortcuts
            .iter()
            .find(|item| item.app_id == app_id)
            .map(|item| item.icon.as_str());
        let mut map = Map::new();
        for slot in ALL_SLOTS {
            let file = local_slot_file(app_id, slot, grid_dir.as_deref(), shortcut_icon);
            let record = &applied_records[slot.as_str()];
            let (preview, applied) =
                slot_preview_and_applied(file.as_deref(), app_id, slot, record);
            map.insert(
                slot.as_str().to_owned(),
                json!({
                    "present": file.is_some(),
                    "preview_data_url": preview,
                    "applied": applied,
                }),
            );
        }
        map
    })
    .await
    .map_err(|error| error.to_string())?;

    let mut slots = Map::new();
    for slot in ALL_SLOTS {
        let key = slot.as_str();
        let local = &local_slots[key];
        let steam_url = steam_assets.get(slot);
        slots.insert(
            key.to_owned(),
            json!({
                "present": local["present"],
                "preview_data_url": local["preview_data_url"],
                "steam_url": steam_url,
                "available": steam_url.is_some(),
                "applied": local["applied"],
            }),
        );
    }

    Ok(json!({
        "app_id": app_id,
        "steam_appid": steam_appid,
        "locked": locked,
        "slots": Value::Object(slots),
    }))
}

/// Only non-Steam shortcuts need a local icon file (`SetShortcutIcon` takes a path); native Steam
/// games get their icon through `SetCustomArtworkForApp`, so nothing is written for them.
pub(crate) fn should_save_local_icon(slot: ArtworkSlot, app_id: u32) -> bool {
    slot == ArtworkSlot::Icon && app_id >= 0x8000_0000
}

pub(crate) fn save_local_icon_bytes(
    app_id: u32,
    shortcuts: &[Shortcut],
    ext: &str,
    bytes: &[u8],
) -> Result<Option<String>, String> {
    let Some(grid_dir) = shortcut_grid_dir(app_id, shortcuts) else {
        return Ok(None);
    };
    fs::create_dir_all(&grid_dir).map_err(|_| "artwork_write_failed".to_owned())?;
    let stem = ArtworkSlot::Icon.grid_stem(app_id);
    let target = grid_dir.join(format!("{stem}.{ext}"));
    let tmp = grid_dir.join(format!(".{stem}.{ext}.tmp"));
    if fs::write(&tmp, bytes)
        .and_then(|()| fs::rename(&tmp, &target))
        .is_err()
    {
        let _ = fs::remove_file(&tmp);
        return Err("artwork_write_failed".to_owned());
    }
    for old_ext in GRID_EXTENSIONS {
        if old_ext == ext {
            continue;
        }
        let old = grid_dir.join(format!("{stem}.{old_ext}"));
        if old.is_file() {
            let _ = fs::remove_file(old);
        }
    }
    Ok(Some(target.to_string_lossy().into_owned()))
}
fn persist_local_icon_asset(
    app_id: u32,
    shortcuts: &[Shortcut],
    ext: &str,
    encoded: &str,
) -> Result<Option<String>, String> {
    if !should_save_local_icon(ArtworkSlot::Icon, app_id) || !GRID_EXTENSIONS.contains(&ext) {
        return Err("artwork_invalid_image".to_owned());
    }
    let bytes = decode_base64(encoded)?;
    if sniff_image_format(&bytes).map(|(detected, _)| detected) != Some(ext) {
        return Err("artwork_invalid_image".to_owned());
    }
    save_local_icon_bytes(app_id, shortcuts, ext, &bytes)
}

pub async fn save_local_icon_asset(
    state: &AppState,
    app_id_arg: &Value,
    ext_arg: &Value,
    base64_arg: &Value,
) -> Result<Value, String> {
    let app_id =
        storage::positive_shortcut_app_id(app_id_arg).ok_or("invalid_shortcut_app_id")?;
    if !should_save_local_icon(ArtworkSlot::Icon, app_id) {
        return Err("invalid_shortcut_app_id".to_owned());
    }
    let ext = ext_arg
        .as_str()
        .ok_or_else(|| "artwork_invalid_image".to_owned())?
        .to_owned();
    let encoded = base64_arg
        .as_str()
        .ok_or_else(|| "artwork_invalid_image".to_owned())?
        .to_owned();
    let shortcuts = state.local_shortcuts().await?;
    let file_path = tokio::task::spawn_blocking(move || {
        persist_local_icon_asset(app_id, &shortcuts, &ext, &encoded)
    })
    .await
    .map_err(|error| error.to_string())??;
    Ok(json!(file_path))
}


pub async fn fetch_steam_artwork_asset(
    state: &AppState,
    app_id_arg: &Value,
    steam_appid_arg: &Value,
    slot_arg: &Value,
) -> Result<Value, String> {
    storage::positive_shortcut_app_id(app_id_arg).ok_or("invalid_shortcut_app_id")?;
    let steam_appid =
        storage::positive_steam_app_id(steam_appid_arg).ok_or("invalid_steam_app_id")?;
    let slot = slot_arg
        .as_str()
        .and_then(ArtworkSlot::parse)
        .ok_or("artwork_invalid_slot")?;

    let assets = resolve_steam_assets(&state.http, &state.artwork_asset_cache, steam_appid).await;
    let url = assets
        .get(slot)
        .ok_or("artwork_asset_unavailable")?
        .to_owned();
    if !is_allowed_steam_asset_url(&url) {
        return Err("artwork_invalid_url".to_owned());
    }
    let response = state
        .http
        .request(
            Method::GET,
            &url,
            &[],
            None,
            ASSET_FETCH_TIMEOUT,
            MAX_IMAGE_BYTES,
            Redirects::Default,
        )
        .await
        .map_err(|_| "artwork_download_failed".to_owned())?;
    if !(200..300).contains(&response.status) {
        return Err("artwork_download_failed".to_owned());
    }
    let (ext, mime) =
        sniff_image_format(&response.body).ok_or("artwork_invalid_image")?;
    let sha256 = sha256_hex(&response.body);
    let base64 = encode_base64(&response.body);

    Ok(fetched_asset_payload(
        slot, base64, ext, mime, None, sha256,
    ))
}

pub async fn clear_local_artwork_file(
    state: &AppState,
    app_id_arg: &Value,
    slot_arg: &Value,
) -> Result<Value, String> {
    let app_id =
        storage::positive_shortcut_app_id(app_id_arg).ok_or("invalid_shortcut_app_id")?;
    let slot = slot_arg
        .as_str()
        .and_then(ArtworkSlot::parse)
        .ok_or("artwork_invalid_slot")?;
    let shortcuts = state.local_shortcuts().await?;
    let removed = tokio::task::spawn_blocking(move || {
        let Some(grid_dir) = shortcut_grid_dir(app_id, &shortcuts) else {
            return Ok(false);
        };
        remove_local_artwork_files(&grid_dir, &slot.grid_stem(app_id))
    })
    .await
    .map_err(|error| error.to_string())??;
    let app_key = app_id.to_string();
    let slot_key = slot.as_str();
    state
        .change(|transaction| {
            remove_applied_artwork_record(transaction, &app_key, slot_key)?;
            Ok(())
        })
        .await?;
    Ok(json!({ "ok": true, "removed": removed }))
}

fn remove_local_artwork_files(grid_dir: &Path, stem: &str) -> Result<bool, String> {
    let mut removed = false;
    for ext in GRID_EXTENSIONS {
        let path = grid_dir.join(format!("{stem}.{ext}"));
        let metadata = match fs::symlink_metadata(&path) {
            Ok(metadata) => metadata,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
            Err(error) => return Err(error.to_string()),
        };
        if metadata.is_file() || metadata.file_type().is_symlink() {
            fs::remove_file(path).map_err(|error| error.to_string())?;
            removed = true;
        }
    }
    Ok(removed)
}

#[cfg(test)]
mod tests {
    #[test]
    fn sha256_is_lowercase_hex_of_exact_bytes() {
        assert_eq!(
            sha256_hex(b"abc"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
    }

    use super::*;

    #[tokio::test]
    async fn applied_artwork_record_tracks_one_capped_grid_read_and_can_be_forgotten() {
        let dir = temp_dir();
        let grid = dir.join("grid");
        fs::create_dir_all(&grid).unwrap();
        let path = grid.join("123p.png");
        let original = b"\x89PNG\r\n\x1a\nimage";
        fs::write(&path, original).unwrap();
        let sha = sha256_hex(original);
        let (_, _, record) = validate_applied_artwork(
            &json!(123),
            &json!("cover"),
            &json!("sgdb"),
            &json!(42),
            &Value::Null,
            &json!(sha),
        )
        .unwrap();
        let mut store = storage::Storage::open(dir.join("settings")).await.unwrap();
        store
            .transaction(|transaction| transaction.set(&["artwork_applied", "123", "cover"], record.clone()))
            .await
            .unwrap();

        let (preview, applied) =
            slot_preview_and_applied(Some(&path), 123, ArtworkSlot::Cover, &record);
        assert!(preview.is_some());
        assert_eq!(applied, json!({"source":"sgdb","sgdb_id":42,"steam_appid":null}));
        fs::write(&path, b"other image bytes").unwrap();
        assert_eq!(
            slot_preview_and_applied(Some(&path), 123, ArtworkSlot::Cover, &record).1,
            Value::Null
        );

        fs::write(&path, vec![0; MAX_IMAGE_BYTES + 1]).unwrap();
        assert_eq!(
            slot_preview_and_applied(Some(&path), 123, ArtworkSlot::Cover, &record).1,
            Value::Null
        );

        store
            .transaction(|transaction| remove_applied_artwork_record(transaction, "123", "cover"))
            .await
            .unwrap();
        assert!(path.is_file(), "forgetting a record must leave the grid file");
        assert_eq!(store.data()["artwork_applied"]["123"], Value::Null);
        let _ = fs::remove_dir_all(dir);
    }
    #[test]
    fn applied_artwork_validation_requires_source_identity() {
        let sha = json!("a".repeat(64));
        let validate = |source: &str, sgdb_id: &Value, steam_appid: &Value| {
            validate_applied_artwork(
                &json!(123),
                &json!("cover"),
                &json!(source),
                sgdb_id,
                steam_appid,
                &sha,
            )
        };
        assert!(validate("official", &Value::Null, &Value::Null).is_err());
        assert!(validate("official", &Value::Null, &json!(0x8000_0000_u64)).is_err());
        assert!(validate("sgdb", &json!(42), &json!(123)).is_err());
        assert!(validate("official", &Value::Null, &json!(123)).is_ok());
    }

    #[test]
    fn applied_artwork_state_includes_official_steam_appid() {
        let record = json!({
            "source": "official",
            "sgdb_id": null,
            "steam_appid": 123,
            "sha256": "a".repeat(64)
        });
        assert_eq!(
            applied_artwork_state(&record, Some(&"a".repeat(64))),
            json!({"source":"official","sgdb_id":null,"steam_appid":123})
        );
    }

    #[test]
    fn native_steam_icons_are_not_saved_locally() {
        assert!(!should_save_local_icon(ArtworkSlot::Icon, 1_090_150));
        assert!(should_save_local_icon(ArtworkSlot::Icon, 0x8000_0000));
        assert!(!should_save_local_icon(ArtworkSlot::Cover, 0x8000_0000));
    }
    use crate::http::{Fixture, Response};
    use reqwest::header::HeaderMap;
    use std::sync::atomic::{AtomicU64, Ordering};

    static TEMP_SEQ: AtomicU64 = AtomicU64::new(0);

    fn temp_dir() -> PathBuf {
        let id = TEMP_SEQ.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!("dm-artwork-test-{}-{id}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn base64_and_magic_bytes_match_standard_formats() {
        assert_eq!(encode_base64(b""), "");
        assert_eq!(encode_base64(b"f"), "Zg==");
        assert_eq!(encode_base64(b"fo"), "Zm8=");
        assert_eq!(encode_base64(b"foo"), "Zm9v");
        assert_eq!(encode_base64(b"foobar"), "Zm9vYmFy");
        assert_eq!(decode_base64("Zm9vYmFy").unwrap(), b"foobar");
        assert_eq!(decode_base64("Zm9v=").unwrap_err(), "artwork_invalid_image");
        assert_eq!(decode_base64("Zh==").unwrap_err(), "artwork_invalid_image");

        assert_eq!(sniff_image_format(b"\x89PNG\r\n\x1a\n1234"), Some(("png", "image/png")));
        assert_eq!(sniff_image_format(&[0xff, 0xd8, 0xff, 0xe0]), Some(("jpg", "image/jpeg")));
        assert_eq!(sniff_image_format(b"RIFF\x00\x00\x00\x00WEBP"), Some(("webp", "image/webp")));
        assert_eq!(sniff_image_format(b"<html>not an image</html>"), None);
    }

    #[test]
    fn steam_asset_url_allowlist_blocks_non_steam_hosts() {
        assert!(is_allowed_steam_asset_url(
            "https://shared.steamstatic.com/store_item_assets/steam/apps/1145350/library_capsule.jpg"
        ));
        assert!(is_allowed_steam_asset_url(
            "https://shared.fastly.steamstatic.com/community_assets/images/apps/1145350/abc.jpg"
        ));
        assert!(!is_allowed_steam_asset_url(
            "http://shared.steamstatic.com/store_item_assets/steam/apps/1145350/header.jpg"
        ));
        assert!(!is_allowed_steam_asset_url("https://evil.example/header.jpg"));
        assert!(!is_allowed_steam_asset_url("https://steamstatic.com.evil.example/header.jpg"));
        assert!(!is_allowed_steam_asset_url("https://user@shared.steamstatic.com/header.jpg"));
    }

    #[test]
    fn parses_store_browse_assets_preferring_2x_and_validating_icon_hash() {
        let payload = json!({
            "response": {
                "store_items": [{
                    "assets": {
                        "asset_url_format": "steam/apps/1145350/${FILENAME}",
                        "library_capsule": "library_600x900.jpg",
                        "library_capsule_2x": "abc/library_capsule_2x.jpg",
                        "header": "def/header.jpg",
                        "header_2x": "def/header_2x.jpg",
                        "library_hero": "library_hero.jpg",
                        "community_icon": "0123456789abcdef0123456789abcdef01234567"
                    }
                }]
            }
        });
        let parsed = parse_store_browse_assets(1145350, &payload);
        assert_eq!(
            parsed.cover.as_deref(),
            Some("https://shared.steamstatic.com/store_item_assets/steam/apps/1145350/abc/library_capsule_2x.jpg")
        );
        assert_eq!(
            parsed.wide.as_deref(),
            Some("https://shared.steamstatic.com/store_item_assets/steam/apps/1145350/def/header_2x.jpg")
        );
        assert_eq!(
            parsed.hero.as_deref(),
            Some("https://shared.steamstatic.com/store_item_assets/steam/apps/1145350/library_hero.jpg")
        );
        assert!(parsed.logo.is_none());
        assert_eq!(
            parsed.icon.as_deref(),
            Some("https://shared.steamstatic.com/community_assets/images/apps/1145350/0123456789abcdef0123456789abcdef01234567.jpg")
        );
    }

    #[test]
    fn summary_counts_missing_existing_and_locked_slots() {
        let root = temp_dir();
        let grid = root.join("grid");
        fs::create_dir_all(&grid).unwrap();
        let shortcut_file = root.join("shortcuts.vdf");
        fs::write(&shortcut_file, []).unwrap();
        let icon_file = root.join("custom.png");
        fs::write(&icon_file, b"\x89PNG\r\n\x1a\nxxxx").unwrap();
        // Game 1001: has cover + icon, missing wide/hero/logo.
        fs::write(grid.join("1001p.jpg"), &[0xff, 0xd8, 0xff, 0xe0]).unwrap();
        // Game 1002 (locked): has cover only.
        fs::write(grid.join("1002p.jpg"), &[0xff, 0xd8, 0xff, 0xe0]).unwrap();

        let shortcuts = vec![
            Shortcut {
                name: "Game A".into(),
                exe: "/bin/a".into(),
                exe_raw: "/bin/a".into(),
                start_dir: String::new(),
                launch_options: String::new(),
                shortcut_path: String::new(),
                icon: icon_file.to_string_lossy().into_owned(),
                appid_raw: None,
                app_id: 1001,
                source: "test",
                steam_user_id: "1".into(),
                shortcut_file: shortcut_file.clone(),
            },
            Shortcut {
                name: "Game B".into(),
                exe: "/bin/b".into(),
                exe_raw: "/bin/b".into(),
                start_dir: String::new(),
                launch_options: String::new(),
                shortcut_path: String::new(),
                icon: String::new(),
                appid_raw: None,
                app_id: 1002,
                source: "test",
                steam_user_id: "1".into(),
                shortcut_file,
            },
        ];
        let metadata = json!({
            "1001": {"steam_appid": 1145350},
            "1002": {"steam_appid": 504230},
            "1003": {"title": "Unmatched"}
        });
        let locks = json!({"1002": true});
        let settings = storage::default_artwork_settings();
        let summary = summarize_artwork_sync(
            &[1001, 1002, 1003],
            &metadata,
            &locks,
            &settings,
            &shortcuts,
            Some(&grid),
        );
        assert_eq!(summary["matched"], 2);
        assert_eq!(summary["complete"], 0);
        assert_eq!(summary["missing_games"], 2);
        assert_eq!(summary["locked_games"], 1);
        // Only unlocked game 1001 contributes to actionable bulk counts: 2 present, 3 missing.
        assert_eq!(summary["existing_enabled_slots"], 2);
        assert_eq!(summary["missing_slots"], 3);
        let _ = fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn delisted_fallback_probes_standard_cdn_and_caches_result() {
        let input = json!({
            "ids": [{"appid": 224060}],
            "context": {"language": "english", "country_code": "US"},
            "data_request": {"include_assets": true},
        });
        let mut browse_url = reqwest::Url::parse(STORE_BROWSE_URL).unwrap();
        browse_url
            .query_pairs_mut()
            .append_pair("input_json", &input.to_string());
        let ok_head = |url: &str| Fixture {
            method: Method::HEAD,
            url: url.to_owned(),
            result: Ok(Response {
                status: 200,
                headers: HeaderMap::new(),
                body: Vec::new(),
                url: url.to_owned(),
            }),
        };
        let miss_head = |url: &str| Fixture {
            method: Method::HEAD,
            url: url.to_owned(),
            result: Ok(Response {
                status: 404,
                headers: HeaderMap::new(),
                body: Vec::new(),
                url: url.to_owned(),
            }),
        };
        let http = Http::fixtures(vec![
            Fixture::json(browse_url.as_str(), json!({"response": {"store_items": []}})),
            miss_head("https://shared.steamstatic.com/store_item_assets/steam/apps/224060/library_600x900_2x.jpg"),
            ok_head("https://shared.steamstatic.com/store_item_assets/steam/apps/224060/library_600x900.jpg"),
            ok_head("https://shared.steamstatic.com/store_item_assets/steam/apps/224060/header.jpg"),
            ok_head("https://shared.steamstatic.com/store_item_assets/steam/apps/224060/library_hero.jpg"),
            ok_head("https://shared.steamstatic.com/store_item_assets/steam/apps/224060/logo_2x.png"),
            ok_head("https://shared.steamstatic.com/store_item_assets/steam/apps/224060/logo.png"),
        ]);
        let cache = Mutex::new(AssetCache::default());
        let first = resolve_steam_assets(&http, &cache, 224060).await;
        assert_eq!(
            first.cover.as_deref(),
            Some("https://shared.steamstatic.com/store_item_assets/steam/apps/224060/library_600x900.jpg")
        );
        assert!(first.wide.is_some());
        assert!(first.hero.is_some());
        assert_eq!(
            first.logo.as_deref(),
            Some("https://shared.steamstatic.com/store_item_assets/steam/apps/224060/logo_2x.png")
        );
        http.assert_drained();

        // Second call serves from cache with zero HTTP requests.
        let second = resolve_steam_assets(&http, &cache, 224060).await;
        assert_eq!(first, second);
    }

    #[tokio::test]
    async fn network_failure_is_not_cached() {
        let input = json!({
            "ids": [{"appid": 224060}],
            "context": {"language": "english", "country_code": "US"},
            "data_request": {"include_assets": true},
        });
        let mut browse_url = reqwest::Url::parse(STORE_BROWSE_URL).unwrap();
        browse_url
            .query_pairs_mut()
            .append_pair("input_json", &input.to_string());
        let down = |method: Method, url: &str| Fixture {
            method,
            url: url.to_owned(),
            result: Err("network down".to_owned()),
        };
        let cdn = "https://shared.steamstatic.com/store_item_assets/steam/apps/224060/";
        let mut fixtures = vec![down(Method::GET, browse_url.as_str())];
        for file in [
            "library_600x900_2x.jpg",
            "library_600x900.jpg",
            "header.jpg",
            "library_hero.jpg",
            "logo_2x.png",
            "logo.png",
        ] {
            fixtures.push(down(Method::HEAD, &format!("{cdn}{file}")));
        }
        let http = Http::fixtures(fixtures);
        let cache = Mutex::new(AssetCache::default());
        let resolved = resolve_steam_assets(&http, &cache, 224060).await;
        assert_eq!(resolved, ResolvedSteamAssets::default());
        http.assert_drained();
        assert!(cache.lock().await.get(224060).is_none());
    }
    #[test]
    fn cache_evicts_the_oldest_unexpired_entry_at_capacity() {
        let mut cache = AssetCache::default();
        let now = Instant::now();
        for app_id in 0..512 {
            cache.entries.insert(
                app_id,
                (
                    now - Duration::from_millis((512 - app_id) as u64),
                    ResolvedSteamAssets::default(),
                ),
            );
        }

        cache.insert(512, ResolvedSteamAssets::default());

        assert_eq!(cache.entries.len(), 512);
        assert!(!cache.entries.contains_key(&0));
        assert!(cache.entries.contains_key(&1));
        assert!(cache.entries.contains_key(&512));
    }

    #[test]
    fn icon_write_failure_preserves_old_icon_and_cleans_tmp_before_replacement() {
        let root = temp_dir();
        let config = root.join("userdata/123/config");
        let grid = config.join("grid");
        fs::create_dir_all(&grid).unwrap();
        let shortcut_file = config.join("shortcuts.vdf");
        let app_id = 0x8000_0001;
        let stem = ArtworkSlot::Icon.grid_stem(app_id);
        let old = grid.join(format!("{stem}.jpg"));
        let target = grid.join(format!("{stem}.png"));
        let tmp = grid.join(format!(".{stem}.png.tmp"));
        fs::write(&old, b"old").unwrap();
        fs::create_dir(&target).unwrap();
        let shortcuts = [Shortcut {
            name: "Game".into(),
            exe: String::new(),
            exe_raw: String::new(),
            start_dir: String::new(),
            launch_options: String::new(),
            shortcut_path: String::new(),
            icon: String::new(),
            appid_raw: None,
            app_id,
            source: "test",
            steam_user_id: "123".into(),
            shortcut_file,
        }];

        assert_eq!(
            save_local_icon_bytes(app_id, &shortcuts, "png", b"new"),
            Err("artwork_write_failed".to_owned())
        );
        assert_eq!(fs::read(&old).unwrap(), b"old");
        assert!(!tmp.exists());

        fs::remove_dir(&target).unwrap();
        assert!(save_local_icon_bytes(app_id, &shortcuts, "png", b"new").is_ok());
        assert!(target.is_file());
        assert!(!old.exists());
        let _ = fs::remove_dir_all(root);
    }
    #[test]
    fn explicit_icon_persistence_writes_only_validated_asset_data() {
        let root = temp_dir();
        let config = root.join("userdata/123/config");
        let grid = config.join("grid");
        fs::create_dir_all(&grid).unwrap();
        let shortcut_file = config.join("shortcuts.vdf");
        let app_id = 0x8000_0001;
        let stem = ArtworkSlot::Icon.grid_stem(app_id);
        let old = grid.join(format!("{stem}.jpg"));
        let target = grid.join(format!("{stem}.png"));
        fs::write(&old, b"old").unwrap();
        let shortcuts = [Shortcut {
            name: "Game".into(),
            exe: String::new(),
            exe_raw: String::new(),
            start_dir: String::new(),
            launch_options: String::new(),
            shortcut_path: String::new(),
            icon: String::new(),
            appid_raw: None,
            app_id,
            source: "test",
            steam_user_id: "123".into(),
            shortcut_file,
        }];
        let bytes = b"\x89PNG\r\n\x1a\nxxxx";
        let encoded = encode_base64(bytes);

        let saved = persist_local_icon_asset(app_id, &shortcuts, "png", &encoded).unwrap();
        assert_eq!(saved.as_deref(), Some(target.to_str().unwrap()));
        assert_eq!(fs::read(&target).unwrap(), bytes);
        assert!(!old.exists());
        assert!(persist_local_icon_asset(app_id, &shortcuts, "jpg", &encoded).is_err());
        assert_eq!(fs::read(&target).unwrap(), bytes);
        let _ = fs::remove_dir_all(root);
    }


    #[test]
    fn local_artwork_removal_distinguishes_absence_from_filesystem_errors() {
        let root = temp_dir();
        let grid = root.join("grid");
        fs::create_dir(&grid).unwrap();
        assert_eq!(remove_local_artwork_files(&grid, "1p"), Ok(false));
        fs::write(grid.join("1p.png"), b"art").unwrap();
        assert_eq!(remove_local_artwork_files(&grid, "1p"), Ok(true));

        let blocked_grid = root.join("not-a-directory");
        fs::write(&blocked_grid, b"file").unwrap();
        assert!(remove_local_artwork_files(&blocked_grid, "1p").is_err());
        let _ = fs::remove_dir_all(root);
    }

    #[tokio::test]
    async fn fallback_cdn_probes_run_concurrently() {
        let cdn = "https://shared.steamstatic.com/store_item_assets/steam/apps/224060/";
        let miss_head = |filename: &str| Fixture {
            method: Method::HEAD,
            url: format!("{cdn}{filename}"),
            result: Ok(Response {
                status: 404,
                headers: HeaderMap::new(),
                body: Vec::new(),
                url: format!("{cdn}{filename}"),
            }),
        };
        let mut http = Http::fixtures(vec![
            miss_head("library_600x900_2x.jpg"),
            miss_head("library_600x900.jpg"),
            miss_head("header.jpg"),
            miss_head("library_hero.jpg"),
            miss_head("logo_2x.png"),
            miss_head("logo.png"),
        ]);
        let gate = http.gate_next_request();
        let http = http.clone();
        let probing_http = http.clone();
        let probing = tokio::spawn(async move {
            let mut resolved = ResolvedSteamAssets::default();
            probe_missing_cdn_assets(&probing_http, 224060, &mut resolved).await;
            resolved
        });

        gate.started.notified().await;
        http.assert_drained();
        gate.resume.notify_one();
        assert_eq!(probing.await.unwrap(), ResolvedSteamAssets::default());
    }
}
