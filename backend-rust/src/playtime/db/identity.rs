use rusqlite::Connection;
use std::collections::{BTreeMap, BTreeSet, HashMap};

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

    let mut union = UnionFind::new(ids.iter().cloned());
    for games in checksum_groups.values_mut() {
        games.sort();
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
            [] => (members[0].clone(), "unconfirmed"),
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
