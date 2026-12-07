use super::models::{NormalizedShortcutEvidence, ResolutionRequest};
use std::{
    collections::BTreeMap,
    fs,
    io::{self, Read},
    path::{Path, PathBuf},
};

const MAX_SHORTCUTS_FILE_BYTES: u64 = 8 * 1024 * 1024;
const MAX_SHORTCUT_RECORDS: usize = 4096;
const MAX_VDF_DEPTH: usize = 16;
const STEAM_ID64_BASE: u128 = 76_561_197_960_265_728;
const HEROIC_FLATPAK_APP_ID: &str = "com.heroicgameslauncher.hgl";
const FLATPAK_APP_ID_CHARS: &str =
    "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-._+";

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ShortcutCatalogOutcome {
    pub request: Option<ResolutionRequest>,
    pub reason_code: Option<&'static str>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
enum VdfValue {
    Object(BTreeMap<String, VdfValue>),
    String(String),
    Integer(i32),
}

/// Parses PlayTime's own bounded evidence format; the shared Metadata parser has
/// tighter 2 MiB/2048-entry limits, so `parse_shortcuts_vdf` is not used here.
fn parse_playtime_shortcuts_vdf(data: &[u8]) -> Result<Vec<BTreeMap<String, VdfValue>>, ()> {
    if data.len() as u64 > MAX_SHORTCUTS_FILE_BYTES {
        return Err(());
    }
    let mut state = ParseState {
        shortcut_records: 0,
    };
    let (root, offset) = parse_object(data, 0, 0, &mut state, false)?;
    if offset != data.len() {
        return Err(());
    }
    let VdfValue::Object(shortcuts) = root.get("shortcuts").ok_or(())? else {
        return Err(());
    };
    shortcuts
        .values()
        .map(|record| match record {
            VdfValue::Object(fields) => Ok(fields.clone()),
            _ => Err(()),
        })
        .collect()
}

struct ParseState {
    shortcut_records: usize,
}

fn parse_object(
    data: &[u8],
    mut offset: usize,
    depth: usize,
    state: &mut ParseState,
    counts_shortcut_records: bool,
) -> Result<(BTreeMap<String, VdfValue>, usize), ()> {
    if depth > MAX_VDF_DEPTH {
        return Err(());
    }
    let mut object = BTreeMap::new();
    loop {
        let value_type = *data.get(offset).ok_or(())?;
        offset += 1;
        if value_type == 8 {
            return Ok((object, offset));
        }
        let (key, next) = read_cstring(data, offset)?;
        offset = next;
        let key = key.to_lowercase();
        if object.contains_key(&key) {
            return Err(());
        }
        let value = match value_type {
            0 => {
                if counts_shortcut_records {
                    state.shortcut_records += 1;
                    if state.shortcut_records > MAX_SHORTCUT_RECORDS {
                        return Err(());
                    }
                }
                let (nested, next) = parse_object(
                    data,
                    offset,
                    depth + 1,
                    state,
                    depth == 0 && key == "shortcuts",
                )?;
                offset = next;
                VdfValue::Object(nested)
            }
            1 => {
                let (text, next) = read_cstring(data, offset)?;
                offset = next;
                VdfValue::String(text)
            }
            2 => {
                let bytes = data.get(offset..offset + 4).ok_or(())?;
                offset += 4;
                VdfValue::Integer(i32::from_le_bytes(bytes.try_into().map_err(|_| ())?))
            }
            _ => return Err(()),
        };
        object.insert(key, value);
    }
}

fn read_cstring(data: &[u8], offset: usize) -> Result<(String, usize), ()> {
    let end_limit = offset.saturating_add(4097).min(data.len());
    let relative_end = data
        .get(offset..end_limit)
        .ok_or(())?
        .iter()
        .position(|byte| *byte == 0)
        .ok_or(())?;
    let end = offset + relative_end;
    Ok((
        std::str::from_utf8(&data[offset..end])
            .map_err(|_| ())?
            .to_owned(),
        end + 1,
    ))
}

pub fn get_shortcut_request(app_id: u32, steam_user_id: Option<&str>) -> ShortcutCatalogOutcome {
    let Some(user_id) = steam_user_id else {
        return missing("missing");
    };
    let Some(account_ids) = account_ids(user_id) else {
        return missing("missing");
    };
    let steam_roots = crate::steam_paths::discover_steam_roots();
    get_shortcut_request_from_roots(app_id, &account_ids, &steam_roots)
}

fn get_shortcut_request_from_roots(
    app_id: u32,
    account_ids: &[String],
    roots: &[PathBuf],
) -> ShortcutCatalogOutcome {
    let mut seen_sources = Vec::new();
    let mut seen_records: Vec<BTreeMap<String, VdfValue>> = Vec::new();
    let mut matches: Vec<Option<ResolutionRequest>> = Vec::new();
    for root in roots {
        for account_id in account_ids {
            let path = root
                .join("userdata")
                .join(account_id)
                .join("config/shortcuts.vdf");
            let source = fs::canonicalize(&path).unwrap_or_else(|_| path.clone());
            if seen_sources.contains(&source) {
                continue;
            }
            seen_sources.push(source);
            let data = match read_shortcuts_file(&path) {
                Ok(Some(data)) => data,
                Ok(None) => continue,
                Err(()) => return missing("malformed"),
            };
            let records = match parse_playtime_shortcuts_vdf(&data) {
                Ok(records) => records,
                Err(()) => return missing("malformed"),
            };
            for record in records {
                let Some(VdfValue::Integer(stored_id)) = record.get("appid") else {
                    return missing("malformed");
                };
                if *stored_id as u32 != app_id {
                    continue;
                }
                if normalized_text(record.get("exe")).is_none()
                    || normalized_text(record.get("appname")).is_none()
                {
                    return missing("malformed");
                }
                if seen_records.contains(&record) {
                    continue;
                }
                seen_records.push(record.clone());
                matches.push(request_from_record(&record));
            }
        }
    }
    if matches.is_empty() {
        return missing("missing");
    }
    if matches.len() > 1 {
        return missing("ambiguous");
    }
    match matches.pop().flatten() {
        Some(request) => ShortcutCatalogOutcome {
            request: Some(request),
            reason_code: None,
        },
        None => missing("unsupported"),
    }
}

fn read_shortcuts_file(path: &Path) -> Result<Option<Vec<u8>>, ()> {
    let file = match fs::File::open(path) {
        Ok(file) => file,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(_) => return Ok(None),
    };
    let metadata = file.metadata().map_err(|_| ())?;
    if metadata.len() > MAX_SHORTCUTS_FILE_BYTES {
        return Err(());
    }
    let mut data = Vec::with_capacity(metadata.len() as usize);
    file.take(MAX_SHORTCUTS_FILE_BYTES + 1)
        .read_to_end(&mut data)
        .map_err(|_| ())?;
    if data.len() as u64 > MAX_SHORTCUTS_FILE_BYTES {
        return Err(());
    }
    Ok(Some(data))
}

fn account_ids(user_id: &str) -> Option<Vec<String>> {
    let user_id = user_id.trim();
    if user_id.is_empty() || !user_id.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    let value = user_id.parse::<u128>().ok()?;
    let mut accounts = vec![value.to_string()];
    if value >= STEAM_ID64_BASE {
        let account = value - STEAM_ID64_BASE;
        if account <= u32::MAX as u128 {
            accounts.push(account.to_string());
        }
    }
    Some(accounts)
}

fn missing(reason_code: &'static str) -> ShortcutCatalogOutcome {
    ShortcutCatalogOutcome {
        request: None,
        reason_code: Some(reason_code),
    }
}

fn normalized_text(value: Option<&VdfValue>) -> Option<String> {
    let VdfValue::String(value) = value? else {
        return None;
    };
    let value = value.trim();
    if value.is_empty() || value.chars().count() > 4096 || value.contains('\0') {
        None
    } else {
        Some(value.to_owned())
    }
}

fn request_from_record(record: &BTreeMap<String, VdfValue>) -> Option<ResolutionRequest> {
    let executable = normalized_text(record.get("exe"))?;
    normalized_text(record.get("appname"))?;
    let launch_options = normalized_text(record.get("launchoptions"));
    let start_dir = normalized_text(record.get("startdir"));
    let flatpak_app_id = normalized_text(record.get("flatpakappid"));
    let executable_tokens = parse_tokens(Some(&executable))?;
    let launch_option_tokens = parse_tokens(launch_options.as_deref())?;
    let start_dir_tokens = parse_tokens(start_dir.as_deref())?;
    let normalized = NormalizedShortcutEvidence {
        flatpak_app_id,
        shortcut_exe: Some(executable),
        shortcut_launch_options: launch_options,
        shortcut_start_dir: start_dir,
        command_tokens: executable_tokens
            .iter()
            .chain(&launch_option_tokens)
            .cloned()
            .collect(),
        executable_tokens,
        launch_option_tokens,
        start_dir_tokens,
    };
    let launcher_kind = if is_heroic_shortcut(&normalized) {
        "heroic"
    } else if normalized.flatpak_app_id.is_none()
        && parse_flatpak_app_id(&normalized.launch_option_tokens).is_some()
    {
        "flatpak"
    } else if normalized.flatpak_app_id.is_none()
        && normalized.executable_tokens.len() == 1
        && direct_launch_options_accepted(&normalized.launch_option_tokens)
        && normalized.start_dir_tokens.len() <= 1
    {
        "direct"
    } else {
        return None;
    };
    Some(ResolutionRequest {
        launcher_kind: launcher_kind.to_owned(),
        classification_status: "recognized".to_owned(),
        normalized,
        metadata_candidates: vec![],
    })
}

fn parse_tokens(value: Option<&str>) -> Option<Vec<String>> {
    let Some(value) = value else {
        return Some(vec![]);
    };
    let mut tokens = Vec::new();
    let mut token = String::new();
    let mut quote = None;
    let mut chars = value.chars().peekable();
    while let Some(character) = chars.next() {
        if character == '\\' {
            if let Some(next) = chars.peek().copied() {
                if matches!(next, '\\' | '"' | '\'' | ' ' | '\t') {
                    token.push(next);
                    chars.next();
                    continue;
                }
            }
            token.push(character);
        } else if let Some(open) = quote {
            if character == open {
                quote = None;
            } else {
                token.push(character);
            }
        } else if matches!(character, '"' | '\'') {
            quote = Some(character);
        } else if character.is_whitespace() {
            if !token.is_empty() {
                tokens.push(std::mem::take(&mut token));
            }
        } else {
            token.push(character);
        }
    }
    if quote.is_some()
        || tokens
            .iter()
            .any(|token: &String| token.chars().count() > 4096 || token.contains('\0'))
    {
        return None;
    }
    if !token.is_empty() {
        tokens.push(token);
    }
    Some(tokens)
}

fn is_heroic_shortcut(normalized: &NormalizedShortcutEvidence) -> bool {
    let executable = &normalized.executable_tokens;
    let options = &normalized.launch_option_tokens;
    let flatpak_app = if executable.first().is_some_and(|value| {
        Path::new(value)
            .file_name()
            .is_some_and(|name| name.to_string_lossy().eq_ignore_ascii_case("flatpak"))
    }) {
        parse_flatpak_app_id(options)
    } else {
        None
    };
    executable.len() == 1
        && (heroic_stem(&executable[0])
            || flatpak_app
                .as_deref()
                .is_some_and(|value| value.eq_ignore_ascii_case(HEROIC_FLATPAK_APP_ID)))
        && options
            .iter()
            .any(|option| option.to_lowercase().starts_with("heroic://launch"))
}

fn heroic_stem(value: &str) -> bool {
    let mut name = Path::new(value)
        .file_name()
        .unwrap_or_default()
        .to_string_lossy()
        .to_lowercase();
    for suffix in [".appimage", ".exe", ".x86", ".x86_64"] {
        if let Some(value) = name.strip_suffix(suffix) {
            name = value.to_owned();
            break;
        }
    }
    name == "heroic"
        || (name.starts_with("heroic")
            && name
                .chars()
                .nth(6)
                .is_some_and(|ch| matches!(ch, '-' | '_' | '.')))
}

fn parse_flatpak_app_id(tokens: &[String]) -> Option<String> {
    for (index, token) in tokens.iter().enumerate() {
        if token != "run" {
            continue;
        }
        for candidate in &tokens[index + 1..] {
            if candidate == "--" {
                break;
            }
            if candidate.starts_with('-') {
                continue;
            }
            if candidate.contains('.')
                && !candidate.is_empty()
                && candidate
                    .chars()
                    .all(|ch| FLATPAK_APP_ID_CHARS.contains(ch))
            {
                return Some(candidate.clone());
            }
        }
    }
    None
}

fn direct_launch_options_accepted(tokens: &[String]) -> bool {
    if tokens.is_empty() {
        return true;
    }
    let mut index = 0;
    while index < tokens.len() && environment_assignment(&tokens[index]) {
        index += 1;
    }
    index < tokens.len()
        && tokens[index] == "%command%"
        && !tokens[index + 1..].iter().any(|token| token == "%command%")
}

fn environment_assignment(value: &str) -> bool {
    let Some((key, _)) = value.split_once('=') else {
        return false;
    };
    let mut bytes = key.bytes();
    matches!(bytes.next(), Some(b'A'..=b'Z' | b'a'..=b'z' | b'_'))
        && bytes.all(|byte| byte.is_ascii_alphanumeric() || byte == b'_')
}

pub fn shortcut_details(app_id: u32, steam_user_id: Option<&str>) -> serde_json::Value {
    let result = get_shortcut_request(app_id, steam_user_id);
    let Some(request) = result.request else {
        return serde_json::json!({"status":"failure", "reason":"missing-details"});
    };
    serde_json::json!({
        "status":"success",
        "details": {
            "strShortcutExe": request.normalized.shortcut_exe.unwrap_or_default(),
            "strShortcutLaunchOptions": request.normalized.shortcut_launch_options.unwrap_or_default(),
            "strShortcutStartDir": request.normalized.shortcut_start_dir.unwrap_or_default(),
            "strFlatpakAppID": request.normalized.flatpak_app_id.unwrap_or_default(),
        }
    })
}

pub fn checksum_evidence(app_id: u32, steam_user_id: Option<&str>) -> ShortcutCatalogOutcome {
    get_shortcut_request(app_id, steam_user_id)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn string(key: &str, value: &str) -> Vec<u8> {
        let mut output = vec![1];
        output.extend_from_slice(key.as_bytes());
        output.push(0);
        output.extend_from_slice(value.as_bytes());
        output.push(0);
        output
    }

    fn integer(key: &str, value: i32) -> Vec<u8> {
        let mut output = vec![2];
        output.extend_from_slice(key.as_bytes());
        output.push(0);
        output.extend_from_slice(&value.to_le_bytes());
        output
    }

    fn shortcuts_bytes(records: &[(&str, &str, &str, i32)]) -> Vec<u8> {
        let mut bytes = vec![0];
        bytes.extend_from_slice(b"shortcuts\0");
        for (key, name, exe, app_id) in records {
            bytes.push(0);
            bytes.extend_from_slice(key.as_bytes());
            bytes.push(0);
            bytes.extend(string("appname", name));
            bytes.extend(string("exe", exe));
            bytes.extend(integer("appid", *app_id));
            bytes.push(8);
        }
        bytes.push(8);
        bytes.push(8);
        bytes
    }

    #[test]
    fn parser_keeps_playtime_limits_and_catalog_binds_appid_to_record() {
        let executable = "/games/Game.exe";
        let appid = crate::shortcuts_vdf::shortcut_app_id(executable, "Game");
        let bytes = shortcuts_bytes(&[("0", "Game", executable, appid as i32)]);
        let records = parse_playtime_shortcuts_vdf(&bytes).unwrap();
        let request = request_from_record(&records[0]).unwrap();
        assert_eq!(request.launcher_kind, "direct");
        assert!(
            parse_playtime_shortcuts_vdf(&vec![0; MAX_SHORTCUTS_FILE_BYTES as usize + 1]).is_err()
        );
        assert_eq!(
            account_ids("76561197960265728").unwrap(),
            ["76561197960265728", "0"]
        );
        assert!(account_ids("not-an-id").is_none());
    }

    #[test]
    fn parser_enforces_playtime_record_and_depth_limits() {
        let names: Vec<String> = (0..=MAX_SHORTCUT_RECORDS)
            .map(|index| index.to_string())
            .collect();
        let records: Vec<(&str, &str, &str, i32)> = names
            .iter()
            .map(|name| (name.as_str(), "Game", "/games/Game.exe", 0))
            .collect();
        assert!(parse_playtime_shortcuts_vdf(&shortcuts_bytes(&records)).is_err());

        let mut deeply_nested = vec![0];
        deeply_nested.extend_from_slice(b"shortcuts\0");
        deeply_nested.extend_from_slice(&[0]);
        deeply_nested.extend_from_slice(b"0\0");
        for index in 0..=MAX_VDF_DEPTH {
            deeply_nested.push(0);
            deeply_nested.extend_from_slice(format!("nested{index}\0").as_bytes());
        }
        assert!(parse_playtime_shortcuts_vdf(&deeply_nested).is_err());
    }

    #[test]
    fn request_classifier_handles_flatpak_and_keeps_shell_policy_for_resolution() {
        let flatpak = request_from_record(&BTreeMap::from([
            ("appname".into(), VdfValue::String("Game".into())),
            ("exe".into(), VdfValue::String("/usr/bin/flatpak".into())),
            (
                "launchoptions".into(),
                VdfValue::String("run org.example.Game".into()),
            ),
        ]));
        assert_eq!(flatpak.unwrap().launcher_kind, "flatpak");
        let shell = request_from_record(&BTreeMap::from([
            ("appname".into(), VdfValue::String("Game".into())),
            ("exe".into(), VdfValue::String("/bin/sh".into())),
        ]));
        assert_eq!(shell.unwrap().launcher_kind, "direct");
    }

    #[test]
    fn shortcut_catalog_deduplicates_identical_records_and_rejects_distinct_matches() {
        let exe = "/games/Game.exe";
        let appid = crate::shortcuts_vdf::shortcut_app_id(exe, "Game");
        let root = std::env::temp_dir().join(format!(
            "playtime-shortcut-catalog-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let path = root.join("userdata/123/config/shortcuts.vdf");
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, shortcuts_bytes(&[("0", "Game", exe, appid as i32)])).unwrap();
        let roots = [root.clone(), root.clone()];
        let same = get_shortcut_request_from_roots(appid, &["123".to_owned()], &roots);
        assert_eq!(same.request.unwrap().launcher_kind, "direct");
        fs::write(
            &path,
            shortcuts_bytes(&[
                ("0", "Game", exe, appid as i32),
                ("1", "Game", "/games/Other.exe", appid as i32),
            ]),
        )
        .unwrap();
        let distinct = get_shortcut_request_from_roots(appid, &["123".to_owned()], &[root.clone()]);
        assert_eq!(distinct.reason_code, Some("ambiguous"));
        fs::remove_dir_all(root).unwrap();
    }
}
