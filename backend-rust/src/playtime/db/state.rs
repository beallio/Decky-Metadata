use chrono::{Days, Local, TimeZone};
use ring::rand::{SecureRandom, SystemRandom};
use rusqlite::{Connection, OptionalExtension, params};
use std::{
    fs,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::sync::{Mutex as AsyncMutex, Notify};

#[derive(Default)]
struct ActiveAccount {
    steam_id: Option<String>,
    connection: Option<Connection>,
}

#[derive(Clone)]
pub struct DbState {
    active: Arc<Mutex<ActiveAccount>>,
    switch: Arc<AsyncMutex<()>>,
    device_id: Arc<Mutex<String>>,
    write_notify: Arc<Notify>,
}

impl Default for DbState {
    fn default() -> Self {
        Self {
            active: Arc::new(Mutex::new(ActiveAccount::default())),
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
        self.active
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .steam_id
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
        tokio::task::spawn_blocking(move || {
            let active = active
                .lock()
                .map_err(|_| "playtime_db_lock_poisoned".to_owned())?;
            if let Some(expected) = expected_user {
                if active.steam_id.as_deref() != Some(expected.as_str()) {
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

        let mut active = self
            .active
            .lock()
            .map_err(|_| "playtime_db_lock_poisoned".to_owned())?;
        if let Some(previous) = active.connection.as_ref() {
            checkpoint(previous)?;
        }
        active.connection = Some(connection);
        active.steam_id = Some(steam_id);
        drop(active);
        self.write_notify.notify_one();
        Ok(())
    }

    pub async fn clear_current_user(&self) -> Result<(), String> {
        let _switch = self.switch.lock().await;
        let mut active = self
            .active
            .lock()
            .map_err(|_| "playtime_db_lock_poisoned".to_owned())?;
        let checkpoint_result = active.connection.as_ref().map(checkpoint).transpose();
        active.connection.take();
        active.steam_id.take();
        drop(active);
        self.write_notify.notify_one();
        checkpoint_result.map(|_| ())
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
                let status: Option<String> = tx
                    .query_row(
                        "SELECT status FROM game_tracking_status WHERE game_id = ?1",
                        [&game_id],
                        |row| row.get(0),
                    )
                    .optional()
                    .map_err(|error| error.to_string())?;
                if status.as_deref() == Some("ignore") {
                    tx.commit().map_err(|error| error.to_string())?;
                    return Ok(());
                }
                let intervals = split_intervals(started_at, ended_at)?;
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
        let result = self
            .with_conn(move |connection| {
                let now = Local::now();
                let date_time = now.naive_local().format("%Y-%m-%dT%H:%M:%S%.f").to_string();
                let started_at = now.timestamp();
                let tz_offset_min = i64::from(now.offset().local_minus_utc() / 60);
                let tx = connection
                    .unchecked_transaction()
                    .map_err(|error| error.to_string())?;
                for (game_id, game_name, new_total) in entries {
                    tx.execute(
                        "INSERT INTO game_dict(game_id, name) VALUES (?1, ?2)
                     ON CONFLICT(game_id) DO UPDATE SET name = excluded.name
                     WHERE game_dict.name IS NOT excluded.name",
                        params![game_id, game_name],
                    )
                    .map_err(|error| error.to_string())?;
                    let current_total: f64 = tx
                        .query_row(
                            "SELECT COALESCE(SUM(duration), 0) FROM play_time WHERE game_id = ?1",
                            [&game_id],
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

fn split_intervals(started_at: i64, ended_at: i64) -> Result<Vec<(i64, i64)>, String> {
    let start = Local
        .timestamp_opt(started_at, 0)
        .single()
        .ok_or_else(|| "Invalid started_at timestamp".to_owned())?;
    let next_day = start
        .date_naive()
        .checked_add_days(Days::new(1))
        .and_then(|date| date.and_hms_opt(0, 0, 0))
        .ok_or_else(|| "Invalid local date".to_owned())?;
    let boundary = match Local.from_local_datetime(&next_day) {
        chrono::LocalResult::Single(value) => value.timestamp(),
        chrono::LocalResult::Ambiguous(first, second) => first.timestamp().min(second.timestamp()),
        chrono::LocalResult::None => return Err("Invalid local midnight".to_owned()),
    };
    if started_at < boundary - 1 && ended_at > boundary - 1 {
        Ok(vec![(started_at, boundary), (boundary, ended_at)])
    } else {
        Ok(vec![(started_at, ended_at)])
    }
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
    let session_id = random_session_id()?;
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

fn random_session_id() -> Result<String, String> {
    let mut bytes = [0_u8; 16];
    SystemRandom::new()
        .fill(&mut bytes)
        .map_err(|_| "Unable to generate PlayTime session id".to_owned())?;
    let mut id = String::with_capacity(32);
    for byte in bytes {
        use std::fmt::Write;
        write!(&mut id, "{byte:02x}").map_err(|error| error.to_string())?;
    }
    Ok(id)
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
            "CREATE TABLE migration (id INT PRIMARY KEY); INSERT INTO migration VALUES (12);",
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
}
