use super::{
    direct::{resolve_direct, resolve_flatpak},
    filesystem::FilesystemProbe,
    heroic::resolve_heroic,
    models::{MAX_RESOLUTION_BATCH_SIZE, ResolutionRequest, ResolutionResult, result_batch},
};
use serde_json::Value;
use std::{
    sync::{Arc, LazyLock},
    time::Duration,
};
use tokio::sync::Semaphore;

const ENTRY_TIMEOUT: Duration = Duration::from_millis(250);
const BATCH_TIMEOUT: Duration = Duration::from_secs(2);
const MAX_WORKERS: usize = 4;
static WORKER_SLOTS: LazyLock<Arc<Semaphore>> =
    LazyLock::new(|| Arc::new(Semaphore::new(MAX_WORKERS)));

pub async fn resolve_batch(entries: &Value) -> Value {
    let Some(entries) = entries
        .as_array()
        .filter(|entries| entries.len() <= MAX_RESOLUTION_BATCH_SIZE)
    else {
        return result_batch(vec![], Some("malformed"));
    };
    let deadline = tokio::time::Instant::now() + BATCH_TIMEOUT;
    let mut results = Vec::with_capacity(entries.len());
    for entry in entries {
        let request = match ResolutionRequest::from_value(entry) {
            Ok(request) => request,
            Err(reason) => {
                results.push(ResolutionResult::unknown("unknown", "unknown", reason));
                continue;
            }
        };
        let remaining = deadline.saturating_duration_since(tokio::time::Instant::now());
        if remaining.is_zero() {
            results.push(ResolutionResult::unknown(
                &request.launcher_kind,
                &request.classification_status,
                "timeout",
            ));
            continue;
        }
        let Ok(permit) = Arc::clone(&WORKER_SLOTS).try_acquire_owned() else {
            results.push(ResolutionResult::unknown(
                &request.launcher_kind,
                &request.classification_status,
                "timeout",
            ));
            continue;
        };
        let timeout = ENTRY_TIMEOUT.min(remaining);
        let worker_request = request.clone();
        let operation = tokio::task::spawn_blocking(move || {
            let _permit = permit;
            resolve_one(&worker_request)
        });
        match tokio::time::timeout(timeout, operation).await {
            Ok(Ok(result)) => results.push(result),
            Ok(Err(_)) => results.push(ResolutionResult::unknown(
                &request.launcher_kind,
                &request.classification_status,
                "probe_failure",
            )),
            Err(_) => results.push(ResolutionResult::unknown(
                &request.launcher_kind,
                &request.classification_status,
                "timeout",
            )),
        }
    }
    result_batch(results, None)
}

fn resolve_one(request: &ResolutionRequest) -> ResolutionResult {
    let probe = FilesystemProbe::default();
    match request.launcher_kind.as_str() {
        "direct" => resolve_direct(request, &probe),
        "flatpak" => resolve_flatpak(request),
        "heroic" => resolve_heroic(request, &probe),
        _ => ResolutionResult::unknown(
            &request.launcher_kind,
            &request.classification_status,
            "unsupported",
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[tokio::test]
    async fn resolution_batch_preserves_shape_order_and_limits() {
        let unknown = json!({
            "launcherKind":"lutris", "classificationStatus":"recognized",
            "normalized": {"flatpakAppId":null,"shortcutExe":"/game.exe","shortcutLaunchOptions":null,"shortcutStartDir":null,
                "executableTokens":["/game.exe"],"launchOptionTokens":[],"startDirTokens":[],"commandTokens":["/game.exe"]},
            "metadataCandidates":[]
        });
        let result = resolve_batch(&json!([unknown])).await;
        assert_eq!(result["results"][0]["reasonCode"], "unsupported");
        assert_eq!(result["results"][0]["payloadPath"], Value::Null);
        assert_eq!(result["error"], Value::Null);
        let over_limit =
            resolve_batch(&json!(vec![Value::Null; MAX_RESOLUTION_BATCH_SIZE + 1])).await;
        assert_eq!(over_limit["error"], "malformed");
        assert_eq!(over_limit["results"], json!([]));
    }
}
