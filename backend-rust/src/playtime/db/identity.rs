use rusqlite::{Connection, params};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::time::{SystemTime, UNIX_EPOCH};

fn now_secs() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs() as i64
}

fn table_exists(connection: &Connection, table: &str) -> Result<bool, String> {
    connection
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?1)",
            [table],
            |row| row.get(0),
        )
        .map_err(|error| error.to_string())
}

pub fn extract_metadata_external_ids(record: &Value) -> Vec<(&'static str, String)> {
    let mut out = Vec::new();
    let Some(map) = record.as_object() else {
        return out;
    };
    if let Some(steam_appid) = map
        .get("steam_appid")
        .and_then(crate::storage::positive_steam_app_id)
    {
        out.push(("steam", steam_appid.to_string()));
    }
    if let Some(source) = map.get("source").and_then(Value::as_str) {
        let namespace = match source.trim().to_ascii_lowercase().as_str() {
            "igdb" => Some("igdb"),
            "mobygames" => Some("mobygames"),
            "ign" => Some("ign"),
            _ => None,
        };
        if let Some(namespace) = namespace {
            let raw_id = match map.get("id") {
                Some(Value::String(s)) => Some(s.trim().to_owned()),
                Some(Value::Number(n)) => Some(n.to_string()),
                _ => None,
            };
            if let Some(id) = raw_id.filter(|s| !s.is_empty() && s.len() <= 128 && !s.contains(' ')) {
                out.push((namespace, id));
            }
        }
    }
    out
}

pub fn sync_metadata_record(
    connection: &Connection,
    game_id: &str,
    record: Option<&Value>,
) -> Result<bool, String> {
    if game_id.is_empty() || !table_exists(connection, "game_external_id")? {
        return Ok(false);
    }
    let known_game: bool = connection
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM game_dict WHERE game_id = ?1)",
            [game_id],
            |row| row.get(0),
        )
        .map_err(|error| error.to_string())?;
    if !known_game {
        return Ok(false);
    }
    let desired = record.map(extract_metadata_external_ids).unwrap_or_default();
    let now = now_secs();
    let tx = connection
        .unchecked_transaction()
        .map_err(|error| error.to_string())?;
    let mut changed = false;
    let desired_namespaces: HashSet<&str> = desired.iter().map(|(ns, _)| *ns).collect();
    let existing: Vec<(String, String)> = {
        let mut stmt = tx
            .prepare("SELECT namespace, external_id FROM game_external_id WHERE game_id = ?1")
            .map_err(|error| error.to_string())?;
        let rows = stmt
            .query_map([game_id], |row| Ok((row.get(0)?, row.get(1)?)))
            .map_err(|error| error.to_string())?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|error| error.to_string())?
    };
    let existing_map: HashMap<String, String> = existing.into_iter().collect();
    for ns in existing_map.keys() {
        if !desired_namespaces.contains(ns.as_str()) {
            tx.execute(
                "DELETE FROM game_external_id WHERE game_id = ?1 AND namespace = ?2",
                params![game_id, ns],
            )
            .map_err(|error| error.to_string())?;
            changed = true;
        }
    }
    for (ns, ext_id) in desired {
        if existing_map.get(ns).map(String::as_str) != Some(ext_id.as_str()) {
            tx.execute(
                "INSERT INTO game_external_id(game_id, namespace, external_id, updated_at)
                 VALUES (?1, ?2, ?3, ?4)
                 ON CONFLICT(game_id, namespace) DO UPDATE SET
                     external_id = excluded.external_id,
                     updated_at = excluded.updated_at",
                params![game_id, ns, ext_id, now],
            )
            .map_err(|error| error.to_string())?;
            changed = true;
        }
    }
    tx.commit().map_err(|error| error.to_string())?;
    Ok(changed)
}

pub fn sync_all_metadata(connection: &Connection, metadata: &Value) -> Result<usize, String> {
    let Some(records) = metadata.as_object() else {
        return Ok(0);
    };
    if records.is_empty() || !table_exists(connection, "game_external_id")? {
        return Ok(0);
    }
    let game_ids: HashSet<String> = {
        let mut stmt = connection
            .prepare("SELECT game_id FROM game_dict")
            .map_err(|error| error.to_string())?;
        let rows = stmt
            .query_map([], |row| row.get::<_, String>(0))
            .map_err(|error| error.to_string())?;
        rows.collect::<Result<HashSet<_>, _>>()
            .map_err(|error| error.to_string())?
    };
    let now = now_secs();
    let tx = connection
        .unchecked_transaction()
        .map_err(|error| error.to_string())?;
    let mut updated = 0usize;
    for (game_id, record) in records {
        if !game_ids.contains(game_id) {
            continue;
        }
        for (ns, ext_id) in extract_metadata_external_ids(record) {
            let rows = tx
                .execute(
                    "INSERT INTO game_external_id(game_id, namespace, external_id, updated_at)
                     VALUES (?1, ?2, ?3, ?4)
                     ON CONFLICT(game_id, namespace) DO UPDATE SET
                         external_id = excluded.external_id,
                         updated_at = excluded.updated_at
                     WHERE game_external_id.external_id IS NOT excluded.external_id",
                    params![game_id, ns, ext_id, now],
                )
                .map_err(|error| error.to_string())?;
            if rows > 0 {
                updated += 1;
            }
        }
    }
    tx.commit().map_err(|error| error.to_string())?;
    Ok(updated)
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct GameIdentityComponent {
    pub members: Vec<String>,
    pub aliases: Vec<String>,
    pub canonical_id: String,
    pub explicit_parent_ids: Vec<String>,
    pub status: &'static str,
}

#[derive(Default)]
pub struct GameIdentityMap {
    components: Vec<GameIdentityComponent>,
    by_game: HashMap<String, usize>,
    pub names_by_id: HashMap<String, Option<String>>,
}

impl GameIdentityMap {
    pub fn component(&self, game_id: &str) -> Option<&GameIdentityComponent> {
        self.by_game
            .get(game_id)
            .map(|index| &self.components[*index])
    }

    pub fn canonical_name(&self, component: &GameIdentityComponent) -> String {
        if let Some(name) = self.names_by_id.get(&component.canonical_id) {
            return name
                .as_deref()
                .filter(|name| !name.is_empty())
                .unwrap_or("Unknown Game")
                .to_owned();
        }
        component
            .members
            .iter()
            .filter_map(|id| self.names_by_id.get(id).and_then(Option::as_deref))
            .filter(|name| !name.is_empty())
            .min()
            .unwrap_or("Unknown Game")
            .to_owned()
    }
}

pub fn load(connection: &Connection) -> Result<GameIdentityMap, String> {
    let mut ids = BTreeSet::new();
    let mut names_by_id = HashMap::new();
    let mut statement = connection
        .prepare("SELECT game_id, name FROM game_dict")
        .map_err(|error| error.to_string())?;
    let rows = statement
        .query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, Option<String>>(1)?))
        })
        .map_err(|error| error.to_string())?;
    for row in rows {
        let (game_id, name) = row.map_err(|error| error.to_string())?;
        ids.insert(game_id.clone());
        names_by_id.insert(game_id, name);
    }
    drop(statement);

    let mut checksum_groups: BTreeMap<(String, String), Vec<String>> = BTreeMap::new();
    let mut statement = connection
        .prepare("SELECT game_id, checksum, algorithm FROM game_file_checksum")
        .map_err(|error| error.to_string())?;
    let rows = statement
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
            ))
        })
        .map_err(|error| error.to_string())?;
    for row in rows {
        let (game_id, checksum, algorithm) = row.map_err(|error| error.to_string())?;
        ids.insert(game_id.clone());
        checksum_groups
            .entry((checksum, algorithm))
            .or_default()
            .push(game_id);
    }
    drop(statement);

    let mut associations = Vec::new();
    let mut explicit_parents = BTreeSet::new();
    let mut statement = connection
        .prepare("SELECT parent_game_id, child_game_id FROM game_association")
        .map_err(|error| error.to_string())?;
    let rows = statement
        .query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })
        .map_err(|error| error.to_string())?;
    for row in rows {
        let (parent, child) = row.map_err(|error| error.to_string())?;
        ids.insert(parent.clone());
        ids.insert(child.clone());
        explicit_parents.insert(parent.clone());
        associations.push((parent, child));
    }

    let mut opted_out = HashSet::new();
    if table_exists(connection, "game_external_id_optout")? {
        let mut statement = connection
            .prepare("SELECT game_id FROM game_external_id_optout WHERE opted_out = 1")
            .map_err(|error| error.to_string())?;
        let rows = statement
            .query_map([], |row| row.get::<_, String>(0))
            .map_err(|error| error.to_string())?;
        for row in rows {
            opted_out.insert(row.map_err(|error| error.to_string())?);
        }
    }

    let mut external_groups: BTreeMap<(String, String), Vec<String>> = BTreeMap::new();
    let mut steam_native_candidates = HashSet::new();
    if table_exists(connection, "game_external_id")? {
        let mut statement = connection
            .prepare("SELECT game_id, namespace, external_id FROM game_external_id")
            .map_err(|error| error.to_string())?;
        let rows = statement
            .query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                ))
            })
            .map_err(|error| error.to_string())?;
        for row in rows {
            let (game_id, namespace, external_id) = row.map_err(|error| error.to_string())?;
            if opted_out.contains(&game_id) || !ids.contains(&game_id) {
                continue;
            }
            let group = external_groups
                .entry((namespace.clone(), external_id.clone()))
                .or_default();
            group.push(game_id);
            // If a non-Steam shortcut is matched to a Steam AppID and that native Steam game
            // also has PlayTime history (and wasn't manually opted out), group them together.
            if namespace == "steam"
                && ids.contains(&external_id)
                && !opted_out.contains(&external_id)
            {
                group.push(external_id.clone());
                steam_native_candidates.insert(external_id);
            }
        }
    }

    let mut union = UnionFind::new(ids.iter().cloned());
    for games in checksum_groups.values_mut() {
        games.sort();
        if let Some(leader) = games.first() {
            for game_id in &games[1..] {
                union.join(leader, game_id);
            }
        }
    }
    for games in external_groups.values_mut() {
        games.sort();
        games.dedup();
        if let Some(leader) = games.first() {
            for game_id in &games[1..] {
                union.join(leader, game_id);
            }
        }
    }
    for (parent, child) in associations {
        union.join(&parent, &child);
    }

    let mut members_by_root: BTreeMap<String, Vec<String>> = BTreeMap::new();
    for game_id in ids {
        let root = union.find(&game_id);
        members_by_root.entry(root).or_default().push(game_id);
    }

    let mut result = GameIdentityMap {
        components: Vec::with_capacity(members_by_root.len()),
        by_game: HashMap::with_capacity(names_by_id.len()),
        names_by_id,
    };
    for members in members_by_root.into_values() {
        let parents: Vec<String> = explicit_parents
            .iter()
            .filter(|parent| members.binary_search(parent).is_ok())
            .cloned()
            .collect();
        let (canonical_id, status) = match parents.as_slice() {
            [parent] => (parent.clone(), "confirmed"),
            [] => {
                // When Metadata auto-grouped a native Steam copy with matched non-Steam
                // shortcuts, prefer the native Steam AppID as the canonical ID.
                let preferred_steam = members
                    .iter()
                    .find(|member| steam_native_candidates.contains(*member));
                (
                    preferred_steam
                        .cloned()
                        .unwrap_or_else(|| members[0].clone()),
                    "unconfirmed",
                )
            }
            _ => (members[0].clone(), "conflict"),
        };
        let aliases = members
            .iter()
            .filter(|member| **member != canonical_id)
            .cloned()
            .collect();
        let index = result.components.len();
        for member in &members {
            result.by_game.insert(member.clone(), index);
        }
        result.components.push(GameIdentityComponent {
            members,
            aliases,
            canonical_id,
            explicit_parent_ids: parents,
            status,
        });
    }
    Ok(result)
}

/// Gives every member of a linked group the newest finished flag. Uses the same order as sync
/// imports (updated_at, then device_id), so every device converges on the same value.
pub fn propagate_finished(connection: &Connection) -> Result<usize, String> {
    if !table_exists(connection, "game_finished")? {
        return Ok(0);
    }
    let identities = load(connection)?;
    let mut statement = connection
        .prepare("SELECT game_id, updated_at, device_id, finished FROM game_finished")
        .map_err(|error| error.to_string())?;
    let rows = statement
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                (row.get::<_, i64>(1)?, row.get::<_, String>(2)?, row.get::<_, i64>(3)?),
            ))
        })
        .map_err(|error| error.to_string())?
        .collect::<Result<HashMap<_, _>, _>>()
        .map_err(|error| error.to_string())?;
    drop(statement);
    let mut changed = 0;
    for component in identities.components.iter().filter(|component| component.members.len() > 1) {
        let Some(winner) = component.members.iter().filter_map(|member| rows.get(member)).max() else {
            continue;
        };
        for member in &component.members {
            if rows.get(member) == Some(winner) {
                continue;
            }
            changed += connection
                .execute(
                    "INSERT INTO game_finished(game_id, finished, updated_at, device_id)
                     VALUES (?1, ?2, ?3, ?4)
                     ON CONFLICT(game_id) DO UPDATE SET
                        finished = excluded.finished,
                        updated_at = excluded.updated_at,
                        device_id = excluded.device_id",
                    params![member, winner.2, winner.0, winner.1],
                )
                .map_err(|error| error.to_string())?;
        }
    }
    Ok(changed)
}

struct UnionFind {
    parents: HashMap<String, String>,
}

impl UnionFind {
    fn new(members: impl IntoIterator<Item = String>) -> Self {
        Self {
            parents: members
                .into_iter()
                .map(|member| (member.clone(), member))
                .collect(),
        }
    }

    fn find(&mut self, member: &str) -> String {
        let parent = self
            .parents
            .get(member)
            .cloned()
            .unwrap_or_else(|| member.to_owned());
        if parent == member {
            return parent;
        }
        let root = self.find(&parent);
        self.parents.insert(member.to_owned(), root.clone());
        root
    }

    fn join(&mut self, first: &str, second: &str) {
        let first_root = self.find(first);
        let second_root = self.find(second);
        if first_root == second_root {
            return;
        }
        let (root, child) = if first_root < second_root {
            (first_root, second_root)
        } else {
            (second_root, first_root)
        };
        self.parents.insert(child, root);
    }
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
    fn checksum_and_association_edges_share_one_deterministic_identity() {
        let connection = db();
        connection
            .execute_batch(
                "INSERT INTO game_dict VALUES ('z', 'Zulu'), ('a', 'Alpha'), ('p', 'Parent');
             INSERT INTO game_file_checksum(game_id, checksum, algorithm, chunk_size)
                 VALUES ('z', 'shared', 'SHA256', 1), ('a', 'shared', 'SHA256', 1);
             INSERT INTO game_association(parent_game_id, child_game_id) VALUES ('p', 'z');",
            )
            .unwrap();

        let identities = load(&connection).unwrap();
        let component = identities.component("a").unwrap();
        assert_eq!(component.members, ["a", "p", "z"]);
        assert_eq!(component.canonical_id, "p");
        assert_eq!(component.aliases, ["a", "z"]);
        assert_eq!(component.status, "confirmed");
        assert_eq!(identities.canonical_name(component), "Parent");
    }

    #[test]
    fn conflicting_parents_use_lexical_fallback() {
        let connection = db();
        connection
            .execute_batch(
                "INSERT INTO game_dict VALUES ('a', 'A'), ('b', 'B'), ('c', 'C'), ('d', 'D');
             INSERT INTO game_association(parent_game_id, child_game_id)
                 VALUES ('a', 'c'), ('b', 'd');
             INSERT INTO game_file_checksum(game_id, checksum, algorithm, chunk_size)
                 VALUES ('c', 'shared', 'SHA256', 1), ('d', 'shared', 'SHA256', 1);",
            )
            .unwrap();

        let component = load(&connection).unwrap().component("c").unwrap().clone();
        assert_eq!(component.canonical_id, "a");
        assert_eq!(component.explicit_parent_ids, ["a", "b"]);
        assert_eq!(component.status, "conflict");
    }

    #[test]
    fn metadata_steam_appid_groups_shortcuts_and_native_steam_copy_with_optout() {
        let connection = db();
        connection
            .execute_batch(
                "INSERT INTO game_dict VALUES
                   ('1145350', 'Hades II'),
                   ('3430092508', 'Hades II'),
                   ('3835092410', 'Hades II');",
            )
            .unwrap();
        let metadata = serde_json::json!({
            "3430092508": { "title": "Hades II", "steam_appid": 1145350 },
            "3835092410": { "title": "Hades II", "steam_appid": 1145350 },
        });
        assert_eq!(sync_all_metadata(&connection, &metadata).unwrap(), 2);

        let identities = load(&connection).unwrap();
        let component = identities.component("3430092508").unwrap();
        assert_eq!(component.members, ["1145350", "3430092508", "3835092410"]);
        assert_eq!(component.canonical_id, "1145350");

        // Opting one shortcut out splits only that shortcut while keeping the rest grouped.
        connection
            .execute(
                "INSERT INTO game_external_id_optout(game_id, updated_at) VALUES ('3835092410', 1)",
                [],
            )
            .unwrap();
        let after_optout = load(&connection).unwrap();
        assert_eq!(
            after_optout.component("3430092508").unwrap().members,
            ["1145350", "3430092508"]
        );
        assert_eq!(
            after_optout.component("3835092410").unwrap().members,
            ["3835092410"]
        );
    }
    #[test]
    fn missing_canonical_name_uses_lexically_smallest_component_name() {
        let component = GameIdentityComponent {
            members: ["a", "b", "c"].into_iter().map(str::to_owned).collect(),
            aliases: ["b", "c"].into_iter().map(str::to_owned).collect(),
            canonical_id: "a".to_owned(),
            explicit_parent_ids: Vec::new(),
            status: "unconfirmed",
        };
        let identities = GameIdentityMap {
            components: Vec::new(),
            by_game: HashMap::new(),
            names_by_id: HashMap::from([
                ("b".to_owned(), Some("Zulu".to_owned())),
                ("c".to_owned(), Some("Alpha".to_owned())),
            ]),
        };
        assert_eq!(identities.canonical_name(&component), "Alpha");
    }
}
