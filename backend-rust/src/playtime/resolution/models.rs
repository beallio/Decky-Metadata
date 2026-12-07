use serde_json::{Value, json};
use std::path::Path;

pub const MAX_RESOLUTION_BATCH_SIZE: usize = 32;
pub const MAX_METADATA_CANDIDATES: usize = 8;
pub const MAX_SHORTCUT_FIELD_LENGTH: usize = 4096;
pub const MAX_METADATA_CANDIDATE_LENGTH: usize = 512;
pub const MAX_SHORTCUT_TOKENS: usize = 32;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct NormalizedShortcutEvidence {
    pub flatpak_app_id: Option<String>,
    pub shortcut_exe: Option<String>,
    pub shortcut_launch_options: Option<String>,
    pub shortcut_start_dir: Option<String>,
    pub executable_tokens: Vec<String>,
    pub launch_option_tokens: Vec<String>,
    pub start_dir_tokens: Vec<String>,
    pub command_tokens: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ResolutionRequest {
    pub launcher_kind: String,
    pub classification_status: String,
    pub normalized: NormalizedShortcutEvidence,
    pub metadata_candidates: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ResolutionResult {
    pub launcher_kind: String,
    pub classification_status: String,
    pub metadata_status: String,
    pub payload_status: String,
    pub payload_kind: String,
    pub provenance: String,
    pub reason_code: Option<String>,
    pub payload_path: Option<String>,
}

impl NormalizedShortcutEvidence {
    fn from_value(value: &Value) -> Result<Self, &'static str> {
        let object = value.as_object().ok_or("malformed")?;
        Ok(Self {
            flatpak_app_id: optional_string(object.get("flatpakAppId"))?,
            shortcut_exe: optional_string(object.get("shortcutExe"))?,
            shortcut_launch_options: optional_string(object.get("shortcutLaunchOptions"))?,
            shortcut_start_dir: optional_string(object.get("shortcutStartDir"))?,
            executable_tokens: tokens(object.get("executableTokens"))?,
            launch_option_tokens: tokens(object.get("launchOptionTokens"))?,
            start_dir_tokens: tokens(object.get("startDirTokens"))?,
            command_tokens: tokens(object.get("commandTokens"))?,
        })
    }

    pub fn to_value(&self) -> Value {
        json!({
            "flatpakAppId": self.flatpak_app_id,
            "shortcutExe": self.shortcut_exe,
            "shortcutLaunchOptions": self.shortcut_launch_options,
            "shortcutStartDir": self.shortcut_start_dir,
            "executableTokens": self.executable_tokens,
            "launchOptionTokens": self.launch_option_tokens,
            "startDirTokens": self.start_dir_tokens,
            "commandTokens": self.command_tokens,
        })
    }
}

impl ResolutionRequest {
    pub fn from_value(value: &Value) -> Result<Self, &'static str> {
        let object = value.as_object().ok_or("malformed")?;
        let launcher_kind = object
            .get("launcherKind")
            .and_then(Value::as_str)
            .ok_or("malformed")?;
        if !matches!(
            launcher_kind,
            "direct" | "heroic" | "lutris" | "bottles" | "emudeck-srm" | "flatpak" | "unknown"
        ) {
            return Err("malformed");
        }
        let classification_status = object
            .get("classificationStatus")
            .and_then(Value::as_str)
            .ok_or("malformed")?;
        if !matches!(
            classification_status,
            "recognized" | "unknown" | "ambiguous"
        ) {
            return Err("malformed");
        }
        let normalized =
            NormalizedShortcutEvidence::from_value(object.get("normalized").ok_or("malformed")?)?;
        let metadata = object
            .get("metadataCandidates")
            .and_then(Value::as_array)
            .ok_or("malformed")?;
        if metadata.len() > MAX_METADATA_CANDIDATES {
            return Err("malformed");
        }
        let mut metadata_candidates = Vec::with_capacity(metadata.len());
        for candidate in metadata {
            let candidate = candidate.as_str().ok_or("malformed")?;
            if candidate.is_empty()
                || candidate.chars().count() > MAX_METADATA_CANDIDATE_LENGTH
                || candidate.contains('\0')
                || Path::new(candidate).is_absolute()
                || Path::new(candidate)
                    .components()
                    .any(|part| matches!(part, std::path::Component::ParentDir))
            {
                return Err("malformed");
            }
            metadata_candidates.push(candidate.to_owned());
        }
        Ok(Self {
            launcher_kind: launcher_kind.to_owned(),
            classification_status: classification_status.to_owned(),
            normalized,
            metadata_candidates,
        })
    }

    pub fn to_value(&self) -> Value {
        json!({
            "launcherKind": self.launcher_kind,
            "classificationStatus": self.classification_status,
            "normalized": self.normalized.to_value(),
            "metadataCandidates": self.metadata_candidates,
        })
    }
}

impl ResolutionResult {
    pub fn unknown(
        launcher_kind: impl Into<String>,
        classification_status: impl Into<String>,
        reason_code: impl Into<String>,
    ) -> Self {
        Self {
            launcher_kind: launcher_kind.into(),
            classification_status: classification_status.into(),
            metadata_status: "not_requested".to_owned(),
            payload_status: "unknown".to_owned(),
            payload_kind: "unknown".to_owned(),
            provenance: "untrusted_hint".to_owned(),
            reason_code: Some(reason_code.into()),
            payload_path: None,
        }
    }

    pub fn unreachable(request: &ResolutionRequest, reason_code: impl Into<String>) -> Self {
        Self {
            launcher_kind: request.launcher_kind.clone(),
            classification_status: request.classification_status.clone(),
            metadata_status: "not_requested".to_owned(),
            payload_status: "unreachable".to_owned(),
            payload_kind: "unknown".to_owned(),
            provenance: "direct_executable".to_owned(),
            reason_code: Some(reason_code.into()),
            payload_path: None,
        }
    }

    pub fn reachable(request: &ResolutionRequest, payload_path: String) -> Self {
        Self {
            launcher_kind: request.launcher_kind.clone(),
            classification_status: request.classification_status.clone(),
            metadata_status: "not_requested".to_owned(),
            payload_status: "reachable".to_owned(),
            payload_kind: "file".to_owned(),
            provenance: "direct_executable".to_owned(),
            reason_code: None,
            payload_path: Some(payload_path),
        }
    }

    pub fn to_value(&self) -> Value {
        json!({
            "launcherKind": self.launcher_kind,
            "classificationStatus": self.classification_status,
            "metadataStatus": self.metadata_status,
            "payloadStatus": self.payload_status,
            "payloadKind": self.payload_kind,
            "provenance": self.provenance,
            "reasonCode": self.reason_code,
            "payloadPath": self.payload_path,
        })
    }
}

pub fn optional_string(value: Option<&Value>) -> Result<Option<String>, &'static str> {
    let Some(value) = value else {
        return Ok(None);
    };
    if value.is_null() {
        return Ok(None);
    }
    let value = value.as_str().ok_or("malformed")?.trim();
    if value.is_empty() {
        return Ok(None);
    }
    if value.chars().count() > MAX_SHORTCUT_FIELD_LENGTH || value.contains('\0') {
        return Err("malformed");
    }
    Ok(Some(value.to_owned()))
}

fn tokens(value: Option<&Value>) -> Result<Vec<String>, &'static str> {
    let values = value.and_then(Value::as_array).ok_or("malformed")?;
    if values.len() > MAX_SHORTCUT_TOKENS {
        return Err("malformed");
    }
    values
        .iter()
        .map(|value| {
            let token = value.as_str().ok_or("malformed")?;
            if token.is_empty()
                || token.chars().count() > MAX_SHORTCUT_FIELD_LENGTH
                || token.contains('\0')
            {
                return Err("malformed");
            }
            Ok(token.to_owned())
        })
        .collect()
}

pub fn result_batch(results: Vec<ResolutionResult>, error: Option<&str>) -> Value {
    json!({
        "results": results.into_iter().map(|result| result.to_value()).collect::<Vec<_>>(),
        "error": error,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn request_validation_rejects_traversal_and_oversized_fields() {
        let valid = json!({
            "launcherKind":"direct", "classificationStatus":"recognized",
            "normalized": {
                "flatpakAppId":null, "shortcutExe":"/game.exe", "shortcutLaunchOptions":null,
                "shortcutStartDir":null, "executableTokens":["/game.exe"],
                "launchOptionTokens":[], "startDirTokens":[], "commandTokens":["/game.exe"]
            }, "metadataCandidates":[]
        });
        assert!(ResolutionRequest::from_value(&valid).is_ok());
        let mut traversal = valid.clone();
        traversal["metadataCandidates"] = json!(["../outside.json"]);
        assert_eq!(ResolutionRequest::from_value(&traversal), Err("malformed"));
        let mut oversized = valid;
        oversized["normalized"]["shortcutExe"] = json!("x".repeat(MAX_SHORTCUT_FIELD_LENGTH + 1));
        assert_eq!(ResolutionRequest::from_value(&oversized), Err("malformed"));
    }
}
