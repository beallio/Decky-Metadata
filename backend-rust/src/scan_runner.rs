use crate::{logging, matching, metadata, providers::delisted, state::AppState};
use serde_json::{Number, Value, json};
use std::sync::Arc;
use tokio::{sync::Mutex, task::JoinHandle};

pub struct Jobs {
    metadata: Mutex<PipelineJob>,
    activity: Mutex<PipelineJob>,
}

impl Jobs {
    pub fn new() -> Self {
        Self {
            metadata: Mutex::new(PipelineJob::new()),
            activity: Mutex::new(PipelineJob::new()),
        }
    }

    pub async fn drain(&self) {
        let (metadata, activity) =
            tokio::join!(take_job(&self.metadata), take_job(&self.activity),);
        let _ = tokio::join!(wait_job(metadata), wait_job(activity));
    }
}

struct PipelineJob {
    progress: Value,
    task: Option<JoinHandle<()>>,
}

impl PipelineJob {
    fn new() -> Self {
        Self {
            progress: new_progress("idle"),
            task: None,
        }
    }
}

async fn take_job(job: &Mutex<PipelineJob>) -> Option<JoinHandle<()>> {
    job.lock().await.task.take()
}

async fn wait_job(job: Option<JoinHandle<()>>) {
    if let Some(job) = job {
        let _ = job.await;
    }
}

#[derive(Clone, Copy)]
enum Pipeline {
    Metadata,
    Activity,
}

fn pipeline_job(state: &AppState, pipeline: Pipeline) -> &Mutex<PipelineJob> {
    match pipeline {
        Pipeline::Metadata => &state.jobs.metadata,
        Pipeline::Activity => &state.jobs.activity,
    }
}

fn job_busy(job: &PipelineJob) -> bool {
    job.task.as_ref().is_some_and(|task| !task.is_finished())
}

// Holds the job lock across the write, so a scan cannot start between the busy check and the clear.
pub async fn clear_metadata_when_idle(state: &AppState) -> Result<usize, String> {
    let job = pipeline_job(state, Pipeline::Metadata).lock().await;
    if job_busy(&job) {
        return Err("metadata_scan_busy".into());
    }
    state
        .change(|transaction| {
            let count = transaction
                .get(&["metadata"])
                .and_then(Value::as_object)
                .map_or(0, |metadata| metadata.len());
            transaction.set(&["metadata"], json!({}))?;
            // "Clear cache" lets every game be matched again, including removed ones.
            transaction.remove(&[metadata::REMOVED])?;
            Ok(count)
        })
        .await
}

fn new_progress(status: &str) -> Value {
    json!({
        "running": status == "running",
        "status": status,
        "total": 0,
        "completed": 0,
        "assigned": 0,
        "failed": 0,
        "current": "",
        "message": "",
        "message_code": Value::Null,
        "message_args": json!({}),
        "error": "",
    })
}

/// The English message stays for logs and older frontends; the code and its args let the UI translate it.
fn set_message(progress: &mut Value, code: &str, message: String, title: &str) {
    progress["message"] = json!(message);
    progress["message_code"] = json!(code);
    progress["message_args"] = json!({"title": title});
}

async fn start(
    state: Arc<AppState>,
    games: &Value,
    pipeline: Pipeline,
    language: &'static str,
    country: Option<String>,
) -> Result<Value, String> {
    if state.cancel.is_cancelled() {
        return Err("backend stopping".into());
    }
    let mut job = pipeline_job(&state, pipeline).lock().await;
    if state.cancel.is_cancelled() {
        return Err("backend stopping".into());
    }
    if job_busy(&job) {
        return Ok(job.progress.clone());
    }
    let games = game_inputs(games)?;
    // A target-load failure rejects the start instead of reporting an empty completed run.
    let targets = match pipeline {
        Pipeline::Metadata => metadata_targets(&state, &games).await?,
        Pipeline::Activity => activity_targets(&state, &games).await?,
    };
    job.progress = new_progress("running");
    let progress = job.progress.clone();
    let state = Arc::clone(&state);
    job.task = Some(tokio::spawn(async move {
        let finished_state = Arc::clone(&state);
        run_targets(state, pipeline, targets, language, country.as_deref()).await;
        finish_if_running(&finished_state, pipeline).await;
    }));
    Ok(progress)
}

async fn finish_if_running(state: &AppState, pipeline: Pipeline) {
    let mut job = pipeline_job(state, pipeline).lock().await;
    if job.progress["running"].as_bool() == Some(true) {
        job.progress["running"] = Value::Bool(false);
        job.progress["status"] = json!("completed");
        job.progress["current"] = json!("");
    }
}

pub async fn start_scan_missing(
    state: Arc<AppState>,
    games: &Value,
    language: &'static str,
    country: Option<String>,
) -> Result<Value, String> {
    start(state, games, Pipeline::Metadata, language, country).await
}

pub async fn get_scan_progress(state: &AppState) -> Value {
    pipeline_job(state, Pipeline::Metadata)
        .lock()
        .await
        .progress
        .clone()
}

pub async fn get_missing_metadata_count(state: &AppState, games: &Value) -> Result<i64, String> {
    let games = game_array(games)?;
    let storage = state.store().await?;
    let records = storage.data()["metadata"].as_object();
    let mut count = 0;
    for game in games {
        let Some(game) = game.as_object() else {
            continue;
        };
        let Some(app_id) = parse_game_id(game.get("appid")) else {
            continue;
        };
        let key = app_id.to_string();
        if metadata::removed_by_user(storage.data(), &key) {
            continue;
        }
        if !records
            .and_then(|records| records.get(&key))
            .is_some_and(metadata::complete)
        {
            count += 1;
        }
    }
    Ok(count)
}

pub async fn start_refresh_steam_activities(
    state: Arc<AppState>,
    games: &Value,
    language: &'static str,
    country: Option<String>,
) -> Result<Value, String> {
    start(state, games, Pipeline::Activity, language, country).await
}

pub async fn get_activity_refresh_progress(state: &AppState) -> Value {
    pipeline_job(state, Pipeline::Activity)
        .lock()
        .await
        .progress
        .clone()
}

pub async fn refresh_steam_activity_for_app(
    state: &AppState,
    app_id: &Value,
    language: &'static str,
    country: Option<&str>,
) -> Result<Option<Value>, String> {
    if state.cancel.is_cancelled() {
        return Err("backend stopping".into());
    }
    {
        let job = state.jobs.activity.lock().await;
        if job.task.as_ref().is_some_and(|task| !task.is_finished()) {
            return Ok(None);
        }
    }

    let key = matching::py_string(app_id);
    let value = {
        let storage = state.store().await?;
        let value = storage.data()["metadata"][&key].clone();
        if !value.is_object() || title_match_blocked(storage.data(), &key, &value) {
            return Ok(None);
        }
        value
    };
    let app_id = python_int_argument(app_id)?;
    let raw_title = if matching::py_truthy(&value["title"]) {
        matching::py_string(&value["title"])
    } else {
        String::new()
    };
    let title = matching::clean_game_title(&raw_title);
    let result = activity_match(state, &value, &title, language, country).await?;
    if state.cancel.is_cancelled() {
        return Err("backend stopping".into());
    }
    if let Some(refreshed) = result
        .metadata
        .as_ref()
        .filter(|refreshed| matching::py_truthy(refreshed))
    {
        if !save_activity(state, &app_id, refreshed.clone(), &value).await? {
            return Ok(None);
        }
    }
    if state.cancel.is_cancelled() {
        return Err("backend stopping".into());
    }
    if result.status == ResultStatus::Matched {
        Ok(result.metadata)
    } else {
        Ok(None)
    }
}

struct GameInput {
    app_id: Number,
    name: Option<String>,
}

struct Target {
    app_id: Number,
    title: String,
    /// The stored record when the target was chosen; a changed record discards the result.
    metadata: Option<Value>,
}

fn game_array(games: &Value) -> Result<&[Value], String> {
    if !matching::py_truthy(games) {
        return Ok(&[]);
    }
    match games {
        Value::Array(games) => Ok(games),
        Value::Object(_) | Value::String(_) => Ok(&[]),
        _ => Err("games must be an array".to_owned()),
    }
}

fn parse_game_id(value: Option<&Value>) -> Option<Number> {
    let raw = matching::py_string(value?);
    matching::integer_string(matching::py_strip(&raw))?
        .parse()
        .ok()
}

fn python_int_argument(value: &Value) -> Result<Number, String> {
    match value {
        Value::Bool(value) => Ok(Number::from(u8::from(*value))),
        Value::Number(value) if !value.is_f64() => Ok(value.clone()),
        Value::Number(value) => {
            let number = value
                .as_f64()
                .filter(|number| number.is_finite())
                .ok_or("invalid app_id")?
                .trunc();
            let integer = format!("{number:.0}");
            matching::integer_string(&integer)
                .and_then(|value| value.parse().ok())
                .ok_or_else(|| "invalid app_id".into())
        }
        Value::String(value) => matching::integer_string(value)
            .and_then(|value| value.parse().ok())
            .ok_or_else(|| format!("invalid literal for int() with base 10: '{value}'")),
        _ => Err("invalid app_id".into()),
    }
}

fn game_input_id(value: Option<&Value>) -> Result<Option<Number>, String> {
    let Some(value) = value else {
        return Ok(None);
    };
    if matching::py_strip(&matching::py_string(value)).is_empty() {
        return Ok(None);
    }
    python_int_argument(value).map(Some)
}

fn game_inputs(games: &Value) -> Result<Vec<GameInput>, String> {
    let mut inputs = Vec::new();
    for game in game_array(games)? {
        let Some(game) = game.as_object() else {
            continue;
        };
        let Some(app_id) = game_input_id(game.get("appid"))? else {
            continue;
        };
        let name = game
            .get("name")
            .filter(|value| matching::py_truthy(value))
            .map(matching::py_string);
        inputs.push(GameInput { app_id, name });
    }
    Ok(inputs)
}

/// A removed game, or any game while automatic matching is off, keeps only a Steam match it
/// already has; news refresh never title-matches it.
fn title_match_blocked(data: &Value, key: &str, record: &Value) -> bool {
    (metadata::removed_by_user(data, key) || !crate::storage::metadata_auto_match(data))
        && matching::safe_int(&record["steam_appid"])
            .filter(|id| *id != 0)
            .is_none()
}

async fn metadata_targets(state: &AppState, games: &[GameInput]) -> Result<Vec<Target>, String> {
    let storage = state.store().await?;
    let records = storage.data()["metadata"].as_object();
    Ok(games
        .iter()
        .filter(|game| {
            let key = game.app_id.to_string();
            !metadata::removed_by_user(storage.data(), &key)
                && !records
                    .and_then(|records| records.get(&key))
                    .is_some_and(metadata::complete)
        })
        .map(|game| Target {
            app_id: game.app_id.clone(),
            title: matching::clean_game_title(game.name.as_deref().unwrap_or_default()),
            metadata: records.and_then(|records| records.get(&game.app_id.to_string()).cloned()),
        })
        .collect())
}

async fn activity_targets(state: &AppState, games: &[GameInput]) -> Result<Vec<Target>, String> {
    let storage = state.store().await?;
    let records = storage.data()["metadata"].as_object();
    Ok(games
        .iter()
        .filter_map(|game| {
            let key = game.app_id.to_string();
            let value = records?
                .get(&key)
                .filter(|value| value.is_object())
                .filter(|value| !title_match_blocked(storage.data(), &key, value))?;
            let raw_title = game.name.as_deref().map(str::to_owned).unwrap_or_else(|| {
                if matching::py_truthy(&value["title"]) {
                    matching::py_string(&value["title"])
                } else {
                    String::new()
                }
            });
            Some(Target {
                app_id: game.app_id.clone(),
                title: matching::clean_game_title(&raw_title),
                metadata: Some(value.clone()),
            })
        })
        .collect())
}

async fn run_targets(
    state: Arc<AppState>,
    pipeline: Pipeline,
    targets: Vec<Target>,
    language: &'static str,
    country: Option<&str>,
) {
    if state.cancel.is_cancelled() {
        return;
    }
    {
        let mut job = pipeline_job(&state, pipeline).lock().await;
        if state.cancel.is_cancelled() {
            return;
        }
        job.progress["total"] = json!(targets.len());
        job.progress["completed"] = json!(0);
    }
    let total = targets.len();
    let mut delisted_refreshed = false;
    for (index, target) in targets.into_iter().enumerate() {
        if state.cancel.is_cancelled() {
            return;
        }
        let position = index + 1;
        let current = if target.title.is_empty() {
            format!("{position}/{total}")
        } else {
            format!("{position}/{total} - {}", target.title)
        };
        let (initial_code, initial_message) = match pipeline {
            Pipeline::Metadata => (
                "matching_metadata",
                format!("Matching metadata for {}", target.title),
            ),
            Pipeline::Activity => (
                "refreshing_activity",
                format!("Refreshing Steam Activity for {}", target.title),
            ),
        };
        {
            let mut job = pipeline_job(&state, pipeline).lock().await;
            if state.cancel.is_cancelled() {
                return;
            }
            job.progress["current"] = json!(current);
            set_message(&mut job.progress, initial_code, initial_message, &target.title);
        }

        let snapshot = target.metadata.as_ref().unwrap_or(&Value::Null);
        let result = match pipeline {
            Pipeline::Metadata => {
                metadata_match(&state, &target, &mut delisted_refreshed, language, country).await
            }
            Pipeline::Activity => {
                activity_match(&state, snapshot, &target.title, language, country).await
            }
        };
        let mut result = match result {
            Ok(result) => result,
            Err(_) if state.cancel.is_cancelled() => return,
            Err(error) => {
                log_target_error(pipeline, &target, &error);
                finish_target(&state, pipeline, &target, None, Some(error)).await;
                continue;
            }
        };
        if state.cancel.is_cancelled() {
            return;
        }
        if let Some(value) = result.metadata.as_ref() {
            let save_result = match pipeline {
                Pipeline::Metadata => {
                    let trusted_app_id = matching::safe_int(&value["steam_appid"]);
                    metadata::save_guarded(
                        &state,
                        &json!(target.app_id),
                        value.clone(),
                        true,
                        trusted_app_id,
                        Some(snapshot),
                    )
                    .await
                    .map(|saved| saved.is_some())
                }
                Pipeline::Activity => {
                    save_activity(&state, &target.app_id, value.clone(), snapshot).await
                }
            };
            match save_result {
                Ok(true) => {}
                Ok(false) => result = ScanResult::miss(None, "stale"),
                Err(error) => {
                    if state.cancel.is_cancelled() {
                        return;
                    }
                    log_target_error(pipeline, &target, &error);
                    finish_target(&state, pipeline, &target, None, Some(error)).await;
                    continue;
                }
            }
        }
        if state.cancel.is_cancelled() {
            return;
        }
        finish_target(&state, pipeline, &target, Some(result), None).await;
    }
    let mut job = pipeline_job(&state, pipeline).lock().await;
    if state.cancel.is_cancelled() {
        return;
    }
    job.progress["running"] = Value::Bool(false);
    job.progress["status"] = json!("completed");
    job.progress["current"] = json!("");
}

async fn finish_target(
    state: &AppState,
    pipeline: Pipeline,
    target: &Target,
    result: Option<ScanResult>,
    error: Option<String>,
) {
    let mut job = pipeline_job(state, pipeline).lock().await;
    if state.cancel.is_cancelled() {
        return;
    }
    if let Some(error) = error {
        let failed = job.progress["failed"].as_i64().unwrap_or(0) + 1;
        job.progress["failed"] = json!(failed);
        set_message(
            &mut job.progress,
            "failed",
            format!("Failed: {}", target.title),
            &target.title,
        );
        job.progress["error"] = json!(error);
    } else if let Some(result) = result {
        let key = if result.status == ResultStatus::Matched {
            "assigned"
        } else {
            "failed"
        };
        let count = job.progress[key].as_i64().unwrap_or(0) + 1;
        job.progress[key] = json!(count);
        let (code, message) = result.message(&target.title, pipeline);
        set_message(&mut job.progress, code, message, &target.title);
    }
    let completed = job.progress["completed"].as_i64().unwrap_or(0) + 1;
    job.progress["completed"] = json!(completed);
}

fn log_target_error(pipeline: Pipeline, target: &Target, error: &str) {
    let log_message = match pipeline {
        Pipeline::Metadata => "metadata scan failed",
        Pipeline::Activity => "Steam Activity refresh failed",
    };
    logging::event(
        "load",
        log_message,
        json!({"exc": true, "title": target.title, "app_id": target.app_id, "error": error}),
        log::Level::Error,
    );
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum ResultStatus {
    Matched,
    Miss,
}

struct ScanResult {
    status: ResultStatus,
    metadata: Option<Value>,
    source: &'static str,
}

impl ScanResult {
    fn matched(metadata: Value, source: &'static str) -> Self {
        Self {
            status: ResultStatus::Matched,
            metadata: Some(metadata),
            source,
        }
    }

    fn miss(metadata: Option<Value>, source: &'static str) -> Self {
        Self {
            status: ResultStatus::Miss,
            metadata,
            source,
        }
    }

    fn message(&self, title: &str, pipeline: Pipeline) -> (&'static str, String) {
        match (pipeline, self.status, self.source) {
            (_, ResultStatus::Miss, "stale") => (
                "skipped_changed",
                format!("Skipped {title}: metadata changed during refresh"),
            ),
            (Pipeline::Metadata, ResultStatus::Matched, "steam") => {
                ("matched_steam", format!("Matched Steam for {title}"))
            }
            (Pipeline::Metadata, ResultStatus::Matched, "delisted") => (
                "matched_delisted",
                format!("Matched delisted Steam app for {title}"),
            ),
            (Pipeline::Metadata, ResultStatus::Matched, "ign") => {
                ("saved_metadata", format!("Saved metadata for {title}"))
            }
            (Pipeline::Metadata, ResultStatus::Miss, _) => {
                ("no_match", format!("No metadata match for {title}"))
            }
            (Pipeline::Activity, ResultStatus::Matched, _) => (
                "updated_activity",
                format!("Updated Steam Activity for {title}"),
            ),
            (Pipeline::Activity, ResultStatus::Miss, _) => (
                "no_activity",
                format!("No Steam Activity found for {title}"),
            ),
            (Pipeline::Metadata, ResultStatus::Matched, _) => {
                ("saved_metadata", format!("Saved metadata for {title}"))
            }
        }
    }
}

async fn metadata_match(
    state: &AppState,
    target: &Target,
    delisted_refreshed: &mut bool,
    language: &'static str,
    country: Option<&str>,
) -> Result<ScanResult, String> {
    let title = &target.title;
    let record = target.metadata.as_ref().unwrap_or(&Value::Null);
    let saved_id = matching::safe_int(&record["steam_appid"]).filter(|id| *id != 0);
    let mut steam_shell = json!({"title": title, "source": "Manual", "id": title});
    if let Some(id) = saved_id {
        steam_shell["steam_appid"] = id.into();
        for key in ["steam_store_url", "steam_store_state"] {
            if let Some(value) = record.get(key) {
                steam_shell[key] = value.clone();
            }
        }
    }
    let steam =
        metadata::with_steam_news(state, steam_shell, title, 10, true, language, country).await?;
    if metadata::complete(&steam) {
        return Ok(ScanResult::matched(steam, "steam"));
    }
    let mut best_partial = if matching::safe_int(&steam["steam_appid"]).is_some_and(|id| id != 0)
        || matching::py_truthy(&steam["steam_news"])
    {
        Some(steam)
    } else {
        None
    };

    // One refresh attempt per scan; a failed or stale refresh must not cost each later target a timeout.
    let index = if saved_id.is_some() {
        None
    } else if std::mem::replace(delisted_refreshed, true) {
        state.delisted.lock().await.clone()
    } else {
        state.ensure_delisted_index(false).await
    };
    if state.cancel.is_cancelled() {
        return Err("backend stopping".into());
    }
    let delisted_app_id = index.as_ref().map_or(0, |index| {
        delisted::resolve_delisted_appid_for_title(title, &index["apps"])
    });
    if delisted_app_id != 0 {
        let pinned = json!({
            "title": title,
            "source": "Manual",
            "id": title,
            "steam_appid": delisted_app_id,
            "steam_store_state": "delisted",
        });
        let delisted =
            metadata::with_steam_news(state, pinned, title, 10, true, language, country).await?;
        if metadata::complete(&delisted) {
            return Ok(ScanResult::matched(delisted, "delisted"));
        }
        if matching::py_truthy(&delisted)
            && (best_partial
                .as_ref()
                .is_none_or(|best| !matching::py_truthy(best))
                || matching::safe_int(&delisted["steam_appid"]).is_some_and(|id| id != 0))
        {
            best_partial = Some(delisted);
        }
    }

    if let Some(mut partial) = best_partial.filter(matching::py_truthy) {
        if let Some(fetched) = metadata::auto_fetch(state, title)
            .await?
            .filter(matching::py_truthy)
        {
            if let (Some(existing), Some(fetched)) = (partial.as_object_mut(), fetched.as_object())
            {
                for (key, value) in fetched {
                    let current = existing.get(key);
                    let manual_source = key == "source"
                        && current.is_some_and(matching::py_truthy)
                        && matching::py_string(current.unwrap())
                            .trim()
                            .eq_ignore_ascii_case("manual");
                    if current.is_none()
                        || !current.is_some_and(matching::py_truthy)
                        || manual_source
                    {
                        existing.insert(key.clone(), value.clone());
                    }
                }
            }
            let enriched =
                metadata::with_steam_news(state, partial, title, 10, true, language, country).await?;
            if metadata::complete(&enriched) {
                return Ok(ScanResult::matched(enriched, "ign"));
            }
            partial = enriched;
        }
        return Ok(ScanResult::miss(Some(partial), "metadata"));
    }

    let Some(fetched) = metadata::auto_fetch(state, title)
        .await?
        .filter(matching::py_truthy)
    else {
        return Ok(ScanResult::miss(None, "ign"));
    };
    let enriched =
        metadata::with_steam_news(state, fetched, title, 10, true, language, country).await?;
    Ok(ScanResult::matched(enriched, "ign"))
}

async fn activity_match(
    state: &AppState,
    value: &Value,
    title: &str,
    language: &'static str,
    country: Option<&str>,
) -> Result<ScanResult, String> {
    let refreshed =
        metadata::with_steam_news(state, value.clone(), title, 10, false, language, country).await?;
    if !matching::py_truthy(&refreshed) {
        return Ok(ScanResult::miss(None, "steam_activity"));
    }
    // Sanitizing drops `updated_at`; keep it so a refresh that finds nothing new leaves the
    // stored record equal and does not invalidate concurrent guarded saves.
    let refreshed = metadata::stamp_updated(value, refreshed);
    let has_news = !metadata::sanitize_news(&refreshed["steam_news"])?.is_empty();
    Ok(if has_news {
        ScanResult::matched(refreshed, "steam_activity")
    } else {
        ScanResult::miss(Some(refreshed), "steam_activity")
    })
}

/// Returns false, without writing, when the record no longer equals `expected`.
async fn save_activity(
    state: &AppState,
    app_id: &Number,
    value: Value,
    expected: &Value,
) -> Result<bool, String> {
    let key = app_id.to_string();
    state
        .change(move |transaction| {
            if transaction.get(&["metadata", &key]).unwrap_or(&Value::Null) != expected {
                return Ok(false);
            }
            transaction.set(&["metadata", &key], value)?;
            Ok(true)
        })
        .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        http::{Fixture, Http, Response},
        providers::{ign::IGN_GRAPHQL_URL, steam},
        state::AppState,
    };
    use reqwest::{Method, Url, header::HeaderMap};
    use serde_json::json;
    use std::{
        path::PathBuf,
        sync::{
            Arc,
            atomic::{AtomicU64, Ordering},
        },
        time::Duration,
    };

    struct TestDirectory(PathBuf);

    impl TestDirectory {
        fn new() -> Self {
            use std::os::unix::fs::PermissionsExt;
            static NEXT: AtomicU64 = AtomicU64::new(0);
            let root = std::env::var_os("TMPDIR")
                .filter(|root| !root.is_empty())
                .map(PathBuf::from)
                .unwrap_or_else(|| PathBuf::from("/var/tmp/omp-1000"));
            if !root.exists() {
                std::fs::create_dir_all(&root).unwrap();
                std::fs::set_permissions(&root, std::fs::Permissions::from_mode(0o700)).unwrap();
            }
            let root = std::fs::canonicalize(root).unwrap();
            let path = root.join(format!(
                "metadata-scan-runner-test-{}-{}",
                std::process::id(),
                NEXT.fetch_add(1, Ordering::Relaxed)
            ));
            std::fs::create_dir(&path).unwrap();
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

    async fn test_state(fixtures: Vec<Fixture>) -> (TestDirectory, Arc<AppState>) {
        let directory = TestDirectory::new();
        let http = Http::fixtures(fixtures);
        let mut state = AppState::new(directory.env()).unwrap();
        let inner = Arc::get_mut(&mut state).unwrap();
        inner.cancel = http.cancel.clone();
        inner.http = http;
        state.initialize().await.unwrap();
        set_delisted(&state, Vec::new()).await;
        (directory, state)
    }

    async fn set_delisted(state: &AppState, apps: Vec<Value>) {
        *state.delisted.lock().await = Some(Arc::new(json!({
            "fetched_at": metadata::now(),
            "source": "scan-runner-test",
            "apps": apps,
        })));
    }

    async fn set_record(state: &AppState, app_id: i64, value: Value) {
        let key = app_id.to_string();
        state
            .change(move |transaction| {
                transaction.set(&["metadata", &key], value)?;
                Ok(())
            })
            .await
            .unwrap();
    }

    fn store_search(title: &str, items: Value) -> Fixture {
        let mut url = Url::parse(steam::STEAM_STORE_SEARCH_URL).unwrap();
        url.query_pairs_mut()
            .append_pair("term", title)
            .append_pair("cc", "US")
            .append_pair("l", "english");
        Fixture::json(url.to_string(), json!({"items": items}))
    }

    fn steam_events(app_id: i64, events: Value) -> Fixture {
        steam_events_in(app_id, events, "english")
    }

    fn steam_events_url(app_id: i64, count: i64, language: &str) -> String {
        let mut url = Url::parse(steam::STEAM_EVENTS_URL).unwrap();
        url.query_pairs_mut()
            .append_pair("appid", &app_id.to_string())
            .append_pair("offset", "0")
            .append_pair("count", &count.to_string())
            .append_pair("l", language)
            .append_pair("origin", "https://store.steampowered.com");
        url.to_string()
    }

    fn steam_events_in(app_id: i64, events: Value, language: &str) -> Fixture {
        Fixture::json(
            steam_events_url(app_id, 30, language),
            json!({"events": events}),
        )
    }

    fn steam_newest_event(app_id: i64, gid: &str, language: &str) -> Fixture {
        Fixture::json(
            steam_events_url(app_id, 1, language),
            json!({"events": [event_with_gid(app_id, gid, 28)]}),
        )
    }

    fn steam_news_url(app_id: i64) -> String {
        let feeds = "steam_community_announcements,steam_community_announcements_koreana,steam_community_announcements_japanese,steam_community_announcements_schinese,steam_community_announcements_tchinese,steam_community_announcements_french,steam_community_announcements_german,steam_community_announcements_spanish,steam_community_announcements_italian,steam_community_announcements_polish,steam_community_announcements_portuguese,steam_community_announcements_russian";
        let mut url = Url::parse(steam::STEAM_NEWS_URL).unwrap();
        url.query_pairs_mut()
            .append_pair("appid", &app_id.to_string())
            .append_pair("count", "10")
            .append_pair("maxlength", "600")
            .append_pair("format", "json")
            .append_pair("feeds", feeds);
        url.to_string()
    }

    fn steam_compatibility(app_id: i64, result: Result<Value, ()>) -> Fixture {
        let mut url = Url::parse(steam::STEAM_DECK_COMPAT_URL).unwrap();
        url.query_pairs_mut()
            .append_pair("nAppID", &app_id.to_string())
            .append_pair("l", "english");
        match result {
            Ok(payload) => Fixture::json(url.to_string(), payload),
            Err(()) => Fixture::failure(url.to_string()),
        }
    }

    fn steam_details(app_id: i64, result: Result<Value, ()>) -> Fixture {
        let mut url = Url::parse(steam::STEAM_APP_DETAILS_URL).unwrap();
        url.query_pairs_mut()
            .append_pair("appids", &app_id.to_string())
            .append_pair("l", "english");
        match result {
            Ok(details) => {
                let mut payload = json!({});
                payload.as_object_mut().unwrap().insert(
                    app_id.to_string(),
                    json!({"success": true, "data": details}),
                );
                Fixture::json(url.to_string(), payload)
            }
            Err(()) => Fixture::failure(url.to_string()),
        }
    }

    fn event(app_id: i64) -> Value {
        event_with_gid(app_id, &format!("event-{app_id}"), 28)
    }

    fn event_with_gid(app_id: i64, gid: &str, event_type: i64) -> Value {
        json!({
            "event_type": event_type,
            "gid": gid,
            "rtime_created": 1_700_000_000,
            "announcement_body": {
                "gid": format!("announcement-{gid}"),
                "headline": format!("Update {app_id}"),
                "body": "Patch notes",
            },
        })
    }

    fn complete_steam_fixtures(title: &str, app_id: i64) -> Vec<Fixture> {
        vec![
            store_search(title, json!([{"id": app_id, "name": title}])),
            steam_events(app_id, json!([event(app_id)])),
            steam_compatibility(
                app_id,
                Ok(json!({"success": 1, "results": {"resolved_category": 3}})),
            ),
            steam_details(
                app_id,
                Ok(json!({"name": title, "short_description": "Steam description"})),
            ),
        ]
    }

    fn post_json(body: Value) -> Fixture {
        let url = IGN_GRAPHQL_URL.to_owned();
        Fixture {
            method: Method::POST,
            url: url.clone(),
            result: Ok(Response {
                status: 200,
                headers: HeaderMap::new(),
                body: serde_json::to_vec(&body).unwrap(),
                url,
            }),
        }
    }

    fn ign_metadata(title: &str, slug: &str) -> Fixture {
        post_json(json!({"data": {"objectSelectByTypeAndSlug": {
            "id": format!("game-{slug}"),
            "slug": slug,
            "url": format!("https://www.ign.com/games/{slug}"),
            "type": "Game",
            "metadata": {
                "names": {"name": title, "short": title},
                "descriptions": {"short": "IGN description", "long": ""},
            },
            "objectRegions": [],
        }}}))
    }

    fn empty_ign_search() -> Fixture {
        post_json(json!({"data": {"searchObjectsByName": {"edges": []}}}))
    }

    fn delisted_partial_fixtures(title: &str, app_id: i64, ign_match: bool) -> Vec<Fixture> {
        let mut fixtures = vec![store_search(title, json!([]))];
        fixtures.extend(partial_steam_fixtures(title, app_id, ign_match));
        fixtures
    }

    fn partial_steam_fixtures(title: &str, app_id: i64, ign_match: bool) -> Vec<Fixture> {
        let us_details = || Fixture::failure(format!(
            "{}?appids={app_id}&l=english&cc=US",
            steam::STEAM_APP_DETAILS_URL
        ));
        let mut fixtures = vec![
            steam_events(app_id, json!([])),
            Fixture::failure(steam_news_url(app_id)),
            steam_compatibility(app_id, Err(())),
            steam_details(app_id, Err(())),
            us_details(),
        ];
        let slugs = crate::providers::ign::slug_candidates(title);
        if ign_match {
            fixtures.push(ign_metadata(title, &slugs[0]));
            fixtures.extend([
                steam_events(app_id, json!([event(app_id)])),
                steam_compatibility(app_id, Err(())),
                steam_details(app_id, Err(())),
                us_details(),
            ]);
        } else {
            fixtures.extend(
                slugs
                    .iter()
                    .map(|_| post_json(json!({"data": {"objectSelectByTypeAndSlug": null}}))),
            );
            fixtures.push(empty_ign_search());
        }
        fixtures
    }

    async fn wait_for_scan_completion(state: &AppState) -> Value {
        tokio::time::timeout(Duration::from_secs(3), async {
            loop {
                let progress = get_scan_progress(state).await;
                if progress["status"] == "completed" {
                    return progress;
                }
                tokio::task::yield_now().await;
            }
        })
        .await
        .unwrap()
    }

    #[tokio::test]
    async fn metadata_scan_uses_the_saved_match_and_localizes_in_the_working_country() {
        let url = "https://store.steampowered.com/app/895950/BIOHAZARD_RE2/";
        let details = steam::STEAM_APP_DETAILS_URL;
        let (_directory, state) = test_state(vec![
            steam_events_in(895950, json!([event(895950)]), "japanese"),
            steam_compatibility(895950, Ok(json!({"results": []}))),
            Fixture::json(
                format!("{details}?appids=895950&l=english"),
                json!({"895950":{"success":false}}),
            ),
            Fixture::json(
                format!("{details}?appids=895950&l=english&cc=JP"),
                json!({"895950":{"success":true,"data":{"name":"BIOHAZARD RE:2 Z Version","short_description":"English text"}}}),
            ),
            Fixture::json(
                format!("{details}?appids=895950&l=japanese&filters=basic,genres&cc=JP"),
                json!({"895950":{"success":true,"data":{"short_description":"日本語の説明"}}}),
            ),
        ]).await;
        set_record(
            &state,
            1,
            json!({"title":"My shortcut","source":"Manual","steam_appid":895950,"steam_store_url":url}),
        )
        .await;
        start_scan_missing(
            Arc::clone(&state),
            &json!([{"appid":1,"name":"My shortcut"}]),
            "japanese",
            Some("JP".into()),
        )
        .await
        .unwrap();
        state.jobs.drain().await;

        assert_eq!(get_scan_progress(&state).await["assigned"], 1);
        let storage = state.store().await.unwrap();
        let record = &storage.data()["metadata"]["1"];
        assert_eq!(record["steam_appid"], 895950);
        assert_eq!(record["steam_store_url"], url);
        assert_eq!(record["steam_store_name"], "BIOHAZARD RE:2 Z Version");
        assert_eq!(record["description"], "日本語の説明");
        assert_eq!(record["metadata_language"], "japanese");
        drop(storage);
        state.http.assert_drained();
        state.shutdown().await.unwrap();
    }

    #[tokio::test]
    async fn metadata_scan_keeps_a_saved_delisted_state_when_steam_returns_details() {
        let title = "Spec Ops: The Line";
        let (_directory, state) = test_state(vec![
            steam_events(50300, json!([event(50300)])),
            steam_compatibility(50300, Err(())),
            steam_details(
                50300,
                Ok(json!({"name": title, "short_description": "Steam description"})),
            ),
        ])
        .await;
        set_record(
            &state,
            1,
            json!({"title": title, "steam_appid": 50300, "steam_store_state": "delisted"}),
        )
        .await;

        start_scan_missing(
            Arc::clone(&state),
            &json!([{"appid": 1, "name": title}]),
            "english",
            None,
        )
        .await
        .unwrap();
        state.jobs.drain().await;

        let storage = state.store().await.unwrap();
        let record = &storage.data()["metadata"]["1"];
        assert_eq!(record["description"], "Steam description");
        assert_eq!(record["steam_appid"], 50300);
        assert_eq!(record["steam_store_state"], "delisted");
        drop(storage);
        state.http.assert_drained();
        state.shutdown().await.unwrap();
    }

    #[tokio::test]
    async fn metadata_scan_keeps_the_saved_id_over_a_delisted_title_when_details_fail() {
        let title = "Backfill Match";
        let (_directory, state) = test_state(partial_steam_fixtures(title, 100, true)).await;
        set_delisted(&state, vec![json!([600, title])]).await;
        set_record(
            &state,
            1,
            json!({"title": title, "steam_appid": 100, "steam_store_state": "available"}),
        )
        .await;

        start_scan_missing(
            Arc::clone(&state),
            &json!([{"appid": 1, "name": title}]),
            "english",
            None,
        )
        .await
        .unwrap();
        state.jobs.drain().await;

        let storage = state.store().await.unwrap();
        let record = &storage.data()["metadata"]["1"];
        assert_eq!(record["description"], "IGN description");
        assert_eq!(record["steam_appid"], 100);
        assert_eq!(record["steam_store_state"], "available");
        drop(storage);
        state.http.assert_drained();
        state.shutdown().await.unwrap();
    }

    #[tokio::test]
    async fn metadata_scan_preserves_provider_priority_and_saves_partial_misses() {
        let mut fixtures = complete_steam_fixtures("Steam Priority", 100);
        fixtures.extend(delisted_partial_fixtures("Backfill Match", 600, true));
        fixtures.extend(delisted_partial_fixtures("Partial Save", 601, false));
        let (_directory, state) = test_state(fixtures).await;
        set_record(
            &state,
            1,
            json!({
                "title":"Steam Priority",
                "source":"Manual",
                "steam_appid":0,
                "deck_compat_category":2,
                "deck_compat_override":"valve",
            }),
        )
        .await;
        set_delisted(
            &state,
            vec![
                json!([900, "Steam Priority"]),
                json!([600, "Backfill Match"]),
                json!([601, "Partial Save"]),
            ],
        )
        .await;

        start_scan_missing(
            Arc::clone(&state),
            &json!([
                {"appid": 1, "name": "Steam Priority"},
                {"appid": 2, "name": "Backfill Match"},
                {"appid": 3, "name": "Partial Save"},
            ]),
            "english",
            None,
        )
        .await
        .unwrap();
        state.jobs.drain().await;

        let progress = get_scan_progress(&state).await;
        assert_eq!(progress["total"], 3);
        assert_eq!(progress["completed"], 3);
        assert_eq!(progress["assigned"], 2);
        assert_eq!(progress["failed"], 1);
        assert_eq!(
            progress["completed"],
            progress["assigned"].as_i64().unwrap() + progress["failed"].as_i64().unwrap()
        );
        assert_eq!(progress["message"], "No metadata match for Partial Save");
        assert_eq!(progress["message_code"], "no_match");
        assert_eq!(progress["message_args"], json!({"title": "Partial Save"}));
        let storage = state.store().await.unwrap();
        assert_eq!(storage.data()["metadata"]["1"]["steam_appid"], 100);
        assert_eq!(
            storage.data()["metadata"]["1"]["deck_compat_override"],
            "valve"
        );
        assert_eq!(storage.data()["metadata"]["1"]["deck_compat_category"], 3);
        assert_eq!(
            storage.data()["metadata"]["1"]["metadata_language"],
            "english"
        );
        assert_eq!(storage.data()["metadata"]["2"]["steam_appid"], 600);
        assert_eq!(storage.data()["metadata"]["2"]["source"], "IGN");
        assert_eq!(
            storage.data()["metadata"]["2"]["description"],
            "IGN description"
        );
        assert_eq!(storage.data()["metadata"]["3"]["steam_appid"], 601);
        assert_eq!(storage.data()["metadata"]["3"]["source"], "Manual");
        drop(storage);
        assert_eq!(
            get_missing_metadata_count(
                &state,
                &json!([
                    {"appid": 1, "name": "Steam Priority"},
                    {"appid": 2, "name": "Backfill Match"},
                    {"appid": 3, "name": "Partial Save"},
                ]),
            )
            .await
            .unwrap(),
            1
        );
        state.http.assert_drained();
        state.shutdown().await.unwrap();
    }

    #[tokio::test]
    async fn metadata_scan_continues_after_provider_failure() {
        let mut fixtures = vec![store_search("Broken Scan", json!([]))];
        for _ in 0..=crate::providers::ign::slug_candidates("Broken Scan").len() {
            fixtures.push(Fixture {
                method: Method::POST,
                url: IGN_GRAPHQL_URL.to_owned(),
                result: Err("connection failed".into()),
            });
        }
        fixtures.extend(complete_steam_fixtures("Good Scan", 500));
        let (_directory, state) = test_state(fixtures).await;

        start_scan_missing(
            Arc::clone(&state),
            &json!([
                {"appid": 1, "name": "Broken Scan"},
                {"appid": 2, "name": "Good Scan"},
            ]),
            "english",
            None,
        )
        .await
        .unwrap();
        state.jobs.drain().await;

        let progress = get_scan_progress(&state).await;
        assert_eq!(progress["total"], 2);
        assert_eq!(progress["completed"], 2);
        assert_eq!(progress["assigned"], 1);
        assert_eq!(progress["failed"], 1);
        assert_eq!(progress["message"], "Matched Steam for Good Scan");
        assert_eq!(progress["message_code"], "matched_steam");
        assert_eq!(progress["message_args"], json!({"title": "Good Scan"}));
        assert!(!progress["error"].as_str().unwrap().is_empty());
        let storage = state.store().await.unwrap();
        assert!(storage.data()["metadata"].get("1").is_none());
        assert_eq!(storage.data()["metadata"]["2"]["steam_appid"], 500);
        drop(storage);
        state.http.assert_drained();
        state.shutdown().await.unwrap();
    }

    #[tokio::test]
    async fn metadata_scan_single_flight_returns_current_progress() {
        let fixtures = complete_steam_fixtures("Single Flight", 100);
        let (_directory, mut state) = test_state(fixtures).await;
        let gate = Arc::get_mut(&mut state).unwrap().http.gate_next_request();
        let games = json!([{"appid": 1, "name": "Single Flight"}]);
        start_scan_missing(Arc::clone(&state), &games, "english", None)
            .await
            .unwrap();
        tokio::time::timeout(Duration::from_secs(2), gate.started.notified())
            .await
            .unwrap();
        let current = get_scan_progress(&state).await;
        let repeated = start_scan_missing(
            Arc::clone(&state),
            &json!([{"appid": 2, "name": "Must Not Start"}]),
            "english",
            None,
        )
        .await
        .unwrap();
        assert_eq!(repeated, current);

        gate.resume.notify_one();
        state.jobs.drain().await;
        let progress = get_scan_progress(&state).await;
        assert_eq!(progress["total"], 1);
        assert_eq!(progress["completed"], 1);
        assert_eq!(progress["assigned"], 1);
        let storage = state.store().await.unwrap();
        assert_eq!(storage.data()["metadata"]["1"]["steam_appid"], 100);
        assert!(storage.data()["metadata"].get("2").is_none());
        drop(storage);
        state.http.assert_drained();
        state.shutdown().await.unwrap();
    }

    #[tokio::test]
    async fn clear_metadata_cache_refuses_while_metadata_scan_runs() {
        let fixtures = complete_steam_fixtures("Clear Guard", 100);
        let (_directory, mut state) = test_state(fixtures).await;
        set_record(&state, 9, json!({"name": "Preserved"})).await;
        let gate = Arc::get_mut(&mut state).unwrap().http.gate_next_request();
        let games = json!([{"appid": 1, "name": "Clear Guard"}]);
        start_scan_missing(Arc::clone(&state), &games, "english", None)
            .await
            .unwrap();
        tokio::time::timeout(Duration::from_secs(2), gate.started.notified())
            .await
            .unwrap();

        let error = crate::rpc::dispatch(
            Arc::clone(&state),
            "clear_metadata_cache",
            Vec::new(),
        )
        .await
        .unwrap_err()
        .to_string();
        assert!(error.contains("metadata_scan_busy"));
        let storage = state.store().await.unwrap();
        assert_eq!(storage.data()["metadata"]["9"]["name"], "Preserved");
        drop(storage);

        gate.resume.notify_one();
        state.jobs.drain().await;
        assert_eq!(
            crate::rpc::dispatch(
                Arc::clone(&state),
                "clear_metadata_cache",
                Vec::new(),
            )
            .await
            .unwrap(),
            json!({"ok": true, "cleared": 2})
        );
        let progress = start_scan_missing(Arc::clone(&state), &games, "english", None)
            .await
            .unwrap();
        assert_eq!(progress["status"], "running");
        assert_eq!(progress["completed"], 0);
        state.jobs.drain().await;
        state.http.assert_drained();
        state.shutdown().await.unwrap();
    }

    #[tokio::test]
    async fn scan_cancellation_stops_before_any_late_metadata_write() {
        let fixtures = vec![store_search(
            "Cancelled Scan",
            json!([{"id": 100, "name": "Cancelled Scan"}]),
        )];
        let (_directory, mut state) = test_state(fixtures).await;
        let gate = Arc::get_mut(&mut state).unwrap().http.gate_next_request();
        start_scan_missing(
            Arc::clone(&state),
            &json!([{"appid": 7, "name": "Cancelled Scan"}]),
            "english",
            None,
        )
        .await
        .unwrap();
        tokio::time::timeout(Duration::from_secs(2), gate.started.notified())
            .await
            .unwrap();

        state.shutdown().await.unwrap();
        gate.resume.notify_one();
        state.jobs.drain().await;
        assert!(
            state.store().await.unwrap().data()["metadata"]
                .get("7")
                .is_none()
        );
        state.http.assert_drained();
    }

    #[tokio::test]
    async fn metadata_and_activity_pipelines_make_independent_progress() {
        let mut fixtures = vec![steam_events(400, json!([event(400)]))];
        fixtures.extend(complete_steam_fixtures("Independent Scan", 500));
        let (_directory, mut state) = test_state(fixtures).await;
        set_record(
            &state,
            1,
            json!({"title":"Activity Game","source":"Manual","steam_appid":400,"steam_news":[]}),
        )
        .await;
        let gate = Arc::get_mut(&mut state).unwrap().http.gate_next_request();
        start_refresh_steam_activities(
            Arc::clone(&state),
            &json!([{"appid": 1, "name": "Activity Game"}]),
            "english",
            None,
        )
        .await
        .unwrap();
        tokio::time::timeout(Duration::from_secs(2), gate.started.notified())
            .await
            .unwrap();
        start_scan_missing(
            Arc::clone(&state),
            &json!([{"appid": 8, "name": "Independent Scan"}]),
            "english",
            None,
        )
        .await
        .unwrap();

        let scan_progress = wait_for_scan_completion(&state).await;
        assert_eq!(scan_progress["assigned"], 1);
        assert_eq!(get_activity_refresh_progress(&state).await["running"], true);
        assert_eq!(
            state.store().await.unwrap().data()["metadata"]["8"]["steam_appid"],
            500
        );

        gate.resume.notify_one();
        state.jobs.drain().await;
        assert_eq!(get_activity_refresh_progress(&state).await["assigned"], 1);
        assert_eq!(get_activity_refresh_progress(&state).await["completed"], 1);
        state.http.assert_drained();
        state.shutdown().await.unwrap();
    }

    #[tokio::test]
    async fn activity_batch_suppresses_passive_refresh_for_covered_app() {
        let fixtures = vec![steam_events(400, json!([event(400)]))];
        let (_directory, mut state) = test_state(fixtures).await;
        set_record(
            &state,
            1,
            json!({"title":"Activity Game","source":"Manual","steam_appid":400,"steam_news":[]}),
        )
        .await;
        let gate = Arc::get_mut(&mut state).unwrap().http.gate_next_request();
        start_refresh_steam_activities(
            Arc::clone(&state),
            &json!([{"appid": 1, "name": "Activity Game"}]),
            "english",
            None,
        )
        .await
        .unwrap();
        tokio::time::timeout(Duration::from_secs(2), gate.started.notified())
            .await
            .unwrap();
        assert_eq!(
            refresh_steam_activity_for_app(&state, &json!(1), "english", None)
                .await
                .unwrap(),
            None
        );
        assert_eq!(get_activity_refresh_progress(&state).await["running"], true);

        gate.resume.notify_one();
        state.jobs.drain().await;
        assert_eq!(get_activity_refresh_progress(&state).await["assigned"], 1);
        state.http.assert_drained();
        state.shutdown().await.unwrap();
    }

    #[tokio::test]
    async fn activity_batch_reconciles_matched_and_missing_news() {
        let fixtures = vec![
            steam_events(400, json!([event(400)])),
            steam_compatibility(
                400,
                Ok(json!({"success":1,"results":{"resolved_category":3}})),
            ),
            steam_events(401, json!([])),
            Fixture::failure(steam_news_url(401)),
            steam_compatibility(401, Err(())),
        ];
        let (_directory, state) = test_state(fixtures).await;
        set_record(
            &state,
            1,
            json!({"title":"News Game","source":"Manual","steam_appid":400,"steam_news":[]}),
        )
        .await;
        set_record(
            &state,
            2,
            json!({"title":"Quiet Game","source":"Manual","steam_appid":401,"steam_news":[]}),
        )
        .await;

        start_refresh_steam_activities(
            Arc::clone(&state),
            &json!([
                {"appid":1,"name":"News Game"},
                {"appid":2,"name":"Quiet Game"},
            ]),
            "english",
            None,
        )
        .await
        .unwrap();
        state.jobs.drain().await;
        let progress = get_activity_refresh_progress(&state).await;
        assert_eq!(progress["total"], 2);
        assert_eq!(progress["completed"], 2);
        assert_eq!(progress["assigned"], 1);
        assert_eq!(progress["failed"], 1);
        assert_eq!(progress["status"], "completed");
        let storage = state.store().await.unwrap();
        assert_eq!(
            storage.data()["metadata"]["1"]["steam_news"][0]["title"],
            "Update 400"
        );
        assert_eq!(storage.data()["metadata"]["2"]["steam_news"], json!([]));
        assert_eq!(
            storage.data()["metadata"]["2"]["steam_store_url"],
            "https://store.steampowered.com/app/401/"
        );
        drop(storage);
        state.http.assert_drained();
        state.shutdown().await.unwrap();
    }

    #[tokio::test]
    async fn per_app_activity_refresh_returns_news_and_saves_misses() {
        let fixtures = vec![
            steam_events(400, json!([event(400)])),
            steam_compatibility(
                400,
                Ok(json!({"success":1,"results":{"resolved_category":3}})),
            ),
            steam_events(456, json!([])),
            Fixture::failure(steam_news_url(456)),
            steam_compatibility(456, Err(())),
        ];
        let (_directory, state) = test_state(fixtures).await;
        set_record(
            &state,
            101,
            json!({"title":"Space Marine","source":"Manual","steam_appid":400,"steam_news":[]}),
        )
        .await;
        set_record(
            &state,
            202,
            json!({"title":"No News Game","source":"Manual","steam_appid":456,"steam_news":[]}),
        )
        .await;

        assert_eq!(
            refresh_steam_activity_for_app(&state, &json!(999), "english", None)
                .await
                .unwrap(),
            None
        );
        let refreshed = refresh_steam_activity_for_app(&state, &json!(101), "english", None)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(refreshed["steam_news"][0]["title"], "Update 400");
        assert_eq!(
            refresh_steam_activity_for_app(&state, &json!(202), "english", None)
                .await
                .unwrap(),
            None
        );
        let storage = state.store().await.unwrap();
        assert_eq!(
            storage.data()["metadata"]["101"]["steam_news"][0]["title"],
            "Update 400"
        );
        assert_eq!(storage.data()["metadata"]["202"]["steam_news"], json!([]));
        assert_eq!(
            storage.data()["metadata"]["202"]["steam_store_url"],
            "https://store.steampowered.com/app/456/"
        );
        drop(storage);
        state.http.assert_drained();
        state.shutdown().await.unwrap();
    }

    #[tokio::test]
    async fn activity_refresh_follows_the_language_without_touching_steam_text() {
        let fixtures = vec![steam_events_in(
            400,
            json!([{
                "event_type": 28, "gid": "event-400", "rtime_created": 1_700_000_000,
                "announcement_body": {
                    "gid": "announcement-400", "headline": "更新 400", "body": "更新内容",
                },
            }]),
            "schinese",
        )];
        let (_directory, state) = test_state(fixtures).await;
        set_record(
            &state,
            101,
            json!({
                "title":"Space Marine","source":"Steam","steam_appid":400,
                "description":"中文简介","short_description":"中文简介",
                "genres":["角色扮演"],"metadata_language":"schinese","steam_news":[],
            }),
        )
        .await;

        start_refresh_steam_activities(
            Arc::clone(&state),
            &json!([{"appid": 101, "name": "Space Marine"}]),
            "schinese",
            None,
        )
        .await
        .unwrap();
        state.jobs.drain().await;
        let record = state.store().await.unwrap().data()["metadata"]["101"].clone();
        assert_eq!(record["description"], "中文简介");
        assert_eq!(record["short_description"], "中文简介");
        assert_eq!(record["genres"], json!(["角色扮演"]));
        assert_eq!(record["metadata_language"], "schinese");
        assert_eq!(record["steam_news"][0]["title"], "更新 400");
        assert_eq!(get_activity_refresh_progress(&state).await["assigned"], 1);
        state.http.assert_drained();
        state.shutdown().await.unwrap();
    }

    #[tokio::test]
    async fn activity_refresh_rechecks_the_newest_event_before_reusing_saved_news() {
        let (_directory, state) = test_state(vec![
            steam_events(400, json!([event_with_gid(400, "1001", 28)])),
            steam_compatibility(
                400,
                Ok(json!({"success":1,"results":{"resolved_category":3}})),
            ),
            steam_newest_event(400, "1001", "english"),
            steam_compatibility(
                400,
                Ok(json!({"success":1,"results":{"resolved_category":2}})),
            ),
        ])
        .await;
        set_record(
            &state,
            101,
            json!({"title":"Space Marine","source":"Steam","steam_appid":400,
                "description":"Steam text","short_description":"Steam text","genres":["Action"],
                "metadata_language":"english","steam_news":[]}),
        )
        .await;
        refresh_steam_activity_for_app(&state, &json!(101), "english", None)
            .await
            .unwrap();
        let first = state.store().await.unwrap().data()["metadata"]["101"].clone();
        assert_eq!(first["steam_news"][0]["title"], "Update 400");
        assert_eq!(first["steam_news_check"]["appid"], 400);
        assert_eq!(first["steam_news_check"]["language"], "english");
        assert_eq!(first["steam_news_check"]["newest"], "1001");
        let full_at = first["steam_news_check"]["full_at"].as_i64().unwrap();
        assert!(full_at > 0);
        assert_eq!(first["deck_compat_category"], 3);

        let mut between = first.clone();
        between["steam_news_enriched_at"] = json!(1);
        set_record(&state, 101, between).await;
        let second = refresh_steam_activity_for_app(&state, &json!(101), "english", None)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(second["steam_news"], first["steam_news"]);
        assert_eq!(second["steam_news_check"], first["steam_news_check"]);
        assert!(second["steam_news_enriched_at"].as_i64().unwrap() > 1);
        assert_eq!(second["deck_compat_category"], 2);
        state.http.assert_drained();
        state.shutdown().await.unwrap();
    }

    #[tokio::test]
    async fn activity_refresh_downloads_all_news_when_a_newer_event_arrives() {
        let now_stamp = metadata::now();
        let (_directory, state) = test_state(vec![
            steam_newest_event(400, "1002", "english"),
            steam_events(
                400,
                json!([
                    event_with_gid(400, "1002", 28),
                    event_with_gid(400, "1001", 28),
                ]),
            ),
            steam_compatibility(
                400,
                Ok(json!({"success":1,"results":{"resolved_category":3}})),
            ),
        ])
        .await;
        set_record(
            &state,
            101,
            json!({"title":"Space Marine","source":"Steam","steam_appid":400,
                "description":"Steam text","steam_news":[{
                    "id":"1001","gid":"1001","title":"Old",
                    "url":"https://store.steampowered.com/news/app/400/view/1001"
                }],
                "steam_news_enriched_at":now_stamp-100,
                "steam_news_check":{"appid":400,"language":"english","newest":"1001",
                    "full_at":now_stamp-100}}),
        )
        .await;
        let refreshed = refresh_steam_activity_for_app(&state, &json!(101), "english", None)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(refreshed["steam_news"].as_array().unwrap().len(), 2);
        assert_eq!(refreshed["steam_news_check"]["newest"], "1002");
        assert!(refreshed["steam_news_check"]["full_at"].as_i64().unwrap() > now_stamp - 100);
        state.http.assert_drained();
        state.shutdown().await.unwrap();
    }

    #[tokio::test]
    async fn a_fetch_with_details_downloads_all_news_even_with_a_fresh_check() {
        let now_stamp = metadata::now();
        let (_directory, state) = test_state(vec![
            steam_events(400, json!([event_with_gid(400, "1001", 28)])),
            steam_compatibility(
                400,
                Ok(json!({"success":1,"results":{"resolved_category":3}})),
            ),
        ])
        .await;
        let record = json!({"title":"Space Marine","source":"Steam","steam_appid":400,
            "steam_news":[{"id":"1001","gid":"1001","title":"Old",
                "url":"https://store.steampowered.com/news/app/400/view/1001"}],
            "steam_news_enriched_at":now_stamp-10,
            "steam_news_check":{"appid":400,"language":"english","newest":"1001",
                "full_at":now_stamp-10}});
        // The details request has no fixture and fails; only the news requests matter here.
        let fetched =
            metadata::with_steam_news(&state, record, "Space Marine", 10, true, "english", None)
                .await
                .unwrap();
        assert_eq!(fetched["steam_news"][0]["title"], "Update 400");
        assert!(fetched["steam_news_check"]["full_at"].as_i64().unwrap() >= now_stamp);
        state.shutdown().await.unwrap();
    }

    #[tokio::test]
    async fn activity_refresh_tracks_a_hidden_newest_event_type() {
        let (_directory, state) = test_state(vec![
            steam_events(
                400,
                json!([
                    event_with_gid(400, "2001", 20),
                    event_with_gid(400, "2000", 28),
                ]),
            ),
            steam_compatibility(
                400,
                Ok(json!({"success":1,"results":{"resolved_category":3}})),
            ),
            Fixture::json(
                steam_events_url(400, 1, "english"),
                json!({"events": [event_with_gid(400, "2001", 20)]}),
            ),
            steam_compatibility(
                400,
                Ok(json!({"success":1,"results":{"resolved_category":3}})),
            ),
        ])
        .await;
        set_record(
            &state,
            101,
            json!({"title":"Space Marine","source":"Steam","steam_appid":400,
                "description":"Steam text","metadata_language":"english","steam_news":[]}),
        )
        .await;
        let first = refresh_steam_activity_for_app(&state, &json!(101), "english", None)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(first["steam_news"].as_array().unwrap().len(), 1);
        assert_eq!(first["steam_news"][0]["id"], "announcement-2000");
        assert_eq!(first["steam_news_check"]["newest"], "2001");
        let second = refresh_steam_activity_for_app(&state, &json!(101), "english", None)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(second["steam_news"], first["steam_news"]);
        assert_eq!(second["steam_news_check"], first["steam_news_check"]);
        state.http.assert_drained();
        state.shutdown().await.unwrap();
    }

    #[tokio::test]
    async fn activity_refresh_downloads_all_news_without_a_probe_when_the_check_does_not_fit() {
        let now_stamp = metadata::now();
        let old_news = json!([{
            "id":"1001","gid":"1001","title":"Old news",
            "url":"https://store.steampowered.com/news/app/400/view/1001"
        }]);
        let record = |appid: i64,
                      check_appid: i64,
                      check_language: &str,
                      full_at: i64,
                      enriched_at: i64,
                      news: &Value| {
            json!({"title":"Activity Game","source":"Steam","description":"Text",
                "steam_appid":appid,"steam_news":news,"steam_news_enriched_at":enriched_at,
                "steam_news_check":{"appid":check_appid,"language":check_language,
                    "newest":"1001","full_at":full_at}})
        };
        let cases: Vec<(&str, i64, &'static str, Value)> = vec![
            (
                "other language",
                400,
                "schinese",
                record(400, 400, "english", now_stamp - 10, now_stamp - 10, &old_news),
            ),
            (
                "old full_at",
                400,
                "english",
                record(400, 400, "english", now_stamp - 86401, now_stamp - 10, &old_news),
            ),
            (
                "zero enriched_at",
                400,
                "english",
                record(400, 400, "english", now_stamp - 10, 0, &old_news),
            ),
            (
                "empty saved news",
                400,
                "english",
                record(400, 400, "english", now_stamp - 10, now_stamp - 10, &json!([])),
            ),
            (
                "other appid",
                401,
                "english",
                record(401, 400, "english", now_stamp - 10, now_stamp - 10, &old_news),
            ),
        ];
        for (label, appid, language, record) in cases {
            let gid = format!("{appid}99");
            let (_directory, state) = test_state(vec![
                steam_events_in(appid, json!([event_with_gid(appid, &gid, 28)]), language),
                steam_compatibility(
                    appid,
                    Ok(json!({"success":1,"results":{"resolved_category":2}})),
                ),
            ])
            .await;
            set_record(&state, 101, record).await;
            let refreshed = refresh_steam_activity_for_app(&state, &json!(101), language, None)
                .await
                .unwrap()
                .unwrap();
            assert_eq!(
                refreshed["steam_news"][0]["title"],
                json!(format!("Update {appid}")),
                "{label}"
            );
            assert_eq!(refreshed["steam_news_check"]["language"], language, "{label}");
            assert_eq!(refreshed["steam_news_check"]["newest"], gid, "{label}");
            assert!(
                refreshed["steam_news_check"]["full_at"].as_i64().unwrap() >= now_stamp,
                "{label}"
            );
            state.http.assert_drained();
            state.shutdown().await.unwrap();
        }
    }

    #[tokio::test]
    async fn activity_refresh_falls_back_to_all_news_when_the_newest_probe_is_empty_or_fails() {
        let now_stamp = metadata::now();
        let record = || {
            json!({"title":"Space Marine","source":"Steam","steam_appid":400,
                "description":"Steam text","steam_news":[{
                    "id":"1001","gid":"1001","title":"Old news",
                    "url":"https://store.steampowered.com/news/app/400/view/1001"
                }],
                "steam_news_enriched_at":now_stamp-10,
                "steam_news_check":{"appid":400,"language":"english","newest":"1001",
                    "full_at":now_stamp-10}})
        };
        for probe in [
            Fixture::failure(steam_events_url(400, 1, "english")),
            Fixture::json(
                steam_events_url(400, 1, "english"),
                json!({"events": []}),
            ),
        ] {
            let (_directory, state) = test_state(vec![
                probe,
                steam_events(400, json!([event_with_gid(400, "1002", 28)])),
                steam_compatibility(
                    400,
                    Ok(json!({"success":1,"results":{"resolved_category":3}})),
                ),
            ])
            .await;
            set_record(&state, 101, record()).await;
            let refreshed = refresh_steam_activity_for_app(&state, &json!(101), "english", None)
                .await
                .unwrap()
                .unwrap();
            assert_eq!(refreshed["steam_news"][0]["title"], "Update 400");
            assert_eq!(refreshed["steam_news_check"]["newest"], "1002");
            state.http.assert_drained();
            state.shutdown().await.unwrap();
        }
    }

    #[tokio::test]
    async fn activity_refresh_from_the_older_news_source_saves_no_check() {
        let (_directory, state) = test_state(vec![
            steam_events(400, json!([])),
            Fixture::json(
                steam_news_url(400),
                json!({"appnews":{"appid":400,"newsitems":[{
                    "gid":"1","title":"Legacy update",
                    "url":"https://store.steampowered.com/news/app/400/view/1",
                    "contents":"[img]https://cdn.example.com/body.jpg[/img]Notes",
                    "author":"Studio","feedlabel":"Announcements","date":1700000000
                }]}}),
            ),
            steam_compatibility(
                400,
                Ok(json!({"success":1,"results":{"resolved_category":3}})),
            ),
        ])
        .await;
        set_record(
            &state,
            101,
            json!({"title":"Space Marine","source":"Steam","steam_appid":400,
                "description":"Steam text","metadata_language":"english","steam_news":[]}),
        )
        .await;
        let refreshed = refresh_steam_activity_for_app(&state, &json!(101), "english", None)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(refreshed["steam_news"][0]["title"], "Legacy update");
        assert!(refreshed.get("steam_news_check").is_none());
        state.http.assert_drained();
        state.shutdown().await.unwrap();
    }

    #[tokio::test]
    async fn activity_refresh_with_no_news_rows_keeps_saved_news_and_drops_the_check() {
        let now_stamp = metadata::now();
        let (_directory, state) = test_state(vec![
            steam_events(400, json!([])),
            Fixture::failure(steam_news_url(400)),
            steam_compatibility(400, Err(())),
        ])
        .await;
        set_record(
            &state,
            101,
            json!({"title":"Space Marine","source":"Steam","steam_appid":400,
                "description":"Steam text","steam_news":[{
                    "id":"1001","gid":"1001","title":"Old news",
                    "url":"https://store.steampowered.com/news/app/400/view/1001"
                }],
                "steam_news_enriched_at":0,
                "steam_news_check":{"appid":400,"language":"english","newest":"1001",
                    "full_at":now_stamp-10}}),
        )
        .await;
        let refreshed = refresh_steam_activity_for_app(&state, &json!(101), "english", None)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(refreshed["steam_news"][0]["title"], "Old news");
        assert!(refreshed.get("steam_news_check").is_none());
        assert_eq!(refreshed["steam_news_enriched_at"], 0);
        let record = state.store().await.unwrap().data()["metadata"]["101"].clone();
        assert_eq!(record["steam_news"][0]["title"], "Old news");
        assert!(record.get("steam_news_check").is_none());
        assert_eq!(record["steam_news_enriched_at"], 0);
        state.http.assert_drained();
        state.shutdown().await.unwrap();
    }

    #[tokio::test]
    async fn activity_refresh_that_finds_nothing_new_leaves_the_record_unchanged() {
        let categories = json!({"success":1,"results":{"resolved_category":3,
            "steamos_resolved_category":2,"machine_resolved_category":2,"frame_resolved_category":1}});
        let fixtures = vec![
            steam_events(456, json!([])),
            Fixture::failure(steam_news_url(456)),
            steam_compatibility(456, Ok(categories.clone())),
            steam_events(456, json!([])),
            Fixture::failure(steam_news_url(456)),
            steam_compatibility(456, Ok(categories)),
        ];
        let (_directory, state) = test_state(fixtures).await;
        // A normalized record, so the refresh's only change is the platform categories.
        let mut seeded = metadata::prepare_save(
            &json!({}),
            json!({"title":"No News Game","source":"IGN","steam_appid":456,"steam_news":[],
                "steam_store_url":"https://store.steampowered.com/app/456/"}),
            false,
            None,
            &Value::Null,
        )
        .unwrap();
        seeded["updated_at"] = json!(7);
        set_record(&state, 202, seeded.clone()).await;
        refresh_steam_activity_for_app(&state, &json!(202), "english", None).await.unwrap();
        let first = state.store().await.unwrap().data()["metadata"]["202"].clone();
        // The fill-in of the provider categories alone changes and saves the record.
        let mut expected = seeded;
        expected["updated_at"] = first["updated_at"].clone();
        expected["deck_compat_category"] = json!(3);
        expected["steamos_compat_category"] = json!(2);
        expected["steam_machine_compat_category"] = json!(2);
        expected["steam_frame_compat_category"] = json!(1);
        assert!(first["updated_at"].as_i64().is_some_and(|stamp| stamp > 7));
        assert_eq!(first, expected);
        refresh_steam_activity_for_app(&state, &json!(202), "english", None).await.unwrap();
        // A screenshot fill-in that snapshotted `first` must still find it unchanged.
        assert_eq!(state.store().await.unwrap().data()["metadata"]["202"], first);
        state.http.assert_drained();
        state.shutdown().await.unwrap();
    }

    #[tokio::test]
    async fn activity_refresh_fills_platform_categories_without_touching_steam_text() {
        let categories = json!({"success":1,"results":{"resolved_category":3,
            "steamos_resolved_category":2,"machine_resolved_category":3,"frame_resolved_category":3}});
        let (_directory, state) = test_state(vec![
            steam_events(400, json!([event(400)])),
            steam_compatibility(400, Ok(categories)),
            steam_events(400, json!([event(400)])),
            steam_compatibility(400, Err(())),
            steam_events(400, json!([event(400)])),
            steam_compatibility(400, Ok(json!({"success":1,"results":[]}))),
        ])
        .await;
        set_record(
            &state,
            101,
            json!({"title":"Space Marine","source":"Steam","steam_appid":400,
                "description":"Steam text","short_description":"Steam text","genres":["Action"],
                "metadata_language":"english","steam_news":[]}),
        )
        .await;
        let filled = refresh_steam_activity_for_app(&state, &json!(101), "english", None)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(filled["deck_compat_category"], 3);
        assert_eq!(filled["steamos_compat_category"], 2);
        assert_eq!(filled["steam_machine_compat_category"], 3);
        assert_eq!(filled["steam_frame_compat_category"], 3);
        assert_eq!(filled["description"], "Steam text");
        assert_eq!(filled["short_description"], "Steam text");
        assert_eq!(filled["genres"], json!(["Action"]));
        assert_eq!(filled["metadata_language"], "english");
        // A failed lookup keeps the last-known values of the unchanged match.
        let kept = refresh_steam_activity_for_app(&state, &json!(101), "english", None)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(kept["steamos_compat_category"], 2);
        assert_eq!(kept["steam_machine_compat_category"], 3);
        assert_eq!(kept["steam_frame_compat_category"], 3);
        // An authoritative empty result list clears every platform category.
        let cleared = refresh_steam_activity_for_app(&state, &json!(101), "english", None)
            .await
            .unwrap()
            .unwrap();
        for field in [
            "deck_compat_category",
            "steamos_compat_category",
            "steam_machine_compat_category",
            "steam_frame_compat_category",
        ] {
            assert_eq!(cleared[field], Value::Null, "{field}");
        }
        state.http.assert_drained();
        state.shutdown().await.unwrap();
    }

    #[tokio::test]
    async fn activity_refresh_writes_an_explicit_null_for_a_platform_valve_did_not_rate() {
        // Valve rates the Deck but returns `frame_resolved_category: null`.
        let categories = json!({"success":1,"results":{"resolved_category":3,
            "steamos_resolved_category":2,"machine_resolved_category":3,
            "frame_resolved_category":null}});
        let (_directory, state) = test_state(vec![
            steam_events(400, json!([event(400)])),
            steam_compatibility(400, Ok(categories)),
        ])
        .await;
        set_record(
            &state,
            101,
            json!({"title":"Wobbly Life","source":"Steam","steam_appid":400,
                "description":"Steam text","short_description":"Steam text","genres":["Action"],
                "metadata_language":"english","steam_news":[]}),
        )
        .await;
        let filled = refresh_steam_activity_for_app(&state, &json!(101), "english", None)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(filled["steamos_compat_category"], 2);
        assert_eq!(filled["steam_machine_compat_category"], 3);
        // The key is present and null, so the UI never borrows the Deck rating for it.
        assert!(filled.get("steam_frame_compat_category").is_some());
        assert_eq!(filled["steam_frame_compat_category"], Value::Null);
        state.http.assert_drained();
        state.shutdown().await.unwrap();
    }

    #[tokio::test]
    async fn a_failed_lookup_keeps_the_platform_categories_absent_on_a_legacy_record() {
        let (_directory, state) = test_state(vec![
            steam_events(400, json!([event(400)])),
            steam_compatibility(400, Err(())),
        ])
        .await;
        set_record(
            &state,
            101,
            json!({"title":"Legacy","source":"Steam","steam_appid":400,
                "description":"Steam text","short_description":"Steam text","genres":["Action"],
                "metadata_language":"english","steam_news":[]}),
        )
        .await;
        let refreshed = refresh_steam_activity_for_app(&state, &json!(101), "english", None)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(refreshed["steam_news"][0]["title"], "Update 400");
        for field in [
            "steamos_compat_category",
            "steam_machine_compat_category",
            "steam_frame_compat_category",
        ] {
            assert!(refreshed.get(field).is_none(), "{field}");
        }
        state.http.assert_drained();
        state.shutdown().await.unwrap();
    }

    #[tokio::test]
    async fn scan_counters_reconcile_empty_titles_and_ignore_invalid_count_ids() {
        let (_directory, state) = test_state(Vec::new()).await;
        set_record(
            &state,
            3,
            json!({"title":"Complete","source":"Steam","description":"Complete metadata"}),
        )
        .await;
        let games = json!([
            {"appid":"1","name":""},
            {"appid":2,"name":null},
            {"appid":false,"name":null},
            {"appid":"3","name":"Already Complete"},
            {"appid":"bad","name":"Bad ID"},
            {"appid":"","name":"Blank ID"},
            {"name":"No ID"},
            null,
            "not a game",
        ]);
        assert_eq!(get_missing_metadata_count(&state, &games).await.unwrap(), 2);
        start_scan_missing(
            Arc::clone(&state),
            &json!([
                {"appid":"1","name":""},
                {"appid":2,"name":null},
                {"appid":false,"name":null},
                {"appid":"3","name":"Already Complete"},
            ]),
            "english",
            None,
        )
        .await
        .unwrap();
        state.jobs.drain().await;
        let progress = get_scan_progress(&state).await;
        assert_eq!(progress["total"], 3);
        assert_eq!(progress["completed"], 3);
        assert_eq!(progress["assigned"], 0);
        assert_eq!(progress["failed"], 3);
        assert_eq!(progress["status"], "completed");
        state.http.assert_drained();
        assert_eq!(progress["current"], "");
        assert_eq!(progress["message"], "No metadata match for ");
        state.shutdown().await.unwrap();
    }

    #[tokio::test]
    async fn unicode_and_unbounded_game_ids_keep_their_canonical_record_keys() {
        let (_directory, state) = test_state(Vec::new()).await;
        let present = "99999999999999999999999999999999999999999999";
        let absent = "99999999999999999999999999999999999999999998";
        set_record(&state, 42, json!({"title":"Present","source":"Steam"})).await;
        state
            .change(|tx| {
                tx.set(
                    &["metadata", present],
                    json!({"title":"Wide ID","source":"Steam"}),
                )
            })
            .await
            .unwrap();
        let wide_number: Value = serde_json::from_str(present).unwrap();
        let games = json!([{"appid":"٤٢"},{"appid":present},{"appid":wide_number},{"appid":"٤٣"},{"appid":absent}]);
        assert_eq!(get_missing_metadata_count(&state, &games).await.unwrap(), 2);
        start_scan_missing(
            Arc::clone(&state),
            &json!([{"appid":"٤٣","name":""},{"appid":absent,"name":""}]),
            "english",
            None,
        )
        .await
        .unwrap();
        state.jobs.drain().await;
        let progress = get_scan_progress(&state).await;
        assert_eq!(progress["total"], 2);
        assert_eq!(progress["completed"], 2);
        assert_eq!(progress["failed"], 2);
        state.http.assert_drained();
        state.shutdown().await.unwrap();
    }

    #[tokio::test]
    async fn null_games_start_empty_completed_jobs_with_baseline_progress_fields() {
        let (_directory, state) = test_state(Vec::new()).await;
        assert_eq!(
            get_missing_metadata_count(&state, &Value::Null)
                .await
                .unwrap(),
            0
        );
        assert!(
            start_scan_missing(Arc::clone(&state), &json!(7), "english", None)
                .await
                .is_err()
        );
        assert!(
            start_scan_missing(
                Arc::clone(&state),
                &json!([{"appid": "bad", "name": "Bad ID"}]),
                "english",
                None,
            )
            .await
            .is_err()
        );
        assert_eq!(get_scan_progress(&state).await["status"], "idle");
        assert!(
            start_scan_missing(Arc::clone(&state), &Value::Null, "english", None)
                .await
                .unwrap()["running"]
                .as_bool()
                .unwrap()
        );
        assert!(
            start_refresh_steam_activities(Arc::clone(&state), &Value::Null, "english", None)
                .await
                .unwrap()["running"]
                .as_bool()
                .unwrap()
        );
        state.jobs.drain().await;
        for progress in [
            get_scan_progress(&state).await,
            get_activity_refresh_progress(&state).await,
        ] {
            assert_eq!(progress["running"], false);
            assert_eq!(progress["status"], "completed");
            assert_eq!(progress["total"], 0);
            assert_eq!(progress["completed"], 0);
            assert_eq!(progress["assigned"], 0);
            assert_eq!(progress["failed"], 0);
            assert_eq!(progress["current"], "");
            assert_eq!(progress["message"], "");
            assert_eq!(progress["message_code"], Value::Null);
            assert_eq!(progress["message_args"], json!({}));
            assert_eq!(progress["error"], "");
        }
        state.http.assert_drained();
        state.shutdown().await.unwrap();
    }

    #[tokio::test]
    async fn target_load_errors_reject_both_job_starts() {
        let (_directory, state) = test_state(Vec::new()).await;
        // A missing file that cannot be re-saved is a real target-load error;
        // invalid JSON now keeps the retained data, like the baseline.
        let settings = state.env.plugin_settings_dir.clone();
        tokio::fs::remove_file(settings.join(crate::storage::SETTINGS_FILE_NAME))
            .await
            .unwrap();
        let read_only = |mode| {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&settings, std::fs::Permissions::from_mode(mode)).unwrap();
        };
        read_only(0o500);

        let games = json!([{"appid":1,"name":"No cached metadata"}]);
        let scan = start_scan_missing(Arc::clone(&state), &games, "english", None).await;
        let activity = start_refresh_steam_activities(Arc::clone(&state), &games, "english", None).await;
        state.jobs.drain().await;
        read_only(0o700);

        assert!(scan.is_err());
        assert!(activity.is_err());
        for progress in [
            get_scan_progress(&state).await,
            get_activity_refresh_progress(&state).await,
        ] {
            assert_eq!(progress["status"], "idle");
            assert_eq!(progress["running"], false);
        }
        state.http.assert_drained();
        state.shutdown().await.unwrap();
    }

    #[tokio::test]
    async fn metadata_scan_discards_a_result_when_the_user_edits_the_record_meanwhile() {
        let title = "Edited Mid Scan";
        let (_directory, mut state) = test_state(complete_steam_fixtures(title, 100)).await;
        let gate = Arc::get_mut(&mut state).unwrap().http.gate_next_request();
        start_scan_missing(Arc::clone(&state), &json!([{"appid": 1, "name": title}]), "english", None)
            .await
            .unwrap();
        tokio::time::timeout(Duration::from_secs(2), gate.started.notified())
            .await
            .unwrap();
        let edit = metadata::save(
            &state,
            &json!(1),
            json!({"title": title, "source": "Manual", "description": "User edit"}),
            false,
            None,
        )
        .await
        .unwrap();
        gate.resume.notify_one();
        state.jobs.drain().await;

        let progress = get_scan_progress(&state).await;
        assert_eq!(progress["completed"], 1);
        assert_eq!(progress["assigned"], 0);
        assert_eq!(progress["failed"], 1);
        assert_eq!(
            progress["message"],
            "Skipped Edited Mid Scan: metadata changed during refresh"
        );
        assert_eq!(state.store().await.unwrap().data()["metadata"]["1"], edit);
        state.http.assert_drained();
        state.shutdown().await.unwrap();
    }

    #[tokio::test]
    async fn metadata_scan_cannot_rematch_a_game_removed_during_its_fetch() {
        let title = "Removed Mid Scan";
        let (_directory, mut state) = test_state(complete_steam_fixtures(title, 100)).await;
        let gate = Arc::get_mut(&mut state).unwrap().http.gate_next_request();
        // No record yet, so the scan's snapshot is absent and stays absent after Remove.
        start_scan_missing(Arc::clone(&state), &json!([{"appid": 1, "name": title}]), "english", None)
            .await
            .unwrap();
        tokio::time::timeout(Duration::from_secs(2), gate.started.notified())
            .await
            .unwrap();
        metadata::remove(&state, &json!(1)).await.unwrap();
        gate.resume.notify_one();
        state.jobs.drain().await;

        let progress = get_scan_progress(&state).await;
        assert_eq!(progress["assigned"], 0);
        assert_eq!(progress["failed"], 1);
        let data = state.store().await.unwrap().data().clone();
        assert!(data["metadata"].get("1").is_none());
        assert!(metadata::removed_by_user(&data, "1"));
        state.http.assert_drained();
        state.shutdown().await.unwrap();
    }

    #[tokio::test]
    async fn passive_activity_refresh_does_not_resurrect_removed_metadata() {
        let (_directory, mut state) = test_state(vec![steam_events(400, json!([event(400)]))]).await;
        set_record(
            &state,
            101,
            json!({"title":"Space Marine","source":"Manual","steam_appid":400,"steam_news":[]}),
        )
        .await;
        let gate = Arc::get_mut(&mut state).unwrap().http.gate_next_request();
        let refreshing = Arc::clone(&state);
        let task =
            tokio::spawn(async move { refresh_steam_activity_for_app(&refreshing, &json!(101), "english", None).await });
        tokio::time::timeout(Duration::from_secs(2), gate.started.notified())
            .await
            .unwrap();
        state
            .change(|transaction| transaction.remove(&["metadata", "101"]).map(|_| ()))
            .await
            .unwrap();
        gate.resume.notify_one();

        assert_eq!(task.await.unwrap().unwrap(), None);
        assert!(state.store().await.unwrap().data()["metadata"].get("101").is_none());
        state.http.assert_drained();
        state.shutdown().await.unwrap();
    }

    #[tokio::test]
    async fn auto_match_off_refreshes_only_records_with_a_steam_match() {
        let (_directory, state) = test_state(vec![steam_events(400, json!([event(400)]))]).await;
        state.set_setting("metadata_auto_match", json!(false)).await.unwrap();
        let unmatched = json!({"title":"Dolphin","source":"IGN","steam_appid":null,"steam_news":[]});
        let unmatched = metadata::save(&state, &json!(101), unmatched, false, None).await.unwrap();

        assert_eq!(refresh_steam_activity_for_app(&state, &json!(101), "english", None).await.unwrap(), None);
        assert_eq!(state.store().await.unwrap().data()["metadata"]["101"], unmatched);

        let matched = json!({"title":"Dolphin","source":"Manual","steam_appid":400,"steam_news":[]});
        metadata::save(&state, &json!(102), matched, false, None).await.unwrap();
        let refreshed = refresh_steam_activity_for_app(&state, &json!(102), "english", None).await.unwrap().unwrap();
        assert_eq!(refreshed["steam_news"].as_array().unwrap().len(), 1);
        state.http.assert_drained();
        state.shutdown().await.unwrap();
    }

    #[tokio::test]
    async fn a_removed_game_is_not_matched_again_until_the_user_saves_a_steam_match() {
        // Issue #3: Remove metadata, then Save, leaves this title-only record behind.
        let (_directory, state) = test_state(vec![steam_events(400, json!([event(400)]))]).await;
        metadata::remove(&state, &json!(101)).await.unwrap();
        let template = json!({"title":"Dolphin","source":"Manual","steam_appid":null,"steam_news":[]});
        let template = metadata::save(&state, &json!(101), template, false, None).await.unwrap();
        let games = json!([{"appid": 101, "name": "Dolphin"}]);

        assert_eq!(refresh_steam_activity_for_app(&state, &json!(101), "english", None).await.unwrap(), None);
        assert_eq!(get_missing_metadata_count(&state, &games).await.unwrap(), 0);
        start_scan_missing(Arc::clone(&state), &games, "english", None).await.unwrap();
        state.jobs.drain().await;
        start_refresh_steam_activities(Arc::clone(&state), &games, "english", None).await.unwrap();
        state.jobs.drain().await;
        assert_eq!(get_scan_progress(&state).await["total"], 0);
        assert_eq!(get_activity_refresh_progress(&state).await["total"], 0);
        let data = state.store().await.unwrap().data().clone();
        assert_eq!(data["metadata"]["101"], template);
        assert!(metadata::removed_by_user(&data, "101"));

        // A Steam match the user saves lifts the block; the refresh then uses only that match.
        let matched = json!({"title":"Dolphin","source":"Manual","steam_appid":400,"steam_news":[]});
        metadata::save(&state, &json!(101), matched, false, None).await.unwrap();
        assert!(!metadata::removed_by_user(state.store().await.unwrap().data(), "101"));
        let refreshed = refresh_steam_activity_for_app(&state, &json!(101), "english", None).await.unwrap().unwrap();
        assert_eq!(refreshed["steam_appid"], 400);
        assert_eq!(refreshed["steam_news"].as_array().unwrap().len(), 1);
        state.http.assert_drained();
        state.shutdown().await.unwrap();
    }

    #[tokio::test]
    async fn activity_batch_discards_a_result_when_the_record_changes_meanwhile() {
        let (_directory, mut state) = test_state(vec![steam_events(400, json!([event(400)]))]).await;
        set_record(
            &state,
            101,
            json!({"title":"Space Marine","source":"Manual","steam_appid":400,"steam_news":[]}),
        )
        .await;
        let gate = Arc::get_mut(&mut state).unwrap().http.gate_next_request();
        start_refresh_steam_activities(
            Arc::clone(&state),
            &json!([{"appid": 101, "name": "Space Marine"}]),
            "english",
            None,
        )
        .await
        .unwrap();
        tokio::time::timeout(Duration::from_secs(2), gate.started.notified())
            .await
            .unwrap();
        let edited = json!({"title":"Space Marine","source":"Manual","steam_appid":401,"steam_news":[]});
        set_record(&state, 101, edited.clone()).await;
        gate.resume.notify_one();
        state.jobs.drain().await;

        let progress = get_activity_refresh_progress(&state).await;
        assert_eq!(progress["assigned"], 0);
        assert_eq!(progress["failed"], 1);
        assert_eq!(state.store().await.unwrap().data()["metadata"]["101"], edited);
        state.http.assert_drained();
        state.shutdown().await.unwrap();
    }

    #[tokio::test]
    async fn metadata_scan_attempts_one_delisted_download_after_it_fails() {
        let titles = ["First Offline", "Second Offline"];
        let mut fixtures = Vec::new();
        for (index, title) in titles.iter().enumerate() {
            fixtures.push(store_search(title, json!([])));
            if index == 0 {
                fixtures.push(Fixture::failure(delisted::STEAM_TRACKER_DELISTED_URL));
            }
            fixtures.extend(
                crate::providers::ign::slug_candidates(title)
                    .iter()
                    .map(|_| post_json(json!({"data":{"objectSelectByTypeAndSlug":null}}))),
            );
            fixtures.push(empty_ign_search());
        }
        let (_directory, state) = test_state(fixtures).await;
        *state.delisted.lock().await = None;
        start_scan_missing(
            Arc::clone(&state),
            &json!([{"appid": 1, "name": titles[0]}, {"appid": 2, "name": titles[1]}]),
            "english",
            None,
        )
        .await
        .unwrap();
        state.jobs.drain().await;

        let progress = get_scan_progress(&state).await;
        assert_eq!(progress["completed"], 2);
        assert_eq!(progress["error"], "");
        state.http.assert_drained();
        state.shutdown().await.unwrap();
    }

    #[tokio::test]
    async fn game_list_rpcs_match_python_truthy_iterable_inputs() {
        let (_directory, state) = test_state(Vec::new()).await;
        let inputs = [
            json!("bad"),
            json!(false),
            json!(0),
            json!(""),
            json!({}),
            Value::Null,
            json!([1, "x", {}]),
        ];
        for games in inputs {
            assert_eq!(get_missing_metadata_count(&state, &games).await.unwrap(), 0);
            assert!(
                start_scan_missing(Arc::clone(&state), &games, "english", None)
                    .await
                    .unwrap()["running"]
                    .as_bool()
                    .unwrap()
            );
            assert!(
                start_refresh_steam_activities(Arc::clone(&state), &games, "english", None)
                    .await
                    .unwrap()["running"]
                    .as_bool()
                    .unwrap()
            );
            state.jobs.drain().await;
            for progress in [
                get_scan_progress(&state).await,
                get_activity_refresh_progress(&state).await,
            ] {
                assert_eq!(progress["running"], false);
                assert_eq!(progress["status"], "completed");
                assert_eq!(progress["total"], 0);
                assert_eq!(progress["completed"], 0);
                assert_eq!(progress["assigned"], 0);
                assert_eq!(progress["failed"], 0);
                assert_eq!(progress["current"], "");
                assert_eq!(progress["message"], "");
                assert_eq!(progress["error"], "");
            }
        }
        state.http.assert_drained();
        state.shutdown().await.unwrap();
    }

    #[tokio::test]
    async fn scan_uses_the_current_delisted_index_at_each_fallback() {
        let title = "Fresh Delisted";
        let app_id = 321;
        let fixtures = delisted_partial_fixtures(title, app_id, false);
        let (_directory, mut state) = test_state(fixtures).await;
        let gate = Arc::get_mut(&mut state).unwrap().http.gate_next_request();
        let target = Target {
            app_id: Number::from(1),
            title: title.into(),
            metadata: None,
        };
        let scanning = Arc::clone(&state);
        let task =
            tokio::spawn(async move { metadata_match(&scanning, &target, &mut false, "english", None).await });
        tokio::time::timeout(Duration::from_secs(2), gate.started.notified())
            .await
            .unwrap();
        set_delisted(&state, vec![json!([app_id, title])]).await;
        gate.resume.notify_one();

        let result = task.await.unwrap().unwrap();
        assert_eq!(result.metadata.unwrap()["steam_appid"], app_id);
        state.http.assert_drained();
        state.shutdown().await.unwrap();
    }
}
