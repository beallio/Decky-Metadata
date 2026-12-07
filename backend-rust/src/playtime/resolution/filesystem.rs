use std::{
    fs,
    io::{self, Read},
    path::{Path, PathBuf},
    sync::Arc,
};

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ProbeResult {
    pub payload_path: Option<String>,
    pub reason_code: Option<String>,
    pub file_mode: Option<u32>,
    pub file_header: Option<Vec<u8>>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct SymlinkEvidence {
    path: Option<PathBuf>,
    exceeded_hop_limit: bool,
}

#[derive(Clone)]
pub struct FilesystemProbe {
    mounts: Arc<dyn Fn() -> Option<Vec<PathBuf>> + Send + Sync>,
}

impl Default for FilesystemProbe {
    fn default() -> Self {
        Self {
            mounts: Arc::new(read_mount_table),
        }
    }
}

impl FilesystemProbe {
    #[cfg(test)]
    pub fn with_mounts(mounts: impl Fn() -> Option<Vec<PathBuf>> + Send + Sync + 'static) -> Self {
        Self {
            mounts: Arc::new(mounts),
        }
    }

    pub fn probe_regular_file(&self, candidate: &Path) -> ProbeResult {
        let metadata = match fs::metadata(candidate) {
            Ok(metadata) => metadata,
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                return ProbeResult::reason(self.missing_reason(candidate));
            }
            Err(error) if error.kind() == io::ErrorKind::PermissionDenied => {
                return ProbeResult::reason("permission_denied");
            }
            Err(_) => return ProbeResult::reason("probe_failure"),
        };
        if !metadata.is_file() {
            return ProbeResult::reason("kind_mismatch");
        }
        let resolved = match fs::canonicalize(candidate) {
            Ok(path) => path,
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                return ProbeResult::reason(self.missing_reason(candidate));
            }
            Err(error) if error.kind() == io::ErrorKind::PermissionDenied => {
                return ProbeResult::reason("permission_denied");
            }
            Err(_) => return ProbeResult::reason("probe_failure"),
        };
        let metadata = match fs::metadata(&resolved) {
            Ok(metadata) => metadata,
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                return ProbeResult::reason(self.missing_reason(candidate));
            }
            Err(error) if error.kind() == io::ErrorKind::PermissionDenied => {
                return ProbeResult::reason("permission_denied");
            }
            Err(_) => return ProbeResult::reason("probe_failure"),
        };
        if !metadata.is_file() {
            return ProbeResult::reason("kind_mismatch");
        }
        let mut header = [0u8; 4];
        let mut file = match fs::File::open(&resolved) {
            Ok(file) => file,
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                return ProbeResult::reason(self.missing_reason(candidate));
            }
            Err(error) if error.kind() == io::ErrorKind::PermissionDenied => {
                return ProbeResult::reason("permission_denied");
            }
            Err(_) => return ProbeResult::reason("probe_failure"),
        };
        let count = match file.read(&mut header) {
            Ok(count) => count,
            Err(error) if error.kind() == io::ErrorKind::PermissionDenied => {
                return ProbeResult::reason("permission_denied");
            }
            Err(_) => return ProbeResult::reason("probe_failure"),
        };
        ProbeResult {
            payload_path: Some(resolved.to_string_lossy().into_owned()),
            reason_code: None,
            file_mode: file_mode(&metadata),
            file_header: Some(header[..count].to_vec()),
        }
    }

    fn missing_reason(&self, candidate: &Path) -> &'static str {
        let mut volume = expected_removable_volume(candidate);
        if volume.is_none() {
            let link = link_target_evidence(candidate);
            if link.exceeded_hop_limit {
                return "probe_failure";
            }
            if let Some(path) = link.path.as_deref() {
                volume = expected_removable_volume(path);
            }
        }
        let Some(volume) = volume else {
            return "payload_missing";
        };
        let Some(mounts) = (self.mounts)() else {
            return "probe_failure";
        };
        if mounts.iter().any(|mount| mount == &volume) {
            "payload_missing"
        } else {
            "drive_disconnected"
        }
    }
}

impl ProbeResult {
    fn reason(reason: &str) -> Self {
        Self {
            payload_path: None,
            reason_code: Some(reason.to_owned()),
            file_mode: None,
            file_header: None,
        }
    }
}

fn file_mode(metadata: &fs::Metadata) -> Option<u32> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        Some(metadata.mode())
    }
    #[cfg(not(unix))]
    {
        let _ = metadata;
        None
    }
}

fn expected_removable_volume(candidate: &Path) -> Option<PathBuf> {
    let parts: Vec<_> = candidate
        .strip_prefix("/run/media")
        .ok()?
        .components()
        .collect();
    if parts.len() < 2 {
        return None;
    }
    Some(
        Path::new("/run/media")
            .join(parts[0].as_os_str())
            .join(parts[1].as_os_str()),
    )
}

fn read_mount_table() -> Option<Vec<PathBuf>> {
    let contents = fs::read_to_string("/proc/self/mountinfo").ok()?;
    Some(
        contents
            .lines()
            .filter_map(|line| {
                let left = line.split_once(" - ")?.0;
                let field = left.split_whitespace().nth(4)?;
                Some(PathBuf::from(unescape_mount_path(field)))
            })
            .collect(),
    )
}

fn unescape_mount_path(value: &str) -> String {
    value
        .replace("\\040", " ")
        .replace("\\011", "\t")
        .replace("\\134", "\\")
}

fn link_target_evidence(candidate: &Path) -> SymlinkEvidence {
    let mut current = candidate.to_path_buf();
    for _ in 0..8 {
        let Some(link) = first_symlink_component(&current) else {
            return SymlinkEvidence {
                path: Some(current),
                exceeded_hop_limit: false,
            };
        };
        let Ok(target) = fs::read_link(&link) else {
            return SymlinkEvidence {
                path: None,
                exceeded_hop_limit: false,
            };
        };
        let resolved = if target.is_absolute() {
            target
        } else {
            absolute_lexical(&link.parent().unwrap_or(Path::new("/")).join(target))
        };
        let Ok(suffix) = current.strip_prefix(&link) else {
            return SymlinkEvidence {
                path: None,
                exceeded_hop_limit: false,
            };
        };
        current = resolved.join(suffix);
    }
    if first_symlink_component(&current).is_some() {
        SymlinkEvidence {
            path: None,
            exceeded_hop_limit: true,
        }
    } else {
        SymlinkEvidence {
            path: Some(current),
            exceeded_hop_limit: false,
        }
    }
}

fn first_symlink_component(candidate: &Path) -> Option<PathBuf> {
    if !candidate.is_absolute() {
        return None;
    }
    let mut current = PathBuf::from("/");
    for component in candidate.components().skip(1) {
        current.push(component.as_os_str());
        if fs::symlink_metadata(&current).is_ok_and(|metadata| metadata.file_type().is_symlink()) {
            return Some(current);
        }
    }
    None
}

fn absolute_lexical(path: &Path) -> PathBuf {
    let mut result = PathBuf::new();
    for component in path.components() {
        match component {
            std::path::Component::RootDir => result.push("/"),
            std::path::Component::CurDir => {}
            std::path::Component::ParentDir => {
                result.pop();
            }
            std::path::Component::Normal(part) => result.push(part),
            std::path::Component::Prefix(_) => {}
        }
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        fs,
        os::unix::fs::PermissionsExt,
        sync::atomic::{AtomicU64, Ordering},
    };

    static NEXT: AtomicU64 = AtomicU64::new(0);

    fn temp_dir() -> PathBuf {
        let path = std::env::temp_dir().join(format!(
            "playtime-probe-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir(&path).unwrap();
        path
    }

    #[test]
    fn probes_regular_files_and_rejects_directories() {
        let root = temp_dir();
        let file = root.join("game.exe");
        fs::write(&file, b"MZpayload").unwrap();
        let probe = FilesystemProbe::with_mounts(|| Some(vec![]));
        let result = probe.probe_regular_file(&file);
        assert_eq!(result.reason_code, None);
        assert_eq!(result.file_header, Some(b"MZpa".to_vec()));
        assert_eq!(
            probe.probe_regular_file(&root).reason_code.as_deref(),
            Some("kind_mismatch")
        );
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn missing_removable_payload_uses_mount_table_evidence() {
        let missing = Path::new("/run/media/deck/games/Missing.exe");
        assert_eq!(
            FilesystemProbe::with_mounts(|| Some(vec![])).missing_reason(missing),
            "drive_disconnected"
        );
        let mounted = PathBuf::from("/run/media/deck/games");
        assert_eq!(
            FilesystemProbe::with_mounts(move || Some(vec![mounted.clone()]))
                .missing_reason(missing),
            "payload_missing"
        );
        assert_eq!(
            FilesystemProbe::with_mounts(|| None).missing_reason(missing),
            "probe_failure"
        );
    }

    #[test]
    fn direct_payload_requires_executable_mode_and_elf_header_for_native_files() {
        let root = temp_dir();
        let file = root.join("game");
        fs::write(&file, b"\x7fELFrest").unwrap();
        fs::set_permissions(&file, fs::Permissions::from_mode(0o644)).unwrap();
        assert_eq!(
            FilesystemProbe::default()
                .probe_regular_file(&file)
                .file_mode
                .unwrap()
                & 0o111,
            0
        );
        fs::remove_dir_all(root).unwrap();
    }
}
