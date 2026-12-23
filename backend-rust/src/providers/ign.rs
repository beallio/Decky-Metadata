use crate::{
    http::{Http, Redirects},
    matching::{self, casefold},
};
use regex::Regex;
use reqwest::Method;
use serde_json::{Value, json};
use std::{
    collections::{HashMap, HashSet},
    sync::LazyLock,
    time::Duration,
};
use unicode_normalization::{char::is_combining_mark, UnicodeNormalization};

pub const IGN_GRAPHQL_URL: &str = "https://mollusk.apis.ign.com/graphql";
pub const IGN_BASE_URL: &str = "https://www.ign.com";
pub const IGN_GRAPHQL_MAX_BYTES: usize = 2 * 1024 * 1024;
pub const IGN_GRAPHQL_ERROR_MAX_BYTES: usize = 8 * 1024;
pub const TRAILER_LISTING_MAX_ITEMS: usize = 24;
pub const TRAILER_VIDEO_MAX_ASSETS: usize = 8;

static RX_SLUG_REMOVE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"\b(the|game of the year|goty|deluxe|ultimate|complete|edition|remastered|remaster)\b",
    )
    .expect("fixed IGN slug-removal regex")
});
static RX_SLUG_WORDS: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"[a-z0-9]+").expect("fixed IGN slug-word regex"));
static RX_IGN_GAME_ID: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\A[A-Za-z0-9:._-]{1,256}\z").expect("fixed IGN game-id regex"));
static RX_IGN_SLUG: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\A[a-z0-9][a-z0-9-]{0,119}\z").expect("fixed IGN slug regex"));
static RX_IGN_ID: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\A[A-Za-z0-9_-]{1,128}\z").expect("fixed IGN video-id regex"));
static RX_IGN_VIDEO_PATH: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"\A/videos/[A-Za-z0-9_-]+\z").expect("fixed IGN video-path regex")
});
static RX_IGN_ASSET_HOST: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)\Aassets(?:[0-9]+)?\.ign\.com\z").expect("fixed IGN asset-host regex")
});
static RX_CONSOLE_SUFFIX: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"\s*(?:\[[^\]]+\]|\([^)]+\))\s*$").expect("fixed IGN console-suffix regex")
});
static RX_TRAILING_IGN: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)\s*(?:[-|:]\s*)?IGN$").expect("fixed IGN trailer-name suffix regex")
});
static RX_ASCII_TITLE_WORDS: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"[a-z0-9]+").expect("fixed IGN title-token regex"));
static RX_MMO_WORD: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\bmmo\b").expect("fixed IGN MMO-boundary regex"));

const STORE_CATEGORY: &[(&str, i64)] = &[
    ("multiplayer", 1),
    ("single_player", 2),
    ("co_op", 9),
    ("mmo", 20),
    ("achievements", 22),
    ("split_screen", 24),
    ("full_controller", 28),
    ("online_multiplayer", 36),
    ("local_multiplayer", 37),
    ("online_co_op", 38),
    ("local_co_op", 39),
];
const TRAILER_ALLOWED_TITLE_WORDS: &[&str] = &[
    "ign",
    "official",
    "launch",
    "story",
    "gameplay",
    "reveal",
    "teaser",
    "cinematic",
    "announcement",
    "debut",
    "trailer",
    "red",
    "band",
    "extended",
    "final",
    "new",
    "first",
    "look",
    "world",
    "premiere",
    "video",
    "hd",
    "4k",
    "for",
    "the",
];
const TRAILER_REJECT_TITLE_WORDS: &[&str] = &[
    "analysis",
    "behind",
    "breakdown",
    "commercial",
    "developer",
    "documentary",
    "dlc",
    "edition",
    "expansion",
    "feature",
    "guide",
    "interview",
    "lore",
    "making",
    "news",
    "patch",
    "pinball",
    "playstation",
    "plus",
    "podcast",
    "promo",
    "promotional",
    "recap",
    "remaster",
    "remastered",
    "review",
    "roundtable",
    "scenes",
    "stream",
    "update",
    "walkthrough",
    "movie",
    "film",
    "machine",
    "booster",
    "pass",
    "holiday",
    "holidays",
    "collection",
    "and",
    "ii",
    "iii",
    "iv",
];

const EVENT_YEAR_PREVIOUS_WORDS: &[&str] = &[
    "e3",
    "direct",
    "play",
    "fest",
    "gamescom",
    "showcase",
    "awards",
    "january",
    "february",
    "march",
    "april",
    "may",
    "june",
    "july",
    "august",
    "september",
    "october",
    "november",
    "december",
    "jan",
    "feb",
    "mar",
    "apr",
    "jun",
    "jul",
    "aug",
    "sep",
    "sept",
    "oct",
    "nov",
    "dec",
];

fn truthy_string(value: &Value) -> String {
    if matching::py_truthy(value) {
        matching::py_string(value)
    } else {
        String::new()
    }
}

fn truthy<'a>(value: &'a Value, fallback: &'a Value) -> &'a Value {
    if matching::py_truthy(value) {
        value
    } else {
        fallback
    }
}

fn array(value: &Value) -> &[Value] {
    value.as_array().map(Vec::as_slice).unwrap_or(&[])
}

/// Make an IGN game URL using the same relative-value conventions as the provider.
pub fn absolute_ign_url(value: Option<&str>) -> String {
    let Some(value) = value.filter(|value| !value.is_empty()) else {
        return String::new();
    };
    if value.starts_with("http") {
        value.to_owned()
    } else if value.starts_with('/') {
        format!("{IGN_BASE_URL}{value}")
    } else {
        format!("{IGN_BASE_URL}/games/{value}")
    }
}

/// Extract a slug from an IGN URL or the provider's relative slug forms.
pub fn slug_from_ign_value(value: &str) -> String {
    let raw = value.trim();
    if raw.is_empty() {
        return String::new();
    }
    if raw.starts_with("http") {
        let Some(parsed) = split_url(raw) else {
            return String::new();
        };
        let parts: Vec<&str> = parsed
            .path
            .split('/')
            .filter(|part| !part.is_empty())
            .collect();
        if parts.len() >= 2 && parts[0] == "games" {
            return parts[1].to_owned();
        }
        return String::new();
    }
    let raw = raw.trim_matches('/');
    if let Some(rest) = raw.strip_prefix("games/") {
        return rest.split('/').next().unwrap_or_default().to_owned();
    }
    raw.split('/').next().unwrap_or_default().to_owned()
}

/// Generate the original IGN slug candidates, including the known Blood Stone alias.
pub fn slug_candidates(title: &str) -> Vec<String> {
    let mut cleaned = matching::clean_game_title(title).to_lowercase();
    for (old, new) in [
        ("&", " and "),
        ("+", " plus "),
        (":", " "),
        ("'", ""),
        ("’", ""),
    ] {
        cleaned = cleaned.replace(old, new);
    }
    cleaned = RX_SLUG_REMOVE.replace_all(&cleaned, " ").into_owned();
    let base = RX_SLUG_WORDS
        .find_iter(&cleaned)
        .map(|word| word.as_str())
        .collect::<Vec<_>>()
        .join("-");
    let mut candidates = Vec::new();
    if base.starts_with("james-bond-blood-stone") {
        candidates.push("james-bond-007-blood-stone".to_owned());
    }
    candidates.push(base.clone());
    if let Some(without_game) = base.strip_suffix("-game") {
        candidates.push(without_game.to_owned());
    }
    let mut seen = HashSet::new();
    candidates.retain(|candidate| !candidate.is_empty() && seen.insert(candidate.clone()));
    candidates
}

fn attributes_to_people(values: &Value) -> Vec<Value> {
    array(values)
        .iter()
        .filter_map(|value| {
            let value = value.as_object()?;
            let name = truthy_string(value.get("name").unwrap_or(&Value::Null));
            let name = name.trim();
            if name.is_empty() {
                return None;
            }
            let slug = truthy_string(value.get("slug").unwrap_or(&Value::Null));
            let slug = slug.trim();
            let url = if slug.is_empty() {
                String::new()
            } else {
                format!("{IGN_BASE_URL}/games/producer/{slug}")
            };
            Some(json!({"name": name, "url": url}))
        })
        .collect()
}

fn attributes_to_names(values: &Value) -> Vec<String> {
    array(values)
        .iter()
        .filter_map(Value::as_object)
        .filter_map(|value| value.get("name"))
        .filter(|name| matching::py_truthy(name))
        .map(matching::py_string)
        .map(|name| name.trim().to_owned())
        .filter(|name| !name.is_empty())
        .collect()
}

/// Return the earliest valid date across every regional release entry.
pub fn first_release_date(regions: &[Value]) -> Option<String> {
    let mut earliest: Option<String> = None;
    for region in regions.iter().filter_map(Value::as_object) {
        let Some(releases) = region.get("releases").and_then(Value::as_array) else {
            continue;
        };
        for date in releases
            .iter()
            .filter_map(Value::as_object)
            .filter_map(|release| release.get("date"))
            .filter_map(matching::normalize_release_date)
        {
            if earliest
                .as_ref()
                .is_none_or(|current| date.as_str() < current.as_str())
            {
                earliest = Some(date);
            }
        }
    }
    earliest
}

/// Collect unique IGN platform slugs (or names when a slug is absent) in source order.
pub fn ign_platforms(game: &Value) -> Vec<String> {
    let mut platforms = Vec::new();
    for region in array(&game["objectRegions"]) {
        for release in array(&region["releases"]) {
            for attribute in array(&release["platformAttributes"]) {
                let Some(attribute) = attribute.as_object() else {
                    continue;
                };
                let source = truthy(
                    attribute.get("slug").unwrap_or(&Value::Null),
                    attribute.get("name").unwrap_or(&Value::Null),
                );
                let platform = truthy_string(source).trim().to_lowercase();
                if !platform.is_empty() && !platforms.contains(&platform) {
                    platforms.push(platform);
                }
            }
        }
    }
    platforms
}

/// Infer Steam store categories from the textual IGN genres/features/descriptions.
pub fn infer_store_categories(text: &str) -> Vec<i64> {
    let haystack = casefold(text);
    let category = |name: &str| {
        STORE_CATEGORY
            .iter()
            .find(|(key, _)| *key == name)
            .unwrap()
            .1
    };
    let mut categories = Vec::new();
    if RX_MMO_WORD.is_match(&haystack) || haystack.contains("massively multiplayer") {
        categories.push(category("mmo"));
    }
    if haystack.contains("multiplayer") || haystack.contains("multi-player") {
        categories.extend([category("multiplayer"), category("online_multiplayer")]);
    }
    if haystack.contains("co-op") || haystack.contains("coop") || haystack.contains("cooperative") {
        categories.extend([category("co_op"), category("online_co_op")]);
    }
    if haystack.contains("split-screen") || haystack.contains("split screen") {
        categories.push(category("split_screen"));
    }
    if haystack.contains("controller") || haystack.contains("steam deck verified") {
        categories.push(category("full_controller"));
    }
    if !categories.contains(&category("multiplayer")) && !categories.contains(&category("mmo")) {
        categories.insert(0, category("single_player"));
    }
    let mut seen = HashSet::new();
    categories.retain(|value| seen.insert(*value));
    categories
}

fn ign_integer(value: &Value) -> Result<i64, String> {
    let number = matching::as_number(value, 0.0);
    if number.is_nan() {
        return Err("cannot convert float NaN to integer".into());
    }
    if number.is_infinite() {
        return Err("cannot convert float infinity to integer".into());
    }
    Ok(number.trunc() as i64)
}

/// Convert published, landscape IGN images to screenshot records.
pub fn ign_images_to_screenshots(game: &Value) -> Result<Vec<Value>, String> {
    let primary_id = truthy_string(&game["primaryImage"]["id"]);
    let mut images = Vec::new();
    for edge in array(&game["images"]["edges"]).iter().take(30) {
        let node = &edge["node"];
        if !node.is_object() {
            continue;
        }
        let url = truthy_string(&node["url"]);
        let url = url.trim();
        if url.is_empty() {
            continue;
        }
        let width = ign_integer(&node["width"])?;
        let height = ign_integer(&node["height"])?;
        if matching::py_truthy(&node["state"])
            && casefold(&matching::py_string(&node["state"])) != "published"
        {
            continue;
        }
        if width != 0 && height != 0 && width < height {
            continue;
        }
        if !primary_id.is_empty()
            && matching::py_string(&node["id"]) == primary_id
            && width <= height
        {
            continue;
        }
        let id = if matching::py_truthy(&node["id"]) {
            matching::py_string(&node["id"])
        } else {
            url.to_owned()
        };
        images.push(json!({
            "id": id,
            "url": matching::https_url(url),
            "caption": matching::clean_html_text(&truthy_string(&node["caption"])),
            "width": width,
            "height": height,
        }));
        if images.len() == 30 {
            break;
        }
    }
    Ok(images)
}

/// Map one IGN GraphQL game object into the provider's metadata shape.
pub fn game_to_metadata(game: &Value) -> Result<Value, String> {
    let metadata = &game["metadata"];
    let names = &metadata["names"];
    let descriptions = &metadata["descriptions"];
    let empty_title = Value::String(String::new());
    let title = truthy(
        names.get("name").unwrap_or(&Value::Null),
        truthy(
            names.get("short").unwrap_or(&Value::Null),
            truthy(game.get("slug").unwrap_or(&Value::Null), &empty_title),
        ),
    );
    let short_desc = matching::description_html_to_text(&truthy_string(&descriptions["short"]));
    let long_desc = matching::description_html_to_text(&truthy_string(&descriptions["long"]));
    let description = if !short_desc.is_empty() {
        &short_desc
    } else {
        &long_desc
    };
    let producers = attributes_to_people(&game["producers"]);
    let publishers = attributes_to_people(&game["publishers"]);
    let genres = attributes_to_names(&game["genres"]);
    let features = attributes_to_names(&game["features"]);
    let rating = matching::rating_to_percent(&game["primaryReview"]["score"])
        .map(Value::from)
        .unwrap_or(Value::Null);
    let release_date = first_release_date(array(&game["objectRegions"]));
    let category_text = [
        matching::py_string(title),
        if !long_desc.is_empty() {
            long_desc.clone()
        } else {
            short_desc.clone()
        },
        genres.join(" "),
        features.join(" "),
    ]
    .join(" ");
    let screenshots = ign_images_to_screenshots(game)?;
    Ok(json!({
        "title": title,
        "id": truthy(game.get("id").unwrap_or(&Value::Null), truthy(game.get("slug").unwrap_or(&Value::Null), &Value::String(matching::py_string(title)))),
        "source": "IGN",
        "source_url": absolute_ign_url(Some(&truthy_string(truthy(game.get("url").unwrap_or(&Value::Null), game.get("slug").unwrap_or(&Value::Null))))),
        "description": description,
        "short_description": description,
        "developers": producers,
        "publishers": publishers,
        "release_date": release_date,
        "rating": rating,
        "store_categories": infer_store_categories(&category_text),
        "genres": genres,
        "features": features,
        "screenshots": screenshots,
        "platforms": ign_platforms(game),
    }))
}

fn search_count(value: &Value) -> Result<i64, String> {
    let value = if matching::py_truthy(value) {
        value
    } else {
        return Ok(8);
    };
    let number = match value {
        Value::Bool(value) => i64::from(*value),
        Value::Number(value) => {
            if let Some(value) = value.as_i64() {
                value
            } else if value.as_u64().is_some() {
                12
            } else if let Some(value) = value.as_f64().filter(|value| value.is_finite()) {
                if value > i64::MAX as f64 {
                    12
                } else if value < i64::MIN as f64 {
                    1
                } else {
                    value.trunc() as i64
                }
            } else {
                return Err("invalid IGN search limit".into());
            }
        }
        Value::String(value) => matching::integer_string(value)
            .map(|number| {
                number.parse::<i64>().unwrap_or_else(|_| {
                    if number.starts_with('-') {
                        i64::MIN
                    } else {
                        i64::MAX
                    }
                })
            })
            .ok_or_else(|| "invalid IGN search limit".to_owned())?,
        _ => return Err("invalid IGN search limit".into()),
    };
    Ok(number.clamp(1, 12))
}

async fn graphql(http: &Http, query: &str, variables: Value) -> Result<Value, String> {
    let response = http
        .request_with_error_limit(
            Method::POST,
            IGN_GRAPHQL_URL,
            &[
                ("Content-Type", "application/json"),
                ("Accept", "application/json"),
                ("Origin", IGN_BASE_URL),
                ("Referer", "https://www.ign.com/"),
                ("User-Agent", "DeckyMetadata/0.1 (+Decky Loader)"),
            ],
            Some(json!({"query": query, "variables": variables})),
            Duration::from_secs(20),
            IGN_GRAPHQL_MAX_BYTES,
            IGN_GRAPHQL_ERROR_MAX_BYTES,
            Redirects::Default,
        )
        .await?;
    if !(200..300).contains(&response.status) {
        return Err(format!(
            "IGN request failed: {} {}",
            response.status,
            response.text()
        ));
    }
    let payload = response.json()?;
    if !payload.is_object() {
        return Err("IGN GraphQL response is not a JSON object".into());
    }
    if matching::py_truthy(&payload["errors"]) {
        return Err(format!(
            "IGN GraphQL error: {}",
            matching::py_string(&payload["errors"])
        ));
    }
    Ok(payload)
}

/// An IGN image as an HTTPS thumbnail the editor may load; anything else is None.
fn ign_thumbnail_url(value: &Value) -> Option<String> {
    let mut url = reqwest::Url::parse(&matching::https_url(&truthy_string(value))).ok()?;
    if url.scheme() != "https" || url.host_str().is_none() {
        return None;
    }
    // IGN's image CDN resizes on request: about 218 KB becomes about 7 KB at width 128.
    url.query_pairs_mut().append_pair("width", "256");
    Some(url.into())
}

async fn search_nodes(
    http: &Http,
    cleaned: &str,
    count: i64,
) -> Result<Vec<Value>, String> {
    let gql = r#"
    query SearchObjectsByName($name: String!, $count: Int!, $type: ObjectType!) {
      searchObjectsByName(name: $name, count: $count, type: $type) {
        edges {
          node {
            id
            slug
            url
            type
            metadata {
              names { name short alt }
              descriptions { short }
            }
            primaryReview { score }
            primaryImage { url }
          }
        }
      }
    }
    "#;
    let payload = graphql(
        http,
        gql,
        json!({"name": cleaned, "count": count, "type": "Game"}),
    )
    .await?;
    let data = match payload.get("data") {
        None => return Ok(Vec::new()),
        Some(data) => data
            .as_object()
            .ok_or_else(|| "IGN GraphQL data is not an object".to_owned())?,
    };
    let search = match data.get("searchObjectsByName") {
        None => return Ok(Vec::new()),
        Some(search) => search
            .as_object()
            .ok_or_else(|| "IGN searchObjectsByName is not an object".to_owned())?,
    };
    let edges = match search.get("edges") {
        None => return Ok(Vec::new()),
        Some(Value::Array(edges)) => edges,
        Some(_) => return Err("IGN search edges is not an array".into()),
    };
    Ok(edges
        .iter()
        .map(|edge| edge["node"].clone())
        .collect())
}

/// Search IGN games and return its raw, mapped search-result envelope.
pub async fn search_metadata(
    http: &Http,
    query: &Value,
    limit: &Value,
) -> Result<Vec<Value>, String> {
    let cleaned = matching::clean_game_title(&truthy_string(query));
    if cleaned.is_empty() {
        return Ok(Vec::new());
    }
    let count = search_count(limit)?;
    let nodes = search_nodes(http, &cleaned, count).await?;
    let mut results = Vec::new();
    for node in &nodes {
        let names = &node["metadata"]["names"];
        let title = truthy(
            names.get("name").unwrap_or(&Value::Null),
            truthy(
                names.get("short").unwrap_or(&Value::Null),
                node.get("slug").unwrap_or(&Value::Null),
            ),
        );
        if !matching::py_truthy(title) {
            continue;
        }
        results.push(json!({
            "id": node.get("id").cloned().unwrap_or(Value::Null),
            "slug": node.get("slug").cloned().unwrap_or(Value::Null),
            "url": absolute_ign_url(Some(&truthy_string(truthy(node.get("url").unwrap_or(&Value::Null), node.get("slug").unwrap_or(&Value::Null))))),
            "title": title,
            "description": matching::description_html_to_text(&truthy_string(&node["metadata"]["descriptions"]["short"])),
            "rating": matching::rating_to_percent(&node["primaryReview"]["score"]).map(Value::from).unwrap_or(Value::Null),
            "cover_url": ign_thumbnail_url(&node["primaryImage"]["url"]),
        }));
    }
    Ok(results)
}

/// Fetch complete IGN metadata from a slug or IGN game URL; parent code sanitizes the result.
pub async fn fetch_metadata(http: &Http, slug_or_url: &str) -> Result<Option<Value>, String> {
    let slug = slug_from_ign_value(slug_or_url);
    if slug.is_empty() {
        return Ok(None);
    }
    let variables = json!({"slug": slug, "objectType": "Game", "state": "Published"});
    let gql = r#"
    query ObjectSelectByTypeAndSlug($objectType: ObjectType!, $slug: String!, $state: State) {
      objectSelectByTypeAndSlug(type: $objectType, slug: $slug, state: $state) {
        id
        slug
        url
        type
        metadata {
          names { name short alt }
          descriptions { short long }
        }
        producers { name slug }
        publishers { name slug }
        genres { name slug }
        features { name slug }
        primaryImage { id url caption state height width }
        images {
          edges {
            node { id url caption state height width }
          }
        }
        primaryReview { score scoreText scoreSummary }
        objectRegions {
          region
          releases {
            date
            platformAttributes { name slug }
          }
        }
      }
    }
    "#;
    let payload = graphql(http, gql, variables).await?;
    let game = &payload["data"]["objectSelectByTypeAndSlug"];
    match game.as_object() {
        Some(_) => Ok(Some(game_to_metadata(game)?)),
        None => Ok(None),
    }
}

/// Fetch a game's page and validate its identity before using any trailer listings.
pub async fn auto_fetch_metadata(http: &Http, title: &str) -> Result<Option<Value>, String> {
    let cleaned = matching::clean_game_title(title);
    if cleaned.is_empty() || matching::auto_match_title_ambiguous(&cleaned) {
        return Ok(None);
    }
    let mut fallback = None;
    for slug in slug_candidates(&cleaned) {
        if http.cancel.is_cancelled() {
            return Err("backend stopping".into());
        }
        let metadata = match fetch_metadata(http, &slug).await {
            Ok(metadata) => metadata,
            Err(_) => continue,
        };
        if let Some(metadata) = consider_metadata(&cleaned, metadata, &mut fallback) {
            return Ok(Some(metadata));
        }
    }
    let results = search_metadata(http, &Value::String(cleaned.clone()), &json!(5)).await?;
    let mut ranked = results;
    ranked.sort_by_key(|candidate| {
        matching::console_title_suffix(candidate.get("title").and_then(Value::as_str).unwrap_or(""))
            .is_some()
    });
    for candidate in ranked.iter().take(4) {
        if http.cancel.is_cancelled() {
            return Err("backend stopping".into());
        }
        let slug = truthy(
            candidate.get("slug").unwrap_or(&Value::Null),
            candidate.get("url").unwrap_or(&Value::Null),
        );
        let slug = truthy_string(slug);
        let metadata = match fetch_metadata(http, &slug).await {
            Ok(metadata) => metadata,
            Err(_) => continue,
        };
        if let Some(metadata) = consider_metadata(&cleaned, metadata, &mut fallback) {
            return Ok(Some(metadata));
        }
    }
    Ok(fallback)
}

fn consider_metadata(
    query: &str,
    metadata: Option<Value>,
    fallback: &mut Option<Value>,
) -> Option<Value> {
    let metadata = metadata?;
    let candidate_title = matching::clean_game_title(metadata["title"].as_str().unwrap_or(""));
    if !matching::ign_title_acceptable(query, &candidate_title) {
        return None;
    }
    let platforms = metadata["platforms"].as_array();
    let has_pc = platforms
        .map(|platforms| {
            let platforms = platforms
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_owned)
                .collect::<Vec<_>>();
            matching::has_pc_platform(&platforms)
        })
        .unwrap_or(false);
    if platforms.is_none_or(Vec::is_empty) || has_pc {
        return Some(metadata);
    }
    if fallback.is_none() {
        *fallback = Some(metadata);
    }
    None
}

#[derive(Clone, Debug)]
struct ParsedUrl<'a> {
    scheme: Option<&'a str>,
    authority: Option<&'a str>,
    path: &'a str,
    query: Option<&'a str>,
    fragment: Option<&'a str>,
}

fn split_url(value: &str) -> Option<ParsedUrl<'_>> {
    let (without_fragment, fragment) = match value.split_once('#') {
        Some((before, after)) => (before, Some(after)),
        None => (value, None),
    };
    let (before_query, query) = match without_fragment.split_once('?') {
        Some((before, after)) => (before, Some(after)),
        None => (without_fragment, None),
    };
    if let Some((scheme, rest)) = before_query.split_once("://") {
        if scheme.is_empty()
            || !scheme.as_bytes()[0].is_ascii_alphabetic()
            || !scheme.as_bytes()[1..]
                .iter()
                .all(|byte| byte.is_ascii_alphanumeric() || matches!(*byte, b'+' | b'.' | b'-'))
        {
            return None;
        }
        let authority_end = rest.find('/').unwrap_or(rest.len());
        let authority = &rest[..authority_end];
        let path = &rest[authority_end..];
        Some(ParsedUrl {
            scheme: Some(scheme),
            authority: Some(authority),
            path,
            query,
            fragment,
        })
    } else if let Some((scheme, path)) = before_query.split_once(':') {
        if scheme.is_empty()
            || !scheme.as_bytes()[0].is_ascii_alphabetic()
            || !scheme.as_bytes()[1..]
                .iter()
                .all(|byte| byte.is_ascii_alphanumeric() || matches!(*byte, b'+' | b'.' | b'-'))
        {
            return Some(ParsedUrl {
                scheme: None,
                authority: None,
                path: before_query,
                query,
                fragment,
            });
        }
        Some(ParsedUrl {
            scheme: Some(scheme),
            authority: None,
            path,
            query,
            fragment,
        })
    } else {
        Some(ParsedUrl {
            scheme: None,
            authority: None,
            path: before_query,
            query,
            fragment,
        })
    }
}

fn canonical_origin(authority: &str, host: &str) -> bool {
    if authority.contains('@') || authority.is_empty() {
        return false;
    }
    let (authority_host, port) = match authority.rsplit_once(':') {
        Some((host, port)) if !host.contains(':') => (host, Some(port)),
        Some(_) => return false,
        None => (authority, None),
    };
    authority_host.eq_ignore_ascii_case(host)
        && match port {
            None | Some("") => true,
            Some(port) => port.parse::<u16>().is_ok_and(|port| port == 443),
        }
}

/// Return whether a URL uses IGN's canonical HTTPS web origin, without normalizing paths.
pub fn is_ign_page_url(value: &str) -> bool {
    let Some(parsed) = split_url(value) else {
        return false;
    };
    parsed
        .scheme
        .is_some_and(|scheme| scheme.eq_ignore_ascii_case("https"))
        && parsed
            .authority
            .is_some_and(|authority| canonical_origin(authority, "www.ign.com"))
}

fn percent_decode(value: &str) -> String {
    let bytes = value.as_bytes();
    let mut decoded = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] == b'%' && index + 2 < bytes.len() {
            if let (Some(high), Some(low)) = (hex(bytes[index + 1]), hex(bytes[index + 2])) {
                decoded.push(high * 16 + low);
                index += 3;
                continue;
            }
        }
        decoded.push(bytes[index]);
        index += 1;
    }
    String::from_utf8_lossy(&decoded).into_owned()
}

fn hex(value: u8) -> Option<u8> {
    match value {
        b'0'..=b'9' => Some(value - b'0'),
        b'a'..=b'f' => Some(value - b'a' + 10),
        b'A'..=b'F' => Some(value - b'A' + 10),
        _ => None,
    }
}

/// Return a validated canonical game slug from a relative slug or IGN game URL.
pub fn canonical_game_slug(value: Option<&str>) -> String {
    let raw = value.unwrap_or_default().trim();
    if raw.is_empty() {
        return String::new();
    }
    let slug = if raw.contains("://") || raw.starts_with("//") {
        if !is_ign_page_url(raw) {
            return String::new();
        }
        let Some(parsed) = split_url(raw) else {
            return String::new();
        };
        if parsed.query.is_some_and(|query| !query.is_empty())
            || parsed.fragment.is_some_and(|fragment| !fragment.is_empty())
        {
            return String::new();
        }
        let Some(slug) = parsed.path.strip_prefix("/games/") else {
            return String::new();
        };
        let slug = slug.strip_suffix('/').unwrap_or(slug);
        if slug.is_empty() || slug.contains('/') {
            return String::new();
        }
        slug
    } else {
        let slug = raw.trim_matches('/');
        let slug = slug.strip_prefix("games/").unwrap_or(slug);
        if slug.contains('/') {
            return String::new();
        }
        slug
    };
    let slug = casefold(&percent_decode(slug));
    if RX_IGN_SLUG.is_match(&slug) {
        slug
    } else {
        String::new()
    }
}

fn title_tokens(value: &str) -> Vec<String> {
    let decoded = matching::decode_html_entities(value).into_owned();
    let folded: String = casefold(&decoded)
        .nfkd()
        .filter(|character| !is_combining_mark(*character))
        .collect();
    let folded = folded.replace('&', " and ");
    let mut tokens = RX_ASCII_TITLE_WORDS
        .find_iter(&folded)
        .map(|matched| matched.as_str().to_owned())
        .collect::<Vec<_>>();
    while tokens
        .first()
        .is_some_and(|word| matches!(word.as_str(), "a" | "an" | "the"))
    {
        tokens.remove(0);
    }
    tokens
}

fn title_without_platform_suffix(value: &str) -> String {
    if matching::console_title_suffix(value).is_some() {
        RX_CONSOLE_SUFFIX.replace(value, "").into_owned()
    } else {
        value.to_owned()
    }
}

fn same_game_title(left: &str, right: &str) -> bool {
    let left = title_tokens(&title_without_platform_suffix(left));
    !left.is_empty() && left == title_tokens(&title_without_platform_suffix(right))
}

fn collect_title_value(value: &Value, titles: &mut Vec<String>) {
    match value {
        Value::String(value) => {
            let value = value.trim();
            if !value.is_empty() {
                titles.push(value.to_owned());
            }
        }
        Value::Array(values) => {
            for value in values {
                collect_title_value(value, titles);
            }
        }
        _ => {}
    }
}

fn game_titles(game: &Value) -> Vec<String> {
    let names = &game["metadata"]["names"];
    let mut titles = Vec::new();
    if names.is_object() {
        for key in ["name", "short", "alt"] {
            if let Some(value) = names.get(key) {
                collect_title_value(value, &mut titles);
            }
        }
    } else if let Some(values) = names.as_array() {
        for value in values {
            let value = value
                .as_object()
                .and_then(|object| object.get("name"))
                .unwrap_or(value);
            collect_title_value(value, &mut titles);
        }
    }
    titles
}

fn unique_titles(titles: Vec<String>) -> Vec<String> {
    let mut seen = HashSet::new();
    titles
        .into_iter()
        .map(|title| title_without_platform_suffix(&title))
        .filter(|title| !title.trim().is_empty())
        .filter(|title| seen.insert(title.clone()))
        .take(16)
        .collect()
}

#[derive(Clone, Debug)]
struct GameIdentity {
    id: String,
    slug: String,
    titles: Vec<String>,
}

fn game_identity(game: &Value, requested_slug: &str, title: &str) -> Option<GameIdentity> {
    if !game.is_object() || casefold(&truthy_string(&game["type"])) != "game" {
        return None;
    }
    let game_id = match &game["id"] {
        Value::String(value) => value.clone(),
        Value::Number(value) => {
            let value = value.to_string();
            if value == "0" || !value.bytes().all(|byte| byte.is_ascii_digit()) {
                return None;
            }
            value
        }
        _ => return None,
    };
    let id = game_id.trim().to_owned();
    if !RX_IGN_GAME_ID.is_match(&id) {
        return None;
    }
    let raw_slug = truthy_string(&game["slug"]);
    let slug = canonical_game_slug(Some(&raw_slug));
    if slug.is_empty() || slug != requested_slug {
        return None;
    }
    if matching::py_truthy(&game["url"]) {
        let url_slug = canonical_game_slug(Some(&matching::py_string(&game["url"])));
        if url_slug.is_empty() || url_slug != slug {
            return None;
        }
    }
    let raw_titles = game_titles(game);
    if raw_titles.is_empty()
        || (!title.is_empty()
            && !raw_titles
                .iter()
                .any(|candidate| same_game_title(title, candidate)))
    {
        return None;
    }
    let titles = unique_titles(raw_titles);
    if titles.is_empty() {
        return None;
    }
    Some(GameIdentity { id, slug, titles })
}

async fn fetch_game_by_slug(
    http: &Http,
    slug: &str,
    title: &str,
) -> Result<Option<GameIdentity>, String> {
    if !RX_IGN_SLUG.is_match(slug) {
        return Ok(None);
    }
    let query = r#"
    query ObjectSelectByTypeAndSlug($objectType: ObjectType!, $slug: String!, $state: State) {
      objectSelectByTypeAndSlug(type: $objectType, slug: $slug, state: $state) {
        id
        slug
        url
        type
        metadata { names { name short alt } }
      }
    }
    "#;
    let payload = graphql(
        http,
        query,
        json!({"slug": slug, "objectType": "Game", "state": "Published"}),
    )
    .await?;
    Ok(game_identity(
        &payload["data"]["objectSelectByTypeAndSlug"],
        slug,
        title,
    ))
}

async fn resolve_game_identity(
    http: &Http,
    title: &str,
    game_url: Option<&str>,
) -> Result<Option<GameIdentity>, String> {
    let cleaned = matching::clean_game_title(title);
    if cleaned.is_empty() || cleaned.chars().count() > 200 {
        return Ok(None);
    }
    let game_url = game_url.filter(|url| !url.is_empty());
    let saved_slug = game_url
        .map(|url| canonical_game_slug(Some(url)))
        .unwrap_or_default();
    if let Some(url) = game_url {
        if !is_ign_page_url(url) || saved_slug.is_empty() {
            return Ok(None);
        }
    }
    if !saved_slug.is_empty() {
        return fetch_game_by_slug(http, &saved_slug, "").await;
    }
    let nodes = search_nodes(http, &cleaned, 12).await?;
    let main_title = |node: &Value| {
        let names = &node["metadata"]["names"];
        truthy_string(truthy(
            names.get("name").unwrap_or(&Value::Null),
            truthy(
                names.get("short").unwrap_or(&Value::Null),
                node.get("slug").unwrap_or(&Value::Null),
            ),
        ))
    };
    let has_main_match = nodes
        .iter()
        .any(|node| same_game_title(&cleaned, &main_title(node)));
    let short_name_fallback = title_tokens(&cleaned).len() >= 2;
    let exact: Vec<&Value> = nodes
        .iter()
        .filter(|node| {
            if has_main_match {
                return same_game_title(&cleaned, &main_title(node));
            }
            if !short_name_fallback {
                return false;
            }
            let names = &node["metadata"]["names"];
            if same_game_title(&cleaned, &truthy_string(&names["short"])) {
                return true;
            }
            array(&names["alt"])
                .iter()
                .any(|name| same_game_title(&cleaned, &truthy_string(name)))
        })
        .collect();
    let mut found: HashMap<String, GameIdentity> = HashMap::new();
    let mut seen_slugs = HashSet::new();
    for node in exact {
        if http.cancel.is_cancelled() {
            return Err("backend stopping".into());
        }
        let result_slug = truthy(
            node.get("slug").unwrap_or(&Value::Null),
            node.get("url").unwrap_or(&Value::Null),
        );
        let slug = canonical_game_slug(Some(&truthy_string(result_slug)));
        if slug.is_empty() || !seen_slugs.insert(slug.clone()) {
            continue;
        }
        let Some(identity) = fetch_game_by_slug(http, &slug, &cleaned).await? else {
            continue;
        };
        if node.get("id").is_some_and(|id| !id.is_null())
            && matching::py_string(&node["id"]).trim() != identity.id
        {
            continue;
        }
        found.insert(identity.id.clone(), identity);
        if found.len() > 1 {
            return Ok(None);
        }
    }
    if found.len() == 1 {
        Ok(found.into_values().next())
    } else {
        Ok(None)
    }
}

pub fn canonical_video_page_url(value: &str) -> String {
    let raw = value.trim();
    if raw.is_empty() {
        return String::new();
    }
    let absolute = if raw.contains("://") || raw.starts_with("//") {
        raw.to_owned()
    } else if raw.starts_with('/') {
        format!("{IGN_BASE_URL}{raw}")
    } else {
        return String::new();
    };
    if !is_ign_page_url(&absolute) {
        return String::new();
    }
    let Some(parsed) = split_url(&absolute) else {
        return String::new();
    };
    if parsed.query.is_some_and(|query| !query.is_empty())
        || parsed.fragment.is_some_and(|fragment| !fragment.is_empty())
        || !RX_IGN_VIDEO_PATH.is_match(parsed.path)
    {
        return String::new();
    }
    format!("https://www.ign.com{}", parsed.path)
}

fn dedupe_phrases(phrases: Vec<Vec<String>>) -> Vec<Vec<String>> {
    let mut seen = HashSet::new();
    phrases
        .into_iter()
        .filter(|phrase| !phrase.is_empty() && seen.insert(phrase.clone()))
        .collect()
}

fn own_title_phrases(titles: &[String]) -> Vec<Vec<String>> {
    let tokenized: Vec<Vec<String>> = titles
        .iter()
        .map(|title| title_tokens(title))
        .filter(|tokens| !tokens.is_empty())
        .collect();
    let mut phrases = tokenized.clone();
    for (index, first) in tokenized.iter().enumerate() {
        for (other, second) in tokenized.iter().enumerate() {
            if index == other {
                continue;
            }
            let mut phrase = first.clone();
            phrase.extend(second.iter().cloned());
            phrases.push(phrase);
        }
    }
    dedupe_phrases(phrases)
}

fn proper_prefix_without_and(left: &[String], right: &[String]) -> bool {
    let (shorter, longer) = if left.len() < right.len() {
        (left, right)
    } else {
        (right, left)
    };
    shorter.len() < longer.len()
        && shorter == &longer[..shorter.len()]
        && longer[shorter.len()].as_str() != "and"
}

fn paired_title_phrases(own_titles: &[String], sibling_titles: &[String]) -> Vec<Vec<String>> {
    let own: Vec<Vec<String>> = own_titles
        .iter()
        .map(|title| title_tokens(title))
        .filter(|tokens| !tokens.is_empty())
        .collect();
    let sibling: Vec<Vec<String>> = sibling_titles
        .iter()
        .map(|title| title_tokens(title))
        .filter(|tokens| !tokens.is_empty())
        .collect();
    let own_plain: Vec<Vec<String>> = own
        .iter()
        .map(|tokens| without_version_token(tokens))
        .collect();
    let sibling_plain: Vec<Vec<String>> = sibling
        .iter()
        .map(|tokens| without_version_token(tokens))
        .collect();
    if own_plain.iter().any(|left| {
        sibling_plain
            .iter()
            .any(|right| proper_prefix_without_and(left, right))
    }) {
        return Vec::new();
    }
    let mut phrases = Vec::new();
    for left in &own {
        for right in &sibling {
            let prefix = left
                .iter()
                .zip(right.iter())
                .take_while(|(left, right)| left == right)
                .count();
            // A name that is only a longer version of the other is a sequel, not a pair.
            if prefix == 0 || prefix >= left.len() || prefix >= right.len() {
                continue;
            }
            for (first, second) in [(left, right), (right, left)] {
                for index in 0..=prefix {
                    let mut plain = first.clone();
                    plain.extend(second[index..].iter().cloned());
                    phrases.push(plain);
                    let mut joined = first.clone();
                    joined.push("and".to_owned());
                    joined.extend(second[index..].iter().cloned());
                    phrases.push(joined);
                }
            }
        }
    }
    dedupe_phrases(phrases)
}

fn without_version_token(tokens: &[String]) -> Vec<String> {
    let kept: Vec<String> = tokens
        .iter()
        .filter(|token| token.as_str() != "version")
        .cloned()
        .collect();
    if kept.is_empty() {
        tokens.to_vec()
    } else {
        kept
    }
}

fn is_event_year(word: &str, previous: &str) -> bool {
    word.len() == 4
        && word.bytes().all(|byte| byte.is_ascii_digit())
        && word
            .parse::<u16>()
            .is_ok_and(|year| (1990..=2099).contains(&year))
        && EVENT_YEAR_PREVIOUS_WORDS.contains(&previous)
}

fn score_title_phrase(
    phrase: &[String],
    video_words: &[String],
    allow_event_years: bool,
) -> Option<i32> {
    if phrase.is_empty() || video_words.is_empty() {
        return None;
    }
    let start = video_words
        .windows(phrase.len())
        .position(|window| window == phrase)?;
    let before = &video_words[..start];
    let after = &video_words[start + phrase.len()..];
    let surrounding = before
        .iter()
        .chain(after.iter())
        .map(String::as_str)
        .collect::<Vec<_>>();
    if surrounding.is_empty()
        || surrounding
            .iter()
            .any(|word| TRAILER_REJECT_TITLE_WORDS.contains(word))
    {
        return None;
    }
    if before
        .iter()
        .any(|word| !TRAILER_ALLOWED_TITLE_WORDS.contains(&word.as_str()))
    {
        return None;
    }
    if !surrounding
        .iter()
        .any(|word| matches!(*word, "trailer" | "teaser"))
    {
        return None;
    }
    for (index, word) in surrounding.iter().enumerate() {
        if !word.bytes().all(|byte| byte.is_ascii_digit()) {
            continue;
        }
        let previous = index
            .checked_sub(1)
            .map(|index| surrounding[index])
            .unwrap_or("");
        if *word == "360" && previous == "xbox" {
            continue;
        }
        if previous == "part"
            || (previous.starts_with('v')
                && previous[1..].bytes().all(|byte| byte.is_ascii_digit())
                && previous.len() > 1)
        {
            continue;
        }
        if allow_event_years && is_event_year(word, previous) {
            continue;
        }
        return None;
    }
    let mut score = if surrounding.contains(&"trailer") {
        50
    } else {
        35
    };
    score += if surrounding.contains(&"official") {
        20
    } else {
        0
    };
    score += if surrounding.contains(&"launch") {
        20
    } else {
        0
    };
    score += if surrounding.contains(&"gameplay") {
        15
    } else {
        0
    };
    score += if surrounding.contains(&"story") {
        12
    } else {
        0
    };
    score += if surrounding.contains(&"reveal") {
        10
    } else {
        0
    };
    score += if surrounding.contains(&"cinematic") {
        5
    } else {
        0
    };
    Some(score)
}

/// Score a video title against game token phrases when its wording is exact.
pub fn trailer_title_score(
    game_phrases: &[Vec<String>],
    video_title: &str,
    allow_event_years: bool,
) -> Option<i32> {
    let phrases: Vec<Vec<String>> = game_phrases
        .iter()
        .map(|phrase| without_version_token(phrase))
        .filter(|phrase| !phrase.is_empty())
        .collect();
    if phrases.is_empty() {
        return None;
    }
    let mut video_words = without_version_token(&title_tokens(video_title));
    if video_words.is_empty() {
        return None;
    }
    if video_words.last().is_some_and(|word| word == "ign") {
        video_words.pop();
    }
    phrases
        .iter()
        .filter_map(|phrase| score_title_phrase(phrase, &video_words, allow_event_years))
        .max()
}

/// Validate and canonicalize an allowed HTTPS IGN MP4 asset URL for host diagnostics.
pub fn canonical_mp4_url(value: &str) -> Option<String> {
    let raw = value.trim();
    let parsed = split_url(raw)?;
    if !parsed
        .scheme
        .is_some_and(|scheme| scheme.eq_ignore_ascii_case("https"))
    {
        return None;
    }
    let authority = parsed.authority?;
    let host = authority_host(authority)?;
    if !canonical_origin(authority, host)
        || !RX_IGN_ASSET_HOST.is_match(host)
        || !parsed.path.to_ascii_lowercase().ends_with(".mp4")
        || parsed.fragment.is_some_and(|fragment| !fragment.is_empty())
        || parsed
            .query
            .is_some_and(|query| query.chars().count() > 2048)
    {
        return None;
    }
    let query = parsed
        .query
        .filter(|query| !query.is_empty())
        .map(|query| format!("?{query}"))
        .unwrap_or_default();
    Some(format!("https://{authority}{}{query}", parsed.path))
}

fn authority_host(authority: &str) -> Option<&str> {
    if authority.contains('@') || authority.is_empty() {
        return None;
    }
    match authority.rsplit_once(':') {
        Some((host, port)) if !host.contains(':') => {
            if !port.is_empty() && port.parse::<u16>().is_err() {
                return None;
            }
            Some(host)
        }
        Some(_) => None,
        None => Some(authority),
    }
}

/// Filter, deduplicate, rank and bound direct MP4 video assets.
pub fn page_assets(assets: &Value) -> Vec<Value> {
    let Some(assets) = assets.as_array() else {
        return Vec::new();
    };
    let mut candidates: Vec<(i64, Value)> = Vec::new();
    let mut seen = HashSet::new();
    for asset in assets {
        if !asset.is_object() {
            continue;
        }
        let url = canonical_mp4_url(&truthy_string(&asset["url"]));
        let Some(url) = url else { continue };
        let Some(height) = asset["height"].as_i64() else {
            continue;
        };
        let format = casefold(&truthy_string(&asset["format"]));
        if !(360..=4320).contains(&height) || (!format.is_empty() && !format.contains("mp4")) {
            continue;
        }
        if !seen.insert(url.clone()) {
            continue;
        }
        candidates.push((
            height,
            json!({"format": "mp4", "url": url, "height": height}),
        ));
    }
    candidates.sort_by(|left, right| right.0.cmp(&left.0));
    candidates
        .into_iter()
        .take(TRAILER_VIDEO_MAX_ASSETS)
        .map(|(_, candidate)| candidate)
        .collect()
}

async fn fetch_trailers_by_slug(http: &Http, slug: &str) -> Result<Value, String> {
    if !RX_IGN_SLUG.is_match(slug) {
        return Ok(Value::Null);
    }
    let query = r#"
    query ObjectTrailers($objectType: ObjectType!, $slug: String!, $state: State, $count: Int!) {
      objectSelectByTypeAndSlug(type: $objectType, slug: $slug, state: $state) {
        id
        slug
        contentFeed(filter: Trailers, count: $count) {
          feedItems {
            __typename
            ... on ModernVideo {
              content {
                id
                title
                url
                primaryObject { id type slug }
                objects { id type metadata { names { name short alt } } }
              }
              assets { url height width }
            }
          }
        }
      }
    }
    "#;
    let payload = graphql(
        http,
        query,
        json!({
            "slug": slug,
            "objectType": "Game",
            "state": "Published",
            "count": TRAILER_LISTING_MAX_ITEMS,
        }),
    )
    .await?;
    Ok(payload["data"]["objectSelectByTypeAndSlug"].clone())
}

fn truncate_chars(value: &str, count: usize) -> String {
    value.chars().take(count).collect()
}

fn pair_sibling<'a>(objects: &'a Value, own_id: &str) -> Option<&'a Value> {
    let entries = objects.as_array()?;
    if entries.len() != 2 {
        return None;
    }
    for entry in entries {
        if !entry.is_object() || casefold(&truthy_string(&entry["type"])) != "game" {
            return None;
        }
        if truthy_string(&entry["id"]).trim().is_empty() {
            return None;
        }
    }
    let first_id = truthy_string(&entries[0]["id"]);
    let second_id = truthy_string(&entries[1]["id"]);
    if first_id.eq_ignore_ascii_case(&second_id) {
        return None;
    }
    if first_id.eq_ignore_ascii_case(own_id) {
        Some(&entries[1])
    } else if second_id.eq_ignore_ascii_case(own_id) {
        Some(&entries[0])
    } else {
        None
    }
}

/// Find a verified trailer; provider/network errors and misses intentionally return `None`.
pub async fn find_trailer(http: &Http, title: &str, game_url: Option<&str>) -> Option<Value> {
    if http.cancel.is_cancelled() {
        return None;
    }
    let result = async {
        let cleaned_title = matching::clean_game_title(title);
        let game = resolve_game_identity(http, &cleaned_title, game_url)
            .await
            .ok()??;
        // Event years are only safe with a saved game URL: a plain title can
        // belong to an older release with the same name, such as the 1998
        // Ocarina of Time, and must not get the remake's trailer.
        let allow_event_years = game_url.is_some_and(|url| !url.is_empty());
        // Videos matching the main name keep priority over alternate-name matches.
        let main_phrase = [title_tokens(&game.titles[0])];
        let own_phrases = own_title_phrases(&game.titles);
        let object = fetch_trailers_by_slug(http, &game.slug).await.ok()?;
        let object_id = truthy_string(&object["id"]);
        let object_slug = canonical_game_slug(Some(&truthy_string(&object["slug"])));
        if object_id.is_empty()
            || !object_id.eq_ignore_ascii_case(&game.id)
            || object_slug != game.slug
        {
            return None;
        }
        let feed_items = array(&object["contentFeed"]["feedItems"]);
        let mut ranked: Vec<(bool, i32, bool, usize, String, Vec<Value>)> = Vec::new();
        for (index, item) in feed_items.iter().take(TRAILER_LISTING_MAX_ITEMS).enumerate() {
            if http.cancel.is_cancelled() {
                return None;
            }
            if !item.is_object() {
                continue;
            }
            if let Some(typename) = item.get("__typename").and_then(Value::as_str) {
                if typename != "ModernVideo" {
                    continue;
                }
            }
            let content = &item["content"];
            if !content.is_object() {
                continue;
            }
            let video_id = truthy_string(&content["id"]);
            if video_id.is_empty() || !RX_IGN_ID.is_match(&video_id) {
                continue;
            }
            let video_url = canonical_video_page_url(&truthy_string(&content["url"]));
            if video_url.is_empty() {
                continue;
            }
            let primary = &content["primaryObject"];
            if !primary.is_object()
                || casefold(&truthy_string(&primary["type"])) != "game"
            {
                continue;
            }
            let primary_id = truthy_string(&primary["id"]);
            let own_primary = primary_id.eq_ignore_ascii_case(&game.id);
            let sibling = pair_sibling(&content["objects"], &game.id);
            let sibling_primary = sibling.is_some_and(|sibling| {
                primary_id.eq_ignore_ascii_case(&truthy_string(&sibling["id"]))
            });
            if !own_primary && !sibling_primary {
                continue;
            }
            let raw_title = truthy_string(&content["title"]);
            let title_text = raw_title.trim();
            let main_score = own_primary
                .then(|| trailer_title_score(&main_phrase, title_text, false))
                .flatten();
            let main_match = main_score.is_some();
            let score = main_score.or_else(|| {
                let own_score = own_primary
                    .then(|| trailer_title_score(&own_phrases, title_text, allow_event_years))
                    .flatten();
                let paired_score = sibling.and_then(|sibling| {
                    let sibling_titles = unique_titles(game_titles(sibling));
                    let paired = paired_title_phrases(&game.titles, &sibling_titles);
                    trailer_title_score(&paired, title_text, allow_event_years)
                });
                own_score.max(paired_score)
            });
            let Some(score) = score else {
                continue;
            };
            let candidates = page_assets(&item["assets"]);
            if candidates.is_empty() {
                continue;
            }
            let decoded_title = matching::decode_html_entities(raw_title.trim()).into_owned();
            let name = RX_TRAILING_IGN
                .replace(&decoded_title, "")
                .trim()
                .to_owned();
            if name.is_empty() {
                continue;
            }
            ranked.push((
                main_match,
                score,
                own_primary,
                index,
                truncate_chars(&name, 200),
                candidates,
            ));
        }
        if http.cancel.is_cancelled() {
            return None;
        }
        let best = ranked
            .into_iter()
            .max_by_key(|(main_match, score, own_primary, index, _, _)| {
                (*main_match, *score, *own_primary, std::cmp::Reverse(*index))
            })?;
        Some(json!({"name": best.4, "candidates": best.5}))
    }
    .await;
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::http::{Fixture, Response};
    use reqwest::header::{CONTENT_LENGTH, HeaderMap, HeaderValue};
    #[test]
    fn ign_local_co_op_uses_steam_shared_screen_category() {
        assert!(STORE_CATEGORY.contains(&("local_co_op", 39)));
    }


    fn graphql_fixture(status: u16, body: Vec<u8>) -> Fixture {
        graphql_fixture_with_length(status, body, None)
    }

    fn graphql_fixture_with_length(
        status: u16,
        body: Vec<u8>,
        content_length: Option<&str>,
    ) -> Fixture {
        let mut headers = HeaderMap::new();
        if let Some(content_length) = content_length {
            headers.insert(
                CONTENT_LENGTH,
                HeaderValue::from_str(content_length).unwrap(),
            );
        }
        Fixture {
            method: Method::POST,
            url: IGN_GRAPHQL_URL.to_owned(),
            result: Ok(Response {
                status,
                headers,
                body,
                url: IGN_GRAPHQL_URL.to_owned(),
            }),
        }
    }

    fn graphql_json(body: Value) -> Fixture {
        graphql_fixture(200, serde_json::to_vec(&body).unwrap())
    }

    fn graphql_error(body: Vec<u8>) -> Fixture {
        graphql_fixture(503, body)
    }

    fn search_node(title: &str, slug: &str, id: &str) -> Value {
        json!({
            "id": id,
            "slug": slug,
            "url": format!("/games/{slug}"),
            "type": "Game",
            "metadata": {"names": {"name": title}, "descriptions": {"short": "<p>Provider description</p>"}},
            "primaryReview": {"score": 8.5}
        })
    }

    fn search_reply(nodes: Vec<Value>) -> Value {
        json!({"data": {"searchObjectsByName": {"edges": nodes.into_iter().map(|node| json!({"node": node})).collect::<Vec<_>>()}}})
    }

    fn game_reply(id: &str, slug: &str, title: &str, platform: &str) -> Value {
        json!({"data": {"objectSelectByTypeAndSlug": {
            "id": id,
            "slug": slug,
            "url": format!("https://www.ign.com/games/{slug}"),
            "type": "Game",
            "metadata": {"names": {"name": title, "short": title, "alt": []}, "descriptions": {"short": "<p>Short</p>", "long": "<p>Long</p>"}},
            "producers": [{"name": "Studio", "slug": "studio"}],
            "publishers": [{"name": "Publisher", "slug": "publisher"}],
            "genres": [{"name": "Action"}],
            "features": [{"name": "Single player"}],
            "primaryReview": {"score": 8.5},
            "objectRegions": [
                {"region": "North America", "releases": [{"date": "Nov 12, 2024", "platformAttributes": [{"slug": platform}]}]},
                {"region": "Europe", "releases": [{"date": "2024-10-03", "platformAttributes": [{"name": "PC"}]}]}
            ]
        }}})
    }

    fn verified_game(id: &str, slug: &str, title: &str) -> Value {
        json!({
            "id": id,
            "slug": slug,
            "url": format!("https://www.ign.com/games/{slug}"),
            "type": "Game",
            "metadata": {"names": {"name": title, "short": title}}
        })
    }

    fn trailer_item(
        game_id: &str,
        video_id: &str,
        url: &str,
        title: &str,
        assets: Value,
    ) -> Value {
        json!({
            "__typename": "ModernVideo",
            "content": {
                "id": video_id,
                "title": title,
                "url": url,
                "primaryObject": {"id": game_id, "type": "Game"}
            },
            "assets": assets
        })
    }

    fn trailers_reply(game_id: &str, slug: &str, items: Vec<Value>) -> Value {
        json!({
            "data": {
                "objectSelectByTypeAndSlug": {
                    "id": game_id,
                    "slug": slug,
                    "contentFeed": {"feedItems": items}
                }
            }
        })
    }

    fn named_game(
        id: &str,
        slug: &str,
        name: &str,
        short: Option<&str>,
        alt: &[&str],
    ) -> Value {
        json!({
            "id": id,
            "slug": slug,
            "url": format!("https://www.ign.com/games/{slug}"),
            "type": "Game",
            "metadata": {"names": {"name": name, "short": short, "alt": alt}}
        })
    }

    fn named_search_node(
        name: &str,
        short: Option<&str>,
        alt: &[&str],
        slug: &str,
        id: &str,
    ) -> Value {
        let mut node = search_node(name, slug, id);
        node["metadata"]["names"] = json!({"name": name, "short": short, "alt": alt});
        node
    }

    fn named_object(id: &str, name: &str, short: Option<&str>, alt: &[&str]) -> Value {
        json!({
            "id": id,
            "type": "Game",
            "metadata": {"names": {"name": name, "short": short, "alt": alt}}
        })
    }

    fn paired_trailer(
        video_id: &str,
        url: &str,
        title: &str,
        primary_id: &str,
        objects: Value,
    ) -> Value {
        let mut item = trailer_item(
            primary_id,
            video_id,
            url,
            title,
            json!([{"url": "https://assets14.ign.com/trailer.mp4", "height": 1080}]),
        );
        item["content"]["objects"] = objects;
        item
    }

    async fn find_trailer_from_feed(
        title: &str,
        search: Value,
        game: Value,
        trailer: Value,
    ) -> Option<Value> {
        let slug = truthy_string(&game["slug"]);
        let game_id = truthy_string(&game["id"]);
        let http = Http::fixtures(vec![
            graphql_json(search_reply(vec![search])),
            graphql_json(json!({"data": {"objectSelectByTypeAndSlug": game}})),
            graphql_json(trailers_reply(&game_id, &slug, vec![trailer])),
        ]);
        let result = find_trailer(&http, title, None).await;
        http.assert_drained();
        result
    }

    #[tokio::test]
    async fn ign_search_maps_results_and_caps_requested_count() {
        let http = Http::fixtures(vec![graphql_json(search_reply(vec![
            search_node("Deadpool", "deadpool", "game-deadpool"),
            json!({"slug": "ignored-without-a-title", "metadata": {"names": {}}}),
        ]))]);
        let results = search_metadata(&http, &json!("Deadpool"), &json!(500))
            .await
            .unwrap();
        http.assert_drained();
        assert_eq!(
            results,
            vec![
                json!({
                    "id": "game-deadpool", "slug": "deadpool", "url": "https://www.ign.com/games/deadpool",
                    "title": "Deadpool", "description": "Provider description", "rating": 85, "cover_url": null
                }),
                json!({"id":null,"slug":"ignored-without-a-title","url":"https://www.ign.com/games/ignored-without-a-title",
            "title":"ignored-without-a-title","description":"","rating":null,"cover_url":null})
            ]
        );
        assert!(
            slug_candidates("James Bond Blood Stone")
                .starts_with(&["james-bond-007-blood-stone".into()])
        );
        assert_eq!(
            slug_candidates("The Sample Game of the Year"),
            vec!["sample"]
        );
        assert_eq!(search_count(&json!("1_0")).unwrap(), 10);
        assert_eq!(search_count(&json!("900719925474099312345")).unwrap(), 12);
        assert_eq!(search_count(&json!("0_3")).unwrap(), 3);
        assert_eq!(search_count(&json!("１２")).unwrap(), 12);
        assert_eq!(
            search_count(&json!("not a number")).unwrap_err(),
            "invalid IGN search limit"
        );
    }
    #[tokio::test]
    async fn ign_search_returns_https_cover_thumbnails() {
        let mut promoted = search_node("Hades", "hades", "game-hades");
        promoted["primaryImage"] = json!({"url": "http://assets-prd.ignimgs.com/hades.jpg"});
        let mut unsafe_scheme = search_node("Hades II", "hades-ii", "game-hades-ii");
        unsafe_scheme["primaryImage"] = json!({"url": "javascript:alert(1)"});
        let mut missing = search_node("Hades Nebula", "hades-nebula", "game-hades-nebula");
        missing["primaryImage"] = Value::Null;
        let http = Http::fixtures(vec![graphql_json(search_reply(vec![promoted, unsafe_scheme, missing]))]);
        let results = search_metadata(&http, &json!("Hades"), &json!(8)).await.unwrap();
        http.assert_drained();
        let covers: Vec<&Value> = results.iter().map(|result| &result["cover_url"]).collect();
        assert_eq!(
            covers,
            vec![&json!("https://assets-prd.ignimgs.com/hades.jpg?width=256"), &Value::Null, &Value::Null]
        );
    }
    #[tokio::test]
    async fn ign_search_rejects_present_non_object_response_containers() {
        let http = Http::fixtures(vec![
            graphql_json(json!({"data": null})),
            graphql_json(json!({"data": {"searchObjectsByName": null}})),
            graphql_json(json!({"data": {"searchObjectsByName": {"edges": null}}})),
        ]);
        for _ in 0..3 {
            assert!(
                search_metadata(&http, &json!("Game"), &json!(8))
                    .await
                    .is_err()
            );
        }
        http.assert_drained();
    }

    #[test]
    fn ign_auto_fetch_validates_the_cleaned_candidate_title() {
        let candidate = json!({"title": "Portal &#50;", "platforms": ["windows-pc"]});
        let mut fallback = None;
        assert_eq!(
            consider_metadata("Portal 2", Some(candidate.clone()), &mut fallback),
            Some(candidate)
        );
        assert!(fallback.is_none());
    }

    #[tokio::test]
    async fn ign_graphql_enforces_success_and_error_body_limits_on_consumer_calls() {
        let valid_json = br#"{"data":{"searchObjectsByName":{"edges":[]}}}"#;
        let mut exactly_two_mib = valid_json.to_vec();
        exactly_two_mib.resize(IGN_GRAPHQL_MAX_BYTES, b' ');
        let mut invalid_utf8_success = valid_json.to_vec();
        invalid_utf8_success.push(0xff);
        let oversized_success = vec![b' '; IGN_GRAPHQL_MAX_BYTES + 1];
        let oversized_success_declared = valid_json.to_vec();
        let mut exactly_eight_kib_error = vec![b'x'; IGN_GRAPHQL_ERROR_MAX_BYTES];
        exactly_eight_kib_error[4096] = 0xff;
        let oversized_error = vec![b'x'; IGN_GRAPHQL_ERROR_MAX_BYTES + 1];
        let http = Http::fixtures(vec![
            graphql_fixture_with_length(200, exactly_two_mib, Some("2097152")),
            graphql_fixture(200, invalid_utf8_success),
            graphql_fixture(200, oversized_success),
            graphql_fixture_with_length(200, oversized_success_declared, Some("2097153")),
            graphql_fixture_with_length(503, exactly_eight_kib_error, Some("8192")),
            graphql_error(oversized_error),
            graphql_fixture(200, b"[]".to_vec()),
            graphql_fixture(200, b"not-json".to_vec()),
            graphql_json(json!({"errors": [{"message": "bad"}]})),
        ]);
        assert!(
            search_metadata(&http, &json!("Game"), &json!(8))
                .await
                .unwrap()
                .is_empty()
        );
        assert!(
            search_metadata(&http, &json!("Game"), &json!(8))
                .await
                .unwrap()
                .is_empty()
        );
        assert!(
            search_metadata(&http, &json!("Game"), &json!(8))
                .await
                .is_err()
        );
        assert!(
            search_metadata(&http, &json!("Game"), &json!(8))
                .await
                .is_err()
        );
        let error = search_metadata(&http, &json!("Game"), &json!(8))
            .await
            .unwrap_err();
        assert_eq!(
            error,
            format!(
                "IGN request failed: 503 {}",
                "x".repeat(IGN_GRAPHQL_ERROR_MAX_BYTES - 1)
            )
        );
        assert!(
            search_metadata(&http, &json!("Game"), &json!(8))
                .await
                .is_err()
        );
        assert_eq!(
            search_metadata(&http, &json!("Game"), &json!(8))
                .await
                .unwrap_err(),
            "IGN GraphQL response is not a JSON object"
        );
        assert!(
            search_metadata(&http, &json!("Game"), &json!(8))
                .await
                .is_err()
        );
        assert_eq!(
            search_metadata(&http, &json!("Game"), &json!(8))
                .await
                .unwrap_err(),
            "IGN GraphQL error: [{'message': 'bad'}]"
        );
        http.assert_drained();
    }

    #[tokio::test]
    async fn ign_fetch_maps_earliest_release_and_pc_platforms() {
        let http = Http::fixtures(vec![graphql_json(game_reply(
            "game-example",
            "example-game",
            "Example Game",
            "windows-pc",
        ))]);
        let result = fetch_metadata(&http, "https://www.ign.com/games/example-game")
            .await
            .unwrap()
            .unwrap();
        http.assert_drained();
        assert_eq!(result["release_date"], "2024-10-03");
        assert_eq!(result["platforms"], json!(["windows-pc", "pc"]));
        assert_eq!(result["description"], "Short");
        assert_eq!(result["rating"], 85);
        assert_eq!(
            result["developers"],
            json!([{"name": "Studio", "url": "https://www.ign.com/games/producer/studio"}])
        );
        let empty = game_to_metadata(&json!({})).unwrap();
        assert_eq!(empty["title"], "");
        assert_eq!(empty["id"], "");
        assert!(
            fetch_metadata(&Http::fixtures(Vec::new()), "")
                .await
                .unwrap()
                .is_none()
        );
    }

    #[test]
    fn ign_metadata_mapping_uses_cleaned_description_fallbacks_and_short_text_categories() {
        let fallback = game_to_metadata(&json!({
            "metadata": {"names": {"name": "Game"}, "descriptions": {"short": "<br>", "long": "<div>Fallback</div>"}}
        }))
        .unwrap();
        assert_eq!(fallback["description"], "Fallback");
        let empty = game_to_metadata(&json!({
            "metadata": {"names": {"name": "Game"}, "descriptions": {"short": "<p></p>", "long": "<div></div>"}}
        }))
        .unwrap();
        assert_eq!(empty["description"], "");
        let short_only = game_to_metadata(&json!({
            "metadata": {"names": {"name": "Game"}, "descriptions": {"short": "A multiplayer co-op game"}},
            "producers": [{"name": " Studio ", "slug": " studio "}]
        }))
        .unwrap();
        assert_eq!(short_only["description"], "A multiplayer co-op game");
        assert_eq!(short_only["store_categories"], json!([1, 36, 9, 38]));
        assert_eq!(
            short_only["developers"],
            json!([{"name": "Studio", "url": "https://www.ign.com/games/producer/studio"}])
        );
        for (width, error) in [
            ("NaN", "cannot convert float NaN to integer"),
            ("inf", "cannot convert float infinity to integer"),
        ] {
            assert_eq!(
                game_to_metadata(&json!({
                    "images": {"edges": [{"node": {"url": "https://example.com/a.jpg", "width": width}}]}
                }))
                .unwrap_err(),
                error
            );
        }
    }

    #[tokio::test]
    async fn ign_auto_fetch_skips_a_single_word_left_from_a_non_latin_title() {
        let http = Http::fixtures(Vec::new());
        for title in ["异度神剑X 终极版", "麦动 Deck"] {
            assert_eq!(auto_fetch_metadata(&http, title).await.unwrap(), None);
        }
        http.assert_drained();
    }

    #[tokio::test]
    async fn ign_auto_fetch_prefers_searched_pc_candidate_over_console_variant() {
        let pc = game_reply("game-pc", "example-game-pc", "Example Game", "windows-pc");
        let http = Http::fixtures(vec![
            graphql_json(json!({"data": {"objectSelectByTypeAndSlug": null}})),
            graphql_json(json!({"data": {"objectSelectByTypeAndSlug": null}})),
            graphql_json(search_reply(vec![
                search_node("Example Game [DS]", "example-game-ds", "game-console"),
                search_node("Example Game", "example-game-pc", "game-pc"),
            ])),
            graphql_json(pc),
        ]);
        let result = auto_fetch_metadata(&http, "Example Game")
            .await
            .unwrap()
            .unwrap();
        http.assert_drained();
        assert_eq!(result["title"], "Example Game");
        assert_eq!(result["platforms"], json!(["windows-pc", "pc"]));
    }

    #[tokio::test]
    async fn ign_auto_fetch_uses_direct_pc_candidate_and_keeps_console_fallback() {
        let mut pc = game_reply("game-pc", "example-game", "Example Game", "windows-pc");
        pc["data"]["objectSelectByTypeAndSlug"]["objectRegions"] = json!([]);
        let http = Http::fixtures(vec![graphql_json(pc)]);
        let result = auto_fetch_metadata(&http, "Example Game")
            .await
            .unwrap()
            .unwrap();
        http.assert_drained();
        assert_eq!(result["platforms"], json!([]));

        let mut console = game_reply(
            "game-console",
            "example-game",
            "Example Game [DS]",
            "nintendo-ds",
        );
        console["data"]["objectSelectByTypeAndSlug"]["objectRegions"] = json!([
            {"region": "Japan", "releases": [{"date": "2024-01-01", "platformAttributes": [{"slug": "nintendo-ds"}]}]}
        ]);
        let http = Http::fixtures(vec![
            graphql_json(console),
            graphql_json(json!({"data": {"objectSelectByTypeAndSlug": null}})),
            graphql_json(search_reply(Vec::new())),
        ]);
        let result = auto_fetch_metadata(&http, "Example Game")
            .await
            .unwrap()
            .unwrap();
        http.assert_drained();
        assert_eq!(result["title"], "Example Game [DS]");
        assert_eq!(result["platforms"], json!(["nintendo-ds"]));
    }

    #[tokio::test]
    async fn ign_trailer_consumer_verifies_identity_and_returns_sorted_direct_mp4s() {
        let video_id = "11111111-1111-4111-8111-111111111111";
        let assets = json!([
            {"url": "https://assets14.ign.com/video/deadpool-720.mp4", "height": 720, "width": 1280},
            {"url": "https://assets14.ign.com/video/deadpool-1080.mp4", "height": 1080, "width": 1920},
        ]);
        let http = Http::fixtures(vec![
            graphql_json(search_reply(vec![search_node(
                "Deadpool",
                "deadpool",
                "game-deadpool",
            )])),
            graphql_json(
                json!({"data": {"objectSelectByTypeAndSlug": verified_game("game-deadpool", "deadpool", "Deadpool")}}),
            ),
            graphql_json(trailers_reply(
                "game-deadpool",
                "deadpool",
                vec![trailer_item(
                    "game-deadpool",
                    video_id,
                    "/videos/deadpool-official-launch-trailer",
                    "Deadpool Official Launch Trailer - IGN",
                    assets,
                )],
            )),
        ]);
        let result = find_trailer(&http, "Deadpool", None).await.unwrap();
        http.assert_drained();
        assert_eq!(result["name"], "Deadpool Official Launch Trailer");
        assert_eq!(
            result["candidates"][0],
            json!({"format": "mp4", "url": "https://assets14.ign.com/video/deadpool-1080.mp4", "height": 1080})
        );
    }

    #[tokio::test]
    async fn ign_trailer_consumer_rejects_untrusted_asset_query_and_mismatched_identity() {
        let video_id = "11111111-1111-4111-8111-111111111111";
        let long_query = "x".repeat(2049);
        let http = Http::fixtures(vec![
            graphql_json(search_reply(vec![search_node(
                "Deadpool",
                "deadpool",
                "game-deadpool",
            )])),
            graphql_json(
                json!({"data": {"objectSelectByTypeAndSlug": verified_game("game-deadpool", "deadpool", "Deadpool")}}),
            ),
            graphql_json(trailers_reply(
                "game-deadpool",
                "deadpool",
                vec![trailer_item(
                    "game-deadpool",
                    video_id,
                    "/videos/deadpool-trailer",
                    "Deadpool Official Trailer",
                    json!([
                        {"url": format!("https://assets14.ign.com/trailer.mp4?{long_query}"), "height": 1080},
                        {"url": "https://evil.example/trailer.mp4", "height": 720},
                    ]),
                )],
            )),
        ]);
        assert!(find_trailer(&http, "Deadpool", None).await.is_none());
        http.assert_drained();

        let http = Http::fixtures(vec![
            graphql_json(search_reply(vec![search_node(
                "Deadpool",
                "deadpool",
                "game-deadpool",
            )])),
            graphql_json(
                json!({"data": {"objectSelectByTypeAndSlug": verified_game("game-other", "deadpool", "Deadpool")}}),
            ),
        ]);
        assert!(find_trailer(&http, "Deadpool", None).await.is_none());
        http.assert_drained();

        // Mismatched object ID on the trailer GraphQL response is also rejected.
        let http = Http::fixtures(vec![
            graphql_json(search_reply(vec![search_node(
                "Deadpool",
                "deadpool",
                "game-deadpool",
            )])),
            graphql_json(
                json!({"data": {"objectSelectByTypeAndSlug": verified_game("game-deadpool", "deadpool", "Deadpool")}}),
            ),
            graphql_json(trailers_reply(
                "game-other",
                "deadpool",
                vec![trailer_item(
                    "game-deadpool",
                    video_id,
                    "/videos/deadpool-trailer",
                    "Deadpool Official Trailer",
                    json!([{"url": "https://assets14.ign.com/deadpool.mp4", "height": 720}]),
                )],
            )),
        ]);
        assert!(find_trailer(&http, "Deadpool", None).await.is_none());
        http.assert_drained();
    }

    #[tokio::test]
    async fn ign_trailer_consumer_skips_unrelated_and_invalid_items_before_a_valid_trailer() {
        let assets = json!([{"url": "https://assets14.ign.com/deadpool.mp4", "height": 720}]);
        let items = vec![
            json!({"__typename": "Article", "id": "not-a-video"}),
            trailer_item(
                "game-deadpool",
                "video-unrelated",
                "/videos/publisher-sale",
                "Publisher sale announcement",
                assets.clone(),
            ),
            trailer_item(
                "game-deadpool",
                "video-bad-url",
                "https://evil.example/videos/deadpool-trailer",
                "Deadpool Official Trailer",
                assets.clone(),
            ),
            trailer_item(
                "game-other",
                "video-mismatch",
                "/videos/video-mismatch",
                "Deadpool Official Trailer",
                assets.clone(),
            ),
            json!({
                "__typename": "ModernVideo",
                "content": {
                    "id": "video-movie",
                    "title": "Deadpool Official Trailer",
                    "url": "/videos/video-movie",
                    "primaryObject": {"id": "game-deadpool", "type": "Movie"}
                },
                "assets": assets.clone()
            }),
            trailer_item(
                "game-deadpool",
                "video-valid",
                "/videos/video-valid",
                "Deadpool Official Trailer",
                assets,
            ),
        ];
        let http = Http::fixtures(vec![
            graphql_json(search_reply(vec![search_node(
                "Deadpool",
                "deadpool",
                "game-deadpool",
            )])),
            graphql_json(
                json!({"data": {"objectSelectByTypeAndSlug": verified_game("game-deadpool", "deadpool", "Deadpool")}}),
            ),
            graphql_json(trailers_reply("game-deadpool", "deadpool", items)),
        ]);
        let result = find_trailer(&http, "Deadpool", None).await.unwrap();
        http.assert_drained();
        assert_eq!(result["name"], "Deadpool Official Trailer");
    }

    #[tokio::test]
    async fn ign_trailer_listing_limit_and_asset_candidate_limit_are_enforced() {
        let game_id = "game-deadpool";
        let mut items = Vec::new();
        for index in 0..TRAILER_LISTING_MAX_ITEMS {
            items.push(trailer_item(
                game_id,
                &format!("video-{index}"),
                &format!("/videos/deadpool-trailer-{index}"),
                "Deadpool Official Trailer",
                json!([]),
            ));
        }
        // Item past TRAILER_LISTING_MAX_ITEMS is ignored even if it has valid assets.
        items.push(trailer_item(
            game_id,
            "video-past-cap",
            "/videos/deadpool-trailer-past-cap",
            "Deadpool Official Launch Trailer",
            json!([{"url": "https://assets14.ign.com/deadpool.mp4", "height": 720}]),
        ));
        let http = Http::fixtures(vec![
            graphql_json(search_reply(vec![search_node(
                "Deadpool", "deadpool", game_id,
            )])),
            graphql_json(
                json!({"data": {"objectSelectByTypeAndSlug": verified_game(game_id, "deadpool", "Deadpool")}}),
            ),
            graphql_json(trailers_reply(game_id, "deadpool", items)),
        ]);
        assert!(find_trailer(&http, "Deadpool", None).await.is_none());
        http.assert_drained();

        let mut assets = Vec::new();
        for height in 360..370 {
            assets.push(json!({"url": format!("https://assets14.ign.com/{height}.mp4"), "height": height, "format": "mp4"}));
        }
        let filtered = page_assets(&Value::Array(assets));
        assert_eq!(filtered.len(), TRAILER_VIDEO_MAX_ASSETS);
        assert_eq!(filtered[0]["height"], 369);
        let duplicate_url = "https://assets14.ign.com/duplicate.mp4";
        let duplicate = page_assets(&json!([
            {"url": duplicate_url, "height": 359, "format": "mp4"},
            {"url": duplicate_url, "height": 720, "format": "mp4"}
        ]));
        assert_eq!(duplicate.len(), 1);
        assert_eq!(duplicate[0]["height"], 720);
        let boundaries = page_assets(&json!([
            {"url": "https://assets14.ign.com/low.mp4", "height": 360, "format": "mp4"},
            {"url": "https://assets14.ign.com/high.mp4", "height": 4320, "format": "mp4"},
            {"url": "https://assets14.ign.com/too-low.mp4", "height": 359, "format": "mp4"},
            {"url": "https://assets14.ign.com/too-high.mp4", "height": 4321, "format": "mp4"},
            {"url": "https://assets14.ign.com/bool.mp4", "height": true, "format": "mp4"},
            {"url": "https://assets14.ign.com/float.mp4", "height": 720.0, "format": "mp4"}
        ]));
        assert_eq!(
            boundaries
                .iter()
                .map(|asset| asset["height"].as_i64().unwrap())
                .collect::<Vec<_>>(),
            vec![4320, 360]
        );
    }

    #[tokio::test]
    async fn ign_trailer_lookup_uses_saved_game_identity_after_shortcut_rename() {
        let video_id = "33333333-3333-4333-8333-333333333333";
        let http = Http::fixtures(vec![
            graphql_json(
                json!({"data": {"objectSelectByTypeAndSlug": verified_game("game-bloodborne", "bloodborne", "Bloodborne")}}),
            ),
            graphql_json(trailers_reply(
                "game-bloodborne",
                "bloodborne",
                vec![trailer_item(
                    "game-bloodborne",
                    video_id,
                    "/videos/bloodborne-story-trailer",
                    "Bloodborne Story Trailer",
                    json!([
                        {"url": "https://assets14.ign.com/bloodborne.mp4", "height": 720}
                    ]),
                )],
            )),
        ]);
        let result = find_trailer(
            &http,
            "A custom shortcut name",
            Some("https://www.ign.com/games/bloodborne"),
        )
        .await
        .unwrap();
        http.assert_drained();
        assert_eq!(result["name"], "Bloodborne Story Trailer");
    }

    #[tokio::test]
    async fn ign_trailer_network_errors_and_empty_feed_return_null() {
        let http = Http::fixtures(vec![Fixture {
            method: Method::POST,
            url: IGN_GRAPHQL_URL.to_owned(),
            result: Err("connection failed".into()),
        }]);
        assert!(find_trailer(&http, "Deadpool", None).await.is_none());
        http.assert_drained();

        let identity = || {
            vec![
                graphql_json(search_reply(vec![search_node(
                    "Deadpool",
                    "deadpool",
                    "game-deadpool",
                )])),
                graphql_json(
                    json!({"data": {"objectSelectByTypeAndSlug": verified_game("game-deadpool", "deadpool", "Deadpool")}}),
                ),
            ]
        };
        let mut fixtures = identity();
        fixtures.push(graphql_json(trailers_reply("game-deadpool", "deadpool", Vec::new())));
        let http = Http::fixtures(fixtures);
        assert!(find_trailer(&http, "Deadpool", None).await.is_none());
        http.assert_drained();

        let mut fixtures = identity();
        fixtures.push(graphql_error(b"unavailable".to_vec()));
        let http = Http::fixtures(fixtures);
        assert!(find_trailer(&http, "Deadpool", None).await.is_none());
        http.assert_drained();
    }

    #[tokio::test]
    async fn ign_trailer_lookup_treats_empty_saved_url_as_missing() {
        let http = Http::fixtures(vec![graphql_json(search_reply(Vec::new()))]);
        assert!(find_trailer(&http, "Deadpool", Some("")).await.is_none());
        http.assert_drained();
    }

    #[tokio::test]
    async fn ign_trailer_consumer_enforces_graphql_body_bounds() {
        let video_id = "11111111-1111-4111-8111-111111111111";
        let reply = trailers_reply(
            "game-deadpool",
            "deadpool",
            vec![trailer_item(
                "game-deadpool",
                video_id,
                "/videos/deadpool-trailer",
                "Deadpool Official Trailer",
                json!([{"url": "https://assets14.ign.com/deadpool.mp4", "height": 720}]),
            )],
        );
        let graphql_fixtures = || {
            vec![
                graphql_json(search_reply(vec![search_node(
                    "Deadpool",
                    "deadpool",
                    "game-deadpool",
                )])),
                graphql_json(
                    json!({"data": {"objectSelectByTypeAndSlug": verified_game("game-deadpool", "deadpool", "Deadpool")}}),
                ),
            ]
        };

        let mut exact_body = serde_json::to_vec(&reply).unwrap();
        exact_body.resize(IGN_GRAPHQL_MAX_BYTES, b' ');
        let mut fixtures = graphql_fixtures();
        fixtures.push(graphql_fixture(200, exact_body));
        let http = Http::fixtures(fixtures);
        assert!(find_trailer(&http, "Deadpool", None).await.is_some());
        http.assert_drained();

        let mut oversized_body = serde_json::to_vec(&reply).unwrap();
        oversized_body.resize(IGN_GRAPHQL_MAX_BYTES + 1, b' ');
        let mut fixtures = graphql_fixtures();
        fixtures.push(graphql_fixture(200, oversized_body));
        let http = Http::fixtures(fixtures);
        assert!(find_trailer(&http, "Deadpool", None).await.is_none());
        http.assert_drained();
    }

    #[test]
    fn ign_canonical_video_page_url_rejects_external_origins() {
        assert_eq!(
            canonical_video_page_url("/videos/deadpool-trailer"),
            "https://www.ign.com/videos/deadpool-trailer"
        );
        assert!(
            canonical_video_page_url("https://evil.example/videos/deadpool-trailer").is_empty()
        );
        assert!(
            canonical_video_page_url("/videos/deadpool-trailer?redirect=1").is_empty()
        );
    }

    #[test]
    fn ign_canonical_page_and_asset_validators_reject_untrusted_origins_and_limits() {
        for url in [
            "http://www.ign.com/games/deadpool",
            "https://www.ign.com.evil.example/games/deadpool",
            "https://user@www.ign.com/games/deadpool",
            "https://www.ign.com:444/games/deadpool",
        ] {
            assert!(!is_ign_page_url(url));
            assert!(canonical_game_slug(Some(url)).is_empty());
        }
        assert_eq!(
            canonical_game_slug(Some("https://www.ign.com/games/deadpool")),
            "deadpool"
        );
        assert!(
            canonical_game_slug(Some("https://www.ign.com/games/deadpool/../bloodborne"))
                .is_empty()
        );
        assert!(
            canonical_game_slug(Some(
                "https://www.ign.com/games/deadpool?redirect=elsewhere"
            ))
            .is_empty()
        );
        assert_eq!(
            canonical_mp4_url("https://assets14.ign.com/video/a.mp4?x=1").as_deref(),
            Some("https://assets14.ign.com/video/a.mp4?x=1")
        );
        assert_eq!(
            canonical_mp4_url(&format!(
                "https://assets14.ign.com/a.mp4?{}",
                "x".repeat(2048)
            ))
            .is_some(),
            true
        );
        assert_eq!(
            canonical_mp4_url(&format!(
                "https://assets14.ign.com/a.mp4?{}",
                "x".repeat(2049)
            )),
            None
        );
        assert_eq!(
            canonical_mp4_url("https://user@assets14.ign.com/a.mp4"),
            None
        );
        assert_eq!(
            canonical_mp4_url("https://assets14.ign.com:444/a.mp4"),
            None
        );
    }

    #[test]
    fn ign_slug_candidates_and_title_scores_preserve_known_provider_rules() {
        assert_eq!(
            slug_candidates("James Bond Blood Stone"),
            vec!["james-bond-007-blood-stone", "james-bond-blood-stone"]
        );
        assert_eq!(
            slug_candidates("The Sample Game of the Year"),
            vec!["sample"]
        );
        assert_eq!(
            slug_candidates("Released as The Old Game"),
            vec!["released-as-old-game", "released-as-old"]
        );
        assert!(slug_candidates("The Game of the Year Edition").is_empty());
        assert!(
            trailer_title_score(
                &[title_tokens("Sonic Unleashed")],
                "Sonic Unleashed Xbox 360 Trailer - New Sonic",
                false
            )
            .is_some()
        );
        assert!(
            trailer_title_score(
                &[title_tokens("Hades")],
                "Hades - v1.0 Launch Trailer",
                false
            )
            .is_some()
        );
        assert!(
            trailer_title_score(
                &[title_tokens("Deadpool")],
                "Deadpool Pinball Trailer",
                false
            )
            .is_none()
        );
        assert!(
            trailer_title_score(
                &[title_tokens("Metroid Prime Remastered")],
                "Metroid Prime Remastered Reveal Trailer",
                false
            )
            .is_some()
        );
        assert!(
            trailer_title_score(
                &[title_tokens("Metroid Prime")],
                "Metroid Prime 4 Reveal Trailer",
                false
            )
            .is_none()
        );
    }

    #[tokio::test]
    async fn ign_trailer_consumer_matches_paired_releases_and_accented_titles() {
        let violet_objects = json!([
            named_object("game-violet", "Pokemon Violet", Some("Pokemon Violet"), &[]),
            named_object("game-scarlet", "Pokemon Scarlet", Some("Pokemon Scarlet"), &[]),
        ]);
        let violet = find_trailer_from_feed(
            "Pokemon Violet",
            named_search_node(
                "Pokemon Violet",
                Some("Pokemon Violet"),
                &[],
                "pokemon-violet",
                "game-violet",
            ),
            named_game(
                "game-violet",
                "pokemon-violet",
                "Pokemon Violet",
                Some("Pokemon Violet"),
                &[],
            ),
            paired_trailer(
                "video-violet",
                "/videos/pokemon-scarlet-and-violet-launch-trailer",
                "Pokemon Scarlet and Pokemon Violet - Official Launch Trailer",
                "game-scarlet",
                violet_objects,
            ),
        )
        .await
        .unwrap();
        assert_eq!(
            violet["name"],
            "Pokemon Scarlet and Pokemon Violet - Official Launch Trailer"
        );

        let moon_objects = json!([
            named_object(
                "game-ultra-moon",
                "Pokemon Ultra Moon Version",
                Some("Pokemon Ultra Moon"),
                &[],
            ),
            named_object(
                "game-ultra-sun",
                "Pokemon Ultra Sun Version",
                Some("Pokemon Ultra Sun"),
                &[],
            ),
        ]);
        let moon = find_trailer_from_feed(
            "Pokemon Ultra Moon",
            named_search_node(
                "Pokemon Ultra Moon Version",
                Some("Pokemon Ultra Moon"),
                &[],
                "pokemon-ultra-moon",
                "game-ultra-moon",
            ),
            named_game(
                "game-ultra-moon",
                "pokemon-ultra-moon",
                "Pokemon Ultra Moon Version",
                Some("Pokemon Ultra Moon"),
                &[],
            ),
            paired_trailer(
                "video-ultra",
                "/videos/pokemon-ultra-sun-and-moon-launch-trailer",
                "Pokemon Ultra Sun and Ultra Moon Official Launch Trailer",
                "game-ultra-sun",
                moon_objects,
            ),
        )
        .await
        .unwrap();
        assert_eq!(
            moon["name"],
            "Pokemon Ultra Sun and Ultra Moon Official Launch Trailer"
        );

        let white_objects = json!([
            named_object(
                "game-white-2",
                "Pokemon White Version 2",
                Some("Pokemon White 2"),
                &[],
            ),
            named_object(
                "game-black-2",
                "Pokemon Black Version 2",
                Some("Pokemon Black 2"),
                &[],
            ),
        ]);
        let white = find_trailer_from_feed(
            "Pokemon White 2",
            named_search_node(
                "Pokemon White Version 2",
                Some("Pokemon White 2"),
                &[],
                "pokemon-white-2",
                "game-white-2",
            ),
            named_game(
                "game-white-2",
                "pokemon-white-2",
                "Pokemon White Version 2",
                Some("Pokemon White 2"),
                &[],
            ),
            paired_trailer(
                "video-white-2",
                "/videos/pokemon-black-2-and-white-2-trailer",
                "Pokemon Black 2 and White 2 - First Trailer",
                "game-black-2",
                white_objects,
            ),
        )
        .await
        .unwrap();
        assert_eq!(white["name"], "Pokemon Black 2 and White 2 - First Trailer");

        let x_objects = json!([
            named_object("game-x", "Pokemon X", Some("Pokemon X"), &[]),
            named_object("game-y", "Pokemon Y", Some("Pokemon Y"), &[]),
        ]);
        for (game_title, own_id, own_slug, trailer_title) in [
            (
                "Pokemon X",
                "game-x",
                "pokemon-x",
                "Pokemon X/Y - Diancie Trailer",
            ),
            (
                "Pokemon Y",
                "game-y",
                "pokemon-y",
                "Pokemon X Version, Pokemon Y Version Battle Trailer",
            ),
        ] {
            let primary_id = if own_id == "game-x" { "game-y" } else { "game-x" };
            let result = find_trailer_from_feed(
                game_title,
                named_search_node(game_title, Some(game_title), &[], own_slug, own_id),
                named_game(own_id, own_slug, game_title, Some(game_title), &[]),
                paired_trailer(
                    &format!("video-{own_slug}"),
                    &format!("/videos/{own_slug}-trailer"),
                    trailer_title,
                    primary_id,
                    x_objects.clone(),
                ),
            )
            .await
            .unwrap();
            assert_eq!(result["name"], trailer_title);
        }

        let sword = find_trailer_from_feed(
            "Pokemon Sword",
            named_search_node("Pokémon Sword", None, &[], "pokemon-sword", "game-sword"),
            named_game("game-sword", "pokemon-sword", "Pokémon Sword", None, &[]),
            trailer_item(
                "game-sword",
                "video-sword",
                "/videos/pokemon-sword-trailer",
                "Pokémon Sword - Sirfetch’d Trailer",
                json!([{"url": "https://assets14.ign.com/sword.mp4", "height": 720}]),
            ),
        )
        .await
        .unwrap();
        assert_eq!(sword["name"], "Pokémon Sword - Sirfetch’d Trailer");
    }

    #[tokio::test]
    async fn ign_trailer_consumer_rejects_unpaired_siblings_and_dlc() {
        let violet_search = || {
            named_search_node(
                "Pokemon Violet",
                Some("Pokemon Violet"),
                &[],
                "pokemon-violet",
                "game-violet",
            )
        };
        let violet_game = || {
            named_game(
                "game-violet",
                "pokemon-violet",
                "Pokemon Violet",
                Some("Pokemon Violet"),
                &[],
            )
        };
        let three_objects = json!([
            named_object("game-violet", "Pokemon Violet", Some("Pokemon Violet"), &[]),
            named_object("game-scarlet", "Pokemon Scarlet", Some("Pokemon Scarlet"), &[]),
            named_object("game-extra", "Pokemon Extra", Some("Pokemon Extra"), &[]),
        ]);
        assert!(
            find_trailer_from_feed(
                "Pokemon Violet",
                violet_search(),
                violet_game(),
                paired_trailer(
                    "video-three",
                    "/videos/pokemon-three-trailer",
                    "Pokemon Scarlet and Pokemon Violet - Official Launch Trailer",
                    "game-scarlet",
                    three_objects,
                ),
            )
            .await
            .is_none()
        );

        let pair_objects = json!([
            named_object("game-violet", "Pokemon Violet", Some("Pokemon Violet"), &[]),
            named_object("game-scarlet", "Pokemon Scarlet", Some("Pokemon Scarlet"), &[]),
        ]);
        assert!(
            find_trailer_from_feed(
                "Pokemon Violet",
                violet_search(),
                violet_game(),
                paired_trailer(
                    "video-scarlet",
                    "/videos/pokemon-scarlet-trailer",
                    "Pokemon Scarlet - Official Launch Trailer",
                    "game-scarlet",
                    pair_objects.clone(),
                ),
            )
            .await
            .is_none()
        );

        assert!(
            find_trailer_from_feed(
                "Pokemon Violet",
                violet_search(),
                violet_game(),
                paired_trailer(
                    "video-dlc",
                    "/videos/pokemon-dlc-trailer",
                    "Pokemon Scarlet and Pokemon Violet - DLC Trailer",
                    "game-violet",
                    pair_objects,
                ),
            )
            .await
            .is_none()
        );

        let war_objects = json!([
            named_object("game-gow", "God of War", Some("God of War"), &[]),
            named_object(
                "game-ragnarok",
                "God of War Ragnarok",
                Some("God of War Ragnarok"),
                &[],
            ),
        ]);
        assert!(
            find_trailer_from_feed(
                "God of War",
                named_search_node(
                    "God of War",
                    Some("God of War"),
                    &[],
                    "god-of-war",
                    "game-gow",
                ),
                named_game(
                    "game-gow",
                    "god-of-war",
                    "God of War",
                    Some("God of War"),
                    &[],
                ),
                paired_trailer(
                    "video-ragnarok",
                    "/videos/god-of-war-ragnarok-launch-trailer",
                    "God of War Ragnarok - Official Launch Trailer",
                    "game-ragnarok",
                    war_objects,
                ),
            )
            .await
            .is_none()
        );

        assert!(
            find_trailer_from_feed(
                "Deadpool",
                search_node("Deadpool", "deadpool", "game-deadpool"),
                verified_game("game-deadpool", "deadpool", "Deadpool"),
                trailer_item(
                    "game-deadpool",
                    "video-deadpool-wolverine",
                    "/videos/deadpool-and-wolverine-trailer",
                    "Deadpool and Wolverine - Official Trailer",
                    json!([{"url": "https://assets14.ign.com/deadpool.mp4", "height": 720}]),
                ),
            )
            .await
            .is_none()
        );
    }

    #[tokio::test]
    async fn ign_trailer_consumer_matches_short_and_alternate_names() {
        let gta_search = || {
            named_search_node(
                "Grand Theft Auto VI",
                Some("GTA 6"),
                &["GTA 6", "Grand Theft Auto 6", "GTAVI"],
                "grand-theft-auto-vi",
                "game-gta-6",
            )
        };
        let gta_game = || {
            named_game(
                "game-gta-6",
                "grand-theft-auto-vi",
                "Grand Theft Auto VI",
                Some("GTA 6"),
                &["GTA 6", "Grand Theft Auto 6", "GTAVI"],
            )
        };
        for (title, trailer_title) in [
            (
                "Grand Theft Auto VI",
                "GTA 6 (Grand Theft Auto 6) - Official Launch Trailer",
            ),
            (
                "GTA 6",
                "GTA 6 (Grand Theft Auto VI) - Official Trailer",
            ),
        ] {
            let result = find_trailer_from_feed(
                title,
                gta_search(),
                gta_game(),
                trailer_item(
                    "game-gta-6",
                    "video-gta-6",
                    "/videos/gta-6-trailer",
                    trailer_title,
                    json!([{"url": "https://assets14.ign.com/gta-6.mp4", "height": 1080}]),
                ),
            )
            .await
            .unwrap();
            assert_eq!(result["name"], trailer_title);
        }
    }

    #[tokio::test]
    async fn ign_trailer_consumer_rejects_ambiguous_short_name() {
        let http = Http::fixtures(vec![
            graphql_json(search_reply(vec![
                named_search_node(
                    "The Legend of Zelda: Ocarina of Time",
                    Some("Zelda: Ocarina of Time"),
                    &[],
                    "the-legend-of-zelda-ocarina-of-time",
                    "game-oot-1998",
                ),
                named_search_node(
                    "The Legend of Zelda: Ocarina of Time 3D",
                    Some("Zelda: Ocarina of Time"),
                    &[],
                    "the-legend-of-zelda-ocarina-of-time-3d",
                    "game-oot-3d",
                ),
            ])),
            graphql_json(json!({"data": {"objectSelectByTypeAndSlug": named_game(
                "game-oot-1998",
                "the-legend-of-zelda-ocarina-of-time",
                "The Legend of Zelda: Ocarina of Time",
                Some("Zelda: Ocarina of Time"),
                &[],
            )}})),
            graphql_json(json!({"data": {"objectSelectByTypeAndSlug": named_game(
                "game-oot-3d",
                "the-legend-of-zelda-ocarina-of-time-3d",
                "The Legend of Zelda: Ocarina of Time 3D",
                Some("Zelda: Ocarina of Time"),
                &[],
            )}})),
        ]);
        assert!(
            find_trailer(&http, "Zelda: Ocarina of Time", None)
                .await
                .is_none()
        );
        http.assert_drained();
    }

    #[tokio::test]
    async fn ign_trailer_consumer_allows_event_years_only_with_a_saved_url() {
        let slug = "the-legend-of-zelda-ocarina-of-time";
        let saved_url = format!("https://www.ign.com/games/{slug}");
        let game = || {
            verified_game(
                "game-oot",
                slug,
                "The Legend of Zelda: Ocarina of Time",
            )
        };
        let search = || {
            named_search_node(
                "The Legend of Zelda: Ocarina of Time",
                None,
                &[],
                slug,
                "game-oot",
            )
        };
        let trailer = |title: &str| {
            trailer_item(
                "game-oot",
                "video-oot",
                "/videos/ocarina-of-time-trailer",
                title,
                json!([{"url": "https://assets14.ign.com/oot.mp4", "height": 1080}]),
            )
        };
        let event_title =
            "The Legend of Zelda: Ocarina of Time - Official Announcement Trailer | Nintendo Direct June 2026";
        let late_year_title =
            "The Legend of Zelda: Ocarina of Time - Official Trailer 2026";

        let http = Http::fixtures(vec![
            graphql_json(json!({"data": {"objectSelectByTypeAndSlug": game()}})),
            graphql_json(trailers_reply("game-oot", slug, vec![trailer(event_title)])),
        ]);
        let result = find_trailer(
            &http,
            "The Legend of Zelda: Ocarina of Time",
            Some(&saved_url),
        )
        .await
        .unwrap();
        http.assert_drained();
        assert_eq!(result["name"], event_title);

        assert!(
            find_trailer_from_feed(
                "The Legend of Zelda: Ocarina of Time",
                search(),
                game(),
                trailer(event_title),
            )
            .await
            .is_none()
        );

        let http = Http::fixtures(vec![
            graphql_json(json!({"data": {"objectSelectByTypeAndSlug": game()}})),
            graphql_json(trailers_reply(
                "game-oot",
                slug,
                vec![trailer(late_year_title)],
            )),
        ]);
        assert!(
            find_trailer(
                &http,
                "The Legend of Zelda: Ocarina of Time",
                Some(&saved_url),
            )
            .await
            .is_none()
        );
        http.assert_drained();

        assert!(
            find_trailer_from_feed(
                "The Legend of Zelda: Ocarina of Time",
                search(),
                game(),
                trailer(late_year_title),
            )
            .await
            .is_none()
        );
    }

    #[tokio::test]
    async fn ign_trailer_consumer_prefers_own_primary_on_equal_scores() {
        let objects = json!([
            named_object("game-violet", "Pokemon Violet", Some("Pokemon Violet"), &[]),
            named_object("game-scarlet", "Pokemon Scarlet", Some("Pokemon Scarlet"), &[]),
        ]);
        let assets = json!([{"url": "https://assets14.ign.com/violet.mp4", "height": 1080}]);
        let mut sibling = trailer_item(
            "game-scarlet",
            "video-sibling",
            "/videos/pokemon-pair-sibling-trailer",
            "Pokemon Scarlet and Pokemon Violet - Official Launch Trailer",
            assets.clone(),
        );
        sibling["content"]["objects"] = objects.clone();
        let mut own = trailer_item(
            "game-violet",
            "video-own",
            "/videos/pokemon-pair-own-trailer",
            "Pokemon Scarlet and Pokemon Violet - Launch Official Trailer",
            assets,
        );
        own["content"]["objects"] = objects;
        let http = Http::fixtures(vec![
            graphql_json(search_reply(vec![named_search_node(
                "Pokemon Violet",
                Some("Pokemon Violet"),
                &[],
                "pokemon-violet",
                "game-violet",
            )])),
            graphql_json(json!({"data": {"objectSelectByTypeAndSlug": named_game(
                "game-violet",
                "pokemon-violet",
                "Pokemon Violet",
                Some("Pokemon Violet"),
                &[],
            )}})),
            graphql_json(trailers_reply(
                "game-violet",
                "pokemon-violet",
                vec![sibling, own],
            )),
        ]);
        let result = find_trailer(&http, "Pokemon Violet", None)
            .await
            .unwrap();
        http.assert_drained();
        assert_eq!(
            result["name"],
            "Pokemon Scarlet and Pokemon Violet - Launch Official Trailer"
        );
    }

    #[tokio::test]
    async fn ign_trailer_consumer_rejects_expansion_pairs() {
        let objects = json!([
            named_object(
                "game-world",
                "Monster Hunter World",
                Some("Monster Hunter World"),
                &["Monster Hunter: Iceborne"],
            ),
            named_object(
                "game-iceborne",
                "Monster Hunter: Iceborne",
                Some("Monster Hunter Iceborne"),
                &["Monster Hunter World: Iceborne"],
            ),
        ]);
        assert!(
            find_trailer_from_feed(
                "Monster Hunter World",
                named_search_node(
                    "Monster Hunter World",
                    Some("Monster Hunter World"),
                    &["Monster Hunter: Iceborne"],
                    "monster-hunter-world",
                    "game-world",
                ),
                named_game(
                    "game-world",
                    "monster-hunter-world",
                    "Monster Hunter World",
                    Some("Monster Hunter World"),
                    &["Monster Hunter: Iceborne"],
                ),
                paired_trailer(
                    "video-iceborne",
                    "/videos/monster-hunter-world-iceborne-reveal-trailer",
                    "Monster Hunter: World - Iceborne Reveal Trailer",
                    "game-iceborne",
                    objects,
                ),
            )
            .await
            .is_none()
        );
    }

    #[tokio::test]
    async fn ign_trailer_consumer_prefers_main_name_matches_over_higher_scoring_alts() {
        let assets = json!([{"url": "https://assets14.ign.com/dark-souls.mp4", "height": 1080}]);
        let http = Http::fixtures(vec![
            graphql_json(search_reply(vec![named_search_node(
                "Dark Souls III",
                Some("Dark Souls III"),
                &["Dark Souls 3"],
                "dark-souls-iii",
                "game-dark-souls-3",
            )])),
            graphql_json(json!({"data": {"objectSelectByTypeAndSlug": named_game(
                "game-dark-souls-3",
                "dark-souls-iii",
                "Dark Souls III",
                Some("Dark Souls III"),
                &["Dark Souls 3"],
            )}})),
            graphql_json(trailers_reply(
                "game-dark-souls-3",
                "dark-souls-iii",
                vec![
                    trailer_item(
                        "game-dark-souls-3",
                        "video-alt",
                        "/videos/dark-souls-3-ashes-of-ariandel-trailer",
                        "Dark Souls 3 Official Ashes of Ariandel Launch Trailer",
                        assets.clone(),
                    ),
                    trailer_item(
                        "game-dark-souls-3",
                        "video-main",
                        "/videos/dark-souls-iii-official-trailer",
                        "Dark Souls III - Official Trailer",
                        assets,
                    ),
                ],
            )),
        ]);
        let result = find_trailer(&http, "Dark Souls III", None)
            .await
            .unwrap();
        http.assert_drained();
        assert_eq!(result["name"], "Dark Souls III - Official Trailer");
    }

    #[tokio::test]
    async fn ign_trailer_consumer_prefers_main_name_search_result_over_alt() {
        let http = Http::fixtures(vec![
            graphql_json(search_reply(vec![
                named_search_node(
                    "Deadpool Special",
                    None,
                    &["Deadpool"],
                    "deadpool-special",
                    "game-deadpool-special",
                ),
                named_search_node(
                    "Deadpool",
                    Some("Deadpool"),
                    &[],
                    "deadpool",
                    "game-deadpool",
                ),
            ])),
            graphql_json(json!({"data": {"objectSelectByTypeAndSlug": named_game(
                "game-deadpool",
                "deadpool",
                "Deadpool",
                Some("Deadpool"),
                &[],
            )}})),
            graphql_json(trailers_reply(
                "game-deadpool",
                "deadpool",
                vec![trailer_item(
                    "game-deadpool",
                    "video-deadpool",
                    "/videos/deadpool-official-trailer",
                    "Deadpool Official Trailer",
                    json!([{"url": "https://assets14.ign.com/deadpool.mp4", "height": 720}]),
                )],
            )),
        ]);
        let result = find_trailer(&http, "Deadpool", None).await.unwrap();
        http.assert_drained();
        assert_eq!(result["name"], "Deadpool Official Trailer");
    }

    #[tokio::test]
    async fn ign_trailer_consumer_rejects_one_word_alt_name_fallback() {
        let http = Http::fixtures(vec![graphql_json(search_reply(vec![
            named_search_node(
                "The Legend of Zelda: Breath of the Wild",
                None,
                &["Zelda"],
                "the-legend-of-zelda-breath-of-the-wild",
                "game-botw",
            ),
        ]))]);
        assert!(find_trailer(&http, "Zelda", None).await.is_none());
        http.assert_drained();
    }
}
