//! PlayTime lossless backup/restore (`.zip` / `.db`) and portable export (`.json` / `.csv`).

use crate::{
    artwork,
    playtime::{covers, db},
    state::AppState,
};
use chrono::{Datelike, Local, Timelike, Utc};
use decky_plugin::MethodResult;
use rusqlite::{Connection, OpenFlags};
use serde_json::{Value, json};
use std::{
    collections::{HashMap, HashSet},
    fs::{self, OpenOptions},
    io::Write,
    path::{Path, PathBuf},
    sync::{
        Arc,
        atomic::{AtomicU64, Ordering},
    },
};

pub const METHODS: &[&str] = &[
    "playtime_backup_export",
    "playtime_backup_inspect",
    "playtime_backup_restore",
];

const MAX_ARCHIVE_BYTES: u64 = 256 * 1024 * 1024;
const MAX_ARCHIVE_ENTRIES: usize = 4096;
const MAX_COVER_BYTES: usize = 2 * 1024 * 1024;
const SAFETY_BACKUPS_TO_KEEP: usize = 5;
const SQLITE_MAGIC: &[u8; 16] = b"SQLite format 3\0";
const ZIP_MAGIC: &[u8; 4] = b"PK\x03\x04";
const COVER_EXTENSIONS: [&str; 4] = ["jpg", "png", "webp", "jpeg"];

static NEXT_TEMP_ID: AtomicU64 = AtomicU64::new(0);

struct TempDirGuard(PathBuf);

impl TempDirGuard {
    fn create(runtime_root: &Path, prefix: &str) -> Result<Self, String> {
        let base = if runtime_root.as_os_str().is_empty() {
            std::env::temp_dir()
        } else {
            runtime_root.join("backup-tmp")
        };
        fs::create_dir_all(&base).map_err(|error| error.to_string())?;
        let id = NEXT_TEMP_ID.fetch_add(1, Ordering::Relaxed);
        let dir = base.join(format!(".{prefix}-{}-{id}", std::process::id()));
        fs::create_dir_all(&dir).map_err(|error| error.to_string())?;
        Ok(Self(dir))
    }

    fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for TempDirGuard {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn default_downloads_dir() -> PathBuf {
    if let Some(home) = std::env::var_os("DECKY_USER_HOME")
        .filter(|value| !value.is_empty())
        .or_else(|| std::env::var_os("HOME").filter(|value| !value.is_empty()))
    {
        return PathBuf::from(home).join("Downloads");
    }
    PathBuf::from("/home/deck/Downloads")
}

fn resolve_dest_dir(dest_arg: Option<&Value>) -> Result<PathBuf, String> {
    let dir = match dest_arg {
        None | Some(Value::Null) => default_downloads_dir(),
        Some(Value::String(raw)) => {
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                default_downloads_dir()
            } else {
                let path = PathBuf::from(trimmed);
                if !path.is_absolute() {
                    return Err("Export destination must be an absolute path".to_owned());
                }
                path
            }
        }
        Some(_) => return Err("dest_dir must be a string".to_owned()),
    };
    if dir.exists() && !dir.is_dir() {
        return Err("Export destination must be a folder".to_owned());
    }
    fs::create_dir_all(&dir).map_err(|error| error.to_string())?;
    Ok(dir)
}

fn is_safe_game_id(game_id: &str) -> bool {
    !game_id.is_empty()
        && game_id.len() <= 64
        && game_id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
}

fn atomic_write_file(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let parent = path
        .parent()
        .filter(|parent| !parent.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    fs::create_dir_all(parent).map_err(|error| error.to_string())?;
    let id = NEXT_TEMP_ID.fetch_add(1, Ordering::Relaxed);
    let temp = parent.join(format!(".playtime-export-{}-{id}.tmp", std::process::id()));
    let result = (|| -> Result<(), String> {
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temp)
            .map_err(|error| error.to_string())?;
        file.write_all(bytes).map_err(|error| error.to_string())?;
        file.sync_all().map_err(|error| error.to_string())?;
        drop(file);
        fs::rename(&temp, path).map_err(|error| error.to_string())?;
        Ok(())
    })();
    if result.is_err() {
        let _ = fs::remove_file(temp);
    }
    result
}

// ---------------------------------------------------------------------------
// Minimal standard PKZIP (Method 0 / Stored) writer & reader using crc32fast
// ---------------------------------------------------------------------------

struct ZipEntry<'a> {
    name: String,
    data: &'a [u8],
}

fn dos_datetime_now() -> (u16, u16) {
    let now = Utc::now();
    let year = now.year().clamp(1980, 2107) as u16;
    let date = ((year - 1980) << 9) | ((now.month() as u16) << 5) | (now.day() as u16);
    let time = ((now.hour() as u16) << 11)
        | ((now.minute() as u16) << 5)
        | ((now.second() as u16) / 2);
    (time, date)
}

fn build_stored_zip(entries: &[ZipEntry<'_>]) -> Result<Vec<u8>, String> {
    if entries.len() > u16::MAX as usize {
        return Err("Too many entries for ZIP archive".to_owned());
    }
    let (dos_time, dos_date) = dos_datetime_now();
    let mut out = Vec::new();
    let mut central = Vec::new();

    for entry in entries {
        let name_bytes = entry.name.as_bytes();
        if name_bytes.len() > u16::MAX as usize {
            return Err("ZIP entry filename is too long".to_owned());
        }
        let size = u32::try_from(entry.data.len())
            .map_err(|_| "ZIP entry exceeds 4 GiB limit".to_owned())?;
        let local_offset = u32::try_from(out.len())
            .map_err(|_| "ZIP archive exceeds 4 GiB limit".to_owned())?;
        let crc = crc32fast::hash(entry.data);

        // Local File Header
        out.extend_from_slice(&0x0403_4b50u32.to_le_bytes());
        out.extend_from_slice(&20u16.to_le_bytes()); // version needed: 2.0
        out.extend_from_slice(&0x0800u16.to_le_bytes()); // UTF-8 filename flag
        out.extend_from_slice(&0u16.to_le_bytes()); // method 0 = stored
        out.extend_from_slice(&dos_time.to_le_bytes());
        out.extend_from_slice(&dos_date.to_le_bytes());
        out.extend_from_slice(&crc.to_le_bytes());
        out.extend_from_slice(&size.to_le_bytes());
        out.extend_from_slice(&size.to_le_bytes());
        out.extend_from_slice(&(name_bytes.len() as u16).to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes()); // extra len
        out.extend_from_slice(name_bytes);
        out.extend_from_slice(entry.data);

        // Central Directory Header
        central.extend_from_slice(&0x0201_4b50u32.to_le_bytes());
        central.extend_from_slice(&20u16.to_le_bytes()); // version made by
        central.extend_from_slice(&20u16.to_le_bytes()); // version needed
        central.extend_from_slice(&0x0800u16.to_le_bytes()); // UTF-8 flag
        central.extend_from_slice(&0u16.to_le_bytes()); // method 0 = stored
        central.extend_from_slice(&dos_time.to_le_bytes());
        central.extend_from_slice(&dos_date.to_le_bytes());
        central.extend_from_slice(&crc.to_le_bytes());
        central.extend_from_slice(&size.to_le_bytes());
        central.extend_from_slice(&size.to_le_bytes());
        central.extend_from_slice(&(name_bytes.len() as u16).to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes()); // extra len
        central.extend_from_slice(&0u16.to_le_bytes()); // comment len
        central.extend_from_slice(&0u16.to_le_bytes()); // disk number
        central.extend_from_slice(&0u16.to_le_bytes()); // internal attrs
        central.extend_from_slice(&0u32.to_le_bytes()); // external attrs
        central.extend_from_slice(&local_offset.to_le_bytes());
        central.extend_from_slice(name_bytes);
    }

    let central_offset = u32::try_from(out.len())
        .map_err(|_| "ZIP archive exceeds 4 GiB limit".to_owned())?;
    let central_size = u32::try_from(central.len())
        .map_err(|_| "ZIP central directory exceeds 4 GiB limit".to_owned())?;
    let count = entries.len() as u16;
    out.extend_from_slice(&central);

    // End of Central Directory Record
    out.extend_from_slice(&0x0605_4b50u32.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes()); // disk number
    out.extend_from_slice(&0u16.to_le_bytes()); // central dir start disk
    out.extend_from_slice(&count.to_le_bytes());
    out.extend_from_slice(&count.to_le_bytes());
    out.extend_from_slice(&central_size.to_le_bytes());
    out.extend_from_slice(&central_offset.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes()); // comment len
    Ok(out)
}

fn read_u16(bytes: &[u8], offset: usize) -> Result<u16, String> {
    let slice = bytes
        .get(offset..offset + 2)
        .ok_or_else(|| "Truncated ZIP archive".to_owned())?;
    Ok(u16::from_le_bytes([slice[0], slice[1]]))
}

fn read_u32(bytes: &[u8], offset: usize) -> Result<u32, String> {
    let slice = bytes
        .get(offset..offset + 4)
        .ok_or_else(|| "Truncated ZIP archive".to_owned())?;
    Ok(u32::from_le_bytes([slice[0], slice[1], slice[2], slice[3]]))
}

fn is_safe_zip_path(name: &str) -> bool {
    if name.is_empty()
        || name.starts_with('/')
        || name.contains('\\')
        || name.contains('\0')
        || name.contains(':')
    {
        return false;
    }
    name.split('/').all(|segment| segment != "..")
}

fn read_stored_zip(bytes: &[u8]) -> Result<Vec<(String, Vec<u8>)>, String> {
    if bytes.len() < 22 {
        return Err("Invalid ZIP backup archive".to_owned());
    }
    let search_start = bytes.len().saturating_sub(22 + 65_535);
    let mut eocd_offset = None;
    for pos in (search_start..=bytes.len() - 22).rev() {
        if bytes[pos..pos + 4] == [0x50, 0x4b, 0x05, 0x06] {
            let comment_len = read_u16(bytes, pos + 20)? as usize;
            if pos + 22 + comment_len == bytes.len() {
                eocd_offset = Some(pos);
                break;
            }
        }
    }
    let eocd = eocd_offset.ok_or_else(|| "Invalid ZIP backup archive".to_owned())?;
    let total_entries = read_u16(bytes, eocd + 10)? as usize;
    if total_entries > MAX_ARCHIVE_ENTRIES {
        return Err("ZIP backup archive contains too many entries".to_owned());
    }
    let central_size = read_u32(bytes, eocd + 12)? as usize;
    let central_offset = read_u32(bytes, eocd + 16)? as usize;
    let central_end = central_offset
        .checked_add(central_size)
        .ok_or_else(|| "Invalid ZIP central directory".to_owned())?;
    if central_end > eocd {
        return Err("Invalid ZIP central directory bounds".to_owned());
    }

    let mut pos = central_offset;
    let mut total_uncompressed: u64 = 0;
    let mut result = Vec::with_capacity(total_entries);

    for _ in 0..total_entries {
        if pos + 46 > central_end || read_u32(bytes, pos)? != 0x0201_4b50 {
            return Err("Corrupt ZIP central directory entry".to_owned());
        }
        let method = read_u16(bytes, pos + 10)?;
        if method != 0 {
            return Err(
                "Unsupported ZIP compression; select a backup created by Decky Metadata or select playtime.db directly"
                    .to_owned(),
            );
        }
        let expected_crc = read_u32(bytes, pos + 16)?;
        let compressed_size = read_u32(bytes, pos + 20)? as usize;
        let uncompressed_size = read_u32(bytes, pos + 24)? as usize;
        if compressed_size != uncompressed_size {
            return Err("Corrupt stored ZIP entry size".to_owned());
        }
        let name_len = read_u16(bytes, pos + 28)? as usize;
        let extra_len = read_u16(bytes, pos + 30)? as usize;
        let comment_len = read_u16(bytes, pos + 32)? as usize;
        let local_offset = read_u32(bytes, pos + 42)? as usize;

        let name_end = pos + 46 + name_len;
        if name_end + extra_len + comment_len > central_end {
            return Err("Corrupt ZIP entry name bounds".to_owned());
        }
        let name = std::str::from_utf8(&bytes[pos + 46..name_end])
            .map_err(|_| "ZIP entry filename is not valid UTF-8".to_owned())?
            .to_owned();
        if !is_safe_zip_path(&name) {
            return Err("ZIP archive contains an unsafe file path".to_owned());
        }
        pos = name_end + extra_len + comment_len;

        // Read from Local File Header
        if local_offset + 30 > central_offset || read_u32(bytes, local_offset)? != 0x0403_4b50 {
            return Err("Corrupt ZIP local file header".to_owned());
        }
        let local_name_len = read_u16(bytes, local_offset + 26)? as usize;
        let local_extra_len = read_u16(bytes, local_offset + 28)? as usize;
        let data_start = local_offset
            .checked_add(30)
            .and_then(|v| v.checked_add(local_name_len))
            .and_then(|v| v.checked_add(local_extra_len))
            .ok_or_else(|| "Invalid ZIP local header offset".to_owned())?;
        let data_end = data_start
            .checked_add(uncompressed_size)
            .ok_or_else(|| "Invalid ZIP entry size".to_owned())?;
        if data_end > central_offset {
            return Err("Corrupt ZIP entry data bounds".to_owned());
        }
        total_uncompressed = total_uncompressed.saturating_add(uncompressed_size as u64);
        if total_uncompressed > MAX_ARCHIVE_BYTES {
            return Err("Backup archive exceeds maximum allowed size".to_owned());
        }
        let data = &bytes[data_start..data_end];
        if crc32fast::hash(data) != expected_crc {
            return Err(format!("Backup archive checksum mismatch for {name}"));
        }
        result.push((name, data.to_vec()));
    }

    Ok(result)
}

// ---------------------------------------------------------------------------
// Inspection / Validation helpers
// ---------------------------------------------------------------------------

struct DbCounts {
    games: i64,
    sessions: i64,
    finished_games: i64,
}

fn table_exists(conn: &Connection, schema: &str, table: &str) -> bool {
    conn.query_row(
        &format!("SELECT EXISTS(SELECT 1 FROM {schema}.sqlite_master WHERE type='table' AND name=?1)"),
        [table],
        |row| row.get::<_, bool>(0),
    )
    .unwrap_or(false)
}

fn table_columns(conn: &Connection, schema: &str, table: &str) -> Result<HashSet<String>, String> {
    let mut stmt = conn
        .prepare(&format!("PRAGMA {schema}.table_info({table})"))
        .map_err(|error| error.to_string())?;
    let cols = stmt
        .query_map([], |row| row.get::<_, String>(1))
        .map_err(|error| error.to_string())?
        .collect::<Result<HashSet<_>, _>>()
        .map_err(|error| error.to_string())?;
    Ok(cols)
}

fn validate_and_count_sqlite(path: &Path) -> Result<DbCounts, String> {
    let conn = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)
        .map_err(|error| format!("Not a valid SQLite database: {error}"))?;
    let check: String = conn
        .query_row("PRAGMA quick_check", [], |row| row.get(0))
        .map_err(|error| error.to_string())?;
    if check != "ok" {
        return Err(format!("Database integrity check failed: {check}"));
    }
    let play_cols = table_columns(&conn, "main", "play_time")?;
    for required in ["date_time", "duration", "game_id"] {
        if !play_cols.contains(required) {
            return Err("Backup database is missing required play_time columns".to_owned());
        }
    }
    let dict_cols = table_columns(&conn, "main", "game_dict")?;
    for required in ["game_id", "name"] {
        if !dict_cols.contains(required) {
            return Err("Backup database is missing required game_dict columns".to_owned());
        }
    }
    let sessions: i64 = conn
        .query_row("SELECT COUNT(*) FROM play_time", [], |row| row.get(0))
        .map_err(|error| error.to_string())?;
    let games: i64 = conn
        .query_row(
            "SELECT COUNT(DISTINCT game_id) FROM (
                SELECT game_id FROM game_dict WHERE game_id IS NOT NULL AND game_id != ''
                UNION
                SELECT game_id FROM play_time WHERE game_id IS NOT NULL AND game_id != ''
            )",
            [],
            |row| row.get(0),
        )
        .map_err(|error| error.to_string())?;
    let finished_games: i64 = if table_exists(&conn, "main", "game_finished") {
        conn.query_row(
            "SELECT COUNT(*) FROM game_finished WHERE finished = 1",
            [],
            |row| row.get(0),
        )
        .unwrap_or(0)
    } else {
        0
    };
    Ok(DbCounts {
        games,
        sessions,
        finished_games,
    })
}

fn count_active_db(conn: &Connection) -> Result<DbCounts, String> {
    let sessions: i64 = conn
        .query_row("SELECT COUNT(*) FROM play_time", [], |row| row.get(0))
        .map_err(|error| error.to_string())?;
    let games: i64 = conn
        .query_row(
            "SELECT COUNT(DISTINCT game_id) FROM (
                SELECT game_id FROM game_dict WHERE game_id IS NOT NULL AND game_id != ''
                UNION
                SELECT game_id FROM play_time WHERE game_id IS NOT NULL AND game_id != ''
            )",
            [],
            |row| row.get(0),
        )
        .map_err(|error| error.to_string())?;
    let finished_games: i64 = if table_exists(conn, "main", "game_finished") {
        conn.query_row(
            "SELECT COUNT(*) FROM game_finished WHERE finished = 1",
            [],
            |row| row.get(0),
        )
        .unwrap_or(0)
    } else {
        0
    };
    Ok(DbCounts {
        games,
        sessions,
        finished_games,
    })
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
    uri.push_str("?mode=ro&immutable=1");
    uri
}

struct ExtractedBackup {
    _temp_dir: TempDirGuard,
    format: &'static str,
    db_path: PathBuf,
    covers: Vec<(String, Vec<u8>)>,
    steam_id: Option<String>,
    created_at: Option<String>,
    counts: DbCounts,
}

fn parse_cover_entry(name: &str, data: &[u8]) -> Option<(String, Vec<u8>)> {
    let file_name = name.strip_prefix("covers/")?;
    if file_name.is_empty() || file_name.contains('/') || data.is_empty() || data.len() > MAX_COVER_BYTES {
        return None;
    }
    let (stem, ext) = file_name.rsplit_once('.')?;
    if !is_safe_game_id(stem) || !COVER_EXTENSIONS.contains(&ext) {
        return None;
    }
    let (sniffed_ext, _) = artwork::sniff_image_format(data)?;
    Some((format!("{stem}.{sniffed_ext}"), data.to_vec()))
}

fn extract_and_validate_backup(runtime_root: &Path, source_path: &Path) -> Result<ExtractedBackup, String> {
    let meta = fs::metadata(source_path).map_err(|error| error.to_string())?;
    if !meta.is_file() {
        return Err("Selected backup path is not a regular file".to_owned());
    }
    if meta.len() == 0 || meta.len() > MAX_ARCHIVE_BYTES {
        return Err("Backup file is empty or exceeds maximum size (256 MiB)".to_owned());
    }
    let raw = fs::read(source_path).map_err(|error| error.to_string())?;
    let temp = TempDirGuard::create(runtime_root, "restore")?;
    let db_path = temp.path().join("playtime.db");

    if raw.starts_with(ZIP_MAGIC) {
        let entries = read_stored_zip(&raw)?;
        let mut db_bytes: Option<Vec<u8>> = None;
        let mut manifest: Option<Value> = None;
        let mut cover_entries: Vec<(String, Vec<u8>)> = Vec::new();
        for (name, data) in entries {
            if name == "playtime.db" {
                db_bytes = Some(data);
            } else if name == "manifest.json" {
                manifest = serde_json::from_slice(&data).ok();
            } else if let Some(cover) = parse_cover_entry(&name, &data) {
                cover_entries.push(cover);
            }
        }
        let db_bytes = db_bytes
            .ok_or_else(|| "Backup archive does not contain playtime.db".to_owned())?;
        if !db_bytes.starts_with(SQLITE_MAGIC) {
            return Err("Backup archive playtime.db is not a valid SQLite database".to_owned());
        }
        fs::write(&db_path, &db_bytes).map_err(|error| error.to_string())?;
        let counts = validate_and_count_sqlite(&db_path)?;
        let steam_id = manifest
            .as_ref()
            .and_then(|value| value.get("steam_id"))
            .and_then(Value::as_str)
            .map(str::to_owned);
        let created_at = manifest
            .as_ref()
            .and_then(|value| value.get("created_at"))
            .and_then(Value::as_str)
            .map(str::to_owned);
        Ok(ExtractedBackup {
            _temp_dir: temp,
            format: "zip",
            db_path,
            covers: cover_entries,
            steam_id,
            created_at,
            counts,
        })
    } else if raw.starts_with(SQLITE_MAGIC) {
        fs::write(&db_path, &raw).map_err(|error| error.to_string())?;
        let counts = validate_and_count_sqlite(&db_path)?;
        Ok(ExtractedBackup {
            _temp_dir: temp,
            format: "db",
            db_path,
            covers: Vec::new(),
            steam_id: None,
            created_at: None,
            counts,
        })
    } else {
        Err("Selected file is not a valid PlayTime .zip backup or SQLite .db file".to_owned())
    }
}

// ---------------------------------------------------------------------------
// Export implementations (zip, json, csv)
// ---------------------------------------------------------------------------

struct ZipBackupResult {
    bytes: usize,
    counts: DbCounts,
    covers: usize,
}

async fn write_zip_backup_to_path(
    db: &db::DbState,
    runtime_root: &Path,
    steam_id: &str,
    dest_file: &Path,
) -> Result<ZipBackupResult, String> {
    let temp = TempDirGuard::create(runtime_root, "zip-export")?;
    let snapshot_db = temp.path().join("playtime.db");
    let snapshot_db_str = snapshot_db.to_string_lossy().into_owned();
    let user = steam_id.to_owned();
    let (counts, game_ids) = db
        .with_conn_for_user(user, move |conn| {
            conn.execute("VACUUM INTO ?1", [&snapshot_db_str])
                .map_err(|error| error.to_string())?;
            let counts = count_active_db(conn)?;
            let mut stmt = conn
                .prepare(
                    "SELECT DISTINCT game_id FROM (
                        SELECT game_id FROM game_dict WHERE game_id IS NOT NULL AND game_id != ''
                        UNION
                        SELECT game_id FROM play_time WHERE game_id IS NOT NULL AND game_id != ''
                        UNION
                        SELECT game_id FROM game_finished WHERE game_id IS NOT NULL AND game_id != ''
                    )",
                )
                .map_err(|error| error.to_string())?;
            let ids = stmt
                .query_map([], |row| row.get::<_, String>(0))
                .map_err(|error| error.to_string())?
                .collect::<Result<HashSet<_>, _>>()
                .map_err(|error| error.to_string())?;
            Ok((counts, ids))
        })
        .await?;

    let runtime_root = runtime_root.to_path_buf();
    let dest_file = dest_file.to_path_buf();
    let steam_id = steam_id.to_owned();
    let device_id = db.device_id();
    let (bytes, cover_count) = tokio::task::spawn_blocking(move || -> Result<(usize, usize), String> {
        let db_bytes = fs::read(&snapshot_db).map_err(|error| error.to_string())?;
        let mut cover_files: Vec<(String, Vec<u8>)> = Vec::new();
        if let Some(cover_dir) = covers::covers_dir(&runtime_root) {
            if let Ok(entries) = fs::read_dir(&cover_dir) {
                for entry in entries.flatten() {
                    let path = entry.path();
                    if !path.is_file() {
                        continue;
                    }
                    let Some(file_name) = path.file_name().and_then(|name| name.to_str()) else {
                        continue;
                    };
                    let Some((stem, ext)) = file_name.rsplit_once('.') else {
                        continue;
                    };
                    if !game_ids.contains(stem)
                        || !is_safe_game_id(stem)
                        || !COVER_EXTENSIONS.contains(&ext)
                    {
                        continue;
                    }
                    if let Ok(data) = fs::read(&path) {
                        if !data.is_empty() && data.len() <= MAX_COVER_BYTES {
                            cover_files.push((format!("covers/{file_name}"), data));
                        }
                    }
                }
            }
        }
        cover_files.sort_by(|a, b| a.0.cmp(&b.0));
        let cover_count = cover_files.len();
        let manifest = serde_json::to_vec_pretty(&json!({
            "format": "decky-metadata-playtime-backup",
            "format_version": 1,
            "created_at": Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, true),
            "steam_id": steam_id,
            "device_id": device_id,
            "counts": {
                "games": counts.games,
                "sessions": counts.sessions,
                "finished_games": counts.finished_games,
                "covers": cover_count,
            }
        }))
        .map_err(|error| error.to_string())?;

        let mut zip_entries = Vec::with_capacity(2 + cover_files.len());
        zip_entries.push(ZipEntry {
            name: "manifest.json".to_owned(),
            data: &manifest,
        });
        zip_entries.push(ZipEntry {
            name: "playtime.db".to_owned(),
            data: &db_bytes,
        });
        for (name, data) in &cover_files {
            zip_entries.push(ZipEntry {
                name: name.clone(),
                data: data.as_slice(),
            });
        }
        let archive = build_stored_zip(&zip_entries)?;
        atomic_write_file(&dest_file, &archive)?;
        Ok((archive.len(), cover_count))
    })
    .await
    .map_err(|error| error.to_string())??;

    Ok(ZipBackupResult {
        bytes,
        counts,
        covers: cover_count,
    })
}

struct PortableGameRow {
    game_id: String,
    name: String,
    total_seconds: i64,
    sessions: i64,
    first_played: Option<String>,
    last_played: Option<String>,
    finished: bool,
}

fn query_portable_games(conn: &Connection) -> Result<Vec<PortableGameRow>, String> {
    let has_finished = table_exists(conn, "main", "game_finished");
    let sql = if has_finished {
        "WITH all_ids AS (
            SELECT game_id FROM game_dict WHERE game_id IS NOT NULL AND game_id != ''
            UNION
            SELECT game_id FROM play_time WHERE game_id IS NOT NULL AND game_id != ''
            UNION
            SELECT game_id FROM game_finished WHERE game_id IS NOT NULL AND game_id != '' AND finished = 1
        ),
        agg AS (
            SELECT game_id,
                   COALESCE(SUM(duration), 0) AS total_seconds,
                   COUNT(*) AS sessions,
                   MIN(date_time) AS first_played,
                   MAX(date_time) AS last_played
            FROM play_time
            WHERE game_id IS NOT NULL AND game_id != ''
            GROUP BY game_id
        )
        SELECT all_ids.game_id,
               COALESCE(dict.name, '') AS name,
               COALESCE(agg.total_seconds, 0) AS total_seconds,
               COALESCE(agg.sessions, 0) AS sessions,
               agg.first_played,
               agg.last_played,
               COALESCE(fin.finished, 0) AS finished
        FROM all_ids
        LEFT JOIN game_dict AS dict ON dict.game_id = all_ids.game_id
        LEFT JOIN agg ON agg.game_id = all_ids.game_id
        LEFT JOIN game_finished AS fin ON fin.game_id = all_ids.game_id
        ORDER BY total_seconds DESC, LOWER(COALESCE(dict.name, all_ids.game_id)) ASC"
    } else {
        "WITH all_ids AS (
            SELECT game_id FROM game_dict WHERE game_id IS NOT NULL AND game_id != ''
            UNION
            SELECT game_id FROM play_time WHERE game_id IS NOT NULL AND game_id != ''
        ),
        agg AS (
            SELECT game_id,
                   COALESCE(SUM(duration), 0) AS total_seconds,
                   COUNT(*) AS sessions,
                   MIN(date_time) AS first_played,
                   MAX(date_time) AS last_played
            FROM play_time
            WHERE game_id IS NOT NULL AND game_id != ''
            GROUP BY game_id
        )
        SELECT all_ids.game_id,
               COALESCE(dict.name, '') AS name,
               COALESCE(agg.total_seconds, 0) AS total_seconds,
               COALESCE(agg.sessions, 0) AS sessions,
               agg.first_played,
               agg.last_played,
               0 AS finished
        FROM all_ids
        LEFT JOIN game_dict AS dict ON dict.game_id = all_ids.game_id
        LEFT JOIN agg ON agg.game_id = all_ids.game_id
        ORDER BY total_seconds DESC, LOWER(COALESCE(dict.name, all_ids.game_id)) ASC"
    };
    let mut stmt = conn.prepare(sql).map_err(|error| error.to_string())?;
    let rows = stmt
        .query_map([], |row| {
            Ok(PortableGameRow {
                game_id: row.get(0)?,
                name: row.get(1)?,
                total_seconds: row.get(2)?,
                sessions: row.get(3)?,
                first_played: row.get(4)?,
                last_played: row.get(5)?,
                finished: row.get::<_, i64>(6)? == 1,
            })
        })
        .map_err(|error| error.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|error| error.to_string())?;
    Ok(rows)
}

fn csv_escape(value: &str) -> String {
    if value.contains([',', '"', '\n', '\r']) {
        format!("\"{}\"", value.replace('"', "\"\""))
    } else {
        value.to_owned()
    }
}

async fn export_json(
    db: &db::DbState,
    steam_id: &str,
    dest_file: &Path,
) -> Result<(usize, DbCounts), String> {
    let user = steam_id.to_owned();
    let payload = db
        .with_conn_for_user(user.clone(), move |conn| {
            let games = query_portable_games(conn)?;
            let name_map: HashMap<&str, &str> = games
                .iter()
                .map(|g| (g.game_id.as_str(), g.name.as_str()))
                .collect();
            let mut session_stmt = conn
                .prepare(
                    "SELECT session_id, game_id, date_time, duration, started_at_utc, tz_offset_min, device_id, migrated
                     FROM play_time
                     ORDER BY date_time ASC, rowid ASC",
                )
                .map_err(|error| error.to_string())?;
            let sessions = session_stmt
                .query_map([], |row| {
                    let game_id: String = row.get(1)?;
                    Ok(json!({
                        "session_id": row.get::<_, Option<String>>(0)?,
                        "game_id": game_id,
                        "game_name": name_map.get(game_id.as_str()).copied().unwrap_or(""),
                        "date_time": row.get::<_, String>(2)?,
                        "duration": row.get::<_, i64>(3)?,
                        "started_at_utc": row.get::<_, Option<i64>>(4)?,
                        "tz_offset_min": row.get::<_, Option<i64>>(5)?,
                        "device_id": row.get::<_, Option<String>>(6)?,
                        "migrated": row.get::<_, Option<String>>(7)?,
                    }))
                })
                .map_err(|error| error.to_string())?
                .collect::<Result<Vec<_>, _>>()
                .map_err(|error| error.to_string())?;

            let associations = if table_exists(conn, "main", "game_association") {
                let mut stmt = conn
                    .prepare("SELECT parent_game_id, child_game_id, created_at FROM game_association ORDER BY id ASC")
                    .map_err(|error| error.to_string())?;
                stmt.query_map([], |row| {
                    Ok(json!({
                        "parent_game_id": row.get::<_, String>(0)?,
                        "child_game_id": row.get::<_, String>(1)?,
                        "created_at": row.get::<_, Option<String>>(2)?,
                    }))
                })
                .map_err(|error| error.to_string())?
                .collect::<Result<Vec<_>, _>>()
                .map_err(|error| error.to_string())?
            } else {
                Vec::new()
            };

            let tracking_status = if table_exists(conn, "main", "game_tracking_status") {
                let mut stmt = conn
                    .prepare("SELECT game_id, status, updated_at FROM game_tracking_status ORDER BY game_id ASC")
                    .map_err(|error| error.to_string())?;
                stmt.query_map([], |row| {
                    Ok(json!({
                        "game_id": row.get::<_, String>(0)?,
                        "status": row.get::<_, String>(1)?,
                        "updated_at": row.get::<_, Option<String>>(2)?,
                    }))
                })
                .map_err(|error| error.to_string())?
                .collect::<Result<Vec<_>, _>>()
                .map_err(|error| error.to_string())?
            } else {
                Vec::new()
            };

            let total_seconds: i64 = games.iter().map(|g| g.total_seconds).sum();
            let finished_games = games.iter().filter(|g| g.finished).count() as i64;
            let counts = DbCounts {
                games: games.len() as i64,
                sessions: sessions.len() as i64,
                finished_games,
            };
            let games_json: Vec<Value> = games
                .iter()
                .map(|g| {
                    json!({
                        "game_id": g.game_id,
                        "name": g.name,
                        "total_seconds": g.total_seconds,
                        "sessions": g.sessions,
                        "first_played": g.first_played,
                        "last_played": g.last_played,
                        "finished": g.finished,
                    })
                })
                .collect();

            let document = json!({
                "format": "decky-metadata-playtime-export",
                "format_version": 1,
                "exported_at": Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, true),
                "steam_id": user,
                "summary": {
                    "games": counts.games,
                    "sessions": counts.sessions,
                    "finished_games": counts.finished_games,
                    "total_seconds": total_seconds,
                },
                "games": games_json,
                "sessions": sessions,
                "associations": associations,
                "tracking_status": tracking_status,
            });
            let bytes = serde_json::to_vec_pretty(&document).map_err(|error| error.to_string())?;
            Ok((bytes, counts))
        })
        .await?;

    let (bytes, counts) = payload;
    let dest_file = dest_file.to_path_buf();
    let len = bytes.len();
    tokio::task::spawn_blocking(move || atomic_write_file(&dest_file, &bytes))
        .await
        .map_err(|error| error.to_string())??;
    Ok((len, counts))
}

async fn export_csv(
    db: &db::DbState,
    steam_id: &str,
    dest_file: &Path,
) -> Result<(usize, DbCounts), String> {
    let user = steam_id.to_owned();
    let (csv_bytes, counts) = db
        .with_conn_for_user(user, move |conn| {
            let games = query_portable_games(conn)?;
            let sessions: i64 = games.iter().map(|g| g.sessions).sum();
            let finished_games = games.iter().filter(|g| g.finished).count() as i64;
            let mut out = String::from(
                "game_id,name,total_seconds,total_hours,sessions,first_played,last_played,finished\n",
            );
            for game in &games {
                let hours = format!("{:.2}", game.total_seconds as f64 / 3600.0);
                out.push_str(&format!(
                    "{},{},{},{},{},{},{},{}\n",
                    csv_escape(&game.game_id),
                    csv_escape(&game.name),
                    game.total_seconds,
                    hours,
                    game.sessions,
                    csv_escape(game.first_played.as_deref().unwrap_or("")),
                    csv_escape(game.last_played.as_deref().unwrap_or("")),
                    if game.finished { "true" } else { "false" },
                ));
            }
            let counts = DbCounts {
                games: games.len() as i64,
                sessions,
                finished_games,
            };
            Ok((out.into_bytes(), counts))
        })
        .await?;

    let dest_file = dest_file.to_path_buf();
    let len = csv_bytes.len();
    tokio::task::spawn_blocking(move || atomic_write_file(&dest_file, &csv_bytes))
        .await
        .map_err(|error| error.to_string())??;
    Ok((len, counts))
}

// ---------------------------------------------------------------------------
// Restore implementations (safety backup, merge, replace, cover restore)
// ---------------------------------------------------------------------------

async fn create_safety_backup(
    db: &db::DbState,
    runtime_root: &Path,
    steam_id: &str,
) -> Result<PathBuf, String> {
    let backup_dir = runtime_root.join("backups");
    fs::create_dir_all(&backup_dir).map_err(|error| error.to_string())?;
    let stamp = Local::now().format("%Y-%m-%d-%H%M%S");
    let unique = NEXT_TEMP_ID.fetch_add(1, Ordering::Relaxed);
    let prefix = format!("pre-restore-{steam_id}-");
    let filename = format!("{prefix}{stamp}-{unique}.zip");
    let dest = backup_dir.join(filename);
    write_zip_backup_to_path(db, runtime_root, steam_id, &dest).await?;

    // Prune older safety backups for this account, keeping newest SAFETY_BACKUPS_TO_KEEP.
    let mut existing: Vec<(std::time::SystemTime, PathBuf)> = fs::read_dir(&backup_dir)
        .ok()
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|entry| {
            let path = entry.path();
            let name = path.file_name()?.to_str()?;
            if !name.starts_with(&prefix) || !name.ends_with(".zip") {
                return None;
            }
            let mtime = entry.metadata().ok()?.modified().ok()?;
            Some((mtime, path))
        })
        .collect();
    existing.sort_by(|a, b| b.0.cmp(&a.0));
    for (_, old_path) in existing.into_iter().skip(SAFETY_BACKUPS_TO_KEEP) {
        let _ = fs::remove_file(old_path);
    }
    Ok(dest)
}

fn restore_covers(
    runtime_root: &Path,
    cover_files: &[(String, Vec<u8>)],
    overwrite: bool,
) -> Result<usize, String> {
    if cover_files.is_empty() {
        return Ok(0);
    }
    let Some(dir) = covers::covers_dir(runtime_root) else {
        return Ok(0);
    };
    fs::create_dir_all(&dir).map_err(|error| error.to_string())?;
    let mut restored = 0usize;
    for (file_name, data) in cover_files {
        let Some((stem, _ext)) = file_name.rsplit_once('.') else {
            continue;
        };
        if !overwrite {
            let already_present = COVER_EXTENSIONS
                .iter()
                .any(|ext| dir.join(format!("{stem}.{ext}")).is_file());
            if already_present {
                continue;
            }
        }
        let target = dir.join(file_name);
        atomic_write_file(&target, data)?;
        restored += 1;
    }
    Ok(restored)
}

fn merge_backup_db(conn: &Connection, source_db: &Path, local_device_id: &str) -> Result<DbCounts, String> {
    let uri = read_only_uri(source_db);
    conn.execute("ATTACH DATABASE ?1 AS backup_src", [uri.as_str()])
        .map_err(|error| error.to_string())?;

    let outcome = (|| -> Result<DbCounts, String> {
        conn.execute_batch("BEGIN IMMEDIATE")
            .map_err(|error| error.to_string())?;

        // 1. Game dictionary (keep existing names, add missing games).
        conn.execute(
            "INSERT OR IGNORE INTO game_dict(game_id, name)
             SELECT game_id, name FROM backup_src.game_dict
             WHERE game_id IS NOT NULL AND game_id != ''",
            [],
        )
        .map_err(|error| error.to_string())?;

        // 2. Tombstones (if present in backup).
        if table_exists(conn, "backup_src", "play_time_tombstone") {
            conn.execute(
                "INSERT OR IGNORE INTO play_time_tombstone(session_id, deleted_at, deleted_by_device_id)
                 SELECT session_id, deleted_at, deleted_by_device_id
                 FROM backup_src.play_time_tombstone
                 WHERE session_id IS NOT NULL AND session_id != ''",
                [],
            )
            .map_err(|error| error.to_string())?;
        }

        // 3. Play sessions (deduplicate by session_id when available, else content-based for legacy rows).
        let src_cols = table_columns(conn, "backup_src", "play_time")?;
        let has_migrated = src_cols.contains("migrated");
        let has_session_id = src_cols.contains("session_id");
        let has_device_id = src_cols.contains("device_id");
        let has_started_at = src_cols.contains("started_at_utc");
        let has_tz = src_cols.contains("tz_offset_min");

        let migrated_expr = if has_migrated { "migrated" } else { "NULL" };
        let device_expr = if has_device_id {
            "CASE WHEN device_id IS NULL OR device_id = '' THEN ?1 ELSE device_id END"
        } else {
            "?1"
        };
        let started_expr = if has_started_at { "started_at_utc" } else { "NULL" };
        let tz_expr = if has_tz { "tz_offset_min" } else { "NULL" };

        if has_session_id {
            // Rows with non-empty session_id: insert if not already present and not tombstoned.
            let sql = format!(
                "INSERT OR IGNORE INTO play_time(date_time, duration, game_id, migrated, session_id, device_id, started_at_utc, tz_offset_min)
                 SELECT date_time, duration, game_id, {migrated_expr}, session_id, {device_expr}, {started_expr}, {tz_expr}
                 FROM backup_src.play_time
                 WHERE session_id IS NOT NULL AND session_id != ''
                   AND session_id NOT IN (SELECT session_id FROM play_time_tombstone)"
            );
            conn.execute(&sql, [local_device_id])
                .map_err(|error| error.to_string())?;
        }

        // Legacy rows without session_id: avoid duplicating exact (game_id, date_time, duration, migrated) rows.
        let legacy_where = if has_session_id {
            "(src.session_id IS NULL OR src.session_id = '') AND "
        } else {
            ""
        };
        let legacy_sql = format!(
            "INSERT INTO play_time(date_time, duration, game_id, migrated, session_id, device_id, started_at_utc, tz_offset_min)
             SELECT src.date_time, src.duration, src.game_id, {migrated_expr},
                    lower(hex(randomblob(16))), {device_expr}, {started_expr}, {tz_expr}
             FROM backup_src.play_time AS src
             WHERE {legacy_where} NOT EXISTS (
                 SELECT 1 FROM play_time AS dst
                 WHERE dst.game_id = src.game_id
                   AND dst.date_time = src.date_time
                   AND dst.duration = src.duration
                   AND COALESCE(dst.migrated, '') = COALESCE({migrated_expr}, '')
             )"
        );
        conn.execute(&legacy_sql, [local_device_id])
            .map_err(|error| error.to_string())?;

        // 4. Finished flags (LWW merge).
        if table_exists(conn, "backup_src", "game_finished") {
            conn.execute(
                "INSERT INTO game_finished(game_id, finished, updated_at, device_id)
                 SELECT game_id, finished, updated_at, device_id FROM backup_src.game_finished
                 WHERE game_id IS NOT NULL AND game_id != '' AND finished IN (0, 1)
                 ON CONFLICT(game_id) DO UPDATE SET
                    finished = excluded.finished,
                    updated_at = excluded.updated_at,
                    device_id = excluded.device_id
                 WHERE excluded.updated_at > game_finished.updated_at
                    OR (excluded.updated_at = game_finished.updated_at
                        AND excluded.device_id > game_finished.device_id)",
                [],
            )
            .map_err(|error| error.to_string())?;
        }

        // 5. Tracking rules (fill missing).
        if table_exists(conn, "backup_src", "game_tracking_status") {
            conn.execute(
                "INSERT OR IGNORE INTO game_tracking_status(game_id, status, updated_at)
                 SELECT game_id, status, updated_at FROM backup_src.game_tracking_status
                 WHERE game_id IN (SELECT game_id FROM game_dict)
                   AND status IN ('pause', 'hidden', 'ignore')",
                [],
            )
            .map_err(|error| error.to_string())?;
        }

        // 6. Game associations (only add non-conflicting parent->child links where neither reverses an existing parent).
        if table_exists(conn, "backup_src", "game_association") {
            conn.execute(
                "INSERT OR IGNORE INTO game_association(parent_game_id, child_game_id, created_at)
                 SELECT parent_game_id, child_game_id, created_at
                 FROM backup_src.game_association AS src
                 WHERE src.parent_game_id != src.child_game_id
                   AND src.parent_game_id IN (SELECT game_id FROM game_dict)
                   AND src.child_game_id IN (SELECT game_id FROM game_dict)
                   AND src.child_game_id NOT IN (SELECT child_game_id FROM game_association)
                   AND src.child_game_id NOT IN (SELECT parent_game_id FROM game_association)
                   AND src.parent_game_id NOT IN (SELECT child_game_id FROM game_association)",
                [],
            )
            .map_err(|error| error.to_string())?;
        }

        // 7. External IDs & cover cache.
        if table_exists(conn, "backup_src", "game_external_id") {
            conn.execute(
                "INSERT INTO game_external_id(game_id, namespace, external_id, updated_at)
                 SELECT game_id, namespace, external_id, updated_at FROM backup_src.game_external_id
                 WHERE true
                 ON CONFLICT(game_id, namespace) DO UPDATE SET
                    external_id = excluded.external_id,
                    updated_at = excluded.updated_at
                 WHERE excluded.updated_at > game_external_id.updated_at",
                [],
            )
            .map_err(|error| error.to_string())?;
        }
        if table_exists(conn, "backup_src", "game_cover_cache") {
            conn.execute(
                "INSERT INTO game_cover_cache(game_id, cover_url, source, checked_at)
                 SELECT game_id, cover_url, source, checked_at FROM backup_src.game_cover_cache
                 WHERE cover_url IS NOT NULL
                 ON CONFLICT(game_id) DO UPDATE SET
                    cover_url = excluded.cover_url,
                    source = excluded.source,
                    checked_at = excluded.checked_at
                 WHERE game_cover_cache.cover_url IS NULL
                    OR excluded.checked_at > game_cover_cache.checked_at",
                [],
            )
            .map_err(|error| error.to_string())?;
        }

        let counts = count_active_db(conn)?;
        conn.execute_batch("COMMIT")
            .map_err(|error| error.to_string())?;
        Ok(counts)
    })();

    if outcome.is_err() {
        let _ = conn.execute_batch("ROLLBACK");
    }
    let _ = conn.execute_batch("DETACH DATABASE backup_src");
    outcome
}

// ---------------------------------------------------------------------------
// RPC Dispatch
// ---------------------------------------------------------------------------

pub async fn dispatch(state: Arc<AppState>, method: &str, args: Vec<Value>) -> MethodResult {
    let db = &state.playtime.db;
    let user = db.current_user().ok_or("playtime_no_user")?;
    let runtime_root = state.playtime.runtime_root.clone();

    match method {
        "playtime_backup_export" => {
            let format = args
                .first()
                .and_then(Value::as_str)
                .ok_or("format must be 'zip', 'json', or 'csv'")?;
            if !matches!(format, "zip" | "json" | "csv") {
                return Err("format must be 'zip', 'json', or 'csv'".to_owned());
            }
            let dest_dir = resolve_dest_dir(args.get(1))?;
            let stamp = Local::now().format("%Y-%m-%d-%H%M%S");
            let filename = format!("Decky-Metadata-PlayTime-{user}-{stamp}.{format}");
            let dest_file = dest_dir.join(&filename);

            match format {
                "zip" => {
                    let result =
                        write_zip_backup_to_path(db, &runtime_root, &user, &dest_file).await?;
                    Ok(json!({
                        "path": dest_file.to_string_lossy(),
                        "filename": filename,
                        "format": "zip",
                        "bytes": result.bytes,
                        "games": result.counts.games,
                        "sessions": result.counts.sessions,
                        "finished_games": result.counts.finished_games,
                        "covers": result.covers,
                    }))
                }
                "json" => {
                    let (bytes, counts) = export_json(db, &user, &dest_file).await?;
                    Ok(json!({
                        "path": dest_file.to_string_lossy(),
                        "filename": filename,
                        "format": "json",
                        "bytes": bytes,
                        "games": counts.games,
                        "sessions": counts.sessions,
                        "finished_games": counts.finished_games,
                        "covers": 0,
                    }))
                }
                "csv" => {
                    let (bytes, counts) = export_csv(db, &user, &dest_file).await?;
                    Ok(json!({
                        "path": dest_file.to_string_lossy(),
                        "filename": filename,
                        "format": "csv",
                        "bytes": bytes,
                        "games": counts.games,
                        "sessions": counts.sessions,
                        "finished_games": counts.finished_games,
                        "covers": 0,
                    }))
                }
                _ => unreachable!(),
            }
        }
        "playtime_backup_inspect" => {
            let file_path = args
                .first()
                .and_then(Value::as_str)
                .filter(|path| !path.trim().is_empty())
                .ok_or("file_path must be a non-empty string")?;
            let source = PathBuf::from(file_path);
            let extracted = tokio::task::spawn_blocking(move || {
                extract_and_validate_backup(&runtime_root, &source)
            })
            .await
            .map_err(|error| error.to_string())??;
            Ok(json!({
                "format": extracted.format,
                "games": extracted.counts.games,
                "sessions": extracted.counts.sessions,
                "finished_games": extracted.counts.finished_games,
                "covers": extracted.covers.len(),
                "steam_id": extracted.steam_id,
                "created_at": extracted.created_at,
            }))
        }
        "playtime_backup_restore" => {
            let file_path = args
                .first()
                .and_then(Value::as_str)
                .filter(|path| !path.trim().is_empty())
                .ok_or("file_path must be a non-empty string")?;
            let mode = args
                .get(1)
                .and_then(Value::as_str)
                .unwrap_or("merge");
            if !matches!(mode, "merge" | "replace") {
                return Err("mode must be 'merge' or 'replace'".to_owned());
            }

            let source = PathBuf::from(file_path);
            let extract_root = runtime_root.clone();
            let extracted = tokio::task::spawn_blocking(move || {
                extract_and_validate_backup(&extract_root, &source)
            })
            .await
            .map_err(|error| error.to_string())??;

            // Always take an automatic safety backup before mutating local data.
            let safety_backup = create_safety_backup(db, &runtime_root, &user).await?;

            let (counts, covers_restored) = if mode == "merge" {
                let src_db = extracted.db_path.clone();
                let local_device = db.device_id();
                let counts = db
                    .with_conn_for_user(user.clone(), move |conn| {
                        merge_backup_db(conn, &src_db, &local_device)
                    })
                    .await?;
                db.notify_write();
                let cover_root = runtime_root.clone();
                let cover_files = extracted.covers;
                let covers_restored = tokio::task::spawn_blocking(move || {
                    restore_covers(&cover_root, &cover_files, false)
                })
                .await
                .map_err(|error| error.to_string())??;
                (counts, covers_restored)
            } else {
                // Pre-validate & migrate on the extracted temp copy before replacing the live DB.
                let temp_db = extracted.db_path.clone();
                let device_id = db.device_id();
                tokio::task::spawn_blocking(move || -> Result<(), String> {
                    let conn = Connection::open(&temp_db).map_err(|error| error.to_string())?;
                    db::migrate(&conn, &device_id)?;
                    Ok(())
                })
                .await
                .map_err(|error| error.to_string())??;

                db.replace_user_database(&runtime_root, &user, &extracted.db_path)
                    .await?;
                let counts = db
                    .with_conn_for_user(user.clone(), count_active_db)
                    .await?;
                let cover_root = runtime_root.clone();
                let cover_files = extracted.covers;
                let covers_restored = tokio::task::spawn_blocking(move || {
                    restore_covers(&cover_root, &cover_files, true)
                })
                .await
                .map_err(|error| error.to_string())??;
                (counts, covers_restored)
            };

            let _ = crate::metadata::reconcile_finished_with_playtime(&state).await;

            Ok(json!({
                "mode": mode,
                "safety_backup_path": safety_backup.to_string_lossy(),
                "games": counts.games,
                "sessions": counts.sessions,
                "finished_games": counts.finished_games,
                "covers": covers_restored,
            }))
        }
        _ => Err(format!("Plugin has no method {method}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::playtime::db::DbState;

    const PNG_TINY: &[u8] = &[
        0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, b'I', b'H', b'D',
        b'R', 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x02, 0x00, 0x00, 0x00, 0x90,
        0x77, 0x53, 0xde,
    ];

    struct TestRoot(PathBuf);

    impl TestRoot {
        fn new() -> Self {
            let id = NEXT_TEMP_ID.fetch_add(1, Ordering::Relaxed);
            let path = std::env::temp_dir().join(format!(
                "playtime-backup-test-{}-{id}",
                std::process::id()
            ));
            fs::create_dir_all(&path).unwrap();
            Self(path)
        }

        fn path(&self) -> &Path {
            &self.0
        }
    }

    impl Drop for TestRoot {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    async fn test_state(root: &Path, steam_id: &str) -> Arc<AppState> {
        let state = AppState::new(decky_plugin::Env {
            plugin_runtime_dir: root.join("runtime"),
            plugin_settings_dir: root.join("settings"),
            plugin_log_dir: root.join("logs"),
            ..Default::default()
        })
        .unwrap();
        state.initialize().await.unwrap();
        state
            .set_setting("playtime", crate::storage::normalize_playtime_settings(&json!({ "enabled": true })))
            .await
            .unwrap();
        state
            .playtime
            .db
            .set_current_user(&state.playtime.runtime_root, steam_id)
            .await
            .unwrap();
        state
    }

    async fn seed_game(db: &DbState, steam_id: &str, game_id: &str, name: &str, seconds: i64, finished: bool) {
        db.add_time(steam_id, 1_735_689_600, 1_735_689_600 + seconds, game_id.to_owned(), name.to_owned(), 0)
            .await
            .unwrap();
        if finished {
            db.set_game_finished(game_id.to_owned(), true, 1_735_700_000)
                .await
                .unwrap();
        }
    }

    #[test]
    fn stored_zip_round_trips_and_rejects_path_traversal_and_corruption() {
        let archive = build_stored_zip(&[
            ZipEntry {
                name: "manifest.json".to_owned(),
                data: br#"{"ok":true}"#,
            },
            ZipEntry {
                name: "covers/42.png".to_owned(),
                data: PNG_TINY,
            },
        ])
        .unwrap();
        let parsed = read_stored_zip(&archive).unwrap();
        assert_eq!(parsed.len(), 2);
        assert_eq!(parsed[0].0, "manifest.json");
        assert_eq!(parsed[1].0, "covers/42.png");
        assert_eq!(parsed[1].1, PNG_TINY);

        // Corrupt a payload byte -> CRC mismatch error.
        let mut corrupted = archive.clone();
        corrupted[45] ^= 0xff;
        assert!(read_stored_zip(&corrupted).is_err());

        // Path traversal entry is rejected on read.
        let evil = build_stored_zip(&[ZipEntry {
            name: "../escape.txt".to_owned(),
            data: b"nope",
        }])
        .unwrap();
        assert!(read_stored_zip(&evil).unwrap_err().contains("unsafe"));
    }

    #[tokio::test]
    async fn export_zip_json_csv_and_restore_merge_and_replace() {
        let root_a = TestRoot::new();
        let state_a = test_state(root_a.path(), "76561198000000001").await;
        seed_game(&state_a.playtime.db, "76561198000000001", "1245620", "ELDEN RING", 7200, true).await;
        seed_game(&state_a.playtime.db, "76561198000000001", "3497159354", "Deadpool, Deluxe", 1800, false).await;

        // Place a preserved cover for the removed non-Steam game.
        let cover_dir = covers::covers_dir(&state_a.playtime.runtime_root).unwrap();
        fs::create_dir_all(&cover_dir).unwrap();
        fs::write(cover_dir.join("3497159354.png"), PNG_TINY).unwrap();

        let export_dir = root_a.path().join("exports");

        // 1. Export lossless ZIP.
        let zip_res = dispatch(
            Arc::clone(&state_a),
            "playtime_backup_export",
            vec![json!("zip"), json!(export_dir.to_string_lossy())],
        )
        .await
        .unwrap();
        let zip_path = PathBuf::from(zip_res["path"].as_str().unwrap());
        assert!(zip_path.is_file());
        assert_eq!(zip_res["games"], 2);
        assert_eq!(zip_res["sessions"], 2);
        assert_eq!(zip_res["finished_games"], 1);
        assert_eq!(zip_res["covers"], 1);

        // 2. Export portable JSON.
        let json_res = dispatch(
            Arc::clone(&state_a),
            "playtime_backup_export",
            vec![json!("json"), json!(export_dir.to_string_lossy())],
        )
        .await
        .unwrap();
        let json_doc: Value =
            serde_json::from_slice(&fs::read(json_res["path"].as_str().unwrap()).unwrap()).unwrap();
        assert_eq!(json_doc["summary"]["games"], 2);
        assert_eq!(json_doc["summary"]["finished_games"], 1);
        assert_eq!(json_doc["sessions"].as_array().unwrap().len(), 2);

        // 3. Export portable CSV (properly quotes comma in game name).
        let csv_res = dispatch(
            Arc::clone(&state_a),
            "playtime_backup_export",
            vec![json!("csv"), json!(export_dir.to_string_lossy())],
        )
        .await
        .unwrap();
        let csv_text = fs::read_to_string(csv_res["path"].as_str().unwrap()).unwrap();
        assert!(csv_text.starts_with("game_id,name,total_seconds,total_hours,sessions,first_played,last_played,finished\n"));
        assert!(csv_text.contains("1245620,ELDEN RING,7200,2.00,1,"));
        assert!(csv_text.contains("3497159354,\"Deadpool, Deluxe\",1800,0.50,1,"));

        // 4. Inspect backup on a second Deck instance with its own existing game.
        let root_b = TestRoot::new();
        let state_b = test_state(root_b.path(), "76561198000000001").await;
        seed_game(&state_b.playtime.db, "76561198000000001", "555", "Local Only Game", 900, false).await;

        let inspect = dispatch(
            Arc::clone(&state_b),
            "playtime_backup_inspect",
            vec![json!(zip_path.to_string_lossy())],
        )
        .await
        .unwrap();
        assert_eq!(inspect["format"], "zip");
        assert_eq!(inspect["games"], 2);
        assert_eq!(inspect["sessions"], 2);
        assert_eq!(inspect["finished_games"], 1);
        assert_eq!(inspect["covers"], 1);

        // 5. Restore in MERGE mode -> keeps Local Only Game + adds ELDEN RING, Deadpool, finished flag, and cover!
        let merge_res = dispatch(
            Arc::clone(&state_b),
            "playtime_backup_restore",
            vec![json!(zip_path.to_string_lossy()), json!("merge")],
        )
        .await
        .unwrap();
        assert_eq!(merge_res["mode"], "merge");
        assert_eq!(merge_res["games"], 3);
        assert_eq!(merge_res["sessions"], 3);
        assert_eq!(merge_res["finished_games"], 1);
        assert_eq!(merge_res["covers"], 1);
        assert!(Path::new(merge_res["safety_backup_path"].as_str().unwrap()).is_file());
        assert!(
            covers::covers_dir(&state_b.playtime.runtime_root)
                .unwrap()
                .join("3497159354.png")
                .is_file()
        );

        // Running MERGE a second time is idempotent (no duplicate sessions!).
        let merge_again = dispatch(
            Arc::clone(&state_b),
            "playtime_backup_restore",
            vec![json!(zip_path.to_string_lossy()), json!("merge")],
        )
        .await
        .unwrap();
        assert_eq!(merge_again["sessions"], 3);

        // 6. Restore in REPLACE mode -> drops Local Only Game, keeps only the 2 backed-up games + finished flag!
        let replace_res = dispatch(
            Arc::clone(&state_b),
            "playtime_backup_restore",
            vec![json!(zip_path.to_string_lossy()), json!("replace")],
        )
        .await
        .unwrap();
        assert_eq!(replace_res["mode"], "replace");
        assert_eq!(replace_res["games"], 2);
        assert_eq!(replace_res["sessions"], 2);
        assert_eq!(replace_res["finished_games"], 1);
        assert!(Path::new(replace_res["safety_backup_path"].as_str().unwrap()).is_file());

        // Finished flag reconciled into decky_metadata.json steam_overrides!
        let finished_override = state_b.store().await.unwrap().data()["steam_overrides"]["1245620"]["finished"]
            .as_bool();
        assert_eq!(finished_override, Some(true));

        state_a.playtime.shutdown().await;
        state_b.playtime.shutdown().await;
    }

    #[tokio::test]
    async fn restore_supports_plain_sqlite_db_files() {
        let root = TestRoot::new();
        let state = test_state(root.path(), "76561198000000001").await;
        let legacy_db = root.path().join("legacy.db");
        {
            let conn = Connection::open(&legacy_db).unwrap();
            conn.execute_batch(
                "CREATE TABLE game_dict(game_id TEXT PRIMARY KEY, name TEXT);
                 CREATE TABLE play_time(date_time TEXT, duration INT, game_id TEXT);
                 INSERT INTO game_dict VALUES ('900', 'Retro Classic');
                 INSERT INTO play_time VALUES ('2024-05-01T12:00:00', 3600, '900');",
            )
            .unwrap();
        }
        let inspected = dispatch(
            Arc::clone(&state),
            "playtime_backup_inspect",
            vec![json!(legacy_db.to_string_lossy())],
        )
        .await
        .unwrap();
        assert_eq!(inspected["format"], "db");
        assert_eq!(inspected["games"], 1);
        assert_eq!(inspected["sessions"], 1);

        let merged = dispatch(
            Arc::clone(&state),
            "playtime_backup_restore",
            vec![json!(legacy_db.to_string_lossy()), json!("merge")],
        )
        .await
        .unwrap();
        assert_eq!(merged["games"], 1);
        assert_eq!(merged["sessions"], 1);

        // Idempotent second merge of legacy DB without session_id.
        let merged_again = dispatch(
            Arc::clone(&state),
            "playtime_backup_restore",
            vec![json!(legacy_db.to_string_lossy()), json!("merge")],
        )
        .await
        .unwrap();
        assert_eq!(merged_again["sessions"], 1);

        state.playtime.shutdown().await;
    }
}
