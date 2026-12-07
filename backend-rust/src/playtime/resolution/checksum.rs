use super::{
    coordinator::resolve_batch, models::ResolutionRequest, steam_shortcuts::checksum_evidence,
};
use ring::digest::{Context, SHA256};
use serde_json::{Value, json};
use std::{
    fs,
    io::{self, Read, Seek, SeekFrom},
    path::Path,
};

const CHUNK_SIZE: u64 = 16 * 1024 * 1024;
const FULL_HASH_LIMIT: u64 = CHUNK_SIZE * 2;
const HASH_BUFFER_SIZE: usize = 128 * 1024;

pub async fn get_checksum(evidence: &Value, steam_user_id: Option<&str>) -> Value {
    let Some(app_id) = checksum_app_id(evidence) else {
        return checksum_result(None, "unsupported_shortcut", Some("malformed"));
    };
    let steam_user_id = steam_user_id.map(str::to_owned);
    let catalog =
        tokio::task::spawn_blocking(move || checksum_evidence(app_id, steam_user_id.as_deref()))
            .await;
    let catalog = match catalog {
        Ok(outcome) => outcome,
        Err(_) => return checksum_result(None, "payload_unavailable", Some("probe_failure")),
    };
    let Some(request) = catalog.request else {
        return checksum_result(
            None,
            "unsupported_shortcut",
            Some(catalog.reason_code.unwrap_or("malformed")),
        );
    };
    checksum_request(&request).await
}

pub async fn checksum_request(request: &ResolutionRequest) -> Value {
    let request_value = request.to_value();
    let resolution = resolve_batch(&json!([request_value])).await;
    let result = resolution
        .get("results")
        .and_then(Value::as_array)
        .and_then(|values| values.first());
    let Some(result) = result else {
        return checksum_result(None, "unsupported_shortcut", Some("malformed"));
    };
    if resolution
        .get("error")
        .is_some_and(|value| !value.is_null())
    {
        return checksum_result(None, "unsupported_shortcut", Some("malformed"));
    }
    let status = result
        .get("payloadStatus")
        .and_then(Value::as_str)
        .unwrap_or("unknown");
    let kind = result
        .get("payloadKind")
        .and_then(Value::as_str)
        .unwrap_or("unknown");
    let payload = result.get("payloadPath").and_then(Value::as_str);
    if status != "reachable" || kind != "file" || payload.is_none() {
        let reason = result.get("reasonCode").and_then(Value::as_str);
        let launcher = result
            .get("launcherKind")
            .and_then(Value::as_str)
            .unwrap_or("");
        let metadata = result
            .get("metadataStatus")
            .and_then(Value::as_str)
            .unwrap_or("");
        let (status, reason) =
            if launcher == "heroic" && matches!(metadata, "not_found" | "invalid") {
                ("missing_metadata", reason)
            } else if matches!(reason, Some("unsupported" | "ambiguous" | "malformed")) {
                ("unsupported_shortcut", reason)
            } else {
                ("payload_unavailable", reason)
            };
        return checksum_result(None, status, reason);
    }
    let path = payload.unwrap().to_owned();
    let hash = tokio::task::spawn_blocking(move || hash_file(Path::new(&path))).await;
    match hash {
        Ok(Ok(Some(checksum))) => checksum_result(Some(checksum), "ready", None),
        Ok(Ok(None)) => checksum_result(None, "payload_unavailable", Some("payload_missing")),
        Ok(Err(_)) | Err(_) => checksum_result(None, "hash_failure", Some("hash_failure")),
    }
}

fn checksum_app_id(evidence: &Value) -> Option<u32> {
    let object = evidence.as_object()?;
    if object.len() != 1 {
        return None;
    }
    let app_id = object.get("appId")?.as_u64()?;
    (app_id > 0 && app_id <= u32::MAX as u64).then_some(app_id as u32)
}

fn checksum_result(checksum: Option<String>, status: &str, reason_code: Option<&str>) -> Value {
    json!({ "checksum": checksum, "status": status, "reasonCode": reason_code })
}

pub fn hash_file(path: &Path) -> io::Result<Option<String>> {
    let metadata = match fs::metadata(path) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error),
    };
    if !metadata.is_file() {
        return Ok(None);
    }
    let mut file = fs::File::open(path)?;
    let mut context = Context::new(&SHA256);
    let mut buffer = vec![0u8; HASH_BUFFER_SIZE];
    if metadata.len() > FULL_HASH_LIMIT {
        hash_limited(&mut file, CHUNK_SIZE, &mut buffer, &mut context)?;
        file.seek(SeekFrom::Start(metadata.len() - CHUNK_SIZE))?;
        hash_limited(&mut file, CHUNK_SIZE, &mut buffer, &mut context)?;
    } else {
        loop {
            let count = file.read(&mut buffer)?;
            if count == 0 {
                break;
            }
            context.update(&buffer[..count]);
        }
    }
    let digest = context.finish();
    let mut hex = String::with_capacity(digest.as_ref().len() * 2);
    for byte in digest.as_ref() {
        use std::fmt::Write as _;
        write!(&mut hex, "{byte:02x}").expect("writing to String cannot fail");
    }
    Ok(Some(hex))
}

fn hash_limited(
    file: &mut fs::File,
    mut remaining: u64,
    buffer: &mut [u8],
    context: &mut Context,
) -> io::Result<()> {
    while remaining > 0 {
        let limit = remaining.min(buffer.len() as u64) as usize;
        let count = file.read(&mut buffer[..limit])?;
        if count == 0 {
            break;
        }
        context.update(&buffer[..count]);
        remaining -= count as u64;
    }
    Ok(())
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

    #[test]
    fn file_hash_returns_none_for_missing_files_and_directories() {
        let root = std::env::temp_dir().join(format!(
            "playtime-hash-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir(&root).unwrap();
        assert_eq!(hash_file(&root.join("missing")).unwrap(), None);
        assert_eq!(hash_file(&root).unwrap(), None);
        fs::remove_dir_all(root).unwrap();
    }

    #[tokio::test]
    async fn checksum_hashes_only_a_resolved_shortcut_payload() {
        let root = std::env::temp_dir().join(format!(
            "playtime-checksum-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir(&root).unwrap();
        let file = root.join("Game.exe");
        fs::write(&file, b"MZ game payload").unwrap();
        let request = ResolutionRequest {
            launcher_kind: "direct".into(),
            classification_status: "recognized".into(),
            normalized: NormalizedShortcutEvidence {
                flatpak_app_id: None,
                shortcut_exe: Some(file.to_string_lossy().into_owned()),
                shortcut_launch_options: None,
                shortcut_start_dir: None,
                executable_tokens: vec![file.to_string_lossy().into_owned()],
                launch_option_tokens: vec![],
                start_dir_tokens: vec![],
                command_tokens: vec![file.to_string_lossy().into_owned()],
            },
            metadata_candidates: vec![],
        };
        let actual = checksum_request(&request).await;
        assert_eq!(
            actual["checksum"],
            "c727b607299a59aed4d27e23ac019252314e9ece5c02bb00d123b156db157bd3"
        );
        assert_eq!(actual["status"], "ready");
        assert!(actual.get("payloadPath").is_none());
        fs::remove_dir_all(root).unwrap();
    }
}
