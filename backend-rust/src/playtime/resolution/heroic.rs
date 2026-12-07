use super::{
    direct::is_rejected_path,
    filesystem::{FilesystemProbe, ProbeResult},
    models::{NormalizedShortcutEvidence, ResolutionRequest, ResolutionResult},
};
use serde::{
    Deserialize,
    de::{MapAccess, SeqAccess, Visitor},
};
use serde_json::{Map, Number, Value};
use std::{
    collections::HashSet,
    fs,
    path::{Path, PathBuf},
};

const HEROIC_FLATPAK_APP_ID: &str = "com.heroicgameslauncher.hgl";
const MAX_IDENTIFIER_LENGTH: usize = 256;
const MAX_METADATA_BYTES: usize = 256 * 1024;
const MAX_JSON_DEPTH: usize = 32;
const MAX_JSON_NODES: usize = 4096;
const MAX_METADATA_RECORDS: usize = 128;
const MAX_FIELD_LENGTH: usize = 4096;
const RUNNERS: &[&str] = &["legendary", "gog", "nile", "sideload"];

#[derive(Clone, Debug)]
pub struct HeroicConfigRoots {
    native: Option<PathBuf>,
    flatpak: Option<PathBuf>,
}

impl HeroicConfigRoots {
    pub fn discover() -> Self {
        let home = std::env::var_os("HOME")
            .map(PathBuf::from)
            .or_else(std::env::home_dir)
            .unwrap_or_default();
        let native_base = std::env::var_os("XDG_CONFIG_HOME")
            .map(PathBuf::from)
            .unwrap_or_else(|| home.join(".config"));
        Self {
            native: native_base
                .is_absolute()
                .then(|| native_base.join("heroic")),
            flatpak: Some(
                home.join(".var/app")
                    .join(HEROIC_FLATPAK_APP_ID)
                    .join("config/heroic"),
            ),
        }
    }

    fn root(&self, source: Source) -> Option<&Path> {
        match source {
            Source::Native => self.native.as_deref(),
            Source::Flatpak => self.flatpak.as_deref(),
        }
        .filter(|path| path.is_absolute())
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Source {
    Native,
    Flatpak,
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct Identity {
    app_id: String,
    runner: Option<String>,
    alternate_executable: Option<PathBuf>,
    source: Source,
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct Candidate {
    runner: String,
    payload: PathBuf,
    install: Option<PathBuf>,
    sideload: bool,
    missing_executable: bool,
}

pub fn resolve_heroic(request: &ResolutionRequest, probe: &FilesystemProbe) -> ResolutionResult {
    resolve_heroic_with_roots(request, probe, &HeroicConfigRoots::discover())
}

fn resolve_heroic_with_roots(
    request: &ResolutionRequest,
    probe: &FilesystemProbe,
    roots: &HeroicConfigRoots,
) -> ResolutionResult {
    if request.classification_status != "recognized" {
        return heroic_unknown(
            request,
            if request.classification_status == "ambiguous" {
                "ambiguous"
            } else {
                "missing"
            },
            "not_requested",
        );
    }
    let identity = match validated_identity(request) {
        Ok(identity) => identity,
        Err(reason) => return heroic_unknown(request, reason, "not_requested"),
    };
    let candidates = match lookup_candidates(roots.root(identity.source), &identity) {
        Ok(candidates) => candidates,
        Err((reason, status)) => return heroic_unknown(request, reason, status),
    };
    if candidates.is_empty() {
        return heroic_unknown(request, "missing", "not_found");
    }
    if candidates.len() != 1 {
        return heroic_unknown(request, "ambiguous", "resolved");
    }
    probe_candidate(request, &candidates[0], probe)
}

fn heroic_unknown(
    request: &ResolutionRequest,
    reason: &str,
    metadata_status: &str,
) -> ResolutionResult {
    ResolutionResult {
        launcher_kind: request.launcher_kind.clone(),
        classification_status: request.classification_status.clone(),
        metadata_status: metadata_status.to_owned(),
        payload_status: "unknown".to_owned(),
        payload_kind: "unknown".to_owned(),
        provenance: "untrusted_hint".to_owned(),
        reason_code: Some(reason.to_owned()),
        payload_path: None,
    }
}

fn validated_identity(request: &ResolutionRequest) -> Result<Identity, &'static str> {
    let normalized = &request.normalized;
    if !request.metadata_candidates.is_empty()
        || normalized.command_tokens != joined_tokens(normalized)
    {
        return Err("malformed");
    }
    let executable_value = unquoted_string(normalized.shortcut_exe.as_deref())?;
    let executable = absolute_payload_path(&executable_value).ok();
    let (exe_name, expected_token) = if let Some(path) = executable.as_ref() {
        (
            path.file_name()
                .unwrap_or_default()
                .to_string_lossy()
                .to_lowercase(),
            path.to_string_lossy().into_owned(),
        )
    } else {
        let basename = executable_value
            .rsplit('/')
            .next()
            .unwrap_or(&executable_value)
            .to_lowercase();
        if basename != "flatpak" {
            return Err("malformed");
        }
        (basename, executable_value.clone())
    };
    if normalized.executable_tokens != [expected_token] {
        return Err("malformed");
    }
    match normalized.shortcut_start_dir.as_deref() {
        None if !normalized.start_dir_tokens.is_empty() => return Err("malformed"),
        Some(value) => {
            let start =
                absolute_payload_path(&unquoted_string(Some(value))?).map_err(|_| "malformed")?;
            if normalized.start_dir_tokens != [start.to_string_lossy().into_owned()] {
                return Err("malformed");
            }
        }
        _ => {}
    }
    let filtered: Vec<&str> = normalized
        .launch_option_tokens
        .iter()
        .map(String::as_str)
        .filter(|token| !token.starts_with('-'))
        .collect();
    let explicit_flatpak = normalized
        .flatpak_app_id
        .as_deref()
        .is_some_and(|app| app.eq_ignore_ascii_case(HEROIC_FLATPAK_APP_ID));
    let derived_flatpak = normalized.flatpak_app_id.is_none()
        && filtered.len() >= 2
        && filtered[0] == "run"
        && filtered[1].eq_ignore_ascii_case(HEROIC_FLATPAK_APP_ID);
    if exe_name == "flatpak" && (explicit_flatpak || derived_flatpak) {
        if filtered.len() != 3
            || filtered[0] != "run"
            || !filtered[1].eq_ignore_ascii_case(HEROIC_FLATPAK_APP_ID)
            || normalized
                .flatpak_app_id
                .as_deref()
                .is_some_and(|app| !app.eq_ignore_ascii_case(HEROIC_FLATPAK_APP_ID))
        {
            return Err("malformed");
        }
        let mut identity = parse_heroic_uri(filtered[2])?;
        identity.source = Source::Flatpak;
        return Ok(identity);
    }
    if normalized.flatpak_app_id.is_some()
        || executable
            .as_deref()
            .is_none_or(|path| !is_heroic_executable(path))
        || normalized.launch_option_tokens.len() != 1
    {
        return Err("malformed");
    }
    parse_heroic_uri(&normalized.launch_option_tokens[0])
}

fn joined_tokens(normalized: &NormalizedShortcutEvidence) -> Vec<String> {
    normalized
        .executable_tokens
        .iter()
        .chain(&normalized.launch_option_tokens)
        .cloned()
        .collect()
}

fn unquoted_string(value: Option<&str>) -> Result<String, &'static str> {
    let value = value.ok_or("malformed")?;
    if value.is_empty() || value.chars().count() > MAX_FIELD_LENGTH || value.contains('\0') {
        return Err("malformed");
    }
    let first = value.chars().next().unwrap();
    if first == '\'' || first == '"' {
        if !value.ends_with(first) || value.len() < 2 {
            return Err("malformed");
        }
        let inner = &value[first.len_utf8()..value.len() - first.len_utf8()];
        if inner.contains(first) {
            return Err("malformed");
        }
        Ok(inner.to_owned())
    } else if value.chars().any(char::is_whitespace) {
        Err("malformed")
    } else {
        Ok(value.to_owned())
    }
}

fn absolute_payload_path(value: &str) -> Result<PathBuf, &'static str> {
    if value.is_empty()
        || value.chars().count() > MAX_FIELD_LENGTH
        || value.contains('\0')
        || value
            .chars()
            .any(|character| "$`?*[]{}|&;<>".contains(character))
    {
        return Err("malformed");
    }
    let path = Path::new(value);
    if !path.is_absolute()
        || path
            .components()
            .any(|part| matches!(part, std::path::Component::ParentDir))
    {
        return Err("malformed");
    }
    Ok(path.to_path_buf())
}

fn is_heroic_executable(path: &Path) -> bool {
    let mut stem = path
        .file_name()
        .unwrap_or_default()
        .to_string_lossy()
        .to_lowercase();
    for suffix in [".appimage", ".exe", ".x86", ".x86_64"] {
        if let Some(without) = stem.strip_suffix(suffix) {
            stem = without.to_owned();
            break;
        }
    }
    stem == "heroic"
        || (stem.starts_with("heroic")
            && stem
                .chars()
                .nth(6)
                .is_some_and(|ch| matches!(ch, '-' | '_' | '.')))
}

fn parse_heroic_uri(uri: &str) -> Result<Identity, &'static str> {
    if !uri.starts_with("heroic://") {
        return Err("malformed");
    }
    let tail = &uri["heroic://".len()..];
    let head = tail.split_once('#').map_or(tail, |(before, _)| before);
    let (before_query, query) = head
        .split_once('?')
        .map_or((head, None), |(path, query)| (path, Some(query)));
    let (authority, path) = before_query
        .split_once('/')
        .map_or((before_query, ""), |(host, path)| (host, path));
    if !authority.eq_ignore_ascii_case("launch") {
        return Err("malformed");
    }
    let segments: Vec<&str> = path.split('/').filter(|part| !part.is_empty()).collect();
    if !segments.is_empty() {
        if segments.len() > 2 {
            return Err("malformed");
        }
        let app_id = heroic_identifier(&percent_decode(segments[segments.len() - 1], false)?)?;
        let runner = if segments.len() == 2 {
            Some(heroic_runner(&percent_decode(segments[0], false)?)?.to_owned())
        } else {
            None
        };
        return Ok(Identity {
            app_id,
            runner,
            alternate_executable: None,
            source: Source::Native,
        });
    }
    let query = query.ok_or("malformed")?;
    if query.is_empty() || invalid_percent_encoding(query) {
        return Err("malformed");
    }
    let mut values: Vec<(String, String)> = Vec::new();
    for pair in query.split('&') {
        let (name, value) = pair.split_once('=').unwrap_or((pair, ""));
        values.push((percent_decode(name, true)?, percent_decode(value, true)?));
    }
    let encoded_app =
        unique_query_value(&values, &["appName", "appId", "appID"])?.ok_or("malformed")?;
    let app_id = heroic_identifier(&percent_decode(&encoded_app, false)?)?;
    let runner = unique_query_value(&values, &["runner"])?
        .map(|value| heroic_runner(&value).map(str::to_owned))
        .transpose()?;
    let alternate = unique_query_value(&values, &["altExe"])?
        .map(|value| {
            let decoded = percent_decode(&value, false)?;
            absolute_payload_path(&decoded)
        })
        .transpose()?;
    Ok(Identity {
        app_id,
        runner,
        alternate_executable: alternate,
        source: Source::Native,
    })
}

fn unique_query_value(
    values: &[(String, String)],
    names: &[&str],
) -> Result<Option<String>, &'static str> {
    let selected: HashSet<&str> = values
        .iter()
        .filter(|(name, value)| names.contains(&name.as_str()) && !value.is_empty())
        .map(|(_, value)| value.as_str())
        .collect();
    if selected.len() > 1 {
        return Err("ambiguous");
    }
    Ok(selected.into_iter().next().map(str::to_owned))
}

fn heroic_identifier(value: &str) -> Result<String, &'static str> {
    if value.is_empty()
        || value.chars().count() > MAX_IDENTIFIER_LENGTH
        || value.contains('\0')
        || value.chars().any(|ch| matches!(ch, '/' | '\\'))
        || matches!(value, "." | "..")
    {
        return Err("malformed");
    }
    Ok(value.to_owned())
}

fn heroic_runner(value: &str) -> Result<&'static str, &'static str> {
    RUNNERS
        .iter()
        .copied()
        .find(|runner| *runner == value)
        .ok_or("malformed")
}

fn invalid_percent_encoding(value: &str) -> bool {
    let bytes = value.as_bytes();
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] == b'%' {
            if index + 2 >= bytes.len()
                || !bytes[index + 1].is_ascii_hexdigit()
                || !bytes[index + 2].is_ascii_hexdigit()
            {
                return true;
            }
            index += 3;
        } else {
            index += 1;
        }
    }
    false
}

fn percent_decode(value: &str, plus_as_space: bool) -> Result<String, &'static str> {
    if invalid_percent_encoding(value) {
        return Err("malformed");
    }
    let bytes = value.as_bytes();
    let mut decoded = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        match bytes[index] {
            b'%' => {
                let high = (bytes[index + 1] as char).to_digit(16).ok_or("malformed")? as u8;
                let low = (bytes[index + 2] as char).to_digit(16).ok_or("malformed")? as u8;
                decoded.push((high << 4) | low);
                index += 3;
            }
            b'+' if plus_as_space => {
                decoded.push(b' ');
                index += 1;
            }
            byte => {
                decoded.push(byte);
                index += 1;
            }
        }
    }
    Ok(String::from_utf8_lossy(&decoded).into_owned())
}

fn lookup_candidates(
    root: Option<&Path>,
    identity: &Identity,
) -> Result<Vec<Candidate>, (&'static str, &'static str)> {
    let Some(root) = root else {
        return Ok(vec![]);
    };
    let runners: Vec<&str> = identity
        .runner
        .as_deref()
        .map_or_else(|| RUNNERS.to_vec(), |runner| vec![runner]);
    let mut candidates = Vec::new();
    for runner in runners {
        let path = root.join(metadata_path(runner).ok_or(("malformed", "invalid"))?);
        let Some(data) = read_json_file(&path)? else {
            continue;
        };
        let records = matching_records(&data, &identity.app_id, runner)
            .map_err(|reason| (reason, "invalid"))?;
        for record in records {
            if runner == "sideload" {
                let install = record
                    .get("install")
                    .and_then(Value::as_object)
                    .ok_or(("malformed", "invalid"))?;
                let payload = absolute_payload_path(
                    install
                        .get("executable")
                        .and_then(Value::as_str)
                        .ok_or(("malformed", "invalid"))?,
                )
                .map_err(|reason| (reason, "invalid"))?;
                candidates.push(Candidate {
                    runner: runner.to_owned(),
                    payload,
                    install: None,
                    sideload: true,
                    missing_executable: false,
                });
                continue;
            }
            let install_path = absolute_payload_path(
                record
                    .get("install_path")
                    .or_else(|| record.get("installPath"))
                    .and_then(Value::as_str)
                    .ok_or(("malformed", "invalid"))?,
            )
            .map_err(|reason| (reason, "invalid"))?;
            let executable = record.get("executable");
            let missing_executable =
                executable.is_none() || executable.is_some_and(|value| value.as_str() == Some(""));
            if !missing_executable && !executable.is_some_and(Value::is_string) {
                return Err(("malformed", "invalid"));
            }
            if missing_executable {
                candidates.push(Candidate {
                    runner: runner.to_owned(),
                    payload: install_path.clone(),
                    install: Some(install_path),
                    sideload: false,
                    missing_executable: true,
                });
                continue;
            }
            let executable = executable.and_then(Value::as_str).unwrap();
            let relative = Path::new(executable);
            if relative.is_absolute()
                || relative
                    .components()
                    .any(|part| matches!(part, std::path::Component::ParentDir))
                || executable.contains('\\')
                || executable.chars().count() > MAX_FIELD_LENGTH
            {
                return Err(("malformed", "invalid"));
            }
            let default_payload = install_path.join(relative);
            let stored_alternate =
                read_settings(root, &identity.app_id).map_err(|reason| (reason, "invalid"))?;
            let selected = identity
                .alternate_executable
                .as_ref()
                .or(stored_alternate.as_ref())
                .unwrap_or(&default_payload)
                .to_path_buf();
            if !selected.starts_with(&install_path) {
                return Err(("ambiguous", "invalid"));
            }
            candidates.push(Candidate {
                runner: runner.to_owned(),
                payload: selected,
                install: Some(install_path),
                sideload: false,
                missing_executable: false,
            });
        }
    }
    let mut unique = Vec::new();
    for candidate in candidates {
        if !unique.contains(&candidate) {
            unique.push(candidate);
        }
        if unique.len() > MAX_METADATA_CANDIDATES {
            return Err(("malformed", "invalid"));
        }
    }
    Ok(unique)
}

const MAX_METADATA_CANDIDATES: usize = 8;

fn metadata_path(runner: &str) -> Option<&'static str> {
    match runner {
        "legendary" => Some("legendaryConfig/legendary/installed.json"),
        "gog" => Some("gog_store/installed.json"),
        "nile" => Some("nile_store/installed.json"),
        "sideload" => Some("sideload_apps/library.json"),
        _ => None,
    }
}

fn read_json_file(path: &Path) -> Result<Option<Value>, (&'static str, &'static str)> {
    let file = match fs::File::open(path) {
        Ok(file) => file,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) if error.kind() == std::io::ErrorKind::PermissionDenied => {
            return Err(("permission_denied", "invalid"));
        }
        Err(_) => return Err(("probe_failure", "invalid")),
    };
    use std::io::Read;
    let mut bytes = Vec::new();
    file.take((MAX_METADATA_BYTES + 1) as u64)
        .read_to_end(&mut bytes)
        .map_err(|_| ("probe_failure", "invalid"))?;
    if bytes.len() > MAX_METADATA_BYTES {
        return Err(("malformed", "invalid"));
    }
    let text = std::str::from_utf8(&bytes).map_err(|_| ("malformed", "invalid"))?;
    let mut deserializer = serde_json::Deserializer::from_str(text);
    let value = UniqueValue::deserialize(&mut deserializer)
        .map_err(|_| ("malformed", "invalid"))?
        .0;
    deserializer.end().map_err(|_| ("malformed", "invalid"))?;
    validate_json_shape(&value).map_err(|_| ("malformed", "invalid"))?;
    Ok(Some(value))
}

struct UniqueValue(Value);

impl<'de> Deserialize<'de> for UniqueValue {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct ValueVisitor;
        impl<'de> Visitor<'de> for ValueVisitor {
            type Value = UniqueValue;
            fn expecting(&self, formatter: &mut std::fmt::Formatter) -> std::fmt::Result {
                formatter.write_str("JSON value with unique keys")
            }
            fn visit_bool<E: serde::de::Error>(self, value: bool) -> Result<Self::Value, E> {
                Ok(UniqueValue(Value::Bool(value)))
            }
            fn visit_i64<E: serde::de::Error>(self, value: i64) -> Result<Self::Value, E> {
                Ok(UniqueValue(Value::Number(Number::from(value))))
            }
            fn visit_u64<E: serde::de::Error>(self, value: u64) -> Result<Self::Value, E> {
                Ok(UniqueValue(Value::Number(Number::from(value))))
            }
            fn visit_f64<E: serde::de::Error>(self, value: f64) -> Result<Self::Value, E> {
                Number::from_f64(value)
                    .map(|number| UniqueValue(Value::Number(number)))
                    .ok_or_else(|| E::custom("invalid number"))
            }
            fn visit_str<E: serde::de::Error>(self, value: &str) -> Result<Self::Value, E> {
                Ok(UniqueValue(Value::String(value.to_owned())))
            }
            fn visit_string<E: serde::de::Error>(self, value: String) -> Result<Self::Value, E> {
                Ok(UniqueValue(Value::String(value)))
            }
            fn visit_unit<E: serde::de::Error>(self) -> Result<Self::Value, E> {
                Ok(UniqueValue(Value::Null))
            }
            fn visit_none<E: serde::de::Error>(self) -> Result<Self::Value, E> {
                Ok(UniqueValue(Value::Null))
            }
            fn visit_seq<A: SeqAccess<'de>>(
                self,
                mut sequence: A,
            ) -> Result<Self::Value, A::Error> {
                let mut values = Vec::new();
                while let Some(value) = sequence.next_element::<UniqueValue>()? {
                    values.push(value.0);
                }
                Ok(UniqueValue(Value::Array(values)))
            }
            fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Self::Value, A::Error> {
                let mut values = Map::new();
                while let Some((key, value)) = map.next_entry::<String, UniqueValue>()? {
                    if let Some(previous) = values.get(&key) {
                        if previous != &value.0 {
                            return Err(serde::de::Error::custom("conflicting duplicate key"));
                        }
                    } else {
                        values.insert(key, value.0);
                    }
                }
                Ok(UniqueValue(Value::Object(values)))
            }
        }
        deserializer.deserialize_any(ValueVisitor)
    }
}

fn validate_json_shape(value: &Value) -> Result<(), ()> {
    let mut pending = vec![(value, 0usize)];
    let mut nodes = 0usize;
    while let Some((value, depth)) = pending.pop() {
        nodes += 1;
        if nodes > MAX_JSON_NODES || depth > MAX_JSON_DEPTH {
            return Err(());
        }
        match value {
            Value::Object(object) => {
                for (key, value) in object {
                    if key.chars().count() > MAX_FIELD_LENGTH {
                        return Err(());
                    }
                    pending.push((value, depth + 1));
                }
            }
            Value::Array(values) => pending.extend(values.iter().map(|value| (value, depth + 1))),
            Value::String(text) if text.chars().count() > MAX_FIELD_LENGTH => return Err(()),
            _ => {}
        }
    }
    Ok(())
}

fn matching_records<'a>(
    data: &'a Value,
    app_id: &str,
    runner: &str,
) -> Result<Vec<&'a Map<String, Value>>, &'static str> {
    let object = data.as_object().ok_or("malformed")?;
    if runner == "legendary" {
        if object.len() > MAX_METADATA_RECORDS {
            return Err("malformed");
        }
        if let Some(value) = object.get(app_id) {
            let record = value.as_object().ok_or("malformed")?;
            validate_record_identity(record, app_id, runner)?;
            return Ok(vec![record]);
        }
        for (key, value) in object {
            let Some(record) = value.as_object() else {
                continue;
            };
            if record_identifiers(record)?
                .iter()
                .any(|value| *value == app_id)
            {
                validate_record_identity(record, app_id, runner)?;
                if key != app_id {
                    return Err("ambiguous");
                }
            }
        }
        return Ok(vec![]);
    }
    let collection_name = if runner == "sideload" {
        "games"
    } else {
        "installed"
    };
    let Some(collection_value) = object.get(collection_name) else {
        return Ok(vec![]);
    };
    let collection = collection_value.as_array().ok_or("malformed")?;
    if collection.len() > MAX_METADATA_RECORDS {
        return Err("malformed");
    }
    let mut matches = Vec::new();
    for value in collection {
        let record = value.as_object().ok_or("malformed")?;
        if record_identifiers(record)?
            .iter()
            .any(|value| *value == app_id)
        {
            validate_record_identity(record, app_id, runner)?;
            matches.push(record);
        }
    }
    Ok(matches)
}

fn record_identifiers(record: &Map<String, Value>) -> Result<Vec<&str>, &'static str> {
    let mut values = Vec::new();
    for key in ["app_name", "appName", "app_id", "appId", "appID"] {
        if let Some(value) = record.get(key) {
            values.push(value.as_str().ok_or("malformed")?);
        }
    }
    Ok(values)
}

fn validate_record_identity(
    record: &Map<String, Value>,
    app_id: &str,
    runner: &str,
) -> Result<(), &'static str> {
    if record_identifiers(record)?
        .iter()
        .any(|value| *value != app_id)
    {
        return Err("ambiguous");
    }
    for key in ["runner", "source"] {
        if let Some(value) = record.get(key) {
            let value = value.as_str().ok_or("malformed")?;
            if value != runner {
                return Err("ambiguous");
            }
        }
    }
    Ok(())
}

fn read_settings(root: &Path, app_id: &str) -> Result<Option<PathBuf>, &'static str> {
    let path = root.join("GamesConfig").join(format!("{app_id}.json"));
    let Some(data) = read_json_file(&path).map_err(|(reason, _)| reason)? else {
        return Ok(None);
    };
    let object = data.as_object().ok_or("malformed")?;
    let Some(settings) = object.get(app_id) else {
        return Ok(None);
    };
    let settings = settings.as_object().ok_or("malformed")?;
    match settings.get("targetExe") {
        None | Some(Value::Null) => Ok(None),
        Some(value) => absolute_payload_path(value.as_str().ok_or("malformed")?).map(Some),
    }
}

fn probe_candidate(
    request: &ResolutionRequest,
    candidate: &Candidate,
    probe: &FilesystemProbe,
) -> ResolutionResult {
    let result = probe.probe_regular_file(&candidate.payload);
    if candidate.missing_executable {
        if result.reason_code.as_deref() == Some("drive_disconnected") {
            return heroic_probe_failure(request, &result);
        }
        return heroic_unknown(request, "malformed", "invalid");
    }
    if let Some(reason) = result.reason_code.as_deref() {
        return heroic_probe_failure(request, &result).with_reason(reason);
    }
    let Some(path) = result.payload_path.as_deref() else {
        return heroic_unknown(request, "probe_failure", "resolved");
    };
    if is_rejected_path(path) || (!candidate.sideload && !payload_evidence(path, &result)) {
        return heroic_unknown(request, "unsupported", "resolved");
    }
    ResolutionResult {
        launcher_kind: request.launcher_kind.clone(),
        classification_status: request.classification_status.clone(),
        metadata_status: "resolved".to_owned(),
        payload_status: "reachable".to_owned(),
        payload_kind: "file".to_owned(),
        provenance: "heroic_metadata".to_owned(),
        reason_code: None,
        payload_path: Some(path.to_owned()),
    }
}

trait WithReason {
    fn with_reason(self, reason: &str) -> Self;
}
impl WithReason for ResolutionResult {
    fn with_reason(mut self, reason: &str) -> Self {
        self.reason_code = Some(reason.to_owned());
        self
    }
}

fn heroic_probe_failure(request: &ResolutionRequest, result: &ProbeResult) -> ResolutionResult {
    let reason = result.reason_code.as_deref().unwrap_or("probe_failure");
    if matches!(
        reason,
        "drive_disconnected" | "kind_mismatch" | "payload_missing"
    ) {
        ResolutionResult {
            launcher_kind: request.launcher_kind.clone(),
            classification_status: request.classification_status.clone(),
            metadata_status: "resolved".to_owned(),
            payload_status: "unreachable".to_owned(),
            payload_kind: "unknown".to_owned(),
            provenance: "heroic_metadata".to_owned(),
            reason_code: Some(reason.to_owned()),
            payload_path: None,
        }
    } else {
        heroic_unknown(request, reason, "resolved")
    }
}

fn payload_evidence(path: &str, result: &ProbeResult) -> bool {
    let Some(kind) = super::direct::payload_kind(path) else {
        return false;
    };
    super::direct::payload_evidence(Some(kind), result)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        fs,
        sync::atomic::{AtomicU64, Ordering},
    };

    static NEXT: AtomicU64 = AtomicU64::new(0);

    fn temp_dir() -> PathBuf {
        let root = std::env::temp_dir().join(format!(
            "playtime-heroic-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir_all(root.join("legendaryConfig/legendary")).unwrap();
        root
    }

    fn request(_root: &Path, runner: &str, app: &str) -> ResolutionRequest {
        let executable = "/opt/Heroic/heroic";
        let uri = format!("heroic://launch?appName={app}&runner={runner}");
        ResolutionRequest {
            launcher_kind: "heroic".into(),
            classification_status: "recognized".into(),
            normalized: NormalizedShortcutEvidence {
                flatpak_app_id: None,
                shortcut_exe: Some(executable.into()),
                shortcut_launch_options: Some(uri.clone()),
                shortcut_start_dir: None,
                executable_tokens: vec![executable.into()],
                launch_option_tokens: vec![uri],
                start_dir_tokens: vec![],
                command_tokens: vec![
                    executable.into(),
                    format!("heroic://launch?appName={app}&runner={runner}"),
                ],
            },
            metadata_candidates: vec![],
        }
    }

    #[test]
    fn resolves_heroic_install_metadata_and_alternate_executable() {
        let root = temp_dir();
        let install = root.join("Games/Game");
        fs::create_dir_all(install.join("bin")).unwrap();
        let payload = install.join("bin/Game.exe");
        fs::write(&payload, b"MZgame").unwrap();
        fs::write(root.join("legendaryConfig/legendary/installed.json"), format!(r#"{{"game":{{"app_name":"game","install_path":"{}","executable":"bin/Game.exe"}}}}"#, install.display())).unwrap();
        let config = HeroicConfigRoots {
            native: Some(root.clone()),
            flatpak: None,
        };
        let result = resolve_heroic_with_roots(
            &request(&root, "legendary", "game"),
            &FilesystemProbe::default(),
            &config,
        );
        assert_eq!(result.payload_status, "reachable");
        assert_eq!(
            result.payload_path.as_deref(),
            Some(fs::canonicalize(payload).unwrap().to_str().unwrap())
        );
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn alternate_heroic_executable_is_double_decoded_and_stays_inside_install() {
        let root = temp_dir();
        let install = root.join("Games/Game");
        fs::create_dir_all(install.join("bin")).unwrap();
        let default = install.join("bin/Default.exe");
        let stored = install.join("bin/Stored.exe");
        let alternate = install.join("bin/Alternate Game.exe");
        for path in [&default, &stored, &alternate] {
            fs::write(path, b"MZgame").unwrap();
        }
        fs::create_dir_all(root.join("GamesConfig")).unwrap();
        fs::write(
            root.join("GamesConfig/game.json"),
            format!(r#"{{"game":{{"targetExe":"{}"}}}}"#, stored.display()),
        )
        .unwrap();
        fs::write(root.join("legendaryConfig/legendary/installed.json"), format!(r#"{{"game":{{"app_name":"game","install_path":"{}","executable":"bin/Default.exe"}}}}"#, install.display())).unwrap();
        let mut shortcut = request(&root, "legendary", "game");
        let uri = format!(
            "heroic://launch?appName=game&runner=legendary&altExe={}",
            alternate.to_string_lossy().replace(" ", "%2520")
        );
        shortcut.normalized.shortcut_launch_options = Some(uri.clone());
        shortcut.normalized.launch_option_tokens = vec![uri.clone()];
        shortcut.normalized.command_tokens = vec!["/opt/Heroic/heroic".into(), uri];
        let roots = HeroicConfigRoots {
            native: Some(root.clone()),
            flatpak: None,
        };
        let result = resolve_heroic_with_roots(&shortcut, &FilesystemProbe::default(), &roots);
        assert_eq!(
            result.payload_path.as_deref(),
            Some(fs::canonicalize(alternate).unwrap().to_str().unwrap())
        );
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn flatpak_heroic_uri_uses_flatpak_root_and_sideload_accepts_regular_payloads() {
        let root = temp_dir();
        let flatpak_root = root.join("flatpak");
        let install = flatpak_root.join("Games/Game");
        fs::create_dir_all(flatpak_root.join("legendaryConfig/legendary")).unwrap();
        fs::create_dir_all(install.join("bin")).unwrap();
        let game = install.join("bin/Game.exe");
        fs::write(&game, b"MZgame").unwrap();
        fs::write(flatpak_root.join("legendaryConfig/legendary/installed.json"), format!(r#"{{"game":{{"app_name":"game","install_path":"{}","executable":"bin/Game.exe"}}}}"#, install.display())).unwrap();
        let mut shortcut = request(&root, "legendary", "game");
        let uri = "heroic://launch/legendary/game".to_owned();
        shortcut.normalized.flatpak_app_id = Some(HEROIC_FLATPAK_APP_ID.to_owned());
        shortcut.normalized.shortcut_exe = Some("/usr/bin/flatpak".into());
        shortcut.normalized.shortcut_launch_options =
            Some(format!("run {HEROIC_FLATPAK_APP_ID} -- {uri}"));
        shortcut.normalized.executable_tokens = vec!["/usr/bin/flatpak".into()];
        shortcut.normalized.launch_option_tokens = vec![
            "run".into(),
            HEROIC_FLATPAK_APP_ID.into(),
            "--".into(),
            uri.clone(),
        ];
        shortcut.normalized.command_tokens = vec![
            "/usr/bin/flatpak".into(),
            "run".into(),
            HEROIC_FLATPAK_APP_ID.into(),
            "--".into(),
            uri,
        ];
        let roots = HeroicConfigRoots {
            native: Some(root.clone()),
            flatpak: Some(flatpak_root.clone()),
        };
        let result = resolve_heroic_with_roots(&shortcut, &FilesystemProbe::default(), &roots);
        assert_eq!(
            result.payload_path.as_deref(),
            Some(fs::canonicalize(game).unwrap().to_str().unwrap())
        );

        let rom = root.join("ROMs/game.chd");
        fs::create_dir_all(rom.parent().unwrap()).unwrap();
        fs::write(&rom, b"disc image").unwrap();
        fs::create_dir_all(root.join("sideload_apps")).unwrap();
        fs::write(root.join("sideload_apps/library.json"), format!(r#"{{"games":[{{"app_name":"rom","runner":"sideload","install":{{"executable":"{}"}}}}]}}"#, rom.display())).unwrap();
        let rom_request = request(&root, "sideload", "rom");
        let native_roots = HeroicConfigRoots {
            native: Some(root.clone()),
            flatpak: None,
        };
        let rom_result =
            resolve_heroic_with_roots(&rom_request, &FilesystemProbe::default(), &native_roots);
        assert_eq!(rom_result.payload_status, "reachable");
        assert_eq!(
            rom_result.payload_path.as_deref(),
            Some(fs::canonicalize(rom).unwrap().to_str().unwrap())
        );
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn rejects_conflicting_duplicate_metadata_and_traversal() {
        let root = temp_dir();
        fs::write(root.join("legendaryConfig/legendary/installed.json"), r#"{"game":{"app_name":"game","install_path":"/games/a","executable":"x"},"game":{"app_name":"other","install_path":"/games/b","executable":"y"}}"#).unwrap();
        let config = HeroicConfigRoots {
            native: Some(root.clone()),
            flatpak: None,
        };
        assert_eq!(
            resolve_heroic_with_roots(
                &request(&root, "legendary", "game"),
                &FilesystemProbe::default(),
                &config
            )
            .reason_code
            .as_deref(),
            Some("malformed")
        );
        assert_eq!(absolute_payload_path("/games/../outside"), Err("malformed"));
        fs::remove_dir_all(root).unwrap();
    }
}
