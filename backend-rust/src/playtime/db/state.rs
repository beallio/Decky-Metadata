use chrono::{Days, Local, NaiveDateTime, TimeZone};
use ring::rand::{SecureRandom, SystemRandom};
use rusqlite::{Connection, OptionalExtension, params, params_from_iter};
use serde_json::{Value, json};
use std::{
    fs,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::sync::{Mutex as AsyncMutex, Notify};

#[derive(Default)]
struct ActiveAccount {
    connection: Option<Connection>,
}

#[derive(Clone)]
pub struct DbState {
    active: Arc<Mutex<ActiveAccount>>,
    steam_id: Arc<Mutex<Option<String>>>,
    switch: Arc<AsyncMutex<()>>,
    device_id: Arc<Mutex<String>>,
    write_notify: Arc<Notify>,
}

impl Default for DbState {
    fn default() -> Self {
        Self {
            active: Arc::new(Mutex::new(ActiveAccount::default())),
            steam_id: Arc::new(Mutex::new(None)),
            switch: Arc::new(AsyncMutex::new(())),
            device_id: Arc::new(Mutex::new(String::new())),
            write_notify: Arc::new(Notify::new()),
        }
    }
}

pub fn db_path(runtime_root: &Path, steam_id: &str) -> PathBuf {
    runtime_root
        .join("users")
        .join(steam_id)
        .join("playtime.db")
}

impl DbState {
    pub fn set_device_id(&self, id: &str) {
        *self
            .device_id
            .lock()
            .unwrap_or_else(|error| error.into_inner()) = id.to_owned();
    }

    pub fn device_id(&self) -> String {
        self.device_id
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .clone()
    }

    pub fn current_user(&self) -> Option<String> {
        self.steam_id
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .clone()
    }

    pub fn write_notify(&self) -> Arc<Notify> {
        Arc::clone(&self.write_notify)
    }

    pub async fn with_conn<T: Send + 'static>(
        &self,
        f: impl FnOnce(&Connection) -> Result<T, String> + Send + 'static,
    ) -> Result<T, String> {
        self.with_account(None, f).await
    }

    pub async fn with_conn_for_user<T: Send + 'static>(
        &self,
        steam_id: String,
        f: impl FnOnce(&Connection) -> Result<T, String> + Send + 'static,
    ) -> Result<T, String> {
        self.with_account(Some(steam_id), f).await
    }

    async fn with_account<T: Send + 'static>(
        &self,
        expected_user: Option<String>,
        f: impl FnOnce(&Connection) -> Result<T, String> + Send + 'static,
    ) -> Result<T, String> {
        let active = Arc::clone(&self.active);
        let steam_id = Arc::clone(&self.steam_id);
        tokio::task::spawn_blocking(move || {
            let active = active
                .lock()
                .map_err(|_| "playtime_db_lock_poisoned".to_owned())?;
            if let Some(expected) = expected_user {
                let current = steam_id.lock().unwrap_or_else(|error| error.into_inner());
                if current.as_deref() != Some(expected.as_str()) {
                    return Err("playtime_user_mismatch".to_owned());
                }
            }
            let connection = active
                .connection
                .as_ref()
                .ok_or_else(|| "playtime_no_current_user".to_owned())?;
            f(connection)
        })
        .await
        .map_err(|error| error.to_string())?
    }

    pub async fn set_current_user(
        &self,
        runtime_root: &Path,
        steam_id: &str,
    ) -> Result<(), String> {
        let steam_id = steam_id.trim();
        if steam_id.is_empty() || !steam_id.bytes().all(|byte| byte.is_ascii_digit()) {
            return Err(format!("Invalid Steam ID format: {steam_id}"));
        }
        let steam_id = steam_id.to_owned();
        let _switch = self.switch.lock().await;
        if self.current_user().as_deref() == Some(steam_id.as_str()) {
            return Ok(());
        }

        let path = db_path(runtime_root, &steam_id);
        let device_id = self.device_id();
        let connection = tokio::task::spawn_blocking(move || -> Result<Connection, String> {
            let parent = path
                .parent()
                .ok_or_else(|| "Invalid PlayTime database path".to_owned())?;
            fs::create_dir_all(parent).map_err(|error| error.to_string())?;
            let connection = Connection::open(path).map_err(|error| error.to_string())?;
            connection
                .busy_timeout(Duration::from_secs(5))
                .map_err(|error| error.to_string())?;
            connection
                .execute_batch(
                    "PRAGMA journal_mode = WAL;
                     PRAGMA synchronous = NORMAL;
                     PRAGMA foreign_keys = ON;
                     PRAGMA cache_size = -20000;",
                )
                .map_err(|error| error.to_string())?;
            super::migrate(&connection, &device_id)?;
            Ok(connection)
        })
        .await
        .map_err(|error| error.to_string())??;

        let active = Arc::clone(&self.active);
        let active_steam_id = Arc::clone(&self.steam_id);
        tokio::task::spawn_blocking(move || {
            let mut active = active
                .lock()
                .map_err(|_| "playtime_db_lock_poisoned".to_owned())?;
            if let Some(previous) = active.connection.as_ref() {
                checkpoint(previous)?;
            }
            active.connection = Some(connection);
            *active_steam_id
                .lock()
                .unwrap_or_else(|error| error.into_inner()) = Some(steam_id);
            Ok::<(), String>(())
        })
        .await
        .map_err(|error| error.to_string())??;
        self.write_notify.notify_one();
        Ok(())
    }

    pub async fn clear_current_user(&self) -> Result<(), String> {
        let _switch = self.switch.lock().await;
        let active = Arc::clone(&self.active);
        let steam_id = Arc::clone(&self.steam_id);
        let result = tokio::task::spawn_blocking(move || {
            let mut active = active
                .lock()
                .map_err(|_| "playtime_db_lock_poisoned".to_owned())?;
            let checkpoint_result = active.connection.as_ref().map(checkpoint).transpose();
            active.connection.take();
            *steam_id.lock().unwrap_or_else(|error| error.into_inner()) = None;
            checkpoint_result.map(|_| ())
        })
        .await
        .map_err(|error| error.to_string())?;
        self.write_notify.notify_one();
        result
    }

    pub async fn shutdown(&self) {
        if let Err(error) = self.clear_current_user().await {
            log::warn!("Unable to checkpoint PlayTime database during shutdown: {error}");
        }
    }

    pub async fn add_time(
        &self,
        steam_user_id: &str,
        started_at: i64,
        ended_at: i64,
        game_id: String,
        game_name: String,
        tz_offset_min: i64,
    ) -> Result<(), String> {
        if game_id.is_empty() {
            return Err("game_id must be a non-empty string".to_owned());
        }
        let intervals = split_intervals(started_at, ended_at)?;
        let device_id = self.device_id();
        let expected_user = steam_user_id.to_owned();
        let result = self
            .with_account(Some(expected_user), move |connection| {
                if device_id.is_empty() {
                    return Err("playtime_device_unknown".to_owned());
                }
                let tx = connection
                    .unchecked_transaction()
                    .map_err(|error| error.to_string())?;
                let identities = super::identity::load(&tx)?;
                let member_ids: Vec<&str> = identities
                    .component(&game_id)
                    .map(|component| component.members.iter().map(String::as_str).collect())
                    .unwrap_or_else(|| vec![game_id.as_str()]);
                let placeholders = (1..=member_ids.len())
                    .map(|index| format!("?{index}"))
                    .collect::<Vec<_>>()
                    .join(", ");
                let tracking_paused: bool = tx
                    .query_row(
                        &format!(
                            "SELECT EXISTS(
                                 SELECT 1 FROM game_tracking_status
                                 WHERE game_id IN ({placeholders})
                                   AND status IN ('pause', 'ignore')
                             )"
                        ),
                        params_from_iter(member_ids.iter().copied()),
                        |row| row.get(0),
                    )
                    .map_err(|error| error.to_string())?;
                if tracking_paused {
                    tx.commit().map_err(|error| error.to_string())?;
                    return Ok(());
                }
                tx.execute(
                    "INSERT INTO game_dict(game_id, name) VALUES (?1, ?2)
                 ON CONFLICT(game_id) DO UPDATE SET name = excluded.name
                 WHERE game_dict.name IS NOT excluded.name",
                    params![game_id, game_name],
                )
                .map_err(|error| error.to_string())?;
                for (interval_start, interval_end) in intervals {
                    let started = local_datetime(interval_start)?;
                    insert_play_time(
                        &tx,
                        &game_id,
                        &started,
                        interval_start,
                        interval_end - interval_start,
                        None,
                        &device_id,
                        tz_offset_min,
                    )?;
                }
                tx.commit().map_err(|error| error.to_string())
            })
            .await;
        if result.is_ok() {
            self.write_notify.notify_one();
        }
        result
    }

    pub async fn apply_manual_time_correction(
        &self,
        entries: Vec<(String, String, f64)>,
    ) -> Result<(), String> {
        let device_id = self.device_id();
        if device_id.is_empty() {
            return Err("playtime_device_unknown".to_owned());
        }
        if entries.iter().any(|(game_id, _, new_total)| {
            game_id.is_empty() || !new_total.is_finite() || *new_total < 0.0
        }) {
            return Err("manual time correction totals must be finite and non-negative".to_owned());
        }
        let result = self
            .with_conn(move |connection| {
                let now = Local::now();
                let date_time = now.naive_local().format("%Y-%m-%dT%H:%M:%S%.f").to_string();
                let started_at = now.timestamp();
                let tz_offset_min = i64::from(now.offset().local_minus_utc() / 60);
                let tx = connection
                    .unchecked_transaction()
                    .map_err(|error| error.to_string())?;
                let identities = super::identity::load(&tx)?;
                for (game_id, game_name, new_total) in entries {
                    tx.execute(
                        "INSERT INTO game_dict(game_id, name) VALUES (?1, ?2)
                         ON CONFLICT(game_id) DO UPDATE SET name = excluded.name
                         WHERE game_dict.name IS NOT excluded.name",
                        params![game_id, game_name],
                    )
                    .map_err(|error| error.to_string())?;
                    let member_ids: Vec<&str> = identities
                        .component(&game_id)
                        .map(|component| component.members.iter().map(String::as_str).collect())
                        .unwrap_or_else(|| vec![game_id.as_str()]);
                    let placeholders = (1..=member_ids.len())
                        .map(|index| format!("?{index}"))
                        .collect::<Vec<_>>()
                        .join(", ");
                    let current_total: f64 = tx
                        .query_row(
                            &format!(
                                "SELECT COALESCE(SUM(duration), 0) FROM play_time
                                 WHERE game_id IN ({placeholders})"
                            ),
                            params_from_iter(member_ids.iter().copied()),
                            |row| row.get(0),
                        )
                        .map_err(|error| error.to_string())?;
                    let delta = new_total - current_total;
                    if delta != 0.0 {
                        insert_play_time(
                            &tx,
                            &game_id,
                            &date_time,
                            started_at,
                            delta,
                            Some("manually-changed"),
                            &device_id,
                            tz_offset_min,
                        )?;
                    }
                }
                tx.commit().map_err(|error| error.to_string())
            })
            .await;
        if result.is_ok() {
            self.write_notify.notify_one();
        }
        result
    }

    pub async fn delete_session(&self, session_id: String) -> Result<bool, String> {
        let session_id = session_id.trim().to_owned();
        if session_id.is_empty() {
            return Err("session_id must be a non-empty string".to_owned());
        }
        let device_id = self.device_id();
        if device_id.is_empty() {
            return Err("playtime_device_unknown".to_owned());
        }
        let deleted_at = Local::now().timestamp();
        let result = self
            .with_conn(move |connection| {
                let tx = connection
                    .unchecked_transaction()
                    .map_err(|error| error.to_string())?;
                let deleted = tx
                    .execute("DELETE FROM play_time WHERE session_id = ?1", [&session_id])
                    .map_err(|error| error.to_string())?;
                if deleted > 0 {
                    tx.execute(
                        "INSERT OR IGNORE INTO play_time_tombstone(session_id, deleted_at, deleted_by_device_id)
                         VALUES (?1, ?2, ?3)",
                        params![session_id, deleted_at, device_id],
                    )
                    .map_err(|error| error.to_string())?;
                }
                tx.commit().map_err(|error| error.to_string())?;
                Ok(deleted > 0)
            })
            .await;
        if matches!(result, Ok(true)) {
            self.write_notify.notify_one();
        }
        result
    }

    pub async fn update_session(
        &self,
        session_id: String,
        date_time: String,
        duration: i64,
        tz_offset_min: Option<i64>,
    ) -> Result<Value, String> {
        let session_id = session_id.trim().to_owned();
        if session_id.is_empty() {
            return Err("session_id must be a non-empty string".to_owned());
        }
        if duration <= 0 {
            return Err("session duration must be positive".to_owned());
        }
        if duration > MAX_SESSION_SECONDS {
            return Err("session duration exceeds 7 days".to_owned());
        }
        let parsed = NaiveDateTime::parse_from_str(date_time.trim(), "%Y-%m-%dT%H:%M:%S")
            .or_else(|_| NaiveDateTime::parse_from_str(date_time.trim(), "%Y-%m-%dT%H:%M:%S%.f"))
            .map_err(|_| "date_time must be an ISO local datetime (YYYY-MM-DDTHH:MM:SS)".to_owned())?;
        let pieces = split_wall_clock_at_midnight(parsed, duration)?;
        let default_tz = i64::from(Local::now().offset().local_minus_utc() / 60);
        let device_id = self.device_id();
        if device_id.is_empty() {
            return Err("playtime_device_unknown".to_owned());
        }
        let deleted_at = Local::now().timestamp();
        let result = self
            .with_conn(move |connection| {
                let tx = connection
                    .unchecked_transaction()
                    .map_err(|error| error.to_string())?;
                let existing: Option<(String, String, Option<String>, Option<i64>)> = tx
                    .query_row(
                        "SELECT game_id, device_id, migrated, tz_offset_min
                         FROM play_time WHERE session_id = ?1",
                        [&session_id],
                        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
                    )
                    .optional()
                    .map_err(|error| error.to_string())?;
                let Some((game_id, row_device_id, migrated, existing_tz)) = existing else {
                    return Err("playtime_session_not_found".to_owned());
                };
                // The wall-clock time belongs to the session's own offset, not this device's zone.
                let effective_tz = tz_offset_min.or(existing_tz).unwrap_or(default_tz);
                let replaced_remote = row_device_id != device_id;
                // Every edit replaces the row with a group whose IDs derive from the original. Two
                // devices editing the same session produce the same group, and sync keeps one
                // whole group (see `snapshot::import_validated_peer_files`).
                tx.execute("DELETE FROM play_time WHERE session_id = ?1", [&session_id])
                    .map_err(|error| error.to_string())?;
                tx.execute(
                    "INSERT OR IGNORE INTO play_time_tombstone(session_id, deleted_at, deleted_by_device_id)
                     VALUES (?1, ?2, ?3)",
                    params![session_id, deleted_at, device_id],
                )
                .map_err(|error| error.to_string())?;
                let mut first_id = None;
                for (index, (start, seconds)) in pieces.iter().enumerate() {
                    let piece_id = derived_session_id(&session_id, index);
                    insert_play_time_with_id(
                        &tx,
                        &piece_id,
                        &game_id,
                        &start.format("%Y-%m-%dT%H:%M:%S").to_string(),
                        start.and_utc().timestamp() - effective_tz * 60,
                        seconds,
                        migrated.as_deref(),
                        &device_id,
                        effective_tz,
                    )?;
                    first_id.get_or_insert(piece_id);
                }
                tx.commit().map_err(|error| error.to_string())?;
                Ok(json!({ "sessionId": first_id, "replacedRemote": replaced_remote }))
            })
            .await;
        if result.is_ok() {
            self.write_notify.notify_one();
        }
        result
    }

    pub async fn delete_game(&self, game_id: String) -> Result<usize, String> {
        let game_id = game_id.trim().to_owned();
        if game_id.is_empty() {
            return Err("game_id must be a non-empty string".to_owned());
        }
        let device_id = self.device_id();
        if device_id.is_empty() {
            return Err("playtime_device_unknown".to_owned());
        }
        let deleted_at = Local::now().timestamp();
        let result = self
            .with_conn(move |connection| {
                let tx = connection
                    .unchecked_transaction()
                    .map_err(|error| error.to_string())?;
                let identities = super::identity::load(&tx)?;
                let member_ids: Vec<String> = identities
                    .component(&game_id)
                    .map(|component| component.members.clone())
                    .unwrap_or_else(|| vec![game_id.clone()]);
                let placeholders = (1..=member_ids.len())
                    .map(|index| format!("?{index}"))
                    .collect::<Vec<_>>()
                    .join(", ");
                let session_ids: Vec<String> = {
                    let mut statement = tx
                        .prepare(&format!(
                            "SELECT session_id FROM play_time
                             WHERE game_id IN ({placeholders})
                               AND session_id IS NOT NULL AND session_id != ''"
                        ))
                        .map_err(|error| error.to_string())?;
                    statement
                        .query_map(params_from_iter(member_ids.iter()), |row| row.get(0))
                        .map_err(|error| error.to_string())?
                        .collect::<Result<Vec<_>, _>>()
                        .map_err(|error| error.to_string())?
                };
                for sid in &session_ids {
                    tx.execute(
                        "INSERT OR IGNORE INTO play_time_tombstone(session_id, deleted_at, deleted_by_device_id)
                         VALUES (?1, ?2, ?3)",
                        params![sid, deleted_at, device_id],
                    )
                    .map_err(|error| error.to_string())?;
                }
                let deleted = tx
                    .execute(
                        &format!("DELETE FROM play_time WHERE game_id IN ({placeholders})"),
                        params_from_iter(member_ids.iter()),
                    )
                    .map_err(|error| error.to_string())?;
                tx.execute(
                    &format!("DELETE FROM overall_time WHERE game_id IN ({placeholders})"),
                    params_from_iter(member_ids.iter()),
                )
                .map_err(|error| error.to_string())?;
                for member in &member_ids {
                    let referenced: bool = tx
                        .query_row(
                            "SELECT EXISTS(SELECT 1 FROM game_tracking_status WHERE game_id = ?1)
                                 OR EXISTS(SELECT 1 FROM game_association WHERE parent_game_id = ?1 OR child_game_id = ?1)
                                 OR EXISTS(SELECT 1 FROM game_file_checksum WHERE game_id = ?1)",
                            [member],
                            |row| row.get(0),
                        )
                        .map_err(|error| error.to_string())?;
                    if !referenced {
                        tx.execute("DELETE FROM game_dict WHERE game_id = ?1", [member])
                            .map_err(|error| error.to_string())?;
                    }
                }
                tx.commit().map_err(|error| error.to_string())?;
                Ok(deleted)
            })
            .await;
        if result.is_ok() {
            self.write_notify.notify_one();
        }
        result
    }
}

fn checkpoint(connection: &Connection) -> Result<(), String> {
    let (busy, _, _): (i64, i64, i64) = connection
        .query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |row| {
            Ok((row.get(0)?, row.get(1)?, row.get(2)?))
        })
        .map_err(|error| error.to_string())?;
    if busy != 0 {
        return Err("PlayTime WAL checkpoint is busy".to_owned());
    }
    Ok(())
}

fn first_valid_local_timestamp(
    mut local_time: chrono::NaiveDateTime,
    mut resolve: impl FnMut(&chrono::NaiveDateTime) -> chrono::LocalResult<i64>,
) -> Result<i64, String> {
    let date = local_time.date();
    for _ in 0..86_400 {
        match resolve(&local_time) {
            chrono::LocalResult::Single(timestamp) => return Ok(timestamp),
            chrono::LocalResult::Ambiguous(first, second) => return Ok(first.min(second)),
            chrono::LocalResult::None => {}
        }
        local_time = local_time
            .checked_add_signed(chrono::Duration::seconds(1))
            .ok_or_else(|| "Invalid local date".to_owned())?;
        if local_time.date() != date {
            break;
        }
    }
    Err("Invalid local midnight".to_owned())
}

fn local_midnight_timestamp(date: chrono::NaiveDate) -> Result<i64, String> {
    let midnight = date
        .and_hms_opt(0, 0, 0)
        .ok_or_else(|| "Invalid local date".to_owned())?;
    first_valid_local_timestamp(midnight, |local_time| {
        match Local.from_local_datetime(local_time) {
            chrono::LocalResult::Single(value) => chrono::LocalResult::Single(value.timestamp()),
            chrono::LocalResult::Ambiguous(first, second) => {
                chrono::LocalResult::Ambiguous(first.timestamp(), second.timestamp())
            }
            chrono::LocalResult::None => chrono::LocalResult::None,
        }
    })
}

const MAX_SESSION_SECONDS: i64 = 7 * 24 * 60 * 60;
fn split_intervals(started_at: i64, ended_at: i64) -> Result<Vec<(i64, i64)>, String> {
    if ended_at <= started_at {
        return Err("ended_at must be after started_at".to_owned());
    }
    Local
        .timestamp_opt(started_at, 0)
        .single()
        .ok_or_else(|| "Invalid started_at timestamp".to_owned())?;
    Local
        .timestamp_opt(ended_at, 0)
        .single()
        .ok_or_else(|| "Invalid ended_at timestamp".to_owned())?;
    if ended_at.saturating_sub(started_at) > MAX_SESSION_SECONDS {
        return Err("session duration exceeds 7 days".to_owned());
    }
    let mut current = started_at;
    let mut intervals = Vec::new();
    while current < ended_at {
        let local_date = Local
            .timestamp_opt(current, 0)
            .single()
            .ok_or_else(|| "Invalid started_at timestamp".to_owned())?
            .date_naive();
        let next_day = local_date
            .checked_add_days(Days::new(1))
            .ok_or_else(|| "Invalid local date".to_owned())?;
        let boundary = local_midnight_timestamp(next_day)?;
        if boundary <= current {
            return Err("Invalid local midnight".to_owned());
        }
        let interval_end = ended_at.min(boundary);
        intervals.push((current, interval_end));
        current = interval_end;
    }
    Ok(intervals)
}

fn local_datetime(timestamp: i64) -> Result<String, String> {
    Local
        .timestamp_opt(timestamp, 0)
        .single()
        .map(|value| value.naive_local().format("%Y-%m-%dT%H:%M:%S").to_string())
        .ok_or_else(|| "Invalid PlayTime timestamp".to_owned())
}

fn insert_play_time(
    connection: &Connection,
    game_id: &str,
    date_time: &str,
    started_at_utc: i64,
    duration: impl rusqlite::ToSql,
    migrated: Option<&str>,
    device_id: &str,
    tz_offset_min: i64,
) -> Result<(), String> {
    insert_play_time_with_id(
        connection,
        &random_session_id()?,
        game_id,
        date_time,
        started_at_utc,
        duration,
        migrated,
        device_id,
        tz_offset_min,
    )
}

#[allow(clippy::too_many_arguments)]
fn insert_play_time_with_id(
    connection: &Connection,
    session_id: &str,
    game_id: &str,
    date_time: &str,
    started_at_utc: i64,
    duration: impl rusqlite::ToSql,
    migrated: Option<&str>,
    device_id: &str,
    tz_offset_min: i64,
) -> Result<(), String> {
    connection
        .execute(
            "INSERT INTO play_time(
                 date_time, duration, game_id, migrated, session_id,
                 device_id, started_at_utc, tz_offset_min
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            params![
                date_time,
                duration,
                game_id,
                migrated,
                session_id,
                device_id,
                started_at_utc,
                tz_offset_min
            ],
        )
        .map_err(|error| error.to_string())?;
    Ok(())
}

/// Splits a wall-clock interval at each midnight so daily totals match recorded sessions.
fn split_wall_clock_at_midnight(
    start: NaiveDateTime,
    duration: i64,
) -> Result<Vec<(NaiveDateTime, i64)>, String> {
    let end = start
        .checked_add_signed(chrono::Duration::seconds(duration))
        .ok_or_else(|| "Invalid session end".to_owned())?;
    let mut pieces = Vec::new();
    let mut current = start;
    while current < end {
        let next_midnight = current
            .date()
            .succ_opt()
            .and_then(|day| day.and_hms_opt(0, 0, 0))
            .ok_or_else(|| "Invalid local date".to_owned())?;
        let piece_end = end.min(next_midnight);
        pieces.push((current, (piece_end - current).num_seconds()));
        current = piece_end;
    }
    Ok(pieces)
}

fn hex_id(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

/// Hex characters shared by every piece of one edit's replacement group.
pub(crate) const EDIT_GROUP_PREFIX_LEN: usize = 28;

/// 28-hex group prefix from the original session ID plus a 4-hex piece index.
fn derived_session_id(original: &str, index: usize) -> String {
    let digest = ring::digest::digest(&ring::digest::SHA256, format!("{original}:edit").as_bytes());
    let mut id = hex_id(&digest.as_ref()[..EDIT_GROUP_PREFIX_LEN / 2]);
    id.push_str(&format!("{:04x}", index & 0xffff));
    id
}

fn random_session_id() -> Result<String, String> {
    let mut bytes = [0_u8; 16];
    SystemRandom::new()
        .fill(&mut bytes)
        .map_err(|_| "Unable to generate PlayTime session id".to_owned())?;
    Ok(hex_id(&bytes))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        sync::atomic::{AtomicUsize, Ordering},
        time::SystemTime,
    };

    fn test_root() -> PathBuf {
        static NEXT: AtomicUsize = AtomicUsize::new(0);
        std::env::temp_dir().join(format!(
            "playtime-db-{}-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(SystemTime::UNIX_EPOCH)
                .unwrap()
                .as_nanos(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        ))
    }

    #[tokio::test]
    async fn switches_accounts_sequentially_and_failed_switch_keeps_active_user() {
        let root = test_root();
        let db = DbState::default();
        db.set_current_user(&root, "100").await.unwrap();
        db.set_current_user(&root, "200").await.unwrap();
        db.set_current_user(&root, "300").await.unwrap();
        assert_eq!(db.current_user().as_deref(), Some("300"));
        db.set_current_user(&root, "100").await.unwrap();
        assert_eq!(db.current_user().as_deref(), Some("100"));

        let broken = db_path(&root, "400");
        fs::create_dir_all(broken.parent().unwrap()).unwrap();
        let bad = Connection::open(broken).unwrap();
        bad.execute_batch(
            "CREATE TABLE migration (id INT PRIMARY KEY); INSERT INTO migration VALUES (9999);",
        )
        .unwrap();
        assert!(db.set_current_user(&root, "400").await.is_err());
        assert_eq!(db.current_user().as_deref(), Some("100"));
        let still_usable = db
            .with_conn(|connection| {
                connection
                    .query_row("SELECT 1", [], |row| row.get::<_, i64>(0))
                    .map_err(|error| error.to_string())
            })
            .await
            .unwrap();
        assert_eq!(still_usable, 1);
        db.clear_current_user().await.unwrap();
        fs::remove_dir_all(root).unwrap();
    }

    #[tokio::test]
    async fn clear_closes_the_active_account() {
        let root = test_root();
        let db = DbState::default();
        db.set_current_user(&root, "100").await.unwrap();
        db.clear_current_user().await.unwrap();
        assert_eq!(db.current_user(), None);
        assert_eq!(
            db.with_conn(|_| Ok(())).await.unwrap_err(),
            "playtime_no_current_user"
        );
        fs::remove_dir_all(root).unwrap();
    }

    #[tokio::test]
    async fn add_time_checks_user_device_and_ignore_status() {
        let root = test_root();
        let db = DbState::default();
        db.set_device_id("0123456789abcdef0123456789abcdef");
        db.set_current_user(&root, "100").await.unwrap();
        assert_eq!(
            db.add_time(
                "200",
                1_700_000_000,
                1_700_000_060,
                "game".into(),
                "Game".into(),
                0
            )
            .await
            .unwrap_err(),
            "playtime_user_mismatch"
        );
        db.with_conn(|connection| {
            connection
                .execute("INSERT INTO game_dict(game_id, name) VALUES ('ignored', 'Ignored')", [])
                .map_err(|error| error.to_string())?;
            connection
                .execute("INSERT INTO game_tracking_status(game_id, status) VALUES ('ignored', 'ignore')", [])
                .map_err(|error| error.to_string())?;
            Ok(())
        })
        .await
        .unwrap();
        db.add_time(
            "100",
            1_700_000_000,
            1_700_000_060,
            "ignored".into(),
            "Ignored".into(),
            0,
        )
        .await
        .unwrap();
        let count = db
            .with_conn(|connection| {
                connection
                    .query_row("SELECT count(*) FROM play_time", [], |row| {
                        row.get::<_, i64>(0)
                    })
                    .map_err(|error| error.to_string())
            })
            .await
            .unwrap();
        assert_eq!(count, 0);

        db.add_time(
            "100",
            1_700_000_000,
            1_700_000_060,
            "tracked".into(),
            "Tracked".into(),
            0,
        )
        .await
        .unwrap();
        let row = db
            .with_conn(|connection| {
                connection
                    .query_row(
                        "SELECT session_id, device_id, started_at_utc, tz_offset_min, duration FROM play_time",
                        [],
                        |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?, row.get::<_, i64>(2)?, row.get::<_, i64>(3)?, row.get::<_, i64>(4)?)),
                    )
                    .map_err(|error| error.to_string())
            })
            .await
            .unwrap();
        assert_eq!(row.0.len(), 32);
        assert!(
            row.0
                .bytes()
                .all(|byte| byte.is_ascii_hexdigit() && !byte.is_ascii_uppercase())
        );
        assert_eq!(row.1, "0123456789abcdef0123456789abcdef");
        assert_eq!(row.2, 1_700_000_000);
        assert_eq!(row.3, 0);
        assert_eq!(row.4, 60);
        let overall_count = db
            .with_conn(|connection| {
                connection
                    .query_row("SELECT count(*) FROM overall_time", [], |row| {
                        row.get::<_, i64>(0)
                    })
                    .map_err(|error| error.to_string())
            })
            .await
            .unwrap();
        assert_eq!(overall_count, 0);
        db.clear_current_user().await.unwrap();
        fs::remove_dir_all(root).unwrap();
    }

    #[tokio::test]
    async fn add_time_requires_a_known_device() {
        let root = test_root();
        let db = DbState::default();
        db.set_current_user(&root, "100").await.unwrap();
        assert_eq!(
            db.add_time(
                "100",
                1_700_000_000,
                1_700_000_060,
                "game".into(),
                "Game".into(),
                0
            )
            .await
            .unwrap_err(),
            "playtime_device_unknown"
        );
        db.clear_current_user().await.unwrap();
        fs::remove_dir_all(root).unwrap();
    }

    type SessionRow = (String, String, i64, i64, i64, String);

    async fn edit_fixture(device_id: &str, session_device: &str, tz: i64) -> (PathBuf, DbState) {
        let root = test_root();
        let db = DbState::default();
        db.set_device_id(device_id);
        db.set_current_user(&root, "100").await.unwrap();
        let session_device = session_device.to_owned();
        db.with_conn(move |connection| {
            connection
                .execute(
                    "INSERT INTO play_time(date_time, duration, game_id, migrated, session_id, device_id, started_at_utc, tz_offset_min)
                     VALUES ('2026-03-01T20:00:00', 600, 'game', NULL, 'original', ?1, 0, ?2)",
                    params![session_device, tz],
                )
                .map_err(|error| error.to_string())?;
            Ok(())
        })
        .await
        .unwrap();
        (root, db)
    }

    async fn session_rows(db: &DbState) -> Vec<SessionRow> {
        db.with_conn(|connection| {
            let mut statement = connection
                .prepare(
                    "SELECT session_id, date_time, duration, started_at_utc, tz_offset_min, device_id
                     FROM play_time ORDER BY date_time",
                )
                .map_err(|error| error.to_string())?;
            statement
                .query_map([], |row| {
                    Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?, row.get(5)?))
                })
                .map_err(|error| error.to_string())?
                .collect::<Result<Vec<_>, _>>()
                .map_err(|error| error.to_string())
        })
        .await
        .unwrap()
    }

    fn utc(date_time: &str) -> i64 {
        NaiveDateTime::parse_from_str(date_time, "%Y-%m-%dT%H:%M:%S")
            .unwrap()
            .and_utc()
            .timestamp()
    }

    #[tokio::test]
    async fn session_edit_keeps_the_sessions_offset_and_splits_at_midnight() {
        let local = "0123456789abcdef0123456789abcdef";
        let (root, db) = edit_fixture(local, local, -480).await;
        let result = db
            .update_session("original".into(), "2026-03-01T23:30:00".into(), 3600, None)
            .await
            .unwrap();
        assert_eq!(result["replacedRemote"], json!(false));
        let rows = session_rows(&db).await;
        assert_eq!(rows.len(), 2);
        // Wall-clock time is UTC-8 regardless of the editing host's zone.
        assert_eq!(result["sessionId"], json!(rows[0].0));
        assert_ne!(rows[0].0, "original");
        assert_eq!(
            (&rows[0].1, rows[0].2, rows[0].3, rows[0].4, &rows[0].5),
            (&"2026-03-01T23:30:00".to_owned(), 1800, utc("2026-03-02T07:30:00"), -480, &local.to_owned())
        );
        // Both pieces belong to one replacement group.
        assert_eq!(rows[0].0[..EDIT_GROUP_PREFIX_LEN], rows[1].0[..EDIT_GROUP_PREFIX_LEN]);
        assert_eq!(
            (&rows[1].1, rows[1].2, rows[1].3, rows[1].4),
            (&"2026-03-02T00:00:00".to_owned(), 1800, utc("2026-03-02T08:00:00"), -480)
        );
        db.clear_current_user().await.unwrap();
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn splits_a_session_at_the_local_day_boundary() {
        let day = chrono::NaiveDate::from_ymd_opt(2025, 1, 1).unwrap();
        let started = Local
            .from_local_datetime(&day.and_hms_opt(23, 59, 30).unwrap())
            .single()
            .unwrap()
            .timestamp();
        let boundary = Local
            .from_local_datetime(&day.succ_opt().unwrap().and_hms_opt(0, 0, 0).unwrap())
            .single()
            .unwrap()
            .timestamp();
        assert_eq!(
            split_intervals(started, boundary + 30).unwrap(),
            vec![(started, boundary), (boundary, boundary + 30)]
        );
    }
    #[tokio::test]
    async fn add_time_honors_pause_and_ignore_across_identity_members() {
        let root = test_root();
        let db = DbState::default();
        db.set_device_id("0123456789abcdef0123456789abcdef");
        db.set_current_user(&root, "100").await.unwrap();
        db.with_conn(|connection| {
            connection
                .execute_batch(
                    "INSERT INTO game_dict VALUES ('parent', 'Parent'), ('child', 'Child');
                     INSERT INTO game_association(parent_game_id, child_game_id)
                         VALUES ('parent', 'child');
                     INSERT INTO game_tracking_status(game_id, status)
                         VALUES ('parent', 'pause');",
                )
                .map_err(|error| error.to_string())
        })
        .await
        .unwrap();

        for status in ["pause", "ignore"] {
            let status = status.to_owned();
            db.with_conn(move |connection| {
                connection
                    .execute(
                        "UPDATE game_tracking_status SET status = ?1 WHERE game_id = 'parent'",
                        [status],
                    )
                    .map_err(|error| error.to_string())?;
                Ok(())
            })
            .await
            .unwrap();
            db.add_time(
                "100",
                1_700_000_000,
                1_700_000_060,
                "child".into(),
                "Child".into(),
                0,
            )
            .await
            .unwrap();
        }

        let count: i64 = db
            .with_conn(|connection| {
                connection
                    .query_row("SELECT COUNT(*) FROM play_time", [], |row| row.get(0))
                    .map_err(|error| error.to_string())
            })
            .await
            .unwrap();
        assert_eq!(count, 0);
        db.clear_current_user().await.unwrap();
        fs::remove_dir_all(root).unwrap();
    }

    #[tokio::test]
    async fn manual_time_correction_uses_component_totals_and_validates_inputs() {
        let root = test_root();
        let db = DbState::default();
        db.set_device_id("local-device");
        db.set_current_user(&root, "100").await.unwrap();
        db.with_conn(|connection| {
            connection
                .execute_batch(
                    "INSERT INTO game_dict VALUES ('parent', 'Parent'), ('child', 'Child');
                     INSERT INTO game_association(parent_game_id, child_game_id)
                         VALUES ('parent', 'child');
                     INSERT INTO play_time(date_time, duration, game_id, device_id)
                         VALUES ('2025-01-01T10:00:00', 7200, 'parent', 'local-device'),
                                ('2025-01-01T11:00:00', 36000, 'child', 'remote-device');",
                )
                .map_err(|error| error.to_string())
        })
        .await
        .unwrap();

        db.apply_manual_time_correction(vec![("parent".into(), "Parent".into(), 13.0 * 3600.0)])
            .await
            .unwrap();
        let total: f64 = db
            .with_conn(|connection| {
                connection
                    .query_row("SELECT SUM(duration) FROM play_time", [], |row| row.get(0))
                    .map_err(|error| error.to_string())
            })
            .await
            .unwrap();
        assert_eq!(total, 13.0 * 3600.0);

        db.set_device_id("");
        assert!(
            db.apply_manual_time_correction(vec![("parent".into(), "Parent".into(), 14.0 * 3600.0)])
                .await
                .is_err()
        );
        db.set_device_id("local-device");
        for invalid_total in [-1.0, f64::NAN, f64::INFINITY] {
            assert!(
                db.apply_manual_time_correction(vec![(
                    "parent".into(),
                    "Parent".into(),
                    invalid_total
                )])
                .await
                .is_err()
            );
        }
        let unchanged_total: f64 = db
            .with_conn(|connection| {
                connection
                    .query_row("SELECT SUM(duration) FROM play_time", [], |row| row.get(0))
                    .map_err(|error| error.to_string())
            })
            .await
            .unwrap();
        assert_eq!(unchanged_total, total);

        db.clear_current_user().await.unwrap();
        fs::remove_dir_all(root).unwrap();
    }

    fn local_timestamp(date: chrono::NaiveDate, hour: u32, minute: u32, second: u32) -> i64 {
        match Local.from_local_datetime(&date.and_hms_opt(hour, minute, second).unwrap()) {
            chrono::LocalResult::Single(value) => value.timestamp(),
            chrono::LocalResult::Ambiguous(first, second) => {
                first.timestamp().min(second.timestamp())
            }
            chrono::LocalResult::None => panic!("test time does not exist in the local timezone"),
        }
    }

    #[test]
    fn splits_each_day_of_a_multi_day_session() {
        let day = chrono::NaiveDate::from_ymd_opt(2025, 1, 1).unwrap();
        let started = local_timestamp(day, 12, 0, 0);
        let ended = local_timestamp(day.checked_add_days(Days::new(3)).unwrap(), 6, 0, 0);
        let boundaries = [
            local_timestamp(day.checked_add_days(Days::new(1)).unwrap(), 0, 0, 0),
            local_timestamp(day.checked_add_days(Days::new(2)).unwrap(), 0, 0, 0),
            local_timestamp(day.checked_add_days(Days::new(3)).unwrap(), 0, 0, 0),
        ];
        assert_eq!(
            split_intervals(started, ended).unwrap(),
            vec![
                (started, boundaries[0]),
                (boundaries[0], boundaries[1]),
                (boundaries[1], boundaries[2]),
                (boundaries[2], ended),
            ]
        );
    }

    #[test]
    fn splits_sessions_starting_one_second_before_midnight() {
        let day = chrono::NaiveDate::from_ymd_opt(2025, 1, 1).unwrap();
        let started = local_timestamp(day, 23, 59, 59);
        let boundary = local_timestamp(day.succ_opt().unwrap(), 0, 0, 0);
        assert_eq!(
            split_intervals(started, boundary + 1).unwrap(),
            vec![(started, boundary), (boundary, boundary + 1)]
        );
    }

    #[test]
    fn exact_midnight_end_does_not_create_an_empty_next_day_interval() {
        let day = chrono::NaiveDate::from_ymd_opt(2025, 1, 1).unwrap();
        let started = local_timestamp(day, 23, 0, 0);
        let boundary = local_timestamp(day.succ_opt().unwrap(), 0, 0, 0);
        assert_eq!(
            split_intervals(started, boundary).unwrap(),
            vec![(started, boundary)]
        );
    }

    #[test]
    fn missing_local_midnight_advances_to_first_valid_local_instant() {
        let midnight = chrono::NaiveDate::from_ymd_opt(2025, 3, 9)
            .unwrap()
            .and_hms_opt(0, 0, 0)
            .unwrap();
        let first_valid = midnight
            .checked_add_signed(chrono::Duration::hours(1))
            .unwrap();
        let timestamp = first_valid_local_timestamp(midnight, |local_time| {
            if *local_time < first_valid {
                chrono::LocalResult::None
            } else {
                chrono::LocalResult::Single(local_time.and_utc().timestamp())
            }
        })
        .unwrap();
        assert_eq!(timestamp, first_valid.and_utc().timestamp());
    }
    #[test]
    fn rejects_zero_or_negative_session_duration() {
        assert!(split_intervals(10, 10).is_err());
        assert!(split_intervals(11, 10).is_err());
    }

    #[tokio::test]
    async fn add_time_rejects_an_empty_game_id() {
        let root = test_root();
        let db = DbState::default();
        db.set_device_id("0123456789abcdef0123456789abcdef");
        db.set_current_user(&root, "100").await.unwrap();
        assert_eq!(
            db.add_time(
                "100",
                1_700_000_000,
                1_700_000_060,
                String::new(),
                "Game".into(),
                0,
            )
            .await
            .unwrap_err(),
            "game_id must be a non-empty string"
        );
        db.clear_current_user().await.unwrap();
        fs::remove_dir_all(root).unwrap();
    }
    #[tokio::test]
    async fn add_time_rejects_bad_timing_before_database_access() {
        let db = DbState::default();
        let started_at = 1_700_000_000;
        assert_eq!(
            db.add_time(
                "100",
                started_at,
                i64::MAX,
                "game".into(),
                "Game".into(),
                0,
            )
            .await
            .unwrap_err(),
            "Invalid ended_at timestamp"
        );
        assert!(split_intervals(started_at, started_at + 7 * 24 * 60 * 60).is_ok());
        assert_eq!(
            db.add_time(
                "100",
                started_at,
                started_at + 7 * 24 * 60 * 60 + 1,
                "game".into(),
                "Game".into(),
                0,
            )
            .await
            .unwrap_err(),
            "session duration exceeds 7 days"
        );
    }

    #[tokio::test]
    async fn delete_and_update_session_record_tombstones_and_handle_remote_rows() {
        let root = test_root();
        let db = DbState::default();
        db.set_device_id("local-device");
        db.set_current_user(&root, "100").await.unwrap();
        db.with_conn(|connection| {
            connection
                .execute_batch(
                    "INSERT INTO game_dict VALUES ('g1', 'Hades II');
                     INSERT INTO play_time(date_time, duration, game_id, migrated, session_id, device_id, started_at_utc, tz_offset_min)
                         VALUES ('2026-12-09T20:20:00', 4200, 'g1', NULL, 'sess-local', 'local-device', 1765311600, 0),
                                ('2026-12-09T10:15:00', 5100, 'g1', NULL, 'sess-remote', 'remote-device', 1765275300, 0);",
                )
                .map_err(|error| error.to_string())
        })
        .await
        .unwrap();

        // Every edit tombstones the old session_id and inserts a replacement owned by this device.
        let local_update = db
            .update_session("sess-local".into(), "2026-12-09T20:30:00".into(), 3600, None)
            .await
            .unwrap();
        assert_eq!(local_update["replacedRemote"], false);
        let local_id = local_update["sessionId"].as_str().unwrap().to_owned();
        assert_ne!(local_id, "sess-local");

        // Remote update also reports that the replaced row came from another device.
        let remote_update = db
            .update_session("sess-remote".into(), "2026-12-09T10:00:00".into(), 4800, None)
            .await
            .unwrap();
        assert_eq!(remote_update["replacedRemote"], true);
        let new_id = remote_update["sessionId"].as_str().unwrap().to_owned();
        assert_ne!(new_id, "sess-remote");

        // Deleting a session deletes the row and writes a tombstone.
        assert!(db.delete_session(local_id.clone()).await.unwrap());
        assert!(!db.delete_session(local_id.clone()).await.unwrap());

        let (remaining, tombstones): (Vec<String>, Vec<String>) = db
            .with_conn(|connection| {
                let remaining = connection
                    .prepare("SELECT session_id FROM play_time ORDER BY session_id")
                    .map_err(|error| error.to_string())?
                    .query_map([], |row| row.get(0))
                    .map_err(|error| error.to_string())?
                    .collect::<Result<Vec<_>, _>>()
                    .map_err(|error| error.to_string())?;
                let tombstones = connection
                    .prepare("SELECT session_id FROM play_time_tombstone ORDER BY session_id")
                    .map_err(|error| error.to_string())?
                    .query_map([], |row| row.get(0))
                    .map_err(|error| error.to_string())?
                    .collect::<Result<Vec<_>, _>>()
                    .map_err(|error| error.to_string())?;
                Ok((remaining, tombstones))
            })
            .await
            .unwrap();
        assert_eq!(remaining, vec![new_id.clone()]);
        let mut expected_tombstones = vec![local_id, "sess-local".to_owned(), "sess-remote".to_owned()];
        expected_tombstones.sort();
        assert_eq!(tombstones, expected_tombstones);

        // Deleting the game wipes remaining sessions, tombstones them, and prunes unreferenced game_dict.
        let deleted = db.delete_game("g1".into()).await.unwrap();
        assert_eq!(deleted, 1);
        let (rows_left, dict_left, tombstone_count): (i64, i64, i64) = db
            .with_conn(|connection| {
                Ok((
                    connection
                        .query_row("SELECT COUNT(*) FROM play_time", [], |r| r.get(0))
                        .map_err(|e| e.to_string())?,
                    connection
                        .query_row("SELECT COUNT(*) FROM game_dict", [], |r| r.get(0))
                        .map_err(|e| e.to_string())?,
                    connection
                        .query_row("SELECT COUNT(*) FROM play_time_tombstone", [], |r| r.get(0))
                        .map_err(|e| e.to_string())?,
                ))
            })
            .await
            .unwrap();
        assert_eq!((rows_left, dict_left, tombstone_count), (0, 0, 4));

        db.clear_current_user().await.unwrap();
        fs::remove_dir_all(root).unwrap();
    }
}
