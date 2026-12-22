use super::identity::{self, GameIdentityComponent, GameIdentityMap};
use chrono::{Datelike, Days, Duration, Local, NaiveDate, NaiveDateTime};
use rusqlite::{Connection, params_from_iter, types::Value as SqlValue};
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashMap, HashSet};

#[derive(Clone)]
struct Session {
    session_id: Option<String>,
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
        if let Some(session_id) = &self.session_id {
            value["sessionId"] = json!(session_id);
        }
        if let Some(device_id) = &self.device_id {
            value["deviceId"] = json!(device_id);
        }
        value
    }
}

fn scoped_device<'a>(scope: &str, device_id: &'a str) -> Result<Option<&'a str>, String> {
    match scope {
        "all" => Ok(None),
        "device" => Ok(Some(device_id)),
        _ => Err("scope must be 'device' or 'all'".to_owned()),
    }
}

fn device_filter_sql(column: &str, parameter_index: usize, device_id: Option<&str>) -> String {
    device_id.map_or_else(String::new, |_| {
        format!(" AND {column} = ?{parameter_index}")
    })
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

/// Nearest day before `bound` (or at/after it) with recorded playtime the daily report would show.
fn adjacent_report_day(
    connection: &Connection,
    bound: &str,
    before: bool,
    scoped_device: Option<&str>,
    selected_ids: Option<&[String]>,
    hidden: &HashSet<String>,
) -> Result<Option<String>, String> {
    let (comparison, order) = if before { ("<", "DESC") } else { (">=", "ASC") };
    let selected_ids = selected_ids.filter(|ids| !ids.is_empty());
    let device_filter = device_filter_sql("device_id", 2, scoped_device);
    let filter = selected_ids
        .map(|ids| format!(" AND game_id IN ({})", in_clause(ids, 2 + usize::from(scoped_device.is_some()))))
        .unwrap_or_default();
    let mut values = vec![SqlValue::Text(bound.to_owned())];
    if let Some(device_id) = scoped_device {
        values.push(SqlValue::Text(device_id.to_owned()));
    }
    if let Some(ids) = selected_ids {
        values.extend(ids.iter().cloned().map(SqlValue::Text));
    }
    let mut statement = connection
        .prepare(&format!(
            "SELECT STRFTIME('%Y-%m-%d', date_time), game_id FROM play_time
             WHERE date_time {comparison} ?1 AND migrated IS NULL AND duration > 0{device_filter}{filter}
             ORDER BY date_time {order}"
        ))
        .map_err(|error| error.to_string())?;
    let mut rows = statement
        .query(params_from_iter(values.iter()))
        .map_err(|error| error.to_string())?;
    while let Some(row) = rows.next().map_err(|error| error.to_string())? {
        let game_id: String = row.get(1).map_err(|error| error.to_string())?;
        if !hidden.contains(&game_id) {
            return row.get(0).map(Some).map_err(|error| error.to_string());
        }
    }
    Ok(None)
}

fn row_session(row: &rusqlite::Row<'_>, date_index: usize) -> rusqlite::Result<Session> {
    Ok(Session {
        session_id: None,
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
    device_id: Option<&str>,
) -> Result<HashMap<String, Session>, String> {
    if game_ids.is_empty() {
        return Ok(HashMap::new());
    }
    let ids = in_clause(game_ids, 1);
    let device_index = game_ids.len() + 1;
    let selected_filter = device_filter_sql("device_id", device_index, device_id);
    let last_filter = device_filter_sql("last.device_id", device_index, device_id);
    let tie_filter = device_filter_sql("tie.device_id", device_index, device_id);
    let point_filter = device_filter_sql("pt.device_id", device_index, device_id);
    let checksum = session_checksum_sql("pt.game_id");
    let query = format!(
        "WITH selected AS (
             SELECT DISTINCT game_id FROM play_time
             WHERE game_id IN ({ids}){selected_filter}
         )
         SELECT pt.game_id, pt.date_time, pt.duration, pt.migrated, {checksum}
         FROM selected s
         JOIN play_time pt ON pt.game_id = s.game_id
           AND pt.date_time = (
               SELECT MAX(last.date_time) FROM play_time last
               WHERE last.game_id = s.game_id{last_filter}
           )
           AND pt.rowid = (
               SELECT MAX(tie.rowid) FROM play_time tie
               WHERE tie.game_id = s.game_id AND tie.date_time = pt.date_time{tie_filter}
           )
         WHERE 1 = 1{point_filter}"
    );
    let mut values = game_ids
        .iter()
        .cloned()
        .map(SqlValue::Text)
        .collect::<Vec<_>>();
    if let Some(device_id) = device_id {
        values.push(SqlValue::Text(device_id.to_owned()));
    }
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

fn hidden_games(
    connection: &Connection,
    identities: &GameIdentityMap,
) -> Result<HashSet<String>, String> {
    let mut statement = connection
        .prepare("SELECT game_id FROM game_tracking_status WHERE status IN ('hidden', 'ignore')")
        .map_err(|error| error.to_string())?;
    let game_ids = statement
        .query_map([], |row| row.get::<_, String>(0))
        .map_err(|error| error.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|error| error.to_string())?;
    let mut hidden = HashSet::new();
    for game_id in game_ids {
        if let Some(component) = identities.component(&game_id) {
            hidden.extend(component.members.iter().cloned());
        } else {
            hidden.insert(game_id);
        }
    }
    Ok(hidden)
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
    let scoped_device = scoped_device(scope, device_id)?;
    let identities = identity(connection)?;
    let hidden = hidden_games(connection, &identities)?;
    let selected_ids = filtered_ids(&identities, game_id.filter(|id| !id.is_empty()));
    let start_text = format!("{}T00:00:00", start.format("%Y-%m-%d"));
    let end_exclusive = end
        .checked_add_days(Days::new(1))
        .ok_or_else(|| "statistics end date is out of range".to_owned())?;
    let end_text = format!("{}T00:00:00", end_exclusive.format("%Y-%m-%d"));
    let empty_filter = selected_ids.as_ref().is_some_and(Vec::is_empty);
    let device_filter = device_filter_sql("pt.device_id", 3, scoped_device);
    let first_id_index = 3 + usize::from(scoped_device.is_some());
    let filter_sql = selected_ids
        .as_deref()
        .filter(|ids| !ids.is_empty())
        .map(|ids| format!(" AND pt.game_id IN ({})", in_clause(ids, first_id_index)))
        .unwrap_or_default();
    let report_sql = format!(
        "SELECT STRFTIME('%Y-%m-%d', pt.date_time), pt.game_id,
                COALESCE(gd.name, 'Unknown Game'), SUM(pt.duration)
         FROM play_time pt
         LEFT JOIN game_dict gd ON gd.game_id = pt.game_id
         WHERE pt.date_time >= ?1 AND pt.date_time < ?2 AND pt.migrated IS NULL
           {device_filter}{filter_sql}
         GROUP BY STRFTIME('%Y-%m-%d', pt.date_time), pt.game_id, gd.name
         ORDER BY STRFTIME('%Y-%m-%d', pt.date_time), pt.game_id"
    );
    let session_sql = format!(
        "SELECT STRFTIME('%Y-%m-%d', pt.date_time), pt.game_id, pt.date_time,
                pt.duration, pt.migrated, gfc.checksum, pt.device_id, pt.session_id
         FROM play_time pt
         LEFT JOIN (
             SELECT game_id, MIN(checksum) AS checksum
             FROM game_file_checksum GROUP BY game_id
         ) gfc ON gfc.game_id = pt.game_id
         WHERE pt.date_time >= ?1 AND pt.date_time < ?2 AND pt.migrated IS NULL
           {device_filter}{filter_sql}
         ORDER BY STRFTIME('%Y-%m-%d', pt.date_time), pt.game_id, pt.date_time"
    );
    let mut base_values = vec![
        SqlValue::Text(start_text.clone()),
        SqlValue::Text(end_text.clone()),
    ];
    if let Some(device_id) = scoped_device {
        base_values.push(SqlValue::Text(device_id.to_owned()));
    }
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
                let mut session = row_session(row, 2)?;
                session.device_id = row.get(6)?;
                session.session_id = row.get(7)?;
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    session,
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
    let last_sessions = latest_sessions(connection, &report_game_ids, scoped_device)?;

    let mut adjacent_days = (None, None);
    let mut before_after = (false, false);
    if !empty_filter {
        adjacent_days = (
            adjacent_report_day(connection, &start_text, true, scoped_device, selected_ids.as_deref(), &hidden)?,
            adjacent_report_day(connection, &end_text, false, scoped_device, selected_ids.as_deref(), &hidden)?,
        );
        let first_id_index = 3 + usize::from(scoped_device.is_some());
        let filter = selected_ids
            .as_deref()
            .filter(|ids| !ids.is_empty())
            .map(|ids| format!(" AND game_id IN ({})", in_clause(ids, first_id_index)))
            .unwrap_or_default();
        let device_filter = device_filter_sql("device_id", 3, scoped_device);
        let mut values = vec![
            SqlValue::Text(start_text),
            SqlValue::Text(end_text),
        ];
        if let Some(device_id) = scoped_device {
            values.push(SqlValue::Text(device_id.to_owned()));
        }
        if let Some(ids) = selected_ids.as_deref().filter(|ids| !ids.is_empty()) {
            values.extend(ids.iter().cloned().map(SqlValue::Text));
        }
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
                if hidden.contains(&canonical_id) {
                    continue;
                }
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
    Ok(json!({
        "data": data,
        "hasPrev": before_after.0,
        "hasNext": before_after.1,
        "prevDay": adjacent_days.0,
        "nextDay": adjacent_days.1,
    }))
}

fn all_time_rows_query(scoped_device: Option<&str>) -> String {
    let device_filter = device_filter_sql("pt.device_id", 1, scoped_device);
    let last_filter = device_filter_sql("last.device_id", 1, scoped_device);
    let checksum = session_checksum_sql("pt.game_id");
    format!(
        "WITH totals AS (
             SELECT game_id, SUM(duration) AS total_time, COUNT(*) AS total_sessions,
                    MAX(date_time) AS last_played
             FROM play_time pt
             WHERE 1 = 1{device_filter}
             GROUP BY game_id
         )
         SELECT totals.game_id, COALESCE(gd.name, 'Unknown Game'), totals.total_time,
                totals.total_sessions, pt.date_time, pt.duration, pt.migrated, {checksum}
         FROM totals
         JOIN game_dict gd ON gd.game_id = totals.game_id
         LEFT JOIN play_time pt ON pt.rowid = (
             SELECT last.rowid FROM play_time last
             WHERE last.game_id = totals.game_id
               AND last.date_time = totals.last_played{last_filter}
             ORDER BY last.rowid DESC LIMIT 1
         )
         ORDER BY totals.game_id"
    )
}

fn all_time_rows(
    connection: &Connection,
    scope: &str,
    device_id: &str,
) -> Result<Vec<(String, String, f64, i64, Option<Session>)>, String> {
    let scoped_device = scoped_device(scope, device_id)?;
    let query = all_time_rows_query(scoped_device);
    let values = scoped_device
        .map(|device_id| SqlValue::Text(device_id.to_owned()))
        .into_iter()
        .collect::<Vec<_>>();
    let mut statement = connection
        .prepare(&query)
        .map_err(|error| error.to_string())?;
    let rows = statement
        .query_map(params_from_iter(values.iter()), |row| {
            let session = if row.get::<_, Option<String>>(4)?.is_some() {
                Some(Session {
                    session_id: None,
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
    let hidden = hidden_games(connection, &identities)?;
    let groups = canonical_totals(&identities, all_time_rows(connection, scope, device_id)?);
    let result = groups
        .into_iter()
        .filter(|(game_id, _)| !hidden.contains(game_id))
        .map(
            |(game_id, (total_time, total_sessions, fallback, last_session))| {
                let component = identities.component(&game_id);
                let name = report_name(&identities, component, &fallback);
                let mut row = json!({
                    "game": {"id": game_id, "name": name},
                    "totalTime": total_time,
                    "totalSessions": total_sessions,
                    "lastSession": last_session.map(|session| session.value()),
                });
                // A shortcut can open this report by any member ID, not just the main game's.
                if let Some(group) = component.filter(|group| group.members.len() > 1) {
                    let mut names = serde_json::Map::new();
                    for id in &group.members {
                        if id != &game_id {
                            names.insert(id.clone(), json!(identities.names_by_id.get(id)));
                        }
                    }
                    row["linkedNames"] = Value::Object(names);
                }
                row
            },
        )
        .collect::<Vec<_>>();
    Ok(Value::Array(result))
}

pub fn playtime_tracking_game_totals(connection: &Connection) -> Result<Value, String> {
    let identities = identity(connection)?;
    let mut statement = connection
        .prepare(
            "SELECT game_id, SUM(duration) FROM play_time
             WHERE game_id IS NOT NULL AND duration IS NOT NULL
             GROUP BY game_id ORDER BY game_id",
        )
        .map_err(|error| error.to_string())?;
    let rows = statement
        .query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, f64>(1)?))
        })
        .map_err(|error| error.to_string())?;
    let mut component_totals: BTreeMap<String, f64> = BTreeMap::new();
    for row in rows {
        let (game_id, total) = row.map_err(|error| error.to_string())?;
        let key = identities
            .component(&game_id)
            .map_or_else(|| game_id.clone(), |component| component.canonical_id.clone());
        *component_totals.entry(key).or_insert(0.0) += total;
    }
    let mut totals: BTreeMap<String, f64> = BTreeMap::new();
    for (canonical_id, total) in component_totals {
        if let Some(component) = identities.component(&canonical_id) {
            for member in &component.members {
                totals.insert(member.clone(), total);
            }
        } else {
            totals.insert(canonical_id, total);
        }
    }
    Ok(Value::Array(
        totals
            .into_iter()
            .map(|(game_id, total_time)| json!({ "gameId": game_id, "totalTime": total_time }))
            .collect(),
    ))
}

pub fn playtime_information(
    connection: &Connection,
    scope: &str,
    device_id: &str,
) -> Result<Value, String> {
    let scoped_device = scoped_device(scope, device_id)?;
    let identities = identity(connection)?;
    let hidden = hidden_games(connection, &identities)?;
    let device_filter = device_filter_sql("pt.device_id", 1, scoped_device);
    let query = format!(
        "WITH totals AS (
             SELECT game_id, SUM(duration) AS total_time, MAX(date_time) AS last_played
             FROM play_time pt
             WHERE 1 = 1{device_filter}
             GROUP BY game_id
         )
         SELECT gd.game_id, gd.name, COALESCE(totals.total_time, 0), totals.last_played
         FROM game_dict gd LEFT JOIN totals ON totals.game_id = gd.game_id"
    );
    let values = scoped_device
        .map(|device_id| SqlValue::Text(device_id.to_owned()))
        .into_iter()
        .collect::<Vec<_>>();
    let mut statement = connection
        .prepare(&query)
        .map_err(|error| error.to_string())?;
    let rows = statement
        .query_map(params_from_iter(values.iter()), |row| {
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
    let scoped_device = scoped_device(scope, device_id)?;
    let start_text = format_datetime(start);
    let end_text = format_datetime(end_exclusive);
    let identities = identity(connection)?;
    let hidden = hidden_games(connection, &identities)?;
    let device_filter = device_filter_sql("pt.device_id", 3, scoped_device);
    let last_filter = device_filter_sql("last.device_id", 3, scoped_device);
    let query = format!(
        "WITH period AS (
             SELECT game_id, SUM(duration) AS total_time FROM play_time pt
             WHERE pt.date_time >= ?1 AND pt.date_time < ?2{device_filter}
             GROUP BY game_id
         )
         SELECT period.game_id, COALESCE(gd.name, 'Unknown Game'), period.total_time,
                (SELECT MAX(last.date_time) FROM play_time last
                 WHERE last.game_id = period.game_id{last_filter})
         FROM period LEFT JOIN game_dict gd ON gd.game_id = period.game_id"
    );
    let mut values = vec![
        SqlValue::Text(start_text),
        SqlValue::Text(end_text),
    ];
    if let Some(device_id) = scoped_device {
        values.push(SqlValue::Text(device_id.to_owned()));
    }
    let mut statement = connection
        .prepare(&query)
        .map_err(|error| error.to_string())?;
    let rows = statement
        .query_map(
            params_from_iter(values.iter()),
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
    let today = Local::now().date_naive();
    let days_from_monday = i64::from(today.weekday().num_days_from_monday());
    let start_current_week = today
        .checked_sub_signed(Duration::days(days_from_monday))
        .and_then(|date| date.and_hms_opt(0, 0, 0))
        .ok_or_else(|| "statistics date is out of range".to_owned())?;
    let start = start_current_week
        .checked_sub_signed(Duration::weeks(1))
        .ok_or_else(|| "statistics date is out of range".to_owned())?;
    let end_exclusive = start_current_week
        .checked_add_signed(Duration::weeks(1))
        .ok_or_else(|| "statistics date is out of range".to_owned())?;
    period_information(connection, start, end_exclusive, scope, device_id)
}

pub fn all_time_summary(
    connection: &Connection,
    scope: &str,
    device_id: &str,
) -> Result<Value, String> {
    let scoped_device = scoped_device(scope, device_id)?;
    let device_filter = device_filter_sql("device_id", 1, scoped_device);
    let identities = identity(connection)?;
    let hidden = hidden_games(connection, &identities)?;
    let mut hidden_ids: Vec<String> = hidden.iter().cloned().collect();
    hidden_ids.sort();
    let hidden_filter = if hidden_ids.is_empty() {
        String::new()
    } else {
        format!(
            " AND game_id NOT IN ({})",
            in_clause(&hidden_ids, 1 + usize::from(scoped_device.is_some()))
        )
    };
    let mut values = scoped_device
        .map(|device_id| SqlValue::Text(device_id.to_owned()))
        .into_iter()
        .collect::<Vec<_>>();
    values.extend(hidden_ids.iter().cloned().map(SqlValue::Text));
    let active_days: i64 = connection
        .query_row(
            &format!(
                "SELECT COUNT(*) FROM (
                     SELECT 1 FROM play_time
                     WHERE migrated IS NULL AND date_time IS NOT NULL
                       AND length(date_time) >= 10{device_filter}{hidden_filter}
                     GROUP BY substr(date_time, 1, 10) HAVING SUM(duration) > 0
                 )"
            ),
            params_from_iter(values.iter()),
            |row| row.get(0),
        )
        .map_err(|error| error.to_string())?;
    let mut statement = connection
        .prepare(&format!(
            "SELECT game_id, MIN(date_time) FROM play_time
             WHERE migrated IS NULL AND date_time IS NOT NULL
               AND length(date_time) >= 10{device_filter}{hidden_filter} GROUP BY game_id"
        ))
        .map_err(|error| error.to_string())?;
    let rows = statement
        .query_map(params_from_iter(values.iter()), |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })
        .map_err(|error| error.to_string())?;
    let mut first_sessions = BTreeMap::new();
    for row in rows {
        let (game_id, date_time) = row.map_err(|error| error.to_string())?;
        let canonical_id = identities
            .component(&game_id)
            .map_or(game_id, |component| component.canonical_id.clone());
        first_sessions
            .entry(canonical_id)
            .and_modify(|first: &mut String| {
                if date_time < *first {
                    *first = date_time.clone();
                }
            })
            .or_insert(date_time);
    }
    Ok(json!({
        "active_days": active_days,
        "first_sessions": first_sessions,
    }))
}

#[allow(clippy::too_many_arguments)]
pub fn game_sessions(
    connection: &Connection,
    game_id: &str,
    start: Option<NaiveDate>,
    end: Option<NaiveDate>,
    scope: &str,
    device_id: &str,
    offset: u64,
    limit: u64,
    sort: &str,
) -> Result<Value, String> {
    let scoped_device = scoped_device(scope, device_id)?;
    if game_id.is_empty() {
        return Err("game_id must be a non-empty string".to_owned());
    }
    if limit == 0 || limit > 5_000 {
        return Err("limit must be between 1 and 5000".to_owned());
    }
    let order_by = match sort {
        "newest" | "" => "pt.date_time DESC, pt.rowid DESC",
        "oldest" => "pt.date_time ASC, pt.rowid ASC",
        "longest" => "pt.duration DESC, pt.date_time DESC, pt.rowid DESC",
        _ => return Err("sort must be 'newest', 'oldest', or 'longest'".to_owned()),
    };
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
    if let Some(device_id) = scoped_device {
        filters.push(format!("pt.device_id = ?{}", values.len() + 1));
        values.push(SqlValue::Text(device_id.to_owned()));
    }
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
        "SELECT pt.date_time, pt.duration, pt.migrated, {checksum}, pt.device_id, pt.session_id
         FROM play_time pt WHERE {filter}
         ORDER BY {order_by} LIMIT ?{} OFFSET ?{}",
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
            session.session_id = row.get(5)?;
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
        "total": total,
        "hasPrev": offset > 0,
        "hasNext": offset.saturating_add(sessions.len() as i64) < total,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use rusqlite::params;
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
        assert_eq!(overall[0]["linkedNames"], json!({"child": "Child"}));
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
            "EXPLAIN QUERY PLAN SELECT SUM(duration) FROM play_time WHERE date_time >= '2025-01-01' AND date_time < '2025-02-01' AND migrated IS NULL",
            "EXPLAIN QUERY PLAN SELECT game_id, SUM(duration) FROM play_time WHERE date_time >= '2025-01-01' AND date_time < '2025-02-01' GROUP BY game_id",
        ] {
            let plan: String = connection
                .prepare(query)
                .unwrap()
                .query_map([], |row| row.get::<_, String>(3))
                .unwrap()
                .map(Result::unwrap)
                .collect::<Vec<_>>()
                .join(" ");
            assert!(
                plan.contains("SEARCH play_time USING INDEX play_time_date_time_idx")
                    || plan.contains("SEARCH play_time USING INDEX play_time_device_game_date_time_idx"),
            );
            assert!(!plan.contains("SCAN play_time"), "{plan}");
        }
        let plan: String = connection
            .prepare("EXPLAIN QUERY PLAN SELECT pt.date_time FROM play_time pt WHERE pt.game_id = 'g' AND pt.date_time = (SELECT MAX(last.date_time) FROM play_time last WHERE last.game_id = pt.game_id AND last.device_id = ?1)")
            .unwrap()
            .query_map(params![""], |row| row.get::<_, String>(3))
            .unwrap()
            .map(Result::unwrap)
            .collect::<Vec<_>>()
            .join(" ");
        let device_plan: String = connection
            .prepare("EXPLAIN QUERY PLAN SELECT duration FROM play_time WHERE device_id = ?1")
            .unwrap()
            .query_map(params![""], |row| row.get::<_, String>(3))
            .unwrap()
            .map(Result::unwrap)
            .collect::<Vec<_>>()
            .join(" ");
        assert!(
            device_plan.contains("play_time_device_date_time_idx")
                || device_plan.contains("play_time_device_game_date_time_idx"),
            "{device_plan}"
        );
        assert!(plan.contains("play_time_game_id_date_time_idx"), "{plan}");
    }
    #[test]
    fn device_scoped_per_game_queries_use_device_game_date_index() {
        let connection = db();
        let queries = [
            "EXPLAIN QUERY PLAN SELECT pt.game_id FROM play_time pt WHERE pt.game_id IN ('g') AND pt.device_id = 'device-a' AND pt.date_time = (SELECT MAX(last.date_time) FROM play_time last WHERE last.game_id = pt.game_id AND last.device_id = 'device-a') AND pt.rowid = (SELECT MAX(tie.rowid) FROM play_time tie WHERE tie.game_id = pt.game_id AND tie.date_time = pt.date_time AND tie.device_id = 'device-a')",
            "EXPLAIN QUERY PLAN SELECT period.game_id, period.total_time, (SELECT MAX(last.date_time) FROM play_time last WHERE last.game_id = period.game_id AND last.device_id = 'device-a') FROM (SELECT game_id, SUM(duration) AS total_time FROM play_time pt WHERE pt.date_time >= '2025-01-01' AND pt.date_time < '2025-02-01' AND pt.device_id = 'device-a' GROUP BY game_id) period",
            "EXPLAIN QUERY PLAN SELECT date_time FROM play_time pt WHERE pt.device_id = 'device-a' AND pt.game_id IN ('g') ORDER BY pt.date_time DESC LIMIT 50",
            "EXPLAIN QUERY PLAN SELECT COUNT(*) FROM play_time pt WHERE pt.device_id = 'device-a' AND pt.game_id IN ('g')",
            "EXPLAIN QUERY PLAN SELECT EXISTS(SELECT 1 FROM play_time WHERE date_time < '2025-01-01' AND device_id = 'device-a' AND game_id IN ('g')), EXISTS(SELECT 1 FROM play_time WHERE date_time >= '2025-02-01' AND device_id = 'device-a' AND game_id IN ('g'))",
        ];
        for query in queries {
            let plan: String = connection
                .prepare(query)
                .unwrap()
                .query_map([], |row| row.get::<_, String>(3))
                .unwrap()
                .map(Result::unwrap)
                .collect::<Vec<_>>()
                .join(" ");
            assert!(
                plan.contains("play_time_device_game_date_time_idx"),
                "{query}: {plan}"
            );
        }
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
    fn daily_period_names_nearest_shown_days_skipping_hidden_and_corrections() {
        let connection = db();
        connection
            .execute_batch(
                "INSERT INTO game_dict VALUES ('g', 'Game'), ('h', 'Hidden');
             INSERT INTO game_tracking_status(game_id, status) VALUES ('h', 'hidden');
             INSERT INTO play_time(date_time, duration, game_id, device_id, migrated)
                 VALUES ('2025-01-01T10:00:00', 10, 'g', 'device-a', NULL),
                        ('2025-01-05T10:00:00', 10, 'h', 'device-a', NULL),
                        ('2025-01-06T10:00:00', 10, 'g', 'device-a', 'manual'),
                        ('2025-01-07T10:00:00', 0, 'g', 'device-a', NULL),
                        ('2025-01-08T23:00:00', 10, 'g', 'device-b', NULL),
                        ('2025-01-10T09:00:00', 10, 'g', 'device-a', NULL),
                        ('2025-01-20T10:00:00', 10, 'g', 'device-a', NULL);",
            )
            .unwrap();
        let day = NaiveDate::from_ymd_opt(2025, 1, 10).unwrap();
        let all = daily_statistics(&connection, day, day, None, "all", "device-a").unwrap();
        assert_eq!(all["prevDay"], "2025-01-08");
        assert_eq!(all["nextDay"], "2025-01-20");
        let device = daily_statistics(&connection, day, day, None, "device", "device-a").unwrap();
        assert_eq!(device["prevDay"], "2025-01-01");
        let last = NaiveDate::from_ymd_opt(2025, 1, 20).unwrap();
        let edge = daily_statistics(&connection, last, last, Some("g"), "device", "device-a").unwrap();
        assert_eq!(edge["prevDay"], "2025-01-10");
        assert_eq!(edge["nextDay"], Value::Null);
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
        let result = game_sessions(&connection, "g", None, None, "device", "a", 0, 1, "newest").unwrap();
        assert_eq!(result["sessions"].as_array().unwrap().len(), 1);
        assert_eq!(result["total"], 2);
        assert_eq!(result["hasNext"], true);
        assert_eq!(result["sessions"][0]["date"], "2025-01-02T10:00:00");
        assert_eq!(result["sessions"][0]["deviceId"], "a");

        let oldest = game_sessions(&connection, "g", None, None, "all", "a", 0, 10, "oldest").unwrap();
        assert_eq!(oldest["total"], 3);
        assert_eq!(oldest["sessions"][0]["date"], "2025-01-01T10:00:00");
        assert_eq!(oldest["sessions"][2]["date"], "2025-01-03T10:00:00");

        let longest = game_sessions(&connection, "g", None, None, "all", "a", 0, 10, "longest").unwrap();
        assert_eq!(longest["sessions"][0]["duration"], 30.0);
        assert_eq!(longest["sessions"][2]["duration"], 10.0);

        let daily = daily_statistics(
            &connection,
            NaiveDate::from_ymd_opt(2025, 1, 1).unwrap(),
            NaiveDate::from_ymd_opt(2025, 1, 3).unwrap(),
            Some("g"),
            "all",
            "a",
        )
        .unwrap();
        assert_eq!(daily["data"][0]["games"][0]["sessions"][0]["deviceId"], "a");
        assert_eq!(daily["data"][2]["games"][0]["sessions"][0]["deviceId"], "b");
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
        // (release: ~20/60/7 ms), and a month-to-date scan grows up to 31 days late in the month.
        // The query-plan tests guard index use; this guards gross regressions without CI flaking.
        let budget_ms: u128 = if cfg!(debug_assertions) { 5000 } else { 1000 };
        assert!(summary.as_millis() < budget_ms, "summary took {summary:?}");
        assert!(daily.as_millis() < budget_ms, "daily-month took {daily:?}");
        assert!(
            two_weeks.as_millis() < budget_ms,
            "two-week took {two_weeks:?}"
        );
        drop(connection);
        let _ = fs::remove_file(&path);
        let _ = fs::remove_file(path.with_extension("db-wal"));
        let _ = fs::remove_file(path.with_extension("db-shm"));
    }
    #[test]
    fn two_week_report_includes_both_complete_calendar_weeks() {
        let connection = db();
        connection
            .execute("INSERT INTO game_dict VALUES ('g', 'Game')", [])
            .unwrap();
        let today = Local::now().date_naive();
        let current_monday = today
            .checked_sub_days(Days::new(u64::from(
                today.weekday().num_days_from_monday(),
            )))
            .unwrap();
        let start = current_monday
            .checked_sub_days(Days::new(7))
            .unwrap()
            .and_hms_opt(0, 0, 0)
            .unwrap();
        let end_exclusive = current_monday
            .checked_add_days(Days::new(7))
            .unwrap()
            .and_hms_opt(0, 0, 0)
            .unwrap();
        let before = start.checked_sub_signed(Duration::seconds(1)).unwrap();
        let sunday = end_exclusive
            .checked_sub_signed(Duration::seconds(1))
            .unwrap();
        for (date_time, duration) in [(before, 1), (start, 10), (sunday, 20), (end_exclusive, 40)]
        {
            connection
                .execute(
                    "INSERT INTO play_time(date_time, duration, game_id, device_id)
                     VALUES (?1, ?2, 'g', 'device-a')",
                    params![format_datetime(date_time), duration],
                )
                .unwrap();
        }

        let result = statistics_for_last_two_weeks(&connection, "all", "device-a").unwrap();
        assert_eq!(result[0]["totalTime"], 30.0);
        assert_eq!(
            result[0]["lastPlayedDate"],
            format_datetime(end_exclusive)
        );
    }
    #[test]
    fn all_time_summary_is_aggregated_scoped_and_canonical() {
        let connection = db();
        assert_eq!(
            all_time_summary(&connection, "all", "device-a").unwrap(),
            json!({"active_days": 0, "first_sessions": {}})
        );
        connection
            .execute_batch(
                "INSERT INTO game_dict VALUES ('parent', 'Parent'), ('child', 'Child'), ('other', 'Other');
                 INSERT INTO game_association(parent_game_id, child_game_id) VALUES ('parent', 'child');
                 INSERT INTO play_time(date_time, duration, game_id, migrated, device_id)
                     VALUES ('2020-01-01T00:00:00', 1, 'parent', 'manual', 'device-a'),
                            ('2022-02-03T04:05:06', 1, 'parent', NULL, 'device-a'),
                            ('2022-02-03T09:00:00', 1, 'child', NULL, 'device-a'),
                            ('2021-01-02T12:00:00', 1, 'child', NULL, 'device-b'),
                            ('2024-04-05T06:07:08', 1, 'other', NULL, 'device-b'),
                            ('2025-01-01T00:00:00', -5, 'other', NULL, 'device-b');",
            )
            .unwrap();
        assert_eq!(
            all_time_summary(&connection, "device", "device-a").unwrap(),
            json!({
                "active_days": 1,
                "first_sessions": {"parent": "2022-02-03T04:05:06"}
            })
        );
        assert_eq!(
            all_time_summary(&connection, "all", "device-a").unwrap(),
            json!({
                "active_days": 3,
                "first_sessions": {
                    "parent": "2021-01-02T12:00:00",
                    "other": "2024-04-05T06:07:08"
                }
            })
        );
    }
    #[test]
    fn device_date_range_uses_composite_index_with_one_device() {
        let mut connection = db();
        let tx = connection.transaction().unwrap();
        {
            let mut insert = tx
                .prepare(
                    "INSERT INTO play_time(date_time, duration, game_id, device_id)
                     VALUES (?1, 1, 'g', 'device-a')",
                )
                .unwrap();
            let first_day = NaiveDate::from_ymd_opt(2024, 1, 1).unwrap();
            for index in 0..10_000 {
                let day = first_day.checked_add_days(Days::new(index % 730)).unwrap();
                insert
                    .execute([format!("{}T12:00:00", day.format("%Y-%m-%d"))])
                    .unwrap();
            }
        }
        tx.commit().unwrap();
        let plan: String = connection
            .prepare(
                "EXPLAIN QUERY PLAN SELECT SUM(duration) FROM play_time
                 WHERE date_time >= ?1 AND date_time < ?2 AND device_id = ?3",
            )
            .unwrap()
            .query_map(
                params!["2025-01-01", "2025-01-08", "device-a"],
                |row| row.get::<_, String>(3),
            )
            .unwrap()
            .map(Result::unwrap)
            .collect::<Vec<_>>()
            .join(" ");
        assert!(plan.contains("play_time_device_date_time_idx"), "{plan}");
        assert!(plan.contains("date_time>?"), "{plan}");
        assert!(plan.contains("date_time<?"), "{plan}");
    }
    #[test]
    fn all_time_summary_ignores_null_and_short_dates() {
        let connection = db();
        connection
            .execute_batch(
                "INSERT INTO game_dict VALUES ('null-date', 'Null date'), ('short-date', 'Short date');
                 INSERT INTO play_time(date_time, duration, game_id, device_id)
                     VALUES (NULL, 10, 'null-date', 'device-a'),
                            ('x', 10, 'short-date', 'device-a');",
            )
            .unwrap();
        assert_eq!(
            all_time_summary(&connection, "all", "device-a").unwrap(),
            json!({"active_days": 0, "first_sessions": {}})
        );
    }

    #[test]
    fn hidden_and_ignored_association_members_are_excluded_from_stats() {
        let connection = db();
        connection
            .execute_batch(
                "INSERT INTO game_dict VALUES
                     ('hidden-parent', 'Hidden parent'), ('hidden-child', 'Hidden child'),
                     ('ignored-parent', 'Ignored parent'), ('ignored-child', 'Ignored child'),
                     ('visible', 'Visible');
                 INSERT INTO game_association(parent_game_id, child_game_id)
                     VALUES ('hidden-parent', 'hidden-child'), ('ignored-parent', 'ignored-child');
                 INSERT INTO game_tracking_status(game_id, status)
                     VALUES ('hidden-child', 'hidden'), ('ignored-child', 'ignore');
                 INSERT INTO play_time(date_time, duration, game_id, device_id)
                     VALUES ('2025-01-01T10:00:00', 1, 'hidden-parent', 'device-a'),
                            ('2025-01-02T10:00:00', 1, 'hidden-child', 'device-a'),
                            ('2025-01-03T10:00:00', 1, 'ignored-parent', 'device-a'),
                            ('2025-01-04T10:00:00', 1, 'ignored-child', 'device-a'),
                            ('2025-01-05T10:00:00', 1, 'visible', 'device-a');",
            )
            .unwrap();
        let start = NaiveDate::from_ymd_opt(2025, 1, 1).unwrap();
        let end = NaiveDate::from_ymd_opt(2025, 1, 5).unwrap();
        let daily = daily_statistics(&connection, start, end, None, "all", "device-a").unwrap();
        for day in daily["data"].as_array().unwrap() {
            assert!(
                day["games"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .all(|game| game["game"]["id"] == "visible")
            );
        }
        assert_eq!(daily["data"][4]["games"][0]["game"]["id"], "visible");
        let overall = per_game_overall_statistics(&connection, "all", "device-a").unwrap();
        assert_eq!(overall.as_array().unwrap().len(), 1);
        assert_eq!(overall[0]["game"]["id"], "visible");
        assert_eq!(overall[0]["totalTime"], 1.0);
        assert_eq!(overall[0]["totalSessions"], 1);
        assert_eq!(overall[0]["lastSession"]["date"], "2025-01-05T10:00:00");
        assert_eq!(
            playtime_information(&connection, "all", "device-a").unwrap()[0]["game"]["id"],
            "visible"
        );
        let period = period_information(
            &connection,
            start.and_hms_opt(0, 0, 0).unwrap(),
            end.succ_opt().unwrap().and_hms_opt(0, 0, 0).unwrap(),
            "all",
            "device-a",
        )
        .unwrap();
        assert_eq!(period.as_array().unwrap().len(), 1);
        assert_eq!(period[0]["game"]["id"], "visible");
        assert_eq!(
            all_time_summary(&connection, "all", "device-a").unwrap(),
            json!({
                "active_days": 1,
                "first_sessions": {"visible": "2025-01-05T10:00:00"}
            })
        );
        assert_eq!(
            all_time_summary(&connection, "device", "device-a").unwrap(),
            json!({
                "active_days": 1,
                "first_sessions": {"visible": "2025-01-05T10:00:00"}
            })
        );
    }
    #[test]
    fn tracking_game_totals_include_hidden_ignored_and_linked_members() {
        let connection = db();
        connection
            .execute_batch(
                "INSERT INTO game_dict VALUES
                     ('hidden', 'Hidden'), ('ignored', 'Ignored'),
                     ('linked-parent', 'Linked parent'), ('linked-child', 'Linked child'),
                     ('unplayed', 'Unplayed');
                 INSERT INTO game_association(parent_game_id, child_game_id)
                     VALUES ('linked-parent', 'linked-child');
                 INSERT INTO game_tracking_status(game_id, status)
                     VALUES ('hidden', 'hidden'), ('ignored', 'ignore');
                 INSERT INTO play_time(date_time, duration, game_id, device_id)
                     VALUES ('2025-01-01T10:00:00', 5, 'hidden', 'device-a'),
                            ('2025-01-01T11:00:00', 7, 'ignored', 'device-a'),
                            ('2025-01-02T10:00:00', 20, 'linked-child', 'device-a'),
                            ('2025-01-02T11:00:00', 14, 'linked-child', 'device-b');",
            )
            .unwrap();
        let totals = playtime_tracking_game_totals(&connection).unwrap();
        let totals: BTreeMap<String, f64> = totals
            .as_array()
            .unwrap()
            .iter()
            .map(|entry| {
                (
                    entry["gameId"].as_str().unwrap().to_owned(),
                    entry["totalTime"].as_f64().unwrap(),
                )
            })
            .collect();
        assert_eq!(
            totals,
            BTreeMap::from([
                ("hidden".to_owned(), 5.0),
                ("ignored".to_owned(), 7.0),
                ("linked-parent".to_owned(), 34.0),
                ("linked-child".to_owned(), 34.0),
            ])
        );
    }
    #[test]
    fn all_time_rows_uses_a_single_device_scan_and_indexed_latest_lookup() {
        let connection = db();
        let query = format!(
            "EXPLAIN QUERY PLAN {}",
            all_time_rows_query(Some("device-a"))
        );
        let plan: String = connection
            .prepare(&query)
            .unwrap()
            .query_map(params!["device-a"], |row| row.get::<_, String>(3))
            .unwrap()
            .map(Result::unwrap)
            .collect::<Vec<_>>()
            .join(" ");
        assert_eq!(
            plan.matches("SEARCH pt USING INDEX play_time_device_date_time_idx (device_id=?)")
                .count()
                + plan.matches("SEARCH pt USING INDEX play_time_device_game_date_time_idx (device_id=?)")
                    .count(),
            1,
            "{plan}"
        );
        assert!(
            plan.contains("SEARCH last USING INDEX play_time_device_date_time_idx (device_id=? AND date_time=?)")
                || plan.contains("SEARCH last USING COVERING INDEX play_time_device_game_date_time_idx (device_id=? AND game_id=? AND date_time=?)"),
            "{plan}"
        );
        assert!(!plan.contains("SCAN last"), "{plan}");
    }
}
