//! Consistent SQLite snapshot creation and validation for synchronization.

use ring::rand::{SecureRandom, SystemRandom};
use rusqlite::{Connection, OpenFlags, OptionalExtension, params};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use crate::playtime::db::EDIT_GROUP_PREFIX_LEN;

const DELETE_STALE_PEER_ROWS: &str = "DELETE FROM play_time WHERE device_id=?1
    AND (session_id IS NULL OR session_id NOT IN (
        SELECT session_id FROM peer.play_time WHERE device_id=?1 AND session_id IS NOT NULL
    ))";

/// Two devices that edit the same session publish the same replacement group (a shared ID
/// prefix, see `db::state::derived_session_id`) with possibly different piece counts. Keep one
/// whole group, the lowest device ID's, so no device mixes pieces of two revisions.
fn resolve_edit_group_conflicts(conn: &Connection, peer_device_id: &str) -> rusqlite::Result<()> {
    let prefix = EDIT_GROUP_PREFIX_LEN;
    conn.execute_batch(
        "CREATE TEMP TABLE IF NOT EXISTS sync_local_group(prefix TEXT NOT NULL, device_id TEXT NOT NULL);
         CREATE INDEX IF NOT EXISTS temp.sync_local_group_prefix ON sync_local_group(prefix);
         CREATE TEMP TABLE IF NOT EXISTS sync_group_conflict(prefix TEXT PRIMARY KEY, peer_wins INTEGER NOT NULL);
         DELETE FROM temp.sync_local_group;
         DELETE FROM temp.sync_group_conflict;",
    )?;
    conn.execute(
        &format!(
            "INSERT INTO temp.sync_local_group(prefix, device_id)
             SELECT substr(session_id, 1, {prefix}), device_id FROM play_time
             WHERE device_id != ?1 AND length(session_id) = 32"
        ),
        [peer_device_id],
    )?;
    conn.execute(
        &format!(
            "INSERT INTO temp.sync_group_conflict(prefix, peer_wins)
             SELECT peer_group.prefix, MIN(?1 < local_group.device_id)
             FROM (SELECT DISTINCT substr(session_id, 1, {prefix}) AS prefix FROM peer.play_time
                   WHERE device_id = ?1 AND length(session_id) = 32) AS peer_group
             JOIN temp.sync_local_group AS local_group ON local_group.prefix = peer_group.prefix
             GROUP BY peer_group.prefix"
        ),
        [peer_device_id],
    )?;
    conn.execute(
        &format!(
            "DELETE FROM play_time WHERE device_id != ?1 AND length(session_id) = 32
             AND substr(session_id, 1, {prefix}) IN (SELECT prefix FROM temp.sync_group_conflict WHERE peer_wins = 1)"
        ),
        [peer_device_id],
    )?;
    Ok(())
}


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
    pub device_name: Option<String>,
    pub imported_at: i64,
    pub mtime: i64,
}

/// Longest device name accepted from a peer snapshot or from the settings field.
pub const MAX_DEVICE_NAME_CHARS: usize = 64;

fn has_table(conn: &Connection, schema: &str, table: &str) -> bool {
    conn.query_row(
        &format!("SELECT EXISTS(SELECT 1 FROM {schema}.sqlite_master WHERE type='table' AND name=?1)"),
        [table],
        |row| row.get(0),
    )
    .unwrap_or(false)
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

fn create_snapshot(
    source_path: &Path,
    temp: &Path,
    device_id: &str,
    device_name: &str,
) -> Result<(), String> {
    let snapshot = Connection::open(temp).map_err(database_error)?;
    let source_uri = read_only_uri(source_path);
    snapshot
        .execute("ATTACH DATABASE ?1 AS source", [source_uri.as_str()])
        .map_err(database_error)?;
    let transaction = snapshot.unchecked_transaction().map_err(database_error)?;
    transaction
        .execute(
            "CREATE TABLE play_time AS
             SELECT date_time,duration,game_id,migrated,session_id,device_id,started_at_utc,tz_offset_min
             FROM source.play_time WHERE device_id=?1",
            [device_id],
        )
        .map_err(database_error)?;
    transaction
        .execute(
            "CREATE TABLE game_dict AS
             SELECT dictionary.game_id,dictionary.name FROM source.game_dict AS dictionary
             WHERE EXISTS (
                SELECT 1 FROM source.play_time AS entry
                WHERE entry.device_id=?1 AND entry.game_id=dictionary.game_id
             )",
            [device_id],
        )
        .map_err(database_error)?;
    transaction
        .execute_batch("CREATE TABLE device_info(device_id TEXT PRIMARY KEY, name TEXT NOT NULL)")
        .map_err(database_error)?;
    transaction
        .execute(
            "INSERT INTO device_info(device_id, name) VALUES (?1, ?2)",
            params![device_id, device_name],
        )
        .map_err(database_error)?;
    // Schema 18 added link timestamps; older sources have nothing syncable here.
    if has_table(&transaction, "source", "game_association_tombstone") {
        transaction
            .execute_batch(
                "INSERT INTO game_dict(game_id, name)
                 SELECT game_id, name FROM source.game_dict
                 WHERE game_id NOT IN (SELECT game_id FROM game_dict)
                   AND game_id IN (
                      SELECT parent_game_id FROM source.game_association
                      UNION SELECT child_game_id FROM source.game_association
                   );
                 CREATE TABLE game_association AS
                 SELECT parent_game_id, child_game_id, updated_at FROM source.game_association;
                 CREATE TABLE game_association_tombstone AS
                 SELECT child_game_id, deleted_at FROM source.game_association_tombstone;
                 CREATE TABLE game_external_id_optout AS
                 SELECT game_id, updated_at, opted_out FROM source.game_external_id_optout;",
            )
            .map_err(database_error)?;
    }
    let has_external_ids: bool = transaction
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM source.sqlite_master WHERE type='table' AND name='game_external_id')",
            [],
            |row| row.get(0),
        )
        .unwrap_or(false);
    if has_external_ids {
        transaction
            .execute(
                "CREATE TABLE game_external_id AS
                 SELECT ext.game_id,ext.namespace,ext.external_id,ext.updated_at
                 FROM source.game_external_id AS ext
                 WHERE EXISTS (
                    SELECT 1 FROM source.play_time AS entry
                    WHERE entry.device_id=?1 AND entry.game_id=ext.game_id
                 )",
                [device_id],
            )
            .map_err(database_error)?;
    }
    let has_cover_cache: bool = transaction
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM source.sqlite_master WHERE type='table' AND name='game_cover_cache')",
            [],
            |row| row.get(0),
        )
        .unwrap_or(false);
    if has_cover_cache {
        transaction
            .execute(
                "CREATE TABLE game_cover_cache AS
                 SELECT cc.game_id,cc.cover_url,cc.source,cc.checked_at
                 FROM source.game_cover_cache AS cc
                 WHERE cc.cover_url IS NOT NULL
                   AND EXISTS (
                      SELECT 1 FROM source.play_time AS entry
                      WHERE entry.device_id=?1 AND entry.game_id=cc.game_id
                   )",
                [device_id],
            )
            .map_err(database_error)?;
    }
    let has_tombstones: bool = transaction
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM source.sqlite_master WHERE type='table' AND name='play_time_tombstone')",
            [],
            |row| row.get(0),
        )
        .unwrap_or(false);
    if has_tombstones {
        transaction
            .execute(
                "CREATE TABLE play_time_tombstone AS
                 SELECT session_id,deleted_at,deleted_by_device_id
                 FROM source.play_time_tombstone
                 WHERE session_id IS NOT NULL AND session_id != ''",
                [],
            )
            .map_err(database_error)?;
    }
    let has_finished: bool = transaction
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM source.sqlite_master WHERE type='table' AND name='game_finished')",
            [],
            |row| row.get(0),
        )
        .unwrap_or(false);
    if has_finished {
        transaction
            .execute(
                "CREATE TABLE game_finished AS
                 SELECT game_id,finished,updated_at,device_id
                 FROM source.game_finished
                 WHERE game_id IS NOT NULL AND game_id != '' AND finished IN (0, 1)",
                [],
            )
            .map_err(database_error)?;
    }
    transaction.commit().map_err(database_error)?;
    Ok(())
}

pub fn publish(
    source_path: &Path,
    sync_dir: &Path,
    device_id: &str,
    device_name: &str,
) -> Result<PathBuf, String> {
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
    if let Err(error) = create_snapshot(source_path, &temp, device_id, device_name) {
        let _ = fs::remove_file(&temp);
        return Err(error);
    }
    let final_path = sync_dir.join(format!("{device_id}.db"));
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

#[derive(Clone)]
pub(crate) struct PeerFile {
    pub(crate) device_id: String,
    pub(crate) path: PathBuf,
    pub(crate) mtime: i64,
    pub(crate) size: i64,
    error: Option<String>,
}

fn ensure_peer_state(conn: &Connection) -> Result<(), String> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS sync_peer_state(
            device_id TEXT PRIMARY KEY, mtime INTEGER, size INTEGER, imported_at INTEGER, device_name TEXT
        )",
    )
    .map_err(database_error)?;
    if !has_columns(conn, "sync_peer_state", &["device_name"])? {
        conn.execute_batch("ALTER TABLE sync_peer_state ADD COLUMN device_name TEXT")
            .map_err(database_error)?;
    }
    Ok(())
}

/// Trims a device name and drops control characters; `None` when nothing printable remains.
pub fn clean_device_name(raw: &str) -> Option<String> {
    let name: String = raw
        .trim()
        .chars()
        .filter(|character| !character.is_control())
        .take(MAX_DEVICE_NAME_CHARS)
        .collect();
    let name = name.trim();
    (!name.is_empty()).then(|| name.to_owned())
}

pub(crate) fn peer_files(
    sync_dir: &Path,
    local_device_id: &str,
) -> Result<Vec<PeerFile>, String> {
    let entries = match fs::read_dir(sync_dir) {
        Ok(entries) => entries,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(database_error(error)),
    };
    let mut files = Vec::new();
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
        let (mtime, size, error) = match entry.metadata() {
            Ok(metadata) if metadata.is_file() => (
                metadata
                    .modified()
                    .unwrap_or(UNIX_EPOCH)
                    .duration_since(UNIX_EPOCH)
                    .unwrap_or_default()
                    .as_nanos() as i64,
                metadata.len() as i64,
                None,
            ),
            Ok(_) => continue,
            Err(error) => (0, 0, Some(database_error(error))),
        };
        files.push(PeerFile {
            device_id: device_id.to_owned(),
            path,
            mtime,
            size,
            error,
        });
    }
    Ok(files)
}

pub(crate) fn changed_peer_files(
    conn: &Connection,
    files: Vec<PeerFile>,
) -> Result<(Vec<PeerFile>, ImportReport), String> {
    ensure_peer_state(conn)?;
    let mut changed = Vec::new();
    let mut peers = Vec::new();
    for file in files {
        if let Some(error) = file.error.as_ref() {
            peers.push(invalid(file.device_id, error.clone()));
            continue;
        }
        let previous: Option<(i64, i64)> = conn
            .query_row(
                "SELECT mtime, size FROM sync_peer_state WHERE device_id=?1",
                [&file.device_id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .ok();
        if previous == Some((file.mtime, file.size)) {
            peers.push(PeerImport {
                device_id: file.device_id,
                rows: 0,
                status: "unchanged",
                error: None,
            });
        } else {
            changed.push(file);
        }
    }
    Ok((changed, ImportReport { peers }))
}

pub(crate) fn validate_peer_files(mut files: Vec<PeerFile>) -> Vec<PeerFile> {
    for file in &mut files {
        if file.error.is_none()
            && let Err(error) = validate_peer(&file.path)
        {
            file.error = Some(error);
        }
    }
    files
}

pub(crate) fn import_validated_peer_files(
    conn: &Connection,
    files: Vec<PeerFile>,
    mut report: ImportReport,
) -> Result<ImportReport, String> {
    ensure_peer_state(conn)?;
    for file in files {
        if let Some(error) = file.error {
            report.peers.push(invalid(file.device_id, error));
            continue;
        }
        let attached = read_only_uri(&file.path);
        if let Err(error) = conn.execute("ATTACH DATABASE ?1 AS peer", [attached.as_str()]) {
            report
                .peers
                .push(invalid(file.device_id, database_error(error)));
            continue;
        }
        let transaction = (|| -> rusqlite::Result<usize> {
            conn.execute_batch("BEGIN IMMEDIATE")?;
            let peer_has_tombstones: bool = conn
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM peer.sqlite_master WHERE type='table' AND name='play_time_tombstone')",
                    [],
                    |row| row.get(0),
                )
                .unwrap_or(false);
            let local_has_tombstones: bool = conn
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='play_time_tombstone')",
                    [],
                    |row| row.get(0),
                )
                .unwrap_or(false);
            if peer_has_tombstones && local_has_tombstones {
                conn.execute(
                    "INSERT OR IGNORE INTO play_time_tombstone(session_id,deleted_at,deleted_by_device_id)
                     SELECT session_id,deleted_at,deleted_by_device_id
                     FROM peer.play_time_tombstone
                     WHERE session_id IS NOT NULL AND session_id != ''",
                    [],
                )?;
                conn.execute(
                    "DELETE FROM play_time
                     WHERE session_id IN (SELECT session_id FROM play_time_tombstone)",
                    [],
                )?;
            }
            conn.execute(DELETE_STALE_PEER_ROWS, [&file.device_id])?;
            resolve_edit_group_conflicts(conn, &file.device_id)?;
            let tombstone_filter = if local_has_tombstones {
                " AND (session_id IS NULL OR session_id NOT IN (SELECT session_id FROM play_time_tombstone))"
            } else {
                ""
            };
            let losing_groups_filter = format!(
                " AND (session_id IS NULL OR length(session_id) != 32 OR substr(session_id, 1, {EDIT_GROUP_PREFIX_LEN})
                    NOT IN (SELECT prefix FROM temp.sync_group_conflict WHERE peer_wins = 0))"
            );
            let insert_sql = format!(
                "INSERT INTO play_time(date_time,duration,game_id,migrated,session_id,device_id,started_at_utc,tz_offset_min)
                 SELECT date_time,duration,game_id,migrated,session_id,device_id,started_at_utc,tz_offset_min
                 FROM peer.play_time WHERE device_id=?1{tombstone_filter}{losing_groups_filter}
                 ON CONFLICT(session_id) DO UPDATE SET
                    date_time=excluded.date_time,duration=excluded.duration,game_id=excluded.game_id,
                    migrated=excluded.migrated,device_id=excluded.device_id,
                    started_at_utc=excluded.started_at_utc,tz_offset_min=excluded.tz_offset_min
                 WHERE play_time.device_id=excluded.device_id AND
                    (play_time.date_time IS NOT excluded.date_time OR
                     play_time.duration IS NOT excluded.duration OR
                     play_time.game_id IS NOT excluded.game_id OR
                     play_time.migrated IS NOT excluded.migrated OR
                     play_time.started_at_utc IS NOT excluded.started_at_utc OR
                     play_time.tz_offset_min IS NOT excluded.tz_offset_min)"
            );
            let rows = conn.execute(&insert_sql, [&file.device_id])?;
            conn.execute(
                "INSERT OR IGNORE INTO game_dict(game_id,name)
                 SELECT game_id,name FROM peer.game_dict
                 WHERE game_id IN (
                    SELECT DISTINCT game_id FROM peer.play_time WHERE device_id=?1
                 )",
                [&file.device_id],
            )?;
            if has_table(conn, "peer", "game_association_tombstone")
                && has_table(conn, "main", "game_association_tombstone")
            {
                // Per-child last-writer-wins: the newer of "linked to P" and "unlinked" wins;
                // a tombstone wins a tie, and between two parents the larger ID wins a tie.
                conn.execute_batch(
                    "INSERT OR IGNORE INTO game_dict(game_id,name)
                     SELECT game_id,name FROM peer.game_dict
                     WHERE game_id IN (
                        SELECT parent_game_id FROM peer.game_association
                        UNION SELECT child_game_id FROM peer.game_association
                     );
                     DELETE FROM game_association WHERE EXISTS (
                        SELECT 1 FROM peer.game_association_tombstone AS t
                        WHERE t.child_game_id = game_association.child_game_id
                          AND t.deleted_at >= game_association.updated_at
                     );
                     INSERT INTO game_association_tombstone(child_game_id, deleted_at)
                     SELECT child_game_id, deleted_at FROM peer.game_association_tombstone WHERE true
                     ON CONFLICT(child_game_id) DO UPDATE SET deleted_at = excluded.deleted_at
                     WHERE excluded.deleted_at > game_association_tombstone.deleted_at;
                     INSERT INTO game_association(parent_game_id, child_game_id, updated_at)
                     SELECT e.parent_game_id, e.child_game_id, e.updated_at FROM peer.game_association AS e
                     WHERE e.parent_game_id != e.child_game_id
                       AND e.parent_game_id IN (SELECT game_id FROM game_dict)
                       AND e.child_game_id IN (SELECT game_id FROM game_dict)
                       AND NOT EXISTS (
                          SELECT 1 FROM game_association_tombstone AS t
                          WHERE t.child_game_id = e.child_game_id AND t.deleted_at >= e.updated_at
                       )
                     ON CONFLICT(child_game_id) DO UPDATE SET
                        parent_game_id = excluded.parent_game_id,
                        updated_at = excluded.updated_at
                     WHERE excluded.updated_at > game_association.updated_at
                        OR (excluded.updated_at = game_association.updated_at
                            AND excluded.parent_game_id > game_association.parent_game_id);
                     INSERT INTO game_external_id_optout(game_id, updated_at, opted_out)
                     SELECT game_id, updated_at, opted_out FROM peer.game_external_id_optout
                     WHERE opted_out IN (0, 1)
                     ON CONFLICT(game_id) DO UPDATE SET
                        updated_at = excluded.updated_at,
                        opted_out = excluded.opted_out
                     WHERE excluded.updated_at > game_external_id_optout.updated_at
                        OR (excluded.updated_at = game_external_id_optout.updated_at
                            AND excluded.opted_out > game_external_id_optout.opted_out);",
                )?;
            }
            let peer_name: Option<String> = if has_table(conn, "peer", "device_info") {
                conn.query_row(
                    "SELECT name FROM peer.device_info WHERE device_id=?1",
                    [&file.device_id],
                    |row| row.get::<_, String>(0),
                )
                .optional()?
                .and_then(|name| clean_device_name(&name))
            } else {
                None
            };
            let peer_has_ext: bool = conn
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM peer.sqlite_master WHERE type='table' AND name='game_external_id')",
                    [],
                    |row| row.get(0),
                )
                .unwrap_or(false);
            let local_has_ext: bool = conn
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='game_external_id')",
                    [],
                    |row| row.get(0),
                )
                .unwrap_or(false);
            if peer_has_ext && local_has_ext {
                conn.execute(
                    "INSERT INTO game_external_id(game_id,namespace,external_id,updated_at)
                     SELECT game_id,namespace,external_id,updated_at FROM peer.game_external_id
                     WHERE game_id IN (
                        SELECT DISTINCT game_id FROM peer.play_time WHERE device_id=?1
                     )
                     ON CONFLICT(game_id,namespace) DO UPDATE SET
                        external_id=excluded.external_id,
                        updated_at=excluded.updated_at
                     WHERE excluded.updated_at > game_external_id.updated_at",
                    [&file.device_id],
                )?;
            }
            let peer_has_covers: bool = conn
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM peer.sqlite_master WHERE type='table' AND name='game_cover_cache')",
                    [],
                    |row| row.get(0),
                )
                .unwrap_or(false);
            let local_has_covers: bool = conn
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='game_cover_cache')",
                    [],
                    |row| row.get(0),
                )
                .unwrap_or(false);
            if peer_has_covers && local_has_covers {
                conn.execute(
                    "INSERT INTO game_cover_cache(game_id,cover_url,source,checked_at)
                     SELECT game_id,cover_url,source,checked_at FROM peer.game_cover_cache
                     WHERE cover_url IS NOT NULL
                       AND game_id IN (
                          SELECT DISTINCT game_id FROM peer.play_time WHERE device_id=?1
                       )
                     ON CONFLICT(game_id) DO UPDATE SET
                        cover_url=excluded.cover_url,
                        source=excluded.source,
                        checked_at=excluded.checked_at
                     WHERE game_cover_cache.cover_url IS NULL
                        OR excluded.checked_at > game_cover_cache.checked_at",
                    [&file.device_id],
                )?;
            }
            let peer_has_finished: bool = conn
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM peer.sqlite_master WHERE type='table' AND name='game_finished')",
                    [],
                    |row| row.get(0),
                )
                .unwrap_or(false);
            let local_has_finished: bool = conn
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='game_finished')",
                    [],
                    |row| row.get(0),
                )
                .unwrap_or(false);
            if peer_has_finished && local_has_finished {
                conn.execute(
                    "INSERT INTO game_finished(game_id,finished,updated_at,device_id)
                     SELECT game_id,finished,updated_at,device_id FROM peer.game_finished
                     WHERE game_id IS NOT NULL AND game_id != '' AND finished IN (0, 1)
                     ON CONFLICT(game_id) DO UPDATE SET
                        finished=excluded.finished,
                        updated_at=excluded.updated_at,
                        device_id=excluded.device_id
                     WHERE excluded.updated_at > game_finished.updated_at
                        OR (excluded.updated_at = game_finished.updated_at
                            AND excluded.device_id > game_finished.device_id)",
                    [],
                )?;
            }
            conn.execute(
                "INSERT INTO sync_peer_state(device_id,mtime,size,imported_at,device_name) VALUES(?1,?2,?3,?4,?5)
                 ON CONFLICT(device_id) DO UPDATE SET mtime=excluded.mtime,size=excluded.size,
                    imported_at=excluded.imported_at,device_name=excluded.device_name",
                params![file.device_id, file.mtime, file.size, now(), peer_name],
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
            (Ok(rows), Ok(())) => report.peers.push(PeerImport {
                device_id: file.device_id,
                rows,
                status: "imported",
                error: None,
            }),
            (Err(error), _) | (Ok(_), Err(error)) => {
                report
                    .peers
                    .push(invalid(file.device_id, database_error(error)));
            }
        }
    }
    if report.peers.iter().any(|peer| peer.status == "imported") {
        // Imported links, external IDs or flags can join games, so linked games share one flag.
        let propagated = conn
            .unchecked_transaction()
            .map_err(database_error)
            .and_then(|transaction| {
                crate::playtime::db::identity::propagate_finished(&transaction)?;
                transaction.commit().map_err(database_error)
            });
        if let Err(error) = propagated {
            log::warn!("Unable to share finished flags across linked games: {error}");
        }
    }
    Ok(report)
}

pub fn import_peers(
    conn: &Connection,
    sync_dir: &Path,
    local_device_id: &str,
) -> Result<ImportReport, String> {
    let files = peer_files(sync_dir, local_device_id)?;
    let (changed, report) = changed_peer_files(conn, files)?;
    import_validated_peer_files(conn, validate_peer_files(changed), report)
}

pub fn peer_freshness(conn: &Connection) -> Vec<PeerFreshness> {
    if ensure_peer_state(conn).is_err() {
        return Vec::new();
    }
    let Ok(mut statement) = conn.prepare(
        "SELECT device_id, imported_at, mtime, device_name FROM sync_peer_state ORDER BY device_id",
    ) else {
        return Vec::new();
    };
    statement
        .query_map([], |row| {
            Ok(PeerFreshness {
                device_id: row.get(0)?,
                imported_at: row.get(1)?,
                mtime: row.get(2)?,
                device_name: row.get(3)?,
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
                session_id TEXT UNIQUE, device_id TEXT DEFAULT '',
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
        let device_id = "0123456789abcdef0123456789abcdef";
        play(&connection, device_id, "local-game", 5);
        let concurrent = Connection::open(&source).unwrap();
        play(&concurrent, device_id, "new-game", 9);
        play(&concurrent, "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", "peer-game", 2);
        let path = publish(&source, &dir, device_id, "").unwrap();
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
        assert_eq!(
            snapshot
                .query_row(
                    "SELECT count(*) FROM play_time WHERE device_id<>?1",
                    [device_id],
                    |row| row.get::<_, i64>(0),
                )
                .unwrap(),
            0
        );
        drop(snapshot);
        drop(concurrent);
        drop(connection);
        fs::remove_dir_all(dir).unwrap();
    }
    #[test]
    fn snapshot_contains_only_owner_rows_and_no_foreign_tables() {
        let dir = temp_dir();
        let source = dir.join("local.db");
        let connection = Connection::open(&source).unwrap();
        schema(&connection);
        connection
            .execute_batch(
                "CREATE TABLE game_file_checksum(game_id TEXT);
                 INSERT INTO game_dict VALUES('owned-game', 'Owned');
                 INSERT INTO game_dict VALUES('foreign-game', 'Foreign');
                 INSERT INTO game_dict VALUES('orphan-game', 'Orphan');
                 INSERT INTO game_dict VALUES('null-device-game', 'Unowned');
                 INSERT INTO game_file_checksum VALUES('foreign-game');",
            )
            .unwrap();
        let device_id = "0123456789abcdef0123456789abcdef";
        play(&connection, device_id, "owned-game", 5);
        play(
            &connection,
            "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
            "foreign-game",
            7,
        );
        connection
            .execute(
                "INSERT INTO play_time(date_time,duration,game_id,migrated,session_id,device_id,started_at_utc,tz_offset_min)
                 VALUES('2026-01-01',3,'null-device-game',NULL,'null-device-session',NULL,1767225600,0)",
                [],
            )
            .unwrap();

        let path = publish(&source, &dir, device_id, "").unwrap();
        let snapshot = Connection::open(path).unwrap();
        let sessions = snapshot
            .query_row(
                "SELECT group_concat(session_id, ',') FROM
                    (SELECT session_id FROM play_time ORDER BY session_id)",
                [],
                |row| row.get::<_, Option<String>>(0),
            )
            .unwrap();
        let games = snapshot
            .query_row(
                "SELECT group_concat(game_id, ',') FROM
                    (SELECT game_id FROM game_dict ORDER BY game_id)",
                [],
                |row| row.get::<_, Option<String>>(0),
            )
            .unwrap();
        let tables = snapshot
            .query_row(
                "SELECT group_concat(name, ',') FROM
                    (SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name)",
                [],
                |row| row.get::<_, String>(0),
            )
            .unwrap();
        let dangling = snapshot
            .query_row("SELECT COUNT(*) FROM pragma_foreign_key_check", [], |row| {
                row.get::<_, i64>(0)
            })
            .unwrap();
        assert_eq!(
            (
                sessions.as_deref(),
                games.as_deref(),
                tables.as_str(),
                dangling
            ),
            (
                Some("owned-game-0123456789abcdef0123456789abcdef"),
                Some("owned-game"),
                "device_info,game_dict,play_time",
                0
            )
        );
        drop(snapshot);
        drop(connection);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn snapshot_excludes_dictionary_rows_when_an_owner_row_has_null_game_id() {
        let dir = temp_dir();
        let source = dir.join("local.db");
        let connection = Connection::open(&source).unwrap();
        schema(&connection);
        connection
            .execute_batch(
                "INSERT INTO game_dict VALUES('owned-game', 'Owned');
                 INSERT INTO game_dict VALUES('foreign-game', 'Foreign');",
            )
            .unwrap();
        let device_id = "0123456789abcdef0123456789abcdef";
        play(&connection, device_id, "owned-game", 5);
        connection
            .execute(
                "INSERT INTO play_time(date_time,duration,game_id,migrated,session_id,device_id,started_at_utc,tz_offset_min)
                 VALUES('2026-01-01',2,NULL,NULL,'owned-null-game',?1,1767225600,0)",
                [device_id],
            )
            .unwrap();

        let path = publish(&source, &dir, device_id, "").unwrap();
        let snapshot = Connection::open(path).unwrap();
        let games = snapshot
            .query_row(
                "SELECT group_concat(game_id, ',') FROM
                    (SELECT game_id FROM game_dict ORDER BY game_id)",
                [],
                |row| row.get::<_, Option<String>>(0),
            )
            .unwrap();
        assert_eq!(games.as_deref(), Some("owned-game"));
        drop(snapshot);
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
        play(&peer, "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", "foreign-game", 17);
        peer.execute_batch(
            "INSERT INTO game_dict VALUES('peer-game','Peer');
             INSERT INTO game_dict VALUES('foreign-game','Foreign')",
        )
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
        assert_eq!(
            local
                .query_row(
                    "SELECT count(*) FROM game_dict WHERE game_id='foreign-game'",
                    [],
                    |row| row.get::<_, i64>(0),
                )
                .unwrap(),
            0
        );
        let second = import_peers(&local, &dir, "local").unwrap();
        assert_eq!(second.peers[0].status, "unchanged");
        assert_eq!(peer_freshness(&local).len(), 1);
        let peer = Connection::open(&peer_path).unwrap();
        peer.execute(
            "UPDATE play_time SET duration=84 WHERE game_id='peer-game'",
            [],
        )
        .unwrap();
        play(&peer, peer_id, "new-peer-game", 11);
        drop(peer);
        let changed = import_peers(&local, &dir, "local").unwrap();
        assert_eq!(changed.peers[0].status, "imported");
        assert_eq!(
            changed.peers[0].rows,
            2
        );
        assert_eq!(
            local
                .query_row(
                    "SELECT SUM(duration) FROM play_time WHERE device_id=?1",
                    [peer_id],
                    |row| row.get::<_, i64>(0),
                )
                .unwrap(),
            95
        );

        let peer = Connection::open(&peer_path).unwrap();
        peer.execute(
            "DELETE FROM play_time WHERE game_id='new-peer-game'",
            [],
        )
        .unwrap();
        peer.execute(
            "UPDATE play_time SET duration=90 WHERE game_id='peer-game'",
            [],
        )
        .unwrap();
        drop(peer);
        import_peers(&local, &dir, "local").unwrap();
        assert_eq!(
            local
                .query_row(
                    "SELECT COUNT(*) FROM play_time WHERE device_id=?1",
                    [peer_id],
                    |row| row.get::<_, i64>(0),
                )
                .unwrap(),
            1
        );
        assert_eq!(
            local
                .query_row(
                    "SELECT SUM(duration) FROM play_time WHERE device_id=?1",
                    [peer_id],
                    |row| row.get::<_, i64>(0),
                )
                .unwrap(),
            90
        );
        drop(local);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn imports_published_snapshot_and_cleans_rows_without_correlated_scan() {
        let dir = temp_dir();
        let peer_id = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
        let source_path = dir.join("source.db");
        let peer = Connection::open(&source_path).unwrap();
        schema(&peer);
        play(&peer, peer_id, "current-peer-game", 42);
        peer.execute(
            "INSERT INTO play_time(date_time,duration,game_id,migrated,session_id,device_id,started_at_utc,tz_offset_min)
             VALUES('2026-01-01',5,'null-session-game',NULL,NULL,?1,1767225600,0)",
            [peer_id],
        )
        .unwrap();
        drop(peer);
        let published = publish(&source_path, &dir, peer_id, "").unwrap();

        let local = Connection::open_in_memory().unwrap();
        schema(&local);
        play(&local, "local", "local-game", 7);
        play(&local, peer_id, "stale-peer-game", 3);
        local
            .execute(
                "INSERT INTO play_time(date_time,duration,game_id,migrated,session_id,device_id,started_at_utc,tz_offset_min)
                 VALUES('2026-01-01',1,'old-null-session',NULL,NULL,?1,1767225600,0)",
                [peer_id],
            )
            .unwrap();

        local
            .execute_batch(&format!("ATTACH DATABASE '{}' AS peer", published.display()))
            .unwrap();
        let plan = local
            .prepare(&format!("EXPLAIN QUERY PLAN {DELETE_STALE_PEER_ROWS}"))
            .unwrap()
            .query_map([peer_id], |row| row.get::<_, String>(3))
            .unwrap()
            .collect::<Result<Vec<_>, _>>()
            .unwrap()
            .join(" ");
        assert!(!plan.contains("CORRELATED"));
        local.execute_batch("DETACH DATABASE peer").unwrap();

        let report = import_peers(&local, &dir, "local").unwrap();
        assert_eq!(report.peers[0].status, "imported");
        assert_eq!(
            local
                .query_row(
                    "SELECT group_concat(game_id, ',') FROM (SELECT game_id FROM play_time ORDER BY game_id)",
                    [],
                    |row| row.get::<_, String>(0),
                )
                .unwrap(),
            "current-peer-game,local-game,null-session-game"
        );
        assert_eq!(
            local
                .query_row(
                    "SELECT COUNT(*) FROM play_time WHERE device_id=?1 AND session_id IS NULL",
                    [peer_id],
                    |row| row.get::<_, i64>(0),
                )
                .unwrap(),
            1
        );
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

    #[test]
    fn snapshot_syncs_external_ids_and_non_null_cover_cache_across_peers() {
        let dir = temp_dir();
        let peer_id = "cccccccccccccccccccccccccccccccc";
        let peer_source = dir.join("peer-source.db");
        let peer_conn = Connection::open(&peer_source).unwrap();
        crate::playtime::db::migrate(&peer_conn, peer_id).unwrap();
        peer_conn
            .execute_batch(
                "INSERT INTO game_dict VALUES ('3430092508', 'Hades II'), ('999999', 'Unplayed');
                 INSERT INTO play_time(date_time, duration, game_id, session_id, device_id)
                   VALUES ('2026-01-01T10:00:00', 120, '3430092508', 'peer-sess-1', 'cccccccccccccccccccccccccccccccc');
                 INSERT INTO game_external_id(game_id, namespace, external_id, updated_at)
                   VALUES ('3430092508', 'steam', '1145350', 10), ('999999', 'steam', '10', 10);
                 INSERT INTO game_cover_cache(game_id, cover_url, source, checked_at)
                   VALUES ('3430092508', 'https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/1145350/header.jpg', 'metadata_steam', 10),
                          ('999999', NULL, 'none', 10);",
            )
            .unwrap();
        drop(peer_conn);

        publish(&peer_source, &dir, peer_id, "").unwrap();

        let local = Connection::open_in_memory().unwrap();
        crate::playtime::db::migrate(&local, "local-dev").unwrap();
        local
            .execute_batch(
                "INSERT INTO game_dict VALUES ('3835092410', 'Hades II');
                 INSERT INTO play_time(date_time, duration, game_id, session_id, device_id)
                   VALUES ('2026-01-02T10:00:00', 180, '3835092410', 'local-sess-1', 'local-dev');
                 INSERT INTO game_external_id(game_id, namespace, external_id, updated_at)
                   VALUES ('3835092410', 'steam', '1145350', 10);",
            )
            .unwrap();

        let report = import_peers(&local, &dir, "local-dev").unwrap();
        assert_eq!(report.peers[0].status, "imported");

        // Both devices' different non-Steam shortcut IDs now automatically share one identity via steam:1145350!
        let identities = crate::playtime::db::identity::load(&local).unwrap();
        assert_eq!(
            identities.component("3835092410").unwrap().members,
            ["3430092508", "3835092410"]
        );
        let synced_cover: String = local
            .query_row(
                "SELECT cover_url FROM game_cover_cache WHERE game_id = '3430092508'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert!(synced_cover.contains("1145350/header.jpg"));

        drop(local);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn snapshot_syncs_links_unlinks_optouts_names_and_linked_finished_flags() {
        let dir = temp_dir();
        let peer_id = "abababababababababababababababab";
        let peer_source = dir.join("peer-links.db");
        let peer = Connection::open(&peer_source).unwrap();
        crate::playtime::db::migrate(&peer, peer_id).unwrap();
        peer.execute_batch(&format!(
            "INSERT INTO game_dict VALUES ('pc-copy', 'Hades II'), ('deck-copy', 'Hades II (Deck)'), ('demo', 'Demo');
             INSERT INTO play_time(date_time, duration, game_id, session_id, device_id)
               VALUES ('2026-01-01T10:00:00', 60, 'pc-copy', 'peer-s1', '{peer_id}');
             INSERT INTO game_association(parent_game_id, child_game_id, updated_at)
               VALUES ('pc-copy', 'deck-copy', 2000);
             INSERT INTO game_association_tombstone(child_game_id, deleted_at) VALUES ('demo', 3000);
             INSERT INTO game_external_id_optout(game_id, updated_at, opted_out) VALUES ('pc-copy', 2000, 0);
             INSERT INTO game_finished(game_id, finished, updated_at, device_id)
               VALUES ('pc-copy', 1, 4000, '{peer_id}');"
        ))
        .unwrap();
        drop(peer);
        publish(&peer_source, &dir, peer_id, "Gaming PC").unwrap();

        let local = Connection::open_in_memory().unwrap();
        crate::playtime::db::migrate(&local, "local-dev").unwrap();
        local
            .execute_batch(
                "INSERT INTO game_dict VALUES ('pc-copy', 'Hades II'), ('demo', 'Demo');
                 INSERT INTO game_association(parent_game_id, child_game_id, updated_at)
                   VALUES ('pc-copy', 'demo', 1000);
                 INSERT INTO game_external_id_optout(game_id, updated_at, opted_out) VALUES ('pc-copy', 1000, 1);",
            )
            .unwrap();
        let report = import_peers(&local, &dir, "local-dev").unwrap();
        assert_eq!(report.peers[0].status, "imported");

        let edges: Vec<(String, String)> = local
            .prepare("SELECT parent_game_id, child_game_id FROM game_association ORDER BY child_game_id")
            .unwrap()
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap();
        // The peer's newer unlink removed 'demo'; its link brought in 'deck-copy' and its name.
        assert_eq!(edges, [("pc-copy".to_owned(), "deck-copy".to_owned())]);
        let optout: (i64, i64) = local
            .query_row(
                "SELECT opted_out, updated_at FROM game_external_id_optout WHERE game_id = 'pc-copy'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        assert_eq!(optout, (0, 2000));
        let finished: (i64, i64) = local
            .query_row(
                "SELECT finished, updated_at FROM game_finished WHERE game_id = 'deck-copy'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        assert_eq!(finished, (1, 4000));
        let peers = peer_freshness(&local);
        assert_eq!(peers[0].device_name.as_deref(), Some("Gaming PC"));

        // A newer local unlink beats the peer's older link.
        let newer_unlink = Connection::open_in_memory().unwrap();
        crate::playtime::db::migrate(&newer_unlink, "local-dev").unwrap();
        newer_unlink
            .execute_batch(
                "INSERT INTO game_association_tombstone(child_game_id, deleted_at) VALUES ('deck-copy', 5000);",
            )
            .unwrap();
        import_peers(&newer_unlink, &dir, "local-dev").unwrap();
        let edge_count: i64 = newer_unlink
            .query_row("SELECT count(*) FROM game_association", [], |row| row.get(0))
            .unwrap();
        assert_eq!(edge_count, 0);

        drop(local);
        drop(newer_unlink);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn device_names_are_trimmed_bounded_and_printable() {
        assert_eq!(clean_device_name("  Living room  ").as_deref(), Some("Living room"));
        assert_eq!(clean_device_name(" \n\t "), None);
        assert_eq!(clean_device_name("Deck\u{7}1").as_deref(), Some("Deck1"));
        assert_eq!(
            clean_device_name(&"x".repeat(100)).map(|name| name.chars().count()),
            Some(MAX_DEVICE_NAME_CHARS)
        );
    }

    #[test]
    fn snapshot_propagates_tombstones_and_prevents_resurrection() {
        let dir = temp_dir();
        let peer_id = "dddddddddddddddddddddddddddddddd";
        let local_id = "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";

        // Peer publishes a snapshot that contains a tombstone for local's session AND a live session of its own.
        let peer_source = dir.join("peer-source.db");
        let peer_conn = Connection::open(&peer_source).unwrap();
        crate::playtime::db::migrate(&peer_conn, peer_id).unwrap();
        peer_conn
            .execute_batch(&format!(
                "INSERT INTO game_dict VALUES ('g1', 'Hades II');
                 INSERT INTO play_time(date_time, duration, game_id, migrated, session_id, device_id, started_at_utc, tz_offset_min)
                   VALUES ('2026-12-09T10:00:00', 1200, 'g1', NULL, 'peer-sess-keep', '{peer_id}', 1765274400, 0),
                          ('2026-12-09T11:00:00', 1800, 'g1', NULL, 'peer-sess-deleted-locally', '{peer_id}', 1765278000, 0);
                 INSERT INTO play_time_tombstone(session_id, deleted_at, deleted_by_device_id)
                   VALUES ('local-sess-deleted-by-peer', 1765280000, '{peer_id}');"
            ))
            .unwrap();
        drop(peer_conn);
        publish(&peer_source, &dir, peer_id, "").unwrap();

        // Local DB has its own session (tombstoned by peer) and already tombstoned one of peer's sessions locally.
        let local = Connection::open_in_memory().unwrap();
        crate::playtime::db::migrate(&local, local_id).unwrap();
        local
            .execute_batch(&format!(
                "INSERT INTO game_dict VALUES ('g1', 'Hades II');
                 INSERT INTO play_time(date_time, duration, game_id, migrated, session_id, device_id, started_at_utc, tz_offset_min)
                   VALUES ('2026-12-09T09:00:00', 900, 'g1', NULL, 'local-sess-deleted-by-peer', '{local_id}', 1765270800, 0),
                          ('2026-12-09T12:00:00', 600, 'g1', NULL, 'local-sess-keep', '{local_id}', 1765281600, 0);
                 INSERT INTO play_time_tombstone(session_id, deleted_at, deleted_by_device_id)
                   VALUES ('peer-sess-deleted-locally', 1765280500, '{local_id}');"
            ))
            .unwrap();

        let report = import_peers(&local, &dir, local_id).unwrap();
        assert_eq!(report.peers[0].status, "imported");

        let remaining: Vec<String> = local
            .prepare("SELECT session_id FROM play_time ORDER BY session_id")
            .unwrap()
            .query_map([], |row| row.get(0))
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap();
        assert_eq!(remaining, vec!["local-sess-keep", "peer-sess-keep"]);

        let tombstones: Vec<String> = local
            .prepare("SELECT session_id FROM play_time_tombstone ORDER BY session_id")
            .unwrap()
            .query_map([], |row| row.get(0))
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap();
        assert_eq!(
            tombstones,
            vec!["local-sess-deleted-by-peer", "peer-sess-deleted-locally"]
        );

        drop(local);
        fs::remove_dir_all(dir).unwrap();
    }
}
