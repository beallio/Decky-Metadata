use super::identity::{self, GameIdentityComponent, GameIdentityMap};
use chrono::{Datelike, Days, Duration, Local, NaiveDate, NaiveDateTime};
use rusqlite::{Connection, params, params_from_iter, types::Value as SqlValue};
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashMap, HashSet};

#[derive(Clone)]
struct Session {
    date: String,
    duration: f64,
    migrated: Option<String>,
    checksum: Option<String>,
    device_id: Option<String>,
}

impl Session {
    fn value(&self) -> Value {
        let mut value = json!({
            "date": self.date,
            "duration": self.duration,
            "migrated": self.migrated,
            "checksum": self.checksum,
        });
        if let Some(device_id) = &self.device_id {
            value["deviceId"] = json!(device_id);
        }
        value
    }
}

fn scope_flag(scope: &str) -> Result<i64, String> {
    match scope {
        "all" => Ok(0),
        "device" => Ok(1),
        _ => Err("scope must be 'device' or 'all'".to_owned()),
    }
}

fn scope_values(scope: &str, device_id: &str) -> Result<(i64, String), String> {
    Ok((scope_flag(scope)?, device_id.to_owned()))
}

fn identity(connection: &Connection) -> Result<GameIdentityMap, String> {
    identity::load(connection)
}

fn filtered_ids(identities: &GameIdentityMap, game_id: Option<&str>) -> Option<Vec<String>> {
    game_id.map(|game_id| {
        identities
            .component(game_id)
            .map(|component| component.members.clone())
            .unwrap_or_else(|| vec![game_id.to_owned()])
    })
}

fn in_clause(ids: &[String], first_index: usize) -> String {
    ids.iter()
        .enumerate()
        .map(|(index, _)| format!("?{}", first_index + index))
        .collect::<Vec<_>>()
        .join(", ")
}

fn row_session(row: &rusqlite::Row<'_>, date_index: usize) -> rusqlite::Result<Session> {
    Ok(Session {
        date: row.get(date_index)?,
        duration: row.get(date_index + 1)?,
        migrated: row.get(date_index + 2)?,
        checksum: row.get(date_index + 3)?,
        device_id: None,
    })
}

fn session_checksum_sql(game_id_expr: &str) -> String {
    format!("(SELECT MIN(checksum) FROM game_file_checksum WHERE game_id = {game_id_expr})")
}

fn latest_sessions(
    connection: &Connection,
    game_ids: &[String],
    scope_flag: i64,
    device_id: &str,
) -> Result<HashMap<String, Session>, String> {
    if game_ids.is_empty() {
        return Ok(HashMap::new());
    }
    let ids = in_clause(game_ids, 1);
    let scope_index = game_ids.len() + 1;
    let device_index = game_ids.len() + 2;
    let checksum = session_checksum_sql("pt.game_id");
    let query = format!(
        "WITH selected AS (
             SELECT DISTINCT game_id FROM play_time
             WHERE game_id IN ({ids}) AND (?{scope_index} = 0 OR device_id = ?{device_index})
         )
         SELECT pt.game_id, pt.date_time, pt.duration, pt.migrated, {checksum}
         FROM selected s
         JOIN play_time pt ON pt.game_id = s.game_id
           AND pt.date_time = (
               SELECT MAX(last.date_time) FROM play_time last
               WHERE last.game_id = s.game_id
                 AND (?{scope_index} = 0 OR last.device_id = ?{device_index})
           )
           AND pt.rowid = (
               SELECT MAX(tie.rowid) FROM play_time tie
               WHERE tie.game_id = s.game_id AND tie.date_time = pt.date_time
                 AND (?{scope_index} = 0 OR tie.device_id = ?{device_index})
           )
         WHERE (?{scope_index} = 0 OR pt.device_id = ?{device_index})"
    );
    let mut values = game_ids
        .iter()
        .cloned()
        .map(SqlValue::Text)
        .collect::<Vec<_>>();
    values.push(SqlValue::Integer(scope_flag));
    values.push(SqlValue::Text(device_id.to_owned()));
    let mut statement = connection
        .prepare(&query)
        .map_err(|error| error.to_string())?;
    let rows = statement
        .query_map(params_from_iter(values.iter()), |row| {
            Ok((row.get::<_, String>(0)?, row_session(row, 1)?))
        })
        .map_err(|error| error.to_string())?;
    let mut result = HashMap::new();
    for row in rows {
        let (game_id, session) = row.map_err(|error| error.to_string())?;
        result.insert(game_id, session);
    }
    Ok(result)
}

fn hidden_games(connection: &Connection) -> Result<HashSet<String>, String> {
    let mut statement = connection
        .prepare("SELECT game_id FROM game_tracking_status WHERE status IN ('hidden', 'ignore')")
        .map_err(|error| error.to_string())?;
    statement
        .query_map([], |row| row.get(0))
        .map_err(|error| error.to_string())?
        .map(|row| row.map_err(|error| error.to_string()))
        .collect()
}

fn report_name(
    identities: &GameIdentityMap,
    component: Option<&GameIdentityComponent>,
    fallback: &str,
) -> String {
    component
        .map(|component| identities.canonical_name(component))
        .unwrap_or_else(|| {
            if fallback.is_empty() {
                "Unknown Game"
            } else {
                fallback
            }
            .to_owned()
        })
}

pub fn daily_statistics(
    connection: &Connection,
    start: NaiveDate,
    end: NaiveDate,
    game_id: Option<&str>,
    scope: &str,
    device_id: &str,
) -> Result<Value, String> {
    let (scope_flag, device_id) = scope_values(scope, device_id)?;
    let identities = identity(connection)?;
    let selected_ids = filtered_ids(&identities, game_id.filter(|id| !id.is_empty()));
    let start_text = format!("{}T00:00:00", start.format("%Y-%m-%d"));
    let end_exclusive = end
        .checked_add_days(Days::new(1))
        .ok_or_else(|| "statistics end date is out of range".to_owned())?;
    let end_text = format!("{}T00:00:00", end_exclusive.format("%Y-%m-%d"));
    let empty_filter = selected_ids.as_ref().is_some_and(Vec::is_empty);
    let filter_sql = selected_ids
        .as_deref()
        .filter(|ids| !ids.is_empty())
        .map(|ids| format!(" AND pt.game_id IN ({})", in_clause(ids, 5)))
        .unwrap_or_default();
    let report_sql = format!(
        "SELECT STRFTIME('%Y-%m-%d', pt.date_time), pt.game_id,
                COALESCE(gd.name, 'Unknown Game'), SUM(pt.duration)
         FROM play_time pt
         LEFT JOIN game_dict gd ON gd.game_id = pt.game_id
         WHERE pt.date_time >= ?1 AND pt.date_time < ?2 AND pt.migrated IS NULL
           AND (?3 = 0 OR pt.device_id = ?4) {filter_sql}
         GROUP BY STRFTIME('%Y-%m-%d', pt.date_time), pt.game_id, gd.name
         ORDER BY STRFTIME('%Y-%m-%d', pt.date_time), pt.game_id"
    );
    let session_sql = format!(
        "SELECT STRFTIME('%Y-%m-%d', pt.date_time), pt.game_id, pt.date_time,
                pt.duration, pt.migrated, gfc.checksum
         FROM play_time pt
         LEFT JOIN (
             SELECT game_id, MIN(checksum) AS checksum
             FROM game_file_checksum GROUP BY game_id
         ) gfc ON gfc.game_id = pt.game_id
         WHERE pt.date_time >= ?1 AND pt.date_time < ?2 AND pt.migrated IS NULL
           AND (?3 = 0 OR pt.device_id = ?4) {filter_sql}
         ORDER BY STRFTIME('%Y-%m-%d', pt.date_time), pt.game_id, pt.date_time"
    );
    let mut base_values = vec![
        SqlValue::Text(start_text.clone()),
        SqlValue::Text(end_text.clone()),
        SqlValue::Integer(scope_flag),
        SqlValue::Text(device_id.clone()),
    ];
    if let Some(ids) = selected_ids.as_deref().filter(|ids| !ids.is_empty()) {
        base_values.extend(ids.iter().cloned().map(SqlValue::Text));
    }

    let mut reports: BTreeMap<String, Vec<(String, String, f64)>> = BTreeMap::new();
    if !empty_filter {
        let mut statement = connection
            .prepare(&report_sql)
            .map_err(|error| error.to_string())?;
        let rows = statement
            .query_map(params_from_iter(base_values.iter()), |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, f64>(3)?,
                ))
            })
            .map_err(|error| error.to_string())?;
        for row in rows {
            let (date, game_id, name, total) = row.map_err(|error| error.to_string())?;
            reports
                .entry(date)
                .or_default()
                .push((game_id, name, total));
        }
    }

    let mut sessions: BTreeMap<(String, String), Vec<Session>> = BTreeMap::new();
    if !empty_filter {
        let mut statement = connection
            .prepare(&session_sql)
            .map_err(|error| error.to_string())?;
        let rows = statement
            .query_map(params_from_iter(base_values.iter()), |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row_session(row, 2)?,
                ))
            })
            .map_err(|error| error.to_string())?;
        for row in rows {
            let (date, game_id, session) = row.map_err(|error| error.to_string())?;
            sessions.entry((date, game_id)).or_default().push(session);
        }
    }
    let report_game_ids: Vec<String> = reports
        .values()
        .flatten()
        .map(|(game_id, _, _)| game_id.clone())
        .collect::<HashSet<_>>()
        .into_iter()
        .collect();
    let last_sessions = latest_sessions(connection, &report_game_ids, scope_flag, &device_id)?;

    let mut before_after = (false, false);
    if !empty_filter {
        let filter = selected_ids
            .as_deref()
            .filter(|ids| !ids.is_empty())
            .map(|ids| format!(" AND game_id IN ({})", in_clause(ids, 5)))
            .unwrap_or_default();
        let mut values = vec![
            SqlValue::Text(start_text),
            SqlValue::Text(end_text),
            SqlValue::Integer(scope_flag),
            SqlValue::Text(device_id),
        ];
        if let Some(ids) = selected_ids.as_deref().filter(|ids| !ids.is_empty()) {
            values.extend(ids.iter().cloned().map(SqlValue::Text));
        }
        let device_filter = " AND (?3 = 0 OR device_id = ?4)";
        let query = format!(
            "SELECT EXISTS(SELECT 1 FROM play_time WHERE date_time < ?1{device_filter}{filter}),
                    EXISTS(SELECT 1 FROM play_time WHERE date_time >= ?2{device_filter}{filter})"
        );
        before_after = connection
            .query_row(&query, params_from_iter(values.iter()), |row| {
                Ok((row.get(0)?, row.get(1)?))
            })
            .map_err(|error| error.to_string())?;
    }

    let mut data = Vec::new();
    if start <= end {
        let mut day = start;
        while day <= end {
            let date = day.format("%Y-%m-%d").to_string();
            let raw_reports = reports.remove(&date).unwrap_or_default();
            let mut by_canonical: BTreeMap<String, Vec<(String, String, f64)>> = BTreeMap::new();
            for report in raw_reports {
                let canonical_id = identities
                    .component(&report.0)
                    .map_or(report.0.clone(), |component| component.canonical_id.clone());
                by_canonical.entry(canonical_id).or_default().push(report);
            }
            let mut games = Vec::with_capacity(by_canonical.len());
            let mut total_day = 0.0;
            for (canonical_id, group) in by_canonical {
                let component = identities.component(&canonical_id);
                let fallback = group
                    .iter()
                    .min_by(|left, right| left.0.cmp(&right.0))
                    .map(|report| report.1.as_str())
                    .unwrap_or("Unknown Game");
                let name = report_name(&identities, component, fallback);
                let total_time: f64 = group.iter().map(|report| report.2).sum();
                let mut game_sessions = Vec::new();
                let mut last_session: Option<&Session> = None;
                for (raw_game_id, _, _) in &group {
                    if let Some(raw_sessions) =
                        sessions.remove(&(date.clone(), raw_game_id.clone()))
                    {
                        game_sessions.extend(raw_sessions);
                    }
                    if let Some(session) = last_sessions.get(raw_game_id)
                        && last_session.is_none_or(|current| current.date < session.date)
                    {
                        last_session = Some(session);
                    }
                }
                if group.len() > 1 {
                    game_sessions.sort_by(|left, right| right.date.cmp(&left.date));
                }
                total_day += total_time;
                games.push(json!({
                    "game": {"id": canonical_id, "name": name},
                    "totalTime": total_time,
                    "sessions": game_sessions.iter().map(Session::value).collect::<Vec<_>>(),
                    "lastSession": last_session.map(|session| session.value()),
                }));
            }
            data.push(json!({"date": date, "games": games, "total": total_day}));
            match day.checked_add_days(Days::new(1)) {
                Some(next) => day = next,
                None => break,
            }
        }
    }
    Ok(json!({"data": data, "hasPrev": before_after.0, "hasNext": before_after.1}))
}

fn all_time_rows(
    connection: &Connection,
    scope: &str,
    device_id: &str,
) -> Result<Vec<(String, String, f64, i64, Option<Session>)>, String> {
    let (scope_flag, device_id) = scope_values(scope, device_id)?;
    let checksum = session_checksum_sql("pt.game_id");
    let query = format!(
        "WITH totals AS (
             SELECT game_id, SUM(duration) AS total_time, COUNT(*) AS total_sessions
             FROM play_time pt
             WHERE (?1 = 0 OR pt.device_id = ?2)
             GROUP BY game_id
         )
         SELECT totals.game_id, COALESCE(gd.name, 'Unknown Game'), totals.total_time,
                totals.total_sessions, pt.date_time, pt.duration, pt.migrated, {checksum}
         FROM totals
         JOIN game_dict gd ON gd.game_id = totals.game_id
         LEFT JOIN play_time pt ON pt.game_id = totals.game_id
           AND pt.date_time = (
               SELECT MAX(last.date_time) FROM play_time last
               WHERE last.game_id = totals.game_id AND (?1 = 0 OR last.device_id = ?2)
           )
           AND pt.rowid = (
               SELECT MAX(tie.rowid) FROM play_time tie
               WHERE tie.game_id = totals.game_id AND tie.date_time = pt.date_time
                 AND (?1 = 0 OR tie.device_id = ?2)
           )
         ORDER BY totals.game_id"
    );
    let mut statement = connection
        .prepare(&query)
        .map_err(|error| error.to_string())?;
    let rows = statement
        .query_map(params![scope_flag, device_id], |row| {
            let session = if row.get::<_, Option<String>>(4)?.is_some() {
                Some(Session {
                    date: row.get(4)?,
                    duration: row.get(5)?,
                    migrated: row.get(6)?,
                    checksum: row.get(7)?,
                    device_id: None,
                })
            } else {
                None
            };
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, f64>(2)?,
                row.get::<_, i64>(3)?,
                session,
            ))
        })
        .map_err(|error| error.to_string())?;
    rows.map(|row| row.map_err(|error| error.to_string()))
        .collect()
}

fn canonical_totals(
    identities: &GameIdentityMap,
    rows: Vec<(String, String, f64, i64, Option<Session>)>,
) -> BTreeMap<String, (f64, i64, String, Option<Session>)> {
    let mut groups = BTreeMap::new();
    for (game_id, name, total, sessions, last_session) in rows {
        let canonical_id = identities
            .component(&game_id)
            .map_or(game_id.clone(), |component| component.canonical_id.clone());
        let group =
            groups
                .entry(canonical_id)
                .or_insert((0.0, 0_i64, String::new(), None::<Session>));
        group.0 += total;
        group.1 += sessions;
        if group.2.is_empty() || game_id < group.2 {
            group.2 = name;
        }
        if let Some(session) = last_session
            && group.3.as_ref().is_none_or(|last| last.date < session.date)
        {
            group.3 = Some(session);
        }
    }
    groups
}

pub fn per_game_overall_statistics(
    connection: &Connection,
    scope: &str,
    device_id: &str,
) -> Result<Value, String> {
    let identities = identity(connection)?;
    let hidden = hidden_games(connection)?;
    let groups = canonical_totals(&identities, all_time_rows(connection, scope, device_id)?);
    let result = groups
        .into_iter()
        .filter(|(game_id, _)| !hidden.contains(game_id))
        .map(
            |(game_id, (total_time, total_sessions, fallback, last_session))| {
                let name = report_name(&identities, identities.component(&game_id), &fallback);
                json!({
                    "game": {"id": game_id, "name": name},
                    "totalTime": total_time,
                    "totalSessions": total_sessions,
                    "lastSession": last_session.map(|session| session.value()),
                })
            },
        )
        .collect::<Vec<_>>();
    Ok(Value::Array(result))
}

pub fn playtime_information(
    connection: &Connection,
    scope: &str,
    device_id: &str,
) -> Result<Value, String> {
    let (scope_flag, device_id) = scope_values(scope, device_id)?;
    let identities = identity(connection)?;
    let hidden = hidden_games(connection)?;
    let query = format!(
        "WITH totals AS (
             SELECT game_id, SUM(duration) AS total_time FROM play_time pt
             WHERE (?1 = 0 OR pt.device_id = ?2) GROUP BY game_id
         )
         SELECT gd.game_id, gd.name, COALESCE(totals.total_time, 0),
                (SELECT MAX(pt.date_time) FROM play_time pt
                 WHERE pt.game_id = gd.game_id AND (?1 = 0 OR pt.device_id = ?2))
         FROM game_dict gd LEFT JOIN totals ON totals.game_id = gd.game_id"
    );
    let mut statement = connection
        .prepare(&query)
        .map_err(|error| error.to_string())?;
    let rows = statement
        .query_map(params![scope_flag, device_id], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, Option<String>>(1)?.unwrap_or_default(),
                row.get::<_, f64>(2)?,
                row.get::<_, Option<String>>(3)?,
            ))
        })
        .map_err(|error| error.to_string())?;
    let mut groups: BTreeMap<String, Vec<(String, String, f64, Option<String>)>> = BTreeMap::new();
    for row in rows {
        let (game_id, name, total, last_date) = row.map_err(|error| error.to_string())?;
        let canonical_id = identities
            .component(&game_id)
            .map_or(game_id.clone(), |component| component.canonical_id.clone());
        groups
            .entry(canonical_id)
            .or_default()
            .push((game_id, name, total, last_date));
    }
    let mut result = Vec::new();
    for (game_id, group) in groups {
        if hidden.contains(&game_id) {
            continue;
        }
        let total_time: f64 = group.iter().map(|row| row.2).sum();
        let last_played_date = group
            .iter()
            .filter_map(|row| row.3.as_deref())
            .max()
            .map(str::to_owned);
        let aliases_id = identities
            .component(&game_id)
            .map(|component| component.aliases.join(","))
            .filter(|aliases| !aliases.is_empty());
        let fallback = group
            .iter()
            .find(|row| row.0 == game_id)
            .map(|row| row.1.as_str())
            .or_else(|| {
                group
                    .iter()
                    .map(|row| row.1.as_str())
                    .filter(|name| !name.is_empty())
                    .min()
            })
            .unwrap_or("Unknown Game");
        let name = report_name(&identities, identities.component(&game_id), fallback);
        result.push((
            game_id.clone(),
            json!({
                "game": {"id": game_id, "name": name},
                "totalTime": total_time,
                "lastPlayedDate": last_played_date,
                "aliasesId": aliases_id,
            }),
        ));
    }
    result.sort_by(|left, right| {
        let left_date = left.1["lastPlayedDate"].as_str();
        let right_date = right.1["lastPlayedDate"].as_str();
        (right_date.is_some(), right_date, &right.0).cmp(&(left_date.is_some(), left_date, &left.0))
    });
    Ok(Value::Array(
        result.into_iter().map(|(_, value)| value).collect(),
    ))
}

fn format_datetime(value: NaiveDateTime) -> String {
    let seconds = value.format("%Y-%m-%dT%H:%M:%S");
    let micros = value.and_utc().timestamp_subsec_micros();
    if micros == 0 {
        seconds.to_string()
    } else {
        format!("{seconds}.{micros:06}")
    }
}

fn period_information(
    connection: &Connection,
    start: NaiveDateTime,
    end_exclusive: NaiveDateTime,
    scope: &str,
    device_id: &str,
) -> Result<Value, String> {
    let (scope_flag, device_id) = scope_values(scope, device_id)?;
    let start_text = format_datetime(start);
    let end_text = format_datetime(end_exclusive);
    let identities = identity(connection)?;
    let hidden = hidden_games(connection)?;
    let query = format!(
        "WITH period AS (
             SELECT game_id, SUM(duration) AS total_time FROM play_time pt
             WHERE pt.date_time >= ?1 AND pt.date_time < ?2
               AND (?3 = 0 OR pt.device_id = ?4)
             GROUP BY game_id
         )
         SELECT period.game_id, COALESCE(gd.name, 'Unknown Game'), period.total_time,
                (SELECT MAX(last.date_time) FROM play_time last
                 WHERE last.game_id = period.game_id AND (?3 = 0 OR last.device_id = ?4))
         FROM period LEFT JOIN game_dict gd ON gd.game_id = period.game_id"
    );
    let mut statement = connection
        .prepare(&query)
        .map_err(|error| error.to_string())?;
    let rows = statement
        .query_map(
            params![start_text, end_text, scope_flag, device_id],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, f64>(2)?,
                    row.get::<_, Option<String>>(3)?,
                ))
            },
        )
        .map_err(|error| error.to_string())?;
    let mut groups: BTreeMap<String, Vec<(String, String, f64, Option<String>)>> = BTreeMap::new();
    for row in rows {
        let row = row.map_err(|error| error.to_string())?;
        let canonical_id = identities
            .component(&row.0)
            .map_or(row.0.clone(), |component| component.canonical_id.clone());
        groups.entry(canonical_id).or_default().push(row);
    }
    let mut reports = Vec::new();
    for (game_id, group) in groups {
        let total_time: f64 = group.iter().map(|row| row.2).sum();
        if total_time <= 0.0 || hidden.contains(&game_id) {
            continue;
        }
        let last_played_date = group
            .iter()
            .filter_map(|row| row.3.as_deref())
            .max()
            .map(str::to_owned);
        let aliases_id = identities
            .component(&game_id)
            .map(|component| component.aliases.join(","))
            .filter(|aliases| !aliases.is_empty());
        let fallback = group
            .iter()
            .find(|row| row.0 == game_id)
            .map(|row| row.1.as_str())
            .or_else(|| {
                group
                    .iter()
                    .map(|row| row.1.as_str())
                    .filter(|name| !name.is_empty())
                    .min()
            })
            .unwrap_or("Unknown Game");
        reports.push((
            game_id.clone(),
            last_played_date.clone(),
            json!({
                "game": {"id": game_id, "name": report_name(&identities, identities.component(&game_id), fallback)},
                "totalTime": total_time,
                "lastPlayedDate": last_played_date,
                "aliasesId": aliases_id,
            }),
        ));
    }
    reports.sort_by(|left, right| {
        (right.1.is_some(), right.1.as_deref(), &right.0).cmp(&(
            left.1.is_some(),
            left.1.as_deref(),
            &left.0,
        ))
    });
    Ok(Value::Array(
        reports.into_iter().map(|report| report.2).collect(),
    ))
}

pub fn statistics_for_last_two_weeks(
    connection: &Connection,
    scope: &str,
    device_id: &str,
) -> Result<Value, String> {
    let now = Local::now().naive_local();
    let days_from_monday = i64::from(now.weekday().num_days_from_monday());
    let start_current_week = now
        .checked_sub_signed(Duration::days(days_from_monday))
        .ok_or_else(|| "statistics date is out of range".to_owned())?;
    let start = start_current_week
        .checked_sub_signed(Duration::weeks(1))
        .ok_or_else(|| "statistics date is out of range".to_owned())?;
    let end = start_current_week
        .checked_add_signed(Duration::days(6))
        .ok_or_else(|| "statistics date is out of range".to_owned())?;
    period_information(connection, start, end, scope, device_id)
}

pub fn game_sessions(
    connection: &Connection,
    game_id: &str,
    start: Option<NaiveDate>,
    end: Option<NaiveDate>,
    scope: &str,
    device_id: &str,
    offset: u64,
    limit: u64,
) -> Result<Value, String> {
    let (scope_flag, device_id) = scope_values(scope, device_id)?;
    if game_id.is_empty() {
        return Err("game_id must be a non-empty string".to_owned());
    }
    if limit == 0 || limit > 5_000 {
        return Err("limit must be between 1 and 5000".to_owned());
    }
    let identities = identity(connection)?;
    let game_ids = identities
        .component(game_id)
        .map(|component| component.members.clone())
        .unwrap_or_else(|| vec![game_id.to_owned()]);
    let offset = i64::try_from(offset).map_err(|_| "offset is out of range")?;
    let limit = i64::try_from(limit).map_err(|_| "limit is out of range")?;
    let mut values = Vec::new();
    let mut filters = Vec::new();
    if let Some(start) = start {
        filters.push(format!("pt.date_time >= ?{}", values.len() + 1));
        values.push(SqlValue::Text(format!(
            "{}T00:00:00",
            start.format("%Y-%m-%d")
        )));
    }
    if let Some(end) = end {
        let end = end
            .checked_add_days(Days::new(1))
            .ok_or_else(|| "statistics end date is out of range".to_owned())?;
        filters.push(format!("pt.date_time < ?{}", values.len() + 1));
        values.push(SqlValue::Text(format!(
            "{}T00:00:00",
            end.format("%Y-%m-%d")
        )));
    }
    let scope_index = values.len() + 1;
    let device_index = values.len() + 2;
    filters.push(format!(
        "(?{scope_index} = 0 OR pt.device_id = ?{device_index})"
    ));
    values.push(SqlValue::Integer(scope_flag));
    values.push(SqlValue::Text(device_id));
    let ids_start = values.len() + 1;
    filters.push(format!(
        "pt.game_id IN ({})",
        in_clause(&game_ids, ids_start)
    ));
    values.extend(game_ids.iter().cloned().map(SqlValue::Text));
    let filter = filters.join(" AND ");
    let count_query = format!("SELECT COUNT(*) FROM play_time pt WHERE {filter}");
    let total: i64 = connection
        .query_row(&count_query, params_from_iter(values.iter()), |row| {
            row.get(0)
        })
        .map_err(|error| error.to_string())?;
    let checksum = session_checksum_sql("pt.game_id");
    let query = format!(
        "SELECT pt.date_time, pt.duration, pt.migrated, {checksum}, pt.device_id
         FROM play_time pt WHERE {filter}
         ORDER BY pt.date_time DESC, pt.rowid DESC LIMIT ?{} OFFSET ?{}",
        values.len() + 1,
        values.len() + 2,
    );
    values.push(SqlValue::Integer(limit));
    values.push(SqlValue::Integer(offset));
    let mut statement = connection
        .prepare(&query)
        .map_err(|error| error.to_string())?;
    let rows = statement
        .query_map(params_from_iter(values.iter()), |row| {
            let mut session = row_session(row, 0)?;
            session.device_id = Some(row.get(4)?);
            Ok(session.value())
        })
        .map_err(|error| error.to_string())?;
    let sessions = rows
        .map(|row| row.map_err(|error| error.to_string()))
        .collect::<Result<Vec<_>, _>>()?;
    Ok(json!({
        "sessions": sessions,
        "offset": offset,
        "limit": limit,
        "hasPrev": offset > 0,
        "hasNext": offset.saturating_add(sessions.len() as i64) < total,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use rusqlite::TransactionBehavior;
    use std::fs;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn db() -> Connection {
        let connection = Connection::open_in_memory().unwrap();
        super::super::migrate(&connection, "device-a").unwrap();
        connection
    }
    use std::time::Instant;
    #[test]
    fn daily_statistics_excludes_manual_corrections_and_scopes_devices() {
        let connection = db();
        connection
            .execute_batch(
                "INSERT INTO game_dict VALUES ('g', 'Game');
             INSERT INTO play_time(date_time, duration, game_id, migrated, device_id)
                 VALUES ('2025-01-01T10:00:00', 10, 'g', NULL, 'a'),
                        ('2025-01-01T11:00:00', 20, 'g', 'manually-changed', 'a'),
                        ('2025-01-01T12:00:00', 30, 'g', NULL, 'b');",
            )
            .unwrap();

        let device = daily_statistics(
            &connection,
            NaiveDate::from_ymd_opt(2025, 1, 1).unwrap(),
            NaiveDate::from_ymd_opt(2025, 1, 1).unwrap(),
            Some("g"),
            "device",
            "a",
        )
        .unwrap();
        assert_eq!(device["data"][0]["games"][0]["totalTime"], 10.0);
        assert_eq!(
            device["data"][0]["games"][0]["sessions"]
                .as_array()
                .unwrap()
                .len(),
            1
        );
        let all = daily_statistics(
            &connection,
            NaiveDate::from_ymd_opt(2025, 1, 1).unwrap(),
            NaiveDate::from_ymd_opt(2025, 1, 1).unwrap(),
            Some("g"),
            "all",
            "a",
        )
        .unwrap();
        assert_eq!(all["data"][0]["games"][0]["totalTime"], 40.0);
        assert_eq!(
            all["data"][0]["games"][0]["sessions"]
                .as_array()
                .unwrap()
                .len(),
            2
        );
        let device_overall = per_game_overall_statistics(&connection, "device", "a").unwrap();
        assert_eq!(device_overall[0]["totalTime"], 30.0);
        assert_eq!(device_overall[0]["totalSessions"], 2);
        let all_overall = per_game_overall_statistics(&connection, "all", "a").unwrap();
        assert_eq!(all_overall[0]["totalTime"], 60.0);
    }

    #[test]
    fn identity_projections_share_totals_and_keep_last_played_all_time() {
        let connection = db();
        connection
            .execute_batch(
                "INSERT INTO game_dict VALUES ('parent', 'Parent'), ('child', 'Child');
             INSERT INTO game_association(parent_game_id, child_game_id) VALUES ('parent', 'child');
             INSERT INTO play_time(date_time, duration, game_id, device_id)
                 VALUES ('2024-01-01T10:00:00', 5, 'parent', 'device-a'),
                        ('2025-01-01T10:00:00', 7, 'child', 'device-a');",
            )
            .unwrap();
        let overall = per_game_overall_statistics(&connection, "all", "device-a").unwrap();
        assert_eq!(overall.as_array().unwrap().len(), 1);
        assert_eq!(overall[0]["game"]["id"], "parent");
        assert_eq!(overall[0]["totalTime"], 12.0);
        assert_eq!(overall[0]["totalSessions"], 2);
        assert!(overall[0].get("sessions").is_none());
        let information = playtime_information(&connection, "all", "device-a").unwrap();
        assert_eq!(information[0]["lastPlayedDate"], "2025-01-01T10:00:00");
        let start = NaiveDate::from_ymd_opt(2025, 1, 1)
            .unwrap()
            .and_hms_opt(0, 0, 0)
            .unwrap();
        let end = NaiveDate::from_ymd_opt(2025, 1, 2)
            .unwrap()
            .and_hms_opt(0, 0, 0)
            .unwrap();
        let period = period_information(&connection, start, end, "all", "device-a").unwrap();
        assert_eq!(period[0]["totalTime"], 7.0);
        assert_eq!(period[0]["lastPlayedDate"], "2025-01-01T10:00:00");
        assert_eq!(overall[0]["lastSession"]["date"], "2025-01-01T10:00:00");
        assert_eq!(information[0]["game"]["id"], "parent");
        assert_eq!(information[0]["totalTime"], 12.0);
        assert_eq!(information[0]["aliasesId"], "child");
        assert_eq!(period[0]["game"]["id"], "parent");
        assert_eq!(period[0]["aliasesId"], "child");
        let daily = daily_statistics(
            &connection,
            NaiveDate::from_ymd_opt(2025, 1, 1).unwrap(),
            NaiveDate::from_ymd_opt(2025, 1, 1).unwrap(),
            None,
            "all",
            "device-a",
        )
        .unwrap();
        assert_eq!(daily["data"][0]["games"][0]["game"]["id"], "parent");
        assert_eq!(daily["data"][0]["games"][0]["totalTime"], 7.0);
        assert_eq!(
            daily["data"][0]["games"][0]["lastSession"]["date"],
            "2025-01-01T10:00:00"
        );
    }

    #[test]
    fn date_range_queries_and_latest_session_use_the_required_indexes() {
        let connection = db();
        for query in [
            "EXPLAIN QUERY PLAN SELECT SUM(duration) FROM play_time WHERE date_time >= '2025-01-01' AND date_time < '2025-02-01' AND migrated IS NULL AND (?3 = 0 OR device_id = ?4)",
            "EXPLAIN QUERY PLAN SELECT game_id, SUM(duration) FROM play_time WHERE date_time >= '2025-01-01' AND date_time < '2025-02-01' AND (?3 = 0 OR device_id = ?4) GROUP BY game_id",
        ] {
            let plan: String = connection
                .prepare(query)
                .unwrap()
                .query_map(params![0, "", 0, ""], |row| row.get::<_, String>(3))
                .unwrap()
                .map(Result::unwrap)
                .collect::<Vec<_>>()
                .join(" ");
            assert!(
                plan.contains("SEARCH play_time USING INDEX play_time_date_time_idx"),
                "{plan}"
            );
            assert!(!plan.contains("SCAN play_time"), "{plan}");
        }
        let plan: String = connection
            .prepare("EXPLAIN QUERY PLAN SELECT pt.date_time FROM play_time pt WHERE pt.game_id = 'g' AND pt.date_time = (SELECT MAX(last.date_time) FROM play_time last WHERE last.game_id = pt.game_id AND (?1 = 0 OR last.device_id = ?2))")
            .unwrap()
            .query_map(params![0, ""], |row| row.get::<_, String>(3))
            .unwrap()
            .map(Result::unwrap)
            .collect::<Vec<_>>()
            .join(" ");
        assert!(plan.contains("play_time_game_id_date_time_idx"), "{plan}");
    }

    #[test]
    fn daily_period_returns_empty_days_and_outside_range_flags() {
        let connection = db();
        connection
            .execute_batch(
                "INSERT INTO game_dict VALUES ('g', 'Game');
             INSERT INTO play_time(date_time, duration, game_id, device_id)
                 VALUES ('2025-01-01T10:00:00', 10, 'g', 'device-a'),
                        ('2025-01-03T10:00:00', 20, 'g', 'device-a');",
            )
            .unwrap();
        let result = daily_statistics(
            &connection,
            NaiveDate::from_ymd_opt(2025, 1, 2).unwrap(),
            NaiveDate::from_ymd_opt(2025, 1, 2).unwrap(),
            None,
            "all",
            "device-a",
        )
        .unwrap();
        assert_eq!(result["hasPrev"], true);
        assert_eq!(result["hasNext"], true);
        assert_eq!(result["data"][0]["games"], json!([]));
        assert_eq!(result["data"][0]["total"], 0.0);
    }
    #[test]
    fn game_sessions_are_pageable_and_scope_filtered() {
        let connection = db();
        connection
            .execute_batch(
                "INSERT INTO game_dict VALUES ('g', 'Game');
             INSERT INTO play_time(date_time, duration, game_id, device_id)
                 VALUES ('2025-01-01T10:00:00', 10, 'g', 'a'),
                        ('2025-01-02T10:00:00', 20, 'g', 'a'),
                        ('2025-01-03T10:00:00', 30, 'g', 'b');",
            )
            .unwrap();
        let result = game_sessions(&connection, "g", None, None, "device", "a", 0, 1).unwrap();
        assert_eq!(result["sessions"].as_array().unwrap().len(), 1);
        assert_eq!(result["hasNext"], true);
        assert_eq!(result["sessions"][0]["date"], "2025-01-02T10:00:00");
        assert_eq!(result["sessions"][0]["deviceId"], "a");
    }

    #[test]
    fn two_week_report_filters_period_but_keeps_all_time_last_played() {
        let connection = db();
        connection
            .execute("INSERT INTO game_dict VALUES ('g', 'Game')", [])
            .unwrap();
        let now = Local::now().naive_local();
        let start_current_week = now
            .checked_sub_signed(Duration::days(i64::from(
                now.weekday().num_days_from_monday(),
            )))
            .unwrap();
        let start = start_current_week
            .checked_sub_signed(Duration::weeks(1))
            .unwrap();
        let end = start_current_week
            .checked_add_signed(Duration::days(6))
            .unwrap();
        let before = start.checked_sub_signed(Duration::days(1)).unwrap();
        let period = start.checked_add_signed(Duration::days(3)).unwrap();
        let after = end.checked_add_signed(Duration::days(1)).unwrap();
        for (date_time, duration) in [(before, 5), (period, 10), (after, 30)] {
            connection
                .execute(
                    "INSERT INTO play_time(date_time, duration, game_id, device_id) VALUES (?1, ?2, 'g', 'device-a')",
                    params![format_datetime(date_time), duration],
                )
                .unwrap();
        }
        let result = statistics_for_last_two_weeks(&connection, "all", "device-a").unwrap();
        assert_eq!(result[0]["totalTime"], 10.0);
        assert_eq!(result[0]["lastPlayedDate"], format_datetime(after));
    }
    #[test]
    fn fifty_thousand_row_statistics_smoke_test() {
        let unique = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let path = std::env::temp_dir().join(format!("playtime-stats-{unique}.db"));
        let mut connection = Connection::open(&path).unwrap();
        super::super::migrate(&connection, "device").unwrap();
        connection
            .execute("INSERT INTO game_dict VALUES ('g', 'Game')", [])
            .unwrap();
        {
            let tx = connection
                .transaction_with_behavior(TransactionBehavior::Immediate)
                .unwrap();
            {
                let mut insert = tx.prepare("INSERT INTO play_time(date_time, duration, game_id, device_id) VALUES (?1, 1, 'g', 'device')").unwrap();
                let today = Local::now().date_naive();
                for index in 0..50_000_u64 {
                    let day = today.checked_sub_days(Days::new(index % 30)).unwrap();
                    let date_time = format!(
                        "{}T{:02}:{:02}:00",
                        day.format("%Y-%m-%d"),
                        (index / 60) % 24,
                        index % 60
                    );
                    insert.execute([date_time]).unwrap();
                }
            }
            tx.commit().unwrap();
        }
        let start = Local::now().date_naive().with_day(1).unwrap();
        let end = Local::now().date_naive();
        let summary_time = Instant::now();
        per_game_overall_statistics(&connection, "all", "device").unwrap();
        let summary = summary_time.elapsed();
        let daily_time = Instant::now();
        daily_statistics(&connection, start, end, None, "all", "device").unwrap();
        let daily = daily_time.elapsed();
        let two_week_time = Instant::now();
        statistics_for_last_two_weeks(&connection, "all", "device").unwrap();
        let two_weeks = two_week_time.elapsed();
        eprintln!(
            "50k stats smoke: summary={summary:?}, daily-month={daily:?}, two-week={two_weeks:?}"
        );
        // Debug builds under a parallel test load run several times slower than release
        // (release: ~20/60/7 ms); the query-plan tests guard index use, this guards gross regressions.
        assert!(summary.as_millis() < 1000, "summary took {summary:?}");
        assert!(daily.as_millis() < 1000, "daily-month took {daily:?}");
        assert!(two_weeks.as_millis() < 1000, "two-week took {two_weeks:?}");
        drop(connection);
        let _ = fs::remove_file(&path);
        let _ = fs::remove_file(path.with_extension("db-wal"));
        let _ = fs::remove_file(path.with_extension("db-shm"));
    }
}
