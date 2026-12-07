//! Consistent SQLite snapshot creation and validation for synchronization.

use ring::rand::{SecureRandom, SystemRandom};
use rusqlite::{Connection, OpenFlags, params};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

pub struct PeerImport {
    pub device_id: String,
    pub rows: usize,
    pub status: &'static str,
    pub error: Option<String>,
}

pub struct ImportReport {
    pub peers: Vec<PeerImport>,
}

pub struct PeerFreshness {
    pub device_id: String,
    pub imported_at: i64,
    pub mtime: i64,
}

fn valid_device_id(id: &str) -> bool {
    id.len() == 32
        && id
            .bytes()
            .all(|byte| byte.is_ascii_hexdigit() && !byte.is_ascii_uppercase())
}

fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs() as i64
}

fn database_error(error: impl std::fmt::Display) -> String {
    error.to_string()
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
    uri
}

pub fn publish(conn: &Connection, sync_dir: &Path, device_id: &str) -> Result<PathBuf, String> {
    if !valid_device_id(device_id) {
        return Err("invalid device id".to_owned());
    }
    fs::create_dir_all(sync_dir).map_err(database_error)?;
    let mut random = [0u8; 16];
    SystemRandom::new()
        .fill(&mut random)
        .map_err(|_| "generating snapshot temporary name failed".to_owned())?;
    let random = random
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect::<String>();
    let temp = sync_dir.join(format!(".playtime-tmp-{random}.db"));
    let final_path = sync_dir.join(format!("{device_id}.db"));
    let escaped = temp.to_string_lossy().replace('\'', "''");
    let result = conn.execute_batch(&format!("VACUUM INTO '{escaped}'"));
    if let Err(error) = result {
        let _ = fs::remove_file(&temp);
        return Err(database_error(error));
    }
    if let Err(error) = fs::rename(&temp, &final_path) {
        let _ = fs::remove_file(&temp);
        return Err(database_error(error));
    }
    Ok(final_path)
}

fn has_columns(conn: &Connection, table: &str, required: &[&str]) -> Result<bool, String> {
    let mut statement = conn
        .prepare(&format!("PRAGMA table_info({table})"))
        .map_err(database_error)?;
    let columns = statement
        .query_map([], |row| row.get::<_, String>(1))
        .map_err(database_error)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(database_error)?;
    Ok(required
        .iter()
        .all(|column| columns.iter().any(|found| found == column)))
}

fn validate_peer(path: &Path) -> Result<Connection, String> {
    let conn = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)
        .map_err(database_error)?;
    let check: String = conn
        .query_row("PRAGMA quick_check", [], |row| row.get(0))
        .map_err(database_error)?;
    if check != "ok" {
        return Err(format!("quick_check failed: {check}"));
    }
    if !has_columns(
        &conn,
        "play_time",
        &[
            "date_time",
            "duration",
            "game_id",
            "migrated",
            "session_id",
            "device_id",
            "started_at_utc",
            "tz_offset_min",
        ],
    )? || !has_columns(&conn, "game_dict", &["game_id", "name"])?
    {
        return Err("peer is missing required columns".to_owned());
    }
    Ok(conn)
}

fn invalid(device_id: String, error: String) -> PeerImport {
    PeerImport {
        device_id,
        rows: 0,
        status: "invalid",
        error: Some(error),
    }
}

pub fn import_peers(
    conn: &Connection,
    sync_dir: &Path,
    local_device_id: &str,
) -> Result<ImportReport, String> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS sync_peer_state(
            device_id TEXT PRIMARY KEY, mtime INTEGER, size INTEGER, imported_at INTEGER
        )",
    )
    .map_err(database_error)?;
    let entries = match fs::read_dir(sync_dir) {
        Ok(entries) => entries,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return Ok(ImportReport { peers: Vec::new() });
        }
        Err(error) => return Err(database_error(error)),
    };
    let mut peers = Vec::new();
    for entry in entries {
        let entry = entry.map_err(database_error)?;
        let path = entry.path();
        let Some(name) = path.file_name().and_then(|name| name.to_str()) else {
            continue;
        };
        let Some(device_id) = name.strip_suffix(".db") else {
            continue;
        };
        if !valid_device_id(device_id) || device_id == local_device_id {
            continue;
        }
        let metadata = match entry.metadata() {
            Ok(metadata) if metadata.is_file() => metadata,
            Ok(_) => continue,
            Err(error) => {
                peers.push(invalid(device_id.to_owned(), database_error(error)));
                continue;
            }
        };
        let mtime = metadata
            .modified()
            .unwrap_or(UNIX_EPOCH)
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos() as i64;
        let size = metadata.len() as i64;
        let previous: Option<(i64, i64)> = conn
            .query_row(
                "SELECT mtime, size FROM sync_peer_state WHERE device_id=?1",
                [device_id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .ok();
        if previous == Some((mtime, size)) {
            peers.push(PeerImport {
                device_id: device_id.to_owned(),
                rows: 0,
                status: "unchanged",
                error: None,
            });
            continue;
        }
        let peer = match validate_peer(&path) {
            Ok(peer) => peer,
            Err(error) => {
                peers.push(invalid(device_id.to_owned(), error));
                continue;
            }
        };
        drop(peer);
        let attached = read_only_uri(&path);
        if let Err(error) = conn.execute("ATTACH DATABASE ?1 AS peer", [attached.as_str()]) {
            peers.push(invalid(device_id.to_owned(), database_error(error)));
            continue;
        }
        let transaction = (|| -> rusqlite::Result<usize> {
            conn.execute_batch("BEGIN IMMEDIATE")?;
            conn.execute("DELETE FROM play_time WHERE device_id=?1", [device_id])?;
            let rows = conn.execute(
                "INSERT INTO play_time(date_time,duration,game_id,migrated,session_id,device_id,started_at_utc,tz_offset_min)
                 SELECT date_time,duration,game_id,migrated,session_id,?1,started_at_utc,tz_offset_min FROM peer.play_time",
                [device_id],
            )?;
            conn.execute(
                "INSERT OR IGNORE INTO game_dict(game_id,name) SELECT game_id,name FROM peer.game_dict",
                [],
            )?;
            conn.execute(
                "INSERT INTO sync_peer_state(device_id,mtime,size,imported_at) VALUES(?1,?2,?3,?4)
                 ON CONFLICT(device_id) DO UPDATE SET mtime=excluded.mtime,size=excluded.size,imported_at=excluded.imported_at",
                params![device_id, mtime, size, now()],
            )?;
            conn.execute_batch("COMMIT")?;
            Ok(rows)
        })();
        let outcome = match transaction {
            Ok(rows) => Ok(rows),
            Err(error) => {
                let _ = conn.execute_batch("ROLLBACK");
                Err(error)
            }
        };
        let detached = conn.execute_batch("DETACH DATABASE peer");
        match (outcome, detached) {
            (Ok(rows), Ok(())) => peers.push(PeerImport {
                device_id: device_id.to_owned(),
                rows,
                status: "imported",
                error: None,
            }),
            (Err(error), _) | (Ok(_), Err(error)) => {
                peers.push(invalid(device_id.to_owned(), database_error(error)));
            }
        }
    }
    Ok(ImportReport { peers })
}

pub fn peer_freshness(conn: &Connection) -> Vec<PeerFreshness> {
    let Ok(mut statement) = conn
        .prepare("SELECT device_id, imported_at, mtime FROM sync_peer_state ORDER BY device_id")
    else {
        return Vec::new();
    };
    statement
        .query_map([], |row| {
            Ok(PeerFreshness {
                device_id: row.get(0)?,
                imported_at: row.get(1)?,
                mtime: row.get(2)?,
            })
        })
        .and_then(|rows| rows.collect())
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;
    use rusqlite::params;
    use std::sync::atomic::{AtomicUsize, Ordering};

    static NEXT: AtomicUsize = AtomicUsize::new(0);

    fn temp_dir() -> PathBuf {
        let path = std::env::temp_dir().join(format!(
            "playtime-snapshot-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir_all(&path).unwrap();
        path
    }

    fn schema(conn: &Connection) {
        conn.execute_batch(
            "CREATE TABLE play_time(date_time TEXT, duration INT, game_id TEXT, migrated TEXT,
                session_id TEXT UNIQUE, device_id TEXT NOT NULL DEFAULT '',
                started_at_utc INTEGER, tz_offset_min INTEGER);
             CREATE TABLE game_dict(game_id TEXT PRIMARY KEY, name TEXT);",
        )
        .unwrap();
    }

    fn play(conn: &Connection, device: &str, game: &str, duration: i64) {
        conn.execute(
            "INSERT INTO play_time(date_time,duration,game_id,migrated,session_id,device_id,started_at_utc,tz_offset_min)
             VALUES('2026-01-01',?1,?2,NULL,?3,?4,1767225600,0)",
            params![duration, game, format!("{game}-{device}"), device],
        )
        .unwrap();
    }

    #[test]
    fn publishes_clean_atomic_snapshot_while_wal_is_written() {
        let dir = temp_dir();
        let source = dir.join("local.db");
        let connection = Connection::open(&source).unwrap();
        connection
            .pragma_update(None, "journal_mode", "WAL")
            .unwrap();
        schema(&connection);
        play(&connection, "local", "local-game", 5);
        let concurrent = Connection::open(&source).unwrap();
        play(&concurrent, "local", "new-game", 9);

        let device_id = "0123456789abcdef0123456789abcdef";
        let path = publish(&connection, &dir, device_id).unwrap();
        assert_eq!(path, dir.join(format!("{device_id}.db")));
        assert_eq!(
            fs::read_dir(&dir)
                .unwrap()
                .filter_map(Result::ok)
                .filter(|entry| {
                    entry.file_name().to_string_lossy().contains("playtime-tmp")
                        || entry.file_name().to_string_lossy().starts_with(device_id)
                })
                .count(),
            1
        );
        let snapshot = Connection::open(&path).unwrap();
        assert_eq!(
            snapshot
                .query_row("PRAGMA integrity_check", [], |row| row.get::<_, String>(0))
                .unwrap(),
            "ok"
        );
        assert_eq!(
            snapshot
                .query_row("SELECT count(*) FROM play_time", [], |row| row
                    .get::<_, i64>(0))
                .unwrap(),
            2
        );
        drop(snapshot);
        drop(concurrent);
        drop(connection);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn imports_only_peer_rows_idempotently_and_preserves_local_data() {
        let dir = temp_dir();
        let peer_id = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
        let peer_path = dir.join(format!("{peer_id}.db"));
        let peer = Connection::open(&peer_path).unwrap();
        schema(&peer);
        play(&peer, peer_id, "peer-game", 42);
        peer.execute("INSERT INTO game_dict VALUES('peer-game','Peer')", [])
            .unwrap();
        drop(peer);

        let local = Connection::open_in_memory().unwrap();
        schema(&local);
        play(&local, "local", "local-game", 7);
        play(&local, peer_id, "old-peer-game", 3);
        let first = import_peers(&local, &dir, "local").unwrap();
        assert_eq!(first.peers[0].status, "imported");
        assert_eq!(first.peers[0].rows, 1);
        assert_eq!(
            local.query_row("SELECT group_concat(game_id, ',') FROM (SELECT game_id FROM play_time ORDER BY game_id)", [], |row| row.get::<_, String>(0)).unwrap(),
            "local-game,peer-game"
        );
        assert_eq!(
            local
                .query_row(
                    "SELECT name FROM game_dict WHERE game_id='peer-game'",
                    [],
                    |row| row.get::<_, String>(0)
                )
                .unwrap(),
            "Peer"
        );
        let second = import_peers(&local, &dir, "local").unwrap();
        assert_eq!(second.peers[0].status, "unchanged");
        assert_eq!(peer_freshness(&local).len(), 1);
        drop(local);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn invalid_peer_is_reported_without_changing_local_rows() {
        let dir = temp_dir();
        let peer_id = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
        fs::write(dir.join(format!("{peer_id}.db")), b"truncated sqlite").unwrap();
        let local = Connection::open_in_memory().unwrap();
        schema(&local);
        play(&local, "local", "keep-me", 1);
        let report = import_peers(&local, &dir, "local").unwrap();
        assert_eq!(report.peers[0].status, "invalid");
        assert_eq!(
            local
                .query_row("SELECT game_id FROM play_time", [], |row| row
                    .get::<_, String>(0))
                .unwrap(),
            "keep-me"
        );
        drop(local);
        fs::remove_dir_all(dir).unwrap();
    }
}
