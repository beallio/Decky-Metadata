use super::identity;
use ring::digest::{SHA256, digest};
use rusqlite::{Connection, params, params_from_iter};
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};

const MAX_COMPONENT_MEMBERS: usize = 100;
const MAX_GAME_ID_LENGTH: usize = 255;
const MAX_GAME_NAME_LENGTH: usize = 1024;

/// Link edits sync as last-writer-wins registers, so every write carries a unix-ms timestamp.
fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(1, |elapsed| elapsed.as_millis() as i64)
        .max(1)
}

/// Records that each child linked under or as one of `member_ids` lost its parent at `now`.
fn tombstone_member_edges(
    connection: &Connection,
    member_ids: &[String],
    now: i64,
) -> rusqlite::Result<usize> {
    let placeholders = (1..=member_ids.len())
        .map(|index| format!("?{index}"))
        .collect::<Vec<_>>()
        .join(", ");
    connection.execute(
        &format!(
            "INSERT INTO game_association_tombstone(child_game_id, deleted_at)
             SELECT child_game_id, {now} FROM game_association
             WHERE parent_game_id IN ({placeholders}) OR child_game_id IN ({placeholders})
             ON CONFLICT(child_game_id) DO UPDATE SET deleted_at = excluded.deleted_at"
        ),
        params_from_iter(member_ids.iter()),
    )?;
    connection.execute(
        &format!(
            "DELETE FROM game_association WHERE parent_game_id IN ({placeholders}) OR child_game_id IN ({placeholders})"
        ),
        params_from_iter(member_ids.iter()),
    )
}

fn insert_edge(connection: &Connection, parent: &str, child: &str, now: i64) -> rusqlite::Result<()> {
    connection.execute(
        "INSERT INTO game_association(parent_game_id, child_game_id, updated_at) VALUES (?1, ?2, ?3)",
        params![parent, child, now],
    )?;
    connection.execute(
        "DELETE FROM game_association_tombstone WHERE child_game_id = ?1",
        [child],
    )?;
    Ok(())
}

fn clear_optout(connection: &Connection, game_id: &str, now: i64) -> rusqlite::Result<usize> {
    connection.execute(
        "UPDATE game_external_id_optout SET opted_out = 0, updated_at = ?2
         WHERE game_id = ?1 AND opted_out = 1",
        params![game_id, now],
    )
}

fn set_optout(connection: &Connection, game_id: &str, now: i64) -> rusqlite::Result<usize> {
    connection.execute(
        "INSERT INTO game_external_id_optout(game_id, updated_at, opted_out) VALUES (?1, ?2, 1)
         ON CONFLICT(game_id) DO UPDATE SET updated_at = excluded.updated_at, opted_out = 1",
        params![game_id, now],
    )
}

#[derive(Debug)]
struct AssociationError {
    code: &'static str,
    message: String,
}

impl AssociationError {
    fn value(self) -> Value {
        json!({"success": false, "error": {"code": self.code, "message": self.message}})
    }
}

struct Snapshot {
    anchor_game_id: String,
    expected_parent_game_id: Option<String>,
    existing_members: Vec<Value>,
    fingerprint: String,
    status: &'static str,
    aliases: Vec<String>,
    member_ids: Vec<String>,
}

fn bounded_id<'a>(value: &'a Value, field: &str) -> Result<&'a str, AssociationError> {
    value
        .as_str()
        .filter(|value| !value.is_empty() && value.chars().count() <= MAX_GAME_ID_LENGTH)
        .ok_or_else(|| AssociationError {
            code: "INVALID_REQUEST",
            message: format!("{field} must be a non-empty string"),
        })
}

fn snapshot(connection: &Connection, anchor: &str) -> Result<Snapshot, AssociationError> {
    let identities = identity::load(connection).map_err(|error| AssociationError {
        code: "ASSOCIATION_UPDATE_FAILED",
        message: error,
    })?;
    snapshot_with_identities(connection, anchor, &identities)
}

fn snapshot_with_identities(
    connection: &Connection,
    anchor: &str,
    identities: &identity::GameIdentityMap,
) -> Result<Snapshot, AssociationError> {
    if anchor.is_empty() || anchor.chars().count() > MAX_GAME_ID_LENGTH {
        return Err(AssociationError {
            code: "INVALID_REQUEST",
            message: "anchor_game_id must be a non-empty string".to_owned(),
        });
    }
    let component = identities
        .component(anchor)
        .ok_or_else(|| AssociationError {
            code: "ANCHOR_NOT_FOUND",
            message: "The association component anchor no longer exists.".to_owned(),
        })?;
    let member_ids = component.members.clone();
    if member_ids.len() > MAX_COMPONENT_MEMBERS {
        return Err(AssociationError {
            code: "INVALID_REQUEST",
            message: "The association component exceeds the maximum size.".to_owned(),
        });
    }
    let placeholders = (1..=member_ids.len())
        .map(|index| format!("?{index}"))
        .collect::<Vec<_>>()
        .join(", ");
    let mut statement = connection
        .prepare(&format!(
            "SELECT game_id, name FROM game_dict WHERE game_id IN ({placeholders})"
        ))
        .map_err(|error| AssociationError {
            code: "ASSOCIATION_UPDATE_FAILED",
            message: error.to_string(),
        })?;
    let names = statement
        .query_map(params_from_iter(member_ids.iter()), |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, Option<String>>(1)?))
        })
        .map_err(|error| AssociationError {
            code: "ASSOCIATION_UPDATE_FAILED",
            message: error.to_string(),
        })?
        .map(|row| row.map_err(|error| error.to_string()))
        .collect::<Result<BTreeMap<_, _>, _>>()
        .map_err(|error| AssociationError {
            code: "ASSOCIATION_UPDATE_FAILED",
            message: error,
        })?;
    let existing_members = member_ids
        .iter()
        .map(|game_id| {
            json!({
                "gameId": game_id,
                "gameName": names
                    .get(game_id)
                    .and_then(Option::as_deref)
                    .filter(|name| !name.is_empty())
                    .unwrap_or("Unknown Game")
            })
        })
        .collect();
    Ok(Snapshot {
        anchor_game_id: anchor.to_owned(),
        expected_parent_game_id: (component.status == "confirmed")
            .then(|| component.canonical_id.clone()),
        existing_members,
        fingerprint: fingerprint(&member_ids),
        status: component.status,
        aliases: component.aliases.clone(),
        member_ids,
    })
}

fn fingerprint(member_ids: &[String]) -> String {
    let encoded = member_ids.join("\u{1f}");
    digest(&SHA256, encoded.as_bytes())
        .as_ref()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

fn snapshot_value(snapshot: Snapshot) -> Value {
    json!({
        "anchorGameId": snapshot.anchor_game_id,
        "expectedParentGameId": snapshot.expected_parent_game_id,
        "existingMembers": snapshot.existing_members,
        "fingerprint": snapshot.fingerprint,
        "status": snapshot.status,
        "aliases": snapshot.aliases,
    })
}

pub fn all(connection: &Connection) -> Result<Value, String> {
    let mut statement = connection
        .prepare(
            "SELECT ga.parent_game_id, pd.name, ga.child_game_id, cd.name, ga.created_at
             FROM game_association ga
             LEFT JOIN game_dict pd ON pd.game_id = ga.parent_game_id
             LEFT JOIN game_dict cd ON cd.game_id = ga.child_game_id
             ORDER BY pd.name, cd.name",
        )
        .map_err(|error| error.to_string())?;
    let rows = statement
        .query_map([], |row| {
            Ok(json!({
                "parentGameId": row.get::<_, String>(0)?,
                "parentGameName": row.get::<_, Option<String>>(1)?.filter(|name| !name.is_empty()).unwrap_or_else(|| "[Unknown]".to_owned()),
                "childGameId": row.get::<_, String>(2)?,
                "childGameName": row.get::<_, Option<String>>(3)?.filter(|name| !name.is_empty()).unwrap_or_else(|| "[Unknown]".to_owned()),
                "createdAt": row.get::<_, Option<String>>(4)?,
            }))
        })
        .map_err(|error| error.to_string())?;
    rows.map(|row| row.map_err(|error| error.to_string()))
        .collect::<Result<Vec<_>, _>>()
        .map(Value::Array)
}

pub fn candidates(connection: &Connection) -> Result<Value, String> {
    let mut statement = connection
        .prepare(
            "WITH candidate_ids AS (
                 SELECT game_id FROM game_dict
                 UNION SELECT parent_game_id FROM game_association
                 UNION SELECT child_game_id FROM game_association
             ),
             totals AS (
                 SELECT game_id, SUM(duration) AS duration,
                        group_concat(DISTINCT NULLIF(device_id, '')) AS devices
                 FROM play_time GROUP BY game_id
             )
             SELECT candidate_ids.game_id,
                    COALESCE(NULLIF(gd.name, ''), 'Unknown Game'),
                    COALESCE(totals.duration, 0),
                    totals.devices
             FROM candidate_ids
             LEFT JOIN game_dict gd ON gd.game_id = candidate_ids.game_id
             LEFT JOIN totals ON totals.game_id = candidate_ids.game_id
             ORDER BY candidate_ids.game_id",
        )
        .map_err(|error| error.to_string())?;
    let rows = statement
        .query_map([], |row| {
            // Which synced devices recorded the game, so same-named copies can be told apart.
            let joined = row.get::<_, Option<String>>(3)?.unwrap_or_default();
            let mut devices: Vec<&str> = joined.split(',').filter(|device| !device.is_empty()).collect();
            devices.sort_unstable();
            Ok(json!({
                "game": {"id": row.get::<_, String>(0)?, "name": row.get::<_, String>(1)?},
                "duration": row.get::<_, f64>(2)?,
                "devices": devices,
            }))
        })
        .map_err(|error| error.to_string())?;
    rows.map(|row| row.map_err(|error| error.to_string()))
        .collect::<Result<Vec<_>, _>>()
        .map(Value::Array)
}

pub fn create(connection: &Connection, payload: &Value) -> Result<Value, String> {
    let (Some(parent), Some(child)) = (
        payload.get("parent_game_id").and_then(Value::as_str),
        payload.get("child_game_id").and_then(Value::as_str),
    ) else {
        return Ok(AssociationError {
            code: "MISSING_PARAMS",
            message: "parent_game_id and child_game_id are required".to_owned(),
        }
        .value());
    };
    if parent.is_empty() || child.is_empty() {
        return Ok(AssociationError {
            code: "MISSING_PARAMS",
            message: "parent_game_id and child_game_id are required".to_owned(),
        }
        .value());
    }
    if parent == child {
        return Ok(AssociationError {
            code: "SELF_ASSOCIATION",
            message: "Cannot associate a game with itself.".to_owned(),
        }
        .value());
    }
    for (game_id, code, role) in [
        (parent, "PARENT_NOT_FOUND", "Parent"),
        (child, "CHILD_NOT_FOUND", "Child"),
    ] {
        let exists: bool = connection
            .query_row(
                "SELECT EXISTS(
                    SELECT 1 FROM game_dict gd
                    WHERE gd.game_id = ?1 AND EXISTS(
                        SELECT 1 FROM play_time pt WHERE pt.game_id = gd.game_id
                    )
                )",
                [game_id],
                |row| row.get(0),
            )
            .map_err(|error| error.to_string())?;
        if !exists {
            return Ok(AssociationError {
                code,
                message: format!("{role} game '{game_id}' does not exist."),
            }
            .value());
        }
    }
    let is_child = |game_id: &str| -> Result<bool, String> {
        connection
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM game_association WHERE child_game_id = ?1)",
                [game_id],
                |row| row.get(0),
            )
            .map_err(|error| error.to_string())
    };
    let is_parent = |game_id: &str| -> Result<bool, String> {
        connection
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM game_association WHERE parent_game_id = ?1)",
                [game_id],
                |row| row.get(0),
            )
            .map_err(|error| error.to_string())
    };
    if is_child(child)? {
        return Ok(AssociationError {
            code: "ALREADY_CHILD",
            message: format!("Game '{child}' is already associated with another parent."),
        }
        .value());
    }
    if is_parent(child)? {
        return Ok(AssociationError {
            code: "IS_PARENT",
            message: format!("Game '{child}' has children and cannot become a child itself."),
        }
        .value());
    }
    if is_child(parent)? {
        return Ok(AssociationError {
            code: "PARENT_IS_CHILD",
            message: format!("Game '{parent}' is a child of another game and cannot be a parent."),
        }
        .value());
    }
    let now = now_ms();
    insert_edge(connection, parent, child, now).map_err(|error| error.to_string())?;
    let _ = clear_optout(connection, parent, now);
    let _ = clear_optout(connection, child, now);
    Ok(json!({"success": true}))
}

pub fn get_component(connection: &Connection, value: &Value) -> Result<Value, String> {
    let anchor = match bounded_id(value, "anchor_game_id") {
        Ok(anchor) => anchor,
        Err(error) => return Ok(error.value()),
    };
    match snapshot(connection, anchor) {
        Ok(snapshot) => Ok(json!({"success": true, "data": snapshot_value(snapshot)})),
        Err(error) => Ok(error.value()),
    }
}

#[derive(Clone)]
struct SelectedMember {
    game_id: String,
    game_name: String,
}

fn request_string<'a>(value: &'a Value, field: &str, max_len: usize) -> Result<&'a str, ()> {
    value
        .get(field)
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty() && value.chars().count() <= max_len)
        .ok_or(())
}

pub fn confirm_component(connection: &Connection, value: &Value) -> Result<Value, String> {
    let invalid = || {
        AssociationError {
            code: "INVALID_REQUEST",
            message: "Invalid association component confirmation request.".to_owned(),
        }
        .value()
    };
    let update_failed = || {
        AssociationError {
            code: "ASSOCIATION_UPDATE_FAILED",
            message: "The association component could not be confirmed.".to_owned(),
        }
        .value()
    };
    let Some(object) = value.as_object() else {
        return Ok(invalid());
    };
    let (Ok(anchor), Ok(proposed_parent), Ok(proposed_parent_name), Ok(expected_fingerprint)) = (
        request_string(value, "anchor_game_id", MAX_GAME_ID_LENGTH),
        request_string(value, "proposed_parent_game_id", MAX_GAME_ID_LENGTH),
        request_string(value, "proposed_parent_game_name", MAX_GAME_NAME_LENGTH),
        request_string(value, "expected_fingerprint", 128),
    ) else {
        return Ok(invalid());
    };
    let expected_parent = match object.get("expected_parent_game_id") {
        None | Some(Value::Null) => None,
        Some(Value::String(parent))
            if !parent.is_empty() && parent.chars().count() <= MAX_GAME_ID_LENGTH =>
        {
            Some(parent.as_str())
        }
        _ => return Ok(invalid()),
    };
    let Some(selected_values) = object
        .get("selected_members")
        .and_then(Value::as_array)
        .filter(|members| !members.is_empty() && members.len() <= MAX_COMPONENT_MEMBERS)
    else {
        return Ok(invalid());
    };
    let mut selected_by_id = BTreeMap::new();
    for member in selected_values {
        let (Ok(game_id), Ok(game_name)) = (
            request_string(member, "game_id", MAX_GAME_ID_LENGTH),
            request_string(member, "game_name", MAX_GAME_NAME_LENGTH),
        ) else {
            return Ok(invalid());
        };
        if selected_by_id
            .insert(
                game_id.to_owned(),
                SelectedMember {
                    game_id: game_id.to_owned(),
                    game_name: game_name.to_owned(),
                },
            )
            .is_some()
        {
            return Ok(invalid());
        }
    }

    let tx = match connection.unchecked_transaction() {
        Ok(tx) => tx,
        Err(_) => return Ok(update_failed()),
    };
    let identities = match identity::load(&tx) {
        Ok(identities) => identities,
        Err(_) => {
            tx.rollback().map_err(|error| error.to_string())?;
            return Ok(update_failed());
        }
    };
    let current = match snapshot_with_identities(&tx, anchor, &identities) {
        Ok(current) => current,
        Err(error) => {
            tx.rollback().map_err(|rollback| rollback.to_string())?;
            return Ok(error.value());
        }
    };
    if expected_fingerprint != current.fingerprint
        || expected_parent != current.expected_parent_game_id.as_deref()
    {
        tx.rollback().map_err(|error| error.to_string())?;
        return Ok(AssociationError {
            code: "STALE_COMPONENT",
            message: if expected_fingerprint != current.fingerprint {
                "The association component changed before it was confirmed.".to_owned()
            } else {
                "The association component parent changed before confirmation.".to_owned()
            },
        }
        .value());
    }
    let existing: BTreeSet<_> = current.member_ids.iter().cloned().collect();
    let selected: BTreeSet<_> = selected_by_id.keys().cloned().collect();
    if selected.is_empty() {
        tx.rollback().map_err(|error| error.to_string())?;
        return Ok(invalid());
    }
    if !existing.is_subset(&selected) {
        tx.rollback().map_err(|error| error.to_string())?;
        return Ok(AssociationError {
            code: if current.status == "conflict" {
                "COMPONENT_CONFLICT"
            } else {
                "INCOMPLETE_MEMBER_SELECTION"
            },
            message: if current.status == "conflict" {
                "Conflicted components require confirmation of every member.".to_owned()
            } else {
                "Confirmation must include every component member.".to_owned()
            },
        }
        .value());
    }
    let new_ids: Vec<_> = selected.difference(&existing).cloned().collect();
    if new_ids.iter().any(|game_id| {
        identities
            .component(game_id)
            .is_some_and(|component| component.members.len() > 1)
    }) {
        tx.rollback().map_err(|error| error.to_string())?;
        return Ok(AssociationError {
            code: "UNEXPECTED_MEMBER",
            message: "Selected additions must not already belong to another identity component."
                .to_owned(),
        }
        .value());
    }
    let Some(parent) = selected_by_id.get(proposed_parent) else {
        tx.rollback().map_err(|error| error.to_string())?;
        return Ok(AssociationError {
            code: "PARENT_NOT_MEMBER",
            message: "The proposed parent must be a selected component member.".to_owned(),
        }
        .value());
    };
    if parent.game_name != proposed_parent_name {
        tx.rollback().map_err(|error| error.to_string())?;
        return Ok(AssociationError {
            code: "INVALID_SELECTION",
            message: "The proposed parent name must match the selected member.".to_owned(),
        }
        .value());
    }

    for member in selected_by_id.values() {
        if tx
            .execute(
                "INSERT INTO game_dict(game_id, name) VALUES (?1, ?2)
                 ON CONFLICT(game_id) DO UPDATE SET name = excluded.name
                 WHERE game_dict.name IS NOT excluded.name",
                params![member.game_id, member.game_name],
            )
            .is_err()
        {
            tx.rollback().map_err(|error| error.to_string())?;
            return Ok(update_failed());
        }
    }
    let now = now_ms();
    if tombstone_member_edges(&tx, &current.member_ids, now).is_err() {
        tx.rollback().map_err(|error| error.to_string())?;
        return Ok(update_failed());
    }
    for child in selected_by_id
        .keys()
        .filter(|game_id| game_id.as_str() != proposed_parent)
    {
        if insert_edge(&tx, proposed_parent, child, now).is_err() {
            tx.rollback().map_err(|error| error.to_string())?;
            return Ok(update_failed());
        }
    }
    for member_id in selected_by_id.keys() {
        let _ = clear_optout(&tx, member_id, now);
    }
    let member_ids = selected_by_id.keys().cloned().collect::<Vec<_>>();
    let aliases = member_ids
        .iter()
        .filter(|game_id| game_id.as_str() != proposed_parent)
        .cloned()
        .collect::<Vec<_>>();
    let existing_members = selected_by_id
        .values()
        .map(|member| json!({"gameId": member.game_id, "gameName": member.game_name}))
        .collect::<Vec<_>>();
    let selected_members = selected_by_id
        .values()
        .map(|member| json!({"gameId": member.game_id, "gameName": member.game_name}))
        .collect::<Vec<_>>();
    let fingerprint = fingerprint(&member_ids);
    if tx.commit().is_err() {
        return Ok(update_failed());
    }
    Ok(json!({
        "success": true,
        "data": {
            "anchorGameId": anchor,
            "proposedParent": {"gameId": proposed_parent, "gameName": proposed_parent_name},
            "expectedParentGameId": proposed_parent,
            "existingMembers": existing_members,
            "fingerprint": fingerprint,
            "selectedMembers": selected_members,
            "confirmedParent": {"gameId": proposed_parent, "gameName": proposed_parent_name},
            "status": "confirmed",
            "aliases": aliases,
        }
    }))
}

pub fn detach_member(connection: &Connection, value: &Value) -> Result<Value, String> {
    let child = match bounded_id(value, "child_game_id") {
        Ok(child) => child,
        Err(error) => return Ok(error.value()),
    };
    let tx = connection
        .unchecked_transaction()
        .map_err(|error| error.to_string())?;
    let current = match snapshot(&tx, child) {
        Ok(current) => current,
        Err(error) => {
            tx.rollback().map_err(|rollback| rollback.to_string())?;
            return Ok(error.value());
        }
    };
    let is_parent: bool = tx
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM game_association WHERE parent_game_id = ?1)",
            [child],
            |row| row.get(0),
        )
        .map_err(|error| error.to_string())?;
    if is_parent {
        tx.rollback().map_err(|error| error.to_string())?;
        return Ok(AssociationError {
            code: "PARENT_REQUIRES_CONFIRMATION",
            message:
                "Removing a parent requires a replacement confirmation or explicit dissolution."
                    .to_owned(),
        }
        .value());
    }
    let now = now_ms();
    let removed = tx
        .execute(
            "DELETE FROM game_association WHERE child_game_id = ?1",
            [child],
        )
        .map_err(|error| error.to_string())?;
    if removed > 0 {
        tx.execute(
            "INSERT INTO game_association_tombstone(child_game_id, deleted_at) VALUES (?1, ?2)
             ON CONFLICT(child_game_id) DO UPDATE SET deleted_at = excluded.deleted_at",
            params![child, now],
        )
        .map_err(|error| error.to_string())?;
    }
    let has_external_link: bool = current.member_ids.len() > 1
        && tx
            .query_row(
                "SELECT EXISTS(
                    SELECT 1 FROM game_external_id
                    WHERE game_id = ?1 OR (namespace = 'steam' AND external_id = ?1)
                )",
                [child],
                |row| row.get(0),
            )
            .unwrap_or(false);
    if has_external_link {
        set_optout(&tx, child, now).map_err(|error| error.to_string())?;
    }
    if removed == 0 && !has_external_link {
        tx.rollback().map_err(|error| error.to_string())?;
        return Ok(AssociationError {
            code: "NOT_A_CHILD",
            message: format!("Game '{child}' is not associated with any parent."),
        }
        .value());
    }
    tx.commit().map_err(|error| error.to_string())?;
    Ok(json!({"success": true}))
}

pub fn dissolve_component(connection: &Connection, value: &Value) -> Result<Value, String> {
    let anchor = match bounded_id(value, "anchor_game_id") {
        Ok(anchor) => anchor,
        Err(error) => return Ok(error.value()),
    };
    let tx = connection
        .unchecked_transaction()
        .map_err(|error| error.to_string())?;
    let current = match snapshot(&tx, anchor) {
        Ok(current) => current,
        Err(error) => {
            tx.rollback().map_err(|rollback| rollback.to_string())?;
            return Ok(error.value());
        }
    };
    let placeholders = (1..=current.member_ids.len())
        .map(|index| format!("?{index}"))
        .collect::<Vec<_>>()
        .join(", ");
    let now = now_ms();
    let removed = tombstone_member_edges(&tx, &current.member_ids, now)
        .map_err(|error| error.to_string())?;
    let mut opted_out = 0usize;
    if current.member_ids.len() > 1 {
        let has_external: bool = tx
            .query_row(
                &format!(
                    "SELECT EXISTS(
                        SELECT 1 FROM game_external_id
                        WHERE game_id IN ({placeholders})
                           OR (namespace = 'steam' AND external_id IN ({placeholders}))
                    )"
                ),
                params_from_iter(current.member_ids.iter()),
                |row| row.get(0),
            )
            .unwrap_or(false);
        if has_external {
            for member_id in &current.member_ids {
                opted_out += set_optout(&tx, member_id, now).map_err(|error| error.to_string())?;
            }
        }
    }
    if removed == 0 && opted_out == 0 {
        tx.rollback().map_err(|error| error.to_string())?;
        return Ok(AssociationError {
            code: "NOT_ASSOCIATED",
            message: "The association component has no explicit edges to dissolve.".to_owned(),
        }
        .value());
    }
    tx.commit().map_err(|error| error.to_string())?;
    Ok(json!({"success": true}))
}


#[cfg(test)]
mod tests {
    use super::*;

    fn db() -> Connection {
        let connection = Connection::open_in_memory().unwrap();
        super::super::migrate(&connection, "device").unwrap();
        connection
    }

    #[test]
    fn link_edits_record_sync_timestamps_and_tombstones() {
        let connection = db();
        connection
            .execute_batch(
                "INSERT INTO game_dict VALUES ('p', 'P'), ('c', 'C');
                 INSERT INTO play_time(date_time, duration, game_id, session_id, device_id) VALUES
                   ('2026-01-01T00:00:00', 60, 'p', 's1', 'device'),
                   ('2026-01-01T01:00:00', 60, 'c', 's2', 'device');",
            )
            .unwrap();
        let tombstone = |connection: &Connection| -> Option<i64> {
            connection
                .query_row(
                    "SELECT deleted_at FROM game_association_tombstone WHERE child_game_id = 'c'",
                    [],
                    |row| row.get(0),
                )
                .ok()
        };
        assert_eq!(candidates(&connection).unwrap()[0]["devices"], json!(["device"]));
        let link = json!({"parent_game_id": "p", "child_game_id": "c"});
        assert_eq!(create(&connection, &link).unwrap()["success"], true);
        let linked_at: i64 = connection
            .query_row("SELECT updated_at FROM game_association WHERE child_game_id = 'c'", [], |row| row.get(0))
            .unwrap();
        assert!(linked_at > 0);
        assert_eq!(detach_member(&connection, &json!("c")).unwrap()["success"], true);
        assert!(tombstone(&connection).is_some_and(|deleted_at| deleted_at >= linked_at));
        assert_eq!(create(&connection, &link).unwrap()["success"], true);
        assert_eq!(tombstone(&connection), None);
        assert_eq!(dissolve_component(&connection, &json!("p")).unwrap()["success"], true);
        assert!(tombstone(&connection).is_some());
    }

    #[test]
    fn confirmation_replaces_checksum_edges_atomically_and_is_idempotent() {
        let connection = db();
        connection
            .execute_batch(
                "INSERT INTO game_dict VALUES ('a', 'A'), ('b', 'B'), ('c', 'C');
             INSERT INTO game_file_checksum(game_id, checksum, algorithm, chunk_size)
                 VALUES ('a', 'same', 'SHA256', 1), ('b', 'same', 'SHA256', 1);",
            )
            .unwrap();
        let before = get_component(&connection, &json!("a")).unwrap();
        let fingerprint = before["data"]["fingerprint"].as_str().unwrap();
        assert_eq!(before["data"]["existingMembers"][0]["gameId"], "a");
        assert_eq!(before["data"]["existingMembers"][0]["gameName"], "A");
        let request = json!({
            "anchor_game_id":"a", "proposed_parent_game_id":"b", "proposed_parent_game_name":"B",
            "expected_parent_game_id":null, "expected_fingerprint":fingerprint,
            "selected_members":[{"game_id":"a","game_name":"A"},{"game_id":"b","game_name":"B"}]
        });
        let first = confirm_component(&connection, &request).unwrap();
        assert_eq!(first["success"], true);
        assert_eq!(first["data"]["confirmedParent"]["gameId"], "b");
        assert_eq!(first["data"]["existingMembers"][0]["gameId"], "a");
        assert_eq!(first["data"]["selectedMembers"][0]["gameName"], "A");
        let again = confirm_component(&connection, &json!({
            "anchor_game_id":"a", "proposed_parent_game_id":"b", "proposed_parent_game_name":"B",
            "expected_parent_game_id":"b", "expected_fingerprint":fingerprint,
            "selected_members":[{"game_id":"a","game_name":"A"},{"game_id":"b","game_name":"B"}]
        })).unwrap();
        assert_eq!(again["success"], true);
        assert_eq!(
            connection
                .query_row("SELECT COUNT(*) FROM game_association", [], |row| row
                    .get::<_, i64>(0))
                .unwrap(),
            1
        );
    }

    #[test]
    fn confirmation_can_add_a_new_zero_time_parent_to_the_component() {
        let connection = db();
        connection
            .execute_batch(
                "INSERT INTO game_dict VALUES ('a', 'A'), ('b', 'B');
             INSERT INTO game_file_checksum(game_id, checksum, algorithm, chunk_size)
                 VALUES ('a', 'shared', 'SHA256', 1), ('b', 'shared', 'SHA256', 1);",
            )
            .unwrap();
        let snapshot = get_component(&connection, &json!("a")).unwrap();
        let confirmed = confirm_component(
            &connection,
            &json!({
                "anchor_game_id":"a",
                "proposed_parent_game_id":"new-parent",
                "proposed_parent_game_name":"New Parent",
                "expected_parent_game_id":null,
                "expected_fingerprint":snapshot["data"]["fingerprint"],
                "selected_members":[
                    {"game_id":"a","game_name":"A"},
                    {"game_id":"b","game_name":"B"},
                    {"game_id":"new-parent","game_name":"New Parent"}
                ]
            }),
        )
        .unwrap();
        assert_eq!(confirmed["success"], true);
        assert_eq!(confirmed["data"]["confirmedParent"]["gameId"], "new-parent");
        assert_eq!(
            confirmed["data"]["existingMembers"]
                .as_array()
                .unwrap()
                .len(),
            3
        );
        assert_eq!(confirmed["data"]["existingMembers"][0]["gameId"], "a");
        assert_eq!(
            connection
                .query_row(
                    "SELECT COUNT(*) FROM overall_time WHERE game_id = 'new-parent'",
                    [],
                    |row| row.get::<_, i64>(0)
                )
                .unwrap(),
            0
        );
    }
    #[test]
    fn confirmation_write_failure_returns_error_and_rolls_back() {
        let connection = db();
        connection
            .execute_batch(
                "INSERT INTO game_dict VALUES ('a', 'A'), ('b', 'B');
                 INSERT INTO game_file_checksum(game_id, checksum, algorithm, chunk_size)
                     VALUES ('a', 'shared', 'SHA256', 1), ('b', 'shared', 'SHA256', 1);
                 CREATE TRIGGER reject_association BEFORE INSERT ON game_association
                 BEGIN SELECT RAISE(ABORT, 'blocked'); END;",
            )
            .unwrap();
        let snapshot = get_component(&connection, &json!("a")).unwrap();
        let result = confirm_component(
            &connection,
            &json!({
                "anchor_game_id":"a",
                "proposed_parent_game_id":"new-parent",
                "proposed_parent_game_name":"New Parent",
                "expected_parent_game_id":null,
                "expected_fingerprint":snapshot["data"]["fingerprint"],
                "selected_members":[
                    {"game_id":"a","game_name":"A"},
                    {"game_id":"b","game_name":"B"},
                    {"game_id":"new-parent","game_name":"New Parent"}
                ]
            }),
        )
        .unwrap();
        assert_eq!(result["error"]["code"], "ASSOCIATION_UPDATE_FAILED");
        assert_eq!(
            connection
                .query_row("SELECT COUNT(*) FROM game_association", [], |row| row
                    .get::<_, i64>(0))
                .unwrap(),
            0
        );
        assert_eq!(
            connection
                .query_row(
                    "SELECT COUNT(*) FROM game_dict WHERE game_id = 'new-parent'",
                    [],
                    |row| row.get::<_, i64>(0)
                )
                .unwrap(),
            0
        );
    }
    #[test]
    fn association_creation_rejects_dictionary_only_games() {
        let connection = db();
        connection
            .execute_batch(
                "INSERT INTO game_dict VALUES ('zero', 'Zero'), ('parent', 'Parent'), ('child', 'Child');
                 INSERT INTO play_time(date_time, duration, game_id, device_id)
                     VALUES ('2025-01-01T00:00:00', 1, 'parent', 'device'),
                            ('2025-01-01T00:00:00', 2, 'child', 'device');",
            )
            .unwrap();
        let absent = create(
            &connection,
            &json!({"parent_game_id":"zero", "child_game_id":"child"}),
        )
        .unwrap();
        assert_eq!(absent["error"]["code"], "PARENT_NOT_FOUND");
        assert_eq!(
            create(
                &connection,
                &json!({"parent_game_id":"parent", "child_game_id":"child"})
            )
            .unwrap()["success"],
            true
        );
    }

    #[test]
    fn component_reads_and_detach_reject_parent_removal() {
        let connection = db();
        connection
            .execute_batch(
                "INSERT INTO game_dict VALUES ('p', 'Parent'), ('c', 'Child');
             INSERT INTO game_association(parent_game_id, child_game_id) VALUES ('p', 'c');",
            )
            .unwrap();
        let component = get_component(&connection, &json!("c")).unwrap();
        assert_eq!(component["success"], true);
        assert_eq!(
            component["data"]["existingMembers"]
                .as_array()
                .unwrap()
                .len(),
            2
        );
        assert_eq!(
            detach_member(&connection, &json!("p")).unwrap()["error"]["code"],
            "PARENT_REQUIRES_CONFIRMATION"
        );
        assert_eq!(
            detach_member(&connection, &json!("c")).unwrap()["success"],
            true
        );
    }
    #[test]
    fn conflict_and_stale_confirmation_errors_leave_edges_unchanged() {
        let connection = db();
        connection
            .execute_batch(
                "INSERT INTO game_dict VALUES ('p1', 'Parent 1'), ('p2', 'Parent 2'),
                                          ('c1', 'Child 1'), ('c2', 'Child 2');
             INSERT INTO game_association(parent_game_id, child_game_id)
                 VALUES ('p1', 'c1'), ('p2', 'c2');
             INSERT INTO game_file_checksum(game_id, checksum, algorithm, chunk_size)
                 VALUES ('c1', 'bridge', 'SHA256', 1), ('c2', 'bridge', 'SHA256', 1);",
            )
            .unwrap();
        let snapshot = get_component(&connection, &json!("p1")).unwrap();
        let fingerprint = snapshot["data"]["fingerprint"].as_str().unwrap();
        let selected = json!([
            {"game_id":"c1","game_name":"Child 1"},
            {"game_id":"c2","game_name":"Child 2"},
            {"game_id":"p1","game_name":"Parent 1"},
            {"game_id":"p2","game_name":"Parent 2"}
        ]);
        let stale = confirm_component(
            &connection,
            &json!({
                "anchor_game_id":"p1",
                "proposed_parent_game_id":"p1",
                "proposed_parent_game_name":"Parent 1",
                "expected_parent_game_id":null,
                "expected_fingerprint":"stale",
                "selected_members":selected
            }),
        )
        .unwrap();
        assert_eq!(stale["error"]["code"], "STALE_COMPONENT");
        let incomplete = confirm_component(
            &connection,
            &json!({
                "anchor_game_id":"p1",
                "proposed_parent_game_id":"p1",
                "proposed_parent_game_name":"Parent 1",
                "expected_parent_game_id":null,
                "expected_fingerprint":fingerprint,
                "selected_members":[
                    {"game_id":"c1","game_name":"Child 1"},
                    {"game_id":"p1","game_name":"Parent 1"},
                    {"game_id":"p2","game_name":"Parent 2"}
                ]
            }),
        )
        .unwrap();
        assert_eq!(incomplete["error"]["code"], "COMPONENT_CONFLICT");
        assert_eq!(
            connection
                .query_row("SELECT COUNT(*) FROM game_association", [], |row| row
                    .get::<_, i64>(0))
                .unwrap(),
            2
        );
    }

    #[test]
    fn association_replies_include_candidates_and_dissolve_only_edges() {
        let connection = db();
        connection
            .execute_batch(
                "INSERT INTO game_dict VALUES ('p', 'Parent'), ('c', 'Child'), ('zero', 'Zero');
             INSERT INTO play_time(date_time, duration, game_id, device_id)
                 VALUES ('2025-01-01T10:00:00', 10, 'p', 'device'),
                        ('2025-01-01T11:00:00', 20, 'c', 'device');
             INSERT INTO game_association(parent_game_id, child_game_id) VALUES ('p', 'c');",
            )
            .unwrap();
        let candidates = candidates(&connection).unwrap();
        assert_eq!(candidates[2]["game"]["id"], "zero");
        assert_eq!(candidates[2]["duration"], 0.0);
        create(
            &connection,
            &json!({"parent_game_id":"p","child_game_id":"c"}),
        )
        .unwrap();
        assert_eq!(
            dissolve_component(&connection, &json!("c")).unwrap()["success"],
            true
        );
        assert_eq!(
            connection
                .query_row("SELECT COUNT(*) FROM game_association", [], |row| row
                    .get::<_, i64>(0))
                .unwrap(),
            0
        );
        assert_eq!(
            connection
                .query_row("SELECT COUNT(*) FROM play_time", [], |row| row
                    .get::<_, i64>(0))
                .unwrap(),
            2
        );
    }
    #[test]
    fn association_creation_validates_each_role_constraint() {
        let connection = db();
        connection
            .execute_batch(
                "INSERT INTO game_dict VALUES
                     ('p2', 'Parent 2'), ('owner', 'Owner'), ('already', 'Already'),
                     ('has-children', 'Has children'), ('sub', 'Sub'),
                     ('owner-2', 'Owner 2'), ('parent-child', 'Parent child');
                 INSERT INTO play_time(date_time, duration, game_id, device_id)
                     VALUES
                         ('2025-01-01T00:00:00', 1, 'p2', 'device'),
                         ('2025-01-01T00:00:00', 1, 'owner', 'device'),
                         ('2025-01-01T00:00:00', 1, 'already', 'device'),
                         ('2025-01-01T00:00:00', 1, 'has-children', 'device'),
                         ('2025-01-01T00:00:00', 1, 'sub', 'device'),
                         ('2025-01-01T00:00:00', 1, 'owner-2', 'device'),
                         ('2025-01-01T00:00:00', 1, 'parent-child', 'device');
                 INSERT INTO game_association(parent_game_id, child_game_id)
                     VALUES ('owner', 'already'), ('has-children', 'sub'),
                            ('owner-2', 'parent-child');",
            )
            .unwrap();
        connection
            .execute_batch(
                "INSERT INTO overall_time VALUES
                 ('p2', 1), ('owner', 1), ('already', 1),
                 ('has-children', 1), ('sub', 1), ('owner-2', 1),
                 ('parent-child', 1);",
            )
            .unwrap();
        assert_eq!(
            create(
                &connection,
                &json!({"parent_game_id":"p2", "child_game_id":"p2"})
            )
            .unwrap()["error"]["code"],
            "SELF_ASSOCIATION"
        );
        assert_eq!(
            create(
                &connection,
                &json!({"parent_game_id":"missing", "child_game_id":"p2"})
            )
            .unwrap()["error"]["code"],
            "PARENT_NOT_FOUND"
        );
        assert_eq!(
            create(
                &connection,
                &json!({"parent_game_id":"p2", "child_game_id":"missing"})
            )
            .unwrap()["error"]["code"],
            "CHILD_NOT_FOUND"
        );
        assert_eq!(
            create(
                &connection,
                &json!({"parent_game_id":"p2", "child_game_id":"already"})
            )
            .unwrap()["error"]["code"],
            "ALREADY_CHILD"
        );
        assert_eq!(
            create(
                &connection,
                &json!({"parent_game_id":"p2", "child_game_id":"has-children"})
            )
            .unwrap()["error"]["code"],
            "IS_PARENT"
        );
        assert_eq!(
            create(
                &connection,
                &json!({"parent_game_id":"parent-child", "child_game_id":"p2"})
            )
            .unwrap()["error"]["code"],
            "PARENT_IS_CHILD"
        );
    }
    #[test]
    fn candidates_and_creation_use_play_time_rows() {
        let connection = db();
        connection
            .execute_batch(
                "INSERT INTO game_dict VALUES ('parent', 'Parent'), ('child', 'Child');
                 INSERT INTO play_time(date_time, duration, game_id, device_id)
                     VALUES ('2025-01-01T10:00:00', 10, 'parent', 'device'),
                            ('2025-01-01T11:00:00', 30, 'child', 'device');",
            )
            .unwrap();

        let candidates = candidates(&connection).unwrap();
        let child = candidates
            .as_array()
            .unwrap()
            .iter()
            .find(|game| game["game"]["id"] == "child")
            .unwrap();
        assert_eq!(child["duration"], 30.0);
        let parent = candidates
            .as_array()
            .unwrap()
            .iter()
            .find(|game| game["game"]["id"] == "parent")
            .unwrap();
        assert_eq!(parent["duration"], 10.0);
        assert_eq!(
            create(
                &connection,
                &json!({"parent_game_id":"parent", "child_game_id":"child"})
            )
            .unwrap()["success"],
            true
        );
    }

    #[test]
    fn detach_and_dissolve_opt_out_metadata_external_id_grouped_members() {
        let connection = db();
        connection
            .execute_batch(
                "INSERT INTO game_dict VALUES
                   ('1145350', 'Hades II'),
                   ('3430092508', 'Hades II'),
                   ('3835092410', 'Hades II');
                 INSERT INTO game_external_id(game_id, namespace, external_id, updated_at) VALUES
                   ('3430092508', 'steam', '1145350', 1),
                   ('3835092410', 'steam', '1145350', 1);",
            )
            .unwrap();
        assert_eq!(
            detach_member(&connection, &json!("3835092410")).unwrap()["success"],
            true
        );
        let after_detach = identity::load(&connection).unwrap();
        assert_eq!(
            after_detach.component("3430092508").unwrap().members,
            ["1145350", "3430092508"]
        );
        assert_eq!(
            after_detach.component("3835092410").unwrap().members,
            ["3835092410"]
        );

        assert_eq!(
            dissolve_component(&connection, &json!("1145350")).unwrap()["success"],
            true
        );
        let after_dissolve = identity::load(&connection).unwrap();
        assert_eq!(after_dissolve.component("1145350").unwrap().members, ["1145350"]);
        assert_eq!(
            after_dissolve.component("3430092508").unwrap().members,
            ["3430092508"]
        );
    }
}
