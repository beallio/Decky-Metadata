use super::{associations, identity, stats};
use crate::state::AppState;
use rusqlite::{Connection, OptionalExtension, params};
use std::collections::HashMap;
use decky_plugin::MethodResult;
use serde_json::{Value, json};
use std::sync::Arc;

pub async fn dispatch(state: Arc<AppState>, method: &str, args: Vec<Value>) -> MethodResult {
    let db = &state.playtime.db;
    match method {
        "playtime_set_current_user" => {
            let steam_id = arg(&args, 0)?.as_str().ok_or("steam_id must be a string")?;
            db.set_current_user(&state.playtime.runtime_root, steam_id)
                .await?;
            if let Ok(store) = state.store().await {
                let metadata = store.data()["metadata"].clone();
                let _ = db
                    .with_conn(move |connection| identity::sync_all_metadata(connection, &metadata))
                    .await;
            }
            let _ = crate::metadata::reconcile_finished_with_playtime(&state).await;
            Ok(Value::Null)
        }
        "playtime_clear_current_user" => {
            db.clear_current_user().await?;
            Ok(Value::Null)
        }
        "playtime_get_current_user" => Ok(db.current_user().map_or(Value::Null, Value::String)),
        "playtime_get_finished_games" => {
            let rows = db.get_finished_games().await?;
            let mut map = serde_json::Map::new();
            for (game_id, finished) in rows {
                if finished {
                    map.insert(game_id, Value::Bool(true));
                }
            }
            Ok(Value::Object(map))
        }
        "playtime_add_time" => {
            let payload = arg(&args, 0)?;
            let steam_user_id = payload
                .get("steam_user_id")
                .and_then(Value::as_str)
                .ok_or("playtime_user_mismatch")?;
            let game_id = field_str(payload, "game_id")?.to_owned();
            db.add_time(
                steam_user_id,
                field_i64(payload, "started_at")?,
                field_i64(payload, "ended_at")?,
                game_id.clone(),
                field_str(payload, "game_name")?.to_owned(),
                field_i64(payload, "tz_offset_min")?,
            )
            .await?;
            super::super::covers::preserve_session_game_assets(&state, &game_id).await;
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
        "playtime_delete_session" => {
            let session_id = arg(&args, 0)?
                .as_str()
                .ok_or("session_id must be a string")?
                .to_owned();
            let deleted = db.delete_session(session_id).await?;
            Ok(Value::Bool(deleted))
        }
        "playtime_update_session" => {
            let payload = arg(&args, 0)?;
            let session_id = field_str(payload, "session_id")?.to_owned();
            let date_time = field_str(payload, "date_time")?.to_owned();
            let duration = field_i64(payload, "duration")?;
            let tz_offset_min = match payload.get("tz_offset_min") {
                None | Some(Value::Null) => None,
                Some(value) => Some(
                    value
                        .as_i64()
                        .ok_or("tz_offset_min must be an integer or null")?,
                ),
            };
            db.update_session(session_id, date_time, duration, tz_offset_min)
                .await
        }
        "playtime_delete_game" => {
            let game_id = arg(&args, 0)?
                .as_str()
                .ok_or("game_id must be a string")?
                .to_owned();
            let deleted = db.delete_game(game_id).await?;
            Ok(json!({ "deleted": deleted }))
        }
        "playtime_cleanup_short_sessions" => {
            let game_id = optional_non_empty_string(&args, 0, "game_id")?;
            let token = optional_non_empty_string(&args, 1, "token")?;
            db.cleanup_short_sessions(game_id, token).await
        }
        "playtime_get_games_dictionary" => db.with_conn(get_games_dictionary).await,
        "playtime_get_all_tracking_configs" => db.with_conn(get_all_tracking_configs).await,
        "playtime_set_game_tracking_status" => {
            let payload = arg(&args, 0)?;
            let game_id = field_str(payload, "game_id")?.to_owned();
            let status = field_str(payload, "status")?.to_owned();
            if !matches!(status.as_str(), "default" | "pause" | "hidden" | "ignore") {
                return Err(format!(
                    "Invalid status '{status}'. Must be one of: default, pause, hidden, ignore"
                ));
            }
            db.with_conn(move |connection| {
                if status == "default" {
                    connection
                        .execute(
                            "DELETE FROM game_tracking_status WHERE game_id = ?1",
                            [&game_id],
                        )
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
            let game_id = arg(&args, 0)?
                .as_str()
                .ok_or("game_id must be a string")?
                .to_owned();
            db.with_conn(move |connection| {
                connection
                    .execute(
                        "DELETE FROM game_tracking_status WHERE game_id = ?1",
                        [&game_id],
                    )
                    .map_err(|error| error.to_string())?;
                Ok(Value::Bool(true))
            })
            .await
        }
        "playtime_get_game_tracking_status" => {
            let game_id = arg(&args, 0)?
                .as_str()
                .ok_or("game_id must be a string")?
                .to_owned();
            db.with_conn(move |connection| {
                let status: Option<String> = connection
                    .query_row(
                        "SELECT status FROM game_tracking_status WHERE game_id = ?1",
                        [&game_id],
                        |row| row.get(0),
                    )
                    .optional()
                    .map_err(|error| error.to_string())?;
                Ok(Value::String(
                    status.unwrap_or_else(|| "default".to_owned()),
                ))
            })
            .await
        }
        "playtime_daily_statistics_for_period" => {
            let request = arg(&args, 0)?;
            let start = parse_naive_date(field_str(request, "start_date")?)?;
            let end = parse_naive_date(field_str(request, "end_date")?)?;
            let game_id = match request.get("game_id") {
                None | Some(Value::Null) => None,
                Some(Value::String(game_id)) => Some(game_id.clone()),
                _ => return Err("game_id must be a string or null".to_owned()),
            };
            let scope = optional_scope(&args, 1)?;
            let device_id = db.device_id();
            db.with_conn(move |connection| {
                stats::daily_statistics(
                    connection,
                    start,
                    end,
                    game_id.as_deref(),
                    &scope,
                    &device_id,
                )
            })
            .await
        }
        "playtime_statistics_for_last_two_weeks" => {
            let scope = optional_scope(&args, 0)?;
            let device_id = db.device_id();
            db.with_conn(move |connection| {
                stats::statistics_for_last_two_weeks(connection, &scope, &device_id)
            })
            .await
        }
        "playtime_all_time_summary" => {
            let scope = optional_scope(&args, 0)?;
            let device_id = db.device_id();
            db.with_conn(move |connection| {
                stats::all_time_summary(connection, &scope, &device_id)
            })
            .await
        }
        "playtime_fetch_playtime_information" => {
            let scope = optional_scope(&args, 0)?;
            let device_id = db.device_id();
            db.with_conn(move |connection| {
                stats::playtime_information(connection, &scope, &device_id)
            })
            .await
        }
        "playtime_per_game_overall_statistics" => {
            let scope = optional_scope(&args, 0)?;
            let device_id = db.device_id();
            db.with_conn(move |connection| {
                stats::per_game_overall_statistics(connection, &scope, &device_id)
            })
            .await
        }
        "playtime_tracking_game_totals" => {
            db.with_conn(stats::playtime_tracking_game_totals).await
        }
        "playtime_game_sessions" => {
            let game_id = arg(&args, 0)?
                .as_str()
                .ok_or("game_id must be a string")?
                .to_owned();
            let start = optional_date(&args, 1, "start_date")?;
            let end = optional_date(&args, 2, "end_date")?;
            let scope = optional_scope(&args, 3)?;
            let offset = optional_u64(&args, 4, "offset", 0)?;
            let limit = optional_u64(&args, 5, "limit", 500)?;
            let sort = match args.get(6) {
                None | Some(Value::Null) => "newest".to_owned(),
                Some(Value::String(value)) => value.clone(),
                Some(_) => return Err("sort must be a string".to_owned()),
            };
            let device_id = db.device_id();
            db.with_conn(move |connection| {
                stats::game_sessions(
                    connection, &game_id, start, end, &scope, &device_id, offset, limit, &sort,
                )
            })
            .await
        }
        "playtime_get_association_candidates" => db.with_conn(associations::candidates).await,
        "playtime_create_game_association" => {
            let request = arg(&args, 0)?.clone();
            let result = db
                .with_conn(move |connection| associations::create(connection, &request))
                .await?;
            after_link_change(&state, result).await
        }
        "playtime_get_game_association_component" => {
            let anchor = arg(&args, 0)?.clone();
            db.with_conn(move |connection| associations::get_component(connection, &anchor))
                .await
        }
        "playtime_confirm_game_association_component" => {
            let request = arg(&args, 0)?.clone();
            let result = db
                .with_conn(move |connection| associations::confirm_component(connection, &request))
                .await?;
            after_link_change(&state, result).await
        }
        "playtime_detach_game_association_member" => {
            let child = arg(&args, 0)?.clone();
            let result = db
                .with_conn(move |connection| associations::detach_member(connection, &child))
                .await?;
            after_link_change(&state, result).await
        }
        "playtime_dissolve_game_association_component" => {
            let anchor = arg(&args, 0)?.clone();
            let result = db
                .with_conn(move |connection| associations::dissolve_component(connection, &anchor))
                .await?;
            after_link_change(&state, result).await
        }
        "playtime_get_all_game_associations" => db.with_conn(associations::all).await,
        "playtime_resolve_covers" => {
            super::super::covers::resolve_covers(&state, arg(&args, 0)?).await
        }
        _ => Err(format!("Plugin has no method {method}")),
    }
}

/// A link edit changes which games share a finished flag and must reach the other devices.
async fn after_link_change(state: &AppState, result: Value) -> MethodResult {
    if result.get("success") != Some(&Value::Bool(true)) {
        return Ok(result);
    }
    let db = &state.playtime.db;
    let propagated = db
        .with_conn(|connection| {
            let transaction = connection
                .unchecked_transaction()
                .map_err(|error| error.to_string())?;
            identity::propagate_finished(&transaction)?;
            transaction.commit().map_err(|error| error.to_string())
        })
        .await;
    if let Err(error) = propagated {
        log::warn!("Unable to share finished flags across linked games: {error}");
    }
    db.notify_write();
    if let Err(error) = crate::metadata::reconcile_finished_with_playtime(state).await {
        log::warn!("Unable to apply linked finished flags: {error}");
    }
    Ok(result)
}

fn get_games_dictionary(connection: &Connection) -> Result<Value, String> {
    let identities = identity::load(connection)?;
    let games = {
        let mut statement = connection
            .prepare("SELECT game_id, name FROM game_dict ORDER BY game_id")
            .map_err(|error| error.to_string())?;
        statement
            .query_map([], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, Option<String>>(1)?))
            })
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
    let mut result = Vec::new();
    for (game_id, name) in games {
        let component = identities.component(&game_id);
        if component.is_some_and(|component| component.canonical_id != game_id) {
            continue;
        }
        let member_ids = component
            .map(|component| component.members.clone())
            .unwrap_or_else(|| vec![game_id.clone()]);
        let mut files = Vec::new();
        for member_id in member_ids {
            if let Some(mut member_checksums) = checksums.remove(&member_id) {
                files.append(&mut member_checksums);
            }
        }
        files.sort_by(|left, right| {
            (
                left["game"]["id"].as_str(),
                left["checksum"].as_str(),
                left["algorithm"].as_str(),
            )
                .cmp(&(
                    right["game"]["id"].as_str(),
                    right["checksum"].as_str(),
                    right["algorithm"].as_str(),
                ))
        });
        let name = component.map_or_else(
            || {
                name.as_deref()
                    .filter(|name| !name.is_empty())
                    .unwrap_or("Unknown Game")
                    .to_owned()
            },
            |component| identities.canonical_name(component),
        );
        result.push(json!({
            "game": {"id": game_id, "name": name},
            "files": files,
        }));
    }
    Ok(Value::Array(result))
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



fn optional_scope(args: &[Value], index: usize) -> Result<String, String> {
    match args.get(index) {
        None | Some(Value::Null) => Ok("all".to_owned()),
        Some(Value::String(scope)) if matches!(scope.as_str(), "all" | "device") => {
            Ok(scope.clone())
        }
        _ => Err("scope must be 'device' or 'all'".to_owned()),
    }
}

fn parse_naive_date(value: &str) -> Result<chrono::NaiveDate, String> {
    chrono::NaiveDate::parse_from_str(value, "%Y-%m-%d").map_err(|error| error.to_string())
}

fn optional_date(
    args: &[Value],
    index: usize,
    field: &str,
) -> Result<Option<chrono::NaiveDate>, String> {
    match args.get(index) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(value)) => parse_naive_date(value).map(Some),
        _ => Err(format!("{field} must be a date string or null")),
    }
}

fn optional_u64(args: &[Value], index: usize, field: &str, default: u64) -> Result<u64, String> {
    match args.get(index) {
        None | Some(Value::Null) => Ok(default),
        Some(value) => value
            .as_u64()
            .ok_or_else(|| format!("{field} must be a non-negative integer")),
    }
}
fn optional_non_empty_string(
    args: &[Value],
    index: usize,
    field: &str,
) -> Result<Option<String>, String> {
    match arg(args, index)? {
        Value::Null => Ok(None),
        Value::String(value) if !value.trim().is_empty() => Ok(Some(value.trim().to_owned())),
        _ => Err(format!("{field} must be a non-empty string or null")),
    }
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



#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cleanup_scope_rejects_missing_empty_and_non_string_arguments() {
        let parse = |args: &[Value], index: usize| {
            optional_non_empty_string(args, index, "game_id")
        };
        assert_eq!(parse(&[Value::Null], 0), Ok(None));
        assert_eq!(parse(&[json!("440")], 0), Ok(Some("440".to_owned())));
        assert_eq!(parse(&[], 0), Err("missing positional argument 0".to_owned()));
        assert_eq!(
            parse(&[json!("")], 0),
            Err("game_id must be a non-empty string or null".to_owned())
        );
        assert_eq!(
            parse(&[json!("   ")], 0),
            Err("game_id must be a non-empty string or null".to_owned())
        );
        assert_eq!(
            parse(&[json!(440)], 0),
            Err("game_id must be a non-empty string or null".to_owned())
        );
        assert_eq!(
            optional_non_empty_string(&[json!("440")], 1, "token"),
            Err("missing positional argument 1".to_owned())
        );
        assert_eq!(
            optional_non_empty_string(&[Value::Null, json!("tok")], 1, "token"),
            Ok(Some("tok".to_owned()))
        );
        assert_eq!(
            optional_non_empty_string(&[Value::Null, json!("")], 1, "token"),
            Err("token must be a non-empty string or null".to_owned())
        );
    }

    #[test]
    fn game_dictionary_uses_canonical_identity_and_retains_checksum_files() {
        let connection = Connection::open_in_memory().unwrap();
        super::super::migrate(&connection, "device").unwrap();
        connection
            .execute_batch(
                "INSERT INTO game_dict VALUES ('parent', 'Parent'), ('child', 'Child'), ('other', 'Other');
                 INSERT INTO game_association(parent_game_id, child_game_id) VALUES ('parent', 'child');
                 INSERT INTO game_file_checksum(game_id, checksum, algorithm, chunk_size)
                     VALUES ('parent', 'p-hash', 'SHA256', 1), ('child', 'c-hash', 'SHA256', 1);",
            )
            .unwrap();

        let dictionary = get_games_dictionary(&connection).unwrap();
        assert_eq!(dictionary.as_array().unwrap().len(), 2);
        let parent = dictionary
            .as_array()
            .unwrap()
            .iter()
            .find(|game| game["game"]["id"] == "parent")
            .unwrap();
        assert_eq!(parent["files"].as_array().unwrap().len(), 2);
    }
}
