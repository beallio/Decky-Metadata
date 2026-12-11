//! Issue 105: keep native Store gamepad input working while the plugin is loaded.
//!
//! Steam's Store page replaces the browser Gamepad API with its own message bridge and drops
//! the callbacks other code registered. A browser-level DevTools session installs a
//! document-start hook (`store_input.js`) that fans native callbacks back out. Target discovery
//! plus `Target.setAutoAttach` with flattened, paused-on-start targets keep the session across
//! future Store pages; it is torn down with the plugin so asynchronous Steam documents are never
//! left paused. The installed dispatcher is page-owned: teardown removes the future
//! document-start hook and resumes paused targets but never dismantles a running Store page.

use crate::{
    cef_bridge::{BridgeError, HandshakeBudgetIo, connect_websocket, discover_json},
    logging,
};
use futures_util::{SinkExt, StreamExt};
use reqwest::{Client, redirect::Policy};
use serde_json::{Value, json};
use std::{
    collections::{HashMap, HashSet},
    time::{Duration, Instant},
};
use tokio::sync::Mutex;
use tokio_tungstenite::{WebSocketStream, tungstenite::Message};
use tokio_util::sync::CancellationToken;

const VERSION_URL: &str = "http://127.0.0.1:8080/json/version";
const VERSION_TIMEOUT: Duration = Duration::from_secs(3);
const UPGRADE_TIMEOUT: Duration = Duration::from_secs(5);
const COMMAND_TIMEOUT: Duration = Duration::from_secs(2);
const CLEANUP_COMMAND_TIMEOUT: Duration = Duration::from_millis(120);
const CLEANUP_AUTOATTACH_TIMEOUT: Duration = Duration::from_millis(150);
const CLEANUP_BUDGET: Duration = Duration::from_millis(600);
const RECONNECT_DELAY: Duration = Duration::from_secs(2);
const STOP_TIMEOUT: Duration = Duration::from_secs(2);

/// The namespace contract with the payload: a document already owned by the dispatcher reports
/// `snapshot().nativeMaster === true`, so it is left alone and keeps its unsaved input.
const PRIME_CHECK: &str = include_str!("store_input_guard.js");

/// Owns the browser DevTools session. The frontend generates the owner token, so a stop from a
/// previous frontend instance cannot stop a newer one.
pub struct StoreInputWorkaround {
    discovery: Client,
    version_url: String,
    reconnect_delay: Duration,
    cancel: CancellationToken,
    active: Mutex<Option<Active>>,
}

struct Active {
    owner: String,
    cancel: CancellationToken,
    task: tokio::task::JoinHandle<()>,
}

impl Active {
    async fn stop(mut self) {
        self.cancel.cancel();
        if tokio::time::timeout(STOP_TIMEOUT, &mut self.task)
            .await
            .is_err()
        {
            // A worker that outlived its cancel deadline is stopped for real, so it cannot
            // continue after a newer owner installs its hook.
            self.task.abort();
            let _ = self.task.await;
        }
    }
}

impl StoreInputWorkaround {
    pub fn new(cancel: CancellationToken) -> Result<Self, String> {
        Self::with_settings(cancel, VERSION_URL, RECONNECT_DELAY)
    }

    fn with_settings(
        cancel: CancellationToken,
        version_url: &str,
        reconnect_delay: Duration,
    ) -> Result<Self, String> {
        let discovery = Client::builder()
            .no_proxy()
            .redirect(Policy::none())
            .build()
            .map_err(|error| error.to_string())?;
        Ok(Self {
            discovery,
            version_url: version_url.to_owned(),
            reconnect_delay,
            cancel,
            active: Mutex::new(None),
        })
    }

    #[cfg(test)]
    fn with_version_url(cancel: CancellationToken, version_url: String) -> Result<Self, String> {
        Self::with_settings(cancel, &version_url, Duration::from_millis(10))
    }

    #[cfg(test)]
    pub(crate) fn set_version_url(&mut self, version_url: impl Into<String>) {
        self.version_url = version_url.into();
        self.reconnect_delay = Duration::from_millis(10);
    }

    /// Takes ownership and starts a worker. Idempotent for the current owner; a different
    /// owner replaces the previous worker. `false` means this backend is already unloading.
    pub async fn enable(&self, owner: &str) -> bool {
        if self.cancel.is_cancelled() {
            return false;
        }
        let mut active = self.active.lock().await;
        if active
            .as_ref()
            .is_some_and(|current| current.owner == owner && !current.task.is_finished())
        {
            return true;
        }
        if let Some(previous) = active.take() {
            previous.stop().await;
        }
        if self.cancel.is_cancelled() {
            return false;
        }
        let cancel = self.cancel.child_token();
        let task = tokio::spawn(run_worker(
            self.discovery.clone(),
            self.version_url.clone(),
            self.reconnect_delay,
            cancel.clone(),
        ));
        *active = Some(Active {
            owner: owner.to_owned(),
            cancel,
            task,
        });
        logging::event(
            "store_input",
            "Store input compatibility enabled",
            Value::Null,
            log::Level::Info,
        );
        true
    }

    /// Stops only the matching owner. A stale owner returns false without touching the current
    /// worker.
    pub async fn disable(&self, owner: &str) -> bool {
        let mut active = self.active.lock().await;
        if !active
            .as_ref()
            .is_some_and(|current| current.owner == owner)
        {
            return false;
        }
        if let Some(current) = active.take() {
            current.stop().await;
        }
        logging::event(
            "store_input",
            "Store input compatibility disabled",
            Value::Null,
            log::Level::Info,
        );
        true
    }

    /// Backend unload: stop the worker, remove future document hooks, and resume paused targets.
    /// The running page keeps its dispatcher until the document navigates.
    pub async fn close(&self) {
        let active = self.active.lock().await.take();
        if let Some(active) = active {
            active.stop().await;
        }
    }
}

async fn run_worker(
    discovery: Client,
    version_url: String,
    reconnect_delay: Duration,
    cancel: CancellationToken,
) {
    let mut warned = false;
    loop {
        if cancel.is_cancelled() {
            return;
        }
        let connection = tokio::select! {
            biased;
            _ = cancel.cancelled() => return,
            result = open_browser(&discovery, &version_url) => result,
        };
        match connection {
            Ok(websocket) => {
                warned = false;
                logging::event(
                    "store_input",
                    "Store input compatibility connected to the Steam browser",
                    Value::Null,
                    log::Level::Info,
                );
                let result = match Browser::new(websocket).await {
                    Ok(browser) => browser.run(cancel.clone()).await,
                    Err(error) => Err(error),
                };
                if let Err(error) = result {
                    if !cancel.is_cancelled() {
                        log_unavailable(&error);
                    }
                }
            }
            Err(BridgeError::Cancelled) => return,
            Err(error) => {
                if !warned {
                    warned = true;
                    log_unavailable(&error);
                }
            }
        }
        if cancel.is_cancelled() {
            return;
        }
        tokio::select! {
            biased;
            _ = cancel.cancelled() => return,
            _ = tokio::time::sleep(reconnect_delay) => {}
        }
    }
}

async fn open_browser(
    discovery: &Client,
    version_url: &str,
) -> Result<WebSocketStream<HandshakeBudgetIo>, BridgeError> {
    let version = discover_json(discovery, version_url, VERSION_TIMEOUT).await?;
    let websocket_url = version
        .get("webSocketDebuggerUrl")
        .and_then(Value::as_str)
        .filter(|url| !url.is_empty())
        .ok_or_else(|| BridgeError::Failure("No browser DevTools WebSocket URL".into()))?;
    connect_websocket(websocket_url, UPGRADE_TIMEOUT).await
}

fn log_unavailable(error: &BridgeError) {
    let message = match error {
        BridgeError::Cancelled => "cancelled".to_owned(),
        BridgeError::Retryable(message) | BridgeError::Failure(message) => message.clone(),
    };
    logging::event(
        "store_input",
        "Store input compatibility waiting for the Steam browser",
        json!({"error":message}),
        log::Level::Warn,
    );
}

struct Browser {
    websocket: WebSocketStream<HandshakeBudgetIo>,
    next_id: u64,
    pending: HashMap<u64, Pending>,
    targets: HashMap<String, TargetJob>,
    primed: HashSet<String>,
    auto_attach_requested: bool,
}

enum PendingKind {
    Discover,
    Setup,
    Stage(String, Stage),
}

struct Pending {
    kind: PendingKind,
    deadline: Instant,
}

#[derive(Clone, Copy, PartialEq)]
enum Stage {
    Enable,
    AddScript,
    Resume,
    PrimeCheck,
    Detach,
    Done,
    Detached,
}

struct TargetJob {
    session: String,
    target_id: String,
    url: String,
    page: bool,
    paused_at_attach: bool,
    pipelined: bool,
    stage: Stage,
    hook: Option<String>,
    waiting: bool,
}

impl Browser {
    async fn new(websocket: WebSocketStream<HandshakeBudgetIo>) -> Result<Self, BridgeError> {
        let mut browser = Self {
            websocket,
            next_id: 1,
            pending: HashMap::new(),
            targets: HashMap::new(),
            primed: HashSet::new(),
            auto_attach_requested: false,
        };
        // Steam only auto-attaches future Store targets after target discovery is on.
        let discover = browser
            .send(
                "Target.setDiscoverTargets",
                json!({"discover":true}),
                None,
                COMMAND_TIMEOUT,
            )
            .await?;
        browser.track(discover, PendingKind::Discover);
        Ok(browser)
    }

    fn track(&mut self, id: u64, kind: PendingKind) {
        self.pending.insert(
            id,
            Pending {
                kind,
                deadline: Instant::now() + COMMAND_TIMEOUT,
            },
        );
    }

    /// Captures a successful document-start hook acknowledgement that was still queued when
    /// the worker stopped. The stage is not advanced and no follow-up command is issued.
    fn capture_late_hook(&mut self, id: u64, response: &Value) {
        let session = match self.pending.get(&id) {
            Some(Pending {
                kind: PendingKind::Stage(session, Stage::AddScript),
                ..
            }) => session.clone(),
            _ => return,
        };
        if cdp_error(response).is_some() {
            return;
        }
        let Some(identifier) = response
            .pointer("/result/identifier")
            .and_then(Value::as_str)
        else {
            return;
        };
        if let Some(job) = self.targets.get_mut(&session) {
            if job.hook.is_none() {
                job.hook = Some(identifier.to_owned());
            }
        }
        self.pending.remove(&id);
    }

    async fn run(mut self, cancel: CancellationToken) -> Result<(), BridgeError> {
        let result = self.read_loop(cancel).await;
        // Keep pending commands across cleanup: a pipelined hook ACK may still be queued and
        // carries the script identifier the removal loop needs. Cleanup only captures it; it
        // never advances a stage or schedules an ordinary command.
        self.cleanup().await;
        self.pending.clear();
        result
    }

    async fn read_loop(&mut self, cancel: CancellationToken) -> Result<(), BridgeError> {
        loop {
            let deadline = self.pending.values().map(|pending| pending.deadline).min();
            let message = match deadline {
                Some(deadline) if deadline <= Instant::now() => return Err(response_timeout()),
                Some(deadline) => tokio::select! {
                    biased;
                    _ = cancel.cancelled() => return Ok(()),
                    _ = tokio::time::sleep_until(tokio::time::Instant::from_std(deadline)) => {
                        return Err(response_timeout());
                    }
                    message = self.websocket.next() => message,
                },
                None => tokio::select! {
                    biased;
                    _ = cancel.cancelled() => return Ok(()),
                    message = self.websocket.next() => message,
                },
            };
            let text = match message {
                Some(Ok(Message::Text(text))) => text,
                Some(Ok(Message::Close(_))) | None => return Ok(()),
                Some(Ok(_)) => continue,
                Some(Err(error)) => return Err(BridgeError::Retryable(error.to_string())),
            };
            let Ok(response) = serde_json::from_str::<Value>(text.as_str()) else {
                continue;
            };
            if let Some(id) = response.get("id").and_then(Value::as_u64) {
                self.complete(id, &response).await?;
            } else if let Some(method) = response.get("method").and_then(Value::as_str) {
                self.event(method, response.get("params").unwrap_or(&Value::Null))
                    .await?;
            }
        }
    }

    async fn send(
        &mut self,
        method: &str,
        params: Value,
        session: Option<&str>,
        timeout: Duration,
    ) -> Result<u64, BridgeError> {
        let id = self.next_id;
        self.next_id += 1;
        let mut message = json!({"id":id,"method":method,"params":params});
        if let Some(session) = session {
            message["sessionId"] = json!(session);
        }
        tokio::time::timeout(
            timeout,
            self.websocket.send(Message::text(message.to_string())),
        )
        .await
        .map_err(|_| BridgeError::Retryable("DevTools command write timed out".into()))?
        .map_err(|error| BridgeError::Retryable(error.to_string()))?;
        Ok(id)
    }

    async fn complete(&mut self, id: u64, response: &Value) -> Result<(), BridgeError> {
        let Some(pending) = self.pending.remove(&id) else {
            return Ok(());
        };
        match pending.kind {
            PendingKind::Discover => {
                if let Some(error) = cdp_error(response) {
                    return Err(BridgeError::Failure(format!(
                        "Target.setDiscoverTargets failed: {error}"
                    )));
                }
                // Request auto-attach only after discovery succeeded, but record the request
                // before the write so cleanup knows it may have enabled target pausing.
                self.auto_attach_requested = true;
                let setup = self
                    .send(
                        "Target.setAutoAttach",
                        json!({"autoAttach":true,"waitForDebuggerOnStart":true,"flatten":true}),
                        None,
                        COMMAND_TIMEOUT,
                    )
                    .await?;
                self.track(setup, PendingKind::Setup);
            }
            PendingKind::Setup => {
                if let Some(error) = cdp_error(response) {
                    return Err(BridgeError::Failure(format!(
                        "Target.setAutoAttach failed: {error}"
                    )));
                }
            }
            PendingKind::Stage(session, stage) => {
                let Some(mut job) = self.targets.remove(&session) else {
                    return Ok(());
                };
                let outcome = if let Some(error) = cdp_error(response) {
                    self.fail(&mut job, stage, &error).await
                } else {
                    self.advance(&mut job, stage, response).await
                };
                if job.stage != Stage::Detached {
                    self.targets.insert(session, job);
                }
                outcome?;
            }
        }
        Ok(())
    }

    async fn event(&mut self, method: &str, params: &Value) -> Result<(), BridgeError> {
        match method {
            "Target.attachedToTarget" => self.attach(params).await,
            "Target.detachedFromTarget" => {
                if let Some(session) = params.get("sessionId").and_then(Value::as_str) {
                    self.targets.remove(session);
                    // A reply for a detached target can never arrive. Drop only that
                    // session's commands so its deadline cannot reset the whole browser.
                    self.pending.retain(|_, pending| {
                        !matches!(
                            &pending.kind,
                            PendingKind::Stage(owner, _) if owner.as_str() == session
                        )
                    });
                }
                Ok(())
            }
            _ => Ok(()),
        }
    }

    async fn attach(&mut self, params: &Value) -> Result<(), BridgeError> {
        let Some(session) = params.get("sessionId").and_then(Value::as_str) else {
            return Ok(());
        };
        let info = params.get("targetInfo").cloned().unwrap_or(Value::Null);
        let target_id = info
            .get("targetId")
            .and_then(Value::as_str)
            .unwrap_or(session)
            .to_owned();
        let kind = info.get("type").and_then(Value::as_str).unwrap_or("");
        let url = info
            .get("url")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_owned();
        let paused = params
            .get("waitingForDebugger")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        let mut job = TargetJob {
            session: session.to_owned(),
            target_id,
            url,
            // Future Store targets attach as an empty "other" and become a page after resume.
            page: kind == "page" || kind == "other",
            paused_at_attach: paused,
            pipelined: false,
            stage: Stage::Done,
            hook: None,
            waiting: true,
        };
        let result = if !job.page {
            self.resume(&mut job).await
        } else if job.paused_at_attach {
            // A paused candidate withholds command acknowledgements until it is resumed, so
            // write the whole install sequence before waiting for any reply.
            self.pipeline(&mut job).await
        } else {
            self.issue(&mut job, Stage::Enable, "Page.enable", json!({}))
                .await
        };
        // Tracked even when a write failed so cleanup can still resume it.
        self.targets.insert(job.session.clone(), job);
        result
    }

    /// Bounded writes for a paused page candidate: enable, install the document-start shim,
    /// then resume. The ACKs may arrive only after the resume, so none are awaited here.
    async fn pipeline(&mut self, job: &mut TargetJob) -> Result<(), BridgeError> {
        job.pipelined = true;
        let enable = self
            .send(
                "Page.enable",
                json!({}),
                Some(&job.session),
                COMMAND_TIMEOUT,
            )
            .await?;
        self.track(
            enable,
            PendingKind::Stage(job.session.clone(), Stage::Enable),
        );
        let add = self
            .send(
                "Page.addScriptToEvaluateOnNewDocument",
                json!({"source":include_str!("store_input.js")}),
                Some(&job.session),
                COMMAND_TIMEOUT,
            )
            .await?;
        self.track(
            add,
            PendingKind::Stage(job.session.clone(), Stage::AddScript),
        );
        let resume = self
            .send(
                "Runtime.runIfWaitingForDebugger",
                json!({}),
                Some(&job.session),
                COMMAND_TIMEOUT,
            )
            .await?;
        job.waiting = false;
        self.track(
            resume,
            PendingKind::Stage(job.session.clone(), Stage::Resume),
        );
        Ok(())
    }

    async fn issue(
        &mut self,
        job: &mut TargetJob,
        stage: Stage,
        method: &str,
        params: Value,
    ) -> Result<(), BridgeError> {
        let id = self
            .send(method, params, Some(&job.session), COMMAND_TIMEOUT)
            .await?;
        self.track(id, PendingKind::Stage(job.session.clone(), stage));
        Ok(())
    }

    async fn resume(&mut self, job: &mut TargetJob) -> Result<(), BridgeError> {
        let id = self
            .send(
                "Runtime.runIfWaitingForDebugger",
                json!({}),
                Some(&job.session),
                COMMAND_TIMEOUT,
            )
            .await?;
        job.waiting = false;
        self.track(id, PendingKind::Stage(job.session.clone(), Stage::Resume));
        Ok(())
    }

    async fn detach(&mut self, job: &mut TargetJob) -> Result<(), BridgeError> {
        // Target.detachFromTarget is a browser-level command; the session is a parameter.
        let id = self
            .send(
                "Target.detachFromTarget",
                json!({"sessionId":job.session}),
                None,
                COMMAND_TIMEOUT,
            )
            .await?;
        self.track(id, PendingKind::Stage(job.session.clone(), Stage::Detach));
        Ok(())
    }

    async fn advance(
        &mut self,
        job: &mut TargetJob,
        stage: Stage,
        response: &Value,
    ) -> Result<(), BridgeError> {
        match stage {
            Stage::Enable => {
                if job.pipelined {
                    // The hook and resume writes are already queued behind this ACK.
                    return Ok(());
                }
                self.issue(
                    job,
                    Stage::AddScript,
                    "Page.addScriptToEvaluateOnNewDocument",
                    json!({"source":include_str!("store_input.js")}),
                )
                .await
            }
            Stage::AddScript => {
                // Record the identifier even when the resume ACK overtook this one, so
                // cleanup can still remove the document-start script.
                job.hook = response
                    .pointer("/result/identifier")
                    .and_then(Value::as_str)
                    .map(str::to_owned);
                if job.pipelined {
                    return Ok(());
                }
                self.resume(job).await
            }
            Stage::Resume => self.after_resume(job).await,
            Stage::PrimeCheck => {
                let value = response.pointer("/result/result/value");
                let reload = value
                    .and_then(|value| value.get("reload"))
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                if reload {
                    // The guard reloaded the document in the same evaluation; never reissue it.
                    self.primed.insert(job.target_id.clone());
                    logging::event(
                        "store_input",
                        "Existing Store page reran once to activate input compatibility",
                        json!({"target_id":job.target_id}),
                        log::Level::Info,
                    );
                } else if value
                    .and_then(|value| value.get("dirty"))
                    .and_then(Value::as_bool)
                    .unwrap_or(false)
                {
                    logging::event(
                        "store_input",
                        "Existing Store page left loaded to preserve unsaved input",
                        json!({"target_id":job.target_id}),
                        log::Level::Info,
                    );
                }
                job.stage = Stage::Done;
                Ok(())
            }
            Stage::Detach => {
                job.stage = Stage::Detached;
                Ok(())
            }
            Stage::Done | Stage::Detached => Ok(()),
        }
    }

    /// A resume that errors on an already-running target is expected; either way the target is
    /// running now, so the priming decision still applies.
    async fn after_resume(&mut self, job: &mut TargetJob) -> Result<(), BridgeError> {
        if !job.page {
            return self.detach(job).await;
        }
        // A target that started paused already has the hook, and a target we already primed
        // must never reload again. Without a recorded hook there is nothing to activate.
        if job.hook.is_none()
            || job.paused_at_attach
            || !is_store_url(&job.url)
            || self.primed.contains(&job.target_id)
        {
            job.stage = Stage::Done;
            return Ok(());
        }
        self.issue(
            job,
            Stage::PrimeCheck,
            "Runtime.evaluate",
            json!({"expression":PRIME_CHECK,"returnByValue":true,"awaitPromise":false}),
        )
        .await
    }

    async fn fail(
        &mut self,
        job: &mut TargetJob,
        stage: Stage,
        error: &str,
    ) -> Result<(), BridgeError> {
        match stage {
            Stage::Enable | Stage::AddScript => {
                logging::event(
                    "store_input",
                    if job.pipelined {
                        "Store input hook command failed; the queued resume still runs"
                    } else {
                        "Store input hook could not be installed; the target was resumed without it"
                    },
                    json!({"target_id":job.target_id,"error":error}),
                    log::Level::Warn,
                );
                if job.pipelined {
                    // Runtime.runIfWaitingForDebugger was already written for the pipeline.
                    return Ok(());
                }
                self.resume(job).await
            }
            Stage::Resume => self.after_resume(job).await,
            Stage::Detach | Stage::PrimeCheck => {
                job.stage = Stage::Done;
                Ok(())
            }
            Stage::Done | Stage::Detached => Ok(()),
        }
    }

    /// Stops new target pauses, resumes waiting targets, and removes the document-start script
    /// so future documents start unpatched. Running pages keep their page-owned dispatcher and
    /// unsaved input. Every request is bounded so unloading cannot wait on a disconnected
    /// browser, and targets announced during the drain are resumed too.
    async fn cleanup(&mut self) {
        let deadline = Instant::now() + CLEANUP_BUDGET;
        // Stop pausing new targets first, keeping the sessions we already track. While this
        // acknowledgement is pending, cleanup_request can still capture a queued successful
        // document-start hook ACK into its target. Targets that attached before the
        // acknowledgement are resumed by cleanup_request as their events drain. Only then
        // resume and remove the future hook; finally disable auto-attach and discovery, then
        // detach. A silent browser must not consume the whole cleanup budget before known
        // resumes. Auto-attach is touched only after we successfully requested it, so a
        // discovery failure cannot accidentally enable it here.
        if self.auto_attach_requested {
            let settle = deadline.min(Instant::now() + CLEANUP_AUTOATTACH_TIMEOUT);
            let _ = self
                .cleanup_request(
                    "Target.setAutoAttach",
                    json!({"autoAttach":true,"waitForDebuggerOnStart":false,"flatten":true}),
                    None,
                    settle,
                )
                .await;
        }
        let jobs: Vec<TargetJob> = self.targets.drain().map(|(_, job)| job).collect();
        // Resume frames are written next and not awaited per target: every paused document must
        // get its frame even when a later cleanup request stalls.
        for job in &jobs {
            if job.page || job.waiting || job.paused_at_attach {
                let remaining = deadline.saturating_duration_since(Instant::now());
                if remaining.is_zero() {
                    break;
                }
                let _ = self
                    .send(
                        "Runtime.runIfWaitingForDebugger",
                        json!({}),
                        Some(&job.session),
                        remaining.min(CLEANUP_COMMAND_TIMEOUT),
                    )
                    .await;
            }
        }
        for job in &jobs {
            if let Some(hook) = &job.hook {
                let _ = self
                    .cleanup_request(
                        "Page.removeScriptToEvaluateOnNewDocument",
                        json!({"identifier":hook}),
                        Some(&job.session),
                        deadline,
                    )
                    .await;
            }
        }
        if self.auto_attach_requested {
            let _ = self
                .cleanup_request(
                    "Target.setAutoAttach",
                    json!({"autoAttach":false,"waitForDebuggerOnStart":false,"flatten":false}),
                    None,
                    deadline,
                )
                .await;
        }
        let _ = self
            .cleanup_request(
                "Target.setDiscoverTargets",
                json!({"discover":false}),
                None,
                deadline,
            )
            .await;
        for job in &jobs {
            let _ = self
                .cleanup_request(
                    "Target.detachFromTarget",
                    json!({"sessionId":job.session}),
                    None,
                    deadline,
                )
                .await;
        }
        let _ = tokio::time::timeout(Duration::from_millis(200), self.websocket.close(None)).await;
    }

    async fn cleanup_request(
        &mut self,
        method: &str,
        params: Value,
        session: Option<&str>,
        deadline: Instant,
    ) -> Option<Value> {
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            return None;
        }
        let id = self
            .send(
                method,
                params,
                session,
                remaining.min(CLEANUP_COMMAND_TIMEOUT),
            )
            .await
            .ok()?;
        loop {
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                return None;
            }
            let text = match tokio::time::timeout(remaining, self.websocket.next()).await {
                Ok(Some(Ok(Message::Text(text)))) => text,
                Ok(Some(Ok(_))) => continue,
                _ => return None,
            };
            let Ok(response) = serde_json::from_str::<Value>(text.as_str()) else {
                continue;
            };
            if response.get("method").and_then(Value::as_str) == Some("Target.attachedToTarget") {
                if let Some(session) = response
                    .pointer("/params/sessionId")
                    .and_then(Value::as_str)
                {
                    let remaining = deadline.saturating_duration_since(Instant::now());
                    if remaining.is_zero() {
                        return None;
                    }
                    let _ = self
                        .send(
                            "Runtime.runIfWaitingForDebugger",
                            json!({}),
                            Some(session),
                            remaining.min(CLEANUP_COMMAND_TIMEOUT),
                        )
                        .await;
                }
                continue;
            }
            let response_id = response.get("id").and_then(Value::as_u64);
            if response_id == Some(id) {
                return Some(response);
            }
            if let Some(response_id) = response_id {
                self.capture_late_hook(response_id, &response);
            }
        }
    }
}

fn response_timeout() -> BridgeError {
    BridgeError::Retryable("DevTools command response timed out".into())
}

fn cdp_error(response: &Value) -> Option<String> {
    let message = response
        .get("error")?
        .get("message")
        .and_then(Value::as_str)
        .unwrap_or("DevTools command failed");
    Some(message.chars().take(200).collect())
}

fn is_store_url(raw: &str) -> bool {
    let Ok(url) = reqwest::Url::parse(raw) else {
        return false;
    };
    url.scheme() == "https"
        && url.host_str() == Some("store.steampowered.com")
        && url.username().is_empty()
        && url.password().is_none()
        && url.port_or_known_default() == Some(443)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;
    use std::sync::{
        Arc, Mutex as StdMutex,
        atomic::{AtomicBool, AtomicUsize, Ordering},
    };
    use tokio::{
        io::{AsyncReadExt, AsyncWriteExt},
        net::TcpListener,
        sync::{broadcast, mpsc, oneshot},
    };

    #[derive(Clone, Copy, Default)]
    struct ConnectionState {
        discover: bool,
        auto_attach: bool,
    }

    struct FakeCdp {
        version_url: String,
        commands: mpsc::UnboundedReceiver<Value>,
        server: broadcast::Sender<Value>,
        connections: Arc<AtomicUsize>,
        states: Arc<StdMutex<HashMap<u64, ConnectionState>>>,
    }

    impl FakeCdp {
        /// Ignores commands from already-stopped connections.
        async fn next_on(&mut self, connection: u64) -> Option<Value> {
            self.next_on_for(connection, Duration::from_secs(2)).await
        }

        async fn next_on_for(&mut self, connection: u64, timeout: Duration) -> Option<Value> {
            loop {
                let command = tokio::time::timeout(timeout, self.commands.recv())
                    .await
                    .ok()??;
                if command.get("__conn").and_then(Value::as_u64) == Some(connection) {
                    return Some(command);
                }
            }
        }

        async fn expect_on(&mut self, connection: u64) -> Value {
            self.next_on(connection)
                .await
                .expect("expected CDP command")
        }

        fn send(&self, message: Value) {
            let _ = self.server.send(message);
        }

        fn reply(&self, command: &Value, result: Value) {
            if let Some(connection) = command.get("__conn").and_then(Value::as_u64) {
                let mut states = self.states.lock().unwrap();
                let state = states.entry(connection).or_default();
                match command.get("method").and_then(Value::as_str) {
                    Some("Target.setDiscoverTargets") => {
                        if let Some(discover) =
                            command.pointer("/params/discover").and_then(Value::as_bool)
                        {
                            state.discover = discover;
                        }
                    }
                    Some("Target.setAutoAttach") => {
                        if let Some(auto_attach) = command
                            .pointer("/params/autoAttach")
                            .and_then(Value::as_bool)
                        {
                            state.auto_attach = auto_attach;
                        }
                    }
                    _ => {}
                }
            }
            self.send(json!({"id":command["id"],"result":result}));
        }

        fn fail(&self, command: &Value, message: &str) {
            self.send(json!({"id":command["id"],"error":{"code":-32000,"message":message}}));
        }

        fn close(&self) {
            self.send(json!({"__close":true}));
        }
    }

    /// `/json/version` plus a browser WebSocket endpoint. Commands are tagged with the accepting
    /// connection so a test can ignore a replaced worker's cleanup traffic.
    async fn fake_cdp() -> FakeCdp {
        let websocket_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let websocket_address = websocket_listener.local_addr().unwrap();
        let version_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let version_address = version_listener.local_addr().unwrap();
        let (commands, command_rx) = mpsc::unbounded_channel();
        let (server, _) = broadcast::channel::<Value>(64);
        let connections = Arc::new(AtomicUsize::new(0));
        let accepted = Arc::clone(&connections);
        let events = server.clone();
        let states = Arc::new(StdMutex::new(HashMap::<u64, ConnectionState>::new()));
        let connection_states = Arc::clone(&states);
        tokio::spawn(async move {
            loop {
                let Ok((mut socket, _)) = version_listener.accept().await else {
                    return;
                };
                tokio::spawn(async move {
                    let mut request = Vec::new();
                    let mut chunk = [0; 1024];
                    loop {
                        let Ok(count) = socket.read(&mut chunk).await else {
                            return;
                        };
                        if count == 0 {
                            return;
                        }
                        request.extend_from_slice(&chunk[..count]);
                        if request.windows(4).any(|window| window == b"\r\n\r\n") {
                            break;
                        }
                    }
                    let body = json!({
                        "Browser":"Chrome/126",
                        "webSocketDebuggerUrl":format!("ws://{websocket_address}/devtools/browser/fixture")
                    })
                    .to_string();
                    let response = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                        body.len(),
                        body
                    );
                    let _ = socket.write_all(response.as_bytes()).await;
                });
            }
        });
        tokio::spawn(async move {
            loop {
                let Ok((stream, _)) = websocket_listener.accept().await else {
                    return;
                };
                let connection = (accepted.fetch_add(1, Ordering::SeqCst) + 1) as u64;
                connection_states
                    .lock()
                    .unwrap()
                    .insert(connection, ConnectionState::default());
                let commands = commands.clone();
                let mut events = events.subscribe();
                let states = Arc::clone(&connection_states);
                tokio::spawn(async move {
                    let Ok(mut websocket) = tokio_tungstenite::accept_async(stream).await else {
                        return;
                    };
                    loop {
                        tokio::select! {
                            message = websocket.next() => {
                                let Some(Ok(Message::Text(text))) = message else {
                                    break;
                                };
                                let Ok(mut command) = serde_json::from_str::<Value>(text.as_str()) else {
                                    continue;
                                };
                                command["__conn"] = json!(connection);
                                let _ = commands.send(command);
                            }
                            event = events.recv() => {
                                match event {
                                    Ok(value) if value.get("__close").is_some() => break,
                                    Ok(mut value) => {
                                        // A genuinely new target is announced by the browser only
                                        // when both discovery and auto-attach are on. Raw events
                                        // still model ones queued when unload began.
                                        if value.get("method").and_then(Value::as_str)
                                            == Some("Target.attachedToTarget")
                                            && value.get("__raw").is_none()
                                        {
                                            let enabled = states
                                                .lock()
                                                .unwrap()
                                                .get(&connection)
                                                .is_some_and(|state| state.discover && state.auto_attach);
                                            if !enabled {
                                                continue;
                                            }
                                        }
                                        if let Some(object) = value.as_object_mut() {
                                            object.remove("__raw");
                                        }
                                        if websocket.send(Message::text(value.to_string())).await.is_err() {
                                            break;
                                        }
                                    }
                                    Err(_) => break,
                                }
                            }
                        }
                    }
                });
            }
        });
        FakeCdp {
            version_url: format!("http://{version_address}/json/version"),
            commands: command_rx,
            server,
            connections,
            states,
        }
    }

    async fn setup(browser: &mut FakeCdp, connection: u64) {
        let discover = browser.expect_on(connection).await;
        assert_eq!(discover["method"], "Target.setDiscoverTargets");
        assert_eq!(discover["params"]["discover"], true);
        assert_eq!(discover["sessionId"], Value::Null);
        browser.reply(&discover, json!({}));

        let command = browser.expect_on(connection).await;
        assert_eq!(command["method"], "Target.setAutoAttach");
        assert_eq!(command["params"]["autoAttach"], true);
        assert_eq!(command["params"]["waitForDebuggerOnStart"], true);
        assert_eq!(command["params"]["flatten"], true);
        assert_eq!(command["sessionId"], Value::Null);
        browser.reply(&command, json!({}));
    }

    fn attached(session: &str, target: &str, kind: &str, url: &str, waiting: bool) -> Value {
        json!({
            "method":"Target.attachedToTarget",
            "params":{
                "sessionId":session,
                "targetInfo":{"targetId":target,"type":kind,"url":url},
                "waitingForDebugger":waiting
            }
        })
    }

    /// A target that was already queued when unload began; bypasses discovery gating.
    fn raw_attached(session: &str, target: &str, kind: &str, url: &str, waiting: bool) -> Value {
        let mut event = attached(session, target, kind, url, waiting);
        event["__raw"] = json!(true);
        event
    }

    /// Consumes the three writes of a paused page candidate before any acknowledgement, as a
    /// real paused target withholds them until the resume command is delivered.
    async fn paused_pipeline(
        browser: &mut FakeCdp,
        connection: u64,
        session: &str,
    ) -> (Value, Value, Value) {
        let enable = browser.expect_on(connection).await;
        assert_eq!(enable["method"], "Page.enable");
        assert_eq!(enable["sessionId"], session);
        let add = browser.expect_on(connection).await;
        assert_eq!(add["method"], "Page.addScriptToEvaluateOnNewDocument");
        assert_eq!(add["sessionId"], session);
        assert!(
            add["params"]["source"]
                .as_str()
                .unwrap()
                .contains("__deckyMetadataStoreInput"),
            "payload is installed as the document-start hook"
        );
        let resume = browser.expect_on(connection).await;
        assert_eq!(resume["method"], "Runtime.runIfWaitingForDebugger");
        assert_eq!(resume["sessionId"], session);
        (enable, add, resume)
    }

    /// Runs the mandated order for one page target and returns nothing farther than a resumed
    /// Store document (priming commands stay with the caller).
    async fn install_page(
        browser: &mut FakeCdp,
        connection: u64,
        session: &str,
        target: &str,
        url: &str,
        waiting: bool,
    ) {
        browser.send(attached(session, target, "page", url, waiting));
        if waiting {
            // The paused target withholds all acknowledgements until the resume command
            // arrives, so the three writes must be observed before any reply.
            let (enable, add, resume) = paused_pipeline(browser, connection, session).await;
            browser.reply(&enable, json!({}));
            browser.reply(&add, json!({"identifier":format!("hook-{session}")}));
            browser.reply(&resume, json!({}));
            return;
        }
        let enable = browser.expect_on(connection).await;
        assert_eq!(enable["method"], "Page.enable");
        assert_eq!(enable["sessionId"], session);
        browser.reply(&enable, json!({}));
        let add = browser.expect_on(connection).await;
        assert_eq!(add["method"], "Page.addScriptToEvaluateOnNewDocument");
        assert_eq!(add["sessionId"], session);
        assert!(
            add["params"]["source"]
                .as_str()
                .unwrap()
                .contains("__deckyMetadataStoreInput"),
            "payload is installed as the document-start hook"
        );
        browser.reply(&add, json!({"identifier":format!("hook-{session}")}));
        let resume = browser.expect_on(connection).await;
        assert_eq!(resume["method"], "Runtime.runIfWaitingForDebugger");
        assert_eq!(resume["sessionId"], session);
        browser.reply(&resume, json!({}));
    }

    fn test_service(browser: &FakeCdp) -> Arc<StoreInputWorkaround> {
        Arc::new(
            StoreInputWorkaround::with_version_url(
                CancellationToken::new(),
                browser.version_url.clone(),
            )
            .unwrap(),
        )
    }

    async fn assert_quiet(browser: &mut FakeCdp) {
        assert_quiet_for(browser, Duration::from_millis(120)).await;
    }

    async fn assert_quiet_for(browser: &mut FakeCdp, duration: Duration) {
        assert!(
            tokio::time::timeout(duration, browser.commands.recv())
                .await
                .is_err(),
            "unexpected DevTools command"
        );
    }

    async fn drive_disable(
        service: &Arc<StoreInputWorkaround>,
        owner: &str,
        browser: &mut FakeCdp,
        connection: u64,
        detaches: usize,
    ) -> bool {
        let stopping = tokio::spawn({
            let service = Arc::clone(service);
            let owner = owner.to_owned();
            async move { service.disable(&owner).await }
        });
        let mut seen = 0;
        while seen < detaches {
            let command = browser.expect_on(connection).await;
            if command["method"] == "Target.detachFromTarget" {
                seen += 1;
            }
            browser.reply(&command, json!({}));
        }
        stopping.await.unwrap()
    }

    #[tokio::test]
    async fn installs_hook_before_resume_and_removes_future_hooks_on_stop() {
        let mut browser = fake_cdp().await;
        let service = test_service(&browser);
        assert!(service.enable("owner-a").await);
        setup(&mut browser, 1).await;

        browser.send(attached(
            "s1",
            "t1",
            "page",
            "https://store.steampowered.com/",
            true,
        ));
        // The paused target withholds ACKs, so the worker writes enable, hook, and resume
        // back-to-back before anything is acknowledged.
        let (enable, add, resume) = paused_pipeline(&mut browser, 1, "s1").await;
        browser.reply(&enable, json!({}));
        browser.reply(&add, json!({"identifier":"hook-1"}));
        browser.reply(&resume, json!({}));
        // The hook ACK may still be queued; cleanup keeps pending commands long enough to
        // capture its identifier before the script-removal loop.
        let stopping = tokio::spawn({
            let service = Arc::clone(&service);
            async move { service.disable("owner-a").await }
        });
        let retain = browser.expect_on(1).await;
        assert_eq!(retain["method"], "Target.setAutoAttach");
        assert_eq!(retain["params"]["autoAttach"], true);
        assert_eq!(retain["params"]["waitForDebuggerOnStart"], false);
        browser.reply(&retain, json!({}));
        let cleanup_resume = browser.expect_on(1).await;
        assert_eq!(cleanup_resume["method"], "Runtime.runIfWaitingForDebugger");
        browser.reply(&cleanup_resume, json!({}));
        // The running page keeps its dispatcher; only the future document hook is removed.
        let remove = browser.expect_on(1).await;
        assert_eq!(remove["method"], "Page.removeScriptToEvaluateOnNewDocument");
        assert_eq!(remove["params"]["identifier"], "hook-1");
        browser.reply(&remove, json!({}));
        let autoattach = browser.expect_on(1).await;
        assert_eq!(autoattach["method"], "Target.setAutoAttach");
        assert_eq!(autoattach["params"]["autoAttach"], false);
        browser.reply(&autoattach, json!({}));
        let discover = browser.expect_on(1).await;
        assert_eq!(discover["method"], "Target.setDiscoverTargets");
        assert_eq!(discover["params"]["discover"], false);
        browser.reply(&discover, json!({}));
        let detach = browser.expect_on(1).await;
        assert_eq!(detach["method"], "Target.detachFromTarget");
        browser.reply(&detach, json!({}));
        assert!(stopping.await.unwrap());
    }

    #[tokio::test]
    async fn discovery_error_reconnects_without_enabling_auto_attach() {
        let mut browser = fake_cdp().await;
        let service = test_service(&browser);
        assert!(service.enable("owner-a").await);
        let discover = browser.expect_on(1).await;
        assert_eq!(discover["method"], "Target.setDiscoverTargets");
        assert_eq!(discover["params"]["discover"], true);
        browser.fail(&discover, "discovery unsupported");
        // Cleanup must not enable target pausing; its first command is discovery off.
        let cleanup = browser.expect_on(1).await;
        assert_eq!(cleanup["method"], "Target.setDiscoverTargets");
        assert_eq!(cleanup["params"]["discover"], false);
        browser.reply(&cleanup, json!({}));
        // A reconnect starts from discovery again.
        setup(&mut browser, 2).await;
        service.close().await;
    }

    #[tokio::test]
    async fn discovery_silence_reconnects_without_enabling_auto_attach() {
        let mut browser = fake_cdp().await;
        let service = test_service(&browser);
        assert!(service.enable("owner-a").await);
        let discover = browser.expect_on(1).await;
        assert_eq!(discover["method"], "Target.setDiscoverTargets");
        assert_eq!(discover["params"]["discover"], true);
        // Leave the discovery command unanswered; its deadline bounds the connection.
        let cleanup = browser
            .next_on_for(1, COMMAND_TIMEOUT + Duration::from_secs(2))
            .await
            .expect("the discovery deadline must expire");
        assert_eq!(cleanup["method"], "Target.setDiscoverTargets");
        assert_eq!(cleanup["params"]["discover"], false);
        browser.reply(&cleanup, json!({}));
        setup(&mut browser, 2).await;
        service.close().await;
    }

    #[tokio::test]
    async fn discovery_cancel_does_not_enable_auto_attach() {
        let mut browser = fake_cdp().await;
        let service = test_service(&browser);
        assert!(service.enable("owner-a").await);
        let discover = browser.expect_on(1).await;
        assert_eq!(discover["method"], "Target.setDiscoverTargets");
        let stopping = tokio::spawn({
            let service = Arc::clone(&service);
            async move { service.disable("owner-a").await }
        });
        let cleanup = browser.expect_on(1).await;
        assert_eq!(cleanup["method"], "Target.setDiscoverTargets");
        assert_eq!(cleanup["params"]["discover"], false);
        browser.reply(&cleanup, json!({}));
        assert!(stopping.await.unwrap());
        assert_quiet(&mut browser).await;
    }

    #[tokio::test]
    async fn failed_hook_command_still_resumes_the_paused_target() {
        let mut browser = fake_cdp().await;
        let service = test_service(&browser);
        assert!(service.enable("owner-a").await);
        setup(&mut browser, 1).await;

        browser.send(attached("s1", "t1", "page", "about:blank", true));
        let (enable, add, resume) = paused_pipeline(&mut browser, 1, "s1").await;
        browser.fail(&enable, "Page domain unavailable");
        browser.reply(&add, json!({"identifier":"hook-1"}));
        browser.reply(&resume, json!({}));
        // The hook ACK may still be queued; cleanup captures it before script removal, and a
        // duplicate normal resume from the failed enable would appear before cleanup starts.
        let stopping = tokio::spawn({
            let service = Arc::clone(&service);
            async move { service.disable("owner-a").await }
        });
        let retain = browser.expect_on(1).await;
        assert_eq!(retain["method"], "Target.setAutoAttach");
        browser.reply(&retain, json!({}));
        let cleanup_resume = browser.expect_on(1).await;
        assert_eq!(cleanup_resume["method"], "Runtime.runIfWaitingForDebugger");
        browser.reply(&cleanup_resume, json!({}));
        let remove = browser.expect_on(1).await;
        assert_eq!(remove["method"], "Page.removeScriptToEvaluateOnNewDocument");
        assert_eq!(remove["params"]["identifier"], "hook-1");
        browser.reply(&remove, json!({}));
        let autoattach = browser.expect_on(1).await;
        assert_eq!(autoattach["method"], "Target.setAutoAttach");
        browser.reply(&autoattach, json!({}));
        let discover = browser.expect_on(1).await;
        assert_eq!(discover["method"], "Target.setDiscoverTargets");
        browser.reply(&discover, json!({}));
        let detach = browser.expect_on(1).await;
        assert_eq!(detach["method"], "Target.detachFromTarget");
        browser.reply(&detach, json!({}));
        assert!(stopping.await.unwrap());
    }

    #[tokio::test]
    async fn cancel_while_a_hook_command_is_in_flight_still_resumes_the_target() {
        let mut browser = fake_cdp().await;
        let service = test_service(&browser);
        assert!(service.enable("owner-a").await);
        setup(&mut browser, 1).await;
        browser.send(attached("s1", "t1", "page", "about:blank", true));
        // Consume the full pipeline without acknowledging it, then unload the plugin.
        let _ = paused_pipeline(&mut browser, 1, "s1").await;
        let stopping = tokio::spawn({
            let service = Arc::clone(&service);
            async move { service.disable("owner-a").await }
        });
        let retain = browser.expect_on(1).await;
        assert_eq!(retain["method"], "Target.setAutoAttach");
        assert_eq!(retain["params"]["autoAttach"], true);
        assert_eq!(retain["params"]["waitForDebuggerOnStart"], false);
        browser.reply(&retain, json!({}));
        let resume = browser.expect_on(1).await;
        assert_eq!(resume["method"], "Runtime.runIfWaitingForDebugger");
        browser.reply(&resume, json!({}));
        let autoattach = browser.expect_on(1).await;
        assert_eq!(autoattach["method"], "Target.setAutoAttach");
        browser.reply(&autoattach, json!({}));
        let discover = browser.expect_on(1).await;
        assert_eq!(discover["method"], "Target.setDiscoverTargets");
        browser.reply(&discover, json!({}));
        let detach = browser.expect_on(1).await;
        assert_eq!(detach["method"], "Target.detachFromTarget");
        browser.reply(&detach, json!({}));
        assert!(stopping.await.unwrap());
    }

    #[tokio::test]
    async fn future_other_target_gets_the_hook_before_resume() {
        let mut browser = fake_cdp().await;
        let service = test_service(&browser);
        assert!(service.enable("owner-a").await);
        setup(&mut browser, 1).await;
        // A genuinely new Store target attaches with an empty URL and type "other".
        browser.send(attached("s1", "t1", "other", "", true));
        let (enable, add, resume) = paused_pipeline(&mut browser, 1, "s1").await;
        assert_eq!(add["method"], "Page.addScriptToEvaluateOnNewDocument");
        // No acknowledgement was delivered before the resume write. Deliver them now.
        browser.reply(&enable, json!({}));
        browser.reply(&add, json!({"identifier":"hook-other"}));
        browser.reply(&resume, json!({}));
        // The hook ACK may still be queued; cleanup captures it before script removal.
        let stopping = tokio::spawn({
            let service = Arc::clone(&service);
            async move { service.disable("owner-a").await }
        });
        let retain = browser.expect_on(1).await;
        assert_eq!(retain["method"], "Target.setAutoAttach");
        browser.reply(&retain, json!({}));
        let cleanup_resume = browser.expect_on(1).await;
        assert_eq!(cleanup_resume["method"], "Runtime.runIfWaitingForDebugger");
        browser.reply(&cleanup_resume, json!({}));
        let remove = browser.expect_on(1).await;
        assert_eq!(remove["method"], "Page.removeScriptToEvaluateOnNewDocument");
        assert_eq!(remove["params"]["identifier"], "hook-other");
        browser.reply(&remove, json!({}));
        let autoattach = browser.expect_on(1).await;
        assert_eq!(autoattach["method"], "Target.setAutoAttach");
        browser.reply(&autoattach, json!({}));
        let discover = browser.expect_on(1).await;
        assert_eq!(discover["method"], "Target.setDiscoverTargets");
        browser.reply(&discover, json!({}));
        let detach = browser.expect_on(1).await;
        assert_eq!(detach["method"], "Target.detachFromTarget");
        browser.reply(&detach, json!({}));
        assert!(stopping.await.unwrap());
    }

    #[tokio::test]
    async fn resume_ack_before_hook_ack_still_removes_the_identifier() {
        let mut browser = fake_cdp().await;
        let service = test_service(&browser);
        assert!(service.enable("owner-a").await);
        setup(&mut browser, 1).await;
        browser.send(attached("s1", "t1", "other", "", true));
        let (enable, add, resume) = paused_pipeline(&mut browser, 1, "s1").await;
        // The resume acknowledgement overtakes enable and hook.
        browser.reply(&resume, json!({}));
        browser.reply(&enable, json!({}));
        browser.reply(&add, json!({"identifier":"hook-other"}));
        // The hook ACK may still be queued; cleanup captures it before script removal.
        let stopping = tokio::spawn({
            let service = Arc::clone(&service);
            async move { service.disable("owner-a").await }
        });
        let retain = browser.expect_on(1).await;
        assert_eq!(retain["method"], "Target.setAutoAttach");
        browser.reply(&retain, json!({}));
        let cleanup_resume = browser.expect_on(1).await;
        assert_eq!(cleanup_resume["method"], "Runtime.runIfWaitingForDebugger");
        browser.reply(&cleanup_resume, json!({}));
        let remove = browser.expect_on(1).await;
        assert_eq!(remove["method"], "Page.removeScriptToEvaluateOnNewDocument");
        assert_eq!(remove["params"]["identifier"], "hook-other");
        browser.reply(&remove, json!({}));
        let autoattach = browser.expect_on(1).await;
        assert_eq!(autoattach["method"], "Target.setAutoAttach");
        browser.reply(&autoattach, json!({}));
        let discover = browser.expect_on(1).await;
        assert_eq!(discover["method"], "Target.setDiscoverTargets");
        browser.reply(&discover, json!({}));
        let detach = browser.expect_on(1).await;
        assert_eq!(detach["method"], "Target.detachFromTarget");
        browser.reply(&detach, json!({}));
        assert!(stopping.await.unwrap());
    }

    #[tokio::test]
    async fn resume_ack_does_not_clear_other_pending_deadlines() {
        let mut browser = fake_cdp().await;
        let service = test_service(&browser);
        assert!(service.enable("owner-a").await);
        setup(&mut browser, 1).await;
        browser.send(attached("s1", "t1", "other", "", true));
        let (_enable, _add, resume) = paused_pipeline(&mut browser, 1, "s1").await;
        browser.reply(&resume, json!({}));
        // The enable and hook commands are still unanswered; their deadlines must survive
        // the resume acknowledgement and clean the connection up.
        let retain = browser
            .next_on_for(1, COMMAND_TIMEOUT + Duration::from_secs(2))
            .await
            .expect("each pipelined command keeps its own deadline");
        assert_eq!(retain["method"], "Target.setAutoAttach");
        assert_eq!(retain["params"]["waitForDebuggerOnStart"], false);
        browser.reply(&retain, json!({}));
        let mut detaches = 0;
        while detaches < 1 {
            let command = browser.expect_on(1).await;
            if command["method"] == "Target.detachFromTarget" {
                detaches += 1;
            }
            browser.reply(&command, json!({}));
        }
        service.close().await;
    }

    #[tokio::test]
    async fn other_page_enable_error_does_not_queue_a_duplicate_resume() {
        let mut browser = fake_cdp().await;
        let service = test_service(&browser);
        assert!(service.enable("owner-a").await);
        setup(&mut browser, 1).await;
        browser.send(attached("s1", "t1", "other", "", true));
        let (enable, add, resume) = paused_pipeline(&mut browser, 1, "s1").await;
        browser.fail(&enable, "Page domain unavailable");
        browser.reply(&add, json!({"identifier":"hook-other"}));
        browser.reply(&resume, json!({}));
        // A duplicate normal resume would appear before the first cleanup command below.
        // The hook ACK may also still be queued; cleanup captures it before script removal.

        let stopping = tokio::spawn({
            let service = Arc::clone(&service);
            async move { service.disable("owner-a").await }
        });
        let retain = browser.expect_on(1).await;
        assert_eq!(retain["method"], "Target.setAutoAttach");
        browser.reply(&retain, json!({}));
        let cleanup_resume = browser.expect_on(1).await;
        assert_eq!(cleanup_resume["method"], "Runtime.runIfWaitingForDebugger");
        browser.reply(&cleanup_resume, json!({}));
        let remove = browser.expect_on(1).await;
        assert_eq!(remove["method"], "Page.removeScriptToEvaluateOnNewDocument");
        assert_eq!(remove["params"]["identifier"], "hook-other");
        browser.reply(&remove, json!({}));
        let autoattach = browser.expect_on(1).await;
        assert_eq!(autoattach["method"], "Target.setAutoAttach");
        browser.reply(&autoattach, json!({}));
        let discover = browser.expect_on(1).await;
        assert_eq!(discover["method"], "Target.setDiscoverTargets");
        browser.reply(&discover, json!({}));
        let detach = browser.expect_on(1).await;
        assert_eq!(detach["method"], "Target.detachFromTarget");
        browser.reply(&detach, json!({}));
        assert!(stopping.await.unwrap());
    }

    #[tokio::test]
    async fn target_arriving_during_cleanup_is_resumed() {
        let mut browser = fake_cdp().await;
        let service = test_service(&browser);
        assert!(service.enable("owner-a").await);
        setup(&mut browser, 1).await;
        // A known page target is still paused with its pipeline unanswered.
        browser.send(attached("s1", "t1", "page", "about:blank", true));
        let _ = paused_pipeline(&mut browser, 1, "s1").await;

        let stopping = tokio::spawn({
            let service = Arc::clone(&service);
            async move { service.disable("owner-a").await }
        });
        let retain = browser.expect_on(1).await;
        assert_eq!(retain["method"], "Target.setAutoAttach");
        assert_eq!(retain["params"]["autoAttach"], true);
        assert_eq!(retain["params"]["waitForDebuggerOnStart"], false);
        // This target was queued just as the unload began; the drain must resume it too.
        browser.send(raw_attached("s2", "t2", "page", "about:blank", true));
        browser.reply(&retain, json!({}));
        let new_resume = browser.expect_on(1).await;
        assert_eq!(new_resume["method"], "Runtime.runIfWaitingForDebugger");
        assert_eq!(new_resume["sessionId"], "s2");
        browser.reply(&new_resume, json!({}));
        let known_resume = browser.expect_on(1).await;
        assert_eq!(known_resume["method"], "Runtime.runIfWaitingForDebugger");
        assert_eq!(known_resume["sessionId"], "s1");
        browser.reply(&known_resume, json!({}));
        let autoattach = browser.expect_on(1).await;
        assert_eq!(autoattach["method"], "Target.setAutoAttach");
        assert_eq!(autoattach["params"]["autoAttach"], false);
        browser.reply(&autoattach, json!({}));
        let discover = browser.expect_on(1).await;
        assert_eq!(discover["method"], "Target.setDiscoverTargets");
        assert_eq!(discover["params"]["discover"], false);
        browser.reply(&discover, json!({}));
        let detach = browser.expect_on(1).await;
        assert_eq!(detach["method"], "Target.detachFromTarget");
        assert_eq!(detach["params"]["sessionId"], "s1");
        browser.reply(&detach, json!({}));
        assert!(stopping.await.unwrap());
    }

    #[tokio::test]
    async fn existing_store_page_reloads_once_inside_the_guard_and_never_loops() {
        let mut browser = fake_cdp().await;
        let service = test_service(&browser);
        assert!(service.enable("owner-a").await);
        setup(&mut browser, 1).await;
        install_page(
            &mut browser,
            1,
            "s1",
            "t1",
            "https://store.steampowered.com/app/570",
            false,
        )
        .await;
        let check = browser.expect_on(1).await;
        assert_eq!(check["method"], "Runtime.evaluate");
        // The guard reloaded the clean page in this evaluation; no backend follow-up is allowed.
        browser.reply(
            &check,
            json!({"result":{"type":"object","value":{"applied":false,"dirty":false,"store":true,"reload":true}}}),
        );
        assert_quiet(&mut browser).await;

        // The same target reattached with a new session is not primed a second time.
        install_page(
            &mut browser,
            1,
            "s2",
            "t1",
            "https://store.steampowered.com/app/570",
            false,
        )
        .await;
        assert_quiet(&mut browser).await;
        assert!(drive_disable(&service, "owner-a", &mut browser, 1, 2).await);
    }

    #[tokio::test]
    async fn clean_prime_permission_never_triggers_a_backend_reload() {
        let mut browser = fake_cdp().await;
        let service = test_service(&browser);
        assert!(service.enable("owner-a").await);
        setup(&mut browser, 1).await;
        install_page(
            &mut browser,
            1,
            "s1",
            "t1",
            "https://store.steampowered.com/app/570",
            false,
        )
        .await;
        let check = browser.expect_on(1).await;
        assert_eq!(check["method"], "Runtime.evaluate");
        // A clean decision that did not reload in-page is still not permission for the
        // backend to send Page.reload afterwards.
        browser.reply(
            &check,
            json!({"result":{"type":"object","value":{"applied":false,"dirty":false,"store":true,"reload":false}}}),
        );
        assert_quiet(&mut browser).await;
        assert!(drive_disable(&service, "owner-a", &mut browser, 1, 1).await);
        assert_eq!(browser.connections.load(Ordering::SeqCst), 1);
    }

    #[tokio::test]
    async fn dirty_or_already_applied_store_pages_are_not_reloaded() {
        let mut browser = fake_cdp().await;
        let service = test_service(&browser);
        assert!(service.enable("owner-a").await);
        setup(&mut browser, 1).await;
        install_page(
            &mut browser,
            1,
            "s1",
            "t1",
            "https://store.steampowered.com/app/570",
            false,
        )
        .await;
        let dirty = browser.expect_on(1).await;
        assert_eq!(dirty["method"], "Runtime.evaluate");
        browser.reply(
            &dirty,
            json!({"result":{"type":"object","value":{"applied":false,"dirty":true,"store":true,"reload":false}}}),
        );
        assert_quiet(&mut browser).await;

        install_page(
            &mut browser,
            1,
            "s2",
            "t2",
            "https://store.steampowered.com/app/730",
            false,
        )
        .await;
        let applied = browser.expect_on(1).await;
        assert_eq!(applied["method"], "Runtime.evaluate");
        browser.reply(
            &applied,
            json!({"result":{"type":"object","value":{"applied":true,"dirty":false,"store":true,"reload":false}}}),
        );
        assert_quiet(&mut browser).await;
        assert!(drive_disable(&service, "owner-a", &mut browser, 1, 2).await);
    }

    #[tokio::test]
    async fn non_page_targets_resume_and_detach_without_the_page_hook() {
        let mut browser = fake_cdp().await;
        let service = test_service(&browser);
        assert!(service.enable("owner-a").await);
        setup(&mut browser, 1).await;
        browser.send(attached(
            "w1",
            "w1",
            "worker",
            "https://store.steampowered.com/",
            true,
        ));
        let resume = browser.expect_on(1).await;
        assert_eq!(resume["method"], "Runtime.runIfWaitingForDebugger");
        browser.reply(&resume, json!({}));
        let detach = browser.expect_on(1).await;
        assert_eq!(detach["method"], "Target.detachFromTarget");
        assert_eq!(detach["params"]["sessionId"], "w1");
        browser.reply(&detach, json!({}));
        assert_quiet(&mut browser).await;

        let stopping = tokio::spawn({
            let service = Arc::clone(&service);
            async move { service.disable("owner-a").await }
        });
        let retain = browser.expect_on(1).await;
        assert_eq!(retain["method"], "Target.setAutoAttach");
        assert_eq!(retain["params"]["autoAttach"], true);
        assert_eq!(retain["params"]["waitForDebuggerOnStart"], false);
        browser.reply(&retain, json!({}));
        let autoattach = browser.expect_on(1).await;
        assert_eq!(autoattach["method"], "Target.setAutoAttach");
        assert_eq!(autoattach["params"]["autoAttach"], false);
        browser.reply(&autoattach, json!({}));
        let discover = browser.expect_on(1).await;
        assert_eq!(discover["method"], "Target.setDiscoverTargets");
        assert_eq!(discover["params"]["discover"], false);
        browser.reply(&discover, json!({}));
        assert!(stopping.await.unwrap());
    }

    #[tokio::test]
    async fn stale_owner_and_repeated_commands_follow_the_current_owner() {
        let mut browser = fake_cdp().await;
        let service = test_service(&browser);
        assert!(service.enable("owner-a").await);
        setup(&mut browser, 1).await;
        // Repeated enable for the same owner is a no-op on the live connection.
        assert!(service.enable("owner-a").await);
        assert_eq!(browser.connections.load(Ordering::SeqCst), 1);
        assert_quiet(&mut browser).await;

        let switching = tokio::spawn({
            let service = Arc::clone(&service);
            async move { service.enable("owner-b").await }
        });
        let old_retain = browser.expect_on(1).await;
        assert_eq!(old_retain["method"], "Target.setAutoAttach");
        assert_eq!(old_retain["params"]["autoAttach"], true);
        assert_eq!(old_retain["params"]["waitForDebuggerOnStart"], false);
        browser.reply(&old_retain, json!({}));
        let old_autoattach = browser.expect_on(1).await;
        assert_eq!(old_autoattach["method"], "Target.setAutoAttach");
        assert_eq!(old_autoattach["params"]["autoAttach"], false);
        browser.reply(&old_autoattach, json!({}));
        let old_discover = browser.expect_on(1).await;
        assert_eq!(old_discover["method"], "Target.setDiscoverTargets");
        assert_eq!(old_discover["params"]["discover"], false);
        browser.reply(&old_discover, json!({}));
        setup(&mut browser, 2).await;
        assert!(switching.await.unwrap());
        assert_eq!(browser.connections.load(Ordering::SeqCst), 2);

        // A stop from the replaced owner must not touch the current worker.
        assert!(!service.disable("owner-a").await);
        assert_quiet(&mut browser).await;
        let stopping = tokio::spawn({
            let service = Arc::clone(&service);
            async move { service.disable("owner-b").await }
        });
        let retain = browser.expect_on(2).await;
        assert_eq!(retain["method"], "Target.setAutoAttach");
        assert_eq!(retain["params"]["autoAttach"], true);
        assert_eq!(retain["params"]["waitForDebuggerOnStart"], false);
        browser.reply(&retain, json!({}));
        let autoattach = browser.expect_on(2).await;
        assert_eq!(autoattach["method"], "Target.setAutoAttach");
        assert_eq!(autoattach["params"]["autoAttach"], false);
        browser.reply(&autoattach, json!({}));
        let discover = browser.expect_on(2).await;
        assert_eq!(discover["method"], "Target.setDiscoverTargets");
        assert_eq!(discover["params"]["discover"], false);
        browser.reply(&discover, json!({}));
        assert!(stopping.await.unwrap());
        assert!(!service.disable("owner-b").await);
    }

    #[tokio::test]
    async fn unanswered_command_expires_resumes_and_reconnects() {
        let mut browser = fake_cdp().await;
        let service = test_service(&browser);
        assert!(service.enable("owner-a").await);
        setup(&mut browser, 1).await;
        browser.send(attached("s1", "t1", "page", "about:blank", true));
        // Consume all three writes without acknowledging any of them.
        let _ = paused_pipeline(&mut browser, 1, "s1").await;
        // Keep unrelated traffic flowing; the unanswered command must still hit its deadline.
        let noise = tokio::spawn({
            let server = browser.server.clone();
            async move {
                for _ in 0..60 {
                    let _ = server.send(json!({"method":"Runtime.consoleAPICalled","params":{}}));
                    let _ = server.send(json!({"id":999999,"result":{}}));
                    tokio::time::sleep(Duration::from_millis(50)).await;
                }
            }
        });
        let started = Instant::now();
        let retain = browser
            .next_on_for(1, Duration::from_secs(5))
            .await
            .expect("cleanup must run after the response deadline");
        assert_eq!(retain["method"], "Target.setAutoAttach");
        assert_eq!(retain["params"]["waitForDebuggerOnStart"], false);
        browser.reply(&retain, json!({}));
        let resume = browser
            .next_on_for(1, Duration::from_secs(2))
            .await
            .expect("a paused page must be resumed before cleanup gives up");
        assert_eq!(resume["method"], "Runtime.runIfWaitingForDebugger");
        assert_eq!(resume["sessionId"], "s1");
        browser.reply(&resume, json!({}));
        let autoattach = browser.expect_on(1).await;
        assert_eq!(autoattach["method"], "Target.setAutoAttach");
        assert_eq!(autoattach["params"]["autoAttach"], false);
        browser.reply(&autoattach, json!({}));
        let discover = browser.expect_on(1).await;
        assert_eq!(discover["method"], "Target.setDiscoverTargets");
        assert_eq!(discover["params"]["discover"], false);
        browser.reply(&discover, json!({}));
        let detach = browser.expect_on(1).await;
        assert_eq!(detach["method"], "Target.detachFromTarget");
        browser.reply(&detach, json!({}));
        assert!(started.elapsed() < Duration::from_secs(6));
        noise.abort();

        // The worker reconnects and can install the hook again.
        setup(&mut browser, 2).await;
        install_page(&mut browser, 2, "s2", "t2", "about:blank", true).await;
        assert!(drive_disable(&service, "owner-a", &mut browser, 2, 1).await);
        assert_eq!(browser.connections.load(Ordering::SeqCst), 2);
    }

    #[tokio::test]
    async fn detached_target_deadline_does_not_reset_the_browser() {
        let mut browser = fake_cdp().await;
        let service = test_service(&browser);
        assert!(service.enable("owner-a").await);
        setup(&mut browser, 1).await;
        // A running Store page starts a priming evaluation.
        install_page(
            &mut browser,
            1,
            "s1",
            "t1",
            "https://store.steampowered.com/app/570",
            false,
        )
        .await;
        let check = browser.expect_on(1).await;
        assert_eq!(check["method"], "Runtime.evaluate");
        // Another Store page is already hooked and must survive the first target's loss.
        install_page(
            &mut browser,
            1,
            "s2",
            "t2",
            "https://store.steampowered.com/app/730",
            true,
        )
        .await;
        // The priming target goes away before its evaluation answers.
        browser.send(json!({"method":"Target.detachedFromTarget","params":{"sessionId":"s1"}}));
        // Past the detached command's deadline the browser stays connected with s2 hooked.
        assert_quiet_for(&mut browser, COMMAND_TIMEOUT + Duration::from_millis(300)).await;
        assert_eq!(browser.connections.load(Ordering::SeqCst), 1);

        // A stalled command on another session still expires and cleans up the browser.
        browser.send(attached("s3", "t3", "page", "about:blank", true));
        let _ = paused_pipeline(&mut browser, 1, "s3").await;
        let retain = browser
            .next_on_for(1, Duration::from_secs(5))
            .await
            .expect("an unrelated session's deadline must still expire");
        assert_eq!(retain["method"], "Target.setAutoAttach");
        assert_eq!(retain["params"]["waitForDebuggerOnStart"], false);
        browser.reply(&retain, json!({}));
        let mut detaches = 0;
        while detaches < 2 {
            let command = browser.expect_on(1).await;
            if command["method"] == "Target.detachFromTarget" {
                detaches += 1;
            }
            browser.reply(&command, json!({}));
        }
        service.close().await;
    }

    #[tokio::test]
    async fn owner_switch_waits_for_a_stalled_worker_to_resume_its_target() {
        let mut browser = fake_cdp().await;
        let service = test_service(&browser);
        assert!(service.enable("owner-a").await);
        setup(&mut browser, 1).await;
        // The old worker's page pipeline never gets an acknowledgement.
        browser.send(attached("s1", "t1", "page", "about:blank", true));
        let _ = paused_pipeline(&mut browser, 1, "s1").await;

        let switching = tokio::spawn({
            let service = Arc::clone(&service);
            async move { service.enable("owner-b").await }
        });
        let retain = browser.expect_on(1).await;
        assert_eq!(retain["method"], "Target.setAutoAttach");
        assert_eq!(retain["params"]["waitForDebuggerOnStart"], false);
        browser.reply(&retain, json!({}));
        let resume = browser.expect_on(1).await;
        assert_eq!(resume["method"], "Runtime.runIfWaitingForDebugger");
        assert_eq!(resume["sessionId"], "s1");
        browser.reply(&resume, json!({}));
        let autoattach = browser.expect_on(1).await;
        assert_eq!(autoattach["method"], "Target.setAutoAttach");
        assert_eq!(autoattach["params"]["autoAttach"], false);
        browser.reply(&autoattach, json!({}));
        let discover = browser.expect_on(1).await;
        assert_eq!(discover["method"], "Target.setDiscoverTargets");
        assert_eq!(discover["params"]["discover"], false);
        browser.reply(&discover, json!({}));
        let detach = browser.expect_on(1).await;
        assert_eq!(detach["method"], "Target.detachFromTarget");
        browser.reply(&detach, json!({}));

        setup(&mut browser, 2).await;
        assert!(switching.await.unwrap());
        assert!(!service.disable("owner-a").await);
        assert_quiet(&mut browser).await;
        // The new owner has no targets yet, so its cleanup retains auto-attach without any
        // resume, hook removal, or detach, then switches auto-attach and discovery off.
        let stopping = tokio::spawn({
            let service = Arc::clone(&service);
            async move { service.disable("owner-b").await }
        });
        let retain = browser.expect_on(2).await;
        assert_eq!(retain["method"], "Target.setAutoAttach");
        assert_eq!(retain["params"]["autoAttach"], true);
        assert_eq!(retain["params"]["waitForDebuggerOnStart"], false);
        browser.reply(&retain, json!({}));
        let autoattach = browser.expect_on(2).await;
        assert_eq!(autoattach["method"], "Target.setAutoAttach");
        assert_eq!(autoattach["params"]["autoAttach"], false);
        browser.reply(&autoattach, json!({}));
        let discover = browser.expect_on(2).await;
        assert_eq!(discover["method"], "Target.setDiscoverTargets");
        assert_eq!(discover["params"]["discover"], false);
        browser.reply(&discover, json!({}));
        assert!(stopping.await.unwrap());
    }

    #[tokio::test]
    async fn owner_switch_keeps_a_live_dispatcher_and_only_removes_future_hooks() {
        let mut browser = fake_cdp().await;
        let service = test_service(&browser);
        assert!(service.enable("owner-a").await);
        setup(&mut browser, 1).await;
        install_page(
            &mut browser,
            1,
            "s1",
            "t1",
            "https://store.steampowered.com/app/570",
            false,
        )
        .await;
        let check = browser.expect_on(1).await;
        assert_eq!(check["method"], "Runtime.evaluate");
        // The page already owns a dispatcher (possibly from a previous plugin instance).
        browser.reply(
            &check,
            json!({"result":{"type":"object","value":{"applied":true,"dirty":false,"store":true,"reload":false}}}),
        );
        assert_quiet(&mut browser).await;

        let switching = tokio::spawn({
            let service = Arc::clone(&service);
            async move { service.enable("owner-b").await }
        });
        let retain = browser.expect_on(1).await;
        assert_eq!(retain["method"], "Target.setAutoAttach");
        assert_eq!(retain["params"]["waitForDebuggerOnStart"], false);
        browser.reply(&retain, json!({}));
        let resume = browser.expect_on(1).await;
        assert_eq!(resume["method"], "Runtime.runIfWaitingForDebugger");
        browser.reply(&resume, json!({}));
        // The command after resume is hook removal, never a Runtime.evaluate teardown
        // against the live page.
        let remove = browser.expect_on(1).await;
        assert_eq!(remove["method"], "Page.removeScriptToEvaluateOnNewDocument");
        assert_eq!(remove["params"]["identifier"], "hook-s1");
        browser.reply(&remove, json!({}));
        let autoattach = browser.expect_on(1).await;
        assert_eq!(autoattach["method"], "Target.setAutoAttach");
        assert_eq!(autoattach["params"]["autoAttach"], false);
        browser.reply(&autoattach, json!({}));
        let discover = browser.expect_on(1).await;
        assert_eq!(discover["method"], "Target.setDiscoverTargets");
        assert_eq!(discover["params"]["discover"], false);
        browser.reply(&discover, json!({}));
        let detach = browser.expect_on(1).await;
        assert_eq!(detach["method"], "Target.detachFromTarget");
        browser.reply(&detach, json!({}));

        // The new owner installs the hook for new documents while the old page keeps its shim.
        setup(&mut browser, 2).await;
        assert!(switching.await.unwrap());
        install_page(
            &mut browser,
            2,
            "s2",
            "t2",
            "https://store.steampowered.com/app/730",
            true,
        )
        .await;
        assert!(drive_disable(&service, "owner-b", &mut browser, 2, 1).await);
        assert_eq!(browser.connections.load(Ordering::SeqCst), 2);
    }

    #[tokio::test]
    async fn stop_aborts_a_worker_that_outlives_its_cancel_deadline() {
        struct MarkOnDrop(Arc<AtomicBool>);
        impl Drop for MarkOnDrop {
            fn drop(&mut self) {
                self.0.store(true, Ordering::SeqCst);
            }
        }

        let dropped = Arc::new(AtomicBool::new(false));
        let (started_tx, started_rx) = oneshot::channel();
        let task = tokio::spawn({
            let dropped = Arc::clone(&dropped);
            async move {
                let _mark = MarkOnDrop(dropped);
                let _ = started_tx.send(());
                std::future::pending::<()>().await;
            }
        });
        started_rx.await.unwrap();
        let started = Instant::now();
        Active {
            owner: "owner-a".to_owned(),
            cancel: CancellationToken::new(),
            task,
        }
        .stop()
        .await;
        assert!(
            dropped.load(Ordering::SeqCst),
            "timed-out worker was aborted"
        );
        assert!(started.elapsed() < STOP_TIMEOUT + Duration::from_secs(1));
    }

    #[tokio::test]
    async fn connection_loss_reconnects_without_reusing_sessions() {
        let mut browser = fake_cdp().await;
        let service = test_service(&browser);
        assert!(service.enable("owner-a").await);
        setup(&mut browser, 1).await;
        install_page(
            &mut browser,
            1,
            "s1",
            "t1",
            "https://store.steampowered.com/",
            true,
        )
        .await;
        browser.close();
        setup(&mut browser, 2).await;
        install_page(
            &mut browser,
            2,
            "s2",
            "t2",
            "https://store.steampowered.com/",
            true,
        )
        .await;
        assert!(drive_disable(&service, "owner-a", &mut browser, 2, 1).await);
        assert_eq!(browser.connections.load(Ordering::SeqCst), 2);
    }

    #[test]
    fn priming_is_limited_to_https_store_top_documents() {
        assert!(is_store_url("https://store.steampowered.com/app/570"));
        assert!(is_store_url("https://STORE.steampowered.com:443/"));
        assert!(!is_store_url("http://store.steampowered.com/"));
        assert!(!is_store_url("https://store.steampowered.com.evil/app"));
        assert!(!is_store_url("https://checkout.steampowered.com/"));
        assert!(!is_store_url(
            "https://store.steampowered.com@evil.example/"
        ));
        assert!(!is_store_url("about:blank"));
    }

    fn test_root(name: &str) -> std::path::PathBuf {
        static NEXT: AtomicUsize = AtomicUsize::new(0);
        let base = std::env::var_os("TMPDIR")
            .map(std::path::PathBuf::from)
            .unwrap_or_else(|| "/var/tmp/omp-1000".into());
        let root = base.join(format!(
            "metadata-{name}-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        ));
        std::fs::create_dir_all(&root).unwrap();
        root
    }

    #[tokio::test]
    async fn backend_shutdown_stops_the_session() {
        use crate::http::Http;
        let mut browser = fake_cdp().await;
        let root = test_root("store-input-shutdown");
        std::fs::create_dir_all(root.join("settings")).unwrap();
        let http = Http::fixtures(vec![]);
        let mut state = crate::state::AppState::new(decky_plugin::Env {
            plugin_settings_dir: root.join("settings"),
            plugin_runtime_dir: root.join("runtime"),
            plugin_log_dir: root.join("logs"),
            plugin_version: "0.7.1".into(),
            ..Default::default()
        })
        .unwrap();
        {
            let inner = Arc::get_mut(&mut state).unwrap();
            inner.cancel = http.cancel.clone();
            inner.http = http;
            inner
                .store_input
                .set_version_url(browser.version_url.clone());
        }
        state.initialize().await.unwrap();
        assert_eq!(
            crate::rpc::dispatch(
                Arc::clone(&state),
                "set_store_input_workaround",
                vec![json!("front-a"), json!(true)],
            )
            .await
            .unwrap(),
            json!(true)
        );
        setup(&mut browser, 1).await;
        install_page(
            &mut browser,
            1,
            "s1",
            "t1",
            "https://store.steampowered.com/",
            true,
        )
        .await;

        let shutdown = tokio::spawn({
            let state = Arc::clone(&state);
            async move { state.shutdown().await }
        });
        let retain = browser.expect_on(1).await;
        assert_eq!(retain["method"], "Target.setAutoAttach");
        assert_eq!(retain["params"]["autoAttach"], true);
        assert_eq!(retain["params"]["waitForDebuggerOnStart"], false);
        browser.reply(&retain, json!({}));
        let resume = browser.expect_on(1).await;
        assert_eq!(resume["method"], "Runtime.runIfWaitingForDebugger");
        browser.reply(&resume, json!({}));
        let remove = browser.expect_on(1).await;
        assert_eq!(remove["method"], "Page.removeScriptToEvaluateOnNewDocument");
        browser.reply(&remove, json!({}));
        let autoattach = browser.expect_on(1).await;
        assert_eq!(autoattach["method"], "Target.setAutoAttach");
        browser.reply(&autoattach, json!({}));
        let discover = browser.expect_on(1).await;
        assert_eq!(discover["method"], "Target.setDiscoverTargets");
        assert_eq!(discover["params"]["discover"], false);
        browser.reply(&discover, json!({}));
        let detach = browser.expect_on(1).await;
        assert_eq!(detach["method"], "Target.detachFromTarget");
        browser.reply(&detach, json!({}));
        shutdown.await.unwrap().unwrap();
        assert!(!state.store_input.disable("front-a").await);
        let _ = std::fs::remove_dir_all(&root);
    }
}
