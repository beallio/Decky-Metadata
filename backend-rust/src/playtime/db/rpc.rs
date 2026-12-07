use crate::state::AppState;
use chrono::NaiveDate;
use decky_plugin::MethodResult;
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::sync::Arc;

pub async fn dispatch(state: Arc<AppState>, method: &str, args: Vec<Value>) -> MethodResult {
    let db = &state.playtime.db;
    match method {
        "playtime_set_current_user" => {
            let steam_id = arg(&args, 0)?.as_str().ok_or("steam_id must be a string")?;
            db.set_current_user(&state.playtime.runtime_root, steam_id).await?;
            Ok(Value::Null)
        }
        "playtime_clear_current_user" => {
            db.clear_current_user().await?;
            Ok(Value::Null)
        }
        "playtime_get_current_user" => Ok(db
            .current_user()
            .map_or(Value::Null, Value::String)),
        "playtime_add_time" => {
            let payload = arg(&args, 0)?;
            let steam_user_id = payload
                .get("steam_user_id")
                .and_then(Value::as_str)
                .ok_or("playtime_user_mismatch")?;
            db.add_time(
                steam_user_id,
                field_i64(payload, "started_at")?,
                field_i64(payload, "ended_at")?,
                field_str(payload, "game_id")?.to_owned(),
                field_str(payload, "game_name")?.to_owned(),
                field_i64(payload, "tz_offset_min")?,
            )
            .await?;
            Ok(Value::Null)
        }
        "playtime_apply_manual_time_correction" => {
            let payload = arg(&args, 0)?;
            let entries = payload
                .as_array()
                .ok_or("manual time correction must be a list")?
                .iter()
                .map(|entry| {
                    let game = entry.get("game").ok_or("game is required")?;
                    Ok((
                        field_str(game, "id")?.to_owned(),
                        field_str(game, "name")?.to_owned(),
                        field_f64(entry, "time")?,
                    ))
                })
                .collect::<Result<Vec<_>, String>>()?;
            db.apply_manual_time_correction(entries).await?;
            Ok(Value::Null)
        }
        "playtime_get_game" => {
            let game_id = arg(&args, 0)?.as_str().ok_or("game_id must be a string")?.to_owned();
            db.with_conn(move |connection| get_game(connection, &game_id))
                .await
        }
        "playtime_get_games_dictionary" => {
            db.with_conn(get_games_dictionary).await
        }
        "playtime_has_data_before_batch" => {
            let requests = arg(&args, 0)?
                .as_array()
                .ok_or("has_data_before_batch must be a list")?
                .iter()
                .map(|request| {
                    let date = parse_date(field_str(request, "date")?)?;
                    let game_id = request
                        .get("game_id")
                        .and_then(Value::as_str)
                        .map(str::to_owned);
                    Ok((date, game_id))
                })
                .collect::<Result<Vec<_>, String>>()?;
            db.with_conn(move |connection| {
                let mut result = Vec::with_capacity(requests.len());
                for (date, game_id) in requests {
                    let exists: bool = if let Some(game_id) = game_id {
                        connection
                            .query_row(
                                "SELECT EXISTS(SELECT 1 FROM play_time WHERE date_time < ?1 AND game_id = ?2)",
                                params![date, game_id],
                                |row| row.get(0),
                            )
                            .map_err(|error| error.to_string())?
                    } else {
                        connection
                            .query_row(
                                "SELECT EXISTS(SELECT 1 FROM play_time WHERE date_time < ?1)",
                                [&date],
                                |row| row.get(0),
                            )
                            .map_err(|error| error.to_string())?
                    };
                    result.push(Value::Bool(exists));
                }
                Ok(Value::Array(result))
            })
            .await
        }
        "playtime_get_all_tracking_configs" => {
            db.with_conn(get_all_tracking_configs).await
        }
        "playtime_set_game_tracking_status" => {
            let payload = arg(&args, 0)?;
            let game_id = field_str(payload, "game_id")?.to_owned();
            let status = field_str(payload, "status")?.to_owned();
            if !matches!(status.as_str(), "default" | "pause" | "hidden" | "ignore") {
                return Err(format!("Invalid status '{status}'. Must be one of: default, pause, hidden, ignore"));
            }
            db.with_conn(move |connection| {
                if status == "default" {
                    connection
                        .execute("DELETE FROM game_tracking_status WHERE game_id = ?1", [&game_id])
                        .map_err(|error| error.to_string())?;
                } else {
                    connection
                        .execute(
                            "INSERT INTO game_tracking_status(game_id, status, updated_at)
                             VALUES (?1, ?2, CURRENT_TIMESTAMP)
                             ON CONFLICT(game_id) DO UPDATE SET
                                 status = excluded.status, updated_at = CURRENT_TIMESTAMP",
                            params![game_id, status],
                        )
                        .map_err(|error| error.to_string())?;
                }
                Ok(Value::Bool(true))
            })
            .await
        }
        "playtime_remove_game_tracking_status" => {
            let game_id = arg(&args, 0)?.as_str().ok_or("game_id must be a string")?.to_owned();
            db.with_conn(move |connection| {
                connection
                    .execute("DELETE FROM game_tracking_status WHERE game_id = ?1", [&game_id])
                    .map_err(|error| error.to_string())?;
                Ok(Value::Bool(true))
            })
            .await
        }
        "playtime_get_game_tracking_status" => {
            let game_id = arg(&args, 0)?.as_str().ok_or("game_id must be a string")?.to_owned();
            db.with_conn(move |connection| {
                let status: Option<String> = connection
                    .query_row(
                        "SELECT status FROM game_tracking_status WHERE game_id = ?1",
                        [&game_id],
                        |row| row.get(0),
                    )
                    .optional()
                    .map_err(|error| error.to_string())?;
                Ok(Value::String(status.unwrap_or_else(|| "default".to_owned())))
            })
            .await
        }
        "playtime_save_game_checksum" => {
            let checksum = parse_checksum(arg(&args, 0)?)?;
            db.with_conn(move |connection| {
                save_checksum(connection, &checksum)?;
                Ok(Value::Null)
            })
            .await
        }
        "playtime_save_game_checksum_bulk" => {
            let checksums = arg(&args, 0)?
                .as_array()
                .ok_or("checksums must be a list")?
                .iter()
                .map(parse_checksum)
                .collect::<Result<Vec<_>, _>>()?;
            db.with_conn(move |connection| {
                save_checksums_bulk(connection, &checksums)?;
                Ok(Value::Null)
            })
            .await
        }
        "playtime_remove_game_checksum" => {
            let payload = arg(&args, 0)?;
            let game_id = field_str(payload, "game_id")?.to_owned();
            let checksum = field_str(payload, "checksum")?.to_owned();
            db.with_conn(move |connection| {
                connection
                    .execute(
                        "DELETE FROM game_file_checksum WHERE game_id = ?1 AND checksum = ?2",
                        params![game_id, checksum],
                    )
                    .map_err(|error| error.to_string())?;
                Ok(Value::Null)
            })
            .await
        }
        "playtime_remove_all_game_checksum" => {
            let game_id = arg(&args, 0)?.as_str().ok_or("game_id must be a string")?.to_owned();
            db.with_conn(move |connection| {
                connection
                    .execute("DELETE FROM game_file_checksum WHERE game_id = ?1", [&game_id])
                    .map_err(|error| error.to_string())?;
                Ok(Value::Null)
            })
            .await
        }
        "playtime_remove_all_checksums" => {
            db.with_conn(|connection| {
                let removed = connection
                    .execute("DELETE FROM game_file_checksum", [])
                    .map_err(|error| error.to_string())?;
                Ok(json!(removed))
            })
            .await
        }
        "playtime_get_games_checksum" => db.with_conn(get_games_checksum).await,
        "playtime_link_game_to_game_with_checksum" => {
            let child_game_id = arg(&args, 0)?.as_str().ok_or("child_game_id must be a string")?.to_owned();
            let parent_game_id = arg(&args, 1)?.as_str().ok_or("parent_game_id must be a string")?.to_owned();
            db.with_conn(move |connection| {
                let parent_name: Option<Option<String>> = connection
                    .query_row(
                        "SELECT gd.name FROM game_dict gd
                         INNER JOIN (SELECT DISTINCT game_id FROM play_time) pt
                             ON pt.game_id = gd.game_id
                         WHERE gd.game_id = ?1",
                        [&parent_game_id],
                        |row| row.get(0),
                    )
                    .optional()
                    .map_err(|error| error.to_string())?;
                if !parent_name.flatten().is_some_and(|name| !name.is_empty()) {
                    return Err(format!(
                        "Cannot link game '{child_game_id}' to parent '{parent_game_id}'. Parent game does not exist or has invalid name."
                    ));
                }
                connection
                    .execute(
                        "INSERT INTO game_file_checksum(game_id, checksum, algorithm, chunk_size)
                         SELECT ?1, checksum, algorithm, chunk_size
                         FROM game_file_checksum WHERE game_id = ?2 LIMIT 1",
                        params![child_game_id, parent_game_id],
                    )
                    .map_err(|error| error.to_string())?;
                Ok(Value::Null)
            })
            .await
        }
        _ => Err(format!("Plugin has no method {method}")),
    }
}

fn get_game(connection: &Connection, game_id: &str) -> Result<Value, String> {
    // overall_time remains for older clients; current totals come from play_time.
    let game: Option<(Option<String>, f64)> = connection
        .query_row(
            "SELECT gd.name, COALESCE(SUM(pt.duration), 0)
             FROM game_dict gd LEFT JOIN play_time pt ON pt.game_id = gd.game_id
             WHERE gd.game_id = ?1 GROUP BY gd.game_id",
            [game_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()
        .map_err(|error| error.to_string())?;
    Ok(game.map_or(Value::Null, |(name, total_time)| {
        json!({
            "game": {"id": game_id, "name": name.filter(|name| !name.is_empty()).unwrap_or_else(|| "Unknown Game".to_owned())},
            "totalTime": total_time
        })
    }))
}

fn get_games_dictionary(connection: &Connection) -> Result<Value, String> {
    let games = {
        let mut statement = connection
            .prepare("SELECT game_id, name FROM game_dict ORDER BY game_id")
            .map_err(|error| error.to_string())?;
        statement
            .query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, Option<String>>(1)?)))
            .map_err(|error| error.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|error| error.to_string())?
    };
    let mut checksums: HashMap<String, Vec<Value>> = HashMap::new();
    let mut statement = connection
        .prepare(
            "SELECT gfc.game_id, gd.name, gfc.checksum, gfc.algorithm, gfc.chunk_size,
                    gfc.created_at, gfc.updated_at
             FROM game_file_checksum gfc LEFT JOIN game_dict gd ON gd.game_id = gfc.game_id
             ORDER BY gfc.game_id, gfc.checksum, gfc.algorithm",
        )
        .map_err(|error| error.to_string())?;
    let rows = statement
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, Option<String>>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, i64>(4)?,
                row.get::<_, Option<String>>(5)?,
                row.get::<_, Option<String>>(6)?,
            ))
        })
        .map_err(|error| error.to_string())?;
    for row in rows {
        let (game_id, name, checksum, algorithm, chunk_size, created_at, updated_at) =
            row.map_err(|error| error.to_string())?;
        checksums.entry(game_id.clone()).or_default().push(json!({
            "game": {"id": game_id, "name": name},
            "checksum": checksum,
            "algorithm": algorithm,
            "chunkSize": chunk_size,
            "createdAt": created_at,
            "updatedAt": updated_at
        }));
    }
    Ok(Value::Array(
        games
            .into_iter()
            .map(|(id, name)| {
                json!({
                    "game": {"id": id, "name": name.filter(|name| !name.is_empty()).unwrap_or_else(|| "Unknown Game".to_owned())},
                    "files": checksums.remove(&id).unwrap_or_default()
                })
            })
            .collect(),
    ))
}

fn get_all_tracking_configs(connection: &Connection) -> Result<Value, String> {
    let mut statement = connection
        .prepare(
            "SELECT gts.game_id, gd.name, gts.status
             FROM game_tracking_status gts JOIN game_dict gd ON gd.game_id = gts.game_id
             ORDER BY gd.name",
        )
        .map_err(|error| error.to_string())?;
    let rows = statement
        .query_map([], |row| {
            Ok(json!({
                "gameId": row.get::<_, String>(0)?,
                "gameName": row.get::<_, Option<String>>(1)?,
                "status": row.get::<_, String>(2)?
            }))
        })
        .map_err(|error| error.to_string())?;
    rows.collect::<Result<Vec<_>, _>>()
        .map(Value::Array)
        .map_err(|error| error.to_string())
}

fn get_games_checksum(connection: &Connection) -> Result<Value, String> {
    let mut statement = connection
        .prepare(
            "SELECT gfc.game_id, gd.name, gfc.checksum, gfc.algorithm, gfc.chunk_size,
                    gfc.created_at, gfc.updated_at
             FROM game_file_checksum gfc LEFT JOIN game_dict gd ON gd.game_id = gfc.game_id
             ORDER BY gfc.game_id, gfc.checksum, gfc.algorithm",
        )
        .map_err(|error| error.to_string())?;
    let rows = statement
        .query_map([], |row| {
            Ok(json!({
                "game": {
                    "id": row.get::<_, String>(0)?,
                    "name": row.get::<_, Option<String>>(1)?.unwrap_or_else(|| "[Unknown name]".to_owned())
                },
                "checksum": row.get::<_, String>(2)?,
                "algorithm": row.get::<_, String>(3)?,
                "chunkSize": row.get::<_, i64>(4)?,
                "createdAt": row.get::<_, Option<String>>(5)?,
                "updatedAt": row.get::<_, Option<String>>(6)?
            }))
        })
        .map_err(|error| error.to_string())?;
    rows.collect::<Result<Vec<_>, _>>()
        .map(Value::Array)
        .map_err(|error| error.to_string())
}

#[derive(Clone)]
struct Checksum {
    game_id: String,
    checksum: String,
    algorithm: String,
    chunk_size: i64,
    created_at: Option<String>,
    updated_at: Option<String>,
}

fn parse_checksum(value: &Value) -> Result<Checksum, String> {
    Ok(Checksum {
        game_id: field_str(value, "game_id")?.to_owned(),
        checksum: field_str(value, "checksum")?.to_owned(),
        algorithm: field_str(value, "algorithm")?.to_owned(),
        chunk_size: field_i64(value, "chunk_size")?,
        created_at: optional_string(value, "created_at")?,
        updated_at: optional_string(value, "updated_at")?,
    })
}

fn save_checksum(connection: &Connection, checksum: &Checksum) -> Result<(), String> {
    connection
        .execute(
            "INSERT INTO game_file_checksum(
                 game_id, checksum, algorithm, chunk_size, created_at, updated_at
             ) VALUES (?1, ?2, ?3, ?4, IFNULL(?5, CURRENT_TIMESTAMP), IFNULL(?6, CURRENT_TIMESTAMP))",
            params![
                checksum.game_id,
                checksum.checksum,
                checksum.algorithm,
                checksum.chunk_size,
                checksum.created_at,
                checksum.updated_at
            ],
        )
        .map_err(|error| error.to_string())?;
    Ok(())
}

fn save_checksums_bulk(connection: &Connection, checksums: &[Checksum]) -> Result<(), String> {
    let tx = connection.unchecked_transaction().map_err(|error| error.to_string())?;
    {
        let mut statement = tx
            .prepare(
                "INSERT OR IGNORE INTO game_file_checksum(
                     game_id, checksum, algorithm, chunk_size, created_at, updated_at
                 ) VALUES (?1, ?2, ?3, ?4, IFNULL(?5, CURRENT_TIMESTAMP), IFNULL(?6, CURRENT_TIMESTAMP))",
            )
            .map_err(|error| error.to_string())?;
        for checksum in checksums {
            statement
                .execute(params![
                    checksum.game_id,
                    checksum.checksum,
                    checksum.algorithm,
                    checksum.chunk_size,
                    checksum.created_at,
                    checksum.updated_at
                ])
                .map_err(|error| error.to_string())?;
        }
    }
    tx.commit().map_err(|error| error.to_string())
}

fn arg(args: &[Value], index: usize) -> Result<&Value, String> {
    args.get(index)
        .ok_or_else(|| format!("missing positional argument {index}"))
}

fn field_str<'a>(value: &'a Value, field: &str) -> Result<&'a str, String> {
    value
        .get(field)
        .and_then(Value::as_str)
        .ok_or_else(|| format!("{field} must be a string"))
}

fn field_i64(value: &Value, field: &str) -> Result<i64, String> {
    value
        .get(field)
        .and_then(Value::as_i64)
        .ok_or_else(|| format!("{field} must be an integer"))
}

fn field_f64(value: &Value, field: &str) -> Result<f64, String> {
    value
        .get(field)
        .and_then(Value::as_f64)
        .ok_or_else(|| format!("{field} must be a number"))
}

fn optional_string(value: &Value, field: &str) -> Result<Option<String>, String> {
    match value.get(field) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(value)) => Ok(Some(value.clone())),
        _ => Err(format!("{field} must be a string or null")),
    }
}

fn parse_date(value: &str) -> Result<String, String> {
    let date = NaiveDate::parse_from_str(value, "%Y-%m-%d").map_err(|error| error.to_string())?;
    Ok(format!("{}T00:00:00", date.format("%Y-%m-%d")))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bulk_checksum_insert_accepts_valid_sql_and_ignores_duplicates() {
        let connection = Connection::open_in_memory().unwrap();
        super::super::migrate(&connection, "device").unwrap();
        connection
            .execute("INSERT INTO game_dict(game_id, name) VALUES ('game', 'Game')", [])
            .unwrap();
        let input = Checksum {
            game_id: "game".into(),
            checksum: "abc".into(),
            algorithm: "SHA256".into(),
            chunk_size: 64,
            created_at: None,
            updated_at: None,
        };
        save_checksums_bulk(&connection, &[input.clone(), input]).unwrap();
        let count: i64 = connection
            .query_row("SELECT count(*) FROM game_file_checksum", [], |row| row.get(0))
            .unwrap();
        assert_eq!(count, 1);
    }
}
