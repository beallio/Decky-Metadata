use crate::{http::Http, logging, metadata};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::BTreeMap,
    fs,
    path::{Path, PathBuf},
    sync::atomic::{AtomicU64, Ordering},
    time::Duration,
};
use tokio_util::sync::CancellationToken;

pub const CSS_CLASSES_FEED_URL: &str =
    "https://beallio.github.io/steamui-watch/decky-css-classes.json";
pub const CSS_CLASSES_FEED_FILENAME: &str = "css_classes_feed.json";
pub const CSS_CLASSES_FEED_TTL_SECONDS: i64 = 6 * 3600;
pub const MAX_FEED_BYTES: usize = 64 * 1024;
const MAX_FEED_CANDIDATES_PER_KEY: usize = 6;
const MAX_MERGED_CANDIDATES_PER_KEY: usize = 8;
const MAX_TRANSLATIONS_BYTES: u64 = 16 * 1024 * 1024;

const BUNDLED_FEED_JSON: &str = include_str!("decky_css_classes_bundled.json");

/// Canonical CSS Loader mapping keys used by Decky Metadata on Steam Vite/Rolldown
/// builds where Webpack JS CSS-module objects are tree-shaken away.
pub const TRANSLATION_KEYS: &[(&str, &str)] = &[
    ("appDetailsHeader", "9jzUK0EK_Header"),
    ("appDetailsInnerContainer", "9jzUK0EK_InnerContainer"),
    ("playSection", "L3jh3XgZ_PlaySection"),
    ("appDetailsRoot", "L3jh3XgZ_AppDetailsRoot"),
    ("appActionButton", "L3jh3XgZ_AppActionButton"),
    ("appButtons", "L3jh3XgZ_AppButtons"),
    ("gameInfoQuickLinks", "L3jh3XgZ_GameInfoQuickLinks"),
    ("gameInfoContainer", "L3jh3XgZ_GameInfoContainer"),
    ("appGameInfoContainer", "wh08zlL9_AppGameInfoContainer"),
    ("topCapsule", "ELzXGJn8_TopCapsule"),
    ("headerBackgroundImage", "ELzXGJn8_HeaderBackgroundImage"),
    ("headerImgContainer", "ELzXGJn8_ImgContainer"),
    ("headerImgSrc", "ELzXGJn8_ImgSrc"),
    ("headerTopGradient", "ELzXGJn8_TopGradient"),
    ("boxSizerContainer", "ELzXGJn8_BoxSizerContainer"),
    ("boxSizerValidRegion", "ELzXGJn8_BoxSizerValidRegion"),
    ("boxSizer", "ELzXGJn8_BoxSizer"),
    ("titleImageContainer", "ELzXGJn8_TitleImageContainer"),
    ("titleLogo", "ELzXGJn8_TitleLogo"),
    ("titleLogoLoaded", "ELzXGJn8_Loaded"),
    ("logoUpperLeft", "ELzXGJn8_UpperLeft"),
    ("logoUpperCenter", "ELzXGJn8_UpperCenter"),
    ("logoCenterCenter", "ELzXGJn8_CenterCenter"),
    ("logoBottomLeft", "ELzXGJn8_BottomLeft"),
    ("logoBottomCenter", "ELzXGJn8_BottomCenter"),
    ("fullscreenEnterStart", "ELzXGJn8_FullscreenEnterStart"),
    ("fullscreenEnterActive", "ELzXGJn8_FullscreenEnterActive"),
    ("fullscreenEnterDone", "ELzXGJn8_FullscreenEnterDone"),
    ("fullscreenExitStart", "ELzXGJn8_FullscreenExitStart"),
    ("fullscreenExitActive", "ELzXGJn8_FullscreenExitActive"),
    ("fullscreenExitDone", "ELzXGJn8_FullscreenExitDone"),
    ("cloudStatusRow", "cuOVbdpY_CloudStatusRow"),
    ("menuButton", "cuOVbdpY_MenuButton"),
    ("controllerConfigButton", "cuOVbdpY_ControllerConfigButton"),
    ("gameStatsSection", "cuOVbdpY_GameStatsSection"),
    ("playBar", "cuOVbdpY_PlayBar"),
    ("deckVerifiedInfo", "ss4TzIku_DeckVerifiedInfo"),
    ("deckVerifiedDetails", "ss4TzIku_Details"),
    ("deckVerifiedFocused", "ss4TzIku_Focused"),
    ("gameDescription", "ss4TzIku_GameDescription"),
    ("descriptionInnerContainer", "ss4TzIku_InnerContainer"),
    ("libraryItemBox", "E9TkPRCA_LibraryItemBox"),
    ("libraryItemDraggable", "E9TkPRCA_Draggable"),
    ("libraryItemIcons", "E9TkPRCA_LibraryItemIcons"),
    (
        "libraryItemOverlayInnerArea",
        "E9TkPRCA_LibraryItemOverlayInnerArea",
    ),
    ("recentGamesContainer", "tjjBDocm_RecentGamesContainer"),
    (
        "recentGamesBackgroundImages",
        "tjjBDocm_RecentGamesBackgroundImages",
    ),
    (
        "recentGamesBackgroundImage",
        "tjjBDocm_RecentGamesBackgroundImage",
    ),
    (
        "recentGamesBackgroundContainer",
        "tjjBDocm_RecentGamesBackgroundContainer",
    ),
    ("playButton", "wGpIi7EP_PlayButton"),
    ("deckCompat", "LLGUZIsx_DeckCompat"),
    ("gameCapsule", "LLGUZIsx_GameCapsule"),
];

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CssClassFeed {
    pub schema: u32,
    pub revision: u64,
    pub versions: BTreeMap<String, String>,
    pub classes: BTreeMap<String, Vec<String>>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CachedCssClassFeed {
    pub fetched_at: i64,
    pub manifest: CssClassFeed,
}

/// Validates a single CSS class identifier (`^-?[A-Za-z_][A-Za-z0-9_-]*$`).
/// Rejects leading hyphen + digit (e.g. `-1abc`), which makes `querySelector` throw.
pub fn is_valid_css_identifier(value: &str) -> bool {
    let bytes = value.as_bytes();
    if bytes.is_empty() {
        return false;
    }
    let start = if bytes[0] == b'-' { 1 } else { 0 };
    let Some(&first) = bytes.get(start) else {
        return false;
    };
    if !(first.is_ascii_alphabetic() || first == b'_') {
        return false;
    }
    bytes[start + 1..]
        .iter()
        .all(|&b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

fn is_valid_uid(value: &str) -> bool {
    !value.is_empty()
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

fn is_legacy_css_loader_alias(canonical_uid: &str, candidate: &str) -> bool {
    let Some((_, suffix)) = canonical_uid.split_once('_') else {
        return false;
    };
    !suffix.is_empty() && candidate.contains(suffix)
}

pub fn parse_feed(bytes: &[u8]) -> Result<CssClassFeed, String> {
    if bytes.len() > MAX_FEED_BYTES {
        return Err(format!(
            "CSS classes feed exceeds {MAX_FEED_BYTES} bytes ({})",
            bytes.len()
        ));
    }
    let feed: CssClassFeed = serde_json::from_slice(bytes).map_err(|error| error.to_string())?;
    validate_feed(&feed)?;
    Ok(feed)
}

fn validate_feed(feed: &CssClassFeed) -> Result<(), String> {
    if feed.schema != 1 {
        return Err(format!("unsupported CSS classes feed schema {}", feed.schema));
    }
    if feed.revision == 0 {
        return Err("CSS classes feed revision must be positive".to_owned());
    }
    if feed.classes.is_empty() {
        return Err("CSS classes feed has no entries".to_owned());
    }
    for (uid, candidates) in &feed.classes {
        if !is_valid_uid(uid) {
            return Err(format!("invalid canonical UID '{uid}'"));
        }
        if candidates.is_empty() || candidates.len() > MAX_FEED_CANDIDATES_PER_KEY {
            return Err(format!("invalid candidate count for '{uid}'"));
        }
        for (idx, candidate) in candidates.iter().enumerate() {
            if !is_valid_css_identifier(candidate) {
                return Err(format!("invalid CSS identifier '{candidate}' for '{uid}'"));
            }
            if candidates[..idx].iter().any(|prev| prev == candidate) {
                return Err(format!("duplicate CSS identifier '{candidate}' for '{uid}'"));
            }
        }
    }
    Ok(())
}

pub fn bundled_feed() -> CssClassFeed {
    parse_feed(BUNDLED_FEED_JSON.as_bytes()).expect("bundled decky_css_classes_bundled.json must be valid")
}

pub fn feed_cache_path(settings_dir: &Path) -> PathBuf {
    settings_dir.join(CSS_CLASSES_FEED_FILENAME)
}

pub fn feed_is_fresh(cached: &CachedCssClassFeed) -> bool {
    let now = metadata::now();
    now >= cached.fetched_at && now.saturating_sub(cached.fetched_at) < CSS_CLASSES_FEED_TTL_SECONDS
}

pub fn read_cached_feed(settings_dir: &Path) -> Option<CachedCssClassFeed> {
    if settings_dir.as_os_str().is_empty() {
        return None;
    }
    let path = feed_cache_path(settings_dir);
    let meta = fs::symlink_metadata(&path).ok()?;
    if meta.file_type().is_symlink() || !meta.is_file() || meta.len() > MAX_FEED_BYTES as u64 {
        return None;
    }
    let raw = fs::read(&path).ok()?;
    let cached: CachedCssClassFeed = serde_json::from_slice(&raw).ok()?;
    validate_feed(&cached.manifest).ok()?;
    Some(cached)
}

async fn save_cached_feed(
    path: &Path,
    cached: &CachedCssClassFeed,
    cancel: &CancellationToken,
) -> Result<(), String> {
    let parent = path
        .parent()
        .filter(|parent| !parent.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    tokio::fs::create_dir_all(parent)
        .await
        .map_err(|error| error.to_string())?;
    let bytes = serde_json::to_vec(cached).map_err(|error| error.to_string())?;
    if bytes.len() > MAX_FEED_BYTES {
        return Err("serialized CSS classes feed cache exceeds size cap".to_owned());
    }
    if cancel.is_cancelled() {
        return Err("backend stopping".to_owned());
    }
    static NEXT_TEMPORARY: AtomicU64 = AtomicU64::new(0);
    let temporary = path.with_file_name(format!(
        "{CSS_CLASSES_FEED_FILENAME}.{}.{}.tmp",
        std::process::id(),
        NEXT_TEMPORARY.fetch_add(1, Ordering::Relaxed)
    ));
    let staged = match tokio::fs::write(&temporary, bytes).await {
        Ok(()) => tokio::fs::rename(&temporary, path).await,
        Err(error) => Err(error),
    };
    if staged.is_err() {
        let _ = tokio::fs::remove_file(&temporary).await;
    }
    staged.map_err(|error| error.to_string())
}

/// Download and cache a newer feed when stale. Never downgrades below the bundled
/// or existing cached revision; returns the best active feed if newer than bundled.
pub async fn refresh_feed(
    http: &Http,
    current: Option<&CachedCssClassFeed>,
    settings_dir: &Path,
    cancel: &CancellationToken,
) -> Option<CachedCssClassFeed> {
    let bundled = bundled_feed();
    let active_cached = current
        .filter(|entry| entry.manifest.revision >= bundled.revision)
        .cloned();
    if let Some(cached) = &active_cached
        && feed_is_fresh(cached)
    {
        return Some(cached.clone());
    }
    if cancel.is_cancelled() {
        return active_cached;
    }
    let text = match http
        .text(CSS_CLASSES_FEED_URL, Duration::from_secs(10), MAX_FEED_BYTES)
        .await
    {
        Ok(text) => text,
        Err(error) => {
            logging::event(
                "patch",
                "CSS classes feed download failed",
                json!({"error": error}),
                log::Level::Debug,
            );
            return active_cached;
        }
    };
    let downloaded = match parse_feed(text.as_bytes()) {
        Ok(feed) => feed,
        Err(error) => {
            logging::event(
                "patch",
                "CSS classes feed validation failed",
                json!({"error": error}),
                log::Level::Warn,
            );
            return active_cached;
        }
    };
    let current_revision = active_cached
        .as_ref()
        .map(|entry| entry.manifest.revision)
        .unwrap_or(bundled.revision);
    if downloaded.revision < current_revision {
        logging::event(
            "patch",
            "ignoring older CSS classes feed revision",
            json!({"downloaded": downloaded.revision, "current": current_revision}),
            log::Level::Warn,
        );
        return active_cached;
    }
    let chosen_manifest = if downloaded.revision > current_revision {
        downloaded
    } else if let Some(existing) = active_cached {
        existing.manifest
    } else {
        bundled
    };
    let updated = CachedCssClassFeed {
        fetched_at: metadata::now(),
        manifest: chosen_manifest,
    };
    if !settings_dir.as_os_str().is_empty()
        && let Err(error) = save_cached_feed(&feed_cache_path(settings_dir), &updated, cancel).await
    {
        logging::event(
            "patch",
            "CSS classes feed cache write failed",
            json!({"error": error}),
            log::Level::Debug,
        );
    }
    Some(updated)
}

/// Read filtered candidate Steam CSS class names from CSS Loader's local
/// `~/homebrew/themes/css_translations.json`, if present.
///
/// Reverses each entry array so newer hashes come first and filters out legacy
/// unhashed/prefixed aliases containing the property name suffix (e.g. `BoxSizer`).
pub fn resolve_css_loader_candidates(decky_home: &Path) -> BTreeMap<String, Vec<String>> {
    if decky_home.as_os_str().is_empty() {
        return BTreeMap::new();
    }
    let themes_dir = decky_home.join("themes");
    if fs::symlink_metadata(&themes_dir)
        .map(|meta| meta.file_type().is_symlink() || !meta.is_dir())
        .unwrap_or(true)
    {
        return BTreeMap::new();
    }
    let path = themes_dir.join("css_translations.json");
    let Ok(meta) = fs::symlink_metadata(&path) else {
        return BTreeMap::new();
    };
    if meta.file_type().is_symlink() || !meta.is_file() || meta.len() > MAX_TRANSLATIONS_BYTES {
        return BTreeMap::new();
    }
    let Ok(raw) = fs::read_to_string(&path) else {
        return BTreeMap::new();
    };
    let Ok(parsed) = serde_json::from_str::<Value>(&raw) else {
        return BTreeMap::new();
    };
    let Some(map) = parsed.as_object() else {
        return BTreeMap::new();
    };

    let mut resolved = BTreeMap::new();
    for &(field, canonical) in TRANSLATION_KEYS {
        let Some(entries) = map.get(canonical).and_then(|value| value.as_array()) else {
            continue;
        };
        let mut candidates = Vec::new();
        for entry in entries.iter().rev() {
            let Some(value) = entry.as_str() else {
                continue;
            };
            if !is_valid_css_identifier(value) || is_legacy_css_loader_alias(canonical, value) {
                continue;
            }
            if !candidates.iter().any(|existing| existing == value) {
                candidates.push(value.to_owned());
                if candidates.len() >= MAX_FEED_CANDIDATES_PER_KEY {
                    break;
                }
            }
        }
        if !candidates.is_empty() {
            resolved.insert(field.to_owned(), candidates);
        }
    }
    resolved
}

/// Merge candidate class lists in priority order:
/// 1. Live/cached `steamui-watch` feed (only when strictly newer than bundled)
/// 2. Bundled `decky_css_classes_bundled.json`
/// 3. Optional local CSS Loader `css_translations.json` (filtered)
pub fn merge_candidate_lists(
    decky_home: &Path,
    cached_feed: Option<&CssClassFeed>,
) -> BTreeMap<String, Vec<String>> {
    let bundled = bundled_feed();
    let newer_feed = cached_feed.filter(|feed| feed.revision > bundled.revision);
    let css_loader = resolve_css_loader_candidates(decky_home);
    let mut merged = BTreeMap::new();

    for &(field, canonical) in TRANSLATION_KEYS {
        let mut list: Vec<String> = Vec::new();
        let mut push = |candidate: &str| {
            if list.len() < MAX_MERGED_CANDIDATES_PER_KEY
                && is_valid_css_identifier(candidate)
                && !list.iter().any(|existing| existing == candidate)
            {
                list.push(candidate.to_owned());
            }
        };
        if let Some(feed) = newer_feed
            && let Some(entries) = feed.classes.get(canonical)
        {
            for candidate in entries {
                push(candidate);
            }
        }
        if let Some(entries) = bundled.classes.get(canonical) {
            for candidate in entries {
                push(candidate);
            }
        }
        if let Some(entries) = css_loader.get(field) {
            for candidate in entries {
                push(candidate);
            }
        }
        if !list.is_empty() {
            merged.insert(field.to_owned(), list);
        }
    }
    merged
}

#[cfg(test)]
mod tests {
    use super::{
        CSS_CLASSES_FEED_URL, CachedCssClassFeed, TRANSLATION_KEYS, bundled_feed,
        is_valid_css_identifier, merge_candidate_lists, parse_feed, read_cached_feed,
        refresh_feed, resolve_css_loader_candidates,
    };
    use crate::http::{Fixture, Http};
    use std::{
        fs,
        os::unix::fs::symlink,
        path::PathBuf,
        time::{SystemTime, UNIX_EPOCH},
    };
    use tokio_util::sync::CancellationToken;

    struct TempDir(PathBuf);

    impl TempDir {
        fn new() -> Self {
            let unique = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos();
            let path = std::env::temp_dir().join(format!(
                "decky-metadata-css-classes-{}-{}",
                std::process::id(),
                unique
            ));
            fs::create_dir_all(&path).unwrap();
            Self(path)
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn bundled_feed_covers_every_translation_key() {
        let bundled = bundled_feed();
        for &(field, canonical) in TRANSLATION_KEYS {
            let entries = bundled
                .classes
                .get(canonical)
                .unwrap_or_else(|| panic!("bundled feed missing {field} ({canonical})"));
            assert!(!entries.is_empty(), "empty entries for {field} ({canonical})");
            for entry in entries {
                assert!(is_valid_css_identifier(entry), "bad identifier {entry}");
            }
        }
    }

    #[test]
    fn css_identifier_rejects_leading_hyphen_digit() {
        assert!(is_valid_css_identifier("DX26wbzR1iU-"));
        assert!(is_valid_css_identifier("-gmqfyWnoYk-"));
        assert!(is_valid_css_identifier("_1mDAVT4sTzFRwJtlKCw2Ws"));
        for bad in ["-1abc", "1abc", "", "-", "--custom", "bad class; injected"] {
            assert!(!is_valid_css_identifier(bad), "should reject {bad}");
        }
    }

    #[test]
    fn css_loader_reader_filters_legacy_aliases_and_rejects_symlinks() {
        let dir = TempDir::new();
        let home = dir.0.join("homebrew");
        let themes = home.join("themes");
        fs::create_dir_all(&themes).unwrap();
        let path = themes.join("css_translations.json");
        fs::write(
            &path,
            r#"{
                "ELzXGJn8_BoxSizer": ["_ELzXGJn8_BoxSizer", "BoxSizer", "appdetails_BoxSizer_2Eh7S", "qmSsmzf9b4E-", "_2Eh7Soh97QONu_grMi2m66"],
                "cuOVbdpY_GameStatsSection": ["GameStatsSection", "DX26wbzR1iU-", "_1mDAVT4sTzFRwJtlKCw2Ws"],
                "L3jh3XgZ_PlaySection": ["-1invalid", "bad class; injected"]
            }"#,
        )
        .unwrap();

        let resolved = resolve_css_loader_candidates(&home);
        assert_eq!(
            resolved.get("boxSizer"),
            Some(&vec![
                "_2Eh7Soh97QONu_grMi2m66".to_owned(),
                "qmSsmzf9b4E-".to_owned(),
            ])
        );
        assert_eq!(
            resolved.get("gameStatsSection"),
            Some(&vec![
                "_1mDAVT4sTzFRwJtlKCw2Ws".to_owned(),
                "DX26wbzR1iU-".to_owned(),
            ])
        );
        assert!(!resolved.contains_key("playSection"));

        // Symlinked css_translations.json must be rejected.
        let target = dir.0.join("outside.json");
        fs::write(&target, r#"{"L3jh3XgZ_PlaySection": ["XzQVNZx-stM-"]}"#).unwrap();
        fs::remove_file(&path).unwrap();
        symlink(&target, &path).unwrap();
        assert!(resolve_css_loader_candidates(&home).is_empty());
    }

    #[test]
    fn merge_prioritizes_newer_feed_then_bundled_then_css_loader() {
        let dir = TempDir::new();
        let home = dir.0.join("homebrew");
        let themes = home.join("themes");
        fs::create_dir_all(&themes).unwrap();
        fs::write(
            themes.join("css_translations.json"),
            r#"{"cuOVbdpY_GameStatsSection": ["GameStatsSection", "DX26wbzR1iU-", "_1mDAVT4sTzFRwJtlKCw2Ws"]}"#,
        )
        .unwrap();

        let bundled = bundled_feed();
        let newer = parse_feed(
            format!(
                r#"{{"schema":1,"revision":{},"versions":{{"stable":"1","beta":"2"}},"classes":{{"cuOVbdpY_GameStatsSection":["NextHash-","DX26wbzR1iU-"]}}}}"#,
                bundled.revision + 1
            )
            .as_bytes(),
        )
        .unwrap();

        let merged = merge_candidate_lists(&home, Some(&newer));
        assert_eq!(
            merged.get("gameStatsSection"),
            Some(&vec![
                "NextHash-".to_owned(),
                "DX26wbzR1iU-".to_owned(),
                "_1mDAVT4sTzFRwJtlKCw2Ws".to_owned(),
            ])
        );

        // Older feed revision is ignored in favor of bundled.
        let older = parse_feed(
            r#"{"schema":1,"revision":1,"versions":{"stable":"1","beta":"1"},"classes":{"cuOVbdpY_GameStatsSection":["StaleHash-"]}}"#.as_bytes(),
        )
        .unwrap();
        let merged_older = merge_candidate_lists(&home, Some(&older));
        assert_eq!(
            merged_older.get("gameStatsSection").and_then(|v| v.first()).map(String::as_str),
            Some("DX26wbzR1iU-")
        );
    }

    #[tokio::test]
    async fn refresh_feed_downloads_caches_and_respects_ttl_and_revision() {
        let dir = TempDir::new();
        let settings = dir.0.join("settings");
        let bundled = bundled_feed();
        let next_rev = bundled.revision + 100;
        let body = format!(
            r#"{{"schema":1,"revision":{next_rev},"versions":{{"stable":"2","beta":"2"}},"classes":{{"cuOVbdpY_GameStatsSection":["FreshHash-"]}}}}"#
        );
        let http = Http::fixtures(vec![Fixture::text(CSS_CLASSES_FEED_URL, &body)]);
        let cancel = CancellationToken::new();

        let cached = refresh_feed(&http, None, &settings, &cancel).await.unwrap();
        assert_eq!(cached.manifest.revision, next_rev);
        http.assert_drained();

        let from_disk = read_cached_feed(&settings).unwrap();
        assert_eq!(from_disk.manifest.revision, next_rev);

        // Fresh cache does not hit network again.
        let empty_http = Http::fixtures(vec![]);
        let again = refresh_feed(&empty_http, Some(&from_disk), &settings, &cancel)
            .await
            .unwrap();
        assert_eq!(again.manifest.revision, next_rev);
        empty_http.assert_drained();

        // Stale cache encountering an older remote revision keeps the newer cached feed.
        let stale = CachedCssClassFeed {
            fetched_at: 0,
            manifest: from_disk.manifest.clone(),
        };
        let older_http = Http::fixtures(vec![Fixture::text(
            CSS_CLASSES_FEED_URL,
            r#"{"schema":1,"revision":1,"versions":{"stable":"1","beta":"1"},"classes":{"cuOVbdpY_GameStatsSection":["Rollback-"]}}"#,
        )]);
        let kept = refresh_feed(&older_http, Some(&stale), &settings, &cancel)
            .await
            .unwrap();
        assert_eq!(kept.manifest.revision, next_rev);
        older_http.assert_drained();
    }
}
