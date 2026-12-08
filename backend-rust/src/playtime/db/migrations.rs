use rusqlite::Connection;

const MAX_VERSION: i64 = 13;
const MIGRATIONS: &[(i64, &[&str])] = &[
    (
        1,
        &[
            "CREATE TABLE play_time(date_time TEXT, duration INT, game_id TEXT)",
            "CREATE TABLE overall_time(game_id TEXT PRIMARY KEY, duration INT)",
            "CREATE TABLE game_dict(game_id TEXT PRIMARY KEY, name TEXT)",
        ],
    ),
    (
        2,
        &[
            "CREATE INDEX play_time_date_time_epoch_idx ON play_time(STRFTIME('%s', date_time))",
            "CREATE INDEX play_time_game_id_idx ON play_time(game_id)",
            "CREATE INDEX overall_time_game_id_idx ON overall_time(game_id)",
        ],
    ),
    (3, &["ALTER TABLE play_time ADD COLUMN migrated TEXT"]),
    (
        4,
        &[
            "DROP INDEX play_time_date_time_epoch_idx",
            "CREATE INDEX play_time_date_time_epoch_idx ON play_time(STRFTIME('%s', date_time))",
        ],
    ),
    (
        5,
        &[
            "CREATE TABLE game_file_checksum(
                checksum_id INTEGER PRIMARY KEY AUTOINCREMENT,
                game_id TEXT NOT NULL,
                checksum TEXT NOT NULL,
                algorithm TEXT NOT NULL CHECK(algorithm IN (
                    'BLAKE2B', 'BLAKE2S',
                    'SHA224', 'SHA256', 'SHA384', 'SHA512', 'SHA512_224', 'SHA512_256',
                    'SHA3_224', 'SHA3_256', 'SHA3_384', 'SHA3_512',
                    'SHAKE_128', 'SHAKE_256'
                )),
                chunk_size INTEGER NOT NULL,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY (game_id) REFERENCES game_dict(game_id),
                UNIQUE (game_id, checksum, algorithm)
            )",
            "CREATE INDEX game_file_checksum_checksum_algorithm_idx
                ON game_file_checksum(checksum, algorithm)",
        ],
    ),
    (
        6,
        &[
            "DROP INDEX IF EXISTS overall_time_game_id_idx",
            "DROP INDEX IF EXISTS play_time_game_id_idx",
            "DROP INDEX IF EXISTS play_time_date_time_epoch_idx",
            "CREATE INDEX IF NOT EXISTS play_time_date_time_idx ON play_time(date_time)",
            "CREATE INDEX IF NOT EXISTS play_time_game_id_date_time_idx ON play_time(game_id, date_time)",
        ],
    ),
    (
        7,
        &[
            "CREATE INDEX IF NOT EXISTS idx_overall_time_game_id ON overall_time(game_id)",
            "CREATE INDEX IF NOT EXISTS idx_game_dict_game_id ON game_dict(game_id)",
            "CREATE INDEX IF NOT EXISTS idx_play_time_migrated ON play_time(migrated) WHERE migrated IS NULL",
            "CREATE INDEX IF NOT EXISTS idx_game_file_checksum_game_id ON game_file_checksum(game_id)",
            "CREATE INDEX IF NOT EXISTS idx_game_file_checksum_composite
                ON game_file_checksum(game_id, checksum, algorithm)",
        ],
    ),
    (
        8,
        &["DELETE FROM game_file_checksum WHERE game_id NOT IN (SELECT game_id FROM game_dict)"],
    ),
    (
        9,
        &[
            "CREATE TABLE game_tracking_status(
                game_id TEXT PRIMARY KEY,
                status TEXT NOT NULL CHECK(status IN ('pause', 'hidden', 'ignore')),
                updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY (game_id) REFERENCES game_dict(game_id)
            )",
            "CREATE INDEX IF NOT EXISTS idx_game_tracking_status_game_id
                ON game_tracking_status(game_id)",
        ],
    ),
    (
        10,
        &[
            "CREATE TABLE game_association(
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                parent_game_id TEXT NOT NULL,
                child_game_id TEXT NOT NULL UNIQUE,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY (parent_game_id) REFERENCES game_dict(game_id),
                FOREIGN KEY (child_game_id) REFERENCES game_dict(game_id),
                CHECK (parent_game_id != child_game_id)
            )",
            "CREATE INDEX IF NOT EXISTS idx_game_association_parent
                ON game_association(parent_game_id)",
            "CREATE INDEX IF NOT EXISTS idx_game_association_child
                ON game_association(child_game_id)",
        ],
    ),
    (
        11,
        &[
            "ALTER TABLE play_time ADD COLUMN session_id TEXT",
            "ALTER TABLE play_time ADD COLUMN device_id TEXT NOT NULL DEFAULT ''",
            "ALTER TABLE play_time ADD COLUMN started_at_utc INTEGER",
            "ALTER TABLE play_time ADD COLUMN tz_offset_min INTEGER",
            "CREATE UNIQUE INDEX play_time_session_id_idx ON play_time(session_id)",
            "CREATE INDEX play_time_device_id_idx ON play_time(device_id)",
            "DROP INDEX IF EXISTS idx_game_dict_game_id",
            "DROP INDEX IF EXISTS idx_overall_time_game_id",
            "DROP INDEX IF EXISTS idx_game_tracking_status_game_id",
            "DROP INDEX IF EXISTS idx_game_association_child",
            "DROP INDEX IF EXISTS idx_game_file_checksum_composite",
            "DROP INDEX IF EXISTS idx_game_file_checksum_game_id",
            "DROP INDEX IF EXISTS idx_play_time_migrated",
        ],
    ),
    (
        12,
        &[
            "DROP INDEX IF EXISTS play_time_device_id_idx",
            "CREATE INDEX play_time_device_date_time_idx ON play_time(device_id, date_time)",
        ],
    ),
    (
        13,
        &["CREATE INDEX play_time_device_game_date_time_idx ON play_time(device_id, game_id, date_time)"],
    ),
];

pub fn migrate(connection: &Connection, device_id: &str) -> Result<i64, String> {
    migrate_through(connection, device_id, MAX_VERSION)
}

fn migrate_through(connection: &Connection, device_id: &str, through: i64) -> Result<i64, String> {
    connection
        .execute_batch("CREATE TABLE IF NOT EXISTS migration (id INT PRIMARY KEY);")
        .map_err(|error| error.to_string())?;
    let current: i64 = connection
        .query_row("SELECT COALESCE(MAX(id), 0) FROM migration", [], |row| {
            row.get(0)
        })
        .map_err(|error| error.to_string())?;
    if current > MAX_VERSION {
        return Err(
            "Database have been updated with latest version. Please update plugin".to_owned(),
        );
    }

    let mut version = current;
    for (next_version, statements) in MIGRATIONS {
        if *next_version <= current || *next_version > through {
            continue;
        }
        connection
            .execute_batch("BEGIN IMMEDIATE TRANSACTION")
            .map_err(|error| error.to_string())?;
        let result = (|| -> Result<(), String> {
            if *next_version == 11 {
                connection
                    .execute_batch(&statements[..4].join(";"))
                    .map_err(|error| error.to_string())?;
                connection
                    .execute("UPDATE play_time SET device_id = ?1", [device_id])
                    .map_err(|error| error.to_string())?;
                connection
                    .execute(
                        "UPDATE play_time SET session_id = lower(hex(randomblob(16))) WHERE session_id IS NULL",
                        [],
                    )
                    .map_err(|error| error.to_string())?;
                connection
                    .execute_batch(&statements[4..].join(";"))
                    .map_err(|error| error.to_string())?;
            } else {
                connection
                    .execute_batch(&statements.join(";"))
                    .map_err(|error| error.to_string())?;
            }
            connection
                .execute("INSERT INTO migration(id) VALUES (?1)", [next_version])
                .map_err(|error| error.to_string())?;
            Ok(())
        })();
        match result {
            Ok(()) => connection
                .execute_batch("COMMIT")
                .map_err(|error| error.to_string())?,
            Err(error) => {
                let _ = connection.execute_batch("ROLLBACK");
                return Err(error);
            }
        }
        version = *next_version;
    }
    Ok(version)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn migrates_playtime_v10_rows_and_replaces_redundant_indexes() {
        let connection = Connection::open_in_memory().unwrap();
        assert_eq!(migrate_through(&connection, "", 10).unwrap(), 10);
        connection
            .execute(
                "INSERT INTO game_dict(game_id, name) VALUES ('42', 'Example')",
                [],
            )
            .unwrap();
        connection
            .execute(
                "INSERT INTO game_dict(game_id, name) VALUES ('43', 'Child')",
                [],
            )
            .unwrap();
        connection
            .execute(
                "INSERT INTO play_time(date_time, duration, game_id, migrated) VALUES ('2025-01-02T03:04:05', 90, '42', NULL)",
                [],
            )
            .unwrap();
        connection
            .execute(
                "INSERT INTO overall_time(game_id, duration) VALUES ('42', 90)",
                [],
            )
            .unwrap();
        connection
            .execute(
                "INSERT INTO game_file_checksum(game_id, checksum, algorithm, chunk_size) VALUES ('42', 'abc', 'SHA256', 4)",
                [],
            )
            .unwrap();
        connection
            .execute(
                "INSERT INTO game_tracking_status(game_id, status) VALUES ('42', 'pause')",
                [],
            )
            .unwrap();
        connection
            .execute(
                "INSERT INTO game_association(parent_game_id, child_game_id) VALUES ('42', '43')",
                [],
            )
            .unwrap();
        assert_eq!(migrate(&connection, "abcdef0123456789abcdef0123456789").unwrap(), 13);

        let row: (String, String, Option<i64>, Option<i64>, i64, String) = connection
            .query_row(
                "SELECT session_id, device_id, started_at_utc, tz_offset_min, duration, date_time FROM play_time",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?, row.get(5)?)),
            )
            .unwrap();
        assert_eq!(row.0.len(), 32);
        assert!(
            row.0
                .bytes()
                .all(|byte| byte.is_ascii_hexdigit() && !byte.is_ascii_uppercase())
        );
        assert_eq!(row.1, "abcdef0123456789abcdef0123456789");
        assert_eq!(row.2, None);
        assert_eq!(row.3, None);
        assert_eq!(row.4, 90);
        assert_eq!(row.5, "2025-01-02T03:04:05");
        let association_count: i64 = connection
            .query_row("SELECT count(*) FROM game_association", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(association_count, 1);
        let indexes: Vec<String> = connection
            .prepare("SELECT name FROM sqlite_master WHERE type = 'index'")
            .unwrap()
            .query_map([], |row| row.get(0))
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap();
        assert!(indexes.contains(&"play_time_session_id_idx".to_owned()));
        assert!(indexes.contains(&"play_time_device_game_date_time_idx".to_owned()));
        assert!(indexes.contains(&"play_time_device_date_time_idx".to_owned()));
        assert!(!indexes.contains(&"play_time_device_id_idx".to_owned()));
        for removed in [
            "idx_game_dict_game_id",
            "idx_overall_time_game_id",
            "idx_game_tracking_status_game_id",
            "idx_game_association_child",
            "idx_game_file_checksum_composite",
            "idx_game_file_checksum_game_id",
            "idx_play_time_migrated",
        ] {
            assert!(
                !indexes.contains(&removed.to_owned()),
                "still present: {removed}"
            );
        }
        let version: i64 = connection
            .query_row("SELECT max(id) FROM migration", [], |row| row.get(0))
            .unwrap();
        assert_eq!(version, 13);
    }

    #[test]
    fn rejects_a_database_newer_than_this_plugin() {
        let connection = Connection::open_in_memory().unwrap();
        connection
            .execute_batch(
                "CREATE TABLE migration (id INT PRIMARY KEY); INSERT INTO migration VALUES (14);",
            )
            .unwrap();
        assert!(
            migrate(&connection, "device")
                .unwrap_err()
                .contains("latest version")
        );
    }
}
