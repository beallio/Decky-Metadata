use crate::{
    http::{Http, Redirects},
    logging,
    matching::{self, py_string, py_truthy},
};
use log::Level;
use regex::Regex;
use reqwest::{Method, Url};
use serde_json::{Map, Value, json};
use std::{collections::HashSet, sync::LazyLock, time::Duration};

pub const STEAM_STORE_SEARCH_URL: &str = "https://store.steampowered.com/api/storesearch/";
pub const STEAM_APP_DETAILS_URL: &str = "https://store.steampowered.com/api/appdetails";
pub const STEAM_NEWS_URL: &str = "https://api.steampowered.com/ISteamNews/GetNewsForApp/v2/";
pub const STEAM_EVENTS_URL: &str =
    "https://store.steampowered.com/events/ajaxgetpartnereventspageable/";
pub const STEAM_DECK_COMPAT_URL: &str =
    "https://store.steampowered.com/saleaction/ajaxgetdeckappcompatibilityreport";
pub const STEAM_STORE_APP_URL: &str = "https://store.steampowered.com/app/{appid}/";

const STEAM_NEWS_FEEDS: &str = "steam_community_announcements,steam_community_announcements_koreana,steam_community_announcements_japanese,steam_community_announcements_schinese,steam_community_announcements_tchinese,steam_community_announcements_french,steam_community_announcements_german,steam_community_announcements_spanish,steam_community_announcements_italian,steam_community_announcements_polish,steam_community_announcements_portuguese,steam_community_announcements_russian";
/// Steam's Activity for its own games lists every post type that we compared, except game discounts
/// (20) and cross promotions (34). We saw no listed post of types 22, 27, 30, 31 and 33.
const STEAM_ACTIVITY_EVENT_TYPES: [i64; 21] = [
    10, 11, 12, 13, 14, 15, 16, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 35,
];
const STEAM_API_RESPONSE_LIMIT: usize = 2 * 1024 * 1024;
const STEAM_APP_DETAILS_RESPONSE_LIMIT: usize = 16 * 1024 * 1024;
const STEAM_EVENTS_RESPONSE_LIMIT: usize = 16 * 1024 * 1024;
const STEAM_ANNOUNCEMENT_PAGE_LIMIT: usize = 2 * 1024 * 1024;

/// `SteamClient.Settings.GetCurrentLanguage()` values. Steam silently serves English for any
/// other string, so only these exact values may leave the backend.
pub const STEAM_LANGUAGES: [&str; 30] = [
    "english", "german", "french", "italian", "koreana", "spanish", "schinese", "tchinese",
    "russian", "thai", "japanese", "portuguese", "polish", "danish", "dutch", "finnish",
    "norwegian", "swedish", "hungarian", "czech", "romanian", "turkish", "brazilian",
    "bulgarian", "greek", "ukrainian", "latam", "vietnamese", "indonesian", "malay",
];

pub fn known_steam_language(language: &str) -> Option<&'static str> {
    STEAM_LANGUAGES
        .iter()
        .find(|known| **known == language)
        .copied()
}

/// A raw RPC or settings value; anything missing or unknown becomes `english`.
pub fn steam_language(value: Option<&Value>) -> &'static str {
    value
        .and_then(Value::as_str)
        .and_then(known_steam_language)
        .unwrap_or("english")
}

pub fn store_country(value: Option<&Value>) -> Option<String> {
    let country = value?.as_str()?.trim();
    (country.len() == 2 && country.bytes().all(|byte| byte.is_ascii_alphabetic()))
        .then(|| country.to_ascii_uppercase())
}

static RX_CLAN_IMAGE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)\A\{STEAM_CLAN(?:_[A-Z]+)*_?IMAGE\}/(\d+)/([^\s<>\)\]\[]+)")
        .expect("fixed Steam clan-image regex")
});
static RX_IMAGE_TAG_END: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)\[/img\].*$").expect("fixed Steam image-tag regex"));
static RX_IMAGE_PUNCTUATION_END: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"[\]\)>.,;]+$").expect("fixed Steam image punctuation regex"));
static RX_IMAGE_EXTENSION: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)\.(?:jpg|jpeg|png|webp|gif|avif)(?:[?#].*)?$")
        .expect("fixed Steam image extension regex")
});
static RX_PREVIEW_YOUTUBE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)\[previewyoutube=([A-Za-z0-9_-]{11})(?:;[^\]]*)?\]")
        .expect("fixed Steam preview video regex")
});
static RX_NEWS_IMAGE_PATTERNS: LazyLock<Vec<Regex>> = LazyLock::new(|| {
    [
        r"(?i)\{STEAM_CLAN(?:_[A-Z]+)*_?IMAGE\}/\d+/[^\s<>\)\]\[]+\.(?:jpg|jpeg|png|webp|gif|avif)(?:[?#][^\s<>\)\]\[]*)?",
        r#"(?is)<img[^>]+src=["']([^"']+)["']"#,
        r#"(?is)<meta[^>]+(?:property|name)=["'](?:og:image|twitter:image|image)["'][^>]+content=["']([^"']+)["']"#,
        r"(?is)\[img\]([^\[]+)\[/img\]",
        r"(?i)((?:https?:)?//[^\s<>\)]+\.(?:jpg|jpeg|png|webp|gif|avif))(?:[?&][^\s<>\)]*)?",
    ]
    .into_iter()
    .map(|pattern| Regex::new(pattern).expect("fixed Steam news image regex"))
    .collect()
});
static RX_PREVIEW_YOUTUBE_BLOCK: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)\[previewyoutube=[A-Za-z0-9_-]{11}(?:;[^\]]*)?\]\s*\[/previewyoutube\]")
        .expect("fixed Steam preview video block regex")
});
static RX_PREVIEW_YOUTUBE_TAG: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)\[previewyoutube=[^\]]+\]").expect("fixed Steam preview video tag regex")
});
static RX_STEAM_IMAGE_TEXT: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)\{STEAM_CLAN(?:_[A-Z]+)*_?IMAGE\}/\d+/[^\s<>\)\]\[]+")
        .expect("fixed Steam image placeholder text regex")
});
static RX_BBCODE_IMAGE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)\[img\][\s\S]*?\[/img\]").expect("fixed Steam BBCode image regex")
});
static RX_BBCODE_URL: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)\[url=([^\]]+)\]([\s\S]*?)\[/url\]").expect("fixed Steam BBCode URL regex")
});
static RX_BBCODE_LIST: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)\[list\][\s\S]*?\[/list\]").expect("fixed Steam BBCode list regex")
});
static RX_BBCODE_LIST_MARKER: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)\[/?(?:list|\*)[^\]]*\]").expect("fixed Steam BBCode list marker regex")
});
static RX_BBCODE_TAG: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)\[/?(?:p|br|hr|quote|spoiler|table|tr|td|th|img|url|h1|h2|h3|h4|b|i|u|s|strike|list|\*|code|noparse|previewyoutube|video|youtube|size|color|font|center|left|right)[^\]]*\]")
        .expect("fixed Steam BBCode tag regex")
});
static RX_HTML_BREAK: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)<br\s*/?>").expect("fixed Steam line-break regex"));
static RX_WHITESPACE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\s+").expect("fixed Steam whitespace regex"));
static RX_STEAM_APP_URL: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)store\.steampowered\.com/app/(\d+)").expect("fixed Steam app URL regex")
});
static RX_DIGITS: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\d+").expect("fixed Steam number regex"));
static RX_NON_DIGITS: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"[^0-9]").expect("fixed Steam non-digit regex"));

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum DeckCompatibilityStatus {
    Available,
    Unavailable,
    Failed,
}

impl DeckCompatibilityStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Available => "available",
            Self::Unavailable => "unavailable",
            Self::Failed => "failed",
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct DeckCompatibilityLookup {
    pub status: DeckCompatibilityStatus,
    pub category: Option<i64>,
    pub steamos_category: Option<i64>,
    pub machine_category: Option<i64>,
    pub frame_category: Option<i64>,
}

impl DeckCompatibilityLookup {
    fn without_categories(status: DeckCompatibilityStatus) -> Self {
        Self {
            status,
            category: None,
            steamos_category: None,
            machine_category: None,
            frame_category: None,
        }
    }
}

fn query_url(base: &str, parameters: &[(&str, String)]) -> String {
    let mut url = Url::parse(base).expect("fixed Steam endpoint URL");
    url.query_pairs_mut()
        .extend_pairs(parameters.iter().map(|(key, value)| (*key, value.as_str())));
    url.to_string()
}

fn python_or_string(value: &Value) -> String {
    if py_truthy(value) {
        py_string(value)
    } else {
        String::new()
    }
}

fn percent_unquote(value: &str) -> String {
    fn hex(byte: u8) -> Option<u8> {
        match byte {
            b'0'..=b'9' => Some(byte - b'0'),
            b'a'..=b'f' => Some(byte - b'a' + 10),
            b'A'..=b'F' => Some(byte - b'A' + 10),
            _ => None,
        }
    }

    let bytes = value.as_bytes();
    let mut decoded = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] == b'%' && index + 2 < bytes.len() {
            if let (Some(high), Some(low)) = (hex(bytes[index + 1]), hex(bytes[index + 2])) {
                decoded.push((high << 4) | low);
                index += 3;
                continue;
            }
        }
        decoded.push(bytes[index]);
        index += 1;
    }
    String::from_utf8_lossy(&decoded).into_owned()
}

fn unescape_steam_text(value: &str) -> String {
    percent_unquote(&matching::decode_html_entities(value)).replace("\\/", "/")
}

fn strip_image_tail(value: &str) -> String {
    let value = RX_IMAGE_TAG_END.replace(value, "");
    RX_IMAGE_PUNCTUATION_END
        .replace(&value, "")
        .trim()
        .to_owned()
}

pub fn steam_event_json(value: &Value) -> Value {
    match value {
        Value::Object(_) => value.clone(),
        Value::String(text) => serde_json::from_str::<Value>(text)
            .ok()
            .filter(Value::is_object)
            .unwrap_or_else(|| json!({})),
        _ => json!({}),
    }
}

pub fn steam_localized_value(value: &Value) -> String {
    if let Some(items) = value.as_array() {
        return items
            .iter()
            .filter_map(Value::as_str)
            .find(|item| !item.trim().is_empty())
            .unwrap_or_default()
            .trim()
            .to_owned();
    }
    if let Some(items) = value.as_object() {
        for key in ["0", "english", "en"] {
            if let Some(item) = items.get(key).and_then(Value::as_str) {
                if !item.trim().is_empty() {
                    return item.trim().to_owned();
                }
            }
        }
        return items
            .values()
            .filter_map(Value::as_str)
            .find(|item| !item.trim().is_empty())
            .unwrap_or_default()
            .trim()
            .to_owned();
    }
    python_or_string(value).trim().to_owned()
}

pub fn steam_event_clan_id(event: &Value) -> String {
    let announcement = event["announcement_body"].as_object();
    [
        announcement.and_then(|value| value.get("clanid")),
        announcement.and_then(|value| value.get("clan_id")),
        event.get("clanid"),
        event.get("clan_id"),
        event.get("clan_account_id"),
    ]
    .into_iter()
    .flatten()
    .map(python_or_string)
    .map(|value| RX_NON_DIGITS.replace_all(&value, "").into_owned())
    .find(|value| !value.is_empty())
    .unwrap_or_default()
}

pub fn steam_partner_asset_url(raw: &str, clan_id: &str) -> String {
    let mut value = unescape_steam_text(raw)
        .trim()
        .trim_matches(['"', '\''])
        .to_owned();
    if value.is_empty() {
        return String::new();
    }
    value = strip_image_tail(&value);
    if let Some(captures) = RX_CLAN_IMAGE.captures(&value) {
        return format!(
            "https://clan.cloudflare.steamstatic.com/images/{}/{}",
            captures.get(1).map_or("", |capture| capture.as_str()),
            captures.get(2).map_or("", |capture| capture.as_str())
        );
    }
    if value.starts_with("//")
        || value
            .get(..7)
            .is_some_and(|prefix| prefix.eq_ignore_ascii_case("http://"))
        || value
            .get(..8)
            .is_some_and(|prefix| prefix.eq_ignore_ascii_case("https://"))
    {
        return matching::https_url(&value);
    }
    if !clan_id.is_empty() && RX_IMAGE_EXTENSION.is_match(&value) {
        return format!(
            "https://clan.cloudflare.steamstatic.com/images/{clan_id}/{}",
            value.trim_start_matches('/')
        );
    }
    String::new()
}

fn add_news_image_candidate(
    candidates: &mut Vec<(i64, usize, String)>,
    raw: &str,
    position: usize,
    context: &str,
    base_score: i64,
) {
    let url = {
        let candidate = steam_partner_asset_url(raw, "");
        if candidate.is_empty() {
            matching::https_url(raw.trim())
        } else {
            candidate
        }
    };
    if url.is_empty() {
        return;
    }
    let haystack = format!("{url} {context}").to_lowercase();
    let mut score = base_score;
    for token in [
        "roadmap",
        "calendar",
        "schedule",
        "content",
        "update",
        "patch",
        "feature",
        "features",
        "event",
        "events",
        "challenge",
        "dlc",
        "preview",
        "screenshot",
        "image below",
        "new content",
        "release",
    ] {
        if haystack.contains(token) {
            score += 90;
        }
    }
    for token in [
        "divider",
        "separator",
        "spacer",
        "line",
        "border",
        "footer",
        "headerbar",
        "header_bar",
        "logo",
        "icon",
        "avatar",
        "button",
        "bullet",
        "store_capsule",
        "small_capsule",
        "capsule_sm",
        "discord",
    ] {
        if haystack.contains(token) {
            score -= 120;
        }
    }
    if [
        "1920", "1600", "1280", "1200", "1080", "800", "720", "roadmap", "calendar", "wide",
    ]
    .iter()
    .any(|token| haystack.contains(token))
    {
        score += 20;
    }
    score += (position / 500).min(20) as i64;
    candidates.push((score, position, url));
}

pub fn steam_news_image_candidates(contents: &str, _steam_appid: i64) -> Vec<String> {
    let text = unescape_steam_text(contents);
    if text.is_empty() {
        return Vec::new();
    }
    let mut candidates = Vec::new();
    if let Some(captures) = RX_PREVIEW_YOUTUBE.captures(&text) {
        if let Some(video) = captures.get(1) {
            let position = text[..captures.get(0).expect("full preview match").start()]
                .chars()
                .count();
            add_news_image_candidate(
                &mut candidates,
                &format!("https://i.ytimg.com/vi/{}/hqdefault.jpg", video.as_str()),
                position,
                "youtube preview",
                45,
            );
        }
    }
    for pattern in RX_NEWS_IMAGE_PATTERNS.iter() {
        let mut previous_end_byte = 0;
        let mut previous_end_character = 0;
        for found in pattern.captures_iter(&text) {
            let full_match = found.get(0).expect("image pattern always matches");
            let raw = found.get(1).unwrap_or(full_match).as_str();
            let start_character = previous_end_character
                + text[previous_end_byte..full_match.start()].chars().count();
            let end_character =
                start_character + text[full_match.start()..full_match.end()].chars().count();
            previous_end_byte = full_match.end();
            previous_end_character = end_character;
            let start = text[..full_match.start()]
                .char_indices()
                .rev()
                .nth(259)
                .map_or(0, |(index, _)| index);
            let end = text[full_match.end()..]
                .char_indices()
                .nth(259)
                .map_or(text.len(), |(index, character)| {
                    full_match.end() + index + character.len_utf8()
                });
            let context = &text[start..end];
            add_news_image_candidate(&mut candidates, raw, start_character, context, 50);
        }
    }
    candidates.sort_by(|left, right| right.0.cmp(&left.0).then_with(|| left.1.cmp(&right.1)));
    let mut seen = HashSet::new();
    candidates
        .into_iter()
        .filter_map(|(_, _, url)| seen.insert(url.clone()).then_some(url))
        .collect()
}

pub fn steam_partner_event_images(event: &Value, steam_appid: i64) -> Vec<String> {
    let jsondata = steam_event_json(&event["jsondata"]);
    let clan_id = steam_event_clan_id(event);
    let announcement = event["announcement_body"].as_object();
    let body_value = announcement
        .and_then(|value| value.get("body"))
        .filter(|value| py_truthy(value))
        .or_else(|| event.get("event_notes"));
    let body = body_value.map(python_or_string).unwrap_or_default();
    let mut images = Vec::new();
    let mut seen = HashSet::new();

    let mut add = |raw: &Value| {
        let raw_value = steam_localized_value(raw);
        if raw_value.is_empty() {
            return;
        }
        let mut expanded = steam_news_image_candidates(&raw_value, steam_appid);
        if expanded.is_empty() {
            let direct = steam_partner_asset_url(&raw_value, &clan_id);
            let direct = if direct.is_empty() {
                matching::https_url(raw_value.trim())
            } else {
                direct
            };
            if !direct.is_empty() {
                expanded.push(direct);
            }
        }
        for image in expanded {
            if seen.insert(image.clone()) {
                images.push(image);
            }
        }
    };

    if !body.is_empty() {
        add(&Value::String(body));
    }
    for candidate in [
        &jsondata["localized_capsule_image"],
        &jsondata["localized_spotlight_image"],
        &jsondata["localized_title_image"],
        &jsondata["localized_header_image"],
        &event["image"],
        &event["capsule"],
        &event["capsule_image"],
        &event["header_image_url"],
        &event["preview_image_url"],
    ] {
        add(candidate);
    }
    if announcement.is_some() {
        for candidate in [
            &event["announcement_body"]["image"],
            &event["announcement_body"]["capsule"],
            &event["announcement_body"]["capsule_image"],
        ] {
            add(candidate);
        }
    }
    images
}

pub fn clean_steam_news_text(value: &str) -> String {
    let mut text = unescape_steam_text(value);
    text = RX_PREVIEW_YOUTUBE_BLOCK
        .replace_all(&text, " ")
        .into_owned();
    text = RX_PREVIEW_YOUTUBE_TAG.replace_all(&text, " ").into_owned();
    text = RX_STEAM_IMAGE_TEXT.replace_all(&text, " ").into_owned();
    text = RX_BBCODE_IMAGE.replace_all(&text, " ").into_owned();
    text = RX_BBCODE_URL.replace_all(&text, "$2").into_owned();
    text = RX_BBCODE_LIST
        .replace_all(&text, |captures: &regex::Captures<'_>| {
            RX_BBCODE_LIST_MARKER
                .replace_all(captures.get(0).expect("list match").as_str(), " ")
                .into_owned()
        })
        .into_owned();
    text = RX_BBCODE_TAG.replace_all(&text, " ").into_owned();
    text = RX_HTML_BREAK.replace_all(&text, " ").into_owned();
    text = matching::clean_html_text(&text);
    RX_WHITESPACE.replace_all(&text, " ").trim().to_owned()
}

pub fn steam_news_raw_body(value: &str) -> String {
    let mut text = unescape_steam_text(value).trim().to_owned();
    if text.chars().count() < 4000 {
        text = RX_WHITESPACE.replace_all(&text, " ").into_owned();
    }
    text.chars()
        .take(16000)
        .collect::<String>()
        .trim()
        .to_owned()
}

pub fn steam_news_summary(contents: &str) -> String {
    clean_steam_news_text(contents).chars().take(600).collect()
}

pub async fn steam_announcement_page_image(http: &Http, url: &str) -> String {
    let url = matching::https_url(url);
    let Ok(parsed_url) = Url::parse(&url) else {
        return String::new();
    };
    if parsed_url.scheme() != "https"
        || !matches!(
            parsed_url.host_str(),
            Some("store.steampowered.com" | "steamcommunity.com")
        )
        || !parsed_url.username().is_empty()
        || parsed_url.password().is_some()
        || parsed_url.port_or_known_default() != Some(443)
    {
        return String::new();
    }
    let Ok(response) = http
        .request(
            Method::GET,
            &url,
            &[],
            None,
            Duration::from_secs(7),
            STEAM_ANNOUNCEMENT_PAGE_LIMIT,
            Redirects::None,
        )
        .await
    else {
        return String::new();
    };
    if !(200..300).contains(&response.status) {
        return String::new();
    }
    let text = unescape_steam_text(&response.text());
    static RX_ANNOUNCEMENT_IMAGE_PATTERNS: LazyLock<Vec<Regex>> = LazyLock::new(|| {
        [
            r#"(?is)<meta[^>]+(?:property|name)=["'](?:og:image|twitter:image|image)["'][^>]+content=["']([^"']+)["']"#,
            r#"(?is)<link[^>]+rel=["']image_src["'][^>]+href=["']([^"']+)["']"#,
            r#"(?is)background-image\s*:\s*url\(["']?([^"')]+)["']?\)"#,
            r"(?i)\{STEAM_CLAN(?:_[A-Z]+)*_?IMAGE\}/\d+/[^\s<>\)\]\[]+\.(?:jpg|jpeg|png|webp|gif|avif)(?:[?#][^\s<>\)\]\[]*)?",
        ]
        .into_iter()
        .map(|pattern| Regex::new(pattern).expect("fixed Steam announcement image regex"))
        .collect()
    });
    for pattern in RX_ANNOUNCEMENT_IMAGE_PATTERNS.iter() {
        let Some(found) = pattern.captures(&text) else {
            continue;
        };
        let full_match = found.get(0).expect("announcement image pattern match");
        let raw = found.get(1).unwrap_or(full_match).as_str().trim();
        let raw = strip_image_tail(raw);
        if let Some(captures) = RX_CLAN_IMAGE.captures(&raw) {
            return format!(
                "https://clan.cloudflare.steamstatic.com/images/{}/{}",
                captures.get(1).map_or("", |capture| capture.as_str()),
                captures.get(2).map_or("", |capture| capture.as_str())
            );
        }
        let image = matching::https_url(&raw);
        if !image.is_empty() {
            return image;
        }
    }
    String::new()
}

/// Compatibility categories arrive as integer JSON numbers; Python-style integer
/// strings remain accepted for the legacy Steam payloads covered by fixtures.
fn compatibility_int(value: &Value) -> Option<i64> {
    match value {
        Value::Number(value) => value.as_i64(),
        Value::String(value) => {
            let value = matching::integer_string(value)?;
            Some(value.parse::<i64>().unwrap_or_else(|_| {
                if value.starts_with('-') {
                    i64::MIN
                } else {
                    i64::MAX
                }
            }))
        }
        _ => None,
    }
}

fn log_provider_error(message: &str, appid: Option<i64>, error: Option<&str>, level: Level) {
    let mut fields = Map::new();
    if let Some(appid) = appid {
        fields.insert("steam_appid".into(), json!(appid));
    }
    if let Some(error) = error {
        fields.insert("error".into(), json!(error));
    }
    logging::event("steam", message, Value::Object(fields), level);
}

/// Reads one optional category: Steam omits or nulls it for unreviewed platforms, and an
/// out-of-range value is dropped rather than guessed.
fn lookup_category(results: &Map<String, Value>, key: &str, max: i64) -> Option<i64> {
    compatibility_int(results.get(key)?).filter(|category| (0..=max).contains(category))
}

pub async fn steam_deck_compat_lookup_for_appid(
    http: &Http,
    appid: i64,
) -> DeckCompatibilityLookup {
    if appid <= 0 {
        return DeckCompatibilityLookup::without_categories(DeckCompatibilityStatus::Failed);
    }
    let url = query_url(
        STEAM_DECK_COMPAT_URL,
        &[("nAppID", appid.to_string()), ("l", "english".into())],
    );
    let payload = match http
        .json(&url, Duration::from_secs(12), STEAM_API_RESPONSE_LIMIT)
        .await
    {
        Ok(payload) => payload,
        Err(error) => {
            log_provider_error(
                "deck compat fetch failed",
                Some(appid),
                Some(&error),
                Level::Warn,
            );
            return DeckCompatibilityLookup::without_categories(DeckCompatibilityStatus::Failed);
        }
    };
    let results = match payload.get("results") {
        // Steam reports an unreviewed app as an empty result list, which is authoritative.
        Some(Value::Array(items)) if items.is_empty() => {
            return DeckCompatibilityLookup::without_categories(
                DeckCompatibilityStatus::Unavailable,
            );
        }
        Some(Value::Object(results)) => results,
        _ => {
            log_provider_error(
                "deck compat fetch failed",
                Some(appid),
                Some("missing deck compatibility results"),
                Level::Warn,
            );
            return DeckCompatibilityLookup::without_categories(DeckCompatibilityStatus::Failed);
        }
    };
    let raw_category = results.get("resolved_category");
    let category = raw_category
        .and_then(compatibility_int)
        .filter(|category| (0..=3).contains(category));
    // SteamOS has no Verified level: its highest value is 2, so 3 is not valid there.
    let steamos_category = lookup_category(results, "steamos_resolved_category", 2);
    let machine_category = lookup_category(results, "machine_resolved_category", 3);
    let frame_category = lookup_category(results, "frame_resolved_category", 3);
    if category.is_some()
        || steamos_category.is_some()
        || machine_category.is_some()
        || frame_category.is_some()
    {
        logging::event(
            "steam",
            "deck compat resolved",
            json!({"steam_appid":appid,"category":category,"steamos_category":steamos_category,
                "machine_category":machine_category,"frame_category":frame_category}),
            Level::Debug,
        );
        return DeckCompatibilityLookup {
            status: DeckCompatibilityStatus::Available,
            category,
            steamos_category,
            machine_category,
            frame_category,
        };
    }
    let Some(raw_category) = raw_category else {
        log_provider_error(
            "deck compat fetch failed",
            Some(appid),
            Some("missing deck compatibility category"),
            Level::Warn,
        );
        return DeckCompatibilityLookup::without_categories(DeckCompatibilityStatus::Failed);
    };
    if raw_category.is_null() {
        return DeckCompatibilityLookup::without_categories(DeckCompatibilityStatus::Unavailable);
    }
    if compatibility_int(raw_category).is_none() {
        log_provider_error(
            "deck compat fetch failed",
            Some(appid),
            Some("invalid deck compatibility category"),
            Level::Warn,
        );
        return DeckCompatibilityLookup::without_categories(DeckCompatibilityStatus::Failed);
    }
    DeckCompatibilityLookup::without_categories(DeckCompatibilityStatus::Unavailable)
}

fn steam_match_appid(value: &Value) -> Option<i64> {
    match value {
        Value::Bool(_) => None,
        Value::Number(value) => value.as_i64().filter(|value| *value > 0),
        Value::String(value) => {
            let value = value.trim();
            if value.is_ascii()
                && !value.is_empty()
                && value.bytes().all(|byte| byte.is_ascii_digit())
            {
                value.parse::<i64>().ok().filter(|value| *value > 0)
            } else {
                None
            }
        }
        _ => None,
    }
}

fn steam_match_image(value: &Value) -> Option<String> {
    let url = value.as_str()?.trim();
    let parsed = Url::parse(url).ok()?;
    (parsed.scheme() == "https" && parsed.host_str().is_some()).then(|| url.to_owned())
}

pub async fn search_steam_matches(http: &Http, query: &Value, limit: &Value) -> Value {
    let Some(query) = query.as_str() else {
        return json!({"items": [], "error": null});
    };
    let clean_query = matching::clean_game_title(query);
    if clean_query.is_empty() {
        return json!({"items": [], "error": null});
    }
    let result_limit = matching::safe_int(limit)
        .filter(|limit| *limit != 0)
        .unwrap_or(8)
        .clamp(1, 12) as usize;
    let url = query_url(
        STEAM_STORE_SEARCH_URL,
        &[
            ("term", clean_query),
            ("cc", "US".into()),
            ("l", "english".into()),
        ],
    );
    let payload = match http
        .json(&url, Duration::from_secs(12), STEAM_API_RESPONSE_LIMIT)
        .await
    {
        Ok(payload) => payload,
        Err(_) => {
            log_provider_error("match search failed", None, None, Level::Warn);
            return json!({"items": [], "error": "steam_search_unavailable"});
        }
    };
    let Some(rows) = payload.get("items").and_then(Value::as_array) else {
        log_provider_error(
            "match search failed",
            None,
            Some("Invalid Steam search response"),
            Level::Warn,
        );
        return json!({"items": [], "error": "steam_search_unavailable"});
    };
    let mut items = Vec::new();
    let mut seen = HashSet::new();
    for row in rows {
        if row["type"] != "app" {
            continue;
        }
        let Some(appid) = steam_match_appid(&row["id"]) else {
            continue;
        };
        let Some(raw_title) = row["name"].as_str() else {
            continue;
        };
        let title = matching::clean_game_title(raw_title);
        if title.is_empty() || !seen.insert(appid) {
            continue;
        }
        items.push(json!({
            "steam_appid": appid,
            "title": title,
            "cover_url": steam_match_image(&row["tiny_image"]),
        }));
        if items.len() == result_limit {
            break;
        }
    }
    json!({"items": items, "error": null})
}

fn appdetails_descriptions(data: &Value) -> (String, String) {
    let descriptions = [
        "short_description",
        "about_the_game",
        "detailed_description",
    ]
    .map(|key| matching::description_html_to_text(&python_or_string(&data[key])));
    let short = descriptions[0].clone();
    let description = descriptions
        .iter()
        .find(|description| !description.is_empty())
        .cloned()
        .unwrap_or_default();
    let short = if short.is_empty() {
        description.clone()
    } else {
        short
    };
    (description, short)
}

fn appdetails_genres(data: &Value) -> Vec<String> {
    data["genres"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|genre| genre.get("description"))
        .map(python_or_string)
        .map(|description| description.trim().to_owned())
        .filter(|description| !description.is_empty())
        .collect()
}

async fn fetch_appdetails(
    http: &Http,
    appid: i64,
    language: &str,
    cc: Option<&str>,
) -> Option<Value> {
    let key = appid.to_string();
    let mut url = Url::parse(STEAM_APP_DETAILS_URL).expect("fixed Steam endpoint URL");
    url.query_pairs_mut()
        .append_pair("appids", &key)
        .append_pair("l", language);
    if language != "english" {
        url.query_pairs_mut().append_pair("filters", "basic,genres");
    }
    if let Some(cc) = cc {
        url.query_pairs_mut().append_pair("cc", cc);
    }
    let mut payload = match http
        .json(url.as_str(), Duration::from_secs(12), STEAM_APP_DETAILS_RESPONSE_LIMIT)
        .await
    {
        Ok(payload) => payload,
        Err(error) => {
            if language == "english" {
                log_provider_error(
                    "appdetails fetch failed",
                    Some(appid),
                    Some(&error),
                    Level::Warn,
                );
            }
            return None;
        }
    };
    let app = payload.get_mut(key)?;
    if !app.get("success").is_some_and(py_truthy) {
        return None;
    }
    let data = app.get_mut("data")?;
    data.as_object().is_some_and(|fields| !fields.is_empty()).then(|| data.take())
}

pub async fn steam_appdetails_for_appid(
    http: &Http,
    appid: i64,
    country: Option<&str>,
) -> Option<(Value, Option<String>)> {
    if appid <= 0 {
        return None;
    }
    let countries = country.filter(|cc| *cc != "US").into_iter().chain(["US"]);
    for cc in std::iter::once(None).chain(countries.map(Some)) {
        if http.cancel.is_cancelled() {
            return None;
        }
        if let Some(data) = fetch_appdetails(http, appid, "english", cc).await {
            return Some((parse_appdetails(appid, &data), cc.map(str::to_owned)));
        }
    }
    None
}

fn parse_appdetails(appid: i64, data: &Value) -> Value {
    let mut details = Map::new();
    let title = python_or_string(&data["name"]).trim().to_owned();
    if !title.is_empty() {
        details.insert("title".into(), json!(title));
        let steam_store_name = matching::clean_game_title(&title);
        if !steam_store_name.is_empty() {
            details.insert("steam_store_name".into(), json!(steam_store_name));
        }
    }

    let (description, short_description) = appdetails_descriptions(data);
    if !description.is_empty() {
        details.insert("description".into(), json!(description));
        details.insert("short_description".into(), json!(short_description));
    }

    for (source, target) in [("developers", "developers"), ("publishers", "publishers")] {
        if let Some(values) = data[source].as_array() {
            let people = values
                .iter()
                .map(|value| py_string(value).trim().to_owned())
                .filter(|name| !name.is_empty())
                .map(|name| json!({"name": name, "url": ""}))
                .collect::<Vec<_>>();
            if !people.is_empty() {
                details.insert(target.into(), json!(people));
            }
        }
    }
    let genres = appdetails_genres(data);
    if !genres.is_empty() {
        details.insert("genres".into(), json!(genres));
    }
    if let Some(date) = matching::normalize_release_date(&data["release_date"]["date"]) {
        details.insert("release_date".into(), json!(date));
    }
    if let Some(rating) = matching::rating_to_percent(&data["metacritic"]["score"]) {
        details.insert("rating".into(), json!(rating));
    }
    let store_categories = data["categories"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|category| category.get("id"))
        .filter_map(matching::safe_int)
        .filter(|category| *category != 0)
        .collect::<Vec<_>>();
    if !store_categories.is_empty() {
        details.insert("store_categories".into(), json!(store_categories));
    }
    let mut dlc = Vec::new();
    if let Some(raw_dlc) = data["dlc"].as_array() {
        for value in raw_dlc {
            let appid = match value {
                Value::Bool(_) => continue,
                Value::Number(value) => value.as_i64(),
                Value::String(value) => value.trim().parse::<i64>().ok(),
                _ => None,
            };
            if let Some(appid) = appid.filter(|appid| *appid > 0) {
                if !dlc.contains(&appid) {
                    dlc.push(appid);
                }
            }
        }
    }
    details.insert("steam_dlc_appids".into(), json!(dlc));
    details.insert(
        "has_points_shop".into(),
        json!(store_categories.contains(&29)),
    );
    let screenshots = data["screenshots"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|screenshot| py_truthy(&screenshot["path_full"]))
        .map(|screenshot| {
            json!({
                "id": screenshot.get("id").cloned().unwrap_or(Value::Null),
                "url": screenshot["path_full"],
                "thumbnail": screenshot.get("path_thumbnail").cloned().unwrap_or(Value::Null),
            })
        })
        .collect::<Vec<_>>();
    details.insert("screenshots".into(), json!(screenshots));

    logging::event(
        "steam",
        "appdetails resolved",
        json!({"steam_appid": appid, "name": title}),
        Level::Debug,
    );
    Value::Object(details)
}

/// Steam localizes descriptions through `basic`; field-specific filters silently return no data.
/// Returns only the language-sensitive fields, so identity fields always stay on the English call.
pub async fn steam_localized_details_for_appid(
    http: &Http,
    appid: i64,
    language: &str,
    cc: Option<&str>,
) -> Option<Value> {
    let language = known_steam_language(language)?;
    if appid <= 0 || language == "english" {
        return None;
    }
    let data = fetch_appdetails(http, appid, language, cc).await?;
    let (description, short_description) = appdetails_descriptions(&data);
    let mut details = Map::new();
    if !description.is_empty() {
        details.insert("description".into(), json!(description));
        details.insert("short_description".into(), json!(short_description));
    }
    let genres = appdetails_genres(&data);
    if !genres.is_empty() {
        details.insert("genres".into(), json!(genres));
    }
    (!details.is_empty()).then(|| Value::Object(details))
}

#[derive(Default)]
pub struct SteamNews {
    pub rows: Vec<Value>,
    /// Steam's newest event, also when its type is hidden; `None` for the older news source.
    pub newest_event: Option<String>,
}

fn partner_events_url(appid: i64, count: i64, language: &str) -> String {
    query_url(
        STEAM_EVENTS_URL,
        &[
            ("appid", appid.to_string()),
            ("offset", "0".into()),
            ("count", count.to_string()),
            ("l", language.into()),
            ("origin", "https://store.steampowered.com".into()),
        ],
    )
}

fn first_event_gid(events: &[Value]) -> Option<String> {
    let gid = events
        .iter()
        .find(|event| event.is_object())
        .map(|event| python_or_string(&event["gid"]).trim().to_owned())
        .unwrap_or_default();
    (!gid.is_empty()).then_some(gid)
}

pub async fn newest_partner_event_gid(http: &Http, appid: i64, language: &str) -> Option<String> {
    let language = known_steam_language(language).unwrap_or("english");
    let url = partner_events_url(appid, 1, language);
    let payload = http
        .json(&url, Duration::from_secs(12), STEAM_EVENTS_RESPONSE_LIMIT)
        .await
        .ok()?;
    let events = payload.get("events").and_then(Value::as_array)?;
    first_event_gid(events)
}

pub async fn steam_partner_events_for_appid(
    http: &Http,
    appid: i64,
    limit: i64,
    language: &str,
) -> SteamNews {
    let language = known_steam_language(language).unwrap_or("english");
    let requested_limit = if limit == 0 { 10 } else { limit };
    let count = requested_limit.saturating_mul(3).clamp(10, 50);
    let url = partner_events_url(appid, count, language);
    let payload = match http
        .json(&url, Duration::from_secs(12), STEAM_EVENTS_RESPONSE_LIMIT)
        .await
    {
        Ok(payload) => payload,
        Err(error) => {
            log_provider_error(
                "partner events fetch failed",
                Some(appid),
                Some(&error),
                Level::Error,
            );
            return SteamNews::default();
        }
    };
    let Some(events) = payload.get("events").and_then(Value::as_array) else {
        return SteamNews::default();
    };
    let newest_event = first_event_gid(events);
    let row_limit = requested_limit.clamp(1, 12) as usize;
    let mut rows = Vec::new();
    for event in events {
        if !event.is_object() {
            continue;
        }
        let raw_event_type = if py_truthy(&event["event_type"]) {
            &event["event_type"]
        } else {
            &event["type"]
        };
        let event_type = matching::as_number(raw_event_type, 0.0) as i64;
        if !STEAM_ACTIVITY_EVENT_TYPES.contains(&event_type) {
            continue;
        }
        let announcement = event["announcement_body"].as_object();
        let event_gid = python_or_string(&event["gid"]).trim().to_owned();
        let announcement_gid = announcement
            .and_then(|value| value.get("gid"))
            .map(python_or_string)
            .unwrap_or_default()
            .trim()
            .to_owned();
        let gid = if event_gid.is_empty() {
            announcement_gid.clone()
        } else {
            event_gid.clone()
        };
        let raw_headline = announcement
            .and_then(|value| value.get("headline"))
            .filter(|value| py_truthy(value))
            .or_else(|| event.get("event_name"))
            .map(python_or_string)
            .unwrap_or_default();
        let title = matching::clean_html_text(&raw_headline);
        if gid.is_empty() || title.is_empty() {
            continue;
        }
        let body_value = announcement
            .and_then(|value| value.get("body"))
            .filter(|value| py_truthy(value))
            .or_else(|| event.get("event_notes"));
        let body = body_value.map(python_or_string).unwrap_or_default();
        let raw_date = announcement
            .and_then(|value| value.get("posttime"))
            .filter(|value| py_truthy(value))
            .or_else(|| {
                event
                    .get("rtime32_start_time")
                    .filter(|value| py_truthy(value))
            })
            .or_else(|| event.get("rtime_created"));
        let date = raw_date.map_or(0, |value| matching::as_number(value, 0.0) as i64);
        let event_url = if !announcement_gid.is_empty() {
            format!(
                "https://steamcommunity.com/games/{appid}/announcements/detail/{announcement_gid}"
            )
        } else {
            format!("https://store.steampowered.com/news/app/{appid}/view/{event_gid}")
        };
        let image_sources = steam_partner_event_images(event, appid);
        let event_type_name = python_or_string(&event["event_type_name"]);
        let feed_label = matching::clean_html_text(if event_type_name.is_empty() {
            "Steam"
        } else {
            &event_type_name
        });
        rows.push(json!({
            "id": if announcement_gid.is_empty() { &event_gid } else { &announcement_gid },
            "gid": if announcement_gid.is_empty() { &event_gid } else { &announcement_gid },
            "event_gid": event_gid,
            "news_id": if announcement_gid.is_empty() { &event_gid } else { &announcement_gid },
            "announcement_gid": if announcement_gid.is_empty() { &event_gid } else { &announcement_gid },
            "event_type": event_type,
            "type": event_type,
            "title": title,
            "url": matching::https_url(&event_url),
            "summary": steam_news_summary(if body.is_empty() { &title } else { &body }),
            "body": clean_steam_news_text(&body).chars().take(4000).collect::<String>(),
            "raw_body": body,
            "image": image_sources.first().cloned().unwrap_or_default(),
            "image_sources": image_sources,
            "author": "Steam",
            "feedLabel": feed_label,
            "date": date,
        }));
        // A vote needs both the announcement and the Steam group that posted it.
        let votable = announcement_gid.parse::<u64>().is_ok_and(|gid| gid > 0);
        if let (true, Some(row)) = (votable, rows.last_mut()) {
            row["clan_account_id"] = json!(steam_event_clan_id(event).parse::<u32>().unwrap_or(0));
            row["upvotes"] = event["announcement_body"]["voteupcount"].clone();
            row["downvotes"] = event["announcement_body"]["votedowncount"].clone();
        }
        if rows.len() >= row_limit {
            break;
        }
    }
    match crate::metadata::sanitize_news(&Value::Array(rows)) {
        Ok(rows) => SteamNews { rows, newest_event },
        Err(error) => {
            log_provider_error(
                "partner events sanitization failed",
                Some(appid),
                Some(&error),
                Level::Warn,
            );
            SteamNews::default()
        }
    }
}

pub async fn steam_news_for_appid(
    http: &Http,
    appid: i64,
    _title: &str,
    limit: i64,
    language: &str,
) -> Result<SteamNews, String> {
    let partner_limit = if limit == 0 { 6 } else { limit }.max(10);
    let partner_events = steam_partner_events_for_appid(http, appid, partner_limit, language).await;
    if !partner_events.rows.is_empty() {
        return Ok(partner_events);
    }
    let news_limit = if limit == 0 { 6 } else { limit }.clamp(1, 10);
    let url = query_url(
        STEAM_NEWS_URL,
        &[
            ("appid", appid.to_string()),
            ("count", news_limit.to_string()),
            ("maxlength", "600".into()),
            ("format", "json".into()),
            ("feeds", STEAM_NEWS_FEEDS.into()),
        ],
    );
    let payload = match http
        .json(&url, Duration::from_secs(12), STEAM_API_RESPONSE_LIMIT)
        .await
    {
        Ok(payload) => payload,
        Err(error) => {
            log_provider_error("news fetch failed", Some(appid), Some(&error), Level::Error);
            return Ok(SteamNews::default());
        }
    };
    let Some(items) = payload
        .get("appnews")
        .and_then(|appnews| appnews.get("newsitems"))
        .and_then(Value::as_array)
    else {
        return Ok(SteamNews::default());
    };
    let mut rows = Vec::new();
    for item in items {
        if !item.is_object() {
            continue;
        }
        let url = matching::https_url(&python_or_string(&item["url"]));
        let title = matching::clean_html_text(&python_or_string(&item["title"]));
        if url.is_empty() || title.is_empty() {
            continue;
        }
        let contents = python_or_string(&item["contents"]);
        let mut image_sources = steam_news_image_candidates(&contents, appid);
        let mut image = image_sources.first().cloned().unwrap_or_default();
        if image.is_empty() {
            image = steam_announcement_page_image(http, &url).await;
            if !image.is_empty() {
                image_sources.push(image.clone());
            }
        }
        let gid = python_or_string(&item["gid"]).trim().to_owned();
        let date = matching::as_number(&item["date"], 0.0) as i64;
        rows.push(json!({
            "id": if gid.is_empty() { &url } else { &gid },
            "gid": gid,
            "news_id": gid,
            "announcement_gid": gid,
            "event_type": 28,
            "type": 28,
            "title": title,
            "url": url,
            "summary": steam_news_summary(&contents),
            "body": clean_steam_news_text(&contents).chars().take(4000).collect::<String>(),
            "raw_body": contents,
            "image": image,
            "image_sources": image_sources,
            "author": matching::clean_html_text(&python_or_string(&item["author"])),
            "feedLabel": matching::clean_html_text(&{
                let feed = python_or_string(&item["feedlabel"]);
                if feed.is_empty() {
                    let feed = python_or_string(&item["feedname"]);
                    if feed.is_empty() { "Steam News".to_owned() } else { feed }
                } else {
                    feed
                }
            }),
            "date": date,
        }));
    }
    let rows = crate::metadata::sanitize_news(&Value::Array(rows))?;
    Ok(SteamNews { rows, newest_event: None })
}

pub async fn resolve_steam_appid_for_title(
    http: &Http,
    title: &str,
    metadata: Option<&Value>,
    language: &str,
    country: Option<&str>,
) -> (Option<i64>, String) {
    if let Some(metadata) = metadata.and_then(Value::as_object) {
        for key in ["source_url", "id"] {
            let value = python_or_string(metadata.get(key).unwrap_or(&Value::Null));
            if let Some(captures) = RX_STEAM_APP_URL.captures(&value) {
                if let Some(appid) = captures
                    .get(1)
                    .and_then(|value| matching::safe_int(&Value::String(value.as_str().into())))
                    .filter(|appid| *appid > 0)
                {
                    return (
                        Some(appid),
                        STEAM_STORE_APP_URL.replace("{appid}", &appid.to_string()),
                    );
                }
            }
        }
    }
    let clean_title = matching::clean_game_title(title);
    if clean_title.is_empty() {
        return (None, String::new());
    }
    let local_language = known_steam_language(language).filter(|lang| *lang != "english");
    for cc in std::iter::once("US").chain(country.filter(|cc| *cc != "US")) {
        for language in local_language.into_iter().chain(["english"]) {
            if http.cancel.is_cancelled() {
                return (None, String::new());
            }
            let local = language != "english";
            let query = if local {
                let query = matching::normalise_local_title(&clean_title);
                if !query.chars().any(char::is_alphabetic) {
                    continue;
                }
                query
            } else {
                if matching::auto_match_title_ambiguous(&clean_title) {
                    continue;
                }
                matching::normalise_match_title(&clean_title)
            };
            let Some(payload) = fetch_store_search(http, &clean_title, cc, language).await else {
                continue;
            };
            if let Some(appid) = best_steam_appid(&payload, &clean_title, &query, local) {
                return (
                    Some(appid),
                    STEAM_STORE_APP_URL.replace("{appid}", &appid.to_string()),
                );
            }
        }
    }
    (None, String::new())
}

async fn fetch_store_search(http: &Http, title: &str, cc: &str, language: &str) -> Option<Value> {
    let url = query_url(
        STEAM_STORE_SEARCH_URL,
        &[("term", title.into()), ("cc", cc.into()), ("l", language.into())],
    );
    for attempt in 1..=3 {
        let error = match http
            .json(&url, Duration::from_secs(12), STEAM_API_RESPONSE_LIMIT)
            .await
        {
            Ok(value) => return Some(value),
            Err(error) => error,
        };
        if attempt == 3 {
            log_provider_error("store search failed", None, Some(&error), Level::Error);
            break;
        }
        tokio::select! {
            biased;
            _ = http.cancel.cancelled() => return None,
            _ = tokio::time::sleep(Duration::from_millis(200 * attempt)) => {},
        }
    }
    None
}

fn best_steam_appid(
    payload: &Value,
    clean_title: &str,
    normalised_query: &str,
    local: bool,
) -> Option<i64> {
    let items = payload.get("items")?.as_array()?;
    let compact_query = local.then(|| normalised_query.replace(' ', ""));
    let query = compact_query.as_deref().unwrap_or(normalised_query);
    let query_numbers = RX_DIGITS
        .find_iter(normalised_query)
        .map(|value| value.as_str())
        .collect::<HashSet<_>>();
    let mut best: Option<(i64, i64)> = None;
    for (index, item) in items.iter().take(12).enumerate() {
        if !item.is_object() {
            continue;
        }
        let raw_id = if local || py_truthy(&item["id"]) {
            &item["id"]
        } else {
            &item["appid"]
        };
        let Some(appid) = matching::safe_int(raw_id).filter(|appid| *appid > 0) else {
            continue;
        };
        let name = matching::clean_game_title(&python_or_string(&item["name"]));
        if name.is_empty() {
            continue;
        }
        let normalised_name = if local {
            matching::normalise_local_title(&name)
        } else {
            matching::normalise_match_title(&name)
        };
        if normalised_name.is_empty()
            || (!local && !matching::distinctive_tokens_present(normalised_query, &normalised_name))
        {
            continue;
        }
        let new_digits = RX_DIGITS
            .find_iter(&normalised_name)
            .any(|digits| !query_numbers.contains(digits.as_str()));
        let compact_name = local.then(|| normalised_name.replace(' ', ""));
        let candidate = compact_name.as_deref().unwrap_or(&normalised_name);
        let mut score = if candidate == query {
            1000
        } else if local
            && !new_digits
            && name.split_once(['—', '–']).is_some_and(|(base, _)| {
                matching::normalise_local_title(base).replace(' ', "") == query
            })
        {
            600
        } else {
            let ratio = if local {
                if !matching::distinctive_tokens_present(normalised_query, &normalised_name) {
                    continue;
                }
                matching::sequence_ratio_chars(normalised_query, &normalised_name)
            } else {
                matching::sequence_ratio(query, candidate)
            };
            if ratio < 0.72 {
                continue;
            }
            (ratio * 500.0) as i64
        };
        if matching::is_non_primary_steam_title(&name, clean_title) {
            score -= 800;
        }
        if new_digits {
            score -= 120;
        }
        score -= index as i64 * 5;
        if best.is_none_or(|(best_score, _)| score > best_score) {
            best = Some((score, appid));
        }
    }
    best.filter(|(score, _)| *score >= 300).map(|(_, appid)| appid)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::http::{Fixture, Http};

    const SEARCH_URL: &str =
        "https://store.steampowered.com/api/storesearch/?term=Portal&cc=US&l=english";
    const APP_DETAILS_URL: &str =
        "https://store.steampowered.com/api/appdetails?appids=15100&l=english";
    const EVENTS_URL: &str = "https://store.steampowered.com/events/ajaxgetpartnereventspageable/?appid=400&offset=0&count=30&l=english&origin=https%3A%2F%2Fstore.steampowered.com";
    const NEWS_URL: &str = "https://api.steampowered.com/ISteamNews/GetNewsForApp/v2/?appid=400&count=6&maxlength=600&format=json&feeds=steam_community_announcements%2Csteam_community_announcements_koreana%2Csteam_community_announcements_japanese%2Csteam_community_announcements_schinese%2Csteam_community_announcements_tchinese%2Csteam_community_announcements_french%2Csteam_community_announcements_german%2Csteam_community_announcements_spanish%2Csteam_community_announcements_italian%2Csteam_community_announcements_polish%2Csteam_community_announcements_portuguese%2Csteam_community_announcements_russian";

    fn json_fixture(url: &str, payload: Value) -> Fixture {
        Fixture::json(url, payload)
    }

    fn search_fixture(title: &str, language: &str, cc: &str, items: Value) -> Fixture {
        Fixture::json(
            format!("{STEAM_STORE_SEARCH_URL}?term={title}&cc={cc}&l={language}"),
            json!({"items": items}),
        )
    }

    fn event_fixture() -> Value {
        json!({"events": [
            {"gid":"ignored-event","event_type":99,"event_name":"Unsupported"},
            {
                "gid":"event-1",
                "event_type":28,
                "event_type_name":"Major Update",
                "clanid":"12345",
                "jsondata":"{\"localized_capsule_image\":{\"english\":\"capsule.jpg\"}}",
                "announcement_body": {
                    "gid":"announcement-1",
                    "clanid":"12345",
                    "headline":"<b>Roadmap update</b>",
                    "posttime":1700000000,
                    "body":"[img]{STEAM_CLAN_IMAGE}/12345/roadmap.jpg[/img]New content"
                }
            }
        ]})
    }

    #[tokio::test]
    async fn steam_appdetails_maps_actual_store_fields_and_failure_payloads() {
        let payload = json!({"15100": {
            "success":true,
            "data": {
                "name":" Assassin's Creed: Director's Cut Edition ",
                "short_description":"<p>Short store description.</p>",
                "detailed_description":"<p>Detailed <b>Steam</b> description.</p>",
                "developers":["Ubisoft Montreal", ""],
                "publishers":["Ubisoft"],
                "genres":[{"id":"1","description":"Action"},{"description":""}],
                "release_date":{"date":"Apr 9, 2008"},
                "screenshots":[
                    {"id":1,"path_thumbnail":"https://cdn.example/thumb.jpg","path_full":"https://cdn.example/full.jpg"},
                    {"id":2,"path_thumbnail":"https://cdn.example/empty.jpg"}
                ],
                "metacritic":{"score":79},
                "categories":[{"id":2},{"id":"22"},{"id":29},{"id":"bad"},{"id":0}],
                "dlc":[15101,"15102",15101,0,-1,15103.5,"15104.5","bad",true]
            }
        }});
        let http = Http::fixtures(vec![json_fixture(APP_DETAILS_URL, payload)]);
        let (details, cc) = steam_appdetails_for_appid(&http, 15100, Some("JP")).await.unwrap();
        assert_eq!(cc, None);
        assert_eq!(details["title"], "Assassin's Creed: Director's Cut Edition");
        assert_eq!(
            details["steam_store_name"],
            "Assassin's Creed: Director's Cut Edition"
        );
        assert_eq!(details["description"], "Short store description.");
        assert_eq!(details["short_description"], "Short store description.");
        assert_eq!(
            details["developers"],
            json!([{"name":"Ubisoft Montreal","url":""}])
        );
        assert_eq!(details["publishers"], json!([{"name":"Ubisoft","url":""}]));
        assert_eq!(details["genres"], json!(["Action"]));
        assert_eq!(details["release_date"], "2008-04-09");
        assert_eq!(details["rating"], 79);
        assert_eq!(details["store_categories"], json!([2, 22, 29]));
        assert_eq!(details["steam_dlc_appids"], json!([15101, 15102]));
        assert_eq!(details["has_points_shop"], true);
        assert_eq!(
            details["screenshots"],
            json!([
                {"id":1,"url":"https://cdn.example/full.jpg","thumbnail":"https://cdn.example/thumb.jpg"}
            ])
        );
        http.assert_drained();

        let unusable = Http::fixtures(vec![
            json_fixture(
                APP_DETAILS_URL,
                json!({"15100":{"success":false,"data":{"name":"Nope"}}}),
            ),
            Fixture::json(
                format!("{APP_DETAILS_URL}&cc=JP"),
                json!({"15100":{"success":true,"data":null}}),
            ),
            Fixture::failure(format!("{APP_DETAILS_URL}&cc=US")),
        ]);
        assert!(steam_appdetails_for_appid(&unusable, 15100, Some("JP")).await.is_none());
        unusable.assert_drained();
    }

    #[test]
    fn store_country_accepts_only_two_ascii_letters() {
        assert_eq!(store_country(Some(&json!(" jP "))).as_deref(), Some("JP"));
        assert_eq!(store_country(None), None);
        for value in [json!(""), json!("USA"), json!("J1"), json!("é"), json!(12), Value::Null] {
            assert_eq!(store_country(Some(&value)), None, "{value}");
        }
    }

    #[tokio::test]
    async fn appdetails_use_the_successful_store_country_for_localization() {
        let url = "https://store.steampowered.com/api/appdetails?appids=895950&l=english";
        let http = Http::fixtures(vec![
            json_fixture(url, json!({"895950":{"success":false}})),
            Fixture::json(
                format!("{url}&cc=JP"),
                json!({"895950":{"success":true,"data":{"name":"BIOHAZARD RE:2 Z Version"}}}),
            ),
            json_fixture(
                "https://store.steampowered.com/api/appdetails?appids=895950&l=japanese&filters=basic,genres&cc=JP",
                json!({"895950":{"success":true,"data":{"short_description":"日本語の説明"}}}),
            ),
        ]);
        let (details, cc) = steam_appdetails_for_appid(&http, 895950, Some("JP")).await.unwrap();
        assert_eq!(details["title"], "BIOHAZARD RE:2 Z Version");
        assert_eq!(cc.as_deref(), Some("JP"));
        let localized = steam_localized_details_for_appid(&http, 895950, "japanese", cc.as_deref())
            .await
            .unwrap();
        assert_eq!(localized["description"], "日本語の説明");
        http.assert_drained();
    }

    #[tokio::test]
    async fn appdetails_try_the_us_once_after_the_default_store_fails() {
        let us = format!("{APP_DETAILS_URL}&cc=US");
        let http = Http::fixtures(vec![
            Fixture::failure(APP_DETAILS_URL),
            Fixture::failure(&us),
            json_fixture(APP_DETAILS_URL, json!({"15100":{"success":true}})),
            Fixture::json(us, json!({"15100":{"success":true,"data":{"name":"Assassin's Creed"}}})),
        ]);
        assert!(steam_appdetails_for_appid(&http, 15100, Some("US")).await.is_none());
        let (details, cc) = steam_appdetails_for_appid(&http, 15100, None).await.unwrap();
        assert_eq!(cc.as_deref(), Some("US"));
        assert_eq!(details["title"], "Assassin's Creed");
        http.assert_drained();
    }

    #[tokio::test]
    async fn steam_appdetails_short_circuits_nonpositive_ids_and_keeps_empty_defaults() {
        let http = Http::fixtures(vec![json_fixture(
            "https://store.steampowered.com/api/appdetails?appids=42&l=english",
            json!({"42":{"success":true,"data":{"name":"No extras"}}}),
        )]);
        assert!(steam_appdetails_for_appid(&http, 0, None).await.is_none());
        assert!(steam_appdetails_for_appid(&http, -1, None).await.is_none());
        assert_eq!(
            steam_appdetails_for_appid(&http, 42, None).await.unwrap().0,
            json!({"title":"No extras","steam_store_name":"No extras","steam_dlc_appids":[],"has_points_shop":false,"screenshots":[]})
        );
        http.assert_drained();
    }

    #[test]
    fn steam_language_accepts_only_the_thirty_client_languages() {
        for language in STEAM_LANGUAGES {
            assert_eq!(steam_language(Some(&json!(language))), language);
        }
        for value in [
            Value::Null,
            json!(""),
            json!("English"),
            json!("klingon"),
            json!(7),
        ] {
            assert_eq!(steam_language(Some(&value)), "english");
        }
        assert_eq!(steam_language(None), "english");
    }

    #[tokio::test]
    async fn localized_appdetails_replace_only_description_and_genres() {
        let english = json!({"15100": {"success": true, "data": {
            "name": "Cyberpunk 2077", "release_date": {"date": "Dec 9, 2020"},
            "developers": ["CD PROJEKT RED"], "publishers": ["CD PROJEKT RED"],
            "genres": [{"description": "RPG"}], "short_description": "English short",
        }}});
        let localized_url = "https://store.steampowered.com/api/appdetails?appids=15100&l=schinese&filters=basic,genres";
        let http = Http::fixtures(vec![
            json_fixture(APP_DETAILS_URL, english.clone()),
            json_fixture(
                localized_url,
                json!({"15100": {"success": true, "data": {
                    "name": "赛博朋克 2077", "release_date": {"date": "2020 年 12 月 9 日"},
                    "developers": ["本地开发商"], "publishers": ["本地发行商"],
                    "genres": [{"description": "角色扮演"}], "short_description": "中文简介",
                    "about_the_game": "<p>中文详情</p>", "categories": [{"id": 999}],
                }}}),
            ),
        ]);
        assert_eq!(
            steam_appdetails_for_appid(&http, 15100, None).await.unwrap().0["title"],
            "Cyberpunk 2077"
        );
        let localized = steam_localized_details_for_appid(&http, 15100, "schinese", None)
            .await
            .unwrap();
        assert_eq!(localized["description"], "中文简介");
        assert_eq!(localized["short_description"], "中文简介");
        assert_eq!(localized["genres"], json!(["角色扮演"]));
        let object = localized.as_object().unwrap();
        assert_eq!(object.len(), 3);
        assert!(object.get("title").is_none());
        assert!(object.get("developers").is_none());
        http.assert_drained();

        // English and unknown languages never make the second request.
        for language in ["english", "klingon"] {
            let http = Http::fixtures(vec![json_fixture(APP_DETAILS_URL, english.clone())]);
            assert_eq!(
                steam_appdetails_for_appid(&http, 15100, None).await.unwrap().0["release_date"],
                "2020-12-09"
            );
            assert_eq!(
                steam_localized_details_for_appid(&http, 15100, language, None).await,
                None
            );
            http.assert_drained();
        }
        // A failed or empty localized response keeps the English values.
        let failure = Http::fixtures(vec![Fixture::failure(localized_url)]);
        assert_eq!(
            steam_localized_details_for_appid(&failure, 15100, "schinese", None).await,
            None
        );
        failure.assert_drained();
        let empty = Http::fixtures(vec![json_fixture(
            localized_url,
            json!({"15100": {"success": true, "data": {
                "name": "赛博朋克 2077", "short_description": "", "genres": [],
            }}}),
        )]);
        assert_eq!(
            steam_localized_details_for_appid(&empty, 15100, "schinese", None).await,
            None
        );
        empty.assert_drained();
    }

    #[tokio::test]
    async fn steam_matching_and_compatibility_stay_english() {
        let http = Http::fixtures(vec![
            json_fixture(
                SEARCH_URL,
                json!({"items": [{"id": 400, "name": "Portal"}]}),
            ),
            json_fixture(
                "https://store.steampowered.com/saleaction/ajaxgetdeckappcompatibilityreport?nAppID=400&l=english",
                json!({"success": 1, "results": {"resolved_category": 3}}),
            ),
        ]);
        let (appid, _) = resolve_steam_appid_for_title(&http, "Portal", None, "english", None).await;
        assert_eq!(appid, Some(400));
        assert_eq!(
            steam_deck_compat_lookup_for_appid(&http, 400)
                .await
                .category,
            Some(3)
        );
        http.assert_drained();
    }

    #[tokio::test]
    async fn steam_manual_picker_preserves_type_boundaries_limits_and_errors() {
        let rows = (1..=13)
            .map(|appid| json!({"type":"app","id":appid,"name":format!("Portal {appid}")}))
            .collect::<Vec<_>>();
        let http = Http::fixtures(vec![json_fixture(SEARCH_URL, json!({"items":rows}))]);
        let result = search_steam_matches(&http, &json!("Portal"), &json!(99)).await;
        assert_eq!(result["error"], Value::Null);
        assert_eq!(result["items"].as_array().unwrap().len(), 12);
        assert_eq!(result["items"][0]["steam_appid"], 1);
        assert_eq!(result["items"][11]["steam_appid"], 12);
        http.assert_drained();
        let ten_rows = (1..=10)
            .map(|appid| json!({"type":"app","id":appid,"name":format!("Portal {appid}")}))
            .collect::<Vec<_>>();
        let limits = Http::fixtures(vec![
            json_fixture(SEARCH_URL, json!({"items":ten_rows})),
            json_fixture(
                SEARCH_URL,
                json!({"items":[{"type":"app","id":1,"name":"Portal"}]}),
            ),
        ]);
        assert_eq!(
            search_steam_matches(&limits, &json!("Portal"), &json!(0)).await["items"]
                .as_array()
                .unwrap()
                .len(),
            8
        );
        assert_eq!(
            search_steam_matches(&limits, &json!("Portal"), &json!(-1)).await["items"]
                .as_array()
                .unwrap()
                .len(),
            1
        );
        limits.assert_drained();

        let invalid = Http::fixtures(Vec::new());
        assert_eq!(
            search_steam_matches(&invalid, &json!(true), &json!(8)).await,
            json!({"items":[],"error":null})
        );
        invalid.assert_drained();

        let failure = Http::fixtures(vec![Fixture::failure(SEARCH_URL)]);
        assert_eq!(
            search_steam_matches(&failure, &json!("Portal"), &json!(8)).await,
            json!({"items":[],"error":"steam_search_unavailable"})
        );
        failure.assert_drained();
    }

    #[tokio::test]
    async fn steam_manual_search_filters_rows() {
        let search = Http::fixtures(vec![json_fixture(
            SEARCH_URL,
            json!({"items":[
                {"type":"bundle","id":99,"name":"Portal bundle"},
                {"type":"app","id":true,"name":"Bad bool id"},
                {"type":"app","id":"٤٠٠","name":"Unicode digits"},
                {"type":"app","id":400,"name":"Portal","tiny_image":"https://["},
                {"type":"app","id":"400","name":"Duplicate"},
                {"type":"app","id":401,"name":""}
            ]}),
        )]);
        assert_eq!(
            search_steam_matches(&search, &json!("Portal"), &json!(1)).await,
            json!({"items":[{"steam_appid":400,"title":"Portal","cover_url":null}],"error":null})
        );
        search.assert_drained();
    }

    #[tokio::test]
    async fn automatic_matching_scores_local_store_names_before_english() {
        let persona = "ペルソナ５ ザ・ロイヤル";
        for (title, language, name, expected) in [
            ("ペルソナ5 ザ・ロイヤル", "japanese", persona, 1687950),
            ("ペルソナ５ ザ・ロイヤル", "japanese", persona, 1687950),
            ("ペルソナ5ザ・ロイヤル", "japanese", persona, 1687950),
            ("黑神话：悟空", "schinese", "黑神话：悟空", 2358720),
            ("데이브 더 다이버", "koreana", "데이브 더 다이버", 1868140),
            (
                "Ведьмак 3: Дикая Охота",
                "russian",
                "Ведьмак 3: Дикая Охота — Обновлённое издание",
                292030,
            ),
            (
                "Ведьмак3: Дикая Охота",
                "russian",
                "Ведьмак 3: Дикая Охота – Обновлённое издание",
                292030,
            ),
            ("巫师3：狂猎", "schinese", "巫师3：狂猎 — 重制版", 292030),
            ("Die Siedler: Neue Allianzen", "german", "Die Siedler: Neue Allianzen", 2750080),
        ] {
            let http = Http::fixtures(vec![search_fixture(
                title,
                language,
                "US",
                json!([{"id":1,"name":format!("{title} Demo")},{"id":expected,"name":name}]),
            )]);
            assert_eq!(
                resolve_steam_appid_for_title(&http, title, None, language, Some("JP")).await.0,
                Some(expected),
                "{title}"
            );
            http.assert_drained();
        }
    }

    #[tokio::test]
    async fn automatic_matching_rejects_local_spin_offs_and_dlc() {
        // US storesearch results for Minecraft, reduced to IDs and names in Steam's order.
        for (title, language, items) in [
            ("Minecraft", "german", json!([
                {"id":1912410,"name":"Minecraft Dungeons II"},
                {"id":1672970,"name":"Minecraft Dungeons"},
                {"id":1928870,"name":"Minecraft Legends"},
                {"id":1672985,"name":"Minecraft Dungeons: Hallende Leere"},
                {"id":1672980,"name":"Minecraft Dungeons: Der Dschungel erwacht"},
                {"id":1672981,"name":"Minecraft Dungeons: Schleichender Winter"},
                {"id":3565190,"name":"Sonic Racing: CrossWorlds – Minecraft-Pack"},
                {"id":1672986,"name":"Minecraft Dungeons Hero DLC"},
                {"id":1672982,"name":"Minecraft Dungeons: Heulende Gipfel"},
                {"id":1672984,"name":"Minecraft Dungeons: Versteckte Tiefen"}
            ])),
            ("我的世界", "schinese", json!([
                {"id":1672985,"name":"《我的世界：地下城》：回荡虚空"},
                {"id":1672983,"name":"《我的世界：地下城》：下界烈焰"},
                {"id":1672980,"name":"《我的世界：地下城》：丛林觉醒"},
                {"id":1672981,"name":"《我的世界：地下城》：惊悚寒冬"},
                {"id":1672982,"name":"《我的世界：地下城》：怒号山峰"},
                {"id":1672984,"name":"《我的世界：地下城》：水下深渊"},
                {"id":1776550,"name":"《我的世界：地下城》：多云攀登冒险通行证"},
                {"id":1979530,"name":"《我的世界：地下城》：动物制造冒险通行证"},
                {"id":1850660,"name":"《我的世界：地下城》：发光之夜冒险通行证"}
            ])),
        ] {
            let http = Http::fixtures(vec![
                search_fixture(title, language, "US", items),
                search_fixture(title, "english", "US", json!([])),
            ]);
            assert_eq!(
                resolve_steam_appid_for_title(&http, title, None, language, None).await.0,
                None,
                "{title}"
            );
            http.assert_drained();
        }
    }

    #[test]
    fn local_similarity_requires_distinctive_query_tokens() {
        let title = "Die Siedler: Neue Allianzen";
        let payload = json!({"items":[{"id":1,"name":"Die Siedler: Neue Allianz"}]});
        assert_eq!(
            best_steam_appid(&payload, title, &matching::normalise_local_title(title), true),
            None
        );
    }

    #[tokio::test]
    async fn digit_only_titles_skip_only_the_local_search() {
        let title = "2048";
        let http = Http::fixtures(vec![search_fixture(
            title, "english", "US", json!([{"id":123,"name":title}]),
        )]);
        assert_eq!(
            resolve_steam_appid_for_title(&http, title, None, "japanese", None).await.0,
            Some(123)
        );
        http.assert_drained();
    }

    #[tokio::test]
    async fn automatic_matching_rejects_digit_collisions() {
        let http = Http::fixtures(vec![
            search_fixture("３", "english", "US", json!([])),
            search_fixture("3", "english", "US", json!([])),
            search_fixture("仙剑奇侠传3", "schinese", "US", json!([
                {"id":292030,"name":"巫师3：狂猎 — 重制版"},
                {"id":5006530,"name":"巫师3: 狂猎 — 旧时曲"}
            ])),
            json_fixture(SEARCH_URL, json!({"items":[{"id":400,"name":"Portal"}]})),
        ]);
        for title in ["３", "3", "仙剑奇侠传3"] {
            assert_eq!(
                resolve_steam_appid_for_title(&http, title, None, "schinese", None).await,
                (None, String::new())
            );
        }
        // Leave a different request queued to detect any unwanted English fallback.
        assert_eq!(
            resolve_steam_appid_for_title(&http, "Portal", None, "english", None).await.0,
            Some(400)
        );
        http.assert_drained();
    }

    #[tokio::test]
    async fn automatic_matching_falls_back_to_english_without_duplicate_searches() {
        let title = "Persona 5 Royal";
        let english = || search_fixture(title, "english", "US", json!([{"id":1687950,"name":title}]));
        let http = Http::fixtures(vec![
            search_fixture(title, "japanese", "US", json!([{"id":1687950,"name":"ペルソナ５ ザ・ロイヤル"}])),
            english(),
            search_fixture(title, "english", "US", json!([])),
            english(),
        ]);
        assert_eq!(
            resolve_steam_appid_for_title(&http, title, None, "japanese", None).await,
            (Some(1687950), "https://store.steampowered.com/app/1687950/".to_owned())
        );
        assert_eq!(
            resolve_steam_appid_for_title(&http, title, None, "english", Some("US")).await.0,
            None
        );
        assert_eq!(
            resolve_steam_appid_for_title(&http, title, None, "unknown", None).await.0,
            Some(1687950)
        );
        http.assert_drained();
    }

    #[tokio::test]
    async fn automatic_matching_repeats_both_searches_in_the_account_store_after_us_misses() {
        let title = "BIOHAZARD RE:2 Z Version";
        let http = Http::fixtures(vec![
            search_fixture(title, "japanese", "US", json!([])),
            search_fixture(title, "english", "US", json!([])),
            search_fixture(title, "japanese", "JP", json!([])),
            search_fixture(title, "english", "JP", json!([{"id":895950,"name":title}])),
        ]);
        assert_eq!(
            resolve_steam_appid_for_title(&http, title, None, "japanese", Some("JP")).await.0,
            Some(895950)
        );
        http.assert_drained();
    }

    #[tokio::test]
    async fn steam_automatic_matching_skips_a_single_word_left_from_a_non_latin_title() {
        // The resolver swallows request errors, so a skipped title must leave this fixture for Portal.
        let http = Http::fixtures(vec![json_fixture(
            SEARCH_URL,
            json!({"items":[{"id":400,"name":"Portal"}]}),
        )]);
        for title in ["异度神剑X 终极版", "麦动 Deck"] {
            assert_eq!(
                resolve_steam_appid_for_title(&http, title, None, "english", None).await,
                (None, String::new())
            );
        }
        assert_eq!(
            resolve_steam_appid_for_title(&http, "Portal", None, "english", None).await.0,
            Some(400)
        );
        http.assert_drained();
    }

    #[tokio::test]
    async fn steam_automatic_matching_uses_distinctive_tokens_variants_rank_and_pinned_ids() {
        let http = Http::fixtures(vec![json_fixture(
            "https://store.steampowered.com/api/storesearch/?term=Warhammer+40%2C000%3A+Space+Marine&l=english&cc=US",
            json!({"items":[
                {"id":55410,"name":"Warhammer 40,000: Space Marine Demo"},
                {"id":55150,"name":"Warhammer 40,000: Space Marine - Anniversary Edition"},
                {"id":2183900,"name":"Warhammer 40,000: Space Marine 2"},
                {"id":3212020,"name":"Warhammer 40,000: Space Marine 2 - Original Soundtrack"}
            ]}),
        )]);
        assert_eq!(
            resolve_steam_appid_for_title(&http, "Warhammer 40,000: Space Marine", None, "english", None).await,
            (
                Some(55150),
                "https://store.steampowered.com/app/55150/".to_owned()
            )
        );
        http.assert_drained();

        let pinned = Http::fixtures(Vec::new());
        assert_eq!(
            resolve_steam_appid_for_title(
                &pinned,
                "Different title",
                Some(&json!({"steam_store_url":"https://store.steampowered.com/app/10/","source_url":"https://store.steampowered.com/app/999/"})),
                "japanese",
                Some("JP"),
            )
            .await,
            (Some(999), "https://store.steampowered.com/app/999/".to_owned())
        );
        assert_eq!(
            resolve_steam_appid_for_title(
                &pinned,
                "Different title",
                Some(&json!({"id":"http://store.steampowered.com/app/123/news"})),
                "english",
                None,
            )
            .await,
            (
                Some(123),
                "https://store.steampowered.com/app/123/".to_owned()
            )
        );
        pinned.assert_drained();

        let wrong_tokens = Http::fixtures(vec![json_fixture(
            "https://store.steampowered.com/api/storesearch/?term=Assassin%27s+Creed+Valhalla&l=english&cc=US",
            json!({"items":[{"id":15100,"name":"Assassin's Creed: Director's Cut Edition"}]}),
        )]);
        assert_eq!(
            resolve_steam_appid_for_title(&wrong_tokens, "Assassin's Creed Valhalla", None, "english", None).await,
            (None, String::new())
        );
        wrong_tokens.assert_drained();
    }

    #[tokio::test]
    async fn steam_automatic_matching_retries_and_ignores_candidates_after_twelve() {
        let url =
            "https://store.steampowered.com/api/storesearch/?term=Wobbly+Life&l=english&cc=US";
        let retry = Http::fixtures(vec![
            Fixture::failure(url),
            json_fixture(url, json!({"items":[{"id":1211020,"name":"Wobbly Life"}]})),
        ]);
        assert_eq!(
            resolve_steam_appid_for_title(&retry, "Wobbly Life", None, "english", None).await,
            (
                Some(1211020),
                "https://store.steampowered.com/app/1211020/".to_owned()
            )
        );
        retry.assert_drained();
        let exhausted = Http::fixtures(vec![
            Fixture::failure(url),
            Fixture::failure(url),
            Fixture::failure(url),
        ]);
        assert_eq!(
            resolve_steam_appid_for_title(&exhausted, "Wobbly Life", None, "english", None).await,
            (None, String::new())
        );
        exhausted.assert_drained();

        let mut items = (0..12)
            .map(|index| json!({"id":1000+index,"name":format!("Unrelated {index}")}))
            .collect::<Vec<_>>();
        items.push(json!({"id":777,"name":"Portal"}));
        let beyond_limit = Http::fixtures(vec![json_fixture(SEARCH_URL, json!({"items":items}))]);
        assert_eq!(
            resolve_steam_appid_for_title(&beyond_limit, "Portal", None, "english", None).await,
            (None, String::new())
        );
        beyond_limit.assert_drained();
    }

    #[tokio::test]
    async fn steam_compatibility_distinguishes_available_unavailable_and_failed() {
        let url = "https://store.steampowered.com/saleaction/ajaxgetdeckappcompatibilityreport?nAppID=123&l=english";
        let http = Http::fixtures(vec![
            json_fixture(url, json!({"success":1,"results":{"resolved_category":3}})),
            json_fixture(
                url,
                json!({"success":1,"results":{"resolved_category":"0_3"}}),
            ),
            json_fixture(
                url,
                json!({"success":1,"results":{"resolved_category":"３"}}),
            ),
            json_fixture(
                url,
                json!({"success":1,"results":{"resolved_category":null}}),
            ),
            json_fixture(url, json!({"success":1,"results":{"resolved_category":7}})),
            json_fixture(url, json!({"success":1,"results":{}})),
            json_fixture(url, json!({"success":1,"results":[]})),
            Fixture::failure(url),
        ]);
        let available = DeckCompatibilityLookup {
            status: DeckCompatibilityStatus::Available,
            category: Some(3),
            steamos_category: None,
            machine_category: None,
            frame_category: None,
        };
        let unavailable =
            DeckCompatibilityLookup::without_categories(DeckCompatibilityStatus::Unavailable);
        let failed = DeckCompatibilityLookup::without_categories(DeckCompatibilityStatus::Failed);
        for _ in 0..3 {
            assert_eq!(steam_deck_compat_lookup_for_appid(&http, 123).await, available);
        }
        for status in [unavailable, unavailable, failed, unavailable, failed] {
            assert_eq!(steam_deck_compat_lookup_for_appid(&http, 123).await, status);
        }
        assert_eq!(steam_deck_compat_lookup_for_appid(&http, 0).await, failed);
        http.assert_drained();
    }

    #[tokio::test]
    async fn steam_compatibility_reports_every_platform_category() {
        let url = "https://store.steampowered.com/saleaction/ajaxgetdeckappcompatibilityreport?nAppID=1942280&l=english";
        let payload = json!({"success":1,"results":{"resolved_category":3,
            "steamos_resolved_category":2,"machine_resolved_category":3,"frame_resolved_category":3}});
        let http = Http::fixtures(vec![json_fixture(url, payload), json_fixture(url, json!({"success":1,"results":{"resolved_category":3,"steamos_resolved_category":3,"machine_resolved_category":4,"frame_resolved_category":2}}))]);
        assert_eq!(
            steam_deck_compat_lookup_for_appid(&http, 1942280).await,
            DeckCompatibilityLookup {
                status: DeckCompatibilityStatus::Available,
                category: Some(3),
                steamos_category: Some(2),
                machine_category: Some(3),
                frame_category: Some(3),
            }
        );
        // SteamOS has no level 3 and no platform goes past 3: out-of-range values are dropped.
        assert_eq!(
            steam_deck_compat_lookup_for_appid(&http, 1942280).await,
            DeckCompatibilityLookup {
                status: DeckCompatibilityStatus::Available,
                category: Some(3),
                steamos_category: None,
                machine_category: None,
                frame_category: Some(2),
            }
        );
        http.assert_drained();
    }

    #[tokio::test]
    async fn steam_compatibility_keeps_device_categories_without_a_valid_deck_category() {
        let url = "https://store.steampowered.com/saleaction/ajaxgetdeckappcompatibilityreport?nAppID=123&l=english";
        let http = Http::fixtures(vec![
            json_fixture(url, json!({"success":1,"results":{
                "steamos_resolved_category":2,"machine_resolved_category":3,"frame_resolved_category":3}})),
            json_fixture(url, json!({"success":1,"results":{
                "resolved_category":null,"machine_resolved_category":2,"frame_resolved_category":1}})),
            json_fixture(url, json!({"success":1,"results":{
                "resolved_category":"bad","steamos_resolved_category":1,
                "machine_resolved_category":null,"frame_resolved_category":7}})),
            json_fixture(url, json!({"success":1,"results":{
                "resolved_category":4,"steamos_resolved_category":3,
                "machine_resolved_category":null,"frame_resolved_category":"bad"}})),
            json_fixture(url, json!({"success":1,"results":{
                "steamos_resolved_category":3,"machine_resolved_category":null,"frame_resolved_category":"bad"}})),
            json_fixture(url, json!({"success":1,"results":{
                "resolved_category":null,"steamos_resolved_category":3}})),
            json_fixture(url, json!({"success":1,"results":{
                "resolved_category":"bad","machine_resolved_category":4}})),
        ]);
        let available = |category: Option<i64>,
                         steamos_category: Option<i64>,
                         machine_category: Option<i64>,
                         frame_category: Option<i64>| DeckCompatibilityLookup {
            status: DeckCompatibilityStatus::Available,
            category,
            steamos_category,
            machine_category,
            frame_category,
        };
        assert_eq!(
            steam_deck_compat_lookup_for_appid(&http, 123).await,
            available(None, Some(2), Some(3), Some(3))
        );
        assert_eq!(
            steam_deck_compat_lookup_for_appid(&http, 123).await,
            available(None, None, Some(2), Some(1))
        );
        // Malformed deck and invalid/null device values never fabricate categories.
        assert_eq!(
            steam_deck_compat_lookup_for_appid(&http, 123).await,
            available(None, Some(1), None, None)
        );
        for status in [
            DeckCompatibilityStatus::Unavailable,
            DeckCompatibilityStatus::Failed,
            DeckCompatibilityStatus::Unavailable,
            DeckCompatibilityStatus::Failed,
        ] {
            assert_eq!(
                steam_deck_compat_lookup_for_appid(&http, 123).await,
                DeckCompatibilityLookup::without_categories(status)
            );
        }
        http.assert_drained();
    }

    #[tokio::test]
    async fn steam_compatibility_rejects_non_integral_device_categories() {
        let url = "https://store.steampowered.com/saleaction/ajaxgetdeckappcompatibilityreport?nAppID=123&l=english";
        let http = Http::fixtures(vec![
            json_fixture(url, json!({"success":1,"results":{"frame_resolved_category":3.9}})),
            json_fixture(url, json!({"success":1,"results":{"machine_resolved_category":true}})),
            json_fixture(url, json!({"success":1,"results":{"resolved_category":3.9}})),
            json_fixture(url, json!({"success":1,"results":{"resolved_category":3.9,"steamos_resolved_category":2}})),
        ]);
        let failed = DeckCompatibilityLookup::without_categories(DeckCompatibilityStatus::Failed);
        for _ in 0..3 {
            assert_eq!(steam_deck_compat_lookup_for_appid(&http, 123).await, failed);
        }
        assert_eq!(
            steam_deck_compat_lookup_for_appid(&http, 123).await,
            DeckCompatibilityLookup {
                status: DeckCompatibilityStatus::Available,
                category: None,
                steamos_category: Some(2),
                machine_category: None,
                frame_category: None,
            }
        );
        http.assert_drained();
    }

    #[tokio::test]
    async fn steam_partner_events_keep_supported_types_localized_titles_and_images() {
        let supported = [10, 11, 16, 21, 26, 29, 30, 31, 33]
            .into_iter()
            .enumerate()
            .map(|(index, event_type)| json!({
                "gid":format!("event-{index}"),"event_type":event_type,"event_name":format!("Event {index}"),
                "rtime_created":1700000000+index,"jsondata":"{\"localized_title_image\":{\"english\":\"poster.jpg\"}}",
                "announcement_body":{"gid":format!("announcement-{index}"),"headline":format!("Headline {index}"),"body":"Release update"}
            }))
            .collect::<Vec<_>>();
        let events = Http::fixtures(vec![json_fixture(
            EVENTS_URL,
            json!({"events": [
                {"gid":"ignored","event_type":20,"event_name":"Game discount"},
                {"gid":"ignored-too","event_type":34,"event_name":"Cross promotion"},
                {"gid":"localized","event_type":28,"jsondata":"{}","announcement_body":{
                    "gid":"240543238432227890","headline":"Localized title","body":"[img]{STEAM_CLAN_IMAGE}/12345/roadmap.jpg[/img]",
                    "clanid":"12345","voteupcount":97,"votedowncount":6
                },"clanid":"67890"},
                supported[0].clone(),supported[1].clone(),supported[2].clone(),supported[3].clone(),
                supported[4].clone(),supported[5].clone(),supported[6].clone(),supported[7].clone(),supported[8].clone()
            ]}),
        )]);
        let news = steam_partner_events_for_appid(&events, 400, 10, "english").await;
        assert_eq!(news.newest_event.as_deref(), Some("ignored"));
        let rows = news.rows;
        assert_eq!(rows.len(), 10);
        assert_eq!(rows[0]["title"], "Localized title");
        assert_eq!(
            rows[0]["image"],
            "https://clan.cloudflare.steamstatic.com/images/12345/roadmap.jpg"
        );
        assert_eq!(rows[0]["clan_account_id"], 12345);
        assert_eq!(rows[0]["upvotes"], 97);
        assert_eq!(rows[0]["downvotes"], 6);
        assert_eq!(rows[1]["event_type"], 10);
        assert_eq!(rows.last().unwrap()["event_type"], 33);
        assert!(rows.iter().all(|row| {
            row["url"]
                .as_str()
                .unwrap()
                .contains("steamcommunity.com/games/400/announcements/detail/")
        }));
        events.assert_drained();
    }

    #[tokio::test]
    async fn steam_partner_events_keep_every_type_that_steam_lists() {
        for event_type in 1..=36 {
            let http = Http::fixtures(vec![json_fixture(
                EVENTS_URL,
                json!({"events": [{"gid":"1","event_type":event_type,"event_name":"Post"}]}),
            )]);
            let news = steam_partner_events_for_appid(&http, 400, 10, "english").await;
            let listed = matches!(event_type, 10..=16 | 21..=33 | 35);
            assert_eq!(!news.rows.is_empty(), listed, "type {event_type}");
        }
    }

    #[tokio::test]
    async fn steam_partner_events_without_an_announcement_or_group_get_no_votes() {
        let events = Http::fixtures(vec![json_fixture(
            EVENTS_URL,
            json!({"events": [
                {"gid":"101","event_type":28,"event_name":"Event only","clanid":"12345"},
                {"gid":"102","event_type":28,"event_name":"Zero","announcement_body":{"gid":"0","clanid":"12345"}},
                {"gid":"103","event_type":28,"event_name":"No group","announcement_body":{"gid":"203"}},
            ]}),
        )]);
        let rows = steam_partner_events_for_appid(&events, 400, 10, "english").await.rows;
        assert_eq!(rows.len(), 3);
        assert!(rows.iter().all(|row| row.get("clan_account_id").is_none()));
    }

    #[tokio::test]
    async fn steam_partner_events_request_the_matched_language() {
        let url = "https://store.steampowered.com/events/ajaxgetpartnereventspageable/?appid=400&offset=0&count=30&l=schinese&origin=https%3A%2F%2Fstore.steampowered.com";
        let http = Http::fixtures(vec![json_fixture(
            url,
            json!({"events": [{
                "gid": "event-cn", "event_type": 28, "event_type_name": "大型更新",
                "announcement_body": {
                    "gid": "announcement-cn", "headline": "大型更新",
                    "body": "更新内容", "posttime": 1700000000
                }
            }]}),
        )]);
        let news = steam_partner_events_for_appid(&http, 400, 10, "schinese").await;
        assert_eq!(news.newest_event.as_deref(), Some("event-cn"));
        let rows = news.rows;
        assert_eq!(rows[0]["title"], "大型更新");
        assert_eq!(rows[0]["feedLabel"], "大型更新");
        assert_eq!(rows[0]["body"], "更新内容");
        http.assert_drained();

        // An unknown language must not leak into the Steam query; it falls back to English.
        let fallback = Http::fixtures(vec![json_fixture(EVENTS_URL, event_fixture())]);
        assert_eq!(
            steam_partner_events_for_appid(&fallback, 400, 10, "klingon")
                .await
                .rows
                .len(),
            1
        );
        fallback.assert_drained();
    }

    #[tokio::test]
    async fn steam_news_image_fetch_ignores_non_steam_hosts() {
        let url = "https://steamcommunity.com.attacker.test/games/400/announcements/detail/2";
        let http = Http::fixtures(vec![Fixture::text(
            url,
            "<meta property=\"og:image\" content=\"https://cdn.example.com/image.jpg\">",
        )]);
        assert_eq!(steam_announcement_page_image(&http, url).await, "");
    }

    #[tokio::test]
    async fn steam_news_image_fetch_rejects_credentials_and_non_default_ports() {
        let http = Http::fixtures(vec![]);
        for url in [
            "https://user:pass@steamcommunity.com/games/400/announcements/detail/2",
            "https://steamcommunity.com:8443/games/400/announcements/detail/2",
        ] {
            assert_eq!(steam_announcement_page_image(&http, url).await, "");
        }
        http.assert_drained();
    }


    #[tokio::test]
    async fn steam_news_falls_back_to_news_feed_and_announcement_page_images() {
        let page_url = "https://steamcommunity.com/games/400/announcements/detail/2";
        let page = "<html><head><meta property=\"og:image\" content=\"https://cdn.example.com/page-image.jpg\"></head></html>";
        let http = Http::fixtures(vec![
            json_fixture(EVENTS_URL, json!({"events":[]})),
            json_fixture(
                NEWS_URL,
                json!({"appnews":{"appid":400,"newsitems":[
                    {"gid":"1","title":"<b>Update one</b>","url":"https://store.steampowered.com/news/app/400/view/1","contents":"[img]https://cdn.example.com/body-image.jpg[/img]Patch details","author":"Studio","feedlabel":"Announcements","date":1700000000},
                    {"gid":"2","title":"Update two","url":page_url,"contents":"Article contents","author":"Studio","feedname":"Steam feed","date":1700000100}
                ]}}),
            ),
            Fixture::text(page_url, page),
        ]);
        let news = steam_news_for_appid(&http, 400, "Portal", 6, "english").await.unwrap();
        assert_eq!(news.newest_event, None);
        let rows = news.rows;
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0]["title"], "Update one");
        assert_eq!(rows[0]["event_type"], 28);
        assert_eq!(rows[0]["image"], "https://cdn.example.com/body-image.jpg");
        assert_eq!(rows[0]["summary"], "Patch details");
        assert_eq!(rows[1]["image"], "https://cdn.example.com/page-image.jpg");
        assert_eq!(rows[1]["feedLabel"], "Steam feed");
        assert_eq!(rows[1]["date"], 1700000100);
        http.assert_drained();
    }

    #[tokio::test]
    async fn steam_news_prefers_partner_activity_and_swallows_news_failures() {
        let partner = Http::fixtures(vec![json_fixture(EVENTS_URL, event_fixture())]);
        let news = steam_news_for_appid(&partner, 400, "Example", 6, "english")
            .await
            .unwrap();
        assert_eq!(news.newest_event.as_deref(), Some("ignored-event"));
        let rows = news.rows;
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0]["event_type"], 28);
        assert_eq!(rows[0]["announcement_gid"], "announcement-1");
        partner.assert_drained();

        let failure = Http::fixtures(vec![
            json_fixture(EVENTS_URL, json!({"events":[]})),
            Fixture::failure(NEWS_URL),
        ]);
        let failed = steam_news_for_appid(&failure, 400, "Example", 6, "english")
            .await
            .unwrap();
        assert!(failed.rows.is_empty());
        assert_eq!(failed.newest_event, None);
        failure.assert_drained();
    }

    #[test]
    fn steam_image_text_helpers_decode_entities_and_choose_article_art() {
        let body = "intro [img]https://cdn.example.com/divider.jpg[/img] Roadmap [img]https://cdn.example.com/roadmap.jpg[/img]";
        assert_eq!(
            steam_news_image_candidates(body, 1)
                .first()
                .map(String::as_str),
            Some("https://cdn.example.com/divider.jpg")
        );
        let separated = format!(
            "intro [img]https://cdn.example.com/divider.jpg[/img] {} Roadmap [img]https://cdn.example.com/roadmap.jpg[/img]",
            "middle ".repeat(100)
        );
        assert_eq!(
            steam_news_image_candidates(&separated, 1)
                .first()
                .map(String::as_str),
            Some("https://cdn.example.com/roadmap.jpg")
        );
        let unicode = format!(
            "{} [img]https://cdn.example.com/divider.jpg[/img] {} Roadmap [img]https://cdn.example.com/roadmap.jpg[/img]",
            "é".repeat(300),
            "界".repeat(300)
        );
        assert_eq!(
            steam_news_image_candidates(&unicode, 1),
            vec![
                "https://cdn.example.com/roadmap.jpg".to_owned(),
                "https://cdn.example.com/divider.jpg".to_owned()
            ]
        );
        assert_eq!(
            steam_partner_asset_url("{STEAM_CLAN_IMAGE}/12345/update.jpg[/img]", ""),
            "https://clan.cloudflare.steamstatic.com/images/12345/update.jpg"
        );
        assert_eq!(
            clean_steam_news_text("<p>New &amp; improved</p>"),
            "New & improved"
        );
        assert!(steam_news_raw_body("[img]https://cdn.example.com/x.jpg[/img]").contains("[img]"));
        let localized = json!({
            "clanid":"12345",
            "jsondata":{"localized_title_image":{"english":"poster.jpg"}},
            "announcement_body":{"body":""}
        });
        assert_eq!(
            steam_localized_value(&json!({"english":"", "en":" poster.jpg "})),
            "poster.jpg"
        );
        assert_eq!(
            steam_partner_event_images(&localized, 400),
            vec!["https://clan.cloudflare.steamstatic.com/images/12345/poster.jpg"]
        );
    }
}
