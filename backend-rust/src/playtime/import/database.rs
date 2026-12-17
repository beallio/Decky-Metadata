use crate::playtime::db::{self, DbState, db_path};
#[cfg(test)]
use ring::digest::{SHA256, digest};
use rusqlite::{Connection, OpenFlags, OptionalExtension, Row, backup::Backup, params};
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    fs::{self, OpenOptions},
    io::Write,
    path::{Path, PathBuf},
    sync::atomic::{AtomicU64, Ordering},
    time::{Duration, SystemTime, UNIX_EPOCH},
};

const NOT_ACTIVE_CONNECTION: &str = "playtime_import_not_active_connection";
static NEXT_TEMP_FILE: AtomicU64 = AtomicU64::new(0);
static LEGACY_IMPORT_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
const LEGACY_CLAIM_FILE: &str = "legacy-root-claim.json";

#[derive(serde::Deserialize, serde::Serialize)]
struct LegacyClaim {
    target: String,
    #[serde(default = "imported_state")]
    state: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    reserved_at: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    rows: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    claimed_at: Option<i64>,
}

fn imported_state() -> String {
    "imported".to_owned()
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum FailurePoint {
    AfterReservation,
    AfterMerge,
}

fn reserve_legacy_claim(runtime_root: &Path, target: &str) -> Result<(), String> {
    fs::create_dir_all(runtime_root).map_err(database_error)?;
    let claim_path = legacy_claim_path(runtime_root);
    let temp_path = runtime_root.join(format!(
        ".{LEGACY_CLAIM_FILE}.{}-{}.tmp",
        std::process::id(),
        NEXT_TEMP_FILE.fetch_add(1, Ordering::Relaxed)
    ));
    let claim = LegacyClaim {
        target: target.to_owned(),
        state: "reserved".to_owned(),
        reserved_at: Some(now()),
        rows: None,
        claimed_at: None,
    };
    let result = (|| {
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temp_path)
            .map_err(database_error)?;
        file.write_all(&serde_json::to_vec(&claim).map_err(database_error)?)
            .map_err(database_error)?;
        file.sync_all().map_err(database_error)?;
        drop(file);
        fs::hard_link(&temp_path, &claim_path).map_err(database_error)?;
        fs::File::open(runtime_root)
            .and_then(|directory| directory.sync_all())
            .map_err(database_error)
    })();
    let _ = fs::remove_file(temp_path);
    result
}

fn finalize_legacy_claim(runtime_root: &Path, target: &str, rows: i64) -> Result<(), String> {
    let claim_path = legacy_claim_path(runtime_root);
    let temp_path = runtime_root.join(format!(
        ".{LEGACY_CLAIM_FILE}.{}-{}.tmp",
        std::process::id(),
        NEXT_TEMP_FILE.fetch_add(1, Ordering::Relaxed)
    ));
    let claim = LegacyClaim {
        target: target.to_owned(),
        state: "imported".to_owned(),
        reserved_at: None,
        rows: Some(rows),
        claimed_at: Some(now()),
    };
    let result = (|| {
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temp_path)
            .map_err(database_error)?;
        file.write_all(&serde_json::to_vec(&claim).map_err(database_error)?)
            .map_err(database_error)?;
        file.sync_all().map_err(database_error)?;
        drop(file);
        fs::rename(&temp_path, &claim_path).map_err(database_error)?;
        fs::File::open(runtime_root)
            .and_then(|directory| directory.sync_all())
            .map_err(database_error)
    })();
    let _ = fs::remove_file(temp_path);
    result
}

fn legacy_import_rows(runtime_root: &Path, target: &str) -> Result<Option<i64>, String> {
    let path = db_path(runtime_root, target);
    if !path.is_file() {
        return Ok(None);
    }
    let connection = Connection::open(&path).map_err(database_error)?;
    connection
        .busy_timeout(Duration::from_secs(5))
        .map_err(database_error)?;
    if !has_import_log(&connection, "legacy-root")? {
        return Ok(None);
    }
    connection
        .query_row(
            "SELECT rows FROM playtime_import_log WHERE source_key = 'legacy-root'",
            [],
            |row| row.get(0),
        )
        .optional()
        .map_err(database_error)
}

fn legacy_claim_path(runtime_root: &Path) -> PathBuf {
    runtime_root.join(LEGACY_CLAIM_FILE)
}

fn read_legacy_claim(runtime_root: &Path) -> Result<Option<LegacyClaim>, String> {
    let bytes = match fs::read(legacy_claim_path(runtime_root)) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(database_error(error)),
    };
    serde_json::from_slice(&bytes)
        .map(Some)
        .map_err(database_error)
}

fn database_error(error: impl std::fmt::Display) -> String {
    error.to_string()
}



fn standalone_root(runtime_root: &Path) -> Option<PathBuf> {
    runtime_root
        .parent()?
        .parent()
        .map(|plugin_data_root| plugin_data_root.join("SDH-PlayTime"))
}

fn valid_steam_id(value: &str) -> bool {
    !value.is_empty() && value.bytes().all(|byte| byte.is_ascii_digit())
}

fn read_only_uri(path: &Path) -> String {
    let mut uri = String::from("file:");
    for byte in path.to_string_lossy().bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'/' | b'.' | b'_' | b'-' | b'~' | b':') {
            uri.push(byte as char);
        } else {
            uri.push_str(&format!("%{byte:02X}"));
        }
    }
    uri.push_str("?mode=ro");
    // Immutable mode ignores WAL records, so only use it without any journal sidecars.
    let has_sidecars = ["-wal", "-shm", "-journal"].into_iter().any(|suffix| {
        let mut sidecar = path.as_os_str().to_os_string();
        sidecar.push(suffix);
        Path::new(&sidecar).is_file()
    });
    if !has_sidecars {
        uri.push_str("&immutable=1");
    }
    uri
}
fn source_needs_snapshot(source_path: &Path) -> bool {
    let sidecar_exists = |suffix: &str| {
        let mut sidecar = source_path.as_os_str().to_os_string();
        sidecar.push(suffix);
        Path::new(&sidecar).is_file()
    };
    (sidecar_exists("-wal") && !sidecar_exists("-shm")) || sidecar_exists("-journal")
}

struct TempSnapshot {
    path: PathBuf,
}

impl TempSnapshot {
    fn create(runtime_root: &Path) -> Result<Self, String> {
        let directory = runtime_root.join("import-tmp");
        fs::create_dir_all(&directory).map_err(database_error)?;
        loop {
            let id = NEXT_TEMP_FILE.fetch_add(1, Ordering::Relaxed);
            let path = directory.join(format!(".playtime-import-{}-{id}.db", std::process::id()));
            match fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&path)
            {
                Ok(_) => return Ok(Self { path }),
                Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => continue,
                Err(error) => return Err(database_error(error)),
            }
        }
    }
}

impl Drop for TempSnapshot {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.path);
        for suffix in ["-wal", "-shm", "-journal"] {
            let mut sidecar = self.path.as_os_str().to_os_string();
            sidecar.push(suffix);
            let _ = fs::remove_file(PathBuf::from(sidecar));
        }
    }
}

fn snapshot_source(source_path: &Path, runtime_root: &Path) -> Result<TempSnapshot, String> {
    let snapshot = TempSnapshot::create(runtime_root)?;
    {
        let mut wal_path = source_path.as_os_str().to_os_string();
        wal_path.push("-wal");
        let wal_path = PathBuf::from(wal_path);
        let mut shm_path = source_path.as_os_str().to_os_string();
        shm_path.push("-shm");
        let shm_path = PathBuf::from(shm_path);
        let mut journal_path = source_path.as_os_str().to_os_string();
        journal_path.push("-journal");
        let journal_path = PathBuf::from(journal_path);
        let copy_sidecars = (wal_path.is_file() && !shm_path.is_file()) || journal_path.is_file();
        let copied_source = if copy_sidecars {
            let copy = TempSnapshot::create(runtime_root)?;
            fs::copy(source_path, &copy.path).map_err(database_error)?;
            for sidecar in [&wal_path, &journal_path] {
                if sidecar.is_file() {
                    let mut destination = copy.path.as_os_str().to_os_string();
                    destination.push(if sidecar == &wal_path {
                        "-wal"
                    } else {
                        "-journal"
                    });
                    fs::copy(sidecar, PathBuf::from(destination)).map_err(database_error)?;
                }
            }
            Some(copy)
        } else {
            None
        };
        let source = if let Some(copy) = &copied_source {
            Connection::open(&copy.path).map_err(database_error)?
        } else {
            Connection::open_with_flags(
                read_only_uri(source_path),
                OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_URI,
            )
            .map_err(database_error)?
        };
        source
            .busy_timeout(Duration::from_secs(5))
            .map_err(database_error)?;
        let mut destination = Connection::open(&snapshot.path).map_err(database_error)?;
        let backup = Backup::new(&source, &mut destination).map_err(database_error)?;
        backup
            .run_to_completion(i32::MAX, Duration::from_millis(25), None)
            .map_err(database_error)?;
        drop(copied_source);
    }
    Ok(snapshot)
}

fn quick_check(connection: &Connection) -> Result<(), String> {
    let result: String = connection
        .query_row("PRAGMA quick_check", [], |row| row.get(0))
        .map_err(database_error)?;
    if result != "ok" {
        return Err(format!("SQLite quick_check failed: {result}"));
    }
    Ok(())
}

fn integrity_check(connection: &Connection) -> Result<(), String> {
    quick_check(connection)?;
    let mut statement = connection
        .prepare("PRAGMA foreign_key_check")
        .map_err(database_error)?;
    let mut rows = statement.query([]).map_err(database_error)?;
    if rows.next().map_err(database_error)?.is_some() {
        return Err("SQLite foreign_key_check failed".to_owned());
    }
    Ok(())
}

fn check_rows(
    connection: &Connection,
    query: &str,
    check: impl FnMut(&Row<'_>) -> rusqlite::Result<()>,
) -> Result<(), String> {
    let mut statement = connection.prepare(query).map_err(database_error)?;
    let rows = statement.query_map([], check).map_err(database_error)?;
    for row in rows {
        row.map_err(database_error)?;
    }
    Ok(())
}

fn validate_import_source(connection: &Connection) -> Result<(), String> {
    integrity_check(connection)?;
    check_rows(
        connection,
        "SELECT date_time, duration, game_id, migrated, session_id, device_id, started_at_utc, tz_offset_min FROM play_time",
        |row| {
            let _: Option<String> = row.get(0)?;
            let _: rusqlite::types::Value = row.get(1)?;
            let _: Option<String> = row.get(2)?;
            let _: Option<String> = row.get(3)?;
            let _: String = row.get(4)?;
            let _: String = row.get(5)?;
            let _: Option<i64> = row.get(6)?;
            let _: Option<i64> = row.get(7)?;
            Ok(())
        },
    )?;
    check_rows(connection, "SELECT game_id, name FROM game_dict", |row| {
        let _: String = row.get(0)?;
        let _: Option<String> = row.get(1)?;
        Ok(())
    })?;
    check_rows(
        connection,
        "SELECT game_id, checksum, algorithm, chunk_size, created_at, updated_at FROM game_file_checksum",
        |row| {
            let _: String = row.get(0)?;
            let _: String = row.get(1)?;
            let _: String = row.get(2)?;
            let _: i64 = row.get(3)?;
            let _: Option<String> = row.get(4)?;
            let _: Option<String> = row.get(5)?;
            Ok(())
        },
    )?;
    check_rows(
        connection,
        "SELECT game_id, status, updated_at FROM game_tracking_status",
        |row| {
            let _: String = row.get(0)?;
            let _: String = row.get(1)?;
            let _: Option<String> = row.get(2)?;
            Ok(())
        },
    )?;
    check_rows(
        connection,
        "SELECT parent_game_id, child_game_id, created_at FROM game_association",
        |row| {
            let _: String = row.get(0)?;
            let _: String = row.get(1)?;
            let _: Option<String> = row.get(2)?;
            Ok(())
        },
    )
}

fn prepare_source(
    source_path: &Path,
    runtime_root: &Path,
    device_id: &str,
) -> Result<TempSnapshot, String> {
    let snapshot = snapshot_source(source_path, runtime_root)?;
    {
        let connection = Connection::open(&snapshot.path).map_err(database_error)?;
        db::migrate(&connection, device_id)?;
        validate_import_source(&connection)?;
    }
    Ok(snapshot)
}

fn source_stats(connection: &Connection) -> Result<(i64, i64, Option<String>), String> {
    let sessions = connection
        .query_row("SELECT count(*) FROM play_time", [], |row| row.get(0))
        .map_err(database_error)?;
    let games = connection
        .query_row("SELECT count(*) FROM game_dict", [], |row| row.get(0))
        .map_err(database_error)?;
    let last_played = connection
        .query_row("SELECT max(date_time) FROM play_time", [], |row| row.get(0))
        .map_err(database_error)?;
    Ok((sessions, games, last_played))
}

fn has_import_log(connection: &Connection, source_key: &str) -> Result<bool, String> {
    let exists: bool = connection
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'playtime_import_log')",
            [],
            |row| row.get(0),
        )
        .map_err(database_error)?;
    if !exists {
        return Ok(false);
    }
    connection
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM playtime_import_log WHERE source_key = ?1)",
            [source_key],
            |row| row.get(0),
        )
        .map_err(database_error)
}

fn already_imported(runtime_root: &Path, steam_id: &str) -> Result<bool, String> {
    let path = db_path(runtime_root, steam_id);
    if !path.is_file() {
        return Ok(false);
    }
    let connection = Connection::open(&path).map_err(database_error)?;
    connection
        .busy_timeout(Duration::from_secs(5))
        .map_err(database_error)?;
    has_import_log(&connection, steam_id)
}

pub fn scan(runtime_root: &Path) -> Result<Value, String> {
    let Some(source_root) = standalone_root(runtime_root) else {
        return Ok(json!({"available": false, "accounts": [], "legacy": null}));
    };
    let available = source_root.is_dir();
    let mut accounts = Vec::new();
    if available {
        let users = source_root.join("users");
        match fs::read_dir(&users) {
            Ok(entries) => {
                let mut entries = entries
                    .map(|entry| entry.map_err(database_error))
                    .collect::<Result<Vec<_>, _>>()?;
                entries.sort_by_key(|entry| entry.file_name());
                for entry in entries {
                    let steam_id = entry.file_name().to_string_lossy().into_owned();
                    let source_path = entry.path().join("storage.db");
                    if !valid_steam_id(&steam_id)
                        || !entry.file_type().map_err(database_error)?.is_dir()
                        || !source_path.is_file()
                    {
                        continue;
                    }
                    let result = (|| {
                        let snapshot = source_needs_snapshot(&source_path)
                            .then(|| snapshot_source(&source_path, runtime_root))
                            .transpose()?;
                        let connection = if let Some(snapshot) = &snapshot {
                            Connection::open(&snapshot.path)
                        } else {
                            Connection::open_with_flags(
                                read_only_uri(&source_path),
                                OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_URI,
                            )
                        }
                        .map_err(database_error)?;
                        connection
                            .busy_timeout(Duration::from_secs(5))
                            .map_err(database_error)?;
                        let (sessions, games, last_played) = source_stats(&connection)?;
                        Ok::<_, String>((sessions, games, last_played))
                    })();
                    if let Ok((sessions, games, last_played)) = result {
                        accounts.push(json!({
                            "steam_id": steam_id,
                            "sessions": sessions,
                            "games": games,
                            "last_played": last_played,
                            "already_imported": already_imported(runtime_root, &steam_id).unwrap_or(false)
                        }));
                    }
                }
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(database_error(error)),
        }
    }
    let claim = read_legacy_claim(runtime_root)?;
    let legacy_path = source_root.join("storage.db");
    let legacy = if legacy_path.is_file() {
        (|| {
            let snapshot = source_needs_snapshot(&legacy_path)
                .then(|| snapshot_source(&legacy_path, runtime_root))
                .transpose()?;
            let connection = if let Some(snapshot) = &snapshot {
                Connection::open(&snapshot.path)
            } else {
                Connection::open_with_flags(
                    read_only_uri(&legacy_path),
                    OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_URI,
                )
            }
            .map_err(database_error)?;
            connection
                .busy_timeout(Duration::from_secs(5))
                .map_err(database_error)?;
            quick_check(&connection)?;
            let (sessions, games, _) = source_stats(&connection)?;
            let legacy_already_imported = claim.as_ref().is_some_and(|claim| {
                claim.state == "imported"
                    || legacy_import_rows(runtime_root, &claim.target)
                        .ok()
                        .flatten()
                        .is_some()
            });
            Ok::<_, String>(json!({
                "present": true,
                "sessions": sessions,
                "games": games,
                "claimed_by": claim.map(|claim| claim.target),
                "already_imported": legacy_already_imported
            }))
        })()
        .unwrap_or(Value::Null)
    } else {
        Value::Null
    };
    Ok(json!({"available": available, "accounts": accounts, "legacy": legacy}))
}

#[derive(Clone, Copy)]
struct MergeResult {
    rows: i64,
    already_imported: bool,
}

fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs() as i64
}

fn duration_dedup_key(value: &rusqlite::types::Value) -> String {
    match value {
        rusqlite::types::Value::Null => "null".to_owned(),
        rusqlite::types::Value::Integer(n) => format!("i:{n}"),
        rusqlite::types::Value::Real(f) => format!("r:{f}"),
        rusqlite::types::Value::Text(text) => format!("t:{text}"),
        rusqlite::types::Value::Blob(bytes) => format!("b:{}", bytes.len()),
    }
}

fn existing_session_counts(
    connection: &Connection,
) -> Result<HashMap<(Option<String>, Option<String>, String, Option<String>), usize>, String> {
    let mut counts = HashMap::new();
    let mut statement = connection
        .prepare("SELECT game_id, date_time, duration, migrated FROM play_time")
        .map_err(database_error)?;
    let mut rows = statement.query([]).map_err(database_error)?;
    while let Some(row) = rows.next().map_err(database_error)? {
        let game_id: Option<String> = row.get(0).map_err(database_error)?;
        let date_time: Option<String> = row.get(1).map_err(database_error)?;
        let duration: rusqlite::types::Value = row.get(2).map_err(database_error)?;
        let migrated: Option<String> = row.get(3).map_err(database_error)?;
        let key = (game_id, date_time, duration_dedup_key(&duration), migrated);
        *counts.entry(key).or_insert(0) += 1;
    }
    Ok(counts)
}

fn merge_snapshot(
    target: &Connection,
    snapshot_path: &Path,
    source_key: &str,
    source_path: &Path,
) -> Result<MergeResult, String> {
    let source = Connection::open_with_flags(snapshot_path, OpenFlags::SQLITE_OPEN_READ_ONLY)
        .map_err(database_error)?;
    let transaction = target.unchecked_transaction().map_err(database_error)?;
    transaction
        .execute_batch(
            "CREATE TABLE IF NOT EXISTS playtime_import_log(
                source_key TEXT PRIMARY KEY,
                source_path TEXT,
                rows INTEGER,
                imported_at INTEGER
            )",
        )
        .map_err(database_error)?;
    if let Some(rows) = transaction
        .query_row(
            "SELECT rows FROM playtime_import_log WHERE source_key = ?1",
            [source_key],
            |row| row.get::<_, i64>(0),
        )
        .optional()
        .map_err(database_error)?
    {
        transaction.commit().map_err(database_error)?;
        return Ok(MergeResult {
            rows,
            already_imported: true,
        });
    }

    {
        let mut statement = source
            .prepare("SELECT game_id, name FROM game_dict")
            .map_err(database_error)?;
        let mut rows = statement.query([]).map_err(database_error)?;
        while let Some(row) = rows.next().map_err(database_error)? {
            let game_id: String = row.get(0).map_err(database_error)?;
            let name: Option<String> = row.get(1).map_err(database_error)?;
            transaction
                .execute(
                    "INSERT OR IGNORE INTO game_dict(game_id, name) VALUES (?1, ?2)",
                    params![game_id, name],
                )
                .map_err(database_error)?;
        }
    }
    {
        let mut statement = source
            .prepare(
                "SELECT game_id, checksum, algorithm, chunk_size, created_at, updated_at FROM game_file_checksum",
            )
            .map_err(database_error)?;
        let mut rows = statement.query([]).map_err(database_error)?;
        while let Some(row) = rows.next().map_err(database_error)? {
            let game_id: String = row.get(0).map_err(database_error)?;
            let checksum: String = row.get(1).map_err(database_error)?;
            let algorithm: String = row.get(2).map_err(database_error)?;
            let chunk_size: i64 = row.get(3).map_err(database_error)?;
            let created_at: Option<String> = row.get(4).map_err(database_error)?;
            let updated_at: Option<String> = row.get(5).map_err(database_error)?;
            transaction
                .execute(
                    "INSERT OR IGNORE INTO game_file_checksum(game_id, checksum, algorithm, chunk_size, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                    params![game_id, checksum, algorithm, chunk_size, created_at, updated_at],
                )
                .map_err(database_error)?;
        }
    }
    {
        let mut statement = source
            .prepare("SELECT game_id, status, updated_at FROM game_tracking_status")
            .map_err(database_error)?;
        let mut rows = statement.query([]).map_err(database_error)?;
        while let Some(row) = rows.next().map_err(database_error)? {
            let game_id: String = row.get(0).map_err(database_error)?;
            let status: String = row.get(1).map_err(database_error)?;
            let updated_at: Option<String> = row.get(2).map_err(database_error)?;
            transaction
                .execute(
                    "INSERT OR IGNORE INTO game_tracking_status(game_id, status, updated_at) VALUES (?1, ?2, ?3)",
                    params![game_id, status, updated_at],
                )
                .map_err(database_error)?;
        }
    }
    {
        let mut statement = source
            .prepare("SELECT parent_game_id, child_game_id, created_at FROM game_association")
            .map_err(database_error)?;
        let mut rows = statement.query([]).map_err(database_error)?;
        while let Some(row) = rows.next().map_err(database_error)? {
            let parent_game_id: String = row.get(0).map_err(database_error)?;
            let child_game_id: String = row.get(1).map_err(database_error)?;
            let created_at: Option<String> = row.get(2).map_err(database_error)?;
            transaction
                .execute(
                    "INSERT OR IGNORE INTO game_association(parent_game_id, child_game_id, created_at) VALUES (?1, ?2, ?3)",
                    params![parent_game_id, child_game_id, created_at],
                )
                .map_err(database_error)?;
        }
    }
    let mut existing_sessions = existing_session_counts(&transaction)?;
    let mut imported_rows = 0_i64;
    {
        let mut insert_session = transaction
            .prepare(
                "INSERT OR IGNORE INTO play_time(date_time, duration, game_id, migrated, session_id, device_id, started_at_utc, tz_offset_min) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            )
            .map_err(database_error)?;
        let mut statement = source
            .prepare(
                "SELECT date_time, duration, game_id, migrated, session_id, device_id, started_at_utc, tz_offset_min FROM play_time",
            )
            .map_err(database_error)?;
        let mut rows = statement.query([]).map_err(database_error)?;
        while let Some(row) = rows.next().map_err(database_error)? {
            let date_time: Option<String> = row.get(0).map_err(database_error)?;
            let duration: rusqlite::types::Value = row.get(1).map_err(database_error)?;
            let game_id: Option<String> = row.get(2).map_err(database_error)?;
            let migrated: Option<String> = row.get(3).map_err(database_error)?;
            let session_id: String = row.get(4).map_err(database_error)?;
            let device_id: String = row.get(5).map_err(database_error)?;
            let started_at_utc: Option<i64> = row.get(6).map_err(database_error)?;
            let tz_offset_min: Option<i64> = row.get(7).map_err(database_error)?;
            // SDH-PlayTime copies legacy storage.db into users/<steam_id>/storage.db on upgrade,
            // and migrating each snapshot independently assigns distinct session_ids to identical
            // historical rows. Skip rows already present in target before this merge.
            let key = (
                game_id.clone(),
                date_time.clone(),
                duration_dedup_key(&duration),
                migrated.clone(),
            );
            if let Some(remaining) = existing_sessions.get_mut(&key) {
                if *remaining > 0 {
                    *remaining -= 1;
                    continue;
                }
            }
            imported_rows += insert_session
                .execute(params![
                    date_time,
                    duration,
                    game_id,
                    migrated,
                    session_id,
                    device_id,
                    started_at_utc,
                    tz_offset_min
                ])
                .map_err(database_error)? as i64;
        }
    }
    transaction
        .execute(
            "INSERT INTO playtime_import_log(source_key, source_path, rows, imported_at) VALUES (?1, ?2, ?3, ?4)",
            params![source_key, source_path.to_string_lossy(), imported_rows, now()],
        )
        .map_err(database_error)?;
    transaction.commit().map_err(database_error)?;
    Ok(MergeResult {
        rows: imported_rows,
        already_imported: false,
    })
}

fn merge_direct(
    target_path: &Path,
    snapshot_path: &Path,
    source_key: &str,
    source_path: &Path,
    device_id: &str,
) -> Result<MergeResult, String> {
    let parent = target_path
        .parent()
        .ok_or_else(|| "Invalid PlayTime database path".to_owned())?;
    fs::create_dir_all(parent).map_err(database_error)?;
    let target = Connection::open(target_path).map_err(database_error)?;
    target
        .busy_timeout(Duration::from_secs(5))
        .map_err(database_error)?;
    target
        .execute_batch(
            "PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON;",
        )
        .map_err(database_error)?;
    db::migrate(&target, device_id)?;
    merge_snapshot(&target, snapshot_path, source_key, source_path)
}

fn is_target_connection(connection: &Connection, target_path: &Path) -> Result<bool, String> {
    let active_path: String = connection
        .query_row("PRAGMA database_list", [], |row| row.get(2))
        .map_err(database_error)?;
    Ok(!active_path.is_empty() && Path::new(&active_path) == target_path)
}

#[derive(Clone)]
struct SourceRequest {
    source_key: String,
    target: String,
    source_path: Option<PathBuf>,
}

fn report(source: &str, target: &str, rows: i64, status: &str) -> Value {
    json!({"source": source, "target": target, "rows": rows, "status": status})
}

async fn import_one(
    runtime_root: &Path,
    db_state: &DbState,
    request: SourceRequest,
    device_id: &str,
    reserve_legacy: bool,
    failure: Option<FailurePoint>,
) -> Result<Value, String> {
    let Some(source_path) = request.source_path.as_ref() else {
        return Ok(report(&request.source_key, &request.target, 0, "not_found"));
    };
    if !source_path.is_file() {
        return Ok(report(&request.source_key, &request.target, 0, "not_found"));
    }
    let source_path = source_path.clone();
    let runtime_for_snapshot = runtime_root.to_path_buf();
    let device_for_snapshot = device_id.to_owned();
    let snapshot = tokio::task::spawn_blocking(move || {
        prepare_source(&source_path, &runtime_for_snapshot, &device_for_snapshot)
    })
    .await
    .map_err(database_error)?;
    let snapshot = match snapshot {
        Ok(snapshot) => snapshot,
        Err(_) => return Ok(report(&request.source_key, &request.target, 0, "invalid")),
    };
    if reserve_legacy {
        reserve_legacy_claim(runtime_root, &request.target)?;
        if failure == Some(FailurePoint::AfterReservation) {
            return Err("injected failure after legacy claim reservation".to_owned());
        }
    }

    let target_path = db_path(runtime_root, &request.target);
    let snapshot_path = snapshot.path.clone();
    let source_path = request.source_path.expect("source path checked above");
    let source_key = request.source_key.clone();
    let target = request.target.clone();
    let target_for_active = target_path.clone();
    let snapshot_for_active = snapshot_path.clone();
    let source_for_active = source_path.clone();
    let key_for_active = source_key.clone();
    let active_result = db_state
        .with_conn(move |connection| {
            if !is_target_connection(connection, &target_for_active)? {
                return Err(NOT_ACTIVE_CONNECTION.to_owned());
            }
            merge_snapshot(
                connection,
                &snapshot_for_active,
                &key_for_active,
                &source_for_active,
            )
        })
        .await;
    let result = match active_result {
        Ok(result) => Ok(result),
        Err(error) if error == NOT_ACTIVE_CONNECTION || error == "playtime_no_current_user" => {
            let target_path = target_path.clone();
            let snapshot_path = snapshot_path.clone();
            let source_key = source_key.clone();
            let source_path = source_path.clone();
            let device_id = device_id.to_owned();
            tokio::task::spawn_blocking(move || {
                merge_direct(
                    &target_path,
                    &snapshot_path,
                    &source_key,
                    &source_path,
                    &device_id,
                )
            })
            .await
            .map_err(database_error)?
        }
        Err(error) => return Err(error),
    }?;
    if reserve_legacy && failure == Some(FailurePoint::AfterMerge) {
        return Err("injected failure after legacy merge".to_owned());
    }
    let status = if result.already_imported {
        "already_imported"
    } else {
        "imported"
    };
    Ok(report(&request.source_key, &target, result.rows, status))
}

pub async fn run(
    runtime_root: &Path,
    db_state: &DbState,
    accounts: Vec<String>,
    legacy_target: Option<String>,
    device_id: &str,
) -> Result<Value, String> {
    run_impl(runtime_root, db_state, accounts, legacy_target, device_id, None).await
}

#[cfg(test)]
async fn run_with_failure(
    runtime_root: &Path,
    db_state: &DbState,
    legacy_target: Option<String>,
    device_id: &str,
    failure: Option<FailurePoint>,
) -> Result<Value, String> {
    run_impl(
        runtime_root,
        db_state,
        Vec::new(),
        legacy_target,
        device_id,
        failure,
    )
    .await
}

async fn run_impl(
    runtime_root: &Path,
    db_state: &DbState,
    accounts: Vec<String>,
    legacy_target: Option<String>,
    device_id: &str,
    failure: Option<FailurePoint>,
) -> Result<Value, String> {
    let _guard = LEGACY_IMPORT_LOCK.lock().await;
    if device_id.is_empty() {
        return Err("playtime_device_unknown".to_owned());
    }
    let root = standalone_root(runtime_root);
    let mut requests = accounts
        .into_iter()
        .map(|steam_id| SourceRequest {
            source_key: steam_id.clone(),
            target: steam_id.clone(),
            source_path: root
                .as_ref()
                .map(|root| root.join("users").join(&steam_id).join("storage.db")),
        })
        .collect::<Vec<_>>();
    if let Some(target) = legacy_target {
        requests.push(SourceRequest {
            source_key: "legacy-root".to_owned(),
            target,
            source_path: root.map(|root| root.join("storage.db")),
        });
    }
    let mut sources = Vec::with_capacity(requests.len());
    for request in requests {
        if request.source_key == "legacy-root" {
            let reserve = match read_legacy_claim(runtime_root)? {
                Some(claim) if claim.target != request.target => {
                    sources.push(json!({
                        "source": "legacy-root",
                        "target": request.target,
                        "rows": 0,
                        "status": "claimed_by_other",
                        "claimed_by": claim.target
                    }));
                    continue;
                }
                Some(claim) if claim.state == "imported" => {
                    sources.push(report(
                        "legacy-root",
                        &request.target,
                        claim.rows.unwrap_or(0),
                        "already_imported",
                    ));
                    continue;
                }
                Some(_) => {
                    if let Some(rows) = legacy_import_rows(runtime_root, &request.target)? {
                        finalize_legacy_claim(runtime_root, &request.target, rows)?;
                        sources.push(report(
                            "legacy-root",
                            &request.target,
                            rows,
                            "already_imported",
                        ));
                        continue;
                    }
                    false
                }
                None => true,
            };
            let result = import_one(
                runtime_root,
                db_state,
                request.clone(),
                device_id,
                reserve,
                failure,
            )
            .await?;
            if result["status"] == "imported" || result["status"] == "already_imported" {
                let rows = result["rows"]
                    .as_i64()
                    .ok_or_else(|| "invalid_playtime_import_rows".to_owned())?;
                finalize_legacy_claim(runtime_root, &request.target, rows)?;
            }
            sources.push(result);
        } else {
            sources.push(
                import_one(runtime_root, db_state, request, device_id, false, None).await?,
            );
        }
    }
    Ok(json!({"sources": sources}))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{playtime::db::DbState, state::AppState};
    use decky_plugin::Env;
    use std::{
        sync::{
            Arc, Barrier,
            atomic::{AtomicBool, AtomicUsize},
        },
        thread,
    };

    const DEVICE_ID: &str = "0123456789abcdef0123456789abcdef";
    static NEXT_ROOT: AtomicU64 = AtomicU64::new(0);

    struct TestRoot(PathBuf);

    impl TestRoot {
        fn new() -> Self {
            let id = NEXT_ROOT.fetch_add(1, Ordering::Relaxed);
            let path =
                std::env::temp_dir().join(format!("playtime-import-{}-{id}", std::process::id()));
            fs::create_dir_all(&path).unwrap();
            Self(path)
        }

        fn runtime_root(&self) -> PathBuf {
            self.0.join("runtime").join("playtime")
        }

        fn source_root(&self) -> PathBuf {
            self.0.join("SDH-PlayTime")
        }

        fn source_account(&self, steam_id: &str) -> PathBuf {
            self.source_root()
                .join("users")
                .join(steam_id)
                .join("storage.db")
        }

        fn target(&self, steam_id: &str) -> PathBuf {
            db_path(&self.runtime_root(), steam_id)
        }
    }

    impl Drop for TestRoot {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn create_source(path: &Path, name: &str) -> Connection {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        let connection = Connection::open(path).unwrap();
        connection
            .execute_batch("PRAGMA journal_mode = WAL;")
            .unwrap();
        db::migrate(&connection, DEVICE_ID).unwrap();
        connection
            .execute(
                "INSERT INTO game_dict(game_id, name) VALUES (?1, ?2), (?3, ?4)",
                params!["parent", name, "child", "Child"],
            )
            .unwrap();
        connection
            .execute(
                "INSERT INTO game_file_checksum(game_id, checksum, algorithm, chunk_size) VALUES ('parent', 'sum', 'SHA256', 4096)",
                [],
            )
            .unwrap();
        connection
            .execute(
                "INSERT INTO game_tracking_status(game_id, status) VALUES ('child', 'hidden')",
                [],
            )
            .unwrap();
        connection
            .execute(
                "INSERT INTO game_association(parent_game_id, child_game_id) VALUES ('parent', 'child')",
                [],
            )
            .unwrap();
        connection
    }

    fn insert_session(connection: &Connection, session_id: &str, game_id: &str, started: i64) {
        connection
            .execute(
                "INSERT INTO play_time(date_time, duration, game_id, migrated, session_id, device_id, started_at_utc, tz_offset_min) VALUES (?1, 60, ?2, NULL, ?3, ?4, ?5, 0)",
                params![format!("2025-01-01T00:{:02}:00", started % 60), game_id, session_id, DEVICE_ID, started],
            )
            .unwrap();
    }

    fn file_hashes(path: &Path) -> Vec<(PathBuf, Vec<u8>)> {
        [
            path.to_path_buf(),
            PathBuf::from(format!("{}-wal", path.display())),
            PathBuf::from(format!("{}-shm", path.display())),
        ]
        .into_iter()
        .filter(|path| path.exists())
        .map(|path| {
            let bytes = fs::read(&path).unwrap();
            (path, digest(&SHA256, &bytes).as_ref().to_vec())
        })
        .collect()
    }

    fn count_rows(path: &Path, table: &str) -> i64 {
        let connection = Connection::open(path).unwrap();
        connection
            .query_row(&format!("SELECT count(*) FROM {table}"), [], |row| {
                row.get(0)
            })
            .unwrap()
    }

    #[tokio::test]
    async fn scan_and_import_are_read_only_idempotent_and_route_legacy_to_one_target() {
        let root = TestRoot::new();
        let account_path = root.source_account("100");
        let account = create_source(&account_path, "Account game");
        insert_session(&account, "account-session", "parent", 1_735_689_600);
        drop(account);
        let legacy_path = root.source_root().join("storage.db");
        let legacy = create_source(&legacy_path, "Legacy game");
        insert_session(&legacy, "legacy-session", "parent", 1_735_689_660);
        drop(legacy);
        let hashes = [file_hashes(&account_path), file_hashes(&legacy_path)];

        let scan_result = scan(&root.runtime_root()).unwrap();
        assert_eq!(scan_result["available"], true);
        assert_eq!(scan_result["accounts"][0]["steam_id"], "100");
        assert_eq!(scan_result["accounts"][0]["sessions"], 1);
        assert_eq!(scan_result["accounts"][0]["games"], 2);
        assert_eq!(
            scan_result["accounts"][0]["last_played"],
            "2025-01-01T00:00:00"
        );
        assert_eq!(scan_result["accounts"][0]["already_imported"], false);
        assert_eq!(
            scan_result["legacy"],
            json!({"present": true, "sessions": 1, "games": 2, "claimed_by": null, "already_imported": false})
        );

        let db_state = DbState::default();
        db_state.set_device_id(DEVICE_ID);
        let first = run(
            &root.runtime_root(),
            &db_state,
            vec!["100".to_owned()],
            Some("200".to_owned()),
            DEVICE_ID,
        )
        .await
        .unwrap();
        assert_eq!(first["sources"][0]["status"], "imported");
        assert_eq!(first["sources"][0]["rows"], 1);
        assert_eq!(first["sources"][1]["source"], "legacy-root");
        assert_eq!(first["sources"][1]["target"], "200");
        assert_eq!(first["sources"][1]["status"], "imported");
        assert_eq!(count_rows(&root.target("100"), "play_time"), 1);
        assert!(
            !root.target("100").exists()
                || count_rows(&root.target("100"), "playtime_import_log") == 1
        );
        assert_eq!(count_rows(&root.target("100"), "game_file_checksum"), 1);
        assert_eq!(count_rows(&root.target("100"), "game_tracking_status"), 1);
        assert_eq!(count_rows(&root.target("100"), "game_association"), 1);
        assert_eq!(count_rows(&root.target("200"), "play_time"), 1);
        let target_200 = Connection::open(root.target("200")).unwrap();
        let imported_session: String = target_200
            .query_row("SELECT session_id FROM play_time", [], |row| row.get(0))
            .unwrap();
        assert_eq!(imported_session, "legacy-session");
        drop(target_200);

        let second = run(
            &root.runtime_root(),
            &db_state,
            vec!["100".to_owned()],
            Some("200".to_owned()),
            DEVICE_ID,
        )
        .await
        .unwrap();
        assert_eq!(second["sources"][0]["status"], "already_imported");
        assert_eq!(second["sources"][1]["status"], "already_imported");
        assert_eq!(count_rows(&root.target("100"), "play_time"), 1);
        assert_eq!(count_rows(&root.target("200"), "play_time"), 1);

        let scanned_after = scan(&root.runtime_root()).unwrap();
        assert_eq!(scanned_after["accounts"][0]["already_imported"], true);
        assert_eq!(scanned_after["legacy"]["claimed_by"], "200");
        assert_eq!(scanned_after["legacy"]["already_imported"], true);
        assert_eq!(hashes[0], file_hashes(&account_path));
        assert_eq!(hashes[1], file_hashes(&legacy_path));
    }

    #[tokio::test]
    async fn importing_overlapping_account_and_legacy_databases_deduplicates_identical_sessions() {
        let root = TestRoot::new();
        let account_path = root.source_root().join("users/100/storage.db");
        let legacy_path = root.source_root().join("storage.db");
        for path in [&account_path, &legacy_path] {
            if let Some(parent) = path.parent() {
                fs::create_dir_all(parent).unwrap();
            }
            let conn = Connection::open(path).unwrap();
            conn.execute_batch(
                "CREATE TABLE migration(id INT PRIMARY KEY);
                 INSERT INTO migration VALUES (10);
                 CREATE TABLE game_dict(game_id TEXT PRIMARY KEY, name TEXT);
                 CREATE TABLE overall_time(game_id TEXT PRIMARY KEY, duration INT);
                 CREATE TABLE play_time(date_time TEXT, duration INT, game_id TEXT, migrated TEXT);
                 CREATE TABLE game_file_checksum(checksum_id INTEGER PRIMARY KEY AUTOINCREMENT, game_id TEXT NOT NULL, checksum TEXT NOT NULL, algorithm TEXT NOT NULL, chunk_size INTEGER NOT NULL, created_at DATETIME, updated_at DATETIME);
                 CREATE TABLE game_tracking_status(game_id TEXT PRIMARY KEY, status TEXT NOT NULL, updated_at DATETIME);
                 CREATE TABLE game_association(id INTEGER PRIMARY KEY AUTOINCREMENT, parent_game_id TEXT NOT NULL, child_game_id TEXT NOT NULL UNIQUE, created_at DATETIME);
                 INSERT INTO game_dict VALUES ('42', 'Shared Game');
                 INSERT INTO play_time VALUES ('2025-01-01T10:00:00', 1800, '42', NULL);",
            )
            .unwrap();
        }
        // Account DB has one newer session; legacy DB has one legacy-only session.
        let account = Connection::open(&account_path).unwrap();
        account
            .execute(
                "INSERT INTO play_time VALUES ('2025-02-01T10:00:00', 600, '42', NULL)",
                [],
            )
            .unwrap();
        drop(account);
        let legacy = Connection::open(&legacy_path).unwrap();
        legacy
            .execute(
                "INSERT INTO play_time VALUES ('2024-12-01T10:00:00', 900, '42', NULL)",
                [],
            )
            .unwrap();
        drop(legacy);

        let db_state = DbState::default();
        db_state.set_device_id(DEVICE_ID);
        let result = run(
            &root.runtime_root(),
            &db_state,
            vec!["100".to_owned()],
            Some("100".to_owned()),
            DEVICE_ID,
        )
        .await
        .unwrap();
        assert_eq!(result["sources"][0]["status"], "imported");
        assert_eq!(result["sources"][0]["rows"], 2);
        assert_eq!(result["sources"][1]["status"], "imported");
        // Only the unique legacy-only row is inserted; the overlapping 2025-01-01 row is skipped.
        assert_eq!(result["sources"][1]["rows"], 1);
        assert_eq!(count_rows(&root.target("100"), "play_time"), 3);
    }
    #[tokio::test]
    async fn legacy_import_is_claimed_by_only_one_account() {
        let root = TestRoot::new();
        let legacy_path = root.source_root().join("storage.db");
        let legacy = create_source(&legacy_path, "Legacy game");
        insert_session(&legacy, "legacy-session", "parent", 1_735_689_660);
        drop(legacy);
        let db_state = DbState::default();
        db_state.set_device_id(DEVICE_ID);

        let first = run(
            &root.runtime_root(),
            &db_state,
            Vec::new(),
            Some("200".to_owned()),
            DEVICE_ID,
        )
        .await
        .unwrap();
        assert_eq!(first["sources"][0]["status"], "imported");

        let second = run(
            &root.runtime_root(),
            &db_state,
            Vec::new(),
            Some("300".to_owned()),
            DEVICE_ID,
        )
        .await
        .unwrap();
        assert_eq!(second["sources"][0]["status"], "claimed_by_other");
        assert_eq!(second["sources"][0]["claimed_by"], "200");
        assert_eq!(count_rows(&root.target("200"), "play_time"), 1);
        assert!(!root.target("300").exists() || count_rows(&root.target("300"), "play_time") == 0);
    }
    #[tokio::test]
    async fn invalid_legacy_source_does_not_create_claim() {
        let root = TestRoot::new();
        let legacy_path = root.source_root().join("storage.db");
        fs::create_dir_all(legacy_path.parent().unwrap()).unwrap();
        fs::write(&legacy_path, b"not a SQLite database").unwrap();
        let db_state = DbState::default();
        db_state.set_device_id(DEVICE_ID);
        let result = run(
            &root.runtime_root(),
            &db_state,
            Vec::new(),
            Some("400".to_owned()),
            DEVICE_ID,
        )
        .await
        .unwrap();
        assert_eq!(result["sources"][0]["status"], "invalid");
        assert!(!legacy_claim_path(&root.runtime_root()).exists());
    }

    #[tokio::test]
    async fn concurrent_legacy_imports_claim_exactly_one_account() {
        let root = TestRoot::new();
        let legacy_path = root.source_root().join("storage.db");
        let legacy = create_source(&legacy_path, "Legacy game");
        insert_session(&legacy, "legacy-session", "parent", 1_735_689_660);
        drop(legacy);
        let db_state = DbState::default();
        db_state.set_device_id(DEVICE_ID);
        let runtime_root = root.runtime_root();
        let (a, b) = tokio::join!(
            run(
                &runtime_root,
                &db_state,
                Vec::new(),
                Some("500".to_owned()),
                DEVICE_ID,
            ),
            run(
                &runtime_root,
                &db_state,
                Vec::new(),
                Some("600".to_owned()),
                DEVICE_ID,
            )
        );
        let a = a.unwrap()["sources"][0].clone();
        let b = b.unwrap()["sources"][0].clone();
        let imported = [a.clone(), b.clone()]
            .into_iter()
            .filter(|result| result["status"] == "imported")
            .count();
        assert_eq!(imported, 1);
        assert!(a["status"] == "claimed_by_other" || b["status"] == "claimed_by_other");
        let claim = read_legacy_claim(&root.runtime_root()).unwrap().unwrap();
        let other = if claim.target == "500" { "600" } else { "500" };
        assert_eq!(count_rows(&root.target(&claim.target), "play_time"), 1);
        assert!(!root.target(other).exists() || count_rows(&root.target(other), "play_time") == 0);
    }

    #[tokio::test]
    async fn corrupt_source_is_reported_without_creating_a_target() {
        let root = TestRoot::new();
        let source_path = root.source_account("300");
        fs::create_dir_all(source_path.parent().unwrap()).unwrap();
        fs::write(&source_path, b"not a SQLite database").unwrap();
        let db_state = DbState::default();
        db_state.set_device_id(DEVICE_ID);
        let result = run(
            &root.runtime_root(),
            &db_state,
            vec!["300".to_owned()],
            None,
            DEVICE_ID,
        )
        .await
        .unwrap();
        assert_eq!(result["sources"][0]["status"], "invalid");
        assert_eq!(result["sources"][0]["rows"], 0);
        assert!(!root.target("300").exists());
        assert_eq!(
            fs::read_dir(root.runtime_root().join("import-tmp"))
                .unwrap()
                .count(),
            0
        );
    }

    #[tokio::test]
    async fn import_snapshots_remain_consistent_while_a_wal_writer_commits() {
        let root = TestRoot::new();
        let source_path = root.source_account("400");
        let source = create_source(&source_path, "Writer game");
        {
            let transaction = source.unchecked_transaction().unwrap();
            for index in 0..2_000_i64 {
                transaction
                    .execute(
                        "INSERT INTO game_dict(game_id, name) VALUES (?1, ?1)",
                        [format!("bulk-{index}")],
                    )
                    .unwrap();
                transaction
                    .execute(
                        "INSERT INTO play_time(date_time, duration, game_id, migrated, session_id, device_id, started_at_utc, tz_offset_min) VALUES ('2025-01-01T00:00:00', 60, 'parent', NULL, ?1, ?2, ?3, 0)",
                        params![format!("bulk-session-{index}"), DEVICE_ID, index],
                    )
                    .unwrap();
            }
            transaction.commit().unwrap();
        }
        drop(source);

        let running = Arc::new(AtomicBool::new(true));
        let commits = Arc::new(AtomicUsize::new(0));
        let started = Arc::new(Barrier::new(2));
        let writer_path = source_path.clone();
        let writer_running = Arc::clone(&running);
        let writer_commits = Arc::clone(&commits);
        let writer_started = Arc::clone(&started);
        let writer = thread::spawn(move || {
            let connection = Connection::open(writer_path).unwrap();
            connection.busy_timeout(Duration::from_secs(5)).unwrap();
            connection
                .execute_batch("PRAGMA journal_mode = WAL;")
                .unwrap();
            let mut sequence = 0_u64;
            while writer_running.load(Ordering::Relaxed) {
                let game_id = format!("writer-game-{sequence}");
                let transaction = connection.unchecked_transaction().unwrap();
                transaction
                    .execute(
                        "INSERT INTO game_dict(game_id, name) VALUES (?1, ?1)",
                        [&game_id],
                    )
                    .unwrap();
                transaction
                    .execute(
                        "INSERT INTO play_time(date_time, duration, game_id, migrated, session_id, device_id, started_at_utc, tz_offset_min) VALUES ('2025-01-01T00:00:00', 60, ?1, NULL, ?2, ?3, ?4, 0)",
                        params![game_id, format!("writer-session-{sequence}"), DEVICE_ID, sequence as i64],
                    )
                    .unwrap();
                transaction.commit().unwrap();
                sequence += 1;
                writer_commits.store(sequence as usize, Ordering::Relaxed);
                if sequence == 1 {
                    writer_started.wait();
                }
                thread::sleep(Duration::from_millis(1));
            }
        });
        started.wait();
        thread::sleep(Duration::from_millis(5));
        let commits_before = commits.load(Ordering::Relaxed);
        let db_state = DbState::default();
        db_state.set_device_id(DEVICE_ID);
        let import_result = run(
            &root.runtime_root(),
            &db_state,
            vec!["400".to_owned()],
            None,
            DEVICE_ID,
        )
        .await;
        running.store(false, Ordering::Relaxed);
        writer.join().unwrap();
        let result = import_result.unwrap();
        let commits_after = commits.load(Ordering::Relaxed);
        assert!(commits_after > commits_before);
        let imported_rows = result["sources"][0]["rows"].as_i64().unwrap();
        assert!(imported_rows >= 2_000);
        assert_eq!(count_rows(&root.target("400"), "play_time"), imported_rows);
        let source_check = Connection::open(&source_path).unwrap();
        let source_integrity: String = source_check
            .query_row("PRAGMA integrity_check", [], |row| row.get(0))
            .unwrap();
        assert_eq!(source_integrity, "ok");
        let target_check = Connection::open(root.target("400")).unwrap();
        let inconsistent_rows: i64 = target_check
            .query_row(
                "SELECT count(*) FROM play_time AS pt LEFT JOIN game_dict AS gd ON gd.game_id = pt.game_id WHERE gd.game_id IS NULL",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(inconsistent_rows, 0);
        let target_integrity: String = target_check
            .query_row("PRAGMA integrity_check", [], |row| row.get(0))
            .unwrap();
        assert_eq!(target_integrity, "ok");
    }

    #[tokio::test]
    async fn active_target_is_merged_through_the_managed_connection() {
        let root = TestRoot::new();
        let source_path = root.source_account("500");
        let source = create_source(&source_path, "Active game");
        insert_session(&source, "active-session", "parent", 1_735_689_600);
        drop(source);
        let db_state = DbState::default();
        db_state.set_device_id(DEVICE_ID);
        db_state
            .set_current_user(&root.runtime_root(), "500")
            .await
            .unwrap();
        let result = run(
            &root.runtime_root(),
            &db_state,
            vec!["500".to_owned()],
            None,
            DEVICE_ID,
        )
        .await
        .unwrap();
        assert_eq!(result["sources"][0]["status"], "imported");
        let rows: i64 = db_state
            .with_conn(|connection| {
                connection
                    .query_row("SELECT count(*) FROM play_time", [], |row| row.get(0))
                    .map_err(database_error)
            })
            .await
            .unwrap();
        assert_eq!(rows, 1);
        db_state.clear_current_user().await.unwrap();
    }

    #[tokio::test]
    async fn import_requires_a_device_identity() {
        let root = TestRoot::new();
        let source = create_source(&root.source_account("600"), "No device");
        insert_session(&source, "device-session", "parent", 1_735_689_600);
        drop(source);
        let db_state = DbState::default();
        assert_eq!(
            run(
                &root.runtime_root(),
                &db_state,
                vec!["600".to_owned()],
                None,
                ""
            )
            .await
            .unwrap_err(),
            "playtime_device_unknown"
        );
        assert!(!root.target("600").exists());
    }

    #[tokio::test]
    async fn import_run_skips_when_no_source_exists_and_accepts_app_state_database() {
        let root = TestRoot::new();
        let state = AppState::new(Env {
            plugin_runtime_dir: root.0.join("runtime"),
            ..Default::default()
        })
        .unwrap();
        let device_id = DEVICE_ID.to_owned();
        state.playtime.db.set_device_id(&device_id);
        let result = run(
            &state.playtime.runtime_root,
            &state.playtime.db,
            Vec::new(),
            Some("700".to_owned()),
            &device_id,
        )
        .await
        .unwrap();
        assert_eq!(result["sources"][0]["status"], "not_found");
    }

    #[test]
    fn read_only_uri_escapes_uri_path_delimiters() {
        let path = Path::new("/tmp/a b#c?.db");
        assert_eq!(
            read_only_uri(path),
            "file:/tmp/a%20b%23c%3F.db?mode=ro&immutable=1"
        );
    }

    #[test]
    fn import_log_lookup_tolerates_a_pre_import_database() {
        let connection = Connection::open_in_memory().unwrap();
        assert!(!has_import_log(&connection, "legacy-root").unwrap());
        connection
            .execute_batch(
                "CREATE TABLE playtime_import_log(source_key TEXT PRIMARY KEY, source_path TEXT, rows INTEGER, imported_at INTEGER)",
            )
            .unwrap();
        assert!(!has_import_log(&connection, "legacy-root").unwrap());
        connection
            .execute(
                "INSERT INTO playtime_import_log(source_key) VALUES ('legacy-root')",
                [],
            )
            .unwrap();
        assert!(has_import_log(&connection, "legacy-root").unwrap());
    }

    #[test]
    fn valid_steam_ids_are_decimal_and_nonempty() {
        assert!(valid_steam_id("76561198000000000"));
        assert!(!valid_steam_id(""));
        assert!(!valid_steam_id("../100"));
    }

    #[test]
    fn runtime_source_is_a_sibling_plugin_data_folder() {
        let runtime_root = Path::new("/decky/Metadata/runtime/playtime");
        assert_eq!(
            standalone_root(runtime_root),
            Some(PathBuf::from("/decky/Metadata/SDH-PlayTime"))
        );
    }
    #[tokio::test]
    async fn reserved_legacy_claim_can_resume_only_for_its_target() {
        let root = TestRoot::new();
        let legacy = create_source(&root.source_root().join("storage.db"), "Legacy");
        insert_session(&legacy, "legacy-session", "parent", 1_735_689_660);
        drop(legacy);
        let db_state = DbState::default();
        db_state.set_device_id(DEVICE_ID);

        assert!(
            run_with_failure(
                &root.runtime_root(),
                &db_state,
                Some("200".to_owned()),
                DEVICE_ID,
                Some(FailurePoint::AfterReservation),
            )
            .await
            .is_err()
        );
        let claim = read_legacy_claim(&root.runtime_root()).unwrap().unwrap();
        assert_eq!(claim.target, "200");
        assert_eq!(claim.state, "reserved");
        assert!(claim.reserved_at.is_some());
        assert_eq!(claim.rows, None);
        assert_eq!(claim.claimed_at, None);

        let other = run(
            &root.runtime_root(),
            &db_state,
            Vec::new(),
            Some("300".to_owned()),
            DEVICE_ID,
        )
        .await
        .unwrap();
        assert_eq!(other["sources"][0]["status"], "claimed_by_other");
        assert!(!root.target("300").exists());

        let resumed = run(
            &root.runtime_root(),
            &db_state,
            Vec::new(),
            Some("200".to_owned()),
            DEVICE_ID,
        )
        .await
        .unwrap();
        assert_eq!(resumed["sources"][0]["status"], "imported");
        assert_eq!(count_rows(&root.target("200"), "play_time"), 1);
    }

    #[tokio::test]
    async fn committed_legacy_import_finalizes_claim_on_retry() {
        let root = TestRoot::new();
        let legacy = create_source(&root.source_root().join("storage.db"), "Legacy");
        insert_session(&legacy, "legacy-session", "parent", 1_735_689_660);
        drop(legacy);
        let db_state = DbState::default();
        db_state.set_device_id(DEVICE_ID);

        assert!(
            run_with_failure(
                &root.runtime_root(),
                &db_state,
                Some("200".to_owned()),
                DEVICE_ID,
                Some(FailurePoint::AfterMerge),
            )
            .await
            .is_err()
        );
        let claim = read_legacy_claim(&root.runtime_root()).unwrap().unwrap();
        assert_eq!(claim.state, "reserved");

        let resumed = run(
            &root.runtime_root(),
            &db_state,
            Vec::new(),
            Some("200".to_owned()),
            DEVICE_ID,
        )
        .await
        .unwrap();
        assert_eq!(resumed["sources"][0]["status"], "already_imported");
        assert_eq!(count_rows(&root.target("200"), "play_time"), 1);
        assert_eq!(
            read_legacy_claim(&root.runtime_root())
                .unwrap()
                .unwrap()
                .state,
            "imported"
        );

        let other = run(
            &root.runtime_root(),
            &db_state,
            Vec::new(),
            Some("300".to_owned()),
            DEVICE_ID,
        )
        .await
        .unwrap();
        assert_eq!(other["sources"][0]["status"], "claimed_by_other");
        assert!(!root.target("300").exists());
    }

    #[tokio::test]
    async fn imports_float_duration() {
        let root = TestRoot::new();
        let source = create_source(&root.source_account("800"), "Float duration");
        source.execute(
            "INSERT INTO play_time(date_time, duration, game_id, migrated, session_id, device_id, started_at_utc, tz_offset_min) VALUES ('2025-01-01T00:00:00', 12.5, 'parent', NULL, 'float-session', ?1, 1, 0)",
            [DEVICE_ID],
        ).unwrap();
        drop(source);
        let db_state = DbState::default();
        db_state.set_device_id(DEVICE_ID);
        let result = run(
            &root.runtime_root(),
            &db_state,
            vec!["800".to_owned()],
            None,
            DEVICE_ID,
        )
        .await
        .unwrap();
        assert_eq!(result["sources"][0]["status"], "imported");
        let target = Connection::open(root.target("800")).unwrap();
        let duration: f64 = target
            .query_row("SELECT duration FROM play_time", [], |row| row.get(0))
            .unwrap();
        assert_eq!(duration, 12.5);
    }

    #[test]
    fn scan_skips_a_corrupt_account_database() {
        let root = TestRoot::new();
        let good = create_source(&root.source_account("900"), "Good");
        drop(good);
        let bad_path = root.source_account("901");
        fs::create_dir_all(bad_path.parent().unwrap()).unwrap();
        fs::write(bad_path, b"not sqlite").unwrap();
        let result = scan(&root.runtime_root()).unwrap();
        assert_eq!(result["accounts"].as_array().unwrap().len(), 1);
        assert_eq!(result["accounts"][0]["steam_id"], "900");
    }
    #[test]
    fn snapshot_reads_wal_without_shm_without_changing_source_files() {
        let root = TestRoot::new();
        let path = root.source_account("1001");
        let source = create_source(&path, "WAL");
        insert_session(&source, "wal-session", "parent", 1_735_689_600);
        let mut shm_path = path.as_os_str().to_os_string();
        shm_path.push("-shm");
        fs::remove_file(shm_path).unwrap();
        let before = file_hashes(&path);
        let snapshot = snapshot_source(&path, &root.runtime_root()).unwrap();
        let connection = Connection::open(&snapshot.path).unwrap();
        assert_eq!(
            connection
                .query_row("SELECT count(*) FROM play_time", [], |row| row.get::<_, i64>(0))
                .unwrap(),
            1
        );
        drop(connection);
        drop(snapshot);
        assert_eq!(before, file_hashes(&path));
        drop(source);
    }
    #[test]
    fn scan_keeps_accounts_when_legacy_database_is_corrupt() {
        let root = TestRoot::new();
        let good = create_source(&root.source_account("902"), "Good");
        drop(good);
        fs::create_dir_all(root.source_root()).unwrap();
        fs::write(root.source_root().join("storage.db"), b"not sqlite").unwrap();

        let result = scan(&root.runtime_root()).unwrap();
        assert_eq!(result["accounts"][0]["steam_id"], "902");
        assert_eq!(result["legacy"], Value::Null);
    }

    #[test]
    fn snapshot_drop_removes_a_copied_rollback_journal() {
        let root = TestRoot::new();
        let snapshot = TempSnapshot::create(&root.runtime_root()).unwrap();
        let journal = PathBuf::from(format!("{}-journal", snapshot.path.display()));
        fs::write(&journal, b"rollback journal").unwrap();
        let snapshot_path = snapshot.path.clone();
        drop(snapshot);
        assert!(!snapshot_path.exists());
        assert!(!journal.exists());
    }

    #[test]
    fn scan_finds_wal_account_without_shm_without_changing_source_files() {
        let root = TestRoot::new();
        let path = root.source_account("1002");
        let source = create_source(&path, "WAL");
        insert_session(&source, "wal-session", "parent", 1_735_689_600);
        let mut shm_path = path.as_os_str().to_os_string();
        shm_path.push("-shm");
        fs::remove_file(shm_path).unwrap();
        let before = file_hashes(&path);

        let result = scan(&root.runtime_root()).unwrap();

        assert_eq!(result["accounts"][0]["steam_id"], "1002");
        assert_eq!(result["accounts"][0]["sessions"], 1);
        assert_eq!(before, file_hashes(&path));
        drop(source);
    }
    #[test]
    fn scan_does_not_snapshot_clean_standalone_databases() {
        let root = TestRoot::new();
        let source = create_source(&root.source_account("1003"), "Clean");
        drop(source);

        scan(&root.runtime_root()).unwrap();

        assert!(!root.runtime_root().join("import-tmp").exists());
    }

    #[test]
    fn scan_accepts_pre_v8_database_with_rows_migration_eight_removes() {
        let root = TestRoot::new();
        let path = root.source_root().join("storage.db");
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        let legacy = Connection::open(&path).unwrap();
        legacy
            .execute_batch(
                "PRAGMA foreign_keys=OFF;
                 CREATE TABLE play_time(date_time TEXT, duration INT, game_id TEXT, migrated TEXT);
                 CREATE TABLE game_dict(game_id TEXT PRIMARY KEY, name TEXT);
                 CREATE TABLE game_file_checksum(game_id TEXT NOT NULL REFERENCES game_dict(game_id));
                 INSERT INTO play_time VALUES ('2025-01-01T00:00:00', 60, 'missing', NULL);
                 INSERT INTO game_file_checksum VALUES ('missing');",
            )
            .unwrap();
        drop(legacy);

        let result = scan(&root.runtime_root()).unwrap();

        assert_eq!(result["legacy"]["present"], true);
        assert_eq!(result["legacy"]["sessions"], 1);
        assert_eq!(result["legacy"]["games"], 0);
    }

    #[test]
    fn import_log_lookups_open_metadata_wal_without_shm() {
        let root = TestRoot::new();
        let source_path = root.0.join("metadata-source.db");
        let path = root.target("1004");
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        let connection = Connection::open(&source_path).unwrap();
        connection
            .execute_batch(
                "PRAGMA journal_mode=WAL;
                 PRAGMA wal_autocheckpoint=0;
                 CREATE TABLE playtime_import_log(source_key TEXT PRIMARY KEY, source_path TEXT, rows INTEGER, imported_at INTEGER);
                 INSERT INTO playtime_import_log(source_key, rows) VALUES ('1004', 1), ('legacy-root', 1);",
            )
            .unwrap();
        fs::copy(&source_path, &path).unwrap();
        fs::copy(
            format!("{}-wal", source_path.display()),
            format!("{}-wal", path.display()),
        )
        .unwrap();
        drop(connection);
        let mut shm_path = path.as_os_str().to_os_string();
        shm_path.push("-shm");
        let _ = fs::remove_file(shm_path);

        assert!(already_imported(&root.runtime_root(), "1004").unwrap());
        assert_eq!(
            legacy_import_rows(&root.runtime_root(), "1004").unwrap(),
            Some(1)
        );
    }
}
