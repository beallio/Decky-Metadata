//! Folder sync helpers (account folder ID derivation and `.stignore` maintenance).

use std::{fs, io, path::Path};

pub fn folder_id_for_account(steam_id: &str) -> String {
    let digest = ring::digest::digest(
        &ring::digest::SHA256,
        format!("playtime:{steam_id}").as_bytes(),
    );
    format!(
        "playtime-{}",
        digest.as_ref()[..8]
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect::<String>()
    )
}

pub fn ensure_stignore(dir: &Path) -> io::Result<()> {
    fs::create_dir_all(dir)?;
    let path = dir.join(".stignore");
    let existing = fs::read_to_string(&path).unwrap_or_default();
    if existing
        .lines()
        .any(|line| line.trim() == ".playtime-tmp-*")
    {
        return Ok(());
    }
    let mut merged = existing;
    if !merged.is_empty() && !merged.ends_with('\n') {
        merged.push('\n');
    }
    merged.push_str(".playtime-tmp-*\n");
    fs::write(path, merged)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        path::PathBuf,
        time::{SystemTime, UNIX_EPOCH},
    };

    fn temp() -> PathBuf {
        std::env::temp_dir().join(format!(
            "pt-sync-{}",
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ))
    }

    #[test]
    fn stignore_merges_without_duplicate() {
        let d = temp();
        fs::create_dir_all(&d).unwrap();
        fs::write(d.join(".stignore"), "!important\n").unwrap();
        ensure_stignore(&d).unwrap();
        ensure_stignore(&d).unwrap();
        assert_eq!(
            fs::read_to_string(d.join(".stignore")).unwrap(),
            "!important\n.playtime-tmp-*\n"
        );
        fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn folder_id_is_stable_and_scoped() {
        assert_eq!(folder_id_for_account("1"), folder_id_for_account("1"));
        assert_ne!(folder_id_for_account("1"), folder_id_for_account("2"));
    }
}
