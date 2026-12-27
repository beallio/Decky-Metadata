use crate::matching::{
    self, as_number, casefold, clean_game_title, clean_html_text, https_url,
    normalize_description_text, py_string, py_truthy, safe_int,
};
use serde_json::{Map, Value, json};

pub fn now() -> i64 {
    chrono::Utc::now().timestamp()
}

/// Root map of app IDs whose metadata the user removed (issue #3). Automatic matching — the
/// page-view IGN fetch, the passive news refresh and the missing-metadata scan — skips them
/// until the user picks metadata again or clears the cache.
pub const REMOVED: &str = "removed_metadata";

pub fn removed_by_user(data: &Value, key: &str) -> bool {
    data[REMOVED].get(key).is_some()
}

pub async fn remove(state: &crate::state::AppState, app_id: &Value) -> Result<Value, String> {
    let key = py_string(app_id);
    let key_for_playtime = key.clone();
    let result = state
        .change(|transaction| {
            transaction.remove(&["metadata", &key])?;
            transaction.set(&[REMOVED, &key], now().into())?;
            Ok(transaction
                .get(&["metadata"])
                .cloned()
                .unwrap_or_else(|| json!({})))
        })
        .await?;
    let _ = state
        .playtime
        .db
        .with_conn(move |connection| {
            crate::playtime::db::identity::sync_metadata_record(connection, &key_for_playtime, None)
        })
        .await;
    Ok(result)
}

pub fn integer(value: &Value) -> Option<i64> {
    match value {
        Value::Bool(value) => Some(i64::from(*value)),
        Value::Number(value) => value.as_i64().or_else(|| {
            value
                .as_f64()
                .filter(|n| n.is_finite() && *n >= i64::MIN as f64 && *n < i64::MAX as f64)
                .map(|n| n as i64)
        }),
        Value::String(value) => {
            crate::storage::parse_python_integer(value).and_then(|value| i64::try_from(value).ok())
        }
        _ => None,
    }
}

fn number_integer(value: &Value, fallback: f64) -> Result<Value, String> {
    let number = as_number(value, fallback).trunc();
    if !number.is_finite() {
        return Err("cannot convert non-finite number to integer".into());
    }
    if number >= i64::MIN as f64 && number < i64::MAX as f64 {
        return Ok(json!(number as i64));
    }
    serde_json::from_str(&format!("{number:.0}")).map_err(|error| error.to_string())
}

pub fn text(value: &Value) -> String {
    if py_truthy(value) {
        py_string(value)
    } else {
        String::new()
    }
}

fn each(value: &Value, mut visit: impl FnMut(&Value)) -> Result<(), String> {
    if !py_truthy(value) {
        return Ok(());
    }
    match value {
        Value::Array(items) => items.iter().for_each(visit),
        Value::Object(items) => items
            .keys()
            .for_each(|key| visit(&Value::String(key.clone()))),
        Value::String(text) => text
            .chars()
            .for_each(|c| visit(&Value::String(c.to_string()))),
        _ => return Err("metadata list field is not iterable".into()),
    }
    Ok(())
}

fn names(value: &Value) -> Result<Vec<String>, String> {
    let mut names = Vec::new();
    each(value, |item| {
        let name = py_string(item).trim().to_owned();
        if !name.is_empty() {
            names.push(name);
        }
    })?;
    Ok(names)
}

fn people(value: &Value) -> Vec<Value> {
    value
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|item| {
            let (name, url) = match item {
                Value::String(name) => (name.trim().to_owned(), String::new()),
                Value::Object(_) => (
                    text(&item["name"]).trim().to_owned(),
                    text(&item["url"]).trim().to_owned(),
                ),
                _ => return None,
            };
            (!name.is_empty()).then(|| json!({"name":name,"url":url}))
        })
        .collect()
}

pub fn screenshots(value: &Value) -> Result<Vec<Value>, String> {
    let mut result = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for item in value
        .as_array()
        .into_iter()
        .flatten()
        .filter(|item| item.is_object())
    {
        let url = https_url(text(&item["url"]).trim());
        if url.is_empty() || !seen.insert(url.clone()) {
            continue;
        }
        let mut row = json!({"id":if py_truthy(&item["id"]) {text(&item["id"])} else {url.clone()},
            "url":url,"caption":clean_html_text(&text(&item["caption"])),
            "width":number_integer(&item["width"],0.0)?,"height":number_integer(&item["height"],0.0)?});
        let author = clean_html_text(&text(&item["author"]));
        if !author.is_empty() {
            row["author"] = author.into();
        }
        let link = https_url(text(&item["link"]).trim());
        if !link.is_empty() {
            row["link"] = link.into();
        }
        result.push(row);
        if result.len() == 30 {
            break;
        }
    }
    Ok(result)
}

pub fn is_delisted(index: &Value, appid: i64) -> bool {
    index["apps"].as_array().into_iter().flatten().any(|row| {
        row.as_array()
            .and_then(|row| row.first())
            .and_then(safe_int)
            == Some(appid)
    })
}

/// Provider-owned compatibility fields, with the highest value each platform defines.
/// SteamOS has no Verified level: its highest value is 2.
const COMPAT_FIELDS: [(&str, i64); 4] = [
    ("deck_compat_category", 3),
    ("steamos_compat_category", 2),
    ("steam_machine_compat_category", 3),
    ("steam_frame_compat_category", 3),
];

fn valid_news_check(value: &Value) -> Option<Value> {
    let appid = safe_int(&value["appid"]).filter(|id| *id > 0)?;
    let language = value["language"]
        .as_str()
        .and_then(crate::providers::steam::known_steam_language)?;
    let newest = value["newest"].as_str().filter(|newest| {
        (1..=32).contains(&newest.len()) && newest.bytes().all(|byte| byte.is_ascii_digit())
    })?;
    let full_at = safe_int(&value["full_at"]).filter(|at| *at > 0)?;
    Some(json!({"appid":appid,"language":language,"newest":newest,"full_at":full_at}))
}

/// Whether the saved news is still current: a full download within the last day for the same
/// app and language, and Steam's newest event is still the same.
async fn saved_news_is_current(
    http: &crate::http::Http,
    value: &Value,
    appid: i64,
    language: &str,
) -> Result<bool, String> {
    let Some(check) = valid_news_check(&value["steam_news_check"]) else {
        return Ok(false);
    };
    // Posts can be edited, so a day-old list is downloaded again.
    let age = now() - check["full_at"].as_i64().unwrap_or_default();
    if check["appid"] != json!(appid)
        || check["language"] != json!(language)
        || !(0..86400).contains(&age)
        || safe_int(&value["steam_news_enriched_at"]).unwrap_or_default() <= 0
        || sanitize_news(&value["steam_news"])?.is_empty()
    {
        return Ok(false);
    }
    let newest = crate::providers::steam::newest_partner_event_gid(http, appid, language).await;
    Ok(newest.as_deref() == check["newest"].as_str())
}

pub fn sanitize(value: &Value, index: &Value) -> Result<Value, String> {
    if !value.is_object() {
        return Err("metadata must be an object".into());
    }
    let mut categories = Vec::new();
    each(&value["store_categories"], |item| {
        if let Some(category) = integer(item) {
            let category = if category == 392 { 39 } else { category };
            if !categories.contains(&category) {
                categories.push(category);
            }
        }
    })?;
    let mut dlc = Vec::new();
    for item in value["steam_dlc_appids"].as_array().into_iter().flatten() {
        if !item.is_i64() && !item.is_u64() && !item.is_string() {
            continue;
        }
        if let Some(appid) = integer(item).filter(|n| *n > 0) {
            if !dlc.contains(&appid) {
                dlc.push(appid);
            }
        }
    }
    let has_points_shop = value["has_points_shop"]
        .as_bool()
        .unwrap_or_else(|| categories.contains(&29));
    let rating = (!value["rating"].is_null())
        .then(|| as_number(&value["rating"], f64::NAN))
        .filter(|n| n.is_finite())
        .map(|n| n.round_ties_even().clamp(0.0, 100.0) as i64);
    let release = matching::normalize_release_date(&value["release_date"]);
    if !value["release_date"].is_null()
        && (!value["release_date"].is_string()
            || value["release_date"].as_str() != release.as_deref())
    {
        return Err("invalid_release_date".into());
    }
    let category = integer(&value["deck_compat_category"]).filter(|n| (0..=3).contains(n));
    let compat_override = if value["deck_compat_override"] == "valve" {
        json!("valve")
    } else {
        json!(integer(&value["deck_compat_override"]).filter(|n| (0..=3).contains(n)))
    };
    let title = clean_game_title(&text(&value["title"]));
    let description = normalize_description_text(&text(&value["description"]));
    let short = normalize_description_text(&text(&value["short_description"]));
    let appid = safe_int(&value["steam_appid"]);
    let name = value["steam_store_name"]
        .as_str()
        .filter(|name| !name.is_empty() && !name.contains('\0') && name.chars().count() <= 512)
        .map(clean_game_title)
        .unwrap_or_default();
    let state = text(&value["steam_store_state"]).trim().to_lowercase();
    let state = if ["available", "delisted", "unknown"].contains(&state.as_str()) {
        state
    } else {
        "unknown".into()
    };
    let state = if state == "unknown" && appid.is_some_and(|id| id != 0 && is_delisted(index, id)) {
        "delisted".to_owned()
    } else {
        state
    };
    let mut result = json!({
        "title":title,"id":if py_truthy(&value["id"]) {value["id"].clone()} else {json!(title)},
        "source":if py_truthy(&value["source"]) {value["source"].clone()} else {json!("Manual")},
        "source_url":text(&value["source_url"]),"description":description,
        "short_description":if short.is_empty() {description} else {short},
        "developers":people(&value["developers"]),"publishers":people(&value["publishers"]),
        "rating":rating,"deck_compat_category":category,"deck_compat_override":compat_override,
        "store_categories":categories,"genres":names(&value["genres"])?,"features":names(&value["features"])?,
        "screenshots":screenshots(&value["screenshots"])?,"steam_appid":appid,
        "steam_store_name":name,"steam_dlc_appids":dlc,"has_points_shop":has_points_shop,
        "steam_store_state":state,"steam_store_url":https_url(&text(&value["steam_store_url"])),
        "steam_news":sanitize_news(&value["steam_news"])?,
        "steam_news_enriched_at":number_integer(&value["steam_news_enriched_at"],0.0)?
    });
    // Valve's per-device categories: absent when the record never had a lookup, an explicit
    // null when Valve has no rating. `deck_compat_category` above is always written.
    for &(field, max) in COMPAT_FIELDS.iter().skip(1) {
        if let Some(raw) = value.get(field) {
            result[field] = json!(integer(raw).filter(|n| (0..=max).contains(n)));
        }
    }
    // A record without this field is English; an unknown value is dropped, never coerced.
    if let Some(language) = value["metadata_language"]
        .as_str()
        .and_then(crate::providers::steam::known_steam_language)
    {
        result["metadata_language"] = json!(language);
    }
    if value.get("release_date").is_some() {
        result["release_date"] = json!(release);
    }
    // A user-chosen HowLongToBeat game; omitted when unset or invalid.
    if let Some(id) = safe_int(&value["hltb_game_id"]).filter(|id| *id > 0) {
        result["hltb_game_id"] = json!(id);
    }
    // Player-managed completion flag; omitted when false or absent.
    if value.get("finished").and_then(Value::as_bool) == Some(true) {
        result["finished"] = Value::Bool(true);
    }
    if let Some(check) = valid_news_check(&value["steam_news_check"]) {
        result["steam_news_check"] = check;
    }
    Ok(result)
}

pub fn complete(value: &Value) -> bool {
    if !value.is_object() {
        return false;
    }
    let title = clean_game_title(&text(&value["title"]));
    let source = text(&value["source"]).trim().to_lowercase();
    let description = ["short_description", "description"].iter().any(|field| {
        !normalize_description_text(&text(&value[*field]))
            .trim()
            .is_empty()
    });
    !title.is_empty() && ((!source.is_empty() && source != "manual") || description)
}

pub fn merge_fetched(existing: &Value, fetched: Value) -> Value {
    let mut merged = fetched;
    // IGN text is English and describes no Steam language; an explicit null also stops
    // `prepare_save` from restoring the stored value.
    merged["metadata_language"] = Value::Null;
    if let Some(choice) = existing.get("deck_compat_override") {
        merged["deck_compat_override"] = choice.clone();
    }
    if let Some(choice) = existing.get("hltb_game_id") {
        merged["hltb_game_id"] = choice.clone();
    }
    if existing.get("finished").and_then(Value::as_bool) == Some(true) {
        merged["finished"] = Value::Bool(true);
    }
    if safe_int(&existing["steam_appid"]).is_some_and(|id| id > 0) {
        for key in [
            "steam_appid",
            "steam_store_name",
            "steam_store_url",
            "steam_store_state",
            "deck_compat_category",
            "steamos_compat_category",
            "steam_machine_compat_category",
            "steam_frame_compat_category",
            "steam_news",
            "steam_news_enriched_at",
            "steam_news_check",
        ] {
            if let Some(value) = existing.get(key) {
                merged[key] = value.clone();
            }
        }
    }
    merged
}

pub fn prepare_save(
    existing: &Value,
    mut value: Value,
    preserve_override: bool,
    trusted_appid: Option<i64>,
    index: &Value,
) -> Result<Value, String> {
    if !value.is_object() {
        return Err("metadata must be an object".into());
    }
    if preserve_override || value.get("deck_compat_override").is_none() {
        if let Some(choice) = existing.get("deck_compat_override") {
            value["deck_compat_override"] = choice.clone();
        }
    }
    if value.get("finished").is_none()
        && existing.get("finished").and_then(Value::as_bool) == Some(true)
    {
        value["finished"] = Value::Bool(true);
    }
    // Only a Steam fetch that writes text sends this field (or an IGN fetch sends null).
    // A user save keeps the stored value that describes the text.
    if value.get("metadata_language").is_none() {
        if let Some(language) = existing.get("metadata_language") {
            value["metadata_language"] = language.clone();
        }
    }
    let previous = safe_int(&existing["steam_appid"]);
    let next = safe_int(&value["steam_appid"]);
    let trusted = trusted_appid.is_some_and(|id| id > 0 && Some(id) == next);
    // Provider-owned: only a Steam fetch writes them, so a save keeps the stored values and
    // their absence (a legacy record stays without the per-device keys). The match change
    // below still clears them.
    if !trusted {
        for &(field, _) in &COMPAT_FIELDS {
            match existing.get(field) {
                Some(stored) => value[field] = stored.clone(),
                None => {
                    if let Some(object) = value.as_object_mut() {
                        object.remove(field);
                    }
                }
            }
        }
    }
    if previous.is_some_and(|id| id != 0) && previous != next && !trusted {
        // Explicit null, not absence: the new match was never looked up, so the record must
        // not fall back to the old match's categories.
        for &(field, _) in &COMPAT_FIELDS {
            value[field] = Value::Null;
        }
        // Data fetched for the old Steam app must not describe the new match. The store
        // URL and name stay: the editor sends them for the new ID and enrichment refills them.
        if let Some(object) = value.as_object_mut() {
            for key in [
                "steam_store_state",
                "steam_news",
                "steam_news_enriched_at",
                "steam_news_check",
                "steam_dlc_appids",
                "has_points_shop",
            ] {
                object.remove(key);
            }
        }
    }
    Ok(stamp_updated(existing, sanitize(&value, index)?))
}

/// Sets `updated_at`, but returns the existing record unchanged when nothing else
/// differs, so re-saving the same data skips the settings-file write.
pub(crate) fn stamp_updated(existing: &Value, mut result: Value) -> Value {
    if let Some(previous) = existing.get("updated_at") {
        result["updated_at"] = previous.clone();
        if &result == existing {
            return result;
        }
    }
    result["updated_at"] = now().into();
    result
}

pub fn sanitize_news(value: &Value) -> Result<Vec<Value>, String> {
    use crate::providers::steam;
    let mut result = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for item in value
        .as_array()
        .into_iter()
        .flatten()
        .filter(|item| item.is_object())
    {
        let first_text = |keys: &[&str]| -> String {
            keys.iter()
                .find_map(|key| py_truthy(&item[*key]).then(|| text(&item[*key])))
                .unwrap_or_default()
        };
        let gid = first_text(&["gid", "news_id", "announcement_gid", "event_gid"])
            .trim()
            .to_owned();
        let raw_id = first_text(&[
            "id",
            "gid",
            "news_id",
            "announcement_gid",
            "event_gid",
            "url",
        ])
        .trim()
        .to_owned();
        let title = steam::clean_steam_news_text(&text(&item["title"]));
        let url = https_url(text(&item["url"]).trim());
        if title.is_empty() || url.is_empty() {
            continue;
        }
        let event = if py_truthy(&item["event_type"]) {
            &item["event_type"]
        } else {
            &item["type"]
        };
        let event_type = number_integer(event, 28.0)?;
        let body_source = first_text(&["raw_body", "body", "description", "contents"]);
        let raw_body = steam::steam_news_raw_body(&body_source);
        let canonical = casefold(url.split(['?', '#']).next().unwrap_or_default());
        let summary = if event_type == 12 {
            String::new()
        } else {
            steam::clean_steam_news_text(&first_text(&[
                "summary",
                "contents",
                "raw_body",
                "body",
                "description",
            ]))
        };
        let summary_end = summary
            .char_indices()
            .nth(180)
            .map_or(summary.len(), |(offset, _)| offset);
        let summary_key = casefold(&summary[..summary_end]);
        let key = format!("{}|{}|{}", casefold(&title), canonical, summary_key);
        if !seen.insert(key) {
            continue;
        }
        let mut sources = Vec::new();
        for source in item["image_sources"]
            .as_array()
            .into_iter()
            .flatten()
            .chain([
                &item["image"],
                &item["image_url"],
                &item["preview_image_url"],
            ])
        {
            let raw = text(source);
            let image = steam::steam_partner_asset_url(&raw, "");
            let image = if image.is_empty() {
                https_url(raw.trim())
            } else {
                image
            };
            if !image.is_empty() && !sources.contains(&image) {
                sources.push(image);
            }
        }
        if sources.is_empty() {
            sources = steam::steam_news_image_candidates(&body_source, 0);
        }
        let body = steam::clean_steam_news_text(if body_source.is_empty() {
            &summary
        } else {
            &body_source
        });
        let feed = first_text(&["feedLabel", "feedlabel", "feedname"]);
        result.push(json!({"id":if raw_id.is_empty() {url.clone()} else {raw_id},"gid":gid,"news_id":gid,
            "announcement_gid":if py_truthy(&item["announcement_gid"]) {text(&item["announcement_gid"]).trim().to_owned()} else {gid.clone()},
            "event_gid":if py_truthy(&item["event_gid"]) {text(&item["event_gid"]).trim().to_owned()} else {gid.clone()},
            "event_type":event_type,"type":event_type,"title":title,"url":url,
            "summary":summary.chars().take(900).collect::<String>(),"body":body.chars().take(4000).collect::<String>(),
            "raw_body":raw_body,"image":sources.first().cloned().unwrap_or_default(),"image_sources":sources,
            "author":clean_html_text(&text(&item["author"])),"feedLabel":clean_html_text(if feed.is_empty() {"Steam News"} else {&feed}),
            "date":number_integer(&item["date"],0.0)?}));
        // Without the Steam group that posted it, a post cannot get votes.
        if let (Some(clan @ 1..=0xffff_ffff), Some(row)) =
            (item["clan_account_id"].as_u64(), result.last_mut())
        {
            row["clan_account_id"] = json!(clan);
            for key in ["upvotes", "downvotes"] {
                row[key] = json!(item[key].as_u64().unwrap_or(0));
            }
        }
        if result.len() == 12 {
            break;
        }
    }
    Ok(result)
}

pub async fn sanitize_for(state: &crate::state::AppState, value: &Value) -> Result<Value, String> {
    let index = state.delisted.lock().await;
    sanitize(value, index.as_deref().unwrap_or(&Value::Null))
}

fn metadata_mapping(value: Value) -> Result<Value, String> {
    let entries = match value {
        Value::Array(entries) => entries,
        Value::Object(object) => return Ok(Value::Object(object)),
        _ => return Err("metadata must be an object".into()),
    };
    let mut result = Map::new();
    for entry in entries {
        let Some(pair) = entry.as_array().filter(|pair| pair.len() == 2) else {
            return Err("metadata must be an object".into());
        };
        let key = match &pair[0] {
            Value::Null => "None".to_owned(),
            Value::Bool(value) => {
                if *value {
                    "True".to_owned()
                } else {
                    "False".to_owned()
                }
            }
            Value::Number(value) => value.to_string(),
            Value::String(value) => value.clone(),
            _ => return Err("metadata must be an object".into()),
        };
        result.insert(key, pair[1].clone());
    }
    Ok(Value::Object(result))
}

pub async fn save(
    state: &crate::state::AppState,
    app_id: &Value,
    value: Value,
    preserve_override: bool,
    trusted_appid: Option<i64>,
) -> Result<Value, String> {
    save_guarded(state, app_id, value, preserve_override, trusted_appid, None)
        .await
        .map(|saved| saved.expect("an unguarded save always commits"))
}

/// With `expected`, a background result commits only while the stored record (`Null` when
/// absent) still equals the copy it was computed from; otherwise it returns `None`.
pub async fn save_guarded(
    state: &crate::state::AppState,
    app_id: &Value,
    value: Value,
    preserve_override: bool,
    trusted_appid: Option<i64>,
    expected: Option<&Value>,
) -> Result<Option<Value>, String> {
    let value = metadata_mapping(value)?;
    let key = py_string(app_id);
    let mut storage = state.store().await?;
    if state.cancel.is_cancelled() {
        return Err("backend stopping".into());
    }
    let index = state.delisted.lock().await.clone();
    let saved = storage
        .transaction(|transaction| {
            let existing = transaction.get(&["metadata", &key]).unwrap_or(&Value::Null);
            if expected.is_some_and(|expected| expected != existing) {
                return Ok(None);
            }
            // Guarded saves are automatic (scan, screenshot enrichment); a removal can leave the
            // record unchanged (absent), so the marker itself must also reject them.
            if expected.is_some() && transaction.get(&[REMOVED, &key]).is_some() {
                return Ok(None);
            }
            let cleaned = prepare_save(
                existing,
                value,
                preserve_override,
                trusted_appid,
                index.as_deref().unwrap_or(&Value::Null),
            )?;
            transaction.set(&["metadata", &key], cleaned.clone())?;
            if expected.is_none() && safe_int(&cleaned["steam_appid"]).is_some_and(|id| id > 0) {
                // Only the user's own save of a Steam match lets automatic matching resume.
                transaction.remove(&[REMOVED, &key])?;
            }
            Ok(Some(cleaned))
        })
        .await?;
    drop(storage);
    if let Some(cleaned) = saved.as_ref() {
        let key_for_playtime = key.clone();
        let record_for_playtime = cleaned.clone();
        let _ = state
            .playtime
            .db
            .with_conn(move |connection| {
                crate::playtime::db::identity::sync_metadata_record(
                    connection,
                    &key_for_playtime,
                    Some(&record_for_playtime),
                )
            })
            .await;
        if expected.is_none() {
            sync_finished_to_playtime(
                state,
                &key,
                cleaned.get("finished").and_then(Value::as_bool) == Some(true),
            )
            .await;
        }
    }
    Ok(saved)
}

pub async fn sync_finished_to_playtime(
    state: &crate::state::AppState,
    game_id: &str,
    finished: bool,
) {
    let now_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64;
    let _ = state
        .playtime
        .db
        .set_game_finished(game_id.to_owned(), finished, now_ms)
        .await;
}

/// Reconciles `finished` flags between local `decky_metadata.json` (`metadata` and
/// `steam_overrides`) and the active PlayTime SQLite `game_finished` table so
/// PlayTime sync (Syncthing & Cloudflare R2) replicates finished games across devices.
pub async fn reconcile_finished_with_playtime(
    state: &crate::state::AppState,
) -> Result<usize, String> {
    if state.playtime.db.current_user().is_none() {
        return Ok(0);
    }
    let local_finished = {
        let store = state.store().await?;
        let data = store.data();
        let mut entries: Vec<(String, i64)> = Vec::new();
        if let Some(metadata) = data["metadata"].as_object() {
            for (key, record) in metadata {
                if record.get("finished").and_then(Value::as_bool) == Some(true) {
                    let ts = safe_int(&record["updated_at"]).unwrap_or(1).max(1) * 1000;
                    entries.push((key.clone(), ts));
                }
            }
        }
        if let Some(overrides) = data["steam_overrides"].as_object() {
            for (key, record) in overrides {
                if record.get("finished").and_then(Value::as_bool) == Some(true) {
                    entries.push((key.clone(), 1));
                }
            }
        }
        entries
    };
    let Some(synced_rows) = state
        .playtime
        .db
        .seed_and_read_finished(local_finished)
        .await?
    else {
        return Ok(0);
    };
    let index = state.delisted.lock().await.clone();
    let updated_count = state
        .change(move |transaction| {
            let mut changed = 0usize;
            for (game_id, finished, _updated_at) in synced_rows {
                let Some(parsed_id) =
                    crate::storage::positive_shortcut_app_id(&Value::String(game_id.clone()))
                else {
                    continue;
                };
                let key = parsed_id.to_string();
                if parsed_id < 0x8000_0000 {
                    let current = transaction
                        .get(&["steam_overrides", &key])
                        .and_then(Value::as_object)
                        .cloned()
                        .unwrap_or_default();
                    let was_finished =
                        current.get("finished").and_then(Value::as_bool) == Some(true);
                    if was_finished == finished {
                        continue;
                    }
                    let mut next = current;
                    if finished {
                        next.insert("finished".to_owned(), Value::Bool(true));
                    } else {
                        next.remove("finished");
                    }
                    let normalized =
                        crate::storage::validate_steam_override(&Value::Object(next))?;
                    match normalized {
                        Some(entry) => {
                            transaction.set(&["steam_overrides", &key], entry)?;
                        }
                        None => {
                            transaction.remove(&["steam_overrides", &key])?;
                        }
                    }
                    changed += 1;
                } else {
                    let existing = transaction
                        .get(&["metadata", &key])
                        .cloned()
                        .unwrap_or(Value::Null);
                    let was_finished =
                        existing.get("finished").and_then(Value::as_bool) == Some(true);
                    if was_finished == finished {
                        continue;
                    }
                    let mut updated = match existing.as_object() {
                        Some(object) => object.clone(),
                        None => {
                            if !finished {
                                continue;
                            }
                            let mut created = Map::new();
                            created.insert("title".to_owned(), Value::String(key.clone()));
                            created.insert("source".to_owned(), Value::String("manual".to_owned()));
                            created
                        }
                    };
                    updated.insert("finished".to_owned(), Value::Bool(finished));
                    let cleaned = prepare_save(
                        &existing,
                        Value::Object(updated),
                        true,
                        None,
                        index.as_deref().unwrap_or(&Value::Null),
                    )?;
                    transaction.set(&["metadata", &key], cleaned)?;
                    changed += 1;
                }
            }
            Ok(changed)
        })
        .await?;
    Ok(updated_count)
}

pub async fn set_finished(
    state: &crate::state::AppState,
    app_id: &Value,
    finished: bool,
    title_hint: Option<&str>,
) -> Result<Value, String> {
    let Some(parsed_id) = crate::storage::positive_shortcut_app_id(app_id) else {
        let game_id = app_id
            .as_str()
            .map(str::trim)
            .filter(|id| !id.is_empty() && id.len() <= 128)
            .ok_or_else(|| "invalid_app_id".to_owned())?
            .to_owned();
        if state.playtime.db.current_user().is_none() {
            return Err("playtime_user_unavailable".to_owned());
        }
        let now_ms = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis() as i64)
            .unwrap_or(1)
            .max(1);
        state
            .playtime
            .db
            .set_game_finished(game_id.clone(), finished, now_ms)
            .await?;
        return Ok(json!({
            "kind": "playtime",
            "finished": finished,
            "game_id": game_id,
        }));
    };
    let key = parsed_id.to_string();
    if parsed_id < 0x8000_0000 {
        let key_for_sync = key.clone();
        let saved = state
            .change(move |transaction| {
                let mut next = transaction
                    .get(&["steam_overrides", &key])
                    .and_then(Value::as_object)
                    .cloned()
                    .unwrap_or_default();
                if finished {
                    next.insert("finished".to_owned(), Value::Bool(true));
                } else {
                    next.remove("finished");
                }
                let normalized = crate::storage::validate_steam_override(&Value::Object(next))?;
                match &normalized {
                    Some(entry) => {
                        transaction.set(&["steam_overrides", &key], entry.clone())?;
                    }
                    None => {
                        transaction.remove(&["steam_overrides", &key])?;
                    }
                }
                Ok(normalized.unwrap_or(Value::Null))
            })
            .await?;
        sync_finished_to_playtime(state, &key_for_sync, finished).await;
        return Ok(json!({
            "kind": "steam_override",
            "finished": finished,
            "steam_override": saved,
        }));
    }

    let index = state.delisted.lock().await.clone();
    let key_for_sync = key.clone();
    let fallback_title = title_hint
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .unwrap_or(&key)
        .to_owned();
    let saved = state
        .change(move |transaction| {
            let existing = transaction
                .get(&["metadata", &key])
                .cloned()
                .unwrap_or(Value::Null);
            let mut updated = match existing.as_object() {
                Some(object) => object.clone(),
                None => {
                    if !finished {
                        return Ok(Value::Null);
                    }
                    let mut created = Map::new();
                    created.insert("title".to_owned(), Value::String(fallback_title.clone()));
                    created.insert("source".to_owned(), Value::String("manual".to_owned()));
                    created
                }
            };
            updated.insert("finished".to_owned(), Value::Bool(finished));
            let cleaned = prepare_save(
                &existing,
                Value::Object(updated),
                true,
                None,
                index.as_deref().unwrap_or(&Value::Null),
            )?;
            transaction.set(&["metadata", &key], cleaned.clone())?;
            Ok(cleaned)
        })
        .await?;
    sync_finished_to_playtime(state, &key_for_sync, finished).await;
    Ok(json!({
        "kind": "metadata",
        "finished": finished,
        "metadata": saved,
    }))
}

pub async fn fetch(state: &crate::state::AppState, slug: &str) -> Result<Option<Value>, String> {
    match crate::providers::ign::fetch_metadata(&state.http, slug).await? {
        Some(value) => Ok(Some(sanitize_for(state, &value).await?)),
        None => Ok(None),
    }
}

pub async fn auto_fetch(
    state: &crate::state::AppState,
    title: &str,
) -> Result<Option<Value>, String> {
    match crate::providers::ign::auto_fetch_metadata(&state.http, title).await? {
        Some(value) => Ok(Some(sanitize_for(state, &value).await?)),
        None => Ok(None),
    }
}

async fn save_fetched(
    state: &crate::state::AppState,
    app_id: &Value,
    fetched: Value,
    picked: bool,
) -> Result<Option<Value>, String> {
    let key = py_string(app_id);
    let index = state.delisted.lock().await.clone();
    state
        .change(move |transaction| {
            if transaction.get(&[REMOVED, &key]).is_some() {
                if !picked {
                    return Ok(None);
                }
                transaction.remove(&[REMOVED, &key])?;
            }
            let existing = transaction
                .get(&["metadata", &key])
                .cloned()
                .unwrap_or(Value::Null);
            let merged = merge_fetched(&existing, fetched);
            let cleaned = prepare_save(
                &existing,
                merged,
                false,
                None,
                index.as_deref().unwrap_or(&Value::Null),
            )?;
            transaction.set(&["metadata", &key], cleaned.clone())?;
            Ok(Some(cleaned))
        })
        .await
}

pub async fn apply_fetched(
    state: &crate::state::AppState,
    app_id: &Value,
    slug: &str,
) -> Result<Option<Value>, String> {
    let Some(fetched) = fetch(state, slug).await? else {
        return Ok(None);
    };
    save_fetched(state, app_id, fetched, true).await
}

pub async fn apply_auto_fetched(
    state: &crate::state::AppState,
    app_id: &Value,
    title: &str,
) -> Result<Option<Value>, String> {
    {
        let store = state.store().await?;
        if removed_by_user(store.data(), &py_string(app_id))
            || !crate::storage::metadata_auto_match(store.data())
        {
            return Ok(None);
        }
    }
    let Some(fetched) = auto_fetch(state, title).await? else {
        return Ok(None);
    };
    save_fetched(state, app_id, fetched, false).await
}

/// Merges an IGN fetch into the editor's draft without reading or writing the store.
pub async fn preview_fetched(
    state: &crate::state::AppState,
    record: &Value,
    slug: &str,
) -> Result<Option<Value>, String> {
    if !record.is_object() {
        return Err("Invalid metadata".into());
    }
    let Some(fetched) = fetch(state, slug).await? else {
        return Ok(None);
    };
    Ok(Some(merge_fetched(record, fetched)))
}

pub async fn with_steam_news(
    state: &crate::state::AppState,
    mut value: Value,
    title: &str,
    limit: i64,
    include_details: bool,
    language: &str,
    country: Option<&str>,
) -> Result<Value, String> {
    use crate::providers::steam;
    let language = steam::known_steam_language(language).unwrap_or("english");
    if !value.is_object() {
        return Ok(value);
    }
    let clean_title = clean_game_title(if title.is_empty() {
        value["title"].as_str().unwrap_or_default()
    } else {
        title
    });
    if clean_title.is_empty() {
        return sanitize_for(state, &value).await;
    }
    let mut appid = safe_int(&value["steam_appid"]).filter(|id| *id != 0);
    let mut store_url = https_url(&text(&value["steam_store_url"]));
    if appid.is_none() {
        (appid, store_url) = steam::resolve_steam_appid_for_title(
            &state.http,
            &clean_title,
            Some(&value),
            language,
            country,
        )
        .await;
    }
    let mut news_is_current = false;
    let mut news = steam::SteamNews::default();
    if let Some(id) = appid {
        news_is_current =
            !include_details && saved_news_is_current(&state.http, &value, id, language).await?;
        if !news_is_current {
            news =
                steam::steam_news_for_appid(&state.http, id, &clean_title, limit, language).await?;
        }
    }
    if let Some(id) = appid {
        let previous_id = safe_int(&value["steam_appid"]);
        value["steam_appid"] = id.into();
        // The activity refresh also reads this lookup so older records gain the other
        // platforms' categories, but it must not touch the Steam text.
        let lookup = steam::steam_deck_compat_lookup_for_appid(&state.http, id).await;
        let status = lookup.status.as_str();
        let found = [
            lookup.category,
            lookup.steamos_category,
            lookup.machine_category,
            lookup.frame_category,
        ];
        for ((field, max), found) in COMPAT_FIELDS.iter().zip(found) {
            match status {
                // An available report writes every field: a platform Valve did not rate
                // becomes an explicit null, never a borrowed value.
                "available" => value[*field] = json!(found),
                "unavailable" => value[*field] = Value::Null,
                // A failed lookup keeps the stored value, and its absence, unchanged.
                _ => {
                    let previous = safe_int(&value[*field]);
                    if previous_id == Some(id)
                        && previous.is_some_and(|category| (0..=*max).contains(&category))
                    {
                        value[*field] = json!(previous);
                    }
                }
            }
        }
        if include_details {
            if let Some((mut details, cc)) =
                steam::steam_appdetails_for_appid(&state.http, id, country).await
            {
                let mut description_language = "english";
                if language != "english" {
                    if let Some(localized) = steam::steam_localized_details_for_appid(
                        &state.http,
                        id,
                        language,
                        cc.as_deref(),
                    )
                    .await
                    {
                        if localized.get("description").is_some() {
                            description_language = language;
                        }
                        if let Some(object) = details.as_object_mut() {
                            for key in ["description", "short_description", "genres"] {
                                if py_truthy(&localized[key]) {
                                    object.insert(key.into(), localized[key].clone());
                                }
                            }
                        }
                    }
                }
                let writes_description = details.get("description").is_some();
                if let Some(object) = details.as_object_mut() {
                    let shots = screenshots(&object.remove("screenshots").unwrap_or(Value::Null))?;
                    if !shots.is_empty() {
                        object.insert("screenshots".into(), json!(shots));
                    }
                    for (key, field) in object {
                        if key == "steam_dlc_appids" || key == "has_points_shop" || py_truthy(field)
                        {
                            value[key.as_str()] = field.clone();
                        }
                    }
                }
                if writes_description {
                    value["metadata_language"] = json!(description_language);
                }
                value["source"] = "Steam".into();
                if text(&value["steam_store_state"]).trim().to_lowercase() != "delisted" {
                    value["steam_store_state"] = "available".into();
                }
            }
        }
        if store_url.is_empty() {
            store_url = format!("https://store.steampowered.com/app/{id}/");
        }
    }
    if !store_url.is_empty() {
        value["steam_store_url"] = store_url.into();
    }
    if news_is_current {
        value["steam_news_enriched_at"] = now().into();
    } else if !news.rows.is_empty() {
        value["steam_news"] = json!(news.rows);
        value["steam_news_enriched_at"] = now().into();
        // `sanitize` drops the null written when the rows came from the older news source.
        value["steam_news_check"] = news.newest_event.map_or(Value::Null, |newest| {
            json!({"appid":appid,"language":language,"newest":newest,"full_at":now()})
        });
    } else {
        value["steam_news"] = json!(sanitize_news(&value["steam_news"])?);
        value["steam_news_enriched_at"] = number_integer(&value["steam_news_enriched_at"], 0.0)?;
        value["steam_news_check"] = Value::Null;
    }
    sanitize_for(state, &value).await
}

pub async fn enrich_steam(
    state: &crate::state::AppState,
    app_id: &Value,
    mode: &str,
    language: &str,
    country: Option<&str>,
) -> Result<Option<Value>, String> {
    use crate::providers::steam;
    if mode != "metadata" && mode != "steam-name" {
        return Err("Invalid Steam enrichment mode".into());
    }
    let key = py_string(app_id);
    let snapshot = state.store().await?.data()["metadata"][&key].clone();
    if !snapshot.is_object() {
        return Ok(None);
    }
    let enriched = if mode == "steam-name" {
        let Some(appid) = safe_int(&snapshot["steam_appid"]).filter(|id| *id > 0) else {
            return Ok(None);
        };
        let Some((details, _)) = steam::steam_appdetails_for_appid(&state.http, appid, country).await else {
            return Ok(None);
        };
        let name = clean_game_title(&text(&details["steam_store_name"]));
        if name.is_empty() {
            return Ok(None);
        }
        let mut value = snapshot.clone();
        value["steam_store_name"] = name.into();
        value
    } else {
        let enriched = with_steam_news(
            state,
            snapshot.clone(),
            &text(&snapshot["title"]),
            6,
            true,
            language,
            country,
        )
        .await?;
        sanitize_for(state, &enriched).await?
    };
    let enriched = stamp_updated(&snapshot, enriched);
    state
        .change(|transaction| {
            if transaction.get(&["metadata", &key]) != Some(&snapshot) {
                crate::logging::event(
                    "metadata",
                    "steam enrichment discarded",
                    json!({"app_id":app_id,"outcome":"stale"}),
                    log::Level::Info,
                );
                return Ok(None);
            }
            transaction.set(&["metadata", &key], enriched.clone())?;
            Ok(Some(enriched))
        })
        .await
}

/// Enriches a record the editor holds without reading or writing the store.
pub async fn preview_steam(
    state: &crate::state::AppState,
    record: &Value,
    language: &str,
    country: Option<&str>,
) -> Result<Option<Value>, String> {
    if !record.is_object() {
        return Err("Invalid metadata".into());
    }
    // Only an explicit match is previewed: with_steam_news would otherwise look the title up
    // on the network for a record the editor is still drafting.
    if !safe_int(&record["steam_appid"]).is_some_and(|id| id > 0) {
        return Ok(None);
    }
    let enriched = with_steam_news(
        state,
        record.clone(),
        &text(&record["title"]),
        6,
        true,
        language,
        country,
    )
    .await?;
    Ok(Some(sanitize_for(state, &enriched).await?))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_chosen_hltb_game_survives_saves_fetches_and_steam_match_changes() {
        let saved = sanitize(&json!({"title":"Game","hltb_game_id":42}), &Value::Null).unwrap();
        assert_eq!(saved["hltb_game_id"], 42);
        for unset in [json!(null), json!(0), json!(-3), json!("abc")] {
            assert!(sanitize(&json!({"title":"Game","hltb_game_id":unset}), &Value::Null).unwrap().get("hltb_game_id").is_none());
        }
        assert_eq!(merge_fetched(&saved, json!({"title":"Fetched"}))["hltb_game_id"], 42);
        let existing = json!({"title":"Game","steam_appid":10,"hltb_game_id":42});
        let changed = prepare_save(&existing, json!({"title":"Game","steam_appid":20,"hltb_game_id":42}), false, None, &Value::Null).unwrap();
        assert_eq!(changed["hltb_game_id"], 42);
    }

    #[test]
    fn finished_flag_survives_fetches_and_partial_saves_and_clears_explicitly() {
        let saved = sanitize(&json!({"title":"Game","finished":true}), &Value::Null).unwrap();
        assert_eq!(saved["finished"], true);
        for unset in [json!(false), json!(null), json!("true"), json!(1)] {
            assert!(sanitize(&json!({"title":"Game","finished":unset}), &Value::Null).unwrap().get("finished").is_none());
        }
        assert_eq!(merge_fetched(&saved, json!({"title":"Fetched"}))["finished"], true);
        let preserved = prepare_save(&saved, json!({"title":"Game Updated"}), false, None, &Value::Null).unwrap();
        assert_eq!(preserved["finished"], true);
        let cleared = prepare_save(&saved, json!({"title":"Game","finished":false}), false, None, &Value::Null).unwrap();
        assert!(cleared.get("finished").is_none());
    }

    #[test]
    fn legacy_local_coop_category_is_normalized_and_deduplicated() {
        for categories in [json!([392, 39]), json!([392])] {
            let saved = sanitize(
                &json!({"title":"Game","store_categories":categories}),
                &Value::Null,
            )
            .unwrap();
            assert_eq!(saved["store_categories"], json!([39]));
        }
    }


    #[test]
    fn news_deduplication_folds_modern_case_pairs_and_keeps_the_first_item() {
        let news = sanitize_news(&json!([
            {"id":"first","title":"ᲛᲔᲢᲠᲝ","url":"https://example.com/news","body":"Same story"},
            {"id":"second","title":"მეტრო","url":"https://example.com/news","body":"Same story"}
        ]))
        .unwrap();
        assert_eq!(
            news.iter()
                .map(|item| item["id"].as_str().unwrap())
                .collect::<Vec<_>>(),
            vec!["first"]
        );
    }
    #[test]
    fn platform_categories_keep_only_valid_values_and_clear_with_the_match() {
        let valid = sanitize(
            &json!({"title":"Game","steamos_compat_category":2,
                "steam_machine_compat_category":3,"steam_frame_compat_category":0}),
            &Value::Null,
        )
        .unwrap();
        assert_eq!(valid["steamos_compat_category"], 2);
        assert_eq!(valid["steam_machine_compat_category"], 3);
        assert_eq!(valid["steam_frame_compat_category"], 0);
        // An explicit null is a platform Valve never rated; absence means no lookup yet.
        let unrated = sanitize(
            &json!({"title":"Game","steamos_compat_category":null,
                "steam_machine_compat_category":null,"steam_frame_compat_category":null}),
            &Value::Null,
        )
        .unwrap();
        for field in [
            "steamos_compat_category",
            "steam_machine_compat_category",
            "steam_frame_compat_category",
        ] {
            assert_eq!(unrated.get(field), Some(&Value::Null), "{field}");
            assert!(sanitize(&json!({"title":"Game"}), &Value::Null)
                .unwrap()
                .get(field)
                .is_none());
        }
        let stored = json!({"title":"Game","steam_appid":10,"deck_compat_category":3,
            "steamos_compat_category":2,"steam_machine_compat_category":3,"steam_frame_compat_category":1});
        // A user save never writes them, even when it echoes other values.
        let saved = prepare_save(
            &stored,
            json!({"title":"Renamed","steam_appid":10,"steamos_compat_category":1,
                "steam_machine_compat_category":0,"steam_frame_compat_category":3}),
            false,
            None,
            &Value::Null,
        )
        .unwrap();
        assert_eq!(saved["steamos_compat_category"], 2);
        assert_eq!(saved["steam_machine_compat_category"], 3);
        assert_eq!(saved["steam_frame_compat_category"], 1);
        assert_eq!(
            merge_fetched(&stored, json!({"title":"Fetched"}))["steam_frame_compat_category"],
            1
        );
        // Without a stored value an untrusted save creates no key, so forged junk never
        // reaches the record.
        let forged = prepare_save(
            &json!({"title":"Game","steam_appid":10}),
            json!({"title":"Game","steam_appid":10,"steamos_compat_category":3,
                "steam_machine_compat_category":4,"steam_frame_compat_category":-1}),
            false,
            None,
            &Value::Null,
        )
        .unwrap();
        for field in [
            "steamos_compat_category",
            "steam_machine_compat_category",
            "steam_frame_compat_category",
        ] {
            assert!(forged.get(field).is_none(), "{field}");
        }
        // A fetched record keeps its explicit nulls through the same save.
        let fetched = json!({"title":"Game","steam_appid":10,
            "steamos_compat_category":null,"steam_machine_compat_category":null,
            "steam_frame_compat_category":null});
        let resent = prepare_save(
            &fetched,
            json!({"title":"Renamed","steam_appid":10,"steam_frame_compat_category":3}),
            false,
            None,
            &Value::Null,
        )
        .unwrap();
        for field in [
            "steamos_compat_category",
            "steam_machine_compat_category",
            "steam_frame_compat_category",
        ] {
            assert_eq!(resent.get(field), Some(&Value::Null), "{field}");
        }
        // An IGN fetch of a legacy match must not invent the keys either.
        let merged = merge_fetched(
            &json!({"title":"Game","steam_appid":10}),
            json!({"title":"Fetched","source":"IGN"}),
        );
        assert!(merged.get("steam_frame_compat_category").is_none());
        // A changed Steam match clears every category of the old app with an explicit null.
        let mut rematch = stored.clone();
        rematch["steam_appid"] = json!(11);
        let cleared = prepare_save(&stored, rematch, false, None, &Value::Null).unwrap();
        for field in [
            "deck_compat_category",
            "steamos_compat_category",
            "steam_machine_compat_category",
            "steam_frame_compat_category",
        ] {
            assert_eq!(cleared.get(field), Some(&Value::Null), "{field}");
        }
    }

    #[test]
    fn untrusted_save_keeps_fresh_compatibility_categories() {
        let stored = json!({"title":"Game","steam_appid":10,"deck_compat_category":3,
            "steamos_compat_category":2,"steam_machine_compat_category":3,
            "steam_frame_compat_category":3});
        // An editor that loaded the record before the Activity refresh echoes stale values.
        let kept = prepare_save(
            &stored,
            json!({"title":"Game","steam_appid":10,"deck_compat_category":1,
                "steamos_compat_category":1,"steam_machine_compat_category":1,
                "steam_frame_compat_category":1}),
            false,
            None,
            &Value::Null,
        )
        .unwrap();
        assert_eq!(kept["deck_compat_category"], 3);
        assert_eq!(kept["steamos_compat_category"], 2);
        assert_eq!(kept["steam_machine_compat_category"], 3);
        assert_eq!(kept["steam_frame_compat_category"], 3);
        // A trusted provider write still lands.
        let fetched = prepare_save(
            &stored,
            json!({"title":"Game","steam_appid":10,"deck_compat_category":2,
                "steamos_compat_category":2,"steam_machine_compat_category":2,
                "steam_frame_compat_category":2}),
            false,
            Some(10),
            &Value::Null,
        )
        .unwrap();
        assert_eq!(fetched["deck_compat_category"], 2);
        assert_eq!(fetched["steamos_compat_category"], 2);
        assert_eq!(fetched["steam_machine_compat_category"], 2);
        assert_eq!(fetched["steam_frame_compat_category"], 2);
        // A changed match still drops every category of the old app.
        let cleared = prepare_save(
            &stored,
            json!({"title":"Game","steam_appid":11,"deck_compat_category":1,
                "steamos_compat_category":1,"steam_machine_compat_category":1,
                "steam_frame_compat_category":1}),
            false,
            None,
            &Value::Null,
        )
        .unwrap();
        for field in [
            "deck_compat_category",
            "steamos_compat_category",
            "steam_machine_compat_category",
            "steam_frame_compat_category",
        ] {
            assert_eq!(cleared[field], Value::Null, "{field}");
        }
    }

    #[test]
    fn resaving_identical_data_keeps_the_stored_record_and_timestamp() {
        let input = json!({"title":"Same","source":"Manual","description":"Text"});
        let mut stored = prepare_save(&json!({}), input.clone(), false, None, &Value::Null).unwrap();
        stored["updated_at"] = json!(1);
        assert_eq!(prepare_save(&stored, input, false, None, &Value::Null).unwrap(), stored);
        let changed = json!({"title":"Different","source":"Manual","description":"Text"});
        assert_ne!(prepare_save(&stored, changed, false, None, &Value::Null).unwrap()["updated_at"], json!(1));
    }

    #[test]
    fn saves_keep_explicit_choice_and_clear_changed_match_rating() {
        let old = json!({"deck_compat_override":0,"steam_appid":10,"deck_compat_category":3});
        let kept = prepare_save(
            &old,
            json!({"title":"Game","steam_appid":11,"deck_compat_category":3}),
            false,
            None,
            &Value::Null,
        )
        .unwrap();
        assert_eq!(kept["deck_compat_override"], 0);
        assert_eq!(kept["deck_compat_category"], Value::Null);
        let automatic = prepare_save(&old,json!({"title":"Game","steam_appid":11,"deck_compat_override":null,"deck_compat_category":2}),false,Some(11),&Value::Null).unwrap();
        assert_eq!(automatic["deck_compat_override"], Value::Null);
        assert_eq!(automatic["deck_compat_category"], 2);
    }
    #[test]
    fn a_changed_steam_match_drops_the_old_apps_store_state_and_news() {
        let news = json!([{"id":"a","title":"Old game news","url":"https://example.com/a","body":"Body"}]);
        let old = json!({
            "title":"Game","steam_appid":10,"steam_store_state":"delisted",
            "steam_store_url":"https://store.steampowered.com/app/10/","steam_store_name":"Old Game",
            "steam_news":news,"steam_news_enriched_at":5,"steam_dlc_appids":[12],"has_points_shop":true,
        });
        let mut rematch = old.clone();
        rematch["steam_appid"] = json!(11);
        let saved = prepare_save(&old, rematch.clone(), false, None, &Value::Null).unwrap();
        assert_eq!(saved["steam_store_state"], "unknown");
        assert_eq!(saved["steam_news"], json!([]));
        assert_eq!(saved["steam_news_enriched_at"], 0);
        assert_eq!(saved["steam_dlc_appids"], json!([]));
        assert_eq!(saved["has_points_shop"], false);
        // Data the provider fetched for the new ID itself is kept.
        let trusted = prepare_save(&old, rematch, false, Some(11), &Value::Null).unwrap();
        assert_eq!(trusted["steam_store_state"], "delisted");
        assert_eq!(trusted["steam_news"][0]["id"], "a");
    }
    #[test]
    fn news_keeps_votes_only_with_a_valid_steam_group() {
        let post = |clan: Value| {
            let news = json!([{"id":"1","title":"Post","url":"https://store.steampowered.com/news/1",
                "clan_account_id":clan,"upvotes":97,"downvotes":-3}]);
            sanitize_news(&news).unwrap().remove(0)
        };
        let saved = post(json!(37_678_930));
        assert_eq!(saved["clan_account_id"], 37_678_930);
        assert_eq!(saved["upvotes"], 97);
        assert_eq!(saved["downvotes"], 0);
        for clan in [Value::Null, json!(true), json!(1.5), json!(0), json!(-1), json!(4_294_967_296_i64)] {
            let row = post(clan);
            assert!(row.get("clan_account_id").is_none());
            assert!(row.get("upvotes").is_none());
        }
    }

    #[test]
    fn steam_news_check_is_validated_copied_and_cleared_with_the_match() {
        let valid = json!({"appid":400,"language":"english","newest":"1234567890","full_at":1700000000});
        let saved = sanitize(&json!({"title":"Game","steam_news_check":valid}), &Value::Null).unwrap();
        assert_eq!(saved["steam_news_check"], valid);
        for invalid in [
            json!(null),
            json!({"appid":0,"language":"english","newest":"1","full_at":1}),
            json!({"appid":-4,"language":"english","newest":"1","full_at":1}),
            json!({"appid":400,"language":"klingon","newest":"1","full_at":1}),
            json!({"appid":400,"language":"english","newest":"","full_at":1}),
            json!({"appid":400,"language":"english","newest":"12a","full_at":1}),
            json!({"appid":400,"language":"english","newest":"123456789012345678901234567890123","full_at":1}),
            json!({"appid":400,"language":"english","newest":"1","full_at":0}),
            json!({"appid":400,"language":"english","newest":"1"}),
        ] {
            let dropped = sanitize(&json!({"title":"Game","steam_news_check":invalid}), &Value::Null).unwrap();
            assert!(dropped.get("steam_news_check").is_none(), "{invalid}");
        }
        let merged = merge_fetched(
            &json!({"steam_appid":400,"steam_news":[],"steam_news_check":valid}),
            json!({"title":"Fetched"}),
        );
        assert_eq!(merged["steam_news_check"], valid);
        let old = json!({"title":"Game","steam_appid":400,"steam_news_check":valid});
        let rematch = prepare_save(
            &old,
            json!({"title":"Game","steam_appid":401}),
            false,
            None,
            &Value::Null,
        )
        .unwrap();
        assert!(rematch.get("steam_news_check").is_none());
    }

    #[test]
    fn dates_preserve_absence_null_and_literal_manual_description() {
        let input = json!({"title":"A","description":"&amp; <b>literal</b>\r\nline"});
        let saved = sanitize(&input, &Value::Null).unwrap();
        assert!(saved.get("release_date").is_none());
        assert_eq!(saved["description"], "&amp; <b>literal</b>\nline");
        assert_eq!(
            sanitize(&json!({"release_date":null}), &Value::Null).unwrap()["release_date"],
            Value::Null
        );
        assert!(sanitize(&json!({"release_date":"2023-02-29"}), &Value::Null).is_err());
        assert!(
            sanitize(
                &json!({"release_date":"2024-01-01T00:00:00Z"}),
                &Value::Null
            )
            .is_err()
        );
        assert!(sanitize(&json!({"release_date": 123}), &Value::Null).is_err());
    }

    #[test]
    fn shell_completeness_and_provider_pinning() {
        assert!(!complete(&json!({"title":"A","source":"Manual"})));
        assert!(complete(
            &json!({"title":"A","source":"Manual","description":"text"})
        ));
        assert!(complete(&json!({"title":"A","source":"IGN"})));
        let merged = merge_fetched(
            &json!({"steam_appid":7,"steam_news":[],"deck_compat_override":"valve"}),
            json!({"steam_appid":8,"title":"new","steam_news":[{}]}),
        );
        assert_eq!(merged["steam_appid"], 7);
        assert_eq!(merged["steam_news"], json!([]));
        assert_eq!(merged["deck_compat_override"], "valve");
    }
    #[test]
    fn metadata_language_tracks_steam_text_and_is_validated() {
        use crate::providers::steam;
        for language in steam::STEAM_LANGUAGES {
            let saved = sanitize(
                &json!({"title":"Game","metadata_language":language}),
                &Value::Null,
            )
            .unwrap();
            assert_eq!(saved["metadata_language"], language);
        }
        for invalid in [
            json!(""),
            json!("English"),
            json!("klingon"),
            json!(1),
            Value::Null,
        ] {
            let saved = sanitize(
                &json!({"title":"Game","metadata_language":invalid}),
                &Value::Null,
            )
            .unwrap();
            assert!(saved.get("metadata_language").is_none());
        }
        // A user save keeps the stored language that describes the kept text.
        let existing = json!({"title":"Game","metadata_language":"schinese"});
        let kept = prepare_save(
            &existing,
            json!({"title":"Game","description":"User edit"}),
            false,
            None,
            &Value::Null,
        )
        .unwrap();
        assert_eq!(kept["metadata_language"], "schinese");
        // An IGN fetch replaces the text, so it drops the Steam language (absent = english).
        let fetched = merge_fetched(
            &existing,
            json!({"title":"Game","source":"IGN","description":"IGN text"}),
        );
        let saved = prepare_save(&existing, fetched, false, None, &Value::Null).unwrap();
        assert!(saved.get("metadata_language").is_none());
        assert_eq!(saved["description"], "IGN text");
    }

    #[test]
    fn sanitizer_matches_original_python_records() {
        let cases: Vec<Value> =
            serde_json::from_str(include_str!("../tests/fixtures/sanitizer-python.json")).unwrap();
        for case in cases {
            assert_eq!(
                sanitize(&case["input"], &Value::Null).unwrap(),
                case["output"],
                "input: {}",
                case["input"]
            );
        }
    }

    #[test]
    fn malformed_numeric_fields_reject_instead_of_becoming_zero() {
        assert!(
            sanitize(
                &json!({"screenshots":[{"url":"https://example.test/image","width":"NaN"}]}),
                &Value::Null
            )
            .is_err()
        );
        assert!(sanitize(&json!({"steam_news_enriched_at":"Infinity"}), &Value::Null).is_err());
        let legacy = sanitize(
            &json!({"store_categories":"29","genres":{"Action":1},"features":[" Co-op ",null]}),
            &Value::Null,
        )
        .unwrap();
        assert_eq!(legacy["store_categories"], json!([2, 9]));
        assert_eq!(legacy["genres"], json!(["Action"]));
        assert_eq!(legacy["features"], json!(["Co-op", "None"]));
        let underscored = sanitize(
            &json!({"store_categories":["2_9","2.9","__29"]}),
            &Value::Null,
        )
        .unwrap();
        assert_eq!(underscored["store_categories"], json!([29]));
    }

    struct TestDirectory(std::path::PathBuf);
    impl TestDirectory {
        fn new() -> Self {
            use std::os::unix::fs::PermissionsExt;
            static ID: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
            let root = std::env::var_os("TMPDIR")
                .map(std::path::PathBuf::from)
                .unwrap_or_else(|| "/var/tmp/omp-1000".into());
            let path = root.join(format!(
                "metadata-enrichment-test-{}-{}",
                std::process::id(),
                ID.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
            ));
            std::fs::create_dir_all(&path).unwrap();
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o700)).unwrap();
            Self(path)
        }
        fn env(&self) -> decky_plugin::Env {
            decky_plugin::Env {
                plugin_settings_dir: self.0.join("settings"),
                plugin_runtime_dir: self.0.join("runtime"),
                plugin_log_dir: self.0.join("logs"),
                plugin_version: "0.5.5".into(),
                ..Default::default()
            }
        }
    }
    impl Drop for TestDirectory {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[tokio::test]
    async fn save_accepts_dict_style_empty_and_pair_arrays() {
        let directory = TestDirectory::new();
        let state = crate::state::AppState::new(directory.env()).unwrap();
        state.initialize().await.unwrap();

        let empty = save(&state, &json!(31), json!([]), false, None)
            .await
            .unwrap();
        assert_eq!(empty["title"], "");
        let pairs = save(
            &state,
            &json!(32),
            json!([["title", "Pair Game"], ["description", "Pair description"]]),
            false,
            None,
        )
        .await
        .unwrap();
        assert_eq!(pairs["title"], "Pair Game");
        assert_eq!(pairs["description"], "Pair description");
        assert!(
            save(&state, &json!(33), json!([["title"]]), false, None)
                .await
                .is_err()
        );
        state.shutdown().await.unwrap();
    }

    #[tokio::test]
    async fn apply_fetched_merges_under_the_storage_transaction() {
        use crate::{
            http::{Fixture, Http},
            providers::ign::IGN_GRAPHQL_URL,
            state::AppState,
        };
        use reqwest::{Method, header::HeaderMap};
        use std::sync::Arc;

        let payload = json!({"data":{"objectSelectByTypeAndSlug":{
            "id":"fetched","slug":"fetched","url":"https://www.ign.com/games/fetched",
            "type":"Game","metadata":{"names":{"name":"Fetched Game","short":"Fetched Game"},
                "descriptions":{"short":"Description","long":""}},"objectRegions":[]
        }}});
        let mut http = Http::fixtures(vec![Fixture {
            method: Method::POST,
            url: IGN_GRAPHQL_URL.to_owned(),
            result: Ok(crate::http::Response {
                status: 200,
                headers: HeaderMap::new(),
                body: serde_json::to_vec(&payload).unwrap(),
                url: IGN_GRAPHQL_URL.to_owned(),
            }),
        }]);
        let gate = http.gate_next_request();
        let directory = TestDirectory::new();
        let mut state = AppState::new(directory.env()).unwrap();
        let inner = Arc::get_mut(&mut state).unwrap();
        inner.cancel = http.cancel.clone();
        inner.http = http;
        state.initialize().await.unwrap();
        save(
            &state,
            &json!(42),
            json!({"title":"Original","deck_compat_override":0}),
            false,
            None,
        )
        .await
        .unwrap();

        let applying = Arc::clone(&state);
        let task =
            tokio::spawn(async move { apply_fetched(&applying, &json!(42), "fetched").await });
        tokio::time::timeout(std::time::Duration::from_secs(2), gate.started.notified())
            .await
            .unwrap();
        let blocker = state.store().await.unwrap();
        gate.resume.notify_one();
        tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        let editing = Arc::clone(&state);
        let edit = tokio::spawn(async move {
            editing
                .change(|transaction| {
                    transaction.set(&["metadata", "42", "deck_compat_override"], json!("valve"))?;
                    Ok(())
                })
                .await
        });
        tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        drop(blocker);

        assert!(task.await.unwrap().unwrap().is_some());
        edit.await.unwrap().unwrap();
        assert_eq!(
            state.store().await.unwrap().data()["metadata"]["42"]["deck_compat_override"],
            "valve"
        );
        state.http.assert_drained();
        state.shutdown().await.unwrap();
    }

    #[tokio::test]
    async fn auto_match_off_skips_the_page_open_ign_lookup() {
        use crate::{http::Http, state::AppState};
        use std::sync::Arc;

        let http = Http::fixtures(Vec::new());
        let directory = TestDirectory::new();
        let mut state = AppState::new(directory.env()).unwrap();
        let inner = Arc::get_mut(&mut state).unwrap();
        inner.cancel = http.cancel.clone();
        inner.http = http;
        state.initialize().await.unwrap();
        state.set_setting("metadata_auto_match", json!(false)).await.unwrap();

        assert_eq!(apply_auto_fetched(&state, &json!(42), "Dolphin").await.unwrap(), None);
        assert!(state.store().await.unwrap().data()["metadata"].get("42").is_none());
        state.http.assert_drained();
        state.shutdown().await.unwrap();
    }

    #[tokio::test]
    async fn removal_blocks_ign_auto_fetch_until_the_user_picks_a_result() {
        use crate::{
            http::{Fixture, Http},
            providers::ign::IGN_GRAPHQL_URL,
            state::AppState,
        };
        use reqwest::{Method, header::HeaderMap};
        use std::sync::Arc;

        let payload = json!({"data":{"objectSelectByTypeAndSlug":{
            "id":"dolphin","slug":"dolphin","url":"https://www.ign.com/games/dolphin",
            "type":"Game","metadata":{"names":{"name":"Dolphin","short":"Dolphin"},
                "descriptions":{"short":"Description","long":""}},"objectRegions":[]
        }}});
        // Only the explicit pick may reach IGN.
        let http = Http::fixtures(vec![Fixture {
            method: Method::POST,
            url: IGN_GRAPHQL_URL.to_owned(),
            result: Ok(crate::http::Response {
                status: 200,
                headers: HeaderMap::new(),
                body: serde_json::to_vec(&payload).unwrap(),
                url: IGN_GRAPHQL_URL.to_owned(),
            }),
        }]);
        let directory = TestDirectory::new();
        let mut state = AppState::new(directory.env()).unwrap();
        let inner = Arc::get_mut(&mut state).unwrap();
        inner.cancel = http.cancel.clone();
        inner.http = http;
        state.initialize().await.unwrap();
        save(&state, &json!(42), json!({"title":"Dolphin"}), false, None).await.unwrap();
        remove(&state, &json!(42)).await.unwrap();

        assert_eq!(apply_auto_fetched(&state, &json!(42), "Dolphin").await.unwrap(), None);
        assert!(state.store().await.unwrap().data()["metadata"].get("42").is_none());
        let picked = apply_fetched(&state, &json!(42), "dolphin").await.unwrap().unwrap();
        assert_eq!(picked["title"], "Dolphin");
        let data = state.store().await.unwrap().data().clone();
        assert_eq!(data["metadata"]["42"], picked);
        assert!(!removed_by_user(&data, "42"));
        state.http.assert_drained();
        state.shutdown().await.unwrap();
    }

    #[tokio::test]
    async fn preview_fetched_merges_into_the_draft_without_a_store_write() {
        use crate::{
            http::{Fixture, Http},
            providers::ign::IGN_GRAPHQL_URL,
            state::AppState,
        };
        use reqwest::{Method, header::HeaderMap};

        let payload = json!({"data":{"objectSelectByTypeAndSlug":{
            "id":"fetched","slug":"fetched","url":"https://www.ign.com/games/fetched",
            "type":"Game","metadata":{"names":{"name":"Fetched Game","short":"Fetched Game"},
                "descriptions":{"short":"Description","long":""}},"objectRegions":[]
        }}});
        let http = Http::fixtures(vec![Fixture {
            method: Method::POST,
            url: IGN_GRAPHQL_URL.to_owned(),
            result: Ok(crate::http::Response {
                status: 200,
                headers: HeaderMap::new(),
                body: serde_json::to_vec(&payload).unwrap(),
                url: IGN_GRAPHQL_URL.to_owned(),
            }),
        }]);
        let directory = TestDirectory::new();
        let mut state = AppState::new(directory.env()).unwrap();
        std::sync::Arc::get_mut(&mut state).unwrap().http = http;
        state.initialize().await.unwrap();
        let stored = save(
            &state,
            &json!(42),
            json!({"title":"Stored","deck_compat_override":0,"steam_appid":10,
                "deck_compat_category":1,"steam_news":[]}),
            false,
            None,
        )
        .await
        .unwrap();
        let news = json!([{"id":"draft-news","title":"Draft news",
            "url":"https://store.steampowered.com/news/1"}]);
        let draft = json!({"title":"Draft","deck_compat_override":"valve","hltb_game_id":7,
            "steam_appid":10,"steam_news":news,"deck_compat_category":3,
            "steamos_compat_category":2,"steam_machine_compat_category":3,
            "steam_frame_compat_category":1});

        let preview = preview_fetched(&state, &draft, "fetched")
            .await
            .unwrap()
            .unwrap();
        assert_eq!(preview["title"], "Fetched Game");
        assert_eq!(preview["steam_appid"], 10, "the draft's match survives");
        assert_eq!(preview["deck_compat_override"], "valve");
        assert_eq!(preview["hltb_game_id"], 7);
        assert_eq!(preview["steam_news"], news);
        assert_eq!(preview["steamos_compat_category"], 2);
        assert!(preview["metadata_language"].is_null());
        // Previewing never writes: the stored record is untouched.
        assert_eq!(state.store().await.unwrap().data()["metadata"]["42"], stored);
        state.http.assert_drained();
        // A fetch with no IGN result previews nothing.
        assert_eq!(
            preview_fetched(&state, &json!({"title":"Draft"}), "")
                .await
                .unwrap(),
            None
        );
        state.shutdown().await.unwrap();
    }

    fn enrichment_responses(mode: &str) -> Vec<crate::http::Fixture> {
        use crate::http::Fixture;
        let details = Fixture::json(
            "https://store.steampowered.com/api/appdetails?appids=7&l=english",
            json!({"7":{"success":true,"data":{"name":"Old Steam title","short_description":"old remote description"}}}),
        );
        if mode == "steam-name" {
            return vec![details];
        }
        vec![
            Fixture::json(
                "https://store.steampowered.com/events/ajaxgetpartnereventspageable/?appid=7&offset=0&count=30&l=english&origin=https%3A%2F%2Fstore.steampowered.com",
                json!({"events":[{"event_type":28,"gid":"event","announcement_body":{"gid":"announcement","headline":"News","body":"Body","posttime":1}}]}),
            ),
            Fixture::json(
                "https://store.steampowered.com/saleaction/ajaxgetdeckappcompatibilityreport?nAppID=7&l=english",
                json!({"results":{"resolved_category":3}}),
            ),
            details,
        ]
    }

    #[tokio::test]
    async fn delayed_enrichment_cannot_resurrect_or_replace_newer_metadata() {
        use crate::{http::Http, state::AppState};
        use std::sync::Arc;
        for mode in ["metadata", "steam-name"] {
            for remove in [false, true] {
                let directory = TestDirectory::new();
                let mut http = Http::fixtures(enrichment_responses(mode));
                let gate = http.gate_next_request();
                let mut state = AppState::new(directory.env()).unwrap();
                let inner = Arc::get_mut(&mut state).unwrap();
                inner.cancel = http.cancel.clone();
                inner.http = http;
                state.initialize().await.unwrap();
                save(
                    &state,
                    &json!(42),
                    json!({"title":"Old","steam_appid":7,"description":"manual"}),
                    false,
                    None,
                )
                .await
                .unwrap();
                let pending = Arc::clone(&state);
                let task =
                    tokio::spawn(async move { enrich_steam(&pending, &json!(42), mode, "english", None).await });
                tokio::time::timeout(std::time::Duration::from_secs(2), gate.started.notified())
                    .await
                    .unwrap();
                let expected = if remove {
                    state
                        .change(|tx| {
                            tx.remove(&["metadata", "42"])?;
                            Ok(())
                        })
                        .await
                        .unwrap();
                    Value::Null
                } else {
                    save(
                        &state,
                        &json!(42),
                        json!({"title":"New manual match","steam_appid":9,"description":"new"}),
                        false,
                        None,
                    )
                    .await
                    .unwrap()
                };
                gate.resume.notify_one();
                assert_eq!(task.await.unwrap().unwrap(), None);
                assert_eq!(
                    state.store().await.unwrap().data()["metadata"]["42"],
                    expected
                );
                state.http.assert_drained();
                state.shutdown().await.unwrap();
            }
        }
    }

    #[tokio::test]
    async fn localized_steam_refetch_keeps_english_identity_fields() {
        use crate::{
            http::{Fixture, Http},
            state::AppState,
        };
        use std::sync::Arc;
        let events = "https://store.steampowered.com/events/ajaxgetpartnereventspageable/?appid=1091500&offset=0&count=30&l=schinese&origin=https%3A%2F%2Fstore.steampowered.com";
        let http = Http::fixtures(vec![
            Fixture::json(
                events,
                json!({"events": [{
                    "gid": "event-cn", "event_type": 28,
                    "announcement_body": {
                        "gid": "announcement-cn", "headline": "中文新闻",
                        "body": "更新内容", "posttime": 1
                    }
                }]}),
            ),
            Fixture::json(
                "https://store.steampowered.com/saleaction/ajaxgetdeckappcompatibilityreport?nAppID=1091500&l=english",
                json!({"results": {"resolved_category": 3}}),
            ),
            Fixture::json(
                "https://store.steampowered.com/api/appdetails?appids=1091500&l=english",
                json!({"1091500": {"success": true, "data": {
                    "name": "Cyberpunk 2077", "release_date": {"date": "Dec 9, 2020"},
                    "developers": ["CD PROJEKT RED"], "publishers": ["CD PROJEKT RED"],
                    "genres": [{"description": "RPG"}], "short_description": "English short",
                    "about_the_game": "<p>English about</p>", "categories": [{"id": 2}],
                }}}),
            ),
            Fixture::json(
                "https://store.steampowered.com/api/appdetails?appids=1091500&l=schinese&filters=basic,genres",
                json!({"1091500": {"success": true, "data": {
                    "name": "赛博朋克 2077", "release_date": {"date": "2020 年 12 月 9 日"},
                    "developers": ["本地开发商"], "publishers": ["本地发行商"],
                    "genres": [{"description": "角色扮演"}], "short_description": "中文简介",
                    "about_the_game": "<p>中文详情</p>", "categories": [{"id": 999}],
                }}}),
            ),
        ]);
        let directory = TestDirectory::new();
        let mut state = AppState::new(directory.env()).unwrap();
        let inner = Arc::get_mut(&mut state).unwrap();
        inner.cancel = http.cancel.clone();
        inner.http = http;
        state.initialize().await.unwrap();
        save(
            &state,
            &json!(42),
            json!({"title":"Cyberpunk","steam_appid":1091500}),
            false,
            None,
        )
        .await
        .unwrap();

        let record = enrich_steam(&state, &json!(42), "metadata", "schinese", Some("CN"))
            .await
            .unwrap()
            .unwrap();
        assert_eq!(record["title"], "Cyberpunk 2077");
        assert_eq!(record["steam_store_name"], "Cyberpunk 2077");
        assert_eq!(record["release_date"], "2020-12-09");
        assert_eq!(
            record["developers"],
            json!([{"name":"CD PROJEKT RED","url":""}])
        );
        assert_eq!(
            record["publishers"],
            json!([{"name":"CD PROJEKT RED","url":""}])
        );
        assert_eq!(record["store_categories"], json!([2]));
        assert_eq!(record["description"], "中文简介");
        assert_eq!(record["short_description"], "中文简介");
        assert_eq!(record["genres"], json!(["角色扮演"]));
        assert_eq!(record["metadata_language"], "schinese");
        assert_eq!(record["steam_news"][0]["title"], "中文新闻");
        state.http.assert_drained();
        state.shutdown().await.unwrap();
    }

    #[tokio::test]
    async fn cancelled_enrichment_cannot_publish_after_unload() {
        use crate::{http::Http, state::AppState};
        use std::sync::Arc;
        let directory = TestDirectory::new();
        let mut http = Http::fixtures(enrichment_responses("steam-name"));
        let gate = http.gate_next_request();
        let mut state = AppState::new(directory.env()).unwrap();
        let inner = Arc::get_mut(&mut state).unwrap();
        inner.cancel = http.cancel.clone();
        inner.http = http;
        state.initialize().await.unwrap();
        let before = save(
            &state,
            &json!(42),
            json!({"title":"Original","steam_appid":7}),
            false,
            None,
        )
        .await
        .unwrap();
        let pending = Arc::clone(&state);
        let task =
            tokio::spawn(async move { enrich_steam(&pending, &json!(42), "steam-name", "english", None).await });
        gate.started.notified().await;
        state.shutdown().await.unwrap();
        gate.resume.notify_one();
        let _ = task.await.unwrap();
        assert_eq!(
            state.store().await.unwrap().data()["metadata"]["42"],
            before
        );
    }

    #[tokio::test]
    async fn steam_preview_enriches_the_sent_record_without_touching_the_store() {
        use crate::{http::Http, state::AppState};
        use std::sync::Arc;
        let directory = TestDirectory::new();
        let mut http = Http::fixtures(enrichment_responses("metadata"));
        let mut state = AppState::new(directory.env()).unwrap();
        let inner = Arc::get_mut(&mut state).unwrap();
        inner.cancel = http.cancel.clone();
        inner.http = http;
        state.initialize().await.unwrap();
        let stored = save(
            &state,
            &json!(42),
            json!({"title":"Old","steam_appid":7,"description":"manual"}),
            false,
            None,
        )
        .await
        .unwrap();

        let preview = preview_steam(
            &state,
            &json!({"title":"Old","steam_appid":7,"description":"draft"}),
            "english",
            None,
        )
        .await
        .unwrap()
        .unwrap();
        assert_eq!(preview["steam_store_name"], "Old Steam title");
        assert_eq!(preview["description"], "old remote description");
        assert_eq!(preview["steam_news"][0]["title"], "News");
        assert_eq!(state.store().await.unwrap().data()["metadata"]["42"], stored);
        state.http.assert_drained();
        state.shutdown().await.unwrap();
    }

    #[tokio::test]
    async fn steam_preview_without_an_explicit_match_stays_offline() {
        use crate::{http::Http, state::AppState};
        use std::sync::Arc;
        let directory = TestDirectory::new();
        let mut http = Http::fixtures(Vec::new());
        let mut state = AppState::new(directory.env()).unwrap();
        let inner = Arc::get_mut(&mut state).unwrap();
        inner.cancel = http.cancel.clone();
        inner.http = http;
        state.initialize().await.unwrap();
        // A title that would resolve on a network lookup must not be resolved here.
        for record in [
            json!({"title":"Old Steam title"}),
            json!({"title":"Old Steam title","steam_appid":0}),
            json!({"title":"Old Steam title","steam_appid":"draft"}),
        ] {
            assert_eq!(preview_steam(&state, &record, "english", None).await.unwrap(), None);
        }
        assert!(preview_steam(&state, &json!("not a record"), "english", None)
            .await
            .is_err());
        assert!(state.store().await.unwrap().data()["metadata"].get("42").is_none());
        state.http.assert_drained();
        state.shutdown().await.unwrap();
    }
}
