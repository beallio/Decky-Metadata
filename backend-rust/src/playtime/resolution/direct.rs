use super::{
    filesystem::{FilesystemProbe, ProbeResult},
    models::{ResolutionRequest, ResolutionResult},
};
use std::{
    path::Path,
    process::{Command, Stdio},
    thread,
    time::{Duration, Instant},
};

const FLATPAK_TIMEOUT: Duration = Duration::from_millis(250);
const UNSAFE_LITERAL: &str = "?*[]{}|&;<>";
const WRAPPER_SUFFIXES: &[&str] = &[".desktop", ".py", ".sh"];
const SHARED_LAUNCHERS: &[&str] = &[
    "bottles",
    "bottles.appimage",
    "bottles-cli",
    "cartridges",
    "flatpak",
    "gamescope",
    "gamehub",
    "heroic",
    "heroic.appimage",
    "itch",
    "legendary",
    "lutris",
    "minigalaxy",
    "proton",
    "rpcs3",
    "rpcs3.appimage",
    "retroarch",
    "ryujinx",
    "ryujinx.appimage",
    "steam",
    "wine",
    "wine64",
];
const KNOWN_LAUNCHERS: &[&str] = &[
    "bottles",
    "cartridges",
    "gamehub",
    "heroic",
    "itch",
    "legendary",
    "lutris",
    "minigalaxy",
    "playnite",
    "proton",
    "steam",
    "ubisoftconnect",
    "wine",
];
const KNOWN_EMULATORS: &[&str] = &[
    "cemu",
    "dolphin",
    "duckstation",
    "pcsx2",
    "ppsspp",
    "retroarch",
    "rpcs3",
    "ryujinx",
];
const KNOWN_SHELLS: &[&str] = &[
    "ash",
    "bash",
    "busybox",
    "cmd",
    "csh",
    "dash",
    "fish",
    "ksh",
    "mksh",
    "nu",
    "pdksh",
    "powershell",
    "pwsh",
    "rbash",
    "sh",
    "tcsh",
    "xonsh",
    "zsh",
];

pub fn resolve_direct(request: &ResolutionRequest, probe: &FilesystemProbe) -> ResolutionResult {
    if request.classification_status != "recognized" {
        return ResolutionResult::unknown(
            &request.launcher_kind,
            &request.classification_status,
            if request.classification_status == "ambiguous" {
                "ambiguous"
            } else {
                "missing"
            },
        );
    }
    let candidate = match validated_direct_candidate(request) {
        Ok(candidate) => candidate,
        Err(reason) => {
            return ResolutionResult::unknown(
                &request.launcher_kind,
                &request.classification_status,
                reason,
            );
        }
    };
    if is_rejected_path(&candidate) || payload_kind(&candidate).is_none() {
        return ResolutionResult::unknown(
            &request.launcher_kind,
            &request.classification_status,
            "unsupported",
        );
    }
    let result = probe.probe_regular_file(Path::new(&candidate));
    if let Some(reason) = result.reason_code.as_deref() {
        return if matches!(
            reason,
            "drive_disconnected" | "kind_mismatch" | "payload_missing"
        ) {
            ResolutionResult::unreachable(request, reason)
        } else {
            ResolutionResult::unknown(
                &request.launcher_kind,
                &request.classification_status,
                reason,
            )
        };
    }
    let Some(path) = result.payload_path.as_deref() else {
        return ResolutionResult::unknown(
            &request.launcher_kind,
            &request.classification_status,
            "probe_failure",
        );
    };
    if is_rejected_path(&path) || !payload_evidence(payload_kind(&path), &result) {
        return ResolutionResult::unknown(
            &request.launcher_kind,
            &request.classification_status,
            "unsupported",
        );
    }
    ResolutionResult::reachable(request, path.to_owned())
}

pub fn resolve_flatpak(request: &ResolutionRequest) -> ResolutionResult {
    if request.classification_status != "recognized" {
        return ResolutionResult::unknown(
            &request.launcher_kind,
            &request.classification_status,
            if request.classification_status == "ambiguous" {
                "ambiguous"
            } else {
                "missing"
            },
        );
    }
    let app_id = match request.normalized.flatpak_app_id.as_deref() {
        Some(app_id) if valid_flatpak_app_id(app_id) => app_id,
        _ => {
            return ResolutionResult::unknown(
                &request.launcher_kind,
                &request.classification_status,
                "malformed",
            );
        }
    };
    match flatpak_installed_location(app_id) {
        Ok(Some(path)) => ResolutionResult {
            launcher_kind: request.launcher_kind.clone(),
            classification_status: request.classification_status.clone(),
            metadata_status: "not_requested".to_owned(),
            payload_status: "reachable".to_owned(),
            payload_kind: "directory".to_owned(),
            provenance: "untrusted_hint".to_owned(),
            reason_code: None,
            payload_path: Some(path),
        },
        Ok(None) => ResolutionResult::unreachable(request, "payload_missing"),
        Err(reason) => ResolutionResult::unknown(
            &request.launcher_kind,
            &request.classification_status,
            reason,
        ),
    }
}

pub fn is_flatpak_app_installed(app_id: &str) -> bool {
    valid_flatpak_app_id(app_id) && flatpak_installed_location(app_id).ok().flatten().is_some()
}

pub fn flatpak_installed_location(app_id: &str) -> Result<Option<String>, &'static str> {
    if !valid_flatpak_app_id(app_id) {
        return Ok(None);
    }
    let mut command = Command::new("flatpak");
    command
        .args(["info", "--show-location", app_id])
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    if let Some(original) = std::env::var_os("LD_LIBRARY_PATH_ORIG").filter(|v| !v.is_empty()) {
        command.env("LD_LIBRARY_PATH", original);
    } else {
        command.env_remove("LD_LIBRARY_PATH");
    }
    command.env_remove("LD_LIBRARY_PATH_ORIG");
    let mut child = command.spawn().map_err(|_| "probe_failure")?;
    let deadline = Instant::now() + FLATPAK_TIMEOUT;
    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                let output = child.wait_with_output().map_err(|_| "probe_failure")?;
                if !status.success() {
                    return Ok(None);
                }
                let location = String::from_utf8_lossy(&output.stdout).trim().to_owned();
                return Ok((!location.is_empty()).then_some(location));
            }
            Ok(None) if Instant::now() < deadline => thread::sleep(Duration::from_millis(5)),
            Ok(None) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err("probe_failure");
            }
            Err(_) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err("probe_failure");
            }
        }
    }
}

fn validated_direct_candidate(request: &ResolutionRequest) -> Result<String, &'static str> {
    let normalized = &request.normalized;
    let candidate = parse_single_literal_path(normalized.shortcut_exe.as_deref())?;
    let start_directory = normalized
        .shortcut_start_dir
        .as_deref()
        .map(|value| parse_single_literal_path(Some(value)))
        .transpose()?;
    let mut expected_command = vec![candidate.clone()];
    expected_command.extend(normalized.launch_option_tokens.iter().cloned());
    if normalized.flatpak_app_id.is_some()
        || normalized.executable_tokens != [candidate.clone()]
        || normalized.command_tokens != expected_command
        || !direct_launch_options_accepted(&normalized.launch_option_tokens)
        || (normalized.shortcut_launch_options.is_none()
            && !normalized.launch_option_tokens.is_empty())
        || (normalized.shortcut_launch_options.is_some()
            && normalized.launch_option_tokens.is_empty())
        || normalized.start_dir_tokens
            != start_directory
                .as_deref()
                .map_or_else(Vec::new, |value| vec![value.to_owned()])
    {
        return Err("malformed");
    }
    Ok(candidate)
}

fn parse_single_literal_path(value: Option<&str>) -> Result<String, &'static str> {
    let value = value.ok_or("missing")?;
    let candidate = if let Some(quote) = value.chars().next().filter(|c| *c == '\'' || *c == '"') {
        if value.len() < 2 || !value.ends_with(quote) {
            return Err("malformed");
        }
        let inner = &value[quote.len_utf8()..value.len() - quote.len_utf8()];
        if inner.contains(quote) {
            return Err("malformed");
        }
        inner
    } else {
        if value.chars().any(char::is_whitespace) {
            return Err("malformed");
        }
        value
    };
    if candidate.is_empty()
        || !candidate.starts_with('/')
        || candidate
            .chars()
            .any(|character| matches!(character, '$' | '`'))
        || candidate
            .chars()
            .any(|character| UNSAFE_LITERAL.contains(character))
        || contains_percent_variable(candidate)
        || candidate.contains("!(")
        || candidate.contains("+(")
        || candidate.contains("@(")
    {
        return Err("malformed");
    }
    Ok(candidate.to_owned())
}

fn contains_percent_variable(value: &str) -> bool {
    let bytes = value.as_bytes();
    for start in 0..bytes.len() {
        if bytes[start] != b'%' {
            continue;
        }
        let mut index = start + 1;
        if index >= bytes.len() || !bytes[index].is_ascii_alphabetic() {
            continue;
        }
        index += 1;
        while index < bytes.len() && (bytes[index].is_ascii_alphanumeric() || bytes[index] == b'_')
        {
            index += 1;
        }
        if index < bytes.len() && bytes[index] == b'%' {
            return true;
        }
    }
    false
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
    let Some((name, _)) = value.split_once('=') else {
        return false;
    };
    let mut bytes = name.bytes();
    matches!(bytes.next(), Some(b'A'..=b'Z' | b'a'..=b'z' | b'_'))
        && bytes.all(|byte| byte.is_ascii_alphanumeric() || byte == b'_')
}

pub(super) fn payload_kind(path: &str) -> Option<&'static str> {
    let Some(extension) = Path::new(path).extension() else {
        return Some("native");
    };
    let suffix = extension.to_string_lossy().to_ascii_lowercase();
    if suffix.is_empty() {
        return Some("native");
    }
    match suffix.as_str() {
        "exe" => Some("windows"),
        "appimage" => Some("appimage"),
        "x86" | "x86_64" => Some("native"),
        _ => None,
    }
}

pub(super) fn payload_evidence(kind: Option<&str>, result: &ProbeResult) -> bool {
    match kind {
        Some("windows") => result
            .file_header
            .as_deref()
            .is_some_and(|header| header.starts_with(b"MZ")),
        Some("appimage" | "native") => {
            result.file_mode.is_some_and(|mode| mode & 0o111 != 0)
                && result.file_header.as_deref() == Some(b"\x7fELF")
        }
        _ => false,
    }
}

pub(super) fn is_rejected_path(candidate: &str) -> bool {
    let lowercase = candidate.to_lowercase();
    let name = Path::new(candidate)
        .file_name()
        .unwrap_or_default()
        .to_string_lossy()
        .to_lowercase();
    let stem = remove_payload_suffix(&name);
    known_variant(&name, SHARED_LAUNCHERS)
        || known_variant(stem, SHARED_LAUNCHERS)
        || known_variant(stem, KNOWN_LAUNCHERS)
        || known_variant(stem, KNOWN_EMULATORS)
        || known_variant(stem, KNOWN_SHELLS)
        || name.contains("launcher")
        || name.contains("emulator")
        || [
            "/app/bin/",
            "/bin/",
            "/sbin/",
            "/usr/bin/",
            "/usr/local/bin/",
        ]
        .iter()
        .any(|prefix| lowercase.starts_with(prefix))
        || lowercase.contains("/emulation/tools/launchers/")
        || lowercase.contains("/proton ")
        || lowercase.contains("/steam/steamapps/common/proton")
        || WRAPPER_SUFFIXES.iter().any(|suffix| name.ends_with(suffix))
}

fn remove_payload_suffix(name: &str) -> &str {
    [".appimage", ".exe", ".x86_64", ".x86"]
        .iter()
        .find_map(|suffix| name.strip_suffix(suffix))
        .unwrap_or(name)
}

fn known_variant(stem: &str, known: &[&str]) -> bool {
    known.iter().any(|candidate| {
        stem == *candidate
            || stem
                .strip_prefix(candidate)
                .and_then(|rest| rest.chars().next())
                .is_some_and(|ch| matches!(ch, '-' | '_' | '.'))
    })
}

fn valid_flatpak_app_id(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 255
        && value
            .chars()
            .all(|character| character.is_ascii_alphanumeric() || "-._+".contains(character))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::playtime::resolution::models::NormalizedShortcutEvidence;
    use std::{
        fs,
        sync::atomic::{AtomicU64, Ordering},
    };

    static NEXT: AtomicU64 = AtomicU64::new(0);

    fn request(path: &str, options: Vec<String>) -> ResolutionRequest {
        let mut command = vec![path.to_owned()];
        command.extend(options.iter().cloned());
        ResolutionRequest {
            launcher_kind: "direct".into(),
            classification_status: "recognized".into(),
            normalized: NormalizedShortcutEvidence {
                flatpak_app_id: None,
                shortcut_exe: Some(path.into()),
                shortcut_launch_options: (!options.is_empty()).then(|| options.join(" ")),
                shortcut_start_dir: None,
                executable_tokens: vec![path.into()],
                launch_option_tokens: options,
                start_dir_tokens: vec![],
                command_tokens: command,
            },
            metadata_candidates: vec![],
        }
    }

    #[test]
    fn direct_resolves_verified_windows_file_and_rejects_unverified_runner() {
        let root = std::env::temp_dir().join(format!(
            "playtime-direct-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir(&root).unwrap();
        let game = root.join("Game.exe");
        fs::write(&game, b"MZpayload").unwrap();
        let result = resolve_direct(
            &request(game.to_str().unwrap(), vec![]),
            &FilesystemProbe::default(),
        );
        assert_eq!(result.payload_status, "reachable");
        assert_eq!(
            result.payload_path.as_deref(),
            Some(fs::canonicalize(&game).unwrap().to_str().unwrap())
        );
        let launcher = request("/usr/bin/steam", vec![]);
        assert_eq!(
            resolve_direct(&launcher, &FilesystemProbe::default())
                .reason_code
                .as_deref(),
            Some("unsupported")
        );
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn direct_launch_options_require_one_command_placeholder_after_assignments() {
        assert!(direct_launch_options_accepted(&[
            "MANGOHUD=1".into(),
            "%command%".into(),
            "-foo".into()
        ]));
        assert!(!direct_launch_options_accepted(&[
            "--prefix".into(),
            "%command%".into()
        ]));
        assert!(!direct_launch_options_accepted(&[
            "%command%".into(),
            "%command%".into()
        ]));
    }

    #[test]
    fn flatpak_id_validation_is_fail_closed() {
        assert!(valid_flatpak_app_id("org.example.Game+beta"));
        assert!(!valid_flatpak_app_id("../org.example.Game"));
        assert!(!valid_flatpak_app_id(""));
    }
}
